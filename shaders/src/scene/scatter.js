import { drawU32, joinKey, mix32, randFrom } from '../lang/draws.js'
import { MAX_INSTANCES_PER_SCENE } from '../rendering/mesh-instancing.js'
import { ownOption, vectorLength } from './node.js'
import { buildPathFrames, samplePathAt } from './path-frame.js'

const ZERO = [0, 0, 0]
const ONE = [1, 1, 1]
const X = [1, 0, 0]
const Z = [0, 0, 1]
const TAU = 2 * Math.PI
const MAX_ARRAY_LENGTH = 0xFFFFFFFF

function safeArrayLength(value) {
  if (!Array.isArray(value)) return -1
  const len = value.length
  return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : -1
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

function vec3ToFloat32(x, y, z) {
  const out = new Float32Array(3)
  out[0] = x
  out[1] = y
  out[2] = z
  return out
}

function scalar(value, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value)) || value < min || value > max) {
    throw new RangeError('Scatter parameter outside its finite range')
  }
  return value
}

function vector(value, min) {
  if (vectorLength(value) !== 3) throw new RangeError('Expected an XYZ vector')
  return [scalar(denseElement(value, 0), min), scalar(denseElement(value, 1), min), scalar(denseElement(value, 2), min)]
}

function countOf(value, min = 0) {
  if (!Number.isInteger(value) || value < min || value > MAX_INSTANCES_PER_SCENE) {
    throw new RangeError('Invalid scatter count')
  }
  return value
}

const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
]
const unit = (a, fallback = X) => {
  const length = Math.hypot(a[0], a[1], a[2])
  return length ? [a[0] / length, a[1] / length, a[2] / length] : fallback
}
const perpendicular = v => unit(cross(Math.abs(v[2]) < 0.99 ? Z : X, v))

// Key each stream once. Varying an appearance channel never consumes a
// placement draw, and ordinal lookup has no dependency on earlier samples.
function stream(seed, occurrence, name) {
  const key = drawU32(seed, joinKey('scatter', occurrence, name))
  return (ordinal, lane) => randFrom(mix32(mix32(key ^ ordinal) ^ lane))
}

function generate(options, sample, validatedCount = undefined) {
  const count = validatedCount !== undefined ? validatedCount : countOf(ownOption(options, 'count', 1))
  const seed = ownOption(options, 'seed', 0)
  const occurrence = ownOption(options, 'occurrence', 0)
  const appearanceSeed = ownOption(options, 'appearanceSeed', seed)
  const rotationSeed = ownOption(options, 'rotationSeed', seed)
  if (!Number.isSafeInteger(occurrence) || occurrence < 0) throw new RangeError('Invalid scatter occurrence')
  const center = vector(ownOption(options, 'center') ?? ZERO)
  const scale = vector(ownOption(options, 'scale') ?? ONE)
  const rotation = vector(ownOption(options, 'rotation') ?? ZERO)
  const size = scalar(ownOption(options, 'scaleVariation') ?? 0, 0, 1)
  const spin = scalar(ownOption(options, 'rotationVariation') ?? 0, 0)
  const place = stream(seed, occurrence, 'position')
  const appearance = stream(appearanceSeed, occurrence, 'scale')
  const rotate = stream(rotationSeed, occurrence, 'rotation')
  const out = []
  for (let ordinal = 0; ordinal < count; ordinal++) {
    const { position, tangent = X, normal = Z } = sample(ordinal, lane => place(ordinal, lane))
    const factor = 1 + size * (2 * appearance(ordinal, 0) - 1)
    appendOwnArrayItem(out, {
      position: vec3ToFloat32(
        scalar(position[0] + center[0]),
        scalar(position[1] + center[1]),
        scalar(position[2] + center[2])
      ),
      tangent: vec3ToFloat32(tangent[0], tangent[1], tangent[2]),
      normal: vec3ToFloat32(normal[0], normal[1], normal[2]),
      scale: vec3ToFloat32(
        scalar(scale[0] * factor),
        scalar(scale[1] * factor),
        scalar(scale[2] * factor)
      ),
      rotation: vec3ToFloat32(
        scalar(rotation[0] + spin * (2 * rotate(ordinal, 0) - 1)),
        scalar(rotation[1] + spin * (2 * rotate(ordinal, 1) - 1)),
        scalar(rotation[2] + spin * (2 * rotate(ordinal, 2) - 1))
      ),
      ordinal
    })
  }
  return out
}

