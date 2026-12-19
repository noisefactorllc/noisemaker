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
import { evaluateSignal, hasBinderSignal, isSceneSignal } from './signals.js'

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
function bindingValue(binding, normalizedTime, externalState, nowMs, cache) {
    if (isSceneSignal(binding.descriptor)) {
        try {
            return evaluateSignal(binding.descriptor, normalizedTime, cache)
        } catch (error) {
            error.message = `${binding.scope}.${binding.field}: ${error.message}`
            throw error
        }
    }
    let percentage
    switch (binding.descriptor.type) {
        case 'Midi':
            {
                const aggregateState = (externalState && typeof externalState === 'object')
                    ? (externalState.midi ?? null)
                    : null
                const selectedState = (aggregateState && typeof aggregateState.getPortState === 'function')
                    ? aggregateState.getPortState(binding.descriptor)
                    : aggregateState
                percentage = evaluateMidi(binding.descriptor, selectedState, nowMs)
            }
            break
        case 'Audio':
            {
                const audioState = (externalState && typeof externalState === 'object')
                    ? (externalState.audio ?? null)
                    : null
                percentage = evaluateAudio(binding.descriptor, audioState)
            }
            break
        default:
            percentage = evaluateOscillator(binding.descriptor, normalizedTime)
    }
    if (!binding.range || typeof binding.range !== 'object' || !Number.isFinite(binding.range.min) || !Number.isFinite(binding.range.max)) {
        return percentage
    }
    const span = binding.range.max - binding.range.min
    if (!Number.isFinite(span)) {
        return binding.range.min * (1 - percentage) + binding.range.max * percentage
    }
    return binding.range.min + percentage * span
}

