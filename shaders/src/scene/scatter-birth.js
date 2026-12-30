import { drawU32, joinKey, randFrom } from '../lang/draws.js'
import { MAX_INSTANCES_PER_SCENE } from '../rendering/mesh-instancing.js'
import { worldDirection, worldPoint } from './hierarchy.js'
import { degToRad, lookAtMatrix, mat4 } from './math.js'
import { isVectorLike, ownOption } from './node.js'
import { scatterClusters } from './scatter.js'
import { scatterStream } from './scatter-stream.js'
import { MAX_WEIGHT_CELLS } from './scatter-weighted.js'

const ZERO = [0, 0, 0]
const UP = [0, 1, 0]

function scalar(x, min = -Infinity, max = Infinity) {
  if (typeof x !== 'number' || !Number.isFinite(Math.fround(x)) || x < min || x > max) {
    throw new RangeError('Invalid seed parameter')
  }
  return x
}

function integer(x, min, max) {
  if (!Number.isSafeInteger(x) || x < min || x > max) throw new RangeError('Invalid seed integer')
  return x
}

function component(v, i, label) {
  if (!Object.hasOwn(v, i)) throw new TypeError('Expected XYZ ' + label)
  return v[i]
}

function vector(v, min) {
  if (vectorLength(v) !== 3) throw new TypeError('Expected XYZ sample')
  const read = i => scalar(component(v, i, 'sample'), min)
  return [read(0), read(1), read(2)]
}

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype)
const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag).get
const typedArrayLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'length').get
const typedArrayAt = typedArrayPrototype.at

function vectorLength(value) {
  if (!isVectorLike(value)) return -1
  if (Array.isArray(value)) return value.length
  // A detached or out-of-bounds view also reports zero length.
  typedArrayAt.call(value, 0)
  return typedArrayLength.call(value)
}

// Keep placement and launch in the same frame without rounding the transform.
// scatterStream validates the affine row and the coordinates of this copy.
function snapshotEmitter(matrix) {
  if (matrix === undefined) return undefined
  if (vectorLength(matrix) !== 16) throw new TypeError('Expected affine emitter matrix')
  return Array.from({ __proto__: null, length: 16 }, (_, i) => {
    if (!Object.hasOwn(matrix, i)) {
      if (i % 4 === 3) throw new TypeError('Expected affine emitter matrix')
      throw new RangeError('worldPoint requires a finite 16-element matrix')
    }
    return matrix[i]
  })
}

function channel(previous, name, Type, size, data = ownOption(previous, name)) {
  if (previous === undefined) return new Type(size)
  if (typedArrayTag.call(data) !== Type.name || vectorLength(data) !== size || !Type.prototype.every.call(data, Number.isFinite)) {
    throw new TypeError('Invalid previous birth channel ' + name)
  }
  return new Type(data)
}

// Draw uniformly in solid angle. The transposed view frame points local +Z
// along the emission axis, including at the poles.
function launch(axis, speed, spread, seed) {
  const length = Math.hypot(axis[0], axis[1], axis[2])
  if (!speed || !length) return ZERO
  const direction = [axis[0] / length, axis[1] / length, axis[2] / length]
  if (!spread) return [direction[0] * speed, direction[1] * speed, direction[2] * speed]
  const z = randFrom(drawU32(seed, 'cone'), Math.cos(degToRad(spread)), 1)
  const angle = randFrom(drawU32(seed, 'azimuth'), 0, 2 * Math.PI)
  const r = Math.sqrt(1 - z * z)
  const frame = lookAtMatrix(new Float32Array(16), direction, ZERO, UP)
  mat4.transpose(frame, frame)
  const point = worldPoint([0, 0, 0], frame, [r * Math.cos(angle), r * Math.sin(angle), z])
  return [speed * point[0], speed * point[1], speed * point[2]]
}

function initialAxis(direction, v, position, origin, linear) {
  if (direction === 'radial') {
    return [position[0] - origin[0], position[1] - origin[1], position[2] - origin[2]]
  }
  if (!linear || !Math.hypot(v[0], v[1], v[2])) return v
  return direction === 'normal' ? worldDirection([0, 0, 0], linear, v) : worldPoint([0, 0, 0], linear, v)
}

function initialPhase(options, lifespan) {
  const start = ownOption(options, 'start', 'burst')
  const phase = ownOption(options, 'phase'), age = ownOption(options, 'age')
  if (start === 'staggered' && phase === undefined && age === undefined) return null
  if (start !== 'burst' || (phase !== undefined && age !== undefined)) throw new TypeError('Invalid birth timing')
  const fraction = age === undefined ? scalar(phase === undefined ? 0 : phase, 0) : scalar(age, 0) / lifespan
  if (Math.fround(fraction) >= 1) throw new RangeError('Initial age must precede expiry')
  return fraction
}

/**
 * Initialize split world-space channels for scatterStream. Supply scatter rows
 * or source(slot, placementSeed, birthOrdinal). Image positions are normalized,
 * object and world positions and launch vectors use scene units. A field row
 * supplies its sampled XYZ vector as field. Speed is in units per second,
 * spread in degrees, life and age in seconds, phase in [0, 1).
 *
 * A burst shares one starting phase. Staggering changes age without integrating
 * motion. Pass the last owned state as previous and increment just the birth
 * ordinals to respawn. Omitting previous starts a fresh emission.
 */
