import { drawU32, joinKey, mix32, randFrom } from '../lang/draws.js'
import { MAX_INSTANCES_PER_SCENE, validateInstanceTransform } from '../rendering/mesh-instancing.js'
import { worldPoint } from './hierarchy.js'
import { composeTransform, degToRad, radToDeg } from './math.js'
import { ownOption } from './node.js'

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

function liveTypedArrayLength(value, allowedTags) {
  const tag = TYPED_ARRAY_TAG.call(value)
  if (tag === undefined) return -1
  if (allowedTags) {
    if (!allowedTags.includes(tag)) return -1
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

function checked(value, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value)) || value < min || value > max) {
    throw new RangeError('Invalid particle scatter parameter')
  }
  return value
}

function vector(value, min) {
  if (Array.isArray(value)) {
    if (value.length !== 3) throw new TypeError('Expected an XYZ vector')
    return [0, 1, 2].map(i => {
      if (!Object.hasOwn(value, i)) throw new TypeError('Expected an XYZ vector')
      return checked(value[i], min)
    })
  }
  if (liveTypedArrayLength(value) !== 3) throw new TypeError('Expected an XYZ vector')
  return [0, 1, 2].map(i => checked(TYPED_ARRAY_AT.call(value, i), min))
}

function buffer(value, length, name, types = ['Float32Array']) {
  if (liveTypedArrayLength(value, types) !== length) {
    throw new TypeError('Invalid particle stream ' + name)
  }
  return value
}

function streams(source, previous = false) {
  const get = name => ownOption(source, name)
  const xyz0 = get('xyz0')
  const packed = xyz0 !== undefined
  const stride = packed ? 4 : 3
  const position = packed ? xyz0 : get('position')
  const positionLength = liveTypedArrayLength(position, ['Float32Array'])
  if (positionLength < 0 || positionLength % stride) {
    throw new TypeError('Expected packed or separate particle positions')
  }
  const count = positionLength / stride
  if (count > MAX_INSTANCES_PER_SCENE) throw new RangeError('Particle instance limit exceeded')
  if (packed ? ['position', 'velocity', 'life', 'age'].some(key => get(key) !== undefined)
    : get('vel0') !== undefined) throw new TypeError('Mixed particle stream formats')
  const velocity = get(packed ? 'vel0' : 'velocity')
  const age = packed ? undefined : get('age'), life = packed ? undefined : get('life')
  const birth = get('birthOrdinal'), mask = get('mask')
  if (velocity !== undefined) buffer(velocity, count * stride, 'velocity')
  if (age !== undefined) buffer(age, count, 'age')
  if (!packed && (!previous || life !== undefined)) buffer(life, count, 'life')
  if (birth !== undefined) buffer(birth, count, 'birthOrdinal', ['Uint32Array'])
  if (mask !== undefined) buffer(mask, count, 'mask', ['Uint8Array', 'Float32Array'])
  return { count, stride, position, velocity, age, life, birth, mask }
}

function assertStreamLive(stream) {
  const { count, stride, position, velocity, age, life, birth, mask } = stream
  if (liveTypedArrayLength(position, ['Float32Array']) !== count * stride) {
    throw new TypeError('Expected packed or separate particle positions')
  }
  if (velocity !== undefined) buffer(velocity, count * stride, 'velocity')
  if (age !== undefined) buffer(age, count, 'age')
  if (life !== undefined) buffer(life, count, 'life')
  if (birth !== undefined) buffer(birth, count, 'birthOrdinal', ['Uint32Array'])
  if (mask !== undefined) buffer(mask, count, 'mask', ['Uint8Array', 'Float32Array'])
}

function slotAt(stream, slot, physical) {
  const i = slot * stream.stride
  const { position, velocity } = stream
  const life = stream.stride === 4 ? position[i + 3] : stream.life?.[slot] ?? 1
  const age = physical && stream.stride === 4 && velocity ? velocity[i + 3] : stream.age?.[slot] ?? 0
  const mask = stream.mask?.[slot] ?? 1
  if (!Number.isFinite(life) || !Number.isFinite(age) || age < 0) return { skip: 'invalid' }
  if (life <= 0) return { skip: 'dead' }
  if (!(mask > 0 && mask <= 1)) return { skip: 'masked' }
  const point = [position[i], position[i + 1], position[i + 2]]
  const speed = physical && velocity ? [velocity[i], velocity[i + 1], velocity[i + 2]] : [0, 0, 0]
  if (!point.every(Number.isFinite) || !speed.every(Number.isFinite)) return { skip: 'invalid' }
  return { point, speed, life, age, skip: null, tile: null, birthOrdinal: stream.birth?.[slot] ?? 0 }
}

