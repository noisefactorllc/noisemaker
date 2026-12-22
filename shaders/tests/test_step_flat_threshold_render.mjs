#!/usr/bin/env node
/**
 * Regression test for filter/step antialias at flat threshold inputs:
 *   1. Flat black (0, 0, 0) at threshold 0 gives 255 with antialias on and off
 *      on both WebGL2 and WebGPU.
 *   2. Flat white (255, 255, 255) at threshold 1 gives 255 with antialias on
 *      and off on both WebGL2 and WebGPU.
 *   3. A horizontal ramp at threshold 0.5 produces at least one intermediate
 *      value strictly between 0 and 255 with antialias on, and none with
 *      antialias off.
 *
 *   node shaders/tests/test_step_flat_threshold_render.mjs [--backend webgl2|webgpu|both]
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

function makeFixture(valueAt) {
    const data = new Array(SIZE * SIZE * 4)
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            const g = Math.max(0, Math.min(255, Math.round(valueAt(x, y))))
            const idx = (y * SIZE + x) * 4
            data[idx] = g
            data[idx + 1] = g
            data[idx + 2] = g
            data[idx + 3] = 255
        }
    }
    return { width: SIZE, height: SIZE, data }
}

const FLAT_BLACK = makeFixture(() => 0)
const FLAT_WHITE = makeFixture(() => 255)
const RAMP = makeFixture((x) => x * 2)

function stepDsl(threshold, antialias) {
    return `search filter\nread(o1).step(threshold: ${threshold}, antialias: ${antialias}).write(o0)\nrender(o0)`
}

function summarizeChannels(frame) {
    const distinctR = new Set()
    const distinctG = new Set()
    const distinctB = new Set()
    const distinctA = new Set()
    for (let i = 0; i < frame.data.length; i += 4) {
        distinctR.add(frame.data[i])
        distinctG.add(frame.data[i + 1])
        distinctB.add(frame.data[i + 2])
        distinctA.add(frame.data[i + 3])
    }
    const mid = ((SIZE / 2) * frame.width + (SIZE / 2)) * 4
    const sortAsc = (s) => Array.from(s).sort((a, b) => a - b)
    return {
        center: [frame.data[mid], frame.data[mid + 1], frame.data[mid + 2], frame.data[mid + 3]],
        r: sortAsc(distinctR),
        g: sortAsc(distinctG),
        b: sortAsc(distinctB),
        a: sortAsc(distinctA),
    }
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
            await renderer.loadEffects(['filter/step'])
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

    const flatCases = [
        { name: 'flat-black threshold=0 aa=true', fixture: FLAT_BLACK, threshold: 0, antialias: true },
        { name: 'flat-black threshold=0 aa=false', fixture: FLAT_BLACK, threshold: 0, antialias: false },
        { name: 'flat-white threshold=1 aa=true', fixture: FLAT_WHITE, threshold: 1, antialias: true },
        { name: 'flat-white threshold=1 aa=false', fixture: FLAT_WHITE, threshold: 1, antialias: false },
    ]

    for (const c of flatCases) {
        const frame = await renderCase(browser, baseUrl, backendName, stepDsl(c.threshold, c.antialias), c.fixture)
        assert.equal(frame.backend, expectedBackend, `${backendName}: expected ${expectedBackend}, got ${frame.backend}`)
        const stats = summarizeChannels(frame)
        console.log(`${backendName} ${c.name}: center=${stats.center.join(',')} distinctR=${stats.r.join('/')}`)
        assert.deepEqual(stats.r, [255], `${backendName} ${c.name}: expected all red pixels 255, got [${stats.r.join(', ')}]`)
        assert.deepEqual(stats.g, [255], `${backendName} ${c.name}: expected all green pixels 255, got [${stats.g.join(', ')}]`)
        assert.deepEqual(stats.b, [255], `${backendName} ${c.name}: expected all blue pixels 255, got [${stats.b.join(', ')}]`)
        assert.deepEqual(stats.a, [255], `${backendName} ${c.name}: expected all alpha pixels 255, got [${stats.a.join(', ')}]`)
    }

    const rampOn = await renderCase(browser, baseUrl, backendName, stepDsl(0.5, true), RAMP)
    assert.equal(rampOn.backend, expectedBackend, `${backendName}: expected ${expectedBackend}, got ${rampOn.backend}`)
    const rampOnStats = summarizeChannels(rampOn)
    const rampOnMid = rampOnStats.r.filter((v) => v > 0 && v < 255)
    console.log(`${backendName} ramp threshold=0.5 aa=true: distinctR=${rampOnStats.r.join('/')}`)
    assert.ok(rampOnStats.r.includes(0), `${backendName} ramp aa=true must include 0`)
    assert.ok(rampOnStats.r.includes(255), `${backendName} ramp aa=true must include 255`)
    assert.ok(
        rampOnMid.length > 0,
        `${backendName} ramp aa=true must include at least one intermediate value in (0, 255), got [${rampOnStats.r.join(', ')}]`,
    )

    const rampOff = await renderCase(browser, baseUrl, backendName, stepDsl(0.5, false), RAMP)
    assert.equal(rampOff.backend, expectedBackend, `${backendName}: expected ${expectedBackend}, got ${rampOff.backend}`)
    const rampOffStats = summarizeChannels(rampOff)
    const rampOffMid = rampOffStats.r.filter((v) => v > 0 && v < 255)
    console.log(`${backendName} ramp threshold=0.5 aa=false: distinctR=${rampOffStats.r.join('/')}`)
    assert.deepEqual(
        rampOffStats.r,
        [0, 255],
        `${backendName} ramp aa=false must contain only [0, 255], got [${rampOffStats.r.join(', ')}]`,
    )
    assert.equal(rampOffMid.length, 0, `${backendName} ramp aa=false must have no intermediate values`)

    console.log(`PASS ${backendName} filter/step flat-threshold and ramp antialias`)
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
