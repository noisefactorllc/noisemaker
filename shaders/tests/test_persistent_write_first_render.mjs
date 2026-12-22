import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(0, root, effectsDir)
let browser
try {
    browser = await launchShaderTestBrowser()
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    await page.goto(`${baseUrl}/shaders/tests/blank.html`)
    await page.setContent('<canvas width="8" height="8"></canvas>')
    const frames = await page.evaluate(async baseUrl => {
        const { Pipeline } = await import(`${baseUrl}/shaders/src/runtime/pipeline.js`)
        const { WebGL2Backend } = await import(`${baseUrl}/shaders/src/runtime/backends/webgl2.js`)
        const update = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(0.2, 0.6, 0.8, 1.0); }`
        const show = `#version 300 es
precision highp float;
uniform sampler2D source;
out vec4 fragColor;
void main() { fragColor = texture(source, vec2(0.5)); }`

        async function render(persistent) {
            const canvas = document.createElement('canvas')
            canvas.width = 8
            canvas.height = 8
            const gl = canvas.getContext('webgl2')
            if (!gl) throw new Error('WebGL2 is required')
            const backend = new WebGL2Backend(gl, canvas)
            const graph = {
                passes: [
                    { id: 'update_memory', program: 'update', inputs: {},
                      outputs: { color: 'global_memory' },
                      conditions: { runIf: [{ uniform: 'frame', equals: 0 }] } },
                    { id: 'show_memory', program: 'show',
                      inputs: { source: 'global_memory' }, outputs: { color: 'result' } }
                ],
                textures: new Map([
                    ['global_memory', { width: 'screen', height: 'screen', format: 'rgba8', persistent }],
                    ['result', { width: 'screen', height: 'screen', format: 'rgba8', usage: ['render', 'sample'] }]
                ]),
                programs: { update: { source: update }, show: { source: show } }
            }
            const pipeline = new Pipeline(graph, backend)
            const pixels = []
            const counts = []
            try {
                await pipeline.init(8, 8)
                // global_memory is simulation state (read before a definite
                // write), so each render is one grid step of the fixed-step
                // clock (1 / 600 of a 10-second loop) and `frame` counts steps.
                for (const time of [0, 1 / 600, 2 / 600, 3 / 600]) {
                    pipeline.render(time)
                    counts.push(pipeline.lastPassCount)
                    pixels.push(Array.from(backend.readPixels('result').data.slice(0, 4)))
                }
            } finally {
                pipeline.dispose()
            }
            return {pixels,counts}
        }
        return { persistent: await render(true), ordinary: await render(false) }
    }, baseUrl)

    const expected = [51, 153, 204, 255]
    assert.deepEqual(frames.persistent.counts, [2, 1, 1, 1], 'producer must be skipped after frame zero')
    assert.deepEqual(frames.ordinary.counts, [2, 1, 1, 1], 'control must skip the same producer frames')
    for (const [index, pixel] of frames.persistent.pixels.entries()) {
        for (let channel = 0; channel < 4; channel++) {
            assert.ok(Math.abs(pixel[channel] - expected[channel]) <= 1,
                `persistent frame ${index} channel ${channel}: got ${pixel}, expected ${expected}`)
        }
    }
    assert.deepEqual(frames.ordinary.pixels[0], expected, 'control must begin with a visible write')
    // Under the fixed-step clock a surface that no pass wrote keeps its
    // bindings, so even without `persistent` the skipped producer leaves the
    // last write readable; the end-of-frame swap no longer exposes the other
    // buffer for a graph with simulation state. `persistent` still keeps the
    // contents across a resize, which test_simulation_steps.js checks.
    for (const [index, pixel] of frames.ordinary.pixels.entries()) {
        assert.deepEqual(pixel, expected, `control frame ${index} must keep the last write`)
    }
    assert.deepEqual(errors, [], 'browser must not report errors')
    console.log('WebGL2 write-first persistent memory retains RGBA across three skipped producer frames')
} finally {
    await browser?.close()
    await releaseServer()
}
