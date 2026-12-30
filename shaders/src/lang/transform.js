/**
 * DSL Transform - Functions for transforming compiled programs.
 *
 * Provides utilities for modifying compiled DSL programs programmatically,
 * such as replacing effects within chains.
 */

import { copySet, isStarterOp } from './validator.js'
import { ops } from './ops.js'
import { getEffect, getAllEffects } from '../runtime/registry.js'
import { getParamAliases } from './paramAliases.js'
import { argValueKey } from './argValues.js'
import { owningPart } from './seeding.js'

/**
 * Deep clone a compiled program structure
 * @param {object} obj - Object to clone
 * @returns {object} Cloned object
 */
function deepClone(obj, clones = new WeakMap(), reads = null) {
    if (obj === null || typeof obj !== 'object') {
        return obj
    }
    if (clones.has(obj)) return clones.get(obj)
    if (obj instanceof Map) {
        const cloned = new Map()
        clones.set(obj, cloned)
        for (const { 0: k, 1: v } of obj.entries()) {
            cloned.set(deepClone(k, clones, reads), deepClone(v, clones, reads))
        }
        for (const key of ownArrayItems(Reflect.ownKeys(obj))) {
            const descriptor = Object.getOwnPropertyDescriptor(obj, key)
            if (Object.hasOwn(descriptor, 'value')) descriptor.value = deepClone(descriptor.value, clones, reads)
            Object.defineProperty(cloned, key, { __proto__: null, ...descriptor })
        }
        return cloned
    }
    if (obj instanceof Set) {
        const cloned = new Set()
        clones.set(obj, cloned)
        for (const v of obj.values()) {
            cloned.add(deepClone(v, clones, reads))
        }
        for (const key of ownArrayItems(Reflect.ownKeys(obj))) {
            const descriptor = Object.getOwnPropertyDescriptor(obj, key)
            if (Object.hasOwn(descriptor, 'value')) descriptor.value = deepClone(descriptor.value, clones, reads)
            Object.defineProperty(cloned, key, { __proto__: null, ...descriptor })
        }
        return cloned
    }
    if (obj instanceof Date) {
        const cloned = new Date(obj.getTime())
        clones.set(obj, cloned)
        return cloned
    }
    if (obj instanceof RegExp) {
        const cloned = new RegExp(obj.source, obj.flags)
        cloned.lastIndex = obj.lastIndex
        clones.set(obj, cloned)
        return cloned
    }
    if (ArrayBuffer.isView(obj)) {
        const cloned = obj instanceof DataView
            ? new DataView(obj.buffer.slice(obj.byteOffset, obj.byteOffset + obj.byteLength))
            : new obj.constructor(obj)
        clones.set(obj, cloned)
        return cloned
    }
    const cloned = Array.isArray(obj) ? [] : Object.create(Object.getPrototypeOf(obj))
    clones.set(obj, cloned)
    // Clone the values traversed during lookup, including getter-backed links.
    // Unvisited accessors and private statement-order metadata retain their descriptors.
    const fields = reads?.get(obj)
    for (const key of ownArrayItems(Reflect.ownKeys(obj))) {
        const descriptor = Object.getOwnPropertyDescriptor(obj, key)
        if (!descriptor) continue
        if (fields?.has(key) && !Object.hasOwn(descriptor, 'value')) {
            Object.defineProperty(cloned, key, {
                __proto__: null,
                value: deepClone(fields.get(key), clones, reads),
                enumerable: descriptor.enumerable, configurable: true, writable: true
            })
            continue
        }
        if (Object.hasOwn(descriptor, 'value')) descriptor.value = deepClone(descriptor.value, clones, reads)
        Object.defineProperty(cloned, key, { __proto__: null, ...descriptor })
    }
    return cloned
}

/**
 * Per-step compiler sidecar fields that describe the replaced step's original
 * AST, let-call origin, random draws, seed inheritance, or occurrence identity.
 * Several are defined non-configurable by validator.js, so replaceEffect()
 * rebuilds the step object omitting these keys rather than calling `delete`.
 */
const STALE_REPLACED_STEP_FIELDS = new Set(ownArrayItems([
    'randomSources',
    'inheritedSeeds',
    'authoredSeeds',
    'argSources',
    'rawKwargs',
    'sourceCall',
    'sourceArgValues',
    'sourcePositionalParams',
    'letCall',
    'letCallOp',
    'letCallArgs',
    'letCallKeys',
    'letCallIdFromLet',
    'letCallDrawOpFromLet',
    'letSkips',
    'pinnedSeeds',
    'occurrence',
    'keyName'
]))

/**
 * Whether an op is a compiler-emitted builtin rather than a user effect.
 * The validator emits these with a leading underscore (_read, _write, _write3d,
 * _subchain_begin, ...); no registered effect op can start with one.
 * @param {string} op - Op name from a chain step
 * @returns {boolean} True if the op is a builtin chain node
 */
function isBuiltinOp(op) {
    return typeof op === 'string' && op.startsWith('_')
}


function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    const length = value.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : -1
}

function copyOwnArray(value) {
    const length = safeArrayLength(value)
    if (length < 0) return []
    const copy = new Array(length)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(value, i)) defineOwnDataProp(copy, i, value[i])
    }
    return copy
}

function appendOwnArrayItem(list, item) {
    defineOwnDataProp(list, list.length, item)
}

function* ownArrayItems(array) {
    const count = safeArrayLength(array)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(array, i)) yield array[i]
    }
}

function mapOwnArray(array, project) {
    const count = safeArrayLength(array)
    const out = new Array(Math.max(0, count))
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(array, i)) defineOwnDataProp(out, i, project(array[i]))
    }
    return out
}

function joinOwnArray(array, separator, project = String) {
    let result = ''
    const count = safeArrayLength(array)
    for (let i = 0; i < count; i++) {
        if (i > 0) result += separator
        if (Object.hasOwn(array, i)) result += project(array[i])
    }
    return result
}

function combineArrays(first, second) {
    const combined = copyOwnArray(first)
    const offset = combined.length
    const count = safeArrayLength(second)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(second, i)) defineOwnDataProp(combined, offset + i, second[i])
    }
    if (count > 0) combined.length = offset + count
    return combined
}

function someOwnItem(array, test) {
    for (const item of ownArrayItems(array)) {
        if (test(item)) return true
    }
    return false
}

function matchingNames(names, test) {
    const out = []
    for (const name of names.values()) {
        if (test(name)) appendOwnArrayItem(out, name)
    }
    return out
}

function sameNames(left, right) {
    if (left.length !== right.length) return false
    for (let i = 0; i < left.length; i++) {
        if (left[i] !== right[i]) return false
    }
    return true
}

function reverseChain(chain) {
    const out = []
    for (let i = chain.length - 1; i >= 0; i--) appendOwnArrayItem(out, chain[i])
    return out
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

/**
 * Whether a compiled program targets a legacy 1.x shader edition (`shaders 1*`),
 * where starter effects are restricted to starter positions.
 * @param {object} compiled - Compiled program from compile()
 * @returns {boolean} True if the program carries a legacy 1.x shaders pragma
 */
function isLegacy1xProgram(compiled) {
    const shaders = ownProp(compiled, 'shaders')
    if (shaders === 1) return true
    return typeof shaders === 'string' && /^1(?:\.(?:0|[1-9][0-9]*)){0,2}$/.test(shaders)
}

function normalizeSearchOrder(optionsOrder, compiledOrder) {
    const raw = Array.isArray(optionsOrder) ? optionsOrder
        : (Array.isArray(compiledOrder) ? compiledOrder : null)
    if (!raw) return []
    const out = []
    for (let i = 0, count = safeArrayLength(raw); i < count; i++) {
        if (!Object.hasOwn(raw, i)) continue
        const namespace = raw[i]
        if (typeof namespace === 'string') appendOwnArrayItem(out, namespace)
    }
    return out
}

function formatValue(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            const serialized = JSON.stringify(value)
            if (typeof serialized === 'string') return serialized
        } catch {
            // Fall through to tag
        }
        return '[unformattable]'
    }
}

function defineOwnDataProp(obj, key, value) {
    Object.defineProperty(obj, key, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true
    })
}

/**
 * Find a step in the compiled program by its temp index
 * @param {object} compiled - Compiled program from compile()
 * @param {number} stepIndex - The temp index of the step to find
 * @returns {object|null} { planIndex, chainIndex, step } or null if not found
 */
function findStepByIndex(compiled, stepIndex, read = readStepField) {
    let location = null
    visitCompiledSteps(read(compiled, 'plans'), ({ plan, topPlanIndex, chainIndex, step }) => {
        if (!location && !ownProp(step, 'builtin') && Object.hasOwn(step, 'temp') && step.temp === stepIndex) {
            location = { plan, planIndex: topPlanIndex, chainIndex, step }
        }
    }, null, new Set(), read)
    return location
}

/**
 * Check if an effect is a starter effect
 * @param {string} effectName - Effect name (may include namespace)
 * @param {Array<string>} searchOrder - Namespace search order
 * @returns {boolean} True if the effect is a starter
 */
function checkIsStarter(effectName, searchOrder = []) {
    if (typeof effectName !== 'string' || !effectName) return false

    // Direct check
    if (isStarterOp(effectName)) return true

    // Check with each namespace prefix if bare name
    if (!effectName.includes('.')) {
        for (let i = 0, count = safeArrayLength(searchOrder); i < count; i++) {
            if (!Object.hasOwn(searchOrder, i)) continue
            const ns = searchOrder[i]
            if (typeof ns === 'string' && isStarterOp(`${ns}.${effectName}`)) return true
        }
    }

    return false
}

/**
 * Get the effect spec for a given effect name
 * @param {string} effectName - Effect name (may include namespace)
 * @param {Array<string>} searchOrder - Namespace search order
 * @returns {object|null} Effect spec or null
 */
function getEffectSpec(effectName, searchOrder = []) {
    if (typeof effectName !== 'string' || !effectName) return null

    // Direct lookup
    if (Object.hasOwn(ops, effectName)) return ops[effectName]

    // Try with namespace prefixes
    if (!effectName.includes('.')) {
        for (let i = 0, count = safeArrayLength(searchOrder); i < count; i++) {
            if (!Object.hasOwn(searchOrder, i)) continue
            const ns = searchOrder[i]
            if (typeof ns !== 'string') continue
            const namespacedName = `${ns}.${effectName}`
            if (Object.hasOwn(ops, namespacedName)) return ops[namespacedName]
        }
    }

    return null
}

// ============================================================================
// Replacement preflight prediction
// ============================================================================

/**
 * Look up the full effect instance for a resolved effect name.
 * Returns null when the runtime registry has never been populated
 * (lang-only usage) AND for names that were never registered.
 * @param {string} resolvedName - Namespaced effect name
 * @returns {object|null} Effect instance or null
 */
function getEffectInstance(resolvedName) {
    const instance = typeof resolvedName === 'string' ? getEffect(resolvedName) : null
    return isRecord(instance) ? instance : null
}

/**
 * Check whether the runtime effect registry has been populated at all.
 * When empty, per-effect availability is unknown (the lang layer may be
 * used standalone, where only op specs are registered).
 * @returns {boolean} True if at least one effect instance is registered
 */
function runtimeRegistryPopulated() {
    return getAllEffects().size > 0
}

/**
 * Check a provided value against an effect argument definition's declared type.
 * Only clear mismatches are flagged; unknown/loose types pass.
 * @param {*} value - Provided value
 * @param {string} type - Declared type ('float', 'int', 'color', 'bool', 'surface', ...)
 * @returns {boolean} True if the value is compatible with the type
 */
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

function isFiniteNumberArray(value, minLength, maxLength = minLength) {
    const length = safeArrayLength(value)
    if (length < minLength || length > maxLength) return false
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(value, i) || !Number.isFinite(value[i])) return false
    }
    return true
}

