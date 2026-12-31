/**
 * ProgramState - Intermediate state layer for DSL/UI decoupling
 *
 * Single source of truth for effect parameter values across the program.
 * Emits events when state changes, enabling reactive UI updates.
 *
 * @module lib/program-state
 */

import { Emitter } from './emitter.js'
import { expandPalette } from '../../../shaders/src/runtime/palette-expansion.js'
import { writeBoundVectorComponents, writeUniformAliases } from '../../../shaders/src/runtime/uniform-aliases.js'
import { isRuntimeIntegerFunction } from '../../../shaders/src/runtime/pipeline.js'
import { chainPlans, extractEffectsFromDsl } from './dsl-utils.js'
import { compile, unparse } from '../../../shaders/src/lang/index.js'
import { bindingOf, compiledRecompileKey, pinParameter, setProgramSeed, unpinParameter } from '../../../shaders/src/lang/seeding.js'
import { getEffect, isStarterEffect } from '../../../shaders/src/renderer/canvas.js'
import { extractShadersPragma, isLegacy1xEdition, withLegacyEdition } from '../../../shaders/src/runtime/shaders-pragma.js'
import { coerceDiscreteInt } from '../../../shaders/src/lang/discrete-int.js'

// These source widths spread newborn particles only along Z.
const depthOnlyWidths = new Set([
    'flows.fluorescentColumn', 'flows.fluorescentSquall',
    'flows.siroccoRace', 'flows.siroccoSurge', 'flows.tyrianOrbit'
])

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function defineOwn(target, key, value) {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    })
}

function formatDefineValue(value) {
    if (value === undefined) return 'undefined'
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return String(value)
    try {
        const serialized = JSON.stringify(value)
        if (serialized !== undefined) return serialized
    } catch {
        // Fall through for circular objects or throwing toJSON hooks.
    }
    try {
        return Object.prototype.toString.call(value)
    } catch {
        return '[unprintable]'
    }
}

/** An oscillator, MIDI or audio descriptor, or its parser node. */
function isAutomationDescriptor(value) {
    if (!isPlainRecord(value)) return false
    const ast = ownProp(value, '_ast')
    const type = ownProp(value, 'type')
    const astType = ownProp(ast, 'type')
    return type === 'Oscillator' || astType === 'Oscillator' ||
        type === 'Midi' || astType === 'Midi' ||
        type === 'Audio' || astType === 'Audio'
}

/**
 * A value the pipeline evaluates each frame: a descriptor, a let binding of
 * one, or a vector with such a component, as vec3(0, osc(), 0) is. A stored
 * value never overwrites it.
 */
function isAutomationBound(value, seen = new WeakSet()) {
    if (!value || typeof value !== 'object') return false
    if (seen.has(value)) return false
    seen.add(value)
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            if (!Object.hasOwn(value, i)) continue
            if (isAutomationBound(value[i], seen)) return true
        }
        return false
    }
    return Boolean(ownProp(value, '_varRef')) || isAutomationDescriptor(value)
}

function safeParseFloat(value) {
    if (typeof value === 'number') return value
    if (typeof value === 'string') return parseFloat(value)
    if (value === null || value === undefined || typeof value === 'symbol' || typeof value === 'boolean') return NaN
    try {
        return parseFloat(value)
    } catch {
        return NaN
    }
}

function safeNumber(value) {
    if (typeof value === 'number') return value
    if (typeof value === 'string') return Number(value)
    if (value === null || value === undefined || typeof value === 'symbol') return NaN
    try {
        return Number(value)
    } catch {
        return NaN
    }
}

function formatErrorMessage(err) {
    if (err && typeof err === 'object') {
        try {
            if (typeof err.message === 'string') return err.message
        } catch {
            // Fall through if err.message getter throws
        }
    }
    if (typeof err === 'symbol') return err.toString()
    try {
        return String(err)
    } catch {
        return 'unknown error'
    }
}

function formatIdentifier(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unformattable]'
    }
}

/**
 * Restore a Map whose keys are numeric plan or step indices serialized through
 * Object.fromEntries() / JSON. Preserves non-index string keys as strings.
 */
function restoreIndexMap(source, accept = () => true) {
    const map = new Map()
    if (!source || typeof source !== 'object' || Array.isArray(source)) return map
    for (const [key, value] of Object.entries(source)) {
        if (!accept(value)) continue
        const parsed = /^(?:0|[1-9]\d*)$/.test(key) ? Number(key) : key
        map.set(Number.isSafeInteger(parsed) ? parsed : key, value)
    }
    return map
}

function isRoute(value) {
    return typeof value === 'string' && value.trim().length > 0
}

const typedArrayToStringTag = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype),
    Symbol.toStringTag,
)?.get

function isVector(value) {
    if (Array.isArray(value)) return true
    if (!ArrayBuffer.isView(value) || !typedArrayToStringTag) return false
    const tag = typedArrayToStringTag.call(value)
    return tag !== undefined && tag !== 'BigInt64Array' && tag !== 'BigUint64Array' && !value.buffer?.detached
}

function valuesDeepEqual(a, b, seen = new WeakMap()) {
    if (Object.is(a, b)) return true
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
    if (Array.isArray(a) !== Array.isArray(b)) return false
    if (ArrayBuffer.isView(a) !== ArrayBuffer.isView(b)) return false
    const tagA = ArrayBuffer.isView(a) && typedArrayToStringTag ? typedArrayToStringTag.call(a) : undefined
    const tagB = ArrayBuffer.isView(b) && typedArrayToStringTag ? typedArrayToStringTag.call(b) : undefined
    if (tagA !== undefined || tagB !== undefined) {
        if (tagA !== tagB) return false
        if (Boolean(a.buffer?.detached) !== Boolean(b.buffer?.detached)) return false
        if (a.length !== b.length) return false
        for (let i = 0; i < a.length; i++) {
            if (!Object.is(a[i], b[i])) return false
        }
        return true
    }
    if (ArrayBuffer.isView(a)) return false
    let pair = seen.get(a)
    if (pair?.has(b)) return true
    if (!pair) {
        pair = new WeakSet()
        seen.set(a, pair)
    }
    pair.add(b)
    if (Array.isArray(a)) {
        if (a.length !== b.length) return false
        for (let i = 0; i < a.length; i++) {
            const hasA = Object.hasOwn(a, i)
            const hasB = Object.hasOwn(b, i)
            if (hasA !== hasB) return false
            if (hasA && !valuesDeepEqual(a[i], b[i], seen)) return false
        }
        return true
    }
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    if (keysA.length !== keysB.length) return false
    for (const key of keysA) {
        if (
            !Object.prototype.propertyIsEnumerable.call(a, key) ||
            !Object.prototype.propertyIsEnumerable.call(b, key)
        ) {
            return false
        }
        if (!valuesDeepEqual(a[key], b[key], seen)) return false
    }
    return true
}

/**
 * @typedef {object} StepState
 * @property {string} effectKey - Effect identifier (e.g., "synth.noise")
 * @property {object} effectDef - Effect definition with globals
 * @property {number} stepIndex - Step index in the chain
 * @property {Record<string, any>} values - Parameter values (may include oscillator bindings)
 */

/**
 * ProgramState class - manages effect parameter state for the entire program
 *
 * @extends Emitter
 *
 * @fires change - When a single parameter changes: { stepKey, paramName, value, previousValue }
 * @fires stepchange - When multiple params change on one step (batched): { stepKey, values, previousValues }
 * @fires structurechange - When effects are added/removed/reordered: { structure, previousStructure }
 * @fires reset - When a step is reset to defaults: { stepKey }
 * @fires load - When state is loaded from DSL or deserialized: { structure }
 * @fires recompileNeeded - When the pipeline must be compiled again from toDsl(): a compile-time define changed, or deserialize() restored another program
 *
 * @example
 * const state = new ProgramState({ renderer })
 * state.fromDsl('noise().grade().write(o0)')
 *
 * state.on('change', ({ stepKey, paramName, value }) => {
 *     console.log(`${stepKey}.${paramName} = ${value}`)
 * })
 *
 * state.setValue('step_0', 'scale', 2.0)
 */
export class ProgramState extends Emitter {
    /**
     * Create a new ProgramState instance
     * @param {object} [options={}] - Configuration options
     * @param {object} [options.renderer] - CanvasRenderer instance for pipeline integration
     */
    constructor(options = {}) {
        super()

        const opts = isPlainRecord(options) ? options : {}
        // Renderer reference (for pipeline integration)
        this._renderer = ownProp(opts, 'renderer') || null

        // Core state
        /** @type {Map<string, StepState>} */
        this._stepStates = new Map()  // "step_0" -> StepState object

        /** @type {Array} */
        this._structure = []  // Parsed effect chain structure

        // Routing overrides
        this._writeTargetOverrides = new Map()
        this._writeStepTargetOverrides = new Map()
        this._readSourceOverrides = new Map()
        this._read3dVolOverrides = new Map()
        this._read3dGeoOverrides = new Map()
        this._write3dVolOverrides = new Map()
        this._write3dGeoOverrides = new Map()
        this._renderTargetOverride = null

        // Media metadata (resources managed by UI layer)
        this._mediaInputs = new Map()
        this._textInputs = new Map()

        // Cached compiled program (for routing, plan indices, etc.)
        this._compiled = null

        // Batching state
        this._batchDepth = 0
        this._batchedChanges = []
        // True if any setValue() in the current batch (or single call) mutated
        // a compile-time-define-flagged param. Drives the `recompileNeeded`
        // event so consumers (demo-ui) can rebuild the DSL and recompile the
        // pipeline. We coalesce so a batch of setValue calls only triggers
        // one recompile.
        this._recompilePending = false
    }

    // =========================================================================
    // Parameter Access Methods
    // =========================================================================

    /**
     * Get a single parameter value
     * @param {string} stepKey - Step identifier (e.g., "step_0")
     * @param {string} paramName - Parameter name
     * @returns {*} Parameter value or undefined
     */
    getValue(stepKey, paramName) {
        if (typeof paramName !== 'string') return undefined
        const stepState = this._stepStates.get(stepKey)
        if (!stepState || !stepState.values || !Object.hasOwn(stepState.values, paramName)) return undefined
        const value = stepState.values[paramName]
        // Unwrap automation bindings (oscillator, midi, audio) to return actual value
        if (isPlainRecord(value) && ownProp(value, '_varRef')) {
            return ownProp(value, 'value')
        }
        return value
    }

