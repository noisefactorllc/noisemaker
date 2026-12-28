import assert from 'node:assert/strict'
import test from 'node:test'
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
