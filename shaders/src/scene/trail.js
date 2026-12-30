import { MAX_INSTANCES_PER_SCENE } from '../rendering/mesh-instancing.js'
import { STEPS_PER_SECOND } from '../runtime/simulation-clock.js'
import { isVectorLike, ownOption } from './node.js'
import { buildPathFrames, samplePathKnot } from './path-frame.js'
import { REPLICATE_CURVES } from './replicate.js'

const MAP_CLEAR = Map.prototype.clear
const MAP_DELETE = Map.prototype.delete
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const typedArrayLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'length').get

function defineOwnProperty(target, key, value) {
  Object.defineProperty(target, key, {
    __proto__: null,
    value, writable: true, enumerable: true, configurable: true
  })
}

function checkId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(id)) {
    throw new TypeError('Missing or invalid trail _id')
  }
}

function finite(value, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value)) || value < min || value > max) {
    throw new RangeError('Invalid trail value')
  }
  return value
}

function snapshot(vector, size, min, max) {
  if (!isVectorLike(vector) || (Array.isArray(vector) ? vector.length : typedArrayLength.call(vector)) !== size) {
    throw new TypeError('Invalid trail vector')
  }
  const result = []
  for (let i = 0; i < size; i++) {
    if (!Object.hasOwn(vector, i)) throw new TypeError('Missing trail component')
    defineOwnProperty(result, result.length, Math.fround(finite(vector[i], min, max)))
  }
  return Object.freeze(result)
}

// Partial updates retain the settings of this id, including across silent ticks.
function settings(options, previous) {
  if (!options || typeof options !== 'object' || Array.isArray(options) || ArrayBuffer.isView(options)) throw new TypeError('Invalid trail settings')
  const setting = (key, fallback) => {
    const value = ownOption(options, key)
    return value === undefined ? ownOption(previous, key) ?? fallback : value
  }
  const maxSamples = setting('maxSamples', STEPS_PER_SECOND + 1)
  const lifetime = finite(setting('lifetime', 1))
  const minStepDistance = finite(setting('minStepDistance', 0), 0)
  const curve = setting('curve', 'linear')
  const occlusion = setting('occlusion', 'depth')
  if (!Number.isInteger(maxSamples) || maxSamples < 1 || maxSamples > MAX_INSTANCES_PER_SCENE) {
    throw new RangeError('Invalid trail capacity')
  }
  if (lifetime <= 0) throw new RangeError('Expected positive trail lifetime')
  if (typeof curve !== 'string' || !Object.hasOwn(REPLICATE_CURVES, curve)) {
    throw new RangeError('Invalid trail curve')
  }
  if (occlusion !== 'depth' && occlusion !== 'none') throw new RangeError('Invalid trail occlusion')
  const opacity = snapshot(setting('opacity', [1, 0]), 2, 0, 1)
  const width = snapshot(setting('width', [1, 1]), 2, 0)
  return { maxSamples, lifetime, minStepDistance, curve, occlusion, opacity, width }
}

function readHistory(store, id) {
  const history = MAP_GET.call(store, id)
  if (history == null) return null
  const ring = ownOption(history, 'ring')
  const capacity = Array.isArray(ring) ? ring.length : 0
  const head = ownOption(history, 'head')
  const size = ownOption(history, 'size')
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > MAX_INSTANCES_PER_SCENE ||
      !Number.isSafeInteger(size) || size < 0 || size > capacity ||
      !Number.isSafeInteger(head) || head < 0 || head >= capacity) {
    throw new TypeError('Invalid trail history')
  }
  return {
    ring, capacity, head, size, tick: ownOption(history, 'tick'),
    config: ownOption(history, 'config'), maxSpan: ownOption(history, 'maxSpan')
  }
}

function entry(history, index) {
  const slot = (history.head + index) % history.capacity
  if (!Object.hasOwn(history.ring, slot)) throw new TypeError('Missing trail sample')
  const sample = history.ring[slot]
  const tick = ownOption(sample, 'tick')
  const position = ownOption(sample, 'position')
  if (!Number.isSafeInteger(tick) || !Array.isArray(position)) throw new TypeError('Invalid trail sample')
  return { tick, position: snapshot(position, 3) }
}

function elapsed(tick, sample, lifetime) {
  const steps = tick - sample.tick
  // A duration written as steps * dt can differ from steps / rate by one ulp.
  return lifetime === steps * (1 / STEPS_PER_SECOND) ? lifetime : steps / STEPS_PER_SECOND
}

/**
 * Supply one Map per simulation. Call once per fixed step for each active
 * trail. A null position advances age without emitting a sample. Paused
 * redraws use the readers alone. All validation precedes ring mutation.
 */
