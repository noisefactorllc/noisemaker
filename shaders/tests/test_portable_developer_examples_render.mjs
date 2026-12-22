#!/usr/bin/env node
/**
 * Rendered GPU tests for the Portable developer worked examples and the
 * empty-directory author workflow (WebGL2 and WebGPU).
 *
 * Covers every required public feature category on real GPU backends:
 * - starter synth presented canvas orientation (gradient-sweep)
 * - simple filter (tint-filter)
 * - two-input mixer (split-mixer)
 * - persistent simulation (trail-sim, multi-frame accumulation)
 * - volume producer / filter / render chain (volume-slab-3d -> volume-tint-3d -> volume-slice-render)
 * - point geometry with split GLSL stages + WGSL (point-lattice)
 * - mesh and binary assets (mesh-normal-card)
 * - standard engine capability (overlay-threads using noisemaker/worm-overlay)
 * - third-party trusted host provider (host-provider using shaders/portable/host-providers/gradient.js)
 * - single-language packages (glsl-only-tint on WebGL2 + WebGPU refusal; wgsl-only-tint on WebGPU + WebGL2 refusal)
 * - empty-directory unfamiliar author effect (create -> ZIP -> render v1 -> modify -> ZIP -> reload & render v2)
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { readPackageDirectory } from '../../scripts/validate-portable.mjs'
import { packagePortable } from '../../scripts/package-portable.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const EXAMPLES_DIR = path.join(REPO_ROOT, 'shaders/portable/examples')
process.env.SHADE_PROJECT_ROOT = REPO_ROOT
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')

const SIZE = 64
const BACKENDS = [
    { backend: 'webgl2', name: 'WebGL2', preferWebGPU: false },
    { backend: 'webgpu', name: 'WebGPU', preferWebGPU: true },
]

function pixelAt(frame, x, y) {
    const offset = (y * frame.width + x) * 4
    return Array.from(frame.data.subarray(offset, offset + 4))
}

function countPixels(frame, predicate) {
    let count = 0
    for (let y = 0; y < frame.height; y++) {
        for (let x = 0; x < frame.width; x++) {
            if (predicate(pixelAt(frame, x, y))) count++
        }
    }
    return count
}

// readPixels() returns the top row first on both backends. These checks are
// written in texture row order, bottom row first, so the rows are turned over.
function textureRows(capture) {
    const data = new Uint8Array(capture.data)
    const rowBytes = capture.width * 4
    const rows = new Uint8Array(data.length)
    for (let y = 0; y < capture.height; y++) {
        rows.set(data.subarray((capture.height - 1 - y) * rowBytes, (capture.height - y) * rowBytes), y * rowBytes)
    }
    return { width: capture.width, height: capture.height, data: rows }
}

function compareFrames(a, b, tolerance = 0) {
    let mismatchedPixels = 0
    let maxChannelDiff = 0
    const samples = []
    for (let y = 0; y < a.height; y++) {
        for (let x = 0; x < a.width; x++) {
            const left = pixelAt(a, x, y)
            const right = pixelAt(b, x, y)
            const diff = Math.max(...left.map((value, channel) => Math.abs(value - right[channel])))
            maxChannelDiff = Math.max(maxChannelDiff, diff)
            if (diff <= tolerance) continue
            mismatchedPixels++
            if (samples.length < 8) samples.push({ x, y, got: left, expected: right })
        }
    }
    return { mismatchedPixels, maxChannelDiff, samples }
}

function serializeFiles(fileMap) {
    return [...fileMap.entries()].map(([name, bytes]) => [name, Array.from(bytes)])
}

function rowMeanRgb(frame, y) {
    const sums = [0, 0, 0]
    for (let x = 0; x < frame.width; x++) {
        const px = pixelAt(frame, x, y)
        sums[0] += px[0]
        sums[1] += px[1]
        sums[2] += px[2]
    }
    return sums.map(sum => sum / frame.width)
}

async function renderPresentedCase(browser, baseUrl, spec, target) {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } })
    const messages = []
    page.on('console', message => {
        if (isReadbackPerformanceWarning(message.type(), message.text())) return
        if (message.type() === 'error' || message.type() === 'warning') {
            messages.push(`[${message.type()}] ${message.text()}`)
        }
    })
    page.on('pageerror', error => messages.push(`[pageerror] ${error.message}`))
    try {
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        const result = await page.evaluate(async ({ baseUrl, entries, backend, preferWebGPU, dsl, time, size }) => {
            const { CanvasRenderer, loadPortablePackage } = await import(`${baseUrl}/shaders/src/index.js`)
            document.body.style.margin = '0'
            const canvas = document.createElement('canvas')
            canvas.width = size
            canvas.height = size
            canvas.style.display = 'block'
            document.body.appendChild(canvas)

            const renderer = new CanvasRenderer({ canvas, width: size, height: size, basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU })
            window.__disposePresentedCase = () => renderer.dispose()
            const files = new Map(entries.map(([name, bytes]) => [name, new Uint8Array(bytes)]))
            const loaded = loadPortablePackage(files, { backend })
            if (loaded.diagnostics.length > 0) {
                return { refused: true, diagnostics: loaded.diagnostics }
            }
            await renderer.registerPortableEffect({ ...loaded.definition, shaders: loaded.shaders })
            await renderer.compile(dsl)
            renderer.stop()
            await renderer.pipeline.whenAsyncInitsSettled()
            await renderer.render(time)
            await renderer.pipeline.whenAsyncInitsSettled()
            await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone?.()
            return { refused: false, backend: renderer.pipeline.backend.getName() }
        }, {
            baseUrl,
            entries: serializeFiles(readPackageDirectory(path.join(EXAMPLES_DIR, spec.dir))),
            backend: target.backend,
            preferWebGPU: target.preferWebGPU,
            dsl: spec.dsl,
            time: spec.time,
            size: SIZE,
        })
        assert.deepEqual(messages, [], `${spec.name} on ${target.name}: browser console:\n${messages.join('\n')}`)
        assert.equal(result.refused, false, `${spec.name} on ${target.name}: unexpectedly refused: ${JSON.stringify(result.diagnostics)}`)
        assert.equal(result.backend, target.name, `${spec.name} must run on ${target.name}`)
        const png = PNG.sync.read(await page.locator('canvas').screenshot())
        assert.equal(png.width, SIZE, `${spec.name} on ${target.name}: presented width`)
        assert.equal(png.height, SIZE, `${spec.name} on ${target.name}: presented height`)
        return { width: png.width, height: png.height, data: png.data }
    } finally {
        try { await page.evaluate(() => window.__disposePresentedCase?.()) } catch { /* ignore */ }
        await page.close()
    }
}

