import test from 'node:test'
import assert from 'node:assert/strict'
import { expandEcho } from '../src/scene/echo.js'
import { MAX_INSTANCES_PER_SCENE } from '../src/rendering/mesh-instancing.js'
import { REPLICATE_CURVES } from '../src/scene/replicate.js'

const options = { copies: 4, phase: 0.25, step: 0.125 }
const phases = opts => expandEcho(opts).map(e => e.phase)

function timeBinding() {
  const target = { _position: [41, 0, 0] }
  const descriptor = { type: 'SceneSignal', op: 'time', args: [] }
  return { target, channel: 'position', kind: 'transform', index: 0, descriptor }
}

test('buffer views do not supply echo options or bindings', () => {
  for (const key of ['copies', 'bindings']) {
    const view = new DataView(new ArrayBuffer(4))
    Object.defineProperty(view, key, { get() { throw new Error(key) } })
    assert.deepEqual(expandEcho(view), expandEcho())
  }
})

test('echo evaluates and restores the same binding target and descriptor', () => {
  const binding = timeBinding()
  const { target, descriptor } = binding
  const alternate = { _position: [55, 0, 0] }
  let targets = 0, descriptors = 0
  Object.defineProperties(binding, {
    target: { get() { return ++targets === 1 ? target : alternate } },
    descriptor: { get() { descriptors++; return descriptor } },
  })
  const records = expandEcho({ ...options, bindings: [binding] }, () => target._position)
  assert.deepEqual(records.map(r => r.values[0]), phases(options))
  assert.equal(target._position[0], 41)
  assert.equal(alternate._position[0], 55)
  assert.deepEqual([targets, descriptors], [1, 1])
})

test('echo writes and restores the same vector across shared bindings', () => {
  const binding = timeBinding()
  const first = [41, 0, 0], other = [55, 0, 0]
  let reads = 0
  binding.target = {
    get _position() { return ++reads === 1 ? first : other },
    _markDirty() { assert.equal(this, binding.target) },
  }
  const bindings = [binding, { ...binding, index: 1 }]
  const records = expandEcho({ ...options, bindings }, () => first)
  assert.deepEqual(records.map(r => [...r.values]), phases(options).map(t => [t, t, 0]))
  assert.deepEqual(first, [41, 0, 0])
  assert.deepEqual(other, [55, 0, 0])
  assert.equal(reads, 1)
})

test('echo validates the signal type it evaluates for every copy', () => {
  const binding = timeBinding()
  let reads = 0
  Object.defineProperty(binding.descriptor, 'type', { get() { return ++reads === 1 ? 'SceneSignal' : 'Audio' } })
  const records = expandEcho({ ...options, bindings: [binding] }, () => binding.target._position)
  assert.deepEqual(records.map(r => r.values[0]), phases(options))
  assert.equal(reads, 1)
})

test('echo uses the intrinsic length of captured typed vectors', () => {
  const values = new Float32Array([4, 5])
  Object.defineProperty(values, 'length', { get() { throw Error('shadow length') } })
  const [frame] = expandEcho({ opacity: values.map(() => 1) }, () => values)
  assert.deepEqual(Array.from(frame.values), [4, 5])
})

test('order affects only draw sequence, including across a wrap', () => {
  const oldest = expandEcho({ ...options, order: 'oldestFirst' })
  const newest = expandEcho({ ...options, order: 'newestFirst' })
  assert.deepEqual(oldest.map(e => e.ordinal), [3, 2, 1, 0])
  assert.deepEqual(oldest.map(e => e.phase), [0.875, 0, 0.125, 0.25])
  assert.deepEqual(newest, oldest.toReversed())
  assert.deepEqual(phases({ ...options, boundary: 'clamp' }), [0, 0, 0.125, 0.25])
  assert.deepEqual(phases({ copies: 4, phase: 0.25, span: 0.375 }), phases(options))
})

test('unwrapped current endpoints remain distinguishable while periodic histories agree', () => {
  const start = phases({ ...options, phase: 0 })
  const end = phases({ ...options, phase: 1 })
  assert.deepEqual(start, [0.625, 0.75, 0.875, 0])
  assert.deepEqual(end, [0.625, 0.75, 0.875, 1])
  const periodic = t => Math.cos(2 * Math.PI * t)
  assert.deepEqual(start.map(periodic), end.map(periodic))
  assert.deepEqual(phases({ ...options, phase: 0, boundary: 'clamp' }), [0, 0, 0, 0])
  assert.deepEqual(phases({ ...options, phase: 1, step: 0 }), [1, 1, 1, 1])
  assert.deepEqual(phases({ ...options, phase: 0.3, step: 0.1 }), [0, 0.1, 0.2, 0.3].map(Math.fround))
})