    /**
     * Set a single parameter value
     * @param {string} stepKey - Step identifier
     * @param {string} paramName - Parameter name
     * @param {*} value - New value
     */
    setValue(stepKey, paramName, value) {
        if (typeof paramName !== 'string') return
        let stepState = this._stepStates.get(stepKey)
        if (!stepState) {
            stepState = this._createEmptyStepState(stepKey)
            this._stepStates.set(stepKey, stepState)
        }

        const previousValue = this.getValue(stepKey, paramName)

        // Validate and coerce value
        const effectDef = stepState.effectDef
        const globals = ownProp(effectDef, 'globals')
        const spec = ownProp(globals, paramName)
        if (spec) {
            value = this._validateValue(value, spec)
        }

        // Editing a literal let use detaches only this argument. Keep live automation bound.
        const currentValue = Object.hasOwn(stepState.values, paramName) ? stepState.values[paramName] : undefined
        const original = ownProp(this._structure[stepState.stepIndex]?.args, paramName)
        const editedLiteral = ownProp(original, '_varRef') && Object.hasOwn(original, 'value') &&
            !isAutomationDescriptor(original) && !valuesDeepEqual(value, original.value)
        const nextValue = ownProp(currentValue, '_varRef') && !editedLiteral
            ? { ...currentValue, value }
            : value
        Object.defineProperty(stepState.values, paramName, {
            value: nextValue,
            writable: true,
            enumerable: true,
            configurable: true
        })

        // Compile-time defines (`define:` flag in the global spec) are baked
        // into the shader source by the expander, so changing them requires
        // regenerating the DSL and recompiling the pipeline — a runtime
        // setUniform write does nothing. Flag the recompile (coalesced across
        // a batch) when such a param actually changes value.
        if (ownProp(spec, 'define') && !this._valuesEqual(previousValue, value)) {
            this._recompilePending = true
        }

        // A slider can send both input and change with the same value.
        const reseed = this._shouldReseed(globals, spec, previousValue, value)
        this._applyToPipeline(reseed ? [stepKey] : null)

        // Emit change event (or batch)
        this._emitChange({ stepKey, paramName, value, previousValue })
    }

    _hasPositionControls(globals) {
        return isPlainRecord(globals) && Object.values(globals).some(spec => {
            const ui = ownProp(spec, 'ui')
            return ownProp(ui, 'category') === 'position' && ownProp(ui, 'resetOnChange') === true
        })
    }

    _shouldReseed(globals, spec, previous, value) {
        // Some birth parameters, like species count, belong to another group.
        return ownProp(ownProp(spec, 'ui'), 'resetOnChange') === true &&
            !this._valuesEqual(previous, value) && !isAutomationDescriptor(value) &&
            this._hasPositionControls(globals)
    }

    _positionOwner(stepKey) {
        const step = this._stepStates.get(stepKey)
        const globals = ownProp(step?.effectDef, 'globals')
        const passes = this._renderer?.pipeline?.graph?.passes
        if (!passes || !Number.isInteger(step?.stepIndex) || !this._hasPositionControls(globals)) return
        const prefix = `node_${step.stepIndex}_`
        const local = pass => pass.id?.startsWith(prefix)
        if (ownProp(globals, 'resetState')) {
            return passes.find(pass => local(pass) && Object.hasOwn(pass.uniforms ?? {}, 'resetState'))
        }
        // A behavior inherits its emitter's reset scope. A copied uniform alone
        // does not establish ownership.
        const scope = passes.find(pass => local(pass) && pass.scopedParams?.particleReset)?.scopedParams.particleReset
        if (scope) return passes.find(pass => pass.outputs?.outXYZ && pass.scopedParams?.resetState === scope)
    }

    /**
     * Request a single restart of the selected simulation on its next step.
     * @param {string} stepKey - Step identifier
     * @returns {boolean} Whether the pipeline accepted the request
     */
    requestPositionReset(stepKey) {
        const owner = this._positionOwner(stepKey)
        const pipeline = this._renderer?.pipeline
        if (!owner || !pipeline?.hasSimulation || typeof pipeline.markEdit !== 'function') return false
        pipeline.markEdit(owner)
        return true
    }

    /**
     * Compare two parameter values for equality. Used to decide whether a
     * compile-time-define change actually warrants a recompile (no point
     * recompiling if the slider snaps back to the same int value).
     * @private
     */
    _valuesEqual(a, b) {
        if (a === b) return true
        if (Array.isArray(a) && Array.isArray(b)) {
            if (a.length !== b.length) return false
            for (let i = 0; i < a.length; i++) {
                const hasA = Object.hasOwn(a, i)
                const hasB = Object.hasOwn(b, i)
                if (hasA !== hasB) return false
                if (hasA && a[i] !== b[i]) return false
            }
            return true
        }
        return false
    }

    /**
     * Get all parameter values for a step
     * @param {string} stepKey - Step identifier
     * @returns {Record<string, *>} All parameter values
     */
    getStepValues(stepKey) {
        const stepState = this._stepStates.get(stepKey)
        if (!stepState) return {}

        // Unwrap automation bindings (oscillator, midi, audio)
        const result = {}
        for (const [key, value] of Object.entries(stepState.values)) {
            const unwrapped = ownProp(value, '_varRef') ? ownProp(value, 'value') : value
            defineOwn(result, key, unwrapped)
        }
        return result
    }

    /**
     * Set multiple parameter values for a step
     * @param {string} stepKey - Step identifier
     * @param {Record<string, *>} values - Parameter values to set
     */
    setStepValues(stepKey, values) {
        if (!values || typeof values !== 'object' || Array.isArray(values)) return
        this.batch(() => {
            for (const [paramName, value] of Object.entries(values)) {
                this.setValue(stepKey, paramName, value)
            }
        })
    }

    // =========================================================================
    // Batching Support
    // =========================================================================

    /**
     * Execute a function with batched change events
     * Multiple setValue calls within the batch emit a single 'stepchange' event
     * @param {function} fn - Function to execute
     */
    batch(fn) {
        this._batchDepth++
        try {
            fn()
        } finally {
            this._batchDepth--
            if (this._batchDepth === 0 && this._batchedChanges.length > 0) {
                this._flushBatchedChanges()
            }
        }
    }

    /**
     * Emit change event or queue for batching. When called outside a batch,
     * also flushes any pending recompile so a single setValue() that touches
     * a `define:`-flagged param triggers exactly one recompile event.
     * @private
     */
    _emitChange(change) {
        if (this._batchDepth > 0) {
            this._batchedChanges.push(change)
        } else {
            this.emit('change', change)
            this._flushPendingRecompile()
        }
    }

    /**
     * Flush batched changes as grouped events
     * @private
     */
    _flushBatchedChanges() {
        // Group by stepKey
        const byStep = new Map()
        for (const change of this._batchedChanges) {
            if (!byStep.has(change.stepKey)) {
                byStep.set(change.stepKey, { values: {}, previousValues: {} })
            }
            const group = byStep.get(change.stepKey)
            Object.defineProperty(group.values, change.paramName, {
                value: change.value,
                writable: true,
                enumerable: true,
                configurable: true
            })
            Object.defineProperty(group.previousValues, change.paramName, {
                value: change.previousValue,
                writable: true,
                enumerable: true,
                configurable: true
            })
        }

        // Emit stepchange for each affected step
        for (const [stepKey, data] of byStep) {
            this.emit('stepchange', { stepKey, ...data })
        }

        this._batchedChanges = []

        // After all batched stepchange events have fired, emit a single
        // recompileNeeded event if any compile-time define was mutated in
        // this batch. Coalescing means a setStepValues() that bumps multiple
        // define-flagged params triggers exactly one pipeline recompile.
        this._flushPendingRecompile()
    }

    /**
     * Emit `recompileNeeded` if any compile-time-define mutation is pending,
     * then clear the flag. Safe to call when nothing is pending.
     * @private
     */
    _flushPendingRecompile() {
        if (!this._recompilePending) return
        this._recompilePending = false
        this.emit('recompileNeeded')
    }

    // =========================================================================
    // DSL Synchronization
    // =========================================================================

    /**
     * Load state from DSL text
     * Parses DSL, extracts effect structure, and initializes step states
     * @param {string} dslText - DSL program text
     */
    fromDsl(dslText) {
        this._loadDsl(dslText)
    }

    _loadDsl(dslText, savedSteps = null) {
        const previousStructure = [...this._structure]
        const previousShaders = this._compiled?.shaders ?? null

        let effects = null
        let structureChanged = false
        let reseedSteps

        this._withEditionForDsl(dslText, () => {
            // Cache compiled program for getCompiled()
            try {
                this._compiled = compile(dslText)
            } catch (err) {
                this._compiled = null
            }

            // Parse DSL to extract effects
            effects = extractEffectsFromDsl(dslText)
            if (!effects) {
                console.warn('[ProgramState] Failed to parse DSL')
                return
            }

            // Empty effects array is valid (e.g., just "render(o0)" with no effect chain)
            // We should still process it to clear any existing structure

            const nextShaders = this._compiled?.shaders ?? null
            const editionChanged = previousShaders !== nextShaders

            // Check if structure or shader edition changed
            structureChanged = editionChanged || !this._structuresMatch(previousStructure, effects)

            // Preserve values by occurrence for structure changes within the same edition
            const preservedValues = editionChanged ? new Map() : this._preserveValuesByOccurrence()

            // Update structure
            this._structure = effects

            // Rebuild step states while the matching edition registry is active
            if (structureChanged) {
                this._rebuildStepStates(effects, preservedValues)
            } else {
                // Just update values from DSL args
                reseedSteps = this._updateValuesFromDsl(effects, savedSteps)
            }
        })

        if (!effects) return

        if (structureChanged) {
            this.emit('structurechange', { structure: effects, previousStructure })
        }

        // A snapshot applies once, after restoring all step values.
        if (savedSteps) return reseedSteps
        this._applyToPipeline(reseedSteps)

        this.emit('load', { structure: effects })
    }

    /**
     * Generate DSL text from current state
     * @returns {string} DSL program text
     */
    toDsl() {
        return this._rewriteDsl()
    }

