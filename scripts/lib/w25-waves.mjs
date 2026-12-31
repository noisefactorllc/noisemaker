import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import {
    baselineExportShapes,
    generateWrapper,
    readDefinitionJson,
    readPortableCatalog,
} from './portable-catalog.mjs'
import { assertDirectoryPath, hashGitBlobEntry, resolveEffectsRootOptions } from './effects-tree.mjs'
import { WebGPUBackend } from '../../shaders/src/runtime/backends/webgpu.js'
import { stdEnums } from '../../shaders/src/lang/std_enums.js'
import {
    computeFileHash,
    computeParitySourceHash,
    validateParityCase,
} from './shader-parity.mjs'
import {
    paritySourceFiles as explicitParitySources,
    effectDirectory,
    validateWgslTextureBindings,
} from './shader-parity-attestation.mjs'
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
    'filter/grade',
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

export const CLASSIC_NOISEDECK_COURSES = Object.freeze({
    portToCore: [
        'filter/cellRefract',
        'filter/kaleido',
        'filter/refract',
        'mixer/coalesce',
        'mixer/composite',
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

const WAVE_B_NAMESPACES = new Set(['abstract', 'clouds', 'filter', 'fractals', 'materials', 'mixer', 'nano', 'retro', 'scenery', 'synth', 'tiles', 'vj', 'wacky'])
const WAVE_C_NAMESPACES = new Set(['filter3d', 'flows', 'points', 'render', 'synth3d'])
// filter/pondRipples.ridges counts concentric rings, not ridged noise.
const NON_NOISE_RIDGE_EFFECTS = new Set(['filter/pondRipples'])
const INPUT_TEXTURE_TYPES = new Set(['surface', 'volume', 'geometry'])

const compareNames = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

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

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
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

function formatJsonVal(value) {
    try {
        const serialized = JSON.stringify(value)
        if (serialized !== undefined) return serialized
    } catch {
        // Fall through to formatVal for BigInt, cyclic, or throwing values.
    }
    return formatVal(value)
}

function ownArrayElements(arr) {
    if (!Array.isArray(arr)) return []
    const out = []
    for (let i = 0; i < arr.length; i += 1) {
        if (Object.hasOwn(arr, i)) out.push(arr[i])
    }
    return out
}

function sortedUnique(values) {
    return [...new Set(values)].sort(compareNames)
}

export function stripShaderComments(source) {
    return WebGPUBackend.prototype.stripWGSLComments(String(source))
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

export function effectHoldsState(definition) {
    const rawTextures = ownProp(definition, 'textures')
    const textures = new Set(isPlainRecord(rawTextures) ? Object.keys(rawTextures) : [])
    for (const name of textures) {
        if (name.startsWith('global_')) return true
    }
    const rawPasses = ownProp(definition, 'passes')
    const passes = Array.isArray(rawPasses)
        ? ownArrayElements(rawPasses)
        : (isPlainRecord(rawPasses) ? Object.values(rawPasses) : [])
    const written = new Set()
    for (const pass of passes) {
        const inputs = ownProp(pass, 'inputs')
        for (const src of isPlainRecord(inputs) ? Object.values(inputs) : []) {
            if (typeof src !== 'string') continue
            if (src === 'selfTex' || src.startsWith('global_') || (textures.has(src) && !written.has(src))) {
                return true
            }
        }
        for (const outputs of [ownProp(pass, 'outputs'), ownProp(pass, 'storageTextures')]) {
            if (!isPlainRecord(outputs)) continue
            for (const dst of Object.values(outputs)) {
                if (typeof dst !== 'string') continue
                if (dst.startsWith('global_')) return true
                written.add(dst)
            }
        }
    }
    return false
}

export function hasFloatHash(code) {
    if (typeof code !== 'string' || !code) return false
    const stripped = stripShaderComments(code)
    if (/\bfract\s*\(\s*(?:[-+]\s*|abs\s*\(\s*)?sin\s*\(/.test(stripped)) return true
    if (/(?:\.1031\b|43758\.5453|12\.9898)/.test(stripped)) return true
    const patterns = [
        /\b(?:float|vec[234]|int|uint|uvec[234]|ivec[234])\s+(\w*(?:hash|rand|prng|pcg|jitter|whitenoise)\w*)\s*\(([^)]*)\)/gi,
        /\bfn\s+(\w*(?:hash|rand|prng|pcg|jitter|whitenoise)\w*)\s*\(((?:[^()]|\([^()]*\))*)\)/gi,
    ]
    const floatArgPattern = /\b(?:float\b|f32\b|vec[234]f\b|vec[234]\s*<\s*f32\s*>|vec[234]\b(?!\s*<))/
    for (const pattern of patterns) {
        let match
        while ((match = pattern.exec(stripped)) !== null) {
            if (floatArgPattern.test(match[2])) {
                return true
            }
        }
    }
    return false
}

export function readsTimeUniform(code) {
    if (typeof code !== 'string' || !code) return false
    const stripped = stripShaderComments(code)
        // GLSL uniform declarations (e.g. uniform float time;).
        .replace(/\buniform\s+(?:(?:lowp|mediump|highp)\s+)?(?:float|int|uint)\s+\w+(?:\s*,\s*\w+)*\s*;/g, '')
        // WGSL uniform variable declarations (e.g. var<uniform> time: f32;).
        .replace(/\bvar\s*<[^>]+>\s*(?:time|deltaTime)\s*:\s*[^;]+;/g, '')
        // WGSL struct field declarations (e.g. time: f32, or deltaTime: f32).
        .replace(/\b(?:time|deltaTime)\s*:\s*(?:f32|i32|u32)\b(?:\s*,)?/g, '')
        // GLSL UBO / struct field declarations (e.g. float time;).
        .replace(/^\s*(?:(?:lowp|mediump|highp)\s+)?(?:float|int|uint)\s+(?:time|deltaTime)\s*;\s*$/gm, '')
    return /\b(?:time|deltaTime)\b/.test(stripped)
}

function resolveStdEnumKeys(enumPath) {
    if (typeof enumPath !== 'string' || !enumPath) return null
    let node = stdEnums
    for (const part of enumPath.split('.')) {
        if (node && typeof node === 'object' && Object.prototype.hasOwnProperty.call(node, part)) {
            node = node[part]
        } else {
            return null
        }
    }
    if (node && typeof node === 'object' && (!Object.hasOwn(node, 'value') || node.value === undefined)) {
        return Object.keys(node)
    }
    return null
}

/**
 * Recompute W25's scope sets, classicNoisedeck courses, and wave membership directly from
 * the 2.x JSON-sourced catalog and manifest.json.
 */
export async function computeW25ScopeAndWaves(repoRoot = REPO_ROOT, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    const effectsSpec = resolveEffectsRootOptions(options, path.join(repoRoot, 'shaders/effects'), { gitCwd: repoRoot })
    const manifestPath = path.join(effectsSpec.effectsRoot, 'manifest.json')
    if (!isRegularFile(manifestPath)) {
        throw new Error(`Missing or invalid manifest file: ${effectsSpec.explicit ? manifestPath : MANIFEST_RELATIVE}`)
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (!isPlainRecord(manifest)) {
        throw new Error(`${MANIFEST_RELATIVE} must be a JSON object`)
    }
    const catalog = await readPortableCatalog({ effectsRoot: effectsSpec.effectsRoot, repoRoot })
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
        const rawDef = ownProp(entry, 'definition')
        const def = isPlainRecord(rawDef) ? rawDef : {}
        const rawGlobals = ownProp(def, 'globals')
        const globals = isPlainRecord(rawGlobals) ? rawGlobals : {}
        // The catalog expands shared includes where shaders can read time or hash inputs.
        const code = collectShaderTexts(entry.shaders).join('\n')

        const hasNoiseRange = Object.keys(globals).some((key) => {
            const lower = key.toLowerCase()
            if (lower.includes('octave')) return true
            if (lower.includes('ridge') && !NON_NOISE_RIDGE_EFFECTS.has(id)) return true
            return false
        })
        if (hasNoiseRange) noiseRange.push(id)

        if (readsTimeUniform(code) || effectHoldsState(def)) {
            looping.push(id)
        }

        if (hasFloatHash(code)) {
            floatHashEffects.push(id)
        }

        for (const param of Object.keys(globals).sort(compareNames)) {
            const spec = globals[param]
            if (!isPlainRecord(spec)) continue
            const specType = ownProp(spec, 'type')
            if (specType === 'int') {
                intParams.push({ effectId: id, param })
            }
            if (INPUT_TEXTURE_TYPES.has(specType)) {
                inputTextureParams.push({ effectId: id, param, type: specType })
            }
            const specChoices = ownProp(spec, 'choices')
            const specEnum = ownProp(spec, 'enum')
            if (isPlainRecord(specChoices)) {
                const realChoices = Object.entries(specChoices).filter(([, value]) => value !== null)
                if (realChoices.length > 8) {
                    dropdownParams.push({ effectId: id, param, choiceCount: realChoices.length })
                }
            } else if (typeof specEnum === 'string' && specEnum) {
                const enumKeys = resolveStdEnumKeys(specEnum)
                if (enumKeys && enumKeys.length > 8) {
                    dropdownParams.push({ effectId: id, param, choiceCount: enumKeys.length })
                }
            }
        }

        if (isPlainRecord(manifest) && Object.hasOwn(manifest, id) && ownProp(manifest[id], 'starter') === true) {
            starters.push(id)
        }

        if (
            id === 'render/pointsEmit' ||
            id.startsWith('points/') ||
            id.startsWith('flows/') ||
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

    const classicNoisedeckCourses = {
        portToCore: [...CLASSIC_NOISEDECK_COURSES.portToCore].sort(compareNames),
        merge: Object.fromEntries(Object.entries(CLASSIC_NOISEDECK_COURSES.merge).sort(([a], [b]) => compareNames(a, b))),
        offload: [...CLASSIC_NOISEDECK_COURSES.offload].sort(compareNames),
        retire: [...CLASSIC_NOISEDECK_COURSES.retire].sort(compareNames),
    }

    const excluded = new Set([
        ...Object.keys(classicNoisedeckCourses.merge),
        ...classicNoisedeckCourses.offload,
        ...classicNoisedeckCourses.retire,
    ])
    const portToCoreSet = new Set(classicNoisedeckCourses.portToCore)

    // Verify every classicNoisedeck effect in the catalog has an explicit course.
    const classicIds = allIds.filter((id) => id.startsWith('classicNoisedeck/'))
    for (const id of classicIds) {
        if (!portToCoreSet.has(id) && !excluded.has(id)) {
            throw new Error(`classicNoisedeck effect lacks a recorded course: ${id}`)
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
        D: [...classicNoisedeckCourses.portToCore].sort(compareNames),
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
        classicNoisedeckCourses,
        waves,
    }
}

export function readW25Waves(repoRoot = REPO_ROOT, relativePath = W25_WAVES_RELATIVE) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\0')) {
        throw new TypeError('relativePath must be a non-empty string without NUL bytes')
    }
    const full = path.join(repoRoot, relativePath)
    if (!isRegularFile(full)) return null
    return JSON.parse(fs.readFileSync(full, 'utf8'))
}

export function readW25AwaitingSet(repoRoot = REPO_ROOT, relativePath = W25_WAVES_RELATIVE) {
    const waveFile = readW25Waves(repoRoot, relativePath)
    return new Set(ownArrayElements(ownProp(waveFile, 'awaiting')))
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
export function effectSharedShaderFiles(repoRoot, effectId, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0') || typeof effectId !== 'string' || !/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(effectId)) {
        return []
    }
    if (!isDirectory(repoRoot)) {
        return []
    }
    const resolvedRepo = fs.realpathSync(repoRoot)
    const effectsSpec = resolveEffectsRootOptions(options, path.resolve(resolvedRepo, 'shaders/effects'), { gitCwd: resolvedRepo })
    return sharedShaderFiles(resolvedRepo, effectId, effectsSpec)
}

function sharedShaderFiles(resolvedRepo, effectId, effectsSpec) {
    const effectsBase = effectsSpec.explicit ? effectsSpec.effectsRoot : path.join(resolvedRepo, 'shaders/effects')
    const dir = path.resolve(effectsBase, effectId)
    const relDir = path.relative(effectsBase, dir)
    if (relDir === '..' || relDir.startsWith(`..${path.sep}`) || path.isAbsolute(relDir) || !isDirectory(dir)) {
        return []
    }
    const isWithin = (base, target) => {
        const rel = path.relative(base, target)
        return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
    }
    const shared = new Set()
    const visited = new Set()
    const queue = []

    for (const sub of ['glsl', 'wgsl']) {
        const folder = path.join(dir, sub)
        if (!isDirectory(folder)) continue
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            if (entry.isFile()) queue.push(path.join(folder, entry.name))
        }
    }

    const effectPrefix = `shaders/effects/${effectId}/`
    const sharedBase = path.resolve(resolvedRepo, 'shaders/shared')
    const hasSharedBase = isDirectory(sharedBase)
    const resolvedSharedBase = hasSharedBase ? fs.realpathSync(sharedBase) : sharedBase
    const defJsonPath = path.join(dir, 'definition.json')
    if (hasSharedBase && isRegularFile(defJsonPath)) {
        try {
            const rawDef = JSON.parse(fs.readFileSync(defJsonPath, 'utf8'))
            for (const inc of ownArrayElements(ownProp(rawDef, 'includes'))) {
                if (typeof inc !== 'string' || !inc.startsWith('shared/') || inc.includes('\0')) continue
                const candidate = path.resolve(resolvedSharedBase, inc.slice('shared/'.length))
                if (!isWithin(resolvedSharedBase, candidate)) continue
                if (isRegularFile(candidate)) {
                    const realCandidate = fs.realpathSync(candidate)
                    if (!isWithin(resolvedSharedBase, realCandidate)) continue
                    const rel = path.relative(resolvedRepo, realCandidate).split(path.sep).join('/')
                    if (isWithin(resolvedRepo, realCandidate) && !rel.startsWith(effectPrefix)) shared.add(rel)
                    queue.push(realCandidate)
                }
            }
        } catch {
            // Invalid JSON is validated elsewhere.
        }
    }
    while (queue.length > 0) {
        const current = queue.pop()
        if (visited.has(current) || !isRegularFile(current)) continue
        visited.add(current)
        const text = stripShaderComments(fs.readFileSync(current, 'utf8'))
        const includeRe = /#include\s+["<]([^">]+)[">]/g
        let match
        while ((match = includeRe.exec(text)) !== null) {
            const target = match[1].trim()
            if (!target || target.includes('\0')) continue
            const candidates = [
                path.resolve(path.dirname(current), target),
                path.resolve(resolvedRepo, target),
                path.resolve(resolvedRepo, 'shaders', target),
                path.resolve(resolvedRepo, 'shaders/effects', target),
                path.resolve(resolvedRepo, 'shaders/src', target),
            ]
            for (const candidate of candidates) {
                if (!isWithin(resolvedRepo, candidate)) continue
                if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue
                const realCandidate = fs.realpathSync(candidate)
                if (!isWithin(resolvedRepo, realCandidate)) continue
                const rel = path.relative(resolvedRepo, realCandidate).split(path.sep).join('/')
                if (!rel.startsWith(effectPrefix)) shared.add(rel)
                queue.push(realCandidate)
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
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (typeof waveRelativePath !== 'string' || !waveRelativePath.trim() || waveRelativePath.includes('\0')) {
        throw new TypeError('waveRelativePath must be a non-empty string without NUL bytes')
    }
    if (typeof ref !== 'string' || !ref.trim() || ref.includes('\0')) {
        throw new TypeError('ref must be a non-empty string without NUL bytes')
    }
    if (ref.startsWith('-')) {
        throw new Error(`Invalid git ref: ${ref} (must not start with flag prefix)`)
    }
    // Skip removal of the document and edits that preserve its wave marker.
    const result = runGit(
        repoRoot,
        ['log', '--first-parent', '-m', '--diff-filter=AM', '--format=%H', '-G"through"', ref, '--', waveRelativePath],
        { allowFailure: true },
    )
    if (result.status !== 0) return null
    for (const sha of result.stdout.trim().split('\n')) {
        if (!/^[0-9a-f]{40}$/.test(sha)) continue
        const marker = ownProp(readJsonAtCommit(repoRoot, sha, waveRelativePath), 'through')
        if (marker === undefined) continue
        const previous = readJsonAtCommit(repoRoot, `${sha}^`, waveRelativePath)
        if (marker !== ownProp(previous, 'through')) return sha
    }
    return null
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
 * Validate that recorded noise-range tolerances do not widen or disappear
 * relative to a prior minimum tolerance envelope. Tightening or equal values
 * pass; brand-new entries (not yet recorded previously) are validated for
 * finite non-negative numbers.
 */
export function validateNoiseRangeTolerances(
    currentTolerances,
    previousTolerances,
    boundaryLabel = 'boundary',
    options = {},
) {
    if (!isPlainRecord(options)) {
        throw new TypeError('validateNoiseRangeTolerances options must be a plain object')
    }
    const activeScopeIds = ownOr(options, 'activeScopeIds', null)
    const refByKey = ownOr(options, 'refByKey', null)
    if (activeScopeIds !== null && typeof activeScopeIds?.has !== 'function') {
        throw new TypeError('validateNoiseRangeTolerances activeScopeIds must be a Set-like object or null')
    }
    if (refByKey !== null && typeof refByKey?.get !== 'function') {
        throw new TypeError('validateNoiseRangeTolerances refByKey must be a Map-like object or null')
    }
    const labelText = formatVal(boundaryLabel)
    const problems = []
    const EPS = 1e-12
    const hasCurrent = isPlainRecord(currentTolerances)
    const hasPrevious = isPlainRecord(previousTolerances)

    if (currentTolerances !== undefined && currentTolerances !== null && !hasCurrent) {
        problems.push('noiseRangeTolerances must be an object mapping effect IDs to tolerance tables')
        return problems
    }

    // 1. Validate every present entry has finite non-negative numbers.
    if (hasCurrent) {
        for (const [effectId, backends] of Object.entries(currentTolerances)) {
            if (!isPlainRecord(backends)) {
                problems.push(`noiseRangeTolerances.${effectId} must be an object`)
                continue
            }
            for (const [backend, channels] of Object.entries(backends)) {
                if (!isPlainRecord(channels)) {
                    problems.push(`noiseRangeTolerances.${effectId}.${backend} must be an object`)
                    continue
                }
                for (const [ch, metrics] of Object.entries(channels)) {
                    for (const metric of ['p005Spread', 'p995Spread']) {
                        const curVal = ownProp(metrics, metric)
                        if (typeof curVal !== 'number' || !Number.isFinite(curVal) || curVal < 0) {
                            problems.push(`noiseRangeTolerances.${effectId}.${backend}.${ch}.${metric} must be a finite non-negative number`)
                        }
                    }
                }
            }
        }
    }

    // 2. Every previously recorded tolerance must remain present (for active effects)
    //    and must never grow above its tightest historical value.
    if (hasPrevious) {
        for (const [effectId, prevBackends] of Object.entries(previousTolerances)) {
            if (activeScopeIds && !activeScopeIds.has(effectId)) continue
            if (!isPlainRecord(prevBackends)) continue
            const curBackends = hasCurrent ? ownProp(currentTolerances, effectId) : undefined
            if (!isPlainRecord(curBackends)) {
                const ref = formatVal(refByKey?.get(effectId) ?? labelText)
                problems.push(`noiseRangeTolerances.${effectId} was removed since ${ref}`)
                continue
            }
            for (const [backend, prevChannels] of Object.entries(prevBackends)) {
                if (!isPlainRecord(prevChannels)) continue
                const curChannels = ownProp(curBackends, backend)
                if (!isPlainRecord(curChannels)) {
                    const ref = formatVal(refByKey?.get(`${effectId}.${backend}`) ?? labelText)
                    problems.push(`noiseRangeTolerances.${effectId}.${backend} was removed since ${ref}`)
                    continue
                }
                for (const [ch, prev] of Object.entries(prevChannels)) {
                    if (!isPlainRecord(prev)) continue
                    const cur = ownProp(curChannels, ch)
                    if (!isPlainRecord(cur)) {
                        const ref = formatVal(refByKey?.get(`${effectId}.${backend}.${ch}`) ?? labelText)
                        problems.push(`noiseRangeTolerances.${effectId}.${backend}.${ch} was removed since ${ref}`)
                        continue
                    }
                    for (const metric of ['p005Spread', 'p995Spread']) {
                        const prevVal = ownProp(prev, metric)
                        if (typeof prevVal !== 'number' || !Number.isFinite(prevVal)) continue
                        const curVal = ownProp(cur, metric)
                        const ref = formatVal(refByKey?.get(`${effectId}.${backend}.${ch}.${metric}`) ?? labelText)
                        if (typeof curVal !== 'number' || !Number.isFinite(curVal)) {
                            problems.push(`noiseRangeTolerances.${effectId}.${backend}.${ch}.${metric} was removed since ${ref}`)
                        } else if (curVal > prevVal + EPS) {
                            problems.push(
                                `noiseRangeTolerances.${effectId}.${backend}.${ch}.${metric} grew from ${prevVal} to ${curVal} since ${ref}`,
                            )
                        }
                    }
                }
            }
        }
    }
    return problems
}

/**
 * Evaluate Section 5 check failures against the wave file's expected-failure sets.
 * Fails on any failing ID that is not in that check's expected-failure set.
 */
export function evaluateCheckResults(waveFile, checkFailures = {}) {
    const problems = []
    const rawExpected = ownProp(waveFile, 'expectedFailures')
    const expectedMap = isPlainRecord(rawExpected) ? rawExpected : {}
    if (!isPlainRecord(checkFailures)) return problems
    for (const [checkName, failingIds] of Object.entries(checkFailures)) {
        const expectedList = ownProp(expectedMap, checkName)
        const expected = new Set(ownArrayElements(expectedList))
        for (const id of ownArrayElements(failingIds)) {
            if (!expected.has(id)) {
                problems.push(`${checkName}: ${formatVal(id)} failed and is not in expectedFailures.${checkName}`)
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
export async function validateW25Ratchet(repoRoot = REPO_ROOT, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (!isPlainRecord(options)) {
        throw new TypeError('validateW25Ratchet options must be a plain object')
    }
    const waveRelativePath = ownOr(options, 'waveRelativePath', W25_WAVES_RELATIVE)
    if (typeof waveRelativePath !== 'string' || !waveRelativePath.trim() || waveRelativePath.includes('\0')) {
        throw new TypeError('waveRelativePath must be a non-empty string without NUL bytes')
    }
    const baselineRelativePath = ownOr(options, 'baselineRelativePath', BASELINE_RELATIVE)
    if (typeof baselineRelativePath !== 'string' || !baselineRelativePath.trim() || baselineRelativePath.includes('\0')) {
        throw new TypeError('baselineRelativePath must be a non-empty string without NUL bytes')
    }
    const waveFileOverride = ownOr(options, 'waveFile', null)
    const checkFailures = ownOr(options, 'checkFailures', {})
    if (!isPlainRecord(checkFailures)) {
        throw new TypeError('validateW25Ratchet checkFailures must be a plain object')
    }
    const skipScopeCheck = ownOr(options, 'skipScopeCheck', false)
    if (typeof skipScopeCheck !== 'boolean') {
        throw new TypeError('validateW25Ratchet skipScopeCheck must be a boolean')
    }
    const skipGitCheck = ownOr(options, 'skipGitCheck', false)
    if (typeof skipGitCheck !== 'boolean') {
        throw new TypeError('validateW25Ratchet skipGitCheck must be a boolean')
    }
    const effectsSpec = resolveEffectsRootOptions(options, path.join(repoRoot, 'shaders/effects'), { gitCwd: repoRoot })
    const mainRef = ownOr(options, 'mainRef', 'origin/main')
    if (!skipGitCheck) {
        if (typeof mainRef !== 'string' || !mainRef.trim() || mainRef.includes('\0')) {
            throw new TypeError('mainRef must be a non-empty string without NUL bytes')
        }
        if (mainRef.startsWith('-')) {
            throw new Error(`Invalid git ref: ${mainRef} (must not start with flag prefix)`)
        }
    }
    const problems = []
    const waveFile = waveFileOverride ?? readW25Waves(repoRoot, waveRelativePath)
    if (!isPlainRecord(waveFile)) {
        return [`W25 wave file is missing or invalid: ${formatVal(waveRelativePath)}`]
    }

    const waveThrough = ownProp(waveFile, 'through')
    const waveAwaiting = ownProp(waveFile, 'awaiting')
    const waveExpectedFailures = ownProp(waveFile, 'expectedFailures')
    const waveScopeSets = ownProp(waveFile, 'scopeSets')
    const waveClassicCourses = ownProp(waveFile, 'classicNoisedeckCourses')
    const waveWaves = ownProp(waveFile, 'waves')
    const waveNoiseRangeTolerances = ownProp(waveFile, 'noiseRangeTolerances')

    if (!THROUGH_VALUES.includes(waveThrough)) {
        problems.push(`through must be one of ${JSON.stringify(THROUGH_VALUES)}, got ${formatJsonVal(waveThrough)}`)
    }

    if (!Array.isArray(waveAwaiting)) {
        problems.push('awaiting must be an array of effect IDs')
    }

    if (!isPlainRecord(waveExpectedFailures)) {
        problems.push('expectedFailures must be an object mapping check names to ID arrays')
    }

    // 0. Scope sets, classicNoisedeck courses, and waves match live 2.x sources.
    if (!skipScopeCheck) {
        const computed = await computeW25ScopeAndWaves(repoRoot, options)
        if (!isDeepStrictEqual(waveScopeSets, computed.scopeSets)) {
            problems.push('scopeSets differs from recomputed 2.x sources (run node shaders/scripts/generate-w25-waves.mjs --write)')
        }
        if (!isDeepStrictEqual(waveClassicCourses, computed.classicNoisedeckCourses)) {
            problems.push('classicNoisedeckCourses differs from recorded classicNoisedeck courses')
        }
        if (!isDeepStrictEqual(waveWaves, computed.waves)) {
            problems.push('waves membership differs from recomputed scope sets and classicNoisedeck exclusions')
        }
    }

    // 1. Check failures outside expectedFailures.
    problems.push(...evaluateCheckResults(waveFile, checkFailures))

    // 4. Finished waves cannot have IDs in expectedFailures or awaiting.
    const finished = finishedWavesFor(waveThrough)
    const finishedIds = new Set()
    for (const wave of finished) {
        for (const id of ownArrayElements(ownProp(waveWaves, wave))) finishedIds.add(id)
    }
    const awaiting = ownArrayElements(waveAwaiting)
    for (const id of awaiting) {
        if (finishedIds.has(id)) {
            problems.push(`awaiting contains ${formatVal(id)}, which belongs to a finished wave (through=${formatVal(waveThrough)})`)
        }
    }
    for (const [checkName, ids] of Object.entries(isPlainRecord(waveExpectedFailures) ? waveExpectedFailures : {})) {
        if (!Array.isArray(ids)) {
            problems.push(`expectedFailures.${checkName} must be an array`)
            continue
        }
        for (const id of ownArrayElements(ids)) {
            if (finishedIds.has(id)) {
                problems.push(`expectedFailures.${checkName} contains ${formatVal(id)}, which belongs to a finished wave (through=${formatVal(waveThrough)})`)
            }
        }
    }

    // Git-backed boundary checks (2 & 3).
    if (!skipGitCheck) {
        const gitDirResult = runGit(repoRoot, ['rev-parse', '--git-dir'], { allowFailure: true })
        if (gitDirResult.status !== 0) {
            problems.push('W25 ratchet history checks require a git repository')
            return problems
        }
        const isShallow = runGit(repoRoot, ['rev-parse', '--is-shallow-repository'], { allowFailure: true }).stdout.trim()
        if (isShallow === 'true') {
            problems.push('W25 ratchet history checks cannot run on a shallow clone (git rev-parse --is-shallow-repository is true); full history is required')
            return problems
        }
        const gitDir = path.resolve(repoRoot, gitDirResult.stdout.trim())
        const headSha = runGit(repoRoot, ['rev-parse', 'HEAD'], { allowFailure: true }).stdout.trim()
        if (headSha) {
            const lastBoundary = findLastBoundaryCommit(repoRoot, waveRelativePath, 'HEAD')
            let referenceBoundary = lastBoundary
            if (lastBoundary === headSha) {
                // Check whether HEAD itself changed "through" compared to its first parent.
                const prevBoundary = findLastBoundaryCommit(repoRoot, waveRelativePath, 'HEAD^')
                if (prevBoundary) {
                    referenceBoundary = prevBoundary
                }
            }
            const boundaryDoc = referenceBoundary ? readJsonAtCommit(repoRoot, referenceBoundary, waveRelativePath) : null

            // 2. Ratchet monotonicity: expectedFailures may not grow since last boundary,
            //    except for brand-new check sets or an ID whose introducing commit after the
            //    boundary is a boundary or merge commit and that carries an explainedDifferences entry.
            if (isPlainRecord(ownProp(boundaryDoc, 'expectedFailures'))) {
                const boundaryExpected = ownProp(boundaryDoc, 'expectedFailures')
                const baselinePath = path.join(repoRoot, baselineRelativePath)
                const baseline = isRegularFile(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : null
                const explainedAdditions = new Map()
                for (const entry of ownArrayElements(ownProp(baseline, 'explainedDifferences'))) {
                    if (ownProp(entry, 'change') === 'added' && typeof ownProp(entry, 'effectId') === 'string') {
                        explainedAdditions.set(entry.effectId, entry)
                    }
                }
                const hasMainRef = runGit(repoRoot, ['rev-parse', '--verify', mainRef], { allowFailure: true }).status === 0

                const waveCommitsOut = runGit(
                    repoRoot,
                    ['rev-list', '--reverse', '--first-parent', `${referenceBoundary}..HEAD`, '--', waveRelativePath],
                    { allowFailure: true },
                ).stdout.trim()
                const waveCommits = waveCommitsOut ? waveCommitsOut.split('\n').filter(Boolean) : []
                const states = [
                    { sha: referenceBoundary, doc: boundaryDoc, isWorkingTree: false },
                    ...waveCommits.map((sha) => ({
                        sha,
                        doc: readJsonAtCommit(repoRoot, sha, waveRelativePath),
                        isWorkingTree: false,
                    })).filter(step => step.doc !== null),
                    { sha: null, doc: waveFile, isWorkingTree: true },
                ]
                const stepParents = new Map()
                const getParents = (sha) => {
                    if (!stepParents.has(sha)) {
                        const p = runGit(repoRoot, ['rev-list', '--parents', '-n', '1', sha], { allowFailure: true })
                            .stdout.trim().split(/\s+/).slice(1)
                        stepParents.set(sha, p)
                    }
                    return stepParents.get(sha)
                }
                const hasMergeHead = fs.existsSync(path.join(gitDir, 'MERGE_HEAD'))

                for (const [checkName, currentIds] of Object.entries(isPlainRecord(waveExpectedFailures) ? waveExpectedFailures : {})) {
                    if (!Array.isArray(currentIds)) continue
                    if (!Object.hasOwn(boundaryExpected, checkName)) {
                        // Exempt: a check set that did not exist at the last boundary.
                        continue
                    }
                    const boundarySet = new Set(ownArrayElements(ownProp(boundaryExpected, checkName)))
                    for (const id of ownArrayElements(currentIds)) {
                        if (boundarySet.has(id)) continue

                        // Locate the latest step that introduced `id` into expectedFailures[checkName].
                        let introIdx = -1
                        for (let i = states.length - 1; i >= 1; i -= 1) {
                            const currIds = ownProp(ownProp(states[i].doc, 'expectedFailures'), checkName)
                            const prevIds = ownProp(ownProp(states[i - 1].doc, 'expectedFailures'), checkName)
                            const currHas = Array.isArray(currIds) && ownArrayElements(currIds).includes(id)
                            const prevHas = Array.isArray(prevIds) && ownArrayElements(prevIds).includes(id)
                            if (currHas && !prevHas) {
                                introIdx = i
                                break
                            }
                        }

                        let admitted = false
                        if (introIdx >= 1) {
                            const intro = states[introIdx]
                            const prev = states[introIdx - 1]
                            const isBoundaryStep = ownProp(intro.doc, 'through') !== ownProp(prev.doc, 'through')
                            const parents = intro.isWorkingTree ? [] : getParents(intro.sha)
                            const isMergeStep = intro.isWorkingTree ? hasMergeHead : parents.length > 1
                            const explained = explainedAdditions.get(id)
                            const explainedCommit = ownProp(explained, 'commit')
                            const fromMain = Boolean(explained) && (
                                (hasMainRef && isCommitAncestor(repoRoot, explainedCommit, mainRef)) ||
                                (!intro.isWorkingTree && isMergeStep && parents.slice(1).some((p) => isCommitAncestor(repoRoot, explainedCommit, p)))
                            )
                            admitted = (isBoundaryStep || isMergeStep) && fromMain
                        }

                        if (!admitted) {
                            problems.push(
                                `expectedFailures.${checkName} added ${formatVal(id)}, which was not in that set at boundary ${referenceBoundary.slice(0, 8)}`,
                            )
                        }
                    }
                }
            }

            // 2b. Noise-range tolerances are monotonic across full first-parent history:
            //     once recorded, a tolerance may never grow or be deleted (for any active effect).
            const allWaveRevOut = runGit(
                repoRoot,
                ['rev-list', '--reverse', '--first-parent', 'HEAD', '--', waveRelativePath],
                { allowFailure: true },
            )
            if (allWaveRevOut.status !== 0) {
                problems.push(
                    `W25 ratchet tolerance history check failed: git rev-list exited ${allWaveRevOut.status} for ${waveRelativePath}`,
                )
            } else {
                const allWaveCommits = allWaveRevOut.stdout.trim().split('\n').filter(Boolean)
                const headWaveDoc = allWaveCommits.length > 0
                    ? readJsonAtCommit(repoRoot, allWaveCommits[allWaveCommits.length - 1], waveRelativePath)
                    : null
                const workingMatchesHead = headWaveDoc !== null && isDeepStrictEqual(waveFile, headWaveDoc)
                const priorWaveCommits = workingMatchesHead
                    ? allWaveCommits.slice(0, -1)
                    : allWaveCommits

                const tightestTolerances = Object.create(null)
                const refByKey = new Map()
                for (const sha of priorWaveCommits) {
                    const doc = readJsonAtCommit(repoRoot, sha, waveRelativePath)
                    const tol = ownProp(doc, 'noiseRangeTolerances')
                    if (!isPlainRecord(tol)) continue
                    const label = `commit ${sha.slice(0, 8)}`
                    for (const [effectId, backends] of Object.entries(tol)) {
                        if (!isPlainRecord(backends)) continue
                        if (!tightestTolerances[effectId]) {
                            tightestTolerances[effectId] = Object.create(null)
                            refByKey.set(effectId, label)
                        }
                        for (const [backend, channels] of Object.entries(backends)) {
                            if (!isPlainRecord(channels)) continue
                            if (!tightestTolerances[effectId][backend]) {
                                tightestTolerances[effectId][backend] = Object.create(null)
                                refByKey.set(`${effectId}.${backend}`, label)
                            }
                            for (const [ch, metrics] of Object.entries(channels)) {
                                if (!isPlainRecord(metrics)) continue
                                if (!tightestTolerances[effectId][backend][ch]) {
                                    tightestTolerances[effectId][backend][ch] = Object.create(null)
                                    refByKey.set(`${effectId}.${backend}.${ch}`, label)
                                }
                                for (const metric of ['p005Spread', 'p995Spread']) {
                                    const val = ownProp(metrics, metric)
                                    if (typeof val !== 'number' || !Number.isFinite(val)) continue
                                    const prev = tightestTolerances[effectId][backend][ch][metric]
                                    if (prev === undefined || val < prev) {
                                        tightestTolerances[effectId][backend][ch][metric] = val
                                        refByKey.set(`${effectId}.${backend}.${ch}.${metric}`, label)
                                    }
                                }
                            }
                        }
                    }
                }

                if (Object.keys(tightestTolerances).length > 0 || waveNoiseRangeTolerances !== undefined) {
                    const activeNoiseRange = ownProp(waveScopeSets, 'noiseRange')
                    const activeScopeIds = Array.isArray(activeNoiseRange)
                        ? new Set(ownArrayElements(activeNoiseRange))
                        : null
                    problems.push(
                        ...validateNoiseRangeTolerances(
                            waveNoiseRangeTolerances,
                            tightestTolerances,
                            referenceBoundary ? `boundary ${referenceBoundary.slice(0, 8)}` : 'history',
                            { activeScopeIds, refByKey },
                        ),
                    )
                }
            }

            // 3. Awaiting-set provenance: every awaiting ID must have a changed file in
            //    shaders/effects/<id>/ or one of its included shared shader files since lastBoundary.
            const diffBase = lastBoundary
            if (awaiting.length > 0) {
                if (!diffBase) {
                    problems.push('awaiting is non-empty but no boundary commit ("through") exists in git history')
                } else {
                    const splitCatalog = effectsSpec.explicit || isRegularFile(path.join(repoRoot, 'hub.json'))
                    for (const id of awaiting) {
                        if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(id)) {
                            problems.push(`awaiting contains invalid effect ID ${formatVal(id)}`)
                            continue
                        }
                        const sharedFiles = sharedShaderFiles(fs.realpathSync(repoRoot), id, effectsSpec)
                        const trackedPaths = [`shaders/effects/${id}/`, ...sharedFiles]
                        if (splitCatalog) {
                            if (!isDirectory(path.join(effectsSpec.effectsRoot, id))) {
                                problems.push(`awaiting effect ${id} is missing from the catalog`)
                                continue
                            }
                            const tree = listGitTreeAtCommit(repoRoot, diffBase, trackedPaths)
                            if (!tree.ok) {
                                problems.push(`awaiting effect ${id}: git ls-tree ${diffBase.slice(0, 8)} failed: ${tree.error}`)
                            } else if (!catalogChanges(repoRoot, id, effectsSpec, sharedFiles, tree.entries).length) {
                                problems.push(`awaiting contains ${id}, but none of its files or shared shader includes changed since boundary ${diffBase.slice(0, 8)}`)
                            }
                            continue
                        }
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
                                `awaiting contains ${formatVal(id)}, but none of its files or shared shader includes changed since boundary ${diffBase.slice(0, 8)}`,
                            )
                        }
                    }
                }
            }
        }
    }

    return problems
}

// The current collector hashes canonical paths. For a detached effects tree,
// assemble only the verified dependency closure under those paths. The
// engine and shared includes still come from the selected engine root.
function replacementSourceHash(repoRoot, parityCase, effectsSpec) {
    const root = fs.realpathSync(repoRoot)
    if (!effectsSpec.explicit) return computeParitySourceHash(root, parityCase)
    const { effectsRoot, effectsTreeId } = effectsSpec
    const files = new Set(explicitParitySources(root, parityCase, { effectsRoot, effectsTreeId }))
    for (const id of parityCase.effects) {
        for (const name of sharedShaderFiles(root, id, effectsSpec)) {
            if (name.startsWith('shaders/shared/')) files.add(path.join(root, name))
        }
    }
    const cases = path.join(root, 'shaders/tests/fixtures/portable/render-cases.json')
    if (fs.existsSync(cases)) files.add(cases)
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-parity-'))
    try {
        for (const file of files) {
            const name = file.startsWith(effectsRoot + path.sep)
                ? path.join('shaders/effects', path.relative(effectsRoot, file))
                : path.relative(root, file)
            const target = path.join(stage, name)
            if (!target.startsWith(stage + path.sep) || fs.realpathSync(file) !== file) {
                throw new Error('Invalid parity input: ' + name)
            }
            fs.mkdirSync(path.dirname(target), { recursive: true })
            fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL)
        }
        return computeParitySourceHash(stage, parityCase)
    } finally {
        fs.rmSync(stage, { recursive: true, force: true })
    }
}

/**
 * Replacement verification for an effect ID in W25's awaiting set.
 * Runs the effect's parity attestation check and checks its Section 5 ratchet
 * compliance. Reports explicit pass or fail; never skips.
 */
export async function verifyAwaitingReplacement(repoRoot, effectId, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0')) {
        throw new TypeError('effectId must be a non-empty string without NUL bytes')
    }
    if (!isPlainRecord(options)) {
        throw new TypeError('verifyAwaitingReplacement options must be a plain object')
    }
    const waveRelativePath = ownOr(options, 'waveRelativePath', W25_WAVES_RELATIVE)
    if (typeof waveRelativePath !== 'string' || !waveRelativePath.trim() || waveRelativePath.includes('\0')) {
        throw new TypeError('waveRelativePath must be a non-empty string without NUL bytes')
    }
    const waveFileOverride = ownOr(options, 'waveFile', null)
    const checkFailures = ownOr(options, 'checkFailures', {})
    if (!isPlainRecord(checkFailures)) {
        throw new TypeError('verifyAwaitingReplacement checkFailures must be a plain object')
    }
    const allowFinishedWave = ownOr(options, 'allowFinishedWave', false)
    if (typeof allowFinishedWave !== 'boolean') {
        throw new TypeError('verifyAwaitingReplacement allowFinishedWave must be a boolean')
    }
    const cache = ownOr(options, 'cache', null)
    if (cache !== null && !isPlainRecord(cache)) {
        throw new TypeError('verifyAwaitingReplacement cache must be a plain object or null')
    }
    const rawHistoryRepo = ownOr(options, 'historyRepo', null)
    const resolvedHistoryRepo = rawHistoryRepo !== null
        ? assertDirectoryPath(rawHistoryRepo, 'historyRepo')
        : repoRoot
    const effectsSpec = resolveEffectsSpecCached(options, repoRoot, resolvedHistoryRepo, cache)
    const explicitEffectsRoot = effectsSpec.explicit ? effectsSpec.effectsRoot : null
    const errors = []
    const dir = effectDirectory(repoRoot, effectId, explicitEffectsRoot)
    const casePath = path.join(dir, 'parity-case.json')
    const attestationPath = path.join(dir, 'parity-attestation.json')

    if (!isRegularFile(casePath)) {
        errors.push(`missing parity-case.json for awaiting effect ${effectId}`)
    }
    if (!isRegularFile(attestationPath)) {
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
                const sourceHash = replacementSourceHash(repoRoot, parityCase, effectsSpec)
                const nearPolicy = readNearParityPolicy(repoRoot, effectId, parityCase, explicitEffectsRoot)
                const attestationErrors = validateRecordedParityAttestation(attestation, {
                    effectId,
                    sourceHash,
                    caseHash: computeFileHash(casePath),
                    resolution: ownProp(parityCase, 'resolution'),
                    epsilon: ownProp(parityCase, 'epsilon'),
                    requireColorVariation: ownProp(parityCase, 'requireColorVariation') === true,
                    timeline: ownProp(parityCase, 'timeline'),
                    control: ownProp(parityCase, 'control'),
                    parityCase,
                }, nearPolicy)
                errors.push(...attestationErrors)
                const definitionPath = path.join(dir, 'definition.js')
                if (isRegularFile(definitionPath)) {
                    const definitionUrl = pathToFileURL(definitionPath)
                    definitionUrl.searchParams.set('awaitingSource', sourceHash)
                    const definition = (await import(definitionUrl.href)).default
                    errors.push(...validateWgslTextureBindings(repoRoot, effectId, definition, explicitEffectsRoot))
                }
            }
        } catch (error) {
            let msg
            if (error && typeof error === 'object') {
                try {
                    if (typeof error.message === 'string' && error.message) msg = error.message
                } catch {
                    // Fall through to safe formatting on throwing message getter.
                }
            }
            errors.push(msg ?? formatVal(error))
        }
    }

    const waveFile = waveFileOverride ?? readW25Waves(repoRoot, waveRelativePath)
    if (isPlainRecord(waveFile)) {
        const waveThrough = ownProp(waveFile, 'through')
        const waveWaves = ownProp(waveFile, 'waves')
        if (!allowFinishedWave) {
            const finished = finishedWavesFor(waveThrough)
            const finishedIds = new Set(finished.flatMap((wave) => ownArrayElements(ownProp(waveWaves, wave))))
            if (finishedIds.has(effectId)) {
                errors.push(`${effectId} belongs to a finished wave (through=${formatVal(waveThrough)}) and cannot use awaiting replacement`)
            }
        }
        const filteredFailures = Object.create(null)
        if (isPlainRecord(checkFailures)) {
            for (const [checkName, failingIds] of Object.entries(checkFailures)) {
                if (Array.isArray(failingIds) && ownArrayElements(failingIds).includes(effectId)) {
                    Object.defineProperty(filteredFailures, checkName, {
                        value: [effectId],
                        enumerable: true,
                        writable: true,
                        configurable: true,
                    })
                }
            }
        }
        errors.push(...evaluateCheckResults(waveFile, filteredFailures))
    }

    return { ok: errors.length === 0, errors }
}

const DECLARATIVE_BOUNDARY_DEF_KEYS = new Set(['tiling', 'tilingReason', 'samplingRadius', 'loopLevel'])
const DECLARATIVE_BOUNDARY_GLOBAL_KEYS = new Set(['displayOrder'])

function parityCaseDiffersOnlyByMigrationHeader(oldCase, newCase) {
    if (!isPlainRecord(oldCase) || !isPlainRecord(newCase)) return false
    const oldDsl = ownProp(oldCase, 'dsl')
    const newDsl = ownProp(newCase, 'dsl')
    if (typeof oldDsl !== 'string' || typeof newDsl !== 'string') return false
    const oldLines = oldDsl.split('\n')
    const newLines = newDsl.split('\n')
    if (oldLines.length !== newLines.length) return false
    let headerDiffs = 0
    for (let i = 0; i < oldLines.length; i += 1) {
        if (oldLines[i] === newLines[i]) continue
        if (/^migration [0-9]+$/.test(oldLines[i]) && /^migration [0-9]+$/.test(newLines[i])) {
            headerDiffs += 1
            continue
        }
        return false
    }
    if (headerDiffs !== 1) return false
    const oldRest = { ...oldCase }
    const newRest = { ...newCase }
    delete oldRest.dsl
    delete newRest.dsl
    return isDeepStrictEqual(oldRest, newRest)
}

function stripDeclarativeBoundaryDefFields(def) {
    if (!def || typeof def !== 'object' || Array.isArray(def)) return def
    const copy = {}
    for (const [key, value] of Object.entries(def)) {
        if (DECLARATIVE_BOUNDARY_DEF_KEYS.has(key)) continue
        if (key === 'globals' && value && typeof value === 'object' && !Array.isArray(value)) {
            const globalsCopy = {}
            for (const [param, spec] of Object.entries(value)) {
                if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
                    const specCopy = {}
                    for (const [field, fieldVal] of Object.entries(spec)) {
                        if (DECLARATIVE_BOUNDARY_GLOBAL_KEYS.has(field)) continue
                        specCopy[field] = fieldVal
                    }
                    globalsCopy[param] = specCopy
                } else {
                    globalsCopy[param] = spec
                }
            }
            copy.globals = globalsCopy
        } else {
            copy[key] = value
        }
    }
    return copy
}

function resolveBoundaryForInvariance(repoRoot, waveRelativePath, cache) {
    if (cache && Object.prototype.hasOwnProperty.call(cache, 'boundaryResult')) {
        return cache.boundaryResult
    }
    let result
    const gitDirResult = runGit(repoRoot, ['rev-parse', '--git-dir'], { allowFailure: true })
    if (gitDirResult.status !== 0) {
        result = { ok: false, error: 'dependent awaiting replacement requires a git repository' }
    } else {
        const isShallow = runGit(repoRoot, ['rev-parse', '--is-shallow-repository'], { allowFailure: true }).stdout.trim()
        if (isShallow === 'true') {
            result = { ok: false, error: 'dependent awaiting replacement cannot run on a shallow clone; full history is required' }
        } else {
            const boundary = findLastBoundaryCommit(repoRoot, waveRelativePath, 'HEAD')
            if (!boundary) {
                result = { ok: false, error: 'dependent awaiting replacement found no boundary commit ("through") in git history' }
            } else {
                result = { ok: true, boundary }
            }
        }
    }
    if (cache) cache.boundaryResult = result
    return result
}

function loadExportShapesCached(repoRoot, baselineRelativePath, cache) {
    if (cache && Object.prototype.hasOwnProperty.call(cache, 'exportShapes')) {
        return cache.exportShapes
    }
    const baselinePath = path.join(repoRoot, baselineRelativePath)
    let shapes = null
    if (isRegularFile(baselinePath)) {
        const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
        if (Array.isArray(ownProp(baseline, 'exportKinds'))) {
            shapes = baselineExportShapes(baselinePath).shapes
        }
    }
    if (cache) cache.exportShapes = shapes
    return shapes
}

function resolveEffectsSpecCached(options, repoRoot, gitCwd, cache) {
    const rawRoot = ownProp(options, 'effectsRoot')
    const rawTree = ownProp(options, 'effectsTreeId')
    const hasRoot = rawRoot !== undefined && rawRoot !== null
    const hasTree = rawTree !== undefined && rawTree !== null
    const defaultRoot = path.join(repoRoot, 'shaders/effects')
    if (!hasRoot && !hasTree) {
        return {
            explicit: false,
            effectsRoot: defaultRoot,
            effectsTreeId: null,
            files: null,
            fileList: null,
            blobs: null,
        }
    }
    if (!hasRoot || !hasTree) {
        return resolveEffectsRootOptions(options, defaultRoot, { gitCwd })
    }
    if (cache && Object.prototype.hasOwnProperty.call(cache, 'effectsSpec')) {
        const cached = cache.effectsSpec
        if (cached && cached.rawRoot === rawRoot && cached.rawTree === rawTree) {
            return cached.spec
        }
    }
    const spec = resolveEffectsRootOptions(options, defaultRoot, { gitCwd })
    if (cache) cache.effectsSpec = { rawRoot, rawTree, spec }
    return spec
}

function listGitTreeAtCommit(gitRepo, sha, pathspecs) {
    const result = spawnSync('git', ['-C', gitRepo, '--no-replace-objects', 'ls-tree', '-r', '-z', sha, '--', ...pathspecs], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
    })
    if (result.status !== 0) {
        return { ok: false, error: (result.stderr || result.stdout || '').trim() }
    }
    const entries = new Map()
    for (const row of result.stdout.split('\0').filter(Boolean)) {
        const tab = row.indexOf('\t')
        if (tab === -1) continue
        const meta = row.slice(0, tab).split(' ')
        const relPath = row.slice(tab + 1)
        if (meta.length >= 3) entries.set(relPath, `${meta[0]} ${meta[2]}`)
    }
    return { ok: true, entries }
}

function collectEffectWorkingBlobs(effectDir, effectPrefix) {
    const blobs = new Map()
    if (!isDirectory(effectDir)) return blobs
    function walk(absDir, relPrefix) {
        for (const name of fs.readdirSync(absDir)) {
            const fullPath = path.join(absDir, name)
            const rel = relPrefix ? `${relPrefix}/${name}` : name
            const stat = fs.lstatSync(fullPath)
            if (stat.isSymbolicLink()) {
                blobs.set(`${effectPrefix}${rel}`, '120000 symlink')
            } else if (stat.isDirectory()) {
                walk(fullPath, rel)
            } else if (stat.isFile()) {
                blobs.set(`${effectPrefix}${rel}`, hashGitBlobEntry(fullPath))
            } else {
                blobs.set(`${effectPrefix}${rel}`, '000000 non-regular')
            }
        }
    }
    walk(effectDir, '')
    return blobs
}

// Compare the catalog with the last wave boundary by path, mode and blob.
// An engine-side deletion during migration says nothing about the Hub bytes.
function catalogChanges(resolvedRepo, effectId, effectsSpec, sharedFiles, boundaryEntries) {
    const prefix = `shaders/effects/${effectId}/`
    const explicitEffectsRoot = effectsSpec.explicit ? effectsSpec.effectsRoot : null
    const effectDir = effectDirectory(resolvedRepo, effectId, explicitEffectsRoot)
    const currentEffectBlobs = new Map()
    if (effectsSpec.explicit && effectsSpec.blobs) {
        const subPrefix = `${effectId}/`
        for (const [fxRel, blobEntry] of effectsSpec.blobs) {
            if (fxRel.startsWith(subPrefix)) {
                currentEffectBlobs.set(`shaders/effects/${fxRel}`, blobEntry)
            }
        }
    } else {
        for (const [rel, blobEntry] of collectEffectWorkingBlobs(effectDir, prefix)) {
            currentEffectBlobs.set(rel, blobEntry)
        }
    }
    const allEffectPaths = new Set([...currentEffectBlobs.keys()])
    for (const rel of boundaryEntries.keys()) {
        if (rel.startsWith(prefix)) allEffectPaths.add(rel)
    }
    const changedSet = new Set()
    for (const rel of allEffectPaths) {
        const current = currentEffectBlobs.get(rel)
        const expected = boundaryEntries.get(rel)
        if (current === undefined || expected === undefined || current !== expected) {
            changedSet.add(rel)
        }
    }
    for (const rel of sharedFiles) {
        const expected = boundaryEntries.get(rel)
        const absPath = path.join(resolvedRepo, rel)
        let current
        try {
            current = hashGitBlobEntry(absPath)
        } catch {
            current = undefined
        }
        if (current === undefined || expected === undefined || current !== expected) {
            changedSet.add(rel)
        }
    }
    return sortedUnique([...changedSet])
}

function verifyNonAwaitingUnchangedSinceBoundary(repoRoot, effectId, boundarySha, {
    baselineRelativePath = BASELINE_RELATIVE,
    cache = null,
    historyRepo = null,
    effectsRoot = null,
    effectsTreeId = null,
} = {}) {
    if (cache?.nonAwaitingChecks?.has(effectId)) {
        return cache.nonAwaitingChecks.get(effectId)
    }
    const errors = []
    const resolvedRepo = isDirectory(repoRoot) ? fs.realpathSync(repoRoot) : path.resolve(repoRoot)
    const resolvedHistoryRepo = historyRepo !== null
        ? assertDirectoryPath(historyRepo, 'historyRepo')
        : resolvedRepo
    const effectsSpec = resolveEffectsSpecCached(
        { effectsRoot, effectsTreeId },
        resolvedRepo,
        resolvedHistoryRepo,
        cache,
    )
    const explicitEffectsRoot = effectsSpec.explicit ? effectsSpec.effectsRoot : null
    const sharedFiles = effectSharedShaderFiles(
        resolvedRepo,
        effectId,
        effectsSpec.explicit
            ? { effectsRoot: effectsSpec.effectsRoot, effectsTreeId: effectsSpec.effectsTreeId }
            : {},
    )
    const prefix = `shaders/effects/${effectId}/`
    const isSplitMode = effectsSpec.explicit || resolvedHistoryRepo !== resolvedRepo
    let changedFiles = []

    if (isSplitMode) {
        const treeRes = listGitTreeAtCommit(resolvedHistoryRepo, boundarySha, [prefix, ...sharedFiles])
        if (!treeRes.ok) {
            errors.push(`non-awaiting effect ${effectId}: git ls-tree ${boundarySha.slice(0, 8)} failed: ${treeRes.error}`)
            const failed = { ok: false, errors }
            cache?.nonAwaitingChecks?.set(effectId, failed)
            return failed
        }
        changedFiles = catalogChanges(resolvedRepo, effectId, effectsSpec, sharedFiles, treeRes.entries)
    } else {
        const trackedPaths = [prefix, ...sharedFiles]
        const committedRes = runGit(
            resolvedRepo,
            ['diff', '--name-only', `${boundarySha}..HEAD`, '--', ...trackedPaths],
            { allowFailure: true },
        )
        if (committedRes.status !== 0) {
            errors.push(`non-awaiting effect ${effectId}: git diff ${boundarySha.slice(0, 8)}..HEAD failed: ${(committedRes.stderr || '').trim()}`)
            const failed = { ok: false, errors }
            cache?.nonAwaitingChecks?.set(effectId, failed)
            return failed
        }
        const workingRes = runGit(
            resolvedRepo,
            ['diff', '--name-only', boundarySha, '--', ...trackedPaths],
            { allowFailure: true },
        )
        if (workingRes.status !== 0) {
            errors.push(`non-awaiting effect ${effectId}: git diff ${boundarySha.slice(0, 8)} failed: ${(workingRes.stderr || '').trim()}`)
            const failed = { ok: false, errors }
            cache?.nonAwaitingChecks?.set(effectId, failed)
            return failed
        }
        const untrackedRes = runGit(
            resolvedRepo,
            ['ls-files', '--others', '--exclude-standard', '--', ...trackedPaths],
            { allowFailure: true },
        )
        if (untrackedRes.status !== 0) {
            errors.push(`non-awaiting effect ${effectId}: git ls-files failed: ${(untrackedRes.stderr || '').trim()}`)
            const failed = { ok: false, errors }
            cache?.nonAwaitingChecks?.set(effectId, failed)
            return failed
        }
        const committed = committedRes.stdout.trim().split('\n').filter(Boolean)
        const working = workingRes.stdout.trim().split('\n').filter(Boolean)
        const untracked = untrackedRes.stdout.trim().split('\n').filter(Boolean)

        if (untracked.length > 0) {
            errors.push(
                `non-awaiting effect ${effectId} has untracked file(s) since boundary ${boundarySha.slice(0, 8)}: ${untracked.join(', ')}`,
            )
        }
        changedFiles = sortedUnique([...committed, ...working])
    }

    let attestationChanged = false

    for (const relPath of changedFiles) {
        if (!relPath.startsWith(prefix)) {
            errors.push(
                `non-awaiting effect ${effectId} has changed shared shader include ${relPath} since boundary ${boundarySha.slice(0, 8)}`,
            )
            continue
        }
        const sub = relPath.slice(prefix.length)
        const dir = effectDirectory(resolvedRepo, effectId, explicitEffectsRoot)
        const fullPath = path.join(dir, sub)
        if (sub === 'definition.json') {
            const oldDef = readJsonAtCommit(resolvedHistoryRepo, boundarySha, relPath)
            if (!oldDef || !isRegularFile(fullPath)) {
                errors.push(`non-awaiting effect ${effectId} modified ${relPath} since boundary ${boundarySha.slice(0, 8)}`)
                continue
            }
            let newDef
            try {
                newDef = JSON.parse(fs.readFileSync(fullPath, 'utf8'))
            } catch {
                errors.push(`non-awaiting effect ${effectId} has invalid JSON in ${relPath}`)
                continue
            }
            if (!isDeepStrictEqual(stripDeclarativeBoundaryDefFields(oldDef), stripDeclarativeBoundaryDefFields(newDef))) {
                errors.push(
                    `non-awaiting effect ${effectId} modified ${relPath} beyond declarative metadata since boundary ${boundarySha.slice(0, 8)}`,
                )
            }
        } else if (sub === 'definition.js') {
            const shapes = loadExportShapesCached(resolvedRepo, baselineRelativePath, cache)
            const shape = shapes?.get(effectId)
            if (!shape || !isRegularFile(path.join(dir, 'definition.json')) || !isRegularFile(fullPath)) {
                errors.push(`non-awaiting effect ${effectId} modified ${relPath} since boundary ${boundarySha.slice(0, 8)}`)
                continue
            }
            const read = readDefinitionJson(dir, { catalog: true, repoRoot: resolvedRepo })
            if (read.diagnostics.length > 0) {
                errors.push(`non-awaiting effect ${effectId} failed definition.json validation for ${relPath}`)
                continue
            }
            const expected = generateWrapper({ definition: read.definition, ...shape })
            const actual = fs.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n')
            if (actual !== expected) {
                errors.push(
                    `non-awaiting effect ${effectId} modified ${relPath} beyond generated wrapper since boundary ${boundarySha.slice(0, 8)}`,
                )
            }
        } else if (sub === 'parity-case.json') {
            const oldCase = readJsonAtCommit(resolvedHistoryRepo, boundarySha, relPath)
            if (!oldCase || !isRegularFile(fullPath)) {
                errors.push(`non-awaiting effect ${effectId} modified ${relPath} since boundary ${boundarySha.slice(0, 8)}`)
                continue
            }
            let newCase
            try {
                newCase = JSON.parse(fs.readFileSync(fullPath, 'utf8'))
            } catch {
                errors.push(`non-awaiting effect ${effectId} has invalid JSON in ${relPath}`)
                continue
            }
            if (!parityCaseDiffersOnlyByMigrationHeader(oldCase, newCase)) {
                errors.push(
                    `non-awaiting effect ${effectId} modified ${relPath} beyond migration header since boundary ${boundarySha.slice(0, 8)}`,
                )
            }
        } else if (sub === 'parity-attestation.json') {
            attestationChanged = true
        } else {
            errors.push(`non-awaiting effect ${effectId} modified ${relPath} since boundary ${boundarySha.slice(0, 8)}`)
        }
    }

    const result = { ok: errors.length === 0, errors, changedFiles, attestationChanged }
    if (cache?.nonAwaitingChecks) cache.nonAwaitingChecks.set(effectId, result)
    return result
}

/**
 * Replacement verification for a non-awaiting effect whose render case runs
 * through one or more awaiting effects. Verifies every awaiting dependency's
 * replacement check, verifies the target effect's own parity attestation and
 * ratchet compliance, and enforces the inverted boundary invariance check on
 * every non-awaiting effect in the render case (failing closed on any shader,
 * shared include, asset, or non-declarative definition change since the last
 * boundary commit). Reports explicit pass or fail; never skips.
 */
export async function verifyDependentAwaitingReplacement(repoRoot, effectId, renderCase, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0')) {
        throw new TypeError('effectId must be a non-empty string without NUL bytes')
    }
    if (!isPlainRecord(options)) {
        throw new TypeError('verifyDependentAwaitingReplacement options must be a plain object')
    }
    const waveRelativePath = ownOr(options, 'waveRelativePath', W25_WAVES_RELATIVE)
    if (typeof waveRelativePath !== 'string' || !waveRelativePath.trim() || waveRelativePath.includes('\0')) {
        throw new TypeError('waveRelativePath must be a non-empty string without NUL bytes')
    }
    const waveFileOverride = ownOr(options, 'waveFile', null)
    const checkFailures = ownOr(options, 'checkFailures', {})
    if (!isPlainRecord(checkFailures)) {
        throw new TypeError('verifyDependentAwaitingReplacement checkFailures must be a plain object')
    }
    const baselineRelativePath = ownOr(options, 'baselineRelativePath', BASELINE_RELATIVE)
    if (typeof baselineRelativePath !== 'string' || !baselineRelativePath.trim() || baselineRelativePath.includes('\0')) {
        throw new TypeError('baselineRelativePath must be a non-empty string without NUL bytes')
    }
    const cache = ownOr(options, 'cache', null)
    if (cache !== null && !isPlainRecord(cache)) {
        throw new TypeError('verifyDependentAwaitingReplacement cache must be a plain object or null')
    }
    const rawHistoryRepo = ownOr(options, 'historyRepo', null)
    const resolvedHistoryRepo = rawHistoryRepo !== null
        ? assertDirectoryPath(rawHistoryRepo, 'historyRepo')
        : repoRoot
    const effectsSpec = resolveEffectsSpecCached(options, repoRoot, resolvedHistoryRepo, cache)
    const explicitEffectsOpts = effectsSpec.explicit
        ? { effectsRoot: effectsSpec.effectsRoot, effectsTreeId: effectsSpec.effectsTreeId }
        : {}
    const errors = []
    const waveFile = waveFileOverride ?? readW25Waves(repoRoot, waveRelativePath)
    const awaiting = new Set(ownArrayElements(ownProp(waveFile, 'awaiting')))
    const caseEffects = sortedUnique([
        effectId,
        ...ownArrayElements(ownProp(renderCase, 'effects')).filter((id) => typeof id === 'string' && id.length > 0),
    ])
    const awaitingDeps = caseEffects.filter((id) => id !== effectId && awaiting.has(id))
    if (awaitingDeps.length === 0) {
        return {
            ok: false,
            errors: [`${effectId}: render case does not depend on any awaiting effect`],
            awaitingDeps,
        }
    }

    const boundaryCheck = resolveBoundaryForInvariance(resolvedHistoryRepo, waveRelativePath, cache)
    if (!boundaryCheck.ok) {
        return { ok: false, errors: [boundaryCheck.error], awaitingDeps }
    }

    const checkReplacement = async (id, allowFinishedWave) => {
        const key = `${id}:${allowFinishedWave ? '1' : '0'}`
        if (cache?.awaitingResults?.has(key)) return cache.awaitingResults.get(key)
        const result = await verifyAwaitingReplacement(repoRoot, id, {
            waveRelativePath,
            waveFile,
            checkFailures,
            allowFinishedWave,
            historyRepo: rawHistoryRepo,
            cache,
            ...explicitEffectsOpts,
        })
        if (cache?.awaitingResults) cache.awaitingResults.set(key, result)
        return result
    }

    for (const dep of awaitingDeps) {
        const depResult = await checkReplacement(dep, false)
        if (!depResult.ok) {
            errors.push(`awaiting dependency ${dep}: ${depResult.errors.join('; ')}`)
        }
    }

    const selfResult = await checkReplacement(effectId, true)
    if (!selfResult.ok) {
        errors.push(...selfResult.errors)
    }

    for (const nid of caseEffects) {
        if (awaiting.has(nid)) continue
        const invariance = verifyNonAwaitingUnchangedSinceBoundary(repoRoot, nid, boundaryCheck.boundary, {
            baselineRelativePath,
            cache,
            historyRepo: rawHistoryRepo,
            ...explicitEffectsOpts,
        })
        if (!invariance.ok) {
            errors.push(...invariance.errors)
        } else if (nid !== effectId && invariance.attestationChanged) {
            const depSelfResult = await checkReplacement(nid, true)
            if (!depSelfResult.ok) {
                errors.push(`non-awaiting case effect ${nid}: ${depSelfResult.errors.join('; ')}`)
            }
        }
    }

    return { ok: errors.length === 0, errors, awaitingDeps }
}

/**
 * Convenience helper: returns git diff --name-only for a single effect since boundary.
 */
export function changedEffectPathsSince(repoRoot, boundary, effectId) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (typeof boundary !== 'string' || !boundary.trim() || boundary.includes('\0')) {
        throw new TypeError('boundary must be a non-empty string without NUL bytes')
    }
    if (boundary.startsWith('-')) {
        throw new Error(`Invalid git ref: ${boundary} (must not start with flag prefix)`)
    }
    if (typeof effectId !== 'string' || !/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(effectId)) {
        throw new TypeError('effectId must be a valid namespace/name identifier')
    }
    const trackedPaths = [`shaders/effects/${effectId}/`, ...effectSharedShaderFiles(repoRoot, effectId)]
    return execFileSync('git', ['-C', repoRoot, 'diff', '--name-only', `${boundary}..HEAD`, '--', ...trackedPaths], {
        encoding: 'utf8',
    }).split('\n').filter(Boolean)
}
