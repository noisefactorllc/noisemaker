import assert from 'node:assert/strict'
import test from 'node:test'

import {
    capabilityUseOf,
    dependencyGlobals,
    dependencyTextures,
    setCapabilityUse,
} from '../src/portable/capabilities.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { Pipeline, evaluateAudio } from '../src/runtime/pipeline.js'

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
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
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

test('portable capabilities skips sparse dependency and role array holes under Array.prototype pollution', () => {
    const effect = {}
    const sparseDeps = new Array(2)
    sparseDeps[1] = 'seed'
    const sparseResources = new Array(2)
    sparseResources[1] = 'canvasTex'
    withArrayPrototypePollution({ 0: 'leaked' }, () => {
        setCapabilityUse(effect, { dependencies: sparseDeps, resources: sparseResources })
    })
    assert.deepEqual(capabilityUseOf(effect), {
        dependencies: ['seed'],
        resources: ['canvasTex'],
    })

    const declaration = {
        bindings: {
            parameters: { leaked: 'badParam', seedRole: 'seed' },
            textures: { leaked: 'badTex', texRole: 'canvasTex' },
        },
    }
    const sparseParamRoles = new Array(2)
    sparseParamRoles[1] = 'seedRole'
    const sparseTexRoles = new Array(2)
    sparseTexRoles[1] = 'texRole'
    withArrayPrototypePollution({ 0: 'leaked' }, () => {
        assert.deepEqual(
            dependencyGlobals(declaration, { dependencies: { parameters: sparseParamRoles } }),
            ['seed']
        )
        assert.deepEqual(
            dependencyTextures(declaration, { dependencies: { resources: sparseTexRoles } }),
            ['canvasTex']
        )
    })
})

test('WebGL2Backend rejects Array context and ignores Array options', () => {
    assert.throws(() => new WebGL2Backend([], null), TypeError)

    const backend = new WebGL2Backend({}, null, Object.assign([], { colorOutput: 'display-p3' }))
    assert.equal(backend.colorOutput, 'srgb')

    const destroyed = []
    backend.textures.set('t0', { handle: {} })
    backend.destroyTexture = (id) => destroyed.push(id)
    backend.destroy(Object.assign([], { skipTextures: true }))
    assert.deepEqual(destroyed, ['t0'])
})

test('WebGL2Backend preserves live float textures when allocation returns null', () => {
    const staged = {}
    const deleted = []
    const handles = [staged, null, null]
    const backend = new WebGL2Backend({
        createTexture: () => handles.shift(),
        deleteTexture: handle => deleted.push(handle),
        bindTexture() {},
        texParameteri() {},
        texImage2D() {},
    }, null)
    const previous = { handle: {}, width: 1, height: 1, format: 'rgba32f' }
    backend.textures.set('global_mesh_positions', previous)
    const data = new Float32Array(16)
    assert.throws(() => backend.uploadMeshData('mesh', data, data, data, 2, 2, 3), /Failed to create/)
    assert.equal(backend.textures.size, 1)
    assert.equal(backend.textures.get('global_mesh_positions'), previous)
    assert.equal(deleted.length, 1)
    assert.equal(deleted[0], staged)
    assert.throws(() => backend.uploadDataTexture('global_mesh_positions', data, 2, 2), /Failed to create/)
    assert.equal(backend.textures.get('global_mesh_positions'), previous)
    assert.equal(deleted.length, 1)
})

test('media uploads accept worker canvases and bitmaps without DOM constructors', () => {
    const names = ['HTMLVideoElement', 'HTMLImageElement', 'HTMLCanvasElement', 'ImageBitmap', 'OffscreenCanvas']
    const saved = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
    try {
        for (const name of names) delete globalThis[name]
        const uploaded = []
        const gl = new WebGL2Backend({
            bindTexture() {}, pixelStorei() {},
            texImage2D(...args) { uploaded.push(args.at(-1)) },
        }, null)
        const gpu = new WebGPUBackend({ queue: {
            copyExternalImageToTexture({ source }) { uploaded.push(source) },
        } }, null)
        const size = { width: 2, height: 3 }
        for (const name of ['OffscreenCanvas', 'ImageBitmap']) {
            globalThis[name] = class {}
            const source = Object.assign(new globalThis[name](), size)
            for (const backend of [gl, gpu]) {
                backend.textures.set('media', { handle: {}, ...size })
                assert.deepEqual(backend.updateTextureFromSource('media', source), size)
                assert.equal(uploaded.pop(), source)
            }
            delete globalThis[name]
        }
    } finally {
        names.forEach((name, i) => {
            if (saved[i]) Object.defineProperty(globalThis, name, saved[i])
            else delete globalThis[name]
        })
    }
})

