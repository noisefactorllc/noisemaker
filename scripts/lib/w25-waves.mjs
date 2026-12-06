import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import { readPortableCatalog, readShaderFiles } from './portable-catalog.mjs'
import {
    computeFileHash,
    computeParitySourceHash,
    effectDirectory,
    validateParityCase,
    validateWgslTextureBindings,
} from './shader-parity.mjs'
import { readNearParityPolicy, validateRecordedParityAttestation } from './shader-parity-near.mjs'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const W25_WAVES_RELATIVE = 'shaders/tests/fixtures/w25/waves.json'
export const BASELINE_RELATIVE = 'shaders/tests/fixtures/portable/catalog-baseline.json'
export const MANIFEST_RELATIVE = 'shaders/effects/manifest.json'

export const WAVE_ORDER = ['A', 'B', 'C', 'D', 'E']
export const THROUGH_VALUES = [null, 'F', 'A', 'B', 'C', 'D', 'E']

export const CAMERA_RENDERER_IDS = [
    'render/meshRender',
    'render/pointsBillboardRender',
    'render/pointsRender',
    'render/renderLandscape3d',
    'render/renderLit3d',
]

export const WAVE_A_IDS = [
    'filter/feedback',
    'filter/repeat',
    'points/physical',
    'synth/navierStokes',
    'synth/noise',
    'synth3d/heightmap3d',
]

export const WAVE_E_IDS = [
    'filter/fibers',
    'filter/scratches',
    'filter/strayHair',
]

export const D23_OUTCOMES = Object.freeze({
    portToCore: [
        'classicNoisedeck/cellRefract',
        'classicNoisedeck/coalesce',
        'classicNoisedeck/composite',
        'classicNoisedeck/kaleido',
        'classicNoisedeck/refract',
    ],
    merge: {
        'classicNoisedeck/cellNoise': 'synth/cell',
        'classicNoisedeck/noise': 'synth/noise',
        'classicNoisedeck/shapes': 'synth/shape',
    },
    offload: [
        'classicNoisedeck/bitEffects',
        'classicNoisedeck/colorLab',
        'classicNoisedeck/effects',
        'classicNoisedeck/fractal',
        'classicNoisedeck/glitch',
        'classicNoisedeck/lensDistortion',
        'classicNoisedeck/shapeMixer',
        'classicNoisedeck/shapes3d',
    ],
    retire: [
        'classicNoisedeck/caustic',
        'classicNoisedeck/moodscape',
        'classicNoisedeck/noise3d',
        'classicNoisedeck/splat',
    ],
})

const WAVE_B_NAMESPACES = new Set(['filter', 'mixer', 'synth'])
const WAVE_C_NAMESPACES = new Set(['filter3d', 'points', 'render', 'synth3d'])
// filter/pondRipples.ridges counts concentric rings, not ridged noise.
const NON_NOISE_RIDGE_EFFECTS = new Set(['filter/pondRipples'])
const INPUT_TEXTURE_TYPES = new Set(['surface', 'volume', 'geometry'])

const compareNames = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function sortedUnique(values) {
    return [...new Set(values)].sort(compareNames)
}

function stripShaderComments(source) {
    return String(source)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '')
}

function collectShaderTexts(shaders) {
    const texts = []
    for (const value of Object.values(shaders || {})) {
        if (typeof value === 'string') {
            texts.push(stripShaderComments(value))
        } else if (value && typeof value === 'object') {
            texts.push(...collectShaderTexts(value))
        }
    }
    return texts
}

function effectHoldsState(definition) {
    const textures = new Set(Object.keys(definition?.textures || {}))
    for (const name of textures) {
        if (name.startsWith('global_')) return true
    }
    const rawPasses = definition?.passes
    const passes = Array.isArray(rawPasses) ? rawPasses : Object.values(rawPasses || {})
    const written = new Set()
    for (const pass of passes) {
        for (const src of Object.values(pass?.inputs || {})) {
            if (typeof src !== 'string') continue
            if (src === 'selfTex' || src.startsWith('global_') || (textures.has(src) && !written.has(src))) {
                return true
            }
        }
        for (const dst of Object.values(pass?.outputs || {})) {
            if (typeof dst !== 'string') continue
            if (dst.startsWith('global_')) return true
            written.add(dst)
        }
    }
    return false
}

