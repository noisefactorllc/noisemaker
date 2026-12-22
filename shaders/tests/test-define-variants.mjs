// Smoke test: walks every define-flagged param on each effect-under-test
// through every legal value via the ProgramState test hook and verifies each
// recompile produces a valid program (no link/compile errors).
//
// Coverage model: parameters are walked sequentially (additive), not
// Cartesian-product. Each setValue swaps one knob against the cumulative
// state, so a typo in any single `#elif MACRO == N` branch is caught by the
// pass over that param's value list. Cross-variant interactions (e.g.
// COLOR_MODE=4 × LOOP_OFFSET=210) are not exercised — add those manually if
// a regression appears that needs full-matrix coverage.
//
// Replaces the older test-noise-variants.mjs which only covered
// classicNoisedeck/noise.
import { chromium } from 'playwright'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// An interrupted run must not leave the browser process tree behind:
// Playwright's own SIGTERM handler closes its browsers but never exits, and
// its SIGINT handler races this test's teardown. These close what this test
// owns and then exit. The 'exit' listener is the last-resort fallback for the
// process.exit() paths below, where only synchronous work still runs.
let activeContext = null
let activeReleaseServer = null
let activeUserDataDir = null
let shuttingDown = false

async function shutdownAndExit(code) {
    if (shuttingDown) return
    shuttingDown = true
    const context = activeContext
    const release = activeReleaseServer
    const userDataDir = activeUserDataDir
    activeContext = null
    activeReleaseServer = null
    activeUserDataDir = null
    try {
        await context?.close()
    } catch {
        // Already closed.
    }
    if (userDataDir) {
        try {
            rmSync(userDataDir, { recursive: true, force: true })
        } catch {
            // Already removed.
        }
    }
    try {
        await release?.()
    } catch {
        // Server already released.
    }
    process.exit(code)
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

export function parseDefineVariantsArgs(argv = process.argv.slice(2)) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseDefineVariantsArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i)) {
            throw new TypeError('parseDefineVariantsArgs arguments must be strings without NUL bytes')
        }
        const arg = argv[i]
        if (typeof arg !== 'string' || arg.includes('\0')) {
            throw new TypeError('parseDefineVariantsArgs arguments must be strings without NUL bytes')
        }
        throw new Error(`Unknown argument: ${arg}`)
    }
    return {}
}

export function formatVariantError(err) {
    if (err && typeof err === 'object') {
        try {
            if (typeof err.message === 'string') {
                return err.message.split('\n')[0]
            }
        } catch {
            // Fall through to safe stringification.
        }
    }
    if (typeof err === 'symbol') return err.toString()
    try {
        return String(err).split('\n')[0]
    } catch {
        try {
            return Object.prototype.toString.call(err)
        } catch {
            return '[unprintable]'
        }
    }
}

export function buildVariantViewerUrl(viewerBase, effect) {
    if (typeof viewerBase !== 'string' || !viewerBase.trim() || viewerBase !== viewerBase.trim() || viewerBase.includes('\0')) {
        throw new TypeError('buildVariantViewerUrl requires a non-empty viewerBase URL string')
    }
    if (typeof effect !== 'string' || !effect.trim() || effect !== effect.trim() || effect.includes('\0')) {
        throw new TypeError('buildVariantViewerUrl requires a non-empty effect string without NUL bytes')
    }
    let parsed
    try {
        parsed = new URL(viewerBase)
    } catch {
        throw new TypeError(`buildVariantViewerUrl requires a valid viewerBase URL (got ${viewerBase})`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new RangeError(`buildVariantViewerUrl requires an http or https viewerBase URL (got ${parsed.protocol})`)
    }
    if (parsed.username || parsed.password) {
        throw new RangeError('buildVariantViewerUrl requires a viewerBase URL without embedded credentials')
    }
    if (parsed.search || parsed.hash || viewerBase.includes('?') || viewerBase.includes('#')) {
        throw new RangeError('buildVariantViewerUrl requires a viewerBase URL without query or hash')
    }
    return `${viewerBase}?backend=glsl&effect=${encodeURIComponent(effect)}`
}

export function filterVariantErrors(errors) {
    if (!Array.isArray(errors)) {
        throw new TypeError('filterVariantErrors requires an array of error strings')
    }
    const filtered = []
    for (let i = 0; i < errors.length; i++) {
        if (!Object.hasOwn(errors, i)) {
            throw new TypeError('filterVariantErrors entries must be strings without NUL bytes')
        }
        const item = errors[i]
        if (typeof item !== 'string' || item.includes('\0')) {
            throw new TypeError('filterVariantErrors entries must be strings without NUL bytes')
        }
        if (!/passive event/i.test(item)) {
            filtered.push(item)
        }
    }
    return filtered
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return resolve(argv1) === resolve(fileURLToPath(import.meta.url))
    }
}

