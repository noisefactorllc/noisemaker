import test from 'node:test'
import assert from 'node:assert/strict'
import {
    createGaussianGL,
    createGaussianGPU,
} from '../src/rendering/gaussian-passes.js'
import {
    GaussianRenderer,
} from '../src/rendering/gaussian-renderer.js'
import {
    EmitterSet,
    MAX_EMITTERS,
} from '../src/rendering/gi-emitters.js'
import {
    GiRenderer,
} from '../src/rendering/gi-renderer.js'

function withPrototypePollution(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(proto, key)]
    }
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const desc = descriptors[key]
        const isPropDesc = desc && typeof desc === 'object' && !ArrayBuffer.isView(desc) &&
            (Object.hasOwn(desc, 'get') || Object.hasOwn(desc, 'set') || Object.hasOwn(desc, 'value'))
        Object.defineProperty(proto, key, isPropDesc
            ? { configurable: true, ...desc }
            : { value: desc, writable: true, enumerable: false, configurable: true })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const entry = saved[i]
            const key = entry[0]
            const prev = entry[1]
            if (prev === undefined) {
                delete proto[key]
            } else {
                Object.defineProperty(proto, key, prev)
            }
        }
    }
}

function makeFakeGLBackend() {
    let nextId = 1
    const gl = {
        VERTEX_SHADER: 1,
        FRAGMENT_SHADER: 2,
        LINK_STATUS: 3,
        BLEND: 4,
        CULL_FACE: 5,
        DEPTH_TEST: 6,
        SCISSOR_TEST: 7,
        STENCIL_TEST: 8,
        RASTERIZER_DISCARD: 9,
        DRAW_FRAMEBUFFER: 10,
        READ_FRAMEBUFFER: 11,
        COLOR_ATTACHMENT0: 12,
        COLOR_ATTACHMENT1: 13,
        TEXTURE_2D: 14,
        FRAMEBUFFER_COMPLETE: 15,
        COLOR: 16,
        TEXTURE0: 100,
        TRIANGLES: 17,
        NO_ERROR: 0,
        CURRENT_PROGRAM: 18,
        VERTEX_ARRAY_BINDING: 19,
        DRAW_FRAMEBUFFER_BINDING: 20,
        READ_FRAMEBUFFER_BINDING: 21,
        VIEWPORT: 22,
        COLOR_WRITEMASK: 23,
        ACTIVE_TEXTURE: 24,
        TEXTURE_BINDING_2D: 25,
        SAMPLER_BINDING: 26,
        BLEND_EQUATION_RGB: 27,
        BLEND_EQUATION_ALPHA: 28,
        BLEND_SRC_RGB: 29,
        BLEND_DST_RGB: 30,
        BLEND_SRC_ALPHA: 31,
        BLEND_DST_ALPHA: 32,
        FUNC_ADD: 33,
        ONE: 34,
        ONE_MINUS_SRC_ALPHA: 35,
        createProgram: () => ({ id: nextId++ }),
        attachShader() {},
        linkProgram() {},
        getProgramParameter: () => true,
        getUniformLocation: (_p, name) => ({ name }),
        deleteProgram() {},
        deleteShader() {},
        createVertexArray: () => ({ vao: 1 }),
        deleteVertexArray() {},
        createFramebuffer: () => ({ fbo: 1 }),
        deleteFramebuffer() {},
        useProgram() {},
        bindFramebuffer() {},
        viewport() {},
        framebufferTexture2D() {},
        drawBuffers() {},
        checkFramebufferStatus: () => 15,
        clearBufferfv() {},
        activeTexture() {},
        bindTexture() {},
        uniform1i() {},
        uniformMatrix4fv() {},
        uniform4fv() {},
        getParameter(param) {
            if (param === 22) return [0, 0, 16, 16]
            if (param === 23) return [true, true, true, true]
            return 0
        },
        isEnabled: () => true,
        disable() {},
        enable() {},
        bindSampler() {},
        colorMask() {},
        bindVertexArray() {},
        blendEquation() {},
        blendFunc() {},
        blendEquationSeparate() {},
        blendFuncSeparate() {},
        drawArrays() {},
        getError: () => 0,
    }
    return {
        gl,
        compileShader: () => ({ shader: nextId++ }),
    }
}

function makeFakeGPUBackend() {
    const prevStage = globalThis.GPUShaderStage
    globalThis.GPUShaderStage = { FRAGMENT: 2 }
    const device = {
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        createCommandEncoder: () => ({
            beginRenderPass: () => ({
                setViewport() {},
                setPipeline() {},
                setBindGroup() {},
                draw() {},
                end() {},
            }),
            finish: () => ({}),
        }),
    }
    return {
        backend: { device, queue: { writeBuffer() {}, submit() {} } },
        restore() {
            if (prevStage === undefined) delete globalThis.GPUShaderStage
            else globalThis.GPUShaderStage = prevStage
        },
    }
}

