import { vec3, mat4, quat } from '../src/scene/linalg.js'
import assert from 'assert'

const v = vec3.fromValues(1, 2, 3)
assert.strictEqual(v[0], 1)
assert.strictEqual(v[1], 2)
assert.strictEqual(v[2], 3)

const m = mat4.create()
assert.strictEqual(m.length, 16)
assert.strictEqual(m[0], 1) // identity diagonal

const q = quat.create()
assert.strictEqual(q[3], 1) // identity quaternion w=1

// GAP-281: mat4.invert(out, null) and non-finite inputs return null
assert.strictEqual(mat4.invert(mat4.create(), null), null)
assert.strictEqual(mat4.invert(null, mat4.create()), null)
assert.strictEqual(mat4.invert(mat4.create(), [Infinity, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), null)

// GAP-281: mat4.getRotation returns finite unit quaternion on huge/infinite/null matrices
for (const bad of [
  null,
  [1.5e308, 1.5e308, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
  [Infinity, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
]) {
  const rq = mat4.getRotation(quat.create(), bad)
  assert.ok(Array.from(rq).every(Number.isFinite), `expected finite quaternion for ${String(bad)}`)
  const norm = Math.hypot(rq[0], rq[1], rq[2], rq[3])
  assert.ok(Math.abs(norm - 1) < 1e-6, `expected unit quaternion, got norm=${norm}`)
}

// GAP-281: mat4.lookAt normalizes with overflow-safe scaling on huge eye/up
{
  const viewEye = mat4.lookAt(mat4.create(), [0, 0, 1e200], [0, 0, 0], [0, 1, 0])
  assert.ok(Math.abs(viewEye[0] - 1) < 1e-6 && Math.abs(viewEye[5] - 1) < 1e-6 && Math.abs(viewEye[10] - 1) < 1e-6,
    `huge eye lookAt collapsed: ${Array.from(viewEye)}`)
  const viewUpHuge = mat4.lookAt(mat4.create(), [0, 0, 5], [0, 0, 0], [0, 1e200, 0])
  assert.ok(Math.abs(viewUpHuge[0] - 1) < 1e-6 && Math.abs(viewUpHuge[5] - 1) < 1e-6 && Math.abs(viewUpHuge[10] - 1) < 1e-6,
    `huge up lookAt collapsed: ${Array.from(viewUpHuge)}`)
}

console.log('scene linear algebra smoke tests passed')
