/**
 * The present conversion from extended sRGB to Display P3.
 *
 * Under 'display-p3', both present shaders run these steps on each pixel:
 * 1. clamp the premultiplied value to 0 to 1, as an 8-bit srgb canvas does;
 * 2. unpremultiply;
 * 3. decode the sRGB transfer function, extended to negative and over-range
 *    values;
 * 4. convert the sRGB primaries to the Display P3 primaries;
 * 5. encode with the sRGB curve, which Display P3 uses too, extended;
 * 6. premultiply;
 * 7. clamp the premultiplied value to 0 to 1.
 *
 * The canvases are premultiplied, and a non-linear curve on premultiplied
 * values would change translucent colors, so the curves run on
 * unpremultiplied values. The clamp of step 1 keeps every color a program
 * shows on an srgb canvas, including a translucent pixel whose color exceeds
 * its alpha, which an srgb canvas presents as it is written: an sRGB color,
 * converted, is a Display P3 color that shows the same. A pixel at alpha 0
 * cannot be unpremultiplied; its clamped color is converted as it is, and
 * keeps alpha 0, as an 8-bit srgb canvas keeps it.
 *
 * A program that declares `gamut p3` skips the clamp of step 1, so its colors
 * outside sRGB reach the display. The clamp of step 7 still keeps the result
 * inside Display P3.
 *
 * The constants are held once, here. The GLSL and WGSL functions are made from
 * them, and presentDisplayP3() is the same conversion in JavaScript, which the
 * tests and the corpus measurements use.
 */

/**
 * Linear sRGB to linear Display P3, row by row. Both spaces have the D65
 * white point, so white maps to white.
 */
export const SRGB_TO_DISPLAY_P3 = Object.freeze([
    Object.freeze([0.8224621, 0.1775380, 0.0]),
    Object.freeze([0.0331941, 0.9668058, 0.0]),
    Object.freeze([0.0170827, 0.0723974, 0.9105199]),
])

/** The sRGB transfer function's constants. */
const DECODE_EDGE = 0.04045
const ENCODE_EDGE = 0.0031308
const LINEAR_SLOPE = 12.92
const OFFSET = 0.055
const SCALE = 1.055
const GAMMA = 2.4

export { DECODE_EDGE, GAMMA, LINEAR_SLOPE, OFFSET, SCALE }

const MAX_PROTO_DEPTH = 64

