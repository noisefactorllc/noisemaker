/**
 * WebGPUBackend Resource Lifecycle Tests
 *
 * Verifies balanced WebGPU resource cleanup across:
 * - destroy() removing the device uncapturederror listener
 * - destroy({ skipTextures: true }) destroying dummyTexture and fallback storageTextures
 * - createTexture(), createTexture3D(), and createCubeTexture() destroying replaced entries
 * - readPixels() destroying stagingBuffer on mapAsync rejection, getMappedRange throw, and success
 */

import {
    WebGPUBackend,
    countFragmentOutputs,
    extractWgslStructBody
} from '../src/runtime/backends/webgpu.js'

globalThis.GPUTextureUsage ??= {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    STORAGE_BINDING: 0x08,
    RENDER_ATTACHMENT: 0x10
}
globalThis.GPUBufferUsage ??= {
    MAP_READ: 0x01,
    COPY_SRC: 0x04,
    COPY_DST: 0x08,
    UNIFORM: 0x40,
    STORAGE: 0x80
}
globalThis.GPUMapMode ??= { READ: 0x01 }

const tests = []

function test(name, fn) {
    tests.push({ name, fn })
}

function assert(condition, message) {
    if (!condition) {
        throw new Error(message || 'Assertion failed')
    }
}

function assertEqual(actual, expected, message) {
    if (actual !== expected) {
        throw new Error(`${message || 'Assertion failed'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    }
}

function createTrackingDevice(options = {}) {
    const {
        mapAsyncImpl = async () => {},
        getMappedRangeImpl = (size) => new ArrayBuffer(size),
        createTextureImpl = null,
        createViewImpl = null,
        copyExternalImageToTextureImpl = null,
        writeTextureImpl = null
    } = options

    const listeners = new Map()
    const liveTextures = new Set()
    const liveBuffers = new Set()
    const doubleDestroys = []
    const stats = {
        texturesCreated: 0,
        texturesDestroyed: 0,
        buffersCreated: 0,
        buffersDestroyed: 0,
        unmapCalls: 0
    }
    let nextId = 1

    const device = {
        limits: {
            maxColorAttachmentBytesPerSample: 32,
            maxTextureDimension2D: 8192
        },
        queue: {
            writeTexture: (...args) => {
                if (writeTextureImpl) return writeTextureImpl(...args)
            },
            copyExternalImageToTexture: (...args) => {
                if (copyExternalImageToTextureImpl) return copyExternalImageToTextureImpl(...args)
            },
            writeBuffer: () => {},
            submit: () => {}
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set())
            listeners.get(type).add(fn)
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn)
        },
        dispatchEvent(type, event) {
            for (const fn of [...(listeners.get(type) ?? [])]) fn(event)
        },
        createSampler: (desc) => ({ id: nextId++, desc }),
        createTexture(desc) {
            if (createTextureImpl) createTextureImpl(desc)
            stats.texturesCreated++
            const tex = {
                id: nextId++,
                desc,
                createView: (...args) => (createViewImpl ? createViewImpl(tex, ...args) : { id: nextId++ }),
                destroy() {
                    stats.texturesDestroyed++
                    if (!liveTextures.has(tex)) {
                        doubleDestroys.push({ kind: 'texture', id: tex.id })
                    } else {
                        liveTextures.delete(tex)
                    }
                }
            }
            liveTextures.add(tex)
            return tex
        },
        createBuffer(desc) {
            stats.buffersCreated++
            const buf = {
                id: nextId++,
                desc,
                mapAsync: () => mapAsyncImpl(buf),
                getMappedRange: () => getMappedRangeImpl(desc.size, buf),
                unmap() {
                    stats.unmapCalls++
                },
                destroy() {
                    stats.buffersDestroyed++
                    if (!liveBuffers.has(buf)) {
                        doubleDestroys.push({ kind: 'buffer', id: buf.id })
                    } else {
                        liveBuffers.delete(buf)
                    }
                }
            }
            liveBuffers.add(buf)
            return buf
        },
        createCommandEncoder: () => ({
            copyTextureToBuffer: () => {},
            finish: () => ({})
        })
    }

    return { device, listeners, liveTextures, liveBuffers, doubleDestroys, stats }
}

test('destroy removes uncapturederror listener and frees dummyTexture and storageTextures regardless of skipTextures', async () => {
    const { device, listeners, liveTextures, doubleDestroys, stats } = createTrackingDevice()
    const backend = new WebGPUBackend(device, null)
    assertEqual(listeners.get('uncapturederror')?.size ?? 0, 1, 'listener attached on construction')

    await backend.init()
    assertEqual(liveTextures.size, 1, 'dummyTexture allocated by init')

    // Populate a fallback storage texture entry outside this.textures
    const fallbackTex = device.createTexture({ size: { width: 4, height: 4 } })
    backend.storageTextures = new Map([
        ['outputStorage_4x4', { texture: fallbackTex, view: fallbackTex.createView(), width: 4, height: 4 }]
    ])
    assertEqual(liveTextures.size, 2, 'dummyTexture + fallback storageTexture live')

    backend.destroy({ skipTextures: true })
    assertEqual(listeners.get('uncapturederror')?.size ?? 0, 0, 'uncapturederror listener removed on destroy')
    assertEqual(liveTextures.size, 0, 'dummyTexture and storageTextures destroyed despite skipTextures')
    assertEqual(backend.dummyTexture, null, 'dummyTexture reference cleared')
    assertEqual(backend.dummyTextureView, null, 'dummyTextureView reference cleared')
    assertEqual(backend.storageTextures.size, 0, 'storageTextures map cleared')
    assertEqual(doubleDestroys.length, 0, 'no double-destroy on first destroy')

    // Events after destroy must not reach the destroyed backend
    device.dispatchEvent('uncapturederror', { error: { message: 'post-destroy error' } })
    assertEqual(backend.diagnostics.records.length, 0, 'destroyed backend must not record later device errors')

    // Repeat destroy must be idempotent
    backend.destroy()
    assertEqual(stats.texturesDestroyed, 2, 'repeat destroy must not double-destroy textures')
    assertEqual(doubleDestroys.length, 0, 'no double-destroy on repeat destroy')
})

test('createTexture, createTexture3D, and createCubeTexture destroy replaced textures', async () => {
    const { device, liveTextures, doubleDestroys, stats } = createTrackingDevice()
    const backend = new WebGPUBackend(device, null)
    await backend.init()

    const t2dFirst = backend.createTexture('tex_2d', { width: 4, height: 4, format: 'rgba8' })
    const t2dSecond = backend.createTexture('tex_2d', { width: 8, height: 8, format: 'rgba8' })
    assert(!liveTextures.has(t2dFirst), 'overwritten 2D texture must be destroyed')
    assert(liveTextures.has(t2dSecond), 'replacement 2D texture must stay live')

    const t3dFirst = backend.createTexture3D('tex_3d', { width: 4, height: 4, depth: 4, format: 'rgba8' })
    const t3dSecond = backend.createTexture3D('tex_3d', { width: 8, height: 8, depth: 4, format: 'rgba8' })
    assert(!liveTextures.has(t3dFirst), 'overwritten 3D texture must be destroyed')
    assert(liveTextures.has(t3dSecond), 'replacement 3D texture must stay live')

    const cubeFirst = backend.createCubeTexture('tex_cube', { size: 4, format: 'rgba8' }).handle
    const cubeSecond = backend.createCubeTexture('tex_cube', { size: 8, format: 'rgba8' }).handle
    assert(!liveTextures.has(cubeFirst), 'overwritten cube texture must be destroyed')
    assert(liveTextures.has(cubeSecond), 'replacement cube texture must stay live')

    backend.destroy()
    assertEqual(liveTextures.size, 0, 'all textures destroyed after backend.destroy')
    assertEqual(stats.texturesDestroyed, stats.texturesCreated, 'texture create/destroy counts must match')
    assertEqual(doubleDestroys.length, 0, 'no double-destroy across overwrites and destroy')
})

test('readPixels destroys stagingBuffer on mapAsync rejection, getMappedRange failure, and success', async () => {
    // 1. mapAsync rejects: destroy called, unmap not called
    {
        const { device, liveBuffers, doubleDestroys, stats } = createTrackingDevice({
            mapAsyncImpl: async () => { throw new Error('mapAsync rejected') }
        })
        const backend = new WebGPUBackend(device, null)
        backend.createTexture('src', { width: 4, height: 4, format: 'rgba8' })
        let threw = false
        try {
            await backend.readPixels('src')
        } catch (err) {
            threw = err.message === 'mapAsync rejected'
        }
        assert(threw, 'expected mapAsync rejection')
        assertEqual(liveBuffers.size, 0, 'stagingBuffer destroyed on mapAsync rejection')
        assertEqual(stats.unmapCalls, 0, 'unmap must not run when mapAsync failed')
        assertEqual(doubleDestroys.length, 0, 'no double destroy')
        backend.destroy()
    }

    // 2. getMappedRange throws after mapAsync resolves: both unmap and destroy run
    {
        const { device, liveBuffers, doubleDestroys, stats } = createTrackingDevice({
            getMappedRangeImpl: () => { throw new Error('getMappedRange failed') }
        })
        const backend = new WebGPUBackend(device, null)
        backend.createTexture('src', { width: 4, height: 4, format: 'rgba8' })
        let threw = false
        try {
            await backend.readPixels('src')
        } catch (err) {
            threw = err.message === 'getMappedRange failed'
        }
        assert(threw, 'expected getMappedRange failure')
        assertEqual(liveBuffers.size, 0, 'stagingBuffer destroyed on getMappedRange throw')
        assertEqual(stats.unmapCalls, 1, 'mapped stagingBuffer unmapped before destroy')
        assertEqual(doubleDestroys.length, 0, 'no double destroy')
        backend.destroy()
    }

    // 3. Happy path: unmap and destroy run once and pixel buffer returns cleanly
    {
        const { device, liveBuffers, doubleDestroys, stats } = createTrackingDevice()
        const backend = new WebGPUBackend(device, null)
        backend.createTexture('src', { width: 2, height: 2, format: 'rgba8' })
        const result = await backend.readPixels('src')
        assertEqual(result.width, 2, 'width matches')
        assertEqual(result.height, 2, 'height matches')
        assertEqual(result.data.length, 16, 'RGBA8 byte length matches')
        assertEqual(liveBuffers.size, 0, 'stagingBuffer destroyed on success')
        assertEqual(stats.unmapCalls, 1, 'stagingBuffer unmapped once on success')
        assertEqual(doubleDestroys.length, 0, 'no double destroy on success')
        backend.destroy()
    }

    // 4. Missing texture error formats Symbol, null-prototype, and throwing IDs safely
    {
        const { device } = createTrackingDevice()
        const backend = new WebGPUBackend(device, null)
        for (const [bad, pattern] of [
            [Symbol('sym'), /^Texture Symbol\(sym\) not found$/],
            [Object.create(null), /^Texture \[object Object\] not found$/],
            [{ toString() { throw new Error('boom') } }, /^Texture \[object Object\] not found$/]
        ]) {
            let caught = null
            try {
                await backend.readPixels(bad)
            } catch (err) {
                caught = err
            }
            assert(caught instanceof Error, 'missing texture must throw Error')
            assert(pattern.test(caught.message), `unexpected missing texture message: ${caught.message}`)
        }
        backend.destroy()
    }
})

test('scene float uploads only reuse compatible sampled 2D textures', () => {
    const { device, liveTextures, doubleDestroys } = createTrackingDevice()
    const backend = new WebGPUBackend(device, null)
    const data = new Float32Array(16)
    const positions = 'global_m0_positions'
    const normals = 'global_m0_normals'
    const uvs = 'global_m0_uvs'
    backend.createTexture(positions, { width: 2, height: 2, format: 'rgba8' })
    backend.createTexture3D(normals, { width: 2, height: 2, depth: 2, format: 'rgba32f' })
    backend.createTexture(uvs, { width: 2, height: 2, format: 'rgba32f', usage: ['sample'] })
    backend.createCubeTexture('emitters', { size: 2, format: 'rgba32f' })
    const staging = device.createTexture({})
    backend.textures.get(positions).displayP3 = { staging }
    const upload = () => {
        backend.uploadMeshData('m0', data, data, data, 2, 2, 3)
        backend.uploadDataTexture('emitters', data, 2, 2)
    }
    upload()
    const first = new Map(backend.textures)
    for (const [id, tex] of first) {
        assertEqual(tex.gpuFormat, 'rgba32float', id)
        assert(!tex.is3D && !tex.cube, id + ' must be 2D')
        assert(tex.usage & GPUTextureUsage.COPY_DST, id + ' must accept writes')
    }
    assert(!liveTextures.has(staging), 'replacing a color texture must release its staging surface')
    upload()
    for (const [id, tex] of first) assertEqual(backend.textures.get(id), tex, id + ' should reuse storage')
    backend.destroy()
    assertEqual(liveTextures.size, 0, 'all textures released')
    assertEqual(doubleDestroys.length, 0, 'every texture destroyed once')
})

test('uploadMeshData and uploadDataTexture destroy staged textures and preserve existing entries on error', () => {
    let viewCalls = 0
    let failViewAt = 0
    let writeCalls = 0
    let failWriteAt = 0
    const { device, liveTextures, doubleDestroys } = createTrackingDevice({
        createViewImpl: (tex) => {
            viewCalls++
            if (failViewAt > 0 && viewCalls === failViewAt) {
                throw new Error(`mock createView failure #${viewCalls}`)
            }
            return { viewOf: tex.id }
        },
        writeTextureImpl: () => {
            writeCalls++
            if (failWriteAt > 0 && writeCalls === failWriteAt) {
                throw new Error(`mock writeTexture failure #${writeCalls}`)
            }
        }
    })
    const backend = new WebGPUBackend(device, null)
    const data2x2 = new Float32Array(16)
    const data4x4 = new Float32Array(64)

    // Initial uploadMeshData failing on normals createView must destroy both positions and normals textures.
    viewCalls = 0
    failViewAt = 2
    let threw = false
    try {
        backend.uploadMeshData('m0', data2x2, data2x2, data2x2, 2, 2, 3)
    } catch (err) {
        threw = /mock createView failure #2/.test(err.message)
    }
    assert(threw, 'uploadMeshData must propagate createView failure')
    assertEqual(liveTextures.size, 0, 'no mesh textures may leak after initial createView failure')
    assertEqual(backend.textures.size, 0, 'no partial mesh entries may be registered')

    // Succeed initial uploadMeshData at 2x2, then fail resize to 4x4 on uvs writeTexture.
    failViewAt = 0
    failWriteAt = 0
    backend.uploadMeshData('m0', data2x2, data2x2, data2x2, 2, 2, 3)
    const origPos = backend.textures.get('global_m0_positions').handle
    const origNorm = backend.textures.get('global_m0_normals').handle
    const origUv = backend.textures.get('global_m0_uvs').handle
    assertEqual(liveTextures.size, 3, 'three mesh textures live after initial upload')

    writeCalls = 0
    failWriteAt = 3
    threw = false
    try {
        backend.uploadMeshData('m0', data4x4, data4x4, data4x4, 4, 4, 6)
    } catch (err) {
        threw = /mock writeTexture failure #3/.test(err.message)
    }
    assert(threw, 'resize uploadMeshData must propagate writeTexture failure')
    assertEqual(liveTextures.size, 3, 'failed resize uploadMeshData must destroy all three staged textures')
    assertEqual(backend.textures.get('global_m0_positions').handle, origPos, 'existing positions texture must stay intact')
    assertEqual(backend.textures.get('global_m0_normals').handle, origNorm, 'existing normals texture must stay intact')
    assertEqual(backend.textures.get('global_m0_uvs').handle, origUv, 'existing uvs texture must stay intact')
    assert(liveTextures.has(origPos) && liveTextures.has(origNorm) && liveTextures.has(origUv), 'existing textures must remain live')

    // uploadDataTexture initial failure and resize failure (createView and writeTexture).
    failWriteAt = 0
    viewCalls = 0
    failViewAt = 1
    threw = false
    try {
        backend.uploadDataTexture('d0', data2x2, 2, 2)
    } catch (err) {
        threw = /mock createView failure #1/.test(err.message)
    }
    assert(threw, 'initial uploadDataTexture must propagate createView failure')
    assert(!backend.textures.has('d0'), 'failed initial uploadDataTexture must not register entry')
    assertEqual(liveTextures.size, 3, 'failed initial uploadDataTexture must destroy staged texture')

    failViewAt = 0
    backend.uploadDataTexture('d0', data2x2, 2, 2)
    const origData = backend.textures.get('d0').handle
    assertEqual(liveTextures.size, 4, 'data texture live after initial upload')

    writeCalls = 0
    failWriteAt = 1
    threw = false
    try {
        backend.uploadDataTexture('d0', data4x4, 4, 4)
    } catch (err) {
        threw = /mock writeTexture failure #1/.test(err.message)
    }
    assert(threw, 'resize uploadDataTexture must propagate writeTexture failure')
    assertEqual(liveTextures.size, 4, 'failed resize uploadDataTexture must destroy replacement texture')
    assertEqual(backend.textures.get('d0').handle, origData, 'existing data texture must remain registered')
    assert(liveTextures.has(origData), 'existing data texture must remain live')

    backend.destroy()
    assertEqual(liveTextures.size, 0, 'all textures destroyed on backend.destroy()')
    assertEqual(doubleDestroys.length, 0, 'no double destroys across upload error cleanup')
})