export function scatterBirth(options = {}) {
  const get = (key, fallback) => ownOption(options, key, fallback)
  const source = get('source'), previous = get('previous')
  const previousLife = ownOption(previous, 'life', null)
  const sourceCount = Array.isArray(source) ? source.length : undefined
  const count = integer(get('count', sourceCount ?? (previousLife == null ? 1 : vectorLength(previousLife))),
    0, MAX_INSTANCES_PER_SCENE)
  if (source !== undefined && typeof source !== 'function' && sourceCount !== count) {
    throw new TypeError('Expected one birth sample per slot')
  }
  const birthOrdinal = channel(previous, 'birthOrdinal', Uint32Array, count)
  const ordinal = get('birthOrdinal', birthOrdinal)
  if (typedArrayTag.call(ordinal) === 'Uint32Array') {
    if (vectorLength(ordinal) !== count) throw new RangeError('Mismatched birth ordinals')
  } else integer(ordinal, 0, 0xffffffff)
  const space = get('space'), image = space === 'image'
  const pivot = vector(get('pivot', image ? [0.5, 0.5, 0] : ZERO))
  for (let k = 0; k < 3; k++) pivot[k] = Math.fround(pivot[k])
  const extent = vector(get('extent', [1, 1, 1]), 0)
  const direction = get('direction', 'radial')
  if (direction !== 'radial' && direction !== 'tangent' && direction !== 'normal' && direction !== 'field') throw new TypeError('Invalid birth direction')
  const speed = scalar(get('speed', 0), 0), spread = scalar(get('spread', 0), 0, 180)
  const lifespan = Math.fround(scalar(get('lifespan', 1), 0))
  if (!lifespan) throw new RangeError('Expected positive lifespan')
  const phase = initialPhase(options, lifespan)
  const seed = get('seed', 0), occurrence = integer(get('occurrence', 0), 0, Number.MAX_SAFE_INTEGER)
  const placement = drawU32(seed, joinKey('scatter', occurrence, 'birth'))
  const state = {
    position: channel(previous, 'position', Float32Array, count * 3),
    velocity: channel(previous, 'velocity', Float32Array, count * 3),
    life: channel(previous, 'life', Float32Array, count, previousLife),
    age: channel(previous, 'age', Float32Array, count),
    phase: channel(previous, 'phase', Float32Array, count),
    birthOrdinal,
    appearanceSeed: channel(previous, 'appearanceSeed', Uint32Array, count),
    mask: channel(previous, 'mask', Uint8Array, count)
  }

  // Reuse the stream's boundary, pivot, emitter transform and per-birth
  // streams. Retained slots have no input life and never sample the source.
  const position = new Float32Array(count * 3), life = new Float32Array(count)
  const axes = new Array(count)
  for (let i = 0; i < count; i++) {
    const id = typeof ordinal === 'number' ? ordinal : ordinal[i]
    if (previous && id === state.birthOrdinal[i]) continue
    const key = drawU32(placement, joinKey(i, id))
    if (Array.isArray(source) && !Object.hasOwn(source, i)) throw new TypeError('Missing birth sample')
    const sample = typeof source === 'function' ? source(i, key, id) : source?.[i]
    if (source === undefined) {
      for (let k = 0; k < 3; k++) {
        const u = randFrom(drawU32(key, String(k)))
        position[3 * i + k] = image ? (k === 2 ? 0 : u) : pivot[k] + (u - 0.5) * extent[k]
      }
    } else {
      position.set(vector(ownOption(sample, 'position')), i * 3)
    }
    if (direction !== 'radial') {
      Object.defineProperty(axes, i, {
        __proto__: null,
        value: vector(ownOption(sample, direction)), writable: true, enumerable: true, configurable: true
      })
    }
    life[i] = lifespan
    state.birthOrdinal[i] = id
    if (previous) {
      // A discarded respawn must not expose the old occupant.
      state.mask[i] = state.life[i] = state.age[i] = state.phase[i] = state.appearanceSeed[i] = 0
      state.position.fill(0, i * 3, i * 3 + 3)
      state.velocity.fill(0, i * 3, i * 3 + 3)
    }
  }
  const emitterMatrix = space === 'world' ? undefined : snapshotEmitter(get('emitterMatrix'))
  const fresh = scatterStream({
    source: { position, life, birthOrdinal: state.birthOrdinal },
    space, pivot, extent, boundary: get('boundary'), owner: space === 'world' ? 'stream' : 'emitter',
    emitterMatrix, seed, occurrence, appearanceSeed: get('appearanceSeed', seed)
  })
  for (let i = 0; i < fresh.diagnostics.length; i++) {
    if (fresh.diagnostics[i].code === 'invalid') throw new RangeError('Unrepresentable birth position')
  }
  const origin = space === 'world' ? pivot : emitterMatrix ? worldPoint([0, 0, 0], emitterMatrix, ZERO) : ZERO
  if (space !== 'world' && emitterMatrix) {
    for (let k = 0; k < 3; k++) origin[k] = Math.fround(origin[k])
  }
  const linear = emitterMatrix && Array.from({ __proto__: null, length: 16 },
    (_, i) => i >= 12 && i < 15 ? 0 : emitterMatrix[i])
  for (let index = 0; index < fresh.instances.length; index++) {
    const row = fresh.instances[index]
    const i = row.ordinal
    const axis = initialAxis(direction, direction === 'radial' ? undefined : axes[i], row.position, origin, linear)
    const velocity = launch(axis, speed, spread, row.seeds.velocity)
    state.position.set(row.position, i * 3)
    for (let k = 0; k < 3; k++) state.velocity[i * 3 + k] = scalar(velocity[k])
    state.life[i] = lifespan
    state.phase[i] = phase ?? randFrom(drawU32(placement, joinKey('phase', i, row.birthOrdinal)))
    state.age[i] = state.phase[i] * lifespan
    if (state.age[i] >= lifespan) throw new RangeError('Initial age rounds to expiry')
    state.appearanceSeed[i] = row.seeds.appearance
    state.mask[i] = 1
  }
  return state
}

