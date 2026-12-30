import { drawU32, joinKey, mix32, randFrom } from '../lang/draws.js'
import { MAX_INSTANCES_PER_SCENE, validateInstanceTransform } from '../rendering/mesh-instancing.js'
import { mapFieldToInstances } from './instance-sample.js'
import { composeTransform } from './math.js'
import { ownOption } from './node.js'
import { scatterBox } from './scatter.js'

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

function liveTypedArrayLength(value, allowedTags) {
  const tag = TYPED_ARRAY_TAG.call(value)
  if (tag === undefined) return -1
  if (allowedTags) {
    let i = 0
    while (i < allowedTags.length && allowedTags[i] !== tag) i++
    if (i === allowedTags.length) return -1
  } else if (tag === 'BigInt64Array' || tag === 'BigUint64Array') {
    return -1
  }
  try {
    TYPED_ARRAY_AT.call(value, 0)
    return TYPED_ARRAY_LENGTH.call(value)
  } catch {
    return -1
  }
}

export const MAX_WEIGHT_CELLS = 1024 * 1024

function scalar(value, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value)) || value < min || value > max) {
    throw new RangeError('Invalid weighted scatter scalar')
  }
  return value
}

function integer(value, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError('Invalid scatter integer')
  return value
}

function defineOwnProperty(target, key, value) {
  Object.defineProperty(target, key, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true
  })
}

function vector(value, min) {
  if (Array.isArray(value)) {
    if (value.length !== 3 || !Object.hasOwn(value, 0) || !Object.hasOwn(value, 1) || !Object.hasOwn(value, 2)) {
      throw new TypeError('Expected an XYZ vector')
    }
    const read = i => {
      if (!Object.hasOwn(value, i)) throw new TypeError('Expected an XYZ vector')
      return scalar(value[i], min)
    }
    return [read(0), read(1), read(2)]
  }
  if (liveTypedArrayLength(value) !== 3) throw new TypeError('Expected an XYZ vector')
  const read = i => scalar(TYPED_ARRAY_AT.call(value, i), min)
  return [read(0), read(1), read(2)]
}

function grid(source, volume, limit) {
  const width = integer(ownOption(source, 'width'))
  const height = integer(ownOption(source, 'height'))
  const depth = integer(ownOption(source, 'depth', volume ? undefined : 1))
  if (!volume && depth !== 1) throw new RangeError('Expected a 2D field')
  const cells = width * height * depth
  if (cells > limit) throw new RangeError('Scatter cell budget exceeded')
  const channels = ownOption(source, 'channels', 1)
  const data = ownOption(source, 'data')
  const tag = TYPED_ARRAY_TAG.call(data)
  if ((channels !== 1 && channels !== 4) ||
      liveTypedArrayLength(data, ['Float32Array', 'Uint8Array']) !== cells * channels) {
    throw new TypeError('Invalid scatter field buffer')
  }
  return { width, height, depth, channels, data, cells, divisor: tag === 'Uint8Array' ? 255 : 1 }
}

// Weights and surface heights share an input but only the weights are
// thresholded and shaped. Diffuse color is sampled after placement.
function distribution(field, channel, threshold, curve, power) {
  const { cells, channels, data, divisor } = field
  const values = new Float64Array(cells)
  const ends = new Float64Array(cells)
  const indices = new Uint32Array(cells)
  const component = channel === 'r' ? 0 : channel === 'g' ? 1 : channel === 'b' ? 2 : channel === 'a' ? 3 : -1
  let peak = 0
  for (let i = 0; i < cells; i++) {
    const k = i * channels
    let raw
    if (channels === 1) {
      raw = scalar(TYPED_ARRAY_AT.call(data, k))
    } else {
      const r = scalar(TYPED_ARRAY_AT.call(data, k))
      const g = scalar(TYPED_ARRAY_AT.call(data, k + 1))
      const b = scalar(TYPED_ARRAY_AT.call(data, k + 2))
      const a = scalar(TYPED_ARRAY_AT.call(data, k + 3))
      raw = component === 0 ? r : component === 1 ? g : component === 2 ? b : component === 3 ? a
        : 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    values[i] = raw / divisor
    if (curve === 'power') peak = Math.max(peak, values[i])
  }
  // Rescale before exponentiation if even the largest weight is subnormal.
  // Otherwise the keyed draw can round to a handful of values or lose all mass.
  const scale = peak > threshold && peak ** power < 2 ** -1022 ? peak : 1
  let total = 0, size = 0
  for (let i = 0; i < cells; i++) {
    const value = values[i]
    if (value <= threshold) continue
    const t = Math.min(1, value)
    const weight = curve === 'power' ? (value / scale) ** power : curve === 'smoothstep' ? t * t * (3 - 2 * t) : value
    if (!Number.isFinite(weight) || !Number.isFinite(total + weight)) throw new RangeError('Nonfinite weight')
    if (weight === 0) continue
    total += weight
    ends[size] = total
    indices[size++] = i
  }
  return { values, ends, indices, total, size }
}

function select(table, target) {
  let lo = 0, hi = table.size - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (target < table.ends[mid]) hi = mid
    else lo = mid + 1
  }
  return table.indices[lo]
}