// Split the longest remaining cell axis by each factor. The grid holds
// exactly the requested population, including when an axis collapses.
function gridShape(count, extent) {
  const factors = []
  for (let n = 2; n * n <= count; n++) {
    while (count % n === 0) {
      appendOwnArrayItem(factors, n)
      count /= n
    }
  }
  if (count > 1) appendOwnArrayItem(factors, count)
  const cells = [1, 1, 1]
  for (let f = factors.length - 1; f >= 0; f--) {
    const n = factors[f]
    const s0 = extent[0] / cells[0]
    const s1 = extent[1] / cells[1]
    const s2 = extent[2] / cells[2]
    let best = 0
    let bestSpan = s0
    if (s1 > bestSpan) {
      best = 1
      bestSpan = s1
    }
    if (s2 > bestSpan) {
      best = 2
    }
    cells[best] *= n
  }
  return cells
}

function stratified(options, defaultJitter, clustered) {
  const extent = vector(ownOption(options, 'extent') ?? ONE, 0)
  const jitter = scalar(ownOption(options, 'jitter') ?? defaultJitter, 0, 1)
  const count = countOf(ownOption(options, 'count', 1))
  const groups = clustered ? countOf(ownOption(options, 'clusters') ?? 1, 1) : count
  const spread = clustered ? scalar(ownOption(options, 'spread') ?? 0.25, 0, 1) : 1
  const rawCells = ownOption(options, 'cells')
  let cells
  if (rawCells) {
    const v = vector(rawCells)
    cells = [countOf(v[0], 1), countOf(v[1], 1), countOf(v[2], 1)]
  } else {
    cells = gridShape(groups, extent)
  }
  if (groups && cells[0] * cells[1] * cells[2] !== groups) throw new RangeError('Scatter cell count mismatch')
  return generate(options, (ordinal, draw) => {
    let cell = ordinal % groups
    const idx0 = cell % cells[0]
    cell = Math.floor(cell / cells[0])
    const idx1 = cell % cells[1]
    cell = Math.floor(cell / cells[1])
    const idx2 = cell % cells[2]
    return {
      position: [
        extent[0] * ((idx0 + 0.5 + (draw(0) - 0.5) * jitter * spread) / cells[0] - 0.5),
        extent[1] * ((idx1 + 0.5 + (draw(1) - 0.5) * jitter * spread) / cells[1] - 0.5),
        extent[2] * ((idx2 + 0.5 + (draw(2) - 0.5) * jitter * spread) / cells[2] - 0.5),
      ]
    }
  }, count)
}

export const scatterGrid = (options = {}) => stratified(options, 0, false)
export const scatterCloud = (options = {}) => stratified(options, 1, false)
export const scatterClusters = (options = {}) => stratified(options, 1, true)

export function scatterBox(options = {}) {
  const extent = vector(ownOption(options, 'extent') ?? ONE, 0)
  return generate(options, (_, draw) => ({
    position: [
      (draw(0) - 0.5) * extent[0],
      (draw(1) - 0.5) * extent[1],
      (draw(2) - 0.5) * extent[2],
    ]
  }))
}

// Closed curves omit the repeated endpoint. Jitter stays inside each
// sample's half-step on either side of its arc-length coordinate.
function curve(options, closed, sample) {
  const count = countOf(ownOption(options, 'count', 1))
  const jitter = scalar(ownOption(options, 'jitter') ?? 0, 0, 1)
  return generate(options, (i, draw) => {
    const t = count < 2 ? 0 : (i + (draw(0) - 0.5) * jitter) / (closed ? count : count - 1)
    return sample(t < 0 && closed ? t + 1 : Math.max(0, Math.min(1, t)), draw)
  }, count)
}

function curvePhase(options) {
  const phase = scalar(ownOption(options, 'phase') ?? 0)
  // Reduce large phases before adding the sweep so neighboring angles stay distinct.
  return Math.abs(phase) <= TAU ? phase : Math.atan2(Math.sin(phase), Math.cos(phase))
}

