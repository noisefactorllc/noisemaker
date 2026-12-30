import { MAX_INSTANCES_PER_SCENE } from '../rendering/mesh-instancing.js'
import { numericViewLength } from './linalg.js'
import { ownOption } from './node.js'

const typedArrayProto = Object.getPrototypeOf(Uint8Array.prototype)
const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayProto, Symbol.toStringTag).get
const typedArrayAt = typedArrayProto.at
const typedArrayEvery = typedArrayProto.every

function defineOwnProperty(target, key, value) {
  Object.defineProperty(target, key, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

function cloneOwnSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new TypeError('Invalid instance')
  }
  const out = {}
  const keys = Reflect.ownKeys(source)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    const desc = Object.getOwnPropertyDescriptor(source, key)
    if (!desc || !desc.enumerable) continue
    defineOwnProperty(out, key, source[key])
  }
  return out
}

function finite(value) {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
    throw new RangeError('Expected a finite Float32 field value')
  }
  return value
}

function vector(value, size, Type = Float32Array) {
  if (Array.isArray(value)) {
    if (value.length !== size) throw new TypeError('Invalid instance vector')
    for (let i = 0; i < size; i++) {
      if (!Object.hasOwn(value, i)) throw new TypeError('Missing instance component')
    }
    const out = new Type(size)
    for (let i = 0; i < size; i++) {
      if (!Object.hasOwn(value, i)) throw new TypeError('Missing instance component')
      out[i] = finite(value[i])
    }
    return out
  }
  if (numericViewLength(value) !== size) throw new TypeError('Invalid instance vector')
  const out = new Type(size)
  for (let i = 0; i < size; i++) {
    out[i] = finite(typedArrayAt.call(value, i))
  }
  return out
}

// Address individual texel indices so a bilinear footprint can cross the seam.
function addressIndex(index, size, address) {
  if (address === 'clamp') return Math.min(size - 1, Math.max(0, index))
  const period = address === 'mirror' ? 2 * size : size
  const i = ((index % period) + period) % period
  return i < size ? i : period - i - 1
}

function sampler(field, options) {
  const width = ownOption(field, 'width')
  const height = ownOption(field, 'height')
  const channels = ownOption(field, 'channels')
  const data = ownOption(field, 'data')
  const dataTag = ArrayBuffer.isView(data) ? typedArrayTag.call(data) : undefined
  const bytes = dataTag === 'Uint8Array'
  const floats = dataTag === 'Float32Array'
  const expectedLength = width * height * channels
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 ||
      (channels !== 1 && channels !== 4) || (!bytes && !floats) ||
      !Number.isSafeInteger(expectedLength) || numericViewLength(data) !== expectedLength) {
    throw new TypeError('Invalid field dimensions, channels or data')
  }
  if (!bytes && !typedArrayEvery.call(data, Number.isFinite)) throw new RangeError('Nonfinite field data')
  const address = ownOption(options, 'address', 'clamp')
  const filter = ownOption(options, 'filter', 'bilinear')
  if (address !== 'clamp' && address !== 'wrap' && address !== 'mirror') throw new RangeError('Invalid field address mode')
  if (filter !== 'nearest' && filter !== 'bilinear') throw new RangeError('Invalid field filter')

  const divisor = bytes ? 255 : 1
  const nearest = filter === 'nearest'
  const offset = nearest ? 0 : 0.5
  // Reduce periodic coordinates before a large integer part can erase the half-texel offset.
  const coordinate = address === 'clamp' ? finite : value => finite(value) % 2
  const readSample = idx => {
    const value = typedArrayAt.call(data, idx)
    if (!bytes && !Number.isFinite(value)) throw new RangeError('Nonfinite field data')
    return value
  }
  return (u, v) => {
    if (numericViewLength(data) !== expectedLength) {
      throw new TypeError('Invalid field dimensions, channels or data')
    }
    const x = coordinate(u) * width - offset
    const y = coordinate(v) * height - offset
    const ix = Math.floor(x), iy = Math.floor(y)
    const x0 = addressIndex(ix, width, address) * channels
    const y0 = addressIndex(iy, height, address) * width * channels
    const result = new Float32Array(channels)
    if (nearest) {
      for (let i = 0; i < channels; i++) result[i] = readSample(y0 + x0 + i) / divisor
      return result
    }
    const x1 = addressIndex(ix + 1, width, address) * channels
    const y1 = addressIndex(iy + 1, height, address) * width * channels
    const tx = x - ix, ty = y - iy
    for (let i = 0; i < channels; i++) {
      const top = (1 - tx) * readSample(y0 + x0 + i) + tx * readSample(y0 + x1 + i)
      const bottom = (1 - tx) * readSample(y1 + x0 + i) + tx * readSample(y1 + x1 + i)
      result[i] = ((1 - ty) * top + ty * bottom) / divisor
    }
    return result
  }
}