test('updateTextureFromSource and _uploadDisplayP3 destroy staged textures and preserve existing entries on error', () => {
    class FakeCanvas { constructor(w, h) { this.width = w; this.height = h } }
    const origCanvas = globalThis.HTMLCanvasElement
    const origVideo = globalThis.HTMLVideoElement
    const origImage = globalThis.HTMLImageElement
    const origBitmap = globalThis.ImageBitmap
    globalThis.HTMLCanvasElement = FakeCanvas
    globalThis.HTMLVideoElement = class FakeVideo {}
    globalThis.HTMLImageElement = class FakeImage {}
    globalThis.ImageBitmap = class FakeBitmap {}

    try {
        let createTexCalls = 0
        let failCreateTexAt = 0
        let viewCalls = 0
        let failViewAt = 0
        let failCopy = false
        const { device, liveTextures, doubleDestroys } = createTrackingDevice({
            createTextureImpl: () => {
                createTexCalls++
                if (failCreateTexAt > 0 && createTexCalls === failCreateTexAt) {
                    throw new Error(`mock createTexture failure #${createTexCalls}`)
                }
            },
            createViewImpl: (tex) => {
                viewCalls++
                if (failViewAt > 0 && viewCalls === failViewAt) {
                    throw new Error(`mock createView failure #${viewCalls}`)
                }
                return { viewOf: tex.id }
            },
            copyExternalImageToTextureImpl: () => {
                if (failCopy) throw new Error('mock copyExternalImageToTexture failure')
            }
        })
        const backend = new WebGPUBackend(device, null)

        // updateTextureFromSource: initial copy failure destroys staged texture and registers nothing.
        failCopy = true
        let threw = false
        try {
            backend.updateTextureFromSource('cam0', new FakeCanvas(2, 2))
        } catch (err) {
            threw = /mock copyExternalImageToTexture failure/.test(err.message)
        }
        assert(threw, 'initial updateTextureFromSource must propagate copy failure')
        assertEqual(liveTextures.size, 0, 'failed initial updateTextureFromSource must destroy staged texture')
        assertEqual(backend.textures.size, 0, 'failed initial updateTextureFromSource must not register entry')

        // Succeed at 2x2, then fail resize createView: old handle stays live and registered.
        failCopy = false
        backend.updateTextureFromSource('cam0', new FakeCanvas(2, 2))
        const origHandle = backend.textures.get('cam0').handle
        assertEqual(liveTextures.size, 1, 'initial external texture live')

        viewCalls = 0
        failViewAt = 1
        threw = false
        try {
            backend.updateTextureFromSource('cam0', new FakeCanvas(4, 4))
        } catch (err) {
            threw = /mock createView failure #1/.test(err.message)
        }
        assert(threw, 'resize updateTextureFromSource must propagate createView failure')
        assertEqual(liveTextures.size, 1, 'failed resize must destroy staged texture')
        assertEqual(backend.textures.get('cam0').handle, origHandle, 'existing texture must remain registered')
        assert(liveTextures.has(origHandle), 'existing texture handle must remain live')

        // _uploadDisplayP3: failure on staging createTexture destroys handle and preserves existing entry.
        failViewAt = 0
        createTexCalls = 0
        failCreateTexAt = 2
        threw = false
        try {
            backend._uploadDisplayP3('cam0', new FakeCanvas(4, 4), 4, 4, true, null)
        } catch (err) {
            threw = /mock createTexture failure #2/.test(err.message)
        }
        assert(threw, '_uploadDisplayP3 must propagate staging createTexture failure')
        assertEqual(liveTextures.size, 1, 'failed _uploadDisplayP3 staging createTexture must destroy output texture')
        assertEqual(backend.textures.get('cam0').handle, origHandle, 'existing entry must stay intact')
        assert(liveTextures.has(origHandle), 'existing handle must stay live')

        // _uploadDisplayP3: failure on staging createView destroys both handle and staging and preserves existing entry.
        failCreateTexAt = 0
        viewCalls = 0
        failViewAt = 2
        threw = false
        try {
            backend._uploadDisplayP3('cam0', new FakeCanvas(4, 4), 4, 4, true, null)
        } catch (err) {
            threw = /mock createView failure #2/.test(err.message)
        }
        assert(threw, '_uploadDisplayP3 must propagate staging createView failure')
        assertEqual(liveTextures.size, 1, 'failed _uploadDisplayP3 staging createView must destroy both staged textures')
        assertEqual(backend.textures.get('cam0').handle, origHandle, 'existing entry must stay intact')

        // _uploadDisplayP3: failure on copyExternalImageToTexture destroys both staged textures and preserves existing entry.
        failViewAt = 0
        failCopy = true
        threw = false
        try {
            backend._uploadDisplayP3('cam0', new FakeCanvas(4, 4), 4, 4, true, null)
        } catch (err) {
            threw = /mock copyExternalImageToTexture failure/.test(err.message)
        }
        assert(threw, '_uploadDisplayP3 must propagate copy failure')
        assertEqual(liveTextures.size, 1, 'failed _uploadDisplayP3 copy must destroy both staged textures')
        assertEqual(backend.textures.get('cam0').handle, origHandle, 'existing entry must stay intact')

        backend.destroy()
        assertEqual(liveTextures.size, 0, 'all textures destroyed on backend.destroy()')
        assertEqual(doubleDestroys.length, 0, 'no double destroys across updateTextureFromSource/_uploadDisplayP3 cleanup')
    } finally {
        globalThis.HTMLCanvasElement = origCanvas
        globalThis.HTMLVideoElement = origVideo
        globalThis.HTMLImageElement = origImage
        globalThis.ImageBitmap = origBitmap
    }
})

