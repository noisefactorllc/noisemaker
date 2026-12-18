#!/usr/bin/env node
/**
 * Input-texture scheme check for the Portable effect catalog.
 *
 * Verifies every declared surface, volume, and geometry global across the
 * catalog:
 *   - Role-named identifier: `<role>Tex` for surface, `<role>Vol` for volume,
 *     `<role>Geo` for geometry (rejecting bare `tex`, `heightMap`, `source`,
 *     `geoSource`, and `*_tex`).
 *   - `ui.category === "input"` and `ui.control === "surface"`.
 *   - Valid `unset` behavior (`"chain" | "black" | "own" | "named"`) consistent
 *     with `default` and `colorModeUniform`.
 *   - Every `enabledBy.param` references a declared global (never a retired old name).
 *   - Every renamed parameter carries a catalog `paramAliases` entry that
 *     resolves with S007 naming `ALIAS_EOL_DATE` (2028-06-01), plus a matching
 *     `renameParam` entry in `MIGRATION_ENTRIES`.
 *
 *   node scripts/check-w25-input-textures.mjs
 *   node scripts/check-w25-input-textures.mjs --fixture <path>
 *   node scripts/check-w25-input-textures.mjs --write-expected
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { readPortableCatalog } from './lib/portable-catalog.mjs'
import { REPO_ROOT, W25_WAVES_RELATIVE, readW25Waves, validateW25Ratchet } from './lib/w25-waves.mjs'
import { INPUT_TEXTURE_TYPES, UNSET_BEHAVIORS } from '../shaders/src/portable/grammar.js'
import { ALIAS_EOL_DATE } from '../shaders/src/lang/paramAliases.js'
import { MIGRATION_ENTRIES } from '../shaders/src/lang/migration-entries.js'

export const SURFACE_CONTROL_TOKEN = 'surface'
export const INPUT_CATEGORY_TOKEN = 'input'
export const EXPECTED_ALIAS_EOL_DATE = '2028-06-01'

const INPUT_TYPE_SET = new Set(INPUT_TEXTURE_TYPES)
const UNSET_SET = new Set(UNSET_BEHAVIORS)

const EXPECTED_SUFFIX = Object.freeze({
    surface: 'Tex',
    volume: 'Vol',
    geometry: 'Geo',
})

const DISALLOWED_NAMES = new Set(['tex', 'heightMap', 'source', 'geoSource'])

function compareIds(a, b) {
    return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Check whether an input-texture parameter name follows the `<role>Tex` /
 * `<role>Vol` / `<role>Geo` naming scheme.
 *
 * @param {string} name
 * @param {string} type
 * @returns {string|null} Violation description, or null if valid
 */
export function checkInputTextureName(name, type) {
    if (typeof name !== 'string' || name.length === 0) {
        return `input texture parameter name must be a non-empty string`
    }
    if (DISALLOWED_NAMES.has(name)) {
        return `disallowed role-less parameter name '${name}'`
    }
    if (/_tex$/i.test(name)) {
        return `underscored surface name '${name}' must use camelCase '<role>Tex'`
    }
    const suffix = typeof type === 'string' && Object.hasOwn(EXPECTED_SUFFIX, type) ? EXPECTED_SUFFIX[type] : null
    if (!suffix) return null
    if (!name.endsWith(suffix) || name.length <= suffix.length) {
        return `${type} parameter '${name}' must be named '<role>${suffix}'`
    }
    return null
}

/**
 * Validate a single effect definition against the input-texture contract.
 *
 * @param {string} effectId
 * @param {object} definition
 * @param {{ migrationEntries?: object[] }} [options]
 * @returns {{ checkedParams: number, problems: string[] }}
 */
