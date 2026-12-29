#!/usr/bin/env node
/**
 * The framing corpus: the existing 1.x programs that draw through
 * render/renderLandscape3d, render/pointsRender or render/pointsBillboardRender,
 * from the sources that shaders/tests/fixtures/camera/framing-corpus.json pins.
 * Each program is kept byte for byte in a case file named by its content hash,
 * so a program that several sources hold is one case with several IDs.
 *
 *   node shaders/scripts/framing-corpus.mjs cases --ports <dir> --noisedeck <repository>
 *   node shaders/scripts/framing-corpus.mjs verify --ports <dir> --noisedeck <repository>
 *   node shaders/scripts/framing-corpus.mjs check
 *
 * `cases` reads every source at its pinned commit with `git show`: the three
 * ports from <dir>/<repository>, noisedeck from <repository>, and this
 * repository's definitions, documentation and legacy camera tests from its own
 * history. It writes the case files, the fixture's `cases`, its `inventory` (every
 * source ID with its program's SHA-256, and how many programs each source holds)
 * and its `excluded` list. `verify` reads the sources the same way and fails
 * unless they give exactly the recorded inventory and case files. `check`
 * reads no network and no history: the case list holds exactly the inventory,
 * and every case file matches its hash.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { childPath } from './script-files.mjs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { migrate } from '../src/lang/migration.js'
import { coerceDiscreteInt } from '../src/lang/discrete-int.js'
import { evaluateOscillator } from '../src/runtime/pipeline.js'
import { APPROVED_DISCRETE_INT_PARAMS } from '../../scripts/check-w25-discrete-ints.mjs'
import { findParticleEmitterSegments, STATE_SIZE_VALUE_BY_TOKEN } from '../../scripts/lib/legacy-statesize-ref.mjs'
import { CAMERA_RENDERER_IDS } from '../../scripts/lib/w25-waves.mjs'
import { ATTRACTOR, PLANE, SAMPLES, VOLUME, kindOf, legacyLandscape, legacyParticle, legacyValues, modeOf, nearOutput, provable, readProgram }
    from '../tests/camera-migration-projection.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const FIXTURE = 'shaders/tests/fixtures/camera/framing-corpus.json'
export const CASE_DIR = 'shaders/tests/fixtures/camera/framing-corpus'
// Byte-for-byte copies of the legacy camera tests and their hash fixtures at the pinned commit, so the binding
// needs no history: a CI checkout holds only its own commit. `verify` checks each copy against the history.
export const LEGACY_DIR = 'shaders/tests/fixtures/camera/framing-corpus-legacy'
export const legacyCopy = file => `${LEGACY_DIR}/${path.basename(file)}.txt`
export const RENDERERS = ['renderLandscape3d', 'pointsRender', 'pointsBillboardRender']

const PROTECTED_CAMERA_RENDERER_IDS = Object.freeze(new Set(CAMERA_RENDERER_IDS))
const APPROVED_DISCRETE_INT_SET = Object.freeze(new Set(
    APPROVED_DISCRETE_INT_PARAMS.map(({ effectId, param }) => `${effectId}.${param}`),
))

const isPlainObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}
const isDenseArray = value => {
    if (!Array.isArray(value)) return false
    for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) return false
    }
    return true
}
const formatValue = value => {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[object]'
        }
    }
}

function ownArrayOrIterable(collection) {
    if (!collection) return []
    if (Array.isArray(collection)) {
        const out = []
        for (let i = 0; i < collection.length; i++) {
            if (Object.hasOwn(collection, i)) out.push(collection[i])
        }
        return out
    }
    if (typeof collection !== 'string' && typeof collection[Symbol.iterator] === 'function') {
        return [...collection]
    }
    return []
}

function firstCaseId(entry, caller) {
    if (!isPlainObject(entry)) {
        throw new TypeError(`${caller} requires each case to be a plain object`)
    }
    const ids = ownProp(entry, 'ids')
    if (!isDenseArray(ids) || ids.length === 0) {
        throw new TypeError(`${caller} requires each case to have a non-empty own ids array`)
    }
    const id = ownProp(ids[0], 'id')
    if (typeof id !== 'string' || !id.trim()) {
        throw new TypeError(`${caller} requires each case ids[0].id to be a non-empty string`)
    }
    return id
}

function resolveCompatEffectId(def1x, def2x, fallbackName = '', explicitEffectId = null) {
    if (typeof explicitEffectId === 'string' && explicitEffectId.includes('/')) return explicitEffectId
    const ns = ownProp(def2x, 'namespace') || ownProp(def1x, 'namespace') || ''
    const fn = ownProp(def2x, 'func') || ownProp(def1x, 'func') || fallbackName || ''
    return ns && fn ? `${ns}/${fn}` : null
}

function globalCoreMatches(spec1, spec2, effectId, key2x) {
    const core1 = normalizeInterfaceGlobalCore(spec1)
    const core2 = normalizeInterfaceGlobalCore(spec2)
    if (isDeepStrictEqual(core1, core2)) return true
    if (
        effectId
        && APPROVED_DISCRETE_INT_SET.has(`${effectId}.${key2x}`)
        && core1.type === 'float'
        && core2.type === 'int'
    ) {
        return isDeepStrictEqual({ ...core1, type: 'int' }, core2)
    }
    return false
}

function canonicalizeInterfaceValue(value, seen = new Map()) {
    if (Array.isArray(value)) {
        if (seen.has(value)) return seen.get(value)
        const out = []
        seen.set(value, out)
        for (let i = 0; i < value.length; i++) {
            out.push(Object.hasOwn(value, i) ? canonicalizeInterfaceValue(value[i], seen) : undefined)
        }
        return out
    }
    if (value && typeof value === 'object') {
        if (seen.has(value)) return seen.get(value)
        const sorted = {}
        seen.set(value, sorted)
        for (const key of Object.keys(value).sort()) {
            if (value[key] !== undefined) sorted[key] = canonicalizeInterfaceValue(value[key], seen)
        }
        return sorted
    }
    return value
}

function normalizeInterfaceGlobalCore(spec) {
    return canonicalizeInterfaceValue({
        type: ownProp(spec, 'type') ?? null,
        default: ownProp(spec, 'default'),
        min: ownProp(spec, 'min'),
        max: ownProp(spec, 'max'),
    })
}

function normalizeInterfacePasses(passes, aliasTo1x = null) {
    return (Array.isArray(passes) ? ownArrayOrIterable(passes) : []).map(pass => {
        const rawInputs = ownProp(pass, 'inputs') || {}
        let inputs = rawInputs
        if (aliasTo1x && aliasTo1x.size > 0 && isPlainObject(rawInputs)) {
            inputs = {}
            for (const [key, val] of Object.entries(rawInputs)) {
                inputs[key] = typeof val === 'string' && aliasTo1x.has(val) ? aliasTo1x.get(val) : val
            }
        }
        return canonicalizeInterfaceValue({
            name: ownProp(pass, 'name') ?? null,
            drawBuffers: ownProp(pass, 'drawBuffers') ?? null,
            inputs,
            outputs: ownProp(pass, 'outputs') || {},
        })
    })
}

/**
 * Return true iff `effectId` names a camera or renderer effect, which framing
 * check (b) must always keep live on the 2.x leg and never substitute.
 */
export function isCameraOrRendererEffect(effectId, cameraEffects = null) {
    if (typeof effectId !== 'string' || !effectId) return true
    if (PROTECTED_CAMERA_RENDERER_IDS.has(effectId)) return true
    if (cameraEffects) {
        for (const id of ownArrayOrIterable(cameraEffects)) {
            if (id === effectId) return true
        }
    }
    const [ns, rawName] = effectId.includes('/') ? effectId.split('/', 2) : ['', effectId]
    const base = rawName || effectId
    if (ns === 'camera' || base === 'camera') return true
    if (RENDERERS.includes(base)) return true
    if (ns === 'render' && (base.startsWith('render') || base.endsWith('Render'))) return true
    return false
}

function analyzeEffectInterfaceCompatibility(def1x, def2x, fallbackName = '', effectId = null) {
    if (!isPlainObject(def1x) || !isPlainObject(def2x)) {
        return { compatible: false }
    }
    const resolvedEffectId = resolveCompatEffectId(def1x, def2x, fallbackName, effectId)
    const rawGlobals1x = ownProp(def1x, 'globals')
    const rawGlobals2x = ownProp(def2x, 'globals')
    const globals1x = isPlainObject(rawGlobals1x) ? rawGlobals1x : {}
    const globals2x = isPlainObject(rawGlobals2x) ? rawGlobals2x : {}
    const keys1x = Object.keys(globals1x).filter(k => isPlainObject(globals1x[k]))
    const keys2x = Object.keys(globals2x).filter(k => isPlainObject(globals2x[k]))
    const keySet1x = new Set(keys1x)
    const rawParamAliases = ownProp(def2x, 'paramAliases')
    const paramAliases = isPlainObject(rawParamAliases)
        ? rawParamAliases
        : null
    const to2x = new Map()
    const aliasTo1x = new Map()
    const matched2x = new Set()

    for (const key1x of keys1x) {
        let key2x = null
        if (Object.prototype.hasOwnProperty.call(globals2x, key1x) && isPlainObject(globals2x[key1x])) {
            if (matched2x.has(key1x)) return { compatible: false }
            key2x = key1x
        } else if (paramAliases && Object.prototype.hasOwnProperty.call(paramAliases, key1x)) {
            const target = paramAliases[key1x]
            if (typeof target !== 'string' || !target) return { compatible: false }
            if (!Object.prototype.hasOwnProperty.call(globals2x, target) || !isPlainObject(globals2x[target])) {
                return { compatible: false }
            }
            if (keySet1x.has(target) || matched2x.has(target)) return { compatible: false }
            key2x = target
            aliasTo1x.set(key2x, key1x)
        } else {
            return { compatible: false }
        }
        to2x.set(key1x, key2x)
        matched2x.add(key2x)
    }

    const summarizeNonGlobals = (def, passAliases = null) => ({
        func: ownProp(def, 'func') || fallbackName || null,
        textures: canonicalizeInterfaceValue(ownProp(def, 'textures') || {}),
        textures3d: canonicalizeInterfaceValue(ownProp(def, 'textures3d') || {}),
        passes: normalizeInterfacePasses(ownProp(def, 'passes'), passAliases),
        cooperatingGroups: canonicalizeInterfaceValue(ownProp(def, 'cooperatingGroups') || []),
        externalTexture: ownProp(def, 'externalTexture') ?? null,
        outputTex3d: Boolean(ownProp(def, 'outputTex3d')),
        outputGeo: Boolean(ownProp(def, 'outputGeo')),
    })
    if (!isDeepStrictEqual(summarizeNonGlobals(def1x), summarizeNonGlobals(def2x, aliasTo1x))) {
        return { compatible: false }
    }

    const choiceSpecs = new Map()
    for (const key1x of keys1x) {
        const key2x = to2x.get(key1x)
        const spec1 = globals1x[key1x]
        const spec2 = globals2x[key2x]
        if (!isPlainObject(spec2)) return { compatible: false }
        if (!globalCoreMatches(spec1, spec2, resolvedEffectId, key2x)) {
            return { compatible: false }
        }
        const choices1 = ownProp(spec1, 'choices')
        const choices2 = ownProp(spec2, 'choices')
        if (choices1 === undefined) {
            if (choices2 !== undefined) return { compatible: false }
            continue
        }
        if (!choices1 || typeof choices1 !== 'object' || !choices2 || typeof choices2 !== 'object') {
            if (!isDeepStrictEqual(canonicalizeInterfaceValue(choices1), canonicalizeInterfaceValue(choices2))) {
                return { compatible: false }
            }
            continue
        }
        const allowedKeys = new Set()
        const allowedValues = new Set()
        for (const [ck, cv] of Object.entries(choices1)) {
            if (!Object.prototype.hasOwnProperty.call(choices2, ck)) return { compatible: false }
            if (!isDeepStrictEqual(canonicalizeInterfaceValue(cv), canonicalizeInterfaceValue(choices2[ck]))) {
                return { compatible: false }
            }
            allowedKeys.add(ck)
            if (typeof cv === 'number') allowedValues.add(cv)
        }
        const addedKeys = new Set()
        for (const ck of Object.keys(choices2)) {
            if (!Object.prototype.hasOwnProperty.call(choices1, ck)) addedKeys.add(ck)
        }
        if (addedKeys.size > 0) {
            choiceSpecs.set(key2x, { allowedKeys, allowedValues, addedKeys })
        }
    }

    const addedGlobals = new Set(keys2x.filter(k => !matched2x.has(k)))
    return {
        compatible: true,
        func: ownProp(def2x, 'func') || ownProp(def1x, 'func') || fallbackName || null,
        globals1xOrder: keys1x,
        globals2xOrder: keys2x,
        addedGlobals,
        choiceSpecs,
        to2x,
        aliasTo1x,
        paramAliases,
    }
}

function collectAstBindingsAndCalls(ast) {
    const vars = new Map()
    const calls = []
    const seen = new Set()
    const recordVar = (name, expr) => {
        if (typeof name !== 'string' || !expr) return
        const list = vars.get(name) || []
        list.push(expr)
        vars.set(name, list)
    }
    const visit = node => {
        if (!node || typeof node !== 'object' || seen.has(node)) return
        seen.add(node)
        if (Array.isArray(node)) {
            for (let i = 0; i < node.length; i++) {
                if (Object.hasOwn(node, i)) visit(node[i])
            }
            return
        }
        const nodeType = ownProp(node, 'type')
        if (nodeType === 'VarAssign') recordVar(ownProp(node, 'name'), ownProp(node, 'expr'))
        if (nodeType === 'Call') calls.push(node)
        for (const [key, val] of Object.entries(node)) {
            if (key === 'loc' || key === 'position') continue
            visit(val)
        }
    }
    visit(ast)
    return { vars, calls }
}

function resolveCallTargets(name, vars, seen = new Set()) {
    const names = new Set()
    if (typeof name !== 'string' || !name) return names
    names.add(name)
    if (seen.has(name)) return names
    const bound = vars.get(name)
    if (!bound) return names
    const nextSeen = new Set(seen)
    nextSeen.add(name)
    for (const expr of bound) {
        if (expr?.type === 'Ident' && typeof expr.name === 'string') {
            for (const target of resolveCallTargets(expr.name, vars, nextSeen)) names.add(target)
        } else if (expr?.type === 'Call' && typeof expr.name === 'string') {
            for (const target of resolveCallTargets(expr.name, vars, nextSeen)) names.add(target)
        }
    }
    return names
}

