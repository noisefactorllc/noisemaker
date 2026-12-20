#!/usr/bin/env node
/**
 * Generate or verify W25's wave file (shaders/tests/fixtures/w25/waves.json)
 * from the 2.x JSON-sourced catalog and manifest.json.
 *
 *   node shaders/scripts/generate-w25-waves.mjs --write
 *   node shaders/scripts/generate-w25-waves.mjs --check
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import {
    REPO_ROOT,
    THROUGH_VALUES,
    W25_WAVES_RELATIVE,
    computeW25ScopeAndWaves,
} from '../../scripts/lib/w25-waves.mjs'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)

function isDirectory(targetPath) {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

export async function buildW25WaveDocument(repoRoot = REPO_ROOT, existing = null) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (existing !== null && existing !== undefined && !isRecord(existing)) {
        throw new TypeError('existing wave document must be a plain object')
    }
    const existingObj = isRecord(existing) ? existing : null
    const rawThrough = ownProp(existingObj, 'through')
    if (rawThrough !== undefined && !THROUGH_VALUES.includes(rawThrough)) {
        throw new TypeError('existing wave document through must be null or one of F, A, B, C, D, E')
    }
    const rawAwaiting = ownProp(existingObj, 'awaiting')
    if (rawAwaiting !== undefined && !Array.isArray(rawAwaiting)) {
        throw new TypeError('existing wave document awaiting must be an array')
    }
    let awaiting = []
    if (Array.isArray(rawAwaiting)) {
        awaiting = []
        for (let i = 0; i < rawAwaiting.length; i++) {
            if (!Object.hasOwn(rawAwaiting, i)) {
                throw new TypeError('existing wave document awaiting must not contain sparse holes')
            }
            awaiting.push(rawAwaiting[i])
        }
    }
    const rawExpectedFailures = ownProp(existingObj, 'expectedFailures')
    if (rawExpectedFailures !== undefined && !isRecord(rawExpectedFailures)) {
        throw new TypeError('existing wave document expectedFailures must be a plain object')
    }
    const rawNoiseRangeTolerances = ownProp(existingObj, 'noiseRangeTolerances')
    if (rawNoiseRangeTolerances !== undefined && !isRecord(rawNoiseRangeTolerances)) {
        throw new TypeError('existing wave document noiseRangeTolerances must be a plain object')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`buildW25WaveDocument requires an existing repoRoot directory: ${repoRoot}`)
    }
    const { scopeSets, classicNoisedeckCourses, waves } = await computeW25ScopeAndWaves(repoRoot)
    const doc = {
        schemaVersion: 1,
        through: rawThrough === undefined ? null : rawThrough,
        scopeSets,
        classicNoisedeckCourses,
        waves,
        awaiting,
        expectedFailures: isRecord(rawExpectedFailures) ? rawExpectedFailures : {},
    }
    if (isRecord(rawNoiseRangeTolerances)) {
        doc.noiseRangeTolerances = rawNoiseRangeTolerances
    }
    return doc
}

export function parseGenerateW25WavesArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseGenerateW25WavesArgs requires an argument array')
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    let write = false
    let check = false
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === '--write') {
            if (write) throw new Error('--write may only be passed once')
            write = true
        } else if (arg === '--check') {
            if (check) throw new Error('--check may only be passed once')
            check = true
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    if (write && check) {
        throw new Error('--write and --check cannot be combined')
    }
    return { write, check: check || !write }
}

export async function checkW25WavesFile(repoRoot = REPO_ROOT, relativePath = W25_WAVES_RELATIVE) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\0')) {
        throw new TypeError('relativePath must be a non-empty string without NUL bytes')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`checkW25WavesFile requires an existing repoRoot directory: ${repoRoot}`)
    }
    const full = path.join(repoRoot, relativePath)
    let stat
    try {
        stat = fs.statSync(full)
    } catch {
        return { ok: false, reason: `missing ${relativePath}` }
    }
    if (!stat.isFile()) {
        return { ok: false, reason: `${relativePath} is not a regular file` }
    }
    const raw = fs.readFileSync(full, 'utf8')
    let current
    try {
        current = JSON.parse(raw)
    } catch (error) {
        return { ok: false, reason: `${relativePath} contains invalid JSON: ${error?.message || String(error)}` }
    }
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
        return { ok: false, reason: `${relativePath} root must be a JSON object` }
    }
    const expected = await buildW25WaveDocument(repoRoot, current)
    if (!isDeepStrictEqual(current, expected)) {
        return { ok: false, reason: `${relativePath} differs from regenerated 2.x scope sets and waves` }
    }
    const serialized = `${JSON.stringify(expected, null, 2)}\n`
    if (raw.replace(/\r\n/g, '\n') !== serialized) {
        return { ok: false, reason: `${relativePath} formatting differs from canonical output` }
    }
    return { ok: true, document: current }
}

async function main() {
    let parsed
    try {
        parsed = parseGenerateW25WavesArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error?.message || String(error))
        process.exit(2)
    }
    const { write, check } = parsed
    const full = path.join(REPO_ROOT, W25_WAVES_RELATIVE)

    if (write) {
        let existing = null
        if (fs.existsSync(full)) {
            if (!fs.statSync(full).isFile()) {
                throw new Error(`${W25_WAVES_RELATIVE} is not a regular file`)
            }
            existing = JSON.parse(fs.readFileSync(full, 'utf8'))
        }
        const doc = await buildW25WaveDocument(REPO_ROOT, existing)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, `${JSON.stringify(doc, null, 2)}\n`)
        console.log(`Wrote ${W25_WAVES_RELATIVE}`)
        return
    }

    if (check) {
        const result = await checkW25WavesFile(REPO_ROOT, W25_WAVES_RELATIVE)
        if (!result.ok) {
            console.error(result.reason)
            process.exit(1)
        }
        console.log(`${W25_WAVES_RELATIVE} matches regenerated 2.x scope sets and waves`)
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    main().catch((error) => {
        console.error(error?.stack || error?.message || String(error))
        process.exit(1)
    })
}
