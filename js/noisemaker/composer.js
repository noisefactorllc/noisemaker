import { Context } from './context.js'
import { multires } from './generators.js'
import { ColorSpace } from './constants.js'
import { shapeFromParams } from './util.js'
// Ensure all built-in effects register themselves with the registry.
// The import is intentionally side-effectful.
import './effects.js'
import { EFFECTS } from './effectsRegistry.js'
import { SettingsDict } from './settings.js'
import { resetCallCount, getCallCount } from './rng.js'
import { setSeed as setValueSeed } from './value.js'

const SETTINGS_KEY = 'settings'
const ALLOWED_KEYS = ['layers', SETTINGS_KEY, 'generator', 'octaves', 'post', 'final', 'unique']
const UNUSED_OKAY = [
  'angle',
  'paletteAlpha',
  'paletteName',
  'paletteOn',
  'speed',
  'voronoiSdfSides',
  'voronoiInverse',
]

const typedArrayTag = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)?.get

function isNumericTypedArray(value) {
  if (!ArrayBuffer.isView(value)) return false
  const tag = typedArrayTag ? typedArrayTag.call(value) : undefined
  if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return false
  return !value.buffer?.detached
}

function formatComposerValue(value) {
  if (typeof value === 'symbol') return value.toString()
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

const MAX_RESOLVE_DEPTH = 64
const MAX_CONTAINER_DEPTH = 512
const MAX_ANCESTOR_DEPTH = 256

function resolveValue(
  v,
  settings,
  seen = new WeakMap(),
  fnSeen = new Set(),
  fnDepth = 0,
  containerDepth = 0,
) {
  if (typeof v === 'function') {
    if (fnSeen.has(v)) return v
    if (fnDepth >= MAX_RESOLVE_DEPTH) {
      throw new Error(
        `Dynamic preset value exceeded maximum resolution depth (${MAX_RESOLVE_DEPTH})`,
      )
    }
    const arity = v.length
    if (arity !== 0 && arity !== 1) return v
    fnSeen.add(v)
    // Mirror Python's arity-sensitive resolution: functions expecting zero
    // args are invoked with no params, those expecting one arg receive the
    // settings object, and others are left untouched.
    try {
      let result
      try {
        result = arity === 0 ? v() : v(settings)
      } catch {
        return v
      }
      return resolveValue(result, settings, seen, fnSeen, fnDepth + 1, containerDepth)
    } finally {
      fnSeen.delete(v)
    }
  }
  if (Array.isArray(v)) {
    if (seen.has(v)) return seen.get(v)
    if (containerDepth >= MAX_CONTAINER_DEPTH) {
      throw new RangeError(
        `Preset value container nesting exceeded maximum depth (${MAX_CONTAINER_DEPTH})`,
      )
    }
    const out = []
    seen.set(v, out)
    const len = v.length
    for (let i = 0; i < len; i++) {
      const item = Object.hasOwn(v, i) ? v[i] : undefined
      out.push(resolveValue(item, settings, seen, fnSeen, 0, containerDepth + 1))
    }
    return out
  }
  if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) {
    if (seen.has(v)) return seen.get(v)
    if (containerDepth >= MAX_CONTAINER_DEPTH) {
      throw new RangeError(
        `Preset value container nesting exceeded maximum depth (${MAX_CONTAINER_DEPTH})`,
      )
    }
    const out = {}
    seen.set(v, out)
    for (const [k, val] of Object.entries(v)) {
      defineOwnProp(out, k, resolveValue(val, settings, seen, fnSeen, 0, containerDepth + 1))
    }
    return out
  }
  return v
}

function toCamel(str) {
  return str.replace(/_([a-z])/g, (_, c) => c.toUpperCase())
}

function toSnake(str) {
  return str
    .replace(/([A-Z])/g, '_$1')
    .replace(/-/g, '_')
    .toLowerCase()
}

