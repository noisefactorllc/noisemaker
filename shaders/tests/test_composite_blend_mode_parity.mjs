#!/usr/bin/env node
/**
 * mixer/composite returns black RGB for unlisted blendMode values on both
 * backends, while keeping blendMode 15 (psychedelic2) active.
 *
 * In GLSL, blend() checks `else if (blendMode == 15)`, so any integer outside
 * 0..15 leaves `color` at `vec3(0.0)`. WGSL previously ended with an
 * unconditional `else`, running psychedelic2 for unlisted modes such as 43.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effects = path.join(root, 'shaders/effects')
process.env.SHADE_EFFECTS_DIR = effects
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

const base = await acquireServer(undefined, root, effects)
const browser = await launchShaderTestBrowser()

async function renderModes(preferWebGPU) {
    const backend = preferWebGPU ? 'WebGPU' : 'WebGL2'
    const page = await browser.newPage()
    const messages = []
    await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
    page.on('console', (m) => { if (['warning', 'error'].includes(m.type())) messages.push(m.text()) })
    page.on('pageerror', (e) => messages.push(e.message))
    await page.goto(`${base}/shaders/effects/manifest.json`)
    await page.setContent(String.raw`<canvas id="canvas" width="${SIZE}" height="${SIZE}"></canvas>
<script type="module">
import { CanvasRenderer } from '${base}/shaders/src/index.js';
const renderer = new CanvasRenderer({
    canvas: document.getElementById('canvas'),
    width: ${SIZE},
    height: ${SIZE},
    basePath: '${base}/shaders',
    preferWebGPU: ${preferWebGPU},
});
await renderer.loadManifest();
await renderer.loadEffects(['synth/solid', 'mixer/composite']);
window.capture = async (dsl) => {
    await renderer.compile(dsl);
    renderer.stop();
    await renderer.render(0);
    await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone();
    return { backend: renderer.pipeline.backend.getName(), png: renderer.canvas.toDataURL('image/png') };
};
</script>`)
    await page.waitForFunction(() => typeof window.capture === 'function')
    messages.length = 0

    const out = new Map()
    for (const mode of ALL_MODES) {
        const result = await page.evaluate((d) => window.capture(d), dslFor(mode))
        assert.equal(result.backend, backend, `blendMode ${mode}: backend`)
        out.set(mode, PNG.sync.read(Buffer.from(result.png.split(',')[1], 'base64')))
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
        const gl = webgl2.get(mode)
        const gpu = webgpu.get(mode)
        assert.equal(nonzeroRgbPixels(gl), 0, `WebGL2 blendMode ${mode}: expected black RGB, got px0=${[...gl.data.subarray(0, 4)]}`)
        assert.equal(nonzeroRgbPixels(gpu), 0, `WebGPU blendMode ${mode}: expected black RGB, got px0=${[...gpu.data.subarray(0, 4)]}`)
        assert.ok(gl.data.equals(gpu.data), `blendMode ${mode}: WebGL2 (${[...gl.data.subarray(0, 4)]}) and WebGPU (${[...gpu.data.subarray(0, 4)]}) differ`)
        console.log(`PASS blendMode=${mode}: WebGL2 and WebGPU identical black RGB (${[...gl.data.subarray(0, 4)]})`)
    }

    for (const mode of LISTED_MODES) {
        const gl = webgl2.get(mode)
        const gpu = webgpu.get(mode)
        assert.equal(nonzeroRgbPixels(gl), SIZE * SIZE, `WebGL2 blendMode ${mode}: expected non-black output`)
        assert.equal(nonzeroRgbPixels(gpu), SIZE * SIZE, `WebGPU blendMode ${mode}: expected non-black output`)
        assert.ok(gl.data.equals(gpu.data), `blendMode ${mode}: WebGL2 (${[...gl.data.subarray(0, 4)]}) and WebGPU (${[...gpu.data.subarray(0, 4)]}) differ`)
        console.log(`PASS blendMode=${mode}: WebGL2 and WebGPU identical (${[...gl.data.subarray(0, 4)]})`)
    }

    console.log(`mixer/composite blendMode parity OK: ${ALL_MODES.length} modes verified on WebGL2 and WebGPU`)
} finally {
    await browser.close()
    await releaseServer()
}
