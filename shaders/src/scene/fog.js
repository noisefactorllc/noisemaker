// shaders/src/scene/fog.js
/**
 * Scene fog configuration, node representation, and analytic CPU reference
 * math matching the deferred lighting GLSL and WGSL implementations (§3.4).
 *
 * Canonical grammar:
 *   fog(mode: "linear", distance: "radial", color: [0, 0, 0],
 *       near: 0, far: 100, density: 0.01)
 */

import { numericViewLength } from './linalg.js'

export const FOG_MODES = Object.freeze(['linear', 'exp', 'exp2'])
export const FOG_DISTANCE_MODES = Object.freeze(['radial', 'plane', 'planeAbs'])

export const FOG_MODE_CODE = Object.freeze(Object.assign(Object.create(null), {
    none: 0,
    linear: 1,
    exp: 2,
    exp2: 3
}))

export const FOG_DISTANCE_CODE = Object.freeze(Object.assign(Object.create(null), {
    radial: 0,
    plane: 1,
    planeAbs: 2
}))

export const FOG_DEFAULTS = Object.freeze({
    mode: 'linear',
    distance: 'radial',
    color: Object.freeze([0, 0, 0]),
    near: 0,
    far: 100,
    density: 0.01
})

export const FOG_KEYWORD_ORDER = Object.freeze([
    'mode',
    'distance',
    'color',
    'near',
    'far',
    'density'
])

function isAnimationDescriptor(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const type = ownProp(value, 'type')
    return type === 'Oscillator' || type === 'Midi' || type === 'Audio' || type === 'SceneSignal'
}

function cloneColorComponent(value, fallback) {
    if (isAnimationDescriptor(value)) return value
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function cloneScalarOrDescriptor(value, fallback) {
    if (isAnimationDescriptor(value)) return value
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

const MAX_ARRAY_LENGTH = 0xffffffff

function safeArrayLength(v) {
    const len = v.length
    return Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : 0
}

function includesOwn(list, target) {
    for (let i = 0, len = list.length; i < len; i++) {
        if (Object.hasOwn(list, i) && list[i] === target) return true
    }
    return false
}

function vectorLength(v) {
    return Array.isArray(v) ? safeArrayLength(v) : numericViewLength(v)
}

function toFiniteComponent(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value)
        return Number.isFinite(parsed) ? parsed : NaN
    }
    return NaN
}

function ownProp(obj, key) {
    return Object.hasOwn(obj, key) ? obj[key] : undefined
}

function readOwnVectorElement(vec, index) {
    return ArrayBuffer.isView(vec) || Object.hasOwn(vec, index) ? vec[index] : undefined
}

/**
 * Scene fog node constructed from compiled scene IR.
 * Supports static numeric values as well as live animation descriptors that
 * `scene/bindings.js` hoists and updates in place each frame.
 */
export class FogNode {
    constructor(options = {}) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
        const mode = ownProp(opts, 'mode')
        this.mode = typeof mode === 'string' && includesOwn(FOG_MODES, mode)
            ? mode
            : FOG_DEFAULTS.mode
        const distance = ownProp(opts, 'distance')
        this.distance = typeof distance === 'string' && includesOwn(FOG_DISTANCE_MODES, distance)
            ? distance
            : FOG_DEFAULTS.distance
        const color = ownProp(opts, 'color')
        const rawColor = vectorLength(color) >= 3
            ? color
            : FOG_DEFAULTS.color
        this.color = [
            cloneColorComponent(readOwnVectorElement(rawColor, 0), FOG_DEFAULTS.color[0]),
            cloneColorComponent(readOwnVectorElement(rawColor, 1), FOG_DEFAULTS.color[1]),
            cloneColorComponent(readOwnVectorElement(rawColor, 2), FOG_DEFAULTS.color[2])
        ]
        this.near = cloneScalarOrDescriptor(ownProp(opts, 'near'), FOG_DEFAULTS.near)
        this.far = cloneScalarOrDescriptor(ownProp(opts, 'far'), FOG_DEFAULTS.far)
        this.density = cloneScalarOrDescriptor(ownProp(opts, 'density'), FOG_DEFAULTS.density)
    }
}

