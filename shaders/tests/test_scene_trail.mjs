import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SimulationClock, STEPS_PER_SECOND } from '../src/runtime/simulation-clock.js'
import { MAX_INSTANCES_PER_SCENE } from '../src/rendering/mesh-instancing.js'
import { readTrailPoints, readTrailStroke, resetTrail, stepTrail } from '../src/scene/trail.js'

const dt = 1 / STEPS_PER_SECOND
const origin = [0, 0, 0]
const x = [1, 0, 0]
const xs = store => readTrailPoints(store, 'a').map(point => point.position[0])

test('trail history retains its samples and isolates resets when Map methods change', () => {
  const store = new Map()
  stepTrail(store, 'a', origin)
  stepTrail(store, 'b', x)
  const { get, has, set, delete: remove, clear } = Map.prototype
  let points, afterReset, remaining
  try {
    Map.prototype.get = Map.prototype.has = Map.prototype.set = Map.prototype.delete = Map.prototype.clear =
      () => { throw new Error('unexpected Map method') }
    stepTrail(store, 'a', x)
    stepTrail(store, 'a', null)
    points = readTrailPoints(store, 'a')
    resetTrail(store, 'a')
    afterReset = readTrailPoints(store, 'a')
    remaining = readTrailPoints(store, 'b')
    resetTrail(store)
  } finally {
    Object.assign(Map.prototype, { get, has, set, delete: remove, clear })
  }
  assert.deepEqual(points.map(p => p.position), [origin, x])
  assert.deepEqual(points.map(p => p.age), [2 * dt, dt])
  assert.deepEqual(afterReset, [])
  assert.deepEqual(remaining.map(p => p.position), [x])
  assert.equal(store.size, 0)
})

test('trail rejects a buffer view as settings before reading its properties', () => {
  const store = new Map()
  const view = new Uint8Array(1)
  Object.defineProperty(view, 'maxSamples', { get() { throw new Error('view capacity') } })
  assert.throws(() => stepTrail(store, 'a', [0, 0, 0], view), /Invalid trail settings/)
  assert.equal(store.size, 0)
})

test('stroke frames and knot selection share the same stored coordinates', () => {
  const store = new Map()
  stepTrail(store, 'a', origin)
  stepTrail(store, 'a', x)
  const position = [0, 0, 0]
  let reads = 0
  Object.defineProperty(position, 0, { get() { return ++reads === 1 ? 0 : 99 } })
  store.get('a').ring[0].position = position
  const stroke = readTrailStroke(store, 'a')
  assert.deepEqual(stroke.map(point => point.arcLength), [0, 1])
  assert.deepEqual(stroke[0].position, origin)
  assert.equal(reads, 1)
})

test('trail distance rejects missing and nonfinite stored coordinates before advancing', () => {
  const store = new Map()
  stepTrail(store, 'a', origin)
  const history = store.get('a')
  const proto = Object.create(Array.prototype)
  let reads = 0
  Object.defineProperty(proto, 1, { get() { reads++; return 10 } })
  history.ring[0].position = Object.setPrototypeOf([0, , 0], proto)
  const advance = () => stepTrail(store, 'a', origin, { minStepDistance: 1 })
  assert.throws(advance, TypeError)
  assert.equal(reads, 0)
  history.ring[0].position = [0, NaN, 0]
  assert.throws(advance, RangeError)
  assert.equal(store.get('a'), history)
  assert.equal(history.size, 1)
})

test('trail steps retain the checked sample across expiry and distance checks', () => {
  const store = new Map()
  stepTrail(store, 'a', origin)
  const { ring } = store.get('a')
  const sample = ring[0]
  let reads = 0
  Object.defineProperty(ring, 0, { configurable: true, get() {
    return ++reads === 1 ? sample : { tick: 0, position: x }
  } })
  stepTrail(store, 'a', x, { minStepDistance: 0.5, maxSamples: 2 })
  assert.equal(reads, 1)
  assert.deepEqual(xs(store), [0, 1])
})

