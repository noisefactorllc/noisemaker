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

/** A point count bounds the slot range, not the number of survivors. */
export function sampleScatter(spec, field, diagnostics) {
    const { layout, options, count, source } = spec
    if (layout === 'points') {
        if (!field) diagnostics.push({ severity: 'warning', code: 'missing-source', source })
        const xyz0 = field ? field.data.subarray(0, count * 4) : new Float32Array(0)
        const result = scatterStream({
            space: 'image', boundary: 'open', ...options, owner: 'stream', velocityMode: 'controls',
            source: { xyz0 }
        })
        for (const item of result.diagnostics) diagnostics.push({ ...item, source })
        return result.instances
    }
    let grid
    if (field) {
        const { width, height, data } = field
        grid = { width, height, channels: 4, data }
        if (layout === 'volume') {
            if (height !== width * width) throw new RangeError('scatter() requires a cubic volume atlas')
            grid.depth = grid.height = width
        }
    }
    const messages = []
    const rows = scatterWeighted({ ...options, mode: layout, count, source: grid, diagnostics: messages })
    for (const item of messages) diagnostics.push({ ...item, source })
    return rows
}

/** One snapshot per surface, one placement per template for this draw. */
export async function bindScatterSources(specs, pipeline) {
    const fields = new Map()
    const samples = new Map()
    const diagnostics = []
    for (const spec of specs) {
        const name = spec.source
        if (!fields.has(name)) fields.set(name, await pipeline.readScatterSurface(name, MAX_WEIGHT_CELLS))
        samples.set(spec, sampleScatter(spec, fields.get(name), diagnostics))
    }
    return { samples, diagnostics }
}

const isHoistableBinding = value => isAnimationDescriptor(value) && !hasBinderSignal(value)

const TRANSFORM_CHANNELS = ['position', 'rotation', 'scale']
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
                const selectedState = (aggregateState && typeof aggregateState.getPortState === 'function')
                    ? aggregateState.getPortState(descriptor)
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
    const hasRange = Boolean(
        range &&
        typeof range === 'object' &&
        !Array.isArray(range) &&
        Object.hasOwn(range, 'min') &&
        Object.hasOwn(range, 'max') &&
        typeof range.min === 'number' &&
        typeof range.max === 'number' &&
        Number.isFinite(range.min) &&
        Number.isFinite(range.max)
    )
    if (!hasRange) {
        return percentage
    }
    const span = range.max - range.min
    if (!Number.isFinite(span)) {
        return range.min * (1 - percentage) + range.max * percentage
    }
    return range.min + percentage * span
}

function hoistScalar(bindings, target, channel, range, meta, now) {
    if (!target || typeof target !== 'object' || !Object.hasOwn(target, channel)) return
    if (!isHoistableBinding(target[channel])) return
    const binding = {
        target,
        channel,
        index: null,
        descriptor: target[channel],
        range,
        ...meta
    }
    bindings.push(binding)
    target[channel] = bindingValue(binding, 0, null, now)
}