test('updateTextureFromSource uploads willReadFrequently 2D canvases via getImageData and queue.writeTexture with staged rollback on error', () => {
    class FakeCanvas { constructor(w, h) { this.width = w; this.height = h } }
    const origCanvas = globalThis.HTMLCanvasElement
    const origVideo = globalThis.HTMLVideoElement
    const origImage = globalThis.HTMLImageElement
    const origBitmap = globalThis.ImageBitmap
    globalThis.HTMLCanvasElement = FakeCanvas
    globalThis.HTMLVideoElement = class FakeVideo {}
    globalThis.HTMLImageElement = class FakeImage {}
    globalThis.ImageBitmap = class FakeBitmap {}

    try {
        const writes = []
        let copyCalls = 0
        let failWrite = false
        const { device, liveTextures, doubleDestroys } = createTrackingDevice({
            writeTextureImpl: (dest, data, layout, size) => {
                if (failWrite) throw new Error('mock writeTexture failure')
                writes.push({ texture: dest.texture, data: new Uint8Array(data), layout, size })
            },
            copyExternalImageToTextureImpl: () => {
                copyCalls++
            }
        })
        const backend = new WebGPUBackend(device, null)
        const canvas = new FakeCanvas(2, 2)
        // Row 0 = red/green, Row 1 = blue/white
        const rawPixels = new Uint8Array([
            255, 0, 0, 255,   0, 255, 0, 255,
            0, 0, 255, 255,   255, 255, 255, 128
        ])
        let getImageDataCalls = 0
        const context2d = {
            canvas,
            getContextAttributes: () => ({ willReadFrequently: true }),
            getImageData: (x, y, w, h) => {
                getImageDataCalls++
                assertEqual(x, 0, 'getImageData x')
                assertEqual(y, 0, 'getImageData y')
                assertEqual(w, 2, 'getImageData width')
                assertEqual(h, 2, 'getImageData height')
                return { data: rawPixels }
            }
        }

        // flipY=true uploads row 1 first, row 0 second, via queue.writeTexture (not copyExternalImageToTexture).
        backend.updateTextureFromSource('overlay0', canvas, { flipY: true, context2d })
        assertEqual(getImageDataCalls, 1, 'willReadFrequently must read pixels via getImageData')
        assertEqual(copyCalls, 0, 'willReadFrequently must not use copyExternalImageToTexture')
        assertEqual(writes.length, 1, 'willReadFrequently must upload via queue.writeTexture')
        const installed = backend.textures.get('overlay0').handle
        assertEqual(writes[0].texture, installed, 'queue.writeTexture must target the installed texture handle')
        assertEqual(writes[0].data[0], 0, 'flipped row 0 pixel 0 R (was row 1 blue)')
        assertEqual(writes[0].data[2], 255, 'flipped row 0 pixel 0 B (was row 1 blue)')
        assertEqual(writes[0].data[8], 255, 'flipped row 1 pixel 0 R (was row 0 red)')

        // Resize failure on queue.writeTexture destroys staged replacement and preserves existing texture.
        const resizedCanvas = new FakeCanvas(4, 4)
        const resizedCtx = {
            canvas: resizedCanvas,
            getContextAttributes: () => ({ willReadFrequently: true }),
            getImageData: () => ({ data: new Uint8Array(4 * 4 * 4) })
        }
        failWrite = true
        let threw = false
        try {
            backend.updateTextureFromSource('overlay0', resizedCanvas, { flipY: true, context2d: resizedCtx })
        } catch (err) {
            threw = /mock writeTexture failure/.test(err.message)
        }
        assert(threw, 'failed willReadFrequently resize must propagate writeTexture failure')
        assertEqual(liveTextures.size, 1, 'failed willReadFrequently resize must destroy staged texture')
        assertEqual(backend.textures.get('overlay0').handle, installed, 'existing overlay texture must stay registered')
        assert(liveTextures.has(installed), 'existing overlay texture must remain live')

        backend.destroy()
        assertEqual(liveTextures.size, 0, 'all textures destroyed on backend.destroy()')
        assertEqual(doubleDestroys.length, 0, 'no double destroys on willReadFrequently upload path')
    } finally {
        globalThis.HTMLCanvasElement = origCanvas
        globalThis.HTMLVideoElement = origVideo
        globalThis.HTMLImageElement = origImage
        globalThis.ImageBitmap = origBitmap
    }
})

