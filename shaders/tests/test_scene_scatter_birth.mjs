import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { MAX_INSTANCES_PER_SCENE } from '../src/rendering/mesh-instancing.js'
import { SimulationClock } from '../src/runtime/simulation-clock.js'
import { composeTransform } from '../src/scene/math.js'
import { scatterBirth, seedScatterField } from '../src/scene/scatter-birth.js'
import { scatterStream } from '../src/scene/scatter-stream.js'
import { createWeightedScatter, MAX_WEIGHT_CELLS, scatterWeighted } from '../src/scene/scatter-weighted.js'

const world = { space: 'world', boundary: 'open' }
const birth = options => scatterBirth({ ...world, ...options })
const point = (x, y, z = 0) => ({ position: [x, y, z] })
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' differs from ' + b)
const xyz = (v, i) => [...v.slice(3 * i, 3 * i + 3)]

test('birth channels and volume data preserve their element types across realms', () => {
  const original = birth({ source: [point(1, 2, 3)] })
  const previous = Object.fromEntries(Object.entries(original).map(([key, data]) =>
    [key, runInNewContext('new globalThis[type](data)', { type: data.constructor.name, data })]))
  const copy = birth({ previous })
  assert.deepEqual(copy, original)
  assert.notEqual(copy.position, previous.position)
  const birthOrdinal = runInNewContext('new Uint32Array([2])')
  assert.deepEqual([...birth({ birthOrdinal }).birthOrdinal], [2])
  const grid = { width: 2, height: 2, recipe: 'volume' }
  const data = runInNewContext('new Uint8Array([0, 0, 0, 1])')
  assert.deepEqual(seedScatterField({ ...grid, data }), seedScatterField({ ...grid, data: new Uint8Array(data) }))
  assert.throws(() => birth({ birthOrdinal: new Int32Array([2]) }), RangeError)
})

test('birth channels reject nonfinite state even with an overridden every method', () => {
  const previous = birth({ source: [point(1, 2, 3)] })
  previous.position[0] = NaN
  previous.position.every = () => true
  assert.throws(() => birth({ previous }), /Invalid previous birth channel position/)
})

test('birth point deposits reject missing entries after getter mutations', () => {
  const grid = { width: 2, height: 2, recipe: 'points' }
  const points = [[0, 0, 0], [1, 1, 0]]
  Object.defineProperty(points, 0, { get() { points.length = 1; return [0, 0, 0] } })
  assert.throws(() => seedScatterField({ ...grid, points }), /Missing deposit/)
  const coords = [0, 1, 0]
  Object.setPrototypeOf(coords, Object.create(Array.prototype, { 1: { value: 1 } }))
  Object.defineProperty(coords, 0, { get() { delete coords[1]; return 0 } })
  assert.throws(() => seedScatterField({ ...grid, points: [coords] }), /XYZ deposit/)
  assert.throws(() => birth({ source: [{ position: coords }] }), /XYZ sample/)
})

test('birth at a fractional lower edge stays on that side of the emitter', () => {
  const state = birth({ source: [point(0, -0.1)], extent: [1, 0.2, 1], boundary: 'wrap' })
  assert.deepEqual(xyz(state.position, 0), [0, Math.fround(-0.1), 0])
})

test('retained births use the same channels for defaults and copied state', () => {
  const original = birth({ source: [point(1, 2, 3)] })
  let ordinalReads = 0, lifeReads = 0, samples = 0
  const previous = {
    ...original,
    get birthOrdinal() { return ++ordinalReads === 1 ? original.birthOrdinal : new Uint32Array([1]) },
    get life() { return ++lifeReads === 1 ? original.life : new Float32Array([2]) }
  }
  const next = birth({ previous, source: () => { samples++; return point(9, 9, 9) } })
  assert.equal(samples, 0)
  assert.equal(ordinalReads, 1)
  assert.equal(lifeReads, 1)
  assert.deepEqual(next, original)
  assert.notEqual(next.birthOrdinal, original.birthOrdinal)
  assert.notEqual(next.life, original.life)
})

