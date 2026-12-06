#!/usr/bin/env node
/**
 * W25 loop-level check runner.
 *
 *   node scripts/check-w25-loops.mjs --scan
 *   node scripts/check-w25-loops.mjs --write-expected
 *   node scripts/check-w25-loops.mjs --effect <id> [--backend webgl2|webgpu|both] [--level noise|exact] [--frames N] [--warmup-steps K]
 */
import fs from 'node:fs'
import path from 'node:path'

import {
    REPO_ROOT,
    checkEffectLoop,
    scanCatalogLoopTerms,
} from './lib/w25-loop-check.mjs'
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
    const writeExpected = process.argv.includes('--write-expected')
    const effectId = flagValue('--effect')

    if (writeExpected) {
        const scan = await scanCatalogLoopTerms(REPO_ROOT)
        const wavePath = path.join(REPO_ROOT, W25_WAVES_RELATIVE)
        const doc = readW25Waves(REPO_ROOT)
        doc.expectedFailures = {
            ...(doc.expectedFailures || {}),
            looping: scan.failingIds,
        }
        fs.writeFileSync(wavePath, `${JSON.stringify(doc, null, 2)}\n`)
        console.log(`Recorded ${scan.failingIds.length} expectedFailures.looping IDs in ${W25_WAVES_RELATIVE}`)
        return
    }

    if (effectId) {
        const backend = flagValue('--backend') ?? 'both'
        const levelOverride = flagValue('--level')
        const dsl = flagValue('--dsl')
        const frames = Number.parseInt(flagValue('--frames') ?? '600', 10)
        const warmupSteps = Number.parseInt(flagValue('--warmup-steps') ?? '2', 10)
        const result = await checkEffectLoop(REPO_ROOT, effectId, {
            dsl: dsl ?? undefined,
            levelOverride: levelOverride ?? null,
            backend,
            frames,
            warmupSteps,
        })
        console.log(JSON.stringify(result, null, 2))
        if (!result.passed) process.exit(1)
        return
    }

    const scan = await scanCatalogLoopTerms(REPO_ROOT)
    const waveFile = readW25Waves(REPO_ROOT)
    const checkProblems = evaluateCheckResults(waveFile, { looping: scan.failingIds })
    const ratchetProblems = await validateW25Ratchet(REPO_ROOT, {
        checkFailures: { looping: scan.failingIds },
    })
    const problems = [...new Set([...checkProblems, ...ratchetProblems])]
    console.log(`Scanned ${scan.scanned} looping-scope effects: ${scan.failingIds.length} failing IDs`)
    for (const id of scan.failingIds) {
        const first = scan.failures.get(id)[0]
        console.log(`  ${id}: ${first.file}:${first.line} [${first.rule}]`)
    }
    if (problems.length > 0) {
        for (const problem of problems) console.error(`FAILED: ${problem}`)
        process.exit(1)
    }
}

main().catch((error) => {
    console.error(error?.stack || error?.message || String(error))
    process.exit(1)
})
