#!/usr/bin/env node
/**
 * Classic shapes -> synth/shape + filter/palette migration proof test (M1).
 *
 * For every mapped feature of classicNoisedeck/shapes (omitted palette default
 * sulphur, explicit palette: none, numeric and named palettes, cyclePalette
 * off/forward/backward, fractional speedA/speedB/rotatePalette/repeatPalette,
 * noise offset defines, explicit from() override, and static vs animated palette
 * cycling) plus every corpus case in shaders/tests/fixtures/wide-gamut/cases
 * using classicNoisedeck/shapes:
 * - migrates the 1.x DSL with migrate() without mutating the original;
 * - verifies idempotency (second migrate() is byte-identical);
 * - compiles and renders the migrated program on both WebGL2 and WebGPU;
 * - asserts non-blank output, zero browser errors, and cross-backend parity.
 *
 * When invoked with `--compare-ref <git-ref>` (a pre-merge commit that still
 * contains `shaders/effects/classicNoisedeck/shapes`), also renders the built-in
 * classicNoisedeck/shapes form beside each feature case and reports side-by-side
 * comparison statistics.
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
        id: 'default-sulphur',
        legacyDsl: 'search classicNoisedeck, synth, filter\nshapes().write(o0)\nrender(o0)',
    },
    {
        id: 'palette-none',
        legacyDsl: 'search classicNoisedeck, synth, filter\nshapes(palette: none).write(o0)\nrender(o0)',
    },
    {
        id: 'palette-numeric-32-back',
        legacyDsl: 'search classicNoisedeck, synth, filter\nshapes(palette: 32, cyclePalette: -1, rotatePalette: 15.6, repeatPalette: 2).write(o0)\nrender(o0)',
    },
    {
        id: 'fractional-speeds-and-wrap',
        legacyDsl: 'search classicNoisedeck, synth, filter\nshapes(loopAOffset: square, loopBOffset: diamond, loopAScale: 25, loopBScale: 40, speedA: 50.4, speedB: -24.6, wrap: false, palette: netOfGems, cyclePalette: off).write(o0)\nrender(o0)',
    },
    {
        id: 'noise-offset-defines',
        legacyDsl: 'search classicNoisedeck\nshapes(loopAOffset: noiseBSpline3x3, loopBOffset: noiseSine, seed: 7).write(o0)\nrender(o0)',
    },
    {
        id: 'explicit-from-override',
        legacyDsl: 'search synth, filter\nfrom(classicNoisedeck, shapes(loopAOffset: hexagon, loopBOffset: circle, palette: afterimage, cyclePalette: forward)).write(o0)\nrender(o0)',
    },
    {
        id: 'cycle-off-t0',
        legacyDsl: 'search classicNoisedeck, synth, filter\nshapes(speedA: 50, speedB: 50, palette: sulphur, cyclePalette: off).write(o0)\nrender(o0)',
        verifyCyclePair: 'off',
    },
    {
        id: 'cycle-fwd-t0',
        legacyDsl: 'search classicNoisedeck, synth, filter\nshapes(speedA: 50, speedB: 50, palette: sulphur, cyclePalette: forward).write(o0)\nrender(o0)',
        verifyCyclePair: 'fwd',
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
    const files = execFileSync('git', ['-C', root, 'ls-tree', '-r', '--name-only', ref, 'shaders/effects/classicNoisedeck/shapes'], {
        encoding: 'utf8',
    }).trim().split('\n').filter(Boolean)
    assert.ok(files.length > 0, `${ref} does not contain shaders/effects/classicNoisedeck/shapes`)
    const overlay = new Map()
    for (const rel of files) {
        overlay.set(`/${rel}`, execFileSync('git', ['-C', root, 'show', `${ref}:${rel}`], { encoding: 'utf8' }))
    }
    overlay.set('/shaders/effects/manifest.json', execFileSync('git', ['-C', root, 'show', `${ref}:shaders/effects/manifest.json`], { encoding: 'utf8' }))
    return overlay
}

function loadShapesCorpusCases() {
    const corpus = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/wide-gamut/corpus.json'), 'utf8'))
    const excludedPaths = new Set((corpus.excluded || []).map(e => e.case))
    const found = []
    for (const entry of [...(corpus.cases || []), ...(corpus.excluded || [])]) {
        if (!entry.case?.endsWith('.json')) continue
        const full = path.join(root, entry.case)
        if (!fs.existsSync(full)) continue
        const rawBytes = fs.readFileSync(full)
        const data = JSON.parse(rawBytes.toString('utf8'))
        if (!Array.isArray(data.effects) || !data.effects.includes('classicNoisedeck/shapes') || typeof data.dsl !== 'string') {
            continue
        }
        const res = migrate(data.dsl)
        assert.equal(Buffer.compare(fs.readFileSync(full), rawBytes), 0, `${entry.id}: original file must stay byte-identical`)
        assert.equal(res.changed, true, `${entry.id}: expected migration to rewrite classicNoisedeck/shapes`)
        assert.ok(!res.report.some(r => r.kind === 'failed'), `${entry.id}: unexpected M3 failure: ${JSON.stringify(res.report)}`)
        const second = migrate(res.source)
        assert.equal(second.changed, false, `${entry.id}: corpus migration must be idempotent`)
        assert.equal(second.source, res.source, `${entry.id}: second corpus migration must be byte-identical`)
        found.push({
            id: `corpus/${entry.id}`,
            migratedDsl: res.source,
            time: data.time ?? 0,
            excludedBlank: excludedPaths.has(entry.case),
        })
    }
    found.sort((a, b) => a.id.localeCompare(b.id))
    assert.ok(found.length > 0, 'expected classicNoisedeck/shapes corpus programs')
    return found
}

const migratedFeatures = FEATURE_CASES.map(c => {
    const res = migrate(c.legacyDsl)
    assert.equal(res.changed, true, `${c.id}: expected migration to rewrite legacy DSL`)
    assert.ok(!res.report.some(r => r.kind === 'failed'), `${c.id}: unexpected M3 failure: ${JSON.stringify(res.report)}`)
    const second = migrate(res.source)
    assert.equal(second.changed, false, `${c.id}: migration must be idempotent`)
    assert.equal(second.source, res.source, `${c.id}: second migration must be byte-identical`)
    return { ...c, migratedDsl: res.source }
})

const corpusCases = loadShapesCorpusCases()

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
        if (effectsToLoad === 'ALL') {
            await renderer.loadEffects(Object.keys(renderer.manifest))
        } else {
            await renderer.loadEffects(effectsToLoad)
        }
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
    const featureItems = []
    for (const c of migratedFeatures) {
        featureItems.push({ id: c.id, dsl: c.migratedDsl, time: 0 })
        if (c.verifyCyclePair) {
            featureItems.push({ id: `${c.id}@t0.25`, dsl: c.migratedDsl, time: 0.25 })
        }
    }

    const glFeatures = await renderBatch(baseUrl, 'webgl2', ['synth/shape', 'filter/palette'], featureItems)
    const gpuFeatures = await renderBatch(baseUrl, 'webgpu', ['synth/shape', 'filter/palette'], featureItems)

    const glById = new Map(glFeatures.map(r => [r.id, analyzePng(r.png)]))
    const gpuById = new Map(gpuFeatures.map(r => [r.id, analyzePng(r.png)]))

    let legacyGlById = null
    if (legacyOverlay) {
        const legacyItems = migratedFeatures.map(c => ({ id: c.id, dsl: c.legacyDsl, time: 0 }))
        const glLegacy = await renderBatch(baseUrl, 'webgl2', ['classicNoisedeck/shapes'], legacyItems, legacyOverlay)
        legacyGlById = new Map(glLegacy.map(r => [r.id, analyzePng(r.png)]))
    }

    for (const c of migratedFeatures) {
        const gl = glById.get(c.id)
        const gpu = gpuById.get(c.id)
        assert.ok(gl.nonZero > 100 && gl.uniqueColors > 8, `${c.id}: WebGL2 frame appears blank or flat`)
        assert.ok(gpu.nonZero > 100 && gpu.uniqueColors > 8, `${c.id}: WebGPU frame appears blank or flat`)
        const cross = compareFrames(gl.png, gpu.png)
        const agreement = `${cross.differingPixels}/${cross.pixelCount} outside tolerance, maxDiff=${cross.maxDifference}`
        assert.ok(cross.pass, `${c.id}: WebGL2 vs WebGPU diverged (${agreement})`)

        if (legacyGlById) {
            const leg = legacyGlById.get(c.id)
            const cmp = diffPngs(leg.png, gl.png)
            console.log(`PROOF ${c.id}: migrated gl~gpu(${agreement}) nonZero=${gl.nonZero}/${gl.total} unique=${gl.uniqueColors} mean=${JSON.stringify(gl.meanRgb)} | builtin nonZero=${leg.nonZero}/${leg.total} unique=${leg.uniqueColors} mean=${JSON.stringify(leg.meanRgb)} | builtinVsMigrated diff=${cmp.mismatch}/${cmp.pixels} mae=${cmp.meanRgbAbsDiff} maxDiff=${cmp.maxDiff}`)
        } else {
            console.log(`PASS ${c.id}: WebGL2~WebGPU (${agreement}, nonZero=${gl.nonZero}/${gl.total}, unique=${gl.uniqueColors}, mean=${JSON.stringify(gl.meanRgb)})`)
        }
    }

    // Verify cyclePalette: off vs forward match at t=0 and diverge at t=0.25 on both backends.
    for (const [label, byId] of [['WebGL2', glById], ['WebGPU', gpuById]]) {
        assert.equal(diffPngs(byId.get('cycle-off-t0').png, byId.get('cycle-fwd-t0').png).mismatch, 0, `${label}: cycle off/fwd must match at t=0`)
        assert.ok(diffPngs(byId.get('cycle-off-t0@t0.25').png, byId.get('cycle-fwd-t0@t0.25').png).mismatch > 100, `${label}: cycle fwd must diverge from off at t=0.25`)
    }

    // M1 corpus verification: every wide-gamut corpus program using classicNoisedeck/shapes compiles & renders non-blank on both backends.
    const corpusItems = corpusCases.map(c => ({ id: c.id, dsl: c.migratedDsl, time: c.time }))
    const glCorpus = await renderBatch(baseUrl, 'webgl2', 'ALL', corpusItems)
    const gpuCorpus = await renderBatch(baseUrl, 'webgpu', 'ALL', corpusItems)
    const glCorpusMap = new Map(glCorpus.map(r => [r.id, analyzePng(r.png)]))
    const gpuCorpusMap = new Map(gpuCorpus.map(r => [r.id, analyzePng(r.png)]))
    for (const c of corpusCases) {
        if (c.excludedBlank) continue
        const gl = glCorpusMap.get(c.id)
        const gpu = gpuCorpusMap.get(c.id)
        assert.ok(gl.nonZero > 0, `${c.id}: WebGL2 corpus frame is blank`)
        assert.ok(gpu.nonZero > 0, `${c.id}: WebGPU corpus frame is blank`)
    }
    const activeCount = corpusCases.filter(c => !c.excludedBlank).length
    console.log(`All ${migratedFeatures.length} classic shapes merge proof cases and ${activeCount} active (+${corpusCases.length - activeCount} pre-existing empty) M1 corpus programs passed on WebGL2 and WebGPU.`)
} finally {
    await browser.close()
    await releaseServer(baseUrl)
}
