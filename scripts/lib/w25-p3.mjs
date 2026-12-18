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
import { stepsPerLoop } from '../../shaders/src/runtime/simulation-clock.js'

import {
    DEFAULT_SHADERS_CDN_ORIGIN,
    extractShadersPragma,
    parseShadersPragma,
} from '../../shaders/src/runtime/shaders-pragma.js'
import {
    applyLegacy1xReferenceStateSize,
    validateLegacy1xReferenceStateSize,
} from './legacy-statesize-ref.mjs'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const P3_CASES_RELATIVE = 'shaders/tests/fixtures/w25/p3-cases.json'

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

/**
 * Validate `legacyStateSizeRefIds` entries. Each entry must name a
 * demonstrated legacy 1.x `stateSize` overwrite case with a non-empty `reason`
 * so isolated 1.x references supply the matching explicit downstream
 * `stateSize` while keeping the authored emitter size and unmodified 2.x
 * `shaders 1` program intact.
 */
export function parseLegacyStateSizeRefEntries(rawEntries = []) {
    if (!Array.isArray(rawEntries)) {
        throw new Error('legacyStateSizeRefIds must be an array')
    }
    const entries = []
    const lookup = new Map()
    for (const entry of rawEntries) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error(`legacyStateSizeRefIds entry must be an object with id and reason (got ${JSON.stringify(entry)})`)
        }
        for (const key of Object.keys(entry)) {
            if (!LEGACY_STATE_SIZE_REF_KEYS.has(key)) {
                throw new Error(`Unknown key "${key}" in legacyStateSizeRefIds entry for ${entry.id ?? '<missing id>'}`)
            }
        }
        if (typeof entry.id !== 'string' || entry.id.trim().length === 0) {
            throw new Error('legacyStateSizeRefIds entry requires a non-empty string id')
        }
        if (typeof entry.reason !== 'string' || entry.reason.trim().length === 0) {
            throw new Error(`legacyStateSizeRefIds entry for ${entry.id} requires a non-empty reason`)
        }
        if (lookup.has(entry.id)) {
            throw new Error(`Duplicate legacyStateSizeRefIds entry for ${entry.id}`)
        }
        const normalized = { id: entry.id, reason: entry.reason }
        entries.push(normalized)
        lookup.set(entry.id, normalized)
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
    for (const entry of rawEntries) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error(`uniformAllowedIds entry must be an object with id and reason (got ${JSON.stringify(entry)})`)
        }
        for (const key of Object.keys(entry)) {
            if (!UNIFORM_ALLOWED_KEYS.has(key)) {
                throw new Error(`Unknown key "${key}" in uniformAllowedIds entry for ${entry.id ?? '<missing id>'}`)
            }
        }
        if (typeof entry.id !== 'string' || entry.id.trim().length === 0) {
            throw new Error('uniformAllowedIds entry requires a non-empty string id')
        }
        if (typeof entry.reason !== 'string' || entry.reason.trim().length === 0) {
            throw new Error(`uniformAllowedIds entry for ${entry.id} requires a non-empty reason`)
        }
        if (entry.backend !== undefined && !VALID_BACKENDS.has(entry.backend)) {
            throw new Error(`uniformAllowedIds entry for ${entry.id} has invalid backend "${entry.backend}" (expected "webgl2" or "webgpu")`)
        }
        const key = `${entry.id}::${entry.backend ?? '*'}`
        if (lookup.has(key)) {
            throw new Error(`Duplicate uniformAllowedIds entry for ${entry.id} (${entry.backend ?? 'all backends'})`)
        }
        const normalized = {
            id: entry.id,
            reason: entry.reason,
            ...(entry.backend ? { backend: entry.backend } : {}),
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
    const lookup = p3?.uniformAllowedLookup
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
    const config = JSON.parse(fs.readFileSync(path.join(repoRoot, manifestRel), 'utf8'))
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
        throw new Error(`${manifestRel} must be a JSON object`)
    }
    if (typeof config.corpusPath !== 'string' || !config.corpusPath) {
        throw new Error(`${manifestRel} must declare a string corpusPath`)
    }
    if (typeof config.migratedOriginalsPath !== 'string' || !config.migratedOriginalsPath) {
        throw new Error(`${manifestRel} must declare a string migratedOriginalsPath`)
    }
    const corpus = JSON.parse(fs.readFileSync(path.join(repoRoot, config.corpusPath), 'utf8'))
    if (!corpus || typeof corpus !== 'object' || Array.isArray(corpus)) {
        throw new Error(`${config.corpusPath} must be a JSON object`)
    }
    const migratedDoc = JSON.parse(fs.readFileSync(path.join(repoRoot, config.migratedOriginalsPath), 'utf8'))
    if (!migratedDoc || typeof migratedDoc !== 'object' || Array.isArray(migratedDoc)) {
        throw new Error(`${config.migratedOriginalsPath} must be a JSON object`)
    }

    const originalDslByFile = new Map()
    for (const entry of migratedDoc.programs || []) {
        if (entry.pointer === '/dsl' && typeof entry.file === 'string' && typeof entry.program === 'string') {
            originalDslByFile.set(entry.file, entry.program)
        }
    }

    const allowedGroups = new Set(config.corpusGroups || ['parity', 'basics', 'classic', 'curated'])
    const webgl2OnlySet = new Set(config.webgl2OnlyIds || [])
    const originalDslOverrides = config.originalDslOverrides || {}
    const {
        entries: legacyStateSizeRefEntries,
        lookup: legacyStateSizeRefLookup,
    } = parseLegacyStateSizeRefEntries(config.legacyStateSizeRefIds || [])
    const corpusCases = []

    for (const entry of corpus.cases || []) {
        const group = String(entry.id || '').split('/')[0]
        if (!allowedGroups.has(group)) continue
        if (!entry.case || !entry.case.endsWith('.json')) continue
        const caseFile = path.join(repoRoot, entry.case)
        const caseDoc = JSON.parse(fs.readFileSync(caseFile, 'utf8'))
        const originalDsl = (Object.hasOwn(originalDslOverrides, entry.case) ? originalDslOverrides[entry.case] : null)
            ?? originalDslByFile.get(entry.case)
            ?? caseDoc.dsl
        if (typeof originalDsl !== 'string') continue
        // P3 covers only programs without `gamut` (programs with `gamut` use the Display P3 present step).
        if (/^\s*gamut\b/m.test(originalDsl)) continue

        const renderSettings = entry.record?.renderSettings || {}
        const backends = webgl2OnlySet.has(entry.id)
            ? ['webgl2']
            : (entry.backends || renderSettings.backends || caseDoc.backends || ['webgl2', 'webgpu'])

        let referenceDsl = originalDsl
        let legacyStateSizeRefEdits = []
        let expectedParticleEmitters = null
        if (legacyStateSizeRefLookup.has(entry.id)) {
            const rewritten = applyLegacy1xReferenceStateSize(originalDsl)
            if (rewritten.edits.length === 0) {
                throw new Error(`legacyStateSizeRefIds entry "${entry.id}" has no clobbering downstream 1.x behavior to match`)
            }
            const refProblems = validateLegacy1xReferenceStateSize(originalDsl, rewritten.dsl)
            if (refProblems.length > 0) {
                throw new Error(`legacyStateSizeRefIds entry "${entry.id}" failed reference validation: ${refProblems.join('; ')}`)
            }
            referenceDsl = rewritten.dsl
            legacyStateSizeRefEdits = rewritten.edits
            expectedParticleEmitters = rewritten.emitters
        }

        corpusCases.push({
            id: entry.id,
            group,
            caseFile: entry.case,
            pragmaVersion: '1',
            originalDsl,
            referenceDsl,
            legacyStateSizeRefEdits,
            expectedParticleEmitters,
            pragmaDsl: injectShadersPragma(originalDsl, '1'),
            effects: caseDoc.effects || entry.record?.dependencies || [],
            userEffects: caseDoc.userEffects || [],
            textureInputs: caseDoc.textureInputs || [],
            meshInputs: caseDoc.meshInputs || [],
            resolution: renderSettings.resolution || caseDoc.resolution || [64, 64],
            surface: renderSettings.surface || caseDoc.surface || 'o0',
            time: typeof renderSettings.time === 'number' ? renderSettings.time : (typeof caseDoc.time === 'number' ? caseDoc.time : 0),
            timeline: renderSettings.timeline || caseDoc.timeline || null,
            settleMs: typeof renderSettings.settleMs === 'number' ? renderSettings.settleMs : 0,
            backends: [...backends],
            webgl2Only: backends.length === 1 && backends[0] === 'webgl2',
        })
    }

    const pinnedCases = (config.pinnedCases || []).map((entry) => ({
        ...entry,
        group: 'pinned',
        originalDsl: entry.dsl,
        pragmaDsl: injectShadersPragma(entry.dsl, entry.pragmaVersion),
        userEffects: entry.userEffects || [],
        textureInputs: entry.textureInputs || [],
        meshInputs: entry.meshInputs || [],
        timeline: entry.timeline || null,
        settleMs: typeof entry.settleMs === 'number' ? entry.settleMs : 0,
        webgl2Only: entry.backends?.length === 1 && entry.backends[0] === 'webgl2',
    }))

    const { entries: uniformAllowedEntries, lookup: uniformAllowedLookup } = parseUniformAllowedEntries(config.uniformAllowedIds || [])
    const corpusIds = new Set(corpusCases.map((c) => c.id))
    for (const refEntry of legacyStateSizeRefEntries) {
        if (!corpusIds.has(refEntry.id)) {
            throw new Error(`Unknown legacyStateSizeRefIds entry "${refEntry.id}" in ${manifestRel}`)
        }
    }
    // Keep the recorded checkpoint intact. Some feedback loops need more
    // simulation steps before any color reaches the display range.
    for (const [id, frame] of Object.entries(config.feedbackCaptureFrames || {})) {
        const entry = corpusCases.find(c => c.id === id)
        const last = entry?.timeline?.frames?.at(-1)
        const loopSeconds = entry?.timeline?.loopSeconds
        if (!Number.isInteger(last) || !Number.isInteger(frame) || frame <= last || frame >= stepsPerLoop(loopSeconds)) {
            throw new Error(`Invalid feedback capture frame for "${id}" in ${manifestRel}`)
        }
        entry.feedbackTimeline = {
            frames: Array.from({ length: frame - last }, (_, i) => last + i + 1),
            loopSeconds,
        }
    }
    const pushSubsetIds = config.pushSubsetIds || []
    if (!Array.isArray(pushSubsetIds) || pushSubsetIds.length === 0) {
        throw new Error('p3-cases.json must declare a non-empty pushSubsetIds array')
    }
    const pushSubsetSet = new Set()
    for (const id of pushSubsetIds) {
        if (typeof id !== 'string' || !corpusIds.has(id)) {
            throw new Error(`Unknown pushSubsetIds entry "${id}" in ${manifestRel}`)
        }
        if (pushSubsetSet.has(id)) {
            throw new Error(`Duplicate pushSubsetIds entry "${id}" in ${manifestRel}`)
        }
        pushSubsetSet.add(id)
    }

    return {
        config,
        corpusCases,
        pinnedCases,
        gamutCase: config.gamutCase,
        acceptedDifferences: new Map((config.acceptedDifferences || []).map((d) => [d.id, d])),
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
    const { origin = DEFAULT_SHADERS_CDN_ORIGIN, fetchImpl = globalThis.fetch } = options ?? {}
    if (typeof origin !== 'string' || !origin.trim() || origin.includes('\0')) {
        throw new TypeError('resolveLineRelease requires a non-empty string origin without NUL bytes')
    }
    if (typeof fetchImpl !== 'function') {
        throw new TypeError('resolveLineRelease requires a fetch implementation function')
    }
    parseShadersPragma(version)
    const cleanOrigin = origin.replace(/\/+$/, '')
    const metaUrl = `${cleanOrigin}/${version}/deployment-meta.json`
    const res = await fetchImpl(metaUrl)
    if (!res?.ok) {
        throw new Error(`Failed to resolve 1.x release metadata from ${metaUrl}: HTTP ${res?.status}`)
    }
    const meta = await res.json()
    if (!meta || typeof meta.version !== 'string' || !meta.version) {
        throw new Error(`Invalid deployment-meta.json at ${metaUrl}: missing version`)
    }
    const resolvedVersion = meta.version
    parseShadersPragma(resolvedVersion)
    const gitHash = typeof meta.git_hash === 'string' ? meta.git_hash : null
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
    return Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))
}

