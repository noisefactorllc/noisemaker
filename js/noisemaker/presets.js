import { parsePresetDSL } from './dsl/index.js'
import { random, randomInt, setSeed, getSeed } from './util.js'
import { Effect } from './composer.js'
import * as constants from './constants.js'
export { setSeed }

// Precompute enum value lookups so that arrays of enum numeric values can be
// sorted deterministically by their enum member names, mirroring Python's
// Enum sorting behaviour.
const ENUM_LOOKUPS = []
for (const [name, obj] of Object.entries(constants)) {
  if (
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    Object.values(obj).every((v) => typeof v === 'number')
  ) {
    const values = new Set(Object.values(obj))
    const nameMap = new Map(Object.entries(obj).map(([k, v]) => [v, k]))
    ENUM_LOOKUPS.push({ name, values, nameMap })
  }
}

function inferEnumName(values) {
  const matches = ENUM_LOOKUPS.filter((lookup) =>
    values.every((item) => lookup.values.has(item)),
  )
  return matches.length === 1 ? matches[0].name : null
}

export function coin_flip() {
  return randomInt(0, 1) === 1
}

const MAX_ENUM_RANGE_SPAN = 100000

export function enum_range(a, b) {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) {
    throw new RangeError('enum_range bounds must be safe integers')
  }
  if (b - a > MAX_ENUM_RANGE_SPAN) {
    throw new RangeError(`enum_range span exceeds limit (${MAX_ENUM_RANGE_SPAN})`)
  }
  const out = []
  for (let i = a; i <= b; i++) {
    out.push(i)
  }
  if (!Object.prototype.hasOwnProperty.call(out, '__literal')) {
    Object.defineProperty(out, '__literal', { value: true })
  }
  return out
}

export function random_member(...collections) {
  const out = []
  for (const c of collections) {
    if (Array.isArray(c)) {
      const arr = c.slice()
      const cEnum = c.__enum
      if (cEnum && !Object.prototype.hasOwnProperty.call(arr, '__enum')) {
        Object.defineProperty(arr, '__enum', { value: cEnum })
      }
      const cLiteral = c.__literal
      if (cLiteral && !Object.prototype.hasOwnProperty.call(arr, '__literal')) {
        Object.defineProperty(arr, '__literal', { value: cLiteral })
      }
      const enumName = arr.__enum || (arr.__literal ? null : inferEnumName(arr))
      if (enumName && !Object.prototype.hasOwnProperty.call(arr, '__enum')) {
        Object.defineProperty(arr, '__enum', { value: enumName })
      }
      sortArray(arr)
      out.push(...arr)
    } else if (c && typeof c[Symbol.iterator] === 'function') {
      const arr = Array.from(c)
      const cEnum = c.__enum
      if (cEnum && !Object.prototype.hasOwnProperty.call(arr, '__enum')) {
        Object.defineProperty(arr, '__enum', { value: cEnum })
      }
      const cLiteral = c.__literal
      if (cLiteral && !Object.prototype.hasOwnProperty.call(arr, '__literal')) {
        Object.defineProperty(arr, '__literal', { value: cLiteral })
      }
      const enumName = arr.__enum || (arr.__literal ? null : inferEnumName(arr))
      if (enumName && !Object.prototype.hasOwnProperty.call(arr, '__enum')) {
        Object.defineProperty(arr, '__enum', { value: enumName })
      }
      sortArray(arr)
      out.push(...arr)
    } else if (c && typeof c === 'object') {
      const entries = Object.entries(c)
      const values = entries.map(([, v]) => v)
      const primitives = values.every(
        (v) => v === null || ['number', 'string', 'boolean'].includes(typeof v),
      )
      if (primitives) {
        const enumLookup = ENUM_LOOKUPS.find((lookup) =>
          values.every((item) => lookup.values.has(item)),
        )
        if (enumLookup) {
          for (const [, value] of entries) {
            out.push(value)
          }
        } else {
          const sortedEntries = entries.slice().sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          for (const [, value] of sortedEntries) {
            out.push(value)
          }
        }
      } else {
        const keys = entries.map(([k]) => k).sort()
        out.push(...keys)
      }
    } else {
      throw new Error('random_member(arg) should be iterable')
    }
  }
  if (out.every((v) => typeof v === 'boolean')) {
    out.sort((a, b) => Number(a) - Number(b))
  }
  const idx = Math.floor(random() * out.length)
  return out[idx]
}

