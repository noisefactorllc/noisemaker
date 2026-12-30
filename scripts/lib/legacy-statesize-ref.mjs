/**
 * Shared helpers for verifying unconditional downstream particle `stateSize`
 * inheritance across P3 (`test_shaders_pragma_p3_render.mjs`) and framing
 * (`test_framing_corpus.mjs`):
 *
 *   1. `applyLegacy1xReferenceStateSize`: on an isolated 1.x reference program
 *      ONLY, injects matching explicit downstream `stateSize: <N>` kwargs into
 *      legacy 1.x behaviors whose hidden default would otherwise overwrite an
 *      upstream `pointsEmit(stateSize: ...)` value. Leaves `pointsEmit`, non-
 *      clobbered emitters, and the unmodified 2.x / `shaders 1` program intact.
 *   2. `validateLegacy1xReferenceStateSize`: fail-closed AST validator proving
 *      a rewritten 1.x reference changed ONLY matching downstream `stateSize`
 *      arguments (rejecting wrong sizes, `pointsEmit` edits, `x256`
 *      normalization, or any other argument edit).
 *   3. `auditInheritedParticleStateSize`: independent expected-membership audit
 *      that enumerates expected downstream passes from chain topology (never
 *      filtering by `pass.inheritsStateSize`) and expected `stateSize` textures
 *      from the active edition's loaded effect definitions (never filtering by
 *      `spec.width.param.startsWith('stateSize_')`), then asserts complete
 *      membership, flags, uniforms, scoped params, and actual GPU dimensions.
 */
import { lex } from '../../shaders/src/lang/lexer.js'
import { parse } from '../../shaders/src/lang/parser.js'

export const STATE_SIZE_VALUE_BY_TOKEN = Object.freeze({
    x64: 64,
    x128: 128,
    x256: 256,
    x512: 512,
    x1024: 1024,
    x2048: 2048,
    64: 64,
    128: 128,
    256: 256,
    512: 512,
    1024: 1024,
    2048: 2048,
})

// Legacy 1.x downstream particle behaviors that declared a hidden `stateSize`
// global whose default overwrote `pipelineUniforms.stateSize`.
export const LEGACY_1X_STATE_SIZE_DEFAULTS = Object.freeze({
    attractor: 256,
    buddhabrot: 512,
    dla: 256,
    flow: 256,
    life: 256,
    physical: 256,
})

export const PARTICLE_DOWNSTREAM_EFFECTS = Object.freeze(new Set([
    'attractor',
    'buddhabrot',
    'dla',
    'flock',
    'flow',
    'heightGrid',
    'hydraulic',
    'lenia',
    'life',
    'physarum',
    'physical',
    'pointsRender',
    'pointsBillboardRender',
]))

const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const isMapOrPlainObject = (value) => value instanceof Map || isPlainObject(value)
const ownProp = (obj, key) => (isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function formatDiagnosticValue(value) {
    if (typeof value === 'string') return value
    if (value === null) return 'null'
    if (value === undefined) return 'undefined'
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    if (typeof value === 'bigint') return `${value}n`
    if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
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

function formatDiagnosticJson(value) {
    if (typeof value === 'symbol') return formatDiagnosticValue(value)
    try {
        const serialized = JSON.stringify(value)
        return serialized === undefined ? formatDiagnosticValue(value) : serialized
    } catch {
        return formatDiagnosticValue(value)
    }
}

function baseEffectName(name) {
    if (typeof name !== 'string') return ''
    return name.includes('.') ? name.split('.').pop() : name
}

function isSkippedCall(call) {
    const kwargs = ownProp(call, 'kwargs')
    const skip = ownProp(kwargs, '_skip')
    return ownProp(skip, 'type') === 'Boolean' && ownProp(skip, 'value') === true
}

function walkPlanCalls(node, out = [], seen = new Set()) {
    if (!node || typeof node !== 'object') return out
    if (seen.has(node)) return out
    seen.add(node)
    if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
            if (Object.hasOwn(node, i)) walkPlanCalls(node[i], out, seen)
        }
        return out
    }
    if (ownProp(node, 'type') === 'Call') {
        out.push(node)
        return out
    }
    for (const [key, value] of Object.entries(node)) {
        if (key === 'kwargs' || key === 'args' || key === 'loc') continue
        walkPlanCalls(value, out, seen)
    }
    return out
}

function lineColToOffset(text, line, col) {
    let currentLine = 1
    for (let i = 0; i < text.length; i++) {
        if (currentLine === line) return i + (col - 1)
        if (text[i] === '\n') currentLine++
    }
    return text.length
}

function parseStateSizeArg(arg) {
    const type = ownProp(arg, 'type')
    if (type === 'Func') {
        return { token: null, value: null, isFunctionSource: true }
    }
    let token = null
    if (type === 'Ident') {
        const name = ownProp(arg, 'name')
        if (typeof name === 'string') token = name
    } else if (type === 'Number') {
        const rawValue = ownProp(arg, 'value')
        if (typeof rawValue === 'number' || typeof rawValue === 'string') {
            token = String(rawValue)
        }
    }
    if (typeof token === 'string' && Object.hasOwn(STATE_SIZE_VALUE_BY_TOKEN, token)) {
        return { token, value: STATE_SIZE_VALUE_BY_TOKEN[token], isFunctionSource: false }
    }
    return { token, value: null, isFunctionSource: false }
}

