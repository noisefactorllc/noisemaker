import { ColorSpace, InterpolationType, OctaveBlending, ValueDistribution } from './constants.js'
import {
  values,
  hsvToRgb,
  rgbToHsv,
  ridge,
  refract,
  normalize,
  clamp01,
  combineOctaves,
  OctaveCombineMode,
  freqForShape,
  proportionalDownsample,
  fxaa,
  setSeed as setValueSeed,
} from './value.js'
import { oklabToRgb } from './oklab.js'
import { Tensor } from './tensor.js'
import { random as simplexRandom } from './simplex.js'
import { setSeed as setRngSeed } from './rng.js'
import { EFFECTS } from './effectsRegistry.js'
import { YieldController } from './asyncHelpers.js'

function toCamelCase(prop) {
  return typeof prop === 'string'
    ? prop.replace(/_([a-z])/g, (_, c) => c.toUpperCase())
    : prop
}

function toSnakeCase(prop) {
  return typeof prop === 'string'
    ? prop.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
    : prop
}

const MAX_RESOLVE_DEPTH = 64
const MAX_CONTAINER_DEPTH = 512

function resolveEffectParam(value, settings, seen = new WeakSet(), depth = 0) {
  if (depth > MAX_CONTAINER_DEPTH) {
    throw new RangeError(
      `Octave effect parameter nesting exceeded maximum depth (${MAX_CONTAINER_DEPTH})`,
    )
  }
  if (typeof value === 'function') {
    return value(settings)
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new Error('Cycle detected in octave effect parameter array')
    }
    seen.add(value)
    try {
      return value.map((item) => resolveEffectParam(item, settings, seen, depth + 1))
    } finally {
      seen.delete(value)
    }
  }
  return value
}

function createSettingsProxy(settings) {
  if (!settings || typeof settings !== 'object') {
    return settings
  }
  return new Proxy(settings, {
    get(target, prop, receiver) {
      if (prop in target) {
        return Reflect.get(target, prop, receiver)
      }
      const key = toCamelCase(prop)
      if (key in target) {
        return Reflect.get(target, key, receiver)
      }
      return Reflect.get(target, prop, receiver)
    },
    has(target, prop) {
      if (prop in target) {
        return true
      }
      const key = toCamelCase(prop)
      return key in target
    },
  })
}

function formatInvalidValue(value) {
  if (typeof value === 'symbol') {
    return value.toString()
  }
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[unformattable value]'
    }
  }
}

function defineOwnProp(obj, key, value) {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

function assertValidGeneratorShape(shape, fnName) {
  if (!Array.isArray(shape) || shape.length !== 3) {
    throw new Error('Shape must be a [height, width, channels] array')
  }
  const [h, w, c] = shape
  if (
    !Number.isSafeInteger(h) || h <= 0 ||
    !Number.isSafeInteger(w) || w <= 0 ||
    !Number.isSafeInteger(c) || c <= 0
  ) {
    throw new RangeError(`${fnName} shape dimensions must be positive safe integers`)
  }
  const total = h * w * c
  if (!Number.isSafeInteger(total) || total <= 0) {
    throw new RangeError(`${fnName} shape element count exceeds safe integer limit`)
  }
}

function assertFiniteOption(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`)
  }
}

function assertFiniteOrBoolOption(value, name) {
  if (typeof value === 'boolean') return
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number or boolean`)
  }
}

function assertValidSeedOption(seed, fnName) {
  if (seed === undefined || seed === null) {
    return null
  }
  if (typeof seed !== 'number') {
    throw new TypeError(`${fnName} seed must be a number, got ${formatInvalidValue(seed)}`)
  }
  if (!Number.isFinite(seed)) {
    throw new RangeError(`${fnName} seed must be a finite number, got ${formatInvalidValue(seed)}`)
  }
  return seed
}

