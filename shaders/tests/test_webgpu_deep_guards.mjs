import test from 'node:test'
import assert from 'node:assert/strict'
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

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(proto, key)])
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

async function withPrototypePollution(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(proto, key)])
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
        return await fn()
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

function makeHostileArray(lengthValue) {
    return new Proxy([], {
        get(target, prop, receiver) {
            if (prop === 'length') return lengthValue
            if (prop === '0') throw new Error(`unbounded loop accessed index 0 on length=${String(lengthValue)}`)
            return Reflect.get(target, prop, receiver)
        },
        getOwnPropertyDescriptor(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop probed index 0 on length=${String(lengthValue)}`)
            return Reflect.getOwnPropertyDescriptor(target, prop)
        },
        has(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop checked index 0 on length=${String(lengthValue)}`)
            return Reflect.has(target, prop)
        }
    })
}

function createMockDevice() {
    let nextId = 1
    const writtenBuffers = []
    const drawCalls = []
    const dispatchCalls = []
    const createdBuffers = []
    const device = {
        limits: {
            maxColorAttachmentBytesPerSample: 32,
            maxTextureDimension2D: 8192,
            maxUniformBufferBindingSize: 65536,
            maxBufferSize: 1024 * 1024
        },
        queue: {
            writeTexture() {},
            writeBuffer(buffer, offset, data, dataOffset, byteLength) {
                const src = data instanceof ArrayBuffer
                    ? new Uint8Array(data, dataOffset || 0, byteLength)
                    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                writtenBuffers.push({ buffer, bytes: new Uint8Array(src) })
            },
            submit() {},
            onSubmittedWorkDone: async () => {}
        },
        addEventListener() {},
        removeEventListener() {},
        createSampler: (desc) => ({ id: nextId++, desc }),
        createTexture: (desc) => ({
            id: nextId++,
            desc,
            createView: (viewDesc) => ({ id: nextId++, viewDesc }),
            destroy() {}
        }),
        createBuffer: (desc) => {
            const buf = {
                id: nextId++,
                size: desc.size,
                desc,
                mapAsync: async () => {},
                getMappedRange: () => new ArrayBuffer(desc.size),
                unmap() {},
                destroy() {}
            }
            createdBuffers.push(buf)
            return buf
        },
        createShaderModule: ({ code }) => ({
            id: nextId++,
            code,
            getCompilationInfo: async () => ({ messages: [] }),
            destroy() {}
        }),
        createRenderPipeline: (desc) => ({
            id: nextId++,
            desc,
            getBindGroupLayout: () => ({ id: nextId++ }),
            destroy() {}
        }),
        createRenderPipelineAsync: async (desc) => ({
            id: nextId++,
            desc,
            getBindGroupLayout: () => ({ id: nextId++ }),
            destroy() {}
        }),
        createComputePipeline: (desc) => ({
            id: nextId++,
            desc,
            getBindGroupLayout: () => ({ id: nextId++ }),
            destroy() {}
        }),
        createComputePipelineAsync: async (desc) => ({
            id: nextId++,
            desc,
            getBindGroupLayout: () => ({ id: nextId++ }),
            destroy() {}
        }),
        createBindGroup: (desc) => ({ id: nextId++, desc }),
        createCommandEncoder: () => ({
            beginRenderPass: (desc) => ({
                desc,
                setPipeline() {},
                setBindGroup() {},
                setViewport() {},
                draw(...args) { Object.defineProperty(drawCalls, drawCalls.length, { value: args, enumerable: true, writable: true, configurable: true }) },
                end() {}
            }),
            beginComputePass: () => ({
                setPipeline() {},
                setBindGroup() {},
                dispatchWorkgroups(...args) { dispatchCalls.push(args) },
                end() {}
            }),
            copyTextureToBuffer() {},
            finish: () => ({ id: nextId++ })
        })
    }
    return { device, writtenBuffers, drawCalls, dispatchCalls, createdBuffers }
}

