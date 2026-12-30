import { Geometry, meshTextureSize, packLoadedMesh } from './geometry.js'
import {
  buildBillboardQuad, buildLineStripGeometry, buildRibbonGeometry, buildWireframeEdgesGeometry
} from './non-solid.js'

const strips = new Map()
strips.set('billboard', buildBillboardQuad)
strips.set('sprite', buildBillboardQuad)
strips.set('line', buildLineStripGeometry)
strips.set('ribbon', buildRibbonGeometry)

const MAX_ARRAY_LENGTH = 0xFFFFFFFF
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function safeArrayLength(value) {
  if (!Array.isArray(value)) return -1
  const len = value.length
  return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : -1
}

function defineOwnIndex(array, index, value) {
  Object.defineProperty(array, index, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

function appendOwn1(array, a) {
  defineOwnIndex(array, array.length, a)
}

function appendOwn2(array, a, b) {
  const len = array.length
  defineOwnIndex(array, len, a)
  defineOwnIndex(array, len + 1, b)
}

function appendOwn3(array, a, b, c) {
  const len = array.length
  defineOwnIndex(array, len, a)
  defineOwnIndex(array, len + 1, b)
  defineOwnIndex(array, len + 2, c)
}

export function isTwoSidedMesh(node) {
  if (MAP_HAS.call(strips, ownOption(node, 'meshType'))) return true
  const params = ownOption(node, 'meshParams')
  return isRecord(params) && Object.hasOwn(params, 'wireframe')
}

// The strip builders return triangle lists. Use the same texture packing
// and vertex count as every other mesh, including for the instance budget.
function triangleList(attributes) {
  const indices = new Uint32Array(attributes.vertexCount)
  for (let i = 0; i < indices.length; i++) indices[i] = i
  return { geo: new Geometry({ ...attributes, indices }), vertexCount: attributes.vertexCount }
}

function trianglePositions(geo, vertexCount) {
  const deindex = geo.deindex
  if (typeof deindex === 'function') return Reflect.apply(deindex, geo, []).positions
  // Loaded slots expose an immutable generation through their packer.
  const { texWidth, texHeight } = meshTextureSize(vertexCount)
  const { positionData } = packLoadedMesh(geo, vertexCount, texWidth, texHeight)
  const positions = new Float32Array(vertexCount * 3)
  for (let i = 0; i < vertexCount; i++) {
    if (positionData[i * 4 + 3] !== 1) throw new RangeError('Loaded wireframe contains an invalid vertex')
    for (let k = 0; k < 3; k++) positions[i * 3 + k] = positionData[i * 4 + k]
  }
  return positions
}

/**
 * Shared upper tessellation bounds for primitive builders and scene compilation.
 * Prevents unbounded vertex allocation on direct API calls and DSL programs alike.
 */
export const MAX_PRIMITIVE_COUNTS = Object.freeze({
  segments: 512,
  tubeSegments: 512,
  rings: 256,
  subdivisions: 6,
  segX: 512,
  segY: 512
})

// The renderer and the pre-upload instance budget consume the same
// de-indexed vertex count, including the seam-split icosphere.
export function createMeshGeometry(meshType, meshParams) {
  const build = MAP_GET.call(strips, meshType)
  if (build) return triangleList(build(isRecord(meshParams) ? meshParams : undefined))
  let geo
  let loadedCount
  switch (meshType) {
    case 'sphere': geo = createSphere(meshParams); break
    case 'box': geo = createBox(meshParams); break
    case 'plane': geo = createPlane(meshParams); break
    case 'cylinder': geo = createCylinder(meshParams); break
    case 'torus': geo = createTorus(meshParams); break
    case 'cone': geo = createCone(meshParams); break
    case 'capsule': geo = createCapsule(meshParams); break
    case 'icosphere': geo = createIcosphere(meshParams, true); break
    case 'grid': geo = createGrid(meshParams); break
    case 'loaded':
      if (!isRecord(meshParams)) {
        throw new TypeError('Loaded mesh requires a resolved geometry descriptor object')
      }
      loadedCount = Object.hasOwn(meshParams, 'vertexCount') ? meshParams.vertexCount : undefined
      if (!Number.isSafeInteger(loadedCount) || loadedCount < 1) {
        throw new RangeError('Loaded mesh requires a positive safe integer vertexCount')
      }
      geo = meshParams
      break
    default: return null
  }
  if (isRecord(meshParams) && Object.hasOwn(meshParams, 'wireframe')) {
    const attributes = buildWireframeEdgesGeometry({ positions: trianglePositions(geo, loadedCount), width: meshParams.wireframe })
    if (!attributes.vertexCount) throw new RangeError('wireframe() requires at least one non-degenerate edge')
    return triangleList(attributes)
  }
  const vertexCount = loadedCount ?? geo.indices.length
  return { geo, vertexCount }
}

// Texture coordinates of the mesh primitives (sphere, box, plane, cylinder,
// torus, cone, capsule, icosphere, grid). A material samples a 2D program at uv with u to the right
// of the program and v to its top. Seen from outside, each face shows the
// program upright and unmirrored: u runs to the viewer's right, and v runs up
// on a face that stands. On a face that lies flat, v runs the way a viewer on
// the +Z side sees as up when looking down or up at it: toward -Z on a face
// that looks up, toward +Z on one that looks down. A torus wraps the program
// around its tube, so it is upright on the wall that faces away from the
// ring's axis and half-turned on the wall that faces the hole.

function finiteDimension(value, fallback) {
  return typeof value === 'number' && Number.isFinite(Math.fround(value)) ? value : fallback
}

// Scale both dimensions together only if their combined extent would
// overflow the position buffer. Preserve the aspect ratio for normals.
function fitDimensions(a, b, extent) {
  if (Number.isFinite(Math.fround(extent))) return [a, b]
  const scale = Math.max(Math.abs(a), Math.abs(b))
  return [a / scale, b / scale]
}

function clampedCount(n, min, fallback, max = Number.POSITIVE_INFINITY) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function ownOption(options, key, fallback = undefined) {
  if (!isRecord(options) || !Object.hasOwn(options, key)) {
    return fallback
  }
  const value = options[key]
  return value === undefined ? fallback : value
}

/**
 * Clamp a segment count to a whole number of at least three.
 *
 * Three is the smallest closed cross-section — the same floor the scene
 * compiler enforces on `segments`/`tubeSegments` — and anything below it
 * divides by zero and fills the buffers with NaN.
 * @param {number} n
 * @returns {number}
 */
function segmentCount(n, fallback = 32, max = MAX_PRIMITIVE_COUNTS.segments) {
  return clampedCount(n, 3, fallback, max)
}

/**
 * Create a UV sphere.
 * @param {object} opts
 * @param {number} [opts.radius=1]
 * @param {number} [opts.segments=32] - Number of longitude segments (and half for
 *   latitude), clamped to a whole number of at least 3
 * @returns {Geometry}
 */
export function createSphere(options = {}) {
  const radiusIn = ownOption(options, 'radius', 1)
  const segments = ownOption(options, 'segments', 32)
  const radius = Math.abs(finiteDimension(radiusIn, 1))
  const widthSegments = segmentCount(segments, 32)
  const heightSegments = Math.max(2, Math.floor(widthSegments / 2))

  const positions = []
  const normals = []
  const uvs = []
  const indices = []

  // Generate vertices
  for (let y = 0; y <= heightSegments; y++) {
    const v = y / heightSegments
    const phi = v * Math.PI // 0 to PI (top to bottom)

    for (let x = 0; x <= widthSegments; x++) {
      const u = x / widthSegments
      const theta = u * Math.PI * 2 // 0 to 2*PI

      const nx = -Math.sin(phi) * Math.cos(theta)
      const ny = Math.cos(phi)
      const nz = Math.sin(phi) * Math.sin(theta)

      appendOwn3(positions, nx * radius, ny * radius, nz * radius)
      appendOwn3(normals, nx, ny, nz)
      // The rows run from the top pole down, and v is 1 at the top.
      appendOwn2(uvs, u, 1 - v)
    }
  }

  // Generate indices
  for (let y = 0; y < heightSegments; y++) {
    for (let x = 0; x < widthSegments; x++) {
      const a = y * (widthSegments + 1) + x
      const b = a + 1
      const c = a + (widthSegments + 1)
      const d = c + 1

      // Skip degenerate triangles at the poles
      if (y !== 0) {
        appendOwn3(indices, a, c, b)
      }
      if (y !== heightSegments - 1) {
        appendOwn3(indices, b, c, d)
      }
    }
  }

  return new Geometry({ positions, normals, uvs, indices })
}

/**
 * Create a box (rectangular prism).
 * @param {object} opts
 * @param {number[]} [opts.size=[1,1,1]] - [width, height, depth]
 * @returns {Geometry}
 */
export function createBox(options = {}) {
  const size = ownOption(options, 'size', [1, 1, 1])
  const count = safeArrayLength(size)
  const dimension = i => finiteDimension(i < count && Object.hasOwn(size, i) ? size[i] : undefined, 1)
  const sx = dimension(0)
  const sy = dimension(1)
  const sz = dimension(2)
  const w = sx / 2
  const h = sy / 2
  const d = sz / 2

  // Each face: 4 unique vertices (for correct normals), 2 triangles
  // 6 faces * 4 verts = 24 vertices, 6 faces * 6 indices = 36 indices
  const positions = []
  const normals = []
  const uvs = []
  const indices = []

  // The uv of each corner, in the order a face lists its corners. Seen from
  // outside, the X faces start at the bottom right corner and the Z faces at
  // the bottom left; the Y faces start at the corner with the least x, at -Z
  // on the top face and at +Z on the bottom face.
  const xFaceUVs = [[1, 0], [0, 0], [0, 1], [1, 1]]
  const yFaceUVs = [[0, 1], [1, 1], [1, 0], [0, 0]]
  const zFaceUVs = [[0, 0], [0, 1], [1, 1], [1, 0]]

  const faces = [
    // +X
    { normal: [1, 0, 0], corners: [[w, -h, -d], [w, -h, d], [w, h, d], [w, h, -d]], uvs: xFaceUVs },
    // -X
    { normal: [-1, 0, 0], corners: [[-w, -h, d], [-w, -h, -d], [-w, h, -d], [-w, h, d]], uvs: xFaceUVs },
    // +Y
    { normal: [0, 1, 0], corners: [[-w, h, -d], [w, h, -d], [w, h, d], [-w, h, d]], uvs: yFaceUVs },
    // -Y
    { normal: [0, -1, 0], corners: [[-w, -h, d], [w, -h, d], [w, -h, -d], [-w, -h, -d]], uvs: yFaceUVs },
    // +Z
    { normal: [0, 0, 1], corners: [[-w, -h, d], [-w, h, d], [w, h, d], [w, -h, d]], uvs: zFaceUVs },
    // -Z
    { normal: [0, 0, -1], corners: [[w, -h, -d], [w, h, -d], [-w, h, -d], [-w, -h, -d]], uvs: zFaceUVs },
  ]

  for (let f = 0; f < faces.length; f++) {
    const face = faces[f]
    const baseIndex = f * 4

    for (let v = 0; v < 4; v++) {
      appendOwn3(positions, face.corners[v][0], face.corners[v][1], face.corners[v][2])
      appendOwn3(normals, face.normal[0], face.normal[1], face.normal[2])
      appendOwn2(uvs, face.uvs[v][0], face.uvs[v][1])
    }

    // Two triangles per face
    appendOwn3(indices, baseIndex, baseIndex + 2, baseIndex + 1)
    appendOwn3(indices, baseIndex, baseIndex + 3, baseIndex + 2)
  }

  return new Geometry({ positions, normals, uvs, indices })
}

/**
 * Create a plane (XZ plane, normal pointing +Y).
 * @param {object} opts
 * @param {number} [opts.width=1]
 * @param {number} [opts.height=1]
 * @returns {Geometry}
 */
export function createPlane(options = {}) {
  const widthIn = ownOption(options, 'width', 1)
  const heightIn = ownOption(options, 'height', 1)
  const width = finiteDimension(widthIn, 1)
  const height = finiteDimension(heightIn, 1)
  const hw = width / 2
  const hh = height / 2

  const positions = [
    -hw, 0, -hh,
     hw, 0, -hh,
     hw, 0,  hh,
    -hw, 0,  hh,
  ]

  const normals = [
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]

  // v is 1 along the -Z edge: the far edge for a viewer on the +Z side.
  const uvs = [
    0, 1,
    1, 1,
    1, 0,
    0, 0,
  ]

  const indices = [
    0, 2, 1,
    0, 3, 2,
  ]

  return new Geometry({ positions, normals, uvs, indices })
}

/**
 * Create a cylinder with caps.
 * @param {object} opts
 * @param {number} [opts.radius=1]
 * @param {number} [opts.height=2]
 * @param {number} [opts.segments=32] - Clamped to a whole number of at least 3
 * @returns {Geometry}
 */
export function createCylinder(options = {}) {
  const radiusIn = ownOption(options, 'radius', 1)
  const heightIn = ownOption(options, 'height', 2)
  const segmentsIn = ownOption(options, 'segments', 32)
  const radius = Math.abs(finiteDimension(radiusIn, 1))
  const height = Math.abs(finiteDimension(heightIn, 2))
  const segments = segmentCount(segmentsIn, 32)
  const positions = []
  const normals = []
  const uvs = []
  const indices = []

  const halfH = height / 2

  // --- Side ---
  for (let i = 0; i <= segments; i++) {
    const u = i / segments
    const theta = u * Math.PI * 2

    const nx = Math.cos(theta)
    const nz = Math.sin(theta)

    // The angle runs to the left seen from outside, so u falls with it.
    // Bottom vertex of side
    appendOwn3(positions, nx * radius, -halfH, nz * radius)
    appendOwn3(normals, nx, 0, nz)
    appendOwn2(uvs, 1 - u, 0)

    // Top vertex of side
    appendOwn3(positions, nx * radius, halfH, nz * radius)
    appendOwn3(normals, nx, 0, nz)
    appendOwn2(uvs, 1 - u, 1)
  }

  // Side indices
  for (let i = 0; i < segments; i++) {
    const a = i * 2
    const b = a + 1
    const c = a + 2
    const d = a + 3

    appendOwn3(indices, a, b, c)
    appendOwn3(indices, b, d, c)
  }

  // --- Top cap ---
  const topCenterIdx = positions.length / 3
  appendOwn3(positions, 0, halfH, 0)
  appendOwn3(normals, 0, 1, 0)
  appendOwn2(uvs, 0.5, 0.5)

  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2
    const nx = Math.cos(theta)
    const nz = Math.sin(theta)

    appendOwn3(positions, nx * radius, halfH, nz * radius)
    appendOwn3(normals, 0, 1, 0)
    appendOwn2(uvs, nx * 0.5 + 0.5, 0.5 - nz * 0.5)
  }

  for (let i = 0; i < segments; i++) {
    appendOwn3(indices, topCenterIdx, topCenterIdx + 2 + i, topCenterIdx + 1 + i)
  }

  // --- Bottom cap ---
  const botCenterIdx = positions.length / 3
  appendOwn3(positions, 0, -halfH, 0)
  appendOwn3(normals, 0, -1, 0)
  appendOwn2(uvs, 0.5, 0.5)

  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2
    const nx = Math.cos(theta)
    const nz = Math.sin(theta)

    appendOwn3(positions, nx * radius, -halfH, nz * radius)
    appendOwn3(normals, 0, -1, 0)
    appendOwn2(uvs, nx * 0.5 + 0.5, nz * 0.5 + 0.5)
  }

  for (let i = 0; i < segments; i++) {
    // Reversed winding for bottom cap
    appendOwn3(indices, botCenterIdx, botCenterIdx + 1 + i, botCenterIdx + 2 + i)
  }

  return new Geometry({ positions, normals, uvs, indices })
}

