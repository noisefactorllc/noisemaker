import { MAX_INSTANCES_PER_SCENE } from '../rendering/mesh-instancing.js'
import { evaluateBindings, keepBindingValues } from './bindings.js'
import { isVectorLike, ownOption } from './node.js'
import { REPLICATE_CURVES } from './replicate.js'
import { isAnimationDescriptor, isSceneSignal } from './signals.js'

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
  if (!isVectorLike(pair) || pair.length !== 2) throw new RangeError('Expected [start, end] for echo ' + name)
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
  if (!isVectorLike(values)) throw new TypeError('Echo capture must return a numeric vector')
  const result = new Float32Array(values.length)
  for (let i = 0; i < result.length; i++) result[i] = component(values, i, 'binding value')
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

// Expand one frame in draw order. Ordinal zero is the current copy. The
// caller supplies the same bindings as the scene and a synchronous reader
// for the numeric attributes it needs. Each sample owns its snapshot.
export function expandEcho(options = {}, capture) {
  const { copies, phase, step, span, boundary, order, ease, opacity, scale } = echoParameters(options)
  const bindings = ownOption(options, 'bindings', [])
  if (!Array.isArray(bindings)) throw new TypeError('Expected scene bindings')
  const snappedBindings = []
  const bindingCount = bindings.length
  for (let i = 0; i < bindingCount; i++) {
    const binding = Object.hasOwn(bindings, i) ? bindings[i] : undefined
    const descriptor = ownOption(binding, 'descriptor')
    if (!isSceneSignal(descriptor) && !(isAnimationDescriptor(descriptor) && ownOption(descriptor, 'type') === 'Oscillator')) {
      throw new TypeError('Echo requires deterministic scene bindings')
    }
    snappedBindings.push(binding)
  }
  if (Object.hasOwn(bindings, 'signalClock')) {
    Object.defineProperty(snappedBindings, 'signalClock', { value: bindings.signalClock })
  }
  if (Object.hasOwn(bindings, 'sampleSignals')) {
    Object.defineProperty(snappedBindings, 'sampleSignals', { value: bindings.sampleSignals })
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
      records[i] = record
    }
    return records
  } finally {
    restore()
  }
}