test('WebGPU uses transparent black only for a canvas copy OperationError in workers', () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas')
    globalThis.OffscreenCanvas = class {}
    try {
        const error = Object.assign(new Error('copy failed'), { name: 'OperationError' })
        const writes = []
        const gpu = new WebGPUBackend({ queue: {
            copyExternalImageToTexture() { throw error },
            writeTexture(target, data) { writes.push([...data]) },
        } }, null)
        const source = Object.assign(new OffscreenCanvas(), { width: 1, height: 1 })
        gpu.textures.set('media', { handle: {}, width: 1, height: 1 })
        gpu.updateTextureFromSource('media', source)
        assert.deepEqual(writes, [[0, 0, 0, 0]])
        error.name = 'InvalidStateError'
        assert.throws(() => gpu.updateTextureFromSource('media', source), err => err === error)
    } finally {
        if (saved) Object.defineProperty(globalThis, 'OffscreenCanvas', saved)
        else delete globalThis.OffscreenCanvas
    }
})

test('WebGL2 RG readback uses the attachment type and keeps both channels', () => {
    for (const type of [1, 2, 3]) {
        const gl = {
            UNSIGNED_BYTE: 1, FLOAT: 2, HALF_FLOAT: 3, RG: 4, RED: 5, FRAMEBUFFER_COMPLETE: 6,
            createFramebuffer: () => ({}), bindFramebuffer() {}, framebufferTexture2D() {}, deleteFramebuffer() {},
            checkFramebufferStatus: () => gl.FRAMEBUFFER_COMPLETE,
            readPixels(x, y, w, h, format, readType, data) {
                const bytes = type === gl.UNSIGNED_BYTE
                assert.equal(format, gl.RG)
                assert.equal(readType, bytes ? gl.UNSIGNED_BYTE : gl.FLOAT)
                assert.ok(data instanceof (bytes ? Uint8Array : Float32Array))
                data.set(bytes ? [12, 34] : [-1, 0.5])
            },
        }
        const backend = new WebGL2Backend(gl, null)
        backend.textures.set('rg', { handle: {}, width: 1, height: 1, glFormat: { format: gl.RG, type } })
        const expected = type === gl.UNSIGNED_BYTE ? [12, 34] : [0, 128]
        assert.deepEqual([...backend.readPixels('rg').data], [...expected, 0, 255])
    }
})

test('WebGL2 media allocation failures keep the previous texture and release partial uploads', () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'HTMLVideoElement')
    class Video {}
    const source = Object.assign(new Video(), { videoWidth: 2, videoHeight: 2 })
    globalThis.HTMLVideoElement = Video
    try {
        for (const failure of ['video', 'output', 'framebuffer', 'staging']) {
            const live = new Set()
            const allocate = name => {
                if (name === failure) return null
                live.add(name)
                return name
            }
            const previous = { handle: 'previous', width: 1, height: 1 }
            live.add(previous.handle)
            const backend = new WebGL2Backend({
                unpackColorSpace: 'srgb',
                createTexture: () => allocate(failure === 'video' ? 'video' : live.has('output') ? 'staging' : 'output'),
                createFramebuffer: () => allocate('framebuffer'),
                deleteTexture: handle => assert.ok(live.delete(handle)),
                deleteFramebuffer: handle => assert.ok(live.delete(handle)),
                bindTexture() {}, texParameteri() {}, texImage2D() {}, pixelStorei() {},
                bindFramebuffer() {}, framebufferTexture2D() {}, viewport() {}, useProgram() {},
                activeTexture() {}, uniform1i() {}, bindVertexArray() {}, drawArrays() {},
            }, null)
            backend._mediaDisplayP3Program = { handle: {}, uniforms: { texture: {} } }
            backend.textures.set('media', previous)
            const upload = failure === 'video'
                ? () => backend.updateTextureFromSource('media', source)
                : () => backend._uploadDisplayP3('media', source, 2, 2, true, null)
            assert.throws(upload, /Failed to create/, failure)
            assert.equal(backend.textures.get('media'), previous)
            assert.deepEqual([...live], ['previous'])
        }
    } finally {
        if (saved) Object.defineProperty(globalThis, 'HTMLVideoElement', saved)
        else delete globalThis.HTMLVideoElement
    }
})

