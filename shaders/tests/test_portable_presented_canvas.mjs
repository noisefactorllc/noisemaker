#!/usr/bin/env node
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { before, after, test } from 'node:test'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { validatePresentedFrame } from './portable-presented-frames.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
let browser, baseUrl, releaseServer
before(async () => {
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    releaseServer = harness.releaseServer
    baseUrl = await harness.acquireServer(0, root, path.join(root, 'shaders/effects'))
    browser = await launchShaderTestBrowser()
})
after(async () => {
    try { await browser?.close() }
    finally { if (releaseServer) await releaseServer() }
})

for (const backend of ['webgl2', 'webgpu']) {
    test(`${backend}: canvas capture cannot substitute a bright unpresented texture for the displayed frame`, { timeout: 60000 }, async () => {
        const page = await browser.newPage()
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => {
            if (['error', 'warning'].includes(message.type()) && !isReadbackPerformanceWarning(message.type(), message.text())) errors.push(message.text())
        })
        try {
            await page.goto(`${baseUrl}/shaders/tests/blank.html`)
            const result = await page.evaluate(async ({ backend, baseUrl }) => {
                const { readPresentedCanvas } = await import(`${baseUrl}/shaders/tests/portable-presented-canvas.js`)
                const canvas = document.createElement('canvas')
                canvas.width = 2; canvas.height = 1
                document.body.append(canvas)
                let draw, dispose, identity
                if (backend === 'webgl2') {
                    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, alpha: false })
                    if (!gl) throw new Error('WebGL2 is required')
                    const info = gl.getExtension('WEBGL_debug_renderer_info')
                    identity = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : ''
                    const bright = gl.createTexture()
                    gl.bindTexture(gl.TEXTURE_2D, bright)
                    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 2, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(8).fill(255))
                    draw = async color => {
                        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                        gl.clearColor(...color); gl.clear(gl.COLOR_BUFFER_BIT); gl.finish()
                        if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL2 drawing buffer failed')
                        return readPresentedCanvas(canvas)
                    }
                    dispose = () => { gl.deleteTexture(bright); gl.getExtension('WEBGL_lose_context')?.loseContext() }
                } else {
                    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
                    if (!adapter) throw new Error('WebGPU is required')
                    identity = [adapter.info?.vendor, adapter.info?.architecture, adapter.info?.device, adapter.info?.description].filter(Boolean).join(' ')
                    const device = await adapter.requestDevice()
                    const context = canvas.getContext('webgpu')
                    context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'opaque' })
                    const bright = device.createTexture({ size: [2, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
                    device.queue.writeTexture({ texture: bright }, new Uint8Array(8).fill(255), { bytesPerRow: 8 }, [2, 1])
                    draw = async color => {
                        device.pushErrorScope('validation')
                        const encoder = device.createCommandEncoder()
                        const pass = encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(),
                            clearValue: color, loadOp: 'clear', storeOp: 'store' }] })
                        pass.end(); device.queue.submit([encoder.finish()])
                        // Capture in the presentation call: WebGPU releases its canvas
                        // buffer at the end of the task even while the image stays visible.
                        const frame = readPresentedCanvas(canvas)
                        await device.queue.onSubmittedWorkDone()
                        const error = await device.popErrorScope()
                        if (error) throw new Error(error.message)
                        return frame
                    }
                    dispose = () => { bright.destroy(); context.unconfigure(); device.destroy() }
                }
                window.disposePresentedCanvas = () => { dispose(); canvas.remove() }
                const black = await draw([0, 0, 0, 1])
                const red = await draw([1, 0, 0, 1])
                return { black, red, identity }
            }, { backend, baseUrl })
            assert.ok(result.identity, `${backend}: GPU identity is missing`)
            assert.doesNotMatch(result.identity, /swiftshader|llvmpipe|lavapipe|software|basic render|\bwarp\b/i)
            console.log(`${backend} presented-canvas GPU: ${result.identity}`)
            assert.deepEqual(result.black.data, [0, 0, 0, 255, 0, 0, 0, 255])
            assert.throws(() => validatePresentedFrame({ ...result.black, presentCount: 1, targetPassCount: 1 }, [2, 1]), /empty/)
            assert.deepEqual(result.red.data, [255, 0, 0, 255, 255, 0, 0, 255])
            const displayed = PNG.sync.read(await page.locator('canvas').screenshot())
            assert.deepEqual([displayed.width, displayed.height], [2, 1])
            assert.deepEqual(Array.from(displayed.data), result.red.data, 'the captured pixels are the displayed canvas')
            assert.equal(validatePresentedFrame({ ...result.red, presentCount: 1, targetPassCount: 1 }, [2, 1]).nonzeroRgbPixels, 2)
            assert.deepEqual(errors, [])
        } finally {
            try { await page.evaluate(() => window.disposePresentedCanvas?.()) }
            finally { await page.close() }
        }
    })
}
