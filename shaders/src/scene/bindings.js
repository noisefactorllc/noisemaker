// shaders/src/scene/bindings.js
/**
 * Animation bindings: canonical osc(), midi() and audio() descriptors embedded
 * in scene IR, evaluated against the same clock and the same external input
 * state as effect uniforms.
 *
 * collectBindings() replaces descriptors with their loop-start value, then
 * evaluateBindings() advances them in place and validates every evaluated tuple
 * before GPU upload. The evaluators are the pipeline's own — imported, not
 * reimplemented — so a descriptor written into a scene field behaves identically
 * to the same call written into an effect uniform.
 */

import { evaluateOscillator, evaluateMidi, evaluateAudio } from '../runtime/pipeline.js'
import { isAnimationDescriptor } from '../rendering/scene-compiler.js'
import { SCENE_BINDING_RANGES, UNSAFE_CHANNEL_KEYS, validateEvaluatedSceneBindings } from './binding-specs.js'
import { REPLICATE_VECTORS } from './replicate.js'
import { evaluateSignal, hasBinderSignal, isSceneSignal, sampleStateful, statefulNodes } from './signals.js'
import { SceneSignalClock } from './stateful-signals.js'
import { MAX_WEIGHT_CELLS, scatterWeighted } from './scatter-weighted.js'
import { scatterStream } from './scatter-stream.js'
import { isFloat32View } from './math.js'

const MAP_HAS = Map.prototype.has
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add
const SET_FOR_EACH = Set.prototype.forEach
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer').get
const TYPED_ARRAY_BYTE_OFFSET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset').get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get

function defineOwnProperty(target, key, value) {
    Object.defineProperty(target, key, {
        __proto__: null,
        value, writable: true, enumerable: true, configurable: true
    })
}

function writeBindingSlot(target, key, value) {
    if (Object.hasOwn(target, key)) target[key] = value
    else defineOwnProperty(target, key, value)
}

function appendDiagnostics(diagnostics, messages, source) {
    for (let i = 0, count = messages.length; i < count; i++) {
        if (Object.hasOwn(messages, i)) defineOwnProperty(diagnostics, diagnostics.length, { ...messages[i], source })
    }
}

function pointSlots(data, count) {
    if (!isFloat32View(data)) throw new TypeError('Expected packed particle positions')
    // Validate the view before reading its bounds. Even intrinsic subarray invokes species.
    TYPED_ARRAY_PROTO.at.call(data, 0)
    const length = Math.min(TYPED_ARRAY_LENGTH.call(data), count * 4)
    return new Float32Array(TYPED_ARRAY_BUFFER.call(data), TYPED_ARRAY_BYTE_OFFSET.call(data), length)
}

/** A point count bounds the slot range, not the number of survivors. */
export function sampleScatter(spec, field, diagnostics) {
    return sampleSurface(spec, ownBindingProp(spec, 'source'), field, diagnostics)
}

function sampleSurface(spec, source, field, diagnostics) {
    const layout = ownBindingProp(spec, 'layout')
    const options = ownBindingProp(spec, 'options')
    const count = ownBindingProp(spec, 'count')
    if (layout === 'points') {
        if (!field) defineOwnProperty(diagnostics, diagnostics.length, { severity: 'warning', code: 'missing-source', source })
        const xyz0 = field ? pointSlots(ownBindingProp(field, 'data'), count) : new Float32Array(0)
        const result = scatterStream({
            space: 'image', boundary: 'open', ...options, owner: 'stream', velocityMode: 'controls',
            source: { xyz0 }
        })
        appendDiagnostics(diagnostics, result.diagnostics, source)
        return result.instances
    }
    let grid
    if (field) {
        const width = ownBindingProp(field, 'width')
        const height = ownBindingProp(field, 'height')
        const data = ownBindingProp(field, 'data')
        grid = { width, height, channels: 4, data }
        if (layout === 'volume') {
            if (height !== width * width) throw new RangeError('scatter() requires a cubic volume atlas')
            grid.depth = grid.height = width
        }
    }
    const messages = []
    const rows = scatterWeighted({ ...options, mode: layout, count, source: grid, diagnostics: messages })
    appendDiagnostics(diagnostics, messages, source)
    return rows
}

