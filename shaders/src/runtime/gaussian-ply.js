/**
 * Narrow DC-only Gaussian Splatting PLY (`binary_little_endian 1.0`) decoder,
 * encoder, seeded procedural Gaussian generator, and Portable v2 package
 * source round-trip helpers.
 *
 * Enforces the narrow DC-only profile:
 *   - Explicit profile selection (never inferred from a filename).
 *   - Strict raw-byte ASCII/LF header validation (<= 4096 bytes including
 *     `end_header\n`; printable ASCII 0x20..0x7E and LF 0x0A only; no CR,
 *     comments, blank lines, or extensions).
 *   - Exact 14 `property float <name>` fields in any order (`x, y, z,
 *     f_dc_0..2, opacity, scale_0..2, rot_0..3`), rejecting `float32`, lists,
 *     duplicates, extra elements, and unknown or missing properties.
 *   - Pre-multiplication input (56 B/vertex) and decoded GPU (80 B/vertex)
 *     budget checks and exact payload length verification.
 *   - Right-handed local axes (1 file unit = 1 world unit), finite float32
 *     validation, sRGB DC decode, stable sigmoid opacity, float32 normal scale
 *     floor (>= 2^-126), WXYZ-to-XYZW normalized quaternion conversion, and
 *     vertex-order initial point IDs (`0 .. count - 1`).
 */

import { decodeSrgb } from './display-p3-conversion.js'
import { GpuMemoryBudget } from './gpu-memory-budget.js'
import {
    MAX_POINT_BIRTH_ID,
    PointIdAllocator,
    PointResource,
    encodePointIdLimbs,
} from './point-resource.js'
import { loadPortablePackage, normalizePackagePath, packageFiles } from '../portable/package.js'

export const GAUSSIAN_PLY_PROFILE = 'binary_little_endian-1.0-dc-only'
export const GAUSSIAN_PLY_MAX_HEADER_BYTES = 4096
export const GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX = 56
export const GAUSSIAN_PLY_DECODED_BYTES_PER_VERTEX = 80
export const GAUSSIAN_PLY_MIN_SIGMA = 2 ** -126
export const GAUSSIAN_SOURCE_METADATA_VERSION = 1
export const GAUSSIAN_SOURCE_METADATA_ASSET = 'assets/gaussian-source.json'
export const GAUSSIAN_SOURCE_PLY_ASSET = 'assets/gaussian-source.ply'

export const GAUSSIAN_PLY_PROPERTIES = Object.freeze([
    'x', 'y', 'z',
    'f_dc_0', 'f_dc_1', 'f_dc_2',
    'opacity',
    'scale_0', 'scale_1', 'scale_2',
    'rot_0', 'rot_1', 'rot_2', 'rot_3',
])

const SET_ADD = Set.prototype.add
const PROPERTY_SET = new Set()
for (let i = 0; i < GAUSSIAN_PLY_PROPERTIES.length; i++) SET_ADD.call(PROPERTY_SET, GAUSSIAN_PLY_PROPERTIES[i])
const SH_C0 = 1 / Math.sqrt(4 * Math.PI)
const END_HEADER_BYTES = new TextEncoder().encode('end_header\n')
const ELEMENT_VERTEX_RE = /^element vertex ([1-9][0-9]*)$/
const PROPERTY_FLOAT_RE = /^property float ([^ ]+)$/
const MAX_SAFE_VERTEX_COUNT = Math.floor(Number.MAX_SAFE_INTEGER / GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX)
const MAX_OBJECT_ID = 0xFFFFFFFF
const MAX_ARRAY_LENGTH = 0xFFFFFFFF
const MAX_PROTO_DEPTH = 64

function isObjectPrototype(proto) {
    if (proto === Object.prototype) return true
    if (proto === null || typeof proto !== 'object') return false
    try {
        if (Object.getPrototypeOf(proto) !== null) return false
    } catch {
        return false
    }
    return Object.hasOwn(proto, 'constructor') &&
        Object.hasOwn(proto, 'hasOwnProperty') &&
        Object.hasOwn(proto, 'isPrototypeOf')
}

function isRecord(value) {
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

function joinOwnStrings(items, separator) {
    let out = ''
    for (let i = 0; i < items.length; i++) {
        if (i > 0) out += separator
        out += items[i]
    }
    return out
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function readObjectProperty(obj, key) {
    if (!isRecord(obj)) return undefined
    let current = obj
    const seen = new Set()
    for (let depth = 0; current !== null && depth < MAX_PROTO_DEPTH; depth++) {
        if (SET_HAS.call(seen, current)) return undefined
        SET_ADD.call(seen, current)
        let next
        try {
            next = Object.getPrototypeOf(current)
        } catch {
            return undefined
        }
        if (current !== obj && (next === null || isObjectPrototype(current))) break
        if (key === Symbol.iterator && Array.isArray(current)) return undefined
        if (key === Symbol.iterator && current === Set.prototype) return SET_VALUES
        if (Object.hasOwn(current, key)) return obj[key]
        current = next
    }
    return undefined
}

export class GaussianPlyError extends Error {
    constructor(code, message) {
        super(message)
        this.name = 'GaussianPlyError'
        this.code = code
    }
}

function describeValue(value) {
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return `${value}n`
    try {
        return String(value)
    } catch {
        return typeof value
    }
}

function formatDiagnosticsSafe(diagnostics) {
    try {
        return JSON.stringify(diagnostics)
    } catch {
        return describeValue(diagnostics)
    }
}

function clonePlainJsonObject(value, label) {
    let serialized
    try {
        serialized = JSON.stringify(value)
    } catch (error) {
        const detail = typeof error?.message === 'string' ? error.message : describeValue(error)
        throw new GaussianPlyError('invalid-source-spec', `${label} must be JSON-serializable: ${detail}`)
    }
    if (typeof serialized !== 'string') {
        throw new GaussianPlyError('invalid-source-spec', `${label} must serialize to a JSON object`)
    }
    const parsed = JSON.parse(serialized)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new GaussianPlyError('invalid-source-spec', `${label} must be a plain JSON object`)
    }
    return parsed
}

// Snapshot the method once while retaining the iterator's receiver and close behavior.
function optionIterable(value) {
    if (!isRecord(value)) return null
    const method = readObjectProperty(value, Symbol.iterator)
    if (typeof method !== 'function') return null
    return { [Symbol.iterator]() { return Reflect.apply(method, value, []) } }
}

function readFiniteVectorOption(opts, label, defaults) {
    const value = ownProp(opts, label)
    if (value === undefined) {
        const copied = []
        for (let i = 0; i < defaults.length; i++) appendOwnArrayItem(copied, defaults[i])
        return copied
    }
    const arr = []
    const isArray = Array.isArray(value)
    if (isArray || ArrayBuffer.isView(value)) {
        const view = isArray ? null : inspectNumericTypedArray(value)
        if (isArray ? safeArrayLength(value) !== defaults.length : !view.valid || view.length !== defaults.length) {
            throw new RangeError(`generateProceduralGaussians ${label} must be ${defaults.length} finite numbers`)
        }
        for (let i = 0; i < defaults.length; i++) {
            let item
            if (isArray) {
                if (!Object.hasOwn(value, i)) {
                    throw new RangeError(`generateProceduralGaussians ${label} must be ${defaults.length} finite numbers`)
                }
                item = value[i]
            } else {
                try {
                    item = TYPED_ARRAY_AT.call(value, i)
                } catch {
                    throw new RangeError(`generateProceduralGaussians ${label} must be ${defaults.length} finite numbers`)
                }
            }
            if (typeof item !== 'number' || !Number.isFinite(item)) {
                throw new RangeError(`generateProceduralGaussians ${label} must be ${defaults.length} finite numbers`)
            }
            appendOwnArrayItem(arr, item)
        }
        return arr
    }
    const iterable = optionIterable(value)
    if (!iterable) {
        throw new RangeError(`generateProceduralGaussians ${label} must be ${defaults.length} finite numbers`)
    }
    for (const item of iterable) {
        if (arr.length >= defaults.length) {
            throw new RangeError(`generateProceduralGaussians ${label} must be ${defaults.length} finite numbers`)
        }
        if (typeof item !== 'number' || !Number.isFinite(item)) {
            throw new RangeError(`generateProceduralGaussians ${label} must be ${defaults.length} finite numbers`)
        }
        appendOwnArrayItem(arr, item)
    }
    if (arr.length !== defaults.length) {
        throw new RangeError(`generateProceduralGaussians ${label} must be ${defaults.length} finite numbers`)
    }
    return arr
}

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer')?.get
const TYPED_ARRAY_BYTE_OFFSET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset')?.get
const TYPED_ARRAY_BYTE_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength')?.get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const DATAVIEW_BUFFER = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer')?.get
const DATAVIEW_BYTE_OFFSET = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteOffset')?.get
const DATAVIEW_BYTE_LENGTH = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength')?.get
const ARRAY_BUFFER_BYTE_LENGTH = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get
const ARRAY_BUFFER_DETACHED = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size')?.get
const SET_VALUES = Set.prototype.values
const SET_HAS = Set.prototype.has
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size')?.get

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

