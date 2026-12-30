import assert from 'node:assert/strict'
import test from 'node:test'

import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { compileGraphFor, swapGraph } from '../src/runtime/compiler.js'

if (!globalThis.GPUTextureUsage) {
    globalThis.GPUTextureUsage = {
        COPY_SRC: 1,
        COPY_DST: 2,
        TEXTURE_BINDING: 4,
        STORAGE_BINDING: 8,
        RENDER_ATTACHMENT: 16,
    }
}

function withProto(target, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(target, key))
        Object.defineProperty(target, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc) {
                Object.defineProperty(target, key, desc)
            } else {
                delete target[key]
            }
        }
    }
}

function createStubDevice() {
    const createdTextures = []
    const createdBindGroups = []
    const shaderSources = []
    return {
        createdTextures,
        createdBindGroups,
        shaderSources,
        queue: {},
        createTexture(desc) {
            const handle = {
                desc,
                destroyed: false,
                createView(viewDesc) {
                    return { viewDesc, handle }
                },
                destroy() {
                    this.destroyed = true
                },
            }
            createdTextures.push(handle)
            return handle
        },
        createShaderModule({ code }) {
            shaderSources.push(code)
            return { code }
        },
        createRenderPipeline(desc) {
            return {
                desc,
                getBindGroupLayout() {
                    return { group: 0 }
                },
            }
        },
        createBindGroup(desc) {
            createdBindGroups.push(desc)
            return desc
        },
    }
}

test('WebGPUBackend createTexture, createTexture3D, and createCubeTexture reject array/null specs and ignore inherited options', () => {
    const device = createStubDevice()
    const backend = new WebGPUBackend(device, null)

    assert.throws(() => backend.createTexture('t2d', Object.assign([], { width: 4, height: 4 })), TypeError)
    assert.throws(() => backend.createTexture3D('t3d', Object.assign([], { width: 4, height: 4, depth: 4 })), TypeError)
    assert.throws(() => backend.createCubeTexture('cube', null), TypeError)
    assert.throws(() => backend.createCubeTexture('cube', Object.assign([], { size: 4 })), TypeError)

    const inherited2d = Object.assign(
        Object.create({ format: 'rgba32f', mipmaps: true, persistent: true, rowOrder: 'top-down' }),
        { width: 8, height: 8 }
    )
    backend.createTexture('own2d', inherited2d)
    const rec2d = backend.textures.get('own2d')
    assert.equal(rec2d.gpuFormat, 'rgba8unorm')
    assert.equal(rec2d.mipmaps, false)
    assert.equal(rec2d.persistent, false)
    assert.equal(rec2d.rowOrder, 'bottom-up')

    const inheritedCube = Object.assign(
        Object.create({ format: 'rgba32f', mipmaps: true, usage: ['render'] }),
        { size: 4 }
    )
    const recCube = backend.createCubeTexture('ownCube', inheritedCube)
    assert.equal(recCube.gpuFormat, 'rgba8unorm')
    assert.equal(recCube.mipmaps, false)
    assert.equal(recCube.faceViews.length, 0)
})

test('WebGPUBackend destroyTexture releases staging and unregisters on handle.destroy throw, and destroy ignores array options', () => {
    const backend = new WebGPUBackend(createStubDevice(), null)
    let stagingDestroyed = false
    backend.textures.set('broken', {
        handle: {
            destroy() {
                throw new Error('handle destroy boom')
            },
        },
        displayP3: {
            staging: {
                destroy() {
                    stagingDestroyed = true
                },
            },
        },
    })
    assert.throws(() => backend.destroyTexture('broken'), /handle destroy boom/)
    assert.equal(stagingDestroyed, true)
    assert.equal(backend.textures.has('broken'), false)

    backend.textures.set('noStaging', {
        handle: { destroy() {} },
        displayP3: {},
    })
    assert.doesNotThrow(() => backend.destroyTexture('noStaging'))
    assert.equal(backend.textures.has('noStaging'), false)

    const destroyed = []
    backend.textures.set('t0', { handle: { destroy() { destroyed.push('t0') } } })
    backend.destroy(Object.assign([], { skipTextures: true }))
    assert.deepEqual(destroyed, ['t0'])
})