function hasFloatHash(code) {
    if (/\bfract\s*\(\s*sin\s*\(/.test(code)) return true
    if (/(?:\.1031\b|43758\.5453|12\.9898)/.test(code)) return true
    const patterns = [
        /\b(?:float|vec[234]|int|uint|uvec[234]|ivec[234])\s+(\w*(?:hash|rand|prng|pcg|jitter|whitenoise)\w*)\s*\(([^)]*)\)/gi,
        /\bfn\s+(\w*(?:hash|rand|prng|pcg|jitter|whitenoise)\w*)\s*\(([^)]*)\)/gi,
    ]
    for (const pattern of patterns) {
        let match
        while ((match = pattern.exec(code)) !== null) {
            if (/\b(?:float|f32|vec[234](?:f|<f32>)?)\b/.test(match[2])) {
                return true
            }
        }
    }
    return false
}

/**
 * Recompute W25's scope sets, D23 outcomes, and wave membership directly from
 * the 2.x JSON-sourced catalog and manifest.json.
 */
export async function computeW25ScopeAndWaves(repoRoot = REPO_ROOT) {
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, MANIFEST_RELATIVE), 'utf8'))
    const catalog = await readPortableCatalog({ root: repoRoot })
    const allIds = catalog.map((entry) => entry.effectId).sort(compareNames)
    const idSet = new Set(allIds)

    const noiseRange = []
    const looping = []
    const floatHashEffects = []
    const intParams = []
    const starters = []
    const inputTextureParams = []
    const particles = []
    const dropdownParams = []

    for (const entry of catalog) {
        const id = entry.effectId
        const def = entry.definition || {}
        const globals = def.globals || {}
        const dir = path.join(repoRoot, 'shaders/effects', id)
        const code = collectShaderTexts(readShaderFiles(dir)).join('\n')

        const hasNoiseRange = Object.keys(globals).some((key) => {
            const lower = key.toLowerCase()
            if (lower.includes('octave')) return true
            if (lower.includes('ridge') && !NON_NOISE_RIDGE_EFFECTS.has(id)) return true
            return false
        })
        if (hasNoiseRange) noiseRange.push(id)

        if (/\b(?:time|deltaTime)\b/.test(code) || effectHoldsState(def)) {
            looping.push(id)
        }

        if (hasFloatHash(code)) {
            floatHashEffects.push(id)
        }

        for (const param of Object.keys(globals).sort(compareNames)) {
            const spec = globals[param]
            if (!spec || typeof spec !== 'object') continue
            if (spec.type === 'int') {
                intParams.push({ effectId: id, param })
            }
            if (INPUT_TEXTURE_TYPES.has(spec.type)) {
                inputTextureParams.push({ effectId: id, param, type: spec.type })
            }
            if (spec.choices && typeof spec.choices === 'object') {
                const realChoices = Object.entries(spec.choices).filter(([, value]) => value !== null)
                if (realChoices.length > 8) {
                    dropdownParams.push({ effectId: id, param, choiceCount: realChoices.length })
                }
            }
        }

        if (manifest[id]?.starter === true) {
            starters.push(id)
        }

        if (
            id === 'render/pointsEmit' ||
            id.startsWith('points/') ||
            id === 'render/pointsRender' ||
            id === 'render/pointsBillboardRender'
        ) {
            particles.push(id)
        }
    }

    const sortParamList = (list) => list.sort((a, b) => compareNames(a.effectId, b.effectId) || compareNames(a.param, b.param))
    sortParamList(intParams)
    sortParamList(inputTextureParams)
    sortParamList(dropdownParams)

    const camera = CAMERA_RENDERER_IDS.filter((id) => idSet.has(id)).sort(compareNames)
    if (camera.length !== CAMERA_RENDERER_IDS.length) {
        const missing = CAMERA_RENDERER_IDS.filter((id) => !idSet.has(id))
        throw new Error(`Missing camera renderer(s) in catalog: ${missing.join(', ')}`)
    }

    const d23 = {
        portToCore: [...D23_OUTCOMES.portToCore].sort(compareNames),
        merge: Object.fromEntries(Object.entries(D23_OUTCOMES.merge).sort(([a], [b]) => compareNames(a, b))),
        offload: [...D23_OUTCOMES.offload].sort(compareNames),
        retire: [...D23_OUTCOMES.retire].sort(compareNames),
    }

    const excluded = new Set([
        ...Object.keys(d23.merge),
        ...d23.offload,
        ...d23.retire,
    ])
    const portToCoreSet = new Set(d23.portToCore)

    // Verify every classicNoisedeck effect in the catalog has an explicit D23 course.
    const classicIds = allIds.filter((id) => id.startsWith('classicNoisedeck/'))
    for (const id of classicIds) {
        if (!portToCoreSet.has(id) && !excluded.has(id)) {
            throw new Error(`classicNoisedeck effect lacks a D23 course: ${id}`)
        }
    }

    const waveASet = new Set(WAVE_A_IDS)
    const waveESet = new Set(WAVE_E_IDS)
    for (const id of [...waveASet, ...waveESet, ...portToCoreSet]) {
        if (!idSet.has(id)) {
            throw new Error(`Wave member missing from catalog: ${id}`)
        }
    }

    const waves = {
        A: [...WAVE_A_IDS].sort(compareNames),
        B: [],
        C: [],
        D: [...d23.portToCore].sort(compareNames),
        E: [...WAVE_E_IDS].sort(compareNames),
    }

    for (const id of allIds) {
        if (excluded.has(id) || waveASet.has(id) || portToCoreSet.has(id) || waveESet.has(id)) continue
        const namespace = id.split('/')[0]
        if (WAVE_B_NAMESPACES.has(namespace)) {
            waves.B.push(id)
        } else if (WAVE_C_NAMESPACES.has(namespace)) {
            waves.C.push(id)
        } else {
            throw new Error(`Catalog effect ${id} has no assigned wave namespace`)
        }
    }
    waves.B.sort(compareNames)
    waves.C.sort(compareNames)

    const integerMathEffects = sortedUnique([
        ...floatHashEffects,
        ...intParams.map((entry) => entry.effectId),
    ])

    return {
        scopeSets: {
            noiseRange: sortedUnique(noiseRange),
            looping: sortedUnique(looping),
            integerMath: {
                effects: integerMathEffects,
                floatHashEffects: sortedUnique(floatHashEffects),
                intParams,
            },
            coordinatesAndTiling: allIds,
            camera,
            starters: sortedUnique(starters),
            inputTextures: {
                effects: sortedUnique(inputTextureParams.map((entry) => entry.effectId)),
                params: inputTextureParams,
            },
            particles: sortedUnique(particles),
            dropdowns: {
                effects: sortedUnique(dropdownParams.map((entry) => entry.effectId)),
                params: dropdownParams,
            },
        },
        d23,
        waves,
    }
}

