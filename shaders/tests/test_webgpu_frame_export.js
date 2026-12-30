import assert from 'node:assert/strict'
import test from 'node:test'

import { FrameExportQueue } from '../src/runtime/frame-export.js'
import { WebGPUFrameExportAdapter } from '../src/runtime/backends/webgpu-frame-export.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

const GPU = Object.freeze({
    GPUTextureUsage: Object.freeze({
        COPY_SRC: 0x01,
        RENDER_ATTACHMENT: 0x02
    }),
    GPUBufferUsage: Object.freeze({
        MAP_READ: 0x04,
        COPY_DST: 0x08
    }),
    GPUMapMode: Object.freeze({ READ: 0x10 }),
    GPUShaderStage: Object.freeze({ FRAGMENT: 0x20 })
})

const DESCRIPTOR = Object.freeze({
    width: 65,
    height: 2,
    format: 'rgba8unorm',
    colorSpace: 'srgb',
    alphaMode: 'straight',
    fps: 60
})

class FakeTexture {
    constructor(device, descriptor, kind = 'resolve') {
        this.device = device
        this.descriptor = descriptor
        this.kind = kind
        this.destroyCount = 0
        this.view = null
    }

    createView(descriptor = undefined) {
        this.device._call('createTextureView', this, descriptor)
        this.view = { texture: this, descriptor }
        return this.view
    }

    destroy() {
        this.device._call('destroyTexture', this)
        this.destroyCount++
    }
}

class FakeBuffer {
    constructor(device, descriptor) {
        this.device = device
        this.descriptor = descriptor
        this.bytes = new Uint8Array(descriptor.size)
        this.mapRequests = []
        this.getMappedRangeCount = 0
        this.unmapCount = 0
        this.destroyCount = 0
    }

    mapAsync(mode) {
        this.device._call('mapAsync', this, mode)
        let resolve
        let reject
        const promise = new Promise((onResolve, onReject) => {
            resolve = onResolve
            reject = onReject
        })
        const request = { promise, resolve, reject }
        this.mapRequests.push(request)
        return promise
    }

    getMappedRange() {
        this.device._call('getMappedRange', this)
        this.getMappedRangeCount++
        return this.bytes.buffer
    }

    unmap() {
        this.device._call('unmap', this)
        this.unmapCount++
    }

    destroy() {
        this.device._call('destroyBuffer', this)
        this.destroyCount++
    }
}

class FakeRenderPass {
    constructor(device, descriptor) {
        this.device = device
        this.descriptor = descriptor
    }

    setPipeline(pipeline) { this.device._call('setPipeline', this, pipeline) }
    setBindGroup(index, bindGroup) { this.device._call('setBindGroup', this, index, bindGroup) }
    draw(...args) { this.device._call('draw', this, ...args) }
    end() { this.device._call('endRenderPass', this) }
}

class FakeCommandEncoder {
    constructor(device) {
        this.device = device
    }

    beginRenderPass(descriptor) {
        this.device._call('beginRenderPass', this, descriptor)
        const pass = new FakeRenderPass(this.device, descriptor)
        this.device.created.renderPasses.push(pass)
        return pass
    }

    copyTextureToBuffer(source, destination, size) {
        this.device._call('copyTextureToBuffer', this, source, destination, size)
    }

    finish() {
        this.device._call('finish', this)
        return { encoder: this }
    }
}

class FakeDevice {
    constructor() {
        this.calls = []
        this.failMethod = null
        this.created = {
            bindGroupLayouts: [],
            shaderModules: [],
            pipelineLayouts: [],
            renderPipelines: [],
            textures: [],
            buffers: [],
            bindGroups: [],
            encoders: [],
            renderPasses: []
        }
        this.queue = {
            submit: commandBuffers => {
                this._call('submit', commandBuffers)
            }
        }
    }

    _call(name, ...args) {
        this.calls.push([name, ...args])
        if (this.failMethod === name) {
            this.failMethod = null
            throw new Error(`${name} failed`)
        }
    }

    createBindGroupLayout(descriptor) {
        this._call('createBindGroupLayout', descriptor)
        const value = { descriptor, kind: 'bind-group-layout' }
        this.created.bindGroupLayouts.push(value)
        return value
    }

    createShaderModule(descriptor) {
        this._call('createShaderModule', descriptor)
        const value = { descriptor, kind: 'shader-module' }
        this.created.shaderModules.push(value)
        return value
    }

    createPipelineLayout(descriptor) {
        this._call('createPipelineLayout', descriptor)
        const value = { descriptor, kind: 'pipeline-layout' }
        this.created.pipelineLayouts.push(value)
        return value
    }

    createRenderPipeline(descriptor) {
        this._call('createRenderPipeline', descriptor)
        const value = { descriptor, kind: 'render-pipeline' }
        this.created.renderPipelines.push(value)
        return value
    }

    createTexture(descriptor) {
        this._call('createTexture', descriptor)
        const value = new FakeTexture(this, descriptor)
        this.created.textures.push(value)
        return value
    }

    createBuffer(descriptor) {
        this._call('createBuffer', descriptor)
        const value = new FakeBuffer(this, descriptor)
        this.created.buffers.push(value)
        return value
    }

    createBindGroup(descriptor) {
        this._call('createBindGroup', descriptor)
        const value = { descriptor, kind: 'bind-group' }
        this.created.bindGroups.push(value)
        return value
    }

    createCommandEncoder() {
        this._call('createCommandEncoder')
        const value = new FakeCommandEncoder(this)
        this.created.encoders.push(value)
        return value
    }
}

function makeSource(device, width = DESCRIPTOR.width, height = DESCRIPTOR.height) {
    const handle = new FakeTexture(device, {
        size: { width, height, depthOrArrayLayers: 1 },
        format: 'rgba16float',
        usage: 0
    }, 'source')
    return {
        handle,
        view: handle.createView(),
        width,
        height,
        gpuFormat: 'rgba16float'
    }
}

