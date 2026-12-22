#!/usr/bin/env node
// A failed CanvasRenderer.compile() fallback must not break the retained
// pipeline's canvas presentation. When swapGraph() refuses the candidate,
// compile() falls back to building a replacement pipeline. On WebGPU that
// replacement requests its own GPUDevice and reconfigures the canvas'
// shared GPUCanvasContext before its asyncInit hook throws, so the
// replacement's failure left the accepted pipeline presenting swapchain
// textures from a foreign device: the canvas went blank and every later
// render emitted uncaptured validation errors.
//
// For each backend: compile and render program A (red), then compile a
// program whose asyncInit hook throws twice (once inside the refused
// swapGraph, once inside the replacement pipeline's init). The accepted
// pipeline must stay installed, later frames must render with no error,
// the canvas must still show program A, and no uncaptured WebGPU
// validation error may appear.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import { shaderTestBrowserOptions } from '../../scripts/lib/shader-test-browser.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = repoRoot

const { acquireServer, releaseServer } = await import(pathToFileURL(path.join(repoRoot, 'vendor/shade-mcp/harness/index.js')).href)

const args = process.argv.slice(2)
assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--backend' && ['webgl2', 'webgpu'].includes(args[1])),
    'usage: test_failed_compile_context_restore.mjs [--backend webgl2|webgpu]')
const requestedBackends = args.length ? [args[1]] : ['webgl2', 'webgpu']

const SIZE = 64
const ACCEPTED = 'search synth\n\nsolid(color: #ff0000).write(o0)\n\nrender(o0)'
const FAILING = 'search synth\n\nfailingInitProbe().write(o0)\n\nrender(o0)'

async function installHarness(page, baseUrl, preferWebGPU, colorOutput) {
    await page.setContent(`<!doctype html>
<meta charset="utf-8">
<style>
html, body { margin: 0; width: ${SIZE}px; height: ${SIZE}px; overflow: hidden; background: black; }
canvas#canvas { display: block; width: ${SIZE}px; height: ${SIZE}px; }
</style>
<canvas id="canvas" width="${SIZE}" height="${SIZE}"></canvas>
<script type="module">
import { CanvasRenderer, Effect, registerEffect, registerOp, registerStarterOps } from '${baseUrl}/shaders/src/index.js';

class FailingInitProbe extends Effect {
    constructor() {
        super({
            name: 'Failing Init Probe',
            namespace: 'synth',
            func: 'failingInitProbe',
            tags: ['noise'],
            description: 'Throws inside asyncInit, twice per failed recompile',
            shaders: {
                failingInitProbeFrag: {
                    glsl: '#version 300 es\\nprecision highp float;\\nout vec4 fragColor;\\nvoid main() { fragColor = vec4(0.0, 1.0, 0.0, 1.0); }',
                    wgsl: '@fragment\\nfn main() -> @location(0) vec4<f32> { return vec4<f32>(0.0, 1.0, 0.0, 1.0); }'
                }
            },
            passes: [
                {
                    name: 'main',
                    program: 'failingInitProbeFrag',
                    inputs: {},
                    outputs: { color: 'outputTex' }
                }
            ]
        })
    }

    // A synchronous throw: asyncInit rejects are swallowed by
    // _startAsyncInit, but a synchronous throw propagates out of
    // initAsyncEffects and refuses the swap, which is the documented path.
    asyncInit() {
        throw new Error('simulated init hook failure')
    }
}
const failingProbeInstance = new FailingInitProbe();
registerEffect('failingInitProbe', failingProbeInstance);
registerEffect('synth.failingInitProbe', failingProbeInstance);
// Make the effect usable from the DSL: register its op and starter form.
registerOp('synth.failingInitProbe', { name: 'failingInitProbe', args: [] });
registerStarterOps(['synth.failingInitProbe']);

window.validationErrors = [];
window.deviceErrors = [];
const renderer = new CanvasRenderer({
    canvas: document.getElementById('canvas'),
    width: ${SIZE},
    height: ${SIZE},
    basePath: '${baseUrl}', useBundles: true, bundlePath: '${baseUrl}/effects',
    preferWebGPU: ${preferWebGPU ? 'true' : 'false'},
    colorOutput: '${colorOutput}',
    onError: (error) => window.validationErrors.push(error?.code ?? String(error))
});
await renderer.loadManifest();
await renderer.loadEffects(['synth/solid']);
renderer.stop();

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
window.pipelineId = () => (renderer.pipeline ? Object.prototype.toString.call(renderer.pipeline).slice(8, -1) + ':' +
    (renderer.pipeline.backend ? renderer.pipeline.backend.getName?.() : 'none') : 'none');
window.state = () => ({
    currentDsl: renderer.currentDsl,
    frameCount: renderer.frameCount,
    errors: [...window.validationErrors],
    colorOutput: renderer.colorOutput,
    configuration: (() => {
        const configuration = renderer.pipeline?.backend?.context?.getConfiguration?.();
        return configuration ? {
            format: configuration.format,
            colorSpace: configuration.colorSpace,
            usage: configuration.usage,
            alphaMode: configuration.alphaMode,
            toneMapping: configuration.toneMapping?.mode
        } : null;
    })()
});
window.rememberAcceptedPipeline = () => { window.acceptedPipeline = renderer.pipeline; };
window.retainsAcceptedPipeline = () => renderer.pipeline === window.acceptedPipeline;
window.compileDsl = async (dsl) => {
    try {
        await renderer.compile(dsl);
        return { ok: true, backend: renderer.pipeline?.backend?.getName?.() || 'unknown' };
    } catch (error) {
        return { ok: false, code: error?.code ?? 'no-code', message: JSON.stringify(error?.cause ?? error?.details ?? error?.message ?? error) };
    }
};
window.renderFrames = async (count) => {
    for (let i = 0; i < count; i++) {
        await renderer.render(i / 60);
        await frame();
    }
};
// Watch the active device for uncaptured WebGPU validation errors.
const watchDevice = () => {
    const device = renderer.pipeline?.backend?.device;
    if (device && device !== watchDevice.last) {
        device.addEventListener?.('uncapturederror', (event) => {
            window.deviceErrors.push(String(event?.error?.message ?? event));
        });
        watchDevice.last = device;
    }
};
setInterval(watchDevice, 50);
watchDevice();
</script>`, { waitUntil: 'load' })
    await page.waitForFunction(() => typeof window.compileDsl === 'function', null, { timeout: 30000 })
}

