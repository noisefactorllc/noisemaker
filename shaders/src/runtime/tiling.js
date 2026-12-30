/**
 * Program overlap calculation and clamped tile layout helper.
 *
 * Re-exports the pure tiling declaration/inference helpers from
 * `../portable/tiling-spec.js` and adds `evaluateSamplingRadius()`,
 * `computeProgramOverlap()`, and `computeClampedTileLayout()`.
 */

import { compile } from '../lang/index.js'
import stdEnums from '../lang/enums.js'
import { compileScene, compileScenes } from '../rendering/scene-compiler.js'
import { resolveActivePlans } from './expander.js'
import { getEffect } from './registry.js'
import { extractShadersPragma, isLegacy1xEdition } from './shaders-pragma.js'
import {
    TILING_MODES,
    RADIUS_PX_KEYS,
    RADIUS_PARAM_KEYS,
    RADIUS_COMBINE_KEYS,
    validateSamplingRadius,
    validateTilingDeclaration,
    inferEffectTilingRestrictions
} from '../portable/tiling-spec.js'

export {
    TILING_MODES,
    RADIUS_PX_KEYS,
    RADIUS_PARAM_KEYS,
    RADIUS_COMBINE_KEYS,
    validateSamplingRadius,
    validateTilingDeclaration,
    inferEffectTilingRestrictions
}

const SURFACE_REF_PATTERN = /^(o[0-7]|vol[0-7]|geo[0-7]|xyz[0-7]|vel[0-7]|rgba[0-7]|mesh[0-7])$/
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_ADD = Set.prototype.add
const SET_DELETE = Set.prototype.delete
const SET_FOR_EACH = Set.prototype.forEach
const SET_HAS = Set.prototype.has
const SURFACE_KINDS = new Set()
    .add('output').add('source').add('vol').add('geo')
    .add('xyz').add('vel').add('rgba').add('mesh')
const MAX_ARRAY_LENGTH = 0xffffffff
const MAX_BRANCH_DEPTH = 64

function cloneMap(source) {
    const copy = new Map()
    MAP_FOR_EACH.call(source, (value, key) => {
        MAP_SET.call(copy, key, value)
    })
    return copy
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return 0
    const length = value.length
    return Number.isSafeInteger(length) && length >= 0 && length <= MAX_ARRAY_LENGTH ? length : 0
}

function setOwnProperty(target, key, value) {
    if (Object.hasOwn(target, key)) {
        target[key] = value
    } else {
        Object.defineProperty(target, key, {
            __proto__: null,
            value,
            writable: true,
            enumerable: true,
            configurable: true
        })
    }
}

function appendOwnArrayItem(arr, item) {
    Object.defineProperty(arr, arr.length, {
        __proto__: null,
        value: item,
        writable: true,
        enumerable: true,
        configurable: true
    })
}

function copyArray(list) {
    const out = []
    const length = safeArrayLength(list)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(list, i)) appendOwnArrayItem(out, list[i])
    }
    return out
}

function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value)
}

function formatDiagnosticValue(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return `${value}n`
    if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
        return String(value)
    }
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unprintable object]'
        }
    }
}

function resolveEnum(path) {
    if (typeof path !== 'string' || !path.includes('.')) return null
    const parts = path.split('.')
    let cur = stdEnums
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i]
        if (!isRecord(cur) || !Object.hasOwn(cur, part)) return null
        cur = cur[part]
    }
    const rawValue = ownProp(cur, 'value')
    return isFiniteNumber(rawValue) ? rawValue : (isFiniteNumber(cur) ? cur : null)
}

const MAX_AUTOMATION_BOUND_DEPTH = 16
const MAX_SAMPLING_RADIUS_DEPTH = 16
const MAX_TILES = 65536

function isAutomationType(type) {
    return type === 'Oscillator' || type === 'Midi' || type === 'Audio'
}

function isAutomationDescriptor(value) {
    if (!isRecord(value)) return false
    if (Object.hasOwn(value, 'type') && isAutomationType(value.type)) return true
    const ast = Object.hasOwn(value, '_ast') ? value._ast : undefined
    return isAutomationType(ownProp(ast, 'type'))
}

function resolveAutomationFieldBounds(field, fallback, depth, seen) {
    if (isAutomationDescriptor(field)) {
        return resolveAutomationNormalizedBoundsTrusted(field, depth + 1, seen)
    }
    if (isFiniteNumber(field)) {
        return [field, field]
    }
    return [fallback, fallback]
}

function resolveAutomationNormalizedBoundsTrusted(desc, depth = 0, seen = new Set()) {
    if (depth > MAX_AUTOMATION_BOUND_DEPTH || SET_HAS.call(seen, desc)) {
        return [0, 1]
    }
    SET_ADD.call(seen, desc)
    try {
        const { 0: minLo, 1: minHi } = resolveAutomationFieldBounds(Object.hasOwn(desc, 'min') ? desc.min : undefined, 0, depth, seen)
        const { 0: maxLo, 1: maxHi } = resolveAutomationFieldBounds(Object.hasOwn(desc, 'max') ? desc.max : undefined, 1, depth, seen)
        return [
            Math.min(minLo, minHi, maxLo, maxHi),
            Math.max(minLo, minHi, maxLo, maxHi)
        ]
    } finally {
        SET_DELETE.call(seen, desc)
    }
}

