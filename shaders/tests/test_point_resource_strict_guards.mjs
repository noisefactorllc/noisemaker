import assert from 'node:assert/strict'
import test from 'node:test'
import {
    PointIdAllocator,
    PointOperatorContractError,
    PointResource,
    PointResourceError,
    assertRgbaPointFormat,
    assertValidBirthId,
    assertValidObjectId,
    comparePointIdLimbs,
    decodeLegacyPremulRgba8ToLinear,
    decodePointIdLimbs,
    encodePointIdLimbs,
    readRawRgbaTexture,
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
