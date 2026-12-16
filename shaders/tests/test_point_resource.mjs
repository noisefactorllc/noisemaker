import assert from 'node:assert/strict'
import test from 'node:test'

import {
    GpuMemoryBudget,
    GpuMemoryBudgetError,
    alignBytes,
    computeBufferBytes,
    computeStagingBufferBytes,
    computeTextureBytes,
} from '../src/runtime/gpu-memory-budget.js'
import {
    MAX_POINT_BIRTH_ID,
    MAX_POINT_OBJECT_ID,
    PointIdAllocator,
    PointIdExhaustedError,
    PointOperatorContractError,
    PointResourceError,
    assertGaussianRenderable,
    assertRgbaPointFormat,
    comparePointIdLimbs,
    decodeLegacyPremulRgba8ToLinear,
    decodePointIdLimbs,
    encodePointIdLimbs,
    validatePointOperator,
} from '../src/runtime/point-resource.js'

const BOUNDARY_OBJECT_IDS = [0, 65535, 65536, MAX_POINT_OBJECT_ID]
const BOUNDARY_BIRTH_IDS = [0, (2 ** 24) - 1, 2 ** 24, (2 ** 24) + 1, MAX_POINT_BIRTH_ID]

test('RGBA32F identity limbs round-trip exactly across all 20 boundary pairs and Float32Array storage', () => {
    const f32 = new Float32Array(20 * 4)
    let index = 0
    for (const objectId of BOUNDARY_OBJECT_IDS) {
        for (const birthId of BOUNDARY_BIRTH_IDS) {
            const limbs = encodePointIdLimbs(objectId, birthId)
            encodePointIdLimbs(objectId, birthId, f32, index * 4)
            // Every limb must survive IEEE 754 float32 storage with zero rounding.
            for (let c = 0; c < 4; c++) {
                assert.equal(f32[index * 4 + c], limbs[c], `float32 exactness for (${objectId}, ${birthId}) channel ${c}`)
            }
            const decoded = decodePointIdLimbs(
                f32[index * 4],
                f32[index * 4 + 1],
                f32[index * 4 + 2],
                f32[index * 4 + 3]
            )
            assert.deepEqual(decoded, { objectId, birthId })
            index++
        }
    }
    assert.equal(index, 20)
})

test('lexicographic limb comparison orders boundary IDs without float recombination', () => {
    const orderedPairs = []
    for (const objectId of BOUNDARY_OBJECT_IDS) {
        for (const birthId of BOUNDARY_BIRTH_IDS) {
            orderedPairs.push({ objectId, birthId, limbs: encodePointIdLimbs(objectId, birthId) })
        }
    }
    for (let i = 0; i < orderedPairs.length; i++) {
        assert.equal(comparePointIdLimbs(orderedPairs[i].limbs, orderedPairs[i].limbs), 0)
        for (let j = i + 1; j < orderedPairs.length; j++) {
            assert.equal(comparePointIdLimbs(orderedPairs[i].limbs, orderedPairs[j].limbs), -1)
            assert.equal(comparePointIdLimbs(orderedPairs[j].limbs, orderedPairs[i].limbs), 1)
        }
    }
})

test('invalid objectId and birthId values are rejected', () => {
    assert.throws(() => encodePointIdLimbs(-1, 0), RangeError)
    assert.throws(() => encodePointIdLimbs(MAX_POINT_OBJECT_ID + 1, 0), RangeError)
    assert.throws(() => encodePointIdLimbs(0, -1), RangeError)
    assert.throws(() => encodePointIdLimbs(0, MAX_POINT_BIRTH_ID + 1), RangeError)
    assert.throws(() => encodePointIdLimbs(1.5, 0), RangeError)
    assert.throws(() => encodePointIdLimbs(0, Number.NaN), RangeError)
    assert.throws(() => decodePointIdLimbs(65536, 0, 0, 0), RangeError)
    assert.throws(() => decodePointIdLimbs(0, 0, 16777216, 0), RangeError)
})

