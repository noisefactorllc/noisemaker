import assert from 'node:assert/strict'
import test from 'node:test'
import {
    PointIdAllocator,
    PointOperatorContractError,
    PointResource,
    PointResourceError,
    assertGaussianRenderable,
    assertRgbaPointFormat,
    assertValidBirthId,
    assertValidObjectId,
    comparePointIdLimbs,
    decodeLegacyPremulRgba8ToLinear,
    decodePointIdLimbs,
    encodePointIdLimbs,
    readRawRgbaTexture,
    runLegacyRgba8ToLinearGpuPass,
    runPointIdCompareGpuPass,
    runUnfilteredRgba32fCopyGpuPass,
    validatePointOperator,
    writeRawRgbaTexture,
} from '../src/runtime/point-resource.js'

test('point-resource ID/format/color validators format Symbol, null-prototype, and throwing inputs safely', () => {
    const toxic = [Symbol('bad'), Object.create(null), { toString() { throw new Error('boom') } }]

    for (const bad of toxic) {
        assert.throws(() => assertValidObjectId(bad), RangeError)
        assert.throws(() => assertValidBirthId(bad), RangeError)
        assert.throws(() => decodePointIdLimbs(bad, 0, 0, 0), RangeError)
        assert.throws(() => decodeLegacyPremulRgba8ToLinear(bad, 0, 0, 255), RangeError)
        assert.throws(() => assertRgbaPointFormat(bad), TypeError)
        assert.throws(() => assertRgbaPointFormat('invalid', bad), TypeError)
        assert.throws(() => new PointIdAllocator({ initialObjectId: bad }), RangeError)
        assert.throws(() => new PointIdAllocator({ initialBirthId: bad }), RangeError)
    }

    const alloc = new PointIdAllocator()
    for (const bad of toxic) {
        assert.throws(() => alloc.preflightObjectIds(bad), RangeError)
        assert.throws(() => alloc.allocateObjectId(bad), RangeError)
        assert.throws(() => alloc.registerObjectId(0, bad), RangeError)
        assert.throws(() => alloc.preflightBirthIds(0, bad), RangeError)
    }
})

test('encodePointIdLimbs and comparePointIdLimbs validate target buffers, offsets, and 4-limb finite tuples', () => {
    // encodePointIdLimbs must reject non-array/typed-array targets, DataView/BigInt typed arrays, bad offsets, and undersized typed arrays
    for (const badTarget of [0, '', false, 42, 'buf', true, new DataView(new ArrayBuffer(16)), new BigInt64Array(4), new BigUint64Array(4)]) {
        assert.throws(() => encodePointIdLimbs(1, 2, badTarget, 0), TypeError)
    }
    for (const badOffset of [-1, 1.5, NaN, Infinity, '0', Symbol('off')]) {
        assert.throws(() => encodePointIdLimbs(1, 2, new Float32Array(4), badOffset), RangeError)
    }
    assert.throws(() => encodePointIdLimbs(1, 2, new Float32Array(2), 0), RangeError)
    assert.throws(() => encodePointIdLimbs(1, 2, new Float32Array(4), 1), RangeError)

    const narrow = new Uint8Array(4).fill(17)
    assert.throws(() => encodePointIdLimbs(1, 256, narrow), RangeError)
    assert.deepEqual([...narrow], [17, 17, 17, 17])
    assert.equal(encodePointIdLimbs(1, 2, narrow), narrow)
    assert.deepEqual([...narrow], [0, 1, 0, 2])
    assert.throws(() => encodePointIdLimbs(128, 2, new Int8Array(4)), RangeError)
    assert.throws(() => encodePointIdLimbs(1, 65536, new Uint16Array(4)), RangeError)
    assert.throws(() => encodePointIdLimbs(32768, 2, new Int16Array(4)), RangeError)
    if (typeof Float16Array !== 'undefined') {
        assert.throws(() => encodePointIdLimbs(1, 2049, new Float16Array(4)), RangeError)
    }

    const buf = new Float32Array(8)
    assert.equal(encodePointIdLimbs(65537, 16777218, buf, 4), buf)
    assert.deepEqual([...buf.subarray(4, 8)], [1, 1, 1, 2])

    // comparePointIdLimbs must reject null/non-tuple/short/non-finite inputs
    for (const badTuple of [null, undefined, '0000', [0, 0, 0], [NaN, 0, 0, 0], [0, Infinity, 0, 0], new DataView(new ArrayBuffer(16)), new BigInt64Array(4)]) {
        assert.throws(() => comparePointIdLimbs(badTuple, [0, 0, 0, 0]), /comparePointIdLimbs/)
        assert.throws(() => comparePointIdLimbs([0, 0, 0, 0], badTuple), /comparePointIdLimbs/)
    }
    assert.equal(comparePointIdLimbs([0, 1, 0, 2], [0, 1, 0, 2]), 0)
    assert.equal(comparePointIdLimbs([0, 1, 0, 1], [0, 1, 0, 2]), -1)
    assert.equal(comparePointIdLimbs([0, 2, 0, 0], [0, 1, 0, 9]), 1)
})

