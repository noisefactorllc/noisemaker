import assert from 'node:assert/strict'
import test from 'node:test'

import {
    bloom,
    clouds,
    colorMap,
    convFeedback,
    crt,
    degauss,
    derivative,
    dither,
    dla,
    erosionWorms,
    falseColor,
    fibers,
    frame,
    glowingEdges,
    glyphMap,
    grain,
    grime,
    jpegDecimate,
    kaleido,
    lensDistortion,
    lensWarp,
    nebula,
    onScreenDisplay,
    outline,
    palette,
    pixelSort,
    refractEffect,
    reverb,
    ripple,
    rotate,
    saturation,
    scanlineError,
    scratches,
    simpleFrame,
    skew,
    smoothstep,
    sobel,
    spatter,
    spookyTicker,
    strayHair,
    texture,
    valueRefract,
    vhs,
    voronoi,
    vortex,
    warp,
    wobble,
    wormhole,
    worms,
} from '../../js/noisemaker/effects.js'
import { Tensor } from '../../js/noisemaker/tensor.js'

const shape = [4, 4, 3]
const makeTensor = () => Tensor.fromArray(
    null,
    new Float32Array(4 * 4 * 3).map((_, i) => (i % 7) / 6),
    shape,
)

test('effects.js rejects non-finite loop bounds and non-finite parameters that previously hung, crashed opaquely, or emitted NaN tensors', async () => {
    const t = makeTensor()

    // Previously infinite-loop hangs on Infinity loop bounds:
    await assert.rejects(() => jpegDecimate(t, shape, 0, 1, Number.POSITIVE_INFINITY), RangeError)
    await assert.rejects(() => jpegDecimate(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => erosionWorms(t, shape, 0, 1, Number.POSITIVE_INFINITY, 1), RangeError)
    await assert.rejects(() => erosionWorms(t, shape, 0, 1, 1, Number.POSITIVE_INFINITY), RangeError)
    await assert.rejects(() => worms(t, shape, 0, 1, 1, Number.POSITIVE_INFINITY, 1), RangeError)
    await assert.rejects(() => worms(t, shape, 0, 1, 1, 1, Number.POSITIVE_INFINITY), RangeError)
    await assert.rejects(() => reverb(t, shape, 0, 1, Number.POSITIVE_INFINITY, 1), RangeError)
    await assert.rejects(() => reverb(t, shape, 0, 1, 1, Number.POSITIVE_INFINITY), RangeError)
    await assert.rejects(() => dla(t, shape, 0, 1, 2, Number.POSITIVE_INFINITY, 0.125), RangeError)
    await assert.rejects(() => dla(t, shape, 0, 1, 2, 0.01, Number.POSITIVE_INFINITY), RangeError)
    await assert.rejects(() => dla(t, shape, 0, 1, 0, 0.01, 0.125), RangeError)

    // Previously opaque null-dereference on non-finite pointFreq:
    await assert.rejects(() => kaleido(t, shape, 0, 1, 6, 5, true, Number.NaN), RangeError)
    await assert.rejects(() => kaleido(t, shape, 0, 1, 6, 5, true, Number.POSITIVE_INFINITY), RangeError)

    // Previously emitted NaN / Infinity tensors:
    assert.throws(() => derivative(t, shape, 0, 1, 1, true, Number.NaN), RangeError)
    await assert.rejects(() => sobel(t, shape, 0, 1, 1, false, Number.NaN), RangeError)
    await assert.rejects(() => glowingEdges(t, shape, 0, 1, 2, Number.NaN), RangeError)
    await assert.rejects(() => voronoi(t, shape, 0, 1, 31, 0, 1, 3, Number.NaN), RangeError)
    await assert.rejects(() => convFeedback(t, shape, 0, 1, 1, Number.NaN), RangeError)
    await assert.rejects(() => ripple(t, shape, 0, 1, 2, Number.NaN, 1), RangeError)
    await assert.rejects(() => ripple(t, shape, 0, 1, 2, 1, Number.POSITIVE_INFINITY), RangeError)
    await assert.rejects(() => erosionWorms(t, shape, 0, 1, 1, 1, 1, false, Number.NaN, false, 0), RangeError)
    await assert.rejects(() => erosionWorms(t, shape, 0, 1, 1, 1, 1, false, 0.25, false, Number.POSITIVE_INFINITY), RangeError)
    await assert.rejects(() => worms(t, shape, 0, 1, 1, 1, 1, 1, 0.05, Number.NaN), RangeError)
    await assert.rejects(() => wormhole(t, shape, 0, 1, 1, 1, Number.NaN), RangeError)
    await assert.rejects(() => rotate(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => rotate(t, shape, 0, 1, Number.POSITIVE_INFINITY), RangeError)
    await assert.rejects(() => dla(t, shape, 0, 1, 2, 0.01, 0.125, null, Number.NaN), RangeError)
    await assert.rejects(() => simpleFrame(t, shape, 0, 1, Number.NaN), RangeError)
    await assert.rejects(() => simpleFrame(t, shape, 0, 1, Number.POSITIVE_INFINITY), RangeError)
})

test('effects.js rejects null tensors and invalid shapes across remaining registered effects', async () => {
    const t = makeTensor()

    const tensorRequiredEffects = [
        ['bloom', bloom],
        ['clouds', clouds],
        ['colorMap', colorMap],
        ['convFeedback', convFeedback],
        ['crt', crt],
        ['degauss', degauss],
        ['derivative', derivative],
        ['dither', dither],
        ['dla', dla],
        ['erosionWorms', erosionWorms],
        ['falseColor', falseColor],
        ['fibers', fibers],
        ['frame', frame],
        ['glowingEdges', glowingEdges],
        ['glyphMap', glyphMap],
        ['grain', grain],
        ['grime', grime],
        ['jpegDecimate', jpegDecimate],
        ['kaleido', kaleido],
        ['lensDistortion', lensDistortion],
        ['lensWarp', lensWarp],
        ['nebula', nebula],
        ['onScreenDisplay', onScreenDisplay],
        ['outline', outline],
        ['palette', palette],
        ['pixelSort', pixelSort],
        ['refractEffect', refractEffect],
        ['reverb', reverb],
        ['ripple', ripple],
        ['rotate', rotate],
        ['saturation', saturation],
        ['scanlineError', scanlineError],
        ['scratches', scratches],
        ['simpleFrame', simpleFrame],
        ['skew', skew],
        ['smoothstep', smoothstep],
        ['sobel', sobel],
        ['spatter', spatter],
        ['spookyTicker', spookyTicker],
        ['strayHair', strayHair],
        ['texture', texture],
        ['valueRefract', valueRefract],
        ['vhs', vhs],
        ['vortex', vortex],
        ['warp', warp],
        ['wobble', wobble],
        ['wormhole', wormhole],
        ['worms', worms],
    ]

    for (const [name, fn] of tensorRequiredEffects) {
        await assert.rejects(
            async () => await fn(null, shape, 0, 1),
            (err) => err instanceof TypeError && err.message.includes('requires a Tensor'),
            `${name}(null, ...) must throw explicit Tensor TypeError`,
        )
        await assert.rejects(
            async () => await fn(t, [4, 4], 0, 1),
            (err) => err instanceof TypeError && err.message.includes('shape'),
            `${name}(t, [4, 4], ...) must reject 2D shape`,
        )
        await assert.rejects(
            async () => await fn(t, [0, 4, 3], 0, 1),
            RangeError,
            `${name}(t, [0, 4, 3], ...) must reject zero height`,
        )
    }

    // voronoi permits null tensor (standalone generation), but must still reject malformed shapes
    await assert.rejects(() => voronoi(t, [4, 4], 0, 1), TypeError)
    await assert.rejects(() => voronoi(t, [0, 4, 3], 0, 1), RangeError)
})