/**
 * Create a torus.
 * @param {object} opts
 * @param {number} [opts.radius=1] - Distance from center of torus to center of tube
 * @param {number} [opts.tube=0.4] - Radius of the tube
 * @param {number} [opts.segments=32] - Main ring segments, clamped to at least 3
 * @param {number} [opts.tubeSegments=16] - Tube cross-section segments, clamped to at least 3
 * @returns {Geometry}
 */
export function createTorus(options = {}) {
  const radiusIn = ownOption(options, 'radius', 1)
  const tubeIn = ownOption(options, 'tube', 0.4)
  const segmentsIn = ownOption(options, 'segments', 32)
  const tubeSegmentsIn = ownOption(options, 'tubeSegments', 16)
  const r = Number.isFinite(radiusIn) ? Math.abs(radiusIn) : 1
  const t = Number.isFinite(tubeIn) ? tubeIn : 0.4
  const fittedTorus = fitDimensions(r, t, r + Math.abs(t))
  const radius = fittedTorus[0]
  const tube = fittedTorus[1]
  const segments = segmentCount(segmentsIn, 32)
  const tubeSegments = segmentCount(tubeSegmentsIn, 16, MAX_PRIMITIVE_COUNTS.tubeSegments)
  const positions = []
  const normals = []
  const uvs = []
  const indices = []

  for (let j = 0; j <= segments; j++) {
    const u = j / segments
    const theta = u * Math.PI * 2 // angle around the main ring
    const cosTheta = Math.cos(theta)
    const sinTheta = Math.sin(theta)

    for (let i = 0; i <= tubeSegments; i++) {
      const v = i / tubeSegments
      const phi = v * Math.PI * 2 // angle around the tube
      const cosPhi = Math.cos(phi)
      const sinPhi = Math.sin(phi)

      // Position on the torus surface
      const radial = radius + tube * cosPhi
      const x = radial * cosTheta
      const y = tube * sinPhi
      const z = radial * sinTheta

      appendOwn3(positions, x, y, z)

      // Analytical outward unit normal from the ring center to the surface point.
      // Computing directly from (phi, theta) avoids Float64 cancellation in x - cx
      // when radius >> tube and overflow when radius + tube exceeds MAX_VALUE.
      if (tube !== 0) {
        const sign = tube < 0 ? -1 : 1
        appendOwn3(normals, sign * cosPhi * cosTheta, sign * sinPhi, sign * cosPhi * sinTheta)
      } else {
        // A zero-radius tube collapses the surface onto the ring, where the
        // surface normal is undefined; point it outward instead of dividing
        // by zero.
        appendOwn3(normals, cosTheta, 0, sinTheta)
      }

      // The ring angle runs to the left seen from outside, so u falls with it.
      appendOwn2(uvs, 1 - u, v)
    }
  }

  // Generate indices
  for (let j = 0; j < segments; j++) {
    for (let i = 0; i < tubeSegments; i++) {
      const a = j * (tubeSegments + 1) + i
      const b = a + 1
      const c = a + (tubeSegments + 1)
      const d = c + 1

      appendOwn3(indices, a, b, c)
      appendOwn3(indices, b, d, c)
    }
  }

  return new Geometry({ positions, normals, uvs, indices })
}