function typeMatches(value, type) {
    if (value === null || value === undefined) return true
    switch (type) {
        case 'float':
        case 'number':
            return typeof value === 'number' && Number.isFinite(value)
        case 'int':
            return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)
        case 'vec2':
            return isFiniteNumberArray(value, 2)
        case 'vec3':
            return isFiniteNumberArray(value, 3)
        case 'vec4':
            return isFiniteNumberArray(value, 4)
        case 'color':
            return (typeof value === 'string' && HEX_COLOR_RE.test(value))
                || isFiniteNumberArray(value, 3, 4)
        case 'bool':
        case 'boolean':
            return typeof value === 'boolean'
        case 'surface':
        case 'tex':
            return typeof value === 'string'
        default:
            return true
    }
}

/**
 * Collect the set of accepted argument names for an effect: spec args,
 * instance globals, and their registered param aliases.
 * @param {object} spec - Op spec (may be null)
 * @param {object|null} instance - Effect instance (may be null)
 * @param {object} aliases - Param alias map { oldName: newName }
 * @returns {Set<string>} Accepted argument names
 */
function collectAcceptedArgNames(spec, instance, aliases) {
    const accepted = new Set()
    const specArgs = ownProp(spec, 'args')
    for (let i = 0, count = safeArrayLength(specArgs); i < count; i++) {
        if (!Object.hasOwn(specArgs, i)) continue
        const def = specArgs[i]
        const defName = ownProp(def, 'name')
        if (typeof defName === 'string' && defName) accepted.add(defName)
    }
    if (isRecord(instance?.globals)) {
        for (const key of ownArrayItems(Object.keys(instance.globals))) accepted.add(key)
    }
    for (const name of ownArrayItems(Object.keys(aliases))) accepted.add(name)
    for (const name of ownArrayItems(Object.values(aliases))) accepted.add(name)
    return accepted
}

/**
 * Build the alias map for an op from the param-alias registry.
 * @param {string} resolvedName - Namespaced effect name
 * @returns {object} { oldName: newName } (possibly empty)
 */
function aliasMapFor(resolvedName) {
    return typeof resolvedName === 'string' ? getParamAliases(resolvedName) : {}
}

/**
 * Predict backend support for an effect instance from a shader manifest
 * (the object served at effects/manifest.json).
 * @param {object|null} instance - Effect instance
 * @param {string} resolvedName - Namespaced effect name
 * @param {object|null} manifest - Shader manifest (or null/undefined)
 * @returns {object|undefined} { webgl2, webgpu } booleans, or undefined when unknown
 */
function predictBackendSupport(instance, resolvedName, manifest) {
    if (!isRecord(manifest) || !isRecord(instance)) return undefined
    const passes = instance.passes
    const count = safeArrayLength(passes)
    if (count < 0) return undefined
    const resolvedStr = typeof resolvedName === 'string' ? resolvedName : ''
    const namespace = typeof instance.namespace === 'string' && instance.namespace
        ? instance.namespace
        : resolvedStr.split('.')[0]
    const candidates = [instance.name, instance.func, resolvedStr.slice(resolvedStr.lastIndexOf('.') + 1)]
    let entry = null
    for (const displayName of ownArrayItems(candidates)) {
        if (typeof displayName !== 'string' || !displayName) continue
        const manifestKey = `${namespace}/${displayName}`
        if (Object.hasOwn(manifest, manifestKey) && isRecord(manifest[manifestKey])) {
            entry = manifest[manifestKey]
            break
        }
    }
    if (!entry) return { webgl2: false, webgpu: false }
    const programs = []
    for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const pass = passes[i]
        const prog = ownProp(pass, 'program')
        if (typeof prog === 'string' && prog.length > 0) appendOwnArrayItem(programs, prog)
    }
    const cover = (table) => {
        if (!isRecord(table)) return false
        if (programs.length === 0) return undefined
        let hits = 0
        for (const program of ownArrayItems(programs)) {
            if (Object.hasOwn(table, program)) hits++
        }
        if (hits === 0) return false
        return hits === programs.length ? true : 'partial'
    }
    return { webgl2: cover(ownProp(entry, 'glsl')), webgpu: cover(ownProp(entry, 'wgsl')) }
}

/**
 * Summarize the sampler topology of an effect instance.
 * @param {object|null} instance - Effect instance
 * @returns {object|undefined} { internalTextures, passInputs } or undefined
 */
function predictSamplerTopology(instance) {
    if (!isRecord(instance)) return undefined
    const internalTextures = isRecord(instance.textures) ? Object.keys(instance.textures) : []
    const passInputs = []
    const passes = instance.passes
    for (let i = 0, count = safeArrayLength(passes); i < count; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const pass = passes[i]
        const inputs = ownProp(pass, 'inputs')
        if (!isRecord(inputs)) continue
        for (const value of ownArrayItems(Object.values(inputs))) {
            if (typeof value === 'string' && !someOwnItem(passInputs, item => item === value)) {
                appendOwnArrayItem(passInputs, value)
            }
        }
    }
    return { internalTextures, passInputs }
}

/**
 * Summarize the pass/output shape of an effect instance.
 * @param {object|null} instance - Effect instance
 * @returns {object|undefined} { passes, outputs } or undefined
 */
function predictPassesAndOutputs(instance) {
    if (!isRecord(instance)) return undefined
    const rawPasses = instance.passes
    const passes = []
    for (let i = 0, count = safeArrayLength(rawPasses); i < count; i++) {
        if (!Object.hasOwn(rawPasses, i)) continue
        const pass = rawPasses[i]
        const inputs = ownProp(pass, 'inputs')
        const outputs = ownProp(pass, 'outputs')
        appendOwnArrayItem(passes, {
            name: ownProp(pass, 'name'),
            program: ownProp(pass, 'program'),
            inputs: isRecord(inputs) ? { ...inputs } : {},
            outputs: isRecord(outputs) ? { ...outputs } : {},
            drawBuffers: ownProp(pass, 'drawBuffers')
        })
    }
    const outputs = {
        geo: instance.outputGeo ?? null,
        tex3d: instance.outputTex3d ?? null
    }
    return { passes, outputs }
}

/**
 * Predict a candidate replacement's compatibility dimensions before mutation.
 *
 * Covered dimensions: shader availability, arguments (unknown/missing),
 * types, ranges (min/max/choices), passes, outputs, sampler topology, and
 * backend support (from an optional shader manifest). Dimensions whose data
 * is unavailable are reported as `undefined` ("unknown"), never invented.
 *
 * @param {string} resolvedName - Namespaced effect name
 * @param {object} spec - Op spec for the candidate (may be null)
 * @param {object} newArgs - Caller-provided arguments
 * @param {object|null} oldInstance - Effect instance of the replaced step (may be null)
 * @param {object} [options={}] - { manifest }
 * @returns {object} Prediction with `issues` (hard problems) and informative fields
 */
export function predictReplacement(resolvedName, spec, newArgs, oldInstance, options = {}) {
    const manifest = ownProp(options, 'manifest')
    const effectLabel = formatValue(resolvedName)
    const instance = getEffectInstance(resolvedName)
    const prediction = {
        effect: resolvedName,
        available: undefined,
        arguments: { unknown: [], missing: [] },
        types: [],
        ranges: [],
        passes: undefined,
        outputs: undefined,
        samplerTopology: undefined,
        backendSupport: undefined,
        issues: []
    }

    // Shader availability
    if (instance) {
        prediction.available = true
    } else if (runtimeRegistryPopulated()) {
        prediction.available = false
        appendOwnArrayItem(prediction.issues, {
            dimension: 'shader-availability',
            message: `No registered effect definition for '${effectLabel}'`
        })
    }

    const aliases = aliasMapFor(resolvedName)
    const accepted = collectAcceptedArgNames(spec, instance, aliases)

    const provided = isRecord(newArgs) ? newArgs : {}
    const resolveAlias = (key) => (Object.hasOwn(aliases, key) ? aliases[key] : key)
    const providedCanonical = new Set()
    for (const key of ownArrayItems(Object.keys(provided))) {
        const canonical = resolveAlias(key)
        providedCanonical.add(canonical)
        if (META_KWARG_NAMES.has(key)) continue
        if (!accepted.has(canonical)) {
            appendOwnArrayItem(prediction.arguments.unknown, key)
        }
    }
    const knownDefs = new Map()
    const specArgs = ownProp(spec, 'args')
    for (let i = 0, count = safeArrayLength(specArgs); i < count; i++) {
        if (!Object.hasOwn(specArgs, i)) continue
        const def = specArgs[i]
        const defName = ownProp(def, 'name')
        if (typeof defName === 'string') {
            knownDefs.set(defName, def)
        }
    }
    if (isRecord(instance?.globals)) {
        for (const { 0: key, 1: def } of ownArrayItems(Object.entries(instance.globals))) {
            if (isRecord(def) && !knownDefs.has(key)) knownDefs.set(key, def)
        }
    }
    for (const { 0: key, 1: def } of knownDefs) {
        if (ownProp(def, 'default') === undefined && !providedCanonical.has(key)) {
            appendOwnArrayItem(prediction.arguments.missing, key)
        }
    }
    if (prediction.arguments.unknown.length > 0) {
        appendOwnArrayItem(prediction.issues, {
            dimension: 'arguments',
            message: `Unknown argument(s) for '${effectLabel}': ${joinOwnArray(prediction.arguments.unknown, ', ')}`
        })
    }

    // Type and range checks
    for (const { 0: key, 1: value } of ownArrayItems(Object.entries(provided))) {
        const canonical = resolveAlias(key)
        if (canonical !== key && Object.hasOwn(provided, canonical)) continue
        const def = knownDefs.get(canonical)
        if (!def) continue
        const rawType = ownProp(def, 'type')
        const declaredType = rawType === 'color' ? 'color' : rawType
        if (!typeMatches(value, declaredType)) {
            appendOwnArrayItem(prediction.types, { arg: key, expected: declaredType, actual: typeof value })
        }
        const defMin = ownProp(def, 'min')
        const defMax = ownProp(def, 'max')
        if (typeof value === 'number' && Number.isFinite(value)) {
            if (typeof defMin === 'number' && Number.isFinite(defMin) && value < defMin) {
                appendOwnArrayItem(prediction.ranges, { arg: canonical, value, min: defMin, max: defMax })
            }
            if (typeof defMax === 'number' && Number.isFinite(defMax) && value > defMax) {
                appendOwnArrayItem(prediction.ranges, { arg: canonical, value, min: defMin, max: defMax })
            }
        }
        const defChoices = ownProp(def, 'choices')
        if (isRecord(defChoices) && typeof value === 'number' && Number.isFinite(value)) {
            const allowed = []
            for (const choice of ownArrayItems(Object.values(defChoices))) {
                if (choice !== null) appendOwnArrayItem(allowed, choice)
            }
            if (!someOwnItem(allowed, item => item === value)) {
                appendOwnArrayItem(prediction.ranges, { arg: canonical, value, choices: allowed })
            }
        }
    }
    if (prediction.types.length > 0) {
        appendOwnArrayItem(prediction.issues, {
            dimension: 'types',
            message: joinOwnArray(prediction.types, '; ', t => `Argument '${t.arg}' for '${effectLabel}' expects ${formatValue(t.expected)}, got ${t.actual}`)
        })
    }
    if (prediction.ranges.length > 0) {
        appendOwnArrayItem(prediction.issues, {
            dimension: 'ranges',
            message: joinOwnArray(prediction.ranges, '; ', r => {
                if (r.choices) {
                    return `Argument '${r.arg}' for '${effectLabel}' value ${r.value} is not one of ${joinOwnArray(r.choices, ', ', formatValue)}`
                }
                return `Argument '${r.arg}' for '${effectLabel}' value ${r.value} outside range [${formatValue(r.min)}, ${formatValue(r.max)}]`
            })
        })
    }

    // Structure predictions (informative when data is available)
    prediction.passes = predictPassesAndOutputs(instance)
    prediction.samplerTopology = predictSamplerTopology(instance)
    if (prediction.samplerTopology && oldInstance) {
        const oldTopology = predictSamplerTopology(oldInstance)
        if (oldTopology) {
            prediction.samplerTopology.changedFrom = {
                internalTextures: oldTopology.internalTextures,
                passInputs: oldTopology.passInputs
            }
        }
    }
    prediction.backendSupport = predictBackendSupport(instance, resolvedName, manifest)

    return prediction
}