function isArrayBuffer(value) {
    if (value === null || typeof value !== 'object') return false
    if (value instanceof ArrayBuffer) return true
    if (!ARRAY_BUFFER_BYTE_LENGTH) return false
    try {
        ARRAY_BUFFER_BYTE_LENGTH.call(value)
        return true
    } catch {
        return false
    }
}

function isMap(value) {
    if (value === null || typeof value !== 'object') return false
    if (value instanceof Map) return true
    if (!MAP_SIZE) return false
    try {
        MAP_SIZE.call(value)
        return true
    } catch {
        return false
    }
}

function getAssetEntry(assets, key) {
    if (isMap(assets)) return MAP_GET.call(assets, key)
    const getter = readObjectProperty(assets, 'get')
    return typeof getter === 'function' ? Reflect.apply(getter, assets, [key]) : undefined
}

function inspectNumericTypedArray(value) {
    if (value === null || typeof value !== 'object' || !TYPED_ARRAY_TAG || !TYPED_ARRAY_AT) return { match: false }
    let tag
    try {
        tag = TYPED_ARRAY_TAG.call(value)
    } catch {
        return { match: false }
    }
    if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return { match: false }
    try {
        TYPED_ARRAY_AT.call(value, 0)
        const buffer = TYPED_ARRAY_BUFFER.call(value)
        if (isBufferDetached(buffer)) return { match: true, valid: false }
        return { match: true, valid: true, length: TYPED_ARRAY_LENGTH.call(value) }
    } catch {
        return { match: true, valid: false }
    }
}

function inspectUint8Array(value) {
    if (value === null || typeof value !== 'object' || !TYPED_ARRAY_TAG || !TYPED_ARRAY_AT) return { match: false }
    let tag
    try {
        tag = TYPED_ARRAY_TAG.call(value)
    } catch {
        return { match: false }
    }
    if (tag !== 'Uint8Array') return { match: false }
    try {
        TYPED_ARRAY_AT.call(value, 0)
        const buffer = TYPED_ARRAY_BUFFER.call(value)
        if (isBufferDetached(buffer)) return { match: true, valid: false }
        return {
            match: true,
            valid: true,
            buffer,
            byteOffset: TYPED_ARRAY_BYTE_OFFSET.call(value),
            byteLength: TYPED_ARRAY_BYTE_LENGTH.call(value),
        }
    } catch {
        return { match: true, valid: false }
    }
}

function inspectArrayBufferView(value) {
    if (!ArrayBuffer.isView(value)) return { match: false }
    if (TYPED_ARRAY_TAG && TYPED_ARRAY_AT) {
        let isTyped = false
        try {
            isTyped = typeof TYPED_ARRAY_TAG.call(value) === 'string'
        } catch {
            isTyped = false
        }
        if (isTyped) {
            try {
                TYPED_ARRAY_AT.call(value, 0)
                const buffer = TYPED_ARRAY_BUFFER.call(value)
                if (isBufferDetached(buffer)) return { match: true, valid: false }
                return {
                    match: true,
                    valid: true,
                    buffer,
                    byteOffset: TYPED_ARRAY_BYTE_OFFSET.call(value),
                    byteLength: TYPED_ARRAY_BYTE_LENGTH.call(value),
                }
            } catch {
                return { match: true, valid: false }
            }
        }
    }
    try {
        const buffer = DATAVIEW_BUFFER.call(value)
        if (isBufferDetached(buffer)) return { match: true, valid: false }
        return {
            match: true,
            valid: true,
            buffer,
            byteOffset: DATAVIEW_BYTE_OFFSET.call(value),
            byteLength: DATAVIEW_BYTE_LENGTH.call(value),
        }
    } catch {
        return { match: true, valid: false }
    }
}

function readPointTuple(pt, field, length, slot, code = 'invalid-input') {
    const tuple = ownProp(pt, field)
    const isArray = Array.isArray(tuple)
    if (isArray) {
        if (safeArrayLength(tuple) !== length) {
            throw new GaussianPlyError(code, `point ${slot} field '${field}' must be ${length} finite numbers`)
        }
        const out = []
        for (let c = 0; c < length; c++) {
            if (!Object.hasOwn(tuple, c)) {
                throw new GaussianPlyError(code, `point ${slot} field '${field}[${c}]' must be a finite number`)
            }
            const v = tuple[c]
            if (typeof v !== 'number' || !Number.isFinite(v)) {
                throw new GaussianPlyError(code, `point ${slot} field '${field}[${c}]' must be a finite number`)
            }
            appendOwnArrayItem(out, v)
        }
        return out
    }
    const inspected = inspectNumericTypedArray(tuple)
    if (!inspected.match || !inspected.valid || inspected.length !== length) {
        throw new GaussianPlyError(code, `point ${slot} field '${field}' must be ${length} finite numbers`)
    }
    const out = []
    for (let c = 0; c < length; c++) {
        let v
        try {
            v = TYPED_ARRAY_AT.call(tuple, c)
        } catch {
            throw new GaussianPlyError(code, `point ${slot} field '${field}[${c}]' must be a finite number`)
        }
        if (typeof v !== 'number' || !Number.isFinite(v)) {
            throw new GaussianPlyError(code, `point ${slot} field '${field}[${c}]' must be a finite number`)
        }
        appendOwnArrayItem(out, v)
    }
    return out
}

function toUint8Array(input) {
    if (isArrayBuffer(input)) {
        if (isBufferDetached(input)) {
            throw new GaussianPlyError('invalid-input', 'PLY input buffer is detached')
        }
        return new Uint8Array(input)
    }
    const view = inspectArrayBufferView(input)
    if (view.match) {
        if (!view.valid) {
            throw new GaussianPlyError('invalid-input', 'PLY input buffer is detached')
        }
        return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
    }
    throw new GaussianPlyError('invalid-input', 'PLY input must be a Uint8Array, ArrayBuffer, or ArrayBufferView')
}

function isSafePlyAssetPath(value) {
    if (typeof value !== 'string' || !value.startsWith('assets/') || !value.endsWith('.ply')) return false
    if (normalizePackagePath(value) !== value) return false
    const segments = value.split('/')
    return segments.length >= 2 && segments[0] === 'assets' && segments[segments.length - 1].length > '.ply'.length
}

function stableSigmoid(a) {
    const p = Math.exp(-Math.abs(a))
    return a >= 0 ? 1 / (1 + p) : p / (1 + p)
}

