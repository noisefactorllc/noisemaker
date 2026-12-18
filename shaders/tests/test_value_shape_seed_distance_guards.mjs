import test from 'node:test'
import assert from 'node:assert/strict'

import {
  values,
  resample,
  blend,
  normalize,
  distance,
  rotate,
  zoom,
  fxaa,
  warp,
  downsample,
  adjustHue,
  valueMap,
  hsvToRgb,
  rgbToHsv,
  convolution,
  sobel,
  fft,
  ifft,
  refract,
  combineOctaves,
  clamp01,
  ridge,
} from '../../js/noisemaker/value.js'
import { Tensor } from '../../js/noisemaker/tensor.js'
import { DistanceMetric, ValueDistribution } from '../../js/noisemaker/constants.js'

test('value.js rejects invalid tensor shapes upfront instead of emitting NaN or crashing on negative typed array length', async () => {
  const zeroT = { shape: [0, 4, 3], ctx: null, read: () => new Float32Array(0) }
  const negT = { shape: [-2, 4, 3], ctx: null, read: () => new Float32Array(0) }
  const fracT = { shape: [2.5, 4, 3], ctx: null, read: () => new Float32Array(0) }
  const shortShapeT = { shape: [4, 4], ctx: null, read: () => new Float32Array(16) }
  const negChanT = { shape: [4, 4, -1], ctx: null, read: () => new Float32Array(0) }
  const goodT = Tensor.fromArray(null, new Float32Array(4 * 4 * 3).fill(0.5), [4, 4, 3])

  const rejectOps = [
    () => resample(zeroT, [4, 4, 3]),
    () => resample(negT, [4, 4, 3]),
    () => resample(fracT, [4, 4, 3]),
    () => resample(shortShapeT, [4, 4, 3]),
    () => blend(goodT, zeroT, 0.5),
    () => blend(goodT, goodT, zeroT),
    () => blend(negT, goodT, 0.5),
    () => combineOctaves(negT, goodT),
    () => sobel(negT),
    () => fft(zeroT),
    () => ifft({ shape: [0, 4, 2], ctx: null, read: () => new Float32Array(0) }),
    () => rotate(negT, 0.5),
    () => zoom(negT, 2),
    () => fxaa(negT),
    () => warp(negT, goodT, 0.5),
    () => refract(zeroT, goodT, goodT, 0.5),
    () => downsample(negChanT, 2),
    () => adjustHue(negT, 0.2),
    () => valueMap({ shape: [-2, 4, 1], ctx: null, read: () => new Float32Array(0) }, [[0, 0, 0], [1, 1, 1]]),
    () => hsvToRgb(negT),
    () => rgbToHsv(negT),
    () => convolution(negT, [[1]]),
    () => clamp01(negT),
    () => ridge(negT),
  ]

  for (const op of rejectOps) {
    await assert.rejects(
      async () => await op(),
      (err) => err instanceof RangeError && !/Invalid typed array length/i.test(err.message),
    )
  }

  // normalize preserves returning empty [0, 0, c] tensors while rejecting negative/non-integer shapes.
  const emptyT = { shape: [0, 0, 1], ctx: null, read: () => new Float32Array(0) }
  assert.strictEqual(normalize(emptyT), emptyT)
  for (const badNorm of [negT, fracT, shortShapeT, negChanT]) {
    assert.throws(() => normalize(badNorm), RangeError)
  }
})

test('value.js values() validates shape dimensions and explicit seeds, and distance() validates finite coordinates', () => {
  assert.throws(() => values(2, [4, 4, 3], { seed: Symbol('s') }), TypeError)
  assert.throws(() => values(2, [4, 4, 3], { seed: '42' }), TypeError)
  assert.throws(() => values(2, [4, 4, 3], { seed: Number.NaN }), RangeError)
  assert.throws(() => values(2, [4, 4, 3], { seed: Number.POSITIVE_INFINITY }), RangeError)
  assert.throws(() => values(2, [4, 4, 3], { distrib: ValueDistribution.uniform, seed: Number.NaN }), RangeError)

  assert.throws(
    () => values(2, [1e9, 1e9, 3], { distrib: ValueDistribution.center_circle }),
    (err) => err instanceof RangeError && !/Invalid typed array length/i.test(err.message),
  )
  assert.throws(() => values(2, [4.5, 4, 3], { distrib: ValueDistribution.center_circle }), RangeError)
  assert.throws(() => values(1e12, [4, 4, 3]), RangeError)

  const ok = values(2, [4, 4, 3], { seed: 7 })
  assert.deepEqual(ok.shape, [4, 4, 3])
  assert.ok(ok.read().every((v) => Number.isFinite(v)))

  for (const bad of [Symbol('x'), '1', null, undefined, {}]) {
    assert.throws(() => distance(bad, 1), TypeError)
    assert.throws(() => distance(1, bad), TypeError)
    assert.throws(() => distance(bad, 1, DistanceMetric.manhattan), TypeError)
    assert.throws(() => distance(1, bad, DistanceMetric.sdf, 5), TypeError)
  }
  assert.ok(Number.isFinite(distance(3, 4, DistanceMetric.euclidean)))
  // IEEE-754 float NaN pass-through preserved for erosionWorms parity.
  assert.ok(Number.isNaN(distance(Number.NaN, Number.NaN, DistanceMetric.euclidean)))
})