const META_KWARG_NAMES = new Set(ownArrayItems(['_id', '_skip', '_seed', '_drawOp']))

function readStepField(obj, key) {
    return Array.isArray(obj) && typeof key === 'number' ? obj[key] : ownProp(obj, key)
}

function visitCompiledSteps(plans, callback, topPlanIndex = null, seen = new Set(), read = readStepField) {
    if (!Array.isArray(plans) || seen.has(plans)) return
    seen.add(plans)
    for (let planIndex = 0, count = safeArrayLength(plans); planIndex < count; planIndex++) {
        if (!Object.hasOwn(plans, planIndex)) continue
        const plan = read(plans, planIndex)
        if (!isRecord(plan) || seen.has(plan)) continue
        seen.add(plan)
        const topIdx = topPlanIndex === null ? planIndex : topPlanIndex
        const chain = read(plan, 'chain')
        if (Array.isArray(chain)) {
            for (let chainIndex = 0, chainLength = safeArrayLength(chain); chainIndex < chainLength; chainIndex++) {
                if (!Object.hasOwn(chain, chainIndex)) continue
                const step = read(chain, chainIndex)
                if (isRecord(step)) {
                    callback({ plan, planIndex, topPlanIndex: topIdx, chainIndex, step })
                }
            }
        }
        visitCompiledSteps(read(plan, 'then'), callback, topIdx, seen, read)
        const branches = read(plan, 'elif')
        if (Array.isArray(branches)) {
            for (let i = 0, branchCount = safeArrayLength(branches); i < branchCount; i++) {
                if (!Object.hasOwn(branches, i)) continue
                visitCompiledSteps(read(read(branches, i), 'then'), callback, topIdx, seen, read)
            }
        }
        visitCompiledSteps(read(plan, 'else'), callback, topIdx, seen, read)
    }
}

function containsAstNode(root, target, read, seen = new Set()) {
    if (!root || typeof root !== 'object' || !target) return false
    if (root === target) return true
    if (seen.has(root)) return false
    seen.add(root)
    if (Array.isArray(root)) {
        for (let i = 0, count = safeArrayLength(root); i < count; i++) {
            if (Object.hasOwn(root, i) && containsAstNode(read(root, i), target, read, seen)) return true
        }
        return false
    }
    for (const key of ownArrayItems(Object.keys(root))) {
        if (key === 'loc' || !Object.hasOwn(root, key)) continue
        if (containsAstNode(read(root, key), target, read, seen)) return true
    }
    return false
}

function collectAstCalls(root, out, seen = new Set()) {
    if (!root || typeof root !== 'object' || seen.has(root)) return
    seen.add(root)
    if (Array.isArray(root)) {
        for (let i = 0, count = safeArrayLength(root); i < count; i++) {
            if (Object.hasOwn(root, i)) collectAstCalls(root[i], out, seen)
        }
        return
    }
    if (ownProp(root, 'type') === 'Call') appendOwnArrayItem(out, root)
    for (const key of ownArrayItems(Object.keys(root))) {
        if (key === 'loc' || !Object.hasOwn(root, key)) continue
        collectAstCalls(root[key], out, seen)
    }
}

function collectIdentNames(root, out, excludeNode = null, seen = new Set()) {
    if (!root || typeof root !== 'object' || root === excludeNode || seen.has(root)) return
    seen.add(root)
    if (Array.isArray(root)) {
        for (let i = 0, count = safeArrayLength(root); i < count; i++) {
            if (Object.hasOwn(root, i)) collectIdentNames(root[i], out, excludeNode, seen)
        }
        return
    }
    if (ownProp(root, 'type') === 'Ident') {
        const name = ownProp(root, 'name')
        if (typeof name === 'string') out.add(name)
        return
    }
    for (const key of ownArrayItems(Object.keys(root))) {
        if (key === 'loc' || !Object.hasOwn(root, key)) continue
        collectIdentNames(root[key], out, excludeNode, seen)
    }
}

function useTargetsPart(useNode, partName) {
    if (ownProp(useNode, 'type') !== 'Use') return false
    const target = ownProp(useNode, 'target')
    if (!isRecord(target)) return false
    const targetType = ownProp(target, 'type')
    if (targetType === 'Ident') return ownProp(target, 'name') === partName
    const targetArgs = ownProp(target, 'args')
    if (targetType === 'Random' && ownProp(target, 'fn') === 'pick' && Array.isArray(targetArgs)) {
        for (let i = 0, count = safeArrayLength(targetArgs); i < count; i++) {
            if (!Object.hasOwn(targetArgs, i)) continue
            const arg = targetArgs[i]
            if (ownProp(arg, 'type') === 'Ident' && ownProp(arg, 'name') === partName) return true
        }
    }
    return false
}

function collectUsesForPart(compiled, partName) {
    const uses = []
    const walk = (node, seen = new Set()) => {
        if (!node || typeof node !== 'object' || seen.has(node)) return
        seen.add(node)
        if (Array.isArray(node)) {
            for (let i = 0, count = safeArrayLength(node); i < count; i++) {
                if (Object.hasOwn(node, i)) walk(node[i], seen)
            }
            return
        }
        if (ownProp(node, 'type') === 'Use' && useTargetsPart(node, partName)) {
            appendOwnArrayItem(uses, node)
        }
        for (const key of ownArrayItems(Object.keys(node))) {
            if (key === 'loc' || !Object.hasOwn(node, key)) continue
            walk(node[key], seen)
        }
    }
    const planOrder = ownProp(compiled, 'planOrder')
    const plans = ownProp(compiled, 'plans')
    const planList = Array.isArray(planOrder)
        ? planOrder
        : (Array.isArray(plans) ? plans : [])
    for (let i = 0, count = safeArrayLength(planList); i < count; i++) {
        if (!Object.hasOwn(planList, i)) continue
        const source = ownProp(planList[i], 'source')
        if (source) walk(source)
    }
    const parts = ownProp(compiled, 'parts')
    if (Array.isArray(parts)) {
        for (let i = 0, count = safeArrayLength(parts); i < count; i++) {
            if (Object.hasOwn(parts, i)) walk(parts[i])
        }
    }
    const vars = ownProp(compiled, 'vars')
    if (Array.isArray(vars)) {
        for (let i = 0, count = safeArrayLength(vars); i < count; i++) {
            if (Object.hasOwn(vars, i)) walk(ownProp(vars[i], 'expr'))
        }
    }
    return uses
}

function formatAstArgPreview(node) {
    if (!isRecord(node)) return formatValue(node)
    const nodeType = ownProp(node, 'type')
    const nodeValue = ownProp(node, 'value')
    switch (nodeType) {
        case 'Number':
            return formatValue(nodeValue)
        case 'Boolean':
            return nodeValue ? 'true' : 'false'
        case 'String':
            if (typeof nodeValue === 'string') return JSON.stringify(nodeValue)
            return formatValue(nodeValue)
        case 'Ident':
            return formatValue(ownProp(node, 'name'))
        case 'Member': {
            const path = ownProp(node, 'path')
            return Array.isArray(path) ? joinOwnArray(path, '.', formatValue) : '[member]'
        }
        case 'Color': {
            const hex = ownProp(node, 'hex')
            return typeof hex === 'string' ? hex : (typeof nodeValue === 'string' ? nodeValue : '#color')
        }
        case 'Call':
            return `${formatValue(ownProp(node, 'name'))}(...)`
        case 'Random':
            return `${formatValue(ownProp(node, 'fn'))}(...)`
        case 'Unary':
            return `${formatValue(ownProp(node, 'op') || '-')}${formatAstArgPreview(ownProp(node, 'arg'))}`
        case 'Binary':
            return `${formatAstArgPreview(ownProp(node, 'left'))} ${formatValue(ownProp(node, 'op'))} ${formatAstArgPreview(ownProp(node, 'right'))}`
        default:
            return typeof nodeType === 'string' && nodeType ? nodeType : formatValue(node)
    }
}

function formatLocSuffix(node) {
    if (node?.loc && Number.isInteger(node.loc.line)) {
        return ` at line ${node.loc.line}`
    }
    return ''
}

function isWrittenMixedAst(args, kwargs) {
    return Array.isArray(args) && args.length > 0 && kwargs && Object.keys(kwargs).length > 0
}

function canonicalizeKwargsMap(rawKwargs, aliases) {
    const out = Object.create(null)
    if (!rawKwargs || typeof rawKwargs !== 'object') return out
    for (const { 0: key, 1: value } of ownArrayItems(Object.entries(rawKwargs))) {
        const canonical = Object.hasOwn(aliases, key) ? aliases[key] : key
        if (canonical !== key && Object.hasOwn(rawKwargs, canonical)) continue
        out[canonical] = value
    }
    return out
}

/**
 * Resolve which canonical parameter name(s) each positional argument at a use
 * site binds, matching validator.js's `resolveCall()` + `bindArguments()` rules
 * (including `positionalsByIndex` and hex-color `r/g/b` splatting).
 *
 * @returns {Map<number, string[]>} Map from use-site positional index to bound param names
 */
function bindPositionalArgNames(specArgs, declPosArgs, declKwargs, usePosArgs, useKwargs, aliases) {
    const result = new Map()
    if (safeArrayLength(usePosArgs) <= 0) return result

    const declPos = Array.isArray(declPosArgs) ? declPosArgs : []
    const positionals = combineArrays(declPos, usePosArgs)
    const mergedRawKw = Object.create(null)
    if (declKwargs) {
        for (const { 0: k, 1: v } of ownArrayItems(Object.entries(declKwargs))) mergedRawKw[k] = v
    }
    if (useKwargs) {
        for (const { 0: k, 1: v } of ownArrayItems(Object.entries(useKwargs))) mergedRawKw[k] = v
    }
    const hasMergedKw = Object.keys(mergedRawKw).length > 0
    const kw = hasMergedKw ? canonicalizeKwargsMap(mergedRawKw, aliases) : null

    const hasDeclOrUseMerge = declPos.length > 0 || (declKwargs && Object.keys(declKwargs).length > 0)
    let positionalsByIndex = null
    if (hasDeclOrUseMerge && hasMergedKw && positionals.length > 0 &&
        !isWrittenMixedAst(declPos, declKwargs) && !isWrittenMixedAst(usePosArgs, useKwargs)) {
        const hasBoundKeyword = someOwnItem(Object.keys(declKwargs || {}), k => !META_KWARG_NAMES.has(k))
        positionalsByIndex = {
            colorSplatLimit: hasBoundKeyword ? declPos.length : positionals.length
        }
    }

    const byIndex = !kw || !!positionalsByIndex
    const colorSplatLimit = positionalsByIndex?.colorSplatLimit ?? Infinity
    let posCursor = 0
    let splatUseIdx = null
    let splatParams = null

    for (let i = 0, count = safeArrayLength(specArgs); i < count; i++) {
        if (!Object.hasOwn(specArgs, i)) continue
        const def = specArgs[i]
        if (!def || typeof def.name !== 'string') continue
        if (byIndex) posCursor = i
        const fromKeyword = Boolean(kw && Object.hasOwn(kw, def.name) && kw[def.name] !== undefined)

        if (posCursor < colorSplatLimit && def.type !== 'color' && def.name === 'r' &&
            i + 2 < count && Object.hasOwn(specArgs, i + 1) && Object.hasOwn(specArgs, i + 2) &&
            specArgs[i + 1]?.name === 'g' && specArgs[i + 2]?.name === 'b') {
            const source = Object.hasOwn(positionals, posCursor) ? positionals[posCursor] : undefined
            if (source && source.type === 'Color') {
                const consumedIdx = posCursor
                posCursor++
                splatUseIdx = consumedIdx >= declPos.length ? (consumedIdx - declPos.length) : null
                splatParams = new Set(ownArrayItems([def.name, specArgs[i + 1].name, specArgs[i + 2].name]))
            }
        }

        if (!fromKeyword && splatParams && splatParams.has(def.name)) {
            if (splatUseIdx !== null) {
                if (!result.has(splatUseIdx)) result.set(splatUseIdx, [])
                appendOwnArrayItem(result.get(splatUseIdx), def.name)
            }
            continue
        }

        if (!fromKeyword && posCursor < positionals.length) {
            const consumedIdx = posCursor
            posCursor++
            if (consumedIdx >= declPos.length) {
                const useIdx = consumedIdx - declPos.length
                if (!result.has(useIdx)) result.set(useIdx, [])
                appendOwnArrayItem(result.get(useIdx), def.name)
            }
        }
    }

    return result
}

