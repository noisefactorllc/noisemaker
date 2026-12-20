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
import { fileURLToPath } from 'node:url'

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

const VALID_BACKENDS = new Set(['webgl2', 'webgpu', 'both'])
const VALID_LEVELS = new Set(['noise', 'exact'])

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function parseLoopCheckArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseLoopCheckArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i)) continue
        if (typeof argv[i] !== 'string') {
            throw new TypeError('parseLoopCheckArgs entries must be strings')
        }
        if (argv[i].includes('\0')) {
            throw new Error('CLI arguments must not contain NUL bytes')
        }
    }
    const out = {
        writeExpected: false,
        scanOnly: false,
        effectId: null,
        backend: 'both',
        frames: 600,
        warmupSteps: 2,
        levelOverride: null,
        dsl: null,
    }
    const readValue = (flag, index, { allowNegative = false } = {}) => {
        if (!Object.hasOwn(argv, index + 1)) {
            throw new Error(`${flag} requires a value`)
        }
        const value = argv[index + 1]
        if (typeof value !== 'string') {
            throw new TypeError('parseLoopCheckArgs entries must be strings')
        }
        if (
            !value.trim()
            || (allowNegative ? value.startsWith('--') : value.startsWith('-'))
        ) {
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
            throw new TypeError('parseLoopCheckArgs entries must be strings')
        }
        const arg = argv[i]
        if (arg === '--write-expected') {
            claimFlag(arg)
            out.writeExpected = true
        } else if (arg === '--scan') {
            claimFlag(arg)
            out.scanOnly = true
        } else if (arg === '--effect') {
            claimFlag(arg)
            out.effectId = readValue('--effect', i++)
        } else if (arg === '--backend') {
            claimFlag(arg)
            const value = readValue('--backend', i++)
            if (!VALID_BACKENDS.has(value)) {
                throw new Error(`Invalid --backend '${value}' (expected webgl2, webgpu, or both)`)
            }
            out.backend = value
        } else if (arg === '--level') {
            claimFlag(arg)
            const value = readValue('--level', i++)
            if (!VALID_LEVELS.has(value)) {
                throw new Error(`Invalid --level '${value}' (expected noise or exact)`)
            }
            out.levelOverride = value
        } else if (arg === '--dsl') {
            claimFlag(arg)
            out.dsl = readValue('--dsl', i++)
        } else if (arg === '--frames') {
            claimFlag(arg)
            const raw = readValue('--frames', i++, { allowNegative: true })
            const parsed = Number(raw)
            if (!/^\d+$/.test(raw) || !Number.isSafeInteger(parsed) || parsed < 1) {
                throw new Error(`Invalid --frames '${raw}' (expected positive integer)`)
            }
            out.frames = parsed
        } else if (arg === '--warmup-steps') {
            claimFlag(arg)
            const raw = readValue('--warmup-steps', i++, { allowNegative: true })
            const parsed = Number(raw)
            if (!/^\d+$/.test(raw) || !Number.isSafeInteger(parsed)) {
                throw new Error(`Invalid --warmup-steps '${raw}' (expected non-negative integer)`)
            }
            out.warmupSteps = parsed
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    if (out.scanOnly && out.writeExpected) {
        throw new Error('--scan cannot be combined with --write-expected')
    }
    if (out.scanOnly && out.effectId !== null) {
        throw new Error('--scan cannot be combined with --effect')
    }
    if (out.writeExpected && out.effectId !== null) {
        throw new Error('--write-expected cannot be combined with --effect')
    }
    if (out.effectId === null && out.levelOverride !== null) {
        throw new Error('--level requires --effect')
    }
    if (out.effectId === null && out.dsl !== null) {
        throw new Error('--dsl requires --effect')
    }
    return out
}

export function assertWritableWaveFile(doc) {
    if (!isPlainRecord(doc)) {
        throw new Error(`${W25_WAVES_RELATIVE} must exist and contain a JSON object`)
    }
    return doc
}

async function main() {
    const {
        writeExpected,
        scanOnly,
        effectId,
        backend,
        frames,
        warmupSteps,
        levelOverride,
        dsl,
    } = parseLoopCheckArgs(process.argv.slice(2))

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

    if (writeExpected) {
        assertWritableWaveFile(readW25Waves(REPO_ROOT))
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
        const doc = assertWritableWaveFile(readW25Waves(REPO_ROOT))
        const existingExpected = ownProp(doc, 'expectedFailures')
        doc.expectedFailures = {
            ...(isPlainRecord(existingExpected) ? existingExpected : {}),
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
