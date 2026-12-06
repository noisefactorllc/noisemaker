#!/usr/bin/env node
/**
 * Integer-math catalog scan and ratchet runner.
 *
 * Scans the 2.x shader set for float hashes (`fract(sin(`, `.1031` family,
 * and any hash/random function taking a float/f32/vecN/vecNf/vecN<f32> arg).
 *
 *   node scripts/check-w25-integer-math.mjs
 *   node scripts/check-w25-integer-math.mjs --write-expected
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

function collectShaderEntries(shaders, prefix = '') {
    const out = []
    for (const [key, value] of Object.entries(shaders || {})) {
        const label = prefix ? `${prefix}/${key}` : key
        if (typeof value === 'string') {
            out.push({ file: label, source: value })
        } else if (value && typeof value === 'object') {
            out.push(...collectShaderEntries(value, label))
        }
    }
    return out
}

export async function scanCatalogFloatHashes(repoRoot = REPO_ROOT) {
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

async function main() {
    const writeExpected = process.argv.includes('--write-expected')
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
    const problems = [...new Set([...checkProblems, ...ratchetProblems])]
    console.log(`Scanned ${scan.scanned} catalog effects for float hashes: ${scan.failingIds.length} failing IDs`)
    if (problems.length > 0) {
        for (const p of problems) console.error(`FAILED: ${p}`)
        process.exit(1)
    }
}

const isEntry = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
if (isEntry) {
    main().catch((error) => {
        console.error(error?.stack || error?.message || String(error))
        process.exit(1)
    })
}