function resolveParam(
  value,
  settings,
  proxy = null,
  seen = new Set(),
  resolved = new WeakMap(),
  fnDepth = 0,
  containerDepth = 0,
) {
  const context = proxy ?? createSettingsProxy(settings)
  if (typeof value === 'function') {
    if (seen.has(value)) {
      return value
    }
    if (fnDepth >= MAX_RESOLVE_DEPTH) {
      throw new Error(
        `Dynamic parameter function exceeded maximum resolution depth (${MAX_RESOLVE_DEPTH})`,
      )
    }
    seen.add(value)
    const attempts = []
    if (value.length === 0) {
      attempts.push(() => value())
    }
    attempts.push(() => value(context))
    let result
    let succeeded = false
    for (const attempt of attempts) {
      try {
        result = attempt()
        succeeded = true
        break
      } catch {
        // Try the next invocation strategy; if all fail we'll return the
        // original callable so the caller can decide how to handle it.
      }
    }
    if (!succeeded) {
      return value
    }
    if (result === value) {
      return value
    }
    return resolveParam(result, settings, context, seen, resolved, fnDepth + 1, containerDepth)
  }
  if (Array.isArray(value)) {
    if (resolved.has(value)) {
      return resolved.get(value)
    }
    if (containerDepth >= MAX_CONTAINER_DEPTH) {
      throw new RangeError(
        `Parameter container nesting exceeded maximum depth (${MAX_CONTAINER_DEPTH})`,
      )
    }
    const out = []
    resolved.set(value, out)
    for (let i = 0; i < value.length; i++) {
      out.push(
        resolveParam(value[i], settings, context, new Set(seen), resolved, 0, containerDepth + 1),
      )
    }
    return out
  }
  if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) {
    if (resolved.has(value)) {
      return resolved.get(value)
    }
    if (containerDepth >= MAX_CONTAINER_DEPTH) {
      throw new RangeError(
        `Parameter container nesting exceeded maximum depth (${MAX_CONTAINER_DEPTH})`,
      )
    }
    const out = {}
    resolved.set(value, out)
    for (const [k, v] of Object.entries(value)) {
      defineOwnProp(
        out,
        k,
        resolveParam(v, settings, context, new Set(seen), resolved, 0, containerDepth + 1),
      )
    }
    return out
  }
  return value
}

function resolveFrequencyComponents(freqValue, settings) {
  const context = createSettingsProxy(settings)
  let components
  if (Array.isArray(freqValue)) {
    const first = freqValue[0]
    const second = freqValue.length > 1 ? freqValue[1] : first
    components = [first, second]
  } else if (freqValue && typeof freqValue === 'object') {
    const yCandidate =
      freqValue.y ??
      freqValue.yr ??
      freqValue.freqY ??
      freqValue.freq_y ??
      freqValue.height ??
      freqValue.h ??
      freqValue[0]
    const xCandidate =
      freqValue.x ??
      freqValue.xr ??
      freqValue.freqX ??
      freqValue.freq_x ??
      freqValue.width ??
      freqValue.w ??
      freqValue[1]
    const fallback =
      typeof freqValue.value !== 'undefined' ? freqValue.value : yCandidate
    components = [
      typeof yCandidate !== 'undefined' ? yCandidate : fallback,
      typeof xCandidate !== 'undefined' ? xCandidate : fallback,
    ]
  } else {
    components = [freqValue, freqValue]
  }

  return components.map((component, index) => {
    const axis = index === 0 ? 'Y' : 'X'
    let current = component
    const seen = new Set()
    let iterations = 0
    while (typeof current === 'function') {
      if (seen.has(current)) {
        throw new Error(
          `Dynamic frequency for axis ${axis} resolved recursively; expected a numeric value.`,
        )
      }
      if (iterations >= MAX_RESOLVE_DEPTH) {
        throw new Error(
          `Dynamic frequency for axis ${axis} exceeded maximum resolution depth (${MAX_RESOLVE_DEPTH}).`,
        )
      }
      iterations += 1
      seen.add(current)
      const attempts = []
      if (current.length === 0) {
        attempts.push(() => current())
      }
      attempts.push(() => current(context))
      let resolved = false
      let lastError = null
      for (const attempt of attempts) {
        try {
          const result = attempt()
          current = result
          resolved = true
          break
        } catch (err) {
          lastError = err
        }
      }
      if (!resolved) {
        const reason = lastError ? `: ${lastError.message}` : ''
        throw new Error(
          `Unable to resolve dynamic frequency for axis ${axis}${reason}.`,
        )
      }
    }

    if (Array.isArray(current)) {
      if (!current.length) {
        throw new Error(
          `Dynamic frequency for axis ${axis} resolved to an empty array.`,
        )
      }
      current = current[Math.min(index, current.length - 1)]
    } else if (current && typeof current === 'object') {
      const keys = index === 0
        ? ['y', 'yr', 'freqY', 'freq_y', 'height', 'h', 0]
        : ['x', 'xr', 'freqX', 'freq_x', 'width', 'w', 1]
      let candidate = undefined
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(current, key)) {
          candidate = current[key]
          break
        }
      }
      if (typeof candidate !== 'undefined') {
        current = candidate
      }
    }

    let numeric = NaN
    if (typeof current !== 'symbol') {
      try {
        numeric = Number(current)
      } catch {
        numeric = NaN
      }
    }
    if (!Number.isFinite(numeric) || numeric <= 0) {
      throw new Error(
        `Frequency axis ${axis} resolved to invalid value ${formatInvalidValue(current)}. Expected a positive finite number.`,
      )
    }
    return numeric
  })
}