async function renderInPage({
    baseUrl,
    packages,
    zips,
    backend,
    preferWebGPU,
    dsl,
    builtinEffects,
    surface,
    frames,
    mesh,
    hostProviderModule,
    stepParams,
    size,
}) {
    const {
        CanvasRenderer,
        createCapabilityRegistry,
        fileMapFromZip,
        loadPortablePackage,
    } = await import(`${baseUrl}/shaders/src/index.js`)

    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    document.body.appendChild(canvas)
    const renderer = new CanvasRenderer({ canvas, width: size, height: size, basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU })
    if (builtinEffects && builtinEffects.length > 0) {
        await renderer.loadManifest()
        await renderer.loadEffects(builtinEffects)
    }

    let capabilities
    if (hostProviderModule) {
        const mod = await import(`${baseUrl}/${hostProviderModule}`)
        capabilities = createCapabilityRegistry()
        capabilities.register(mod.gradientProvider)
    }

    const loadedPackages = []
    for (const entries of packages || []) {
        const files = new Map(entries.map(([name, bytes]) => [name, new Uint8Array(bytes)]))
        const loaded = loadPortablePackage(files, { backend })
        if (loaded.diagnostics.length > 0) {
            return { refused: true, diagnostics: loaded.diagnostics }
        }
        await renderer.registerPortableEffect(
            { ...loaded.definition, shaders: loaded.shaders },
            capabilities ? { capabilities } : {}
        )
        loadedPackages.push(loaded)
    }
    for (const zipBytes of zips || []) {
        const unzipped = await fileMapFromZip(new Uint8Array(zipBytes))
        if (!unzipped.files) return { refused: true, diagnostics: unzipped.diagnostics }
        const loaded = loadPortablePackage(unzipped.files, { backend })
        if (loaded.diagnostics.length > 0) {
            return { refused: true, diagnostics: loaded.diagnostics }
        }
        await renderer.registerPortableEffect(
            { ...loaded.definition, shaders: loaded.shaders },
            capabilities ? { capabilities } : {}
        )
        loadedPackages.push(loaded)
    }

    await renderer.compile(dsl)
    renderer.stop()
    await renderer.pipeline.whenAsyncInitsSettled()
    if (stepParams) {
        const targetPass = renderer.pipeline.graph.passes.find(pass => pass.effectKey === stepParams.effectKey)
        if (!targetPass) throw new Error(`missing pass for ${stepParams.effectKey}`)
        renderer.applyStepParameterValues({ [`step_${targetPass.stepIndex ?? 1}`]: stepParams.values })
        await renderer.pipeline.whenAsyncInitsSettled()
    }
    if (frames && frames > 1 && renderer.pipeline.hasSimulation) {
        renderer.pipeline.resetSimulation(0)
    }

    let meshVertices = null
    if (mesh) {
        const assetBytes = loadedPackages[0].assets.get(mesh)
        if (!assetBytes) throw new Error(`missing mesh asset ${mesh}`)
        const result = await renderer.loadOBJFromString(new TextDecoder().decode(assetBytes), 'mesh0')
        if (!result.success) throw new Error(`mesh asset failed to load: ${result.error}`)
        meshVertices = result.vertexCount
    }

    const captures = []
    const frameCount = frames || 1
    for (let i = 0; i < frameCount; i++) {
        // normalizedTime spans a 10-second loop; 1/600 advances exactly one 60 Hz step.
        await renderer.render(i / 600)
        await renderer.pipeline.whenAsyncInitsSettled()
        await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone?.()
        const target = renderer.pipeline.surfaces.get(surface || 'o0').read
        const pixels = await renderer.pipeline.backend.readPixels(target)
        captures.push({
            backend: renderer.pipeline.backend.getName(),
            width: pixels.width,
            height: pixels.height,
            data: Array.from(pixels.data),
        })
    }

    return {
        refused: false,
        backend: renderer.pipeline.backend.getName(),
        hasSimulation: Boolean(renderer.pipeline.hasSimulation),
        meshVertices,
        assetKeys: loadedPackages.map(pkg => [...pkg.assets.keys()].sort()),
        captures,
    }
}

