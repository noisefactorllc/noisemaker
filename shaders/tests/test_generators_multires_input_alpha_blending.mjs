import test from 'node:test'
import assert from 'node:assert/strict'

import { multires } from '../../js/noisemaker/generators.js'
import { Tensor } from '../../js/noisemaker/tensor.js'
import { ColorSpace, OctaveBlending } from '../../js/noisemaker/constants.js'

test('generators.js multires preserves caller-supplied 3-channel and 1-channel input tensors under OctaveBlending.alpha', async () => {
  const rgbInput = new Float32Array([
    1.0, 0.5, 0.0,   0.8, 0.4, 0.2,
    0.6, 0.3, 0.1,   0.9, 0.7, 0.5,
  ])
  const rgbTensor = Tensor.fromArray(null, rgbInput, [2, 2, 3])

  const rgbAlpha = await multires(2, [2, 2, 3], {
    tensor: rgbTensor,
    octaveBlending: OctaveBlending.alpha,
    seed: 1,
  })
  const rgbFalloff = await multires(2, [2, 2, 3], {
    tensor: rgbTensor,
    octaveBlending: OctaveBlending.falloff,
    seed: 1,
  })

  assert.deepEqual(rgbAlpha.shape, [2, 2, 3])
  const alphaPixels = Array.from(await rgbAlpha.read())
  const falloffPixels = Array.from(await rgbFalloff.read())
  assert.deepEqual(alphaPixels, falloffPixels)
  // Pixel 0 must retain [1.0, 0.5, 0.0] instead of being multiplied by its blue channel 0.0.
  assert.equal(alphaPixels[0], 1.0)
  assert.equal(alphaPixels[1], 0.5)
  assert.equal(alphaPixels[2], 0.0)

  const grayInput = new Float32Array([0.0, 0.25, 0.5, 1.0])
  const grayTensor = Tensor.fromArray(null, grayInput, [2, 2, 1])

  const grayAlpha = await multires(2, [2, 2, 1], {
    tensor: grayTensor,
    color_space: ColorSpace.grayscale,
    octaveBlending: OctaveBlending.alpha,
    seed: 1,
  })
  const grayFalloff = await multires(2, [2, 2, 1], {
    tensor: grayTensor,
    color_space: ColorSpace.grayscale,
    octaveBlending: OctaveBlending.falloff,
    seed: 1,
  })

  assert.deepEqual(grayAlpha.shape, [2, 2, 1])
  assert.deepEqual(Array.from(await grayAlpha.read()), Array.from(await grayFalloff.read()))

  // Generated (tensor: null) renders with OctaveBlending.alpha still strip the synthetic alpha channel.
  const genRgb = await multires(2, [4, 4, 3], {
    octaves: 2,
    octaveBlending: OctaveBlending.alpha,
    seed: 1,
  })
  assert.deepEqual(genRgb.shape, [4, 4, 3])
  assert.ok((await genRgb.read()).every((v) => Number.isFinite(v)))

  const genGray = await multires(2, [4, 4, 1], {
    octaves: 2,
    color_space: ColorSpace.grayscale,
    octaveBlending: OctaveBlending.alpha,
    seed: 1,
  })
  assert.deepEqual(genGray.shape, [4, 4, 1])
  assert.ok((await genGray.read()).every((v) => Number.isFinite(v)))
})