async function _applyOctaveEffectOrPreset(effect, tensor, shape, time, speed, octave, settings = {}, visited = new Set()) {
  if (typeof effect === 'function') {
    if (
      effect.__params &&
      Object.prototype.hasOwnProperty.call(effect.__params, 'displacement')
    ) {
      const snakeName = toSnakeCase(effect.__effectName)
      const effectEntry = Object.hasOwn(EFFECTS, effect.__effectName)
        ? EFFECTS[effect.__effectName]
        : Object.hasOwn(EFFECTS, snakeName)
          ? EFFECTS[snakeName]
          : null
      if (effectEntry && typeof effectEntry.func === 'function') {
        if (!Array.isArray(effect.__paramNames)) {
          throw new TypeError(
            `Octave effect ${formatInvalidValue(effect.__effectName)} has invalid __paramNames metadata; expected an array`,
          )
        }
        const settingsProxy = createSettingsProxy(settings)
        const params = Object.create(null)
        for (const k of effect.__paramNames) {
          defineOwnProp(params, k, resolveEffectParam(effect.__params[k], settingsProxy))
        }
        if (
          typeof params.displacement !== 'number' ||
          !Number.isFinite(params.displacement)
        ) {
          throw new RangeError(
            `Octave effect ${formatInvalidValue(effect.__effectName)} displacement must be a finite number, got ${formatInvalidValue(params.displacement)}`,
          )
        }
        const scaledDisplacement = params.displacement / 2 ** octave
        if (!Number.isFinite(scaledDisplacement)) {
          throw new RangeError(
            `Octave effect ${formatInvalidValue(effect.__effectName)} scaled displacement is not finite`,
          )
        }
        defineOwnProp(params, 'displacement', scaledDisplacement)
        const args = effect.__paramNames.map((k) => params[k])
        return await effectEntry.func(
          tensor,
          shape,
          time,
          speed,
          ...args,
        )
      }
    }
    return await effect(tensor, shape, time, speed, settings)
  } else if (effect && typeof effect === 'object' && Array.isArray(effect.octave_effects)) {
    if (visited.has(effect)) {
      throw new Error('Cycle detected in octave_effects preset graph')
    }
    visited.add(effect)
    try {
      for (const e of effect.octave_effects) {
        tensor = await _applyOctaveEffectOrPreset(e, tensor, shape, time, speed, octave, settings, visited)
      }
    } finally {
      visited.delete(effect)
    }
    return tensor
  }
  return tensor
}

