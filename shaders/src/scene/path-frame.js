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

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
]
const same = (a, b) => a.every((v, i) => v === b[i])
const mix = (a, b, t) => a.map((v, i) => (1 - t) * v + t * b[i])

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
    return [0, 1, 2].map(i => {
      if (!Object.hasOwn(value, i)) throw new TypeError('Expected an XYZ point')
      return convert(value[i])
    })
  }
  if (liveNumericTypedArrayLength(value) !== 3) throw new TypeError('Expected an XYZ point')
  return [0, 1, 2].map(i => convert(TYPED_ARRAY_AT.call(value, i)))
}

function unit(v) {
  const length = Math.hypot(...v)
  return v.map(x => x / length)
}

// Parallel transport through the shortest turn. At a reversal the turn
// axis is ambiguous, so retain the width axis on both sides of the cusp.
function transport(normal, from, to) {
  const axis = cross(from, to)
  const sine = Math.hypot(...axis)
  if (sine > 1e-10) {
    const n = unit(axis)
    const cosine = dot(from, to)
    const along = dot(normal, n) * (1 - cosine)
    const turn = cross(n, normal)
    normal = normal.map((v, i) => cosine * v + sine * turn[i] + along * n[i])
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
    if (!knots.length || !same(knots.at(-1).position, position)) {
      knots.push({ position: Object.freeze(position) })
    }
  }
  if (closed && knots.length > 1 && same(knots[0].position, knots.at(-1).position)) knots.pop()
  const count = knots.length
  const directions = []
  let length = 0
  for (let i = 0; i < count; i++) {
    const knot = knots[i]
    knot.distance = length
    if (count === 1 || (!closed && i === count - 1)) break
    const next = knots[(i + 1) % count].position
    const delta = next.map((v, k) => v - knot.position[k])
    const end = length + Math.hypot(...delta)
    if (!geometryOnly) {
      scalar(end)
      if (end === length) throw new RangeError('Path span below arc-length precision')
    }
    length = end
    directions.push(unit(delta))
  }

  for (let i = 0; i < count; i++) {
    const incoming = i ? directions[i - 1] : directions.at(closed ? -1 : 0) ?? [1, 0, 0]
    const outgoing = i < directions.length ? directions[i] : incoming
    const bisector = incoming.map((v, k) => v + outgoing[k])
    const reversal = Math.hypot(...bisector) <= 1e-8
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
    const start = knots[0], last = knots.at(-1)
    const end = transport(last.normal, last.tangent, start.tangent)
    const gap = Math.atan2(dot(start.tangent, cross(end, start.normal)), dot(end, start.normal)) - twist
    // Distribute only the shortest residual rotation, preserving whole turns.
    correction = Math.atan2(Math.sin(gap), Math.cos(gap))
    knots.push(Object.freeze({ ...start, distance: length }))
  }
  return Object.freeze({ knots: Object.freeze(knots), closed, length: geometryOnly ? length : Math.fround(length), twist, correction })
}

function frameAxes(path, tangent, normal, u) {
  // Ease the seam correction without adding roll velocity at either end.
  const angle = path.closed && u === 1 ? 0 : path.twist * u + path.correction * u * u * (3 - 2 * u)
  if (angle) {
    const side = cross(tangent, normal)
    const c = Math.cos(angle), s = Math.sin(angle)
    normal = normal.map((v, i) => c * v + s * side[i])
  }
  return {
    tangent: new Float32Array(tangent),
    normal: new Float32Array(normal),
    binormal: new Float32Array(cross(tangent, normal))
  }
}

/**
 * Geometry consumes knots in order, even when adjacent knots share a UV.
 * Keep length in double precision and never expose an unrepresentable arc
 * or use the rounded UV to recover a vertex's frame.
 */
export function buildGeometryPathFrames(points, options = {}) {
  const path = preparePath(points, options, true)
  return path.knots.map(({ tangent, normal, distance }) => {
    const u = path.length ? distance / path.length : 0
    return { ...frameAxes(path, tangent, normal, u), u: Math.fround(u) }
  })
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
    position: new Float32Array(position),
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
    const [lo, hi] = a[2] < b[2] ? [a, b] : [b, a]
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
  return same(a, b) ? null : [new Float32Array(a), new Float32Array(b)]
}
