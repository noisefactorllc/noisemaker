#!/usr/bin/env node
// Compare migration against independently authored synth/noise programs.
// Both the source and the matching 2.x bundle must render the expected pixels.
// linearRgb has no native equivalent. Verify the refusal and exercise rgb as
// a separate positive control at the same hue settings.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

import { migrate } from '../src/lang/migration.js'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { matchedCatalogBundles, mountCatalogBundles } from './portable-catalog-render.mjs'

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
        expectedHue: 358,
        call: 'noise(type: 1, octaves: 1, colorMode: 5)',
    },
    {
        id: 'mode5-omitted-hue-ridges',
        expectedHue: 358,
        call: 'noise(type: 1, octaves: 1, colorMode: 5, ridges: true)',
    },
    {
        id: 'mode5-hue179-no-ridges',
        expectedHue: 358,
        call: 'noise(type: 1, octaves: 1, colorMode: 5, hueRotation: 179)',
    },
    {
        id: 'mode5-hue179-ridges',
        expectedHue: 358,
        call: 'noise(type: 1, octaves: 1, colorMode: 5, hueRotation: 179, ridges: true)',
    },
    {
        id: 'mode5-hue25-no-ridges',
        expectedHue: 50,
        call: 'noise(type: 1, octaves: 1, colorMode: 5, hueRotation: 25)',
    },
    {
        id: 'mode5-hue25-ridges',
        expectedHue: 50,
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

const { bundles } = matchedCatalogBundles(root)
const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()

async function openRenderer(backend, line) {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 })
    const errors = []
    const requests = new Set()
    const isBundle = line === 'bundle'
    const engine = isBundle ? await mountCatalogBundles(page, baseUrl, bundles, bundles)
        : { core: baseUrl + '/shaders/src/index.js', basePath: baseUrl + '/shaders' }
    await page.route('**/*', async route => {
        const url = route.request().url()
        if (url === baseUrl + '/favicon.ico') return route.fulfill({ status: 204 })
        if (!url.startsWith(baseUrl + '/') ||
            (isBundle && (url.startsWith(baseUrl + '/shaders/src/') || url.startsWith(baseUrl + '/shaders/effects/'))) ||
            (!isBundle && url.startsWith(baseUrl + '/__catalog_bundles__/'))) {
            errors.push('Unexpected dependency: ' + url)
            return route.abort('blockedbyclient')
        }
        requests.add(url)
        await route.fallback()
    })
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => {
        if (isReadbackPerformanceWarning(m.type(), m.text())) return
        if (['warning', 'error'].includes(m.type()) && !/Software WebGL|swiftshader/i.test(m.text())) errors.push(m.text())
    })
    await page.goto(baseUrl + '/shaders/tests/blank.html')
    return {
        page,
        async render(dsl, refused = null) {
            const result = await page.evaluate(async ({ engine, backend, size, dsl, refused }) => {
                const { CanvasRenderer, compile } = await import(engine.core)
                const canvas = document.createElement('canvas')
                canvas.width = size
                canvas.height = size
                document.body.replaceChildren(canvas)
                const errors = []
                const renderer = new CanvasRenderer({
                    canvas, width: size, height: size, basePath: engine.basePath,
                    ...(engine.bundlePath ? { useBundles: true, bundlePath: engine.bundlePath } : {}),
                    preferWebGPU: backend === 'webgpu',
                    onError: e => errors.push(e?.message || String(e)),
                })
                try {
                    await renderer.loadManifest()
                    const loaded = await renderer.loadEffects(['synth/noise'])
                    if (loaded.failed?.length) throw new Error('Failed to load synth/noise')
                    if (refused) {
                        const failures = compile(refused).diagnostics.filter(d => d.severity === 'error')
                        if (failures.length !== 1 || failures[0].code !== 'S003' || failures[0].identifier !== 'linearRgb') {
                            throw new Error('Expected only the native linearRgb refusal, got ' + JSON.stringify(failures))
                        }
                    }
                    await renderer.compile(dsl)
                    renderer.stop()
                    await renderer.render(0)
                    const active = renderer.pipeline.backend
                    await active.waitForIdle?.()
                    await active.device?.queue.onSubmittedWorkDone()
                    return { backend: active.getName(), errors, png: canvas.toDataURL('image/png').split(',')[1] }
                } finally {
                    await renderer.dispose?.()
                }
            }, { engine, backend, size: SIZE, dsl, refused })
            assert.deepEqual(errors, [], line + ' browser errors')
            assert.deepEqual(result.errors, [], line + ' renderer errors')
            assert.equal(result.backend.toLowerCase(), backend)
            assert.ok(requests.has(engine.core), line + ' engine missing')
            assert.ok(requests.has(isBundle ? engine.bundlePath + '/synth/noise.js' :
                engine.basePath + '/effects/synth/noise/definition.js'), line + ' synth/noise missing')
            const png = PNG.sync.read(Buffer.from(result.png, 'base64'))
            let nonzero = 0
            for (let i = 0; i < png.data.length; i += 4) {
                if (png.data[i] > 2 || png.data[i + 1] > 2 || png.data[i + 2] > 2) nonzero++
            }
            assert.ok(nonzero > 1000, line + ' frame is blank')
            return png.data
        },
    }
}

try {
    for (const backend of backends) {
        const source = await openRenderer(backend, 'source')
        const bundle = await openRenderer(backend, 'bundle')
        try {
            for (const c of COLOR_MODE_5_CASES) {
                const raw = `search classicNoisedeck, synth, filter\n${c.call}.write(o0)\nrender(o0)`
                const migrated = migrate(raw)
                assert.equal(migrated.changed, true, `${c.id}: migrate() must rewrite colorMode: 5`)
                assert.equal(migrate(migrated.source).changed, false, `${c.id}: migration must be idempotent`)
                const control = `search synth\nnoise(type: linear, octaves: 1, colorMode: hsv, hueRotation: ${c.expectedHue}).write(o0)\nrender(o0)`
                const expected = await source.render(control)
                for (const renderer of [source, bundle]) {
                    const actual = await renderer.render(migrated.source)
                    const metrics = diffMetrics(expected, actual)
                    assert.equal(sha256(actual), sha256(expected), `${backend} ${c.id}: expected SHA-256 equality ${JSON.stringify(metrics)}`)
                }
            }
            for (const c of LINEAR_RGB_CASES) {
                const raw = `search classicNoisedeck, synth, filter\n${c.call}.write(o0)\nrender(o0)`
                const res = migrate(raw)
                assert.equal(res.changed, false, `${c.id}: linearRgb must fail under M3 without modifying source`)
                assert.equal(res.source, raw, `${c.id}: original source must be preserved`)
                assert.ok(res.report.some(e => e.kind === 'failed' && e.input === 'colorMode'), `${c.id}: M3 failure must be reported`)
                const refused = `search synth\n${c.call}.write(o0)\nrender(o0)`
                const control = refused.replace('colorMode: linearRgb', 'colorMode: rgb')
                const expected = await source.render(control, refused)
                const actual = await bundle.render(control, refused)
                assert.equal(sha256(actual), sha256(expected), `${backend} ${c.id}: rgb control mismatch`)
            }
        } finally {
            await source.page.close()
            await bundle.page.close()
        }
    }
    console.log(`PASS: colorMode 5 pixel equality and linearRgb refusal verified on ${backends.join(', ')}`)
} finally {
    await browser.close()
    await releaseServer()
}