    /**
     * Generate DSL text from current state, after `edit` changes the
     * compiled program (seed edits use this).
     * @param {function(object): void} [edit]
     * @returns {string} DSL program text
     * @private
     */
    _rewriteDsl(edit) {
        const currentDsl = this._renderer?.currentDsl
        if (!currentDsl) return ''

        try {
            return this._withEditionForDsl(currentDsl, (legacyEdition) => {
                const compiled = compile(currentDsl)
                if (!compiled?.plans) return currentDsl
                if (edit) edit(compiled)

                // Apply parameter overrides from state
                const overrides = this._buildParameterOverrides()

                // Apply routing overrides
                this._applyRoutingOverridesToCompiled(compiled)

                // Let the unparser format values with their original argument syntax.
                const enums = legacyEdition?.enumStore?.frozen || this._renderer?.enums || null

                // Create effect def callback for proper parameter spec lookup
                const getEffectDefCallback = (effectName, namespace) =>
                    this._resolveEffectDef(effectName, namespace)

                return unparse(compiled, overrides, {
                    ...(enums ? { enums } : {}),
                    getEffectDef: getEffectDefCallback
                })
            })
        } catch (err) {
            console.warn('[ProgramState] Failed to generate DSL:', err)
            return currentDsl
        }
    }

    // =========================================================================
    // Seeds
    // =========================================================================

    /**
     * The program seed: the value of its seed directive, or null without one.
     * @returns {number|null}
     */
    getSeed() {
        const dsl = this._renderer?.currentDsl
        if (!dsl) return null
        try {
            return this._withEditionForDsl(dsl, () => compile(dsl).seed ?? null)
        } catch {
            return null
        }
    }

    /**
     * Set the program seed. It writes the seed directive, an ordinary edit,
     * and resolves every draw again.
     * @param {number} seed - A whole number from 0 to 4294967295
     * @returns {string} The new DSL
     */
    setSeed(seed) {
        return this._applySeedEdit(compiled => setProgramSeed(compiled, seed))
    }

    /**
     * Set a fresh random program seed.
     * @returns {number} The new seed
     */
    reseed() {
        const seed = typeof globalThis.crypto?.getRandomValues === 'function'
            ? globalThis.crypto.getRandomValues(new Uint32Array(1))[0]
            : Math.floor(Math.random() * 0x100000000) >>> 0
        this.setSeed(seed)
        return seed
    }

    /**
     * How a parameter's value is set: `{kind: 'random'}` for a random call or
     * a random let, `{kind: 'inherited-seed'}` for an effect seed drawn from
     * the program seed, or null.
     * @param {string} stepKey - Step identifier (e.g., "step_0")
     * @param {string} paramName - Parameter name
     */
    getBinding(stepKey, paramName) {
        const index = this._stepIndexOf(stepKey)
        const dsl = this._renderer?.currentDsl
        if (index === null || !dsl) return null
        try {
            const binding = this._withEditionForDsl(dsl, () => bindingOf(compile(dsl), index, paramName))
            return binding ? { kind: binding.kind, ...(binding.let && { let: binding.let }) } : null
        } catch {
            return null
        }
    }

    /**
     * Pin a randomized parameter: its value stays through reseeds and edits.
     * Pinning an inherited seed makes it the effect's own seed.
     * @returns {string} The new DSL
     */
    pin(stepKey, paramName) {
        const index = this._requireStepIndex(stepKey)
        return this._applySeedEdit(compiled => {
            if (!pinParameter(compiled, index, paramName)) {
                throw new Error(`'${formatIdentifier(paramName)}' of ${stepKey} is not randomized`)
            }
        })
    }

    /**
     * Unpin a parameter. Calls that a parameter in `keep` also depends on
     * stay pinned.
     * @param {Array<[string, string]>} [keep] - Pinned [stepKey, paramName] pairs
     * @returns {string} The new DSL
     */
    unpin(stepKey, paramName, keep = []) {
        const index = this._requireStepIndex(stepKey)
        const kept = Array.isArray(keep)
            ? keep
                .filter(entry => Array.isArray(entry) && entry.length >= 2)
                .map(([key, name]) => [this._requireStepIndex(key), name])
            : []
        return this._applySeedEdit(compiled => unpinParameter(compiled, index, paramName, kept))
    }

    _stepIndexOf(stepKey) {
        if (typeof stepKey !== 'string') return null
        const match = /^step_(\d+)$/.exec(stepKey)
        return match ? Number(match[1]) : null
    }

    _requireStepIndex(stepKey) {
        const index = this._stepIndexOf(stepKey)
        if (index === null) throw new Error(`Unknown step '${formatIdentifier(stepKey)}'`)
        return index
    }

    _resolveLegacyEdition(dslText) {
        if (!dslText || typeof dslText !== 'string') return null
        const editions = this._renderer?._legacyEditions
        if (!editions) return null
        let version = null
        try {
            version = extractShadersPragma(dslText)
        } catch {
            return null
        }
        if (!version) return null
        if (editions instanceof Map) return editions.get(version) || null
        return Object.hasOwn(editions, version) ? editions[version] : null
    }

    _resolveLegacyEditionForCompiled(compiled) {
        const version = compiled?.shaders
        if (typeof version !== 'string' || !version) return null
        const editions = this._renderer?._legacyEditions
        if (!editions) return null
        if (editions instanceof Map) return editions.get(version) || null
        return Object.hasOwn(editions, version) ? editions[version] : null
    }

    _withEditionForDsl(dslText, fn) {
        const edition = this._resolveLegacyEdition(dslText)
        if (!edition) return fn(null)
        return withLegacyEdition(edition, () => fn(edition), {
            userEffects: this._renderer?._loadedEffects || null
        })
    }

    _withEditionForCompiled(compiled, fn) {
        const edition = this._resolveLegacyEditionForCompiled(compiled)
        if (!edition) return fn(null)
        return withLegacyEdition(edition, () => fn(edition), {
            userEffects: this._renderer?._loadedEffects || null
        })
    }

    _tryCompile(dslText) {
        if (!dslText) return null
        try {
            return this._withEditionForDsl(dslText, () => compile(dslText))
        } catch {
            return null
        }
    }

    _resolveEffectDef(effectName, namespace) {
        if (typeof effectName !== 'string' || !effectName) return null
        let def = getEffect(effectName)
        if (def) return def
        if (effectName.includes('.')) {
            def = getEffect(effectName.replace('.', '/'))
            if (def) return def
        }
        if (typeof namespace === 'string' && namespace) {
            def = getEffect(`${namespace}/${effectName}`) ||
                  getEffect(`${namespace}.${effectName}`)
            if (def) return def
        }
        return null
    }

    _recompileKeyOf(compiled) {
        if (!compiled) return null
        return this._withEditionForCompiled(compiled, () => compiledRecompileKey(compiled, {
            getEffect: (op, namespace) => this._resolveEffectDef(op, namespace),
        }))
    }

    /**
     * Apply a seed edit: rewrite the DSL, hand it to the renderer, and update
     * the values. A change that alters only values updates uniforms; a
     * change of structure, control flow, chosen part, automation binding, or
     * compile-time define asks for a recompile.
     * @private
     */
    _applySeedEdit(edit) {
        if (!this._renderer) throw new Error('ProgramState has no renderer')
        const compiledBefore = this._tryCompile(this._renderer.currentDsl)
        const recompileKeyBefore = this._recompileKeyOf(compiledBefore)
        let failure = null
        const dsl = this._rewriteDsl(compiled => {
            try {
                edit(compiled)
            } catch (error) {
                failure = error
            }
        })
        if (failure) throw failure
        // The editor lists every branch. Only the compiled key knows which
        // chains and defines can affect the running program.
        const structureChanged = !compiledBefore && this.wouldChangeStructure(dsl)
        const definesBefore = this._defineValues(true)
        this._renderer.currentDsl = dsl
        this.fromDsl(dsl)
        const recompileKeyAfter = this._recompileKeyOf(this._compiled)
        const compiledChanged = recompileKeyBefore !== recompileKeyAfter
        const recompile = structureChanged || compiledChanged || this._defineValues(true) !== definesBefore
        if (recompile) this.emit('recompileNeeded', { reason: 'seed' })
        this.emit('seedchange', { seed: this.getSeed(), dsl, recompile })
        return dsl
    }

    /**
     * The values of the compile-time define parameters, as one string to
     * compare before and after an edit.
     * @param {boolean} overridesOnly Exclude values already compared by the compiled key.
     * @returns {string}
     * @private
     */
    _defineValues(overridesOnly = false) {
        const values = []
        for (const [stepKey, stepState] of this._stepStates) {
            const globals = ownProp(stepState.effectDef, 'globals')
            if (!isPlainRecord(globals)) continue
            for (const [name, spec] of Object.entries(globals)) {
                if (!ownProp(spec, 'define')) continue
                if (overridesOnly) {
                    // Compiled values are already covered by compiledRecompileKey.
                    // Keep edits and saved values that live outside the DSL.
                    const arg = ownProp(this._structure[stepState.stepIndex]?.args, name)
                    const original = arg === undefined ? ownProp(spec, 'default') : arg
                    if (valuesDeepEqual(ownProp(stepState.values, name), original)) continue
                }
                values.push(`${stepKey}.${name}=${formatDefineValue(this.getValue(stepKey, name))}`)
            }
        }
        return values.join('|')
    }

    /**
     * Check if DSL would change the effect structure
     * @param {string} dslText - DSL to check
     * @returns {boolean} True if structure would change
     */
    wouldChangeStructure(dslText) {
        const currentShaders = this._compiled?.shaders ?? null
        let nextShaders = null
        try {
            nextShaders = extractShadersPragma(dslText)
        } catch {
            return true
        }
        if (currentShaders !== nextShaders) return true
        const effects = this._withEditionForDsl(dslText, () => extractEffectsFromDsl(dslText))
        if (!effects) return true
        return !this._structuresMatch(this._structure, effects)
    }

    // =========================================================================
    // Step Operations
    // =========================================================================