export async function basic(freq, shape, opts = {}) {
  assertValidGeneratorShape(shape, 'basic')
  opts = opts && typeof opts === 'object' ? opts : {}
  const {
    ridges = false,
    sin = 0,
    splineOrder = InterpolationType.bicubic,
    distrib = ValueDistribution.simplex,
    corners = false,
    mask = null,
    maskInverse = false,
    maskStatic = false,
    latticeDrift = 0,
    color_space = ColorSpace.hsv,
    hueRange = 0.125,
    hueRotation = opts.hue_rotation ?? null,
    saturation = 1.0,
    hueDistrib = null,
    brightnessDistrib = null,
    brightnessFreq = null,
    saturationDistrib = null,
    speed = 1,
    time = 0,
    octaveEffects = null,
    octave = 1,
    ctx = null,
    seed = undefined,
  } = opts

  assertFiniteOption(time, 'basic time')
  assertFiniteOption(speed, 'basic speed')
  assertFiniteOrBoolOption(latticeDrift, 'basic latticeDrift')
  assertFiniteOption(hueRange, 'basic hueRange')
  assertFiniteOption(saturation, 'basic saturation')
  assertFiniteOrBoolOption(sin, 'basic sin')
  assertFiniteOption(octave, 'basic octave')
  if (hueRotation !== null && hueRotation !== undefined) {
    assertFiniteOption(hueRotation, 'basic hueRotation')
  }
  if (octaveEffects !== null && octaveEffects !== undefined && !Array.isArray(octaveEffects)) {
    throw new TypeError('basic octaveEffects must be an array')
  }

  const f = Array.isArray(freq) ? freq : freqForShape(freq, shape)
  const common = {
    ctx,
    corners,
    mask,
    maskInverse,
    maskStatic,
    splineOrder,
    time,
    speed,
  }

  // Python's ``InterpolationType`` is an enum whose members remain truthy even
  // when the underlying value is ``0`` (``InterpolationType.constant``).
  // The reference implementation therefore applies ridges whenever the flag is
  // enabled, regardless of the numeric spline order. Mirror that behaviour so
  // ``ridges=True`` paired with ``spline_order=InterpolationType.constant``
  // produces matching output instead of silently skipping the ridge transform.
  const applyRidges = ridges && (splineOrder || splineOrder === InterpolationType.constant)

  // Python treats a seed value of ``0`` as falsy and therefore skips reseeding
  // the RNG modules. Mirror that behaviour here so that ``seed=0`` preserves
  // the existing generator state instead of forcing a fresh sequence.
  const numericSeed = assertValidSeedOption(seed, 'basic')
  if (numericSeed) {
    setRngSeed(numericSeed)
    setValueSeed(numericSeed)
  }

  // Python seeds the global RNG and value modules externally before invoking
  // ``generators.basic``.  Passing an explicit seed down to ``values`` would
  // bypass the internal seed counters (notably ``simplex.getSeed``) and yield a
  // different sequence of lattice permutations.  To mirror Python's behaviour we
  // rely solely on the global seed state configured above and avoid forwarding a
  // per-call seed here.
  let tensor = await values(f, shape, { distrib, ...common })

  if (latticeDrift) {
    // Validate frequency values to prevent NaN in lattice drift calculation
    if (!Number.isFinite(f[0]) || f[0] <= 0 || !Number.isFinite(f[1]) || f[1] <= 0) {
      throw new Error(`Invalid frequency values for lattice drift: f=[${formatInvalidValue(f[0])}, ${formatInvalidValue(f[1])}]. Both values must be positive finite numbers.`)
    }

    const warpShape = [shape[0], shape[1], 1]
    const warpOpts = {
      ctx,
      splineOrder,
      time,
      speed,
      distrib: ValueDistribution.simplex,
    }
    const refX = await values(f, warpShape, warpOpts)
    const refY = await values(f, warpShape, warpOpts)
    tensor = await refract(
      tensor,
      refX,
      refY,
      latticeDrift / Math.min(f[0], f[1]),
      splineOrder,
      false,
    )
  }

  if (octaveEffects) {
    for (const e of octaveEffects) {
      tensor = await _applyOctaveEffectOrPreset(e, tensor, shape, time, speed, octave, opts)
    }
  }

  let alpha = null
  if (shape[2] === 4) {
    const data = await tensor.read()
    const rgb = new Float32Array(shape[0] * shape[1] * 3)
    alpha = new Float32Array(shape[0] * shape[1])
    for (let i = 0; i < shape[0] * shape[1]; i++) {
      const b4 = i * 4
      const b3 = i * 3
      rgb[b3] = data[b4]
      rgb[b3 + 1] = data[b4 + 1]
      rgb[b3 + 2] = data[b4 + 2]
      alpha[i] = data[b4 + 3]
    }
    tensor = Tensor.fromArray(ctx, rgb, [shape[0], shape[1], 3])
  } else if (shape[2] === 2) {
    const data = await tensor.read()
    const rgb = new Float32Array(shape[0] * shape[1])
    alpha = new Float32Array(shape[0] * shape[1])
    for (let i = 0; i < shape[0] * shape[1]; i++) {
      const b2 = i * 2
      rgb[i] = data[b2]
      alpha[i] = data[b2 + 1]
    }
    tensor = Tensor.fromArray(ctx, rgb, [shape[0], shape[1], 1])
  }

  let cSpace = color_space
  const originalColorSpace = color_space
  if (cSpace === ColorSpace.oklab) {
    const [h, w, c] = tensor.shape
    if (c !== 3) {
      throw new Error('oklab color space requires 3 channels')
    }
    const data = await tensor.read()
    const converted = new Float32Array(data.length)
    const scale = Math.fround(-0.509)
    const offsetA = Math.fround(0.276)
    const offsetB = Math.fround(0.198)
    for (let i = 0; i < h * w; i++) {
      const base = i * 3
      const aVal = data[base + 1]
      const bVal = data[base + 2]
      converted[base] = data[base]
      // Float32 multiply, then float32 add, as in the reference.
      converted[base + 1] = Math.fround(Math.fround(aVal * scale) + offsetA)
      converted[base + 2] = Math.fround(Math.fround(bVal * scale) + offsetB)
    }
    tensor = Tensor.fromArray(ctx, converted, [h, w, 3])
    tensor = await oklabToRgb(tensor)
    tensor = await clamp01(tensor)
    cSpace = ColorSpace.rgb
  }
  if (cSpace === ColorSpace.rgb) {
    tensor = await rgbToHsv(tensor)
    cSpace = ColorSpace.hsv
  }

  if (cSpace === ColorSpace.hsv) {
    const [h, w, c] = tensor.shape
    if (c !== 3) {
      throw new RangeError(`hsv color space requires 3 color channels, got ${formatInvalidValue(c)}`)
    }
    const data = await tensor.read()
    const out = new Float32Array(h * w * 3)
    const f32 = Math.fround
    let vMin = Infinity
    let vMax = -Infinity
    const hueNoise = hueDistrib
      ? await (await values(f, [h, w, 1], { ...common, distrib: hueDistrib })).read()
      : null
    const satNoise = saturationDistrib
      ? await (await values(f, [h, w, 1], { ...common, distrib: saturationDistrib })).read()
      : null
    let brightFreqArr = brightnessFreq
    if (typeof brightFreqArr === 'number') {
      brightFreqArr = freqForShape(brightFreqArr, shape)
    }
    const brightNoise =
      brightnessDistrib || brightFreqArr
        ? await (
            await values(brightFreqArr || f, [h, w, 1], {
              ...common,
              distrib: brightnessDistrib || ValueDistribution.simplex,
            })
          ).read()
        : null
    // In the Python implementation, when ``hue_rotation`` is ``None`` the
    // value is generated by :func:`simplex.random` without an explicit seed.
    // This consumes a value from the global RNG that was previously seeded via
    // ``rng.set_seed``.  The previous JavaScript port passed the user supplied
    // ``seed`` directly to ``simplexRandom`` which bypassed the global RNG and
    // produced different results.  To maintain parity we let
    // ``simplexRandom`` derive its own seed so that it mirrors the Python
    // behaviour.
    const hueRangeF = f32(
      originalColorSpace === ColorSpace.hsv ? hueRange : 1.0,
    )
    let hueRotF = 0
    if (!hueNoise) {
      let hueRot = hueRotation
      if (originalColorSpace !== ColorSpace.hsv) {
        hueRot = 0
      } else if (hueRot === null || hueRot === undefined) {
        hueRot = simplexRandom(time, undefined, speed)
      }
      hueRotF = f32(hueRot ?? 0)
    }
    const saturationF = f32(saturation)
    for (let i = 0; i < h * w; i++) {
      const base = i * 3
      const hueSource = f32(data[base])
      const satSource = f32(data[base + 1])
      const valSource = f32(data[base + 2])
      let hVal
      if (hueNoise) {
        hVal = f32(hueNoise[i])
      } else {
        const scaled = f32(hueSource * hueRangeF)
        hVal = f32(f32(scaled + hueRotF) % 1.0)
        if (hVal < 0) {
          hVal = f32(hVal + 1)
        }
      }
      let sVal = satNoise ? f32(satNoise[i]) : satSource
      sVal = f32(sVal * saturationF)
      let vVal = brightNoise ? f32(brightNoise[i]) : valSource
      if (applyRidges) {
        const doubled = f32(vVal * 2)
        const diff = f32(Math.abs(doubled - 1))
        vVal = f32(1 - diff)
      }
      if (sin) {
        vVal = f32(Math.sin(f32(sin * vVal)))
        if (vVal < vMin) vMin = vVal
        if (vVal > vMax) vMax = vVal
      }
      out[base] = f32(hVal)
      out[base + 1] = f32(sVal)
      out[base + 2] = f32(vVal)
    }
    if (sin) {
      const vMinF = f32(vMin)
      const vMaxF = f32(vMax)
      if (vMaxF > vMinF) {
        const range = f32(vMaxF - vMinF) || 1
        for (let i = 0; i < h * w; i++) {
          const idx = i * 3 + 2
          const adjusted = f32(out[idx] - vMinF)
          out[idx] = f32(adjusted / range)
        }
      }
    }
    tensor = Tensor.fromArray(ctx, out, [h, w, 3])
    tensor = hsvToRgb(tensor)
  } else if (cSpace === ColorSpace.grayscale) {
    if (applyRidges) {
      tensor = ridge(tensor)
    }
    if (sin) {
      const data = await tensor.read()
      const out = new Float32Array(data.length)
      for (let i = 0; i < data.length; i++) {
        out[i] = Math.sin(sin * data[i])
      }
      tensor = Tensor.fromArray(ctx, out, tensor.shape)
    }
  }

  if (alpha) {
    const [h, w] = shape
    const c = tensor.shape[2]
    const data = await tensor.read()
    const outC = c + 1
    const out = new Float32Array(h * w * outC)
    for (let i = 0; i < h * w; i++) {
      const baseOut = i * outC
      const baseIn = i * c
      for (let k = 0; k < c; k++) {
        out[baseOut + k] = data[baseIn + k]
      }
      out[baseOut + c] = alpha[i]
    }
    tensor = Tensor.fromArray(ctx, out, [h, w, outC])
  }

  return tensor
}