test('PointIdAllocator preflights exhaustion cleanly before mutating counters', () => {
    const objAlloc = new PointIdAllocator({ initialObjectId: MAX_POINT_OBJECT_ID - 1 })
    assert.equal(objAlloc.remainingObjectIds(), 2)
    assert.throws(() => objAlloc.preflightObjectIds(3), (err) => err instanceof PointIdExhaustedError && err.code === 'POINT_OBJECT_ID_EXHAUSTED')
    assert.equal(objAlloc.nextObjectId, MAX_POINT_OBJECT_ID - 1)

    const idA = objAlloc.allocateObjectId(MAX_POINT_BIRTH_ID - 1)
    assert.equal(idA, MAX_POINT_OBJECT_ID - 1)
    const idB = objAlloc.allocateObjectId()
    assert.equal(idB, MAX_POINT_OBJECT_ID)
    assert.equal(objAlloc.remainingObjectIds(), 0)
    assert.throws(() => objAlloc.allocateObjectId(), (err) => err instanceof PointIdExhaustedError && err.code === 'POINT_OBJECT_ID_EXHAUSTED')

    assert.equal(objAlloc.remainingBirthIds(idA), 2)
    assert.throws(
        () => objAlloc.allocateBirthIds(idA, 3),
        (err) => err instanceof PointIdExhaustedError && err.code === 'POINT_BIRTH_ID_EXHAUSTED'
    )
    // Counter was not partially consumed by the refused batch.
    assert.equal(objAlloc.nextBirthIdFor(idA), MAX_POINT_BIRTH_ID - 1)
    assert.deepEqual(objAlloc.allocateBirthIds(idA, 2), [MAX_POINT_BIRTH_ID - 1, MAX_POINT_BIRTH_ID])
    assert.equal(objAlloc.remainingBirthIds(idA), 0)
    assert.throws(
        () => objAlloc.allocateBirthId(idA),
        (err) => err instanceof PointIdExhaustedError && err.code === 'POINT_BIRTH_ID_EXHAUSTED'
    )
})

test('double-precision legacy premultiplied RGBA8 -> straight linear oracle matches exact reference values', () => {
    const mid = decodeLegacyPremulRgba8ToLinear(64, 64, 64, 128)
    assert.ok(Math.abs(mid[0] - 0.21404114048223255) < 1e-12)
    assert.ok(Math.abs(mid[1] - 0.21404114048223255) < 1e-12)
    assert.ok(Math.abs(mid[2] - 0.21404114048223255) < 1e-12)
    assert.equal(mid[3], 128 / 255)

    const low = decodeLegacyPremulRgba8ToLinear(1, 1, 1, 255)
    const expectedLow = 1 / (255 * 12.92)
    assert.ok(Math.abs(low[0] - expectedLow) < 1e-15)
    assert.equal(low[3], 1)

    assert.deepEqual(decodeLegacyPremulRgba8ToLinear(255, 0, 0, 255), [1, 0, 0, 1])
    assert.deepEqual(decodeLegacyPremulRgba8ToLinear(0, 0, 0, 0), [0, 0, 0, 0])
    // Premultiplied RGB exceeding alpha clamps cleanly to 1 before sRGB decode.
    assert.deepEqual(decodeLegacyPremulRgba8ToLinear(255, 128, 0, 128), [1, 1, 0, 128 / 255])
})

test('RGBA-only format enforcement, Gaussian refusal, and operator contract validation', () => {
    assert.equal(assertRgbaPointFormat('rgba32f'), 'rgba32f')
    assert.equal(assertRgbaPointFormat('rgba8'), 'rgba8')
    for (const bad of ['r32f', 'rgba32uint', 'rgba16f', 'rg32f', 'r8']) {
        assert.throws(() => assertRgbaPointFormat(bad), TypeError)
    }

    assert.throws(
        () => assertGaussianRenderable({ kind: 'points', attributes: { xyz: {}, ids: {} } }),
        (err) => err instanceof PointResourceError && err.code === 'POINT_RESOURCE_NOT_GAUSSIAN'
    )
    assert.equal(
        assertGaussianRenderable({ kind: 'gaussians', attributes: { xyz: {}, ids: {}, scale: {}, rotation: {} } }),
        true
    )

    const attrs = { xyz: {}, vel: {}, legacyRgba: {}, ids: {}, customPayload: {} }
    const valid = validatePointOperator({
        name: 'moveCenter',
        reads: ['xyz', 'ids'],
        writes: ['xyz'],
        preserves: 'all-untouched',
        drops: [],
        topologyChange: 'none',
    }, attrs, { kind: 'points' })
    assert.ok(valid.preservedNames.includes('customPayload'))

    // Refuses undeclared loss of unknown custom attribute.
    assert.throws(() => validatePointOperator({
        name: 'leaky',
        reads: ['xyz'],
        writes: ['xyz'],
        preserves: ['vel', 'legacyRgba', 'ids'],
        drops: [],
        topologyChange: 'none',
    }, attrs, { kind: 'points' }), (err) => err instanceof PointOperatorContractError && err.code === 'POINT_OPERATOR_UNDECLARED_DROP')

    // Refuses non-RGBA created attribute.
    assert.throws(() => validatePointOperator({
        name: 'badFormat',
        reads: ['xyz'],
        writes: [],
        creates: [{ name: 'depthScalar', format: 'r32f' }],
        topologyChange: 'none',
    }, attrs, { kind: 'points' }), TypeError)

    // Refuses Gaussian-only operator on ordinary point resource.
    assert.throws(() => validatePointOperator({
        name: 'splatProject',
        reads: ['xyz'],
        writes: [],
        requiresGaussian: true,
        topologyChange: 'none',
    }, attrs, { kind: 'points' }), (err) => err instanceof PointResourceError && err.code === 'POINT_RESOURCE_NOT_GAUSSIAN')
})

