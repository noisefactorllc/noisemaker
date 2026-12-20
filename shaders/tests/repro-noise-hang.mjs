// repro-noise-hang.mjs
// Reproduces and times the synth/noise compile hang in real Chrome on Windows.
// This is a debugging tool for the issue tracked in HANDOFF-shader-compile.md.
//
// Usage (from noisemaker repo root, with `npm run dev` already running on :8001):
//   node shaders/tests/repro-noise-hang.mjs                  # both backends, fresh user data dir
//   node shaders/tests/repro-noise-hang.mjs --backend glsl   # one backend
//   node shaders/tests/repro-noise-hang.mjs --warm           # reuse user data dir between runs
//
// Requires Chrome at C:\Program Files\Google\Chrome\Application\chrome.exe.

import { chromium } from 'playwright'
import { mkdtempSync, rmSync, existsSync, mkdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const VIEWER_BASE = 'http://127.0.0.1:8001/demo/shaders/'
const EFFECT = 'synth.noise'
const PIPELINE_READY_TIMEOUT_MS = 90_000
const NOISE_VARIANT_VALUES = [0, 1, 2, 3, 4, 5, 6, 10, 11]
const VALID_BACKENDS = new Set(['glsl', 'wgsl'])

const WARM_DIR = join(tmpdir(), 'noisemaker-repro-warm')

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

export function parseReproArgs(argv = process.argv.slice(2)) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseReproArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string' || argv[i].includes('\0')) {
            throw new TypeError('CLI arguments must be strings without NUL bytes')
        }
    }
    let onlyBackend = null
    let warm = false
    let testVariants = false
    const seen = new Set()
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i]
        if (token === '--backend') {
            if (seen.has('--backend')) {
                throw new Error('Duplicate flag: --backend')
            }
            seen.add('--backend')
            const val = argv[++i]
            if (typeof val !== 'string' || !val.trim() || val.startsWith('-')) {
                throw new Error('--backend requires a value')
            }
            if (!VALID_BACKENDS.has(val)) {
                throw new RangeError(`Invalid --backend value "${val}": expected glsl or wgsl`)
            }
            onlyBackend = val
        } else if (token === '--warm') {
            warm = true
        } else if (token === '--variants') {
            testVariants = true
        } else {
            throw new Error(`Unknown argument: ${token}`)
        }
    }
    const backends = onlyBackend ? [onlyBackend] : ['glsl', 'wgsl']
    return { backends, warm, testVariants }
}

export function buildReproUrl(backend) {
    if (typeof backend !== 'string' || !VALID_BACKENDS.has(backend)) {
        throw new RangeError(`Invalid backend "${formatVal(backend)}": expected glsl or wgsl`)
    }
    return `${VIEWER_BASE}?backend=${backend}&effect=${EFFECT}`
}

export function summarizeCompileLines(lines) {
    if (!Array.isArray(lines)) {
        throw new TypeError('summarizeCompileLines requires an array of strings')
    }
    const parsed = []
    for (let i = 0; i < lines.length; i++) {
        if (!Object.hasOwn(lines, i) || typeof lines[i] !== 'string' || lines[i].includes('\0')) {
            throw new TypeError('summarizeCompileLines entries must be strings without NUL bytes')
        }
        const line = lines[i]
        const match = /\btotal=([^\s]+?)(?:ms\b|$)/.exec(line)
        let total = 0
        if (match) {
            const raw = match[1]
            if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(raw)) {
                throw new RangeError(`Malformed total value in compile line: ${line}`)
            }
            total = Number(raw)
            if (!Number.isFinite(total) || total < 0) {
                throw new RangeError(`Invalid total value in compile line: ${line}`)
            }
        }
        parsed.push({ line, total })
    }
    return parsed.sort((a, b) => b.total - a.total).slice(0, 3)
}

