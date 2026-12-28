/**
 * Typed Point Resource Runtime
 *
 * Adapts existing pointsEmit emitters into typed RGBA-only point resources that
 * feed pointsBillboardRender without altering legacy framing, W respawn markers,
 * velocity payloads, or premultiplied sRGB RGBA8 bytes.
 *
 * Key contracts:
 * - Owned textures use `rgba32f` and `rgba8`. Borrowed half-float MRT
 *   attachments expose the same float32 tuples as full-float attachments.
 * - Exact unsigned RGBA32F identity limbs:
 *     R = floor(objectId / 65536), G = objectId % 65536    (uint32, [0, 2^32 - 1])
 *     B = floor(birthId / 16777216), A = birthId % 16777216 (uint48, [0, 2^48 - 1])
 *   Read via unfiltered texelFetch / textureLoad and compared lexicographically
 *   without float recombination.
 * - Preflight counter exhaustion before mutating state, preserving prior revision.
 * - Zero Gaussian (scale / rotation) allocation for ordinary point resources;
 *   explicit refusal if rendered as Gaussians without conversion.
 * - Separate unfiltered RGBA32F straight-linear color adapter from legacy
 *   premultiplied sRGB RGBA8 using IEC 61966-2-1 sRGB decoding.
 * - Declared operator semantics preserving unknown custom attributes by identity
 *   across compaction, row boundaries, center edits, kills, and slot reuse.
 */

import { decodeSrgb, DISPLAY_P3_GLSL, DISPLAY_P3_WGSL } from './display-p3-conversion.js'
import {
    GpuMemoryBudget,
    alignBytes,
    computeTextureBytes,
} from './gpu-memory-budget.js'
import { POINT_ATTRIBUTE_LAYOUT_VERSION } from '../portable/grammar.js'
import {
    PointAttributeLayoutError,
    checkPointAttributeLayoutCompatibility,
    decodePointAttributePayload,
    encodePointAttributePayload,
    normalizePointAttributeLayout,
    validatePackagePointAttributePayloads,
} from '../portable/point-attribute-layout.js'
import { loadPortablePackage, packageFiles } from '../portable/package.js'

export const OBJECT_ID_LO_RADIX = 65536
export const BIRTH_ID_LO_RADIX = 16777216
export const MAX_POINT_OBJECT_ID = 0xFFFFFFFF
export const MAX_POINT_BIRTH_ID = 0xFFFFFFFFFFFF

export const ALLOWED_POINT_TEXTURE_FORMATS = Object.freeze(['rgba32f', 'rgba8'])
export const POINT_TOPOLOGY_CHANGES = Object.freeze(['none', 'compact', 'respawn', 'rebuild'])
export const POINT_RESOURCE_KINDS = Object.freeze(['points', 'gaussians'])
export const GAUSSIAN_ATTRIBUTE_NAMES = Object.freeze(['scale', 'rotation'])

const VALID_POINT_FORMATS = new Set(ALLOWED_POINT_TEXTURE_FORMATS)
const VALID_TOPOLOGY_CHANGES = new Set(POINT_TOPOLOGY_CHANGES)
const VALID_KINDS = new Set(POINT_RESOURCE_KINDS)
const BUILTIN_ATTRIBUTE_NAMES = new Set([
    'xyz',
    'vel',
    'legacyRgba',
    'ids',
    'linearColor',
    'scale',
    'rotation',
])
const CORE_REQUIRED_ATTRIBUTE_NAMES = new Set(['xyz', 'vel', 'legacyRgba', 'ids'])
const GAUSSIAN_REQUIRED_ATTRIBUTE_NAMES = new Set(['linearColor', 'scale', 'rotation'])

const IDENTITY_MAT4 = Object.freeze([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
])

export const GLSL_DECODE_LEGACY_PREMUL_RGBA8_TO_LINEAR = `
float nmPointDecodeSrgb(float c) {
    return c <= 0.04045 ? (c / 12.92) : pow((c + 0.055) / 1.055, 2.4);
}
vec4 nmDecodeLegacyPremulRgba8ToLinear(vec4 s) {
    if (s.a <= 0.0) {
        return vec4(0.0);
    }
    vec3 straight = clamp(s.rgb / s.a, 0.0, 1.0);
    return vec4(
        nmPointDecodeSrgb(straight.r),
        nmPointDecodeSrgb(straight.g),
        nmPointDecodeSrgb(straight.b),
        s.a
    );
}
`.trim()

export const WGSL_DECODE_LEGACY_PREMUL_RGBA8_TO_LINEAR = `
fn nmPointDecodeSrgb(c: f32) -> f32 {
    return select(pow((c + 0.055) / 1.055, 2.4), c / 12.92, c <= 0.04045);
}
fn nmDecodeLegacyPremulRgba8ToLinear(s: vec4<f32>) -> vec4<f32> {
    if (s.a <= 0.0) {
        return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
    let straight = clamp(s.rgb / s.a, vec3<f32>(0.0), vec3<f32>(1.0));
    return vec4<f32>(
        nmPointDecodeSrgb(straight.r),
        nmPointDecodeSrgb(straight.g),
        nmPointDecodeSrgb(straight.b),
        s.a
    );
}
`.trim()

export const GLSL_COMPARE_POINT_ID_LIMBS = `
float nmComparePointIdLimbs(vec4 a, vec4 b) {
    if (a.r != b.r) return a.r < b.r ? -1.0 : 1.0;
    if (a.g != b.g) return a.g < b.g ? -1.0 : 1.0;
    if (a.b != b.b) return a.b < b.b ? -1.0 : 1.0;
    if (a.a != b.a) return a.a < b.a ? -1.0 : 1.0;
    return 0.0;
}
`.trim()

export const WGSL_COMPARE_POINT_ID_LIMBS = `
fn nmComparePointIdLimbs(a: vec4<f32>, b: vec4<f32>) -> f32 {
    if (a.x != b.x) { return select(1.0, -1.0, a.x < b.x); }
    if (a.y != b.y) { return select(1.0, -1.0, a.y < b.y); }
    if (a.z != b.z) { return select(1.0, -1.0, a.z < b.z); }
    if (a.w != b.w) { return select(1.0, -1.0, a.w < b.w); }
    return 0.0;
}
`.trim()

export class PointResourceError extends Error {
    constructor(message, code = 'POINT_RESOURCE_ERROR', details = {}) {
        super(message)
        this.name = 'PointResourceError'
        this.code = code
        Object.assign(this, details)
    }
}

export class PointIdExhaustedError extends RangeError {
    constructor(message, code, details = {}) {
        super(message)
        this.name = 'PointIdExhaustedError'
        this.code = code
        Object.assign(this, details)
    }
}

export class PointOperatorContractError extends Error {
    constructor(message, code = 'POINT_OPERATOR_CONTRACT_ERROR', details = {}) {
        super(message)
        this.name = 'PointOperatorContractError'
        this.code = code
        Object.assign(this, details)
    }
}

export function formatValue(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return Object.prototype.toString.call(value)
    }
}

function isNumericArrayOrTypedArray(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

function assertPointIdLimbTuple(tuple, label) {
    if (!isNumericArrayOrTypedArray(tuple) || tuple.length < 4) {
        throw new TypeError(`comparePointIdLimbs ${label} must be a 4-element Array or numeric TypedArray`)
    }
    const isArray = Array.isArray(tuple)
    for (let i = 0; i < 4; i++) {
        const value = isArray ? (Object.hasOwn(tuple, i) ? tuple[i] : undefined) : tuple[i]
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw new RangeError(`comparePointIdLimbs ${label}[${i}] must be a finite number, got ${formatValue(value)}`)
        }
    }
}

export function assertRgbaPointFormat(format, label = 'point attribute') {
    if (typeof format !== 'string' || !VALID_POINT_FORMATS.has(format)) {
        throw new TypeError(
            `${formatValue(label)} must use an RGBA point texture format ('rgba32f' or 'rgba8'), got ${formatValue(format)}`
        )
    }
    return format
}

export function assertValidObjectId(objectId) {
    if (typeof objectId !== 'number' || !Number.isSafeInteger(objectId) || objectId < 0 || objectId > MAX_POINT_OBJECT_ID) {
        throw new RangeError(`objectId must be an integer in [0, ${MAX_POINT_OBJECT_ID}], got ${formatValue(objectId)}`)
    }
    return objectId
}

export function assertValidBirthId(birthId) {
    if (typeof birthId !== 'number' || !Number.isSafeInteger(birthId) || birthId < 0 || birthId > MAX_POINT_BIRTH_ID) {
        throw new RangeError(`birthId must be an integer in [0, ${MAX_POINT_BIRTH_ID}], got ${formatValue(birthId)}`)
    }
    return birthId
}

/**
 * Encode exact unsigned (objectId, birthId) pair into 4 exact float32 integer limbs:
 *   R = floor(objectId / 65536), G = objectId % 65536
 *   B = floor(birthId / 16777216), A = birthId % 16777216
 */
export function encodePointIdLimbs(objectId, birthId, target = null, offset = 0) {
    assertValidObjectId(objectId)
    assertValidBirthId(birthId)
    const r = Math.floor(objectId / OBJECT_ID_LO_RADIX)
    const g = objectId % OBJECT_ID_LO_RADIX
    const b = Math.floor(birthId / BIRTH_ID_LO_RADIX)
    const a = birthId % BIRTH_ID_LO_RADIX
    if (target !== null && target !== undefined) {
        if (!isNumericArrayOrTypedArray(target)) {
            throw new TypeError('encodePointIdLimbs target must be an Array or numeric TypedArray')
        }
        if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
            throw new RangeError(`encodePointIdLimbs offset must be a non-negative safe integer, got ${formatValue(offset)}`)
        }
        if (ArrayBuffer.isView(target) && offset + 4 > target.length) {
            throw new RangeError(`encodePointIdLimbs target length ${target.length} is too small for offset ${offset}`)
        }
        if (ArrayBuffer.isView(target) && target.BYTES_PER_ELEMENT < 4) {
            const max = target instanceof Int8Array ? 127 : target instanceof Int16Array ? 32767 :
                target.BYTES_PER_ELEMENT === 1 ? 255 : 65535
            const half = typeof Float16Array !== 'undefined' && target instanceof Float16Array
            if ([r, g, b, a].some(value => half ? Math.f16round(value) !== value : value > max)) {
                throw new RangeError('encodePointIdLimbs target cannot represent the identity exactly')
            }
        }
        target[offset] = r
        target[offset + 1] = g
        target[offset + 2] = b
        target[offset + 3] = a
        return target
    }
    return [r, g, b, a]
}

/**
 * Decode 4 unsigned RGBA32F identity limbs back into exact JS integers.
 */
export function decodePointIdLimbs(r, g, b, a) {
    const limbs = [
        [r, 'R', 0, OBJECT_ID_LO_RADIX - 1],
        [g, 'G', 0, OBJECT_ID_LO_RADIX - 1],
        [b, 'B', 0, BIRTH_ID_LO_RADIX - 1],
        [a, 'A', 0, BIRTH_ID_LO_RADIX - 1],
    ]
    for (const [value, channel, min, max] of limbs) {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
            throw new RangeError(`Invalid RGBA32F ID limb ${channel}: expected integer in [${min}, ${max}], got ${formatValue(value)}`)
        }
    }
    return {
        objectId: r * OBJECT_ID_LO_RADIX + g,
        birthId: b * BIRTH_ID_LO_RADIX + a,
    }
}

/**
 * Compare two RGBA32F identity limb tuples lexicographically without float recombination.
 */
export function comparePointIdLimbs(a, b) {
    assertPointIdLimbTuple(a, 'a')
    assertPointIdLimbTuple(b, 'b')
    for (let i = 0; i < 4; i++) {
        if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
    }
    return 0
}

export function pointIdKey(objectId, birthId) {
    assertValidObjectId(objectId)
    assertValidBirthId(birthId)
    return `${objectId}:${birthId}`
}

/**
 * Double-precision reference oracle converting legacy premultiplied sRGB RGBA8
 * bytes into straight linear sRGB RGB + opacity in [0, 1].
 *
 * alpha == 0 -> [0, 0, 0, 0]
 * else -> [decodeSrgb(clamp(r/a, 0, 1)), decodeSrgb(clamp(g/a, 0, 1)), decodeSrgb(clamp(b/a, 0, 1)), a / 255]
 */
export function decodeLegacyPremulRgba8ToLinear(r8, g8, b8, a8) {
    for (const [value, channel] of [[r8, 'r'], [g8, 'g'], [b8, 'b'], [a8, 'a']]) {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255) {
            throw new RangeError(`RGBA8 channel ${channel} must be an integer in [0, 255], got ${formatValue(value)}`)
        }
    }
    if (a8 === 0) {
        return [0, 0, 0, 0]
    }
    const alpha = a8 / 255
    const toLinear = (c8) => {
        const straight = Math.min(1, Math.max(0, (c8 / 255) / alpha))
        return decodeSrgb(straight)
    }
    return [toLinear(r8), toLinear(g8), toLinear(b8), alpha]
}

function ownProp(obj, key) {
    return obj && typeof obj === 'object' && !Array.isArray(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function readInstanceProp(obj, key) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined
    let cur = obj
    while (cur && cur !== Object.prototype) {
        if (Object.hasOwn(cur, key)) {
            return Reflect.get(cur, key, obj)
        }
        cur = Object.getPrototypeOf(cur)
    }
    return undefined
}

/**
 * Monotonic, non-reusing allocator for 32-bit objectIds and 48-bit per-object birthIds.
 * Preflights full batch capacity before advancing any counter.
 */
export class PointIdAllocator {
    constructor(options = {}) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
        const initialObjectId = ownProp(opts, 'initialObjectId') === undefined ? 0 : ownProp(opts, 'initialObjectId')
        const initialBirthId = ownProp(opts, 'initialBirthId') === undefined ? 0 : ownProp(opts, 'initialBirthId')
        if (!Number.isSafeInteger(initialObjectId) || initialObjectId < 0 || initialObjectId > MAX_POINT_OBJECT_ID + 1) {
            throw new RangeError(`initialObjectId out of range: ${formatValue(initialObjectId)}`)
        }
        if (!Number.isSafeInteger(initialBirthId) || initialBirthId < 0 || initialBirthId > MAX_POINT_BIRTH_ID + 1) {
            throw new RangeError(`initialBirthId out of range: ${formatValue(initialBirthId)}`)
        }
        this._nextObjectId = initialObjectId
        this._defaultInitialBirthId = initialBirthId
        this._birthCounters = new Map()
    }

    get nextObjectId() {
        return this._nextObjectId
    }

    remainingObjectIds() {
        return Math.max(0, (MAX_POINT_OBJECT_ID + 1) - this._nextObjectId)
    }

    preflightObjectIds(count = 1) {
        if (!Number.isSafeInteger(count) || count < 0) {
            throw new RangeError(`objectId count must be a non-negative safe integer, got ${formatValue(count)}`)
        }
        const remaining = this.remainingObjectIds()
        if (count > remaining) {
            throw new PointIdExhaustedError(
                `objectId counter exhausted: requested ${count}, remaining ${remaining}`,
                'POINT_OBJECT_ID_EXHAUSTED',
                { requested: count, remaining, nextObjectId: this._nextObjectId }
            )
        }
        return true
    }

    allocateObjectId(initialBirthId = this._defaultInitialBirthId) {
        this.preflightObjectIds(1)
        const objectId = this._nextObjectId
        if (!Number.isSafeInteger(initialBirthId) || initialBirthId < 0 || initialBirthId > MAX_POINT_BIRTH_ID + 1) {
            throw new RangeError(`initialBirthId out of range: ${formatValue(initialBirthId)}`)
        }
        this._nextObjectId += 1
        this._birthCounters.set(objectId, initialBirthId)
        return objectId
    }

    registerObjectId(objectId, initialBirthId = this._defaultInitialBirthId) {
        assertValidObjectId(objectId)
        if (!Number.isSafeInteger(initialBirthId) || initialBirthId < 0 || initialBirthId > MAX_POINT_BIRTH_ID + 1) {
            throw new RangeError(`initialBirthId out of range: ${formatValue(initialBirthId)}`)
        }
        if (!this._birthCounters.has(objectId)) {
            this._birthCounters.set(objectId, initialBirthId)
        }
        if (objectId >= this._nextObjectId) {
            this._nextObjectId = objectId + 1
        }
        return objectId
    }

    nextBirthIdFor(objectId) {
        assertValidObjectId(objectId)
        if (!this._birthCounters.has(objectId)) {
            this._birthCounters.set(objectId, this._defaultInitialBirthId)
        }
        return this._birthCounters.get(objectId)
    }

    remainingBirthIds(objectId) {
        const next = this.nextBirthIdFor(objectId)
        return Math.max(0, (MAX_POINT_BIRTH_ID + 1) - next)
    }

    preflightBirthIds(objectId, count = 1) {
        assertValidObjectId(objectId)
        if (!Number.isSafeInteger(count) || count < 0) {
            throw new RangeError(`birthId count must be a non-negative safe integer, got ${formatValue(count)}`)
        }
        const remaining = this.remainingBirthIds(objectId)
        if (count > remaining) {
            throw new PointIdExhaustedError(
                `birthId counter exhausted for object ${objectId}: requested ${count}, remaining ${remaining}`,
                'POINT_BIRTH_ID_EXHAUSTED',
                { objectId, requested: count, remaining, nextBirthId: this.nextBirthIdFor(objectId) }
            )
        }
        return true
    }

    allocateBirthIds(objectId, count = 1) {
        this.preflightBirthIds(objectId, count)
        const start = this.nextBirthIdFor(objectId)
        const out = new Array(count)
        for (let i = 0; i < count; i++) {
            out[i] = start + i
        }
        this._birthCounters.set(objectId, start + count)
        return out
    }

    allocateBirthId(objectId) {
        return this.allocateBirthIds(objectId, 1)[0]
    }

    observeBirthId(objectId, birthId) {
        assertValidObjectId(objectId)
        assertValidBirthId(birthId)
        const current = this.nextBirthIdFor(objectId)
        if (birthId >= current) {
            this._birthCounters.set(objectId, birthId + 1)
        }
    }
}

/**
 * Assert that a point resource has explicitly provided Gaussian attributes
 * (`scale` and `rotation`). Ordinary point resources are refused until
 * explicitly converted.
 */
export function assertGaussianRenderable(resource) {
    if (!resource || typeof resource !== 'object' || Array.isArray(resource)) {
        throw new TypeError('assertGaussianRenderable requires a PointResource instance')
    }
    const kind = readInstanceProp(resource, 'kind')
    const rawAttrs = readInstanceProp(resource, 'attributes')
    const attrs = rawAttrs && typeof rawAttrs === 'object' && !Array.isArray(rawAttrs) ? rawAttrs : {}
    const hasScale = Boolean(ownProp(attrs, 'scale'))
    const hasRotation = Boolean(ownProp(attrs, 'rotation'))
    if (kind !== 'gaussians' || !hasScale || !hasRotation) {
        throw new PointResourceError(
            'Ordinary point resources cannot be rendered as Gaussians without explicit conversion supplying scale and rotation',
            'POINT_RESOURCE_NOT_GAUSSIAN',
            { kind, hasScale, hasRotation }
        )
    }
    return true
}

function assertPointAttributeKind(kind, attributes) {
    if (kind === 'points') {
        for (const attr of attributes) {
            if (GAUSSIAN_ATTRIBUTE_NAMES.includes(attr.name)) {
                throw new PointResourceError(
                    `Ordinary point resource cannot declare Gaussian attribute "${attr.name}"`,
                    'POINT_RESOURCE_NOT_GAUSSIAN'
                )
            }
        }
    }
}

/**
 * Validate a declared point operator contract against a resource's live attributes.
 * Refuses undeclared attribute loss, invalid topology changes, non-RGBA creates,
 * missing inputs, and Gaussian operators applied to ordinary points.
 */