function isObjectPrototype(proto) {
    if (proto === Object.prototype) return true
    if (proto === null || typeof proto !== 'object') return false
    let parent
    try {
        parent = Object.getPrototypeOf(proto)
    } catch {
        return false
    }
    if (parent !== null) return false
    const ctorDesc = Object.getOwnPropertyDescriptor(proto, 'constructor')
    if (!ctorDesc || !Object.hasOwn(ctorDesc, 'value') || typeof ctorDesc.value !== 'function') return false
    return Object.hasOwn(proto, 'hasOwnProperty') && Object.hasOwn(proto, 'isPrototypeOf')
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function readObjectProperty(target, key) {
    if (!isRecord(target)) return undefined
    let current = target
    let depth = 0
    const seen = new Set()
    while (current !== null && !isObjectPrototype(current) && depth < MAX_PROTO_DEPTH && !seen.has(current)) {
        seen.add(current)
        if (Object.hasOwn(current, key)) return Reflect.get(current, key, target)
        try {
            current = Object.getPrototypeOf(current)
        } catch {
            return undefined
        }
        depth += 1
    }
    return undefined
}

function appendOwnArrayItem(arr, value) {
    Object.defineProperty(arr, arr.length, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function formatValue(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

/**
 * Decode the sRGB transfer function, extended to negative and over-range
 * values by its odd mirror: decode(-v) is -decode(v).
 * @param {number} value
 * @returns {number}
 */
export function decodeSrgb(value) {
    if (typeof value !== 'number') {
        throw new TypeError('decodeSrgb requires a numeric value')
    }
    const magnitude = Math.abs(value)
    const linear = magnitude <= DECODE_EDGE ? magnitude / LINEAR_SLOPE : ((magnitude + OFFSET) / SCALE) ** GAMMA
    return Math.sign(value) * linear
}

/**
 * Encode with the sRGB transfer function, extended in the same way.
 * @param {number} value
 * @returns {number}
 */
export function encodeSrgb(value) {
    if (typeof value !== 'number') {
        throw new TypeError('encodeSrgb requires a numeric value')
    }
    const magnitude = Math.abs(value)
    const encoded = magnitude <= ENCODE_EDGE ? magnitude * LINEAR_SLOPE : SCALE * magnitude ** (1 / GAMMA) - OFFSET
    return Math.sign(value) * encoded
}

/**
 * The inverse of a 3x3 matrix given row by row.
 * @param {number[][]} m
 * @returns {number[][]}
 */
export function invert3(m) {
    if (!Array.isArray(m) || m.length !== 3) {
        throw new RangeError('invert3 requires a 3x3 matrix of finite numbers')
    }
    const entries = []
    for (let r = 0; r < 3; r++) {
        const row = Object.hasOwn(m, r) ? m[r] : undefined
        if (!Array.isArray(row) || row.length !== 3) {
            throw new RangeError('invert3 requires a 3x3 matrix of finite numbers')
        }
        for (let c = 0; c < 3; c++) {
            const value = Object.hasOwn(row, c) ? row[c] : undefined
            if (!Number.isFinite(value)) {
                throw new RangeError('invert3 requires finite numeric entries')
            }
            appendOwnArrayItem(entries, value)
        }
    }
    const a = entries[0]
    const b = entries[1]
    const c = entries[2]
    const d = entries[3]
    const e = entries[4]
    const f = entries[5]
    const g = entries[6]
    const h = entries[7]
    const i = entries[8]
    const minor = (x, y, z, w, canScale) => {
        const left = x * y
        const right = z * w
        if (canScale && Math.max(Math.abs(left), Math.abs(right)) < 2 ** -1022) {
            // Scale before the products underflow, using the smaller factor to avoid overflow.
            const scale = 2 ** 1023
            const product = (u, v) => Math.abs(u) < Math.abs(v) ? (u * scale) * v : u * (v * scale)
            return { value: product(x, y) - product(z, w), scale }
        }
        return { value: left - right, scale: 1 }
    }
    const term = (factor, x, y, z, w) => {
        const mRes = minor(x, y, z, w, Math.abs(factor) > 1)
        return (factor / mRes.scale) * mRes.value
    }
    const det = term(a, e, i, f, h) - term(b, d, i, f, g) + term(c, d, h, e, g)
    if (!Number.isFinite(det) || det === 0) {
        throw new RangeError('invert3 matrix is singular or non-finite')
    }
    const entry = (x, y, z, w) => {
        const mRes = minor(x, y, z, w, Math.abs(det) < 1)
        return mRes.value / (det * mRes.scale)
    }
    const inv = [
        [entry(e, i, f, h), entry(c, h, b, i), entry(b, f, c, e)],
        [entry(f, g, d, i), entry(a, i, c, g), entry(c, d, a, f)],
        [entry(d, h, e, g), entry(b, g, a, h), entry(a, e, b, d)]
    ]
    for (let r = 0; r < 3; r++) {
        for (let col = 0; col < 3; col++) {
            if (!Number.isFinite(inv[r][col])) {
                throw new RangeError('invert3 produced non-finite inverse entries')
            }
        }
    }
    return inv
}

/** Linear Display P3 to linear sRGB, row by row: the inverse of SRGB_TO_DISPLAY_P3. */
export const DISPLAY_P3_TO_SRGB = Object.freeze(invert3(SRGB_TO_DISPLAY_P3).map(row => Object.freeze(row)))

const dot3 = (row, v) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]
const clamp01 = v => Math.min(1, Math.max(0, v))
// Magnitude threshold below which ((m + OFFSET) / SCALE) ** GAMMA stays well
// within float64 range (overflow occurs near 2.7e128); above it we factor out
// max(|r|, |g|, |b|) so homogeneous power terms stay in [-1, 1] with zero NaN.
const OVERFLOW_SCALE_THRESHOLD = 1e100

const typedArrayProto = Object.getPrototypeOf(Uint8Array.prototype)
const typedArrayAt = typedArrayProto.at
const typedArraySet = typedArrayProto.set
const typedArraySubarray = typedArrayProto.subarray

function readColorVec(vec, minLen, fnName) {
    const tag = ArrayBuffer.isView(vec) ? Reflect.get(typedArrayProto, Symbol.toStringTag, vec) : undefined
    const numeric = tag !== undefined && tag !== 'BigInt64Array' && tag !== 'BigUint64Array'
    const length = Array.isArray(vec) ? vec.length : numeric ? Reflect.get(typedArrayProto, 'length', vec) : 0
    if (!(length >= minLen)) {
        throw new TypeError(`${fnName} requires a ${minLen}-element color array`)
    }
    const channels = []
    for (let i = 0; i < minLen; i++) {
        let value
        if (numeric) {
            try {
                value = typedArrayAt.call(vec, i)
            } catch {
                throw new TypeError(`${fnName} requires a ${minLen}-element color array`)
            }
        } else {
            value = Object.hasOwn(vec, i) ? vec[i] : undefined
        }
        if (typeof value !== 'number') {
            throw new TypeError(`${fnName} requires numeric color channels`)
        }
        if (!Number.isFinite(value)) throw new RangeError(`${fnName} requires finite color channels`)
        appendOwnArrayItem(channels, value)
    }
    return channels
}

function convertScaledRgb(matrix, rgb, alpha = 1, premultiply = false) {
    const s0 = rgb[0] / alpha
    const s1 = rgb[1] / alpha
    const s2 = rgb[2] / alpha
    const factor = premultiply ? alpha : 1
    if (Math.abs(s0) < OVERFLOW_SCALE_THRESHOLD &&
        Math.abs(s1) < OVERFLOW_SCALE_THRESHOLD &&
        Math.abs(s2) < OVERFLOW_SCALE_THRESHOLD) {
        const linear = [decodeSrgb(s0), decodeSrgb(s1), decodeSrgb(s2)]
        return [
            encodeSrgb(dot3(matrix[0], linear)) * factor,
            encodeSrgb(dot3(matrix[1], linear)) * factor,
            encodeSrgb(dot3(matrix[2], linear)) * factor,
        ]
    }

    // Normalize each row using only its contributing channels. A huge blue
    // component has zero weight in the red and green rows of both matrices.
    const out = []
    for (let r = 0; r < 3; r++) {
        const row = matrix[r]
        const c0 = row[0] === 0 ? 0 : rgb[0]
        const c1 = row[1] === 0 ? 0 : rgb[1]
        const c2 = row[2] === 0 ? 0 : rgb[2]
        const peak = Math.max(Math.abs(c0), Math.abs(c1), Math.abs(c2))
        let result
        if (peak / alpha < OVERFLOW_SCALE_THRESHOLD) {
            result = encodeSrgb(dot3(row, [decodeSrgb(c0 / alpha), decodeSrgb(c1 / alpha), decodeSrgb(c2 / alpha)])) * factor
        } else {
            // Factor out the peak before the power curve. Cancel alpha before
            // dividing so subnormal alpha never overflows premultiplied RGB.
            const scaled = [
                Math.sign(c0) * (((Math.abs(c0) + OFFSET * alpha) / peak) ** GAMMA),
                Math.sign(c1) * (((Math.abs(c1) + OFFSET * alpha) / peak) ** GAMMA),
                Math.sign(c2) * (((Math.abs(c2) + OFFSET * alpha) / peak) ** GAMMA),
            ]
            const w = dot3(row, scaled)
            if (w === 0) {
                result = 0
            } else {
                const magnitude = peak * Math.abs(w) ** (1 / GAMMA)
                result = Math.sign(w) * (premultiply ? magnitude - OFFSET * alpha : magnitude / alpha - OFFSET)
            }
        }
        appendOwnArrayItem(out, result)
    }
    return out
}

function convertPremultipliedToDisplayP3(rawRgb, alpha, premultiply) {
    const converted = convertScaledRgb(SRGB_TO_DISPLAY_P3, rawRgb, alpha, premultiply)
    return [clamp01(converted[0]), clamp01(converted[1]), clamp01(converted[2])]
}

/**
 * The present conversion of one premultiplied pixel, in JavaScript.
 * @param {number[]} rgba - Premultiplied, as a surface holds it
 * @param {object} [options]
 * @param {boolean} [options.clampToSrgb=true] - false for a program that declares `gamut p3`
 * @returns {number[]} Premultiplied Display P3
 */
export function presentDisplayP3(rgba, options = {}) {
    const vec = readColorVec(rgba, 4, 'presentDisplayP3')
    const r = vec[0]
    const g = vec[1]
    const b = vec[2]
    const a = vec[3]
    const opts = isRecord(options) ? options : {}
    const rawClamp = Object.hasOwn(opts, 'clampToSrgb') ? opts.clampToSrgb : undefined
    const clampToSrgb = rawClamp === undefined ? true : rawClamp
    const alpha = clamp01(a)
    const first = clampToSrgb ? clamp01 : c => c
    const rawRgb = [first(r), first(g), first(b)]
    if (alpha <= 0) {
        const shown = convertScaledRgb(SRGB_TO_DISPLAY_P3, rawRgb)
        return [clamp01(shown[0]), clamp01(shown[1]), clamp01(shown[2]), 0]
    }
    const conv = convertPremultipliedToDisplayP3(rawRgb, alpha, true)
    return [conv[0], conv[1], conv[2], alpha]
}

/**
 * A Display P3 color back to sRGB, without a clamp: a color outside the sRGB
 * gamut gives values outside 0 to 1.
 * @param {number[]} rgb - Display P3, unpremultiplied
 * @returns {number[]} sRGB
 */
export function displayP3ToSrgb(rgb) {
    return convertScaledRgb(DISPLAY_P3_TO_SRGB, readColorVec(rgb, 3, 'displayP3ToSrgb'))
}

const glslFloat = n => (Number.isInteger(n) ? n.toFixed(1) : String(n))
const wgslFloat = glslFloat

// GLSL and WGSL matrices take columns.
const columns = SRGB_TO_DISPLAY_P3[0].map((_, column) => SRGB_TO_DISPLAY_P3.map(row => row[column]))

// The matrix and the extended curves, in GLSL ES 3.00.
export const CURVES_GLSL = `
const mat3 NM_SRGB_TO_DISPLAY_P3 = mat3(
    ${columns.map(column => column.map(glslFloat).join(', ')).join(',\n    ')});
vec3 nmDecodeSrgb(vec3 v) {
    vec3 m = abs(v);
    vec3 lo = m / ${glslFloat(LINEAR_SLOPE)};
    vec3 hi = pow((m + ${glslFloat(OFFSET)}) / ${glslFloat(SCALE)}, vec3(${glslFloat(GAMMA)}));
    return sign(v) * mix(hi, lo, lessThanEqual(m, vec3(${glslFloat(DECODE_EDGE)})));
}
vec3 nmEncodeSrgb(vec3 v) {
    vec3 m = abs(v);
    vec3 lo = m * ${glslFloat(LINEAR_SLOPE)};
    vec3 hi = ${glslFloat(SCALE)} * pow(m, vec3(1.0 / ${glslFloat(GAMMA)})) - ${glslFloat(OFFSET)};
    return sign(v) * mix(hi, lo, lessThanEqual(m, vec3(${glslFloat(ENCODE_EDGE)})));
}
// For tiny coverage factor out the peak before the transfer curve, as in
// convertPremultipliedToDisplayP3. Zero coverage carries hidden RGB.
vec3 nmExtendedP3(vec3 c, float a, bool straight) {
    float scale = a > 0.0 ? a : 1.0;
    float peak = max(max(abs(c.r), abs(c.g)), abs(c.b));
    if (peak > 1.0e14 * scale) {
        vec3 linear = sign(c) * pow(abs(c) / peak, vec3(${glslFloat(GAMMA)}));
        vec3 w = NM_SRGB_TO_DISPLAY_P3 * linear;
        vec3 p = sign(w) * pow(abs(w), vec3(1.0 / ${glslFloat(GAMMA)})) * peak;
        return straight ? p / scale : p;
    }
    vec3 rgb = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(c / scale));
    return straight ? rgb : rgb * scale;
}
`

/**
 * The conversion in GLSL ES 3.00: nmPresentDisplayP3(vec4) -> vec4, and
 * nmPresentDisplayP3Unclamped(vec4) -> vec4 for a program that declares
 * `gamut p3`.
 */
export const DISPLAY_P3_GLSL = `${CURVES_GLSL}vec4 nmConvertDisplayP3(vec3 premultiplied, float alpha) {
    float a = clamp(alpha, 0.0, 1.0);
    vec3 rgb = nmExtendedP3(premultiplied, a, false);
    return vec4(clamp(rgb, 0.0, 1.0), a);
}
vec4 nmPresentDisplayP3(vec4 c) {
    return nmConvertDisplayP3(clamp(c.rgb, 0.0, 1.0), c.a);
}
vec4 nmPresentDisplayP3Unclamped(vec4 c) {
    return nmConvertDisplayP3(c.rgb, c.a);
}
`

// The matrix and the extended curves, in WGSL.
export const CURVES_WGSL = `
const NM_SRGB_TO_DISPLAY_P3 = mat3x3<f32>(
    ${columns.map(column => column.map(wgslFloat).join(', ')).join(',\n    ')});
fn nmDecodeSrgb(v: vec3<f32>) -> vec3<f32> {
    let m = abs(v);
    let lo = m / ${wgslFloat(LINEAR_SLOPE)};
    let hi = pow((m + vec3<f32>(${wgslFloat(OFFSET)})) / ${wgslFloat(SCALE)}, vec3<f32>(${wgslFloat(GAMMA)}));
    return sign(v) * select(hi, lo, m <= vec3<f32>(${wgslFloat(DECODE_EDGE)}));
}
fn nmEncodeSrgb(v: vec3<f32>) -> vec3<f32> {
    let m = abs(v);
    let lo = m * ${wgslFloat(LINEAR_SLOPE)};
    let hi = ${wgslFloat(SCALE)} * pow(m, vec3<f32>(1.0 / ${wgslFloat(GAMMA)})) - vec3<f32>(${wgslFloat(OFFSET)});
    return sign(v) * select(hi, lo, m <= vec3<f32>(${wgslFloat(ENCODE_EDGE)}));
}
fn nmExtendedP3(c: vec3f, a: f32, straight: bool) -> vec3f {
    let scale = select(1.0, a, a > 0.0);
    let peak = max(max(abs(c.r), abs(c.g)), abs(c.b));
    if (peak > 1.0e14 * scale) {
        let linear = sign(c) * pow(abs(c) / peak, vec3f(${wgslFloat(GAMMA)}));
        let w = NM_SRGB_TO_DISPLAY_P3 * linear;
        let p = sign(w) * pow(abs(w), vec3f(1.0 / ${wgslFloat(GAMMA)})) * peak;
        if (straight) { return p / scale; }
        return p;
    }
    let rgb = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(c / scale));
    return select(rgb * scale, rgb, straight);
}
`

/**
 * The conversion in WGSL: nmPresentDisplayP3(vec4f) -> vec4f, and
 * nmPresentDisplayP3Unclamped(vec4f) -> vec4f for a program that declares
 * `gamut p3`.
 */
export const DISPLAY_P3_WGSL = `${CURVES_WGSL}fn nmConvertDisplayP3(premultiplied: vec3<f32>, alpha: f32) -> vec4<f32> {
    let a = clamp(alpha, 0.0, 1.0);
    let rgb = nmExtendedP3(premultiplied, a, false);
    return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), a);
}
fn nmPresentDisplayP3(c: vec4<f32>) -> vec4<f32> {
    return nmConvertDisplayP3(clamp(c.rgb, vec3<f32>(0.0), vec3<f32>(1.0)), c.a);
}
fn nmPresentDisplayP3Unclamped(c: vec4<f32>) -> vec4<f32> {
    return nmConvertDisplayP3(c.rgb, c.a);
}
fn nmPresentDisplayP3Extended(c: vec4<f32>) -> vec4<f32> {
    let a = clamp(c.a, 0.0, 1.0);
    let rgb = nmExtendedP3(c.rgb, a, false);
    return vec4f(clamp(rgb, vec3f(-65504.0), vec3f(65504.0)), a);
}
`

/**
 * The frame export conversion of one premultiplied surface pixel, in
 * JavaScript: reads the stored surface pixel as premultiplied extended sRGB
 * (as canvas presentation does), clamps stored RGB to sRGB unless the program
 * declares `gamut p3`, recovers straight color when alpha > 0, converts to
 * Display P3, and applies the requested alpha mode. Premultiplied and opaque
 * multiply by alpha before the final [0, 1] clamp so they match canvas
 * presentation (and canvas composited over black for opaque).
 * @param {number[]} rgba - Premultiplied extended sRGB, as a surface holds it
 * @param {object} [options]
 * @param {boolean} [options.clampToSrgb=true] - false for a program that declares `gamut p3`
 * @param {'straight'|'opaque'|'premultiplied'} [options.alphaMode='straight']
 * @returns {number[]} Display P3 RGBA in the requested alpha mode, 0 to 1
 */
export function exportDisplayP3(rgba, options = {}) {
    const vec = readColorVec(rgba, 4, 'exportDisplayP3')
    const r = vec[0]
    const g = vec[1]
    const b = vec[2]
    const a = vec[3]
    const opts = isRecord(options) ? options : {}
    const rawClamp = Object.hasOwn(opts, 'clampToSrgb') ? opts.clampToSrgb : undefined
    const clampToSrgb = rawClamp === undefined ? true : rawClamp
    const rawAlphaMode = Object.hasOwn(opts, 'alphaMode') ? opts.alphaMode : undefined
    const alphaMode = rawAlphaMode === undefined ? 'straight' : rawAlphaMode
    if (alphaMode !== 'straight' && alphaMode !== 'opaque' && alphaMode !== 'premultiplied') {
        throw new TypeError("Display P3 frame export alphaMode must be 'opaque', 'straight', or 'premultiplied'")
    }
    const alpha = clamp01(a)
    const first = clampToSrgb ? clamp01 : c => c
    const rawRgb = [first(r), first(g), first(b)]
    if (alpha <= 0) {
        const shown = convertScaledRgb(SRGB_TO_DISPLAY_P3, rawRgb)
        return [clamp01(shown[0]), clamp01(shown[1]), clamp01(shown[2]), alphaMode === 'opaque' ? 1 : 0]
    }
    if (alphaMode === 'straight') {
        const straight = convertPremultipliedToDisplayP3(rawRgb, alpha, false)
        return [straight[0], straight[1], straight[2], alpha]
    }
    const premultiplied = convertPremultipliedToDisplayP3(rawRgb, alpha, true)
    return [premultiplied[0], premultiplied[1], premultiplied[2], alphaMode === 'opaque' ? 1 : alpha]
}

/**
 * The frame export conversion in GLSL ES 3.00:
 * - nmExportDisplayP3Straight(vec4, bool) -> vec4: recovers straight Display P3
 *   from a premultiplied surface pixel and clamps RGB to 0 to 1.
 * - nmExportDisplayP3Premultiplied(vec4, bool) -> vec4: matches canvas
 *   presentation, multiplying by alpha before clamping to 0 to 1.
 * The bool is false for a program that declares `gamut p3`, which skips the
 * sRGB clamp.
 */
export const EXPORT_DISPLAY_P3_GLSL = `${CURVES_GLSL}vec4 nmExportDisplayP3Straight(vec4 c, bool clampToSrgb) {
    float a = clamp(c.a, 0.0, 1.0);
    vec3 premultiplied = clampToSrgb ? clamp(c.rgb, 0.0, 1.0) : c.rgb;
    vec3 rgb = nmExtendedP3(premultiplied, a, true);
    return vec4(clamp(rgb, 0.0, 1.0), a);
}
vec4 nmExportDisplayP3Premultiplied(vec4 c, bool clampToSrgb) {
    float a = clamp(c.a, 0.0, 1.0);
    vec3 premultiplied = clampToSrgb ? clamp(c.rgb, 0.0, 1.0) : c.rgb;
    vec3 rgb = nmExtendedP3(premultiplied, a, false);
    return vec4(clamp(rgb, 0.0, 1.0), a);
}
`

/**
 * The frame export conversion in WGSL: nmExportDisplayP3Straight(vec4f, bool)
 * and nmExportDisplayP3Premultiplied(vec4f, bool), as in GLSL.
 */
export const EXPORT_DISPLAY_P3_WGSL = `${CURVES_WGSL}fn nmExportDisplayP3Straight(c: vec4<f32>, clampToSrgb: bool) -> vec4<f32> {
    let a = clamp(c.a, 0.0, 1.0);
    let premultiplied = select(c.rgb, clamp(c.rgb, vec3<f32>(0.0), vec3<f32>(1.0)), clampToSrgb);
    let rgb = nmExtendedP3(premultiplied, a, true);
    return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), a);
}
fn nmExportDisplayP3Premultiplied(c: vec4<f32>, clampToSrgb: bool) -> vec4<f32> {
    let a = clamp(c.a, 0.0, 1.0);
    let premultiplied = select(c.rgb, clamp(c.rgb, vec3<f32>(0.0), vec3<f32>(1.0)), clampToSrgb);
    let rgb = nmExtendedP3(premultiplied, a, false);
    return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), a);
}
`

// Display P3 to extended sRGB, for media that a program declaring `gamut p3`
// decodes in Display P3: decode the sRGB curve, the P3-to-sRGB matrix, and
// encode the sRGB curve without a clamp, so colors outside sRGB stay.
const inverseColumns = DISPLAY_P3_TO_SRGB[0].map((_, column) => DISPLAY_P3_TO_SRGB.map(row => row[column]))

/** The media conversion in GLSL ES 3.00: nmDisplayP3ToSrgb(vec3) -> vec3. */
export const MEDIA_DISPLAY_P3_GLSL = `
const mat3 NM_DISPLAY_P3_TO_SRGB = mat3(
    ${inverseColumns.map(column => column.map(glslFloat).join(', ')).join(',\n    ')});
vec3 nmDecodeSrgb(vec3 v) {
    vec3 m = abs(v);
    vec3 lo = m / ${glslFloat(LINEAR_SLOPE)};
    vec3 hi = pow((m + ${glslFloat(OFFSET)}) / ${glslFloat(SCALE)}, vec3(${glslFloat(GAMMA)}));
    return sign(v) * mix(hi, lo, lessThanEqual(m, vec3(${glslFloat(DECODE_EDGE)})));
}
vec3 nmEncodeSrgb(vec3 v) {
    vec3 m = abs(v);
    vec3 lo = m * ${glslFloat(LINEAR_SLOPE)};
    vec3 hi = ${glslFloat(SCALE)} * pow(m, vec3(1.0 / ${glslFloat(GAMMA)})) - ${glslFloat(OFFSET)};
    return sign(v) * mix(hi, lo, lessThanEqual(m, vec3(${glslFloat(ENCODE_EDGE)})));
}
vec3 nmDisplayP3ToSrgb(vec3 p3) {
    return nmEncodeSrgb(NM_DISPLAY_P3_TO_SRGB * nmDecodeSrgb(p3));
}
`

/** The media conversion in WGSL: nmDisplayP3ToSrgb(vec3f) -> vec3f. */
export const MEDIA_DISPLAY_P3_WGSL = `
const NM_DISPLAY_P3_TO_SRGB = mat3x3<f32>(
    ${inverseColumns.map(column => column.map(wgslFloat).join(', ')).join(',\n    ')});
fn nmDecodeSrgb(v: vec3<f32>) -> vec3<f32> {
    let m = abs(v);
    let lo = m / ${wgslFloat(LINEAR_SLOPE)};
    let hi = pow((m + vec3<f32>(${wgslFloat(OFFSET)})) / ${wgslFloat(SCALE)}, vec3<f32>(${wgslFloat(GAMMA)}));
    return sign(v) * select(hi, lo, m <= vec3<f32>(${wgslFloat(DECODE_EDGE)}));
}
fn nmEncodeSrgb(v: vec3<f32>) -> vec3<f32> {
    let m = abs(v);
    let lo = m * ${wgslFloat(LINEAR_SLOPE)};
    let hi = ${wgslFloat(SCALE)} * pow(m, vec3<f32>(1.0 / ${wgslFloat(GAMMA)})) - vec3<f32>(${wgslFloat(OFFSET)});
    return sign(v) * select(hi, lo, m <= vec3<f32>(${wgslFloat(ENCODE_EDGE)}));
}
fn nmDisplayP3ToSrgb(p3: vec3<f32>) -> vec3<f32> {
    return nmEncodeSrgb(NM_DISPLAY_P3_TO_SRGB * nmDecodeSrgb(p3));
}
`

/**
 * Whether a media source decodes in Display P3 in a program that declares
 * `gamut p3`. Camera VideoFrames keep the default upload (out of scope), and so
 * does a 2D canvas whose context is srgb: it holds only sRGB colors, and its
 * default upload keeps both backends reading the same bytes.
 * @param {object} source
 * @param {CanvasRenderingContext2D} [context2d] - The source canvas's 2D context, when the caller has it
 * @returns {boolean}
 */
export function decodesInDisplayP3(source, context2d) {
    if (typeof VideoFrame === 'function' && source instanceof VideoFrame) return false
    if (isRecord(context2d)) {
        try {
            if (readObjectProperty(context2d, 'canvas') === source) {
                const getContextAttributes = readObjectProperty(context2d, 'getContextAttributes')
                const attrs = typeof getContextAttributes === 'function'
                    ? Reflect.apply(getContextAttributes, context2d, [])
                    : null
                return readObjectProperty(attrs, 'colorSpace') === 'display-p3'
            }
        } catch {
            return false
        }
    }
    return true
}

export function isCanvasSource(source) {
    return (typeof HTMLCanvasElement === 'function' && source instanceof HTMLCanvasElement) ||
        (typeof OffscreenCanvas === 'function' && source instanceof OffscreenCanvas)
}

/** Decode a still image before a GPU upload can reinterpret or clip its colors. */
export function decodePhotoRgba8(source, width, height, colorSpace) {
    if (typeof HTMLImageElement !== 'function' || !(source instanceof HTMLImageElement)) return null
    if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) return null
    const owner = readObjectProperty(source, 'ownerDocument')
    const createElement = readObjectProperty(owner, 'createElement')
    if (typeof createElement !== 'function') return null
    const canvas = Reflect.apply(createElement, owner, ['canvas'])
    try {
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d', { colorSpace, willReadFrequently: true })
        if (!context || (colorSpace === 'display-p3' && context.getContextAttributes?.()?.colorSpace !== colorSpace)) return null
        context.drawImage(source, 0, 0, width, height)
        const image = context.getImageData(0, 0, width, height, { colorSpace })
        return image.colorSpace === colorSpace ? image.data : null
    } finally {
        canvas.width = 0
        canvas.height = 0
    }
}

/** Order straight RGBA8 rows for a typed upload without browser pixel transforms. */
export function rgba8UploadBytes(pixels, width, height, flipY) {
    if (!ArrayBuffer.isView(pixels)) {
        throw new TypeError('rgba8UploadBytes requires an ArrayBufferView')
    }
    if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
        throw new RangeError(
            `rgba8UploadBytes requires positive integer dimensions (got ${formatValue(width)}x${formatValue(height)})`
        )
    }
    const rowBytes = width * 4
    const requiredBytes = rowBytes * height
    const proto = Reflect.get(typedArrayProto, Symbol.toStringTag, pixels) === undefined
        ? DataView.prototype : typedArrayProto
    const byteLength = Reflect.get(proto, 'byteLength', pixels)
    if (!Number.isSafeInteger(requiredBytes) || byteLength < requiredBytes) {
        throw new RangeError(`rgba8UploadBytes requires at least ${requiredBytes} bytes (got ${byteLength})`)
    }
    const buffer = Reflect.get(proto, 'buffer', pixels)
    const byteOffset = Reflect.get(proto, 'byteOffset', pixels)
    const bytes = new Uint8Array(buffer, byteOffset, requiredBytes)
    if (!flipY) return bytes
    const flipped = new Uint8Array(requiredBytes)
    for (let row = 0; row < height; row++) {
        const from = (height - 1 - row) * rowBytes
        typedArraySet.call(flipped, typedArraySubarray.call(bytes, from, from + rowBytes), row * rowBytes)
    }
    return flipped
}
