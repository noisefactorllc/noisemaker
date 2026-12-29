/**
 * createPipeline() Init-Failure Resource Cleanup Tests
 *
 * Verifies that createPipeline() disposes partially initialized pipelines
 * (WebGL2 and WebGPU) when pipeline.init() rejects, without losing the
 * canvas context or masking the primary initialization error.
 */

import { Pipeline, createPipeline } from '../src/runtime/pipeline.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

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

function createTrackingGL() {
    const counts = {
        createProgram: 0, deleteProgram: 0,
        createVertexArray: 0, deleteVertexArray: 0,
        createTexture: 0, deleteTexture: 0,
        createFramebuffer: 0, deleteFramebuffer: 0,
        loseContextCalls: 0
    }
    const cache = new Map()
    let nextConst = 1
    let nextId = 1

    const gl = new Proxy({}, {
        get(_target, prop) {
            if (cache.has(prop)) return cache.get(prop)

            let value
            if (prop === 'NO_ERROR') {
                value = 0
            } else if (prop === 'getError') {
                value = () => 0
            } else if (prop === 'getExtension') {
                value = (name) => {
                    if (name === 'WEBGL_lose_context') {
                        return { loseContext: () => { counts.loseContextCalls++ } }
                    }
                    return null
                }
            } else if (prop === 'getParameter') {
                value = (pname) => {
                    if (pname === gl.MAX_TEXTURE_IMAGE_UNITS) return 16
                    if (pname === gl.MAX_DRAW_BUFFERS) return 4
                    if (pname === gl.MAX_TEXTURE_SIZE) return 4096
                    return 0
                }
            } else if (prop === 'createProgram') {
                value = () => { counts.createProgram++; return { id: nextId++, kind: 'program' } }
            } else if (prop === 'deleteProgram') {
                value = () => { counts.deleteProgram++ }
            } else if (prop === 'createVertexArray') {
                value = () => { counts.createVertexArray++; return { id: nextId++, kind: 'vao' } }
            } else if (prop === 'deleteVertexArray') {
                value = () => { counts.deleteVertexArray++ }
            } else if (prop === 'createTexture') {
                value = () => { counts.createTexture++; return { id: nextId++, kind: 'tex' } }
            } else if (prop === 'deleteTexture') {
                value = () => { counts.deleteTexture++ }
            } else if (prop === 'createFramebuffer') {
                value = () => { counts.createFramebuffer++; return { id: nextId++, kind: 'fbo' } }
            } else if (prop === 'checkFramebufferStatus') {
                value = () => gl.FRAMEBUFFER_COMPLETE
            } else if (prop === 'deleteFramebuffer') {
                value = () => { counts.deleteFramebuffer++ }
            } else if (prop === 'createShader' || prop === 'createBuffer') {
                value = () => ({ id: nextId++ })
            } else if (prop === 'getShaderParameter') {
                value = () => true
            } else if (prop === 'getProgramParameter') {
                value = (_program, pname) => (pname === gl.LINK_STATUS ? true : 0)
            } else if (prop === 'getAttribLocation' || prop === 'getUniformLocation') {
                value = () => 0
            } else if (prop === 'canvas') {
                value = null
            } else if (typeof prop === 'string' && /^[A-Z][A-Z0-9_]*$/.test(prop)) {
                value = nextConst++
            } else {
                value = () => undefined
            }

            cache.set(prop, value)
            return value
        }
    })

    void gl.LINK_STATUS
    void gl.MAX_TEXTURE_IMAGE_UNITS
    void gl.MAX_DRAW_BUFFERS
    void gl.MAX_TEXTURE_SIZE

    return { gl, counts }
}