export function scatterRing(options = {}) {
  const radius = scalar(ownOption(options, 'radius') ?? 1, 0)
  const inner = scalar(ownOption(options, 'innerRadius') ?? radius, 0, radius)
  const sweep = scalar(ownOption(options, 'sweep') ?? TAU)
  const phase = curvePhase(options)
  const sign = sweep < 0 ? -1 : 1
  return curve(options, Math.abs(sweep) === TAU, (u, draw) => {
    const angle = phase + sweep * u
    const r = Math.sqrt(inner * inner + draw(1) * (radius * radius - inner * inner))
    const c = Math.cos(angle), s = Math.sin(angle)
    return { position: [r * c, r * s, 0], tangent: [-sign * s, sign * c, 0] }
  })
}

export function scatterSpiral(options = {}) {
  const radius = scalar(ownOption(options, 'radius') ?? 1, 0)
  const turns = scalar(ownOption(options, 'turns') ?? 1)
  const phase = curvePhase(options)
  const sweep = TAU * turns
  const rise = scalar(turns * scalar(ownOption(options, 'pitch') ?? 0))
  // Integrate the speed of (r*t*cos(w*t), r*t*sin(w*t), rise*t).
  // Monotone inversion avoids uneven gaps near the center of the spiral.
  const a = Math.hypot(radius, rise)
  const b = Math.abs(radius * sweep)
  const length = t => (t * Math.hypot(a, b * t) + a * a / b * Math.asinh(b * t / a)) / 2
  // Below this ratio the change in speed rounds away and a*a/b can overflow.
  const curved = b > a * Math.sqrt(Number.EPSILON)
  const total = curved ? length(1) : a
  return curve(options, false, u => {
    let t = u
    if (curved && u > 0 && u < 1) {
      let low = 0, high = 1
      for (let i = 0; i < 32; i++) {
        t = (low + high) / 2
        if (length(t) < total * u) low = t
        else high = t
      }
    }
    const angle = phase + sweep * t
    const c = Math.cos(angle), s = Math.sin(angle)
    const tangent = unit([radius * (c - sweep * t * s), radius * (s + sweep * t * c), rise])
    return { position: [radius * t * c, radius * t * s, rise * t], tangent, normal: perpendicular(tangent) }
  })
}

// Choose the first face whose cumulative area exceeds the draw.
function select(items, value) {
  let low = 0, high = items.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (items[mid].end <= value) low = mid + 1
    else high = mid
  }
  return items[low]
}

function denseElement(values, index) {
  if (!Object.hasOwn(values, index)) throw new RangeError('Expected dense scatter data')
  return values[index]
}

export function scatterPath(options = {}) {
  const source = ownOption(options, 'points') ?? []
  let points
  if (Array.isArray(source)) {
    const len = safeArrayLength(source)
    if (len < 0) throw new RangeError('Expected dense scatter data')
    points = []
    for (let i = 0; i < len; i++) {
      appendOwnArrayItem(points, vector(denseElement(source, i)))
    }
  } else if (source !== null && (typeof source === 'object' || typeof source === 'function') && typeof source[Symbol.iterator] === 'function') {
    points = []
    for (const p of source) {
      appendOwnArrayItem(points, vector(p))
    }
  } else if (source !== null && typeof source === 'object') {
    const rawLen = Number(source.length)
    const len = Number.isFinite(rawLen) && rawLen > 0 ? Math.min(Math.trunc(rawLen), MAX_ARRAY_LENGTH) : 0
    points = []
    for (let i = 0; i < len; i++) {
      appendOwnArrayItem(points, vector(source[i]))
    }
  } else {
    throw new TypeError('Expected scatter points iterable')
  }
  const closed = ownOption(options, 'closed') === true
  const path = points.length ? buildPathFrames(points, { closed }) : null
  return curve(options, closed, u => path?.length
    ? samplePathAt(path, u)
    : { position: points[0] ?? ZERO })
}

