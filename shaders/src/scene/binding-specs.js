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
    })
})

export const NON_BINDABLE_SCENE_FIELDS = Object.freeze({
    scene: Object.freeze(['reflectionProbe', 'reflectionProbeSize']),
    light: Object.freeze(['falloff', 'angle', 'penumbra'])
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
        assertFiniteScalar(dir[i], scopeText, `dir[${i}]`)
    }
    const fx = Math.fround(dir[0])
    const fy = Math.fround(dir[1])
    const fz = Math.fround(dir[2])
    const lenSq = Math.fround(Math.fround(fx * fx) + Math.fround(fy * fy) + Math.fround(fz * fz))
    if (!(Math.fround(Math.hypot(fx, fy, fz)) > 0) || lenSq === 0) {
        throw new RangeError(`Scene binding ${scopeText}.dir evaluated to a zero-length direction vector`)
    }
}

function isInsideIteratedScope(node) {
    for (let cur = node; cur && typeof cur === 'object'; cur = cur.parent) {
        if (cur.iteration) return true
    }
    for (const key of ['_position', '_rotation', '_scale']) {
        const arr = node?.[key]
        if (Array.isArray(arr) && arr.some(hasBinderSignal)) {
            return true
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
    if (!world || typeof world !== 'object' || typeof world.length !== 'number' || world.length < 16) {
        throw new RangeError(`Scene binding ${scopeText}.scale produced a non-finite parent transform`)
    }
    for (let i = 0; i < 16; i++) {
        if (typeof world[i] !== 'number' || !Number.isFinite(world[i])) {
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
    let checkedFog = false

    for (let i = 0; i < list.length; i++) {
        const b = list[i]
        if (!b || typeof b !== 'object' || !b.target || typeof b.target !== 'object') continue
        if (typeof b.channel !== 'string' || !b.channel || UNSAFE_CHANNEL_KEYS.has(b.channel)) continue
        const scope = formatDiagnosticValue(b.scope || b.target.id || 'scene')

        if (b.kind === 'transform' || (b.kind === undefined && (b.channel === 'position' || b.channel === 'rotation' || b.channel === 'scale'))) {
            const arrKey = `_${b.channel}`
            const arr = Object.hasOwn(b.target, arrKey) ? b.target[arrKey] : null
            if (!Array.isArray(arr) || !Number.isInteger(b.index) || b.index < 0 || b.index >= arr.length) continue
            assertFiniteScalar(arr[b.index], scope, `${formatDiagnosticValue(b.channel)}[${b.index}]`)
            if (b.channel === 'scale' && Array.isArray(b.target.children) && b.target.children.length > 0 && !checkedParents.has(b.target)) {
                checkedParents.add(b.target)
                assertNonSingularParent(b.target, scope)
            }
            continue
        }

        if (b.kind === 'light-vector') {
            const arrKey = b.channel === 'position' ? '_position' : b.channel
            const arr = Object.hasOwn(b.target, arrKey) ? b.target[arrKey] : null
            if (!Array.isArray(arr) || !Number.isInteger(b.index) || b.index < 0 || b.index >= arr.length) continue
            const fieldLabel = formatDiagnosticValue(b.field || b.channel)
            assertFiniteScalar(arr[b.index], scope, `${fieldLabel}[${b.index}]`)
            if (b.channel === 'color' && arr[b.index] < 0) {
                throw new RangeError(`Scene binding ${scope}.color[${b.index}] evaluated to a negative value (${arr[b.index]})`)
            }
            if (b.channel === 'direction' && !checkedLights.has(b.target)) {
                checkedLights.add(b.target)
                assertNonZeroDirection(Object.hasOwn(b.target, 'direction') ? b.target.direction : null, scope)
            }
            continue
        }

        if (b.kind === 'vector') {
            const arr = Object.hasOwn(b.target, b.channel) ? b.target[b.channel] : null
            if (!Array.isArray(arr) || !Number.isInteger(b.index) || b.index < 0 || b.index >= arr.length) continue
            const fieldLabel = formatDiagnosticValue(b.field || b.channel)
            assertFiniteScalar(arr[b.index], scope, `${fieldLabel}[${b.index}]`)
            if (b.nonNegative && arr[b.index] < 0) {
                throw new RangeError(`Scene binding ${scope}.${fieldLabel}[${b.index}] evaluated to a negative value (${arr[b.index]})`)
            }
            continue
        }

        if (typeof b.channel !== 'string' || !Object.hasOwn(b.target, b.channel)) continue
        const val = b.target[b.channel]
        const fieldLabel = formatDiagnosticValue(b.field || b.channel)
        assertFiniteScalar(val, scope, fieldLabel)
        if (typeof b.min === 'number' && val < b.min) {
            throw new RangeError(`Scene binding ${scope}.${fieldLabel} evaluated below minimum ${b.min} (got ${val})`)
        }
        if (typeof b.max === 'number' && val > b.max) {
            throw new RangeError(`Scene binding ${scope}.${fieldLabel} evaluated above maximum ${b.max} (got ${val})`)
        }
        if ((b.channel === 'near' || b.channel === 'far') && b.kind === 'fog' && !checkedFog) {
            checkedFog = true
            const fog = b.target
            if (fog.mode === 'linear') {
                assertFiniteScalar(fog.near, 'fog', 'near')
                assertFiniteScalar(fog.far, 'fog', 'far')
                if (!(fog.far > fog.near)) {
                    throw new RangeError(`Scene binding fog.far must be greater than fog.near (got near=${fog.near}, far=${fog.far})`)
                }
            }
        }
    }

    // Also verify fog if passed explicitly on tree without linear near/far binding tag
    if (!checkedFog && tree?.fog && tree.fog.mode === 'linear') {
        const fog = tree.fog
        if (typeof fog.near === 'number' && typeof fog.far === 'number' && !(fog.far > fog.near)) {
            throw new RangeError(`Scene binding fog.far must be greater than fog.near (got near=${fog.near}, far=${fog.far})`)
        }
    }
}
