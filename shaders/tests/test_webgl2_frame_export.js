import assert from 'node:assert/strict'
import test from 'node:test'

import { FrameExportQueue } from '../src/runtime/frame-export.js'
import { WebGL2FrameExportAdapter } from '../src/runtime/backends/webgl2-frame-export.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'

class FakeWebGL2 {
    constructor() {
        Object.assign(this, {
            TEXTURE_2D: 0x0DE1,
            TEXTURE0: 0x84C0,
            TEXTURE_MIN_FILTER: 0x2801,
            TEXTURE_MAG_FILTER: 0x2800,
            TEXTURE_WRAP_S: 0x2802,
            TEXTURE_WRAP_T: 0x2803,
            NEAREST: 0x2600,
            CLAMP_TO_EDGE: 0x812F,
            RGBA8: 0x8058,
            RGBA32UI: 0x8D70,
            RGBA_INTEGER: 0x8D99,
            UNSIGNED_INT: 0x1405,
            RGBA: 0x1908,
            UNSIGNED_BYTE: 0x1401,
            FRAMEBUFFER: 0x8D40,
            COLOR_ATTACHMENT0: 0x8CE0,
            FRAMEBUFFER_COMPLETE: 0x8CD5,
            PIXEL_PACK_BUFFER: 0x88EB,
            STREAM_READ: 0x88E1,
            VERTEX_SHADER: 0x8B31,
            FRAGMENT_SHADER: 0x8B30,
            COMPILE_STATUS: 0x8B81,
            LINK_STATUS: 0x8B82,
            TRIANGLES: 0x0004,
            BLEND: 0x0BE2,
            DEPTH_TEST: 0x0B71,
            SCISSOR_TEST: 0x0C11,
            CULL_FACE: 0x0B44,
            SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
            TIMEOUT_EXPIRED: 0x911B,
            CONDITION_SATISFIED: 0x911C,
            WAIT_FAILED: 0x911D,
            ALREADY_SIGNALED: 0x911A
        })
        this.calls = []
        this.created = { texture: [], framebuffer: [], buffer: [], shader: [], program: [], fence: [] }
        this.deleted = { texture: [], framebuffer: [], buffer: [], shader: [], program: [], fence: [] }
        this.shaderSources = []
        this.framebufferStatus = this.FRAMEBUFFER_COMPLETE
        this.waitStatus = this.TIMEOUT_EXPIRED
        this.failMethod = null
        this._nextId = 1
    }

    _object(kind) {
        const value = { kind, id: this._nextId++ }
        this.created[kind].push(value)
        return value
    }

    _call(method, ...args) {
        this.calls.push([method, ...args])
        if (this.failMethod === method) {
            this.failMethod = null
            throw new Error(`${method} failed`)
        }
    }

    createTexture() { this._call('createTexture'); return this._object('texture') }
    bindTexture(...args) { this._call('bindTexture', ...args) }
    texImage2D(...args) { this._call('texImage2D', ...args) }
    texParameteri(...args) { this._call('texParameteri', ...args) }
    deleteTexture(value) { this._call('deleteTexture', value); this.deleted.texture.push(value) }
    createFramebuffer() { this._call('createFramebuffer'); return this._object('framebuffer') }
    bindFramebuffer(...args) { this._call('bindFramebuffer', ...args) }
    framebufferTexture2D(...args) { this._call('framebufferTexture2D', ...args) }
    checkFramebufferStatus(...args) { this._call('checkFramebufferStatus', ...args); return this.framebufferStatus }
    deleteFramebuffer(value) { this._call('deleteFramebuffer', value); this.deleted.framebuffer.push(value) }
    createBuffer() { this._call('createBuffer'); return this._object('buffer') }
    bindBuffer(...args) { this._call('bindBuffer', ...args) }
    bufferData(...args) { this._call('bufferData', ...args) }
    deleteBuffer(value) { this._call('deleteBuffer', value); this.deleted.buffer.push(value) }
    createShader(type) { this._call('createShader', type); return this._object('shader') }
    shaderSource(shader, source) { this._call('shaderSource', shader, source); this.shaderSources.push({ shader, source }) }
    compileShader(...args) { this._call('compileShader', ...args) }
    getShaderParameter(...args) { this._call('getShaderParameter', ...args); return true }
    getShaderInfoLog(...args) { this._call('getShaderInfoLog', ...args); return '' }
    deleteShader(value) { this._call('deleteShader', value); this.deleted.shader.push(value) }
    createProgram() { this._call('createProgram'); return this._object('program') }
    attachShader(...args) { this._call('attachShader', ...args) }
    bindAttribLocation(...args) { this._call('bindAttribLocation', ...args) }
    linkProgram(...args) { this._call('linkProgram', ...args) }
    getProgramParameter(...args) { this._call('getProgramParameter', ...args); return true }
    getProgramInfoLog(...args) { this._call('getProgramInfoLog', ...args); return '' }
    getUniformLocation(_program, name) { this._call('getUniformLocation', _program, name); return { name } }
    deleteProgram(value) { this._call('deleteProgram', value); this.deleted.program.push(value) }
    viewport(...args) { this._call('viewport', ...args) }
    disable(...args) { this._call('disable', ...args) }
    activeTexture(...args) { this._call('activeTexture', ...args) }
    useProgram(...args) { this._call('useProgram', ...args) }
    uniform1i(...args) { this._call('uniform1i', ...args) }
    bindVertexArray(...args) { this._call('bindVertexArray', ...args) }
    drawArrays(...args) { this._call('drawArrays', ...args) }
    readPixels(...args) { this._call('readPixels', ...args) }
    fenceSync(...args) { this._call('fenceSync', ...args); return this._object('fence') }
    flush(...args) { this._call('flush', ...args) }
    clientWaitSync(...args) { this._call('clientWaitSync', ...args); return this.waitStatus }
    deleteSync(value) { this._call('deleteSync', value); this.deleted.fence.push(value) }
    getBufferSubData(_target, _offset, destination) {
        this._call('getBufferSubData', _target, _offset, destination)
        for (let i = 0; i < destination.length; i++) destination[i] = (i * 17) & 0xff
    }
    finish(...args) { this._call('finish', ...args) }
    getError(...args) { this._call('getError', ...args); return 0 }
    getParameter(...args) { this._call('getParameter', ...args); return null }
}

