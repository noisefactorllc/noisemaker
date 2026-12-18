// shaders/src/scene/bindings.js
/**
 * Animation bindings: canonical osc(), midi() and audio() descriptors embedded
 * in scene IR, evaluated against the same clock and the same external input
 * state as effect uniforms.
 *
 * collectBindings() replaces descriptors with their loop-start value, then
 * evaluateBindings() advances them. The evaluators are the pipeline's own —
 * imported, not reimplemented — so a descriptor written into a scene transform
 * behaves exactly as the same call written into an effect uniform.
 */

import { evaluateOscillator, evaluateMidi, evaluateAudio } from '../runtime/pipeline.js'
import { isAnimationDescriptor } from '../rendering/scene-compiler.js'

const TRANSFORM_CHANNELS = ['position', 'rotation', 'scale']
const ROTATION_RANGE = Object.freeze({ min: 0, max: 360 })

/**
 * Evaluate one binding to a percentage and map it onto the channel's range.
 *
 * `externalState` is the pipeline's own `{ midi, audio }` record. When it is
 * absent — no host input yet, or the loop-start sanitization pass — the
 * evaluators return the descriptor's own minimum, which is the same contract
 * the pipeline honours for an effect uniform with no MidiState/AudioState set.
 * There is no path here that yields NaN.
 */
function bindingValue(binding, normalizedTime, externalState, nowMs) {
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

/**
 * Walk the tree's nodes and lights for animation descriptors, sanitize them to
 * their loop-start values in place, and return binding records.
 *
 * @param {SceneTree} tree - Tree built by SceneTree.fromIR
 * @returns {Array<{target, channel, index, descriptor, range}>}
 */
export function collectBindings(tree) {
    const bindings = []
    if (!tree || typeof tree !== 'object') return bindings
    const now = Date.now()
    const visited = new Set()

    const scanNode = (node) => {
        if (!node || typeof node !== 'object' || visited.has(node)) return
        visited.add(node)
        for (const channel of TRANSFORM_CHANNELS) {
            const arr = node[`_${channel}`]
            if (!Array.isArray(arr)) continue
            for (let i = 0; i < arr.length; i++) {
                if (isAnimationDescriptor(arr[i])) {
                    const binding = {
                        target: node,
                        channel,
                        index: i,
                        descriptor: arr[i],
                        range: channel === 'rotation' ? ROTATION_RANGE : null
                    }
                    bindings.push(binding)
                    arr[i] = bindingValue(binding, 0, null, now)
                }
            }
        }
        const children = node.children
        if (children && typeof children === 'object' && typeof children[Symbol.iterator] === 'function') {
            for (const child of children) scanNode(child)
        }
    }
    scanNode(tree.root)

    const lights = tree.lights
    if (lights && typeof lights === 'object' && typeof lights[Symbol.iterator] === 'function') {
        for (const light of lights) {
            if (!light || typeof light !== 'object') continue
            if (isAnimationDescriptor(light.intensity)) {
                const binding = {
                    target: light,
                    channel: 'intensity',
                    index: null,
                    descriptor: light.intensity,
                    range: null
                }
                bindings.push(binding)
                light.intensity = bindingValue(binding, 0, null, now)
            }
        }
    }

    const fogRanges = {
        near: { min: 0, max: 10000 },
        far: { min: 0.001, max: 10000 },
        density: { min: 0, max: 10 },
        color: { min: 0, max: 1 }
    }
    const fog = tree.fog
    if (fog && typeof fog === 'object') {
        for (const field of ['near', 'far', 'density']) {
            if (isAnimationDescriptor(fog[field])) {
                const binding = {
                    target: fog,
                    channel: field,
                    index: null,
                    descriptor: fog[field],
                    range: fogRanges[field]
                }
                bindings.push(binding)
                fog[field] = bindingValue(binding, 0, null, now)
            }
        }
        if (Array.isArray(fog.color)) {
            for (let i = 0; i < fog.color.length; i++) {
                if (isAnimationDescriptor(fog.color[i])) {
                    const binding = {
                        target: fog,
                        channel: 'color',
                        index: i,
                        descriptor: fog.color[i],
                        range: fogRanges.color
                    }
                    bindings.push(binding)
                    fog.color[i] = bindingValue(binding, 0, null, now)
                }
            }
        }
    }

    return bindings
}

function applyBinding(b, normalizedTime, externalState, now) {
    if (!b || typeof b !== 'object' || !b.target || typeof b.target !== 'object' || !b.descriptor || typeof b.descriptor !== 'object') {
        return
    }
    if (b.channel === 'intensity' || b.channel === 'near' || b.channel === 'far' || b.channel === 'density') {
        b.target[b.channel] = bindingValue(b, normalizedTime, externalState, now)
    } else if (b.channel === 'color') {
        const arr = b.target.color
        if (!Array.isArray(arr) || !Number.isInteger(b.index) || b.index < 0 || b.index >= arr.length) return
        arr[b.index] = bindingValue(b, normalizedTime, externalState, now)
    } else if (typeof b.channel === 'string' && TRANSFORM_CHANNELS.includes(b.channel)) {
        const arr = b.target[`_${b.channel}`]
        if (!Array.isArray(arr) || !Number.isInteger(b.index) || b.index < 0 || b.index >= arr.length) return
        arr[b.index] = bindingValue(b, normalizedTime, externalState, now)
        if (typeof b.target._markDirty === 'function') b.target._markDirty()
    }
}

/**
 * Advance all bindings to the given loop position and external input state.
 * Mutates transform components in place and marks nodes dirty directly — no
 * per-frame allocation.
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
    if (Array.isArray(bindings)) {
        for (let i = 0; i < bindings.length; i++) applyBinding(bindings[i], normalizedTime, externalState, now)
    } else if (typeof bindings[Symbol.iterator] === 'function') {
        for (const b of bindings) applyBinding(b, normalizedTime, externalState, now)
    }
}
