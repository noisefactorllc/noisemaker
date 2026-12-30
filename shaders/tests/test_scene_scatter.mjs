import test from 'node:test'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import {
  scatterGrid, scatterCloud, scatterClusters, scatterRing, scatterSpiral,
  scatterPath, scatterBox, scatterSphere, scatterShell, scatterMeshSurface
} from '../src/scene/scatter.js'
import { buildPathFrames, samplePathAt } from '../src/scene/path-frame.js'
import { MAX_INSTANCES_PER_SCENE } from '../src/rendering/mesh-instancing.js'

const origin = [0, 0, 0]
const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0]
const xyz = samples => samples.map(s => Array.from(s.position))

test('scatter uses typed vector and mesh bounds without shadow properties', () => {
  const center = new Float32Array([1, 2, 3])
  const positions = new Float32Array(triangle)
  for (const data of [center, positions]) {
    Object.defineProperty(data, 'length', { get() { throw new Error('shadowed length') } })
  }
  assert.deepEqual(scatterBox({ center }), scatterBox({ center: [1, 2, 3] }))
  assert.deepEqual(scatterMeshSurface({ positions }), scatterMeshSurface({ positions: triangle }))
  structuredClone(positions.buffer, { transfer: [positions.buffer] })
  assert.throws(() => scatterMeshSurface({ positions }), TypeError)
})

test('buffer views do not supply scatter options', () => {
  const options = runInNewContext('new Uint8Array(3)')
  Object.defineProperty(options, 'count', { get() { throw new Error('view count') } })
  for (const scatter of [scatterBox, scatterRing, scatterSpiral]) {
    assert.deepEqual(scatter(options), scatter())
  }
})

test('scatter rejects a vector slot deleted by an earlier getter', () => {
  const center = [0, 1, 2]
  const proto = Object.create(Array.prototype)
  let inherited = 0
  Object.defineProperty(proto, 1, { get() { inherited++; return 1 } })
  Object.setPrototypeOf(center, proto)
  Object.defineProperty(center, 0, { get() { delete center[1]; return 0 } })
  assert.throws(() => scatterGrid({ center }), RangeError)
  assert.equal(inherited, 0)
})

test('surface scatter samples only the original triangle positions', () => {
  const positions = [...triangle]
  let reads = 0
  Object.defineProperty(positions, 0, { get() {
    reads++
    positions.push(10, 20, 30)
    return 0
  } })
  const actual = scatterMeshSurface({ positions, count: 3 })
  assert.deepEqual(actual, scatterMeshSurface({ positions: triangle, count: 3 }))
  assert.equal(reads, 1)
})

function check(samples, count) {
  assert.equal(samples.length, count)
  for (const [ordinal, sample] of samples.entries()) {
    assert.equal(sample.ordinal, ordinal)
    for (const key of ['position', 'tangent', 'normal', 'rotation', 'scale']) {
      const v = sample[key]
      assert.ok(v instanceof Float32Array && v.length === 3 && v.every(Number.isFinite), key)
    }
    const { tangent: t, normal: n } = sample
    assert.ok(Math.abs(Math.hypot(...t) - 1) < 1e-6)
    assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-6)
    assert.ok(Math.abs(t[0] * n[0] + t[1] * n[1] + t[2] * n[2]) < 1e-6)
  }
}

test('all formations reproduce independent placement and appearance draws', () => {
  const options = {
    seed: 13, count: 12, occurrence: 7, jitter: 0.6, points: [origin, [0, 0, 3]],
    positions: triangle, scaleVariation: 0.3, rotationVariation: 90
  }
  for (const sample of [scatterGrid, scatterCloud, scatterClusters, scatterRing, scatterSpiral,
    scatterPath, scatterBox, scatterSphere, scatterShell, scatterMeshSurface]) {
    const a = sample(options)
    check(a, 12)
    const b = sample({ ...options, appearanceSeed: 93, rotationSeed: 9 })
    assert.deepEqual(xyz(b), xyz(a))
    assert.notDeepEqual(b[0].scale, a[0].scale)
    assert.notDeepEqual(b[0].rotation, a[0].rotation)
    assert.deepEqual(sample(options), a)
    assert.throws(() => sample({ ...options, count: MAX_INSTANCES_PER_SCENE + 1 }), RangeError)
  }
  const box = scatterBox(options)
  const rotated = scatterBox({ ...options, rotationSeed: 9 })
  const scaled = scatterBox({ ...options, appearanceSeed: 93 })
  assert.deepEqual(rotated.map(s => s.scale), box.map(s => s.scale))
  assert.deepEqual(scaled.map(s => s.rotation), box.map(s => s.rotation))
  assert.notDeepEqual(xyz(scatterBox({ ...options, seed: 0 })), xyz(box))
  assert.notDeepEqual(xyz(scatterBox({ ...options, occurrence: 0 })), xyz(box))
  assert.deepEqual(scatterBox({ ...options, count: 3 }), box.slice(0, 3))
  assert.throws(() => scatterBox({ count: -1 }), RangeError)
  assert.throws(() => scatterBox({ count: 1.2 }), RangeError)
  assert.throws(() => scatterBox({ seed: NaN }), RangeError)
  assert.deepEqual(scatterBox({ count: 0 }), [])
})