    /**
     * Reset step to default values
     * @param {string} stepKey - Step identifier
     */
    resetStep(stepKey) {
        const stepState = this._stepStates.get(stepKey)
        if (!stepState) return

        const effectDef = stepState.effectDef
        const globals = ownProp(effectDef, 'globals')
        if (!isPlainRecord(globals)) return

        // Preserve skip flag
        const wasSkipped = ownProp(stepState.values, '_skip')
        const definesBefore = this._defineValues()

        // Reset to defaults
        const newValues = {}
        let reseed = false
        for (const [paramName, spec] of Object.entries(globals)) {
            const specDefault = ownProp(spec, 'default')
            if (specDefault !== undefined) {
                defineOwn(newValues, paramName, this._cloneValue(specDefault))
                reseed ||= this._shouldReseed(globals, spec, this.getValue(stepKey, paramName), specDefault)
            }
        }

        // Restore skip flag
        if (wasSkipped) {
            newValues._skip = true
        }

        stepState.values = newValues
        const defineChanged = this._defineValues() !== definesBefore

        this._applyToPipeline(reseed ? [stepKey] : null)
        this.emit('reset', { stepKey })
        if (defineChanged) {
            this.emit('recompileNeeded')
        }
    }

    /**
     * Set skip/bypass state for an effect
     * @param {string} stepKey - Step identifier
     * @param {boolean} skip - Whether to skip
     */
    setSkip(stepKey, skip) {
        const stepState = this._stepStates.get(stepKey)
        if (!stepState) return

        const previousValue = ownProp(stepState.values, '_skip')
        stepState.values._skip = skip
        this._applyToPipeline()
        this.emit('change', { stepKey, paramName: '_skip', value: skip, previousValue })
    }

    /**
     * Check if effect is skipped
     * @param {string} stepKey - Step identifier
     * @returns {boolean}
     */
    isSkipped(stepKey) {
        return ownProp(this._stepStates.get(stepKey)?.values, '_skip') === true
    }

    /**
     * Delete a step from the program
     * @param {number} stepIndex - Global step index to delete
     * @returns {{success: boolean, newDsl?: string, deletedSurfaceName?: string, error?: string}}
     */
    deleteStep(stepIndex) {
        if (!this._renderer?.currentDsl) {
            return { success: false, error: 'no DSL available' }
        }

        const currentDsl = this._renderer.currentDsl

        const result = this._withEditionForDsl(currentDsl, (legacyEdition) => {
            let compiled
            try {
                compiled = compile(currentDsl)
            } catch (err) {
                return { success: false, error: `DSL syntax error: ${formatErrorMessage(err)}` }
            }

            if (!compiled?.plans) {
                return { success: false, error: 'compilation failed' }
            }

            let globalStepIndex = 0
            let found = false
            let deletedSurfaceName = null

            this._applyRoutingOverridesToCompiled(compiled)
            const overrides = this._buildParameterOverrides()
            const steps = [...chainPlans(compiled.plans)].flatMap(({ plan }) => plan.chain)
            for (const { plan, plans, index } of chainPlans(compiled.plans)) {

                for (let s = 0; s < plan.chain.length; s++) {
                    if (globalStepIndex === stepIndex) {
                        const deletedStep = plan.chain[s]

                        // Deleting a starter effect should remove the entire chain
                        if (s === 0 && deletedStep && !deletedStep.builtin) {
                            const namespace = deletedStep.namespace?.namespace || deletedStep.namespace?.resolved || null
                            const def = this._resolveEffectDef(deletedStep.op, namespace)
                            const deletedIsStarter = !!(def && isStarterEffect({ instance: def }))

                            if (deletedIsStarter) {
                                // Track the surface this chain was writing to
                                if (plan.write) {
                                    deletedSurfaceName = typeof plan.write === 'object' ? plan.write.name : plan.write
                                }
                                plans.splice(index, 1)
                                found = true
                                break
                            }
                        }

                        plan.chain.splice(s, 1)

                        if (plan.chain.length === 0) {
                            // Track the surface this chain was writing to
                            if (plan.write) {
                                deletedSurfaceName = typeof plan.write === 'object' ? plan.write.name : plan.write
                            }
                            plans.splice(index, 1)
                        } else {
                            // Check if only _write nodes remain - if so, delete the plan
                            const hasNonWriteStep = plan.chain.some(step =>
                                !(step.builtin && (step.op === '_write' || step.op === '_write3d'))
                            )
                            if (!hasNonWriteStep) {
                                if (plan.write) {
                                    deletedSurfaceName = typeof plan.write === 'object' ? plan.write.name : plan.write
                                }
                                plans.splice(index, 1)
                            }
                        }
                        found = true
                        break
                    }
                    globalStepIndex++
                }
                if (found) break
            }

            if (!found) {
                return { success: false, error: 'step not found' }
            }

            // Regenerate DSL
            const enums = legacyEdition?.enumStore?.frozen || this._renderer?.enums || null
            let newDsl
            try {
                const remaining = [...chainPlans(compiled.plans)].flatMap(({ plan }) => plan.chain)
                const removed = steps.length - remaining.length
                const values = steps.map((_, i) => overrides[i])
                values.splice(stepIndex, removed)
                newDsl = unparse(compiled, { ...values }, {
                    ...(enums ? { enums } : {}),
                    getEffectDef: (name, ns) => this._resolveEffectDef(name, ns)
                })
            } catch (err) {
                return { success: false, error: `Failed to generate DSL: ${formatErrorMessage(err)}` }
            }

            return { success: true, newDsl, deletedSurfaceName }
        })

        if (!result.success) {
            return result
        }

        this.clearRoutingOverrides()
        this.fromDsl(result.newDsl)

        return result
    }

    /**
     * Insert a step into the program
     * @param {number} afterStepIndex - Insert after this step (-1 for beginning of first chain)
     * @param {string} effectId - Effect identifier (e.g., "filter/bloom")
     * @returns {{success: boolean, newDsl?: string, newStepIndex?: number, error?: string}}
     */
    insertStep(afterStepIndex, effectId) {
        if (!this._renderer?.currentDsl) {
            return { success: false, error: 'no DSL available' }
        }
        if (typeof effectId !== 'string' || !effectId) {
            return { success: false, error: 'invalid effect id' }
        }

        const currentDsl = this._renderer.currentDsl

        const result = this._withEditionForDsl(currentDsl, (legacyEdition) => {
            let compiled
            try {
                compiled = compile(currentDsl)
            } catch (err) {
                return { success: false, error: `DSL syntax error: ${formatErrorMessage(err)}` }
            }

            if (!compiled?.plans) {
                return { success: false, error: 'compilation failed' }
            }

            // Parse effect ID to get namespace and name
            const slashIndex = effectId.indexOf('/')
            const namespace = slashIndex > -1 ? effectId.substring(0, slashIndex) : null
            const effectName = slashIndex > -1 ? effectId.substring(slashIndex + 1) : effectId

            // Modern chains can feed a starter's first matching unset input.
            const effectDef = this._resolveEffectDef(effectId, namespace) ||
                              this._resolveEffectDef(effectName, namespace)
            const inlineStarter = isStarterEffect({ instance: effectDef })
            if (inlineStarter && isLegacy1xEdition(compiled)) {
                return { success: false, error: `Cannot insert starter effect '${effectId}' mid-chain` }
            }

            // Ensure namespace is in search directives
            if (namespace && (!compiled.searchNamespaces || !compiled.searchNamespaces.includes(namespace))) {
                compiled.searchNamespaces = [...(compiled.searchNamespaces || []), namespace]
            }

            // Find the target step location
            let globalStepIndex = 0
            let targetPlanIndex = -1
            let targetChainIndex = -1

            const chains = [...chainPlans(compiled.plans)].map(({ plan }) => plan)
            for (let p = 0; p < chains.length; p++) {
                const plan = chains[p]

                for (let s = 0; s < plan.chain.length; s++) {
                    if (globalStepIndex === afterStepIndex) {
                        targetPlanIndex = p
                        targetChainIndex = s
                        break
                    }
                    globalStepIndex++
                }
                if (targetPlanIndex >= 0) break
            }

            if (targetPlanIndex < 0 && afterStepIndex >= 0) {
                return { success: false, error: `Step index ${afterStepIndex} not found` }
            }

            // Handle special case: afterStepIndex = -1 means insert at beginning
            if (afterStepIndex < 0) {
                targetPlanIndex = 0
                targetChainIndex = 0  // Keep the chain starter first.
            }

            const targetChain = chains[targetPlanIndex]?.chain
            if (!targetChain) {
                return { success: false, error: 'Target chain not found' }
            }

            // Find max temp index for new step
            let maxTemp = 0
            for (const plan of chains) {
                for (const step of plan.chain) {
                    if (typeof step.temp === 'number' && step.temp > maxTemp) {
                        maxTemp = step.temp
                    }
                }
            }

            // Create the new step AST node
            const newStep = {
                op: effectName,
                args: {},
                temp: maxTemp + 1
            }

            // Add namespace if present
            if (namespace) {
                newStep.namespace = { namespace }
                if (inlineStarter) {
                    const first = compiled.searchNamespaces.find(ns => getEffect(`${ns}.${effectName}`))
                    if (first && first !== namespace) newStep.namespace = { resolved: namespace, fromOverride: true }
                }
            }

            // Determine insert position (after target, before any _write)
            let insertPosition = targetChainIndex + 1
            if (targetChain[targetChainIndex]?.builtin && (targetChain[targetChainIndex].op === '_write' || targetChain[targetChainIndex].op === '_write3d')) {
                insertPosition = targetChainIndex
            }

            if (inlineStarter) {
                // Image filters and skipped draws do not end a particle or
                // volume segment. Follow the declared resources back to its owner or draw.
                let volume = false
                let particles = false
                for (let i = insertPosition - 1; i >= 0; i--) {
                    const step = targetChain[i]
                    if (ownProp(step.args, '_skip') === true) continue
                    if (step.builtin) {
                        if (step.op !== '_read' && step.op !== '_read3d') continue
                        volume = step.op === '_read3d'
                        break
                    }
                    const upstream = getEffect(step.op)
                    const groups = ownProp(upstream, 'cooperatingGroups')
                    const xyz = Array.isArray(groups) && groups.find(group => ownProp(ownProp(group, 'resources'), 'global_xyz'))
                    if (xyz || ownProp(upstream, 'outputXyz')) {
                        particles = !xyz || xyz.resources.global_xyz !== 'read'
                        break
                    }
                    const output = ownProp(upstream, 'outputTex3d')
                    if (output || step.inlineStarter) {
                        volume = Boolean(output && output !== 'inputTex3d')
                        break
                    }
                }
                if (particles || Boolean(ownProp(effectDef, 'outputTex3d')) !== volume) {
                    return { success: false, error: `Cannot insert '${effectId}' after '${targetChain[insertPosition - 1]?.op}'` }
                }
                newStep.inlineStarter = true
            }

            let newStepIndex = insertPosition
            for (let p = 0; p < targetPlanIndex; p++) {
                newStepIndex += chains[p].chain.length
            }
            this._applyRoutingOverridesToCompiled(compiled)
            const overrides = this._buildParameterOverrides()
            const values = chains.flatMap(plan => plan.chain).map((_, i) => overrides[i])
            values.splice(newStepIndex, 0, {})
            targetChain.splice(insertPosition, 0, newStep)

            // Regenerate DSL
            const enums = legacyEdition?.enumStore?.frozen || this._renderer?.enums || null
            let newDsl
            try {
                newDsl = unparse(compiled, { ...values }, {
                    ...(enums ? { enums } : {}),
                    getEffectDef: (name, ns) => this._resolveEffectDef(name, ns)
                })
            } catch (err) {
                return { success: false, error: `Failed to generate DSL: ${formatErrorMessage(err)}` }
            }

            return { success: true, newDsl, newStepIndex }
        })

        if (!result.success) {
            return result
        }

        this.clearRoutingOverrides()
        this.fromDsl(result.newDsl)

        return result
    }

