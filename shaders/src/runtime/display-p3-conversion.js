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

function formatValue(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return Object.prototype.toString.call(value)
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
    for (let r = 0; r < 3; r++) {
        if (!Object.hasOwn(m, r) || !Array.isArray(m[r]) || m[r].length !== 3) {
            throw new RangeError('invert3 requires a 3x3 matrix of finite numbers')
        }
        for (let c = 0; c < 3; c++) {
            if (!Object.hasOwn(m[r], c) || typeof m[r][c] !== 'number' || !Number.isFinite(m[r][c])) {
                throw new RangeError('invert3 requires finite numeric entries')
            }
        }
    }
    const [[a, b, c], [d, e, f], [g, h, i]] = m
    const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    if (!Number.isFinite(det) || det === 0) {
        throw new RangeError('invert3 matrix is singular or non-finite')
    }
    const inv = [[e * i - f * h, c * h - b * i, b * f - c * e], [f * g - d * i, a * i - c * g, c * d - a * f], [d * h - e * g, b * g - a * h, a * e - b * d]]
        .map(row => row.map(value => value / det))
    if (!inv.every(row => row.every(Number.isFinite))) {
        throw new RangeError('invert3 produced non-finite inverse entries')
    }
    return inv
}

/** Linear Display P3 to linear sRGB, row by row: the inverse of SRGB_TO_DISPLAY_P3. */
export const DISPLAY_P3_TO_SRGB = Object.freeze(invert3(SRGB_TO_DISPLAY_P3).map(row => Object.freeze(row)))

const apply3 = (m, v) => m.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2])
const clamp01 = v => Math.min(1, Math.max(0, v))
// Magnitude threshold below which ((m + OFFSET) / SCALE) ** GAMMA stays well
// within float64 range (overflow occurs near 2.7e128); above it we factor out
// max(|r|, |g|, |b|) so homogeneous power terms stay in [-1, 1] with zero NaN.
const OVERFLOW_SCALE_THRESHOLD = 1e100

function assertColorVec(vec, minLen, fnName) {
    const isNumericList = Array.isArray(vec) || (
        ArrayBuffer.isView(vec) &&
        !(vec instanceof DataView) &&
        !(vec instanceof BigInt64Array) &&
        !(vec instanceof BigUint64Array)
    )
    if (!isNumericList || !(vec.length >= minLen)) {
        throw new TypeError(`${fnName} requires a ${minLen}-element color array`)
    }
    const isArr = Array.isArray(vec)
    for (let i = 0; i < minLen; i++) {
        if ((isArr && !Object.hasOwn(vec, i)) || typeof vec[i] !== 'number') {
            throw new TypeError(`${fnName} requires numeric color channels`)
        }
    }
}

function convertScaledRgb(matrix, rgb) {
    const maxMag = Math.max(Math.abs(rgb[0]), Math.abs(rgb[1]), Math.abs(rgb[2]))
    if (!Number.isFinite(maxMag) || maxMag < OVERFLOW_SCALE_THRESHOLD) {
        return apply3(matrix, rgb.map(decodeSrgb)).map(encodeSrgb)
    }
    const scaledLinear = rgb.map(c => {
        const m = Math.abs(c)
        if (m <= DECODE_EDGE) return 0
        return Math.sign(c) * (((m + OFFSET) / maxMag) ** GAMMA)
    })
    return apply3(matrix, scaledLinear).map(w => {
        if (w === 0) return 0
        return Math.sign(w) * (maxMag * (Math.abs(w) ** (1 / GAMMA)) - OFFSET)
    })
}