export async function multires(freq, shape, opts = {}) {
  assertValidGeneratorShape(shape, 'multires')
  opts = opts && typeof opts === 'object' ? opts : {}
  const {
    octaves = 1,
    ridges = false,
    sin = 0,
    splineOrder = InterpolationType.bicubic,
    distrib = ValueDistribution.simplex,
    corners = false,
    mask = null,
    maskInverse = false,
    maskStatic = false,
    latticeDrift = 0,
    color_space = ColorSpace.hsv,
    hueRange = 0.125,
    hueRotation = opts.hue_rotation ?? null,
    saturation = 1.0,
    hueDistrib = null,
    saturationDistrib = null,
    brightnessDistrib = null,
    brightnessFreq = null,
    octaveBlending = OctaveBlending.falloff,
    time = 0,
    speed = 1,
    ctx = null,
    seed = undefined,
  } = opts

  if (typeof octaves !== 'number' || !Number.isSafeInteger(octaves) || octaves < 1) {
    throw new RangeError('multires octaves must be a positive safe integer')
  }
  assertFiniteOption(time, 'multires time')
  assertFiniteOption(speed, 'multires speed')
  assertFiniteOrBoolOption(latticeDrift, 'multires latticeDrift')
  assertFiniteOption(hueRange, 'multires hueRange')
  assertFiniteOption(saturation, 'multires saturation')
  assertFiniteOrBoolOption(sin, 'multires sin')
  if (hueRotation !== null && hueRotation !== undefined) {
    assertFiniteOption(hueRotation, 'multires hueRotation')
  }

  const octaveEffects = opts.octaveEffects ?? opts.octave_effects ?? []
  const postEffects = opts.postEffects ?? opts.post_effects ?? []
  const finalEffects = opts.finalEffects ?? opts.final_effects ?? []
  const progressCallback = opts.progressCallback ?? null

  if (!Array.isArray(octaveEffects)) {
    throw new TypeError('multires octaveEffects must be an array')
  }
  if (!Array.isArray(postEffects)) {
    throw new TypeError('multires postEffects must be an array')
  }
  if (!Array.isArray(finalEffects)) {
    throw new TypeError('multires finalEffects must be an array')
  }
  if (progressCallback !== null && typeof progressCallback !== 'function') {
    throw new TypeError('multires progressCallback must be a function')
  }

  const withSupersample =
    opts.withSupersample ?? opts.with_supersample ?? false
  const withFxaa = opts.withFxaa ?? opts.with_fxaa ?? false
  const withUpscale = opts.withUpscale ?? opts.with_upscale ?? false
  const inputTensor = opts.tensor ?? null
  if (inputTensor !== null) {
    if (
      typeof inputTensor !== 'object' ||
      !Array.isArray(inputTensor.shape) ||
      typeof inputTensor.read !== 'function'
    ) {
      throw new TypeError('multires tensor must be a Tensor with a valid shape')
    }
    assertValidGeneratorShape(inputTensor.shape, 'multires tensor')
    const inputData = await inputTensor.read()
    const [ih, iw, ic] = inputTensor.shape
    const expectedLength = ih * iw * ic
    if (!inputData || typeof inputData.length !== 'number' || inputData.length < expectedLength) {
      throw new RangeError(
        `multires tensor data length ${inputData?.length} is smaller than required ${expectedLength}`,
      )
    }
  }

  // Preserve Python's behaviour where ``seed=0`` leaves the previous global
  // RNG state untouched instead of reseeding with zero.
  const numericSeed = assertValidSeedOption(seed, 'multires')
  if (numericSeed) {
    setRngSeed(numericSeed)
    setValueSeed(numericSeed)
  }

  if (withUpscale) {
    throw new Error('withUpscale is not supported in the JavaScript implementation.')
  }

  const originalShape = shape.slice()
  const freqShape = shape.slice()
  const rawFreq = Array.isArray(freq)
    ? freq.slice()
    : freqForShape(freq, freqShape)
  const resolvedFreq = Array.isArray(rawFreq)
    ? rawFreq.map((item) => resolveParam(item, opts))
    : resolveParam(rawFreq, opts)
  const freqArray = resolveFrequencyComponents(resolvedFreq, opts)

  let workingShape = shape.slice()
  if (withSupersample) {
    workingShape[0] *= 2
    workingShape[1] *= 2
  }
  const generationShape = workingShape.slice()
  let combineShape = workingShape
  const needsAlphaChannel =
    octaveBlending === OctaveBlending.alpha &&
    (combineShape[2] === 1 || combineShape[2] === 3)
  if (needsAlphaChannel) {
    combineShape = combineShape.slice()
    combineShape[2] += 1
  }
  assertValidGeneratorShape(combineShape, 'multires')

  let tensor = inputTensor
  let currentShape = tensor ? tensor.shape.slice() : combineShape.slice()

  // Calculate total steps for progress tracking
  const totalSteps = octaves + octaveEffects.length + postEffects.length + finalEffects.length + 3
  let currentStepNum = 0

  const updateProgress = (stepIncrement = 1) => {
    currentStepNum += stepIncrement
    if (progressCallback) {
      const baseProgress = 30 // Start at 30% (after preset eval)
      const renderProgress = 60 // Rendering gets 60% of the progress bar
      const progress = baseProgress + (currentStepNum / totalSteps) * renderProgress
      progressCallback(Math.min(90, progress))
    }
  }

  // Create yield controller to prevent UI blocking
  const yieldCtrl = new YieldController({
    yieldIntervalMs: 16,  // Yield at least every 16ms (~60fps)
    enabled: typeof window !== 'undefined', // Only in browser context
    progressCallback: progressCallback ? (p) => {
      // Fine-grained progress within current step
      const baseProgress = 30
      const renderProgress = 60
      const stepProgress = (currentStepNum / totalSteps) * renderProgress
      const microProgress = (p / 100) * (renderProgress / totalSteps)
      progressCallback(Math.min(90, baseProgress + stepProgress + microProgress))
    } : null,
    totalSteps: 100
  })

  if (!tensor) {
    const zero = new Float32Array(
      combineShape[0] * combineShape[1] * combineShape[2],
    )
    tensor = Tensor.fromArray(ctx, zero, combineShape)

    for (let octave = 1; octave <= octaves; octave++) {
      // Yield before processing each octave to keep UI responsive
      await yieldCtrl.checkYield()
      updateProgress()

      const multiplier = 2 ** octave
      const baseFreq = [
        Math.floor(freqArray[0] * 0.5 * multiplier),
        Math.floor(freqArray[1] * 0.5 * multiplier),
      ]
      if (
        baseFreq[0] > generationShape[0] &&
        baseFreq[1] > generationShape[1]
      ) {
        break
      }

      const layer = await basic(baseFreq, combineShape, {
        ridges,
        sin,
        splineOrder,
        distrib,
        corners,
        mask,
        maskInverse,
        maskStatic,
        latticeDrift,
        color_space,
        hueRange,
        hueRotation,
        saturation,
        hueDistrib,
        saturationDistrib,
        brightnessDistrib,
        brightnessFreq,
        octaveEffects,
        octave,
        time,
        speed,
        ctx,
      })

      let combineMode = OctaveCombineMode.falloff
      let weight = 1 / multiplier
      if (octaveBlending === OctaveBlending.reduce_max) {
        combineMode = OctaveCombineMode.reduceMax
        weight = 0
      } else if (octaveBlending === OctaveBlending.alpha && combineShape[2] >= 1) {
        combineMode = OctaveCombineMode.alpha
        weight = 0
      }
      tensor = await combineOctaves(tensor, layer, combineMode, weight)
      currentShape = tensor.shape.slice()
    }

    if (
      needsAlphaChannel &&
      (originalShape[2] === 1 || originalShape[2] === 3) &&
      tensor.shape[2] > originalShape[2]
    ) {
      const [h, w, c] = tensor.shape
      const outChannels = originalShape[2]
      const data = await tensor.read()
      const out = new Float32Array(h * w * outChannels)
      for (let i = 0; i < h * w; i++) {
        const src = i * c
        const dst = i * outChannels
        const alpha = data[src + c - 1]
        if (outChannels === 1) {
          out[dst] = data[src] * alpha
        } else {
          out[dst] = data[src] * alpha
          out[dst + 1] = data[src + 1] * alpha
          out[dst + 2] = data[src + 2] * alpha
        }
      }
      tensor = Tensor.fromArray(ctx, out, [h, w, outChannels])
      currentShape = tensor.shape.slice()
    }
  } else if (octaveEffects && octaveEffects.length) {
    for (const effect of octaveEffects) {
      await yieldCtrl.checkYield()
      updateProgress()
      tensor = await _applyOctaveEffectOrPreset(
        effect,
        tensor,
        currentShape,
        time,
        speed,
        1,
        opts,  // Pass opts as settings
      )
      currentShape = tensor.shape.slice()
    }
  } else if (tensor) {
    currentShape = tensor.shape.slice()
  }

  tensor = await normalize(tensor)
  currentShape = tensor.shape.slice()
  updateProgress()

  let final = []
  for (const e of postEffects) {
    await yieldCtrl.checkYield()
    updateProgress()
    const res = await _applyPostEffectOrPreset(
      e,
      tensor,
      currentShape,
      time,
      speed,
      opts,  // Pass the opts as settings
    )
    tensor = res.tensor
    currentShape = tensor.shape.slice()
    if (res.final && res.final.length) {
      final = final.concat(res.final)
    }
  }

  if (finalEffects && finalEffects.length) {
    final = final.concat(finalEffects)
  }

  for (const e of final) {
    await yieldCtrl.checkYield()
    updateProgress()
    tensor = await _applyFinalEffectOrPreset(
      e,
      tensor,
      currentShape,
      time,
      speed,
      opts,  // Pass the opts as settings
    )
    currentShape = tensor.shape.slice()
  }

  tensor = await normalize(tensor)
  currentShape = tensor.shape.slice()
  updateProgress()

  if (withFxaa) {
    tensor = await fxaa(tensor)
    currentShape = tensor.shape.slice()
  }

  if (withSupersample) {
    tensor = await proportionalDownsample(tensor, currentShape, originalShape)
    currentShape = tensor.shape.slice()
  }

  return tensor
}