function toCamelKeys(obj = {}) {
  const out = {}
  if (!obj || typeof obj !== 'object') {
    return out
  }
  for (const [k, v] of Object.entries(obj)) {
    Object.defineProperty(out, toCamel(k), {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

function debugLog(enabled, ...args) {
  if (enabled) {
    console.log('[noisemaker]', ...args)
  }
}

function valueToArray(value) {
  if (Array.isArray(value)) {
    return value
  }
  if (isNumericTypedArray(value)) {
    return Array.from(value)
  }
  if (ArrayBuffer.isView(value) || value === undefined) {
    return []
  }
  return [value]
}

function cloneStageParams(params = {}) {
  const out = {}
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return out
  }
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      const len = value.length
      const copy = new Array(len)
      for (let i = 0; i < len; i++) {
        copy[i] = Object.hasOwn(value, i) ? value[i] : undefined
      }
      defineOwnProp(out, key, copy)
    } else if (ArrayBuffer.isView(value)) {
      if (isNumericTypedArray(value)) {
        defineOwnProp(out, key, Array.from(value))
      } else if (!value.buffer?.detached) {
        defineOwnProp(out, key, value)
      }
    } else {
      defineOwnProp(out, key, value)
    }
  }
  return out
}

function gatherStageSnapshots(preset) {
  const stages = []
  if (!preset || typeof preset !== 'object' || Array.isArray(preset)) return stages

  const rawGenerator = Object.hasOwn(preset, 'generator') ? preset.generator : undefined
  const generatorParams = cloneStageParams(rawGenerator || {})
  const generatorName = Object.hasOwn(generatorParams, 'generator') && generatorParams.generator
    ? generatorParams.generator
    : 'multires'
  stages.push({
    signature: `generator:${formatComposerValue(generatorName)}`,
    params: generatorParams,
  })

  const buckets = [
    ['octave_effects', 'octave'],
    ['post_effects', 'post'],
    ['final_effects', 'final'],
  ]

  for (const [key, category] of buckets) {
    const rawEffects = Object.hasOwn(preset, key) ? preset[key] : undefined
    const effects = Array.isArray(rawEffects) ? rawEffects : []
    const effectCount = effects.length
    for (let i = 0; i < effectCount; i++) {
      if (!Object.hasOwn(effects, i)) continue
      const effect = effects[i]
      let name = 'anonymous'
      let params = {}
      if (typeof effect === 'function') {
        const effectName = Object.hasOwn(effect, '__effectName') ? effect.__effectName : undefined
        if (effectName) {
          name = effectName
          const rawParams = Object.hasOwn(effect, '__params') ? effect.__params : undefined
          params = cloneStageParams(rawParams || {})
        }
      } else if (effect && typeof effect === 'object') {
        const effectName = Object.hasOwn(effect, 'name') ? effect.name : undefined
        name = effectName || 'nested'
        const rawParams = Object.hasOwn(effect, 'params') ? effect.params : undefined
        params = cloneStageParams(rawParams || {})
      }
      stages.push({
        signature: `${category}:${formatComposerValue(name)}`,
        params,
      })
    }
  }

  return stages
}

function normalizeUniformComponents(primary, secondary, fallback, components, bool) {
  const primaryArr = valueToArray(primary)
  const secondaryArr = valueToArray(secondary)
  const fallbackArr = valueToArray(fallback)
  const elemAt = (arr, index) => (Object.hasOwn(arr, index) ? arr[index] : undefined)
  const count = Number.isInteger(components) && components > 0 ? components : 0
  const result = new Array(count)
  for (let i = 0; i < result.length; i += 1) {
    let value = elemAt(primaryArr, i)
    if (value === undefined) value = elemAt(secondaryArr, i)
    if (value === undefined && secondaryArr.length) {
      value = elemAt(secondaryArr, Math.min(i, secondaryArr.length - 1))
    }
    if (value === undefined) value = elemAt(fallbackArr, i)
    if (value === undefined && fallbackArr.length) {
      value = elemAt(fallbackArr, Math.min(i, fallbackArr.length - 1))
    }
    if (bool) {
      result[i] = value ? 1 : 0
    } else {
      let num = NaN
      if (typeof value !== 'symbol') {
        try {
          num = Number(value)
        } catch {
          num = NaN
        }
      }
      result[i] = Number.isFinite(num) ? num : 0
    }
  }
  return result
}

function liveViewByteLength(view) {
  if (!view || typeof view !== 'object' || view.buffer?.detached) {
    return 0
  }
  try {
    const len = view.byteLength
    return Number.isSafeInteger(len) && len >= 0 ? len : 0
  } catch {
    return 0
  }
}

function writeUniformLayout(view, layout, params, defaults) {
  if (liveViewByteLength(view) < 4) {
    return
  }
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) {
    return
  }
  const fields = Object.hasOwn(layout, 'fields') ? layout.fields : undefined
  if (!Array.isArray(fields)) {
    return
  }
  const fieldCount = fields.length
  for (let f = 0; f < fieldCount; f += 1) {
    if (!Object.hasOwn(fields, f)) {
      continue
    }
    const field = fields[f]
    if (!field || typeof field !== 'object' || Array.isArray(field)) {
      continue
    }
    const fieldName = Object.hasOwn(field, 'name') ? field.name : undefined
    if (typeof fieldName !== 'string') {
      continue
    }
    const fieldSize = Object.hasOwn(field, 'size') ? field.size : undefined
    if (typeof fieldSize !== 'number' || !Number.isFinite(fieldSize) || fieldSize < 0) {
      continue
    }
    const baseOffset = Object.hasOwn(field, 'offset') ? field.offset : undefined
    const preWriteByteLength = liveViewByteLength(view)
    if (!Number.isSafeInteger(baseOffset) || baseOffset < 0 || baseOffset + 4 > preWriteByteLength) {
      continue
    }
    const paramVal = params && typeof params === 'object' && !Array.isArray(params) && Object.hasOwn(params, fieldName)
      ? params[fieldName]
      : undefined
    const defaultVal = defaults && typeof defaults === 'object' && !Array.isArray(defaults) && Object.hasOwn(defaults, fieldName)
      ? defaults[fieldName]
      : undefined
    const fieldDefaultValue = Object.hasOwn(field, 'defaultValue') ? field.defaultValue : undefined
    const fieldComponents = Object.hasOwn(field, 'components') ? field.components : undefined
    const fieldBool = Boolean(Object.hasOwn(field, 'bool') ? field.bool : false)
    const fieldScalarType = !fieldBool && Object.hasOwn(field, 'scalarType') ? field.scalarType : undefined
    const values = normalizeUniformComponents(
      paramVal,
      defaultVal,
      fieldDefaultValue,
      fieldComponents,
      fieldBool,
    )
    const postCallbackByteLength = liveViewByteLength(view)
    if (baseOffset + 4 > postCallbackByteLength) {
      continue
    }
    const maxViewSlots = Math.floor(postCallbackByteLength / 4)
    const slots = Math.min(Math.max(1, Math.floor(fieldSize / 4)), maxViewSlots)
    for (let i = 0; i < slots; i += 1) {
      const offset = baseOffset + i * 4
      if (offset + 4 > liveViewByteLength(view)) {
        break
      }
      let value = values[i] !== undefined ? values[i] : 0
      if (fieldBool) {
        value = value ? 1 : 0
        view.setUint32(offset, value >>> 0, true)
      } else if (fieldScalarType === 'u32') {
        const uintVal = Number.isFinite(value) ? Math.trunc(value) : 0
        view.setUint32(offset, uintVal >>> 0, true)
      } else if (fieldScalarType === 'i32') {
        const intVal = Number.isFinite(value) ? Math.trunc(value) : 0
        view.setInt32(offset, intVal, true)
      } else {
        const floatVal = Number.isFinite(value) ? value : 0
        view.setFloat32(offset, floatVal, true)
      }
    }
  }
}

