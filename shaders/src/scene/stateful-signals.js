import { SimulationClock, STEPS_PER_SECOND, stepsPerLoop } from '../runtime/simulation-clock.js'
import { ownOption } from './node.js'
import { REPLICATE_CURVES } from './replicate.js'

const MAX_ARRAY_LENGTH = 0xffffffff
const MAP_CLEAR = Map.prototype.clear
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const SET_ADD = Set.prototype.add
const SET_CLEAR = Set.prototype.clear
const SET_DELETE = Set.prototype.delete
const SET_FOR_EACH = Set.prototype.forEach
const SET_HAS = Set.prototype.has

function safeArrayLength(value) {
  if (!Array.isArray(value)) return -1
  const len = value.length
  return Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : -1
}

function defineOwnArraySlot(array, index, value) {
  Object.defineProperty(array, index, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

function cloneMap(source) {
  const copy = new Map()
  MAP_FOR_EACH.call(source, (value, key) => {
    MAP_SET.call(copy, key, value)
  })
  return copy
}

function cloneSet(source) {
  const copy = new Set()
  SET_FOR_EACH.call(source, value => {
    SET_ADD.call(copy, value)
  })
  return copy
}

function finite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
    throw new RangeError('Expected a finite signal ' + name)
  }
  return value
}

function scalar(node, key, fallback) {
  return finite(ownOption(node, key, fallback), key)
}

function nonnegative(node, key) {
  const value = scalar(node, key)
  if (value < 0) throw new RangeError('Expected nonnegative ' + key)
  return value
}

function integer(node, key, fallback) {
  const value = scalar(node, key, fallback)
  if (!Number.isSafeInteger(value)) throw new RangeError('Expected integer ' + key)
  return value
}

function flag(node, key) {
  const value = ownOption(node, key, false)
  if (typeof value !== 'boolean') throw new TypeError('Expected boolean ' + key)
  return value
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

// Counter endpoints are inclusive. Continuous wraps exclude the upper endpoint.
function bounded(node, value, min, max, discrete) {
  if (min > max) throw new RangeError('Invalid signal bounds')
  if (!flag(node, 'wrap')) return clamp(value, min, max)
  const width = max - min + (discrete ? 1 : 0)
  if (!Number.isFinite(width) || width <= 0 ||
      (discrete && (!Number.isSafeInteger(width) || !Number.isSafeInteger(value - min)))) {
    throw new RangeError('Invalid signal wrap interval')
  }
  if (value >= min && (discrete ? value <= max : value < max)) return value
  const delta = value - min
  // Reduce first when the subtraction loses the lower bound.
  const offset = !discrete && value !== max && delta - value !== -min
    ? (value % width - min % width) % width
    : delta % width
  const wrapped = min + (offset < 0 ? offset + width : offset)
  return !discrete && wrapped >= max ? min : wrapped
}

function evaluate(node, op, prev, dt) {
  switch (op) {
    case 'interp': {
      const from = scalar(node, 'from')
      const to = scalar(node, 'to')
      const t = clamp(scalar(node, 't'), 0, 1)
      const curve = ownOption(node, 'curve', 'linear')
      if (typeof curve !== 'string' || !Object.hasOwn(REPLICATE_CURVES, curve)) {
        throw new RangeError('Unknown interpolation curve')
      }
      return { value: t === 1 ? to : from + (to - from) * REPLICATE_CURVES[curve](t) }
    }
    case 'smooth': {
      const input = scalar(node, 'input')
      const tau = nonnegative(node, 'tau')
      const start = prev?.value ?? scalar(node, 'initial', 0)
      if (tau === 0) return { value: input }
      const ratio = dt / tau
      // Use the nearer endpoint so neither a small step nor a long decay loses precision.
      return { value: ratio < Math.LN2
        ? start + (input - start) * -Math.expm1(-ratio)
        : input + (start - input) * Math.exp(-ratio) }
    }
    case 'inertia': {
      const input = scalar(node, 'input')
      const stiffness = nonnegative(node, 'stiffness')
      const damping = nonnegative(node, 'damping')
      const start = prev?.value ?? scalar(node, 'initial', 0)
      // Implicit Euler for a unit mass keeps a stiff spring stable at fixed dt.
      const velocity = ((prev?.velocity ?? 0) + dt * stiffness * (input - start)) /
        (1 + dt * (damping + dt * stiffness))
      return { value: start + dt * velocity, velocity: finite(velocity, 'velocity') }
    }
    case 'pulse': {
      const input = scalar(node, 'input')
      const last = prev?.input ?? 0
      const edge = ownOption(node, 'edge', 'rising')
      if (edge === 'change') return { input, value: Number(input !== last) }
      if (edge === 'rising') return { input, value: Number(last <= 0 && input > 0) }
      if (edge === 'falling') return { input, value: Number(last > 0 && input <= 0) }
      throw new RangeError('Unknown pulse edge')
    }
    case 'hold':
    case 'counter': {
      const high = scalar(node, 'trigger') > 0
      const rising = high && !prev?.high
      if (op === 'hold') {
        const input = scalar(node, 'input')
        return { high, value: rising ? input : prev?.value ?? scalar(node, 'initial', 0) }
      }
      const min = integer(node, 'min', 0)
      const max = integer(node, 'max', Number.MAX_SAFE_INTEGER - 1)
      const initial = integer(node, 'initial', min)
      const step = integer(node, 'step', 1)
      const next = flag(node, 'reset') ? initial : (prev?.value ?? initial) + (rising ? step : 0)
      if (!Number.isSafeInteger(next)) throw new RangeError('Unsafe counter step')
      return { high, value: bounded(node, next, min, max, true) }
    }
    case 'integrate': {
      const rawMin = ownOption(node, 'min')
      const rawMax = ownOption(node, 'max')
      const min = rawMin === undefined ? -Infinity : finite(rawMin, 'min')
      const max = rawMax === undefined ? Infinity : finite(rawMax, 'max')
      const next = (prev?.value ?? scalar(node, 'initial', 0)) + dt * scalar(node, 'input')
      return { value: bounded(node, next, min, max, false) }
    }
    case 'select': {
      const values = ownOption(node, 'values')
      const count = safeArrayLength(values)
      if (count <= 0) throw new TypeError('Expected signal values')
      const candidates = []
      for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(values, i)) throw new TypeError('Missing signal candidate')
        defineOwnArraySlot(candidates, i, finite(values[i], 'candidate'))
      }
      return { value: candidates[clamp(integer(node, 'index'), 0, count - 1)] }
    }
    default:
      throw new TypeError('Unknown stateful signal operator')
  }
}

