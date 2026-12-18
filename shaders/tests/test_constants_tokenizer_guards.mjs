import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ColorSpace,
  DistanceMetric,
  PointDistribution,
  ValueDistribution,
  ValueMask,
  isAbsolute,
  isCenterDistribution,
  isCircular,
  isColor,
  isGrid,
  isNativeSize,
  isNoise,
  isSigned,
  isValueMaskGrid,
  isValueMaskProcedural,
  isValueMaskRgb,
} from '../../js/noisemaker/constants.js'

test('constants predicates reject null, undefined, NaN, non-numbers, and out-of-range values and return strict booleans', () => {
  const predicates = [
    isAbsolute,
    isSigned,
    isCenterDistribution,
    isNativeSize,
    isGrid,
    isCircular,
    isNoise,
    isValueMaskProcedural,
    isValueMaskGrid,
    isValueMaskRgb,
    isColor,
  ]
  const badInputs = [null, undefined, false, true, '', '1', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, {}, -5, 0]
  for (const pred of predicates) {
    for (const input of badInputs) {
      assert.strictEqual(pred(input), false, `${pred.name}(${String(input)}) must strictly return false`)
    }
  }

  assert.strictEqual(isAbsolute(DistanceMetric.euclidean), true)
  assert.strictEqual(isSigned(DistanceMetric.triangular), true)
  assert.strictEqual(isSigned(DistanceMetric.sdf), true)
  assert.strictEqual(isCenterDistribution(ValueDistribution.center_circle), true)
  assert.strictEqual(isNativeSize(ValueDistribution.center_circle), true)
  assert.strictEqual(isGrid(PointDistribution.square), true)
  assert.strictEqual(isCircular(PointDistribution.circular), true)
  assert.strictEqual(isNoise(ValueDistribution.simplex), true)
  assert.strictEqual(isValueMaskProcedural(ValueMask.sparse), true)
  assert.strictEqual(isValueMaskGrid(ValueMask.square), true)
  assert.strictEqual(isValueMaskRgb(ValueMask.rgb), true)
  assert.strictEqual(isColor(ColorSpace.rgb), true)
  assert.strictEqual(isColor(ColorSpace.grayscale), false)
})
