import assert from 'node:assert/strict'
import test from 'node:test'

import { Effect } from '../../js/noisemaker/composer.js'
import { DistanceMetric, ValueMask } from '../../js/noisemaker/constants.js'
import {
  blendLayers,
  centerMask,
  glyphMap,
  rotate,
} from '../../js/noisemaker/effects.js'
import { EFFECTS, EFFECT_METADATA } from '../../js/noisemaker/effectsRegistry.js'
import { random, setSeed } from '../../js/noisemaker/util.js'
import { Tensor } from '../../js/noisemaker/tensor.js'

async function readValues(tensorOrPromise) {
  const tensor = await tensorOrPromise
  const raw = await tensor.read()
  return Array.from(raw)
}

test('rotate registers angle default as null so Effect("rotate") picks a random angle', async () => {
  assert.equal(EFFECT_METADATA.rotate.angle, null)
  assert.equal(EFFECTS.rotate.angle, null)

  const shape = [4, 4, 3]
  const data = new Float32Array(4 * 4 * 3)
  for (let i = 0; i < data.length; i++) {
    data[i] = (i % 13) / 12
  }
  const input = Tensor.fromArray(null, data, shape)

  setSeed(42)
  const zeroOut = await readValues(rotate(input, shape, 0, 1, 0))

  setSeed(42)
  const directOut = await readValues(rotate(input, shape, 0, 1))

  setSeed(42)
  const composedOut = await readValues(Effect('rotate')(input, shape, 0, 1))

  setSeed(42)
  const explicitZeroOut = await readValues(Effect('rotate', { angle: 0 })(input, shape, 0, 1))

  setSeed(42)
  const explicit90Direct = await readValues(rotate(input, shape, 0, 1, 90))

  setSeed(42)
  const explicit90Composed = await readValues(Effect('rotate', { angle: 90 })(input, shape, 0, 1))

  assert.notDeepEqual(directOut, zeroOut)
  assert.deepEqual(composedOut, directOut)
  assert.deepEqual(explicitZeroOut, zeroOut)
  assert.deepEqual(explicit90Composed, explicit90Direct)
})

test('glyphMap validates finite positive zoom and finite alpha upfront without mutating RNG', async () => {
  const shape = [4, 4, 3]
  const input = Tensor.fromArray(null, new Float32Array(4 * 4 * 3).fill(0.5), shape)

  setSeed(123)
  const expectedNext = random()

  for (const badZoom of [-1, 0, NaN, Infinity, -Infinity, Symbol('z'), '2']) {
    setSeed(123)
    await assert.rejects(
      () => glyphMap(input, shape, 0, 1, ValueMask.halftone, true, badZoom, 1),
      RangeError,
    )
    assert.equal(random(), expectedNext, `RNG must stay unchanged for bad zoom ${String(badZoom)}`)

    await assert.rejects(
      () => glyphMap(input, shape, 0, 1, ValueMask.truetype, true, badZoom, 1),
      RangeError,
    )
  }

  for (const badAlpha of [NaN, Infinity, -Infinity, Symbol('a'), '0.5']) {
    setSeed(123)
    await assert.rejects(
      () => glyphMap(input, shape, 0, 1, ValueMask.halftone, true, 1, badAlpha),
      RangeError,
    )
    assert.equal(random(), expectedNext, `RNG must stay unchanged for bad alpha ${String(badAlpha)}`)

    await assert.rejects(
      () => glyphMap(input, shape, 0, 1, ValueMask.truetype, true, 1, badAlpha),
      RangeError,
    )
  }
})

test('blendLayers uses non-negative modulo wrapping for constant negative control tensors', async () => {
  const shape = [3, 3, 3]
  const layer0 = Tensor.fromArray(null, new Float32Array(3 * 3 * 3).fill(0.2), shape)
  const layer1 = Tensor.fromArray(null, new Float32Array(3 * 3 * 3).fill(0.8), shape)

  for (const ctrlValue of [-0.5, -1.25, -10]) {
    const negControl = Tensor.fromArray(null, new Float32Array(3 * 3).fill(ctrlValue), [3, 3, 1])
    const out = await readValues(blendLayers(negControl, shape, 1, layer0, layer1))
    assert.equal(out.length, 27)
    assert.ok(out.every(Number.isFinite), `blendLayers must stay finite for control=${ctrlValue}`)
  }

  // Constant -0.5 with 2 layers => scaled = -1, floor = -1, layerCount = 3 (with tail copy),
  // non-negative modulo gives f0 = 2 (layer1=0.8), f1 = 0 (layer0=0.2), fract = 0 => pure layer1 (0.8).
  const halfNeg = Tensor.fromArray(null, new Float32Array(3 * 3).fill(-0.5), [3, 3, 1])
  const halfNegOut = await readValues(blendLayers(halfNeg, shape, 1, layer0, layer1))
  assert.ok(Math.abs(halfNegOut[0] - 0.8) < 1e-6)
})

test('centerMask rejects negative power with RangeError and keeps power=0 finite', async () => {
  const shape = [3, 3, 3]
  const center = Tensor.fromArray(null, new Float32Array(3 * 3 * 3).fill(0.25), shape)
  const edges = Tensor.fromArray(null, new Float32Array(3 * 3 * 3).fill(0.75), shape)

  for (const badPower of [-1, -0.5, -100]) {
    assert.throws(
      () => centerMask(center, edges, shape, DistanceMetric.chebyshev, badPower),
      RangeError,
    )
  }

  const zeroPowerOut = await readValues(centerMask(center, edges, shape, DistanceMetric.chebyshev, 0))
  assert.equal(zeroPowerOut.length, 27)
  assert.ok(zeroPowerOut.every(Number.isFinite))
})