/**
 * Sample a row-major linear field at normalized UVs. Texel centers lie at
 * (index + 0.5) / size. Bytes map to [0, 1], float values retain their range.
 * Returns a new Float32Array with the field's original channel count.
 */
export function sampleField2D(field, u, v, options = {}) {
  return sampler(field, options)(u, v)
}

function projection(options, mode) {
  if (mode === 'uv') return (record, uv64) => {
    if (!uv64) throw new TypeError('Missing instance UV')
    return uv64
  }
  if (mode !== 'xy' && mode !== 'xz') throw new RangeError('Invalid instance projection')
  const bounds = ownOption(options, 'bounds')
  if (!Array.isArray(bounds) || bounds.length !== 2 || !Object.hasOwn(bounds, 0) || !Object.hasOwn(bounds, 1)) {
    throw new TypeError('Expected planar field bounds')
  }
  const lo = vector(bounds[0], 2, Float64Array)
  if (!Object.hasOwn(bounds, 1)) throw new TypeError('Expected planar field bounds')
  const hi = vector(bounds[1], 2, Float64Array)
  if (lo[0] >= hi[0] || lo[1] >= hi[1]) throw new RangeError('Invalid planar field bounds')
  const k = mode === 'xy' ? 1 : 2
  return ({ position }) => [
    (position[0] - lo[0]) / (hi[0] - lo[0]),
    (position[k] - lo[1]) / (hi[1] - lo[1])
  ]
}

function channel(name) {
  if (name !== 'r' && name !== 'g' && name !== 'b' && name !== 'a' && name !== 'luma') throw new RangeError('Invalid field channel')
  return name
}

function mapping(options, key) {
  const spec = ownOption(options, key)
  if (spec === undefined) return null
  const source = channel(ownOption(spec, 'channel'))
  const gain = finite(ownOption(spec, 'gain', 1))
  const bias = finite(ownOption(spec, 'bias', 0))
  const axis = ownOption(spec, 'axis')
  const directional = key === 'position' || key === 'rotation'
  const index = axis === 'x' ? 0 : axis === 'y' ? 1 : axis === 'z' ? 2 : -1
  if (directional && index < 0 && !(key === 'position' && axis === 'normal')) {
    throw new RangeError('Invalid mapping axis')
  }
  if (!directional && axis !== undefined) throw new RangeError('Unexpected mapping axis')
  return { index, read: sample => finite(sample[source] * gain + bias) }
}

function inkChannels(value) {
  if (value === undefined) return null
  if (!Array.isArray(value)) {
    const name = channel(value)
    return [name, name, name]
  }
  if (value.length !== 3 || !Object.hasOwn(value, 0) || !Object.hasOwn(value, 1) || !Object.hasOwn(value, 2)) {
    throw new RangeError('Expected RGB field channels')
  }
  const read = i => channel(Object.hasOwn(value, i) ? value[i] : undefined)
  return [read(0), read(1), read(2)]
}

/**
 * Map a single sample per instance onto scatter transforms and material fields.
 * Projection uses uv or xy/xz with bounds [[minU,minV], [maxU,maxV]].
 * Each scalar mapping reads channel * gain + bias. Position displaces along
 * x/y/z or normal, rotation adds degrees on x/y/z and scale multiplies all
 * components. baseColor takes one channel for gray or an RGB channel list.
 */