function hoistVector(bindings, target, channel, arr, range, meta, now) {
    if (!target || typeof target !== 'object' || !Array.isArray(arr)) return
    for (let i = 0; i < arr.length; i++) {
        if (!Object.hasOwn(arr, i)) continue
        if (!isHoistableBinding(arr[i])) continue
        const binding = {
            target,
            channel,
            index: i,
            descriptor: arr[i],
            range,
            ...meta
        }
        bindings.push(binding)
        arr[i] = bindingValue(binding, 0, null, now)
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
        if (!node || typeof node !== 'object' || visited.has(node)) return
        visited.add(node)
        const nodeScope = Object.hasOwn(node, 'id') && node.id != null ? formatNodeScope(node.id) : 'node'
        for (const channel of TRANSFORM_CHANNELS) {
            const arrKey = `_${channel}`
            const arr = Object.hasOwn(node, arrKey) ? node[arrKey] : null
            if (!Array.isArray(arr)) continue
            for (let i = 0; i < arr.length; i++) {
                if (!Object.hasOwn(arr, i)) continue
                if (isHoistableBinding(arr[i])) {
                    const binding = {
                        target: node,
                        channel,
                        index: i,
                        descriptor: arr[i],
                        range: channel === 'rotation' ? ROTATION_RANGE : null,
                        kind: 'transform',
                        scope: nodeScope,
                        field: channel
                    }
                    bindings.push(binding)
                    arr[i] = bindingValue(binding, 0, null, now)
                }
            }
        }
        const replication = Object.hasOwn(node, 'replication') ? node.replication : null
        if (replication && typeof replication === 'object') {
            for (const channel of REPLICATE_VECTORS) {
                const angle = channel === 'rotation' || channel === 'orientation'
                const arr = Object.hasOwn(replication, channel) ? replication[channel] : null
                hoistVector(bindings, replication, channel, arr,
                    angle ? ROTATION_RANGE : null, { kind: 'vector', scope: nodeScope, field: channel }, now)
            }
        }
        if (Object.hasOwn(node, 'threshold') && isHoistableBinding(node.threshold)) {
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
            for (let i = 0; i < children.length; i++) {
                if (!Object.hasOwn(children, i)) continue
                scanNode(children[i])
            }
        } else if (children && typeof children === 'object' && typeof children[Symbol.iterator] === 'function') {
            for (const child of children) scanNode(child)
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
        for (let i = 0; i < lights.length; i++) {
            if (!Object.hasOwn(lights, i)) continue
            scanLight(lights[i], i)
        }
    } else if (lights && typeof lights === 'object' && typeof lights[Symbol.iterator] === 'function') {
        let lightIdx = 0
        for (const light of lights) scanLight(light, lightIdx++)
    }

    // Materials: baseColor (solid.color / surface.tint), uvScale, uvOffset, pbr.metallic/roughness, emission
    const materials = Object.hasOwn(tree, 'materials') ? tree.materials : null
    if (materials && typeof materials === 'object' && !Array.isArray(materials)) {
        for (const [matKey, mat] of Object.entries(materials)) {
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
        for (const [field, range, min] of scalarDefs) {
            hoistScalar(bindings, s, field, range, {
                kind: 'scalar',
                scope: 'scene',
                field,
                min
            }, now)
        }
        for (const field of ['background', 'sky', 'ground']) {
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
        for (const field of ['near', 'far', 'density']) {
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
        for (const field of ['intensity', 'radius']) {
            hoistScalar(bindings, gi, field, SCENE_BINDING_RANGES.gi[field], {
                kind: 'gi',
                scope: 'gi',
                field,
                min: SCENE_BINDING_RANGES.gi[field].min,
                max: SCENE_BINDING_RANGES.gi[field].max
            }, now)
        }
    }

    const nodes = statefulNodes([...bindings.map(b => b.descriptor), ...Object.values(camera?.fields ?? {})])
    if (nodes.length) {
        const clock = new SceneSignalClock(loopDuration, { resetOnJump: true })
        Object.defineProperty(bindings, 'signalClock', { value: clock })
        Object.defineProperty(bindings, 'sampleSignals', {
            value: (phase, cache) => sampleStateful(nodes, clock, phase, cache)
        })
    }
    return bindings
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
    if (typeof channel !== 'string' || !channel || UNSAFE_CHANNEL_KEYS.has(channel)) return null
    const kind = ownBindingProp(b, 'kind')
    const index = ownBindingProp(b, 'index')
    const transform = kind === 'transform' || (kind === undefined && TRANSFORM_CHANNELS.includes(channel))
    const position = kind === 'light-vector' && channel === 'position'
    if (transform || kind === 'light-vector' || kind === 'vector' || channel === 'color') {
        const arrKey = transform || position ? `_${channel}` : channel
        const arr = Object.hasOwn(target, arrKey) ? target[arrKey] : null
        if (!Array.isArray(arr) || !Number.isInteger(index) || index < 0 || index >= arr.length || !Object.hasOwn(arr, index)) return null
        return { holder: arr, key: index, node: transform || position ? target : null, value: arr[index] }
    }
    if (!Object.hasOwn(target, channel)) return null
    const value = target[channel]
    if (Array.isArray(value) || ArrayBuffer.isView(value)) return null
    return { holder: target, key: channel, node: null, value }
}

function writePlace(place, value, kept) {
    const { holder, key, node } = place
    holder[key] = value
    kept?.push(place)
    if (typeof node?._markDirty === 'function') node._markDirty()
}

function restorePlaces(kept, failures = []) {
    // Several bindings can have written the same component.
    for (let i = kept.length - 1; i >= 0; i--) {
        try {
            writePlace(kept[i], kept[i].value)
        } catch (error) {
            if (!failures.length) failures.push(error)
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
        for (let i = 0; i < bindings.length; i++) {
            if (!Object.hasOwn(bindings, i)) continue
            const place = bindingPlace(bindings[i])
            if (place) kept.push(place)
        }
    }
    const restoreClock = bindings?.signalClock?.keep()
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
    let list = null
    if (Array.isArray(bindings)) {
        list = []
        for (let i = 0; i < bindings.length; i++) {
            if (Object.hasOwn(bindings, i)) list.push(bindings[i])
        }
    } else if (typeof bindings[Symbol.iterator] === 'function') {
        list = [...bindings]
    }
    if (!list) return
    const cache = new Map()
    bindings.sampleSignals?.(normalizedTime, cache)
    const kept = []
    try {
        for (const binding of list) {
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