/**
 * One store per simulation. Supply the fixed step duration in seconds.
 * Each tick takes an array of scalar samples keyed by the pipeline _id.
 * Reset both clock and store before replaying a recorded input trace.
 */
export class StatefulSignalStore {
  #states = new Map()
  #dt

  constructor(dt = 1 / STEPS_PER_SECOND) {
    this.setStepDuration(dt)
  }

  setStepDuration(dt) {
    finite(dt, 'dt')
    if (dt <= 0) throw new RangeError('Expected positive signal dt')
    this.#dt = dt
  }

  keep() {
    // A step replaces each record, including the prior input and velocity.
    const states = cloneMap(this.#states)
    const dt = this.#dt
    return () => {
      this.#states = cloneMap(states)
      this.#dt = dt
    }
  }

  reset() {
    MAP_CLEAR.call(this.#states)
  }

  /** Paused redraws read the last output without sampling or advancing. */
  get(id) {
    return MAP_GET.call(this.#states, id)?.value
  }

  /**
   * Consume SimulationClock.advance() directly. Wraps retain state, seeks run
   * no steps and a discontinuity runs only the clock's new anchor step.
   */
  advance(tick, sample, resolve) {
    const steps = ArrayBuffer.isView(tick) ? undefined : ownOption(tick, 'steps')
    const count = safeArrayLength(steps)
    if (count < 0) throw new TypeError('Expected signal steps')
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(steps, i)) throw new TypeError('Expected dense signal steps')
      this.step(sample(steps[i]), resolve)
    }
  }

  /** Commit one explicit tick atomically, leaving omitted siblings intact. */
  step(nodes, resolve, readStored = false) {
    const count = safeArrayLength(nodes)
    if (count < 0) throw new TypeError('Expected signal samples')
    const next = new Map()
    // A nested signal reads its child's value from this tick, before the
    // complete set is committed. An invalid sibling cannot publish a half tick.
    const read = id => (MAP_HAS.call(next, id)
      ? MAP_GET.call(next, id)
      : (readStored ? MAP_GET.call(this.#states, id) : undefined))?.value
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(nodes, i)) throw new TypeError('Expected dense signal samples')
      const source = nodes[i]
      const node = resolve ? resolve(source, read) : source
      if (ArrayBuffer.isView(node)) throw new TypeError('Expected a signal sample object')
      const id = ownOption(node, '_id')
      if (typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(id)) {
        throw new TypeError('Missing or invalid signal _id')
      }
      if (MAP_HAS.call(next, id)) throw new RangeError('Duplicate signal _id ' + id)
      const op = ownOption(node, 'op')
      const prev = MAP_GET.call(this.#states, id)
      if (prev && prev.op !== op) throw new TypeError('Changed operator for signal _id ' + id)
      const state = evaluate(node, op, prev, this.#dt)
      finite(state.value, 'output')
      MAP_SET.call(next, id, { op, ...state })
    }
    MAP_FOR_EACH.call(next, (state, id) => {
      MAP_SET.call(this.#states, id, state)
    })
  }
}

// A fractional loop can round to a different grid interval than 1/60 s.
// Use one nominal step for the clock's invalid-duration fallback grid.
function stepSeconds(seconds) {
  return Number.isFinite(seconds) && seconds > 0 ? seconds / stepsPerLoop(seconds) : 1 / STEPS_PER_SECOND
}

/** One clock and signal history per scene binding set. */
export class SceneSignalClock {
  #clock
  #store
  #resetOnJump
  #deferred = new Set()

  constructor(loopDuration = 10, options = {}) {
    this.#resetOnJump = !ArrayBuffer.isView(options) && Boolean(ownOption(options, 'resetOnJump', false))
    this.#clock = new SimulationClock(loopDuration)
    this.#store = new StatefulSignalStore(stepSeconds(loopDuration))
  }

  /** Sample the normalized phase of each due step, including across a loop wrap. */
  advance(phase, sample, resolve, skippedIds = null) {
    const restoreClock = this.#clock.keep()
    const tick = this.#clock.advance(phase)
    const reset = tick.discontinuity && this.#resetOnJump
    // A single step commits atomically. A jump or catch-up can change history
    // before a later sample fails, so preserve the state needed for a retry.
    const restoreSignals = reset || tick.steps.length > 1 ? this.#store.keep() : null
    const restoreDeferred = reset || tick.steps.length > 0 ? cloneSet(this.#deferred) : null
    const stepped = new Set()
    const recordResolve = resolve
      ? (source, read) => {
          const node = resolve(source, read)
          const id = !ArrayBuffer.isView(node) ? ownOption(node, '_id') : undefined
          if (id !== undefined) SET_ADD.call(stepped, id)
          return node
        }
      : undefined
    try {
      if (reset) {
        this.#store.reset()
        SET_CLEAR.call(this.#deferred)
      }
      this.#store.advance(tick, g => {
        const nodes = sample(this.#clock.stepTime(g))
        if (!resolve) {
          const count = safeArrayLength(nodes)
          for (let i = 0; i < count; i++) {
            if (!Object.hasOwn(nodes, i)) continue
            const id = !ArrayBuffer.isView(nodes[i]) ? ownOption(nodes[i], '_id') : undefined
            if (id !== undefined) SET_ADD.call(stepped, id)
          }
        }
        return nodes
      }, recordResolve)
      if (tick.steps.length > 0) {
        SET_FOR_EACH.call(stepped, id => { SET_DELETE.call(this.#deferred, id) })
        if (skippedIds) SET_FOR_EACH.call(skippedIds, id => { SET_ADD.call(this.#deferred, id) })
      }
    } catch (error) {
      restoreSignals?.()
      if (restoreDeferred) this.#deferred = restoreDeferred
      restoreClock()
      throw error
    }
    return tick
  }

  needsSeed(id) {
    return this.#store.get(id) === undefined || SET_HAS.call(this.#deferred, id)
  }

  /** Seed signals skipped on a prior step without advancing the shared grid. */
  seedMissing(sample, resolve) {
    const step = this.#clock.lastStep
    if (step === null) return
    const nodes = sample(this.#clock.stepTime(step))
    const count = safeArrayLength(nodes)
    if (count <= 0) return
    const stepped = new Set()
    const recordResolve = resolve
      ? (source, read) => {
          const node = resolve(source, read)
          const id = !ArrayBuffer.isView(node) ? ownOption(node, '_id') : undefined
          if (id !== undefined) SET_ADD.call(stepped, id)
          return node
        }
      : undefined
    this.#store.step(nodes, recordResolve, true)
    if (!resolve) {
      for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(nodes, i)) continue
        const id = !ArrayBuffer.isView(nodes[i]) ? ownOption(nodes[i], '_id') : undefined
        if (id !== undefined) SET_ADD.call(stepped, id)
      }
    }
    SET_FOR_EACH.call(stepped, id => { SET_DELETE.call(this.#deferred, id) })
  }

  get(id) {
    return this.#store.get(id)
  }

  reset() {
    this.#clock.reset()
    this.#store.reset()
    SET_CLEAR.call(this.#deferred)
  }

  seek(phase) {
    this.#clock.seek(phase)
  }

  setLoopDuration(seconds) {
    this.#store.setStepDuration(stepSeconds(seconds))
    this.#clock.setLoopDuration(seconds)
  }

  /** Restore the live simulation after sampling an offline scene. */
  keep() {
    const restoreClock = this.#clock.keep()
    const restoreSignals = this.#store.keep()
    const deferred = cloneSet(this.#deferred)
    return () => {
      restoreClock()
      restoreSignals()
      this.#deferred = cloneSet(deferred)
    }
  }
}
