import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import {
  ProgramCamera,
  cameraPointsCoincide,
  commitProgramCamera,
  defaultProgramCamera,
  programCameraState,
  projectionMatrix,
  toWebGPUClip,
  validateProgramCamera,
  viewMatrix
} from '../src/scene/camera-contract.js'
import { validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'

test('camera records exclude buffer views but still accept typed coordinates', () => {
  const fields = runInNewContext('new DataView(new ArrayBuffer(8))')
  Object.assign(fields, defaultProgramCamera())
  assert.throws(() => validateProgramCamera(fields), TypeError)
  const camera = new ProgramCamera({ pos: new Float32Array(fields.pos) })
  const before = programCameraState(camera)
  const updates = Object.assign(new Uint8Array(0), { fov: 75 })
  assert.throws(() => camera.set(updates), TypeError)
  assert.throws(() => commitProgramCamera(camera, updates), TypeError)
  assert.equal(programCameraState(camera), before)
  assert.throws(() => programCameraState({ _state: fields }), TypeError)
  const out = new Float32Array(16)
  assert.throws(() => viewMatrix(out, fields), TypeError)
  assert.throws(() => projectionMatrix(out, fields, { width: 1, height: 1 }), TypeError)
  assert.deepEqual(out, new Float32Array(16))
})

test('camera-contract.js snapshots camera fields once, guards vec3 TOCTOU, rejects detached/spoofed matrices, and avoids toWebGPUClip double-reads', () => {
  // 1. validateProgramCamera reads each camera field and vec3 slot once and rejects slot-0 deleting slot-1.
  const reads = { pos: 0, target: 0, up: 0, fov: 0, height: 0, near: 0, far: 0 }
  const cam = {}
  const base = defaultProgramCamera()
  for (const key of Object.keys(reads)) {
    Object.defineProperty(cam, key, {
      enumerable: true,
      get() {
        reads[key] += 1
        return base[key]
      }
    })
  }
  assert.equal(validateProgramCamera(cam), cam)
  assert.deepEqual(reads, { pos: 1, target: 1, up: 1, fov: 1, height: 1, near: 1, far: 1 })

  // Slot 0 getter deleting slot 1 must not leak Array.prototype[1].
  const deletingVec = [0, 0, 5]
  Object.setPrototypeOf(deletingVec, Object.assign(Object.create(Array.prototype), { 1: 0 }))
  Object.defineProperty(deletingVec, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete deletingVec[1]
      return 0
    }
  })
  assert.throws(() => validateProgramCamera({ ...defaultProgramCamera(), pos: deletingVec }), TypeError)
  assert.throws(() => cameraPointsCoincide(deletingVec, [0, 0, 0]), TypeError)

  // cameraPointsCoincide short-circuits on mismatched component 0 without invoking later getters.
  const shortCircuitVec = [0, 0, 0]
  Object.defineProperty(shortCircuitVec, 1, {
    enumerable: true,
    get() {
      throw new Error('unused second coordinate must not be read')
    }
  })
  assert.equal(cameraPointsCoincide(shortCircuitVec, [1, 0, 0]), false)

  // TypeError precedence over RangeError when a vec3 contains both float32-overflow and non-number.
  assert.throws(() => validateProgramCamera({ ...defaultProgramCamera(), pos: [1e300, 'bad', 0] }), TypeError)

  // 2. ProgramCamera.set enumerates fields once (no second Object.keys pass) and ignores deleted later keys.
  let ownKeysCount = 0
  const rawFields = { fov: 45 }
  const fieldsProxy = new Proxy(rawFields, {
    ownKeys(target) {
      ownKeysCount += 1
      return Reflect.ownKeys(target)
    }
  })
  const pc = new ProgramCamera()
  pc.set(fieldsProxy)
  assert.equal(ownKeysCount, 1)
  assert.equal(pc.fov, 45)

  // Unknown field throws before invoking later valid getters.
  let validRead = 0
  const badOrder = {
    unknownField: 1,
    get fov() {
      validRead += 1
      return 50
    }
  }
  assert.throws(() => pc.set(badOrder), TypeError)
  assert.equal(validRead, 0)

  // commitProgramCamera / programCameraState read _state once.
  let stateReads = 0
  const fakeCam = {}
  const st = defaultProgramCamera()
  Object.defineProperty(fakeCam, '_state', {
    configurable: true,
    get() {
      stateReads += 1
      return st
    },
    set() {}
  })
  assert.equal(programCameraState(fakeCam), st)
  assert.equal(stateReads, 1)
  stateReads = 0
  commitProgramCamera(fakeCam, { fov: 55 })
  assert.equal(stateReads, 1)

  // 3. Detached / shrunk-RAB / spoofed-length TypedArrays are rejected by viewMatrix & toWebGPUClip.
  const detached = new Float32Array(16)
  structuredClone(detached.buffer, { transfer: [detached.buffer] })
  assert.throws(() => viewMatrix(detached, defaultProgramCamera()), TypeError)
  assert.throws(() => toWebGPUClip(detached), TypeError)

  const spoofedLen = new Float32Array(4)
  Object.defineProperty(spoofedLen, 'length', { value: 16 })
  assert.throws(() => viewMatrix(spoofedLen, defaultProgramCamera()), TypeError)
  assert.throws(() => toWebGPUClip(spoofedLen), TypeError)

  const crossRealmMat = runInNewContext('new Float32Array(16)')
  assert.doesNotThrow(() => toWebGPUClip(crossRealmMat))

  // 4. toWebGPUClip reads overflow z/w slots once and stays atomic if a later slot is deleted.
  let zReads = 0
  let wReads = 0
  const overflowMat = new Array(16).fill(0)
  Object.defineProperty(overflowMat, 2, {
    enumerable: true,
    configurable: true,
    get() {
      zReads += 1
      return 1e308
    },
    set(v) {
      Object.defineProperty(overflowMat, 2, { value: v, writable: true, enumerable: true, configurable: true })
    }
  })
  Object.defineProperty(overflowMat, 3, {
    enumerable: true,
    configurable: true,
    get() {
      wReads += 1
      return 1e308
    }
  })
  toWebGPUClip(overflowMat)
  assert.equal(zReads, 1)
  assert.equal(wReads, 1)
  assert.equal(overflowMat[2], 1e308)

  const atomicMat = new Array(16).fill(1)
  Object.setPrototypeOf(atomicMat, Object.assign(Object.create(Array.prototype), { 2: 1 }))
  Object.defineProperty(atomicMat, 1, {
    enumerable: true,
    configurable: true,
    get() {
      delete atomicMat[2]
      return 5
    },
    set() {
      throw new Error('should not mutate before validation completes')
    }
  })
  assert.throws(() => toWebGPUClip(atomicMat), TypeError)

  // Deferred write must verify destination ownership right before each write (never invoking inherited setters).
  let inheritedSetterCalls = 0
  class GuardedArray extends Array {
    set 1(_) {
      inheritedSetterCalls += 1
    }
    set 2(_) {
      inheritedSetterCalls += 1
    }
  }
  const deletePrev = new GuardedArray(...Array(16).fill(1))
  Object.defineProperty(deletePrev, 5, {
    enumerable: true,
    configurable: true,
    get() {
      delete deletePrev[1]
      return 1
    },
    set() {}
  })
  assert.throws(() => toWebGPUClip(deletePrev), TypeError)
  assert.equal(inheritedSetterCalls, 0)

  const deleteNextZ = new GuardedArray(...Array(16).fill(1))
  Object.defineProperty(deleteNextZ, 1, {
    enumerable: true,
    configurable: true,
    get() { return 1 },
    set() { delete deleteNextZ[2] }
  })
  assert.throws(() => toWebGPUClip(deleteNextZ), TypeError)
  assert.equal(inheritedSetterCalls, 0)
})

