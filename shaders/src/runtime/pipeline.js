/**
 * Pipeline Executor
 * Orchestrates frame execution using a compiled graph and backend.
 */

import { WebGL2Backend } from './backends/webgl2.js'
import { WebGPUBackend } from './backends/webgpu.js'
import { expandPalette } from './palette-expansion.js'
import { getEffect } from './registry.js'
import { ELEMENT_IDENTITY, SCENE_COLOR_TEXTURE } from './expander.js'
import { Effect } from './effect.js'
import { CUBE_FACE_BASES } from '../renderer/cubeCamera.js'
import { ViewContext } from '../renderer/view-context.js'
import { CanvasSink, SinkManager } from './sink.js'
import { preflightEffect, mrtAttachmentBytes, mrtFormatBytes } from './preflight.js'
import { DiagnosticCollector } from './backends/diagnostics.js'
import { SRGB, configureWebGL2Canvas, configureWebGPUCanvas } from './color-output.js'
import { SimulationClock, STEPS_PER_SECOND } from './simulation-clock.js'
import { bindPointMotion } from './point-motion.js'
import { capabilityUseOf } from '../portable/capabilities.js'
import { coerceDiscreteInt } from '../lang/discrete-int.js'
import { isLegacy1xEdition } from './shaders-pragma.js'
import { PointResource, formatValue, parseCanonicalStepKey, readRawRgbaTexture } from './point-resource.js'
import { computeTextureBytes } from './gpu-memory-budget.js'
import { parseDimensionPercent } from './dimension-percent.js'
import { writeUniformAliases } from './uniform-aliases.js'

// A uniform scoped to one element by its `_id:` (expander elementStateKey()).
const ELEMENT_SCOPED = new RegExp(`_id_${ELEMENT_IDENTITY}@[^@]+$`)
// An element's state key, with its identity and op captured.
const ELEMENT_KEY = new RegExp(`^id_(${ELEMENT_IDENTITY})@(.+)$`)
// A particle texture scoped to an emitter by its node or its `_id:`.
const SCOPED_PARTICLE_TEXTURE = new RegExp(`^(xyz|vel|rgba|points_trail)_(node_\\d+|id_${ELEMENT_IDENTITY}@[^@]+)$`)

/**
 * Oscillator evaluation functions.
 * Each returns a value between 0 and 1 based on the time phase.
 *
 * Oscillator types:
 * 0: sine    - 0 → 1 → 0 (smooth)
 * 1: tri     - 0 → 1 → 0 (linear)
 * 2: saw     - 0 → 1
 * 3: sawInv  - 1 → 0
 * 4: square  - 0 or 1
 * 5: noise   - periodic 2D noise
 * 6: noise2d - two-stage periodic noise
 */
const TAU = Math.PI * 2
// The program-camera renderers whose rotation parameter is in degrees and whose
// shaders read radians (_withRotationRadians).
const RADIAN_ROTATION_RENDERERS = new Set().add('renderLandscape3d').add('pointsRender').add('pointsBillboardRender')

/**
 * Format an arbitrary thrown value for diagnostic logging without throwing on
 * null, primitives, cyclic objects, BigInt properties, or throwing getters.
 * @param {unknown} err
 * @returns {string}
 */
function formatPipelineError(err) {
    if (err !== null && (typeof err === 'object' || typeof err === 'function')) {
        try {
            if (err.detail) return String(err.detail)
        } catch {
            // Ignore throwing getters when formatting diagnostics
        }
        try {
            if (err.message) return String(err.message)
        } catch {
            // Ignore throwing getters when formatting diagnostics
        }
        try {
            const serialized = JSON.stringify(err)
            if (serialized !== undefined) return serialized
        } catch {
            // Fall through on cyclic objects or BigInt properties
        }
    }
    try {
        return String(err)
    } catch {
        return Object.prototype.toString.call(err)
    }
}

function toFiniteDimensionNumber(value) {
    if (typeof value === 'symbol' || typeof value === 'bigint') return NaN
    try {
        const numeric = Number(value)
        return Number.isFinite(numeric) ? numeric : NaN
    } catch {
        return NaN
    }
}

function computeParamDimension(value, multiplier, exponent) {
    const numeric = toFiniteDimensionNumber(value)
    if (!Number.isFinite(numeric) || !Number.isFinite(multiplier) || !Number.isFinite(exponent)) return NaN
    return Math.pow(numeric * multiplier, exponent)
}

const MAX_ARRAY_LENGTH = 0xFFFFFFFF
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_FOR_EACH = Map.prototype.forEach
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_FOR_EACH = Set.prototype.forEach

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    const len = value.length
    return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : -1
}

function appendOwnArrayItem(array, value) {
    Object.defineProperty(array, array.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function coordinate(pair, index, fallback) {
    return Object.hasOwn(pair, index) ? pair[index] : fallback
}

function writeCoordinate(pair, index, value) {
    if (Object.hasOwn(pair, index)) pair[index] = value
    else defineOwnIndex(pair, index, value)
}

function defineOwnIndex(array, index, value) {
    Object.defineProperty(array, index, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function snapshotMap(map, select) {
    const items = []
    MAP_FOR_EACH.call(map, (value, key) => appendOwnArrayItem(items, select(value, key)))
    return items
}

function createOwnSet(items) {
    const set = new Set()
    const length = safeArrayLength(items)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(items, i)) SET_ADD.call(set, items[i])
    }
    return set
}

function snapshotSet(set) {
    const items = []
    if (set) SET_FOR_EACH.call(set, value => appendOwnArrayItem(items, value))
    return items
}

function* ownItems(items) {
    if (!Array.isArray(items)) {
        yield* items
        return
    }
    const length = safeArrayLength(items)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(items, i)) yield items[i]
    }
}

function forEachOwn(items, visit) {
    const length = safeArrayLength(items)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(items, i)) visit(items[i], i)
    }
}

function mapOwn(items, select) {
    const length = Math.max(0, safeArrayLength(items))
    const result = new Array(length)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(items, i)) defineOwnIndex(result, i, select(items[i], i))
    }
    return result
}

function filterOwn(items, match) {
    const result = []
    for (const item of ownItems(items)) {
        if (match(item)) appendOwnArrayItem(result, item)
    }
    return result
}

function findOwn(items, match) {
    if (!items) return undefined
    for (const item of ownItems(items)) {
        if (match(item)) return item
    }
    return undefined
}

function someOwn(items, match) {
    if (!items) return false
    for (const item of ownItems(items)) {
        if (match(item)) return true
    }
    return false
}

function everyOwn(items, match) {
    const length = safeArrayLength(items)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(items, i) && !match(items[i], i)) return false
    }
    return true
}

function arrayIncludes(array, target) {
    const len = safeArrayLength(array)
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(array, i) && array[i] === target) return true
    }
    return false
}

function joinOwnStrings(items, sep) {
    let out = ''
    for (let i = 0; i < items.length; i++) {
        if (i > 0) out += sep
        out += items[i]
    }
    return out
}

function sortStrings(items) {
    const out = []
    for (let i = 0; i < items.length; i++) {
        const item = items[i]
        let pos = out.length
        appendOwnArrayItem(out, item)
        while (pos > 0 && out[pos - 1] > item) {
            defineOwnIndex(out, pos, out[pos - 1])
            pos -= 1
        }
        defineOwnIndex(out, pos, item)
    }
    return out
}

function ownRecordStringValues(record) {
    const out = []
    if (!isPlainRecord(record)) return out
    const keys = Object.keys(record)
    for (let i = 0; i < keys.length; i++) {
        const value = record[keys[i]]
        if (typeof value === 'string') appendOwnArrayItem(out, value)
    }
    return out
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer')?.get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const ARRAY_BUFFER_DETACHED = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get

function isBufferDetached(buffer) {
    if (!buffer || typeof buffer !== 'object') return false
    if (ARRAY_BUFFER_DETACHED) {
        try {
            return Boolean(ARRAY_BUFFER_DETACHED.call(buffer))
        } catch {
            return false
        }
    }
    return Boolean(buffer.detached)
}

function numericTypedArrayLength(value) {
    if (value === null || typeof value !== 'object' || !TYPED_ARRAY_TAG || !TYPED_ARRAY_AT) return -1
    let tag
    try {
        tag = TYPED_ARRAY_TAG.call(value)
    } catch {
        return -1
    }
    if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
    try {
        TYPED_ARRAY_AT.call(value, 0)
        const buffer = TYPED_ARRAY_BUFFER.call(value)
        if (isBufferDetached(buffer)) return -1
        return TYPED_ARRAY_LENGTH.call(value)
    } catch {
        return -1
    }
}

/**
 * Whether a surface name is a state surface, which keeps its final bindings at
 * the end of a frame (swapBuffers()).
 * @param {string} name
 * @returns {boolean}
 */
function passOutputIds(pass, storageIds = null) {
    const ids = []
    const outputs = ownProp(pass, 'outputs')
    if (isPlainRecord(outputs)) {
        const keys = Object.keys(outputs)
        for (let i = 0; i < keys.length; i++) {
            const value = outputs[keys[i]]
            if (typeof value === 'string') appendOwnArrayItem(ids, value)
        }
    }
    if (storageIds !== null) {
        const len = safeArrayLength(storageIds)
        for (let i = 0; i < len; i++) {
            if (!Object.hasOwn(storageIds, i)) continue
            const value = storageIds[i]
            if (typeof value === 'string') appendOwnArrayItem(ids, value)
        }
    } else {
        const storageTextures = ownProp(pass, 'storageTextures')
        if (isPlainRecord(storageTextures)) {
            const keys = Object.keys(storageTextures)
            for (let i = 0; i < keys.length; i++) {
                const value = storageTextures[keys[i]]
                if (typeof value === 'string') appendOwnArrayItem(ids, value)
            }
        }
    }
    return ids
}

function parseGlobalName(texId) {
    return typeof texId === 'string' && texId.startsWith('global_') ? texId.slice(7) : null
}

// Compilation and live graph validation must agree on the writes that
// rotate a marked output. Physical texture compatibility is checked at draw time.
export function sceneHistoryWriters(draws, passes) {
    const history = new Map()
    const mark = name => {
        if (typeof name !== 'string' || !/^o[0-7]$/.test(name)) throw new RangeError('Invalid previous scene output')
        MAP_SET.call(history, name, { remaining: 0 })
    }
    const drawCount = safeArrayLength(draws)
    if (drawCount > 0) {
        for (let i = 0; i < drawCount; i++) {
            if (!Object.hasOwn(draws, i)) continue
            const ir = ownProp(draws[i], 'ir')
            const materials = ownProp(ir, 'materials')
            if (isPlainRecord(materials)) {
                const keys = Object.keys(materials)
                for (let k = 0; k < keys.length; k++) {
                    const material = materials[keys[k]]
                    if (ownProp(material, 'previousFrame') === true) mark(ownProp(material, 'albedoSurface'))
                }
            }
            const environment = ownProp(ir, 'environment')
            if (ownProp(environment, 'previousFrame') === true) mark(ownProp(environment, 'surface'))
        }
    }
    if (!history.size) return null
    const passCount = safeArrayLength(passes)
    if (passCount > 0) {
        for (let i = 0; i < passCount; i++) {
            if (!Object.hasOwn(passes, i)) continue
            const pass = passes[i]
            const seen = new Set()
            const storageTextures = ownProp(pass, 'storageTextures')
            const storageIds = ownRecordStringValues(storageTextures)
            let conditionsChecked = false
            let hasConditions = false
            let repeatRead = false
            let repeat = null
            const outputIds = passOutputIds(pass, storageIds)
            for (let j = 0; j < outputIds.length; j++) {
                const id = outputIds[j]
                const name = parseGlobalName(id)
                const entry = MAP_GET.call(history, name)
                if (!entry) continue
                if (!conditionsChecked) {
                    conditionsChecked = true
                    hasConditions = Boolean(ownProp(pass, 'conditions'))
                }
                if (!repeatRead) {
                    repeatRead = true
                    repeat = ownProp(pass, 'repeat')
                }
                if (SET_HAS.call(seen, name) || hasConditions || arrayIncludes(storageIds, id) ||
                    (repeat != null && (!Number.isSafeInteger(repeat) || repeat < 1))) {
                    throw new RangeError(`Unresolved write to previous(${name})`)
                }
                SET_ADD.call(seen, name)
                entry.remaining += repeat ?? 1
                if (!Number.isSafeInteger(entry.remaining)) throw new RangeError(`Too many writes to previous(${name})`)
            }
        }
    }
    MAP_FOR_EACH.call(history, (entry, name) => {
        if (!entry.remaining) throw new RangeError(`Missing writer for previous(${name})`)
    })
    return history
}

// Whole-frame passes cannot supply the scene images between ordered draws.
function requiresSceneSequence(graph) {
    const draws = ownProp(graph, 'sceneDraws')
    const drawCount = safeArrayLength(draws)
    if (drawCount <= 1) return false
    let ownCount = 0
    for (let i = 0; i < drawCount; i++) {
        if (!Object.hasOwn(draws, i)) continue
        if (isPlainRecord(draws[i])) {
            ownCount += 1
            if (ownCount > 1) return true
        }
    }
    return false
}

// A cube face uses a whole-frame render. It cannot refresh the surfaces
// between scene draws, so reading back a face could return an earlier frame.
export function assertCubemapSupported(graph) {
    if (requiresSceneSequence(graph)) {
        throw new Error('renderCubemap: programs with multiple scenes are not supported')
    }
}

function isStateSurfaceName(name) {
    // Exact matches
    if (name === 'xyz' || name === 'vel' || name === 'rgba' || name === 'trail') {
        return true
    }
    // Suffix matches for namespaced surfaces (e.g., points_trail, flow_trail)
    if (name.endsWith('_xyz') || name.endsWith('_vel') ||
        name.endsWith('_rgba') || name.endsWith('_trail')) {
        return true
    }
    // State texture patterns
    if (name.includes('state') || name.includes('State')) {
        return true
    }
    // Scoped particle textures: xyz_node_N, vel_node_N, rgba_node_N, points_trail_node_N,
    // or the same names keyed by an emitter's `_id:`. These are created when
    // multiple particle pipelines coexist in the same chain
    return SCOPED_PARTICLE_TEXTURE.test(name)
}

function oscSine(t) {
    // Smooth continuous sine: 0->1->0 over t=0..1, no discontinuity at wrap
    return (1.0 - Math.cos(t * TAU)) * 0.5
}

function oscTri(t) {
    // Triangle wave: 0->1->0 over t=0..1
    const tf = t - Math.floor(t)
    return 1.0 - Math.abs(tf * 2.0 - 1.0)
}

function oscSaw(t) {
    // Sawtooth: 0->1 over t=0..1
    return t - Math.floor(t)
}

function oscSawInv(t) {
    // Inverted sawtooth: 1->0 over t=0..1
    return 1.0 - (t - Math.floor(t))
}

function oscSquare(t) {
    // Square wave: 0 or 1
    return (t - Math.floor(t)) >= 0.5 ? 1.0 : 0.0
}

// Lifecycle-hook detection: an effect carries a real hook when the
// config constructor stored a config callback or a subclass (or a plain
// registered object) defines a function for it. The base-class no-ops and
// missing keys must never count — plain-object definitions registered via
// registerEffect() may omit hooks entirely.
function hasLifecycleHook(effectDef, hook) {
    if (!effectDef) return false
    const configKey = '_config' + hook.charAt(0).toUpperCase() + hook.slice(1)
    if (typeof effectDef[configKey] === 'function') return true
    return typeof effectDef[hook] === 'function' && effectDef[hook] !== Effect.prototype[hook]
}

// Simple hash for noise
function hash21(px, py, s) {
    let x = (px * 234.34 + s) % 1
    let y = (py * 435.345 + s) % 1
    if (x < 0) x += 1
    if (y < 0) y += 1
    const p = x + y + (x + y) * 34.23
    return (x * y * p) % 1
}

// Value noise 2D
function noise2D(px, py, s) {
    const ix = Math.floor(px)
    const iy = Math.floor(py)
    let fx = px - ix
    let fy = py - iy
    fx = fx * fx * (3 - 2 * fx)
    fy = fy * fy * (3 - 2 * fy)

    const a = hash21(ix, iy, s)
    const b = hash21(ix + 1, iy, s)
    const c = hash21(ix, iy + 1, s)
    const d = hash21(ix + 1, iy + 1, s)

    return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy
}

// Looping noise - samples on a circle for seamless temporal loops
function oscNoise(t, seed) {
    const temporal = t % 1
    const angle = temporal * TAU
    const radius = 2
    const loopX = Math.cos(angle) * radius
    const loopY = Math.sin(angle) * radius
    const n1 = noise2D(loopX + seed, loopY + seed, seed)
    const n2 = noise2D(loopX + seed * 2, loopY + seed * 2, seed)
    return (n1 + n2) / 2
}

// Two-stage periodic noise (noise2d, kind 6) - mirrors the osc2d effect:
//   scaledTime = periodicValue(time, timeNoise) * speed
//   value      = periodicValue(scaledTime, valueNoise)
// `time` is the normalized loop time plus the phase offset; speed is applied
// once, after the first periodic wrap, exactly as in the osc2d shader.
// osc() has no spatial position, so both noise stages are sampled at a fixed
// position derived from the seed (the osc2d shader salts the second stage with
// +12345). periodicValue() has period 1 in time, so whole-number speeds loop
// seamlessly.
function oscNoise2d(time, speed, seed) {
    const periodicValue = (x, v) => (Math.sin((x - v) * TAU) + 1) * 0.5
    const px = (Math.abs(seed % 16) + 0.5) / 16
    const py = (Math.abs(Math.floor(seed / 16) % 16) + 0.5) / 16
    const timeNoise = noise2D(px, py, seed + 12345)
    const valueNoise = noise2D(px, py, seed)
    const scaledTime = periodicValue(time, timeNoise) * speed
    return periodicValue(scaledTime, valueNoise)
}

const AUTOMATION_FIELD_RANGES = {
    unit: { min: 0, max: 1 },
    oscillatorSpeed: { min: -20, max: 20 },
    oscillatorOffset: { min: -1, max: 1 },
    oscillatorSeed: { min: 1, max: 9999 },
    midiSensitivity: { min: 0, max: 10 }
}
const MAX_AUTOMATION_DEPTH = 8

// 16-point Gauss-Legendre nodes and weights on [-1, 1]. Fixed quadrature keeps
// noise and deeply nested rate modulation deterministic and seekable.
const INTEGRATION_NODES = [
    -0.9894009349916499, -0.9445750230732326, -0.8656312023878318, -0.755404408355003,
    -0.6178762444026438, -0.4580167776572274, -0.2816035507792589, -0.0950125098376374,
    0.0950125098376374, 0.2816035507792589, 0.4580167776572274, 0.6178762444026438,
    0.755404408355003, 0.8656312023878318, 0.9445750230732326, 0.9894009349916499
]
const INTEGRATION_WEIGHTS = [
    0.0271524594117541, 0.0622535239386479, 0.0951585116824928, 0.1246289712555339,
    0.1495959888165767, 0.1691565193950025, 0.1826034150449236, 0.1894506104550685,
    0.1894506104550685, 0.1826034150449236, 0.1691565193950025, 0.1495959888165767,
    0.1246289712555339, 0.0951585116824928, 0.0622535239386479, 0.0271524594117541
]
const INTEGRATION_RULES = [
    { nodes: INTEGRATION_NODES, weights: INTEGRATION_WEIGHTS },
    {
        nodes: [
            -0.9602898564975363, -0.7966664774136267, -0.525532409916329,
            -0.1834346424956498, 0.1834346424956498, 0.525532409916329,
            0.7966664774136267, 0.9602898564975363
        ],
        weights: [
            0.1012285362903763, 0.2223810344533745, 0.3137066458778873,
            0.362683783378362, 0.362683783378362, 0.3137066458778873,
            0.2223810344533745, 0.1012285362903763
        ]
    },
    {
        nodes: [-0.8611363115940526, -0.3399810435848563, 0.3399810435848563, 0.8611363115940526],
        weights: [0.3478548451374538, 0.6521451548625461, 0.6521451548625461, 0.3478548451374538]
    },
    {
        nodes: [-0.5773502691896257, 0.5773502691896257],
        weights: [1, 1]
    }
]

// Keep own enumerable fields in sync when a pass changes between frames.
// A stale uniform key, even with value undefined, can mask a global binding.
function refreshPassFields(target, source, skip) {
    for (const key in target) {
        if (!Object.hasOwn(source, key)) delete target[key]
    }
    for (const key in source) {
        if (key !== skip && Object.hasOwn(source, key)) target[key] = source[key]
    }
}

function isAutomationValue(value) {
    if (!value || typeof value !== 'object') return false
    if (Object.hasOwn(value, 'type')) {
        const t = value.type
        if (t === 'Oscillator' || t === 'Midi' || t === 'Audio') return true
    }
    if (Object.hasOwn(value, '_ast') && value._ast && typeof value._ast === 'object' && Object.hasOwn(value._ast, 'type')) {
        const astType = value._ast.type
        return astType === 'Oscillator' || astType === 'Midi' || astType === 'Audio'
    }
    return false
}

export function isRuntimeIntegerFunction(value, spec, graph) {
    return Boolean(
        spec && typeof spec === 'object' && Object.hasOwn(spec, 'type') && spec.type === 'int' &&
        value && typeof value === 'object' && Object.hasOwn(value, 'fn') && typeof value.fn === 'function' &&
        !isLegacy1xEdition(graph)
    )
}

// A vector whose components include a binding, such as vec3(0, osc(), 0).
function isBoundVector(value) {
    const len = safeArrayLength(value)
    if (len <= 0) return false
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(value, i) && isAutomationValue(value[i])) return true
    }
    return false
}

// A value that a binding drives: a bound scalar or a bound vector.
function isBoundValue(value) {
    return isAutomationValue(value) || isBoundVector(value)
}

// The range of one component of a bound vector, from the consumer's spec
// ({ min: [x, y, z], max: [x, y, z] }, or scalar bounds for every component).
function componentRange(range, index) {
    if (!range) return undefined
    const min = Array.isArray(range.min) ? range.min[index] : range.min
    const max = Array.isArray(range.max) ? range.max[index] : range.max
    return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : undefined
}

// A declared dependency's value, for comparison by value: a number, a
// string, a boolean, a vector or an object compares equal to the same value,
// whatever object holds it and in whatever key order. Infinity and -Infinity
// are values of their own. NaN equals nothing, as it never compared equal
// before dependencies were declared, so a NaN value regenerates each time.
let nanKeys = 0
function dependencyValueKey(value, active = new Map()) {
    if (typeof value === 'number') {
        if (Number.isNaN(value)) return `NaN#${nanKeys++}`
        return Number.isFinite(value) ? `n:${value}` : `n:${value > 0 ? 'Infinity' : '-Infinity'}`
    }
    if (Array.isArray(value)) {
        const len = safeArrayLength(value)
        if (len < 0) return '[]'
        if (active.has(value)) return `<Circular:${active.get(value)}>`
        active.set(value, active.size)
        try {
            const parts = []
            for (let i = 0; i < len; i++) {
                const item = Object.hasOwn(value, i) ? value[i] : undefined
                appendOwnArrayItem(parts, dependencyValueKey(item, active))
            }
            return `[${joinOwnStrings(parts, ',')}]`
        } finally {
            active.delete(value)
        }
    }
    if (value && typeof value === 'object') {
        if (active.has(value)) return `<Circular:${active.get(value)}>`
        active.set(value, active.size)
        try {
            const parts = []
            const keys = sortStrings(Object.keys(value))
            for (let i = 0; i < keys.length; i++) {
                const key = keys[i]
                if (!Object.prototype.propertyIsEnumerable.call(value, key)) continue
                appendOwnArrayItem(parts, `${JSON.stringify(key)}:${dependencyValueKey(value[key], active)}`)
            }
            return `{${joinOwnStrings(parts, ',')}}`
        } finally {
            active.delete(value)
        }
    }
    return `${typeof value}:${String(value)}`
}

function lerpRange(safeMin, safeMax, t) {
    const unit = Number.isFinite(t) ? t : 0
    const span = safeMax - safeMin
    if (Number.isFinite(span)) {
        const result = safeMin + unit * span
        if (Number.isFinite(result)) return result
    }
    const blended = safeMin * (1 - unit) + safeMax * unit
    return Number.isFinite(blended) ? blended : safeMin
}

function scaleAutomationValue(value, range) {
    if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return value
    return lerpRange(range.min, range.max, value)
}

function resolveAutomationField(value, normalizedTime, range, externalState, depth, stack, fallback, context) {
    if (isAutomationValue(value)) {
        return evaluateAutomation(value, normalizedTime, range, externalState, depth + 1, stack, context)
    }
    return Number.isFinite(value) ? value : fallback
}

function hasDynamicAutomationFields(config) {
    const ownType = Object.hasOwn(config, 'type') ? config.type : undefined
    const ownAst = Object.hasOwn(config, '_ast') && config._ast && typeof config._ast === 'object' ? config._ast : null
    const ownAstType = ownAst && Object.hasOwn(ownAst, 'type') ? ownAst.type : undefined
    const fields = ownType === 'Midi' || ownAstType === 'Midi'
        ? ['min', 'max', 'sensitivity']
        : ['min', 'max']
    return someOwn(fields, field => isAutomationValue(config[field]))
}

function oscPrimitive(type, x) {
    const whole = Math.floor(x)
    const fraction = x - whole
    switch (type) {
        case 0:
            return x * 0.5 - Math.sin(x * TAU) / (2 * TAU)
        case 1: {
            const partial = fraction < 0.5
                ? fraction * fraction
                : 2 * fraction - fraction * fraction - 0.5
            return whole * 0.5 + partial
        }
        case 2:
            return whole * 0.5 + fraction * fraction * 0.5
        case 3:
            return x - (whole * 0.5 + fraction * fraction * 0.5)
        case 4:
            return whole * 0.5 + Math.max(0, fraction - 0.5)
        default:
            return null
    }
}

function canIntegrateOscillatorExactly(config) {
    return config.oscType >= 0 && config.oscType <= 4 &&
        Number.isFinite(config.min) && Number.isFinite(config.max) && Number.isFinite(config.speed) &&
        Number.isFinite(config.offset) && Number.isFinite(config.seed)
}

function integrateSimpleOscillator(config, normalizedTime) {
    const { oscType, min, max, speed, offset } = config
    if (speed === 0) {
        return evaluateOscillator(config, 0, null, 0, new Set()) * normalizedTime
    }
    const start = oscPrimitive(oscType, offset)
    const end = oscPrimitive(oscType, offset + speed * normalizedTime)
    const rawIntegral = (end - start) / speed
    return min * normalizedTime + (max - min) * rawIntegral
}

function integrateAutomation(config, normalizedTime, range, externalState, depth, stack, context) {
    const ownType = Object.hasOwn(config, 'type') ? config.type : undefined
    const ownAst = Object.hasOwn(config, '_ast') && config._ast && typeof config._ast === 'object' ? config._ast : null
    const ownAstType = ownAst && Object.hasOwn(ownAst, 'type') ? ownAst.type : undefined
    let integral
    if ((ownType === 'Oscillator' || ownAstType === 'Oscillator') &&
        canIntegrateOscillatorExactly(config)) {
        integral = integrateSimpleOscillator(config, normalizedTime)
    } else if ((ownType === 'Midi' || ownType === 'Audio' ||
        ownAstType === 'Midi' || ownAstType === 'Audio') &&
        !hasDynamicAutomationFields(config)) {
        // External inputs expose the current snapshot rather than a history.
        // Treat that snapshot as constant across the requested interval.
        integral = evaluateAutomation(
            config, normalizedTime, null, externalState, depth + 1, stack, context) * normalizedTime
    } else {
        // Decrease the quadrature order as rate modulators nest. This bounds an
        // eight-level graph to thousands, rather than millions, of evaluations
        // while retaining the highest precision at the user-visible output.
        const rule = INTEGRATION_RULES[Math.min(depth, INTEGRATION_RULES.length - 1)]
        const midpoint = normalizedTime * 0.5
        const halfWidth = normalizedTime * 0.5
        let sum = 0
        for (let i = 0; i < rule.nodes.length; i++) {
            const sampleTime = midpoint + halfWidth * rule.nodes[i]
            sum += rule.weights[i] * evaluateAutomation(
                config, sampleTime, null, externalState, depth + 1, stack, context)
        }
        integral = halfWidth * sum
    }

    if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return integral
    return range.min * normalizedTime + integral * (range.max - range.min)
}

function evaluateAutomation(config, normalizedTime, range, externalState, depth = 0, stack = new Set(),
    context = { wallTime: Date.now() }) {
    if (!isAutomationValue(config) || depth > MAX_AUTOMATION_DEPTH || stack.has(config)) {
        return scaleAutomationValue(0, range)
    }

    stack.add(config)
    let value
    try {
        const ownType = Object.hasOwn(config, 'type') ? config.type : undefined
        const ownAst = Object.hasOwn(config, '_ast') && config._ast && typeof config._ast === 'object' ? config._ast : null
        const ownAstType = ownAst && Object.hasOwn(ownAst, 'type') ? ownAst.type : undefined
        if (ownType === 'Oscillator' || ownAstType === 'Oscillator') {
            value = evaluateOscillator(config, normalizedTime, externalState, depth, stack, context)
        } else if (ownType === 'Midi' || ownAstType === 'Midi') {
            const midiState = externalState?.midi?.getPortState
                ? externalState.midi.getPortState(config)
                : externalState?.midi
            const min = resolveAutomationField(
                config.min, normalizedTime, AUTOMATION_FIELD_RANGES.unit, externalState, depth, stack, 0, context)
            const max = resolveAutomationField(
                config.max, normalizedTime, AUTOMATION_FIELD_RANGES.unit, externalState, depth, stack, 1, context)
            const sensitivity = resolveAutomationField(
                config.sensitivity, normalizedTime, AUTOMATION_FIELD_RANGES.midiSensitivity,
                externalState, depth, stack, 1, context)
            value = evaluateMidi(config, midiState, context.wallTime, min, max, sensitivity)
        } else if (config._invalid) {
            value = Number.isFinite(config.min) ? config.min : 0
        } else {
            const min = resolveAutomationField(
                config.min, normalizedTime, AUTOMATION_FIELD_RANGES.unit, externalState, depth, stack, 0, context)
            const max = resolveAutomationField(
                config.max, normalizedTime, AUTOMATION_FIELD_RANGES.unit, externalState, depth, stack, 1, context)
            value = evaluateAudio(config, externalState?.audio, min, max)
        }
    } finally {
        stack.delete(config)
    }
    return scaleAutomationValue(value, range)
}

/**
 * Evaluate an oscillator value based on current time and animation duration.
 *
 * @param {object} osc - Oscillator configuration
 * @param {number} osc.oscType - 0:sine, 1:tri, 2:saw, 3:sawInv, 4:square, 5:noise
 * @param {number} osc.min - Minimum output value
 * @param {number} osc.max - Maximum output value
 * @param {number} osc.speed - Speed multiplier (integer, divides evenly into loop)
 * @param {number} osc.offset - Phase offset 0..1
 * @param {number} osc.seed - Noise seed (for noise type only)
 * @param {number} normalizedTime - Time normalized to animation duration (0..1)
 * @returns {number} The evaluated oscillator value
 */
export function evaluateOscillator(osc, normalizedTime, externalState, depth = 0, stack = new Set(), context) {
    if (!osc || typeof osc !== 'object') return 0
    const { oscType } = osc
    const safeTime = Number.isFinite(normalizedTime) ? normalizedTime : 0
    const min = resolveAutomationField(
        osc.min, safeTime, AUTOMATION_FIELD_RANGES.unit, externalState, depth, stack, 0, context)
    const max = resolveAutomationField(
        osc.max, safeTime, AUTOMATION_FIELD_RANGES.unit, externalState, depth, stack, 1, context)
    const offset = resolveAutomationField(
        osc.offset, safeTime, AUTOMATION_FIELD_RANGES.oscillatorOffset, externalState, depth, stack, 0, context)
    const seed = resolveAutomationField(
        osc.seed, safeTime, AUTOMATION_FIELD_RANGES.oscillatorSeed, externalState, depth, stack, 1, context)

    // A modulated rate is frequency modulation, so phase is the integral of
    // rate. Literal rates keep the existing closed form exactly.
    const rawPhase = isAutomationValue(osc.speed)
        ? integrateAutomation(
            osc.speed, safeTime, AUTOMATION_FIELD_RANGES.oscillatorSpeed,
            externalState, depth, stack, context)
        : safeTime * (Number.isFinite(osc.speed) ? osc.speed : 1)
    const phase = Number.isFinite(rawPhase) ? rawPhase : 0
    const t = Number.isFinite(phase + offset) ? phase + offset : 0

    // Get raw oscillator value (0..1)
    let value
    switch (oscType) {
        case 0: value = oscSine(t); break
        case 1: value = oscTri(t); break
        case 2: value = oscSaw(t); break
        case 3: value = oscSawInv(t); break
        case 4: value = oscSquare(t); break
        case 5: value = oscNoise(t, seed); break
        case 6: {
            const speed = resolveAutomationField(
                osc.speed, safeTime, AUTOMATION_FIELD_RANGES.oscillatorSpeed,
                externalState, depth, stack, 1, context)
            const noiseTime = Number.isFinite(safeTime + offset) ? safeTime + offset : 0
            value = oscNoise2d(noiseTime, Number.isFinite(speed) ? speed : 1, seed)
            break
        }
        default: value = 0
    }

    // Map to min..max range
    const unitValue = Number.isFinite(value) ? value : 0
    const safeMin = Number.isFinite(min) ? min : 0
    const safeMax = Number.isFinite(max) ? max : 1
    return lerpRange(safeMin, safeMax, unitValue)
}

function triggerDecay(currentTime, noteTime, sensitivity) {
    const elapsed = Number.isFinite(currentTime) && Number.isFinite(noteTime)
        ? Math.max(0, currentTime - noteTime)
        : 0
    const rate = Number.isFinite(sensitivity) ? Math.max(0, sensitivity) : 0
    const product = elapsed * rate * 0.001
    return Number.isFinite(product) ? Math.min(1, Math.max(0, product)) : 1
}