    // =========================================================================
    // Structure Access Methods
    // =========================================================================

    /**
     * Get effect chain structure
     * @returns {Array} Array of EffectInfo objects
     */
    getStructure() {
        return [...this._structure]
    }

    /**
     * Get the compiled program (for routing, plan indices, etc.)
     * @returns {object|null} Compiled program or null
     */
    getCompiled() {
        return this._compiled
    }

    /**
     * Get effect definition for a step
     * @param {string} stepKey - Step identifier
     * @returns {object|null} Effect definition or null
     */
    getEffectDef(stepKey) {
        return this._stepStates.get(stepKey)?.effectDef || null
    }

    *_controlPasses(step) {
        if (!Number.isInteger(step.stepIndex) || typeof step.effectKey !== 'string') return
        const passes = this._renderer?.pipeline?.graph?.passes
        const count = Array.isArray(passes) ? passes.length : 0
        for (let i = 0; i < count; i++) {
            if (!Object.hasOwn(passes, i)) continue
            const pass = passes[i]
            if (ownProp(pass, 'stepIndex') === step.stepIndex && ownProp(pass, 'effectKey') === step.effectKey) yield pass
        }
    }

    /**
     * Values for enabledBy. Keep live drivers intact, resolve validated literal
     * aliases and read the textures the shader sees without changing the DSL.
     */
    getControlValues(stepKey) {
        const step = this._stepStates.get(stepKey)
        if (!step) return {}
        const args = this._structure[step.stepIndex]?.args
        const values = { ...step.values }
        let hasTemp = false
        for (const [key, raw] of Object.entries(values)) {
            if (ownProp(raw, 'kind') === 'temp') hasTemp = true
            const name = ownProp(raw, '_varRef')
            const arg = ownProp(args, key)
            if (typeof name === 'string' && ownProp(arg, '_varRef') === name &&
                ownProp(arg, 'value') !== undefined && !isAutomationDescriptor(arg)) {
                values[key] = arg.value
            }
            if (ownProp(values[key], 'kind') === 'output' && ownProp(values[key], 'name') === 'none') values[key] = 'none'
        }
        for (const pass of this._controlPasses(step)) {
            const inline = ownProp(pass, 'inlineInputs')
            const bindings = ownProp(pass, 'inputs')
            if (isPlainRecord(inline)) {
                for (const [key, value] of Object.entries(inline)) defineOwn(values, key, value)
            }
            // An explicitly nested producer may be skipped. Its sampler can
            // have a different name from the DSL argument (e.g. inputTex).
            if (hasTemp) {
                const id = ownProp(pass, 'id')
                const index = typeof id === 'string' && id.match(/_pass_(\d+)$/)?.[1]
                const definitions = ownProp(step.effectDef, 'passes')
                if (index && Array.isArray(definitions) && Object.hasOwn(definitions, index)) {
                    const inputs = ownProp(definitions[index], 'inputs')
                    for (const [sampler, param] of Object.entries(inputs ?? {})) {
                        if (typeof param === 'string' && ownProp(ownProp(values, param), 'kind') === 'temp' &&
                            ownProp(bindings, sampler) === 'none') values[param] = 'none'
                    }
                }
            }
            const active = ownProp(ownProp(pass, 'uniforms'), 'diffuseActive')
            const map = ownProp(bindings, 'diffuseTex')
            if (active !== undefined && map !== undefined) defineOwn(values, 'diffuseTex', active ? map : 'none')
        }
        // Later particle writers skip source placement. Keep the authored mix
        // and its driver in the step so they resume when this flow leads again.
        if (Object.hasOwn(values, 'sourceMix') && this.isControlActiveInChain(stepKey, 'sourceMix') === false) {
            values.sourceMix = 0
        }
        return values
    }

    /**
     * A flow can place newborns only when it is the first particle writer.
     * The compiler resolves writers and emitter depth across skipped steps and subchains.
     * @returns {boolean|undefined} undefined for controls without a chain dependency
     */
    isControlActiveInChain(stepKey, paramKey) {
        if (paramKey !== 'sourceMix' && paramKey !== 'width') return
        const step = this._stepStates.get(stepKey)
        if (typeof step?.effectKey !== 'string' || !step.effectKey.startsWith('flows.')) return
        if (paramKey === 'width' && !depthOnlyWidths.has(step.effectKey)) return
        for (const pass of this._controlPasses(step)) {
            if (!ownProp(ownProp(pass, 'outputs'), 'outXYZ')) continue
            const uniforms = ownProp(pass, 'uniforms')
            // The pipeline broadcasts the owning emitter's depth here. Only a
            // known zero is flat. A live driver can move off zero on any frame.
            if (paramKey === 'width') return ownProp(uniforms, 'particleDepth') !== 0
            return ownProp(uniforms, 'particleAdvanced') !== 1
        }
        return true
    }

    /**
     * Get step count
     * @returns {number}
     */
    get stepCount() {
        return this._stepStates.size
    }

    /**
     * Get all step keys
     * @returns {string[]}
     */
    getStepKeys() {
        return [...this._stepStates.keys()]
    }

    /**
     * Get all step values as a plain object keyed by stepKey
     * Used for passing to renderer.applyStepParameterValues()
     * @returns {Object<string, Object<string, any>>}
     */
    getAllStepValues() {
        const result = {}
        for (const [stepKey, stepState] of this._stepStates) {
            defineOwn(result, stepKey, { ...stepState.values })
        }
        return result
    }

    // =========================================================================
    // Routing Override Methods
    // =========================================================================

    /**
     * Set write target override for a plan
     * @param {number} planIndex - Plan index
     * @param {string} target - Target surface name
     */
    setWriteTarget(planIndex, target) {
        if (!isRoute(target)) return
        this._writeTargetOverrides.set(planIndex, target)
        this.emit('change', { type: 'routing', key: 'writeTarget', planIndex, value: target })
    }

    /**
     * Get write target override for a plan
     * @param {number} planIndex - Plan index
     * @returns {string|undefined}
     */
    getWriteTarget(planIndex) {
        return this._writeTargetOverrides.get(planIndex)
    }

    /**
     * Set write target override for a mid-chain write step
     * @param {number} stepIndex - Step index
     * @param {string} target - Target surface name
     */
    setWriteStepTarget(stepIndex, target) {
        if (!isRoute(target)) return
        this._writeStepTargetOverrides.set(stepIndex, target)
        this.emit('change', { type: 'routing', key: 'writeStepTarget', stepIndex, value: target })
    }

    /**
     * Get write target override for a mid-chain write step
     * @param {number} stepIndex - Step index
     * @returns {string|undefined}
     */
    getWriteStepTarget(stepIndex) {
        return this._writeStepTargetOverrides.get(stepIndex)
    }

    /**
     * Set read source override for a step
     * @param {number} stepIndex - Step index
     * @param {string} source - Source surface name
     */
    setReadSource(stepIndex, source) {
        if (!isRoute(source)) return
        this._readSourceOverrides.set(stepIndex, source)
        this.emit('change', { type: 'routing', key: 'readSource', stepIndex, value: source })
    }

    /**
     * Get read source override for a step
     * @param {number} stepIndex - Step index
     * @returns {string|undefined}
     */
    getReadSource(stepIndex) {
        return this._readSourceOverrides.get(stepIndex)
    }

    /**
     * Set 3D volume read override
     * @param {number} stepIndex - Step index
     * @param {string} volume - Volume name
     */
    setRead3dVolume(stepIndex, volume) {
        if (!isRoute(volume)) return
        this._read3dVolOverrides.set(stepIndex, volume)
        this.emit('change', { type: 'routing', key: 'read3dVol', stepIndex, value: volume })
    }

    /**
     * Set 3D geometry read override
     * @param {number} stepIndex - Step index
     * @param {string} geometry - Geometry name
     */
    setRead3dGeometry(stepIndex, geometry) {
        if (!isRoute(geometry)) return
        this._read3dGeoOverrides.set(stepIndex, geometry)
        this.emit('change', { type: 'routing', key: 'read3dGeo', stepIndex, value: geometry })
    }

    /**
     * Set 3D volume write override
     * @param {number} stepIndex - Step index
     * @param {string} volume - Volume name
     */
    setWrite3dVolume(stepIndex, volume) {
        if (!isRoute(volume)) return
        this._write3dVolOverrides.set(stepIndex, volume)
        this.emit('change', { type: 'routing', key: 'write3dVol', stepIndex, value: volume })
    }

    /**
     * Set 3D geometry write override
     * @param {number} stepIndex - Step index
     * @param {string} geometry - Geometry name
     */
    setWrite3dGeometry(stepIndex, geometry) {
        if (!isRoute(geometry)) return
        this._write3dGeoOverrides.set(stepIndex, geometry)
        this.emit('change', { type: 'routing', key: 'write3dGeo', stepIndex, value: geometry })
    }

    /**
     * Set render target override
     * @param {string} target - Target surface name
     */
    setRenderTarget(target) {
        if (!isRoute(target)) return
        this._renderTargetOverride = target
        this.emit('change', { type: 'routing', key: 'renderTarget', value: target })
    }

    /**
     * Get render target override
     * @returns {string|null}
     */
    getRenderTarget() {
        return this._renderTargetOverride
    }

