#!/usr/bin/env node
/**
 * W26 Section 4 Playwright visual and analytic GPU gate.
 *
 * Covers all fixtures in `shaders/tests/fixtures/scene-composition/` (`fog-*`
 * and `bindings-*`), analytic fog distance/formula/probe contracts (P1-4), and
 * equal-input MIDI/audio/osc parity, ambient inheritance, and invalid-tuple
 * rejection contracts (`scene.bindings2`).
 *
 * Usage:
 *   node shaders/tests/run_scene_composition_playwright.mjs --backend webgl2 --workers=1 --retries=0
 *   node shaders/tests/run_scene_composition_playwright.mjs --backend webgpu --workers=1 --retries=0
 */
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { geometryViews } from './helpers/scene-geometry.mjs'
import { compareRelief, printViews, reliefViews, waveViews } from './helpers/scene-studies.mjs'

import {
    REPO_ROOT,
    isRenderableFixture,
    ORTHO_MIRROR,
    parseRunnerArgs,
    withSceneBrowser,
    openCleanPage
} from './scene-composition-harness.mjs'

const FIXTURES_DIR = path.join(REPO_ROOT, 'shaders/tests/fixtures/scene-composition')
const REF_DIR = path.join(REPO_ROOT, 'shaders/tests/.artifacts/scene-composition/webgl2-ref')
const RGBA8_PARITY_CEILING = 6
const WIDTH = 256
const HEIGHT = 256

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unprintable]'
        }
    }
}

function isDetachedView(value) {
    return Boolean(ArrayBuffer.isView(value) && value.buffer?.detached)
}

function isPixelBuffer(value) {
    return Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView) && !(value instanceof BigInt64Array) && !(value instanceof BigUint64Array))
}

export function expectedTonemappedByte(linear, exposure = 1) {
    if (typeof linear !== 'number' || !Number.isFinite(linear)) {
        throw new RangeError(`expectedTonemappedByte linear must be finite (got ${formatVal(linear)})`)
    }
    if (typeof exposure !== 'number' || !Number.isFinite(exposure) || exposure < 0) {
        throw new RangeError(`expectedTonemappedByte exposure must be a non-negative finite number (got ${formatVal(exposure)})`)
    }
    const hdr = Math.max(0, linear) * exposure
    if (!Number.isFinite(hdr)) {
        throw new RangeError('expectedTonemappedByte linear * exposure overflowed finite bounds')
    }
    const mapped = hdr / (hdr + 1)
    const srgb = Math.pow(mapped, 1 / 2.2)
    return Math.round(Math.max(0, Math.min(1, srgb)) * 255)
}

export function expectedFoggedRgb8(lit, fogColor, weight) {
    if (isDetachedView(lit) || isDetachedView(fogColor)) {
        throw new TypeError('expectedFoggedRgb8 color buffers must not use a detached ArrayBuffer')
    }
    if (!isPixelBuffer(lit) || lit.length !== 3) {
        throw new RangeError('expectedFoggedRgb8 requires a 3-component lit color array')
    }
    if (!isPixelBuffer(fogColor) || fogColor.length !== 3) {
        throw new RangeError('expectedFoggedRgb8 requires a 3-component fogColor array')
    }
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 1) {
        throw new RangeError(`expectedFoggedRgb8 weight must be a finite number in [0, 1] (got ${formatVal(weight)})`)
    }
    const litIsArr = Array.isArray(lit)
    const fogIsArr = Array.isArray(fogColor)
    for (let i = 0; i < 3; i++) {
        if ((litIsArr && !Object.hasOwn(lit, i)) || typeof lit[i] !== 'number' || !Number.isFinite(lit[i])) {
            throw new RangeError(`expectedFoggedRgb8 lit[${i}] must be finite`)
        }
        if ((fogIsArr && !Object.hasOwn(fogColor, i)) || typeof fogColor[i] !== 'number' || !Number.isFinite(fogColor[i])) {
            throw new RangeError(`expectedFoggedRgb8 fogColor[${i}] must be finite`)
        }
    }
    return [0, 1, 2].map(i => expectedTonemappedByte(lit[i] * (1 - weight) + fogColor[i] * weight, 1))
}

function writePng(filePath, width, height, rgba) {
    const png = new PNG({ width, height })
    png.data = Buffer.from(rgba)
    return fs.writeFile(filePath, PNG.sync.write(png))
}

export function diffRgba(a, b) {
    if (isDetachedView(a) || isDetachedView(b)) {
        throw new TypeError('diffRgba buffers must not use a detached ArrayBuffer')
    }
    if (!isPixelBuffer(a) || !isPixelBuffer(b)) {
        throw new TypeError('diffRgba requires array or typed-array RGBA buffers')
    }
    if (a.length === 0 || b.length === 0) {
        throw new RangeError('diffRgba requires non-empty RGBA buffers')
    }
    if (a.length !== b.length) {
        throw new RangeError(`diffRgba buffer lengths must match (a=${a.length}, b=${b.length})`)
    }
    if (a.length % 4 !== 0) {
        throw new RangeError(`diffRgba buffer length must be a multiple of 4 (got ${a.length})`)
    }
    const aIsArr = Array.isArray(a)
    const bIsArr = Array.isArray(b)
    let maxDelta = 0
    let diffPixels = 0
    for (let i = 0; i < a.length; i += 4) {
        let d = 0
        for (let c = 0; c < 4; c++) {
            if ((aIsArr && !Object.hasOwn(a, i + c)) || (bIsArr && !Object.hasOwn(b, i + c))) {
                throw new RangeError(`diffRgba requires finite pixel samples (index ${i + c})`)
            }
            const av = a[i + c]
            const bv = b[i + c]
            if (typeof av !== 'number' || typeof bv !== 'number' || !Number.isFinite(av) || !Number.isFinite(bv)) {
                throw new RangeError(`diffRgba requires finite pixel samples (index ${i + c})`)
            }
            const channelDelta = Math.abs(av - bv)
            if (!Number.isFinite(channelDelta)) {
                throw new RangeError(`diffRgba channel delta overflowed finite bounds (index ${i + c})`)
            }
            if (channelDelta > d) d = channelDelta
        }
        if (d > 0) diffPixels++
        if (d > maxDelta) maxDelta = d
    }
    return { maxDelta, diffPixels }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === path.resolve(fileURLToPath(import.meta.url))
    }
}

function verifyPrintStudy(results) {
    const original = results['iterate-print.dsl']
    const explicit = results['print-explicit']
    const grazing = results['print-grazing']
    const palette = results['print-palette']
    const sphere = results['print-sphere']
    const fine = results['print-fine']
    const turned = results['print-turned']
    const same = (a, b, label) => assert.equal(diffRgba(a, b).maxDelta, 0, label)
    same(original.depth, explicit.depth, 'printed instances match individual geometry')
    same(original.data, explicit.data, 'the same marks on individually drawn meshes')
    assert.equal(original.stats.instanceCount, 14)
    assert.equal(original.timing.vertices, explicit.timing.vertices)
    assert.equal(original.timing.draws, 1)
    assert.equal(explicit.timing.draws, 14)
    assert.equal(palette.stats.batchKeyCount, original.stats.batchKeyCount)
    assert.equal(palette.stats.drawCount, original.stats.drawCount, 'palette keeps batches')
    assert.equal(palette.stats.instanceCount, original.stats.instanceCount)
    same(original.depth, palette.depth, 'palette keeps placement')
    same(original.albedo, grazing.albedo, 'lighting leaves the surface print fixed')
    assert.ok(diffRgba(original.albedo, palette.albedo).diffPixels > 0, 'palette changes ink')
    assert.ok(diffRgba(original.linear, grazing.linear).diffPixels > 0, 'grazing light changes linear radiance')
    assert.ok(diffRgba(original.depth, sphere.depth).diffPixels > 0, 'curved relief')
    const seam = results['print-meridian-90']
    const opposite = results['print-meridian--90']
    for (const key of ['depth', 'albedo']) {
        const delta = diffRgba(seam[key], opposite[key])
        assert.ok(delta.maxDelta <= 2, 'printed sphere ' + key + ' across seam, delta ' + delta.maxDelta)
    }
    // Compare equal local coordinates on every front face of the open row.
    // Pixel centers on the turned box map to the opposite pixel center.
    const index = (x, y) => 4 * (WIDTH * y + x)
    let tone = 0
    let fineTone = 0
    let count = 0
    let changed = 0
    for (let y = -12; y < 12; y++) {
        for (let x = -12; x < 12; x++) {
            const p = index(32 + x, 220 + y)
            const q = index(31 - x, 219 - y)
            assert.ok(original.depth[p] > 0 && turned.depth[q] > 0)
            const ink = original.albedo[p]
            assert.ok(Math.abs(ink - turned.albedo[q]) <= 1, 'rotated marking identity')
            if (ink !== turned.albedo[p]) changed++
            for (let i = 1; i < 5; i++) {
                assert.ok(Math.abs(ink - original.albedo[p + i * 48 * 4]) <= 1, 'row marking identity')
            }
            tone += ink
            fineTone += fine.albedo[p]
            count++
        }
    }
    assert.ok(changed > 0, 'asymmetric marks move with the box')
    const mean = tone / count
    const subpixelMean = fineTone / count
    assert.ok(mean > 0 && mean < 255 && subpixelMean > 0 && subpixelMean < 255)
    assert.ok(Math.abs(mean - subpixelMean) <= RGBA8_PARITY_CEILING, 'subpixel print retains mean tone')
    return { mean, subpixelMean, delta: Math.abs(mean - subpixelMean), changed,
        seamDelta: diffRgba(seam.albedo, opposite.albedo).maxDelta }
}