test('createPipeline disposes WebGL2 backend resources when pipeline.init rejects after backend.init', async () => {
    const { gl, counts } = createTrackingGL()
    const savedCompile = Pipeline.prototype.compilePrograms
    let capturedBackend = null

    Pipeline.prototype.compilePrograms = async function() {
        capturedBackend = this.backend
        this.backend.createTexture('partial_surface', {
            width: 16,
            height: 16,
            format: 'rgba8',
            usage: ['render', 'sample']
        })
        throw new Error('simulated compilePrograms failure')
    }

    try {
        let caught = null
        try {
            await createPipeline({ passes: [], textures: new Map() }, {
                canvas: { getContext: () => gl, width: 16, height: 16 },
                width: 16,
                height: 16
            })
        } catch (err) {
            caught = err
        }

        assert(caught && caught.message === 'simulated compilePrograms failure', 'must rethrow primary init error')
        assert(capturedBackend !== null, 'backend.init should have run before compilePrograms failed')
        assertEqual(capturedBackend.gl, null, 'WebGL2Backend.destroy must have run and cleared gl')
        assertEqual(counts.deleteProgram, counts.createProgram, 'present program must be deleted')
        assertEqual(counts.deleteVertexArray, counts.createVertexArray, 'VAOs allocated by backend.init must be deleted')
        assertEqual(counts.deleteFramebuffer, counts.createFramebuffer, 'FBOs allocated before failure must be deleted')
        assert(counts.deleteTexture >= 1, 'textures registered before failure must be destroyed')
        assertEqual(counts.loseContextCalls, 0, 'failed init must not force WEBGL_lose_context on the canvas')
    } finally {
        Pipeline.prototype.compilePrograms = savedCompile
    }
})

test('createPipeline disposes WebGPU backend and unconfigures canvas when pipeline.init rejects', async () => {
    const savedGpu = globalThis.navigator?.gpu
    const savedUsage = globalThis.GPUTextureUsage
    const savedBufUsage = globalThis.GPUBufferUsage
    const savedIsAvailable = WebGPUBackend.isAvailable
    const savedInit = Pipeline.prototype.init

    let unconfigured = 0
    let textureDestroyed = 0
    let storageDestroyed = 0
    let destroyed = 0

    const mockDevice = {
        destroy() { destroyed++ },
        limits: { maxColorAttachmentBytesPerSample: 32, maxTextureDimension2D: 8192 },
        queue: {},
        lost: new Promise(() => {}),
        addEventListener: () => {},
        removeEventListener: () => {},
        createBuffer: () => ({ destroy: () => {} })
    }
    const mockContext = {
        canvas: { width: 16, height: 16 },
        config: null,
        configure(cfg) { this.config = cfg },
        getConfiguration() { return this.config },
        unconfigure() { unconfigured++; this.config = null }
    }

    if (!globalThis.navigator) {
        globalThis.navigator = {}
    }
    globalThis.navigator.gpu = {
        getPreferredCanvasFormat: () => 'bgra8unorm',
        requestAdapter: async () => ({
            features: new Set(),
            limits: { maxColorAttachmentBytesPerSample: 32, maxTextureDimension2D: 8192 },
            requestDevice: async () => mockDevice
        })
    }
    globalThis.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 }
    globalThis.GPUBufferUsage = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 }
    WebGPUBackend.isAvailable = async () => true
    Pipeline.prototype.init = async function() {
        this.backend.textures.set('partial_gpu_tex', {
            handle: { destroy: () => { textureDestroyed++ } }
        })
        this.backend.storageBuffers.set('partial_buf', {
            destroy: () => { storageDestroyed++ }
        })
        throw new Error('simulated WebGPU init failure')
    }

    try {
        let caught = null
        try {
            await createPipeline({ passes: [], textures: new Map() }, {
                canvas: { getContext: () => mockContext },
                preferWebGPU: true,
                width: 16,
                height: 16
            })
        } catch (err) {
            caught = err
        }

        assert(caught && caught.message === 'simulated WebGPU init failure', `must rethrow primary WebGPU init error, got: ${caught?.stack || caught}`)
        assertEqual(textureDestroyed, 1, 'registered WebGPU textures must be destroyed')
        assertEqual(storageDestroyed, 1, 'WebGPU storage buffers must be destroyed')
        assertEqual(unconfigured, 1, 'WebGPU canvas context must be unconfigured on init failure')
        assertEqual(destroyed, 1, 'a failed build must destroy its requested device')

        const controller = new AbortController()
        mockDevice.destroy = () => { destroyed++; throw new Error('device cleanup failed') }
        mockDevice.createShaderModule = () => ({
            getCompilationInfo() {
                queueMicrotask(() => controller.abort())
                return new Promise(() => {})
            }
        })
        Pipeline.prototype.init = async function () {
            await this.backend.buildProgram('pending', { fragment: '@fragment fn fs_main() {}' })
        }
        let aborted
        try {
            await createPipeline({ passes: [], textures: new Map() }, {
                canvas: { getContext: () => mockContext }, preferWebGPU: true, buildSignal: controller.signal
            })
        } catch (error) {
            aborted = error
        }
        assertEqual(aborted?.name, 'AbortError', 'a pending module must not outlive disposal')
        assertEqual(destroyed, 2, 'the abandoned device is released once')
        assertEqual(unconfigured, 2, 'the abandoned canvas configuration is released')
    } finally {
        globalThis.navigator.gpu = savedGpu
        if (savedUsage === undefined) delete globalThis.GPUTextureUsage
        else globalThis.GPUTextureUsage = savedUsage
        if (savedBufUsage === undefined) delete globalThis.GPUBufferUsage
        else globalThis.GPUBufferUsage = savedBufUsage
        WebGPUBackend.isAvailable = savedIsAvailable
        Pipeline.prototype.init = savedInit
    }
})

