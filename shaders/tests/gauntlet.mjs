// gauntlet.mjs
// Times every effect's first-compile in real Chrome on Windows so we can find
// the next compile-hang hotspots after Knob 2. Same real-Chrome Playwright
// pattern as repro-noise-hang.mjs (channel='chrome', headless=false), but
// iterates over the entire effects manifest.
//
// Usage (from noisemaker repo root, with `npm run dev` running on :8001):
//   node shaders/tests/gauntlet.mjs                            # glsl, all effects
//   node shaders/tests/gauntlet.mjs --backend wgsl             # wgsl, all effects
//   node shaders/tests/gauntlet.mjs --backend both             # both backends
//   node shaders/tests/gauntlet.mjs --limit 20                 # first 20 effects only
//   node shaders/tests/gauntlet.mjs --filter classicNoisedeck  # only effects whose id contains the string
//   node shaders/tests/gauntlet.mjs --csv out.csv              # write per-program rows to CSV

import { chromium } from 'playwright'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const MANIFEST_PATH = join(REPO_ROOT, 'shaders', 'effects', 'manifest.json')

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const VIEWER_BASE = 'http://127.0.0.1:8001/demo/shaders/'
// Cap waits aggressively. We already know anything >25s is broken on Windows
// Chrome — we don't need precise timing past that, just a "yes it's broken" flag.
// Without these caps, a single hang-effect can chew up 90+ seconds.
const PIPELINE_TIMEOUT_MS = 25_000
const NAV_TIMEOUT_MS = 15_000
const RENDERER_GLOBAL_TIMEOUT_MS = 10_000
// Effects we know have unusual entry points / require multi-effect pipelines.
// The demo viewer's selectEffect handles this for us via buildDslSource, but a
// few categories require external resources (mesh files, midi, audio) that
// won't work in this offline gauntlet — skip them upfront.
const SKIP = new Set([
    'render/meshLoader', // needs an OBJ file
    'render/meshRender', // ditto
    'synth/media',       // needs camera/video input
    'synth/scope',       // needs audio input
    'synth/spectrum',    // needs audio input
    'synth/roll',        // needs midi input
])

const VALID_BACKENDS = new Set(['glsl', 'wgsl'])
const RESERVED_COMPILE_KEYS = new Set(['kind', 'programId', '__proto__', 'constructor', 'prototype'])

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

export function parseGauntletArgs(argv = process.argv.slice(2)) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseGauntletArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    let backendArg = 'glsl'
    let limit = 0
    let filter = null
    let csvPath = null
    let verbose = false
    const seen = new Set()
    const readValue = (flagName, idx) => {
        if (seen.has(flagName)) {
            throw new Error(`Duplicate flag: ${flagName}`)
        }
        seen.add(flagName)
        const val = argv[idx + 1]
        if (typeof val !== 'string' || !val.trim() || (val.startsWith('-') && !(flagName === '--limit' && /^-\d/.test(val)))) {
            throw new Error(`${flagName} requires a value`)
        }
        if (val.includes('\0')) {
            throw new Error(`${flagName} value must not contain NUL bytes`)
        }
        return val
    }
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i]
        if (token === '--backend') {
            backendArg = readValue('--backend', i++)
        } else if (token === '--limit') {
            const raw = readValue('--limit', i++)
            if (!/^\d+$/.test(raw.trim())) {
                throw new RangeError(`--limit must be a non-negative integer (got ${raw})`)
            }
            const parsed = Number(raw.trim())
            if (!Number.isSafeInteger(parsed) || parsed < 0) {
                throw new RangeError(`--limit must be a non-negative safe integer (got ${raw})`)
            }
            limit = parsed
        } else if (token === '--filter') {
            filter = readValue('--filter', i++)
        } else if (token === '--csv') {
            csvPath = readValue('--csv', i++)
        } else if (token === '--verbose') {
            verbose = true
        } else {
            throw new Error(`Unknown argument: ${token}`)
        }
    }
    if (backendArg !== 'glsl' && backendArg !== 'wgsl' && backendArg !== 'both') {
        throw new RangeError(`Invalid --backend value "${backendArg}": expected glsl, wgsl, or both`)
    }
    const backends = backendArg === 'both' ? ['glsl', 'wgsl'] : [backendArg]
    return { backends, limit, filter, csvPath, verbose }
}

function loadEffects({ filter, limit }) {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
    let ids = Object.keys(manifest).sort()
    if (filter) ids = ids.filter(id => id.includes(filter))
    ids = ids.filter(id => !SKIP.has(id))
    if (limit > 0) ids = ids.slice(0, limit)
    return ids
}