function resolveParamBounds(paramName, paramValues, globals, inputs) {
    if (typeof paramName !== 'string') return [0, 0]
    const spec = ownProp(globals, paramName)
    let raw
    if (MAP_HAS.call(inputs, paramName)) {
        raw = MAP_GET.call(inputs, paramName)
    } else {
        raw = isRecord(paramValues) && Object.hasOwn(paramValues, paramName)
            ? paramValues[paramName]
            : ownProp(spec, 'default')
        MAP_SET.call(inputs, paramName, raw)
    }

    if (typeof raw === 'number' && Number.isFinite(raw)) {
        return [raw, raw]
    }
    if (typeof raw === 'string') {
        const choice = ownProp(ownProp(spec, 'choices'), raw)
        if (isFiniteNumber(choice)) return [choice, choice]
        const enumVal = resolveEnum(raw)
        if (isFiniteNumber(enumVal)) return [enumVal, enumVal]
    }
    if (isRecord(raw)) {
        const ownType = Object.hasOwn(raw, 'type') ? raw.type : undefined
        const isAuto = isAutomationType(ownType) || isAutomationType(ownProp(ownProp(raw, '_ast'), 'type'))
        if (isAuto) {
            const { 0: nLo, 1: nHi } = resolveAutomationNormalizedBoundsTrusted(raw, 0, new Set())
            const min = ownProp(spec, 'min')
            const max = ownProp(spec, 'max')
            const type = ownProp(spec, 'type')
            const hasExplicitBounds = isFiniteNumber(min) && isFiniteNumber(max)
            const isNumericRange = (type === 'float' || type === 'int') && !ownProp(spec, 'choices')
            if (hasExplicitBounds || isNumericRange) {
                const rangeMin = isFiniteNumber(min) ? min : 0
                const rangeMax = isFiniteNumber(max) ? max : 100
                const lerp = (t) => {
                    const direct = rangeMin + t * (rangeMax - rangeMin)
                    return Number.isFinite(direct) ? direct : rangeMin * (1 - t) + rangeMax * t
                }
                let vLo = lerp(nLo)
                let vHi = lerp(nHi)
                if (type === 'int') {
                    const specLo = Math.min(rangeMin, rangeMax)
                    const specHi = Math.max(rangeMin, rangeMax)
                    vLo = Math.min(specHi, Math.max(specLo, Math.round(vLo)))
                    vHi = Math.min(specHi, Math.max(specLo, Math.round(vHi)))
                }
                return [Math.min(vLo, vHi), Math.max(vLo, vHi)]
            }
            if (type === 'int') {
                const rLo = Math.round(nLo)
                const rHi = Math.round(nHi)
                return [Math.min(rLo, rHi), Math.max(rLo, rHi)]
            }
            return [Math.min(nLo, nHi), Math.max(nLo, nHi)]
        }
        const rawValue = ownProp(raw, 'value')
        if (isFiniteNumber(rawValue)) return [rawValue, rawValue]
        const rawMin = ownProp(raw, 'min')
        const rawMax = ownProp(raw, 'max')
        if (isFiniteNumber(rawMin) && isFiniteNumber(rawMax)) {
            return [Math.min(rawMin, rawMax), Math.max(rawMin, rawMax)]
        }
        const ownKind = Object.hasOwn(raw, 'kind') ? raw.kind : undefined
        if (ownType === 'OscConfig' || ownType === 'MidiConfig' || ownType === 'AudioConfig' || ownKind === 'var') {
            const lower = ownProp(spec, 'min')
            const upper = ownProp(spec, 'max')
            const fallback = ownProp(spec, 'default')
            const min = isFiniteNumber(lower) ? lower : (isFiniteNumber(fallback) ? fallback : 0)
            const max = isFiniteNumber(upper) ? upper : min
            return [Math.min(min, max), Math.max(min, max)]
        }
    }
    const fallback = ownProp(spec, 'default')
    if (isFiniteNumber(fallback)) return [fallback, fallback]
    return [0, 0]
}

function evaluateSamplingRadiusInner(spec, paramValues, renderScale, globals, depth, seen, inputs = new Map()) {
    if (typeof spec === 'number') {
        return Number.isFinite(spec) && spec > 0 ? spec : 0
    }
    if (!isRecord(spec) || depth > MAX_SAMPLING_RADIUS_DEPTH || SET_HAS.call(seen, spec)) return 0

    if (Object.hasOwn(spec, 'px')) {
        const rawPx = spec.px
        const base = isFiniteNumber(rawPx) && rawPx > 0 ? rawPx : 0
        return ownProp(spec, 'renderScale') ? base * renderScale : base
    }

    if (Object.hasOwn(spec, 'param')) {
        const { 0: lo, 1: hi } = resolveParamBounds(spec.param, paramValues, globals, inputs)
        const rawScale = ownProp(spec, 'scale')
        const rawAdd = ownProp(spec, 'add')
        const rawAbs = ownProp(spec, 'abs')
        const rawUseRenderScale = ownProp(spec, 'renderScale')
        const rawMin = ownProp(spec, 'min')
        const rawMax = ownProp(spec, 'max')
        const scale = isFiniteNumber(rawScale) ? rawScale : 1
        const add = isFiniteNumber(rawAdd) ? rawAdd : 0
        const evalOne = (val) => {
            const v = rawAbs ? Math.abs(val) : val
            let r = v * scale + add
            if (rawUseRenderScale) r *= renderScale
            if (isFiniteNumber(rawMin)) r = Math.max(rawMin, r)
            if (isFiniteNumber(rawMax)) r = Math.min(rawMax, r)
            if (Number.isNaN(r)) return Number.POSITIVE_INFINITY
            return Math.max(0, r)
        }
        let best = Math.max(evalOne(lo), evalOne(hi))
        if (rawAbs && lo < 0 && hi > 0) best = Math.max(best, evalOne(0))
        return best
    }

    SET_ADD.call(seen, spec)
    try {
        const maxItems = ownProp(spec, 'max')
        if (Array.isArray(maxItems)) {
            let maxVal = 0
            const length = safeArrayLength(maxItems)
            for (let i = 0; i < length; i++) {
                if (!Object.hasOwn(maxItems, i)) continue
                maxVal = Math.max(maxVal, evaluateSamplingRadiusInner(maxItems[i], paramValues, renderScale, globals, depth + 1, seen, inputs))
            }
            return maxVal
        }
        const sumItems = ownProp(spec, 'sum')
        if (Array.isArray(sumItems)) {
            let sumVal = 0
            const length = safeArrayLength(sumItems)
            for (let i = 0; i < length; i++) {
                if (!Object.hasOwn(sumItems, i)) continue
                sumVal += evaluateSamplingRadiusInner(sumItems[i], paramValues, renderScale, globals, depth + 1, seen, inputs)
            }
            return sumVal
        }
        const prodItems = ownProp(spec, 'prod')
        if (Array.isArray(prodItems)) {
            const length = safeArrayLength(prodItems)
            if (length === 0) return 0
            let product = 1
            let sawOwnItem = false
            let sawZero = false
            let sawNonFinite = false
            for (let i = 0; i < length; i++) {
                if (!Object.hasOwn(prodItems, i)) continue
                sawOwnItem = true
                const value = evaluateSamplingRadiusInner(prodItems[i], paramValues, renderScale, globals, depth + 1, seen, inputs)
                if (!Number.isFinite(value)) {
                    sawNonFinite = true
                } else if (value === 0) {
                    sawZero = true
                } else {
                    product *= value
                }
            }
            if (!sawOwnItem) return 0
            if (sawNonFinite) return Number.POSITIVE_INFINITY
            if (sawZero) return 0
            return product
        }
        return 0
    } finally {
        SET_DELETE.call(seen, spec)
    }
}

