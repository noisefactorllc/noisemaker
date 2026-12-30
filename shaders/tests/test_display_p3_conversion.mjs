// The present conversion to Display P3: the matrix and the curves against
// reference values, the round trip of pure sRGB colors, alpha, and the shader
// sources made from the same constants.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
    DISPLAY_P3_GLSL, DISPLAY_P3_TO_SRGB, DISPLAY_P3_WGSL, EXPORT_DISPLAY_P3_GLSL, EXPORT_DISPLAY_P3_WGSL, SRGB_TO_DISPLAY_P3,
    decodeSrgb, displayP3ToSrgb, encodeSrgb, exportDisplayP3, invert3, presentDisplayP3, rgba8UploadBytes,
} from '../src/runtime/display-p3-conversion.js'

const close = (actual, expected, tolerance, message) => {
    assert.equal(actual.length, expected.length, message)
    actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= tolerance, `${message}: [${index}] ${value} is not within ${tolerance} of ${expected[index]}`))
}

test('the matrix maps white to white, and its inverse undoes it', () => {
    for (const row of SRGB_TO_DISPLAY_P3) assert.ok(Math.abs(row[0] + row[1] + row[2] - 1) < 1e-6)
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
            const product = [0, 1, 2].reduce((sum, k) => sum + SRGB_TO_DISPLAY_P3[i][k] * DISPLAY_P3_TO_SRGB[k][j], 0)
            assert.ok(Math.abs(product - (i === j ? 1 : 0)) < 1e-9)
        }
    }
})

test('the curves match the sRGB reference values, mirrored for negative values', () => {
    close([0, 0.04045, 0.5, 1].map(decodeSrgb), [0, 0.04045 / 12.92, 0.2140411, 1], 1e-6, 'decode')
    close([0, 0.0031308, 0.2140411, 1].map(encodeSrgb), [0, 0.0031308 * 12.92, 0.5, 1], 1e-6, 'encode')
    assert.equal(decodeSrgb(-0.5), -decodeSrgb(0.5))
    assert.equal(encodeSrgb(-0.25), -encodeSrgb(0.25))
    assert.ok(decodeSrgb(1.5) > 2, 'over-range values follow the curve, without a clamp')
    for (let v = -1.5; v <= 1.5; v += 0.01) assert.ok(Math.abs(encodeSrgb(decodeSrgb(v)) - v) < 1e-9)
})

test('sRGB primaries convert to their Display P3 reference values', () => {
    // sRGB red, green and blue, in Display P3 with the sRGB curve.
    close(presentDisplayP3([1, 0, 0, 1]).slice(0, 3), [0.9175, 0.2003, 0.1386], 5e-4, 'red')
    close(presentDisplayP3([0, 1, 0, 1]).slice(0, 3), [0.4587, 0.9853, 0.2983], 5e-4, 'green')
    close(presentDisplayP3([0, 0, 1, 1]).slice(0, 3), [0, 0, 0.9596], 5e-4, 'blue')
    close(presentDisplayP3([1, 1, 1, 1]), [1, 1, 1, 1], 1e-6, 'white')
    close(presentDisplayP3([0, 0, 0, 1]), [0, 0, 0, 1], 0, 'black')
})

test('a pure sRGB color comes back from Display P3 unchanged', () => {
    for (let r = 0; r <= 1; r += 0.125) {
        for (let g = 0; g <= 1; g += 0.125) {
            for (let b = 0; b <= 1; b += 0.125) {
                const p3 = presentDisplayP3([r, g, b, 1])
                close(displayP3ToSrgb(p3.slice(0, 3)), [r, g, b], 1e-5, `(${r}, ${g}, ${b})`)
            }
        }
    }
})