function writeProgramUniforms(program, stageSnapshots, frameIndex = 0) {
  if (
    !program ||
    typeof program.stageCount !== 'number' ||
    !Number.isSafeInteger(program.stageCount) ||
    program.stageCount <= 0 ||
    typeof program.getStageDescriptor !== 'function' ||
    typeof program.getUniformBufferView !== 'function'
  ) {
    return
  }
  const stageMap = new Map()
  if (Array.isArray(stageSnapshots)) {
    for (let i = 0; i < stageSnapshots.length; i += 1) {
      if (!Object.hasOwn(stageSnapshots, i)) continue
      const stage = stageSnapshots[i]
      if (stage && stage.signature) {
        stageMap.set(stage.signature, stage)
      }
    }
  } else if (stageSnapshots && typeof stageSnapshots !== 'string' && typeof stageSnapshots[Symbol.iterator] === 'function') {
    for (const stage of stageSnapshots) {
      if (stage && stage.signature) {
        stageMap.set(stage.signature, stage)
      }
    }
  }
  const bufferIndex = Number.isFinite(frameIndex) ? frameIndex : 0
  for (let i = 0; i < program.stageCount; i += 1) {
    const descriptor = program.getStageDescriptor(i)
    if (!descriptor || descriptor.gpuSupported === false) {
      continue
    }
    if (!descriptor.uniformLayout) {
      continue
    }
    const snapshot = stageMap.get(descriptor.signature) || null
    const uniformView = program.getUniformBufferView(i, bufferIndex)
    if (!uniformView || !uniformView.view) {
      continue
    }
    const rawParams = snapshot?.params || {}
    const resolvedParams =
      typeof descriptor.resolveUniformParams === 'function'
        ? descriptor.resolveUniformParams(rawParams, descriptor)
        : rawParams
    writeUniformLayout(
      uniformView.view,
      descriptor.uniformLayout,
      resolvedParams,
      descriptor.uniformDefaults || {},
    )
    descriptor._lastResolvedParams = resolvedParams
    if (
      descriptor.shaderId === 'MULTIRES_WGSL' &&
      resolvedParams &&
      typeof resolvedParams === 'object' &&
      Object.hasOwn(resolvedParams, 'options0') &&
      Array.isArray(resolvedParams.options0) &&
      Object.hasOwn(resolvedParams.options0, 2)
    ) {
      const channelCount = resolvedParams.options0[2]
      if (
        Number.isFinite(channelCount) &&
        descriptor.specialization &&
        descriptor.specialization.constants
      ) {
        descriptor.specialization.constants.channelCount = channelCount
      }
    }
  }
}