const DESCRIPTOR = Object.freeze({
    width: 4,
    height: 3,
    format: 'rgba8unorm',
    colorSpace: 'srgb',
    alphaMode: 'straight',
    fps: 60
})

function makeHarness() {
    const gl = new FakeWebGL2()
    const backend = {
        gl,
        textures: new Map([
            ['source', { handle: { kind: 'source-texture' }, width: 4, height: 3 }]
        ]),
        fullscreenVAO: { kind: 'fullscreen-vao' }
    }
    return { gl, backend, adapter: new WebGL2FrameExportAdapter(backend) }
}

function callsNamed(gl, name) {
    return gl.calls.filter(call => call[0] === name)
}

test('the public descriptor rejects legacy RGBA8 aliases', () => {
    const { gl, adapter } = makeHarness()
    const legacy = { ...DESCRIPTOR, format: 'rgba8' }

    assert.doesNotThrow(() => adapter.createSlot(0, DESCRIPTOR))
    assert.throws(() => adapter.createSlot(1, legacy), /format/i)
    assert.equal(gl.created.texture.length, 1)
})

test('descriptor validation is exact and occurs before GL allocation', () => {
    const invalid = [
        {},
        { ...DESCRIPTOR, width: 0 },
        { ...DESCRIPTOR, width: 1.5 },
        { ...DESCRIPTOR, height: -1 },
        { ...DESCRIPTOR, height: Number.MAX_SAFE_INTEGER },
        { ...DESCRIPTOR, format: 'rgba16f' },
        { ...DESCRIPTOR, colorSpace: 'rec2020' },
        { ...DESCRIPTOR, alphaMode: 'unpremultiplied' },
        { ...DESCRIPTOR, fps: 0 },
        { ...DESCRIPTOR, fps: Infinity }
    ]

    for (const descriptor of invalid) {
        const { gl, adapter } = makeHarness()
        assert.throws(() => adapter.createSlot(0, descriptor), { name: /TypeError|RangeError/ })
        assert.equal(gl.created.texture.length, 0)
        assert.equal(gl.created.framebuffer.length, 0)
        assert.equal(gl.created.buffer.length, 0)
        assert.equal(gl.created.program.length, 0)
    }
})

test('half-float export validates the logical source width before packing pairs', () => {
    const { gl, backend, adapter } = makeHarness()
    backend.capabilities = { maxTextureSize: 4 }
    assert.throws(() => adapter.createSlot(0, { ...DESCRIPTOR, width: 5, format: 'rgba16float' }), /maxTextureSize/)
    assert.equal(gl.created.texture.length, 0)
})

test('half-float export packs pixel pairs on the GPU and delivers tightly packed odd rows', () => {
    const { gl, backend, adapter } = makeHarness()
    const descriptor = { ...DESCRIPTOR, width: 3, height: 3, format: 'rgba16float' }
    backend.textures.get('source').width = 3
    const slot = adapter.createSlot(0, descriptor)
    const p3 = adapter.createSlot(1, { ...descriptor, colorSpace: 'display-p3' })
    const bytes = adapter.createSlot(2, { ...descriptor, format: 'rgba8unorm' })
    assert.equal(gl.created.program.length, 2)
    assert.deepEqual(callsNamed(gl, 'texImage2D')[0].slice(1), [
        gl.TEXTURE_2D, 0, gl.RGBA32UI, 2, 3, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null
    ])
    assert.equal(callsNamed(gl, 'bufferData')[0][2], 2 * 3 * 16)
    const fragment = gl.shaderSources.find(s => s.source.includes('packHalf2x16'))?.source
    assert.match(fragment, /out highp uvec4/)
    assert.match(fragment, /texelFetch/)

    gl.waitStatus = gl.ALREADY_SIGNALED
    for (const [target, gamut, clamp] of [[slot, null, null], [p3, null, 1], [p3, 'p3', 0]]) {
        backend.gamutOf = () => gamut
        gl.calls.length = 0
        adapter.begin(target, 'source')
        assert.deepEqual(callsNamed(gl, 'viewport')[0].slice(1), [0, 0, 2, 3])
        assert.deepEqual(callsNamed(gl, 'readPixels')[0].slice(1),
            [0, 0, 2, 3, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0])
        const uniform = key => callsNamed(gl, 'uniform1i').find(call => call[1].name === key)?.[2]
        assert.equal(uniform('u_displayP3'), Number(target === p3))
        if (clamp !== null) assert.equal(uniform('u_clampToSrgb'), clamp)
        assert.equal(adapter.poll(target), true)
        const frame = adapter.read(target)
        assert.equal(frame.rowStride, 24)
        assert.equal(frame.format, 'rgba16float')
        assert.equal(frame.data, target.data)
        assert.equal(frame.data.byteLength, 72)
        assert.equal(frame.data[71], (71 * 17) & 255)
    }
    for (const target of [slot, p3, bytes]) adapter.destroySlot(target)
    assert.equal(gl.deleted.program.length, 2)
})