function partHasLocalVar(partDecl, name) {
    if (!partDecl || !Array.isArray(partDecl.body)) return false
    return someOwnItem(partDecl.body, item => item?.type === 'VarAssign' && item.name === name)
}

function findVisibleVarDecl(compiled, name, topPlanIndex, partDecl = null) {
    if (!name || typeof name !== 'string') return null
    if (partDecl && Array.isArray(partDecl.body)) {
        let localDecl = null
        for (const item of ownArrayItems(partDecl.body)) {
            if (item?.type === 'VarAssign' && item.name === name) localDecl = item
        }
        if (localDecl) {
            return { decl: localDecl, scope: { kind: 'part', part: partDecl } }
        }
    }
    const vars = Array.isArray(compiled?.vars) ? compiled.vars : []
    let found = null
    let shadowPlanIndex = Infinity
    for (const v of ownArrayItems(vars)) {
        if (!v || typeof v !== 'object' || v.name !== name) continue
        const pIdx = v.planIndex ?? 0
        if (pIdx <= topPlanIndex) {
            found = v
        } else if (found && pIdx < shadowPlanIndex) {
            shadowPlanIndex = pIdx
        }
    }
    if (!found) return null
    return {
        decl: found,
        scope: { kind: 'top', declPlanIndex: found.planIndex ?? 0, shadowPlanIndex }
    }
}

function isTopPlanInScope(topPlanIndex, scope) {
    return topPlanIndex >= scope.declPlanIndex && topPlanIndex < scope.shadowPlanIndex
}

function findProducerChainInPlan(plan, tailTemp) {
    if (!Array.isArray(plan?.chain)) return null
    const stepsByTemp = new Map()
    for (let i = 0, count = safeArrayLength(plan.chain); i < count; i++) {
        if (!Object.hasOwn(plan.chain, i)) continue
        const s = plan.chain[i]
        if (s && typeof s === 'object' && s.temp !== undefined) {
            stepsByTemp.set(s.temp, { step: s, chainIndex: i })
        }
    }
    const ordered = []
    const visited = new Set()
    let cursor = tailTemp
    while (cursor !== null && cursor !== undefined && !visited.has(cursor)) {
        visited.add(cursor)
        const entry = stepsByTemp.get(cursor)
        if (!entry) break
        appendOwnArrayItem(ordered, entry)
        cursor = entry.step.from
    }
    return reverseChain(ordered)
}

function matchCallInLetExpr(expr, targetStep, chainOffset) {
    if (!expr || typeof expr !== 'object') return { callNode: null, chainOffset: null }
    if (expr.type === 'Call') {
        if (chainOffset === 0) return { callNode: expr, chainOffset: null }
        return { callNode: null, chainOffset: null }
    }
    if (expr.type === 'Chain' && Array.isArray(expr.chain)) {
        const loc = targetStep.sourceCall?.loc
        if (loc && Number.isInteger(loc.line) && Number.isInteger(loc.col)) {
            const locMatches = []
            for (let i = 0, count = safeArrayLength(expr.chain); i < count; i++) {
                if (!Object.hasOwn(expr.chain, i)) continue
                const el = expr.chain[i]
                if (el?.type === 'Call' && el.loc?.line === loc.line && el.loc?.col === loc.col) {
                    appendOwnArrayItem(locMatches, { callNode: el, chainOffset: i })
                }
            }
            if (locMatches.length === 1) return locMatches[0]
        }
        const callEntries = []
        for (let i = 0, count = safeArrayLength(expr.chain); i < count; i++) {
            if (!Object.hasOwn(expr.chain, i)) continue
            if (expr.chain[i]?.type === 'Call') appendOwnArrayItem(callEntries, { callNode: expr.chain[i], chainOffset: i })
        }
        if (chainOffset >= 0 && chainOffset < callEntries.length) {
            return callEntries[chainOffset]
        }
    }
    return { callNode: null, chainOffset: null }
}

function findProducerLetBinding(compiled, { plan, planIndex, step: targetStep }, read) {
    const chain = read(plan, 'chain')
    if (!Array.isArray(chain)) return null
    for (let i = 0, count = safeArrayLength(chain); i < count; i++) {
        if (!Object.hasOwn(chain, i)) continue
        const consumer = read(chain, i)
        const args = read(consumer, 'args')
        if (!isRecord(args)) continue
        for (const argVal of ownArrayItems(Object.values(args))) {
            if (argVal?.kind !== 'temp' || typeof argVal.sourceLet !== 'string') continue
            const producerChain = findProducerChainInPlan(plan, argVal.index)
            if (!producerChain) continue
            let offset = 0
            while (offset < producerChain.length && producerChain[offset].step !== targetStep) offset++
            if (offset === producerChain.length) continue
            const consumerPart = owningPart(compiled, consumer.sourceCall)
            const resolved = findVisibleVarDecl(compiled, argVal.sourceLet, planIndex, consumerPart)
            if (!resolved) continue
            const matched = matchCallInLetExpr(resolved.decl.expr, targetStep, offset)
            if (!matched.callNode) continue
            return {
                kind: 'let',
                decl: resolved.decl,
                scope: resolved.scope,
                callNode: matched.callNode,
                chainOffset: matched.chainOffset,
                isProducerChain: resolved.decl.expr?.type === 'Chain'
            }
        }
    }
    return null
}

function resolveReplacementTarget(compiled, location, read) {
    const { planIndex, step } = location
    const sourceCall = read(step, 'sourceCall')
    const isCall = read(sourceCall, 'type') === 'Call'
    const stepPart = owningPart(compiled, sourceCall)

    // 1. Direct let call (`base(...)`) or Ident-alias let (`let base = perlin; base()`)
    const letCall = read(step, 'letCall')
    const letName = letCall || (isCall ? read(sourceCall, 'name') : null)
    if (letName) {
        const resolved = findVisibleVarDecl(compiled, letName, planIndex, stepPart)
        if (resolved) {
            const expr = resolved.decl.expr
            if (letCall && ownProp(expr, 'type') === 'Call') {
                return {
                    kind: 'let',
                    decl: resolved.decl,
                    scope: resolved.scope,
                    callNode: expr,
                    chainOffset: null,
                    isIdentAlias: false
                }
            }
            if (expr?.type === 'Ident') {
                return {
                    kind: 'let',
                    decl: resolved.decl,
                    scope: resolved.scope,
                    callNode: expr,
                    chainOffset: null,
                    isIdentAlias: true
                }
            }
        }
    }

    // 2. Inline surface producer referencing a let (`blendTex: base`)
    const producer = findProducerLetBinding(compiled, location, read)
    if (producer) return producer

    // 3. Call inside a `part` declaration
    if (stepPart && isCall) {
        return {
            kind: 'part',
            part: stepPart,
            callNode: sourceCall
        }
    }

    // 4. Call inside a structured plan (`use(...)` / `maybe(...)` source AST)
    const plan = read(read(compiled, 'plans'), planIndex)
    if (isCall && containsAstNode(read(plan, 'source'), sourceCall, read)) {
        return {
            kind: 'sourceCall',
            callNode: sourceCall
        }
    }

    return { kind: 'step' }
}

function valueToAstNode(value, def) {
    if (value && typeof value === 'object' && typeof value.type === 'string') {
        return deepClone(value)
    }
    if (typeof value === 'number') {
        return { type: 'Number', value }
    }
    if (typeof value === 'boolean') {
        return { type: 'Boolean', value }
    }
    if (typeof value === 'string') {
        if (def?.type === 'surface') {
            if (value === 'none') return { type: 'Ident', name: 'none' }
            if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) {
                return { type: 'Read', surface: { type: 'Ident', name: value } }
            }
            return { type: '_RawDsl', text: value }
        }
        if (def?.type === 'string') {
            return { type: 'String', value }
        }
        if (HEX_COLOR_RE.test(value)) {
            return value
        }
        if (/^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)+$/.test(value)) {
            return { type: 'Member', path: value.split('.') }
        }
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) {
            return { type: 'Ident', name: value }
        }
        return { type: 'String', value }
    }
    if (Array.isArray(value)) {
        const elements = copyOwnArray(value)
        const length = elements.length
        let numeric = true
        for (let i = 0; i < length; i++) {
            if (!Object.hasOwn(elements, i) || typeof elements[i] !== 'number') {
                numeric = false
                break
            }
        }
        if (numeric && def?.type === 'color' && (length === 3 || length === 4)) {
            return { type: 'Color', value: elements }
        }
        if (numeric && (def?.type === 'vec2' || def?.type === 'vec3' || def?.type === 'vec4' ||
            (length >= 2 && length <= 4))) return elements
        for (let i = 0; i < length; i++) {
            if (Object.hasOwn(elements, i)) elements[i] = valueToAstNode(elements[i], null)
        }
        return { type: 'ArrayLiteral', elements }
    }
    return deepClone(value)
}

function buildCallAstKwargs(canonicalProvided, specArgs, preservedAstKwargs = null) {
    const defByName = new Map()
    for (const def of ownArrayItems(specArgs)) {
        if (def && typeof def.name === 'string') defByName.set(def.name, def)
    }
    const kwargs = {}
    if (preservedAstKwargs) {
        for (const { 0: key, 1: node } of ownArrayItems(Object.entries(preservedAstKwargs))) {
            if (!Object.hasOwn(canonicalProvided, key)) {
                defineOwnDataProp(kwargs, key, deepClone(node))
            }
        }
    }
    for (const { 0: key, 1: value } of ownArrayItems(Object.entries(canonicalProvided))) {
        defineOwnDataProp(kwargs, key, valueToAstNode(value, defByName.get(key) || null))
    }
    return kwargs
}

function applyAstCallUpdate(callNode, bareNewName, astArgs, astKwargs, namespaceInfo) {
    callNode.name = bareNewName
    callNode.args = Array.isArray(astArgs) ? astArgs : []
    if (astKwargs && Object.keys(astKwargs).length > 0) {
        callNode.kwargs = astKwargs
    } else {
        delete callNode.kwargs
    }
    if (namespaceInfo?.fromOverride) {
        callNode.namespace = { resolved: namespaceInfo.resolved, fromOverride: true }
    } else {
        delete callNode.namespace
    }
}

function computeNamespaceInfo(effectNamespace, resolvedNewName, searchNamespaces) {
    if (!effectNamespace) return null
    const info = { resolved: effectNamespace }
    const name = resolvedNewName.slice(effectNamespace.length + 1)
    for (const ns of ownArrayItems(searchNamespaces)) {
        if (ns === effectNamespace) break
        if (typeof ns === 'string' && Object.hasOwn(ops, `${ns}.${name}`)) {
            info.fromOverride = true
            break
        }
    }
    return info
}