test('present/_encodeCanvasCopy, retireDepthTexture, endFrame, and createStorageTextureView clean up on error', async () => {
    // 1. _encodeCanvasCopy failure in copyTextureToBuffer destroys buffer and rejects spliced requests.
    {
        const { device, liveBuffers, doubleDestroys } = createTrackingDevice()
        device.limits = { maxBufferSize: 1024 * 1024 }
        const backend = new WebGPUBackend(device, null)
        backend.canvasFormat = 'rgba8unorm'
        let rejectedErr = null
        backend._canvasCopyRequests = [{ resolve: () => {}, reject: err => { rejectedErr = err } }]
        let threw = false
        try {
            backend._encodeCanvasCopy(
                { copyTextureToBuffer: () => { throw new Error('mock copyTextureToBuffer failure') } },
                { width: 4, height: 4 }
            )
        } catch (err) {
            threw = /mock copyTextureToBuffer failure/.test(err.message)
        }
        assert(threw, '_encodeCanvasCopy must propagate copyTextureToBuffer failure')
        assertEqual(liveBuffers.size, 0, '_encodeCanvasCopy must destroy staged buffer on error')
        assert(rejectedErr && /mock copyTextureToBuffer failure/.test(rejectedErr.message), '_encodeCanvasCopy must reject spliced requests on error')
        assertEqual(doubleDestroys.length, 0, 'no double destroy in _encodeCanvasCopy')
        backend.destroy()
    }

    // 2. present() failure in queue.submit destroys canvas-copy buffer and rejects spliced requests.
    {
        const { device, liveBuffers, doubleDestroys } = createTrackingDevice()
        device.limits = { maxBufferSize: 1024 * 1024 }
        device.createCommandEncoder = () => ({
            beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }),
            copyTextureToBuffer() {},
            finish: () => ({ id: 'cmd-present' })
        })
        device.queue.submit = () => { throw new Error('mock present submit failure') }
        const backend = new WebGPUBackend(device, null)
        backend.colorOutput = 'display-p3'
        backend.canvasFormat = 'rgba8unorm'
        backend.context = { getCurrentTexture: () => ({ width: 4, height: 4, createView: () => ({}) }) }
        backend.textures.set('out', { width: 4, height: 4, view: {} })
        backend.getBlitPipeline = () => ({})
        backend.createBlitBindGroup = () => ({})
        let rejectedErr = null
        backend._canvasCopyRequests = [{ resolve: () => {}, reject: err => { rejectedErr = err } }]
        let threw = false
        try {
            backend.present('out')
        } catch (err) {
            threw = /mock present submit failure/.test(err.message)
        }
        assert(threw, 'present must propagate submit failure')
        assertEqual(liveBuffers.size, 0, 'present must destroy canvas-copy buffer on submit failure')
        assert(rejectedErr && /mock present submit failure/.test(rejectedErr.message), 'present must reject spliced canvas-copy requests on submit failure')
        assertEqual(doubleDestroys.length, 0, 'no double destroy in present')
        backend.textures.clear()
        backend.destroy()
    }

    // 3. retireDepthTexture handles onSubmittedWorkDone rejection without unhandledRejection or texture leak.
    {
        let unhandled = false
        const onUnhandled = () => { unhandled = true }
        process.on('unhandledRejection', onUnhandled)
        try {
            const { device, liveTextures, doubleDestroys } = createTrackingDevice()
            device.queue.onSubmittedWorkDone = () => Promise.reject(new Error('mock device lost'))
            const backend = new WebGPUBackend(device, null)
            const depthTex = device.createTexture({ size: { width: 4, height: 4 }, format: 'depth24plus', usage: 1 })
            backend.retireDepthTexture(depthTex)
            await new Promise(resolve => setTimeout(resolve, 10))
            assertEqual(unhandled, false, 'retireDepthTexture must not cause unhandledRejection')
            assertEqual(liveTextures.size, 0, 'retireDepthTexture must destroy depth texture on rejection')
            assertEqual(backend._retiredDepthTextures.length, 0, 'retireDepthTexture must remove texture from pending list on rejection')
            assertEqual(doubleDestroys.length, 0, 'no double destroy in retireDepthTexture')
            backend.destroy()
        } finally {
            process.off('unhandledRejection', onUnhandled)
        }
    }

    // 4. endFrame clears commandEncoder when submit throws and tracks pending retiredStorageBuffers through destroy().
    {
        const { device, liveBuffers, doubleDestroys } = createTrackingDevice()
        const backend = new WebGPUBackend(device, null)
        backend.commandEncoder = { finish: () => ({ id: 'cmd-ef' }) }
        backend.queue.submit = () => { throw new Error('mock endFrame submit failure') }
        let threw = false
        try {
            backend.endFrame()
        } catch (err) {
            threw = /mock endFrame submit failure/.test(err.message)
        }
        assert(threw, 'endFrame must propagate submit failure')
        assertEqual(backend.commandEncoder, null, 'endFrame must clear consumed commandEncoder even if submit throws')

        let settleWorkDone
        backend.queue.submit = () => {}
        backend.queue.onSubmittedWorkDone = () => new Promise(resolve => { settleWorkDone = resolve })
        const retiredBuf = device.createBuffer({ size: 64, usage: 1 })
        backend.retiredStorageBuffers.push(retiredBuf)
        backend.commandEncoder = { finish: () => ({ id: 'cmd-ef2' }) }
        backend.endFrame()
        assertEqual(liveBuffers.size, 1, 'retired buffer waits for onSubmittedWorkDone while backend is live')
        backend.destroy()
        assertEqual(liveBuffers.size, 0, 'destroy() must immediately destroy pending retiredStorageBuffers')
        settleWorkDone()
        await new Promise(resolve => setTimeout(resolve, 10))
        assertEqual(doubleDestroys.length, 0, 'late onSubmittedWorkDone after destroy() must not double-destroy retired buffers')
    }

    // 5. createStorageTextureView fallback destroys GPUTexture when createView throws.
    {
        const { device, liveTextures, doubleDestroys } = createTrackingDevice({
            createViewImpl: () => { throw new Error('mock storage createView failure') }
        })
        const backend = new WebGPUBackend(device, null)
        let threw = false
        try {
            backend.createStorageTextureView({ name: 'output_texture' }, {}, { screenWidth: 4, screenHeight: 4 })
        } catch (err) {
            threw = /mock storage createView failure/.test(err.message)
        }
        assert(threw, 'createStorageTextureView must propagate createView failure')
        assertEqual(liveTextures.size, 0, 'createStorageTextureView must destroy fallback texture on createView failure')
        assert(!backend.storageTextures?.size, 'createStorageTextureView must not cache failed fallback texture')
        assertEqual(doubleDestroys.length, 0, 'no double destroy in createStorageTextureView')
        backend.destroy()
    }
})

test('throwing texture metadata leaves the original allocation intact without leaking a replacement', () => {
    const { device, liveTextures, doubleDestroys } = createTrackingDevice()
    const backend = new WebGPUBackend(device, null)
    const spec = { width: 4, height: 4, depth: 4, format: 'rgba8' }
    for (const [method, field] of [['createTexture', 'persistent'], ['createTexture3D', 'filter']]) {
        const original = backend[method]('target', spec)
        const failure = new Error(field)
        let caught
        try {
            backend[method]('target', { ...spec, get [field]() { throw failure } })
        } catch (error) {
            caught = error
        }
        assertEqual(caught, failure, method + ' must propagate the metadata error')
        assertEqual(backend.textures.get('target').handle, original, method + ' must keep the original entry')
        assert(liveTextures.has(original), method + ' must keep the original handle live')
        assertEqual(liveTextures.size, 1, method + ' must not leak a replacement texture')
        backend.destroyTexture('target')
    }
    backend.destroy()
    assertEqual(liveTextures.size, 0, 'all textures released')
    assertEqual(doubleDestroys.length, 0, 'no duplicate texture cleanup')
})

test('createTexture, createTexture3D, and createCubeTexture destroy textures when createView throws', () => {
    let viewCalls = 0
    let failViewAt = 0
    const { device, liveTextures, doubleDestroys } = createTrackingDevice({
        createViewImpl: (tex) => {
            viewCalls++
            if (failViewAt > 0 && viewCalls === failViewAt) {
                throw new Error(`mock createView failure #${viewCalls}`)
            }
            return { viewOf: tex.id }
        }
    })
    const backend = new WebGPUBackend(device, null)

    // 1. createTexture (mipmapped): fail on 2nd createView (mip level 0) -> destroy texture, preserve nothing broken.
    viewCalls = 0
    failViewAt = 2
    let threw = false
    try {
        backend.createTexture('t2d', { width: 4, height: 4, mipmaps: true, format: 'rgba8' })
    } catch (err) {
        threw = /mock createView failure #2/.test(err.message)
    }
    assert(threw, 'createTexture must propagate createView failure')
    assertEqual(liveTextures.size, 0, 'failed createTexture must destroy staged texture')
    assert(!backend.textures.has('t2d'), 'failed createTexture must not register entry')

    // Succeed initial createTexture, then fail replacement createView: old texture stays intact.
    failViewAt = 0
    const orig2d = backend.createTexture('t2d', { width: 4, height: 4, format: 'rgba8' })
    viewCalls = 0
    failViewAt = 1
    threw = false
    try {
        backend.createTexture('t2d', { width: 8, height: 8, format: 'rgba8' })
    } catch (err) {
        threw = /mock createView failure #1/.test(err.message)
    }
    assert(threw, 'replacement createTexture must propagate createView failure')
    assertEqual(liveTextures.size, 1, 'failed replacement createTexture must destroy staged texture')
    assertEqual(backend.textures.get('t2d').handle, orig2d, 'prior 2D texture must remain registered')
    assert(liveTextures.has(orig2d), 'prior 2D texture must remain live')

    // 2. createTexture3D: fail createView -> destroy 3D texture, do not register.
    viewCalls = 0
    failViewAt = 1
    threw = false
    try {
        backend.createTexture3D('vol0', { width: 4, height: 4, depth: 4, format: 'rgba8' })
    } catch (err) {
        threw = /mock createView failure #1/.test(err.message)
    }
    assert(threw, 'createTexture3D must propagate createView failure')
    assertEqual(liveTextures.size, 1, 'failed createTexture3D must destroy staged texture')
    assert(!backend.textures.has('vol0'), 'failed createTexture3D must not register entry')

    // 3. createCubeTexture: fail on 3rd createView (face view) -> destroy cube texture, do not register.
    viewCalls = 0
    failViewAt = 3
    threw = false
    try {
        backend.createCubeTexture('cube0', { size: 4, usage: ['render'] })
    } catch (err) {
        threw = /mock createView failure #3/.test(err.message)
    }
    assert(threw, 'createCubeTexture must propagate face createView failure')
    assertEqual(liveTextures.size, 1, 'failed createCubeTexture must destroy staged cube texture')
    assert(!backend.textures.has('cube0'), 'failed createCubeTexture must not register entry')

    backend.destroy()
    assertEqual(liveTextures.size, 0, 'all textures destroyed on backend.destroy()')
    assertEqual(doubleDestroys.length, 0, 'no double destroys across createView error cleanup')
})

test('copyTextureScaled destroys dimsBuffer when writeBuffer, createBindGroup, or submit throws', () => {
    for (const stage of ['writeBuffer', 'createBindGroup', 'submit']) {
        const { device, liveBuffers, liveTextures, doubleDestroys } = createTrackingDevice()
        device.createShaderModule = () => ({ id: 'resample-mod' })
        device.createRenderPipeline = () => ({ getBindGroupLayout: () => ({ id: 'layout-0' }) })
        device.createBindGroup = () => {
            if (stage === 'createBindGroup') throw new Error('mock createBindGroup failure')
            return { id: 'bg-0' }
        }
        const origWriteBuffer = device.queue.writeBuffer
        device.queue.writeBuffer = (...args) => {
            if (stage === 'writeBuffer') throw new Error('mock writeBuffer failure')
            if (origWriteBuffer) origWriteBuffer(...args)
        }
        const origSubmit = device.queue.submit
        device.queue.submit = (...args) => {
            if (stage === 'submit') throw new Error('mock submit failure')
            if (origSubmit) origSubmit(...args)
        }
        device.createCommandEncoder = () => ({
            beginRenderPass: () => ({
                setPipeline() {},
                setBindGroup() {},
                draw() {},
                end() {}
            }),
            finish: () => ({ id: 'cmd-0' })
        })

        const backend = new WebGPUBackend(device, null)
        backend.createTexture('src', { width: 4, height: 4, format: 'rgba8' })
        backend.createTexture('dst', { width: 8, height: 8, format: 'rgba8' })

        let threw = false
        try {
            backend.copyTextureScaled('src', 'dst')
        } catch (err) {
            threw = new RegExp(`mock ${stage} failure`).test(err.message)
        }
        assert(threw, `copyTextureScaled must propagate ${stage} failure`)
        assertEqual(liveBuffers.size, 0, `copyTextureScaled must destroy dimsBuffer on ${stage} failure`)
        backend.destroy()
        assertEqual(liveTextures.size, 0, `all textures destroyed after ${stage} failure`)
        assertEqual(doubleDestroys.length, 0, `no double destroys after ${stage} failure`)
    }
})

