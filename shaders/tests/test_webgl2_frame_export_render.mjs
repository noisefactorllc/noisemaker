import assert from 'node:assert/strict'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))

let browser
let baseUrl
let releaseServer

before(async () => {
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    releaseServer = harness.releaseServer
    baseUrl = await harness.acquireServer(0, root, path.join(root, 'shaders/effects'))
    browser = await launchShaderTestBrowser()
})

after(async () => {
    try {
        await browser?.close()
    } finally {
        if (releaseServer) await releaseServer()
    }
})

function attachConsoleCollectors(page) {
    const warnings = []
    const errors = []
    page.on('console', msg => {
        if (isReadbackPerformanceWarning(msg.type(), msg.text())) return
        if (msg.type() === 'warning') warnings.push(msg.text())
        if (msg.type() === 'error') errors.push(msg.text())
    })
    page.on('pageerror', err => errors.push(err.message))
    return { warnings, errors }
}

function assertNoUnexpectedWarnings(warnings) {
    assert.deepEqual(warnings, [], `unexpected console warnings: ${JSON.stringify(warnings)}`)
}

async function runQueueRegression(queueCount) {
    const page = await browser.newPage()
    const { warnings, errors } = attachConsoleCollectors(page)

    try {
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        const result = await page.evaluate(async ({ baseUrl, queueCount }) => {
            const { WebGL2Backend } = await import(`${baseUrl}/shaders/src/runtime/backends/webgl2.js`)
            const canvas = document.createElement('canvas')
            document.body.append(canvas)
            const gl = canvas.getContext('webgl2')
            if (!gl) throw new Error('WebGL2 context unavailable')

            // Track GL handles created and deleted during export queue lifetime.
            const live = {
                buffer: new Set(),
                texture: new Set(),
                framebuffer: new Set(),
                program: new Set(),
                sync: new Set()
            }
            const createdDuringTransfers = { buffer: 0, texture: 0, framebuffer: 0 }
            let trackingTransfers = false
            const wrapCreate = (method, bucket) => {
                const orig = gl[method].bind(gl)
                gl[method] = (...args) => {
                    const handle = orig(...args)
                    if (handle) {
                        live[bucket].add(handle)
                        if (trackingTransfers && Object.hasOwn(createdDuringTransfers, bucket)) {
                            createdDuringTransfers[bucket]++
                        }
                    }
                    return handle
                }
            }
            const wrapDelete = (method, bucket) => {
                const orig = gl[method].bind(gl)
                gl[method] = (handle, ...rest) => {
                    if (handle) live[bucket].delete(handle)
                    return orig(handle, ...rest)
                }
            }
            wrapCreate('createBuffer', 'buffer')
            wrapDelete('deleteBuffer', 'buffer')
            wrapCreate('createTexture', 'texture')
            wrapDelete('deleteTexture', 'texture')
            wrapCreate('createFramebuffer', 'framebuffer')
            wrapDelete('deleteFramebuffer', 'framebuffer')
            wrapCreate('createProgram', 'program')
            wrapDelete('deleteProgram', 'program')
            wrapCreate('fenceSync', 'sync')
            wrapDelete('deleteSync', 'sync')

            const gpu = new WebGL2Backend(gl)
            await gpu.init()

            const size = { width: 201, height: 201 }
            const expectedByteLength = size.width * size.height * 4
            const descriptor = {
                ...size,
                format: 'rgba8unorm',
                colorSpace: 'srgb',
                alphaMode: 'opaque',
                fps: 60
            }

            const srcIds = Array.from({ length: queueCount }, (_, qi) => `src_${qi}`)
            const fillFbo = gl.createFramebuffer()
            const paintSource = (texId, r, g, b) => {
                const tex = gpu.textures.get(texId)
                gl.bindFramebuffer(gl.FRAMEBUFFER, fillFbo)
                gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0)
                gl.viewport(0, 0, size.width, size.height)
                gl.clearColor(r / 255, g / 255, b / 255, 0.5)
                gl.clear(gl.COLOR_BUFFER_BIT)
                gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            }

            for (const srcId of srcIds) {
                gpu.createTexture(srcId, { ...size, format: 'rgba32f', usage: ['render', 'sample'] })
            }

            const queues = Array.from({ length: queueCount }, () =>
                gpu.createFrameExportQueue({
                    slots: 2,
                    onError: error => console.error(error?.message ?? String(error))
                })
            )
            for (const q of queues) q.configure(descriptor)

            // Snapshot stable CPU storage references for slot 0 on every queue.
            const slot0Refs = queues.map(q => ({
                frame: q._slots[0].adapterSlot.frame,
                data: q._slots[0].adapterSlot.data
            }))

            trackingTransfers = true
            let received = 0
            let reusedSlot0Count = 0
            const perQueuePixels = Array.from({ length: queueCount }, () => [])

            for (let frameIdx = 1; frameIdx <= 4; frameIdx++) {
                for (let qi = 0; qi < queueCount; qi++) {
                    const expectedR = (frameIdx * 37 + qi * 71) % 250
                    const expectedG = (frameIdx * 19 + qi * 29) % 250
                    const expectedB = (frameIdx * 11 + qi * 53) % 250
                    paintSource(srcIds[qi], expectedR, expectedG, expectedB)
                    const accepted = queues[qi].enqueue(srcIds[qi], frameIdx, frame => {
                        if (frame.width !== size.width || frame.height !== size.height) {
                            throw new Error(`Unexpected frame extent ${frame.width}x${frame.height}`)
                        }
                        if (frame.rowStride !== size.width * 4) {
                            throw new Error(`Unexpected rowStride ${frame.rowStride}`)
                        }
                        if (frame.data.length !== expectedByteLength) {
                            throw new Error(`Unexpected byte length ${frame.data.length}`)
                        }
                        if (frame === slot0Refs[qi].frame && frame.data === slot0Refs[qi].data) {
                            reusedSlot0Count++
                        }
                        const got = [frame.data[0], frame.data[1], frame.data[2], frame.data[3]]
                        if (
                            Math.abs(got[0] - expectedR) > 1 ||
                            Math.abs(got[1] - expectedG) > 1 ||
                            Math.abs(got[2] - expectedB) > 1 ||
                            got[3] !== 255
                        ) {
                            throw new Error(
                                `Pixel mismatch q=${qi} f=${frameIdx}: got=${got} expected=[${expectedR},${expectedG},${expectedB},255]`
                            )
                        }
                        perQueuePixels[qi].push(got)
                        received++
                    })
                    if (!accepted) throw new Error(`Unexpected enqueue refusal q=${qi} f=${frameIdx}`)
                }

                for (let tries = 0; tries < 180 && received < frameIdx * queueCount; tries++) {
                    await new Promise(requestAnimationFrame)
                    for (const q of queues) q.poll()
                }
                if (received !== frameIdx * queueCount) {
                    throw new Error(`Timed out waiting for frame ${frameIdx} (received=${received})`)
                }
            }

            // Exercise saturation (fill both slots -> 3rd drops) and cancellation on close.
            const q0 = queues[0]
            paintSource(srcIds[0], 12, 34, 56)
            let satReceived = 0
            const s1 = q0.enqueue(srcIds[0], 101, () => { satReceived++ })
            const s2 = q0.enqueue(srcIds[0], 102, () => { satReceived++ })
            const s3Dropped = q0.enqueue(srcIds[0], 103, () => { satReceived++ })
            for (let tries = 0; tries < 180 && satReceived < 2; tries++) {
                await new Promise(requestAnimationFrame)
                q0.poll()
            }
            if (satReceived !== 2) throw new Error(`Saturation drain failed: ${satReceived}`)
            // Leave one transfer pending across close() to verify cancellation cleanup.
            const pendingBeforeClose = q0.enqueue(srcIds[0], 104, () => {
                throw new Error('Cancelled callback ran after close')
            })

            trackingTransfers = false
            const statsBeforeClose = queues.map(q => ({ ...q.stats }))
            for (const q of queues) q.close()
            const statsAfterClose = queues.map(q => ({ ...q.stats }))

            gl.deleteFramebuffer(fillFbo)
            const glError = gl.getError()
            gpu.destroy()
            canvas.remove()

            return {
                received,
                reusedSlot0Count,
                perQueuePixels,
                s1,
                s2,
                s3Dropped,
                pendingBeforeClose,
                statsBeforeClose,
                statsAfterClose,
                createdDuringTransfers,
                survivingHandles: {
                    buffer: live.buffer.size,
                    texture: live.texture.size,
                    framebuffer: live.framebuffer.size,
                    program: live.program.size,
                    sync: live.sync.size
                },
                glError
            }
        }, { baseUrl, queueCount })

        return { result, warnings, errors }
    } finally {
        await page.close()
    }
}