function coordinateSpace(options) {
  const space = ownOption(options, 'space')
  const owner = ownOption(options, 'owner')
  const boundary = ownOption(options, 'boundary')
  if (!['image', 'object', 'world'].includes(space) || !['emitter', 'stream'].includes(owner) ||
      !['open', 'wrap', 'discard'].includes(boundary) || (space === 'world' && owner !== 'stream')) {
    throw new TypeError('Declare valid particle space, position owner and boundary')
  }
  const image = space === 'image'
  const pivot = vector(ownOption(options, 'pivot', image ? [0.5, 0.5, 0] : [0, 0, 0]))
  const extent = vector(ownOption(options, 'extent', [1, 1, 1]), 0)
  const matrix = ownOption(options, 'emitterMatrix')
  let affine = null
  if (matrix !== undefined) {
    if (Array.isArray(matrix)) {
      if (matrix.length !== 16 || !Object.hasOwn(matrix, 3) || !Object.hasOwn(matrix, 7) ||
          !Object.hasOwn(matrix, 11) || !Object.hasOwn(matrix, 15)) {
        throw new TypeError('Expected affine emitter matrix')
      }
      affine = Array.from({ __proto__: null, length: 16 }, (_, i) => {
        if (!Object.hasOwn(matrix, i)) {
          if (i === 3 || i === 7 || i === 11 || i === 15) {
            throw new TypeError('Expected affine emitter matrix')
          }
          throw new RangeError('worldPoint requires a finite 16-element matrix')
        }
        return matrix[i]
      })
    } else {
      if (liveTypedArrayLength(matrix) !== 16) throw new TypeError('Expected affine emitter matrix')
      affine = Array.from({ __proto__: null, length: 16 }, (_, i) => TYPED_ARRAY_AT.call(matrix, i))
    }
    if (affine[3] !== 0 || affine[7] !== 0 || affine[11] !== 0 || affine[15] !== 1) {
      throw new TypeError('Expected affine emitter matrix')
    }
    worldPoint([0, 0, 0], affine, [0, 0, 0])
  }
  const transform = owner === 'emitter' ? affine : null
  const linear = transform ? transform.slice() : null
  if (linear) linear.fill(0, 12, 15)
  const span = image ? [1, 1, 1] : extent
  const lower = image ? [0, 0, 0] : pivot.map((p, k) => p - extent[k] / 2)
  const upper = image ? [1, 1, 1] : pivot.map((p, k) => p + extent[k] / 2)
  function resolve(sample) {
    if (sample.skip) return sample
    for (let k = 0; k < 3; k++) {
      const value = sample.point[k]
      // Recognize authored endpoints in buffer precision without rounding
      // the tile origin or changing the period of the wrap.
      const delta = value === Math.fround(lower[k]) ? 0
        : value === Math.fround(upper[k]) ? span[k] : value - lower[k]
      if (boundary === 'discard' && (delta < 0 || delta > span[k])) return { skip: 'outside' }
      if (boundary === 'wrap' && span[k] && (delta < 0 || delta >= span[k])) {
        sample.tile ??= [0, 0, 0]
        sample.tile[k] = Math.floor(delta / span[k])
        sample.point[k] = lower[k] + (delta % span[k] + span[k]) % span[k]
      }
    }
    return sample
  }
  function convert(v, direction) {
    const local = v.map((x, k) => {
      const value = direction || space === 'world' ? x : x - pivot[k]
      return image ? value * extent[k] : value
    })
    return transform ? worldPoint([0, 0, 0], direction ? linear : transform, local) : local
  }
  // Track explicit crossings and detect jumps in already wrapped streams.
  const wraps = (delta, a, b) => boundary === 'wrap' && delta.some((v, k) =>
    (a.tile?.[k] ?? 0) !== (b.tile?.[k] ?? 0) || (span[k] > 0 && Math.abs(v) > span[k] / 2))
  return { resolve, convert, wraps }
}

// Derive streams before compaction. Neither the draw order nor the number
// of surviving neighbors participates in a birth's identity.
function birthStreams(options) {
  const seed = ownOption(options, 'seed', 0)
  const occurrence = ownOption(options, 'occurrence', 0)
  if (!Number.isSafeInteger(occurrence) || occurrence < 0) throw new RangeError('Invalid scatter occurrence')
  const key = (name, scope = seed) => drawU32(scope, joinKey('scatter', occurrence, name))
  const placement = key('position'), velocity = key('velocity')
  const appearance = key('scale', ownOption(options, 'appearanceSeed', seed))
  const rotation = key('rotation', ownOption(options, 'rotationSeed', seed))
  return (slot, birth) => {
    const derive = root => mix32(mix32(root ^ slot) ^ birth)
    return {
      placement: derive(placement), velocity: derive(velocity),
      appearance: derive(appearance), rotation: derive(rotation)
    }
  }
}