test('alpha: 0 keeps its converted color at alpha 0, 1 converts the color, and a translucent pixel converts its unpremultiplied color', () => {
    const glow = presentDisplayP3([0.3, 0.2, 0.1, 0])
    assert.equal(glow[3], 0)
    close(displayP3ToSrgb(glow.slice(0, 3)), [0.3, 0.2, 0.1], 1e-6, 'an alpha 0 color, as an srgb canvas keeps it')
    assert.deepEqual(presentDisplayP3([0, 0, 0, 0]), [0, 0, 0, 0])
    const opaque = presentDisplayP3([0.5, 0.25, 1, 1])
    const half = presentDisplayP3([0.25, 0.125, 0.5, 0.5])
    close(half, [opaque[0] * 0.5, opaque[1] * 0.5, opaque[2] * 0.5, 0.5], 1e-12, 'premultiplied by its alpha')
    close(presentDisplayP3([0.5, 0.5, 0.5, 1.5]), presentDisplayP3([0.5, 0.5, 0.5, 1]), 0, 'alpha clamps to 1')
})

test('the default clamp keeps an over-range value at the edge of sRGB', () => {
    close(presentDisplayP3([1.5, -0.5, 0.25, 1]), presentDisplayP3([1, 0, 0.25, 1]), 0, 'clamped before the conversion')
})

test('a translucent pixel whose color exceeds its alpha keeps it, as an 8-bit srgb canvas shows it', () => {
    // Premultiplied red 0.75 at alpha 0.5: an srgb canvas presents it as written.
    const p3 = presentDisplayP3([0.75, 0, 0, 0.5])
    assert.equal(p3[3], 0.5)
    const back = displayP3ToSrgb(p3.slice(0, 3).map(c => c / p3[3])).map(c => c * p3[3])
    close(back, [0.75, 0, 0], 1e-5, 'converted back, premultiplied')
    for (const c of p3.slice(0, 3)) assert.ok(c >= 0 && c <= 1, 'the premultiplied result is clamped to 0 to 1')
})

test('the GLSL and WGSL sources carry the same matrix, column by column', () => {
    const columns = [0, 1, 2].map(column => SRGB_TO_DISPLAY_P3.map(row => row[column]))
    for (const source of [DISPLAY_P3_GLSL, DISPLAY_P3_WGSL]) {
        const body = source.slice(source.indexOf('NM_SRGB_TO_DISPLAY_P3'), source.indexOf(');'))
        const numbers = body.match(/-?\d+\.\d+/g).map(Number)
        assert.deepEqual(numbers, columns.flat())
        assert.match(source, /nmPresentDisplayP3/)
    }
})

test('a program that declares gamut p3 keeps a color outside sRGB: Display P3 red reaches the display as P3 red', () => {
    // Display P3 red, in extended sRGB: one channel over 1, two below 0.
    const p3Red = displayP3ToSrgb([1, 0, 0])
    assert.ok(p3Red[0] > 1 && p3Red[1] < 0 && p3Red[2] < 0)
    close(presentDisplayP3([...p3Red, 1], { clampToSrgb: false }), [1, 0, 0, 1], 1e-6, 'unclamped')
    close(presentDisplayP3([...p3Red, 1]), presentDisplayP3([1, 0, 0, 1]), 0, 'clamped to sRGB red by default')
    close(presentDisplayP3([1.5, 1.5, 1.5, 1], { clampToSrgb: false }), [1, 1, 1, 1], 0, 'still clamped to the P3 gamut')
    close(presentDisplayP3([0.3, 0.2, 0.1, 1], { clampToSrgb: false }), presentDisplayP3([0.3, 0.2, 0.1, 1]), 0, 'an sRGB color is the same either way')
})

