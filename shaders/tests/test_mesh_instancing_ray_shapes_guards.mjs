import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import {
  composeWorldMatrix,
  determinant3x3,
  faceBillboard,
  instancedDraws,
  planInstancedBatches,
  SceneInstancingError,
  validateInstanceTransform
} from '../src/rendering/mesh-instancing.js'
import { rayShapeOf } from '../src/rendering/ray-shapes.js'

function detachTypedArray(Ctor, values, spoofLength) {
  const view = new Ctor(values)
  view.buffer.transfer()
  if (spoofLength !== undefined) {
    Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
  }
  return view
}

function makeShrunkRabTypedArray(Ctor, values, spoofLength) {
  const bpe = Ctor.BYTES_PER_ELEMENT
  const rab = new ArrayBuffer(bpe + values.length * bpe, { maxByteLength: bpe + values.length * bpe })
  const view = new Ctor(rab, bpe, values.length)
  view.set(values)
  rab.resize(0)
  if (spoofLength !== undefined) {
    Object.defineProperty(view, 'length', { value: spoofLength, configurable: true })
  }
  return view
}

function identityArray() {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1
  ]
}

test('mesh-instancing.js reads determinant3x3, composeWorldMatrix, validateInstanceTransform, and faceBillboard inputs once and rejects detached/RAB matrices', () => {
  const detReads = new Array(16).fill(0)
  const detArr = identityArray()
  for (let i = 0; i < 16; i++) {
    const val = detArr[i]
    Object.defineProperty(detArr, i, {
      enumerable: true,
      configurable: true,
      get() {
        detReads[i] += 1
        return detReads[i] === 1 ? val : Number.NaN
      }
    })
  }
  assert.equal(determinant3x3(detArr), 1)
  for (const idx of [0, 1, 2, 4, 5, 6, 8, 9, 10]) {
    assert.equal(detReads[idx], 1, `determinant3x3 must read index ${idx} once`)
  }
  const stringMat = identityArray()
  stringMat[0] = '1'
  assert.equal(Number.isNaN(determinant3x3(stringMat)), true)

  const detMat = detachTypedArray(Float32Array, identityArray(), 16)
  const rabMat = makeShrunkRabTypedArray(Float32Array, identityArray(), 16)
  const out = new Float32Array(16)
  const normalOut = new Float32Array(16)
  assert.throws(() => composeWorldMatrix(out, identityArray(), { worldMatrix: detMat }, 'n1', [0]), SceneInstancingError)
  assert.throws(() => composeWorldMatrix(out, identityArray(), { worldMatrix: rabMat }, 'n1', [0]), SceneInstancingError)
  assert.throws(() => composeWorldMatrix(out, detMat, {}, 'n1', [0]), SceneInstancingError)
  assert.throws(() => composeWorldMatrix(out, rabMat, {}, 'n1', [0]), SceneInstancingError)
  assert.throws(() => validateInstanceTransform(detMat, normalOut), SceneInstancingError)
  assert.throws(() => validateInstanceTransform(rabMat, normalOut), SceneInstancingError)

  // Single-read nodeWorldMatrix and TRS position/rotation/scale in composeWorldMatrix.
  const nodeMat = identityArray()
  const nodeMatReads = new Array(16).fill(0)
  for (let i = 0; i < 16; i++) {
    const val = nodeMat[i]
    Object.defineProperty(nodeMat, i, {
      enumerable: true,
      configurable: true,
      get() {
        nodeMatReads[i] += 1
        return nodeMatReads[i] === 1 ? val : Number.NaN
      }
    })
  }
  const pos = [2, 3, 4]
  let pos0Reads = 0
  Object.defineProperty(pos, 0, {
    enumerable: true,
    configurable: true,
    get() {
      pos0Reads += 1
      return pos0Reads === 1 ? 2 : Number.NaN
    }
  })
  composeWorldMatrix(out, nodeMat, { position: pos }, 'n1', [0])
  assert.equal(out[12], 2)
  assert.equal(pos0Reads, 1)
  assert.deepEqual(nodeMatReads, new Array(16).fill(1))

  // Single-read worldMatrix in validateInstanceTransform.
  const wm = identityArray()
  const wmReads = new Array(16).fill(0)
  for (let i = 0; i < 16; i++) {
    const val = wm[i]
    Object.defineProperty(wm, i, {
      enumerable: true,
      configurable: true,
      get() {
        wmReads[i] += 1
        return wmReads[i] === 1 ? val : Number.NaN
      }
    })
  }
  const res = validateInstanceTransform(wm, normalOut)
  assert.equal(res.det3, 1)
  assert.deepEqual(wmReads, new Array(16).fill(1))

  // faceBillboard reads view rotation entries once.
  const view = identityArray()
  const viewReads = new Array(16).fill(0)
  for (let i = 0; i < 16; i++) {
    const val = view[i]
    Object.defineProperty(view, i, {
      enumerable: true,
      configurable: true,
      get() {
        viewReads[i] += 1
        return val
      }
    })
  }
  faceBillboard(out, new Float32Array(identityArray()), view)
  for (const idx of [0, 1, 2, 4, 5, 6, 8, 9, 10]) {
    assert.equal(viewReads[idx], 1)
  }

  // Reentrant composeWorldMatrix inside record.position getter must not clobber outer parent snapshot.
  const outerParent = identityArray()
  outerParent[12] = 3
  const nestedParent = identityArray()
  nestedParent[12] = 90
  const outerOut = new Float32Array(16)
  composeWorldMatrix(
    outerOut,
    outerParent,
    {
      get position() {
        composeWorldMatrix(new Float32Array(16), nestedParent, {}, 'inner', [])
        return [2, 0, 0]
      }
    },
    'outer',
    []
  )
  assert.equal(outerOut[12], 5)

  // faceBillboard checks own basis slots immediately before each read so deleting slot 1 does not read prototype.
  let inheritedViewSlot1Reads = 0
  const viewProto = Object.create(Array.prototype)
  Object.defineProperty(viewProto, 1, {
    enumerable: true,
    configurable: true,
    get() {
      inheritedViewSlot1Reads += 1
      return 0
    }
  })
  const deletingView = identityArray()
  Object.setPrototypeOf(deletingView, viewProto)
  Object.defineProperty(deletingView, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete deletingView[1]
      return 1
    }
  })
  faceBillboard(new Float32Array(16), new Float32Array(identityArray()), deletingView)
  assert.equal(inheritedViewSlot1Reads, 0)
})

