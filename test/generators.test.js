import assert from 'assert'
import { basic, multires } from '../js/noisemaker/generators.js'
import { rgbToOklab, oklabToRgb } from '../js/noisemaker/oklab.js'
import { YieldController } from '../js/noisemaker/asyncHelpers.js'
import { ColorSpace, ValueDistribution, ValueMask } from '../js/noisemaker/constants.js'
import { register, EFFECTS, EFFECT_METADATA } from '../js/noisemaker/effectsRegistry.js'
import { Effect } from '../js/noisemaker/composer.js'

function arraysClose(a, b, eps = 1e-6) {
  assert.strictEqual(a.length, b.length)
  for (let i = 0; i < a.length; i++) {
    assert.ok(Math.abs(a[i] - b[i]) < eps, `index ${i}`)
  }
}

const shape = [4, 4, 3]
const g1 = await basic(2, shape, { seed: 1, hueRotation: 0 })
const g2 = await basic(2, shape, { seed: 1, hueRotation: 0 })
arraysClose(await g1.read(), await g2.read())

const m1 = await multires(2, shape, { octaves: 2, seed: 1, hueRotation: 0 })
const m2 = await multires(2, shape, { octaves: 2, seed: 1, hueRotation: 0 })
arraysClose(await m1.read(), await m2.read())
assert.deepStrictEqual(m1.shape, shape)

let captured = null
function captureEffect(tensor, shape, time, speed, displacement = 0) {
  captured = displacement
  return tensor
}
register('test_octave_displacement', captureEffect, { displacement: 1 })
const eff = Effect('test_octave_displacement', { displacement: 1 })
await basic(1, [2, 2, 1], { color_space: ColorSpace.grayscale, octaveEffects: [eff], octave: 3 })
assert.strictEqual(captured, 1 / 8)
delete EFFECTS['test_octave_displacement']
delete EFFECT_METADATA['test_octave_displacement']

const base = await basic(2, [4, 4, 1], {
  seed: 2,
  color_space: ColorSpace.grayscale,
})
const withSin = await basic(2, [4, 4, 1], {
  seed: 2,
  color_space: ColorSpace.grayscale,
  sin: 1.2,
})
const baseData = await base.read()
const sinData = await withSin.read()
const expected = new Float32Array(baseData.length)
for (let i = 0; i < baseData.length; i++) {
  expected[i] = Math.sin(1.2 * baseData[i])
}
arraysClose(sinData, expected)

const dynamicFreq = await multires(
  [
    (...args) => {
      if (!args.length) {
        throw new Error('settings missing')
      }
      return args[0].freqY
    },
    (settings) => settings.freqX,
  ],
  shape,
  { freqY: 3, freqX: 5, octaves: 1 },
)
assert.deepStrictEqual(dynamicFreq.shape, shape)

await assert.rejects(
  () =>
    multires(
      [
        () => {
          throw new Error('boom')
        },
        2,
      ],
      shape,
      { octaves: 1 },
    ),
  /Unable to resolve dynamic frequency for axis Y/,
)

const masked = await multires([160, 160], [32, 32, 3], {
  octaves: 1,
  mask: ValueMask.arecibo,
  maskRepeat: 2,
  distrib: ValueDistribution.simplex,
})
const maskedData = Array.from(await masked.read())
assert.ok(maskedData.every(Number.isFinite), 'expected finite masked output')

// Null options, invalid shapes, cyclic frequency/preset graphs, Symbol/null-proto frequencies
const basicNullOpts = await basic(2, shape, null)
assert.deepStrictEqual(basicNullOpts.shape, shape)
const multiresNullOpts = await multires(2, shape, null)
assert.deepStrictEqual(multiresNullOpts.shape, shape)

await assert.rejects(() => basic(2, null), /Shape must be/)
await assert.rejects(() => multires(2, null), /Shape must be/)

const cycFreq = {}
cycFreq.self = cycFreq
await assert.rejects(
  () => multires([cycFreq, 2], shape),
  (err) => err instanceof Error && !(err instanceof RangeError) && /Frequency axis Y resolved to invalid value/.test(err.message),
)
await assert.rejects(
  () => multires([Symbol('f'), 2], shape),
  (err) => err instanceof Error && !(err instanceof TypeError) && /Frequency axis Y resolved to invalid value Symbol\(f\)/.test(err.message),
)
await assert.rejects(
  () => multires([Object.create(null), 2], shape),
  (err) => err instanceof Error && !(err instanceof TypeError) && /Frequency axis Y resolved to invalid value/.test(err.message),
)

const nullEffectsOut = await multires(2, shape, {
  octaveEffects: [null],
  postEffects: [null],
  finalEffects: [null],
})
assert.deepStrictEqual(nullEffectsOut.shape, shape)

const cycOct = { octave_effects: [] }
cycOct.octave_effects.push(cycOct)
await assert.rejects(() => multires(2, shape, { octaveEffects: [cycOct] }), /Cycle detected/)

const cycPost = { post_effects: [], final_effects: [] }
cycPost.post_effects.push(cycPost)
await assert.rejects(() => multires(2, shape, { postEffects: [cycPost] }), /Cycle detected/)

const cycFinal = { post_effects: [], final_effects: [] }
cycFinal.final_effects.push(cycFinal)
await assert.rejects(() => multires(2, shape, { finalEffects: [cycFinal] }), /Cycle detected/)

// rgbToOklab, oklabToRgb, and YieldController null input guards
assert.throws(() => rgbToOklab(null), (err) => err instanceof TypeError && /Tensor/i.test(err.message))
assert.throws(() => oklabToRgb(null), (err) => err instanceof TypeError && /Tensor/i.test(err.message))
const yc = new YieldController(null)
assert.strictEqual(yc.yieldIntervalMs, 16)
assert.strictEqual(yc.yieldEveryNOps, 100)
assert.strictEqual(yc.enabled, true)

// _applyOctaveEffectOrPreset resolves camelCase effect names and thunk parameters before scaling displacement
const capturedCamelCalls = []
function captureCamelDisp(tensor, shape, time, speed, displacement = 0, scale = 1) {
  void shape; void time; void speed
  capturedCamelCalls.push([displacement, scale])
  return tensor
}
register('capture_camel_disp', captureCamelDisp, { displacement: 0, scale: 1 })
try {
  await multires(2, shape, {
    octaves: 2,
    seed: 1,
    speed: 4,
    hueRange: 3,
    octaveEffects: [
      Effect('captureCamelDisp', {
        displacement: (s) => s.speed,
        scale: (s) => s.hue_range,
      }),
    ],
  })
  assert.deepStrictEqual(capturedCamelCalls, [
    [2, 3],
    [1, 3],
  ])
} finally {
  delete EFFECTS.capture_camel_disp
  delete EFFECT_METADATA.capture_camel_disp
}


