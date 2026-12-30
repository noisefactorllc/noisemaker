import assert from 'node:assert/strict'
import { test } from 'node:test'

import { finiteVector, MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { mat4 } from '../src/scene/math.js'

function mockCamera() {
  return {
    getViewMatrix: () => mat4.create(),
    getProjectionMatrix: () => mat4.create(),
  }
}

function mockBoxNode(extra = {}) {
  return {
    id: 'box_0',
    meshType: 'box',
    meshParams: {},
    getWorldMatrix: () => mat4.create(),
    ...extra,
  }
}

test('mesh-renderer.js caches meshNodes.length and reads nodes/instances/materialId once', () => {
  const renderer = new MeshRenderer(null)
  const cam = mockCamera()

  // 1. Growing meshNodes during non-instanced buildMeshPasses stops at initial length and reads each slot once.
  const n0 = mockBoxNode({ id: 'first' })
  let n0Reads = 0
  const growingNodes = [n0]
  Object.defineProperty(growingNodes, 0, {
    enumerable: true,
    configurable: true,
    get() {
      n0Reads++
      if (growingNodes.length < 3) growingNodes.push(mockBoxNode({ id: 'extra' }))
      return n0
    },
  })
  const passes = renderer.buildMeshPasses(growingNodes, {}, cam, 320, 240)
  assert.equal(passes.length, 1)
  assert.equal(n0Reads, 1)

  // 2. countInstancedVertices caches meshNodes.length and reads node.instances once.
  let instReads = 0
  const instList = [{ worldMatrix: mat4.create() }]
  const instNode = mockBoxNode({
    id: 'inst_0',
    get instances() {
      instReads++
      return instReads === 1 ? instList : []
    },
  })
  const countNodes = [instNode]
  Object.defineProperty(countNodes, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (countNodes.length < 3) countNodes.push(mockBoxNode({ id: 'extra_inst', instances: instList }))
      return instNode
    },
  })
  const totalVerts = renderer.countInstancedVertices(countNodes)
  assert.equal(instReads, 1)
  assert.ok(totalVerts > 0)

  // countInstancedVertices reads instances.length only once (Proxy returning 1 then 0).
  let proxyLengthReads = 0
  const proxyInstances = new Proxy([{}], {
    get(target, prop, receiver) {
      if (prop === 'length') {
        proxyLengthReads++
        return proxyLengthReads === 1 ? 1 : 0
      }
      return Reflect.get(target, prop, receiver)
    },
  })
  const proxyVerts = MeshRenderer.prototype.countInstancedVertices.call(
    { _prepareGeometry: () => ({ handle: { vertexCount: 3 } }) },
    [{ instances: proxyInstances }]
  )
  assert.equal(proxyLengthReads, 1)
  assert.equal(proxyVerts, 3)

  // 3. Instanced buildMeshPasses reads meshNodes[i] and node.instances once (including forward pass ordering).
  let fwdInstReads = 0
  const fwdNode = mockBoxNode({
    id: 'fwd_inst',
    materialId: 'glass',
    get instances() {
      fwdInstReads++
      return fwdInstReads === 1 ? instList : null
    },
  })
  let fwdSlotReads = 0
  const fwdNodes = [fwdNode]
  Object.defineProperty(fwdNodes, 0, {
    enumerable: true,
    configurable: true,
    get() {
      fwdSlotReads++
      if (fwdNodes.length < 3) fwdNodes.push(mockBoxNode({ id: 'extra_fwd', materialId: 'glass' }))
      return fwdNode
    },
  })
  const glassMaterials = { glass: { blend: { mode: 'alpha', opacity: 0.5 }, baseColor: [1, 1, 1] } }
  const fwdPasses = renderer.buildMeshPasses(fwdNodes, glassMaterials, cam, 320, 240, { passId: 'scene_forward' })
  assert.equal(fwdSlotReads, 1)
  assert.equal(fwdInstReads, 1)
  assert.equal(fwdPasses.length, 1)

  // 4. resolveMaterial reads node.materialId once.
  let matIdReads = 0
  const matNode = {
    get materialId() {
      matIdReads++
      return matIdReads === 1 ? 'hero' : 'other'
    },
  }
  const resolved = renderer.resolveMaterial(matNode, {
    hero: { baseColor: [0.2, 0.4, 0.6] },
    other: { baseColor: [0.9, 0.9, 0.9] },
  })
  assert.equal(matIdReads, 1)
  assert.deepEqual(resolved.baseColor, [0.2, 0.4, 0.6])
})

test('mesh-renderer.js finiteVector snapshots elements once and serializeMeshParams caches array length & own enumerability', () => {
  // 1. finiteVector reads each element once and returns an immutable snapshot immune to subsequent getter flips.
  const reads = [0, 0, 0]
  const raw = [0.25, 0.5, 0.75]
  const flappyVec = new Array(3)
  for (let i = 0; i < 3; i++) {
    const v = raw[i]
    Object.defineProperty(flappyVec, i, {
      enumerable: true,
      configurable: true,
      get() {
        reads[i]++
        return reads[i] === 1 ? v : Number.NaN
      },
    })
  }
  const snap = finiteVector(flappyVec, 3, [1, 1, 1])
  assert.deepEqual(reads, [1, 1, 1])
  assert.deepEqual(snap, raw)
  // Reading snap again must not touch flappyVec or return NaN.
  assert.deepEqual([snap[0], snap[1], snap[2]], raw)
  assert.deepEqual(reads, [1, 1, 1])

  // 2. serializeMeshParams fallback (triggered by BigInt/circular value) caches array length and skips deleted keys with single read.
  const renderer = new MeshRenderer(null)
  let aReads = 0
  let bReads = 0
  const objA = { tag: 1n }
  Object.defineProperty(objA, 'a', {
    enumerable: true,
    configurable: true,
    get() {
      aReads++
      delete objA.b
      return 7
    },
  })
  Object.defineProperty(objA, 'b', {
    enumerable: true,
    configurable: true,
    get() {
      bReads++
      return 9
    },
  })
  const keyA = renderer._geometryKey('box', objA).key
  assert.equal(aReads, 1)
  assert.equal(bReads, 0)
  assert.equal(keyA.includes('"b"'), false)

  // Growing array inside serializeMeshParams stops at initial length.
  const arr = [1n]
  Object.defineProperty(arr, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (arr.length < 3) arr.push(99n)
      return 1n
    },
  })
  const keyArr = renderer._geometryKey('box', { tag: 1n, items: arr }).key
  assert.equal(keyArr.includes('99n'), false)

  // 3. _geometryKey for loaded meshes reads meshId, generation, and vertexCount once.
  let meshIdReads = 0
  let genReads = 0
  let vcReads = 0
  const loadedParams = {
    toPackedTextures() {},
    get meshId() {
      meshIdReads++
      return meshIdReads === 1 ? 'm1' : ''
    },
    get generation() {
      genReads++
      return genReads === 1 ? 2 : 0
    },
    get vertexCount() {
      vcReads++
      return vcReads === 1 ? 3 : 0
    },
  }
  const loadedKey = renderer._geometryKey('loaded', loadedParams)
  assert.equal(loadedKey.key, 'loaded\u0000m1\u00002')
  assert.equal(meshIdReads, 1)
  assert.equal(genReads, 1)
  assert.equal(vcReads, 1)
})