function convertPremultipliedToDisplayP3(rawRgb, alpha, premultiply) {
    const straight = [rawRgb[0] / alpha, rawRgb[1] / alpha, rawRgb[2] / alpha]
    const maxStraight = Math.max(Math.abs(straight[0]), Math.abs(straight[1]), Math.abs(straight[2]))
    if (Number.isFinite(maxStraight) && maxStraight < OVERFLOW_SCALE_THRESHOLD) {
        const p3 = apply3(SRGB_TO_DISPLAY_P3, straight.map(decodeSrgb)).map(encodeSrgb)
        return premultiply ? p3.map(c => clamp01(c * alpha)) : p3.map(clamp01)
    }
    // Unpremultiplied magnitude is huge or overflowed on tiny positive alpha.
    // Factor out max(|rawRgb|) / alpha so alpha cancels identically without
    // overflowing decodeSrgb or dividing finite RGB by subnormal alpha.
    const maxPremul = Math.max(Math.abs(rawRgb[0]), Math.abs(rawRgb[1]), Math.abs(rawRgb[2]))
    if (maxPremul === 0) return [0, 0, 0]
    if (!Number.isFinite(maxPremul)) {
        const p3 = apply3(SRGB_TO_DISPLAY_P3, straight.map(decodeSrgb)).map(encodeSrgb)
        return premultiply ? p3.map(c => clamp01(c * alpha)) : p3.map(clamp01)
    }
    const scaledLinear = rawRgb.map(c => (c === 0 ? 0 : Math.sign(c) * ((Math.abs(c) / maxPremul) ** GAMMA)))
    const w = apply3(SRGB_TO_DISPLAY_P3, scaledLinear)
    if (premultiply) {
        return w.map(v => {
            if (v === 0) return 0
            return clamp01(Math.sign(v) * maxPremul * (Math.abs(v) ** (1 / GAMMA)))
        })
    }
    return w.map(v => (v > 0 ? 1 : 0))
}

/**
 * The present conversion of one premultiplied pixel, in JavaScript.
 * @param {number[]} rgba - Premultiplied, as a surface holds it
 * @param {object} [options]
 * @param {boolean} [options.clampToSrgb=true] - false for a program that declares `gamut p3`
 * @returns {number[]} Premultiplied Display P3
 */
export function presentDisplayP3(rgba, options = {}) {
    assertColorVec(rgba, 4, 'presentDisplayP3')
    const [r, g, b, a] = rgba
    const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
    const rawClamp = Object.hasOwn(opts, 'clampToSrgb') ? opts.clampToSrgb : undefined
    const clampToSrgb = rawClamp === undefined ? true : rawClamp
    const alpha = clamp01(a)
    const first = clampToSrgb ? clamp01 : c => c
    const rawRgb = [first(r), first(g), first(b)]
    if (alpha <= 0) return [...convertScaledRgb(SRGB_TO_DISPLAY_P3, rawRgb).map(clamp01), 0]
    return [...convertPremultipliedToDisplayP3(rawRgb, alpha, true), alpha]
}

/**
 * A Display P3 color back to sRGB, without a clamp: a color outside the sRGB
 * gamut gives values outside 0 to 1.
 * @param {number[]} rgb - Display P3, unpremultiplied
 * @returns {number[]} sRGB
 */