export function readW25Waves(repoRoot = REPO_ROOT, relativePath = W25_WAVES_RELATIVE) {
    const full = path.join(repoRoot, relativePath)
    if (!fs.existsSync(full)) return null
    return JSON.parse(fs.readFileSync(full, 'utf8'))
}

export function readW25AwaitingSet(repoRoot = REPO_ROOT, relativePath = W25_WAVES_RELATIVE) {
    const waveFile = readW25Waves(repoRoot, relativePath)
    return new Set(Array.isArray(waveFile?.awaiting) ? waveFile.awaiting : [])
}

export function finishedWavesFor(through) {
    if (through === null || through === undefined || through === 'F') return []
    const index = WAVE_ORDER.indexOf(through)
    if (index === -1) return []
    return WAVE_ORDER.slice(0, index + 1)
}

/**
 * Resolve any shared shader files included by an effect's GLSL/WGSL sources.
 * Supports `#include "..."` directives (relative to the shader file or repo root).
 */
export function effectSharedShaderFiles(repoRoot, effectId) {
    const dir = path.join(repoRoot, 'shaders/effects', effectId)
    if (!fs.existsSync(dir)) return []
    const shared = new Set()
    const visited = new Set()
    const queue = []

    for (const sub of ['glsl', 'wgsl']) {
        const folder = path.join(dir, sub)
        if (!fs.existsSync(folder)) continue
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            if (entry.isFile()) queue.push(path.join(folder, entry.name))
        }
    }

    const effectPrefix = `shaders/effects/${effectId}/`
    while (queue.length > 0) {
        const current = queue.pop()
        if (visited.has(current) || !fs.existsSync(current)) continue
        visited.add(current)
        const text = stripShaderComments(fs.readFileSync(current, 'utf8'))
        const includeRe = /#include\s+["<]([^">]+)[">]/g
        let match
        while ((match = includeRe.exec(text)) !== null) {
            const target = match[1].trim()
            const candidates = [
                path.resolve(path.dirname(current), target),
                path.resolve(repoRoot, target),
                path.resolve(repoRoot, 'shaders/effects', target),
                path.resolve(repoRoot, 'shaders/src', target),
            ]
            for (const candidate of candidates) {
                if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue
                const rel = path.relative(repoRoot, candidate).split(path.sep).join('/')
                if (rel.startsWith('..')) continue
                if (!rel.startsWith(effectPrefix)) shared.add(rel)
                queue.push(candidate)
                break
            }
        }
    }
    return [...shared].sort(compareNames)
}

