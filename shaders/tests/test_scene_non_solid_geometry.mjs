import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildPathFrames, samplePathAt } from '../src/scene/path-frame.js'
import {
  buildBillboardQuad, buildLineStripGeometry, buildRibbonGeometry, buildWireframeEdgesGeometry
} from '../src/geometry/non-solid.js'

const origin = [0, 0, 0]
const x = [1, 0, 0]
const along = [origin, x, [4, 0, 0]]

function vertex(buffer, i) {
  return Array.from(buffer.subarray(i * 3, i * 3 + 3))
}

function check(mesh, quads) {
  const { vertexCount, positions, normals, uvs } = mesh
  assert.equal(vertexCount, quads * 6)
  for (const [buffer, size] of [[positions, 3], [normals, 3], [uvs, 2]]) {
    assert.ok(buffer instanceof Float32Array)
    assert.equal(buffer.length, vertexCount * size)
    assert.ok(buffer.every(Number.isFinite))
  }
  assert.ok(uvs.every(v => v >= 0 && v <= 1))
  for (let i = 0; i < vertexCount; i++) {
    assert.ok(Math.abs(Math.hypot(...vertex(normals, i)) - 1) < 1e-6)
  }
}

test('billboard is centered in XY, facing +Z with upright UVs', () => {
  const mesh = buildBillboardQuad({ width: 4, height: 2 })
  check(mesh, 1)
  for (let i = 0; i < mesh.vertexCount; i++) {
    const [u, v] = mesh.uvs.subarray(i * 2, i * 2 + 2)
    assert.deepEqual(vertex(mesh.positions, i), [4 * u - 2, 2 * v - 1, 0])
    assert.deepEqual(vertex(mesh.normals, i), [0, 0, 1])
  }
  for (const i of [0, 3]) {
    const [a, b, c] = [i, i + 1, i + 2].map(n => vertex(mesh.positions, n))
    assert.ok((b[0] - a[0]) * (c[1] - a[1]) > (b[1] - a[1]) * (c[0] - a[0]))
  }
})

test('line and untwisted ribbon share full width and arc-length U across unequal spans', () => {
  const line = buildLineStripGeometry({ points: along, width: 2 })
  check(line, 2)
  assert.deepEqual(line, buildRibbonGeometry({ points: along, width: 2 }))
  for (let i = 0; i < line.vertexCount; i++) {
    const [px, py, pz] = vertex(line.positions, i)
    assert.equal(line.uvs[2 * i], px / 4)
    assert.equal(py, 2 * line.uvs[2 * i + 1] - 1)
    assert.equal(pz, 0)
  }
  assert.deepEqual(Array.from(line.uvs.filter((_, i) => i % 2 === 0)),
    [0, 0.25, 0.25, 0, 0.25, 0, 0.25, 1, 1, 0.25, 1, 0.25])
})

test('variable widths and twist use the path frame and preserve input', () => {
  const widths = new Float32Array([2, 4, 6])
  const mesh = buildRibbonGeometry({ points: along, widths, twist: Math.PI / 2 })
  check(mesh, 2)
  for (let i = 0; i < mesh.vertexCount; i++) {
    const [px, py, pz] = vertex(mesh.positions, i)
    const radius = px === 0 ? 1 : px === 1 ? 2 : 3
    const angle = px * Math.PI / 8
    const sign = mesh.uvs[i * 2 + 1] * 2 - 1
    assert.ok(Math.abs(py - sign * radius * Math.cos(angle)) < 1e-6)
    assert.ok(Math.abs(pz - sign * radius * Math.sin(angle)) < 1e-6)
  }
  assert.deepEqual(Array.from(widths), [2, 4, 6])
})

test('repeated points, reversals, vertical runs and empty paths stay finite', () => {
  for (const build of [buildLineStripGeometry, buildRibbonGeometry]) {
    for (const points of [[], [x], [x, x, x]]) check(build({ points, closed: true }), 0)
    assert.deepEqual(build({ points: [origin, origin, x, x] }), build({ points: [origin, x] }))
    const points = [origin, x, origin, [0, 0, 3], [0, 0, 1], [1e-9, 0, 3]]
    const result = build({ points, width: 0.5 })
    check(result, 5)
    assert.deepEqual(build({ points, width: 0.5 }), result)
    check(build({ points: [[-3e38, 0, 0], [3e38, 0, 0]], width: 1 }), 1)
  }
})

test('nonplanar loop closes both rails and normals with an explicit UV seam', () => {
  const points = [origin, x, [1, 2, -1], [-1, 1, 2], [-1, 0, 1]]
  for (const twist of [0, Math.PI / 3, 2 * Math.PI]) {
    const options = { points, width: 0.3, twist, closed: true }
    const mesh = buildRibbonGeometry(options)
    check(mesh, points.length)
    assert.deepEqual(mesh, buildRibbonGeometry({ ...options, points: [...points, origin] }))
    for (const buffer of [mesh.positions, mesh.normals]) {
      assert.deepEqual(vertex(buffer, 0), vertex(buffer, mesh.vertexCount - 5))
      assert.deepEqual(vertex(buffer, 5), vertex(buffer, mesh.vertexCount - 4))
    }
    for (let i = 0; i < mesh.vertexCount; i += 6) {
      assert.ok(mesh.uvs[i * 2] < mesh.uvs[i * 2 + 2])
      if (i) assert.equal(mesh.uvs[i * 2], mesh.uvs[(i - 5) * 2])
    }
    assert.equal(mesh.uvs[0], 0)
    assert.equal(mesh.uvs[(mesh.vertexCount - 5) * 2], 1)
  }
})

