#!/usr/bin/env node
/**
 * Stateful effects show their input as authored after every step of the
 * fixed-step simulation clock: never mirrored or flipped, on either backend.
 *
 * test_effect_orientation.mjs renders render(0) again and again, which the
 * clock takes as the same time, so a simulation there runs its start step
 * only. A read of the previous state in the wrong row or column order flips
 * the image on every step, so one step cannot show it and the next does.
 *
 * Each case starts from resetSimulation(0) on a one-second loop and renders
 * the loop times of steps 1 to STEPS.at(-1). Its input is the uvMap test
 * pattern in two levels: red on the right half, green on the top half. At
 * each step in STEPS the presented frame keeps it: the top band is green and
 * the bottom band is not, the right band is red and the left band is not. A
 * state read flipped on an axis mixes the input with its mirror, which brings
 * green to the bottom band or red to the left band.
 *
 *   node shaders/tests/test_stateful_orientation.mjs [--backend webgl2|webgpu]
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const backendArg = process.argv.indexOf('--backend')
const backends = backendArg >= 0 ? [process.argv[backendArg + 1]] : ['webgl2', 'webgpu']
const size = 128
const quadrants = 'testPattern(pattern: uvMap).posterize(levels: 2, antialias: false)'
// The steps whose frames are checked: the first steps, where a flip that
// alternates shows, and a later one, after the state has settled.
const STEPS = [1, 2, 3, 4, 40]
// The lit band where a channel belongs must reach LIT, and the opposite band
// may hold at most LEAK of it. A state that starts at zero brings the input
// in over a few steps (convolutionFeedback shows about 50 at step 1). The page
// is black, so a frame whose alpha is below 1 (motionBlur from a cleared
// state) shows over black and brings no colour of its own.
const LIT = 32
const LEAK = 0.2

// Effects that read an input image and keep state, with the input wired.
const CASES = [
    { name: 'filter/feedback', effects: ['filter/feedback'], chain: `${quadrants}.feedback(mix: 50)` },
    { name: 'filter/motionBlur', effects: ['filter/motionBlur'], chain: `${quadrants}.motionBlur()` },
    { name: 'filter/temporalAberration', effects: ['filter/temporalAberration'], chain: `${quadrants}.temporalAberration()` },
    { name: 'filter/convolutionFeedback', effects: ['filter/convolutionFeedback'], chain: `${quadrants}.convolutionFeedback()` },
    { name: 'render/loopBegin and render/loopEnd', effects: ['render/loopBegin', 'render/loopEnd'], chain: `${quadrants}.loopBegin(alpha: 50).loopEnd()` },
    {
        name: 'points/life with pointsRender trails',
        effects: ['points/life', 'render/pointsEmit', 'render/pointsRender'],
        chain: `${quadrants}.write(o1)\nread(o1).pointsEmit(stateSize: x128).life(diffuseTex: read(o1)).pointsRender(density: 100, intensity: 20, inputIntensity: 0)`,
    },
]

// The mean of one channel over the lit pixels of a band, or NaN when the
// band has too few lit pixels to measure.
function litMean(png, x0, y0, x1, y1, channel) {
    let sum = 0
    let lit = 0
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * size + x) * 4
        if (png.data[i] + png.data[i + 1] + png.data[i + 2] < 24) continue
        sum += png.data[i + channel]
        lit++
    }
    return lit > 16 ? sum / lit : NaN
}

// Green in the top and bottom bands, and red in the right and left bands.
function bands(png) {
    const q = size / 4
    return {
        top: litMean(png, 0, 0, size, q, 1), bottom: litMean(png, 0, size - q, size, size, 1),
        right: litMean(png, size - q, 0, size, size, 0), left: litMean(png, 0, 0, q, size, 0),
    }
}

// Why a frame does not keep the input's orientation, or null when it does.
function problem({ top, bottom, right, left }) {
    if (!(top >= LIT)) return `green in the top band is ${top.toFixed(1)}`
    if (!(right >= LIT)) return `red in the right band is ${right.toFixed(1)}`
    if (!(bottom <= LEAK * top)) return `green in the bottom band is ${bottom.toFixed(1)} against ${top.toFixed(1)} at the top`
    if (!(left <= LEAK * right)) return `red in the left band is ${left.toFixed(1)} against ${right.toFixed(1)} at the right`
    return null
}

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(undefined, root, effectsDir)
const browser = await launchShaderTestBrowser()
const failures = []

try {
    for (const backend of backends) {
        const page = await browser.newPage({ viewport: { width: size, height: size } })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => {
            if (isReadbackPerformanceWarning(message.type(), message.text())) return
            if (['error', 'warning'].includes(message.type())) errors.push(message.text())
        })
        try {
            await page.goto(`${baseUrl}/effects/manifest.json`)
            await page.setContent(`<link rel="icon" href="data:,"><style>body{margin:0;background:#000}canvas{display:block}</style><canvas width="${size}" height="${size}"></canvas>`)
            const actual = await page.evaluate(async ({ baseUrl, backend, size, quadrants }) => {
                const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
                window.renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: size, height: size,
                    basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                await renderer.loadManifest()
                await renderer.loadEffects(['synth/testPattern', 'filter/posterize'])
                renderer.setLoopDuration(1)
                await renderer.compile(`search synth, filter\n${quadrants}.write(o0)\nrender(o0)`)
                renderer.stop()
                await renderer.render(0)
                await renderer.pipeline.backend.device?.queue.onSubmittedWorkDone()
                return renderer.pipeline.backend.getName().toLowerCase()
            }, { baseUrl, backend, size, quadrants })
            assert.equal(actual, backend, 'the requested backend must execute')
            const authored = bands(PNG.sync.read(await page.locator('canvas').screenshot()))
            assert.ok(authored.top >= 2 * LIT && authored.bottom < 5 && authored.right >= 2 * LIT && authored.left < 5,
                `${backend}: the input must be green at the top only and red at the right only (${JSON.stringify(authored)})`)
            for (const c of CASES) {
                const label = `${backend} ${c.name}`
                const seen = []
                await page.evaluate(async ({ effects, dsl }) => {
                    await renderer.loadEffects(effects)
                    await renderer.compile(dsl)
                    renderer.stop()
                    await renderer.pipeline.whenAsyncInitsSettled()
                    if (!renderer.pipeline.hasSimulation) throw new Error('The program has no simulation state')
                    renderer.pipeline.resetSimulation(0)
                }, { effects: c.effects, dsl: `search synth, filter, points, render\n${c.chain}.write(o0)\nrender(o0)` })
                // The render at loop time 0 is the start step; each later
                // render at k/60 runs step k + 1.
                let failed = false
                for (let step = 1; step <= STEPS.at(-1); step++) {
                    await page.evaluate(async step => {
                        await renderer.render((step - 1) / 60)
                        await renderer.pipeline.backend.device?.queue.onSubmittedWorkDone()
                    }, step)
                    if (!STEPS.includes(step)) continue
                    const view = bands(PNG.sync.read(await page.locator('canvas').screenshot()))
                    seen.push(`${step}: g ${view.top.toFixed(0)}/${view.bottom.toFixed(0)} r ${view.right.toFixed(0)}/${view.left.toFixed(0)}`)
                    const why = problem(view)
                    if (why) {
                        failed = true
                        failures.push(`${label}, step ${step}: ${why}`)
                    }
                }
                console.log(`${failed ? 'FAIL' : 'PASS'} ${label}: green top/bottom, red right/left at steps ${seen.join(', ')}`)
            }
            assert.deepEqual(errors, [], `${backend} console must be clean`)
        } finally {
            await page.close()
        }
    }
} finally {
    await browser.close()
    await releaseServer()
}
assert.deepEqual(failures, [], `${failures.length} stateful orientation check(s) failed`)
