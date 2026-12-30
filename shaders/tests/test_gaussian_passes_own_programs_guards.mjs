import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { createGaussianGL, createGaussianGPU } from '../src/rendering/gaussian-passes.js'
import { GiLightingPrograms, OwnPrograms } from '../src/rendering/own-programs.js'

test('own-programs ignores cross-realm Object.prototype pollution, keeps null-prototype subclasses, and bounds cyclic Proxy prototypes', () => {
    // 1. Cross-realm Object.prototype pollution must not leak programs or releaseProgram.
    const foreignEmpty = runInNewContext(`
        Object.prototype.programs = new Map([['p0', { foreign: true }]]);
        Object.prototype.releaseProgram = () => { throw new Error('foreign release'); };
        ({});
    `)
    const ownForeign = new OwnPrograms(foreignEmpty)
    const batch = { specs: new Map(), accept: [] }
    ownForeign.plan(batch, 'p0', {}, 1)
    batch.accept[0]()
    assert.equal(ownForeign.has('p0', 1), true)

    // 2. Custom null-prototype backend prototype remains supported.
    const nullProto = Object.assign(Object.create(null), {
        programs: new Map(),
        released: [],
        releaseProgram(program) {
            this.released.push(program)
        },
    })
    const nullBackend = Object.create(nullProto)
    const giNull = new GiLightingPrograms(nullBackend, 'gi_null', GiLightingPrograms.nextGeneration())
    const b1 = { specs: new Map(), accept: [] }
    giNull.plan(b1, 1, false, () => 'a', [])
    for (const [id, spec] of b1.specs) nullProto.programs.set(id, spec)
    b1.accept[0]()
    const b2 = { specs: new Map(), accept: [] }
    giNull.plan(b2, 2, true, () => 'b', [])
    for (const [id, spec] of b2.specs) nullProto.programs.set(id, spec)
    b2.accept[0]()
    assert.equal(nullProto.released.length, 1)

    // 3. Cyclic Proxy getPrototypeOf trap must terminate cleanly without hanging.
    let hops = 0
    const cyclicBackend = new Proxy({}, {
        getPrototypeOf() {
            hops += 1
            if (hops > 200) throw new Error('unbounded prototype walk')
            return cyclicBackend
        },
    })
    const ownCyclic = new OwnPrograms(cyclicBackend)
    const bc = { specs: new Map(), accept: [] }
    ownCyclic.plan(bc, 'c0', {}, 1)
    bc.accept[0]()
    assert.equal(ownCyclic.has('c0', 1), true)
    assert.ok(hops <= 100)
})

function makeMinimalGL() {
    let mutated = false
    const gl = {
        VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3, BLEND: 4, CULL_FACE: 5,
        DEPTH_TEST: 6, SCISSOR_TEST: 7, STENCIL_TEST: 8, RASTERIZER_DISCARD: 9,
        DRAW_FRAMEBUFFER_BINDING: 10, READ_FRAMEBUFFER_BINDING: 11, CURRENT_PROGRAM: 12,
        VERTEX_ARRAY_BINDING: 13, VIEWPORT: 14, COLOR_WRITEMASK: 15, ACTIVE_TEXTURE: 16,
        TEXTURE0: 100, TEXTURE_BINDING_2D: 17, SAMPLER_BINDING: 18,
        DRAW_FRAMEBUFFER: 19, READ_FRAMEBUFFER: 20, TEXTURE_2D: 21,
        COLOR_ATTACHMENT0: 22, COLOR_ATTACHMENT1: 23, FRAMEBUFFER_COMPLETE: 24,
        COLOR: 25, NO_ERROR: 0, TRIANGLES: 26,
        createVertexArray: () => ({}), createFramebuffer: () => ({}), createProgram: () => ({}),
        attachShader() {}, linkProgram() {}, getProgramParameter: () => true, getUniformLocation: () => ({}),
        deleteShader() {}, deleteProgram() {}, deleteVertexArray() {}, deleteFramebuffer() {},
        getParameter: (p) => (p === 14 ? [0, 0, 1, 1] : p === 15 ? [true, true, true, true] : null),
        isEnabled: () => false, disable() {}, enable() {}, activeTexture() {}, bindTexture() {},
        bindSampler() {}, colorMask() {}, viewport() {}, bindFramebuffer() {},
        useProgram(p) { if (p) mutated = true },
        bindVertexArray() {}, framebufferTexture2D() {}, drawBuffers() {},
        checkFramebufferStatus: () => 24, clearBufferfv() {}, uniform1i() {},
        uniformMatrix4fv() {}, uniform4fv() {}, drawArrays() {}, getError: () => 0,
    }
    return { gl, compileShader: () => ({}), wasMutated: () => mutated }
}