function choiceNodeUsesOnly1x(node, spec, vars, seen = new Set()) {
    if (!node || typeof node !== 'object') return false
    if (node.type === 'Ident') {
        if (spec.allowedKeys.has(node.name)) return true
        if (spec.addedKeys.has(node.name)) return false
        const bound = vars.get(node.name)
        if (bound && bound.length > 0 && !seen.has(node.name)) {
            const nextSeen = new Set(seen)
            nextSeen.add(node.name)
            return bound.every(expr => choiceNodeUsesOnly1x(expr, spec, vars, nextSeen))
        }
        return false
    }
    if (node.type === 'Member' && Array.isArray(node.path) && node.path.length > 0) {
        const leaf = node.path[node.path.length - 1]
        return typeof leaf === 'string' && spec.allowedKeys.has(leaf)
    }
    if (node.type === 'Number' && typeof node.value === 'number') {
        return spec.allowedValues.has(node.value)
    }
    return false
}

function callContextFits1xInterface(callContext, compat) {
    if (compat.addedGlobals.size === 0 && compat.choiceSpecs.size === 0) return true
    if (callContext === null || callContext === undefined) return false
    const rawAst = ownProp(callContext, 'ast')
    const rawDsl = ownProp(callContext, 'dsl')
    const rawEffectId = ownProp(callContext, 'effectId')
    const ast = typeof callContext === 'string'
        ? parse(lex(callContext))
        : (rawAst || (typeof rawDsl === 'string' ? parse(lex(rawDsl)) : null))
    if (!ast || typeof ast !== 'object') return false
    const expectedNs = typeof rawEffectId === 'string' && rawEffectId.includes('/')
        ? rawEffectId.split('/', 2)[0]
        : null
    const { vars, calls } = collectAstBindingsAndCalls(ast)
    for (const call of calls) {
        const targets = resolveCallTargets(call.name, vars)
        if (!targets.has(compat.func)) continue
        const callNs = call.namespace?.name || null
        if (expectedNs && callNs && callNs !== expectedNs) continue
        const posArgs = Array.isArray(call.args) ? call.args : []
        for (let i = 0; i < posArgs.length; i++) {
            const paramName2x = compat.globals2xOrder[i]
            const paramName1x = compat.aliasTo1x.get(paramName2x) ?? paramName2x
            if (!paramName2x || compat.addedGlobals.has(paramName2x) || compat.globals1xOrder[i] !== paramName1x) {
                return false
            }
            const choiceSpec = compat.choiceSpecs.get(paramName2x)
            if (choiceSpec && !choiceNodeUsesOnly1x(posArgs[i], choiceSpec, vars)) {
                return false
            }
        }
        const kwargs = call.kwargs && typeof call.kwargs === 'object' ? call.kwargs : {}
        for (const [key, valNode] of Object.entries(kwargs)) {
            const canonical2x = compat.to2x.get(key)
                ?? (compat.paramAliases && Object.prototype.hasOwnProperty.call(compat.paramAliases, key)
                    ? compat.paramAliases[key]
                    : key)
            if (compat.addedGlobals.has(canonical2x)) return false
            const choiceSpec = compat.choiceSpecs.get(canonical2x)
            if (choiceSpec && !choiceNodeUsesOnly1x(valNode, choiceSpec, vars)) {
                return false
            }
        }
    }
    return true
}

/**
 * Return the `{ [name2x]: name1x }` parameter rename map active when `def2x`
 * matches `def1x` via `def2x.paramAliases`, or `null` if the interfaces are
 * incompatible.
 */
export function substitutedParamAliases(def1x, def2x, fallbackName = '', effectId = null) {
    const compat = analyzeEffectInterfaceCompatibility(def1x, def2x, fallbackName, effectId)
    if (!compat.compatible) return null
    return Object.fromEntries(compat.aliasTo1x)
}

/**
 * Rewrite aliased 2.x keyword argument names back to their 1.5.0 parameter
 * names on calls targeting substituted 1.5.0 effects so each substituted call
 * binds the program's argument under the 1.5.0 name.
 */
export function applySubstitutedParamAliases(dsl, substitutedSpecs) {
    if (typeof dsl !== 'string' || !substitutedSpecs) return dsl
    const specs = []
    for (const raw of ownArrayOrIterable(substitutedSpecs)) {
        const rawAliases = ownProp(raw, 'aliases')
        if (!isPlainObject(rawAliases)) continue
        const entries = Object.entries(rawAliases).filter(([k, v]) => typeof k === 'string' && k && typeof v === 'string' && v && k !== v)
        if (entries.length === 0) continue
        const rawEffectId = ownProp(raw, 'effectId')
        const effectId = typeof rawEffectId === 'string' ? rawEffectId : ''
        const [nsFromId, nameFromId] = effectId.includes('/') ? effectId.split('/', 2) : [null, effectId || null]
        const rawFunc = ownProp(raw, 'func')
        const func = typeof rawFunc === 'string' && rawFunc ? rawFunc : nameFromId
        if (!func) continue
        const rawNamespace = ownProp(raw, 'namespace')
        specs.push({
            effectId: effectId || func,
            namespace: typeof rawNamespace === 'string' && rawNamespace ? rawNamespace : nsFromId,
            func,
            aliases: Object.fromEntries(entries),
        })
    }
    if (specs.length === 0) return dsl

    const src = new SourceSpans(dsl)
    const ast = parse(src.tokens)
    const { vars, calls } = collectAstBindingsAndCalls(ast)
    const edits = []

    for (const call of calls) {
        const targets = resolveCallTargets(call.name, vars)
        const callNs = call.namespace?.name || null
        const matching = specs.filter(spec =>
            targets.has(spec.func) && (!callNs || !spec.namespace || callNs === spec.namespace))
        if (matching.length === 0) continue
        const combinedAliases = Object.create(null)
        for (const spec of matching) {
            for (const [name2x, name1x] of Object.entries(spec.aliases)) {
                if (Object.prototype.hasOwnProperty.call(combinedAliases, name2x) && combinedAliases[name2x] !== name1x) {
                    throw new Error(`Conflicting substituted 1.5.0 alias for ${call.name}.${name2x}: '${combinedAliases[name2x]}' vs '${name1x}'`)
                }
                combinedAliases[name2x] = name1x
            }
        }
        const callIdx = src.indexAt(call.loc)
        if (callIdx === undefined) continue
        const callSpan = src.args(callIdx)
        if (!callSpan) continue
        for (const item of callSpan.items) {
            if (!item.name || !Object.prototype.hasOwnProperty.call(combinedAliases, item.name)) continue
            const name1x = combinedAliases[item.name]
            if (callSpan.items.some(other => other !== item && other.name === name1x)) {
                throw new Error(`Substituted call ${call.name} passes both 2.x '${item.name}' and 1.5.0 '${name1x}'`)
            }
            edits.push({
                start: src.start(item.first),
                end: src.end(item.first),
                text: name1x,
            })
        }
    }

    if (edits.length === 0) return dsl
    edits.sort((a, b) => b.start - a.start)
    let out = dsl
    for (const edit of edits) {
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
    }
    parse(lex(out))
    return out
}

/**
 * Return true iff the 1.5.0 reference definition and live 2.x definition share
 * a compatible callable/pipeline interface for framing-corpus substitution.
 * Non-global interface fields must match exactly (with aliased 2.x global names
 * mapped back to their 1.5.0 names in pass inputs); every 1.5.0 global must
 * exist directly or via `def2x.paramAliases` and keep an identical normalized
 * spec (`type`, `default`, `min`, `max`, and every 1.5.0 `choices` entry),
 * except that an `(effectId, param)` pair listed in `APPROVED_DISCRETE_INT_PARAMS`
 * may transition `type` from `'float'` (1.5.0) to `'int'` (2.x) when `default`,
 * `min`, and `max` match exactly. 2.x may add new globals and/or new choice
 * values. When 2.x is a strict superset of 1.5.0, `callContext` (a 2.x DSL
 * string or `{ dsl | ast, effectId }`) is required and every call to the effect
 * must use no added global and no added choice value.
 */
export function effectInterfacesMatch(def1x, def2x, fallbackName = '', callContext = null) {
    const rawEffectId = ownProp(callContext, 'effectId')
    const effectId = typeof rawEffectId === 'string' ? rawEffectId : null
    const compat = analyzeEffectInterfaceCompatibility(def1x, def2x, fallbackName, effectId)
    if (!compat.compatible) return false
    return callContextFits1xInterface(callContext, compat)
}

/**
 * Collect every effect ID eligible for 1.5.0 upstream substitution on the 2.x
 * framing leg from a W25 wave file: `waves.awaiting` together with every effect
 * listed in `waves.waves` (which persists after a boundary empties `awaiting`).
 */
export function w25SubstitutionCandidates(waveFile) {
    const candidates = new Set()
    const rawAwaiting = ownProp(waveFile, 'awaiting')
    for (const id of Array.isArray(rawAwaiting) ? ownArrayOrIterable(rawAwaiting) : []) candidates.add(id)
    const rawWaves = ownProp(waveFile, 'waves')
    if (isPlainObject(rawWaves)) {
        for (const ids of Object.values(rawWaves)) {
            if (!Array.isArray(ids)) continue
            for (const id of ownArrayOrIterable(ids)) candidates.add(id)
        }
    }
    return candidates
}

/**
 * Resolve which effects a framing corpus case supplies from the pinned 1.5.0
 * reference on the 2.x leg. Only non-camera, non-renderer effects present in
 * `waves.json`'s `awaiting` or `waves` lists whose interface matches 1.5.0's
 * are eligible.
 */
export function resolveAwaitingSubstitutions(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
        throw new TypeError('resolveAwaitingSubstitutions requires a plain options object')
    }
    const caseEffects = ownProp(options, 'caseEffects')
    const awaiting = ownOrDefault(options, 'awaiting', null)
    const waves = ownOrDefault(options, 'waves', null)
    const waveFile = ownOrDefault(options, 'waveFile', null)
    const cameraEffects = ownOrDefault(options, 'cameraEffects', null)
    const interfacesMatch = ownProp(options, 'interfacesMatch')
    const eligible = new Set()
    if (waveFile) {
        for (const id of w25SubstitutionCandidates(waveFile)) eligible.add(id)
    }
    if (awaiting) {
        for (const id of ownArrayOrIterable(awaiting)) eligible.add(id)
    }
    if (isPlainObject(waves)) {
        for (const ids of Object.values(waves)) {
            if (!Array.isArray(ids)) continue
            for (const id of ownArrayOrIterable(ids)) eligible.add(id)
        }
    }
    const scopeSets = ownProp(waveFile, 'scopeSets')
    const effectiveCameraEffects = cameraEffects ?? ownProp(scopeSets, 'camera') ?? null
    const matches = typeof interfacesMatch === 'function'
        ? interfacesMatch
        : typeof interfacesMatch?.has === 'function'
            ? id => Boolean(interfacesMatch.has(id))
            : () => false
    const substituted = new Set()
    for (const effectId of ownArrayOrIterable(caseEffects)) {
        if (!eligible.has(effectId)) continue
        if (isCameraOrRendererEffect(effectId, effectiveCameraEffects)) continue
        if (!matches(effectId)) continue
        substituted.add(effectId)
    }
    return [...substituted].sort()
}

/** Camera and renderer-framing parameter names that reference-input alignment may never touch. */
export const CAMERA_PARAMETERS = Object.freeze(new Set([
    'rotateX', 'rotateY', 'rotateZ', 'posX', 'posY', 'posZ',
    'viewScale', 'fieldOfView', 'zoom', 'viewMode',
    'focalDistance', 'sizeDistance', 'brightnessDistance',
    'camera', 'pos', 'target', 'up', 'fov', 'near', 'far', 'height', 'ortho', 'projection',
]))

const REFERENCE_INPUT_KEYS = ['effect', 'param', 'line', 'source', 'value', 'reason']
const STATE_SIZE_INPUT_KEYS = ['effect', 'param', 'line', 'source', 'value', 'reason']
// Effects whose 1.5.0 hidden `stateSize` global defaulted to 256 in pipelineUniforms.
const LEGACY_150_STATE_SIZE_CLOBBERS = Object.freeze({
    flow: 256,
    attractor: 256,
    life: 256,
    dla: 256,
    physical: 256,
})
// Effects whose 1.5.0 non-inherited `stateSize` texture wrote pipelineUniforms.stateSize
// back over the emitter's scoped `stateSize_<emitter>` uniform while pointsEmit's own
// init pass kept the written uniform `stateSize` (split-brain state).
const LEGACY_150_STATE_SIZE_WRITERS = Object.freeze(new Set(['life', 'pointsBillboardRender']))
const STATE_SIZE_ENUM_BY_VALUE = Object.freeze({
    64: 'x64',
    128: 'x128',
    256: 'x256',
    512: 'x512',
    1024: 'x1024',
    2048: 'x2048',
})
const OSC_TYPE_MAP = Object.freeze({ sine: 0, tri: 1, saw: 2, sawInv: 3, square: 4, noise: 5, noise2d: 6 })
const DISCRETE_INT_BY_EFFECT = (() => {
    const byEffect = new Map()
    for (const { effectId, param } of APPROVED_DISCRETE_INT_PARAMS) {
        let entry = byEffect.get(effectId)
        if (!entry) {
            const [ns, funcDir] = effectId.split('/')
            const def = JSON.parse(fs.readFileSync(path.join(repoRoot, `shaders/effects/${effectId}/definition.json`), 'utf8'))
            const funcName = def.func || funcDir
            const globalNames = Object.keys(def.globals || {})
            entry = {
                funcName,
                ns,
                effect: `${ns}.${funcName}`,
                globalNames,
                def,
                paramMap: new Map(),
            }
            byEffect.set(effectId, entry)
        }
        const spec = entry.def.globals?.[param]
        if (!spec || spec.type !== 'int' || typeof spec.min !== 'number' || typeof spec.max !== 'number') {
            throw new Error(`Approved discrete integer parameter ${effectId}.${param} lacks int metadata in definition.json`)
        }
        entry.paramMap.set(param, {
            param,
            positionalIndex: entry.globalNames.indexOf(param),
            min: spec.min,
            max: spec.max,
        })
    }
    return byEffect
})()

class SourceSpans {
    constructor(text) {
        this.text = text
        this.tokens = lex(text)
        this.byLoc = new Map()
        this.tokens.forEach((t, i) => {
            if (t.type !== 'COMMENT') this.byLoc.set(`${t.line}:${t.col}`, i)
        })
    }

