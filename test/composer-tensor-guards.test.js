import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Effect, Preset, writeProgramUniforms } from '../js/noisemaker/composer.js'
import { Tensor } from '../js/noisemaker/tensor.js'

test('writeProgramUniforms ignores Object.prototype keys and skips out-of-bounds offsets without aborting subsequent writes', () => {
  const buf = new ArrayBuffer(8)
  const view = new DataView(buf)
  const program = {
    stageCount: 1,
    getStageDescriptor: () => ({
      signature: 's0',
      gpuSupported: true,
      uniformLayout: {
        fields: [
          { name: 'toString', offset: 0, size: 4, components: 1, bool: true, defaultValue: 0 },
          { name: 'oob', offset: 16, size: 4, components: 1, scalarType: 'u32', defaultValue: 99 },
          { name: 'neg', offset: -4, size: 8, components: 2, scalarType: 'u32', defaultValue: [88, 99] },
          { name: 'afterOob', offset: 4, size: 4, components: 1, scalarType: 'u32', defaultValue: 7 },
        ],
      },
      defaultParams: {},
    }),
    getUniformBufferView: () => ({ view }),
  }

  writeProgramUniforms(program, [{ signature: 's0', params: {} }], 0)
  assert.equal(view.getUint32(0, true), 0, 'neither prototype keys nor a vector starting before the buffer may change the first word')
  assert.equal(view.getUint32(4, true), 7, 'subsequent in-bounds field must still be written')
})

test('Preset rejects array definitions and _flattenLayerEntries handles cyclic layer arrays without stack overflow', () => {
  assert.throws(
    () => new Preset('badArr', { badArr: [] }),
    /should be an object, not "array"/,
  )

  const cyclicLayers = []
  cyclicLayers.push(cyclicLayers)
  const preset = new Preset('cyc', { cyc: { layers: () => cyclicLayers } })
  assert.deepEqual(preset.layers, [])
})

test('Effect checks Object.hasOwn on mapped params and toCamelKeys defines prototype keys safely', () => {
  const fn = Effect('invert', {})
  assert.equal(typeof fn, 'function')

  const protoSettings = JSON.parse('{"__proto__":{"polluted":true}}')
  const preset = new Preset('base', { base: { generator: (s) => ({ p: s._Proto__ }) } }, protoSettings)
  assert.equal(Object.hasOwn(preset.settings, '_Proto__'), true)
  assert.equal(preset.settings.polluted, undefined)
  assert.equal(({}).polluted, undefined)
})

test('Tensor.storageChannels guards non-finite inputs and Tensor constructor validates safe integer counts and rejects BigInt typed arrays', () => {
  assert.equal(Tensor.storageChannels(Number.NaN), 1)
  assert.equal(Tensor.storageChannels(Number.POSITIVE_INFINITY), 1)
  assert.equal(Tensor.storageChannels(3), 3)

  assert.throws(
    () => new Tensor(null, null, [1e8, 1e8, 1]),
    /safe integer/i,
  )
  assert.throws(
    () => new Tensor(null, new BigInt64Array(3), [1, 1, 3]),
    TypeError,
  )
  assert.throws(
    () => new Tensor(null, new BigUint64Array(3), [1, 1, 3]),
    TypeError,
  )
})