// Each entry: { effect: 'namespace.func', variants: [{ param, values }, ...] }
export const SUITES = [
    {
        effect: 'synth.noise',
        variants: [
            { param: 'colorMode', values: [0, 1, 2, 3, 4] },
            { param: 'loopOffset', values: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 200, 210, 300, 400, 410] },
            { param: 'type', values: [0, 1, 2, 3, 4, 5, 6, 10, 11] },
        ],
    },
    {
        effect: 'classicNoisedeck.effects',
        variants: [
            // every effect kernel: 0/100/110/200/210/220/230 + convolution kernels
            { param: 'effect', values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 100, 110, 120, 200, 210, 220, 230, 300, 301] },
            { param: 'flip', values: [0, 1, 2, 3, 11, 12, 13, 14, 15, 16, 17, 18] },
        ],
    },
    {
        effect: 'classicNoisedeck.shapes3d',
        variants: [
            { param: 'shapeA', values: [10, 20, 30, 31, 40, 50, 60, 70, 80] },
            { param: 'shapeB', values: [10, 20, 30, 31, 40, 50, 60, 70, 80] },
            { param: 'blendMode', values: [10, 20, 25, 26, 30, 40, 50, 51] },
        ],
    },
    {
        effect: 'filter.cellRefract',
        variants: [
            { param: 'shape', values: [0, 1, 2, 3, 4, 6] },
            { param: 'kernel', values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 100, 110, 120] },
        ],
    },
    {
        effect: 'classicNoisedeck.bitEffects',
        // Coverage note: this walk is additive, not product. `mode` flips to 1
        // in the first sub-walk, and the subsequent FORMULA/COLOR_SCHEME/INTERP
        // iterations all run with mode stuck at 1 (the last value in its
        // list). That still exercises every #elif branch in those cascades for
        // compile-correctness because bitField() and bitValue() live at file
        // scope — the GLSL preprocessor selects and compiles the chosen FORMULA
        // branch regardless of MODE, so the body is reachable by the compiler
        // even if it's dead at runtime. Same reasoning in reverse for
        // MASK_FORMULA/MASK_COLOR_SCHEME landing under mode=1 (the live half).
        // If you reorder this list, preserve that invariant or add an explicit
        // mode reset between the two halves.
        variants: [
            // mode picks bitField (0) vs bitMask (1) — the outer MODE split
            { param: 'mode', values: [0, 1] },
            // MODE==0 path: formula (6), colorScheme (15), interp (2)
            { param: 'formula', values: [0, 1, 2, 3, 4, 5] },
            { param: 'colorScheme', values: [0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 14, 15, 20] },
            { param: 'interp', values: [0, 1] },
            // MODE==1 path: maskFormula (4), maskColorScheme (4)
            { param: 'maskFormula', values: [10, 11, 20, 30] },
            { param: 'maskColorScheme', values: [0, 1, 2, 3] },
        ],
    },
    {
        effect: 'filter.kaleido',
        variants: [
            { param: 'metric', values: [0, 1, 2, 3, 4, 5] },
            { param: 'direction', values: [0, 1, 2] },
            // kernel: all 12 convolution kernels used by kaleido
            { param: 'kernel', values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 110, 120] },
            // loopOffset sample across shapes, directional, all 9 noise variants, rings/sine
            { param: 'loopOffset', values: [10, 30, 60, 200, 300, 310, 320, 330, 340, 350, 360, 370, 380, 400, 410] },
        ],
    },
    {
        effect: 'synth.curl',
        variants: [
            { param: 'octaves', values: [1, 2, 3] },
            { param: 'ridges', values: [false, true] },
            { param: 'outputMode', values: [0, 1, 2, 3, 4] },
        ],
    },
    {
        effect: 'filter.texture',
        // Texture has five relief surfaces and ten material-noise kernels baked
        // into the shader via MODE. Exercise every compile-time branch.
        variants: [
            { param: 'mode', values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] },
        ],
    },
    {
        effect: 'filter3d.flow3d',
        // BEHAVIOR drives the computeRotationBias dispatch in the agent pass.
        // All 7 legal behavior values (0=none, 1=obedient, 2=crosshatch,
        // 3=unruly, 4=chaotic, 5=randomMix, 10=meandering) get their own
        // compiled program.
        variants: [
            { param: 'behavior', values: [0, 1, 2, 3, 4, 5, 10] },
        ],
    },
]

