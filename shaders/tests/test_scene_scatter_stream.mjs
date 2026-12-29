import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  INSTANCE_FLOATS_PER_RECORD, MAX_INSTANCES_PER_SCENE, planInstancedBatches
} from '../src/rendering/mesh-instancing.js'
import { SimulationClock } from '../src/runtime/simulation-clock.js'
import { composeTransform } from '../src/scene/math.js'
import { scatterStream } from '../src/scene/scatter-stream.js'

const f = (...values) => new Float32Array(values)
const birth = (...values) => new Uint32Array(values)
const world = { space: 'world', owner: 'stream', boundary: 'open' }
const source = {
  xyz0: f(0, 0, 0, 3, 0.25, 0.75, 0, 2),
  vel0: f(0, 2, 0, 0.5, 0, 0, 4, 1),
  birthOrdinal: birth(7, 19)
}
const split = {
  position: f(0, 0, 0, 0.25, 0.75, 0), velocity: f(0, 2, 0, 0, 0, 4),
  life: f(3, 2), age: f(0.5, 1), birthOrdinal: birth(7, 19)
}
const read = (data, options = {}) => scatterStream({ ...world, source: data, ...options })
const single = (x, y, id = 0) => ({ position: f(x, y, 0), life: f(2), birthOrdinal: birth(id) })

function checkFrame(row) {
  const matrix = composeTransform(row.position, row.rotation, row.scale)
  assert.deepEqual(row.worldMatrix, matrix)
  assert.ok(matrix.every(Number.isFinite))
  for (const key of ['position', 'rotation', 'normal', 'tangent', 'scale']) {
    assert.ok(row[key] instanceof Float32Array && row[key].every(Number.isFinite))
  }
  for (const [start, axis] of [[0, row.tangent], [8, row.normal]]) {
    assert.ok(Math.abs(Math.hypot(...axis) - 1) < 1e-6)
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(matrix[start + i] / row.scale[start / 4] - axis[i]) < 2e-6)
  }
}

function pack(instances) {
  const parent = composeTransform([11, 12, 13], [0, 0, 90], [-1, 1, 1])
  const node = { id: 'particles', getWorldMatrix: () => parent }
  return planInstancedBatches([{ node, handle: { meshId: 'box', vertexCount: 36 }, material: {}, instances }])
}

test('the mesh packer uses live world frames and inverse-transpose normals across slot gaps', () => {
  const data = {
    xyz0: f(0, 0, 0, 1, 0, 0, 0, 0, 3, 2, 1, 1, 4, 5, 6, 1),
    vel0: f(1, 2, 3, 0, 0, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0),
    mask: new Uint8Array([1, 1, 1, 0])
  }
  for (const y of [3, -3]) {
    const { instances } = read(data, { scale: [2, y, 4], rotationVariation: 60 })
    const { packedData, draws, totalInstances } = pack(instances)
    assert.equal(totalInstances, 2)
    assert.deepEqual(instances.map(row => row.indexPath), [[0], [2]])
    assert.deepEqual(draws.map(draw => draw.cullMode), [y < 0 ? 'front' : 'back'])
    for (const [i, row] of instances.entries()) {
      checkFrame(row)
      const offset = i * INSTANCE_FLOATS_PER_RECORD
      assert.equal(row.negativeDeterminant, y < 0)
      assert.deepEqual(packedData.slice(offset, offset + 16), row.worldMatrix)
      assert.deepEqual(packedData.slice(offset + 16, offset + 32), row.normalMatrix)
      for (let j = 0; j < 3; j++) {
        assert.ok(Math.abs(row.normalMatrix[8 + j] * 4 - row.normal[j]) < 1e-6)
        assert.ok(Math.abs(row.worldMatrix[j] / 2 - row.tangent[j]) < 1e-6)
      }
    }
  }
})

test('compaction keeps the original motion slot and rebirth breaks its packed tangent', () => {
  const previous = { ...split, position: f(0, 0, 0, 0.25, 0, 0) }
  const data = { ...split, velocity: undefined, mask: new Uint8Array([0, 1]) }
  const live = read(data, { previous }).instances
  const reborn = read({ ...data, birthOrdinal: birth(7, 20) }, { previous }).instances
  assert.deepEqual(live[0].indexPath, [1])
  assert.deepEqual(reborn[0].indexPath, [1])
  assert.equal(live[0].continuous, true)
  assert.equal(reborn[0].continuous, false)
  assert.ok(pack(live).packedData[1] > 0.999999)
  assert.equal(pack(reborn).packedData[0], 1)
  assert.equal(pack(read({ ...data, life: f(0, 0) }).instances).totalInstances, 0)
  assert.throws(() => read(data, { scale: [1e-42, 1, 1] }), { code: 'ERR_SCENE_INSTANCE_TRANSFORM' })
})

