#!/usr/bin/env node
/**
 * Regression test for filter/normalMap tangent-space normal encoding:
 *   1. On a black-to-white vertical step fixture, no output pixel has blue
 *      below 128 on WebGL2 or WebGPU (the normal never points below the surface).
 *   2. Flat areas still encode +Z as (128, 128, 255).
 *   3. The X sign at the step (x = 63, 64) stays opposite to the X sign at the
 *      wrapped seam (x = 0, 127).
 *   4. At row y = 64, RGB matches the analytic unit-normal encoding of
 *      n = normalize(vec3(dx, dy, 1.0)) * 0.5 + 0.5 for the shader's
 *      half-scaled Sobel step response (dx = +-2): within +-1 of (13, 128, 185)
 *      at x = 63, 64 and (242, 128, 185) at x = 0, 127.
 *
 *   node shaders/tests/test_normal_map_surface_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const backendArg = process.argv.indexOf('--backend')
const requested = backendArg >= 0 ? process.argv[backendArg + 1] : 'both'
const backends = requested === 'both' ? ['webgpu', 'webgl2'] : [requested]
if (!backends.every((b) => b === 'webgpu' || b === 'webgl2')) {
    throw new Error(`backend must be webgl2, webgpu, or both (got ${requested})`)
}

const WIDTH = 128
const HEIGHT = 128
const PROGRAM = `search filter
read(o1).normalMap().write(o0)
render(o0)`

function pixelRgb(data, x, y) {
    const idx = (y * WIDTH + x) * 4
    return [data[idx], data[idx + 1], data[idx + 2]]
}

function assertRgbNear(actual, expected, tolerance, label) {
    for (let c = 0; c < 3; c++) {
        assert.ok(
            Math.abs(actual[c] - expected[c]) <= tolerance,
            `${label}: expected RGB within +-${tolerance} of (${expected.join(', ')}), got (${actual.join(', ')})`
        )
    }
}

async function runBackend(browser, baseUrl, backendName) {
    const preferWebGPU = backendName === 'webgpu'
    const expectedBackend = preferWebGPU ? 'WebGPU' : 'WebGL2'
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
    const errors = []
    await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
        if (isReadbackPerformanceWarning(m.type(), m.text())) return
        if (['warning', 'error'].includes(m.type())) {
            const text = m.text()
            if (m.type() === 'warning' && text.includes('GL Driver Message (OpenGL, Performance')) return
            if (/Readback|Software WebGL|swiftshader/i.test(text)) return
            errors.push(text)
        }
    })

    try {
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent(`<canvas id="canvas" width="${WIDTH}" height="${HEIGHT}"></canvas>`)
        const result = await page.evaluate(async ({ baseUrl: base, preferWebGPU: useGpu, width, height, program }) => {
            const { CanvasRenderer } = await import(`${base}/shaders/src/index.js`)
            const renderer = new CanvasRenderer({
                canvas: document.getElementById('canvas'),
                width,
                height,
                basePath: `${base}`, useBundles: true, bundlePath: `${base}/effects`,
                preferWebGPU: useGpu,
            })
            await renderer.loadManifest()
            await renderer.loadEffects(['filter/normalMap'])
            await renderer.compile(program)
            renderer.stop()
            await renderer.render(0)

            const fixtureCanvas = document.createElement('canvas')
            fixtureCanvas.width = width
            fixtureCanvas.height = height
            const pixels = new Uint8ClampedArray(width * height * 4)
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const v = x < 64 ? 0 : 255
                    const idx = (y * width + x) * 4
                    pixels[idx] = v
                    pixels[idx + 1] = v
                    pixels[idx + 2] = v
                    pixels[idx + 3] = 255
                }
            }
            fixtureCanvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0)

            const inSurface = renderer.pipeline.surfaces.get('o1')
            for (const id of [inSurface.read, inSurface.write]) {
                renderer.updateTextureFromSource(id, fixtureCanvas, { flipY: false })
            }
            for (let i = 0; i < 4; i++) {
                await renderer.render(0)
            }
            await renderer.pipeline.backend.device?.queue.onSubmittedWorkDone()
            const outSurface = renderer.pipeline.surfaces.get('o0')
            const frame = await renderer.pipeline.backend.readPixels(outSurface.read)
            return {
                backend: renderer.pipeline.backend.getName(),
                width: frame.width,
                height: frame.height,
                data: Array.from(frame.data),
            }
        }, { baseUrl, preferWebGPU, width: WIDTH, height: HEIGHT, program: PROGRAM })

        assert.equal(result.backend, expectedBackend, 'requested backend must execute')
        assert.equal(result.width, WIDTH)
        assert.equal(result.height, HEIGHT)

        const data = result.data
        let blueBelow128 = 0
        for (let i = 2; i < data.length; i += 4) {
            if (data[i] < 128) blueBelow128++
        }
        assert.equal(
            blueBelow128,
            0,
            `${expectedBackend}: expected 0 pixels with blue < 128, got ${blueBelow128} (x=63: ${pixelRgb(data, 63, 64)}, x=0: ${pixelRgb(data, 0, 64)})`
        )

        assert.deepEqual(
            pixelRgb(data, 32, 64),
            [128, 128, 255],
            `${expectedBackend}: flat area (32, 64) must encode +Z as (128, 128, 255)`
        )

        const at63 = pixelRgb(data, 63, 64)
        const at64 = pixelRgb(data, 64, 64)
        const at0 = pixelRgb(data, 0, 64)
        const at127 = pixelRgb(data, 127, 64)

        assert.ok(at63[0] < 128 && at64[0] < 128, `${expectedBackend}: step red must be < 128 (x=63: ${at63}, x=64: ${at64})`)
        assert.ok(at0[0] > 128 && at127[0] > 128, `${expectedBackend}: seam red must be > 128 (x=0: ${at0}, x=127: ${at127})`)

        // Analytic Option 2 values for half-scaled Sobel dx = +-2:
        // normalize(+-2, 0, 1) * 0.5 + 0.5 -> (13, 128, 185) / (242, 128, 185).
        assertRgbNear(at63, [13, 128, 185], 1, `${expectedBackend}: step x=63, y=64`)
        assertRgbNear(at64, [13, 128, 185], 1, `${expectedBackend}: step x=64, y=64`)
        assertRgbNear(at0, [242, 128, 185], 1, `${expectedBackend}: seam x=0, y=64`)
        assertRgbNear(at127, [242, 128, 185], 1, `${expectedBackend}: seam x=127, y=64`)

        assert.deepEqual(errors, [], `${expectedBackend} page/console errors:\n${errors.join('\n')}`)
        console.log(
            `PASS ${expectedBackend} filter/normalMap surface render: flat=(${pixelRgb(data, 32, 64)}), ` +
            `x63=(${at63}), x64=(${at64}), x0=(${at0}), x127=(${at127})`
        )
    } finally {
        await page.close()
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