/** One snapshot per surface, one placement per template for this draw. */
export async function bindScatterSources(specs, pipeline) {
    const fields = new Map()
    const samples = new Map()
    const diagnostics = []
    for (const spec of ownItems(snapshotList(specs))) {
        const name = ownBindingProp(spec, 'source')
        if (!MAP_HAS.call(fields, name)) MAP_SET.call(fields, name, await pipeline.readScatterSurface(name, MAX_WEIGHT_CELLS))
        MAP_SET.call(samples, spec, sampleSurface(spec, name, MAP_GET.call(fields, name), diagnostics))
    }
    return { samples, diagnostics }
}

const isHoistableBinding = value => isAnimationDescriptor(value) && !hasBinderSignal(value)

const TRANSFORM_CHANNELS = ['position', 'rotation', 'scale']
function isTransformChannel(channel) {
    for (let i = 0; i < TRANSFORM_CHANNELS.length; i++) {
        if (TRANSFORM_CHANNELS[i] === channel) return true
    }
    return false
}

const ROTATION_RANGE = Object.freeze({ min: 0, max: 360 })

function formatNodeScope(id) {
    if (typeof id === 'string') return id
    if (typeof id === 'symbol') return id.toString()
    try {
        return String(id)
    } catch {
        try {
            return Object.prototype.toString.call(id)
        } catch {
            return 'node'
        }
    }
}

/**
 * Evaluate one binding to a percentage and map it onto the channel's range.
 *
 * `externalState` is the pipeline's own `{ midi, audio }` record. When it is
 * absent — no host input yet, or the loop-start sanitization pass — the
 * evaluators return the descriptor's own minimum, which is the same contract
 * the pipeline honours for an effect uniform with no MidiState/AudioState set.
 * There is no path here that yields NaN.
 */
function ownBindingProp(obj, key) {
    return obj && typeof obj === 'object' && !Array.isArray(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function bindingValue(binding, normalizedTime, externalState, nowMs, cache) {
    const descriptor = ownBindingProp(binding, 'descriptor')
    if (isSceneSignal(descriptor)) {
        try {
            // Hoisting needs a valid scalar before the first frame, but it
            // must not consume a step on the live clock.
            if (!cache) {
                cache = new Map()
                const nodes = statefulNodes([descriptor])
                if (nodes.length) sampleStateful(nodes, new SceneSignalClock(), normalizedTime, cache)
            }
            return evaluateSignal(descriptor, normalizedTime, cache)
        } catch (error) {
            error.message = `${formatNodeScope(ownBindingProp(binding, 'scope'))}.${formatNodeScope(ownBindingProp(binding, 'field'))}: ${error.message}`
            throw error
        }
    }
    let percentage
    const descriptorType = descriptor && typeof descriptor === 'object' && Object.hasOwn(descriptor, 'type') ? descriptor.type : undefined
    switch (descriptorType) {
        case 'Midi':
            {
                const aggregateState = (externalState && typeof externalState === 'object' && !Array.isArray(externalState) && Object.hasOwn(externalState, 'midi'))
                    ? (externalState.midi ?? null)
                    : null
                const getPortState = aggregateState?.getPortState
                const selectedState = typeof getPortState === 'function'
                    ? getPortState.call(aggregateState, descriptor)
                    : aggregateState
                percentage = evaluateMidi(descriptor, selectedState, nowMs)
            }
            break
        case 'Audio':
            {
                const audioState = (externalState && typeof externalState === 'object' && !Array.isArray(externalState) && Object.hasOwn(externalState, 'audio'))
                    ? (externalState.audio ?? null)
                    : null
                percentage = evaluateAudio(descriptor, audioState)
            }
            break
        default:
            percentage = evaluateOscillator(descriptor, normalizedTime)
    }
    const range = ownBindingProp(binding, 'range')
    if (!range || typeof range !== 'object' || Array.isArray(range) ||
        !Object.hasOwn(range, 'min') || !Object.hasOwn(range, 'max')) {
        return percentage
    }
    const min = range.min
    if (!Number.isFinite(min)) return percentage
    const max = ownBindingProp(range, 'max')
    if (!Number.isFinite(max)) return percentage
    const span = max - min
    if (!Number.isFinite(span)) {
        return min * (1 - percentage) + max * percentage
    }
    return min + percentage * span
}

function safeArrayLength(list) {
    const length = list.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : 0
}

function* ownItems(list) {
    for (let i = 0, end = safeArrayLength(list); i < end; i++) {
        if (Object.hasOwn(list, i)) yield list[i]
    }
}

function snapshotList(items) {
    if (!Array.isArray(items)) {
        const iterator = items[Symbol.iterator]
        if (typeof iterator !== 'function') return []
        return Array.from({ [Symbol.iterator]: () => iterator.call(items) })
    }
    const result = []
    const count = safeArrayLength(items)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(items, i)) defineOwnProperty(result, result.length, items[i])
    }
    return result
}