async function runCase(browser, baseUrl, spec, target) {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } })
    const messages = []
    page.on('console', message => {
        if (isReadbackPerformanceWarning(message.type(), message.text())) return
        if (message.type() === 'error' || message.type() === 'warning') {
            messages.push(`[${message.type()}] ${message.text()}`)
        }
    })
    page.on('pageerror', error => messages.push(`[pageerror] ${error.message}`))
    try {
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        const result = await page.evaluate(renderInPage, {
            baseUrl,
            packages: (spec.dirs || []).map(dir => serializeFiles(readPackageDirectory(path.join(EXAMPLES_DIR, dir)))),
            zips: (spec.zipBuffers || []).map(buf => Array.from(buf)),
            backend: target.backend,
            preferWebGPU: target.preferWebGPU,
            dsl: spec.dsl,
            builtinEffects: spec.builtinEffects || [],
            surface: spec.surface || 'o0',
            frames: spec.frames || 1,
            mesh: spec.mesh || null,
            hostProviderModule: spec.hostProviderModule || null,
            stepParams: spec.stepParams || null,
            size: SIZE,
        })
        assert.deepEqual(messages, [], `${spec.name} on ${target.name}: browser console:\n${messages.join('\n')}`)
        if (!spec.expectRefused) {
            assert.equal(result.refused, false, `${spec.name} on ${target.name}: unexpectedly refused: ${JSON.stringify(result.diagnostics)}`)
            assert.equal(result.backend, target.name, `${spec.name} must run on ${target.name}`)
        }
        return result
    } finally {
        await page.close()
    }
}