async function main(argv = process.argv.slice(2)) {
    parseDefineVariantsArgs(argv)
    const envEffectsDir = process.env.SHADE_EFFECTS_DIR
    if (!envEffectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
    process.env.SHADE_PROJECT_ROOT = repoRoot
    const { acquireServer, releaseServer } = await import(join(repoRoot, 'vendor/shade-mcp/harness/index.js'))
    activeReleaseServer = releaseServer
    const baseUrl = await acquireServer(undefined, repoRoot, envEffectsDir)
    const viewerBase = `${baseUrl}/demo/shaders/`
    const userDataDir = mkdtempSync(join(tmpdir(), 'noisemaker-variants-'))
    activeUserDataDir = userDataDir
    let ctx = null

    let totalChecks = 0
    let totalFailures = 0
    let suiteFailures = 0

    try {
        ctx = await chromium.launchPersistentContext(userDataDir, {
            headless: true,
            viewport: { width: 1280, height: 900 },
            args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
                process.platform === 'darwin' ? '--use-angle=metal'
                    : process.platform === 'win32' ? '--use-angle=d3d11'
                        : '--use-angle=vulkan'],
        })
        activeContext = ctx
        const page = ctx.pages()[0] || (await ctx.newPage())
        let distEffectsHits = 0
        await page.route('**/dist/effects/**', async route => {
            const rel = new URL(route.request().url()).pathname.slice('/dist/effects/'.length)
            distEffectsHits++
            await route.continue({ url: `${baseUrl}/effects/${rel}` })
        })

        for (const suite of SUITES) {
            const errors = []
            const errorListener = msg => {
                if (msg.type() === 'error') errors.push(msg.text())
            }
            const pageErrorListener = err => errors.push(`pageerror: ${formatVariantError(err)}`)

            page.on('console', errorListener)
            page.on('pageerror', pageErrorListener)

            const url = `${buildVariantViewerUrl(viewerBase, suite.effect)}&bundles=1`
            const hitsBeforeSuite = distEffectsHits
            try {
                await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 })
                await page.waitForFunction(() => window.__noisemakerProgramState != null, { timeout: 25000 })
                await page.waitForFunction(() => window.__noisemakerRenderingPipeline != null, { timeout: 25000 })
                const viewerSearch = await page.evaluate(() => location.search)
                if (new URLSearchParams(viewerSearch).get('bundles') !== '1') {
                    throw new Error(`Expected bundles=1 in location.search, got ${viewerSearch}`)
                }
                if (distEffectsHits === hitsBeforeSuite) {
                    throw new Error('Expected /dist/effects/** route interception to serve split effects')
                }
            } catch (e) {
                console.log(`\n[${suite.effect}] FAIL on initial load: ${formatVariantError(e)}`)
                suiteFailures++
                page.off('console', errorListener)
                page.off('pageerror', pageErrorListener)
                continue
            }

            console.log(`\n[${suite.effect}] initial load OK`)

            let suiteChecks = 0
            let suiteOk = 0
            try {
                for (const { param, values } of suite.variants) {
                    for (const v of values) {
                        const errorsBefore = errors.length
                        await page.evaluate(({ p, val }) => {
                            const ps = window.__noisemakerProgramState
                            if (!ps) throw new Error('window.__noisemakerProgramState not set')
                            const stepKeys = ps.getStepKeys()
                            if (!Array.isArray(stepKeys) || stepKeys.length === 0) {
                                throw new Error('No step keys available')
                            }
                            ps.setValue(stepKeys[0], p, val)
                        }, { p: param, val: v })
                        await page.waitForTimeout(400)
                        const newErrors = filterVariantErrors(errors.slice(errorsBefore))
                        totalChecks++
                        suiteChecks++
                        if (newErrors.length > 0) {
                            totalFailures++
                            console.log(`  FAIL ${param}=${v}: ${newErrors[0].slice(0, 200)}`)
                        } else {
                            suiteOk++
                            console.log(`    ok ${param}=${v}`)
                        }
                    }
                }
                console.log(`[${suite.effect}] ${suiteOk}/${suiteChecks} variants OK`)
            } finally {
                page.off('console', errorListener)
                page.off('pageerror', pageErrorListener)
            }
        }

        console.log(`\n=== TOTAL: ${totalChecks - totalFailures}/${totalChecks} variants OK across ${SUITES.length} effects (distEffectsHits=${distEffectsHits}) ===`)
        if (suiteFailures > 0) {
            console.log(`(${suiteFailures} suite(s) failed to load and were skipped)`)
        }
    } finally {
        activeContext = null
        activeUserDataDir = null
        if (ctx) {
            try { await ctx.close() } catch { /* already closed */ }
        }
        try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* already removed */ }
    }
    return totalFailures > 0 || suiteFailures > 0
}

if (isDirectEntry()) {
    process.on('SIGINT', () => { shutdownAndExit(130) })
    process.on('SIGTERM', () => { shutdownAndExit(143) })
    process.on('exit', () => {
        try { activeContext?.close() } catch { /* already closed */ }
        if (activeUserDataDir) {
            try { rmSync(activeUserDataDir, { recursive: true, force: true }) } catch { /* already removed */ }
        }
        try { activeReleaseServer?.() } catch { /* already released */ }
    })
    main()
        .then(async (failed) => { await activeReleaseServer?.(); activeReleaseServer = null; process.exit(failed ? 1 : 0) })
        .catch(async (e) => { console.error(e); await activeReleaseServer?.(); activeReleaseServer = null; process.exit(1) })
}