/**
 * Enumerate every `pointsEmit` pipeline segment in execution order from `ast`.
 */
export function findParticleEmitterSegments(ast) {
    const plans = ownProp(ast, 'plans')
    if (!Array.isArray(plans)) {
        return []
    }
    const segments = []
    for (let planIndex = 0; planIndex < plans.length; planIndex++) {
        if (!Object.hasOwn(plans, planIndex)) continue
        const calls = walkPlanCalls(plans[planIndex])
        let current = null
        for (const call of calls) {
            if (isSkippedCall(call)) continue
            const base = baseEffectName(ownProp(call, 'name'))
            if (base === 'pointsEmit') {
                const kwargs = ownProp(call, 'kwargs')
                const parsed = parseStateSizeArg(ownProp(kwargs, 'stateSize'))
                const loc = ownProp(call, 'loc')
                current = {
                    planIndex,
                    emitterLine: ownProp(loc, 'line') ?? null,
                    writtenToken: parsed.token,
                    writtenValue: parsed.value ?? 256,
                    isFunctionSource: parsed.isFunctionSource,
                    call,
                    downstreamCalls: [],
                }
                segments.push(current)
            } else if (current && PARTICLE_DOWNSTREAM_EFFECTS.has(base)) {
                const loc = ownProp(call, 'loc')
                current.downstreamCalls.push({
                    call,
                    base,
                    line: ownProp(loc, 'line') ?? null,
                })
            }
        }
    }
    return segments
}

/**
 * Inject explicit matching downstream `stateSize: <N>` kwargs into clobbering
 * legacy 1.x particle behavior calls for an isolated 1.x reference program.
 *
 * Leaves `pointsEmit`, non-clobbered emitters, and any call that already
 * specifies `stateSize` untouched. Validates the rewritten DSL fail-closed
 * before returning.
 */
export function applyLegacy1xReferenceStateSize(dsl, options = {}) {
    if (typeof dsl !== 'string' || !dsl.trim() || dsl.includes('\0')) {
        throw new Error('applyLegacy1xReferenceStateSize requires a non-empty DSL string without NUL bytes')
    }
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
        throw new TypeError('applyLegacy1xReferenceStateSize options must be a plain object')
    }
    const emitterLines = ownOrDefault(options, 'emitterLines', null)
    if (emitterLines !== null && emitterLines !== undefined && (typeof emitterLines === 'string' || typeof emitterLines[Symbol.iterator] !== 'function')) {
        throw new TypeError('applyLegacy1xReferenceStateSize emitterLines must be an iterable')
    }
    let allowedLines = null
    if (emitterLines) {
        allowedLines = new Set()
        if (Array.isArray(emitterLines)) {
            for (let i = 0; i < emitterLines.length; i++) {
                if (!Object.hasOwn(emitterLines, i)) {
                    throw new TypeError('applyLegacy1xReferenceStateSize emitterLines entries must be positive safe integers')
                }
                allowedLines.add(emitterLines[i])
            }
        } else {
            for (const line of emitterLines) {
                allowedLines.add(line)
            }
        }
        for (const line of allowedLines) {
            if (typeof line !== 'number') {
                throw new TypeError('applyLegacy1xReferenceStateSize emitterLines entries must be positive safe integers')
            }
            if (!Number.isSafeInteger(line) || line < 1) {
                throw new RangeError('applyLegacy1xReferenceStateSize emitterLines entries must be positive safe integers')
            }
        }
    }
    const tokens = lex(dsl)
    const ast = parse(tokens)
    const segments = findParticleEmitterSegments(ast)
    if (allowedLines) {
        const present = new Set(segments.map((s) => s.emitterLine))
        for (const line of allowedLines) {
            if (!present.has(line)) {
                throw new Error(`Expected pointsEmit on line ${line} not found in program`)
            }
        }
    }

    const tokOffsets = tokens.map((t) => (t.line ? lineColToOffset(dsl, t.line, t.col) : -1))
    const edits = []

    for (const segment of segments) {
        if (allowedLines && !allowedLines.has(segment.emitterLine)) continue
        let segmentEdits = 0
        for (const step of segment.downstreamCalls) {
            if (!Object.hasOwn(LEGACY_1X_STATE_SIZE_DEFAULTS, step.base)) continue
            if (segment.writtenValue === LEGACY_1X_STATE_SIZE_DEFAULTS[step.base]) continue
            const stepKwargs = ownProp(step.call, 'kwargs')
            if (ownProp(stepKwargs, 'stateSize') !== undefined) continue

            const callStart = lineColToOffset(dsl, step.call.loc.line, step.call.loc.col)
            let lpIdx = -1
            for (let i = 0; i < tokens.length; i++) {
                if (tokOffsets[i] >= callStart && tokens[i].type === 'LPAREN') {
                    lpIdx = i
                    break
                }
            }
            if (lpIdx < 0) {
                throw new Error(`Could not locate '(' for ${step.base} at line ${step.line}`)
            }
            let depth = 0
            let rpIdx = -1
            for (let i = lpIdx; i < tokens.length; i++) {
                if (tokens[i].type === 'LPAREN') depth++
                else if (tokens[i].type === 'RPAREN') {
                    depth--
                    if (depth === 0) {
                        rpIdx = i
                        break
                    }
                }
            }
            if (rpIdx <= lpIdx) {
                throw new Error(`Could not locate matching ')' for ${step.base} at line ${step.line}`)
            }

            const rpOffset = tokOffsets[rpIdx]
            const prevTok = tokens[rpIdx - 1]
            let insert
            if (rpIdx === lpIdx + 1) {
                insert = `stateSize: ${segment.writtenValue}`
            } else if (prevTok.type === 'COMMA') {
                insert = ` stateSize: ${segment.writtenValue}`
            } else {
                insert = `, stateSize: ${segment.writtenValue}`
            }

            edits.push({
                offset: rpOffset,
                insert,
                effect: step.base,
                line: step.line,
                emitterLine: segment.emitterLine,
                stateSize: segment.writtenValue,
            })
            segmentEdits++
        }
        if (allowedLines && segmentEdits === 0 && !segment.isFunctionSource) {
            throw new Error(
                `pointsEmit on line ${segment.emitterLine} (stateSize=${segment.writtenValue}) has no clobbering downstream 1.x behavior to match`,
            )
        }
    }

    const formatEmitter = (s) => ({
        line: s.emitterLine,
        stateSize: s.writtenValue,
        ...(s.isFunctionSource ? { isFunctionSource: true } : {}),
    })

    if (edits.length === 0) {
        return { dsl, edits: [], emitters: segments.map(formatEmitter) }
    }

    edits.sort((a, b) => b.offset - a.offset)
    let out = dsl
    for (const edit of edits) {
        out = out.slice(0, edit.offset) + edit.insert + out.slice(edit.offset)
    }

    const problems = validateLegacy1xReferenceStateSize(dsl, out)
    if (problems.length > 0) {
        throw new Error(`Legacy 1.x reference stateSize validation failed:\n${problems.join('\n')}`)
    }

    return {
        dsl: out,
        edits: edits.reverse(),
        emitters: segments.map(formatEmitter),
    }
}