test('writeRawRgbaTexture, readRawRgbaTexture, and validatePointOperator format Symbol, null-prototype, and throwing inputs cleanly', async () => {
    const toxic = [Symbol('tex'), Object.create(null), { toString() { throw new Error('boom') } }]
    for (const badId of toxic) {
        await assert.rejects(
            () => writeRawRgbaTexture({ textures: new Map() }, badId, new Float32Array(4)),
            /writeRawRgbaTexture: texture /
        )
        await assert.rejects(
            () => readRawRgbaTexture({ textures: new Map() }, badId),
            /readRawRgbaTexture: texture /
        )
        await assert.rejects(
            () => readRawRgbaTexture({ textures: new Map([['t', { width: 1, height: 1, format: badId }]]) }, 't'),
            /Unsupported raw RGBA texture format:/
        )
        assert.throws(
            () => validatePointOperator({ name: 'op', topologyChange: badId }, {}),
            PointOperatorContractError
        )
    }
})

test('PointResource.attachToLegacyEmitter and createStandalone format Symbol, null-prototype, and throwing inputs cleanly', () => {
    const toxic = [Symbol('x'), Object.create(null), { toString() { throw new Error('boom') } }]
    const backend = { createTexture() {} }
    for (const bad of toxic) {
        assert.throws(
            () => PointResource.attachToLegacyEmitter({ pipeline: { backend }, kind: bad }),
            (e) => e instanceof TypeError && /^Invalid point resource kind: /.test(e.message)
        )
        assert.throws(
            () => PointResource.attachToLegacyEmitter({ pipeline: { backend, graph: { stepStateKeys: {} } }, emitterStep: bad }),
            (e) => e instanceof PointResourceError && e.code === 'POINT_EMITTER_NOT_FOUND'
        )
        assert.throws(
            () => PointResource.createStandalone({ backend, width: 1, height: 1, kind: bad }),
            (e) => e instanceof TypeError && /^Invalid point resource kind: /.test(e.message)
        )
        assert.throws(
            () => PointResource.createStandalone({ backend, width: bad, height: 1 }),
            (e) => e instanceof RangeError && /^PointResource dimensions must be positive integers, got /.test(e.message)
        )
        assert.throws(
            () => PointResource.createStandalone({ backend, width: 1, height: 1, capacity: bad }),
            (e) => e instanceof RangeError && /^capacity must be an integer in \[0, 1\], got /.test(e.message)
        )
        assert.throws(
            () => PointResource.createStandalone({ backend, width: 1, height: 1, initialBirthId: bad }),
            (e) => e instanceof RangeError && /^initialBirthId out of range: /.test(e.message)
        )
    }
})