test('only a new birth samples a moving source and emitter, even after a solver moves a slot', () => {
  const samples = []
  const source = (slot, seed, ordinal) => {
    samples.push([slot, seed, ordinal])
    return point(slot + ordinal, 0)
  }
  const options = { source, count: 2, space: 'object', speed: 2, pivot: [1, 0, 0] }
  const emitter = x => composeTransform([x, 2, 3], [0, 0, 90], [2, 1, 1])
  const previous = birth({ ...options, emitterMatrix: emitter(10) })
  close(previous.position[0], 10)
  close(previous.position[1], 0)
  close(previous.velocity[1], -2)
  previous.position[0] = 7
  previous.age[0] = 0.25
  const before = structuredClone(previous)
  const moved = { ...options, previous, emitterMatrix: emitter(20) }
  assert.deepEqual(birth(moved), previous)
  const next = birth({ ...moved, birthOrdinal: new Uint32Array([0, 1]) })
  assert.deepEqual(samples.map(([slot, , ordinal]) => [slot, ordinal]), [[0, 0], [1, 0], [1, 1]])
  assert.notEqual(samples[1][1], samples[2][1])
  assert.deepEqual(xyz(next.position, 0), xyz(previous.position, 0))
  assert.equal(next.age[0], 0.25)
  close(next.position[3], 20)
  close(next.position[4], 4)
  close(next.velocity[4], 2)
  assert.deepEqual(previous, before)
  const rows = scatterStream({ ...world, owner: 'stream', source: next, previous }).instances
  assert.deepEqual(rows.map(row => row.continuous), [true, false])
  assert.deepEqual(rows[1].position, next.position.slice(3))
})

test('image boundaries map before pivot and extent, world input ignores emitter motion', () => {
  const source = [point(0, 0), point(1.25, -0.25)]
  const options = { space: 'image', source, extent: [4, 2, 0], pivot: [0, 0, 0] }
  const wrapped = birth({ ...options, boundary: 'wrap' })
  assert.deepEqual([...wrapped.position], [0, 0, 0, 1, 1.5, 0])
  const discarded = birth({ ...options, boundary: 'discard' })
  assert.deepEqual([...discarded.mask], [1, 0])
  assert.deepEqual([...discarded.life], [1, 0])
  const replaced = birth({ ...options, boundary: 'discard', previous: wrapped, birthOrdinal: 1 })
  assert.deepEqual(replaced, birth({ ...options, boundary: 'discard', birthOrdinal: 1 }))
  assert.deepEqual(xyz(replaced.position, 1), [0, 0, 0])
  const emitterMatrix = composeTransform([9, -2, 1], [0, 0, 0], [1, 1, 1])
  assert.deepEqual(birth({ source, emitterMatrix }), birth({ source }))
  const collapsed = birth({ count: 3, extent: [0, 0, 0], speed: 5, spread: 90 })
  assert.ok(collapsed.velocity.every(v => v === 0) && collapsed.position.every(v => v === 0))
})

test('physical vectors, inverse-transpose normals and zero directions stay distinct', () => {
  const emitterMatrix = composeTransform([7, 8, 9], [0, 0, 0], [2, 1, 3])
  const row = { ...point(1, 1), normal: [1, 1, 0], tangent: [1, 1, 0], field: [0, 0, -1] }
  const speed = Math.sqrt(5)
  const emit = direction => birth({ space: 'object', emitterMatrix, source: [row], direction, speed })
  for (const direction of ['radial', 'tangent']) assert.deepEqual([...emit(direction).velocity], [2, 1, 0])
  assert.deepEqual([...emit('normal').velocity], [1, 2, 0])
  close(emit('field').velocity[2], -speed)
  const zero = birth({ source: [{ ...row, field: [0, 0, 0] }], direction: 'field', speed, spread: 180 })
  assert.deepEqual([...zero.velocity], [0, 0, 0])
})

test('a source may reuse its vector buffer and a fractional pivot has zero radial speed', () => {
  const field = new Float32Array(3)
  const source = i => {
    field.fill(0)
    field[i] = 1
    return { ...point(0, 0), field }
  }
  const result = birth({ source, count: 3, direction: 'field', speed: 2 })
  assert.deepEqual([...result.velocity], [2, 0, 0, 0, 2, 0, 0, 0, 2])
  const pivot = [0.1, 0.3, -0.6]
  for (const space of ['world', 'object']) {
    const fixed = birth({ space, pivot, extent: [0, 0, 0], speed: 4 })
    assert.deepEqual([...fixed.velocity], [0, 0, 0])
  }
})

