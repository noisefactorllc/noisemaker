import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { Geometry, packLoadedMesh } from '../src/geometry/geometry.js'
import { parseGLTF, parseGLB } from '../src/geometry/gltf-loader.js'
import { createMeshGeometry, isTwoSidedMesh } from '../src/geometry/primitives.js'
import { buildRibbonGeometry, buildBillboardQuad, buildWireframeEdgesGeometry } from '../src/geometry/non-solid.js'
import { marchingCubes } from '../src/geometry/procedural.js'

test('loaded counts and wireframe descriptors are read once', () => {
  let reads = 0
  const loaded = { get vertexCount() { return ++reads < 4 ? 3 : -1 } }
  const result = createMeshGeometry('loaded', loaded)
  assert.equal(result.vertexCount, 3)
  assert.equal(result.geo, loaded)
  assert.equal(reads, 1)
  let calls = 0
  assert.ok(isTwoSidedMesh({ get meshParams() { return ++calls === 1 ? { wireframe: 1 } : null } }))
  let methods = 0
  const mesh = {
    vertexCount: 3,
    wireframe: 1,
    get deindex() {
      methods++
      return function() {
        assert.equal(this, mesh)
        return { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }
      }
    }
  }
  assert.equal(createMeshGeometry('loaded', mesh).vertexCount, 18)
  assert.equal(methods, 1)
})

test('geometry bounds array copies and uses actual typed sizes', () => {
  const xyz = [0, 1, 2]
  Object.defineProperty(xyz, 0, { get() {
    Object.defineProperty(xyz, 3, { get() { throw new Error('outside initial length') } })
    return 0
  } })
  assert.deepEqual([...new Geometry({ positions: xyz }).positions], [0, 1, 2])
  const indices = new Int32Array([0, -1, 0])
  Object.defineProperty(indices, 'length', { value: 1 })
  const positions = new Float32Array([0, 1, 2])
  Object.defineProperty(positions, 'length', { value: 0 })
  const geo = new Geometry({ positions, indices })
  assert.equal(geo.vertexCount, 1)
  assert.equal(geo.triangleCount, 1)
  assert.equal(geo.normals.length, 3)
  assert.deepEqual([...geo.indices], [0, 0xffffffff, 0])
  assert.equal(geo.deindex().vertexCount, 3)
  assert.throws(() => new Geometry({ positions: runInNewContext('new DataView(new ArrayBuffer(4))') }), /numeric/)
})

test('strips and edge expansion keep their original limits and ignore inherited dimensions', () => {
  const points = [[0, 0, 0], [1, 0, 0]]
  Object.defineProperty(points, 0, { get() { points.push([2, 1, 0]); return [0, 0, 0] } })
  assert.equal(buildRibbonGeometry({ points }).vertexCount, 6)
  const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0]
  Object.defineProperty(positions, 0, { get() { positions.push(4); return 0 } })
  assert.equal(buildWireframeEdgesGeometry({ positions }).vertexCount, 18)
  assert.deepEqual(buildBillboardQuad(Object.create({ width: 5 })), buildBillboardQuad())
})

function model(accessor, indices) {
  const primitive = { attributes: { POSITION: 0 } }
  const accessors = [{ bufferView: 0, type: 'VEC3', count: 1, componentType: 5121, normalized: true }]
  if (accessor) accessors[0] = accessor
  if (indices) primitive.indices = accessors.push(indices) - 1
  return { bufferViews: [{ buffer: 0, byteLength: 3 }], accessors, meshes: [{ primitives: [primitive] }] }
}

test('glTF normalization and index validation use the decoded accessor metadata', () => {
  let reads = 0
  const json = model({
    bufferView: 0, type: 'VEC3', count: 1, normalized: true,
    get componentType() { return ++reads === 1 ? 5121 : 5123 }
  })
  const data = new Uint8Array([255, 0, 0])
  assert.equal(parseGLTF(json, data).meshes[0].positions[0], 1)
  assert.equal(reads, 1)
  let types = 0
  const bad = model(null, { count: 1, componentType: 5121, get type() { return ++types === 1 ? 'VEC3' : 'SCALAR' } })
  assert.throws(() => parseGLTF(bad, data), /SCALAR/)
})