function unit(v) {
  const length = Math.hypot(v[0], v[1], v[2])
  return [v[0] / length, v[1] / length, v[2] / length]
}

function slope(values, cell, index, stride, size, extent) {
  if (!extent || size === 1) return 0
  const lo = index ? 1 : 0
  const hi = index < size - 1 ? 1 : 0
  return (values[cell + hi * stride] - values[cell - lo * stride]) * size / ((lo + hi) * extent)
}

function coordinate(index, size, jitter, draw) {
  const uv = Math.fround((index + 0.5 + jitter * (draw - 0.5)) / size)
  // A rounded draw on the upper edge belongs to the next texel.
  return Math.floor(uv * size) === index ? uv : Math.fround((index + 0.5) / size)
}

function place(rows, field, table, key, options) {
  const { width, height, depth } = field
  const { mode, extent, offset, jitter, heightScale, normalOffset } = options
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const mass = randFrom(mix32(key ^ row.ordinal)) * table.total
    const cell = select(table, mass)
    const x = cell % width, y = Math.floor(cell / width) % height
    const z = Math.floor(cell / (width * height))
    const u = coordinate(x, width, jitter, row.position[0])
    const v = coordinate(y, height, jitter, row.position[1])
    const w = coordinate(z, depth, jitter, row.position[2])
    const position = [(u - 0.5) * extent[0], (v - 0.5) * extent[1], 0]
    if (mode === 'height') {
      const dx = heightScale * slope(table.values, cell, x, 1, width, extent[0])
      const dy = heightScale * slope(table.values, cell, y, width, height, extent[1])
      row.normal.set(unit([-dx, -dy, 1]))
      row.tangent.set(unit([1, 0, dx]))
      position[2] = table.values[cell] * heightScale
    } else if (mode === 'volume') {
      position[2] = (w - 0.5) * extent[2]
    }
    for (let k = 0; k < 3; k++) {
      row.position[k] = scalar(position[k] + offset[k] + normalOffset * row.normal[k])
    }
    const uv = new Float32Array(2)
    uv[0] = u
    uv[1] = v
    defineOwnProperty(row, 'uv', uv)
    defineOwnProperty(row, 'cell', cell)
    // The surface normal controls placement. The seeded rotation orients the mesh.
    const indexPath = [row.ordinal]
    const worldMatrix = composeTransform(row.position, row.rotation, row.scale)
    const normalMatrix = new Float32Array(16)
    defineOwnProperty(row, 'indexPath', indexPath)
    defineOwnProperty(row, 'worldMatrix', worldMatrix)
    defineOwnProperty(row, 'normalMatrix', normalMatrix)
    const { negativeDeterminant } = validateInstanceTransform(worldMatrix, normalMatrix, {
      indexPath
    })
    defineOwnProperty(row, 'negativeDeterminant', negativeDeterminant)
  }
}

function empty(options, code, message) {
  const diagnostics = ownOption(options, 'diagnostics')
  if (diagnostics !== undefined) {
    if (!Array.isArray(diagnostics)) throw new TypeError('Expected scatter diagnostics array')
    const length = diagnostics.length
    if (!Number.isSafeInteger(length) || length < 0 || length >= 0xffffffff) {
      throw new RangeError('Invalid scatter diagnostics length')
    }
    defineOwnProperty(diagnostics, length, { severity: 'warning', code, message })
  }
  return []
}

function disconnected(source) {
  return source === null || source === 'none' ||
    (ownOption(source, 'kind') === 'output' && ownOption(source, 'name') === 'none')
}

