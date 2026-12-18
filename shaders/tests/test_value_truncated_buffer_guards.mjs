import assert from 'node:assert/strict'
import test from 'node:test'

import { Tensor } from '../../js/noisemaker/tensor.js'
import {
    adjustHue,
    blend,
    combineOctaves,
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
    resample,
    rgbToHsv,
    rotate,
    toValueMap,
    upsample,
    warp,
    zoom,
} from '../../js/noisemaker/value.js'

test('value.js tensor-reading operations reject truncated buffers with RangeError instead of emitting NaN tensors', () => {
    const tShort = { ctx: null, shape: [2, 2, 3], read: () => new Float32Array(3) }
    const tShort1 = { ctx: null, shape: [2, 2, 1], read: () => new Float32Array(1) }
    const tShort2 = { ctx: null, shape: [2, 2, 2], read: () => new Float32Array(2) }
    const tShort4 = { ctx: null, shape: [2, 2, 4], read: () => new Float32Array(4) }
    const tFull = Tensor.fromArray(null, new Float32Array(12).fill(0.5), [2, 2, 3])
    const tFull1 = Tensor.fromArray(null, new Float32Array(4).fill(0.5), [2, 2, 1])

    const cases = [
        ['offsetTensor', () => offsetTensor(tShort, [2, 2, 3], 1, 1)],
        ['resample', () => resample(tShort, [2, 2, 3])],
        ['downsample', () => downsample(tShort, 2)],
        ['proportionalDownsample', () => proportionalDownsample(tShort, [2, 2, 3], [1, 1, 3])],
        ['upsample', () => upsample(tShort, 2)],
        ['warp(tensor)', () => warp(tShort, tFull, 0.5)],
        ['warp(flow)', () => warp(tFull, tShort, 0.5)],
        ['combineOctaves(base)', () => combineOctaves(tShort, tFull, 0, 0.5)],
        ['combineOctaves(layer)', () => combineOctaves(tFull, tShort, 0, 0.5)],
        ['blend(a)', () => blend(tShort, tFull, 0.5)],
        ['blend(b)', () => blend(tFull, tShort, 0.5)],
        ['blend(mask)', () => blend(tFull, tFull, tShort1)],
        ['hsvToRgb', () => hsvToRgb(tShort)],
        ['rgbToHsv', () => rgbToHsv(tShort)],
        ['adjustHue', () => adjustHue(tShort, 0.2)],
        ['toValueMap(2ch)', () => toValueMap(tShort2)],
        ['toValueMap(4ch)', () => toValueMap(tShort4)],
        ['convolution', () => convolution(tShort, [[1]])],
        ['refract(tensor)', () => refract(tShort, tFull1, tFull1, 0.5)],
        ['refract(rx)', () => refract(tFull, tShort1, tFull1, 0.5)],
        ['refract(ry)', () => refract(tFull, tFull1, tShort1, 0.5)],
        ['fft', () => fft(tShort)],
        ['ifft', () => ifft(tShort2)],
        ['rotate', () => rotate(tShort, 0.5)],
        ['zoom', () => zoom(tShort, 2)],
        ['fxaa', () => fxaa(tShort)],
        ['gaussianBlur', () => gaussianBlur(tShort, 1)],
    ]

    for (const [label, fn] of cases) {
        assert.throws(
            fn,
            (err) => err instanceof RangeError && /data length/i.test(err.message),
            `${label} must throw RangeError on truncated tensor buffer`,
        )
    }

    // Valid full buffers keep working normally
    const out = gaussianBlur(tFull, 1)
    assert.deepEqual(out.shape, [2, 2, 3])
    assert.ok(Array.from(out.read()).every(Number.isFinite))
})
