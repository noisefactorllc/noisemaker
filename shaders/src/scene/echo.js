import { MAX_INSTANCES_PER_SCENE } from '../rendering/mesh-instancing.js'
import { evaluateBindings, keepBindingValues } from './bindings.js'
import { ownOption, vectorLength } from './node.js'
import { REPLICATE_CURVES } from './replicate.js'
import { isAnimationDescriptor, isSceneSignal } from './signals.js'

const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set

function defineOwnProperty(target, key, value) {
  Object.defineProperty(target, key, {
    __proto__: null,
    value, writable: true, enumerable: true, configurable: true
  })
}

function finite(value, name, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value)) || value < min || value > max) {
    throw new RangeError('Invalid echo ' + name)
  }
  return value
}

function component(values, index, name, min, max) {
  return finite(Object.hasOwn(values, index) ? values[index] : undefined, name, min, max)
}

function decay(options, name, max) {
  const pair = ownOption(options, name, [1, 1])
  if (vectorLength(pair) !== 2) throw new RangeError('Expected [start, end] for echo ' + name)
  const start = component(pair, 0, name, 0, max)
  const end = component(pair, 1, name, 0, max)
  return t => Math.fround(start * (1 - t) + end * t)
}

function samplePhase(phase, lag, boundary, wrappedLag) {
  if (boundary === 'clamp') return Math.max(0, Math.min(1, phase - lag))
  // Preserve the actual current endpoint for seam checks. Only historical
  // samples need to look back into a prior cycle.
  if (lag === 0 && phase === 1) return 1
  // Remove whole cycles before subtraction so a large delay cannot absorb
  // the fractional phase. Decimal steps may approach a seam from either side.
  const current = phase % 1
  const time = current - wrappedLag
  const wrapped = time - Math.floor(time)
  return lag > 0 && (Math.fround(wrapped) === 1 || wrapped <= Number.EPSILON * Math.abs(current)) ? 0 : wrapped
}

function snapshot(capture) {
  const values = capture()
  const length = vectorLength(values)
  if (!Number.isSafeInteger(length) || length < 0) throw new TypeError('Echo capture must return a numeric vector')
  const result = new Float32Array(length)
  for (let i = 0; i < length; i++) result[i] = component(values, i, 'binding value')
  return result
}

// Validate before allocating any copies, even for nested templates.
export function echoParameters(options) {
  const copies = ownOption(options, 'copies', 1)
  if (!Number.isInteger(copies) || copies < 1 || copies > MAX_INSTANCES_PER_SCENE) {
    throw new RangeError('Invalid echo copies')
  }
  const phase = finite(ownOption(options, 'phase', 0), 'phase')
  const step = ownOption(options, 'step')
  const span = ownOption(options, 'span')
  if (step !== undefined && span !== undefined) throw new RangeError('Choose echo step or span')
  if (step !== undefined) finite(step, 'step', 0)
  if (span !== undefined) finite(span, 'span', 0)
  const boundary = ownOption(options, 'boundary', 'wrap')
  const order = ownOption(options, 'order', 'oldestFirst')
  const curve = ownOption(options, 'curve', 'linear')
  if (boundary !== 'wrap' && boundary !== 'clamp') throw new RangeError('Invalid echo boundary')
  if (order !== 'oldestFirst' && order !== 'newestFirst') throw new RangeError('Invalid echo order')
  if (typeof curve !== 'string' || !Object.hasOwn(REPLICATE_CURVES, curve)) throw new RangeError('Invalid echo curve')
  const ease = REPLICATE_CURVES[curve]
  const opacity = decay(options, 'opacity', 1)
  const scale = decay(options, 'scale', Infinity)
  return { copies, phase, step, span, boundary, order, ease, opacity, scale }
}