/** XY grid with the winding and UVs of a plane rotated +90 degrees about X. */
export function createGrid(options = {}) {
  const width = ownOption(options, 'width', 1)
  const height = ownOption(options, 'height', 1)
  const segX = ownOption(options, 'segX', 1)
  const segY = ownOption(options, 'segY', 1)
  const cols = clampedCount(segX, 1, 1, MAX_PRIMITIVE_COUNTS.segX)
  const rows = clampedCount(segY, 1, 1, MAX_PRIMITIVE_COUNTS.segY)
  const w = finiteDimension(width, 1)
  const h = finiteDimension(height, 1)
  const positions = []
  const normals = []
  const uvs = []
  const indices = []
  for (let y = 0; y <= rows; y++) {
    const v = 1 - y / rows
    for (let x = 0; x <= cols; x++) {
      const u = x / cols
      appendOwn3(positions, (u - 0.5) * w, (v - 0.5) * h, 0)
      appendOwn3(normals, 0, 0, 1)
      appendOwn2(uvs, u, v)
      if (x < cols && y < rows) {
        const top = y * (cols + 1) + x
        const bottom = top + cols + 1
        appendOwn3(indices, top, bottom + 1, top + 1)
        appendOwn3(indices, top, bottom, bottom + 1)
      }
    }
  }
  return new Geometry({ positions, normals, uvs, indices })
}