test('webgpu: resolveUsage, createTexture, createTexture3D, createCubeTexture, and createFrameExportQueue guards', async () => {
    const { device } = createMockDevice()
    const backend = new WebGPUBackend(device)
    await backend.init()

    assert.equal(backend.resolveUsage(makeHostileArray(Infinity)), 0)
    assert.equal(backend.resolveUsage(makeHostileArray(Number.NaN)), 0)

    withPrototypePollutionSync(Object.prototype, { filter: 'nearest' }, () => {
        backend.createTexture3D('vol0', { width: 4, height: 4, depth: 4, format: 'rgba8' })
        assert.equal(backend.textures.get('vol0').filter, 'linear')
    })

    let gpuConstantsReads = 0
    const exportOpts = {
        get gpuConstants() {
            gpuConstantsReads++
            return globalThis
        }
    }
    backend.createFrameExportQueue(exportOpts)
    assert.equal(gpuConstantsReads, 1)

    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'render' } }
    }, () => {
        backend.createTexture('tex0', { width: 8, height: 8, format: 'rgba8', mipmaps: true })
        backend.createCubeTexture('cube0', { size: 4, format: 'rgba8', mipmaps: true, usage: ['render'] })
        backend.createCubeTexture('cubeInf', { size: 4, format: 'rgba8', usage: makeHostileArray(Infinity) })
    })
    assert.equal(backend.textures.get('cube0').faceViews.length, 6)
    assert.equal(backend.textures.get('cubeInf').faceViews.length, 0)
})

test('webgpu: generateMipmaps, resolveWGSLSource, injectDefines, compileRenderProgram, and prepareGeometryTargets guards', async () => {
    const { device } = createMockDevice()
    const backend = new WebGPUBackend(device)
    await backend.init()
    backend.createTexture('mipTex', { width: 8, height: 8, format: 'rgba8', mipmaps: true })

    const sparse = new Array(2)
    sparse[1] = 'mipTex'
    withPrototypePollutionSync(Array.prototype, {
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'mipTex' } },
        1: { set() { throw new Error('Array.prototype[1] setter poisoned') }, get() { return 'mipTex' } }
    }, () => {
        backend.generateMipmaps(sparse)
        backend.generateMipmaps(makeHostileArray(Infinity))
    })

    let wgslReads = 0
    const wgslSpec = {
        get wgsl() {
            wgslReads++
            return '@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }'
        }
    }
    assert.ok(backend.resolveWGSLSource(wgslSpec))
    assert.equal(wgslReads, 1)

    await withPrototypePollution(Object.prototype, {
        wgsl: '@fragment fn poisoned() -> @location(0) vec4<f32> { return vec4<f32>(0.0); }',
        defines: { POISON: 1 },
        vertexWGSL: '@vertex fn poisoned_vs() -> @builtin(position) vec4<f32> { return vec4<f32>(0.0); }',
        targets: [{ formats: ['rgba8'] }],
        depth: true
    }, async () => {
        assert.equal(backend.resolveWGSLSource({}), null)
        assert.equal(backend.resolveWGSLSource(['@fragment fn fs_main() {}']), null)
        assert.equal(backend.injectDefines('fn main() {}', ['bad']), 'fn main() {}')

        let vtxReads = 0
        let fragReads = 0
        const prog = await backend.compileProgram('p0', {
            get wgsl() {
                fragReads++
                return '@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }'
            },
            get vertexWGSL() {
                vtxReads++
                return '@vertex fn vs_main() -> @builtin(position) vec4<f32> { return vec4<f32>(0.0); }'
            }
        })
        assert.equal(fragReads, 1)
        assert.equal(vtxReads, 1)
        assert.ok(prog.pipeline)
    })

    const prog2 = await backend.compileProgram('p1', {
        wgsl: '@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }'
    })
    await withPrototypePollution(Array.prototype, {
        map() { throw new Error('Array.prototype.map poisoned') },
        filter() { throw new Error('Array.prototype.filter poisoned') },
        push() { throw new Error('Array.prototype.push poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        every() { throw new Error('Array.prototype.every poisoned') }
    }, async () => {
        const commit = await backend.prepareGeometryTargets('p1', prog2, [{ formats: ['rgba16f'] }])
        commit()
        const emptyCommit = await backend.prepareGeometryTargets('p1', prog2, makeHostileArray(Infinity))
        emptyCommit()
    })
})