function makeMinimalGPU() {
    if (typeof globalThis.GPUShaderStage === 'undefined') {
        globalThis.GPUShaderStage = { FRAGMENT: 2 }
    }
    const recordedSizes = []
    return {
        device: {
            createShaderModule: () => ({}),
            createBindGroupLayout: () => ({}),
            createPipelineLayout: () => ({}),
            createRenderPipeline: () => ({}),
            createBindGroup: (desc) => {
                const last = desc.entries.at(-1)
                if (last?.resource && typeof last.resource.size === 'number') {
                    recordedSizes.push(last.resource.size)
                }
                return {}
            },
            createCommandEncoder: () => ({
                beginRenderPass: () => ({
                    setViewport() {}, setPipeline() {}, setBindGroup() {}, draw() {}, end() {},
                }),
                finish: () => ({}),
            }),
        },
        queue: { writeBuffer() {}, submit() {} },
        recordedSizes,
    }
}

test('gaussian-passes rejects DataView/detached firstRow & capacity, hostile Proxy IO lengths, and shadowed GPU bytes.byteLength', () => {
    const tex = { width: 4, height: 4, handle: {}, renderView: {} }

    // 1. DataView with own '0' property must NOT be accepted as camera.firstRow.
    const spoofedFirstRow = new DataView(new ArrayBuffer(4))
    Object.defineProperty(spoofedFirstRow, 0, { value: 0, enumerable: true })
    const glB = makeMinimalGL()
    const glRunner = createGaussianGL(glB)
    try {
        assert.throws(
            () => glRunner.run(draw => draw('project', [tex], [tex], { firstRow: spoofedFirstRow, capacity: [4] })),
            TypeError
        )
        // 2. Hostile Proxy outputs.length (NaN) must throw RangeError BEFORE mutating GL state.
        const nanOutputs = new Proxy([tex], {
            get(target, prop, receiver) {
                if (prop === 'length') return NaN
                return Reflect.get(target, prop, receiver)
            },
        })
        assert.throws(
            () => glRunner.run(draw => draw('project', [tex], nanOutputs, { firstRow: [0], capacity: [4] })),
            RangeError
        )
        assert.equal(glB.wasMutated(), false)

        // 3. Sparse / missing camera.capacity must throw TypeError BEFORE mutating GL state.
        const sparseCap = Object.setPrototypeOf(new Array(1), [4])
        assert.throws(
            () => glRunner.run(draw => draw('project', [tex], [tex], { firstRow: [0], capacity: sparseCap })),
            TypeError
        )
        assert.equal(glB.wasMutated(), false)

        // 4. Detached TypedArray camera.firstRow and camera.capacity are rejected.
        const detachedRow = new Int32Array([0])
        structuredClone(detachedRow.buffer, { transfer: [detachedRow.buffer] })
        Object.defineProperty(detachedRow, 'length', { value: 1 })
        assert.throws(
            () => glRunner.run(draw => draw('project', [tex], [tex], { firstRow: detachedRow, capacity: [4] })),
            TypeError
        )
        assert.equal(glB.wasMutated(), false)

        // 5. Cross-realm Int32Array with throwing shadowed length works for firstRow and capacity.
        const foreignRow = runInNewContext('new Int32Array([0])')
        const foreignCap = runInNewContext('new Int32Array([4])')
        Object.defineProperty(foreignRow, 'length', { get() { throw new Error('shadow length') } })
        Object.defineProperty(foreignCap, 'length', { get() { throw new Error('shadow length') } })
        glRunner.run(draw => draw('project', [tex], [tex], { firstRow: foreignRow, capacity: foreignCap }))
    } finally {
        glRunner.dispose()
    }

    // 6. GPU camera.bytes uses intrinsic byteLength (ignores shadowed byteLength getter), accepts cross-realm ArrayBuffer, and rejects detached ArrayBuffer.
    const gpuB = makeMinimalGPU()
    const gpuRunner = createGaussianGPU(gpuB)
    try {
        const bytes = new Uint8Array(16)
        Object.defineProperty(bytes, 'byteLength', {
            get() { throw new Error('shadowed byteLength') },
        })
        gpuRunner.run(draw => draw('project', [tex], [tex], { firstRow: [0], offset: 0, bytes }, {}))

        const foreignBuf = runInNewContext('new ArrayBuffer(32)')
        Object.defineProperty(foreignBuf, 'byteLength', {
            get() { throw new Error('shadowed ab byteLength') },
        })
        gpuRunner.run(draw => draw('project', [tex], [tex], { firstRow: [0], offset: 0, bytes: foreignBuf }, {}))
        assert.deepEqual(gpuB.recordedSizes, [16, 32])

        const detached = new ArrayBuffer(16)
        structuredClone(detached, { transfer: [detached] })
        Object.defineProperty(detached, 'byteLength', { value: 16 })
        assert.throws(
            () => gpuRunner.run(draw => draw('project', [tex], [tex], { firstRow: [0], offset: 0, bytes: detached }, {})),
            TypeError
        )
    } finally {
        gpuRunner.dispose()
    }
})