/**
 * Create a cone with a base cap. Apex at +height/2, base at -height/2.
 * @param {object} opts
 * @param {number} [opts.radius=1] - Base radius
 * @param {number} [opts.height=2]
 * @param {number} [opts.segments=32] - Clamped to a whole number of at least 3
 * @returns {Geometry}
 */
export function createCone(options = {}) {
  const radiusIn = ownOption(options, 'radius', 1)
  const heightIn = ownOption(options, 'height', 2)
  const segmentsIn = ownOption(options, 'segments', 32)
  const r = Number.isFinite(radiusIn) ? Math.abs(radiusIn) : 1
  const h = Number.isFinite(heightIn) ? Math.abs(heightIn) : 2
  const fittedCone = fitDimensions(r, h, Math.max(r, h / 2))
  const radius = fittedCone[0]
  const height = fittedCone[1]
  const segments = segmentCount(segmentsIn, 32)
  const positions = []
  const normals = []
  const uvs = []
  const indices = []

  const halfH = height / 2

  // Slope normal components: radial and vertical parts of the side normal.
  // Rescale by max(|radius|, |height|) so Math.hypot never overflows to Infinity
  // or underflows to 0 on extreme finite dimensions.
  const slopeScale = Math.max(Math.abs(radius), Math.abs(height))
  let nRadial = 1
  let nUp = 0
  if (slopeScale > 0) {
    const sr = radius / slopeScale
    const sh = height / slopeScale
    const slope = Math.hypot(sr, sh)
    nRadial = sh / slope
    nUp = sr / slope
  }

  // --- Side ---
  // The apex is duplicated per segment boundary so each side triangle gets a
  // normal pointing along its own slope instead of a meaningless averaged one.
  for (let i = 0; i <= segments; i++) {
    const u = i / segments
    const theta = u * Math.PI * 2

    const cx = Math.cos(theta)
    const cz = Math.sin(theta)

    // Base vertex
    appendOwn3(positions, cx * radius, -halfH, cz * radius)
    appendOwn3(normals, cx * nRadial, nUp, cz * nRadial)
    appendOwn2(uvs, 1 - u, 0)

    // Apex vertex, normal taken at the midpoint of the segment it spans
    const thetaMid = ((i + 0.5) / segments) * Math.PI * 2
    appendOwn3(positions, 0, halfH, 0)
    appendOwn3(normals, Math.cos(thetaMid) * nRadial, nUp, Math.sin(thetaMid) * nRadial)
    appendOwn2(uvs, 1 - (i + 0.5) / segments, 1)
  }

  for (let i = 0; i < segments; i++) {
    const base = i * 2
    appendOwn3(indices, base, base + 1, base + 2)
  }

  // --- Base cap ---
  const capCenterIdx = positions.length / 3
  appendOwn3(positions, 0, -halfH, 0)
  appendOwn3(normals, 0, -1, 0)
  appendOwn2(uvs, 0.5, 0.5)

  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2
    const cx = Math.cos(theta)
    const cz = Math.sin(theta)

    appendOwn3(positions, cx * radius, -halfH, cz * radius)
    appendOwn3(normals, 0, -1, 0)
    appendOwn2(uvs, cx * 0.5 + 0.5, cz * 0.5 + 0.5)
  }

  for (let i = 0; i < segments; i++) {
    appendOwn3(indices, capCenterIdx, capCenterIdx + 1 + i, capCenterIdx + 2 + i)
  }

  return new Geometry({ positions, normals, uvs, indices })
}