test('WebGPUBackend rejects Array device and ignores Array options', () => {
    assert.throws(() => new WebGPUBackend([], null), TypeError)

    const backend = new WebGPUBackend({ queue: {} }, null, Object.assign([], { colorOutput: 'display-p3' }))
    assert.equal(backend.colorOutput, 'srgb')

    const queue = backend.createFrameExportQueue(Object.assign([], { slots: 5 }))
    assert.equal(queue._slots.length, 3)
})

test('pipeline clamps volume aliases and updates only the consumers that inherit a size', () => {
    const scoped = 'volumeSize_chain_0'
    const makePass = () => ({
        uniforms: { volumeSize: 256, size: 256, [scoped]: 256, sizeScoped: 256 },
        uniformAliases: { size: 'volumeSize', sizeScoped: scoped },
    })
    const source = makePass()
    const consumer = { ...makePass(), inheritsVolumeSize: true }
    const local = makePass()
    const pipeline = new Pipeline({ passes: [source, consumer, local] }, { textures: new Map() })
    pipeline.clampVolumeSize = value => Math.min(value, 128)
    pipeline.clampGraphVolumeSizes()
    assert.equal(source.uniforms.size, 128)
    assert.equal(source.uniforms.sizeScoped, 128)
    pipeline.clampVolumeSize = value => Math.min(value, 64)
    pipeline.broadcastChainScopedParam(source, 'volumeSize', scoped)
    assert.equal(source.uniforms.size, 64)
    assert.equal(source.uniforms.sizeScoped, 64)
    assert.equal(consumer.uniforms.size, 64)
    assert.equal(consumer.uniforms.sizeScoped, 64)
    assert.equal(local.uniforms.size, 128)
    assert.equal(local.uniforms.sizeScoped, 64)
})

test('resource plans keep ordinary global-prefixed names and storage-only texture keys', () => {
    const textures = new Map([['globalNoise', {}], ['global_o0', {}]])
    const passes = [{ storageTextures: { target: 'storageOnly' } }]
    const pipeline = new Pipeline({ passes, textures }, { textures })
    assert.equal(pipeline.isCurrentKey('storageOnly'), true)
    assert.deepEqual(pipeline.getResourcePlan().textures.map(tex => tex.id), ['globalNoise'])
})

test('regular global-prefixed textures can be allocated and pooled while global surfaces stay separate', () => {
    const names = ['globalNoise', 'second', 'global_o0']
    const textures = new Map(names.map(id => [id, { width: 8, height: 8, format: 'rgba8' }]))
    const allocations = new Map(names.map(id => [id, 1]))
    const passes = names.map(id => ({ outputs: { color: id } }))
    const pipeline = new Pipeline({ passes, textures, allocations }, { textures: new Map() })
    const pooled = pipeline.buildTexturePoolingPlan()
    assert.equal(pooled.get('second'), 'globalNoise')
    assert.equal(pooled.has('global_o0'), false)
    const created = []
    pipeline.texturePooling = false
    pipeline.recreateTexturePreserving = id => created.push(id)
    pipeline.recreateGraphTextures()
    assert.deepEqual(created, ['globalNoise', 'second'])
})

test('runtime audio selection accepts a device ID and channel without a display name', () => {
    const signal = { type: 'Audio', id: 'device', channel: 2, band: 0 }
    const state = { getDeviceChannelState: ({ id, channel }) => id === 'device' && channel === 2 ? { low: 0.75 } : null }
    assert.equal(evaluateAudio(signal, state), 0.75)
    assert.equal(evaluateAudio({ ...signal, name: '' }, state), 0)
    assert.equal(evaluateAudio({ ...signal, _ast: { type: 'Audio', name: 'missing' } }, state), 0)
    const pipeline = new Pipeline({ passes: [{ uniforms: { signal } }] }, { textures: new Map() })
    assert.deepEqual(pipeline.getAudioInputRequirements().selected, [{ id: 'device', channel: 2, name: null, needsRaw: false }])
})