function hoistScalar(bindings, target, channel, range, meta, now) {
    if (!target || typeof target !== 'object' || !Object.hasOwn(target, channel)) return
    const descriptor = target[channel]
    if (!isHoistableBinding(descriptor)) return
    const binding = {
        target,
        channel,
        index: null,
        descriptor,
        range,
        ...meta
    }
    defineOwnProperty(bindings, bindings.length, binding)
    writeBindingSlot(target, channel, bindingValue(binding, 0, null, now))
}

function hoistVector(bindings, target, channel, arr, range, meta, now) {
    if (!target || typeof target !== 'object' || !Array.isArray(arr)) return
    const length = safeArrayLength(arr)
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(arr, i)) continue
        const descriptor = arr[i]
        if (!isHoistableBinding(descriptor)) continue
        const binding = {
            target,
            channel,
            index: i,
            descriptor,
            range,
            ...meta
        }
        defineOwnProperty(bindings, bindings.length, binding)
        writeBindingSlot(arr, i, bindingValue(binding, 0, null, now))
    }
}

/**
 * Walk the tree's nodes, lights, materials, environment, settings, fog and gi for
 * animation descriptors, sanitize them to their loop-start values in place, and
 * return binding records.
 *
 * @param {SceneTree} tree - Tree built by SceneTree.fromIR
 * @returns {Array<{target, channel, index, descriptor, range, kind, scope, field}>}
 */