    start(i) { return this.tokens[i].position.start }
    end(i) { return this.tokens[i].position.end }
    slice(a, b) { return this.text.slice(this.start(a), this.end(b)) }
    indexAt(loc) { return loc ? this.byLoc.get(`${loc.line}:${loc.col}`) : undefined }

    next(i) {
        let j = i + 1
        while (this.tokens[j]?.type === 'COMMENT') j++
        return j
    }

    args(i) {
        const toks = this.tokens
        const open = this.next(i)
        if (toks[open]?.type !== 'LPAREN') return null
        const items = []
        let depth = 0
        let item = null
        for (let j = open + 1; j < toks.length; j++) {
            const t = toks[j]
            if (t.type === 'EOF') return null
            if (depth === 0 && (t.type === 'COMMA' || t.type === 'RPAREN')) {
                if (item && item.first !== undefined) items.push(this._finish(item))
                item = null
                if (t.type === 'RPAREN') return { name: i, open, close: j, items }
                continue
            }
            if (t.type === 'LPAREN' || t.type === 'LBRACKET' || t.type === 'LBRACE') depth++
            else if (t.type === 'RPAREN' || t.type === 'RBRACKET' || t.type === 'RBRACE') depth--
            if (!item) item = { lead: j }
            if (t.type !== 'COMMENT') {
                if (item.first === undefined) item.first = j
                item.last = j
            }
        }
        return null
    }

    _finish(item) {
        const toks = this.tokens
        const second = this.next(item.first)
        if (toks[item.first].type === 'IDENT' && toks[second]?.type === 'COLON' && second < item.last + 1) {
            item.name = toks[item.first].lexeme
            item.value = this.next(second)
        } else {
            item.value = item.first
        }
        return item
    }
}

function numericLiteralValue(node) {
    if (!node || typeof node !== 'object') return undefined
    if (node.type === 'Number' && typeof node.value === 'number') return node.value
    if ((node.type === 'UnaryExpr' || node.type === 'Unary') && node.op === '-') {
        const inner = node.arg ?? node.expr ?? node.operand
        if (inner?.type === 'Number' && typeof inner.value === 'number') return -inner.value
    }
    return undefined
}

function evaluateOscillatorAst(node, renderTime) {
    if (!node || node.type !== 'Oscillator') return { ok: false, error: 'not an Oscillator AST node' }
    let oscType
    if (node.oscType?.type === 'Member' && Array.isArray(node.oscType.path)) {
        oscType = OSC_TYPE_MAP[node.oscType.path[node.oscType.path.length - 1]]
    } else if (node.oscType?.type === 'Ident') {
        oscType = OSC_TYPE_MAP[node.oscType.name]
    } else if (node.oscType?.type === 'Number') {
        oscType = node.oscType.value
    } else if (typeof node.oscType === 'number') {
        oscType = node.oscType
    } else if (node.oscType === undefined) {
        oscType = 0
    }
    if (!Number.isInteger(oscType) || oscType < 0 || oscType > 6) {
        return { ok: false, error: 'unsupported oscillator type' }
    }
    const min = node.min === undefined ? 0 : numericLiteralValue(node.min)
    const max = node.max === undefined ? 1 : numericLiteralValue(node.max)
    const speed = node.speed === undefined ? 1 : numericLiteralValue(node.speed)
    const offset = node.offset === undefined ? 0 : numericLiteralValue(node.offset)
    const seed = node.seed === undefined ? 1 : numericLiteralValue(node.seed)
    if (![min, max, speed, offset, seed].every(v => typeof v === 'number' && Number.isFinite(v))) {
        return { ok: false, error: 'oscillator has non-literal automation parameter' }
    }
    const pct = evaluateOscillator({ type: 'Oscillator', oscType, min, max, speed, offset, seed }, renderTime)
    return { ok: true, pct }
}

function validateReferenceInputHeader(entry, check) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { error: 'entry must be an object' }
    }
    const keys = Object.keys(entry)
    for (const k of REFERENCE_INPUT_KEYS) {
        if (!keys.includes(k)) return { error: `missing required key ${k}` }
    }
    for (const k of keys) {
        if (!REFERENCE_INPUT_KEYS.includes(k)) return { error: `unexpected key ${k}` }
    }
    if (typeof entry.effect !== 'string' || !entry.effect) return { error: 'effect must be a non-empty string' }
    if (typeof entry.param !== 'string' || !entry.param) return { error: 'param must be a non-empty string' }
    if (!Number.isInteger(entry.line) || entry.line < 1) return { error: 'line must be a positive integer' }
    if (typeof entry.source !== 'string' || !entry.source.trim()) return { error: 'source must be a non-empty string' }
    if (typeof entry.value !== 'number' || !Number.isInteger(entry.value)) return { error: 'value must be an integer' }
    if (typeof entry.reason !== 'string' || !entry.reason.trim()) return { error: 'reason must be a non-empty string' }

    const effectBase = entry.effect.includes('/') ? entry.effect.split('/')[1] : entry.effect
    if (CAMERA_PARAMETERS.has(entry.param) || RENDERERS.includes(effectBase) || effectBase === 'camera') {
        return { error: `${entry.effect}.${entry.param} is a camera or renderer-framing parameter and may not be substituted` }
    }
    const target = DISCRETE_INT_BY_EFFECT.get(entry.effect)
    const paramSpec = target?.paramMap.get(entry.param)
    if (!target || !paramSpec) {
        return { error: `${entry.effect}.${entry.param} is not a revision-3 discrete integer parameter` }
    }
    if (check?.frame !== 0 || check?.time !== 0) {
        return { error: `reference-input substitution requires single-frame frame 0 at time 0 (got frame=${check?.frame}, time=${check?.time})` }
    }
    return { target, paramSpec }
}

function locateReferenceInputArg(call, entry, paramSpec, src, lineLabel) {
    const callIdx = src.indexAt(call.loc)
    if (callIdx === undefined) return { error: `could not locate token for ${entry.effect} at line ${lineLabel}` }
    const callSpan = src.args(callIdx)
    if (!callSpan) return { error: `could not locate argument list for ${entry.effect} at line ${lineLabel}` }

    let astArg
    let argSpan
    if (call.kwargs && Object.prototype.hasOwnProperty.call(call.kwargs, entry.param)) {
        astArg = call.kwargs[entry.param]
        argSpan = callSpan.items.find(item => item.name === entry.param)
    } else {
        const positional = callSpan.items.filter(item => !item.name)
        if (call.args && paramSpec.positionalIndex < call.args.length && paramSpec.positionalIndex < positional.length) {
            astArg = call.args[paramSpec.positionalIndex]
            argSpan = positional[paramSpec.positionalIndex]
        }
    }
    if (!astArg || !argSpan) {
        return { error: `${entry.effect} on line ${lineLabel} does not pass ${entry.param}` }
    }
    return { astArg, argSpan }
}

function evaluateReferenceInputEdit(entry, astArg, argSpan, paramSpec, src, vars, check, lineLabel) {
    let expectedSource
    let rawFloat
    const litNum = numericLiteralValue(astArg)
    if (litNum !== undefined) {
        expectedSource = src.slice(argSpan.value, argSpan.last)
        rawFloat = litNum
    } else {
        const resolved = astArg.type === 'Ident' && vars.has(astArg.name) ? vars.get(astArg.name) : astArg
        if (resolved?.type !== 'Oscillator') {
            return { error: `${entry.effect}.${entry.param} on line ${lineLabel} is neither a numeric literal nor an oscillator` }
        }
        const oscIdx = src.indexAt(resolved.loc)
        const oscSpan = oscIdx === undefined ? null : src.args(oscIdx)
        if (!oscSpan) {
            return { error: `could not locate oscillator source span for ${entry.effect}.${entry.param} on line ${lineLabel}` }
        }
        expectedSource = src.slice(oscIdx, oscSpan.close)
        const evaluated = evaluateOscillatorAst(resolved, check.time)
        if (!evaluated.ok) {
            return { error: `${entry.effect}.${entry.param} on line ${lineLabel}: ${evaluated.error}` }
        }
        rawFloat = paramSpec.min + evaluated.pct * (paramSpec.max - paramSpec.min)
    }

    const coerced = coerceDiscreteInt(rawFloat, { min: paramSpec.min, max: paramSpec.max })
    if (!coerced.ok) {
        return { error: `${entry.effect}.${entry.param} on line ${lineLabel}: discrete int coercion failed (${coerced.reason})` }
    }
    if (coerced.value === rawFloat) {
        return { error: `${entry.effect}.${entry.param} on line ${lineLabel}: value ${rawFloat} is already an exact integer and needs no substitution` }
    }
    if (entry.source !== expectedSource) {
        return { error: `${entry.effect}.${entry.param} on line ${lineLabel}: recorded source "${entry.source}" does not match program "${expectedSource}"` }
    }
    if (!Object.is(entry.value, coerced.value)) {
        return { error: `${entry.effect}.${entry.param} on line ${lineLabel}: recorded value ${entry.value} does not match recomputed ${coerced.value} (from ${rawFloat})` }
    }

    return {
        start: src.start(argSpan.value),
        end: src.end(argSpan.last),
        replacement: String(coerced.value),
    }
}

/**
 * Resolve one declared reference-input entry against `program` at `check.time`
 * (single frame `check.frame === 0`), recomputing the exact integer substitution
 * and returning the argument's character span in `program`.
 */
function resolveReferenceInput(entry, program, ast, src, vars, check) {
    const header = validateReferenceInputHeader(entry, check)
    if (header.error) return header
    const { target, paramSpec } = header

    const calls = walkCalls(ast.plans).filter(call =>
        call.loc?.line === entry.line &&
        (call.name === target.funcName || call.name === target.effect))
    if (calls.length !== 1) {
        return { error: `expected 1 ${entry.effect} call on line ${entry.line}, found ${calls.length}` }
    }
    const located = locateReferenceInputArg(calls[0], entry, paramSpec, src, entry.line)
    if (located.error) return located
    return evaluateReferenceInputEdit(entry, located.astArg, located.argSpan, paramSpec, src, vars, check, entry.line)
}

/**
 * Validate every declared `referenceInputs` list across `cases`, recomputing each
 * substituted value from the case's program file at `check.time` (frame 0).
 */
export function referenceInputProblems(cases, readCase, check) {
    if (!isDenseArray(cases)) {
        throw new TypeError('referenceInputProblems requires a dense cases array')
    }
    if (typeof readCase !== 'function') {
        throw new TypeError('referenceInputProblems requires a readCase function')
    }
    if (!isPlainObject(check)) {
        throw new TypeError('referenceInputProblems requires a check object')
    }
    const problems = []
    for (const entry of cases) {
        const id = firstCaseId(entry, 'referenceInputProblems')
        const rawRefInputs = ownProp(entry, 'referenceInputs')
        if (rawRefInputs === undefined) continue
        if (!isDenseArray(rawRefInputs) || rawRefInputs.length === 0) {
            problems.push(`${id}: referenceInputs must be a non-empty array when present`)
            continue
        }
        const entryFile = ownProp(entry, 'file')
        const program = readCase(entryFile)
        if (typeof program !== 'string') {
            problems.push(`${id}: missing case file ${formatValue(entryFile)}`)
            continue
        }
        const src = new SourceSpans(program)
        const ast = parse(src.tokens)
        const vars = new Map((ast.vars || []).map(v => [v.name, v.expr]))
        const seen = new Set()
        for (const item of rawRefInputs) {
            const key = `${formatValue(ownProp(item, 'effect'))}:${formatValue(ownProp(item, 'param'))}:${formatValue(ownProp(item, 'line'))}`
            if (seen.has(key)) {
                problems.push(`${id}: duplicate referenceInputs target ${key}`)
                continue
            }
            seen.add(key)
            const resolved = resolveReferenceInput(item, program, ast, src, vars, check)
            if (resolved.error) problems.push(`${id}: ${resolved.error}`)
        }
    }
    return problems
}

/**
 * Apply validated reference-input substitutions to a 1.x reference program string.
 * Touches only the declared non-camera discrete-int call arguments on the 1.x side;
 * returns `program` byte-for-byte unchanged when `referenceInputs` is absent.
 */
export function applyReferenceInputs(program, referenceInputs, check) {
    if (typeof program !== 'string') {
        throw new TypeError('applyReferenceInputs requires a program string')
    }
    if (referenceInputs === undefined || referenceInputs === null) return program
    if (!isDenseArray(referenceInputs)) {
        throw new TypeError('applyReferenceInputs requires a dense referenceInputs array')
    }
    if (referenceInputs.length === 0) return program
    const src = new SourceSpans(program)
    const ast = parse(src.tokens)
    const vars = new Map((ast.vars || []).map(v => [v.name, v.expr]))
    const seen = new Set()
    const edits = []
    for (const item of referenceInputs) {
        const key = `${formatValue(ownProp(item, 'effect'))}:${formatValue(ownProp(item, 'param'))}:${formatValue(ownProp(item, 'line'))}`
        if (seen.has(key)) throw new Error(`Duplicate referenceInputs target ${key}`)
        seen.add(key)
        const resolved = resolveReferenceInput(item, program, ast, src, vars, check)
        if (resolved.error) throw new Error(resolved.error)
        edits.push(resolved)
    }
    edits.sort((a, b) => b.start - a.start)
    for (let i = 1; i < edits.length; i++) {
        if (edits[i].end > edits[i - 1].start) throw new Error('Overlapping referenceInputs edits')
    }
    let out = program
    for (const edit of edits) {
        out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end)
    }
    return out
}

/**
 * Mirror validated `referenceInputs` onto the migrated 2.x leg for effects that
 * are substituted from the pinned 1.5.0 reference, so both legs feed identical
 * rounded values into the 1.5.0 float-typed parameter. Leaves non-substituted
 * effects untouched and accepts arguments that `migrate()` already rounded to
 * the exact target integer `item.value`.
 */
