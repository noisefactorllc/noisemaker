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
    evaluateCheckResults,
    readW25Waves,
    validateW25Ratchet,
} from './lib/w25-waves.mjs'

const VALID_BACKENDS = new Set(['webgl2', 'webgpu', 'both'])

export function parseNoiseRangeArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseNoiseRangeArgs requires an argument array')
    }
    const out = {
        backend: 'both',
        single: null,
        all: false,
        recordTolerances: false,
        skipGitCheck: false,
    }
    const readValue = (flag, index) => {
        const value = argv[index + 1]
        if (typeof value !== 'string' || !value.trim() || value.startsWith('-')) {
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
        const arg = argv[i]
        if (typeof arg !== 'string') {
            throw new TypeError('parseNoiseRangeArgs requires string arguments')
        }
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
    return out
}

async function main() {
    const { backend, single, recordTolerances, skipGitCheck } = parseNoiseRangeArgs(process.argv.slice(2))
    const casesDoc = readNoiseRangeCases(REPO_ROOT)
    const waveFile = readW25Waves(REPO_ROOT)

    const hasRecordedTable = Boolean(
        waveFile?.noiseRangeTolerances &&
        typeof waveFile.noiseRangeTolerances === 'object' &&
        Object.keys(waveFile.noiseRangeTolerances).length > 0,
    )
    const requireRecordedTolerance = !recordTolerances && hasRecordedTable

    if (single) {
        const recordedTable = waveFile?.noiseRangeTolerances && typeof waveFile.noiseRangeTolerances === 'object'
            ? waveFile.noiseRangeTolerances
            : null
        const recordedForSingle = recordedTable && Object.hasOwn(recordedTable, single)
            ? recordedTable[single]
            : undefined
        const res = await measureEffectNoiseRange(single, {
            repoRoot: REPO_ROOT,
            backend,
            casesDoc,
            recordedTolerances: recordTolerances ? null : recordedForSingle,
            requireRecordedTolerance,
        })
        console.log(JSON.stringify(res, null, 2))
        if (!res.passed) process.exit(1)
        return
    }

    const targets = waveFile.scopeSets.noiseRange
    const run = await measureCatalogNoiseRange({
        repoRoot: REPO_ROOT,
        ids: targets,
        backend,
        casesDoc,
        recordedTolerancesMap: recordTolerances ? null : waveFile.noiseRangeTolerances,
        requireRecordedTolerance,
        log: (line) => console.log(line),
    })

    if (recordTolerances) {
        const tolerances = { ...(waveFile.noiseRangeTolerances || {}) }
        for (const res of run.results) {
            tolerances[res.effectId] = Object.fromEntries(
                res.backends.map((b) => [b.backend, b.measuredTolerances]),
            )
        }
        const updated = {
            ...waveFile,
            expectedFailures: {
                ...(waveFile.expectedFailures || {}),
                noiseRange: run.failingIds,
            },
            noiseRangeTolerances: tolerances,
        }
        fs.writeFileSync(path.join(REPO_ROOT, W25_WAVES_RELATIVE), `${JSON.stringify(updated, null, 2)}\n`)
        console.log(`Recorded noiseRangeTolerances (${Object.keys(tolerances).length}) and expectedFailures.noiseRange (${run.failingIds.length})`)
        return
    }

    const problems = skipGitCheck
        ? evaluateCheckResults(waveFile, { noiseRange: run.failingIds })
        : await validateW25Ratchet(REPO_ROOT, { checkFailures: { noiseRange: run.failingIds } })
    console.log(`Checked ${run.targets.length} noise-range effects (${backend}): ${run.failingIds.length} failing IDs`)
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