function isStepStarterPosition(step, chainIndex, searchOrder, effectName = ownProp(step, 'op')) {
    const currentIsStarter = checkIsStarter(effectName, searchOrder)
    return chainIndex === 0 || (currentIsStarter && ownProp(step, 'from') == null)
}

function validateStarterPlacement(step, chainIndex, newEffectName, newIsStarter, isLegacy1x, searchOrder, effectName = ownProp(step, 'op')) {
    const isStarterPosition = isStepStarterPosition(step, chainIndex, searchOrder, effectName)
    if (isStarterPosition && !newIsStarter) {
        return `Cannot replace starter effect '${formatValue(effectName)}' with non-starter effect '${newEffectName}'. ` +
            `The first effect in a chain must be a starting effect.`
    }
    if (!isStarterPosition && newIsStarter && isLegacy1x) {
        return `Cannot replace non-starter effect '${formatValue(effectName)}' with starter effect '${newEffectName}'. ` +
            `Starting effects can only appear at the beginning of a chain.`
    }
    return null
}

function rebuildReplacedStep(prevStep, {
    resolvedNewName,
    stepArgs,
    namespaceInfo,
    isStarterPosition,
    newIsStarter,
    isLegacy1x,
    specArgs,
    authoredCanonical,
    keepSourceCall = null,
    letCallMeta = null,
    keepUseSiteKeys = null,
    keepSourcePositionalParams = null
}) {
    const newStep = {}
    for (const key of ownArrayItems(Reflect.ownKeys(prevStep))) {
        if (typeof key === 'string' && STALE_REPLACED_STEP_FIELDS.has(key)) continue
        const descriptor = Object.getOwnPropertyDescriptor(prevStep, key)
        if (descriptor) Object.defineProperty(newStep, key, { __proto__: null, ...descriptor })
    }
    newStep.op = resolvedNewName
    newStep.args = stepArgs

    if (!isStarterPosition && newIsStarter && !isLegacy1x) {
        newStep.inlineStarter = true
        const authoredInputs = []
        for (const def of ownArrayItems(specArgs)) {
            if (authoredCanonical.has(def.name) &&
                (def.type === 'surface' || def.type === 'volume' || def.type === 'geometry')) {
                appendOwnArrayItem(authoredInputs, def.name)
            }
        }
        if (authoredInputs.length > 0) {
            newStep.authoredInputs = authoredInputs
        } else {
            delete newStep.authoredInputs
        }
    } else {
        delete newStep.inlineStarter
        delete newStep.authoredInputs
    }

    newStep.namespace = namespaceInfo ? { ...namespaceInfo } : null

    if (keepSourceCall) {
        Object.defineProperty(newStep, 'sourceCall', { __proto__: null, value: keepSourceCall })
    }
    if (keepUseSiteKeys && keepUseSiteKeys.size > 0) {
        const filterObj = (src) => {
            if (!src || typeof src !== 'object') return null
            const filtered = {}
            for (const { 0: k, 1: v } of ownArrayItems(Object.entries(src))) {
                if (keepUseSiteKeys.has(k)) defineOwnDataProp(filtered, k, v)
            }
            return Object.keys(filtered).length > 0 ? filtered : null
        }
        const keptArgSources = filterObj(prevStep.argSources)
        if (keptArgSources) newStep.argSources = keptArgSources
        const keptRandomSources = filterObj(prevStep.randomSources)
        if (keptRandomSources) newStep.randomSources = keptRandomSources
        const keptRawKwargs = filterObj(prevStep.rawKwargs)
        if (keptRawKwargs) newStep.rawKwargs = keptRawKwargs
        if (prevStep.sourceArgValues && typeof prevStep.sourceArgValues === 'object') {
            const keptSourceArgValues = {}
            for (const key of keepUseSiteKeys.values()) {
                if (Object.hasOwn(prevStep.sourceArgValues, key) && Object.hasOwn(stepArgs, key)) {
                    defineOwnDataProp(keptSourceArgValues, key, argValueKey(stepArgs[key]))
                }
            }
            if (Object.keys(keptSourceArgValues).length > 0) {
                Object.defineProperty(newStep, 'sourceArgValues', { __proto__: null, value: keptSourceArgValues })
            }
        }
    }
    if (keepSourcePositionalParams && keepSourcePositionalParams.size > 0) {
        Object.defineProperty(newStep, 'sourcePositionalParams', { __proto__: null, value: keepSourcePositionalParams })
    }
    if (letCallMeta) {
        Object.defineProperty(newStep, 'letCall', { __proto__: null, value: letCallMeta.name })
        Object.defineProperty(newStep, 'letCallOp', { __proto__: null, value: resolvedNewName })
        Object.defineProperty(newStep, 'letCallKeys', { __proto__: null, value: letCallMeta.keys })
        const letCallArgs = {}
        for (const { 0: key, 1: value } of ownArrayItems(Object.entries(stepArgs))) {
            defineOwnDataProp(letCallArgs, key, argValueKey(value))
        }
        Object.defineProperty(newStep, 'letCallArgs', { __proto__: null, value: letCallArgs })
        if (letCallMeta.idFromLet) Object.defineProperty(newStep, 'letCallIdFromLet', { __proto__: null, value: true })
        if (letCallMeta.drawOpFromLet) Object.defineProperty(newStep, 'letCallDrawOpFromLet', { __proto__: null, value: true })
        if (letCallMeta.letSkips) Object.defineProperty(newStep, 'letSkips', { __proto__: null, value: true })
    }

    return newStep
}

/**
 * Replace an effect at a specific step index in a compiled program.
 *
 * This function replaces an effect in a compiled DSL program with a new effect:
 * - Starter positions (chain start or inline surface producers) require a starter
 * - Non-starter positions allow inline starters on 2.x, and restrict to non-starters under `shaders 1*`
 * - Bound effects (`let` or `part`) update the declaration and all of its uses
 *   atomically, refusing the replacement if any use passes an argument that would
 *   be discarded or change positional binding.
 *
 * @param {object} compiled - Compiled program from compile()
 * @param {number} stepIndex - The temp index of the step to replace
 * @param {string} newEffectName - The name of the replacement effect
 * @param {object} [newArgs={}] - Optional arguments for the replacement effect
 * @param {object} [options={}] - Options
 * @param {Array<string>} [options.searchOrder] - Namespace search order (defaults to compiled.searchNamespaces)
 * @param {boolean} [options.preflight] - Opt-in: refuse mutation when the candidate's
 *   prediction finds hard issues (shader availability, unknown arguments, type
 *   mismatches, out-of-range values). Without it, behavior is unchanged and the
 *   prediction is returned as `prediction`.
 * @param {object} [options.manifest] - Shader manifest (effects/manifest.json shape) for backend-support prediction
 * @returns {object} { success, program?, prediction?, error? }
 *   - success: boolean indicating if replacement succeeded
 *   - program: the new compiled program (only if success)
 *   - prediction: preflight prediction of the candidate's compatibility dimensions
 *   - error: error message (only if !success)
 */