/**
 * Create a capsule: a cylinder along Y capped by two hemispheres.
 * `height` is the total extent along Y, so the cylindrical mid-section is
 * height - 2 * radius (clamped at zero, where the capsule becomes a sphere).
 * @param {object} opts
 * @param {number} [opts.radius=0.5]
 * @param {number} [opts.height=2] - Total height including both caps
 * @param {number} [opts.segments=32] - Segments around the axis, clamped to at least 3
 * @param {number} [opts.rings=8] - Latitude rings per hemisphere, clamped to at least 1
 * @returns {Geometry}
 */
export function createCapsule(options = {}) {
  const radiusIn = ownOption(options, 'radius', 0.5)
  const heightIn = ownOption(options, 'height', 2)
  const segmentsIn = ownOption(options, 'segments', 32)
  const ringsIn = ownOption(options, 'rings', 8)
  const r = Number.isFinite(radiusIn) ? Math.abs(radiusIn) : 0.5
  const h = Number.isFinite(heightIn) ? heightIn : 2
  const fittedCapsule = fitDimensions(r, h, r + Math.max(0, h / 2 - r))
  const radius = fittedCapsule[0]
  const height = fittedCapsule[1]
  const segments = segmentCount(segmentsIn, 32)
  // One ring per hemisphere is the minimum: fewer leaves no latitude band at
  // all, and row/rings divides by zero.
  const rings = clampedCount(ringsIn, 1, 8, MAX_PRIMITIVE_COUNTS.rings)
  const positions = []
  const normals = []
  const uvs = []
  const indices = []

  const halfCyl = Math.max(0, height / 2 - radius)

  // At the minimum height the hemispheres share the equator. A second
  // equator would leave a zero-area band between coincident vertices.
  const lowerEquator = halfCyl === 0 ? rings : rings + 1
  const rowCount = lowerEquator + rings + 1
  const stride = segments + 1

  for (let row = 0; row < rowCount; row++) {
    const topHalf = row <= rings
    const t = topHalf ? row / rings : (row - lowerEquator) / rings
    const phi = topHalf
      ? t * Math.PI * 0.5
      : Math.PI * 0.5 + t * Math.PI * 0.5
    const yOffset = topHalf ? halfCyl : -halfCyl
    const v = row / (rowCount - 1)

    for (let x = 0; x <= segments; x++) {
      const u = x / segments
      const theta = u * Math.PI * 2

      const nx = -Math.sin(phi) * Math.cos(theta)
      const ny = Math.cos(phi)
      const nz = Math.sin(phi) * Math.sin(theta)

      appendOwn3(positions, nx * radius, ny * radius + yOffset, nz * radius)
      appendOwn3(normals, nx, ny, nz)
      appendOwn2(uvs, u, 1 - v)
    }
  }

  for (let row = 0; row < rowCount - 1; row++) {
    for (let x = 0; x < segments; x++) {
      const a = row * stride + x
      const b = a + 1
      const c = a + stride
      const d = c + 1

      // Skip degenerate triangles at the poles
      if (row !== 0) {
        appendOwn3(indices, a, c, b)
      }
      if (row !== rowCount - 2) {
        appendOwn3(indices, b, c, d)
      }
    }
  }

  return new Geometry({ positions, normals, uvs, indices })
}