    /**
     * Clear all routing overrides
     */
    clearRoutingOverrides() {
        this._writeTargetOverrides.clear()
        this._writeStepTargetOverrides.clear()
        this._readSourceOverrides.clear()
        this._read3dVolOverrides.clear()
        this._read3dGeoOverrides.clear()
        this._write3dVolOverrides.clear()
        this._write3dGeoOverrides.clear()
        this._renderTargetOverride = null
    }

    // =========================================================================
    // Media Metadata
    // =========================================================================

    /**
     * Set media input metadata for a step.
     * Stores metadata only - actual resources managed by UI layer.
     * @param {number} stepIndex - Step index
     * @param {object} metadata - Media metadata
     * @param {string} metadata.type - Media type ('image', 'video', 'camera')
     * @param {string} metadata.textureId - Texture identifier
     * @param {number[]} [metadata.dimensions] - [width, height]
     * @param {string} [metadata.filename] - Original filename (for images/videos)
     */
    setMediaInput(stepIndex, metadata) {
        this._mediaInputs.set(stepIndex, metadata)
        this.emit('mediachange', { stepIndex, metadata })
    }

    /**
     * Get media input metadata for a step
     * @param {number} stepIndex - Step index
     * @returns {object|undefined} Media metadata
     */
    getMediaInput(stepIndex) {
        return this._mediaInputs.get(stepIndex)
    }

    /**
     * Remove media input metadata for a step
     * @param {number} stepIndex - Step index
     */
    removeMediaInput(stepIndex) {
        this._mediaInputs.delete(stepIndex)
        this.emit('mediachange', { stepIndex, metadata: null })
    }

    /**
     * Get all media input metadata
     * @returns {Map<number, object>}
     */
    getAllMediaInputs() {
        return new Map(this._mediaInputs)
    }

    /**
     * Set text input metadata for a step.
     * Stores text canvas state - actual canvas managed by UI layer.
     * @param {number} stepIndex - Step index
     * @param {object} metadata - Text metadata
     * @param {string} metadata.text - Text content
     * @param {string} metadata.font - Font name
     * @param {string} [metadata.fontStyle] - Font style/weight
     * @param {number} [metadata.size] - Font size
     * @param {string} [metadata.color] - Text color
     * @param {string} [metadata.justify] - Text alignment
     * @param {number[]} [metadata.dimensions] - Canvas [width, height]
     */
    setTextInput(stepIndex, metadata) {
        this._textInputs.set(stepIndex, metadata)
        this.emit('textchange', { stepIndex, metadata })
    }

    /**
     * Get text input metadata for a step
     * @param {number} stepIndex - Step index
     * @returns {object|undefined} Text metadata
     */
    getTextInput(stepIndex) {
        return this._textInputs.get(stepIndex)
    }

    /**
     * Remove text input metadata for a step
     * @param {number} stepIndex - Step index
     */
    removeTextInput(stepIndex) {
        this._textInputs.delete(stepIndex)
        this.emit('textchange', { stepIndex, metadata: null })
    }

    /**
     * Get all text input metadata
     * @returns {Map<number, object>}
     */
    getAllTextInputs() {
        return new Map(this._textInputs)
    }

    // =========================================================================
    // Pipeline Integration
    // =========================================================================

    /**
     * Set renderer reference
     * @param {object} renderer - CanvasRenderer instance
     */
    setRenderer(renderer) {
        this._renderer = renderer
    }

    /**
     * Apply current state to pipeline uniforms
     * Called automatically after state changes
     */
    applyToPipeline() {
        this._applyToPipeline()
    }

    /**
     * Internal: Apply state to pipeline
     * @private
     */
    _applyToPipeline(reseedSteps = null) {
        if (!this._renderer?.pipeline?.graph?.passes) return

        const pipeline = this._renderer.pipeline

        // Track whether any chain-scoped param changed so we know to re-resolve
        // texture dimensions (e.g. screenDivide:'zoom' → zoom_chain_N).
        // Keep in sync with canvas.applyParameterValues / applyStepParameterValues.
        let scopedParamChanged = false

        for (const [stepKey, stepState] of this._stepStates) {
            const match = stepKey.match(/^step_(\d+)$/)
            if (!match) continue
            const stepIndex = parseInt(match[1], 10)

            // Find passes for this step
            const stepPasses = pipeline.graph.passes.filter(pass => {
                if (!pass.id) return false
                const passMatch = pass.id.match(/^node_(\d+)_/)
                return passMatch && parseInt(passMatch[1], 10) === stepIndex
            })

            if (stepPasses.length === 0) continue

            const effectDef = stepState.effectDef

            for (const pass of stepPasses) {
                if (!pass.uniforms) continue

                // Deferred palette expansion: collect during param loop, apply after
                // so expanded values aren't overwritten by default param values
                let paletteExpansion = null

                for (const [paramName, value] of Object.entries(stepState.values)) {
                    if (value === undefined || value === null) continue
                    if (paramName.startsWith('_')) continue  // Skip internal flags

                    const globals = effectDef?.globals
                    const spec = globals && typeof globals === 'object' && Object.hasOwn(globals, paramName)
                        ? globals[paramName]
                        : undefined
                    if (isRuntimeIntegerFunction(value, spec, pipeline.graph)) continue
                    const uniformName = spec?.uniform || paramName

                    if (isAutomationBound(value)) {
                        writeBoundVectorComponents(pass, paramName, uniformName, value)
                        continue
                    }

                    // Convert value for uniform if renderer has the method
                    let converted = value
                    if (this._renderer.convertParameterForUniform) {
                        converted = this._renderer.convertParameterForUniform(value, spec)
                    }

                    // A pass may feed a renamed shader uniform from this
                    // param (runtime/uniform-aliases.js).
                    writeUniformAliases(pass, paramName, uniformName, converted)

                    if (Object.hasOwn(pass.uniforms, uniformName)) {
                        // Consumer passes inherit volumeSize/stateSize from the upstream
                        // source emitter — their step-state default is stale.
                        // Writing it would clobber the chain-scoped variant via
                        // the scopedParams propagation below.
                        if (uniformName === 'volumeSize' && pass.inheritsVolumeSize) continue
                        if (uniformName === 'stateSize' && pass.inheritsStateSize) continue

                        pass.uniforms[uniformName] = Array.isArray(converted)
                            ? converted.slice()
                            : converted

                        // Propagate to chain-scoped variant so resolveDimension()
                        // sees the per-effect value (e.g. zoom → zoom_chain_N),
                        // and broadcast to other chain members so atlas sizing
                        // stays consistent and consumer shaders pick up the new
                        // size (volumeSize specifically).
                        if (pass.scopedParams && typeof pass.scopedParams === 'object' &&
                            Object.hasOwn(pass.scopedParams, uniformName) && pass.scopedParams[uniformName]) {
                            const scopedName = pass.scopedParams[uniformName]
                            pass.uniforms[scopedName] = pass.uniforms[uniformName]
                            scopedParamChanged = true
                            pipeline.broadcastChainScopedParam(pass, uniformName, scopedName)
                        }
                    }

                    // Legacy classicNoisedeck palette expansion:
                    // Defer to after param loop so expanded values take precedence
                    if (spec?.type === 'palette') {
                        paletteExpansion = expandPalette(converted)
                    }
                }

                // Apply palette expansion after all params are written
                if (paletteExpansion) {
                    for (const [uName, uValue] of Object.entries(paletteExpansion)) {
                        if (Object.hasOwn(pass.uniforms, uName)) {
                            pass.uniforms[uName] = Array.isArray(uValue)
                                ? uValue.slice()
                                : uValue
                        }
                    }
                }
            }

            // Trigger async effect regen if any non-alpha param changed for this node
            if (pipeline.checkAsyncRegen && stepPasses.length > 0) {
                const nodeId = stepPasses[0].nodeId
                const effectKey = stepPasses[0].effectKey
                if (nodeId && effectKey) {
                    pipeline.checkAsyncRegen(nodeId, effectKey, stepState.values)
                }
            }
        }

        // An edit steps a paused simulation once, after the new values are installed.
        const owners = new Set()
        if (reseedSteps) {
            for (const key of reseedSteps) {
                const owner = this._positionOwner(key)
                if (owner) owners.add(owner)
            }
        }
        if (!owners.size) pipeline.markEdit?.()
        for (const owner of owners) pipeline.markEdit?.(owner)

        // A chain-scoped param (e.g. zoom_chain_N) drives screenDivide-sized
        // simulation buffers. When any changes, recompute affected texture
        // dimensions; recreateTextures is a no-op for unchanged sizes.
        if (scopedParamChanged && pipeline.recreateTextures) {
            pipeline.recreateTextures(pipeline.collectDefaultUniforms())
        }

        // stateSize → scoped pipeline.setUniform('stateSize_node_N', ...).
        // Each pointsEmit has its own particle pipeline with node-scoped textures,
        // so the per-step value goes directly to its own uniform key. (volumeSize
        // is handled above via broadcastChainScopedParam because consumers inherit
        // it from the upstream emitter; zoom is chain-scoped at expand time but
        // each effect owns its own zoom and the scopedParamChanged →
        // recreateTextures path covers it without needing a broadcast.)
        if (pipeline.setUniform) {
            for (const [stepKey, stepState] of this._stepStates) {
                if (Object.hasOwn(stepState.values, 'stateSize') && !isAutomationBound(stepState.values.stateSize)) {
                    const match = stepKey.match(/^step_(\d+)$/)
                    if (match) {
                        const stepIdx = parseInt(match[1], 10)
                        const inheritsStateSize = pipeline.graph.passes.some(pass => {
                            if (!pass.id || !pass.inheritsStateSize) return false
                            const passMatch = pass.id.match(/^node_(\d+)_/)
                            return passMatch && parseInt(passMatch[1], 10) === stepIdx
                        })
                        // Downstream particle steps inherit stateSize from their
                        // upstream emitter; never push a stale local default.
                        if (inheritsStateSize) continue
                        // An emitter keyed by its `_id:` scopes stateSize by its key.
                        const nodeId = `node_${match[1]}`
                        const stateId = pipeline.stateIdOf?.(nodeId) ?? nodeId
                        pipeline.setUniform(`stateSize_${stateId}`, stepState.values.stateSize)
                    }
                }
            }
        }
    }