export function collectBindings(tree, loopDuration = 10, camera = null) {
    const bindings = []
    if (!tree || typeof tree !== 'object' || Array.isArray(tree)) return bindings
    const now = Date.now()
    const visited = new Set()

    const scanNode = (node) => {
        if (!node || typeof node !== 'object' || SET_HAS.call(visited, node)) return
        SET_ADD.call(visited, node)
        const id = ownBindingProp(node, 'id')
        const nodeScope = id == null ? 'node' : formatNodeScope(id)
        for (const channel of ownItems(TRANSFORM_CHANNELS)) {
            const arrKey = `_${channel}`
            const arr = Object.hasOwn(node, arrKey) ? node[arrKey] : null
            hoistVector(bindings, node, channel, arr, channel === 'rotation' ? ROTATION_RANGE : null,
                { kind: 'transform', scope: nodeScope, field: channel }, now)
        }
        const replication = Object.hasOwn(node, 'replication') ? node.replication : null
        if (replication && typeof replication === 'object') {
            for (const channel of ownItems(REPLICATE_VECTORS)) {
                const angle = channel === 'rotation' || channel === 'orientation'
                const arr = Object.hasOwn(replication, channel) ? replication[channel] : null
                hoistVector(bindings, replication, channel, arr,
                    angle ? ROTATION_RANGE : null, { kind: 'vector', scope: nodeScope, field: channel }, now)
            }
        }
        if (Object.hasOwn(node, 'threshold')) {
            hoistScalar(bindings, node, 'threshold', SCENE_BINDING_RANGES.volume.threshold, {
                kind: 'scalar',
                scope: nodeScope,
                field: 'threshold',
                min: 0,
                max: 1
            }, now)
        }
        const children = Object.hasOwn(node, 'children') ? node.children : null
        if (Array.isArray(children)) {
            const childCount = safeArrayLength(children)
            for (let i = 0; i < childCount; i++) {
                if (!Object.hasOwn(children, i)) continue
                scanNode(children[i])
            }
        } else if (children && typeof children === 'object') {
            for (const child of ownItems(snapshotList(children))) scanNode(child)
        }
    }
    scanNode(Object.hasOwn(tree, 'root') ? tree.root : null)

    // Lights: intensity (existing [0,1]), pos ([-100,100]), dir ([-1,1]), color ([0,1])
    const lights = Object.hasOwn(tree, 'lights') ? tree.lights : null
    const scanLight = (light, lightIdx) => {
        const scope = `light[${lightIdx}]`
        if (!light || typeof light !== 'object') return
        hoistScalar(bindings, light, 'intensity', null, {
            kind: 'scalar',
            scope,
            field: 'intensity',
            min: 0
        }, now)
        hoistVector(bindings, light, 'position', Object.hasOwn(light, '_position') ? light._position : null, SCENE_BINDING_RANGES.light.pos, {
            kind: 'light-vector',
            scope,
            field: 'pos'
        }, now)
        hoistVector(bindings, light, 'direction', Object.hasOwn(light, 'direction') ? light.direction : null, SCENE_BINDING_RANGES.light.dir, {
            kind: 'light-vector',
            scope,
            field: 'dir'
        }, now)
        hoistVector(bindings, light, 'color', Object.hasOwn(light, 'color') ? light.color : null, SCENE_BINDING_RANGES.light.color, {
            kind: 'light-vector',
            scope,
            field: 'color',
            nonNegative: true
        }, now)
    }
    if (Array.isArray(lights)) {
        const lightCount = safeArrayLength(lights)
        for (let i = 0; i < lightCount; i++) {
            if (!Object.hasOwn(lights, i)) continue
            scanLight(lights[i], i)
        }
    } else if (lights && typeof lights === 'object') {
        let lightIdx = 0
        for (const light of ownItems(snapshotList(lights))) scanLight(light, lightIdx++)
    }

    // Materials: baseColor (solid.color / surface.tint), uvScale, uvOffset, pbr.metallic/roughness, emission
    const materials = Object.hasOwn(tree, 'materials') ? tree.materials : null
    if (materials && typeof materials === 'object' && !Array.isArray(materials)) {
        for (const { 0: matKey, 1: mat } of ownItems(Object.entries(materials))) {
            if (!mat || typeof mat !== 'object') continue
            const colorField = Object.hasOwn(mat, 'albedoSurface') && mat.albedoSurface ? 'surface.tint' : 'solid.color'
            hoistVector(bindings, mat, 'baseColor', Object.hasOwn(mat, 'baseColor') ? mat.baseColor : null, SCENE_BINDING_RANGES.material.baseColor, {
                kind: 'vector',
                scope: matKey,
                field: colorField,
                nonNegative: true
            }, now)
            hoistVector(bindings, mat, 'uvScale', Object.hasOwn(mat, 'uvScale') ? mat.uvScale : null, SCENE_BINDING_RANGES.material.uvScale, {
                kind: 'vector',
                scope: matKey,
                field: 'surface.uvScale'
            }, now)
            hoistVector(bindings, mat, 'uvOffset', Object.hasOwn(mat, 'uvOffset') ? mat.uvOffset : null, SCENE_BINDING_RANGES.material.uvOffset, {
                kind: 'vector',
                scope: matKey,
                field: 'surface.uvOffset'
            }, now)
            const pbr = Object.hasOwn(mat, 'pbr') ? mat.pbr : null
            if (pbr && typeof pbr === 'object') {
                hoistScalar(bindings, pbr, 'metallic', SCENE_BINDING_RANGES.material.metallic, {
                    kind: 'scalar',
                    scope: matKey,
                    field: 'pbr.metallic',
                    min: 0,
                    max: 1
                }, now)
                hoistScalar(bindings, pbr, 'roughness', SCENE_BINDING_RANGES.material.roughness, {
                    kind: 'scalar',
                    scope: matKey,
                    field: 'pbr.roughness',
                    min: 0,
                    max: 1
                }, now)
            }
            if (Object.hasOwn(mat, 'blend')) {
                hoistScalar(bindings, mat.blend, 'opacity', SCENE_BINDING_RANGES.material.opacity, {
                    kind: 'scalar', scope: matKey, field: 'blend.opacity', min: 0, max: 1
                }, now)
            }
            hoistScalar(bindings, mat, 'emission', SCENE_BINDING_RANGES.material.emission, {
                kind: 'scalar',
                scope: matKey,
                field: 'emit.strength',
                min: 0
            }, now)
        }
    }

    // Environment: intensity ([0, 8])
    const environment = Object.hasOwn(tree, 'environment') ? tree.environment : null
    if (environment && typeof environment === 'object') {
        hoistScalar(bindings, environment, 'intensity', SCENE_BINDING_RANGES.environment.intensity, {
            kind: 'scalar',
            scope: 'environment',
            field: 'intensity',
            min: 0
        }, now)
    }

    // Scene settings: ambient, exposure, reflections, ssao, ssaoRadius, background/sky/ground
    const settings = Object.hasOwn(tree, 'settings') ? tree.settings : null
    if (settings && typeof settings === 'object') {
        const s = settings
        const scalarDefs = [
            ['ambient', SCENE_BINDING_RANGES.scene.ambient, 0],
            ['exposure', SCENE_BINDING_RANGES.scene.exposure, 0],
            ['reflections', SCENE_BINDING_RANGES.scene.reflections, 0],
            ['ssao', SCENE_BINDING_RANGES.scene.ssao, 0],
            ['ssaoRadius', SCENE_BINDING_RANGES.scene.ssaoRadius, 1e-6]
        ]
        for (const { 0: field, 1: range, 2: min } of ownItems(scalarDefs)) {
            hoistScalar(bindings, s, field, range, {
                kind: 'scalar',
                scope: 'scene',
                field,
                min
            }, now)
        }
        for (const field of ownItems(['background', 'sky', 'ground'])) {
            hoistVector(bindings, s, field, Object.hasOwn(s, field) ? s[field] : null, SCENE_BINDING_RANGES.scene[field], {
                kind: 'vector',
                scope: 'scene',
                field,
                nonNegative: true
            }, now)
        }
    }

    // Fog: near, far, density, color
    const fog = Object.hasOwn(tree, 'fog') ? tree.fog : null
    if (fog && typeof fog === 'object') {
        for (const field of ownItems(['near', 'far', 'density'])) {
            hoistScalar(bindings, fog, field, SCENE_BINDING_RANGES.fog[field], {
                kind: 'fog',
                scope: 'fog',
                field,
                min: 0
            }, now)
        }
        hoistVector(bindings, fog, 'color', Object.hasOwn(fog, 'color') ? fog.color : null, SCENE_BINDING_RANGES.fog.color, {
            kind: 'vector',
            scope: 'fog',
            field: 'color',
            nonNegative: true
        }, now)
    }

    const gi = Object.hasOwn(tree, 'gi') ? tree.gi : null
    if (gi && typeof gi === 'object') {
        for (const field of ownItems(['intensity', 'radius'])) {
            hoistScalar(bindings, gi, field, SCENE_BINDING_RANGES.gi[field], {
                kind: 'gi',
                scope: 'gi',
                field,
                min: SCENE_BINDING_RANGES.gi[field].min,
                max: SCENE_BINDING_RANGES.gi[field].max
            }, now)
        }
    }

    const treeDescriptors = []
    for (const binding of ownItems(bindings)) defineOwnProperty(treeDescriptors, treeDescriptors.length, binding.descriptor)
    const treeIds = new Set()
    for (const node of ownItems(statefulNodes(treeDescriptors))) {
        const args = node.args
        const id = Object.hasOwn(args, 0) ? args[0] : undefined
        if (id !== undefined) SET_ADD.call(treeIds, id)
    }
    const descriptors = []
    for (const descriptor of ownItems(treeDescriptors)) defineOwnProperty(descriptors, descriptors.length, descriptor)
    const cameraInfo = collectCameraFieldDescriptors(camera)
    if (cameraInfo) {
        for (const descriptor of ownItems(cameraInfo.descriptors)) defineOwnProperty(descriptors, descriptors.length, descriptor)
    }
    attachSignalSampling(bindings, descriptors, loopDuration, treeIds, cameraInfo?.fieldsById ?? null)
    return bindings
}