test('resolveLegacyEmitterBinding enforces canonical non-negative safe-integer step keys (GAP-696)', () => {
    const makePipeline = (stepStateKeys) => {
        const textures = new Map([
            ['t1', { width: 2, height: 2, format: 'rgba32f' }],
            ['t2', { width: 2, height: 2, format: 'rgba32f' }],
            ['t3', { width: 2, height: 2, format: 'rgba32f' }],
        ])
        return {
            graph: { stepStateKeys },
            surfaces: new Map([
                ['xyz', { read: 't1' }],
                ['vel', { read: 't2' }],
                ['rgba', { read: 't3' }],
            ]),
            parseGlobalName: (v) => v,
            backend: {
                textures,
                createTexture(id, spec) { textures.set(id, { ...spec }); return id },
                uploadData() {},
                destroyTexture(id) { textures.delete(id) },
                deleteTexture(id) { textures.delete(id) },
            },
        }
    }
    const owner = { op: 'pointsEmit', state: { global_xyz: 'xyz', global_vel: 'vel', global_rgba: 'rgba' } }
    const badKeys = ['foo', '01', '-1', '1.5', '9007199254740993']

    for (const badKey of badKeys) {
        assert.throws(
            () => PointResource.attachToLegacyEmitter({ pipeline: makePipeline({ [badKey]: owner }), emitterStep: badKey }),
            (e) => e instanceof PointResourceError && e.code === 'POINT_EMITTER_NOT_FOUND'
        )
        assert.throws(
            () => PointResource.attachToLegacyEmitter({ pipeline: makePipeline({ [badKey]: owner }) }),
            (e) => e instanceof PointResourceError && e.code === 'POINT_EMITTER_NOT_FOUND'
        )
    }

    assert.throws(
        () => PointResource.attachToLegacyEmitter({
            pipeline: makePipeline({ '9007199254740993': owner }),
            emitterStep: 9007199254740993n,
        }),
        (e) => e instanceof PointResourceError && e.code === 'POINT_EMITTER_NOT_FOUND'
    )

    const mixedAuto = PointResource.attachToLegacyEmitter({
        pipeline: makePipeline({
            foo: owner,
            '-1': owner,
            '01': owner,
            '9007199254740993': owner,
            '2': owner,
            bar: { op: 'pointsRender', shared: { p: { group: 'particles', ownerStep: 2, resource: 'xyz', key: 'global_xyz', role: 'read' } } },
            '03': { op: 'pointsRender', shared: { p: { group: 'particles', ownerStep: 2, resource: 'xyz', key: 'global_xyz', role: 'read' } } },
            '9007199254740993 ': { op: 'pointsRender', shared: { p: { group: 'particles', ownerStep: 2, resource: 'xyz', key: 'global_xyz', role: 'read' } } },
            '3': { op: 'pointsRender', shared: { p: { group: 'particles', ownerStep: 2, resource: 'xyz', key: 'global_xyz', role: 'read' } } },
        }),
    })
    assert.equal(mixedAuto.ownerStep, 2)
    assert.deepEqual(mixedAuto._legacyBinding.consumers.map(c => c.step), [3])

    const explicitZero = PointResource.attachToLegacyEmitter({
        pipeline: makePipeline({ '0': owner }),
        emitterStep: 0n,
    })
    assert.equal(explicitZero.ownerStep, 0)
})

test('runUnfilteredRgba32fCopyGpuPass rejects null WebGL2 shader, program, VAO, and framebuffer allocations and cleans up earlier objects', async () => {
    const cases = [
        ['vs', /failed to create vertex shader/, { deleted: [] }],
        ['fs', /failed to create fragment shader/, { deleted: ['vs'] }],
        ['program', /failed to create program/, { deleted: ['vs', 'fs'] }],
        ['vao', /failed to create vertex array/, { deleted: ['program', 'vs', 'fs'] }],
        ['fbo', /failed to create framebuffer/, { deleted: ['vao', 'program', 'vs', 'fs'] }],
    ]

    for (const [failAt, pattern, expected] of cases) {
        const deleted = []
        let boundFbo = 'unset'
        const gl = {
            VERTEX_SHADER: 0x8b31,
            FRAGMENT_SHADER: 0x8b30,
            COMPILE_STATUS: 0x8b81,
            LINK_STATUS: 0x8b82,
            FRAMEBUFFER: 0x8d40,
            TEXTURE0: 0x84c0,
            CURRENT_PROGRAM: 1,
            VERTEX_ARRAY_BINDING: 2,
            FRAMEBUFFER_BINDING: 3,
            VIEWPORT: 4,
            ACTIVE_TEXTURE: 5,
            TEXTURE_BINDING_2D: 6,
            BLEND: 7,
            SCISSOR_TEST: 8,
            DEPTH_TEST: 9,
            CULL_FACE: 10,
            getParameter: (p) => {
                if (p === 4) return [0, 0, 1, 1]
                if (p === 5) return 0x84c0
                return null
            },
            isEnabled: () => false,
            activeTexture: () => {},
            createShader: (type) => {
                if (type === 0x8b31) return failAt === 'vs' ? null : 'vs'
                return failAt === 'fs' ? null : 'fs'
            },
            shaderSource: () => {},
            compileShader: () => {},
            getShaderParameter: () => true,
            createProgram: () => failAt === 'program' ? null : 'program',
            attachShader: () => {},
            linkProgram: () => {},
            getProgramParameter: () => true,
            createVertexArray: () => failAt === 'vao' ? null : 'vao',
            createFramebuffer: () => failAt === 'fbo' ? null : 'fbo',
            bindFramebuffer: (_target, fbo) => { boundFbo = fbo },
            bindVertexArray: () => {},
            useProgram: () => {},
            bindTexture: () => {},
            enable: () => {},
            disable: () => {},
            viewport: () => {},
            deleteFramebuffer: (f) => deleted.push(f),
            deleteVertexArray: (v) => deleted.push(v),
            deleteProgram: (p) => deleted.push(p),
            deleteShader: (s) => deleted.push(s),
        }
        const backend = {
            name: 'webgl2',
            gl,
            textures: new Map([
                ['src', { handle: 'hsrc', width: 1, height: 1, format: 'rgba32f' }],
                ['dst', { handle: 'hdst', width: 1, height: 1, format: 'rgba32f' }],
            ]),
        }
        await assert.rejects(() => runUnfilteredRgba32fCopyGpuPass(backend, 'src', 'dst'), pattern)
        assert.deepEqual(deleted, expected.deleted, `cleanup mismatch when ${failAt} creation fails`)
        assert.equal(boundFbo, null, 'finally must restore previous framebuffer binding')
    }
})

