import { ownOption } from './node.js'

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

function liveNumericTypedArrayLength(value) {
  const tag = TYPED_ARRAY_TAG.call(value)
  if (tag === undefined || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
  try {
    TYPED_ARRAY_AT.call(value, 0)
    return TYPED_ARRAY_LENGTH.call(value)
  } catch {
    return -1
  }
}

function appendOwnArrayItem(array, value) {
  Object.defineProperty(array, array.length, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

function vec3ToFloat32(a) {
  const out = new Float32Array(3)
  out[0] = a[0]
  out[1] = a[1]
  out[2] = a[2]
  return out
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
]
const same = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2]
const mix = (a, b, t) => [
  (1 - t) * a[0] + t * b[0],
  (1 - t) * a[1] + t * b[1],
  (1 - t) * a[2] + t * b[2]
]

function scalar(value) {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
    throw new RangeError('Expected a finite Float32 path parameter')
  }
  return value
}

function point(value) {
  return readVector(value, x => Math.fround(scalar(x)))
}

function readVector(value, convert = scalar) {
  if (Array.isArray(value)) {
    if (value.length !== 3) throw new TypeError('Expected an XYZ point')
    if (!Object.hasOwn(value, 0)) throw new TypeError('Expected an XYZ point')
    const x = convert(value[0])
    if (!Object.hasOwn(value, 1)) throw new TypeError('Expected an XYZ point')
    const y = convert(value[1])
    if (!Object.hasOwn(value, 2)) throw new TypeError('Expected an XYZ point')
    const z = convert(value[2])
    return [x, y, z]
  }
  if (liveNumericTypedArrayLength(value) !== 3) throw new TypeError('Expected an XYZ point')
  return [
    convert(TYPED_ARRAY_AT.call(value, 0)),
    convert(TYPED_ARRAY_AT.call(value, 1)),
    convert(TYPED_ARRAY_AT.call(value, 2))
  ]
}

function unit(v) {
  const length = Math.hypot(v[0], v[1], v[2])
  return [v[0] / length, v[1] / length, v[2] / length]
}

// Parallel transport through the shortest turn. At a reversal the turn
// axis is ambiguous, so retain the width axis on both sides of the cusp.
function transport(normal, from, to) {
  const axis = cross(from, to)
  const sine = Math.hypot(axis[0], axis[1], axis[2])
  if (sine > 1e-10) {
    const n = unit(axis)
    const cosine = dot(from, to)
    const along = dot(normal, n) * (1 - cosine)
    const turn = cross(n, normal)
    normal = [
      cosine * normal[0] + sine * turn[0] + along * n[0],
      cosine * normal[1] + sine * turn[1] + along * n[1],
      cosine * normal[2] + sine * turn[2] + along * n[2],
    ]
  }
  return unit(cross(cross(to, normal), to))
}

/**
 * Prepare an arc-length table for repeated sampling. The normal points
 * across a ribbon, the binormal out of its face. Twist is in radians.
 */
export function buildPathFrames(points, options = {}) {
  return preparePath(points, options, false)
}

function pathArrayLength(items) {
  const length = Array.isArray(items) ? items.length : 0
  return Number.isInteger(length) && length > 0 && length <= 0xFFFFFFFF ? length : 0
}

function preparePath(points, options, geometryOnly) {
  const pointCount = pathArrayLength(points)
  if (!pointCount) throw new RangeError('Expected a nonempty path')
  const closed = ownOption(options, 'closed', false)
  if (typeof closed !== 'boolean') throw new TypeError('Expected a boolean closed option')
  const twist = ownOption(options, 'twist', 0)
  if (!Number.isFinite(twist)) throw new RangeError('Expected finite path twist')
  if (!geometryOnly) scalar(twist)
  const knots = []
  for (let i = 0; i < pointCount; i++) {
    if (!Object.hasOwn(points, i)) throw new TypeError('Missing path point')
    const position = point(points[i])
    if (!knots.length || !same(knots[knots.length - 1].position, position)) {
      appendOwnArrayItem(knots, { position: Object.freeze(position) })
    }
  }
  if (closed && knots.length > 1 && same(knots[0].position, knots[knots.length - 1].position)) {
    knots.length -= 1
  }
  const count = knots.length
  const directions = []
  let length = 0
  for (let i = 0; i < count; i++) {
    const knot = knots[i]
    knot.distance = length
    if (count === 1 || (!closed && i === count - 1)) break
    const next = knots[(i + 1) % count].position
    const delta = [
      next[0] - knot.position[0],
      next[1] - knot.position[1],
      next[2] - knot.position[2],
    ]
    const end = length + Math.hypot(delta[0], delta[1], delta[2])
    if (!geometryOnly) {
      scalar(end)
      if (end === length) throw new RangeError('Path span below arc-length precision')
    }
    length = end
    appendOwnArrayItem(directions, unit(delta))
  }

  for (let i = 0; i < count; i++) {
    const incoming = i
      ? directions[i - 1]
      : (directions.length ? directions[closed ? directions.length - 1 : 0] : [1, 0, 0])
    const outgoing = i < directions.length ? directions[i] : incoming
    const bisector = [
      incoming[0] + outgoing[0],
      incoming[1] + outgoing[1],
      incoming[2] + outgoing[2],
    ]
    const reversal = Math.hypot(bisector[0], bisector[1], bisector[2]) <= 1e-8
    const tangent = reversal ? outgoing : unit(bisector)
    if (reversal) knots[i].incoming = Object.freeze(incoming)
    const previous = i ? knots[i - 1] : null
    const normal = previous ? transport(previous.normal, previous.tangent, tangent)
      : unit(cross(Math.abs(tangent[2]) < 0.999 ? [0, 0, 1] : [0, 1, 0], tangent))
    knots[i].tangent = Object.freeze(tangent)
    knots[i].normal = Object.freeze(normal)
    Object.freeze(knots[i])
  }

  let correction = 0
  if (closed && count > 1) {
    const start = knots[0], last = knots[knots.length - 1]
    const end = transport(last.normal, last.tangent, start.tangent)
    const gap = Math.atan2(dot(start.tangent, cross(end, start.normal)), dot(end, start.normal)) - twist
    // Distribute only the shortest residual rotation, preserving whole turns.
    correction = Math.atan2(Math.sin(gap), Math.cos(gap))
    appendOwnArrayItem(knots, Object.freeze({ ...start, distance: length }))
  }
  return Object.freeze({ knots: Object.freeze(knots), closed, length: geometryOnly ? length : Math.fround(length), twist, correction })
}

function frameAxes(path, tangent, normal, u) {
  // Ease the seam correction without adding roll velocity at either end.
  const angle = path.closed && u === 1 ? 0 : path.twist * u + path.correction * u * u * (3 - 2 * u)
  if (angle) {
    const side = cross(tangent, normal)
    const c = Math.cos(angle), s = Math.sin(angle)
    normal = [
      c * normal[0] + s * side[0],
      c * normal[1] + s * side[1],
      c * normal[2] + s * side[2],
    ]
  }
  return {
    tangent: vec3ToFloat32(tangent),
    normal: vec3ToFloat32(normal),
    binormal: vec3ToFloat32(cross(tangent, normal))
  }
}

/**
 * Geometry consumes knots in order, even when adjacent knots share a UV.
 * Keep length in double precision and never expose an unrepresentable arc
 * or use the rounded UV to recover a vertex's frame.
 */
export function buildGeometryPathFrames(points, options = {}) {
  const path = preparePath(points, options, true)
  const out = []
  for (let i = 0; i < path.knots.length; i++) {
    const { tangent, normal, distance } = path.knots[i]
    const u = path.length ? distance / path.length : 0
    appendOwnArrayItem(out, { ...frameAxes(path, tangent, normal, u), u: Math.fround(u) })
  }
  return out
}

function validatePath(path) {
  if (!path || typeof path !== 'object' || Array.isArray(path)) {
    throw new TypeError('Expected a prepared path')
  }
  const knots = ownOption(path, 'knots')
  const count = pathArrayLength(knots)
  if (!count) {
    throw new TypeError('Expected a prepared path')
  }
  const closed = ownOption(path, 'closed', false)
  if (typeof closed !== 'boolean') {
    throw new TypeError('Expected a boolean closed option')
  }
  const twist = ownOption(path, 'twist', 0)
  if (typeof twist !== 'number' || !Number.isFinite(twist)) {
    throw new RangeError('Expected finite path twist')
  }
  const correction = ownOption(path, 'correction', 0)
  if (typeof correction !== 'number' || !Number.isFinite(correction)) {
    throw new RangeError('Expected finite path correction')
  }
  return { knots, count, closed, twist, correction }
}

function readKnot(knots, index) {
  if (!Object.hasOwn(knots, index)) throw new TypeError('Missing path knot')
  const knot = knots[index]
  if (!knot || typeof knot !== 'object' || Array.isArray(knot) || ArrayBuffer.isView(knot)) {
    throw new TypeError('Expected a path knot object')
  }
  return { knot, distance: scalar(ownOption(knot, 'distance')) }
}

/** Preserve the exact knot frame when neighboring distances share a ratio. */
export function samplePathKnot(path, index) {
  const validated = validatePath(path)
  const { knots, count } = validated
  if (!Number.isInteger(index) || index < 0 || index >= count || !Object.hasOwn(knots, index)) {
    throw new RangeError('Path knot index out of bounds')
  }
  const { knot, distance } = readKnot(knots, index)
  const tangent = readVector(ownOption(knot, 'tangent'))
  const normal = readVector(ownOption(knot, 'normal'))
  const length = index === count - 1 ? distance : readKnot(knots, count - 1).distance
  const u = length ? distance / length : 0
  return { ...frameAxes(validated, tangent, normal, u), arcLength: Math.fround(distance), u: Math.fround(u) }
}

/** Sample by normalized arc length. A closed endpoint retains u=1 for UVs. */
export function samplePathAt(path, u) {
  const validated = validatePath(path)
  const { knots, count, closed } = validated
  scalar(u)
  if (closed && (u < 0 || u > 1)) u -= Math.floor(u)
  else u = Math.max(0, Math.min(1, u))
  // Search in the caller's normalized space. Multiplying a knot ratio by
  // the length can round to the incoming side of a reversal.
  const last = readKnot(knots, count - 1)
  const length = last.distance
  // Keep the two bounding samples so the search and interpolation agree
  // even when a knot or distance comes from an accessor.
  let low = 0, high = count - 1
  let a = count === 1 ? last : null, b = null
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const sample = mid === count - 1 ? last : readKnot(knots, mid)
    if (sample.distance / length > u) {
      high = mid - 1
      b = sample
    } else {
      low = mid
      a = sample
    }
  }
  a ??= readKnot(knots, 0)
  const distance = length && u === a.distance / length ? a.distance : length * u
  let position = readVector(ownOption(a.knot, 'position'))
  let tangent = readVector(ownOption(a.knot, 'tangent'))
  let normal = readVector(ownOption(a.knot, 'normal'))
  if (b && distance > a.distance) {
    const t = (distance - a.distance) / (b.distance - a.distance)
    position = mix(position, readVector(ownOption(b.knot, 'position')), t)
    // A reversal changes direction at the knot, not halfway along the span.
    const incoming = ownOption(b.knot, 'incoming')
    const end = readVector(incoming === undefined ? ownOption(b.knot, 'tangent') : incoming)
    if (dot(tangent, end) > -1 + 1e-12) {
      const from = tangent
      tangent = unit(mix(from, end, t))
      normal = transport(normal, from, tangent)
    }
  }
  return {
    position: vec3ToFloat32(position),
    ...frameAxes(validated, tangent, normal, u),
    arcLength: Math.fround(distance),
    u: Math.fround(u)
  }
}