test('gaussian-passes.js: createGaussianGL and createGaussianGPU survive Array.prototype pollution', () => {
    const glBackend = makeFakeGLBackend()
    const { backend: gpuBackend, restore } = makeFakeGPUBackend()
    const origFrom = Array.from
    try {
        Array.from = () => { throw new Error('Array.from poisoned') }
        const tex = { handle: {}, renderView: {}, width: 4, height: 4 }
        withPrototypePollution(Array.prototype, {
            map() { throw new Error('map poisoned') },
            filter() { throw new Error('filter poisoned') },
            forEach() { throw new Error('forEach poisoned') },
            [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
            0: { set() { throw new Error('0 setter poisoned') } },
        }, () => {
            const glPasses = createGaussianGL(glBackend)
            glPasses.run(draw => {
                draw('keys', [tex], [tex])
                draw('over', [tex], [tex])
            })
            glPasses.dispose()

            const gpuPasses = createGaussianGPU(gpuBackend)
            gpuPasses.run(draw => {
                draw('keys', [tex], [tex])
            })
            gpuPasses.dispose()
        })
    } finally {
        Array.from = origFrom
        restore()
    }
})

test('gaussian-renderer.js: GaussianRenderer constructor and _draw/dispose survive Array.prototype pollution', () => {
    const textures = new Map()
    const budgetRecords = new Map()
    const makeTex = id => {
        const t = { id, handle: { id }, format: 'rgba32f', width: 2, height: 2 }
        textures.set(id, t)
        budgetRecords.set(id, { handle: t.handle })
        return t
    }
    makeTex('xyz')
    makeTex('scale')
    makeTex('rot')
    makeTex('color')
    makeTex('ids')
    const budget = {
        get: id => budgetRecords.get(id),
        transaction(records, handlers) {
            return handlers.commit(handlers.allocate())
        },
        updateHandle() {},
        releaseOwner() {},
    }
    const resource = {
        kind: 'gaussians',
        disposed: false,
        width: 2,
        height: 2,
        capacity: 4,
        revision: 1,
        budget,
        localTransform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        attributes: {
            xyz: { textureId: 'xyz', owned: true },
            scale: { textureId: 'scale', owned: true },
            rotation: { textureId: 'rot', owned: true },
            linearColor: { textureId: 'color', owned: true },
            ids: { textureId: 'ids', owned: true },
        },
        getAttributeTextureId: k => k,
    }
    const glBackend = makeFakeGLBackend()
    const backend = {
        ...glBackend,
        textures,
        capabilities: { maxTextureSize: 1024 },
        getName: () => 'WebGL2',
        createTexture(id, spec) {
            textures.set(id, { id, handle: { id }, ...spec })
        },
        destroyTexture(id) {
            textures.delete(id)
        },
    }
    const origFrom = Array.from
    let renderer
    let result
    try {
        Array.from = () => { throw new Error('Array.from poisoned') }
        withPrototypePollution(Array.prototype, {
            map() { throw new Error('map poisoned') },
            filter() { throw new Error('filter poisoned') },
            forEach() { throw new Error('forEach poisoned') },
            every() { throw new Error('every poisoned') },
            0: { set() { throw new Error('0 setter poisoned') } },
        }, () => {
            renderer = new GaussianRenderer(backend, [resource])
        })
        withPrototypePollution(Array.prototype, {
            map() { throw new Error('map poisoned') },
            filter() { throw new Error('filter poisoned') },
            forEach() { throw new Error('forEach poisoned') },
            every() { throw new Error('every poisoned') },
            [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
            0: { set() { throw new Error('0 setter poisoned') } },
        }, () => {
            const sceneDepth = { handle: {}, width: 4, height: 4 }
            const sceneColor = { handle: {}, width: 4, height: 4 }
            result = renderer._draw({ near: 0.1, far: 100 }, 4, 4, { depth: sceneDepth, color: sceneColor })
            renderer.dispose()
        })
    } finally {
        Array.from = origFrom
    }
    assert.equal(result.revision, 1)
})

test('gi-emitters.js and gi-renderer.js: EmitterSet and GiRenderer constructors survive Array.prototype pollution', () => {
    const origFrom = Array.from
    let emitters
    let gi
    try {
        Array.from = () => { throw new Error('Array.from poisoned') }
        withPrototypePollution(Array.prototype, {
            map() { throw new Error('map poisoned') },
            0: { set() { throw new Error('0 setter poisoned') } },
        }, () => {
            emitters = new EmitterSet()
            gi = new GiRenderer({ textures: new Map() }, 'glsl', 'screen', null)
        })
    } finally {
        Array.from = origFrom
    }
    assert.equal(emitters.owners.length, MAX_EMITTERS)
    assert.equal(emitters.textures.length, MAX_EMITTERS)
    assert.equal(gi._meanPasses.length, MAX_EMITTERS)
})