export function replaceEffect(compiled, stepIndex, newEffectName, newArgs = {}, options = {}) {
    const reads = new WeakMap()
    function read(obj, key) {
        if (Array.isArray(obj)) {
            if (typeof key !== 'number') return undefined
            key = String(key)
        } else if (!isRecord(obj)) return undefined
        let fields = reads.get(obj)
        if (fields?.has(key)) return fields.get(key)
        if (!Object.hasOwn(obj, key)) return undefined
        if (!fields) {
            fields = new Map()
            reads.set(obj, fields)
        }
        const value = obj[key]
        fields.set(key, value)
        return value
    }
    if (!Array.isArray(read(compiled, 'plans'))) {
        return { success: false, error: 'Invalid compiled program: missing plans' }
    }
    if (typeof newEffectName !== 'string' || newEffectName.trim() === '') {
        return { success: false, error: 'Invalid replacement effect name: expected a non-empty string' }
    }

    const optSearchOrder = ownProp(options, 'searchOrder')
    const optPreflight = ownProp(options, 'preflight')
    const optManifest = ownProp(options, 'manifest')
    const searchOrder = normalizeSearchOrder(optSearchOrder, ownProp(compiled, 'searchNamespaces'))

    // Find the step to replace
    const location = findStepByIndex(compiled, stepIndex, read)
    if (!location) {
        return { success: false, error: `Step with index ${formatValue(stepIndex)} not found` }
    }

    const { plan, chainIndex, step } = location
    const oldEffectName = read(step, 'op')

    // Builtin chain nodes (_write, _read, ...) are structural, not user effects.
    // Replacing one would corrupt the chain's output wiring.
    if (isBuiltinOp(oldEffectName)) {
        return {
            success: false,
            error: `Cannot replace builtin '${oldEffectName}': it is a structural chain node, not an effect.`
        }
    }

    // Check if new effect is a starter
    const newIsStarter = checkIsStarter(newEffectName, searchOrder)

    // Verify the new effect exists
    const newSpec = getEffectSpec(newEffectName, searchOrder)
    if (!newSpec) {
        return { success: false, error: `Effect '${newEffectName}' not found` }
    }

    // Enforce starter placement rules on the selected step
    const isLegacy1x = isLegacy1xProgram(compiled)
    const starterErr = validateStarterPlacement(step, chainIndex, newEffectName, newIsStarter, isLegacy1x, searchOrder, oldEffectName)
    if (starterErr) {
        return { success: false, error: starterErr }
    }

    // Get the resolved effect name (with namespace if needed) before building
    // args so registered parameter aliases resolve against the target effect.
    let resolvedNewName = newEffectName
    let effectNamespace = null

    if (newEffectName.includes('.')) {
        // Already namespaced - extract namespace
        const parts = newEffectName.split('.')
        effectNamespace = parts[0]
        // Verify it exists
        if (!Object.hasOwn(ops, newEffectName)) {
            return { success: false, error: `Effect '${newEffectName}' not found` }
        }
    } else {
        // Try to find the namespaced version
        for (const ns of ownArrayItems(searchOrder)) {
            if (typeof ns !== 'string') continue
            const namespacedName = `${ns}.${newEffectName}`
            if (Object.hasOwn(ops, namespacedName)) {
                resolvedNewName = namespacedName
                effectNamespace = ns
                break
            }
        }
        // If not found in search order, keep a directly registered bare op intact;
        // only fall back to scanning namespaced ops when no bare op is registered.
        if (!effectNamespace && !Object.hasOwn(ops, newEffectName)) {
            for (const opName of ownArrayItems(Object.keys(ops))) {
                if (opName.endsWith(`.${newEffectName}`)) {
                    resolvedNewName = opName
                    effectNamespace = opName.split('.')[0]
                    break
                }
            }
        }
    }

    // Preflight prediction of the candidate's compatibility dimensions
    // (availability, arguments, types, ranges, passes, outputs, sampler
    // topology, backend support) BEFORE any mutation, using the resolved
    // namespaced effect name.
    const newInstance = getEffectInstance(resolvedNewName)
    const prediction = predictReplacement(
        resolvedNewName,
        newSpec,
        newArgs,
        getEffectInstance(oldEffectName),
        optManifest === undefined ? {} : { manifest: optManifest }
    )
    if (optPreflight === true && prediction.issues.length > 0) {
        const messages = mapOwnArray(prediction.issues, issue => issue.message)
        return {
            success: false,
            error: `Replacement preflight failed: ${joinOwnArray(messages, '; ')}`,
            prediction
        }
    }

    // Build canonicalized providedArgs and full finalArgs (defaults + providedArgs)
    const specArgs = copyOwnArray(newSpec.args)
    const aliases = aliasMapFor(resolvedNewName)
    const providedArgs = isRecord(newArgs) ? newArgs : {}
    const roundArgValue = (value) => {
        if (typeof value === 'number' && !Number.isInteger(value)) {
            return Math.round(value * 1000) / 1000
        }
        if (Array.isArray(value)) {
            return copyOwnArray(value)
        }
        return value
    }

    const canonicalProvided = {}
    for (const { 0: key, 1: value } of ownArrayItems(Object.entries(providedArgs))) {
        const canonical = Object.hasOwn(aliases, key) ? aliases[key] : null
        if (!canonical || Object.hasOwn(providedArgs, canonical)) continue
        defineOwnDataProp(canonicalProvided, canonical, roundArgValue(value))
    }
    for (const { 0: key, 1: value } of ownArrayItems(Object.entries(providedArgs))) {
        if (Object.hasOwn(aliases, key)) continue
        defineOwnDataProp(canonicalProvided, key, roundArgValue(value))
    }

    const finalArgs = {}
    for (const def of ownArrayItems(specArgs)) {
        if (def && typeof def.name === 'string' && def.default !== undefined) {
            defineOwnDataProp(finalArgs, def.name, Array.isArray(def.default) ? copyOwnArray(def.default) : def.default)
        }
    }
    for (const { 0: key, 1: value } of ownArrayItems(Object.entries(canonicalProvided))) {
        defineOwnDataProp(finalArgs, key, Array.isArray(value) ? copyOwnArray(value) : value)
    }

    const bareNewName = effectNamespace ? resolvedNewName.slice(effectNamespace.length + 1) : resolvedNewName
    const oldSpec = getEffectSpec(oldEffectName, searchOrder)
    const oldAliases = aliasMapFor(oldEffectName)
    const acceptedNewArgs = collectAcceptedArgNames(newSpec, newInstance, aliases)

    // Determine whether this step is owned by a `let`, a `part`, or a structured source statement.
    const target = resolveReplacementTarget(compiled, location, read)

    // Pre-validate all uses of a bound declaration BEFORE cloning/mutating anything.
    const letStepUpdates = []
    let partStepUpdates = []
    let partPreservedAstKwargs = null
    let partPreservedAstArgs = []
    const partPreservedParamNames = new Set()

    if (target.kind === 'let') {
        const { decl, scope, callNode, chainOffset, isIdentAlias } = target
        const declName = decl.name
        const isChainProducer = Boolean(target.isProducerChain)

        // Collect all compiled steps governed by this declaration (and any direct
        // downstream let aliases `let b = declName(...)` when decl is a single call).
        const governedLetNames = new Set(ownArrayItems([declName]))
        const downstreamByName = new Map()
        const downstreamCallNodes = []
        if (!isChainProducer && scope.kind === 'top') {
            for (const v of ownArrayItems(compiled.vars)) {
                if (!v || typeof v !== 'object' || v === decl) continue
                const vPlan = v.planIndex ?? 0
                if (!isTopPlanInScope(vPlan, scope)) continue
                if (v.expr?.type === 'Call' && governedLetNames.has(v.expr.name)) {
                    const parentName = v.expr.name
                    const entry = {
                        name: v.name,
                        parentName,
                        useCall: v.expr,
                        useLabel: `let '${v.name}' calling '${v.expr.name}(...)'${formatLocSuffix(v.expr)}`
                    }
                    downstreamByName.set(v.name, entry)
                    appendOwnArrayItem(downstreamCallNodes, entry)
                    governedLetNames.add(v.name)
                }
            }
        }

        const stepInDeclScope = (topIdx, s) => {
            const sPart = owningPart(compiled, s.sourceCall)
            if (scope.kind === 'part') return sPart === scope.part && s.op === oldEffectName
            if (sPart && partHasLocalVar(sPart, declName)) return false
            return isTopPlanInScope(topIdx, scope)
        }

        const seenSteps = new Set()
        // Direct calls (`letCall` or Ident-alias calls)
        if (!isChainProducer) {
            visitCompiledSteps(compiled.plans, ({ plan, topPlanIndex: topIdx, chainIndex: cIdx, step: s }) => {
                if (seenSteps.has(s) || s.builtin) return
                const isDirectLetCall = s.letCall && governedLetNames.has(s.letCall)
                const isAliasCall = isIdentAlias && !s.letCall && s.sourceCall?.type === 'Call' && governedLetNames.has(s.sourceCall.name)
                if (!isDirectLetCall && !isAliasCall) return
                if (!stepInDeclScope(topIdx, s)) return
                seenSteps.add(s)
                appendOwnArrayItem(letStepUpdates, { plan, topPlanIndex: topIdx, chainIndex: cIdx, step: s, mode: isDirectLetCall ? 'letCall' : 'identAlias' })
            })
        }

        // Inline surface producers referencing `sourceLet`
        visitCompiledSteps(compiled.plans, ({ plan, topPlanIndex: topIdx, step: consumer }) => {
            if (!consumer.args) return
            for (const argVal of ownArrayItems(Object.values(consumer.args))) {
                if (argVal?.kind !== 'temp' || typeof argVal.sourceLet !== 'string') continue
                if (!governedLetNames.has(argVal.sourceLet)) continue
                const consumerPart = owningPart(compiled, consumer.sourceCall)
                if (scope.kind === 'part') {
                    if (consumerPart !== scope.part) continue
                } else {
                    if (consumerPart && partHasLocalVar(consumerPart, argVal.sourceLet)) continue
                    if (!isTopPlanInScope(topIdx, scope)) continue
                }
                const producerChain = findProducerChainInPlan(plan, argVal.index)
                if (!producerChain) continue
                const entryIdx = isChainProducer ? chainOffset : 0
                const entry = producerChain[entryIdx]
                if (!entry || seenSteps.has(entry.step) || entry.step.builtin || isBuiltinOp(entry.step.op)) continue
                seenSteps.add(entry.step)
                appendOwnArrayItem(letStepUpdates, {
                    plan,
                    topPlanIndex: topIdx,
                    chainIndex: entry.chainIndex,
                    step: entry.step,
                    mode: 'producer'
                })
            }
        })

        // Validate starter placement across EVERY governed compiled step
        for (const item of ownArrayItems(letStepUpdates)) {
            const err = validateStarterPlacement(item.step, item.chainIndex, newEffectName, newIsStarter, isLegacy1x, searchOrder)
            if (err) {
                return { success: false, error: err, prediction }
            }
        }

        // Validate use-site arguments on every call site (compiled steps, downstream lets,
        // and any untaken branch Call nodes in plan.source / parts).
        if (!isChainProducer) {
            const oldDeclPosArgs = (callNode?.type === 'Call' && Array.isArray(callNode.args)) ? callNode.args : []
            const oldDeclKwargs = (callNode?.type === 'Call' && callNode.kwargs) ? callNode.kwargs : {}
            const downstreamChainFor = (name) => {
                const chain = []
                let cur = name
                const guard = new Set()
                while (downstreamByName.has(cur) && !guard.has(cur)) {
                    guard.add(cur)
                    const entry = downstreamByName.get(cur)
                    appendOwnArrayItem(chain, entry)
                    cur = entry.parentName
                }
                return reverseChain(chain)
            }
            const declContextFor = (calledName) => {
                const dsChain = downstreamChainFor(calledName)
                const oldPos = copyOwnArray(oldDeclPosArgs)
                const oldKw = { ...oldDeclKwargs }
                const newPos = []
                const newKw = { ...canonicalProvided }
                for (const ds of ownArrayItems(dsChain)) {
                    if (Array.isArray(ds.useCall.args)) {
                        for (const arg of ownArrayItems(ds.useCall.args)) appendOwnArrayItem(oldPos, arg)
                        for (const arg of ownArrayItems(ds.useCall.args)) appendOwnArrayItem(newPos, arg)
                    }
                    if (ds.useCall.kwargs) {
                        for (const { 0: k, 1: v } of ownArrayItems(Object.entries(ds.useCall.kwargs))) defineOwnDataProp(oldKw, k, v)
                        for (const { 0: k, 1: v } of ownArrayItems(Object.entries(canonicalizeKwargsMap(ds.useCall.kwargs, aliases)))) {
                            defineOwnDataProp(newKw, k, v)
                        }
                    }
                }
                return { oldPos, oldKw, newPos, newKw, dsChain }
            }

            const validatedByCall = new Map()
            const validateCallSite = (useCall, useLabel) => {
                if (validatedByCall.has(useCall)) return validatedByCall.get(useCall)
                const ctx = declContextFor(useCall.name)
                const useKwargs = useCall.kwargs || {}
                const usePosArgs = useCall.args || []
                const preservedKwargKeys = []
                const preservedPosMap = new Map()

                for (const key of ownArrayItems(Object.keys(useKwargs))) {
                    if (META_KWARG_NAMES.has(key)) {
                        appendOwnArrayItem(preservedKwargKeys, key)
                        continue
                    }
                    if (!acceptedNewArgs.has(key)) {
                        return {
                            error: `Cannot replace '${declName}' with '${resolvedNewName}': ${useLabel} passes unknown argument '${key}'.`
                        }
                    }
                    const canonicalKey = Object.hasOwn(aliases, key) ? aliases[key] : key
                    appendOwnArrayItem(preservedKwargKeys, canonicalKey)
                }

                if (usePosArgs.length > 0) {
                    const oldPosBinding = bindPositionalArgNames(
                        oldSpec?.args || [], ctx.oldPos, ctx.oldKw, usePosArgs, useKwargs, oldAliases
                    )
                    const newPosBinding = bindPositionalArgNames(
                        specArgs, ctx.newPos, ctx.newKw, usePosArgs, useKwargs, aliases
                    )
                    for (let j = 0, count = safeArrayLength(usePosArgs); j < count; j++) {
                        if (!Object.hasOwn(usePosArgs, j)) continue
                        const oldParams = oldPosBinding.get(j) || []
                        const newParams = newPosBinding.get(j) || []
                        const argPreview = formatAstArgPreview(usePosArgs[j])
                        if (newParams.length === 0) {
                            return {
                                error: `Cannot replace '${declName}' with '${resolvedNewName}': ${useLabel} passes positional argument ${j + 1} (${argPreview}), which would be discarded on '${resolvedNewName}'.`
                            }
                        }
                        const sameBinding = sameNames(oldParams, newParams)
                        if (!sameBinding) {
                            const oldDesc = oldParams.length > 0 ? `'${joinOwnArray(oldParams, ', ')}'` : 'no parameter'
                            const newDesc = `'${joinOwnArray(newParams, ', ')}'`
                            return {
                                error: `Cannot replace '${declName}' with '${resolvedNewName}': ${useLabel} passes positional argument ${j + 1} (${argPreview}), which bound ${oldDesc} on '${oldEffectName}' and would bind ${newDesc} on '${resolvedNewName}'.`
                            }
                        }
                        preservedPosMap.set(j, newParams)
                    }
                }

                const result = { preservedKwargKeys, preservedPosMap, dsChain: ctx.dsChain }
                validatedByCall.set(useCall, result)
                return result
            }

            // Validate downstream let declarations in source order before their uses.
            for (const ds of ownArrayItems(downstreamCallNodes)) {
                const res = validateCallSite(ds.useCall, ds.useLabel)
                if (res.error) return { success: false, error: res.error, prediction }
            ds.preservedPosMap = res.preservedPosMap
        }

            for (const item of ownArrayItems(letStepUpdates)) {
                if (item.mode === 'producer') continue
                const useCall = item.step.sourceCall
                if (useCall?.type === 'Call') {
                    const useLabel = `use '${useCall.name}(...)'${formatLocSuffix(useCall)} (step ${item.step.temp})`
                    const res = validateCallSite(useCall, useLabel)
                    if (res.error) return { success: false, error: res.error, prediction }
                    item.preservedKwargKeys = res.preservedKwargKeys
                    item.preservedPosMap = res.preservedPosMap
                    item.dsChain = res.dsChain
                }
            }

            // Also scan AST calls in plan.source / parts for untaken branches (e.g. maybe(0))
            const extraAstCalls = []
            if (scope.kind === 'part') {
                collectAstCalls(scope.part.body, extraAstCalls)
            } else {
                const planList = Array.isArray(compiled.planOrder) ? compiled.planOrder : compiled.plans
                for (let pi = 0, count = safeArrayLength(planList); pi < count; pi++) {
                    if (!Object.hasOwn(planList, pi)) continue
                    if (!isTopPlanInScope(pi, scope)) continue
                    if (planList[pi]?.source) collectAstCalls(planList[pi].source, extraAstCalls)
                }
                for (const part of ownArrayItems(compiled.parts)) {
                    if (partHasLocalVar(part, declName)) continue
                    if (!isTopPlanInScope(part.planIndex ?? 0, scope)) continue
                    collectAstCalls(part.body, extraAstCalls)
                }
            }
            for (const astCall of ownArrayItems(extraAstCalls)) {
                if (astCall === callNode || validatedByCall.has(astCall)) continue
                if (astCall.type === 'Call' && governedLetNames.has(astCall.name)) {
                    const res = validateCallSite(astCall, `use '${astCall.name}(...)'${formatLocSuffix(astCall)}`)
                    if (res.error) return { success: false, error: res.error, prediction }
                }
            }
        }
    } else if (target.kind === 'part') {
        const { part, callNode } = target
        visitCompiledSteps(compiled.plans, ({ plan, topPlanIndex: topIdx, chainIndex: cIdx, step: s }) => {
            if (!s.builtin && s.sourceCall === callNode) {
                appendOwnArrayItem(partStepUpdates, { plan, topPlanIndex: topIdx, chainIndex: cIdx, step: s })
            }
        })
        for (const item of ownArrayItems(partStepUpdates)) {
            const err = validateStarterPlacement(item.step, item.chainIndex, newEffectName, newIsStarter, isLegacy1x, searchOrder)
            if (err) {
                return { success: false, error: err, prediction }
            }
        }

        // Check whether any `use(part.name, param: ...)` supplies a part let that is
        // consumed solely by this replaced call.
        const partUses = collectUsesForPart(compiled, part.name)
        const passedPartArgs = new Map()
        for (const useNode of ownArrayItems(partUses)) {
            for (const key of ownArrayItems(Object.keys(useNode.kwargs || {}))) {
                if (META_KWARG_NAMES.has(key)) continue
                if (!passedPartArgs.has(key)) passedPartArgs.set(key, [])
                appendOwnArrayItem(passedPartArgs.get(key), useNode)
            }
        }

        if (passedPartArgs.size > 0) {
            // Find identifiers referenced elsewhere in the part body (outside `callNode`,
            // including other let initializers so indirect uses like `let b = a + 1` count).
            const usedElsewhere = new Set()
            for (const item of ownArrayItems(part.body)) {
                if (item?.type === 'VarAssign') {
                    collectIdentNames(item.expr, usedElsewhere, callNode)
                } else {
                    collectIdentNames(item, usedElsewhere, callNode)
                }
            }

            const preservedAstKwargs = {}
            for (const { 0: key, 1: valNode } of ownArrayItems(Object.entries(callNode.kwargs || {}))) {
                if (META_KWARG_NAMES.has(key)) continue
                const refs = new Set()
                collectIdentNames(valNode, refs)
                const exclusivePartArgs = matchingNames(refs, r => passedPartArgs.has(r) && !usedElsewhere.has(r))
                if (exclusivePartArgs.length === 0) continue

                const argName = exclusivePartArgs[0]
                const firstUse = passedPartArgs.get(argName)[0]
                const useLabel = `use(${part.name}, ${argName}: ...)${formatLocSuffix(firstUse)}`
                const canonicalKey = Object.hasOwn(aliases, key) ? aliases[key] : key

                if (Object.hasOwn(canonicalProvided, canonicalKey)) {
                    return {
                        success: false,
                        error: `Cannot replace '${oldEffectName}' in part '${part.name}' with '${resolvedNewName}': ${useLabel} passes argument '${argName}' for '${key}', which would be discarded.`,
                        prediction
                    }
                }
                if (!acceptedNewArgs.has(key)) {
                    return {
                        success: false,
                        error: `Cannot replace '${oldEffectName}' in part '${part.name}' with '${resolvedNewName}': ${useLabel} passes argument '${argName}' for '${key}', which '${resolvedNewName}' does not accept.`,
                        prediction
                    }
                }
                defineOwnDataProp(preservedAstKwargs, canonicalKey, valNode)
                partPreservedParamNames.add(canonicalKey)
            }

            const callPosArgs = callNode.args || []
            if (callPosArgs.length > 0) {
                const oldPosBinding = bindPositionalArgNames(
                    oldSpec?.args || [], [], {}, callPosArgs, callNode.kwargs || {}, oldAliases
                )
                const newPosBinding = bindPositionalArgNames(
                    specArgs, [], {}, callPosArgs, { ...preservedAstKwargs, ...canonicalProvided }, aliases
                )
                let needKeepPosArgs = false
                for (let j = 0, count = safeArrayLength(callPosArgs); j < count; j++) {
                    if (!Object.hasOwn(callPosArgs, j)) continue
                    const refs = new Set()
                    collectIdentNames(callPosArgs[j], refs)
                    const exclusivePartArgs = matchingNames(refs, r => passedPartArgs.has(r) && !usedElsewhere.has(r))
                    if (exclusivePartArgs.length === 0) continue

                    const argName = exclusivePartArgs[0]
                    const firstUse = passedPartArgs.get(argName)[0]
                    const useLabel = `use(${part.name}, ${argName}: ...)${formatLocSuffix(firstUse)}`
                    const oldParams = oldPosBinding.get(j) || []
                    const newParams = newPosBinding.get(j) || []
                    const sameBinding = newParams.length > 0 && sameNames(oldParams, newParams)
                    if (!sameBinding) {
                        const oldDesc = oldParams.length > 0 ? `'${joinOwnArray(oldParams, ', ')}'` : 'no parameter'
                        const newDesc = newParams.length > 0 ? `'${joinOwnArray(newParams, ', ')}'` : 'no parameter'
                        return {
                            success: false,
                            error: `Cannot replace '${oldEffectName}' in part '${part.name}' with '${resolvedNewName}': ${useLabel} passes argument '${argName}' bound positionally to ${oldDesc} on '${oldEffectName}', which would bind ${newDesc} on '${resolvedNewName}'.`,
                            prediction
                        }
                    }
                    needKeepPosArgs = true
                    for (const p of ownArrayItems(newParams)) partPreservedParamNames.add(p)
                }
                if (needKeepPosArgs) {
                    partPreservedAstArgs = mapOwnArray(callPosArgs, a => deepClone(a))
                }
            }

            if (Object.keys(preservedAstKwargs).length > 0) {
                partPreservedAstKwargs = preservedAstKwargs
            }
        }
    }

    // All checks passed: clone the program for immutability, keeping a WeakMap so
    // every original AST node and step maps directly to its clone in newProgram.
    const clones = new WeakMap()
    const newProgram = deepClone(compiled, clones, reads)

    // Ensure the namespace is in searchNamespaces so unparser can strip it
    if (effectNamespace) {
        const namespaces = Array.isArray(newProgram.searchNamespaces) ? newProgram.searchNamespaces : []
        if (!someOwnItem(namespaces, item => item === effectNamespace)) {
            newProgram.searchNamespaces = combineArrays(namespaces, [effectNamespace])
        } else if (!Array.isArray(newProgram.searchNamespaces)) {
            newProgram.searchNamespaces = namespaces
        }
    }
    const effectiveSearchNamespaces = Array.isArray(newProgram.searchNamespaces) ? newProgram.searchNamespaces : []
    const namespaceInfo = computeNamespaceInfo(effectNamespace, resolvedNewName, effectiveSearchNamespaces)
    const authoredCanonicalBase = new Set(ownArrayItems(Object.keys(canonicalProvided)))
    // _id is a string literal even when its spelling is a valid identifier.
    const astSpecArgs = !isLegacy1x && Object.hasOwn(canonicalProvided, '_id')
        ? combineArrays(specArgs, [{ name: '_id', type: 'string' }])
        : specArgs

    // A numeric color supplied by the host is a vector. Hex would quantize
    // its components and add a fourth channel to a three-channel value.
    const colorVectors = {}
    for (const def of ownArrayItems(astSpecArgs)) {
        if (isLegacy1x || def?.type !== 'color') continue
        const color = ownProp(canonicalProvided, def.name)
        if (!isFiniteNumberArray(color, 3, 4)) continue
        defineOwnDataProp(colorVectors, def.name, {
            type: 'Call',
            name: `vec${color.length}`,
            args: mapOwnArray(color, value => ({ type: 'Number', value }))
        })
    }
    const hasColorVector = Object.keys(colorVectors).length > 0
    const astKwargs = target.kind === 'step' && !hasColorVector ? null : buildCallAstKwargs(
        hasColorVector ? { ...canonicalProvided, ...colorVectors } : canonicalProvided, astSpecArgs, partPreservedAstKwargs
    )

    if (target.kind === 'let') {
        const clonedDecl = clones.get(target.decl)
        if (target.isIdentAlias) {
            if (Object.keys(astKwargs).length === 0 && !namespaceInfo?.fromOverride) {
                clonedDecl.expr = { type: 'Ident', name: bareNewName }
            } else {
                const callExpr = { type: 'Call', name: bareNewName, args: [] }
                applyAstCallUpdate(callExpr, bareNewName, [], astKwargs, namespaceInfo)
                clonedDecl.expr = callExpr
            }
        } else {
            const clonedCallNode = clones.get(target.callNode)
            applyAstCallUpdate(clonedCallNode, bareNewName, [], astKwargs, namespaceInfo)
        }

        for (const item of ownArrayItems(letStepUpdates)) {
            const clonedPlan = clones.get(item.plan)
            const prevStep = clonedPlan.chain[item.chainIndex]
            const stepArgs = deepClone(finalArgs)
            const stepAuthored = copySet(authoredCanonicalBase)
            const keepUseSiteKeys = new Set()
            let keepPosMap = null

            if (item.mode !== 'producer') {
                // Overlay any compatible arguments contributed by intermediate downstream
                // lets (e.g. `let b = a(octaves: 3); b()`) before overlaying this use site's
                // own arguments. Intermediate args stay in `b`'s declaration, not `letCallKeys`.
                for (const ds of ownArrayItems(item.dsChain)) {
                    for (const names of ds.preservedPosMap.values()) {
                        for (const name of ownArrayItems(names)) {
                            if (Object.hasOwn(prevStep.args || {}, name)) {
                                defineOwnDataProp(stepArgs, name, deepClone(prevStep.args[name]))
                            }
                            stepAuthored.add(name)
                        }
                    }
                    for (const rawKey of ownArrayItems(Object.keys(ds.useCall?.kwargs || {}))) {
                        if (META_KWARG_NAMES.has(rawKey)) {
                            if (Object.hasOwn(prevStep.args || {}, rawKey)) {
                                defineOwnDataProp(stepArgs, rawKey, deepClone(prevStep.args[rawKey]))
                            }
                            continue
                        }
                        const oldCanon = Object.hasOwn(oldAliases, rawKey) ? oldAliases[rawKey] : rawKey
                        const newCanon = Object.hasOwn(aliases, rawKey) ? aliases[rawKey] : rawKey
                        if (Object.hasOwn(prevStep.args || {}, oldCanon)) {
                            defineOwnDataProp(stepArgs, newCanon, deepClone(prevStep.args[oldCanon]))
                        }
                        stepAuthored.add(newCanon)
                    }
                }
                const useCall = item.step.sourceCall
                for (const rawKey of ownArrayItems(Object.keys(useCall?.kwargs || {}))) {
                    if (META_KWARG_NAMES.has(rawKey)) {
                        if (Object.hasOwn(prevStep.args || {}, rawKey)) {
                            defineOwnDataProp(stepArgs, rawKey, deepClone(prevStep.args[rawKey]))
                        }
                        keepUseSiteKeys.add(rawKey)
                        continue
                    }
                    const oldCanon = Object.hasOwn(oldAliases, rawKey) ? oldAliases[rawKey] : rawKey
                    const newCanon = Object.hasOwn(aliases, rawKey) ? aliases[rawKey] : rawKey
                    if (Object.hasOwn(prevStep.args || {}, oldCanon)) {
                        defineOwnDataProp(stepArgs, newCanon, deepClone(prevStep.args[oldCanon]))
                    }
                    stepAuthored.add(newCanon)
                    keepUseSiteKeys.add(newCanon)
                }
                if (item.preservedPosMap && item.preservedPosMap.size > 0) {
                    keepPosMap = new Map()
                    for (const { 0: posIdx, 1: paramNames } of item.preservedPosMap.entries()) {
                        keepPosMap.set(posIdx, copyOwnArray(paramNames))
                        for (const paramName of ownArrayItems(paramNames)) {
                            if (Object.hasOwn(prevStep.args || {}, paramName)) {
                                defineOwnDataProp(stepArgs, paramName, deepClone(prevStep.args[paramName]))
                            }
                            stepAuthored.add(paramName)
                            keepUseSiteKeys.add(paramName)
                        }
                    }
                }
            }

            const letCallMeta = item.mode === 'letCall' || (item.mode === 'identAlias' && hasColorVector)
                ? {
                    name: prevStep.letCall ?? prevStep.sourceCall.name,
                    keys: matchingNames(keepUseSiteKeys, k => !k.startsWith('_')),
                    idFromLet: Object.hasOwn(canonicalProvided, '_id') && !Object.hasOwn(item.step.sourceCall?.kwargs || {}, '_id'),
                    drawOpFromLet: Object.hasOwn(canonicalProvided, '_drawOp') && !Object.hasOwn(item.step.sourceCall?.kwargs || {}, '_drawOp'),
                    letSkips: canonicalProvided._skip === true
                }
                : null

            clonedPlan.chain[item.chainIndex] = rebuildReplacedStep(prevStep, {
                resolvedNewName,
                stepArgs,
                namespaceInfo,
                isStarterPosition: isStepStarterPosition(item.step, item.chainIndex, searchOrder),
                newIsStarter,
                isLegacy1x,
                specArgs,
                authoredCanonical: stepAuthored,
                keepSourceCall: item.mode !== 'producer' ? prevStep.sourceCall : (hasColorVector ? clones.get(target.callNode) : null),
                letCallMeta,
                keepUseSiteKeys,
                keepSourcePositionalParams: keepPosMap
            })
        }

        return { success: true, program: newProgram, prediction }
    }

    if (target.kind === 'part') {
        const clonedCallNode = clones.get(target.callNode)
        applyAstCallUpdate(clonedCallNode, bareNewName, partPreservedAstArgs, astKwargs, namespaceInfo)

        for (const item of ownArrayItems(partStepUpdates)) {
            const clonedPlan = clones.get(item.plan)
            const prevStep = clonedPlan.chain[item.chainIndex]
            const stepArgs = deepClone(finalArgs)
            const stepAuthored = copySet(authoredCanonicalBase)
            const keepUseSiteKeys = new Set()

            for (const paramName of partPreservedParamNames.values()) {
                if (Object.hasOwn(prevStep.args || {}, paramName)) {
                    defineOwnDataProp(stepArgs, paramName, deepClone(prevStep.args[paramName]))
                }
                stepAuthored.add(paramName)
                keepUseSiteKeys.add(paramName)
            }

            clonedPlan.chain[item.chainIndex] = rebuildReplacedStep(prevStep, {
                resolvedNewName,
                stepArgs,
                namespaceInfo,
                isStarterPosition: isStepStarterPosition(item.step, item.chainIndex, searchOrder),
                newIsStarter,
                isLegacy1x,
                specArgs,
                authoredCanonical: stepAuthored,
                keepSourceCall: clonedCallNode,
                keepUseSiteKeys
            })
        }

        return { success: true, program: newProgram, prediction }
    }

    const clonedPlan = clones.get(plan)
    if (target.kind === 'sourceCall') {
        const clonedCallNode = clones.get(target.callNode)
        applyAstCallUpdate(clonedCallNode, bareNewName, [], astKwargs, namespaceInfo)

        const prevStep = clonedPlan.chain[chainIndex]
        clonedPlan.chain[chainIndex] = rebuildReplacedStep(prevStep, {
            resolvedNewName,
            stepArgs: finalArgs,
            namespaceInfo,
            isStarterPosition: isStepStarterPosition(step, chainIndex, searchOrder, oldEffectName),
            newIsStarter,
            isLegacy1x,
            specArgs,
            authoredCanonical: authoredCanonicalBase,
            keepSourceCall: clonedCallNode
        })

        return { success: true, program: newProgram, prediction }
    }

    // Plain steps have no declaration to carry the new vector expression.
    const sourceCall = hasColorVector ? { type: 'Call' } : null
    if (sourceCall) applyAstCallUpdate(sourceCall, bareNewName, [], astKwargs, namespaceInfo)
    const prevStep = clonedPlan.chain[chainIndex]
    clonedPlan.chain[chainIndex] = rebuildReplacedStep(prevStep, {
        resolvedNewName,
        stepArgs: finalArgs,
        namespaceInfo,
        isStarterPosition: isStepStarterPosition(step, chainIndex, searchOrder, oldEffectName),
        newIsStarter,
        isLegacy1x,
        specArgs,
        authoredCanonical: authoredCanonicalBase,
        keepSourceCall: sourceCall
    })

    return { success: true, program: newProgram, prediction }
}