test('executeRenderPass normalizes shorthand output format and honors pass.clear === false on 3D depthLoadOp', async () => {
    const prevUsage = globalThis.GPUTextureUsage
    globalThis.GPUTextureUsage = {
        COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16
    }
    try {
        const descriptors = []
        const pipelineDescriptors = []
        const device = {
            addEventListener() {},
            createTexture(desc) { return { desc, createView() { return {} }, destroy() {} } },
            createRenderPipeline(desc) { pipelineDescriptors.push(desc); return {} },
            createShaderModule() { return {} },
            queue: { submit() {}, onSubmittedWorkDone: () => Promise.resolve() }
        }
        const backend = new WebGPUBackend(device, null)
        backend.commandEncoder = {
            beginRenderPass(desc) {
                descriptors.push(desc)
                return { setPipeline() {}, setBindGroup() {}, setViewport() {}, draw() {}, end() {} }
            }
        }
        backend.createBindGroup = () => ({})
        backend.textures.set('meshTarget', {
            handle: {}, view: {}, width: 64, height: 64, format: 'rgba16f'
        })

        const program = { module: {}, pipelineCache: new Map(), outputFormat: 'rgba16float' }

        // 1. Omitted clear defaults depthLoadOp to 'clear' and normalizes shorthand format 'rgba16f' -> 'rgba16float'
        backend.executeRenderPass(
            { id: 'mesh_batch_1', drawMode: 'triangles', count: 3, outputs: { color: 'meshTarget' } },
            program,
            {}
        )
        assertEqual(descriptors[0].depthStencilAttachment.depthLoadOp, 'clear', 'omitted pass.clear must clear depth')
        assertEqual(pipelineDescriptors[0].fragment.targets[0].format, 'rgba16float', 'shorthand outputTex.format must normalize via resolveFormat')

        // 2. Explicit clear: true clears depth
        backend.executeRenderPass(
            { id: 'mesh_batch_clear', drawMode: 'triangles', count: 3, clear: true, outputs: { color: 'meshTarget' } },
            program,
            {}
        )
        assertEqual(descriptors[1].depthStencilAttachment.depthLoadOp, 'clear', 'pass.clear === true must clear depth')

        // 3. Explicit clear: false preserves accumulated depth with depthLoadOp: 'load'
        backend.executeRenderPass(
            { id: 'mesh_batch_2', drawMode: 'triangles', count: 3, clear: false, outputs: { color: 'meshTarget' } },
            program,
            {}
        )
        assertEqual(descriptors[2].depthStencilAttachment.depthLoadOp, 'load', 'pass.clear === false must preserve depth with load')

        // 4. Non-3D pass also normalizes shorthand format without gpuFormat
        const program2d = { module: {}, pipelineCache: new Map(), outputFormat: 'rgba8' }
        backend.textures.set('plainTarget', {
            handle: {}, view: {}, width: 64, height: 64, format: 'rgba8'
        })
        backend.executeRenderPass(
            { id: 'pass_2d', outputs: { color: 'plainTarget' } },
            program2d,
            {}
        )
        assertEqual(pipelineDescriptors[1].fragment.targets[0].format, 'rgba8unorm', '2D pass shorthand format must normalize via resolveFormat')
    } finally {
        if (prevUsage === undefined) delete globalThis.GPUTextureUsage
        else globalThis.GPUTextureUsage = prevUsage
    }
})

test('copyTexture falls back to copyTextureScaled on format/usage mismatch and copies full 3D depth', async () => {
    const prevUsage = globalThis.GPUTextureUsage
    globalThis.GPUTextureUsage = {
        COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16
    }
    try {
        const copyCalls = []
        const resampleCalls = []
        const device = {
            addEventListener() {},
            createTexture(desc) { return { desc, createView() { return {} }, destroy() {} } },
            createCommandEncoder() {
                return {
                    copyTextureToTexture(src, dst, size) {
                        copyCalls.push({ srcFmt: src.texture.desc.format, dstFmt: dst.texture.desc.format, size })
                    },
                    finish() { return {} }
                }
            },
            queue: { submit() {}, writeTexture() {} }
        }
        const backend = new WebGPUBackend(device, null)
        backend.copyTextureScaled = (src, dst) => resampleCalls.push([src, dst])

        // 1. Matching 2D size, format, and COPY_SRC/COPY_DST uses direct copyTextureToTexture
        backend.createTexture('a2d', { width: 64, height: 64, format: 'rgba16f' })
        backend.createTexture('b2d', { width: 64, height: 64, format: 'rgba16f' })
        backend.copyTexture('a2d', 'b2d')
        assertEqual(copyCalls.length, 1, 'compatible 2D copy must use direct copyTextureToTexture')
        assertEqual(JSON.stringify(copyCalls[0].size), '[64,64,1]', '2D direct copy extent must be [w, h, 1]')
        assertEqual(resampleCalls.length, 0, 'compatible 2D copy must not resample')

        // 2. Same-size 2D format mismatch routes to copyTextureScaled
        backend.createTexture('src8', { width: 64, height: 64, format: 'rgba8' })
        backend.createTexture('dst16', { width: 64, height: 64, format: 'rgba16f' })
        backend.copyTexture('src8', 'dst16')
        assertEqual(copyCalls.length, 1, 'format mismatch must not call copyTextureToTexture')
        assertEqual(JSON.stringify(resampleCalls[0]), '["src8","dst16"]', 'format mismatch must route to copyTextureScaled')

        // 3. Same-size, same-format 2D source lacking COPY_SRC routes to copyTextureScaled
        backend.createTexture('noCopySrc', { width: 64, height: 64, format: 'rgba16f', usage: ['render', 'sample'] })
        backend.copyTexture('noCopySrc', 'dst16')
        assertEqual(copyCalls.length, 1, 'missing COPY_SRC must not call copyTextureToTexture')
        assertEqual(JSON.stringify(resampleCalls[1]), '["noCopySrc","dst16"]', 'missing COPY_SRC must route to copyTextureScaled')

        // 4. Same-size, same-format 2D destination lacking COPY_DST routes to copyTextureScaled
        backend.createTexture('noCopyDst', { width: 64, height: 64, format: 'rgba16f', usage: ['render', 'sample'] })
        backend.copyTexture('a2d', 'noCopyDst')
        assertEqual(copyCalls.length, 1, 'missing COPY_DST must not call copyTextureToTexture')
        assertEqual(JSON.stringify(resampleCalls[2]), '["a2d","noCopyDst"]', 'missing COPY_DST must route to copyTextureScaled')

        // 5. Data texture uploaded without COPY_SRC routes to copyTextureScaled
        backend.uploadDataTexture('dataSrc', new Float32Array(64 * 64 * 4), 64, 64)
        backend.createTexture('dst32', { width: 64, height: 64, format: 'rgba32f' })
        backend.copyTexture('dataSrc', 'dst32')
        assertEqual(copyCalls.length, 1, 'uploadDataTexture without COPY_SRC must not call copyTextureToTexture')
        assertEqual(JSON.stringify(resampleCalls[3]), '["dataSrc","dst32"]', 'uploadDataTexture must route to copyTextureScaled')

        // 6. Matching 3D textures copy full depth extent
        backend.createTexture3D('volA', { width: 16, height: 16, depth: 16, format: 'rgba16f' })
        backend.createTexture3D('volB', { width: 16, height: 16, depth: 16, format: 'rgba16f' })
        backend.copyTexture('volA', 'volB')
        assertEqual(copyCalls.length, 2, 'matching 3D textures must use direct copyTextureToTexture')
        assertEqual(JSON.stringify(copyCalls[1].size), '[16,16,16]', '3D copy extent must include full depth')

        // 7. Mismatched 3D depth or format skips invalid copyTextureToTexture without calling 2D copyTextureScaled
        backend.createTexture3D('volSmall', { width: 16, height: 16, depth: 8, format: 'rgba16f' })
        backend.copyTexture('volA', 'volSmall')
        assertEqual(copyCalls.length, 2, 'depth-mismatched 3D copy must not call copyTextureToTexture')
        assertEqual(resampleCalls.length, 4, 'mismatched 3D copy must not call 2D copyTextureScaled')
    } finally {
        if (prevUsage === undefined) delete globalThis.GPUTextureUsage
        else globalThis.GPUTextureUsage = prevUsage
    }
})

test('resolveFormat ignores Object.prototype keys and never returns functions or prototypes (GAP-231)', () => {
    const { device } = createTrackingDevice()
    const backend = new WebGPUBackend(device, null)

    for (const key of ['toString', 'constructor', 'valueOf', '__proto__']) {
        const resolved = backend.resolveFormat(key)
        assertEqual(typeof resolved, 'string', `resolveFormat('${key}') must return a string, not ${typeof resolved}`)
        assertEqual(resolved, key, `resolveFormat('${key}') passes through unknown string without prototype lookup`)
    }

    assertEqual(backend.resolveFormat('rgba8'), 'rgba8unorm', 'known shorthand format maps cleanly')
    assertEqual(backend.resolveFormat('rgba16f'), 'rgba16float', 'known float format maps cleanly')
    assertEqual(backend.resolveFormat('bgra8unorm'), 'bgra8unorm', 'known native format passes through')
    assertEqual(backend.resolveFormat(undefined), 'rgba8unorm', 'undefined defaults to rgba8unorm')
    assertEqual(backend.resolveFormat(null), 'rgba8unorm', 'null defaults to rgba8unorm')
    backend.destroy()
})

