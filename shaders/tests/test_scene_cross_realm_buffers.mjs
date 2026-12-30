import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { mat4 } from '../src/scene/linalg.js'
import { ProgramCamera, programCameraWrites, clearProgramCameraWrites } from '../src/scene/camera-contract.js'
import { isFiniteClipPlane } from '../src/rendering/mesh-renderer.js'

test('inverse checks the actual output precision before writing across realms', () => {
  const out = runInNewContext('new Float32Array(16).fill(7)')
  const input = new Float64Array(mat4.create())
  input[0] = 1e-40
  assert.equal(mat4.invert(out, input), null)
  assert.deepEqual(Array.from(out), Array(16).fill(7))
  assert.equal(mat4.invert(out, mat4.create()), out)
  assert.deepEqual(Array.from(out), Array.from(mat4.create()))
})

test('matrix buffers and clip planes require real numeric elements across realms', () => {
  const [view, signed, unsigned, plane] = runInNewContext(`[
    new DataView(new ArrayBuffer(64)), new BigInt64Array(16),
    new BigUint64Array(16), new Float32Array([0, 1, 0, 0])
  ]`)
  Object.assign(view, [0, 1, 0, 0], { length: 4 })
  assert.equal(isFiniteClipPlane(view), false)
  assert.equal(isFiniteClipPlane(plane), true)
  view.length = 16
  for (const bad of [view, signed, unsigned]) {
    assert.throws(() => mat4.identity(bad), /numeric buffer/)
    assert.equal(mat4.invert(bad, mat4.create()), null)
  }
})

test('detached and shrunk views cannot spoof valid buffer lengths', () => {
  const buffer = new ArrayBuffer(64, { maxByteLength: 128 })
  const out = new Float32Array(buffer, 0, 16)
  const plane = new Float32Array(buffer, 0, 4)
  Object.defineProperty(out, 'length', { value: 16 })
  Object.defineProperty(plane, 'length', { value: 4 })
  buffer.resize(0)
  for (const detach of [false, true]) {
    if (detach) structuredClone(buffer, { transfer: [buffer] })
    assert.throws(() => mat4.identity(out), /numeric buffer/)
    assert.equal(isFiniteClipPlane(plane), false)
  }
})

test('camera writes use the validated Set across realms and reject forged sets', () => {
  const written = runInNewContext('new Set(["fov"])')
  const camera = { _written: written }
  assert.equal(programCameraWrites(camera), written)
  clearProgramCameraWrites(camera)
  assert.equal(written.size, 0)
  const forged = Object.create(ProgramCamera.prototype)
  forged._state = {}
  forged._written = Object.create(Set.prototype)
  assert.throws(() => programCameraWrites(forged), TypeError)
  assert.throws(() => clearProgramCameraWrites(forged), TypeError)
  assert.throws(() => forged.set({ fov: 52 }), TypeError)
  assert.deepEqual(forged._state, {})
})