function verifyWaveStudy(results) {
    const ring = results['signals-periodic.dsl']
    const sparse = results['wave-sparse']
    const lattice = results['wave-lattice']
    assert.equal(ring.stats.instanceCount, 24)
    assert.equal(sparse.stats.instanceCount, 12)
    assert.equal(lattice.stats.instanceCount, 24)
    const occluded = results['wave-occluded']
    assert.equal(occluded.stats.instanceCount, ring.stats.instanceCount)
    assert.equal(occluded.stats.submittedVertices, ring.stats.submittedVertices)
    // Count the original spoke pixels won by the foreground box. Empty
    // background and the central controls do not contribute to coverage.
    let spokes = 0
    let covered = 0
    for (let p = 3; p < ring.albedo.length; p += 4) {
        if (Math.abs(ring.albedo[p] - 63.75) > 1) continue
        spokes++
        if (occluded.albedo[p] === 255) covered++
    }
    assert.ok(covered > spokes / 2 && covered < spokes, 'occluded spoke pixels ' + covered + '/' + spokes)
    for (const key of ['data', 'mid']) {
        for (const [a, b] of [['single', 'ordinary'], ['base', 'zero']]) {
            const delta = diffRgba(results['wave-' + a][key], results['wave-' + b][key])
            assert.equal(delta.maxDelta, 0, a + ' vs ' + b + ' at ' + key)
        }
    }
    const uniform = results['wave-uniform']
    assert.equal(diffRgba(ring.depth, uniform.depth).maxDelta, 0, 'material keeps the ring fixed')
    assert.equal(diffRgba(ring.albedo, uniform.albedo).maxDelta, 0, 'roughness preserves hue')
    assert.ok(diffRgba(ring.quarterNormal, uniform.quarterNormal).diffPixels > 0)
    assert.ok(diffRgba(ring.depth, sparse.depth).diffPixels > 0)
    assert.ok(diffRgba(ring.depth, lattice.depth).diffPixels > 0)
    assert.ok(diffRgba(results['wave-noise'].depth, results['wave-base'].depth).diffPixels > 0)
    // Probe the outer tips, away from the inner controls and side edges.
    const hit = (depth, x, y) => depth[4 * (Math.floor(HEIGHT * (0.5 - y / 5)) * WIDTH + Math.floor(WIDTH * (0.5 + x / 5)))] > 0
    for (const [depth, dx, dy] of [[ring.quarterDepth, 1, 0], [ring.halfDepth, 0, 1]]) {
        assert.ok(hit(depth, 2.2 * dx, 2.2 * dy), 'wave maximum points right then up')
        assert.ok(!hit(depth, -2 * dx, -2 * dy), 'opposite spoke shortens')
        assert.ok(hit(depth, -1.7 * dx, -1.7 * dy), 'opposite center stays fixed')
    }
    return { covered, spokes }
}