export class Preset {
  static _getProgramCache(ctx) {
    if (!ctx || typeof ctx !== 'object') {
      return null
    }
    if (!this._programCacheMap) {
      this._programCacheMap = new WeakMap()
    }
    let cache = this._programCacheMap.get(ctx)
    if (!cache) {
      cache = new Map()
      this._programCacheMap.set(ctx, cache)
    }
    return cache
  }

  constructor(presetName, presets, settings = {}, seed, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {}
    this.debug = Boolean(Object.hasOwn(safeOpts, 'debug') ? safeOpts.debug : false)
    debugLog(this.debug, 'Constructing preset', presetName)
    this.name = presetName
    if (!presets || typeof presets !== 'object' || Array.isArray(presets)) {
      throw new TypeError('Preset requires a presets object')
    }
    const prototype = typeof presetName === 'string' && Object.hasOwn(presets, presetName)
      ? presets[presetName]
      : undefined
    if (!prototype) {
      throw new Error(`Preset "${formatComposerValue(presetName)}" was not found among the available presets.`)
    }
    if (typeof prototype !== 'object' || Array.isArray(prototype)) {
      throw new Error(`Preset "${presetName}" should be an object, not "${Array.isArray(prototype) ? 'array' : typeof prototype}"`)
    }
    for (const key of Object.keys(prototype)) {
      if (!ALLOWED_KEYS.includes(key)) {
        throw new Error(
          `Preset "${presetName}": Key "${key}" is not permitted. Allowed keys are: ${ALLOWED_KEYS}`
        )
      }
    }
    // Random layer lists are resolved here, once per construction, in the
    // order of the reference Python implementation.
    const layerCache = new Map()
    this.layers = _resolvePresetLayers(presetName, presets, layerCache).slice()
    debugLog(this.debug, 'layers', this.layers)
    this.flattened_layers = []
    _flattenAncestors(presetName, presets, Object.create(null), this.flattened_layers, layerCache, [], this.debug)
    debugLog(this.debug, 'flattened layers', this.flattened_layers)

    this.settings = new SettingsDict(
      _flattenAncestorMetadata(this, null, SETTINGS_KEY, {}, presets, this.debug)
    )
    if (settings !== undefined && settings !== null && (typeof settings !== 'object' || Array.isArray(settings))) {
      throw new TypeError(`Preset "${presetName}" settings must be a plain object`)
    }
    Object.assign(this.settings, toCamelKeys(settings))
    debugLog(this.debug, 'settings', this.settings)

    const generatorMetadata = _flattenAncestorMetadata(
      this,
      this.settings,
      'generator',
      {},
      presets,
      this.debug,
    )
    this.generator = Object.keys(generatorMetadata).length ? generatorMetadata : null
    this.octave_effects = _flattenAncestorMetadata(this, this.settings, 'octaves', [], presets, this.debug)
    this.post_effects = _flattenAncestorMetadata(this, this.settings, 'post', [], presets, this.debug)
    this.final_effects = _flattenAncestorMetadata(this, this.settings, 'final', [], presets, this.debug)
    debugLog(this.debug, 'generator', this.generator)
    debugLog(this.debug, 'octaves', this.octave_effects)
    debugLog(this.debug, 'post', this.post_effects)
    debugLog(this.debug, 'final', this.final_effects)

    try {
      this.settings.raiseIfUnaccessed(UNUSED_OKAY)
    } catch (e) {
      throw new Error(`Preset "${presetName}": ${e.message}`)
    }
  }