export function urlForEffect(effectId, backend) {
    if (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0')) {
        throw new TypeError('urlForEffect requires a non-empty effectId string without NUL bytes')
    }
    if (typeof backend !== 'string' || !VALID_BACKENDS.has(backend)) {
        throw new RangeError(`Invalid backend "${formatVal(backend)}": expected glsl or wgsl`)
    }
    // Demo viewer expects '.' separator, not '/'
    const eff = effectId.replace('/', '.')
    return `${VIEWER_BASE}?backend=${backend}&effect=${encodeURIComponent(eff)}`
}

// Each compile line looks like:
//   [compile-glsl node_0_noise__NOISE_TYPE_10] vs=0.2 fs=2.0 link=0.0 status=147.1ms total=149.3ms src=17907b
//   [compile-wgsl-render node_0_noise] module=0.1ms info=27.3ms pipeline=0.0ms total=28.0ms src=18681b
//   [compile-wgsl-compute node_0_xxx] module=... info=... pipeline=... total=... src=...
export function parseCompileLine(text) {
    if (typeof text !== 'string') {
        throw new TypeError('parseCompileLine requires a string')
    }
    const m = /^\[compile-(glsl|wgsl-render|wgsl-compute)\s+([^\]]+)\]\s+(.+)$/.exec(text)
    if (!m) return null
    const [, kind, programId, rest] = m
    const fields = Object.create(null)
    for (const part of rest.split(/\s+/)) {
        const eq = part.indexOf('=')
        if (eq < 0) continue
        const key = part.slice(0, eq)
        if (!key || RESERVED_COMPILE_KEYS.has(key)) continue
        let val = part.slice(eq + 1)
        if (val.endsWith('ms')) {
            const numStr = val.slice(0, -2)
            if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(numStr)) {
                throw new RangeError(`Malformed millisecond field ${key}=${val}`)
            }
            const parsed = Number(numStr)
            if (!Number.isFinite(parsed) || parsed < 0) {
                throw new RangeError(`Invalid millisecond field ${key}=${val}`)
            }
            val = parsed
        } else if (val.endsWith('b')) {
            const numStr = val.slice(0, -1)
            if (!/^\d+$/.test(numStr)) {
                throw new RangeError(`Malformed byte field ${key}=${val}`)
            }
            const parsed = Number(numStr)
            if (!Number.isSafeInteger(parsed)) {
                throw new RangeError(`Invalid byte field ${key}=${val}`)
            }
            val = parsed
        } else if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(val)) {
            const parsed = Number(val)
            if (!Number.isFinite(parsed)) {
                throw new RangeError(`Non-finite numeric field ${key}=${val}`)
            }
            val = parsed
        }
        fields[key] = val
    }
    return { ...fields, kind, programId }
}

