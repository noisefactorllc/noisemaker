// shaders/src/scene/binding-specs.js
/**
 * Scene binding specification table and deterministic evaluated-tuple
 * validation for `scene.bindings2`.
 *
 * Every entry records the canonical default and inclusive real-unit binding
 * interval onto which normalized [0, 1] `osc()`, `midi()`, and `audio()`
 * descriptors map linearly once per frame.
 */

import { mat4 } from './linalg.js'
import { hasBinderSignal } from './signals.js'

const range = (min, max) => Object.freeze({ min, max })

export const SCENE_BINDING_RANGES = Object.freeze({
    light: Object.freeze({
        pos: range(-100, 100),
        dir: range(-1, 1),
        color: range(0, 1),
        intensity: range(0, 1)
    }),
    material: Object.freeze({
        baseColor: range(0, 1),
        uvScale: range(0.01, 16),
        uvOffset: range(-16, 16),
        metallic: range(0, 1),
        roughness: range(0, 1),
        opacity: range(0, 1),
        emission: range(0, 16)
    }),
    environment: Object.freeze({
        intensity: range(0, 8)
    }),
    volume: Object.freeze({
        threshold: range(0, 1)
    }),
    scene: Object.freeze({
        ambient: range(0, 4),
        exposure: range(0, 8),
        reflections: range(0, 1),
        background: range(0, 1),
        sky: range(0, 1),
        ground: range(0, 1),
        ssao: range(0, 1),
        ssaoRadius: range(0.01, 10)
    }),
    fog: Object.freeze({
        color: range(0, 1),
        near: range(0, 10000),
        far: range(0.001, 10000),
        density: range(0, 10)
    }),
    gi: Object.freeze({
        intensity: range(0, 4),
        radius: range(0.01, 100)
    })
})

export const NON_BINDABLE_SCENE_FIELDS = Object.freeze({
    scene: Object.freeze(['reflectionProbe', 'reflectionProbeSize']),
    gi: Object.freeze(['mode']),
    light: Object.freeze(['falloff', 'angle', 'penumbra', 'shadow'])
})

const SCRATCH_INV = mat4.create()
export const UNSAFE_CHANNEL_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function formatDiagnosticValue(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable value]'
        }
    }
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isNumericVectorLike(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array) &&
        !value.buffer?.detached
    )
}

function assertFiniteScalar(value, scope, field) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new RangeError(`Scene binding ${formatDiagnosticValue(scope)}.${formatDiagnosticValue(field)} evaluated to a non-finite value (${formatDiagnosticValue(value)})`)
    }
}

function assertNonZeroDirection(dir, scope) {
    const scopeText = formatDiagnosticValue(scope)
    if (!Array.isArray(dir) || dir.length < 3) {
        throw new RangeError(`Scene binding ${scopeText}.dir must contain 3 finite components`)
    }
    for (let i = 0; i < 3; i++) {
        assertFiniteScalar(Object.hasOwn(dir, i) ? dir[i] : undefined, scopeText, `dir[${i}]`)
    }
    const fx = Math.fround(dir[0])
    const fy = Math.fround(dir[1])
    const fz = Math.fround(dir[2])
    const lenSq = Math.fround(Math.fround(fx * fx) + Math.fround(fy * fy) + Math.fround(fz * fz))
    assertFiniteScalar(lenSq, scopeText, 'dir length squared')
    if (!(Math.fround(Math.hypot(fx, fy, fz)) > 0) || lenSq === 0) {
        throw new RangeError(`Scene binding ${scopeText}.dir evaluated to a zero-length direction vector`)
    }
}

function isInsideIteratedScope(node) {
    const seen = new Set()
    for (let cur = node; cur && typeof cur === 'object'; cur = cur.parent) {
        if (seen.has(cur)) throw new RangeError('Scene binding detected a parent cycle')
        seen.add(cur)
        if (cur.iteration) return true
    }
    for (const key of ['_position', '_rotation', '_scale']) {
        const arr = node?.[key]
        if (Array.isArray(arr)) {
            for (let i = 0; i < arr.length; i++) {
                if (Object.hasOwn(arr, i) && hasBinderSignal(arr[i])) {
                    return true
                }
            }
        }
    }
    return false
}

function assertNonSingularParent(node, scope) {
    if (!node || !Array.isArray(node.children) || node.children.length === 0) return
    if (isInsideIteratedScope(node)) return
    if (typeof node.getWorldMatrix !== 'function') return
    const scopeText = formatDiagnosticValue(scope)
    const world = node.getWorldMatrix()
    if (!isNumericVectorLike(world) || world.length < 16) {
        throw new RangeError(`Scene binding ${scopeText}.scale produced a non-finite parent transform`)
    }
    const isArr = Array.isArray(world)
    for (let i = 0; i < 16; i++) {
        const component = isArr && !Object.hasOwn(world, i) ? undefined : world[i]
        if (typeof component !== 'number' || !Number.isFinite(component)) {
            throw new RangeError(`Scene binding ${scopeText}.scale produced a non-finite parent transform`)
        }
    }
    if (!mat4.invert(SCRATCH_INV, world)) {
        throw new RangeError(`Scene binding ${scopeText}.scale produced a singular parent transform`)
    }
}

