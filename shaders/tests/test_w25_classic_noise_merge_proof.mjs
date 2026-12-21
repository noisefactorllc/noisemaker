#!/usr/bin/env node
/**
 * Classic noise -> synth/noise + chain migration proof test.
 *
 * For every mapped feature of classicNoisedeck/noise (color modes, scale/speed
 * migration, refraction, static kaleidoscope, cosine palette, legacy colorMode 5,
 * and combined chains), migrates the 1.x DSL with migrate(), verifies idempotency,
 * renders the migrated chain on both WebGL2 and WebGPU, and asserts non-blank
 * output and cross-backend parity.
 *
 * When invoked with `--compare-ref <git-ref>` (a pre-merge commit that still
 * contains `shaders/effects/classicNoisedeck/noise`), also renders the built-in
 * classicNoisedeck/noise form beside each migrated chain and reports side-by-side
 * comparison statistics (evidence only, not a 1.x pixel-sameness gate).
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { migrate } from '../src/lang/migration.js'
import { compareFrames } from './agreement-cases.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')

const argv = process.argv.slice(2)
const refIdx = argv.indexOf('--compare-ref')
const compareRef = refIdx >= 0 ? argv[refIdx + 1] : null

const WIDTH = 64
const HEIGHT = 64

const FEATURE_CASES = [
    {
        id: 'default-hsv',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'mono-ridges',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: mono, ridges: true).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'srgb-hue-rotate',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: srgb, hueRotation: 120).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'oklab',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: oklab, hueRotation: 210).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'hsv-hue-range',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: hsv, hueRotation: 45, hueRange: 65).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'scale-and-fractional-speed',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, xScale: 40, yScale: 80, speed: 64.75, colorMode: hsv).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'refract-color',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, refractMode: color, refractAmt: 35, colorMode: hsv).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise', 'filter/refract'],
    },
    {
        id: 'refract-topology',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, refractMode: topology, refractAmt: 35, colorMode: hsv).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise', 'filter/refract'],
    },
    {
        id: 'refract-colorTopology',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, refractMode: colorTopology, refractAmt: 35, colorMode: hsv).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise', 'filter/refract'],
    },
    {
        id: 'kaleido-static',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, speed: 0, kaleido: 6, metric: hexagon, colorMode: hsv).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise', 'filter/kaleido'],
        verifyStaticAtT05: true,
    },
    {
        id: 'palette-defaults',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: palette).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise', 'filter/palette'],
    },
    {
        id: 'palette-explicit',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: palette, palette: afterimage, cyclePalette: backward, rotatePalette: 12.6, repeatPalette: 2).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise', 'filter/palette'],
    },
    {
        id: 'legacy-colorMode-5',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, palette: seventiesShirt, colorMode: 5).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'combined-chain',
        legacyDsl: 'search synth, filter, classicNoisedeck\nfrom(classicNoisedeck, noise(seed: 1, xScale: 40, yScale: 60, refractAmt: 35, kaleido: 6, metric: hexagon, colorMode: palette, palette: afterimage)).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise', 'filter/refract', 'filter/kaleido', 'filter/palette'],
    },
    {
        id: 'srgb-hue-0',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: srgb, hueRotation: 0).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'srgb-hue-179',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: srgb, hueRotation: 179).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'srgb-hue-360',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: srgb, hueRotation: 360).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'oklab-hue-0',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: oklab, hueRotation: 0).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'oklab-hue-179',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: oklab, hueRotation: 179).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'oklab-hue-360',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: oklab, hueRotation: 360).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'hsv-hue-0',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: hsv, hueRotation: 0).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'hsv-hue-179',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: hsv, hueRotation: 179).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'hsv-hue-360',
        legacyDsl: 'search classicNoisedeck, synth, filter\nnoise(seed: 1, colorMode: hsv, hueRotation: 360).write(o0)\nrender(o0)',
        migratedEffects: ['synth/noise'],
    },
    {
        id: 'blaster-qozv9q',
        legacyDsl: [
            'search synth, points, render, filter, mixer, classicNoisedeck',
            'let osc3 = osc(type: oscKind.noise, max: 0.3, speed: 2, offset: 0.49, seed: 7647)',
            'from(classicNoisedeck, noise(type: constant, octaves: 3, xScale: 79.99, yScale: 100, refractAmt: osc3, hueRotation: 129.97, hueRange: 68.35)).write(o0)',
            'render(o0)',
        ].join('\n'),
        migratedEffects: ['synth/noise', 'filter/refract'],
    },
]

function analyzePng(dataUrl) {
    const png = PNG.sync.read(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'))
    let nonZero = 0
    const colors = new Set()
    let rSum = 0
    let gSum = 0
    let bSum = 0
    const total = png.width * png.height
    for (let i = 0; i < png.data.length; i += 4) {
        const r = png.data[i]
        const g = png.data[i + 1]
        const b = png.data[i + 2]
        if (r || g || b) nonZero++
        colors.add((r << 16) | (g << 8) | b)
        rSum += r
        gSum += g
        bSum += b
    }
    return {
        png,
        nonZero,
        total,
        uniqueColors: colors.size,
        meanRgb: [rSum / total, gSum / total, bSum / total].map(v => Number(v.toFixed(1))),
    }
}

function diffPngs(a, b) {
    assert.equal(a.width, b.width)
    assert.equal(a.height, b.height)
    let mismatch = 0
    let maxDiff = 0
    let absSum = 0
    const pixels = a.width * a.height
    for (let i = 0; i < a.data.length; i += 4) {
        let pd = 0
        for (let c = 0; c < 3; c++) {
            const d = Math.abs(a.data[i + c] - b.data[i + c])
            absSum += d
            if (d > pd) pd = d
        }
        const da = Math.abs(a.data[i + 3] - b.data[i + 3])
        if (da > pd) pd = da
        if (pd > 0) mismatch++
        if (pd > maxDiff) maxDiff = pd
    }
    return {
        mismatch,
        pixels,
        maxDiff,
        meanRgbAbsDiff: Number((absSum / (pixels * 3)).toFixed(2)),
    }
}

function loadLegacyOverlay(ref) {
    const files = execFileSync('git', ['-C', root, 'ls-tree', '-r', '--name-only', ref, 'shaders/effects/classicNoisedeck/noise'], {
        encoding: 'utf8',
    }).trim().split('\n').filter(Boolean)
    assert.ok(files.length > 0, `${ref} does not contain shaders/effects/classicNoisedeck/noise`)
    const overlay = new Map()
    for (const rel of files) {
        overlay.set(`/${rel}`, execFileSync('git', ['-C', root, 'show', `${ref}:${rel}`], { encoding: 'utf8' }))
    }
    overlay.set('/shaders/effects/manifest.json', execFileSync('git', ['-C', root, 'show', `${ref}:shaders/effects/manifest.json`], { encoding: 'utf8' }))
    return overlay
}

const migratedCases = FEATURE_CASES.map(c => {
    const res = migrate(c.legacyDsl)
    assert.equal(res.changed, true, `${c.id}: expected migration to rewrite legacy DSL`)
    assert.ok(!res.report.some(r => r.kind === 'failed'), `${c.id}: unexpected M3 failure: ${JSON.stringify(res.report)}`)
    const second = migrate(res.source)
    assert.equal(second.changed, false, `${c.id}: migration must be idempotent`)
    assert.equal(second.source, res.source, `${c.id}: second migration must be byte-identical`)
    return { ...c, migratedDsl: res.source }
})

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(undefined, root, process.env.SHADE_EFFECTS_DIR)
const legacyOverlay = compareRef ? loadLegacyOverlay(compareRef) : null

const browser = await launchShaderTestBrowser()

async function renderBatch(serverUrl, backend, effectsToLoad, items, routeOverlay = null) {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } })
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    page.on('console', msg => {
        if (isReadbackPerformanceWarning(msg.type(), msg.text())) return
        if (msg.type() === 'error') errors.push(msg.text())
    })
    if (routeOverlay) {
        await page.route('**/*', route => {
            const url = new URL(route.request().url())
            const hit = routeOverlay.get(url.pathname)
            if (hit !== undefined) {
                const contentType = url.pathname.endsWith('.js')
                    ? 'application/javascript; charset=utf-8'
                    : url.pathname.endsWith('.json')
                        ? 'application/json; charset=utf-8'
                        : 'text/plain; charset=utf-8'
                return route.fulfill({ status: 200, contentType, body: hit })
            }
            return route.continue()
        })
    }
    await page.goto(`${serverUrl}/shaders/effects/manifest.json`)
    await page.setContent('<link rel="icon" href="data:,"><style>body{margin:0}canvas{display:block}</style>')
    const rendered = await page.evaluate(async ({ serverUrl, backend, effectsToLoad, items, width, height }) => {
        const { CanvasRenderer } = await import(`${serverUrl}/shaders/src/index.js`)
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        document.body.appendChild(canvas)
        const renderer = new CanvasRenderer({
            canvas,
            width,
            height,
            basePath: `${serverUrl}/shaders`,
            preferWebGPU: backend === 'webgpu',
        })
        await renderer.loadManifest()
        await renderer.loadEffects(effectsToLoad)
        const out = []
        for (const item of items) {
            try {
                await renderer.compile(item.dsl)
            } catch (e) {
                throw new Error(`${item.id}: ${e instanceof Error ? e.message : JSON.stringify(e)}`)
            }
            renderer.stop()
            await renderer.render(item.time ?? 0)
            await renderer.render(item.time ?? 0)
            await renderer.pipeline.backend.device?.queue.onSubmittedWorkDone()
            out.push({
                id: item.id,
                backend: renderer.pipeline.backend.getName(),
                png: canvas.toDataURL('image/png'),
            })
        }
        return out
    }, { serverUrl, backend, effectsToLoad, items, width: WIDTH, height: HEIGHT })
    await page.close()
    assert.deepEqual(errors, [], `${backend}: browser errors: ${errors.join('; ')}`)
    return rendered
}