function clamp01(value) {
    return value < 0 ? 0 : value > 1 ? 1 : value
}

function assertValidProfile(profile) {
    if (typeof profile !== 'string' || profile !== GAUSSIAN_PLY_PROFILE) {
        throw new GaussianPlyError('unsupported-profile', `unsupported PLY profile '${describeValue(profile)}'`)
    }
}

function finiteVertexFloat(value, prop, index) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new GaussianPlyError('non-finite-value', `vertex ${index} property '${prop}' is non-finite`)
    }
    const narrowed = Math.fround(value)
    if (!Number.isFinite(narrowed)) {
        throw new GaussianPlyError('non-finite-value', `vertex ${index} property '${prop}' overflows float32`)
    }
    return narrowed
}

function decodeGaussianTransform(s0, s1, s2, r0, r1, r2, r3, birthId) {
    const sigma0 = Math.fround(Math.exp(s0))
    const sigma1 = Math.fround(Math.exp(s1))
    const sigma2 = Math.fround(Math.exp(s2))
    const sigmas = [sigma0, sigma1, sigma2]
    for (let idx = 0; idx < 3; idx++) {
        const sigma = sigmas[idx]
        if (!Number.isFinite(sigma) || sigma < GAUSSIAN_PLY_MIN_SIGMA) {
            throw new GaussianPlyError(
                'invalid-scale',
                `vertex ${birthId} scale_${idx} decodes to ${sigma}, outside finite normal float32 >= 2^-126`
            )
        }
    }

    const norm = Math.hypot(r0, r1, r2, r3)
    if (!Number.isFinite(norm) || norm === 0) {
        throw new GaussianPlyError('zero-quaternion', `vertex ${birthId} has zero or non-finite quaternion norm`)
    }
    return { scale: [sigma0, sigma1, sigma2], norm }
}

/**
 * Normalize one validated raw 14-float DC-only Gaussian record into local-axis
 * storage fields (`center`, `scale`, `rotation` XYZW, straight linear `color`
 * + `opacity`, and RGBA32F `id` limbs).
 *
 * @param {object} raw
 * @param {number} [objectId=0]
 * @param {number} [birthId=0]
 * @returns {{ center: number[], scale: number[], rotation: number[], color: number[], id: number[], objectId: number, birthId: number }}
 */
export function normalizeGaussianRawVertex(raw, objectId = 0, birthId = 0) {
    if (!isRecord(raw)) {
        throw new GaussianPlyError('invalid-input', `vertex ${describeValue(birthId)} record must be an object`)
    }
    if (!Number.isInteger(objectId) || objectId < 0 || objectId > MAX_OBJECT_ID) {
        throw new GaussianPlyError('invalid-object-id', `objectId must be an unsigned 32-bit integer, got ${describeValue(objectId)}`)
    }
    if (!Number.isSafeInteger(birthId) || birthId < 0 || birthId > MAX_POINT_BIRTH_ID) {
        throw new GaussianPlyError('invalid-birth-id', `birthId must be an unsigned 48-bit integer, got ${describeValue(birthId)}`)
    }

    const f32 = []
    for (let i = 0; i < GAUSSIAN_PLY_PROPERTIES.length; i++) {
        const prop = GAUSSIAN_PLY_PROPERTIES[i]
        if (!Object.hasOwn(raw, prop)) {
            throw new GaussianPlyError('missing-property', `vertex ${birthId} is missing own property '${prop}'`)
        }
        const value = raw[prop]
        appendOwnArrayItem(f32, finiteVertexFloat(value, prop, birthId))
    }

    const x = f32[0]
    const y = f32[1]
    const z = f32[2]
    const fdc0 = f32[3]
    const fdc1 = f32[4]
    const fdc2 = f32[5]
    const opacityLogit = f32[6]
    const s0 = f32[7]
    const s1 = f32[8]
    const s2 = f32[9]
    const r0 = f32[10]
    const r1 = f32[11]
    const r2 = f32[12]
    const r3 = f32[13]
    const { scale, norm } = decodeGaussianTransform(s0, s1, s2, r0, r1, r2, r3, birthId)

    const color = [
        decodeSrgb(clamp01(0.5 + fdc0 * SH_C0)),
        decodeSrgb(clamp01(0.5 + fdc1 * SH_C0)),
        decodeSrgb(clamp01(0.5 + fdc2 * SH_C0)),
        stableSigmoid(opacityLogit),
    ]
    const rawLimbs = encodePointIdLimbs(objectId, birthId)
    const idLimbs = [rawLimbs[0], rawLimbs[1], rawLimbs[2], rawLimbs[3]]

    return {
        center: [x, y, z],
        scale,
        rotation: [r1 / norm, r2 / norm, r3 / norm, r0 / norm],
        color,
        id: idLimbs,
        objectId,
        birthId,
    }
}

function findHeaderEndAndValidateBytes(bytes) {
    const scanLimit = Math.min(bytes.byteLength, GAUSSIAN_PLY_MAX_HEADER_BYTES)
    const markerLen = END_HEADER_BYTES.byteLength
    let lineStart = 0
    for (let i = 0; i < scanLimit; i++) {
        const b = bytes[i]
        if (b !== 0x0A && (b < 0x20 || b > 0x7E)) {
            throw new GaussianPlyError(
                'invalid-header-byte',
                `disallowed header byte 0x${b.toString(16).padStart(2, '0')} at offset ${i}`
            )
        }
        if (b === 0x0A) {
            const lineLen = i - lineStart + 1
            if (lineLen === markerLen) {
                let match = true
                for (let j = 0; j < markerLen; j++) {
                    if (bytes[lineStart + j] !== END_HEADER_BYTES[j]) {
                        match = false
                        break
                    }
                }
                if (match) return i + 1
            }
            lineStart = i + 1
        }
    }
    throw new GaussianPlyError(
        'header-too-large-or-unterminated',
        `PLY header did not terminate with end_header\\n within ${GAUSSIAN_PLY_MAX_HEADER_BYTES} bytes`
    )
}

function validateBudgetLimit(value, name) {
    if (value === undefined || value === null || value === Infinity) return Infinity
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new GaussianPlyError('invalid-budget', `${name} must be a non-negative finite number or Infinity`)
    }
    return value
}

/**
 * Parse and validate a `binary_little_endian 1.0` DC-only Gaussian PLY buffer.
 *
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView} input
 * @param {object} [options]
 * @param {string} [options.profile=GAUSSIAN_PLY_PROFILE]
 * @param {number} [options.inputBudgetBytes=Infinity]
 * @param {number} [options.remainingGpuBudgetBytes=Infinity]
 * @param {number} [options.objectId=0]
 * @returns {{ profile: string, count: number, headerBytes: number, payloadBytes: number, propertyOrder: string[], points: Array<object> }}
 */