test('point-resource GPU pass helpers format Symbol, null-prototype, and throwing texture IDs safely', async () => {
    const toxic = [Symbol('tex'), Object.create(null), { toString() { throw new Error('boom') } }]
    const empty = { name: 'webgl2', gl: {}, textures: new Map() }
    const emptyGpu = { name: 'webgpu', device: {}, queue: {}, textures: new Map() }

    for (const bad of toxic) {
        await assert.rejects(
            () => runLegacyRgba8ToLinearGpuPass(empty, bad, 'dst'),
            /runLegacyRgba8ToLinearGpuPass: missing texture /
        )
        await assert.rejects(
            () => runLegacyRgba8ToLinearGpuPass({ name: 'webgl2', gl: {}, textures: new Map([[bad, { width: 1, height: 1, format: 'rgba32f' }], ['dst', { width: 1, height: 1, format: 'rgba32f' }]]) }, bad, 'dst'),
            /runLegacyRgba8ToLinearGpuPass: source ".*" must be rgba8/
        )
        await assert.rejects(
            () => runLegacyRgba8ToLinearGpuPass({ name: 'webgl2', gl: {}, textures: new Map([['src', { width: 1, height: 1, format: 'rgba8' }], [bad, { width: 1, height: 1, format: 'rgba8' }]]) }, 'src', bad),
            /runLegacyRgba8ToLinearGpuPass: destination ".*" must be rgba32f/
        )
        await assert.rejects(
            () => runUnfilteredRgba32fCopyGpuPass(empty, bad, 'dst'),
            /runUnfilteredRgba32fCopyGpuPass: missing texture /
        )
        await assert.rejects(
            () => runPointIdCompareGpuPass(empty, bad, 'b', 'dst'),
            /runPointIdCompareGpuPass: missing texture /
        )
        let seenGl = false
        await assert.rejects(
            () => runUnfilteredRgba32fCopyGpuPass({
                ...empty,
                textures: {
                    get: (id) => {
                        if (id === 'src') return { width: 1, height: 1, format: 'rgba32f' }
                        if (!seenGl) { seenGl = true; return { width: 1, height: 1, format: 'rgba32f' } }
                        return undefined
                    },
                },
            }, 'src', bad),
            /unfilteredRgba32fCopy: destination texture ".*" not found/
        )
        let seenGpu = false
        await assert.rejects(
            () => runUnfilteredRgba32fCopyGpuPass({
                ...emptyGpu,
                textures: {
                    get: (id) => {
                        if (id === 'src') return { width: 1, height: 1, format: 'rgba32f' }
                        if (!seenGpu) { seenGpu = true; return { width: 1, height: 1, format: 'rgba32f' } }
                        return undefined
                    },
                },
            }, 'src', bad),
            /unfilteredRgba32fCopy: destination texture ".*" not found/
        )
    }
})

test('GAP-798: point-resource.js opts reads require own properties', () => {
    const inherited = new PointIdAllocator(Object.create({ initialObjectId: 9, initialBirthId: 42 }))
    assert.equal(inherited.nextObjectId, 0)
    assert.equal(inherited._defaultInitialBirthId, 0)
    assert.equal(inherited.allocateObjectId(), 0)

    const own = new PointIdAllocator({ initialObjectId: 9, initialBirthId: 42 })
    assert.equal(own.nextObjectId, 9)
    assert.equal(own._defaultInitialBirthId, 42)
    assert.equal(own.allocateObjectId(), 9)

    const ownUndef = new PointIdAllocator({ initialObjectId: undefined, initialBirthId: undefined })
    assert.equal(ownUndef.nextObjectId, 0)
    assert.equal(ownUndef._defaultInitialBirthId, 0)
    assert.equal(ownUndef.allocateObjectId(), 0)
})