test('WebGL2 frame export console filter ignores known Linux ReadPixels stall warning but still fails on unrelated warnings', { timeout: 60000 }, async () => {
    const page = await browser.newPage()
    const { warnings, errors } = attachConsoleCollectors(page)
    try {
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.evaluate(() => {
            console.warn('[.WebGL-0x2400154e00]GL Driver Message (OpenGL, Performance, GL_CLOSE_PATH_NV, High): GPU stall due to ReadPixels')
            console.warn('[.WebGL-0x2400154e00]GL Driver Message (OpenGL, Performance, GL_CLOSE_PATH_NV, High): GPU stall due to ReadPixels (this message will no longer repeat)')
        })
        assertNoUnexpectedWarnings(warnings)
        assert.deepEqual(errors, [])

        const unrelated = 'WebGL: ReadPixels shadow-copy discarded on reused buffer'
        await page.evaluate(msg => { console.warn(msg) }, unrelated)
        assert.deepEqual(warnings, [unrelated])
        assert.throws(() => assertNoUnexpectedWarnings(warnings), /unexpected console warnings/)
    } finally {
        await page.close()
    }
})

test('WebGL2 frame export completes repeated slot reuse for one queue without shadow-copy warnings or leaks', { timeout: 60000 }, async () => {
    const { result, warnings, errors } = await runQueueRegression(1)
    assertNoUnexpectedWarnings(warnings)
    assert.deepEqual(errors, [], `unexpected console/page errors: ${JSON.stringify(errors)}`)
    assert.equal(result.glError, 0)
    assert.equal(result.received, 4)
    assert.equal(result.reusedSlot0Count, 4, 'slot 0 frame/data storage must be reused across sequential completed reads')
    assert.equal(result.s1, true)
    assert.equal(result.s2, true)
    assert.equal(result.s3Dropped, false)
    assert.equal(result.pendingBeforeClose, true)
    assert.deepEqual(result.statsAfterClose[0], { accepted: 7, dropped: 2, completed: 6, failed: 0 })
    assert.deepEqual(result.createdDuringTransfers, { buffer: 0, texture: 0, framebuffer: 0 })
    assert.deepEqual(result.survivingHandles, { buffer: 0, texture: 0, framebuffer: 0, program: 0, sync: 0 })
})

test('WebGL2 frame export completes repeated slot reuse for two independent queues without shadow-copy warnings or leaks', { timeout: 60000 }, async () => {
    const { result, warnings, errors } = await runQueueRegression(2)
    assertNoUnexpectedWarnings(warnings)
    assert.deepEqual(errors, [], `unexpected console/page errors: ${JSON.stringify(errors)}`)
    assert.equal(result.glError, 0)
    assert.equal(result.received, 8)
    assert.equal(result.reusedSlot0Count, 8, 'slot 0 frame/data storage must be reused on both independent queues')
    assert.deepEqual(result.statsAfterClose[0], { accepted: 7, dropped: 2, completed: 6, failed: 0 })
    assert.deepEqual(result.statsAfterClose[1], { accepted: 4, dropped: 0, completed: 4, failed: 0 })
    assert.deepEqual(result.createdDuringTransfers, { buffer: 0, texture: 0, framebuffer: 0 })
    assert.deepEqual(result.survivingHandles, { buffer: 0, texture: 0, framebuffer: 0, program: 0, sync: 0 })
})