export function applySubstitutedReferenceInputs(program2x, referenceInputs, substitutedIds, check, options = {}) {
    if (typeof program2x !== 'string') {
        throw new TypeError('applySubstitutedReferenceInputs requires a program2x string')
    }
    if (options !== undefined && options !== null && !isPlainObject(options)) {
        throw new TypeError('applySubstitutedReferenceInputs options must be a plain object')
    }
    if (referenceInputs === undefined || referenceInputs === null) return program2x
    if (!isDenseArray(referenceInputs)) {
        throw new TypeError('applySubstitutedReferenceInputs requires a dense referenceInputs array')
    }
    if (referenceInputs.length === 0 || !substitutedIds) return program2x
    if (!(substitutedIds instanceof Set) && !isDenseArray(substitutedIds)) {
        throw new TypeError('applySubstitutedReferenceInputs substitutedIds must be a Set or dense array')
    }
    const raw1x = ownOrDefault(options, 'raw1x', null)
    const substitutedSet = substitutedIds instanceof Set ? substitutedIds : new Set(substitutedIds)
    const active = referenceInputs.filter(item => substitutedSet.has(ownProp(item, 'effect')))
    if (active.length === 0) return program2x

    const src2x = new SourceSpans(program2x)
    const ast2x = parse(src2x.tokens)
    const vars2x = new Map((ast2x.vars || []).map(v => [v.name, v.expr]))
    const src1x = typeof raw1x === 'string' ? new SourceSpans(raw1x) : null
    const ast1x = src1x ? parse(src1x.tokens) : null
    const vars1x = ast1x ? new Map((ast1x.vars || []).map(v => [v.name, v.expr])) : null
    const seen = new Set()
    const edits = []

    for (const item of active) {
        const key = `${formatValue(ownProp(item, 'effect'))}:${formatValue(ownProp(item, 'param'))}:${formatValue(ownProp(item, 'line'))}`
        if (seen.has(key)) throw new Error(`Duplicate referenceInputs target ${key}`)
        seen.add(key)

        const header = validateReferenceInputHeader(item, check)
        if (header.error) throw new Error(header.error)
        const { target, paramSpec } = header
        const isTargetCall = call => call.name === target.funcName || call.name === target.effect

        let call2x
        if (src1x && ast1x) {
            const resolved1x = resolveReferenceInput(item, raw1x, ast1x, src1x, vars1x, check)
            if (resolved1x.error) throw new Error(resolved1x.error)
            const calls1x = walkCalls(ast1x.plans).filter(isTargetCall)
            const ordinal = calls1x.findIndex(call => call.loc?.line === item.line)
            const calls2x = walkCalls(ast2x.plans).filter(isTargetCall)
            if (ordinal < 0 || calls2x.length !== calls1x.length) {
                throw new Error(`Could not align migrated 2.x call for ${item.effect} from line ${item.line}: found ${calls1x.length} in 1.x vs ${calls2x.length} in 2.x`)
            }
            call2x = calls2x[ordinal]
        } else {
            const calls2x = walkCalls(ast2x.plans).filter(call => call.loc?.line === item.line && isTargetCall(call))
            if (calls2x.length !== 1) {
                throw new Error(`expected 1 ${item.effect} call on line ${item.line}, found ${calls2x.length}`)
            }
            call2x = calls2x[0]
        }

        const lineLabel = call2x.loc?.line ?? item.line
        const located = locateReferenceInputArg(call2x, item, paramSpec, src2x, lineLabel)
        if (located.error) throw new Error(located.error)

        const litNum = numericLiteralValue(located.astArg)
        if (litNum !== undefined && Object.is(litNum, item.value)) {
            continue
        }

        // The original source was checked verbatim above. The migrated
        // oscillator must match that same expression with its typed names.
        let reference = item
        if (src1x && item.source.startsWith('osc(')) {
            const binding = 'let reference = '
            const migrated = migrate(`search synth\n${binding}${item.source}`).source
            reference = { ...item, source: migrated.slice(migrated.indexOf(binding) + binding.length) }
        }
        const evaluated = evaluateReferenceInputEdit(reference, located.astArg, located.argSpan, paramSpec, src2x, vars2x, check, lineLabel)
        if (evaluated.error) throw new Error(evaluated.error)
        edits.push(evaluated)
    }

    if (edits.length === 0) return program2x
    edits.sort((a, b) => b.start - a.start)
    for (let i = 1; i < edits.length; i++) {
        if (edits[i].end > edits[i - 1].start) throw new Error('Overlapping substituted referenceInputs edits')
    }
    let out = program2x
    for (const edit of edits) {
        out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end)
    }
    parse(lex(out))
    return out
}

// The native renderer resolves the fixture's constant function before allocation.
// Read only a literal from the parsed program, independently of the runtime.
export function emitterSizes(program) {
    return findParticleEmitterSegments(parse(lex(program))).map(segment => {
        const { isFunctionSource, writtenValue } = segment
        if (!isFunctionSource) return { stateSize: writtenValue, isFunctionSource }
        const literal = segment.call.kwargs.stateSize.src.trim()
        if (!/^\d+$/.test(literal) || !Object.hasOwn(STATE_SIZE_VALUE_BY_TOKEN, literal)) {
            throw new Error('Expected a supported constant stateSize in the framing corpus')
        }
        return { stateSize: STATE_SIZE_VALUE_BY_TOKEN[literal], isFunctionSource }
    })
}

/** Walk a plan chain in execution order, descending into subchains but skipping call arguments. */
function walkPlanCalls(node, out = []) {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
        for (const item of node) walkPlanCalls(item, out)
        return out
    }
    if (node.type === 'Call') {
        out.push(node)
        return out
    }
    for (const [key, value] of Object.entries(node)) {
        if (key === 'kwargs' || key === 'args' || key === 'loc') continue
        walkPlanCalls(value, out)
    }
    return out
}

/**
 * Identify every `pointsEmit` call in `ast` whose explicit `stateSize` was
 * silently overwritten by 1.5.0's downstream particle behavior/renderer bug.
 * Returns a Map keyed by `pointsEmit` line number.
 */
export function legacy150OverwrittenEmitters(ast) {
    const overwritten = new Map()
    for (const plan of ast.plans || []) {
        const calls = walkPlanCalls(plan)
        let currentEmit = null
        let clobbered = null
        for (const call of calls) {
            if (call.kwargs?._skip?.type === 'Bool' && call.kwargs._skip.value === true) continue
            const base = call.name.includes('.') ? call.name.split('.').pop() : call.name
            if (base === 'pointsEmit') {
                const arg = call.kwargs?.stateSize
                const isFunctionSource = arg?.type === 'Func'
                let writtenToken = null
                if (arg?.type === 'Ident') writtenToken = arg.name
                else if (arg?.type === 'Number') writtenToken = String(arg.value)
                const writtenValue = writtenToken !== null && Object.hasOwn(STATE_SIZE_VALUE_BY_TOKEN, writtenToken)
                    ? STATE_SIZE_VALUE_BY_TOKEN[writtenToken]
                    : 256
                currentEmit = {
                    call,
                    line: call.loc?.line,
                    writtenToken,
                    writtenValue,
                    isFunctionSource,
                    overwrittenTo: isFunctionSource ? 256 : null,
                    clobberedBy: isFunctionSource ? 'pointsEmit' : null,
                    writtenBy: isFunctionSource ? 'pointsEmit' : null,
                }
                clobbered = null
            } else if (currentEmit) {
                if (Object.hasOwn(LEGACY_150_STATE_SIZE_CLOBBERS, base)) {
                    clobbered = { value: LEGACY_150_STATE_SIZE_CLOBBERS[base], effect: base }
                }
                if (LEGACY_150_STATE_SIZE_WRITERS.has(base) && clobbered !== null) {
                    currentEmit.overwrittenTo = clobbered.value
                    currentEmit.clobberedBy = clobbered.effect
                    currentEmit.writtenBy = base
                }
            }
            if (currentEmit && currentEmit.overwrittenTo !== null && (currentEmit.isFunctionSource || currentEmit.writtenValue !== currentEmit.overwrittenTo)) {
                overwritten.set(currentEmit.line, currentEmit)
            }
        }
    }
    return overwritten
}

/**
 * Compute the line-number shift introduced by `migrate()`'s leading directives
 * (`migration 5` / `camera(...)`) before the body of a 1.x program.
 */
export function migratedLineOffset(raw1x, migrated2x) {
    if (typeof raw1x !== 'string' || typeof migrated2x !== 'string') {
        throw new TypeError('migratedLineOffset requires raw1x and migrated2x strings')
    }
    const rawLines = raw1x.split('\n')
    const migLines = migrated2x.split('\n')
    const start = lex(migrated2x).find(token => token.type === 'SEARCH')?.line ?? 1
    let inserted = 0
    for (let i = start; i < migLines.length; i++) {
        if (migLines[i] === rawLines[start]) break
        if (/^(migration\s+\d+|camera\()/.test(migLines[i])) inserted++
        else break
    }
    return inserted
}

/**
 * Resolve one declared `stateSizeInputs` entry against a 1.x or migrated 2.x
 * program, verifying that 1.5.0 actually produced split-brain stateSize
 * corruption on that `pointsEmit` call (256x256 textures with uniform stateSize
 * != 256) and returning the exact token span to align to `x256`.
 */
function resolveStateSizeInput(item, src, overwrittenMap, lineOffset = 0) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { error: 'entry must be an object' }
    }
    const keys = Object.keys(item)
    for (const k of STATE_SIZE_INPUT_KEYS) {
        if (!keys.includes(k)) return { error: `missing required key ${k}` }
    }
    for (const k of keys) {
        if (!STATE_SIZE_INPUT_KEYS.includes(k)) return { error: `unexpected key ${k}` }
    }
    if (typeof item.effect !== 'string' || !item.effect) return { error: 'effect must be a non-empty string' }
    if (typeof item.param !== 'string' || !item.param) return { error: 'param must be a non-empty string' }
    if (!Number.isInteger(item.line) || item.line < 1) return { error: 'line must be a positive integer' }
    if (typeof item.source !== 'string' || !item.source.trim()) return { error: 'source must be a non-empty string' }
    if (typeof item.value !== 'string' || !item.value.trim()) return { error: 'value must be a non-empty string' }
    if (typeof item.reason !== 'string' || !item.reason.trim()) return { error: 'reason must be a non-empty string' }
    if (!/1\.5\.0/.test(item.reason) || !/split-brain|overwrite/i.test(item.reason)) {
        return { error: 'reason must explain the 1.5.0 stateSize overwrite / split-brain distortion' }
    }
    if (CAMERA_PARAMETERS.has(item.param)) {
        return { error: `${item.effect}.${item.param} is a camera or renderer-framing parameter and may not be substituted` }
    }
    if (item.effect !== 'render/pointsEmit' || item.param !== 'stateSize') {
        return { error: `${item.effect}.${item.param} is not render/pointsEmit.stateSize` }
    }

    const targetLine = item.line + lineOffset
    const overwritten = overwrittenMap.get(targetLine)
    if (!overwritten) {
        return { error: `render/pointsEmit on line ${item.line} is not overwritten by 1.5.0` }
    }

    const callIdx = src.indexAt(overwritten.call.loc)
    if (callIdx === undefined) return { error: `could not locate token for render/pointsEmit at line ${item.line}` }
    const callSpan = src.args(callIdx)
    if (!callSpan) return { error: `could not locate argument list for render/pointsEmit at line ${item.line}` }
    const argSpan = callSpan.items.find(arg => arg.name === 'stateSize')
    if (!argSpan) return { error: `render/pointsEmit on line ${item.line} does not pass keyword stateSize` }

    const expectedSource = src.slice(argSpan.value, argSpan.last)
    if (item.source !== expectedSource) {
        return { error: `render/pointsEmit.stateSize on line ${item.line}: recorded source "${item.source}" does not match program "${expectedSource}"` }
    }
    const expectedValue = STATE_SIZE_ENUM_BY_VALUE[overwritten.overwrittenTo]
    if (!expectedValue || item.value !== expectedValue) {
        return { error: `render/pointsEmit.stateSize on line ${item.line}: recorded value "${item.value}" does not match 1.5.0 overwritten value "${expectedValue}"` }
    }

    return {
        start: src.start(argSpan.value),
        end: src.end(argSpan.last),
        replacement: expectedValue,
    }
}

/**
 * Validate every declared `stateSizeInputs` list across `cases` against both
 * the raw 1.x program and the migrated 2.x program, requiring an exact 1:1
 * match with the emitters whose `stateSize` 1.5.0 overwrote to split-brain 256.
 */
export function stateSizeInputProblems(cases, readCase) {
    if (!isDenseArray(cases)) {
        throw new TypeError('stateSizeInputProblems requires a dense cases array')
    }
    if (typeof readCase !== 'function') {
        throw new TypeError('stateSizeInputProblems requires a readCase function')
    }
    const problems = []
    for (const entry of cases) {
        const id = firstCaseId(entry, 'stateSizeInputProblems')
        const entryFile = ownProp(entry, 'file')
        const raw = readCase(entryFile)
        if (typeof raw !== 'string') {
            problems.push(`${id}: missing case file ${formatValue(entryFile)}`)
            continue
        }
        const dsl2x = migrate(raw).source
        const offset = migratedLineOffset(raw, dsl2x)
        const src1x = new SourceSpans(raw)
        const ast1x = parse(src1x.tokens)
        const overwritten1x = legacy150OverwrittenEmitters(ast1x)
        const src2x = new SourceSpans(dsl2x)
        const ast2x = parse(src2x.tokens)
        const overwritten2x = legacy150OverwrittenEmitters(ast2x)

        const rawStateSizeInputs = ownProp(entry, 'stateSizeInputs')
        if (rawStateSizeInputs === undefined) {
            if (overwritten1x.size > 0 || overwritten2x.size > 0) {
                problems.push(`${id}: missing stateSizeInputs for 1.5.0-overwritten pointsEmit at line(s) ${[...overwritten1x.keys()].join(', ')}`)
            }
            continue
        }
        if (!isDenseArray(rawStateSizeInputs) || rawStateSizeInputs.length === 0) {
            problems.push(`${id}: stateSizeInputs must be a non-empty array when present`)
            continue
        }
        const seen = new Set()
        const covered1x = new Set()
        const covered2x = new Set()
        for (const item of rawStateSizeInputs) {
            const key = `${formatValue(ownProp(item, 'effect'))}:${formatValue(ownProp(item, 'param'))}:${formatValue(ownProp(item, 'line'))}`
            if (seen.has(key)) {
                problems.push(`${id}: duplicate stateSizeInputs target ${key}`)
                continue
            }
            seen.add(key)
            const r1 = resolveStateSizeInput(item, src1x, overwritten1x, 0)
            if (r1.error) {
                problems.push(`${id}: ${r1.error}`)
                continue
            }
            covered1x.add(item.line)
            const r2 = resolveStateSizeInput(item, src2x, overwritten2x, offset)
            if (r2.error) {
                problems.push(`${id} (migrated 2.x): ${r2.error}`)
                continue
            }
            covered2x.add(item.line + offset)
        }
        for (const line of overwritten1x.keys()) {
            if (!covered1x.has(line)) {
                problems.push(`${id}: stateSizeInputs does not cover 1.5.0-overwritten pointsEmit on line ${line}`)
            }
        }
        for (const line of overwritten2x.keys()) {
            if (!covered2x.has(line)) {
                problems.push(`${id}: stateSizeInputs does not cover migrated 2.x pointsEmit on line ${line}`)
            }
        }
    }
    return problems
}