test('GpuMemoryBudget enforces exact padded byte sums and simultaneous old+new replacement residency', () => {
    // Legacy emitter 72 B/slot + billboard order pair 32 B/slot = 104 B/slot at 64x64.
    const emitterBytes =
        2 * computeTextureBytes({ width: 64, height: 64, format: 'rgba32f' }) +
        2 * computeTextureBytes({ width: 64, height: 64, format: 'rgba32f' }) +
        2 * computeTextureBytes({ width: 64, height: 64, format: 'rgba8' })
    const orderBytes = 2 * computeTextureBytes({ width: 64, height: 64, format: 'rgba32f' })
    assert.equal(emitterBytes, 64 * 64 * 72)
    assert.equal(orderBytes, 64 * 64 * 32)
    assert.equal(emitterBytes + orderBytes, 425984)

    // Non-power-of-two WebGPU staging padding (201x201 RGBA8 -> 1024 B/row * 201 = 205,824 B).
    assert.equal(computeStagingBufferBytes({ width: 201, height: 201, format: 'rgba8', backend: 'webgpu' }), 205824)
    assert.equal(computeStagingBufferBytes({ width: 201, height: 201, format: 'rgba8', backend: 'webgl2' }), 161604)
    assert.equal(alignBytes(201 * 4, 256), 1024)
    assert.equal(computeBufferBytes(13, 16), 16)

    const budget = new GpuMemoryBudget({ limitBytes: Infinity })
    budget.reserve([
        { id: 'obj_a', category: 'object', bytes: 65536, owner: 'r1' },
        { id: 'ord_a', category: 'order', bytes: 131072, owner: 'r1' },
        { id: 'view_a', category: 'view', bytes: 16384, owner: 'v1' },
        { id: 'tgt_a', category: 'target', bytes: 32768, owner: 'p1' },
    ])
    const baseBytes = 65536 + 131072 + 16384 + 32768
    assert.equal(budget.liveBytes, baseBytes)

    // Staged replacement of obj_a (65536 B) requires simultaneous old + new residency.
    const required = baseBytes + 65536
    budget.setLimitBytes(required - 1)
    let allocateCalled = false
    assert.throws(() => budget.transaction(
        [{ id: 'obj_a_v2', category: 'object', bytes: 65536, owner: 'r1' }],
        {
            releaseIds: ['obj_a'],
            allocate: () => { allocateCalled = true },
        }
    ), (err) => err instanceof GpuMemoryBudgetError && err.requiredBytes === required)
    assert.equal(allocateCalled, false)
    assert.equal(budget.liveBytes, baseBytes)
    assert.equal(budget.has('obj_a'), true)

    // Exact budget admits and records true peak simultaneous residency.
    budget.setLimitBytes(required)
    let peakDuringAllocate = 0
    budget.transaction(
        [{ id: 'obj_a_v2', category: 'object', bytes: 65536, owner: 'r1' }],
        {
            releaseIds: ['obj_a'],
            allocate: () => { peakDuringAllocate = budget.liveBytes },
        }
    )
    assert.equal(peakDuringAllocate, required)
    assert.equal(budget.peakBytes, required)
    assert.equal(budget.liveBytes, baseBytes)
    assert.equal(budget.has('obj_a'), false)
    assert.equal(budget.has('obj_a_v2'), true)

    // Mid-allocation throw rolls back staged reservations and preserves prior live bytes/entries.
    let rollbackCalled = false
    assert.throws(() => budget.transaction(
        [{ id: 'obj_a_v3', category: 'object', bytes: 65536, owner: 'r1' }],
        {
            releaseIds: ['obj_a_v2'],
            allocate: () => { throw new Error('simulated allocation failure') },
            rollback: () => { rollbackCalled = true },
        }
    ), /simulated allocation failure/)
    assert.equal(rollbackCalled, true)
    assert.equal(budget.liveBytes, baseBytes)
    assert.equal(budget.has('obj_a_v2'), true)
    assert.equal(budget.has('obj_a_v3'), false)

    // Cleanup leaves zero surviving allocations.
    budget.releaseOwner('r1')
    budget.releaseOwner('v1')
    budget.releaseOwner('p1')
    assert.equal(budget.liveCount, 0)
    assert.equal(budget.liveBytes, 0)
})
