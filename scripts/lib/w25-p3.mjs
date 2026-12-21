/**
 * P3 parity helpers for the 1.x `shaders` pragma:
 *   - loads the original 1.x records of the regression corpus (recovering
 *     pre-migration 1.x text from migrated-programs.json where migrated),
 *   - injects `shaders <version>` cleanly after `search`,
 *   - resolves floating 1.x CDN lines (`/1/`, `/1.0/`) once via
 *     `deployment-meta.json` so reference and candidate pin the exact same
 *     release,
 *   - performs exact epsilon-0 RGBA frame comparison with uniform-frame
 *     rejection and explicit documented `acceptedDifferences`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { lex } from '../../shaders/src/lang/lexer.js'
import { parse } from '../../shaders/src/lang/parser.js'
import { migrate } from '../../shaders/src/lang/migration.js'
import { extractEffectNamesFromDsl } from '../../demo/shaders/lib/demo-ui.js'
import { stepsPerLoop } from '../../shaders/src/runtime/simulation-clock.js'

import {
    DEFAULT_SHADERS_CDN_ORIGIN,
    extractShadersPragma,
    parseShadersPragma,
} from '../../shaders/src/runtime/shaders-pragma.js'
import {
    applyLegacy1xReferenceStateSize,
    findParticleEmitterSegments,
    validateLegacy1xReferenceStateSize,
} from './legacy-statesize-ref.mjs'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const P3_CASES_RELATIVE = 'shaders/tests/fixtures/w25/p3-cases.json'

// Preserve the case identity and its capture schedule. The GPU harness only
// sees the native program, never an edition fallback or a retired module.
export function nativeP3Case(spec, manifest, courses, root = REPO_ROOT) {
    const program = spec.nativeDsl ?? (spec.caseFile ? readRepoJsonFile(root, spec.caseFile, spec.id).dsl : spec.dsl)
    if (!program?.trim()) throw new Error(spec.id + ': missing program')
    if (spec.userEffects?.some(d => d.format !== 'noisemaker-portable-effect' || d.version !== 2)) {
        throw new Error(spec.id + ': missing native custom effect')
    }
    const dsl = migrate(program).source
    if (extractShadersPragma(dsl)) throw new Error(spec.id + ': no native program for this edition')
    // Keep missing dependencies visible to the resolver, which otherwise skips
    // names absent from the manifest.
    const missing = [...courses.offload, ...courses.retire].filter(id => !Object.hasOwn(manifest, id))
    const candidates = missing.length ? { ...manifest, ...Object.fromEntries(missing.map(id => [id, {}])) } : manifest
    const effects = [...new Set(extractEffectNamesFromDsl(dsl, candidates).map(effect => effect.effectId))]
    for (const id of effects) {
        // Offloaded classic programs are supplied by the pinned Hub catalog.
        if (courses.retire.includes(id) || !Object.hasOwn(manifest, id)) {
            throw new Error(spec.id + ': unresolved native dependency ' + id)
        }
    }
    if (!effects.length && !spec.userEffects?.length) throw new Error(spec.id + ': no native inputs')
    const expectedParticleEmitters = spec.expectedParticleEmitters
    if (spec.legacyStateSizeRefEdits?.length) {
        const emitters = findParticleEmitterSegments(parse(lex(dsl)))
        if (!emitters.length || emitters.length !== expectedParticleEmitters?.length ||
            emitters.some(({ writtenValue, isFunctionSource }, i) =>
                writtenValue !== expectedParticleEmitters[i].stateSize ||
                isFunctionSource !== (expectedParticleEmitters[i].isFunctionSource === true))) {
            throw new Error(spec.id + ': native emitter differs from the authored particle chain')
        }
    }
    return { id: spec.id, dsl, effects, expectedParticleEmitters, userEffects: spec.userEffects, resolution: spec.resolution,
        textureInputs: spec.textureInputs, meshInputs: spec.meshInputs, timeline: spec.timeline, settleMs: spec.settleMs,
        surface: spec.surface }
}

/**
 * Insert `shaders <version>` on its own line immediately after the `search`
 * directive, stripping any 2.x `migration <rev>` header line if present.
 */
