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
    W25_WAVES_RELATIVE,
    computeW25ScopeAndWaves,
} from '../../scripts/lib/w25-waves.mjs'

export async function buildW25WaveDocument(repoRoot = REPO_ROOT, existing = null) {
    const { scopeSets, classicNoisedeckCourses, waves } = await computeW25ScopeAndWaves(repoRoot)
    const doc = {
        schemaVersion: 1,
        through: existing && Object.prototype.hasOwnProperty.call(existing, 'through') ? existing.through : null,
        scopeSets,
        classicNoisedeckCourses,
        waves,
        awaiting: Array.isArray(existing?.awaiting) ? existing.awaiting : [],
        expectedFailures:
            existing?.expectedFailures && typeof existing.expectedFailures === 'object' && !Array.isArray(existing.expectedFailures)
                ? existing.expectedFailures
                : {},
    }
    if (existing?.noiseRangeTolerances && typeof existing.noiseRangeTolerances === 'object' && !Array.isArray(existing.noiseRangeTolerances)) {
        doc.noiseRangeTolerances = existing.noiseRangeTolerances
    }
    return doc
}

export async function checkW25WavesFile(repoRoot = REPO_ROOT, relativePath = W25_WAVES_RELATIVE) {
    const full = path.join(repoRoot, relativePath)
    if (!fs.existsSync(full)) {
        return { ok: false, reason: `missing ${relativePath}` }
    }
    const current = JSON.parse(fs.readFileSync(full, 'utf8'))
    const expected = await buildW25WaveDocument(repoRoot, current)
    if (!isDeepStrictEqual(current, expected)) {
        return { ok: false, reason: `${relativePath} differs from regenerated 2.x scope sets and waves` }
    }
    const serialized = `${JSON.stringify(expected, null, 2)}\n`
    if (fs.readFileSync(full, 'utf8') !== serialized) {
        return { ok: false, reason: `${relativePath} formatting differs from canonical output` }
    }
    return { ok: true, document: current }
}

async function main() {
    const args = process.argv.slice(2)
    const write = args.includes('--write')
    const check = args.includes('--check') || !write
    const full = path.join(REPO_ROOT, W25_WAVES_RELATIVE)

    if (write) {
        const existing = fs.existsSync(full) ? JSON.parse(fs.readFileSync(full, 'utf8')) : null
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

const isEntry = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
if (isEntry) {
    main().catch((error) => {
        console.error(error?.stack || error?.message || String(error))
        process.exit(1)
    })
}