test('createGaussianGL and createGaussianGPU ignore Object.prototype pollution while supporting class backends', () => {
    const mockGL = makeMinimalGL()
    const mockGPU = makeMinimalGPU()
    Object.prototype.gl = mockGL.gl
    Object.prototype.compileShader = mockGL.compileShader
    Object.prototype.device = mockGPU.device
    Object.prototype.queue = mockGPU.queue
    try {
        assert.throws(() => createGaussianGL({}), TypeError)
        assert.throws(() => createGaussianGPU({}), TypeError)
    } finally {
        delete Object.prototype.gl
        delete Object.prototype.compileShader
        delete Object.prototype.device
        delete Object.prototype.queue
    }

    class ClassGLBackend {
        constructor(gl) { this._gl = gl }
        get gl() { return this._gl }
        compileShader() { return {} }
    }
    const clsGL = createGaussianGL(new ClassGLBackend(mockGL.gl))
    clsGL.dispose()

    class ClassGPUBackend {
        constructor(device, queue) { this._device = device; this._queue = queue }
        get device() { return this._device }
        get queue() { return this._queue }
    }
    const clsGPU = createGaussianGPU(new ClassGPUBackend(mockGPU.device, mockGPU.queue))
    clsGPU.dispose()
})

for (const key of ['add', 'has']) {
    test(`createGaussianGL and createGaussianGPU resolve subclassed backend properties and break prototype cycles after replacing Set.${key}`, () => {
        const mockGL = makeMinimalGL()
        const mockGPU = makeMinimalGPU()

        class BaseGLBackend {
            constructor(gl) { this._gl = gl }
            get gl() { return this._gl }
            compileShader() { return {} }
        }
        class SubGLBackend extends BaseGLBackend {}

        class BaseGPUBackend {
            constructor(device, queue) { this._device = device; this._queue = queue }
            get device() { return this._device }
            get queue() { return this._queue }
        }
        class SubGPUBackend extends BaseGPUBackend {}

        const original = Object.getOwnPropertyDescriptor(Set.prototype, key)
        const withSetKey = (replacement, run) => {
            try {
                Object.defineProperty(Set.prototype, key, { ...original, value: replacement })
                return run()
            } finally {
                Object.defineProperty(Set.prototype, key, original)
            }
        }

        const fail = () => { throw new Error(`Set.${key}`) }
        const glRunner = withSetKey(fail, () => createGaussianGL(new SubGLBackend(mockGL.gl)))
        glRunner.dispose()

        const gpuRunner = withSetKey(fail, () => createGaussianGPU(new SubGPUBackend(mockGPU.device, mockGPU.queue)))
        gpuRunner.dispose()

        const silent = key === 'has' ? () => false : function () { return this }
        for (const make of [createGaussianGL, createGaussianGPU]) {
            let hops = 0
            const protoA = {}
            const cyclic = new Proxy({}, {
                getPrototypeOf() {
                    hops += 1
                    if (hops > 20) throw new Error('unbounded prototype cycle')
                    return protoA
                },
            })
            Object.setPrototypeOf(protoA, cyclic)
            withSetKey(silent, () => {
                assert.throws(() => make(cyclic), TypeError)
            })
            assert.ok(hops <= 5, `expected cycle guard to stop promptly, saw ${hops} hops`)
        }
    })
}