function safeSortString(value) {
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

function sortArray(arr) {
  let selected = null
  if (arr.__enum) {
    selected = ENUM_LOOKUPS.find((e) => e.name === arr.__enum) || null
  }
  if (selected) {
    arr.sort((a, b) => {
      const na = selected.nameMap.get(a)
      const nb = selected.nameMap.get(b)
      return na < nb ? -1 : na > nb ? 1 : 0
    })
  } else {
    arr.sort((a, b) => {
      const ta = typeof a
      const tb = typeof b
      if (ta === 'number' && tb === 'number') {
        return a - b
      }
      const sa = safeSortString(a)
      const sb = safeSortString(b)
      return sa < sb ? -1 : sa > sb ? 1 : 0
    })
  }
}

const _STASH = new Map()
export function stash(key, value) {
  if (typeof key !== 'string' || key.length === 0) {
    throw new TypeError('stash key must be a non-empty string')
  }
  if (value !== undefined) {
    _STASH.set(key, value)
  }
  return _STASH.get(key)
}

function defineOwnProp(obj, key, value) {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

export function mapEffect(e, settings) {
  const seen = new Set()
  let depth = 0
  while (
    typeof e === 'function' &&
    !e.__effectName &&
    !e.post_effects &&
    !e.final_effects
  ) {
    if (seen.has(e) || depth++ > 64) {
      throw new Error('Runaway dynamic preset function')
    }
    seen.add(e)
    e = e(settings)
  }
  if (typeof e === 'function') {
    return e
  }
  if (e && typeof e === 'object' && e.__effectName) {
    const params = {}
    if (e.__paramNames !== undefined && e.__paramNames !== null) {
      if (!Array.isArray(e.__paramNames)) {
        throw new TypeError('mapEffect __paramNames must be an array')
      }
      if (!e.__params || typeof e.__params !== 'object') {
        throw new TypeError('mapEffect __params must be an object')
      }
      // The reference resolves an effect call's named arguments twice, once
      // through the call's "args" entry and once through its "__params" entry,
      // and keeps the second result. Resolve dynamic values twice as well, so
      // that both the random sequence and the kept values match.
      for (const k of e.__paramNames) {
        const v = e.__params[k]
        if (typeof v === 'function') v(settings)
      }
      for (const k of e.__paramNames) {
        const v = e.__params[k]
        defineOwnProp(params, k, typeof v === 'function' ? v(settings) : v)
      }
    }
    return Effect(e.__effectName, params)
  }
  return e
}

const MAX_SETTING_RESOLVE_DEPTH = 64
const MAX_SETTING_CONTAINER_DEPTH = 512

export function resolveSettingValue(
  value,
  settings,
  seen = new WeakMap(),
  activeFns = new Set(),
  fnDepth = 0,
  containerDepth = 0,
) {
  if (typeof value === 'function') {
    if (activeFns.has(value)) return value
    if (fnDepth >= MAX_SETTING_RESOLVE_DEPTH) {
      throw new Error('Runaway dynamic setting function')
    }
    activeFns.add(value)
    try {
      const arity = value.length
      if (arity === 0 || arity === 1) {
        let next
        try {
          next = arity === 0 ? value() : value(settings)
        } catch {
          return value
        }
        return resolveSettingValue(next, settings, seen, activeFns, fnDepth + 1, containerDepth)
      }
      return value
    } finally {
      activeFns.delete(value)
    }
  }
  if (ArrayBuffer.isView(value)) return value
  if (Array.isArray(value)) {
    if (seen.has(value)) return seen.get(value)
    if (containerDepth >= MAX_SETTING_CONTAINER_DEPTH) {
      throw new RangeError(`Maximum setting nesting depth (${MAX_SETTING_CONTAINER_DEPTH}) exceeded`)
    }
    const out = new Array(value.length)
    seen.set(value, out)
    for (let i = 0; i < out.length; i++) {
      if (!Object.hasOwn(value, i)) continue
      out[i] = resolveSettingValue(value[i], settings, seen, activeFns, fnDepth, containerDepth + 1)
    }
    return out
  }
  if (value && typeof value === 'object') {
    if (seen.has(value)) return seen.get(value)
    if (containerDepth >= MAX_SETTING_CONTAINER_DEPTH) {
      throw new RangeError(`Maximum setting nesting depth (${MAX_SETTING_CONTAINER_DEPTH}) exceeded`)
    }
    const out = {}
    seen.set(value, out)
    for (const [k, v] of Object.entries(value)) {
      Object.defineProperty(out, k, {
        value: resolveSettingValue(v, settings, seen, activeFns, fnDepth, containerDepth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
    return out
  }
  return value
}

const MAX_PRESET_BUILD_DEPTH = 256

function hasFunction(value, seen = new Set(), depth = 0) {
  if (typeof value === 'function') return true
  if (Array.isArray(value)) {
    if (seen.has(value)) return false
    if (depth >= MAX_SETTING_CONTAINER_DEPTH) {
      throw new RangeError(
        `Maximum preset layer nesting depth (${MAX_SETTING_CONTAINER_DEPTH}) exceeded`,
      )
    }
    seen.add(value)
    try {
      return value.some((item) => hasFunction(item, seen, depth + 1))
    } finally {
      seen.delete(value)
    }
  }
  return false
}

function evaluateSettings(template) {
  const resolved = {}
  for (const [key, value] of Object.entries(template)) {
    defineOwnProp(resolved, key, resolveSettingValue(value, resolved))
  }
  return resolved
}

let _SOURCE
let _DEFAULT_SOURCE

/**
 * Get the raw presets DSL source string.
 *
 * @returns {string} The raw DSL source
 */
export function getPresetsSource() {
  return _SOURCE || ''
}

// Custom presets path for CLI usage
let _customPresetsPath = null

/**
 * Set a custom path for the presets DSL file.
 * When set, presets will be loaded from this path instead of the default
 * share/dsl/presets.dsl location. Set to null to revert to the default.
 *
 * @param {string|null} path - Path to a .dsl file containing preset definitions, or null to use default.
 */
export async function setPresetsPath(path) {
  if (path !== null && path !== undefined) {
    if (typeof path !== 'string' || path.trim().length === 0 || path.includes('\0')) {
      throw new TypeError('setPresetsPath requires a non-empty file path string or null')
    }
    // Load from the custom path
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const resolvedPath = resolve(path)
    _SOURCE = readFileSync(resolvedPath, 'utf8')
    _customPresetsPath = resolvedPath
  } else {
    _customPresetsPath = null
    _SOURCE = _DEFAULT_SOURCE
  }
}

/**
 * Get the current presets DSL file path (if using a custom path).
 *
 * @returns {string|null} The custom presets path, or null if using default.
 */
export function getPresetsPath() {
  return _customPresetsPath
}

function resolveDslCandidates() {
  const seen = new Set()
  const candidates = []

  const addCandidate = (base, relative) => {
    try {
      const url = new URL(relative, base)
      const href = url.href
      if (!seen.has(href)) {
        seen.add(href)
        candidates.push(url)
      }
    } catch {
      // Ignore malformed URL attempts.
    }
  }

  const addRelativeSet = (base, relatives) => {
    for (const relative of relatives) {
      addCandidate(base, relative)
    }
  }

  const relativePaths = ['./presets.dsl', '../share/dsl/presets.dsl', '../../share/dsl/presets.dsl']

  if (typeof import.meta !== 'undefined' && import.meta.url) {
    const moduleBase = new URL('.', import.meta.url)
    addRelativeSet(moduleBase, relativePaths)
  }

  if (typeof document !== 'undefined' && document.currentScript?.src) {
    const baseHref =
      typeof globalThis.location !== 'undefined' && globalThis.location?.href
        ? globalThis.location.href
        : 'http://localhost/'
    const scriptUrl = new URL(document.currentScript.src, baseHref)
    const scriptBase = new URL('.', scriptUrl)
    addRelativeSet(scriptBase, relativePaths)
  }

  if (typeof globalThis.location !== 'undefined' && globalThis.location?.href) {
    const pageBase = new URL('.', globalThis.location.href)
    addRelativeSet(pageBase, ['_static/presets.dsl', 'share/dsl/presets.dsl'])
  }

  if (!candidates.length) {
    throw new Error('Unable to resolve presets DSL URL')
  }

  return candidates
}

if (typeof process !== 'undefined' && process.env?.NOISEMAKER_EMBEDDED_DSL) {
  // Embedded DSL for SEA runtime
  _SOURCE = Buffer.from(process.env.NOISEMAKER_EMBEDDED_DSL, 'base64').toString('utf-8')
} else if (typeof NOISEMAKER_PRESETS_DSL !== 'undefined') {
  // Bundled DSL (browser or esbuild define)
  _SOURCE = NOISEMAKER_PRESETS_DSL
} else if (typeof window !== 'undefined' && typeof globalThis.fetch === 'function') {
  // Browser runtime: fetch the DSL via HTTP so we never rely on Node APIs
  const candidates = resolveDslCandidates()
  let lastError = null
  for (const url of candidates) {
    try {
      const response = await globalThis.fetch(url)
      if (!response.ok) {
        lastError = new Error(
          `Failed to load presets DSL from ${url}: ${response.status} ${response.statusText}`
        )
        continue
      }
      _SOURCE = await response.text()
      break
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
  }
  if (!_SOURCE) {
    throw lastError ?? new Error('Failed to load presets DSL from known locations')
  }
} else {
  // Node.js fallback for CLI and tests
  const candidates = resolveDslCandidates()
  const { readFileSync } = await import('node:fs')
  let lastError = null
  for (const url of candidates) {
    try {
      if (url.protocol === 'file:' || url.protocol === 'node:') {
        _SOURCE = readFileSync(url, 'utf8')
        break
      }
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
  }
  if (!_SOURCE) {
    throw lastError ?? new Error('Failed to read presets DSL from known locations')
  }
}
_DEFAULT_SOURCE = _SOURCE

function buildPresets(names) {
  // The reference Python implementation builds the preset table without
  // consuming any RNG state. Parse the DSL using a fixed seed and then restore
  // the caller's seed so downstream random sequences remain unchanged.
  const seedBefore = getSeed()
  const presets = {}
  try {
    setSeed(0)
    const parsed = parsePresetDSL(_SOURCE)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Presets DSL must evaluate to an object')
    }
    const building = new Set()
    // A random layer list names its ancestors only when it is resolved, so a
    // table that contains one must hold every preset it can select.
    let buildAll = false

    function build(name, depth = 0) {
      if (typeof name !== 'string') return
      if (Object.hasOwn(presets, name)) return presets[name]
      if (!Object.hasOwn(parsed, name)) return
      const preset = parsed[name]
      if (!preset) return
      if (typeof preset !== 'object' || Array.isArray(preset)) {
        Object.defineProperty(presets, name, { value: preset, enumerable: true, writable: true, configurable: true })
        return preset
      }
      if (building.has(name)) throw new Error(`Cyclic preset layer reference: ${[...building, name].join(' -> ')}`)
      if (depth >= MAX_PRESET_BUILD_DEPTH) {
        throw new RangeError(
          `Preset layer inheritance depth exceeded maximum (${MAX_PRESET_BUILD_DEPTH})`,
        )
      }
      building.add(name)
      try {
        let resolvedLayers = null
        if (hasFunction(preset.layers)) {
          // The reference Python implementation resolves a random layer list each
          // time a Preset is constructed, from the caller's RNG sequence. Keep the
          // expression unresolved so the Preset constructor does the same.
          buildAll = true
        } else if (preset.layers !== undefined) {
          resolvedLayers = resolveSettingValue(preset.layers, Object.create(null))
          if (Array.isArray(resolvedLayers)) {
            // Recursively build any layer references that are also presets.
            for (const layer of resolvedLayers) {
              if (typeof layer === 'string' && Object.hasOwn(parsed, layer)) {
                build(layer, depth + 1)
              }
            }
          }
        }

        const p = { ...preset }
        if (resolvedLayers !== null) {
          // Static layer lists are copied so consumers cannot mutate the parsed
          // table.
          if (Array.isArray(resolvedLayers)) {
            p.layers = resolvedLayers.slice()
          } else {
            p.layers = resolvedLayers
          }
        }
        if (Array.isArray(p.settings)) {
          const s = p.settings
          p.settings = () => s
        } else if (p.settings && typeof p.settings === 'object') {
          const s = p.settings
          p.settings = () => evaluateSettings(s)
        }
        if (Array.isArray(p.generator)) {
          const g = p.generator
          p.generator = () => g
        } else if (p.generator && typeof p.generator === 'object') {
          const g = p.generator
          p.generator = (settings) => {
            const out = {}
            for (const [k, v] of Object.entries(g)) {
              defineOwnProp(out, k, typeof v === 'function' ? v(settings) : v)
            }
            return out
          }
        }
        if (Array.isArray(p.octaves)) {
          const o = p.octaves
          p.octaves = (settings) => o.map((e) => mapEffect(e, settings))
        } else if (typeof p.octaves === 'function') {
          const ofn = p.octaves
          p.octaves = (settings) => {
            const arr = ofn(settings)
            return Array.isArray(arr) ? arr.map((e) => mapEffect(e, settings)) : arr
          }
        }
        if (Array.isArray(p.post)) {
          const post = p.post
          p.post = (settings) => post.map((e) => mapEffect(e, settings))
        } else if (typeof p.post === 'function') {
          const pfn = p.post
          p.post = (settings) => {
            const arr = pfn(settings)
            return Array.isArray(arr) ? arr.map((e) => mapEffect(e, settings)) : arr
          }
        }
        if (Array.isArray(p.final)) {
          const fin = p.final
          p.final = (settings) => fin.map((e) => mapEffect(e, settings))
        } else if (typeof p.final === 'function') {
          const ffn = p.final
          p.final = (settings) => {
            const arr = ffn(settings)
            return Array.isArray(arr) ? arr.map((e) => mapEffect(e, settings)) : arr
          }
        }

        Object.defineProperty(presets, name, { value: p, enumerable: true, writable: true, configurable: true })
        return p
      } finally {
        building.delete(name)
      }
    }

    if (!names) {
      names = Object.keys(parsed)
    } else if (!Array.isArray(names)) {
      names = [names]
    }

    for (const name of names) {
      build(name)
    }
    if (buildAll) {
      for (const name of Object.keys(parsed)) {
        build(name)
      }
    }

  } finally {
    setSeed(seedBefore)
  }
  // The Python PRESETS() advances the RNG three times after it copies the
  // preset table. Advance the RNG here to keep sequences aligned.
  random()
  random()
  random()

  return presets
}

export function PRESETS(names) {
  return buildPresets(names)
}

export default PRESETS
