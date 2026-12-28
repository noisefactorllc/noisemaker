import { Geometry } from './geometry.js'

const Y = [0, 1, 0]
const Z = [0, 0, 1]
const MAX_FLOAT = 3.4028234663852886e38

function dimension(value, fallback) {
  return typeof value === 'number' && Number.isFinite(Math.fround(value)) ? Math.abs(value) : fallback
}

function pointAt(values, offset) {
  const point = []
  for (let i = offset; i < offset + 3; i++) {
    const value = values?.[i]
    if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
      throw new RangeError('Expected finite float32 XYZ coordinates')
    }
    point.push(Math.fround(value))
  }
  return point
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
]
const offset = (a, b, scale) => [a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale]
const same = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2]

function unit(v) {
  const length = Math.hypot(...v)
  return [v[0] / length, v[1] / length, v[2] / length]
}

// An XY path starts facing +Z. Use a different reference near the pole.
function firstSide(tangent) {
  return unit(cross(Math.abs(tangent[2]) < 0.999 ? Z : Y, tangent))
}

// Rotate through the shortest arc between successive tangents. At an
// exact reversal keep the width axis fixed rather than exchanging rails.
function transport(side, from, to) {
  const axis = cross(from, to)
  const sine = Math.hypot(...axis)
  if (sine > 1e-10) {
    const n = unit(axis)
    const cosine = dot(from, to)
    const turn = cross(n, side)
    side = offset(side.map((v, i) => v * cosine + turn[i] * sine), n, dot(n, side) * (1 - cosine))
  }
  return unit(offset(side, to, -dot(side, to)))
}

// Each section is a pair of vertices across the width. U advances along
// the path and V runs from the negative to the positive rail.
function stripMesh(sections, segments) {
  const positions = new Float32Array(sections * 6)
  const normals = new Float32Array(sections * 6)
  const uvs = new Float32Array(sections * 4)
  const indices = new Uint32Array(segments * 6)
  let vertex = 0
  let index = 0
  function section(point, side, normal, width, u, connect) {
    if (connect) {
      indices.set([vertex - 2, vertex, vertex + 1, vertex - 2, vertex + 1, vertex - 1], index)
      index += 6
    }
    for (let v = 0; v <= 1; v++, vertex++) {
      for (let k = 0; k < 3; k++) {
        const value = point[k] + (v - 0.5) * width * side[k]
        positions[vertex * 3 + k] = Math.max(-MAX_FLOAT, Math.min(MAX_FLOAT, value))
      }
      normals.set(normal, vertex * 3)
      uvs[vertex * 2] = u
      uvs[vertex * 2 + 1] = v
    }
  }
  return {
    section,
    finish: () => new Geometry({ positions, normals, uvs, indices }).deindex()
  }
}

export function buildBillboardQuad({ width, height } = {}) {
  const half = dimension(width, 1) / 2
  const h = dimension(height, 1)
  const mesh = stripMesh(2, 1)
  mesh.section([-half, 0, 0], Y, Z, h, 0, false)
  mesh.section([half, 0, 0], Y, Z, h, 1, true)
  return mesh.finish()
}

export function buildLineStripGeometry({ points, width, closed } = {}) {
  return buildRibbonGeometry({ points, width, closed })
}

// Widths are full local-space widths at the original point indices.
// Twist is the total angle in radians along the centerline.
export function buildRibbonGeometry({ points = [], width, widths, closed = false, twist = 0 } = {}) {
  const path = []
  const base = dimension(width, 1)
  for (let i = 0; i < points.length; i++) {
    const point = pointAt(points[i], 0)
    if (path.length && same(path[path.length - 1].point, point)) continue
    path.push({ point, width: dimension(widths?.[i], base) })
  }
  if (closed && path.length > 1 && same(path[0].point, path[path.length - 1].point)) path.pop()
  const count = path.length
  if (count < 2) return stripMesh(0, 0).finish()
  const loop = closed && count > 2
  const segments = loop ? count : count - 1
  const directions = []
  const distance = [0]
  for (let i = 0; i < segments; i++) {
    const delta = offset(path[(i + 1) % count].point, path[i].point, -1)
    directions.push(unit(delta))
    distance.push(distance[i] + Math.hypot(...delta))
  }

  const tangents = []
  const sides = []
  for (let i = 0; i < count; i++) {
    const incoming = directions[i - 1] ?? directions[loop ? segments - 1 : 0]
    const outgoing = directions[i] ?? incoming
    const bisector = offset(incoming, outgoing, 1)
    const tangent = Math.hypot(...bisector) > 1e-8 ? unit(bisector) : outgoing
    tangents.push(tangent)
    sides.push(i ? transport(sides[i - 1], tangents[i - 1], tangent) : firstSide(tangent))
  }

  const angle = Number.isFinite(twist) ? twist : 0
  let correction = 0
  if (loop) {
    // Transport around the final bend, then unwind the residual roll and
    // fractional turn smoothly over arc length. Keep full authored turns.
    const end = transport(sides[count - 1], tangents[count - 1], tangents[0])
    const roll = Math.atan2(dot(tangents[0], cross(end, sides[0])), dot(end, sides[0]))
    const gap = roll - angle
    correction = Math.atan2(Math.sin(gap), Math.cos(gap))
  }

  const mesh = stripMesh(segments + 1, segments)
  for (let i = 0; i <= segments; i++) {
    const j = i % count
    const u = distance[i] / distance[segments]
    const spin = j === 0 ? 0 : angle * u + correction * u * u * (3 - 2 * u)
    const normal = cross(tangents[j], sides[j])
    const cosine = Math.cos(spin)
    const sine = Math.sin(spin)
    const side = sides[j].map((v, k) => v * cosine + normal[k] * sine)
    mesh.section(path[j].point, side, cross(tangents[j], side), path[j].width, u, i > 0)
  }
  return mesh.finish()
}

// Share an edge across triangles even when the source split the vertices
// for different face normals or texture coordinates.
export function buildWireframeEdgesGeometry({ positions = [], width } = {}) {
  if (positions.length % 9 !== 0) throw new RangeError('Expected de-indexed XYZ triangles')
  const edges = new Map()
  for (let i = 0; i < positions.length; i += 9) {
    const triangle = [pointAt(positions, i), pointAt(positions, i + 3), pointAt(positions, i + 6)]
    const keys = triangle.map(point => point.join(','))
    for (let j = 0; j < 3; j++) {
      const k = (j + 1) % 3
      const a = keys[j]
      const b = keys[k]
      if (a === b) continue
      const key = a < b ? a + ':' + b : b + ':' + a
      if (!edges.has(key)) edges.set(key, [triangle[j], triangle[k]])
    }
  }
  const mesh = stripMesh(edges.size * 2, edges.size)
  const w = dimension(width, 1)
  for (const [a, b] of edges.values()) {
    const tangent = unit(offset(b, a, -1))
    const side = firstSide(tangent)
    const normal = cross(tangent, side)
    mesh.section(a, side, normal, w, 0, false)
    mesh.section(b, side, normal, w, 1, true)
  }
  return mesh.finish()
}
