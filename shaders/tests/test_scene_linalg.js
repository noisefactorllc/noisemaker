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

// GAP-281: mat4.invert(out, null) returns null without throwing or mutating out.
{
  const out = mat4.fromValues(2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17)
  const before = Array.from(out)
  assert.strictEqual(mat4.invert(out, null), null)
  assert.strictEqual(mat4.invert(out, undefined), null)
  assert.deepStrictEqual(Array.from(out), before)
}

// GAP-281: mat4.getRotation returns a finite unit quaternion on overflowed-norm or non-finite matrices.
{
  const cases = [
    [1.5e308, 1.5e308, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
    [0, 0, 0, 0, 1.5e308, 1.5e308, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 1.5e308, 1.5e308, 0, 0, 0, 0, 1],
    [Infinity, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, -Infinity, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, NaN, 0, 0, 0, 0, 1],
  ]
  for (const m of cases) {
    const out = mat4.getRotation(quat.create(), m)
    for (let k = 0; k < 4; k++) assert.ok(Number.isFinite(out[k]))
    const len = Math.hypot(out[0], out[1], out[2], out[3])
    assert.ok(Math.abs(len - 1) < 1e-5, `expected unit quaternion, got len=${len}`)
  }
}

// GAP-281: mat4.lookAt handles large finite eye/up vectors without overflow collapsing rotation axes.
{
  const mEye = mat4.lookAt(new Float64Array(16), [0, 0, 1e200], [0, 0, 0], [0, 1, 0])
  assert.deepStrictEqual(Array.from(mEye.slice(0, 12)), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])

  const mUp = mat4.lookAt(mat4.create(), [0, 0, 5], [0, 0, 0], [0, 1e200, 0])
  assert.deepStrictEqual(Array.from(mUp, v => v + 0), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -5, 1])

  const mHugeUp = mat4.lookAt(mat4.create(), [0, 0, 5], [0, 0, 0], [0, 1.5e308, 0])
  assert.deepStrictEqual(Array.from(mHugeUp, v => v + 0), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -5, 1])
}

// GAP-352: mat4.perspective, mat4.frustum, and mat4.lookAt avoid intermediate Float64 overflow
{
  const p = mat4.perspective(new Float64Array(16), Math.PI / 2, 1, 1e160, 2e160)
  assert.strictEqual(p[10], -3)
  assert.strictEqual(p[14], -4e160)

  const f = mat4.frustum(new Float64Array(16), -1, 1, -1, 1, 1e160, 2e160)
  assert.strictEqual(f[10], -3)
  assert.strictEqual(f[14], -4e160)

  const look = mat4.lookAt(new Float64Array(16), [1e308, 0, 0], [-1e308, 0, 0], [0, 1, 0])
  assert.deepStrictEqual(Array.from(look.slice(0, 12), v => v + 0), [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0])
}

console.log('scene linear algebra smoke tests passed')