test('three slots own fixed resources, exact packed storage, and one bounded shared program', () => {
    const { gl, adapter } = makeHarness()
    const slots = [0, 1, 2].map(index => adapter.createSlot(index, DESCRIPTOR))

    assert.equal(gl.created.texture.length, 3)
    assert.equal(gl.created.framebuffer.length, 3)
    assert.equal(gl.created.buffer.length, 3)
    assert.equal(gl.created.program.length, 1)
    assert.equal(gl.created.shader.length, 2)
    assert.equal(new Set(slots.map(slot => slot.data)).size, 3)
    assert.equal(new Set(slots.map(slot => slot.frame)).size, 3)
    for (const slot of slots) {
        assert.equal(slot.data.length, DESCRIPTOR.width * DESCRIPTOR.height * 4)
        assert.equal(slot.frame.width, DESCRIPTOR.width)
        assert.equal(slot.frame.height, DESCRIPTOR.height)
        assert.equal(slot.frame.rowStride, DESCRIPTOR.width * 4)
        assert.equal(slot.frame.data, slot.data)
    }

    const imageCalls = callsNamed(gl, 'texImage2D')
    assert.equal(imageCalls.length, 3)
    for (const call of imageCalls) {
        assert.deepEqual(call.slice(1), [
            gl.TEXTURE_2D, 0, gl.RGBA8, DESCRIPTOR.width, DESCRIPTOR.height,
            0, gl.RGBA, gl.UNSIGNED_BYTE, null
        ])
    }
    const allocations = callsNamed(gl, 'bufferData')
    assert.equal(allocations.length, 3)
    for (const call of allocations) {
        assert.deepEqual(call.slice(1), [gl.PIXEL_PACK_BUFFER, DESCRIPTOR.width * DESCRIPTOR.height * 4, gl.STREAM_READ])
    }
})

test('failed framebuffer validation cleans up every partially created resource', () => {
    const { gl, adapter } = makeHarness()
    gl.framebufferStatus = 0x8CD6

    assert.throws(() => adapter.createSlot(0, DESCRIPTOR), /framebuffer/i)
    assert.deepEqual(gl.deleted.texture, gl.created.texture)
    assert.deepEqual(gl.deleted.framebuffer, gl.created.framebuffer)
    assert.deepEqual(gl.deleted.buffer, gl.created.buffer)
    assert.deepEqual(gl.deleted.program, gl.created.program)
})