export function stepTrail(store, id, position, options = {}) {
  checkId(id)
  const previous = readHistory(store, id)
  const config = settings(options, previous?.config)
  const point = position === null ? null : snapshot(position, 3)
  const tick = (previous?.tick ?? -1) + 1
  if (!Number.isSafeInteger(tick)) throw new RangeError('Trail tick overflow')
  const capacity = config.maxSamples
  const count = previous?.size ?? 0
  // Expiry, distance and capacity changes may consult the same slot.
  // Read only the samples needed by this step, even for a long trail.
  const inspected = new Map()
  const sampleAt = index => {
    if (!MAP_HAS.call(inspected, index)) MAP_SET.call(inspected, index, entry(previous, index))
    return MAP_GET.call(inspected, index)
  }
  let drop = Math.max(0, count - capacity)
  while (drop < count && elapsed(tick, sampleAt(drop), config.lifetime) > config.lifetime) drop++
  let emit = point !== null
  let distance = 0
  if (emit && drop < count) {
    const last = sampleAt(count - 1).position
    distance = Math.hypot(point[0] - last[0], point[1] - last[1], point[2] - last[2])
    emit = distance >= config.minStepDistance
  }
  if (emit && count - drop === capacity) drop++

  let size = count - drop
  let maxSpan = size > 1 ? previous.maxSpan : 0
  if (emit && size && distance > 0) {
    maxSpan = Math.max(maxSpan, distance)
    // Most ticks need only a bound. For extreme scales let the stroke's
    // own arc-length checks reject overflow or lost spans before committing.
    const bound = maxSpan * size
    if (!Number.isFinite(Math.fround(bound)) || distance <= bound * Number.EPSILON) {
      const path = []
      for (let i = 0; i < size; i++) defineOwnProperty(path, i, sampleAt(drop + i).position)
      defineOwnProperty(path, path.length, point)
      buildPathFrames(path)
    }
  }
  let ring = previous?.ring
  let head = 0
  if (previous?.capacity !== capacity) {
    ring = new Array(capacity)
    for (let i = 0; i < size; i++) defineOwnProperty(ring, i, sampleAt(drop + i))
  } else {
    for (let i = 0; i < drop; i++) ring[(previous.head + i) % capacity] = undefined
    head = (previous.head + drop) % capacity
  }
  if (emit) {
    defineOwnProperty(ring, (head + size) % capacity, { tick, position: point })
    size++
  }
  MAP_SET.call(store, id, { config, tick, ring, head, size, maxSpan })
}

/** Reset one history, or every history before a full replay. */
export function resetTrail(store, id) {
  if (id === undefined) return MAP_CLEAR.call(store)
  checkId(id)
  MAP_DELETE.call(store, id)
}

function blend(range, t) {
  return Math.fround((1 - t) * range[0] + t * range[1])
}

/** Read oldest first. Age zero uses the start of each style range. */
export function readTrailPoints(store, id) {
  checkId(id)
  const history = readHistory(store, id)
  if (!history?.size) return Object.freeze([])
  const { tick, size, config } = history
  const { lifetime, curve, opacity, width, occlusion } = settings(config)
  const ease = REPLICATE_CURVES[curve]
  const points = []
  for (let i = 0; i < size; i++) {
    const sample = entry(history, i)
    const age = elapsed(tick, sample, lifetime) / lifetime
    const t = ease(age)
    defineOwnProperty(points, points.length, Object.freeze({
      position: sample.position, age, opacity: blend(opacity, t),
      width: blend(width, t), occlusion
    }))
  }
  return Object.freeze(points)
}

/** Duplicate positions share a frame but keep their own ages and styles. */
export function readTrailStroke(store, id) {
  const points = readTrailPoints(store, id)
  if (!points.length) return points
  const positions = []
  for (let i = 0; i < points.length; i++) defineOwnProperty(positions, i, points[i].position)
  const path = buildPathFrames(positions)
  let index = 0
  const result = []
  for (let i = 0; i < points.length; i++) {
    const point = points[i]
    const knotPos = path.knots[index].position
    if (point.position[0] !== knotPos[0] || point.position[1] !== knotPos[1] || point.position[2] !== knotPos[2]) {
      index++
    }
    const frame = samplePathKnot(path, index)
    defineOwnProperty(result, i, Object.freeze({
      ...point, arcLength: frame.arcLength, u: frame.u,
      tangent: Object.freeze([frame.tangent[0], frame.tangent[1], frame.tangent[2]]),
      normal: Object.freeze([frame.normal[0], frame.normal[1], frame.normal[2]]),
      binormal: Object.freeze([frame.binormal[0], frame.binormal[1], frame.binormal[2]])
    }))
  }
  return Object.freeze(result)
}