test('spread stays within the cone, with independent placement, velocity, phase and appearance', () => {
  const options = { seed: 43, occurrence: 5, count: 96, start: 'staggered', speed: 2, spread: 30, lifespan: 4 }
  const a = birth(options)
  assert.deepEqual(birth(options), a)
  assert.deepEqual(birth({ ...options, count: 2 }).position, a.position.slice(0, 6))
  const styled = birth({ ...options, appearanceSeed: 91 })
  assert.notDeepEqual(styled.appearanceSeed, a.appearanceSeed)
  for (const key of ['position', 'velocity', 'age', 'phase', 'life']) assert.deepEqual(styled[key], a[key])
  const straight = birth({ ...options, spread: 0 })
  assert.deepEqual(straight.position, a.position)
  assert.notDeepEqual(straight.velocity, a.velocity)
  assert.notDeepEqual(birth({ ...options, occurrence: 6 }).position, a.position)
  assert.notDeepEqual(birth({ ...options, birthOrdinal: 1 }).position, a.position)
  assert.ok(new Set(a.phase).size > 1)
  for (let i = 0; i < options.count; i++) {
    const v = xyz(a.velocity, i), axis = xyz(straight.velocity, i)
    close(Math.hypot(...v), 2)
    assert.ok(v.reduce((sum, x, j) => sum + x * axis[j], 0) / 4 >= Math.cos(Math.PI / 6) - 1e-6)
    assert.ok(a.phase[i] >= 0 && a.phase[i] < 1)
    close(a.age[i], 4 * a.phase[i])
  }
  const burst = birth({ ...options, start: 'burst', phase: 0.25 })
  assert.ok(burst.age.every(v => v === 1))
  assert.deepEqual(burst, birth({ ...options, start: 'burst', age: 1 }))
  assert.deepEqual(burst.position, a.position)
})

test('selective bursts from a moving emitter replay identically on the fixed grid', () => {
  function replay(fps) {
    const clock = new SimulationClock(1)
    let previous
    const trace = []
    for (let frame = 0; frame <= fps; frame++) {
      for (const step of clock.advance(frame % fps / fps).steps) {
        const emitterMatrix = composeTransform([step, 0, 1], [0, step, 0], [1, 1, 1])
        previous = birth({
          space: 'object', emitterMatrix, previous, count: 2, speed: 1, spread: 15,
          birthOrdinal: new Uint32Array([Math.floor(step / 7), Math.floor(step / 11)])
        })
        trace.push(Buffer.from(previous.position.buffer), Buffer.from(previous.velocity.buffer))
      }
    }
    return Buffer.concat(trace)
  }
  const reference = replay(60)
  assert.deepEqual(replay(24), reference)
  assert.deepEqual(replay(30), reference)
})

test('matched-mass field recipes report the occupied bounds and live volume they actually seed', () => {
  const shape = { width: 8, height: 6, depth: 4, mass: 3, seed: 2 }
  const data = new Float32Array(8 * 6 * 4)
  data[0] = 1
  data[17] = 3
  const before = data.slice()
  const cases = [
    { recipe: 'points', points: [[1, 2, 0], [1, 2, 0], [7, 5, 3]] },
    { recipe: 'bands', layers: 2 },
    { recipe: 'clusters', clusters: 3, count: 12 },
    { recipe: 'volume', data }
  ]
  for (const spec of cases) {
    const result = seedScatterField({ ...shape, ...spec })
    assert.deepEqual(result, seedScatterField({ ...shape, ...spec }))
    const { data, metrics } = result
    assert.ok(data instanceof Float32Array && data.every(x => Number.isFinite(x) && x >= 0))
    close(data.reduce((sum, v) => sum + v, 0), 3)
    close(metrics.mass, 3)
    const cells = [...data.keys()].filter(i => data[i] > 0)
    assert.equal(metrics.liveFraction, cells.length / data.length)
    const coords = cells.map(i => [i % 8, Math.floor(i / 8) % 6, Math.floor(i / 48)])
    for (const k of [0, 1, 2]) {
      assert.equal(metrics.bounds.min[k], Math.min(...coords.map(p => p[k])))
      assert.equal(metrics.bounds.max[k], Math.max(...coords.map(p => p[k])))
    }
    if (spec.recipe === 'points') assert.equal(data[17], 2)
    if (spec.recipe === 'bands') assert.equal(cells.length, 2 * 8 * 4)
    if (spec.recipe === 'clusters') assert.ok(cells.length > 1 && cells.length <= 12)
    if (spec.recipe === 'volume') assert.equal(data[17], 2.25)
    assert.ok(scatterWeighted({ source: result, mode: 'volume', count: 8 }).every(row => data[row.cell] > 0))
  }
  assert.deepEqual(data, before)
})

