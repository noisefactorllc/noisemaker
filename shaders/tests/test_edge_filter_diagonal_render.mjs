#!/usr/bin/env node
/**
 * Regression test for filter/deriv and filter/sobel gradient magnitude:
 *   1. Diagonal ramps with equal slope along x+y and x-y produce matching
 *      nonzero interior mean red values (|mean(x+y) - mean(x-y)| <= 1, both > 0)
 *      on WebGL2 and WebGPU (no cancellation on x+y).
 *   2. Flat gray 128 input produces interior red 0 for both effects.
 *   3. Axis-aligned x-only ramp pins per-channel gradient magnitude
 *      sqrt(gx * gx + gy * gy) against the combined-length form
 *      (10.854 / sqrt(3) for deriv, 34.756 / sqrt(3) for sobel, within 1).
 *
 *   node shaders/tests/test_edge_filter_diagonal_render.mjs [--backend webgl2|webgpu|both]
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
const backends = requested === 'both' ? ['webgl2', 'webgpu'] : [requested]
if (!backends.every((b) => b === 'webgpu' || b === 'webgl2')) {
    throw new Error(`backend must be webgl2, webgpu, or both (got ${requested})`)
}

const SIZE = 128
const HALF = 64
const SLOPE = 5
const INTERIOR_MIN = 16
const INTERIOR_MAX = 111
const RAMP_LIMIT = 20

const EXPECTED_X_ONLY_PER_CHANNEL = {
    deriv: 10.854 / Math.sqrt(3),
    sobel: 34.756 / Math.sqrt(3),
}

function clampByte(v) {
    return Math.max(0, Math.min(255, Math.round(v)))
}

function makeFixture(valueAt) {
    const data = new Array(SIZE * SIZE * 4)
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            const g = clampByte(valueAt(x, y))
            const idx = (y * SIZE + x) * 4
            data[idx] = g
            data[idx + 1] = g
            data[idx + 2] = g
            data[idx + 3] = 255
        }
    }
    return { width: SIZE, height: SIZE, data }
}

const FIXTURES = [
    {
        name: 'x+y',
        fixture: makeFixture((x, y) => 128 + SLOPE * ((x - HALF) + (y - HALF))),
        inInterior: (x, y) => Math.abs((x - HALF) + (y - HALF)) <= RAMP_LIMIT,
    },
    {
        name: 'x-y',
        fixture: makeFixture((x, y) => 128 + SLOPE * ((x - HALF) - (y - HALF))),
        inInterior: (x, y) => Math.abs((x - HALF) - (y - HALF)) <= RAMP_LIMIT,
    },
    {
        name: 'x-only',
        fixture: makeFixture((x) => 128 + SLOPE * (x - HALF)),
        inInterior: (x) => Math.abs(x - HALF) <= RAMP_LIMIT,
    },
    {
        name: 'flat128',
        fixture: makeFixture(() => 128),
        inInterior: () => true,
    },
]

const EFFECTS = [
    {
        name: 'deriv',
        dsl: 'search filter\nread(o1).deriv(amount: 1).write(o0)\nrender(o0)',
    },
    {
        name: 'sobel',
        dsl: 'search filter\nread(o1).sobel(amount: 1).write(o0)\nrender(o0)',
    },
]

function measureInteriorRed(frame, inInterior) {
    let sum = 0
    let count = 0
    let zeros = 0
    let max = 0
    for (let y = INTERIOR_MIN; y <= INTERIOR_MAX; y++) {
        // readPixels() returns top row first; texture row y is at frame row (height - 1 - y).
        const row = frame.height - 1 - y
        for (let x = INTERIOR_MIN; x <= INTERIOR_MAX; x++) {
            if (!inInterior(x, y)) continue
            const r = frame.data[(row * frame.width + x) * 4]
            sum += r
            count++
            if (r === 0) zeros++
            if (r > max) max = r
        }
    }
    return { count, zeros, max, mean: sum / count }
}

async function renderCase(browser, baseUrl, backendName, dsl, fixture) {
    const preferWebGPU = backendName === 'webgpu'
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
        await page.goto(`${baseUrl}/effects/manifest.json`)
        await page.setContent(`<link rel="icon" href="data:,"><style>body{margin:0}canvas{display:block}</style><canvas id="canvas" width="${SIZE}" height="${SIZE}"></canvas>`)
        const result = await page.evaluate(async ({ baseUrl: base, preferWebGPU: useGpu, size, program, input }) => {
            const { CanvasRenderer } = await import(`${base}/shaders/src/index.js`)
            const renderer = new CanvasRenderer({
                canvas: document.getElementById('canvas'),
                width: size,
                height: size,
                basePath: `${base}`, useBundles: true, bundlePath: `${base}/effects`,
                preferWebGPU: useGpu,
            })
            await renderer.loadManifest()
            await renderer.loadEffects(['filter/deriv', 'filter/sobel'])
            await renderer.compile(program)
            renderer.stop()
            await renderer.render(0)

            const canvas = document.createElement('canvas')
            canvas.width = input.width
            canvas.height = input.height
            canvas.getContext('2d').putImageData(
                new ImageData(new Uint8ClampedArray(input.data), input.width, input.height),
                0,
                0,
            )
            const o1 = renderer.pipeline.surfaces.get('o1')
            for (const id of [o1.read, o1.write]) {
                renderer.updateTextureFromSource(id, canvas, { flipY: false })
            }
            for (let i = 0; i < 4; i++) {
                await renderer.render(0)
            }
            if (renderer.pipeline.backend.device?.queue) {
                await renderer.pipeline.backend.device.queue.onSubmittedWorkDone()
            }
            const o0 = renderer.pipeline.surfaces.get('o0')
            const frame = await renderer.pipeline.backend.readPixels(o0.read)
            return {
                backend: renderer.pipeline.backend.getName(),
                width: frame.width,
                height: frame.height,
                data: Array.from(frame.data),
            }
        }, { baseUrl, preferWebGPU, size: SIZE, program: dsl, input: fixture })
        assert.deepEqual(errors, [], `${backendName} page/console errors:\n${errors.join('\n')}`)
        return result
    } finally {
        await page.close()
    }
}

async function runBackend(browser, baseUrl, backendName) {
    const expectedBackend = backendName === 'webgpu' ? 'WebGPU' : 'WebGL2'
    const results = {}

    for (const effect of EFFECTS) {
        results[effect.name] = {}
        for (const item of FIXTURES) {
            const frame = await renderCase(browser, baseUrl, backendName, effect.dsl, item.fixture)
            assert.equal(frame.backend, expectedBackend, `${backendName}: expected ${expectedBackend}, got ${frame.backend}`)
            const stats = measureInteriorRed(frame, item.inInterior)
            results[effect.name][item.name] = stats
            console.log(
                `${backendName} ${effect.name}(amount: 1) ${item.name}: ` +
                `mean=${stats.mean.toFixed(3)} max=${stats.max} zeros=${stats.zeros}/${stats.count}`,
            )
        }
    }

    for (const effect of EFFECTS) {
        const plus = results[effect.name]['x+y']
        const minus = results[effect.name]['x-y']
        const xOnly = results[effect.name]['x-only']
        const flat = results[effect.name].flat128
        const expectedX = EXPECTED_X_ONLY_PER_CHANNEL[effect.name]

        assert.ok(plus.mean > 0, `${backendName} ${effect.name} x+y mean must be > 0, got ${plus.mean.toFixed(3)}`)
        assert.ok(minus.mean > 0, `${backendName} ${effect.name} x-y mean must be > 0, got ${minus.mean.toFixed(3)}`)
        assert.ok(
            Math.abs(plus.mean - minus.mean) <= 1,
            `${backendName} ${effect.name} x+y (${plus.mean.toFixed(3)}) vs x-y (${minus.mean.toFixed(3)}) diff exceeds 1`,
        )
        assert.equal(flat.mean, 0, `${backendName} ${effect.name} flat128 interior mean must be 0, got ${flat.mean.toFixed(3)}`)
        assert.equal(flat.max, 0, `${backendName} ${effect.name} flat128 interior max must be 0, got ${flat.max}`)
        assert.ok(
            Math.abs(xOnly.mean - expectedX) <= 1,
            `${backendName} ${effect.name} x-only mean must match per-channel magnitude (${expectedX.toFixed(3)} +/- 1), got ${xOnly.mean.toFixed(3)}`,
        )
        console.log(
            `PASS ${backendName} ${effect.name}: x+y=${plus.mean.toFixed(3)} x-y=${minus.mean.toFixed(3)} ` +
            `x-only=${xOnly.mean.toFixed(3)} (target ${expectedX.toFixed(3)}) flat=${flat.mean.toFixed(3)}`,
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