export function injectShadersPragma(dsl, version = '1') {
    parseShadersPragma(version)
    if (typeof dsl !== 'string' || dsl.trim().length === 0 || dsl.includes('\0')) {
        throw new TypeError('injectShadersPragma requires a non-empty DSL string without NUL bytes')
    }
    const existing = extractShadersPragma(dsl)
    if (existing !== null) {
        if (existing === version) return dsl
        throw new Error(`DSL already declares shaders ${existing}, cannot inject shaders ${version}`)
    }
    const lines = dsl.split(/\r?\n/)
    const searchIdx = lines.findIndex((line) => /^\s*search\b/.test(line))
    if (searchIdx < 0) {
        throw new Error('Cannot inject shaders pragma: DSL has no search directive')
    }
    let insertAfter = searchIdx
    while (insertAfter + 1 < lines.length && /,\s*$/.test(lines[insertAfter].replace(/\/\/.*$/, '').trimEnd())) {
        insertAfter++
    }
    const out = []
    for (let i = 0; i < lines.length; i++) {
        if (i > insertAfter && /^\s*migration\s+\d+\s*;?\s*$/.test(lines[i])) {
            continue
        }
        out.push(lines[i])
        if (i === insertAfter) {
            out.push(`shaders ${version}`)
        }
    }
    const injected = out.join('\n')
    const parsed = extractShadersPragma(injected)
    if (parsed !== version) {
        throw new Error(`Injected shaders pragma mismatch: expected ${version}, parsed ${parsed}`)
    }
    return injected
}