test('worked Portable examples and empty-directory author workflow render on WebGL2 and WebGPU', async t => {
    const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
    const baseUrl = await acquireServer(undefined, REPO_ROOT, effectsDir)
    let browser
    try {
        browser = await launchShaderTestBrowser()

        await t.test('gradient-sweep (presented canvas orientation and WebGL2/WebGPU parity)', async () => {
            const spec = {
                name: 'gradient-sweep',
                dir: 'gradient-sweep',
                dsl: 'search user\ngradientSweep(speed: 1.0).write(o0)\nrender(o0)',
                time: 1 / 6,
            }
            const topT = (SIZE - 0.5) / SIZE
            const bottomT = 0.5 / SIZE
            const expectedTop = [topT * 255, (topT * 0.6 + 0.2) * 255, (1 - topT) * 255]
            const expectedBottom = [bottomT * 255, (bottomT * 0.6 + 0.2) * 255, (1 - bottomT) * 255]
            const presented = {}
            for (const target of BACKENDS) {
                const frame = await renderPresentedCase(browser, baseUrl, spec, target)
                const topRow = rowMeanRgb(frame, 0)
                const bottomRow = rowMeanRgb(frame, SIZE - 1)
                for (let c = 0; c < 3; c++) {
                    assert.ok(Math.abs(topRow[c] - expectedTop[c]) <= 2,
                        `${target.name}: top row should be orange ${JSON.stringify(expectedTop.map(Math.round))}, got ${JSON.stringify(topRow.map(Math.round))}`)
                    assert.ok(Math.abs(bottomRow[c] - expectedBottom[c]) <= 2,
                        `${target.name}: bottom row should be blue ${JSON.stringify(expectedBottom.map(Math.round))}, got ${JSON.stringify(bottomRow.map(Math.round))}`)
                }
                presented[target.backend] = frame
            }
            const parity = compareFrames(presented.webgl2, presented.webgpu, 1)
            assert.equal(parity.mismatchedPixels, 0,
                `gradient-sweep presented canvas parity (maxChannelDiff=${parity.maxChannelDiff}): ${JSON.stringify(parity)}`)
        })

        await t.test('tint-filter (simple filter)', async () => {
            const spec = {
                name: 'tint-filter',
                dirs: ['tint-filter'],
                builtinEffects: ['synth/solid'],
                dsl: 'search user, synth\nsolid(color: #ff0000).tintFilter(tint: #0000ff, amount: 0.5).write(o0)\nrender(o0)',
            }
            const frames = {}
            for (const target of BACKENDS) {
                const res = await runCase(browser, baseUrl, spec, target)
                const frame = textureRows(res.captures[0])
                const center = pixelAt(frame, 32, 32)
                assert.ok(Math.abs(center[0] - 128) <= 1 && center[1] === 0 && Math.abs(center[2] - 128) <= 1 && center[3] === 255,
                    `${target.name}: expected purple [128,0,128,255], got ${JSON.stringify(center)}`)
                frames[target.backend] = frame
            }
            const parity = compareFrames(frames.webgl2, frames.webgpu, 1)
            assert.equal(parity.mismatchedPixels, 0, `tint-filter parity: ${JSON.stringify(parity)}`)
        })

        await t.test('split-mixer (two-input mixer)', async () => {
            const spec = {
                name: 'split-mixer',
                dirs: ['split-mixer'],
                builtinEffects: ['synth/solid'],
                surface: 'o1',
                dsl: 'search user, synth\nsolid(color: #0000ff).write(o0)\nsolid(color: #ff0000).splitMixer(tex: read(o0), split: 0.5).write(o1)\nrender(o1)',
            }
            const frames = {}
            for (const target of BACKENDS) {
                const res = await runCase(browser, baseUrl, spec, target)
                const frame = textureRows(res.captures[0])
                assert.deepEqual(pixelAt(frame, 8, 32), [255, 0, 0, 255], `${target.name}: left half red`)
                assert.deepEqual(pixelAt(frame, 56, 32), [0, 0, 255, 255], `${target.name}: right half blue`)
                assert.equal(countPixels(frame, p => p[0] === 255 && p[2] === 0), 32 * 64, `${target.name}: exact left half count`)
                assert.equal(countPixels(frame, p => p[0] === 0 && p[2] === 255), 32 * 64, `${target.name}: exact right half count`)
                frames[target.backend] = frame
            }
            const parity = compareFrames(frames.webgl2, frames.webgpu, 0)
            assert.equal(parity.mismatchedPixels, 0, `split-mixer parity: ${JSON.stringify(parity)}`)
        })

        await t.test('trail-sim (persistent multi-frame simulation)', async () => {
            const spec = {
                name: 'trail-sim',
                dirs: ['trail-sim'],
                builtinEffects: ['synth/solid'],
                frames: 3,
                dsl: 'search user, synth\nsolid(color: #ffffff).trailSim(decay: 0.5, gain: 0.25).write(o0)\nrender(o0)',
            }
            const lastFrames = {}
            for (const target of BACKENDS) {
                const res = await runCase(browser, baseUrl, spec, target)
                assert.equal(res.hasSimulation, true, `${target.name}: trail-sim must register as a simulation`)
                const vals = res.captures.map(c => pixelAt(textureRows(c), 32, 32)[0])
                // Frame 0: 0.25 (~64), Frame 1: 0.375 (~96), Frame 2: 0.4375 (~112)
                assert.ok(vals[0] < vals[1] && vals[1] < vals[2], `${target.name}: expected monotonic accumulation, got ${JSON.stringify(vals)}`)
                assert.ok(Math.abs(vals[0] - 64) <= 2, `${target.name}: frame 0 expected ~64, got ${vals[0]}`)
                assert.ok(Math.abs(vals[1] - 96) <= 2, `${target.name}: frame 1 expected ~96, got ${vals[1]}`)
                assert.ok(Math.abs(vals[2] - 112) <= 2, `${target.name}: frame 2 expected ~112, got ${vals[2]}`)
                lastFrames[target.backend] = textureRows(res.captures[2])
            }
            const parity = compareFrames(lastFrames.webgl2, lastFrames.webgpu, 1)
            assert.equal(parity.mismatchedPixels, 0, `trail-sim parity: ${JSON.stringify(parity)}`)
        })

        await t.test('volume producer -> filter -> render chain (volume-slab-3d, volume-tint-3d, volume-slice-render)', async () => {
            const spec = {
                name: 'volume-chain',
                dirs: ['volume-slab-3d', 'volume-tint-3d', 'volume-slice-render'],
                dsl: 'search user\nvolumeSlab3d(volumeSize: 16).volumeTint3d(volumeSize: 16, greenBoost: 0.5).volumeSliceRender(volumeSize: 16).write(o0)\nrender(o0)',
            }
            const expectedData = new Uint8Array(SIZE * SIZE * 4)
            for (let y = 0; y < SIZE; y++) {
                for (let x = 0; x < SIZE; x++) {
                    const z = (y >> 4) * 4 + (x >> 4)
                    expectedData.set([17 * (x % 16), 191, 17 * z, 255], (y * SIZE + x) * 4)
                }
            }
            const expected = { width: SIZE, height: SIZE, data: expectedData }
            const frames = {}
            for (const target of BACKENDS) {
                const res = await runCase(browser, baseUrl, spec, target)
                const frame = textureRows(res.captures[0])
                const diff = compareFrames(frame, expected, 1)
                assert.equal(diff.mismatchedPixels, 0, `${target.name}: volume chain mismatch: ${JSON.stringify(diff)}`)
                frames[target.backend] = frame
            }
            const parity = compareFrames(frames.webgl2, frames.webgpu, 1)
            assert.equal(parity.mismatchedPixels, 0, `volume chain parity: ${JSON.stringify(parity)}`)
        })

        await t.test('point-lattice (split GLSL .vert/.frag stages + WGSL)', async () => {
            const spec = {
                name: 'point-lattice',
                dirs: ['point-lattice'],
                dsl: 'search user\npointLattice().write(o0)\nrender(o0)',
            }
            const expectedData = new Uint8Array(SIZE * SIZE * 4)
            for (let y = 0; y < SIZE; y++) {
                for (let x = 0; x < SIZE; x++) {
                    const px = (x % 16 === 8 && y % 16 === 8)
                        ? [Math.round((x >> 4) / 3 * 255), Math.round((y >> 4) / 3 * 255), 255, 255]
                        : [0, 0, 0, 255]
                    expectedData.set(px, (y * SIZE + x) * 4)
                }
            }
            const expected = { width: SIZE, height: SIZE, data: expectedData }
            const frames = {}
            for (const target of BACKENDS) {
                const res = await runCase(browser, baseUrl, spec, target)
                const frame = textureRows(res.captures[0])
                const diff = compareFrames(frame, expected, 0)
                assert.equal(diff.mismatchedPixels, 0, `${target.name}: point-lattice mismatch: ${JSON.stringify(diff)}`)
                frames[target.backend] = frame
            }
            const parity = compareFrames(frames.webgl2, frames.webgpu, 0)
            assert.equal(parity.mismatchedPixels, 0, `point-lattice parity: ${JSON.stringify(parity)}`)
        })

        await t.test('mesh-normal-card (OBJ mesh upload and binary asset preservation)', async () => {
            const spec = {
                name: 'mesh-normal-card',
                dirs: ['mesh-normal-card'],
                mesh: 'assets/quad.obj',
                dsl: 'search user\nmeshNormalCard().write(o0)\nrender(o0)',
            }
            const frames = {}
            for (const target of BACKENDS) {
                const res = await runCase(browser, baseUrl, spec, target)
                assert.equal(res.meshVertices, 6, `${target.name}: quad OBJ has 6 vertices`)
                assert.deepEqual(res.assetKeys[0], ['assets/palette.bin', 'assets/quad.obj'])
                const frame = textureRows(res.captures[0])
                assert.deepEqual(pixelAt(frame, 32, 32), [0, 0, 255, 255], `${target.name}: center covered by +Z normal`)
                assert.equal(countPixels(frame, p => p[2] === 255 && p[0] === 0 && p[1] === 0), 32 * 32, `${target.name}: 32x32 quad`)
                frames[target.backend] = frame
            }
            const parity = compareFrames(frames.webgl2, frames.webgpu, 0)
            assert.equal(parity.mismatchedPixels, 0, `mesh-normal-card parity: ${JSON.stringify(parity)}`)
        })

        await t.test('overlay-threads (standard built-in capability)', async () => {
            const spec = {
                name: 'overlay-threads',
                dirs: ['overlay-threads'],
                builtinEffects: ['synth/solid'],
                dsl: 'search user, synth\nsolid(color: #202830).threads(density: 0.8, seed: 1, alpha: 0.8).write(o0)\nrender(o0)',
            }
            const frames = {}
            for (const target of BACKENDS) {
                const res = await runCase(browser, baseUrl, spec, target)
                const frame = textureRows(res.captures[0])
                const bgCount = countPixels(frame, p => Math.abs(p[0] - 32) <= 1 && Math.abs(p[1] - 40) <= 1 && Math.abs(p[2] - 48) <= 1)
                const drawnCount = countPixels(frame, p => p[0] > 60 && p[1] > 60 && p[2] > 60)
                assert.ok(bgCount > 0, `${target.name}: expected background pixels`)
                assert.ok(drawnCount > 20, `${target.name}: expected visible capability-drawn threads, got ${drawnCount}`)
                frames[target.backend] = frame
            }
            const parity = compareFrames(frames.webgl2, frames.webgpu, 2)
            assert.equal(parity.mismatchedPixels, 0, `overlay-threads parity: ${JSON.stringify(parity)}`)
        })

        await t.test('host-provider (third-party trusted host capability provider)', async () => {
            const spec = {
                name: 'host-provider',
                dirs: ['host-provider'],
                builtinEffects: ['synth/solid'],
                hostProviderModule: 'shaders/portable/host-providers/gradient.js',
                stepParams: {
                    effectKey: 'user.gradientWash',
                    values: { top: [0.9, 0.5, 0.2], bottom: [0.1, 0.2, 0.6] },
                },
                dsl: 'search user, synth\nsolid(color: #101820).gradientWash(alpha: 1.0).write(o0)\nrender(o0)',
            }
            const frames = {}
            for (const target of BACKENDS) {
                const res = await runCase(browser, baseUrl, spec, target)
                const frame = textureRows(res.captures[0])
                const row0 = pixelAt(frame, 32, 0)
                const rowLast = pixelAt(frame, 32, SIZE - 1)
                // Top color is [0.9, 0.5, 0.2] (~[230, 128, 51]), bottom is [0.1, 0.2, 0.6] (~[26, 51, 153]).
                // Verify both endpoints are present and distinct across the vertical gradient.
                const matchesColor = (px, exp) => exp.every((v, i) => Math.abs(px[i] - v) <= 2)
                const topColor = [230, 128, 51, 255]
                const bottomColor = [26, 51, 153, 255]
                assert.ok(
                    (matchesColor(row0, bottomColor) && matchesColor(rowLast, topColor)) ||
                    (matchesColor(row0, topColor) && matchesColor(rowLast, bottomColor)),
                    `${target.name}: expected vertical gradient endpoints, got row0=${JSON.stringify(row0)} rowLast=${JSON.stringify(rowLast)}`
                )
                frames[target.backend] = frame
            }
            const parity = compareFrames(frames.webgl2, frames.webgpu, 2)
            assert.equal(parity.mismatchedPixels, 0, `host-provider parity: ${JSON.stringify(parity)}`)
        })

        await t.test('single-language packages (glsl-only-tint and wgsl-only-tint)', async () => {
            const glslSpec = {
                name: 'glsl-only-tint',
                dirs: ['glsl-only-tint'],
                builtinEffects: ['synth/solid'],
                dsl: 'search user, synth\nsolid(color: #ff0000).glslOnlyTint(tint: #00ff00, amount: 0.5).write(o0)\nrender(o0)',
            }
            const glslOk = await runCase(browser, baseUrl, glslSpec, BACKENDS[0])
            const glslPx = pixelAt(textureRows(glslOk.captures[0]), 32, 32)
            assert.ok(Math.abs(glslPx[0] - 128) <= 1 && Math.abs(glslPx[1] - 128) <= 1 && glslPx[2] === 0 && glslPx[3] === 255,
                `glsl-only-tint on WebGL2: expected [128,128,0,255], got ${JSON.stringify(glslPx)}`)
            const glslRefused = await runCase(browser, baseUrl, { ...glslSpec, expectRefused: true }, BACKENDS[1])
            assert.equal(glslRefused.refused, true)
            assert.ok(glslRefused.diagnostics.some(d => d.code === 'missing-backend'))

            const wgslSpec = {
                name: 'wgsl-only-tint',
                dirs: ['wgsl-only-tint'],
                builtinEffects: ['synth/solid'],
                dsl: 'search user, synth\nsolid(color: #ff0000).wgslOnlyTint(tint: #0000ff, amount: 0.5).write(o0)\nrender(o0)',
            }
            const wgslOk = await runCase(browser, baseUrl, wgslSpec, BACKENDS[1])
            const wgslPx = pixelAt(textureRows(wgslOk.captures[0]), 32, 32)
            assert.ok(Math.abs(wgslPx[0] - 128) <= 1 && wgslPx[1] === 0 && Math.abs(wgslPx[2] - 128) <= 1 && wgslPx[3] === 255,
                `wgsl-only-tint on WebGPU: expected [128,0,128,255], got ${JSON.stringify(wgslPx)}`)
            const wgslRefused = await runCase(browser, baseUrl, { ...wgslSpec, expectRefused: true }, BACKENDS[0])
            assert.equal(wgslRefused.refused, true)
            assert.ok(wgslRefused.diagnostics.some(d => d.code === 'missing-backend'))
        })

        await t.test('empty-directory author workflow renders v1 and modified v2 from exported ZIPs on both backends', async () => {
            const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-author-render-'))
            try {
                const effectDir = path.join(workdir, 'author-ripple')
                fs.mkdirSync(path.join(effectDir, 'glsl'), { recursive: true })
                fs.mkdirSync(path.join(effectDir, 'wgsl'), { recursive: true })
                const def = {
                    format: 'noisemaker-portable-effect',
                    version: 2,
                    name: 'Author Ripple',
                    func: 'authorRipple',
                    namespace: 'user',
                    starter: false,
                    tags: ['color'],
                    globals: {
                        tint: { type: 'color', default: [0.0, 1.0, 0.0], uniform: 'tint', ui: { label: 'tint', control: 'color' } },
                    },
                    passes: {
                        main: { program: 'ripple', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } },
                    },
                    defaultProgram: 'search user, synth\nsolid(color: #ff0000).authorRipple().write(o0)\nrender(o0)',
                }
                const writeVersion = (mixFactor) => {
                    fs.writeFileSync(path.join(effectDir, 'definition.json'), JSON.stringify(def, null, 2) + '\n')
                    fs.writeFileSync(path.join(effectDir, 'glsl/ripple.glsl'),
                        `#version 300 es\nprecision highp float;\nuniform sampler2D inputTex;\nuniform vec3 tint;\nout vec4 fragColor;\nvoid main() { vec4 b = texelFetch(inputTex, ivec2(gl_FragCoord.xy), 0); fragColor = vec4(mix(b.rgb, tint, ${mixFactor}), 1.0); }\n`)
                    fs.writeFileSync(path.join(effectDir, 'wgsl/ripple.wgsl'),
                        `@group(0) @binding(0) var inputTex: texture_2d<f32>;\n@group(0) @binding(1) var<uniform> tint: vec3<f32>;\n@fragment fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> { let b = textureLoad(inputTex, vec2<i32>(i32(pos.x), i32(pos.y)), 0); return vec4<f32>(mix(b.rgb, tint, ${mixFactor}), 1.0); }\n`)
                }
                writeVersion('0.25')
                const zip1Path = path.join(workdir, 'v1.zip')
                packagePortable(effectDir, zip1Path)
                const zip1 = fs.readFileSync(zip1Path)

                writeVersion('0.75')
                const zip2Path = path.join(workdir, 'v2.zip')
                packagePortable(effectDir, zip2Path)
                const zip2 = fs.readFileSync(zip2Path)

                for (const [label, zipBuf, expR, expG] of [
                    ['author-v1', zip1, 191, 64],
                    ['author-v2', zip2, 64, 191],
                ]) {
                    const frames = {}
                    for (const target of BACKENDS) {
                        const res = await runCase(browser, baseUrl, {
                            name: label,
                            zipBuffers: [zipBuf],
                            builtinEffects: ['synth/solid'],
                            dsl: def.defaultProgram,
                        }, target)
                        const frame = textureRows(res.captures[0])
                        const px = pixelAt(frame, 32, 32)
                        assert.ok(Math.abs(px[0] - expR) <= 1 && Math.abs(px[1] - expG) <= 1 && px[2] === 0 && px[3] === 255,
                            `${label} on ${target.name}: expected [${expR},${expG},0,255], got ${JSON.stringify(px)}`)
                        frames[target.backend] = frame
                    }
                    const parity = compareFrames(frames.webgl2, frames.webgpu, 1)
                    assert.equal(parity.mismatchedPixels, 0, `${label} parity: ${JSON.stringify(parity)}`)
                }
            } finally {
                fs.rmSync(workdir, { recursive: true, force: true })
            }
        })

        await t.test('empty-directory author package hot-reloads live in demo/shaders/package.html on file edits', async () => {
            const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-author-hotreload-'))
            const effectDir = path.join(workdir, 'author-hot-reload')
            fs.mkdirSync(path.join(effectDir, 'glsl'), { recursive: true })
            fs.mkdirSync(path.join(effectDir, 'wgsl'), { recursive: true })
            const def = {
                format: 'noisemaker-portable-effect',
                version: 2,
                name: 'Author Hot Reload',
                func: 'authorHotReload',
                namespace: 'user',
                starter: true,
                tags: ['color'],
                globals: {},
                passes: {
                    main: { program: 'hot', inputs: {}, outputs: { fragColor: 'outputTex' } },
                },
                defaultProgram: 'search user\nauthorHotReload().write(o0)\nrender(o0)',
            }
            const writeColor = (r, g, b) => {
                fs.writeFileSync(path.join(effectDir, 'definition.json'), JSON.stringify(def, null, 2) + '\n')
                fs.writeFileSync(path.join(effectDir, 'glsl/hot.glsl'),
                    `#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(${r}, ${g}, ${b}, 1.0); }\n`)
                fs.writeFileSync(path.join(effectDir, 'wgsl/hot.wgsl'),
                    `@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(${r}, ${g}, ${b}, 1.0); }\n`)
            }
            writeColor('1.0', '0.0', '0.0')

            const authorServer = http.createServer((req, res) => {
                const pathname = new URL(req.url, 'http://127.0.0.1').pathname.replace(/^\/+/, '')
                const filePath = path.resolve(effectDir, pathname)
                const headers = {
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Expose-Headers': 'ETag, Last-Modified',
                }
                if (!filePath.startsWith(effectDir + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
                    res.writeHead(404, headers)
                    res.end()
                    return
                }
                const bytes = fs.readFileSync(filePath)
                const etag = `"${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16)}"`
                headers['ETag'] = etag
                headers['Content-Type'] = filePath.endsWith('.json') ? 'application/json' : 'text/plain'
                res.writeHead(200, headers)
                res.end(req.method === 'HEAD' ? undefined : bytes)
            })

            const page = await browser.newPage({ viewport: { width: 128, height: 128 } })
            let iframeRedirectHits = 0
            let distEffectsHits = 0
            await page.route('**/demo/shaders/index.html?package=1*', async route => {
                const reqUrl = new URL(route.request().url())
                if (reqUrl.searchParams.get('bundles') === '1') {
                    await route.continue().catch(() => {})
                    return
                }
                iframeRedirectHits++
                reqUrl.searchParams.set('bundles', '1')
                await route.fulfill({ status: 302, headers: { Location: reqUrl.toString() } }).catch(() => {})
            })
            await page.route('**/dist/effects/**', async route => {
                const rel = new URL(route.request().url()).pathname.slice('/dist/effects/'.length)
                distEffectsHits++
                await route.continue({ url: `${baseUrl}/effects/${rel}` }).catch(() => {})
            })
            const errors = []
            page.on('pageerror', err => errors.push(err.message))
            page.on('console', msg => {
                if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) {
                    errors.push(msg.text())
                }
            })
            try {
                await new Promise(resolve => authorServer.listen(0, '127.0.0.1', resolve))
                const authorUrl = `http://127.0.0.1:${authorServer.address().port}/`
                await page.goto(`${baseUrl}/demo/shaders/package.html?package=${encodeURIComponent(authorUrl)}`, { waitUntil: 'networkidle' })
                await page.waitForFunction(() => {
                    const el = document.getElementById('status')
                    return el && el.className === 'success' && /Loaded/.test(el.textContent || '')
                }, null, { timeout: 20000 })
                const realmHandle = await page.$('iframe.portable-realm.active')
                assert.ok(realmHandle, 'active portable-realm iframe exists')
                const realmSearch = await (await realmHandle.contentFrame()).evaluate(() => location.search)
                assert.equal(new URLSearchParams(realmSearch).get('package'), '1', 'iframe preserves package=1')
                assert.equal(new URLSearchParams(realmSearch).get('bundles'), '1', 'iframe sees bundles=1 in location.search')
                assert.ok(iframeRedirectHits > 0, 'package=1 iframe redirect interception exercised')
                assert.ok(distEffectsHits > 0, '/dist/effects/** interception exercised')

                const sampleCenter = () => page.evaluate(async () => {
                    const renderer = window.__portableCanvasRenderer
                    renderer.stop()
                    await renderer.render(0)
                    const pixels = await renderer.pipeline.backend.readPixels(renderer.pipeline.surfaces.get('o0').read)
                    const idx = ((pixels.height >> 1) * pixels.width + (pixels.width >> 1)) * 4
                    return Array.from(pixels.data.subarray(idx, idx + 4))
                })

                assert.deepEqual(await sampleCenter(), [255, 0, 0, 255], 'initial empty-directory author package renders red')

                await page.evaluate(() => {
                    const status = document.getElementById('status')
                    window.__hotEvents = []
                    new MutationObserver(() => {
                        window.__hotEvents.push({ text: status.textContent, className: status.className })
                    }).observe(status, { childList: true, characterData: true, attributes: true, subtree: true })
                })

                writeColor('0.0', '1.0', '0.0')

                await page.waitForFunction(() => {
                    const events = window.__hotEvents || []
                    const trigger = events.findIndex(ev => /Shader changes detected, reloading/.test(ev.text))
                    if (trigger < 0) return false
                    const el = document.getElementById('status')
                    return events.slice(trigger + 1).some(ev => ev.className === 'success' && /Loaded/.test(ev.text)) &&
                        el && el.className === 'success' && /Loaded/.test(el.textContent || '')
                }, null, { timeout: 20000 })

                assert.deepEqual(await sampleCenter(), [0, 255, 0, 255], 'edited empty-directory author package hot-reloads to green')
                assert.deepEqual(errors, [], `unexpected viewer errors: ${errors.join('\n')}`)
            } finally {
                await page.close()
                await new Promise(resolve => authorServer.close(resolve))
                fs.rmSync(workdir, { recursive: true, force: true })
            }
        })
    } finally {
        await browser?.close()
        await releaseServer()
    }
})