test('packed and split channels agree and preserve live origin and z=0 slots', () => {
  const before = structuredClone(source)
  const result = read(source)
  assert.deepEqual(result, read(split))
  assert.deepEqual(result.aliveMask, new Uint8Array([1, 1]))
  assert.deepEqual(result.diagnostics, [])
  const [a, b] = result.instances
  assert.deepEqual([...a.position], [0, 0, 0])
  assert.deepEqual([...b.position], [0.25, 0.75, 0])
  assert.deepEqual([a.age, a.life, a.birthOrdinal, b.age, b.life, b.birthOrdinal], [0.5, 3, 7, 1, 2, 19])
  assert.deepEqual(a.tangent, f(0, 1, 0))
  assert.deepEqual(b.tangent, f(0, 0, 1))
  result.instances.forEach(checkFrame)
  a.position.fill(9)
  assert.deepEqual(source, before)
})

test('world positions ignore emitter motion, local positions and physical directions use the affine transform', () => {
  const emitterMatrix = composeTransform([5, 4, 3], [0, 0, 90], [2, 3, 4])
  assert.deepEqual(read(source, { emitterMatrix }), read(source))
  const local = read(source, { owner: 'emitter', space: 'object', pivot: [0.25, 0.75, 0], emitterMatrix })
  assert.deepEqual(local.instances[1].position, f(5, 4, 3))
  assert.ok(local.instances[0].tangent[0] < -0.999999)
  local.instances.forEach(checkFrame)
  const image = read(source, { space: 'image', pivot: [0.5, 0.5, 0], extent: [4, 2, 0] })
  assert.deepEqual(image.instances[1].position, f(-1, 0.5, 0))
  image.instances.forEach(checkFrame)
})

test('velocity-free tangents use consecutive positions, never controls, stale births or wrapped jumps', () => {
  const previous = single(0, 0, 3)
  const current = single(0, 0.25, 3)
  for (const velocity of [undefined, f(0, 0, 0)]) {
    const row = read({ ...current, velocity }, { previous }).instances[0]
    assert.deepEqual(row.tangent, f(0, 1, 0))
    assert.equal(row.continuous, true)
  }
  const controls = { xyz0: f(0, 0.25, 0, 2), vel0: f(0.7, 0.1, 0.3, -0.2), birthOrdinal: birth(3) }
  const [flow] = read(controls, { previous, velocityMode: 'controls' }).instances
  assert.deepEqual(flow.tangent, f(0, 1, 0))
  assert.equal(flow.age, 0)
  const [reborn] = read(single(0, 0.25, 4), { previous }).instances
  assert.equal(reborn.continuous, false)
  assert.deepEqual(reborn.tangent, f(1, 0, 0))
  const [wrapped] = read(single(0, -0.45), { previous: single(0, 0.45), boundary: 'wrap' }).instances
  assert.equal(wrapped.continuous, false)
  assert.deepEqual(wrapped.tangent, f(1, 0, 0))
  const [crossed] = read(single(0, 1.25), { previous: single(0, 0), boundary: 'wrap' }).instances
  assert.equal(crossed.continuous, false)
  assert.deepEqual(crossed.tangent, f(1, 0, 0))
  const [stationary] = read(previous, { previous, extent: [0, 0, 0], boundary: 'wrap' }).instances
  checkFrame(stationary)
})

test('a fractional lower edge is inside the stream and preserves motion', () => {
  const previous = single(0, -0.1)
  for (const boundary of ['wrap', 'discard']) {
    const options = { extent: [1, 0.2, 1], boundary }
    const edge = read(previous, options)
    assert.deepEqual(edge.diagnostics, [])
    assert.deepEqual(edge.instances[0].position, previous.position)
    const [upper] = read(single(0, 0.1), options).instances
    assert.deepEqual(upper.position, boundary === 'wrap' ? previous.position : f(0, 0.1, 0))
    const [next] = read(single(0, -0.09), { ...options, previous }).instances
    assert.equal(next.continuous, true)
    assert.deepEqual(next.tangent, f(0, 1, 0))
  }
})

test('the normal follows the stored Float32 rotation after many turns', () => {
  read(single(0, 0), { rotationVariation: 50000 }).instances.forEach(checkFrame)
})