test('CanvasRenderer ignores Array constructor options and sparse color default arrays', () => {
    const renderer = new CanvasRenderer(Object.assign([], {
        width: 320,
        height: 240,
        preferWebGPU: true,
    }))
    assert.equal(renderer._width, 1024)
    assert.equal(renderer._height, 1024)
    assert.equal(renderer._preferWebGPU, false)

    withArrayPrototypePollution({ 0: 0.9, 1: 0.8, 2: 0.7 }, () => {
        const fallback = renderer.convertParameterForUniform('#invalid', {
            type: 'color',
            default: new Array(3),
        })
        assert.deepEqual(fallback, [0, 0, 0])
    })
})

test('Pipeline retains live graph textures on allocation failure and retires them once on retry', () => {
    for (const is3D of [false, true]) {
        const deleted = []
        const backend = new WebGL2Backend({
            createTexture: () => null,
            deleteTexture: handle => deleted.push(handle),
            bindTexture() {}, texParameteri() {}, texImage2D() {}, texImage3D() {},
        }, null)
        const previous = { handle: {}, width: 2, height: 2, format: 'rgba8', is3D }
        backend.textures.set('buf', previous)
        const spec = { width: 4, height: 4, format: 'rgba8', is3D, depth: 4 }
        const pipeline = new Pipeline({ passes: [], textures: new Map([['buf', spec]]) }, backend)
        assert.throws(() => pipeline.recreateGraphTextures(), /Failed to create/)
        assert.equal(backend.textures.get('buf'), previous)
        assert.deepEqual(deleted, [])

        const replacement = {}
        backend.gl.createTexture = () => replacement
        pipeline.recreateGraphTextures()
        assert.equal(backend.textures.size, 1)
        assert.equal(backend.textures.get('buf').handle, replacement)
        assert.equal(deleted.length, 1)
        assert.equal(deleted[0], previous.handle)
    }
})

test('Pipeline retains persistent contents when a resize copy fails and leaves other textures alone', () => {
    const backend = new WebGL2Backend({
        createTexture: () => ({}),
        deleteTexture: handle => { handle.deleted = true },
        deleteFramebuffer() {}, bindTexture() {}, texParameteri() {}, texImage2D() {},
    }, null)
    backend._buildFBO = () => ({})
    const previous = { handle: {}, width: 2, height: 2, format: 'rgba8', persistent: true }
    const neighbor = { handle: {} }
    backend.textures.set('buf', previous)
    backend.textures.set('buf__preserve_tmp', neighbor)
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)
    const spec = { width: 4, height: 4, format: 'rgba8', persistent: true, usage: ['render'] }
    let staged
    backend.copyTexture = (src, dst) => {
        staged = backend.textures.get(dst)
        if (staged.width === 4) throw new Error('resample failed')
    }
    assert.throws(() => pipeline.recreateTexturePreserving('buf', spec), /resample failed/)
    assert.equal(staged.handle.deleted, true)
    assert.equal(backend.textures.get('buf'), previous)
    assert.equal(previous.handle.deleted, undefined)
    assert.equal(backend.textures.get('buf__preserve_tmp'), neighbor)
    assert.equal(neighbor.handle.deleted, undefined)
    assert.equal(backend.textures.size, 2)
})

test('Pipeline ignores Array constructor options and Array resolveDimension options', () => {
    const pipeline = new Pipeline({}, null, Object.assign([], { texturePooling: true }))
    assert.equal(pipeline.texturePooling, false)

    const resolved = pipeline.resolveDimension(0, 100, {}, Object.assign([], { min: 10 }))
    assert.equal(resolved, 1)
})

function withInheritedArraySetter(fn) {
    const length = Array.prototype.length
    const original = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited slot') },
        })
        return fn()
    } finally {
        if (original) Object.defineProperty(Array.prototype, '0', original)
        else delete Array.prototype[0]
        Array.prototype.length = length
    }
}

