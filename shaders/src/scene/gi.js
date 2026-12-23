// shaders/src/scene/gi.js
/**
 * Scene global illumination: configuration and node.
 *
 * Canonical grammar:
 *   gi(mode: "screen", intensity: 1, radius: 10)
 *
 * mode: where bounced light comes from.
 *   "screen"  from what the picture shows
 *   "world"   from the meshes of the scene, wherever they are
 *   "full"    the same, but light from close by comes from the picture where that shows it
 */

import { SCENE_BINDING_RANGES } from './binding-specs.js'
import { bindSignal, hasBinderSignal, hasTimeSignal, isSceneSignal } from './signals.js'

export const GI_MODES = Object.freeze(['screen', 'world', 'full'])

export const GI_DEFAULTS = Object.freeze({ mode: 'screen', intensity: 1, radius: 10 })

export const GI_KEYWORD_ORDER = Object.freeze(['mode', 'intensity', 'radius'])

function field(options, name) {
    const value = Object.hasOwn(options, name) ? options[name] : undefined
    // An animation descriptor. collectBindings() replaces it with its value.
    if (value && typeof value === 'object') return value
    const { min, max } = SCENE_BINDING_RANGES.gi[name]
    return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : GI_DEFAULTS[name]
}

/** Whether a strength in the scene IR can change between frames. */
export function strengthVaries(value) {
    return Boolean(value && typeof value === 'object') && (!isSceneSignal(value) || hasTimeSignal(value))
}

/**
 * How many meshes and copies of a scene can glow.
 * @param {object} ir - Scene IR
 * @param {(meshType: string) => boolean} counts - Which mesh types to count
 * @returns {number}
 */
export function countGlowing(ir, counts) {
    let total = 0
    for (const node of ir.nodes) {
        const emission = node.type === 'mesh' && counts(node.meshType) ? ir.materials[node.material]?.emission : undefined
        if (!emission) continue
        const scopes = []
        for (let index = node.parent; index !== null && index !== undefined; index = ir.nodes[index].parent) {
            const scope = ir.nodes[index]
            const size = scope.type === 'replicate' ? scope.copies : scope.type === 'iterate' ? scope.count : 1
            if (size !== 1 || scope.type === 'iterate') scopes.push({ size, binder: scope.type === 'iterate' ? scope.binder : null })
        }
        const copies = scopes.reduce((product, { size }) => product * size, 1)
        if (!hasBinderSignal(emission)) {
            total += copies
            continue
        }
        // The strength depends on the copy. Count those that are ever above 0.
        const env = Object.create(null)
        for (let copy = 0; copy < copies; copy++) {
            let rest = copy
            for (const { size, binder } of scopes) {
                const index = rest % size
                rest = Math.floor(rest / size)
                if (binder) env[binder] = { index, pos: size > 1 ? index / (size - 1) : 0, count: size }
            }
            const strength = bindSignal(emission, env)
            if (isSceneSignal(strength) || strength > 0) total++
        }
    }
    return total
}

/**
 * How many meshes and copies of a scene count.
 * @param {object} ir - Scene IR
 * @param {(meshType: string) => boolean} counts - Which mesh types to count
 * @returns {number}
 */
export function countCopies(ir, counts) {
    let total = 0
    for (const node of ir.nodes) {
        if (node.type !== 'mesh' || !counts(node.meshType)) continue
        let copies = 1
        for (let index = node.parent; index !== null && index !== undefined; index = ir.nodes[index].parent) {
            const scope = ir.nodes[index]
            copies *= scope.type === 'replicate' ? scope.copies : scope.type === 'iterate' ? scope.count : 1
        }
        total += copies
    }
    return total
}

/** The gi() of a scene tree. */
export class GiNode {
    constructor(options = {}) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
        const mode = Object.hasOwn(opts, 'mode') ? opts.mode : undefined
        this.mode = GI_MODES.includes(mode) ? mode : GI_DEFAULTS.mode
        this.intensity = field(opts, 'intensity')
        this.radius = field(opts, 'radius')
    }
}