export function validatePointOperator(operator, resourceAttributes, options = {}) {
    if (!operator || typeof operator !== 'object' || Array.isArray(operator)) {
        throw new PointOperatorContractError('Point operator must be an object')
    }
    const operatorName = ownProp(operator, 'name')
    if (typeof operatorName !== 'string' || operatorName.trim().length === 0) {
        throw new PointOperatorContractError('Point operator requires a non-empty name')
    }
    const topologyChange = ownProp(operator, 'topologyChange')
    if (!VALID_TOPOLOGY_CHANGES.has(topologyChange)) {
        throw new PointOperatorContractError(
            `Operator "${operatorName}" has invalid topologyChange "${formatValue(topologyChange)}"`
        )
    }

    const toNameArray = (value, field) => {
        if (value === undefined) return []
        if (!Array.isArray(value)) {
            throw new PointOperatorContractError(`Operator "${operatorName}" field "${field}" must be a string array`)
        }
        const out = []
        for (let i = 0; i < value.length; i++) {
            if (!Object.hasOwn(value, i) || typeof value[i] !== 'string' || value[i].length === 0) {
                throw new PointOperatorContractError(`Operator "${operatorName}" field "${field}" must be a string array`)
            }
            out.push(value[i])
        }
        return out
    }

    const reads = toNameArray(ownProp(operator, 'reads'), 'reads')
    const writes = toNameArray(ownProp(operator, 'writes'), 'writes')
    const drops = toNameArray(ownProp(operator, 'drops'), 'drops')
    const rawCreates = ownProp(operator, 'creates')
    const createsRaw = rawCreates === undefined ? [] : rawCreates
    if (!Array.isArray(createsRaw)) {
        throw new PointOperatorContractError(`Operator "${operatorName}" field "creates" must be an array`)
    }
    const creates = []
    for (let i = 0; i < createsRaw.length; i++) {
        if (!Object.hasOwn(createsRaw, i)) {
            throw new PointOperatorContractError(`Operator "${operatorName}" has invalid creates entry`)
        }
        const entry = createsRaw[i]
        if (typeof entry === 'string') {
            creates.push({ name: entry, format: 'rgba32f' })
            continue
        }
        const entryName = ownProp(entry, 'name')
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entryName !== 'string' || entryName.length === 0) {
            throw new PointOperatorContractError(`Operator "${operatorName}" has invalid creates entry`)
        }
        const entryFormat = ownProp(entry, 'format')
        assertRgbaPointFormat(entryFormat, `operator "${operatorName}" creates.${entryName}`)
        creates.push({ name: entryName, format: entryFormat, defaultValue: ownProp(entry, 'defaultValue') })
    }

    const rawPreserves = ownProp(operator, 'preserves')
    const preserves = rawPreserves === undefined ? 'all-untouched' : rawPreserves
    let validatedPreserves = 'all-untouched'
    if (preserves !== 'all-untouched') {
        if (!Array.isArray(preserves)) {
            throw new PointOperatorContractError(
                `Operator "${operatorName}" field "preserves" must be 'all-untouched' or a string array`
            )
        }
        validatedPreserves = []
        for (let i = 0; i < preserves.length; i++) {
            if (!Object.hasOwn(preserves, i) || typeof preserves[i] !== 'string' || preserves[i].length === 0) {
                throw new PointOperatorContractError(
                    `Operator "${operatorName}" field "preserves" must be 'all-untouched' or a string array`
                )
            }
            validatedPreserves.push(preserves[i])
        }
    }

    const attrsMap = resourceAttributes && typeof resourceAttributes === 'object' && !Array.isArray(resourceAttributes)
        ? resourceAttributes
        : {}
    const existingNames = new Set(Object.keys(attrsMap))
    const dropSet = new Set(drops)
    const writeSet = new Set(writes)
    const createNames = new Set()
    for (const item of creates) {
        if (createNames.has(item.name)) {
            throw new PointOperatorContractError(
                `Operator "${operatorName}" declares duplicate create attribute "${item.name}"`,
                'POINT_OPERATOR_CONFLICT',
                { operator: operatorName, attribute: item.name }
            )
        }
        createNames.add(item.name)
    }

    const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
    const kind = Object.hasOwn(opts, 'kind') ? opts.kind : undefined
    const requiresGaussian = ownProp(operator, 'requiresGaussian') === true
    if (requiresGaussian) {
        if (kind !== 'gaussians' || !existingNames.has('scale') || !existingNames.has('rotation')) {
            throw new PointResourceError(
                `Operator "${operatorName}" requires a Gaussian point resource with scale and rotation`,
                'POINT_RESOURCE_NOT_GAUSSIAN',
                { operator: operatorName, kind }
            )
        }
    }

    assertPointAttributeKind(kind, creates)
    for (const item of creates) {
        if (dropSet.has(item.name)) {
            throw new PointOperatorContractError(
                `Operator "${operatorName}" cannot both create and drop attribute "${item.name}"`,
                'POINT_OPERATOR_CONFLICT',
                { operator: operatorName, attribute: item.name }
            )
        }
        const existingDesc = ownProp(attrsMap, item.name)
        const existingFormat = ownProp(existingDesc, 'format')
        if (existingFormat && existingFormat !== item.format) {
            throw new PointOperatorContractError(
                `Operator "${operatorName}" creates attribute "${item.name}" as "${item.format}" but existing attribute is "${existingFormat}"`,
                'POINT_OPERATOR_FORMAT_MISMATCH',
                { operator: operatorName, attribute: item.name, expectedFormat: item.format, existingFormat }
            )
        }
    }

    for (const name of reads) {
        if (!existingNames.has(name)) {
            throw new PointOperatorContractError(
                `Operator "${operatorName}" reads missing attribute "${name}"`,
                'POINT_OPERATOR_MISSING_ATTRIBUTE',
                { operator: operatorName, attribute: name }
            )
        }
    }

    for (const name of drops) {
        if (CORE_REQUIRED_ATTRIBUTE_NAMES.has(name) ||
            (kind === 'gaussians' && GAUSSIAN_REQUIRED_ATTRIBUTE_NAMES.has(name))) {
            throw new PointOperatorContractError(
                `Operator "${operatorName}" cannot drop required attribute "${name}"`,
                'POINT_OPERATOR_REQUIRED_ATTRIBUTE_DROP',
                { operator: operatorName, attribute: name }
            )
        }
    }

    for (const name of writes) {
        if (dropSet.has(name)) {
            throw new PointOperatorContractError(
                `Operator "${operatorName}" cannot both write and drop attribute "${name}"`,
                'POINT_OPERATOR_CONFLICT',
                { operator: operatorName, attribute: name }
            )
        }
        if (!existingNames.has(name) && !createNames.has(name)) {
            throw new PointOperatorContractError(
                `Operator "${operatorName}" writes undeclared attribute "${name}"`,
                'POINT_OPERATOR_MISSING_ATTRIBUTE',
                { operator: operatorName, attribute: name }
            )
        }
    }

    if (Array.isArray(validatedPreserves)) {
        const preserveSet = new Set(validatedPreserves)
        for (const name of preserveSet) {
            if (dropSet.has(name)) {
                throw new PointOperatorContractError(
                    `Operator "${operatorName}" cannot both preserve and drop attribute "${name}"`,
                    'POINT_OPERATOR_CONFLICT',
                    { operator: operatorName, attribute: name }
                )
            }
        }
        for (const name of existingNames) {
            if (!writeSet.has(name) && !dropSet.has(name) && !preserveSet.has(name)) {
                throw new PointOperatorContractError(
                    `Operator "${operatorName}" would drop untouched attribute "${name}" without declaring it in drops`,
                    'POINT_OPERATOR_UNDECLARED_DROP',
                    { operator: operatorName, attribute: name }
                )
            }
        }
    }

    const preservedNames = []
    for (const name of existingNames) {
        if (!writeSet.has(name) && !dropSet.has(name)) {
            preservedNames.push(name)
        }
    }

    return {
        name: operatorName,
        reads,
        writes,
        creates,
        drops,
        preserves: validatedPreserves === 'all-untouched' ? 'all-untouched' : [...validatedPreserves],
        preservedNames,
        topologyChange,
        requiresGaussian,
    }
}

function isFiniteFloat32(value) {
    return typeof value === 'number' && Number.isFinite(Math.fround(value))
}

function normalizeMat4(mat) {
    if (mat === undefined || mat === null) {
        return new Float32Array(IDENTITY_MAT4)
    }
    if ((!(mat instanceof Float32Array) && !Array.isArray(mat)) || mat.length !== 16) {
        throw new TypeError('localTransform must be a 16-element finite mat4')
    }
    const isArray = Array.isArray(mat)
    const out = new Float32Array(16)
    for (let i = 0; i < 16; i++) {
        const value = isArray ? (Object.hasOwn(mat, i) ? mat[i] : undefined) : mat[i]
        if (!isFiniteFloat32(value)) {
            throw new RangeError(`localTransform[${i}] must be a finite number, got ${formatValue(value)}`)
        }
        out[i] = value
    }
    return out
}

function normalizeDefaultTuple(defaultValue, format, label) {
    if (defaultValue === undefined || defaultValue === null) {
        return format === 'rgba8' ? [0, 0, 0, 0] : [0, 0, 0, 0]
    }
    if (!Array.isArray(defaultValue) || defaultValue.length !== 4) {
        throw new TypeError(`${label} defaultValue must be a 4-element numeric tuple`)
    }
    const out = new Array(4)
    for (let idx = 0; idx < 4; idx++) {
        const value = Object.hasOwn(defaultValue, idx) ? defaultValue[idx] : undefined
        if (!isFiniteFloat32(value)) {
            throw new RangeError(`${label} defaultValue[${idx}] must be finite`)
        }
        if (format === 'rgba8') {
            if (!Number.isInteger(value) || value < 0 || value > 255) {
                throw new RangeError(`${label} rgba8 defaultValue[${idx}] must be an integer in [0, 255]`)
            }
        }
        out[idx] = value
    }
    return out
}

// Copy before the first readback so callers cannot change a validated tuple
// while the batch is waiting for the GPU.
function snapshotSlotTuple(tuple, format, label) {
    if (!isNumericArrayOrTypedArray(tuple) || tuple.length !== 4) {
        throw new TypeError(`${label} must be a 4-element numeric tuple`)
    }
    const isArray = Array.isArray(tuple)
    const values = [
        isArray ? (Object.hasOwn(tuple, 0) ? tuple[0] : undefined) : tuple[0],
        isArray ? (Object.hasOwn(tuple, 1) ? tuple[1] : undefined) : tuple[1],
        isArray ? (Object.hasOwn(tuple, 2) ? tuple[2] : undefined) : tuple[2],
        isArray ? (Object.hasOwn(tuple, 3) ? tuple[3] : undefined) : tuple[3],
    ]
    for (const value of values) {
        if (!isFiniteFloat32(value)) {
            throw new RangeError(`${label} must contain finite float32 values`)
        }
        if (format === 'rgba8' && (!Number.isInteger(value) || value < 0 || value > 255)) {
            throw new RangeError(`${label} must contain integers in [0, 255]`)
        }
    }
    return values
}

function customSlotEntries(custom) {
    if (!custom || typeof custom !== 'object' || Array.isArray(custom) || ArrayBuffer.isView(custom)) {
        throw new TypeError('Point custom attributes must be an object of named tuples')
    }
    return Object.entries(custom)
}

function normalizeRgbaTextureFormat(rawFormat) {
    if (rawFormat === 'rgba32f' || rawFormat === 'rgba32float') return 'rgba32f'
    if (rawFormat === 'rgba16f' || rawFormat === 'rgba16float') return 'rgba16f'
    if (rawFormat === 'rgba8' || rawFormat === 'rgba8unorm') return 'rgba8'
    throw new TypeError(`Unsupported raw RGBA texture format: ${formatValue(rawFormat)}`)
}

function pointTransferFormat(tex) {
    const storage = normalizeRgbaTextureFormat(tex.format || tex.gpuFormat)
    return storage === 'rgba16f' ? 'rgba32f' : storage
}

// The v1 portable layout always carries premultiplied RGBA8. Promote its
// freshly decoded tuples and defaults only for a borrowed float surface.
function adaptImportedEmitterColors(binding, layout, decodedBuffers) {
    if (binding?.rgbaFormat !== 'rgba32f') return
    const color = layout.attributes.find(attr => attr.name === 'legacyRgba')
    color.format = binding.rgbaFormat
    color.defaultValue = color.defaultValue.map(byte => byte / 255)
    decodedBuffers.legacyRgba = Float32Array.from(decodedBuffers.legacyRgba, byte => byte / 255)
}

function portableColorByte(value) {
    if (!(value >= 0 && value <= 1)) {
        throw new PointResourceError(
            'Portable v1 legacyRgba cannot represent extended color outside [0, 1]',
            'POINT_COLOR_OUT_OF_RANGE'
        )
    }
    return Math.round(value * 255)
}

// WebGL converts FLOAT transfers for RGBA16F. WebGPU copies the physical
// bits, including on runtimes predating Float16Array.
export function packPointHalves(data) {
    if (globalThis.Float16Array) return new globalThis.Float16Array(data)
    const words = new Uint32Array(data.buffer, data.byteOffset, data.length)
    return Uint16Array.from(words, bits => {
        const sign = (bits >>> 16) & 0x8000
        const exponent = (bits >>> 23) & 0xff
        const fraction = bits & 0x7fffff
        if (exponent > 142) return sign | (exponent === 255 && fraction ? 0x7e00 : 0x7c00)
        if (exponent < 102) return sign
        // Round to nearest, ties to even. Include the hidden bit when the
        // half result is subnormal. A carry increments the exponent.
        const shift = Math.max(13, 126 - exponent)
        const significand = exponent < 113 ? fraction | 0x800000 : fraction
        const rounded = (significand + (1 << (shift - 1)) - 1 + ((significand >>> shift) & 1)) >>> shift
        return sign | ((Math.max(0, exponent - 112) << 10) + rounded)
    })
}

function unpackPointHalves(buffer) {
    if (globalThis.Float16Array) return new Float32Array(new globalThis.Float16Array(buffer))
    return Float32Array.from(new Uint16Array(buffer), bits => {
        const sign = bits & 0x8000 ? -1 : 1
        const exponent = (bits >>> 10) & 31
        const fraction = bits & 1023
        if (exponent === 31) return fraction ? NaN : sign * Infinity
        if (exponent === 0) return sign * fraction * 2 ** -24
        return sign * (1024 + fraction) * 2 ** (exponent - 25)
    })
}

function isWebGL2Backend(backend) {
    return Boolean(backend && backend.gl)
}

function isWebGPUBackend(backend) {
    return Boolean(backend && backend.device && backend.queue)
}

function resolveBackendProfile(backend, explicitProfile) {
    if (explicitProfile !== undefined) return explicitProfile
    if (backend && typeof backend.getName === 'function') {
        const name = String(backend.getName()).toLowerCase()
        if (name === 'webgl2' || name === 'webgpu') return name
    }
    return undefined
}

function isLoadedPortablePackage(value) {
    return Boolean(
        value &&
        typeof value === 'object' &&
        !(value instanceof Map) &&
        Object.hasOwn(value, 'diagnostics') &&
        Object.hasOwn(value, 'files')
    )
}

function loadAndDecodePointLayoutPackage(packageInput, options = {}) {
    const backendProfile = ownProp(options, 'backendProfile')
    const rawExpectedPointLayout = ownProp(options, 'expectedPointLayout')
    const expectedPointLayout = rawExpectedPointLayout === undefined ? null : rawExpectedPointLayout
    const requireMatchingDimensions = ownProp(options, 'requireMatchingDimensions') === true

    let loaded
    if (isLoadedPortablePackage(packageInput)) {
        loaded = packageInput
        if (!Array.isArray(loaded.diagnostics) || loaded.diagnostics.length > 0 || !loaded.definition) {
            throw new PointAttributeLayoutError(
                Array.isArray(loaded.diagnostics) && loaded.diagnostics.length > 0
                    ? loaded.diagnostics
                    : [{ code: 'invalid-package', path: '', message: 'package failed to load' }]
            )
        }
        if (!loaded.pointAttributeLayout) {
            throw new PointAttributeLayoutError([{
                code: 'missing-point-attribute-layout',
                path: 'pointAttributeLayout',
                message: 'package does not declare a pointAttributeLayout',
            }])
        }
        const normalized = normalizePointAttributeLayout(loaded.pointAttributeLayout)
        if (normalized.diagnostics.length > 0) {
            throw new PointAttributeLayoutError(normalized.diagnostics)
        }
        if (expectedPointLayout) {
            const compat = checkPointAttributeLayoutCompatibility(expectedPointLayout, normalized.layout, {
                requireMatchingDimensions,
            })
            if (!compat.ok) {
                throw new PointAttributeLayoutError(compat.diagnostics)
            }
        }
        const payloadDiagnostics = validatePackagePointAttributePayloads(normalized.layout, loaded.assets, {
            requireAllPayloads: true,
        })
        if (payloadDiagnostics.length > 0) {
            throw new PointAttributeLayoutError(payloadDiagnostics)
        }
        loaded = { ...loaded, pointAttributeLayout: normalized.layout }
    } else {
        loaded = loadPortablePackage(packageInput, {
            backend: backendProfile,
            expectedPointLayout,
            requirePointPayloads: true,
            requireMatchingPointDimensions: requireMatchingDimensions,
        })
        if (loaded.diagnostics.length > 0 || !loaded.definition) {
            throw new PointAttributeLayoutError(loaded.diagnostics)
        }
        if (!loaded.pointAttributeLayout) {
            throw new PointAttributeLayoutError([{
                code: 'missing-point-attribute-layout',
                path: 'pointAttributeLayout',
                message: 'package does not declare a pointAttributeLayout',
            }])
        }
    }

    const layout = loaded.pointAttributeLayout
    const decodedBuffers = Object.create(null)
    for (let index = 0; index < layout.attributes.length; index++) {
        const attr = layout.attributes[index]
        const rawBytes = loaded.assets?.get(attr.asset)
        if (!(rawBytes instanceof Uint8Array)) {
            throw new PointAttributeLayoutError([{
                code: 'missing-attribute-payload',
                path: `pointAttributeLayout.attributes.${index}.asset`,
                message: `attribute '${attr.name}' payload '${attr.asset}' is missing from the package`,
            }])
        }
        try {
            decodedBuffers[attr.name] = decodePointAttributePayload(rawBytes, attr.format, layout.width, layout.height)
        } catch (error) {
            throw new PointAttributeLayoutError([{
                code: 'attribute-payload-size-mismatch',
                path: `pointAttributeLayout.attributes.${index}.asset`,
                message: error.message,
            }])
        }
    }

    // Validate live slot identities before reserving any budget or mutating GPU state.
    const liveIdentities = []
    const seenIds = new Set()
    const xyzData = decodedBuffers.xyz
    const idsData = decodedBuffers.ids
    for (let slot = 0; slot < layout.capacity; slot++) {
        const base = slot * 4
        if (!(xyzData[base + 3] >= 0.5)) continue
        let decoded
        try {
            decoded = decodePointIdLimbs(
                idsData[base],
                idsData[base + 1],
                idsData[base + 2],
                idsData[base + 3]
            )
        } catch (error) {
            throw new PointAttributeLayoutError([{
                code: 'invalid-attribute-payload',
                path: 'pointAttributeLayout.attributes',
                message: `slot ${slot} has invalid RGBA32F identity limbs: ${error.message}`,
            }])
        }
        const idKey = pointIdKey(decoded.objectId, decoded.birthId)
        if (seenIds.has(idKey)) {
            throw new PointAttributeLayoutError([{
                code: 'duplicate-point-identity',
                path: 'pointAttributeLayout.attributes',
                message: `duplicate live point identity (${decoded.objectId}, ${decoded.birthId}) at slot ${slot}`,
            }])
        }
        seenIds.add(idKey)
        liveIdentities.push(decoded)
    }

    const metrics = computeConservativeBounds(xyzData, layout.capacity)
    return { loaded, layout, decodedBuffers, liveIdentities, metrics }
}

/**
 * Write raw storage-order RGBA32F (Float32Array) or RGBA8 (Uint8Array) bytes
 * into a registered backend 2D texture with zero filtering, clamping, or Y-flip.
 */
export async function writeRawRgbaTexture(backend, textureId, data) {
    const tex = validateRgbaUpload(backend, textureId, data)
    const webgpu = isWebGPUBackend(backend)
    if (webgpu && backend._pendingFrameWork?.size > 0 && typeof backend.waitForPendingFrameWork === 'function') {
        await backend.waitForPendingFrameWork()
    }
    uploadRawRgbaTexture(backend, textureId, tex, data)
    if (webgpu) await backend.queue.onSubmittedWorkDone()
}

function validateRgbaUpload(backend, textureId, data) {
    const tex = backend?.textures?.get?.(textureId)
    if (!tex) {
        throw new Error(`writeRawRgbaTexture: texture "${formatValue(textureId)}" not found`)
    }
    const format = pointTransferFormat(tex)
    const { width, height } = tex
    const expectedLength = width * height * 4
    if (format === 'rgba32f') {
        if (!(data instanceof Float32Array) || data.length !== expectedLength) {
            throw new TypeError(`writeRawRgbaTexture("${formatValue(textureId)}") expects Float32Array(${expectedLength})`)
        }
    } else if (!(data instanceof Uint8Array) || data.length !== expectedLength) {
        throw new TypeError(`writeRawRgbaTexture("${formatValue(textureId)}") expects Uint8Array(${expectedLength})`)
    }
    return tex
}