  is_generator() {
    return this.generator
  }

  is_effect() {
    const post = Array.isArray(this.post_effects) ? this.post_effects : []
    if (post.length) {
      return post
    }
    const final = Array.isArray(this.final_effects) ? this.final_effects : []
    return final
  }

  async render(seed = 0, opts = {}) {
    if (seed !== undefined && seed !== null) {
      if (typeof seed !== 'number') {
        throw new TypeError('Preset.render seed must be a number')
      }
      if (!Number.isFinite(seed)) {
        throw new RangeError(`Preset.render seed must be a finite number, received ${formatComposerValue(seed)}`)
      }
    }
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Preset.render options must be an object')
    }
    opts = toCamelKeys(opts)
    const {
      ctx: ctxOpt,
      width = 256,
      height = 256,
      time = 0,
      speed = 1,
      withAlpha = false,
      withSupersample = false,
      withFxaa = false,
      tensor: initialTensor = null,
      debug: debugOpt = this.debug,
      collectDebug: collectDebugOpt = false,
      powerPreference = 'high-performance',
      frameIndex: frameIndexOpt = 0,
      frame: frameOpt,
      progressCallback = null,
    } = opts
    if (typeof time !== 'number' || !Number.isFinite(time)) {
      throw new RangeError(`Preset.render time must be a finite number, received ${formatComposerValue(time)}`)
    }
    if (typeof speed !== 'number' || !Number.isFinite(speed)) {
      throw new RangeError(`Preset.render speed must be a finite number, received ${formatComposerValue(speed)}`)
    }
    const debug = Boolean(debugOpt)
    const collectDebug = Boolean(collectDebugOpt)
    const gatherDebug = debug || collectDebug
    const ctx = ctxOpt || new Context(null, debug, powerPreference)

    if (ctx && typeof ctx.forceCPU === 'undefined') {
      ctx.forceCPU = true
    }
    if (ctx && typeof ctx.isCPU === 'undefined') {
      ctx.isCPU = true
    }

    const numericFrameIndex = typeof frameIndexOpt === 'symbol' ? NaN : Number(frameIndexOpt)
    const numericFrameAlt = typeof frameOpt === 'symbol' ? NaN : Number(frameOpt)
    if (Number.isFinite(numericFrameIndex) && numericFrameIndex >= 0) {
      Math.floor(numericFrameIndex)
    } else if (Number.isFinite(numericFrameAlt) && numericFrameAlt >= 0) {
      Math.floor(numericFrameAlt)
    }