function collectCameraFieldDescriptors(camera) {
    const fields = camera && typeof camera === 'object' && !Array.isArray(camera) && Object.hasOwn(camera, 'fields')
        ? camera.fields
        : null
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return null
    const descriptors = []
    const fieldsById = new Map()
    for (const { 0: name, 1: value } of ownItems(Object.entries(fields))) {
        defineOwnProperty(descriptors, descriptors.length, value)
        for (const node of ownItems(statefulNodes([value]))) {
            const args = node.args
            const id = Object.hasOwn(args, 0) ? args[0] : undefined
            if (id === undefined) continue
            let owners = MAP_GET.call(fieldsById, id)
            if (!owners) {
                owners = new Set()
                MAP_SET.call(fieldsById, id, owners)
            }
            SET_ADD.call(owners, name)
        }
    }
    return { descriptors, fieldsById }
}

function allFieldsSkipped(owners, skipped) {
    let allSkipped = true
    SET_FOR_EACH.call(owners, field => {
        if (!SET_HAS.call(skipped, field)) allSkipped = false
    })
    return allSkipped
}

function partitionSignalNodes(nodes, skippedCameraFields, alwaysActiveIds, cameraFieldsById) {
    if (!skippedCameraFields || !cameraFieldsById || SET_SIZE.call(skippedCameraFields) === 0) {
        return { active: nodes, skippedIds: null }
    }
    const active = []
    let skippedIds = null
    for (const node of ownItems(nodes)) {
        const args = node.args
        const id = Object.hasOwn(args, 0) ? args[0] : undefined
        if (id === undefined || (alwaysActiveIds && SET_HAS.call(alwaysActiveIds, id))) {
            defineOwnProperty(active, active.length, node)
            continue
        }
        const owners = MAP_GET.call(cameraFieldsById, id)
        if (!owners || !allFieldsSkipped(owners, skippedCameraFields)) {
            defineOwnProperty(active, active.length, node)
            continue
        }
        if (!skippedIds) skippedIds = new Set()
        SET_ADD.call(skippedIds, id)
    }
    return { active, skippedIds }
}