const VALID_BACKENDS = new Set(['webgl2', 'webgpu'])
const UNIFORM_ALLOWED_KEYS = new Set(['id', 'reason', 'backend'])
const LEGACY_STATE_SIZE_REF_KEYS = new Set(['id', 'reason'])

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isRegularFile(targetPath) {
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

function isDirectory(targetPath) {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function isWithinDir(baseDir, targetPath) {
    const rel = path.relative(baseDir, targetPath)
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function readRepoJsonFile(resolvedRepoRoot, relativePath, label) {
    if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\0')) {
        throw new Error(`${label} must be a non-empty relative path without NUL bytes`)
    }
    if (path.isAbsolute(relativePath)) {
        throw new Error(`${label} must stay within repository root: ${relativePath}`)
    }
    if (relativePath.includes('\\')) {
        throw new Error(`${label} must use forward slashes without backslashes: ${relativePath}`)
    }
    const candidate = path.resolve(resolvedRepoRoot, relativePath)
    if (!isWithinDir(resolvedRepoRoot, candidate)) {
        throw new Error(`${label} escapes repository root: ${relativePath}`)
    }
    if (!isRegularFile(candidate)) {
        throw new Error(`${label} must be an existing regular file: ${relativePath}`)
    }
    const realTarget = fs.realpathSync(candidate)
    if (!isWithinDir(resolvedRepoRoot, realTarget)) {
        throw new Error(`${label} escapes repository root: ${relativePath}`)
    }
    return JSON.parse(fs.readFileSync(realTarget, 'utf8'))
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function ownArrayElements(arr) {
    if (!Array.isArray(arr)) return []
    const out = []
    for (let i = 0; i < arr.length; i++) {
        if (Object.hasOwn(arr, i)) out.push(arr[i])
    }
    return out
}

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

function formatEntry(entry) {
    try {
        const serialized = JSON.stringify(entry)
        if (serialized !== undefined) return serialized
    } catch {
        // Fall through to formatVal for BigInt, cyclic, or throwing values.
    }
    return formatVal(entry)
}

/**
 * Validate `legacyStateSizeRefIds` entries. Each entry must name a
 * demonstrated legacy 1.x `stateSize` overwrite case with a non-empty `reason`
 * so isolated 1.x references supply the matching explicit downstream
 * `stateSize` while keeping the authored emitter size and unmodified 2.x
 * `shaders 1` program intact.
 */
function parseValidBackends(rawBackends, label) {
    if (!Array.isArray(rawBackends)) {
        throw new Error(`${label} backends must be a non-empty array of valid backends`)
    }
    const backends = []
    const seen = new Set()
    for (const backend of rawBackends) {
        if (!VALID_BACKENDS.has(backend)) {
            throw new Error(`${label} has invalid backend "${formatVal(backend)}" (expected "webgl2" or "webgpu")`)
        }
        if (!seen.has(backend)) {
            seen.add(backend)
            backends.push(backend)
        }
    }
    if (backends.length === 0) {
        throw new Error(`${label} backends must be a non-empty array of valid backends`)
    }
    return backends
}

export function parseLegacyStateSizeRefEntries(rawEntries = []) {
    if (!Array.isArray(rawEntries)) {
        throw new Error('legacyStateSizeRefIds must be an array')
    }
    const entries = []
    const lookup = new Map()
    for (let i = 0; i < rawEntries.length; i++) {
        if (!Object.hasOwn(rawEntries, i)) {
            throw new Error('legacyStateSizeRefIds entry must be an object with id and reason (got undefined)')
        }
        const entry = rawEntries[i]
        if (!isPlainRecord(entry)) {
            throw new Error(`legacyStateSizeRefIds entry must be an object with id and reason (got ${formatEntry(entry)})`)
        }
        const id = ownProp(entry, 'id')
        const reason = ownProp(entry, 'reason')
        for (const key of Object.keys(entry)) {
            if (!LEGACY_STATE_SIZE_REF_KEYS.has(key)) {
                throw new Error(`Unknown key "${key}" in legacyStateSizeRefIds entry for ${formatVal(id ?? '<missing id>')}`)
            }
        }
        if (typeof id !== 'string' || id.trim().length === 0 || id.includes('\0')) {
            throw new Error('legacyStateSizeRefIds entry requires a non-empty string id without NUL bytes')
        }
        if (typeof reason !== 'string' || reason.trim().length === 0 || reason.includes('\0')) {
            throw new Error(`legacyStateSizeRefIds entry for ${id} requires a non-empty reason without NUL bytes`)
        }
        if (lookup.has(id)) {
            throw new Error(`Duplicate legacyStateSizeRefIds entry for ${id}`)
        }
        const normalized = { id, reason }
        entries.push(normalized)
        lookup.set(id, normalized)
    }
    return { entries, lookup }
}

/**
 * Validate `uniformAllowedIds` entries. Every entry must be an object with a
 * non-empty `id`, a non-empty `reason` explaining the measured reference frame,
 * and an optional `backend` (`'webgl2'` or `'webgpu'`) scoping the allowance
 * to a single backend. Bare string entries and empty reasons are refused.
 */
export function parseUniformAllowedEntries(rawEntries = []) {
    if (!Array.isArray(rawEntries)) {
        throw new Error('uniformAllowedIds must be an array')
    }
    const entries = []
    const lookup = new Map()
    for (let i = 0; i < rawEntries.length; i++) {
        if (!Object.hasOwn(rawEntries, i)) {
            throw new Error('uniformAllowedIds entry must be an object with id and reason (got undefined)')
        }
        const entry = rawEntries[i]
        if (!isPlainRecord(entry)) {
            throw new Error(`uniformAllowedIds entry must be an object with id and reason (got ${formatEntry(entry)})`)
        }
        const id = ownProp(entry, 'id')
        const reason = ownProp(entry, 'reason')
        const backend = ownProp(entry, 'backend')
        for (const key of Object.keys(entry)) {
            if (!UNIFORM_ALLOWED_KEYS.has(key)) {
                throw new Error(`Unknown key "${key}" in uniformAllowedIds entry for ${formatVal(id ?? '<missing id>')}`)
            }
        }
        if (typeof id !== 'string' || id.trim().length === 0 || id.includes('\0')) {
            throw new Error('uniformAllowedIds entry requires a non-empty string id without NUL bytes')
        }
        if (typeof reason !== 'string' || reason.trim().length === 0 || reason.includes('\0')) {
            throw new Error(`uniformAllowedIds entry for ${id} requires a non-empty reason without NUL bytes`)
        }
        if (backend !== undefined && !VALID_BACKENDS.has(backend)) {
            throw new Error(`uniformAllowedIds entry for ${id} has invalid backend "${formatVal(backend)}" (expected "webgl2" or "webgpu")`)
        }
        const key = `${id}::${backend ?? '*'}`
        if (lookup.has(key)) {
            throw new Error(`Duplicate uniformAllowedIds entry for ${id} (${backend ?? 'all backends'})`)
        }
        const normalized = {
            id,
            reason,
            ...(backend ? { backend } : {}),
        }
        entries.push(normalized)
        lookup.set(key, normalized)
    }
    return { entries, lookup }
}

/**
 * Whether `caseId` is explicitly allowed to match a uniform 1.x reference frame
 * on `backend` (`'webgl2'` or `'webgpu'`). Per-backend entries match only their
 * declared backend.
 */
export function isUniformAllowed(p3, caseId, backend = null) {
    if (typeof caseId !== 'string' || !caseId) return false
    const lookup = ownProp(p3, 'uniformAllowedLookup')
    if (!(lookup instanceof Map)) return false
    if (lookup.has(`${caseId}::*`)) return true
    if (typeof backend === 'string' && backend && lookup.has(`${caseId}::${backend}`)) return true
    return false
}

/**
 * Read `shaders/tests/fixtures/w25/p3-cases.json` and expand the full P3 case
 * list: all original 1.x regression corpus records (without `gamut`) with `shaders 1`,
 * plus the explicit `shaders 1.0`, `shaders 1.0.353`, and `shaders 1` + `gamut p3` cases.
 */
export function loadP3Cases(repoRoot = REPO_ROOT, manifestRel = P3_CASES_RELATIVE) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('loadP3Cases requires a non-empty repoRoot path without NUL bytes')
    }
    if (typeof manifestRel !== 'string' || !manifestRel.trim() || manifestRel.includes('\0')) {
        throw new TypeError('loadP3Cases requires a non-empty manifestRel path without NUL bytes')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`loadP3Cases repoRoot must be an existing directory: ${repoRoot}`)
    }
    const resolvedRepoRoot = fs.realpathSync(repoRoot)
    const config = readRepoJsonFile(resolvedRepoRoot, manifestRel, 'manifestRel')
    if (!isPlainRecord(config)) {
        throw new Error(`${manifestRel} must be a JSON object`)
    }
    const corpusPath = ownProp(config, 'corpusPath')
    if (typeof corpusPath !== 'string' || !corpusPath) {
        throw new Error(`${manifestRel} must declare a string corpusPath`)
    }
    const migratedOriginalsPath = ownProp(config, 'migratedOriginalsPath')
    if (typeof migratedOriginalsPath !== 'string' || !migratedOriginalsPath) {
        throw new Error(`${manifestRel} must declare a string migratedOriginalsPath`)
    }
    const corpus = readRepoJsonFile(resolvedRepoRoot, corpusPath, 'corpusPath')
    if (!isPlainRecord(corpus)) {
        throw new Error(`${corpusPath} must be a JSON object`)
    }
    const migratedDoc = readRepoJsonFile(resolvedRepoRoot, migratedOriginalsPath, 'migratedOriginalsPath')
    if (!isPlainRecord(migratedDoc)) {
        throw new Error(`${migratedOriginalsPath} must be a JSON object`)
    }

    const originalDslByFile = new Map()
    const migratedPrograms = ownProp(migratedDoc, 'programs')
    for (const entry of ownArrayElements(migratedPrograms)) {
        const file = ownProp(entry, 'file')
        const program = ownProp(entry, 'program')
        if (isPlainRecord(entry) && ownProp(entry, 'pointer') === '/dsl' && typeof file === 'string' && typeof program === 'string') {
            originalDslByFile.set(file, program)
        }
    }

    const rawCorpusGroups = ownProp(config, 'corpusGroups')
    if (rawCorpusGroups !== undefined && !Array.isArray(rawCorpusGroups)) {
        throw new Error(`corpusGroups must be an array in ${manifestRel}`)
    }
    const allowedGroups = new Set(rawCorpusGroups ? ownArrayElements(rawCorpusGroups) : ['parity', 'basics', 'classic', 'curated'])
    const rawWebgl2OnlyIds = ownProp(config, 'webgl2OnlyIds')
    if (rawWebgl2OnlyIds !== undefined && !Array.isArray(rawWebgl2OnlyIds)) {
        throw new Error(`webgl2OnlyIds must be an array in ${manifestRel}`)
    }
    const webgl2OnlySet = new Set(ownArrayElements(rawWebgl2OnlyIds))
    const rawOverrides = ownProp(config, 'originalDslOverrides')
    if (rawOverrides !== undefined && !isPlainRecord(rawOverrides)) {
        throw new Error(`originalDslOverrides must be an object in ${manifestRel}`)
    }
    const originalDslOverrides = rawOverrides ?? {}
    const {
        entries: legacyStateSizeRefEntries,
        lookup: legacyStateSizeRefLookup,
    } = parseLegacyStateSizeRefEntries(ownProp(config, 'legacyStateSizeRefIds') ?? [])
    const corpusCases = []

    const rawCorpusCases = ownProp(corpus, 'cases')
    if (!Array.isArray(rawCorpusCases)) {
        throw new Error(`${corpusPath} must declare a cases array`)
    }
    for (const entry of ownArrayElements(rawCorpusCases)) {
        if (!isPlainRecord(entry)) continue
        const entryId = ownProp(entry, 'id')
        const entryCase = ownProp(entry, 'case')
        if (typeof entryId !== 'string' || !entryId.trim()) continue
        const group = entryId.split('/')[0]
        if (!allowedGroups.has(group)) continue
        if (typeof entryCase !== 'string' || !entryCase.endsWith('.json')) continue
        const caseDoc = readRepoJsonFile(resolvedRepoRoot, entryCase, `case ${entryId}`)
        if (!isPlainRecord(caseDoc)) {
            throw new Error(`${entryCase} must be a JSON object`)
        }
        const originalDsl = (Object.hasOwn(originalDslOverrides, entryCase) ? originalDslOverrides[entryCase] : null)
            ?? originalDslByFile.get(entryCase)
            ?? ownProp(caseDoc, 'dsl')
        if (typeof originalDsl !== 'string') continue
        // P3 covers only programs without `gamut` (programs with `gamut` use the Display P3 present step).
        if (/^\s*gamut\b/m.test(originalDsl)) continue

        const entryRecord = ownProp(entry, 'record')
        const rawRenderSettings = ownProp(entryRecord, 'renderSettings')
        const renderSettings = isPlainRecord(rawRenderSettings) ? rawRenderSettings : {}
        const rawBackends = webgl2OnlySet.has(entryId)
            ? ['webgl2']
            : (ownProp(entry, 'backends') ?? ownProp(renderSettings, 'backends') ?? ownProp(caseDoc, 'backends') ?? ['webgl2', 'webgpu'])
        const backends = parseValidBackends(rawBackends, `case ${entryId}`)

        let referenceDsl = originalDsl
        let legacyStateSizeRefEdits = []
        let expectedParticleEmitters = null
        if (legacyStateSizeRefLookup.has(entryId)) {
            const rewritten = applyLegacy1xReferenceStateSize(originalDsl)
            if (rewritten.edits.length === 0) {
                throw new Error(`legacyStateSizeRefIds entry "${entryId}" has no clobbering downstream 1.x behavior to match`)
            }
            const refProblems = validateLegacy1xReferenceStateSize(originalDsl, rewritten.dsl)
            if (refProblems.length > 0) {
                throw new Error(`legacyStateSizeRefIds entry "${entryId}" failed reference validation: ${refProblems.join('; ')}`)
            }
            referenceDsl = rewritten.dsl
            legacyStateSizeRefEdits = rewritten.edits
            expectedParticleEmitters = rewritten.emitters
        }

        const renderTime = ownProp(renderSettings, 'time')
        const caseTime = ownProp(caseDoc, 'time')
        const settleMs = ownProp(renderSettings, 'settleMs')
        corpusCases.push({
            id: entryId,
            group,
            caseFile: entryCase,
            nativeDsl: ownProp(ownProp(config, 'nativePrograms'), entryId),
            pragmaVersion: '1',
            originalDsl,
            referenceDsl,
            legacyStateSizeRefEdits,
            expectedParticleEmitters,
            pragmaDsl: injectShadersPragma(originalDsl, '1'),
            effects: ownProp(caseDoc, 'effects') ?? ownProp(entryRecord, 'dependencies') ?? [],
            userEffects: ownProp(caseDoc, 'userEffects') ?? [],
            textureInputs: ownProp(caseDoc, 'textureInputs') ?? [],
            meshInputs: ownProp(caseDoc, 'meshInputs') ?? [],
            resolution: ownProp(renderSettings, 'resolution') ?? ownProp(caseDoc, 'resolution') ?? [64, 64],
            surface: ownProp(renderSettings, 'surface') ?? ownProp(caseDoc, 'surface') ?? 'o0',
            time: Number.isFinite(renderTime) ? renderTime : (Number.isFinite(caseTime) ? caseTime : 0),
            timeline: ownProp(renderSettings, 'timeline') ?? ownProp(caseDoc, 'timeline') ?? null,
            settleMs: Number.isFinite(settleMs) && settleMs >= 0 ? settleMs : 0,
            backends: [...backends],
            webgl2Only: backends.length === 1 && backends[0] === 'webgl2',
        })
    }

    const rawPinnedCases = ownProp(config, 'pinnedCases')
    if (rawPinnedCases !== undefined && !Array.isArray(rawPinnedCases)) {
        throw new Error(`pinnedCases must be an array in ${manifestRel}`)
    }
    const pinnedCases = ownArrayElements(rawPinnedCases).filter(isPlainRecord).map((entry) => {
        const entryId = ownProp(entry, 'id')
        const entryDsl = ownProp(entry, 'dsl')
        const entryPragma = ownProp(entry, 'pragmaVersion')
        const entryTime = ownProp(entry, 'time')
        const entrySettleMs = ownProp(entry, 'settleMs')
        const entryBackends = ownProp(entry, 'backends')
        const validatedBackends = entryBackends !== undefined
            ? parseValidBackends(entryBackends, `pinned case ${formatVal(entryId ?? '<unnamed>')}`)
            : undefined
        return {
            ...entry,
            ...(validatedBackends ? { backends: validatedBackends } : {}),
            ...(entryTime !== undefined ? { time: Number.isFinite(entryTime) ? entryTime : 0 } : {}),
            group: 'pinned',
            originalDsl: entryDsl,
            pragmaDsl: injectShadersPragma(entryDsl, entryPragma),
            userEffects: ownProp(entry, 'userEffects') ?? [],
            textureInputs: ownProp(entry, 'textureInputs') ?? [],
            meshInputs: ownProp(entry, 'meshInputs') ?? [],
            timeline: ownProp(entry, 'timeline') ?? null,
            settleMs: Number.isFinite(entrySettleMs) && entrySettleMs >= 0 ? entrySettleMs : 0,
            webgl2Only: Boolean(validatedBackends && validatedBackends.length === 1 && validatedBackends[0] === 'webgl2'),
        }
    })

    const { entries: uniformAllowedEntries, lookup: uniformAllowedLookup } = parseUniformAllowedEntries(ownProp(config, 'uniformAllowedIds') ?? [])
    const corpusIds = new Set(corpusCases.map((c) => c.id))
    for (const refEntry of legacyStateSizeRefEntries) {
        if (!corpusIds.has(refEntry.id)) {
            throw new Error(`Unknown legacyStateSizeRefIds entry "${refEntry.id}" in ${manifestRel}`)
        }
    }
    // Keep the recorded checkpoint intact. Some feedback loops need more
    // simulation steps before any color reaches the display range.
    const rawFeedbackFrames = ownProp(config, 'feedbackCaptureFrames')
    if (rawFeedbackFrames !== undefined && !isPlainRecord(rawFeedbackFrames)) {
        throw new Error(`feedbackCaptureFrames must be an object in ${manifestRel}`)
    }
    for (const [id, frame] of Object.entries(rawFeedbackFrames ?? {})) {
        const entry = corpusCases.find(c => c.id === id)
        const timeline = ownProp(entry, 'timeline')
        const frames = ownProp(timeline, 'frames')
        const last = Array.isArray(frames) && frames.length > 0 ? frames[frames.length - 1] : undefined
        const loopSeconds = ownProp(timeline, 'loopSeconds')
        if (!Number.isInteger(last) || last < 0 || !Number.isInteger(frame) || frame <= last || frame >= stepsPerLoop(loopSeconds)) {
            throw new Error(`Invalid feedback capture frame for "${id}" in ${manifestRel}`)
        }
        entry.feedbackTimeline = {
            frames: Array.from({ length: frame - last }, (_, i) => last + i + 1),
            loopSeconds,
        }
    }
    const rawPushSubsetIds = ownProp(config, 'pushSubsetIds')
    if (!Array.isArray(rawPushSubsetIds) || rawPushSubsetIds.length === 0) {
        throw new Error('p3-cases.json must declare a non-empty pushSubsetIds array')
    }
    const pushSubsetIds = []
    const pushSubsetSet = new Set()
    for (let i = 0; i < rawPushSubsetIds.length; i++) {
        const id = Object.hasOwn(rawPushSubsetIds, i) ? rawPushSubsetIds[i] : undefined
        if (typeof id !== 'string' || !corpusIds.has(id)) {
            throw new Error(`Unknown pushSubsetIds entry "${formatVal(id)}" in ${manifestRel}`)
        }
        if (pushSubsetSet.has(id)) {
            throw new Error(`Duplicate pushSubsetIds entry "${id}" in ${manifestRel}`)
        }
        pushSubsetIds.push(id)
        pushSubsetSet.add(id)
    }

    return {
        config,
        corpusCases,
        pinnedCases,
        gamutCase: ownProp(config, 'gamutCase'),
        acceptedDifferences: (() => {
            const rawAccepted = ownProp(config, 'acceptedDifferences')
            if (rawAccepted !== undefined && !Array.isArray(rawAccepted)) {
                throw new Error(`acceptedDifferences must be an array in ${manifestRel}`)
            }
            return new Map(ownArrayElements(rawAccepted).filter(isPlainRecord).map((d) => [ownProp(d, 'id'), d]))
        })(),
        uniformAllowedEntries,
        uniformAllowedLookup,
        uniformAllowedIds: new Set(uniformAllowedEntries.filter((e) => !e.backend).map((e) => e.id)),
        uniformAllowedReasons: new Map(uniformAllowedEntries.map((e) => [e.backend ? `${e.id}:${e.backend}` : e.id, e.reason])),
        legacyStateSizeRefEntries,
        legacyStateSizeRefLookup,
        pushSubsetIds: [...pushSubsetIds],
        pushSubsetSet,
    }
}