function runGit(repoRoot, args, { allowFailure = false } = {}) {
    const result = spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8' })
    if (!allowFailure && result.status !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
    }
    return result
}

/**
 * Find the last boundary commit that changed `"through"` in the wave file.
 * When `ref` is HEAD and HEAD itself changed `"through"`, `priorToRef` can be
 * passed as `'HEAD^'` to inspect the previous boundary commit.
 */
export function findLastBoundaryCommit(repoRoot, waveRelativePath = W25_WAVES_RELATIVE, ref = 'HEAD') {
    const result = runGit(
        repoRoot,
        ['log', '-1', '--format=%H', '-G"through"', ref, '--', waveRelativePath],
        { allowFailure: true },
    )
    if (result.status !== 0) return null
    const sha = result.stdout.trim()
    return /^[0-9a-f]{40}$/.test(sha) ? sha : null
}

function readJsonAtCommit(repoRoot, sha, relativePath) {
    const result = runGit(repoRoot, ['show', `${sha}:${relativePath}`], { allowFailure: true })
    if (result.status !== 0) return null
    return JSON.parse(result.stdout)
}

function isCommitAncestor(repoRoot, ancestor, descendant) {
    if (!/^[0-9a-f]{40}$/.test(ancestor || '')) return false
    return runGit(repoRoot, ['merge-base', '--is-ancestor', ancestor, descendant], { allowFailure: true }).status === 0
}

/**
 * Evaluate Section 5 check failures against the wave file's expected-failure sets.
 * Fails on any failing ID that is not in that check's expected-failure set.
 */
export function evaluateCheckResults(waveFile, checkFailures = {}) {
    const problems = []
    const expectedMap = waveFile?.expectedFailures || {}
    for (const [checkName, failingIds] of Object.entries(checkFailures || {})) {
        const expected = new Set(Array.isArray(expectedMap[checkName]) ? expectedMap[checkName] : [])
        for (const id of failingIds || []) {
            if (!expected.has(id)) {
                problems.push(`${checkName}: ${id} failed and is not in expectedFailures.${checkName}`)
            }
        }
    }
    return problems
}

