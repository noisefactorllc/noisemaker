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
import { sceneAncestry } from './hierarchy.js'
import { ownOption } from './node.js'
import { MAX_INSTANCES_PER_SCENE, isInstanceContainer } from '../rendering/mesh-instancing.js'
import { bindSignal, hasBinderSignal, hasTimeSignal, isAnimationDescriptor, isSceneSignal } from './signals.js'

export const GI_MODES = Object.freeze(['screen', 'world', 'full'])

const MAX_ARRAY_LENGTH = 0xffffffff
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set

function includesOwn(list, target) {
    for (let i = 0, len = list.length; i < len; i++) {
        if (Object.hasOwn(list, i) && list[i] === target) return true
    }
    return false
}

function safeArrayLength(arr) {
    const len = arr.length
    return Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : 0
}

export const GI_DEFAULTS = Object.freeze({ mode: 'screen', intensity: 1, radius: 10 })

export const GI_KEYWORD_ORDER = Object.freeze(['mode', 'intensity', 'radius'])

// Ordered draws share one GI renderer. A bound intensity can enable it
// later even if the current frame uses direct lighting alone.
export function includeGiLayout(layout, gi, shadowed, driven = undefined) {
    const intensity = ownOption(gi, 'intensity')
    const isDriven = driven === undefined ? isAnimationDescriptor(intensity) : Boolean(driven)
    const positiveIntensity = typeof intensity === 'number' && Number.isFinite(intensity) && intensity > 0
    if (!gi || !(positiveIntensity || isDriven)) return layout
    const mode = ownOption(gi, 'mode', GI_DEFAULTS.mode)
    if (layout && layout.mode !== mode) throw new Error('Joint scene staging cannot mix gi() modes')
    if (layout && layout.shadowed !== shadowed) throw new Error('Joint scene staging cannot mix gi() shadow layouts')
    layout ??= { mode, shadowed, active: false }
    if (positiveIntensity) layout.active = true
    return layout
}

function defineOwnProperty(target, key, value) {
    Object.defineProperty(target, key, {
        __proto__: null,
        value, writable: true, enumerable: true, configurable: true
    })
}

function field(options, name) {
    const value = Object.hasOwn(options, name) ? options[name] : undefined
    // An animation descriptor. collectBindings() replaces it with its value.
    if (isAnimationDescriptor(value)) return value
    const { min, max } = SCENE_BINDING_RANGES.gi[name]
    return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : GI_DEFAULTS[name]
}

/** Whether a strength in the scene IR can change between frames. */
export function strengthVaries(value) {
    return Boolean(value && typeof value === 'object') && (!isSceneSignal(value) || hasTimeSignal(value))
}

// Keep ancestry and mesh counting on the same nodes even for accessor-backed IR.
function snapshotNodes(ir) {
    const nodes = ownOption(ir, 'nodes')
    if (!Array.isArray(nodes)) return nodes
    const length = safeArrayLength(nodes)
    const snapshot = new Array(length)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(nodes, i)) defineOwnProperty(snapshot, i, nodes[i])
    }
    return snapshot
}

// Sibling meshes can share a scope. Read its fields only when needed and
// discard them after the count so the next evaluation sees new values.
function scopeReader() {
    const fields = new WeakMap()
    return (node, key) => {
        let snapshot = WEAK_MAP_GET.call(fields, node)
        if (!snapshot) {
            snapshot = Object.create(null)
            WEAK_MAP_SET.call(fields, node, snapshot)
        }
        if (!Object.hasOwn(snapshot, key)) snapshot[key] = ownOption(node, key)
        return snapshot[key]
    }
}

function meshCopies(nodes, ancestry, index, read, scopes = null) {
    let copies = 1
    for (const i of ancestry(index)) {
        if (!Object.hasOwn(nodes, i)) continue
        const scope = nodes[i]
        const type = read(scope, 'type')
        if (!isInstanceContainer(type)) continue
        const size = read(scope, type === 'replicate' || type === 'echo' ? 'copies' : 'count')
        if (!Number.isSafeInteger(size) || size < 1) {
            throw new RangeError('Scene copies must be a positive safe integer')
        }
        copies *= size
        if (copies > MAX_INSTANCES_PER_SCENE) throw new RangeError('Scene copies exceed the instance limit')
        if (scopes) defineOwnProperty(scopes, scopes.length, {
            size, binder: type === 'iterate' ? read(scope, 'binder') : null
        })
    }
    return copies
}

// An edge mesh has no filled volume or solid emitting face.
function countsMesh(node, counts, read) {
    return read(node, 'type') === 'mesh' && !ownOption(node, 'deform') &&
        ownOption(ownOption(node, 'meshParams'), 'wireframe') === undefined && counts(ownOption(node, 'meshType'))
}

/**
 * How many meshes and copies of a scene can glow.
 * @param {object} ir - Scene IR
 * @param {(meshType: string) => boolean} counts - Which mesh types to count
 * @returns {number}
 */
export function countGlowing(ir, counts) {
    const nodes = snapshotNodes(ir)
    const ancestry = sceneAncestry(nodes, 'countGlowing')
    const rawMaterials = ownOption(ir, 'materials')
    const materials = rawMaterials && typeof rawMaterials === 'object' ? rawMaterials : null
    const emissions = new Map()
    const read = scopeReader()
    let total = 0
    for (let index = 0; index < nodes.length; index++) {
        if (!Object.hasOwn(nodes, index)) continue
        const node = nodes[index]
        if (!countsMesh(node, counts, read)) continue
        const id = ownOption(node, 'material')
        const validId = typeof id === 'string' || (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0)
        if (!materials || !validId) continue
        const key = String(id)
        if (!MAP_HAS.call(emissions, key)) {
            MAP_SET.call(emissions, key, Object.hasOwn(materials, key) ? ownOption(materials[key], 'emission') : undefined)
        }
        const emission = MAP_GET.call(emissions, key)
        if (!emission) continue
        const scopes = []
        const copies = meshCopies(nodes, ancestry, index, read, scopes)
        if (!hasBinderSignal(emission)) {
            total += copies
            continue
        }
        // The strength depends on the copy. Count those that are ever above 0.
        // Ancestry starts at the mesh. Bind the outer scopes first so the nearest name wins.
        const env = Object.create(null)
        for (let copy = 0; copy < copies; copy++) {
            let rest = copy
            for (let s = scopes.length - 1; s >= 0; s--) {
                const { size, binder } = scopes[s]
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
    const nodes = snapshotNodes(ir)
    const ancestry = sceneAncestry(nodes, 'countCopies')
    const read = scopeReader()
    let total = 0
    for (let index = 0; index < nodes.length; index++) {
        if (!Object.hasOwn(nodes, index)) continue
        const node = nodes[index]
        if (!countsMesh(node, counts, read)) continue
        total += meshCopies(nodes, ancestry, index, read)
    }
    return total
}

/** The gi() of a scene tree. */
export class GiNode {
    constructor(options = {}) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
        const mode = Object.hasOwn(opts, 'mode') ? opts.mode : undefined
        this.mode = includesOwn(GI_MODES, mode) ? mode : GI_DEFAULTS.mode
        this.intensity = field(opts, 'intensity')
        this.radius = field(opts, 'radius')
    }
}
