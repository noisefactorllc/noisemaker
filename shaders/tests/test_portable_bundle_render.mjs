#!/usr/bin/env node
// Check the catalog baseline against the built bundles on one backend.
//
//   node shaders/tests/test_portable_bundle_render.mjs --bundles <dir|url> --backend webgl2|webgpu
//
// --bundles is the dist/ that `npm run bundle:shaders` builds (an unpacked
// noisemaker-shaders artifact) or the base URL of a published version. Each
// effect's render case (shaders/tests/fixtures/portable/render-cases.json) is
// checked by shaders/scripts/pin-effect-pixels.mjs. It compares each frame
// from the built bundles to the pin recorded from source on this GPU. While
// effects await new pins, report their replacement checks separately.
//
// --effects <id,...> limits the run to the IDs named, for diagnosis.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASELINE_RELATIVE, PINS_RELATIVE, REPO_ROOT, RENDER_CASES_RELATIVE, pinPath } from '../../scripts/audit-portable-migration.mjs'

const PIN_TOOL = path.join(REPO_ROOT, 'shaders/scripts/pin-effect-pixels.mjs')

function parseArgs(argv) {
    const args = { bundles: null, backend: null, effects: null }
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index]
        const value = () => {
            if (argv[index + 1] === undefined) throw new Error(`${arg} needs a value`)
            return argv[++index]
        }
        if (arg === '--bundles') args.bundles = value()
        else if (arg === '--backend') args.backend = value()
        else if (arg === '--effects') {
            args.effects = value().split(',').filter(Boolean)
            // An empty list would render nothing and pass.
            if (!args.effects.length) throw new Error('--effects needs one or more IDs')
        } else throw new Error(`unknown argument ${arg}`)
    }
    if (!args.bundles) throw new Error('--bundles <dir|url> is required')
    if (!['webgl2', 'webgpu'].includes(args.backend)) throw new Error('--backend webgl2|webgpu is required')
    if (!/^https?:/.test(args.bundles)) {
        args.bundles = path.resolve(args.bundles)
        if (!fs.existsSync(path.join(args.bundles, 'effects'))) throw new Error(`${args.bundles} holds no effects/ directory`)
    }
    return args
}

export function bundleResults(ids, result, log = () => {}) {
    const remaining = new Set(ids)
    const rendered = []
    const awaiting = []
    const dependent = []
    const problems = []
    for (const line of (result.stdout || '').split(/\r?\n/)) {
        const ok = /^ok (\S+)(?: \((awaiting replacement|dependent awaiting replacement: [^)]+)\))?$/.exec(line)
        const failed = /^FAILED (\S+): (.*)$/.exec(line)
        if (!ok && !failed) {
            if (/^(ok|FAILED)\b/.test(line)) problems.push(`Invalid pin result: ${line}`)
            continue
        }
        const id = (ok ?? failed)[1]
        if (!remaining.delete(id)) {
            problems.push(`Unexpected or duplicate pin result: ${line}`)
        } else if (failed) {
            problems.push(`${id}: ${failed[2]}`)
        } else if (!ok[2]) {
            rendered.push(id)
        } else if (ok[2] === 'awaiting replacement') {
            awaiting.push(id)
        } else {
            dependent.push(id)
        }
        log(failed ? `FAILED ${id}` : line)
    }
    for (const id of remaining) problems.push(`${id}: pin check did not complete`)
    if (result.status !== 0) {
        const detail = result.error?.message || result.signal || `${result.stdout || ''}${result.stderr || ''}`.trim().split('\n').slice(-4).join(' | ')
        problems.push(`the pin tool failed: ${detail}`)
    }
    const summary = `bundle renders=${rendered.length}, awaiting replacements=${awaiting.length}, dependent replacements=${dependent.length}`
    return { rendered, awaiting, dependent, problems, summary }
}

function main() {
    const args = parseArgs(process.argv.slice(2))
    const baseline = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, BASELINE_RELATIVE), 'utf8'))
    const casesFile = path.join(REPO_ROOT, RENDER_CASES_RELATIVE)
    const cases = JSON.parse(fs.readFileSync(casesFile, 'utf8')).cases
    const unknown = (args.effects ?? []).filter(id => !baseline.effectIds.includes(id))
    if (unknown.length) throw new Error(`not in the catalog baseline: ${unknown.join(', ')}`)
    const targets = [...new Set(args.effects ?? baseline.effectIds)]
    const problems = []
    const renderable = []
    for (const id of targets) {
        if (!cases[id]) problems.push(`${id}: it has no render case`)
        else if (!fs.existsSync(pinPath(REPO_ROOT, id))) problems.push(`${id}: it has no pin`)
        else renderable.push(id)
    }
    // The pin tool only starts a browser for cases that need a frame comparison.
    const pins = path.join(REPO_ROOT, PINS_RELATIVE)
    const result = spawnSync(process.execPath, [PIN_TOOL, '--case', casesFile, '--entries', renderable.join(','), '--pins', pins, '--bundles', args.bundles, '--backend', args.backend],
        { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    const checks = bundleResults(renderable, result, console.log)
    problems.push(...checks.problems)
    console.log(`\nBundle checks for ${args.bundles} on ${args.backend} (${targets.length} requested)\n${checks.summary}`)
    if (problems.length) {
        for (const problem of problems) console.error(`  FAIL: ${problem}`)
        return 1
    }
    return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        process.exitCode = main()
    } catch (error) {
        console.error(`Error: ${error.message}`)
        process.exitCode = 2
    }
}