/**
 * List all steps in a compiled program with their metadata.
 *
 * Useful for understanding the structure of a program before calling replaceEffect.
 *
 * Returns every member of `plan.chain`, including compiler-emitted builtins such
 * as the terminal `_write`. Use `kind` to tell them apart: builtins report
 * `kind: 'builtin'` and are never replaceable.
 *
 * @param {object} compiled - Compiled program from compile()
 * @param {object} [options={}] - Options
 * @param {Array<string>} [options.searchOrder] - Namespace search order
 * @returns {Array<object>} Array of step info objects
 */
export function listSteps(compiled, options = {}) {
    const plans = ownProp(compiled, 'plans')
    if (!isRecord(compiled) || !Array.isArray(plans)) return []

    const searchOrder = normalizeSearchOrder(ownProp(options, 'searchOrder'), ownProp(compiled, 'searchNamespaces'))
    const allowInlineStarters = !isLegacy1xProgram(compiled)
    const steps = []

    visitCompiledSteps(plans, ({ topPlanIndex: planIndex, chainIndex, step }) => {
        if (!Object.hasOwn(step, 'op') && !Object.hasOwn(step, 'temp')) return
        const effectName = ownProp(step, 'op')
        const isStarter = checkIsStarter(effectName, searchOrder)
        const builtin = isBuiltinOp(effectName)
        const isStarterPosition = chainIndex === 0 || (isStarter && ownProp(step, 'from') == null)

        appendOwnArrayItem(steps, {
            stepIndex: ownProp(step, 'temp'),
            planIndex,
            chainIndex,
            effectName,
            kind: builtin ? 'builtin' : 'effect',
            isStarter,
            isStarterPosition,
            canReplaceWithStarter: !builtin && (isStarterPosition || allowInlineStarters),
            canReplaceWithNonStarter: !builtin && !isStarterPosition,
            args: ownProp(step, 'args') || {}
        })
    })

    return steps
}