test('WebGPUBackend resolveUsage, resolveBlendState, getBlitPipeline, and createBindGroup guard sparse/array/inherited inputs', () => {
    const device = createStubDevice()
    const backend = new WebGPUBackend(device, null, { colorOutput: 'display-p3' })

    assert.equal(backend.resolveUsage(null), 0)
    assert.equal(backend.resolveUsage({}), 0)

    const sparseUsage = new Array(2)
    sparseUsage[1] = 'sample'
    withProto(Array.prototype, { 0: 'render' }, () => {
        assert.equal(backend.resolveUsage(sparseUsage), GPUTextureUsage.TEXTURE_BINDING)
    })

    const sparseBlend = new Array(2)
    sparseBlend[1] = 'zero'
    withProto(Array.prototype, { 0: 'zero' }, () => {
        const state = backend.resolveBlendState(sparseBlend)
        assert.equal(state.color.srcFactor, 'one')
        assert.equal(state.color.dstFactor, 'zero')
    })

    backend.getBlitPipeline(Object.assign([], { unclamped: true }))
    assert.equal(backend._blitPipelineColorOutput, 'display-p3')
    assert.match(device.shaderSources.at(-1), /nmPresentDisplayP3\(/)

    const nearestSampler = { kind: 'nearest' }
    const linearSampler = { kind: 'default' }
    backend.samplers.set('nearest', nearestSampler)
    backend.samplers.set('default', linearSampler)
    const pipeline = { getBindGroupLayout() { return { group: 0 } } }
    const program = {
        pipeline,
        bindings: [{ group: 0, binding: 0, name: 'inputSampler', type: 'sampler' }],
    }
    withProto(Object.prototype, { inputSampler: 'default' }, () => {
        const bg = backend.createBindGroup({ samplerTypes: {} }, program, {}, pipeline)
        assert.equal(bg.entries[0].resource, nearestSampler)
    })
})

test('compiler.js compileGraphFor ignores array graph options and array pipeline handles', () => {
    const source = 'search synth\nscene(mesh("box")).write(o0)\nrender(o0)'
    const arrayGraph = Object.assign([], { passes: [], id: 'spoof' })
    const compiled = compileGraphFor(null, source, { graph: arrayGraph })
    assert.ok(compiled && !Array.isArray(compiled))
    assert.notEqual(compiled, arrayGraph)
    assert.equal(Array.isArray(compiled.passes), true)

    const arrayPipeline = Object.assign([], { width: 123, height: 456 })
    const compiledFromArrayPipe = compileGraphFor(arrayPipeline, source)
    assert.ok(compiledFromArrayPipe && !Array.isArray(compiledFromArrayPipe))
    assert.equal(compiledFromArrayPipe._isScene, true)
})

test('compiler.js ignores buffer views as scene graph records and pipeline handles', () => {
    const source = 'search synth\nscene(mesh("box")).write(o0)\nrender(o0)'
    for (const view of [new Uint8Array(1), new DataView(new ArrayBuffer(1))]) {
        Object.defineProperties(view, {
            graph: { get() { throw new Error('read graph') } },
            width: { get() { throw new Error('read width') } },
        })
        assert.equal(compileGraphFor(null, source, { graph: view })._isScene, true)
        assert.equal(compileGraphFor(view, source, view)._isScene, true)
        assert.equal(swapGraph(view, {}), false)
        assert.equal(Object.hasOwn(view, 'swapRefusal'), false)
        let initialized = false
        assert.equal(swapGraph({ runPendingLifecycleInits() { initialized = true } }, view), false)
        assert.equal(initialized, false)
    }
})

test('compiler.js snapshots the accepted graph and texture collector once per swap', () => {
    const accepted = { stepStateKeys: {} }
    const ids = new Set(['color'])
    let graphReads = 0
    let collectorReads = 0
    let installed, pruned
    const pipeline = {
        get graph() { return ++graphReads === 1 ? accepted : {} },
        set graph(value) { installed = value },
        get collectGraphTextureIds() {
            collectorReads++
            return function () { assert.equal(this, pipeline); return ids }
        },
        createSurfaces() {},
        collectDefaultUniforms() { return {} },
        recreateTextures() {},
        initAsyncEffects() {},
        pruneReplacedResources(value) { pruned = value },
    }
    const next = {}
    assert.equal(swapGraph(pipeline, next), true)
    assert.equal(installed, next)
    assert.equal(pipeline.previousStepStateKeys, accepted.stepStateKeys)
    assert.equal(pruned, ids)
    assert.equal(graphReads, 1)
    assert.equal(collectorReads, 1)
})

test('compiler.js a failed swap preserves the refusal and cleanup despite unreadable diagnostics', t => {
    const messages = []
    t.mock.method(console, 'error', (_, message) => messages.push(message))
    const diagnostics = [null, { severity: 'error', message: 'bad scene' }]
    Object.defineProperty(diagnostics, 0, { get() { throw new Error('bad slot') } })
    const failure = { code: 'ERR_COMPILATION_FAILED', diagnostics }
    const graph = {}
    const pruned = []
    const pipeline = {
        graph,
        runPendingLifecycleInits() { throw failure },
        pruneUnreferencedPrograms(accepted) { pruned.push(accepted) },
    }
    assert.equal(swapGraph(pipeline, {}), false)
    assert.equal(pipeline.swapRefusal, failure)
    assert.equal(pruned.length, 1)
    assert.equal(pruned[0], graph)
    assert.deepEqual(messages, ['bad scene'])
})

test('compiler.js recompilation reports only the original own error slots', t => {
    const messages = []
    t.mock.method(console, 'error', (_, message) => messages.push(message))
    const errors = [{
        get message() {
            errors.push('appended')
            return 'bad pass'
        },
    }]
    errors[2] = 'last'
    Object.setPrototypeOf(errors, Object.assign(Object.create(Array.prototype), { 1: 'inherited' }))
    for (const code of ['ERR_EXPANSION_FAILED', 'ERR_VOLUME_ATLAS_SIZE']) {
        errors.length = 3
        const opts = { get graph() { throw { code, errors } } }
        assert.equal(compileGraphFor({}, '', opts), null)
    }
    assert.deepEqual(messages, ['bad pass; last', 'bad pass; last'])
})