test('WebGL2 mesh uploads keep both new and reused textures under inherited setters', () => {
    const backend = Object.create(WebGL2Backend.prototype)
    const writes = new Set()
    backend.gl = { bindTexture() {}, texSubImage2D(...args) { writes.add(args.at(-1)) } }
    backend.textures = new Map()
    backend._createFloatTexture = (_, width, height, _format, format) => ({ handle: {}, width, height, format })
    const maps = [new Float32Array(4), new Float32Array(4), new Float32Array(4)]
    const upload = () => backend.uploadMeshData('box', ...maps, 1, 1, 1)
    withInheritedArraySetter(upload)
    const first = backend.textures.get('global_box_positions')
    withInheritedArraySetter(upload)
    assert.equal(backend.textures.size, 3)
    assert.equal(backend.textures.get('global_box_positions'), first)
    assert.deepEqual(writes, new Set(maps))
})

test('WebGL2 invalidates only the framebuffers using the replaced attachment', () => {
    const backend = Object.create(WebGL2Backend.prototype)
    const deleted = new Set()
    backend.gl = { deleteFramebuffer(handle) { deleted.add(handle) } }
    backend.releaseDepthBuffer = () => {}
    backend.fbos = new Map([['mrt_a_b', 1], ['mrt_b_c', 2], ['mrt_ab_c', 3]])
    withInheritedArraySetter(() => backend._invalidateMRTFBOs('b'))
    assert.deepEqual(deleted, new Set([1, 2]))
    assert.deepEqual([...backend.fbos.keys()], ['mrt_ab_c'])
})

test('WebGL2 records a late link job in the pending batch under inherited setters', () => {
    const backend = Object.create(WebGL2Backend.prototype)
    const batch = backend.beginBuild()
    const ready = Promise.resolve()
    batch.ready = ready
    const job = { id: 'scene' }
    const result = withInheritedArraySetter(() => backend._linkPrograms(batch, job))
    assert.equal(result, ready)
    assert.deepEqual(batch.jobs, [job])
})

test('WebGL2 records uniform buffers in binding order under inherited setters', () => {
    const backend = Object.create(WebGL2Backend.prototype)
    backend.gl = {
        getProgramParameter: () => 2, getParameter: () => 256,
        getActiveUniformBlockName: (_, i) => 'b' + i, getActiveUniformBlockParameter: () => 16,
        bindBuffer() {}, bufferData() {}, uniformBlockBinding() {}, createBuffer: () => ({}),
    }
    backend.getPackedUniformLayoutSize = () => 32
    const blocks = withInheritedArraySetter(() => backend.extractUniformBlocks({}, { uniformLayout: [] }))
    assert.deepEqual(blocks.map(block => [block.name, block.bindingPoint, block.size]), [['b0', 0, 32], ['b1', 1, 32]])
})

test('WebGL2 probe tracks every attachment and releases all temporary textures', () => {
    const backend = Object.create(WebGL2Backend.prototype)
    const live = new Set()
    let buffers
    backend.gl = {
        COLOR_ATTACHMENT0: 11, FRAMEBUFFER_COMPLETE: 1, NO_ERROR: 0,
        getParameter: () => 4, getError: () => 0,
        createFramebuffer: () => ({}), bindFramebuffer() {}, deleteFramebuffer() {},
        createTexture() {
            const texture = {}
            live.add(texture)
            return texture
        },
        deleteTexture(texture) { live.delete(texture) },
        bindTexture() {}, texImage2D() {}, framebufferTexture2D() {},
        drawBuffers(list) { buffers = list }, checkFramebufferStatus: () => 1,
    }
    backend.resolveFormat = () => ({})
    const budget = withInheritedArraySetter(() => backend.probeColorBytesPerSample())
    assert.equal(budget, 64)
    assert.deepEqual(buffers, [11, 12, 13, 14])
    assert.equal(live.size, 0)
})

test('WebGL2 preserves multiple render target IDs and handles in declaration order', () => {
    const backend = Object.create(WebGL2Backend.prototype)
    backend.gl = { useProgram() {} }
    backend.programs = new Map([['render', { handle: 1 }]])
    backend.textures = new Map([['left', { handle: 17 }], ['right', { handle: 19 }]])
    backend.parseGlobalName = () => null
    const pass = { id: 'test', program: 'render', outputs: { a: 'right', b: 'left' } }
    const reached = new Error('framebuffer requested')
    let args
    backend.createMRTFBO = (...values) => {
        args = values
        throw reached
    }
    assert.throws(() => withInheritedArraySetter(() => backend.executePass(pass, {})), error => error === reached)
    assert.deepEqual(args, ['mrt_test_right_left', [19, 17], ['right', 'left']])
})
