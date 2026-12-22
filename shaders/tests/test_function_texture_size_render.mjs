#!/usr/bin/env node
/**
 * Regression test for function-valued texture-sizing parameters:
 *   1. pointsEmit(stateSize: () => 128) allocates 128x128 particle state
 *      textures and renders identically to stateSize: x128 on WebGL2 and WebGPU.
 *   2. noise3d(volumeSize: () => 16) allocates 16x256 volume/geometry atlases
 *      and renders identically to volumeSize: x16 on WebGL2 and WebGPU.
 *   3. reactionDiffusion(zoom: () => 4) (scopedParams) allocates 32x32 state
 *      textures at 128x128 and renders identically to zoom: x4 on WebGL2 and WebGPU.
 *
 *   node shaders/tests/test_function_texture_size_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const backendArg = process.argv.indexOf('--backend')
const requested = backendArg >= 0 ? process.argv[backendArg + 1] : 'both'
const backends = requested === 'both' ? ['webgl2', 'webgpu'] : [requested]
if (!backends.every((b) => b === 'webgpu' || b === 'webgl2')) {
    throw new Error(`backend must be webgl2, webgpu, or both (got ${requested})`)
}

const CASES = [
    {
        name: 'stateSize',
        width: 640,
        height: 360,
        frames: 120,
        timeStep: 1 / 600,
        effects: ['synth/perlin', 'synth/noise', 'render/pointsEmit', 'points/physarum', 'render/pointsRender'],
        texturePattern: '^global_xyz.*_read$',
        expectedDims: [128, 128],
        fnDsl: `search synth, filter, render, points, mixer
perlin(scale: 35, colorMode: rgb).write(o1)
noise(scaleX: 80, scaleY: 80, seed: 5, speed: 30).subchain(name: "agents", id: "agbasecolor") { .pointsEmit(stateSize: () => 128).physarum(diffuseTex: read(o1)).pointsRender(density: 50, intensity: 80) }.write(o0)
render(o0)`,
        refDsl: `search synth, filter, render, points, mixer
perlin(scale: 35, colorMode: rgb).write(o1)
noise(scaleX: 80, scaleY: 80, seed: 5, speed: 30).subchain(name: "agents", id: "agbasecolor") { .pointsEmit(stateSize: x128).physarum(diffuseTex: read(o1)).pointsRender(density: 50, intensity: 80) }.write(o0)
render(o0)`,
    },
    {
        name: 'volumeSize',
        width: 128,
        height: 128,
        frames: 2,
        timeStep: 0,
        effects: ['synth3d/noise3d', 'render/render3d'],
        texturePattern: 'volumeCache$',
        expectedDims: [16, 256],
        fnDsl: `search synth3d, render
noise3d(volumeSize: () => 16, seed: 1).render3d().write(o0)
render(o0)`,
        refDsl: `search synth3d, render
noise3d(volumeSize: x16, seed: 1).render3d().write(o0)
render(o0)`,
    },
    {
        name: 'zoom',
        width: 128,
        height: 128,
        frames: 10,
        timeStep: 1 / 60,
        effects: ['synth/reactionDiffusion'],
        texturePattern: 'rd_state.*_read$',
        expectedDims: [32, 32],
        fnDsl: `search synth
reactionDiffusion(zoom: () => 4, seed: 1).write(o0)
render(o0)`,
        refDsl: `search synth
reactionDiffusion(zoom: x4, seed: 1).write(o0)
render(o0)`,
    },
]

function summarizeImage(pngBuffer) {
    const png = PNG.sync.read(pngBuffer)
    let rgbSum = 0
    let lit = 0
    for (let i = 0; i < png.data.length; i += 4) {
        const r = png.data[i]
        const g = png.data[i + 1]
        const b = png.data[i + 2]
        rgbSum += r + g + b
        if (r > 0 || g > 0 || b > 0) lit++
    }
    const pixels = png.width * png.height
    return { png, meanRgb: rgbSum / (pixels * 3), lit, pixels }
}

function diffPixels(a, b) {
    assert.equal(a.data.length, b.data.length, 'image sizes must match')
    let diff = 0
    for (let i = 0; i < a.data.length; i += 4) {
        if (
            a.data[i] !== b.data[i] ||
            a.data[i + 1] !== b.data[i + 1] ||
            a.data[i + 2] !== b.data[i + 2] ||
            a.data[i + 3] !== b.data[i + 3]
        ) {
            diff++
        }
    }
    return diff
}

async function renderProgram(browser, baseUrl, backendName, spec, dsl) {
    const preferWebGPU = backendName === 'webgpu'
    const page = await browser.newPage({ viewport: { width: spec.width, height: spec.height }, deviceScaleFactor: 1 })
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
        await page.goto(`${baseUrl}/effects/manifest.json`)
        await page.setContent(
            `<link rel="icon" href="data:,"><style>body{margin:0}canvas{display:block}</style>` +
            `<canvas id="canvas" width="${spec.width}" height="${spec.height}"></canvas>`,
        )
        const meta = await page.evaluate(async ({ baseUrl: base, preferWebGPU: useGpu, spec: cfg, program }) => {
            const { CanvasRenderer } = await import(`${base}/shaders/src/index.js`)
            const renderer = new CanvasRenderer({
                canvas: document.getElementById('canvas'),
                width: cfg.width,
                height: cfg.height,
                basePath: `${base}`, useBundles: true, bundlePath: `${base}/effects`,
                preferWebGPU: useGpu,
            })
            await renderer.loadManifest()
            await renderer.loadEffects(cfg.effects)
            await renderer.compile(program)
            renderer.stop()
            for (let i = 0; i < cfg.frames; i++) {
                await renderer.render(i * cfg.timeStep)
            }
            if (renderer.pipeline.backend.device?.queue) {
                await renderer.pipeline.backend.device.queue.onSubmittedWorkDone()
            }
            const re = new RegExp(cfg.texturePattern)
            let matchedTex = null
            for (const [id, tex] of renderer.pipeline.backend.textures.entries()) {
                if (re.test(id)) {
                    matchedTex = { id, width: tex.width, height: tex.height }
                    break
                }
            }
            return {
                backend: renderer.pipeline.backend.getName(),
                matchedTex,
            }
        }, { baseUrl, preferWebGPU, spec, program: dsl })
        const screenshot = await page.locator('canvas').screenshot()
        assert.deepEqual(errors, [], `${backendName} ${spec.name} page/console errors:\n${errors.join('\n')}`)
        return { ...meta, image: summarizeImage(screenshot) }
    } finally {
        await page.close()
    }
}

async function runBackend(browser, baseUrl, backendName) {
    const expectedBackend = backendName === 'webgpu' ? 'WebGPU' : 'WebGL2'
    const measurements = []

    for (const spec of CASES) {
        const fnRes = await renderProgram(browser, baseUrl, backendName, spec, spec.fnDsl)
        const refRes = await renderProgram(browser, baseUrl, backendName, spec, spec.refDsl)
        assert.equal(fnRes.backend, expectedBackend, `${backendName}: expected ${expectedBackend}, got ${fnRes.backend}`)
        assert.equal(refRes.backend, expectedBackend, `${backendName}: expected ${expectedBackend}, got ${refRes.backend}`)
        const differing = diffPixels(fnRes.image.png, refRes.image.png)
        measurements.push({ spec, fnRes, refRes, differing })
        console.log(
            `${backendName} ${spec.name}: fnTex=${fnRes.matchedTex?.width}x${fnRes.matchedTex?.height} ` +
            `refTex=${refRes.matchedTex?.width}x${refRes.matchedTex?.height} ` +
            `fnMeanRgb=${fnRes.image.meanRgb.toFixed(2)} refMeanRgb=${refRes.image.meanRgb.toFixed(2)} ` +
            `diffPixels=${differing}/${fnRes.image.pixels}`,
        )
    }

    for (const { spec, fnRes, refRes, differing } of measurements) {
        assert.ok(fnRes.matchedTex, `${backendName} ${spec.name}: expected matching sized texture`)
        assert.deepEqual(
            [fnRes.matchedTex.width, fnRes.matchedTex.height],
            spec.expectedDims,
            `${backendName} ${spec.name}: function-valued texture dims must be ${spec.expectedDims.join('x')}`,
        )
        assert.deepEqual(
            [refRes.matchedTex.width, refRes.matchedTex.height],
            spec.expectedDims,
            `${backendName} ${spec.name}: reference texture dims must be ${spec.expectedDims.join('x')}`,
        )
        assert.ok(refRes.image.lit > 0, `${backendName} ${spec.name}: reference image must be non-blank`)
        assert.equal(
            differing,
            0,
            `${backendName} ${spec.name}: function-valued render must equal literal render (${differing} pixels differ)`,
        )
        console.log(
            `PASS ${backendName} ${spec.name}: ${spec.expectedDims.join('x')} tex, ` +
            `meanRgb=${fnRes.image.meanRgb.toFixed(2)}, 0/${fnRes.image.pixels} pixels differ`,
        )
    }
}

const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()
try {
    for (const backendName of backends) {
        await runBackend(browser, baseUrl, backendName)
    }
} finally {
    await browser.close()
    await releaseServer()
}
