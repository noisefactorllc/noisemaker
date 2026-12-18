#!/usr/bin/env node
/**
 * Run every pin case in shaders/tests/pin-cases/ against its committed
 * baseline in shaders/tests/pin-baselines/.
 *
 * A pin compares an effect's rendered output on each backend against that
 * backend's own prior self — never cross-backend (the two readbacks return
 * opposite row orders; cross-backend identity is the parity attestations'
 * job). This is the regression gate for the legacy volumetric renderers,
 * including the voxel branch the one-case-per-effect attestation schema
 * cannot exercise.
 *
 * Needs a real GPU and system Chrome, like test:shaders:visual. Re-baseline
 * deliberately with:
 *   node shaders/scripts/pin-effect-pixels.mjs --case <case> --out <baseline>
 */
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const caseDir = path.resolve(here, '../tests/pin-cases')
const baselineDir = path.resolve(here, '../tests/pin-baselines')
const tool = path.resolve(here, 'pin-effect-pixels.mjs')

export function parseRunPinChecksArgs(args = []) {
    if (args.length > 0) {
        throw new Error(`Unknown argument: ${args[0]}`)
    }
    return {}
}

export function collectPinCases(casesRoot = caseDir, baselinesRoot = baselineDir) {
    return readdirSync(casesRoot)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((file) => {
            const name = file.replace(/\.json$/, '')
            return {
                name,
                casePath: path.join(casesRoot, file),
                baselinePath: path.join(baselinesRoot, `${name}.pin.json`),
            }
        })
}

export function runPinChecks({ casesRoot = caseDir, baselinesRoot = baselineDir, toolPath = tool } = {}) {
    const cases = collectPinCases(casesRoot, baselinesRoot)
    if (cases.length === 0) {
        throw new Error(`No pin cases found in ${casesRoot}`)
    }
    let failed = 0
    for (const entry of cases) {
        if (!existsSync(entry.baselinePath)) {
            console.error(`PIN CHECK FAILED: ${entry.name} (missing baseline ${entry.baselinePath})`)
            failed++
            continue
        }
        const result = spawnSync(
            process.execPath,
            [toolPath, '--case', entry.casePath, '--check', entry.baselinePath],
            { stdio: 'inherit' }
        )
        if (result.error || result.status !== 0) {
            console.error(`PIN CHECK FAILED: ${entry.name}`)
            failed++
        }
    }
    console.log(failed === 0 ? `\nAll pin checks passed` : `\n${failed} pin check(s) failed`)
    return { total: cases.length, failed }
}

function isDirectEntry(argv1 = process.argv[1]) {
    if (!argv1) return false
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    try {
        parseRunPinChecksArgs(process.argv.slice(2))
    } catch (err) {
        console.error(err?.message || String(err))
        process.exit(2)
    }
    const { failed } = runPinChecks()
    if (failed > 0) process.exit(1)
}