function uploadRawRgbaTexture(backend, textureId, tex, data) {
    const { width, height } = tex
    const format = pointTransferFormat(tex)
    if (isWebGL2Backend(backend)) {
        const gl = backend.gl
        const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D)
        const prevAlign = gl.getParameter(gl.UNPACK_ALIGNMENT)
        const prevFlipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL)
        try {
            gl.bindTexture(gl.TEXTURE_2D, tex.handle)
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
            gl.texSubImage2D(
                gl.TEXTURE_2D,
                0,
                0,
                0,
                width,
                height,
                gl.RGBA,
                format === 'rgba32f' ? gl.FLOAT : gl.UNSIGNED_BYTE,
                data
            )
            const err = gl.getError()
            if (err !== gl.NO_ERROR) {
                throw new Error(`WebGL2 writeRawRgbaTexture("${formatValue(textureId)}") failed with GL error 0x${err.toString(16)}`)
            }
        } finally {
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlipY)
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevAlign)
            gl.bindTexture(gl.TEXTURE_2D, prevTex)
        }
        return
    }

    if (isWebGPUBackend(backend)) {
        const storage = normalizeRgbaTextureFormat(tex.format || tex.gpuFormat)
        const packed = storage === 'rgba16f' ? packPointHalves(data) : data
        const srcRowBytes = width * 4 * packed.BYTES_PER_ELEMENT
        const alignedBytesPerRow = alignBytes(srcRowBytes, 256)
        const srcBytes = new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength)
        let uploadBytes = srcBytes
        if (alignedBytesPerRow !== srcRowBytes) {
            uploadBytes = new Uint8Array(alignedBytesPerRow * height)
            for (let row = 0; row < height; row++) {
                uploadBytes.set(
                    srcBytes.subarray(row * srcRowBytes, (row + 1) * srcRowBytes),
                    row * alignedBytesPerRow
                )
            }
        }
        backend.queue.writeTexture(
            { texture: tex.handle },
            uploadBytes,
            { bytesPerRow: alignedBytesPerRow, rowsPerImage: height },
            { width, height, depthOrArrayLayers: 1 }
        )
        return
    }

    throw new TypeError('writeRawRgbaTexture requires a WebGL2 or WebGPU backend')
}

let nextStagingBudgetId = 0

/**
 * Read raw storage-order RGBA32F (Float32Array) or RGBA8 (Uint8Array) bytes
 * from a registered backend 2D texture with zero clamping, scaling, or Y-flip.
 *
 * When `options.budget` is supplied on WebGPU, the 256-byte-aligned staging
 * GPUBuffer is preflighted and reserved before `device.createBuffer()` and
 * released after `stagingBuffer.destroy()`.
 */
export async function readRawRgbaTexture(backend, textureId, options = {}) {
    const opts = options && typeof options === 'object' ? options : {}
    const tex = backend?.textures?.get?.(textureId)
    if (!tex) {
        throw new Error(`readRawRgbaTexture: texture "${formatValue(textureId)}" not found`)
    }
    const format = pointTransferFormat(tex)
    const { width, height } = tex
    const expectedLength = width * height * 4

    if (isWebGL2Backend(backend)) {
        const gl = backend.gl
        const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING)
        const prevPackAlign = gl.getParameter(gl.PACK_ALIGNMENT)
        const fbo = gl.createFramebuffer()
        if (!fbo) {
            throw new Error(`readRawRgbaTexture("${formatValue(textureId)}"): failed to create framebuffer`)
        }
        const out = format === 'rgba32f' ? new Float32Array(expectedLength) : new Uint8Array(expectedLength)
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0)
            const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
            if (status !== gl.FRAMEBUFFER_COMPLETE) {
                throw new Error(`readRawRgbaTexture("${formatValue(textureId)}"): incomplete framebuffer 0x${status.toString(16)}`)
            }
            gl.pixelStorei(gl.PACK_ALIGNMENT, 1)
            gl.readPixels(
                0,
                0,
                width,
                height,
                gl.RGBA,
                format === 'rgba32f' ? gl.FLOAT : gl.UNSIGNED_BYTE,
                out
            )
            const err = gl.getError()
            if (err !== gl.NO_ERROR) {
                throw new Error(`WebGL2 readRawRgbaTexture("${formatValue(textureId)}") failed with GL error 0x${err.toString(16)}`)
            }
        } finally {
            gl.pixelStorei(gl.PACK_ALIGNMENT, prevPackAlign)
            gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo)
            gl.deleteFramebuffer(fbo)
        }
        return { width, height, format, data: out }
    }

    if (isWebGPUBackend(backend)) {
        if (backend._pendingFrameWork?.size > 0 && typeof backend.waitForPendingFrameWork === 'function') {
            await backend.waitForPendingFrameWork()
        }
        const storage = normalizeRgbaTextureFormat(tex.format || tex.gpuFormat)
        const srcRowBytes = computeTextureBytes({ width, height: 1, format: storage })
        const alignedBytesPerRow = alignBytes(srcRowBytes, 256)
        const bufferSize = alignedBytesPerRow * height
        const budget = ownProp(opts, 'budget') || null
        const stagingBudgetId = budget ? `__raw_readback_staging_${++nextStagingBudgetId}_${formatValue(textureId)}` : null
        if (budget) {
            budget.reserve({
                id: stagingBudgetId,
                category: ownProp(opts, 'category') || 'object',
                bytes: bufferSize,
                owner: ownProp(opts, 'owner') || 'raw_readback_staging',
                label: `staging:${formatValue(textureId)}`,
            }, `readback-staging:${formatValue(textureId)}`)
        }
        let stagingBuffer = null
        let mapped = false
        try {
            stagingBuffer = backend.device.createBuffer({
                size: bufferSize,
                usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
            })
            if (budget) budget.updateHandle(stagingBudgetId, stagingBuffer)
            const encoder = backend.device.createCommandEncoder()
            encoder.copyTextureToBuffer(
                { texture: tex.handle },
                { buffer: stagingBuffer, bytesPerRow: alignedBytesPerRow, rowsPerImage: height },
                { width, height, depthOrArrayLayers: 1 }
            )
            backend.queue.submit([encoder.finish()])
            await stagingBuffer.mapAsync(GPUMapMode.READ)
            mapped = true
            const mappedBytes = new Uint8Array(stagingBuffer.getMappedRange())
            const rawOut = new Uint8Array(srcRowBytes * height)
            for (let row = 0; row < height; row++) {
                rawOut.set(
                    mappedBytes.subarray(row * alignedBytesPerRow, row * alignedBytesPerRow + srcRowBytes),
                    row * srcRowBytes
                )
            }
            const out = storage === 'rgba16f' ? unpackPointHalves(rawOut.buffer)
                : storage === 'rgba32f' ? new Float32Array(rawOut.buffer) : rawOut
            return { width, height, format, data: out }
        } finally {
            if (mapped && stagingBuffer) {
                try {
                    stagingBuffer.unmap()
                } catch {
                    // Best-effort unmap before destroy.
                }
            }
            if (stagingBuffer) {
                stagingBuffer.destroy()
            }
            if (budget && stagingBudgetId) {
                budget.release(stagingBudgetId)
            }
        }
    }

    throw new TypeError('readRawRgbaTexture requires a WebGL2 or WebGPU backend')
}

const FULLSCREEN_GLSL_VERT = `#version 300 es
precision highp float;
void main() {
    vec2 pos = vec2(
        gl_VertexID == 1 ? 3.0 : -1.0,
        gl_VertexID == 2 ? 3.0 : -1.0
    );
    gl_Position = vec4(pos, 0.0, 1.0);
}
`

const FULLSCREEN_WGSL_VERT = `
@vertex
fn vsMain(@builtin(vertex_index) idx: u32) -> @builtin(position) vec4<f32> {
    var pos = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -1.0),
        vec2<f32>(3.0, -1.0),
        vec2<f32>(-1.0, 3.0)
    );
    return vec4<f32>(pos[idx], 0.0, 1.0);
}
`

function runWebGL2UnfilteredPass(backend, fragmentSource, inputEntries, dstTextureId, label) {
    const gl = backend.gl
    const dstTex = backend.textures.get(dstTextureId)
    if (!dstTex) throw new Error(`${label}: destination texture "${formatValue(dstTextureId)}" not found`)

    const prevProgram = gl.getParameter(gl.CURRENT_PROGRAM)
    const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING)
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING)
    const prevViewport = gl.getParameter(gl.VIEWPORT)
    const prevActiveTex = gl.getParameter(gl.ACTIVE_TEXTURE)
    const prevBlend = gl.isEnabled(gl.BLEND)
    const prevScissor = gl.isEnabled(gl.SCISSOR_TEST)
    const prevDepth = gl.isEnabled(gl.DEPTH_TEST)
    const prevCull = gl.isEnabled(gl.CULL_FACE)
    const prevBoundTextures = inputEntries.map((_, idx) => {
        gl.activeTexture(gl.TEXTURE0 + idx)
        return gl.getParameter(gl.TEXTURE_BINDING_2D)
    })

    let vs = null
    let fs = null
    let program = null
    let vao = null
    let fbo = null
    try {
        vs = gl.createShader(gl.VERTEX_SHADER)
        if (!vs) {
            throw new Error(`${label}: failed to create vertex shader`)
        }
        gl.shaderSource(vs, FULLSCREEN_GLSL_VERT)
        gl.compileShader(vs)
        if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
            throw new Error(`${label} vertex shader compile failed: ${gl.getShaderInfoLog(vs)}`)
        }

        fs = gl.createShader(gl.FRAGMENT_SHADER)
        if (!fs) {
            throw new Error(`${label}: failed to create fragment shader`)
        }
        gl.shaderSource(fs, fragmentSource)
        gl.compileShader(fs)
        if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
            throw new Error(`${label} fragment shader compile failed: ${gl.getShaderInfoLog(fs)}`)
        }

        program = gl.createProgram()
        if (!program) {
            throw new Error(`${label}: failed to create program`)
        }
        gl.attachShader(program, vs)
        gl.attachShader(program, fs)
        gl.linkProgram(program)
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(`${label} program link failed: ${gl.getProgramInfoLog(program)}`)
        }

        vao = gl.createVertexArray()
        if (!vao) {
            throw new Error(`${label}: failed to create vertex array`)
        }
        fbo = gl.createFramebuffer()
        if (!fbo) {
            throw new Error(`${label}: failed to create framebuffer`)
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dstTex.handle, 0)
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
            throw new Error(`${label}: destination framebuffer incomplete (0x${status.toString(16)})`)
        }

        gl.useProgram(program)
        gl.bindVertexArray(vao)
        gl.disable(gl.BLEND)
        gl.disable(gl.SCISSOR_TEST)
        gl.disable(gl.DEPTH_TEST)
        gl.disable(gl.CULL_FACE)
        gl.viewport(0, 0, dstTex.width, dstTex.height)

        for (let idx = 0; idx < inputEntries.length; idx++) {
            const { uniformName, tex } = inputEntries[idx]
            gl.activeTexture(gl.TEXTURE0 + idx)
            gl.bindTexture(gl.TEXTURE_2D, tex.handle)
            const loc = gl.getUniformLocation(program, uniformName)
            if (loc !== null) {
                gl.uniform1i(loc, idx)
            }
        }

        gl.drawArrays(gl.TRIANGLES, 0, 3)
        const err = gl.getError()
        if (err !== gl.NO_ERROR) {
            throw new Error(`${label}: GL error 0x${err.toString(16)}`)
        }
    } finally {
        for (let idx = 0; idx < prevBoundTextures.length; idx++) {
            gl.activeTexture(gl.TEXTURE0 + idx)
            gl.bindTexture(gl.TEXTURE_2D, prevBoundTextures[idx])
        }
        gl.activeTexture(prevActiveTex)
        if (prevBlend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND)
        if (prevScissor) gl.enable(gl.SCISSOR_TEST); else gl.disable(gl.SCISSOR_TEST)
        if (prevDepth) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST)
        if (prevCull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE)
        if (prevViewport) gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3])
        gl.bindVertexArray(prevVao)
        gl.useProgram(prevProgram)
        gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo)
        if (fbo) gl.deleteFramebuffer(fbo)
        if (vao) gl.deleteVertexArray(vao)
        if (program) gl.deleteProgram(program)
        if (vs) gl.deleteShader(vs)
        if (fs) gl.deleteShader(fs)
    }
}

async function runWebGPUUnfilteredPass(backend, wgslSource, inputEntries, dstTextureId, label) {
    if (backend._pendingFrameWork?.size > 0 && typeof backend.waitForPendingFrameWork === 'function') {
        await backend.waitForPendingFrameWork()
    }
    const device = backend.device
    const dstTex = backend.textures.get(dstTextureId)
    if (!dstTex) throw new Error(`${label}: destination texture "${formatValue(dstTextureId)}" not found`)

    const hasScopes = typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function'
    if (hasScopes) device.pushErrorScope('validation')

    let scopePopped = false
    try {
        const shaderModule = device.createShaderModule({ label, code: wgslSource })
        const bindGroupLayout = device.createBindGroupLayout({
            entries: inputEntries.map((_, binding) => ({
                binding,
                visibility: GPUShaderStage.FRAGMENT,
                texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
            })),
        })
        const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] })
        const pipeline = device.createRenderPipeline({
            label,
            layout: pipelineLayout,
            vertex: { module: shaderModule, entryPoint: 'vsMain' },
            fragment: {
                module: shaderModule,
                entryPoint: 'fsMain',
                targets: [{ format: 'rgba32float' }],
            },
            primitive: { topology: 'triangle-list' },
        })
        const bindGroup = device.createBindGroup({
            layout: bindGroupLayout,
            entries: inputEntries.map(({ tex }, binding) => ({
                binding,
                resource: tex.renderView || tex.view,
            })),
        })
        const encoder = device.createCommandEncoder({ label })
        const pass = encoder.beginRenderPass({
            colorAttachments: [{
                view: dstTex.renderView || dstTex.view,
                loadOp: 'clear',
                storeOp: 'store',
                clearValue: { r: 0, g: 0, b: 0, a: 0 },
            }],
        })
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, bindGroup)
        pass.draw(3)
        pass.end()
        backend.queue.submit([encoder.finish()])
        await backend.queue.onSubmittedWorkDone()

        if (hasScopes) {
            scopePopped = true
            const validationError = await device.popErrorScope()
            if (validationError) {
                throw new Error(`${label}: WebGPU validation error: ${validationError.message}`)
            }
        }
    } catch (error) {
        if (hasScopes && !scopePopped) {
            try {
                await device.popErrorScope()
            } catch {
                // Preserve original error.
            }
        }
        throw error
    }
}

/**
 * Execute an unfiltered GPU pass converting a legacy premultiplied sRGB RGBA8
 * texture into a separate straight-linear RGBA32F texture without altering the
 * source RGBA8 texture.
 */
export async function runLegacyRgba8ToLinearGpuPass(backend, srcTextureId, dstTextureId) {
    return runPointColorToLinearGpuPass(backend, srcTextureId, dstTextureId, 'rgba8')
}

async function runPointColorToLinearGpuPass(backend, srcTextureId, dstTextureId, format) {
    const srcTex = backend?.textures?.get?.(srcTextureId)
    const dstTex = backend?.textures?.get?.(dstTextureId)
    if (!srcTex || !dstTex) {
        throw new Error(`runLegacyRgba8ToLinearGpuPass: missing texture (src=${formatValue(srcTextureId)}, dst=${formatValue(dstTextureId)})`)
    }
    if (pointTransferFormat(srcTex) !== format) {
        throw new TypeError(`runLegacyRgba8ToLinearGpuPass: source "${formatValue(srcTextureId)}" must be ${format}`)
    }
    if (normalizeRgbaTextureFormat(dstTex.format || dstTex.gpuFormat) !== 'rgba32f') {
        throw new TypeError(`runLegacyRgba8ToLinearGpuPass: destination "${formatValue(dstTextureId)}" must be rgba32f`)
    }
    if (srcTex.width !== dstTex.width || srcTex.height !== dstTex.height) {
        throw new RangeError('runLegacyRgba8ToLinearGpuPass: source and destination dimensions must match')
    }

    const extended = format === 'rgba32f'
    const label = extended ? 'extendedRgbaToLinear' : 'legacyRgba8ToLinear'
    if (isWebGL2Backend(backend)) {
        const fs = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
out vec4 fragColor;
${extended ? DISPLAY_P3_GLSL : GLSL_DECODE_LEGACY_PREMUL_RGBA8_TO_LINEAR}
void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    vec4 s = texelFetch(uSrc, coord, 0);
    ${extended ? `float a = clamp(s.a, 0.0, 1.0);
    fragColor = a > 0.0 ? vec4(nmDecodeSrgb(s.rgb / a), a) : vec4(0.0);` : 'fragColor = nmDecodeLegacyPremulRgba8ToLinear(s);'}
}
`
        runWebGL2UnfilteredPass(backend, fs, [{ uniformName: 'uSrc', tex: srcTex }], dstTextureId, label)
        return
    }

    if (isWebGPUBackend(backend)) {
        const wgsl = `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
${FULLSCREEN_WGSL_VERT}
${extended ? DISPLAY_P3_WGSL : WGSL_DECODE_LEGACY_PREMUL_RGBA8_TO_LINEAR}
@fragment
fn fsMain(@builtin(position) fragCoord: vec4<f32>) -> @location(0) vec4<f32> {
    let coord = vec2<i32>(fragCoord.xy);
    let s = textureLoad(srcTex, coord, 0);
    ${extended ? `let a = clamp(s.a, 0.0, 1.0);
    if (a <= 0.0) { return vec4<f32>(0.0); }
    return vec4<f32>(nmDecodeSrgb(s.rgb / a), a);` : 'return nmDecodeLegacyPremulRgba8ToLinear(s);'}
}
`
        await runWebGPUUnfilteredPass(backend, wgsl, [{ tex: srcTex }], dstTextureId, label)
        return
    }

    throw new TypeError('runLegacyRgba8ToLinearGpuPass requires a WebGL2 or WebGPU backend')
}

/**
 * Execute an unfiltered RGBA32F -> RGBA32F shader copy pass (texelFetch / textureLoad)
 * to verify exact GPU round-trip of identity limbs without filtering or blending.
 */
export async function runUnfilteredRgba32fCopyGpuPass(backend, srcTextureId, dstTextureId) {
    const srcTex = backend?.textures?.get?.(srcTextureId)
    const dstTex = backend?.textures?.get?.(dstTextureId)
    if (!srcTex || !dstTex) {
        throw new Error(`runUnfilteredRgba32fCopyGpuPass: missing texture (src=${formatValue(srcTextureId)}, dst=${formatValue(dstTextureId)})`)
    }
    if (normalizeRgbaTextureFormat(srcTex.format || srcTex.gpuFormat) !== 'rgba32f' ||
        normalizeRgbaTextureFormat(dstTex.format || dstTex.gpuFormat) !== 'rgba32f') {
        throw new TypeError('runUnfilteredRgba32fCopyGpuPass requires rgba32f source and destination textures')
    }
    if (srcTex.width !== dstTex.width || srcTex.height !== dstTex.height) {
        throw new RangeError('runUnfilteredRgba32fCopyGpuPass: source and destination dimensions must match')
    }

    if (isWebGL2Backend(backend)) {
        const fs = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
out vec4 fragColor;
void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    fragColor = texelFetch(uSrc, coord, 0);
}
`
        runWebGL2UnfilteredPass(backend, fs, [{ uniformName: 'uSrc', tex: srcTex }], dstTextureId, 'unfilteredRgba32fCopy')
        return
    }

    if (isWebGPUBackend(backend)) {
        const wgsl = `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
${FULLSCREEN_WGSL_VERT}
@fragment
fn fsMain(@builtin(position) fragCoord: vec4<f32>) -> @location(0) vec4<f32> {
    let coord = vec2<i32>(fragCoord.xy);
    return textureLoad(srcTex, coord, 0);
}
`
        await runWebGPUUnfilteredPass(backend, wgsl, [{ tex: srcTex }], dstTextureId, 'unfilteredRgba32fCopy')
        return
    }

    throw new TypeError('runUnfilteredRgba32fCopyGpuPass requires a WebGL2 or WebGPU backend')
}

/**
 * Execute an unfiltered GPU pass comparing two RGBA32F identity-limb textures
 * lexicographically per texel without float recombination.
 */