test('webgpu: packBindingStruct, packUniforms, _resolveUniformAlias, and packUniformsWithLayout guards', async () => {
    const { device } = createMockDevice()
    const backend = new WebGPUBackend(device)
    await backend.init()

    const layout = {
        structSize: 48,
        entries: [
            { name: 'vec', kind: 'floats', offset: 0, count: 4 },
            { name: 'ints', kind: 'i32s', offset: 16, count: 2 },
            { name: 'half', kind: 'f16', offset: 24, count: 2 },
            { name: 'mat', kind: 'paddedColumns', offset: 32, count: 4 }
        ]
    }
    const arrUniforms = []
    arrUniforms.vec = [1, 2, 3, 4]
    const zeroFromArr = backend.packBindingStruct(layout, arrUniforms)
    assert.equal(new DataView(zeroFromArr.buffer).getFloat32(0, true), 0)

    const validView = new Float32Array([3, 4, 5, 6])
    Object.defineProperty(validView, 'length', {
        get() { throw new Error('shadowed length getter') }
    })
    const proxyView = new Proxy(new Float32Array([7, 8, 9, 10]), {})
    const detachedBuf = new ArrayBuffer(16)
    const detachedView = new Float32Array(detachedBuf)
    structuredClone(detachedBuf, { transfer: [detachedBuf] })

    withPrototypePollutionSync(Array.prototype, {
        0: 99,
        1: 88,
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') }
    }, () => {
        const sparse = new Array(4)
        sparse[2] = 5
        const packed1 = backend.packBindingStruct(layout, {
            vec: sparse,
            ints: makeHostileArray(Infinity),
            half: sparse
        })
        const dv1 = new DataView(packed1.buffer)
        assert.equal(dv1.getFloat32(0, true), 0)
        assert.equal(dv1.getFloat32(4, true), 0)
        assert.equal(dv1.getFloat32(8, true), 5)

        const packed2 = backend.packBindingStruct(layout, {
            vec: validView,
            half: detachedView
        })
        assert.equal(new DataView(packed2.buffer).getFloat32(0, true), 3)

        const packed3 = backend.packBindingStruct(layout, {
            vec: proxyView,
            half: proxyView
        })
        assert.equal(new DataView(packed3.buffer).getFloat32(0, true), 0)

        let getterCalls = 0
        const hostileUniforms = {
            get a() {
                getterCalls++
                return getterCalls === 1 ? [1, 2] : [1, 2, 3, 4, 5, 6, 7, 8]
            },
            b: sparse,
            c: makeHostileArray(Infinity)
        }
        const packedU = backend.packUniforms(hostileUniforms)
        assert.equal(getterCalls, 1)
        const dvU = new DataView(packedU.buffer, packedU.byteOffset, packedU.byteLength)
        assert.equal(dvU.getFloat32(0, true), 1)
        assert.equal(dvU.getFloat32(4, true), 2)
        assert.equal(dvU.getFloat32(16, true), 0)
        assert.equal(dvU.getFloat32(20, true), 0)
        assert.equal(dvU.getFloat32(24, true), 5)
    })

    const validRes = new Float32Array([640, 480])
    Object.defineProperty(validRes, 'length', { get() { throw new Error('shadowed length') } })
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') }
    }, () => {
        const infPacked = backend.packUniformsWithLayout({ x: 1 }, makeHostileArray(Infinity))
        assert.equal(infPacked.byteLength, 16)

        assert.equal(backend._resolveUniformAlias('width', { resolution: validRes }), 640)
        assert.equal(backend._resolveUniformAlias('height', { resolution: detachedView }), undefined)

        const withView = backend.packUniformsWithLayout(
            { v: validView },
            [{ name: 'v', slot: 0, components: 'xyzw' }]
        )
        assert.equal(new DataView(withView.buffer).getFloat32(0, true), 3)
        assert.equal(new DataView(withView.buffer).getFloat32(12, true), 6)
    })
})