function stripLocs(node) {
    if (node === null || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(stripLocs)
    const out = {}
    for (const [k, v] of Object.entries(node)) {
        if (k === 'loc') continue
        out[k] = stripLocs(v)
    }
    return out
}

/**
 * Fail-closed validator proving `candidateRefDsl` differs from `originalDsl`
 * ONLY by adding matching explicit downstream `stateSize: <emitterSize>` kwargs
 * on legacy 1.x clobbering behaviors. Rejects any edit to `pointsEmit` (e.g.
 * x256 normalization), any mismatched `stateSize` value, or any other change.
 */
export function validateLegacy1xReferenceStateSize(originalDsl, candidateRefDsl, options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
        throw new TypeError('validateLegacy1xReferenceStateSize options must be a plain object')
    }
    const requireChange = ownOrDefault(options, 'requireChange', true)
    if (typeof requireChange !== 'boolean') {
        throw new TypeError('validateLegacy1xReferenceStateSize requireChange must be a boolean')
    }
    if (typeof originalDsl !== 'string' || !originalDsl.trim() || originalDsl.includes('\0')) {
        return ['originalDsl must be a non-empty string without NUL bytes']
    }
    if (typeof candidateRefDsl !== 'string' || !candidateRefDsl.trim() || candidateRefDsl.includes('\0')) {
        return ['candidateRefDsl must be a non-empty string without NUL bytes']
    }
    const problems = []
    let origAst
    let candAst
    try {
        origAst = parse(lex(originalDsl))
    } catch (err) {
        return [`originalDsl failed to parse: ${err.message}`]
    }
    try {
        candAst = parse(lex(candidateRefDsl))
    } catch (err) {
        return [`candidateRefDsl failed to parse: ${err.message}`]
    }

    // Compare every non-plan top-level AST directive/property (shaders, namespace, render, gamut, etc.)
    const topKeys = new Set([...Object.keys(origAst), ...Object.keys(candAst)])
    for (const key of topKeys) {
        if (key === 'plans' || key === 'loc') continue
        if (JSON.stringify(stripLocs(origAst[key])) !== JSON.stringify(stripLocs(candAst[key]))) {
            problems.push(`top-level AST property '${key}' changed`)
        }
    }

    const origPlans = origAst.plans || []
    const candPlans = candAst.plans || []
    if (origPlans.length !== candPlans.length) {
        problems.push(`plan count changed (${origPlans.length} -> ${candPlans.length})`)
        return problems
    }

    let addedCount = 0
    const validatedAdded = []
    for (let p = 0; p < origPlans.length; p++) {
        const origPlanKeys = new Set([...Object.keys(origPlans[p]), ...Object.keys(candPlans[p])])
        for (const pk of origPlanKeys) {
            if (pk === 'chain' || pk === 'loc') continue
            if (JSON.stringify(stripLocs(origPlans[p][pk])) !== JSON.stringify(stripLocs(candPlans[p][pk]))) {
                problems.push(`plan ${p}: property '${pk}' changed`)
            }
        }
        const origCalls = walkPlanCalls(origPlans[p])
        const candCalls = walkPlanCalls(candPlans[p])
        if (origCalls.length !== candCalls.length) {
            problems.push(`plan ${p}: call count changed (${origCalls.length} -> ${candCalls.length})`)
            continue
        }
        let activeEmitterSize = null
        for (let i = 0; i < origCalls.length; i++) {
            const oc = origCalls[i]
            const cc = candCalls[i]
            if (oc.name !== cc.name) {
                problems.push(`plan ${p} call ${i}: effect changed (${oc.name} -> ${cc.name})`)
                continue
            }
            const base = baseEffectName(oc.name)
            const origArgs = JSON.stringify(stripLocs(oc.args || []))
            const candArgs = JSON.stringify(stripLocs(cc.args || []))
            if (origArgs !== candArgs) {
                problems.push(`plan ${p} call ${i} (${base}): positional arguments changed`)
            }
            const oKw = oc.kwargs || {}
            const cKw = cc.kwargs || {}
            if (base === 'pointsEmit') {
                if (JSON.stringify(stripLocs(oKw)) !== JSON.stringify(stripLocs(cKw))) {
                    problems.push(`plan ${p} call ${i} (pointsEmit): pointsEmit arguments must not be modified`)
                }
                if (!isSkippedCall(oc)) {
                    activeEmitterSize = parseStateSizeArg(oKw.stateSize).value ?? 256
                }
                continue
            }
            for (const key of new Set([...Object.keys(oKw), ...Object.keys(cKw)])) {
                const oHas = Object.hasOwn(oKw, key)
                const cHas = Object.hasOwn(cKw, key)
                if (key === 'stateSize' && !oHas && cHas) {
                    if (isSkippedCall(oc)) {
                        problems.push(`plan ${p} call ${i} (${base}): cannot add stateSize to skipped (_skip: true) call`)
                        continue
                    }
                    if (activeEmitterSize === null) {
                        problems.push(`plan ${p} call ${i} (${base}): added stateSize outside a pointsEmit segment`)
                        continue
                    }
                    if (!Object.hasOwn(LEGACY_1X_STATE_SIZE_DEFAULTS, base)) {
                        problems.push(`plan ${p} call ${i} (${base}): added stateSize on non-clobbering effect`)
                        continue
                    }
                    const parsed = parseStateSizeArg(cKw.stateSize)
                    if (parsed.value !== activeEmitterSize) {
                        problems.push(
                            `plan ${p} call ${i} (${base}): reference stateSize=${parsed.token ?? JSON.stringify(cKw.stateSize)} does not match emitter stateSize=${activeEmitterSize}`,
                        )
                        continue
                    }
                    addedCount++
                    validatedAdded.push({ planIndex: p, callIndex: i })
                } else if (oHas !== cHas || JSON.stringify(stripLocs(oKw[key])) !== JSON.stringify(stripLocs(cKw[key]))) {
                    problems.push(`plan ${p} call ${i} (${base}): non-stateSize argument '${key}' changed`)
                }
            }
        }
    }

    // Whole-AST structural equality check after stripping only the validated stateSize additions
    if (problems.length === 0) {
        const strippedCand = structuredClone(candAst)
        for (const { planIndex, callIndex } of validatedAdded) {
            const origCall = walkPlanCalls(origAst.plans[planIndex])[callIndex]
            const candCall = walkPlanCalls(strippedCand.plans[planIndex])[callIndex]
            delete candCall.kwargs.stateSize
            if (origCall.kwargs === undefined && Object.keys(candCall.kwargs).length === 0) {
                delete candCall.kwargs
            }
        }
        if (JSON.stringify(stripLocs(origAst)) !== JSON.stringify(stripLocs(strippedCand))) {
            problems.push('candidateRefDsl differs from originalDsl outside allowed matching downstream stateSize kwargs')
        }
    }

    if (requireChange && addedCount === 0 && problems.length === 0) {
        problems.push('expected at least one matching downstream stateSize injection on 1.x reference')
    }
    return problems
}