/**
 * Resolve a floating (`1`, `1.0`) or exact (`1.0.353`) 1.x CDN line ONCE via
 * `deployment-meta.json` so both the 1.x reference capture and the 2.x pragma
 * capture pin the exact same immutable release even if a 1.x publish occurs
 * mid-run.
 */
export async function resolveLineRelease(
    version,
    options = {},
) {
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('resolveLineRelease options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const origin = ownOr(opts, 'origin', DEFAULT_SHADERS_CDN_ORIGIN)
    const rawFetchImpl = ownProp(opts, 'fetchImpl')
    const fetchImpl = rawFetchImpl === undefined ? globalThis.fetch : rawFetchImpl
    if (typeof origin !== 'string' || !origin.trim() || origin.includes('\0')) {
        throw new TypeError('resolveLineRelease requires a non-empty string origin without NUL bytes')
    }
    if (/\s/.test(origin)) {
        throw new TypeError(`resolveLineRelease origin must not contain whitespace: ${origin}`)
    }
    let parsedOrigin
    try {
        parsedOrigin = new URL(origin)
    } catch {
        throw new TypeError(`resolveLineRelease origin must be a valid http(s) URL: ${origin}`)
    }
    if ((parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') || parsedOrigin.search || parsedOrigin.hash) {
        throw new TypeError(`resolveLineRelease origin must be an http(s) base URL without query or fragment: ${origin}`)
    }
    if (typeof fetchImpl !== 'function') {
        throw new TypeError('resolveLineRelease requires a fetch implementation function')
    }
    parseShadersPragma(version)
    const cleanOrigin = origin.replace(/\/+$/, '')
    const metaUrl = `${cleanOrigin}/${version}/deployment-meta.json`
    const res = await fetchImpl(metaUrl)
    if (!res || res.ok !== true) {
        throw new Error(`Failed to resolve 1.x release metadata from ${metaUrl}: HTTP ${formatVal(res?.status)}`)
    }
    if (typeof res.json !== 'function') {
        throw new Error(`Invalid deployment-meta.json response at ${metaUrl}: missing json()`)
    }
    const meta = await res.json()
    const resolvedVersion = ownProp(meta, 'version')
    if (!isPlainRecord(meta) || typeof resolvedVersion !== 'string' || !resolvedVersion) {
        throw new Error(`Invalid deployment-meta.json at ${metaUrl}: missing version`)
    }
    parseShadersPragma(resolvedVersion)
    const rawGitHash = ownProp(meta, 'git_hash')
    const gitHash = typeof rawGitHash === 'string' ? rawGitHash : null
    return {
        pragmaVersion: version,
        resolvedVersion,
        gitHash,
        metaUrl,
        pinnedBaseUrl: `${cleanOrigin}/${resolvedVersion}`,
    }
}

/**
 * Exact epsilon-0 RGBA8 frame comparison.
 * Rejects uninformative uniform pairs (reference frames containing only one
 * distinct RGBA value) unless `allowUniform: true` is explicitly set.
 */
function isByteBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

export function compareExactRgbaFrames(
    refBytes,
    candBytes,
    options = {},
) {
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('compareExactRgbaFrames options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const width = ownProp(opts, 'width')
    const height = ownProp(opts, 'height')
    const caseId = ownOr(opts, 'caseId', null)
    const acceptedDifferences = ownOr(opts, 'acceptedDifferences', null)
    const allowUniform = ownOr(opts, 'allowUniform', false)
    if (!isByteBuffer(refBytes) || !isByteBuffer(candBytes)) {
        throw new TypeError('compareExactRgbaFrames requires array or typed-array refBytes and candBytes')
    }
    if (
        (ArrayBuffer.isView(refBytes) && refBytes.buffer?.detached) ||
        (ArrayBuffer.isView(candBytes) && candBytes.buffer?.detached)
    ) {
        throw new TypeError('compareExactRgbaFrames buffers must not be detached')
    }
    if (typeof allowUniform !== 'boolean') {
        throw new TypeError('compareExactRgbaFrames allowUniform must be a boolean')
    }
    if (acceptedDifferences !== null && !(acceptedDifferences instanceof Map)) {
        throw new TypeError('compareExactRgbaFrames acceptedDifferences must be a Map or null')
    }
    if (caseId !== null && (typeof caseId !== 'string' || !caseId.trim() || caseId.includes('\0'))) {
        throw new TypeError('compareExactRgbaFrames caseId must be a non-empty string without NUL bytes, or null')
    }
    if (
        !Number.isSafeInteger(width) ||
        width < 1 ||
        !Number.isSafeInteger(height) ||
        height < 1 ||
        width > Math.floor(Number.MAX_SAFE_INTEGER / 4) ||
        height > Math.floor(Number.MAX_SAFE_INTEGER / (width * 4))
    ) {
        throw new Error(`Invalid frame dimensions: ${formatVal(width)}x${formatVal(height)}`)
    }
    if (refBytes.length !== candBytes.length) {
        throw new Error(`Frame byte length mismatch: ref=${refBytes.length} cand=${candBytes.length}`)
    }
    const expectedLen = width * height * 4
    if (refBytes.length !== expectedLen) {
        throw new Error(`Frame byte length ${refBytes.length} does not match ${width}x${height}x4=${expectedLen}`)
    }
    const refIsArray = Array.isArray(refBytes)
    const candIsArray = Array.isArray(candBytes)
    const rowStride = width * 4
    let diffPixels = 0
    let maxChannelDelta = 0
    let firstDiff = null
    let refUniform = true
    const r0 = refIsArray && !Object.hasOwn(refBytes, 0) ? undefined : refBytes[0]
    const g0 = refIsArray && !Object.hasOwn(refBytes, 1) ? undefined : refBytes[1]
    const b0 = refIsArray && !Object.hasOwn(refBytes, 2) ? undefined : refBytes[2]
    const a0 = refIsArray && !Object.hasOwn(refBytes, 3) ? undefined : refBytes[3]

    for (let y = 0; y < height; y++) {
        const row = y * rowStride
        for (let x = 0; x < width; x++) {
            const off = row + x * 4
            let pixelMax = 0
            for (let c = 0; c < 4; c++) {
                const idx = off + c
                if ((refIsArray && !Object.hasOwn(refBytes, idx)) || (candIsArray && !Object.hasOwn(candBytes, idx))) {
                    throw new Error(`Non-finite RGBA sample at offset ${idx}`)
                }
                const rv = refBytes[idx]
                const cv = candBytes[idx]
                if (!Number.isFinite(rv) || !Number.isFinite(cv)) {
                    throw new Error(`Non-finite RGBA sample at offset ${idx}`)
                }
                const delta = Math.abs(rv - cv)
                if (delta > pixelMax) pixelMax = delta
            }
            if (refUniform && (
                refBytes[off] !== r0 ||
                refBytes[off + 1] !== g0 ||
                refBytes[off + 2] !== b0 ||
                refBytes[off + 3] !== a0
            )) {
                refUniform = false
            }
            if (pixelMax > 0) {
                diffPixels++
                if (pixelMax > maxChannelDelta) maxChannelDelta = pixelMax
                if (!firstDiff) {
                    firstDiff = {
                        x,
                        y,
                        ref: [refBytes[off], refBytes[off + 1], refBytes[off + 2], refBytes[off + 3]],
                        cand: [candBytes[off], candBytes[off + 1], candBytes[off + 2], candBytes[off + 3]],
                    }
                }
            }
        }
    }

    const exact = diffPixels === 0
    const uniformRejected = refUniform && !allowUniform
    const accepted = !exact && !uniformRejected && caseId && acceptedDifferences instanceof Map && acceptedDifferences.has(caseId)
        ? acceptedDifferences.get(caseId)
        : null

    return {
        exact,
        refUniform,
        uniformRejected,
        passed: !uniformRejected && (exact || Boolean(accepted)),
        accepted,
        diffPixels,
        totalPixels: width * height,
        maxChannelDelta,
        firstDiff,
    }
}