test('binding-specs.js reads node.getWorldMatrix once, guards Object.prototype, snapshots fog & vectors once, and stays re-entrant', () => {
  // 1. node.getWorldMatrix is read once and inherits subclass prototype methods while ignoring Object.prototype.
  let worldMethodReads = 0
  let reentered = false
  class MockNode {
    constructor() {
      this._scale = [1, 1, 1]
      this.children = [{}]
    }
    get getWorldMatrix() {
      worldMethodReads += 1
      return () => {
        if (!reentered) {
          reentered = true
          // Re-entrant call with a singular parent must not corrupt outer call.
          const singular = {
            _scale: [0, 0, 0],
            children: [{}],
            getWorldMatrix: () => new Float32Array(16)
          }
          assert.throws(
            () => validateEvaluatedSceneBindings(null, [{ target: singular, kind: 'transform', channel: 'scale', index: 0 }]),
            RangeError
          )
        }
        return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
      }
    }
  }
  const node = new MockNode()
  validateEvaluatedSceneBindings(null, [{ target: node, kind: 'transform', channel: 'scale', index: 0 }])
  assert.equal(worldMethodReads, 1)

  // Polluting Object.prototype.getWorldMatrix must not trigger on a plain node without own getWorldMatrix.
  const prevGwm = Object.getOwnPropertyDescriptor(Object.prototype, 'getWorldMatrix')
  Object.defineProperty(Object.prototype, 'getWorldMatrix', {
    configurable: true,
    value: () => new Float32Array(16)
  })
  try {
    const plainNode = { _scale: [1, 1, 1], children: [{}] }
    assert.doesNotThrow(() =>
      validateEvaluatedSceneBindings(null, [{ target: plainNode, kind: 'transform', channel: 'scale', index: 0 }])
    )
  } finally {
    if (prevGwm) Object.defineProperty(Object.prototype, 'getWorldMatrix', prevGwm)
    else delete Object.prototype.getWorldMatrix
  }

  // Custom null-prototype methods are retained (singular parent still rejected), while cyclic prototype proxies stay bounded.
  const nullProtoParent = Object.assign(Object.create(null), {
    getWorldMatrix() {
      return new Float32Array(16)
    }
  })
  const nullProtoNode = Object.assign(Object.create(nullProtoParent), {
    _scale: [0, 1, 1],
    children: [{}]
  })
  assert.throws(
    () => validateEvaluatedSceneBindings(null, [{ target: nullProtoNode, kind: 'transform', channel: 'scale', index: 0 }]),
    RangeError
  )

  // Cross-realm Object.prototype pollution is still excluded.
  const foreignNode = runInNewContext(`
    Object.prototype.getWorldMatrix = () => new Float32Array(16);
    ({ _scale: [1, 1, 1], children: [{}] })
  `)
  assert.doesNotThrow(() =>
    validateEvaluatedSceneBindings(null, [{ target: foreignNode, kind: 'transform', channel: 'scale', index: 0 }])
  )

  // Cyclic Proxy prototype chains terminate without hanging.
  const cyclic = new Proxy({ _scale: [1, 1, 1], children: [{}] }, {
    getPrototypeOf() {
      return cyclic
    }
  })
  assert.doesNotThrow(() =>
    validateEvaluatedSceneBindings(null, [{ target: cyclic, kind: 'transform', channel: 'scale', index: 0 }])
  )

  // 2. fog.near and fog.far are read once across scalar binding validation and linear fog plane validation.
  let nearReads = 0
  let farReads = 0
  const fog = { mode: 'linear' }
  Object.defineProperty(fog, 'near', {
    enumerable: true,
    get() {
      nearReads += 1
      return nearReads === 1 ? 1 : 999
    }
  })
  Object.defineProperty(fog, 'far', {
    enumerable: true,
    get() {
      farReads += 1
      return farReads === 1 ? 10 : 0
    }
  })
  validateEvaluatedSceneBindings({ fog }, [
    { target: fog, kind: 'fog', channel: 'near', min: 0, max: 10000 },
    { target: fog, kind: 'fog', channel: 'far', min: 0.001, max: 10000 }
  ])
  assert.equal(nearReads, 1)
  assert.equal(farReads, 1)

  // 3. Repeated vector bindings on the same (target, channel) read the array and its slots once.
  let colorArrReads = 0
  let slot0Reads = 0
  const arr = [0.5, 0.5, 0.5]
  Object.defineProperty(arr, 0, {
    enumerable: true,
    get() {
      slot0Reads += 1
      return 0.5
    }
  })
  const mat = {}
  Object.defineProperty(mat, 'baseColor', {
    enumerable: true,
    get() {
      colorArrReads += 1
      return arr
    }
  })
  validateEvaluatedSceneBindings(null, [
    { target: mat, kind: 'vector', channel: 'baseColor', index: 0, nonNegative: true },
    { target: mat, kind: 'vector', channel: 'baseColor', index: 1, nonNegative: true },
    { target: mat, kind: 'vector', channel: 'baseColor', index: 2, nonNegative: true }
  ])
  assert.equal(colorArrReads, 1)
  assert.equal(slot0Reads, 1)
})
