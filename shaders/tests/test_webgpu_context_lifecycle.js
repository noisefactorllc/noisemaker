import assert from 'node:assert/strict'
import test from 'node:test'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

function fixture() {
    const device = { queue: {}, addEventListener() {} }
    const context = {
        configuration: { device },
        getConfiguration() { return this.configuration },
        unconfigure() { this.configuration = null; this.unconfigureCount++ },
        unconfigureCount: 0
    }
    return { backend: new WebGPUBackend(device, context), context, device }
}

test('disposing an old WebGPU backend preserves a replacement canvas configuration', () => {
    const { backend, context } = fixture()
    const replacementDevice = { queue: {} }
    context.configuration = { device: replacementDevice }
    let released = false
    backend.activeUniformBuffers.push({ destroy() { released = true } })
    backend.destroy()
    assert.equal(context.getConfiguration().device, replacementDevice)
    assert.equal(context.unconfigureCount, 0)
    assert.equal(released, true, 'old GPU resources must still be released')
    assert.equal(backend.context, null)
})

test('disposing the configured WebGPU backend releases its canvas', () => {
    const { backend, context } = fixture()
    backend.destroy()
    assert.equal(context.getConfiguration(), null)
    assert.equal(context.unconfigureCount, 1)
})

test('disposing an already unconfigured WebGPU backend is safe', () => {
    const { backend, context } = fixture()
    context.configuration = null
    backend.destroy()
    assert.equal(context.getConfiguration(), null)
})

test('WebGPU contexts without configuration inspection retain their cleanup behavior', () => {
    const { backend, context } = fixture()
    context.getConfiguration = undefined
    backend.destroy()
    assert.equal(context.unconfigureCount, 1)
})

function textureFixture(t) {
    const { backend, device } = fixture()
    const previous = globalThis.GPUTextureUsage
    globalThis.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 }
    t.after(() => {
        if (previous === undefined) delete globalThis.GPUTextureUsage
        else globalThis.GPUTextureUsage = previous
    })
    const copies = []
    const scaled = []
    device.createTexture = ({ usage }) => ({ usage, createView() { return {} } })
    device.createCommandEncoder = () => ({
        copyTextureToTexture(src, dst, size) { copies.push({ src: src.texture, dst: dst.texture, size }) },
        finish() { return {} }
    })
    device.queue.submit = () => {}
    device.queue.writeTexture = () => {}
    backend.copyTextureScaled = (src, dst) => scaled.push([src, dst])
    return { backend, copies, scaled }
}

test('WebGPU copyTexture resamples incompatible 2D textures instead of issuing invalid copies', t => {
    const { backend, copies, scaled } = textureFixture(t)
    const spec = { width: 64, height: 64, format: 'rgba16f' }
    const src = backend.createTexture('src', spec)
    const dst = backend.createTexture('dst', { ...spec, format: 'rgba16float' })
    backend.createTexture('otherFormat', { ...spec, format: 'rgba8' })
    backend.createTexture('noSrc', { ...spec, usage: ['render', 'sample', 'copyDst'] })
    backend.createTexture('noDst', { ...spec, usage: ['render', 'sample', 'copySrc'] })
    backend.createTexture('small', { ...spec, width: 32 })
    backend.createTexture('mips', { ...spec, mipmaps: true })
    backend.uploadDataTexture('data', new Float32Array(64 * 64 * 4), 64, 64)
    backend.createTexture('dst32', { ...spec, format: 'rgba32f' })

    backend.copyTexture('src', 'dst')
    const fallback = [
        ['otherFormat', 'dst'], ['noSrc', 'dst'], ['src', 'noDst'],
        ['src', 'small'], ['mips', 'dst'], ['data', 'dst32']
    ]
    for (const [from, to] of fallback) backend.copyTexture(from, to)
    assert.deepEqual(scaled, fallback)
    assert.deepEqual(copies, [{ src, dst, size: [64, 64, 1] }])
})

test('WebGPU copyTexture copies the full volume and rejects incompatible 3D targets', t => {
    const { backend, copies, scaled } = textureFixture(t)
    const spec = { width: 16, height: 16, depth: 16, format: 'rgba16f' }
    const src = backend.createTexture3D('src', spec)
    const dst = backend.createTexture3D('dst', spec)
    backend.copyTexture('src', 'dst')
    assert.deepEqual(copies, [{ src, dst, size: [16, 16, 16] }])

    const warning = t.mock.method(console, 'warn', () => {})
    backend.createTexture('flat', spec)
    backend.copyTexture('src', 'flat')
    backend.copyTexture('flat', 'dst')
    for (const change of [{ depth: 8 }, { width: 8 }, { format: 'rgba8' }, { usage: ['sample', 'copySrc'] }]) {
        backend.createTexture3D('other', { ...spec, ...change })
        backend.copyTexture('src', 'other')
    }
    assert.equal(copies.length, 1)
    assert.deepEqual(scaled, [])
    assert.equal(warning.mock.callCount(), 6)
})

function singleOutputFixture() {
    const { backend, device } = fixture()
    const passes = []
    const formats = []
    device.createRenderPipeline = descriptor => {
        formats.push(descriptor.fragment.targets[0].format)
        return {}
    }
    backend.getDepthTexture = () => ({ createView() { return {} } })
    backend.createBindGroup = () => ({})
    backend.commandEncoder = {
        beginRenderPass(descriptor) {
            passes.push(descriptor)
            return { setPipeline() {}, setBindGroup() {}, setViewport() {}, draw() {}, end() {} }
        }
    }
    const program = { module: {}, vertexModule: {}, pipelineCache: new Map() }
    const target = { view: {}, width: 64, height: 64 }
    backend.textures.set('target', target)
    const draw = pass => backend.executeRenderPass({ outputs: { color: 'target' }, ...pass }, program, {})
    return { draw, passes, formats, program, target }
}

test('single-output WebGPU meshes load accumulated depth only for clear false', () => {
    const { draw, passes, formats, target } = singleOutputFixture()
    target.format = 'rgba16f'
    const mesh = { drawMode: 'triangles', count: 3 }
    draw(mesh)
    draw({ ...mesh, clear: true })
    draw({ ...mesh, clear: false })
    assert.deepEqual(passes.map(p => p.depthStencilAttachment.depthLoadOp), ['clear', 'clear', 'load'])
    assert.deepEqual(formats, ['rgba16float'])
})

test('single-output WebGPU pipelines resolve target and program formats in order', () => {
    const { draw, passes, formats, target, program } = singleOutputFixture()
    draw({})
    program.outputFormat = 'rg16f'
    draw({})
    target.format = 'rgba8'
    draw({})
    target.gpuFormat = 'bgra8unorm'
    draw({})
    assert.deepEqual(formats, ['rgba16float', 'rg16float', 'rgba8unorm', 'bgra8unorm'])
    assert.ok(passes.every(p => !p.depthStencilAttachment))
})
