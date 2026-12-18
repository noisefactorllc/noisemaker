import assert from 'node:assert/strict'
import test from 'node:test'

import {
    adjustHueEffect,
    blendLayers,
    centerMask,
    convolve,
    densityMap,
    expandTile,
    fbm,
    fxaaEffect,
    innerTile,
    lowpoly,
    normalMap,
    normalizeEffect,
    offsetIndex,
    posterize,
    randomHue,
    ridgeEffect,
    singularity,
    sketch,
    sobelOperator,
    squareCropAndResize,
    wormsParams,
} from '../../js/noisemaker/effects.js'
import { Tensor } from '../../js/noisemaker/tensor.js'

const shape = [4, 4, 3]
const makeTensor = () => Tensor.fromArray(
    null,
    new Float32Array(4 * 4 * 3).map((_, i) => (i % 7) / 6),
    shape,
)

test('effects.js auxiliary helpers reject null tensors, invalid shapes, and non-finite bounds cleanly', async () => {
    const t = makeTensor()

    // blendLayers: control, shape, and individual layers
    assert.throws(() => blendLayers(null, shape, 1, t), /requires a Tensor/)
    assert.throws(() => blendLayers(t, [4, 4], 1, t), TypeError)
    assert.throws(() => blendLayers(t, shape, 1, null), /requires a Tensor/)

    // centerMask: center, edges, shape, and power
    assert.throws(() => centerMask(null, t, shape), /requires a Tensor/)
    assert.throws(() => centerMask(t, null, shape), /requires a Tensor/)
    assert.throws(() => centerMask(t, t, null), TypeError)
    assert.throws(() => centerMask(t, t, [4, 4]), TypeError)
    assert.throws(() => centerMask(t, t, shape, 1, Number.NaN), RangeError)

    // innerTile: tensor, shape, and array freq bounds
    assert.throws(() => innerTile(null, shape, 2), /requires a Tensor/)
    assert.throws(() => innerTile(t, [4, 4], 2), TypeError)
    assert.throws(() => innerTile(t, shape, [Number.POSITIVE_INFINITY, 2]), RangeError)
    assert.throws(() => innerTile(t, shape, [0, 2]), RangeError)

    // expandTile: tensor, inputShape, and outputShape
    assert.throws(() => expandTile(null, shape, [8, 8, 3]), /requires a Tensor/)
    assert.throws(() => expandTile(t, null, [8, 8, 3]), TypeError)
    assert.throws(() => expandTile(t, shape, null), TypeError)
    assert.throws(() => expandTile(t, shape, [0, 8, 3]), RangeError)

    // offsetIndex: index tensors and dimensions
    assert.throws(() => offsetIndex(null, 4, t, 4), /requires a Tensor/)
    assert.throws(() => offsetIndex(t, 4, null, 4), /requires a Tensor/)
    assert.throws(() => offsetIndex(t, 0, t, 4), RangeError)
    assert.throws(() => offsetIndex(t, 4, t, Number.NaN), RangeError)

    // wormsParams: shape and numeric params
    assert.throws(() => wormsParams(null), TypeError)
    assert.throws(() => wormsParams([4, 4]), TypeError)
    assert.throws(() => wormsParams(shape, Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => wormsParams(shape, -1), RangeError)
    assert.throws(() => wormsParams(shape, 1, Number.NaN), RangeError)

    // fbm: optional null tensor, valid shape, finite octaves/lacunarity/gain (guards octaves=Infinity, lacunarity=1 hang)
    await assert.rejects(() => fbm(t, [4, 4], 0, 1), TypeError)
    await assert.rejects(() => fbm(t, shape, 0, 1, 2, Number.POSITIVE_INFINITY, 1, 0.5), RangeError)
    await assert.rejects(() => fbm(t, shape, 0, 1, 2, -1, 2, 0.5), RangeError)
    await assert.rejects(() => fbm(t, shape, 0, 1, 2, 2, 0, 0.5), RangeError)
    await assert.rejects(() => fbm(t, shape, 0, 1, 2, 2, 2, Number.NaN), RangeError)
    const fbmNull = await fbm(null, shape, 0, 1, 2, 2, 2, 0.5)
    assert.deepEqual(fbmNull.shape, shape)

    // singularity: optional null tensor, valid shape
    await assert.rejects(() => singularity(null, [4, 4], 0, 1), TypeError)
    const singNull = await singularity(null, shape, 0, 1)
    assert.deepEqual(singNull.shape, shape)

    // squareCropAndResize: tensor, shape, and length
    await assert.rejects(() => squareCropAndResize(null, shape, 4), /requires a Tensor/)
    await assert.rejects(() => squareCropAndResize(t, [4, 4], 4), TypeError)
    await assert.rejects(() => squareCropAndResize(t, shape, 0), RangeError)
    await assert.rejects(() => squareCropAndResize(t, shape, 2.5), RangeError)

    // convolve: alpha guard
    assert.throws(() => convolve(t, shape, 0, 1, [[1]], true, Number.NaN), RangeError)
})

test('effects.js remaining wrapper exports validate tensor and 3D shape upfront', async () => {
    const t = makeTensor()
    const wrappers = [
        ['adjustHueEffect', adjustHueEffect],
        ['convolve', convolve],
        ['densityMap', densityMap],
        ['fxaaEffect', fxaaEffect],
        ['lowpoly', lowpoly],
        ['normalMap', normalMap],
        ['normalizeEffect', normalizeEffect],
        ['posterize', posterize],
        ['randomHue', randomHue],
        ['ridgeEffect', ridgeEffect],
        ['sketch', sketch],
        ['sobelOperator', sobelOperator],
    ]
    for (const [name, fn] of wrappers) {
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
})
