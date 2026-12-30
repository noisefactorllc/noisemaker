import assert from 'node:assert/strict'
import test from 'node:test'

import {
  composeTransform,
  decomposeTransform,
  eulerToQuat,
  lookAtMatrix,
  planeFromWorldMatrix,
  quatToEuler,
  reflectDirectionAcrossPlane,
  reflectPointAcrossPlane,
  viewUp
} from '../src/scene/math.js'
import { mat4, quat } from '../src/scene/linalg.js'

test('math.js guards vec/matrix TOCTOU, detached/spoofed views, re-entrant lookAtMatrix, and single-read reflections', () => {
  // 1. Slot 0 deleting slot 1 must not leak Array.prototype[1] in eulerToQuat, quatToEuler, composeTransform, viewUp, lookAtMatrix.
  const makeDeleting3 = () => {
    const v = [1, 2, 3]
    Object.setPrototypeOf(v, Object.assign(Object.create(Array.prototype), { 1: 99 }))
    Object.defineProperty(v, 0, {
      enumerable: true,
      configurable: true,
      get() {
        delete v[1]
        return 1
      }
    })
    return v
  }
  assert.throws(() => eulerToQuat(makeDeleting3()), TypeError)
  assert.throws(() => composeTransform(makeDeleting3(), [0, 0, 0], [1, 1, 1]), TypeError)
  assert.throws(() => viewUp(new Float32Array(3), makeDeleting3(), [0, 0, 0], [0, 1, 0]), TypeError)
  assert.throws(() => lookAtMatrix(new Float32Array(16), makeDeleting3(), [0, 0, 0], [0, 1, 0]), TypeError)

  const deletingQuat = [0, 0, 0, 1]
  Object.setPrototypeOf(deletingQuat, Object.assign(Object.create(Array.prototype), { 1: 0 }))
  Object.defineProperty(deletingQuat, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete deletingQuat[1]
      return 0
    }
  })
  assert.throws(() => quatToEuler(deletingQuat), TypeError)

  // 2. Detached / spoofed-length TypedArrays are rejected by math.js helpers.
  const detached3 = new Float32Array([1, 2, 3])
  structuredClone(detached3.buffer, { transfer: [detached3.buffer] })
  Object.defineProperty(detached3, 'length', { value: 3 })
  assert.throws(() => eulerToQuat(detached3), TypeError)

  const spoofed16 = new Float32Array(4)
  Object.defineProperty(spoofed16, 'length', { value: 16 })
  assert.throws(() => decomposeTransform(spoofed16), TypeError)
  assert.throws(() => lookAtMatrix(spoofed16, [0, 0, 5], [0, 0, 0], [0, 1, 0]), TypeError)

  // 3. lookAtMatrix stays re-entrant when an operand getter calls lookAtMatrix.
  const expected = lookAtMatrix(new Float32Array(16), [0, 0, 5], [0, 0, 0], [0, 1, 0])
  const reentrantUp = [0, 1, 0]
  Object.defineProperty(reentrantUp, 0, {
    enumerable: true,
    get() {
      lookAtMatrix(new Float32Array(16), [10, 20, 30], [1, 2, 3], [1, 0, 0])
      return 0
    }
  })
  const actual = lookAtMatrix(new Float32Array(16), [0, 0, 5], [0, 0, 0], reentrantUp)
  assert.deepEqual(Array.from(actual), Array.from(expected))

  // 4. reflectPointAcrossPlane / reflectDirectionAcrossPlane read each component once (normal + overflow paths).
  let valReads = 0
  let normReads = 0
  const pt = [1, 2, 3]
  Object.defineProperty(pt, 0, { enumerable: true, get() { valReads += 1; return Number.MAX_VALUE } })
  const norm = [1, 0, 0]
  Object.defineProperty(norm, 0, { enumerable: true, get() { normReads += 1; return 1 } })
  const reflected = reflectDirectionAcrossPlane([], pt, norm)
  assert.equal(reflected[0], -Number.MAX_VALUE)
  assert.equal(valReads, 1)
  assert.equal(normReads, 1)

  valReads = 0
  normReads = 0
  const pt2 = [1, 2, 3]
  Object.defineProperty(pt2, 0, { enumerable: true, get() { valReads += 1; return 1 } })
  const norm2 = [1, 0, 0]
  Object.defineProperty(norm2, 0, { enumerable: true, get() { normReads += 1; return 1 } })
  reflectPointAcrossPlane([], pt2, [0, 0, 0], norm2)
  assert.equal(valReads, 1)
  assert.equal(normReads, 1)

  // 5. planeFromWorldMatrix is atomic on slot deletion/throw without mutating pointOut.
  const ptOut = [7, 8, 9]
  const nOut = [4, 5, 6]
  const badWorld = Array.from(mat4.create())
  Object.defineProperty(badWorld, 12, {
    enumerable: true,
    configurable: true,
    get() {
      delete badWorld[0]
      return 1
    }
  })
  assert.throws(() => planeFromWorldMatrix(ptOut, nOut, badWorld), TypeError)
  assert.deepEqual(ptOut, [7, 8, 9])
  assert.deepEqual(nOut, [4, 5, 6])
})