test('reject malformed streams, ambiguous starts and unbounded or unusable fields', () => {
  assert.throws(() => scatterBirth({ count: 1 }))
  for (const bad of [{ count: MAX_INSTANCES_PER_SCENE + 1 }, { source: Array(2) }, { direction: 'other' },
    { speed: -1 }, { spread: 181 }, { age: 1 }, { phase: -1 }, { phase: 0, age: 0 }, { lifespan: 0 },
    { start: 'staggered', phase: 0.5 }, { birthOrdinal: new Uint32Array(2), count: 1 },
    { previous: {} }, { seed: 0.5 }, { source: [point(NaN, 1)] }, { boundary: 'other' },
    { lifespan: 1e-45, phase: 0.9 }, { phase: null }]) {
    assert.throws(() => birth(bad))
  }
  const grid = { width: 2, height: 2, recipe: 'volume', data: new Float32Array([0, 0, 0, 1]) }
  for (const bad of [{ width: MAX_WEIGHT_CELLS }, { mass: -1 }, { data: new Float32Array(4) },
    { data: new Float32Array([1, 0, 0, NaN]) }, { data: [1, 0, 0, 0] }, { recipe: 'other' },
    { recipe: 'points', points: [[2, 0, 0]] }, { recipe: 'bands', layers: 3 }, { recipe: 'clusters', count: 0 }]) {
    assert.throws(() => seedScatterField({ ...grid, ...bad }))
  }
})

function withoutArrayMethods(run, iterator = false) {
  const proto = Array.prototype
  const fail = () => { throw new Error('inherited scatter operation') }
  const keys = ['map', 'some', 'every', 'includes', 'indexOf', 'slice', 'fill', 'filter', '0']
  if (iterator) keys.push(Symbol.iterator)
  const descriptors = keys.map(key => Object.getOwnPropertyDescriptor(proto, key))
  const length = proto.length
  try {
    for (let i = 0; i < keys.length; i++) {
      Object.defineProperty(proto, keys[i], keys[i] === '0'
        ? { configurable: true, get: fail, set: fail }
        : { configurable: true, value: fail })
    }
    return run()
  } finally {
    for (let i = 0; i < keys.length; i++) {
      if (descriptors[i]) Object.defineProperty(proto, keys[i], descriptors[i])
      else delete proto[keys[i]]
    }
    proto.length = length
  }
}

test('scatter stream compacts and reports dropped slots without inherited array operations', () => {
  const options = {
    source: { xyz0: new Float32Array([0.9, 0, 0, 1, 0, 0, 0, 0]) },
    previous: { xyz0: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]) },
    space: 'object', owner: 'emitter', boundary: 'wrap',
    emitterMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1]
  }
  const expected = scatterStream(options)
  assert.deepEqual(withoutArrayMethods(() => scatterStream(options)), expected)
  options.source.xyz0[3] = 0
  const empty = withoutArrayMethods(() => scatterStream(options), true)
  assert.deepEqual(empty.diagnostics, [{ severity: 'warning', code: 'dead', count: 2 }])
})

test('scatter birth and clustered seeding preserve draws without inherited array operations', () => {
  const options = { source: [point(1, 2, 3)], speed: 5, spread: 12, seed: 47 }
  const field = { recipe: 'clusters', width: 4, height: 3, clusters: 2, count: 8 }
  const expected = birth(options)
  const seeded = seedScatterField(field)
  assert.deepEqual(withoutArrayMethods(() => birth(options)), expected)
  assert.deepEqual(withoutArrayMethods(() => seedScatterField(field)), seeded)
})

test('weighted scatter reuses its distribution without inherited array operations', () => {
  const options = {
    source: { width: 2, height: 1, channels: 1, data: new Float32Array([1, 3]) },
    count: 3, mode: 'height', revision: 1, extent: new Float32Array([1, 1, 1])
  }
  const sample = createWeightedScatter({ maxRebuilds: 1 })
  const expected = sample(options)
  assert.deepEqual(withoutArrayMethods(() => sample(options)), expected)
  assert.deepEqual(withoutArrayMethods(() => scatterWeighted(options)), expected)
})