/**
 * Evaluate a `samplingRadius` expression in output pixels.
 *
 * @param {number|object} spec
 * @param {Record<string, unknown>} [paramValues={}]
 * @param {{ renderScale?: number, globals?: Record<string, object> }} [options={}]
 * @returns {number}
 */
export function evaluateSamplingRadius(spec, paramValues = {}, options = {}) {
    const opts = isRecord(options) ? options : {}
    const rawRenderScale = ownProp(opts, 'renderScale')
    const renderScale = isFiniteNumber(rawRenderScale) && rawRenderScale > 0
        ? rawRenderScale
        : 1
    const rawGlobals = ownProp(opts, 'globals')
    const globals = isRecord(rawGlobals) ? rawGlobals : null
    return evaluateSamplingRadiusInner(spec, paramValues, renderScale, globals, 0, new Set())
}

function surfaceKeyForRef(ref) {
    if (typeof ref === 'string') {
        if (ref === 'none') return null
        if (SURFACE_REF_PATTERN.test(ref)) return ref
        return null
    }
    if (!isRecord(ref)) return null
    const ownName = Object.hasOwn(ref, 'name') ? ref.name : undefined
    const ownKind = Object.hasOwn(ref, 'kind') ? ref.kind : undefined
    if (ownName === 'none') return null
    if (ownKind === 'feedback') return typeof ownName === 'string' ? `feedback:${ownName}` : null
    if (SET_HAS.call(SURFACE_KINDS, ownKind) && typeof ownName === 'string' && ownName.length > 0) {
        return ownName
    }
    return null
}

/**
 * Compute the output-pixel overlap required to render a program in tiles.
 *
 * @param {string|object} compiledOrSource - DSL string or compiled `{ plans, render }`
 * @param {{ renderScale?: number, getEffect?: (name: string) => object }} [options={}]
 * @returns {{
 *   canTile: boolean,
 *   overlap: number|null,
 *   blockers: Array<{ step: number|null, op: string, reason: string }>,
 *   stepRadii: Record<string, number>
 * }}
 */