test('mesh-instancing.js planInstancedBatches reads entry metadata and vectors once and guards sparse areaLights and instancedDraws', () => {
  let nodeIdReads = 0
  let getWorldMatrixReads = 0
  let meshIdReads = 0
  let vertexCountReads = 0
  let opacityReads = 0
  let color0Reads = 0

  const baseColor = [0.5, 0.25, 0.75]
  Object.defineProperty(baseColor, 0, {
    enumerable: true,
    configurable: true,
    get() {
      color0Reads += 1
      return color0Reads === 1 ? 0.5 : Number.NaN
    }
  })

  const node = {
    get id() {
      nodeIdReads += 1
      return 'mesh_a'
    },
    get getWorldMatrix() {
      getWorldMatrixReads += 1
      return () => identityArray()
    }
  }
  const handle = {
    get meshId() {
      meshIdReads += 1
      return 'box_1'
    },
    get vertexCount() {
      vertexCountReads += 1
      return 36
    }
  }
  const blend = {
    get opacity() {
      opacityReads += 1
      return 0.5
    }
  }
  const sparseAreaLights = new Array(2)

  const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, '0')
  try {
    Object.defineProperty(Array.prototype, '0', { value: true, writable: true, configurable: true })
    const planned = planInstancedBatches([{
      node,
      handle,
      material: { baseColor: [1, 1, 1], emission: 2, blend },
      instances: [{ baseColor }, {}],
      areaLights: sparseAreaLights
    }])
    assert.equal(nodeIdReads, 1)
    assert.equal(getWorldMatrixReads, 1)
    assert.equal(meshIdReads, 1)
    assert.equal(vertexCountReads, 1)
    assert.equal(opacityReads, 1)
    assert.equal(color0Reads, 1)
    assert.equal(planned.packedData[32], 0.5)
    assert.equal(planned.packedData[35], 2, 'sparse areaLights hole must not negate emission')

    const sparseGroups = new Array(1)
    Object.defineProperty(sparseGroups, Symbol.iterator, {
      value() {
        throw new Error('instancedDraws must not invoke Symbol.iterator')
      },
      configurable: true
    })
    assert.deepEqual(instancedDraws(sparseGroups, 'back', 0), [])
  } finally {
    if (prev0) Object.defineProperty(Array.prototype, '0', prev0)
    else delete Array.prototype[0]
  }
})

test('ray shapes ignore foreign view records while accepting numeric size vectors', () => {
  const out = { measures: [], half: [] }
  const view = runInNewContext('new Float32Array([2, 4, 6])')
  Object.defineProperty(view, 'size', { get() { assert.fail('read view size') } })
  assert.equal(rayShapeOf('box', view, out), true)
  assert.deepEqual(out.measures, [1, 1, 1])
  Object.defineProperty(view, 'wireframe', { value: true })
  assert.equal(rayShapeOf('box', view, out), true)
  assert.equal(rayShapeOf('box', { wireframe: true }, out), false)
  assert.equal(rayShapeOf('box', { size: view }, out), true)
  assert.deepEqual(out.measures, [2, 4, 6])
})

