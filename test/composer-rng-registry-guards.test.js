import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  Preset,
  render,
  gatherStageSnapshots,
  writeProgramUniforms,
} from '../js/noisemaker/composer.js'
import { register, EFFECTS, EFFECT_METADATA } from '../js/noisemaker/effectsRegistry.js'
import { uniform, choice, Random, setSeed } from '../js/noisemaker/rng.js'

test('rng.js guards sparse shape/choice arrays and rejects arrays in Random.object', () => {
  Array.prototype[0] = 99
  try {
    const sparseShape = new Array(1)
    assert.throws(() => uniform(sparseShape), TypeError)

    setSeed(1)
    const sparseArr = new Array(1)
    assert.equal(choice(sparseArr), undefined)
  } finally {
    delete Array.prototype[0]
  }

  const rng = new Random(1)
  assert.equal(rng.object([10, 20]), undefined)
  assert.equal(rng.object({ only: 7 }), 7)
})

test('choice uses the validated length for a single seeded draw', () => {
  let reads = 0
  const items = new Proxy(['only'], {
    get(target, key) {
      if (key === 'length') return ++reads === 1 ? 1 : 0
      return target[key]
    },
  })
  const rng = new Random(1)
  const control = new Random(1)
  assert.equal(rng.choice(items), control.choice(['only']))
  assert.equal(reads, 1)
  assert.equal(rng.random(), control.random())
})

test('uniform rejects a missing dimension when a shape getter shrinks the array', () => {
  const shape = [2, 3]
  Object.defineProperty(shape, 0, {
    get() {
      shape.length = 1
      return 2
    },
  })
  assert.throws(() => uniform(shape), TypeError)
})

test('effectsRegistry.js uses Function.prototype.toString so overridden fn.toString cannot bypass or break signature validation', () => {
  function invalidSignature(a, b) {
    return [a, b]
  }
  invalidSignature.toString = () => 'function(tensor, shape, time, speed) {}'
  assert.throws(() => register('spoofed_sig_test', invalidSignature, {}), Error)
  assert.equal(Object.hasOwn(EFFECTS, 'spoofed_sig_test'), false)

  function validNoToString(tensor, shape, time, speed) {
    return { tensor, shape, time, speed }
  }
  validNoToString.toString = null
  try {
    register('null_tostring_test', validNoToString, {})
    assert.equal(EFFECTS.null_tostring_test.func, validNoToString)
  } finally {
    delete EFFECTS.null_tostring_test
    delete EFFECT_METADATA.null_tostring_test
  }
})

test('composer.js ignores prototype-inherited preset metadata, debug, and render options and rejects array render opts', async () => {
  Object.prototype.layers = ['inherited_missing_layer']
  Object.prototype.debug = true
  Object.prototype.post = () => ['inherited_post']
  Object.prototype.unique = true
  Object.prototype.presets = { inherited: { generator: () => ({ freq: 2 }) } }
  try {
    const preset = new Preset('base', {
      base: { generator: () => ({ freq: 2 }) },
    })
    assert.equal(preset.debug, false)
    assert.deepEqual(preset.layers, [])
    assert.deepEqual(preset.post_effects, [])

    await assert.rejects(() => render('inherited', 0, {}), /not found/)
  } finally {
    delete Object.prototype.layers
    delete Object.prototype.debug
    delete Object.prototype.post
    delete Object.prototype.unique
    delete Object.prototype.presets
  }

  await assert.rejects(() => render('base', 0, []), TypeError)
})

test('composer.js guards sparse arrays in resolveValue, layers, metadata, gatherStageSnapshots, and writeProgramUniforms', () => {
  Array.prototype[0] = 42
  try {
    const sparseSetting = new Array(1)
    const sparseLayers = new Array(1)
    const sparsePost = new Array(1)
    const preset = new Preset('sparse_test', {
      sparse_test: {
        layers: () => sparseLayers,
        settings: () => ({ arr: sparseSetting }),
        generator: (s) => ({ arr: s.arr, freq: 2 }),
        post: () => sparsePost,
      },
    })
    assert.deepEqual(preset.layers, [])
    assert.deepEqual(preset.generator.arr, [undefined])
    assert.deepEqual(preset.post_effects, [])

    const sparseBucket = new Array(1)
    const snapshots = gatherStageSnapshots({
      generator: { arr: new Array(1) },
      post_effects: sparseBucket,
    })
    assert.equal(snapshots.length, 1)
    assert.deepEqual(snapshots[0].params.arr, [undefined])

    const buf = new ArrayBuffer(8)
    const view = new DataView(buf)
    const sparseFields = new Array(2)
    sparseFields[1] = { name: 'v', offset: 0, size: 4, components: 1, scalarType: 'u32', defaultValue: 7 }
    const sparseVal = new Array(1)
    const program = {
      stageCount: 1,
      getStageDescriptor: () => ({
        signature: 's0',
        gpuSupported: true,
        uniformLayout: { fields: sparseFields },
      }),
      getUniformBufferView: () => ({ view }),
    }
    const sparseStages = new Array(2)
    sparseStages[1] = { signature: 's0', params: { v: sparseVal } }
    writeProgramUniforms(program, sparseStages, 0)
    assert.equal(view.getUint32(0, true), 7, 'sparse uniform value hole must fall back to defaultValue instead of Array.prototype[0]')
  } finally {
    delete Array.prototype[0]
  }
})
