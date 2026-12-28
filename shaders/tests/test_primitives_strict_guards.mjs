import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { Geometry } from '../src/geometry/geometry.js'
import {
  createMeshGeometry,
  createSphere,
  createCylinder,
  createTorus,
  createGrid,
  createCone,
  createCapsule,
  createIcosphere
} from '../src/geometry/primitives.js'

test('sparse indices stay invalid instead of selecting the first vertex', () => {
  const indices = [0, 1, 0]
  delete indices[1]
  const geometry = new Geometry({ positions: [1, 2, 3], indices })
  assert.deepEqual([...geometry.indices], [0, 0xffffffff, 0])
})

test('merging geometry keeps invalid indices outside all primitives', () => {
  const first = new Geometry({ positions: [1, 2, 3], indices: [0, 1, 0] })
  const second = new Geometry({ positions: [4, 5, 6], indices: [0, 0xffffffff, 0] })
  const merged = CanvasRenderer.prototype._mergeGeometries([first, second], Geometry)
  assert.deepEqual([...merged.indices], [0, 0xffffffff, 0, 1, 0xffffffff, 1])
  const packed = merged.toPackedTextures(6, 1)
  assert.deepEqual([...packed.positionData], [
    1, 2, 3, 1, 0, 0, 0, 0, 1, 2, 3, 1,
    4, 5, 6, 1, 0, 0, 0, 0, 4, 5, 6, 1
  ])
})

test('round primitive dimensions preserve winding and normals for either sign', () => {
  for (const [build, dims] of [
    [createCylinder, { radius: 1, height: 2 }],
    [createTorus, { radius: 1 }],
    [createCone, { radius: 1, height: 2 }],
    [createIcosphere, { radius: 1 }],
  ]) {
    const positive = build(dims)
    for (const key of Object.keys(dims)) {
      const negative = build({ ...dims, [key]: -dims[key] })
      assert.deepEqual(negative.positions, positive.positions, build.name + ' ' + key)
      assert.deepEqual(negative.normals, positive.normals, build.name + ' ' + key)
    }
  }
})

test('sphere and capsule radii preserve outward normals and total height for either sign', () => {
  for (const build of [createSphere, createCapsule]) {
    const options = { radius: 0.75, segments: 6, rings: 2, height: 2 }
    const positive = build(options)
    const negative = build({ ...options, radius: -options.radius })
    assert.deepEqual(negative.positions, positive.positions, build.name)
    assert.deepEqual(negative.normals, positive.normals, build.name)
  }
})

test('invalid indices cannot wrap or truncate to a valid vertex', () => {
  const indices = [NaN, Infinity, 2 ** 32, 0.8, -(2 ** 32), 0]
  for (const input of [indices, new Float64Array(indices)]) {
    const geometry = new Geometry({ positions: [2, 4, 6], indices: input })
    const { positionData } = geometry.toPackedTextures(indices.length, 1)
    assert.deepEqual([...positionData.slice(0, -4)], Array(20).fill(0))
    assert.deepEqual([...positionData.slice(-4)], [2, 4, 6, 1])
  }
})

test('extreme primitive dimensions keep finite Float32 positions and unit normals', () => {
  for (const build of [createSphere, createCylinder, createCapsule, createTorus, createCone, createIcosphere]) {
    for (const extent of [3e38, Number.MAX_VALUE]) {
      const mesh = build({ radius: extent, tube: extent, height: extent, segments: 5, tubeSegments: 4, rings: 2 })
      assert.ok(mesh.positions.every(Number.isFinite), build.name)
      assert.ok(mesh.indices.every(i => i < mesh.vertexCount))
      for (let i = 0; i < mesh.normals.length; i += 3) {
        assert.ok(Math.abs(Math.hypot(...mesh.normals.subarray(i, i + 3)) - 1) < 1e-5)
      }
    }
  }
})

test('createMeshGeometry validates loaded-mesh descriptors and vertexCount', () => {
  for (const bad of [null, undefined, 'mesh0', 42, []]) {
    assert.throws(
      () => createMeshGeometry('loaded', bad),
      /Loaded mesh requires/
    )
  }

  for (const bad of [
    {},
    { vertexCount: undefined },
    { vertexCount: 0 },
    { vertexCount: -3 },
    { vertexCount: NaN },
    { vertexCount: Infinity },
    { vertexCount: 3.5 },
    { vertexCount: '3' }
  ]) {
    assert.throws(
      () => createMeshGeometry('loaded', bad),
      RangeError
    )
  }

  const ok = createMeshGeometry('loaded', { vertexCount: 6 })
  assert.equal(ok.vertexCount, 6)
})

test('primitive builders clamp segment, ring, grid, and subdivision counts to safe upper bounds', () => {
  assert.equal(
    createIcosphere({ subdivisions: 7 }).indices.length,
    createIcosphere({ subdivisions: 6 }).indices.length
  )
  assert.equal(
    createSphere({ segments: 600 }).indices.length,
    createSphere({ segments: 512 }).indices.length
  )
  assert.equal(
    createCylinder({ segments: 600 }).indices.length,
    createCylinder({ segments: 512 }).indices.length
  )
  assert.equal(
    createCone({ segments: 600 }).indices.length,
    createCone({ segments: 512 }).indices.length
  )
  assert.equal(
    createTorus({ segments: 600, tubeSegments: 4 }).indices.length,
    createTorus({ segments: 512, tubeSegments: 4 }).indices.length
  )
  assert.equal(
    createTorus({ segments: 4, tubeSegments: 600 }).indices.length,
    createTorus({ segments: 4, tubeSegments: 512 }).indices.length
  )
  assert.equal(
    createCapsule({ segments: 600, rings: 2 }).indices.length,
    createCapsule({ segments: 512, rings: 2 }).indices.length
  )
  assert.equal(
    createCapsule({ segments: 4, rings: 300 }).indices.length,
    createCapsule({ segments: 4, rings: 256 }).indices.length
  )
  assert.equal(
    createGrid({ segX: 600, segY: 2 }).indices.length,
    createGrid({ segX: 512, segY: 2 }).indices.length
  )
  assert.equal(
    createGrid({ segX: 2, segY: 600 }).indices.length,
    createGrid({ segX: 2, segY: 512 }).indices.length
  )
})
