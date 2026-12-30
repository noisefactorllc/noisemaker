import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { SimulationClock, STEPS_PER_SECOND } from '../src/runtime/simulation-clock.js'
import { REPLICATE_CURVES } from '../src/scene/replicate.js'
import { SceneSignalClock, StatefulSignalStore } from '../src/scene/stateful-signals.js'

function sequence(op, inputs, options = {}) {
  const store = new StatefulSignalStore()
  return inputs.map(fields => {
    store.step([{ _id: 'a', op, ...options, ...fields }])
    return store.get('a')
  })
}

test('interp eases clamped progress with the replication curves', () => {
  for (const [curve, ease] of Object.entries(REPLICATE_CURVES)) {
    const values = sequence('interp', [-1, 0.25, 2].map(t => ({ t })), { from: 1, to: 5, curve })
    assert.deepEqual(values, [1, 1 + 4 * ease(0.25), 5])
  }
  assert.throws(() => sequence('interp', [{ from: 0, to: 1, t: 0, curve: 'constructor' }]), /curve/)
})

test('smooth uses a time constant in seconds and zero tracks instantly', () => {
  const values = sequence('smooth', [{}, {}, { tau: 0 }], { input: 10, initial: 2, tau: 1 / STEPS_PER_SECOND })
  assert.ok(Math.abs(values[1] - (10 - 8 * Math.exp(-2))) < 1e-12)
  assert.equal(values[2], 10)
})

test('smooth retains the target and the decaying tail across large time steps', () => {
  const store = new StatefulSignalStore(1)
  const node = { op: 'smooth', initial: 1e20, input: 1 }
  store.step([{ ...node, _id: 'fast', tau: 0.001 }, { ...node, _id: 'tail', tau: 0.025 }])
  assert.equal(store.get('fast'), 1)
  assert.equal(store.get('tail'), 1 + 1e20 * Math.exp(-40))
})

test('sparse samples cannot commit an inherited signal or a partial tick', () => {
  const store = new StatefulSignalStore()
  const sample = { _id: 'a', op: 'counter', trigger: 0 }
  store.step([sample])
  const nodes = [{ ...sample, trigger: 1 }]
  nodes.length = 2
  Object.setPrototypeOf(nodes, Object.assign(Object.create(Array.prototype), { 1: { ...sample, _id: 'b' } }))
  assert.throws(() => store.step(nodes), TypeError)
  assert.equal(store.get('a'), 0)
  assert.equal(store.get('b'), undefined)
})

test('inertia preserves velocity between ticks and damps to the target', () => {
  const params = { input: 1, stiffness: 100, damping: 16 }
  const motion = sequence('inertia', Array(120).fill({}), params)
  assert.ok(motion[0] > 0 && motion[1] > 2 * motion[0])
  assert.ok(Math.abs(motion.at(-1) - 1) < 1e-5)
  assert.ok(motion.every(Number.isFinite))
  assert.deepEqual(sequence('inertia', [{ stiffness: 0 }], params), [0])
})

test('pulse detects the selected edge once per transition', () => {
  const samples = [0, 1, 1, 2, -1, 0].map(input => ({ input }))
  assert.deepEqual(sequence('pulse', samples), [0, 1, 0, 0, 0, 0])
  assert.deepEqual(sequence('pulse', samples, { edge: 'falling' }), [0, 0, 0, 0, 1, 0])
  assert.deepEqual(sequence('pulse', samples, { edge: 'change' }), [0, 1, 0, 1, 1, 1])
})

