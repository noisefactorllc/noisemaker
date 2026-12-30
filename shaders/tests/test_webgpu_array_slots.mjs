import assert from 'node:assert/strict'
import test from 'node:test'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

function backend(values = {}) {
    return Object.assign(Object.create(WebGPUBackend.prototype), values)
}

function withArrayGuards(run) {
    const slot = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    const iterator = Array.prototype[Symbol.iterator]
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited array setter') }
        })
        Array.prototype[Symbol.iterator] = () => { throw new Error('array iterator') }
        return run()
    } finally {
        Array.prototype[Symbol.iterator] = iterator
        if (slot) Object.defineProperty(Array.prototype, '0', slot)
        else delete Array.prototype[0]
    }
}

const source = `
    @group(0) @binding(2) var<storage, read> values: array<f32>;
    @group(0) @binding(5) var<storage, read> other: array<f32>;
    fn helper() { let result = values[0]; }
    @compute @workgroup_size(1) fn main() {
        for (var i = 0; i < 2; i++) { let other = i; helper(); }
    }
`

test('entry points resolve helper calls and local scopes through own binding slots', () => {
    const gpu = backend()
    const bindings = new Array(2)
    const proto = Object.create(Array.prototype)
    Object.defineProperty(proto, '0', { get() { throw new Error('inherited binding') } })
    Object.setPrototypeOf(bindings, proto)
    bindings[1] = { name: 'values', binding: 2 }
    bindings.map = () => { throw new Error('shadow map') }
    const selected = withArrayGuards(() => gpu.parseEntryPointBindings(source, bindings))
    assert.deepEqual(selected.get('main'), new Set([2]))
})

test('shader binding discovery keeps both storage declarations', () => {
    const gpu = backend()
    const bindings = withArrayGuards(() => gpu.parseShaderBindings(source))
    assert.deepEqual(bindings.map(b => b.binding), [2, 5])
})

test('nested and array field offsets survive guarded source and layout arrays', () => {
    const gpu = backend()
    const body = 'items: array<Item, 2>, item: Item, bias: f32'
    const wgsl = 'struct Item { direction: vec4f } struct Params { ' + body + ' }'
    const sources = [wgsl]
    sources.filter = () => { throw new Error('shadow filter') }
    const layout = withArrayGuards(() => gpu.getBindingStructLayout({ _wgslSources: sources }, 'Params'))
    assert.deepEqual(layout.entries.map(e => [e.name, e.offset]), [
        ['items[0].direction', 0], ['items[1].direction', 16], ['item.direction', 32], ['bias', 48]
    ])
    assert.equal(withArrayGuards(() => gpu.computeWgslStructSize(body, wgsl)), 64)
    const shader = wgsl + ' var<uniform> params: Params;'
    assert.equal(withArrayGuards(() => gpu.parseDeclaredUniformBufferSize(shader)), 64)
})

test('uniform readers append named, annotated, packed and component layouts', () => {
    const gpu = backend()
    const params = 'struct Params { color: vec4f, } var<uniform> params: Params; let tint = params.color.xy;'
    const annotated = 'struct Params { color: vec4f, // (red, green, blue, alpha)\n}'
    const byte = withArrayGuards(() => gpu.parseWgslStructByteLayout(params))
    assert.equal(byte[0].name, 'color')
    const named = withArrayGuards(() => gpu.parseNamedStructLayout(annotated))
    assert.deepEqual(named.map(e => e.name), ['red', 'green', 'blue', 'alpha'])
    const access = withArrayGuards(() => gpu.parseParamsAccessLayout(params))
    assert.equal(access[0].components, 'xy')
    const packed = withArrayGuards(() => gpu.parsePackedUniformLayout('let time = uniforms.data[0].x;'))
    assert.equal(packed[0].name, 'time')
})

test('mesh staging reuses published handles and destroys every partial allocation on failure', () => {
    const previous = globalThis.GPUTextureUsage
    globalThis.GPUTextureUsage = { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4, STORAGE_BINDING: 8 }
    try {
        let created = 0, writes = 0, destroyed = 0
        const gpu = backend({
            textures: new Map(),
            device: {
                createTexture() {
                    created++
                    return { createView: () => ({}), destroy() { destroyed++ } }
                },
                queue: { writeTexture() { if (++writes === 8) throw new Error('upload failed') } }
            }
        })
        const data = new Float32Array(4)
        const upload = id => withArrayGuards(() => gpu.uploadMeshData(id, data, data, data, 1, 1, 1))
        assert.equal(upload('mesh').success, true)
        assert.equal(upload('mesh').success, true)
        assert.equal(created, 3)
        assert.throws(() => upload('second'), /upload failed/)
        assert.equal(destroyed, 2)
        assert.equal(gpu.textures.size, 3)
    } finally {
        if (previous === undefined) delete globalThis.GPUTextureUsage
        else globalThis.GPUTextureUsage = previous
    }
})

test('frame recycling keeps reverse order and skips inherited buffers', () => {
    const active = [{ size: 8 }, , { size: 16 }]
    const proto = Object.create(Array.prototype)
    Object.defineProperty(proto, '1', { get() { throw new Error('inherited buffer') } })
    Object.setPrototypeOf(active, proto)
    const gpu = backend({
        activeUniformBuffers: active, uniformBufferPool: [],
        device: { createCommandEncoder: () => ({}) }
    })
    withArrayGuards(() => gpu.beginFrame())
    assert.deepEqual(gpu.uniformBufferPool.map(b => b.size), [16, 8])
    assert.equal(active.length, 0)
})

test('queued reads and retired depth textures bypass inherited setters', async () => {
    let destroyed = 0
    const gpu = backend({
        context: {}, colorOutput: 'display-p3',
        device: { queue: { onSubmittedWorkDone: () => Promise.resolve() } }
    })
    withArrayGuards(() => gpu.retireDepthTexture({ destroy() { destroyed++ } }))
    const pending = withArrayGuards(() => gpu.readCanvasCopy())
    withArrayGuards(() => gpu.releaseColorOutput('released for test'))
    await assert.rejects(pending, /released for test/)
    assert.equal(destroyed, 1)
    assert.equal(gpu._retiredDepthTextures.length, 0)
})

test('replaced storage is destroyed only after submission finishes', async () => {
    const previous = globalThis.GPUBufferUsage
    globalThis.GPUBufferUsage = { STORAGE: 1, COPY_SRC: 2, COPY_DST: 4 }
    try {
        let destroyed = 0
        const old = { size: 256, destroy() { destroyed++ } }
        const gpu = backend({
            storageBuffers: new Map([['output_buffer', old]]),
            retiredStorageBuffers: [],
            device: { createBuffer: ({ size }) => ({ size }) },
            queue: { submit() {}, onSubmittedWorkDone: () => Promise.resolve() },
            commandEncoder: { finish: () => ({}) }
        })
        const state = { screenWidth: 8, screenHeight: 8 }
        const buffer = withArrayGuards(() => gpu.createStorageBuffer({ name: 'output_buffer' }, {}, state))
        assert.equal(buffer.size, 1024)
        assert.equal(gpu.retiredStorageBuffers[0], old)
        withArrayGuards(() => gpu.endFrame())
        assert.equal(destroyed, 0)
        await Promise.resolve()
        assert.equal(destroyed, 1)
        assert.equal(gpu.retiredStorageBuffers.length, 0)
    } finally {
        if (previous === undefined) delete globalThis.GPUBufferUsage
        else globalThis.GPUBufferUsage = previous
    }
})