function lookupActiveEffectDef(activeDefs, effectKey, effectFunc) {
    if (!activeDefs || typeof activeDefs !== 'object') return null
    const get = (k) => {
        if (activeDefs instanceof Map) return activeDefs.get(k)
        return typeof k === 'string' && Object.hasOwn(activeDefs, k) ? activeDefs[k] : undefined
    }
    if (typeof effectKey === 'string' && effectKey && get(effectKey)) return get(effectKey)
    if (typeof effectFunc === 'string' && effectFunc && get(effectFunc)) return get(effectFunc)
    const keys = activeDefs instanceof Map ? [...activeDefs.keys()] : Object.keys(activeDefs)
    for (const key of keys) {
        const def = get(key)
        if (!def) continue
        if (typeof effectFunc === 'string' && ownProp(def, 'func') === effectFunc) {
            return def
        }
        if (
            typeof key === 'string' &&
            typeof effectFunc === 'string' &&
            (key.endsWith(`/${effectFunc}`) || key.endsWith(`.${effectFunc}`))
        ) {
            return def
        }
    }
    return null
}

function resolveTextureEntry(textures, key) {
    if (!textures || typeof textures !== 'object') return undefined
    if (textures instanceof Map) return textures.get(key)
    return typeof key === 'string' && Object.hasOwn(textures, key) ? textures[key] : undefined
}