test('resolveMRTRenderPipeline separates omitted/none cullMode from back/front in cache key (GAP-278)', () => {
    const createdCullModes = []
    const { device } = createTrackingDevice()
    device.createRenderPipeline = (desc) => {
        createdCullModes.push(desc.primitive.cullMode)
        return { desc }
    }
    const backend = new WebGPUBackend(device, null)
    const prog = { pipelineCache: new Map(), vertexModule: {}, fragmentModule: {} }

    const pDefault = backend.resolveMRTRenderPipeline(prog, { formats: ['rgba16float'] })
    const pNone = backend.resolveMRTRenderPipeline(prog, { formats: ['rgba16float'], cullMode: 'none' })
    const pBack = backend.resolveMRTRenderPipeline(prog, { formats: ['rgba16float'], cullMode: 'back' })
    const pBack2 = backend.resolveMRTRenderPipeline(prog, { formats: ['rgba16float'], cullMode: 'back' })
    const pFront = backend.resolveMRTRenderPipeline(prog, { formats: ['rgba16float'], cullMode: 'front' })

    assert(pDefault === pNone, 'omitted cullMode and explicit none share the same unculled MRT pipeline')
    assert(pDefault !== pBack, 'omitted cullMode must never collide with cullMode: back in MRT cache')
    assert(pBack === pBack2, 'repeated cullMode: back reuses its cached MRT pipeline')
    assert(pFront !== pBack && pFront !== pDefault, 'cullMode: front uses its own cached MRT pipeline')
    assertEqual(JSON.stringify(createdCullModes), '["none","back","front"]', 'created MRT pipelines must match requested cull modes')
    backend.destroy()
})

test('compileProgram and compileRenderProgram classify comment-stripped entry points and guard null specs (GAP-278)', async () => {
    const { device } = createTrackingDevice()
    const backend = new WebGPUBackend(device, null)
    const routed = []
    backend.compileComputeProgram = async (id, _src, spec) => {
        routed.push(['compute', id, spec.computeEntryPoint])
        return { kind: 'compute', id }
    }
    backend.compileRenderProgram = async (id, _src, spec) => {
        routed.push(['render', id, spec.fragmentEntryPoint])
        return { kind: 'render', id }
    }

    await backend.compileProgram('comp_line_comment', {
        wgsl: '// replaces @fragment pass\n@compute @workgroup_size(8, 8) fn cs_main() {}'
    })
    await backend.compileProgram('comp_block_comment', {
        wgsl: '/* @fragment fn fake() {} */\n@compute@workgroup_size(8,8) fn main() {}'
    })
    await backend.compileProgram('frag_with_compute_comment', {
        wgsl: '// not @compute\n@fragment fn fs_main() -> @location(0) vec4f { return vec4f(1.0); }'
    })

    assertEqual(
        JSON.stringify(routed),
        '[["compute","comp_line_comment","cs_main"],["compute","comp_block_comment","main"],["render","frag_with_compute_comment","fs_main"]]',
        'compileProgram must route using comment-stripped entry points including spaceless @compute@workgroup_size'
    )

    for (const badSpec of [null, undefined, 'not-an-object', 42]) {
        let caught = null
        try {
            await backend.compileProgram('missing_spec', badSpec)
        } catch (err) {
            caught = err
        }
        assert(caught !== null, `compileProgram('missing_spec', ${String(badSpec)}) must throw`)
        assertEqual(caught.code, 'ERR_NO_WGSL_SOURCE', `compileProgram must throw ERR_NO_WGSL_SOURCE for ${String(badSpec)}`)
    }
    backend.destroy()

    let usedDefaultVertex = false
    const { device: renderDevice } = createTrackingDevice()
    renderDevice.createShaderModule = ({ code }) => ({
        code,
        async getCompilationInfo() { return { messages: [] } }
    })
    renderDevice.createRenderPipelineAsync = async (desc) => ({ desc })
    const renderBackend = new WebGPUBackend(renderDevice, null)
    const defaultVert = { isDefault: true }
    renderBackend.getDefaultVertexModule = () => {
        usedDefaultVertex = true
        return defaultVert
    }

    const fragWithVertexComment = await renderBackend.compileRenderProgram(
        'frag_comment_vertex',
        '// no @vertex needed\n/* @vertex fn fake() {} */\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
        {}
    )
    assert(usedDefaultVertex, 'fragment shader mentioning @vertex only in comments must use defaultVertexModule')
    assert(fragWithVertexComment.vertexModule === defaultVert, 'comment-only @vertex must bind defaultVertexModule')
    assert(fragWithVertexComment.vertexModule !== fragWithVertexComment.fragmentModule, 'comment-only @vertex must not self-bind fragmentModule')

    usedDefaultVertex = false
    const combinedProg = await renderBackend.compileRenderProgram(
        'combined_shader',
        '@vertex fn vs_main() -> @builtin(position) vec4f { return vec4f(0.0); }\n@fragment fn fs_main() -> @location(0) vec4f { return vec4f(1.0); }',
        { vertexEntryPoint: 'vs_main', fragmentEntryPoint: 'fs_main' }
    )
    assert(!usedDefaultVertex, 'combined shader with real @vertex entry point must not use defaultVertexModule')
    assert(combinedProg.vertexModule === combinedProg.fragmentModule, 'combined shader must bind mainModule as vertexModule')
    renderBackend.destroy()
})

test('countFragmentOutputs handles attributes between @fragment and fn and escapes regex metacharacters (GAP-278)', () => {
    const mrtWgsl = `
        struct Out {
            @location(0) a: vec4f,
            @location(1) b: vec4f,
            @location(2) c: vec4f,
            @location(3) d: vec4f,
        }
        @fragment @diagnostic(off, derivative_uniformity) fn main() -> Out {
            var o: Out;
            return o;
        }
    `
    assertEqual(countFragmentOutputs(mrtWgsl, 'main'), 4, 'attributed @fragment MRT entry point must report 4 outputs')

    const inlineAttrWgsl = `
        @fragment
        @diagnostic(off, derivative_uniformity)
        fn fs_single(@location(0) uv: vec2f) -> @location(0) vec4f {
            return vec4f(uv, 0.0, 1.0);
        }
    `
    assertEqual(countFragmentOutputs(inlineAttrWgsl, 'fs_single'), 1, 'attributed inline @fragment entry point reports 1 output')

    assertEqual(extractWgslStructBody('struct A { x: f32 }', 'A('), null, 'extractWgslStructBody must not throw on regex metacharacters')
    assertEqual(extractWgslStructBody('struct A { x: f32 }', 'A[0]+$'), null, 'extractWgslStructBody escapes bracket/quantifier metacharacters')
    assertEqual(countFragmentOutputs(mrtWgsl, 'main('), 1, 'countFragmentOutputs must not throw on regex metacharacters in entryPoint')
    assertEqual(countFragmentOutputs(mrtWgsl, 'main[0]'), 1, 'countFragmentOutputs returns 1 safely for non-matching metacharacter name')
})

test('getBlitPipeline does not poison _blitPipelineColorOutput cache key on pipeline creation error (GAP-279)', () => {
    let calls = 0
    const srgbPipe = { id: 'srgb_pipe' }
    const p3Pipe = { id: 'p3_pipe' }
    const { device } = createTrackingDevice()
    device.createShaderModule = () => ({})
    device.createRenderPipeline = () => {
        calls++
        if (calls === 1) return srgbPipe
        if (calls === 2) throw new Error('p3 pipeline failed')
        return p3Pipe
    }
    const backend = new WebGPUBackend(device, null)

    assert(backend.getBlitPipeline() === srgbPipe, 'initial srgb blit pipeline succeeds')
    assertEqual(backend._blitPipelineColorOutput, 'srgb', 'initial colorOutput key recorded')

    backend.colorOutput = 'display-p3'
    let threw = false
    try {
        backend.getBlitPipeline()
    } catch (err) {
        threw = err.message === 'p3 pipeline failed'
    }
    assert(threw, 'createRenderPipeline failure must propagate')
    assertEqual(backend._blitPipelineColorOutput, 'srgb', '_blitPipelineColorOutput must not advance to display-p3 on error')

    const retried = backend.getBlitPipeline()
    assert(retried === p3Pipe, 'subsequent getBlitPipeline must retry and build display-p3 pipeline instead of returning stale srgb pipeline')
    assertEqual(backend._blitPipelineColorOutput, 'display-p3', 'successful retry records display-p3 cache key')
    backend.destroy()
})

test('copyBufferToTexture destroys paramsBuffer when setup or encoding throws before tracking (GAP-279)', () => {
    const failureStages = ['writeBuffer', 'createPipeline', 'createBindGroup', 'beginRenderPass']
    for (const stage of failureStages) {
        const { device, liveBuffers, doubleDestroys } = createTrackingDevice()
        device.queue.writeBuffer = () => {
            if (stage === 'writeBuffer') throw new Error('writeBuffer failed')
        }
        device.createShaderModule = () => ({})
        device.createRenderPipeline = () => {
            if (stage === 'createPipeline') throw new Error('createPipeline failed')
            return { getBindGroupLayout: () => ({}) }
        }
        device.createBindGroup = () => {
            if (stage === 'createBindGroup') throw new Error('createBindGroup failed')
            return {}
        }
        const backend = new WebGPUBackend(device, null)
        backend.queue = device.queue
        backend.commandEncoder = {
            beginRenderPass() {
                if (stage === 'beginRenderPass') throw new Error('beginRenderPass failed')
                return { setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }
            }
        }
        backend.storageBuffers.set('output_buffer', { destroy() {} })
        backend.createTexture('out', { width: 4, height: 4, format: 'rgba8' })

        let threw = false
        try {
            backend.copyBufferToTexture({ screenWidth: 4, screenHeight: 4 }, 'out')
        } catch (err) {
            threw = err.message === `${stage} failed`
        }
        assert(threw, `copyBufferToTexture must rethrow error from ${stage}`)
        assertEqual(backend.activeUniformBuffers.length, 0, `${stage} failure must not track destroyed paramsBuffer`)
        assertEqual(liveBuffers.size, 0, `${stage} failure must destroy paramsBuffer with zero leaks`)
        assertEqual(doubleDestroys.length, 0, `${stage} failure must not double-destroy paramsBuffer`)
        backend.destroy()
    }
})