export function decodeGaussianPly(input, options = {}) {
    const opts = isRecord(options) ? options : {}
    const rawProfile = ownProp(opts, 'profile')
    const profile = rawProfile === undefined ? GAUSSIAN_PLY_PROFILE : rawProfile
    assertValidProfile(profile)

    const objectId = ownProp(opts, 'objectId') ?? 0
    if (!Number.isInteger(objectId) || objectId < 0 || objectId > MAX_OBJECT_ID) {
        throw new GaussianPlyError('invalid-object-id', `objectId must be an unsigned 32-bit integer, got ${describeValue(objectId)}`)
    }
    const inputBudgetBytes = validateBudgetLimit(ownProp(opts, 'inputBudgetBytes'), 'inputBudgetBytes')
    const remainingGpuBudgetBytes = validateBudgetLimit(ownProp(opts, 'remainingGpuBudgetBytes'), 'remainingGpuBudgetBytes')

    const bytes = toUint8Array(input)
    const headerEnd = findHeaderEndAndValidateBytes(bytes)
    const headerText = new TextDecoder('ascii', { fatal: true }).decode(bytes.subarray(0, headerEnd - 1))
    const lines = headerText.split('\n')

    if (lines.length < 4 || lines[0] !== 'ply') {
        throw new GaussianPlyError('invalid-header-magic', 'PLY header must start with exact line "ply"')
    }
    if (lines[1] !== 'format binary_little_endian 1.0') {
        throw new GaussianPlyError('unsupported-format', `expected "format binary_little_endian 1.0", got "${lines[1]}"`)
    }
    const elemMatch = ELEMENT_VERTEX_RE.exec(lines[2])
    if (!elemMatch) {
        throw new GaussianPlyError('invalid-element', `expected "element vertex <positive-int>", got "${lines[2]}"`)
    }
    const count = Number(elemMatch[1])
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_SAFE_VERTEX_COUNT) {
        throw new GaussianPlyError('invalid-vertex-count', `vertex count ${elemMatch[1]} exceeds safe integer bounds`)
    }
    if (lines[lines.length - 1] !== 'end_header') {
        throw new GaussianPlyError('missing-end-header', 'PLY header must end with exact line "end_header"')
    }

    const propertyOrder = []
    const propIndex = Object.create(null)
    for (let lineIdx = 3; lineIdx < lines.length - 1; lineIdx++) {
        const i = lineIdx - 3
        const line = lines[lineIdx]
        const match = PROPERTY_FLOAT_RE.exec(line)
        if (!match) {
            throw new GaussianPlyError('invalid-property-line', `disallowed header line "${line}"`)
        }
        const name = match[1]
        if (!SET_HAS.call(PROPERTY_SET, name)) {
            throw new GaussianPlyError('unknown-property', `unknown PLY property "${name}" in narrow DC-only profile`)
        }
        if (Object.hasOwn(propIndex, name)) {
            throw new GaussianPlyError('duplicate-property', `duplicate PLY property "${name}"`)
        }
        propIndex[name] = i
        appendOwnArrayItem(propertyOrder, name)
    }

    if (propertyOrder.length !== GAUSSIAN_PLY_PROPERTIES.length) {
        const missing = []
        for (let i = 0; i < GAUSSIAN_PLY_PROPERTIES.length; i++) {
            const name = GAUSSIAN_PLY_PROPERTIES[i]
            if (!Object.hasOwn(propIndex, name)) appendOwnArrayItem(missing, name)
        }
        throw new GaussianPlyError('missing-property', `missing required PLY properties: ${joinOwnStrings(missing, ', ')}`)
    }

    // Pre-multiplication budget checks.
    if (count > Math.floor(inputBudgetBytes / GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX)) {
        throw new GaussianPlyError(
            'input-budget-exceeded',
            `vertex count ${count} exceeds input budget limit ${Math.floor(inputBudgetBytes / GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX)} (${inputBudgetBytes} B)`
        )
    }
    if (count > Math.floor(remainingGpuBudgetBytes / GAUSSIAN_PLY_DECODED_BYTES_PER_VERTEX)) {
        throw new GaussianPlyError(
            'gpu-budget-exceeded',
            `vertex count ${count} exceeds remaining decoded GPU budget limit ${Math.floor(remainingGpuBudgetBytes / GAUSSIAN_PLY_DECODED_BYTES_PER_VERTEX)} (${remainingGpuBudgetBytes} B)`
        )
    }

    const expectedPayloadBytes = count * GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX
    const actualPayloadBytes = bytes.byteLength - headerEnd
    if (actualPayloadBytes < expectedPayloadBytes) {
        throw new GaussianPlyError(
            'payload-truncated',
            `PLY payload truncated: got ${actualPayloadBytes} bytes, expected ${expectedPayloadBytes}`
        )
    }
    if (actualPayloadBytes > expectedPayloadBytes) {
        throw new GaussianPlyError(
            'payload-surplus',
            `PLY payload has ${actualPayloadBytes - expectedPayloadBytes} surplus trailing bytes`
        )
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset + headerEnd, expectedPayloadBytes)
    const ix = propIndex.x * 4
    const iy = propIndex.y * 4
    const iz = propIndex.z * 4
    const if0 = propIndex.f_dc_0 * 4
    const if1 = propIndex.f_dc_1 * 4
    const if2 = propIndex.f_dc_2 * 4
    const iop = propIndex.opacity * 4
    const is0 = propIndex.scale_0 * 4
    const is1 = propIndex.scale_1 * 4
    const is2 = propIndex.scale_2 * 4
    const ir0 = propIndex.rot_0 * 4
    const ir1 = propIndex.rot_1 * 4
    const ir2 = propIndex.rot_2 * 4
    const ir3 = propIndex.rot_3 * 4

    const points = []
    for (let i = 0; i < count; i++) {
        const base = i * GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX
        appendOwnArrayItem(points, normalizeGaussianRawVertex({
            x: view.getFloat32(base + ix, true),
            y: view.getFloat32(base + iy, true),
            z: view.getFloat32(base + iz, true),
            f_dc_0: view.getFloat32(base + if0, true),
            f_dc_1: view.getFloat32(base + if1, true),
            f_dc_2: view.getFloat32(base + if2, true),
            opacity: view.getFloat32(base + iop, true),
            scale_0: view.getFloat32(base + is0, true),
            scale_1: view.getFloat32(base + is1, true),
            scale_2: view.getFloat32(base + is2, true),
            rot_0: view.getFloat32(base + ir0, true),
            rot_1: view.getFloat32(base + ir1, true),
            rot_2: view.getFloat32(base + ir2, true),
            rot_3: view.getFloat32(base + ir3, true),
        }, objectId, i))
    }

    return {
        profile: GAUSSIAN_PLY_PROFILE,
        count,
        headerBytes: headerEnd,
        payloadBytes: expectedPayloadBytes,
        propertyOrder,
        points,
    }
}

function vertexArrayLength(vertices) {
    const count = safeArrayLength(vertices)
    return count > 0 ? count : 0
}

/**
 * Serialize raw DC-only Gaussian vertex records into a
 * `binary_little_endian 1.0` PLY byte array.
 *
 * @param {Array<object>} rawVertices
 * @param {object} [options]
 * @param {string[]} [options.propertyOrder=GAUSSIAN_PLY_PROPERTIES]
 * @returns {Uint8Array}
 */
