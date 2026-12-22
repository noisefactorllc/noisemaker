#!/usr/bin/env node
/**
 * Unlisted blend modes must not fall through to the last listed operation.
 * Check the fallback, the final operation and the mix around the fallback.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effects = process.env.SHADE_EFFECTS_DIR
if (!effects) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const SIZE = 16
const UNLISTED_MODES = [-1, 16, 43, 113]
const LISTED_MODES = [15]
const ALL_MODES = [...UNLISTED_MODES, ...LISTED_MODES]

const dslFor = (mode) => `search synth, mixer
solid(color: #ff6633).write(o0)
solid(color: #3366ff).composite(blendTex: read(o0), blendMode: ${mode}).write(o1)
render(o1)`

const refract = mode => `search synth, filter
solid(color: #c0e0ff).refract(blendMode: ${mode}, mix: 50).write(o0)
render(o0)`

const coalesce = (mode, mix) => `search synth, mixer
solid(color: #3060c0).write(o1)
solid(color: #e08020).coalesce(blendTex: read(o1), blendMode: ${mode}, mix: ${mix}).write(o0)
render(o0)`

// An unknown selector contributes black at the midpoint. Coalesce still
// interpolates toward the second input when mix moves past the midpoint.
const blendCases = [
    ...[-1, 1, 19].map(mode => [refract(mode), [0, 0, 0, 255]]),
    [refract('subtract'), [129, 193, 255, 255]],
    ...[-1, 19, 1006].flatMap(mode => [
        [coalesce(mode, 0.5), [0, 0, 0, 255]],
        [coalesce(mode, 50), [24, 48, 96, 255]],
    ]),
    [coalesce('brightnessBA', 50), [52, 104, 208, 255]],
]

const base = await acquireServer(undefined, root, effects)
const browser = await launchShaderTestBrowser()

async function renderModes(preferWebGPU) {
    const backend = preferWebGPU ? 'WebGPU' : 'WebGL2'
    const page = await browser.newPage()
    const messages = []
    await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
    page.on('console', (m) => { if (['warning', 'error'].includes(m.type())) messages.push(m.text()) })
    page.on('pageerror', (e) => messages.push(e.message))
    await page.goto(`${base}/effects/manifest.json`)
    await page.setContent(String.raw`<canvas id="canvas" width="${SIZE}" height="${SIZE}"></canvas>
<script type="module">
import { CanvasRenderer } from '${base}/shaders/src/index.js';
const renderer = new CanvasRenderer({
    canvas: document.getElementById('canvas'),
    width: ${SIZE},
    height: ${SIZE},
    basePath: '${base}',
            useBundles: true,
            bundlePath: '${base}/effects',
    preferWebGPU: ${preferWebGPU},
});
await renderer.loadManifest();
await renderer.loadEffects(['synth/solid', 'mixer/composite', 'filter/refract', 'mixer/coalesce']);
window.capture = async (dsl) => {
    await renderer.compile(dsl);
    renderer.stop();
    await renderer.render(0);
    await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone();
    return { backend: renderer.pipeline.backend.getName(), png: renderer.canvas.toDataURL('image/png') };
};
</script>`)
    await page.waitForFunction(() => typeof window.capture === 'function')

    const out = new Map()
    const programs = [...ALL_MODES.map(dslFor), ...blendCases.map(([dsl]) => dsl)]
    for (const dsl of programs) {
        const result = await page.evaluate((d) => window.capture(d), dsl)
        assert.equal(result.backend, backend, `${dsl}: backend`)
        out.set(dsl, PNG.sync.read(Buffer.from(result.png.split(',')[1], 'base64')))
    }
    assert.deepEqual(messages, [], `${backend} console output:\n${messages.join('\n')}`)
    await page.close()
    return out
}

function nonzeroRgbPixels(png) {
    let count = 0
    for (let i = 0; i < png.data.length; i += 4) {
        if (png.data[i] !== 0 || png.data[i + 1] !== 0 || png.data[i + 2] !== 0) count++
    }
    return count
}

try {
    const webgl2 = await renderModes(false)
    const webgpu = await renderModes(true)

    for (const mode of UNLISTED_MODES) {
        const gl = webgl2.get(dslFor(mode))
        const gpu = webgpu.get(dslFor(mode))
        assert.equal(nonzeroRgbPixels(gl), 0, `WebGL2 blendMode ${mode}: expected black RGB, got px0=${[...gl.data.subarray(0, 4)]}`)
        assert.equal(nonzeroRgbPixels(gpu), 0, `WebGPU blendMode ${mode}: expected black RGB, got px0=${[...gpu.data.subarray(0, 4)]}`)
        assert.ok(gl.data.equals(gpu.data), `blendMode ${mode}: WebGL2 (${[...gl.data.subarray(0, 4)]}) and WebGPU (${[...gpu.data.subarray(0, 4)]}) differ`)
        console.log(`PASS blendMode=${mode}: WebGL2 and WebGPU identical black RGB (${[...gl.data.subarray(0, 4)]})`)
    }

    for (const mode of LISTED_MODES) {
        const gl = webgl2.get(dslFor(mode))
        const gpu = webgpu.get(dslFor(mode))
        assert.equal(nonzeroRgbPixels(gl), SIZE * SIZE, `WebGL2 blendMode ${mode}: expected non-black output`)
        assert.equal(nonzeroRgbPixels(gpu), SIZE * SIZE, `WebGPU blendMode ${mode}: expected non-black output`)
        assert.ok(gl.data.equals(gpu.data), `blendMode ${mode}: WebGL2 (${[...gl.data.subarray(0, 4)]}) and WebGPU (${[...gpu.data.subarray(0, 4)]}) differ`)
        console.log(`PASS blendMode=${mode}: WebGL2 and WebGPU identical (${[...gl.data.subarray(0, 4)]})`)
    }

    console.log(`mixer/composite blendMode parity OK: ${ALL_MODES.length} modes verified on WebGL2 and WebGPU`)

    for (const [dsl, rgba] of blendCases) {
        const expected = Buffer.alloc(SIZE * SIZE * 4, Buffer.from(rgba))
        for (const [backend, images] of [['WebGL2', webgl2], ['WebGPU', webgpu]]) {
            const { data } = images.get(dsl)
            assert.ok(data.equals(expected), `${backend} expected ${rgba}, got first pixel ${data.subarray(0, 4).join(',')}\n${dsl}`)
        }
    }
    console.log('Refract and coalesce blend mode pixels match on WebGL2 and WebGPU')
} finally {
    await browser.close()
    await releaseServer()
}
