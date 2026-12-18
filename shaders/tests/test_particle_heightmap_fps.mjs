// Hardware acceptance: do not run this FPS gate on a software GPU CI runner.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser, shaderTestBrowserOptions } from '../../scripts/lib/shader-test-browser.mjs'
import { chromium } from 'playwright'
import heightGrid from '../effects/points/heightGrid/definition.js'

export async function launchParticleFpsBrowser() {
    if (process.platform === 'win32' && !process.env.NOISEMAKER_TEST_GPU) {
        // Windows has no bundled Vulkan driver for ANGLE: the Vulkan selection
        // falls back to SwiftShader, which fails the hardware-adapter check. The
        // hardware paths on Windows are ANGLE D3D11 for WebGL2 and Dawn's default
        // D3D12 backend for WebGPU. Playwright's bundled Chromium cannot load
        // dxcompiler.dll for that backend (requestDevice fails with Windows
        // error 87), so the gate runs in the installed Chrome, which ships it.
        const options = shaderTestBrowserOptions()
        options.args = options.args.filter(arg => arg !== '--enable-features=Vulkan' && arg !== '--use-angle=vulkan')
        // DirectComposition can pace even an empty headless page below the FPS
        // floor. Use Chrome's timer-paced compositor with frame limiting intact.
        options.args.push('--use-angle=d3d11', '--disable-direct-composition')
        return chromium.launch({ ...options, channel: 'chrome' })
    }
    return launchShaderTestBrowser()
}

