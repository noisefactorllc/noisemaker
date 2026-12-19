import assert from 'node:assert/strict'
import test from 'node:test'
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