/**
 * Create a caller-owned rebuild window. A source with an explicit integer
 * revision can reuse the last CDF until the source or weight controls change.
 * Advance revision after editing data in place. Unversioned calls rebuild.
 * A missing source uses inheritedSource. An explicit none or null disconnects it.
 */
export function createWeightedScatter(limits = {}) {
  const cap = integer(ownOption(limits, 'maxCells', MAX_WEIGHT_CELLS), 1, MAX_WEIGHT_CELLS)
  let remaining = integer(ownOption(limits, 'maxRebuilds', 1))
  let cache
  return (options = {}) => {
    const get = (key, fallback) => ownOption(options, key, fallback)
    const mode = get('mode', 'mask')
    const curve = get('curve', 'linear')
    const channel = get('channel', 'r')
    if (mode !== 'mask' && mode !== 'height' && mode !== 'volume') throw new RangeError('Invalid scatter mode')
    if (curve !== 'linear' && curve !== 'power' && curve !== 'smoothstep') throw new RangeError('Invalid weight curve')
    if (channel !== 'r' && channel !== 'g' && channel !== 'b' && channel !== 'a' && channel !== 'luma') throw new RangeError('Invalid weight channel')
    const threshold = scalar(get('threshold', 0), 0)
    const power = scalar(get('power', 2))
    if (power <= 0) throw new RangeError('Invalid weight exponent')
    const count = integer(get('count', 1), 0, MAX_INSTANCES_PER_SCENE)
    const seed = integer(get('seed', 0), 0, 0xffffffff)
    const occurrence = integer(get('occurrence', 0), 0)
    const placement = {
      mode, extent: vector(get('extent', [1, 1, 1]), 0), offset: vector(get('offset', [0, 0, 0])),
      heightScale: scalar(get('heightScale', 1)), normalOffset: scalar(get('normalOffset', 0)),
      jitter: scalar(get('jitter', 0), 0, 1)
    }
    const declared = get('source')
    const source = declared === undefined ? get('inheritedSource') : declared
    if (source === undefined) return empty(options, 'missing-source', 'No scatter source was provided')
    if (disconnected(source)) return empty(options, 'no-source', 'Scatter source is disconnected')
    const revision = get('revision')
    if (revision !== undefined) integer(revision, 0)
    const field = grid(source, mode === 'volume', cap)
    const params = [source, field.data, field.width, field.height, field.depth, field.channels,
      revision, channel, curve, threshold, power]
    let reuse = revision !== undefined && cache !== undefined
    for (let i = 0; reuse && i < params.length; i++) reuse = params[i] === cache.params[i]
    let reserved = false
    if (!reuse) {
      if (remaining <= 0) throw new RangeError('Scatter rebuild budget exhausted')
      remaining--
      reserved = true
    }
    try {
      const table = reuse ? cache.table : distribution(field, channel, threshold, curve, power)
      // Use the established scatter streams for per-cell jitter and transforms.
      // A separate keyed draw chooses the cell, independent of all variations.
      const rows = scatterBox({
        count: table.size ? count : 0, seed, occurrence, extent: [1, 1, 1], center: [0.5, 0.5, 0.5],
        appearanceSeed: get('appearanceSeed', seed), rotationSeed: get('rotationSeed', seed),
        scale: vector(get('scale', [1, 1, 1])), rotation: vector(get('rotation', [0, 0, 0])),
        scaleVariation: get('scaleVariation', 0), rotationVariation: get('rotationVariation', 0)
      })
      place(rows, field, table, drawU32(seed, joinKey('scatter', occurrence, 'weight')), placement)
      const albedo = get('albedo')
      const mapped = albedo === undefined || disconnected(albedo) ? rows : mapFieldToInstances(rows, grid(albedo, false, cap), {
        baseColor: ['r', 'g', 'b']
      })
      if (!table.size) empty(options, 'zero-mass', 'Scatter source has no positive weight above threshold')
      if (reserved) {
        cache = revision === undefined ? undefined : { params, table }
      }
      return mapped
    } catch (error) {
      if (reserved) remaining++
      throw error
    }
  }
}

/** One-shot scatter. Rows increase along +Y, heights along +Z, slices along +Z. */
export function scatterWeighted(options) {
  return createWeightedScatter()(options)
}
