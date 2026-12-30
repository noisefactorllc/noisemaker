import { buildGeometryPathFrames } from '../scene/path-frame.js'
import { Geometry, isNumericArray } from './geometry.js'
import { numericViewLength } from '../scene/linalg.js'

const Y = [0, 1, 0]
const Z = [0, 0, 1]
const MAX_FLOAT = 3.4028234663852886e38

function dimension(value, fallback) {
  return typeof value === 'number' && Number.isFinite(Math.fround(value)) ? Math.abs(value) : fallback
}

function ownElement(values, index) {
  return values != null && Object.hasOwn(values, index) ? values[index] : undefined
}

function sourceLength(values) {
  if (values === undefined) return 0
  if (values === null) throw new TypeError('Expected an array of coordinates')
  if (ArrayBuffer.isView(values) && !isNumericArray(values)) throw new RangeError('Expected a numeric coordinate buffer')
  const length = ArrayBuffer.isView(values) ? numericViewLength(values) : ownElement(values, 'length')
  if (!Number.isSafeInteger(length) || length < 0) throw new RangeError('Expected a finite array length')
  return length
}

function pointAt(values, offset) {
  const point = []
  for (let i = offset; i < offset + 3; i++) {
    const value = ownElement(values, i)
    if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
      throw new RangeError('Expected finite float32 XYZ coordinates')
    }
    point.push(Math.fround(value))
  }
  return point
}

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

export function buildBillboardQuad(options = {}) {
  const width = ownElement(options, 'width')
  const height = ownElement(options, 'height')
  const half = dimension(width, 1) / 2
  const h = dimension(height, 1)
  const mesh = stripMesh(2, 1)
  mesh.section([-half, 0, 0], Y, Z, h, 0, false)
  mesh.section([half, 0, 0], Y, Z, h, 1, true)
  return mesh.finish()
}

export function buildLineStripGeometry(options = {}) {
  return buildRibbonGeometry({
    points: ownElement(options, 'points'),
    width: ownElement(options, 'width'),
    closed: ownElement(options, 'closed')
  })
}

// Widths are full local-space widths at the original point indices.
// Twist is the total angle in radians along the centerline.
export function buildRibbonGeometry(options = {}) {
  const points = ownElement(options, 'points')
  const width = ownElement(options, 'width')
  const widths = ownElement(options, 'widths')
  const closed = ownElement(options, 'closed')
  const twist = ownElement(options, 'twist')
  const path = []
  const base = dimension(width, 1)
  const length = sourceLength(points)
  for (let i = 0; i < length; i++) {
    const point = pointAt(ownElement(points, i), 0)
    if (path.length && same(path[path.length - 1].point, point)) continue
    path.push({ point, width: dimension(ownElement(widths, i), base) })
  }
  if (closed && path.length > 1 && same(path[0].point, path[path.length - 1].point)) path.pop()
  const count = path.length
  if (count < 2) return stripMesh(0, 0).finish()
  const frames = buildGeometryPathFrames(path.map(entry => entry.point), {
    closed: Boolean(closed && count > 2),
    twist: Number.isFinite(twist) ? twist : 0
  })
  const mesh = stripMesh(frames.length, frames.length - 1)
  for (let i = 0; i < frames.length; i++) {
    const { point, width } = path[i % count]
    const { normal, binormal, u } = frames[i]
    mesh.section(point, normal, binormal, width, u, i > 0)
  }
  return mesh.finish()
}

// Share an edge across triangles even when the source split the vertices
// for different face normals or texture coordinates.
export function buildWireframeEdgesGeometry(options = {}) {
  const positions = ownElement(options, 'positions')
  const width = ownElement(options, 'width')
  const length = sourceLength(positions)
  if (length % 9 !== 0) throw new RangeError('Expected de-indexed XYZ triangles')
  const edges = new Map()
  for (let i = 0; i < length; i += 9) {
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