/** Convert full width to world half-width at the sample's projected scale.
 * Positive strokes cover at least a pixel. Zero stays invisible.
 */
export function pathHalfWidth(width, options = {}) {
  const units = ownOption(options, 'units', 'world')
  const pixel = scalar(ownOption(options, 'worldUnitsPerPixel'))
  if (units !== 'pixels' && units !== 'world') throw new RangeError('Unknown width units')
  if (scalar(width) < 0 || Math.fround(pixel / 2) <= 0) throw new RangeError('Invalid path width or scale')
  if (width === 0) return 0
  const world = units === 'pixels' ? width * pixel : width
  return Math.fround(scalar(Math.max(world, pixel) / 2))
}

/** Clip ordered view-space endpoints against z = -near before projection. */
export function clipPathSegmentNear(start, end, near) {
  let a = point(start), b = point(end)
  const plane = -Math.fround(scalar(near))
  if (plane >= 0) throw new RangeError('Expected positive near distance')
  if (a[2] > plane && b[2] > plane) return null
  if (a[2] > plane || b[2] > plane) {
    const lo = a[2] < b[2] ? a : b
    const hi = a[2] < b[2] ? b : a
    const span = hi[2] - lo[2]
    const at = i => {
      // For distant endpoints on opposite sides, retain the plane offset
      // separately so it survives cancellation of the depth products.
      if (lo[2] < 2 * plane && hi[2] > -plane) {
        return (lo[i] * hi[2] - hi[i] * lo[2] + plane * (hi[i] - lo[i])) / span
      }
      return ((hi[2] - plane) * lo[i] + (plane - lo[2]) * hi[i]) / span
    }
    const hit = point([at(0), at(1), plane])
    if (a[2] > plane) a = hit
    else b = hit
  }
  return same(a, b) ? null : [vec3ToFloat32(a), vec3ToFloat32(b)]
}