test('large fractional steps wrap before the copy ordinal loses precision', () => {
  const opts = { copies: 4, phase: 0.25, step: 2 ** 51 + 0.5 }
  assert.deepEqual(phases(opts), [0.75, 0.25, 0.75, 0.25])
  assert.deepEqual(phases({ ...opts, boundary: 'clamp' }), [0, 0, 0, 0.25])
  assert.deepEqual(phases({ copies: 2, phase: 1, step: 2 ** 52 }), [0, 1])
})

test('large spans retain fractional delays between whole-loop endpoints', () => {
  const opts = { copies: 4, phase: 0.25, span: 2 ** 53 }
  assert.deepEqual(phases(opts), [0.25, 11 / 12, 7 / 12, 0.25].map(Math.fround))
  assert.deepEqual(phases({ ...opts, boundary: 'clamp' }), [0, 0, 0, 0.25])
  assert.deepEqual(phases({ ...opts, copies: 1 }), [0.25])
})

test('whole-loop delays preserve fractional phase and decimal steps land on the seam', () => {
  for (const delay of [{ step: 2 ** 53 }, { span: 2 ** 53 }]) {
    const opts = { copies: 2, phase: 0.25, ...delay }
    assert.deepEqual(phases(opts), [0.25, 0.25])
    assert.deepEqual(phases({ ...opts, boundary: 'clamp' }), [0, 0.25])
  }
  assert.equal(phases({ copies: 4, phase: 0.9, step: 0.3 })[0], 0)
})

test('each decay uses copy age and the canonical replication curves', () => {
  for (const [curve, ease] of Object.entries(REPLICATE_CURVES)) {
    const samples = expandEcho({ ...options, curve, scale: [1, 0.25], opacity: [1, 0] })
    for (const { ordinal, opacity, scale } of samples) {
      const t = ease(ordinal / 3)
      assert.equal(scale, Math.fround(1 - 0.75 * t))
      assert.equal(opacity, Math.fround(1 - t))
    }
  }
  const [one] = expandEcho({ copies: 1, phase: 0.375, span: 0.5 })
  assert.deepEqual([one.ordinal, one.phase, one.scale, one.opacity], [0, 0.375, 1, 1])
})

test('seeks capture independent binding values without leaving the scene at a past time', () => {
  const binding = timeBinding()
  const read = () => binding.target._position
  const sample = phase => expandEcho({ ...options, phase, bindings: [binding] }, read)
  const reference = sample(0.125)
  for (const e of reference) {
    assert.ok(e.values instanceof Float32Array)
    assert.equal(e.values[0], e.phase)
  }
  const bytes = frame => frame.map(e => new Uint8Array(e.values.buffer))
  for (const phase of [1, 0.96875, 0, 0.125, 0.3, 0.5]) {
    sample(phase)
    assert.deepEqual(bytes(sample(0.125)), bytes(reference))
    assert.equal(read()[0], 41)
  }
  assert.throws(() => expandEcho({ ...options, bindings: [binding] }, () => [Infinity]), RangeError)
  assert.equal(read()[0], 41)
  assert.throws(() => expandEcho({ ...options, bindings: [binding] }, () => { throw Error('sample failed') }), /sample failed/)
  assert.equal(read()[0], 41)
})

test('echo rejects inherited decay, binding and capture entries and restores live values', () => {
  const sparse = Object.setPrototypeOf([1, ,], Object.create(Array.prototype, {
    1: { get() { throw new Error('read an inherited entry') } }
  }))
  for (const name of ['scale', 'opacity']) {
    assert.throws(() => expandEcho({ [name]: sparse }), RangeError)
  }
  const binding = timeBinding()
  assert.throws(() => expandEcho({ ...options, bindings: [binding] }, () => sparse), RangeError)
  assert.equal(binding.target._position[0], 41)
  sparse[0] = binding
  assert.throws(() => expandEcho({ bindings: sparse }, () => [0]), TypeError)
  const pair = new Float32Array([1, 0.25])
  const [oldest] = expandEcho({ ...options, scale: pair }, () => pair)
  assert.equal(oldest.scale, 0.25)
  assert.deepEqual(oldest.values, pair)
  assert.notEqual(oldest.values, pair)
})

test('invalid copies, time, decay, stateful inputs and ambiguous intervals are rejected', () => {
  for (const input of [
    { copies: 0 }, { copies: 1.5 }, { copies: MAX_INSTANCES_PER_SCENE + 1 },
    { phase: NaN }, { step: -1 }, { step: 1, span: 1 }, { span: -1 }, { span: Infinity },
    { boundary: 'mirror' }, { order: 'reverse' }, { curve: 'toString' },
    { opacity: [1, -0.1] }, { opacity: [1.1, 0] }, { scale: [1, 1e100] }, { scale: [1] }
  ]) assert.throws(() => expandEcho(input), RangeError)
  for (const type of ['Audio', 'Midi']) {
    const binding = { ...timeBinding(), descriptor: { type } }
    assert.throws(() => expandEcho({ ...options, bindings: [binding] }, () => [1]), /deterministic/)
  }
})