test('createPipeline preserves primary init error when dispose and fallback cleanup throw', async () => {
    const { gl } = createTrackingGL()
    const savedInit = Pipeline.prototype.init
    const savedDispose = Pipeline.prototype.dispose

    let releaseCalled = 0
    Pipeline.prototype.init = async function() {
        this.backend.destroy = () => {
            throw new Error('secondary destroy failure')
        }
        const originalRelease = this.backend.releaseColorOutput.bind(this.backend)
        this.backend.releaseColorOutput = () => {
            releaseCalled++
            originalRelease()
        }
        throw new Error('primary init failure')
    }
    Pipeline.prototype.dispose = function() {
        throw new Error('secondary dispose failure')
    }

    try {
        let caught = null
        try {
            await createPipeline({ passes: [], textures: new Map() }, {
                canvas: { getContext: () => gl, width: 16, height: 16 }
            })
        } catch (err) {
            caught = err
        }

        assert(caught && caught.message === 'primary init failure', 'primary init error must not be masked')
        assertEqual(releaseCalled, 1, 'releaseColorOutput fallback must still run if dispose and destroy throw')
    } finally {
        Pipeline.prototype.init = savedInit
        Pipeline.prototype.dispose = savedDispose
    }
})

test('GAP-821: createPipeline requires own option properties', async () => {
    const inh = Object.create({
        preferWebGPU: true,
        canvas: { getContext: () => { throw new Error('inherited canvas used') } },
        colorOutput: 'display-p3',
        toneMapping: 'extended',
        width: 123,
        height: 456,
    })
    for (const badOpts of [
        inh,
        Object.assign(Object.create({
            canvas: { getContext: () => { throw new Error('inherited canvas used') } },
        }), { canvas: undefined }),
    ]) {
        let threw = null
        try {
            await createPipeline({ passes: [], programs: {}, textures: new Map() }, badOpts)
        } catch (err) {
            threw = err
        }
        assert(threw && /No backend available or canvas not provided/.test(threw.message), `Expected missing-canvas error, got: ${threw}`)
    }

    let gotWidth = null
    let gotHeight = null
    const savedInit = Pipeline.prototype.init
    const savedDispose = Pipeline.prototype.dispose
    Pipeline.prototype.init = async function (w, h) {
        gotWidth = w
        gotHeight = h
    }
    Pipeline.prototype.dispose = () => {}
    try {
        const fakeCanvas = {
            getContext(kind) {
                if (kind === 'webgl2') {
                    return {
                        drawingBufferColorSpace: 'srgb',
                        getExtension: () => null,
                        getParameter: () => 0,
                        canvas: fakeCanvas,
                    }
                }
                return null
            },
        }
        const ownOpts = Object.assign(
            Object.create({ width: 111, height: 222, colorOutput: 'display-p3' }),
            { canvas: fakeCanvas }
        )
        const pipeline = await createPipeline({ passes: [], programs: {}, textures: new Map() }, ownOpts)
        assert(gotWidth === 800, `gotWidth=${gotWidth}`)
        assert(gotHeight === 600, `gotHeight=${gotHeight}`)
        assert(pipeline.backend.colorOutput === 'srgb', `colorOutput=${pipeline.backend.colorOutput}`)
    } finally {
        Pipeline.prototype.init = savedInit
        Pipeline.prototype.dispose = savedDispose
    }
})

async function runTests() {
    console.log('\n=== Running createPipeline Init-Failure Cleanup Tests ===\n')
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
    console.log(`\nAll ${tests.length} createPipeline cleanup tests passed.\n`)
}

runTests()