/**
 * Apply validated `stateSizeInputs` substitutions to a 1.x or migrated 2.x
 * program string, aligning `pointsEmit(stateSize: ...)` to `x256` on both sides
 * of check (b) so 1.5.0 runs with one consistent stateSize instead of
 * split-brain (256x256 textures + uniform stateSize = N) and framing coverage
 * measures identical scenes. Returns `program` unchanged when absent.
 */
export function applyStateSizeInputs(program, stateSizeInputs, options = {}) {
    if (typeof program !== 'string') {
        throw new TypeError('applyStateSizeInputs requires a program string')
    }
    if (options !== undefined && options !== null && !isPlainObject(options)) {
        throw new TypeError('applyStateSizeInputs options must be a plain object')
    }
    const lineOffset = ownOrDefault(options, 'lineOffset', 0)
    if (!Number.isSafeInteger(lineOffset) || lineOffset < 0) {
        throw new RangeError(`applyStateSizeInputs lineOffset must be a non-negative safe integer (got ${formatValue(lineOffset)})`)
    }
    if (stateSizeInputs === undefined || stateSizeInputs === null) return program
    if (!isDenseArray(stateSizeInputs)) {
        throw new TypeError('applyStateSizeInputs requires a dense stateSizeInputs array')
    }
    if (stateSizeInputs.length === 0) return program
    const src = new SourceSpans(program)
    const ast = parse(src.tokens)
    const overwrittenMap = legacy150OverwrittenEmitters(ast)
    const seen = new Set()
    const edits = []
    for (const item of stateSizeInputs) {
        const key = `${formatValue(ownProp(item, 'effect'))}:${formatValue(ownProp(item, 'param'))}:${formatValue(ownProp(item, 'line'))}`
        if (seen.has(key)) throw new Error(`Duplicate stateSizeInputs target ${key}`)
        seen.add(key)
        const resolved = resolveStateSizeInput(item, src, overwrittenMap, lineOffset)
        if (resolved.error) throw new Error(resolved.error)
        edits.push(resolved)
    }
    edits.sort((a, b) => b.start - a.start)
    for (let i = 1; i < edits.length; i++) {
        if (edits[i].end > edits[i - 1].start) throw new Error('Overlapping stateSizeInputs edits')
    }
    let out = program
    for (const edit of edits) {
        out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end)
    }
    return out
}

const SURFACE_INPUT_KEYS = Object.freeze([
    'effect',
    'param',
    'line',
    'surface',
    'upstreamFrom',
    'upstreamTo',
    'reason',
])
const SHA256_HEX = /^[0-9a-f]{64}$/
const _f32Buf = new Float32Array(1)
const _u32Buf = new Uint32Array(_f32Buf.buffer)

/** Convert an IEEE-754 binary16 (uint16) to binary32 (JS number), lossless. */
export function f16ToF32(h) {
    const sign = (h & 0x8000) ? -1 : 1
    const exp = (h >> 10) & 0x1f
    const mant = h & 0x3ff
    if (exp === 0) {
        if (mant === 0) return sign === -1 ? -0 : 0
        return sign * mant * (2 ** -24)
    }
    if (exp === 0x1f) {
        return mant === 0 ? sign * Infinity : NaN
    }
    return sign * (1 + mant / 1024) * (2 ** (exp - 15))
}

/** Convert a binary32 (JS number) to IEEE-754 binary16 (uint16), round-to-nearest-even. */
export function f32ToF16(v) {
    _f32Buf[0] = v
    const bits = _u32Buf[0]
    const sign = (bits >>> 16) & 0x8000
    const exp = (bits >>> 23) & 0xff
    const mant = bits & 0x7fffff
    if (exp === 0xff) {
        return mant === 0 ? (sign | 0x7c00) : (sign | 0x7e00)
    }
    const unbiased = exp - 127
    if (unbiased > 15) return sign | 0x7c00
    if (unbiased < -14) {
        if (unbiased < -25) return sign
        const sig = 0x800000 | mant
        const shift = -14 - unbiased + 13
        const rounded = (sig + ((1 << (shift - 1)) - 1) + ((sig >>> shift) & 1)) >>> shift
        return sign | rounded
    }
    const hExp = unbiased + 15
    const roundedMant = mant + 0xfff + ((mant >>> 13) & 1)
    if (roundedMant >= 0x800000) {
        return sign | ((hExp + 1) << 10)
    }
    return sign | (hExp << 10) | (roundedMant >>> 13)
}

const CATALOG_MANIFEST = JSON.parse(fs.readFileSync(path.join(repoRoot, 'shaders/effects/manifest.json'), 'utf8'))

function resolveSurfaceInput(entry, ast, migAst, migReport, check) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { error: 'surfaceInputs entry must be an object' }
    }
    const keys = Object.keys(entry)
    for (const k of SURFACE_INPUT_KEYS) {
        if (!keys.includes(k)) return { error: `surfaceInputs missing required key ${k}` }
    }
    for (const k of keys) {
        if (!SURFACE_INPUT_KEYS.includes(k)) return { error: `surfaceInputs unexpected key ${k}` }
    }
    for (const k of ['effect', 'param', 'surface', 'upstreamFrom', 'upstreamTo', 'reason']) {
        if (typeof entry[k] !== 'string' || !entry[k].trim()) {
            return { error: `surfaceInputs.${k} must be a non-empty string` }
        }
    }
    if (!Number.isInteger(entry.line) || entry.line < 1) {
        return { error: 'surfaceInputs.line must be a positive integer' }
    }
    if (!/^o[0-7]$/.test(entry.surface)) {
        return { error: `surfaceInputs.surface "${entry.surface}" must name a 2D output surface o0-o7` }
    }
    if (check?.frame !== 0 || check?.time !== 0) {
        return { error: `surfaceInputs requires single-frame frame 0 at time 0 (got frame=${check?.frame}, time=${check?.time})` }
    }
    const effectBase = entry.effect.includes('/') ? entry.effect.split('/')[1] : entry.effect
    if (CAMERA_PARAMETERS.has(entry.param) || isCameraOrRendererEffect(entry.effect) || RENDERERS.includes(effectBase)) {
        return { error: `${entry.effect}.${entry.param} is a camera or renderer-framing parameter and may not use surfaceInputs` }
    }
    if (!Object.hasOwn(CATALOG_MANIFEST, entry.effect)) {
        return { error: `surfaceInputs effect "${entry.effect}" is not in the 2.x catalog manifest` }
    }
    const defPath = path.join(repoRoot, `shaders/effects/${entry.effect}/definition.json`)
    const def = JSON.parse(fs.readFileSync(defPath, 'utf8'))
    const paramSpec = def.globals?.[entry.param]
    if (!paramSpec || paramSpec.type !== 'surface') {
        return { error: `${entry.effect}.${entry.param} is not a surface parameter` }
    }
    const funcName = def.func || effectBase
    const [ns] = entry.effect.split('/')
    const calls = walkCalls(ast.plans).filter(call =>
        call.loc?.line === entry.line &&
        (call.name === funcName || call.name === `${ns}.${funcName}`),
    )
    if (calls.length !== 1) {
        return { error: `expected 1 ${entry.effect} call on line ${entry.line}, found ${calls.length}` }
    }
    const arg = calls[0].kwargs?.[entry.param]
    if (!arg || arg.type !== 'Read' || arg.surface?.type !== 'OutputRef' || arg.surface.name !== entry.surface) {
        return { error: `${entry.effect}.${entry.param} on line ${entry.line} does not read surface ${entry.surface}` }
    }
    const upstreamFromId = entry.upstreamFrom.replace('.', '/')
    const upstreamToId = entry.upstreamTo.replace('.', '/')
    if (Object.hasOwn(CATALOG_MANIFEST, upstreamFromId)) {
        return { error: `surfaceInputs upstreamFrom "${entry.upstreamFrom}" still exists in the 2.x catalog (not retired)` }
    }
    if (!Object.hasOwn(CATALOG_MANIFEST, upstreamToId)) {
        return { error: `surfaceInputs upstreamTo "${entry.upstreamTo}" is not in the 2.x catalog` }
    }
    const hasMergeReport = (migReport || []).some(
        r => r.kind === 'mergeEffect' && r.from === entry.upstreamFrom && r.to === entry.upstreamTo,
    )
    const fromFunc = entry.upstreamFrom.split('.').pop()
    const toFunc = entry.upstreamTo.split('.').pop()
    const origWriter = (ast.plans || []).find(
        p => p.write?.type === 'OutputRef' && p.write.name === entry.surface,
    )
    const migWriter = (migAst.plans || []).find(
        p => p.write?.type === 'OutputRef' && p.write.name === entry.surface,
    )
    const origCallsFrom = origWriter ? walkPlanCalls(origWriter).some(c => (c.name.split('.').pop()) === fromFunc) : false
    const migCallsTo = migWriter ? walkPlanCalls(migWriter).some(c => (c.name.split('.').pop()) === toFunc) : false
    if (!hasMergeReport || !origCallsFrom || !migCallsTo) {
        return {
            error: `surface ${entry.surface} is not produced by an upstream mergeEffect (${entry.upstreamFrom} -> ${entry.upstreamTo})`,
        }
    }
    return { ok: true, funcName }
}

/**
 * Validate every declared `surfaceInputs` list across `cases`.
 * Only permits non-camera surface parameters reading a 2D surface whose upstream
 * generator was retired and rewritten by a `mergeEffect` migration.
 */
export function surfaceInputProblems(cases, readCase, check) {
    if (!isDenseArray(cases)) {
        throw new TypeError('surfaceInputProblems requires a dense cases array')
    }
    if (typeof readCase !== 'function') {
        throw new TypeError('surfaceInputProblems requires a readCase function')
    }
    if (!isPlainObject(check)) {
        throw new TypeError('surfaceInputProblems requires a check object')
    }
    const problems = []
    for (const entry of cases) {
        const id = firstCaseId(entry, 'surfaceInputProblems')
        const rawSurfaceInputs = ownProp(entry, 'surfaceInputs')
        if (rawSurfaceInputs === undefined) continue
        if (!isDenseArray(rawSurfaceInputs) || rawSurfaceInputs.length === 0) {
            problems.push(`${id}: surfaceInputs must be a non-empty array when present`)
            continue
        }
        const entryFile = ownProp(entry, 'file')
        const program = readCase(entryFile)
        if (typeof program !== 'string') {
            problems.push(`${id}: missing case file ${formatValue(entryFile)}`)
            continue
        }
        const ast = parse(lex(program))
        const mig = migrate(program)
        const migAst = parse(lex(mig.source))
        const seen = new Set()
        for (const item of rawSurfaceInputs) {
            const key = `${formatValue(ownProp(item, 'effect'))}:${formatValue(ownProp(item, 'param'))}:${formatValue(ownProp(item, 'line'))}`
            if (seen.has(key)) {
                problems.push(`${id}: duplicate surfaceInputs target ${key}`)
                continue
            }
            seen.add(key)
            const resolved = resolveSurfaceInput(item, ast, migAst, mig.report, check)
            if (resolved.error) problems.push(`${id}: ${resolved.error}`)
        }
    }
    return problems
}

/**
 * Validate lossless upstream surface capture metadata and a single leg's GPU
 * upload/readback binding. Fails closed on provenance, dimensions, precision
 * (`rgba16f`), non-degeneracy, or digest mismatches.
 */
export function validateSurfaceCaptureAndBinding(captured, legBinding, expected) {
    const problems = []
    if (!isPlainObject(captured)) return ['missing captured surface metadata']
    if (!isPlainObject(legBinding)) return ['missing leg surface binding metadata']
    if (!isPlainObject(expected)) return ['missing expected surface capture metadata']

    const capVersion = ownProp(captured, 'version')
    const capSource = ownProp(captured, 'source')
    const capEffect = ownProp(captured, 'effect')
    const capParam = ownProp(captured, 'param')
    const capSurface = ownProp(captured, 'surface')
    const capWidth = ownProp(captured, 'width')
    const capHeight = ownProp(captured, 'height')
    const capFormat = ownProp(captured, 'format')
    const capByteLength = ownProp(captured, 'byteLength')
    const capSha256 = ownProp(captured, 'sha256')
    const capNonZeroTexels = ownProp(captured, 'nonZeroTexels')
    const capMinValue = ownProp(captured, 'minValue')
    const capMaxValue = ownProp(captured, 'maxValue')

    const legWidth = ownProp(legBinding, 'width')
    const legHeight = ownProp(legBinding, 'height')
    const legFormat = ownProp(legBinding, 'format')
    const legUploadedSha256 = ownProp(legBinding, 'uploadedSha256')
    const legReadbackSha256 = ownProp(legBinding, 'readbackSha256')

    const expVersion = ownProp(expected, 'referenceVersion')
    const expGitHash = ownProp(expected, 'referenceGitHash')
    const expEffect = ownProp(expected, 'effect')
    const expParam = ownProp(expected, 'param')
    const expSurface = ownProp(expected, 'surface')
    const expWidth = ownProp(expected, 'width')
    const expHeight = ownProp(expected, 'height')

    const nonEmpty = value => typeof value === 'string' && value.trim().length > 0
    if (!nonEmpty(expVersion) || !nonEmpty(expGitHash) || capVersion !== expVersion || capSource !== expGitHash) {
        problems.push(`provenance mismatch: got ${formatValue(capVersion)}@${formatValue(capSource)}, expected ${formatValue(expVersion)}@${formatValue(expGitHash)}`)
    }
    if (!nonEmpty(expEffect) || !nonEmpty(expParam) || !nonEmpty(expSurface) ||
        capEffect !== expEffect || capParam !== expParam || capSurface !== expSurface) {
        problems.push(`target mismatch: got ${formatValue(capEffect)}.${formatValue(capParam)}(${formatValue(capSurface)}), expected ${formatValue(expEffect)}.${formatValue(expParam)}(${formatValue(expSurface)})`)
    }
    const texels = Number.isSafeInteger(expWidth) && expWidth > 0 && Number.isSafeInteger(expHeight) && expHeight > 0
        ? expWidth * expHeight : Number.NaN
    const expectedBytes = texels * 8
    if (!Number.isSafeInteger(expectedBytes) || capWidth !== expWidth || capHeight !== expHeight) {
        problems.push(`capture dimensions mismatch: got ${formatValue(capWidth)}x${formatValue(capHeight)}, expected ${formatValue(expWidth)}x${formatValue(expHeight)}`)
    }
    if (capFormat !== 'rgba16f') {
        problems.push(`capture format must preserve lossless rgba16f precision (got ${formatValue(capFormat)})`)
    }
    if (capByteLength !== expectedBytes) {
        problems.push(`capture byteLength mismatch: got ${formatValue(capByteLength)}, expected ${expectedBytes}`)
    }
    if (typeof capSha256 !== 'string' || !SHA256_HEX.test(capSha256)) {
        problems.push(`capture sha256 is invalid: ${formatValue(capSha256)}`)
    }
    if (
        !Number.isSafeInteger(capNonZeroTexels) || capNonZeroTexels <= 0 || capNonZeroTexels > texels ||
        typeof capMinValue !== 'number' || !Number.isFinite(capMinValue) ||
        typeof capMaxValue !== 'number' || !Number.isFinite(capMaxValue) ||
        !(capMaxValue > capMinValue)
    ) {
        problems.push(`captured surface is constant or degenerate (nonZeroTexels=${formatValue(capNonZeroTexels)}, range=[${formatValue(capMinValue)}, ${formatValue(capMaxValue)}])`)
    }
    if (legWidth !== capWidth || legHeight !== capHeight) {
        problems.push(`leg binding dimensions mismatch: got ${formatValue(legWidth)}x${formatValue(legHeight)}, expected ${formatValue(capWidth)}x${formatValue(capHeight)}`)
    }
    if (legFormat !== 'rgba16f') {
        problems.push(`leg binding format must be rgba16f (got ${formatValue(legFormat)})`)
    }
    if (legUploadedSha256 !== capSha256) {
        problems.push(`leg binding uploadedSha256 mismatch: got ${formatValue(legUploadedSha256)}, expected ${formatValue(capSha256)}`)
    }
    if (legReadbackSha256 !== capSha256) {
        problems.push(`leg binding readbackSha256 mismatch: got ${formatValue(legReadbackSha256)}, expected ${formatValue(capSha256)}`)
    }
    return problems
}

