import assert from 'node:assert/strict'
import test from 'node:test'

import { Tensor } from '../../js/noisemaker/tensor.js'
import {
    convolution,
    downsample,
    getSeedValue,
    hsvToRgb,
    offsetTensor,
    proportionalDownsample,
    resample,
    rgbToHsv,
    setSeed,
    upsample,
} from '../../js/noisemaker/value.js'

test('value.js setSeed rejects non-finite seeds without corrupting previous seed state', () => {
    setSeed(42)
    assert.equal(getSeedValue(), 42)
    for (const bad of [NaN, Infinity, -Infinity]) {
        assert.throws(() => setSeed(bad), RangeError)
        assert.equal(getSeedValue(), 42, `setSeed(${bad}) must preserve previous _seed`)
    }
})

test('value.js hsvToRgb and rgbToHsv reject tensors with fewer than 3 channels instead of emitting NaN', () => {
    const t1 = Tensor.fromArray(null, new Float32Array(4).fill(0.5), [2, 2, 1])
    const t2 = Tensor.fromArray(null, new Float32Array(8).fill(0.5), [2, 2, 2])
    for (const bad of [t1, t2]) {
        assert.throws(() => hsvToRgb(bad), RangeError)
        assert.throws(() => rgbToHsv(bad), RangeError)
    }
    const t3 = Tensor.fromArray(null, new Float32Array(12).fill(0.5), [2, 2, 3])
    assert.deepEqual(hsvToRgb(t3).shape, [2, 2, 3])
    assert.deepEqual(rgbToHsv(t3).shape, [2, 2, 3])
})

test('value.js convolution rejects non-finite and non-numeric kernel entries even with normalize=false', () => {
    const t3 = Tensor.fromArray(null, new Float32Array(12).fill(0.5), [2, 2, 3])
    assert.throws(() => convolution(t3, [[NaN]], { normalize: false }), RangeError)
    assert.throws(() => convolution(t3, [[Infinity]], { normalize: false }), RangeError)
    assert.throws(() => convolution(t3, [[-Infinity]], { normalize: false }), RangeError)
    assert.throws(() => convolution(t3, [['a']], { normalize: false }), TypeError)
    assert.throws(() => convolution(t3, [[undefined]], { normalize: false }), TypeError)
    assert.throws(() => convolution(t3, [[Symbol('k')]], { normalize: false }), TypeError)

    const ok = convolution(t3, [[1]], { normalize: false })
    assert.deepEqual(ok.shape, [2, 2, 3])
    assert.ok(Array.from(ok.read()).every(Number.isFinite))
})

test('value.js resample, upsample, downsample, proportionalDownsample, and offsetTensor reject invalid target dimensions upfront', () => {
    const t3 = Tensor.fromArray(null, new Float32Array(12).fill(0.5), [2, 2, 3])

    for (const badShape of [
        [-2, 2, 3],
        [0, 2, 3],
        [NaN, 2, 3],
        [1.5, 2, 3],
        [2, 2, 0],
        [2, 2, 1.5],
        [Symbol('h'), 2, 3],
    ]) {
        assert.throws(
            () => resample(t3, badShape),
            (err) => err instanceof RangeError && /shape|dimension/i.test(err.message),
            `resample(${String(badShape[0])}) must throw explicit RangeError`,
        )
        assert.throws(
            () => offsetTensor(t3, badShape, 1, 1),
            (err) => err instanceof RangeError && /shape|dimension/i.test(err.message),
            `offsetTensor(${String(badShape[0])}) must throw explicit RangeError`,
        )
    }

    assert.throws(
        () => upsample(t3, 0.3),
        (err) => err instanceof RangeError && /shape|dimension/i.test(err.message),
    )
    assert.throws(
        () => downsample(t3, 4),
        (err) => err instanceof RangeError && /factor|dimension/i.test(err.message),
    )
    for (const badNewShape of [[0, 1], [-1, 1], [NaN, 1], [1.5, 1], [Symbol('nh'), 1]]) {
        assert.throws(
            () => proportionalDownsample(t3, [2, 2, 3], badNewShape),
            (err) => err instanceof RangeError && /shape|dimension/i.test(err.message),
        )
    }
    assert.throws(
        () => proportionalDownsample(t3, [0, 2, 3], [1, 1]),
        (err) => err instanceof RangeError && /shape|dimension/i.test(err.message),
    )
})