test('resolve shader uses texelFetch and shader-side vertical inversion for all alpha modes', () => {
    const { gl, adapter } = makeHarness()
    const descriptors = [
        { ...DESCRIPTOR, alphaMode: 'straight' },
        { ...DESCRIPTOR, alphaMode: 'opaque' },
        { ...DESCRIPTOR, alphaMode: 'premultiplied' }
    ]
    const slots = descriptors.map((descriptor, index) => adapter.createSlot(index, descriptor))
    const fragment = gl.shaderSources.find(entry => entry.source.includes('out vec4 fragColor'))?.source

    assert.match(fragment, /texelFetch\s*\(/)
    assert.match(fragment, /gl_FragCoord/)
    assert.match(fragment, /sourceSize\.y\s*-\s*1\s*-\s*int\s*\(gl_FragCoord\.y\)/)
    assert.match(fragment, /color\.a\s*=\s*1\.0/)
    assert.match(fragment, /color\.rgb\s*\*=\s*color\.a/)

    gl.calls.length = 0
    for (const slot of slots) {
        adapter.begin(slot, 'source', 1)
        gl.waitStatus = gl.ALREADY_SIGNALED
        assert.equal(adapter.poll(slot), true)
        adapter.read(slot)
    }
    const alphaSelections = callsNamed(gl, 'uniform1i')
        .filter(call => call[1]?.name === 'u_alphaMode')
        .map(call => call[2])
    assert.deepEqual(alphaSelections, [0, 1, 2])
})

test('begin resolves, reads into the PBO, fences, and flushes in order without synchronous calls or replacement storage', () => {
    const { gl, adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    const data = slot.data
    const frame = slot.frame
    gl.calls.length = 0

    adapter.begin(slot, 'source', 999)

    const names = gl.calls.map(call => call[0])
    const drawIndex = names.indexOf('drawArrays')
    const orphanIndex = names.indexOf('bufferData')
    const readIndex = names.indexOf('readPixels')
    const fenceIndex = names.indexOf('fenceSync')
    const flushIndex = names.indexOf('flush')
    assert.ok(drawIndex >= 0 && drawIndex < orphanIndex && orphanIndex < readIndex)
    assert.ok(readIndex < fenceIndex && fenceIndex < flushIndex)
    assert.deepEqual(callsNamed(gl, 'bufferData')[0].slice(1), [
        gl.PIXEL_PACK_BUFFER, DESCRIPTOR.width * DESCRIPTOR.height * 4, gl.STREAM_READ
    ])
    assert.deepEqual(callsNamed(gl, 'readPixels')[0].slice(1), [
        0, 0, DESCRIPTOR.width, DESCRIPTOR.height, gl.RGBA, gl.UNSIGNED_BYTE, 0
    ])
    assert.deepEqual(callsNamed(gl, 'fenceSync')[0].slice(1), [gl.SYNC_GPU_COMMANDS_COMPLETE, 0])
    for (const name of ['getBufferSubData', 'finish', 'getError', 'getParameter', 'clientWaitSync']) {
        assert.equal(names.includes(name), false)
    }
    for (const capability of [gl.BLEND, gl.DEPTH_TEST, gl.SCISSOR_TEST, gl.CULL_FACE]) {
        assert.ok(gl.calls.some(call => call[0] === 'disable' && call[1] === capability))
    }
    assert.equal(slot.data, data)
    assert.equal(slot.frame, frame)
    assert.equal(gl.created.texture.length, 1)
    assert.equal(gl.created.buffer.length, 1)
})

test('poll uses a zero-timeout readiness check and handles every WebGL2 status', () => {
    for (const [statusName, expected] of [
        ['TIMEOUT_EXPIRED', false],
        ['ALREADY_SIGNALED', true],
        ['CONDITION_SATISFIED', true]
    ]) {
        const { gl, adapter } = makeHarness()
        const slot = adapter.createSlot(0, DESCRIPTOR)
        adapter.begin(slot, 'source', 1)
        gl.calls.length = 0
        gl.waitStatus = gl[statusName]

        assert.equal(adapter.poll(slot), expected)
        assert.deepEqual(callsNamed(gl, 'clientWaitSync')[0].slice(2), [0, 0])
    }

    for (const status of [0x911D, 0xdead]) {
        const { gl, adapter } = makeHarness()
        const slot = adapter.createSlot(0, DESCRIPTOR)
        adapter.begin(slot, 'source', 1)
        gl.waitStatus = status
        assert.throws(() => adapter.poll(slot), /wait|status/i)
    }
})

test('read is allowed only after a signaled poll and fills stable packed storage', () => {
    const { gl, adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    const stableData = slot.data
    const stableFrame = slot.frame
    adapter.begin(slot, 'source', 1)

    assert.throws(() => adapter.read(slot), /ready|signal/i)
    assert.equal(callsNamed(gl, 'getBufferSubData').length, 0)
    gl.waitStatus = gl.TIMEOUT_EXPIRED
    assert.equal(adapter.poll(slot), false)
    assert.throws(() => adapter.read(slot), /ready|signal/i)
    assert.equal(callsNamed(gl, 'getBufferSubData').length, 0)
    gl.waitStatus = gl.CONDITION_SATISFIED
    assert.equal(adapter.poll(slot), true)

    assert.equal(adapter.read(slot), stableFrame)
    assert.equal(slot.data, stableData)
    assert.deepEqual([...stableData.slice(0, 5)], [0, 17, 34, 51, 68])
    assert.equal(callsNamed(gl, 'getBufferSubData').length, 1)
    assert.equal(gl.deleted.fence.length, 1)
    assert.equal(slot.fence, null)
    assert.equal(slot.ready, false)
})

test('missing textures and injected begin failures leave a slot reusable without a fence leak', () => {
    const { gl, adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)

    assert.throws(() => adapter.begin(slot, 'missing', 1), /texture.*not found/i)
    assert.equal(slot.fence, null)

    gl.failMethod = 'bufferData'
    assert.throws(() => adapter.begin(slot, 'source', 2), /bufferData failed/)
    assert.equal(slot.fence, null)
    assert.equal(gl.created.fence.length, 0)
    assert.deepEqual(gl.calls.filter(c => c[0] === 'bindBuffer' && c[1] === gl.PIXEL_PACK_BUFFER).at(-1), [
        'bindBuffer', gl.PIXEL_PACK_BUFFER, null
    ])

    gl.failMethod = 'flush'
    assert.throws(() => adapter.begin(slot, 'source', 2), /flush failed/)
    assert.equal(slot.fence, null)
    assert.equal(gl.created.fence.length, 1)
    assert.equal(gl.deleted.fence.length, 1)

    assert.doesNotThrow(() => adapter.begin(slot, 'source', 3))
    gl.waitStatus = gl.ALREADY_SIGNALED
    assert.equal(adapter.poll(slot), true)
    assert.doesNotThrow(() => adapter.read(slot))

    // Reusing a completed slot orphans the existing PBO without allocating new GL objects.
    gl.calls.length = 0
    assert.doesNotThrow(() => adapter.begin(slot, 'source', 4))
    assert.deepEqual(callsNamed(gl, 'bufferData'), [[
        'bufferData', gl.PIXEL_PACK_BUFFER, DESCRIPTOR.width * DESCRIPTOR.height * 4, gl.STREAM_READ
    ]])
    assert.equal(gl.created.buffer.length, 1)
    assert.equal(gl.created.texture.length, 1)
    assert.equal(gl.created.framebuffer.length, 1)
    gl.waitStatus = gl.ALREADY_SIGNALED
    assert.equal(adapter.poll(slot), true)
    assert.doesNotThrow(() => adapter.read(slot))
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

test('begin binds the fullscreen vertex array it validated', () => {
    const { adapter, backend, gl } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    const vao = backend.fullscreenVAO
    let reads = 0
    Object.defineProperty(backend, 'fullscreenVAO', { get() { return ++reads === 1 ? vao : null } })
    adapter.begin(slot, 'source')
    assert.equal(callsNamed(gl, 'bindVertexArray').some(call => call[1] === vao), true)
    assert.equal(reads, 1)
    adapter.destroySlot(slot)
})

test('begin rejects source extent mismatch before GPU work and keeps the slot reusable', () => {
    const { gl, backend, adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    backend.textures.set('wrong-width', {
        handle: { kind: 'wrong-width-texture' },
        width: DESCRIPTOR.width + 1,
        height: DESCRIPTOR.height
    })
    gl.calls.length = 0

    assert.throws(() => adapter.begin(slot, 'wrong-width', 1), /extent|dimension|size/i)
    const source = backend.textures.get('source')
    const inherited = Object.create({ handle: source.handle })
    backend.textures.set('inherited', Object.assign(inherited, { width: source.width, height: source.height }))
    assert.throws(() => adapter.begin(slot, 'inherited'), /not found/i)
    for (const name of ['drawArrays', 'readPixels', 'fenceSync', 'flush']) {
        assert.equal(callsNamed(gl, name).length, 0)
    }
    assert.equal(slot.fence, null)

    assert.doesNotThrow(() => adapter.begin(slot, 'source', 2))
    gl.waitStatus = gl.ALREADY_SIGNALED
    assert.equal(adapter.poll(slot), true)
    assert.doesNotThrow(() => adapter.read(slot))
})

test('destroySlot is complete and idempotent, including a pending fence and shared program lifetime', () => {
    const { gl, adapter } = makeHarness()
    const first = adapter.createSlot(0, DESCRIPTOR)
    const second = adapter.createSlot(1, DESCRIPTOR)
    adapter.begin(first, 'source', 1)

    adapter.destroySlot(first)
    adapter.destroySlot(first)
    assert.equal(gl.deleted.fence.length, 1)
    assert.equal(gl.deleted.texture.length, 1)
    assert.equal(gl.deleted.framebuffer.length, 1)
    assert.equal(gl.deleted.buffer.length, 1)
    assert.equal(gl.deleted.program.length, 0)

    adapter.destroySlot(second)
    adapter.destroySlot(second)
    assert.equal(gl.deleted.texture.length, 2)
    assert.equal(gl.deleted.framebuffer.length, 2)
    assert.equal(gl.deleted.buffer.length, 2)
    assert.equal(gl.deleted.program.length, 1)
})

test('backend factory returns a queue with three default slots and preserves bounded overrides', () => {
    const gl = new FakeWebGL2()
    const backend = Object.create(WebGL2Backend.prototype)
    backend.gl = gl
    backend.textures = new Map()
    backend.fullscreenVAO = { kind: 'fullscreen-vao' }

    const defaultQueue = backend.createFrameExportQueue()
    const overrideQueue = backend.createFrameExportQueue({ slots: 2 })

    assert.ok(defaultQueue instanceof FrameExportQueue)
    assert.ok(defaultQueue.adapter instanceof WebGL2FrameExportAdapter)
    assert.equal(defaultQueue._slots.length, 3)
    assert.equal(overrideQueue._slots.length, 2)
    assert.throws(() => backend.createFrameExportQueue({ slots: 1 }), RangeError)
    assert.throws(() => backend.createFrameExportQueue({ slots: 9 }), RangeError)
})

test('a display-p3 slot resolves through the Display P3 conversion in its own program, and every frame names its color space', () => {
    const { gl, backend, adapter } = makeHarness()
    const srgb = adapter.createSlot(0, DESCRIPTOR)
    const p3 = adapter.createSlot(1, { ...DESCRIPTOR, colorSpace: 'display-p3', alphaMode: 'premultiplied' })
    const p3Again = adapter.createSlot(2, { ...DESCRIPTOR, colorSpace: 'display-p3' })

    // One program for srgb and one for display-p3, however many slots use them.
    assert.equal(gl.created.program.length, 2)
    const fragments = gl.shaderSources.filter(entry => entry.source.includes('out vec4 fragColor')).map(entry => entry.source)
    assert.equal(fragments.length, 2)
    const [srgbFragment, p3Fragment] = fragments
    assert.doesNotMatch(srgbFragment, /nmExportDisplayP3|u_clampToSrgb/)
    // Display P3 reads stored premultiplied surface values: straight recovers unpremultiplied P3,
    // premultiplied matches canvas presentation, and opaque preserves premultiplied RGB over black.
    assert.match(p3Fragment, /nmExportDisplayP3Straight\(color, u_clampToSrgb\)/)
    assert.match(p3Fragment, /nmExportDisplayP3Premultiplied\(color, u_clampToSrgb\)/)
    assert.match(p3Fragment, /u_alphaMode == 1 \? vec4\(premultiplied\.rgb, 1\.0\) : premultiplied/)
    assert.match(p3Fragment, /uniform bool u_clampToSrgb;/)

    assert.deepEqual([srgb, p3, p3Again].map(slot => slot.frame.colorSpace), ['srgb', 'display-p3', 'display-p3'])

    const programOf = slot => {
        gl.calls.length = 0
        adapter.begin(slot, 'source', 1)
        gl.waitStatus = gl.ALREADY_SIGNALED
        adapter.poll(slot)
        const frame = adapter.read(slot)
        const clamp = callsNamed(gl, 'uniform1i').filter(call => call[1]?.name === 'u_clampToSrgb').map(call => call[2])
        return { program: callsNamed(gl, 'useProgram')[0][1], clamp, frame }
    }
    const [srgbProgram, p3Program] = gl.created.program
    // Without a gamut directive the conversion clamps to sRGB first.
    assert.deepEqual(programOf(srgb).program, srgbProgram)
    assert.deepEqual(programOf(srgb).clamp, [])
    const clamped = programOf(p3)
    assert.deepEqual([clamped.program, clamped.clamp, clamped.frame.colorSpace], [p3Program, [1], 'display-p3'])
    // A program that declares `gamut p3` skips the clamp, frame by frame.
    backend.gamutOf = () => 'p3'
    assert.deepEqual(programOf(p3).clamp, [0])
    assert.deepEqual(programOf(srgb).clamp, [])
    backend.gamutOf = () => null
    assert.deepEqual(programOf(p3Again).clamp, [1])

    for (const slot of [srgb, p3, p3Again]) adapter.destroySlot(slot)
    assert.deepEqual(gl.deleted.program, gl.created.program)
})

test('a display-p3 slot alone creates only the display-p3 program', () => {
    const { gl, adapter } = makeHarness()
    const slot = adapter.createSlot(0, { ...DESCRIPTOR, colorSpace: 'display-p3' })
    assert.equal(gl.created.program.length, 1)
    assert.match(gl.shaderSources.find(entry => entry.source.includes('out vec4 fragColor')).source, /nmExportDisplayP3/)
    adapter.destroySlot(slot)
    assert.deepEqual(gl.deleted.program, gl.created.program)
})

test('shader compile and display-p3 uniform lookup throws delete partially created handles', () => {
    for (const stage of ['shaderSource', 'compileShader', 'getShaderParameter', 'getShaderInfoLog']) {
        const { gl, adapter } = makeHarness()
        if (stage === 'getShaderInfoLog') {
            gl.getShaderParameter = (...args) => {
                gl._call('getShaderParameter', ...args)
                return false
            }
        }
        gl.failMethod = stage
        assert.throws(() => adapter.createSlot(0, DESCRIPTOR), new RegExp(`${stage} failed`))
        assert.equal(gl.created.shader.length, 1, `expected 1 created shader for ${stage}`)
        assert.deepEqual(gl.deleted.shader, gl.created.shader, `expected created shader deleted for ${stage}`)
        assert.equal(gl.created.program.length, 0, `expected 0 programs for ${stage}`)
    }

    {
        const { gl, adapter } = makeHarness()
        const origGetUniformLocation = gl.getUniformLocation.bind(gl)
        gl.getUniformLocation = (program, name) => {
            if (name === 'u_clampToSrgb') throw new Error('u_clampToSrgb lookup failed')
            return origGetUniformLocation(program, name)
        }
        assert.throws(
            () => adapter.createSlot(0, { ...DESCRIPTOR, colorSpace: 'display-p3' }),
            /u_clampToSrgb lookup failed/
        )
        assert.equal(gl.created.program.length, 1)
        assert.deepEqual(gl.deleted.program, gl.created.program)
        assert.equal(adapter._displayP3Program, null)
    }

    {
        const { gl, adapter } = makeHarness()
        gl.failMethod = 'deleteShader'
        assert.throws(() => adapter.createSlot(0, DESCRIPTOR), /deleteShader failed/)
        assert.equal(gl.created.shader.length, 2)
        // First deleteShader threw; second shader and linked program were still cleaned up.
        assert.equal(gl.deleted.shader.length, 1)
        assert.equal(gl.created.program.length, 1)
        assert.deepEqual(gl.deleted.program, gl.created.program)
    }
})

test('destroySlot isolates resource and program deletion errors without leaking handles or slotCount', () => {
    {
        const { gl, adapter } = makeHarness()
        const slot = adapter.createSlot(0, DESCRIPTOR)
        adapter.begin(slot, 'source', 1)
        gl.failMethod = 'deleteSync'

        assert.throws(() => adapter.destroySlot(slot), /deleteSync failed/)
        assert.equal(slot.fence, null)
        assert.equal(slot.ready, false)
        assert.equal(slot.pbo, null)
        assert.equal(slot.framebuffer, null)
        assert.equal(slot.texture, null)
        assert.equal(adapter._slotCount, 0)
        assert.deepEqual(gl.deleted.buffer, gl.created.buffer)
        assert.deepEqual(gl.deleted.framebuffer, gl.created.framebuffer)
        assert.deepEqual(gl.deleted.texture, gl.created.texture)
        assert.deepEqual(gl.deleted.program, gl.created.program)
        assert.equal(adapter._program, null)
        assert.doesNotThrow(() => adapter.destroySlot(slot))
    }

    {
        const { gl, adapter } = makeHarness()
        const srgb = adapter.createSlot(0, DESCRIPTOR)
        const p3 = adapter.createSlot(1, { ...DESCRIPTOR, colorSpace: 'display-p3' })
        adapter.destroySlot(srgb)
        gl.failMethod = 'deleteProgram'

        assert.throws(() => adapter.destroySlot(p3), /deleteProgram failed/)
        assert.equal(gl.created.program.length, 2)
        // First deleteProgram threw; second program was still deleted and both caches cleared.
        assert.deepEqual(gl.deleted.program, [gl.created.program[1]])
        assert.equal(adapter._program, null)
        assert.equal(adapter._displayP3Program, null)
    }
})

test('read, poll, and createSlot failure paths isolate cleanup errors and preserve original errors', () => {
    {
        const { gl, adapter } = makeHarness()
        const slot = adapter.createSlot(0, DESCRIPTOR)
        adapter.begin(slot, 'source', 1)
        gl.waitStatus = gl.ALREADY_SIGNALED
        assert.equal(adapter.poll(slot), true)

        const origBindBuffer = gl.bindBuffer.bind(gl)
        gl.bindBuffer = (target, buffer) => {
            if (buffer === null) throw new Error('unbind pbo failed')
            return origBindBuffer(target, buffer)
        }
        assert.throws(() => adapter.read(slot), /unbind pbo failed/)
        assert.equal(slot.fence, null)
        assert.equal(slot.ready, false)
        assert.deepEqual(gl.deleted.fence, gl.created.fence)
    }

    {
        const { gl, adapter } = makeHarness()
        const slot = adapter.createSlot(0, DESCRIPTOR)
        adapter.begin(slot, 'source', 1)
        gl.waitStatus = gl.ALREADY_SIGNALED
        assert.equal(adapter.poll(slot), true)

        gl.failMethod = 'getBufferSubData'
        const origBindBuffer = gl.bindBuffer.bind(gl)
        gl.bindBuffer = (target, buffer) => {
            if (buffer === null) throw new Error('unbind pbo failed')
            return origBindBuffer(target, buffer)
        }
        assert.throws(() => adapter.read(slot), /getBufferSubData failed/)
        assert.equal(slot.fence, null)
        assert.equal(slot.ready, false)
        assert.deepEqual(gl.deleted.fence, gl.created.fence)
    }

    {
        const { gl, adapter } = makeHarness()
        const slot = adapter.createSlot(0, DESCRIPTOR)
        adapter.begin(slot, 'source', 1)
        gl.waitStatus = gl.WAIT_FAILED
        gl.failMethod = 'deleteSync'
        assert.throws(() => adapter.poll(slot), /fence wait failed/)
        assert.equal(slot.fence, null)
        assert.equal(slot.ready, false)
    }

    {
        const { gl, adapter } = makeHarness()
        const origBufferData = gl.bufferData.bind(gl)
        gl.bufferData = (...args) => {
            origBufferData(...args)
            throw new Error('bufferData boom')
        }
        gl.deleteBuffer = () => { throw new Error('deleteBuffer boom') }
        const origBindBuffer = gl.bindBuffer.bind(gl)
        gl.bindBuffer = (target, buffer) => {
            if (buffer === null) throw new Error('unbind boom')
            return origBindBuffer(target, buffer)
        }

        assert.throws(() => adapter.createSlot(0, DESCRIPTOR), /bufferData boom/)
        assert.equal(adapter._slotCount, 0)
        assert.deepEqual(gl.deleted.framebuffer, gl.created.framebuffer)
        assert.deepEqual(gl.deleted.texture, gl.created.texture)
        assert.deepEqual(gl.deleted.program, gl.created.program)
    }
})

test('missing textureId and unexpected fence status safely format null-prototype, symbol, and throwing values', () => {
    const { gl, adapter } = makeHarness()
    const slot = adapter.createSlot(0, DESCRIPTOR)
    const badValues = [
        Object.create(null),
        Symbol('missing-tex'),
        { toString() { throw new Error('id boom') } }
    ]

    for (const badId of badValues) {
        assert.throws(() => adapter.begin(slot, badId, 1), /WebGL2 frame export texture .* not found/)
        assert.equal(slot.fence, null)
    }

    for (const badStatus of badValues) {
        adapter.begin(slot, 'source', 1)
        gl.waitStatus = badStatus
        assert.throws(() => adapter.poll(slot), /Unexpected WebGL2 frame export fence status:/)
        assert.equal(slot.fence, null)
    }

    assert.doesNotThrow(() => adapter.begin(slot, 'source', 2))
    gl.waitStatus = gl.ALREADY_SIGNALED
    assert.equal(adapter.poll(slot), true)
    assert.doesNotThrow(() => adapter.read(slot))
})

test('createSlot rejects non-string and null-prototype alphaMode with descriptive TypeError', () => {
    const badAlphaModes = [
        Object.create(null),
        Symbol('alpha'),
        { toString() { throw new Error('alpha boom') } },
        123,
        null,
        undefined
    ]

    for (const alphaMode of badAlphaModes) {
        const { adapter } = makeHarness()
        assert.throws(
            () => adapter.createSlot(0, { ...DESCRIPTOR, alphaMode }),
            error => error instanceof TypeError &&
                error.message === "WebGL2 frame export alphaMode must be 'opaque', 'straight', or 'premultiplied'"
        )
        assert.equal(adapter._slotCount, 0)
    }
})

test('cleanup and teardown paths preserve and rethrow falsy thrown values', () => {
    const falsyValues = [0, '', false, null, undefined]

    for (const falsy of falsyValues) {
        // destroySlot via _destroyResources preserves first falsy throw over later truthy error
        {
            const { gl, adapter } = makeHarness()
            const slot = adapter.createSlot(0, DESCRIPTOR)
            let textureDeleted = false
            let programDeleted = false
            gl.deleteBuffer = () => { throw falsy }
            gl.deleteTexture = () => { textureDeleted = true; throw new Error('later texture error') }
            gl.deleteProgram = () => { programDeleted = true; throw new Error('later program error') }

            let caught = Symbol('not-caught')
            try {
                adapter.destroySlot(slot)
            } catch (err) {
                caught = err
            }
            assert.strictEqual(caught, falsy)
            assert.equal(textureDeleted, true)
            assert.equal(programDeleted, true)
            assert.equal(slot.destroyed, true)
            assert.equal(adapter._slotCount, 0)
        }

        // destroySlot via _destroyProgram preserves falsy throw when resource cleanup succeeds
        {
            const { gl, adapter } = makeHarness()
            const slot = adapter.createSlot(0, DESCRIPTOR)
            gl.deleteProgram = () => { throw falsy }

            let caught = Symbol('not-caught')
            try {
                adapter.destroySlot(slot)
            } catch (err) {
                caught = err
            }
            assert.strictEqual(caught, falsy)
            assert.equal(adapter._slotCount, 0)
        }

        // read cleanup preserves first falsy throw over later fence deletion error
        {
            const { gl, adapter } = makeHarness()
            const slot = adapter.createSlot(0, DESCRIPTOR)
            adapter.begin(slot, 'source', 1)
            gl.waitStatus = gl.ALREADY_SIGNALED
            assert.equal(adapter.poll(slot), true)

            const origBindBuffer = gl.bindBuffer.bind(gl)
            let syncDeleted = false
            gl.bindBuffer = (target, buffer) => {
                if (buffer === null) throw falsy
                return origBindBuffer(target, buffer)
            }
            gl.deleteSync = () => { syncDeleted = true; throw new Error('later sync error') }

            let caught = Symbol('not-caught')
            try {
                adapter.read(slot)
            } catch (err) {
                caught = err
            }
            assert.strictEqual(caught, falsy)
            assert.equal(syncDeleted, true)
            assert.equal(slot.fence, null)
        }

        // _linkProgram shader cleanup preserves first falsy throw and deletes linked program
        {
            const { gl, adapter } = makeHarness()
            let deleteShaderCalls = 0
            let programDeleted = false
            gl.deleteShader = () => {
                deleteShaderCalls++
                if (deleteShaderCalls === 1) throw falsy
                throw new Error('later shader delete error')
            }
            gl.deleteProgram = () => { programDeleted = true }

            let caught = Symbol('not-caught')
            try {
                adapter.createSlot(0, DESCRIPTOR)
            } catch (err) {
                caught = err
            }
            assert.strictEqual(caught, falsy)
            assert.equal(deleteShaderCalls, 2)
            assert.equal(programDeleted, true)
            assert.equal(adapter._program, null)
            assert.equal(adapter._slotCount, 0)
        }

        // _resetState preserves first falsy throw while running remaining reset steps
        {
            const { gl, adapter } = makeHarness()
            let fbReset = false
            gl.bindBuffer = () => { throw falsy }
            gl.bindFramebuffer = () => { fbReset = true; throw new Error('later fb error') }

            let caught = Symbol('not-caught')
            try {
                adapter._resetState()
            } catch (err) {
                caught = err
            }
            assert.strictEqual(caught, falsy)
            assert.equal(fbReset, true)
        }
    }
})