/**
 * Insert a `shaders 1` pragma immediately after the leading `search` directive
 * of a 1.x program so it executes under the 1.x legacy edition on the 2.x runtime.
 */
export function addShaders1Pragma(program) {
    if (typeof program !== 'string' || program.includes('\0') || !/^search [^\n]*\n/.test(program)) {
        throw new Error('addShaders1Pragma requires a program starting with a search directive without NUL bytes')
    }
    if (/^shaders\s+/m.test(program)) {
        throw new Error('Program already declares a shaders pragma')
    }
    return program.replace(/^(search [^\n]*\n)/, '$1shaders 1\n')
}

export const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const readJson = file => JSON.parse(fs.readFileSync(childPath(repoRoot, file), 'utf8'))
const show = (repository, commit, file) => execFileSync('git', ['-C', repository, 'show', `${commit}:${file}`], { maxBuffer: 1 << 28 })
const list = (repository, commit, dir) => execFileSync('git', ['-C', repository, 'ls-tree', '-r', '--name-only', commit, '--', dir], { encoding: 'utf8' })
    .split('\n').filter(Boolean)
const namesRenderer = text => RENDERERS.some(name => new RegExp(`(^|[^A-Za-z0-9_])${name}\\s*\\(`).test(text))

/**
 * The renderers a program calls: an identifier token that names one, followed by `(`.
 * Text that does not lex is not a program, and calls none.
 */
export function renderersOf(program) {
    let tokens
    try { tokens = lex(program) } catch {
        return []
    }
    const found = new Set()
    for (let i = 0; i + 1 < tokens.length; i++) {
        if (tokens[i].type === 'IDENT' && RENDERERS.includes(tokens[i].lexeme) && tokens[i + 1].type === 'LPAREN') found.add(tokens[i].lexeme)
    }
    return RENDERERS.filter(name => found.has(name))
}

/** The numbered cases of the migration's report, the values it cannot migrate exactly, that a program raises, in order. */
export function exemptionsOf(program) {
    return [...new Set(migrate(program).report.filter(entry => entry.kind === 'case').map(entry => entry.case))].sort((a, b) => a - b)
}

/**
 * What the projection proof must check in a program, one entry per renderer call in text order: the count of
 * fixed content points that 1.x draws on or near each output the report lets the proof use, at each sample.
 * A renderer that proves no point records why: the report's entry for its line, a view mode that is not a
 * literal, flat particles (which no camera frames), or no content point near the output.
 */
export function proofPlan(program) {
    const { report } = migrate(program)
    const { renderers, lets } = readProgram(program)
    return renderers.map(call => {
        const entry = { renderer: call.name, line: call.loc.line }
        const kind = kindOf(call.name)
        const outputs = provable(report, call.loc.line)
        if (!outputs.length) {
            const own = report.filter(item => item.line === call.loc.line)
            const kinds = [...new Set(own.filter(item => item.kind === 'unsupported' || item.kind === 'skipped').map(item => item.kind))]
            const cases = [...new Set(own.filter(item => item.kind === 'case' && [3, 4, 5, 6, 9].includes(item.case)).map(item => item.case))].sort((a, b) => a - b)
            const reason = kinds.length ? `the report: ${kinds.join(', ')}` : `the report's case ${cases.join(', ')}`
            return { ...entry, points: 0, reason }
        }
        const mode = modeOf(call, kind)
        if (mode === null) return { ...entry, points: 0, reason: 'a view mode that is not a literal' }
        if (kind !== 'landscape' && mode === 'flat') return { ...entry, points: 0, reason: 'flat particles' }
        let points = 0
        for (const s of SAMPLES) {
            const values = legacyValues(call, lets, s)
            for (const out of outputs) {
                for (const p of kind === 'landscape' ? VOLUME : [...ATTRACTOR, ...PLANE]) {
                    const at = kind === 'landscape' ? legacyLandscape(p, values, out) : legacyParticle(p, values, out, kind === 'billboard')
                    if (at && nearOutput(at.pixel, out)) points++
                }
            }
        }
        return points ? { ...entry, points } : { ...entry, points: 0, reason: 'no content point near the output' }
    })
}

/** Walk an AST and return every Call node in program order. */
function walkCalls(node, out = []) {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
        for (const item of node) walkCalls(item, out)
        return out
    }
    if (node.type === 'Call') out.push(node)
    for (const value of Object.values(node)) walkCalls(value, out)
    return out
}

/**
 * What the rendered coverage check must observe in a program, one entry per renderer call in text order:
 * its renderer name, line, view mode, and — only when the program's own inputs legitimately draw zero 3D
 * content — the structural reason (`heightmap3d has no heightTex` for empty volumes, `pointsRender density
 * is 0` for zero-density particle calls). Every other renderer call must produce non-empty coverage on both
 * 1.x and 2.x.
 */
export function coveragePlan(program) {
    const ast = parse(lex(program))
    const heightmaps = walkCalls(ast).filter(node => node.name === 'heightmap3d')
    const emptyVolume = heightmaps.length > 0 && !heightmaps.some(node => node.kwargs && 'heightTex' in node.kwargs)
    const { renderers } = readProgram(program)
    return renderers.map(call => {
        const kind = kindOf(call.name)
        const mode = modeOf(call, kind)
        const entry = { renderer: call.name, line: call.loc.line, mode }
        if (kind === 'landscape' && emptyVolume) {
            return { ...entry, allowEmpty: 'exact', reason: 'heightmap3d has no heightTex' }
        }
        if (call.name === 'pointsRender' && call.kwargs?.density?.type === 'Number' && call.kwargs.density.value === 0) {
            return { ...entry, allowEmpty: 'optional', reason: 'pointsRender density is 0' }
        }
        return entry
    })
}

/**
 * The rendered coverage results against the corpus: `results` maps each case's first ID to an object keyed by
 * `${backend}:${width}x${height}`, each holding an array of `{ renderer, lit1, lit2, inter, uni, iou }` entries
 * aligned with `entry.coverage`. Fails on any missing/stray case, missing/stray backend-resolution pair, step
 * count or renderer mismatch, empty coverage where non-empty is required, asymmetric empty coverage, or IoU
 * below threshold outside named Section 8.4 exemptions (case 1: orthographic particles on non-square outputs).
 */
export function renderProblems(cases, results, check, expectedFailures = []) {
    if (!isDenseArray(cases)) {
        throw new TypeError('renderProblems requires a dense cases array')
    }
    if (!(results instanceof Map)) {
        throw new TypeError('renderProblems requires a results Map')
    }
    if (!isPlainObject(check)) {
        throw new TypeError('renderProblems requires a check object')
    }
    const backends = ownProp(check, 'backends')
    if (!isDenseArray(backends) || backends.length === 0 || backends.some(b => typeof b !== 'string' || !b.trim())) {
        throw new TypeError('renderProblems requires check.backends to be a dense array of non-empty strings')
    }
    const resolutions = ownProp(check, 'resolutions')
    if (!isDenseArray(resolutions) || resolutions.length === 0) {
        throw new TypeError('renderProblems requires check.resolutions to be a dense array of [width, height] pairs')
    }
    const expectedKeys = []
    for (const pair of resolutions) {
        if (!isDenseArray(pair) || pair.length !== 2 || !Number.isInteger(pair[0]) || pair[0] <= 0 || !Number.isInteger(pair[1]) || pair[1] <= 0) {
            throw new TypeError('renderProblems requires each resolution to be a positive integer [width, height] pair')
        }
    }
    for (const backend of backends) {
        for (const [width, height] of resolutions) expectedKeys.push({ key: `${backend}:${width}x${height}`, backend, width, height })
    }
    const minIou = ownProp(check, 'coverageIntersectionOverUnion')
    if (typeof minIou !== 'number' || !Number.isFinite(minIou) || minIou < 0 || minIou > 1) {
        throw new TypeError('renderProblems requires finite check.coverageIntersectionOverUnion in [0, 1]')
    }
    const expectedFailureSet = new Set()
    if (expectedFailures !== undefined && expectedFailures !== null) {
        if (expectedFailures instanceof Set) {
            for (const id of expectedFailures) {
                if (typeof id !== 'string' || !id.trim()) {
                    throw new TypeError('renderProblems expectedFailures must contain non-empty strings')
                }
                expectedFailureSet.add(id)
            }
        } else if (isDenseArray(expectedFailures)) {
            for (let i = 0; i < expectedFailures.length; i++) {
                const id = expectedFailures[i]
                if (typeof id !== 'string' || !id.trim()) {
                    throw new TypeError('renderProblems expectedFailures must contain non-empty strings')
                }
                expectedFailureSet.add(id)
            }
        } else {
            throw new TypeError('renderProblems expectedFailures must be a Set or dense array of case IDs')
        }
    }
    const problems = []
    const listed = new Set()
    const expectedKeySet = new Set(expectedKeys.map(item => item.key))
    for (let ci = 0; ci < cases.length; ci++) {
        const entry = cases[ci]
        const id = firstCaseId(entry, 'renderProblems')
        listed.add(id)
        const rawPlan = ownProp(entry, 'coverage')
        if (rawPlan === undefined || rawPlan === null) {
            problems.push(`${id} records no coverage plan`)
            continue
        }
        if (!isDenseArray(rawPlan)) {
            problems.push(`${id} has invalid coverage plan`)
            continue
        }
        if (!rawPlan.length) {
            problems.push(`${id} records no coverage plan`)
            continue
        }
        const rawExempt = ownProp(entry, 'exempt')
        const hasOwnExempt = Object.hasOwn(entry, 'exempt') && rawExempt !== undefined
        const exemptValid = !hasOwnExempt || (isDenseArray(rawExempt) && rawExempt.every(code => Number.isInteger(code)))
        const caseResult = results.get(id)
        if (!results.has(id) || caseResult === undefined || caseResult === null) {
            problems.push(`${id} has no rendered result`)
            continue
        }
        if (!isPlainObject(caseResult)) {
            problems.push(`${id} has invalid rendered result`)
            continue
        }
        const structuralProblems = []
        const iouProblems = []
        if (!exemptValid) {
            structuralProblems.push(`${id} has invalid exempt list`)
        }
        for (const key of Object.keys(caseResult)) {
            if (!expectedKeySet.has(key)) structuralProblems.push(`${id}: unexpected render key ${key}`)
        }
        for (const { key, width, height } of expectedKeys) {
            const steps = ownProp(caseResult, key)
            if (!Array.isArray(steps)) { structuralProblems.push(`${id} (${key}) has no step results`); continue }
            if (steps.length !== rawPlan.length) {
                structuralProblems.push(`${id} (${key}): observed ${steps.length} renderer steps, expected ${rawPlan.length}`)
                continue
            }
            for (let i = 0; i < rawPlan.length; i++) {
                const expected = rawPlan[i]
                if (!isPlainObject(expected)) {
                    structuralProblems.push(`${id} (${key}) step ${i}: invalid coverage plan entry`)
                    continue
                }
                const expectedRenderer = ownProp(expected, 'renderer')
                const expectedLine = ownProp(expected, 'line')
                const expectedAllowEmpty = ownProp(expected, 'allowEmpty')
                const expectedReason = ownProp(expected, 'reason')
                const expectedMode = ownProp(expected, 'mode')
                const label = `${id} (${key}) step ${i} (${formatValue(expectedRenderer)} line ${formatValue(expectedLine)})`
                if (typeof expectedRenderer !== 'string' || !expectedRenderer.trim()) {
                    structuralProblems.push(`${label}: invalid expected renderer`)
                    continue
                }
                if (!Object.hasOwn(steps, i) || !isPlainObject(steps[i])) {
                    structuralProblems.push(`${label}: missing or invalid step result`)
                    continue
                }
                const got = steps[i]
                const gotRenderer = ownProp(got, 'renderer')
                if (gotRenderer !== expectedRenderer) {
                    structuralProblems.push(`${label}: observed renderer ${formatValue(gotRenderer)}`)
                    continue
                }
                const gotLit1 = ownProp(got, 'lit1')
                const gotLit2 = ownProp(got, 'lit2')
                if (expectedAllowEmpty === 'exact') {
                    if (gotLit1 !== 0 || gotLit2 !== 0) {
                        structuralProblems.push(`${label}: expected empty volume (${formatValue(expectedReason)}), observed lit1=${formatValue(gotLit1)}, lit2=${formatValue(gotLit2)}`)
                    }
                    continue
                }
                if (expectedAllowEmpty === 'optional' && gotLit1 === 0 && gotLit2 === 0) continue
                if (typeof gotLit1 !== 'number' || !Number.isFinite(gotLit1) || !(gotLit1 > 0) ||
                    typeof gotLit2 !== 'number' || !Number.isFinite(gotLit2) || !(gotLit2 > 0)) {
                    structuralProblems.push(`${label}: empty coverage (lit1=${formatValue(gotLit1)}, lit2=${formatValue(gotLit2)})`)
                    continue
                }
                const gotIou = ownProp(got, 'iou')
                const gotInter = ownProp(got, 'inter')
                const gotUni = ownProp(got, 'uni')
                if (typeof gotIou !== 'number' || !Number.isFinite(gotIou) || gotIou < 0 || gotIou > 1) {
                    structuralProblems.push(`${label}: invalid IoU ${formatValue(gotIou)} (lit1=${formatValue(gotLit1)}, lit2=${formatValue(gotLit2)}, inter=${formatValue(gotInter)}, uni=${formatValue(gotUni)})`)
                    continue
                }
                const exemptCase1 = width !== height && expectedMode === 'ortho' &&
                    expectedRenderer !== 'renderLandscape3d' && exemptValid && hasOwnExempt && rawExempt.includes(1)
                if (!exemptCase1 && !(gotIou >= minIou)) {
                    iouProblems.push(`${label}: IoU ${gotIou.toFixed(6)} is below ${minIou} (lit1=${formatValue(gotLit1)}, lit2=${formatValue(gotLit2)}, inter=${formatValue(gotInter)}, uni=${formatValue(gotUni)})`)
                }
            }
        }
        problems.push(...structuralProblems)
        if (expectedFailureSet.has(id)) {
            if (structuralProblems.length === 0 && iouProblems.length === 0) {
                problems.push(`${id}: listed in expectedFailures.framing but passed (remove stale entry)`)
            }
        } else {
            problems.push(...iouProblems)
        }
    }
    for (const id of expectedFailureSet) {
        if (!listed.has(id)) problems.push(`${id}: listed in expectedFailures.framing but is not a listed case`)
    }
    for (const id of results.keys()) if (!listed.has(id)) problems.push(`${formatValue(id)} has a rendered result but is not a listed case`)
    return problems
}