export function encodeGaussianPly(rawVertices, options = {}) {
    const vertexCount = vertexArrayLength(rawVertices)
    if (vertexCount === 0) {
        throw new GaussianPlyError('invalid-vertex-count', 'encodeGaussianPly requires a non-empty array of vertices')
    }
    const opts = isRecord(options) ? options : {}
    const rawOrder = ownProp(opts, 'propertyOrder')
    const order = []
    if (rawOrder !== undefined) {
        if (Array.isArray(rawOrder)) {
            if (safeArrayLength(rawOrder) !== GAUSSIAN_PLY_PROPERTIES.length) {
                throw new GaussianPlyError('invalid-property-order', 'propertyOrder must contain the exact 14 unique DC-only properties')
            }
            for (let i = 0; i < GAUSSIAN_PLY_PROPERTIES.length; i++) {
                if (!Object.hasOwn(rawOrder, i)) {
                    throw new GaussianPlyError('invalid-property-order', 'propertyOrder must contain the exact 14 unique DC-only properties')
                }
                appendOwnArrayItem(order, rawOrder[i])
            }
        } else {
            const iterable = optionIterable(rawOrder)
            if (!iterable) {
                throw new GaussianPlyError('invalid-property-order', 'propertyOrder must contain the exact 14 unique DC-only properties')
            }
            for (const name of iterable) {
                if (order.length >= GAUSSIAN_PLY_PROPERTIES.length) {
                    throw new GaussianPlyError('invalid-property-order', 'propertyOrder must contain the exact 14 unique DC-only properties')
                }
                appendOwnArrayItem(order, name)
            }
        }
    } else {
        for (let i = 0; i < GAUSSIAN_PLY_PROPERTIES.length; i++) {
            appendOwnArrayItem(order, GAUSSIAN_PLY_PROPERTIES[i])
        }
    }
    const seenOrder = new Set()
    for (let i = 0; i < order.length; i++) {
        SET_ADD.call(seenOrder, order[i])
    }
    if (order.length !== GAUSSIAN_PLY_PROPERTIES.length || SET_SIZE.call(seenOrder) !== GAUSSIAN_PLY_PROPERTIES.length) {
        throw new GaussianPlyError('invalid-property-order', 'propertyOrder must contain the exact 14 unique DC-only properties')
    }
    for (let i = 0; i < order.length; i++) {
        const name = order[i]
        if (!SET_HAS.call(PROPERTY_SET, name)) {
            throw new GaussianPlyError('unknown-property', `unknown PLY property "${describeValue(name)}"`)
        }
    }

    const headerLines = [
        'ply',
        'format binary_little_endian 1.0',
        `element vertex ${vertexCount}`,
    ]
    for (let i = 0; i < order.length; i++) {
        appendOwnArrayItem(headerLines, `property float ${order[i]}`)
    }
    appendOwnArrayItem(headerLines, 'end_header')
    const headerBytes = new TextEncoder().encode(`${joinOwnStrings(headerLines, '\n')}\n`)
    const payloadBytes = vertexCount * GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX
    const out = new Uint8Array(headerBytes.byteLength + payloadBytes)
    out.set(headerBytes, 0)
    const view = new DataView(out.buffer, headerBytes.byteLength, payloadBytes)
    const fields = Object.create(null)
    for (let i = 0; i < vertexCount; i++) {
        const v = Object.hasOwn(rawVertices, i) ? rawVertices[i] : undefined
        if (!isRecord(v)) {
            throw new GaussianPlyError('invalid-input', `raw vertex ${i} must be an object`)
        }
        const base = i * GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX
        for (let j = 0; j < order.length; j++) {
            const prop = order[j]
            if (!Object.hasOwn(v, prop)) {
                throw new GaussianPlyError('missing-property', `raw vertex ${i} is missing own property '${prop}'`)
            }
            const value = v[prop]
            if (typeof value !== 'number') {
                throw new GaussianPlyError('invalid-input', `raw vertex ${i} property '${prop}' must be a number, got ${describeValue(value)}`)
            }
            fields[prop] = finiteVertexFloat(value, prop, i)
            view.setFloat32(base + j * 4, fields[prop], true)
        }
        decodeGaussianTransform(fields.scale_0, fields.scale_1, fields.scale_2,
            fields.rot_0, fields.rot_1, fields.rot_2, fields.rot_3, i)
    }
    return out
}