export function checkDefinitionInputTextures(effectId, definition, options = {}) {
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('checkDefinitionInputTextures options must be a plain object')
    }
    const opts = options ?? {}
    const { migrationEntries = MIGRATION_ENTRIES } = opts
    if (!Array.isArray(migrationEntries)) {
        throw new TypeError('checkDefinitionInputTextures migrationEntries must be an array')
    }
    const rawGlobals = definition?.globals
    const globals = rawGlobals && typeof rawGlobals === 'object' && !Array.isArray(rawGlobals) ? rawGlobals : {}
    const problems = []
    let checkedParams = 0

    for (const [param, spec] of Object.entries(globals)) {
        if (!spec || typeof spec !== 'object') continue

        // Ensure enabledBy.param points to an existing global.
        const enabledByParam = spec.ui?.enabledBy?.param
        if (enabledByParam && !Object.hasOwn(globals, enabledByParam)) {
            problems.push(`${effectId}.${param}: ui.enabledBy.param references missing global '${enabledByParam}'`)
        }

        if (!INPUT_TYPE_SET.has(spec.type)) continue
        checkedParams++
        const label = `${effectId}.${param}`

        const nameProblem = checkInputTextureName(param, spec.type)
        if (nameProblem) problems.push(`${label}: ${nameProblem}`)

        if (spec.ui?.category !== INPUT_CATEGORY_TOKEN) {
            problems.push(`${label}: ui.category must be "${INPUT_CATEGORY_TOKEN}" (got ${JSON.stringify(spec.ui?.category)})`)
        }
        if (spec.ui?.control !== SURFACE_CONTROL_TOKEN) {
            problems.push(`${label}: ui.control must be "${SURFACE_CONTROL_TOKEN}" (got ${JSON.stringify(spec.ui?.control)})`)
        }
        if (!UNSET_SET.has(spec.unset)) {
            problems.push(`${label}: unset must be one of ${UNSET_BEHAVIORS.join(', ')} (got ${JSON.stringify(spec.unset)})`)
        } else if (spec.unset === 'named') {
            if (typeof spec.default !== 'string' || !spec.default || spec.default === 'none' || spec.default === 'inputTex') {
                problems.push(`${label}: unset "named" requires a named default resource`)
            }
        } else if (spec.unset === 'black' || spec.unset === 'own') {
            if (spec.default !== undefined && spec.default !== 'none') {
                problems.push(`${label}: unset "${spec.unset}" requires default "none" (got ${JSON.stringify(spec.default)})`)
            }
        } else if (spec.unset === 'chain') {
            const direct = spec.default === 'inputTex'
            const flagged = (spec.default === undefined || spec.default === 'none') && Boolean(spec.colorModeUniform)
            if (!direct && !flagged) {
                problems.push(`${label}: unset "chain" requires default "inputTex" or default "none" with colorModeUniform`)
            }
        }
    }

    // Verify migration entries for this effect match catalog paramAliases and live globals.
    const opName = typeof effectId === 'string' ? effectId.replace('/', '.') : ''
    const rawAliases = definition?.paramAliases
    const aliases = rawAliases && typeof rawAliases === 'object' && !Array.isArray(rawAliases) ? rawAliases : {}
    for (const [oldName, newName] of Object.entries(aliases)) {
        if (!Object.hasOwn(globals, newName)) {
            problems.push(`${effectId}: paramAliases['${oldName}'] targets missing global '${newName}'`)
        }
    }

    const opRenames = Array.isArray(migrationEntries)
        ? migrationEntries.filter(e => e && typeof e === 'object' && e.kind === 'renameParam' && e.op === opName)
        : []
    for (const entry of opRenames) {
        if (!Object.hasOwn(globals, entry.to)) {
            problems.push(`${effectId}: migration renameParam '${entry.from}' -> '${entry.to}' targets missing global`)
        }
        if (!Object.hasOwn(aliases, entry.from) || aliases[entry.from] !== entry.to) {
            problems.push(`${effectId}: migration renameParam '${entry.from}' -> '${entry.to}' is missing matching paramAliases entry`)
        }
    }

    return { checkedParams, problems }
}

/**
 * Audit the entire catalog against the input-texture scheme.
 *
 * @param {string} [repoRoot]
 */
export async function checkCatalogInputTextures(repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string')
    }
    const effectsRoot = path.join(repoRoot, 'shaders/effects')
    const catalog = await readPortableCatalog({ effectsRoot })
    let checkedParams = 0
    const checkedEffects = []
    const failingEffects = []
    const failuresByEffect = {}
    const globalProblems = []

    if (ALIAS_EOL_DATE !== EXPECTED_ALIAS_EOL_DATE) {
        globalProblems.push(`ALIAS_EOL_DATE is '${ALIAS_EOL_DATE}', expected '${EXPECTED_ALIAS_EOL_DATE}'`)
    }

    for (const entry of catalog) {
        const result = checkDefinitionInputTextures(entry.effectId, entry.definition)
        if (result.checkedParams === 0 && result.problems.length === 0) continue
        checkedParams += result.checkedParams
        checkedEffects.push(entry.effectId)
        if (result.problems.length > 0) {
            failingEffects.push(entry.effectId)
            failuresByEffect[entry.effectId] = result.problems
        }
    }

    checkedEffects.sort(compareIds)
    failingEffects.sort(compareIds)

    return {
        checkedParams,
        checkedEffects,
        failingEffects,
        failuresByEffect,
        globalProblems,
    }
}