function listTextureKeys(textures) {
    if (!textures || typeof textures !== 'object') return []
    return textures instanceof Map ? [...textures.keys()] : Object.keys(textures)
}

function resolveGpuTexture(texId, backendTextures, surfaces, frameReadTextures) {
    if (typeof texId !== 'string') return { resolvedId: texId, gpuTex: null }
    const readEntry = (source, key) => {
        if (!source || typeof source !== 'object') return undefined
        if (source instanceof Map) return source.get(key)
        return typeof key === 'string' && Object.hasOwn(source, key) ? source[key] : undefined
    }
    const getTex = (k) => readEntry(backendTextures, k)
    if (getTex(texId)) return { resolvedId: texId, gpuTex: getTex(texId) }
    const surfName = texId.startsWith('global_') ? texId.slice(7) : texId
    const readTex = readEntry(frameReadTextures, surfName)
    if (typeof readTex === 'string' && readTex && getTex(readTex)) return { resolvedId: readTex, gpuTex: getTex(readTex) }
    const surf = readEntry(surfaces, surfName)
    const surfRead = ownProp(surf, 'read')
    if (typeof surfRead === 'string' && surfRead && getTex(surfRead)) return { resolvedId: surfRead, gpuTex: getTex(surfRead) }
    return { resolvedId: texId, gpuTex: null }
}

/**
 * Independent expected-membership audit of unconditional downstream particle
 * `stateSize` inheritance.
 *
 * Never filters passes by `pass.inheritsStateSize` and never filters textures
 * by `spec.width.param.startsWith('stateSize_')`. Instead:
 *   - Enumerates every `pointsEmit` pipeline segment from `passes` in execution
 *     order and asserts exact emitter count and authored `stateSize`.
 *   - Enumerates every downstream particle pass in each segment by effect
 *     identity (`PARTICLE_DOWNSTREAM_EFFECTS`) and asserts `inheritsStateSize`,
 *     `uniforms.stateSize`, and `uniforms['stateSize_' + emitNodeId]`.
 *   - Derives every expected `stateSize` texture from the active edition's
 *     loaded effect definitions (`activeDefs`), locates its virtual texture
 *     from the step's bound pass inputs/outputs or node prefix, and asserts
 *     exact scoped param binding and actual GPU dimensions `expectedSize x expectedSize`.
 */
