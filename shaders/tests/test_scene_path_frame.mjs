import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildRibbonGeometry } from '../src/geometry/non-solid.js'
import {
  buildGeometryPathFrames, buildPathFrames, samplePathAt, pathHalfWidth, clipPathSegmentNear
} from '../src/scene/path-frame.js'

const origin = [0, 0, 0]
const x = [1, 0, 0]
const loop = [origin, x, [1, 2, -1], [-1, 1, 2], [-1, 0, 1]]
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0)

test('path frames reject points and components removed during reads', () => {
  const point = [0, 1, 2]
  Object.setPrototypeOf(point, Object.create(Array.prototype, { 1: { value: 9 } }))
  Object.defineProperty(point, 0, { get() { delete point[1]; return 0 } })
  assert.throws(() => buildPathFrames([point]), /XYZ point/)
  const points = [origin, x]
  Object.defineProperty(points, 0, { get() { points.length = 1; return origin } })
  assert.throws(() => buildPathFrames(points), /Missing path point/)
})

test('path frame endpoints ignore inherited directions outside the path', () => {
  const previous = Object.getOwnPropertyDescriptor(Array.prototype, '1')
  try {
    Object.defineProperty(Array.prototype, '1', { value: [0, 1, 0], writable: true, configurable: true })
    assert.deepEqual([...buildPathFrames([origin, x]).knots[1].tangent], x)
  } finally {
    if (previous) Object.defineProperty(Array.prototype, '1', previous)
    else delete Array.prototype[1]
  }
})

function close(a, b, tolerance = 1e-6) {
  assert.ok(Math.abs(a - b) < tolerance, a + ' differs from ' + b)
}

function check({ position, tangent, normal, binormal, arcLength, u }) {
  for (const v of [position, tangent, normal, binormal]) {
    assert.ok(v instanceof Float32Array)
    assert.equal(v.length, 3)
    assert.ok(v.every(Number.isFinite))
  }
  for (const v of [arcLength, u]) {
    assert.ok(Number.isFinite(v))
    assert.equal(v, Math.fround(v))
  }
  for (const axis of [tangent, normal, binormal]) close(dot(axis, axis), 1)
  close(dot(tangent, normal), 0)
  close(dot(normal, binormal), 0)
  close(dot(binormal, tangent), 0)
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3, k = (i + 2) % 3
    close(tangent[j] * normal[k] - tangent[k] * normal[j], binormal[i])
  }
}

test('nonuniform spans sample by cumulative distance, with open ends clamped', () => {
  const path = buildPathFrames([origin, x, [1, 3, 0], [5, 3, 0]])
  assert.equal(path.length, 8)
  for (let i = 0; i <= 8; i++) {
    const sample = samplePathAt(path, i / 8)
    check(sample)
    assert.equal(sample.arcLength, i)
    assert.deepEqual([...sample.position], [Math.min(i, 1) + Math.max(0, i - 4), Math.min(3, Math.max(0, i - 1)), 0])
  }
  assert.deepEqual(samplePathAt(path, -1), samplePathAt(path, 0))
  assert.deepEqual(samplePathAt(path, 2), samplePathAt(path, 1))
})

test('a planar inflection keeps the same binormal and roll follows arc length', () => {
  const path = buildPathFrames([origin, [1, 1, 0], [2, 0, 0], [3, -1, 0], [4, 0, 0]])
  for (let i = 0; i <= 40; i++) close(samplePathAt(path, i / 40).binormal[2], 1)
  const straight = buildPathFrames([origin, x, [4, 0, 0]], { twist: Math.PI })
  close(samplePathAt(straight, 0.5).normal[2], 1)
  close(samplePathAt(straight, 1).normal[1], -1)
})

