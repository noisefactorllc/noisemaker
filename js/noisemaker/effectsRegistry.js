/**
 * Mapping of effect names to their implementation and default parameters.
 * The registry is populated via {@link register} and is primarily consumed by
 * the composer and test suites.
 *
 * Each entry has the shape `{ ...defaults, func }` where `defaults` contains
 * the optional parameters for the effect and `func` is the callback that will
 * perform the mutation on the tensor.
 *
 * @type {Record<string, object>}
 */
export const EFFECTS = {}

/**
 * Metadata describing the default parameters for each registered effect. This
 * mirrors {@link EFFECTS} without the execution callback and is intended for
 * introspection or documentation generation.
 *
 * @type {Record<string, object>}
 */
export const EFFECT_METADATA = {}

/**
 * List all registered effect names.
 *
 * @returns {string[]} Array of effect identifiers.
 */
export function list() {
  return Object.keys(EFFECTS)
}

const RESERVED_EFFECT_NAMES = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "list",
])

const RESERVED_DEFAULT_PARAM_NAMES = new Set([
  "func",
  "__proto__",
  "constructor",
  "prototype",
])

function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function getParamNames(fn) {
  if (typeof fn !== "function") return []
  const src = Function.prototype.toString.call(fn)
  let i = 0
  const len = src.length

  const skipComment = () => {
    if (src[i] === "/" && src[i + 1] === "/") {
      i += 2
      while (i < len && src[i] !== "\n") i++
      return true
    }
    if (src[i] === "/" && src[i + 1] === "*") {
      i += 2
      while (i < len && !(src[i] === "*" && src[i + 1] === "/")) i++
      if (i < len) i += 2
      return true
    }
    return false
  }

  let openIndex = -1
  while (i < len) {
    if (skipComment()) continue
    if (src[i] === "(") {
      openIndex = i
      break
    }
    if (src[i] === "{" || (src[i] === "=" && src[i + 1] === ">")) {
      return []
    }
    i++
  }
  if (openIndex === -1) return []

  i = openIndex + 1
  const params = []
  let current = ""
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0
  let inSingle = false
  let inDouble = false
  let inTemplate = false
  const templateBraceDepths = []

  const flushParam = () => {
    const trimmed = current.trim()
    current = ""
    if (!trimmed) return
    const eqIdx = trimmed.indexOf("=")
    const name = (eqIdx === -1 ? trimmed : trimmed.slice(0, eqIdx)).trim()
    if (name) params.push(name)
  }

  while (i < len) {
    const ch = src[i]
    if (inSingle) {
      if (ch === "\\") {
        current += src.slice(i, i + 2)
        i += 2
        continue
      }
      if (ch === "'") inSingle = false
      current += ch
      i++
      continue
    }
    if (inDouble) {
      if (ch === "\\") {
        current += src.slice(i, i + 2)
        i += 2
        continue
      }
      if (ch === '"') inDouble = false
      current += ch
      i++
      continue
    }
    if (inTemplate) {
      if (ch === "\\") {
        current += src.slice(i, i + 2)
        i += 2
        continue
      }
      if (ch === "`") {
        inTemplate = false
        current += ch
        i++
        continue
      }
      if (ch === "$" && src[i + 1] === "{") {
        inTemplate = false
        templateBraceDepths.push(braceDepth)
        braceDepth++
        current += "${"
        i += 2
        continue
      }
      current += ch
      i++
      continue
    }

    if (skipComment()) {
      current += " "
      continue
    }

    if (ch === "'") {
      inSingle = true
      current += ch
      i++
      continue
    }
    if (ch === '"') {
      inDouble = true
      current += ch
      i++
      continue
    }
    if (ch === "`") {
      inTemplate = true
      current += ch
      i++
      continue
    }

    if (ch === "(") {
      parenDepth++
    } else if (ch === ")") {
      if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
        flushParam()
        return params
      }
      if (parenDepth > 0) parenDepth--
    } else if (ch === "[") {
      bracketDepth++
    } else if (ch === "]") {
      if (bracketDepth > 0) bracketDepth--
    } else if (ch === "{") {
      braceDepth++
    } else if (ch === "}") {
      if (braceDepth > 0) braceDepth--
      if (
        templateBraceDepths.length > 0 &&
        templateBraceDepths[templateBraceDepths.length - 1] === braceDepth
      ) {
        templateBraceDepths.pop()
        inTemplate = true
      }
    } else if (
      ch === "," &&
      parenDepth === 0 &&
      bracketDepth === 0 &&
      braceDepth === 0
    ) {
      flushParam()
      i++
      continue
    }

    current += ch
    i++
  }

  return []
}