async function centre(page) {
    const png = PNG.sync.read(await (await page.$('canvas#canvas')).screenshot({ type: 'png' }))
    const i = ((png.height >> 1) * png.width + (png.width >> 1)) * 4
    return [png.data[i], png.data[i + 1], png.data[i + 2]]
}

// Hosted Linux CI SwiftShader Vulkan Chromium builds (reproduced on r1255 /
// 159.0.8154.6 and r1259 / 160.0.8195.19) capture a white [255,255,255] image
// for a display-p3 RGBA16F WebGL2 canvas under CI's Vulkan flags even in a
// bare-WebGL2 canvas whose framebuffer holds the correct red. Verify that
// bare-WebGL2 capture defect live on an independent page with zero engine code;
// measure the framebuffer directly ONLY when that live reproduction holds, so
// native GPUs always retain screenshot coverage and future fixed Chromium
// builds automatically return to screenshot coverage.
async function bareP3FloatScreenshotIsWhite(browser, red) {
    const probe = await browser.newPage({ viewport: { width: SIZE, height: SIZE } })
    try {
        await probe.setContent(`<style>html,body { margin: 0 }</style><canvas id="canvas" width="${SIZE}" height="${SIZE}"></canvas>`)
        const fb = await probe.evaluate((expectedRed) => {
            const canvas = document.getElementById('canvas')
            const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true })
            if (!gl || !('drawingBufferColorSpace' in gl) || typeof gl.drawingBufferStorage !== 'function') {
                return { supported: false }
            }
            if (!gl.getExtension('EXT_color_buffer_float')) return { supported: false }
            gl.drawingBufferColorSpace = 'display-p3'
            gl.drawingBufferStorage(gl.RGBA16F, gl.drawingBufferWidth, gl.drawingBufferHeight)
            gl.clearColor(expectedRed[0] / 255, expectedRed[1] / 255, expectedRed[2] / 255, 1)
            gl.clear(gl.COLOR_BUFFER_BIT)
            const pixel = new Float32Array(4)
            gl.readPixels(gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1,
                1, 1, gl.RGBA, gl.FLOAT, pixel)
            return {
                supported: true,
                colorSpace: gl.drawingBufferColorSpace,
                floatBuffer: gl.drawingBufferFormat === gl.RGBA16F,
                error: gl.getError(),
                pixel: Array.from(pixel.slice(0, 3)).map(channel => Math.round(channel * 255))
            }
        }, red)
        if (!fb.supported || fb.error !== 0 || fb.colorSpace !== 'display-p3' ||
            !fb.floatBuffer || !matchesRed(fb.pixel, red)) return false
        const shot = await centre(probe)
        return shot[0] === 255 && shot[1] === 255 && shot[2] === 255
    } finally {
        await probe.close()
    }
}