function hoistScalar(bindings, target, channel, range, meta, now) {
    if (!target || typeof target !== 'object') return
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
 * Walk the tree's nodes, lights, materials, environment, settings, and fog for
 * animation descriptors, sanitize them to their loop-start values in place, and
 * return binding records.
 *
 * @param {SceneTree} tree - Tree built by SceneTree.fromIR
 * @returns {Array<{target, channel, index, descriptor, range, kind, scope, field}>}
 */
export function collectBindings(tree) {
    const bindings = []
    if (!tree || typeof tree !== 'object') return bindings
    const now = Date.now()
    const visited = new Set()

    const scanNode = (node) => {
        if (!node || typeof node !== 'object' || visited.has(node)) return
        visited.add(node)
        const nodeScope = node.id != null ? formatNodeScope(node.id) : 'node'
        for (const channel of TRANSFORM_CHANNELS) {
            const arr = node[`_${channel}`]
            if (!Array.isArray(arr)) continue
            for (let i = 0; i < arr.length; i++) {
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
        if (node.replication) {
            for (const channel of REPLICATE_VECTORS) {
                const angle = channel === 'rotation' || channel === 'orientation'
                hoistVector(bindings, node.replication, channel, node.replication[channel],
                    angle ? ROTATION_RANGE : null, { kind: 'vector', scope: nodeScope, field: channel }, now)
            }
        }
        if (isHoistableBinding(node.threshold)) {
            hoistScalar(bindings, node, 'threshold', SCENE_BINDING_RANGES.volume.threshold, {
                kind: 'scalar',
                scope: nodeScope,
                field: 'threshold',
                min: 0,
                max: 1
            }, now)
        }
        const children = node.children
        if (children && typeof children === 'object' && typeof children[Symbol.iterator] === 'function') {
            for (const child of children) scanNode(child)
        }
    }
    scanNode(tree.root)

    // Lights: intensity (existing [0,1]), pos ([-100,100]), dir ([-1,1]), color ([0,1])
    const lights = tree.lights
    if (lights && typeof lights === 'object' && typeof lights[Symbol.iterator] === 'function') {
        let lightIdx = 0
        for (const light of lights) {
            const scope = `light[${lightIdx++}]`
            if (!light || typeof light !== 'object') continue
            hoistScalar(bindings, light, 'intensity', null, {
                kind: 'scalar',
                scope,
                field: 'intensity',
                min: 0
            }, now)
            hoistVector(bindings, light, 'position', light._position, SCENE_BINDING_RANGES.light.pos, {
                kind: 'light-vector',
                scope,
                field: 'pos'
            }, now)
            hoistVector(bindings, light, 'direction', light.direction, SCENE_BINDING_RANGES.light.dir, {
                kind: 'light-vector',
                scope,
                field: 'dir'
            }, now)
            hoistVector(bindings, light, 'color', light.color, SCENE_BINDING_RANGES.light.color, {
                kind: 'light-vector',
                scope,
                field: 'color',
                nonNegative: true
            }, now)
        }
    }

    // Materials: baseColor (solid.color / surface.tint), uvScale, uvOffset, pbr.metallic/roughness, emission
    if (tree.materials && typeof tree.materials === 'object' && !Array.isArray(tree.materials)) {
        for (const [matKey, mat] of Object.entries(tree.materials)) {
            if (!mat || typeof mat !== 'object') continue
            const colorField = mat.albedoSurface ? 'surface.tint' : 'solid.color'
            hoistVector(bindings, mat, 'baseColor', mat.baseColor, SCENE_BINDING_RANGES.material.baseColor, {
                kind: 'vector',
                scope: matKey,
                field: colorField,
                nonNegative: true
            }, now)
            hoistVector(bindings, mat, 'uvScale', mat.uvScale, SCENE_BINDING_RANGES.material.uvScale, {
                kind: 'vector',
                scope: matKey,
                field: 'surface.uvScale'
            }, now)
            hoistVector(bindings, mat, 'uvOffset', mat.uvOffset, SCENE_BINDING_RANGES.material.uvOffset, {
                kind: 'vector',
                scope: matKey,
                field: 'surface.uvOffset'
            }, now)
            if (mat.pbr && typeof mat.pbr === 'object') {
                hoistScalar(bindings, mat.pbr, 'metallic', SCENE_BINDING_RANGES.material.metallic, {
                    kind: 'scalar',
                    scope: matKey,
                    field: 'pbr.metallic',
                    min: 0,
                    max: 1
                }, now)
                hoistScalar(bindings, mat.pbr, 'roughness', SCENE_BINDING_RANGES.material.roughness, {
                    kind: 'scalar',
                    scope: matKey,
                    field: 'pbr.roughness',
                    min: 0,
                    max: 1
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
    if (tree.environment && typeof tree.environment === 'object') {
        hoistScalar(bindings, tree.environment, 'intensity', SCENE_BINDING_RANGES.environment.intensity, {
            kind: 'scalar',
            scope: 'environment',
            field: 'intensity',
            min: 0
        }, now)
    }

    // Scene settings: ambient, exposure, reflections, ssao, ssaoRadius, background/sky/ground
    if (tree.settings && typeof tree.settings === 'object') {
        const s = tree.settings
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
            hoistVector(bindings, s, field, s[field], SCENE_BINDING_RANGES.scene[field], {
                kind: 'vector',
                scope: 'scene',
                field,
                nonNegative: true
            }, now)
        }
    }

    // Fog: near, far, density, color
    const fog = tree.fog
    if (fog && typeof fog === 'object') {
        for (const field of ['near', 'far', 'density']) {
            hoistScalar(bindings, fog, field, SCENE_BINDING_RANGES.fog[field], {
                kind: 'fog',
                scope: 'fog',
                field,
                ...(field === 'density' && { min: 0 })
            }, now)
        }
        hoistVector(bindings, fog, 'color', fog.color, SCENE_BINDING_RANGES.fog.color, {
            kind: 'vector',
            scope: 'fog',
            field: 'color',
            nonNegative: true
        }, now)
    }

    return bindings
}

function applyBinding(b, normalizedTime, externalState, now, cache) {
    if (!b || typeof b !== 'object' || !b.target || typeof b.target !== 'object' || !b.descriptor || typeof b.descriptor !== 'object') {
        return
    }
    if (b.kind === 'transform' || (b.kind === undefined && typeof b.channel === 'string' && TRANSFORM_CHANNELS.includes(b.channel))) {
        const arr = b.target[`_${b.channel}`]
        if (!Array.isArray(arr) || !Number.isInteger(b.index) || b.index < 0 || b.index >= arr.length) return
        arr[b.index] = bindingValue(b, normalizedTime, externalState, now, cache)
        if (typeof b.target._markDirty === 'function') b.target._markDirty()
        return
    }
    if (b.kind === 'light-vector') {
        const arr = b.channel === 'position' ? b.target._position : b.target[b.channel]
        if (!Array.isArray(arr) || !Number.isInteger(b.index) || b.index < 0 || b.index >= arr.length) return
        arr[b.index] = bindingValue(b, normalizedTime, externalState, now, cache)
        if (b.channel === 'position' && typeof b.target._markDirty === 'function') b.target._markDirty()
        return
    }
    if (b.kind === 'vector' || b.channel === 'color') {
        const arr = b.target[b.channel]
        if (!Array.isArray(arr) || !Number.isInteger(b.index) || b.index < 0 || b.index >= arr.length) return
        arr[b.index] = bindingValue(b, normalizedTime, externalState, now, cache)
        return
    }
    if (typeof b.channel !== 'string' || !b.channel || UNSAFE_CHANNEL_KEYS.has(b.channel)) return
    b.target[b.channel] = bindingValue(b, normalizedTime, externalState, now, cache)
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
    const list = Array.isArray(bindings)
        ? bindings
        : (typeof bindings[Symbol.iterator] === 'function' ? [...bindings] : null)
    if (!list) return
    const cache = new Map()
    for (let i = 0; i < list.length; i++) applyBinding(list[i], normalizedTime, externalState, now, cache)
    validateEvaluatedSceneBindings(null, list)
}

export { validateEvaluatedSceneBindings }