test('a partial trail update ignores inherited settings on stored history', () => {
  const store = new Map()
  stepTrail(store, 'a', origin)
  const { config } = store.get('a')
  delete config.minStepDistance
  Object.setPrototypeOf(config, { minStepDistance: 5 })
  stepTrail(store, 'a', x)
  assert.deepEqual(xs(store), [0, 1])
})

test('trail readers compute every age with the same lifetime', () => {
  const store = new Map()
  stepTrail(store, 'a', origin)
  stepTrail(store, 'a', x)
  let reads = 0
  Object.defineProperty(store.get('a').config, 'lifetime', { get() { return ++reads === 1 ? 1 : 2 } })
  assert.deepEqual(readTrailPoints(store, 'a').map(point => point.age), [dt, 0])
  assert.equal(reads, 1)
})

test('trail readers take a single snapshot of the ring and its bounds', () => {
  const store = new Map()
  stepTrail(store, 'a', origin)
  stepTrail(store, 'a', x)
  const history = store.get('a')
  const { ring, head, size } = history
  let rings = 0, heads = 0, sizes = 0
  Object.defineProperties(history, {
    ring: { get() { rings++; return ring } },
    head: { get() { heads++; return head } },
    size: { get() { sizes++; return size } },
  })
  assert.deepEqual(xs(store), [0, 1])
  assert.deepEqual([rings, heads, sizes], [1, 1, 1])
})

test('trail readers reject missing samples without consulting inherited ring slots', () => {
  const store = new Map()
  stepTrail(store, 'a', origin)
  const { ring } = store.get('a')
  const proto = Object.create(Array.prototype)
  let reads = 0
  Object.defineProperty(proto, 0, { get() { reads++; return { tick: 0, position: x } } })
  Object.setPrototypeOf(ring, proto)
  delete ring[0]
  assert.throws(() => readTrailPoints(store, 'a'), TypeError)
  assert.equal(reads, 0)
})

test('points and stroke preserve every aged position, including stops and reversals', () => {
  const store = new Map()
  assert.deepEqual(readTrailStroke(store, 'a'), [])
  const positions = [origin, x, x, origin, [0, 1, 2], [0.1, 1.5, 0.9]]
  for (const p of positions) stepTrail(store, 'a', p, { width: [2, 0.5], opacity: [0.9, 0.1] })
  const points = readTrailPoints(store, 'a')
  const stroke = readTrailStroke(store, 'a')
  assert.equal(points.length, positions.length)
  assert.equal(stroke.length, points.length)
  for (const [i, point] of points.entries()) {
    assert.deepEqual(point.position, positions[i].map(Math.fround))
    for (const key of Object.keys(point)) assert.deepEqual(stroke[i][key], point[key])
    for (const axis of ['tangent', 'normal', 'binormal']) {
      assert.ok(Math.abs(Math.hypot(...stroke[i][axis]) - 1) < 1e-6)
    }
  }
  assert.equal(stroke[1].arcLength, stroke[2].arcLength)
  assert.equal(stroke[0].u, 0)
  assert.equal(stroke.at(-1).u, 1)
})

test('ring rollover and capacity edits retain the newest samples in chronological order', () => {
  const store = new Map()
  for (let i = 0; i < 14; i++) stepTrail(store, 'a', [i, 0, 0], { maxSamples: 4 })
  assert.deepEqual(xs(store), [10, 11, 12, 13])
  stepTrail(store, 'a', [14, 0, 0], { maxSamples: 2 })
  assert.deepEqual(xs(store), [13, 14])
  stepTrail(store, 'a', [15, 0, 0], { maxSamples: 5 })
  assert.deepEqual(xs(store), [13, 14, 15])
  stepTrail(store, 'a', x, { maxSamples: 1 })
  assert.deepEqual(xs(store), [1])
  assert.equal(readTrailStroke(store, 'a').length, 1)
})

