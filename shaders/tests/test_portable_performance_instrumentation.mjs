import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { acquireServer, releaseServer } from '../../vendor/shade-mcp/harness/index.js'
import { matchesTargetEffectPass } from '../../scripts/lib/shader-parity-attestation.mjs'
import { measureRendererCpu } from './portable-performance-cpu.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))

test('real GPU resource lifetimes and timestamp queries are measured independently of engine rendering', { timeout: 60000 }, async t => {
    const baseUrl = await acquireServer(0, root, root + '/shaders/effects')
    let browser
    const abort = () => { void browser?.close().catch(() => {}) }
    t.signal.addEventListener('abort', abort, { once: true })
    try {
        browser = await launchShaderTestBrowser()
        await t.test('renderer CPU time excludes an asynchronous wait', async () => {
            const page = await browser.newPage()
            let client
            try {
                await page.goto(baseUrl + '/shaders/tests/blank.html')
                client = await page.context().newCDPSession(page)
                const measured = await measureRendererCpu(client, 1, () => page.evaluate(async () => {
                    const start = performance.now()
                    while (performance.now() - start < 25) Math.sqrt(performance.now())
                    await new Promise(resolve => setTimeout(resolve, 400))
                    return { wallMs: performance.now() - start }
                }))
                assert.ok(measured.frameCpuMs > 1, 'CPU work must be counted')
                assert.ok(measured.frameCpuMs < measured.result.wallMs / 2, 'Idle time must not be counted as CPU work')
                assert.equal(measured.cpuTimeDomain, 'threadTicks')
            } finally {
                await client?.detach()
                await page.close()
            }
        })
        await t.test('startup excludes verification readbacks and settle waits after real timeline priming', async () => {
            const page = await browser.newPage()
            const errors = []
            page.on('pageerror', error => errors.push(error.message))
            page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
            try {
                await page.goto(baseUrl + '/shaders/tests/blank.html')
                await page.addScriptTag({ content: 'globalThis.matchesPerformanceTarget = ' + matchesTargetEffectPass.toString() })
                const result = await page.evaluate(async baseUrl => {
                    const { startPerformanceCase } = await import('./portable-performance-case.js')
                    const cases = await (await fetch('./fixtures/portable/render-cases.json')).json()
                    const renderCase = { ...cases.cases['synth/solid'], settleMs: 2000, timeline: { frames: [0, 3] } }
                    const now = performance.now.bind(performance), read = CanvasRenderingContext2D.prototype.getImageData
                    const timeout = globalThis.setTimeout
                    let verificationCost = 0, readbacks = 0, waits = 0, measured
                    // Make verification overhead unmistakable without relying on host speed.
                    Object.defineProperty(performance, 'now', { configurable: true, value: () => now() + verificationCost })
                    CanvasRenderingContext2D.prototype.getImageData = function (...args) {
                        readbacks++; verificationCost += 100000
                        return read.apply(this, args)
                    }
                    globalThis.setTimeout = function (callback, ms, ...args) {
                        return timeout(() => { if (ms === 250) { waits++; verificationCost += 100000 }; callback(...args) }, ms)
                    }
                    try {
                        measured = await startPerformanceCase({ baseUrl, effectId: 'synth/solid', renderCase,
                            backendName: 'webgl2', warmupFrames: 0, measuredFrames: 1 })
                        return { startupMs: measured.metadata.startupMs, timelineFrames: measured.metadata.timelineFrames, readbacks, waits }
                    } finally {
                        await measured?.dispose()
                        CanvasRenderingContext2D.prototype.getImageData = read
                        globalThis.setTimeout = timeout
                        delete performance.now
                    }
                }, baseUrl)
                assert.equal(result.timelineFrames, 3)
                assert.ok(result.readbacks >= 2 && result.waits >= 1, 'Post-startup verification still runs')
                assert.ok(result.startupMs < 100000, 'Startup must exclude the injected verification cost')
                assert.equal(result.readbacks, 2, 'Intermediate priming frames must not perform pixel readbacks')
                assert.deepEqual(errors, [])
            } finally { await page.close() }
        })
        await t.test('WebGPU measurement rejects fallback, software and missing adapter identities', async () => {
            const page = await browser.newPage()
            try {
                await page.goto(baseUrl + '/shaders/tests/blank.html')
                const result = await page.evaluate(async () => {
                    const { installPerformanceInstrumentation } = await import('./portable-performance-browser.js')
                    const instrumentation = installPerformanceInstrumentation(), results = []
                    try {
                        for (const info of [
                            { vendor: 'vendor', architecture: 'gpu', device: '', description: '', isFallbackAdapter: true },
                            { vendor: 'vendor', architecture: 'SwiftShader', device: '', description: '', isFallbackAdapter: false },
                            undefined,
                        ]) {
                            const adapter = await navigator.gpu.requestAdapter()
                            Object.defineProperty(adapter, 'info', { value: info })
                            let device
                            try { device = await adapter.requestDevice(); results.push(null) }
                            catch (error) { results.push(error.message) }
                            finally { device?.destroy() }
                        }
                        return results
                    } finally { await instrumentation.dispose() }
                })
                for (const error of result) assert.match(error ?? '', /hardware.*adapter/i)
            } finally { await page.close() }
        })
        for (const backend of ['webgl2', 'webgpu']) await t.test(backend, async () => {
            const page = await browser.newPage()
            const errors = []
            page.on('pageerror', error => errors.push(error.message))
            page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
            try {
                await page.goto(baseUrl + '/shaders/tests/blank.html')
                const result = await page.evaluate(async backend => {
                    const { installPerformanceInstrumentation } = await import('./portable-performance-browser.js')
                    const instrumentation = installPerformanceInstrumentation()
                    let device, gl, expectedAdapter
                    try {
                        let texture, buffer, timed
                        if (backend === 'webgl2') {
                            gl = document.createElement('canvas').getContext('webgl2')
                            texture = gl.createTexture()
                            gl.bindTexture(gl.TEXTURE_2D, texture)
                            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 4, 4)
                            buffer = gl.createBuffer()
                            gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
                            gl.bufferData(gl.ARRAY_BUFFER, 64, gl.STATIC_DRAW)
                            instrumentation.beginFrame({ gl })
                            gl.clearColor(1, 0, 0, 1)
                            gl.clear(gl.COLOR_BUFFER_BIT)
                            timed = await instrumentation.endFrame({ gl })
                        } else {
                            const adapter = await navigator.gpu.requestAdapter()
                            expectedAdapter = Object.fromEntries(['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter'].map(key => [key, adapter.info[key]]))
                            device = await adapter.requestDevice()
                            texture = device.createTexture({ size: [4, 4], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT })
                            buffer = device.createBuffer({ size: 64, usage: GPUBufferUsage.COPY_DST })
                            instrumentation.beginFrame({ device })
                            const encoder = device.createCommandEncoder()
                            const pass = encoder.beginRenderPass({ colorAttachments: [{ view: texture.createView(),
                                clearValue: [1, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }] })
                            pass.end()
                            device.queue.submit([encoder.finish()])
                            timed = await instrumentation.endFrame({ device })
                        }
                        const live = instrumentation.snapshot()
                        if (gl) { gl.deleteTexture(texture); gl.deleteBuffer(buffer) }
                        else { texture.destroy(); buffer.destroy() }
                        const released = instrumentation.snapshot()
                        let arrayMipmapBytes
                        if (gl) {
                            const array = gl.createTexture()
                            gl.bindTexture(gl.TEXTURE_2D_ARRAY, array)
                            gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 4, 4, 8, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
                            gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
                            arrayMipmapBytes = instrumentation.snapshot().textureBytes
                            gl.deleteTexture(array)
                            if (gl.getError() !== gl.NO_ERROR) throw new Error('Array texture control caused a GL error')
                        }
                        return { live, released, timed, arrayMipmapBytes, expectedAdapter, adapter: device ? instrumentation.adapterInfo(device) : null }
                    } finally {
                        await instrumentation.dispose()
                        device?.destroy()
                        gl?.getExtension('WEBGL_lose_context')?.loseContext()
                    }
                }, backend)
                assert.equal(result.live.textureBytes, 128)
                assert.equal(result.live.bufferBytes, 64)
                assert.equal(result.live.textureAllocations, 1)
                assert.equal(result.live.bufferAllocations, 1)
                assert.equal(result.released.textureBytes, 0)
                assert.equal(result.released.bufferBytes, 0)
                assert.equal(result.timed.available, true)
                assert.ok(Number.isFinite(result.timed.gpuMs) && result.timed.gpuMs >= 0)
                assert.ok(result.timed.queries > 0)
                if (backend === 'webgl2') assert.equal(result.arrayMipmapBytes, 672, 'Array layer count must not add mip levels')
                else assert.deepEqual(result.adapter, result.expectedAdapter, 'Identity must belong to the measured device')
                assert.deepEqual(errors, [])
            } finally { await page.close() }
        })
    } finally {
        t.signal.removeEventListener('abort', abort)
        try { await browser?.close() } finally { await releaseServer() }
    }
})
