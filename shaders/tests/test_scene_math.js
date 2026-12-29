// shaders/tests/test_scene_math.js
import assert from 'assert'
import { mat4 as localMat4, vec3 as localVec3, quat as localQuat } from '../src/scene/linalg.js'
import {
  mat4,
  degToRad,
  radToDeg,
  eulerToQuat,
  quatToEuler,
  composeTransform,
  decomposeTransform,
  lookAtMatrix,
  viewUp,
  perspectiveMatrix,
  orthographicMatrix,
  tileFrustumMatrix,
  tileOrthographicMatrix,
  reflectPointAcrossPlane,
  reflectDirectionAcrossPlane,
  planeFromWorldMatrix
} from '../src/scene/math.js'

function approx(a, b, eps = 1e-5) {
  assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`)
}

function vecApprox(a, b, eps = 1e-5) {
  assert.strictEqual(a.length, b.length)
  for (let i = 0; i < a.length; i++) approx(a[i], b[i], eps)
}

// degToRad / radToDeg
approx(degToRad(180), Math.PI)
approx(degToRad(90), Math.PI / 2)
approx(radToDeg(Math.PI), 180)
approx(radToDeg(Math.PI / 2), 90)

// eulerToQuat round-trip
{
  const euler = [45, 90, 0] // degrees
  const q = eulerToQuat(euler)
  assert.strictEqual(q.length, 4)
  const len = Math.sqrt(q[0]*q[0] + q[1]*q[1] + q[2]*q[2] + q[3]*q[3])
  approx(len, 1.0)
  const back = quatToEuler(q)
  vecApprox(back, euler, 0.1)
}

// composeTransform: identity
{
  const m = composeTransform([0, 0, 0], [0, 0, 0], [1, 1, 1])
  assert.strictEqual(m.length, 16)
  approx(m[0], 1); approx(m[5], 1); approx(m[10], 1); approx(m[15], 1)
}

// composeTransform: translation
{
  const m = composeTransform([3, 4, 5], [0, 0, 0], [1, 1, 1])
  approx(m[12], 3); approx(m[13], 4); approx(m[14], 5)
}

// composeTransform: scale
{
  const m = composeTransform([0, 0, 0], [0, 0, 0], [2, 3, 4])
  approx(m[0], 2); approx(m[5], 3); approx(m[10], 4)
}

// decomposeTransform round-trip
{
  const pos = [1, 2, 3]
  const rot = [30, 45, 60]
  const scl = [1, 1, 1]
  const m = composeTransform(pos, rot, scl)
  const { position, rotation, scale } = decomposeTransform(m)
  vecApprox(position, pos)
  vecApprox(rotation, rot, 1e-3)
  vecApprox(scale, scl)
}

// mat4.getRotation and decomposeTransform round-trip under non-uniform scale across all Shepperd branches
{
  const cases = [
    { pos: [1, 2, 3], rot: [30, 45, 60], scl: [2, 5, 10], principal: true },
    { pos: [0, 0, 0], rot: [0, 0, 45], scl: [1, 10, 1], principal: true },
    { pos: [1, -2, 3], rot: [170, 20, 10], scl: [2, 5, 10], principal: true },
    { pos: [1, -2, 3], rot: [10, 170, 20], scl: [3, 7, 2], principal: false },
    { pos: [1, -2, 3], rot: [10, 20, 170], scl: [4, 2, 9], principal: true }
  ]
  for (const { pos, rot, scl, principal } of cases) {
    const m = composeTransform(pos, rot, scl)
    const qOrig = eulerToQuat(rot)
    const qGot = mat4.getRotation(new Float32Array(4), m)
    const qLen = Math.hypot(qGot[0], qGot[1], qGot[2], qGot[3])
    approx(qLen, 1.0, 1e-5)
    const dot = Math.abs(qGot[0] * qOrig[0] + qGot[1] * qOrig[1] + qGot[2] * qOrig[2] + qGot[3] * qOrig[3])
    approx(dot, 1.0, 1e-5)

    const { position, rotation, scale } = decomposeTransform(m)
    vecApprox(position, pos, 1e-4)
    vecApprox(scale, scl, 1e-4)
    if (principal) vecApprox(rotation, rot, 1e-3)
    const recomposed = composeTransform(position, rotation, scale)
    vecApprox(Array.from(recomposed), Array.from(m), 1e-4)
  }

  for (const scl of [[0, 2, 3], [2, 0, 3], [2, 3, 0], [0, 0, 0], [1, 0, 1], [2, 0, 0], [0, 3, 0], [0, 0, 4], [-1, 0, 1]]) {
    const m = composeTransform([1, 2, 3], [30, 45, 60], scl)
    const q = mat4.getRotation(new Float32Array(4), m)
    for (let k = 0; k < 4; k++) {
      assert.ok(Number.isFinite(q[k]), `expected finite quaternion component for scale [${scl}]`)
    }
    const qLen = Math.hypot(q[0], q[1], q[2], q[3])
    approx(qLen, 1.0, 1e-5)
    const { position, rotation, scale } = decomposeTransform(m)
    const recomposed = composeTransform(position, rotation, scale)
    vecApprox(Array.from(recomposed), Array.from(m), 1e-4)
  }

  // Zero-scale matrix yields the exact identity quaternion [0, 0, 0, 1].
  {
    const m = composeTransform([1, 2, 3], [30, 45, 60], [0, 0, 0])
    const q = mat4.getRotation(new Float32Array(4), m)
    assert.deepStrictEqual(Array.from(q), [0, 0, 0, 1])
  }

  // Negative-determinant (reflected) transforms produce unit proper rotations and
  // preserve reflection sign in decomposeTransform so recomposition matches m.
  for (const [rot, scl] of [
    [[0, 0, 0], [-1, -1, -1]],
    [[30, 45, 60], [-1, 1, 1]],
    [[30, 45, 60], [1, -1, 1]],
    [[30, 45, 60], [1, 1, -1]],
    [[30, 45, 60], [-2, -3, -4]],
    [[170, 20, 10], [-2, 5, 10]],
    [[30, 45, 60], [-2, -3, 4]]
  ]) {
    const m = composeTransform([1, -2, 3], rot, scl)
    const q = mat4.getRotation(new Float32Array(4), m)
    const qLen = Math.hypot(q[0], q[1], q[2], q[3])
    approx(qLen, 1.0, 1e-5)
    const { position, rotation, scale } = decomposeTransform(m)
    const expectedSign = Math.sign(scl[0] * scl[1] * scl[2])
    assert.strictEqual(Math.sign(scale[0] * scale[1] * scale[2]), expectedSign,
      `reflection sign preserved for scale [${scl}]`)
    const recomposed = composeTransform(position, rotation, scale)
    vecApprox(Array.from(recomposed), Array.from(m), 1e-4)
  }
}

// lookAtMatrix writes into the caller's buffer and hands it back, so a render
// loop can keep one matrix per view instead of minting one per call.
{
  const out = mat4.create()
  const m = lookAtMatrix(out, [0, 0, 5], [0, 0, 0], [0, 1, 0])
  assert.strictEqual(m, out, 'lookAtMatrix returns the buffer it was given')
  assert.strictEqual(m.length, 16)
}

// Every matrix helper writes all sixteen elements, which is what makes a reused
// buffer safe: none of them can carry a previous call's value forward.
{
  const dirty = () => mat4.fromValues(
    9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9)

  assert.deepStrictEqual(
    Array.from(lookAtMatrix(dirty(), [0, 0, 5], [0, 0, 0], [0, 1, 0])),
    Array.from(lookAtMatrix(mat4.create(), [0, 0, 5], [0, 0, 0], [0, 1, 0])),
    'lookAtMatrix overwrites a dirty buffer completely')
  // Its degenerate eye-equals-centre branch takes a different path out.
  assert.deepStrictEqual(
    Array.from(lookAtMatrix(dirty(), [1, 2, 3], [1, 2, 3], [0, 1, 0])),
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    'the degenerate lookAt writes a full identity, not a partial one')
  assert.deepStrictEqual(
    Array.from(perspectiveMatrix(dirty(), 60, 4 / 3, 0.1, 100)),
    Array.from(perspectiveMatrix(mat4.create(), 60, 4 / 3, 0.1, 100)),
    'perspectiveMatrix overwrites a dirty buffer completely')
  const tile = { x: 50, y: 50, width: 50, height: 50, fullWidth: 100, fullHeight: 100 }
  assert.deepStrictEqual(
    Array.from(tileFrustumMatrix(dirty(), 90, 1, 1000, tile)),
    Array.from(tileFrustumMatrix(mat4.create(), 90, 1, 1000, tile)),
    'tileFrustumMatrix overwrites a dirty buffer completely')
}

// lookAtMatrix rounds eye/centre/up to float32 before the arithmetic, exactly
// as the vec3.fromValues it replaced did. Pinned against a hand-rolled
// float32-in / float64-math reference so the reused scratch cannot silently
// start computing at double precision.
{
  const eye = [0.1, 0.2, 5.3]
  const center = [0.7, 0.30000000000000004, 0.1]
  const up = [0.1, 0.9, 0.2]
  const f32 = v => Array.from(new Float32Array(v))
  const expected = mat4.lookAt(mat4.create(), f32(eye), f32(center), f32(up))
  assert.deepStrictEqual(
    Array.from(lookAtMatrix(mat4.create(), eye, center, up)),
    Array.from(expected),
    'the view matrix is built from float32 inputs, not the raw float64 arrays')
}

// A view straight down or straight up has no sideways direction to take from
// an up vector that lies along it. The image top is then the one a viewer on
// the +Z side arrives at by tilting until the view is vertical: -Z looking
// down, +Z looking up. World +X stays to the right in both.
{
  const down = lookAtMatrix(mat4.create(), [0, 5, 0], [0, 0, 0], [0, 1, 0])
  vecApprox(Array.from(down), [
    1, 0, 0, 0,
    0, 0, 1, 0,
    0, -1, 0, 0,
    0, 0, -5, 1
  ])
  const up = lookAtMatrix(mat4.create(), [0, -5, 0], [0, 0, 0], [0, 1, 0])
  vecApprox(Array.from(up), [
    1, 0, 0, 0,
    0, 0, -1, 0,
    0, 1, 0, 0,
    0, 0, -5, 1
  ])

  // The vertical view is where the tilting view from the +Z side ends up.
  const tilted = lookAtMatrix(mat4.create(), [0, 5, 0.001], [0, 0, 0], [0, 1, 0])
  vecApprox(Array.from(tilted), Array.from(down), 1e-3)
  const tiltedUp = lookAtMatrix(mat4.create(), [0, -5, 0.001], [0, 0, 0], [0, 1, 0])
  vecApprox(Array.from(tiltedUp), Array.from(up), 1e-3)

  // An up vector along Z leaves the same gap for a view along Z, which takes
  // +Y: the ordinary view from the front or from the back.
  for (const eye of [[0, 0, 5], [0, 0, -5]]) {
    for (const up of [[0, 0, 1], [0, 0, -1]]) {
      assert.deepStrictEqual(
        Array.from(lookAtMatrix(mat4.create(), eye, [0, 0, 0], up)),
        Array.from(lookAtMatrix(mat4.create(), eye, [0, 0, 0], [0, 1, 0])),
        'a view along an up vector that lies along Z is built with +Y')
    }
  }

  // An up vector of no length stands for +Y, in a level view and in a
  // vertical one.
  assert.deepStrictEqual(
    Array.from(lookAtMatrix(mat4.create(), [0, 0, 5], [0, 0, 0], [0, 0, 0])),
    Array.from(lookAtMatrix(mat4.create(), [0, 0, 5], [0, 0, 0], [0, 1, 0])))
  assert.deepStrictEqual(
    Array.from(lookAtMatrix(mat4.create(), [0, 5, 0], [0, 0, 0], [0, 0, 0])),
    Array.from(down))

  // viewUp() gives the up vector the matrix is built from, so that a mirrored
  // camera can mirror it. It is the caller's own wherever that one is usable.
  const out = new Float32Array(3)
  assert.strictEqual(viewUp(out, [0, 5, 0], [0, 0, 0], [0, 1, 0]), out, 'viewUp returns the buffer it was given')
  vecApprox(Array.from(out), [0, 0, -1])
  vecApprox(Array.from(viewUp(out, [0, -5, 0], [0, 0, 0], [0, 1, 0])), [0, 0, 1])
  assert.deepStrictEqual(
    Array.from(viewUp(out, [0.1, 0.2, 5.3], [0.7, 0.3, 0.1], [0.1, 0.9, 0.2])),
    Array.from(new Float32Array([0.1, 0.9, 0.2])),
    'a usable up vector is returned as given')

  // Any other up vector follows the same rule when the view runs along it:
  // -Z looking against it, +Z looking along it.
  assert.deepStrictEqual(Array.from(viewUp(out, [5, 0, 0], [0, 0, 0], [1, 0, 0])), [0, 0, -1])
  assert.deepStrictEqual(Array.from(viewUp(out, [-5, 0, 0], [0, 0, 0], [1, 0, 0])), [0, 0, 1])

  // Only a view exactly along its up vector takes another one. A view the
  // least bit off it has a sideways direction of its own, and keeps the frame
  // it always had: this eye is off the vertical by the smallest float32.
  assert.deepStrictEqual(Array.from(viewUp(out, [1.4e-45, 5, 0], [0, 0, 0], [0, 1, 0])), [0, 1, 0])

  // Exactly, on the float32 values the matrix is built from: this eye, and
  // then this centre, is off the vertical as given and on it once rounded.
  assert.deepStrictEqual(Array.from(viewUp(out, [1000.00002, 5, 0], [1000, 0, 0], [0, 1, 0])), [0, 0, -1])
  assert.deepStrictEqual(Array.from(viewUp(out, [1000, 5, 0], [1000.00002, 0, 0], [0, 1, 0])), [0, 0, -1])

  // An eye on its centre has no view to run along anything.
  assert.deepStrictEqual(Array.from(viewUp(out, [1, 2, 3], [1, 2, 3], [0, 1, 0])), [0, 1, 0])
}

// Planar reflection camera math
{
  const planePoint = [0, -0.6, 0]
  const planeNormal = [0, 1, 0]
  const reflectedPosition = new Float32Array(3)
  const reflectedTarget = new Float32Array(3)
  const reflectedUp = new Float32Array(3)

  reflectPointAcrossPlane(reflectedPosition, [0, 3.2, -8.5], planePoint, planeNormal)
  reflectPointAcrossPlane(reflectedTarget, [0, 0.6, 0], planePoint, planeNormal)
  reflectDirectionAcrossPlane(reflectedUp, [0, 1, 0], planeNormal)

  vecApprox(reflectedPosition, [0, -4.4, -8.5])
  vecApprox(reflectedTarget, [0, -1.8, 0])
  vecApprox(reflectedUp, [0, -1, 0])
}

// A plane primitive's local +Y axis and origin define its world-space plane
{
  const world = composeTransform([2, -0.6, 4], [0, 0, 0], [3, 1, 2])
  const point = new Float32Array(3)
  const normal = new Float32Array(3)
  planeFromWorldMatrix(point, normal, world)
  vecApprox(point, [2, -0.6, 4])
  vecApprox(normal, [0, 1, 0])
}

// Parent non-uniform transforms can shear a child plane; derive its normal
// from transformed tangents rather than trusting the world Y basis.
{
  const shearedWorld = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 1, 1, 0,
    0, 0, 0, 1
  ])
  const point = new Float32Array(3)
  const normal = new Float32Array(3)
  planeFromWorldMatrix(point, normal, shearedWorld)
  const invSqrt2 = 1 / Math.sqrt(2)
  vecApprox(normal, [0, invSqrt2, -invSqrt2])
}

// Stretching a rotated floor can bring its two tangents nearly parallel
// without changing the plane. Only an actual collapse removes the normal.
{
  const floor = composeTransform([0, 0, 0], [0, 45, 0], [1, 1, 1])
  for (const stretch of [1e9, 2.5e8, -1e9, 0]) {
    const parent = composeTransform([0, 0, 0], [0, 0, 0], [stretch, 1, 1])
    const world = mat4.multiply(mat4.create(), parent, floor)
    const point = new Float32Array(3)
    const normal = new Float32Array(3)
    planeFromWorldMatrix(point, normal, world)
    vecApprox(normal, [0, Math.sign(stretch), 0])
    if (stretch !== 0) {
      const reflected = new Float32Array(3)
      reflectPointAcrossPlane(reflected, [1, 2, 3], point, normal)
      vecApprox(reflected, [1, -2, 3])
    }
  }
}

console.log('Scene math tests passed')

// The scene runtime must use local, browser-loadable matrix operations.
{
  assert.deepStrictEqual(Array.from(localVec3.fromValues(1, 2, 3)), [1, 2, 3])
  assert.deepStrictEqual(Array.from(localQuat.create()), [0, 0, 0, 1])
  const matrix = localMat4.fromValues(1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 4, 0, 2, 4, 8, 1)
  const inverse = localMat4.invert(localMat4.create(), matrix)
  vecApprox(Array.from(localMat4.multiply(localMat4.create(), matrix, inverse)),
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  const singular = localMat4.fromValues(0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)
  const untouched = localMat4.create()
  assert.strictEqual(localMat4.invert(untouched, singular), null)
  assert.deepStrictEqual(Array.from(untouched), Array.from(localMat4.create()))
}

// Preserve established transform and camera outputs while replacing the math dependency.
{
  const matrix = composeTransform([1.25, -2.5, 0.125], [30, 45, 60], [2, 3, 4])
  assert.deepStrictEqual(Array.from(matrix), [
    0.7071067690849304, 1.2247449159622192, -1.4142136573791504, 0,
    -1.719670057296753, 2.2175967693328857, 1.0606602430343628, 0,
    2.9567956924438477, 1.121320366859436, 2.4494898319244385, 0,
    1.25, -2.5, 0.125, 1
  ])
  assert.deepStrictEqual(Array.from(mat4.invert(mat4.create(), matrix)), [
    0.1767766773700714, -0.1910744309425354, 0.18479973077774048, 0,
    0.3061862289905548, 0.2463996261358261, 0.07008253037929535, 0,
    -0.3535533547401428, 0.117851123213768, 0.1530930995941162, 0,
    0.588688850402832, 0.840110719203949, -0.07492997497320175, 1
  ])
  assert.deepStrictEqual(Array.from(lookAtMatrix(mat4.create(), [0.1, 0.2, 5.3], [0.7, 0.3, 0.1], [0.1, 0.9, 0.2])), [
    0.9847278594970703, 0.13106150925159454, -0.114603191614151, 0,
    -0.1340906023979187, 0.9907850027084351, -0.019100533798336983, 0,
    0.1110437735915184, 0.034176040440797806, 0.9932277202606201, 0,
    -0.6601867079734802, -0.3923961818218231, -5.248826503753662, 1
  ])
}

// quatToEuler and decomposeTransform preserve gimbal-lock rotations at +/-90 degree pitch
// across float32 rounding, negated quaternions, and uniform/non-uniform scales.
{
  const namedCases = [
    [0, 90, 180],
    [0, -90, 180],
    [45, -90, 135],
    [20, 90, 40],
    [30, 90, 60]
  ]
  const assertGimbalRoundTrip = (euler, scale = [1, 1, 1]) => {
    const q1 = eulerToQuat(euler)
    const back = quatToEuler(q1)
    assert.strictEqual(back[2], 0, `expected yaw=0 at gimbal lock for [${euler}], got [${back}]`)
    assert.ok(Math.abs(back[0]) <= 180 + 1e-5, `expected roll in [-180, 180] for [${euler}], got ${back[0]}`)
    const q2 = eulerToQuat(back)
    const dot = Math.min(1, Math.abs(q1[0] * q2[0] + q1[1] * q2[1] + q1[2] * q2[2] + q1[3] * q2[3]))
    assert.ok(dot > 1 - 1e-5, `quaternion round-trip drifted for [${euler}] -> [${back}] (dot=${dot})`)

    const negBack = quatToEuler(new Float32Array([-q1[0], -q1[1], -q1[2], -q1[3]]))
    const qNeg = eulerToQuat(negBack)
    const negDot = Math.min(1, Math.abs(q1[0] * qNeg[0] + q1[1] * qNeg[1] + q1[2] * qNeg[2] + q1[3] * qNeg[3]))
    assert.ok(negDot > 1 - 1e-5, `negated quaternion round-trip drifted for [${euler}] -> [${negBack}] (dot=${negDot})`)

    const m1 = composeTransform([1, -2, 3], euler, scale)
    const dec = decomposeTransform(m1)
    const m2 = composeTransform(dec.position, dec.rotation, dec.scale)
    vecApprox(Array.from(m2), Array.from(m1), 1e-4)
  }

  for (const euler of namedCases) {
    assertGimbalRoundTrip(euler, [1, 1, 1])
    assertGimbalRoundTrip(euler, [2, 5, 10])
  }

  for (const pitch of [-90, 90]) {
    for (let roll = -180; roll <= 180; roll += 15) {
      for (let yaw = -180; yaw <= 180; yaw += 15) {
        assertGimbalRoundTrip([roll, pitch, yaw], [1, 1, 1])
      }
    }
  }
}

// GAP-226: mat4.invert rejects non-finite inputs without mutating out, and
// scene projection helpers throw RangeError on degenerate parameters without mutating out.
{
  const sentinel = () => mat4.fromValues(
    2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17
  )
  const expectedSentinel = Array.from(sentinel())

  for (const bad of [
    mat4.fromValues(Infinity, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
    mat4.fromValues(-Infinity, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
    mat4.fromValues(NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
    mat4.fromValues(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, Infinity, 0, 0, 1)
  ]) {
    const out = sentinel()
    assert.strictEqual(mat4.invert(out, bad), null, 'mat4.invert returns null on non-finite matrix')
    assert.deepStrictEqual(Array.from(out), expectedSentinel, 'mat4.invert leaves out untouched on failure')
  }

  // Degenerate perspectiveMatrix parameters
  for (const args of [
    [0, 1, 0.1, 100],
    [-30, 1, 0.1, 100],
    [180, 1, 0.1, 100],
    [NaN, 1, 0.1, 100],
    [Infinity, 1, 0.1, 100],
    [60, 0, 0.1, 100],
    [60, -1, 0.1, 100],
    [60, NaN, 0.1, 100],
    [60, Infinity, 0.1, 100],
    [60, 1, 0, 100],
    [60, 1, -0.1, 100],
    [60, 1, 1, 1],
    [60, 1, 10, 5],
    [60, 1, NaN, 100],
    [60, 1, 0.1, NaN]
  ]) {
    const out = sentinel()
    assert.throws(() => perspectiveMatrix(out, ...args), RangeError, `perspectiveMatrix rejects [${args}]`)
    assert.deepStrictEqual(Array.from(out), expectedSentinel, 'perspectiveMatrix leaves out untouched on error')
  }

  // Degenerate orthographicMatrix parameters
  for (const args of [
    [0, 1, 0.1, 100],
    [-2, 1, 0.1, 100],
    [NaN, 1, 0.1, 100],
    [Infinity, 1, 0.1, 100],
    [2, 0, 0.1, 100],
    [2, -1, 0.1, 100],
    [2, NaN, 0.1, 100],
    [2, 1, 5, 5],
    [2, 1, 10, 5],
    [2, 1, NaN, 100],
    [2, 1, 0.1, Infinity]
  ]) {
    const out = sentinel()
    assert.throws(() => orthographicMatrix(out, ...args), RangeError, `orthographicMatrix rejects [${args}]`)
    assert.deepStrictEqual(Array.from(out), expectedSentinel, 'orthographicMatrix leaves out untouched on error')
  }

  // Degenerate tileFrustumMatrix and tileOrthographicMatrix parameters
  const goodTile = { x: 0, y: 0, width: 50, height: 50, fullWidth: 100, fullHeight: 100 }
  const badTiles = [
    null,
    { x: 0, y: 0, width: 0, height: 10, fullWidth: 100, fullHeight: 100 },
    { x: 0, y: 0, width: 10, height: 0, fullWidth: 100, fullHeight: 100 },
    { x: 0, y: 0, width: 10, height: 10, fullWidth: 0, fullHeight: 100 },
    { x: 0, y: 0, width: 10, height: 10, fullWidth: 100, fullHeight: 0 },
    { x: NaN, y: 0, width: 10, height: 10, fullWidth: 100, fullHeight: 100 },
    { x: 0, y: Infinity, width: 10, height: 10, fullWidth: 100, fullHeight: 100 }
  ]
  for (const badTile of badTiles) {
    const out1 = sentinel()
    assert.throws(() => tileFrustumMatrix(out1, 60, 0.1, 100, badTile), RangeError)
    assert.deepStrictEqual(Array.from(out1), expectedSentinel)
    const out2 = sentinel()
    assert.throws(() => tileOrthographicMatrix(out2, 2, 0.1, 100, badTile), RangeError)
    assert.deepStrictEqual(Array.from(out2), expectedSentinel)
  }
  assert.throws(() => tileFrustumMatrix(sentinel(), 0, 0.1, 100, goodTile), RangeError)
  assert.throws(() => tileFrustumMatrix(sentinel(), 60, 1, 1, goodTile), RangeError)
  assert.throws(() => tileFrustumMatrix(sentinel(), 60, 0.1, Infinity, goodTile), RangeError)
  assert.throws(() => tileOrthographicMatrix(sentinel(), 0, 0.1, 100, goodTile), RangeError)
  assert.throws(() => tileOrthographicMatrix(sentinel(), 2, 1, 1, goodTile), RangeError)
  const crossed = sentinel()
  assert.throws(() => tileOrthographicMatrix(crossed, 2, 10, 5, goodTile), RangeError)
  assert.deepStrictEqual(Array.from(crossed), expectedSentinel)
}

// GAP-281: overflow/underflow hardening across decomposeTransform, viewUp, planeFromWorldMatrix, and projections.
{
  const sentinel = () => mat4.fromValues(
    2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17
  )
  const expectedSentinel = Array.from(sentinel())

  // decomposeTransform returns finite rotation on overflowed-norm or non-finite columns.
  const decHuge = decomposeTransform([1.5e308, 1.5e308, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
  for (const v of decHuge.rotation) assert.ok(Number.isFinite(v), 'decomposeTransform rotation must be finite')

  // planeFromWorldMatrix rescales huge and tiny finite scales to finite unit normals.
  for (const scale of [1e200, 1e-200]) {
    const pt = new Float32Array(3)
    const normal = new Float32Array(3)
    planeFromWorldMatrix(pt, normal, [scale, 0, 0, 0, 0, 1, 0, 0, 0, 0, scale, 0, 0, 0, 0, 1])
    for (let k = 0; k < 3; k++) assert.ok(Number.isFinite(normal[k]), `scale=${scale} normal[${k}] finite`)
    vecApprox(Array.from(normal), [0, 1, 0])
  }

  // Projection helpers reject inputs whose derived entries overflow or underflow to zero without mutating out.
  const goodTile = { x: 0, y: 0, width: 10, height: 10, fullWidth: 10, fullHeight: 10 }
  for (const fn of [
    (out) => orthographicMatrix(out, 1e-320, 1, 0.1, 100),
    (out) => orthographicMatrix(out, 1e308, 10, 0.1, 100),
    (out) => tileOrthographicMatrix(out, 1e-320, 0.1, 100, goodTile),
    (out) => tileFrustumMatrix(out, 60, 1e200, 2e200, goodTile),
    (out) => perspectiveMatrix(out, 60, 1, 1e200, 2e200),
    (out) => perspectiveMatrix(out, 60, 1e-320, 0.1, 100),
  ]) {
    const out = sentinel()
    assert.throws(() => fn(out), RangeError)
    assert.deepStrictEqual(Array.from(out), expectedSentinel)
  }

  // viewUp handles finite vectors exceeding float32 range without turning cross products into NaN.
  assert.deepStrictEqual(
    Array.from(viewUp(new Float64Array(3), [0, 1e40, 0], [0, 0, 0], [0, 1, 0])),
    [0, 0, -1],
  )
  assert.deepStrictEqual(
    Array.from(viewUp(new Float64Array(3), [0, -1e40, 0], [0, 0, 0], [0, 1, 0])),
    [0, 0, 1],
  )
  assert.deepStrictEqual(
    Array.from(viewUp(new Float64Array(3), [0, 1e200, 0], [0, 0, 0], [0, 1e200, 0])),
    [0, 0, -1],
  )

  // Projection validators format null-prototype, Symbol, and unformattable inputs in RangeError instead of throwing TypeError.
  const np = Object.create(null)
  const unformattable = Object.create(null)
  Object.defineProperty(unformattable, Symbol.toStringTag, { get() { throw new Error('no tag') } })
  const baseTile = { x: 0, y: 0, width: 1, height: 1, fullWidth: 1, fullHeight: 1 }

  for (const [bad, pattern] of [
    [np, /\[object Object\]/],
    [Symbol('p'), /Symbol\(p\)/],
    [unformattable, /\[unformattable\]/],
  ]) {
    const out = new Float32Array(16)
    const calls = [
      () => perspectiveMatrix(out, bad, 1, 0.1, 100),
      () => perspectiveMatrix(out, 60, bad, 0.1, 100),
      () => perspectiveMatrix(out, 60, 1, bad, 100),
      () => perspectiveMatrix(out, 60, 1, 0.1, bad),
      () => orthographicMatrix(out, bad, 1, 0.1, 100),
      () => orthographicMatrix(out, 10, bad, 0.1, 100),
      () => orthographicMatrix(out, 10, 1, bad, 100),
      () => orthographicMatrix(out, 10, 1, 0.1, bad),
      () => tileFrustumMatrix(out, bad, 0.1, 100, baseTile),
      () => tileFrustumMatrix(out, 60, 0.1, 100, { ...baseTile, x: bad }),
      () => tileFrustumMatrix(out, 60, 0.1, 100, { ...baseTile, y: bad }),
      () => tileFrustumMatrix(out, 60, 0.1, 100, { ...baseTile, width: bad }),
      () => tileOrthographicMatrix(out, bad, 0.1, 100, baseTile),
      () => tileOrthographicMatrix(out, 10, 0.1, 100, { ...baseTile, x: bad }),
      () => tileOrthographicMatrix(out, 10, 0.1, 100, { ...baseTile, fullHeight: bad }),
    ]
    for (const fn of calls) {
      assert.throws(fn, (err) => err instanceof RangeError && pattern.test(err.message))
    }
  }
}

{
  const near = 1e-200, far = 2e-200
  const tile = { x: 0, y: 0, width: 1, height: 1, fullWidth: 1, fullHeight: 1 }
  for (const project of [
    out => perspectiveMatrix(out, 90, 1, near, far),
    out => tileFrustumMatrix(out, 90, near, far, tile)
  ]) {
    assert.strictEqual(project(new Float64Array(16))[14] / near, -4)
    assert.throws(() => project(new Float32Array(16)), RangeError)
  }
}

// GAP-352: perspectiveMatrix/tileFrustumMatrix avoid intermediate 2*far*near overflow on Float64 outputs
// and viewUp rescales overflowing center - eye vectors.
{
  const p64 = perspectiveMatrix(new Float64Array(16), 90, 1, 1e160, 2e160)
  assert.strictEqual(p64[10], -3)
  assert.strictEqual(p64[14], -4e160)

  const tile = { x: 0, y: 0, width: 10, height: 10, fullWidth: 10, fullHeight: 10 }
  const tf64 = tileFrustumMatrix(new Float64Array(16), 90, 1e160, 2e160, tile)
  assert.strictEqual(tf64[10], -3)
  assert.strictEqual(tf64[14], -4e160)

  assert.deepStrictEqual(
    Array.from(viewUp(new Float64Array(3), [0, 1e308, 0], [0, -1e308, 0], [0, 1, 0])),
    [0, 0, -1]
  )
  assert.deepStrictEqual(
    Array.from(viewUp(new Float64Array(3), [0, -1e308, 0], [0, 1e308, 0], [0, 1, 0])),
    [0, 0, 1]
  )
}

// GAP-361: planeFromWorldMatrix preserves unit normals on intermediate small scales
// and projection matrices avoid intermediate (far + near) and bound-sum overflow.
{
  for (const s of [1e-5, 1e-6, 1e-10, 1e-200, 1e150]) {
    const m = new Float64Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 1, 2, 3, 1])
    const p = [0, 0, 0]
    const n = [0, 0, 0]
    planeFromWorldMatrix(p, n, m)
    const len = Math.hypot(n[0], n[1], n[2])
    assert.ok(Math.abs(len - 1) < 1e-12, `planeFromWorldMatrix(${s}) normal length must be 1, got ${len}`)
    assert.ok(Math.abs(n[1] - 1) < 1e-12, `planeFromWorldMatrix(${s}) normal must be [0, 1, 0], got ${n}`)
  }

  const pMat = mat4.perspective(new Float64Array(16), Math.PI / 2, 1, 0.4e308, 1.4e308)
  assert.ok(Number.isFinite(pMat[10]) && Math.abs(pMat[10] - (-1.8)) < 1e-12, `mat4.perspective m10 expected -1.8, got ${pMat[10]}`)
  assert.ok(Number.isFinite(pMat[14]) && Math.abs(pMat[14] - (-1.12e308)) < 1e296, `mat4.perspective m14 expected -1.12e308, got ${pMat[14]}`)

  const fMat = mat4.frustum(new Float64Array(16), -0.4e308, 0.4e308, -0.4e308, 0.4e308, 0.4e308, 1.4e308)
  assert.ok(Number.isFinite(fMat[10]) && Math.abs(fMat[10] - (-1.8)) < 1e-12, `mat4.frustum m10 expected -1.8, got ${fMat[10]}`)

  const pm64 = perspectiveMatrix(new Float64Array(16), 90, 1, 0.4e308, 1.4e308)
  assert.ok(Number.isFinite(pm64[10]) && Math.abs(pm64[10] - (-1.8)) < 1e-12, `perspectiveMatrix m10 expected -1.8, got ${pm64[10]}`)

  const tile = { x: 0, y: 0, width: 50, height: 50, fullWidth: 100, fullHeight: 100 }
  const tfm64 = tileFrustumMatrix(new Float64Array(16), 90, 0.4e308, 1.4e308, tile)
  assert.ok(Number.isFinite(tfm64[10]) && Math.abs(tfm64[10] - (-1.8)) < 1e-12, `tileFrustumMatrix m10 expected -1.8, got ${tfm64[10]}`)

  const om64 = orthographicMatrix(new Float64Array(16), 2, 1, 0.4e308, 1.4e308)
  assert.ok(Number.isFinite(om64[14]) && Math.abs(om64[14] - (-1.8)) < 1e-12, `orthographicMatrix m14 expected -1.8, got ${om64[14]}`)

  const tom64 = tileOrthographicMatrix(new Float64Array(16), 2, 0.4e308, 1.4e308, tile)
  assert.ok(Number.isFinite(tom64[14]) && Math.abs(tom64[14] - (-1.8)) < 1e-12, `tileOrthographicMatrix m14 expected -1.8, got ${tom64[14]}`)

  // Off-center tile bound sum (tileRight + left) overflow with finite span
  const offsetTile = { x: 140, y: 140, width: 10, height: 10, fullWidth: 100, fullHeight: 100 }
  const tomOffset = tileOrthographicMatrix(new Float64Array(16), 1.0e308, 0.1, 100, offsetTile)
  assert.ok(Number.isFinite(tomOffset[12]) && Math.abs(tomOffset[12] - (-19)) < 1e-12, `tileOrthographicMatrix m12 expected -19, got ${tomOffset[12]}`)
  assert.ok(Number.isFinite(tomOffset[13]) && Math.abs(tomOffset[13] - (-19)) < 1e-12, `tileOrthographicMatrix m13 expected -19, got ${tomOffset[13]}`)
}

// GAP-635: scene/math.js validates null/short vector, matrix, and output buffer arguments cleanly
{
  const id = mat4.create()
  const v3 = [0, 0, 1]
  const up = [0, 1, 0]
  const tile = { x: 0, y: 0, width: 1, height: 1, fullWidth: 1, fullHeight: 1 }

  assert.throws(() => eulerToQuat(null), TypeError)
  assert.throws(() => eulerToQuat([1, 2]), TypeError)
  assert.throws(() => quatToEuler(null), TypeError)
  assert.throws(() => quatToEuler([0, 0, 1]), TypeError)
  assert.throws(() => composeTransform(null, [0, 0, 0], [1, 1, 1]), TypeError)
  assert.throws(() => composeTransform([0, 0, 0], null, [1, 1, 1]), TypeError)
  assert.throws(() => composeTransform([0, 0, 0], [0, 0, 0], [1, 1]), TypeError)
  assert.throws(() => decomposeTransform(null), TypeError)
  assert.throws(() => decomposeTransform([1, 2, 3]), TypeError)
  assert.throws(() => viewUp(null, v3, [0, 0, 0], up), TypeError)
  assert.throws(() => viewUp(new Float32Array(2), v3, [0, 0, 0], up), TypeError)
  assert.throws(() => viewUp([], null, [0, 0, 0], up), TypeError)
  assert.throws(() => lookAtMatrix(null, v3, [0, 0, 0], up), TypeError)
  assert.throws(() => lookAtMatrix(new Float32Array(8), v3, [0, 0, 0], up), TypeError)
  assert.throws(() => perspectiveMatrix(null, 60, 1, 0.1, 100), TypeError)
  assert.throws(() => tileFrustumMatrix(null, 60, 0.1, 100, tile), TypeError)
  assert.throws(() => orthographicMatrix(null, 2, 1, 0.1, 100), TypeError)
  assert.throws(() => tileOrthographicMatrix(null, 2, 0.1, 100, tile), TypeError)
  assert.throws(() => reflectPointAcrossPlane(null, v3, [0, 0, 0], up), TypeError)
  assert.throws(() => reflectDirectionAcrossPlane(null, v3, up), TypeError)
  assert.throws(() => planeFromWorldMatrix(null, [], id), TypeError)
  assert.throws(() => planeFromWorldMatrix([], [], [1, 2, 3]), TypeError)
}

// reflectPointAcrossPlane, reflectDirectionAcrossPlane, and planeFromWorldMatrix validate arguments upfront
{
  const out3 = [0, 0, 0]
  const v3 = [0, 1, 0]
  const m16 = new Float32Array(16)
  m16[0] = m16[5] = m16[10] = m16[15] = 1

  for (const badOut of [null, undefined, 42, new Float32Array(2)]) {
    assert.throws(() => reflectPointAcrossPlane(badOut, v3, v3, v3), TypeError)
    assert.throws(() => reflectDirectionAcrossPlane(badOut, v3, v3), TypeError)
    assert.throws(() => planeFromWorldMatrix(badOut, out3, m16), TypeError)
    assert.throws(() => planeFromWorldMatrix(out3, badOut, m16), TypeError)
  }
  for (const bad of [null, undefined, 42, [1, 2]]) {
    assert.throws(() => reflectPointAcrossPlane(out3, bad, v3, v3), TypeError)
    assert.throws(() => reflectPointAcrossPlane(out3, v3, bad, v3), TypeError)
    assert.throws(() => reflectPointAcrossPlane(out3, v3, v3, bad), TypeError)

    assert.throws(() => reflectDirectionAcrossPlane(out3, bad, v3), TypeError)
    assert.throws(() => reflectDirectionAcrossPlane(out3, v3, bad), TypeError)
  }
  for (const badMat of [null, undefined, 42, new Float32Array(15)]) {
    assert.throws(() => planeFromWorldMatrix(out3, [0, 0, 0], badMat), TypeError)
  }
}