function makeHarness(descriptor = DESCRIPTOR) {
    const device = new FakeDevice()
    const source = makeSource(device, descriptor.width, descriptor.height)
    device.calls.length = 0
    const backend = {
        device,
        queue: device.queue,
        textures: new Map([['source', source]])
    }
    return {
        device,
        source,
        backend,
        adapter: new WebGPUFrameExportAdapter(backend, GPU)
    }
}

function callsNamed(device, name) {
    return device.calls.filter(call => call[0] === name)
}

async function fulfillLastMap(slot) {
    slot.buffer.mapRequests.at(-1).resolve()
    await Promise.resolve()
    await Promise.resolve()
}

async function rejectLastMap(slot, error) {
    slot.buffer.mapRequests.at(-1).reject(error)
    await Promise.resolve()
    await Promise.resolve()
}

test('descriptor validation is exact and happens before WebGPU allocation', () => {
    const invalid = [
        null,
        {},
        { ...DESCRIPTOR, width: 0 },
        { ...DESCRIPTOR, width: 1.5 },
        { ...DESCRIPTOR, height: -1 },
        { ...DESCRIPTOR, height: Number.MAX_SAFE_INTEGER },
        { ...DESCRIPTOR, format: 'rgba8' },
        { ...DESCRIPTOR, format: 'rgba16f' },
        { ...DESCRIPTOR, colorSpace: 'rec2020' },
        { ...DESCRIPTOR, alphaMode: 'unpremultiplied' },
        { ...DESCRIPTOR, fps: 0 },
        { ...DESCRIPTOR, fps: Infinity }
    ]

    for (const descriptor of invalid) {
        const { device, adapter } = makeHarness()
        assert.throws(() => adapter.createSlot(0, descriptor), { name: /TypeError|RangeError/ })
        assert.equal(device.created.textures.length, 0)
        assert.equal(device.created.buffers.length, 0)
        assert.equal(device.created.renderPipelines.length, 0)
    }
})

test('half-float export checks device limits including row padding before allocation', () => {
    const descriptor = { ...DESCRIPTOR, format: 'rgba16float', width: 33, height: 1 }
    const { adapter, device } = makeHarness(descriptor)
    device.limits = { maxBufferSize: 264, maxTextureDimension2D: 33 }
    assert.throws(() => adapter.createSlot(0, descriptor), /maxBufferSize/)
    device.limits = { maxBufferSize: 512, maxTextureDimension2D: 32 }
    assert.throws(() => adapter.createSlot(0, descriptor), /maxTextureDimension2D/)
    assert.equal(device.created.buffers.length, 0)
})

test('half-float export keeps signed and bright values, compacts odd rows, and selects the frame gamut', async () => {
    const descriptor = { ...DESCRIPTOR, format: 'rgba16float', width: 33, height: 2 }
    const { adapter, device, backend } = makeHarness(descriptor)
    const slot = adapter.createSlot(0, descriptor)
    const p3 = adapter.createSlot(1, { ...descriptor, colorSpace: 'display-p3' })
    const bytes = adapter.createSlot(2, { ...descriptor, format: 'rgba8unorm' })
    assert.equal(slot.resolveTexture.descriptor.format, 'rgba16float')
    assert.equal(bytes.resolveTexture.descriptor.format, 'rgba8unorm')
    assert.equal(slot.rowStride, 264)
    assert.equal(slot.bytesPerRow, 512)
    assert.equal(slot.bufferSize, 1024)
    for (const [target, gamut, clamp] of [[slot, null, null], [p3, null, 1], [p3, 'p3', 0]]) {
        backend.gamutOf = () => gamut
        adapter.begin(target, 'source')
        const { fragment } = callsNamed(device, 'setPipeline').at(-1)[2].descriptor
        assert.equal(fragment.targets[0].format, 'rgba16float')
        if (clamp !== null) assert.equal(fragment.constants.NM_CLAMP_TO_SRGB, clamp)
        const halves = new Uint16Array(target.buffer.bytes.buffer)
        halves.set([0xc000, 0x3c00, 0x4200, 0x3800], 0)
        halves.set([0xbc00, 0x4000, 0x0000, 0x3c00], 256)
        await fulfillLastMap(target)
        assert.equal(adapter.poll(target), true)
        const frame = adapter.read(target)
        assert.equal(frame.format, 'rgba16float')
        assert.equal(frame.data, target.data)
        assert.equal(frame.data.byteLength, 528)
        const packed = new Uint16Array(frame.data.buffer)
        assert.deepEqual([...packed.slice(0, 4)], [0xc000, 0x3c00, 0x4200, 0x3800])
        assert.deepEqual([...packed.slice(132, 136)], [0xbc00, 0x4000, 0x0000, 0x3c00])
    }
    for (const target of [slot, p3, bytes]) adapter.destroySlot(target)
    assert.equal(adapter._shared, null)
})

test('three slots allocate exact fixed resolve and aligned staging resources', () => {
    const { device, adapter } = makeHarness()
    const slots = [0, 1, 2].map(index => adapter.createSlot(index, DESCRIPTOR))

    assert.equal(device.created.textures.length, 3)
    assert.equal(device.created.buffers.length, 3)
    assert.equal(device.created.renderPipelines.length, 3)
    assert.equal(device.created.shaderModules.length, 1)
    assert.equal(device.created.bindGroupLayouts.length, 1)
    assert.equal(device.created.pipelineLayouts.length, 1)
    assert.equal(new Set(slots.map(slot => slot.data)).size, 3)
    assert.equal(new Set(slots.map(slot => slot.frame)).size, 3)

    for (const [index, slot] of slots.entries()) {
        assert.equal(slot.rowStride, 260)
        assert.equal(slot.bytesPerRow, 512)
        assert.equal(slot.bufferSize, 1024)
        assert.deepEqual(device.created.textures[index].descriptor, {
            size: { width: 65, height: 2, depthOrArrayLayers: 1 },
            format: 'rgba8unorm',
            usage: GPU.GPUTextureUsage.RENDER_ATTACHMENT | GPU.GPUTextureUsage.COPY_SRC
        })
        assert.deepEqual(device.created.buffers[index].descriptor, {
            size: 1024,
            usage: GPU.GPUBufferUsage.COPY_DST | GPU.GPUBufferUsage.MAP_READ
        })
        assert.equal(slot.data.length, 520)
        assert.deepEqual(slot.frame, {
            width: 65,
            height: 2,
            rowStride: 260,
            data: slot.data,
            colorSpace: 'srgb'
        })
    }

    const aligned = { ...DESCRIPTOR, width: 64 }
    const alignedHarness = makeHarness(aligned)
    const alignedSlot = alignedHarness.adapter.createSlot(0, aligned)
    assert.equal(alignedSlot.rowStride, 256)
    assert.equal(alignedSlot.bytesPerRow, 256)
    assert.equal(alignedSlot.bufferSize, 512)
})