    if (debug) {
      debugLog(true, `render start: seed=${seed}`, {
        width,
        height,
        time,
        speed,
        withAlpha,
      })
    }
    if (gatherDebug) {
      resetCallCount()
    }

    const g = this.generator || {}
    const colorSpace =
      g.color_space ?? g.colorSpace ??
      this.settings.color_space ?? this.settings.colorSpace ??
      ColorSpace.hsv
    const shape = shapeFromParams(
      width,
      height,
      colorSpace === ColorSpace.grayscale ? 'grayscale' : 'rgb',
      withAlpha
    )

    const merged = { ...this.settings, ...g }
    // Same default frequency as the reference generators.multires().
    const freq = merged.freq ?? 3
    debugLog(debug, 'render merged settings', merged)
    debugLog(debug, 'render shape', shape)

    let tensor = null
    let pipelineInitialTensor = initialTensor

    if (!tensor) {
      tensor = await multires(freq, shape, {
        withAlpha,
        withSupersample,
        withFxaa,
        tensor: pipelineInitialTensor,
        color_space: colorSpace,
        ctx,
        seed,
        time,
        octaveEffects: this.octave_effects,
        postEffects: this.post_effects,
        finalEffects: this.final_effects,
        progressCallback,
        ...merged,
        // As in the reference render(), the caller's speed (default 1) is the
        // render speed. A preset's "speed" setting does not change it.
        speed,
      })
    }
    if (gatherDebug) {
      if (debug) {
        debugLog(true, 'render complete (cpu)')
      }
      const effectNames = [
        ...this.octave_effects,
        ...this.post_effects,
        ...this.final_effects,
      ]
        .filter((e) => e != null)
        .map((e) => e.__effectName || e.name || '')
      const calls = getCallCount()
      if (debug) {
        debugLog(true, 'effect order', effectNames, 'rng calls', calls)
      }
      return { effects: effectNames, rngCalls: calls }
    }

    // Present to canvas if available
    let drawPromise = null
    if (ctx.canvas) {
      const [h, w, c] = tensor.shape

      const draw2D = (data) => {
        const expected = h * w * c
        if (!data || typeof data.length !== 'number' || data.length < expected) {
          throw new RangeError(
            `Preset.render canvas tensor data length ${data ? data.length : 0} is smaller than required ${expected}`
          )
        }
        const ctx2d = ctx.canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx2d) return
        ctx.canvas.width = w
        ctx.canvas.height = h
        const imgSource = ctx2d.createImageData(w, h)
        const img = imgSource
        for (let i = 0; i < h * w; i++) {
          const src = i * c
          const r = data[src]
          const g = c > 2 ? data[src + 1] : r
          const b = c > 2 ? data[src + 2] : r
          const aVal = c > 3 ? data[src + 3] : c === 2 ? data[src + 1] : 1
          const a = Number.isFinite(aVal) ? aVal : 1
          const base = i * 4
          img.data[base] = Math.max(0, Math.min(255, Math.round(r * 255)))
          img.data[base + 1] = Math.max(0, Math.min(255, Math.round(g * 255)))
          img.data[base + 2] = Math.max(0, Math.min(255, Math.round(b * 255)))
          img.data[base + 3] = Math.max(0, Math.min(255, Math.round(a * 255)))
        }
        ctx2d.putImageData(img, 0, 0)
      }

      const drawArray = (arrPromise) =>
        Promise.resolve(arrPromise).then((arr) => draw2D(arr))

      if (ctx.canvas.getContext) {
        ctx.canvas.width = w
        ctx.canvas.height = h
        drawPromise = drawArray(tensor.read())
      }
    }

    return drawPromise ? drawPromise.then(() => tensor) : tensor
  }
}