export function parseInputTextureArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseInputTextureArgs requires an argument array')
    }
    for (const item of argv) {
        if (typeof item !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    const out = { writeExpected: false, skipGitCheck: false, fixture: null }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--write-expected') {
            if (out.writeExpected) {
                throw new Error('--write-expected may only be passed once')
            }
            out.writeExpected = true
        } else if (arg === '--skip-git-check') {
            if (out.skipGitCheck) {
                throw new Error('--skip-git-check may only be passed once')
            }
            out.skipGitCheck = true
        } else if (arg === '--fixture' || (typeof arg === 'string' && arg.startsWith('--fixture='))) {
            if (out.fixture !== null) {
                throw new Error('--fixture may only be passed once')
            }
            const value = arg === '--fixture' ? argv[++i] : arg.slice('--fixture='.length)
            if (typeof value !== 'string' || !value.trim() || value.startsWith('-')) {
                throw new Error('--fixture requires a path to a definition JSON file')
            }
            if (value.includes('\0')) {
                throw new Error('--fixture path must not contain NUL bytes')
            }
            out.fixture = value
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    if (out.fixture !== null && out.writeExpected) {
        throw new Error('--fixture and --write-expected cannot be combined')
    }
    return out
}

async function main() {
    let parsed
    try {
        parsed = parseInputTextureArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error?.message || String(error))
        process.exit(2)
    }
    const { writeExpected, skipGitCheck, fixture } = parsed

    if (fixture !== null) {
        const resolvedPath = path.resolve(REPO_ROOT, fixture)
        const def = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'))
        if (!def || typeof def !== 'object' || Array.isArray(def)) {
            console.error(`FAIL: ${resolvedPath} must contain a JSON object`)
            process.exit(1)
        }
        const id = def.namespace && (def.func || def.name) ? `${def.namespace}/${def.func || def.name}` : path.basename(resolvedPath)
        const result = checkDefinitionInputTextures(id, def)
        if (result.problems.length > 0) {
            for (const problem of result.problems) console.error(`FAIL: ${problem}`)
            process.exit(1)
        }
        console.log(`PASS: ${id} (${result.checkedParams} input parameter(s) checked)`)
        return
    }

    const report = await checkCatalogInputTextures(REPO_ROOT)

    if (report.globalProblems.length > 0) {
        for (const problem of report.globalProblems) console.error(`FAIL: ${problem}`)
        process.exit(1)
    }

    if (writeExpected) {
        const wavePath = path.join(REPO_ROOT, W25_WAVES_RELATIVE)
        const waveFile = readW25Waves(REPO_ROOT)
        if (!waveFile) {
            console.error(`Missing wave file: ${W25_WAVES_RELATIVE}`)
            process.exit(1)
        }
        waveFile.expectedFailures = {
            ...(waveFile.expectedFailures || {}),
            inputTextures: report.failingEffects,
        }
        fs.writeFileSync(wavePath, `${JSON.stringify(waveFile, null, 2)}\n`)
        console.log(`Wrote expectedFailures.inputTextures (${report.failingEffects.length} effect(s)) to ${W25_WAVES_RELATIVE}`)
        return
    }

    const ratchetProblems = await validateW25Ratchet(REPO_ROOT, {
        checkFailures: { inputTextures: report.failingEffects },
        skipGitCheck,
    })

    if (ratchetProblems.length > 0) {
        for (const problem of ratchetProblems) {
            console.error(`FAIL: ${problem}`)
            const idMatch = /^inputTextures: (\S+) failed/.exec(problem)
            if (idMatch && report.failuresByEffect[idMatch[1]]) {
                for (const detail of report.failuresByEffect[idMatch[1]]) {
                    console.error(`  - ${detail}`)
                }
            }
        }
        process.exit(1)
    }

    console.log(`PASS: checked ${report.checkedParams} input-texture parameters across ${report.checkedEffects.length} effects (${report.failingEffects.length} in expectedFailures.inputTextures)`)
}

function isDirectEntry() {
    if (!process.argv[1]) return false
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
    }
}

if (isDirectEntry()) {
    main().catch((error) => {
        console.error(error?.stack || error?.message || String(error))
        process.exit(1)
    })
}
