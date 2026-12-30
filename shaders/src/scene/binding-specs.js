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

const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_VALUES = Set.prototype.values

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

function liveNumericTypedArrayLength(value) {
    const tag = TYPED_ARRAY_TAG.call(value)
    if (tag === undefined || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
    try {
        TYPED_ARRAY_AT.call(value, 0)
        return TYPED_ARRAY_LENGTH.call(value)
    } catch {
        return -1
    }
}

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

export const UNSAFE_CHANNEL_KEYS = new Set()
SET_ADD.call(UNSAFE_CHANNEL_KEYS, '__proto__')
SET_ADD.call(UNSAFE_CHANNEL_KEYS, 'constructor')
SET_ADD.call(UNSAFE_CHANNEL_KEYS, 'prototype')

const MAX_PROTO_DEPTH = 64

function isObjectPrototype(proto) {
    if (proto === Object.prototype) return true
    if (Object.getPrototypeOf(proto) !== null) return false
    const ctorDesc = Object.getOwnPropertyDescriptor(proto, 'constructor')
    if (!ctorDesc || typeof ctorDesc.value !== 'function' || ctorDesc.value.prototype !== proto) {
        return false
    }
    const hasOwnDesc = Object.getOwnPropertyDescriptor(proto, 'hasOwnProperty')
    const toStringDesc = Object.getOwnPropertyDescriptor(proto, 'toString')
    return Boolean(
        hasOwnDesc && typeof hasOwnDesc.value === 'function' &&
        toStringDesc && typeof toStringDesc.value === 'function'
    )
}

function readNonObjectProtoProp(obj, key) {
    if (!obj || typeof obj !== 'object') return undefined
    const seen = new Set()
    let current = obj
    for (let depth = 0; current !== null && depth < MAX_PROTO_DEPTH && !SET_HAS.call(seen, current); depth++) {
        SET_ADD.call(seen, current)
        if (current !== obj && isObjectPrototype(current)) break
        if (Object.hasOwn(current, key)) return Reflect.get(current, key, obj)
        current = Object.getPrototypeOf(current)
    }
    return undefined
}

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
    return Array.isArray(value) || liveNumericTypedArrayLength(value) >= 0
}

function assertFiniteScalar(value, scope, field) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new RangeError(`Scene binding ${formatDiagnosticValue(scope)}.${formatDiagnosticValue(field)} evaluated to a non-finite value (${formatDiagnosticValue(value)})`)
    }
}

function assertNonZeroDirection(dir, scope, dirLen, knownIndex = -1, knownValue = undefined) {
    const scopeText = formatDiagnosticValue(scope)
    if (!Array.isArray(dir) || dirLen < 3) {
        throw new RangeError(`Scene binding ${scopeText}.dir must contain 3 finite components`)
    }
    const vals = [0, 0, 0]
    for (let i = 0; i < 3; i++) {
        const component = i === knownIndex
            ? knownValue
            : (Object.hasOwn(dir, i) ? dir[i] : undefined)
        if (i !== knownIndex) assertFiniteScalar(component, scopeText, `dir[${i}]`)
        vals[i] = component
    }
    const fx = Math.fround(vals[0])
    const fy = Math.fround(vals[1])
    const fz = Math.fround(vals[2])
    const lenSq = Math.fround(Math.fround(fx * fx) + Math.fround(fy * fy) + Math.fround(fz * fz))
    assertFiniteScalar(lenSq, scopeText, 'dir length squared')
    if (!(Math.fround(Math.hypot(fx, fy, fz)) > 0) || lenSq === 0) {
        throw new RangeError(`Scene binding ${scopeText}.dir evaluated to a zero-length direction vector`)
    }
    return vals
}

function isInsideIteratedScope(node) {
    const seen = new Set()
    for (let cur = node; cur && typeof cur === 'object'; cur = readNonObjectProtoProp(cur, 'parent')) {
        if (SET_HAS.call(seen, cur)) throw new RangeError('Scene binding detected a parent cycle')
        SET_ADD.call(seen, cur)
        if (readNonObjectProtoProp(cur, 'iteration')) return true
    }
    const fields = ['_position', '_rotation', '_scale']
    for (let field = 0; field < fields.length; field++) {
        const key = fields[field]
        const arr = readNonObjectProtoProp(node, key)
        if (Array.isArray(arr)) {
            const len = arr.length
            for (let i = 0; i < len; i++) {
                if (Object.hasOwn(arr, i) && hasBinderSignal(arr[i])) {
                    return true
                }
            }
        }
    }
    return false
}