export function computeProgramOverlap(compiledOrSource, options = {}) {
    const addBlocker = (list, entry) => {
        for (let i = 0; i < list.length; i++) {
            const b = list[i]
            if (b.step === entry.step && b.op === entry.op && b.reason === entry.reason) return
        }
        appendOwnArrayItem(list, entry)
    }

    const addBlockers = (list, entries) => {
        const count = safeArrayLength(entries)
        for (let i = 0; i < count; i++) {
            if (Object.hasOwn(entries, i)) addBlocker(list, entries[i])
        }
    }

    if (typeof compiledOrSource === 'string') {
        const pragmaVersion = extractShadersPragma(compiledOrSource)
        if (isLegacy1xEdition(pragmaVersion)) {
            return {
                canTile: false,
                overlap: null,
                blockers: [{
                    step: null,
                    op: 'shaders',
                    reason: `legacy pragma 'shaders ${pragmaVersion}' runs 1.x effects that do not declare tiling`
                }],
                stepRadii: {}
            }
        }
    }

    const compiled = typeof compiledOrSource === 'string' ? compile(compiledOrSource) : compiledOrSource
    const rawShaders = ownProp(compiled, 'shaders')
    const rawShadersValue = isRecord(rawShaders) ? ownProp(rawShaders, 'value') : undefined
    const compiledPragma = typeof rawShaders === 'string'
        ? rawShaders
        : (typeof rawShadersValue === 'string' ? rawShadersValue : null)
    if (isLegacy1xEdition(compiledPragma)) {
        return {
            canTile: false,
            overlap: null,
            blockers: [{
                step: null,
                op: 'shaders',
                reason: `legacy pragma 'shaders ${compiledPragma}' runs 1.x effects that do not declare tiling`
            }],
            stepRadii: {}
        }
    }

    const rawDiagnostics = ownProp(compiled, 'diagnostics')
    const diagnostics = Array.isArray(rawDiagnostics) ? rawDiagnostics : []
    const errorDiagnostics = []
    const diagnosticCount = safeArrayLength(diagnostics)
    for (let i = 0; i < diagnosticCount; i++) {
        if (!Object.hasOwn(diagnostics, i)) continue
        const d = diagnostics[i]
        if (typeof d === 'string' && d.length > 0) {
            appendOwnArrayItem(errorDiagnostics, d)
        } else if (isRecord(d)) {
            const severity = ownProp(d, 'severity')
            if (severity !== 'warning' && severity !== 'info') appendOwnArrayItem(errorDiagnostics, d)
        }
    }
    if (errorDiagnostics.length > 0) {
        const diagBlockers = []
        for (let i = 0; i < errorDiagnostics.length; i++) {
            const diag = errorDiagnostics[i]
            const diagMessage = typeof diag === 'string' ? diag : ownProp(diag, 'message')
            const diagCode = typeof diag === 'string' ? undefined : ownProp(diag, 'code')
            const reason = typeof diag === 'string'
                ? diag
                : ((typeof diagMessage === 'string' && diagMessage.length > 0)
                    ? diagMessage
                    : (typeof diagCode === 'string' && diagCode.length > 0 ? diagCode : 'program compilation failed'))
            addBlocker(diagBlockers, {
                step: null,
                op: 'compile',
                reason
            })
        }
        return {
            canTile: false,
            overlap: null,
            blockers: diagBlockers,
            stepRadii: {}
        }
    }

    const opts = isRecord(options) ? options : {}
    const rawGetEffect = ownProp(opts, 'getEffect')
    const lookupEffect = typeof rawGetEffect === 'function' ? rawGetEffect : getEffect
    const rawRenderScale = ownProp(opts, 'renderScale')
    const renderScale = isFiniteNumber(rawRenderScale) && rawRenderScale > 0
        ? rawRenderScale
        : 1

    const rawPlans = ownProp(compiled, 'plans')
    const plans = Array.isArray(rawPlans) ? rawPlans : []
    const blockers = []
    const stepRadii = {}

    const planTailRadii = []
    const planTailBlockers = []
    let activeScenes

    function tileScene(step) {
        // Compile ordered reads in program context. Unresolved branch arms
        // are alternatives and must not count as simultaneous draws.
        if (!activeScenes) {
            const resolved = resolveActivePlans(plans)
            const draws = []
            for (let i = 0, end = safeArrayLength(resolved); i < end; i++) {
                if (!Object.hasOwn(resolved, i)) continue
                const plan = resolved[i]
                if (ownProp(plan, 'type') !== 'Branch') appendOwnArrayItem(draws, plan)
            }
            activeScenes = compileScenes(compiled, { plans: draws, emitDiagnostics: false })
        }
        const sceneCount = safeArrayLength(activeScenes)
        let draw
        for (let i = 0; i < sceneCount; i++) {
            if (!Object.hasOwn(activeScenes, i)) continue
            const entry = activeScenes[i]
            if (ownProp(entry, 'step') === step) {
                draw = entry
                break
            }
        }
        if (!draw) return compileScene({ plans: [{ chain: [step] }] })
        // The sequence itself requires the full frame. Its surface reads
        // cannot be classified in isolation or in declaration order.
        return sceneCount === 1 ? draw.ir : null
    }

    function visitChain(plan, planIndex, state) {
        const { surfaceRadius, surfaceBlockers } = state
        const chain = ownProp(plan, 'chain')
        if (!Array.isArray(chain)) return
        const tempRadius = new Map()
        const tempBlockers = new Map()

        const collectInputState = (temp, op, args, fromIdx, inputs) => {
            let maxUpstream = 0
            const inheritedBlockers = []

            const mergeSource = (radius, srcBlockers) => {
                if (radius > maxUpstream) maxUpstream = radius
                if (srcBlockers) addBlockers(inheritedBlockers, srcBlockers)
            }

            if (fromIdx !== null && fromIdx !== undefined && MAP_HAS.call(tempRadius, fromIdx)) {
                mergeSource(MAP_GET.call(tempRadius, fromIdx), MAP_GET.call(tempBlockers, fromIdx))
            }

            if (isRecord(args)) {
                const argKeys = Object.keys(args)
                for (let k = 0; k < argKeys.length; k++) {
                    const argName = argKeys[k]
                    if (argName === '_id' || argName === '_seed' || argName === '_skip' || argName === '_drawOp') continue
                    if (!Object.hasOwn(args, argName)) continue
                    const arg = args[argName]
                    if (inputs) MAP_SET.call(inputs, argName, arg)
                    const ownArgKind = isRecord(arg) && Object.hasOwn(arg, 'kind') ? arg.kind : undefined
                    const ownArgIndex = isRecord(arg) && Object.hasOwn(arg, 'index') ? arg.index : undefined
                    if (ownArgKind === 'temp' && typeof ownArgIndex === 'number') {
                        if (MAP_HAS.call(tempRadius, ownArgIndex)) {
                            mergeSource(MAP_GET.call(tempRadius, ownArgIndex), MAP_GET.call(tempBlockers, ownArgIndex))
                        }
                        continue
                    }
                    const surfKey = surfaceKeyForRef(arg)
                    if (!surfKey) continue
                    if (surfKey.startsWith('feedback:')) {
                        addBlocker(inheritedBlockers, {
                            step: temp ?? null,
                            op: op || '_read',
                            reason: `reads previous-frame feedback surface '${surfKey.slice('feedback:'.length)}'`
                        })
                        continue
                    }
                    if (MAP_HAS.call(surfaceRadius, surfKey)) {
                        mergeSource(MAP_GET.call(surfaceRadius, surfKey), MAP_GET.call(surfaceBlockers, surfKey))
                    } else {
                        addBlocker(inheritedBlockers, {
                            step: temp ?? null,
                            op: op || '_read',
                            reason: `reads surface '${surfKey}' before it is written in the current frame`
                        })
                    }
                }
            }

            return { maxUpstream, inheritedBlockers }
        }

        let prevTemp = null
        let chainFinalTemp = null

        const stepCount = safeArrayLength(chain)
        for (let stepIdx = 0; stepIdx < stepCount; stepIdx++) {
            if (!Object.hasOwn(chain, stepIdx)) continue
            const step = chain[stepIdx]
            if (!isRecord(step)) continue
            const temp = ownProp(step, 'temp')
            const from = ownProp(step, 'from')
            const srcTemp = from !== undefined ? from : prevTemp
            const args = ownProp(step, 'args')

            if (ownProp(args, '_skip') === true) {
                const upstream = srcTemp !== null && MAP_HAS.call(tempRadius, srcTemp) ? MAP_GET.call(tempRadius, srcTemp) : 0
                const upstreamB = srcTemp !== null && MAP_HAS.call(tempBlockers, srcTemp) ? copyArray(MAP_GET.call(tempBlockers, srcTemp)) : []
                MAP_SET.call(tempRadius, temp, upstream)
                MAP_SET.call(tempBlockers, temp, upstreamB)
                prevTemp = temp
                chainFinalTemp = temp
                continue
            }

            const op = ownProp(step, 'op')
            if (ownProp(step, 'builtin')) {
                if (op === '_read' || op === '_read3d') {
                    const { maxUpstream, inheritedBlockers } = collectInputState(temp, op, args, from)
                    MAP_SET.call(tempRadius, temp, maxUpstream)
                    MAP_SET.call(tempBlockers, temp, inheritedBlockers)
                } else if (op === '_write') {
                    const upstream = srcTemp !== null && MAP_HAS.call(tempRadius, srcTemp) ? MAP_GET.call(tempRadius, srcTemp) : 0
                    const upstreamB = srcTemp !== null && MAP_HAS.call(tempBlockers, srcTemp) ? copyArray(MAP_GET.call(tempBlockers, srcTemp)) : []
                    const targetKey = surfaceKeyForRef(ownProp(args, 'tex'))
                    if (targetKey && !targetKey.startsWith('feedback:')) {
                        MAP_SET.call(surfaceRadius, targetKey, upstream)
                        MAP_SET.call(surfaceBlockers, targetKey, copyArray(upstreamB))
                    }
                    MAP_SET.call(tempRadius, temp, upstream)
                    MAP_SET.call(tempBlockers, temp, upstreamB)
                } else if (op === '_write3d') {
                    const upstream = srcTemp !== null && MAP_HAS.call(tempRadius, srcTemp) ? MAP_GET.call(tempRadius, srcTemp) : 0
                    const upstreamB = srcTemp !== null && MAP_HAS.call(tempBlockers, srcTemp) ? copyArray(MAP_GET.call(tempBlockers, srcTemp)) : []
                    const write3dFields = ['tex3d', 'geo']
                    for (let f = 0; f < write3dFields.length; f++) {
                        const targetKey = surfaceKeyForRef(ownProp(args, write3dFields[f]))
                        if (targetKey && !targetKey.startsWith('feedback:')) {
                            MAP_SET.call(surfaceRadius, targetKey, upstream)
                            MAP_SET.call(surfaceBlockers, targetKey, copyArray(upstreamB))
                        }
                    }
                    MAP_SET.call(tempRadius, temp, upstream)
                    MAP_SET.call(tempBlockers, temp, upstreamB)
                } else {
                    const upstream = srcTemp !== null && MAP_HAS.call(tempRadius, srcTemp) ? MAP_GET.call(tempRadius, srcTemp) : 0
                    const upstreamB = srcTemp !== null && MAP_HAS.call(tempBlockers, srcTemp) ? copyArray(MAP_GET.call(tempBlockers, srcTemp)) : []
                    MAP_SET.call(tempRadius, temp, upstream)
                    MAP_SET.call(tempBlockers, temp, upstreamB)
                }
                prevTemp = temp
                chainFinalTemp = temp
                continue
            }

            if (ownProp(step, 'scene')) {
                const { maxUpstream: baseUpstream, inheritedBlockers } = collectInputState(temp, op, args, srcTemp)
                let maxUpstream = baseUpstream
                const stepOp = op || '_scene.scene'

                state.scenes += 1
                if (state.scenes > 1) {
                    // Ordered draws share frame-sized targets across pass boundaries.
                    const sequenceBlocker = {
                        step: temp ?? null,
                        op: stepOp,
                        reason: 'Multiple scenes require a full frame'
                    }
                    addBlocker(inheritedBlockers, sequenceBlocker)
                    addBlocker(blockers, sequenceBlocker)
                } else if (stepOp !== '_scene.scene') {
                    const unknownBlocker = {
                        step: temp ?? null,
                        op: stepOp,
                        reason: `unknown scene step '${formatDiagnosticValue(stepOp)}'`
                    }
                    addBlocker(inheritedBlockers, unknownBlocker)
                    addBlocker(blockers, unknownBlocker)
                } else if (!isRecord(ownProp(args, '_ast'))) {
                    const missingAstBlocker = {
                        step: temp ?? null,
                        op: stepOp,
                        reason: 'scene() step is missing AST metadata'
                    }
                    addBlocker(inheritedBlockers, missingAstBlocker)
                    addBlocker(blockers, missingAstBlocker)
                } else {
                    let sceneIR = null
                    try {
                        sceneIR = tileScene(step)
                    } catch (err) {
                        const compileBlocker = {
                            step: temp ?? null,
                            op: stepOp,
                            reason: (err && typeof err.message === 'string' && err.message.length > 0)
                                ? err.message
                                : 'scene() compilation failed'
                        }
                        addBlocker(inheritedBlockers, compileBlocker)
                        addBlocker(blockers, compileBlocker)
                    }

                    if (isRecord(sceneIR)) {
                        const envSurface = ownProp(ownProp(sceneIR, 'environment'), 'surface')
                        if (typeof envSurface === 'string' && envSurface.length > 0) {
                            addBlocker(inheritedBlockers, {
                                step: temp ?? null,
                                op: stepOp,
                                reason: `scene environment(${envSurface}) samples full-frame 2D surface '${envSurface}'`
                            })
                            if (MAP_HAS.call(surfaceRadius, envSurface)) {
                                addBlockers(inheritedBlockers, MAP_GET.call(surfaceBlockers, envSurface))
                            } else {
                                addBlocker(inheritedBlockers, {
                                    step: temp ?? null,
                                    op: stepOp,
                                    reason: `reads surface '${envSurface}' before it is written in the current frame`
                                })
                            }
                        }

                        const seenMeshSurfaces = new Set()
                        const seenVolumeSurfaces = new Set()
                        const readMeshSurface = (surface, source) => {
                            if (typeof surface !== 'string' || !surface.length || SET_HAS.call(seenMeshSurfaces, surface)) return
                            SET_ADD.call(seenMeshSurfaces, surface)
                            addBlocker(inheritedBlockers, {
                                step: temp ?? null,
                                op: stepOp,
                                reason: `scene ${source}(${surface}) samples full-frame 2D surface '${surface}'`
                            })
                            if (MAP_HAS.call(surfaceRadius, surface)) {
                                addBlockers(inheritedBlockers, MAP_GET.call(surfaceBlockers, surface))
                            } else {
                                addBlocker(inheritedBlockers, {
                                    step: temp ?? null,
                                    op: stepOp,
                                    reason: `reads surface '${surface}' before it is written in the current frame`
                                })
                            }
                        }
                        const sceneNodes = ownProp(sceneIR, 'nodes')
                        const sceneMaterials = ownProp(sceneIR, 'materials')
                        const sceneNodeCount = safeArrayLength(sceneNodes)
                        for (let n = 0; n < sceneNodeCount; n++) {
                            if (!Object.hasOwn(sceneNodes, n)) continue
                            const node = sceneNodes[n]
                            if (!isRecord(node)) continue
                            const nodeType = ownProp(node, 'type')
                            if (nodeType === 'scatter') {
                                const scatterSource = ownProp(node, 'source')
                                if (scatterSource) readMeshSurface(scatterSource, 'scatter source')
                            } else if (nodeType === 'mesh') {
                                const nodeMaterial = ownProp(node, 'material')
                                if (typeof nodeMaterial === 'string' && nodeMaterial) {
                                    readMeshSurface(ownProp(ownProp(sceneMaterials, nodeMaterial), 'albedoSurface'), 'material surface')
                                }
                                readMeshSurface(ownProp(ownProp(node, 'deform'), 'heightMap'), 'deform heightMap')
                            } else if (nodeType === 'volume') {
                                const volSurface = ownProp(node, 'surface')
                                if (typeof volSurface === 'string' && volSurface.length > 0 && !SET_HAS.call(seenVolumeSurfaces, volSurface)) {
                                    SET_ADD.call(seenVolumeSurfaces, volSurface)
                                    if (MAP_HAS.call(surfaceRadius, volSurface)) {
                                        const volRadius = MAP_GET.call(surfaceRadius, volSurface)
                                        if (volRadius > maxUpstream) maxUpstream = volRadius
                                        addBlockers(inheritedBlockers, MAP_GET.call(surfaceBlockers, volSurface))
                                    } else {
                                        addBlocker(inheritedBlockers, {
                                            step: temp ?? null,
                                            op: stepOp,
                                            reason: `reads surface '${volSurface}' before it is written in the current frame`
                                        })
                                    }
                                }
                            }
                        }
                    }
                }

                MAP_SET.call(tempRadius, temp, maxUpstream)
                MAP_SET.call(tempBlockers, temp, inheritedBlockers)
                prevTemp = temp
                chainFinalTemp = temp
                continue
            }

            const inputs = new Map()
            const { maxUpstream, inheritedBlockers } = collectInputState(temp, op, args, srcTemp, inputs)
            const opLabel = formatDiagnosticValue(op)
            const effectDef = lookupEffect(op)
            if (!effectDef) {
                addBlocker(inheritedBlockers, {
                    step: temp ?? null,
                    op,
                    reason: `unknown effect '${opLabel}'`
                })
                MAP_SET.call(tempRadius, temp, maxUpstream)
                MAP_SET.call(tempBlockers, temp, inheritedBlockers)
                prevTemp = temp
                chainFinalTemp = temp
                continue
            }

            const inferred = inferEffectTilingRestrictions(effectDef)
            const mode = ownProp(effectDef, 'tiling')
            let ownRadius = 0

            if (mode === undefined) {
                addBlocker(inheritedBlockers, {
                    step: temp ?? null,
                    op,
                    reason: `effect '${opLabel}' does not declare tiling`
                })
            } else if (mode === 'none') {
                addBlocker(inheritedBlockers, {
                    step: temp ?? null,
                    op,
                    reason: ownProp(effectDef, 'tilingReason') || `effect '${opLabel}' declares tiling: "none"`
                })
            } else if (inferred.requiresNone) {
                const reasons = inferred.reasons
                let details = ''
                for (let i = 0, count = safeArrayLength(reasons); i < count; i++) {
                    if (!Object.hasOwn(reasons, i)) continue
                    if (details) details += '; '
                    details += reasons[i]
                }
                addBlocker(inheritedBlockers, {
                    step: temp ?? null,
                    op,
                    reason: `effect '${opLabel}' declares tiling: "${formatDiagnosticValue(mode)}" but ${details}`
                })
            } else if (mode === 'overlap') {
                ownRadius = evaluateSamplingRadiusInner(
                    ownProp(effectDef, 'samplingRadius'), args, renderScale,
                    ownProp(effectDef, 'globals'), 0, new Set(), inputs
                )
                if (!Number.isFinite(ownRadius)) {
                    addBlocker(inheritedBlockers, {
                        step: temp ?? null,
                        op,
                        reason: `effect '${opLabel}' evaluated a non-finite sampling radius`
                    })
                    ownRadius = Number.NaN
                }
            } else if (mode === 'exact') {
                ownRadius = 0
            } else {
                addBlocker(inheritedBlockers, {
                    step: temp ?? null,
                    op,
                    reason: `effect '${opLabel}' has invalid tiling mode '${formatDiagnosticValue(mode)}'`
                })
            }

            if (Number.isFinite(ownRadius)) {
                setOwnProperty(stepRadii, `${planIndex}:${formatDiagnosticValue(temp)}`, ownRadius)
                const nextRadius = maxUpstream + ownRadius
                if (!Number.isFinite(nextRadius)) {
                    addBlocker(inheritedBlockers, {
                        step: temp ?? null,
                        op,
                        reason: `effect '${opLabel}' overflowed accumulated overlap radius`
                    })
                    MAP_SET.call(tempRadius, temp, maxUpstream)
                } else {
                    MAP_SET.call(tempRadius, temp, nextRadius)
                }
            } else {
                MAP_SET.call(tempRadius, temp, maxUpstream)
            }
            MAP_SET.call(tempBlockers, temp, inheritedBlockers)
            prevTemp = temp
            chainFinalTemp = temp
        }

        const planFinal = ownProp(plan, 'final')
        const finalTemp = planFinal !== null && planFinal !== undefined ? planFinal : chainFinalTemp
        if (finalTemp !== null && MAP_HAS.call(tempRadius, finalTemp)) {
            appendOwnArrayItem(planTailRadii, MAP_GET.call(tempRadius, finalTemp))
            appendOwnArrayItem(planTailBlockers, MAP_GET.call(tempBlockers, finalTemp) || [])
        }

        const planWrite = ownProp(plan, 'write')
        if (planWrite && finalTemp !== null && MAP_HAS.call(tempRadius, finalTemp)) {
            const targetKey = surfaceKeyForRef(planWrite)
            if (targetKey && !targetKey.startsWith('feedback:')) {
                MAP_SET.call(surfaceRadius, targetKey, MAP_GET.call(tempRadius, finalTemp))
                MAP_SET.call(surfaceBlockers, targetKey, copyArray(MAP_GET.call(tempBlockers, finalTemp)))
            }
        }
        const planWrite3d = ownProp(plan, 'write3d')
        if (isRecord(planWrite3d) && finalTemp !== null && MAP_HAS.call(tempRadius, finalTemp)) {
            const write3dFields = ['tex3d', 'geo']
            for (let f = 0; f < write3dFields.length; f++) {
                const targetKey = surfaceKeyForRef(ownProp(planWrite3d, write3dFields[f]))
                if (targetKey && !targetKey.startsWith('feedback:')) {
                    MAP_SET.call(surfaceRadius, targetKey, MAP_GET.call(tempRadius, finalTemp))
                    MAP_SET.call(surfaceBlockers, targetKey, copyArray(MAP_GET.call(tempBlockers, finalTemp)))
                }
            }
        }
    }

    const activeBranches = new Set()
    // Each reachable arm starts with the same inputs. A dynamic condition
    // needs enough overlap for any arm, without running the host's function.
    function visitBranch(plan, planIndex, state, depth) {
        if (depth > MAX_BRANCH_DEPTH || SET_HAS.call(activeBranches, plan)) return
        SET_ADD.call(activeBranches, plan)
        try {
            const arms = [plan]
            const elif = ownProp(plan, 'elif')
            if (Array.isArray(elif)) {
                const branchCount = safeArrayLength(elif)
                for (let i = 0; i < branchCount; i++) {
                    const arm = Object.hasOwn(elif, i) ? elif[i] : undefined
                    if (isRecord(arm)) appendOwnArrayItem(arms, arm)
                }
            }
            appendOwnArrayItem(arms, { cond: true, then: ownProp(plan, 'else') })
            const paths = []
            for (let a = 0; a < arms.length; a++) {
                const arm = arms[a]
                const cond = ownProp(arm, 'cond')
                if (cond === false) continue
                const body = ownProp(arm, 'then')
                if (cond === true && !paths.length) {
                    visitPlans(body, state, planIndex, depth + 1)
                    return
                }
                const path = {
                    surfaceRadius: cloneMap(state.surfaceRadius),
                    surfaceBlockers: cloneMap(state.surfaceBlockers),
                    scenes: state.scenes
                }
                visitPlans(body, path, planIndex, depth + 1)
                appendOwnArrayItem(paths, path)
                if (cond === true) break
            }
            const targets = new Set()
            for (let p = 0; p < paths.length; p++) {
                const path = paths[p]
                state.scenes = Math.max(state.scenes, path.scenes)
                MAP_FOR_EACH.call(path.surfaceRadius, (_, target) => SET_ADD.call(targets, target))
            }
            SET_FOR_EACH.call(targets, (target) => {
                let radius = 0
                const reasons = []
                for (let p = 0; p < paths.length; p++) {
                    const path = paths[p]
                    if (!MAP_HAS.call(path.surfaceRadius, target)) {
                        addBlocker(reasons, { step: null, op: 'render', reason: `surface '${target}' is not written on every branch` })
                        continue
                    }
                    radius = Math.max(radius, MAP_GET.call(path.surfaceRadius, target))
                    addBlockers(reasons, MAP_GET.call(path.surfaceBlockers, target))
                }
                MAP_SET.call(state.surfaceRadius, target, radius)
                MAP_SET.call(state.surfaceBlockers, target, reasons)
            })
        } finally {
            SET_DELETE.call(activeBranches, plan)
        }
    }

    const active = new Set()
    function visitPlans(list, state, topIndex, depth = 0) {
        if (!Array.isArray(list) || SET_HAS.call(active, list)) return
        SET_ADD.call(active, list)
        try {
            const planCount = safeArrayLength(list)
            for (let i = 0; i < planCount; i++) {
                const plan = Object.hasOwn(list, i) ? list[i] : undefined
                if (!isRecord(plan)) continue
                if (ownProp(plan, 'type') === 'Branch') visitBranch(plan, topIndex ?? i, state, depth)
                else visitChain(plan, topIndex ?? i, state)
            }
        } finally {
            SET_DELETE.call(active, list)
        }
    }

    const surfaceRadius = new Map()
    const surfaceBlockers = new Map()
    visitPlans(plans, { surfaceRadius, surfaceBlockers, scenes: 0 })

    const renderKey = surfaceKeyForRef(ownProp(compiled, 'render'))
    let maxOverlap = 0
    if (renderKey && MAP_HAS.call(surfaceRadius, renderKey)) {
        maxOverlap = MAP_GET.call(surfaceRadius, renderKey)
        addBlockers(blockers, MAP_GET.call(surfaceBlockers, renderKey))
    } else if (renderKey) {
        addBlocker(blockers, {
            step: null,
            op: 'render',
            reason: `render target '${renderKey}' is never written in the current frame`
        })
    } else {
        MAP_FOR_EACH.call(surfaceRadius, (r, k) => {
            if (r > maxOverlap) maxOverlap = r
            addBlockers(blockers, MAP_GET.call(surfaceBlockers, k))
        })
        if (MAP_SIZE.call(surfaceRadius) === 0) {
            for (let i = 0; i < planTailRadii.length; i++) {
                if (planTailRadii[i] > maxOverlap) maxOverlap = planTailRadii[i]
                addBlockers(blockers, planTailBlockers[i])
            }
        }
    }

    if (!Number.isFinite(maxOverlap)) {
        addBlocker(blockers, {
            step: null,
            op: 'overlap',
            reason: 'accumulated program overlap is non-finite'
        })
    }

    if (blockers.length > 0) {
        return {
            canTile: false,
            overlap: null,
            blockers,
            stepRadii
        }
    }

    return {
        canTile: true,
        overlap: Math.ceil(maxOverlap),
        blockers: [],
        stepRadii
    }
}

