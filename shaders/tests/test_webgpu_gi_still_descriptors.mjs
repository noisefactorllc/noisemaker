import assert from 'node:assert/strict'
import test from 'node:test'
import { WebGPUBackend, extractWgslStructBody } from '../src/runtime/backends/webgpu.js'
import { GiRenderer, guideSize } from '../src/rendering/gi-renderer.js'
import { KeptMeans, programReads } from '../src/rendering/still-surfaces.js'

function withInheritedAccessor(key, run) {
    const prior = Object.getOwnPropertyDescriptor(Object.prototype, key)
    try {
        Object.defineProperty(Object.prototype, key, {
            __proto__: null, configurable: true, value() { throw new Error('inherited accessor') }
        })
        return run()
    } finally {
        delete Object.prototype[key]
        if (prior) Object.defineProperty(Object.prototype, key, prior)
    }
}

test('WGSL parsing and pool compaction define data slots without inherited accessors', () => {
    const backend = new WebGPUBackend({})
    backend.uniformBufferPool = [{ size: 8 }, { size: 4 }]
    const body = withInheritedAccessor('get', () => extractWgslStructBody('struct S { a:f32 }', 'S'))
    assert.equal(body.trim(), 'a:f32')
    const buffer = withInheritedAccessor('set', () => backend.getBufferFromPool(8))
    assert.equal(buffer.size, 8)
    assert.deepEqual(backend.uniformBufferPool, [{ size: 4 }])
})

test('frame export queue copies options without consulting inherited get', () => {
    const backend = new WebGPUBackend({ queue: {} })
    const queue = withInheritedAccessor('get', () => backend.createFrameExportQueue({ slots: 2 }))
    assert.equal(queue._slots.length, 2)
})

test('absent array uniforms get zero-filled values independent of inherited iteration', () => {
    const backend = new WebGPUBackend({})
    let captured
    backend.createSingleUniformBuffer = value => { captured = value }
    backend.createBindGroupFromEntries = () => ({})
    const program = { bindings: [{ group: 0, binding: 0, type: 'uniform', name: 'u', typeDecl: 'array<f32, 2>' }] }
    const pipeline = { getBindGroupLayout() { return {} } }
    withInheritedAccessor(Symbol.iterator, () => backend.createBindGroup({}, program, {}, pipeline))
    assert.deepEqual(captured, [0, 0])
})

test('guide size and world scene copies tolerate inherited get and set', () => {
    const gi = new GiRenderer({ textures: new Map(), createTexture() {}, destroyTexture() {}, uploadDataTexture() {} }, 'glsl', 'world')
    let prepared
    gi.world = { prepare(scene) { prepared = scene }, release() {} }
    gi._place = () => {} // Keep the world copy independent of matrix placement.
    assert.deepEqual(withInheritedAccessor('get', () => guideSize(64, 64, [])), guideSize(64, 64))
    withInheritedAccessor('set', () => gi.prepare({ intensity: 1, radius: 4 }, [], new Map(), {},
        64, 64, false, { extra: 'kept' }))
    assert.equal(prepared.extra, 'kept')
})

test('still surface reads and held columns define own data slots', () => {
    const program = { glsl: 'uniform float u_a; void main() {}' }
    assert.deepEqual(withInheritedAccessor('get', () => programReads(program)), new Set(['u_a']))
    const means = new KeptMeans(null)
    assert.equal(withInheritedAccessor('set', () => means.due(0, 'o0', [1, 1], [0, 0], {})), true)
    assert.ok(Object.hasOwn(means._columns, 0))
})

test('mipmap generation caches the bind group in an own slot', () => {
    const render = { setPipeline() {}, setViewport() {}, setBindGroup() {}, draw() {}, end() {} }
    const backend = new WebGPUBackend({
        createBindGroup: options => options,
        createCommandEncoder: () => ({ beginRenderPass: () => render, finish() {} }),
        queue: { submit() {} }
    })
    backend.getResamplePipeline = () => ({ getBindGroupLayout() {} })
    const tex = { mipmaps: true, mipLevels: 2, mipViews: [{}, {}], gpuFormat: 'rgba8unorm', width: 4, height: 4 }
    backend.textures.set('mip', tex)
    withInheritedAccessor('get', () => backend.generateMipmaps(['mip']))
    assert.equal(tex.mipBindGroups[1].entries[0].resource, tex.mipViews[0])
})