function createMulberry32(seed) {
    let state = (seed >>> 0)
    return function next() {
        state = (state + 0x6D2B79F5) >>> 0
        let t = Math.imul(state ^ (state >>> 15), 1 | state)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * Deterministic seeded procedural Gaussian generator. Emits normalized
 * Gaussian points and matching float32 raw PLY vertices so that encoding the
 * raw vertices as a DC-only PLY and decoding them yields identical normalized
 * fields, local IDs, tie order, and rendered pixels.
 *
 * @param {object} [options]
 * @param {number} [options.seed=1]
 * @param {number} [options.count=8]
 * @param {number} [options.objectId=0]
 * @param {number[]} [options.center=[0, 0, -2.5]]
 * @param {number[]} [options.spread=[0.9, 0.7, 0.8]]
 * @param {number[]} [options.logScaleRange=[-2.4, -1.6]]
 * @param {number[]} [options.opacityLogitRange=[-0.3, 1.4]]
 * @returns {{ seed: number, profile: string, operatorParams: object, count: number, rawVertices: Array<object>, points: Array<object> }}
 */
export function generateProceduralGaussians(options = {}) {
    const opts = isRecord(options) ? options : {}
    const seed = ownProp(opts, 'seed') ?? 1
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF) {
        throw new RangeError(`generateProceduralGaussians seed must be an unsigned 32-bit integer, got ${describeValue(seed)}`)
    }
    const count = ownProp(opts, 'count') ?? 8
    if (!Number.isInteger(count) || count < 1 || count > MAX_SAFE_VERTEX_COUNT) {
        throw new RangeError(`generateProceduralGaussians count must be a positive safe integer, got ${describeValue(count)}`)
    }
    const objectId = ownProp(opts, 'objectId') ?? 0
    if (!Number.isInteger(objectId) || objectId < 0 || objectId > MAX_OBJECT_ID) {
        throw new RangeError(`generateProceduralGaussians objectId must be an unsigned 32-bit integer, got ${describeValue(objectId)}`)
    }
    const center = readFiniteVectorOption(opts, 'center', [0, 0, -2.5])
    const spread = readFiniteVectorOption(opts, 'spread', [0.9, 0.7, 0.8])
    const logScaleRange = readFiniteVectorOption(opts, 'logScaleRange', [-2.4, -1.6])
    const opacityLogitRange = readFiniteVectorOption(opts, 'opacityLogitRange', [-0.3, 1.4])

    const rand = createMulberry32(seed)
    const lerp = (lo, hi, t) => lo + (hi - lo) * t
    const rawVertices = []
    const points = []

    for (let i = 0; i < count; i++) {
        // Guarantee non-zero WXYZ quaternion with varied axis and angle.
        const rw = Math.fround(lerp(0.35, 1.5, rand()) * (rand() < 0.5 ? -1 : 1))
        const rx = Math.fround(lerp(-1.0, 1.0, rand()))
        const ry = Math.fround(lerp(-1.0, 1.0, rand()))
        const rz = Math.fround(lerp(-1.0, 1.0, rand()))

        const raw = {
            x: Math.fround(center[0] + lerp(-spread[0], spread[0], rand())),
            y: Math.fround(center[1] + lerp(-spread[1], spread[1], rand())),
            z: Math.fround(center[2] + lerp(-spread[2], spread[2], rand())),
            f_dc_0: Math.fround(lerp(-1.2, 1.4, rand())),
            f_dc_1: Math.fround(lerp(-1.2, 1.4, rand())),
            f_dc_2: Math.fround(lerp(-1.2, 1.4, rand())),
            opacity: Math.fround(lerp(opacityLogitRange[0], opacityLogitRange[1], rand())),
            scale_0: Math.fround(lerp(logScaleRange[0], logScaleRange[1], rand())),
            scale_1: Math.fround(lerp(logScaleRange[0], logScaleRange[1], rand())),
            scale_2: Math.fround(lerp(logScaleRange[0], logScaleRange[1], rand())),
            rot_0: rw,
            rot_1: rx,
            rot_2: ry,
            rot_3: rz,
        }
        appendOwnArrayItem(rawVertices, raw)
        appendOwnArrayItem(points, normalizeGaussianRawVertex(raw, objectId, i))
    }

    return {
        seed,
        profile: GAUSSIAN_PLY_PROFILE,
        operatorParams: {
            count,
            objectId,
            center,
            spread,
            logScaleRange,
            opacityLogitRange,
        },
        count,
        rawVertices,
        points,
    }
}

export function computeGaussianStorageDimensions(count, options = {}) {
    if (!Number.isSafeInteger(count) || count < 1) {
        throw new RangeError(`computeGaussianStorageDimensions requires a positive safe integer count, got ${describeValue(count)}`)
    }
    const opts = isRecord(options) ? options : {}
    const optWidth = ownProp(opts, 'width')
    const optHeight = ownProp(opts, 'height')
    if (optWidth !== undefined || optHeight !== undefined) {
        if (
            !Number.isSafeInteger(optWidth) || optWidth < 1 ||
            !Number.isSafeInteger(optHeight) || optHeight < 1 ||
            !Number.isSafeInteger(optWidth * optHeight) ||
            optWidth * optHeight < count
        ) {
            throw new RangeError(`storage dimensions ${describeValue(optWidth)}x${describeValue(optHeight)} cannot hold ${count} points`)
        }
        return { width: optWidth, height: optHeight }
    }
    const width = Math.ceil(Math.sqrt(count))
    const height = Math.ceil(count / width)
    if (!Number.isSafeInteger(width * height)) {
        throw new RangeError(`storage dimensions ${width}x${height} exceed safe integer capacity`)
    }
    return { width, height }
}

function pointsToSlotEntries(points, count, customSlotValues = null) {
    if (customSlotValues !== undefined && customSlotValues !== null && typeof customSlotValues !== 'function') {
        throw new GaussianPlyError('invalid-slot-value', 'customSlotValues must be a function')
    }
    const entries = []
    for (let slot = 0; slot < count; slot++) {
        const pt = Object.hasOwn(points, slot) ? points[slot] : undefined
        if (!isRecord(pt)) {
            throw new GaussianPlyError('invalid-input', `point ${slot} must be an object`)
        }
        const center = readPointTuple(pt, 'center', 3, slot)
        const linearColor = readPointTuple(pt, 'color', 4, slot)
        const scale = readPointTuple(pt, 'scale', 3, slot)
        const rotation = readPointTuple(pt, 'rotation', 4, slot)
        const entry = {
            slot,
            xyz: [center[0], center[1], center[2], 1],
            vel: [0, 0, 0, 0],
            legacyRgba: [0, 0, 0, 0],
            linearColor,
            scale: [scale[0], scale[1], scale[2], 0],
            rotation,
            objectId: ownProp(pt, 'objectId'),
            birthId: ownProp(pt, 'birthId'),
        }
        if (customSlotValues) {
            const extra = customSlotValues(slot, pt)
            if (extra !== undefined && extra !== null) {
                if (!isRecord(extra)) {
                    throw new GaussianPlyError('invalid-slot-value', `slot ${slot} customSlotValues must return an object`)
                }
                const custom = Object.create(null)
                const extraKeys = Object.keys(extra)
                for (let k = 0; k < extraKeys.length; k++) {
                    const key = extraKeys[k]
                    // The callback may reuse its tuple for the next point.
                    custom[key] = readPointTuple(extra, key, 4, slot, 'invalid-slot-value')
                }
                entry.custom = custom
            }
        }
        appendOwnArrayItem(entries, entry)
    }
    return entries
}

function validateCustomSlotEntries(entries, attributes) {
    for (let i = 0; i < entries.length; i++) {
        const custom = entries[i].custom
        if (!custom) continue
        const attrNames = Object.keys(custom)
        for (let k = 0; k < attrNames.length; k++) {
            const attrName = attrNames[k]
            const desc = Object.hasOwn(attributes, attrName) ? attributes[attrName] : null
            if (!desc || desc.role !== 'custom') {
                throw new GaussianPlyError('invalid-slot-value', `slot ${i} references undeclared custom attribute '${attrName}'`)
            }
            const tuple = custom[attrName]
            for (let c = 0; c < 4; c++) {
                const v = tuple[c]
                if (!Number.isFinite(Math.fround(v))) {
                    throw new GaussianPlyError('invalid-slot-value', `slot ${i} attribute '${attrName}[${c}]' must be finite float32`)
                }
                if (desc.format === 'rgba8' && (!Number.isInteger(v) || v < 0 || v > 255)) {
                    throw new GaussianPlyError('invalid-slot-value', `slot ${i} rgba8 attribute '${attrName}[${c}]' must be an integer 0..255`)
                }
            }
        }
    }
}

/**
 * Create a fresh standalone Gaussian `PointResource` populated with decoded
 * points (from `generateProceduralGaussians` or `decodeGaussianPly`).
 */
export async function createGaussianPointResource(backend, points, options = {}) {
    const count = vertexArrayLength(points)
    if (count === 0) {
        throw new GaussianPlyError('invalid-vertex-count', 'createGaussianPointResource requires at least one point')
    }
    const opts = isRecord(options) ? options : {}
    const entries = pointsToSlotEntries(points, count, ownProp(opts, 'customSlotValues'))
    const budget = ownProp(opts, 'budget') || new GpuMemoryBudget()
    const { width, height } = computeGaussianStorageDimensions(count, opts)
    const objectId = ownProp(opts, 'objectId') ?? entries[0].objectId ?? 0
    if (!Number.isInteger(objectId) || objectId < 0 || objectId > MAX_OBJECT_ID) {
        throw new GaussianPlyError('invalid-object-id', `objectId must be an unsigned 32-bit integer, got ${describeValue(objectId)}`)
    }
    const idAllocator = ownProp(opts, 'idAllocator') || new PointIdAllocator({
        initialObjectId: objectId,
        initialBirthId: 0,
    })

    const resource = PointResource.createStandalone({
        id: ownProp(opts, 'id'),
        backend,
        budget,
        idAllocator,
        objectId,
        width,
        height,
        capacity: ownProp(opts, 'capacity') ?? count,
        kind: 'gaussians',
        space: ownProp(opts, 'space') ?? 'world',
        localTransform: ownProp(opts, 'localTransform'),
        customAttributes: ownProp(opts, 'customAttributes'),
    })
    try {
        validateCustomSlotEntries(entries, resource.attributes)
        await resource.writeSlots(entries, {
            clearUnlisted: true,
        })
        return resource
    } catch (error) {
        resource.dispose()
        throw error
    }
}

function computeRemainingBudget(budget, explicitLimit) {
    const limitBytes = readObjectProperty(budget, 'limitBytes')
    const liveBytes = readObjectProperty(budget, 'liveBytes')
    const budgetRemaining = Number.isFinite(limitBytes) && Number.isFinite(liveBytes)
        ? Math.max(0, limitBytes - liveBytes)
        : Infinity
    const validatedLimit = validateBudgetLimit(explicitLimit, 'remainingGpuBudgetBytes')
    return Math.min(budgetRemaining, validatedLimit)
}

/**
 * Decode a narrow DC-only PLY byte buffer and allocate a fresh Gaussian
 * `PointResource` under the supplied `GpuMemoryBudget`.
 */
export async function loadGaussianPlyIntoPointResource(backend, bytes, options = {}) {
    const opts = isRecord(options) ? options : {}
    const budget = ownProp(opts, 'budget') || new GpuMemoryBudget()
    const profile = ownProp(opts, 'profile')
    const inputBudgetBytes = ownProp(opts, 'inputBudgetBytes')
    const remainingGpuBudgetBytes = ownProp(opts, 'remainingGpuBudgetBytes')
    const objectId = ownProp(opts, 'objectId') ?? 0
    const decoded = decodeGaussianPly(bytes, {
        profile,
        inputBudgetBytes,
        remainingGpuBudgetBytes: computeRemainingBudget(budget, remainingGpuBudgetBytes),
        objectId,
    })
    const resource = await createGaussianPointResource(backend, decoded.points, {
        id: ownProp(opts, 'id'),
        budget,
        idAllocator: ownProp(opts, 'idAllocator'),
        width: ownProp(opts, 'width'),
        height: ownProp(opts, 'height'),
        capacity: ownProp(opts, 'capacity'),
        space: ownProp(opts, 'space'),
        localTransform: ownProp(opts, 'localTransform'),
        customAttributes: ownProp(opts, 'customAttributes'),
        customSlotValues: ownProp(opts, 'customSlotValues'),
        objectId,
    })
    return { resource, decoded }
}

/**
 * Atomically replace a live Gaussian `PointResource` with a decoded DC-only
 * PLY buffer. Validates the target resource, PLY bytes, custom slot payloads,
 * dimensions, and simultaneous old+new GPU budgets before staging; on any
 * malformed input or budget refusal, the prior resource remains intact and
 * drawable at its prior revision and live handle set.
 */
export async function replacePointResourceFromGaussianPly(resource, bytes, options = {}) {
    if (!isRecord(resource) || readObjectProperty(resource, 'disposed')) {
        throw new GaussianPlyError('disposed-resource', 'cannot replace a disposed PointResource')
    }
    if (resource.kind !== 'gaussians') {
        throw new GaussianPlyError('invalid-resource-kind', `cannot replace '${describeValue(resource.kind)}' PointResource with Gaussian PLY data`)
    }
    const opts = isRecord(options) ? options : {}
    const budget = resource.budget
    const objectId = ownProp(opts, 'objectId') ?? resource.objectId
    const decoded = decodeGaussianPly(bytes, {
        profile: ownProp(opts, 'profile'),
        inputBudgetBytes: ownProp(opts, 'inputBudgetBytes'),
        remainingGpuBudgetBytes: computeRemainingBudget(budget, ownProp(opts, 'remainingGpuBudgetBytes')),
        objectId,
    })
    const { width, height } = computeGaussianStorageDimensions(decoded.count, opts)
    const capacity = ownProp(opts, 'capacity') ?? decoded.count
    if (!Number.isSafeInteger(capacity) || capacity < decoded.count || capacity > width * height) {
        throw new GaussianPlyError('invalid-capacity', `replacement capacity ${describeValue(capacity)} must be in [${decoded.count}, ${width * height}]`)
    }
    if (resource.isLegacyAttached && (width !== resource.width || height !== resource.height)) {
        throw new GaussianPlyError(
            'layout-dimensions-mismatch',
            `legacy-attached PointResource replacement dimensions ${width}x${height} must match ${resource.width}x${resource.height}`
        )
    }

    // Pre-build and pre-validate all slot entries before staging replacement
    // storage so caller errors never leave a resized empty resource.
    const entries = pointsToSlotEntries(decoded.points, decoded.count, ownProp(opts, 'customSlotValues'))
    validateCustomSlotEntries(entries, resource.attributes)

    const needsResize = width !== resource.width || height !== resource.height || capacity !== resource.capacity
    if (needsResize || ownProp(opts, 'forceRestage') !== false) {
        await resource.stageReplaceOwnedAttributes({
            width,
            height,
            capacity,
            preserveContents: false,
        })
    }
    await resource.writeSlots(entries, {
        clearUnlisted: true,
    })
    return { resource, decoded }
}

function validateGaussianSourceMetadata(loaded, options = {}) {
    const pointAttributeLayout = ownProp(loaded, 'pointAttributeLayout')
    if (!pointAttributeLayout || ownProp(pointAttributeLayout, 'kind') !== 'gaussians') {
        throw new GaussianPlyError('invalid-layout-kind', 'package pointAttributeLayout must declare kind "gaussians"')
    }
    const assets = ownProp(loaded, 'assets')
    const metaBytes = getAssetEntry(assets, GAUSSIAN_SOURCE_METADATA_ASSET)
    const metaInspected = inspectUint8Array(metaBytes)
    if (!metaInspected.match) {
        throw new GaussianPlyError('missing-source-metadata', `package is missing '${GAUSSIAN_SOURCE_METADATA_ASSET}'`)
    }
    if (!metaInspected.valid) {
        throw new GaussianPlyError('invalid-source-metadata', `'${GAUSSIAN_SOURCE_METADATA_ASSET}' uses a detached buffer`)
    }
    const metaView = new Uint8Array(metaInspected.buffer, metaInspected.byteOffset, metaInspected.byteLength)
    let metadata
    try {
        metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(metaView))
    } catch (error) {
        const detail = typeof error?.message === 'string' ? error.message : describeValue(error)
        throw new GaussianPlyError('invalid-source-metadata', `failed to parse '${GAUSSIAN_SOURCE_METADATA_ASSET}': ${detail}`)
    }
    if (!isRecord(metadata) || ownProp(metadata, 'version') !== GAUSSIAN_SOURCE_METADATA_VERSION) {
        throw new GaussianPlyError('invalid-source-metadata', 'unsupported gaussian-source metadata version')
    }
    const profile = ownProp(metadata, 'profile')
    assertValidProfile(profile)
    const objectId = ownProp(metadata, 'objectId')
    if (
        objectId !== undefined &&
        (!Number.isInteger(objectId) || objectId < 0 || objectId > MAX_OBJECT_ID)
    ) {
        throw new GaussianPlyError('invalid-source-metadata', 'gaussian-source metadata objectId must be a uint32 integer')
    }
    const localTransform = ownProp(metadata, 'localTransform')
    if (localTransform !== undefined) {
        let validTransform = safeArrayLength(localTransform) === 16
        if (validTransform) {
            for (let i = 0; i < 16; i++) {
                if (!Object.hasOwn(localTransform, i)) {
                    validTransform = false
                    break
                }
                const v = localTransform[i]
                if (typeof v !== 'number' || !Number.isFinite(v)) {
                    validTransform = false
                    break
                }
            }
        }
        if (!validTransform) {
            throw new GaussianPlyError('invalid-source-metadata', 'gaussian-source metadata localTransform must be 16 finite numbers')
        }
    }
    const operatorParams = ownProp(metadata, 'operatorParams')
    if (operatorParams !== undefined && !isRecord(operatorParams)) {
        throw new GaussianPlyError('invalid-source-metadata', 'gaussian-source metadata operatorParams must be a plain object')
    }

    let plyBytes = null
    const kind = ownProp(metadata, 'kind')
    if (kind === 'ply') {
        const assetPath = ownProp(metadata, 'sourceAsset')
        if (!isSafePlyAssetPath(assetPath)) {
            throw new GaussianPlyError('invalid-source-asset', `PLY sourceAsset must be a normalized assets/*.ply path, got '${describeValue(assetPath)}'`)
        }
        const raw = getAssetEntry(assets, assetPath)
        const rawInspected = inspectUint8Array(raw)
        if (!rawInspected.match) {
            throw new GaussianPlyError('missing-source-ply', `package is missing PLY source asset '${assetPath}'`)
        }
        if (!rawInspected.valid) {
            throw new GaussianPlyError('invalid-input', `PLY source asset '${assetPath}' uses a detached buffer`)
        }
        const rawView = new Uint8Array(rawInspected.buffer, rawInspected.byteOffset, rawInspected.byteLength)
        decodeGaussianPly(rawView, {
            profile,
            inputBudgetBytes: ownProp(options, 'inputBudgetBytes'),
            remainingGpuBudgetBytes: computeRemainingBudget(ownProp(options, 'budget'), ownProp(options, 'remainingGpuBudgetBytes')),
            objectId: objectId ?? 0,
        })
        plyBytes = new Uint8Array(rawView)
    } else {
        const seed = ownProp(metadata, 'seed')
        if (kind !== 'procedural' || !Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF) {
            throw new GaussianPlyError('invalid-source-metadata', 'gaussian-source metadata must be kind "ply" or "procedural" with uint32 seed')
        }
    }

    return { metadata, plyBytes }
}