function readRgbComponent(color, length, index, fallback) {
    if (length <= index) {
        return fallback
    }
    if (!ArrayBuffer.isView(color) && !Object.hasOwn(color, index)) {
        return fallback
    }
    const value = color[index]
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * Compute view-space fog distance from a camera-space position `[vx, vy, vz]`.
 * In right-handed view space the camera looks down `-Z`, so forward distance is `-vz`.
 *
 * @param {number[]} viewPos - View-space position `[vx, vy, vz]`
 * @param {'radial'|'plane'|'planeAbs'} [distanceMode='radial']
 * @returns {number}
 */
export function computeFogDistance(viewPos, distanceMode = 'radial') {
    if (vectorLength(viewPos) < 3) return 0
    const vx = toFiniteComponent(readOwnVectorElement(viewPos, 0))
    const vy = toFiniteComponent(readOwnVectorElement(viewPos, 1))
    const vz = toFiniteComponent(readOwnVectorElement(viewPos, 2))
    if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) return 0
    if (distanceMode === 'plane') return Math.max(-vz, 0)
    if (distanceMode === 'planeAbs') return Math.abs(vz)
    return Math.min(Number.MAX_VALUE, Math.hypot(vx, vy, vz))
}

function normalizeFogParams(params) {
    return params && typeof params === 'object' && !Array.isArray(params) ? params : {}
}

function linearFogWeight(d, params) {
    if (!Number.isFinite(d)) return 0
    const safeParams = normalizeFogParams(params)
    const rawNear = ownProp(safeParams, 'near')
    const rawFar = ownProp(safeParams, 'far')
    const near = typeof rawNear === 'number' && Number.isFinite(rawNear) ? rawNear : FOG_DEFAULTS.near
    const far = typeof rawFar === 'number' && Number.isFinite(rawFar) ? rawFar : FOG_DEFAULTS.far
    if (!(far > near)) return 0
    if (d <= near) return 0
    if (d >= far) return 1
    const denom = far - near
    if (Number.isFinite(denom)) {
        return Math.max(0, Math.min(1, (d - near) / denom))
    }
    const halfSpan = far * 0.5 - near * 0.5
    return Math.max(0, Math.min(1, (d * 0.5 - near * 0.5) / halfSpan))
}

/**
 * Compute §3.4 fog blend weight in `[0, 1]` for a view-space distance `d`.
 *
 * @param {number} d - Non-negative view-space distance
 * @param {object} [params]
 * @param {'linear'|'exp'|'exp2'} [params.mode='linear']
 * @param {number} [params.near=0]
 * @param {number} [params.far=100]
 * @param {number} [params.density=0.01]
 * @returns {number}
 */
export function computeFogWeight(d, params = {}) {
    const safeParams = normalizeFogParams(params)
    const mode = ownProp(safeParams, 'mode') ?? FOG_DEFAULTS.mode
    if (mode === 'linear') return linearFogWeight(d, safeParams)
    if (!Number.isFinite(d) || d <= 0) return 0
    const supplied = ownProp(safeParams, 'density')
    const rawDensity = supplied === undefined ? FOG_DEFAULTS.density : supplied
    const density = typeof rawDensity === 'number' && Number.isFinite(rawDensity) && rawDensity > 0 ? rawDensity : 0
    if (mode === 'exp') {
        return Math.max(0, Math.min(1, -Math.expm1(-density * d)))
    }
    if (mode === 'exp2') {
        const f = density * d
        return Math.max(0, Math.min(1, -Math.expm1(-(f * f))))
    }
    return 0
}

/**
 * Mix linear lit RGB toward linear fog color by fog weight `w` in `[0, 1]`.
 *
 * @param {number[]} litColor
 * @param {number[]} fogColor
 * @param {number} weight
 * @returns {number[]}
 */
export function applyFogLinear(litColor, fogColor, weight) {
    const w = Number.isFinite(weight) ? Math.max(0, Math.min(1, weight)) : 0
    const inv = 1 - w
    const litLength = vectorLength(litColor)
    const fogLength = vectorLength(fogColor)
    const lr = readRgbComponent(litColor, litLength, 0, FOG_DEFAULTS.color[0])
    const lg = readRgbComponent(litColor, litLength, 1, FOG_DEFAULTS.color[1])
    const lb = readRgbComponent(litColor, litLength, 2, FOG_DEFAULTS.color[2])
    const fr = readRgbComponent(fogColor, fogLength, 0, FOG_DEFAULTS.color[0])
    const fg = readRgbComponent(fogColor, fogLength, 1, FOG_DEFAULTS.color[1])
    const fb = readRgbComponent(fogColor, fogLength, 2, FOG_DEFAULTS.color[2])
    return [
        lr * inv + fr * w,
        lg * inv + fg * w,
        lb * inv + fb * w
    ]
}