export async function runPointIdCompareGpuPass(backend, idTexA, idTexB, dstTextureId) {
    const texA = backend?.textures?.get?.(idTexA)
    const texB = backend?.textures?.get?.(idTexB)
    const dstTex = backend?.textures?.get?.(dstTextureId)
    if (!texA || !texB || !dstTex) {
        throw new Error(`runPointIdCompareGpuPass: missing texture (a=${formatValue(idTexA)}, b=${formatValue(idTexB)}, dst=${formatValue(dstTextureId)})`)
    }
    for (const [label, tex] of [['a', texA], ['b', texB], ['dst', dstTex]]) {
        if (normalizeRgbaTextureFormat(tex.format || tex.gpuFormat) !== 'rgba32f') {
            throw new TypeError(`runPointIdCompareGpuPass: ${label} must be rgba32f`)
        }
    }
    if (texA.width !== texB.width || texA.height !== texB.height ||
        texA.width !== dstTex.width || texA.height !== dstTex.height) {
        throw new RangeError('runPointIdCompareGpuPass: all texture dimensions must match')
    }

    if (isWebGL2Backend(backend)) {
        const fs = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uTexA;
uniform sampler2D uTexB;
out vec4 fragColor;
${GLSL_COMPARE_POINT_ID_LIMBS}
void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    vec4 a = texelFetch(uTexA, coord, 0);
    vec4 b = texelFetch(uTexB, coord, 0);
    fragColor = vec4(nmComparePointIdLimbs(a, b), 0.0, 0.0, 1.0);
}
`
        runWebGL2UnfilteredPass(
            backend,
            fs,
            [{ uniformName: 'uTexA', tex: texA }, { uniformName: 'uTexB', tex: texB }],
            dstTextureId,
            'pointIdCompare'
        )
        return
    }

    if (isWebGPUBackend(backend)) {
        const wgsl = `
@group(0) @binding(0) var texA: texture_2d<f32>;
@group(0) @binding(1) var texB: texture_2d<f32>;
${FULLSCREEN_WGSL_VERT}
${WGSL_COMPARE_POINT_ID_LIMBS}
@fragment
fn fsMain(@builtin(position) fragCoord: vec4<f32>) -> @location(0) vec4<f32> {
    let coord = vec2<i32>(fragCoord.xy);
    let a = textureLoad(texA, coord, 0);
    let b = textureLoad(texB, coord, 0);
    return vec4<f32>(nmComparePointIdLimbs(a, b), 0.0, 0.0, 1.0);
}
`
        await runWebGPUUnfilteredPass(
            backend,
            wgsl,
            [{ tex: texA }, { tex: texB }],
            dstTextureId,
            'pointIdCompare'
        )
        return
    }

    throw new TypeError('runPointIdCompareGpuPass requires a WebGL2 or WebGPU backend')
}

function computeConservativeBounds(xyzData, capacity) {
    let minX = Infinity
    let minY = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxZ = -Infinity
    let activeCount = 0

    for (let slot = 0; slot < capacity; slot++) {
        const base = slot * 4
        const w = xyzData[base + 3]
        if (!(w >= 0.5)) continue
        activeCount++
        const x = xyzData[base]
        const y = xyzData[base + 1]
        const z = xyzData[base + 2]
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            if (x < minX) minX = x
            if (y < minY) minY = y
            if (z < minZ) minZ = z
            if (x > maxX) maxX = x
            if (y > maxY) maxY = y
            if (z > maxZ) maxZ = z
        }
    }

    const valid = Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(minZ) &&
        Number.isFinite(maxX) && Number.isFinite(maxY) && Number.isFinite(maxZ)

    return {
        activeCount,
        bounds: valid
            ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ], valid: true }
            : { min: [0, 0, 0], max: [0, 0, 0], valid: false },
    }
}

function createZeroBuffer(format, slotCount) {
    return format === 'rgba8' ? new Uint8Array(slotCount * 4) : new Float32Array(slotCount * 4)
}

function fillSlotDefault(buffer, slot, defaultValue) {
    const base = slot * 4
    buffer[base] = defaultValue[0]
    buffer[base + 1] = defaultValue[1]
    buffer[base + 2] = defaultValue[2]
    buffer[base + 3] = defaultValue[3]
}

function fillAllDefaults(buffer, slotCount, defaultValue) {
    if (defaultValue[0] === 0 && defaultValue[1] === 0 && defaultValue[2] === 0 && defaultValue[3] === 0) {
        return buffer
    }
    for (let slot = 0; slot < slotCount; slot++) {
        fillSlotDefault(buffer, slot, defaultValue)
    }
    return buffer
}

function initializeAttributeDefaults(backend, textureId, spec, storageSlots) {
    if (spec.defaultValue.every(value => value === 0)) return
    const data = fillAllDefaults(createZeroBuffer(spec.format, storageSlots), storageSlots, spec.defaultValue)
    // No earlier frame can reference this new texture. Submit its data before
    // the synchronous budget transaction publishes the handle to consumers.
    const tex = validateRgbaUpload(backend, textureId, data)
    uploadRawRgbaTexture(backend, textureId, tex, data)
}

function normalizeCustomAttributes(customAttributes, kind) {
    if (customAttributes === undefined || customAttributes === null) return []
    const entries = Array.isArray(customAttributes)
        ? customAttributes
        : Object.entries(customAttributes).map(([name, spec]) => (
            typeof spec === 'string' ? { name, format: spec } : { name, ...spec }
        ))
    const seen = new Set()
    const normalized = []
    for (const raw of entries) {
        if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || raw.name.trim().length === 0) {
            throw new TypeError('Custom point attribute requires a non-empty name')
        }
        const name = raw.name.trim()
        if (BUILTIN_ATTRIBUTE_NAMES.has(name)) {
            throw new TypeError(`Custom attribute name "${name}" collides with a built-in point attribute`)
        }
        if (seen.has(name)) {
            throw new TypeError(`Duplicate custom point attribute name "${name}"`)
        }
        const format = assertRgbaPointFormat(raw.format, `custom attribute "${name}"`)
        const defaultValue = normalizeDefaultTuple(raw.defaultValue, format, `custom attribute "${name}"`)
        seen.add(name)
        normalized.push({ name, format, defaultValue, role: 'custom' })
    }
    assertPointAttributeKind(kind, normalized)
    return normalized
}

function isPointsEmitOp(op) {
    return typeof op === 'string' && (op === 'pointsEmit' || op.endsWith('.pointsEmit') || op.endsWith('/pointsEmit'))
}

export function parseCanonicalStepKey(value) {
    if (typeof value === 'number') {
        if (!Number.isSafeInteger(value) || value < 0) return null
        return value === 0 ? 0 : value
    }
    if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)$/.test(value)) return null
    const step = Number(value)
    return Number.isSafeInteger(step) ? step : null
}

function resolveLegacyEmitterBinding(pipeline, emitterStep) {
    const stepStateKeys = pipeline?.graph?.stepStateKeys
    if (!stepStateKeys || typeof stepStateKeys !== 'object') {
        throw new PointResourceError('Pipeline has no compiled stepStateKeys to attach a point resource', 'POINT_EMITTER_NOT_FOUND')
    }

    let resolvedStep = null
    let ownerRecord = null

    if (emitterStep !== undefined && emitterStep !== null) {
        const key = (typeof emitterStep === 'string' || typeof emitterStep === 'number' || typeof emitterStep === 'bigint')
            ? String(emitterStep)
            : null
        const parsedStep = parseCanonicalStepKey(key)
        const rec = parsedStep !== null && Object.hasOwn(stepStateKeys, key) ? stepStateKeys[key] : null
        if (!rec || !isPointsEmitOp(rec.op)) {
            throw new PointResourceError(`Step ${formatValue(emitterStep)} is not a pointsEmit owner`, 'POINT_EMITTER_NOT_FOUND')
        }
        resolvedStep = parsedStep
        ownerRecord = rec
    } else {
        for (const [key, rec] of Object.entries(stepStateKeys)) {
            const parsedStep = parseCanonicalStepKey(key)
            if (parsedStep !== null && rec && isPointsEmitOp(rec.op) && rec.state?.global_xyz) {
                resolvedStep = parsedStep
                ownerRecord = rec
                break
            }
        }
    }

    if (resolvedStep === null || !ownerRecord) {
        throw new PointResourceError('No pointsEmit owner found in compiled pipeline graph', 'POINT_EMITTER_NOT_FOUND')
    }

    const xyzVirtual = ownerRecord.state?.global_xyz
    const velVirtual = ownerRecord.state?.global_vel
    const rgbaVirtual = ownerRecord.state?.global_rgba
    if (!xyzVirtual || !velVirtual || !rgbaVirtual) {
        throw new PointResourceError('pointsEmit owner is missing global_xyz, global_vel, or global_rgba state keys', 'POINT_EMITTER_INCOMPLETE')
    }

    const xyzSurfaceName = pipeline.parseGlobalName(xyzVirtual)
    const velSurfaceName = pipeline.parseGlobalName(velVirtual)
    const rgbaSurfaceName = pipeline.parseGlobalName(rgbaVirtual)
    const xyzSurface = pipeline.surfaces.get(xyzSurfaceName)
    const velSurface = pipeline.surfaces.get(velSurfaceName)
    const rgbaSurface = pipeline.surfaces.get(rgbaSurfaceName)
    if (!xyzSurface || !velSurface || !rgbaSurface) {
        throw new PointResourceError('pointsEmit surface textures are not allocated on pipeline', 'POINT_EMITTER_UNALLOCATED')
    }
    const rgbaTexture = pipeline.backend.textures.get(rgbaSurface.read)
    if (!rgbaTexture) {
        throw new PointResourceError('Legacy global_rgba read texture is missing from backend', 'POINT_EMITTER_UNALLOCATED')
    }

    const consumers = []
    for (const [stepKey, rec] of Object.entries(stepStateKeys)) {
        const parsedStep = parseCanonicalStepKey(stepKey)
        if (parsedStep === null || !rec?.shared) continue
        const sharedEntries = Object.values(rec.shared).filter(
            entry => entry && entry.group === 'particles' && entry.ownerStep === resolvedStep
        )
        if (sharedEntries.length > 0) {
            consumers.push({
                step: parsedStep,
                op: rec.op,
                resources: sharedEntries.map(entry => ({ resource: entry.resource, key: entry.key, role: entry.role })),
            })
        }
    }

    return {
        ownerStep: resolvedStep,
        xyzSurfaceName,
        velSurfaceName,
        rgbaSurfaceName,
        rgbaFormat: pointTransferFormat(rgbaTexture),
        consumers,
    }
}

let nextPointResourceInstanceId = 0

export class PointResource {
    constructor(config) {
        this._id = config.id
        this._budgetOwnerKey = `point_resource:${config.id}`
        this._backend = config.backend
        this._pipeline = config.pipeline || null
        this._legacyBinding = config.legacyBinding || null
        this._budget = config.budget || new GpuMemoryBudget()
        this._idAllocator = config.idAllocator
        this._objectId = config.objectId
        this._kind = config.kind
        this._space = config.space
        this._localTransform = normalizeMat4(config.localTransform)
        this._width = config.width
        this._height = config.height
        this._capacity = config.capacity
        this._activeCount = 0
        this._bounds = { min: [0, 0, 0], max: [0, 0, 0], valid: false }
        this._revision = 0
        this._generation = 0
        this._disposed = false
        this._views = new Set()
        this._attributes = new Map()
        this._ownedAllocationIds = new Set()
        this._syncedAlive = new Uint8Array(config.capacity)
        this._syncedXyz = new Float32Array(config.capacity * 4)
        this._lastSyncStep = null

        for (const desc of config.initialAttributes) {
            this._attributes.set(desc.name, { ...desc })
            if (desc.owned && desc.budgetId) {
                this._ownedAllocationIds.add(desc.budgetId)
            }
        }
    }

    static attachToLegacyEmitter(options = {}) {
        const opts = options && typeof options === 'object' ? options : {}
        const pipeline = ownProp(opts, 'pipeline')
        if (!pipeline || !pipeline.backend) {
            throw new TypeError('PointResource.attachToLegacyEmitter requires a live pipeline with a backend')
        }
        const kind = ownProp(opts, 'kind') === undefined ? 'points' : ownProp(opts, 'kind')
        if (!VALID_KINDS.has(kind)) {
            throw new TypeError(`Invalid point resource kind: ${formatValue(kind)}`)
        }
        if (kind !== 'points') {
            throw new PointResourceError(
                'Legacy pointsEmit attachment creates an ordinary point resource; convert explicitly to Gaussians after attachment',
                'POINT_RESOURCE_NOT_GAUSSIAN'
            )
        }

        const binding = resolveLegacyEmitterBinding(pipeline, ownProp(opts, 'emitterStep'))
        const backend = pipeline.backend
        const xyzSurface = pipeline.surfaces.get(binding.xyzSurfaceName)
        const xyzTex = backend.textures.get(xyzSurface.read)
        if (!xyzTex) {
            throw new PointResourceError('Legacy global_xyz read texture is missing from backend', 'POINT_EMITTER_UNALLOCATED')
        }

        const width = xyzTex.width
        const height = xyzTex.height
        const storageSlots = width * height
        const capacity = ownProp(opts, 'capacity') === undefined ? storageSlots : ownProp(opts, 'capacity')
        if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > storageSlots) {
            throw new RangeError(`capacity must be an integer in [0, ${storageSlots}], got ${capacity}`)
        }

        const localTransform = normalizeMat4(ownProp(opts, 'localTransform'))
        const initialBirthId = ownProp(opts, 'initialBirthId') ?? 0
        if (!Number.isSafeInteger(initialBirthId) || initialBirthId < 0 || initialBirthId > MAX_POINT_BIRTH_ID + 1) {
            throw new RangeError(`initialBirthId out of range: ${initialBirthId}`)
        }

        const customDefs = normalizeCustomAttributes(ownProp(opts, 'customAttributes'), kind)
        const budget = ownProp(opts, 'budget') || new GpuMemoryBudget()
        const idAllocator = ownProp(opts, 'idAllocator') || new PointIdAllocator({
            initialObjectId: ownProp(opts, 'objectId') ?? 0,
            initialBirthId,
        })

        // Preflight objectId BEFORE touching any GPU resources.
        const useExplicitObjectId = ownProp(opts, 'objectId') !== undefined && ownProp(opts, 'objectId') !== null
        if (useExplicitObjectId) {
            assertValidObjectId(ownProp(opts, 'objectId'))
        } else {
            idAllocator.preflightObjectIds(1)
        }

        const id = typeof ownProp(opts, 'id') === 'string' && ownProp(opts, 'id').length > 0
            ? ownProp(opts, 'id')
            : `pr_${++nextPointResourceInstanceId}_step_${binding.ownerStep}`
        const ownerKey = `point_resource:${id}`

        const ownedSpecs = [
            { name: 'ids', format: 'rgba32f', role: 'identity-limbs', defaultValue: [0, 0, 0, 0] },
            ...customDefs,
        ]
        if (ownProp(opts, 'includeLinearColor') === true) {
            ownedSpecs.push({ name: 'linearColor', format: 'rgba32f', role: 'straight-linear-color', defaultValue: [0, 0, 0, 0] })
        }

        const plannedBudgetRecords = ownedSpecs.map((spec) => {
            const texId = `point_resource_${id}_${spec.name}_g0`
            const bytes = computeTextureBytes({ width, height, format: spec.format })
            return {
                spec,
                texId,
                record: {
                    id: texId,
                    category: 'object',
                    bytes,
                    owner: ownerKey,
                    label: `${id}.${spec.name}`,
                },
            }
        })

        const createdTexIds = []
        budget.transaction(
            plannedBudgetRecords.map(item => item.record),
            {
                context: `attach-point-resource:${id}`,
                allocate: () => {
                    for (const item of plannedBudgetRecords) {
                        backend.createTexture(item.texId, {
                            width,
                            height,
                            format: item.spec.format,
                            usage: ['render', 'sample', 'copySrc', 'copyDst'],
                        })
                        createdTexIds.push(item.texId)
                        initializeAttributeDefaults(backend, item.texId, item.spec, storageSlots)
                    }
                },
                rollback: () => {
                    for (const texId of createdTexIds) {
                        try {
                            backend.destroyTexture(texId)
                        } catch {
                            // Preserve original error.
                        }
                    }
                },
            }
        )

        for (const item of plannedBudgetRecords) {
            const texRecord = backend.textures.get(item.texId)
            budget.updateHandle(item.texId, texRecord?.handle ?? null)
        }

        const objectId = useExplicitObjectId
            ? idAllocator.registerObjectId(ownProp(opts, 'objectId'), initialBirthId)
            : idAllocator.allocateObjectId(initialBirthId)

        const initialAttributes = [
            { name: 'xyz', format: 'rgba32f', owned: false, role: 'position-liveness', surfaceName: binding.xyzSurfaceName, defaultValue: [0, 0, 0, 0] },
            { name: 'vel', format: 'rgba32f', owned: false, role: 'velocity', surfaceName: binding.velSurfaceName, defaultValue: [0, 0, 0, 0] },
            { name: 'legacyRgba', format: binding.rgbaFormat, owned: false, role: 'legacy-premul-srgb', surfaceName: binding.rgbaSurfaceName, defaultValue: [0, 0, 0, 0] },
            ...plannedBudgetRecords.map(item => ({
                name: item.spec.name,
                format: item.spec.format,
                owned: true,
                role: item.spec.role,
                textureId: item.texId,
                budgetId: item.texId,
                defaultValue: item.spec.defaultValue,
            })),
        ]

        const resource = new PointResource({
            id,
            backend,
            pipeline,
            legacyBinding: binding,
            budget,
            idAllocator,
            objectId,
            kind,
            space: ownProp(opts, 'space') || 'agent',
            localTransform,
            width,
            height,
            capacity,
            initialAttributes,
        })

        pipeline._registerPointResource?.(resource)
        return resource
    }

    static createStandalone(options = {}) {
        const opts = options && typeof options === 'object' ? options : {}
        const backend = ownProp(opts, 'backend')
        if (!backend || typeof backend.createTexture !== 'function') {
            throw new TypeError('PointResource.createStandalone requires a GPU backend')
        }
        const width = ownProp(opts, 'width')
        const height = ownProp(opts, 'height')
        if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
            throw new RangeError(`PointResource dimensions must be positive integers, got ${formatValue(width)}x${formatValue(height)}`)
        }
        const storageSlots = width * height
        const capacity = ownProp(opts, 'capacity') === undefined ? storageSlots : ownProp(opts, 'capacity')
        if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > storageSlots) {
            throw new RangeError(`capacity must be an integer in [0, ${storageSlots}], got ${formatValue(capacity)}`)
        }
        const kind = ownProp(opts, 'kind') === undefined ? 'points' : ownProp(opts, 'kind')
        if (!VALID_KINDS.has(kind)) {
            throw new TypeError(`Invalid point resource kind: ${formatValue(kind)}`)
        }

        const localTransform = normalizeMat4(ownProp(opts, 'localTransform'))
        const initialBirthId = ownProp(opts, 'initialBirthId') ?? 0
        if (!Number.isSafeInteger(initialBirthId) || initialBirthId < 0 || initialBirthId > MAX_POINT_BIRTH_ID + 1) {
            throw new RangeError(`initialBirthId out of range: ${formatValue(initialBirthId)}`)
        }

        const customDefs = normalizeCustomAttributes(ownProp(opts, 'customAttributes'), kind)
        const budget = ownProp(opts, 'budget') || new GpuMemoryBudget()
        const idAllocator = ownProp(opts, 'idAllocator') || new PointIdAllocator({
            initialObjectId: ownProp(opts, 'objectId') ?? 0,
            initialBirthId,
        })

        const useExplicitObjectId = ownProp(opts, 'objectId') !== undefined && ownProp(opts, 'objectId') !== null
        if (useExplicitObjectId) {
            assertValidObjectId(ownProp(opts, 'objectId'))
        } else {
            idAllocator.preflightObjectIds(1)
        }

        const id = typeof ownProp(opts, 'id') === 'string' && ownProp(opts, 'id').length > 0
            ? ownProp(opts, 'id')
            : `pr_${++nextPointResourceInstanceId}_standalone`
        const ownerKey = `point_resource:${id}`

        const ownedSpecs = [
            { name: 'xyz', format: 'rgba32f', role: 'position-liveness', defaultValue: [0, 0, 0, 0] },
            { name: 'vel', format: 'rgba32f', role: 'velocity', defaultValue: [0, 0, 0, 0] },
            { name: 'legacyRgba', format: 'rgba8', role: 'legacy-premul-srgb', defaultValue: [0, 0, 0, 0] },
            { name: 'ids', format: 'rgba32f', role: 'identity-limbs', defaultValue: [0, 0, 0, 0] },
        ]
        if (ownProp(opts, 'includeLinearColor') === true || kind === 'gaussians') {
            ownedSpecs.push({ name: 'linearColor', format: 'rgba32f', role: 'straight-linear-color', defaultValue: [0, 0, 0, 0] })
        }
        if (kind === 'gaussians') {
            ownedSpecs.push({ name: 'scale', format: 'rgba32f', role: 'gaussian-scale', defaultValue: [1, 1, 1, 0] })
            ownedSpecs.push({ name: 'rotation', format: 'rgba32f', role: 'gaussian-rotation', defaultValue: [0, 0, 0, 1] })
        }
        ownedSpecs.push(...customDefs)

        const plannedBudgetRecords = ownedSpecs.map((spec) => {
            const texId = `point_resource_${id}_${spec.name}_g0`
            const bytes = computeTextureBytes({ width, height, format: spec.format })
            return {
                spec,
                texId,
                record: {
                    id: texId,
                    category: 'object',
                    bytes,
                    owner: ownerKey,
                    label: `${id}.${spec.name}`,
                },
            }
        })

        const createdTexIds = []
        budget.transaction(
            plannedBudgetRecords.map(item => item.record),
            {
                context: `create-point-resource:${id}`,
                allocate: () => {
                    for (const item of plannedBudgetRecords) {
                        backend.createTexture(item.texId, {
                            width,
                            height,
                            format: item.spec.format,
                            usage: ['render', 'sample', 'copySrc', 'copyDst'],
                        })
                        createdTexIds.push(item.texId)
                        initializeAttributeDefaults(backend, item.texId, item.spec, storageSlots)
                    }
                },
                rollback: () => {
                    for (const texId of createdTexIds) {
                        try {
                            backend.destroyTexture(texId)
                        } catch {
                            // Preserve original error.
                        }
                    }
                },
            }
        )

        for (const item of plannedBudgetRecords) {
            const texRecord = backend.textures.get(item.texId)
            budget.updateHandle(item.texId, texRecord?.handle ?? null)
        }

        const objectId = useExplicitObjectId
            ? idAllocator.registerObjectId(ownProp(opts, 'objectId'), initialBirthId)
            : idAllocator.allocateObjectId(initialBirthId)

        return new PointResource({
            id,
            backend,
            pipeline: null,
            legacyBinding: null,
            budget,
            idAllocator,
            objectId,
            kind,
            space: ownProp(opts, 'space') || 'local',
            localTransform,
            width,
            height,
            capacity,
            initialAttributes: plannedBudgetRecords.map(item => ({
                name: item.spec.name,
                format: item.spec.format,
                owned: true,
                role: item.spec.role,
                textureId: item.texId,
                budgetId: item.texId,
                defaultValue: item.spec.defaultValue,
            })),
        })
    }

    _assertAlive() {
        if (this._disposed) {
            throw new PointResourceError(`PointResource "${this._id}" has been disposed`, 'POINT_RESOURCE_DISPOSED')
        }
    }

    get id() { return this._id }
    get objectId() { return this._objectId }
    get kind() { return this._kind }
    get space() { return this._space }
    get localTransform() { return new Float32Array(this._localTransform) }
    get bounds() {
        return {
            min: [...this._bounds.min],
            max: [...this._bounds.max],
            valid: this._bounds.valid,
        }
    }
    get revision() { return this._revision }
    get capacity() { return this._capacity }
    get activeCount() { return this._activeCount }
    get width() { return this._width }
    get height() { return this._height }
    get disposed() { return this._disposed }
    get budget() { return this._budget }
    get idAllocator() { return this._idAllocator }
    get ownerStep() { return this._legacyBinding?.ownerStep ?? null }
    get consumers() { return this._legacyBinding ? this._legacyBinding.consumers.map(c => ({ ...c })) : [] }

    get attributes() {
        const out = Object.create(null)
        for (const [name, desc] of this._attributes.entries()) {
            out[name] = {
                name: desc.name,
                format: desc.format,
                owned: desc.owned,
                role: desc.role,
                textureId: this.getAttributeTextureId(name),
                defaultValue: [...desc.defaultValue],
            }
        }
        return out
    }

    /**
     * Metadata header independent of backing texture dimensions.
     */
    getHeader() {
        return {
            id: this._id,
            objectId: this._objectId,
            kind: this._kind,
            space: this._space,
            localTransform: Array.from(this._localTransform),
            bounds: this.bounds,
            revision: this._revision,
            capacity: this._capacity,
            activeCount: this._activeCount,
            attributes: this.attributes,
        }
    }

    /**
     * Versioned typed-point attribute layout declaration (v1) describing
     * built-in and unknown custom attributes in declaration order.
     * @param {{ assetPrefix?: string|null, includeAssets?: boolean }} [options]
     */
    getAttributeLayout(options = {}) {
        this._assertAlive()
        const opts = options && typeof options === 'object' ? options : {}
        const hasAssetPrefix = Object.hasOwn(opts, 'assetPrefix') && ownProp(opts, 'assetPrefix') !== undefined
        const assetPrefix = hasAssetPrefix ? ownProp(opts, 'assetPrefix') : null
        if (assetPrefix !== null && (typeof assetPrefix !== 'string' || !assetPrefix.startsWith('assets/'))) {
            throw new TypeError('getAttributeLayout assetPrefix must be null or a string starting with "assets/"')
        }
        const descs = [...this._attributes.values()]
        const allHaveStoredAssets = descs.length > 0 && descs.every(desc => typeof desc.asset === 'string')
        const includeStoredAssets = !hasAssetPrefix && ownProp(opts, 'includeAssets') !== false && allHaveStoredAssets
        return {
            version: POINT_ATTRIBUTE_LAYOUT_VERSION,
            kind: this._kind,
            width: this._width,
            height: this._height,
            capacity: this._capacity,
            space: this._space,
            localTransform: Array.from(this._localTransform),
            objectId: this._objectId,
            attributes: descs.map((desc) => {
                const entry = {
                    name: desc.name,
                    format: desc.format,
                    role: desc.role,
                    defaultValue: [...desc.defaultValue],
                }
                if (desc.name === 'legacyRgba' && desc.format === 'rgba32f') {
                    entry.format = 'rgba8'
                    entry.defaultValue = desc.defaultValue.map(portableColorByte)
                }
                if (assetPrefix !== null) {
                    entry.asset = `${assetPrefix}${desc.name}.bin`
                } else if (includeStoredAssets) {
                    entry.asset = desc.asset
                }
                return entry
            }),
        }
    }

    _applyImportedLayoutDeclaration(layout) {
        const reordered = new Map()
        for (const attr of layout.attributes) {
            const existing = this._attributes.get(attr.name)
            if (!existing) {
                throw new PointResourceError(
                    `Imported attribute "${attr.name}" is missing from PointResource`,
                    'POINT_ATTRIBUTE_NOT_FOUND'
                )
            }
            const updated = {
                ...existing,
                defaultValue: [...attr.defaultValue],
            }
            if (attr.asset !== undefined) {
                updated.asset = attr.asset
            } else {
                delete updated.asset
            }
            reordered.set(attr.name, updated)
        }
        this._attributes = reordered
    }

    /**
     * Save this typed point resource's versioned attribute layout and raw
     * RGBA attribute payloads (`assets/*.bin`) into a version 2 Portable
     * package file map. Preserves imported declaration order, defaults, and
     * payload paths by default; routes only new or explicitly relocated
     * payloads to new paths after checking for asset collisions.
     *
     * @param {Map<string, Uint8Array|string>|Object} basePackageFiles
     * @param {{ assetPrefix?: string, backend?: 'webgl2'|'webgpu', chargeBudget?: boolean }} [options]
     */
    async exportToPortablePackage(basePackageFiles, options = {}) {
        this._assertAlive()
        const opts = options && typeof options === 'object' ? options : {}
        const hasExplicitPrefix = Object.hasOwn(opts, 'assetPrefix') && ownProp(opts, 'assetPrefix') !== undefined
        const defaultPrefix = 'assets/points-'
        const explicitPrefix = hasExplicitPrefix ? ownProp(opts, 'assetPrefix') : null
        if (explicitPrefix !== null && (typeof explicitPrefix !== 'string' || !explicitPrefix.startsWith('assets/'))) {
            throw new TypeError('exportToPortablePackage assetPrefix must start with "assets/"')
        }
        const backendProfile = resolveBackendProfile(this._backend, ownProp(opts, 'backend'))
        const baseLoaded = isLoadedPortablePackage(basePackageFiles)
            ? basePackageFiles
            : loadPortablePackage(basePackageFiles, { backend: backendProfile })
        if (!Array.isArray(baseLoaded.diagnostics) || baseLoaded.diagnostics.length > 0 || !baseLoaded.definition) {
            throw new PointAttributeLayoutError(
                Array.isArray(baseLoaded.diagnostics) && baseLoaded.diagnostics.length > 0
                    ? baseLoaded.diagnostics
                    : [{ code: 'invalid-package', path: '', message: 'base package failed to load' }]
            )
        }
        if (baseLoaded.profile !== 'v2') {
            throw new PointAttributeLayoutError([{
                code: 'unsupported-format',
                path: 'format',
                message: 'pointAttributeLayout export requires a version 2 Portable package',
            }])
        }

        const exportedFiles = packageFiles(baseLoaded)
        const baseOwnedAssetPaths = new Set(
            (baseLoaded.pointAttributeLayout?.attributes || [])
                .map(attr => attr.asset)
                .filter(assetPath => typeof assetPath === 'string')
        )

        const baseLayout = this.getAttributeLayout({ assetPrefix: null })
        const descs = [...this._attributes.values()]
        const plannedAttributes = []
        const usedAssetPaths = new Set()
        const collisionDiagnostics = []

        for (let index = 0; index < descs.length; index++) {
            const desc = descs[index]
            const entry = baseLayout.attributes[index]
            const targetAsset = explicitPrefix !== null
                ? `${explicitPrefix}${desc.name}.bin`
                : (typeof desc.asset === 'string' ? desc.asset : `${defaultPrefix}${desc.name}.bin`)

            if (usedAssetPaths.has(targetAsset)) {
                collisionDiagnostics.push({
                    code: 'duplicate-attribute-asset',
                    path: `pointAttributeLayout.attributes.${index}.asset`,
                    message: `attribute '${desc.name}' payload path '${targetAsset}' collides with another point attribute`,
                })
                continue
            }
            if (exportedFiles.has(targetAsset) && !baseOwnedAssetPaths.has(targetAsset)) {
                collisionDiagnostics.push({
                    code: 'attribute-asset-collision',
                    path: `pointAttributeLayout.attributes.${index}.asset`,
                    message: `attribute '${desc.name}' payload path '${targetAsset}' collides with an existing unrelated package asset`,
                })
                continue
            }
            usedAssetPaths.add(targetAsset)
            plannedAttributes.push({ ...entry, asset: targetAsset })
        }

        if (collisionDiagnostics.length > 0) {
            throw new PointAttributeLayoutError(collisionDiagnostics)
        }

        const layout = {
            ...baseLayout,
            attributes: plannedAttributes,
        }

        const encodedPayloads = []
        for (const attr of layout.attributes) {
            const { data } = await this.readAttribute(attr.name, { chargeBudget: ownProp(opts, 'chargeBudget') })
            const payload = attr.name === 'legacyRgba' && data instanceof Float32Array
                ? Uint8Array.from(data, portableColorByte) : data
            encodedPayloads.push([attr.asset, encodePointAttributePayload(payload, attr.format)])
        }

        for (const oldAssetPath of baseOwnedAssetPaths) {
            if (!usedAssetPaths.has(oldAssetPath)) {
                exportedFiles.delete(oldAssetPath)
            }
        }
        for (const [assetPath, bytes] of encodedPayloads) {
            exportedFiles.set(assetPath, bytes)
        }

        const definition = JSON.parse(JSON.stringify(baseLoaded.definition))
        definition.pointAttributeLayout = layout
        exportedFiles.set('definition.json', new TextEncoder().encode(`${JSON.stringify(definition, null, 2)}\n`))

        const verified = loadPortablePackage(exportedFiles, {
            backend: backendProfile,
            requirePointPayloads: true,
        })
        if (verified.diagnostics.length > 0 || !verified.definition) {
            throw new PointAttributeLayoutError(verified.diagnostics)
        }
        return {
            files: packageFiles(verified),
            layout: verified.pointAttributeLayout,
            definition: verified.definition,
            assets: verified.assets,
            loaded: verified,
        }
    }

    /**
     * Create a standalone or legacy-attached PointResource from a Portable
     * package carrying a versioned `pointAttributeLayout` and `assets/*.bin`
     * payloads. Refuses any invalid layout or payload before allocating any
     * GPU texture or advancing any ID counter.
     */
    static async fromPortablePackage(packageInput, options = {}) {
        const opts = options && typeof options === 'object' ? options : {}
        const pipeline = ownProp(opts, 'pipeline') || null
        const backend = pipeline ? pipeline.backend : ownProp(opts, 'backend')
        if (!backend || typeof backend.createTexture !== 'function') {
            throw new TypeError('PointResource.fromPortablePackage requires a GPU backend or live pipeline')
        }
        const backendProfile = resolveBackendProfile(backend, ownProp(opts, 'backendProfile'))
        const { layout, decodedBuffers, liveIdentities, metrics } = loadAndDecodePointLayoutPackage(packageInput, {
            backendProfile,
        })

        const customAttributes = layout.attributes
            .filter(attr => attr.role === 'custom')
            .map(attr => ({ name: attr.name, format: attr.format, defaultValue: [...attr.defaultValue] }))
        const includeLinearColor = layout.attributes.some(attr => attr.name === 'linearColor')

        const budget = ownProp(opts, 'budget') || new GpuMemoryBudget()
        const idAllocator = ownProp(opts, 'idAllocator') || new PointIdAllocator({
            initialObjectId: ownProp(opts, 'objectId') ?? layout.objectId ?? 0,
            initialBirthId: ownProp(opts, 'initialBirthId') ?? 0,
        })
        const resolvedObjectId = ownProp(opts, 'objectId') ?? layout.objectId

        if (pipeline) {
            const binding = resolveLegacyEmitterBinding(pipeline, ownProp(opts, 'emitterStep'))
            adaptImportedEmitterColors(binding, layout, decodedBuffers)
            const xyzSurface = pipeline.surfaces.get(binding.xyzSurfaceName)
            const velSurface = pipeline.surfaces.get(binding.velSurfaceName)
            const rgbaSurface = pipeline.surfaces.get(binding.rgbaSurfaceName)
            const xyzTex = backend.textures.get(xyzSurface.read)
            if (!xyzTex || xyzTex.width !== layout.width || xyzTex.height !== layout.height) {
                throw new PointAttributeLayoutError([{
                    code: 'layout-dimensions-mismatch',
                    path: 'pointAttributeLayout',
                    message: `package layout dimensions ${layout.width}x${layout.height} do not match legacy emitter ${xyzTex?.width}x${xyzTex?.height}`,
                }])
            }
            const borrowedUploads = [
                { name: 'xyz', texId: xyzSurface.read, tex: validateRgbaUpload(backend, xyzSurface.read, decodedBuffers.xyz) },
                { name: 'vel', texId: velSurface.read, tex: validateRgbaUpload(backend, velSurface.read, decodedBuffers.vel) },
                { name: 'legacyRgba', texId: rgbaSurface.read, tex: validateRgbaUpload(backend, rgbaSurface.read, decodedBuffers.legacyRgba) },
            ]
            const borrowedNames = new Set(['xyz', 'vel', 'legacyRgba'])
            const resource = PointResource.attachToLegacyEmitter({
                id: ownProp(opts, 'id'),
                pipeline,
                emitterStep: ownProp(opts, 'emitterStep'),
                budget,
                idAllocator,
                objectId: resolvedObjectId,
                initialBirthId: ownProp(opts, 'initialBirthId'),
                capacity: layout.capacity,
                space: layout.space ?? ownProp(opts, 'space') ?? 'agent',
                localTransform: layout.localTransform ?? ownProp(opts, 'localTransform'),
                kind: layout.kind,
                includeLinearColor,
                customAttributes,
            })
            try {
                if (isWebGPUBackend(backend) && backend._pendingFrameWork?.size > 0 && typeof backend.waitForPendingFrameWork === 'function') {
                    await backend.waitForPendingFrameWork()
                }
                for (const attr of layout.attributes) {
                    if (borrowedNames.has(attr.name)) continue
                    const texId = resource.getAttributeTextureId(attr.name)
                    const tex = validateRgbaUpload(backend, texId, decodedBuffers[attr.name])
                    uploadRawRgbaTexture(backend, texId, tex, decodedBuffers[attr.name])
                }
                for (const upload of borrowedUploads) {
                    uploadRawRgbaTexture(backend, upload.texId, upload.tex, decodedBuffers[upload.name])
                }
                if (isWebGPUBackend(backend)) await backend.queue.onSubmittedWorkDone()
            } catch (error) {
                resource.dispose()
                throw error
            }
            resource._applyImportedLayoutDeclaration(layout)
            resource._recordSyncedStateFromXyz(decodedBuffers.xyz)
            resource._activeCount = metrics.activeCount
            resource._bounds = metrics.bounds
            for (const identity of liveIdentities) {
                resource._idAllocator.registerObjectId(identity.objectId)
                resource._idAllocator.observeBirthId(identity.objectId, identity.birthId)
            }
            return resource
        }

        const resource = PointResource.createStandalone({
            id: ownProp(opts, 'id'),
            backend,
            width: layout.width,
            height: layout.height,
            capacity: layout.capacity,
            kind: layout.kind,
            space: layout.space ?? ownProp(opts, 'space') ?? 'local',
            localTransform: layout.localTransform ?? ownProp(opts, 'localTransform'),
            objectId: resolvedObjectId,
            initialBirthId: ownProp(opts, 'initialBirthId'),
            idAllocator,
            budget,
            includeLinearColor,
            customAttributes,
        })
        try {
            if (isWebGPUBackend(backend) && backend._pendingFrameWork?.size > 0 && typeof backend.waitForPendingFrameWork === 'function') {
                await backend.waitForPendingFrameWork()
            }
            for (const attr of layout.attributes) {
                const texId = resource.getAttributeTextureId(attr.name)
                const tex = validateRgbaUpload(backend, texId, decodedBuffers[attr.name])
                uploadRawRgbaTexture(backend, texId, tex, decodedBuffers[attr.name])
            }
            if (isWebGPUBackend(backend)) await backend.queue.onSubmittedWorkDone()
        } catch (error) {
            resource.dispose()
            throw error
        }
        resource._applyImportedLayoutDeclaration(layout)
        resource._recordSyncedStateFromXyz(decodedBuffers.xyz)
        resource._activeCount = metrics.activeCount
        resource._bounds = metrics.bounds
        for (const identity of liveIdentities) {
            resource._idAllocator.registerObjectId(identity.objectId)
            resource._idAllocator.observeBirthId(identity.objectId, identity.birthId)
        }
        return resource
    }

    getAttributeTextureId(name) {
        const desc = this._attributes.get(name)
        if (!desc) return null
        if (!desc.owned && desc.surfaceName && this._pipeline) {
            const surface = this._pipeline.surfaces.get(desc.surfaceName)
            return surface ? surface.read : null
        }
        return desc.textureId || null
    }

    getOwnedTextureIds() {
        const ids = []
        for (const desc of this._attributes.values()) {
            if (desc.owned && desc.textureId) ids.push(desc.textureId)
        }
        return ids
    }

    getOwnedGpuHandles() {
        const map = new Map()
        for (const desc of this._attributes.values()) {
            if (desc.owned && desc.textureId) {
                const tex = this._backend?.textures?.get?.(desc.textureId)
                map.set(desc.textureId, tex?.handle ?? null)
            }
        }
        return map
    }

    setTransform(localTransform, space = this._space) {
        this._assertAlive()
        this._localTransform = normalizeMat4(localTransform)
        if (typeof space === 'string' && space.length > 0) {
            this._space = space
        }
        this._revision += 1
        return this._revision
    }

    _recordSyncedStateFromXyz(xyzData) {
        if (this._syncedAlive.length !== this._capacity) {
            this._syncedAlive = new Uint8Array(this._capacity)
            this._syncedXyz = new Float32Array(this._capacity * 4)
        }
        for (let slot = 0; slot < this._capacity; slot++) {
            const base = slot * 4
            const alive = xyzData[base + 3] >= 0.5
            this._syncedAlive[slot] = alive ? 1 : 0
            if (alive) {
                this._syncedXyz[base] = xyzData[base]
                this._syncedXyz[base + 1] = xyzData[base + 1]
                this._syncedXyz[base + 2] = xyzData[base + 2]
                this._syncedXyz[base + 3] = xyzData[base + 3]
            } else {
                this._syncedXyz[base] = 0
                this._syncedXyz[base + 1] = 0
                this._syncedXyz[base + 2] = 0
                this._syncedXyz[base + 3] = 0
            }
        }
        this._lastSyncStep = this._pipeline?.clock?.stepsSinceStart ?? null
    }

    /**
     * Inspect live legacy global_xyz without altering legacy surfaces, compute
     * conservative bounds & activeCount, preserve surviving particle identities
     * and custom payloads, allocate fresh birthIds + reset custom/Gaussian
     * payloads for newly born or respawned (W = 2) slots, and stay idempotent on
     * repeated syncs of an unchanged frame. Assumes syncing each simulation step:
     * a slot that respawns and returns to W = 1 at an identical position between
     * skipped syncs retains its previous identity.
     */
    async syncFromLegacyGpu(options = {}) {
        this._assertAlive()
        const opts = options && typeof options === 'object' ? options : {}
        const assignIds = ownProp(opts, 'assignIds') !== false
        const { data: xyzData } = await this.readAttribute('xyz')
        const { activeCount, bounds } = computeConservativeBounds(xyzData, this._capacity)

        if (!assignIds) {
            this._activeCount = activeCount
            this._bounds = bounds
            this._revision += 1
            return this.getHeader()
        }

        const currentStep = this._pipeline?.clock?.stepsSinceStart ?? null
        const stepChanged = currentStep !== null && this._lastSyncStep !== null && currentStep !== this._lastSyncStep
        const idsTexId = this.getAttributeTextureId('ids')
        const { data: idsData } = await this.readAttribute('ids')

        const newBirthSlots = []
        const diedSlots = []
        const retainedMaxBirthByObj = new Map()

        for (let slot = 0; slot < this._capacity; slot++) {
            const base = slot * 4
            const w = xyzData[base + 3]
            const alive = w >= 0.5
            const wasAlive = this._syncedAlive[slot] === 1

            if (!alive) {
                if (wasAlive ||
                    idsData[base] !== 0 || idsData[base + 1] !== 0 ||
                    idsData[base + 2] !== 0 || idsData[base + 3] !== 0) {
                    diedSlots.push(slot)
                }
                continue
            }

            const prevW = this._syncedXyz[base + 3]
            const xyzChanged =
                !Object.is(xyzData[base], this._syncedXyz[base]) ||
                !Object.is(xyzData[base + 1], this._syncedXyz[base + 1]) ||
                !Object.is(xyzData[base + 2], this._syncedXyz[base + 2])
            const isRespawn = w >= 1.5 && (!wasAlive || prevW < 1.5 || xyzChanged || stepChanged)

            if (!wasAlive || isRespawn) {
                newBirthSlots.push(slot)
            } else {
                const decoded = decodePointIdLimbs(
                    idsData[base],
                    idsData[base + 1],
                    idsData[base + 2],
                    idsData[base + 3]
                )
                const prevMax = retainedMaxBirthByObj.get(decoded.objectId)
                if (prevMax === undefined || decoded.birthId > prevMax) {
                    retainedMaxBirthByObj.set(decoded.objectId, decoded.birthId)
                }
            }
        }

        // Preflight birth capacity BEFORE mutating any counter, texture, or tracked state.
        if (newBirthSlots.length > 0) {
            const retainedMax = retainedMaxBirthByObj.get(this._objectId)
            const currentNext = this._idAllocator.nextBirthIdFor(this._objectId)
            const effectiveStart = retainedMax !== undefined ? Math.max(currentNext, retainedMax + 1) : currentNext
            const remaining = Math.max(0, (MAX_POINT_BIRTH_ID + 1) - effectiveStart)
            if (newBirthSlots.length > remaining) {
                throw new PointIdExhaustedError(
                    `birthId counter exhausted for object ${this._objectId}: requested ${newBirthSlots.length}, remaining ${remaining}`,
                    'POINT_BIRTH_ID_EXHAUSTED',
                    { objectId: this._objectId, requested: newBirthSlots.length, remaining, nextBirthId: effectiveStart }
                )
            }
        }

        const boundsChanged =
            this._activeCount !== activeCount ||
            this._bounds.valid !== bounds.valid ||
            !this._bounds.min.every((v, i) => v === bounds.min[i]) ||
            !this._bounds.max.every((v, i) => v === bounds.max[i])

        if (newBirthSlots.length === 0 && diedSlots.length === 0) {
            this._recordSyncedStateFromXyz(xyzData)
            if (boundsChanged) {
                this._activeCount = activeCount
                this._bounds = bounds
                this._revision += 1
            }
            return this.getHeader()
        }

        // Read every owned payload attribute that will be reset BEFORE mutating
        // counters, writing ids, or updating tracked state, so a budget refusal
        // on any readback leaves all GPU textures, counters, and revision intact.
        const payloadResets = []
        if (newBirthSlots.length > 0) {
            for (const [name, desc] of this._attributes.entries()) {
                if (!desc.owned || name === 'ids' || name === 'xyz' || name === 'vel' || name === 'legacyRgba') {
                    continue
                }
                const { data } = await this.readAttribute(name)
                payloadResets.push({ desc, data })
            }
        }

        for (const [objId, maxBirth] of retainedMaxBirthByObj.entries()) {
            this._idAllocator.observeBirthId(objId, maxBirth)
        }
        const births = this._idAllocator.allocateBirthIds(this._objectId, newBirthSlots.length)
        for (const slot of diedSlots) {
            const base = slot * 4
            idsData[base] = 0
            idsData[base + 1] = 0
            idsData[base + 2] = 0
            idsData[base + 3] = 0
        }
        for (let i = 0; i < newBirthSlots.length; i++) {
            encodePointIdLimbs(this._objectId, births[i], idsData, newBirthSlots[i] * 4)
        }
        await writeRawRgbaTexture(this._backend, idsTexId, idsData)

        // Reset owned payload attributes (custom + optional linearColor/scale/rotation)
        // on newly born / respawned slots so respawned slots never inherit dead payloads.
        for (const { desc, data } of payloadResets) {
            for (const slot of newBirthSlots) {
                fillSlotDefault(data, slot, desc.defaultValue)
            }
            await writeRawRgbaTexture(this._backend, desc.textureId, data)
        }

        this._recordSyncedStateFromXyz(xyzData)
        this._activeCount = activeCount
        this._bounds = bounds
        this._revision += 1
        return this.getHeader()
    }

    async readAttribute(name, options = {}) {
        this._assertAlive()
        const texId = this.getAttributeTextureId(name)
        if (!texId) {
            throw new PointResourceError(`Unknown point attribute "${name}"`, 'POINT_ATTRIBUTE_NOT_FOUND')
        }
        const opts = options && typeof options === 'object' ? options : {}
        const chargeBudget = ownProp(opts, 'chargeBudget') !== false
        return readRawRgbaTexture(
            this._backend,
            texId,
            chargeBudget && this._budget ? { budget: this._budget, owner: this._budgetOwnerKey } : undefined
        )
    }

    async readSnapshot() {
        this._assertAlive()
        const buffers = Object.create(null)
        for (const name of this._attributes.keys()) {
            const { data } = await this.readAttribute(name)
            buffers[name] = data
        }
        const customNames = [...this._attributes.values()]
            .filter(desc => desc.role === 'custom')
            .map(desc => desc.name)

        const slots = new Array(this._capacity)
        const byIdentity = new Map()
        for (let slot = 0; slot < this._capacity; slot++) {
            const base = slot * 4
            const xyz = [buffers.xyz[base], buffers.xyz[base + 1], buffers.xyz[base + 2], buffers.xyz[base + 3]]
            const vel = [buffers.vel[base], buffers.vel[base + 1], buffers.vel[base + 2], buffers.vel[base + 3]]
            const legacyRgba = [
                buffers.legacyRgba[base],
                buffers.legacyRgba[base + 1],
                buffers.legacyRgba[base + 2],
                buffers.legacyRgba[base + 3],
            ]
            const idLimbs = [buffers.ids[base], buffers.ids[base + 1], buffers.ids[base + 2], buffers.ids[base + 3]]
            const alive = xyz[3] >= 0.5
            const decoded = alive ? decodePointIdLimbs(idLimbs[0], idLimbs[1], idLimbs[2], idLimbs[3]) : null
            const custom = Object.create(null)
            for (const cName of customNames) {
                const cBuf = buffers[cName]
                custom[cName] = [cBuf[base], cBuf[base + 1], cBuf[base + 2], cBuf[base + 3]]
            }
            const entry = {
                slot,
                alive,
                w: xyz[3],
                xyz,
                vel,
                legacyRgba,
                idLimbs,
                objectId: decoded ? decoded.objectId : null,
                birthId: decoded ? decoded.birthId : null,
                custom,
            }
            if (buffers.linearColor) {
                entry.linearColor = [
                    buffers.linearColor[base],
                    buffers.linearColor[base + 1],
                    buffers.linearColor[base + 2],
                    buffers.linearColor[base + 3],
                ]
            }
            if (buffers.scale) {
                entry.scale = [
                    buffers.scale[base],
                    buffers.scale[base + 1],
                    buffers.scale[base + 2],
                    buffers.scale[base + 3],
                ]
            }
            if (buffers.rotation) {
                entry.rotation = [
                    buffers.rotation[base],
                    buffers.rotation[base + 1],
                    buffers.rotation[base + 2],
                    buffers.rotation[base + 3],
                ]
            }
            slots[slot] = entry
            if (alive && decoded) {
                byIdentity.set(pointIdKey(decoded.objectId, decoded.birthId), entry)
            }
        }

        return { header: this.getHeader(), buffers, slots, byIdentity }
    }

    /**
     * Write explicit slots across built-in and custom attributes with preflight
     * ID-capacity and schema checks so any refusal leaves prior revision and
     * GPU bytes untouched.
     */
    async writeSlots(entries, options = {}) {
        this._assertAlive()
        if (!Array.isArray(entries)) {
            throw new TypeError('writeSlots requires an array of slot entries')
        }
        const opts = options && typeof options === 'object' ? options : {}
        const clearUnlisted = ownProp(opts, 'clearUnlisted') === true
        if (ownProp(opts, 'operator')) {
            validatePointOperator(ownProp(opts, 'operator'), this.attributes, { kind: this._kind })
        }

        const seenSlots = new Set()
        const prepared = []
        for (const input of entries) {
            if (!input || typeof input !== 'object') {
                throw new TypeError('writeSlots entry must be an object')
            }
            const { slot, objectId, birthId, allocateBirthId, xyz, custom } = input
            if (!Number.isSafeInteger(slot) || slot < 0 || slot >= this._capacity) {
                throw new RangeError(`Slot ${slot} out of bounds [0, ${this._capacity - 1}]`)
            }
            if (seenSlots.has(slot)) {
                throw new RangeError(`Duplicate slot ${slot} in writeSlots batch`)
            }
            seenSlots.add(slot)
            const entry = { slot, objectId, birthId, allocateBirthId, xyz: snapshotSlotTuple(xyz, 'rgba32f', `Slot ${slot} xyz`) }
            const alive = entry.xyz[3] >= 0.5
            if (entry.objectId !== undefined && entry.objectId !== null) {
                assertValidObjectId(entry.objectId)
            }
            if (entry.birthId !== undefined && entry.birthId !== null) {
                assertValidBirthId(entry.birthId)
            } else if (alive && entry.allocateBirthId === false && clearUnlisted) {
                throw new RangeError(`Slot ${slot} requires a birthId or allocateBirthId when clearUnlisted is true`)
            }
            for (const name of ['vel', 'legacyRgba', 'linearColor', 'scale', 'rotation']) {
                const tuple = input[name]
                if (tuple !== undefined) {
                    const format = this._attributes.get(name)?.format ?? 'rgba32f'
                    const values = snapshotSlotTuple(tuple, format, `Slot ${slot} ${name}`)
                    const byteColor = name === 'legacyRgba' && format === 'rgba32f' &&
                        (tuple instanceof Uint8Array || tuple instanceof Uint8ClampedArray)
                    entry[name] = byteColor ? values.map(byte => byte / 255) : values
                }
            }
            if ((entry.scale !== undefined || entry.rotation !== undefined) && this._kind !== 'gaussians') {
                throw new PointResourceError(
                    'Cannot write Gaussian scale/rotation to an ordinary point resource',
                    'POINT_RESOURCE_NOT_GAUSSIAN'
                )
            }
            if (custom !== undefined) {
                entry.custom = Object.create(null)
                for (const [cName, tuple] of customSlotEntries(custom)) {
                    const desc = this._attributes.get(cName)
                    if (!desc || desc.role !== 'custom') {
                        throw new PointResourceError(`Undeclared custom attribute "${cName}"`, 'POINT_ATTRIBUTE_NOT_FOUND')
                    }
                    entry.custom[cName] = snapshotSlotTuple(tuple, desc.format, `Slot ${slot} custom.${cName}`)
                }
            }
            prepared.push(entry)
        }

        const storageSlots = this._width * this._height
        const buffers = Object.create(null)
        for (const [name, desc] of this._attributes.entries()) {
            if (clearUnlisted) {
                buffers[name] = fillAllDefaults(createZeroBuffer(desc.format, storageSlots), storageSlots, desc.defaultValue)
            } else {
                const { data } = await this.readAttribute(name)
                buffers[name] = data
            }
        }

        // Atomic preflight across retained, explicit, and automatic identities grouped by objectId
        // BEFORE mutating any counter, revision, or GPU texture.
        const activeIdKeys = new Set()
        const maxObservedBirthByObj = new Map()
        const observeFloor = (objId, birthId) => {
            const prev = maxObservedBirthByObj.get(objId)
            if (prev === undefined || birthId > prev) {
                maxObservedBirthByObj.set(objId, birthId)
            }
        }

        if (!clearUnlisted) {
            for (let slot = 0; slot < this._capacity; slot++) {
                if (seenSlots.has(slot)) continue
                const base = slot * 4
                if (!(buffers.xyz[base + 3] >= 0.5)) continue
                const retained = decodePointIdLimbs(
                    buffers.ids[base],
                    buffers.ids[base + 1],
                    buffers.ids[base + 2],
                    buffers.ids[base + 3]
                )
                activeIdKeys.add(pointIdKey(retained.objectId, retained.birthId))
                observeFloor(retained.objectId, retained.birthId)
            }
        }

        const autoCountByObj = new Map()
        const resolvedEntryPlan = []
        for (const entry of prepared) {
            const alive = entry.xyz[3] >= 0.5
            if (!alive) {
                resolvedEntryPlan.push({ entry, alive: false })
                continue
            }
            const hasExplicitObjectId = entry.objectId !== undefined && entry.objectId !== null
            const objId = hasExplicitObjectId ? entry.objectId : this._objectId
            if (entry.birthId !== undefined && entry.birthId !== null) {
                const idKey = pointIdKey(objId, entry.birthId)
                if (activeIdKeys.has(idKey)) {
                    throw new PointResourceError(
                        `Duplicate point identity (${objId}, ${entry.birthId}) in writeSlots`,
                        'POINT_IDENTITY_DUPLICATE',
                        { objectId: objId, birthId: entry.birthId, slot: entry.slot }
                    )
                }
                activeIdKeys.add(idKey)
                observeFloor(objId, entry.birthId)
                resolvedEntryPlan.push({ entry, alive: true, mode: 'explicit', objId, birthId: entry.birthId })
            } else if (entry.allocateBirthId === false) {
                const base = entry.slot * 4
                if (!(buffers.xyz[base + 3] >= 0.5)) {
                    throw new PointResourceError(
                        `Cannot retain identity on dead slot ${entry.slot} with allocateBirthId: false`,
                        'POINT_IDENTITY_NOT_FOUND',
                        { slot: entry.slot }
                    )
                }
                const existing = decodePointIdLimbs(
                    buffers.ids[base],
                    buffers.ids[base + 1],
                    buffers.ids[base + 2],
                    buffers.ids[base + 3]
                )
                const retainedObjId = hasExplicitObjectId ? entry.objectId : existing.objectId
                const idKey = pointIdKey(retainedObjId, existing.birthId)
                if (activeIdKeys.has(idKey)) {
                    throw new PointResourceError(
                        `Duplicate retained point identity (${retainedObjId}, ${existing.birthId}) in writeSlots`,
                        'POINT_IDENTITY_DUPLICATE',
                        { objectId: retainedObjId, birthId: existing.birthId, slot: entry.slot }
                    )
                }
                activeIdKeys.add(idKey)
                observeFloor(retainedObjId, existing.birthId)
                resolvedEntryPlan.push({ entry, alive: true, mode: 'retained', objId: retainedObjId, birthId: existing.birthId })
            } else {
                autoCountByObj.set(objId, (autoCountByObj.get(objId) || 0) + 1)
                resolvedEntryPlan.push({ entry, alive: true, mode: 'auto', objId })
            }
        }

        // Preflight automatic birth allocation AFTER accounting for all explicit and retained floors.
        for (const [objId, count] of autoCountByObj.entries()) {
            const currentNext = this._idAllocator.nextBirthIdFor(objId)
            const floor = maxObservedBirthByObj.get(objId)
            const effectiveStart = floor !== undefined ? Math.max(currentNext, floor + 1) : currentNext
            const remaining = Math.max(0, (MAX_POINT_BIRTH_ID + 1) - effectiveStart)
            if (count > remaining) {
                throw new PointIdExhaustedError(
                    `birthId counter exhausted for object ${objId}: requested ${count}, remaining ${remaining}`,
                    'POINT_BIRTH_ID_EXHAUSTED',
                    { objectId: objId, requested: count, remaining, nextBirthId: effectiveStart }
                )
            }
        }

        // Commit allocator counters only after all preflight checks pass.
        for (const [objId, maxBirth] of maxObservedBirthByObj.entries()) {
            this._idAllocator.observeBirthId(objId, maxBirth)
        }
        const autoBatchesByObj = new Map()
        for (const [objId, count] of autoCountByObj.entries()) {
            autoBatchesByObj.set(objId, { ids: this._idAllocator.allocateBirthIds(objId, count), cursor: 0 })
        }

        const writtenIdentities = []
        for (const plan of resolvedEntryPlan) {
            const { entry, alive } = plan
            const slot = entry.slot
            const base = slot * 4
            buffers.xyz.set(entry.xyz, base)
            if (entry.vel) buffers.vel.set(entry.vel, base)
            if (entry.legacyRgba) buffers.legacyRgba.set(entry.legacyRgba, base)
            if (entry.linearColor && buffers.linearColor) buffers.linearColor.set(entry.linearColor, base)
            if (entry.scale && buffers.scale) buffers.scale.set(entry.scale, base)
            if (entry.rotation && buffers.rotation) buffers.rotation.set(entry.rotation, base)

            if (alive) {
                const objId = plan.objId
                let bId
                if (plan.mode === 'auto') {
                    const batch = autoBatchesByObj.get(objId)
                    bId = batch.ids[batch.cursor++]
                } else {
                    bId = plan.birthId
                }
                encodePointIdLimbs(objId, bId, buffers.ids, base)
                writtenIdentities.push({ slot, objectId: objId, birthId: bId })
            } else {
                buffers.ids.set([0, 0, 0, 0], base)
            }

            if (entry.custom && typeof entry.custom === 'object') {
                for (const [cName, tuple] of Object.entries(entry.custom)) {
                    buffers[cName].set(tuple, base)
                }
            }
        }

        for (const [name, buf] of Object.entries(buffers)) {
            await writeRawRgbaTexture(this._backend, this.getAttributeTextureId(name), buf)
        }

        const { activeCount, bounds } = computeConservativeBounds(buffers.xyz, this._capacity)
        this._recordSyncedStateFromXyz(buffers.xyz)
        this._activeCount = activeCount
        this._bounds = bounds
        this._revision += 1
        return { revision: this._revision, activeCount, bounds, writtenIdentities }
    }

    /**
     * Compact live particles across all attached attributes (including unknown
     * custom attributes), moving payloads strictly by (objectId, birthId).
     */
    async compact(options = {}) {
        this._assertAlive()
        const opts = options && typeof options === 'object' ? options : {}
        const order = ownProp(opts, 'order') === 'reverse' ? 'reverse' : 'forward'
        const startSlot = ownProp(opts, 'startSlot') === undefined ? 0 : ownProp(opts, 'startSlot')
        if (!Number.isSafeInteger(startSlot) || startSlot < 0) {
            throw new RangeError(`compact startSlot must be a non-negative integer, got ${startSlot}`)
        }

        const operator = ownProp(opts, 'operator') || {
            name: 'compact',
            reads: ['xyz', 'ids'],
            writes: ['xyz', 'vel', 'legacyRgba', 'ids'],
            preserves: 'all-untouched',
            drops: [],
            topologyChange: 'compact',
        }
        const validated = this._validateMethodOperator('compact', operator, 'compact')

        const storageSlots = this._width * this._height
        const dropSet = new Set(validated.drops)
        const srcBuffers = Object.create(null)
        for (const name of this._attributes.keys()) {
            const { data } = await this.readAttribute(name)
            srcBuffers[name] = data
        }

        const liveSlots = []
        for (let slot = 0; slot < this._capacity; slot++) {
            if (srcBuffers.xyz[slot * 4 + 3] >= 0.5) {
                liveSlots.push(slot)
            }
        }
        if (order === 'reverse') {
            liveSlots.reverse()
        }
        if (startSlot + liveSlots.length > this._capacity) {
            throw new RangeError(`compact target range [${startSlot}, ${startSlot + liveSlots.length}) exceeds capacity ${this._capacity}`)
        }

        const dstBuffers = Object.create(null)
        for (const [name, desc] of this._attributes.entries()) {
            if (dropSet.has(name)) continue
            dstBuffers[name] = fillAllDefaults(createZeroBuffer(desc.format, storageSlots), storageSlots, desc.defaultValue)
        }

        const slotMap = new Map()
        for (let i = 0; i < liveSlots.length; i++) {
            const fromSlot = liveSlots[i]
            const toSlot = startSlot + i
            const fromBase = fromSlot * 4
            const toBase = toSlot * 4
            for (const [name, dst] of Object.entries(dstBuffers)) {
                const src = srcBuffers[name]
                dst[toBase] = src[fromBase]
                dst[toBase + 1] = src[fromBase + 1]
                dst[toBase + 2] = src[fromBase + 2]
                dst[toBase + 3] = src[fromBase + 3]
            }
            const decoded = decodePointIdLimbs(
                srcBuffers.ids[fromBase],
                srcBuffers.ids[fromBase + 1],
                srcBuffers.ids[fromBase + 2],
                srcBuffers.ids[fromBase + 3]
            )
            slotMap.set(pointIdKey(decoded.objectId, decoded.birthId), {
                fromSlot,
                toSlot,
                objectId: decoded.objectId,
                birthId: decoded.birthId,
            })
        }

        for (const [name, buf] of Object.entries(dstBuffers)) {
            await writeRawRgbaTexture(this._backend, this.getAttributeTextureId(name), buf)
        }
        this._dropAttributes(validated.drops)

        const { activeCount, bounds } = computeConservativeBounds(dstBuffers.xyz, this._capacity)
        this._recordSyncedStateFromXyz(dstBuffers.xyz)
        this._activeCount = activeCount
        this._bounds = bounds
        this._revision += 1
        return { revision: this._revision, movedCount: liveSlots.length, slotMap }
    }

    _validateMethodOperator(methodName, operator, expectedTopology) {
        const validated = validatePointOperator(operator, this.attributes, { kind: this._kind })
        if (validated.topologyChange !== expectedTopology) {
            throw new PointOperatorContractError(
                `${methodName}() requires an operator with topologyChange === "${expectedTopology}"`
            )
        }
        return validated
    }

    /**
     * Move a live particle's center by exact (objectId, birthId), leaving W,
     * velocity, color, identity, and all unknown custom attributes untouched.
     */
    async moveCenterByIdentity(identity, newPosition, options = {}) {
        this._assertAlive()
        if (!identity || typeof identity !== 'object') {
            throw new TypeError('moveCenterByIdentity requires { objectId, birthId }')
        }
        assertValidObjectId(identity.objectId)
        assertValidBirthId(identity.birthId)
        const position = Array.isArray(newPosition) && newPosition.length === 3
            ? [0, 1, 2].map(i => Object.hasOwn(newPosition, i) ? newPosition[i] : undefined)
            : null
        if (!position || !position.every(isFiniteFloat32)) {
            throw new TypeError('moveCenterByIdentity requires a finite [x, y, z] position')
        }

        const opts = options && typeof options === 'object' ? options : {}
        const operator = ownProp(opts, 'operator') || {
            name: 'moveCenter',
            reads: ['xyz', 'ids'],
            writes: ['xyz'],
            preserves: 'all-untouched',
            drops: [],
            topologyChange: 'none',
        }
        const validated = this._validateMethodOperator('moveCenterByIdentity', operator, 'none')

        const targetLimbs = encodePointIdLimbs(identity.objectId, identity.birthId)
        const { data: xyzData } = await this.readAttribute('xyz')
        const { data: idsData } = await this.readAttribute('ids')

        let foundSlot = -1
        for (let slot = 0; slot < this._capacity; slot++) {
            const base = slot * 4
            if (!(xyzData[base + 3] >= 0.5)) continue
            if (comparePointIdLimbs([idsData[base], idsData[base + 1], idsData[base + 2], idsData[base + 3]], targetLimbs) === 0) {
                foundSlot = slot
                break
            }
        }
        if (foundSlot < 0) {
            throw new PointResourceError(
                `No live point found with identity (${identity.objectId}, ${identity.birthId})`,
                'POINT_IDENTITY_NOT_FOUND'
            )
        }

        const base = foundSlot * 4
        const previousPosition = [xyzData[base], xyzData[base + 1], xyzData[base + 2]]
        xyzData.set(position, base)

        await writeRawRgbaTexture(this._backend, this.getAttributeTextureId('xyz'), xyzData)
        this._dropAttributes(validated.drops)
        const { activeCount, bounds } = computeConservativeBounds(xyzData, this._capacity)
        this._recordSyncedStateFromXyz(xyzData)
        this._activeCount = activeCount
        this._bounds = bounds
        this._revision += 1
        return {
            revision: this._revision,
            slot: foundSlot,
            objectId: identity.objectId,
            birthId: identity.birthId,
            previousPosition,
            position,
        }
    }

    /**
     * Kill a live particle by exact (objectId, birthId), setting W = 0 without
     * mutating surviving particles.
     */
    async killByIdentity(identity, options = {}) {
        this._assertAlive()
        if (!identity || typeof identity !== 'object') {
            throw new TypeError('killByIdentity requires { objectId, birthId }')
        }
        assertValidObjectId(identity.objectId)
        assertValidBirthId(identity.birthId)

        const opts = options && typeof options === 'object' ? options : {}
        const operator = ownProp(opts, 'operator') || {
            name: 'kill',
            reads: ['xyz', 'ids'],
            writes: ['xyz'],
            preserves: 'all-untouched',
            drops: [],
            topologyChange: 'none',
        }
        const validated = this._validateMethodOperator('killByIdentity', operator, 'none')

        const targetLimbs = encodePointIdLimbs(identity.objectId, identity.birthId)
        const { data: xyzData } = await this.readAttribute('xyz')
        const { data: idsData } = await this.readAttribute('ids')

        let foundSlot = -1
        for (let slot = 0; slot < this._capacity; slot++) {
            const base = slot * 4
            if (!(xyzData[base + 3] >= 0.5)) continue
            if (comparePointIdLimbs([idsData[base], idsData[base + 1], idsData[base + 2], idsData[base + 3]], targetLimbs) === 0) {
                foundSlot = slot
                break
            }
        }
        if (foundSlot < 0) {
            throw new PointResourceError(
                `No live point found with identity (${identity.objectId}, ${identity.birthId})`,
                'POINT_IDENTITY_NOT_FOUND'
            )
        }

        xyzData[foundSlot * 4 + 3] = 0
        await writeRawRgbaTexture(this._backend, this.getAttributeTextureId('xyz'), xyzData)
        this._dropAttributes(validated.drops)
        const { activeCount, bounds } = computeConservativeBounds(xyzData, this._capacity)
        this._recordSyncedStateFromXyz(xyzData)
        this._activeCount = activeCount
        this._bounds = bounds
        this._revision += 1
        return {
            revision: this._revision,
            slot: foundSlot,
            objectId: identity.objectId,
            birthId: identity.birthId,
        }
    }

    /**
     * Respawn a new particle into a reused slot with W = 2, a fresh monotonic
     * birthId, and clean default custom/Gaussian attributes (never inheriting
     * prior dead particle payloads).
     */
    async respawnIntoSlot(slot, payload = {}, options = {}) {
        this._assertAlive()
        if (!Number.isSafeInteger(slot) || slot < 0 || slot >= this._capacity) {
            throw new RangeError(`Respawn slot ${slot} out of bounds [0, ${this._capacity - 1}]`)
        }
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.position) || payload.position.length !== 3 ||
            !payload.position.every(v => typeof v === 'number' && Number.isFinite(v))) {
            throw new TypeError('respawnIntoSlot requires payload.position as a finite [x, y, z] tuple')
        }
        const opts = options && typeof options === 'object' ? options : {}
        const operator = ownProp(opts, 'operator') || {
            name: 'respawn',
            reads: ['xyz', 'ids'],
            writes: ['xyz', 'vel', 'legacyRgba', 'ids'],
            preserves: 'all-untouched',
            drops: [],
            topologyChange: 'respawn',
        }
        const validated = this._validateMethodOperator('respawnIntoSlot', operator, 'respawn')

        // Preflight birthId capacity BEFORE mutating state.
        this._idAllocator.preflightBirthIds(this._objectId, 1)

        // Use the batch preflight and staging path for a single fresh identity.
        // A respawn resets omitted attributes instead of inheriting dead data.
        const { position, vel = [0, 0, 0, 0], legacyRgba = new Uint8Array([255, 255, 255, 255]), custom = {} } = payload
        const entry = {
            slot, xyz: [position[0], position[1], position[2], 2], vel, legacyRgba,
            linearColor: payload.linearColor, scale: payload.scale, rotation: payload.rotation,
            custom: Object.fromEntries(customSlotEntries(custom)),
        }
        for (const [name, desc] of this._attributes) {
            if (desc.role === 'custom') {
                if (!Object.hasOwn(entry.custom, name)) entry.custom[name] = desc.defaultValue
            } else if (entry[name] === undefined && (name === 'linearColor' || name === 'scale' || name === 'rotation')) {
                entry[name] = desc.defaultValue
            }
        }
        const { revision, writtenIdentities } = await this.writeSlots([entry])
        this._dropAttributes(validated.drops)
        return { revision, ...writtenIdentities[0], w: 2 }
    }

    /**
     * Allocate (if needed, under GpuMemoryBudget) and compute the separate
     * unfiltered RGBA32F straight-linear color texture from legacy premultiplied
     * sRGB bytes or extended float color on the GPU without modifying legacyRgba.
     */
    async adaptLegacyRgbaToLinear(options = {}) {
        this._assertAlive()
        const opts = options && typeof options === 'object' ? options : {}
        const operator = ownProp(opts, 'operator') || {
            name: 'adaptLegacyRgbaToLinear',
            reads: ['legacyRgba'],
            writes: ['linearColor'],
            creates: this._attributes.has('linearColor') ? [] : [{ name: 'linearColor', format: 'rgba32f' }],
            preserves: 'all-untouched',
            drops: [],
            topologyChange: 'none',
        }
        const validated = this._validateMethodOperator('adaptLegacyRgbaToLinear', operator, 'none')

        let linearDesc = this._attributes.get('linearColor')
        let createdNew = false
        if (!linearDesc) {
            const texId = `point_resource_${this._id}_linearColor_g${this._generation}`
            const bytes = computeTextureBytes({ width: this._width, height: this._height, format: 'rgba32f' })
            let created = false
            this._budget.transaction(
                [{
                    id: texId,
                    category: 'object',
                    bytes,
                    owner: this._budgetOwnerKey,
                    label: `${this._id}.linearColor`,
                }],
                {
                    context: `allocate-linear-color:${this._id}`,
                    allocate: () => {
                        this._backend.createTexture(texId, {
                            width: this._width,
                            height: this._height,
                            format: 'rgba32f',
                            usage: ['render', 'sample', 'copySrc', 'copyDst'],
                        })
                        created = true
                    },
                    rollback: () => {
                        if (created) {
                            try {
                                this._backend.destroyTexture(texId)
                            } catch {
                                // Preserve original error.
                            }
                        }
                    },
                }
            )
            const texRecord = this._backend.textures.get(texId)
            this._budget.updateHandle(texId, texRecord?.handle ?? null)
            linearDesc = {
                name: 'linearColor',
                format: 'rgba32f',
                owned: true,
                role: 'straight-linear-color',
                textureId: texId,
                budgetId: texId,
                defaultValue: [0, 0, 0, 0],
            }
            createdNew = true
        }

        const srcTexId = this.getAttributeTextureId('legacyRgba')
        try {
            await runPointColorToLinearGpuPass(this._backend, srcTexId, linearDesc.textureId,
                this._attributes.get('legacyRgba').format)
        } catch (error) {
            if (createdNew) {
                try {
                    this._backend.destroyTexture(linearDesc.textureId)
                } catch {
                    // Preserve original error.
                }
                this._budget.release(linearDesc.budgetId)
            }
            throw error
        }
        if (createdNew) {
            this._attributes.set('linearColor', linearDesc)
            this._ownedAllocationIds.add(linearDesc.budgetId)
        }
        this._dropAttributes(validated.drops)
        this._revision += 1
        return {
            revision: this._revision,
            textureId: linearDesc.textureId,
            format: 'rgba32f',
            bytes: computeTextureBytes({ width: this._width, height: this._height, format: 'rgba32f' }),
        }
    }

    /**
     * Write straight-linear RGBA32F color values directly without legacy
     * un-premultiply and without modifying legacyRgba.
     */
    async writeLinearColor(data) {
        this._assertAlive()
        const expectedLength = this._width * this._height * 4
        if (!(data instanceof Float32Array) || data.length !== expectedLength) {
            throw new TypeError(`writeLinearColor expects Float32Array(${expectedLength})`)
        }
        let linearDesc = this._attributes.get('linearColor')
        let createdNew = false
        if (!linearDesc) {
            const texId = `point_resource_${this._id}_linearColor_g${this._generation}`
            const bytes = computeTextureBytes({ width: this._width, height: this._height, format: 'rgba32f' })
            let created = false
            this._budget.transaction(
                [{
                    id: texId,
                    category: 'object',
                    bytes,
                    owner: this._budgetOwnerKey,
                    label: `${this._id}.linearColor`,
                }],
                {
                    context: `allocate-linear-color:${this._id}`,
                    allocate: () => {
                        this._backend.createTexture(texId, {
                            width: this._width,
                            height: this._height,
                            format: 'rgba32f',
                            usage: ['render', 'sample', 'copySrc', 'copyDst'],
                        })
                        created = true
                    },
                    rollback: () => {
                        if (created) {
                            try {
                                this._backend.destroyTexture(texId)
                            } catch {
                                // Preserve original error.
                            }
                        }
                    },
                }
            )
            const texRecord = this._backend.textures.get(texId)
            this._budget.updateHandle(texId, texRecord?.handle ?? null)
            linearDesc = {
                name: 'linearColor',
                format: 'rgba32f',
                owned: true,
                role: 'straight-linear-color',
                textureId: texId,
                budgetId: texId,
                defaultValue: [0, 0, 0, 0],
            }
            createdNew = true
        }
        try {
            await writeRawRgbaTexture(this._backend, linearDesc.textureId, data)
        } catch (error) {
            if (createdNew) {
                try {
                    this._backend.destroyTexture(linearDesc.textureId)
                } catch {
                    // Preserve original error.
                }
                this._budget.release(linearDesc.budgetId)
            }
            throw error
        }
        if (createdNew) {
            this._attributes.set('linearColor', linearDesc)
            this._ownedAllocationIds.add(linearDesc.budgetId)
        }
        this._revision += 1
        return this._revision
    }

    /**
     * Validate and execute an operator declaration on this resource, creating
     * declared RGBA attributes under budget and dropping only explicitly
     * declared drops.
     */
    async applyOperator(operator, executeFn = null) {
        this._assertAlive()
        const validated = validatePointOperator(operator, this.attributes, { kind: this._kind })
        const newCreates = validated.creates.filter(item => !this._attributes.has(item.name))
        const planned = newCreates.map((item) => {
            const texId = `point_resource_${this._id}_${item.name}_g${this._generation}`
            const defaultValue = normalizeDefaultTuple(item.defaultValue, item.format, `operator "${validated.name}" creates.${item.name}`)
            return {
                item: { ...item, defaultValue },
                texId,
                record: {
                    id: texId,
                    category: 'object',
                    bytes: computeTextureBytes({ width: this._width, height: this._height, format: item.format }),
                    owner: this._budgetOwnerKey,
                    label: `${this._id}.${item.name}`,
                },
            }
        })

        const createdIds = []
        if (planned.length > 0) {
            this._budget.transaction(
                planned.map(entry => entry.record),
                {
                    context: `operator-creates:${validated.name}`,
                    allocate: () => {
                        for (const entry of planned) {
                            this._backend.createTexture(entry.texId, {
                                width: this._width,
                                height: this._height,
                                format: entry.item.format,
                                usage: ['render', 'sample', 'copySrc', 'copyDst'],
                            })
                            createdIds.push(entry.texId)
                            initializeAttributeDefaults(this._backend, entry.texId, entry.item, this._width * this._height)
                        }
                    },
                    rollback: () => {
                        for (const texId of createdIds) {
                            try {
                                this._backend.destroyTexture(texId)
                            } catch {
                                // Preserve original error.
                            }
                        }
                    },
                }
            )
            for (const entry of planned) {
                const texRecord = this._backend.textures.get(entry.texId)
                this._budget.updateHandle(entry.texId, texRecord?.handle ?? null)
                const role = BUILTIN_ATTRIBUTE_NAMES.has(entry.item.name) ? entry.item.name : 'custom'
                this._attributes.set(entry.item.name, {
                    name: entry.item.name,
                    format: entry.item.format,
                    owned: true,
                    role,
                    textureId: entry.texId,
                    budgetId: entry.texId,
                    defaultValue: entry.item.defaultValue,
                })
                this._ownedAllocationIds.add(entry.texId)
            }
        }

        let result
        if (typeof executeFn === 'function') {
            try {
                result = await executeFn(this, validated)
            } catch (error) {
                // Only retire allocations owned by this invocation. Requested
                // drops still belong to the last successful revision.
                this._dropAttributes(planned.map(({ item }) => item.name), { swallowDestroyErrors: true })
                throw error
            }
        }
        this._dropAttributes(validated.drops)
        this._revision += 1
        return { revision: this._revision, validated, result }
    }

    _dropAttributes(dropNames, { swallowDestroyErrors = false } = {}) {
        if (!Array.isArray(dropNames) || dropNames.length === 0) return
        let firstError = null
        for (const name of dropNames) {
            const desc = this._attributes.get(name)
            if (!desc) continue
            if (desc.owned && desc.textureId) {
                try {
                    this._backend.destroyTexture(desc.textureId)
                } catch (err) {
                    if (!swallowDestroyErrors && !firstError) firstError = err
                }
                if (desc.budgetId) {
                    this._budget.release(desc.budgetId)
                    this._ownedAllocationIds.delete(desc.budgetId)
                }
            }
            this._attributes.delete(name)
        }
        if (firstError) throw firstError
    }

    /**
     * Staged replacement of all owned GPU textures while counting simultaneous
     * old + new residency against GpuMemoryBudget. Refusal throws
     * GpuMemoryBudgetError before creating any new GPU handles, leaving prior
     * revision, live handles, bytes, and pixels completely unchanged.
     */
    async stageReplaceOwnedAttributes(options = {}) {
        this._assertAlive()
        const opts = options && typeof options === 'object' ? options : {}
        const nextWidth = ownProp(opts, 'width') === undefined ? this._width : ownProp(opts, 'width')
        const nextHeight = ownProp(opts, 'height') === undefined ? this._height : ownProp(opts, 'height')
        if (!Number.isSafeInteger(nextWidth) || nextWidth < 1 || !Number.isSafeInteger(nextHeight) || nextHeight < 1) {
            throw new RangeError(`Replacement dimensions must be positive integers, got ${nextWidth}x${nextHeight}`)
        }
        if (this._legacyBinding && (nextWidth !== this._width || nextHeight !== this._height)) {
            throw new RangeError('Legacy-attached PointResource replacement must match legacy emitter dimensions')
        }
        const storageSlots = nextWidth * nextHeight
        const nextCapacity = ownProp(opts, 'capacity') === undefined ? Math.min(this._capacity, storageSlots) : ownProp(opts, 'capacity')
        if (!Number.isSafeInteger(nextCapacity) || nextCapacity < 0 || nextCapacity > storageSlots) {
            throw new RangeError(`Replacement capacity must be in [0, ${storageSlots}], got ${nextCapacity}`)
        }

        const nextGen = this._generation + 1
        const ownedDescs = [...this._attributes.values()].filter(desc => desc.owned)
        const oldReleaseIds = ownedDescs.map(desc => desc.budgetId).filter(Boolean)
        const oldTexIds = ownedDescs.map(desc => desc.textureId).filter(Boolean)

        const stagedPlan = ownedDescs.map((desc) => {
            const newTexId = `point_resource_${this._id}_${desc.name}_g${nextGen}`
            const bytes = computeTextureBytes({ width: nextWidth, height: nextHeight, format: desc.format })
            return {
                desc,
                newTexId,
                record: {
                    id: newTexId,
                    category: 'object',
                    bytes,
                    owner: this._budgetOwnerKey,
                    label: `${this._id}.${desc.name}`,
                },
            }
        })

        // Preserve existing contents on same-dimension replacement using zero-staging
        // GPU-to-GPU copies (backend.copyTexture or WebGPU copyTextureToTexture) so
        // peak GPU residency equals exact simultaneous old + new texture bytes with
        // zero uncharged staging readback buffers. Only if a backend lacks GPU-to-GPU
        // copy does it fall back to budget-charged readback staging.
        const preserveSameDims = nextWidth === this._width && nextHeight === this._height && ownProp(opts, 'preserveContents') !== false
        const canDirectGpuCopy =
            typeof this._backend.copyTexture === 'function' ||
            (isWebGPUBackend(this._backend) && typeof this._backend.device?.createCommandEncoder === 'function')

        const createdTexIds = []
        await this._budget.transactionAsync(
            stagedPlan.map(item => item.record),
            {
                releaseIds: oldReleaseIds,
                context: `stage-replace-point-resource:${this._id}`,
                allocate: async () => {
                    for (const item of stagedPlan) {
                        this._backend.createTexture(item.newTexId, {
                            width: nextWidth,
                            height: nextHeight,
                            format: item.desc.format,
                            usage: ['render', 'sample', 'copySrc', 'copyDst'],
                        })
                        createdTexIds.push(item.newTexId)
                    }
                    if (preserveSameDims) {
                        if (typeof this._backend.copyTexture === 'function') {
                            if (this._backend._pendingFrameWork?.size > 0 && typeof this._backend.waitForPendingFrameWork === 'function') {
                                await this._backend.waitForPendingFrameWork()
                            }
                            for (const item of stagedPlan) {
                                this._backend.copyTexture(item.desc.textureId, item.newTexId)
                            }
                            if (this._backend.queue?.onSubmittedWorkDone) {
                                await this._backend.queue.onSubmittedWorkDone()
                            }
                        } else if (canDirectGpuCopy) {
                            if (this._backend._pendingFrameWork?.size > 0 && typeof this._backend.waitForPendingFrameWork === 'function') {
                                await this._backend.waitForPendingFrameWork()
                            }
                            const encoder = this._backend.device.createCommandEncoder()
                            if (typeof encoder.copyTextureToTexture === 'function') {
                                for (const item of stagedPlan) {
                                    const srcTex = this._backend.textures.get(item.desc.textureId)
                                    const dstTex = this._backend.textures.get(item.newTexId)
                                    encoder.copyTextureToTexture(
                                        { texture: srcTex.handle },
                                        { texture: dstTex.handle },
                                        { width: nextWidth, height: nextHeight, depthOrArrayLayers: 1 }
                                    )
                                }
                                this._backend.queue.submit([encoder.finish()])
                                if (this._backend.queue?.onSubmittedWorkDone) {
                                    await this._backend.queue.onSubmittedWorkDone()
                                }
                            } else {
                                for (const item of stagedPlan) {
                                    const { data } = await readRawRgbaTexture(this._backend, item.desc.textureId, {
                                        budget: this._budget,
                                        owner: this._budgetOwnerKey,
                                    })
                                    await writeRawRgbaTexture(this._backend, item.newTexId, data)
                                }
                            }
                        } else {
                            for (const item of stagedPlan) {
                                const { data } = await readRawRgbaTexture(this._backend, item.desc.textureId, {
                                    budget: this._budget,
                                    owner: this._budgetOwnerKey,
                                })
                                await writeRawRgbaTexture(this._backend, item.newTexId, data)
                            }
                        }
                    } else {
                        const needsDefaultUpload = stagedPlan.some(item => !item.desc.defaultValue.every(v => v === 0))
                        if (needsDefaultUpload) {
                            if (isWebGPUBackend(this._backend) && this._backend._pendingFrameWork?.size > 0 &&
                                typeof this._backend.waitForPendingFrameWork === 'function') {
                                await this._backend.waitForPendingFrameWork()
                            }
                            for (const item of stagedPlan) {
                                initializeAttributeDefaults(this._backend, item.newTexId, item.desc, storageSlots)
                            }
                            if (isWebGPUBackend(this._backend) && this._backend.queue?.onSubmittedWorkDone) {
                                await this._backend.queue.onSubmittedWorkDone()
                            }
                        }
                    }
                },
                commit: () => {
                    this._assertAlive()
                    for (const oldTexId of oldTexIds) {
                        try {
                            this._backend.destroyTexture(oldTexId)
                        } catch {
                            // Best-effort cleanup of retired textures.
                        }
                    }
                    this._ownedAllocationIds.clear()
                    for (const item of stagedPlan) {
                        const updated = {
                            ...item.desc,
                            textureId: item.newTexId,
                            budgetId: item.newTexId,
                        }
                        this._attributes.set(item.desc.name, updated)
                        this._ownedAllocationIds.add(item.newTexId)
                    }
                    this._generation = nextGen
                    this._width = nextWidth
                    this._height = nextHeight
                    if (!preserveSameDims && !this._legacyBinding) {
                        this._syncedAlive = new Uint8Array(nextCapacity)
                        this._syncedXyz = new Float32Array(nextCapacity * 4)
                        this._activeCount = 0
                        this._bounds = { min: [0, 0, 0], max: [0, 0, 0], valid: false }
                        this._capacity = nextCapacity
                    } else if (nextCapacity !== this._capacity) {
                        const nextAlive = new Uint8Array(nextCapacity)
                        const nextXyz = new Float32Array(nextCapacity * 4)
                        const copyLen = Math.min(this._capacity, nextCapacity)
                        nextAlive.set(this._syncedAlive.subarray(0, copyLen))
                        nextXyz.set(this._syncedXyz.subarray(0, copyLen * 4))
                        this._syncedAlive = nextAlive
                        this._syncedXyz = nextXyz
                        this._capacity = nextCapacity
                        const { activeCount, bounds } = computeConservativeBounds(nextXyz, nextCapacity)
                        this._activeCount = activeCount
                        this._bounds = bounds
                    }
                    this._revision += 1
                },
                rollback: () => {
                    for (const texId of createdTexIds) {
                        try {
                            this._backend.destroyTexture(texId)
                        } catch {
                            // Preserve original error.
                        }
                    }
                },
            }
        )

        this._assertAlive()
        for (const item of stagedPlan) {
            const texRecord = this._backend.textures.get(item.newTexId)
            this._budget.updateHandle(item.newTexId, texRecord?.handle ?? null)
        }

        return {
            revision: this._revision,
            generation: this._generation,
            ownedTextureIds: this.getOwnedTextureIds(),
        }
    }

    /**
     * Atomically replace this live PointResource from a Portable package
     * carrying a versioned `pointAttributeLayout` and `assets/*.bin` payloads.
     *
     * Validates layout version, duplicate names, built-in and live attribute
     * format compatibility, missing or mismatched payload sizes, unknown
     * top-level package fields, and live identity limbs BEFORE reserving GPU
     * memory or creating any handle. Staged GPU textures count simultaneous
     * old + new residency against GpuMemoryBudget; any refusal leaves the prior
     * revision, live GPU handle identities, live byte total, attributes, and
     * rendered pixels unchanged.
     */
    async replaceFromPortablePackage(packageInput, options = {}) {
        this._assertAlive()
        const opts = options && typeof options === 'object' ? options : {}
        const backendProfile = resolveBackendProfile(this._backend, ownProp(opts, 'backend'))
        const currentLayout = this.getAttributeLayout()

        const { layout, decodedBuffers, liveIdentities, metrics } = loadAndDecodePointLayoutPackage(packageInput, {
            backendProfile,
            expectedPointLayout: currentLayout,
            requireMatchingDimensions: Boolean(this._legacyBinding),
        })
        adaptImportedEmitterColors(this._legacyBinding, layout, decodedBuffers)

        const nextObjectId = layout.objectId !== undefined ? assertValidObjectId(layout.objectId) : this._objectId
        const nextTransform = layout.localTransform !== undefined
            ? normalizeMat4(layout.localTransform)
            : new Float32Array(this._localTransform)
        const nextSpace = layout.space !== undefined ? layout.space : this._space

        const borrowedNames = this._legacyBinding ? new Set(['xyz', 'vel', 'legacyRgba']) : new Set()
        const borrowedUploads = []
        if (this._legacyBinding) {
            const surfaceByName = {
                xyz: this._legacyBinding.xyzSurfaceName,
                vel: this._legacyBinding.velSurfaceName,
                legacyRgba: this._legacyBinding.rgbaSurfaceName,
            }
            for (const name of borrowedNames) {
                const surface = this._pipeline?.surfaces?.get(surfaceByName[name])
                if (!surface) {
                    throw new PointResourceError(
                        `Legacy surface for "${name}" is not allocated on pipeline`,
                        'POINT_EMITTER_UNALLOCATED'
                    )
                }
                const tex = validateRgbaUpload(this._backend, surface.read, decodedBuffers[name])
                borrowedUploads.push({ name, surfaceName: surfaceByName[name], textureId: surface.read, tex, data: decodedBuffers[name] })
            }
        }

        const nextGen = this._generation + 1
        const oldOwnedDescs = [...this._attributes.values()].filter(desc => desc.owned)
        const oldReleaseIds = oldOwnedDescs.map(desc => desc.budgetId).filter(Boolean)
        const oldTexIds = oldOwnedDescs.map(desc => desc.textureId).filter(Boolean)

        const stagedPlan = layout.attributes
            .filter(attr => !borrowedNames.has(attr.name))
            .map((attr) => {
                const newTexId = `point_resource_${this._id}_${attr.name}_g${nextGen}`
                const bytes = computeTextureBytes({ width: layout.width, height: layout.height, format: attr.format })
                return {
                    attr,
                    newTexId,
                    data: decodedBuffers[attr.name],
                    record: {
                        id: newTexId,
                        category: 'object',
                        bytes,
                        owner: this._budgetOwnerKey,
                        label: `${this._id}.${attr.name}`,
                    },
                }
            })

        const createdTexIds = []
        await this._budget.transactionAsync(
            stagedPlan.map(item => item.record),
            {
                releaseIds: oldReleaseIds,
                context: `replace-point-layout:${this._id}`,
                allocate: async () => {
                    if (isWebGPUBackend(this._backend) && this._backend._pendingFrameWork?.size > 0 &&
                        typeof this._backend.waitForPendingFrameWork === 'function') {
                        await this._backend.waitForPendingFrameWork()
                    }
                    for (const item of stagedPlan) {
                        this._backend.createTexture(item.newTexId, {
                            width: layout.width,
                            height: layout.height,
                            format: item.attr.format,
                            usage: ['render', 'sample', 'copySrc', 'copyDst'],
                        })
                        createdTexIds.push(item.newTexId)
                        const tex = validateRgbaUpload(this._backend, item.newTexId, item.data)
                        uploadRawRgbaTexture(this._backend, item.newTexId, tex, item.data)
                    }
                    if (isWebGPUBackend(this._backend)) {
                        await this._backend.queue.onSubmittedWorkDone()
                    }
                },
                commit: () => {
                    this._assertAlive()
                    for (const upload of borrowedUploads) {
                        uploadRawRgbaTexture(this._backend, upload.textureId, upload.tex, upload.data)
                    }
                    for (const oldTexId of oldTexIds) {
                        try {
                            this._backend.destroyTexture(oldTexId)
                        } catch {
                            // Best-effort cleanup of retired textures.
                        }
                    }

                    const stagedByName = new Map(stagedPlan.map(item => [item.attr.name, item]))
                    const borrowedByName = new Map(borrowedUploads.map(item => [item.name, item]))
                    this._attributes.clear()
                    this._ownedAllocationIds.clear()
                    for (const attr of layout.attributes) {
                        const borrowed = borrowedByName.get(attr.name)
                        if (borrowed) {
                            this._attributes.set(attr.name, {
                                name: attr.name,
                                format: attr.format,
                                owned: false,
                                role: attr.role,
                                surfaceName: borrowed.surfaceName,
                                defaultValue: [...attr.defaultValue],
                                ...(attr.asset !== undefined ? { asset: attr.asset } : {}),
                            })
                        } else {
                            const staged = stagedByName.get(attr.name)
                            this._attributes.set(attr.name, {
                                name: attr.name,
                                format: attr.format,
                                owned: true,
                                role: attr.role,
                                textureId: staged.newTexId,
                                budgetId: staged.newTexId,
                                defaultValue: [...attr.defaultValue],
                                ...(attr.asset !== undefined ? { asset: attr.asset } : {}),
                            })
                            this._ownedAllocationIds.add(staged.newTexId)
                        }
                    }

                    this._generation = nextGen
                    this._width = layout.width
                    this._height = layout.height
                    this._capacity = layout.capacity
                    this._space = nextSpace
                    this._localTransform = nextTransform
                    this._objectId = nextObjectId
                    this._recordSyncedStateFromXyz(decodedBuffers.xyz)
                    this._activeCount = metrics.activeCount
                    this._bounds = metrics.bounds
                    this._idAllocator.registerObjectId(this._objectId)
                    for (const identity of liveIdentities) {
                        this._idAllocator.registerObjectId(identity.objectId)
                        this._idAllocator.observeBirthId(identity.objectId, identity.birthId)
                    }
                    this._revision += 1
                },
                rollback: () => {
                    for (const texId of createdTexIds) {
                        try {
                            this._backend.destroyTexture(texId)
                        } catch {
                            // Preserve original error.
                        }
                    }
                },
            }
        )

        this._assertAlive()
        for (const item of stagedPlan) {
            const texRecord = this._backend.textures.get(item.newTexId)
            this._budget.updateHandle(item.newTexId, texRecord?.handle ?? null)
        }
        if (isWebGPUBackend(this._backend) && borrowedUploads.length > 0) {
            await this._backend.queue.onSubmittedWorkDone()
        }

        return {
            revision: this._revision,
            generation: this._generation,
            layout: this.getAttributeLayout(),
            ownedTextureIds: this.getOwnedTextureIds(),
            activeCount: this._activeCount,
            bounds: this.bounds,
        }
    }

    /**
     * Explicit conversion of an ordinary point resource into a Gaussian point
     * resource by allocating scale and rotation (and linearColor if absent)
     * under GpuMemoryBudget. Refusal leaves the ordinary resource untouched.
     */
    async convertToGaussians(options = {}) {
        this._assertAlive()
        if (this._kind === 'gaussians') {
            return this.getHeader()
        }
        const opts = options && typeof options === 'object' ? options : {}
        const requiredSpecs = [
            { name: 'scale', format: 'rgba32f', role: 'gaussian-scale', defaultValue: [1, 1, 1, 0], data: ownProp(opts, 'scaleData') },
            { name: 'rotation', format: 'rgba32f', role: 'gaussian-rotation', defaultValue: [0, 0, 0, 1], data: ownProp(opts, 'rotationData') },
            { name: 'linearColor', format: 'rgba32f', role: 'straight-linear-color', defaultValue: [0, 0, 0, 0], data: ownProp(opts, 'linearColorData') },
        ]
        const toAllocate = []
        const reused = []
        const replaced = []
        for (const spec of requiredSpecs) {
            const existing = this._attributes.get(spec.name)
            if (existing && existing.format === spec.format && spec.data == null) {
                reused.push({ spec, existing })
            } else {
                toAllocate.push(spec)
                if (existing) replaced.push(existing)
            }
        }

        if (toAllocate.length === 0) {
            for (const { spec, existing } of reused) {
                this._attributes.set(spec.name, { ...existing, role: spec.role })
            }
            this._kind = 'gaussians'
            this._revision += 1
            return this.getHeader()
        }

        const allocGen = replaced.length > 0 ? this._generation + 1 : this._generation
        const oldReleaseIds = replaced.filter(desc => desc.owned && desc.budgetId).map(desc => desc.budgetId)
        const oldTexIds = replaced.filter(desc => desc.owned && desc.textureId).map(desc => desc.textureId)

        const planned = toAllocate.map((spec) => {
            const texId = `point_resource_${this._id}_${spec.name}_g${allocGen}`
            const bytes = computeTextureBytes({ width: this._width, height: this._height, format: spec.format })
            return {
                spec,
                texId,
                record: {
                    id: texId,
                    category: 'object',
                    bytes,
                    owner: this._budgetOwnerKey,
                    label: `${this._id}.${spec.name}`,
                },
            }
        })

        const created = []
        await this._budget.transactionAsync(
            planned.map(item => item.record),
            {
                releaseIds: oldReleaseIds,
                context: `convert-to-gaussians:${this._id}`,
                allocate: async () => {
                    for (const item of planned) {
                        this._backend.createTexture(item.texId, {
                            width: this._width,
                            height: this._height,
                            format: item.spec.format,
                            usage: ['render', 'sample', 'copySrc', 'copyDst'],
                        })
                        created.push(item.texId)
                        if (item.spec.data) {
                            await writeRawRgbaTexture(this._backend, item.texId, item.spec.data)
                        } else {
                            initializeAttributeDefaults(this._backend, item.texId, item.spec, this._width * this._height)
                        }
                    }
                },
                commit: () => {
                    this._assertAlive()
                    for (const oldTexId of oldTexIds) {
                        try {
                            this._backend.destroyTexture(oldTexId)
                        } catch {
                            // Best-effort cleanup of retired textures.
                        }
                    }
                    for (const oldBudgetId of oldReleaseIds) {
                        this._ownedAllocationIds.delete(oldBudgetId)
                    }
                    for (const { spec, existing } of reused) {
                        this._attributes.set(spec.name, { ...existing, role: spec.role })
                    }
                    for (const item of planned) {
                        this._attributes.set(item.spec.name, {
                            name: item.spec.name,
                            format: item.spec.format,
                            owned: true,
                            role: item.spec.role,
                            textureId: item.texId,
                            budgetId: item.texId,
                            defaultValue: item.spec.defaultValue,
                        })
                        this._ownedAllocationIds.add(item.texId)
                    }
                    this._generation = allocGen
                    this._kind = 'gaussians'
                    this._revision += 1
                },
                rollback: () => {
                    for (const texId of created) {
                        try {
                            this._backend.destroyTexture(texId)
                        } catch {
                            // Preserve original error.
                        }
                    }
                },
            }
        )

        this._assertAlive()
        for (const item of planned) {
            const texRecord = this._backend.textures.get(item.texId)
            this._budget.updateHandle(item.texId, texRecord?.handle ?? null)
        }

        return this.getHeader()
    }

    /**
     * Destroy all GPU textures owned by this resource and release its budget
     * entries. Borrowed legacy emitter surfaces remain owned by Pipeline.
     * @param {{ backendLost?: boolean }} [options]
     */
    dispose(options = {}) {
        if (this._disposed) return
        this._disposed = true
        const backendLost = Boolean(options && typeof options === 'object' && Object.hasOwn(options, 'backendLost') && options.backendLost)
        for (const view of Array.from(this._views)) {
            try {
                view.dispose({ backendLost })
            } catch {
                // Best-effort cleanup during disposal.
            }
        }
        this._views.clear()

        if (!backendLost) {
            for (const desc of this._attributes.values()) {
                if (desc.owned && desc.textureId && this._backend && typeof this._backend.destroyTexture === 'function') {
                    try {
                        this._backend.destroyTexture(desc.textureId)
                    } catch {
                        // Best-effort cleanup during disposal.
                    }
                }
            }
        }
        this._budget.releaseOwner(this._budgetOwnerKey)
        this._ownedAllocationIds.clear()
        this._attributes.clear()

        if (this._pipeline && typeof this._pipeline._unregisterPointResource === 'function') {
            this._pipeline._unregisterPointResource(this._id)
        }
    }
}