function assertNonSingularParent(node, scope) {
    const children = readNonObjectProtoProp(node, 'children')
    if (!Array.isArray(children) || children.length === 0) return
    if (isInsideIteratedScope(node)) return
    const getWorldMatrix = readNonObjectProtoProp(node, 'getWorldMatrix')
    if (typeof getWorldMatrix !== 'function') return
    const scopeText = formatDiagnosticValue(scope)
    const world = Reflect.apply(getWorldMatrix, node, [])
    const worldSnap = new Float64Array(16)
    if (Array.isArray(world)) {
        if (world.length < 16) {
            throw new RangeError(`Scene binding ${scopeText}.scale produced a non-finite parent transform`)
        }
        for (let i = 0; i < 16; i++) {
            const component = Object.hasOwn(world, i) ? world[i] : undefined
            if (typeof component !== 'number' || !Number.isFinite(component)) {
                throw new RangeError(`Scene binding ${scopeText}.scale produced a non-finite parent transform`)
            }
            worldSnap[i] = component
        }
    } else {
        if (liveNumericTypedArrayLength(world) < 16) {
            throw new RangeError(`Scene binding ${scopeText}.scale produced a non-finite parent transform`)
        }
        for (let i = 0; i < 16; i++) {
            const component = TYPED_ARRAY_AT.call(world, i)
            if (!Number.isFinite(component)) {
                throw new RangeError(`Scene binding ${scopeText}.scale produced a non-finite parent transform`)
            }
            worldSnap[i] = component
        }
    }
    if (!mat4.invert(mat4.create(), worldSnap)) {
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
    const listCount = list.length
    const checkedDirections = new Map()
    const checkedVectors = new Map()
    const checkedParents = new Set()
    const scalarReads = new Map()
    const fogTargets = new Set()

    for (let i = 0; i < listCount; i++) {
        if (!Object.hasOwn(list, i)) continue
        const b = list[i]
        if (!isRecord(b)) continue
        const target = ownProp(b, 'target')
        if (!isRecord(target)) continue
        const channel = ownProp(b, 'channel')
        if (typeof channel !== 'string' || !channel || SET_HAS.call(UNSAFE_CHANNEL_KEYS, channel)) continue
        const kind = ownProp(b, 'kind')
        const index = ownProp(b, 'index')
        const field = ownProp(b, 'field')
        const scope = formatDiagnosticValue(ownProp(b, 'scope') ?? ownProp(target, 'id') ?? 'scene')

        if (kind === 'transform' || (kind === undefined && (channel === 'position' || channel === 'rotation' || channel === 'scale'))) {
            const arrKey = `_${channel}`
            const arr = Object.hasOwn(target, arrKey) ? target[arrKey] : null
            if (!Array.isArray(arr)) continue
            const arrLen = arr.length
            if (!Number.isInteger(index) || index < 0 || index >= arrLen) continue
            const elem = Object.hasOwn(arr, index) ? arr[index] : undefined
            assertFiniteScalar(elem, scope, `${formatDiagnosticValue(channel)}[${index}]`)
            if (channel === 'scale' && !SET_HAS.call(checkedParents, target)) {
                SET_ADD.call(checkedParents, target)
                assertNonSingularParent(target, scope)
            }
            continue
        }

        if (kind === 'light-vector') {
            if (channel === 'direction') {
                let snapshot = MAP_GET.call(checkedDirections, target)
                if (snapshot === undefined) {
                    const arr = Object.hasOwn(target, 'direction') ? target.direction : null
                    if (!Array.isArray(arr)) {
                        MAP_SET.call(checkedDirections, target, null)
                        continue
                    }
                    snapshot = { arr, arrLen: arr.length, vals: null, extras: new Map() }
                    MAP_SET.call(checkedDirections, target, snapshot)
                }
                if (snapshot === null) continue
                if (!Number.isInteger(index) || index < 0 || index >= snapshot.arrLen) continue
                const fieldLabel = formatDiagnosticValue(field || channel)
                let elem
                if (snapshot.vals !== null && index < 3) {
                    elem = snapshot.vals[index]
                } else if (MAP_HAS.call(snapshot.extras, index)) {
                    elem = MAP_GET.call(snapshot.extras, index)
                } else {
                    elem = Object.hasOwn(snapshot.arr, index) ? snapshot.arr[index] : undefined
                    if (index >= 3) MAP_SET.call(snapshot.extras, index, elem)
                }
                assertFiniteScalar(elem, scope, `${fieldLabel}[${index}]`)
                if (snapshot.vals === null) {
                    snapshot.vals = assertNonZeroDirection(snapshot.arr, scope, snapshot.arrLen, index, elem)
                }
                continue
            }
            const arrKey = channel === 'position' ? '_position' : channel
            const arr = Object.hasOwn(target, arrKey) ? target[arrKey] : null
            if (!Array.isArray(arr)) continue
            const arrLen = arr.length
            if (!Number.isInteger(index) || index < 0 || index >= arrLen) continue
            const fieldLabel = formatDiagnosticValue(field || channel)
            const elem = Object.hasOwn(arr, index) ? arr[index] : undefined
            assertFiniteScalar(elem, scope, `${fieldLabel}[${index}]`)
            if (channel === 'color' && elem < 0) {
                throw new RangeError(`Scene binding ${scope}.color[${index}] evaluated to a negative value (${elem})`)
            }
            continue
        }

        if (kind === 'vector') {
            let targetVectors = MAP_GET.call(checkedVectors, target)
            if (!targetVectors) {
                targetVectors = new Map()
                MAP_SET.call(checkedVectors, target, targetVectors)
            }
            let snapshot = MAP_GET.call(targetVectors, channel)
            if (snapshot === undefined) {
                const arr = Object.hasOwn(target, channel) ? target[channel] : null
                if (!Array.isArray(arr)) {
                    MAP_SET.call(targetVectors, channel, null)
                    continue
                }
                snapshot = { arr, arrLen: arr.length, vals: new Map() }
                MAP_SET.call(targetVectors, channel, snapshot)
            }
            if (snapshot === null) continue
            if (!Number.isInteger(index) || index < 0 || index >= snapshot.arrLen) continue
            const fieldLabel = formatDiagnosticValue(field || channel)
            const nonNegative = Boolean(ownProp(b, 'nonNegative'))
            for (let k = 0; k < snapshot.arrLen; k++) {
                let elem
                if (MAP_HAS.call(snapshot.vals, k)) {
                    elem = MAP_GET.call(snapshot.vals, k)
                } else {
                    elem = Object.hasOwn(snapshot.arr, k) ? snapshot.arr[k] : undefined
                    MAP_SET.call(snapshot.vals, k, elem)
                }
                if (k !== index && hasBinderSignal(elem)) continue
                assertFiniteScalar(elem, scope, `${fieldLabel}[${k}]`)
                if (nonNegative && elem < 0) {
                    throw new RangeError(`Scene binding ${scope}.${fieldLabel}[${k}] evaluated to a negative value (${elem})`)
                }
            }
            continue
        }

        let targetScalars = MAP_GET.call(scalarReads, target)
        let val
        if (targetScalars && MAP_HAS.call(targetScalars, channel)) {
            val = MAP_GET.call(targetScalars, channel)
        } else {
            if (!Object.hasOwn(target, channel)) continue
            val = target[channel]
            if (channel === 'near' || channel === 'far') {
                if (!targetScalars) {
                    targetScalars = new Map()
                    MAP_SET.call(scalarReads, target, targetScalars)
                }
                MAP_SET.call(targetScalars, channel, val)
            }
        }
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
        if ((channel === 'near' || channel === 'far') && kind === 'fog') SET_ADD.call(fogTargets, target)
    }

    const treeFog = ownProp(tree, 'fog')
    if (isRecord(treeFog)) SET_ADD.call(fogTargets, treeFog)
    for (const fog of SET_VALUES.call(fogTargets)) {
        if (ownProp(fog, 'mode') !== 'linear') continue
        const cached = MAP_GET.call(scalarReads, fog)
        const near = cached && MAP_HAS.call(cached, 'near') ? MAP_GET.call(cached, 'near') : ownProp(fog, 'near')
        const far = cached && MAP_HAS.call(cached, 'far') ? MAP_GET.call(cached, 'far') : ownProp(fog, 'far')
        assertFiniteScalar(near, 'fog', 'near')
        assertFiniteScalar(far, 'fog', 'far')
        if (near < 0) throw new RangeError('Scene binding fog.near evaluated below minimum 0')
        if (far < 0) throw new RangeError('Scene binding fog.far evaluated below minimum 0')
        if (!(far > near)) {
            throw new RangeError(`Scene binding fog.far must be greater than fog.near (got near=${near}, far=${far})`)
        }
    }
}