async function _applyPostEffectOrPreset(effectOrPreset, tensor, shape, time, speed, settings = {}, visited = new Set()) {
  if (typeof effectOrPreset === 'function') {
    return { tensor: await effectOrPreset(tensor, shape, time, speed, settings), final: [] }
  }
  if (!effectOrPreset || typeof effectOrPreset !== 'object') {
    return { tensor, final: [] }
  }
  if (visited.has(effectOrPreset)) {
    throw new Error('Cycle detected in post_effects preset graph')
  }
  visited.add(effectOrPreset)
  try {
    let final = Array.isArray(effectOrPreset.final_effects) ? [...effectOrPreset.final_effects] : []
    const postList = Array.isArray(effectOrPreset.post_effects) ? effectOrPreset.post_effects : []
    for (const e of postList) {
      const res = await _applyPostEffectOrPreset(e, tensor, shape, time, speed, settings, visited)
      tensor = res.tensor
      shape = tensor.shape
      final = final.concat(res.final)
    }
    return { tensor, final }
  } finally {
    visited.delete(effectOrPreset)
  }
}

async function _applyFinalEffectOrPreset(effectOrPreset, tensor, shape, time, speed, settings = {}, visited = new Set()) {
  if (typeof effectOrPreset === 'function') {
    return effectOrPreset(tensor, shape, time, speed, settings)
  }
  if (!effectOrPreset || typeof effectOrPreset !== 'object') {
    return tensor
  }
  if (visited.has(effectOrPreset)) {
    throw new Error('Cycle detected in final_effects preset graph')
  }
  visited.add(effectOrPreset)
  try {
    const postList = Array.isArray(effectOrPreset.post_effects) ? effectOrPreset.post_effects : []
    const finalList = Array.isArray(effectOrPreset.final_effects) ? effectOrPreset.final_effects : []
    for (const e of postList.concat(finalList)) {
      tensor = await _applyFinalEffectOrPreset(e, tensor, shape, time, speed, settings, visited)
      shape = tensor.shape
    }
    return tensor
  } finally {
    visited.delete(effectOrPreset)
  }
}