test('GAP-810: PointResource.dispose requires own backendLost option property', () => {
    const mk = () => {
        let destroyed = 0
        const pr = Object.create(PointResource.prototype)
        pr._disposed = false
        pr._views = new Set()
        pr._attributes = new Map([['pos', { owned: true, textureId: 't1' }]])
        pr._backend = { destroyTexture() { destroyed++ } }
        pr._budget = { releaseOwner() {} }
        pr._budgetOwnerKey = 'owner'
        pr._ownedAllocationIds = new Set()
        pr._ownedBytes = 0
        return { pr, getDestroyed: () => destroyed }
    }

    const inh = mk()
    inh.pr.dispose(Object.create({ backendLost: true }))
    assert.equal(inh.getDestroyed(), 1)

    const own = mk()
    own.pr.dispose({ backendLost: true })
    assert.equal(own.getDestroyed(), 0)

    const shadowed = mk()
    shadowed.pr.dispose(Object.assign(Object.create({ backendLost: true }), { backendLost: undefined }))
    assert.equal(shadowed.getDestroyed(), 1)
})

test('assertGaussianRenderable and validatePointOperator reject arrays and ignore inherited Object.prototype fields', () => {
    assert.throws(() => assertGaussianRenderable([]), TypeError)

    const restore = []
    const pollute = (key, value) => {
        restore.push([key, Object.getOwnPropertyDescriptor(Object.prototype, key)])
        Object.defineProperty(Object.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }

    try {
        pollute('kind', 'gaussians')
        pollute('attributes', { scale: { format: 'rgba32f' }, rotation: { format: 'rgba32f' } })
        pollute('scale', { format: 'rgba32f' })
        pollute('rotation', { format: 'rgba32f' })
        pollute('name', 'polluted')
        pollute('topologyChange', 'none')
        pollute('reads', ['missing'])
        pollute('writes', ['missing'])
        pollute('drops', ['pos'])
        pollute('creates', [{ name: 'forged', format: 'rgba32f' }])
        pollute('preserves', ['missing'])
        pollute('requiresGaussian', true)
        pollute('format', 'rgba32f')
        pollute('defaultValue', [1, 2, 3, 4])

        assert.throws(
            () => assertGaussianRenderable({}),
            (e) => e instanceof PointResourceError && e.code === 'POINT_RESOURCE_NOT_GAUSSIAN'
        )
        assert.throws(
            () => assertGaussianRenderable({ kind: 'gaussians', attributes: {} }),
            (e) => e instanceof PointResourceError && e.code === 'POINT_RESOURCE_NOT_GAUSSIAN'
        )

        const prValid = Object.create(PointResource.prototype)
        prValid._kind = 'gaussians'
        prValid._attributes = new Map([
            ['scale', { format: 'rgba32f' }],
            ['rotation', { format: 'rgba32f' }],
        ])
        assert.equal(assertGaussianRenderable(prValid), true)

        const prMissing = Object.create(PointResource.prototype)
        prMissing._kind = 'gaussians'
        prMissing._attributes = new Map([['pos', { format: 'rgba32f' }]])
        assert.throws(
            () => assertGaussianRenderable(prMissing),
            (e) => e instanceof PointResourceError && e.code === 'POINT_RESOURCE_NOT_GAUSSIAN'
        )

        assert.throws(() => validatePointOperator({}, {}), PointOperatorContractError)

        const validated = validatePointOperator(
            { name: 'cleanOp', topologyChange: 'none' },
            { pos: { format: 'rgba32f' } }
        )
        assert.deepEqual(validated.reads, [])
        assert.deepEqual(validated.writes, [])
        assert.deepEqual(validated.drops, [])
        assert.deepEqual(validated.creates, [])
        assert.equal(validated.preserves, 'all-untouched')
        assert.equal(validated.requiresGaussian, false)

        assert.throws(
            () => validatePointOperator({ name: 'badCreate', topologyChange: 'none', creates: [{ name: 'c' }] }, {}),
            TypeError
        )

        const createWithExisting = validatePointOperator(
            { name: 'createOp', topologyChange: 'none', creates: [{ name: 'c', format: 'rgba8' }] },
            { c: {} }
        )
        assert.deepEqual(createWithExisting.creates, [{ name: 'c', format: 'rgba8', defaultValue: undefined }])
    } finally {
        for (const [key, desc] of restore.reverse()) {
            if (desc) Object.defineProperty(Object.prototype, key, desc)
            else delete Object.prototype[key]
        }
    }
})
