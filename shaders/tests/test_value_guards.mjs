import assert from 'node:assert/strict'
import test from 'node:test'

import { Tensor } from '../../js/noisemaker/tensor.js'
import {
    adjustHue,
    blend,
    clamp01,
    convolution,
    downsample,
    fft,
    fxaa,
    gaussianBlur,
    hsvToRgb,
    ifft,
    offsetTensor,
    proportionalDownsample,
    refract,
    rgbToHsv,
    ridge,
    rotate,
    setSeed,
    sobel,
    upsample,
    valueMap,
    warp,
    zoom,
} from '../../js/noisemaker/value.js'

test('value.js validates numeric seeds, downsample Symbol factors, and finite numeric arguments in offsetTensor, upsample, warp, rotate, convolution, and refract', () => {
    for (const badSeed of [Symbol('s'), 1n, Object.create(null)]) {
        assert.throws(
            () => setSeed(badSeed),
            (err) => err instanceof TypeError && /seed/i.test(err.message)
        )
    }

    const t = new Tensor(null, [0.5, 0.25, 0.75], [1, 1, 3])

    assert.throws(() => downsample(t, Symbol('f')), RangeError)
    assert.throws(() => downsample(t, Object.create(null)), RangeError)
    assert.throws(() => offsetTensor(t, [1, 1, 3], Number.NaN, 0), RangeError)
    assert.throws(() => offsetTensor(t, [1, 1, 3], 0, Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => offsetTensor(t, null, 1, 0), (err) => err instanceof TypeError && /shape/i.test(err.message))
    assert.throws(() => upsample(t, 0), RangeError)
    assert.throws(() => upsample(t, Number.NaN), RangeError)
    assert.throws(() => warp(t, t, Number.NaN), RangeError)
    assert.throws(() => rotate(t, Number.NaN), RangeError)
    assert.throws(() => rotate(t, Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => refract(t, t, t, Number.NaN), RangeError)
    assert.throws(() => convolution(t, null), (err) => err instanceof TypeError && /kernel/i.test(err.message))
    assert.throws(() => convolution(t, []), (err) => err instanceof TypeError && /kernel/i.test(err.message))
    assert.throws(() => convolution(t, [[1], [1, 2]]), (err) => err instanceof TypeError && /kernel/i.test(err.message))
    assert.throws(() => convolution(t, [[1]], { alpha: Number.NaN }), RangeError)
    assert.doesNotThrow(() => convolution(t, [[1]], null))
})

test('value.js tensor operations reject null or malformed tensors with explicit TypeErrors instead of raw property crashes', () => {
    const t = new Tensor(null, [0.5, 0.25, 0.75], [1, 1, 3])
    const cases = [
        ['offsetTensor', () => offsetTensor(null, [1, 1, 3], 1, 0)],
        ['downsample', () => downsample(null, 2)],
        ['proportionalDownsample', () => proportionalDownsample(null, [1, 1, 3], [1, 1, 3])],
        ['proportionalDownsample shape', () => proportionalDownsample(t, null, [1, 1, 3])],
        ['proportionalDownsample newShape', () => proportionalDownsample(t, [1, 1, 3], null)],
        ['upsample', () => upsample(null, 2)],
        ['warp tensor', () => warp(null, t)],
        ['warp flow', () => warp(t, null)],
        ['blend a', () => blend(null, t, 0.5)],
        ['blend b', () => blend(t, null, 0.5)],
        ['clamp01', () => clamp01(null)],
        ['sobel', () => sobel(null)],
        ['hsvToRgb', () => hsvToRgb(null)],
        ['rgbToHsv', () => rgbToHsv(null)],
        ['adjustHue', () => adjustHue(null, 0.1)],
        ['valueMap', () => valueMap(null, [[0, 0, 0]])],
        ['ridge', () => ridge(null)],
        ['convolution', () => convolution(null, [[1]])],
        ['refract', () => refract(null, t, t)],
        ['fft', () => fft(null)],
        ['ifft', () => ifft(null)],
        ['rotate', () => rotate(null, 0.5)],
        ['zoom', () => zoom(null, 2)],
        ['fxaa', () => fxaa(null)],
        ['gaussianBlur', () => gaussianBlur(null, 1)],
    ]

    for (const [label, fn] of cases) {
        assert.throws(
            fn,
            (err) => err instanceof TypeError && !err.message.includes('Cannot read properties'),
            `${label} must throw an explicit TypeError`
        )
    }
})
