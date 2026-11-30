/**
 * WebGPUBackend Resource Lifecycle Tests
 *
 * Verifies balanced WebGPU resource cleanup across:
 * - destroy() removing the device uncapturederror listener
 * - destroy({ skipTextures: true }) destroying dummyTexture and fallback storageTextures
 * - createTexture(), createTexture3D(), and createCubeTexture() destroying replaced entries
 * - readPixels() destroying stagingBuffer on mapAsync rejection, getMappedRange throw, and success
 */

import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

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
        getMappedRangeImpl = (size) => new ArrayBuffer(size)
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
            writeTexture: () => {},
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
        createSampler: () => ({ id: nextId++ }),
        createTexture(desc) {
            stats.texturesCreated++
            const tex = {
                id: nextId++,
                desc,
                createView: () => ({ id: nextId++ }),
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
