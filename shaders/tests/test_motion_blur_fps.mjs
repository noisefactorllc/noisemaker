// Hardware acceptance for the live renderer, including missed display ticks.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { blackMilletMotionBlur } from './helpers/motion-blur.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.env.SHADE_PROJECT_ROOT = root
const effects = process.env.SHADE_EFFECTS_DIR
if (!effects) throw new Error('SHADE_EFFECTS_DIR must point to the bundled effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(0, root, effects)
let browser
try {
    browser = await launchShaderTestBrowser()
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent('<canvas width="1280" height="720"></canvas>')
        const result = await page.evaluate(async ({ baseUrl, backend, source }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
            const { hardwareAdapterInfo } = await import(`${baseUrl}/shaders/tests/portable-performance-browser.js`)
            const renderer = new CanvasRenderer({
                canvas: document.querySelector('canvas'), width: 1280, height: 720, colorOutput: 'display-p3',
                basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu',
            })
            await renderer.loadManifest()
            await renderer.loadEffect('scenery/blackMillet')
            await renderer.loadEffect('filter/motionBlur')
            await renderer.compile(source)
            renderer.stop()
            const pipeline = renderer.pipeline
            const gpu = pipeline.backend
            const gl = gpu.gl
            const device = gl ? gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL || gl.RENDERER)
                : hardwareAdapterInfo(gpu.device.adapterInfo)
            if (gl && (!device || /swiftshader|llvmpipe|lavapipe|software/i.test(device))) {
                throw new Error('Hardware WebGL2 adapter required')
            }
            const read = async () => (await gpu.readPixels(pipeline.surfaces.get('o0').read)).data
            const idle = async () => {
                if (!gl) return gpu.queue.onSubmittedWorkDone()
                gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
                if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error('WebGL frame failed')
            }
            pipeline.setLoopRunning(true)
            let tick = 0
            const draw = async stride => {
                tick += stride
                await renderer.render(tick / (60 * renderer.loopDuration))
                if (pipeline.lastClockResult?.steps.length !== 1 || pipeline.lastPassCount !== pipeline.graph.passes.length) {
                    throw new Error(`Expected one chain at tick ${tick}, got ${pipeline.lastPassCount} passes`)
                }
            }
            for (let i = 0; i < 8; i++) await draw(1)
            // A long startup frame followed by sustained pressure must not
            // trigger a burst of extra draws. Then time the recovered loop.
            pipeline.resetSimulation(0)
            await draw(1)
            await draw(4)
            await draw(3)
            await draw(1)
            await draw(1)
            const before = await read()
            await idle()
            const start = performance.now()
            for (let i = 0; i < 60; i++) await draw(1)
            await idle()
            const elapsed = performance.now() - start
            const after = await read()
            if (!after.some((v, i) => i % 4 !== 3 && v !== before[i])) throw new Error('No motion in the rendered image')
            return { backend: gpu.getName().toLowerCase(), device, fps: 60000 / elapsed }
        }, { baseUrl, backend, source: blackMilletMotionBlur })
        console.log(JSON.stringify(result))
        assert.equal(result.backend, backend)
        assert.deepEqual(errors, [])
        assert.ok(Number.isFinite(result.fps) && result.fps >= 60, `${backend}: expected 60 FPS at 1280x720, got ${result.fps}`)
        await page.close()
    }
} finally {
    await browser?.close()
    await releaseServer()
}