test('the media conversion carries the inverse matrix in GLSL and WGSL, column by column, and the JavaScript conversion keeps colors outside sRGB', async () => {
    const { MEDIA_DISPLAY_P3_GLSL, MEDIA_DISPLAY_P3_WGSL } = await import('../src/runtime/display-p3-conversion.js')
    const columns = [0, 1, 2].map(column => DISPLAY_P3_TO_SRGB.map(row => row[column]))
    for (const source of [MEDIA_DISPLAY_P3_GLSL, MEDIA_DISPLAY_P3_WGSL]) {
        const body = source.slice(source.indexOf('NM_DISPLAY_P3_TO_SRGB'), source.indexOf(');'))
        assert.deepEqual(body.match(/-?\d+\.\d+(?:e-?\d+)?/g).map(Number), columns.flat())
        assert.match(source, /nmDisplayP3ToSrgb/)
    }
    // P3 red, decoded in Display P3 and converted, is outside sRGB.
    const red = displayP3ToSrgb([1, 0, 0])
    assert.ok(red[0] > 1 && red[1] < 0 && red[2] < 0)
})

test('the frame export conversion reads stored surface values as premultiplied and aligns with present across all alpha modes', () => {
    // Opaque colors match presentDisplayP3 across every alpha mode.
    const p3Red = displayP3ToSrgb([1, 0, 0])
    const orange = displayP3ToSrgb([0.8, 0.4, 0.2])
    for (const alphaMode of ['straight', 'opaque', 'premultiplied']) {
        close(exportDisplayP3([1, 0, 0, 1], { alphaMode }), [0.9175, 0.2003, 0.1386, 1], 1e-4, `sRGB red (${alphaMode})`)
        close(exportDisplayP3([...p3Red, 1], { alphaMode }), [0.9175, 0.2003, 0.1386, 1], 1e-4, `P3 red clamped (${alphaMode})`)
        close(exportDisplayP3([...p3Red, 1], { clampToSrgb: false, alphaMode }), [1, 0, 0, 1], 1e-4, `P3 red declared (${alphaMode})`)
        close(exportDisplayP3([...orange, 1], { alphaMode }), [0.8, 0.4, 0.2, 1], 1e-6, `orange (${alphaMode})`)
        close(exportDisplayP3([...orange, 1], { clampToSrgb: false, alphaMode }), [0.8, 0.4, 0.2, 1], 1e-6, `orange declared (${alphaMode})`)
        for (const c of exportDisplayP3([2, -1, 0.5, 1], { clampToSrgb: false, alphaMode }).slice(0, 3)) {
            assert.ok(c >= 0 && c <= 1)
        }
    }

    // Translucent stored surface value (0.4, 0.2, 0.1, 0.5) represents straight sRGB (0.8, 0.4, 0.2) at alpha 0.5.
    const translucent = [0.4, 0.2, 0.1, 0.5]
    const presented = presentDisplayP3(translucent)
    close(exportDisplayP3(translucent, { alphaMode: 'premultiplied' }), presented, 0, 'premultiplied matches present')
    close(exportDisplayP3(translucent, { alphaMode: 'opaque' }), [...presented.slice(0, 3), 1], 0, 'opaque matches canvas over black')
    close(
        exportDisplayP3(translucent, { alphaMode: 'straight' }),
        [...presented.slice(0, 3).map(c => c / presented[3]), presented[3]],
        1e-12,
        'straight recovers unpremultiplied canvas color'
    )

    // Translucent declared P3 red: premultiplied surface holds P3_RED * 0.5.
    const p3RedHalf = [...p3Red.map(c => c * 0.5), 0.5]
    const p3RedPresented = presentDisplayP3(p3RedHalf, { clampToSrgb: false })
    close(exportDisplayP3(p3RedHalf, { clampToSrgb: false, alphaMode: 'straight' }), [1, 0, 0, 0.5], 1e-4, 'P3 red half straight')
    close(exportDisplayP3(p3RedHalf, { clampToSrgb: false, alphaMode: 'premultiplied' }), p3RedPresented, 0, 'P3 red half premultiplied')
    close(exportDisplayP3(p3RedHalf, { clampToSrgb: false, alphaMode: 'opaque' }), [...p3RedPresented.slice(0, 3), 1], 0, 'P3 red half opaque')

    // Extended translucent color: premultiplied and opaque multiply by alpha before the final [0, 1] clamp,
    // matching presentDisplayP3 rather than clamping straight RGB to [0, 1] first.
    const extendedHalf = [...displayP3ToSrgb([1.4, 0.1, 0.2]).map(c => c * 0.5), 0.5]
    const extendedPresented = presentDisplayP3(extendedHalf, { clampToSrgb: false })
    close(extendedPresented, [0.7, 0.05, 0.1, 0.5], 1e-6, 'extended present reference')
    close(exportDisplayP3(extendedHalf, { clampToSrgb: false, alphaMode: 'premultiplied' }), extendedPresented, 0, 'extended premultiplied matches present')
    close(exportDisplayP3(extendedHalf, { clampToSrgb: false, alphaMode: 'opaque' }), [...extendedPresented.slice(0, 3), 1], 0, 'extended opaque matches canvas over black')
    close(exportDisplayP3(extendedHalf, { clampToSrgb: false, alphaMode: 'straight' }), [1, 0.1, 0.2, 0.5], 1e-6, 'extended straight clamps to [0, 1]')

    // Super-luminous clamped surface pixel (premultiplied RGB > alpha): premultiplied and opaque match presentDisplayP3.
    const superLuminous = [0.75, 0, 0, 0.5]
    const superPresented = presentDisplayP3(superLuminous)
    close(exportDisplayP3(superLuminous, { alphaMode: 'premultiplied' }), superPresented, 0, 'super-luminous premultiplied')
    close(exportDisplayP3(superLuminous, { alphaMode: 'opaque' }), [...superPresented.slice(0, 3), 1], 0, 'super-luminous opaque')

    // Zero and negative alpha preserve converted hidden RGB without division, and opaque forces alpha to 1.
    const zeroAlpha = [0.25, 0.125, 0.0625, 0]
    const zeroPresented = presentDisplayP3(zeroAlpha)
    close(exportDisplayP3(zeroAlpha, { alphaMode: 'straight' }), zeroPresented, 0, 'alpha 0 straight')
    close(exportDisplayP3(zeroAlpha, { alphaMode: 'premultiplied' }), zeroPresented, 0, 'alpha 0 premultiplied')
    close(exportDisplayP3(zeroAlpha, { alphaMode: 'opaque' }), [...zeroPresented.slice(0, 3), 1], 0, 'alpha 0 opaque')
    for (const alphaMode of ['straight', 'premultiplied', 'opaque']) {
        close(exportDisplayP3([0.25, 0.125, 0.0625, -0.25], { alphaMode }), exportDisplayP3(zeroAlpha, { alphaMode }), 0, `negative alpha (${alphaMode})`)
    }
    close(exportDisplayP3([0.5, 0.25, 0.125, 1.5], { alphaMode: 'premultiplied' }), presentDisplayP3([0.5, 0.25, 0.125, 1]), 0, 'alpha clamps to 1')

    assert.throws(() => exportDisplayP3([0.5, 0.5, 0.5, 1], { alphaMode: 'invalid' }), TypeError)
})