test('WGSL type/uniform lookups isolate Object.prototype, packUniformsWithLayout guards null, and present normalizes null options (GAP-279)', () => {
    const { device } = createTrackingDevice()
    const backend = new WebGPUBackend(device, null)

    const toStringSize = backend.computeWgslTypeSize('toString')
    assertEqual(toStringSize.size, 0, 'computeWgslTypeSize(toString) must return unknown-type size 0')
    assertEqual(toStringSize.align, 4, 'computeWgslTypeSize(toString) must return unknown-type align 4')
    assertEqual(backend.computeWgslStructSize('a: toString'), 0, 'computeWgslStructSize must not return NaN on prototype type name')
    assertEqual(backend.computeWgslTypeSize('f32').size, 4, 'valid f32 type size preserved')

    const ctorInfo = backend.getWgslTypeInfo('constructor')
    assertEqual(typeof ctorInfo, 'object', 'getWgslTypeInfo(constructor) must return fallback info object, not function')
    assertEqual(ctorInfo.size, 4, 'getWgslTypeInfo(constructor) fallback size is 4')
    assertEqual(backend.getWgslTypeInfo('vec4f').size, 16, 'valid vec4f type info preserved')

    assertEqual(backend._resolveUniformAlias('toString', {}), undefined, '_resolveUniformAlias must ignore Object.prototype.toString')
    assertEqual(backend._resolveUniformAlias('constructor', {}), undefined, '_resolveUniformAlias must ignore Object.prototype.constructor')
    assertEqual(backend._resolveUniformAlias('toString', { toString: 42 }), 42, '_resolveUniformAlias returns own property values')

    // packUniformsWithLayout must tolerate null layout or null layout entries (16-byte zeroed view matching WebGL2)
    assertEqual(backend.packUniformsWithLayout({}, null).byteLength, 16, 'packUniformsWithLayout handles null layout')
    const packedObj = backend.packUniformsWithLayout({ x: 3.5 }, { bad: null, x: { slot: 0, components: 'x' } })
    assertEqual(new DataView(packedObj.buffer, packedObj.byteOffset, packedObj.byteLength).getFloat32(0, true), 3.5, 'packUniformsWithLayout skips null object spec entries')
    const packedArr = backend.packUniformsWithLayout({ x: 2.5 }, [null, { name: 'x', slot: 0, components: 'x' }])
    assertEqual(new DataView(packedArr.buffer, packedArr.byteOffset, packedArr.byteLength).getFloat32(0, true), 2.5, 'packUniformsWithLayout skips null array entries')

    // createUniformBuffer must not drop globalUniforms['toString'] because of 'toString' in pass.uniforms
    let writtenBytes = null
    device.queue.writeBuffer = (_buf, _off, data, dataOffset = 0, size = data.byteLength) => {
        writtenBytes = new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer, dataOffset, size).slice()
    }
    backend.queue = device.queue
    const program = { packedUniformLayout: { toString: { slot: 0, components: 'x' } } }
    const buf = backend.createUniformBuffer(
        { uniforms: {} },
        { globalUniforms: { toString: 7.25 } },
        program
    )
    assert(buf !== null, 'createUniformBuffer must allocate buffer for own globalUniforms prototype-named key')
    assertEqual(new DataView(writtenBytes.buffer).getFloat32(0, true), 7.25, 'globalUniforms.toString must not be shadowed by Object.prototype on pass.uniforms')

    // createUniformBuffer must preserve zero Object.keys allocations on per-frame uniform maps while ignoring inherited keys
    const protoUniforms = Object.create({ inheritedPass: 123 })
    protoUniforms.x = 1.5
    const protoGlobals = Object.create({ inheritedGlobal: 456 })
    protoGlobals.y = 2.5
    const origObjectKeys = Object.keys
    let uniformKeyAllocations = 0
    Object.keys = (obj) => {
        if (obj === protoUniforms || obj === protoGlobals) uniformKeyAllocations++
        return origObjectKeys(obj)
    }
    try {
        const arrayLayoutProgram = {
            packedUniformLayout: [
                { name: 'x', slot: 0, components: 'x' },
                { name: 'y', slot: 0, components: 'y' },
                { name: 'inheritedPass', slot: 0, components: 'z' },
                { name: 'inheritedGlobal', slot: 0, components: 'w' }
            ]
        }
        const noAllocBuf = backend.createUniformBuffer(
            { uniforms: protoUniforms },
            { globalUniforms: protoGlobals },
            arrayLayoutProgram
        )
        assert(noAllocBuf !== null, 'createUniformBuffer must build buffer with guarded for-in traversal')
        assertEqual(uniformKeyAllocations, 0, 'createUniformBuffer must not call Object.keys on pass.uniforms or state.globalUniforms')
        const view = new DataView(writtenBytes.buffer)
        assertEqual(view.getFloat32(0, true), 1.5, 'own pass uniform x must pack')
        assertEqual(view.getFloat32(4, true), 2.5, 'own global uniform y must pack')
        assertEqual(view.getFloat32(8, true), 0, 'inherited pass uniform must be ignored')
        assertEqual(view.getFloat32(12, true), 0, 'inherited global uniform must be ignored')
    } finally {
        Object.keys = origObjectKeys
    }

    // present(id, null) must normalize null options without TypeError
    backend.present('out', null)
    backend.destroy()
})

test('GAP-661: WebGPUBackend validates constructor device, normalizes null options, guards uncaptured error getter, and validates texture specs', () => {
    let threwNullDevice = false
    try {
        new WebGPUBackend(null, null)
    } catch (err) {
        threwNullDevice = err instanceof TypeError && /GPUDevice object/.test(err.message)
    }
    assert(threwNullDevice, 'WebGPUBackend(null) must throw descriptive TypeError')

    // Device without addEventListener + null options must construct cleanly
    const minimalDevice = { queue: {} }
    const backend = new WebGPUBackend(minimalDevice, null, null)
    assertEqual(backend.colorOutput, 'srgb', 'null constructor options must default cleanly')

    let threw2d = false
    try {
        backend.createTexture('t2d', null)
    } catch (err) {
        threw2d = err instanceof TypeError && /texture spec object/.test(err.message)
    }
    assert(threw2d, 'createTexture(id, null) must throw descriptive TypeError')

    let threw3d = false
    try {
        backend.createTexture3D('t3d', null)
    } catch (err) {
        threw3d = err instanceof TypeError && /texture spec object/.test(err.message)
    }
    assert(threw3d, 'createTexture3D(id, null) must throw descriptive TypeError')

    const toxicErr = {}
    Object.defineProperty(toxicErr, 'message', { get() { throw new Error('boom') } })
    backend._onUncapturedError({ error: toxicErr })
    assert(backend.diagnostics.records.length >= 1, '_onUncapturedError must record diagnostic even when err.message getter throws')

    backend.destroy()
})

test('packUniforms sizes aligned float+mat3 and float+vec3 pairs without overflow and skips inherited properties', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    backend._uniformBufferData = new ArrayBuffer(256)
    backend._uniformDataView = new DataView(backend._uniformBufferData)
    backend._uniformBufferSize = 256

    const matUniforms = Object.create({ inheritedFloat: 999 })
    for (let i = 0; i < 8; i++) {
        matUniforms[`f${i}`] = i + 1
        matUniforms[`m${i}`] = [1, 0, 0, 0, 1, 0, 0, 0, i + 2]
    }
    const packedMat = backend.packUniforms(matUniforms)
    const matView = new DataView(packedMat.buffer, packedMat.byteOffset, packedMat.byteLength)
    assertEqual(packedMat.byteLength, 512, '8 aligned float+mat3 pairs require 512 bytes (inheritedFloat skipped)')
    assertEqual(matView.getFloat32(0, true), 1, 'first own float must pack at offset 0')
    assertEqual(matView.getFloat32(16, true), 1, 'first mat3 col0.x must align to offset 16')
    assertEqual(matView.getFloat32(56, true), 2, 'first mat3 col2.z must pack at offset 56')
    assertEqual(matView.getFloat32(7 * 64 + 56, true), 9, 'last mat3 col2.z must pack at offset 504')

    const vec3Uniforms = Object.create({ inheritedVec: [7, 8, 9] })
    for (let i = 0; i < 20; i++) {
        vec3Uniforms[`f${i}`] = i + 1
        vec3Uniforms[`v${i}`] = [i + 10, i + 20, i + 30]
    }
    const packedVec = backend.packUniforms(vec3Uniforms)
    const vecView = new DataView(packedVec.buffer, packedVec.byteOffset, packedVec.byteLength)
    assertEqual(packedVec.byteLength, 640, '20 aligned float+vec3 pairs require 640 bytes (inheritedVec skipped)')
    assertEqual(vecView.getFloat32(0, true), 1, 'first vec3 pair float must pack at offset 0')
    assertEqual(vecView.getFloat32(16, true), 10, 'first vec3.x must align to offset 16')
    assertEqual(vecView.getFloat32(19 * 32 + 24, true), 49, 'last vec3.z must pack at offset 632')
})