function attachSignalSampling(target, descriptors, loopDuration, alwaysActiveIds = null, cameraFieldsById = null) {
    const nodes = statefulNodes(descriptors)
    if (!nodes.length) return false
    const clock = new SceneSignalClock(loopDuration, { resetOnJump: true })
    Object.defineProperty(target, 'signalClock', { __proto__: null, value: clock })
    Object.defineProperty(target, 'sampleSignals', {
        __proto__: null,
        value: (phase, cache, skippedCameraFields = null) => {
            const { active, skippedIds } = partitionSignalNodes(nodes, skippedCameraFields, alwaysActiveIds, cameraFieldsById)
            return sampleStateful(
                active,
                clock,
                phase,
                cache,
                skippedCameraFields !== null ? { seedMissing: true, skippedIds } : null
            )
        }
    })
    return true
}

/**
 * Build signal sampling state for a standalone program camera when no scene
 * tree is compiled. Returns null when the camera uses no stateful signals.
 *
 * @param {{fields?: object}|null|undefined} camera
 * @param {number} [loopDuration=10]
 * @returns {Array|null}
 */
export function collectCameraBindings(camera, loopDuration = 10) {
    const cameraInfo = collectCameraFieldDescriptors(camera)
    if (!cameraInfo) return null
    const bindings = []
    return attachSignalSampling(bindings, cameraInfo.descriptors, loopDuration, null, cameraInfo.fieldsById) ? bindings : null
}

/**
 * Where a binding writes, the value there before the write, and the node to notify.
 * @returns {{holder: object, key: string|number, node: object|null, value: unknown}|null} null for a binding without a place
 */