/**
 * Validate the W25 wave file and ratchet invariants.
 *
 * Returns a list of problem strings (empty when valid).
 */
export async function validateW25Ratchet(repoRoot = REPO_ROOT, {
    waveRelativePath = W25_WAVES_RELATIVE,
    baselineRelativePath = BASELINE_RELATIVE,
    waveFile: waveFileOverride = null,
    checkFailures = {},
    skipScopeCheck = false,
    mainRef = 'origin/main',
} = {}) {
    const problems = []
    const waveFile = waveFileOverride ?? readW25Waves(repoRoot, waveRelativePath)
    if (!waveFile || typeof waveFile !== 'object') {
        return [`W25 wave file is missing or invalid: ${waveRelativePath}`]
    }

    if (!THROUGH_VALUES.includes(waveFile.through)) {
        problems.push(`through must be one of ${JSON.stringify(THROUGH_VALUES)}, got ${JSON.stringify(waveFile.through)}`)
    }

    if (!Array.isArray(waveFile.awaiting)) {
        problems.push('awaiting must be an array of effect IDs')
    }

    if (!waveFile.expectedFailures || typeof waveFile.expectedFailures !== 'object' || Array.isArray(waveFile.expectedFailures)) {
        problems.push('expectedFailures must be an object mapping check names to ID arrays')
    }

    // 0. Scope sets, D23 outcomes, and waves match live 2.x sources.
    if (!skipScopeCheck) {
        const computed = await computeW25ScopeAndWaves(repoRoot)
        if (!isDeepStrictEqual(waveFile.scopeSets, computed.scopeSets)) {
            problems.push('scopeSets differs from recomputed 2.x sources (run node shaders/scripts/generate-w25-waves.mjs --write)')
        }
        if (!isDeepStrictEqual(waveFile.d23, computed.d23)) {
            problems.push('d23 differs from recorded D23 courses')
        }
        if (!isDeepStrictEqual(waveFile.waves, computed.waves)) {
            problems.push('waves membership differs from recomputed scope sets and D23 exclusions')
        }
    }

    // 1. Check failures outside expectedFailures.
    problems.push(...evaluateCheckResults(waveFile, checkFailures))

    // 4. Finished waves cannot have IDs in expectedFailures or awaiting.
    const finished = finishedWavesFor(waveFile.through)
    const finishedIds = new Set()
    for (const wave of finished) {
        for (const id of waveFile.waves?.[wave] || []) finishedIds.add(id)
    }
    const awaiting = Array.isArray(waveFile.awaiting) ? waveFile.awaiting : []
    for (const id of awaiting) {
        if (finishedIds.has(id)) {
            problems.push(`awaiting contains ${id}, which belongs to a finished wave (through=${waveFile.through})`)
        }
    }
    for (const [checkName, ids] of Object.entries(waveFile.expectedFailures || {})) {
        if (!Array.isArray(ids)) {
            problems.push(`expectedFailures.${checkName} must be an array`)
            continue
        }
        for (const id of ids) {
            if (finishedIds.has(id)) {
                problems.push(`expectedFailures.${checkName} contains ${id}, which belongs to a finished wave (through=${waveFile.through})`)
            }
        }
    }

    // Git-backed boundary checks (2 & 3).
    const hasGit = runGit(repoRoot, ['rev-parse', '--git-dir'], { allowFailure: true }).status === 0
    const headSha = hasGit ? runGit(repoRoot, ['rev-parse', 'HEAD'], { allowFailure: true }).stdout.trim() : null
    if (hasGit && headSha) {
        const lastBoundary = findLastBoundaryCommit(repoRoot, waveRelativePath, 'HEAD')
        let referenceBoundary = lastBoundary
        let isBoundaryCommit = false
        if (lastBoundary === headSha) {
            // Check whether HEAD itself changed "through" compared to its first parent.
            const prevBoundary = findLastBoundaryCommit(repoRoot, waveRelativePath, 'HEAD^')
            if (prevBoundary) {
                referenceBoundary = prevBoundary
                isBoundaryCommit = true
            }
        }
        // Check if working tree itself changed "through" compared to lastBoundary.
        const boundaryDoc = referenceBoundary ? readJsonAtCommit(repoRoot, referenceBoundary, waveRelativePath) : null
        if (boundaryDoc && boundaryDoc.through !== waveFile.through) {
            isBoundaryCommit = true
        }

        // 2. Ratchet monotonicity: expectedFailures may not grow since last boundary,
        //    except for brand-new check sets or a boundary/merge commit adding an ID
        //    from main with its explainedDifferences entry.
        if (boundaryDoc && boundaryDoc.expectedFailures) {
            const parents = runGit(repoRoot, ['rev-list', '--parents', '-n', '1', 'HEAD'], { allowFailure: true })
                .stdout.trim().split(/\s+/).slice(1)
            const isMergeCommit = parents.length > 1
            const baselinePath = path.join(repoRoot, baselineRelativePath)
            const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : null
            const explainedAdditions = new Map()
            for (const entry of baseline?.explainedDifferences || []) {
                if (entry?.change === 'added' && typeof entry.effectId === 'string') {
                    explainedAdditions.set(entry.effectId, entry)
                }
            }
            const hasMainRef = runGit(repoRoot, ['rev-parse', '--verify', mainRef], { allowFailure: true }).status === 0

            for (const [checkName, currentIds] of Object.entries(waveFile.expectedFailures || {})) {
                if (!Array.isArray(currentIds)) continue
                if (!Object.prototype.hasOwnProperty.call(boundaryDoc.expectedFailures, checkName)) {
                    // Exempt: a check set that did not exist at the last boundary.
                    continue
                }
                const boundarySet = new Set(boundaryDoc.expectedFailures[checkName] || [])
                for (const id of currentIds) {
                    if (boundarySet.has(id)) continue
                    const explained = explainedAdditions.get(id)
                    const fromMain = explained && (
                        hasMainRef
                            ? isCommitAncestor(repoRoot, explained.commit, mainRef)
                            : (isMergeCommit && parents.slice(1).some((p) => isCommitAncestor(repoRoot, explained.commit, p)))
                    )
                    if (!((isBoundaryCommit || isMergeCommit) && fromMain)) {
                        problems.push(
                            `expectedFailures.${checkName} added ${id}, which was not in that set at boundary ${referenceBoundary.slice(0, 8)}`,
                        )
                    }
                }
            }
        }

        // 3. Awaiting-set provenance: every awaiting ID must have a changed file in
        //    shaders/effects/<id>/ or one of its included shared shader files since lastBoundary.
        const diffBase = lastBoundary
        if (awaiting.length > 0) {
            if (!diffBase) {
                problems.push('awaiting is non-empty but no boundary commit ("through") exists in git history')
            } else {
                for (const id of awaiting) {
                    const trackedPaths = [`shaders/effects/${id}/`, ...effectSharedShaderFiles(repoRoot, id)]
                    const committedDiff = runGit(
                        repoRoot,
                        ['diff', '--name-only', `${diffBase}..HEAD`, '--', ...trackedPaths],
                        { allowFailure: true },
                    ).stdout.trim()
                    const workingDiff = runGit(
                        repoRoot,
                        ['diff', '--name-only', diffBase, '--', ...trackedPaths],
                        { allowFailure: true },
                    ).stdout.trim()
                    const untracked = runGit(
                        repoRoot,
                        ['ls-files', '--others', '--exclude-standard', '--', ...trackedPaths],
                        { allowFailure: true },
                    ).stdout.trim()
                    if (!committedDiff && !workingDiff && !untracked) {
                        problems.push(
                            `awaiting contains ${id}, but none of its files or shared shader includes changed since boundary ${diffBase.slice(0, 8)}`,
                        )
                    }
                }
            }
        }
    }

    return problems
}