test('lookAt reads each array-like length once on regular and coincident paths', () => {
  const once = items => {
    let reads = 0
    return { ...items, get length() {
      assert.equal(++reads, 1)
      return items.length
    } }
  }
  for (const eye of [[0, 0, 5], [0, 0, 0]]) {
    const out = once(new Array(16))
    mat4.lookAt(out, eye, [0, 0, 0], once([0, 1, 0]))
    const expected = mat4.lookAt(mat4.create(), eye, [0, 0, 0], [0, 1, 0])
    assert.deepEqual(Array.from(expected, (_, i) => out[i]), [...expected])
  }
})

test('matrix buffers reject invalid array-like lengths before writing', () => {
  for (const length of [16.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const out = { length }
    assert.throws(() => mat4.identity(out), TypeError)
    assert.equal(Object.hasOwn(out, 0), false)
  }
})

test('linalg.js stays re-entrant in mat4.lookAt, guards getRotation TOCTOU, and keeps copy/getTranslation/getScaling atomic', () => {
  // 1. mat4.lookAt stays re-entrant when up getter invokes mat4.lookAt.
  const expected = mat4.lookAt(new Float32Array(16), [0, 0, 5], [0, 0, 0], [0, 1, 0])
  const reentrantUp = [0, 1, 0]
  Object.defineProperty(reentrantUp, 0, {
    enumerable: true,
    get() {
      mat4.lookAt(new Float32Array(16), [50, 60, 70], [1, 2, 3], [0, 0, 1])
      return 0
    }
  })
  const actual = mat4.lookAt(new Float32Array(16), [0, 0, 5], [0, 0, 0], reentrantUp)
  assert.deepEqual(Array.from(actual), Array.from(expected))

  // 2. mat4.getRotation does not read Array.prototype[1] when m[0] deletes m[1].
  const m = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  Object.setPrototypeOf(m, Object.assign(Object.create(Array.prototype), { 1: 1 }))
  Object.defineProperty(m, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete m[1]
      return 0
    }
  })
  const q = mat4.getRotation(quat.create(), m)
  assert.deepEqual(Array.from(q), [0, 0, 0, 1])

  // 3. mat4.copy, mat4.getTranslation, mat4.getScaling do not partially mutate out when a later getter throws.
  const out16 = new Float32Array(16).fill(9)
  const throwing16 = Array.from(mat4.create())
  Object.defineProperty(throwing16, 5, { enumerable: true, get() { throw new Error('boom') } })
  assert.throws(() => mat4.copy(out16, throwing16), /boom/)
  assert.deepEqual(Array.from(out16), Array(16).fill(9))

  const out3 = new Float32Array([7, 8, 9])
  const throwingTrans = Array.from(mat4.create())
  Object.defineProperty(throwingTrans, 13, { enumerable: true, get() { throw new Error('boom') } })
  assert.throws(() => mat4.getTranslation(out3, throwingTrans), /boom/)
  assert.deepEqual(Array.from(out3), [7, 8, 9])

  const outScale = new Float32Array([7, 8, 9])
  assert.throws(() => mat4.getScaling(outScale, throwing16), /boom/)
  assert.deepEqual(Array.from(outScale), [7, 8, 9])

  // 4. Deferred writes define own data slots instead of triggering inherited setters when a source getter deletes out[0],
  //    while empty-slot output arrays still populate normally.
  let inheritedSetCalls = 0
  class GuardedOut extends Array {
    set 0(_) {
      inheritedSetCalls += 1
    }
  }
  const guardedCopyOut = new GuardedOut(...Array(16).fill(0))
  const deletingSrc = Array(16).fill(1)
  Object.defineProperty(deletingSrc, 15, {
    enumerable: true,
    get() {
      delete guardedCopyOut[0]
      return 1
    }
  })
  mat4.copy(guardedCopyOut, deletingSrc)
  assert.equal(inheritedSetCalls, 0)
  assert.equal(guardedCopyOut[0], 1)

  const guardedTransOut = new GuardedOut(0, 0, 0)
  const deletingTransSrc = Array.from(mat4.create())
  Object.defineProperty(deletingTransSrc, 14, {
    enumerable: true,
    get() {
      delete guardedTransOut[0]
      return 5
    }
  })
  mat4.getTranslation(guardedTransOut, deletingTransSrc)
  assert.equal(inheritedSetCalls, 0)
  assert.equal(guardedTransOut[2], 5)

  const emptyOut = new Array(16)
  mat4.copy(emptyOut, mat4.create())
  assert.deepEqual(emptyOut, Array.from(mat4.create()))
})
