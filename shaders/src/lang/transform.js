/**
 * DSL Transform - Functions for transforming compiled programs.
 *
 * Provides utilities for modifying compiled DSL programs programmatically,
 * such as replacing effects within chains.
 */

import { isStarterOp } from './validator.js'
import { ops } from './ops.js'
import { getEffect, getAllEffects } from '../runtime/registry.js'
import { getParamAliases } from './paramAliases.js'

/**
 * Deep clone a compiled program structure
 * @param {object} obj - Object to clone
 * @returns {object} Cloned object
 */
function deepClone(obj, clones = new WeakMap()) {
    if (obj === null || typeof obj !== 'object') {
        return obj
    }
    if (clones.has(obj)) return clones.get(obj)
    if (obj instanceof Map) {
        const cloned = new Map()
        clones.set(obj, cloned)
        for (const [k, v] of obj.entries()) {
            cloned.set(deepClone(k, clones), deepClone(v, clones))
        }
        for (const key of Reflect.ownKeys(obj)) {
            const descriptor = Object.getOwnPropertyDescriptor(obj, key)
            if ('value' in descriptor) descriptor.value = deepClone(descriptor.value, clones)
            Object.defineProperty(cloned, key, descriptor)
        }
        return cloned
    }
    if (obj instanceof Set) {
        const cloned = new Set()
        clones.set(obj, cloned)
        for (const v of obj.values()) {
            cloned.add(deepClone(v, clones))
        }
        for (const key of Reflect.ownKeys(obj)) {
            const descriptor = Object.getOwnPropertyDescriptor(obj, key)
            if ('value' in descriptor) descriptor.value = deepClone(descriptor.value, clones)
            Object.defineProperty(cloned, key, descriptor)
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
    // Keep private statement-order fields and their shared plan references.
    for (const key of Reflect.ownKeys(obj)) {
        const descriptor = Object.getOwnPropertyDescriptor(obj, key)
        if ('value' in descriptor) descriptor.value = deepClone(descriptor.value, clones)
        Object.defineProperty(cloned, key, descriptor)
    }
    return cloned
}

/**
 * Per-step compiler sidecar fields that describe the replaced step's original
 * AST, let-call origin, random draws, seed inheritance, or occurrence identity.
 * Several are defined non-configurable by validator.js, so replaceEffect()
 * rebuilds the step object omitting these keys rather than calling `delete`.
 */
const STALE_REPLACED_STEP_FIELDS = new Set([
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
])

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

/**
 * Whether a compiled program targets a legacy 1.x shader edition (`shaders 1*`),
 * where starter effects are restricted to starter positions.
 * @param {object} compiled - Compiled program from compile()
 * @returns {boolean} True if the program carries a legacy 1.x shaders pragma
 */
function isLegacy1xProgram(compiled) {
    const shaders = compiled?.shaders
    if (shaders === 1) return true
    return typeof shaders === 'string' && /^1(?:\.(?:0|[1-9][0-9]*)){0,2}$/.test(shaders)
}

function normalizeSearchOrder(optionsOrder, compiledOrder) {
    if (Array.isArray(optionsOrder)) return optionsOrder
    if (Array.isArray(compiledOrder)) return compiledOrder
    return []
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
function findStepByIndex(compiled, stepIndex) {
    if (!Array.isArray(compiled?.plans)) return null

    for (let planIndex = 0; planIndex < compiled.plans.length; planIndex++) {
        const plan = compiled.plans[planIndex]
        if (!Array.isArray(plan?.chain)) continue

        for (let chainIndex = 0; chainIndex < plan.chain.length; chainIndex++) {
            const step = plan.chain[chainIndex]
            if (!step || typeof step !== 'object') continue
            if (!step.builtin && step.temp === stepIndex) {
                return { planIndex, chainIndex, step }
            }
        }
    }
    return null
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
    if (!effectName.includes('.') && Array.isArray(searchOrder) && searchOrder.length > 0) {
        for (const ns of searchOrder) {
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
    if (!effectName.includes('.') && Array.isArray(searchOrder) && searchOrder.length > 0) {
        for (const ns of searchOrder) {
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
    return typeof resolvedName === 'string' ? (getEffect(resolvedName) || null) : null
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
    return Array.isArray(value)
        && value.length >= minLength
        && value.length <= maxLength
        && value.every(v => typeof v === 'number' && Number.isFinite(v))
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
    for (const def of (spec?.args || [])) {
        if (def?.name) accepted.add(def.name)
    }
    if (instance?.globals) {
        for (const key of Object.keys(instance.globals)) accepted.add(key)
    }
    for (const name of Object.keys(aliases)) accepted.add(name)
    for (const name of Object.values(aliases)) accepted.add(name)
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
    if (!manifest || !instance || !instance.passes) return undefined
    const resolvedStr = typeof resolvedName === 'string' ? resolvedName : ''
    const namespace = instance.namespace || resolvedStr.split('.')[0]
    const candidates = [instance.name, instance.func, resolvedStr.split('.').pop()]
    let entry = null
    for (const displayName of candidates) {
        const manifestKey = displayName ? `${namespace}/${displayName}` : ''
        if (displayName && Object.hasOwn(manifest, manifestKey) && manifest[manifestKey]) {
            entry = manifest[manifestKey]
            break
        }
    }
    if (!entry) return { webgl2: false, webgpu: false }
    const programs = instance.passes.map(p => p?.program).filter(Boolean)
    const cover = (table) => {
        if (!table) return false
        if (programs.length === 0) return undefined
        const hits = programs.filter(p => Object.hasOwn(table, p)).length
        if (hits === 0) return false
        return hits === programs.length ? true : 'partial'
    }
    return { webgl2: cover(entry.glsl), webgpu: cover(entry.wgsl) }
}

/**
 * Summarize the sampler topology of an effect instance.
 * @param {object|null} instance - Effect instance
 * @returns {object|undefined} { internalTextures, passInputs } or undefined
 */
function predictSamplerTopology(instance) {
    if (!instance) return undefined
    const internalTextures = instance.textures ? Object.keys(instance.textures) : []
    const passInputs = []
    for (const pass of (instance.passes || [])) {
        for (const value of Object.values(pass?.inputs || {})) {
            if (typeof value === 'string' && !passInputs.includes(value)) {
                passInputs.push(value)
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
    if (!instance) return undefined
    const passes = (instance.passes || []).map(pass => ({
        name: pass?.name,
        program: pass?.program,
        inputs: pass?.inputs ? { ...pass.inputs } : {},
        outputs: pass?.outputs ? { ...pass.outputs } : {},
        drawBuffers: pass?.drawBuffers
    }))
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
    const safeOptions = (options && typeof options === 'object') ? options : {}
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
        prediction.issues.push({
            dimension: 'shader-availability',
            message: `No registered effect definition for '${effectLabel}'`
        })
    }

    const aliases = aliasMapFor(resolvedName)
    const accepted = collectAcceptedArgNames(spec, instance, aliases)

    const provided = (newArgs && typeof newArgs === 'object') ? newArgs : {}
    const resolveAlias = (key) => (Object.hasOwn(aliases, key) ? aliases[key] : key)
    const providedCanonical = new Set(Object.keys(provided).map(resolveAlias))
    for (const key of Object.keys(provided)) {
        const canonical = resolveAlias(key)
        if (!accepted.has(canonical)) {
            prediction.arguments.unknown.push(key)
        }
    }
    const knownDefs = new Map()
    for (const def of (spec?.args || [])) knownDefs.set(def.name, def)
    if (instance?.globals) {
        for (const [key, def] of Object.entries(instance.globals)) {
            if (!knownDefs.has(key)) knownDefs.set(key, def)
        }
    }
    for (const [key, def] of knownDefs) {
        if (def?.default === undefined && !providedCanonical.has(key)) {
            prediction.arguments.missing.push(key)
        }
    }
    if (prediction.arguments.unknown.length > 0) {
        prediction.issues.push({
            dimension: 'arguments',
            message: `Unknown argument(s) for '${effectLabel}': ${prediction.arguments.unknown.join(', ')}`
        })
    }

    // Type and range checks
    for (const [key, value] of Object.entries(provided)) {
        const canonical = resolveAlias(key)
        const def = knownDefs.get(canonical)
        if (!def) continue
        const declaredType = def.type === 'color' ? 'color' : def.type
        if (!typeMatches(value, declaredType)) {
            prediction.types.push({ arg: key, expected: declaredType, actual: typeof value })
        }
        if (typeof value === 'number' && Number.isFinite(value)) {
            if (def.min !== undefined && value < def.min) {
                prediction.ranges.push({ arg: canonical, value, min: def.min, max: def.max })
            }
            if (def.max !== undefined && value > def.max) {
                prediction.ranges.push({ arg: canonical, value, min: def.min, max: def.max })
            }
        }
        if (def.choices && typeof value === 'number' && Number.isFinite(value)) {
            const allowed = Object.values(def.choices)
            if (!allowed.includes(value)) {
                prediction.ranges.push({ arg: canonical, value, choices: allowed })
            }
        }
    }
    if (prediction.types.length > 0) {
        prediction.issues.push({
            dimension: 'types',
            message: prediction.types.map(t => `Argument '${t.arg}' for '${effectLabel}' expects ${formatValue(t.expected)}, got ${t.actual}`).join('; ')
        })
    }
    if (prediction.ranges.length > 0) {
        prediction.issues.push({
            dimension: 'ranges',
            message: prediction.ranges.map(r => {
                if (r.choices) {
                    return `Argument '${r.arg}' for '${effectLabel}' value ${r.value} is not one of ${r.choices.map(formatValue).join(', ')}`
                }
                return `Argument '${r.arg}' for '${effectLabel}' value ${r.value} outside range [${r.min}, ${r.max}]`
            }).join('; ')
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
    prediction.backendSupport = predictBackendSupport(instance, resolvedName, safeOptions.manifest)

    return prediction
}

/**
 * Replace an effect at a specific step index in a compiled program.
 *
 * This function replaces an effect in a compiled DSL program with a new effect:
 * - Starter positions (chain start or inline surface producers) require a starter
 * - Non-starter positions allow inline starters on 2.x, and restrict to non-starters under `shaders 1*`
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
    if (!Array.isArray(compiled?.plans)) {
        return { success: false, error: 'Invalid compiled program: missing plans' }
    }
    if (typeof newEffectName !== 'string' || newEffectName.trim() === '') {
        return { success: false, error: 'Invalid replacement effect name: expected a non-empty string' }
    }

    const safeOptions = (options && typeof options === 'object') ? options : {}
    const searchOrder = normalizeSearchOrder(safeOptions.searchOrder, compiled.searchNamespaces)

    // Find the step to replace
    const location = findStepByIndex(compiled, stepIndex)
    if (!location) {
        return { success: false, error: `Step with index ${formatValue(stepIndex)} not found` }
    }

    const { planIndex, chainIndex, step } = location
    const oldEffectName = step.op

    // Builtin chain nodes (_write, _read, ...) are structural, not user effects.
    // Replacing one would corrupt the chain's output wiring.
    if (isBuiltinOp(oldEffectName)) {
        return {
            success: false,
            error: `Cannot replace builtin '${oldEffectName}': it is a structural chain node, not an effect.`
        }
    }

    // Also check position in chain - first effect in chain is "starter position"
    // A step is in "starter position" if it is either:
    // (a) the first step in the chain (chainIndex === 0), OR
    // (b) an inline surface producer — a registered starter effect with no
    //     pipeline predecessor (from === null/undefined), which the compiler
    //     flattened into the chain as a dependency of a surface-type parameter.
    const currentIsStarter = checkIsStarter(step.op, searchOrder)
    const isStarterPosition = chainIndex === 0
        || (currentIsStarter && (step.from === null || step.from === undefined))

    // Check if new effect is a starter
    const newIsStarter = checkIsStarter(newEffectName, searchOrder)

    // Verify the new effect exists
    const newSpec = getEffectSpec(newEffectName, searchOrder)
    if (!newSpec) {
        return { success: false, error: `Effect '${newEffectName}' not found` }
    }

    // Enforce starter placement rules:
    // - Starter positions (chain start or inline surface producers) require a starter
    // - Non-starter positions allow inline starters on 2.x, but reject them under `shaders 1*`
    const isLegacy1x = isLegacy1xProgram(compiled)
    if (isStarterPosition && !newIsStarter) {
        return {
            success: false,
            error: `Cannot replace starter effect '${formatValue(oldEffectName)}' with non-starter effect '${newEffectName}'. ` +
                   `The first effect in a chain must be a starting effect.`
        }
    }
    if (!isStarterPosition && newIsStarter && isLegacy1x) {
        return {
            success: false,
            error: `Cannot replace non-starter effect '${formatValue(oldEffectName)}' with starter effect '${newEffectName}'. ` +
                   `Starting effects can only appear at the beginning of a chain.`
        }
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
        for (const ns of searchOrder) {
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
            for (const opName of Object.keys(ops)) {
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
    const prediction = predictReplacement(
        resolvedNewName,
        newSpec,
        newArgs,
        getEffectInstance(oldEffectName),
        safeOptions
    )
    if (safeOptions.preflight === true && prediction.issues.length > 0) {
        const messages = prediction.issues.map(issue => issue.message)
        return {
            success: false,
            error: `Replacement preflight failed: ${messages.join('; ')}`,
            prediction
        }
    }

    // Clone the program for immutability
    const newProgram = deepClone(compiled)

    // Build new args with defaults from effect spec
    const finalArgs = {}
    const specArgs = newSpec.args || []

    // First, set defaults for all params
    // Use def.name (DSL parameter name), NOT def.uniform (shader uniform name)
    for (const def of specArgs) {
        if (def && typeof def.name === 'string' && def.default !== undefined) {
            defineOwnDataProp(finalArgs, def.name, Array.isArray(def.default) ? def.default.slice() : def.default)
        }
    }

    // Apply provided args, canonicalizing registered param aliases so expand()
    // and unparse() see canonical keys. Explicit canonical args win over aliases.
    const aliases = aliasMapFor(resolvedNewName)
    const providedArgs = (newArgs && typeof newArgs === 'object') ? newArgs : {}
    const roundArgValue = (value) => {
        if (typeof value === 'number' && !Number.isInteger(value)) {
            return Math.round(value * 1000) / 1000
        }
        if (Array.isArray(value)) {
            return value.slice()
        }
        return value
    }
    for (const [key, value] of Object.entries(providedArgs)) {
        const canonical = Object.hasOwn(aliases, key) ? aliases[key] : null
        if (!canonical || Object.hasOwn(providedArgs, canonical)) continue
        defineOwnDataProp(finalArgs, canonical, roundArgValue(value))
    }
    for (const [key, value] of Object.entries(providedArgs)) {
        if (Object.hasOwn(aliases, key)) continue
        defineOwnDataProp(finalArgs, key, roundArgValue(value))
    }

    // Ensure the namespace is in searchNamespaces so unparser can strip it
    if (effectNamespace) {
        const namespaces = Array.isArray(newProgram.searchNamespaces) ? newProgram.searchNamespaces : []
        if (!namespaces.includes(effectNamespace)) {
            newProgram.searchNamespaces = [...namespaces, effectNamespace]
        } else if (!Array.isArray(newProgram.searchNamespaces)) {
            newProgram.searchNamespaces = namespaces
        }
    }

    // Rebuild the replaced step without stale compiler sidecar metadata from
    // the old step (including non-configurable letCall*/sourceCall* fields).
    const prevStep = newProgram.plans[planIndex].chain[chainIndex]
    const newStep = {}
    for (const key of Reflect.ownKeys(prevStep)) {
        if (typeof key === 'string' && STALE_REPLACED_STEP_FIELDS.has(key)) continue
        Object.defineProperty(newStep, key, Object.getOwnPropertyDescriptor(prevStep, key))
    }
    newProgram.plans[planIndex].chain[chainIndex] = newStep
    newStep.op = resolvedNewName
    newStep.args = finalArgs

    // Maintain inline-starter metadata matching validator.js
    if (!isStarterPosition && newIsStarter && !isLegacy1x) {
        newStep.inlineStarter = true
        const authoredCanonical = new Set(Object.keys(providedArgs).map(key => (Object.hasOwn(aliases, key) ? aliases[key] : key)))
        const authoredInputs = []
        for (const def of specArgs) {
            if (authoredCanonical.has(def.name) &&
                (def.type === 'surface' || def.type === 'volume' || def.type === 'geometry')) {
                authoredInputs.push(def.name)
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

    // Update namespace info — reset to clean state for the new effect
    // This clears stale from() overrides from the old step
    newStep.namespace = effectNamespace
        ? { resolved: effectNamespace }
        : null
    // A bare call would bind to the first matching namespace on reload.
    // Use the existing from() syntax only if it would select another effect.
    if (effectNamespace) {
        const name = resolvedNewName.slice(effectNamespace.length + 1)
        for (const ns of newProgram.searchNamespaces) {
            if (ns === effectNamespace) break
            if (typeof ns === 'string' && Object.hasOwn(ops, `${ns}.${name}`)) {
                newStep.namespace.fromOverride = true
                break
            }
        }
    }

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
    if (!Array.isArray(compiled?.plans)) return []

    const safeOptions = (options && typeof options === 'object') ? options : {}
    const searchOrder = normalizeSearchOrder(safeOptions.searchOrder, compiled.searchNamespaces)
    const allowInlineStarters = !isLegacy1xProgram(compiled)
    const steps = []

    for (let planIndex = 0; planIndex < compiled.plans.length; planIndex++) {
        const plan = compiled.plans[planIndex]
        if (!Array.isArray(plan?.chain)) continue

        for (let chainIndex = 0; chainIndex < plan.chain.length; chainIndex++) {
            const step = plan.chain[chainIndex]
            if (!step || typeof step !== 'object') continue
            const isStarter = checkIsStarter(step.op, searchOrder)
            const builtin = isBuiltinOp(step.op)
            const isStarterPosition = chainIndex === 0
                || (isStarter && (step.from === null || step.from === undefined))

            steps.push({
                stepIndex: step.temp,
                planIndex,
                chainIndex,
                effectName: step.op,
                kind: builtin ? 'builtin' : 'effect',
                isStarter,
                isStarterPosition,
                canReplaceWithStarter: !builtin && (isStarterPosition || allowInlineStarters),
                canReplaceWithNonStarter: !builtin && !isStarterPosition,
                args: step.args || {}
            })
        }
    }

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
    if (!Array.isArray(compiled?.plans)) {
        return { success: false, error: 'Invalid compiled program: missing plans' }
    }

    const safeOptions = (options && typeof options === 'object') ? options : {}
    const searchOrder = normalizeSearchOrder(safeOptions.searchOrder, compiled.searchNamespaces)

    const location = findStepByIndex(compiled, stepIndex)
    if (!location) {
        return { success: false, error: `Step with index ${formatValue(stepIndex)} not found` }
    }

    const { chainIndex, step } = location

    if (isBuiltinOp(step.op)) {
        return {
            success: false,
            error: `Cannot replace builtin '${step.op}': it is a structural chain node, not an effect.`
        }
    }

    const currentIsStarter = checkIsStarter(step.op, searchOrder)
    const isStarterPosition = chainIndex === 0
        || (currentIsStarter && (step.from === null || step.from === undefined))
    const allowInlineStarters = !isLegacy1xProgram(compiled)
    const oldInstance = getEffectInstance(step.op)

    // Collect all registered ops
    const starters = []
    const nonStarters = []
    const predictions = {}

    for (const opName of Object.keys(ops)) {
        const isStarter = checkIsStarter(opName, searchOrder)
        predictions[opName] = predictReplacement(
            opName,
            ops[opName],
            {},
            oldInstance,
            safeOptions
        )
        if (isStarter) {
            starters.push(opName)
        } else {
            nonStarters.push(opName)
        }
    }

    if (safeOptions.preflight === true) {
        // Opt-in: move candidates whose prediction found hard issues out of
        // the compatible list, with the reason attached.
        const blocked = []
        const filterIssues = (names) => {
            const ok = []
            for (const name of names) {
                if (predictions[name].issues.length > 0) {
                    blocked.push({ effect: name, issues: predictions[name].issues })
                } else {
                    ok.push(name)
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
                compatible: filterIssues([...nonStarters, ...starters]),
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
        return { success: true, compatible: [...nonStarters, ...starters], incompatible: [], predictions }
    } else {
        return { success: true, compatible: nonStarters, incompatible: starters, predictions }
    }
}