async function runPlaywrightSceneComposition() {
const args = parseRunnerArgs(process.argv.slice(2))

await withSceneBrowser(async ({ browser, port }) => {
    const { context, page, errors } = await openCleanPage(browser, port)
    try {
        const fixtureNames = (await fs.readdir(FIXTURES_DIR))
            .filter(isRenderableFixture)
            .sort()
        for (const req of [
            'fog-bound.dsl', 'fog-exp.dsl', 'fog-exp2.dsl', 'fog-linear.dsl',
            'signals-expression.dsl', 'signals-map.dsl', 'signals-snoise.dsl', 'signals-periodic.dsl',
            'colors-hsl.dsl', 'colors-mix.dsl',
            'camera-ortho.dsl', 'camera-parented.dsl', 'light-parented.dsl', 'camera-relief.dsl',
            'geometry-grid.dsl', 'geometry-primitives2.dsl', 'geometry-loaded-gltf.dsl',
            'geometry-loaded-obj.dsl', 'geometry-instanced-loaded.dsl',
            'bindings-fog.dsl', 'bindings-light.dsl', 'bindings-material.dsl', 'bindings-volume-scene.dsl',
            'instancing-basic.dsl', 'replicate-line.dsl', 'replicate-ring.dsl',
            'replicate-nested.dsl', 'replicate-limits.dsl',
            'iterate-grid.dsl', 'iterate-nested.dsl', 'iterate-material.dsl', 'iterate-print.dsl'
        ]) {
            assert.ok(fixtureNames.includes(req), `missing required fixture ${req}`)
        }

        const fixtures = []
        for (const name of fixtureNames) {
            fixtures.push({
                name,
                dsl: await fs.readFile(path.join(FIXTURES_DIR, name), 'utf8')
            })
        }

        const relief = fixtures.find(f => f.name === 'camera-relief.dsl')
        relief.relief = 'smooth'
        fixtures.push(...reliefViews(relief.dsl))
        const print = fixtures.find(f => f.name === 'iterate-print.dsl')
        const wave = fixtures.find(f => f.name === 'signals-periodic.dsl')
        print.print = true
        wave.wave = true
        fixtures.push(...printViews(print.dsl), ...waveViews(wave.dsl))
        fixtures.push({ name: 'orthographic-mirror', dsl: ORTHO_MIRROR })
        fixtures.push(...geometryViews())
        // Identical volumes at different depths. A perspective ray would
        // change both the size and the sampled cells of the farther copy.
        for (const mode of ['smooth', 'voxel']) {
            const volume = (x, z) => `volume(vol0, mode: "${mode}", threshold: 0.5,
                pos: [${x}, 0, ${z}], scale: [0.75, 0.75, 0.75])
                .material(solid(color: [1, 0, 0]).emit(strength: 1))`
            fixtures.push({ name: 'orthographic-' + mode, volume: true, dsl: `search synth3d
noise3d(speed: 0, seed: 4, scale: 3).write3d(vol0, geo0)
scene(ambient: 0, ssao: 0, reflections: 0,
  camera(projection: "orthographic", height: 4),
  ${volume(-1, 1)}, ${volume(1, -2)}).write(o0)
render(o0)` })
        }

        // Keep the shared-camera landscape and particle projections on the
        // local program camera while only the scene inherits its rig.
        const mixed = (await fs.readFile(path.join(FIXTURES_DIR, '../camera/shared-camera.dsl'), 'utf8'))
            .replace(/camera\((pos:[^()]+)\),/, 'group(pos: [0.6, 0, 0], camera(projection: "orthographic", $1)),')
        const runResult = await page.evaluate(async ({ backend, fixtures, width, height, mixed }) => {
            const { CanvasRenderer, MidiState, AudioState } = await import('/shaders/src/renderer/canvas.js')
            const { extractEffectNamesFromDsl } = await import('/demo/shaders/lib/demo-ui.js')
            const { mat4, quat } = await import('/shaders/src/scene/math.js')

            const canvas = document.createElement('canvas')
            canvas.width = width
            canvas.height = height
            document.body.appendChild(canvas)

            const gpuErrors = []
            let captureExpectedErrors = null
            const renderer = new CanvasRenderer({
                canvas,
                width,
                height,
                basePath: '/shaders',
                preferWebGPU: backend === 'webgpu',
                onError: (err) => {
                    const msg = err?.message || String(err)
                    if (captureExpectedErrors) {
                        captureExpectedErrors.push(msg)
                    } else {
                        gpuErrors.push(msg)
                    }
                }
            })
            await renderer.loadManifest()

            const compileAndPrepare = async (dsl) => {
                const needed = extractEffectNamesFromDsl(dsl, renderer.manifest)
                    .map(e => e.effectId)
                    .filter(id => !renderer.loadedEffects.has(id))
                if (needed.length > 0) await renderer.loadEffects(needed)
                await renderer.compile(dsl)
                renderer.stop()
                if (renderer.pipeline?.backend?.device && !renderer.pipeline.backend._w26ErrHooked) {
                    renderer.pipeline.backend._w26ErrHooked = true
                    renderer.pipeline.backend.device.addEventListener('uncapturederror', (ev) => {
                        gpuErrors.push(`webgpu uncapturederror: ${ev.error?.message || String(ev.error)}`)
                    })
                }
            }

            const readPresented = async () => {
                const img = await renderer.sceneRenderer.backend.readPixels('scene_color')
                // Keep the expanded fixture set in typed buffers across the browser boundary.
                return { width: img.width, height: img.height, data: new Uint8Array(img.data) }
            }

            const sampleAt = (img, x, y) => {
                const idx = (y * img.width + x) * 4
                return [img.data[idx], img.data[idx + 1], img.data[idx + 2], img.data[idx + 3]]
            }

            const maxDiffArrays = (a, b) => {
                if (!a || !b || a.length === 0 || a.length !== b.length) {
                    throw new RangeError(`maxDiffArrays requires non-empty equal-length buffers (${a?.length} vs ${b?.length})`)
                }
                let d = 0
                for (let i = 0; i < a.length; i++) {
                    if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) {
                        throw new RangeError(`Non-finite pixel value at index ${i}`)
                    }
                    d = Math.max(d, Math.abs(a[i] - b[i]))
                }
                return d
            }

            const results = {}
            let realizedBackend = null
            let signalVectors

            const { loadSceneTriangles, instanceGeometry } = await import('/shaders/tests/helpers/scene-geometry.mjs')
            const { sampleStudy, reliefMask } = await import('/shaders/tests/helpers/scene-studies.mjs')
            for (const fix of fixtures) {
                const start = performance.now()
                await compileAndPrepare(fix.dsl)
                realizedBackend = renderer.pipeline.backend.getName().toLowerCase()
                if (realizedBackend !== backend) {
                    throw new Error(`Backend fallback forbidden: requested ${backend}, realized ${realizedBackend}`)
                }

                if (fix === fixtures[0]) await loadSceneTriangles(renderer)
                if (fix.name === 'signals-snoise.dsl') {
                    const { verifySignalVectors } = await import('/shaders/tests/helpers/scene-signal-gpu.mjs')
                    signalVectors = await verifySignalVectors(renderer.pipeline.backend)
                }
                // The volume atlas used by the scene comes from the preceding frame.
                if (fix.volume || fix.geometryProbe || fix.relief || fix.print) await renderer.render(0)
                let ordinary
                let instances = 0
                if (fix.name.startsWith('geometry-')) {
                    await renderer.render(0)
                    ordinary = await readPresented()
                    instances = instanceGeometry(renderer)
                } else if (/^(grid|plane)-uv-/.test(fix.name)) {
                    instances = instanceGeometry(renderer, true)
                }
                await renderer.render(0)
                const frame0 = await readPresented()
                const firstFrameMs = performance.now() - start
                if (ordinary && maxDiffArrays(ordinary.data, frame0.data)) {
                    throw new Error(fix.name + ' instanced pixels differ from separate meshes')
                }
                if (ordinary || instances) {
                    const stats = renderer.sceneRenderer.meshRenderer.lastInstancingStats
                    const draws = fix.name === 'geometry-instanced-loaded.dsl' ? 1 : instances
                    if (!instances || stats?.instanceCount !== instances || stats.drawCount !== draws) {
                        throw new Error(fix.name + ' wrong instance batches ' + JSON.stringify(stats))
                    }
                }
                await renderer.render(0)
                const repeat0 = await readPresented()

                await renderer.render(0.25)
                const frameMid = await readPresented()
                await renderer.render(0)
                const seekBack0 = await readPresented()

                if (fix.name === 'geometry-loaded-obj.dsl') {
                    const tree = renderer.sceneTree
                    let message = ''
                    try {
                        await renderer.compile(fix.dsl.replace('mesh(mesh0,', 'mesh(mesh6,'))
                    } catch (err) {
                        message = err.message
                    }
                    if (!/mesh6/.test(message) || !/unloaded|not loaded|empty/i.test(message)) {
                        throw new Error('missing unloaded mesh diagnostic: ' + message)
                    }
                    if (renderer.sceneTree !== tree) throw new Error('unloaded mesh replaced the active scene')
                    await renderer.render(0)
                    const prior = await readPresented()
                    if (maxDiffArrays(frame0.data, prior.data)) throw new Error('unloaded mesh changed the visible surface')
                }

                const cx = Math.floor(width / 2)
                const cy = Math.floor(height / 2)
                results[fix.name] = {
                    ...((fix.name.startsWith('replicate-') || fix.name.startsWith('iterate-') || fix.print || fix.wave) && {
                        stats: { ...renderer.sceneRenderer.meshRenderer.lastInstancingStats }
                    }),
                    width: frame0.width,
                    height: frame0.height,
                    data: frame0.data,
                    ...((fix.geometryProbe || fix.wave || /^(signals|colors)-/.test(fix.name)) && { mid: frameMid.data }),
                    repeatDiff: maxDiffArrays(frame0.data, repeat0.data),
                    seekBackDiff: maxDiffArrays(frame0.data, seekBack0.data),
                    midDiff: maxDiffArrays(frame0.data, frameMid.data),
                    centerPixel: sampleAt(frame0, cx, cy),
                    offAxisPixel: sampleAt(frame0, Math.floor(width * 0.85), cy),
                    farLeftPixel: sampleAt(frame0, Math.floor(width * 0.22), cy),
                    bgPixel: sampleAt(frame0, 8, 8)
                }
                if (fix.print || fix.wave) {
                    const result = results[fix.name]
                    const read = async id => new Uint8Array((await renderer.sceneRenderer.backend.readPixels(id)).data)
                    result.albedo = await read('scene_gbuf_albedo_metallic')
                    result.depth = await read('scene_gbuf_depth')
                    if (fix.print) result.linear = await read('scene_lit_color')
                    if (fix.wave) {
                        await renderer.render(0.25)
                        result.quarterDepth = await read('scene_gbuf_depth')
                        result.quarterNormal = await read('scene_gbuf_normal_roughness')
                        await renderer.render(0.5)
                        result.halfDepth = await read('scene_gbuf_depth')
                        await renderer.render(0)
                    }
                    if (['iterate-print.dsl', 'print-explicit', 'signals-periodic.dsl', 'wave-lattice', 'wave-occluded'].includes(fix.name)) {
                        result.timing = await sampleStudy(renderer, readPresented, firstFrameMs)
                    }
                }
                if (fix.relief) {
                    const read = async id => new Uint8Array((await renderer.sceneRenderer.backend.readPixels(id)).data)
                    const depth = await read('scene_gbuf_depth')
                    const albedo = await read('scene_gbuf_albedo_metallic')
                    const result = results[fix.name]
                    result.mask = reliefMask(depth, albedo)
                    result.mode = fix.relief
                    result.buffers = {
                        depth, albedo, normal: await read('scene_gbuf_normal_roughness'),
                        linear: await read('scene_lit_color')
                    }
                }
                if (fix.name === 'colors-mix.dsl') {
                    const samples = []
                    for (const phase of [0, 0.5, 1]) {
                        await renderer.render(phase)
                        const image = await readPresented()
                        if (phase === 0.5) results[fix.name].hdr = image.data
                        for (const [id, x] of [['red-fold', -1.75], ['red-live', -1.25], ['bright-fold', 1.25], ['bright-live', 1.75]]) {
                            const tree = renderer.sceneTree
                            const color = tree.materials[tree.getById(id).materialId].baseColor
                            const pixel = sampleAt(image, Math.floor(cx + x * width / 4), cy)
                            samples.push({ id, phase, color: [...color], pixel })
                        }
                    }
                    results[fix.name].hdrSamples = samples
                }
                if (['signals-periodic.dsl', 'wave-noise', 'wave-lattice'].includes(fix.name)) {
                    const sample = async t => {
                        await renderer.render(t)
                        return (await readPresented()).data
                    }
                    const edge = await sample(1)
                    const before = await sample(1 - 1 / 600)
                    const after = await sample(1 / 600)
                    const duration = renderer.loopDuration
                    renderer.setLoopDuration(duration * 2)
                    const replay = await sample(0.25)
                    renderer.setLoopDuration(duration)
                    results[fix.name].seam = {
                        maxDelta: maxDiffArrays(frame0.data, edge),
                        before: maxDiffArrays(before, edge),
                        after: maxDiffArrays(after, frame0.data),
                        durationDelta: maxDiffArrays(frameMid.data, replay)
                    }
                }
                if (fix.name === 'orthographic-mirror') {
                    const read = target => renderer.sceneRenderer.backend.readPixels(target)
                    const direct = await read('scene_lit_color')
                    const mirror = await read('scene_planar_lit')
                    const composite = await read('scene_reflect_color')
                    const coverage = async prefix => {
                        const { data } = await read(prefix + 'gbuf_albedo_metallic')
                        let hits = 0
                        for (let i = 0; i < data.length; i += 4) {
                            if (data[i + 1] > data[i] + 10 || data[i + 2] > data[i] + 10) {
                                throw new Error(prefix + ' failed depth or near clipping')
                            }
                            if (data[i] > data[i + 1] + 100) hits++
                        }
                        return hits
                    }
                    results[fix.name].mirror = {
                        directCoverage: await coverage('scene_'),
                        mirrorCoverage: await coverage('scene_planar_'),
                        direct: [64, 192].map(x => sampleAt(direct, x, 91)[0]),
                        mirrored: [64, 192].map(x => sampleAt(mirror, x, 184)[0]),
                        added: [64, 192].map(x => sampleAt(composite, x, 184)[0] - sampleAt(direct, x, 184)[0])
                    }
                }
                if (fix.name === 'camera-parented.dsl') {
                    const rig = renderer.sceneRenderer._mainView
                    const local = renderer.camera.pos
                    const before = [...rig.position]
                    const up = [...rig.up]
                    renderer.camera.set({ pos: [2, 0, 5] })
                    await renderer.render(0)
                    results[fix.name].rig = {
                        local, before, up, after: [...rig.position], target: [...rig.target],
                        written: renderer.camera.pos
                    }
                }
                if (fix.name === 'light-parented.dsl') {
                    const lighting = renderer.sceneRenderer._lightingPassState.pass.uniforms
                    results[fix.name].light = {
                        position: [...lighting['u_lights[0].position']],
                        direction: [...lighting['u_lights[1].direction']],
                        intensity: lighting['u_lights[0].intensity'],
                        eye: [...lighting.u_orthoView]
                    }
                }
                if (renderer.pipeline.backend.gl?.getError()) throw new Error(`GL error after ${fix.name}`)
            }

            // P1-4 synthetic off-axis & negative-projection real-GPU shader checks
            const synthDsl = `search synth
migration 10
scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.05, 0.1, 0.2],
  camera(fov: 60, near: 0.1, far: 100, pos: [3, 0, 0], target: [3, 0, -4]),
  fog(mode: "linear", distance: "radial", color: [0.2, 0.5, 0.9], near: 0, far: 10),
  mesh("plane", width: 4, height: 4, pos: [3, 0, -4], rot: [90, 0, 0])
    .material(solid(color: [0.8, 0.2, 0.1]).emit(strength: 1))
).write(o0)
render(o0)
`
            await compileAndPrepare(synthDsl)
            await renderer.render(0)

            const sr = renderer.sceneRenderer
            const b = sr.backend
            const cx = Math.floor(width / 2)
            const cy = Math.floor(height / 2)
            const identityView = new Float32Array([
                1, 0, 0, 0,
                0, 1, 0, 0,
                0, 0, 1, 0,
                0, 0, 0, 1
            ])
            const flipZView = new Float32Array([
                1, 0, 0, 0,
                0, 1, 0, 0,
                0, 0, -1, 0,
                0, 0, 0, 1
            ])

            const evalDeferredFog = async (distanceMode, viewMatrix) => {
                const frameState = sr._frameState
                b.beginFrame(frameState)
                const lighting = sr._lightingPassState
                lighting.pass.inputs.u_ssao = 'scene_albedo_fallback'
                lighting.pass.inputs.u_envTexture = 'scene_albedo_fallback'
                lighting.pass.inputs.u_reflectionProbe = 'scene_reflection_probe_fallback'
                sr._buildLightingUniforms(
                    lighting,
                    [0, 0, 0],
                    [],
                    [0.05, 0.1, 0.2],
                    [0, 0, 0],
                    [0, 0, 0],
                    0,
                    0,
                    0,
                    0,
                    { mode: 'linear', distance: distanceMode, color: [0.2, 0.5, 0.9], near: 0, far: 10, density: 0.01 },
                    viewMatrix
                )
                b.executePass(lighting.pass, frameState)
                const present = sr._presentPass
                present.inputs.u_texture = 'scene_lit_color'
                present.outputs.color = 'scene_color'
                present.uniforms.u_exposure = 1
                b.executePass(present, frameState)
                b.endFrame()

                const px = await readPresented()
                return sampleAt(px, cx, cy)
            }

            const synthetic = {
                offAxisRadial: await evalDeferredFog('radial', identityView),
                offAxisPlane: await evalDeferredFog('plane', identityView),
                offAxisPlaneAbs: await evalDeferredFog('planeAbs', identityView),
                negProjRadial: await evalDeferredFog('radial', flipZView),
                negProjPlane: await evalDeferredFog('plane', flipZView),
                negProjPlaneAbs: await evalDeferredFog('planeAbs', flipZView)
            }

            // P1-4 end-to-end unfogged reflection probe & unfogged environment background
            const makeProbeScene = (fogClause) => `search synth
migration 10
solid(color: [0.1, 0.4, 0.8]).write(o2)
scene(
  ambient: 0,
  ssao: 0,
  reflections: 1,
  exposure: 1,
  background: [0.05, 0.1, 0.2],
  reflectionProbe: [0, 0, 0],
  reflectionProbeSize: 64,
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 3], target: [0, 0, 0]),
  environment(o2, intensity: 0.2),
  ${fogClause}
  mesh("sphere", radius: 0.9, pos: [0, 0, 0])
    .material(solid(color: [1, 1, 1]).pbr(metallic: 1, roughness: 0.05)),
  mesh("plane", width: 20, height: 20, pos: [0, 0, 15], rot: [-90, 0, 0])
    .material(solid(color: [0.95, 0.1, 0.1]).emit(strength: 2))
).write(o0)
render(o0)
`
            await compileAndPrepare(makeProbeScene('fog(mode: "linear", distance: "radial", color: [0.0, 1.0, 0.0], near: 10, far: 20),'))
            await renderer.render(0)
            const probeFogImg = await readPresented()
            const probeFogBg = sampleAt(probeFogImg, 8, 8)
            const probeFogSphere = sampleAt(probeFogImg, cx, cy)

            await compileAndPrepare(makeProbeScene(''))
            await renderer.render(0)
            const probeNoFogImg = await readPresented()
            const probeNoFogBg = sampleAt(probeNoFogImg, 8, 8)
            const probeNoFogSphere = sampleAt(probeNoFogImg, cx, cy)

            // scene.bindings2 GPU check 1: MIDI, audio, and osc produce pixel-exact output at equal normalized input
            const makeParityDsl = (expr) => `search synth
migration 10
scene(
  ambient: ${expr},
  ssao: 0,
  reflections: 0,
  exposure: ${expr},
  background: [${expr}, 0.08, 0.14],
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 4], target: [0, 0, 0]),
  light(type: "directional", dir: [0.4, -0.7, -0.5], color: [${expr}, 0.8, 0.6], intensity: ${expr}),
  mesh("sphere", radius: 1.1, pos: [0, 0, 0])
    .material(solid(color: [0.7, ${expr}, 0.4]).pbr(metallic: 0.2, roughness: 0.5).emit(strength: ${expr}))
).write(o0)
render(o0)
`
            const normVal = 64 / 127
            await compileAndPrepare(makeParityDsl('osc(type: saw, min: 0.15, max: 0.85)'))
            await renderer.render(normVal)
            const oscImg = await readPresented()

            await compileAndPrepare(makeParityDsl('midi(channel: 1, mode: cc, cc: 7, min: 0.15, max: 0.85)'))
            const midiState = new MidiState()
            midiState.getChannel(1).controlChange(7, 64)
            renderer.setMidiState(midiState)
            await renderer.render(0)
            const midiImg = await readPresented()

            await compileAndPrepare(makeParityDsl('audio(band: low, min: 0.15, max: 0.85)'))
            const audioState = new AudioState()
            audioState.low = normVal
            renderer.setAudioState(audioState)
            await renderer.render(0)
            const audioImg = await readPresented()

            renderer.setMidiState(null)
            renderer.setAudioState(null)

            // scene.bindings2 GPU check 2: ambient inheritance vs explicit gray sky
            const ambInheritedDsl = `search synth
migration 10
scene(
  ambient: osc(type: saw, min: 0.05, max: 0.5),
  ssao: 0,
  reflections: 0,
  exposure: 1,
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 1.5, 4], target: [0, 0, 0]),
  mesh("sphere", radius: 1.1, pos: [0, 0, 0])
    .material(solid(color: [0.8, 0.8, 0.8]).pbr(metallic: 0, roughness: 1))
).write(o0)
render(o0)
`
            await compileAndPrepare(ambInheritedDsl)
            await renderer.render(0)
            const ambLowPx = sampleAt(await readPresented(), cx, cy)
            await renderer.render(0.95)
            const ambHighPx = sampleAt(await readPresented(), cx, cy)

            const ambExplicitSkyDsl = `search synth
migration 10
scene(
  ambient: osc(type: saw, min: 0.05, max: 0.5),
  sky: [0.2, 0.2, 0.2],
  ground: [0.2, 0.2, 0.2],
  ssao: 0,
  reflections: 0,
  exposure: 1,
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 1.5, 4], target: [0, 0, 0]),
  mesh("sphere", radius: 1.1, pos: [0, 0, 0])
    .material(solid(color: [0.8, 0.8, 0.8]).pbr(metallic: 0, roughness: 1))
).write(o0)
render(o0)
`
            await compileAndPrepare(ambExplicitSkyDsl)
            await renderer.render(0)
            const explicitLowPx = sampleAt(await readPresented(), cx, cy)
            await renderer.render(0.95)
            const explicitHighPx = sampleAt(await readPresented(), cx, cy)

            // scene.bindings2 GPU check 3: invalid evaluated tuple (zero light direction) triggers deterministic onError
            const invalidDirDsl = `search synth
migration 10
scene(
  ssao: 0,
  reflections: 0,
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 4], target: [0, 0, 0]),
  light(type: "directional", dir: [osc(type: saw), osc(type: saw), osc(type: saw)]),
  mesh("sphere")
).write(o0)
render(o0)
`
            await compileAndPrepare(invalidDirDsl)
            captureExpectedErrors = []
            const origConsoleError = console.error
            console.error = () => {}
            try {
                await renderer.render(0.5)
            } finally {
                console.error = origConsoleError
            }
            const invalidDirErrors = [...captureExpectedErrors]
            captureExpectedErrors = null

            // Scene instancing substrate checks (1 vs non-instanced exact, 2 vs separate meshes,
            // 257, 16384 single draw, 16385 split draw, negative-determinant cull flip).
            const trs = (pos, rotDeg, scale) => {
                const q = quat.fromEuler(quat.create(), rotDeg[0], rotDeg[1], rotDeg[2])
                return mat4.fromRotationTranslationScale(mat4.create(), q, pos, scale)
            }
            const buildGridInstances = (count) => {
                const cols = Math.ceil(Math.sqrt(count))
                const rows = Math.ceil(count / cols)
                const spanX = 4.6
                const spanY = 3.6
                const cellSize = Math.min(spanX / Math.max(cols, 1), spanY / Math.max(rows, 1))
                const boxScale = Math.max(0.035, Math.min(0.95, cellSize * 1.15))
                const out = new Array(count)
                for (let i = 0; i < count; i++) {
                    const c = i % cols
                    const r = Math.floor(i / cols)
                    const u = cols > 1 ? (c / (cols - 1)) * 2 - 1 : 0
                    const v = rows > 1 ? (r / (rows - 1)) * 2 - 1 : 0
                    const z = -0.35 * ((i % 5) - 2) * 0.25
                    out[i] = {
                        worldMatrix: trs(
                            [u * (spanX * 0.5), v * (spanY * 0.5), z],
                            [(i * 11) % 45, (i * 19) % 60, 0],
                            [boxScale, boxScale, boxScale]
                        ),
                        baseColor: [
                            0.2 + 0.75 * ((u + 1) * 0.5),
                            0.2 + 0.75 * ((v + 1) * 0.5),
                            0.85 - 0.5 * ((u + v + 2) * 0.25)
                        ],
                        metallic: 0.15 + 0.5 * ((i % 4) / 3),
                        roughness: 0.25 + 0.55 * (((i + 1) % 5) / 4),
                        indexPath: [i]
                    }
                }
                return out
            }

            const instancingDsl = fixtures.find(f => f.name === 'instancing-basic.dsl').dsl
            const instancing = {}
            await compileAndPrepare(instancingDsl)
            await renderer.render(0)
            const singleBaseline = await readPresented()

            const tmpl = renderer.sceneTree.getById('instanced_template')
            tmpl.instances = [{ worldMatrix: new Float32Array(tmpl.getWorldMatrix()), indexPath: [0] }]
            await renderer.render(0)
            instancing['instancing-count-1'] = {
                image: await readPresented(),
                baseline: singleBaseline,
                stats: { ...renderer.sceneRenderer.meshRenderer.lastInstancingStats }
            }

            const twoSeparateDsl = `search synth
migration 10
scene(
  ambient: 0.25,
  background: [0.06, 0.08, 0.14],
  ssao: 0,
  reflections: 0,
  camera(fov: 50, pos: [0, 2.2, 6.5], target: [0, 0, 0]),
  light(type: "directional", dir: [-0.45, -0.85, -0.5], color: [1, 0.98, 0.94], intensity: 2),
  light(type: "point", pos: [3.5, 3, 4], color: [0.75, 0.85, 1], intensity: 18, falloff: 1),
  mesh("box", size: [0.75, 0.75, 0.75], pos: [-1.35, 0.15, 0.2], rot: [15, 30, 0], scale: [1.1, 0.9, 1.0])
    .material(solid(color: [0.9, 0.25, 0.2]).pbr(metallic: 0.15, roughness: 0.35)),
  mesh("box", size: [0.75, 0.75, 0.75], pos: [1.35, -0.2, -0.3], rot: [-10, -35, 12], scale: [0.85, 1.25, 0.95])
    .material(solid(color: [0.2, 0.55, 0.92]).pbr(metallic: 0.75, roughness: 0.25))
).write(o0)
render(o0)`
            await compileAndPrepare(twoSeparateDsl)
            await renderer.render(0)
            const twoSeparate = await readPresented()

            await compileAndPrepare(instancingDsl)
            const tmpl2 = renderer.sceneTree.getById('instanced_template')
            tmpl2.instances = [
                {
                    worldMatrix: trs([-1.35, 0.15, 0.2], [15, 30, 0], [1.1, 0.9, 1.0]),
                    baseColor: [0.9, 0.25, 0.2], metallic: 0.15, roughness: 0.35, indexPath: [0]
                },
                {
                    worldMatrix: trs([1.35, -0.2, -0.3], [-10, -35, 12], [0.85, 1.25, 0.95]),
                    baseColor: [0.2, 0.55, 0.92], metallic: 0.75, roughness: 0.25, indexPath: [1]
                }
            ]
            await renderer.render(0)
            instancing['instancing-count-2'] = {
                image: await readPresented(),
                separate: twoSeparate,
                stats: { ...renderer.sceneRenderer.meshRenderer.lastInstancingStats }
            }

            tmpl2.instances = buildGridInstances(257)
            await renderer.render(0)
            instancing['instancing-count-257'] = {
                image: await readPresented(),
                stats: { ...renderer.sceneRenderer.meshRenderer.lastInstancingStats }
            }

            tmpl2.instances = buildGridInstances(16384)
            await renderer.render(0)
            instancing['instancing-count-16384'] = {
                image: await readPresented(),
                timing: await sampleStudy(renderer, readPresented, null),
                stats: { ...renderer.sceneRenderer.meshRenderer.lastInstancingStats }
            }

            const splitInstances = buildGridInstances(16384)
            splitInstances.push({
                worldMatrix: trs([0, 0.75, 2.2], [0, 20, 0], [1.4, 1.4, 1.4]),
                baseColor: [0.1, 0.98, 0.2], metallic: 0, roughness: 0.3, emission: 0.6, indexPath: [16384]
            })
            tmpl2.instances = splitInstances
            await renderer.render(0)
            instancing['instancing-split-16385'] = {
                image: await readPresented(),
                timing: await sampleStudy(renderer, readPresented, null),
                stats: { ...renderer.sceneRenderer.meshRenderer.lastInstancingStats }
            }

            tmpl2.instances = [
                {
                    worldMatrix: trs([-1.3, 0, 0], [12, 28, 0], [1.2, 1.2, 1.2]),
                    baseColor: [0.92, 0.35, 0.2], metallic: 0.1, roughness: 0.4, indexPath: [0]
                },
                {
                    worldMatrix: trs([1.3, 0, 0], [12, -28, 0], [-1.2, 1.2, 1.2]),
                    baseColor: [0.2, 0.85, 0.45], metallic: 0.1, roughness: 0.4, indexPath: [1]
                }
            ]
            await renderer.render(0)
            instancing['instancing-negative-det'] = {
                image: await readPresented(),
                stats: { ...renderer.sceneRenderer.meshRenderer.lastInstancingStats }
            }

            // P1-6 mixed camera/scene markers at 1024x1024
            const side = 1024
            renderer.resize(side, side)
            await compileAndPrepare(mixed)
            if (renderer.pipeline.backend.getName().toLowerCase() !== backend) throw new Error('Mixed backend fallback')
            const markers = []
            for (const fov of [60, 45]) {
                renderer.camera.set({ fov })
                renderer.pipeline.markEdit()
                await renderer.render(0)
                await renderer.render(0)
                const distance = 3.25 * Math.tan(fov * Math.PI / 360)
                for (const id of ['o1', 'o2', 'o3']) {
                    const output = renderer.pipeline.surfaces.get(id)
                    const { data } = await renderer.pipeline.backend.readPixels(output.read)
                    let count = 0, x = 0, y = 0
                    for (let i = 0; i < data.length; i += 4) {
                        if (!(data[i] || data[i + 1] || data[i + 2])) continue
                        count++
                        x += (i / 4) % side + 0.5
                        y += Math.floor(i / 4 / side) + 0.5
                    }
                    const ex = side / 2 * (1 + (id === 'o1' ? -0.3 : 0.3 / distance))
                    const ey = side / 2 * (1 - (id === 'o1' ? 0.2 : 0.2 / distance))
                    const offset = Math.hypot(x / count - ex, y / count - ey)
                    if (!count || offset > 1) throw new Error(`Mixed ${id} fov ${fov} offset ${offset}, hits ${count}`)
                    markers.push({ id, fov, offset })
                }
            }
            if (renderer.pipeline.backend.gl?.getError()) throw new Error('GL error after mixed program')
            await renderer.dispose()
            return {
                markers,
                realizedBackend,
                gpuErrors,
                signalVectors,
                results,
                synthetic,
                probe: { probeFogBg, probeNoFogBg, probeFogSphere, probeNoFogSphere },
                bindingsGpu: {
                    midiVsOscMaxDelta: maxDiffArrays(oscImg.data, midiImg.data),
                    audioVsOscMaxDelta: maxDiffArrays(oscImg.data, audioImg.data),
                    ambLowPx,
                    ambHighPx,
                    explicitLowPx,
                    explicitHighPx,
                    invalidDirErrors
                },
                instancing
            }
        }, { backend: args.backend, fixtures, width: WIDTH, height: HEIGHT, mixed })

        assert.equal(runResult.realizedBackend, args.backend, 'realized backend must match requested backend')
        assert.deepEqual(runResult.gpuErrors, [], `GPU/renderer errors: ${JSON.stringify(runResult.gpuErrors)}`)
        assert.deepEqual(errors, [], `Page/console errors: ${JSON.stringify(errors)}`)

        const assertRgbNear = (actual, expected, tol, label) => {
            for (let i = 0; i < 3; i++) {
                assert.ok(
                    Math.abs(actual[i] - expected[i]) <= tol,
                    `${label}[${i}]: expected ${expected[i]} (±${tol}), got ${actual[i]} (actual=${JSON.stringify(actual)}, expected=${JSON.stringify(expected)})`
                )
            }
        }

        assert.ok(runResult.signalVectors.vectors >= 32 && runResult.signalVectors.maxError <= 1e-6)
        for (const name of fixtureNames.filter(name => /^(signals|colors)-/.test(name))) {
            const sample = runResult.results[name]
            assert.equal(sample.repeatDiff, 0, name + ' repeat')
            assert.equal(sample.seekBackDiff, 0, name + ' seek')
            assert.ok(sample.midDiff > 2, name + ' must move or change color')
        }
        const seam = runResult.results['signals-periodic.dsl'].seam
        assert.ok(seam.maxDelta <= 2, 'unwrapped phase 1 must close')
        assert.ok(seam.before > 0 && seam.after > 0, 'motion on each side of the seam')
        assert.equal(seam.durationDelta, 0, 'duration must not alter a stateless phase')
        for (const name of ['wave-noise', 'wave-lattice']) {
            const cycle = runResult.results[name].seam
            assert.ok(cycle.maxDelta <= 2, name + ' reaches its starting phase')
            assert.equal(cycle.durationDelta, 0, name + ' is independent of duration')
            assert.ok(cycle.before > 0 && cycle.after > 0, name + ' moves on both sides')
        }
        const center = (WIDTH * (HEIGHT / 2) + WIDTH / 2) * 4
        for (const [fixture, expected] of [
            ['colors-hsl.dsl', [0.21404114, 1, 0]],
            ['colors-mix.dsl', [0.050876088, 0.050876088, 0.050876088]]
        ]) {
            const pixel = runResult.results[fixture].mid.slice(center, center + 3)
            assertRgbNear(pixel, expected.map(v => expectedTonemappedByte(v)), 2, fixture)
        }

        const hdrColors = {
            red: [[2, 1, 1], [0.7531698680821839, 0.07037913455866344, 0.07037913455866344], [0, 0, 0]],
            bright: [[2.537155239391517, 0.21404114048223255, 0.21404114048223255],
                [1.6659398809545145, 0.5225215539683925, 0.5225215539683925], [1, 1, 1]]
        }
        const hdrSamples = runResult.results['colors-mix.dsl'].hdrSamples
        assert.equal(hdrSamples.length, 12)
        for (const { id, phase, color, pixel } of hdrSamples) {
            const [name, kind] = id.split('-')
            const expected = hdrColors[name][kind === 'fold' ? 1 : phase * 2]
            const label = id + ' at ' + phase
            if (kind === 'live' && phase !== 0.5) assert.deepEqual(color, expected, label)
            else assertRgbNear(color, expected, 1e-12, label)
            assertRgbNear(pixel, expected.map(v => expectedTonemappedByte(v)), 2, label)
        }

        // 1. P1-4 fog analytic & fixture checks
        const lin = runResult.results['fog-linear.dsl']
        assert.equal(lin.repeatDiff, 0, 'fog-linear repeat must be exact')
        assert.equal(lin.seekBackDiff, 0, 'fog-linear seek-away-and-back must be exact')
        assertRgbNear(lin.centerPixel, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.25), 2, 'fog-linear center (d=4, w=0.25)')
        assert.ok(lin.offAxisPixel[2] > lin.centerPixel[2], `fog-linear off-axis radial fog stronger (${lin.offAxisPixel[2]} > ${lin.centerPixel[2]})`)
        assertRgbNear(lin.bgPixel, [0.05, 0.1, 0.2].map(c => expectedTonemappedByte(c, 1)), 2, 'fog-linear unfogged background')

        const exp = runResult.results['fog-exp.dsl']
        const wExp4 = 1 - Math.exp(-0.2 * 4)
        assert.equal(exp.repeatDiff, 0, 'fog-exp repeat must be exact')
        assert.equal(exp.seekBackDiff, 0, 'fog-exp seek-away-and-back must be exact')
        assertRgbNear(exp.centerPixel, expectedFoggedRgb8([0.9, 0.2, 0.15], [0.1, 0.7, 0.4], wExp4), 2, 'fog-exp center (d=4)')
        assertRgbNear(exp.offAxisPixel, expectedFoggedRgb8([0.9, 0.2, 0.15], [0.1, 0.7, 0.4], wExp4), 2, 'fog-exp off-axis plane matches on-axis')
        assertRgbNear(exp.bgPixel, [0.04, 0.08, 0.16].map(c => expectedTonemappedByte(c, 1)), 2, 'fog-exp unfogged background')

        const exp2 = runResult.results['fog-exp2.dsl']
        const wExp24 = 1 - Math.exp(-Math.pow(0.18 * 4, 2))
        assert.equal(exp2.repeatDiff, 0, 'fog-exp2 repeat must be exact')
        assert.equal(exp2.seekBackDiff, 0, 'fog-exp2 seek-away-and-back must be exact')
        assertRgbNear(exp2.centerPixel, expectedFoggedRgb8([0.15, 0.25, 0.85], [0.85, 0.65, 0.15], wExp24), 2, 'fog-exp2 center (d=4)')
        assertRgbNear(exp2.offAxisPixel, expectedFoggedRgb8([0.15, 0.25, 0.85], [0.85, 0.65, 0.15], wExp24), 2, 'fog-exp2 off-axis planeAbs matches on-axis')
        assertRgbNear(exp2.bgPixel, [0.06, 0.06, 0.14].map(c => expectedTonemappedByte(c, 1)), 2, 'fog-exp2 unfogged background')

        const bnd = runResult.results['fog-bound.dsl']
        assert.equal(bnd.repeatDiff, 0, 'fog-bound repeat must be exact')
        assert.equal(bnd.seekBackDiff, 0, 'fog-bound seek-away-and-back must be exact')
        assert.ok(bnd.midDiff > 10, `fog-bound must vary between t=0 and t=0.25 (got maxDiff=${bnd.midDiff})`)

        const s = runResult.synthetic
        assertRgbNear(s.offAxisRadial, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.5), 2, 'GPU off-axis radial (w=0.5)')
        assertRgbNear(s.offAxisPlane, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.4), 2, 'GPU off-axis plane (w=0.4)')
        assertRgbNear(s.offAxisPlaneAbs, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.4), 2, 'GPU off-axis planeAbs (w=0.4)')
        assertRgbNear(s.negProjRadial, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.5), 2, 'GPU neg-proj radial (w=0.5)')
        assertRgbNear(s.negProjPlane, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.0), 2, 'GPU neg-proj plane clamped to 0 (w=0.0)')
        assertRgbNear(s.negProjPlaneAbs, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.4), 2, 'GPU neg-proj planeAbs (w=0.4)')

        assert.deepEqual(runResult.probe.probeFogBg, runResult.probe.probeNoFogBg, 'background with environment() stays unfogged')
        assertRgbNear(runResult.probe.probeFogSphere, runResult.probe.probeNoFogSphere, 2, 'reflection probe capture stays unfogged')
        assert.ok(runResult.probe.probeFogSphere[0] > runResult.probe.probeFogSphere[1] + 40, 'mirror sphere reflects unfogged red wall')

        // 2. scene.bindings2 fixtures & GPU contract checks
        for (const name of ['bindings-fog.dsl', 'bindings-light.dsl', 'bindings-material.dsl', 'bindings-volume-scene.dsl']) {
            const r = runResult.results[name]
            assert.equal(r.repeatDiff, 0, `${name}: repeat must be exact`)
            assert.equal(r.seekBackDiff, 0, `${name}: seek-away-and-back must be exact`)
            assert.ok(r.midDiff > 5, `${name}: must animate visibly between t=0 and t=0.25 (got midDiff=${r.midDiff})`)
        }

        const bg = runResult.bindingsGpu
        assert.equal(bg.midiVsOscMaxDelta, 0, `MIDI vs OSC equal-input parity must be exact (got ${bg.midiVsOscMaxDelta})`)
        assert.equal(bg.audioVsOscMaxDelta, 0, `Audio vs OSC equal-input parity must be exact (got ${bg.audioVsOscMaxDelta})`)
        assert.ok(bg.ambHighPx[0] > bg.ambLowPx[0] + 20, `omitted sky/ground must brighten with bound ambient (${bg.ambHighPx[0]} vs ${bg.ambLowPx[0]})`)
        assert.deepEqual(bg.explicitHighPx, bg.explicitLowPx, 'explicit sky/ground stays fixed while bound ambient changes')
        assert.ok(
            bg.invalidDirErrors.some(msg => /light\[0\]\.dir.*zero-length/i.test(msg)),
            `invalid zero direction must report light[0].dir deterministically (got ${JSON.stringify(bg.invalidDirErrors)})`
        )

        for (const fix of fixtures.filter(fix => !fix.name.startsWith('fog-') && !fix.name.startsWith('bindings-'))) {
            const { data, width, height, repeatDiff, seekBackDiff } = runResult.results[fix.name]
            assert.equal(repeatDiff, 0, fix.name + ' repeat')
            assert.equal(seekBackDiff, 0, fix.name + ' return after seek')
            assert.ok(data.some((v, i) => i % 4 === 0 && v > 30), fix.name + ' visible surface')
            if (fix.volume) {
                let hits = 0
                let disagreements = 0
                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width / 2; x++) {
                        const i = (y * width + x) * 4
                        if (data[i] > 30) hits++
                        if (data[i] !== data[i + width * 2]) disagreements++
                    }
                }
                assert.ok(hits > 0 && hits <= 96 * 96, fix.name + ' off-axis volume silhouette')
                assert.equal(disagreements, 0, fix.name + ' parallel rays sample identical volumes')
            }
        }
        const geometry = runResult.results
        const rgb = (name, x, y) => {
            const { data, width } = geometry[name]
            const i = 4 * (y * width + x)
            return data.slice(i, i + 3)
        }
        for (const sign of [1, -1]) {
            const grid = geometry['grid-uv-' + sign]
            const plane = geometry['plane-uv-' + sign]
            assert.ok(diffRgba(grid.data, plane.data).maxDelta <= 1, 'grid vs rotated plane ' + sign)
        }
        const corners = new Set()
        for (const x of [75, 180]) {
            for (const y of [75, 180]) {
                const original = rgb('grid-uv-1', x, y)
                corners.add(original.join('/'))
                assertRgbNear(rgb('grid-uv--1', 255 - x, y), original, 1, 'mirrored UV corner')
            }
        }
        assert.equal(corners.size, 4, 'asymmetric texture corners')
        for (const name of ['wrap', 'highlight']) {
            const seam = geometry[name + '-1']
            const opposite = geometry[name + '--1']
            assert.ok(seam.midDiff > 10 && opposite.midDiff > 10, name + ' must move')
            for (const key of ['data', 'mid']) {
                const { maxDelta } = diffRgba(seam[key], opposite[key])
                assert.ok(maxDelta <= 2, name + ' across seam and poles, ' + key + ' delta ' + maxDelta)
            }
        }
        const meshes = 'geometry-primitives2.dsl'
        for (const [x, channel] of [[48, 0], [128, 1], [208, 2]]) {
            const color = rgb(meshes, x, 128)
            assert.ok(color[channel] > 120 && color[channel] === Math.max(...color), 'primitive at ' + x)
        }
        const loaded = 'geometry-instanced-loaded.dsl'
        for (const x of [72, 184]) assert.ok(rgb(loaded, x, 128)[0] > 120, 'loaded instance at ' + x)
        assert.ok(rgb(loaded, 128, 128)[0] < 30, 'separate loaded silhouettes')
        const obj = geometry['geometry-loaded-obj.dsl']
        const gltf = geometry['geometry-loaded-gltf.dsl']
        // The two file formats describe the same triangle, half a world unit apart.
        const shift = WIDTH / 8
        let area = 0
        for (let y = 0; y < HEIGHT; y++) {
            for (let x = 0; x < WIDTH; x++) {
                const i = (y * WIDTH + x) * 4
                const here = obj.data[i] > 120
                if (here) area++
                assert.equal(here, x + shift < WIDTH && gltf.data[i + shift * 4] > 120, 'OBJ vs glTF coverage')
            }
        }
        assert.equal(area, WIDTH * HEIGHT * 1.75 / 16, 'projected triangle area')
        const ortho = runResult.results['camera-ortho.dsl']
        const pixel = (x, y) => ortho.data.slice((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3)
        const near = [expectedTonemappedByte(0.85), 0, 0]
        const far = [expectedTonemappedByte(0.55), 0, 0]
        assertRgbNear(pixel(64, 128), near, 2, 'near box occludes green box')
        assertRgbNear(pixel(192, 128), far, 2, 'farther box has stronger plane fog')
        for (let y = 0; y < HEIGHT; y++) {
            for (let x = 0; x < WIDTH; x++) {
                const visible = y >= 96 && y < 160 && x % 128 >= 32 && x % 128 < 96
                const i = (y * WIDTH + x) * 4
                if ((ortho.data[i] > 30) !== visible || ortho.data[i + 1] || ortho.data[i + 2]) {
                    assert.fail(`wrong orthographic silhouette or clipping at ${x},${y}: ${pixel(x, y)}`)
                }
            }
        }
        const { mirror } = runResult.results['orthographic-mirror']
        assert.ok(mirror.directCoverage > 0, 'mirror fixture has visible geometry')
        assert.equal(mirror.mirrorCoverage, mirror.directCoverage, 'mirrored orthographic silhouettes')
        for (const pair of [mirror.direct, mirror.mirrored]) {
            assert.ok(pair[0] > 80 && pair[0] === pair[1], 'parallel highlights ' + JSON.stringify(mirror))
        }
        assert.ok(mirror.added.every(d => d > 30), 'both planar highlights reach the composite ' + JSON.stringify(mirror))
        const { rig } = runResult.results['camera-parented.dsl']
        assert.deepEqual(rig.local, [1, 0, 5])
        assert.deepEqual(rig.before, [0, 0, 5])
        assert.deepEqual(rig.written, [2, 0, 5])
        assert.deepEqual(rig.after, [-2, 0, 5])
        assert.deepEqual(rig.target, [0, 0, 0])
        assertRgbNear(rig.up, [-1 / Math.sqrt(5), 2 / Math.sqrt(5), 0], 1e-6, 'camera up')
        const { light } = runResult.results['light-parented.dsl']
        assert.deepEqual(light.position, [0, 2, 3])
        assert.equal(light.intensity, 4)
        assertRgbNear(light.direction, [-1 / 3, -2 / 3, -2 / 3], 1e-6, 'light direction')
        assertRgbNear(light.eye, [0, 0, 1], 1e-6, 'parallel eye vector')

        // Instancing substrate assertions (1 vs non-instanced exact, 2 vs separate exact, 257, 16384, 16385 split, neg-det)
        const inst = runResult.instancing
        const instSummary = {}
        {
            const c1 = inst['instancing-count-1']
            assert.equal(c1.stats.drawCount, 1)
            assert.equal(c1.stats.instanceCount, 1)
            const d1 = diffRgba(c1.image.data, c1.baseline.data)
            assert.equal(d1.maxDelta, 0, `instancing count 1 must match non-instanced path pixel-identically (got ${d1.maxDelta})`)
            instSummary['instancing-count-1'] = { draws: c1.stats.drawCount, instances: c1.stats.instanceCount, bytes: c1.stats.textureBytes, vsNonInstancedMaxDelta: d1.maxDelta }

            const c2 = inst['instancing-count-2']
            assert.equal(c2.stats.drawCount, 1)
            assert.equal(c2.stats.instanceCount, 2)
            const d2 = diffRgba(c2.image.data, c2.separate.data)
            assert.equal(d2.maxDelta, 0, `instancing count 2 must match separately drawn meshes (got ${d2.maxDelta})`)
            instSummary['instancing-count-2'] = { draws: c2.stats.drawCount, instances: c2.stats.instanceCount, bytes: c2.stats.textureBytes, vsSeparateMaxDelta: d2.maxDelta }

            for (const [id, expectedCount] of [['instancing-count-257', 257], ['instancing-count-16384', 16384]]) {
                const c = inst[id]
                assert.equal(c.stats.drawCount, 1, `${id}: expected 1 draw`)
                assert.equal(c.stats.instanceCount, expectedCount)
                let nonBg = 0
                for (let i = 0; i < c.image.data.length; i += 4) {
                    if (c.image.data[i] > 30 || c.image.data[i + 1] > 30 || c.image.data[i + 2] > 45) nonBg++
                }
                assert.ok(nonBg > 1000, `${id}: expected visible instanced coverage (nonBg=${nonBg})`)
                instSummary[id] = { draws: c.stats.drawCount, instances: c.stats.instanceCount, bytes: c.stats.textureBytes, nonBg }
            }

            const cSplit = inst['instancing-split-16385']
            assert.equal(cSplit.stats.drawCount, 2, '16385 must split into 2 geometry draws')
            assert.equal(cSplit.stats.instanceCount, 16385)
            const centerIdx = (Math.floor(HEIGHT / 2) * WIDTH + Math.floor(WIDTH / 2)) * 4
            const centerG = cSplit.image.data[centerIdx + 1]
            const baseG = inst['instancing-count-16384'].image.data[centerIdx + 1]
            assert.ok(centerG > 140 && centerG > baseG + 20, `split draw hero instance must be visible at center (G=${centerG}, baseG=${baseG})`)
            instSummary['instancing-split-16385'] = { draws: cSplit.stats.drawCount, instances: cSplit.stats.instanceCount, bytes: cSplit.stats.textureBytes, centerG }

            const cNeg = inst['instancing-negative-det']
            assert.equal(cNeg.stats.drawCount, 2, 'mixed pos/neg det must split into back and front draws')
            assert.equal(cNeg.stats.instanceCount, 2)
            let leftHits = 0
            let rightHits = 0
            for (let y = 0; y < HEIGHT; y++) {
                for (let x = 0; x < WIDTH; x++) {
                    const at = (y * WIDTH + x) * 4
                    const r = cNeg.image.data[at]
                    const g = cNeg.image.data[at + 1]
                    if (x < WIDTH / 2 && r > 60 && r > g + 20) leftHits++
                    if (x >= WIDTH / 2 && g > 60 && g > r + 20) rightHits++
                }
            }
            assert.ok(leftHits > 200 && rightHits > 200, `negative-det mirrored instance must render (leftHits=${leftHits}, rightHits=${rightHits})`)
            instSummary['instancing-negative-det'] = { draws: cNeg.stats.drawCount, instances: cNeg.stats.instanceCount, leftHits, rightHits }
        }

        // Each fixture uses a four-unit orthographic view. Check the entire
        // emission mask independently of the renderer's world matrices.
        const layouts = {
            line: [5, 1, Array.from({ length: 5 }, (_, k) =>
                [-1.5 + k * 0.75, 0, 0.5 - k / 16, 0.5 - k / 16])],
            ring: [4, 1, [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, y]) => [x, y, 0.5, 0.25])],
            nested: [6, 2, [-1, 0, 1].flatMap(x => [-0.5, 0.5].map(y => [x, y, 0.375, 0.375]))],
            limits: [16385, 2, [[0, 0, 0.5, 0.5]]]
        }
        for (const [layout, [instances, draws, boxes]] of Object.entries(layouts)) {
            const name = `replicate-${layout}.dsl`
            const { data, width, height, stats, repeatDiff, seekBackDiff } = runResult.results[name]
            assert.equal(stats.instanceCount, instances, name + ' instances')
            assert.equal(stats.drawCount, draws, name + ' draws')
            assert.equal(repeatDiff, 0, name + ' repeat')
            assert.equal(seekBackDiff, 0, name + ' seek')
            let covered = 0
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
                const px = 4 * ((x + 0.5) / width - 0.5)
                const py = 4 * ((y + 0.5) / height - 0.5)
                const expected = boxes.some(([cx, cy, w, h]) => Math.abs(px - cx) < w / 2 && Math.abs(py - cy) < h / 2)
                const hit = data[(y * width + x) * 4] > 100
                if (hit !== expected) assert.fail(`${name} coverage at (${x}, ${y}) expected ${expected}`)
                if (hit) covered++
            }
            instSummary[name] = { instances, draws, covered, repeatDiff, seekBackDiff }
        }

        // Scene iterate() fixture draw-call and instance-count verification
        const iterateSummary = {}
        for (const [name, expectedDraws, expectedInstances] of [
            ['iterate-grid.dsl', 1, 20],
            ['iterate-nested.dsl', 1, 30],
            ['iterate-material.dsl', 3, 15]
        ]) {
            const entry = runResult.results[name]
            assert.ok(entry?.stats, `${name}: expected instancing stats`)
            assert.equal(entry.stats.drawCount, expectedDraws, `${name}: expected ${expectedDraws} instanced draw(s)`)
            assert.equal(entry.stats.instanceCount, expectedInstances, `${name}: expected ${expectedInstances} instances`)
            const bg = entry.bgPixel
            let fgPixels = 0
            const buckets = new Set()
            for (let i = 0; i < entry.data.length; i += 4) {
                const d = Math.max(
                    Math.abs(entry.data[i] - bg[0]),
                    Math.abs(entry.data[i + 1] - bg[1]),
                    Math.abs(entry.data[i + 2] - bg[2])
                )
                if (d > 15) {
                    fgPixels++
                    buckets.add(`${entry.data[i] >> 4},${entry.data[i + 1] >> 4},${entry.data[i + 2] >> 4}`)
                }
            }
            assert.ok(fgPixels > 1000, `${name}: expected visible instanced foreground coverage (fgPixels=${fgPixels})`)
            assert.ok(buckets.size >= 10, `${name}: expected per-instance color variation (uniqueColorBuckets=${buckets.size})`)
            iterateSummary[name] = {
                draws: entry.stats.drawCount,
                instances: entry.stats.instanceCount,
                bytes: entry.stats.textureBytes,
                fgPixels,
                uniqueColorBuckets: buckets.size
            }
        }

        const printTone = verifyPrintStudy(runResult.results)
        const waveCoverage = verifyWaveStudy(runResult.results)
        const primary = runResult.results['camera-relief.dsl']
        const { depth, albedo, normal, linear } = primary.buffers
        assert.ok(primary.midDiff > 2, 'the orbit and fog must change the image')
        const stripes = new Set()
        const mirroredLight = runResult.results['relief-mirror'].buffers.linear
        let brighterLeft = 0
        let brighterRight = 0
        let flatDepth
        const reliefDepths = new Set()
        for (let p = 0; p < primary.mask.length; p++) {
            const i = 4 * p
            if (primary.mask[p] === 1) {
                flatDepth ??= depth[i]
                assert.equal(depth[i], flatDepth, 'equal depth across the stripe plane')
                assert.ok(Math.abs(normal[i + 3] - 96) <= 1, 'mesh roughness')
                assert.ok(normal[i + 2] >= 254, 'foreground faces camera')
                stripes.add(albedo[i])
            } else if (primary.mask[p] === 2) {
                assert.ok(depth[i] > 0)
                reliefDepths.add(depth[i])
                // The reflected light has positive x. Compare opposite-facing
                // density normals, away from the flat foreground and silhouette.
                if (normal[i + 2] > 192) {
                    if (normal[i] < 95 && linear[i] > mirroredLight[i]) brighterLeft++
                    if (normal[i] > 160 && linear[i] < mirroredLight[i]) brighterRight++
                }
                assert.ok(Math.abs(normal[i + 3] - 159) <= 1, 'volume roughness')
            }
        }
        assert.ok(stripes.size > 4 && reliefDepths.size > 1, 'striped foreground and asymmetric depth')
        assert.ok(brighterLeft && brighterRight, 'mirroring the light moves the highlight between opposing normals')
        // At this view the density box covers [-0.25, 1.75] in x, behind
        // the plane through x=0.205. Check the depth winner in that overlap.
        const at = (view, x, y) => view.mask[Math.floor((2 - y) * HEIGHT / 4) * WIDTH + Math.floor((2 + x) * WIDTH / 4)]
        assert.equal(at(primary, 0, 0), 1, 'foreground wins the overlap')
        assert.equal(at(primary, 1.9, 0), 0, 'beyond the volume')
        assert.equal(at(runResult.results['relief-edge'], 1.9, 0), 2, 'volume reaches the edge')
        for (const name of ['relief-clear', 'relief-orbit', 'relief-mirror']) {
            const other = runResult.results[name]
            for (const field of ['depth', 'normal', 'albedo']) {
                assert.ok(other.buffers[field].every((v, i) => v === primary.buffers[field][i]), name + ' changed ' + field)
            }
            assert.ok(linear.some((v, i) => v !== other.buffers.linear[i]), name + ' must change linear light')
            assert.ok(primary.data.every((v, i) => primary.mask[i >> 2] || v === other.data[i]), name + ' changed background')
        }
        for (const name of ['relief-edge', 'relief-perspective']) {
            assert.ok(runResult.results[name].mask.some((v, i) => v !== primary.mask[i]), name + ' silhouette')
        }
        assert.ok(runResult.results['relief-voxel'].buffers.normal.some((v, i) => v !== normal[i]), 'voxel normals')

        // 3. WebGL2 reference save / WebGPU cross-backend parity per §2.3
        //    (6 for mesh and background; 8 for smooth volume, 7 for voxel volume)
        const SMOOTH_VOLUME_PARITY_CEILING = 8
        const VOXEL_VOLUME_PARITY_CEILING = 7
        await fs.mkdir(REF_DIR, { recursive: true })
        const paritySummary = {}
        const allRefImages = [
            ...fixtures.map(fix => [fix.name, runResult.results[fix.name], fix.dsl]),
            ['colors-mix-hdr', { width: WIDTH, height: HEIGHT, data: runResult.results['colors-mix.dsl'].hdr }, ''],
            ...fixtures.filter(fix => fix.geometryProbe || fix.wave || /^(signals|colors)-/.test(fix.name)).map(fix => {
                const { width, height, mid } = runResult.results[fix.name]
                return [fix.name + '-mid', { width, height, data: mid }, fix.dsl]
            }),
            ...Object.entries(inst).map(([id, entry]) => [id, entry.image, ''])
        ]
        for (const [name, cur, dsl] of allRefImages) {
            const refPath = path.join(REF_DIR, `${name}.png`)
            if (cur.mode) {
                const maskPath = path.join(REF_DIR, name + '.mask')
                const reference = args.backend === 'webgl2'
                if (reference) await fs.writeFile(maskPath, cur.mask)
                const mask = reference ? cur.mask : await fs.readFile(maskPath)
                for (const [field, data] of Object.entries({ color: cur.data, ...cur.buffers })) {
                    const key = field === 'color' ? name : name + '-' + field
                    const file = path.join(REF_DIR, key + '.png')
                    if (reference) await writePng(file, cur.width, cur.height, data)
                    const ref = reference ? cur : PNG.sync.read(await fs.readFile(file))
                    assert.equal(ref.width, cur.width)
                    assert.equal(ref.height, cur.height)
                    try {
                        paritySummary[key] = compareRelief({ mask, data: reference ? data : ref.data },
                            { mask: cur.mask, data }, cur.mode)
                    } catch (error) {
                        throw new Error(key + ': ' + error.message)
                    }
                }
                continue
            }
            if (args.backend === 'webgl2') {
                await writePng(refPath, cur.width, cur.height, cur.data)
                paritySummary[name] = { role: 'webgl2-reference', saved: true }
            } else {
                const refBuf = await fs.readFile(refPath)
                const refPng = PNG.sync.read(refBuf)
                assert.equal(refPng.width, cur.width)
                assert.equal(refPng.height, cur.height)
                const { maxDelta, diffPixels } = diffRgba(refPng.data, cur.data)
                const hasVolume = /\bvolume\s*\(/.test(dsl)
                const isVoxel = hasVolume && /mode\s*:\s*"voxel"/.test(dsl)
                const ceiling = !hasVolume
                    ? RGBA8_PARITY_CEILING
                    : (isVoxel ? VOXEL_VOLUME_PARITY_CEILING : SMOOTH_VOLUME_PARITY_CEILING)
                assert.ok(
                    maxDelta <= ceiling,
                    `${name}: WebGPU vs WebGL2 maxDelta=${maxDelta} exceeds ceiling ${ceiling}`
                )
                paritySummary[name] = { maxDelta, diffPixels, ceiling }
            }
        }

        console.log(JSON.stringify({
            runner: 'run_scene_composition_playwright',
            backend: runResult.realizedBackend,
            fixtures: fixtureNames,
            mixedCameraOffsets: runResult.markers,
            signalVectors: runResult.signalVectors,
            signalSeam: seam,
            printTone,
            waveCoverage,
            studySamples: Object.fromEntries(Object.entries({ ...runResult.results, ...inst }).filter(([, v]) => v.timing)
                .map(([name, { timing, stats }]) => [name, { ...timing, ...stats }])),
            hdrSamples,
            syntheticPassed: true,
            probeUnfoggedPassed: true,
            probeMirrorPixel: runResult.probe.probeFogSphere,
            bindingsGpu: {
                midiVsOscMaxDelta: bg.midiVsOscMaxDelta,
                audioVsOscMaxDelta: bg.audioVsOscMaxDelta,
                ambLowPx: bg.ambLowPx,
                ambHighPx: bg.ambHighPx,
                explicitLowPx: bg.explicitLowPx,
                explicitHighPx: bg.explicitHighPx,
                invalidDirErrorCount: bg.invalidDirErrors.length
            },
            instancingSummary: instSummary,
            iterateSummary,
            paritySummary
        }, null, 2))
    } finally {
        await context.close()
    }
})
}

if (isDirectEntry()) {
    await runPlaywrightSceneComposition()
}