test('hold and counter latch on rising triggers, reset takes precedence and counts wrap inclusively', () => {
  const events = [0, 1, 1, 0, 1, 0, 1].map((trigger, input) => ({ trigger, input }))
  assert.deepEqual(sequence('hold', events, { initial: 9 }), [9, 1, 1, 1, 4, 4, 6])
  assert.deepEqual(sequence('counter', events, { min: 1, max: 3 }), [1, 2, 2, 2, 3, 3, 3])
  assert.deepEqual(sequence('counter', events, { min: 1, max: 3, wrap: true }), [1, 2, 2, 2, 3, 3, 1])
  assert.deepEqual(sequence('counter', events, { step: -1, max: 2, wrap: true }), [0, 2, 2, 2, 1, 1, 0])
  events[4].reset = true
  assert.deepEqual(sequence('counter', events), [0, 1, 1, 1, 0, 0, 1])
})

test('integrate accumulates seconds and supports one-sided clamping and signed, half-open wrap', () => {
  const samples = [1, 1, -3, 5].map(rate => ({ input: rate * STEPS_PER_SECOND }))
  assert.deepEqual(sequence('integrate', samples), [1, 2, -1, 4])
  assert.deepEqual(sequence('integrate', samples, { max: 1 }), [1, 1, -2, 1])
  assert.deepEqual(sequence('integrate', samples, { min: 0, max: 2, wrap: true }), [1, 0, 1, 0])
})

test('large signed wrap steps retain a nonzero lower bound', () => {
  for (const sign of [1, -1]) {
    const store = new StatefulSignalStore(1)
    store.step([{ _id: 'a', op: 'integrate', input: sign * 2 ** 60, min: -1, max: 2, wrap: true }])
    assert.equal(store.get('a'), sign)
  }
})

test('select keeps its original candidate count and rejects a removed slot', () => {
  const store = new StatefulSignalStore()
  const values = [1]
  Object.defineProperty(values, 0, { get() { values.push(9); return 4 } })
  const node = { _id: 'a', op: 'select', values, index: 1 }
  store.step([node])
  assert.equal(store.get('a'), 4)

  const shrinking = [1, 2]
  Object.defineProperty(shrinking, 0, { get() { shrinking.length = 1; return 8 } })
  assert.throws(() => store.step([{ ...node, values: shrinking, index: 0 }]), /Missing signal candidate/)
  assert.equal(store.get('a'), 4)
})

test('signal resolution cannot append a sibling or truncate a tick into a partial commit', () => {
  const store = new StatefulSignalStore(1)
  const first = { _id: 'a', op: 'integrate', input: 1 }
  const second = { ...first, _id: 'b' }
  const nodes = [first]
  store.step(nodes, node => {
    if (node === first) nodes.push(second)
    return node
  })
  assert.equal(store.get('b'), undefined)
  assert.throws(() => store.step(nodes, node => {
    nodes.length = 1
    return node
  }), /dense signal samples/)
  assert.equal(store.get('a'), 1)
})

test('signal advance samples only the initial own steps without invoking array iterators', () => {
  const store = new StatefulSignalStore()
  const steps = [3]
  const seen = []
  store.advance({ steps }, g => {
    if (g === 3) steps.push(4)
    seen.push(g)
    return []
  })
  assert.deepEqual(seen, [3])
  steps[Symbol.iterator] = () => assert.fail('unexpected iterator')
  store.advance({ steps }, g => { seen.push(g); return [] })
  assert.deepEqual(seen, [3, 3, 4])
  const sparse = new Array(1)
  Object.setPrototypeOf(sparse, { get 0() { assert.fail('inherited step') } })
  assert.throws(() => store.advance({ steps: sparse }, () => []), /dense signal steps/)
  assert.throws(() => store.advance(Object.create({ steps }), () => []), /signal steps/)
})

test('buffer views cannot supply signal samples or clock options across realms', () => {
  const store = new StatefulSignalStore()
  for (const view of [new Uint8Array(), vm.runInNewContext('new DataView(new ArrayBuffer(4))')]) {
    const sample = Object.assign(view, { _id: 'a', op: 'counter', trigger: 1, resetOnJump: true, steps: [0] })
    assert.throws(() => store.advance(view, () => []), /signal steps/)
    assert.throws(() => store.step([sample]), TypeError)
    const clock = new SceneSignalClock(1, view)
    const motion = () => [{ _id: 'a', op: 'integrate', input: 1 }]
    clock.advance(0, motion)
    const before = clock.get('a')
    assert.equal(clock.advance(0.9, motion).discontinuity, true)
    assert.equal(clock.get('a'), 2 * before)
  }
})