async function runOnce(backend, label, { warm, testVariants }) {
    const url = buildReproUrl(backend)
    const userDataDir = warm ? WARM_DIR : mkdtempSync(join(tmpdir(), 'noisemaker-repro-'))
    console.log(`\n=== ${label} | backend=${backend} | warm=${warm} ===`)
    console.log(`url=${url}`)
    console.log(`userDataDir=${userDataDir}`)

    let ctx = null
    try {
        ctx = await chromium.launchPersistentContext(userDataDir, {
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

        const compileLines = []
        const errors = []

        page.on('console', msg => {
            const text = msg.text()
            if (text.startsWith('[compile-')) {
                compileLines.push(text)
                console.log(`  CONSOLE: ${text}`)
            } else if (msg.type() === 'error') {
                errors.push(text)
                console.log(`  CONSOLE-ERR: ${text}`)
            }
        })
        page.on('pageerror', err => {
            const message = formatVal(err?.message ?? err)
            errors.push(message)
            console.log(`  PAGEERR: ${message}`)
        })
        page.on('crash', () => {
            console.log(`  *** PAGE CRASHED ***`)
        })

        const t0 = Date.now()
        const timings = []

        try {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
            timings.push({ phase: 'dom-loaded', ms: Date.now() - t0 })

            await page.waitForFunction(() => typeof window.__noisemakerCanvasRenderer !== 'undefined', { timeout: 30_000 })
            timings.push({ phase: 'renderer-global-present', ms: Date.now() - t0 })

            await page.waitForFunction(
                () => window.__noisemakerRenderingPipeline !== null && window.__noisemakerRenderingPipeline !== undefined,
                { timeout: PIPELINE_READY_TIMEOUT_MS, polling: 50 }
            )
            timings.push({ phase: 'pipeline-ready', ms: Date.now() - t0 })
        } catch (e) {
            timings.push({ phase: 'TIMEOUT-OR-ERROR', ms: Date.now() - t0, error: formatVal(e?.message ?? e) })
        }

        // If --variants, switch through every distinct NOISE_TYPE via the renderer.compile()
        // path (the same path the dropdown handler will use). Each variant should compile
        // independently and produce its own [compile-glsl ...__NOISE_TYPE_<n>] line.
        if (testVariants) {
            for (const t of NOISE_VARIANT_VALUES) {
                const variantStart = Date.now()
                try {
                    await page.evaluate(async (type) => {
                        const dsl = `search synth, render\n\nnoise(type: ${type}).write(o0)\nrender(o0)`
                        await window.__noisemakerCanvasRenderer.compile(dsl)
                    }, t)
                    console.log(`  variant type=${t}: ${Date.now() - variantStart}ms wall`)
                } catch (e) {
                    console.log(`  variant type=${t}: FAILED in ${Date.now() - variantStart}ms — ${formatVal(e?.message ?? e)}`)
                }
            }
        }

        // Capture GL_RENDERER for ground truth (so we know we hit ANGLE→D3D, not SwiftShader)
        const gpuInfo = await page.evaluate(() => {
            try {
                const backend = typeof window.__noisemakerCurrentBackend === 'function' ? window.__noisemakerCurrentBackend() : null
                const canvas = document.getElementById('canvas')
                const gl = canvas?.getContext('webgl2')
                if (gl) {
                    const ext = gl.getExtension('WEBGL_debug_renderer_info')
                    return {
                        backend,
                        glRenderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
                        glVendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
                        glVersion: gl.getParameter(gl.VERSION),
                    }
                }
                return { backend, glRenderer: 'unknown (no webgl2 ctx — likely wgpu mode)' }
            } catch (e) {
                return { error: e?.message ?? String(e) }
            }
        })

        console.log(`  gpuInfo: ${JSON.stringify(gpuInfo)}`)
        console.log(`  timings: ${timings.map(t => `${t.phase}=${t.ms}ms`).join(' ')}`)
        console.log(`  compileLines (${compileLines.length}):`)
        for (const line of compileLines) console.log(`    ${line}`)
        if (errors.length) console.log(`  errors (${errors.length}):`, errors)

        return { backend, timings, compileLines, errors, gpuInfo }
    } finally {
        if (ctx) {
            try { await ctx.close() } catch { /* already closed */ }
        }
        if (!warm) {
            try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
        }
    }
}

async function main() {
    const { backends, warm, testVariants } = parseReproArgs(process.argv.slice(2))
    if (warm && !existsSync(WARM_DIR)) mkdirSync(WARM_DIR, { recursive: true })
    const results = []

    for (const backend of backends) {
        const r = await runOnce(backend, `RUN ${backend}`, { warm, testVariants })
        results.push(r)
    }

    console.log('\n=== SUMMARY ===')
    for (const r of results) {
        const ready = r.timings.find(t => t.phase === 'pipeline-ready')
        const timeout = r.timings.find(t => t.phase === 'TIMEOUT-OR-ERROR')
        const status = ready ? `ready=${ready.ms}ms` : (timeout ? `TIMEOUT@${timeout.ms}ms (${timeout.error})` : 'unknown')
        console.log(`${r.backend}: ${status} compileLines=${r.compileLines.length} errors=${r.errors.length}`)
        const slowest = summarizeCompileLines(r.compileLines)
        for (const s of slowest) console.log(`  ${s.total}ms: ${s.line}`)
    }
}

if (isDirectEntry()) {
    main().catch(e => {
        console.error(e)
        process.exit(1)
    })
}