export function Effect(effectName, params = {}) {
  if (typeof effectName !== 'string') {
    throw new Error(`"${formatComposerValue(effectName)}" is not a registered effect name.`)
  }
  let effect = Object.hasOwn(EFFECTS, effectName) ? EFFECTS[effectName] : undefined
  if (!effect) {
    const snakeName = toSnake(effectName)
    effect = Object.hasOwn(EFFECTS, snakeName) ? EFFECTS[snakeName] : undefined
  }
  if (!effect || typeof effect !== 'object' || typeof effect.func !== 'function') {
    throw new Error(`"${effectName}" is not a registered effect name.`)
  }
  const keys = Object.keys(effect).filter((k) => k !== 'func')

  // Normalize parameter keys: convert snake_case to camelCase and apply effect-specific aliases
  const aliasMap = {
    sine: { displacement: 'amount' },
    smoothstep: { low: 'a', high: 'b' },
  }

  if (params !== null && params !== undefined && (typeof params !== 'object' || Array.isArray(params))) {
    throw new TypeError(`Effect "${effectName}" params must be a plain object`)
  }
  const safeParams = params || {}
  const effectAliases = Object.hasOwn(aliasMap, effectName) ? aliasMap[effectName] : null
  const mapped = {}
  for (const [k, v] of Object.entries(safeParams)) {
    const camel = toCamel(k)
    const finalKey = (effectAliases && Object.hasOwn(effectAliases, camel) ? effectAliases[camel] : null) || camel
    Object.defineProperty(mapped, finalKey, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }

  for (const k of Object.keys(mapped)) {
    if (!keys.includes(k)) {
      throw new Error(`Effect "${effectName}" does not accept a parameter named "${k}"`)
    }
  }

  const applied = {}
  for (const k of keys) {
    applied[k] = Object.hasOwn(mapped, k) && mapped[k] !== undefined ? mapped[k] : effect[k]
  }

  const fn = function (tensor, shape, time, speed, settings = {}) {
    // Resolve parameters at call time in case they contain unresolved functions
    const resolvedApplied = {}
    for (const k of keys) {
      resolvedApplied[k] = resolveValue(applied[k], settings)
    }
    const args = keys.map((k) => resolvedApplied[k])
    return effect.func(tensor, shape, time, speed, ...args)
  }
  fn.__effectName = effectName
  fn.__paramNames = keys
  fn.__params = { ...applied }
  return fn
}

export async function render(presetOrName, seed = 0, opts = {}) {
  if (seed !== undefined && seed !== null) {
    if (typeof seed !== 'number') {
      throw new TypeError('render seed must be a number')
    }
    if (!Number.isFinite(seed)) {
      throw new RangeError(`render seed must be a finite number, received ${formatComposerValue(seed)}`)
    }
  }
  if (Number.isFinite(seed) && seed !== 0) {
    setValueSeed(seed)
  }
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('render options must be an object')
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {}
  const presets = Object.hasOwn(safeOpts, 'presets') && safeOpts.presets !== undefined ? safeOpts.presets : {}
  const settings = Object.hasOwn(safeOpts, 'settings') ? safeOpts.settings : undefined
  const preset =
    presetOrName instanceof Preset
      ? presetOrName
      : new Preset(presetOrName, presets, settings, seed, safeOpts)
  return preset.render(seed, safeOpts)
}

export { gatherStageSnapshots, writeProgramUniforms }

function _flattenLayerEntries(value, seen = new Set(), depth = 0) {
  if (depth > MAX_CONTAINER_DEPTH) {
    throw new RangeError(
      `Preset layer list nesting exceeded maximum depth (${MAX_CONTAINER_DEPTH})`,
    )
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return []
    seen.add(value)
    try {
      const out = []
      const len = value.length
      for (let i = 0; i < len; i++) {
        if (!Object.hasOwn(value, i)) continue
        out.push(..._flattenLayerEntries(value[i], seen, depth + 1))
      }
      return out
    } finally {
      seen.delete(value)
    }
  }
  if (value === null || value === undefined) return []
  return [value]
}

// Resolve a preset's layer list once per Preset construction. A random list
// (for example `random_member(...)` or `random_int(...)`) consumes RNG calls
// here, in the same order as `_resolve_preset_layers` in the Python composer.
function _resolvePresetLayers(presetName, presets, cache) {
  if (cache.has(presetName)) return cache.get(presetName)
  const prototype = (typeof presetName === 'string' && Object.hasOwn(presets, presetName) ? presets[presetName] : null) || {}
  const rawLayers = Object.hasOwn(prototype, 'layers') ? prototype.layers : undefined
  const resolved = _flattenLayerEntries(
    resolveValue(rawLayers ?? [], Object.create(null)),
  )
  cache.set(presetName, resolved)
  return resolved
}

function _flattenAncestors(presetName, presets, unique, ancestors, layerCache, stack = [], debug = false) {
  debugLog(debug, '_flattenAncestors enter', presetName, 'stack', stack)
  if (stack.includes(presetName)) {
    const cycle = stack.slice(stack.indexOf(presetName)).concat(presetName).join(' -> ')
    debugLog(debug, 'cycle detected', cycle)
    throw new Error(`Cycle detected in preset layers: ${cycle}`)
  }
  if (stack.length >= MAX_ANCESTOR_DEPTH) {
    throw new RangeError(
      `Preset ancestor inheritance depth exceeded maximum (${MAX_ANCESTOR_DEPTH})`,
    )
  }
  stack.push(presetName)
  const layers = _resolvePresetLayers(presetName, presets, layerCache)
  debugLog(debug, 'layers for', presetName, layers)
  for (const ancestorName of layers) {
    if (typeof ancestorName !== 'string' || !Object.hasOwn(presets, ancestorName) || !presets[ancestorName] || typeof presets[ancestorName] !== 'object') {
      throw new Error(`"${formatComposerValue(ancestorName)}" was not found among the available presets.`)
    }
    if (unique[ancestorName]) continue
    if (Object.hasOwn(presets[ancestorName], 'unique') && presets[ancestorName].unique) unique[ancestorName] = true
    _flattenAncestors(ancestorName, presets, unique, ancestors, layerCache, stack, debug)
  }
  stack.pop()
  ancestors.push(presetName)
  debugLog(debug, '_flattenAncestors exit', presetName, 'ancestors', ancestors)
}

function _flattenAncestorMetadata(preset, settings, key, defaultVal, presets, debug = false) {
  debugLog(debug, '_flattenAncestorMetadata', key)
  const flattened = Array.isArray(defaultVal) ? [] : {}
  for (const ancestorName of preset.flattened_layers) {
    const ancestorProto = presets[ancestorName]
    const prototype = Object.hasOwn(ancestorProto, key) ? ancestorProto[key] : undefined
    let ancestor
    if (prototype) {
      if (typeof prototype !== 'function') {
        throw new Error(
          `${ancestorName}: Key "${key}" wasn't wrapped in a function. This can cause unexpected results for the given seed.`
        )
      }
      try {
        ancestor = key === SETTINGS_KEY ? prototype() : prototype(settings)
        ancestor = key === SETTINGS_KEY ? resolveValue(ancestor, settings) : ancestor
        debugLog(debug, `metadata from ${ancestorName}`, ancestor)
      } catch (e) {
        if (ancestorName === preset.name) throw e
        throw new Error(`In ancestor "${ancestorName}": ${formatComposerValue(e)}`)
      }
    } else {
      ancestor = defaultVal
    }
    if (Array.isArray(defaultVal)) {
      if (!Array.isArray(ancestor)) {
        throw new Error(
          `${ancestorName}: Key "${key}" should be an array, not ${typeof ancestor}.`
        )
      }
      const len = ancestor.length
      for (let i = 0; i < len; i++) {
        if (Object.hasOwn(ancestor, i)) flattened.push(ancestor[i])
      }
    } else {
      if (!ancestor || typeof ancestor !== 'object' || Array.isArray(ancestor)) {
        const received = ancestor === null ? 'null' : Array.isArray(ancestor) ? 'array' : typeof ancestor
        throw new Error(
          `${ancestorName}: Key "${key}" should be object, not ${received}.`
        )
      }
      Object.assign(flattened, toCamelKeys(ancestor))
    }
  }
  debugLog(debug, '_flattenAncestorMetadata result', key, flattened)
  return flattened
}

