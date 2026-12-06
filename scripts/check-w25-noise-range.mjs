#!/usr/bin/env node
/**
 * W25 noise-range measurement and check runner.
 *
 *   node scripts/check-w25-noise-range.mjs --effect <id> [--backend webgl2|webgpu|both]
 *   node scripts/check-w25-noise-range.mjs --all [--record-tolerances] [--skip-git-check] [--backend webgl2|webgpu|both]
 */
import fs from 'node:fs'
import path from 'node:path'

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

function flagValue(name) {
    const index = process.argv.indexOf(name)
    return index >= 0 ? process.argv[index + 1] : null
}

async function main() {
    const backend = flagValue('--backend') ?? 'both'
    const single = flagValue('--effect')
    const recordTolerances = process.argv.includes('--record-tolerances')
    const skipGitCheck = process.argv.includes('--skip-git-check')
    const casesDoc = readNoiseRangeCases(REPO_ROOT)
    const waveFile = readW25Waves(REPO_ROOT)

    const hasRecordedTable = Boolean(
        waveFile?.noiseRangeTolerances &&
        typeof waveFile.noiseRangeTolerances === 'object' &&
        Object.keys(waveFile.noiseRangeTolerances).length > 0,
    )
    const requireRecordedTolerance = !recordTolerances && hasRecordedTable

    if (single) {
        const res = await measureEffectNoiseRange(single, {
            repoRoot: REPO_ROOT,
            backend,
            casesDoc,
            recordedTolerances: recordTolerances ? null : waveFile.noiseRangeTolerances?.[single],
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

main().catch((error) => {
    console.error(error?.stack || error?.message || String(error))
    process.exit(1)
})