/**
 * Register a new effect.
 *
 * ```javascript
 * import { register } from "./effectsRegistry.js";
 *
 * function warp(tensor, shape, time, speed, freq = 2) {
 *   // ...effect implementation...
 * }
 *
 * register("warp", warp, { freq: 2 });
 * ```
 *
 * Effect functions must accept `(tensor, shape, time, speed, ...params)` in
 * that exact order. Any additional parameters must provide a corresponding
 * default value in the `defaults` object.
 *
 * @param {string} name Unique effect identifier.
 * @param {Function} fn Effect callback invoked during rendering.
 * @param {object} [defaults={}] Map of optional parameter names to default values.
 */
const VALIDATE_EFFECT_SIGNATURES =
  typeof __NOISEMAKER_DISABLE_EFFECT_VALIDATION__ === 'undefined'

export function register(name, fn, defaults = {}) {
  if (typeof name !== "string" || name.trim().length === 0) {
    throw new TypeError("Effect name must be a non-empty string")
  }
  if (RESERVED_EFFECT_NAMES.has(name) || Object.hasOwn(Object.prototype, name)) {
    throw new Error(`Effect name "${name}" is reserved`)
  }
  if (typeof fn !== "function") {
    throw new TypeError(`Effect "${name}" handler must be a function`)
  }
  const normalizedDefaults = defaults == null ? {} : defaults
  if (!isPlainObject(normalizedDefaults)) {
    throw new TypeError(`Effect "${name}" defaults must be a plain object`)
  }
  for (const key of Object.keys(normalizedDefaults)) {
    if (RESERVED_DEFAULT_PARAM_NAMES.has(key)) {
      throw new Error(`Effect "${name}" default parameter name "${key}" is reserved`)
    }
  }
  const params = getParamNames(fn)
  const required = ["tensor", "shape", "time", "speed"]
  if (VALIDATE_EFFECT_SIGNATURES) {
    if (params.length < required.length) {
      throw new Error(
        "Effect functions must accept (tensor, shape, time, speed, ...params)",
      )
    }
    for (let i = 0; i < required.length; i++) {
      if (params[i] !== required[i]) {
        throw new Error(
          `Effect "${name}" must have parameter "${required[i]}" at position ${i + 1}`,
        )
      }
    }
    const extraParams = params.slice(required.length)
    const defaultKeys = Object.keys(normalizedDefaults)
    if (extraParams.length !== defaultKeys.length) {
      throw new Error(
        `Expected ${extraParams.length} default params to "${name}", but got ${defaultKeys.length}`,
      )
    }
    for (let i = 0; i < extraParams.length; i++) {
      if (extraParams[i] !== defaultKeys[i]) {
        throw new Error(
          `Parameter "${extraParams[i]}" does not match default key "${defaultKeys[i]}"`,
        )
      }
    }
  }
  const defaultsCopy = { ...normalizedDefaults }
  EFFECT_METADATA[name] = { ...defaultsCopy }
  EFFECTS[name] = { ...defaultsCopy, func: fn }
}
Object.defineProperty(EFFECTS, "list", {
  value: list,
  enumerable: false,
  configurable: true,
  writable: true,
})

export default EFFECTS