test('select clamps a discrete index into a finite candidate list', () => {
  assert.deepEqual(sequence('select', [-1, 1, 5].map(index => ({ index })), { values: [4, 2, 8] }), [4, 2, 8])
  assert.throws(() => sequence('select', [{ values: [], index: 0 }]))
  assert.throws(() => sequence('select', [{ values: Array(2), index: 0 }]))
})

test('updates preserve untouched siblings and reject malformed batches atomically', () => {
  const store = new StatefulSignalStore()
  const a = { op: 'integrate', _id: 'a', input: 60 }
  const b = { op: 'counter', _id: 'constructor', trigger: 1 }
  store.step([a, b])
  store.step([a])
  assert.equal(store.get('constructor'), 1)
  store.step([b, a])
  assert.equal(store.get('constructor'), 1)
  assert.throws(() => store.step([a, a]), /duplicate.*_id/i)
  for (const bad of [{}, { _id: '' }, { _id: '1x' }, Object.create(b)]) {
    assert.throws(() => store.step([a, bad]), /_id/)
  }
  assert.throws(() => store.step([a, { ...b, op: 'hold', input: 1 }]), /_id/)
  assert.throws(() => store.step([a, { ...b, trigger: NaN }]), /finite/)
  assert.equal(store.get('a'), 3)
  assert.equal(new StatefulSignalStore().get('a'), undefined)
  store.reset()
  assert.equal(store.get('constructor'), undefined)
})

test('rejects non-finite or invalid inputs and prevents Float32 overflow from poisoning state', () => {
  for (const bad of [NaN, Infinity, -Infinity, 1e80, null, '1']) {
    assert.throws(() => sequence('smooth', [{ input: bad, tau: 1 }]))
    assert.throws(() => sequence('counter', [{ trigger: bad }]))
    assert.throws(() => sequence('select', [{ index: 0, values: [1, bad] }]))
  }
  assert.throws(() => sequence('integrate', [{ input: 2e38, initial: 3.4e38 }]))
  assert.throws(() => sequence('integrate', [{ input: 0, wrap: true }]))
  assert.throws(() => sequence('inertia', [{ input: 1, stiffness: -1, damping: 1 }]))
  assert.throws(() => sequence('counter', [{ trigger: 1, step: 0.5 }]))
  assert.throws(() => sequence('pulse', [{ input: 1, edge: 'bad' }]))
  assert.throws(() => new StatefulSignalStore(0))
})

function trace(store, fps, seed) {
  const clock = new SimulationClock(1)
  store.reset()
  const bytes = []
  for (let frame = 0; frame <= 2 * fps; frame++) {
    const tick = clock.advance(frame % fps / fps)
    for (const g of tick.steps) {
      const t = clock.stepTime(g)
      const input = Math.sin(2 * Math.PI * t + seed)
      const trigger = input > 0 ? 1 : 0
      const nodes = [
        { _id: 'a', op: 'interp', from: -2, to: 3, t, curve: 'expOut' },
        { _id: 'b', op: 'smooth', input, tau: 0.2 },
        { _id: 'c', op: 'inertia', input, stiffness: 64, damping: 8 },
        { _id: 'd', op: 'pulse', input },
        { _id: 'e', op: 'hold', input, trigger },
        { _id: 'f', op: 'counter', trigger },
        { _id: 'g', op: 'integrate', input },
        { _id: 'h', op: 'select', values: [input, -input], index: trigger }
      ]
      store.step(nodes)
      const values = nodes.map(node => store.get(node._id))
      assert.ok(values.every(Number.isFinite))
      bytes.push(Buffer.from(new Float64Array(values).buffer))
    }
  }
  assert.equal(bytes.length, 2 * STEPS_PER_SECOND + 1)
  return Buffer.concat(bytes)
}