/**
 * Export a Gaussian `PointResource` alongside its source provenance (either raw
 * DC-only PLY bytes or procedural seed, profile, and operator parameters) and
 * all declared built-in + unknown custom attributes into a Portable v2 package
 * file map.
 */
export async function exportGaussianSourcePackage(resource, basePackageFiles, sourceSpec, options = {}) {
    if (!isRecord(resource) || readObjectProperty(resource, 'disposed')) {
        throw new GaussianPlyError('disposed-resource', 'cannot export a disposed PointResource')
    }
    if (resource.kind !== 'gaussians') {
        throw new GaussianPlyError('invalid-resource-kind', `exportGaussianSourcePackage requires a 'gaussians' PointResource, got '${describeValue(resource.kind)}'`)
    }
    if (!isRecord(sourceSpec)) {
        throw new GaussianPlyError('invalid-source-spec', 'sourceSpec must be an object describing ply or procedural source')
    }
    const kind = ownProp(sourceSpec, 'kind')
    if (kind !== 'ply' && kind !== 'procedural') {
        throw new GaussianPlyError('invalid-source-spec', `sourceSpec.kind must be 'ply' or 'procedural', got '${describeValue(kind)}'`)
    }
    const rawProfile = ownProp(sourceSpec, 'profile')
    const profile = rawProfile === undefined ? GAUSSIAN_PLY_PROFILE : rawProfile
    assertValidProfile(profile)

    const opts = isRecord(options) ? options : {}
    const baseLoaded = isRecord(basePackageFiles) && Object.hasOwn(basePackageFiles, 'files')
        ? basePackageFiles
        : loadPortablePackage(basePackageFiles, { backend: ownProp(opts, 'backendProfile') ?? ownProp(opts, 'backend') })
    const baseDiagnostics = ownProp(baseLoaded, 'diagnostics')
    if (!ownProp(baseLoaded, 'definition') || safeArrayLength(baseDiagnostics) !== 0) {
        throw new GaussianPlyError('invalid-base-package', `base package failed to load: ${formatDiagnosticsSafe(baseDiagnostics)}`)
    }

    const enrichedFiles = packageFiles(baseLoaded)
    const rawTransform = resource.localTransform
    const localTransform = []
    if (Array.isArray(rawTransform)) {
        const len = safeArrayLength(rawTransform)
        for (let i = 0; i < len; i++) appendOwnArrayItem(localTransform, rawTransform[i])
    } else {
        const inspectedTransform = inspectNumericTypedArray(rawTransform)
        if (inspectedTransform.match && inspectedTransform.valid) {
            for (let i = 0; i < inspectedTransform.length; i++) {
                appendOwnArrayItem(localTransform, TYPED_ARRAY_AT.call(rawTransform, i))
            }
        }
    }
    const metadata = {
        version: GAUSSIAN_SOURCE_METADATA_VERSION,
        kind,
        profile,
        objectId: resource.objectId,
        localTransform,
    }

    const rawOperatorParams = ownProp(sourceSpec, 'operatorParams')
    if (kind === 'ply') {
        const plyBytes = toUint8Array(ownProp(sourceSpec, 'plyBytes'))
        // Verify source bytes conform to the narrow DC-only profile before saving.
        decodeGaussianPly(plyBytes, { profile, objectId: resource.objectId })
        const plyAssetPath = ownProp(sourceSpec, 'sourceAsset') ?? GAUSSIAN_SOURCE_PLY_ASSET
        if (!isSafePlyAssetPath(plyAssetPath)) {
            throw new GaussianPlyError('invalid-source-asset', `PLY sourceAsset must be a normalized assets/*.ply path, got '${describeValue(plyAssetPath)}'`)
        }
        metadata.sourceAsset = plyAssetPath
        if (rawOperatorParams !== undefined) {
            if (!isRecord(rawOperatorParams)) {
                throw new GaussianPlyError('invalid-source-spec', 'sourceSpec.operatorParams must be a plain object')
            }
            metadata.operatorParams = clonePlainJsonObject(rawOperatorParams, 'sourceSpec.operatorParams')
        }
        MAP_SET.call(enrichedFiles, plyAssetPath, new Uint8Array(plyBytes))
    } else {
        const seed = ownProp(sourceSpec, 'seed')
        if (!Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF) {
            throw new GaussianPlyError('invalid-source-spec', 'procedural sourceSpec requires an unsigned 32-bit integer seed')
        }
        if (rawOperatorParams !== undefined && !isRecord(rawOperatorParams)) {
            throw new GaussianPlyError('invalid-source-spec', 'sourceSpec.operatorParams must be a plain object')
        }
        metadata.seed = seed
        metadata.operatorParams = clonePlainJsonObject(rawOperatorParams ?? {}, 'sourceSpec.operatorParams')
    }

    MAP_SET.call(enrichedFiles, GAUSSIAN_SOURCE_METADATA_ASSET, new TextEncoder().encode(`${JSON.stringify(metadata, null, 2)}\n`))
    const exported = await resource.exportToPortablePackage(enrichedFiles, opts)
    return {
        ...exported,
        sourceMetadata: metadata,
    }
}

