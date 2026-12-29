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

// A short view direction remains distinct at float32 precision.
{
  const close = mat4.lookAt(mat4.create(), [1e-8, 0, 0], [0, 0, 0], [0, 1, 0])
  assert.strictEqual(close[2], 1)
  const above = mat4.lookAt(mat4.create(), [0, 1, 0], [0, 0, 0], [0, 1, 0])
  assert.strictEqual(above[0], 1)
  assert.strictEqual(above[9], -1)
  const translated = mat4.lookAt(new Float64Array(16), [0, 1 + 1e-8, 0], [0, 1, 0], [0, 1, 0])
  assert.deepEqual([...translated.slice(0, 12)], [...above.slice(0, 12)])
  const parallel = mat4.lookAt(mat4.create(), [0, 0, 1], [0, 0, 0], [0, 0, 2])
  assert.strictEqual(parallel[0], 1)
}

// Scaling a view direction must preserve its axes even when its squared length is subnormal.
{
  const view = eye => mat4.lookAt(new Float64Array(16), eye, [0, 0, 0], [0, 1, 0])
  const straight = view([0, 0, 2e-162])
  assert.strictEqual(straight[10], 1)
  assert.strictEqual(straight[14], -2e-162)
  const reference = view([1, 2, 3])
  const tiny = view([1e-162, 2e-162, 3e-162])
  for (let i = 0; i < 12; i++) assert.ok(Math.abs(tiny[i] - reference[i]) < 1e-14)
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

  const near = 1e-200, far = 2e-200
  const smallP = mat4.perspective(new Float64Array(16), Math.PI / 2, 1, near, far)
  const smallF = mat4.frustum(new Float64Array(16), -1, 1, -1, 1, near, far)
  for (const projection of [smallP, smallF]) {
    assert.strictEqual(projection[14] / near, -4)
  }

  const look = mat4.lookAt(new Float64Array(16), [1e308, 0, 0], [-1e308, 0, 0], [0, 1, 0])
  assert.deepStrictEqual(Array.from(look.slice(0, 12), v => v + 0), [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0])
}

// GAP-636: numeric buffer validation across quat and mat4 operations
{
  const id = mat4.create()
  const dv = new DataView(new ArrayBuffer(64))
  const bi = new BigInt64Array(16)
  const bu = new BigUint64Array(16)
  const shortMat = new Float32Array(4)
  const shortVec = new Float32Array(2)

  for (const bad of [null, undefined, 'bad', dv, bi, bu, shortMat]) {
    assert.throws(() => mat4.identity(bad), TypeError)
    assert.throws(() => mat4.copy(bad, id), TypeError)
    assert.throws(() => mat4.copy(mat4.create(), bad), TypeError)
    assert.throws(() => mat4.multiply(bad, id, id), TypeError)
    assert.throws(() => mat4.multiply(mat4.create(), bad, id), TypeError)
    assert.throws(() => mat4.multiply(mat4.create(), id, bad), TypeError)
    assert.throws(() => mat4.transpose(bad, id), TypeError)
    assert.throws(() => mat4.transpose(mat4.create(), bad), TypeError)
    assert.strictEqual(mat4.invert(bad, id), null)
    assert.strictEqual(mat4.invert(mat4.create(), bad), null)
    assert.throws(() => mat4.perspective(bad, Math.PI / 2, 1, 0.1, 100), TypeError)
    assert.throws(() => mat4.frustum(bad, -1, 1, -1, 1, 0.1, 100), TypeError)
    assert.throws(() => mat4.lookAt(bad, [0, 0, 5], [0, 0, 0], [0, 1, 0]), TypeError)
    assert.throws(() => mat4.getTranslation(vec3.create(), bad), TypeError)
    assert.throws(() => mat4.getScaling(vec3.create(), bad), TypeError)
    assert.deepStrictEqual(Array.from(mat4.getRotation(quat.create(), bad)), [0, 0, 0, 1])
  }

  for (const badQuat of [null, undefined, dv, new BigInt64Array(4), shortVec]) {
    assert.throws(() => quat.fromEuler(badQuat, 0, 0, 0), TypeError)
    assert.throws(() => mat4.getRotation(badQuat, id), TypeError)
    assert.throws(() => mat4.fromRotationTranslationScale(mat4.create(), badQuat, [0, 0, 0], [1, 1, 1]), TypeError)
  }

  for (const badVec of [null, undefined, dv, new BigInt64Array(3), shortVec]) {
    assert.throws(() => mat4.getTranslation(badVec, id), TypeError)
    assert.throws(() => mat4.getScaling(badVec, id), TypeError)
    assert.throws(() => mat4.fromRotationTranslationScale(mat4.create(), [0, 0, 0, 1], badVec, [1, 1, 1]), TypeError)
    assert.throws(() => mat4.fromRotationTranslationScale(mat4.create(), [0, 0, 0, 1], [0, 0, 0], badVec), TypeError)
    assert.throws(() => mat4.lookAt(mat4.create(), badVec, [0, 0, 0], [0, 1, 0]), TypeError)
    assert.throws(() => mat4.lookAt(mat4.create(), [0, 0, 5], badVec, [0, 1, 0]), TypeError)
    assert.throws(() => mat4.lookAt(mat4.create(), [0, 0, 5], [0, 0, 0], badVec), TypeError)
  }

  // Array-like quaternion in fromRotationTranslationScale and array-like output in perspective/frustum
  const rts = mat4.fromRotationTranslationScale(mat4.create(), { 0: 0, 1: 0, 2: 0, 3: 1, length: 4 }, [1, 2, 3], [2, 3, 4])
  assert.strictEqual(rts[0], 2)
  assert.strictEqual(rts[5], 3)
  assert.strictEqual(rts[10], 4)
  assert.strictEqual(rts[12], 1)
  assert.strictEqual(rts[13], 2)
  assert.strictEqual(rts[14], 3)

  const arrayLikeOut = { length: 16 }
  mat4.perspective(arrayLikeOut, Math.PI / 2, 1, 0.1, 100)
  assert.strictEqual(arrayLikeOut[11], -1)
  assert.strictEqual(arrayLikeOut[1], 0)
  const arrayLikeFrustum = { length: 16 }
  mat4.frustum(arrayLikeFrustum, -1, 1, -1, 1, 0.1, 100)
  assert.strictEqual(arrayLikeFrustum[11], -1)
  assert.strictEqual(arrayLikeFrustum[1], 0)
}

console.log('scene linear algebra smoke tests passed')