test('equal tick histories across loop wraps are byte-identical at 24, 30 and 60 fps', () => {
  const store = new StatefulSignalStore()
  const reference = trace(store, 60, 3)
  for (const fps of [24, 30, 60]) assert.deepEqual(trace(store, fps, 3), reference)
  assert.notDeepEqual(trace(store, 60, 4), reference)
})

test('non-integral loop durations use the supplied grid interval in seconds', () => {
  const duration = 0.123
  const clock = new SimulationClock(duration)
  const store = new StatefulSignalStore(duration * clock.stepSize)
  for (let i = 0; i < clock.stepsPerLoop; i++) {
    store.advance(clock.advance(clock.stepTime(i)), () => [{ _id: 'sum', op: 'integrate', input: 1 }])
  }
  assert.ok(Math.abs(store.get('sum') - duration) < 1e-12)
})

test('seek keeps state, redraw is inert, edits and discontinuities run exactly their clock steps', () => {
  const store = new StatefulSignalStore()
  const clock = new SimulationClock(1)
  const sample = g => [{ _id: 'total', op: 'integrate', input: (g + 1) * STEPS_PER_SECOND }]
  function render(t) {
    const tick = clock.advance(t)
    store.advance(tick, sample)
    return store.get('total')
  }
  assert.equal(render(0), 1)
  const past = render(2 / 60)
  assert.equal(past, 6)
  assert.equal(render(2 / 60), past)
  clock.seek(0.25)
  assert.equal(render(0.25), past)
  clock.markEdit()
  assert.equal(render(0.25), past + 17)
  assert.equal(render(0.25), past + 17)
  assert.equal(render(16 / 60), past + 34)
  assert.equal(render(0.9), past + 34 + 55)
  clock.reset()
  store.reset()
  render(0)
  assert.equal(render(2 / 60), past)
})

test('binding clocks sample each normalized grid phase across wraps at 24, 30 and 60 fps', () => {
  function replay(fps) {
    const clock = new SceneSignalClock(1)
    const trace = []
    const sample = phase => {
      assert.equal(phase, (trace.length / 3) % STEPS_PER_SECOND / STEPS_PER_SECOND)
      trace.push(phase, clock.get('sum') ?? 0, clock.get('spring') ?? 0)
      return [
        { _id: 'sum', op: 'integrate', input: phase },
        { _id: 'spring', op: 'inertia', input: phase, stiffness: 15, damping: 3 }
      ]
    }
    for (let i = 0; i <= 2 * fps; i++) clock.advance(i % fps / fps, sample)
    assert.equal(trace.length, 3 * (2 * STEPS_PER_SECOND + 1))
    assert.ok(clock.get('sum') > 0.9)
    trace.push(clock.get('sum'), clock.get('spring'))
    return Buffer.from(new Float64Array(trace).buffer)
  }
  const expected = replay(60)
  for (const fps of [24, 30]) assert.deepEqual(replay(fps), expected)
})

test('binding sets isolate state, skip paused redraws and seek, and reset clock and values together', () => {
  const a = new SceneSignalClock(), b = new SceneSignalClock()
  const sample = () => [{ _id: 'sum', op: 'integrate', input: STEPS_PER_SECOND }]
  const idle = () => assert.fail('unexpected signal sample')
  assert.equal(a.advance(0, sample).start, true)
  a.advance(2 / 600, sample)
  a.advance(2 / 600, idle)
  assert.equal(a.get('sum'), 3)
  assert.equal(b.get('sum'), undefined)
  b.advance(0, sample)
  a.seek(0.25)
  a.advance(0.25, idle)
  a.advance(151 / 600, sample)
  assert.equal(a.get('sum'), 4)
  assert.equal(a.advance(0.9, sample).discontinuity, true)
  assert.equal(a.get('sum'), 5)
  a.reset()
  assert.equal(a.get('sum'), undefined)
  assert.equal(a.advance(0.9, sample).start, true)
  assert.equal(a.get('sum'), 1)
  assert.equal(b.get('sum'), 1)
})