async function hostedP3FloatReadback(page, browser, browserOptions, preferWebGPU, colorOutput, red) {
    if (process.platform !== 'linux' || !['1', 'true'].includes(process.env.CI) ||
        process.env.NOISEMAKER_TEST_GPU || preferWebGPU || colorOutput !== 'display-p3' ||
        !browserOptions.args.includes('--use-angle=vulkan') ||
        !browserOptions.args.includes('--enable-features=Vulkan')) return false
    const isSwiftShaderP3Float = await page.evaluate(() => {
        const gl = document.getElementById('canvas').getContext('webgl2')
        const info = gl.getExtension('WEBGL_debug_renderer_info')
        return gl.drawingBufferColorSpace === 'display-p3' && gl.drawingBufferFormat === gl.RGBA16F &&
            !!info && /SwiftShader/.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
    })
    if (!isSwiftShaderP3Float) return false
    return await bareP3FloatScreenshotIsWhite(browser, red)
}

async function p3FramebufferCentre(page) {
    const result = await page.evaluate(() => {
        const gl = document.getElementById('canvas').getContext('webgl2')
        const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
        const pixel = new Float32Array(4)
        const priorError = gl.getError()
        try {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
            gl.readPixels(gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1,
                1, 1, gl.RGBA, gl.FLOAT, pixel)
            return {
                pixel: Array.from(pixel), priorError, error: gl.getError(),
                colorSpace: gl.drawingBufferColorSpace,
                floatBuffer: gl.drawingBufferFormat === gl.RGBA16F
            }
        } finally {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous)
        }
    })
    assert.equal(result.priorError, 0, 'no WebGL error before framebuffer measurement')
    assert.equal(result.error, 0, 'P3 framebuffer readback succeeds')
    assert.equal(result.colorSpace, 'display-p3', 'the retained framebuffer uses P3')
    assert.equal(result.floatBuffer, true, 'the retained framebuffer uses RGBA16F')
    assert.ok(result.pixel.every(Number.isFinite), 'framebuffer channels are finite')
    // These are encoded P3 channels, matching the forced P3 screenshot profile
    // used by the independent reference. Keep the same two-level tolerance.
    return result.pixel.slice(0, 3).map(channel => Math.round(channel * 255))
}

// Screenshot bytes use the display profile. Compare against an independent
// browser-rendered sRGB red under that same profile, including Display P3.
async function referenceRed(browser) {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } })
    try {
        await page.setContent(`<style>html,body { margin: 0 }</style><canvas id="canvas" width="${SIZE}" height="${SIZE}"></canvas>`)
        await page.evaluate(() => {
            const canvas = document.getElementById('canvas')
            const context = canvas.getContext('2d')
            context.fillStyle = '#ff0000'
            context.fillRect(0, 0, canvas.width, canvas.height)
        })
        return await centre(page)
    } finally {
        await page.close()
    }
}

// The two independent presentation paths can round their 8-bit conversion
// differently. Two channel levels cover that quantization, not a color change.
const matchesRed = (actual, reference) => actual.every((channel, i) => Math.abs(channel - reference[i]) <= 2)