export function auditInheritedParticleStateSize(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
        return { ok: false, problems: ['options must be a plain object'], auditedEmitters: 0, auditedPasses: 0, auditedTextures: 0 }
    }
    const passes = ownProp(options, 'passes')
    const textures = ownProp(options, 'textures')
    const backendTextures = ownProp(options, 'backendTextures')
    const surfaces = ownOrDefault(options, 'surfaces', null)
    const frameReadTextures = ownOrDefault(options, 'frameReadTextures', null)
    const expectedEmitters = ownProp(options, 'expectedEmitters')
    const activeDefs = ownProp(options, 'activeDefs')
    const requireInheritsFlag = ownOrDefault(options, 'requireInheritsFlag', true)
    if (typeof requireInheritsFlag !== 'boolean') {
        return { ok: false, problems: ['requireInheritsFlag must be a boolean'], auditedEmitters: 0, auditedPasses: 0, auditedTextures: 0 }
    }
    for (const [label, mapValue] of [
        ['textures', textures],
        ['backendTextures', backendTextures],
        ['surfaces', surfaces],
        ['frameReadTextures', frameReadTextures],
        ['activeDefs', activeDefs],
    ]) {
        if (mapValue !== undefined && mapValue !== null && !isMapOrPlainObject(mapValue)) {
            return { ok: false, problems: [`${label} must be a Map or plain object`], auditedEmitters: 0, auditedPasses: 0, auditedTextures: 0 }
        }
    }
    const problems = []
    if (!Array.isArray(passes) || passes.length === 0) {
        return { ok: false, problems: ['graph has no passes'], auditedEmitters: 0, auditedPasses: 0, auditedTextures: 0 }
    }
    if (!Array.isArray(expectedEmitters) || expectedEmitters.length === 0) {
        return { ok: false, problems: ['expectedEmitters must be a non-empty array'], auditedEmitters: 0, auditedPasses: 0, auditedTextures: 0 }
    }

    // 1. Partition passes into emitter segments by effect identity (never inheritsStateSize).
    const segments = []
    let current = null
    for (let passIdx = 0; passIdx < passes.length; passIdx++) {
        if (!Object.hasOwn(passes, passIdx)) {
            problems.push('graph pass entry must be an object')
            continue
        }
        const pass = passes[passIdx]
        if (!isPlainObject(pass)) {
            problems.push('graph pass entry must be an object')
            continue
        }
        const passNodeId = ownProp(pass, 'nodeId')
        const passStateId = ownProp(pass, 'stateId') || passNodeId
        const passEffectKey = ownProp(pass, 'effectKey')
        const passEffectFunc = ownProp(pass, 'effectFunc')
        const passId = ownProp(pass, 'id')
        const func = baseEffectName(passEffectFunc || passEffectKey || '')
        if (func === 'pointsEmit') {
            if (!current || current.emitterNodeId !== passNodeId) {
                current = {
                    emitterNodeId: passNodeId,
                    emitterStateId: passStateId,
                    emitterPasses: [],
                    downstreamPasses: [],
                    motion: [],
                    stepsByNode: new Map(),
                }
                segments.push(current)
            }
            current.emitterPasses.push(pass)
            if (!current.stepsByNode.has(passNodeId)) {
                current.stepsByNode.set(passNodeId, {
                    nodeId: passNodeId,
                    stateId: passStateId,
                    effectKey: passEffectKey,
                    effectFunc: 'pointsEmit',
                    passes: [],
                })
            }
            current.stepsByNode.get(passNodeId).passes.push(pass)
        } else if (PARTICLE_DOWNSTREAM_EFFECTS.has(func)) {
            if (!current) {
                problems.push(`downstream particle pass ${formatDiagnosticValue(passId)} (${func}) appears before any pointsEmit`)
                continue
            }
            current.downstreamPasses.push(pass)
            if (typeof passEffectKey === 'string' && passEffectKey.startsWith('points.') &&
                typeof passNodeId === 'string' && typeof passId === 'string') {
                const outputs = ownProp(pass, 'outputs')
                if (ownProp(outputs, 'outXYZ') === passNodeId + '_motionXYZ' ||
                    ownProp(outputs, 'outVel') === passNodeId + '_motionVel') {
                    current.motion.push({ pass, nodeId: passNodeId })
                }
            }
            if (!current.stepsByNode.has(passNodeId)) {
                current.stepsByNode.set(passNodeId, {
                    nodeId: passNodeId,
                    stateId: passStateId,
                    effectKey: passEffectKey,
                    effectFunc: func,
                    passes: [],
                })
            }
            current.stepsByNode.get(passNodeId).passes.push(pass)
        } else if (current && !func && typeof passId === 'string' && passId.endsWith('_motion')) {
            current.motion.push({ pass, nodeId: null })
        }
    }

    if (segments.length !== expectedEmitters.length) {
        problems.push(`emitter count mismatch: graph has ${segments.length} pointsEmit segment(s), expected ${expectedEmitters.length}`)
        return { ok: false, problems, auditedEmitters: segments.length, auditedPasses: 0, auditedTextures: 0 }
    }

    let auditedPasses = 0
    let auditedTextures = 0
    const auditedTextureKeys = new Set()
    const allTexKeys = listTextureKeys(textures)

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i]
        if (!Object.hasOwn(expectedEmitters, i) || !isPlainObject(expectedEmitters[i])) {
            problems.push(`expectedEmitters[${i}] must be an object`)
            continue
        }
        const expectedEmitter = expectedEmitters[i]
        const expectedSize = ownProp(expectedEmitter, 'stateSize')
        const expectedUniform = ownProp(expectedEmitter, 'isFunctionSource') === true ? '__function__' : expectedSize
        const emitterNodeLabel = formatDiagnosticValue(seg.emitterNodeId)
        const scopedParam = `stateSize_${emitterNodeLabel}`
        if (!Number.isSafeInteger(expectedSize) || expectedSize < 1) {
            problems.push(`expectedEmitters[${i}].stateSize=${formatDiagnosticValue(expectedSize)} must be a positive safe integer`)
        }
        if (typeof seg.emitterNodeId !== 'string' || !seg.emitterNodeId.trim()) {
            problems.push(`emitter segment ${i}: nodeId=${emitterNodeLabel} must be a non-empty string`)
        }

        // Verify emitter owns its authored stateSize
        for (const ep of seg.emitterPasses) {
            const epId = formatDiagnosticValue(ownProp(ep, 'id'))
            const epUniforms = ownProp(ep, 'uniforms')
            const epStateSize = ownProp(epUniforms, 'stateSize')
            const epScoped = ownProp(epUniforms, scopedParam)
            if (ownProp(ep, 'inheritsStateSize') === true) {
                problems.push(`emitter ${epId} (${emitterNodeLabel}) must not set inheritsStateSize=true`)
            }
            if (epStateSize !== expectedUniform) {
                problems.push(`emitter ${epId}: uniforms.stateSize=${formatDiagnosticValue(epStateSize)}, expected ${formatDiagnosticValue(expectedUniform)}`)
            }
            if (epScoped !== expectedUniform) {
                problems.push(`emitter ${epId}: uniforms.${scopedParam}=${formatDiagnosticValue(epScoped)}, expected ${formatDiagnosticValue(expectedUniform)}`)
            }
        }

        if (seg.downstreamPasses.length === 0) {
            problems.push(`emitter ${emitterNodeLabel}: expected at least one downstream particle pass`)
        }

        // 2. Verify EVERY expected downstream pass (independently enumerated by effectFunc)
        for (const dp of seg.downstreamPasses) {
            auditedPasses++
            const dpId = formatDiagnosticValue(ownProp(dp, 'id'))
            const dpEffectFunc = formatDiagnosticValue(ownProp(dp, 'effectFunc'))
            const dpInherits = ownProp(dp, 'inheritsStateSize')
            const dpUniforms = ownProp(dp, 'uniforms')
            const dpStateSize = ownProp(dpUniforms, 'stateSize')
            const dpScoped = ownProp(dpUniforms, scopedParam)
            if (requireInheritsFlag && dpInherits !== true) {
                problems.push(`downstream pass ${dpId} (${dpEffectFunc}): inheritsStateSize=${formatDiagnosticValue(dpInherits)}, expected true`)
            }
            if (dpStateSize !== expectedUniform) {
                problems.push(`downstream pass ${dpId} (${dpEffectFunc}): uniforms.stateSize=${formatDiagnosticValue(dpStateSize)}, expected ${formatDiagnosticValue(expectedUniform)}`)
            }
            if (dpScoped !== expectedUniform) {
                problems.push(`downstream pass ${dpId} (${dpEffectFunc}): uniforms.${scopedParam}=${formatDiagnosticValue(dpScoped)}, expected ${formatDiagnosticValue(expectedUniform)}`)
            }
        }

        function auditTexture(resolvedKey, spec) {
            auditedTextureKeys.add(resolvedKey)
            const specWidthParam = ownProp(ownProp(spec, 'width'), 'param')
            const specHeightParam = ownProp(ownProp(spec, 'height'), 'param')
            if (specWidthParam !== scopedParam) {
                problems.push(`texture ${resolvedKey}: width.param=${formatDiagnosticJson(specWidthParam)}, expected '${scopedParam}'`)
            }
            if (specHeightParam !== scopedParam) {
                problems.push(`texture ${resolvedKey}: height.param=${formatDiagnosticJson(specHeightParam)}, expected '${scopedParam}'`)
            }
            if (backendTextures) {
                const { resolvedId, gpuTex } = resolveGpuTexture(resolvedKey, backendTextures, surfaces, frameReadTextures)
                if (!gpuTex) {
                    problems.push(`texture ${resolvedKey} (resolved ${formatDiagnosticValue(resolvedId)}): missing GPU backend allocation`)
                } else if (ownProp(gpuTex, 'width') !== expectedSize || ownProp(gpuTex, 'height') !== expectedSize) {
                    problems.push(
                        `texture ${resolvedKey}: GPU allocation ${formatDiagnosticValue(ownProp(gpuTex, 'width'))}x${formatDiagnosticValue(ownProp(gpuTex, 'height'))}, expected ${formatDiagnosticValue(expectedSize)}x${formatDiagnosticValue(expectedSize)}`,
                    )
                }
            }
        }

        // The compiler gives each composed solver its own position/velocity
        // pair. Derive these and the intermediate pairs from the pass edges,
        // independently of the texture table. Each pair feeds one reduction.
        const owners = new Map()
        const pending = new Map()
        for (const { pass, nodeId } of seg.motion) {
            const id = ownProp(pass, 'id')
            const inputs = ownProp(pass, 'inputs')
            const outputs = ownProp(pass, 'outputs')
            const emitter = seg.emitterPasses.some(ep => {
                const out = ownProp(ep, 'outputs')
                const xyz = ownProp(out, 'outXYZ')
                const vel = ownProp(out, 'outVel')
                return typeof xyz === 'string' && typeof vel === 'string' &&
                    ownProp(inputs, 'xyzTex') === xyz && ownProp(inputs, 'velTex') === vel
            })
            if (!emitter) problems.push(`motion pass ${id} does not read emitter ${emitterNodeLabel}`)
            let prefix = nodeId
            if (nodeId !== null) {
                owners.set(id + '_motion', nodeId)
            } else {
                const owner = owners.get(id)
                if (!owner) problems.push(`motion reduction ${id} has no matching solver`)
                owners.delete(id)
                for (const side of ['A', 'B']) {
                    const xyz = ownProp(inputs, 'position' + side)
                    const vel = ownProp(inputs, 'velocity' + side)
                    if (!pending.has(xyz) || pending.get(xyz) !== vel) {
                        problems.push(`motion reduction ${id} has unmatched inputs ${formatDiagnosticValue(xyz)}, ${formatDiagnosticValue(vel)}`)
                    }
                    pending.delete(xyz)
                }
                if (ownProp(ownProp(pass, 'uniforms'), 'finalStep') === 1) {
                    if (ownProp(outputs, 'outXYZ') !== ownProp(inputs, 'xyzTex') ||
                        ownProp(outputs, 'outVel') !== ownProp(inputs, 'velTex') || pending.size) {
                        problems.push(`motion reduction ${id} must resolve its group back to the emitter`)
                    }
                    owners.clear()
                    continue
                }
                if (!owner) continue
                prefix = owner + '_partial'
            }
            const xyz = prefix + '_motionXYZ'
            const vel = prefix + '_motionVel'
            if (ownProp(outputs, 'outXYZ') !== xyz || ownProp(outputs, 'outVel') !== vel || pending.has(xyz)) {
                problems.push(`motion pass ${id} must write a unique pair ${xyz}, ${vel}`)
            }
            pending.set(xyz, vel)
            for (const key of [xyz, vel]) {
                auditedTextures++
                const spec = resolveTextureEntry(textures, key)
                if (!spec) problems.push(`motion texture ${key} missing from graph.textures`)
                else auditTexture(key, spec)
            }
        }
        for (const key of pending.keys()) problems.push(`motion texture ${key} has no reduction`)

        // 3. Derive EVERY expected stateSize texture from the active edition's loaded definitions
        for (const step of seg.stepsByNode.values()) {
            const stepNodeLabel = formatDiagnosticValue(step.nodeId)
            const stepStateLabel = formatDiagnosticValue(step.stateId)
            const def = lookupActiveEffectDef(activeDefs, step.effectKey, step.effectFunc)
            if (!def) {
                problems.push(`active edition definition missing for ${formatDiagnosticValue(step.effectKey || step.effectFunc)} (${stepNodeLabel})`)
                continue
            }
            const rawDefTextures = ownProp(def, 'textures')
            const declaredTexes = isPlainObject(rawDefTextures) ? Object.entries(rawDefTextures) : []
            for (const [texName, texSpec] of declaredTexes) {
                if (!isPlainObject(texSpec)) continue
                const wSpec = ownProp(texSpec, 'width')
                const hSpec = ownProp(texSpec, 'height')
                const usesStateSize = ownProp(wSpec, 'param') === 'stateSize' || ownProp(hSpec, 'param') === 'stateSize'
                if (!usesStateSize) continue

                auditedTextures++
                let resolvedKey = null
                if (!texName.startsWith('global_')) {
                    const localKey = `${stepStateLabel}_${texName}`
                    if (resolveTextureEntry(textures, localKey)) resolvedKey = localKey
                } else {
                    // Collect all texture IDs bound by this step's passes whose prefix matches texName
                    const bound = new Set()
                    for (const p of step.passes) {
                        const pInputs = ownProp(p, 'inputs')
                        if (isPlainObject(pInputs)) {
                            for (const v of Object.values(pInputs)) {
                                if (typeof v === 'string' && (v === texName || v.startsWith(`${texName}_`))) bound.add(v)
                            }
                        }
                        const pOutputs = ownProp(p, 'outputs')
                        if (isPlainObject(pOutputs)) {
                            for (const v of Object.values(pOutputs)) {
                                if (typeof v === 'string' && (v === texName || v.startsWith(`${texName}_`))) bound.add(v)
                            }
                        }
                    }
                    const boundInGraph = [...bound].filter((k) => resolveTextureEntry(textures, k) !== undefined)
                    if (boundInGraph.length === 1) {
                        resolvedKey = boundInGraph[0]
                    } else if (boundInGraph.length > 1) {
                        problems.push(`${step.effectFunc} (${stepNodeLabel}) texture ${texName}: ambiguous graph keys ${boundInGraph.join(', ')}`)
                        continue
                    } else {
                        // Fallback check: look for emitter-scoped key directly
                        const direct = `${texName}_${emitterNodeLabel}`
                        if (resolveTextureEntry(textures, direct)) {
                            resolvedKey = direct
                        } else {
                            const matching = allTexKeys.filter((k) => typeof k === 'string' && (k === texName || k.startsWith(`${texName}_`)))
                            problems.push(
                                `${step.effectFunc} (${stepNodeLabel}) expected stateSize texture '${texName}' missing from step bindings/graph (found: ${matching.join(', ') || 'none'})`,
                            )
                            continue
                        }
                    }
                }

                const spec = resolvedKey ? resolveTextureEntry(textures, resolvedKey) : null
                if (!spec) {
                    problems.push(`${step.effectFunc} (${stepNodeLabel}) expected stateSize texture '${texName}' (${resolvedKey || `${stepStateLabel}_${texName}`}) missing from graph.textures`)
                    continue
                }
                auditTexture(resolvedKey, spec)
            }
        }
    }

    // 4. Reverse completeness check: ensure no unexpected/unaccounted stateSize-sized
    // texture exists anywhere else in the unfiltered graph.textures map.
    for (const texId of allTexKeys) {
        if (auditedTextureKeys.has(texId)) continue
        const spec = resolveTextureEntry(textures, texId)
        const wParam = ownProp(ownProp(spec, 'width'), 'param')
        const hParam = ownProp(ownProp(spec, 'height'), 'param')
        const refsStateSize = (typeof wParam === 'string' && (wParam === 'stateSize' || wParam.startsWith('stateSize_'))) ||
            (typeof hParam === 'string' && (hParam === 'stateSize' || hParam.startsWith('stateSize_')))
        if (refsStateSize) {
            problems.push(`unexpected stateSize texture '${formatDiagnosticValue(texId)}' in graph.textures not accounted for by active edition definitions`)
        }
    }

    return {
        ok: problems.length === 0,
        problems,
        auditedEmitters: segments.length,
        auditedPasses,
        auditedTextures,
    }
}