test('duration changes retain signals and use the new step duration even on the same grid', () => {
  const clock = new SceneSignalClock(0.123)
  const sample = () => [{ _id: 'sum', op: 'integrate', input: 1 }]
  clock.advance(0, sample)
  let expected = 0.123 / 7
  for (const [duration, steps] of [[0.12, 7], [0.25, 15]]) {
    clock.setLoopDuration(duration)
    const tick = clock.advance(0, () => assert.fail('expected seek'))
    assert.equal(tick.seek, true)
    assert.ok(Math.abs(clock.get('sum') - expected) < 1e-12)
    clock.advance(1 / steps, sample)
    expected += duration / steps
    assert.ok(Math.abs(clock.get('sum') - expected) < 1e-12)
  }
})

function motion(phase) {
  const trigger = Number(phase < 0.5)
  return [
    { _id: 'total', op: 'integrate', input: 1 },
    { _id: 'edge', op: 'pulse', input: trigger },
    { _id: 'count', op: 'counter', trigger },
    { _id: 'held', op: 'hold', input: phase, trigger },
    { _id: 'spring', op: 'inertia', input: phase, stiffness: 80, damping: 7 }
  ]
}

function values(clock) {
  return motion(0).map(({ _id }) => clock.get(_id))
}

test('a failed signal sample can retry the same phase without losing or duplicating ticks', () => {
  for (const phase of [1 / 60, 3 / 60, 0.8]) {
    const clock = new SceneSignalClock(1, { resetOnJump: true })
    const control = new SceneSignalClock(1, { resetOnJump: true })
    for (const c of [clock, control]) c.advance(0, motion)
    const before = values(clock)
    assert.throws(() => clock.advance(phase, time => {
      const nodes = motion(time)
      if (time >= phase) nodes[0].input = NaN
      return nodes
    }), /finite signal input/)
    assert.deepEqual(values(clock), before)
    assert.deepEqual(clock.advance(phase, motion), control.advance(phase, motion))
    assert.deepEqual(values(clock), values(control))
  }
})

test('restoring a capture preserves hidden signal state and the wrapped grid for subsequent steps', () => {
  const live = new SceneSignalClock(1), control = new SceneSignalClock(1)
  const compare = t => {
    assert.deepEqual(live.advance(t, motion), control.advance(t, motion))
    assert.deepEqual(values(live), values(control))
  }
  for (const t of [0.75, 0.95, 0, 0.1]) compare(t)
  const restore = live.keep()
  live.reset()
  live.setLoopDuration(0.123)
  live.advance(0.6, motion)
  restore()
  assert.deepEqual(values(live), values(control))
  for (const t of [0.1, 7 / 60, 0.5, 0.95, 0]) compare(t)
})

test('nested captures restore a pending duration seek and the original unstarted state', () => {
  const clock = new SceneSignalClock(1)
  const outer = clock.keep()
  clock.advance(0.2, motion)
  clock.setLoopDuration(0.123)
  const before = values(clock)
  const inner = clock.keep()
  clock.advance(0.8, motion)
  clock.advance(0, motion)
  clock.seek(0.5)
  inner()
  assert.deepEqual(values(clock), before)
  assert.equal(clock.advance(0, () => assert.fail('pending seek must not step')).seek, true)
  assert.deepEqual(clock.advance(1 / 7, motion).steps, [1])
  assert.ok(Math.abs(clock.get('total') - before[0] - 0.123 / 7) < 1e-12)
  outer()
  assert.equal(clock.get('total'), undefined)
  assert.equal(clock.advance(0.5, motion).start, true)
  assert.deepEqual(clock.advance(31 / 60, motion).steps, [31])
})
