#!/usr/bin/env node
/**
 * W25 loop-level check runner.
 *
 *   node scripts/check-w25-loops.mjs [--backend webgl2|webgpu|both] [--warmup-steps K]
 *   node scripts/check-w25-loops.mjs --write-expected [--backend both] [--warmup-steps K]
 *   node scripts/check-w25-loops.mjs --effect <id> [--backend webgl2|webgpu|both] [--level noise|exact] [--frames N] [--warmup-steps K]
 *   node scripts/check-w25-loops.mjs --scan   (advisory static lint only; does not drive the ratchet)
 */
import fs from 'node:fs'
import path from 'node:path'

import {
    REPO_ROOT,
    checkCatalogLoops,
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
    const scanOnly = process.argv.includes('--scan')
    const effectId = flagValue('--effect')
    const backend = flagValue('--backend') ?? 'both'
    const frames = Number.parseInt(flagValue('--frames') ?? '600', 10)
    const warmupSteps = Number.parseInt(flagValue('--warmup-steps') ?? '2', 10)

    if (scanOnly) {
        const scan = await scanCatalogLoopTerms(REPO_ROOT)
        console.log(`Advisory static scan of ${scan.scanned} looping-scope effects: ${scan.failingIds.length} pattern hits`)
        for (const id of scan.failingIds) {
            const first = scan.failures.get(id)[0]
            console.log(`  ${id}: ${first.file}:${first.line} [${first.rule}]`)
        }
        return
    }

    if (effectId) {
        const levelOverride = flagValue('--level')
        const dsl = flagValue('--dsl')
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

    const run = await checkCatalogLoops(REPO_ROOT, {
        backend,
        frames,
        warmupSteps,
        log: (line) => console.log(line),
    })

    // An existing endpoint failure cannot excuse a retrace, a masked seam
    // or a failing independent control.
    const playbackProblems = run.results.filter(result => result.error || result.playbackFindings.length || result.backends.some(b =>
        (b.motion.kind === 'time-even' && !b.motion.review) || b.motion.isolated?.passed === false ||
        (!b.motion.wrap.passed && b.pixelsAbove2 === 0) || b.controls.some(control => !control.passed)
    )).map(r => `${r.effectId} failed the motion check`)

    if (writeExpected) {
        if (playbackProblems.length) {
            throw new Error('Cannot record a playback or harness failure as an expected endpoint failure')
        }
        const wavePath = path.join(REPO_ROOT, W25_WAVES_RELATIVE)
        const doc = readW25Waves(REPO_ROOT)
        doc.expectedFailures = {
            ...(doc.expectedFailures || {}),
            looping: run.failingIds,
        }
        fs.writeFileSync(wavePath, `${JSON.stringify(doc, null, 2)}\n`)
        console.log(`Recorded ${run.failingIds.length} dual-backend expectedFailures.looping IDs in ${W25_WAVES_RELATIVE}`)
        return
    }

    const waveFile = readW25Waves(REPO_ROOT)
    const checkProblems = evaluateCheckResults(waveFile, { looping: run.failingIds })
    const ratchetProblems = await validateW25Ratchet(REPO_ROOT, {
        checkFailures: { looping: run.failingIds },
    })
    const problems = [...new Set([...playbackProblems, ...checkProblems, ...ratchetProblems])]
    console.log(`Checked ${run.checked} effects (${backend}): ${run.failingIds.length} failing IDs`)
    if (problems.length > 0) {
        for (const problem of problems) console.error(`FAILED: ${problem}`)
        process.exit(1)
    }
}

main().catch((error) => {
    console.error(error?.stack || error?.message || String(error))
    process.exit(1)
})