test('nonplanar closed paths reconcile the transported frame along the loop, including the final span', () => {
  for (const twist of [0, Math.PI / 3, 2 * Math.PI]) {
    const path = buildPathFrames([...loop, origin], { closed: true, twist })
    const first = samplePathAt(path, 0)
    const end = samplePathAt(path, 1)
    assert.equal(end.arcLength, path.length)
    assert.equal(end.u, 1)
    for (const key of ['position', 'tangent', 'normal', 'binormal']) assert.deepEqual(end[key], first[key])
    assert.deepEqual(samplePathAt(path, -0.25), samplePathAt(path, 0.75))
    assert.ok(dot(samplePathAt(path, 1 - 1e-6).normal, first.normal) > 0.999999)
    const ribbon = buildRibbonGeometry({ points: loop, closed: true, width: 2, twist })
    let distance = 0
    for (let i = 0; i < loop.length; i++) {
      const point = loop[i]
      if (i) distance += Math.hypot(...point.map((v, k) => v - loop[i - 1][k]))
      const frame = samplePathAt(path, distance / path.length)
      check(frame)
      for (let k = 0; k < 3; k++) close(ribbon.positions[i * 18 + k], point[k] - frame.normal[k], 2e-6)
    }
  }
  const open = buildPathFrames(loop)
  assert.notDeepEqual(samplePathAt(open, 0).position, samplePathAt(open, 1).position)
})

test('reversing a path retains the width axis and removes adjacent duplicates', () => {
  const path = buildPathFrames([origin, origin, x, x, origin])
  assert.equal(path.length, 2)
  assert.equal(samplePathAt(path, 0.25).tangent[0], 1)
  assert.equal(samplePathAt(path, 0.75).tangent[0], -1)
  for (let i = 0; i <= 32; i++) {
    const frame = samplePathAt(path, i / 32)
    check(frame)
    close(frame.normal[1], 1)
  }
})

test('a corner before a reversal does not flip the tangent early', () => {
  const path = buildPathFrames([[0, -1, 0], origin, x, origin])
  for (const u of [0.5, 2 / 3 - Number.EPSILON]) {
    const frame = samplePathAt(path, u)
    check(frame)
    assert.ok(frame.tangent[0] > 0)
  }
  assert.equal(samplePathAt(path, 2 / 3).tangent[0], -1)
})

test('a normalized reversal knot that rounds down in distance selects the outgoing direction', () => {
  const path = buildPathFrames([origin, x, origin, [-47, 0, 0]])
  const u = 1 / 49
  assert.ok(u * path.length < 1)
  assert.equal(samplePathAt(path, u - Number.EPSILON).tangent[0], 1)
  const knot = samplePathAt(path, u)
  assert.deepEqual([...knot.position], x)
  assert.equal(knot.tangent[0], -1)
  assert.equal(knot.binormal[2], -1)
  assert.equal(samplePathAt(path, u + Number.EPSILON).tangent[0], -1)
})

test('discrete geometry frames preserve knots beyond continuous Float32 arc limits', () => {
  for (const xs of [[1e20, 0, 1], [-3e38, 3e38], [0, 1e-45, 3e38, -3e38]]) {
    const points = xs.map(v => [v, 0, 0])
    assert.throws(() => buildPathFrames(points), RangeError)
    const frames = buildGeometryPathFrames(points)
    assert.equal(frames.length, points.length)
    assert.equal(frames[0].u, 0)
    assert.equal(frames.at(-1).u, 1)
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i]
      assert.ok(frame.u >= 0 && frame.u <= 1)
      for (const axis of [frame.tangent, frame.normal, frame.binormal]) close(dot(axis, axis), 1)
      assert.equal(frame.tangent[0], Math.sign(i + 1 < xs.length ? xs[i + 1] - xs[i] : xs[i] - xs[i - 1]))
    }
  }
  assert.throws(() => buildGeometryPathFrames([origin, [1e80, 0, 0]]), RangeError)
})

test('stationary paths, vertical runs, near reversals and subnormal spans stay finite', () => {
  for (const points of [[x], [x, x, x], [origin, [0, 0, 1], [1e-12, 0, 0]], [origin, [1e-40, 0, 0]]]) {
    for (const closed of [false, true]) {
      const path = buildPathFrames(points, { closed })
      for (let i = 0; i <= 20; i++) check(samplePathAt(path, i / 20))
    }
  }
  assert.deepEqual([...samplePathAt(buildPathFrames([x]), 0.5).position], x)
})