test('birth streams use stable slot identity across compaction and independent appearance edits', () => {
  const options = { seed: 9, occurrence: 18, scaleVariation: 0.5, rotationVariation: 90 }
  const a = read(split, options)
  const b = read(split, { ...options, appearanceSeed: 77, rotationSeed: 10 })
  const compact = read({ ...split, life: f(0, 2) }, options)
  assert.deepEqual(compact.instances, a.instances.slice(1))
  assert.equal(compact.instances[0].ordinal, 1)
  for (const [i, row] of a.instances.entries()) {
    const other = b.instances[i]
    for (const name of ['position', 'age', 'life', 'birthOrdinal', 'tangent']) assert.deepEqual(row[name], other[name])
    assert.equal(row.seeds.placement, other.seeds.placement)
    assert.equal(row.seeds.velocity, other.seeds.velocity)
    assert.notEqual(row.seeds.appearance, other.seeds.appearance)
    assert.notDeepEqual(row.scale, other.scale)
    assert.notDeepEqual(row.rotation, other.rotation)
    checkFrame(row)
    checkFrame(other)
  }
  const respawn = read({ ...split, birthOrdinal: birth(8, 19) }, options)
  assert.notDeepEqual(respawn.instances[0].seeds, a.instances[0].seeds)
  assert.deepEqual(respawn.instances[1], a.instances[1])
  assert.notDeepEqual(read(split, { ...options, occurrence: 19 }).instances[0].seeds, a.instances[0].seeds)
})

test('inactive slots are skipped once with counts and cannot contaminate neighbors', () => {
  const data = {
    xyz0: f(0, 0, 0, 0, 0, 0, 0, -1, NaN, 1, 2, 1, 0, 0, 0, 1, 4, 0, 0, 1, 0, 0, 0, 1),
    mask: f(1, 1, 1, 0, 1, 1)
  }
  const { instances, diagnostics, aliveMask } = read(data, { boundary: 'discard' })
  assert.deepEqual([...aliveMask], [0, 0, 0, 0, 0, 1])
  assert.deepEqual(instances.map(row => row.ordinal), [5])
  assert.deepEqual(Object.fromEntries(diagnostics.map(d => [d.code, d.count])),
    { dead: 2, invalid: 1, masked: 1, outside: 1 })
  assert.equal(read({ ...source, mask: f(NaN, 2) }).instances.length, 0)
  assert.equal(read({ ...source, vel0: f(Infinity, 0, 0, 0, 0, 0, 0, NaN) }).instances.length, 0)
  assert.equal(read({ xyz0: f() }).instances.length, 0)
})

function replay(fps) {
  const clock = new SimulationClock(1)
  let previous
  const bytes = []
  for (let i = 0; i <= fps; i++) {
    for (const g of clock.advance(i % fps / fps).steps) {
      const data = single(Math.cos(g / 10), Math.sin(g / 10), Math.floor(g / 17))
      data.age = f(g % 17 / 60)
      const row = read(data, { previous, seed: 31, scaleVariation: 0.3, rotationVariation: 135 }).instances[0]
      checkFrame(row)
      bytes.push(Buffer.from(f(...row.position, ...row.rotation, ...row.tangent, ...row.normal, ...row.scale,
        row.age, row.life, row.birthOrdinal).buffer))
      previous = data
    }
  }
  assert.equal(bytes.length, 61)
  return Buffer.concat(bytes)
}

test('recorded birth and motion traces replay byte-identically at 24, 30 and 60 fps', () => {
  const baseline = replay(60)
  assert.deepEqual(replay(24), baseline)
  assert.deepEqual(replay(30), baseline)
})

test('declarations and stream buffers are validated before producing any records', () => {
  for (const bad of [Object.create(source), { xyz0: f(1, 2, 3) }, { ...source, vel0: f(1) },
    { ...source, position: split.position }, { ...split, age: f() }, { ...split, life: [1, 2] },
    { ...split, mask: new Uint8Array(1) }, { ...split, birthOrdinal: birth(3) },
    { xyz0: new Float32Array((MAX_INSTANCES_PER_SCENE + 1) * 4) }]) assert.throws(() => read(bad))
  for (const bad of [{ previous: single(1, 2) }, { owner: 'unknown' }, { space: 'unknown' },
    { boundary: 'unknown' }, { extent: [1, -1, 1] }, { pivot: Array(3) }, { seed: -1 },
    { occurrence: 1.2 }, { scaleVariation: 2 }, { velocityMode: 'bad' }, { emitterMatrix: f(1) }]) {
    assert.throws(() => read(source, bad))
  }
  assert.throws(() => scatterStream({ source }))
  assert.throws(() => scatterStream(Object.create({ ...world, source })))
  const inherited = Object.assign(Object.create({ scaleVariation: 2, seed: -1 }), { ...world, source })
  assert.deepEqual(scatterStream(inherited), read(source))
})