export function displayP3ToSrgb(rgb) {
    assertColorVec(rgb, 3, 'displayP3ToSrgb')
    return convertScaledRgb(DISPLAY_P3_TO_SRGB, [rgb[0], rgb[1], rgb[2]])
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
    if (a <= 0.0) return vec4(clamp(nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied)), 0.0, 1.0), 0.0);
    vec3 rgb = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied / a));
    return vec4(clamp(rgb * a, 0.0, 1.0), a);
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
    if (a <= 0.0) {
        let shown = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied));
        return vec4<f32>(clamp(shown, vec3<f32>(0.0), vec3<f32>(1.0)), 0.0);
    }
    let rgb = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied / a));
    return vec4<f32>(clamp(rgb * a, vec3<f32>(0.0), vec3<f32>(1.0)), a);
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
    assertColorVec(rgba, 4, 'exportDisplayP3')
    const [r, g, b, a] = rgba
    const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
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
        const shown = convertScaledRgb(SRGB_TO_DISPLAY_P3, rawRgb).map(clamp01)
        return [...shown, alphaMode === 'opaque' ? 1 : 0]
    }
    if (alphaMode === 'straight') {
        return [...convertPremultipliedToDisplayP3(rawRgb, alpha, false), alpha]
    }
    const premultiplied = convertPremultipliedToDisplayP3(rawRgb, alpha, true)
    return [...premultiplied, alphaMode === 'opaque' ? 1 : alpha]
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
    if (a <= 0.0) {
        return vec4(clamp(nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied)), 0.0, 1.0), 0.0);
    }
    vec3 rgb = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied / a));
    return vec4(clamp(rgb, 0.0, 1.0), a);
}
vec4 nmExportDisplayP3Premultiplied(vec4 c, bool clampToSrgb) {
    float a = clamp(c.a, 0.0, 1.0);
    vec3 premultiplied = clampToSrgb ? clamp(c.rgb, 0.0, 1.0) : c.rgb;
    if (a <= 0.0) {
        return vec4(clamp(nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied)), 0.0, 1.0), 0.0);
    }
    vec3 rgb = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied / a));
    return vec4(clamp(rgb * a, 0.0, 1.0), a);
}
`

/**
 * The frame export conversion in WGSL: nmExportDisplayP3Straight(vec4f, bool)
 * and nmExportDisplayP3Premultiplied(vec4f, bool), as in GLSL.
 */
export const EXPORT_DISPLAY_P3_WGSL = `${CURVES_WGSL}fn nmExportDisplayP3Straight(c: vec4<f32>, clampToSrgb: bool) -> vec4<f32> {
    let a = clamp(c.a, 0.0, 1.0);
    let premultiplied = select(c.rgb, clamp(c.rgb, vec3<f32>(0.0), vec3<f32>(1.0)), clampToSrgb);
    if (a <= 0.0) {
        let shown = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied));
        return vec4<f32>(clamp(shown, vec3<f32>(0.0), vec3<f32>(1.0)), 0.0);
    }
    let rgb = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied / a));
    return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), a);
}
fn nmExportDisplayP3Premultiplied(c: vec4<f32>, clampToSrgb: bool) -> vec4<f32> {
    let a = clamp(c.a, 0.0, 1.0);
    let premultiplied = select(c.rgb, clamp(c.rgb, vec3<f32>(0.0), vec3<f32>(1.0)), clampToSrgb);
    if (a <= 0.0) {
        let shown = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied));
        return vec4<f32>(clamp(shown, vec3<f32>(0.0), vec3<f32>(1.0)), 0.0);
    }
    let rgb = nmEncodeSrgb(NM_SRGB_TO_DISPLAY_P3 * nmDecodeSrgb(premultiplied / a));
    return vec4<f32>(clamp(rgb * a, vec3<f32>(0.0), vec3<f32>(1.0)), a);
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
    if (context2d && context2d.canvas === source) {
        try {
            return context2d.getContextAttributes?.()?.colorSpace === 'display-p3'
        } catch {
            return false
        }
    }
    return true
}

/** Decode a still image before a GPU upload can reinterpret or clip its colors. */
export function decodePhotoRgba8(source, width, height, colorSpace) {
    if (typeof HTMLImageElement !== 'function' || !(source instanceof HTMLImageElement)) return null
    if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) return null
    if (typeof source.ownerDocument?.createElement !== 'function') return null
    const canvas = source.ownerDocument.createElement('canvas')
    canvas.width = width
    canvas.height = height
    try {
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
    if (!Number.isSafeInteger(requiredBytes) || pixels.byteLength < requiredBytes) {
        throw new RangeError(`rgba8UploadBytes requires at least ${requiredBytes} bytes (got ${pixels.byteLength})`)
    }
    const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, requiredBytes)
    if (!flipY) return bytes
    const flipped = new Uint8Array(requiredBytes)
    for (let row = 0; row < height; row++) {
        const from = (height - 1 - row) * rowBytes
        flipped.set(bytes.subarray(from, from + rowBytes), row * rowBytes)
    }
    return flipped
}