test('zero jitter restores exact cell centers, collapsed axes stay fixed', () => {
  const options = { count: 4, cells: [2, 2, 1], extent: [8, 4, 0], center: [1, 0, 9], jitter: 0 }
  const centers = [[-1, -1, 9], [3, -1, 9], [-1, 1, 9], [3, 1, 9]]
  assert.deepEqual(xyz(scatterGrid(options)), centers)
  assert.deepEqual(xyz(scatterCloud(options)), centers)
  for (const [i, p] of xyz(scatterCloud({ ...options, jitter: 1 })).entries()) {
    assert.ok(Math.abs(p[0] - centers[i][0]) <= 2 && Math.abs(p[1] - centers[i][1]) <= 1)
    assert.equal(p[2], 9)
  }
  const cluster = { count: 24, clusters: 1, spread: 0, center: [2, 3, 4] }
  assert.deepEqual(xyz(scatterClusters(cluster)), Array(24).fill(cluster.center))
  assert.equal(new Set(xyz(scatterClusters({ ...cluster, clusters: 3 })).map(String)).size, 3)
  for (const sample of [scatterBox, scatterGrid, scatterClusters, scatterCloud]) {
    for (const [x, y, z] of xyz(sample({ count: 37, extent: [2, 0, 8] }))) {
      assert.ok(Math.abs(x) <= 1 && y === 0 && Math.abs(z) <= 4)
    }
  }
})

// Dvoretzky–Kiefer–Wolfowitz bound for the empirical CDF at fixed seed.
function uniformQuantiles(samples, cdf) {
  const sorted = samples.map(cdf).sort((a, b) => a - b)
  const bound = Math.sqrt(Math.log(2 / 1e-6) / (2 * sorted.length))
  sorted.forEach((v, i) => {
    assert.ok(v >= -1e-6 && v <= 1 + 1e-6)
    assert.ok(Math.abs(v - i / sorted.length) <= bound)
  })
}

test('annulus samples area uniformly, sphere and shell sample volume uniformly', () => {
  const options = { seed: 42, count: 4096, radius: 3 }
  uniformQuantiles(scatterRing({ ...options, innerRadius: 1 }), s => (Math.hypot(...s.position) ** 2 - 1) / 8)
  const sphere = scatterSphere(options)
  uniformQuantiles(sphere, s => (Math.hypot(...s.position) / 3) ** 3)
  uniformQuantiles(sphere, s => (s.normal[2] + 1) / 2)
  const shell = scatterShell({ ...options, thickness: 1, normalOffset: 0.25 })
  uniformQuantiles(shell, s => ((Math.hypot(...s.position) - 0.25) ** 3 - 8) / 19)
})

test('a full ring closes without a duplicate, an arc includes both endpoints', () => {
  const ring = xyz(scatterRing({ count: 8 }))
  for (let i = 0; i < ring.length; i++) {
    const next = ring[(i + 1) % ring.length]
    assert.ok(Math.abs(Math.hypot(...ring[i].map((v, k) => v - next[k])) - 2 * Math.sin(Math.PI / 8)) < 1e-6)
  }
  const arc = xyz(scatterRing({ count: 3, sweep: Math.PI }))
  assert.equal(arc[0][0], 1)
  assert.equal(arc[1][1], 1)
  assert.equal(arc[2][0], -1)
})

test('large phases preserve ring spacing and spiral orientation', () => {
  for (const phase of [2 ** 60, -(2 ** 60)]) {
    const ring = xyz(scatterRing({ count: 4, phase }))
    for (let i = 0; i < ring.length; i++) {
      const next = ring[(i + 1) % ring.length]
      assert.ok(Math.abs(Math.hypot(...ring[i].map((v, k) => v - next[k])) - Math.SQRT2) < 1e-6)
    }
    const end = xyz(scatterSpiral({ count: 2, turns: 0.25, phase }))[1]
    assert.ok(Math.abs(end[0] + Math.sin(phase)) < 1e-6)
    assert.ok(Math.abs(end[1] - Math.cos(phase)) < 1e-6)
  }
})

test('spiral follows arc length with pitch per revolution', () => {
  const spiral = scatterSpiral({ count: 129, radius: 2, turns: 2, pitch: 1 })
  check(spiral, 129)
  const p = xyz(spiral)
  assert.equal(p.at(-1)[2], 2)
  assert.ok(p[64][2] > 1)
  const lengths = p.slice(1).map((q, i) => Math.hypot(...q.map((v, k) => v - p[i][k])))
  assert.ok(Math.max(...lengths) / Math.min(...lengths) < 1.05)
  check(scatterSpiral({ count: 3, turns: 0, radius: 0 }), 3)
})