// Local +X follows motion. Roll the local +Z normal about it.
function orientation(speed, roll) {
  const length = Math.hypot(speed[0], speed[1], speed[2])
  const tangent = length ? speed.map(v => v / length) : [1, 0, 0]
  const [x, y, z] = tangent
  const yaw = Math.atan2(y, x), pitch = -Math.atan2(z, Math.hypot(x, y))
  const r = degToRad(roll)
  const c = Math.cos(r), s = Math.sin(r)
  return {
    tangent: new Float32Array(tangent),
    normal: new Float32Array([
      Math.cos(yaw) * Math.sin(pitch) * c + Math.sin(yaw) * s,
      Math.sin(yaw) * Math.sin(pitch) * c - Math.cos(yaw) * s,
      Math.cos(pitch) * c
    ]),
    rotation: new Float32Array([roll, radToDeg(pitch), radToDeg(yaw)])
  }
}

/**
 * Read a fixed tick without advancing the particle owner. Supply xyz0
 * (XYZ, life) and optional vel0 (velocity, age), or separate Float32
 * position, velocity, life and age arrays. Birth ordinals are Uint32.
 * For control textures, velocityMode 'controls' ignores vel0 entirely.
 * Image coordinates are normalized, object/world coordinates in scene
 * units. Only emitter-owned local samples use the current emitter matrix.
 */
export function scatterStream(options = {}) {
  const space = coordinateSpace(options)
  const stream = streams(ownOption(options, 'source'))
  const prior = ownOption(options, 'previous')
  const previous = prior === undefined ? null : streams(prior, true)
  if (previous && previous.count !== stream.count) throw new RangeError('Previous slot count mismatch')
  const mode = ownOption(options, 'velocityMode', 'physical')
  if (mode !== 'physical' && mode !== 'controls') throw new RangeError('Invalid particle velocity mode')
  const physical = mode === 'physical'
  const seedsFor = birthStreams(options)
  const base = vector(ownOption(options, 'scale', [1, 1, 1]))
  const variation = checked(ownOption(options, 'scaleVariation', 0), 0, 1)
  const spin = checked(ownOption(options, 'rotationVariation', 0), 0)
  assertStreamLive(stream)
  if (previous) assertStreamLive(previous)
  const instances = []
  const aliveMask = new Uint8Array(stream.count)
  const skipped = { dead: 0, invalid: 0, outside: 0, masked: 0 }
  for (let slot = 0; slot < stream.count; slot++) {
    const sample = space.resolve(slotAt(stream, slot, physical))
    if (sample.skip) {
      skipped[sample.skip]++
      continue
    }
    const { point, age, life, birthOrdinal } = sample
    const last = previous && space.resolve(slotAt(previous, slot, physical))
    let speed = sample.speed
    let continuous = false
    if (last && !last.skip && last.birthOrdinal === birthOrdinal && age >= last.age) {
      const delta = point.map((x, k) => x - last.point[k])
      continuous = !space.wraps(delta, sample, last)
      if (continuous && !Math.hypot(speed[0], speed[1], speed[2])) speed = delta
    }
    const seeds = seedsFor(slot, birthOrdinal)
    const factor = 1 + variation * (2 * randFrom(seeds.appearance) - 1)
    const scale = Float32Array.from(base, x => checked(x * factor))
    if (scale.includes(0)) throw new RangeError('Degenerate particle scale')
    const roll = Math.fround(spin * (2 * randFrom(seeds.rotation) - 1))
    const position = new Float32Array(space.convert(point, false))
    if (!position.every(Number.isFinite)) {
      skipped.invalid++
      continue
    }
    // Positions and directions are already in scene space. Supply the world
    // transform so instancing does not apply the mesh parent's transform again.
    const frame = orientation(space.convert(speed, true), roll)
    const indexPath = [slot]
    const worldMatrix = composeTransform(position, frame.rotation, scale)
    const normalMatrix = new Float32Array(16)
    const { negativeDeterminant } = validateInstanceTransform(worldMatrix, normalMatrix, { indexPath })
    const instance = {
      ordinal: slot, birthOrdinal, age, life, position, scale, seeds, continuous,
      ...frame, indexPath, worldMatrix, normalMatrix, negativeDeterminant
    }
    Object.defineProperty(instances, instances.length, {
      __proto__: null,
      value: instance, writable: true, enumerable: true, configurable: true
    })
    aliveMask[slot] = 1
  }
  const diagnostics = Object.entries(skipped).filter(([, count]) => count)
    .map(([code, count]) => ({ severity: 'warning', code, count }))
  return { instances, aliveMask, diagnostics }
}