test('distance filtering still ages the trail and lifetime includes its exact endpoint', () => {
  const store = new Map()
  const options = { lifetime: 2 * dt, minStepDistance: 1 }
  stepTrail(store, 'a', origin, options)
  stepTrail(store, 'a', [0.5, 0, 0], options)
  assert.deepEqual(xs(store), [0])
  stepTrail(store, 'a', x, options)
  assert.deepEqual(readTrailPoints(store, 'a').map(p => p.age), [1, 0])
  stepTrail(store, 'a', null, options)
  assert.deepEqual(xs(store), [1])
  stepTrail(store, 'a', null, options)
  stepTrail(store, 'a', null, options)
  assert.deepEqual(xs(store), [])
  stepTrail(store, 'a', x, options)
  assert.deepEqual(xs(store), [1])
})

test('lifetimes expressed as fixed steps include the final tick exactly', () => {
  for (const lifetime of [23 * dt, 23 / STEPS_PER_SECOND]) {
    const store = new Map()
    stepTrail(store, 'a', origin, { lifetime })
    for (let i = 0; i < 23; i++) stepTrail(store, 'a', null)
    assert.deepEqual(readTrailPoints(store, 'a').map(p => p.age), [1])
    stepTrail(store, 'a', null)
    assert.deepEqual(xs(store), [])
  }
})

test('width and opacity ease independently of normalized age and occlusion', () => {
  const store = new Map()
  const options = { lifetime: 2 * dt, curve: 'quadIn', opacity: [1, 0], width: [2, 6], occlusion: 'none' }
  for (let i = 0; i <= 2; i++) stepTrail(store, 'a', x, options)
  const points = readTrailPoints(store, 'a')
  assert.deepEqual(points.map(p => p.age), [1, 0.5, 0])
  assert.deepEqual(points.map(p => p.opacity), [0, 0.75, 1])
  assert.deepEqual(points.map(p => p.width), [6, 3, 2])
  assert.ok(points.every(p => p.occlusion === 'none'))
  assert.deepEqual(readTrailStroke(store, 'a').map(p => p.u), [0, 0, 0])
  stepTrail(store, 'a', x, { occlusion: 'depth' })
  assert.ok(readTrailPoints(store, 'a').every(p => p.occlusion === 'depth'))
  assert.deepEqual(readTrailPoints(store, 'a').map(p => p.width), [6, 3, 2])
})

test('reads are immutable and input changes, sibling ticks and resets are isolated', () => {
  const store = new Map()
  const position = new Float32Array(x)
  const width = [2, 3]
  stepTrail(store, 'constructor', position, { width })
  position[0] = 9
  width[0] = 8
  const before = readTrailPoints(store, 'constructor')
  assert.equal(before[0].position[0], 1)
  assert.equal(before[0].width, 2)
  assert.throws(() => { before[0].position[0] = 3 }, TypeError)
  assert.throws(() => { before[0].width = 0 }, TypeError)
  assert.throws(() => before.pop(), TypeError)
  assert.throws(() => { readTrailStroke(store, 'constructor')[0].normal[0] = 2 }, TypeError)
  stepTrail(store, 'a', origin)
  stepTrail(store, 'a', x)
  resetTrail(store, 'a')
  assert.deepEqual(xs(store), [])
  assert.deepEqual(readTrailPoints(store, 'constructor'), before)
  resetTrail(store)
  assert.deepEqual(readTrailPoints(store, 'constructor'), [])
  assert.equal(before.length, 1)
})

