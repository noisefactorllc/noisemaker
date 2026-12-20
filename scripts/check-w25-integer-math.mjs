#!/usr/bin/env node
/**
 * Integer-math catalog scan and ratchet runner.
 *
 * Scans the 2.x shader set for float hashes (`fract(sin(`, `.1031` family,
 * and any hash/random function taking a float/f32/vecN/vecNf/vecN<f32> arg).
 * Also requires each approved discrete parameter to stay `int`, with the list
 * and the rules of check-w25-discrete-ints.mjs, so one list serves both checks.
 *
 *   node scripts/check-w25-integer-math.mjs
 *   node scripts/check-w25-integer-math.mjs --write-expected
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { APPROVED_DISCRETE_INT_PARAMS, checkW25DiscreteInts } from './check-w25-discrete-ints.mjs'
import { effectDirectories, readShaderFiles } from './lib/portable-catalog.mjs'
import {
    REPO_ROOT,
    W25_WAVES_RELATIVE,
    effectSharedShaderFiles,
    evaluateCheckResults,
    hasFloatHash,
    readW25Waves,
    validateW25Ratchet,
} from './lib/w25-waves.mjs'

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function collectShaderEntries(shaders, prefix = '') {
    const out = []
    if (!isPlainRecord(shaders)) return out
    for (const [key, value] of Object.entries(shaders)) {
        const label = prefix ? `${prefix}/${key}` : key
        if (typeof value === 'string') {
            out.push({ file: label, source: value })
        } else if (isPlainRecord(value)) {
            out.push(...collectShaderEntries(value, label))
        }
    }
    return out
}

export async function scanCatalogFloatHashes(repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('scanCatalogFloatHashes requires a non-empty repoRoot path without NUL bytes')
    }
    const effectsRoot = path.join(repoRoot, 'shaders/effects')
    const catalog = effectDirectories(effectsRoot)
    const failingIds = []
    const hitsByEffect = new Map()
    for (const entry of catalog) {
        const dir = entry.directory
        const files = collectShaderEntries(readShaderFiles(dir))
        for (const sharedRel of effectSharedShaderFiles(repoRoot, entry.effectId)) {
            const absShared = path.join(repoRoot, sharedRel)
            if (fs.existsSync(absShared) && fs.statSync(absShared).isFile()) {
                files.push({ file: sharedRel, source: fs.readFileSync(absShared, 'utf8') })
            }
        }
        const hitFiles = files.filter((f) => hasFloatHash(f.source)).map((f) => f.file)
        if (hitFiles.length > 0) {
            failingIds.push(entry.effectId)
            hitsByEffect.set(entry.effectId, hitFiles)
        }
    }
    failingIds.sort()
    return { scanned: catalog.length, failingIds, hitsByEffect }
}

/**
 * The approved discrete parameters that are not `int` in the catalog, or
 * that break the discrete-int rules, as problem lines.
 */
export async function discreteIntProblems(repoRoot = REPO_ROOT, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('discreteIntProblems requires a non-empty repoRoot path without NUL bytes')
    }
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('discreteIntProblems options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const approvedParams = ownOr(opts, 'approvedParams', APPROVED_DISCRETE_INT_PARAMS)
    const result = await checkW25DiscreteInts(repoRoot, { approvedParams })
    return result.violations.map((v) => `discrete int ${v.effectId}.${v.param}: ${v.reason}`)
}

export function parseIntegerMathArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseIntegerMathArgs requires an argument array')
    }
    let writeExpected = false
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('parseIntegerMathArgs entries must be strings')
        }
        const arg = argv[i]
        if (arg === '--write-expected') {
            if (writeExpected) {
                throw new Error('Duplicate argument: --write-expected')
            }
            writeExpected = true
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    return { writeExpected }
}

async function main() {
    const { writeExpected } = parseIntegerMathArgs(process.argv.slice(2))
    const scan = await scanCatalogFloatHashes(REPO_ROOT)

    if (writeExpected) {
        const wavePath = path.join(REPO_ROOT, W25_WAVES_RELATIVE)
        const doc = readW25Waves(REPO_ROOT)
        doc.expectedFailures = {
            ...(doc.expectedFailures || {}),
            integerMath: scan.failingIds,
        }
        fs.writeFileSync(wavePath, `${JSON.stringify(doc, null, 2)}\n`)
        console.log(`Recorded ${scan.failingIds.length} expectedFailures.integerMath IDs in ${W25_WAVES_RELATIVE}`)
        return
    }

    const waveFile = readW25Waves(REPO_ROOT)
    const checkProblems = evaluateCheckResults(waveFile, { integerMath: scan.failingIds })
    const ratchetProblems = await validateW25Ratchet(REPO_ROOT, {
        checkFailures: { integerMath: scan.failingIds },
    })
    const intProblems = await discreteIntProblems(REPO_ROOT)
    const problems = [...new Set([...checkProblems, ...ratchetProblems, ...intProblems])]
    console.log(`Scanned ${scan.scanned} catalog effects for float hashes: ${scan.failingIds.length} failing IDs`)
    console.log(`Checked ${APPROVED_DISCRETE_INT_PARAMS.length} approved discrete int parameters: ${intProblems.length} problems`)
    if (problems.length > 0) {
        for (const p of problems) console.error(`FAILED: ${p}`)
        process.exit(1)
    }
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