function bindingPlace(b) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return null
    const target = ownBindingProp(b, 'target')
    const descriptor = ownBindingProp(b, 'descriptor')
    if (!target || typeof target !== 'object' || !descriptor || typeof descriptor !== 'object') {
        return null
    }
    const channel = ownBindingProp(b, 'channel')
    if (typeof channel !== 'string' || !channel || SET_HAS.call(UNSAFE_CHANNEL_KEYS, channel)) return null
    const kind = ownBindingProp(b, 'kind')
    const index = ownBindingProp(b, 'index')
    const transform = kind === 'transform' || (kind === undefined && isTransformChannel(channel))
    const position = kind === 'light-vector' && channel === 'position'
    if (transform || kind === 'light-vector' || kind === 'vector' || channel === 'color') {
        const arrKey = transform || position ? `_${channel}` : channel
        const arr = Object.hasOwn(target, arrKey) ? target[arrKey] : null
        if (!Array.isArray(arr) || !Number.isInteger(index) || index < 0 || index >= safeArrayLength(arr) || !Object.hasOwn(arr, index)) return null
        return { holder: arr, key: index, node: transform || position ? target : null, value: arr[index] }
    }
    if (!Object.hasOwn(target, channel)) return null
    const value = target[channel]
    if (Array.isArray(value) || ArrayBuffer.isView(value)) return null
    return { holder: target, key: channel, node: null, value }
}

function writePlace(place, value, kept) {
    const { holder, key, node } = place
    writeBindingSlot(holder, key, value)
    if (kept) defineOwnProperty(kept, kept.length, place)
    const markDirty = node?._markDirty
    if (typeof markDirty === 'function') markDirty.call(node)
}

function restorePlaces(kept, failures = []) {
    // Several bindings can have written the same component.
    for (let i = kept.length - 1; i >= 0; i--) {
        try {
            writePlace(kept[i], kept[i].value)
        } catch (error) {
            if (!failures.length) defineOwnProperty(failures, failures.length, error)
        }
    }
    if (failures.length) throw failures[0]
}

/**
 * Keep the values that the targets of these bindings hold now.
 * @param {Array} bindings - From collectBindings
 * @returns {() => void} Gives them back, without evaluating or checking anything
 */
export function keepBindingValues(bindings) {
    const kept = []
    if (Array.isArray(bindings)) {
        const count = safeArrayLength(bindings)
        for (let i = 0; i < count; i++) {
            if (!Object.hasOwn(bindings, i)) continue
            const place = bindingPlace(bindings[i])
            if (place) defineOwnProperty(kept, kept.length, place)
        }
    }
    const restoreClock = bindings && Object.hasOwn(bindings, 'signalClock') ? bindings.signalClock?.keep() : undefined
    return () => {
        restoreClock?.()
        restorePlaces(kept)
    }
}

/**
 * Advance all bindings to the given loop position and external input state,
 * then validate every evaluated tuple before GPU upload.
 *
 * @param {Array} bindings - From collectBindings
 * @param {number} normalizedTime - Shared animation loop position in [0, 1]
 * @param {{midi: ?object, audio: ?object}} [externalState] - The pipeline's
 *   externalState record, so scene bindings and effect uniforms read one
 *   MidiState and one AudioState. Omitted, midi/audio bindings hold at their
 *   descriptor minimum.
 */
export function evaluateBindings(bindings, normalizedTime, externalState = null) {
    if (!bindings || typeof bindings === 'string') return
    // One timestamp for the whole frame: the pipeline reads Date.now() per
    // MIDI uniform, but a frame is a single instant and sharing it keeps every
    // trigger falloff in a scene consistent with itself.
    const now = Date.now()
    const list = snapshotList(bindings)
    for (let i = 0; i < list.length; i++) {
        const binding = list[i]
        const saved = Object.create(null)
        for (const key of ownItems(['target', 'channel', 'kind', 'index', 'descriptor', 'range', 'scope', 'field', 'min', 'max', 'nonNegative'])) {
            saved[key] = ownBindingProp(binding, key)
        }
        list[i] = saved
    }
    const cache = new Map()
    if (Object.hasOwn(bindings, 'sampleSignals')) bindings.sampleSignals?.(normalizedTime, cache)
    const kept = []
    try {
        for (const binding of ownItems(list)) {
            const place = bindingPlace(binding)
            if (!place) continue
            writePlace(place, bindingValue(binding, normalizedTime, externalState, now, cache), kept)
        }
        validateEvaluatedSceneBindings(null, list)
    } catch (error) {
        restorePlaces(kept, [error])
    }
}

export { validateEvaluatedSceneBindings }