/**
 * Create an icosphere: an icosahedron with each face recursively subdivided
 * and the resulting vertices projected onto the sphere. More uniform triangle
 * sizes than a UV sphere, and no pole pinching.
 * @param {object} opts
 * @param {number} [opts.radius=1]
 * @param {number} [opts.subdivisions=2] - Vertex count is 10 * 4^n + 2; clamped to a
 *   whole number of at least 0
 * @param {boolean} [splitSeam=false] - Duplicate vertices where a face needs a local longitude
 * @returns {Geometry}
 */
export function createIcosphere(options = {}, splitSeam = false) {
  const radiusIn = ownOption(options, 'radius', 1)
  const subdivisionsIn = ownOption(options, 'subdivisions', 2)
  const radius = Math.abs(finiteDimension(radiusIn, 1))
  // Zero is the bare icosahedron; fractional levels do not exist.
  const subdivisions = clampedCount(subdivisionsIn, 0, 2, MAX_PRIMITIVE_COUNTS.subdivisions)
  const t = (1 + Math.sqrt(5)) / 2

  const normalize = (v) => {
    const len = Math.hypot(v[0], v[1], v[2])
    return len > 0 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 0]
  }

  // Regular icosahedron: three mutually perpendicular golden rectangles
  const rawVerts = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
  ]
  const verts = []
  for (let i = 0; i < rawVerts.length; i++) appendOwn1(verts, normalize(rawVerts[i]))

  let tris = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]
  ]

  const midpointCache = new Map()
  const getMidpoint = (a, b) => {
    const key = `${Math.min(a, b)}_${Math.max(a, b)}`
    const cached = MAP_GET.call(midpointCache, key)
    if (cached !== undefined) return cached

    const va = verts[a]
    const vb = verts[b]
    const idx = verts.length
    appendOwn1(verts, normalize([
      (va[0] + vb[0]) / 2,
      (va[1] + vb[1]) / 2,
      (va[2] + vb[2]) / 2
    ]))
    MAP_SET.call(midpointCache, key, idx)
    return idx
  }

  for (let s = 0; s < subdivisions; s++) {
    const next = []
    for (let i = 0; i < tris.length; i++) {
      const tri = tris[i]
      const a = tri[0]
      const b = tri[1]
      const c = tri[2]
      const ab = getMidpoint(a, b)
      const bc = getMidpoint(b, c)
      const ca = getMidpoint(c, a)
      // All four children keep the parent's counter-clockwise winding
      appendOwn1(next, [a, ab, ca])
      appendOwn1(next, [b, bc, ab])
      appendOwn1(next, [c, ca, bc])
      appendOwn1(next, [ab, bc, ca])
    }
    tris = next
  }

  const positions = []
  const normals = []
  const uvs = []

  for (let i = 0; i < verts.length; i++) {
    const v = verts[i]
    appendOwn3(positions, v[0] * radius, v[1] * radius, v[2] * radius)
    appendOwn3(normals, v[0], v[1], v[2])
    // Start with the shared spherical mapping before assigning face-local UVs.
    appendOwn2(
      uvs,
      0.5 - Math.atan2(v[2], v[0]) / (Math.PI * 2),
      0.5 + Math.asin(Math.max(-1, Math.min(1, v[1]))) / Math.PI
    )
  }

  const indices = []
  for (let tIdx = 0; tIdx < tris.length; tIdx++) {
    const tri = tris[tIdx]
    if (!splitSeam) {
      appendOwn3(indices, tri[0], tri[1], tri[2])
      continue
    }
    // Interpolate across the short arc, letting the material wrap after
    // interpolation. Longitude at a pole belongs to the face's own wedge.
    let pole = -1
    const u = []
    for (let k = 0; k < 3; k++) {
      const vi = tri[k]
      if (pole < 0 && Math.abs(verts[vi][1]) === 1) pole = k
      appendOwn1(u, uvs[2 * vi])
    }
    let minEdge = Infinity
    let maxEdge = -Infinity
    for (let k = 0; k < 3; k++) {
      if (k === pole) continue
      if (u[k] < minEdge) minEdge = u[k]
      if (u[k] > maxEdge) maxEdge = u[k]
    }
    if (maxEdge - minEdge > 0.5) {
      for (let k = 0; k < 3; k++) {
        if (u[k] < 0.5) defineOwnIndex(u, k, u[k] + 1)
      }
    }
    if (pole >= 0) defineOwnIndex(u, pole, (u[(pole + 1) % 3] + u[(pole + 2) % 3]) / 2)
    for (let k = 0; k < 3; k++) {
      const i = tri[k]
      if (u[k] === uvs[2 * i]) {
        appendOwn1(indices, i)
      } else {
        appendOwn1(indices, positions.length / 3)
        appendOwn3(positions, positions[3 * i], positions[3 * i + 1], positions[3 * i + 2])
        const vi = verts[i]
        appendOwn3(normals, vi[0], vi[1], vi[2])
        appendOwn2(uvs, u[k], uvs[2 * i + 1])
      }
    }
  }

  return new Geometry({ positions, normals, uvs, indices })
}