async function runBackend(browser, baseUrl, { preferWebGPU, expectedName, colorOutput, browserOptions }) {
    const red = await referenceRed(browser)
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } })
    page.setDefaultTimeout(30000)
    const webgpuConsoleErrors = []
    page.on('console', (message) => {
        if (/uncaptured webgpu|validation error/i.test(message.text())) {
            webgpuConsoleErrors.push(message.text())
        }
    })
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    try {
        // about:blank has no trustworthy origin and silently denies WebGPU.
        await page.goto(`${baseUrl}/effects/manifest.json`)
        await installHarness(page, baseUrl, preferWebGPU, colorOutput)

        const accepted = await page.evaluate((dsl) => window.compileDsl(dsl), ACCEPTED)
        assert.deepEqual(accepted, { ok: true, backend: expectedName },
            `${expectedName}: program A compiles on the requested backend`)
        await page.evaluate(() => window.rememberAcceptedPipeline())
        await page.evaluate(() => window.renderFrames(3))
        const before = await page.evaluate(() => window.state())
        const pipelineBefore = await page.evaluate(() => window.pipelineId())
        assert.equal(before.colorOutput, colorOutput, `${expectedName}: requested color output is active`)
        if (preferWebGPU && colorOutput === 'display-p3') {
            assert.equal(before.configuration.format, 'rgba16float')
            assert.equal(before.configuration.colorSpace, 'display-p3')
            assert.ok((before.configuration.usage & 1) !== 0, 'the accepted P3 canvas retains COPY_SRC')
        }
        const useFramebuffer = await hostedP3FloatReadback(page, browser, browserOptions, preferWebGPU, colorOutput, red)
        const measure = useFramebuffer ? p3FramebufferCentre : centre
        const acceptedPixel = await measure(page)
        assert.ok(matchesRed(acceptedPixel, red), `${expectedName} ${colorOutput}: program A ${acceptedPixel} matches independent red ${red}`)

        const failed = await page.evaluate((dsl) => window.compileDsl(dsl), FAILING)
        assert.equal(failed.ok, false, `${expectedName}: the failing asyncInit program must fail to compile`)
        if (!/simulated init hook failure/.test(failed.code) && !/simulated init hook failure/.test(failed.message)) {
            // The refusal must come from the failing asyncInit hook. Any other
            // failure shape means the hook refusal path was not exercised.
            assert.fail(`${expectedName}: unexpected failure shape: ${JSON.stringify(failed)}`)
        }

        const afterFailure = await page.evaluate(() => window.state())
        assert.equal(await page.evaluate(() => window.retainsAcceptedPipeline()), true,
            `${expectedName}: the exact accepted pipeline object stays installed`)
        assert.equal(afterFailure.colorOutput, colorOutput)
        assert.deepEqual(afterFailure.configuration, before.configuration,
            `${expectedName}: ${colorOutput} canvas configuration remains accepted`)
        assert.equal(afterFailure.currentDsl, ACCEPTED,
            `${expectedName}: currentDsl returns to program A after the failure`)
        const pipelineAfter = await page.evaluate(() => window.pipelineId())
        assert.equal(pipelineAfter, pipelineBefore,
            `${expectedName}: the accepted pipeline must stay installed after the failed compile`)

        await page.evaluate(() => window.renderFrames(5))
        const rendered = await page.evaluate(() => window.state())
        assert.equal(rendered.frameCount, afterFailure.frameCount + 5,
            `${expectedName}: later frames advance the frame counter`)
        assert.deepEqual(rendered.errors, [],
            `${expectedName}: later frames report no error`)
        assert.deepEqual(await page.evaluate(() => window.deviceErrors), [],
            `${expectedName}: no uncaptured WebGPU validation errors`)
        assert.deepEqual(webgpuConsoleErrors, [],
            `${expectedName}: no uncaptured WebGPU errors on the console`)
        const retainedPixel = await measure(page)
        assert.ok(matchesRed(retainedPixel, red),
            `${expectedName} ${colorOutput}: retained pixel ${retainedPixel} matches independent red ${red}`)
        assert.deepEqual(retainedPixel, acceptedPixel, 'failed compilation leaves the presented pixel unchanged')

        assert.deepEqual(pageErrors, [], `${expectedName}: page errors`)
        console.log(`${expectedName} ${colorOutput}: failed compile kept program A presenting, ` +
            `frames ${afterFailure.frameCount} -> ${rendered.frameCount}, 0 device errors, ` +
            `measurement: ${useFramebuffer ? `P3 float framebuffer (Chromium ${browser.version()} CI SwiftShader capture defect)` : 'screenshot'}`)
        return `${expectedName}/${colorOutput}`
    } finally {
        await page.close()
    }
}

async function main() {
    const baseUrl = await acquireServer(undefined, repoRoot, effectsDir)
    const browserOptions = shaderTestBrowserOptions()
    const browser = await chromium.launch({ ...browserOptions, args: [...browserOptions.args, '--force-color-profile=display-p3-d65'] })
    try {
        const ran = []
        for (const backend of requestedBackends) {
            const expectedName = backend === 'webgpu' ? 'WebGPU' : 'WebGL2'
            for (const colorOutput of ['srgb', 'display-p3']) {
                ran.push(await runBackend(browser, baseUrl, { preferWebGPU: backend === 'webgpu', expectedName, colorOutput, browserOptions }))
            }
        }
        assert.equal(ran.length, requestedBackends.length * 2, 'every requested backend and color output must execute')
        console.log(`PASS test_failed_compile_context_restore (${ran.join(', ')})`)
    } finally {
        await browser.close()
        await releaseServer()
    }
}

await main()
