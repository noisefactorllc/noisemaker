import assert from 'node:assert/strict'
import test from 'node:test'

import { Tensor } from '../../js/noisemaker/tensor.js'
import {
    adjustBrightness,
    adjustContrast,
    bloom,
    colorMap,
    crt,
    degauss,
    densityMap,
    dither,
    dla,
    invert,
    jpegDecimate,
    kaleido,
    lensDistortion,
    lightLeak,
    lowpoly,
    nebula,
    palette,
    pixelSort,
    reverb,
    ripple,
    rotate,
    saturation,
    scanlineError,
    scratches,
    sine,
    singularity,
    smoothstep,
    spatter,
    spookyTicker,
    texture,
    tint,
    vaseline,
    vhs,
    vignette,
    voronoi,
    wobble,
} from '../../js/noisemaker/effects.js'

test('effects.js vhs, scanlineError, crt, dither, and wobble succeed with default time and speed arguments', async () => {
    const t3 = Tensor.fromArray(null, new Float32Array(48).fill(0.5), [4, 4, 3])
    for (const [name, fn] of [
        ['vhs', vhs],
        ['scanlineError', scanlineError],
        ['crt', crt],
        ['dither', dither],
        ['wobble', wobble],
    ]) {
        const out = await fn(t3, [4, 4, 3])
        assert.deepEqual(out.shape, [4, 4, 3], `${name} should preserve shape with default time/speed`)
        const data = await out.read()
        assert.ok(Array.from(data).every(Number.isFinite), `${name} output should be finite`)
    }
    await assert.rejects(() => vhs(t3, [4, 4, 3], NaN, 1), RangeError)
    await assert.rejects(() => scanlineError(t3, [4, 4, 3], 0, Infinity), RangeError)
    await assert.rejects(() => crt(t3, [4, 4, 3], 0, NaN), RangeError)
    await assert.rejects(() => dither(t3, [4, 4, 3], Infinity, 1), RangeError)
    await assert.rejects(() => wobble(t3, [4, 4, 3], 0, -Infinity), RangeError)
})

test('effects.js colorMap validates clut tensor and finite displacement', async () => {
    const t3 = Tensor.fromArray(null, new Float32Array(48).fill(0.5), [4, 4, 3])
    const tShort3 = { ctx: null, shape: [4, 4, 3], read: () => new Float32Array(3) }
    await assert.rejects(() => colorMap(t3, [4, 4, 3], 0, 1, 123), TypeError)
    await assert.rejects(() => colorMap(t3, [4, 4, 3], 0, 1, t3, false, NaN), RangeError)
    await assert.rejects(() => colorMap(t3, [4, 4, 3], 0, 1, t3, false, Infinity), RangeError)
    await assert.rejects(
        () => colorMap(t3, [4, 4, 3], 0, 1, tShort3, false, 0.5),
        (err) => err instanceof RangeError && /data length/i.test(err.message),
    )
})

test('effects.js tensor-reading effects reject truncated input buffers with RangeError instead of emitting NaN or corrupting output', async () => {
    const tShort3 = { ctx: null, shape: [4, 4, 3], read: () => new Float32Array(3) }
    const tShort4 = { ctx: null, shape: [4, 4, 4], read: () => new Float32Array(4) }
    const cases = [
        ['adjustBrightness', () => adjustBrightness(tShort3, [4, 4, 3])],
        ['adjustContrast', () => adjustContrast(tShort3, [4, 4, 3])],
        ['bloom', () => bloom(tShort3, [4, 4, 3])],
        ['crt', () => crt(tShort3, [4, 4, 3])],
        ['degauss', () => degauss(tShort3, [4, 4, 3])],
        ['densityMap', () => densityMap(tShort3, [4, 4, 3])],
        ['dither', () => dither(tShort3, [4, 4, 3])],
        ['dla', () => dla(tShort3, [4, 4, 3])],
        ['invert', () => invert(tShort3, [4, 4, 3])],
        ['jpegDecimate', () => jpegDecimate(tShort3, [4, 4, 3])],
        ['kaleido', () => kaleido(tShort3, [4, 4, 3])],
        ['lensDistortion', () => lensDistortion(tShort3, [4, 4, 3])],
        ['lightLeak', () => lightLeak(tShort3, [4, 4, 3])],
        ['lowpoly', () => lowpoly(tShort3, [4, 4, 3])],
        ['nebula', () => nebula(tShort3, [4, 4, 3])],
        ['palette(3ch)', () => palette(tShort3, [4, 4, 3], 0, 1, 'ghostly')],
        ['palette(4ch)', () => palette(tShort4, [4, 4, 4], 0, 1, 'ghostly')],
        ['pixelSort', () => pixelSort(tShort3, [4, 4, 3])],
        ['reverb', () => reverb(tShort3, [4, 4, 3])],
        ['ripple', () => ripple(tShort3, [4, 4, 3])],
        ['rotate', () => rotate(tShort3, [4, 4, 3])],
        ['saturation', () => saturation(tShort3, [4, 4, 3])],
        ['scanlineError', () => scanlineError(tShort3, [4, 4, 3])],
        ['scratches', () => scratches(tShort3, [4, 4, 3])],
        ['sine', () => sine(tShort3, [4, 4, 3])],
        ['singularity', () => singularity(tShort3, [4, 4, 3])],
        ['smoothstep', () => smoothstep(tShort3, [4, 4, 3])],
        ['spatter', () => spatter(tShort3, [4, 4, 3])],
        ['spookyTicker', () => spookyTicker(tShort3, [4, 4, 3])],
        ['texture', () => texture(tShort3, [4, 4, 3])],
        ['tint', () => tint(tShort3, [4, 4, 3])],
        ['vaseline', () => vaseline(tShort3, [4, 4, 3])],
        ['vhs', () => vhs(tShort3, [4, 4, 3])],
        ['vignette', () => vignette(tShort3, [4, 4, 3])],
        ['voronoi', () => voronoi(tShort3, [4, 4, 3])],
    ]

    for (const [label, fn] of cases) {
        await assert.rejects(
            async () => fn(),
            (err) => err instanceof RangeError && /data length/i.test(err.message),
            `${label} must throw RangeError on truncated tensor buffer`,
        )
    }
})