/**
 * Reopen a saved Portable v2 Gaussian package, restoring both the typed
 * `PointResource` (including unknown declared custom attributes) and its
 * validated source metadata / PLY bytes.
 */
export async function importGaussianSourcePackage(backend, packageInput, options = {}) {
    const opts = isRecord(options) ? options : {}
    const loaded = isRecord(packageInput) && Object.hasOwn(packageInput, 'files') && Object.hasOwn(packageInput, 'diagnostics')
        ? packageInput
        : loadPortablePackage(packageInput, { backend: ownProp(opts, 'backendProfile'), requirePointPayloads: true })
    const loadedDiagnostics = ownProp(loaded, 'diagnostics')
    if (!ownProp(loaded, 'definition') || safeArrayLength(loadedDiagnostics) !== 0) {
        throw new GaussianPlyError('invalid-package', `package failed to load: ${formatDiagnosticsSafe(loadedDiagnostics)}`)
    }

    const { metadata, plyBytes } = validateGaussianSourceMetadata(loaded, opts)
    const resource = await PointResource.fromPortablePackage(loaded, {
        ...opts,
        backend,
        localTransform: ownProp(opts, 'localTransform') ?? ownProp(metadata, 'localTransform'),
        objectId: ownProp(opts, 'objectId') ?? ownProp(metadata, 'objectId'),
    })
    return {
        resource,
        sourceMetadata: metadata,
        plyBytes,
        loaded,
    }
}

/**
 * Atomically replace a live Gaussian `PointResource` from a saved Portable v2
 * Gaussian package. Validates both source metadata/PLY bytes and typed-point
 * attribute layout compatibility before allocating or mutating live state.
 */
export async function replacePointResourceFromGaussianSourcePackage(resource, packageInput, options = {}) {
    if (!isRecord(resource) || readObjectProperty(resource, 'disposed')) {
        throw new GaussianPlyError('disposed-resource', 'cannot replace a disposed PointResource')
    }
    if (resource.kind !== 'gaussians') {
        throw new GaussianPlyError('invalid-resource-kind', `cannot replace '${describeValue(resource.kind)}' PointResource with Gaussian source package`)
    }
    const opts = isRecord(options) ? options : {}
    const loaded = isRecord(packageInput) && Object.hasOwn(packageInput, 'files') && Object.hasOwn(packageInput, 'diagnostics')
        ? packageInput
        : loadPortablePackage(packageInput, { backend: ownProp(opts, 'backendProfile') ?? ownProp(opts, 'backend'), requirePointPayloads: true })
    const loadedDiagnostics = ownProp(loaded, 'diagnostics')
    if (!ownProp(loaded, 'definition') || safeArrayLength(loadedDiagnostics) !== 0) {
        throw new GaussianPlyError('invalid-package', `package failed to load: ${formatDiagnosticsSafe(loadedDiagnostics)}`)
    }

    const { metadata, plyBytes } = validateGaussianSourceMetadata(loaded, {
        ...opts,
        budget: resource.budget,
    })
    const replaced = await resource.replaceFromPortablePackage(loaded, opts)
    return {
        resource,
        replaced,
        sourceMetadata: metadata,
        plyBytes,
        loaded,
    }
}
