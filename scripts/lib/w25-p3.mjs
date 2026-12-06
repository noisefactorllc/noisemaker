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

import {
    DEFAULT_SHADERS_CDN_ORIGIN,
    extractShadersPragma,
    parseShadersPragma,
} from '../../shaders/src/runtime/shaders-pragma.js'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const P3_CASES_RELATIVE = 'shaders/tests/fixtures/w25/p3-cases.json'

/**
 * Insert `shaders <version>` on its own line immediately after the `search`
 * directive, stripping any 2.x `migration <rev>` header line if present.
 */
export function injectShadersPragma(dsl, version = '1') {
    parseShadersPragma(version)
    if (typeof dsl !== 'string' || dsl.trim().length === 0) {
        throw new Error('injectShadersPragma requires a non-empty DSL string')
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
    const out = []
    for (let i = 0; i < lines.length; i++) {
        if (i > searchIdx && /^\s*migration\s+\d+\s*;?\s*$/.test(lines[i])) {
            continue
        }
        out.push(lines[i])
        if (i === searchIdx) {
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

/**
 * Read `shaders/tests/fixtures/w25/p3-cases.json` and expand the full P3 case
 * list: all original 1.x regression corpus records (without `gamut`) with `shaders 1`,
 * plus the explicit `shaders 1.0`, `shaders 1.0.353`, and `shaders 1` + `gamut p3` cases.
 */
export function loadP3Cases(repoRoot = REPO_ROOT, manifestRel = P3_CASES_RELATIVE) {
    const config = JSON.parse(fs.readFileSync(path.join(repoRoot, manifestRel), 'utf8'))
    const corpus = JSON.parse(fs.readFileSync(path.join(repoRoot, config.corpusPath), 'utf8'))
    const migratedDoc = JSON.parse(fs.readFileSync(path.join(repoRoot, config.migratedOriginalsPath), 'utf8'))

    const originalDslByFile = new Map()
    for (const entry of migratedDoc.programs || []) {
        if (entry.pointer === '/dsl' && typeof entry.file === 'string' && typeof entry.program === 'string') {
            originalDslByFile.set(entry.file, entry.program)
        }
    }

    const allowedGroups = new Set(config.corpusGroups || ['parity', 'basics', 'classic', 'curated'])
    const webgl2OnlySet = new Set(config.webgl2OnlyIds || [])
    const originalDslOverrides = config.originalDslOverrides || {}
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

        corpusCases.push({
            id: entry.id,
            group,
            caseFile: entry.case,
            pragmaVersion: '1',
            originalDsl,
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

    return {
        config,
        corpusCases,
        pinnedCases,
        gamutCase: config.gamutCase,
        acceptedDifferences: new Map((config.acceptedDifferences || []).map((d) => [d.id, d])),
        uniformAllowedIds: new Set((config.uniformAllowedIds || []).map((entry) => (typeof entry === 'string' ? entry : entry.id))),
        uniformAllowedReasons: new Map((config.uniformAllowedIds || [])
            .filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string')
            .map((entry) => [entry.id, entry.reason || ''])),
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
    { origin = DEFAULT_SHADERS_CDN_ORIGIN, fetchImpl = globalThis.fetch } = {},
) {
    parseShadersPragma(version)
    const cleanOrigin = origin.replace(/\/+$/, '')
    const metaUrl = `${cleanOrigin}/${version}/deployment-meta.json`
    const res = await fetchImpl(metaUrl)
    if (!res.ok) {
        throw new Error(`Failed to resolve 1.x release metadata from ${metaUrl}: HTTP ${res.status}`)
    }
    const meta = await res.json()
    if (!meta || typeof meta.version !== 'string' || !meta.version) {
        throw new Error(`Invalid deployment-meta.json at ${metaUrl}: missing version`)
    }
    const resolvedVersion = meta.version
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
export function compareExactRgbaFrames(
    refBytes,
    candBytes,
    { width, height, caseId = null, acceptedDifferences = null, allowUniform = false } = {},
) {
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
                const delta = Math.abs(refBytes[off + c] - candBytes[off + c])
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
