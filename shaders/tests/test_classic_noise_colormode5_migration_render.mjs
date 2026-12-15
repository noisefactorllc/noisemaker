#!/usr/bin/env node
/**
 * Dual-backend SHA-256 equality regression test for classicNoisedeck/noise
 * colorMode 5 and colorMode linearRgb migration (GAP-385, GAP-386):
 *   1. For colorMode: 5 with omitted hueRotation, hueRotation: 179, and
 *      hueRotation: 25, with and without ridges: true, migrate() produces a
 *      synth/noise hsv program whose time-0 output has exact SHA-256 equality
 *      with the classic program under `shaders 1` on both WebGL2 and WebGPU.
 *   2. For colorMode: linearRgb / 1 with omitted hueRotation, 40, and 179,
 *      migrate() fails under M3 and preserves the original program, while the
 *      classic form under `shaders 1` renders cleanly on both backends.
 *
 * Usage:
 *   node shaders/tests/test_classic_noise_colormode5_migration_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

import { migrate } from '../src/lang/migration.js'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { resolveLineRelease } from '../../scripts/lib/w25-p3.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = path.join(root, 'shaders/effects')
process.env.SHADE_EFFECTS_DIR = effectsDir
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const backendArg = process.argv.indexOf('--backend')
const requested = backendArg >= 0 ? process.argv[backendArg + 1] : 'both'
const backends = requested === 'both' ? ['webgl2', 'webgpu'] : [requested]
if (!backends.every((b) => b === 'webgpu' || b === 'webgl2')) {
    throw new Error(`backend must be webgl2, webgpu, or both (got ${requested})`)
}

const SIZE = 128

const COLOR_MODE_5_CASES = [
    {
        id: 'mode5-omitted-hue-no-ridges',
        call: 'noise(type: 1, octaves: 1, colorMode: 5)',
    },
    {
        id: 'mode5-omitted-hue-ridges',
        call: 'noise(type: 1, octaves: 1, colorMode: 5, ridges: true)',
    },
    {
        id: 'mode5-hue179-no-ridges',
        call: 'noise(type: 1, octaves: 1, colorMode: 5, hueRotation: 179)',
    },
    {
        id: 'mode5-hue179-ridges',
        call: 'noise(type: 1, octaves: 1, colorMode: 5, hueRotation: 179, ridges: true)',
    },
    {
        id: 'mode5-hue25-no-ridges',
        call: 'noise(type: 1, octaves: 1, colorMode: 5, hueRotation: 25)',
    },
    {
        id: 'mode5-hue25-ridges',
        call: 'noise(type: 1, octaves: 1, colorMode: 5, hueRotation: 25, ridges: true)',
    },
]

const LINEAR_RGB_CASES = [
    {
        id: 'linearRgb-omitted-hue',
        call: 'noise(type: linear, octaves: 1, ridges: false, colorMode: linearRgb)',
    },
    {
        id: 'linearRgb-hue40',
        call: 'noise(type: linear, octaves: 1, ridges: false, colorMode: linearRgb, hueRotation: 40)',
    },
    {
        id: 'linearRgb-hue179',
        call: 'noise(type: linear, octaves: 1, ridges: false, colorMode: linearRgb, hueRotation: 179)',
    },
]

function sha256(bytes) {
    return crypto.createHash('sha256').update(bytes).digest('hex')
}

function diffMetrics(a, b) {
    assert.equal(a.length, b.length)
    let absSum = 0
    let diffPixels = 0
    let maxDiff = 0
    const n = a.length / 4
    for (let i = 0; i < a.length; i += 4) {
        const dr = Math.abs(a[i] - b[i])
        const dg = Math.abs(a[i + 1] - b[i + 1])
        const db = Math.abs(a[i + 2] - b[i + 2])
        const m = Math.max(dr, dg, db)
        absSum += dr + dg + db
        if (m > maxDiff) maxDiff = m
        if (m > 0) diffPixels++
    }
    return { mae: Number((absSum / (n * 3)).toFixed(4)), maxDiff, diffPixels, totalPixels: n }
}

const legacyRelease = await resolveLineRelease('1', { origin: 'https://shaders.noisedeck.app' })
const legacyBaseUrl = legacyRelease.pinnedBaseUrl

const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()
try {
    for (const backendName of backends) {
        const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 })
        const errors = []
        await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
        page.on('pageerror', (e) => errors.push(e.message))
        page.on('console', (m) => {
            if (isReadbackPerformanceWarning(m.type(), m.text())) return
            if (['warning', 'error'].includes(m.type())) {
                const text = m.text()
                if (/Software WebGL|swiftshader/i.test(text)) return
                errors.push(text)
            }
        })

        try {
            await page.goto(`${baseUrl}/shaders/effects/manifest.json`)
            await page.setContent(`<link rel="icon" href="data:,"><style>body{margin:0}canvas{display:block}</style><canvas id="canvas" width="${SIZE}" height="${SIZE}"></canvas>`)

            const renderInPage = async (program) => {
                const result = await page.evaluate(async ({ base, useGpu, size, dsl, legacyUrl }) => {
                    const { CanvasRenderer } = await import(`${base}/shaders/src/index.js`)
                    const oldCanvas = document.getElementById('canvas')
                    const freshCanvas = document.createElement('canvas')
                    freshCanvas.id = 'canvas'
                    freshCanvas.width = size
                    freshCanvas.height = size
                    oldCanvas.replaceWith(freshCanvas)

                    const localErrors = []
                    const renderer = new CanvasRenderer({
                        canvas: freshCanvas,
                        width: size,
                        height: size,
                        basePath: `${base}/shaders`,
                        preferWebGPU: useGpu,
                        legacyShadersProvider: { '1': legacyUrl },
                        onError: (e) => localErrors.push(e?.message || String(e)),
                    })
                    await renderer.loadManifest()
                    if (!/^\s*shaders\s+1\b/m.test(dsl)) {
                        await renderer.loadEffects(['synth/noise'])
                    }
                    try {
                        await renderer.compile(dsl)
                    } catch (err) {
                        throw new Error(err instanceof Error ? err.message : JSON.stringify(err))
                    }
                    renderer.stop()
                    await renderer.render(0)
                    await renderer.pipeline.backend.waitForIdle?.()
                    if (renderer.pipeline.backend.device?.queue) {
                        await renderer.pipeline.backend.device.queue.onSubmittedWorkDone()
                    }
                    const actualBackend = renderer.pipeline.backend.getName()
                    const dataUrl = freshCanvas.toDataURL('image/png')
                    renderer.dispose?.()
                    return {
                        backend: actualBackend,
                        errors: localErrors,
                        pngB64: dataUrl.slice('data:image/png;base64,'.length),
                    }
                }, {
                    base: baseUrl,
                    useGpu: backendName === 'webgpu',
                    size: SIZE,
                    dsl: program,
                    legacyUrl: legacyBaseUrl,
                })
                const png = PNG.sync.read(Buffer.from(result.pngB64, 'base64'))
                let nonzero = 0
                for (let i = 0; i < png.data.length; i += 4) {
                    if (png.data[i] > 2 || png.data[i + 1] > 2 || png.data[i + 2] > 2) nonzero++
                }
                return {
                    backend: result.backend,
                    errors: result.errors,
                    nonzero,
                    data: png.data,
                }
            }

            for (const c of COLOR_MODE_5_CASES) {
                const classicDsl = `search classicNoisedeck, synth, filter\nshaders 1\n${c.call}.write(o0)\nrender(o0)`
                const raw1xDsl = `search classicNoisedeck, synth, filter\n${c.call}.write(o0)\nrender(o0)`
                const migrated = migrate(raw1xDsl)
                assert.equal(migrated.changed, true, `${c.id}: migrate() must rewrite colorMode: 5`)
                assert.equal(migrate(migrated.source).changed, false, `${c.id}: migration must be idempotent`)

                const classicFrame = await renderInPage(classicDsl)
                const migratedFrame = await renderInPage(migrated.source)
                assert.deepEqual(classicFrame.errors, [], `${backendName} ${c.id} classic errors`)
                assert.deepEqual(migratedFrame.errors, [], `${backendName} ${c.id} migrated errors`)
                assert.equal(classicFrame.backend.toLowerCase(), backendName, `${c.id} classic backend mismatch`)
                assert.equal(migratedFrame.backend.toLowerCase(), backendName, `${c.id} migrated backend mismatch`)
                assert.ok(classicFrame.nonzero > 1000, `${backendName} ${c.id} classic frame is blank`)

                const classicBytes = Uint8Array.from(classicFrame.data)
                const migratedBytes = Uint8Array.from(migratedFrame.data)
                const classicSha = sha256(classicBytes)
                const migratedSha = sha256(migratedBytes)
                const metrics = diffMetrics(classicBytes, migratedBytes)
                console.log(`[${backendName}] ${c.id}: shaEqual=${classicSha === migratedSha} mae=${metrics.mae} diffPx=${metrics.diffPixels}/${metrics.totalPixels} sha=${migratedSha.slice(0, 16)}`)
                assert.equal(
                    migratedSha,
                    classicSha,
                    `${backendName} ${c.id}: expected SHA-256 equality (mae=${metrics.mae}, maxDiff=${metrics.maxDiff}, diffPx=${metrics.diffPixels})`,
                )
            }

            for (const c of LINEAR_RGB_CASES) {
                const raw1xDsl = `search classicNoisedeck, synth, filter\n${c.call}.write(o0)\nrender(o0)`
                const res = migrate(raw1xDsl)
                assert.equal(res.changed, false, `${c.id}: linearRgb must fail under M3 without modifying source`)
                assert.equal(res.source, raw1xDsl, `${c.id}: original source must be preserved`)
                assert.ok(res.report.some((e) => e.kind === 'failed' && e.input === 'colorMode'), `${c.id}: M3 failure must be reported`)

                const classicDsl = `search classicNoisedeck, synth, filter\nshaders 1\n${c.call}.write(o0)\nrender(o0)`
                const classicFrame = await renderInPage(classicDsl)
                assert.deepEqual(classicFrame.errors, [], `${backendName} ${c.id} classic shaders 1 errors`)
                assert.equal(classicFrame.backend.toLowerCase(), backendName, `${c.id} backend mismatch`)
                assert.ok(classicFrame.nonzero > 1000, `${backendName} ${c.id} classic frame is blank`)
                console.log(`[${backendName}] ${c.id}: M3 preserved, shaders 1 rendered nonzero=${classicFrame.nonzero}`)
            }

            assert.deepEqual(errors, [], `${backendName}: unexpected page/console errors: ${errors.join('; ')}`)
        } finally {
            await page.close()
        }
    }
    console.log(`PASS: classicNoisedeck/noise colorMode 5 SHA-256 equality and linearRgb M3 preservation verified on ${backends.join(', ')}`)
} finally {
    await browser.close()
    await releaseServer()
}