try {
    const allMigratedEffects = ['synth/noise', 'filter/refract', 'filter/kaleido', 'filter/palette']
    const migratedItems = []
    for (const c of migratedCases) {
        migratedItems.push({ id: c.id, dsl: c.migratedDsl, time: 0 })
        if (c.verifyStaticAtT05) {
            migratedItems.push({ id: `${c.id}@t0.5`, dsl: c.migratedDsl, time: 0.5 })
        }
    }

    const glMigrated = await renderBatch(baseUrl, 'webgl2', allMigratedEffects, migratedItems)
    const gpuMigrated = await renderBatch(baseUrl, 'webgpu', allMigratedEffects, migratedItems)

    const glById = new Map(glMigrated.map(r => [r.id, analyzePng(r.png)]))
    const gpuById = new Map(gpuMigrated.map(r => [r.id, analyzePng(r.png)]))

    let legacyGlById = null
    if (legacyOverlay) {
        const legacyItems = migratedCases.map(c => ({ id: c.id, dsl: c.legacyDsl, time: 0 }))
        const glLegacy = await renderBatch(baseUrl, 'webgl2', ['classicNoisedeck/noise'], legacyItems, legacyOverlay)
        legacyGlById = new Map(glLegacy.map(r => [r.id, analyzePng(r.png)]))
    }

    for (const c of migratedCases) {
        const gl = glById.get(c.id)
        const gpu = gpuById.get(c.id)
        assert.ok(gl.nonZero > 100 && gl.uniqueColors > 8, `${c.id}: WebGL2 frame appears blank or flat`)
        assert.ok(gpu.nonZero > 100 && gpu.uniqueColors > 8, `${c.id}: WebGPU frame appears blank or flat`)
        const cross = compareFrames(gl.png, gpu.png)
        const agreement = `${cross.differingPixels}/${cross.pixelCount} outside tolerance, maxDiff=${cross.maxDifference}`
        assert.ok(cross.pass, `${c.id}: WebGL2 vs WebGPU diverged (${agreement})`)

        if (c.verifyStaticAtT05) {
            const t05Gl = glById.get(`${c.id}@t0.5`)
            const t05Gpu = gpuById.get(`${c.id}@t0.5`)
            assert.equal(diffPngs(gl.png, t05Gl.png).mismatch, 0, `${c.id}: kaleido(speed: 0) must stay static on WebGL2`)
            assert.equal(diffPngs(gpu.png, t05Gpu.png).mismatch, 0, `${c.id}: kaleido(speed: 0) must stay static on WebGPU`)
        }

        if (legacyGlById) {
            const leg = legacyGlById.get(c.id)
            const cmp = diffPngs(leg.png, gl.png)
            console.log(`PROOF ${c.id}: migrated gl~gpu(${agreement}) nonZero=${gl.nonZero}/${gl.total} unique=${gl.uniqueColors} mean=${JSON.stringify(gl.meanRgb)} | builtin nonZero=${leg.nonZero}/${leg.total} unique=${leg.uniqueColors} mean=${JSON.stringify(leg.meanRgb)} | builtinVsMigrated diff=${cmp.mismatch}/${cmp.pixels} mae=${cmp.meanRgbAbsDiff} maxDiff=${cmp.maxDiff}`)
        } else {
            console.log(`PASS ${c.id}: WebGL2~WebGPU (${agreement}, nonZero=${gl.nonZero}/${gl.total}, unique=${gl.uniqueColors}, mean=${JSON.stringify(gl.meanRgb)})`)
        }
    }
    // GLSL ES leaves % undefined for negative operands. Exercise an unsigned
    // lowering even on drivers that happen to return a signed remainder.
    const wrapped = migratedItems.find(item => item.id === 'blaster-qozv9q')
    const shader = '/shaders/effects/synth/noise/glsl/noise.glsl'
    const source = readFileSync(path.join(root, shader), 'utf8')
    const unsigned = source.replace(/\b(\w+) % modulus;/, 'int(uint($1) % uint(modulus));')
    assert.notEqual(unsigned, source, 'expected the lattice remainder in the noise shader')
    let served = false
    const [probe] = await renderBatch(baseUrl, 'webgl2', allMigratedEffects, [wrapped], {
        get(name) {
            if (name !== shader) return
            served = true
            return unsigned
        },
    })
    assert.ok(served, 'expected the unsigned remainder probe to load')
    const delta = diffPngs(glById.get(wrapped.id).png, analyzePng(probe.png).png)
    assert.equal(delta.mismatch, 0, `${wrapped.id}: unsigned lattice remainder changed ${delta.mismatch} pixels, maxDiff=${delta.maxDiff}`)
    console.log(`All ${migratedCases.length} classic noise merge proof cases passed on WebGL2 and WebGPU.`)
} finally {
    await browser.close()
    await releaseServer(baseUrl)
}