test('sampling is byte-repeatable, independent of sample order, source edits and output edits', () => {
  const points = loop.map(p => new Float32Array(p))
  const path = buildPathFrames(points, { closed: true })
  const copy = buildPathFrames(loop, { closed: true })
  points[1].fill(9)
  const previous = samplePathAt(path, 0.4)
  previous.normal.fill(0)
  previous.position.fill(0)
  for (const u of [0.99, 0.4, 0.1, 0.99]) {
    const a = samplePathAt(path, u), b = samplePathAt(copy, u)
    check(a)
    for (const k of ['position', 'tangent', 'normal', 'binormal']) {
      assert.deepEqual(Buffer.from(a[k].buffer), Buffer.from(b[k].buffer))
    }
  }
})

test('world and pixel widths produce world half-widths with a one-pixel coverage floor', () => {
  const pixels = { units: 'pixels', worldUnitsPerPixel: 0.25 }
  assert.equal(pathHalfWidth(4, pixels), 0.5)
  assert.equal(pathHalfWidth(4, { ...pixels, units: 'world' }), 2)
  assert.equal(pathHalfWidth(0.1, pixels), 0.125)
  assert.equal(pathHalfWidth(0, pixels), 0)
  for (const bad of [-1, NaN, Infinity]) assert.throws(() => pathHalfWidth(bad, pixels))
  assert.throws(() => pathHalfWidth(1, { ...pixels, units: 'unknown' }))
  assert.throws(() => pathHalfWidth(1, { ...pixels, worldUnitsPerPixel: 0 }))
})

test('near clipping preserves the intersection in both orders across extreme depths', () => {
  const a = [1e20, 0, 1e20], b = [0, 0, -2]
  const visible = [new Float32Array([1, 0, -1]), new Float32Array(b)]
  assert.deepEqual(clipPathSegmentNear(a, b, 1), visible)
  assert.deepEqual(clipPathSegmentNear(b, a, 1), [...visible].reverse())
})

test('near clipping keeps the plane offset between two distant endpoints', () => {
  const d = 2 ** 60
  const a = [d, -d, d], b = [-d, d, -d]
  const hit = new Float32Array([-1, 1, -1])
  assert.deepEqual(clipPathSegmentNear(a, b, 1)[0], hit)
  assert.deepEqual(clipPathSegmentNear(b, a, 1)[1], hit)
})

test('clip in negative-Z view space before projection, preserving winding and discarding collapsed segments', () => {
  const a = [0, 0, 1], b = [4, 8, -3], hit = [2, 4, -1]
  const visible = [new Float32Array(hit), new Float32Array(b)]
  assert.deepEqual(clipPathSegmentNear(a, b, 1), visible)
  assert.deepEqual(clipPathSegmentNear(b, a, 1), [...visible].reverse())
  assert.deepEqual(clipPathSegmentNear(hit, b, 1), visible)
  assert.equal(clipPathSegmentNear(a, hit, 1), null)
  assert.equal(clipPathSegmentNear(a, origin, 1), null)
  assert.equal(clipPathSegmentNear(b, b, 1), null)
  assert.throws(() => clipPathSegmentNear(a, b, 0))
  assert.throws(() => clipPathSegmentNear(a, b, NaN))
  assert.deepEqual(a, [0, 0, 1])
})

test('reject malformed and out-of-range geometry, ignore inherited options', () => {
  const path = buildPathFrames([origin, x], Object.create({ closed: true, twist: 1 }))
  assert.equal(path.closed, false)
  assert.deepEqual([...samplePathAt(path, 1).normal], [0, 1, 0])
  for (const points of [[], Array(1), [Array(3)], [[NaN, 0, 0]], [[-3e38, 0, 0], [3e38, 0, 0]]]) {
    assert.throws(() => buildPathFrames(points))
  }
  assert.throws(() => buildPathFrames([origin, x], { twist: Infinity }))
  assert.throws(() => samplePathAt(path, NaN))
  assert.throws(() => clipPathSegmentNear(origin, [0, 0, Infinity], 1))
})