export function mapFieldToInstances(instances, field, mappings) {
  if (!Array.isArray(instances)) {
    throw new RangeError('Invalid field instance count')
  }
  const instanceCount = instances.length
  if (!Number.isSafeInteger(instanceCount) || instanceCount < 0 || instanceCount > MAX_INSTANCES_PER_SCENE) {
    throw new RangeError('Invalid field instance count')
  }
  const sample = sampler(field, mappings)
  const mode = ownOption(mappings, 'projection', 'uv')
  const project = projection(mappings, mode)
  const Position = mode === 'uv' ? Float32Array : Float64Array
  const relief = mapping(mappings, 'position')
  const scale = mapping(mappings, 'scale')
  const rotation = mapping(mappings, 'rotation')
  const opacity = mapping(mappings, 'opacity')
  const ink = inkChannels(ownOption(mappings, 'baseColor'))
  if (!relief && !scale && !rotation && !opacity && !ink) throw new TypeError('Missing field mapping')

  const vectors = ['normal', 'tangent', 'rotation', 'scale', 'baseColor']
  const records = []
  for (let i = 0; i < instanceCount; i++) {
    if (!Object.hasOwn(instances, i)) throw new TypeError('Missing instance')
    const source = instances[i]
    const record = cloneOwnSource(source)
    const rawPos = Object.hasOwn(record, 'position') ? record.position : ownOption(source, 'position')
    defineOwnProperty(record, 'position', vector(rawPos, 3, Position))
    for (let k = 0; k < vectors.length; k++) {
      const key = vectors[k]
      const value = Object.hasOwn(record, key) ? record[key] : ownOption(source, key)
      if (value !== undefined) defineOwnProperty(record, key, vector(value, 3))
    }
    const rawUv = Object.hasOwn(record, 'uv') ? record.uv : ownOption(source, 'uv')
    const uv64 = rawUv !== undefined ? vector(rawUv, 2, Float64Array) : null
    if (uv64) defineOwnProperty(record, 'uv', new Float32Array(uv64))
    const { 0: u, 1: v } = project(record, uv64)
    if (mode !== 'uv') defineOwnProperty(record, 'position', new Float32Array(record.position))
    const { 0: r, 1: g = r, 2: b = r, 3: a = 1 } = sample(u, v)
    const channels = { r, g, b, a, luma: 0.2126 * r + 0.7152 * g + 0.0722 * b }
    if (relief) {
      const amount = relief.read(channels)
      if (relief.index < 0) {
        const normal = ownOption(record, 'normal')
        const length = normal && Math.hypot(normal[0], normal[1], normal[2])
        if (!length) throw new RangeError('Expected a nonzero relief normal')
        for (let k = 0; k < 3; k++) record.position[k] = finite(record.position[k] + amount * normal[k] / length)
      } else {
        record.position[relief.index] = finite(record.position[relief.index] + amount)
      }
    }
    if (scale) {
      const factor = scale.read(channels)
      const base = ownOption(record, 'scale', [1, 1, 1])
      const scaled = new Float32Array(3)
      for (let k = 0; k < 3; k++) scaled[k] = finite(base[k] * factor)
      defineOwnProperty(record, 'scale', scaled)
      if (record.scale.includes(0)) throw new RangeError('Degenerate field scale')
    }
    if (rotation) {
      const angles = ownOption(record, 'rotation', new Float32Array(3))
      angles[rotation.index] = finite(angles[rotation.index] + rotation.read(channels))
      defineOwnProperty(record, 'rotation', angles)
    }
    if (ink) {
      const color = new Float32Array(3)
      for (let k = 0; k < 3; k++) color[k] = channels[ink[k]]
      defineOwnProperty(record, 'baseColor', color)
    }
    const alpha = opacity ? opacity.read(channels)
      : ownOption(Object.hasOwn(record, 'opacity') ? record : source, 'opacity')
    if (alpha !== undefined && (finite(alpha) < 0 || alpha > 1)) throw new RangeError('Invalid field opacity')
    if (opacity) defineOwnProperty(record, 'opacity', Math.fround(alpha))
    defineOwnProperty(records, records.length, record)
  }
  return records
}