function spherical(options, shell) {
  const radius = scalar(ownOption(options, 'radius') ?? 1, 0)
  const inner = shell ? radius - scalar(ownOption(options, 'thickness') ?? 0, 0, radius) : 0
  const offset = shell ? scalar(ownOption(options, 'normalOffset') ?? 0) : 0
  return generate(options, (_, draw) => {
    const z = draw(0) * 2 - 1
    const xy = Math.sqrt(1 - z * z)
    const angle = TAU * draw(1)
    const s = Math.sin(angle), c = Math.cos(angle)
    const normal = [xy * c, xy * s, z]
    const r = Math.cbrt(inner ** 3 + draw(2) * (radius ** 3 - inner ** 3)) + offset
    return { position: [normal[0] * r, normal[1] * r, normal[2] * r], tangent: [-s, c, 0], normal }
  })
}

export const scatterSphere = (options = {}) => spherical(options, false)
export const scatterShell = (options = {}) => spherical(options, true)

export function scatterMeshSurface(options = {}) {
  const count = countOf(ownOption(options, 'count', 1))
  const positions = ownOption(options, 'positions')
  const positionCount = vectorLength(positions)
  if (!Number.isSafeInteger(positionCount) || positionCount < 0 || positionCount % 9 !== 0) {
    throw new RangeError('Expected de-indexed triangles')
  }
  const scale = vector(ownOption(options, 'meshScale') ?? ONE)
  const offset = scalar(ownOption(options, 'normalOffset') ?? 0)
  const point = i => [
    scalar(scale[0] * scalar(denseElement(positions, i))),
    scalar(scale[1] * scalar(denseElement(positions, i + 1))),
    scalar(scale[2] * scalar(denseElement(positions, i + 2))),
  ]
  const faces = []
  let total = 0
  for (let i = 0; i < positionCount; i += 9) {
    const a = point(i)
    const b = point(i + 3)
    const c = point(i + 6)
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const n = cross(ab, ac)
    const weight = Math.hypot(n[0], n[1], n[2])
    if (!weight) continue
    total += weight
    appendOwnArrayItem(faces, { a, ab, ac, normal: unit(n), tangent: unit(ab), end: total })
  }
  if (!faces.length) {
    const diagnostics = ownOption(options, 'diagnostics')
    if (Array.isArray(diagnostics)) {
      appendOwnArrayItem(diagnostics, { severity: 'warning', message: 'Scatter mesh has no positive-area faces' })
    }
    return []
  }
  return generate(options, (_, draw) => {
    const { a, ab, ac, normal, tangent } = select(faces, draw(0) * total)
    const radius = Math.sqrt(draw(1))
    const v = radius * draw(2)
    const u = radius - v
    const position = [
      a[0] + ab[0] * u + ac[0] * v + normal[0] * offset,
      a[1] + ab[1] * u + ac[1] * v + normal[1] * offset,
      a[2] + ab[2] * u + ac[2] * v + normal[2] * offset,
    ]
    return { position, normal, tangent }
  }, count)
}

// The compiler and the instancing planner share the same layout vocabulary.
export const SCATTER_LAYOUTS = Object.freeze({
  grid: Object.freeze({ sample: scatterGrid, keys: Object.freeze(['extent', 'cells', 'jitter']) }),
  cloud: Object.freeze({ sample: scatterCloud, keys: Object.freeze(['extent', 'cells', 'jitter']) }),
  clusters: Object.freeze({ sample: scatterClusters, keys: Object.freeze(['extent', 'cells', 'jitter', 'clusters', 'spread']) }),
  ring: Object.freeze({ sample: scatterRing, keys: Object.freeze(['radius', 'innerRadius', 'phase', 'sweep', 'jitter']) }),
  spiral: Object.freeze({ sample: scatterSpiral, keys: Object.freeze(['radius', 'turns', 'pitch', 'phase', 'jitter']) }),
  path: Object.freeze({ sample: scatterPath, keys: Object.freeze(['points', 'closed', 'jitter']) }),
  box: Object.freeze({ sample: scatterBox, keys: Object.freeze(['extent']) }),
  sphere: Object.freeze({ sample: scatterSphere, keys: Object.freeze(['radius']) }),
  shell: Object.freeze({ sample: scatterShell, keys: Object.freeze(['radius', 'thickness', 'normalOffset']) }),
  mesh: Object.freeze({ sample: scatterMeshSurface, keys: Object.freeze(['positions', 'meshScale', 'normalOffset']) })
})