async function run() {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
    process.env.SHADE_PROJECT_ROOT = root
    const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
    const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    let browser
    const depthSort = process.argv.includes('--alpha-depth')
    const results = []
    try {
        browser = await launchParticleFpsBrowser()
        for (const backend of ['webgl2', 'webgpu']) {
            const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
            const errors = []
            page.on('pageerror', error => errors.push(error.message))
            page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
            await page.goto(`${baseUrl}/shaders/tests/blank.html`)
            await page.setContent('<canvas width="1280" height="720"></canvas>')
            const result = await page.evaluate(async ({ baseUrl, backend, dsl, depthSort }) => {
                let adapterInfo = null
                if (backend === 'webgpu') {
                    const requestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu)
                    navigator.gpu.requestAdapter = async options => {
                        const adapter = await requestAdapter(options)
                        const info = adapter?.info
                        adapterInfo = info ? { vendor: info.vendor, architecture: info.architecture,
                            device: info.device, description: info.description, fallback: adapter.isFallbackAdapter ?? info.isFallbackAdapter ?? false } : null
                        return adapter
                    }
                }
                const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
                const { measureParticleFrameIntervals } = await import(`${baseUrl}/shaders/tests/helpers/particle-frame-intervals.mjs`)
                const renderer = new CanvasRenderer({
                    canvas: document.querySelector('canvas'), width: 1280, height: 720,
                    basePath: `${baseUrl}/shaders`, preferWebGPU: backend === 'webgpu'
                })
                // Keep the original loop positions and advance one fixed step per
                // displayed frame. A longer loop would benchmark catch-up work.
                const framesPerLoop = 100
                renderer.setLoopDuration(framesPerLoop / 60)
                await renderer.loadManifest()
                await renderer.loadEffects(['synth/solid', 'synth/perlin', 'render/pointsEmit', 'points/heightGrid', 'render/pointsBillboardRender'])
                await renderer.compile(dsl)
                renderer.stop()
                const pipeline = renderer.pipeline, gpu = pipeline.backend, gl = gpu.gl
                let lost = false
                gpu.device?.lost.then(() => { lost = true })
                const deviceDescription = gl ? gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL || gl.RENDERER)
                    : Object.values(adapterInfo || {}).join(' ')
                if (!deviceDescription || /swiftshader|llvmpipe|software|lavapipe/i.test(deviceDescription) || adapterInfo?.fallback) {
                    throw new Error(`FPS acceptance requires a verified hardware adapter: ${deviceDescription}`)
                }
                const draws = []
                const target = gl || GPURenderPassEncoder.prototype
                const method = gl ? 'drawArrays' : 'draw'
                const draw = target[method]
                target[method] = function(...args) { draws.push(gl ? args[2] : args[0]); return draw.apply(this, args) }
                try { await renderer.render(0) } finally { target[method] = draw }
                const vertexCount = Math.max(...draws)
                const particleCount = vertexCount / 6
                if (particleCount !== 65536) throw new Error(`Expected 65536 submitted billboards, got ${particleCount}`)
                gpu.device?.addEventListener('uncapturederror', event => console.error(event.error.message))
                const step = pipeline.graph.passes.find(pass => pass.effectFunc === 'pointsBillboardRender').stepIndex
                const apply = values => renderer.applyStepParameterValues({ [`step_${step}`]: values })
                const probe = new Uint8Array(4)
                const idle = async () => {
                    if (gl) {
                        // One readback per batch ensures GPU completion without
                        // putting a synchronous readback in every timed frame.
                        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, probe)
                        if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error('WebGL error or context loss during FPS acceptance')
                    } else await gpu.queue.onSubmittedWorkDone()
                    if (lost) throw new Error('GPU device lost during FPS acceptance')
                }
                const cases = []
                // Distances in world units; the content turns in degrees.
                const degrees = radians => radians * 180 / Math.PI
                for (const parameters of depthSort ? [
                    { blendMode: 1, aperture: 0, focalDistance: 1.625 },
                    { blendMode: 1, aperture: 0, animatedCamera: true }
                ] : [
                    { aperture: 0, focalDistance: 1.625 },
                    { aperture: 1.5, focalDistance: 1.625 },
                    { aperture: 20, focalDistance: 1.625 },
                    { aperture: 20, focalDistance: 5 },
                    { aperture: 20, focalDistance: 12.5 },
                    { animated: true }
                ]) {
                    const renderFrame = frame => {
                        if (parameters.animated) apply({
                            aperture: 10 + 10 * Math.sin(frame * 0.08),
                            focalDistance: (250 + 249 * Math.sin(frame * 0.05)) / 40
                        })
                        if (parameters.animatedCamera) apply({
                            rotation: [degrees(0.55 + 0.2 * Math.sin(frame * 0.06)), degrees(0.5 * Math.sin(frame * 0.08)), 0]
                        })
                        return renderer.render((frame % framesPerLoop) / framesPerLoop)
                    }
                    if (!parameters.animated) apply(parameters)
                    for (let frame = 0; frame < 8; frame++) await renderFrame(frame)
                    await idle()
                    const renderSample = async frame => {
                        await renderFrame(frame)
                        const steps = pipeline.lastClockResult?.steps.length
                        if (steps !== 1) throw new Error(`Expected one simulation step at frame ${frame}, got ${steps}`)
                    }
                    const start = performance.now()
                    for (let frame = 0; frame < 60; frame++) await renderSample(frame)
                    await idle()
                    const throughputMs = (performance.now() - start) / 60
                    const intervals = await measureParticleFrameIntervals(renderSample)
                    const pixels = await gpu.readPixels(pipeline.surfaces.get('o0').read)
                    if (!pixels.data.some((value, index) => index % 4 < 3 && value > 0)) {
                        throw new Error('FPS acceptance rendered an empty landscape')
                    }
                    const sorted = [...intervals].sort((a, b) => a - b)
                    cases.push({
                        ...parameters, throughputMs,
                        fps: 1000 * intervals.length / intervals.reduce((a, b) => a + b),
                        p95IntervalMs: sorted[Math.floor(sorted.length * 0.95)]
                    })
                }
                return {
                    backend: gpu.getName().toLowerCase(), resolution: [1280, 720], particleCount,
                    submittedVertexCount: vertexCount, device: deviceDescription, adapterInfo,
                    cases
                }
            }, { baseUrl, backend, dsl: heightGrid.defaultProgram, depthSort })
            results.push(result)
            console.log(JSON.stringify(result, null, 2))
            assert.equal(result.backend, backend, 'the requested hardware backend must run')
            assert.deepEqual(errors, [], 'no browser or GPU validation errors')
            // Allow scheduler jitter around a 60 Hz display, while requiring the
            // completed GPU batches themselves to fit the 16.7 ms frame budget.
            assert.ok(result.cases.every(sample => sample.throughputMs <= 1000 / 60 && sample.fps >= 58),
                `${backend}: particle ${depthSort ? 'depth sorting' : 'focus'} must sustain 60 FPS with 65,536 particles at 1280×720`)
            await page.close()
        }
    } finally {
        if (process.env.PARTICLE_FPS_RESULTS) fs.writeFileSync(process.env.PARTICLE_FPS_RESULTS, JSON.stringify(results, null, 2))
        if (browser) await browser.close()
        await releaseServer()
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await run()
}
