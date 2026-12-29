import { MAX_INSTANCES_PER_SCENE } from '../rendering/mesh-instancing.js'
import { STEPS_PER_SECOND } from '../runtime/simulation-clock.js'
import { isVectorLike, ownOption } from './node.js'
import { buildPathFrames, samplePathKnot } from './path-frame.js'
import { REPLICATE_CURVES } from './replicate.js'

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
  if (!isVectorLike(vector) || vector.length !== size) throw new TypeError('Invalid trail vector')
  const result = []
  for (let i = 0; i < size; i++) {
    if (!Object.hasOwn(vector, i)) throw new TypeError('Missing trail component')
    result.push(Math.fround(finite(vector[i], min, max)))
  }
  return Object.freeze(result)
}

// Partial updates retain the settings of this id, including across silent ticks.
function settings(options, previous) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Invalid trail settings')
  const maxSamples = ownOption(options, 'maxSamples', previous?.maxSamples ?? STEPS_PER_SECOND + 1)
  const lifetime = finite(ownOption(options, 'lifetime', previous?.lifetime ?? 1))
  const minStepDistance = finite(ownOption(options, 'minStepDistance', previous?.minStepDistance ?? 0), 0)
  const curve = ownOption(options, 'curve', previous?.curve ?? 'linear')
  const occlusion = ownOption(options, 'occlusion', previous?.occlusion ?? 'depth')
  if (!Number.isInteger(maxSamples) || maxSamples < 1 || maxSamples > MAX_INSTANCES_PER_SCENE) {
    throw new RangeError('Invalid trail capacity')
  }
  if (lifetime <= 0) throw new RangeError('Expected positive trail lifetime')
  if (typeof curve !== 'string' || !Object.hasOwn(REPLICATE_CURVES, curve)) {
    throw new RangeError('Invalid trail curve')
  }
  if (occlusion !== 'depth' && occlusion !== 'none') throw new RangeError('Invalid trail occlusion')
  const opacity = snapshot(ownOption(options, 'opacity', previous?.opacity ?? [1, 0]), 2, 0, 1)
  const width = snapshot(ownOption(options, 'width', previous?.width ?? [1, 1]), 2, 0)
  return { maxSamples, lifetime, minStepDistance, curve, occlusion, opacity, width }
}

function entry(history, index) {
  return history.ring[(history.head + index) % history.ring.length]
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
  const previous = store.get(id)
  const config = settings(options, previous?.config)
  const point = position === null ? null : snapshot(position, 3)
  const tick = (previous?.tick ?? -1) + 1
  if (!Number.isSafeInteger(tick)) throw new RangeError('Trail tick overflow')
  const capacity = config.maxSamples
  const count = previous?.size ?? 0
  let drop = Math.max(0, count - capacity)
  while (drop < count && elapsed(tick, entry(previous, drop), config.lifetime) > config.lifetime) drop++
  let emit = point !== null
  let distance = 0
  if (emit && drop < count) {
    const last = entry(previous, count - 1).position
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
      const path = Array.from({ length: size }, (_, i) => entry(previous, drop + i).position)
      path.push(point)
      buildPathFrames(path)
    }
  }
  let ring = previous?.ring
  let head = 0
  if (ring?.length !== capacity) {
    ring = new Array(capacity)
    for (let i = 0; i < size; i++) ring[i] = entry(previous, drop + i)
  } else {
    for (let i = 0; i < drop; i++) ring[(previous.head + i) % capacity] = undefined
    head = (previous.head + drop) % capacity
  }
  if (emit) {
    ring[(head + size) % capacity] = { tick, position: point }
    size++
  }
  store.set(id, { config, tick, ring, head, size, maxSpan })
}

/** Reset one history, or every history before a full replay. */
export function resetTrail(store, id) {
  if (id === undefined) return store.clear()
  checkId(id)
  store.delete(id)
}

function blend([start, end], t) {
  return Math.fround((1 - t) * start + t * end)
}

/** Read oldest first. Age zero uses the start of each style range. */
export function readTrailPoints(store, id) {
  checkId(id)
  const history = store.get(id)
  if (!history?.size) return Object.freeze([])
  const { tick, size, config } = history
  const ease = REPLICATE_CURVES[config.curve]
  const points = []
  for (let i = 0; i < size; i++) {
    const sample = entry(history, i)
    const age = elapsed(tick, sample, config.lifetime) / config.lifetime
    const t = ease(age)
    points.push(Object.freeze({
      position: sample.position, age, opacity: blend(config.opacity, t),
      width: blend(config.width, t), occlusion: config.occlusion
    }))
  }
  return Object.freeze(points)
}

/** Duplicate positions share a frame but keep their own ages and styles. */
export function readTrailStroke(store, id) {
  const points = readTrailPoints(store, id)
  if (!points.length) return points
  const path = buildPathFrames(points.map(p => p.position))
  let index = 0
  return Object.freeze(points.map(point => {
    if (point.position.some((v, k) => v !== path.knots[index].position[k])) index++
    const frame = samplePathKnot(path, index)
    return Object.freeze({
      ...point, arcLength: frame.arcLength, u: frame.u,
      tangent: Object.freeze([...frame.tangent]),
      normal: Object.freeze([...frame.normal]),
      binormal: Object.freeze([...frame.binormal])
    })
  }))
}
