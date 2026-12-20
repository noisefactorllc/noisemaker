#!/usr/bin/env node
/**
 * Classic cellNoise -> synth/cell + chain migration proof test (M1).
 *
 * Covers every mapped feature of classicNoisedeck/cellNoise (mono, omitted
 * smooth -> cellSmooth: 11 default preservation, explicit smooth, shapes
 * including triangle, monoInverse -> filter/invert, palette defaults and
 * explicit palette/cycle/rotate/repeat -> filter/palette, and all 34 bundled
 * basics/classic corpus programs that use classicNoisedeck/cellNoise).
 *
 * Migrates each 1.x DSL with migrate(), verifies idempotency, renders the
 * migrated chain on both WebGL2 and WebGPU, and asserts non-blank output and
 * cross-backend parity.
 *
 * When invoked with `--compare-ref <git-ref>` (a pre-merge commit that still
 * contains `shaders/effects/classicNoisedeck/cellNoise`), also renders the
 * built-in classicNoisedeck/cellNoise form beside each feature case and
 * reports side-by-side comparison statistics.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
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
        id: 'default-mono-omitted-smooth',
        legacyDsl: 'search classicNoisedeck, synth, filter\ncellNoise(seed: 1).write(o0)\nrender(o0)',
        effects: ['synth/cell'],
    },
    {
        id: 'mono-explicit-smooth-zero',
        legacyDsl: 'search classicNoisedeck, synth, filter\ncellNoise(seed: 1, smooth: 0, scale: 40, cellScale: 75, variation: 25).write(o0)\nrender(o0)',
        effects: ['synth/cell'],
    },
    {
        id: 'shape-triangle-mono',
        legacyDsl: 'search classicNoisedeck, synth, filter\ncellNoise(shape: triangle, seed: 3, scale: 30, cellScale: 70, smooth: 15, speed: 2.4).write(o0)\nrender(o0)',
        effects: ['synth/cell'],
    },
    {
        id: 'monoInverse-numeric',
        legacyDsl: 'search classicNoisedeck, synth, filter\ncellNoise(colorMode: 1, speed: 4, palette: papaya, scale: 18, cellScale: 75, smooth: 0, variation: 0, cyclePalette: 0, rotatePalette: 0).write(o0)\nrender(o0)',
        effects: ['synth/cell', 'filter/invert'],
    },
    {
        id: 'monoInverse-symbolic-omitted-smooth',
        legacyDsl: 'search classicNoisedeck, synth, filter\ncellNoise(colorMode: monoInverse, scale: 25, cellScale: 75, seed: 2).write(o0)\nrender(o0)',
        effects: ['synth/cell', 'filter/invert'],
    },
    {
        id: 'palette-defaults',
        legacyDsl: 'search classicNoisedeck, synth, filter\ncellNoise(seed: 1, colorMode: palette).write(o0)\nrender(o0)',
        effects: ['synth/cell', 'filter/palette'],
    },
    {
        id: 'palette-explicit-numeric',
        legacyDsl: 'search classicNoisedeck, synth, filter\ncellNoise(colorMode: 2, speed: 1, palette: 4, scale: 17, cellScale: 75, smooth: 50, variation: 0, cyclePalette: -1, rotatePalette: 12.6, repeatPalette: 2).write(o0)\nrender(o0)',
        effects: ['synth/cell', 'filter/palette'],
    },
    {
        id: 'from-override-bare-classic',
        legacyDsl: 'search synth, filter, classicNoisedeck\nfrom(classicNoisedeck, cellNoise(shape: hexagon, colorMode: 2, palette: barstow, scale: 20, cellScale: 75, smooth: 30, cyclePalette: 0, rotatePalette: 15)).write(o0)\nrender(o0)',
        effects: ['synth/cell', 'filter/palette'],
    },
]

// Load all 34 bundled basics/classic corpus programs that use classicNoisedeck/cellNoise.
function loadCorpusCellNoiseCases() {
    const casesDir = path.join(root, 'shaders/tests/fixtures/wide-gamut/cases')
    const out = []
    for (const group of ['basics', 'classic']) {
        const dir = path.join(casesDir, group)
        if (!fs.existsSync(dir)) continue
        for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
            const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
            if (!Array.isArray(raw.effects) || !raw.effects.includes('classicNoisedeck/cellNoise')) continue
            out.push({
                id: `corpus/${group}/${file.replace(/\.json$/, '')}`,
                legacyDsl: raw.dsl,
                rawEffects: raw.effects,
            })
        }
    }
    return out
}

function resolveMigratedEffects(rawEffects, migratedDsl) {
    const map = new Map([
        ['classicNoisedeck/cellNoise', 'synth/cell'],
        ['classicNoisedeck/noise', 'synth/noise'],
        ['classicNoisedeck/shapes', 'synth/shape'],
        ['classicNoisedeck/cellRefract', 'filter/cellRefract'],
        ['classicNoisedeck/kaleido', 'filter/kaleido'],
        ['classicNoisedeck/refract', 'filter/refract'],
        ['classicNoisedeck/coalesce', 'mixer/coalesce'],
        ['classicNoisedeck/composite', 'mixer/composite'],
    ])
    const set = new Set(rawEffects.map(id => map.get(id) ?? id))
    if (/\binvert\s*\(/.test(migratedDsl)) set.add('filter/invert')
    if (/\bpalette\s*\(/.test(migratedDsl)) set.add('filter/palette')
    if (/\brefract\s*\(/.test(migratedDsl)) set.add('filter/refract')
    if (/\bkaleido\s*\(/.test(migratedDsl)) set.add('filter/kaleido')
    return [...set]
}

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
    const files = execFileSync('git', ['-C', root, 'ls-tree', '-r', '--name-only', ref, 'shaders/effects/classicNoisedeck/cellNoise'], {
        encoding: 'utf8',
    }).trim().split('\n').filter(Boolean)
    assert.ok(files.length > 0, `${ref} does not contain shaders/effects/classicNoisedeck/cellNoise`)
    const overlay = new Map()
    for (const rel of files) {
        overlay.set(`/${rel}`, execFileSync('git', ['-C', root, 'show', `${ref}:${rel}`], { encoding: 'utf8' }))
    }
    overlay.set('/shaders/effects/manifest.json', execFileSync('git', ['-C', root, 'show', `${ref}:shaders/effects/manifest.json`], { encoding: 'utf8' }))
    return overlay
}

const corpusCases = loadCorpusCellNoiseCases()
assert.equal(corpusCases.length, 34, `expected 34 bundled corpus cellNoise programs, found ${corpusCases.length}`)

const allCases = [
    ...FEATURE_CASES.map(c => ({ ...c, isFeature: true })),
    ...corpusCases.map(c => ({ ...c, isFeature: false })),
].map(c => {
    const res = migrate(c.legacyDsl)
    assert.equal(res.changed, true, `${c.id}: expected migration to rewrite legacy DSL`)
    assert.ok(!res.report.some(r => r.kind === 'failed'), `${c.id}: unexpected M3 failure: ${JSON.stringify(res.report)}`)
    assert.ok(!/\bcellNoise\s*\(/.test(res.source), `${c.id}: migrated DSL still calls cellNoise`)
    const second = migrate(res.source)
    assert.equal(second.changed, false, `${c.id}: migration must be idempotent`)
    assert.equal(second.source, res.source, `${c.id}: second migration must be byte-identical`)
    const effects = c.effects ?? resolveMigratedEffects(c.rawEffects, res.source)
    return { ...c, migratedDsl: res.source, effects }
})

const allMigratedEffects = [...new Set(allCases.flatMap(c => c.effects))].sort()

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
    const migratedItems = allCases.map(c => ({ id: c.id, dsl: c.migratedDsl, time: 0 }))
    const glMigrated = await renderBatch(baseUrl, 'webgl2', allMigratedEffects, migratedItems)
    const gpuMigrated = await renderBatch(baseUrl, 'webgpu', allMigratedEffects, migratedItems)

    const glById = new Map(glMigrated.map(r => [r.id, analyzePng(r.png)]))
    const gpuById = new Map(gpuMigrated.map(r => [r.id, analyzePng(r.png)]))

    let legacyGlById = null
    if (legacyOverlay) {
        const featureItems = allCases.filter(c => c.isFeature).map(c => ({ id: c.id, dsl: c.legacyDsl, time: 0 }))
        const glLegacy = await renderBatch(baseUrl, 'webgl2', ['classicNoisedeck/cellNoise'], featureItems, legacyOverlay)
        legacyGlById = new Map(glLegacy.map(r => [r.id, analyzePng(r.png)]))
    }

    for (const c of allCases) {
        const gl = glById.get(c.id)
        const gpu = gpuById.get(c.id)
        assert.ok(gl.nonZero > 100 && gl.uniqueColors >= 4, `${c.id}: WebGL2 frame appears blank or flat`)
        assert.ok(gpu.nonZero > 100 && gpu.uniqueColors >= 4, `${c.id}: WebGPU frame appears blank or flat`)
        const cross = compareFrames(gl.png, gpu.png)
        const agreement = `${cross.differingPixels}/${cross.pixelCount} outside tolerance, maxDiff=${cross.maxDifference}`
        assert.ok(cross.pass, `${c.id}: WebGL2 vs WebGPU diverged (${agreement})`)

        if (legacyGlById && legacyGlById.has(c.id)) {
            const leg = legacyGlById.get(c.id)
            const cmp = diffPngs(leg.png, gl.png)
            console.log(`PROOF ${c.id}: migrated gl~gpu(${agreement}) nonZero=${gl.nonZero}/${gl.total} unique=${gl.uniqueColors} mean=${JSON.stringify(gl.meanRgb)} | builtinVsMigrated diff=${cmp.mismatch}/${cmp.pixels} mae=${cmp.meanRgbAbsDiff} maxDiff=${cmp.maxDiff}`)
        } else {
            console.log(`PASS ${c.id}: WebGL2~WebGPU (${agreement}, nonZero=${gl.nonZero}/${gl.total}, unique=${gl.uniqueColors}, mean=${JSON.stringify(gl.meanRgb)})`)
        }
    }
    console.log(`All ${allCases.length} classic cellNoise merge proof cases (${FEATURE_CASES.length} feature + ${corpusCases.length} bundled corpus) passed on WebGL2 and WebGPU.`)
} finally {
    await browser.close()
    await releaseServer(baseUrl)
}