test('ribbon rails, normals and UVs use shared path frames at the original width indices', () => {
  const bend = [1, 2, -1]
  const cases = [
    { points: [origin, x, bend, [0, 3, 1]], indices: [0, 1, 2, 3], twist: Math.PI / 2 },
    { points: [origin, x, x, origin, [0, 0, 1]], indices: [0, 1, 3, 4], twist: 0 },
    { points: [origin, x, origin, [-47, 0, 0]], indices: [0, 1, 2, 3], twist: 0 },
    { points: [origin, x, bend, [-1, 1, 2], [-1, 0, 1], origin], indices: [0, 1, 2, 3, 4],
      closed: true, twist: 2 * Math.PI + 0.5 }
  ]
  for (const { points, indices, closed = false, twist } of cases) {
    const widths = points.map((_, i) => (i + 1) / 2)
    const path = buildPathFrames(points, { closed, twist })
    const mesh = buildRibbonGeometry({ points, closed, twist, widths })
    check(mesh, path.knots.length - 1)
    const length = path.knots.at(-1).distance
    for (let i = 0; i < mesh.vertexCount; i++) {
      const section = Math.floor(i / 6) + [0, 1, 1, 0, 1, 0][i % 6]
      const rail = [0, 0, 1, 0, 1, 1][i % 6]
      const frame = samplePathAt(path, path.knots[section].distance / length)
      const source = indices[section % indices.length]
      const offset = (rail - 0.5) * widths[source]
      const expected = points[source].map((v, k) => Math.fround(v + offset * frame.normal[k]))
      assert.deepEqual(vertex(mesh.positions, i), expected)
      assert.deepEqual(vertex(mesh.normals, i), [...frame.binormal])
      assert.equal(mesh.uvs[2 * i], frame.u)
      assert.equal(mesh.uvs[2 * i + 1], rail)
    }
  }
})

test('ribbons preserve individual sections when spans cannot share a Float32 arc table', () => {
  for (const xs of [[1e20, 0, 1], [0, 1e-45, 3e38, -3e38]]) {
    const points = xs.map(v => [v, 0, 0])
    const ribbon = buildRibbonGeometry({ points, width: 2 })
    check(ribbon, points.length - 1)
    for (let i = 0; i < points.length; i++) {
      const index = i === 0 ? 0 : (i - 1) * 6 + 1
      assert.equal(ribbon.positions[index * 3], Math.fround(xs[i]))
      const sign = Math.sign(i + 1 < xs.length ? xs[i + 1] - xs[i] : xs[i] - xs[i - 1])
      assert.equal(ribbon.normals[index * 3 + 2], sign * Math.sign(xs[1] - xs[0]))
    }
  }
})

test('wireframe emits a single quad per undirected edge even across seams', () => {
  const { positions } = buildBillboardQuad()
  const mesh = buildWireframeEdgesGeometry({ positions, width: 0.125 })
  check(mesh, 5)
  const duplicate = new Float32Array([...positions, ...positions, ...origin, ...origin, ...origin])
  assert.deepEqual(buildWireframeEdgesGeometry({ positions: duplicate, width: 0.125 }), mesh)
  check(buildWireframeEdgesGeometry({ positions: new Float32Array() }), 0)
})

test('sparse strips and triangles cannot inherit geometry or per-point widths', () => {
  function sparse(values, index) {
    const prototype = Object.create(Array.prototype)
    prototype[index] = values[index]
    delete values[index]
    return Object.setPrototypeOf(values, prototype)
  }
  assert.throws(() => buildLineStripGeometry({ points: sparse([origin, x], 1) }), /finite float32 XYZ/)
  assert.throws(() => buildRibbonGeometry({ points: [origin, sparse([...x], 0)] }), /finite float32 XYZ/)
  assert.throws(() => buildWireframeEdgesGeometry({ positions: sparse([0, 0, 0, 1, 0, 0, 0, 1, 0], 0) }), /finite float32 XYZ/)
  const ribbon = buildRibbonGeometry({ points: [origin, x], width: 2, widths: sparse([22, 4], 0) })
  assert.equal(ribbon.positions[1], -1)
  assert.equal(ribbon.positions[4], -2)
})

test('coordinates use float32 precision before deduplication and width expansion', () => {
  const points = [x, [1 + Number.EPSILON, 0, 0], [2, 0, 0]]
  const ribbon = buildRibbonGeometry({ points, widths: [2, 8, 4] })
  check(ribbon, 1)
  assert.equal(ribbon.positions[1], -1)
  assert.equal(ribbon.positions[4], -2)
  check(buildLineStripGeometry({ points: [[0, 3e38, 0], [1, 3e38, 0]], width: 2e38 }), 1)
  assert.throws(() => buildRibbonGeometry({ points: [origin, [NaN, 0, 0]] }), RangeError)
  assert.throws(() => buildLineStripGeometry({ points: [origin, [1e100, 1, 1]] }), RangeError)
  assert.throws(() => buildWireframeEdgesGeometry({ positions: [0, 0, 0] }), RangeError)
})