async function runGauntlet(backend, effects, verbose = false) {
    const userDataDir = mkdtempSync(join(tmpdir(), 'noisemaker-gauntlet-'))
    console.log(`\n=== gauntlet | backend=${backend} | effects=${effects.length} ===`)
    console.log(`userDataDir=${userDataDir}`)

    const ctx = await chromium.launchPersistentContext(userDataDir, {
        executablePath: CHROME_PATH,
        headless: false,
        viewport: { width: 1280, height: 900 },
        args: [
            '--enable-unsafe-webgpu',
            '--use-angle=d3d11',
            '--enable-gpu-rasterization',
            '--ignore-gpu-blocklist',
        ],
    })

    const page = ctx.pages()[0] || (await ctx.newPage())

    // Per-effect state. Mutate from inside the console listener.
    let currentEffect = null
    const collected = new Map() // effectId -> { compileLines: [], errors: [] }

    page.on('console', msg => {
        const text = msg.text()
        if (!currentEffect) return
        const slot = collected.get(currentEffect)
        if (!slot) return
        if (text.startsWith('[compile-')) {
            const parsed = parseCompileLine(text)
            slot.compileLines.push({ raw: text, parsed })
        } else if (msg.type() === 'error') {
            slot.errors.push(text)
        }
    })
    page.on('pageerror', err => {
        if (!currentEffect) return
        const slot = collected.get(currentEffect)
        if (slot) slot.errors.push(`pageerror: ${err.message}`)
    })
    page.on('crash', () => {
        console.log(`  *** PAGE CRASHED on ${currentEffect} ***`)
        if (currentEffect) {
            const slot = collected.get(currentEffect)
            if (slot) slot.crashed = true
        }
    })

    const results = []

    for (let i = 0; i < effects.length; i++) {
        const effectId = effects[i]
        currentEffect = effectId
        collected.set(effectId, { compileLines: [], errors: [], crashed: false })

        const url = urlForEffect(effectId, backend)
        const t0 = Date.now()
        let pipelineMs = null
        let timedOut = false
        let navError = null

        try {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS })
            await page.waitForFunction(
                () => typeof window.__noisemakerCanvasRenderer !== 'undefined',
                { timeout: RENDERER_GLOBAL_TIMEOUT_MS }
            )
            await page.waitForFunction(
                () => window.__noisemakerRenderingPipeline !== null && window.__noisemakerRenderingPipeline !== undefined,
                { timeout: PIPELINE_TIMEOUT_MS, polling: 50 }
            )
            pipelineMs = Date.now() - t0
        } catch (e) {
            timedOut = e.message.includes('Timeout') || e.message.includes('exceeded')
            navError = e.message
            pipelineMs = Date.now() - t0
        }

        // If the pipeline timed out OR completed but no compile log arrived yet,
        // poll briefly for the [compile-...] line associated with the effect's
        // main program. Capped low so the gauntlet finishes in reasonable time;
        // for effects that exceed this we just report TIMEOUT (which already
        // tells us they're broken — precise time isn't needed for triage).
        const STRAGGLER_WAIT_MS = 5_000
        const stragglerStart = Date.now()
        while (Date.now() - stragglerStart < STRAGGLER_WAIT_MS) {
            const slot = collected.get(effectId)
            const hasMainProgram = slot.compileLines.some(l => l.parsed && !l.parsed.programId.includes('blit'))
            if (hasMainProgram) break
            try {
                await page.waitForTimeout(250)
            } catch {
                break // page died, give up
            }
        }
        // Final settle to flush any trailing compile messages
        try { await page.waitForTimeout(50) } catch {}

        const slot = collected.get(effectId)
        // Compute the worst per-program total compile cost across all compile lines
        // for this effect (filtering out the cheap blit compiles which are shared infra).
        const programTotals = slot.compileLines
            .filter(l => l.parsed && !l.parsed.programId.includes('blit'))
            .map(l => l.parsed.total ?? 0)
        const worstProgramMs = programTotals.length ? Math.max(...programTotals) : 0
        const sumProgramMs = programTotals.reduce((a, b) => a + b, 0)

        const status = slot.crashed
            ? 'CRASH'
            : timedOut ? 'TIMEOUT'
            : navError ? 'NAV_ERR'
            : 'ok'

        results.push({
            effectId,
            status,
            pipelineMs,
            worstProgramMs,
            sumProgramMs,
            programCount: programTotals.length,
            errorCount: slot.errors.length,
            compileLines: slot.compileLines.map(l => l.raw),
            errors: slot.errors,
            navError,
        })

        // One-line per-effect summary on stdout
        const flag = status !== 'ok' ? `[${status}] ` : ''
        const errMark = slot.errors.length ? ` errors=${slot.errors.length}` : ''
        const verboseLines = verbose && slot.compileLines.length
            ? '\n      ' + slot.compileLines.map(l => l.raw).join('\n      ')
            : ''
        console.log(`  ${String(i + 1).padStart(3)}/${effects.length}  ${flag}${effectId.padEnd(40)} pipeline=${pipelineMs}ms worst=${worstProgramMs.toFixed(0)}ms progs=${programTotals.length}${errMark}${verboseLines}`)
    }

    await ctx.close()
    try { rmSync(userDataDir, { recursive: true, force: true }) } catch {}

    return results
}

function printHotspotReport(backend, results) {
    console.log(`\n=== HOTSPOTS (${backend}) — sorted by worst per-program compile time ===`)
    const sorted = [...results].sort((a, b) => b.worstProgramMs - a.worstProgramMs)
    const top = sorted.slice(0, 30)
    for (const r of top) {
        const flag = r.status !== 'ok' ? `[${r.status}] ` : ''
        const slowest = r.compileLines.find(l => parseCompileLine(l)?.total === r.worstProgramMs) || ''
        console.log(`  ${flag}${r.effectId.padEnd(40)} worst=${r.worstProgramMs.toFixed(0)}ms sum=${r.sumProgramMs.toFixed(0)}ms`)
        if (slowest) console.log(`    ${slowest}`)
    }

    // Highlight failures separately so they're not buried
    const failures = results.filter(r => r.status !== 'ok' || r.errorCount > 0)
    if (failures.length) {
        console.log(`\n=== FAILURES (${backend}) — ${failures.length} effects ===`)
        for (const f of failures) {
            console.log(`  [${f.status}] ${f.effectId} (errors=${f.errorCount})${f.navError ? ' ' + f.navError.split('\n')[0] : ''}`)
            if (f.errors.length) {
                for (const e of f.errors.slice(0, 3)) console.log(`    ${e}`)
            }
        }
    }

    // Summary stats
    const ok = results.filter(r => r.status === 'ok').length
    const slowOnes = results.filter(r => r.worstProgramMs > 1000)
    console.log(`\n=== SUMMARY (${backend}) ===`)
    console.log(`  total=${results.length} ok=${ok} failed=${results.length - ok}`)
    console.log(`  programs >1000ms=${slowOnes.length}, >500ms=${results.filter(r => r.worstProgramMs > 500).length}, >200ms=${results.filter(r => r.worstProgramMs > 200).length}`)
}