test('GAP-815: updateTextureFromSource requires own flipY and context2d option properties', () => {
    const prevCanvas = globalThis.HTMLCanvasElement
    const prevVideo = globalThis.HTMLVideoElement
    const prevImage = globalThis.HTMLImageElement
    const prevBitmap = globalThis.ImageBitmap
    const prevUsage = globalThis.GPUTextureUsage
    globalThis.HTMLCanvasElement = class {}
    globalThis.HTMLVideoElement = class {}
    globalThis.HTMLImageElement = class {}
    globalThis.ImageBitmap = class {}
    globalThis.GPUTextureUsage = { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 }
    try {
        const make = () => {
            const calls = []
            const b = Object.create(WebGPUBackend.prototype)
            b.textures = new Map()
            b.gamutOf = () => 'srgb'
            b.device = {
                createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
                queue: {
                    copyExternalImageToTexture: (src) => calls.push({ fn: 'copy', flipY: src.flipY }),
                    writeTexture: () => calls.push({ fn: 'write' }),
                },
            }
            return { b, calls }
        }
        const canvas = Object.assign(new globalThis.HTMLCanvasElement(), { width: 2, height: 2 })

        const inh = make()
        inh.b.updateTextureFromSource('t1', canvas, Object.create({ flipY: false }))
        assertEqual(inh.calls[0]?.flipY, true, 'inherited flipY: false must be ignored')

        const own = make()
        own.b.updateTextureFromSource('t1', canvas, { flipY: false })
        assertEqual(own.calls[0]?.flipY, false, 'own flipY: false must apply')

        const shadowed = make()
        shadowed.b.updateTextureFromSource('t1', canvas, Object.assign(Object.create({ flipY: false }), { flipY: undefined }))
        assertEqual(shadowed.calls[0]?.flipY, true, 'own undefined flipY must fall back to default true')

        const nil = make()
        nil.b.updateTextureFromSource('t1', canvas, null)
        assertEqual(nil.calls[0]?.flipY, true, 'null options must fall back to default true')

        let ctxGetterCalls = 0
        const ctxProto = {}
        Object.defineProperty(ctxProto, 'context2d', { get() { ctxGetterCalls++; return { canvas, getContextAttributes: () => ({ willReadFrequently: true }) } } })
        const ctxTest = make()
        ctxTest.b.updateTextureFromSource('t1', canvas, Object.create(ctxProto))
        assertEqual(ctxGetterCalls, 0, 'inherited context2d getter must not be invoked')
    } finally {
        globalThis.HTMLCanvasElement = prevCanvas
        globalThis.HTMLVideoElement = prevVideo
        globalThis.HTMLImageElement = prevImage
        globalThis.ImageBitmap = prevBitmap
        globalThis.GPUTextureUsage = prevUsage
    }
})

test('GAP-825: WebGPUBackend.destroy requires own skipTextures option property', () => {
    const make = () => {
        const { device } = createTrackingDevice()
        const b = new WebGPUBackend(device, null)
        let destroyed = 0
        b.textures.set('t1', {})
        b.destroyTexture = (id) => { destroyed++; b.textures.delete(id) }
        return { b, getDestroyed: () => destroyed }
    }

    const inh = make()
    inh.b.destroy(Object.create({ skipTextures: true }))
    assertEqual(inh.getDestroyed(), 1, 'inherited skipTextures must be ignored')

    const shadowed = make()
    shadowed.b.destroy(Object.assign(Object.create({ skipTextures: true }), { skipTextures: undefined }))
    assertEqual(shadowed.getDestroyed(), 1, 'own undefined skipTextures must shadow prototype')

    const own = make()
    own.b.destroy({ skipTextures: true })
    assertEqual(own.getDestroyed(), 0, 'own skipTextures: true must skip texture destruction')

    const nil = make()
    nil.b.destroy(null)
    assertEqual(nil.getDestroyed(), 1, 'null options must destroy textures')
})

test('getBlitPipeline requires own unclamped option and tolerates null (GAP-830)', () => {
    const run = (options, cachedKey) => {
        const b = Object.create(WebGPUBackend.prototype)
        b.canvasConfiguration = { toneMapping: { mode: 'extended' } }
        b.colorOutput = 'display-p3'
        b._blitPipeline = 'cached'
        b._blitPipelineColorOutput = cachedKey
        b.device = { createShaderModule() { throw new Error('unexpected-compile') } }
        return b.getBlitPipeline(options)
    }
    assertEqual(run(null, 'display-p3'), 'cached', 'null options must default unclamped to false')
    assertEqual(run(undefined, 'display-p3'), 'cached', 'undefined options must default unclamped to false')
    assertEqual(run(Object.create({ unclamped: true }), 'display-p3'), 'cached', 'inherited unclamped must be ignored')
    Object.prototype.unclamped = true
    try {
        assertEqual(run({}, 'display-p3'), 'cached', 'Object.prototype.unclamped must be ignored')
        assertEqual(run({ unclamped: undefined }, 'display-p3'), 'cached', 'undefined own unclamped must default to false')
        assertEqual(run({ unclamped: true }, 'display-p3:extended'), 'cached', 'own unclamped: true must select extended key')
    } finally {
        delete Object.prototype.unclamped
    }
})

test('WebGPU 2D mipmapped textures sample with nearest magnification while cube probes stay linear', async () => {
    const bindGroupCalls = []
    const { device } = createTrackingDevice()
    device.createBindGroup = (desc) => {
        bindGroupCalls.push(desc)
        return { desc }
    }
    const backend = new WebGPUBackend(device, null)
    await backend.init()

    const cubeMipSampler = backend.samplers.get('mipmap')
    const tex2dMipSampler = backend.samplers.get('mipmap2d')
    const nearestSampler = backend.samplers.get('nearest')
    const linearSampler = backend.samplers.get('default')
    assertEqual(cubeMipSampler.desc.magFilter, 'linear', 'mipmap sampler preserves linear magFilter for cube probes')
    assertEqual(cubeMipSampler.desc.minFilter, 'linear', 'mipmap sampler uses linear minFilter')
    assertEqual(cubeMipSampler.desc.mipmapFilter, 'linear', 'mipmap sampler uses linear mipmapFilter')
    assertEqual(tex2dMipSampler.desc.magFilter, 'nearest', 'mipmap2d sampler matches WebGL2 2D GL_NEAREST magFilter')
    assertEqual(tex2dMipSampler.desc.minFilter, 'linear', 'mipmap2d sampler uses linear minFilter')
    assertEqual(tex2dMipSampler.desc.mipmapFilter, 'linear', 'mipmap2d sampler uses linear mipmapFilter')

    backend.createTexture('gbuf', { width: 16, height: 16, format: 'rgba16f', usage: ['render', 'sample'] })
    backend.createTexture('env2d', { width: 16, height: 16, format: 'rgba16f', mipmaps: true, usage: ['render', 'sample'] })
    backend.createCubeTexture('probeCube', { size: 16, format: 'rgba16f', mipmaps: true, usage: ['render', 'sample'] })
    backend.createCubeTexture('probeFlat', { size: 16, format: 'rgba8', mipmaps: false, usage: ['sample'] })

    const target = { getBindGroupLayout: () => ({}) }
    const sharedProgram = {
        bindings: [
            { group: 0, binding: 1, type: 'texture', name: 'u_gbuf' },
            { group: 0, binding: 2, type: 'texture', name: 'u_env' },
            { group: 0, binding: 3, type: 'texture', name: 'u_probe' },
            { group: 0, binding: 4, type: 'sampler', name: 'u_sampler' },
            { group: 0, binding: 5, type: 'sampler', name: 'u_probeSampler' }
        ],
        samplerTextureNames: new Map([['u_sampler', null], ['u_probeSampler', 'u_probe']])
    }

    // Pass with a mipmapped 2D environment and a cube probe: u_sampler gets mipmap2d, u_probeSampler gets mipmap.
    bindGroupCalls.length = 0
    backend.createBindGroup(
        {
            inputs: { u_gbuf: 'gbuf', u_env: 'env2d', u_probe: 'probeCube' },
            samplerTypes: { u_probeSampler: 'mipmap' }
        },
        sharedProgram,
        {},
        target
    )
    const envEntries = new Map(bindGroupCalls[0].entries.map(e => [e.binding, e.resource]))
    assertEqual(envEntries.get(4), tex2dMipSampler, '2D mipmapped input binds mipmap2d for shared sampler')
    assertEqual(envEntries.get(5), cubeMipSampler, 'explicit cube probe sampler stays linear mipmap')

    // Pass with only a cube probe (no mipmapped 2D input): cube probe must not flip shared u_sampler away from nearest.
    bindGroupCalls.length = 0
    backend.createBindGroup(
        {
            inputs: { u_gbuf: 'gbuf', u_env: 'gbuf', u_probe: 'probeCube' },
            samplerTypes: { u_probeSampler: 'mipmap' }
        },
        sharedProgram,
        {},
        target
    )
    const probeOnlyEntries = new Map(bindGroupCalls[0].entries.map(e => [e.binding, e.resource]))
    assertEqual(probeOnlyEntries.get(4), nearestSampler, 'cube probe alone leaves shared 2D sampler at nearest')
    assertEqual(probeOnlyEntries.get(5), cubeMipSampler, 'explicit cube probe sampler stays linear mipmap')

    // Dedicated untyped cube sampler follows cube mipmap/linear filtering.
    const cubeProgram = {
        bindings: [
            { group: 0, binding: 0, type: 'texture', name: 'u_cube' },
            { group: 0, binding: 1, type: 'sampler', name: 'u_cubeSampler' }
        ],
        samplerTextureNames: new Map([['u_cubeSampler', 'u_cube']])
    }
    bindGroupCalls.length = 0
    backend.createBindGroup({ inputs: { u_cube: 'probeCube' } }, cubeProgram, {}, target)
    backend.createBindGroup({ inputs: { u_cube: 'probeFlat' } }, cubeProgram, {}, target)
    assertEqual(bindGroupCalls[0].entries[1].resource, cubeMipSampler, 'untyped mipmapped cube sampler binds mipmap')
    assertEqual(bindGroupCalls[1].entries[1].resource, linearSampler, 'untyped non-mipmapped cube sampler binds default')

    // Legacy sequential binding path distinguishes mipmapped 2D vs cube inputs.
    bindGroupCalls.length = 0
    backend.createLegacyBindGroup({ inputs: { u_env: 'env2d', u_probe: 'probeCube' } }, {}, {}, target)
    const legacyEntries = new Map(bindGroupCalls[0].entries.map(e => [e.binding, e.resource]))
    assertEqual(legacyEntries.get(1), tex2dMipSampler, 'legacy 2D mipmapped input binds mipmap2d')
    assertEqual(legacyEntries.get(3), cubeMipSampler, 'legacy cube mipmapped input binds mipmap')

    backend.destroy()
})

async function runTests() {
    console.log('\n=== Running WebGPU Resource Lifecycle Tests ===\n')
    for (const { name, fn } of tests) {
        try {
            await fn()
            console.log(`PASS: ${name}`)
        } catch (err) {
            console.error(`FAIL: ${name}`)
            console.error(err)
            process.exit(1)
        }
    }
    console.log(`\nAll ${tests.length} WebGPU resource lifecycle tests passed.\n`)
}

runTests()