/**
 * Validate every evaluated binding tuple before GPU upload.
 * Checks only targets touched by `bindings` (or all active targets if `bindings`
 * is omitted) and throws a deterministic `RangeError` naming field and scope
 * when an evaluated tuple is invalid (non-finite value, zero light direction,
 * crossed linear fog planes, singular bound parent transform, or out-of-domain
 * scalar).
 *
 * @param {object} tree - SceneTree or null when checking binding targets directly
 * @param {Array<object>} bindings - Binding records from collectBindings()
 */
export function validateEvaluatedSceneBindings(tree, bindings) {
    const list = Array.isArray(bindings) ? bindings : []
    const checkedLights = new Set()
    const checkedParents = new Set()
    const fogTargets = new Set()

    for (let i = 0; i < list.length; i++) {
        if (!Object.hasOwn(list, i)) continue
        const b = list[i]
        if (!isRecord(b)) continue
        const target = ownProp(b, 'target')
        if (!isRecord(target)) continue
        const channel = ownProp(b, 'channel')
        if (typeof channel !== 'string' || !channel || UNSAFE_CHANNEL_KEYS.has(channel)) continue
        const kind = ownProp(b, 'kind')
        const index = ownProp(b, 'index')
        const field = ownProp(b, 'field')
        const scope = formatDiagnosticValue(ownProp(b, 'scope') ?? ownProp(target, 'id') ?? 'scene')

        if (kind === 'transform' || (kind === undefined && (channel === 'position' || channel === 'rotation' || channel === 'scale'))) {
            const arrKey = `_${channel}`
            const arr = Object.hasOwn(target, arrKey) ? target[arrKey] : null
            if (!Array.isArray(arr) || !Number.isInteger(index) || index < 0 || index >= arr.length) continue
            const elem = Object.hasOwn(arr, index) ? arr[index] : undefined
            assertFiniteScalar(elem, scope, `${formatDiagnosticValue(channel)}[${index}]`)
            if (channel === 'scale' && Array.isArray(target.children) && target.children.length > 0 && !checkedParents.has(target)) {
                checkedParents.add(target)
                assertNonSingularParent(target, scope)
            }
            continue
        }

        if (kind === 'light-vector') {
            const arrKey = channel === 'position' ? '_position' : channel
            const arr = Object.hasOwn(target, arrKey) ? target[arrKey] : null
            if (!Array.isArray(arr) || !Number.isInteger(index) || index < 0 || index >= arr.length) continue
            const fieldLabel = formatDiagnosticValue(field || channel)
            const elem = Object.hasOwn(arr, index) ? arr[index] : undefined
            assertFiniteScalar(elem, scope, `${fieldLabel}[${index}]`)
            if (channel === 'color' && elem < 0) {
                throw new RangeError(`Scene binding ${scope}.color[${index}] evaluated to a negative value (${elem})`)
            }
            if (channel === 'direction' && !checkedLights.has(target)) {
                checkedLights.add(target)
                assertNonZeroDirection(Object.hasOwn(target, 'direction') ? target.direction : null, scope)
            }
            continue
        }

        if (kind === 'vector') {
            const arr = Object.hasOwn(target, channel) ? target[channel] : null
            if (!Array.isArray(arr) || !Number.isInteger(index) || index < 0 || index >= arr.length) continue
            const fieldLabel = formatDiagnosticValue(field || channel)
            for (let k = 0; k < arr.length; k++) {
                const elem = Object.hasOwn(arr, k) ? arr[k] : undefined
                if (k !== index && hasBinderSignal(elem)) continue
                assertFiniteScalar(elem, scope, `${fieldLabel}[${k}]`)
                if (ownProp(b, 'nonNegative') && elem < 0) {
                    throw new RangeError(`Scene binding ${scope}.${fieldLabel}[${k}] evaluated to a negative value (${elem})`)
                }
            }
            continue
        }

        if (!Object.hasOwn(target, channel)) continue
        const val = target[channel]
        if (isNumericVectorLike(val)) continue
        const fieldLabel = formatDiagnosticValue(field || channel)
        assertFiniteScalar(val, scope, fieldLabel)
        const min = ownProp(b, 'min')
        const max = ownProp(b, 'max')
        if (typeof min === 'number' && val < min) {
            throw new RangeError(`Scene binding ${scope}.${fieldLabel} evaluated below minimum ${min} (got ${val})`)
        }
        if (typeof max === 'number' && val > max) {
            throw new RangeError(`Scene binding ${scope}.${fieldLabel} evaluated above maximum ${max} (got ${val})`)
        }
        if ((channel === 'near' || channel === 'far') && kind === 'fog') fogTargets.add(target)
    }

    const treeFog = ownProp(tree, 'fog')
    if (isRecord(treeFog)) fogTargets.add(treeFog)
    for (const fog of fogTargets) {
        if (ownProp(fog, 'mode') !== 'linear') continue
        const near = ownProp(fog, 'near')
        const far = ownProp(fog, 'far')
        assertFiniteScalar(near, 'fog', 'near')
        assertFiniteScalar(far, 'fog', 'far')
        if (near < 0) throw new RangeError('Scene binding fog.near evaluated below minimum 0')
        if (far < 0) throw new RangeError('Scene binding fog.far evaluated below minimum 0')
        if (!(far > near)) {
            throw new RangeError(`Scene binding fog.far must be greater than fog.near (got near=${near}, far=${far})`)
        }
    }
}