function deposit(data, width, height, depth, point) {
  if (vectorLength(point) !== 3) throw new TypeError('Expected XYZ deposit')
  const x = integer(component(point, 0, 'deposit'), 0, width - 1)
  const y = integer(component(point, 1, 'deposit'), 0, height - 1)
  const z = integer(component(point, 2, 'deposit'), 0, depth - 1)
  data[(z * height + y) * width + x]++
}

function populate(data, width, height, depth, get) {
  switch (get('recipe')) {
    case 'points': {
      const points = get('points')
      if (!Array.isArray(points)) throw new TypeError('Expected point deposits')
      const count = integer(points.length, 1, MAX_INSTANCES_PER_SCENE)
      for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(points, i)) throw new TypeError('Missing deposit')
        deposit(data, width, height, depth, points[i])
      }
      break
    }
    case 'bands': {
      const layers = integer(get('layers', 1), 1, height)
      for (let z = 0; z < depth; z++) {
        for (let i = 0; i < layers; i++) {
          const y = Math.floor((i + 0.5) * height / layers)
          const start = (z * height + y) * width
          data.fill(1, start, start + width)
        }
      }
      break
    }
    case 'clusters': {
      const count = integer(get('count', 1), 1, MAX_INSTANCES_PER_SCENE)
      const clusters = integer(get('clusters', 1), 1, count)
      const size = [width, height, depth]
      const rows = scatterClusters({
        count, clusters, seed: get('seed', 0), occurrence: get('occurrence', 0), spread: get('spread', 0.25),
        extent: size, center: [width / 2, height / 2, depth / 2]
      })
      for (let i = 0; i < rows.length; i++) {
        const cell = [0, 0, 0]
        for (let k = 0; k < 3; k++) cell[k] = Math.min(size[k] - 1, Math.floor(rows[i].position[k]))
        deposit(data, width, height, depth, cell)
      }
      break
    }
    case 'volume': {
      const source = get('data')
      const tag = typedArrayTag.call(source)
      if ((tag !== 'Float32Array' && tag !== 'Uint8Array') || vectorLength(source) !== data.length) {
        throw new TypeError('Expected a single-channel volume')
      }
      data.set(source)
      break
    }
    default:
      throw new TypeError('Invalid field recipe')
  }
}

/**
 * Seed a row-major scalar field with a common total mass. Points use integer
 * cell coordinates. Bands occupy XZ planes. Bounds are inclusive cell indices
 * measured from the stored Float32 values, as are mass and live fraction.
 */
export function seedScatterField(options = {}) {
  const get = (key, fallback) => ownOption(options, key, fallback)
  const width = integer(get('width'), 1, MAX_WEIGHT_CELLS)
  const height = integer(get('height'), 1, MAX_WEIGHT_CELLS)
  const depth = integer(get('depth', 1), 1, MAX_WEIGHT_CELLS)
  const count = integer(width * height * depth, 1, MAX_WEIGHT_CELLS)
  const target = scalar(get('mass', 1), 0)
  const data = new Float32Array(count)
  populate(data, width, height, depth, get)
  const total = data.reduce((sum, v) => sum + scalar(v, 0), 0)
  if (!total || !target) throw new RangeError('Expected positive field mass')
  const min = [width, height, depth], max = [0, 0, 0]
  let mass = 0, live = 0
  for (let i = 0; i < count; i++) {
    if (!data[i]) continue
    data[i] = data[i] / total * target
    if (!data[i]) continue
    mass += data[i]
    live++
    const cell = [i % width, Math.floor(i / width) % height, Math.floor(i / (width * height))]
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], cell[k])
      max[k] = Math.max(max[k], cell[k])
    }
  }
  if (Math.abs(mass - target) > target * 1e-6) throw new RangeError('Field mass outside Float32 precision')
  return { width, height, depth, channels: 1, data, metrics: { mass, liveFraction: live / count, bounds: { min, max } } }
}