function replay(store, fps) {
  resetTrail(store)
  const clock = new SimulationClock(1)
  const bytes = []
  for (let frame = 0; frame <= 2 * fps; frame++) {
    const t = frame % fps / fps
    const tick = clock.advance(t)
    for (const g of tick.steps) {
      const phase = clock.stepTime(g)
      stepTrail(store, 'a', [phase, Math.sin(phase * Math.PI * 2), g], { maxSamples: 10, lifetime: 0.12 })
      const stroke = readTrailStroke(store, 'a')
      bytes.push(Buffer.from(Float32Array.from(stroke.flatMap(p =>
        [...p.position, ...p.tangent, ...p.normal, ...p.binormal, p.width, p.opacity])).buffer))
      bytes.push(Buffer.from(Float64Array.from(stroke, p => p.age).buffer))
    }
    const paused = readTrailPoints(store, 'a')
    assert.deepEqual(clock.advance(t).steps, [])
    readTrailStroke(store, 'a')
    assert.deepEqual(readTrailPoints(store, 'a'), paused)
  }
  assert.equal(clock.stepsSinceStart, 2 * STEPS_PER_SECOND + 1)
  return Buffer.concat(bytes)
}

test('fixed-step histories and inert redraws replay byte-for-byte across loops at 24, 30 and 60 fps', () => {
  const store = new Map()
  const reference = replay(store, 60)
  for (const fps of [24, 30, 60]) assert.deepEqual(replay(store, fps), reference)
})

test('distinct trail knots retain their own tangents at a shared normalized distance', () => {
  const store = new Map()
  const e = Number.EPSILON
  for (const p of [[1.75, 0, 0], origin, [e, 0, 0], [e, 1.25, 0]]) stepTrail(store, 'a', p)
  const [, cusp, turn] = readTrailStroke(store, 'a')
  assert.equal(cusp.u, turn.u)
  assert.deepEqual(cusp.tangent, x)
  const diagonal = Math.fround(Math.SQRT1_2)
  assert.deepEqual(turn.tangent, [diagonal, diagonal, 0])
})

test('trail reversal retains the outgoing frame when the knot distance rounds down', () => {
  const store = new Map()
  for (const position of [origin, x, origin, [-47, 0, 0]]) stepTrail(store, 'a', position)
  const knot = readTrailStroke(store, 'a')[1]
  assert.deepEqual(knot.position, x)
  assert.equal(knot.tangent[0], -1)
  assert.equal(knot.binormal[2], -1)
})

test('a step that makes the stroke unrepresentable leaves both views unchanged', () => {
  for (const [a, b, c] of [[0, 2e38, 0], [1e20, 0, 1]]) {
    const store = new Map()
    stepTrail(store, 'a', [a, 0, 0])
    stepTrail(store, 'a', [b, 0, 0])
    const before = readTrailStroke(store, 'a')
    assert.throws(() => stepTrail(store, 'a', [c, 0, 0]), RangeError)
    assert.deepEqual(readTrailStroke(store, 'a'), before)
    stepTrail(store, 'a', [c, 0, 0], { maxSamples: 2 })
    assert.deepEqual(xs(store), [Math.fround(b), c])
  }
})

test('malformed steps fail atomically, inherited options are ignored and sparse vectors rejected', () => {
  const store = new Map()
  stepTrail(store, 'a', x, Object.create({ width: [5, 7], maxSamples: 0, occlusion: 'none' }))
  const before = readTrailPoints(store, 'a')
  assert.equal(before[0].width, 1)
  assert.equal(before[0].occlusion, 'depth')
  for (const id of [undefined, 0, '', '1x', 'bad-id', '__proto__']) {
    assert.throws(() => stepTrail(store, id, x), /_id/)
  }
  for (const options of [{ lifetime: 0 }, { lifetime: Infinity }, { maxSamples: MAX_INSTANCES_PER_SCENE + 1 },
    { maxSamples: 1.5 }, { minStepDistance: -1 }, { opacity: [1, 2] }, { width: [NaN, 0] },
    { width: Array(2) }, { curve: 'constructor' }, { occlusion: 'invalid' }]) {
    assert.throws(() => stepTrail(store, 'a', origin, options))
  }
  for (const position of [undefined, [0], [1, 2, Infinity], [1, 2, 1e80], Array(3)]) {
    assert.throws(() => stepTrail(store, 'a', position))
  }
  assert.deepEqual(readTrailPoints(store, 'a'), before)
  stepTrail(store, 'a', x)
  assert.equal(readTrailPoints(store, 'a')[0].age, dt)
})
