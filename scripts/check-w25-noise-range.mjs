#!/usr/bin/env node
/**
 * W25 noise-range measurement and check runner.
 *
 *   node scripts/check-w25-noise-range.mjs --effect <id> [--backend webgl2|webgpu|both]
 *   node scripts/check-w25-noise-range.mjs --all [--record-tolerances] [--skip-git-check] [--backend webgl2|webgpu|both]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    REPO_ROOT,
    measureCatalogNoiseRange,
    measureEffectNoiseRange,
    readNoiseRangeCases,
} from './lib/w25-noise-range.mjs'
import {
    W25_WAVES_RELATIVE,
    readW25Waves,
    validateW25Ratchet,
} from './lib/w25-waves.mjs'

const VALID_BACKENDS = new Set(['webgl2', 'webgpu', 'both'])

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function parseNoiseRangeArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseNoiseRangeArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i)) continue
        if (typeof argv[i] !== 'string') {
            throw new TypeError('parseNoiseRangeArgs requires string arguments')
        }
        if (argv[i].includes('\0')) {
            throw new Error('CLI arguments must not contain NUL bytes')
        }
    }
    const out = {
        backend: 'both',
        single: null,
        all: false,
        recordTolerances: false,
        skipGitCheck: false,
    }
    const readValue = (flag, index) => {
        if (!Object.hasOwn(argv, index + 1)) {
            throw new Error(`${flag} requires a value`)
        }
        const value = argv[index + 1]
        if (typeof value !== 'string') {
            throw new TypeError('parseNoiseRangeArgs requires string arguments')
        }
        if (!value.trim() || value.startsWith('-')) {
            throw new Error(`${flag} requires a value`)
        }
        if (value.includes('\0')) {
            throw new Error(`${flag} value must be without NUL bytes`)
        }
        return value
    }
    const seen = new Set()
    const claimFlag = (flag) => {
        if (seen.has(flag)) {
            throw new Error(`Duplicate argument: ${flag}`)
        }
        seen.add(flag)
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('parseNoiseRangeArgs requires string arguments')
        }
        const arg = argv[i]
        if (arg === '--all') {
            claimFlag(arg)
            out.all = true
        } else if (arg === '--record-tolerances') {
            claimFlag(arg)
            out.recordTolerances = true
        } else if (arg === '--skip-git-check') {
            claimFlag(arg)
            out.skipGitCheck = true
        } else if (arg === '--effect') {
            claimFlag(arg)
            out.single = readValue('--effect', i++)
        } else if (arg === '--backend') {
            claimFlag(arg)
            const value = readValue('--backend', i++)
            if (!VALID_BACKENDS.has(value)) {
                throw new Error(`Invalid --backend '${value}' (expected webgl2, webgpu, or both)`)
            }
            out.backend = value
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    if (out.all && out.single !== null) {
        throw new Error('--all cannot be combined with --effect')
    }
    if (out.single !== null && out.skipGitCheck) {
        throw new Error('--skip-git-check cannot be combined with --effect')
    }
    if (out.recordTolerances && out.skipGitCheck) {
        throw new Error('--skip-git-check cannot be combined with --record-tolerances')
    }
    return out
}

export function resolveNoiseRangeTargets(waveFile, options = {}) {
    if (!isPlainRecord(options)) {
        throw new TypeError('resolveNoiseRangeTargets requires an options object')
    }
    const recordTolerances = ownProp(options, 'recordTolerances') === true
    if (recordTolerances && !isPlainRecord(waveFile)) {
        throw new Error(`${W25_WAVES_RELATIVE} must exist and contain a JSON object`)
    }
    const scopeSets = ownProp(waveFile, 'scopeSets')
    const targets = ownProp(scopeSets, 'noiseRange')
    if (!Array.isArray(targets)) {
        throw new Error(`${W25_WAVES_RELATIVE} scopeSets.noiseRange must be an array of effect IDs`)
    }
    for (let i = 0; i < targets.length; i++) {
        if (!Object.hasOwn(targets, i) || typeof targets[i] !== 'string' || !targets[i].trim() || targets[i].includes('\0')) {
            throw new Error(`${W25_WAVES_RELATIVE} scopeSets.noiseRange entries must be non-empty strings without NUL bytes`)
        }
    }
    return targets
}

export function withNoiseRangeMeasurements(waveFile, results, failingIds) {
    if (!isPlainRecord(waveFile)) throw new Error(`${W25_WAVES_RELATIVE} must exist and contain a JSON object`)
    const previous = ownProp(waveFile, 'noiseRangeTolerances')
    const tolerances = { ...(isPlainRecord(previous) ? previous : {}) }
    for (const { effectId, backends } of results) {
        const recorded = ownProp(tolerances, effectId)
        tolerances[effectId] = {
            ...(isPlainRecord(recorded) ? recorded : {}),
            ...Object.fromEntries(backends.map(b => [b.backend, b.measuredTolerances])),
        }
    }
    const updated = { ...waveFile, noiseRangeTolerances: tolerances }
    // Only a full catalog run on both backends can replace the failure set.
    if (failingIds !== undefined) {
        const expected = ownProp(waveFile, 'expectedFailures')
        updated.expectedFailures = { ...(isPlainRecord(expected) ? expected : {}), noiseRange: failingIds }
    }
    return updated
}

function writeMeasurements(waveFile, results, failingIds) {
    const updated = withNoiseRangeMeasurements(waveFile, results, failingIds)
    fs.writeFileSync(path.join(REPO_ROOT, W25_WAVES_RELATIVE), `${JSON.stringify(updated, null, 2)}\n`)
}

export function noiseRangeProblems(waveFile, failingIds, skipGitCheck) {
    return validateW25Ratchet(REPO_ROOT, { waveFile, skipGitCheck, checkFailures: { noiseRange: failingIds } })
}

async function main() {
    const { backend, single, recordTolerances, skipGitCheck } = parseNoiseRangeArgs(process.argv.slice(2))
    const casesDoc = readNoiseRangeCases(REPO_ROOT)
    const waveFile = readW25Waves(REPO_ROOT)

    const recordedTolerances = ownProp(waveFile, 'noiseRangeTolerances')
    const hasRecordedTable = Boolean(
        isPlainRecord(recordedTolerances) &&
        Object.keys(recordedTolerances).length > 0,
    )
    const requireRecordedTolerance = !recordTolerances && hasRecordedTable

    if (single) {
        const recordedForSingle = ownProp(recordedTolerances, single)
        const res = await measureEffectNoiseRange(single, {
            repoRoot: REPO_ROOT,
            backend,
            casesDoc,
            recordedTolerances: recordTolerances ? null : recordedForSingle,
            requireRecordedTolerance,
        })
        console.log(JSON.stringify(res, null, 2))
        if (!res.passed) process.exit(1)
        if (recordTolerances) writeMeasurements(waveFile, [res])
        return
    }

    const targets = resolveNoiseRangeTargets(waveFile, { recordTolerances })
    const run = await measureCatalogNoiseRange({
        repoRoot: REPO_ROOT,
        ids: targets,
        backend,
        casesDoc,
        recordedTolerancesMap: recordTolerances ? null : recordedTolerances,
        requireRecordedTolerance,
        log: (line) => console.log(line),
    })

    if (recordTolerances) {
        writeMeasurements(waveFile, run.results, backend === 'both' ? run.failingIds : undefined)
        console.log(`Recorded noiseRangeTolerances for ${run.results.length} effects (${backend})`)
        return
    }

    const problems = await noiseRangeProblems(waveFile, run.failingIds, skipGitCheck)
    console.log(`Checked ${run.targets.length} noise-range effects (${backend}): ${run.failingIds.length} failing IDs`)
    if (problems.length > 0) {
        for (const p of problems) console.error(`FAILED: ${p}`)
        process.exit(1)
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

if (isDirectEntry()) {
    main().catch((error) => {
        console.error(error?.stack || error?.message || String(error))
        process.exit(1)
    })
}