// Keep plain records by identity. For accessor-backed records, read only
// fields the evaluator uses, once across all copies and shared bindings.
function stableRecord(record, cache, vectorTarget = false) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return record
  if (MAP_HAS.call(cache, record)) return MAP_GET.call(cache, record)
  const fields = Object.getOwnPropertyDescriptors(record)
  let changed = false
  for (const key of Object.keys(fields)) {
    const getter = ownOption(fields[key], 'get')
    if (!getter) continue
    changed = true
    fields[key].get = function () {
      const value = getter.call(record)
      Object.defineProperty(this, key, { __proto__: null, value })
      return value
    }
    fields[key].configurable = true
  }
  if (changed && vectorTarget) {
    // Dirty propagation belongs to the real node, not its read view.
    fields._markDirty = { value() {
      const mark = record._markDirty
      if (typeof mark === 'function') mark.call(record)
    } }
  }
  if (changed) {
    for (const key of Reflect.ownKeys(fields)) fields[key] = { __proto__: null, ...fields[key] }
  }
  const result = changed ? Object.create(Object.getPrototypeOf(record), fields) : record
  MAP_SET.call(cache, record, result)
  return result
}

// Expand one frame in draw order. Ordinal zero is the current copy. The
// caller supplies the same bindings as the scene and a synchronous reader
// for the numeric attributes it needs. Each sample owns its snapshot.
export function expandEcho(options = {}, capture) {
  const { copies, phase, step, span, boundary, order, ease, opacity, scale } = echoParameters(options)
  const bindings = ownOption(options, 'bindings', [])
  if (!Array.isArray(bindings)) throw new TypeError('Expected scene bindings')
  const snappedBindings = []
  const descriptors = new Map()
  const targets = new Map()
  const bindingCount = bindings.length
  for (let i = 0; i < bindingCount; i++) {
    const binding = Object.hasOwn(bindings, i) ? bindings[i] : undefined
    const descriptor = stableRecord(ownOption(binding, 'descriptor'), descriptors)
    if (!isSceneSignal(descriptor) && !(isAnimationDescriptor(descriptor) && ownOption(descriptor, 'type') === 'Oscillator')) {
      throw new TypeError('Echo requires deterministic scene bindings')
    }
    const saved = { __proto__: null, descriptor }
    for (const key of ['target', 'channel', 'kind', 'index', 'range', 'scope', 'field', 'min', 'max', 'nonNegative']) {
      if (Object.hasOwn(binding, key)) saved[key] = binding[key]
    }
    if (Number.isInteger(saved.index)) saved.target = stableRecord(saved.target, targets, true)
    if (saved.range) saved.range = stableRecord(saved.range, descriptors)
    defineOwnProperty(snappedBindings, snappedBindings.length, saved)
  }
  for (const key of ['signalClock', 'sampleSignals']) {
    Object.defineProperty(snappedBindings, key, { __proto__: null, value: Object.hasOwn(bindings, key) ? bindings[key] : undefined })
  }
  if ((snappedBindings.length || capture !== undefined) && typeof capture !== 'function') {
    throw new TypeError('Expected a numeric echo capture function')
  }

  const restore = keepBindingValues(snappedBindings)
  try {
    const last = copies - 1
    const records = new Array(copies)
    for (let i = 0; i < copies; i++) {
      const ordinal = order === 'oldestFirst' ? last - i : i
      const age = last ? ordinal / last : 0
      const lag = span === undefined ? ordinal * (step ?? 0) : span * age
      // A span is divided across the copy intervals. Reduce it modulo the
      // interval count before multiplication can round away fractional cycles.
      let wrappedLag = lag % 1
      if (step !== undefined) wrappedLag = (ordinal * (step % 1)) % 1
      else if (span !== undefined && ordinal > 0 && ordinal < last) {
        wrappedLag = ((span % last) * ordinal % last) / last
      }
      const time = samplePhase(phase, lag, boundary, wrappedLag)
      const t = age === 0 || age === 1 ? age : ease(age)
      const record = { ordinal, phase: Math.fround(time), opacity: opacity(t), scale: scale(t) }
      if (snappedBindings.length) evaluateBindings(snappedBindings, time)
      if (capture) record.values = snapshot(capture)
      defineOwnProperty(records, i, record)
    }
    return records
  } finally {
    restore()
  }
}