/**
 * Get compatible replacement effects for a given step.
 *
 * Returns a list of effect names that can legally replace the effect at the given step.
 *
 * Each result also carries a `predictions` map keyed by effect name, predicting
 * the candidate's availability, arguments, types, ranges, passes, outputs,
 * sampler topology, and backend support before mutation. Listing-time
 * predictions use empty arguments, so "requires arguments" never blocks:
 * missing no-default arguments are reported informatively and only
 * availability/unknown-argument/type/range findings are hard issues. With the
 * explicit `preflight: true` opt-in, candidates whose prediction found hard
 * issues are moved out of `compatible` into `blocked` with the reasons attached.
 *
 * @param {object} compiled - Compiled program from compile()
 * @param {number} stepIndex - The temp index of the step
 * @param {object} [options={}] - Options
 * @param {Array<string>} [options.searchOrder] - Namespace search order
 * @param {boolean} [options.preflight] - Opt-in strict filtering of candidates with predicted issues
 * @param {object} [options.manifest] - Shader manifest (effects/manifest.json shape) for backend-support prediction
 * @returns {object} { success, compatible?, incompatible?, blocked?, predictions?, error? }
 */
export function getCompatibleReplacements(compiled, stepIndex, options = {}) {
    if (!isRecord(compiled) || !Array.isArray(ownProp(compiled, 'plans'))) {
        return { success: false, error: 'Invalid compiled program: missing plans' }
    }

    const optSearchOrder = ownProp(options, 'searchOrder')
    const optPreflight = ownProp(options, 'preflight')
    const optManifest = ownProp(options, 'manifest')
    const searchOrder = normalizeSearchOrder(optSearchOrder, ownProp(compiled, 'searchNamespaces'))

    const location = findStepByIndex(compiled, stepIndex)
    if (!location) {
        return { success: false, error: `Step with index ${formatValue(stepIndex)} not found` }
    }

    const { chainIndex, step } = location

    const effectName = ownProp(step, 'op')
    if (isBuiltinOp(effectName)) {
        return {
            success: false,
            error: `Cannot replace builtin '${effectName}': it is a structural chain node, not an effect.`
        }
    }

    const currentIsStarter = checkIsStarter(effectName, searchOrder)
    const isStarterPosition = chainIndex === 0 || (currentIsStarter && ownProp(step, 'from') == null)
    const allowInlineStarters = !isLegacy1xProgram(compiled)
    const oldInstance = getEffectInstance(effectName)

    // Collect all registered ops
    const starters = []
    const nonStarters = []
    const predictions = {}

    const predictOptions = optManifest === undefined ? {} : { manifest: optManifest }
    for (const opName of ownArrayItems(Object.keys(ops))) {
        const isStarter = checkIsStarter(opName, searchOrder)
        defineOwnDataProp(predictions, opName, predictReplacement(
            opName,
            ops[opName],
            {},
            oldInstance,
            predictOptions
        ))
        if (isStarter) {
            appendOwnArrayItem(starters, opName)
        } else {
            appendOwnArrayItem(nonStarters, opName)
        }
    }

    if (optPreflight === true) {
        // Opt-in: move candidates whose prediction found hard issues out of
        // the compatible list, with the reason attached.
        const blocked = []
        const filterIssues = (names) => {
            const ok = []
            for (const name of ownArrayItems(names)) {
                if (predictions[name].issues.length > 0) {
                    appendOwnArrayItem(blocked, { effect: name, issues: predictions[name].issues })
                } else {
                    appendOwnArrayItem(ok, name)
                }
            }
            return ok
        }
        if (isStarterPosition) {
            return {
                success: true,
                compatible: filterIssues(starters),
                incompatible: nonStarters,
                blocked,
                predictions
            }
        }
        if (allowInlineStarters) {
            return {
                success: true,
                compatible: filterIssues(combineArrays(nonStarters, starters)),
                incompatible: [],
                blocked,
                predictions
            }
        }
        return {
            success: true,
            compatible: filterIssues(nonStarters),
            incompatible: starters,
            blocked,
            predictions
        }
    }

    // Default classification, plus per-candidate predictions so callers can
    // inspect availability, arguments, types, ranges, passes, outputs, sampler
    // topology, and backend support before mutating.
    if (isStarterPosition) {
        return { success: true, compatible: starters, incompatible: nonStarters, predictions }
    } else if (allowInlineStarters) {
        return { success: true, compatible: combineArrays(nonStarters, starters), incompatible: [], predictions }
    } else {
        return { success: true, compatible: nonStarters, incompatible: starters, predictions }
    }
}