export function compareExactRgbaFrames(
    refBytes,
    candBytes,
    options = {},
) {
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('compareExactRgbaFrames options must be a plain object')
    }
    const { width, height, caseId = null, acceptedDifferences = null, allowUniform = false } = options ?? {}
    if (!isByteBuffer(refBytes) || !isByteBuffer(candBytes)) {
        throw new TypeError('compareExactRgbaFrames requires array or typed-array refBytes and candBytes')
    }
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
        throw new Error(`Invalid frame dimensions: ${width}x${height}`)
    }
    if (refBytes.length !== candBytes.length) {
        throw new Error(`Frame byte length mismatch: ref=${refBytes.length} cand=${candBytes.length}`)
    }
    const expectedLen = width * height * 4
    if (refBytes.length !== expectedLen) {
        throw new Error(`Frame byte length ${refBytes.length} does not match ${width}x${height}x4=${expectedLen}`)
    }
    const rowStride = width * 4
    let diffPixels = 0
    let maxChannelDelta = 0
    let firstDiff = null
    let refUniform = true
    const r0 = refBytes[0]
    const g0 = refBytes[1]
    const b0 = refBytes[2]
    const a0 = refBytes[3]

    for (let y = 0; y < height; y++) {
        const row = y * rowStride
        for (let x = 0; x < width; x++) {
            const off = row + x * 4
            if (refUniform && (
                refBytes[off] !== r0 ||
                refBytes[off + 1] !== g0 ||
                refBytes[off + 2] !== b0 ||
                refBytes[off + 3] !== a0
            )) {
                refUniform = false
            }
            let pixelMax = 0
            for (let c = 0; c < 4; c++) {
                const rv = refBytes[off + c]
                const cv = candBytes[off + c]
                if (!Number.isFinite(rv) || !Number.isFinite(cv)) {
                    throw new Error(`Non-finite RGBA sample at offset ${off + c}`)
                }
                const delta = Math.abs(rv - cv)
                if (delta > pixelMax) pixelMax = delta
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
