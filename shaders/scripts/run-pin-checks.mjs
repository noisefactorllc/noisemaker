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
import { readdirSync, realpathSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const caseDir = path.resolve(here, '../tests/pin-cases')
const baselineDir = path.resolve(here, '../tests/pin-baselines')
const tool = path.resolve(here, 'pin-effect-pixels.mjs')

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function isRegularFile(targetPath) {
    try {
        return statSync(targetPath).isFile()
    } catch {
        return false
    }
}

export function parseRunPinChecksArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseRunPinChecksArgs requires an argument array')
    }
    let firstArg
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i)) {
            throw new TypeError('CLI arguments must be strings')
        }
        const arg = args[i]
        if (typeof arg !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
        if (i === 0) firstArg = arg
    }
    if (firstArg !== undefined) {
        throw new Error(`Unknown argument: ${firstArg}`)
    }
    return {}
}

export function collectPinCases(casesRoot = caseDir, baselinesRoot = baselineDir) {
    if (typeof casesRoot !== 'string' || !casesRoot.trim() || casesRoot.includes('\0')) {
        throw new TypeError('casesRoot must be a non-empty string without NUL bytes')
    }
    if (typeof baselinesRoot !== 'string' || !baselinesRoot.trim() || baselinesRoot.includes('\0')) {
        throw new TypeError('baselinesRoot must be a non-empty string without NUL bytes')
    }
    return readdirSync(casesRoot, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && entry.name.slice(0, -5).trim().length > 0)
        .map((entry) => entry.name)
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

export function runPinChecks(options = {}) {
    if (!isRecord(options)) {
        throw new TypeError('runPinChecks options must be an object')
    }
    const casesRoot = ownOrDefault(options, 'casesRoot', caseDir)
    const baselinesRoot = ownOrDefault(options, 'baselinesRoot', baselineDir)
    const toolPath = ownOrDefault(options, 'toolPath', tool)
    if (typeof toolPath !== 'string' || !toolPath.trim() || toolPath.includes('\0')) {
        throw new TypeError('toolPath must be a non-empty string without NUL bytes')
    }
    const cases = collectPinCases(casesRoot, baselinesRoot)
    if (cases.length === 0) {
        throw new Error(`No pin cases found in ${casesRoot}`)
    }
    if (!isRegularFile(toolPath)) {
        throw new Error(`Pin check tool is not a regular file: ${toolPath}`)
    }
    let failed = 0
    for (const entry of cases) {
        if (!isRegularFile(entry.baselinePath)) {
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
            const detail = result.error
                ? ` (${result.error.message})`
                : result.signal
                    ? ` (signal ${result.signal})`
                    : ''
            console.error(`PIN CHECK FAILED: ${entry.name}${detail}`)
            failed++
        }
    }
    console.log(failed === 0 ? `\nAll pin checks passed` : `\n${failed} pin check(s) failed`)
    return { total: cases.length, failed }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false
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
