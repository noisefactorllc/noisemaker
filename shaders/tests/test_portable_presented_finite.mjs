#!/usr/bin/env node
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { before, after, test } from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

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

for (const backend of ['webgl2', 'webgpu']) for (const bits of [16, 32]) {
    test(`${backend}: rejects non-finite ${bits}-bit samples before byte conversion`, { timeout: 60000 }, async () => {
        const page = await browser.newPage()
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => {
            if (['error', 'warning'].includes(message.type()) && !isReadbackPerformanceWarning(message.type(), message.text())) errors.push(message.text())
        })
        try {
            await page.goto(`${baseUrl}/shaders/tests/blank.html`)
            const result = await page.evaluate(async ({ baseUrl, backend, bits }) => {
                const { checkPresentedTextureFinite } = await import(`${baseUrl}/shaders/tests/portable-presented-finite.js`)
                const finite = bits === 16 ? new Uint16Array(24).fill(0x3c00) : new Float32Array(24).fill(1)
                const invalid = (bits === 16 ? [0x7e00, 0x7c00, 0xfc00] : [NaN, Infinity, -Infinity]).map((value, i) => {
                    const data = finite.slice()
                    data[12 + i * 4 + 3] = value // Alpha in each pixel of the second, padded row.
                    return [`invalid-${i}`, data]
                })
                const textures = new Map()
                let rendererBackend, dispose
                if (backend === 'webgl2') {
                    const gl = document.createElement('canvas').getContext('webgl2')
                    if (!gl?.getExtension('EXT_color_buffer_float')) throw new Error('Float framebuffer support is required')
                    const type = bits === 16 ? gl.HALF_FLOAT : gl.FLOAT
                    for (const [id, data] of [['finite', finite], ...invalid]) {
                        const handle = gl.createTexture()
                        gl.bindTexture(gl.TEXTURE_2D, handle)
                        gl.texImage2D(gl.TEXTURE_2D, 0, bits === 16 ? gl.RGBA16F : gl.RGBA32F, 3, 2, 0, gl.RGBA, type, data)
                        textures.set(id, { handle, width: 3, height: 2, glFormat: { format: gl.RGBA, type } })
                    }
                    if (gl.getError() !== gl.NO_ERROR) throw new Error('Float texture upload failed')
                    rendererBackend = { gl, textures, getName: () => 'WebGL2' }
                    dispose = () => {
                        for (const texture of textures.values()) gl.deleteTexture(texture.handle)
                        gl.getExtension('WEBGL_lose_context')?.loseContext()
                    }
                } else {
                    const adapter = await navigator.gpu?.requestAdapter()
                    if (!adapter) throw new Error('WebGPU is required')
                    const device = await adapter.requestDevice()
                    const gpuFormat = bits === 16 ? 'rgba16float' : 'rgba32float'
                    for (const [id, data] of [['finite', finite], ...invalid]) {
                        const handle = device.createTexture({ size: [3, 2], format: gpuFormat,
                            usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT })
                        device.queue.writeTexture({ texture: handle }, data, { bytesPerRow: data.byteLength / 2 }, [3, 2])
                        textures.set(id, { handle, width: 3, height: 2, gpuFormat })
                    }
                    rendererBackend = { device, textures, getName: () => 'WebGPU' }
                    dispose = () => { for (const texture of textures.values()) texture.handle.destroy(); device.destroy() }
                }
                try {
                    const good = await checkPresentedTextureFinite(rendererBackend, 'finite')
                    const bad = []
                    let missing
                    for (const [id] of invalid) {
                        try { await checkPresentedTextureFinite(rendererBackend, id); bad.push('accepted') }
                        catch (error) { bad.push(error.message) }
                    }
                    try { await checkPresentedTextureFinite(rendererBackend, 'missing') }
                    catch (error) { missing = error.message }
                    return { good, bad, missing }
                } finally { dispose() }
            }, { baseUrl, backend, bits })
            assert.equal(result.good.samples, 24)
            assert.equal(result.bad.length, 3)
            for (const error of result.bad) assert.match(error, /non-finite/i)
            assert.match(result.missing, /missing/i)
            assert.deepEqual(errors, [])
        } finally { await page.close() }
    })
}