/**
 * The proof results against the recorded plans: `results` maps each case's first ID to the count of points
 * its proof checked. Each case's count must be its plan's, so a program whose proof is skipped or cut short
 * fails even when the other programs' points are many; a renderer that proves no point must record why.
 */
export function proofProblems(cases, results) {
    if (!isDenseArray(cases)) {
        throw new TypeError('proofProblems requires a dense cases array')
    }
    if (!(results instanceof Map)) {
        throw new TypeError('proofProblems requires a results Map')
    }
    const problems = []
    const listed = new Set()
    for (let ci = 0; ci < cases.length; ci++) {
        const entry = cases[ci]
        const id = firstCaseId(entry, 'proofProblems')
        listed.add(id)
        const rawProof = ownProp(entry, 'proof')
        let expected = 0
        let planValid = true
        if (!Array.isArray(rawProof) || !rawProof.length) {
            problems.push(`${id} records no proof plan`)
        } else {
            for (let i = 0; i < rawProof.length; i++) {
                if (!Object.hasOwn(rawProof, i) || !isPlainObject(rawProof[i])) {
                    problems.push(`${id}: proof plan entry ${i} is invalid`)
                    planValid = false
                    continue
                }
                const item = rawProof[i]
                const points = ownProp(item, 'points')
                const reason = ownProp(item, 'reason')
                const renderer = ownProp(item, 'renderer')
                const line = ownProp(item, 'line')
                if (typeof points !== 'number' || !Number.isInteger(points) || points < 0) {
                    problems.push(`${id}: ${formatValue(renderer)} on line ${formatValue(line)} has invalid proof point count ${formatValue(points)}`)
                    planValid = false
                    continue
                }
                if (points === 0 && (typeof reason !== 'string' || !reason.trim())) {
                    problems.push(`${id}: ${formatValue(renderer)} on line ${formatValue(line)} proves no point and records no reason`)
                }
                expected += points
            }
        }
        if (!results.has(id)) {
            problems.push(`${id} has no proof result`)
        } else {
            const actual = results.get(id)
            if (typeof actual !== 'number' || !Number.isInteger(actual) || actual < 0 || (planValid && actual !== expected)) {
                problems.push(`${id}: its proof checked ${formatValue(actual)} points, and its plan records ${expected}`)
            }
        }
    }
    for (const id of results.keys()) if (!listed.has(id)) problems.push(`${formatValue(id)} has a proof result but is not a listed case`)
    return problems
}

/** The `.. code-block::` bodies of a reStructuredText file, each with the line its first body line is on. */
function rstBlocks(text) {
    const lines = text.split('\n'), blocks = []
    for (let i = 0; i < lines.length; i++) {
        if (!/^\s*\.\. code-block::/.test(lines[i])) continue
        const indent = /^(\s*)/.exec(lines[i])[1].length
        let j = i + 1
        while (j < lines.length && lines[j].trim() === '') j++
        const body = []
        const start = j + 1
        for (; j < lines.length; j++) {
            if (lines[j].trim() !== '' && /^(\s*)/.exec(lines[j])[1].length <= indent) break
            body.push(lines[j])
        }
        const strip = Math.min(...body.filter(line => line.trim()).map(line => /^(\s*)/.exec(line)[1].length))
        blocks.push({ line: start, text: body.map(line => line.slice(strip)).join('\n').replace(/\s+$/, '') + '\n' })
    }
    return blocks
}

/** The fenced code blocks of a Markdown file. */
function markdownBlocks(text) {
    const blocks = [], re = /^```[^\n]*\n([\s\S]*?)^```/gm
    for (let m; (m = re.exec(text));) blocks.push({ line: text.slice(0, m.index).split('\n').length + 1, text: m[1] })
    return blocks
}

/** The programs of a program list: `{ programs: { key: { dsl } } }`, or the same map at the top level. */
function programsOfList(json, label) {
    const map = json && typeof json.programs === 'object' && !Array.isArray(json.programs) ? json.programs : json
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error(`${label}: not a map of programs`)
    const entries = Object.entries(map)
    if (!entries.length || !entries.every(([, value]) => typeof value?.dsl === 'string')) throw new Error(`${label}: an entry has no dsl string`)
    return entries
}

/**
 * The legacy camera tests' cases at the pinned commit: the test's own table, expanded through its program
 * template, and bound to the hash fixture that the test records them in. Returns the programs, or throws.
 */
export function legacyPrograms(legacy, read) {
    const bounds = ownProp(legacy, 'tableLines')
    const hashesFile = ownProp(legacy, 'hashFixture')
    const nonempty = value => typeof value === 'string' && value.trim() && !value.includes('\0')
    const backends = ownProp(hashesFile, 'backends')
    if (typeof read !== 'function' || !nonempty(ownProp(legacy, 'test')) || !nonempty(ownProp(legacy, 'testSha256')) ||
        !nonempty(ownProp(hashesFile, 'path')) || !nonempty(ownProp(hashesFile, 'sha256')) ||
        (backends !== undefined && (!isDenseArray(backends) || !backends.every(nonempty))) ||
        !isPlainObject(ownProp(legacy, 'cases')) || !['entries', 'array'].includes(ownProp(legacy, 'tableForm')) ||
        !Number.isSafeInteger(ownProp(legacy, 'templateLine')) || legacy.templateLine < 1 ||
        !isDenseArray(bounds) || bounds.length !== 2 || !bounds.every(Number.isSafeInteger) || bounds[0] < 1 || bounds[1] < bounds[0]) {
        throw new TypeError('legacyPrograms requires a recorded case table, template, hash fixture and reader')
    }
    const test = read(legacy.test)
    if (sha256(test) !== legacy.testSha256) throw new Error(`${legacy.test} is not the pinned test`)
    const hashes = read(legacy.hashFixture.path)
    if (sha256(hashes) !== legacy.hashFixture.sha256) throw new Error(`${legacy.hashFixture.path} is not the pinned hash fixture`)
    const lines = test.toString('utf8').split('\n')
    const template = /^const dsl = `(.*)`$/.exec(lines[legacy.templateLine - 1]?.trim() ?? '')?.[1]
    if (!template) throw new Error(`${legacy.test}:${legacy.templateLine} is not the program template`)
    // The case table, as the test writes it, between its recorded lines.
    const table = lines.slice(bounds[0] - 1, bounds[1]).join('\n')
    const literal = legacy.tableForm === 'entries'
        ? /Object\.entries\((\{[\s\S]*\})\)\)/.exec(table)?.[1]
        : /of (\[[\s\S]*\])\)\s*\{/.exec(table)?.[1]
    if (!literal) throw new Error(`${legacy.test}:${legacy.tableLines.join('-')} is not the case table`)
    // A pinned test's literal table, evaluated to bind the recorded cases to it.
    const value = new Function(`return ${literal}`)()
    const table2 = legacy.tableForm === 'entries'
        ? Object.fromEntries(Object.entries(value).map(([name, args]) => [name, { args }]))
        : Object.fromEntries(value.map(([name, chain, args]) => [name, { chain, args }]))
    const problems = []
    if (JSON.stringify(table2) !== JSON.stringify(legacy.cases)) problems.push(`${legacy.name}: the recorded cases are not the table of ${legacy.test}`)
    const parsed = JSON.parse(hashes.toString('utf8'))
    const keySets = legacy.hashFixture.backends ? legacy.hashFixture.backends.map(backend => Object.keys(parsed[backend] ?? {})) : [Object.keys(parsed)]
    if (legacy.hashFixture.backends && JSON.stringify(Object.keys(parsed).sort()) !== JSON.stringify([...legacy.hashFixture.backends].sort())) {
        problems.push(`${legacy.hashFixture.path}: its backends are not ${legacy.hashFixture.backends.join(', ')}`)
    }
    for (const keys of keySets) {
        if (JSON.stringify([...keys].sort()) !== JSON.stringify(Object.keys(legacy.cases).sort())) {
            problems.push(`${legacy.hashFixture.path}: its case keys ${keys.join(', ')} are not the recorded cases ${Object.keys(legacy.cases).join(', ')}`)
        }
    }
    if (problems.length) throw new Error(problems.join('; '))
    return Object.entries(legacy.cases).map(([name, values]) => ({
        name, program: new Function(...Object.keys(values), `return \`${template}\``)(...Object.values(values)),
    }))
}

