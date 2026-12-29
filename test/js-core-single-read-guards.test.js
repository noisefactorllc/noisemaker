import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { YieldController } from '../js/noisemaker/asyncHelpers.js'
import { EFFECTS, EFFECT_METADATA, register } from '../js/noisemaker/effectsRegistry.js'
import { ValueMask } from '../js/noisemaker/constants.js'
import { maskValues } from '../js/noisemaker/masks.js'
import { random_member, setPresetsPath } from '../js/noisemaker/presets.js'
import { Tensor } from '../js/noisemaker/tensor.js'

test('YieldController ignores inherited options and reads each own option once', () => {
  const inherited = Object.create({
    yieldIntervalMs: 1,
    yieldEveryNOps: 1,
    enabled: false,
    progressCallback: () => {},
    totalSteps: 1,
  })
  const def = new YieldController(inherited)
  assert.equal(def.yieldIntervalMs, 16)
  assert.equal(def.yieldEveryNOps, 100)
  assert.equal(def.enabled, true)
  assert.equal(def.progressCallback, null)
  assert.equal(def.totalSteps, 100)

  let intervalReads = 0
  let opsReads = 0
  let enabledReads = 0
  let cbReads = 0
  let stepsReads = 0
  const cb = () => {}
  const yc = new YieldController({
    get yieldIntervalMs() {
      intervalReads += 1
      return intervalReads === 1 ? 32 : -1
    },
    get yieldEveryNOps() {
      opsReads += 1
      return opsReads === 1 ? 50 : -1
    },
    get enabled() {
      enabledReads += 1
      return enabledReads === 1 ? false : true
    },
    get progressCallback() {
      cbReads += 1
      return cbReads === 1 ? cb : null
    },
    get totalSteps() {
      stepsReads += 1
      return stepsReads === 1 ? 200 : -1
    },
  })
  assert.equal(yc.yieldIntervalMs, 32)
  assert.equal(yc.yieldEveryNOps, 50)
  assert.equal(yc.enabled, false)
  assert.equal(yc.progressCallback, cb)
  assert.equal(yc.totalSteps, 200)
  assert.equal(intervalReads, 1)
  assert.equal(opsReads, 1)
  assert.equal(enabledReads, 1)
  assert.equal(cbReads, 1)
  assert.equal(stepsReads, 1)
})

test('effectsRegistry.register reads default parameter getters once across EFFECTS and EFFECT_METADATA', () => {
  let gainReads = 0
  const name = '__probeSingleReadEffect__'
  function probe(tensor, shape, time, speed, gain = 1) {
    return [tensor, shape, time, speed, gain]
  }
  try {
    register(name, probe, {
      get gain() {
        gainReads += 1
        return gainReads === 1 ? 2.5 : 999
      },
    })
    assert.equal(gainReads, 1)
    assert.equal(EFFECT_METADATA[name].gain, 2.5)
    assert.equal(EFFECTS[name].gain, 2.5)
  } finally {
    delete EFFECTS[name]
    delete EFFECT_METADATA[name]
  }
})

test('masks.maskValues requires own options, snapshots glyphShape once, and rejects BigInt/detached uvNoise views', () => {
  const [normal] = maskValues(ValueMask.chess, [2, 2, 1], {})
  const [withInherited] = maskValues(ValueMask.chess, [2, 2, 1], Object.create({ inverse: true }))
  assert.deepEqual(Array.from(withInherited.read()), Array.from(normal.read()))

  let chReads = 0
  const shape = [2, 2, 1]
  Object.defineProperty(shape, 2, {
    enumerable: true,
    configurable: true,
    get() {
      chReads += 1
      return chReads === 1 ? 1 : -1
    },
  })
  const [shaped] = maskValues(ValueMask.chess, shape)
  assert.equal(chReads, 1)
  assert.deepEqual(shaped.shape, [2, 2, 1])

  assert.throws(
    () => maskValues(ValueMask.chess, [2, 2, 1], { uvNoise: [new BigInt64Array(1)] }),
    RangeError,
  )
  const detachedBuf = new ArrayBuffer(4)
  const detachedView = new Float32Array(detachedBuf)
  structuredClone(detachedBuf, { transfer: [detachedBuf] })
  assert.throws(
    () => maskValues(ValueMask.chess, [2, 2, 1], { uvNoise: [detachedView] }),
    RangeError,
  )
})

test('presets.random_member reads plain object properties once and setPresetsPath rejects NUL bytes', async () => {
  let aReads = 0
  let bReads = 0
  const obj = {
    get a() {
      aReads += 1
      return aReads === 1 ? 'alpha' : 'mutated-a'
    },
    get b() {
      bReads += 1
      return bReads === 1 ? 'beta' : 'mutated-b'
    },
  }
  const picked = random_member(obj)
  assert.ok(picked === 'alpha' || picked === 'beta')
  assert.equal(aReads, 1)
  assert.equal(bReads, 1)

  await assert.rejects(() => setPresetsPath('/tmp/bad\0presets.dsl'), TypeError)
})

test('Tensor rejects cross-realm BigInt typed arrays, cross-realm DataView, and detached Float32Array', () => {
  const crossBigInt = vm.runInNewContext('new BigInt64Array(4)')
  assert.throws(() => new Tensor(null, crossBigInt, [2, 2, 1]), TypeError)

  const crossDataView = vm.runInNewContext('new DataView(new ArrayBuffer(16))')
  assert.throws(() => new Tensor(null, crossDataView, [2, 2, 1]), /Tensor data must be null, Float32Array, or array-like/)

  const ab = new ArrayBuffer(16)
  const detached = new Float32Array(ab)
  structuredClone(ab, { transfer: [ab] })
  assert.throws(() => new Tensor(null, detached, [2, 2, 1]), TypeError)
})