test('both shader languages factor out the peak before decoding very small alpha', () => {
    for (const [present, exports] of [[DISPLAY_P3_GLSL, EXPORT_DISPLAY_P3_GLSL], [DISPLAY_P3_WGSL, EXPORT_DISPLAY_P3_WGSL]]) {
        const body = (source, name) => source.split(name + '(')[1].split('\n}')[0]
        assert.match(body(present, 'nmConvertDisplayP3'), /nmExtendedP3\(premultiplied, a, false\)/)
        assert.match(body(exports, 'nmExportDisplayP3Straight'), /nmExtendedP3\(premultiplied, a, true\)/)
        assert.match(body(exports, 'nmExportDisplayP3Premultiplied'), /nmExtendedP3\(premultiplied, a, false\)/)
        for (const source of [present, exports]) {
            assert.doesNotMatch(source, /nmDecodeSrgb\(premultiplied \/ a\)/)
        }
    }
})

test('the frame export shaders share the present curves and carry straight and premultiplied Display P3 helpers', () => {
    const shared = source => source.slice(0, source.indexOf('vec4 nmConvertDisplayP3') === -1 ? source.indexOf('fn nmConvertDisplayP3') : source.indexOf('vec4 nmConvertDisplayP3'))
    assert.ok(EXPORT_DISPLAY_P3_GLSL.startsWith(shared(DISPLAY_P3_GLSL)))
    assert.ok(EXPORT_DISPLAY_P3_WGSL.startsWith(shared(DISPLAY_P3_WGSL)))
    assert.match(EXPORT_DISPLAY_P3_GLSL, /vec4 nmExportDisplayP3Straight\(vec4 c, bool clampToSrgb\)/)
    assert.match(EXPORT_DISPLAY_P3_GLSL, /vec4 nmExportDisplayP3Premultiplied\(vec4 c, bool clampToSrgb\)/)
    assert.match(EXPORT_DISPLAY_P3_WGSL, /fn nmExportDisplayP3Straight\(c: vec4<f32>, clampToSrgb: bool\) -> vec4<f32>/)
    assert.match(EXPORT_DISPLAY_P3_WGSL, /fn nmExportDisplayP3Premultiplied\(c: vec4<f32>, clampToSrgb: bool\) -> vec4<f32>/)
    assert.doesNotMatch(EXPORT_DISPLAY_P3_GLSL, /nmConvertDisplayP3/)
})