    // =========================================================================
    // Serialization
    // =========================================================================

    /**
     * Serialize full state for persistence
     * @returns {object} Serialized state
     */
    serialize() {
        const stepStates = {}
        for (const [key, state] of this._stepStates) {
            defineOwn(stepStates, key, {
                effectKey: state.effectKey,
                values: { ...state.values },
                _skip: ownProp(state.values, '_skip')
            })
        }

        return {
            version: 1,
            dsl: this._renderer?.currentDsl || '',
            stepStates,
            overrides: {
                writeTargets: Object.fromEntries(this._writeTargetOverrides),
                writeStepTargets: Object.fromEntries(this._writeStepTargetOverrides),
                readSources: Object.fromEntries(this._readSourceOverrides),
                read3dVol: Object.fromEntries(this._read3dVolOverrides),
                read3dGeo: Object.fromEntries(this._read3dGeoOverrides),
                write3dVol: Object.fromEntries(this._write3dVolOverrides),
                write3dGeo: Object.fromEntries(this._write3dGeoOverrides),
                renderTarget: this._renderTargetOverride
            },
            mediaInputs: Object.fromEntries(this._mediaInputs),
            textInputs: Object.fromEntries(this._textInputs)
        }
    }

    /**
     * Deserialize state from persistence
     * @param {object} data - Serialized state
     */
    deserialize(data) {
        if (!isPlainRecord(data)) return

        const version = ownProp(data, 'version')
        if (version !== 1) {
            console.warn('[ProgramState] Unknown serialization version:', version)
        }

        // Saved step values can override compile-time defines even without a DSL change.
        const dataDsl = ownProp(data, 'dsl')
        const changingDsl = typeof dataDsl === 'string' && dataDsl && this._renderer && this._renderer.currentDsl !== dataDsl
        const recompileKeyBefore = changingDsl ? this._recompileKeyOf(this._tryCompile(this._renderer.currentDsl)) : null
        const definesBefore = this._defineValues(recompileKeyBefore !== null)

        // Restore overrides (JSON/Object.fromEntries stringifies numeric Map keys)
        const overrides = ownProp(data, 'overrides')
        this._writeTargetOverrides = restoreIndexMap(ownProp(overrides, 'writeTargets'), isRoute)
        this._writeStepTargetOverrides = restoreIndexMap(ownProp(overrides, 'writeStepTargets'), isRoute)
        this._readSourceOverrides = restoreIndexMap(ownProp(overrides, 'readSources'), isRoute)
        this._read3dVolOverrides = restoreIndexMap(ownProp(overrides, 'read3dVol'), isRoute)
        this._read3dGeoOverrides = restoreIndexMap(ownProp(overrides, 'read3dGeo'), isRoute)
        this._write3dVolOverrides = restoreIndexMap(ownProp(overrides, 'write3dVol'), isRoute)
        this._write3dGeoOverrides = restoreIndexMap(ownProp(overrides, 'write3dGeo'), isRoute)
        const renderTarget = ownProp(overrides, 'renderTarget')
        this._renderTargetOverride = isRoute(renderTarget) ? renderTarget : null

        // Restore media/text metadata
        this._mediaInputs = restoreIndexMap(ownProp(data, 'mediaInputs'))
        this._textInputs = restoreIndexMap(ownProp(data, 'textInputs'))

        // Load DSL (this rebuilds stepStates from structure). A snapshot can
        // hold another program than the compiled one, as an undo across an
        // added or removed step or across a reseed does. Make it the
        // renderer's current program, so toDsl(), serialize() and getSeed()
        // describe it, and ask the host to recompile once the state is
        // restored when its structure or a compile-time define differs.
        const rawStepStates = ownProp(data, 'stepStates')
        const stepStates = isPlainRecord(rawStepStates) ? rawStepStates : {}
        let reseedSteps
        let programChanged = false
        if (typeof dataDsl === 'string' && dataDsl) {
            if (changingDsl) {
                if (recompileKeyBefore === null) programChanged = this.wouldChangeStructure(dataDsl)
                this._renderer.currentDsl = dataDsl
            }
            reseedSteps = this._loadDsl(dataDsl, stepStates)
        }

        // Override stepState values from serialized data
        reseedSteps ??= new Set()
        for (const [key, savedState] of Object.entries(stepStates)) {
            const stepState = this._stepStates.get(key)
            const savedValues = ownProp(savedState, 'values')
            if (stepState && isPlainRecord(savedValues)) {
                this._updateResolvedValues(key, stepState, savedValues, reseedSteps)
            }
        }

        if (!programChanged && this._defineValues(recompileKeyBefore !== null) !== definesBefore) programChanged = true
        if (recompileKeyBefore !== null) {
            const recompileKeyAfter = this._recompileKeyOf(this._compiled)
            if (recompileKeyAfter !== recompileKeyBefore) programChanged = true
        }

        this._applyToPipeline(reseedSteps)
        this.emit('load', { structure: this._structure })
        if (programChanged) this.emit('recompileNeeded')
    }

    // =========================================================================
    // Validation and Helper Methods
    // =========================================================================