/**
 * Evaluate a MIDI automation value based on channel state.
 *
 * MIDI Modes:
 * 0: noteChange - value from note number regardless of gate
 * 1: gateNote - value from note only while gate is on
 * 2: gateVelocity - value from velocity only while gate is on
 * 3: triggerNote - note value with time-based falloff from note-on
 * 4: velocity - velocity with time-based falloff (default)
 *
 * @param {object} config - MIDI configuration
 * @param {number} config.channel - MIDI channel (1-16)
 * @param {number} config.mode - MIDI mode (0-4)
 * @param {number} config.min - Minimum output value
 * @param {number} config.max - Maximum output value
 * @param {number} config.sensitivity - Trigger falloff rate (higher = faster decay)
 * @param {import('./external-input.js').MidiState} midiState - Current MIDI state
 * @param {number} currentTime - Current time (Date.now())
 * @returns {number} The evaluated value in min..max range
 */
function finiteOr(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function evaluateMidi(config, midiState, currentTime, min = config?.min, max = config?.max,
    sensitivity = config?.sensitivity) {
    const safeMin = Number.isFinite(min) ? min : 0
    const safeMax = Number.isFinite(max) ? max : 1
    if (!config || typeof config !== 'object' || config._invalid || !midiState || typeof midiState !== 'object') return safeMin

    const { mode } = config
    const hasZone = config.zone !== undefined
    if (hasZone && (config.channel !== undefined || (config.zone !== 0 && config.zone !== 1))) return safeMin
    if (config.members !== undefined && (!hasZone || !Number.isInteger(config.members) ||
        config.members < 1 || config.members > 15)) return safeMin
    if (!hasZone && typeof mode === 'number' && mode >= 5 &&
        (!Number.isInteger(config.channel) || config.channel < 1 || config.channel > 16)) return safeMin
    const voice = hasZone
        ? (typeof midiState.getZoneVoice === 'function' ? midiState.getZoneVoice(config) : null)
        : null
    if (hasZone && !voice) return safeMin
    const channel = hasZone
        ? voice.channel
        : (typeof midiState.getChannel === 'function' ? midiState.getChannel(config.channel) : null)
    const note = voice ? { ...voice, gate: 1 } : channel
    if (!note || typeof note !== 'object') return safeMin

    let rawValue = 0

    switch (mode) {
        case 0: // noteChange - value from note regardless of gate
            rawValue = note.key
            break

        case 1: // gateNote - value from note only while gate on
            if (note.gate === 1) {
                rawValue = note.key
            }
            break

        case 2: // gateVelocity - value from velocity only while gate on
            if (note.gate === 1) {
                rawValue = note.velocity
            }
            break

        case 3: // triggerNote - note value with falloff
            if (note.gate === 1) {
                rawValue = note.key
                const decay = triggerDecay(currentTime, note.time, sensitivity)
                rawValue = rawValue * (1 - decay)
            }
            break

        case 5: // 7-bit control change
        case 6: { // paired 14-bit control change
            if (!channel || typeof channel !== 'object') return safeMin
            const cc = config.cc ?? 1
            if (!Number.isInteger(cc) || cc < 0 || cc > (mode === 6 ? 31 : 127)) return safeMin
            const normalized = mode === 6
                ? finiteOr(channel.cc14?.[cc], 0) / 16383
                : finiteOr(channel.cc?.[cc], 0) / 127
            return lerpRange(safeMin, safeMax, normalized)
        }

        case 7: {
            if (!channel || typeof channel !== 'object') return safeMin
            if (!Number.isInteger(config.nrpn) || config.nrpn < 0 || config.nrpn > 16382) return safeMin
            const nrpnVal = typeof channel.nrpn?.get === 'function' ? channel.nrpn.get(config.nrpn) : 0
            return lerpRange(safeMin, safeMax, finiteOr(nrpnVal, 0) / 16383)
        }
        case 8:
            if (!channel || typeof channel !== 'object') return safeMin
            return lerpRange(safeMin, safeMax, finiteOr(channel.pitchBend, 8192) / 16383)
        case 9:
            if (!channel || typeof channel !== 'object') return safeMin
            return lerpRange(safeMin, safeMax, finiteOr(channel.pressure, 0) / 127)
        case 10:
            if (!channel || typeof channel !== 'object') return safeMin
            return lerpRange(safeMin, safeMax, finiteOr(channel.polyPressure?.[note.key], 0) / 127)

        case 4: // velocity (default) - velocity with falloff
        default:
            if (note.gate === 1) {
                rawValue = note.velocity
                const decay = triggerDecay(currentTime, note.time, sensitivity)
                rawValue = rawValue * (1 - decay)
            }
            break
    }

    // Map 0-127 MIDI range to min-max output range
    const normalized = (Number.isFinite(rawValue) ? rawValue : 0) / 127
    return lerpRange(safeMin, safeMax, normalized)
}

function hasAudioSelectorIntent(config) {
    const ownAst = Object.hasOwn(config, '_ast') && config._ast && typeof config._ast === 'object' ? config._ast : null
    const source = ownAst && Object.hasOwn(ownAst, 'type') && ownAst.type === 'Audio' ? ownAst : config
    return config.name !== undefined || config.id !== undefined ||
        config.channel !== undefined ||
        source.name !== undefined || source.id !== undefined ||
        source.channel !== undefined
}

function isValidAudioSelector(config) {
    const ownAst = Object.hasOwn(config, '_ast') && config._ast && typeof config._ast === 'object' ? config._ast : null
    const source = ownAst && Object.hasOwn(ownAst, 'type') && ownAst.type === 'Audio' ? ownAst : config
    if ((source.name !== undefined && config.name === undefined) ||
        (source.id !== undefined && config.id === undefined) ||
        (source.channel !== undefined && config.channel === undefined)) return false
    if (config.name !== undefined && (typeof config.name !== 'string' || !config.name)) return false
    if (config.id !== undefined && (typeof config.id !== 'string' || !config.id || (source !== config && !config.name))) return false
    return Number.isInteger(config.channel) && config.channel >= 1 && config.channel <= 32
}

/**
 * Evaluate an audio automation value based on frequency band.
 *
 * Audio Bands:
 * 0: low - Low frequency band
 * 1: mid - Mid frequency band
 * 2: high - High frequency band
 * 3: vol - Overall volume
 * 4: raw - Bipolar time-domain/DC signal
 *
 * @param {object} config - Audio configuration
 * @param {number} config.band - Audio band or raw signal mode (0-4)
 * @param {number} config.min - Minimum output value
 * @param {number} config.max - Maximum output value
 * @param {import('./external-input.js').AudioState} audioState - Current audio state
 * @returns {number} The evaluated value in min..max range
 */
export function evaluateAudio(config, audioState, min = config?.min, max = config?.max) {
    const safeMin = Number.isFinite(min) ? min : 0
    const safeMax = Number.isFinite(max) ? max : 1
    if (!config || typeof config !== 'object' || config._invalid) return safeMin
    if (!audioState || typeof audioState !== 'object') return safeMin

    const { band } = config
    const hasSelector = hasAudioSelectorIntent(config)
    if (hasSelector && !isValidAudioSelector(config)) return safeMin
    const selectedState = hasSelector
        ? (typeof audioState.getDeviceChannelState === 'function' ? audioState.getDeviceChannelState(config) : null)
        : audioState
    if (!selectedState) return safeMin

    let rawValue = 0

    switch (band) {
        case 0: // low
            rawValue = selectedState.low
            break
        case 1: // mid
            rawValue = selectedState.mid
            break
        case 2: // high
            rawValue = selectedState.high
            break
        case 4: // raw bipolar signal
            if (selectedState.rawReady !== true) return safeMin
            {
                const rawSample = Number.isFinite(selectedState.raw) ? selectedState.raw : 0
                rawValue = (Math.max(-1, Math.min(1, rawSample)) + 1) * 0.5
            }
            break
        case 3: // vol
            rawValue = selectedState.vol
            break
        default:
            rawValue = 0
            break
    }

    // rawValue is already 0-1, clamp and map to min-max
    rawValue = Number.isFinite(rawValue) ? Math.max(0, Math.min(1, rawValue)) : 0
    return lerpRange(safeMin, safeMax, rawValue)
}

/**
 * Pass an isolated sink failure to the sink that threw it. A sink opts in
 * with an optional onError(error) method, for example to end an output whose
 * new size it cannot send. Rendering and the other sinks continue either way.
 */
function reportSinkError(error, sink) {
    if (typeof sink?.onError === 'function') sink.onError(error)
}

/**
 * The programs of a backend that belong to program graphs. Those whose ids
 * begin with `scene_` belong to SceneRenderer, which compiles, replaces and
 * releases them itself, also while a graph compiles.
 * @param {Map<string, object>} programs - The backend's programs
 * @returns {Map<string, object>} A copy without the scene's programs
 */
export function graphPrograms(programs) {
    const graph = new Map()
    MAP_FOR_EACH.call(programs, (program, id) => {
        if (!id.startsWith('scene_')) graph.set(id, program)
    })
    return graph
}

export class Pipeline {
    constructor(graph, backend, options = {}) {
        const opts = isPlainRecord(options) ? options : {}
        this.graph = graph
        // The per-step state of the graph that this one replaced (swapGraph()),
        // for a move from a position key (isRenameOf()). A new pipeline has none.
        this.previousStepStateKeys = null
        this._renameStateTextureIds = new Set()
        this.backend = backend
        // The view context effect passes take their view globals from. A
        // renderer passes its own, which its scene renderer also reads; a
        // pipeline made alone views through a default camera.
        this.viewContext = (Object.hasOwn(opts, 'viewContext') ? opts.viewContext : undefined) ?? new ViewContext()
        // Opt-in consumption of the analyzer's physical allocation plan
        // (graph.allocations): pooled virtual textures share one backend
        // texture. Default off preserves the historical one-texture-per-virtual
        // behavior for every existing program.
        this.texturePooling = Object.hasOwn(opts, 'texturePooling') && opts.texturePooling === true
        // virtualId -> storageId for pooled textures (rebuilt per recreateTextures)
        this._textureAliases = new Map()
        this.sinkManager = new SinkManager({ onError: reportSinkError })
        // Sinks receive the surface texture, whose values are extended sRGB, so
        // the descriptor stays srgb under any canvas output. A sink that wants
        // Display P3 frames exports them with a display-p3 descriptor.
        this._sinkDescriptor = {
            width: 0,
            height: 0,
            format: 'rgba8unorm',
            colorSpace: 'srgb',
            alphaMode: 'premultiplied',
            fps: 60
        }
        if (typeof backend?.present === 'function') {
            // The canvas presents with the current graph's gamut directive.
            this.sinkManager.add(new CanvasSink(backend, () => this.graph?.gamut ?? null))
        }
        // The current graph's gamut directive. While it is `gamut p3`, media
        // uploads decode in Display P3, and a display-p3 frame export skips the
        // sRGB clamp.
        if (backend) {
            backend.gamutOf = () => this.graph?.gamut ?? null
        }
        this._disposed = false
        this._pointResources = new Map()
        // Queryable structured diagnostics for the historically-silent
        // unknown-dimension-form fallback.
        this.diagnostics = new DiagnosticCollector()
        this._warnedDimensionFallbacks = new Set()
        this.frameIndex = 0
        this.lastTime = 0
        this._hasTimeReference = false
        this.surfaces = new Map()        // Global surfaces (o0-o7)
        // Surface names the current graph declares; pruneReplacedResources()
        // drops every other dynamic surface after a graph swap.
        this._activeSurfaceNames = null
        this._mipTargets = []            // Texture ids whose mip chains regenerate each frame
        this.globalUniforms = {}
        this.width = 0
        this.height = 0
        // Pre-allocate frame Maps to avoid per-frame allocation
        this.frameReadTextures = new Map()
        this.frameWriteTextures = new Map()
        // True while advance() or draw() holds a backend frame open
        this._frameOpen = false
        this.animationDuration = 10  // Default animation loop duration in seconds
        // The fixed-step simulation clock (simulation-clock.js). A graph with
        // state runs its step passes once per grid step; see render().
        this.clock = new SimulationClock(this.animationDuration)
        // The graph's step and draw passes (analyzeSimulation()), or null.
        this._simulation = null
        this._particleTrailViews = new WeakMap()
        // The start bindings of the last step and render (swapPhaseSurfaces()).
        this._stepSurfaceStart = null
        this._drawSurfaceStart = null
        // Whether the host's animation loop is running (for the edit mark).
        this._loopRunning = false
        // Pre-allocate frame state object to avoid per-frame allocation
        this._frameState = {
            frameIndex: 0,
            time: 0,
            globalUniforms: null,
            surfaces: {},
            writeSurfaces: {},
            graph: null,
            screenWidth: 0,
            screenHeight: 0
        }
        // Pre-allocated surface key arrays to avoid allocation during getFrameState
        this._surfaceKeys = []
        this._writeSurfaceKeys = []
        this._animatedPasses = new WeakMap()
        // Track render passes per frame
        this.lastPassCount = 0
        // Flag to prevent rendering during async program compilation
        this.isCompiling = false
        // Tile region state for tiled large-resolution export
        this._tileOffset = null       // [x, y] pixel offset, or null when not tiling
        this._fullResolution = null   // [w, h] full image size, or null when not tiling
        this._tileRegion = null       // the region setTileRegion() was given, for the view context
        // External input state (MIDI & Audio) - set by host application
        this.externalState = {
            midi: null,   // MidiState instance
            audio: null   // AudioState instance
        }

        // Track effect instances for asyncInit lifecycle
        this._asyncRenders = new Map()  // nodeId → cancel function
        this._asyncInitPromises = new Map()  // nodeId → in-flight asyncInit promise
        // nodeId → the AbortController of the node's lifetime, which ends when
        // a recompile replaces the graph or the pipeline is disposed. Each
        // regeneration has its own cancellation besides (_asyncRenders).
        this._asyncLifetimes = new Map()
        this._pendingAsyncUploads = new Map()  // texId → { nodeId, canvas, generation }

        // Production lifecycle hooks: effects in the current graph
        // that carry onInit/onUpdate/onDestroy, keyed by effectKey. Rebuilt
        // whenever the graph is (re)compiled; onInit fires once per pipeline.
        this._lifecycleEffects = new Map()
        this._initLifecycleDone = new Set()
        this._scopedInstances = new Set()
        this._acceptedScopedInstances = new Set()
        // Per-frame uniforms returned by onUpdate hooks, bound only for keys
        // the pass does not already resolve (shipped effects such as
        // synth/media define onUpdate hooks; their returned defaults must
        // never clobber DSL/step-provided pass values).
        this._runtimeUniforms = new Map()
        this._hasRuntimeUniforms = false
        // Pre-allocated onUpdate context (avoids per-frame allocation)
        this._updateContext = { time: 0, delta: 0, uniforms: null }
    }

    /**
     * The color space the canvas presents in: 'srgb', or 'display-p3' when the
     * host asked for it and every support check passed (color-output.js).
     * @returns {'srgb'|'display-p3'}
     */
    get colorOutput() {
        return this.backend?.colorOutput ?? SRGB
    }

    /**
     * Register an output sink for the selected render surface.
     * @param {{configure: Function, submit: Function, close: Function}} sink
     * @returns {() => void} Idempotent sink removal function
     */
    addSink(sink) {
        return this.sinkManager.add(sink)
    }

    /**
     * Report whether a registered sink asks to skip drawing the next frame.
     * @returns {boolean}
     */
    shouldDeferRender() {
        return this.sinkManager.shouldDeferRender()
    }

    /**
     * Set the MIDI state for midi() function resolution.
     * The host application should create a MidiState instance and pass it here.
     * @param {import('./external-input.js').MidiState} midiState
     */
    setMidiState(midiState) {
        this.externalState.midi = midiState
    }

    /**
     * Set the audio state for audio() function resolution.
     * The host application should create an AudioState instance and pass it here.
     * @param {import('./external-input.js').AudioState} audioState
     */
    setAudioState(audioState) {
        this.externalState.audio = audioState
    }

    /**
     * Get device capabilities from the backend.
     * Useful for UI to show/hide options or adjust defaults.
     * @returns {{isMobile: boolean, floatBlend: boolean, floatLinear: boolean, colorBufferFloat: boolean, maxDrawBuffers: number, maxTextureSize: number, maxColorBytesPerSample: number, maxStateSize: number}}
     */
    getCapabilities() {
        return this.backend?.capabilities || {
            isMobile: false,
            floatBlend: true,
            floatLinear: true,
            colorBufferFloat: true,
            maxDrawBuffers: 8,
            maxTextureSize: 4096,
            maxColorBytesPerSample: 64,
            maxStateSize: 2048
        }
    }

    /**
     * Set the animation duration for oscillators.
     * Oscillators loop evenly over this duration.
     * @param {number} seconds - Animation loop duration in seconds
     */
    setAnimationDuration(seconds) {
        this.setLoopDuration(seconds)
    }

    /**
     * Set the loop duration. It sets the simulation clock's steps per loop,
     * round(60 * seconds); the state is kept.
     * @param {number} seconds - Loop duration in seconds
     */
    setLoopDuration(seconds) {
        this.animationDuration = seconds
        this.clock.setLoopDuration(seconds)
    }

    /**
     * Whether the graph has simulation state, and so step passes.
     * @returns {boolean}
     */
    get hasSimulation() {
        if (isLegacy1xEdition(this.graph)) return false
        return this._simulation?.stepPasses.size > 0
    }

    // Only private render targets may change size. Restore output size at
    // the paper pass or the final blit. Reject graphs with state,
    // external inputs or additional outputs instead of reallocating their data.
    _canScalePreview(preview) {
        const graph = this.graph
        const passes = graph?.passes
        const last = passes?.[passes.length - 1]
        if (!graph?.textures || isLegacy1xEdition(graph) || this.hasSimulation ||
            graph.mediaSteps?.length || this._asyncResourceRecords().length ||
            last?.program !== 'blit' || !/^o[0-7]$/.test(graph.renderSurface) ||
            last.outputs?.color !== 'global_' + graph.renderSurface ||
            !graph.textures.has(last.inputs?.src)) return false
        for (const { 0: id, 1: spec } of graph.textures.entries()) {
            if (id.startsWith('global_') || spec.persistent || spec.is3D || spec.cube) return false
        }
        const written = new Set()
        let generator = false
        let nativeTargets = null
        for (const pass of ownItems(passes)) {
            if ((pass.type && pass.type !== 'render') || pass.viewport || pass.storageBuffers || pass.storageTextures) return false
            if (pass.effectKey && this._getEffect(pass.effectKey)?._configAsyncInit) return false
            if (pass !== last && nativeTargets) {
                // Grading reads by output pixel index and needs a native source.
                if (pass.effectNamespace !== 'filter' || pass.effectFunc !== 'grade' ||
                    !nativeTargets.has(pass.inputs?.inputTex) || Object.keys(pass.inputs).length !== 1) return false
            } else if (pass.effectNamespace === 'filter' && pass.effectFunc === 'texture') {
                // Paper measures relief one output pixel apart. Upsample
                // its source and keep the remaining color passes native.
                if (!generator || pass.uniforms?.mode !== 3 || !written.has(pass.inputs?.inputTex) ||
                    Object.keys(pass.inputs).length !== 1) return false
                nativeTargets = new Set()
                if (preview) preview.nativePasses = new Set()
            } else if (/^(abstract|clouds|fractals|materials|nano|retro|scenery|tiles|vj|wacky)$/.test(pass.effectNamespace)) {
                generator = true
            } else if (pass !== last) {
                // Limit companion passes to the collection optics whose
                // coordinates are normalized or use the output render scale.
                if (pass.effectNamespace !== 'filter' ||
                    !/^(fxaa|grade|bloom|rotate|scale|wobble|chromaticAberration|lens)$/.test(pass.effectFunc)) return false
            }
            for (const input of ownItems(Object.values(pass.inputs || {}))) {
                if (input && input !== 'inputTex' && input !== 'none' && !written.has(input)) return false
            }
            if (pass === last) continue
            if (nativeTargets && preview) preview.nativePasses.add(pass)
            for (const output of ownItems(passOutputIds(pass))) {
                if (nativeTargets && written.has(output)) return false
                if (!graph.textures.has(output)) return false
                written.add(output)
                nativeTargets?.add(output)
            }
        }
        if (nativeTargets && preview) {
            preview.nativeTargets = nativeTargets
            preview.nativeSize = [this.width, this.height]
        }
        return generator
    }

    get previewSize() {
        return this._previewSize?.graph === this.graph ? this._previewSize : null
    }

    setPreviewScale(scale) {
        const previous = this.previewSize
        if (scale === 1 && !previous) return false
        const width = Math.max(1, Math.round(this.width * scale))
        const height = Math.max(1, Math.round(this.height * scale))
        if (width === previous?.width && height === previous.height) return false
        let next = null
        if (scale !== 1) {
            next = { graph: this.graph, width, height }
            if (!this._canScalePreview(next)) return false
        }
        this._previewSize = next
        try {
            this.recreateGraphTextures(this.collectDefaultUniforms())
        } catch (error) {
            this._previewSize = previous
            this.recreateGraphTextures(this.collectDefaultUniforms())
            throw error
        }
        return true
    }

    /**
     * Tell the pipeline whether the host's animation loop runs. It clears a
     * pending edit mark, so an edit made before never steps a later render.
     * @param {boolean} running
     */
    setLoopRunning(running) {
        this._loopRunning = running === true
        this.clock.clearEdit()
    }

    /**
     * Mark an edit. The next render runs one simulation step when the loop
     * is stopped and no step is due, so a paused edit shows its effect. The
     * next render clears the mark whether or not it uses it.
     * @param {object} [resetOwner] Simulation whose next step must reseed.
     */
    markEdit(resetOwner) {
        this.clock.markEdit()
        if (!resetOwner || !this.hasSimulation) return
        // A dropdown can swap the graph before the next tick. Follow the
        // owner's state key across that swap, never an unrelated effect.
        const key = resetOwner.stateId ?? resetOwner.nodeId
        if (!key || !resetOwner.effectKey) return
        this._pendingReseeds ??= new Map()
        this._pendingReseeds.set(key, resetOwner.effectKey)
    }

    /**
     * The loop time of the next simulation grid step, wrapped to [0, 1).
     * @param {number} [fromTime=this.lastTime]
     * @returns {number}
     */
    nextStepTime(fromTime = this.lastTime) {
        return this.clock.nextStepTime(fromTime)
    }

    /**
     * Clear all simulation state to zero, the contents of a new texture, and
     * make the next render a start: it anchors the clock at its own time and
     * runs one step, which sees the current uniforms.
     * @param {number} [time] - The loop time of the next render, kept as lastTime
     */
    resetSimulation(time) {
        this._privateFields = null
        const simulation = this._simulation
        if (simulation && this.backend?.clearTexture) {
            for (const key of ownItems(simulation.clearKeys)) {
                const surfaceName = key.startsWith('global:') ? key.slice('global:'.length) : null
                if (surfaceName) {
                    const surface = this.surfaces.get(surfaceName)
                    if (surface?.read) this.backend.clearTexture(surface.read)
                    if (surface?.write) this.backend.clearTexture(surface.write)
                } else if (this.backend.textures?.has?.(key)) {
                    this.backend.clearTexture(key)
                }
            }
        }
        this.clock.reset()
        if (typeof time === 'number') this._setTimeReference(time)
    }

    /**
     * Initialize the pipeline
     * @param {number} width - Width in pixels
     * @param {number} height - Height in pixels
     */
    async init(width, height) {
        await this.backend.init()
        await this.compilePrograms()
        this.resize(width, height)
    }

    /**
     * Build against the candidate graph while the accepted graph keeps drawing.
     * Only the owner of a hot swap needs to drain frames before registration.
     */
    async compilePrograms(graph = this.graph, takeover = null) {
        if (!graph?.passes) return
        const backend = this.backend
        this.applyMrtFormatBudget(graph)
        const specs = new Map()
        const passList = graph.passes
        const passCount = safeArrayLength(passList)
        for (let p = 0; p < passCount; p++) {
            if (!Object.hasOwn(passList, p)) continue
            const pass = passList[p]
            let spec = specs.get(pass.program)
            if (!spec) {
                const source = this.resolveProgramSpec(pass, graph)
                if (!source) {
                    throw { code: 'ERR_PROGRAM_SPEC_MISSING', program: pass.program, pass: pass.id }
                }
                spec = { ...source, targets: [] }
                specs.set(pass.program, spec)
            }
            const formats = []
            if (isPlainRecord(pass.outputs)) {
                const outKeys = Object.keys(pass.outputs)
                for (let k = 0; k < outKeys.length; k++) {
                    const id = pass.outputs[outKeys[k]]
                    appendOwnArrayItem(formats, graph.textures?.get?.(id)?.format || (id === 'screen' ? backend.canvasFormat : null) || 'rgba16f')
                }
            }
            appendOwnArrayItem(spec.targets, {
                formats: formats.length ? formats : ['rgba16f'],
                entryPoint: pass.entryPoint,
                topology: pass.drawMode === 'points' ? 'point-list' : 'triangle-list',
                depth: pass.drawMode === 'triangles',
                cullMode: pass.cullMode,
                blend: pass.blend
            })
        }

        const staged = await this.preparePrograms(specs)
        if (!staged) return
        try {
            if (takeover) await takeover(staged.install)
            else staged.install(true)
        } finally {
            staged.discard()
        }
    }

    /** Build graph or scene programs together. Keep the running programs until takeover. */
    async preparePrograms(specs) {
        const backend = this.backend
        const jobs = []
        for (const pair of ownItems(specs)) {
            if (!Object.hasOwn(pair, 0) || !Object.hasOwn(pair, 1)) throw new TypeError('Incomplete program specification')
            appendOwnArrayItem(jobs, { id: pair[0], spec: pair[1] })
        }
        const currentPrograms = () => {
            const current = new Set()
            for (const { id } of ownItems(jobs)) current.add(backend.programs.get(id))
            return current
        }
        const accepted = currentPrograms()
        const batch = backend.beginBuild?.(jobs.length)
        const builds = mapOwn(jobs, async ({ id, spec }) => backend.buildProgram(id, spec, batch))
        const results = await Promise.allSettled(ownItems(builds))
        let installed = false
        const discard = (recycle = false) => {
            if (installed) return
            installed = true
            for (const result of ownItems(results)) {
                if (result.status === 'fulfilled' && result.value && !accepted.has(result.value)) {
                    if (recycle && backend.recycleProgram && !this._disposed) backend.recycleProgram(result.value)
                    else if (backend.discardBuild && !this._disposed) backend.discardBuild(result.value)
                    else backend.releaseProgram?.(result.value)
                }
            }
        }
        try {
            // allSettled preserves graph order, including when several programs fail.
            for (const result of ownItems(results)) {
                if (result.status === 'rejected') throw result.reason
            }
            if (backend.checkBuildDevice) await backend.checkBuildDevice()
            if (this._disposed) return discard()
            const install = (retire = false) => {
                backend.assertDeviceAlive?.()
                // A live edit can install another version while this build runs.
                const replaced = retire ? currentPrograms() : null
                for (let i = 0; i < jobs.length; i++) {
                    const { id, spec } = jobs[i]
                    const program = results[i].value
                    backend.prepareProgram?.(program, spec)
                    backend.programs.set(id, program)
                }
                installed = true
                if (!replaced) return
                for (const program of backend.programs.values()) replaced.delete(program)
                for (const program of replaced) {
                    if (!program) continue
                    if (backend.recycleProgram) backend.recycleProgram(program)
                    else backend.releaseProgram?.(program)
                }
            }
            return { install, discard }
        } catch (error) {
            discard()
            throw error
        }
    }

    /**
     * Give the backend back the programs in `accepted`, and release every
     * graph program compiled since.
     * @param {Map} accepted - graphPrograms() of the backend before a compile began
     */
    restorePrograms(accepted) {
        const programs = this.backend.programs
        for (const { 0: id, 1: program } of graphPrograms(programs)) {
            if (accepted.get(id) === program) continue
            programs.delete(id)
            this.backend.releaseProgram?.(program)
        }
        for (const { 0: id, 1: program } of accepted) programs.set(id, program)
    }

    /**
     * Resolve the program specification for a pass
     * @param {object} pass - A pass of `graph`
     * @param {object} [graph] - The graph that holds the pass; the current graph by default
     */
    resolveProgramSpec(pass, graph = this.graph) {
        if (!pass) return null
        const programs = graph?.programs

        if (programs instanceof Map && programs.has(pass.program)) {
            return programs.get(pass.program)
        }

        if (programs && typeof programs === 'object' && Object.hasOwn(programs, pass.program) && programs[pass.program]) {
            return programs[pass.program]
        }

        return null
    }

    /**
     * Backend texture ids the current graph layout owns: graph texture ids
     * and the surface textures of every entry in this.surfaces. Pooling
     * members alias ids that are themselves graph texture ids, so alias
     * targets need no separate collection.
     * @returns {Set<string>} Texture ids owned by the current graph
     */
    collectGraphTextureIds() {
        const renames = this._renameStateTextureIds
        const ids = new Set()
        if (renames) SET_FOR_EACH.call(renames, texId => SET_ADD.call(ids, texId))
        const textures = ownProp(this.graph, 'textures')
        if (textures instanceof Map) {
            MAP_FOR_EACH.call(textures, (_spec, texId) => SET_ADD.call(ids, texId))
        }
        // A surface accessor can add another surface while the graph is being replaced.
        const surfaces = snapshotMap(this.surfaces, surface => surface)
        for (let i = 0; i < surfaces.length; i++) {
            const surface = surfaces[i]
            const surfaceIds = [ownProp(surface, 'read'), ownProp(surface, 'write'),
                ownProp(ownProp(surface, 'sceneHistory'), 'spare'), ownProp(surface, 'positions'),
                ownProp(surface, 'normals'), ownProp(surface, 'uvs')]
            for (let j = 0; j < surfaceIds.length; j++) {
                if (typeof surfaceIds[j] === 'string') SET_ADD.call(ids, surfaceIds[j])
            }
        }
        return ids
    }

    /**
     * Reclaim GPU resources the previous graph owned and the current one does
     * not. Called by swapGraph() after every allocation step of a successful
     * swap, so a refused swap never destroys anything.
     *
     * Only ids in `previousTextureIds` are candidates, and a texture whose
     * backend record is shared with a live id (pooled-alias leftovers from the
     * previous plan) drops its map entry instead of the shared storage.
     * Runtime-managed textures — the MIDI grid, media uploads, scene render
     * targets — are absent from both sets and are never touched.
     * @param {Set<string>} previousTextureIds - collectGraphTextureIds() of the swapped-out graph
     */
    pruneReplacedResources(previousTextureIds) {
        const backend = this.backend
        if (!backend) return
        // An ordered draw can temporarily publish its spare between writes.
        // Restore the committed pair before deciding which textures survived.
        if (this._sceneSplit?.history && this._sceneSplit.graph !== this.graph) this.cancelSceneSplit()
        const existingSurfaces = snapshotMap(this.surfaces, surface => surface)
        for (let i = 0; i < existingSurfaces.length; i++) {
            const surface = existingSurfaces[i]
            if (surface.sceneHistory && surface.sceneHistory.graph !== this.graph) delete surface.sceneHistory
        }

        // 2.x exposes moveState() after recompilation. Keep only state from
        // the immediately preceding program that can be renamed into a current
        // element. The next swap includes these ids in its ownership snapshot
        // and reclaims them when they leave that one-program window.
        const renameKeys = new Set()
        const currentKeys = []
        for (const element of ownItems(Object.values(this.graph?.elementKeys || {}))) {
            for (const key of ownItems(Object.values(element.state))) appendOwnArrayItem(currentKeys, key)
        }
        for (const step of ownItems(Object.values(this.previousStepStateKeys || {}))) {
            for (const key of ownItems(Object.values(step.state))) {
                if (someOwn(currentKeys, target => this.isRenameOf(key, target))) SET_ADD.call(renameKeys, key)
            }
        }
        this._renameStateTextureIds = new Set()
        const renameKeyList = snapshotSet(renameKeys)
        for (let i = 0; i < renameKeyList.length; i++) {
            const key = renameKeyList[i]
            if (backend.textures instanceof Map ? MAP_HAS.call(backend.textures, key) : backend.textures?.has(key)) {
                SET_ADD.call(this._renameStateTextureIds, key)
            }
        }

        // Dynamic surfaces the swapped-out graph declared. The base surfaces
        // (o0-o7, geo0-7, vol0-7) are declared by every graph and mesh
        // surfaces are pipeline fixtures, so only per-graph globals go stale.
        // Their textures die through the id diff below.
        if (this._activeSurfaceNames instanceof Set) {
            const names = snapshotMap(this.surfaces, (_, name) => name)
            for (let i = 0; i < names.length; i++) {
                const name = names[i]
                if (this._activeSurfaceNames.has(name) || renameKeys.has(`global_${name}`) || /^mesh[0-7]$/.test(name)) continue
                this.surfaces.delete(name)
            }
        }
        if (this._pointResources && this._pointResources.size > 0) {
            const resources = snapshotMap(this._pointResources, resource => resource)
            for (let i = 0; i < resources.length; i++) {
                const resource = resources[i]
                if (!resource.getAttributeTextureId('xyz')) {
                    resource.dispose()
                }
            }
        }

        if (!(previousTextureIds instanceof Set) || previousTextureIds.size === 0) return
        const textures = backend.textures
        if (!(textures instanceof Map)) return
        const active = this.collectGraphTextureIds()
        const activeRecords = new Set()
        const activeIds = snapshotSet(active)
        for (let i = 0; i < activeIds.length; i++) {
            const record = MAP_GET.call(textures, activeIds[i])
            if (record) SET_ADD.call(activeRecords, record)
        }
        const destroyedRecords = new Set()
        const prevIds = snapshotSet(previousTextureIds)
        for (let i = 0; i < prevIds.length; i++) {
            const texId = prevIds[i]
            if (SET_HAS.call(active, texId) || !MAP_HAS.call(textures, texId)) continue
            const record = MAP_GET.call(textures, texId)
            if (SET_HAS.call(activeRecords, record) || SET_HAS.call(destroyedRecords, record)) {
                // A live or already-destroyed shared record: drop only this
                // id's alias entry.
                textures.delete(texId)
                continue
            }
            destroyedRecords.add(record)
            backend.destroyTexture(texId)
        }
    }

    /**
     * Release compiled programs no pass of `graph` renders with. Scene
     * runtime programs (the scene_ G-buffer, lighting and post ids
     * SceneRenderer compiles outside the pass list) are fixed runtime
     * globals and survive graph swaps on a shared backend.
     * @param {object} graph - The graph that just became current
     */
    pruneUnreferencedPrograms(graph) {
        const backend = this.backend
        const programs = backend?.programs
        if (!(programs instanceof Map)) return
        const referenced = new Set()
        for (const pass of ownItems(graph?.passes ?? [])) {
            if (typeof pass?.program === 'string') referenced.add(pass.program)
        }
        for (const { 0: id, 1: program } of graphPrograms(programs)) {
            if (referenced.has(id)) continue
            programs.delete(id)
            if (typeof backend.recycleProgram === 'function') {
                backend.recycleProgram(program)
            } else {
                backend.releaseProgram?.(program)
            }
        }
    }

    /**
     * Resize the pipeline
     * @param {number} width - Width in pixels
     * @param {number} height - Height in pixels
     */
    resize(width, height) {
        this._previewSize = null
        this.width = width
        this.height = height
        this._sinkDescriptor.width = width
        this._sinkDescriptor.height = height
        this.sinkManager.configure(this._sinkDescriptor)

        const before = this.simulationTextureRecords()

        // Create/recreate global surfaces
        this.createSurfaces()
        this.refreshMipTargets()

        // Recreate textures with screen-relative dimensions
        // Collect default uniforms from passes for parameter-based texture sizing
        const defaultUniforms = this.collectDefaultUniforms()
        this.recreateTextures(defaultUniforms)
        // onInit runs before a node's first asyncInit, as on a recompile.
        this.initLifecycleEffects()
        this.initAsyncEffects()

        // A simulation texture recreated without its contents makes the next
        // render a start, so its state is seeded at once.
        if (this.simulationTexturesRecreated(before)) this.clock.reset()
    }

    /**
     * The backend texture records of the current simulation textures, by id.
     * @returns {Map<string, object>}
     */
    simulationTextureRecords() {
        const records = new Map()
        for (const key of ownItems(this._simulation?.clearKeys || [])) {
            const ids = key.startsWith('global:')
                ? [`global_${key.slice('global:'.length)}_read`, `global_${key.slice('global:'.length)}_write`]
                : [key]
            for (const id of ownItems(ids)) {
                const record = this.backend?.textures?.get?.(id)
                if (record) records.set(id, record)
            }
        }
        return records
    }

    /**
     * Whether a simulation texture recorded before a resize was recreated
     * without keeping its contents. A persistent texture keeps them.
     * @param {Map<string, object>} before - simulationTextureRecords() before
     * @returns {boolean}
     */
    simulationTexturesRecreated(before) {
        for (const { 0: id, 1: record } of before) {
            if (this.backend?.textures?.get?.(id) === record) continue
            const surfaceName = this.parseGlobalName(id.replace(/_(read|write)$/, ''))
            const spec = this.graph?.textures?.get?.(surfaceName ? `global_${surfaceName}` : id)
            if (spec?.persistent === true) continue
            return true
        }
        return false
    }

    _getEffect(key, graph = this.graph) {
        if (graph?.effectRegistry instanceof Map) {
            return graph.effectRegistry.get(key)
        }
        return getEffect(key)
    }

    /**
     * Run the onInit of every effect of `graph` that this pipeline has not
     * initialized yet, and change nothing else. A recompile calls it before it
     * replaces the running graph, so that an onInit that throws refuses the
     * candidate while the accepted graph, its nodes and their lifetimes stay
     * as they were. An effect whose onInit ran is not initialized again.
     * @param {object} graph - The candidate graph
     */
    _isScopedInstance(effectDef, graph = this.graph) {
        return Boolean(effectDef && graph?.scopedInstances instanceof Set && graph.scopedInstances.has(effectDef))
    }

    runPendingLifecycleInits(graph) {
        const seen = new Set()
        for (const pass of ownItems(graph?.passes ?? [])) {
            if (!pass.effectKey) continue
            const effectDef = this._getEffect(pass.effectKey, graph)
            if (!effectDef || seen.has(effectDef)) continue
            seen.add(effectDef)
            if (this._initLifecycleDone.has(effectDef)) continue
            if (!hasLifecycleHook(effectDef, 'onInit')) continue
            effectDef.onInit()
            this._initLifecycleDone.add(effectDef)
            if (this._isScopedInstance(effectDef, graph)) {
                this._scopedInstances.add(effectDef)
            }
        }
    }

    /**
     * Production lifecycle hooks.
     * Called after texture allocation, on resize, and on hot recompile (the
     * same sites as initAsyncEffects()). Rebuilds the managed-effect map from
     * the current graph and calls onInit() once per effect instance per
     * pipeline lifetime — effects are registry singletons shared by nodes,
     * and recompiles must not re-run onInit.
     */
    initLifecycleEffects() {
        if (!this.graph || !this.graph.passes) return

        this._lifecycleEffects.clear()
        const seen = new Set()
        const acceptedScoped = new Set()
        for (const pass of ownItems(this.graph.passes)) {
            if (!pass.effectKey || seen.has(pass.effectKey)) continue
            seen.add(pass.effectKey)

            const effectDef = this._getEffect(pass.effectKey)
            if (!effectDef) continue
            if (this._isScopedInstance(effectDef, this.graph)) {
                acceptedScoped.add(effectDef)
                this._scopedInstances.add(effectDef)
            }
            if (!hasLifecycleHook(effectDef, 'onInit')
                && !hasLifecycleHook(effectDef, 'onUpdate')
                && !hasLifecycleHook(effectDef, 'onDestroy')) continue

            this._lifecycleEffects.set(pass.effectKey, effectDef)

            if (hasLifecycleHook(effectDef, 'onInit') && !this._initLifecycleDone.has(effectDef)) {
                effectDef.onInit()
                this._initLifecycleDone.add(effectDef)
            }
        }

        // Scoped instances from the previous accepted graph that the new
        // accepted graph leaves out receive onDestroy once and leave the set.
        // Instances initialized on a refused candidate stay in _scopedInstances
        // until pipeline dispose (or a later accepted graph adopts them).
        for (const prevInst of this._acceptedScopedInstances) {
            if (acceptedScoped.has(prevInst)) continue
            this._scopedInstances.delete(prevInst)
            this._initLifecycleDone.delete(prevInst)
            if (!hasLifecycleHook(prevInst, 'onDestroy')) continue
            try {
                prevInst.onDestroy()
            } catch (error) {
                console.warn('Scoped effect onDestroy failed during swap', error)
            }
        }
        this._acceptedScopedInstances = acceptedScoped
    }

    /**
     * Invoke the onUpdate hook of every managed effect once per frame and
     * collect the uniforms each hook returns. Context mirrors the test
     * harness: { time, delta, uniforms } with the pipeline's global uniforms.
     */
    _invokeUpdateHooks(time, deltaTime) {
        this._hasRuntimeUniforms = false
        if (this._runtimeUniforms.size > 0) this._runtimeUniforms.clear()

        for (const { 0: effectKey, 1: effectDef } of this._lifecycleEffects) {
            if (!hasLifecycleHook(effectDef, 'onUpdate')) continue
            this._updateContext.time = time
            this._updateContext.delta = deltaTime
            this._updateContext.uniforms = this.globalUniforms
            const runtimeUniforms = effectDef.onUpdate(this._updateContext)
            if (runtimeUniforms && typeof runtimeUniforms === 'object') {
                this._runtimeUniforms.set(effectKey, runtimeUniforms)
                this._hasRuntimeUniforms = true
            }
        }
    }

    /**
     * Overlay onUpdate-returned uniforms onto a pass's resolved uniforms.
     * Fallback semantics: a hook's uniform binds only when the pass does not
     * already resolve that key, so DSL/step-provided values — including
     * shipped effects' authored defaults (synth/media's imageSize) — keep
     * priority and existing behavior is preserved. Rare path: only taken
     * when an effect's onUpdate hook returned uniforms.
     */
    _withRuntimeUniforms(pass, runtimeUniforms) {
        const merged = Object.assign(Object.create(null), pass.uniforms)
        if (runtimeUniforms && typeof runtimeUniforms === 'object') {
            for (const key of ownItems(Object.keys(runtimeUniforms))) {
                if (!Object.hasOwn(merged, key) || merged[key] === undefined) {
                    merged[key] = runtimeUniforms[key]
                }
            }
        }
        return Object.assign({}, pass, { uniforms: merged })
    }

    /**
     * A program-camera renderer's pass as its shaders take it: the landscape
     * and the two particle renderers. Their rotation parameter is in degrees
     * and their shaders read radians, converted here in double precision,
     * once per submission. The conversion goes into a copy: the pass, its
     * resolved values and the values passed downstream stay in degrees.
     * @param {object} pass - The renderer's pass, its uniforms resolved
     * @returns {object} The pass, or a copy whose rotation is in radians
     */
    _withRotationRadians(pass) {
        const uniforms = ownProp(pass, 'uniforms')
        const degrees = ownProp(uniforms, 'rotation')
        let rotation
        if (typeof degrees === 'number') rotation = degrees * Math.PI / 180
        else if (Array.isArray(degrees)) {
            const len = safeArrayLength(degrees)
            if (len < 0) return pass
            rotation = []
            for (let i = 0; i < len; i++) {
                const d = Object.hasOwn(degrees, i) ? degrees[i] : undefined
                appendOwnArrayItem(rotation, d * Math.PI / 180)
            }
        } else {
            const len = numericTypedArrayLength(degrees)
            if (len < 0) return pass
            rotation = []
            for (let i = 0; i < len; i++) {
                appendOwnArrayItem(rotation, TYPED_ARRAY_AT.call(degrees, i) * Math.PI / 180)
            }
        }
        return Object.assign({}, pass, { uniforms: Object.assign(Object.create(null), uniforms, { rotation }) })
    }

    /**
     * Initialize effects that have asyncInit handlers.
     * Called after texture allocation and on seed change.
     */
    initAsyncEffects() {
        if (!this.graph || !this.graph.passes) return

        // Full reset before re-rendering: cancel in-flight traces (including
        // nodes no longer present in the current graph), drop pending
        // debounced regens, and clear the param cache. Without the cache
        // clear, a post-recompile checkAsyncRegen with the step's real values
        // would compare against values recorded for a PREVIOUS graph's
        // overlay and suppress the corrective re-trace, leaving the overlay
        // rendered with effect defaults while the UI reports the real value.
        for (const cancel of this._asyncRenders.values()) cancel()
        this._asyncRenders.clear()
        this._pendingAsyncUploads.clear()
        if (this._asyncDebounceTimers) {
            for (const timer of this._asyncDebounceTimers.values()) clearTimeout(timer)
            this._asyncDebounceTimers.clear()
        }
        this._asyncParamCache?.clear()
        // A recompile gives a new graph, whose nodes are new: every node's
        // lifetime ends. A resize keeps the graph, and its nodes go on.
        if (!this._asyncLifetimes) this._asyncLifetimes = new Map()
        if (this._asyncLifetimeGraph !== this.graph) {
            for (const lifetime of this._asyncLifetimes.values()) lifetime.abort()
            this._asyncLifetimes.clear()
            this._asyncLifetimeGraph = this.graph
        }

        // Find unique effects with asyncInit by scanning passes
        const seen = new Set()
        for (const pass of ownItems(this.graph.passes)) {
            if (!pass.effectKey || !pass.nodeId || seen.has(pass.nodeId)) continue
            seen.add(pass.nodeId)

            const effectDef = this._getEffect(pass.effectKey)
            if (!effectDef) continue

            // Check if effect has a real asyncInit (not the base class no-op)
            if (!effectDef._configAsyncInit && effectDef.asyncInit === Effect.prototype.asyncInit) continue

            this._startAsyncInit(pass.nodeId, effectDef, { params: this._compiledAsyncParams(pass, effectDef) })
        }
    }

    /**
     * Compiled per-node params for one asyncInit node. pass.uniforms holds
     * the node's DSL arguments and globals defaults at compile time, keyed
     * by uniform name; map them to param names over the host's
     * globalUniforms, with the effect's globals defaults as the last
     * fallback. Node-compiled values win over globals: setUniform() keeps
     * both in sync for uniforms the host sets, and a node's own DSL
     * arguments must not be clobbered by an unrelated global.
     * @param {object} pass - Graph pass with compiled uniforms
     * @param {object} effectDef - Effect definition with globals specs
     * @returns {object} Params for asyncInit(context.params)
     */
    _compiledAsyncParams(pass, effectDef) {
        const params = Object.assign(Object.create(null), this.globalUniforms)
        for (const { 0: paramName, 1: spec } of ownItems(Object.entries(effectDef.globals || {}))) {
            const uniform = spec.uniform || paramName
            const passVal = pass.uniforms && Object.hasOwn(pass.uniforms, uniform) ? pass.uniforms[uniform] : undefined
            const value = passVal ?? spec.default
            if (value !== undefined) params[paramName] = value
        }
        return params
    }

    /**
     * Check if an async effect needs regen based on step-specific param changes.
     * Called by ProgramState._applyToPipeline with the step's own values.
     * Only regens the specific node — never touches other effects.
     */
    checkAsyncRegen(nodeId, effectKey, stepValues) {
        if (!stepValues || typeof stepValues !== 'object') return
        const effectDef = this._getEffect(effectKey)
        if (!effectDef) return
        if (!effectDef._configAsyncInit && effectDef.asyncInit === Effect.prototype.asyncInit) return

        if (!this._asyncParamCache) this._asyncParamCache = new Map()
        const cache = this._asyncParamCache.get(nodeId) || Object.create(null)
        let changed = false

        // An effect whose capabilities declare their dependencies regenerates
        // when one of those changes value, whatever its type. An automation
        // (oscillator, MIDI, audio) is not a value: the overlay is drawn at
        // the parameter's default, and a change of automation is not compared.
        const use = capabilityUseOf(effectDef)
        if (use) {
            for (const paramName of ownItems(use.dependencies)) {
                const value = Object.hasOwn(stepValues, paramName) ? stepValues[paramName] : undefined
                if (value === undefined || value === null || isBoundValue(value)) continue
                const key = dependencyValueKey(value)
                if (!Object.hasOwn(cache, paramName) || cache[paramName] !== key) {
                    changed = true
                    cache[paramName] = key
                }
            }
            this._asyncParamCache.set(nodeId, cache)
            if (changed) this._startAsyncInit(nodeId, effectDef, { debounce: true, params: stepValues })
            return
        }

        // Check if any non-alpha param actually changed
        for (const { 0: paramName, 1: value } of ownItems(Object.entries(stepValues))) {
            if (paramName === 'alpha' || paramName.startsWith('_')) continue
            if (value === undefined || value === null) continue
            // Automation configs (oscillator/midi/audio) and vector values are
            // object-shaped; identity comparison would flag "changed" on every
            // application and re-trace constantly. Async overlays consume only
            // scalar params, so objects are ignored here.
            if (typeof value === 'object') continue
            if (!effectDef.globals || !Object.hasOwn(effectDef.globals, paramName) || !effectDef.globals[paramName]) continue
            if (!Object.hasOwn(cache, paramName) || cache[paramName] !== value) {
                changed = true
                cache[paramName] = value
            }
        }

        this._asyncParamCache.set(nodeId, cache)
        if (changed) {
            this._startAsyncInit(nodeId, effectDef, { debounce: true, params: stepValues })
        }
    }

    /**
     * Run checkAsyncRegen for every asyncInit node whose effect reads this
     * uniform, with the node's current param values.
     * @param {string} uniformName - The uniform setUniform just changed
     * @private
     */
    _regenAsyncForUniform(uniformName) {
        const seen = new Set()
        for (const pass of ownItems(this.graph.passes)) {
            if (!pass.nodeId || !pass.effectKey || seen.has(pass.nodeId)) continue
            const effectDef = this._getEffect(pass.effectKey)
            if (!effectDef?.globals) continue
            if (!effectDef._configAsyncInit && effectDef.asyncInit === Effect.prototype.asyncInit) continue
            const dependencies = capabilityUseOf(effectDef)?.dependencies
            const params = Object.create(null)
            let reads = false
            for (const { 0: paramName, 1: spec } of ownItems(Object.entries(effectDef.globals))) {
                const uniform = spec.uniform || paramName
                if (uniform === uniformName && (!dependencies || arrayIncludes(dependencies, paramName))) reads = true
                const passVal = pass.uniforms && Object.hasOwn(pass.uniforms, uniform) ? pass.uniforms[uniform] : undefined
                const globalVal = this.globalUniforms && Object.hasOwn(this.globalUniforms, uniform) ? this.globalUniforms[uniform] : undefined
                const value = passVal ?? globalVal
                if (value !== undefined) params[paramName] = value
            }
            if (!reads) continue
            seen.add(pass.nodeId)
            this.checkAsyncRegen(pass.nodeId, pass.effectKey, params)
        }
    }

    _clearPendingAsyncUploads(nodeId, generation = null) {
        if (!this._pendingAsyncUploads?.size) return
        for (const { 0: texId, 1: pending } of this._pendingAsyncUploads.entries()) {
            if (pending.nodeId !== nodeId) continue
            if (generation !== null && pending.generation !== generation) continue
            this._pendingAsyncUploads.delete(texId)
        }
    }

    _flushPendingAsyncUploads(nodeId = null, generation = null) {
        if (!this._pendingAsyncUploads?.size || this._disposed || !this.backend) return
        const uploads = snapshotMap(this._pendingAsyncUploads, (pending, texId) => ({ texId, pending }))
        for (let i = 0; i < uploads.length; i++) {
            const { texId, pending } = uploads[i]
            if (nodeId !== null && pending.nodeId !== nodeId) continue
            if (generation !== null && pending.generation !== generation) continue
            this._pendingAsyncUploads.delete(texId)
            const canvas = pending.canvas
            const orientation = pending.orientation ?? 'flipY'
            // An overlay canvas is the effect's own 2D canvas: its
            // context tells WebGPU to upload a willReadFrequently overlay
            // with the bytes WebGL2 uploads. Other sources (an
            // ImageBitmap) have no context to pass.
            this.backend.updateTextureFromSource(texId, canvas, { flipY: orientation !== 'none', context2d: canvas.getContext?.('2d') })
        }
    }

    _startAsyncInit(nodeId, effectDef, { debounce = false, params = null } = {}) {
        // A disposed pipeline starts nothing: no regeneration, and no lifetime.
        if (this._disposed) return
        if (debounce) {
            // Debounce: wait for slider to settle before regenerating
            if (!this._asyncDebounceTimers) this._asyncDebounceTimers = new Map()
            const prevTimer = this._asyncDebounceTimers.get(nodeId)
            if (prevTimer) clearTimeout(prevTimer)
            this._asyncDebounceTimers.set(nodeId, setTimeout(() => {
                this._asyncDebounceTimers.delete(nodeId)
                this._startAsyncInit(nodeId, effectDef, { debounce: false, params })
            }, 300))
            return
        }

        // Cancel previous render for this node
        const prevCancel = this._asyncRenders.get(nodeId)
        if (prevCancel) prevCancel()

        // The regeneration's cancellation, which the next regeneration of the
        // node cancels, apart from the node's lifetime, which ends when a
        // recompile replaces the graph or the pipeline is disposed.
        let cancelled = false
        const generation = {}
        const regeneration = new AbortController()
        this._asyncRenders.set(nodeId, () => {
            cancelled = true
            this._clearPendingAsyncUploads(nodeId, generation)
            regeneration.abort()
        })
        if (!this._asyncLifetimes) this._asyncLifetimes = new Map()
        let lifetime = this._asyncLifetimes.get(nodeId)
        if (!lifetime) {
            lifetime = new AbortController()
            this._asyncLifetimes.set(nodeId, lifetime)
        }

        // An automated param (oscillator, MIDI, audio) is a config object, not
        // a number; an overlay drawn once cannot follow it, so it is drawn at
        // the param's default rather than from NaN.
        const drawParams = params
            ? Object.assign(Object.create(null), params)
            : Object.assign(Object.create(null), this.globalUniforms)
        for (const { 0: paramName, 1: spec } of ownItems(Object.entries(effectDef.globals || {}))) {
            if (Object.hasOwn(drawParams, paramName) && isBoundValue(drawParams[paramName])) {
                drawParams[paramName] = spec.default
            }
        }

        // Remember the scalar values this overlay is drawn from: a later
        // checkAsyncRegen with the same values leaves it alone, and one with
        // other values (a step value, a stale host value) redraws it.
        if (!this._asyncParamCache) this._asyncParamCache = new Map()
        const drawn = Object.create(null)
        const use = capabilityUseOf(effectDef)
        if (use) {
            // Declared dependencies are compared by value, whatever their type.
            for (const paramName of ownItems(use.dependencies)) {
                const spec = effectDef.globals && Object.hasOwn(effectDef.globals, paramName) ? effectDef.globals[paramName] : undefined
                const directVal = Object.hasOwn(drawParams, paramName) ? drawParams[paramName] : undefined
                const aliasVal = spec?.uniform && Object.hasOwn(drawParams, spec.uniform) ? drawParams[spec.uniform] : undefined
                const value = directVal ?? aliasVal
                if (value !== undefined && value !== null && !isBoundValue(value)) drawn[paramName] = dependencyValueKey(value)
            }
        } else {
            for (const { 0: paramName, 1: spec } of ownItems(Object.entries(effectDef.globals || {}))) {
                const directVal = Object.hasOwn(drawParams, paramName) ? drawParams[paramName] : undefined
                const aliasVal = spec?.uniform && Object.hasOwn(drawParams, spec.uniform) ? drawParams[spec.uniform] : undefined
                const value = directVal ?? aliasVal
                if (value !== undefined && value !== null && typeof value !== 'object') drawn[paramName] = value
            }
        }
        this._asyncParamCache.set(nodeId, drawn)

        const context = {
            // orientation: 'flipY' (the default) turns the canvas over, so that
            // its top row is the texture's last row; 'none' uploads it as it is.
            updateTexture: (texName, canvas, options) => {
                const opts = options && typeof options === 'object' ? options : {}
                const orientation = Object.hasOwn(opts, 'orientation') && opts.orientation !== undefined ? opts.orientation : 'flipY'
                if (cancelled || !canvas) return
                // Coalesce progressive uploads by stable element state id until
                // a rendered frame or this async generation completes.
                const texId = `${this.stateIdOf(nodeId)}_${texName}`
                this._pendingAsyncUploads.set(texId, { nodeId, canvas, generation, orientation })
            },
            width: this.width,
            height: this.height,
            // The output the overlay is a part of: the full image during
            // tiled output, the canvas otherwise. A provider that draws from
            // full-image coordinates uses this instead of the tile canvas
            // size, so each tile samples the same overlay as one pass.
            fullResolution: this._fullResolution
                ? [coordinate(this._fullResolution, 0, this.width), coordinate(this._fullResolution, 1, this.height)]
                : [this.width, this.height],
            tileOffset: this._tileOffset
                ? [coordinate(this._tileOffset, 0, 0), coordinate(this._tileOffset, 1, 0)]
                : [0, 0],
            params: drawParams,
            isCancelled: () => cancelled,
            signal: regeneration.signal,
            lifetimeSignal: lifetime.signal
        }

        const run = Promise.resolve(effectDef.asyncInit(context))
            .then(() => {
                if (!cancelled) this._flushPendingAsyncUploads(nodeId, generation)
            })
            .catch(err => {
                console.error(`[Pipeline] asyncInit error for ${nodeId}:`, err)
            })
            .finally(() => {
                this._clearPendingAsyncUploads(nodeId, generation)
                if (this._asyncInitPromises.get(nodeId) === run) this._asyncInitPromises.delete(nodeId)
            })
        this._asyncInitPromises.set(nodeId, run)
    }

    /**
     * Resolve once every asyncInit started so far has settled, including a
     * debounced regeneration that is already scheduled. Async CPU effects
     * (fibers, scratches, strayHair, ...) draw their overlay over several
     * frames; a host or test that captures a frame awaits this instead of
     * counting frames. Errors are logged by the pipeline and do not reject.
     * @returns {Promise<void>}
     */
    async whenAsyncInitsSettled() {
        while (this._asyncInitPromises.size > 0 || (this._asyncDebounceTimers?.size ?? 0) > 0) {
            if (this._asyncInitPromises.size > 0) {
                await Promise.all(this._asyncInitPromises.values())
            } else {
                await new Promise(resolve => setTimeout(resolve, 50))
            }
        }
    }

    /**
     * Collect uniform values from all passes for resolving parameter-based
     * texture dimensions. Per-effect uniforms (zoom, stateSize, ...) are
     * authoritative on each pass; the chain-scoped variants written by the
     * expander (e.g. `zoom_chain_0`) carry the per-effect value into a
     * unique key so different chains don't clobber each other when the
     * passes are merged here.
     */
    collectDefaultUniforms() {
        const uniforms = Object.create(null)
        const passes = ownProp(this.graph, 'passes')
        const count = safeArrayLength(passes)
        if (count > 0) {
            for (let i = 0; i < count; i++) {
                if (!Object.hasOwn(passes, i)) continue
                const values = ownProp(passes[i], 'uniforms')
                if (isPlainRecord(values)) Object.assign(uniforms, values)
            }
        }
        return uniforms
    }

    /**
     * Describe the browser audio captures required by the compiled graph.
     * Hosts use this runtime view so inline and multiline DSL forms behave the
     * same as let-bound automation sources.
     *
     * @returns {{needsLegacy: boolean, needsLegacyRaw: boolean, selected: Array<{id: string|null, name: string, channel: number, needsRaw: boolean}>}}
     */
    getAudioInputRequirements() {
        let needsLegacy = false
        let needsLegacyRaw = false
        const selected = []
        const selectedKeys = new Set()
        const visited = new Set()

        const visit = (value) => {
            if (!value || typeof value !== 'object' || visited.has(value)) return
            visited.add(value)

            const ownType = Object.hasOwn(value, 'type') ? value.type : undefined
            const ownAst = Object.hasOwn(value, '_ast') && value._ast && typeof value._ast === 'object' ? value._ast : null
            const ownAstType = ownAst && Object.hasOwn(ownAst, 'type') ? ownAst.type : undefined
            if (ownType === 'Audio' || ownAstType === 'Audio') {
                const hasSelectorIntent = hasAudioSelectorIntent(value)
                const hasValidBand = value._invalid !== true &&
                    Number.isInteger(value.band) && value.band >= 0 && value.band <= 4
                if (!hasValidBand) return

                // Valid Audio descriptors can delegate their numeric bounds to
                // other sources, which may introduce additional capture needs.
                visit(value.min)
                visit(value.max)

                if (hasSelectorIntent && isValidAudioSelector(value)) {
                    const requirement = {
                        id: typeof value.id === 'string' && value.id.length > 0 ? value.id : null,
                        name: value.name ?? null,
                        channel: value.channel ?? 1,
                        needsRaw: value.band === 4
                    }
                    const key = JSON.stringify([requirement.id, requirement.name, requirement.channel])
                    if (SET_HAS.call(selectedKeys, key)) {
                        for (let s = 0; s < selected.length; s++) {
                            const candidate = selected[s]
                            if (candidate.id === requirement.id &&
                                candidate.name === requirement.name &&
                                candidate.channel === requirement.channel) {
                                if (requirement.needsRaw) candidate.needsRaw = true
                                break
                            }
                        }
                    } else {
                        SET_ADD.call(selectedKeys, key)
                        appendOwnArrayItem(selected, requirement)
                    }
                } else if (!hasSelectorIntent) {
                    needsLegacy = true
                    if (value.band === 4) needsLegacyRaw = true
                }
                return
            }

            if (Array.isArray(value)) {
                const len = safeArrayLength(value)
                for (let i = 0; i < len; i++) {
                    if (Object.hasOwn(value, i)) visit(value[i])
                }
                return
            }
            if (ArrayBuffer.isView(value)) return
            const keys = Object.keys(value)
            for (let i = 0; i < keys.length; i++) visit(value[keys[i]])
        }

        const passes = this.graph?.passes
        const passCount = safeArrayLength(passes)
        for (let i = 0; i < passCount; i++) {
            if (!Object.hasOwn(passes, i)) continue
            const pass = passes[i]
            if (!pass || typeof pass !== 'object') continue
            const effectDef = pass.effectKey ? this._getEffect(pass.effectKey) : null
            if (arrayIncludes(effectDef?.tags, 'audio')) needsLegacy = true
            visit(pass.uniforms)
        }
        visit(this.graph?.camera)
        visit(this.graph?.sceneIR)
        return { needsLegacy, needsLegacyRaw, selected }
    }

    /**
     * Create global output surfaces (o0, o1, o2, o3, o4, o5, o6, o7)
     * Also scans the graph for any other required global surfaces (starting with global_)
     */
    /**
     * Check if a texture ID is a global surface reference and extract the name.
     * Supports "global_name" pattern.
     * Returns null if not a global, otherwise returns the surface name.
     */
    parseGlobalName(texId) {
        return parseGlobalName(texId)
    }

    /**
     * Check if a uniform name belongs to the volumeSize family
     * (unscoped, chain-scoped, or node-scoped).
     * @param {string} name - Uniform name
     * @returns {boolean}
     */
    isVolumeSizeUniform(name) {
        if (typeof name !== 'string') return false
        return name === 'volumeSize' ||
               name.startsWith('volumeSize_chain_') ||
               name.startsWith('volumeSize_node_') ||
               name.startsWith('volumeSize_id_')
    }

    /**
     * Clamp a volumeSize value so the volume atlas (volumeSize × volumeSize²)
     * fits the device's maximum texture size, snapping down power-of-two so
     * the clamped size matches the effects' own size choices. Mobile WebKit
     * caps WebGL2 MAX_TEXTURE_SIZE at 8192, where volumeSize 128 demands a
     * 128×16384 atlas: the allocation fails, the volume samples as zeros,
     * and 3D renders degrade to a flat gray "solid cube". No-op when the
     * backend reports no maxTextureSize (headless stubs) or the atlas fits.
     * @param {number} value - Requested volume size
     * @returns {number} A volume size whose atlas fits the device
     */
    clampVolumeSize(value) {
        const maxTextureSize = this.backend?.capabilities?.maxTextureSize
        if (!Number.isFinite(value) || value <= 0 || !maxTextureSize || value * value <= maxTextureSize) {
            return value
        }
        let clamped = 16
        while ((clamped * 2) * (clamped * 2) <= maxTextureSize && clamped * 2 < value) {
            clamped *= 2
        }
        if (!this._warnedVolumeClamps) this._warnedVolumeClamps = new Set()
        const warnKey = `${value}->${clamped}`
        if (!this._warnedVolumeClamps.has(warnKey)) {
            this._warnedVolumeClamps.add(warnKey)
            console.warn(`[Pipeline] Capping volumeSize from ${value} to ${clamped}: the ${value}x${value * value} volume atlas exceeds this device's max texture size (${maxTextureSize})`)
        }
        return clamped
    }

    /**
     * The scene volume() constraint on a volumeSize uniform scope, if any.
     *
     * A volume() node marches a fixed-size atlas, so the chain writing the
     * surface it reads is pinned to that size — compileGraph enforces it and
     * records the pinned scopes on the graph (`sceneVolumeAtlasScopes`). The
     * runtime UI paths patch pass uniforms in place and never recompile, so
     * this is where the same contract is kept for a slider drag.
     *
     * The lookup is exact: a chain writing an unmarched surface keeps its own
     * scope and stays free to resize.
     * @param {string} scopeName - 'volumeSize' or a scoped variant
     * @returns {{surface: string, size: number}|null} The constraint, or null
     */
    sceneVolumeAtlasConstraint(scopeName) {
        const scopes = this.graph?.sceneVolumeAtlasScopes
        if (!scopes || typeof scopes !== 'object' || !Object.hasOwn(scopes, scopeName)) return null
        return scopes[scopeName] || null
    }

    /**
     * Resolve a runtime volumeSize update against the scene volume() contract:
     * the requested value when the scope is free, the pinned size when it is
     * not. Refusing rather than accepting matches the compile-time behaviour —
     * a stretched atlas renders a plausible-looking wrong volume, so silently
     * letting the drag through is the one outcome that reports nothing.
     * @param {string} scopeName - 'volumeSize' or a scoped variant
     * @param {any} value - Requested value
     * @returns {any} The value to apply
     */
    applySceneVolumeAtlasConstraint(scopeName, value) {
        if (typeof value !== 'number') return value
        const constraint = this.sceneVolumeAtlasConstraint(scopeName)
        if (!constraint || value === constraint.size) return value

        if (!this._warnedVolumeConstraints) this._warnedVolumeConstraints = new Set()
        const warnKey = `${scopeName}:${value}`
        if (!this._warnedVolumeConstraints.has(warnKey)) {
            this._warnedVolumeConstraints.add(warnKey)
            console.warn(`[Pipeline] Refusing volumeSize x${value} on the chain writing ${constraint.surface}: the scene's volume(${constraint.surface}) marches a ${constraint.size}-cube atlas and would decode a x${value} chain at the wrong slice stride. Keeping volumeSize x${constraint.size}.`)
        }
        return constraint.size
    }

    /**
     * Forget which refusals have already been reported.
     *
     * The memo above is keyed by scope and requested value, and it is the
     * refusal's only signal — the drag is reverted in place and nothing is
     * returned to the caller. Carried across a graph swap it would mute every
     * later refusal of a value already refused once, so a hot recompile leaves
     * the guard working and silent. Called from swapGraph(), where the graph
     * the memo was built against is replaced.
     */
    resetSceneVolumeAtlasWarnings() {
        this._warnedVolumeConstraints = null
    }

    /**
     * Clamp every volumeSize-family uniform baked into the graph's passes
     * (expander output) to the device limit. Runs from createSurfaces() so
     * cold init, resize, and hot recompile all pass through it before any
     * atlas is sized. Automation configs are left alone.
     */
    clampGraphVolumeSizes() {
        if (!this.graph || !this.graph.passes) return
        for (const pass of ownItems(this.graph.passes)) {
            if (!pass.uniforms) continue
            for (const key of ownItems(Object.keys(pass.uniforms))) {
                if (!this.isVolumeSizeUniform(key)) continue
                const value = pass.uniforms[key]
                if (typeof value !== 'number') continue
                const clamped = this.clampVolumeSize(value)
                if (clamped !== value) {
                    pass.uniforms[key] = clamped
                    writeUniformAliases(pass, key, key, clamped, {
                        shouldSkip: current => this.isAutomationConfig(current)
                    })
                }
            }
        }
    }

    /**
     * Byte cost per sample of a color attachment format, for the MRT
     * attachment budget. Unlisted formats (including defaulted rgba16f
     * surfaces) cost 8. Delegates to the shared preflight implementation so
     * Pipeline.applyMrtFormatBudget() and preflightEffect() stay in lockstep.
     * @param {string|undefined} format - Texture format name
     * @returns {number} Bytes per sample
     */
    mrtFormatBytes(format) {
        return mrtFormatBytes(format, this.backend?.getName?.())
    }

    /**
     * Static preflight of this pipeline's effect graph against device
     * capabilities. Runs the same analysis as
     * preflightEffect() — per-backend authorability, predicted MRT
     * format demotions, and predicted maxTextureSize clamps — before any
     * program is compiled. Read-only; never mutates the graph.
     * @param {object} [capabilities] - Defaults to the active backend's
     *   capabilities (Pipeline.getCapabilities()).
     * @returns {{ backends: {webgl2: {authorable: boolean, reasons: string[]}, webgpu: {authorable: boolean, reasons: string[]}}, formatChanges: Array, clamps: Array }}
     */
    preflight(capabilities) {
        const caps = capabilities || this.getCapabilities()
        const shaders = {}
        for (const pass of ownItems(this.graph?.passes || [])) {
            if (!pass.program) continue
            const spec = this.resolveProgramSpec(pass)
            if (spec) shaders[pass.program] = spec
        }
        const definition = {
            passes: this.graph?.passes || [],
            textures: this.graph?.textures,
            shaders
        }
        // Without program specs, source availability is unknown — don't judge it.
        return preflightEffect(definition, caps, Object.keys(shaders).length ? shaders : undefined, this.backend?.getName?.())
    }

    /**
     * Demote trailing rgba32f attachments of over-budget MRT passes to
     * rgba16f so the framebuffer stays within the device's color-attachment
     * byte budget. Apple GPUs enforce Metal's 32-bytes-per-sample rule on
     * WebGL2 framebuffers (FRAMEBUFFER_UNSUPPORTED past it, measured on
     * iOS 26.5), where pointsEmit's xyz+vel+rgba MRT (16+16+4 = 36 bytes)
     * fails every frame. Demoting from the last attachment backward keeps
     * the highest-precision-need attachments (agent positions) intact.
     * No-op when the backend reports no maxColorBytesPerSample or every
     * group already fits.
     */
    applyMrtFormatBudget(graph = this.graph) {
        const budget = this.backend?.capabilities?.maxColorBytesPerSample
        if (!budget || !graph || !graph.passes || !graph.textures) return
        for (const pass of ownItems(graph.passes)) {
            if (!pass.outputs) continue
            const texIds = Object.values(pass.outputs)
            if (texIds.length <= 1) continue
            const entries = mapOwn(texIds, (texId) => ({ texId, spec: graph.textures.get(texId) }))
            const sampleBytes = () => mrtAttachmentBytes(mapOwn(entries, entry => entry.spec?.format), this.backend?.getName?.())
            let total = sampleBytes()
            if (total <= budget) continue
            for (let i = entries.length - 1; i >= 0 && total > budget; i--) {
                const spec = entries[i].spec
                if (!spec) continue
                if (spec.format === 'rgba32f' || spec.format === 'rgba32float') {
                    console.warn(`[Pipeline] Demoting MRT attachment ${entries[i].texId} from ${spec.format} to rgba16f: pass ${pass.id} needs ${total} bytes/sample, device allows ${budget}`)
                    spec.format = 'rgba16f'
                    total = sampleBytes()
                }
            }
        }
    }

    /**
     * Replace a texture. When the previous and new textures are 2D and the previous one was
     * marked `persistent` (opt-in via the texture spec), its contents are
     * resampled into the replacement through backend.copyTexture(), so the
     * texture survives resize and parameter-driven recreation at its new size.
     * @param {string} texId - Texture id to recreate
     * @param {object} spec - New texture spec { width, height, format, usage, ... }
     */
    recreateTexturePreserving(texId, spec) {
        const existingTex = this.backend.textures?.get?.(texId)
        const preserve = existingTex && !existingTex.is3D && existingTex.persistent && !spec.is3D
        let tmpId = `${texId}__preserve_tmp`
        while (this.backend.textures?.has?.(tmpId)) tmpId += '_'

        // WebGL2 and WebGPU can install the completed replacement together
        // with its attachments. Keep the live record until resampling succeeds.
        if (existingTex && typeof this.backend.moveTexture === 'function') {
            if (spec.is3D) this.backend.createTexture3D(tmpId, spec)
            else this.backend.createTexture(tmpId, spec)
            try {
                if (preserve) this.backend.copyTexture(texId, tmpId)
                if (!this.backend.moveTexture(tmpId, texId)) {
                    throw new Error(`Failed to replace texture ${texId}`)
                }
            } catch (err) {
                try { this.backend.destroyTexture(tmpId) } catch { /* preserve original error */ }
                throw err
            }
            return
        }
        if (spec.is3D) {
            this.backend.destroyTexture(texId)
            this.backend.createTexture3D(texId, spec)
            return
        }

        let preserveId = null
        if (preserve) {
            this.backend.createTexture(tmpId, {
                width: existingTex.width,
                height: existingTex.height,
                format: existingTex.format,
                // A mipmapped source is copied through the WebGPU resample
                // path even when this temporary has the same dimensions.
                usage: ['render', 'sample', 'copySrc', 'copyDst']
            })
            preserveId = tmpId
        }
        let failed = false
        try {
            if (preserveId) {
                this.backend.copyTexture(texId, preserveId)
            }
            this.backend.destroyTexture(texId)
            this.backend.createTexture(texId, spec)
            if (preserveId) {
                this.backend.copyTexture(preserveId, texId)
            }
        } catch (err) {
            failed = true
            throw err
        } finally {
            if (preserveId) {
                if (failed) {
                    try { this.backend.destroyTexture(preserveId) } catch { /* preserve original error */ }
                } else {
                    this.backend.destroyTexture(preserveId)
                }
            }
        }
    }

    /**
     * Recompute the list of texture ids whose mip chains must be regenerated
     * after each frame. Global surfaces map their single graph spec to both
     * halves of the double-buffered surface.
     */
    refreshMipTargets() {
        this._mipTargets.length = 0
        if (!this.graph || !this.graph.textures) return
        MAP_FOR_EACH.call(this.graph.textures, (spec, texId) => {
            if (!spec?.mipmaps) return
            if (typeof texId === 'string' && texId.startsWith('global_')) {
                const surfaceName = this.parseGlobalName(texId)
                if (surfaceName && MAP_HAS.call(this.surfaces, surfaceName)) {
                    const surface = MAP_GET.call(this.surfaces, surfaceName)
                    appendOwnArrayItem(this._mipTargets, surface.read)
                    appendOwnArrayItem(this._mipTargets, surface.write)
                }
            } else {
                appendOwnArrayItem(this._mipTargets, texId)
            }
        })
    }

    /**
     * Evaluate function-valued integer texture-sizing parameters once at
     * allocation so the texture dimensions and every pass uniform (including
     * downstream passes that inherit the size) share that single integer.
     * Runs from createSurfaces() before clampGraphVolumeSizes() so cold init,
     * resize, and graph swap all resolve and clamp before any texture allocates.
     */
    resolveGraphTextureSizeFunctions() {
        if (!this.graph || !this.graph.passes) return
        const resolvedByScope = new Map()
        for (const pass of ownItems(this.graph.passes)) {
            if (!pass?.uniforms || !pass.scopedParams) continue
            for (const { 0: name, 1: scopedName } of ownItems(Object.entries(pass.scopedParams))) {
                if (!scopedName) continue
                if (name === 'volumeSize' && pass.inheritsVolumeSize) continue
                if (name === 'stateSize' && pass.inheritsStateSize) continue
                const value = Object.hasOwn(pass.uniforms, name) ? pass.uniforms[name] : undefined
                const spec = pass.uniformSpecs?.[name]
                if (!isRuntimeIntegerFunction(value, spec, this.graph)) continue
                if (resolvedByScope.has(scopedName)) {
                    const resolved = resolvedByScope.get(scopedName)
                    pass.uniforms[name] = resolved
                    pass.uniforms[scopedName] = resolved
                    continue
                }
                const raw = value.fn(this.globalUniforms)
                const coerced = coerceDiscreteInt(raw, { min: spec.min, max: spec.max }, true)
                if (!coerced.ok) {
                    throw new RangeError(`Automation value for integer parameter must be finite and within |round(value)| < 2^24 (got ${formatValue(raw)})`)
                }
                pass.uniforms[name] = coerced.value
                pass.uniforms[scopedName] = coerced.value
                this.broadcastChainScopedParam(pass, name, scopedName)
                resolvedByScope.set(scopedName, pass.uniforms[name])
            }
        }
    }

    createSurfaces() {
        // Resolve function-valued texture-sizing parameters once at allocation
        // before device volume clamping or any texture dimension reads them.
        this.resolveGraphTextureSizeFunctions()

        // Volume atlas sizing reads volumeSize out of pass uniforms — clamp
        // them to the device limit before any dimension is resolved.
        this.clampGraphVolumeSizes()

        // MRT attachment formats must fit the device's color byte budget
        // before any texture spec is read for allocation.
        this.applyMrtFormatBudget()

        const surfaceNames = createOwnSet(['o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7',
            'geo0', 'geo1', 'geo2', 'geo3', 'geo4', 'geo5', 'geo6', 'geo7',
            'vol0', 'vol1', 'vol2', 'vol3', 'vol4', 'vol5', 'vol6', 'vol7'])
        const readBeforeWriteSurfaces = new Set()
        const writtenSurfaces = new Set()

        // Global mesh surfaces (mesh0-mesh7) - each mesh has 3 linked textures
        const meshNames = createOwnSet(['mesh0', 'mesh1', 'mesh2', 'mesh3', 'mesh4', 'mesh5', 'mesh6', 'mesh7'])

        // Collect default uniforms for parameter-based texture sizing
        const defaultUniforms = this.collectDefaultUniforms()

        // Scan graph for other globals
        // Mesh texture pattern: mesh0_positions, mesh1_normals, mesh2_uvs, etc.
        // These are NOT ping-pong surfaces - they're static data textures uploaded by loadOBJ
        const meshTexturePattern = /^mesh\d+_(positions|normals|uvs)$/
        if (this.graph && this.graph.passes) {
            for (const pass of ownItems(this.graph.passes)) {
                if (pass.inputs) {
                    for (const texId of ownItems(Object.values(pass.inputs))) {
                        const globalName = this.parseGlobalName(texId)
                        if (globalName && !meshTexturePattern.test(globalName)) {
                            SET_ADD.call(surfaceNames, globalName)
                            if (!SET_HAS.call(writtenSurfaces, globalName)) {
                                SET_ADD.call(readBeforeWriteSurfaces, globalName)
                            }
                        }
                    }
                }
                for (const texId of ownItems(passOutputIds(pass))) {
                    const globalName = this.parseGlobalName(texId)
                    if (globalName && !meshTexturePattern.test(globalName)) {
                        SET_ADD.call(surfaceNames, globalName)
                        SET_ADD.call(writtenSurfaces, globalName)
                    }
                }
            }
        }
        // A surface first written and then read is frame-local scratch (such
        // as Lenia's clear/deposit density target), not cross-frame feedback.
        this._feedbackSurfaces = new Set()
        const readBeforeWriteList = snapshotSet(readBeforeWriteSurfaces)
        for (let i = 0; i < readBeforeWriteList.length; i++) {
            const name = readBeforeWriteList[i]
            if (SET_HAS.call(writtenSurfaces, name)) SET_ADD.call(this._feedbackSurfaces, name)
        }

        // The step and draw passes of the simulation clock. A new graph (a
        // compile or a recompile) is a start.
        if (this._simulation?.graph !== this.graph) {
            this._simulation = this.analyzeSimulation()
            this.clock.reset()
        }

        // The surface set this graph declares. swapGraph() prunes every other
        // dynamic surface — and its textures — once the swap has succeeded.
        this._activeSurfaceNames = surfaceNames

        // Check if any pass references midiNoteGrid texture
        this._needsMidiNoteGrid = false
        if (this.graph && this.graph.passes) {
            for (const pass of ownItems(this.graph.passes)) {
                if (pass.inputs) {
                    for (const texId of ownItems(Object.values(pass.inputs))) {
                        if (texId === 'midiNoteGrid') { this._needsMidiNoteGrid = true; break }
                    }
                }
                if (this._needsMidiNoteGrid) break
            }
        }

        // Create global surfaces (o0-o7 and dynamic globals).
        // Per-effect zoom (e.g. screenDivide:'zoom_chain_N') is resolved by
        // resolveDimension() reading the chain-scoped uniform out of
        // defaultUniforms. There is no pipeline-wide zoom; sizing is owned
        // by each effect via its own textures spec.
        const surfaceNameList = snapshotSet(surfaceNames)
        for (let i = 0; i < surfaceNameList.length; i++) {
            const name = surfaceNameList[i]
            // Unwritten volume surfaces retain the native default atlas size.
            // write3d supplies explicit producer specs for both volume and geometry.
            const isVolume = /^vol[0-7]$/.test(name)
            let surfaceWidth = isVolume ? 64 : this.width
            let surfaceHeight = isVolume ? 4096 : this.height
            let surfaceFormat = 'rgba16f'

            const underscoreId = `global_${name}`
            let texSpec = this.graph?.textures?.get?.(underscoreId)
            if (texSpec) {
                surfaceWidth = this.resolveDimension(texSpec.width, this.width, defaultUniforms)
                surfaceHeight = this.resolveDimension(texSpec.height, this.height, defaultUniforms)
                if (texSpec.format) surfaceFormat = texSpec.format
            }

            // Reuse only a complete matching surface (preserves sim state on recompile).
            const oldSurface = this.surfaces.get(name)
            if (oldSurface) {
                const existingReadTex = this.backend.textures?.get?.(oldSurface.read)
                const existingWriteTex = this.backend.textures?.get?.(oldSurface.write)
                const surfaceSpec = {
                    width: surfaceWidth,
                    height: surfaceHeight,
                    format: surfaceFormat,
                    mipmaps: texSpec?.mipmaps === true,
                    persistent: texSpec?.persistent === true
                }
                if (this._textureMatchesSpec(existingReadTex, surfaceSpec) &&
                    this._textureMatchesSpec(existingWriteTex, surfaceSpec)) {
                    // Surface has a matching allocation, preserve it.
                    continue
                }
                // Allocation changed, destroy the old surface (preserving contents of
                // persistent surfaces across the resize).
                this.recreateTexturePreserving(oldSurface.read, {
                    width: surfaceWidth,
                    height: surfaceHeight,
                    format: surfaceFormat,
                    usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage'],
                    mipmaps: texSpec?.mipmaps === true,
                    persistent: texSpec?.persistent === true
                })
                this.recreateTexturePreserving(oldSurface.write, {
                    width: surfaceWidth,
                    height: surfaceHeight,
                    format: surfaceFormat,
                    usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage'],
                    mipmaps: texSpec?.mipmaps === true,
                    persistent: texSpec?.persistent === true
                })
                continue
            }

            // Create double-buffered surface
            // Include 'storage' usage for compute shader output
            this.backend.createTexture(`global_${name}_read`, {
                width: surfaceWidth,
                height: surfaceHeight,
                format: surfaceFormat,
                usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage'],
                mipmaps: texSpec?.mipmaps === true,
                persistent: texSpec?.persistent === true
            })

            this.backend.createTexture(`global_${name}_write`, {
                width: surfaceWidth,
                height: surfaceHeight,
                format: surfaceFormat,
                usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage'],
                mipmaps: texSpec?.mipmaps === true,
                persistent: texSpec?.persistent === true
            })

            MAP_SET.call(this.surfaces, name, {
                read: `global_${name}_read`,
                write: `global_${name}_write`,
                currentFrame: 0
            })
        }

        // Create mesh surfaces (mesh0-mesh7)
        // Each mesh surface is a linked triplet of textures: positions, normals, UVs
        const meshNameList = snapshotSet(meshNames)
        for (let i = 0; i < meshNameList.length; i++) {
            const name = meshNameList[i]
            const oldSurface = MAP_GET.call(this.surfaces, name)
            if (oldSurface) {
                // Already exists, skip
                continue
            }

            // Default mesh size: 256x256 = 65536 vertices max
            // Users can override via mesh texture dimensions in their effect
            const meshWidth = 256
            const meshHeight = 256

            // Position texture: xyz position in world space, w = vertex valid flag
            this.backend.createTexture(`global_${name}_positions`, {
                width: meshWidth,
                height: meshHeight,
                format: 'rgba32f',
                usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage']
            })

            // Normal texture: xyz normal vector, w unused
            // Must be rgba32f to match uploadMeshData which writes Float32Array data
            this.backend.createTexture(`global_${name}_normals`, {
                width: meshWidth,
                height: meshHeight,
                format: 'rgba32f',
                usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage']
            })

            // UV texture: uv coordinates, zw unused
            // Must be rgba32f to match uploadMeshData which writes Float32Array data
            this.backend.createTexture(`global_${name}_uvs`, {
                width: meshWidth,
                height: meshHeight,
                format: 'rgba32f',
                usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage']
            })

            MAP_SET.call(this.surfaces, name, {
                positions: `global_${name}_positions`,
                normals: `global_${name}_normals`,
                uvs: `global_${name}_uvs`,
                width: meshWidth,
                height: meshHeight
            })
        }
    }

    /**
     * The texture key of a pass input or output: `global:<name>` for a global
     * surface, the texture id otherwise, and null for a static mesh texture.
     * @param {string} texId
     * @returns {string|null}
     */
    simulationTextureKey(texId) {
        if (typeof texId !== 'string') return null
        const globalName = this.parseGlobalName(texId)
        if (globalName) return /^mesh\d+_(positions|normals|uvs)$/.test(globalName) ? null : `global:${globalName}`
        return texId
    }

    /**
     * Whether a pass's viewport covers each texture it writes: it starts at 0, 0
     * and resolves to the texture's own size. A volume generator writes its
     * whole atlas through such a viewport, so the write is a full one.
     * @param {object} pass
     * @param {object} uniforms - Default uniforms for parameter-sized dimensions
     * @returns {boolean}
     */
    viewportCoversOutputs(pass, uniforms) {
        const viewport = pass.viewport
        if (!viewport || typeof viewport !== 'object') return false
        if ((viewport.x ?? 0) !== 0 || (viewport.y ?? 0) !== 0) return false
        const widthSpec = viewport.width ?? viewport.w
        const heightSpec = viewport.height ?? viewport.h
        if (widthSpec === undefined || heightSpec === undefined) return false
        const scoped = { ...uniforms, ...(pass.uniforms || {}) }
        const width = this.resolveDimension(widthSpec, this.width, scoped)
        const height = this.resolveDimension(heightSpec, this.height, scoped)
        const outputs = passOutputIds(pass)
        return outputs.length > 0 && everyOwn(outputs, id => {
            const spec = this.graph?.textures?.get?.(id)
            if (!spec) return false
            return this.resolveDimension(spec.width, this.width, uniforms) === width &&
                this.resolveDimension(spec.height, this.height, uniforms) === height
        })
    }

    /**
     * Find the simulation state of the current graph.
     *
     * A state texture is a texture that a pass reads before any pass
     * definitely writes it in the frame, and that the frame writes: it holds
     * a previous frame's value. A write under runIf or skipIf is not definite,
     * and a write that blends, uses a drawMode, or uses a viewport without a
     * clear also reads its destination.
     *
     * The step set is the smallest set of passes that holds each pass that
     * writes a state texture, each pass that reads a state texture before it
     * is definitely written, each in-frame producer of a member, and each
     * pass that writes a texture a later member writes (so the order of
     * writes is kept). Step passes run once per simulation step; every other
     * pass is a draw pass and runs once per render.
     * @returns {{graph: object, stepPasses: Set<number>, stateKeys: Set<string>, heldTextures: Set<string>, clearKeys: Set<string>, sceneDrawPasses: Set<number>, stepSurfaces: Set<string>, drawSurfaces: Set<string>}}
     */
    analyzeSimulation() {
        const rawPasses = this.graph?.passes
        const passCount = safeArrayLength(rawPasses)
        const passes = []
        for (let i = 0; i < passCount; i++) {
            if (Object.hasOwn(rawPasses, i)) appendOwnArrayItem(passes, rawPasses[i])
        }
        const reads = []
        const writes = []
        const definite = []
        const uniforms = this.collectDefaultUniforms()
        for (let i = 0; i < passes.length; i++) {
            const pass = passes[i]
            const outputIds = passOutputIds(pass)
            const outSet = new Set()
            const outputs = []
            for (let j = 0; j < outputIds.length; j++) {
                const key = this.simulationTextureKey(outputIds[j])
                if (key && !SET_HAS.call(outSet, key)) {
                    SET_ADD.call(outSet, key)
                    appendOwnArrayItem(outputs, key)
                }
            }
            const inputs = new Set()
            if (isPlainRecord(pass?.inputs)) {
                const inKeys = Object.keys(pass.inputs)
                for (let j = 0; j < inKeys.length; j++) {
                    const key = this.simulationTextureKey(pass.inputs[inKeys[j]])
                    if (key) SET_ADD.call(inputs, key)
                }
            }
            const partialViewport = pass.viewport && !pass.clear && !this.viewportCoversOutputs(pass, uniforms)
            const partial = Boolean(pass.drawMode || pass.blend || partialViewport)
            if (partial) {
                for (let j = 0; j < outputs.length; j++) SET_ADD.call(inputs, outputs[j])
            }
            appendOwnArrayItem(reads, inputs)
            appendOwnArrayItem(writes, outputs)
            appendOwnArrayItem(definite, !pass.conditions && !partial)
        }

        const definitelyWritten = new Set()
        const written = new Set()
        const readBeforeWrite = new Map() // key -> readers before a definite write
        for (let i = 0; i < passes.length; i++) {
            SET_FOR_EACH.call(reads[i], (key) => {
                if (SET_HAS.call(definitelyWritten, key)) return
                let list = MAP_GET.call(readBeforeWrite, key)
                if (!list) {
                    list = []
                    MAP_SET.call(readBeforeWrite, key, list)
                }
                appendOwnArrayItem(list, i)
            })
            const passWrites = writes[i]
            for (let j = 0; j < passWrites.length; j++) {
                const key = passWrites[j]
                SET_ADD.call(written, key)
                if (definite[i]) SET_ADD.call(definitelyWritten, key)
            }
        }
        const stateKeys = new Set()
        MAP_FOR_EACH.call(readBeforeWrite, (_readers, key) => {
            if (SET_HAS.call(written, key)) SET_ADD.call(stateKeys, key)
        })

        const stepPasses = new Set()
        for (let i = 0; i < passes.length; i++) {
            const passWrites = writes[i]
            for (let j = 0; j < passWrites.length; j++) {
                if (SET_HAS.call(stateKeys, passWrites[j])) {
                    SET_ADD.call(stepPasses, i)
                    break
                }
            }
        }
        SET_FOR_EACH.call(stateKeys, (key) => {
            const readers = MAP_GET.call(readBeforeWrite, key)
            if (!readers) return
            for (let r = 0; r < readers.length; r++) SET_ADD.call(stepPasses, readers[r])
        })

        // Close the set under in-frame producers, under earlier writers of a
        // texture a member writes, and under earlier readers of a texture a
        // member writes later: step passes run before draw passes, so each of
        // those would otherwise see another write than in graph order.
        let changed = stepPasses.size > 0
        while (changed) {
            changed = false
            const members = []
            SET_FOR_EACH.call(stepPasses, (member) => appendOwnArrayItem(members, member))
            for (let m = 0; m < members.length; m++) {
                const member = members[m]
                for (let j = 0; j < member; j++) {
                    if (SET_HAS.call(stepPasses, j)) continue
                    let match = false
                    const jWrites = writes[j]
                    const mWrites = writes[member]
                    for (let k = 0; k < jWrites.length; k++) {
                        if (SET_HAS.call(reads[member], jWrites[k]) || arrayIncludes(mWrites, jWrites[k])) {
                            match = true
                            break
                        }
                    }
                    if (!match) {
                        for (let k = 0; k < mWrites.length; k++) {
                            if (SET_HAS.call(reads[j], mWrites[k])) {
                                match = true
                                break
                            }
                        }
                    }
                    if (match) {
                        SET_ADD.call(stepPasses, j)
                        changed = true
                    }
                }
            }
        }

        // A step pass that samples a mipmapped texture would need its mips per
        // step; they regenerate once a render. No shipped effect does this.
        SET_FOR_EACH.call(stepPasses, (i) => {
            const passInputs = passes[i]?.inputs
            if (!isPlainRecord(passInputs)) return
            const inKeys = Object.keys(passInputs)
            for (let k = 0; k < inKeys.length; k++) {
                const id = passInputs[inKeys[k]]
                if (this.graph?.textures?.get?.(id)?.mipmaps === true) {
                    throw new Error(`Pass ${passes[i].id} is a simulation step that samples the mipmapped texture ${id}; its mips regenerate once a render, not once a step`)
                }
            }
        })

        // The textures step passes write stay as the last step left them,
        // so they are never pooled; resetSimulation() clears them.
        const heldTextures = new Set()
        const clearKeys = new Set()
        SET_FOR_EACH.call(stateKeys, (key) => SET_ADD.call(clearKeys, key))
        SET_FOR_EACH.call(stepPasses, (i) => {
            const outIds = passOutputIds(passes[i])
            for (let j = 0; j < outIds.length; j++) {
                const key = this.simulationTextureKey(outIds[j])
                if (!key) continue
                SET_ADD.call(clearKeys, key)
                if (!key.startsWith('global:')) SET_ADD.call(heldTextures, key)
            }
        })

        // For a scene program, the draw passes from the scene's chain on run
        // after the scene render, in program order, as any chain's passes run
        // after the chains before it. So the scene reads this render's state
        // of what an earlier chain wrote, and the previous render's of what
        // only its own chain or a later one writes. Step passes all run first.
        const sceneDrawPasses = new Set()
        let firstScenePass = -1
        for (let i = 0; i < passes.length; i++) {
            const passInputs = passes[i]?.inputs
            if (!isPlainRecord(passInputs)) continue
            const inKeys = Object.keys(passInputs)
            for (let k = 0; k < inKeys.length; k++) {
                if (passInputs[inKeys[k]] === SCENE_COLOR_TEXTURE) {
                    firstScenePass = i
                    break
                }
            }
            if (firstScenePass >= 0) break
        }
        if (firstScenePass >= 0) {
            for (let i = firstScenePass; i < passes.length; i++) {
                if (!SET_HAS.call(stepPasses, i)) SET_ADD.call(sceneDrawPasses, i)
            }
        }

        // The global surfaces that step passes write, and those that only draw
        // passes write: swapPhaseSurfaces() swaps the first once a step and the
        // second once a render, as swapBuffers() swapped both once a frame.
        // State keeps the bindings its last write left, also on a step where a
        // conditional writer does not run, so it is in neither set.
        const stepSurfaces = new Set()
        const drawSurfaces = new Set()
        for (let i = 0; i < passes.length; i++) {
            const outIds = passOutputIds(passes[i])
            for (let j = 0; j < outIds.length; j++) {
                const id = outIds[j]
                const name = typeof id === 'string' ? this.parseGlobalName(id) : null
                if (name && !SET_HAS.call(stateKeys, `global:${name}`)) {
                    SET_ADD.call(SET_HAS.call(stepPasses, i) ? stepSurfaces : drawSurfaces, name)
                }
            }
        }
        SET_FOR_EACH.call(stepSurfaces, (name) => drawSurfaces.delete(name))

        const particleDraw = this.particleCatchUp(passes, stepPasses, stateKeys, reads, writes, definite)
        return { graph: this.graph, stepPasses, stateKeys, heldTextures, clearKeys, sceneDrawPasses, stepSurfaces, drawSurfaces, particleDraw }
    }

    /**
     * Find a terminal particle draw whose intermediate images are private.
     * At zero persistence its diffuse pass replaces history. Every other
     * simulation still advances at every tick. A height grid also replaces
     * spatial state from its inputs but carries the emitter seed and opacity.
     */
    particleCatchUp(passes, stepPasses, stateKeys, reads, writes, definite) {
        let end = passes.length - 1
        while (end >= 0 && !SET_HAS.call(stepPasses, end)) end--
        if (end < 0) return null
        const tail = passes[end]
        if (tail?.effectKey !== 'render.pointsRender' && tail?.effectKey !== 'render.pointsBillboardRender') return null
        let first = end
        while (first > 0 && passes[first - 1].nodeId === tail.nodeId) first--
        const privateOutputs = new Set()
        let decay = null
        for (let i = first; i <= end; i++) {
            const pass = passes[i]
            if (pass.inputs?.trailTex && pass.outputs?.fragColor === pass.inputs.trailTex) decay = pass
            const passWrites = writes[i]
            for (let j = 0; j < passWrites.length; j++) SET_ADD.call(privateOutputs, passWrites[j])
        }
        if (!decay) return null

        const stateWriters = []
        let pureSources = true
        for (let i = 0; i < first; i++) {
            if (!SET_HAS.call(stepPasses, i)) continue
            let touchesPrivate = false
            SET_FOR_EACH.call(reads[i], (key) => {
                if (SET_HAS.call(privateOutputs, key)) touchesPrivate = true
            })
            if (touchesPrivate) return null
            const passWrites = writes[i]
            let writesState = false
            for (let j = 0; j < passWrites.length; j++) {
                const key = passWrites[j]
                if (SET_HAS.call(privateOutputs, key)) return null
                if (SET_HAS.call(stateKeys, key)) writesState = true
            }
            if (writesState) appendOwnArrayItem(stateWriters, passes[i])
            else if (!definite[i] || (passes[i].effectNamespace !== 'synth' &&
                passes[i].effectKey !== 'render.pointsEmit' && passes[i].program !== 'blit')) pureSources = false
        }
        const emit = stateWriters[0]
        const grid = stateWriters[1]
        const replacesState = pureSources && stateWriters.length === 2 &&
            emit.effectKey === 'render.pointsEmit' && grid.effectKey === 'points.heightGrid' &&
            emit.outputs.outXYZ === grid.outputs.outXYZ && emit.outputs.outVel === grid.outputs.outVel
        const maxFade = replacesState ? this._getEffect(emit.effectKey)?.globals?.fadeIn?.max : 0
        return {
            first, decay, gridEmitter: replacesState ? emit : null,
            gridFadeSteps: 0, maxGridFadeSteps: Math.ceil((maxFade ?? 0) * STEPS_PER_SECOND),
            pinnedDecay: { ...decay, uniforms: Object.create(null) }
        }
    }

    /**
     * Check if a dimension spec is dynamic (screen-relative, percentage, or parameter-based)
     * Fixed numeric values return false; everything else returns true.
     * @param {number|string|object} spec - Dimension specification
     * @returns {boolean} True if the spec should be re-resolved on resize
     */
    isDynamicDimension(spec) {
        // Fixed numeric value - not dynamic
        if (typeof spec === 'number') {
            return false
        }
        // 'screen', 'auto', or percentage like '50%' - dynamic
        if (typeof spec === 'string') {
            return true
        }
        // Object specs (param-based, scale-based) - dynamic
        if (typeof spec === 'object' && spec !== null) {
            return true
        }
        // Unknown - treat as dynamic to be safe
        return true
    }

    /**
     * Recreate textures with new dimensions based on current uniform values
     * @param {object} [uniforms] - Current uniform values for parameter-based sizing
     */
    recreateTextures(uniforms = {}) {
        // A simulation texture recreated without its contents (for example a
        // stateSize change) makes the next render a start, so it is seeded at once.
        const before = this.simulationTextureRecords()
        const resources = this._asyncResourceRecords()
        this.recreateGraphTextures(uniforms)
        if (this.simulationTexturesRecreated(before)) this.clock.reset()
        // A texture that a capability declares as a resource dependency, and
        // that this call allocated again, draws its node again. A resize or a
        // recompile, which draws every node, cancels this pending one.
        for (const { nodeId, effectDef, texId, record, params } of ownItems(resources)) {
            if (this.backend?.textures?.get?.(texId) !== record) {
                this._startAsyncInit(nodeId, effectDef, { debounce: true, params })
            }
        }
    }

    /**
     * The backend records of the textures that capabilities declare as resource
     * dependencies, with each node's parameter values.
     * @private
     */
    _asyncResourceRecords() {
        const records = []
        const seen = new Set()
        const passes = this.graph?.passes
        const passCount = safeArrayLength(passes)
        for (let i = 0; i < passCount; i++) {
            if (!Object.hasOwn(passes, i)) continue
            const pass = passes[i]
            if (!pass?.nodeId || !pass.effectKey || SET_HAS.call(seen, pass.nodeId)) continue
            SET_ADD.call(seen, pass.nodeId)
            const effectDef = this._getEffect(pass.effectKey)
            const resources = capabilityUseOf(effectDef)?.resources
            const resLen = safeArrayLength(resources)
            if (resLen <= 0) continue
            const params = Object.create(null)
            const globals = effectDef?.globals
            if (isPlainRecord(globals)) {
                const paramNames = Object.keys(globals)
                for (let k = 0; k < paramNames.length; k++) {
                    const paramName = paramNames[k]
                    const spec = globals[paramName]
                    const uniform = spec?.uniform || paramName
                    const passVal = pass.uniforms && Object.hasOwn(pass.uniforms, uniform) ? pass.uniforms[uniform] : undefined
                    const globalVal = this.globalUniforms && Object.hasOwn(this.globalUniforms, uniform) ? this.globalUniforms[uniform] : undefined
                    const value = passVal ?? globalVal
                    if (value !== undefined) params[paramName] = value
                }
            }
            for (let r = 0; r < resLen; r++) {
                if (!Object.hasOwn(resources, r)) continue
                const name = resources[r]
                const texId = `${this.stateIdOf(pass.nodeId)}_${name}`
                appendOwnArrayItem(records, { nodeId: pass.nodeId, effectDef, texId, record: this.backend?.textures?.get?.(texId), params })
            }
        }
        return records
    }

    /**
     * Create or resize the graph's textures for the current size and uniforms.
     * @param {object} [uniforms]
     */
    recreateGraphTextures(uniforms = {}) {
        this._privateFields = null
        if (!this.graph || !this.graph.textures) return

        const preview = this.previewSize
        // A pooled allocation must not span two different render sizes.
        // Rebuild the pooling plan from the analyzer's allocation map. Must run
        // after applyMrtFormatBudget() so demoted formats are seen here.
        const previousAliases = this._textureAliases
        this._textureAliases = this.texturePooling && !preview?.nativeTargets
            ? this.buildTexturePoolingPlan()
            : new Map()
        const destroyedRecords = new Set()
        this.releaseRegroupedTextures(previousAliases, this._textureAliases, destroyedRecords)

        for (const { 0: texId, 1: spec } of this.graph.textures.entries()) {
            // Check if this is a global surface (double-buffered)
            // Global surfaces use naming like "global_node_X_caState" in textures map
            // but the surface is stored as "caState" with read/write variants
            const isGlobalSurface = texId.startsWith('global_')

            // For global surfaces, only resize if they have dynamic dimensions
            // (screen-relative, percentage, or parameter-based)
            if (isGlobalSurface) {
                const hasDynamicWidth = this.isDynamicDimension(spec.width)
                const hasDynamicHeight = this.isDynamicDimension(spec.height)
                if (!hasDynamicWidth && !hasDynamicHeight) {
                    continue  // Fixed-size global, skip
                }
            }

            // Resolve dimensions with current uniforms
            const size = preview && !preview.nativeTargets?.has(texId) ? preview : this
            const width = this.resolveDimension(spec.width, size.width, uniforms)
            const height = this.resolveDimension(spec.height, size.height, uniforms)

            if (isGlobalSurface) {
                // Handle double-buffered global surface
                // Match the complete surface name: geo0 contains "o0", but must
                // never resize the display surface when its atlas changes size.
                const surfaceName = this.parseGlobalName(texId)

                if (!surfaceName || !this.surfaces.has(surfaceName)) {
                    continue  // Can't find matching surface
                }

                const surface = this.surfaces.get(surfaceName)
                const readTexId = surface.read
                const writeTexId = surface.write

                // Reuse only when both halves match the graph allocation.
                const expectedFormat = spec.format || 'rgba16f'
                const existingReadTex = this.backend.textures?.get?.(readTexId)
                const existingWriteTex = this.backend.textures?.get?.(writeTexId)
                const surfaceSpec = {
                    width,
                    height,
                    format: expectedFormat,
                    mipmaps: spec.mipmaps === true,
                    persistent: spec.persistent === true
                }
                if (this._textureMatchesSpec(existingReadTex, surfaceSpec) &&
                    this._textureMatchesSpec(existingWriteTex, surfaceSpec)) {
                    continue  // No change needed
                }

                // Destroy old textures (preserving persistent surface contents across
                // the resize)
                const format = spec.format || 'rgba16f'
                this.recreateTexturePreserving(readTexId, {
                    width,
                    height,
                    format,
                    usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage'],
                    mipmaps: spec.mipmaps === true,
                    persistent: spec.persistent === true
                })
                this.recreateTexturePreserving(writeTexId, {
                    width,
                    height,
                    format,
                    usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage'],
                    mipmaps: spec.mipmaps === true,
                    persistent: spec.persistent === true
                })
            } else {
                // Handle regular (non-global) texture
                // Pooled secondary members skip their own allocation: the
                // storage texture is created once under the group's primary id
                // and aliased below (applyTextureAliases()).
                const storageId = this._textureAliases.get(texId)
                if (storageId && storageId !== texId) continue

                // Reuse only when dimensions, dimensionality, format, policy,
                // and usage all match (a recompile can switch 3D <-> 2D, change
                // 3D filtering, toggle mipmaps/persistence, or add storage usage
                // at the same dimensions).
                const existingTex = this.backend.textures?.get?.(texId)
                const depth = spec.is3D ? this.resolveDimension(spec.depth, width, uniforms) : null
                if (this._textureMatchesSpec(existingTex, {
                    width,
                    height,
                    format: spec.format,
                    is3D: spec.is3D === true,
                    depth,
                    filter: spec.filter,
                    mipmaps: spec.mipmaps === true,
                    persistent: spec.persistent === true,
                    usage: spec.usage
                })) {
                    continue  // No change needed
                }

                if (existingTex) destroyedRecords.add(existingTex)
                this.recreateTexturePreserving(texId, {
                    ...spec,
                    width,
                    height,
                    ...(spec.is3D ? { depth } : {})
                })
            }
        }
        this.applyTextureAliases(destroyedRecords)
        this.refreshMipTargets()
    }

    /**
     * Whether an existing backend texture record satisfies the graph's texture
     * spec without needing recreation (matching dimensions, format, 2D vs 3D
     * dimensionality, 3D depth/filter, 2D mipmap/persistence policies, and
     * required usage flags).
     */
    _textureMatchesSpec(existingTex, {
        width,
        height,
        format,
        is3D = false,
        depth = null,
        filter = 'linear',
        mipmaps = false,
        persistent = false,
        usage = null
    }) {
        if (!existingTex) return false
        if (existingTex.width !== width || existingTex.height !== height || existingTex.format !== format) {
            return false
        }
        if (Boolean(existingTex.is3D) !== Boolean(is3D)) return false
        if (usage && !this.textureUsageCovers(existingTex, usage)) return false
        if (is3D) {
            if (existingTex.depth !== depth) return false
            if (typeof existingTex.filter === 'string' && existingTex.filter !== (filter || 'linear')) return false
            return true
        }
        const wantsMipmaps = mipmaps === true && Math.max(width, height) > 1
        if (typeof existingTex.mipmaps === 'boolean' && Math.max(width, height) > 1 && existingTex.mipmaps !== wantsMipmaps) {
            return false
        }
        if (typeof existingTex.persistent === 'boolean' && existingTex.persistent !== (persistent === true)) {
            return false
        }
        return true
    }

    /**
     * Whether a backend texture was created with every usage a spec asks for.
     * WebGPU records its usage flags; a backend that records none (WebGL2)
     * covers any usage.
     * @param {object} texture - Backend texture record
     * @param {string[]} [usage] - Spec usage names
     * @returns {boolean}
     */
    textureUsageCovers(texture, usage) {
        if (safeArrayLength(usage) < 0 || typeof texture.usage !== 'number' ||
            typeof this.backend.resolveUsage !== 'function') return true
        const needed = this.backend.resolveUsage(usage)
        return (texture.usage & needed) === needed
    }

    /**
     * Build the pooling plan consumed from the analyzer's physical allocation
     * map (graph.allocations, produced by allocateResources()). Returns a Map
     * of virtualId -> storageId for every poolable texture; members of a
     * physical group share one backend texture created under the group's
     * primary (first) member id.
     *
     * A group is poolable only when every member carries an identical plain
     * 2D spec (dimensions, format, and normalized usage flags, with every
     * storage target declaring `storage` usage): persistent textures must keep
     * their cross-frame contents, and mipmapped/3D textures carry policy state
     * a shared record must not absorb. Groups with mismatched dimensions,
     * formats, or usage fall back to standalone textures.
     *
     * First-read safety: a member whose first touch in the pass list is an
     * input read (or that is sampled by its own producing pass, whether via
     * render `outputs` or compute `storageTextures`) expects the
     * zero-initialized/previous-frame contents a standalone texture would
     * hold, so it is never pooled into a slot a group-mate writes earlier in
     * the same frame. The same protection excludes textures written by
     * conditional or partial/non-clearing passes — passes with `conditions`
     * may be skipped, any explicit `drawMode` (points, billboards, triangles)
     * scatters geometry without covering the surface, and `blend` makes the
     * result depend on the destination's previous contents — because pooled
     * storage would hand them a group-mate's content instead of their own
     * accumulated state.
     * @returns {Map} Map<virtualId, storageId>
     */
    buildTexturePoolingPlan() {
        const allocations = this.graph?.allocations
        const textures = this.graph?.textures
        const aliases = new Map()
        if (!(allocations instanceof Map) || !textures) return aliases

        // First-touch classification from the pass list
        const firstTouchIsWrite = new Map()
        const selfSampled = new Set()
        const partiallyWritten = new Set()
        const storageTargets = new Set()
        const rawPasses = this.graph.passes
        const passCount = safeArrayLength(rawPasses)
        for (let i = 0; i < passCount; i++) {
            if (!Object.hasOwn(rawPasses, i)) continue
            const pass = rawPasses[i]
            if (!pass || typeof pass !== 'object') continue
            const inputIds = ownRecordStringValues(pass.inputs)
            const inputs = new Set()
            for (let j = 0; j < inputIds.length; j++) SET_ADD.call(inputs, inputIds[j])
            const renderOutputs = ownRecordStringValues(pass.outputs)
            const storageOutputs = ownRecordStringValues(pass.storageTextures)
            const outputs = []
            for (let j = 0; j < renderOutputs.length; j++) appendOwnArrayItem(outputs, renderOutputs[j])
            for (let j = 0; j < storageOutputs.length; j++) {
                SET_ADD.call(storageTargets, storageOutputs[j])
                appendOwnArrayItem(outputs, storageOutputs[j])
            }
            // A pass that may skip or does not fully overwrite its target
            // (conditional passes, scatter draw modes, blending against the
            // destination) leaves the texture's previous contents observable,
            // so pooled storage is unsafe.
            if (pass.drawMode || pass.blend || pass.conditions) {
                for (let j = 0; j < outputs.length; j++) SET_ADD.call(partiallyWritten, outputs[j])
            }
            // A `viewport` pass that does not declare `clear: true` renders
            // into a sub-region: WebGPU uses loadOp 'load' by default and
            // WebGL2 sets a gl.viewport without clearing, so unwritten
            // regions expose whatever was there before (a group-mate's
            // content under pooled storage). Full clears (`clear: true`,
            // no viewport) overwrite the whole texture and stay poolable.
            else if (pass.viewport && !pass.clear) {
                for (let j = 0; j < outputs.length; j++) SET_ADD.call(partiallyWritten, outputs[j])
            }
            for (let j = 0; j < outputs.length; j++) {
                const texId = outputs[j]
                if (!MAP_HAS.call(firstTouchIsWrite, texId)) MAP_SET.call(firstTouchIsWrite, texId, true)
                if (SET_HAS.call(inputs, texId)) SET_ADD.call(selfSampled, texId)
            }
            for (let j = 0; j < inputIds.length; j++) {
                const texId = inputIds[j]
                if (!MAP_HAS.call(firstTouchIsWrite, texId)) MAP_SET.call(firstTouchIsWrite, texId, false)
            }
        }

        const groups = new Map() // physicalId -> [virtualIds]
        MAP_FOR_EACH.call(allocations, (physicalId, texId) => {
            if (!physicalId || !textures.has(texId)) return
            // Global surfaces are double-buffered and never pooled
            if (typeof texId === 'string' && texId.startsWith('global_')) return
            // A texture a simulation step writes holds its value between steps.
            if (this._simulation?.heldTextures.has(texId)) return
            if (MAP_GET.call(firstTouchIsWrite, texId) === false) return
            if (SET_HAS.call(selfSampled, texId)) return
            if (SET_HAS.call(partiallyWritten, texId)) return
            let group = MAP_GET.call(groups, physicalId)
            if (!group) {
                group = []
                MAP_SET.call(groups, physicalId, group)
            }
            appendOwnArrayItem(group, texId)
        })

        const defaultUsage = ['render', 'sample', 'copySrc', 'copyDst']
        const normalizeUsage = spec => {
            const specUsageLen = safeArrayLength(spec.usage)
            const rawUsage = specUsageLen >= 0 ? spec.usage : defaultUsage
            const len = specUsageLen >= 0 ? specUsageLen : defaultUsage.length
            const seen = new Set()
            const unique = []
            for (let i = 0; i < len; i++) {
                if (!Object.hasOwn(rawUsage, i)) continue
                const item = rawUsage[i]
                if (!SET_HAS.call(seen, item)) {
                    SET_ADD.call(seen, item)
                    appendOwnArrayItem(unique, item)
                }
            }
            return sortStrings(unique)
        }

        const signature = (spec, usage) => JSON.stringify([
            spec.width, spec.height, spec.format, usage
        ])
        MAP_FOR_EACH.call(groups, (members) => {
            if (members.length < 2) return
            const specs = []
            const usages = []
            for (let i = 0; i < members.length; i++) {
                const id = members[i]
                const spec = textures.get(id)
                if (!spec || spec.persistent === true || spec.mipmaps === true || spec.is3D === true) {
                    return
                }
                const usage = normalizeUsage(spec)
                if (SET_HAS.call(storageTargets, id) && !arrayIncludes(usage, 'storage')) {
                    return
                }
                appendOwnArrayItem(specs, spec)
                appendOwnArrayItem(usages, usage)
            }
            const first = signature(specs[0], usages[0])
            for (let i = 1; i < specs.length; i++) {
                if (signature(specs[i], usages[i]) !== first) return
            }

            const storageId = members[0]
            for (let i = 0; i < members.length; i++) MAP_SET.call(aliases, members[i], storageId)
        })
        return aliases
    }

    _hasBackendFboFor(texId) {
        if (this.backend?.fbos?.has?.(texId)) return true
        if (this.backend?.mrtAttachments instanceof Map) {
            for (const ids of this.backend.mrtAttachments.values()) {
                if (ids?.has?.(texId)) return true
            }
        }
        return false
    }

    _isTextureRecordReferencedElsewhere(record, excludeId) {
        const textures = this.backend?.textures
        if (!textures) return false
        for (const { 0: id, 1: entry } of textures) {
            if (id !== excludeId && entry === record) return true
        }
        return false
    }

    _releaseTextureOrAlias(texId, destroyedRecords) {
        const textures = this.backend?.textures
        const record = textures?.get?.(texId)
        if (!record) return
        if (destroyedRecords.has(record)) {
            textures.delete(texId)
            if (this._hasBackendFboFor(texId)) {
                this.backend.destroyTexture(texId)
            }
            return
        }
        destroyedRecords.add(record)
        this.backend.destroyTexture(texId)
    }

    /**
     * Destroy backend textures of pooling groups whose membership changed
     * since the previous plan, so the recreation loop rebuilds them with the
     * correct (standalone or re-grouped) sharing.
     */
    releaseRegroupedTextures(previousAliases, nextAliases, destroyedRecords = new Set()) {
        if (!(previousAliases instanceof Map) || previousAliases.size === 0) return
        const groups = new Map()
        MAP_FOR_EACH.call(previousAliases, (storage, member) => {
            let list = MAP_GET.call(groups, storage)
            if (!list) {
                list = []
                MAP_SET.call(groups, storage, list)
            }
            appendOwnArrayItem(list, member)
        })
        MAP_FOR_EACH.call(groups, (members, storage) => {
            let unchanged = true
            for (let i = 0; i < members.length; i++) {
                if (nextAliases.get(members[i]) !== storage) {
                    unchanged = false
                    break
                }
            }
            if (unchanged) return
            for (let i = 0; i < members.length; i++) {
                const member = members[i]
                if (this.backend.textures?.has?.(member)) {
                    this._releaseTextureOrAlias(member, destroyedRecords)
                }
            }
        })
    }

    /**
     * Point every pooled secondary member's backend map entry at its group's
     * shared storage record, so pass execution binds the same texture through
     * either id.
     */
    applyTextureAliases(destroyedRecords = new Set()) {
        const textures = this.backend?.textures
        if (!textures) return
        for (const { 0: member, 1: storage } of this._textureAliases) {
            if (member === storage) continue
            const record = textures.get(storage)
            if (!record) continue
            const existing = textures.get(member)
            if (existing && existing !== record) {
                if (destroyedRecords.has(existing) || this._isTextureRecordReferencedElsewhere(existing, member)) {
                    textures.delete(member)
                    if (this._hasBackendFboFor(member)) {
                        this.backend.destroyTexture(member)
                    }
                } else {
                    destroyedRecords.add(existing)
                    this.backend.destroyTexture(member)
                }
            }
            textures.set(member, record)
        }
    }

    /**
     * Query the actual runtime texture allocation/reuse plan.
     *
     * Reports the analyzer's physical allocation map (graph.allocations) and
     * the sharing the renderer actually materialized: non-global graph
     * textures grouped by identical backend texture record. With texture
     * pooling enabled, members of a `sharedTextures` group are served by one
     * physical texture; without it every virtual texture owns its own record.
     * @returns {object} { pooling, allocations, sharedTextures, textures }
     */
    getResourcePlan() {
        const textures = this.graph?.textures
        if (!textures) {
            return {
                pooling: this.texturePooling === true,
                allocations: new Map(),
                sharedTextures: [],
                textures: []
            }
        }
        const allocations = this.graph.allocations instanceof Map
            ? this.graph.allocations
            : new Map()

        const records = new Map() // backend record object -> { id, members }
        MAP_FOR_EACH.call(textures, (_spec, texId) => {
            if (typeof texId === 'string' && texId.startsWith('global_')) return
            const record = this.backend?.textures?.get?.(texId)
            if (!record) return
            let entry = MAP_GET.call(records, record)
            if (!entry) {
                entry = { id: texId, members: [] }
                MAP_SET.call(records, record, entry)
            }
            appendOwnArrayItem(entry.members, texId)
        })

        const textureRecords = []
        const sharedTextures = []
        MAP_FOR_EACH.call(records, ({ id, members }) => {
            const record = this.backend.textures.get(id)
            appendOwnArrayItem(textureRecords, {
                id,
                width: record?.width,
                height: record?.height,
                format: record?.format,
                virtualTextures: members
            })
            if (members.length > 1) appendOwnArrayItem(sharedTextures, members)
        })

        return {
            pooling: this.texturePooling === true,
            allocations,
            sharedTextures,
            textures: textureRecords
        }
    }

    /**
     * Update parameter-dependent textures when uniforms change
     * Call this when volumeSize or similar sizing parameters change
     * @param {object} uniforms - Current uniform values
     */
    updateParameterTextures(uniforms = {}) {
        this.recreateTextures(uniforms)
        this.refreshMipTargets()
    }

    /**
     * Check if a value is an automation config (oscillator, midi, audio), or a
     * vector with a bound component. These should not be overwritten by
     * setUniform calls
     * @param {any} value - Value to check
     * @returns {boolean} True if this is an automation config or a bound vector
     */
    isAutomationConfig(value) {
        return isBoundValue(value)
    }

    /**
     * Set tile region for tiled large-resolution rendering.
     * When set, shaders receive tileOffset and fullResolution uniforms
     * so they can compute global coordinates across the full image.
     * @param {{offset: number[], fullResolution: number[], renderScale?: number}} region
     * @param {number[]} region.offset - [x, y] pixel offset of this tile in the full image
     * @param {number[]} region.fullResolution - [w, h] dimensions of the complete output image
     * @param {number} [region.renderScale] - scale factor vs original canvas (e.g. 5.86 for 6000px from 1024px)
     */
    setTileRegion(region) {
        if (this.previewSize) this.setPreviewScale(1)
        if (!region || typeof region !== 'object') {
            this.clearTileRegion()
            return
        }
        const { offset, fullResolution, renderScale } = region
        if (!offset || !fullResolution) {
            this.clearTileRegion()
            return
        }
        const previous = this._fullResolution
        const previousOffset = this._tileOffset
        this._tileOffset = offset
        this._fullResolution = fullResolution
        this._renderScale = renderScale ?? 1
        this._tileRegion = region
        // A provider overlay that draws from full-image coordinates produces
        // this tile's window, so it depends on the full output size and the
        // tile origin. Redraw it when either changes, so the first tiled pass
        // and every later tile do not keep an earlier overlay.
        if (!previous || coordinate(previous, 0, this.width) !== coordinate(fullResolution, 0, this.width) || coordinate(previous, 1, this.height) !== coordinate(fullResolution, 1, this.height) ||
            !previousOffset || coordinate(previousOffset, 0, 0) !== coordinate(offset, 0, 0) || coordinate(previousOffset, 1, 0) !== coordinate(offset, 1, 0)) {
            this.initAsyncEffects()
        }
    }

    /**
     * Clear tile region, returning to normal (non-tiled) rendering.
     */
    clearTileRegion() {
        const changed = this._fullResolution !== null
        this._tileOffset = null
        this._fullResolution = null
        this._renderScale = null
        this._tileRegion = null
        // The overlay returns to the canvas size.
        if (changed) this.initAsyncEffects()
    }

    /**
     * Render the current graph once per cube face into 6 face pixel buffers.
     * Faces are ordered +X,-X,+Y,-Y,+Z,-Z (GL cubemap order). Each face is an
     * image with its top row first, on both backends.
     *
     * The returned array is reused and its entries overwritten on every call;
     * copy the faces (or their `data`) if you need to retain them across calls.
     * The render style (lit blob vs raw sample) is whichever cubemap renderer the
     * graph ends in (renderCubemap3d / renderCubemapSurface) — not a parameter here.
     * yieldBetweenFaces awaits an animation frame before each face render so a
     * host render loop keeps painting during large (e.g. 1024px) captures.
     *
     * onFace is awaited before each face's passes run. A scene program has no
     * cubemap-renderer shader for `cubeBasis` to reach, so its six faces come
     * from six renders of the scene through cube-face cameras — that is what
     * the hook does, drawing the face into the texture this pipeline then blits
     * and reads back. Everything else about the capture stays shared: the
     * resize, the face order, the readback and the reused return buffer.
     *
     * That hook order — the scene face BEFORE this pipeline's passes — is why
     * the scene path takes one priming render first. Whatever the scene reads
     * from this pipeline (a volume atlas a scene volume() marches, a surface a
     * material samples) is produced by these passes, so without priming, face 0
     * would read the last pre-export frame's while faces 1-5 read this export's.
     *
     * KNOWN LIMITATION: priming makes all six faces read state produced at the
     * same size and the same instant, but a stateful chain — cellularAutomata3d,
     * reactionDiffusion3d — advances one generation per render call, not per
     * `time`. Those still step once per face, so their six faces are six
     * consecutive generations rather than one. Fixing that means the pipeline
     * being able to replay a chain without advancing it, which it cannot.
     * @param {{size?:number, outputSurface?:string, time?:number, yieldBetweenFaces?:boolean, onFace?:?function(number):(void|Promise<void>)}} cfg
     * @returns {Promise<Array<{width:number,height:number,data:Uint8Array}>>} reused buffer — copy if retaining
     */
    async renderCubemap(cfg = {}) {
        assertCubemapSupported(this.graph)
        const { size = 512, outputSurface = 'o0', time = 0, yieldBetweenFaces = false, onFace = null } =
            cfg && typeof cfg === 'object' ? cfg : {}
        // The faces of a capture share one simulation state: a render with no
        // due step runs only draw passes. A cube-rendering pass that is itself
        // a simulation step would hold face 0 for all six faces.
        const passes = this.graph?.passes || []
        for (const i of ownItems(this._simulation?.stepPasses || [])) {
            if (Object.hasOwn(passes, i) && passes[i]?.uniforms && Object.hasOwn(passes[i].uniforms, 'cubeBasis')) {
                throw new Error(`renderCubemap: the cube-rendering pass ${passes[i].id} is a simulation step (it feeds simulation state), so its six faces cannot differ`)
            }
        }
        // A capture is not an edit: a pending edit mark never steps a face.
        this.clock.clearEdit()
        const prevW = this.width, prevH = this.height
        if (this.width !== size || this.height !== size) this.resize(size, size)
        if (!this._cubeFaces) this._cubeFaces = new Array(6)
        try {
            // Prime, for the scene path only: a 2D graph's own passes ARE the
            // face, so an extra render before face 0 would only advance it.
            // After the resize, so what the faces read was produced at the size
            // they read it at.
            if (onFace) {
                const primed = this.renderPaced(time)
                if (primed) await primed
            }
            for (let face = 0; face < 6; face++) {
                if (yieldBetweenFaces) {
                    // Race rAF against a timer: rAF alone never fires in a
                    // hidden/backgrounded tab, which would otherwise stall this
                    // loop indefinitely instead of just yielding a paint.
                    await new Promise((resolve) => {
                        let settled = false
                        const finish = () => {
                            if (settled) return
                            settled = true
                            resolve()
                        }
                        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(finish)
                        setTimeout(finish, 120)
                    })
                }
                this.setUniform('cubeBasis', CUBE_FACE_BASES[face])
                if (onFace) await onFace(face)
                const rendered = this.renderPaced(time)
                if (rendered) await rendered
                const surface = this.surfaces.get(outputSurface)
                if (!surface) {
                    throw new Error(`renderCubemap: output surface "${outputSurface}" not found — the composition must write its result to it (e.g. .renderCubemapSurface().write(${outputSurface}), or scene(...).write(${outputSurface}))`)
                }
                // readPixels() returns the top row first on both backends.
                defineOwnIndex(this._cubeFaces, face, await this.backend.readPixels(surface.read))
            }
        } finally {
            // In a finally: a face that throws — a missing surface, a failed
            // readback, a scene hook that rejected — must not strand the canvas
            // at export resolution until something else happens to resize it.
            if (prevW !== size || prevH !== size) this.resize(prevW, prevH)
        }
        return this._cubeFaces
    }

    /**
     * Copy the live state under one element key into another, for a host
     * that renames an element (CanvasRenderer.moveState()). A key is a state
     * texture id that CanvasRenderer.keyOf() returns: both halves of a state
     * surface (`global_…`) are copied, or one node-local texture. The from-key
     * can also be the position key of that state in the program compiled just
     * before this one (CanvasRenderer.stateKeysOf()), as for an element that
     * gains an `_id:`. A host's upload to a media step is moved instead, from
     * another key or from the step-numbered id of a step that gains an `_id:`.
     * Nothing is stored outside the program text.
     * @param {string} fromKey - The key that holds the state
     * @param {string} toKey - The key that takes it
     * @returns {boolean} False when a key holds no state, the two keys are
     *   not one state of one op under two element ids (or that state's key in
     *   the previous program, or an upload's step-numbered id and its key), a
     *   step still binds the upload, or a texture is 3D or of another format
     */
    moveState(fromKey, toKey) {
        if (typeof fromKey !== 'string' || typeof toKey !== 'string' || fromKey === toKey) return false
        // Both keys name one state of one op, under two element ids: the
        // to-key is a state of an element of the current program, and the
        // from-key is that state's name under another id of the same op.
        if (!this.isRenameOf(fromKey, toKey)) return false
        // An uploaded texture (a media step's) is the host's, not the graph's:
        // it moves to the new key.
        if (someOwn(this.graph?.mediaSteps, step => step.textureId === toKey)) {
            // An upload that a step of the program still binds stays with it.
            if (someOwn(this.graph.mediaSteps, step => step.textureId === fromKey)) return false
            if (typeof this.backend?.moveTexture === 'function') return this.backend.moveTexture(fromKey, toKey)
            const record = this.backend?.textures?.get?.(fromKey)
            if (!record) return false
            if (this.backend.textures.has(toKey)) this.backend.destroyTexture(toKey)
            this.backend.textures.set(toKey, record)
            this.backend.textures.delete(fromKey)
            return true
        }
        const textures = (key) => {
            if (key.startsWith('global_')) {
                const surface = this.surfaces.get(this.parseGlobalName(key))
                return surface ? [surface.read, surface.write] : null
            }
            return this.backend?.textures?.has?.(key) ? [key] : null
        }
        const from = textures(fromKey)
        const to = textures(toKey)
        if (!from || !to || from.length !== to.length) return false
        // A copy needs two 2D textures of one format.
        for (let i = 0; i < from.length; i++) {
            const a = this.backend.textures?.get?.(from[i])
            const b = this.backend.textures?.get?.(to[i])
            if (!a || !b || a.format !== b.format || a.depth > 1 || b.depth > 1 || a.is3D || b.is3D) return false
        }
        for (let i = 0; i < from.length; i++) this.backend.copyTexture(from[i], to[i])
        return true
    }

    /**
     * Whether `fromKey` is the state `toKey` names, under another element id
     * of the same op, or as an element of the same op held it in the program
     * compiled just before this one. `toKey` is a state of an element of the
     * current program (graph.elementKeys); its state name and op fix where
     * the id stands.
     * @param {string} fromKey
     * @param {string} toKey
     * @returns {boolean}
     */
    isRenameOf(fromKey, toKey) {
        for (const element of ownItems(Object.values(this.graph?.elementKeys || {}))) {
            for (const { 0: name, 1: keyed } of ownItems(Object.entries(element.state))) {
                if (keyed !== toKey) continue
                // The same state of a step of the same op in the previous
                // program, by its position key or its key under another id,
                // unless the current program gives that key to another effect
                // or another state: the texture then holds that state.
                const previous = Object.values(this.previousStepStateKeys || {})
                if (someOwn(previous, step => step.op === element.op && step.state[name] === fromKey)) {
                    return !this.isCurrentKey(fromKey) || someOwn(Object.values(this.graph.stepStateKeys || {}), step => step.op === element.op && step.state[name] === fromKey)
                }
                const { 0: prefix, 1: suffix } = keyed === `${name}_${element.key}` ? [`${name}_`, '']
                    : keyed === `${element.key}_${name}` ? ['', `_${name}`] : [null, null]
                if (prefix === null) return false
                // An uploaded texture's step-numbered id, as an element without
                // an `_id:` binds it, moves to its key when the element gains one.
                const uploaded = someOwn(this.graph?.mediaSteps, step => step.textureId === toKey)
                if (uploaded && suffix === `_${name}` && fromKey.startsWith(`${name}_step_`) &&
                    /^\d+$/.test(fromKey.slice(`${name}_step_`.length))) return true
                if (!fromKey.startsWith(prefix) || !fromKey.endsWith(suffix)) return false
                const fromElement = fromKey.slice(prefix.length, fromKey.length - suffix.length)
                const id = fromElement.match(ELEMENT_KEY)
                return Boolean(id) && id[2] === element.op && fromElement !== element.key
            }
        }
        return false
    }

    /**
     * Whether the current program uses a texture id: as a texture it
     * allocates, or as a pass input or output.
     * @param {string} key
     * @returns {boolean}
     */
    isCurrentKey(key) {
        if (this.graph?.textures?.has?.(key)) return true
        return someOwn(this.graph?.passes, pass =>
            arrayIncludes(Object.values(pass.inputs || {}), key) || arrayIncludes(Object.values(pass.outputs || {}), key) ||
            arrayIncludes(Object.values(pass.storageTextures || {}), key))
    }

    /**
     * The id an element's own textures carry: its state key when the element
     * is keyed by its `_id:`, and its node id otherwise.
     * @param {string} nodeId - The element's node id
     * @returns {string}
     */
    stateIdOf(nodeId) {
        return findOwn(this.graph?.passes, pass => pass.nodeId === nodeId)?.stateId ?? nodeId
    }

    /**
     * Set a global uniform value
     * Automatically triggers texture resizing if the parameter affects texture dimensions
     * NOTE: Does not overwrite automation configs (oscillator, midi, audio) in pass uniforms
     * @param {string} name - Uniform name
     * @param {any} value - Uniform value
     */
    setUniform(name, value) {
        if (typeof name !== 'string') return
        // Apply mobile stateSize cap for particle systems
        // This prevents OOM on mobile devices with limited GPU memory
        if ((name === 'stateSize' || name.startsWith('stateSize_node_') || name.startsWith('stateSize_id_')) && typeof value === 'number') {
            const maxStateSize = this.backend?.capabilities?.maxStateSize || 2048
            if (value > maxStateSize) {
                console.warn(`[Pipeline] Capping stateSize from ${value} to ${maxStateSize} for device compatibility`)
                value = maxStateSize
            }
        }

        // Clamp volumeSize so the 3D volume atlas (volumeSize × volumeSize²)
        // fits the device's max texture size — see clampVolumeSize(). A chain
        // a scene volume() marches is pinned instead: the volN globals are a
        // fixed size regardless of the device, so the clamp cannot help there
        // and the pin has to win.
        if (this.isVolumeSizeUniform(name) && typeof value === 'number') {
            value = this.clampVolumeSize(value)
            // An unscoped write fans out to every `_chain_N` variant below, so
            // a pin on any one chain constrains it. A scoped write reaches
            // only its own chain.
            let scopeName = name
            if (name === 'volumeSize' && !this.sceneVolumeAtlasConstraint(name)) {
                const pinned = Object.keys(this.graph?.sceneVolumeAtlasScopes || {})
                if (pinned.length > 0) scopeName = pinned[0]
            }
            value = this.applySceneVolumeAtlasConstraint(scopeName, value)
        }

        const oldValue = Object.hasOwn(this.globalUniforms, name) ? this.globalUniforms[name] : undefined
        if (name === '__proto__') {
            Object.defineProperty(this.globalUniforms, name, {
                __proto__: null,
                value,
                writable: true,
                enumerable: true,
                configurable: true
            })
        } else {
            this.globalUniforms[name] = value
        }

        // Legacy classicNoisedeck palette expansion:
        // When the 'palette' uniform is set with an integer, expand the preset
        // into the dependent vec3/int uniforms the shaders expect. The palette
        // uniform itself is written too, as the UI parameter paths write it:
        // an effect whose `palette` is an ordinary choice (filter/dither)
        // reads only that.
        if (name === 'palette' && typeof value === 'number') {
            const expanded = expandPalette(value)
            if (expanded) {
                for (const { 0: uName, 1: uValue } of ownItems(Object.entries(expanded))) {
                    this.setUniform(uName, uValue)
                }
            }
        }

        // Scoped uniforms (e.g. stateSize_node_5, volumeSize_chain_0) target
        // exactly one chain or particle pipeline; don't fan out to siblings.
        const isScopedUniform = /_node_\d+$/.test(name) || /_chain_\d+$/.test(name) || ELEMENT_SCOPED.test(name)

        // Update the uniform in all passes that reference it.
        //
        // For unscoped sizing names (zoom, volumeSize, stateSize), also fan
        // out to chain-scoped (`_chain_N`) and node-scoped (`_node_N`) variants.
        // This is the legacy "host wants to set this for the whole pipeline"
        // path used by docs viewer, MCP harness, foundry, etc., which work
        // with single-chain DSLs. For multi-chain DSLs the DSL itself supplies
        // per-chain values via the expander; callers that want to update one
        // chain at runtime should use applyStepParameterValues / _applyToPipeline,
        // which write the scoped names directly and never enter this branch.
        if (this.graph && this.graph.passes) {
            for (const pass of ownItems(this.graph.passes)) {
                if (pass.uniforms && Object.hasOwn(pass.uniforms, name)) {
                    // Don't overwrite automation configs (oscillators, midi, audio)
                    // These are set by the DSL and should take precedence over UI/defaults
                    const currentValue = pass.uniforms[name]
                    if (!this.isAutomationConfig(currentValue)) {
                        if (name === '__proto__') {
                            Object.defineProperty(pass.uniforms, name, {
                                __proto__: null,
                                value,
                                writable: true,
                                enumerable: true,
                                configurable: true
                            })
                        } else {
                            pass.uniforms[name] = value
                        }
                    }
                }
                // Shader uniforms the pass feeds from this parameter under
                // another name (uniforms: { mixAmt: "mix" }), as the UI
                // parameter paths do.
                writeUniformAliases(pass, name, name, value, {
                    shouldSkip: currentValue => this.isAutomationConfig(currentValue)
                })
                if (!isScopedUniform && pass.uniforms) {
                    for (const key of ownItems(Object.keys(pass.uniforms))) {
                        if (key.startsWith(name + '_node_') || key.startsWith(name + '_chain_') || key.startsWith(name + '_id_')) {
                            const currentValue = pass.uniforms[key]
                            if (!this.isAutomationConfig(currentValue)) {
                                pass.uniforms[key] = value
                                this.globalUniforms[key] = value
                            }
                        }
                    }
                }
            }
        }

        // An asyncInit effect (the fibers, scratches and strayHair CPU
        // overlays) draws its overlay from its params: re-run it when one of
        // them changes, as the UI parameter paths do through checkAsyncRegen.
        // checkAsyncRegen compares with the values each node's overlay was
        // drawn from, so this needs no comparison with the global value.
        if (this.graph && this.graph.passes) {
            this._regenAsyncForUniform(name)
        }

        // Check if this uniform affects any texture dimensions
        // Include both direct matches and scoped variants (e.g., stateSize_node_1)
        if (oldValue !== value && this.graph && this.graph.textures) {
            let affectsTextures = false
            for (const spec of this.graph.textures.values()) {
                if (this.dimensionReferencesParam(spec.width, name) ||
                    this.dimensionReferencesParam(spec.height, name) ||
                    (spec.depth && this.dimensionReferencesParam(spec.depth, name)) ||
                    this.dimensionReferencesScopedParam(spec.width, name) ||
                    this.dimensionReferencesScopedParam(spec.height, name) ||
                    (spec.depth && this.dimensionReferencesScopedParam(spec.depth, name))) {
                    affectsTextures = true
                    break
                }
            }

            if (affectsTextures) {
                // Chain- and node-scoped sizing values live only in pass
                // uniforms. Resolving from globalUniforms alone shrinks every
                // other scoped texture to its fallback size.
                // Pass values also take precedence in the backends: UI updates
                // can leave older sizing values cached in globalUniforms.
                this.updateParameterTextures({ ...this.globalUniforms, ...this.collectDefaultUniforms() })
            }
        }
    }

    /**
     * Broadcast a runtime update to a chain-scoped param to all other passes
     * in the same chain. The scoped variant name (e.g. 'volumeSize_chain_0')
     * uniquely identifies chain membership — any pass that has it in its
     * uniforms belongs to that chain (the expander seeds it via pipelineUniforms
     * propagation, so every pass in the chain holds a copy).
     *
     * Without this broadcast, runtime updates would leave per-pass copies
     * inconsistent, and `collectDefaultUniforms()`'s last-write-wins merge
     * would pick a stale value — causing atlas sizing to ignore the source
     * emitter's new value.
     *
     * For consumer passes that inherit the unscoped uniform from upstream
     * (`pass.inheritsVolumeSize` or `pass.inheritsStateSize`), also update the
     * unscoped value so the shader sees the new size. Downstream 3D effects and
     * downstream particle effects use this.
     */
    broadcastChainScopedParam(sourcePass, uniformName, scopedName) {
        if (!this.graph || !this.graph.passes || !sourcePass?.uniforms) return
        let value = Object.hasOwn(sourcePass.uniforms, uniformName) ? sourcePass.uniforms[uniformName] : undefined
        if (uniformName === 'volumeSize' && typeof value === 'number') {
            // Device clamp first, then the scene volume() pin — a marched
            // atlas has one legal size and the clamp cannot satisfy it.
            const resolved = this.applySceneVolumeAtlasConstraint(
                scopedName, this.clampVolumeSize(value))
            if (resolved !== value) {
                value = resolved
                // The UI paths write the raw value to the source pass before
                // broadcasting; keep the source aligned with what the chain gets.
                sourcePass.uniforms[uniformName] = resolved
                if (Object.hasOwn(sourcePass.uniforms, scopedName)) {
                    sourcePass.uniforms[scopedName] = resolved
                }
            }
            writeUniformAliases(sourcePass, uniformName, scopedName, value, {
                shouldSkip: current => this.isAutomationConfig(current)
            })
        }
        for (const otherPass of ownItems(this.graph.passes)) {
            if (otherPass === sourcePass || !otherPass.uniforms) continue
            if (!Object.hasOwn(otherPass.uniforms, scopedName)) continue
            if (uniformName === 'particleDepth') {
                // A later emitter may carry earlier scoped keys in its input
                // uniforms. Only update passes bound to this emitter.
                if (otherPass.scopedParams?.particleDepth !== scopedName) continue
                otherPass.uniforms.particleDepth = value
            } else if (uniformName === 'resetState' && otherPass.scopedParams?.particleReset === scopedName) {
                otherPass.uniforms.particleReset = value
            }
            otherPass.uniforms[scopedName] = value
            if (((uniformName === 'volumeSize' && otherPass.inheritsVolumeSize) ||
                 (uniformName === 'stateSize' && otherPass.inheritsStateSize)) &&
                Object.hasOwn(otherPass.uniforms, uniformName)) {
                otherPass.uniforms[uniformName] = value
            }
            if (uniformName === 'volumeSize') {
                writeUniformAliases(otherPass, otherPass.inheritsVolumeSize ? uniformName : null, scopedName, value, {
                    shouldSkip: current => this.isAutomationConfig(current)
                })
            }
        }
    }

    /**
     * Check if a dimension spec references a specific parameter directly.
     * Matches both `{ param: 'X' }` (used by 3D atlases, particle state) and
     * `{ screenDivide: 'X' }` (used by sim surfaces).
     * @param {number|string|object} spec - Dimension specification
     * @param {string} paramName - Parameter name to check for
     * @returns {boolean} True if the spec references the parameter
     */
    dimensionReferencesParam(spec, paramName) {
        return typeof spec === 'object' && spec !== null &&
               (spec.param === paramName || spec.screenDivide === paramName)
    }

    /**
     * Check if a dimension spec references a scoped variant of a parameter.
     * Scoped params take two forms:
     *   - `paramName_node_N` (per-particle-pipeline, e.g. stateSize_node_5)
     *   - `paramName_chain_N` (per-chain, e.g. volumeSize_chain_0, zoom_chain_0)
     *   - `paramName_id_<id>@<op>` (per element with an `_id:`, e.g. zoom_id_pond@synth.reactionDiffusion)
     * @param {number|string|object} spec - Dimension specification
     * @param {string} paramName - Base parameter name to check for
     * @returns {boolean} True if the spec references a scoped version of the parameter
     */
    dimensionReferencesScopedParam(spec, paramName) {
        if (typeof paramName !== 'string' || typeof spec !== 'object' || spec === null) return false
        const ref = (typeof spec.param === 'string') ? spec.param
                  : (typeof spec.screenDivide === 'string') ? spec.screenDivide
                  : null
        if (!ref) return false
        return ref.startsWith(paramName + '_node_') ||
               ref.startsWith(paramName + '_chain_') ||
               ref.startsWith(paramName + '_id_')
    }

    /**
     * Resolve dimension spec to actual pixel value
     * @param {number|string|object} spec - Dimension specification
     * @param {number} screenSize - Screen dimension for relative specs
     * @param {object} [uniforms] - Current uniform values for param references
     */
    resolveDimension(spec, screenSize, uniforms = {}, options = {}) {
        const uniformMap = isPlainRecord(uniforms) ? uniforms : {}
        const rawMin = isPlainRecord(options) && Object.hasOwn(options, 'min') && options.min !== undefined ? options.min : 1
        const min = Number.isFinite(rawMin) ? rawMin : 1
        const fallback = Number.isFinite(screenSize) ? Math.max(min, Math.floor(screenSize)) : min

        if (typeof spec === 'number') {
            return Number.isFinite(spec) ? Math.max(min, Math.floor(spec)) : fallback
        }

        // 'input' and 'resolution' are validator-accepted dimension keywords
        // (DIM_KEYWORDS in effect-validator.js) whose historical resolution
        // is the screen dimension; they are recognized forms, not unknown
        // fallbacks, so they add no diagnostic.
        if (spec === 'screen' || spec === 'auto' || spec === 'input' || spec === 'resolution') {
            return fallback
        }

        if (typeof spec === 'string' && spec.endsWith('%')) {
            const percent = parseDimensionPercent(spec, { allowZero: min === 0 })
            if (percent !== null) {
                const computed = screenSize * percent / 100
                return Number.isFinite(computed) ? Math.max(min, Math.floor(computed)) : fallback
            }
        }

        if (typeof spec === 'object' && spec !== null) {
            // Handle parameter reference: { param: 'volumeSize' }
            const param = spec.param
            if (param !== undefined) {
                const { multiply, power, default: computedDefault } = spec
                const paramDefault = spec.paramDefault ?? 64
                const uniformValue = typeof param === 'string' && Object.hasOwn(uniformMap, param)
                    ? uniformMap[param]
                    : undefined
                const hasTransform = multiply !== undefined || power !== undefined
                const multiplier = multiply === undefined ? 1 : toFiniteDimensionNumber(multiply)
                const exponent = power === undefined ? 1 : toFiniteDimensionNumber(power)

                // A transformed spec can provide the final dimension for a missing uniform.
                const useComputedDefault = uniformValue === undefined && hasTransform && computedDefault !== undefined
                let numeric = useComputedDefault
                    ? NaN
                    : computeParamDimension(uniformValue ?? paramDefault, multiplier, exponent)
                if (!Number.isFinite(numeric)) {
                    numeric = computedDefault === undefined
                        ? computeParamDimension(paramDefault, multiplier, exponent)
                        : toFiniteDimensionNumber(computedDefault)
                }
                return Number.isFinite(numeric) ? Math.max(min, Math.floor(numeric)) : fallback
            }

            // Handle screen-divide spec: { screenDivide: 'zoom' }
            // Resolves to screenSize / uniforms[param], for per-effect zoom scaling
            const screenDivide = spec.screenDivide
            if (screenDivide !== undefined) {
                const rawUniform = typeof screenDivide === 'string' && Object.hasOwn(uniformMap, screenDivide)
                    ? uniformMap[screenDivide]
                    : undefined
                const uniformDiv = rawUniform !== undefined && rawUniform !== null &&
                    rawUniform !== '' && typeof rawUniform !== 'boolean'
                    ? toFiniteDimensionNumber(rawUniform)
                    : NaN
                const defaultDiv = spec.default !== undefined && spec.default !== null &&
                    spec.default !== '' && typeof spec.default !== 'boolean'
                    ? toFiniteDimensionNumber(spec.default)
                    : NaN
                const divisor = Number.isFinite(uniformDiv) && uniformDiv > 0
                    ? uniformDiv
                    : Number.isFinite(defaultDiv) && defaultDiv > 0
                        ? defaultDiv
                        : 1
                const resolved = screenSize / divisor
                return Number.isFinite(resolved) ? Math.max(min, Math.round(resolved)) : fallback
            }

            // Handle scale-based spec
            if (spec.scale !== undefined) {
                const rawScaled = screenSize * toFiniteDimensionNumber(spec.scale)
                let computed = Number.isFinite(rawScaled) ? Math.floor(rawScaled) : fallback
                if (spec.clamp) {
                    if (spec.clamp.min !== undefined && Number.isFinite(spec.clamp.min)) {
                        computed = Math.max(spec.clamp.min, computed)
                    }
                    if (spec.clamp.max !== undefined && Number.isFinite(spec.clamp.max)) {
                        computed = Math.min(spec.clamp.max, computed)
                    }
                }
                return Number.isFinite(computed) ? Math.max(min, Math.floor(computed)) : fallback
            }
        }

        // Unknown dimension forms keep the historical screen-size fallback
        // (no new rejection of previously accepted input), but surface it as
        // a structured diagnostic instead of pure silence. An
        // absent spec is a default, not an unknown form.
        if (spec !== undefined && spec !== null) {
            let key = typeof spec === 'object' ? null : String(spec)
            if (key === null) {
                try {
                    key = JSON.stringify(spec)
                } catch {
                    key = '[unserializable]'
                }
            }
            if (!this._warnedDimensionFallbacks.has(key)) {
                this._warnedDimensionFallbacks.add(key)
                console.warn(`[Pipeline] Unknown dimension spec ${key}; falling back to screen size (${screenSize})`)
                this.diagnostics.add({
                    code: 'ERR_DIMENSION_FALLBACK',
                    backend: this.backend && typeof this.backend.getName === 'function'
                        ? this.backend.getName()
                        : 'unknown',
                    stage: 'dimension',
                    spec: key,
                    fallback: 'screen'
                })
            }
        }

        return fallback
    }

    _setTimeReference(time) {
        this.lastTime = time
        this._hasTimeReference = true
    }

    /**
     * Sync the internal time reference to a specific value.
     * Call this when pausing to ensure subsequent paused renders have deltaTime = 0.
     * @param {number} time - The normalized time value to sync to
     */
    syncTime(time) {
        this._setTimeReference(time)
        // A seek: the clock moves without stepping, and the state is kept.
        this.clock.seek(time)
    }

    /**
     * Attach a typed PointResource to an existing pointsEmit owner
     * in the compiled graph without mutating legacy global_xyz/vel/rgba bytes.
     * @param {object} [options]
     * @returns {PointResource}
     */
    attachPointResource(options = {}) {
        return PointResource.attachToLegacyEmitter({ ...options, pipeline: this })
    }

    /** @private */
    _registerPointResource(resource) {
        if (resource && typeof resource.id === 'string') {
            this._pointResources.set(resource.id, resource)
        }
    }

    /** @private */
    _unregisterPointResource(id) {
        this._pointResources.delete(id)
    }

    /**
     * Retrieve a registered PointResource by resource id or emitter step index.
     * @param {string|number} [idOrStep]
     * @returns {PointResource|null}
     */
    getPointResource(idOrStep) {
        if (idOrStep === undefined || idOrStep === null) {
            return this._pointResources.values().next().value ?? null
        }
        if (typeof idOrStep === 'string' && this._pointResources.has(idOrStep)) {
            return this._pointResources.get(idOrStep)
        }
        const step = parseCanonicalStepKey(idOrStep)
        if (step !== null) {
            for (const resource of this._pointResources.values()) {
                if (resource.ownerStep === step) return resource
            }
        }
        return null
    }

    /**
     * List all active PointResource instances attached to this pipeline.
     * @returns {PointResource[]}
     */
    getPointResources() {
        return snapshotMap(this._pointResources, value => value)
    }

    /**
     * Re-render read-only downstream particle consumers (such as
     * pointsBillboardRender / pointsRender) against the current frozen state
     * without advancing the simulation clock or mutating any persistent state
     * surface (global_xyz, global_vel, global_rgba, points/* behavior state,
     * consumer trail state, or other stateful passes).
     * @param {object} [options]
     * @returns {number} Executed pass count
     */
    renderFrozenPointConsumers(options = {}) {
        if (this._disposed || this.isCompiling) return 0
        const opts = options && typeof options === 'object' ? options : {}
        const time = Object.hasOwn(opts, 'time') && opts.time !== undefined ? opts.time : this.lastTime
        const targetOwnerSteps = new Set()
        const emitterStep = Object.hasOwn(opts, 'emitterStep') ? opts.emitterStep : undefined
        if (emitterStep !== undefined && emitterStep !== null) {
            const ownerStep = parseCanonicalStepKey(emitterStep)
            if (ownerStep === null) return 0
            targetOwnerSteps.add(ownerStep)
        }

        const stepStateKeys = this.graph?.stepStateKeys || {}
        const readOnlyConsumerSteps = new Set()
        const consumerTrailSurfacesByStep = new Map()

        for (const { 0: stepKey, 1: rec } of ownItems(Object.entries(stepStateKeys))) {
            if (!rec?.shared) continue
            const particleEntries = filterOwn(Object.values(rec.shared), entry => entry && entry.group === 'particles')
            if (particleEntries.length === 0) continue
            const isReadOnlyReader = everyOwn(particleEntries,
                entry => entry.role === 'reader' && entry.resourceRole === 'read'
            )
            if (!isReadOnlyReader) continue
            if (targetOwnerSteps.size > 0 && !someOwn(particleEntries, entry => targetOwnerSteps.has(entry.ownerStep))) {
                continue
            }
            const stepNum = parseCanonicalStepKey(stepKey)
            if (stepNum === null) continue
            readOnlyConsumerSteps.add(stepNum)
            const ownTrails = new Set()
            for (const virtualId of ownItems(Object.values(rec.state || {}))) {
                if (typeof virtualId !== 'string') continue
                const surfaceName = this.parseGlobalName(virtualId)
                if (surfaceName && this.surfaces.has(surfaceName)) {
                    ownTrails.add(surfaceName)
                }
            }
            consumerTrailSurfacesByStep.set(stepNum, ownTrails)
        }

        const stateKeys = this._simulation?.stateKeys ?? new Set()
        const isPersistentOutput = (outId) => {
            if (typeof outId !== 'string') return false
            const simKey = this.simulationTextureKey(outId)
            if (simKey && stateKeys.has(simKey)) return true
            if (this.graph?.textures?.get?.(outId)?.persistent === true) return true
            const globalName = this.parseGlobalName(outId)
            if (globalName) {
                if (this.keepsFinalBindings(globalName)) return true
                if (!/^o[0-7]$/.test(globalName)) return true
            }
            return false
        }

        const passes = this.graph?.passes
        const totalPasses = safeArrayLength(passes)
        const selectedPasses = []
        const trailsToPreserve = new Set()

        for (let i = 0; i < totalPasses; i++) {
            if (!Object.hasOwn(passes, i)) continue
            const pass = passes[i]
            if (!pass || typeof pass !== 'object') continue
            const outputIds = passOutputIds(pass)
            const persistentOutputs = []
            for (let j = 0; j < outputIds.length; j++) {
                if (isPersistentOutput(outputIds[j])) appendOwnArrayItem(persistentOutputs, outputIds[j])
            }
            if (persistentOutputs.length === 0) {
                appendOwnArrayItem(selectedPasses, pass)
                continue
            }

            // Only read-only particle consumer steps may execute passes that write
            // their own local trail buffer, and that trail buffer is backed up and
            // restored verbatim so no persistent state advances.
            if (!SET_HAS.call(readOnlyConsumerSteps, pass.stepIndex)) {
                continue
            }
            const allowedTrails = MAP_GET.call(consumerTrailSurfacesByStep, pass.stepIndex)
            let onlyOwnTrails = true
            for (let j = 0; j < persistentOutputs.length; j++) {
                const globalName = this.parseGlobalName(persistentOutputs[j])
                if (!globalName || !allowedTrails?.has(globalName)) {
                    onlyOwnTrails = false
                    break
                }
            }
            if (!onlyOwnTrails) {
                continue
            }
            for (let j = 0; j < persistentOutputs.length; j++) {
                const globalName = this.parseGlobalName(persistentOutputs[j])
                if (globalName) SET_ADD.call(trailsToPreserve, globalName)
            }
            appendOwnArrayItem(selectedPasses, pass)
        }

        // Preflight and back up consumer trail read textures so persistent trail
        // state is bit-identical after the frozen draw without exceeding any live
        // GPU memory budget or leaking temporary handles if a copy fails.
        const backupPlan = []
        for (const surfaceName of ownItems(trailsToPreserve)) {
            const surface = this.surfaces.get(surfaceName)
            const readTex = surface ? this.backend?.textures?.get?.(surface.read) : null
            if (!surface || !readTex) continue
            const format = readTex.format || readTex.gpuFormat || 'rgba16f'
            const backupId = `__frozen_trail_backup_${surfaceName}`
            const bytes = computeTextureBytes({
                width: readTex.width,
                height: readTex.height,
                format,
            })
            appendOwnArrayItem(backupPlan, {
                surfaceName,
                readId: surface.read,
                backupId,
                spec: {
                    width: readTex.width,
                    height: readTex.height,
                    format,
                    usage: ['render', 'sample', 'copySrc', 'copyDst'],
                },
                bytes,
            })
        }

        const budgets = new Set()
        const optBudget = Object.hasOwn(opts, 'budget') ? opts.budget : undefined
        if (optBudget && typeof optBudget.reserve === 'function') {
            budgets.add(optBudget)
        }
        if (this._pointResources && typeof this._pointResources.values === 'function') {
            for (const resource of this._pointResources.values()) {
                if (resource && !resource.disposed && resource.budget && typeof resource.budget.reserve === 'function') {
                    budgets.add(resource.budget)
                }
            }
        }

        const reservedByBudget = []
        const trailBackups = []
        let passCount = 0
        let restoreError = null
        try {
            if (backupPlan.length > 0 && budgets.size > 0) {
                const batchSeq = (this._frozenTrailBackupSeq = (this._frozenTrailBackupSeq || 0) + 1)
                for (const budget of budgets) {
                    const records = mapOwn(backupPlan, plan => ({
                        id: `${plan.backupId}_${batchSeq}`,
                        category: 'target',
                        bytes: plan.bytes,
                        owner: 'frozen_point_consumers',
                        label: `frozen-trail-backup:${plan.surfaceName}`,
                    }))
                    budget.reserve(records, 'frozen-trail-backup')
                    appendOwnArrayItem(reservedByBudget, { budget, records })
                }
            }

            for (let idx = 0; idx < backupPlan.length; idx++) {
                const plan = backupPlan[idx]
                this.backend.createTexture(plan.backupId, plan.spec)
                const createdTex = this.backend?.textures?.get?.(plan.backupId)
                const backupEntry = {
                    surfaceName: plan.surfaceName,
                    readId: plan.readId,
                    backupId: plan.backupId,
                    copied: false,
                }
                appendOwnArrayItem(trailBackups, backupEntry)
                for (const { budget, records } of ownItems(reservedByBudget)) {
                    budget.updateHandle(records[idx].id, createdTex?.handle ?? null)
                }
                this.backend.copyTexture(plan.readId, plan.backupId)
                backupEntry.copied = true
            }

            this.writeViewGlobals()
            this.updateGlobalUniforms(time, 0)
            this.frameReadTextures.clear()
            this.frameWriteTextures.clear()
            for (const { 0: name, 1: surface } of this.surfaces.entries()) {
                this.frameReadTextures.set(name, surface.read)
                this.frameWriteTextures.set(name, surface.write)
            }

            const writtenSurfaces = new Set()
            this.backend.beginFrame(this.getFrameState())
            let frameEnded = false
            try {
                for (let i = 0; i < selectedPasses.length; i++) {
                    passCount += this.executeGraphPass(selectedPasses[i], time, writtenSurfaces, true)
                }
                if (this._mipTargets.length > 0 && typeof this.backend.generateMipmaps === 'function') {
                    this.backend.generateMipmaps(this._mipTargets)
                }
                this.backend.endFrame()
                frameEnded = true
            } finally {
                if (!frameEnded) this._abortBackendFrame()
            }

            // Publish only non-persistent display surfaces (e.g. o0); never swap persistent state or trail bindings.
            const names = []
            SET_FOR_EACH.call(writtenSurfaces, name => appendOwnArrayItem(names, name))
            for (let i = 0; i < names.length; i++) {
                const surfaceName = names[i]
                if (trailsToPreserve.has(surfaceName) || this.keepsFinalBindings(surfaceName) || !/^o[0-7]$/.test(surfaceName)) {
                    writtenSurfaces.delete(surfaceName)
                }
            }
            this._writtenSurfaces = writtenSurfaces
            this.presentRenderSurface(Object.hasOwn(opts, 'presentationTimestamp') ? opts.presentationTimestamp : undefined)
            this.publishWrittenSurfaces()
            this._writtenSurfaces = null
            this.lastPassCount = passCount
        } finally {
            for (const { readId, backupId, copied } of ownItems(trailBackups)) {
                try {
                    if (copied && this.backend?.textures?.has?.(backupId) && this.backend?.textures?.has?.(readId)) {
                        this.backend.copyTexture(backupId, readId)
                    }
                } catch (err) {
                    if (!restoreError) restoreError = err
                } finally {
                    try {
                        this.backend?.destroyTexture?.(backupId)
                    } catch {
                        // Best-effort cleanup of temporary trail backup.
                    }
                }
            }
            for (const { budget, records } of ownItems(reservedByBudget)) {
                budget.releaseMany(mapOwn(records, r => r.id))
            }
        }
        if (restoreError) {
            throw restoreError
        }
        return passCount
    }

    /**
     * Execute a single frame.
     * Skips rendering if compilation is in progress to avoid race conditions
     * where passes reference programs that haven't been compiled yet.
     */
    render(time = 0, presentationTimestamp) {
        // Skip rendering if disposed or compilation is in progress
        // This prevents ERR_PROGRAM_NOT_FOUND errors when the graph has been
        // updated but programs haven't finished compiling yet
        if (this._disposed || this.isCompiling) {
            return
        }

        // A frame that renders whole while a split frame waits for its scene
        // ends that split first, so it starts from the frame-start bindings
        // and the split frame cannot finish over it (see renderAfterScene()).
        this.cancelSceneSplit()
        if (requiresSceneSequence(this.graph)) return

        // A graph with simulation state runs on the fixed-step clock. A graph
        // without it renders exactly as before the clock.
        if (this.hasSimulation) {
            this.advance(time)
            this.draw(presentationTimestamp)
            return
        }

        this._openFrame(time)
        const passes = this.graph?.passes || []
        let passCount
        try {
            passCount = this._runFramePasses(0, passes.length, time)
        } catch (error) {
            this._abortBackendFrame()
            throw error
        }
        this._closeFrame(presentationTimestamp, passCount)
    }

    // Read the side published by the scene split. Storage order keeps +Y
    // and particle slot indices intact, including negative float coordinates.
    async readScatterSurface(name, limit) {
        const id = this.surfaces.get(name)?.read
        const texture = this.backend.textures.get(id)
        if (!texture) return undefined
        const { width, height } = texture
        if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
            width < 1 || height < 1 || width * height > limit) {
            throw new RangeError(`scatter() source ${name} exceeds the cell budget`)
        }
        return readRawRgbaTexture(this.backend, id)
    }

    /**
     * The index of a scene program's first pass that composites the scene
     * image: the first pass of the scene's chain, which is where the scene
     * renders in program order. The passes before it are the earlier chains'.
     * For a graph without a scene image it is the number of passes.
     * @returns {number}
     */
    sceneStartIndex() {
        const passes = this.graph?.passes || []
        const length = Math.max(0, safeArrayLength(passes))
        for (let i = 0; i < length; i++) {
            if (Object.hasOwn(passes, i) && arrayIncludes(Object.values(passes[i].inputs || {}), SCENE_COLOR_TEXTURE)) return i
        }
        return length
    }

    // Keep each marked output's committed read texture out of the write
    // rotation. With several writes, alternate a spare and the normal write
    // target, ending on the normal target so presentation owns the swap.
    _prepareSceneHistory(draws, passes) {
        const history = sceneHistoryWriters(draws, passes)
        if (!history) return null
        const textures = this.backend.textures
        for (const { 0: name, 1: entry } of history) {
            const surface = this.surfaces.get(name)
            const read = textures.get(surface?.read)
            const write = textures.get(surface?.write)
            if (!read || !write || read === write || read.is3D || read.mipmaps ||
                write.width !== read.width || write.height !== read.height || write.format !== read.format) {
                throw new RangeError(`Missing or incompatible writer for previous(${name})`)
            }
            Object.assign(entry, { surface, read, write, readId: surface.read, writeId: surface.write })
        }
        for (const { 0: name, 1: entry } of history) {
            const { surface, read, readId } = entry
            const saved = (surface.sceneHistory ??= { graph: this.graph })
            if (saved.committed !== read) {
                this.backend.clearTexture(readId)
                saved.committed = read
            }
            if (entry.remaining === 1) continue
            const id = saved.spare ?? `__scene_history_${name}`
            if (!saved.spare && textures.has(id)) throw new Error(`Texture already in use for previous(${name})`)
            const spec = { width: read.width, height: read.height, format: read.format,
                usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage'] }
            if (!textures.has(id)) this.backend.createTexture(id, spec)
            else if (!this._textureMatchesSpec(textures.get(id), spec)) this.recreateTexturePreserving(id, spec)
            saved.spare = id
            entry.spare = textures.get(id)
            if (!entry.spare || entry.spare === read || entry.spare === entry.write) {
                throw new Error(`Invalid spare for previous(${name})`)
            }
        }
        return history
    }

    /**
     * Draw ordered scenes in one non-simulation frame. Each draw owns the
     * shared scene image until its consumer passes finish. A draw can return
     * false if its renderer lost the context or replaced this pipeline.
     * @internal
     * @returns {Promise<boolean>} Whether this sequence presented its frame
     */
    async renderSceneSequence(time, sceneDraws, drawScene, presentationTimestamp) {
        if (this._disposed || this.isCompiling || this.hasSimulation) return false
        const drawCount = safeArrayLength(sceneDraws)
        if (drawCount < 2) return false
        const passes = this.graph?.passes
        const graphDraws = this.graph?.sceneDraws
        if (!passes || (graphDraws && graphDraws !== sceneDraws)) return false
        // A draw can yield while its program changes. Keep the validated
        // boundaries so a shorter list cannot turn a partial frame into a final one.
        const sequence = []
        let previous = -1
        for (let i = 0; i < drawCount; i++) {
            const draw = Object.hasOwn(sceneDraws, i) ? sceneDraws[i] : undefined
            const passIndex = draw?.passIndex
            if (!Number.isInteger(passIndex) || passIndex <= previous || passIndex >= passes.length) {
                throw new RangeError('Scene draws must start at increasing pass indices')
            }
            appendOwnArrayItem(sequence, { draw, passIndex })
            previous = passIndex
        }
        this.cancelSceneSplit()
        const history = this._prepareSceneHistory(sceneDraws, passes)
        this._openFrame(time)
        let split = this._runToScene(0, sequence[0].passIndex, time, 0, history)
        const matches = ({ draw, passIndex }, i) => Object.hasOwn(sceneDraws, i) && sceneDraws[i] === draw && draw.passIndex === passIndex
        const current = () => {
            if (this._sceneSplit !== split || this._disposed || this.isCompiling ||
                this.graph !== split.graph || this.graph.passes !== split.passes ||
                this.graph.sceneDraws !== graphDraws || sceneDraws.length !== sequence.length) return false
            if (history) {
                const textures = this.backend.textures
                for (const { 0: name, 1: entry } of history) {
                    if (this.surfaces.get(name) !== entry.surface || textures.get(entry.readId) !== entry.read ||
                        textures.get(entry.writeId) !== entry.write ||
                        (entry.spare && textures.get(entry.surface.sceneHistory?.spare) !== entry.spare)) return false
                }
            }
            return true
        }
        const previousSurface = name => current() ? history?.get(name)?.readId : undefined
        try {
            for (let i = 0; i < sequence.length; i++) {
                const entry = sequence[i]
                if (!current() || !matches(entry, i)) return false
                if (await drawScene(entry.draw, previousSurface) === false || !current() || !matches(entry, i)) return false
                const next = i + 1 < sequence.length ? sequence[i + 1] : undefined
                if (!next) {
                    if (!everyOwn(sequence, matches)) return false
                    const presented = this._finishSceneSplit(split, presentationTimestamp)
                    if (presented && history) {
                        for (const entry of history.values()) entry.surface.sceneHistory.committed = entry.write
                    }
                    return presented
                }
                if (!matches(next, i + 1)) return false
                // Restore the frame-start bindings before resuming. The frame
                // maps retain all writes so far, including repeated writes.
                this.cancelSceneSplit(split)
                this._resumeSceneFrame()
                split = this._runToScene(split.sceneStart, next.passIndex, time, split.passCount, history)
            }
        } finally {
            this.cancelSceneSplit(split)
        }
    }

    /**
     * Render the passes that come before a scene program's scene, in program
     * order, and let the scene read what they wrote: a surface that one of
     * them wrote has that write as its read buffer until renderAfterScene().
     * A surface that only a later chain writes keeps the previous frame's.
     * For a program without simulation state; one with it splits its render
     * with advance(), endSceneSplit() and draw().
     *
     * One split is open at a time. A split still open is ended first, as
     * cancelSceneSplit() ends it, and so is one that a whole render() starts
     * over. If a pass throws, the backend frame is closed, no surface changes
     * its bindings and no split is open.
     * @param {number} time - Normalized loop time
     * @param {number} [firstPass] - First expanded scene draw boundary
     * @returns {?object} The split, which renderAfterScene() and
     *   cancelSceneSplit() take, or null when none began
     */
    renderBeforeScene(time, firstPass, history) {
        if (this._disposed) return null
        this.cancelSceneSplit()
        if (this.isCompiling || requiresSceneSequence(this.graph)) return null
        this._openFrame(time)
        return this._runToScene(0, firstPass ?? this.sceneStartIndex(), time, 0, history)
    }

    _runToScene(start, sceneStart, time, passCount, history) {
        const passes = this.graph?.passes || []
        try {
            passCount += this._runFramePasses(start, sceneStart, time, history)
            this.backend.endFrame()
        } catch (error) {
            this._abortBackendFrame()
            throw error
        }
        // Publish this frame's writes so far, and keep the frame-start
        // bindings so the frame ends as an unsplit render does.
        const frameStart = new Map()
        for (const { 0: name, 1: surface } of this.surfaces.entries()) {
            const written = this.frameReadTextures.get(name)
            if (written && written !== surface.read) {
                frameStart.set(name, { surface, read: surface.read, write: surface.write })
                surface.read = written
                surface.write = this.frameWriteTextures.get(name) ?? surface.write
            }
        }
        this._sceneSplit = { graph: this.graph, time, sceneStart, passCount, frameStart, passes, history }
        return this._sceneSplit
    }

    _resumeSceneFrame() {
        // A renderer that holds the view context set it to the scene image's
        // view since the frame opened, so write it again, as draw() does.
        this.writeViewGlobals()
        this.backend.beginFrame(this.getFrameState())
    }

    /**
     * Render the scene program's passes from the scene's chain on, close the
     * frame and present it. The scene image these passes composite was drawn
     * after renderBeforeScene().
     *
     * A split that has ended (a whole render(), another renderBeforeScene()
     * or cancelSceneSplit() since) does not finish: nothing renders, and the
     * caller renders the frame whole instead.
     * @param {object} [split] - The split renderBeforeScene() returned; when
     *   given, only that split finishes
     * @param {number} [presentationTimestamp]
     * @returns {boolean} Whether the frame was rendered and presented
     */
    renderAfterScene(split, presentationTimestamp) {
        // Only the ordered draw loop can finish its last scene and commit history.
        if (requiresSceneSequence(this._sceneSplit?.graph)) return false
        return this._finishSceneSplit(split, presentationTimestamp)
    }

    _finishSceneSplit(split, presentationTimestamp) {
        if (this._disposed || !this._sceneSplit || (split && split !== this._sceneSplit)) return false
        const open = this.cancelSceneSplit()
        if (this.isCompiling) return false
        // A recompile during the scene render replaced the graph: render the
        // new graph whole at this time.
        if (this.graph !== open.graph) {
            if (requiresSceneSequence(this.graph)) return false
            this.render(open.time, presentationTimestamp)
            return true
        }
        this._resumeSceneFrame()
        let passCount
        try {
            passCount = open.passCount + this._runFramePasses(open.sceneStart, open.passes.length, open.time, open.history)
        } catch (err) {
            this._abortBackendFrame()
            throw err
        }
        this._closeFrame(presentationTimestamp, passCount)
        return true
    }

    /**
     * End a split that renderBeforeScene() began without rendering the rest
     * of its frame: every surface gets its frame-start bindings back, so the
     * next frame starts where this one did. renderAfterScene() calls it first.
     * A surface that a recompile replaced since keeps its new bindings.
     * @param {object} [split] - When given, only that split ends
     * @returns {?object} The split that was ended, or null
     */
    cancelSceneSplit(split) {
        if (split && split !== this._sceneSplit) return null
        const open = this._sceneSplit
        this._sceneSplit = null
        for (const { 0: name, 1: bindings } of ownItems(open?.frameStart ?? [])) {
            if (this.surfaces.get(name) === bindings.surface) {
                bindings.surface.read = bindings.read
                bindings.surface.write = bindings.write
            }
        }
        return open
    }

    /**
     * Open a frame without simulation state: the time, the global uniforms,
     * the lifecycle hooks, the frame's surface bindings and the backend frame.
     * @private
     * @param {number} time - Normalized loop time
     */
    _openFrame(time) {
        // Normalized time wraps once per loop.
        let deltaTime = this._hasTimeReference ? time - this.lastTime : 0
        if (deltaTime < 0) deltaTime += 1
        this._setTimeReference(time)

        // Update global uniforms
        this.updateGlobalUniforms(time, deltaTime)

        // Production lifecycle hooks: per-effect onUpdate, and the
        // uniforms each hook returns are bound over the pass uniforms below.
        this._invokeUpdateHooks(time, deltaTime)

        // Initialize per-frame surface bindings so within-frame reads see fresh writes
        // Clear and reuse Maps to avoid per-frame allocation
        this.frameReadTextures.clear()
        this.frameWriteTextures.clear()
        for (const { 0: name, 1: surface } of this.surfaces.entries()) {
            this.frameReadTextures.set(name, surface.read)
            this.frameWriteTextures.set(name, surface.write)  // Start by writing to write buffer
        }

        // Begin frame
        this.backend.beginFrame(this.getFrameState())
        try {
            this._flushPendingAsyncUploads()
        } catch (error) {
            this._abortBackendFrame()
            throw error
        }
    }

    /**
     * Execute the graph's passes from `start` up to `end`.
     * @private
     * @returns {number} The number of pass executions
     */
    _runFramePasses(start, end, time, history) {
        let passCount = 0
        const passes = this.graph?.passes || []
        try {
            for (let i = start; i < end; i++) {
                if (!Object.hasOwn(passes, i)) continue
                passCount += this.executeGraphPass(passes[i], time, undefined, false, history)
            }
        } catch (loopErr) {
            console.error(`[Pipeline.render] LOOP ERROR: ${formatPipelineError(loopErr)}`)
            throw loopErr
        }
        return passCount
    }

    /**
     * Close a frame without simulation state: mipmaps, the backend frame,
     * presentation and the surface swap.
     * @private
     */
    _closeFrame(presentationTimestamp, passCount) {
        let frameEnded = false
        try {
            // Regenerate mip chains of mipmapped textures from their level-0
            // contents written by this frame's passes.
            if (this._mipTargets.length > 0 && typeof this.backend.generateMipmaps === 'function') {
                this.backend.generateMipmaps(this._mipTargets)
            }

            // End frame
            this.backend.endFrame()

            frameEnded = true
        } finally {
            if (!frameEnded) this._abortBackendFrame()
        }

        this.presentRenderSurface(presentationTimestamp)

        // Swap double buffers for global surfaces
        this.swapBuffers()

        // Store pass count for this frame
        this.lastPassCount = passCount

        this.frameIndex++
    }

    /**
     * A trail stores screen coordinates. Reject it once when its projection
     * changes, without resetting particles or suppressing deposits at the new
     * view. A frozen redraw borrows the trail and restores it, so it must
     * leave the corresponding view untouched too.
     */
    _particleTrailCut(pass, time, frozen) {
        let prior = this._particleTrailViews.get(pass)
        if (!prior) {
            // Only the deposit programs need viewMode on the point renderer.
            const deposit = findOwn(this.graph.passes, p => p.nodeId === pass.nodeId && p.uniforms?.viewMode !== undefined)
            if (!deposit) return false
            prior = { deposit, matrix: new Float64Array(16), mode: undefined }
            this._particleTrailViews.set(pass, prior)
        }
        const depositUniforms = this.resolvePassUniforms(prior.deposit, time).uniforms
        const mode = depositUniforms.viewMode
        const depth = Number(depositUniforms.particleDepth ?? 0) > 0
        const reset = Boolean(depositUniforms.particleReset)
        const g = this.globalUniforms
        const lens = mode === 2 ? g.viewTanHalfFov : g.viewOrthoHeight
        let changed = prior.mode !== mode || prior.depth !== depth || (!prior.reset && reset)
        if (mode !== 0) {
            changed ||= prior.lens !== lens || prior.aspect !== g.aspect
            for (let i = 0; i < 16 && !changed; i++) changed = prior.matrix[i] !== g.viewMatrix[i]
        }
        const cut = prior.mode !== undefined && changed
        if (!frozen && (changed || prior.reset !== reset)) {
            prior.mode = mode
            prior.depth = depth
            prior.reset = reset
            prior.lens = lens
            prior.aspect = g.aspect
            if (mode !== 0) prior.matrix.set(g.viewMatrix)
        }
        return cut
    }

    _abortBackendFrame() {
        // A discarded command buffer can contain the only write to a field.
        this._privateFields = null
        this.backend?.abortFrame?.()
    }

    // A fixed scenery target is constant only when its compiled program
    // reads no uniforms other than its private texture inputs.
    _staticSceneryProgram(program, inputs) {
        if (program.uniforms && !program.uniformBlocks?.length) {
            const sampler = this.backend.gl?.SAMPLER_2D
            return everyOwn(Object.keys(program.uniforms), key => sampler !== undefined &&
                Object.hasOwn(inputs, key) && program.uniforms[key].type === sampler)
        }
        return !program.isCompute && Array.isArray(program.bindings) && everyOwn(program.bindings,
            b => b.type === 'sampler' || (b.type === 'texture' && Object.hasOwn(inputs, b.name)))
    }

    // Material relief and fixed scenery maps survive between frames only
    // in a private texture with a single writer.
    _reusePrivateField(original, pass, scenery) {
        const id = ownProp(pass.outputs, scenery ? 'color' : 'fragColor')
        if (!id || !isPlainRecord(pass.inputs) || !isPlainRecord(pass.uniforms)) return false
        const spec = this.graph.textures?.get(id)
        if (scenery && (!Number.isInteger(spec?.width) || !Number.isInteger(spec.height) || spec.mipmaps)) return false
        const texture = this.backend.textures?.get(id)
        const program = this.backend.programs?.get(pass.program)
        if (this._privateFields?.graph !== this.graph) {
            this._privateFields = { graph: this.graph, fields: new Map() }
        }
        const cache = this._privateFields
        if (scenery && !(cache.scenery ??= this._canScalePreview())) return false
        const fields = cache.fields
        let entry = fields.get(id)
        if (!texture || !program || this._fullResolution || this._textureAliases.has(id)) {
            fields.delete(id)
            return false
        }
        if (!entry || entry.pass !== original || entry.texture !== texture || entry.program !== program) {
            fields.delete(id)
            if (scenery && !this._staticSceneryProgram(program, pass.inputs)) return false
            if (!spec || parseGlobalName(id) || pass.blend || pass.viewport ||
                pass.drawMode || pass.conditions || pass.repeat || pass.storageBuffers || pass.storageTextures ||
                Object.keys(pass.outputs).length !== 1 || this._isTextureRecordReferencedElsewhere(texture, id) ||
                someOwn(this.graph.passes, other => other !== original && arrayIncludes(passOutputIds(other), id))) return false

            entry = { pass: original, texture, program, frame: -1 }
            if (scenery) {
                entry.inputs = { ...pass.inputs }
            } else {
                if (Object.keys(pass.inputs).length) return false
                // The graph copies lighting and lens controls onto the field
                // pass too. Only the compiled bindings affect the relief.
                let names
                if (program.uniforms && !program.uniformBlocks?.length) {
                    names = Object.keys(program.uniforms)
                } else if (Array.isArray(program.bindings) && everyOwn(program.bindings, b => b.type === 'uniform')) {
                    names = mapOwn(program.bindings, b => b.name)
                }
                if (!names?.length) return false
                entry.names = names
                entry.values = new Float64Array(names.length + 16)
            }
            fields.set(id, entry)
        }

        // Do not reuse an in-flight write within the same frame.
        let same = entry.frame >= 0 && entry.frame < this.frameIndex
        if (scenery) {
            // Only a chain validated in draw order in this frame qualifies.
            // Any changed or missing producer forces every consumer to redraw.
            same &&= entry.seen === this.frameIndex - 1
            for (const key of ownItems(Object.keys(entry.inputs))) {
                const src = ownProp(pass.inputs, key)
                const producer = fields.get(src)
                if (src !== entry.inputs[key] || producer?.seen !== this.frameIndex || producer.frame === this.frameIndex) same = false
                entry.inputs[key] = src
            }
            entry.seen = this.frameIndex
            if (!same) entry.frame = this.frameIndex
            return same
        }

        let index = 0
        for (let i = 0; i < entry.names.length; i++) {
            const key = entry.names[i]
            const value = Object.hasOwn(pass.uniforms, key) ? pass.uniforms[key] : ownProp(this.globalUniforms, key)
            const size = key === 'viewMatrix' ? 16 : key === 'fullResolution' ? 2 : 1
            for (let j = 0; j < size; j++) {
                const component = size === 1 ? value : value?.[j]
                if (!Number.isFinite(component)) {
                    entry.frame = -1
                    return false
                }
                if (!Object.is(entry.values[index], component)) same = false
                entry.values[index++] = component
            }
        }
        if (!same) entry.frame = this.frameIndex
        return same
    }

    /**
     * Run one graph pass at a loop time: resolve its uniforms and viewport,
     * apply its conditions and repeat count, and execute it.
     * @param {object} originalPass - A pass of the graph
     * @param {number} time - Loop time for the pass's uniforms
     * @param {Set<string>} [writtenSurfaces] - Collects the global surfaces it writes
     * @param {boolean} [frozen] - Preserve the view of a backed-up particle trail
     * @returns {number} The number of pass executions
     */
    executeGraphPass(originalPass, time, writtenSurfaces, frozen = false, history) {
        // Resolve authored viewport specs before the
        // oscillator proxy is built so the proxy can carry the
        // cached resolved box; re-resolve after uniform
        // resolution so param-driven viewports track the
        // frame's uniform values.
        if (originalPass.viewport !== undefined) {
            this.resolvePassViewport(originalPass)
        }
        let pass = this.resolvePassUniforms(originalPass, time)
        const preview = this.previewSize
        if (preview?.nativePasses?.has(originalPass)) {
            pass = {
                ...pass,
                uniforms: {
                    ...pass.uniforms,
                    resolution: preview.nativeSize, fullResolution: preview.nativeSize, renderScale: 1,
                },
            }
            if (originalPass.effectFunc === 'texture') pass.samplerTypes = { u_sampler: 'default' }
        } else if (originalPass.program === 'blit' && preview && !preview.nativeTargets?.has(originalPass.inputs?.src) &&
            originalPass.outputs?.color === 'global_' + this.graph.renderSurface) {
            pass = { ...pass, samplerTypes: { srcSampler: 'default' } }
        }
        if (originalPass.motionWeight) bindPointMotion(originalPass, pass.uniforms)
        if (originalPass.viewport !== undefined) {
            this.resolvePassViewport(pass, originalPass)
        }
        // Bind onUpdate-returned uniforms. Fallback
        // semantics: a returned uniform binds only when the pass
        // does not already resolve that key, so authored and
        // step-provided values keep priority. Rare: only effects
        // with an onUpdate hook that returned uniforms contribute.
        if (this._hasRuntimeUniforms && pass.effectKey !== undefined) {
            const runtimeUniforms = this._runtimeUniforms.get(pass.effectKey)
            if (runtimeUniforms) {
                pass = this._withRuntimeUniforms(pass, runtimeUniforms)
            }
        }
        if (!isLegacy1xEdition(this.graph) && originalPass.effectNamespace === 'render' && RADIAN_ROTATION_RENDERERS.has(originalPass.effectFunc)) {
            pass = this._withRotationRadians(pass)
        }
        // Check pass conditions
        if (this.shouldSkipPass(pass)) {
            return 0
        }

        const namespace = ownProp(pass, 'effectNamespace')
        if ((namespace === 'scenery' || (namespace === 'materials' && ownProp(pass, 'name') === 'field')) &&
            this._reusePrivateField(originalPass, pass, namespace === 'scenery')) return 0

        if ((pass.effectKey === 'render.pointsRender' || pass.effectKey === 'render.pointsBillboardRender') &&
            pass.inputs?.trailTex && pass.outputs?.fragColor === pass.inputs.trailTex &&
            !isLegacy1xEdition(this.graph) && this._particleTrailCut(originalPass, time, frozen)) {
            pass = { ...pass, uniforms: { ...pass.uniforms, intensity: 0 } }
        }

        // Determine iteration count (repeat N times per frame)
        const repeatCount = this.resolveRepeatCount(pass)
        const protectedWrites = history && filterOwn(mapOwn(passOutputIds(pass), id => this.parseGlobalName(id)),
            name => history.has(name))

        let count = 0
        for (let iter = 0; iter < repeatCount; iter++) {
            // Execute pass
            try {
                const state = this.getFrameState()
                if (protectedWrites) {
                    for (const name of ownItems(protectedWrites)) {
                        const entry = history.get(name)
                        if (entry.remaining < 1) throw new RangeError(`Unexpected write to previous(${name})`)
                        state.writeSurfaces[name] = entry.remaining-- % 2 ? entry.writeId : entry.surface.sceneHistory.spare
                    }
                }
                this.backend.executePass(pass, state)
                count++
                this.updateFrameSurfaceBindings(pass, state)
                if (protectedWrites) {
                    for (const name of ownItems(protectedWrites)) {
                        const entry = history.get(name)
                        if (!entry.remaining) this.frameWriteTextures.set(name, entry.readId)
                    }
                }
            } catch (err) {
                console.error(`[Pipeline.render] ERROR executing pass ${pass.id}: ${formatPipelineError(err)}`)
                throw err
            }

            // Adopt this iteration's frame-local ping-pong bindings into
            // the cross-frame surface record (frame-local maps remain
            // the source of truth -- see adoptIterationBindings() doc).
            if (repeatCount > 1) {
                this.adoptIterationBindings(pass, history)
                // A fresh solver initializes only its first iteration.
                if (iter === 0 && pass.uniforms?.resetState && (this._stepResets?.has(originalPass) ||
                    Object.hasOwn(pass.uniforms, 'layoutMode'))) {
                    pass = { ...pass, uniforms: { ...pass.uniforms, resetState: false } }
                }
            }
        }
        if (writtenSurfaces && count > 0) {
            for (const id of ownItems(passOutputIds(pass))) {
                const name = this.parseGlobalName(id)
                if (name) writtenSurfaces.add(name)
            }
        }
        return count
    }

    /**
     * Submit the render surface to the sinks: the canvas and frame export.
     * Uses the explicit render() directive's surface.
     * @param {number} [presentationTimestamp]
     */
    presentRenderSurface(presentationTimestamp) {
        const renderSurfaceName = this.graph?.renderSurface
        if (renderSurfaceName) {
            const renderSurface = this.surfaces.get(renderSurfaceName)
            if (renderSurface) {
                const presentId = this.frameReadTextures?.get(renderSurfaceName) ?? renderSurface.read
                if (presentationTimestamp === undefined) {
                    presentationTimestamp = typeof performance !== 'undefined' && typeof performance.now === 'function'
                        ? performance.now()
                        : Date.now()
                }
                this.sinkManager.submit(presentId, presentationTimestamp)
            }
        }
    }

    /**
     * Whether this pipeline uses paced multi-step WebGPU submissions.
     * WebGL2 never paces; only WebGPU simulation graphs with queue completion
     * tracking pace multi-step catch-up frames.
     * @returns {boolean}
     */
    usesPacedWebGPUSteps() {
        return Boolean(
            this.hasSimulation &&
            this._simulation &&
            this.backend?.getName?.() === 'WebGPU' &&
            typeof this.backend?.waitForSubmittedWork === 'function' &&
            typeof this.backend?.queue?.onSubmittedWorkDone === 'function'
        )
    }

    /**
     * Prepare per-render simulation state, clock advancement, and surface maps.
     * @private
     * @param {number} time
     * @returns {object|null}
     */
    _prepareAdvance(time) {
        if (this._disposed || this.isCompiling) return null
        const simulation = this._simulation
        const result = this.clock.advance(time, { stopped: !this._loopRunning })
        this._setTimeReference(time)
        this.lastClockResult = result

        // Once a render: the global uniforms (and the MIDI note grid) and the
        // lifecycle hooks, at the render time.
        this.updateGlobalUniforms(time, result.deltaTime)
        this._invokeUpdateHooks(time, result.deltaTime)

        this.frameReadTextures.clear()
        this.frameWriteTextures.clear()
        for (const { 0: name, 1: surface } of this.surfaces.entries()) {
            this.frameReadTextures.set(name, surface.read)
            this.frameWriteTextures.set(name, surface.write)
        }
        // A start has no previous step or render to swap from.
        if (result.start) {
            this._stepSurfaceStart = null
            this._drawSurfaceStart = null
        }
        this._drawSurfaceStart = this.swapPhaseSurfaces(simulation.drawSurfaces, this._drawSurfaceStart)
        this._writtenSurfaces = new Set()
        this._passCount = 0
        this._advancedGraph = this.graph
        this._frameOpen = true

        const passes = this.graph?.passes || []
        const stepSize = this.clock.stepSize
        const firstFrame = this.clock.stepsSinceStart - result.steps.length
        return { simulation, result, passes, stepSize, firstFrame, time }
    }

    /** A steady grid only needs its initial and final samples. */
    _rebuildsParticleGrid(plan) {
        const draw = plan.simulation.particleDraw
        const emitter = draw?.gridEmitter?.uniforms
        return emitter?.attrition === 0 && !emitter.resetState && draw.gridFadeSteps === 0 &&
            draw.decay.uniforms.intensity === 0
    }

    /** Pulse a position edit for a single simulation tick, even during catch-up. */
    _runSimulationStep(plan, step, index) {
        const owners = this._pendingReseeds
        if (!owners) return this._executeSimulationStep(plan, step, index)
        this._pendingReseeds = null
        const resets = this._stepResets = new Map()
        for (const pass of ownItems(plan.passes)) {
            if (!pass.effectKey || owners.get(pass.stateId ?? pass.nodeId) !== pass.effectKey) continue
            if (!pass.uniforms || !Object.hasOwn(pass.uniforms, 'resetState') || pass.uniforms.resetState) continue
            resets.set(pass, pass.uniforms.resetState)
            pass.uniforms.resetState = true
        }
        try {
            this._executeSimulationStep(plan, step, index)
        } finally {
            this._stepResets = null
            resets.forEach((value, pass) => {
                pass.uniforms.resetState = value
                const key = pass.scopedParams?.resetState
                if (key && pass.outputs?.outXYZ) {
                    pass.uniforms[key] = value
                    this.broadcastChainScopedParam(pass, 'resetState', key)
                    // Consecutive paused edits have no intervening tick to
                    // observe the falling edge of the emitter reset.
                    for (const draw of ownItems(plan.passes)) {
                        const view = this._particleTrailViews.get(draw)
                        if (view?.deposit.scopedParams?.particleReset === key) view.reset = false
                    }
                }
            })
        }
    }

    /** @private Execute one simulation step's passes. */
    _executeSimulationStep(plan, step, index) {
        this._stepSurfaceStart = this.swapPhaseSurfaces(plan.simulation.stepSurfaces, this._stepSurfaceStart)
        const stepTime = this.clock.stepTime(step)
        const g = this.globalUniforms
        g.time = stepTime
        g.deltaTime = plan.stepSize
        g.frame = plan.firstFrame + index
        let end = plan.passes.length
        const draw = plan.simulation.particleDraw
        // WebGPU can yield between ticks. Once we skip a trail image, hold
        // zero persistence through this draw even if a slider moves meanwhile.
        if (index === 0) {
            plan.drawOnce = draw && plan.result.steps.length > 1 && draw.decay.uniforms.intensity === 0
            plan.rebuildGrid = plan.drawOnce && this._rebuildsParticleGrid(plan)
        }
        if (plan.drawOnce && index < plan.result.steps.length - 1) {
            // Keep the first tick to initialize resized or newly born slots.
            // Live, automated and nonzero attrition require every emitter tick.
            if (index > 0 && plan.rebuildGrid) return
            end = draw.first
        }
        // After attrition stops, dim slots still need each tick to recover.
        // Bound the tail by the emitter's range so live fade edits stay valid.
        if (draw?.gridEmitter) {
            const emitter = draw.gridEmitter.uniforms
            if (emitter.attrition !== 0) draw.gridFadeSteps = draw.maxGridFadeSteps
            else if (emitter.fadeIn === 0 || emitter.resetState) draw.gridFadeSteps = 0
            else if (draw.gridFadeSteps > 0) draw.gridFadeSteps--
        }
        for (let i = 0; i < end; i++) {
            if (!plan.simulation.stepPasses.has(i) || !Object.hasOwn(plan.passes, i)) continue
            let pass = plan.passes[i]
            // Host reset buttons pulse resetState directly on passes. Sample
            // the owner on the simulation tick, including the release edge.
            const resetKey = pass.scopedParams?.resetState
            if (resetKey && pass.outputs?.outXYZ && pass.uniforms[resetKey] !== pass.uniforms.resetState) {
                pass.uniforms[resetKey] = pass.uniforms.resetState
                this.broadcastChainScopedParam(pass, 'resetState', resetKey)
            }
            if (plan.drawOnce && pass === draw.decay && pass.uniforms.intensity !== 0) {
                Object.assign(draw.pinnedDecay.uniforms, pass.uniforms)
                draw.pinnedDecay.uniforms.intensity = 0
                pass = draw.pinnedDecay
            }
            this._passCount += this.executeGraphPass(pass, stepTime, this._writtenSurfaces)
        }
    }

    /** @private Execute non-scene draw passes after simulation steps complete. */
    _runSimulationDrawPasses(plan) {
        const g = this.globalUniforms
        g.time = plan.time
        g.deltaTime = plan.result.deltaTime
        g.frame = this.frameIndex
        for (let i = 0; i < plan.passes.length; i++) {
            if (!Object.hasOwn(plan.passes, i) || plan.simulation.stepPasses.has(i) || plan.simulation.sceneDrawPasses.has(i)) continue
            this._passCount += this.executeGraphPass(plan.passes[i], plan.time, this._writtenSurfaces)
        }
    }

    _abortSimulationFrame(loopErr, frameOpenOnBackend = true) {
        this._frameOpen = false
        this._writtenSurfaces = null
        if (frameOpenOnBackend) {
            try {
                this._abortBackendFrame()
            } catch (abortErr) {
                console.error(`[Pipeline.render] FRAME ABORT ERROR: ${formatPipelineError(abortErr)}`)
            }
        }
        console.error(`[Pipeline.render] LOOP ERROR: ${formatPipelineError(loopErr)}`)
    }

    /**
     * Advance the simulation to loop time `time`: run each due grid step's
     * step passes, at the step's time, with deltaTime = 1 / N and frame = the
     * steps since the last start. Then run the draw passes that do not depend
     * on a scene image. The frame stays open for draw().
     *
     * A host that renders a scene between them calls advance(), then
     * endSceneSplit() and its scene render, then draw(). render() calls
     * advance() and draw().
     * @param {number} time - Loop time in [0, 1)
     */
    advance(time) {
        const plan = this._prepareAdvance(time)
        if (!plan) return
        this.backend.beginFrame(this.getFrameState())
        try {
            this._flushPendingAsyncUploads()
            forEachOwn(plan.result.steps, (step, index) => {
                this._runSimulationStep(plan, step, index)
            })
            // Draw passes see the render time and the time since the previous render.
            this._runSimulationDrawPasses(plan)
        } catch (loopErr) {
            this._abortSimulationFrame(loopErr)
            throw loopErr
        }
    }

    /**
     * Advance the simulation like `advance(time)`, pacing multi-step catch-up
     * on WebGPU so each step submits in its own command buffer and waits for
     * GPU completion before submitting the next step. Single-step frames and
     * WebGL2 execute synchronously on the exact same submission path and return
     * `null` (no Promise suspension).
     * @param {number} time - Loop time in [0, 1)
     * @returns {Promise<void>|null}
     */
    advancePaced(time) {
        const plan = this._prepareAdvance(time)
        if (!plan) return null
        if (!this.usesPacedWebGPUSteps() || plan.result.steps.length <= 1) {
            this.backend.beginFrame(this.getFrameState())
            try {
                this._flushPendingAsyncUploads()
                forEachOwn(plan.result.steps, (step, index) => {
                    this._runSimulationStep(plan, step, index)
                })
                this._runSimulationDrawPasses(plan)
            } catch (loopErr) {
                this._abortSimulationFrame(loopErr)
                throw loopErr
            }
            return null
        }
        return this._runPacedSteps(plan)
    }

    /** @private Submit one simulation step per command buffer on WebGPU. */
    async _runPacedSteps(plan) {
        const steps = plan.result.steps
        const graph = this.graph
        const maxInFlight = 2
        const inFlight = []
        let frameOpenOnBackend = false
        try {
            // For deeper catch-up bursts, start on an idle queue so total
            // in-flight work stays strictly bounded at maxInFlight steps.
            // Count submitted buffers. A history-free replacement grid
            // submits only its initial and final samples, like two ticks.
            if (steps.length > maxInFlight && !this._rebuildsParticleGrid(plan)) {
                await this.backend.waitForSubmittedWork()
            }
            const stepCount = safeArrayLength(steps)
            for (let index = 0; index < stepCount; index++) {
                if (!Object.hasOwn(steps, index)) continue
                // Advance the clock and buffer bindings for a dead grid tick
                // without queuing an empty command buffer and a GPU fence.
                if (plan.rebuildGrid && index > 0 && index < steps.length - 1) {
                    this._runSimulationStep(plan, steps[index], index)
                    continue
                }
                if (inFlight.length >= maxInFlight) {
                    const oldest = inFlight[0]
                    for (let i = 1; i < inFlight.length; i++) defineOwnIndex(inFlight, i - 1, inFlight[i])
                    inFlight.length--
                    await oldest
                }
                if (this._disposed || this.backend?.isContextLost || this.graph !== graph) {
                    this._frameOpen = false
                    this._writtenSurfaces = null
                    return
                }
                this.backend.beginFrame(this.getFrameState())
                frameOpenOnBackend = true
                if (index === 0) this._flushPendingAsyncUploads()
                this._runSimulationStep(plan, steps[index], index)
                if (index < steps.length - 1) {
                    this.backend.endFrame()
                    frameOpenOnBackend = false
                    const done = this.backend.waitForSubmittedWork()
                    done.catch(() => {})
                    appendOwnArrayItem(inFlight, done)
                } else {
                    this._runSimulationDrawPasses(plan)
                }
            }
        } catch (loopErr) {
            this._abortSimulationFrame(loopErr, frameOpenOnBackend)
            throw loopErr
        }
    }

    /**
     * Render one frame, using `advancePaced()` on multi-step WebGPU simulation
     * frames so `draw()`, presentation, and surface publication wait until all
     * steps complete. Returns `null` when completed synchronously.
     * @param {number} [time=0]
     * @param {number} [presentationTimestamp]
     * @param {object} [options]
     * @param {boolean} [options.drainAfterDraw=true] - Await final queue completion after draw()
     * @returns {Promise<void>|null}
     */
    renderPaced(time = 0, presentationTimestamp, options) {
        const opts = options && typeof options === 'object' ? options : {}
        const drainAfterDraw = Object.hasOwn(opts, 'drainAfterDraw') && opts.drainAfterDraw !== undefined ? opts.drainAfterDraw : true
        if (this._disposed || this.isCompiling) return null
        this.cancelSceneSplit()
        if (requiresSceneSequence(this.graph)) return null
        if (!this.hasSimulation) {
            this.render(time, presentationTimestamp)
            return null
        }
        const paced = this.advancePaced(time)
        if (!paced) {
            this.draw(presentationTimestamp)
            return null
        }
        const graph = this.graph
        const backend = this.backend
        const done = (async () => {
            await paced
            if (this._disposed || backend?.isContextLost || this.graph !== graph) return
            this.draw(presentationTimestamp)
            if (drainAfterDraw) {
                await backend.waitForSubmittedWork()
            }
        })()
        backend?.trackPendingFrameWork?.(done)
        return done
    }

    /**
     * Close the frame that advance() opened and publish the surfaces it wrote,
     * so a scene render that samples pipeline surfaces reads this render's
     * state. draw() then opens a new frame for the draw passes that depend on
     * the scene image.
     */
    endSceneSplit() {
        if (!this._frameOpen) return
        this.backend.endFrame()
        this._frameOpen = false
        this.publishWrittenSurfaces()
    }

    /**
     * Run the draw passes that depend on a scene image, close the frame,
     * present, and publish the surfaces this render wrote.
     * @param {number} [presentationTimestamp]
     */
    draw(presentationTimestamp) {
        if (this._disposed || this.isCompiling || !this._writtenSurfaces) return
        // A recompile between advance() and draw(), for example during a scene
        // render, replaced the graph: render the new graph whole at this time.
        if (this.graph !== this._advancedGraph) {
            if (this._frameOpen) {
                this.backend.endFrame()
                this._frameOpen = false
            }
            this._writtenSurfaces = null
            this.render(this.lastTime, presentationTimestamp)
            return
        }
        const simulation = this._simulation
        const passes = this.graph?.passes || []
        // These passes composite the scene image, which was drawn after
        // advance() wrote the globals. A renderer that holds the view context
        // has set it to that image's view since, so write it again.
        this.writeViewGlobals()
        if (simulation.sceneDrawPasses.size > 0) {
            if (!this._frameOpen) {
                this.backend.beginFrame(this.getFrameState())
                this._frameOpen = true
            }
            try {
                for (const i of ownItems(simulation.sceneDrawPasses)) {
                    if (!Object.hasOwn(passes, i)) continue
                    this._passCount += this.executeGraphPass(passes[i], this.lastTime, this._writtenSurfaces)
                }
            } catch (loopErr) {
                this._abortSimulationFrame(loopErr)
                throw loopErr
            }
        }
        if (!this._frameOpen) {
            this.backend.beginFrame(this.getFrameState())
            this._frameOpen = true
        }
        let frameEnded = false
        try {
            if (this._mipTargets.length > 0 && typeof this.backend.generateMipmaps === 'function') {
                this.backend.generateMipmaps(this._mipTargets)
            }
            this.backend.endFrame()
            frameEnded = true
        } finally {
            if (!frameEnded) this._abortBackendFrame()
            this._frameOpen = false
        }

        this.presentRenderSurface(presentationTimestamp)
        this.publishWrittenSurfaces()
        for (const surface of this.surfaces.values()) surface.currentFrame = this.frameIndex

        this.lastPassCount = this._passCount
        this._writtenSurfaces = null
        this.frameIndex++
    }

    /**
     * After a simulation render, a surface that a pass wrote takes the
     * frame's final bindings, so its read buffer is its last write; a surface
     * that no pass wrote keeps its bindings.
     */
    publishWrittenSurfaces() {
        for (const name of ownItems(this._writtenSurfaces || [])) {
            const surface = this.surfaces.get(name)
            const finalRead = this.frameReadTextures.get(name)
            const finalWrite = this.frameWriteTextures.get(name)
            if (surface && finalRead && finalWrite) {
                surface.read = finalRead
                surface.write = finalWrite
            }
        }
    }

    /**
     * Update global uniforms (time, resolution, etc.)
     * Mutates existing object to avoid per-frame allocation
     */
    updateGlobalUniforms(time, deltaTime, refreshMidi = true) {
        const size = this.previewSize || this
        const g = this.globalUniforms
        const safeWidth = (typeof size.width === 'number' && Number.isFinite(size.width) && size.width > 0) ? size.width : 1
        const safeHeight = (typeof size.height === 'number' && Number.isFinite(size.height) && size.height > 0) ? size.height : 1
        const rawAspect = safeWidth / safeHeight
        const aspectValue = (Number.isFinite(rawAspect) && rawAspect > 0) ? rawAspect : 1.0
        // Update time-varying uniforms in place
        g.time = time
        g.deltaTime = deltaTime
        g.frame = this.frameIndex
        // Reuse or create resolution array
        if (!g.resolution) {
            g.resolution = [size.width, size.height]
        } else {
            writeCoordinate(g.resolution, 0, size.width)
            writeCoordinate(g.resolution, 1, size.height)
        }
        // Tile region uniforms for tiled large-resolution export
        // Defaults (tileOffset=0, fullResolution=resolution) are no-ops
        if (!g.tileOffset) {
            g.tileOffset = [0, 0]
        }
        if (!g.fullResolution) {
            g.fullResolution = [size.width, size.height]
        }
        writeCoordinate(g.tileOffset, 0, this._tileOffset ? coordinate(this._tileOffset, 0, 0) : 0)
        writeCoordinate(g.tileOffset, 1, this._tileOffset ? coordinate(this._tileOffset, 1, 0) : 0)
        if (this._fullResolution) {
            const tileW = coordinate(this._fullResolution, 0, size.width)
            writeCoordinate(g.fullResolution, 0, tileW)
            const tileH = coordinate(this._fullResolution, 1, size.height)
            writeCoordinate(g.fullResolution, 1, tileH)
            const fullW = (typeof tileW === 'number' && Number.isFinite(tileW) && tileW > 0)
                ? tileW : safeWidth
            const fullH = (typeof tileH === 'number' && Number.isFinite(tileH) && tileH > 0)
                ? tileH : safeHeight
            // When tiling, aspect ratio uses full image dimensions
            const rawFullAspect = fullW / fullH
            const fullAspect = (Number.isFinite(rawFullAspect) && rawFullAspect > 0) ? rawFullAspect : 1.0
            const fullAspectInv = 1.0 / fullAspect
            const invW = 1.0 / fullW
            const invH = 1.0 / fullH
            g.aspect = fullAspect
            g.aspectRatio = fullAspect
            // Correctly-rounded reciprocal of the aspect, used by rotate2D's
            // final rescale so neither backend evaluates an in-shader
            // division there (Dawn lowers divisions to approximate
            // reciprocal multiplies; ANGLE divides correctly).
            g.aspectInv = Number.isFinite(fullAspectInv) ? fullAspectInv : 1.0
            // Correctly-rounded per-component reciprocals. Both shader mains
            // multiply by this instead of dividing: Dawn's relaxed math lowers
            // a vec2 division to an approximate reciprocal multiply while
            // ANGLE divides correctly, and the 1-2 ulp uv difference flips
            // sampler taps. A multiply of identical values is deterministic.
            g.invFullResolution = [
                Number.isFinite(invW) ? invW : 0,
                Number.isFinite(invH) ? invH : 0,
            ]
        } else {
            writeCoordinate(g.fullResolution, 0, size.width)
            writeCoordinate(g.fullResolution, 1, size.height)
            const aspectInv = 1.0 / aspectValue
            const invW = 1.0 / safeWidth
            const invH = 1.0 / safeHeight
            g.aspect = aspectValue
            g.aspectRatio = aspectValue
            g.aspectInv = Number.isFinite(aspectInv) ? aspectInv : 1.0
            g.invFullResolution = [
                Number.isFinite(invW) ? invW : 0,
                Number.isFinite(invH) ? invH : 0,
            ]
        }
        g.renderScale = this.previewSize ? size.width / this.width : (this._renderScale || 1.0)

        // Audio data (128 float arrays, 0-1)
        if (this.externalState.audio?.waveform) {
            g.audioWaveform = this.externalState.audio.waveform
        }
        if (this.externalState.audio?.spectrum) {
            g.audioSpectrum = this.externalState.audio.spectrum
        }

        // MIDI note grid (128x16 RGBA float texture)
        if (this.externalState.midi) {
            if (refreshMidi) {
                this.externalState.midi.updateNoteGrid()
                this.backend.uploadDataTexture('midiNoteGrid', this.externalState.midi.noteGrid, 128, 16)
            }
            g.midiClockCount = this.externalState.midi.clockCount
        } else if (refreshMidi && this._needsMidiNoteGrid) {
            if (!this._emptyNoteGrid) this._emptyNoteGrid = new Float32Array(128 * 16 * 4)
            this.backend.uploadDataTexture('midiNoteGrid', this._emptyNoteGrid, 128, 16)
        }
        g.midiClockCount = g.midiClockCount || 0

        // The view globals, written last: a WebGPU program with no parsed
        // uniform layout packs the record in key order (packUniforms), so new
        // keys go after every existing one and leave their offsets as they
        // were. The tile region applies to every view, so a tiled frame's
        // projection is the tile's sub-frustum, as the scene's is. A renderer
        // that draws a scene over this context holds it and sets the frame's
        // view itself (ViewContext.hold): the pipeline then writes that view
        // rather than latching one of its own.
        if (!this.viewContext.held) this.viewContext.latch(size.width, size.height, this._tileRegion)
        this.writeViewGlobals()
    }

    /**
     * Write the view context's current view into the global uniforms, as the
     * view globals (VIEW_GLOBALS), without latching it.
     */
    writeViewGlobals() {
        this.viewContext.writeGlobals(this.globalUniforms, this.backend?.getName?.() === 'WebGPU' ? 'webgpu' : 'webgl2')
    }

    /**
     * Resolve automation values (oscillators, MIDI, audio) in a uniform value.
     * If the value is an automation configuration, evaluate it and scale by consumer range.
     * @param {any} value - The uniform value (may be an automation config)
     * @param {number} time - Current time in seconds
     * @param {Object} [paramSpec] - Consumer parameter range { min, max }
     * @param {boolean} [resolveFrameFunction] - Whether the value can change without reallocating textures
     * @returns {any} The resolved value
     */
    resolveUniformValue(value, time, paramSpec, resolveFrameFunction = true) {
        if (isBoundVector(value)) {
            // Each bound component selects within its own component's range;
            // number components pass through. A new array each frame: the
            // compiled vector keeps its descriptors for later frames and seeks.
            return mapOwn(value, (component, index) => isAutomationValue(component)
                ? evaluateAutomation(component, time, componentRange(paramSpec, index), this.externalState)
                : component)
        }
        const isFrameFunction = resolveFrameFunction && isRuntimeIntegerFunction(value, paramSpec, this.graph)
        if (!isFrameFunction && !isAutomationValue(value)) return value
        // `time` is already normalized 0..1 by CanvasRenderer. Recursive
        // evaluation uses the same absolute time, so seeking and export remain
        // independent of frame order.
        const resolved = isFrameFunction ? value.fn(this.globalUniforms)
            : evaluateAutomation(value, time, paramSpec, this.externalState)
        if (paramSpec?.type === 'int') {
            if (isLegacy1xEdition(this.graph)) {
                return paramSpec.legacyRound ? Math.round(resolved) : resolved
            }
            const coerced = coerceDiscreteInt(resolved, { min: paramSpec.min, max: paramSpec.max }, isFrameFunction)
            if (!coerced.ok) {
                throw new RangeError(`Automation value for integer parameter must be finite and within |round(value)| < 2^24 (got ${formatValue(resolved)})`)
            }
            return coerced.value
        }
        return resolved
    }

    /**
     * Resolve pass automation for the current frame. Each animated pass
     * reuses its own result so another pass cannot overwrite its bindings.
     * @param {Object} pass - The pass definition
     * @param {number} time - Current time in seconds
     * @returns {Object} Pass or proxy with resolved uniforms
     */
    resolvePassUniforms(pass, time) {
        if (!pass || typeof pass !== 'object') return null
        if (!pass.uniforms) return pass

        let proxy = null
        for (const name in pass.uniforms) {
            if (!Object.hasOwn(pass.uniforms, name)) continue
            const value = pass.uniforms[name]
            const spec = pass.uniformSpecs?.[name]
            // Texture sizing uses scoped defaults at allocation. Evaluating a
            // sizing function here would give passes a size the texture does
            // not have, including downstream passes that inherit the size.
            const sizesTexture = (pass.scopedParams && Object.hasOwn(pass.scopedParams, name)) ||
                (name === 'stateSize' && pass.inheritsStateSize) ||
                (name === 'volumeSize' && pass.inheritsVolumeSize)
            const resolved = this.resolveUniformValue(value, time, spec, !sizesTexture)
            if (resolved === value) continue

            if (!proxy) {
                proxy = this._animatedPasses.get(pass)
                if (!proxy) {
                    proxy = Object.create(null)
                    proxy.uniforms = Object.create(null)
                    this._animatedPasses.set(pass, proxy)
                }
                // Preserve the complete pass, including hook identity and
                // dispatch metadata, without mutating the graph's uniforms.
                refreshPassFields(proxy, pass, 'uniforms')
                refreshPassFields(proxy.uniforms, pass.uniforms)
            }
            proxy.uniforms[name] = resolved
        }
        return proxy ?? pass
    }

    /**
     * Check if a pass should be skipped based on conditions
     */
    shouldSkipPass(pass) {
        if (!pass || typeof pass !== 'object' || !pass.conditions || typeof pass.conditions !== 'object') return false

        const { skipIf, runIf } = pass.conditions
        const passUniforms = pass.uniforms && typeof pass.uniforms === 'object' ? pass.uniforms : null
        const globalUniforms = this.globalUniforms && typeof this.globalUniforms === 'object' ? this.globalUniforms : null
        const readUniform = (name) => {
            if (passUniforms && Object.hasOwn(passUniforms, name)) {
                const passVal = passUniforms[name]
                if (passVal !== undefined && passVal !== null) return passVal
            }
            if (globalUniforms && Object.hasOwn(globalUniforms, name)) {
                return globalUniforms[name]
            }
            return undefined
        }

        // Check skipIf conditions - skip if ANY condition matches
        if (Array.isArray(skipIf)) {
            for (const condition of ownItems(skipIf)) {
                if (!condition || typeof condition !== 'object') continue
                const value = readUniform(condition.uniform)
                if (value === condition.equals) {
                    return true
                }
            }
        }

        // Check runIf conditions - skip if ANY condition doesn't match
        if (Array.isArray(runIf)) {
            let shouldRun = true
            for (const condition of ownItems(runIf)) {
                if (!condition || typeof condition !== 'object') continue
                const value = readUniform(condition.uniform)
                if (value !== condition.equals) {
                    shouldRun = false
                    break
                }
            }
            if (!shouldRun) {
                return true
            }
        }

        return false
    }

    /**
     * Resolve the repeat count for a pass.
     * Supports static values or uniform-driven iteration counts.
     * @param {Object} pass - The pass definition
     * @returns {number} - Number of times to execute the pass
     */
    resolveRepeatCount(pass) {
        if (!pass || !pass.repeat) return 1

        // If repeat is a number, use it directly
        if (typeof pass.repeat === 'number') {
            return Number.isFinite(pass.repeat) ? Math.max(1, Math.floor(pass.repeat)) : 1
        }

        // If repeat is a string, treat it as a uniform name
        if (typeof pass.repeat === 'string') {
            const globalVal = this.globalUniforms && Object.hasOwn(this.globalUniforms, pass.repeat)
                ? this.globalUniforms[pass.repeat]
                : undefined
            const passVal = pass.uniforms && Object.hasOwn(pass.uniforms, pass.repeat)
                ? pass.uniforms[pass.repeat]
                : undefined
            const value = passVal ?? globalVal
            if (typeof value === 'number' && Number.isFinite(value)) {
                return Math.max(1, Math.floor(value))
            }
        }

        return 1
    }

    /**
     * Resolve an authored pass viewport spec to backend {x, y, w, h} numbers.
     * The authored spec accepts the same dimension grammar as
     * texture sizes (numbers, 'screen', percentages, {param}/{screenDivide}/
     * {scale, clamp} forms) on the x/y/w/h/width/height keys. Resolution is
     * cached per pass: the reusable box is mutated in place each frame so
     * param-driven viewports track uniform changes without per-frame
     * allocation. The authored spec stays queryable on `pass.viewport`; the
     * resolved numbers land on `pass.viewportResolved`, which the backends
     * prefer over the raw spec.
     * @param {Object} pass - Pass providing the uniforms for resolution (the
     *   oscillator-resolved proxy when applicable)
     * @param {Object} [cacheHolder] - Object carrying the cached resolution
     *   (the original compiled pass; defaults to `pass`)
     */
    resolvePassViewport(pass, cacheHolder = pass) {
        const spec = cacheHolder.viewport
        if (!spec || typeof spec !== 'object') return

        const isNumericBox = Number.isFinite(spec.x) && spec.x >= 0 && Number.isFinite(spec.y) && spec.y >= 0 &&
            Number.isFinite(spec.w) && spec.w > 0 && Number.isFinite(spec.h) && spec.h > 0
        if (cacheHolder._viewportSpecSource !== spec || isNumericBox !== (cacheHolder._viewportBox === null)) {
            Object.defineProperty(cacheHolder, '_viewportSpecSource', { __proto__: null, value: spec, enumerable: false, configurable: true, writable: true })
            const box = isNumericBox ? null : { x: 0, y: 0, w: 0, h: 0 }
            Object.defineProperty(cacheHolder, '_viewportBox', { __proto__: null, value: box, enumerable: false, configurable: true, writable: true })
        }

        if (isNumericBox) {
            cacheHolder.viewportResolved = spec
            if (pass !== cacheHolder) pass.viewportResolved = spec
            return
        }

        const box = cacheHolder._viewportBox
        const uniforms = pass.uniforms || {}
        box.x = this.resolveDimension(spec.x ?? 0, this.width, uniforms, { min: 0 })
        box.y = this.resolveDimension(spec.y ?? 0, this.height, uniforms, { min: 0 })
        const widthSpec = spec.w ?? spec.width
        const heightSpec = spec.h ?? spec.height
        box.w = widthSpec !== undefined ? this.resolveDimension(widthSpec, this.width, uniforms) : this.width
        box.h = heightSpec !== undefined ? this.resolveDimension(heightSpec, this.height, uniforms) : this.height
        cacheHolder.viewportResolved = box
        if (pass !== cacheHolder) pass.viewportResolved = box
    }

    /**
     * Adopt a repeated pass's frame-local ping-pong bindings into the
     * cross-frame surface record. Frame-local maps (frameReadTextures/
     * frameWriteTextures) are the source of truth -- updateFrameSurfaceBindings()
     * has already advanced them for this iteration; this mirrors those bindings
     * into this.surfaces so end-of-frame persistence and the surface.read/write
     * fallback stay consistent between iterations of a repeated pass. Do NOT
     * recompute the swap from this.surfaces here: a preceding non-repeat pass
     * (e.g. a seed pass) advances only the frame-local maps, so this.surfaces
     * can be stale when this first runs, and re-deriving from it would clobber
     * the correct binding.
     * @param {Object} pass - The pass that just executed
     */
    adoptIterationBindings(pass, history) {
        for (const outputName of ownItems(passOutputIds(pass))) {

            // Only affects global surfaces (not feedback surfaces)
            const globalName = this.parseGlobalName(outputName)
            if (!globalName || history?.has(globalName)) continue

            const surface = this.surfaces.get(globalName)
            if (!surface) continue

            // updateFrameSurfaceBindings() runs after every pass and has already
            // advanced this frame's within-frame ping-pong bindings
            // (frameReadTextures/frameWriteTextures) for this surface. Mirror
            // those frame-local bindings into the cross-frame surface record so
            // end-of-frame persistence and the surface.read/write fallback stay
            // consistent. Recomputing the swap from surface.read/write here would
            // desync whenever a preceding non-repeat pass (e.g. a seed pass)
            // advanced only the frame-local maps -- the stale surface record
            // would then clobber the correct read binding on the first iteration.
            const frameRead = this.frameReadTextures?.get(globalName)
            const frameWrite = this.frameWriteTextures?.get(globalName)
            if (frameRead !== undefined) surface.read = frameRead
            if (frameWrite !== undefined) surface.write = frameWrite
        }
    }

    /**
     * Swap double-buffered surfaces at end of frame.
     *
     * For state surfaces (xyz, vel, rgba, trail), graph feedback surfaces, and
     * surfaces explicitly marked persistent,
     * persist the frame's final read/write bindings so the next frame reads
     * the latest write even when an intervening update pass was skipped.
     *
     * For display surfaces (o0-o7), we swap so the next frame renders fresh.
     */
    swapBuffers() {
        for (const { 0: name, 1: surface } of this.surfaces.entries()) {
            surface.currentFrame = this.frameIndex

            if (this.keepsFinalBindings(name)) {
                // State surfaces: persist the frame's final bindings
                const finalRead = this.frameReadTextures?.get(name)
                const finalWrite = this.frameWriteTextures?.get(name)

                if (finalRead && finalWrite) {
                    surface.read = finalRead
                    surface.write = finalWrite
                }
            } else {
                // Display surfaces: normal swap
                const temp = surface.read
                surface.read = surface.write
                surface.write = temp
            }
        }
    }

    /**
     * Whether a surface keeps its final bindings at the end of a frame:
     * a state surface, a feedback surface or a persistent texture. swapBuffers()
     * swaps the frame-start bindings of every other surface.
     * @param {string} name - Surface name
     * @returns {boolean}
     */
    keepsFinalBindings(name) {
        return isStateSurfaceName(name) || this._feedbackSurfaces?.has(name) === true ||
            this.graph?.textures?.get?.(`global_${name}`)?.persistent === true
    }

    /**
     * Give each surface that is not state the bindings swapBuffers() gives it
     * after a frame: the bindings it started the previous step or render with,
     * swapped. So, as before the clock, a pass that blends onto a surface after
     * a clear of it draws on the buffer the previous step cleared, not on the
     * buffer of its last write. A render publishes its final bindings
     * (publishWrittenSurfaces()), and this swap applies only to the frame
     * bindings of the next step or render, so draw passes and readers after a
     * render still see the last write. Returns the start bindings of this
     * step or render for the next call.
     * @param {Set<string>} names - Global surfaces this kind of pass writes
     * @param {Map<string, {read: string, write: string}>|null} previous - Start bindings of the previous step or render
     * @returns {Map<string, {read: string, write: string}>}
     */
    swapPhaseSurfaces(names, previous) {
        const start = new Map()
        for (const name of ownItems(names)) {
            if (this.keepsFinalBindings(name)) continue
            const prior = previous?.get(name)
            const read = this.frameReadTextures.get(name)
            const write = this.frameWriteTextures.get(name)
            // Only the same two buffers: a recreated surface starts over.
            if (prior && ((read === prior.read && write === prior.write) ||
                (read === prior.write && write === prior.read))) {
                this.frameReadTextures.set(name, prior.write)
                this.frameWriteTextures.set(name, prior.read)
            }
            const startRead = this.frameReadTextures.get(name)
            const startWrite = this.frameWriteTextures.get(name)
            if (startRead && startWrite) start.set(name, { read: startRead, write: startWrite })
        }
        return start
    }

    /**
     * Get current frame state
     * Reuses pre-allocated objects to minimize per-frame allocations
     */
    getFrameState() {
        const state = this._frameState
        const surfaceMap = state.surfaces
        const writeSurfaceMap = state.writeSurfaces

        // Clear previous frame's surface entries by setting to undefined
        // (delete causes hidden class deoptimization)
        const oldSurfaceKeys = this._surfaceKeys
        const oldWriteSurfaceKeys = this._writeSurfaceKeys
        for (let i = 0; i < oldSurfaceKeys.length; i++) {
            surfaceMap[oldSurfaceKeys[i]] = undefined
        }
        for (let i = 0; i < oldWriteSurfaceKeys.length; i++) {
            writeSurfaceMap[oldWriteSurfaceKeys[i]] = undefined
        }
        // Reset key arrays (reuse same arrays)
        oldSurfaceKeys.length = 0
        oldWriteSurfaceKeys.length = 0

        // Build surfaces map with current read textures
        for (const { 0: name, 1: surface } of this.surfaces.entries()) {
            const readTextureId = this.frameReadTextures.get(name) ?? surface.read
            const tex = this.backend.textures.get(readTextureId)
            if (tex) {
                surfaceMap[name] = tex
                appendOwnArrayItem(oldSurfaceKeys, name)
            }
            // Use the frame's write target (set at frame start, doesn't change during frame)
            // This ensures multiple passes writing to the same surface all write to the same buffer
            const writeTarget = this.frameWriteTextures.get(name) ?? surface.write
            writeSurfaceMap[name] = writeTarget
            appendOwnArrayItem(oldWriteSurfaceKeys, name)
        }

        // Update scalar state fields
        state.frameIndex = this.frameIndex
        state.time = this.lastTime
        state.globalUniforms = this.globalUniforms
        state.graph = this.graph
        state.screenWidth = this.width
        state.screenHeight = this.height

        return state
    }

    /**
     * Get the output texture for a surface
     * @param {string} surfaceName - Surface name (defaults to graph.renderSurface)
     */
    getOutput(surfaceName) {
        const name = surfaceName || this.graph?.renderSurface
        if (!name) return null
        const surface = this.surfaces.get(name)
        if (!surface) return null

        return this.backend.textures.get(surface.read)
    }

    /**
     * Clear a surface to transparent black.
     * Used to clear surfaces when chains are deleted.
     * @param {string} surfaceName - Surface name (e.g., 'o0', 'o1')
     */
    clearSurface(surfaceName) {
        if (!surfaceName) return

        const surface = this.surfaces.get(surfaceName)
        if (!surface) return

        // Clear both read and write textures to ensure no stale data
        if (this.backend.clearTexture) {
            this.backend.clearTexture(surface.read)
            this.backend.clearTexture(surface.write)
        }
    }

    /**
     * Update frame-local surface bindings after a pass writes to a global surface.
     * This implements within-frame ping-pong: after a pass writes to a surface,
     * subsequent passes will read from that write buffer, and write to the other buffer.
     */
    updateFrameSurfaceBindings(pass, state) {
        for (const outputName of ownItems(passOutputIds(pass))) {

            // Handle global surface writes (both global_ and globalName patterns)
            const surfaceName = this.parseGlobalName(outputName)
            if (surfaceName) {
                if (!this.frameReadTextures || !this.frameWriteTextures) continue

                const writeId = state.writeSurfaces?.[surfaceName]
                if (!writeId) continue

                // Get the current read texture (will become the new write target)
                const currentReadId = this.frameReadTextures.get(surfaceName)

                // Subsequent passes in this frame should sample the freshly written texture
                this.frameReadTextures.set(surfaceName, writeId)

                // And write to the buffer we were just reading from (ping-pong)
                if (currentReadId) {
                    this.frameWriteTextures.set(surfaceName, currentReadId)
                }
            }
        }
    }

    /**
     * Dispose of all pipeline resources.
     * @param {object} [options]
     * @param {boolean} [options.loseContext=false] - Ask the backend to lose its context after cleanup
     * @param {boolean} [options.backendLost=false] - Skip unsafe GPU cleanup when the backend is already lost
     */
    dispose(options = {}) {
        const opts = options && typeof options === 'object' ? options : {}
        if (this._disposed) return
        this._disposed = true

        const rawLoseContext = Object.hasOwn(opts, 'loseContext') ? opts.loseContext : undefined
        const loseContext = rawLoseContext === undefined ? false : rawLoseContext
        const rawBackendLost = Object.hasOwn(opts, 'backendLost') ? opts.backendLost : undefined
        const backendLost = rawBackendLost === undefined ? false : rawBackendLost
        let firstError

        const captureError = (error) => {
            if (!firstError) firstError = error
        }

        // Production lifecycle hooks: every managed effect's
        // onDestroy runs before backend teardown; hook errors join the
        // existing dispose error path instead of masking cleanup.
        const destroyedInstances = new Set()
        if (this._lifecycleEffects && this._lifecycleEffects.size > 0) {
            for (const effectDef of this._lifecycleEffects.values()) {
                if (destroyedInstances.has(effectDef)) continue
                destroyedInstances.add(effectDef)
                if (!hasLifecycleHook(effectDef, 'onDestroy')) continue
                try {
                    effectDef.onDestroy()
                } catch (error) {
                    captureError(error)
                }
            }
            this._lifecycleEffects.clear()
        }
        if (this._scopedInstances && this._scopedInstances.size > 0) {
            for (const scopedInst of this._scopedInstances) {
                if (destroyedInstances.has(scopedInst)) continue
                destroyedInstances.add(scopedInst)
                if (!hasLifecycleHook(scopedInst, 'onDestroy')) continue
                try {
                    scopedInst.onDestroy()
                } catch (error) {
                    captureError(error)
                }
            }
            this._scopedInstances.clear()
        }
        this._acceptedScopedInstances?.clear?.()
        this._initLifecycleDone?.clear?.()

        // Cancel all async renders, and end every node's lifetime
        for (const cancel of this._asyncRenders.values()) {
            try {
                cancel()
            } catch (error) {
                captureError(error)
            }
        }
        this._asyncRenders.clear()
        for (const lifetime of this._asyncLifetimes?.values() ?? []) {
            try {
                lifetime.abort()
            } catch (error) {
                captureError(error)
            }
        }
        this._asyncLifetimes?.clear()
        this._pendingAsyncUploads?.clear()

        // Pending debounced regens would fire _startAsyncInit after dispose —
        // a full CPU worm trace whose uploads all no-op on the dead backend.
        if (this._asyncDebounceTimers) {
            for (const timer of this._asyncDebounceTimers.values()) clearTimeout(timer)
            this._asyncDebounceTimers.clear()
        }

        if (this._pointResources) {
            const resources = snapshotMap(this._pointResources, resource => resource)
            for (let i = 0; i < resources.length; i++) {
                const resource = resources[i]
                try {
                    resource.dispose({ backendLost })
                } catch (error) {
                    captureError(error)
                }
            }
            this._pointResources.clear()
        }

        try {
            this.sinkManager.close(backendLost ? { backendLost: true } : undefined)
        } catch (error) {
            captureError(error)
        }

        if (!backendLost) {
            // Every texture the pipeline owns is registered with the backend:
            // global surfaces (including mesh positions/normals/uvs triplets),
            // graph textures, and runtime-managed textures such as MIDI grids,
            // media inputs, and async-init uploads. A single sweep of the backend
            // texture registry destroys each one exactly once.
            if (this.backend?.textures) {
                const destroyedRecords = new Set()
                const textureIds = snapshotMap(this.backend.textures, (_, id) => id)
                for (let i = 0; i < textureIds.length; i++) {
                    const texId = textureIds[i]
                    try {
                        this._releaseTextureOrAlias(texId, destroyedRecords)
                    } catch (error) {
                        captureError(error)
                    }
                }
            }

            // Release the remaining backend resources — programs, buffers,
            // samplers, depth attachments, and context. Textures are already
            // gone, so skip the backend's own texture sweep.
            if (this.backend && typeof this.backend.destroy === 'function') {
                try {
                    this.backend.destroy({ skipTextures: true, loseContext })
                } catch (error) {
                    captureError(error)
                }
            }
        } else if (typeof this.backend?.releaseColorOutput === 'function') {
            // A lost backend is not destroyed, but it stops following the display.
            try {
                this.backend.releaseColorOutput()
            } catch (error) {
                captureError(error)
            }
        }

        this.surfaces.clear()

        // Clear references
        this.graph = null
        this._privateFields = null
        this.frameReadTextures = null
        this.frameWriteTextures = null
        this.globalUniforms = {}
        this.backend = null

        if (firstError) throw firstError
    }
}

/**
 * Create a pipeline with the appropriate backend
 * @param {object} graph - Compiled shader graph
 * @param {object} options - Options
 * @param {HTMLCanvasElement} options.canvas - Canvas element
 * @param {number} options.width - Width in pixels
 * @param {number} options.height - Height in pixels
 * @param {boolean} options.preferWebGPU - Use WebGPU if available
 * @param {'srgb'|'display-p3'} [options.colorOutput='srgb'] - The canvas color space. 'display-p3'
 *   falls back to 'srgb' when a support check fails; read the result from pipeline.colorOutput.
 * @param {'standard'|'extended'} [options.toneMapping='standard'] - Requested tone mapping for WebGPU Display P3.
 * @param {ViewContext} [options.viewContext] - The view context effect passes take their view
 *   globals from; a default one when omitted
 */
export async function createPipeline(graph, options = {}) {
    const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
    const preferWebGPU = Object.hasOwn(opts, 'preferWebGPU') ? opts.preferWebGPU : undefined
    const buildSignal = Object.hasOwn(opts, 'buildSignal') ? opts.buildSignal : undefined
    const optCanvas = Object.hasOwn(opts, 'canvas') ? opts.canvas : undefined
    const optColorOutput = Object.hasOwn(opts, 'colorOutput') ? opts.colorOutput : undefined
    const optToneMapping = Object.hasOwn(opts, 'toneMapping') ? opts.toneMapping : undefined
    const optWidth = Object.hasOwn(opts, 'width') ? opts.width : undefined
    const optHeight = Object.hasOwn(opts, 'height') ? opts.height : undefined
    let backend

    // Determine backend
    if (preferWebGPU && await WebGPUBackend.isAvailable()) {
        const adapter = await navigator.gpu.requestAdapter()
        if (adapter) {
            // Request higher limits for MRT with high-precision textures
            // Default maxColorAttachmentBytesPerSample is 32, but we need 40+
            // for 2x RGBA32Float (16 bytes each) + RGBA8Unorm (4 bytes) = 40 bytes
            // Request the adapter's full 2D texture size: the default 8192 would
            // cap a 128^3 volume atlas (128 x 16384) to 64^3, which WebGL2 keeps
            // at 128^3 wherever MAX_TEXTURE_SIZE allows it.
            // Also request float32-filterable for mesh data textures (rgba32float)
            const requiredFeatures = []
            if (adapter.features?.has?.('float32-filterable')) {
                appendOwnArrayItem(requiredFeatures, 'float32-filterable')
            }
            const device = await adapter.requestDevice({
                requiredFeatures,
                requiredLimits: {
                    maxColorAttachmentBytesPerSample: Math.min(
                        adapter.limits.maxColorAttachmentBytesPerSample,
                        128  // Request up to 128 bytes for flexibility
                    ),
                    maxTextureDimension2D: adapter.limits.maxTextureDimension2D
                }
            })
            let context = null
            let canvasConfigured = false
            try {
                buildSignal?.throwIfAborted()
                let canvasOptions = {}
                if (optCanvas) {
                    context = optCanvas.getContext('webgpu')
                    if (context) {
                        const configuration = {
                            device: device,
                            format: navigator.gpu.getPreferredCanvasFormat(),
                            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
                            alphaMode: 'premultiplied'
                        }
                        const requested = optColorOutput ?? SRGB
                        const toneMapping = optToneMapping ?? 'standard'
                        const configured = configureWebGPUCanvas(context, configuration, { requested, toneMapping })
                        canvasConfigured = true
                        canvasOptions = {
                            canvasConfiguration: configured.configuration,
                            colorOutput: configured.colorOutput,
                            colorRequest: { requested, configuration, toneMapping }
                        }
                    }
                }
                backend = new WebGPUBackend(device, context, canvasOptions)
            } catch (setupError) {
                if (canvasConfigured) {
                    try {
                        context?.unconfigure?.()
                    } catch {
                        // Best-effort canvas cleanup; preserve primary setup error.
                    }
                }
                try {
                    device?.destroy?.()
                } catch {
                    // Best-effort device cleanup; preserve primary setup error.
                }
                throw setupError
            }
        } else if (!optCanvas) {
            throw new Error('WebGPU adapter not available')
        }
    }
    if (!backend) {
        buildSignal?.throwIfAborted()
        if (optCanvas) {
            const gl = optCanvas.getContext('webgl2', { preserveDrawingBuffer: true })
            if (!gl) {
                throw new Error('WebGL2 not available')
            }
            const requested = optColorOutput ?? SRGB
            const colorOutput = configureWebGL2Canvas(gl, { requested })
            backend = new WebGL2Backend(gl, optCanvas, { colorOutput, colorRequest: { requested } })
        } else {
            throw new Error('No backend available or canvas not provided')
        }
    }

    const pipeline = new Pipeline(graph, backend, opts)
    const abandon = () => backend.cancelBuilds?.(buildSignal.reason)
    buildSignal?.addEventListener('abort', abandon, { once: true })
    try {
        await pipeline.init(optWidth || 800, optHeight || 600)
        buildSignal?.throwIfAborted()
    } catch (error) {
        // The caller drops a pipeline that fails here: dispose any GPU
        // resources and display listeners allocated during partial init
        // without masking the initialization failure.
        try {
            pipeline.dispose()
        } catch (disposeError) {
            console.error('Failed to dispose pipeline after init failure:', disposeError)
            try {
                backend.destroy?.()
            } catch {
                try {
                    backend.releaseColorOutput?.()
                } catch {
                    // Best-effort cleanup; preserve the primary init error.
                }
            }
        }
        try {
            backend.device?.destroy?.()
        } catch {
            // Preserve the initialization or abort error.
        }
        throw error
    } finally {
        buildSignal?.removeEventListener('abort', abandon)
    }

    return pipeline
}