test('invert3 preserves representable entries when a cofactor underflows', () => {
    const s = 2 ** -600
    const diagonal = invert3([[s, 0, 0], [0, s, 0], [0, 0, 1 / s]])
    assert.equal(diagonal[2][2], s)
    const swapped = invert3([[0, s, 0], [s, 0, 0], [0, 0, 1 / s]])
    assert.equal(swapped[2][2], s)
})

test('invert3 preserves the determinant when a leading cofactor underflows', () => {
    const s = 2 ** -600
    const diagonal = invert3([[1 / s, 0, 0], [0, s, 0], [0, 0, s]])
    assert.equal(diagonal[0][0], s)
    assert.equal(diagonal[1][1], 1 / s)
    assert.equal(diagonal[2][2], 1 / s)
    const swapped = invert3([[0, 1 / s, 0], [s, 0, 0], [0, 0, s]])
    assert.equal(swapped[1][0], s)
    const rotated = invert3([[0, 0, 1 / s], [s, 0, 0], [0, s, 0]])
    assert.equal(rotated[2][0], s)
})

test('invert3 rejects singular, non-finite, and malformed 3x3 matrices', () => {
    for (const bad of [
        [[1, 0, 0], [0, 0, 0], [0, 0, 1]],
        [[1, 2, 3], [2, 4, 6], [0, 0, 1]],
        [[Number.POSITIVE_INFINITY, 0, 0], [0, 1, 0], [0, 0, 1]],
        [[Number.NaN, 0, 0], [0, 1, 0], [0, 0, 1]],
        [[1e-300, 0, 0], [0, 1e-300, 0], [0, 0, 1e-300]],
        [[1, 0], [0, 1]],
        null,
    ]) {
        assert.throws(() => invert3(bad), RangeError, `expected RangeError for ${JSON.stringify(bad)}`)
    }
})

test('presentDisplayP3 and exportDisplayP3 treat null options as defaults', () => {
    assert.deepEqual(presentDisplayP3([0.5, 0.5, 0.5, 1], null), presentDisplayP3([0.5, 0.5, 0.5, 1]))
    assert.deepEqual(exportDisplayP3([0.5, 0.5, 0.5, 1], null), exportDisplayP3([0.5, 0.5, 0.5, 1]))
})