/** Collect every source program with its ID, and how many programs each source holds. */
export function collectPrograms({ fixture, ports, noisedeck }) {
    const out = [], excluded = [], scanned = {}
    for (const port of fixture.sources.ports) {
        const repository = path.join(ports, port.repository)
        const files = list(repository, port.commit, 'parity').filter(name => name.endsWith('.dsl'))
        scanned[`port/${port.repository}`] = files.length
        for (const file of files) {
            out.push({ id: `port/${port.repository}/${file}`, source: { kind: 'port', repository: port.repository, commit: port.commit, path: file },
                program: show(repository, port.commit, file).toString('utf8') })
        }
    }
    const nd = fixture.sources.noisedeck
    for (const [name, entry] of Object.entries(nd.lists)) {
        const bytes = show(noisedeck, nd.commit, entry.path)
        if (sha256(bytes) !== entry.sha256) throw new Error(`noisedeck ${entry.path} at ${nd.commit} is not the pinned list (${sha256(bytes)})`)
        const programs = programsOfList(JSON.parse(bytes.toString('utf8')), entry.path)
        scanned[`noisedeck/${name}`] = programs.length
        for (const [key, value] of programs) {
            out.push({ id: `noisedeck/${name}/${key}`, source: { kind: 'noisedeck', commit: nd.commit, path: entry.path, key }, program: value.dsl })
        }
    }
    const nm = fixture.sources.noisemaker
    const definitions = list(repoRoot, nm.commit, 'shaders/effects').filter(name => name.endsWith('/definition.json'))
    scanned['definition'] = definitions.length
    for (const file of definitions) {
        const definition = JSON.parse(show(repoRoot, nm.commit, file).toString('utf8'))
        if (typeof definition.defaultProgram === 'string') {
            out.push({ id: `definition/${path.dirname(file).slice('shaders/effects/'.length)}`,
                source: { kind: 'definition', commit: nm.commit, path: file, field: 'defaultProgram' }, program: definition.defaultProgram })
        }
    }
    const documents = [...list(repoRoot, nm.commit, 'docs').filter(name => name.endsWith('.rst')),
        ...list(repoRoot, nm.commit, 'shaders/effects').filter(name => name.endsWith('/help.md'))]
    scanned['documentation'] = documents.length
    for (const file of documents) {
        const text = show(repoRoot, nm.commit, file).toString('utf8')
        const blocks = file.endsWith('.md') ? markdownBlocks(text) : rstBlocks(text)
        for (const block of blocks) {
            if (!renderersOf(block.text).length) {
                if (namesRenderer(block.text)) excluded.push({ id: `documentation/${file}:${block.line}`, reason: 'a code block that names a renderer but is not a program: it does not lex' })
                continue
            }
            const wrap = nm.documentationWraps?.[`${file}:${block.line}`]
            if (wrap?.excluded) { excluded.push({ id: `documentation/${file}:${block.line}`, reason: wrap.excluded }); continue }
            // A block of one-line examples is one program per line: each line, wrapped as the fixture records.
            const parts = wrap?.split === 'lines'
                ? block.text.split('\n').map((text, i) => ({ text, line: block.line + i })).filter(part => part.text.trim() && !/^\s*\/\//.test(part.text))
                : [{ text: block.text, line: block.line }]
            for (const part of parts) {
                const body = part.text.endsWith('\n') ? part.text : part.text + '\n'
                const program = wrap ? `${wrap.before ?? ''}${body}${wrap.after ?? ''}` : part.text
                out.push({ id: `documentation/${file}:${part.line}`, source: { kind: 'documentation', commit: nm.commit, path: file, line: part.line, ...(wrap ? { wrapped: wrap } : {}) }, program })
            }
        }
        // A renderer named outside a code block is prose, not a program.
        const inline = text.split('\n').map((line, i) => [i + 1, line]).filter(([, line]) => namesRenderer(line))
            .filter(([n]) => !blocks.some(block => n >= block.line && n < block.line + block.text.split('\n').length))
        for (const [n] of inline) excluded.push({ id: `documentation/${file}:${n}`, reason: 'a renderer named in prose, not a program' })
    }
    for (const legacy of nm.legacy) {
        const programs = legacyPrograms(legacy, file => show(repoRoot, nm.commit, file))
        scanned[`legacy/${legacy.name}`] = programs.length
        for (const { name, program } of programs) {
            out.push({ id: `legacy/${legacy.name}/${name}`, source: { kind: 'legacy', commit: nm.commit, path: legacy.test, line: legacy.templateLine, values: legacy.cases[name] }, program })
        }
    }
    return { programs: out, excluded, scanned }
}

/** The corpus that the sources give: its cases, its inventory and its exclusions. */
export function corpusFromSources({ fixture, ports, noisedeck }) {
    const { programs, excluded, scanned } = collectPrograms({ fixture, ports, noisedeck })
    const byHash = new Map(), ids = {}
    for (const item of programs) {
        const renderers = renderersOf(item.program)
        if (!renderers.length) {
            // A saved program that does not lex but names a renderer is a corpus gap, not a non-program: refuse it.
            let lexes = true
            try { lex(item.program) } catch { lexes = false }
            if (namesRenderer(item.program) && !lexes) {
                if (item.source.kind !== 'documentation') throw new Error(`${item.id} names a renderer but does not lex`)
                excluded.push({ id: item.id, reason: 'a documentation block that is not a program: it does not lex' })
            }
            continue
        }
        const hash = sha256(item.program)
        ids[item.id] = hash
        if (!byHash.has(hash)) byHash.set(hash, { file: `${CASE_DIR}/${hash.slice(0, 16)}.dsl`, sha256: hash, renderers, ids: [], program: item.program })
        byHash.get(hash).ids.push({ id: item.id, source: item.source })
    }
    const cases = [...byHash.values()].map(entry => ({ ...entry, ids: entry.ids.sort((a, b) => a.id.localeCompare(b.id)) }))
        .sort((a, b) => a.ids[0].id.localeCompare(b.ids[0].id))
    const inventory = { scanned: Object.fromEntries(Object.entries(scanned).sort(([a], [b]) => a.localeCompare(b))),
        ids: Object.fromEntries(Object.entries(ids).sort(([a], [b]) => a.localeCompare(b))) }
    return { cases, inventory, excluded: excluded.sort((a, b) => a.id.localeCompare(b.id)) }
}

/** The SHA-256 of an inventory, which the fixture test pins apart from the fixture. */
export const inventoryDigest = inventory => sha256(JSON.stringify(inventory))

/** Write the case files and the fixture's case list, inventory and exclusions. */
export function writeCases({ ports, noisedeck }) {
    const fixture = readJson(FIXTURE)
    const { cases, inventory, excluded } = corpusFromSources({ fixture, ports, noisedeck })
    fs.mkdirSync(path.join(repoRoot, CASE_DIR), { recursive: true })
    const keep = new Set(cases.map(entry => path.basename(entry.file)))
    for (const name of fs.readdirSync(path.join(repoRoot, CASE_DIR))) {
        if (!keep.has(name)) fs.unlinkSync(path.join(repoRoot, CASE_DIR, name))
    }
    for (const entry of cases) fs.writeFileSync(path.join(repoRoot, entry.file), entry.program)
    fs.mkdirSync(path.join(repoRoot, LEGACY_DIR), { recursive: true })
    for (const legacy of fixture.sources.noisemaker.legacy) {
        for (const file of [legacy.test, legacy.hashFixture.path]) {
            fs.writeFileSync(path.join(repoRoot, legacyCopy(file)), show(repoRoot, fixture.sources.noisemaker.commit, file))
        }
    }
    const existingRefInputs = new Map(
        (fixture.cases ?? [])
            .filter(entry => Array.isArray(entry.referenceInputs) && entry.referenceInputs.length > 0)
            .map(entry => [entry.sha256, entry.referenceInputs]),
    )
    const existingStateSizeInputs = new Map(
        (fixture.cases ?? [])
            .filter(entry => Array.isArray(entry.stateSizeInputs) && entry.stateSizeInputs.length > 0)
            .map(entry => [entry.sha256, entry.stateSizeInputs]),
    )
    const existingSurfaceInputs = new Map(
        (fixture.cases ?? [])
            .filter(entry => Array.isArray(entry.surfaceInputs) && entry.surfaceInputs.length > 0)
            .map(entry => [entry.sha256, entry.surfaceInputs]),
    )
    fixture.cases = cases.map(({ file, sha256: hash, renderers, ids, program }) => ({
        file, sha256: hash, renderers, ids, exempt: exemptionsOf(program), proof: proofPlan(program), coverage: coveragePlan(program),
        ...(existingRefInputs.has(hash) ? { referenceInputs: existingRefInputs.get(hash) } : {}),
        ...(existingStateSizeInputs.has(hash) ? { stateSizeInputs: existingStateSizeInputs.get(hash) } : {}),
        ...(existingSurfaceInputs.has(hash) ? { surfaceInputs: existingSurfaceInputs.get(hash) } : {}),
    }))
    fixture.inventory = inventory
    fixture.excluded = excluded
    fs.writeFileSync(path.join(repoRoot, FIXTURE), JSON.stringify(fixture, null, 2) + '\n')
    return { cases: cases.length, ids: Object.keys(inventory.ids).length, excluded: excluded.length, inventorySha256: inventoryDigest(inventory) }
}

/** Strip derived/declared fields not produced directly by corpus source scanning. */
export function stripDerivedCaseFields(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new TypeError('stripDerivedCaseFields requires a plain entry object')
    }
    const { exempt, proof, coverage, referenceInputs, stateSizeInputs, surfaceInputs, ...base } = entry
    void exempt
    void proof
    void coverage
    void referenceInputs
    void stateSizeInputs
    void surfaceInputs
    return base
}

/** Fail unless the sources give exactly the recorded inventory, cases and case files. */
export function verifySources({ ports, noisedeck }) {
    const fixture = readJson(FIXTURE)
    const { cases, inventory, excluded } = corpusFromSources({ fixture, ports, noisedeck })
    const problems = []
    if (JSON.stringify(inventory) !== JSON.stringify(fixture.inventory)) problems.push('the sources do not give the recorded inventory')
    if (JSON.stringify(excluded) !== JSON.stringify(fixture.excluded)) problems.push('the sources do not give the recorded exclusions')
    // The exemptions, proof plans, coverage plans and reference-input alignments come from the migration and AST, not the sources; the fixture test recomputes them.
    const recorded = JSON.stringify(fixture.cases.map(stripDerivedCaseFields))
    if (JSON.stringify(cases.map(({ program, ...entry }) => entry)) !== recorded) problems.push('the sources do not give the recorded cases')
    for (const entry of cases) {
        const file = path.join(repoRoot, entry.file)
        if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== entry.program) problems.push(`${entry.file} is not the program its sources hold`)
    }
    for (const legacy of fixture.sources.noisemaker.legacy) {
        for (const file of [legacy.test, legacy.hashFixture.path]) {
            const copy = path.join(repoRoot, legacyCopy(file))
            if (!fs.existsSync(copy) || !fs.readFileSync(copy).equals(show(repoRoot, fixture.sources.noisemaker.commit, file))) {
                problems.push(`${legacyCopy(file)} is not ${file} at ${fixture.sources.noisemaker.commit}`)
            }
        }
    }
    return problems
}

/**
 * The offline check: the case list holds exactly the inventory, every ID in the one case whose program its
 * source holds; every listed case file holds its hash and calls its renderers; no other file is in the case
 * directory. `readCase(file)` returns a case file's text, or null when it is missing.
 */
export function checkFixture(fixture, readCase, listCaseDir) {
    if (!fixture || typeof fixture !== 'object' || Array.isArray(fixture)) {
        throw new TypeError('checkFixture requires a fixture object')
    }
    if (typeof readCase !== 'function' || typeof listCaseDir !== 'function') {
        throw new TypeError('checkFixture requires readCase and listCaseDir functions')
    }
    const problems = []
    const rawInventory = ownProp(fixture, 'inventory')
    const rawInventoryIds = ownProp(rawInventory, 'ids')
    const inventory = isPlainObject(rawInventoryIds)
        ? rawInventoryIds
        : {}
    const placed = new Map()
    const listed = new Set()
    const rawCases = ownProp(fixture, 'cases')
    const cases = Array.isArray(rawCases) ? rawCases : []
    for (let ci = 0; ci < cases.length; ci++) {
        if (!Object.hasOwn(cases, ci)) {
            problems.push(`cases[${ci}] is missing`)
            continue
        }
        const entry = cases[ci]
        const entryFile = ownProp(entry, 'file')
        if (!isPlainObject(entry) || typeof entryFile !== 'string' || !entryFile.trim()) {
            problems.push(`${formatValue(entryFile)} is missing`)
            continue
        }
        listed.add(path.basename(entryFile))
        const text = readCase(entryFile)
        if (typeof text !== 'string') { problems.push(`${entryFile} is missing`); continue }
        const entrySha = ownProp(entry, 'sha256')
        if (sha256(text) !== entrySha) problems.push(`${entryFile} does not hash to ${formatValue(entrySha)}`)
        const entryRenderers = ownProp(entry, 'renderers')
        if (!isDenseArray(entryRenderers) || entryRenderers.some(r => typeof r !== 'string')) {
            problems.push(`${entryFile} has invalid renderers list`)
        } else if (JSON.stringify(renderersOf(text)) !== JSON.stringify(entryRenderers)) {
            problems.push(`${entryFile} calls ${renderersOf(text).join(', ')}, not ${entryRenderers.join(', ')}`)
        }
        const entryIds = ownProp(entry, 'ids')
        if (!Array.isArray(entryIds) || !entryIds.length) {
            problems.push(`${entryFile} has no ID`)
            continue
        }
        for (let ji = 0; ji < entryIds.length; ji++) {
            if (!Object.hasOwn(entryIds, ji)) {
                problems.push(`${entryFile} has an invalid ID entry`)
                continue
            }
            const item = entryIds[ji]
            const id = ownProp(item, 'id')
            if (!isPlainObject(item) || typeof id !== 'string' || !id.trim()) {
                problems.push(`${entryFile} has an invalid ID entry`)
                continue
            }
            if (placed.has(id)) problems.push(`${id} is listed twice`)
            placed.set(id, entrySha)
            if (!Object.hasOwn(inventory, id)) problems.push(`${id} is not in the inventory`)
            else if (inventory[id] !== entrySha) problems.push(`${id} is listed under ${entryFile}, but its source holds the program ${formatValue(inventory[id])}`)
        }
    }
    for (const id of Object.keys(inventory)) if (!placed.has(id)) problems.push(`${id} is in the inventory but no case lists it`)
    const dirEntries = listCaseDir()
    if (!dirEntries || typeof dirEntries === 'string' || typeof dirEntries[Symbol.iterator] !== 'function') {
        throw new TypeError('listCaseDir must return an iterable of filenames')
    }
    if (Array.isArray(dirEntries)) {
        for (let i = 0; i < dirEntries.length; i++) {
            if (!Object.hasOwn(dirEntries, i) || typeof dirEntries[i] !== 'string') {
                throw new TypeError('listCaseDir must return an iterable of filenames')
            }
            const name = dirEntries[i]
            if (!listed.has(name)) problems.push(`${CASE_DIR}/${name} is not listed`)
        }
    } else {
        for (const name of dirEntries) {
            if (typeof name !== 'string') {
                throw new TypeError('listCaseDir must return an iterable of filenames')
            }
            if (!listed.has(name)) problems.push(`${CASE_DIR}/${name} is not listed`)
        }
    }
    return problems
}

/** The offline check against the fixture and case files on disk. */
export function checkCases() {
    const fixture = readJson(FIXTURE)
    return checkFixture(fixture, file => {
        const full = childPath(repoRoot, file)
        return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null
    }, () => fs.readdirSync(childPath(repoRoot, CASE_DIR)))
}

const CLI_USAGE = 'Usage: framing-corpus.mjs cases|verify --ports <dir> --noisedeck <repository> | check [--help]'

export function parseCliArgs(argv = process.argv.slice(2)) {
    if (!Array.isArray(argv)) {
        throw new TypeError('argv must be an array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    if (argv.length === 0) {
        throw new Error(CLI_USAGE)
    }
    if (argv.includes('--help') || argv.includes('-h')) {
        return { help: true }
    }
    const [command, ...rest] = argv
    if (command === 'check') {
        if (rest.length > 0) {
            throw new Error(`Unknown argument for check: ${rest[0]}`)
        }
        return { help: false, command, flags: {} }
    }
    if (command !== 'cases' && command !== 'verify') {
        throw new Error(`Unknown command: ${command}`)
    }
    const allowed = new Set(['--ports', '--noisedeck'])
    const flags = {}
    for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]
        if (!allowed.has(arg)) {
            throw new Error(`Unknown argument for ${command}: ${arg}`)
        }
        if (Object.hasOwn(flags, arg)) {
            throw new Error(`Duplicate flag for ${command}: ${arg}`)
        }
        const next = rest[i + 1]
        if (next === undefined || !next.trim() || next.startsWith('-')) {
            throw new Error(`${arg} requires a value`)
        }
        if (next.includes('\0')) {
            throw new Error(`${arg} must be a path without NUL bytes`)
        }
        flags[arg] = next
        i++
    }
    if (!Object.hasOwn(flags, '--ports') || !Object.hasOwn(flags, '--noisedeck')) {
        throw new Error(`${command} needs --ports <dir> and --noisedeck <repository>`)
    }
    return { help: false, command, flags }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false
    const selfPath = fileURLToPath(import.meta.url)
    const entryPath = path.resolve(argv1)
    if (entryPath === selfPath) return true
    try {
        return fs.realpathSync(entryPath) === fs.realpathSync(selfPath)
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    let parsed
    try {
        parsed = parseCliArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error.message)
        if (!error.message.includes('Usage:')) console.error(CLI_USAGE)
        process.exit(2)
    }
    if (parsed.help) {
        console.log(CLI_USAGE)
        process.exit(0)
    }
    const { command, flags } = parsed
    if (command === 'cases' || command === 'verify') {
        const ports = flags['--ports'], noisedeck = flags['--noisedeck']
        if (command === 'cases') console.log(JSON.stringify(writeCases({ ports: path.resolve(ports), noisedeck: path.resolve(noisedeck) })))
        else {
            const problems = verifySources({ ports: path.resolve(ports), noisedeck: path.resolve(noisedeck) })
            for (const problem of problems) console.error(problem)
            if (problems.length) process.exit(1)
            console.log('the sources give the recorded inventory, cases and case files')
        }
    } else if (command === 'check') {
        const problems = checkCases()
        for (const problem of problems) console.error(problem)
        if (problems.length) process.exit(1)
        console.log(`${readJson(FIXTURE).cases.length} cases hold the inventory's ${Object.keys(readJson(FIXTURE).inventory.ids).length} IDs`)
    }
}