test('glTF respects view bounds and snapshots the supplied buffer list', () => {
  const view = new Uint8Array([0, 0, 0, 255, 0, 0]).subarray(3)
  Object.defineProperty(view, 'byteOffset', { value: 0 })
  assert.equal(parseGLTF(model(), view).meshes[0].positions[0], 1)
  const buffers = [view]
  Object.defineProperty(buffers, 0, { get() { buffers.push({}); return view } })
  assert.equal(parseGLTF(model(), buffers).meshes.length, 1)
})

test('marching cubes uses exactly the own samples it checked', () => {
  const values = [-1, 1, 1, 1, 1, 1, 1, 1]
  let lengths = 0
  let reads = 0
  const field = {
    ...values,
    get length() { lengths++; return 8 },
    get 0() { return ++reads === 1 ? -1 : 1 }
  }
  const extract = input => marchingCubes(input, 2, 2, 2, 0)
  assert.equal(extract(field).vertexCount, 3)
  assert.deepEqual([lengths, reads], [1, 1])
  assert.throws(() => extract(Object.assign(Object.create({ length: 8 }), values)), /numeric/)
  assert.throws(() => extract(Object.defineProperty(new Float32Array([-1]), 'length', { value: 8 })), /length/)
  assert.throws(() => extract(runInNewContext('new BigInt64Array(8)')), /numeric/)
})

test('loaded packing validates dimensions and retains the exact data it checked', () => {
  const grid = new Float32Array(16)
  let reads = 0
  const mesh = { toPackedTextures() {
    return {
      vertexCount: 3,
      get positionData() { return ++reads === 1 ? grid : null },
      normalData: grid, uvData: grid
    }
  } }
  assert.throws(() => packLoadedMesh(mesh, 3, -2, -2), RangeError)
  assert.equal(packLoadedMesh(mesh, 3, 2, 2).positionData, grid)
  assert.equal(reads, 1)
  const tiny = Object.defineProperty(new Float32Array(1), 'length', { value: 16 })
  const bad = { toPackedTextures: () => ({ vertexCount: 3, positionData: tiny, normalData: grid, uvData: grid }) }
  assert.throws(() => packLoadedMesh(bad, 3, 2, 2), /Incomplete/)
})

test('GLB headers and chunks stay within a DataView with shadowed bounds', () => {
  const bytes = new Uint8Array(27)
  const view = new DataView(bytes.buffer, 3)
  for (const [i, v] of [0x46546c67, 2, 24, 4, 0x4e4f534a].entries()) view.setUint32(i * 4, v, true)
  bytes.set([123, 125, 32, 32], 23)
  Object.defineProperty(view, 'byteOffset', { value: 0 })
  assert.deepEqual(parseGLB(view).meshes, [])
  const short = new DataView(bytes.buffer, 3, 20)
  Object.defineProperty(short, 'byteLength', { value: 24 })
  assert.throws(() => parseGLB(short), /bounds/)
})

test('optional detached attributes retain zero padding and explicit null paths still fail', () => {
  for (const normals of [new Float32Array(3), new Float64Array(3)]) {
    structuredClone(normals.buffer, { transfer: [normals.buffer] })
    const geo = new Geometry({ positions: [0, 0, 0], normals })
    assert.deepEqual([...geo.normals], [0, 0, 0])
  }
  assert.throws(() => buildRibbonGeometry({ points: null }), TypeError)
  assert.throws(() => buildWireframeEdgesGeometry({ positions: null }), TypeError)
})

test('a missing buffer view fails before reading normalization', () => {
  const json = model({
    bufferView: 5, type: 'VEC3', count: 1, componentType: 5121,
    get normalized() { throw new Error('unexpected read') }
  })
  assert.throws(() => parseGLTF(json, []), /bufferView 5 not found/)
})

test('non-numeric views cannot masquerade as empty paths or triangle lists', () => {
  const views = [new DataView(new ArrayBuffer(36)), new BigInt64Array(9), runInNewContext('new BigUint64Array(9)')]
  for (const values of views) {
    assert.throws(() => buildWireframeEdgesGeometry({ positions: values }), RangeError)
    assert.throws(() => buildRibbonGeometry({ points: values }), RangeError)
  }
  assert.equal(buildWireframeEdgesGeometry({ positions: new Float32Array(0) }).vertexCount, 0)
})