test('rgba8UploadBytes validates pixels, dimensions, and byte length across both flipY modes', () => {
    for (const flipY of [false, true]) {
        assert.throws(() => rgba8UploadBytes(null, 2, 2, flipY), TypeError)
        assert.throws(() => rgba8UploadBytes([1, 2, 3, 4], 1, 1, flipY), TypeError)
        assert.throws(() => rgba8UploadBytes(new Uint8Array(16), 0, 2, flipY), RangeError)
        assert.throws(() => rgba8UploadBytes(new Uint8Array(16), 2, -1, flipY), RangeError)
        assert.throws(() => rgba8UploadBytes(new Uint8Array(16), 1.5, 2, flipY), RangeError)
        assert.throws(() => rgba8UploadBytes(new Uint8Array(16), Number.NaN, 2, flipY), RangeError)
        assert.throws(() => rgba8UploadBytes(new Uint8Array(8), 2, 2, flipY), RangeError)
    }

    // Valid flipY=true copies only width * height * 4 bytes (no trailing zero-filled slack)
    const src = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
    assert.deepEqual(Array.from(rgba8UploadBytes(src, 2, 1, true)), [1, 2, 3, 4, 5, 6, 7, 8])
    assert.deepEqual(Array.from(rgba8UploadBytes(src, 2, 1, false)), [1, 2, 3, 4, 5, 6, 7, 8])
    assert.deepEqual(
        Array.from(rgba8UploadBytes(src, 2, 2, true)),
        [9, 10, 11, 12, 13, 14, 15, 16, 1, 2, 3, 4, 5, 6, 7, 8]
    )
})

test('presentDisplayP3, exportDisplayP3, and displayP3ToSrgb avoid NaN on tiny alpha or huge finite colors and reject null inputs (GAP-311)', () => {
    const isExplicitTypeError = (fnName) => (err) =>
        err instanceof TypeError && err.message.includes(fnName) && !err.message.includes('not iterable') && !err.message.includes('Cannot read properties')

    for (const bad of [null, undefined, 42, {}, [1, 2], new DataView(new ArrayBuffer(16))]) {
        assert.throws(() => presentDisplayP3(bad), isExplicitTypeError('presentDisplayP3'))
        assert.throws(() => exportDisplayP3(bad), isExplicitTypeError('exportDisplayP3'))
        if (!Array.isArray(bad) || bad.length < 3) {
            assert.throws(() => displayP3ToSrgb(bad), isExplicitTypeError('displayP3ToSrgb'))
        }
    }

    for (const alpha of [1e-200, 1e-320]) {
        const p = presentDisplayP3([1, 1, 1, alpha])
        assert.equal(p.length, 4)
        assert.equal(p[3], alpha)
        for (let i = 0; i < 3; i++) {
            assert.ok(Number.isFinite(p[i]) && p[i] >= 0.999 && p[i] <= 1, `present[${i}] for alpha=${alpha}: ${p[i]}`)
        }
        for (const alphaMode of ['straight', 'premultiplied', 'opaque']) {
            const e = exportDisplayP3([1, 1, 1, alpha], { alphaMode })
            assert.equal(e.length, 4)
            assert.equal(e[3], alphaMode === 'opaque' ? 1 : alpha)
            for (let i = 0; i < 3; i++) {
                assert.ok(Number.isFinite(e[i]) && e[i] >= 0.999 && e[i] <= 1, `export(${alphaMode})[${i}] for alpha=${alpha}: ${e[i]}`)
            }
        }
    }

    // Pure blue at tiny alpha has zero R/G rows in SRGB_TO_DISPLAY_P3 and must stay finite (no 0 * Infinity)
    const blueTiny = presentDisplayP3([0, 0, 1, 1e-200])
    assert.ok(blueTiny.every(Number.isFinite), `blueTiny must be finite: ${JSON.stringify(blueTiny)}`)
    assert.equal(blueTiny[0], 0)
    assert.equal(blueTiny[1], 0)

    const hugeSrgb = displayP3ToSrgb([1e150, 1e150, 1e150])
    assert.equal(hugeSrgb.length, 3)
    for (let i = 0; i < 3; i++) {
        assert.ok(Number.isFinite(hugeSrgb[i]) && Math.abs(hugeSrgb[i] - 1e150) / 1e150 < 1e-5, `hugeSrgb[${i}]=${hugeSrgb[i]}`)
    }
})