test('the resolve shader uses textureLoad, explicit unfilterable-float layout, bottom-up source coordinates, and three alpha variants', () => {
    const { device, adapter } = makeHarness()
    const slots = [
        adapter.createSlot(0, { ...DESCRIPTOR, alphaMode: 'straight' }),
        adapter.createSlot(1, { ...DESCRIPTOR, alphaMode: 'opaque' }),
        adapter.createSlot(2, { ...DESCRIPTOR, alphaMode: 'premultiplied' })
    ]
    const code = device.created.shaderModules[0].descriptor.code

    assert.match(code, /textureLoad\s*\(/)
    assert.match(code, /vec2<i32>\s*\(\s*i32\s*\(\s*position\.x\s*\)\s*,\s*i32\s*\(\s*sourceSize\.y\s*\)\s*-\s*1\s*-\s*i32\s*\(\s*position\.y\s*\)\s*\)/)
    assert.doesNotMatch(code, /sampler/)
    assert.match(code, /vec4<f32>\s*\(\s*color\.rgb\s*,\s*1\.0\s*\)/)
    assert.match(code, /color\.rgb\s*\*\s*color\.a/)

    assert.deepEqual(device.created.bindGroupLayouts[0].descriptor.entries, [{
        binding: 0,
        visibility: GPU.GPUShaderStage.FRAGMENT,
        texture: {
            sampleType: 'unfilterable-float',
            viewDimension: '2d',
            multisampled: false
        }
    }])
    assert.deepEqual(
        device.created.renderPipelines.map(pipeline => pipeline.descriptor.fragment.entryPoint),
        ['straight_main', 'opaque_main', 'premultiplied_main']
    )
    for (const pipeline of device.created.renderPipelines) {
        assert.equal(pipeline.descriptor.fragment.targets[0].format, 'rgba8unorm')
    }
    assert.deepEqual(slots.map(slot => slot.alphaMode), ['straight', 'opaque', 'premultiplied'])
})

test('partial slot allocation failure destroys the resolve texture and leaves shared resources bounded', () => {
    for (const method of ['createTextureView', 'createBuffer']) {
        const { device, adapter } = makeHarness()
        device.failMethod = method

        assert.throws(() => adapter.createSlot(0, DESCRIPTOR), new RegExp(`${method} failed`))
        assert.equal(device.created.textures.length, 1)
        assert.equal(device.created.textures[0].destroyCount, 1)
        assert.equal(device.created.buffers.length, 0)
        assert.equal(device.created.renderPipelines.length, 3)
    }
})

test('begin records resolve then copy then submit then map without awaiting or reading output', () => {
    const { device, adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    const data = slot.data
    const frame = slot.frame
    device.calls.length = 0

    const result = adapter.begin(slot, 'source', 1234)

    assert.equal(result, undefined)
    const names = device.calls.map(call => call[0])
    const beginPass = names.indexOf('beginRenderPass')
    const endPass = names.indexOf('endRenderPass')
    const copy = names.indexOf('copyTextureToBuffer')
    const finish = names.indexOf('finish')
    const submit = names.indexOf('submit')
    const map = names.indexOf('mapAsync')
    assert.ok(beginPass >= 0 && beginPass < endPass)
    assert.ok(endPass < copy && copy < finish && finish < submit && submit < map)
    assert.deepEqual(callsNamed(device, 'draw')[0].slice(2), [3, 1, 0, 0])
    assert.deepEqual(callsNamed(device, 'copyTextureToBuffer')[0].slice(2), [
        { texture: slot.resolveTexture },
        { buffer: slot.buffer, bytesPerRow: 512, rowsPerImage: 2 },
        { width: 65, height: 2, depthOrArrayLayers: 1 }
    ])
    assert.equal(slot.buffer.mapRequests.length, 1)
    assert.equal(slot.buffer.getMappedRangeCount, 0)
    assert.equal(slot.data, data)
    assert.equal(slot.frame, frame)
    assert.equal(slot.state, 'pending')
})

test('source bind groups are cached by texture identity and reset at adapter lifecycle end', async () => {
    const { device, backend, adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)

    adapter.begin(slot, 'source', 1)
    await fulfillLastMap(slot)
    adapter.read(slot)
    adapter.begin(slot, 'source', 2)
    await fulfillLastMap(slot)
    adapter.read(slot)
    assert.equal(device.created.bindGroups.length, 1)

    const other = makeSource(device)
    backend.textures.set('other', other)
    adapter.begin(slot, 'other', 3)
    await fulfillLastMap(slot)
    adapter.read(slot)
    assert.equal(device.created.bindGroups.length, 2)

    adapter.destroySlot(slot)
    const replacement = adapter.createSlot(0, DESCRIPTOR)
    adapter.begin(replacement, 'source', 4)
    assert.equal(device.created.bindGroups.length, 3)
})

test('poll is synchronously false while pending and true only after map fulfillment', async () => {
    const { adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)

    adapter.begin(slot, 'source', 1)
    assert.equal(adapter.poll(slot), false)
    await fulfillLastMap(slot)
    assert.equal(adapter.poll(slot), true)
    assert.equal(adapter.poll(slot), true)
})

test('a map rejection is reported exactly once and leaves the slot reusable', async () => {
    const { adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    const rejection = new Error('mapping rejected')

    adapter.begin(slot, 'source', 1)
    await rejectLastMap(slot, rejection)
    assert.throws(() => adapter.poll(slot), error => error === rejection)
    assert.throws(() => adapter.poll(slot), /pending/i)

    assert.doesNotThrow(() => adapter.begin(slot, 'source', 2))
    await fulfillLastMap(slot)
    assert.equal(adapter.poll(slot), true)
})

test('read copies an aligned mapped frame without creating row subarray views', async () => {
    const descriptor = { ...DESCRIPTOR, width: 64, height: 3 }
    const { adapter } = makeHarness(descriptor)
    const slot = adapter.createSlot(0, descriptor)
    const stableData = slot.data
    const stableFrame = slot.frame

    adapter.begin(slot, 'source', 1)
    for (let index = 0; index < slot.buffer.bytes.length; index++) {
        slot.buffer.bytes[index] = (index * 19 + 7) & 0xff
    }
    const expected = Uint8Array.from(slot.buffer.bytes)
    await fulfillLastMap(slot)

    const originalSubarray = Uint8Array.prototype.subarray
    let subarrayCalls = 0
    let frame
    Uint8Array.prototype.subarray = function (...args) {
        subarrayCalls++
        return originalSubarray.apply(this, args)
    }
    try {
        frame = adapter.read(slot)
    } finally {
        Uint8Array.prototype.subarray = originalSubarray
    }

    assert.equal(subarrayCalls, 0)
    assert.equal(frame, stableFrame)
    assert.equal(frame.data, stableData)
    assert.deepEqual(frame.data, expected)
    assert.equal(slot.buffer.unmapCount, 1)
    assert.equal(slot.state, 'idle')
})

test('read compacts padded rows with at most one whole-frame subarray view and preserves top-down output', async () => {
    const descriptor = { ...DESCRIPTOR, width: 2, height: 4 }
    const { adapter } = makeHarness(descriptor)
    const slot = adapter.createSlot(0, descriptor)
    const stableData = slot.data
    const stableFrame = slot.frame

    adapter.begin(slot, 'source', 1)
    slot.buffer.bytes.fill(0xee)
    slot.buffer.bytes.set([1, 2, 3, 4, 5, 6, 7, 8], 0)
    slot.buffer.bytes.set([11, 12, 13, 14, 15, 16, 17, 18], 256)
    slot.buffer.bytes.set([21, 22, 23, 24, 25, 26, 27, 28], 512)
    slot.buffer.bytes.set([31, 32, 33, 34, 35, 36, 37, 38], 768)
    const mappedBytes = slot.buffer.bytes.slice()
    await fulfillLastMap(slot)
    assert.equal(adapter.poll(slot), true)

    const originalSubarray = Uint8Array.prototype.subarray
    let subarrayCalls = 0
    let frame
    Uint8Array.prototype.subarray = function (...args) {
        subarrayCalls++
        return originalSubarray.apply(this, args)
    }
    try {
        frame = adapter.read(slot)
    } finally {
        Uint8Array.prototype.subarray = originalSubarray
    }

    assert.deepEqual(slot.buffer.bytes, mappedBytes, 'MAP_READ bytes must remain unchanged')
    assert.ok(subarrayCalls <= 1, `expected at most one subarray view, got ${subarrayCalls}`)
    assert.equal(frame, stableFrame)
    assert.equal(frame.data, stableData)
    assert.deepEqual([...frame.data], [
        1, 2, 3, 4, 5, 6, 7, 8,
        11, 12, 13, 14, 15, 16, 17, 18,
        21, 22, 23, 24, 25, 26, 27, 28,
        31, 32, 33, 34, 35, 36, 37, 38
    ])
    assert.equal(frame.rowStride, 8)
    assert.equal(slot.buffer.unmapCount, 1)
    assert.equal(slot.state, 'idle')
})

test('a completed slot reuses all GPU and CPU resources for the next submission', async () => {
    const { device, adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    const resources = [slot.resolveTexture, slot.resolveView, slot.buffer, slot.data, slot.frame]

    for (let sequence = 0; sequence < 2; sequence++) {
        adapter.begin(slot, 'source', sequence)
        await fulfillLastMap(slot)
        adapter.read(slot)
    }

    assert.deepEqual(
        [slot.resolveTexture, slot.resolveView, slot.buffer, slot.data, slot.frame],
        resources
    )
    assert.equal(device.created.textures.length, 1)
    assert.equal(device.created.buffers.length, 1)
    assert.equal(slot.buffer.mapRequests.length, 2)
    assert.equal(slot.buffer.unmapCount, 2)
})

test('begin validates own source extents and reports the dimensions it checked', () => {
    const { adapter, backend } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    const source = backend.textures.get('source')
    let reads = 0
    backend.textures.set('changing', {
        ...source,
        get width() { return ++reads === 1 ? 0 : source.width }
    })
    assert.throws(() => adapter.begin(slot, 'changing'), /source extent 0x/)
    assert.equal(reads, 1)
    const inherited = Object.assign(Object.create({ height: source.height }), source)
    delete inherited.height
    backend.textures.set('inherited-size', inherited)
    assert.throws(() => adapter.begin(slot, 'inherited-size'), /extent/)
    adapter.destroySlot(slot)
})

test('begin invokes the validated map continuation with its original receiver', () => {
    const { adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    let reads = 0
    const pending = {
        get then() {
            assert.equal(++reads, 1)
            return function (resolve) {
                assert.equal(this, pending)
                resolve()
            }
        }
    }
    slot.buffer.mapAsync = () => pending
    adapter.begin(slot, 'source')
    assert.equal(adapter.poll(slot), true)
    adapter.destroySlot(slot)
})

test('read captures the padded row count once', async () => {
    const descriptor = { ...DESCRIPTOR, width: 2, height: 2 }
    const { adapter } = makeHarness(descriptor)
    const slot = adapter.createSlot(0, descriptor)
    adapter.begin(slot, 'source')
    slot.buffer.bytes.set([1, 2, 3, 4], 256)
    await fulfillLastMap(slot)
    let reads = 0
    Object.defineProperty(slot, 'height', { get() { return ++reads === 1 ? 2 : 1 } })
    adapter.read(slot)
    assert.deepEqual([...slot.data.slice(8, 12)], [1, 2, 3, 4])
    assert.equal(reads, 1)
    adapter.destroySlot(slot)
})

test('missing or mismatched source textures fail before command encoding and remain reusable', () => {
    const { device, backend, adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    const wrongSize = makeSource(device, DESCRIPTOR.width - 1, DESCRIPTOR.height)
    backend.textures.set('wrong-size', wrongSize)
    device.calls.length = 0

    assert.throws(() => adapter.begin(slot, 'missing', 1), /not found/i)
    assert.throws(() => adapter.begin(slot, 'wrong-size', 2), /extent/i)
    const source = backend.textures.get('source')
    for (const key of ['handle', 'view']) {
        const inherited = Object.assign(Object.create({ [key]: source[key] }), source)
        delete inherited[key]
        backend.textures.set('inherited', inherited)
        assert.throws(() => adapter.begin(slot, 'inherited'), /not found/i)
    }
    assert.equal(callsNamed(device, 'createCommandEncoder').length, 0)
    assert.doesNotThrow(() => adapter.begin(slot, 'source', 3))
})

test('encoder, pass, copy, submit, and map initiation failures leave the slot reusable', () => {
    for (const method of [
        'createCommandEncoder',
        'beginRenderPass',
        'setPipeline',
        'copyTextureToBuffer',
        'finish',
        'submit',
        'mapAsync'
    ]) {
        const { device, adapter } = makeHarness()
        const slot = adapter.createSlot(0, DESCRIPTOR)
        device.failMethod = method

        assert.throws(() => adapter.begin(slot, 'source', 1), new RegExp(`${method} failed`))
        assert.equal(slot.state, 'idle')
        assert.doesNotThrow(() => adapter.begin(slot, 'source', 2))
    }
})

test('truncated WebGPU maps fail without publishing stale aligned or padded pixels', async () => {
    for (const descriptor of [DESCRIPTOR, { ...DESCRIPTOR, width: 64 }]) {
        const { adapter } = makeHarness(descriptor)
        const slot = adapter.createSlot(0, descriptor)
        adapter.begin(slot, 'source', 1)
        await fulfillLastMap(slot)
        slot.buffer.bytes = new Uint8Array(0)
        assert.throws(() => adapter.read(slot), RangeError)
        assert.equal(slot.buffer.unmapCount, 1)
        assert.equal(slot.state, 'idle')
    }
})

test('read failure unmaps and returns the slot to idle for failure isolation', async () => {
    const { device, adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    adapter.begin(slot, 'source', 1)
    await fulfillLastMap(slot)
    device.failMethod = 'getMappedRange'

    assert.throws(() => adapter.read(slot), /getMappedRange failed/)
    assert.equal(slot.buffer.unmapCount, 1)
    assert.equal(slot.state, 'idle')
    assert.doesNotThrow(() => adapter.begin(slot, 'source', 2))
})

test('destroySlot is idempotent while idle, pending, or ready and ignores late map callbacks', async () => {
    for (const state of ['idle', 'pending', 'ready']) {
        const { adapter } = makeHarness()
        const slot = adapter.createSlot(0, DESCRIPTOR)

        if (state !== 'idle') adapter.begin(slot, 'source', 1)
        if (state === 'ready') await fulfillLastMap(slot)
        const request = slot.buffer.mapRequests.at(-1)

        adapter.destroySlot(slot)
        adapter.destroySlot(slot)
        assert.equal(slot.resolveTexture.destroyCount, 1)
        assert.equal(slot.buffer.destroyCount, 1)
        assert.equal(slot.destroyed, true)

        if (state === 'pending') {
            request.resolve()
            await Promise.resolve()
            await Promise.resolve()
            assert.equal(slot.state, 'destroyed')
        }
        assert.throws(() => adapter.poll(slot), /usable/i)
        assert.throws(() => adapter.begin(slot, 'source', 2), /usable/i)
    }
})

test('backend factory returns FrameExportQueue with three slots and preserves the shared 2-8 validation', () => {
    const device = new FakeDevice()
    const backend = Object.create(WebGPUBackend.prototype)
    backend.device = device
    backend.queue = device.queue
    backend.textures = new Map()

    const defaultQueue = backend.createFrameExportQueue({ gpuConstants: GPU })
    const overrideQueue = backend.createFrameExportQueue({ slots: 2, gpuConstants: GPU })

    assert.ok(defaultQueue instanceof FrameExportQueue)
    assert.ok(defaultQueue.adapter instanceof WebGPUFrameExportAdapter)
    assert.equal(defaultQueue._slots.length, 3)
    assert.equal(overrideQueue._slots.length, 2)
    assert.throws(() => backend.createFrameExportQueue({ slots: 1, gpuConstants: GPU }), RangeError)
    assert.throws(() => backend.createFrameExportQueue({ slots: 9, gpuConstants: GPU }), RangeError)
})

test('a display-p3 slot resolves through the Display P3 conversion in its own pipelines, and every frame names its color space', async () => {
    const { device, backend, adapter } = makeHarness()
    const srgb = adapter.createSlot(0, DESCRIPTOR)
    const p3 = adapter.createSlot(1, { ...DESCRIPTOR, colorSpace: 'display-p3', alphaMode: 'premultiplied' })
    const p3Again = adapter.createSlot(2, { ...DESCRIPTOR, colorSpace: 'display-p3', alphaMode: 'premultiplied' })

    // The srgb module and pipelines are as before; display-p3 adds one module,
    // and a clamped and an unclamped pipeline for each alpha mode it uses.
    assert.equal(device.created.shaderModules.length, 2)
    const [srgbCode, p3Code] = device.created.shaderModules.map(module => module.descriptor.code)
    assert.doesNotMatch(srgbCode, /nmExportDisplayP3|NM_CLAMP_TO_SRGB/)
    assert.match(p3Code, /override NM_CLAMP_TO_SRGB: bool = true;/)
    assert.match(p3Code, /fn straight_main[\s\S]*nmExportDisplayP3Straight\(loadColor\(input\.position\), NM_CLAMP_TO_SRGB\)/)
    assert.match(p3Code, /fn opaque_main[\s\S]*nmExportDisplayP3Premultiplied\(loadColor\(input\.position\), NM_CLAMP_TO_SRGB\)[\s\S]*vec4<f32>\(premultiplied\.rgb, 1\.0\)/)
    assert.match(p3Code, /fn premultiplied_main[\s\S]*nmExportDisplayP3Premultiplied\(loadColor\(input\.position\), NM_CLAMP_TO_SRGB\)/)
    const p3Pipelines = device.created.renderPipelines.filter(pipeline => pipeline.descriptor.fragment.module === device.created.shaderModules[1])
    assert.deepEqual(
        p3Pipelines.map(pipeline => [pipeline.descriptor.fragment.entryPoint, pipeline.descriptor.fragment.constants]),
        [['premultiplied_main', { NM_CLAMP_TO_SRGB: 1 }], ['premultiplied_main', { NM_CLAMP_TO_SRGB: 0 }]]
    )
    for (const pipeline of p3Pipelines) {
        assert.equal(pipeline.descriptor.layout, device.created.pipelineLayouts[0])
        assert.equal(pipeline.descriptor.fragment.targets[0].format, 'rgba8unorm')
    }

    assert.deepEqual([srgb, p3, p3Again].map(slot => slot.frame.colorSpace), ['srgb', 'display-p3', 'display-p3'])

    const pipelineOf = async slot => {
        device.calls.length = 0
        adapter.begin(slot, 'source', 1)
        const pipeline = callsNamed(device, 'setPipeline')[0][2]
        await fulfillLastMap(slot)
        assert.equal(adapter.poll(slot), true)
        return { pipeline, frame: adapter.read(slot) }
    }
    const [clampedPipeline, unclampedPipeline] = p3Pipelines
    assert.equal((await pipelineOf(srgb)).pipeline, device.created.renderPipelines[0])
    const clamped = await pipelineOf(p3)
    assert.deepEqual([clamped.pipeline, clamped.frame.colorSpace], [clampedPipeline, 'display-p3'])
    // A program that declares `gamut p3` skips the clamp, frame by frame.
    backend.gamutOf = () => 'p3'
    assert.equal((await pipelineOf(p3Again)).pipeline, unclampedPipeline)
    assert.equal((await pipelineOf(srgb)).pipeline, device.created.renderPipelines[0])
    backend.gamutOf = () => null
    assert.equal((await pipelineOf(p3)).pipeline, clampedPipeline)
})

test('WebGPUBackend.readPixels computes bytesPerRow and decodes r8unorm, rg8unorm, rg16float, rg32float, and bgra8unorm', async () => {
    const prevBufferUsage = globalThis.GPUBufferUsage
    const prevMapMode = globalThis.GPUMapMode
    globalThis.GPUBufferUsage = GPU.GPUBufferUsage
    globalThis.GPUMapMode = GPU.GPUMapMode
    try {
        const runRead = async ({ width, height, gpuFormat, format, rowOrder, fillBuffer }) => {
            let copyRecord = null
            const device = {
                addEventListener() {},
                createBuffer({ size }) {
                    const buffer = new ArrayBuffer(size)
                    fillBuffer(buffer, size)
                    return {
                        mapAsync: async () => {},
                        getMappedRange: () => buffer,
                        unmap: () => {},
                        destroy: () => {}
                    }
                },
                createCommandEncoder: () => ({
                    copyTextureToBuffer(src, dst, extent) {
                        copyRecord = { src, dst, extent }
                    },
                    finish: () => ({})
                })
            }
            const backend = new WebGPUBackend(device, {}, {})
            backend.queue = { submit() {} }
            backend.textures.set('target', { handle: {}, width, height, gpuFormat, format, rowOrder })
            const result = await backend.readPixels('target')
            return { result, copyRecord }
        }

        // r8unorm: 1 byte/pixel -> greyscale [v, v, v, 255] + bottom-up row flip by default.
        const r8 = await runRead({
            width: 2,
            height: 2,
            gpuFormat: 'r8unorm',
            fillBuffer: buf => {
                const u8 = new Uint8Array(buf)
                u8[0] = 10
                u8[1] = 200
                u8[256] = 50
                u8[257] = 125
            }
        })
        assert.equal(r8.copyRecord.dst.bytesPerRow, 256)
        assert.deepEqual(Array.from(r8.result.data), [
            50, 50, 50, 255, 125, 125, 125, 255,
            10, 10, 10, 255, 200, 200, 200, 255
        ])
        const r8Wide = await runRead({
            width: 257,
            height: 1,
            gpuFormat: 'r8unorm',
            fillBuffer: () => {}
        })
        assert.equal(r8Wide.copyRecord.dst.bytesPerRow, 512)

        // rg8unorm: 2 bytes/pixel -> [r, g, 0, 255].
        const rg8 = await runRead({
            width: 2,
            height: 1,
            gpuFormat: 'rg8unorm',
            fillBuffer: buf => {
                new Uint8Array(buf).set([12, 34, 240, 128])
            }
        })
        assert.equal(rg8.copyRecord.dst.bytesPerRow, 256)
        assert.deepEqual(Array.from(rg8.result.data), [
            12, 34, 0, 255, 240, 128, 0, 255
        ])
        const rg8Wide = await runRead({
            width: 129,
            height: 1,
            gpuFormat: 'rg8unorm',
            fillBuffer: () => {}
        })
        assert.equal(rg8Wide.copyRecord.dst.bytesPerRow, 512)

        // rg16float: 4 bytes/pixel -> [r, g, 0, 255] clamped to [0, 255].
        // IEEE-754 half: 0x3c00 = 1.0, 0x3800 = 0.5, 0x0000 = 0.0, 0x4000 = 2.0 (clamped).
        const rg16f = await runRead({
            width: 2,
            height: 1,
            gpuFormat: 'rg16float',
            fillBuffer: buf => {
                new Uint16Array(buf).set([0x3c00, 0x3800, 0x0000, 0x4000])
            }
        })
        assert.equal(rg16f.copyRecord.dst.bytesPerRow, 256)
        assert.deepEqual(Array.from(rg16f.result.data), [
            255, 128, 0, 255, 0, 255, 0, 255
        ])
        const rg16fWide = await runRead({
            width: 65,
            height: 1,
            gpuFormat: 'rg16float',
            fillBuffer: () => {}
        })
        assert.equal(rg16fWide.copyRecord.dst.bytesPerRow, 512)

        // rg32float: 8 bytes/pixel -> 64x1 requires bytesPerRow >= 512 and decodes [r, g, 0, 255].
        const rg32f = await runRead({
            width: 64,
            height: 1,
            gpuFormat: 'rg32float',
            fillBuffer: buf => {
                new Float32Array(buf).set([0.5, 1.0, -0.25, 2.0])
            }
        })
        assert.equal(rg32f.copyRecord.dst.bytesPerRow, 512)
        assert.deepEqual(Array.from(rg32f.result.data.subarray(0, 8)), [
            128, 255, 0, 255, 0, 255, 0, 255
        ])

        // bgra8unorm: 4 bytes/pixel -> swizzle B/R to [r, g, b, a], honoring rowOrder.
        const bgra = await runRead({
            width: 2,
            height: 1,
            gpuFormat: 'bgra8unorm',
            rowOrder: 'top-down',
            fillBuffer: buf => {
                new Uint8Array(buf).set([10, 20, 30, 40, 90, 80, 70, 255])
            }
        })
        assert.equal(bgra.copyRecord.dst.bytesPerRow, 256)
        assert.deepEqual(Array.from(bgra.result.data), [
            30, 20, 10, 40, 70, 80, 90, 255
        ])

        for (const [gpuFormat, width, stride, first, second, expected, formatKey = 'gpuFormat'] of [
            ['r8unorm', 2, 256, new Uint8Array([10, 200]), new Uint8Array([50, 125]),
                [10, 10, 10, 255, 200, 200, 200, 255, 50, 50, 50, 255, 125, 125, 125, 255]],
            ['r8unorm', 257, 512, new Uint8Array([10]), new Uint8Array([200]),
                [10, 10, 10, 255, 200, 200, 200, 255]],
            ['rg8unorm', 129, 512, new Uint8Array([12, 34]), new Uint8Array([240, 128]),
                [12, 34, 0, 255, 240, 128, 0, 255]],
            ['rg16float', 65, 512, new Uint16Array([0x3c00, 0x3800]), new Uint16Array([0, 0x4000]),
                [255, 128, 0, 255, 0, 255, 0, 255]],
            ['rg32float', 64, 512, new Float32Array([0.5, 1]), new Float32Array([-0.25, 2]),
                [128, 255, 0, 255, 0, 255, 0, 255]],
            ['bgra8unorm', 65, 512, new Uint8Array([10, 20, 30, 40]), new Uint8Array([90, 80, 70, 255]),
                [30, 20, 10, 40, 70, 80, 90, 255]],
            ['r16float', 129, 512, new Uint16Array([0x3800]), new Uint16Array([0x3c00]),
                [128, 128, 128, 255, 255, 255, 255, 255]],
            ['r32float', 65, 512, new Float32Array([0.5]), new Float32Array([-1]),
                [128, 128, 128, 255, 0, 0, 0, 255]],
            ['rgba8unorm', 65, 512, new Uint8Array([10, 20, 30, 40]), new Uint8Array([90, 80, 70, 255]),
                [10, 20, 30, 40, 90, 80, 70, 255]],
            ['rgba16float', 33, 512, new Uint16Array([0x3800, 0, 0x3c00, 0]), new Uint16Array([0, 0x3c00, 0, 0x3800]),
                [128, 0, 255, 0, 0, 255, 0, 128]],
            ['rgba32float', 17, 512, new Float32Array([0.5, 0, 1, 0]), new Float32Array([0, 1, 0, 0.5]),
                [128, 0, 255, 0, 0, 255, 0, 128], 'format']
        ]) {
            const length = expected.length / 2
            for (const rowOrder of [undefined, 'top-down']) {
                const label = `${gpuFormat} width ${width} (${rowOrder ?? 'default'})`
                const { result, copyRecord } = await runRead({
                    width, height: 2, [formatKey]: gpuFormat, rowOrder,
                    fillBuffer(buffer, size) {
                        assert.equal(size, 2 * stride, label)
                        const bytes = new Uint8Array(buffer)
                        bytes.set(new Uint8Array(first.buffer))
                        bytes.set(new Uint8Array(second.buffer), stride)
                    }
                })
                assert.equal(copyRecord.dst.bytesPerRow, stride, label)
                assert.equal(result.data.length, width * 2 * 4, label)
                const top = result.data.slice(0, length)
                const bottom = result.data.slice(width * 4, width * 4 + length)
                const topDown = rowOrder === 'top-down'
                    ? expected
                    : [...expected.slice(length), ...expected.slice(0, length)]
                assert.deepEqual([...top, ...bottom], topDown, label)
            }
        }
    } finally {
        if (prevBufferUsage === undefined) delete globalThis.GPUBufferUsage
        else globalThis.GPUBufferUsage = prevBufferUsage
        if (prevMapMode === undefined) delete globalThis.GPUMapMode
        else globalThis.GPUMapMode = prevMapMode
    }
})

test('mapAsync rejections with null-prototype, symbol, or throwing values never trigger unhandled rejections or wedge slots', async () => {
    const unhandled = []
    const onUnhandled = reason => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
        const throwingToString = { toString() { throw new Error('toString boom') } }
        const throwingTag = {
            toString() { throw new Error('toString boom') },
            get [Symbol.toStringTag]() { throw new Error('tag boom') }
        }
        const rejections = [
            Object.create(null),
            Symbol('map-failed'),
            throwingToString,
            throwingTag,
            null,
            undefined,
            42,
            'string reason'
        ]

        for (const reason of rejections) {
            const { adapter } = makeHarness()
            const slot = adapter.createSlot(0, DESCRIPTOR)

            adapter.begin(slot, 'source', 1)
            await rejectLastMap(slot, reason)
            await new Promise(resolve => setImmediate(resolve))

            assert.equal(slot.state, 'failed')
            assert.throws(() => adapter.poll(slot), error => error instanceof Error)
            assert.equal(slot.state, 'idle')

            assert.doesNotThrow(() => adapter.begin(slot, 'source', 2))
            await fulfillLastMap(slot)
            assert.equal(adapter.poll(slot), true)
            assert.doesNotThrow(() => adapter.read(slot))
        }

        assert.deepEqual(unhandled, [])
    } finally {
        process.off('unhandledRejection', onUnhandled)
    }
})

test('missing textureId diagnostics safely format null-prototype, symbol, and throwing keys', () => {
    const { adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    const badIds = [
        Object.create(null),
        Symbol('missing-tex'),
        { toString() { throw new Error('id boom') } }
    ]

    for (const badId of badIds) {
        assert.throws(() => adapter.begin(slot, badId, 1), /WebGPU frame export texture .* not found/)
        assert.equal(slot.state, 'idle')
    }
    assert.doesNotThrow(() => adapter.begin(slot, 'source', 2))
})

test('destroySlot preserves and rethrows falsy thrown values without skipping later cleanup', () => {
    const falsyValues = [0, '', false, null, undefined]

    for (const falsy of falsyValues) {
        // Pending slot: unmap throws falsy, texture and buffer destroy still run and later truthy error does not overwrite it
        {
            const { adapter } = makeHarness()
            const slot = adapter.createSlot(0, DESCRIPTOR)
            adapter.begin(slot, 'source', 1)

            let textureDestroyed = false
            let bufferDestroyed = false
            slot.buffer.unmap = () => { throw falsy }
            slot.resolveTexture.destroy = () => { textureDestroyed = true; throw new Error('later texture error') }
            slot.buffer.destroy = () => { bufferDestroyed = true; throw new Error('later buffer error') }

            let caught = Symbol('not-caught')
            try {
                adapter.destroySlot(slot)
            } catch (err) {
                caught = err
            }
            assert.strictEqual(caught, falsy)
            assert.equal(textureDestroyed, true)
            assert.equal(bufferDestroyed, true)
            assert.equal(slot.destroyed, true)
            assert.equal(slot.state, 'destroyed')
            assert.equal(adapter._slotCount, 0)
            assert.equal(adapter._shared, null)
        }

        // Idle slot: resolveTexture.destroy throws falsy, buffer.destroy still runs
        {
            const { adapter } = makeHarness()
            const slot = adapter.createSlot(0, DESCRIPTOR)

            let bufferDestroyed = false
            slot.resolveTexture.destroy = () => { throw falsy }
            slot.buffer.destroy = () => { bufferDestroyed = true; throw new Error('later buffer error') }

            let caught = Symbol('not-caught')
            try {
                adapter.destroySlot(slot)
            } catch (err) {
                caught = err
            }
            assert.strictEqual(caught, falsy)
            assert.equal(bufferDestroyed, true)
            assert.equal(adapter._slotCount, 0)
        }

        // Idle slot: buffer.destroy throws falsy when texture destroy succeeds
        {
            const { adapter } = makeHarness()
            const slot = adapter.createSlot(0, DESCRIPTOR)
            slot.buffer.destroy = () => { throw falsy }

            let caught = Symbol('not-caught')
            try {
                adapter.destroySlot(slot)
            } catch (err) {
                caught = err
            }
            assert.strictEqual(caught, falsy)
            assert.equal(adapter._slotCount, 0)
        }
    }
})

test('GAP-792: WebGPUBackend.createFrameExportQueue requires own gpuConstants option property', () => {
    const device = new FakeDevice()
    const backend = Object.create(WebGPUBackend.prototype)
    backend.device = device
    backend.queue = device.queue
    backend.textures = new Map()

    const sentinel = { GPUTextureUsage: { COPY_SRC: 1 }, GPUBufferUsage: { MAP_READ: 1 }, GPUMapMode: { READ: 1 } }
    const saved = {
        tex: globalThis.GPUTextureUsage,
        buf: globalThis.GPUBufferUsage,
        map: globalThis.GPUMapMode,
    }
    globalThis.GPUTextureUsage = GPU.GPUTextureUsage
    globalThis.GPUBufferUsage = GPU.GPUBufferUsage
    globalThis.GPUMapMode = GPU.GPUMapMode
    try {
        const inheritedOpts = Object.assign(Object.create({ gpuConstants: sentinel }), { slots: 2 })
        const qInherited = backend.createFrameExportQueue(inheritedOpts)
        assert.equal(qInherited.adapter.gpuConstants, globalThis)
        assert.equal(qInherited._slots.length, 2)

        const qUndef = backend.createFrameExportQueue({ gpuConstants: undefined, slots: 2 })
        assert.equal(qUndef.adapter.gpuConstants, globalThis)
        assert.equal(qUndef._slots.length, 2)

        const qOwn = backend.createFrameExportQueue({ gpuConstants: sentinel, slots: 2 })
        assert.equal(qOwn.adapter.gpuConstants, sentinel)
        assert.equal(qOwn._slots.length, 2)
    } finally {
        if (saved.tex === undefined) delete globalThis.GPUTextureUsage; else globalThis.GPUTextureUsage = saved.tex
        if (saved.buf === undefined) delete globalThis.GPUBufferUsage; else globalThis.GPUBufferUsage = saved.buf
        if (saved.map === undefined) delete globalThis.GPUMapMode; else globalThis.GPUMapMode = saved.map
    }
})