test('ray shapes skip invalid array lengths before reading any box sides', () => {
  const out = { measures: [], half: [] }
  for (const length of [Infinity, NaN, 1.5, 0x100000000]) {
    const size = new Proxy([2, 4, 6], {
      get(target, key) {
        if (key === 'length') return length
        assert.fail('read invalid box size')
      }
    })
    assert.equal(rayShapeOf('box', { size }, out), true)
    assert.deepEqual(out.measures, [1, 1, 1])
  }
})

test('ray-shapes.js reads box size TypedArrays intrinsically and rejects detached/shrunk-RAB/sparse sizes', () => {
  const out = { kind: 0, measures: [0, 0, 0], half: [0, 0, 0], depth: 0, upright: false }

  const sab = new Float32Array(new SharedArrayBuffer(12))
  sab.set([2, 4, 6])
  Object.defineProperty(sab, 'length', {
    get() {
      throw new Error('length getter must not run on TypedArray')
    },
    configurable: true
  })
  assert.equal(rayShapeOf('box', { size: sab }, out), true)
  assert.deepEqual(out.measures, [2, 4, 6])
  assert.deepEqual(out.half, [1, 2, 3])

  const det = detachTypedArray(Float32Array, [2, 4, 6], 3)
  assert.equal(rayShapeOf('box', { size: det }, out), true)
  assert.deepEqual(out.measures, [1, 1, 1])

  const rab = makeShrunkRabTypedArray(Float32Array, [2, 4, 6], 3)
  assert.equal(rayShapeOf('box', { size: rab }, out), true)
  assert.deepEqual(out.measures, [1, 1, 1])

  const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, '0')
  try {
    Object.defineProperty(Array.prototype, '0', { value: 9, writable: true, configurable: true })
    const sparseSize = new Array(3)
    sparseSize[1] = 3
    sparseSize[2] = 5
    assert.equal(rayShapeOf('box', { size: sparseSize }, out), true)
    assert.deepEqual(out.measures, [1, 3, 5])
  } finally {
    if (prev0) Object.defineProperty(Array.prototype, '0', prev0)
    else delete Array.prototype[0]
  }
})

test('ray shapes keep the original box extent when getters add or remove sides', () => {
  const out = { measures: [0, 0, 0], half: [0, 0, 0] }
  const growing = [4]
  let reads = 0
  Object.defineProperty(growing, 0, { get() { reads++; growing.push(8, 12); return 4 } })
  assert.equal(rayShapeOf('box', { size: growing }, out), true)
  assert.equal(reads, 1)
  assert.deepEqual(out.measures, [4, 1, 1])
  const shrinking = [1, 2, 3]
  Object.setPrototypeOf(shrinking, { 1: 77 })
  Object.defineProperty(shrinking, 0, { get() { delete shrinking[1]; return -6 } })
  rayShapeOf('box', { size: shrinking }, out)
  assert.deepEqual(out.measures, [-6, 1, 3])
  assert.deepEqual(out.half, [3, 0.5, 1.5])
})

test('ray shapes read every box side before writing overlapping result buffers', () => {
  const measures = [2, 4, 6]
  const out = { measures, half: [0, 0, 0] }
  rayShapeOf('box', { size: measures }, out)
  assert.deepEqual(out.measures, [2, 4, 6])
  assert.deepEqual(out.half, [1, 2, 3])
  const shared = new Float32Array([4, 6, 8, 0])
  out.half = shared.subarray(1)
  rayShapeOf('box', { size: shared.subarray(0, 3) }, out)
  assert.deepEqual(out.measures, [4, 6, 8])
  assert.deepEqual([...out.half], [2, 3, 4])
})

test('ray shapes write only the declared components without invoking shadow methods or inherited setters', () => {
  const fail = () => assert.fail('unexpected output hook')
  const measures = new Array(4)
  Object.setPrototypeOf(measures, Object.create(Array.prototype, { 1: { set: fail } }))
  measures[3] = 17
  const half = new Float64Array([0, 0, 0, 19])
  for (const value of [measures, half]) Object.defineProperty(value, 'fill', { get: fail })
  for (const type of ['sphere', 'icosphere']) {
    rayShapeOf(type, { radius: 2 }, { measures, half })
    assert.deepEqual([...measures], [2, 0, 0, 17])
    assert.deepEqual([...half], [2, 2, 2, 19])
  }
})