/**
 * Replacement verification for an effect ID in W25's awaiting set.
 * Runs the effect's parity attestation check and checks its Section 5 ratchet
 * compliance. Reports explicit pass or fail; never skips.
 */
export async function verifyAwaitingReplacement(repoRoot, effectId, {
    waveRelativePath = W25_WAVES_RELATIVE,
    waveFile: waveFileOverride = null,
    checkFailures = {},
} = {}) {
    const errors = []
    const dir = effectDirectory(repoRoot, effectId)
    const casePath = path.join(dir, 'parity-case.json')
    const attestationPath = path.join(dir, 'parity-attestation.json')

    if (!fs.existsSync(casePath)) {
        errors.push(`missing parity-case.json for awaiting effect ${effectId}`)
    }
    if (!fs.existsSync(attestationPath)) {
        errors.push(`missing parity-attestation.json for awaiting effect ${effectId}`)
    }

    if (errors.length === 0) {
        try {
            const parityCase = JSON.parse(fs.readFileSync(casePath, 'utf8'))
            const attestation = JSON.parse(fs.readFileSync(attestationPath, 'utf8'))
            const caseErrors = validateParityCase(parityCase, effectId)
            if (caseErrors.length > 0) {
                errors.push(...caseErrors)
            } else {
                const sourceHash = computeParitySourceHash(repoRoot, parityCase)
                const nearPolicy = readNearParityPolicy(repoRoot, effectId, parityCase)
                const attestationErrors = validateRecordedParityAttestation(attestation, {
                    effectId,
                    sourceHash,
                    caseHash: computeFileHash(casePath),
                    resolution: parityCase.resolution,
                    epsilon: parityCase.epsilon,
                    requireColorVariation: parityCase.requireColorVariation === true,
                    timeline: parityCase.timeline,
                    control: parityCase.control,
                    parityCase,
                }, nearPolicy)
                errors.push(...attestationErrors)
                const definitionPath = path.join(dir, 'definition.js')
                if (fs.existsSync(definitionPath)) {
                    const definitionUrl = pathToFileURL(definitionPath)
                    definitionUrl.searchParams.set('awaitingSource', sourceHash)
                    const definition = (await import(definitionUrl.href)).default
                    errors.push(...validateWgslTextureBindings(repoRoot, effectId, definition))
                }
            }
        } catch (error) {
            errors.push(error?.message || String(error))
        }
    }

    const waveFile = waveFileOverride ?? readW25Waves(repoRoot, waveRelativePath)
    if (waveFile) {
        const finished = finishedWavesFor(waveFile.through)
        const finishedIds = new Set(finished.flatMap((wave) => waveFile.waves?.[wave] || []))
        if (finishedIds.has(effectId)) {
            errors.push(`${effectId} belongs to a finished wave (through=${waveFile.through}) and cannot use awaiting replacement`)
        }
        const filteredFailures = {}
        for (const [checkName, failingIds] of Object.entries(checkFailures || {})) {
            if ((failingIds || []).includes(effectId)) filteredFailures[checkName] = [effectId]
        }
        errors.push(...evaluateCheckResults(waveFile, filteredFailures))
    }

    return { ok: errors.length === 0, errors }
}

/**
 * Convenience helper: returns git diff --name-only for a single effect since boundary.
 */
export function changedEffectPathsSince(repoRoot, boundary, effectId) {
    const trackedPaths = [`shaders/effects/${effectId}/`, ...effectSharedShaderFiles(repoRoot, effectId)]
    return execFileSync('git', ['-C', repoRoot, 'diff', '--name-only', `${boundary}..HEAD`, '--', ...trackedPaths], {
        encoding: 'utf8',
    }).split('\n').filter(Boolean)
}