/**
 * Compute clamped-to-frame tile rectangles for rendering a full image of size
 * `(fullWidth, fullHeight)` in tiles of `(tileWidth, tileHeight)` with `overlap`
 * pixels of halo around interior tile joins.
 *
 * @param {number} fullWidth
 * @param {number} fullHeight
 * @param {number} tileWidth
 * @param {number} tileHeight
 * @param {number} [overlap=0]
 */
export function computeClampedTileLayout(fullWidth, fullHeight, tileWidth, tileHeight, overlap = 0) {
    const dims = [
        ['fullWidth', fullWidth],
        ['fullHeight', fullHeight],
        ['tileWidth', tileWidth],
        ['tileHeight', tileHeight],
    ]
    for (let i = 0; i < dims.length; i++) {
        const name = dims[i][0]
        const value = dims[i][1]
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
            throw new RangeError(`computeClampedTileLayout: ${name} must be a positive safe integer (got ${formatDiagnosticValue(value)})`)
        }
    }
    if (typeof overlap !== 'number' || !Number.isFinite(overlap)) {
        throw new RangeError(`computeClampedTileLayout: overlap must be a finite number (got ${formatDiagnosticValue(overlap)})`)
    }
    const tileCount = Math.ceil(fullWidth / tileWidth) * Math.ceil(fullHeight / tileHeight)
    if (!Number.isSafeInteger(tileCount) || tileCount > MAX_TILES) {
        throw new RangeError(`computeClampedTileLayout: layout exceeds ${MAX_TILES} tiles`)
    }
    const pad = Math.max(0, Math.ceil(overlap))
    const tiles = []
    for (let ry = 0; ry < fullHeight; ry += tileHeight) {
        const rh = Math.min(tileHeight, fullHeight - ry)
        const y0 = Math.max(0, ry - pad)
        const y1 = Math.min(fullHeight, ry + rh + pad)
        for (let rx = 0; rx < fullWidth; rx += tileWidth) {
            const rw = Math.min(tileWidth, fullWidth - rx)
            const x0 = Math.max(0, rx - pad)
            const x1 = Math.min(fullWidth, rx + rw + pad)
            appendOwnArrayItem(tiles, {
                regionX: rx,
                regionY: ry,
                regionWidth: rw,
                regionHeight: rh,
                offsetX: x0,
                offsetY: y0,
                renderWidth: x1 - x0,
                renderHeight: y1 - y0,
                cropX: rx - x0,
                cropY: ry - y0
            })
        }
    }
    return tiles
}