export function writeCsv(filePath, results, backend) {
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
        throw new TypeError('writeCsv requires a non-empty path string without NUL bytes')
    }
    if (!Array.isArray(results)) {
        throw new TypeError('writeCsv requires a results array')
    }
    if (typeof backend !== 'string' || !VALID_BACKENDS.has(backend)) {
        throw new RangeError(`Invalid backend "${formatVal(backend)}": expected glsl or wgsl`)
    }
    const rows = ['backend,effect,status,pipeline_ms,worst_program_ms,sum_program_ms,program_count,error_count,compile_lines']
    for (let i = 0; i < results.length; i++) {
        if (!Object.hasOwn(results, i)) {
            throw new TypeError('writeCsv results array must not contain sparse holes')
        }
        const r = results[i]
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
            throw new TypeError('writeCsv result entries must be objects')
        }
        const effectId = Object.hasOwn(r, 'effectId') ? r.effectId : undefined
        const status = Object.hasOwn(r, 'status') ? r.status : undefined
        if (typeof effectId !== 'string' || !effectId.trim() || /[,\r\n"\0]/.test(effectId)) {
            throw new TypeError(`writeCsv requires an own safe non-empty string effectId (got ${formatVal(effectId)})`)
        }
        if (typeof status !== 'string' || !status.trim() || /[,\r\n"\0]/.test(status)) {
            throw new TypeError(`writeCsv requires an own safe non-empty string status (got ${formatVal(status)})`)
        }
        const metrics = Object.create(null)
        for (const key of ['pipelineMs', 'worstProgramMs', 'sumProgramMs']) {
            const val = Object.hasOwn(r, key) ? r[key] : undefined
            if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
                throw new RangeError(`writeCsv requires non-negative finite numeric ${key} (got ${formatVal(val)})`)
            }
            metrics[key] = val
        }
        for (const key of ['programCount', 'errorCount']) {
            const val = Object.hasOwn(r, key) ? r[key] : undefined
            if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) {
                throw new RangeError(`writeCsv requires non-negative safe integer ${key} (got ${formatVal(val)})`)
            }
            metrics[key] = val
        }
        const rawCompileLines = Object.hasOwn(r, 'compileLines') ? r.compileLines : undefined
        const compileLines = []
        if (rawCompileLines !== undefined) {
            if (!Array.isArray(rawCompileLines)) {
                throw new TypeError('writeCsv compileLines must be an array of strings when provided')
            }
            for (let j = 0; j < rawCompileLines.length; j++) {
                if (!Object.hasOwn(rawCompileLines, j) || typeof rawCompileLines[j] !== 'string' || rawCompileLines[j].includes('\0')) {
                    throw new TypeError('writeCsv compileLines entries must be dense strings')
                }
                compileLines.push(rawCompileLines[j])
            }
        }
        const compileLinesEscaped = compileLines.join(' || ').replace(/"/g, '""')
        rows.push(`${backend},${effectId},${status},${metrics.pipelineMs},${metrics.worstProgramMs.toFixed(1)},${metrics.sumProgramMs.toFixed(1)},${metrics.programCount},${metrics.errorCount},"${compileLinesEscaped}"`)
    }
    writeFileSync(filePath, rows.join('\n') + '\n', { flag: 'a' })
}

async function main() {
    const { backends, limit, filter, csvPath, verbose } = parseGauntletArgs(process.argv.slice(2))
    const effects = loadEffects({ filter, limit })
    if (effects.length === 0) {
        console.error('No effects matched.')
        process.exit(1)
    }
    if (csvPath) {
        // Truncate header on first write
        writeFileSync(csvPath, '')
    }

    for (const backend of backends) {
        const results = await runGauntlet(backend, effects, verbose)
        printHotspotReport(backend, results)
        if (csvPath) writeCsv(csvPath, results, backend)
    }
}

if (isDirectEntry()) {
    main().catch(e => {
        console.error(e)
        process.exit(1)
    })
}