    /**
     * Validate and coerce a value based on parameter spec
     * @param {*} value - Value to validate
     * @param {object} spec - Parameter specification
     * @returns {*} Validated/coerced value
     * @private
     */
    _validateValue(value, spec) {
        if (!isPlainRecord(spec)) return value

        // Preserve automation configs (oscillator, midi, audio) untouched, and a
        // vector with a bound component
        if (isAutomationDescriptor(value) || (Array.isArray(value) && isAutomationBound(value))) {
            return value
        }

        const normalizeVector = (raw, len, fallback) => {
            const def = isVector(fallback) ? fallback : []
            const hasVector = isVector(raw)
            const out = new Array(len)
            for (let i = 0; i < len; i++) {
                const defVal = i < def.length && Object.hasOwn(def, i) ? safeNumber(def[i]) : 0
                const safeDef = Number.isFinite(defVal) ? defVal : 0
                if (hasVector && i < raw.length && Object.hasOwn(raw, i)) {
                    const parsed = safeParseFloat(raw[i])
                    out[i] = Number.isFinite(parsed) ? parsed : safeDef
                } else {
                    out[i] = safeDef
                }
            }
            return out
        }

        const specType = ownProp(spec, 'type')
        const specDefault = ownProp(spec, 'default')
        const specMin = ownProp(spec, 'min')
        const specMax = ownProp(spec, 'max')

        switch (specType) {
            case 'float': {
                const parsed = safeParseFloat(value)
                if (Number.isFinite(parsed)) {
                    value = parsed
                } else {
                    const fallback = safeNumber(specDefault ?? 0)
                    value = Number.isFinite(fallback) ? fallback : 0
                }
                if (Number.isFinite(specMin)) value = Math.max(specMin, value)
                if (Number.isFinite(specMax)) value = Math.min(specMax, value)
                return value
            }

            case 'int': {
                let raw
                if (typeof value === 'boolean') {
                    raw = value ? 1 : 0
                } else if (typeof value === 'number') {
                    raw = value
                } else if (typeof value === 'string' && value.trim() !== '') {
                    raw = Number(value)
                } else {
                    raw = NaN
                }
                const coerced = coerceDiscreteInt(raw, { min: specMin, max: specMax })
                if (!coerced.ok) {
                    const fallback = coerceDiscreteInt(specDefault ?? 0, { min: specMin, max: specMax })
                    return fallback.ok ? fallback.value : 0
                }
                return coerced.value
            }

            case 'boolean':
                return Boolean(value)

            case 'vec2':
                return normalizeVector(value, 2, specDefault)

            case 'vec3':
                return normalizeVector(value, 3, specDefault)

            case 'vec4':
                return normalizeVector(value, 4, specDefault)

            case 'color': {
                if (typeof value === 'string' && value.startsWith('#')) {
                    const hex = value.slice(1)
                    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
                        value = [...hex].map(channel => parseInt(channel + channel, 16) / 255)
                    } else if (/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(hex)) {
                        value = hex.match(/../g).map(channel => parseInt(channel, 16) / 255)
                    }
                }
                const hasAlpha = (isVector(value) && value.length === 4) || (isVector(specDefault) && specDefault.length === 4)
                return normalizeVector(value, hasAlpha ? 4 : 3, specDefault)
            }

            default:
                return value
        }
    }

    /**
     * Clone a value (for defaults)
     * @param {*} value - Value to clone
     * @returns {*} Cloned value
     * @private
     */
    _cloneValue(value) {
        if (Array.isArray(value)) {
            return Array.from({ length: value.length }, (_, i) => Object.hasOwn(value, i) ? value[i] : undefined)
        }
        if (ArrayBuffer.isView(value) && typedArrayToStringTag) {
            const tag = typedArrayToStringTag.call(value)
            if (tag !== undefined && !value.buffer?.detached) {
                return value.slice()
            }
        }
        if (value && typeof value === 'object') return { ...value }
        return value
    }

    /**
     * Check if two structures match (same effects in same order)
     * @param {Array} a - First structure
     * @param {Array} b - Second structure
     * @returns {boolean} True if structures match
     * @private
     */
    _structuresMatch(a, b) {
        if (!a || !b) return false
        if (a.length !== b.length) return false
        for (let i = 0; i < a.length; i++) {
            if (a[i].effectKey !== b[i].effectKey) return false
        }
        return true
    }

    /**
     * Create an empty step state for a step key
     * @param {string} stepKey - Step identifier
     * @returns {StepState} Empty step state
     * @private
     */
    _createEmptyStepState(stepKey) {
        const match = stepKey.match(/^step_(\d+)$/)
        const stepIndex = match ? parseInt(match[1], 10) : 0

        return {
            effectKey: '',
            effectDef: null,
            stepIndex,
            values: {}
        }
    }

    /**
     * Preserve values by occurrence for structure rebuilding
     * @returns {Map} Map of effectKey -> array of value objects
     * @private
     */
    _preserveValuesByOccurrence() {
        const preserved = new Map()
        for (const [, stepState] of this._stepStates) {
            const effectKey = stepState.effectKey
            if (!preserved.has(effectKey)) {
                preserved.set(effectKey, [])
            }
            preserved.get(effectKey).push({ ...stepState.values })
        }
        return preserved
    }

    /**
     * Rebuild step states from new effect structure
     * @param {Array} effects - Effect info array from DSL parsing
     * @param {Map} preservedValues - Preserved values from previous structure
     * @private
     */
    _rebuildStepStates(effects, preservedValues) {
        const newStepStates = new Map()
        const occurrenceCounts = new Map()

        for (const effect of effects) {
            const stepKey = `step_${effect.stepIndex}`
            const effectKey = effect.effectKey

            // Get effect definition
            const effectDef = this._resolveEffectDef(effectKey, effect.namespace)

            // Track occurrence of this effect type
            const occurrence = occurrenceCounts.get(effectKey) || 0
            occurrenceCounts.set(effectKey, occurrence + 1)

            // Try to restore preserved values for this occurrence
            const preservedForEffect = preservedValues.get(effectKey)
            const preservedVals = preservedForEffect?.[occurrence] || {}

            // Initialize values from defaults, then override with DSL args, then preserved
            const values = {}

            // Start with defaults from effect definition
            const defGlobals = ownProp(effectDef, 'globals')
            if (isPlainRecord(defGlobals)) {
                for (const [paramName, spec] of Object.entries(defGlobals)) {
                    const specDefault = ownProp(spec, 'default')
                    if (specDefault !== undefined) {
                        defineOwn(values, paramName, this._cloneValue(specDefault))
                    }
                }
            }

            // Override with values from DSL args
            const effectArgs = isPlainRecord(effect.args) ? effect.args : null
            if (effectArgs) {
                for (const [paramName, value] of Object.entries(effectArgs)) {
                    defineOwn(values, paramName, this._cloneValue(value))
                }
            }

            // Override with preserved values ONLY for params NOT specified in DSL
            // This preserves slider tweaks for params the user didn't change in DSL,
            // but respects explicit values from pasted/edited DSL
            for (const [paramName, value] of Object.entries(preservedVals)) {
                // Skip if DSL explicitly specifies this param (use DSL value instead)
                if (effectArgs && Object.hasOwn(effectArgs, paramName)) {
                    continue
                }

                // Never restore _skip from preserved values — it's a structural flag
                // that must come from DSL args only. Restoring it by occurrence index
                // causes leaks when effects with the same name are added/removed.
                if (paramName === '_skip') {
                    continue
                }

                if (paramName.startsWith('_') || value !== undefined) {
                    // Don't overwrite automation bindings from DSL with preserved scalar values
                    const dslArg = effectArgs && Object.hasOwn(effectArgs, paramName) ? effectArgs[paramName] : undefined
                    if (isAutomationDescriptor(dslArg)) {
                        continue
                    }
                    defineOwn(values, paramName, this._cloneValue(value))
                }
            }

            newStepStates.set(stepKey, {
                effectKey,
                effectDef,
                stepIndex: effect.stepIndex,
                values
            })
        }

        this._stepStates = newStepStates
    }

    /**
     * Update values from DSL without rebuilding structure
     * @param {Array} effects - Effect info array from DSL parsing
     * @private
     */
    _updateValuesFromDsl(effects, savedSteps = null) {
        const reseedSteps = new Set()
        for (const effect of effects) {
            const stepKey = `step_${effect.stepIndex}`
            const stepState = this._stepStates.get(stepKey)
            if (!stepState) continue

            const args = isPlainRecord(effect.args) ? effect.args : null
            // Undo can restore a slider override that differs from the DSL.
            // Never schedule a restart for the intermediate DSL value.
            const saved = ownProp(ownProp(savedSteps, stepKey), 'values')
            const resolved = isPlainRecord(saved) ? { ...args, ...saved } : args
            if (resolved) this._updateResolvedValues(stepKey, stepState, resolved, reseedSteps)
            if (!args || !Object.hasOwn(args, '_skip')) {
                delete stepState.values._skip
            }
        }
        return reseedSteps
    }

    _updateResolvedValues(stepKey, stepState, args, reseedSteps) {
        const globals = ownProp(stepState.effectDef, 'globals')
        for (const [name, value] of Object.entries(args)) {
            if (Object.hasOwn(stepState.values, name) && valuesDeepEqual(stepState.values[name], value)) continue
            const previous = this.getValue(stepKey, name)
            defineOwn(stepState.values, name, this._cloneValue(value))
            if (this._shouldReseed(globals, ownProp(globals, name), previous, this.getValue(stepKey, name))) {
                reseedSteps.add(stepKey)
            }
        }
    }

    /**
     * Build parameter overrides for DSL generation
     * @returns {object} Parameter overrides keyed by step index
     * @private
     */
    _buildParameterOverrides() {
        const overrides = {}

        for (const [stepKey, stepState] of this._stepStates) {
            const match = stepKey.match(/^step_(\d+)$/)
            if (!match) continue
            const stepIndex = parseInt(match[1], 10)

            // Get original effect info to check for automated parameters
            const effectInfo = this._structure[stepIndex]

            const stepOverrides = {}
            const globals = ownProp(stepState.effectDef, 'globals')
            const rawKwargs = ownProp(effectInfo, 'rawKwargs')
            const effectArgs = ownProp(effectInfo, 'args')
            for (const [paramName, value] of Object.entries(stepState.values)) {
                // Skip internal flags EXCEPT _skip which is a DSL argument
                if (paramName.startsWith('_') && paramName !== '_skip') continue

                // Skip internal-only params (no UI control, set programmatically)
                const spec = ownProp(globals, paramName)
                const uiControl = ownProp(ownProp(spec, 'ui'), 'control')
                if (uiControl === false) continue

                // Skip button params (actions like resetState, not persistent state)
                if (uiControl === 'button') continue

                // Skip untouched automated parameters so original DSL syntax passes through,
                // while still emitting static edits, modified automation, and resetStep() defaults.
                const rawKwarg = ownProp(rawKwargs, paramName)
                const isAutomatedInDsl = isAutomationDescriptor(rawKwarg)

                if (isAutomatedInDsl && valuesDeepEqual(value, ownProp(effectArgs, paramName))) {
                    continue
                }

                // Unwrap automation bindings for DSL (use varRef, not value)
                const varRef = ownProp(value, '_varRef')
                if (varRef) {
                    defineOwn(stepOverrides, paramName, { _varRef: varRef })
                } else {
                    defineOwn(stepOverrides, paramName, value)
                }
            }

            overrides[stepIndex] = stepOverrides
        }

        return overrides
    }

    /**
     * Apply routing overrides to compiled DSL structure
     * @param {object} compiled - Compiled DSL object
     * @private
     */
    _applyRoutingOverridesToCompiled(compiled) {
        if (!compiled?.plans) return

        const plans = [...chainPlans(compiled.plans)].map(({ plan }) => plan)
        // Apply write target overrides (end of chain)
        for (const [planIndex, target] of this._writeTargetOverrides) {
            const plan = plans[planIndex]
            if (plan) {
                const isOutput = target.startsWith('o')
                const ref = { kind: isOutput ? 'output' : 'feedback', name: target }
                plan.write = ref

                // Also update the terminal _write step in the chain, since the
                // unparser uses its args.tex instead of plan.write when the chain
                // ends with a _write step.
                if (plan.chain) {
                    const lastStep = plan.chain[plan.chain.length - 1]
                    if (lastStep?.builtin && lastStep.op === '_write' && lastStep.args) {
                        lastStep.args.tex = ref
                    }
                }
            }
        }

        // Apply mid-chain write step target overrides
        if (this._writeStepTargetOverrides.size > 0) {
            let globalStepIndex = 0
            for (const plan of plans) {
                if (!plan.chain) continue
                for (const step of plan.chain) {
                    if (step.builtin && step.op === '_write' && this._writeStepTargetOverrides.has(globalStepIndex)) {
                        const target = this._writeStepTargetOverrides.get(globalStepIndex)
                        const isOutput = target.startsWith('o')
                        step.args.tex = {
                            kind: isOutput ? 'output' : 'feedback',
                            name: target
                        }
                    }
                    globalStepIndex++
                }
            }
        }

        // Apply read source overrides
        if (this._readSourceOverrides.size > 0) {
            let globalStepIndex = 0
            for (const plan of plans) {
                if (!plan.chain) continue
                for (const step of plan.chain) {
                    if (step.builtin && step.op === '_read' && this._readSourceOverrides.has(globalStepIndex)) {
                        const source = this._readSourceOverrides.get(globalStepIndex)
                        const isOutput = source.startsWith('o')
                        step.args.tex = {
                            kind: isOutput ? 'output' : 'feedback',
                            name: source
                        }
                    }
                    globalStepIndex++
                }
            }
        }

        // Apply read3d volume and geometry overrides
        if (this._read3dVolOverrides.size > 0 || this._read3dGeoOverrides.size > 0) {
            let globalStepIndex = 0
            for (const plan of plans) {
                if (!plan.chain) continue
                for (const step of plan.chain) {
                    if (step.builtin && step.op === '_read3d') {
                        if (this._read3dVolOverrides.has(globalStepIndex)) {
                            const volName = this._read3dVolOverrides.get(globalStepIndex)
                            step.args.tex3d = { kind: 'vol', name: volName }
                        }
                        if (this._read3dGeoOverrides.has(globalStepIndex)) {
                            const geoName = this._read3dGeoOverrides.get(globalStepIndex)
                            step.args.geo = { kind: 'geo', name: geoName }
                        }
                    }
                    globalStepIndex++
                }
            }
        }

        // Apply write3d volume and geometry overrides
        if (this._write3dVolOverrides.size > 0 || this._write3dGeoOverrides.size > 0) {
            let globalStepIndex = 0
            for (const plan of plans) {
                if (!plan.chain) continue
                for (const step of plan.chain) {
                    if (step.builtin && step.op === '_write3d') {
                        if (this._write3dVolOverrides.has(globalStepIndex)) {
                            const volName = this._write3dVolOverrides.get(globalStepIndex)
                            step.args.tex3d = { kind: 'vol', name: volName }
                        }
                        if (this._write3dGeoOverrides.has(globalStepIndex)) {
                            const geoName = this._write3dGeoOverrides.get(globalStepIndex)
                            step.args.geo = { kind: 'geo', name: geoName }
                        }
                    }
                    globalStepIndex++
                }
            }
        }

        // Apply render target override
        if (this._renderTargetOverride) {
            if (!compiled.render || typeof compiled.render === 'string') {
                compiled.render = this._renderTargetOverride
            } else {
                compiled.render.target = this._renderTargetOverride
            }
        }
    }
}