test('spirals approach uniform radial spacing as the sweep vanishes', () => {
  assert.equal(scatterSpiral({ count: 3, turns: Number.MIN_VALUE })[1].position[0], 0.5)
})

test('paths reject an inherited control point', () => {
  const points = [origin, [1, 1, 0], [2, 0, 0]]
  Object.setPrototypeOf(points, Object.assign(Object.create(Array.prototype), { 1: points[1] }))
  delete points[1]
  assert.throws(() => scatterPath({ points, count: 3 }), RangeError)
})

test('mesh surfaces reject an inherited vertex coordinate', () => {
  const positions = [...triangle]
  Object.setPrototypeOf(positions, Object.assign(Object.create(Array.prototype), { 3: positions[3] }))
  delete positions[3]
  assert.throws(() => scatterMeshSurface({ positions }), RangeError)
})

test('path samples by distance, including closed joins, cusps and repeated points', () => {
  const points = [origin, origin, [1, 0, 0], [1, 3, 0]]
  assert.deepEqual(xyz(scatterPath({ points, count: 3 })), [origin, [1, 1, 0], [1, 3, 0]])
  check(scatterPath({ points: [origin, [1, 0, 0], origin], count: 5 }), 5)
  check(scatterPath({ points: [origin, origin], count: 4 }), 4)
  const square = [origin, [1, 0, 0], [1, 1, 0], [0, 1, 0]]
  assert.deepEqual(xyz(scatterPath({ points: square, count: 4, closed: true })), square)
})

test('path scatter follows the ribbon frame through bends, reversals and closed seams', () => {
  const x = [1, 0, 0]
  for (const { points, closed = false } of [
    { points: [origin, x, x, [1, 0, 3], [1, 2, 3]] },
    { points: [origin, x, origin, [-2, 0, 0]] },
    { points: [origin, x, [2, 2, -1], [0, 3, 2], [-1, 0, 1], origin], closed: true }
  ]) {
    const path = buildPathFrames(points, { closed })
    const count = closed ? 32 : 33
    const samples = scatterPath({ points, closed, count })
    check(samples, count)
    for (const [i, sample] of samples.entries()) {
      const frame = samplePathAt(path, i / 32)
      assert.deepEqual(sample.position, frame.position)
      assert.deepEqual(sample.tangent, frame.tangent)
      assert.deepEqual(sample.normal, frame.normal)
    }
  }
})

test('path scatter preserves seeded jitter across the seam and the zero-length fallback', () => {
  const points = [origin, [2, 0, 0], [2, 2, 0], [0, 2, 0]]
  const options = { points, count: 4, seed: 13, occurrence: 7, jitter: 0.6 }
  const rest = [[2, 0.21717488765716553, 0], [1.8604881763458252, 2, 0], [0.3695433735847473, 2, 0]]
  assert.deepEqual(xyz(scatterPath(options)), [origin, ...rest])
  assert.deepEqual(xyz(scatterPath({ ...options, closed: true })), [[0, 0.36269739270210266, 0], ...rest])
  const point = [3, -2, 1]
  for (const path of [[], [point], [point, point]]) {
    const samples = scatterPath({ ...options, points: path, closed: true })
    check(samples, options.count)
    for (const sample of samples) {
      assert.deepEqual([...sample.position], path[0] ?? origin)
      assert.deepEqual([...sample.tangent], [1, 0, 0])
      assert.deepEqual([...sample.normal], [0, 0, 1])
    }
  }
})

test('mesh selection uses transformed area, skips degenerate faces and offsets along normals', () => {
  const yz = [4, 0, 0, 4, 1, 0, 4, 0, 1]
  const flat = Array(9).fill(99)
  const positions = new Float32Array([...flat, ...triangle, ...yz])
  const samples = scatterMeshSurface({ count: 4096, seed: 9, positions, meshScale: [3, 1, 1], normalOffset: 0.5 })
  let horizontal = 0
  for (const { position: [x, y, z] } of samples) {
    if (x === 12.5) assert.ok(y + z <= 1.000001)
    else {
      assert.equal(z, 0.5)
      assert.ok(x / 3 + y <= 1.000001)
      horizontal++
    }
  }
  assert.ok(Math.abs(horizontal / samples.length - 0.75) < 0.04)
  const diagnostics = []
  assert.deepEqual(scatterMeshSurface({ positions: flat, count: 5, diagnostics }), [])
  assert.match(diagnostics[0].message, /no positive-area faces/)
  assert.throws(() => scatterMeshSurface({ positions: [1, 2] }), RangeError)
})