test('webgpu: executeRenderPass, executeMRTRenderPass, resolveWorkgroups, createBindGroup, and readPixels guards', async () => {
    const { device, drawCalls, createdBuffers } = createMockDevice()
    const backend = new WebGPUBackend(device)
    await backend.init()
    backend.createTexture('out0', { width: 8, height: 8, format: 'rgba16f' })
    backend.createTexture('out1', { width: 8, height: 8, format: 'rgba16f' })

    const prog = await backend.compileProgram('mrt', {
        wgsl: `
            struct Out { @location(0) a: vec4<f32>, @location(1) b: vec4<f32> }
            @fragment fn fs_main() -> Out { return Out(vec4<f32>(1.0), vec4<f32>(1.0)); }
        `,
        targets: [{ formats: ['rgba16f', 'rgba16f'] }]
    })
    backend.beginFrame()

    let instReads = 0
    const singlePass = {
        id: 'p_single',
        program: 'mrt',
        drawMode: 'triangles',
        count: 3,
        outputs: { color: 'out0' },
        get instanceCount() {
            instReads++
            return 2
        }
    }
    backend.executeRenderPass(singlePass, prog, { surfaces: {}, writeSurfaces: {}, globalUniforms: {} })
    assert.equal(instReads, 1)
    assert.equal(drawCalls.at(-1)[1], 2)

    let mrtInstReads = 0
    const mrtPass = {
        id: 'p_mrt',
        program: 'mrt',
        drawMode: 'triangles',
        count: 3,
        outputs: { a: 'out0', b: 'out1' },
        get instanceCount() {
            mrtInstReads++
            return 3
        }
    }
    const mrtKeys = ['a', 'b']
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        every() { throw new Error('Array.prototype.every poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        filter() { throw new Error('Array.prototype.filter poisoned') },
        find() { throw new Error('Array.prototype.find poisoned') },
        includes() { throw new Error('Array.prototype.includes poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'poison' } }
    }, () => {
        backend.executeMRTRenderPass(mrtPass, prog, { surfaces: {}, writeSurfaces: {}, globalUniforms: {} }, mrtKeys)
    })
    assert.equal(mrtInstReads, 1)
    assert.equal(drawCalls.at(-1)[1], 3)

    withPrototypePollutionSync(Object.prototype, {
        workgroups: [9, 9, 9],
        width: 99,
        height: 99,
        output_texture: 'out0'
    }, () => {
        const wg = backend.resolveWorkgroups(
            { id: 'c0', outputs: { color: 'out0' } },
            { surfaces: {}, writeSurfaces: {} }
        )
        assert.deepEqual(wg, [1, 1, 1])

        assert.throws(() => backend.resolveWorkgroups(
            { id: 'cInf', workgroups: makeHostileArray(Infinity) },
            {}
        ))

        const view = backend.createStorageTextureView(
            { name: 'unbound_tex' },
            { storageTextures: {} },
            { writeSurfaces: {} }
        )
        assert.equal(view, null)
    })

    backend.textures.set('badDim', {
        handle: {},
        width: -4,
        height: 8,
        gpuFormat: 'rgba8unorm'
    })
    const beforeCount = createdBuffers.length
    await assert.rejects(() => backend.readPixels('badDim'), RangeError)
    assert.equal(createdBuffers.length, beforeCount)
})

test('WebGPU preserves binding order and drops unused bindings without array hooks', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    const source = `
        @group(1) @binding(2) var second: texture_2d<f32>;
        @group(0) @binding(0) var first: texture_2d<f32>;
        @group(0) @binding(3) var dead: texture_2d<f32>;
        fn sample() { let size = textureDimensions(first) + textureDimensions(second); }`
    const fail = () => { throw new Error('inherited binding operation') }
    const bindings = withPrototypePollutionSync(Array.prototype, { filter: fail, sort: fail },
        () => backend.parseShaderBindings(source))
    assert.deepEqual(bindings.map(binding => binding.name), ['first', 'second'])
})

test('WebGPU retirement and canvas copy release ignore list methods and drain once', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    const fail = () => { throw new Error('inherited retirement operation') }
    let finish
    backend.device = { queue: { onSubmittedWorkDone: () => ({ then(done) { finish = done } }) } }
    const pending = backend._retiredDepthTextures = []
    pending.indexOf = pending.splice = fail
    let destroyed = 0
    backend.retireDepthTexture({ destroy() { destroyed++ } })
    finish()
    finish()
    assert.equal(destroyed, 1)
    const rejected = []
    const requests = backend._canvasCopyRequests = [{ reject: error => rejected.push(error.message) }]
    requests.splice = fail
    backend.releaseColorOutput('released')
    backend.releaseColorOutput('again')
    assert.deepEqual(rejected, ['released'])
})
