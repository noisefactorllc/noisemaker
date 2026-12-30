import assert from 'node:assert/strict'
import test from 'node:test'

import {
    GpuMemoryBudget,
    GpuMemoryBudgetError,
    alignBytes,
    bytesPerPixelForFormat,
    computeBufferBytes,
    computeStagingBufferBytes,
    computeTextureBytes,
    measurePipelineBytes,
} from '../src/runtime/gpu-memory-budget.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { GaussianRenderer } from '../src/rendering/gaussian-renderer.js'
import { createPointView } from '../src/renderer/point-view.js'
import { buildLayoutV1RoundtripFixture } from './helpers/point-attribute-layout-fixtures.mjs'
import {
    MAX_POINT_BIRTH_ID,
    MAX_POINT_OBJECT_ID,
    PointIdAllocator,
    PointIdExhaustedError,
    PointOperatorContractError,
    PointResource,
    PointResourceError,
    assertGaussianRenderable,
    assertRgbaPointFormat,
    comparePointIdLimbs,
    decodeLegacyPremulRgba8ToLinear,
    decodePointIdLimbs,
    encodePointIdLimbs,
    readRawRgbaTexture,
    validatePointOperator,
    writeRawRgbaTexture,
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

function createMemoryTrackedWebGpuDouble({ withCopyTextureToTexture = true } = {}) {
    if (!globalThis.GPUBufferUsage) {
        globalThis.GPUBufferUsage = { COPY_DST: 8, MAP_READ: 1 }
    }
    if (!globalThis.GPUMapMode) {
        globalThis.GPUMapMode = { READ: 1 }
    }
    let liveTextureBytes = 0
    let liveBufferBytes = 0
    let peakTotalBytes = 0
    const recordPeak = () => {
        const total = liveTextureBytes + liveBufferBytes
        if (total > peakTotalBytes) peakTotalBytes = total
    }
    const formatBpp = (format) => computeTextureBytes({ width: 1, height: 1, format })
    const textures = new Map()
    const device = {
        createBuffer({ size }) {
            const raw = new Uint8Array(size)
            liveBufferBytes += size
            recordPeak()
            let destroyed = false
            return {
                size,
                _raw: raw,
                async mapAsync() {},
                getMappedRange() { return raw.buffer },
                unmap() {},
                destroy() {
                    if (destroyed) return
                    destroyed = true
                    liveBufferBytes -= size
                },
            }
        },
        createCommandEncoder() {
            const ops = []
            const enc = {
                copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, { width, height }) {
                    ops.push(() => {
                        const rowBytes = width * texture._bpp
                        for (let y = 0; y < height; y++) {
                            buffer._raw.set(
                                texture._raw.subarray(y * rowBytes, (y + 1) * rowBytes),
                                y * bytesPerRow
                            )
                        }
                    })
                },
                finish() { return ops },
            }
            if (withCopyTextureToTexture) {
                enc.copyTextureToTexture = ({ texture: src }, { texture: dst }) => {
                    ops.push(() => { dst._raw.set(src._raw) })
                }
            }
            return enc
        },
    }
    const queue = {
        writeTexture({ texture }, data, { bytesPerRow }, { width, height }) {
            const srcBytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            const dstRowBytes = width * texture._bpp
            for (let y = 0; y < height; y++) {
                texture._raw.set(
                    srcBytes.subarray(y * bytesPerRow, y * bytesPerRow + dstRowBytes),
                    y * dstRowBytes
                )
            }
        },
        submit(commandLists) {
            for (const ops of commandLists) {
                for (const fn of ops) fn()
            }
        },
        async onSubmittedWorkDone() {},
    }
    const backend = {
        device,
        queue,
        textures,
        createTexture(id, spec) {
            const bpp = formatBpp(spec.format)
            const bytes = spec.width * spec.height * bpp
            const raw = new Uint8Array(bytes)
            liveTextureBytes += bytes
            recordPeak()
            let destroyed = false
            const handle = {
                _raw: raw,
                _bpp: bpp,
                _bytes: bytes,
                destroy() {
                    if (destroyed) return
                    destroyed = true
                    liveTextureBytes -= bytes
                },
            }
            const prev = textures.get(id)
            textures.set(id, {
                handle,
                width: spec.width,
                height: spec.height,
                format: spec.format,
                gpuFormat: bpp === 16 ? 'rgba32float' : bpp === 8 ? 'rgba16float' : 'rgba8unorm',
            })
            if (prev) prev.handle.destroy()
            return handle
        },
        destroyTexture(id) {
            const rec = textures.get(id)
            if (rec) {
                rec.handle.destroy()
                textures.delete(id)
            }
        },
        getMemoryStats() {
            return {
                liveTextureBytes,
                liveBufferBytes,
                liveTotalBytes: liveTextureBytes + liveBufferBytes,
                peakTotalBytes,
            }
        },
        resetPeak() {
            peakTotalBytes = liveTextureBytes + liveBufferBytes
        },
    }
    return backend
}

function createAttachedEmitterDouble(backend, width, height, budget, colorFormat = 'rgba8') {
    const surfaces = new Map()
    const specs = [
        ['xyz', 'rgba32f'],
        ['vel', 'rgba32f'],
        ['rgba', colorFormat],
    ]
    for (const [name, format] of specs) {
        const readId = `global_${name}_node_1_read`
        const writeId = `global_${name}_node_1_write`
        backend.createTexture(readId, { width, height, format })
        backend.createTexture(writeId, { width, height, format })
        surfaces.set(`${name}_node_1`, { read: readId, write: writeId })
        if (budget) {
            const bytes = computeTextureBytes({ width, height, format })
            budget.reserve([
                { id: readId, category: 'object', bytes, owner: 'legacy_emitter' },
                { id: writeId, category: 'object', bytes, owner: 'legacy_emitter' },
            ])
        }
    }
    return {
        backend,
        surfaces,
        clock: { stepsSinceStart: 0 },
        graph: {
            stepStateKeys: {
                1: {
                    op: 'render.pointsEmit',
                    state: {
                        global_xyz: 'global_xyz_node_1',
                        global_vel: 'global_vel_node_1',
                        global_rgba: 'global_rgba_node_1',
                    },
                },
            },
        },
        parseGlobalName(virtualId) {
            return virtualId.replace(/^global_/, '')
        },
        _registerPointResource() {},
        _unregisterPointResource() {},
    }
}

for (const attached of [false, true]) {
    test(`failed ${attached ? 'attached' : 'standalone'} point creation releases only registered textures`, () => {
        for (const registered of [false, true]) {
            const backend = createMemoryTrackedWebGpuDouble()
            const budget = new GpuMemoryBudget()
            const pipeline = attached ? createAttachedEmitterDouble(backend, 2, 1, budget) : null
            const original = new Map(backend.textures)
            const { liveTextureBytes } = backend.getMemoryStats()
            const bytes = budget.liveBytes
            const create = backend.createTexture.bind(backend)
            const destroy = backend.destroyTexture.bind(backend)
            const destroyed = []
            const failure = new Error('point texture allocation failed')
            backend.createTexture = (id, spec) => {
                if (registered) create(id, spec)
                throw failure
            }
            backend.destroyTexture = id => {
                destroyed.push(id)
                destroy(id)
            }
            assert.throws(() => attached
                ? PointResource.attachToLegacyEmitter({ pipeline, budget })
                : PointResource.createStandalone({ backend, budget, width: 2, height: 1 }),
            error => error === failure)
            assert.equal(destroyed.length, registered ? 1 : 0)
            assert.deepEqual(backend.textures, original)
            assert.equal(backend.getMemoryStats().liveTextureBytes, liveTextureBytes)
            assert.equal(budget.liveBytes, bytes)
        }
    })
}

test('standalone Gaussian and custom defaults cover storage beyond capacity and survive partial writes', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const tag = [19, 0, 73, 255]
    const points = PointResource.createStandalone({
        backend, width: 3, height: 2, capacity: 4, kind: 'gaussians',
        customAttributes: [{ name: 'tag', format: 'rgba8', defaultValue: tag }],
    })
    const scale = [1, 1, 1, 0]
    const rotation = [0, 0, 0, 1]
    for (const [name, value] of Object.entries({ scale, rotation, tag })) {
        const { data } = await points.readAttribute(name)
        assert.deepEqual(Array.from(data), Array(6).fill(value).flat(), name)
    }
    await points.writeSlots([{ slot: 0, xyz: [1, 0, 0, 1], custom: { tag: [1, 2, 3, 4] } }], { clearUnlisted: false })
    const { slots } = await points.readSnapshot()
    assert.deepEqual(slots[0].custom.tag, [1, 2, 3, 4])
    assert.deepEqual(slots[3].custom.tag, tag)
    assert.deepEqual(slots[3].scale, scale)
    assert.deepEqual(slots[3].rotation, rotation)
    points.dispose()
})

test('disposal during an asynchronous point replacement rolls back all staged resources', async t => {
    for (const operation of ['stageReplaceOwnedAttributes', 'replaceFromPortablePackage', 'convertToGaussians']) {
        await t.test(operation, async () => {
            const backend = createMemoryTrackedWebGpuDouble()
            const budget = new GpuMemoryBudget()
            const { files } = buildLayoutV1RoundtripFixture()
            const points = operation === 'replaceFromPortablePackage'
                ? await PointResource.fromPortablePackage(files, { backend, budget })
                : PointResource.createStandalone({ backend, budget, width: 2, height: 1 })
            const pending = operation === 'replaceFromPortablePackage'
                ? points.replaceFromPortablePackage(files)
                : points[operation]()
            points.dispose()
            await assert.rejects(pending, { code: 'POINT_RESOURCE_DISPOSED' })
            points.dispose()
            assert.equal(backend.textures.size, 0)
            assert.equal(backend.getMemoryStats().liveTotalBytes, 0)
            assert.equal(budget.liveBytes, 0)
            assert.equal(budget.liveCount, 0)
        })
    }
})

test('disposal during an asynchronous conversion after its synchronous commit frees the budget', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const budget = new GpuMemoryBudget()
    const points = PointResource.createStandalone({ backend, budget, width: 2, height: 1 })
    const pending = points.convertToGaussians()
    await Promise.resolve()
    points.dispose()
    await assert.rejects(pending, { code: 'POINT_RESOURCE_DISPOSED' })
    assert.equal(backend.textures.size, 0)
    assert.equal(budget.liveBytes, 0)
    assert.equal(budget.liveCount, 0)
})

test('pending release IDs cannot be replaced or released by another budget transaction', async () => {
    const budget = new GpuMemoryBudget()
    const old = { id: 'x', category: 'object', owner: 'points', bytes: 8 }
    budget.reserve([old])
    const callbacks = { releaseIds: ['x'], allocate() {} }
    const pending = budget.transactionAsync([{ ...old, id: 'y' }], callbacks)
    assert.throws(() => budget.transaction([old], callbacks), /in-flight transaction/)
    await assert.rejects(budget.transactionAsync([], callbacks), /in-flight transaction/)
    await pending
    assert.equal(budget.liveBytes, 8)
    assert.equal(budget.has('y'), true)
    assert.equal(budget.has('x'), false)
    budget.reserve([old])
    await assert.rejects(budget.transactionAsync([], { ...callbacks, allocate() { throw new Error('failed') } }), /failed/)
    assert.equal(budget.has('x'), true)
    budget.transaction([old], callbacks)
    assert.equal(budget.liveBytes, 16)
})

test('conversion gives live points Gaussian defaults and respects explicit attribute data', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const points = PointResource.createStandalone({ backend, width: 2, height: 1 })
    await points.writeSlots([{ slot: 1, xyz: [2, 3, 4, 1] }])
    await points.convertToGaussians()
    const { slots } = await points.readSnapshot()
    assert.equal(slots[1].alive, true)
    assert.deepEqual(slots[1].scale, [1, 1, 1, 0])
    assert.deepEqual(slots[1].rotation, [0, 0, 0, 1])
    points.dispose()

    const explicit = PointResource.createStandalone({ backend, width: 1, height: 1 })
    const scaleData = new Float32Array([2, 3, 4, 0])
    const rotationData = new Float32Array([0, 1, 0, 0])
    const linearColorData = new Float32Array([0.25, 0.5, 0.75, 1])
    await explicit.convertToGaussians({ scaleData, rotationData, linearColorData })
    assert.deepEqual((await explicit.readAttribute('scale')).data, scaleData)
    assert.deepEqual((await explicit.readAttribute('rotation')).data, rotationData)
    assert.deepEqual((await explicit.readAttribute('linearColor')).data, linearColorData)
    explicit.dispose()
})

test('attachment initializes owned defaults without writing to borrowed textures', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const pipeline = createAttachedEmitterDouble(backend, 2, 1)
    const xyz = new Float32Array([1, 2, 3, 1, 0, 0, 0, 0])
    await writeRawRgbaTexture(backend, 'global_xyz_node_1_read', xyz)
    const value = [-1, 0, 0.5, 3]
    const points = PointResource.attachToLegacyEmitter({
        pipeline, customAttributes: [{ name: 'weight', format: 'rgba32f', defaultValue: value }],
    })
    assert.deepEqual((await points.readAttribute('xyz')).data, xyz)
    assert.deepEqual((await points.readAttribute('weight')).data, new Float32Array([...value, ...value]))
    points.dispose()
})

test('attached float emitter preserves signed and bright colors through writes, compaction and respawn', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const pipeline = createAttachedEmitterDouble(backend, 3, 1, null, 'rgba32f')
    const points = PointResource.attachToLegacyEmitter({ pipeline })
    const color = [-0.25, 2.5, 0.125, 0.5]
    const bytes = new Uint8Array([127, 42, 0, 128])
    await points.writeSlots([
        { slot: 1, xyz: [1, 2, 3, 1], legacyRgba: color },
        { slot: 2, xyz: [4, 5, 6, 1], legacyRgba: bytes },
    ], { clearUnlisted: true })
    assert.equal(points.attributes.legacyRgba.format, 'rgba32f')
    await points.compact()
    await points.respawnIntoSlot(2, { position: [1, 1, 1] })
    const read = await points.readAttribute('legacyRgba')
    assert.equal(read.format, 'rgba32f')
    assert.deepEqual(read.data, new Float32Array([...color, 127 / 255, 42 / 255, 0, 128 / 255, 1, 1, 1, 1]))
    await assert.rejects(points.exportToPortablePackage(buildLayoutV1RoundtripFixture().files),
        error => error.code === 'POINT_COLOR_OUT_OF_RANGE')
    assert.deepEqual((await points.readAttribute('legacyRgba')).data, read.data)
    points.dispose()
})

test('attached float emitter reads and writes demoted MRT textures as float32 with padded rows', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const pipeline = createAttachedEmitterDouble(backend, 3, 2, null, 'rgba16f')
    const velocity = pipeline.surfaces.get('vel_node_1').read
    backend.createTexture(velocity, { width: 3, height: 2, format: 'rgba16f' })
    const points = PointResource.attachToLegacyEmitter({ pipeline })
    const color = [-0.25, 2.5, 2 ** -24, 0.5]
    const vel = [65504, -3, 1.125, 0]
    await points.writeSlots([{ slot: 4, xyz: [1, 2, 3, 1], legacyRgba: color, vel }], { clearUnlisted: true })
    const packed = backend.textures.get(points.getAttributeTextureId('legacyRgba')).handle._raw
    assert.deepEqual([...new Uint16Array(packed.buffer).slice(16, 20)], [0xb400, 0x4100, 1, 0x3800])
    await points.compact()
    for (const [name, expected] of [['legacyRgba', color], ['vel', vel]]) {
        const read = await points.readAttribute(name)
        assert.equal(read.format, 'rgba32f')
        assert.deepEqual(read.data.slice(0, 4), new Float32Array(expected))
    }
    points.dispose()
})

test('attached float emitter loads and replaces byte packages with normalized colors and defaults', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const pipeline = createAttachedEmitterDouble(backend, 4, 4, null, 'rgba32f')
    const { files, buffers, definition } = buildLayoutV1RoundtripFixture({ centerColor: [31, 64, 94, 127] })
    const legacy = definition.pointAttributeLayout.attributes.find(attr => attr.name === 'legacyRgba')
    legacy.defaultValue = [51, 102, 153, 255]
    files.set('definition.json', new TextEncoder().encode(JSON.stringify(definition)))
    const points = await PointResource.fromPortablePackage(files, { pipeline })
    const checkImport = async () => {
        assert.equal(points.attributes.legacyRgba.format, 'rgba32f')
        assert.deepEqual(points.attributes.legacyRgba.defaultValue, [0.2, 0.4, 0.6, 1])
        assert.deepEqual((await points.readAttribute('legacyRgba')).data,
            Float32Array.from(buffers.legacyRgba, byte => byte / 255))
        const exported = await points.exportToPortablePackage(files)
        assert.deepEqual(exported.layout.attributes.find(attr => attr.name === 'legacyRgba'), legacy)
        assert.deepEqual(exported.assets.get(legacy.asset), buffers.legacyRgba)
    }
    await checkImport()
    await points.writeSlots([], { clearUnlisted: true })
    assert.deepEqual((await points.readAttribute('legacyRgba')).data.slice(0, 4), new Float32Array([0.2, 0.4, 0.6, 1]))
    await points.replaceFromPortablePackage(files)
    await checkImport()
    points.dispose()
})

test('operator defaults are visible before execution and existing attributes keep their data', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const points = PointResource.createStandalone({ backend, width: 1, height: 2 })
    const value = [0, 9, 127, 255]
    const operator = {
        name: 'label', topologyChange: 'none',
        creates: [{ name: 'tag', format: 'rgba8', defaultValue: value }],
    }
    await points.applyOperator(operator, async resource => {
        assert.deepEqual((await resource.readAttribute('tag')).data, new Uint8Array([...value, ...value]))
    })
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    await writeRawRgbaTexture(backend, points.getAttributeTextureId('tag'), bytes)
    await points.applyOperator(operator)
    assert.deepEqual((await points.readAttribute('tag')).data, bytes)
    points.dispose()
})

test('a synchronous default upload failure rolls back the texture and its budget reservation', () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const budget = new GpuMemoryBudget()
    backend.queue.writeTexture = () => { throw new Error('upload failed') }
    assert.throws(() => PointResource.createStandalone({
        backend, budget, width: 2, height: 1, kind: 'gaussians',
    }), /upload failed/)
    assert.equal(backend.textures.size, 0)
    assert.equal(backend.getMemoryStats().liveTotalBytes, 0)
    assert.equal(budget.liveBytes, 0)
    assert.equal(budget.liveCount, 0)
})

test('writeSlots preflights mixed explicit and automatic births in both orders and at MAX_POINT_BIRTH_ID without aliasing', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const makeResource = (initialBirthId = 0) => PointResource.createStandalone({
        backend,
        width: 2,
        height: 1,
        objectId: 7,
        initialBirthId,
    })

    // Order A: explicit birthId 0 first, automatic second -> distinct (7, 0) and (7, 1).
    const rA = makeResource(0)
    await rA.writeSlots([
        { slot: 0, xyz: [1, 1, 1, 1], birthId: 0 },
        { slot: 1, xyz: [2, 1, 1, 1] },
    ], { clearUnlisted: true })
    const snapA = await rA.readSnapshot()
    assert.equal(snapA.header.activeCount, 2)
    assert.equal(snapA.byIdentity.size, 2)
    assert.equal(snapA.slots[0].birthId, 0)
    assert.equal(snapA.slots[1].birthId, 1)
    assert.equal(rA.idAllocator.nextBirthIdFor(7), 2)

    // Order B (reversed): automatic first, explicit birthId 0 second -> distinct (7, 1) and (7, 0).
    const rB = makeResource(0)
    await rB.writeSlots([
        { slot: 0, xyz: [1, 1, 1, 1] },
        { slot: 1, xyz: [2, 1, 1, 1], birthId: 0 },
    ], { clearUnlisted: true })
    const snapB = await rB.readSnapshot()
    assert.equal(snapB.header.activeCount, 2)
    assert.equal(snapB.byIdentity.size, 2)
    assert.equal(snapB.slots[0].birthId, 1)
    assert.equal(snapB.slots[1].birthId, 0)
    assert.equal(rB.idAllocator.nextBirthIdFor(7), 2)

    // Maximum boundary: explicit MAX_POINT_BIRTH_ID + automatic in EITHER order MUST refuse atomically.
    for (const entries of [
        [{ slot: 0, xyz: [1, 1, 1, 1], birthId: MAX_POINT_BIRTH_ID }, { slot: 1, xyz: [2, 1, 1, 1] }],
        [{ slot: 0, xyz: [1, 1, 1, 1] }, { slot: 1, xyz: [2, 1, 1, 1], birthId: MAX_POINT_BIRTH_ID }],
    ]) {
        const rMax = makeResource(MAX_POINT_BIRTH_ID)
        const revBefore = rMax.revision
        const nextBefore = rMax.idAllocator.nextBirthIdFor(7)
        const idsBefore = Array.from((await rMax.readAttribute('ids')).data)
        await assert.rejects(
            () => rMax.writeSlots(entries, { clearUnlisted: true }),
            (err) => err instanceof PointIdExhaustedError && err.code === 'POINT_BIRTH_ID_EXHAUSTED'
        )
        assert.equal(rMax.revision, revBefore)
        assert.equal(rMax.idAllocator.nextBirthIdFor(7), nextBefore)
        assert.deepEqual(Array.from((await rMax.readAttribute('ids')).data), idsBefore)
        rMax.dispose()
    }

    // Duplicate explicit birthIds in batch or colliding with a retained live slot MUST refuse atomically.
    const revBeforeDup = rA.revision
    const nextBeforeDup = rA.idAllocator.nextBirthIdFor(7)
    await assert.rejects(
        () => rA.writeSlots([{ slot: 1, xyz: [3, 3, 3, 1], birthId: 0 }], { clearUnlisted: false }),
        (err) => err instanceof PointResourceError && err.code === 'POINT_IDENTITY_DUPLICATE'
    )
    assert.equal(rA.revision, revBeforeDup)
    assert.equal(rA.idAllocator.nextBirthIdFor(7), nextBeforeDup)

    rA.dispose()
    rB.dispose()
    assert.equal(backend.getMemoryStats().liveTotalBytes, 0)
})

test('syncFromLegacyGpu preserves survivor identities and custom payloads, resets payloads on W=2 respawn, and is idempotent on unchanged frames', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const pipeline = createAttachedEmitterDouble(backend, 2, 1, null)
    const points = PointResource.attachToLegacyEmitter({
        pipeline,
        objectId: 7,
        customAttributes: [{ name: 'tag', format: 'rgba8', defaultValue: [0, 0, 0, 0] }],
    })

    // Seed [W, birth, tag] = [[1, 0, 31], [1, 1, 73]].
    await points.writeSlots([
        { slot: 0, xyz: [1, 0, 0, 1], birthId: 0, custom: { tag: [31, 0, 0, 255] } },
        { slot: 1, xyz: [2, 0, 0, 1], birthId: 1, custom: { tag: [73, 0, 0, 255] } },
    ], { clearUnlisted: true })

    // Externally update ONLY slot 1 in legacy global_xyz to a new center with W = 2 (respawn).
    const xyzTexId = points.getAttributeTextureId('xyz')
    const legacyXyz = new Float32Array([1, 0, 0, 1, 9, 4, -2, 2])
    await writeRawRgbaTexture(backend, xyzTexId, legacyXyz)

    await points.syncFromLegacyGpu()
    const snap1 = await points.readSnapshot()
    assert.equal(snap1.slots[0].w, 1)
    assert.equal(snap1.slots[0].birthId, 0, 'survivor slot 0 must preserve its birthId')
    assert.deepEqual(snap1.slots[0].custom.tag, [31, 0, 0, 255], 'survivor slot 0 must preserve its custom tag')
    assert.equal(snap1.slots[1].w, 2)
    assert.equal(snap1.slots[1].birthId, 2, 'respawned slot 1 must receive a fresh birthId')
    assert.deepEqual(snap1.slots[1].custom.tag, [0, 0, 0, 0], 'respawned slot 1 must reset custom payload')

    // Repeated sync of the exact same unchanged frame must be idempotent (0 new births, same revision).
    const revAfterRespawn = points.revision
    const nextAfterRespawn = points.idAllocator.nextBirthIdFor(7)
    await points.syncFromLegacyGpu()
    const snap2 = await points.readSnapshot()
    assert.equal(points.revision, revAfterRespawn)
    assert.equal(points.idAllocator.nextBirthIdFor(7), nextAfterRespawn)
    assert.equal(snap2.slots[0].birthId, 0)
    assert.equal(snap2.slots[1].birthId, 2)
    assert.deepEqual(snap2.slots[0].custom.tag, [31, 0, 0, 255])
    assert.deepEqual(snap2.slots[1].custom.tag, [0, 0, 0, 0])

    points.dispose()
    for (const id of [...backend.textures.keys()]) backend.destroyTexture(id)
    assert.equal(backend.getMemoryStats().liveTotalBytes, 0)
})

test('narrow padded-row WebGPU replacement and budgeted staging never exceed independent driver byte limits', async () => {
    // Case 1: 2x1 attached emitter (144 B double-buffered legacy surfaces + 40 B owned ids+tag = 184 B live;
    // staged replacement of 40 B requires exactly 224 B with zero staging buffers!).
    const backend = createMemoryTrackedWebGpuDouble({ withCopyTextureToTexture: true })
    const budget = new GpuMemoryBudget({ limitBytes: Infinity })
    const pipeline = createAttachedEmitterDouble(backend, 2, 1, budget)
    const points = PointResource.attachToLegacyEmitter({
        pipeline,
        objectId: 7,
        budget,
        customAttributes: [{ name: 'tag', format: 'rgba8', defaultValue: [0, 0, 0, 0] }],
    })
    await points.writeSlots([
        { slot: 0, xyz: [1, 0, 0, 1], birthId: 0, custom: { tag: [31, 0, 0, 255] } },
        { slot: 1, xyz: [2, 0, 0, 1], birthId: 1, custom: { tag: [73, 0, 0, 255] } },
    ], { clearUnlisted: true })

    const liveBefore = budget.liveBytes // 144 + 40 = 184 B
    const replacementBytes = 40 // 2x1 rgba32f (32 B) + 2x1 rgba8 (8 B)
    const required = liveBefore + replacementBytes // 224 B
    assert.equal(backend.getMemoryStats().liveTotalBytes, liveBefore)

    // Refused at required - 1: independent driver peak stays at liveBefore (no texture or buffer allocated).
    backend.resetPeak()
    budget.setLimitBytes(required - 1)
    await assert.rejects(() => points.stageReplaceOwnedAttributes(), GpuMemoryBudgetError)
    assert.equal(backend.getMemoryStats().peakTotalBytes, liveBefore)

    // Admitted at required: independent driver peak equals exact required (224 B, 0 uncharged staging buffers!).
    backend.resetPeak()
    budget.setLimitBytes(required)
    await points.stageReplaceOwnedAttributes()
    assert.equal(budget.peakBytes, required)
    assert.equal(backend.getMemoryStats().peakTotalBytes, required)
    assert.equal(backend.getMemoryStats().liveTotalBytes, liveBefore)

    // Verify copied payloads survived zero-staging GPU-to-GPU replacement intact.
    budget.setLimitBytes(Infinity)
    const snap = await points.readSnapshot()
    assert.equal(snap.slots[0].birthId, 0)
    assert.deepEqual(snap.slots[0].custom.tag, [31, 0, 0, 255])
    assert.equal(snap.slots[1].birthId, 1)
    assert.deepEqual(snap.slots[1].custom.tag, [73, 0, 0, 255])

    // Public readAttribute() and syncFromLegacyGpu() MUST charge the resource budget by default
    // for 256 B narrow-row WebGPU staging buffers (no opt-in flag required).
    const stagingLimitExact = liveBefore + 256
    const revBeforeStagingRefusal = points.revision
    const nextBirthBeforeStagingRefusal = points.idAllocator.nextBirthIdFor(7)
    backend.resetPeak()
    budget.setLimitBytes(stagingLimitExact - 1)
    await assert.rejects(
        () => points.readAttribute('ids'),
        (err) => err instanceof GpuMemoryBudgetError && err.requiredBytes === stagingLimitExact
    )
    assert.equal(backend.getMemoryStats().peakTotalBytes, liveBefore)
    assert.equal(budget.liveBytes, liveBefore)

    // Plain syncFromLegacyGpu() must also refuse before creating any staging buffer or advancing revision.
    backend.resetPeak()
    await assert.rejects(
        () => points.syncFromLegacyGpu(),
        (err) => err instanceof GpuMemoryBudgetError && err.requiredBytes === stagingLimitExact
    )
    assert.equal(backend.getMemoryStats().peakTotalBytes, liveBefore)
    assert.equal(points.revision, revBeforeStagingRefusal)
    assert.equal(points.idAllocator.nextBirthIdFor(7), nextBirthBeforeStagingRefusal)
    assert.equal(budget.liveBytes, liveBefore)

    // Mid-sync refusal atomicity: allow xyz + ids readbacks to pass on a W=2 respawn, then drop the
    // limit before the owned custom 'tag' readback -> MUST refuse BEFORE writing ids or mutating counters!
    budget.setLimitBytes(Infinity)
    await points.syncFromLegacyGpu() // establish synced baseline
    const idsBeforeAtomicRefusal = Array.from((await points.readAttribute('ids')).data)
    const tagBeforeAtomicRefusal = Array.from((await points.readAttribute('tag')).data)
    const revBeforeAtomicRefusal = points.revision
    const nextBeforeAtomicRefusal = points.idAllocator.nextBirthIdFor(7)
    await writeRawRgbaTexture(backend, points.getAttributeTextureId('xyz'), new Float32Array([
        1, 0, 0, 1,
        9, 9, 9, 2,
    ]))
    const origReadAttr = points.readAttribute.bind(points)
    let readCallIndex = 0
    points.readAttribute = async (name, options) => {
        readCallIndex += 1
        if (name === 'tag') {
            budget.setLimitBytes(stagingLimitExact - 1)
        }
        return origReadAttr(name, options)
    }
    try {
        budget.setLimitBytes(stagingLimitExact)
        await assert.rejects(
            () => points.syncFromLegacyGpu(),
            (err) => err instanceof GpuMemoryBudgetError && err.requiredBytes === stagingLimitExact
        )
    } finally {
        points.readAttribute = origReadAttr
    }
    assert.ok(readCallIndex >= 3, 'mid-sync refusal test must reach owned attribute readback')
    budget.setLimitBytes(Infinity)
    assert.equal(points.revision, revBeforeAtomicRefusal, 'mid-sync refusal must not advance revision')
    assert.equal(points.idAllocator.nextBirthIdFor(7), nextBeforeAtomicRefusal, 'mid-sync refusal must not advance birth counter')
    assert.deepEqual(Array.from((await points.readAttribute('ids')).data), idsBeforeAtomicRefusal, 'mid-sync refusal must leave ids texture untouched')
    assert.deepEqual(Array.from((await points.readAttribute('tag')).data), tagBeforeAtomicRefusal, 'mid-sync refusal must leave owned custom texture untouched')

    // At exact stagingLimitExact (liveBefore + 256 B), both plain readAttribute and syncFromLegacyGpu admit cleanly.
    backend.resetPeak()
    budget.setLimitBytes(stagingLimitExact)
    const rawIds = await points.readAttribute('ids')
    assert.equal(rawIds.data.length, 8)
    assert.equal(budget.peakBytes, stagingLimitExact)
    assert.equal(backend.getMemoryStats().peakTotalBytes, stagingLimitExact)
    assert.equal(backend.getMemoryStats().liveTotalBytes, liveBefore)

    backend.resetPeak()
    await points.syncFromLegacyGpu()
    assert.equal(backend.getMemoryStats().peakTotalBytes, stagingLimitExact)
    assert.equal(backend.getMemoryStats().liveTotalBytes, liveBefore)
    assert.equal(budget.liveBytes, liveBefore)
    budget.setLimitBytes(Infinity)
    const snapAfterExactSync = await points.readSnapshot()
    assert.equal(snapAfterExactSync.slots[0].birthId, 0)
    assert.deepEqual(snapAfterExactSync.slots[0].custom.tag, [31, 0, 0, 255])
    assert.equal(snapAfterExactSync.slots[1].birthId, nextBeforeAtomicRefusal)
    assert.deepEqual(snapAfterExactSync.slots[1].custom.tag, [0, 0, 0, 0])

    // Case 2: 1x1 standalone (52 B live, replacement 52 B -> exact 104 B on zero-staging path).
    const b1 = createMemoryTrackedWebGpuDouble({ withCopyTextureToTexture: true })
    const budget1 = new GpuMemoryBudget({ limitBytes: 104 })
    const r1 = PointResource.createStandalone({ backend: b1, width: 1, height: 1, budget: budget1 })
    assert.equal(budget1.liveBytes, 52)
    assert.equal(b1.getMemoryStats().liveTotalBytes, 52)
    b1.resetPeak()
    budget1.setLimitBytes(103)
    await assert.rejects(() => r1.stageReplaceOwnedAttributes(), GpuMemoryBudgetError)
    assert.equal(b1.getMemoryStats().peakTotalBytes, 52)
    b1.resetPeak()
    budget1.setLimitBytes(104)
    await r1.stageReplaceOwnedAttributes()
    assert.equal(budget1.peakBytes, 104)
    assert.equal(b1.getMemoryStats().peakTotalBytes, 104)

    // Case 3: fallback when backend lacks copyTextureToTexture MUST charge 256 B staging and refuse at 104 B!
    const bFallback = createMemoryTrackedWebGpuDouble({ withCopyTextureToTexture: false })
    const budgetFallback = new GpuMemoryBudget({ limitBytes: 104 })
    const rFallback = PointResource.createStandalone({ backend: bFallback, width: 1, height: 1, budget: budgetFallback })
    bFallback.resetPeak()
    await assert.rejects(() => rFallback.stageReplaceOwnedAttributes(), GpuMemoryBudgetError)
    assert.ok(bFallback.getMemoryStats().peakTotalBytes <= 104, 'staging fallback must refuse before exceeding limitBytes')
    assert.equal(bFallback.getMemoryStats().liveTotalBytes, 52)
    assert.equal(budgetFallback.liveBytes, 52)

    points.dispose()
    r1.dispose()
    rFallback.dispose()
    for (const id of [...backend.textures.keys()]) backend.destroyTexture(id)
    assert.equal(backend.getMemoryStats().liveTotalBytes, 0)
    assert.equal(b1.getMemoryStats().liveTotalBytes, 0)
    assert.equal(bFallback.getMemoryStats().liveTotalBytes, 0)
})

test('Pipeline.renderFrozenPointConsumers preflights trail backup reservations and cleans up on copy failure', () => {
    const budget = new GpuMemoryBudget({ limitBytes: Infinity })
    const liveTextures = new Map()
    let driverLive = 0
    let driverPeak = 0
    let nextHandle = 1
    let throwOnFirstCopy = false
    let copyCount = 0

    const trackCreate = (id, spec) => {
        const bytes = computeTextureBytes({ width: spec.width, height: spec.height, format: spec.format })
        const rec = {
            id,
            width: spec.width,
            height: spec.height,
            format: spec.format,
            bytes,
            handle: { id, tag: nextHandle++ },
            data: new Float32Array(spec.width * spec.height * 4),
        }
        liveTextures.set(id, rec)
        driverLive += bytes
        if (driverLive > driverPeak) driverPeak = driverLive
        return rec
    }

    const backend = {
        textures: liveTextures,
        createTexture(id, spec) {
            return trackCreate(id, spec)
        },
        destroyTexture(id) {
            const rec = liveTextures.get(id)
            if (!rec) return
            liveTextures.delete(id)
            driverLive -= rec.bytes
        },
        copyTexture(srcId, dstId) {
            copyCount += 1
            if (throwOnFirstCopy && copyCount === 1) {
                throw new Error('simulated copyTexture failure')
            }
            const src = liveTextures.get(srcId)
            const dst = liveTextures.get(dstId)
            dst.data.set(src.data)
        },
        beginFrame() {},
        endFrame() {},
        abortFrame() {},
    }

    // 1x1 RGBA32F read + write trail = 16 B + 16 B = 32 B live in driver and budget.
    const trailRead = trackCreate('global_billboard_trail_read', { width: 1, height: 1, format: 'rgba32f' })
    trailRead.data.set([0.25, 0.5, 0.75, 1.0])
    const trailWrite = trackCreate('global_billboard_trail_write', { width: 1, height: 1, format: 'rgba32f' })
    budget.reserve([
        { id: 'trail_read', category: 'target', bytes: 16, handle: trailRead.handle },
        { id: 'trail_write', category: 'target', bytes: 16, handle: trailWrite.handle },
    ], 'trail-init')
    assert.equal(driverLive, 32)
    assert.equal(budget.liveBytes, 32)

    let executedPasses = 0
    const fakePipeline = {
        _disposed: false,
        isCompiling: false,
        lastTime: 0,
        backend,
        _pointResources: new Map([['res_0', { disposed: false, budget }]]),
        _simulation: { stateKeys: new Set() },
        _mipTargets: [],
        frameReadTextures: new Map(),
        frameWriteTextures: new Map(),
        surfaces: new Map([
            ['billboard_trail', { read: 'global_billboard_trail_read', write: 'global_billboard_trail_write' }],
        ]),
        graph: {
            stepStateKeys: {
                1: {
                    op: 'render.pointsBillboardRender',
                    shared: {
                        xyz: { group: 'particles', role: 'reader', resourceRole: 'read', ownerStep: 0 },
                    },
                    state: {
                        trail: 'global_billboard_trail',
                    },
                },
            },
            passes: [
                {
                    stepIndex: 1,
                    outputs: { color: 'global_billboard_trail' },
                },
            ],
            textures: new Map(),
        },
        parseGlobalName(id) {
            return typeof id === 'string' && id.startsWith('global_') ? id.slice('global_'.length) : null
        },
        simulationTextureKey() { return null },
        keepsFinalBindings() { return false },
        writeViewGlobals() {},
        updateGlobalUniforms() {},
        getFrameState() { return {} },
        executeGraphPass(pass, _time, writtenSurfaces) {
            executedPasses += 1
            // Simulate trail mutation during pass execution.
            trailRead.data.set([9, 9, 9, 9])
            writtenSurfaces.add('billboard_trail')
            return 1
        },
        presentRenderSurface() {},
        publishWrittenSurfaces() {},
    }

    // (1) Budget limit = 32 B (need 48 B for 16 B trail backup): MUST refuse BEFORE creating any backup handle!
    driverPeak = driverLive
    budget.setLimitBytes(32)
    assert.throws(
        () => Pipeline.prototype.renderFrozenPointConsumers.call(fakePipeline),
        (err) => err instanceof GpuMemoryBudgetError && err.requiredBytes === 48
    )
    assert.equal(driverPeak, 32, 'refused frozen trail backup must keep driver peak at 32 B')
    assert.equal(liveTextures.size, 2)
    assert.equal(executedPasses, 0)
    assert.equal(budget.liveBytes, 32)
    assert.deepEqual(Array.from(trailRead.data), [0.25, 0.5, 0.75, 1.0])

    // (2) Budget limit = 48 B, copyTexture throws on first copy: MUST destroy created backup handle and release budget!
    driverPeak = driverLive
    copyCount = 0
    throwOnFirstCopy = true
    budget.setLimitBytes(48)
    assert.throws(
        () => Pipeline.prototype.renderFrozenPointConsumers.call(fakePipeline),
        /simulated copyTexture failure/
    )
    throwOnFirstCopy = false
    assert.equal(liveTextures.size, 2, 'backup handle must be destroyed immediately when first copy throws')
    assert.equal(driverLive, 32)
    assert.equal(budget.liveBytes, 32, 'budget reservation must be released when first copy throws')
    assert.equal(executedPasses, 0)
    assert.deepEqual(Array.from(trailRead.data), [0.25, 0.5, 0.75, 1.0], 'failed backup copy must not overwrite trailRead')

    // (3) Budget limit = 48 B, normal execution: admits at exact 48 B peak, restores trailRead, cleans up to 32 B / 2 handles.
    driverPeak = driverLive
    copyCount = 0
    const count = Pipeline.prototype.renderFrozenPointConsumers.call(fakePipeline)
    assert.equal(count, 1)
    assert.equal(executedPasses, 1)
    assert.equal(driverPeak, 48)
    assert.equal(budget.peakBytes, 48)
    assert.equal(liveTextures.size, 2)
    assert.equal(driverLive, 32)
    assert.equal(budget.liveBytes, 32)
    assert.deepEqual(Array.from(trailRead.data), [0.25, 0.5, 0.75, 1.0])
})

async function mutationFixture() {
    const backend = createMemoryTrackedWebGpuDouble()
    const points = PointResource.createStandalone({
        backend, width: 2, height: 1, kind: 'gaussians', objectId: 7,
        customAttributes: [{ name: 'tag', format: 'rgba8', defaultValue: [1, 2, 3, 4] }],
    })
    await points.writeSlots([
        { slot: 0, xyz: [0, 0, 0, 0], custom: { tag: [99, 88, 77, 255] } },
        { slot: 1, xyz: [1, 0, 0, 1], vel: [50, 60, 70, 80] },
    ], { clearUnlisted: true })
    const snapshot = () => ({
        header: points.getHeader(),
        nextBirth: points.idAllocator.nextBirthIdFor(points.objectId),
        owned: [...points._ownedAllocationIds],
        budget: [points.budget.liveBytes, points.budget.liveCount],
        live: backend.getMemoryStats().liveTotalBytes,
        textures: [...backend.textures].map(([id, { handle }]) => [id, handle._raw.slice()]),
    })
    return { points, backend, snapshot }
}

for (const refused of ['xyz', 'tag']) {
    test(`respawnIntoSlot refuses staging at ${refused} without consuming a birth or writing any texture`, async () => {
        const { points, backend, snapshot } = await mutationFixture()
        const before = snapshot()
        const read = points.readAttribute.bind(points)
        points.readAttribute = (name, ...args) => {
            if (name === refused) points.budget.setLimitBytes(before.budget[0] + 255)
            return read(name, ...args)
        }
        let writes = 0
        const write = backend.queue.writeTexture
        backend.queue.writeTexture = (...args) => { writes++; return write(...args) }
        const payload = { position: [9, 9, 9] }
        await assert.rejects(points.respawnIntoSlot(0, payload), GpuMemoryBudgetError)
        assert.equal(writes, 0)
        assert.deepEqual(snapshot(), before)
        points.readAttribute = read
        points.budget.setLimitBytes(Infinity)
        const result = await points.respawnIntoSlot(0, payload)
        assert.deepEqual(result, { revision: before.header.revision + 1, slot: 0, objectId: 7, birthId: before.nextBirth, w: 2 })
        assert.equal(points.activeCount, 2)
        assert.deepEqual(Array.from((await read('tag')).data.slice(0, 4)), [1, 2, 3, 4])
        assert.deepEqual(Array.from((await read('legacyRgba')).data.slice(0, 4)), [255, 255, 255, 255])
        points.dispose()
    })
}

test('applyOperator rolls back creates and retains drops after a thrown or rejected callback', async () => {
    const { points, snapshot } = await mutationFixture()
    const before = snapshot()
    const op = {
        name: 'replaceTag', creates: [{ name: 'tempAttr', format: 'rgba32f' }, { name: 'mask', format: 'rgba8' }],
        preserves: 'all-untouched', drops: ['tag'], topologyChange: 'none',
    }
    const failure = new Error('operator failed')
    const fail = resource => {
        assert.ok(resource.attributes.tempAttr && resource.attributes.mask && resource.attributes.tag)
        throw failure
    }
    for (const callback of [fail, async resource => fail(resource)]) {
        await assert.rejects(points.applyOperator(op, callback), err => err === failure)
        assert.deepEqual(snapshot(), before)
    }
    const result = await points.applyOperator(op, () => 'ok')
    assert.equal(result.result, 'ok')
    assert.equal(points.revision, before.header.revision + 1)
    assert.ok(points.attributes.tempAttr && points.attributes.mask && !points.attributes.tag)
    points.dispose()
    assert.equal(points.budget.liveBytes, 0)
})

test('point mutations reject sparse or overflowing positions before writes and accept float32 xyz', async () => {
    const { points, snapshot } = await mutationFixture()
    const id = decodePointIdLimbs(...(await points.readAttribute('ids')).data.slice(4, 8))
    const before = snapshot()
    for (const position of [[1, , 3], [1, 2, 1e39]]) {
        await assert.rejects(points.moveCenterByIdentity(id, position), TypeError)
        assert.deepEqual(snapshot(), before)
    }
    assert.throws(() => points.setTransform(Array(16).fill(1e39)), RangeError)
    assert.deepEqual(snapshot(), before)
    const position = [4, 5, 6]
    const moving = points.moveCenterByIdentity(id, position)
    position[0] = Infinity
    await moving
    assert.deepEqual([...(await points.readAttribute('xyz')).data.slice(4, 7)], [4, 5, 6])
    await points.writeSlots([{ slot: 1, xyz: new Float32Array([7, 8, 9, 1]) }])
    assert.deepEqual([...(await points.readAttribute('xyz')).data.slice(4)], [7, 8, 9, 1])
    points.dispose()
})

test('ordinary points reject Gaussian creates and overflowing defaults before allocation', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const points = PointResource.createStandalone({ backend, width: 1, height: 1 })
    const before = points.budget.liveBytes
    for (const name of ['scale', 'rotation']) {
        await assert.rejects(points.applyOperator({
            name: 'invalid', topologyChange: 'none', creates: [{ name, format: 'rgba32f' }],
        }), { code: 'POINT_RESOURCE_NOT_GAUSSIAN' })
        assert.equal(points.budget.liveBytes, before)
        assert.equal(points.attributes[name], undefined)
    }
    await assert.rejects(points.applyOperator({
        name: 'invalid', topologyChange: 'none', creates: [{ name: 'weight', format: 'rgba32f', defaultValue: [0, 0, 0, 1e39] }],
    }), RangeError)
    assert.equal(points.budget.liveBytes, before)
    points.dispose()
})

test('writeSlots and respawnIntoSlot reject malformed tuples before staging, identity allocation or adjacent writes', async () => {
    const { points, backend, snapshot } = await mutationFixture()
    const before = snapshot()
    backend.resetPeak()
    const xyz = [1, 2, 3, 1]
    for (const invalid of [
        { vel: [1, 2, 3, 4, 99] }, { vel: [1, 2, 3] }, { vel: '1234' },
        { legacyRgba: [0, 0, 0, 256] }, { linearColor: [1, 0, NaN, 1] },
        { scale: [1, , 1, 0] }, { rotation: [0, '0', 0, 1] },
        { custom: { tag: [1, 2, 3, 4, 5] } }, { custom: { tag: [0, 1.5, 2, 3] } },
    ]) {
        await assert.rejects(points.writeSlots([{ slot: 0, xyz, ...invalid }]))
        await assert.rejects(points.writeSlots([{ slot: 0, xyz, birthId: 50 }, { slot: 1, xyz, ...invalid }]))
        await assert.rejects(points.respawnIntoSlot(0, { position: [1, 2, 3], ...invalid }))
        assert.deepEqual(snapshot(), before)
    }
    await assert.rejects(points.writeSlots([{ slot: 0, xyz: [Infinity, 0, 0, 1] }]))
    await assert.rejects(points.respawnIntoSlot(1, { position: [0, 1e100, 0] }))
    const sparsePosition = [1, , 3]
    Object.setPrototypeOf(sparsePosition, Object.assign(Object.create(Array.prototype), { 1: 2 }))
    await assert.rejects(points.respawnIntoSlot(1, { position: sparsePosition }), /finite/)
    assert.deepEqual(snapshot(), before)
    assert.equal(backend.getMemoryStats().peakTotalBytes, before.live)
    points.dispose()
})

test('writeSlots snapshots validated tuples before awaiting readback', async () => {
    const { points } = await mutationFixture()
    const entry = { slot: 0, xyz: [1, 2, 3, 1], vel: [1, 2, 3, 4], custom: { tag: new Uint8Array([7, 8, 9, 10]) } }
    const pending = points.writeSlots([entry])
    entry.vel.push(99)
    entry.custom.tag.fill(0)
    await pending
    assert.deepEqual(Array.from((await points.readAttribute('vel')).data), [1, 2, 3, 4, 50, 60, 70, 80])
    assert.deepEqual(Array.from((await points.readAttribute('tag')).data.slice(0, 4)), [7, 8, 9, 10])
    points.dispose()
})

test('createStandalone and attachToLegacyEmitter validate initialBirthId and localTransform before allocating textures or advancing IDs (GAP-448)', () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const budget = new GpuMemoryBudget()
    const idAllocator = new PointIdAllocator()

    assert.throws(
        () => PointResource.createStandalone({ backend, budget, idAllocator, width: 2, height: 2, initialBirthId: -1 }),
        RangeError
    )
    assert.equal(backend.textures.size, 0)
    assert.equal(budget.liveCount, 0)
    assert.equal(budget.liveBytes, 0)
    assert.equal(idAllocator.nextObjectId, 0)

    assert.throws(
        () => PointResource.createStandalone({ backend, budget, idAllocator, width: 2, height: 2, localTransform: [1, 2, 3] }),
        TypeError
    )
    assert.equal(backend.textures.size, 0)
    assert.equal(budget.liveCount, 0)
    assert.equal(budget.liveBytes, 0)
    assert.equal(idAllocator.nextObjectId, 0)

    // Same preflight on attachToLegacyEmitter with a minimal legacy pipeline fixture.
    backend.createTexture('legacy_xyz_r', { width: 2, height: 2, format: 'rgba32f', usage: ['render', 'sample', 'copySrc', 'copyDst'] })
    backend.createTexture('legacy_vel_r', { width: 2, height: 2, format: 'rgba32f', usage: ['render', 'sample', 'copySrc', 'copyDst'] })
    backend.createTexture('legacy_rgba_r', { width: 2, height: 2, format: 'rgba8', usage: ['render', 'sample', 'copySrc', 'copyDst'] })
    const fakePipeline = {
        backend,
        graph: {
            stepStateKeys: {
                0: { op: 'points.pointsEmit', state: { global_xyz: 'global_xyz', global_vel: 'global_vel', global_rgba: 'global_rgba' } },
            },
        },
        parseGlobalName: (name) => name,
        surfaces: new Map([
            ['global_xyz', { read: 'legacy_xyz_r' }],
            ['global_vel', { read: 'legacy_vel_r' }],
            ['global_rgba', { read: 'legacy_rgba_r' }],
        ]),
    }

    assert.throws(
        () => PointResource.attachToLegacyEmitter({ pipeline: fakePipeline, budget, idAllocator, initialBirthId: -1 }),
        RangeError
    )
    assert.equal(backend.textures.size, 3)
    assert.equal(budget.liveCount, 0)
    assert.equal(budget.liveBytes, 0)
    assert.equal(idAllocator.nextObjectId, 0)

    assert.throws(
        () => PointResource.attachToLegacyEmitter({ pipeline: fakePipeline, budget, idAllocator, localTransform: [NaN] }),
        TypeError
    )
    assert.equal(backend.textures.size, 3)
    assert.equal(budget.liveCount, 0)
    assert.equal(budget.liveBytes, 0)
    assert.equal(idAllocator.nextObjectId, 0)
})

test('writeLinearColor validates data before allocating or attaching linearColor (GAP-448)', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const budget = new GpuMemoryBudget()
    const points = PointResource.createStandalone({ backend, budget, width: 2, height: 2 })
    const beforeTexCount = backend.textures.size
    const beforeBytes = budget.liveBytes
    const beforeAttrs = Object.keys(points.attributes)

    await assert.rejects(() => points.writeLinearColor(new Float32Array(1)), TypeError)
    await assert.rejects(() => points.writeLinearColor(new Uint8Array(16)), TypeError)
    assert.equal(backend.textures.size, beforeTexCount)
    assert.equal(budget.liveBytes, beforeBytes)
    assert.deepEqual(Object.keys(points.attributes), beforeAttrs)

    const valid = new Float32Array(16).fill(0.5)
    await points.writeLinearColor(valid)
    assert.ok(points.attributes.linearColor)
    assert.deepEqual(Array.from((await points.readAttribute('linearColor')).data), Array.from(valid))
    points.dispose()
})

test('writeSlots with allocateBirthId: false preserves existing non-default objectId when objectId is omitted (GAP-448)', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const points = PointResource.createStandalone({ backend, width: 2, height: 2, objectId: 1 })
    await points.writeSlots([{ slot: 0, objectId: 7, birthId: 42, xyz: [1, 2, 3, 1] }])
    await points.writeSlots([{ slot: 0, xyz: [4, 5, 6, 1], allocateBirthId: false }])
    const snap = await points.readSnapshot()
    assert.equal(snap.slots[0].objectId, 7)
    assert.equal(snap.slots[0].birthId, 42)
    assert.deepEqual(snap.slots[0].xyz, [4, 5, 6, 1])
    points.dispose()
})

test('stageReplaceOwnedAttributes initializes defaults on reset and recomputes activeCount and bounds on reset or capacity shrink (GAP-448)', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const points = PointResource.createStandalone({
        backend,
        width: 2,
        height: 2,
        kind: 'gaussians',
        customAttributes: [{ name: 'tag', format: 'rgba32f', defaultValue: [9, 8, 7, 6] }],
    })
    await points.writeSlots([
        { slot: 0, xyz: [1, 2, 3, 1], scale: [2, 2, 2, 0], rotation: [0, 0, 0, 1], custom: { tag: [1, 1, 1, 1] } },
        { slot: 3, xyz: [100, 200, 300, 1], scale: [3, 3, 3, 0], rotation: [0, 0, 0, 1], custom: { tag: [2, 2, 2, 2] } },
    ])

    // Capacity shrink on same dimensions keeps slot 0 only and drops slot 3 from activeCount and bounds.
    await points.stageReplaceOwnedAttributes({ capacity: 2 })
    assert.equal(points.activeCount, 1)
    assert.deepEqual(points.bounds, { min: [1, 2, 3], max: [1, 2, 3], valid: true })

    // Resetting contents clears activeCount/bounds and initializes non-zero Gaussian & custom defaults.
    await points.stageReplaceOwnedAttributes({ preserveContents: false })
    assert.equal(points.activeCount, 0)
    assert.deepEqual(points.bounds, { min: [0, 0, 0], max: [0, 0, 0], valid: false })
    const snap = await points.readSnapshot()
    assert.deepEqual(snap.slots[0].scale, [1, 1, 1, 0])
    assert.deepEqual(snap.slots[0].rotation, [0, 0, 0, 1])
    assert.deepEqual(snap.slots[0].custom.tag, [9, 8, 7, 6])

    // Resizing dimensions also resets activeCount/bounds and initializes defaults.
    await points.writeSlots([{ slot: 0, xyz: [5, 6, 7, 1] }])
    assert.equal(points.activeCount, 1)
    await points.stageReplaceOwnedAttributes({ width: 4, height: 2 })
    assert.equal(points.activeCount, 0)
    assert.deepEqual(points.bounds, { min: [0, 0, 0], max: [0, 0, 0], valid: false })
    const resized = await points.readSnapshot()
    assert.deepEqual(resized.slots[0].scale, [1, 1, 1, 0])
    assert.deepEqual(resized.slots[0].rotation, [0, 0, 0, 1])
    assert.deepEqual(resized.slots[0].custom.tag, [9, 8, 7, 6])
    points.dispose()
})

test('validatePointOperator and applyOperator refuse dropping required core and Gaussian attributes (GAP-448)', async () => {
    const pointAttrs = { xyz: {}, vel: {}, legacyRgba: {}, ids: {}, tag: {} }
    for (const core of ['xyz', 'vel', 'legacyRgba', 'ids']) {
        assert.throws(
            () => validatePointOperator({ name: `drop_${core}`, reads: [], writes: [], drops: [core], topologyChange: 'none' }, pointAttrs, { kind: 'points' }),
            (err) => err instanceof PointOperatorContractError && err.code === 'POINT_OPERATOR_REQUIRED_ATTRIBUTE_DROP'
        )
    }

    const gaussianAttrs = { xyz: {}, vel: {}, legacyRgba: {}, ids: {}, linearColor: {}, scale: {}, rotation: {}, tag: {} }
    for (const req of ['xyz', 'vel', 'legacyRgba', 'ids', 'linearColor', 'scale', 'rotation']) {
        assert.throws(
            () => validatePointOperator({ name: `drop_${req}`, reads: [], writes: [], drops: [req], topologyChange: 'none' }, gaussianAttrs, { kind: 'gaussians' }),
            (err) => err instanceof PointOperatorContractError && err.code === 'POINT_OPERATOR_REQUIRED_ATTRIBUTE_DROP'
        )
    }

    // Ordinary points can still drop optional linearColor and custom tag.
    assert.ok(validatePointOperator({ name: 'drop_opt', reads: [], writes: [], drops: ['tag'], topologyChange: 'none' }, pointAttrs, { kind: 'points' }))
    const withLinear = { ...pointAttrs, linearColor: {} }
    assert.ok(validatePointOperator({ name: 'drop_linear', reads: [], writes: [], drops: ['linearColor'], topologyChange: 'none' }, withLinear, { kind: 'points' }))

    const { points, snapshot } = await mutationFixture()
    const before = snapshot()
    await assert.rejects(
        () => points.applyOperator({ name: 'dropXyz', reads: [], writes: [], drops: ['xyz'], topologyChange: 'none' }),
        (err) => err instanceof PointOperatorContractError && err.code === 'POINT_OPERATOR_REQUIRED_ATTRIBUTE_DROP'
    )
    assert.deepEqual(snapshot(), before)
    points.dispose()
})

test('GpuMemoryBudget rejects concurrent or reentrant staged ID collisions without leaking liveBytes (GAP-449)', async () => {
    // 1. Concurrent transactionAsync staging the same final ID must refuse the second transaction.
    const asyncBudget = new GpuMemoryBudget({ limitBytes: 1000 })
    let releaseFirst
    const p1 = asyncBudget.transactionAsync(
        [{ id: 'texA', category: 'object', bytes: 100, owner: 'o1' }],
        { allocate: () => new Promise(resolve => { releaseFirst = resolve }) }
    )
    await assert.rejects(
        () => asyncBudget.transactionAsync(
            [{ id: 'texA', category: 'object', bytes: 200, owner: 'o1' }],
            { allocate: async () => 'second' }
        ),
        /already staged|already exists/i
    )
    assert.equal(asyncBudget.liveBytes, 100)
    releaseFirst('first')
    assert.equal(await p1, 'first')
    assert.equal(asyncBudget.liveBytes, 100)
    assert.equal(asyncBudget.breakdown().totalBytes, 100)
    assert.equal(asyncBudget.breakdown().byCategory.object, 100)
    assert.equal(asyncBudget.release('texA'), true)
    assert.equal(asyncBudget.liveCount, 0)
    assert.equal(asyncBudget.liveBytes, 0)

    // 2. Reentrant reserve() or nested transaction() on an in-flight staged ID must refuse.
    const syncBudget = new GpuMemoryBudget({ limitBytes: 1000 })
    syncBudget.transaction(
        [{ id: 'texC', category: 'object', bytes: 100, owner: 'o1' }],
        {
            allocate: () => {
                assert.throws(
                    () => syncBudget.reserve({ id: 'texC', category: 'object', bytes: 50, owner: 'o2' }),
                    /already staged|Duplicate/i
                )
                assert.throws(
                    () => syncBudget.transaction(
                        [{ id: 'texC', category: 'object', bytes: 50, owner: 'o2' }],
                        { allocate: () => null }
                    ),
                    /already staged|already exists/i
                )
            },
        }
    )
    assert.equal(syncBudget.liveBytes, 100)
    assert.equal(syncBudget.breakdown().byCategory.object, 100)
    assert.equal(syncBudget.release('texC'), true)
    assert.equal(syncBudget.liveCount, 0)
    assert.equal(syncBudget.liveBytes, 0)
})

test('GpuMemoryBudget isolates staged entries from committed queries and releaseOwner during transactions (GAP-449)', async () => {
    const budget = new GpuMemoryBudget({ limitBytes: 1000 })
    budget.reserve({ id: 'existing', category: 'object', bytes: 64, owner: 'ownerX' })

    let idsDuringAllocate = null
    let entriesDuringAllocate = null
    let liveCountDuringAllocate = null
    let liveBytesDuringAllocate = null
    let breakdownDuringAllocate = null

    budget.transaction(
        [{ id: 'texB', category: 'object', bytes: 128, owner: 'ownerX' }],
        {
            allocate: () => {
                idsDuringAllocate = budget.ids()
                entriesDuringAllocate = budget.entries()
                liveCountDuringAllocate = budget.liveCount
                liveBytesDuringAllocate = budget.liveBytes
                breakdownDuringAllocate = budget.breakdown()
                // Concurrent releaseOwner() must release only committed allocations, not in-flight staged records.
                const released = budget.releaseOwner('ownerX')
                assert.equal(released, 64)
                assert.equal(budget.liveBytes, 128)
            },
        }
    )

    assert.deepEqual(idsDuringAllocate, ['existing'])
    assert.equal(entriesDuringAllocate.length, 1)
    assert.equal(liveCountDuringAllocate, 1)
    assert.equal(liveBytesDuringAllocate, 192)
    assert.equal(breakdownDuringAllocate.totalBytes, 192)
    assert.equal(breakdownDuringAllocate.byCategory.object, 192)
    assert.equal(breakdownDuringAllocate.byOwner.ownerX, 192)

    assert.equal(budget.has('existing'), false)
    assert.equal(budget.has('texB'), true)
    assert.equal(budget.liveCount, 1)
    assert.equal(budget.liveBytes, 128)
    assert.equal(budget.breakdown().totalBytes, 128)
    assert.equal(budget.breakdown().byCategory.object, 128)
    assert.equal(budget.release('texB'), true)
    assert.equal(budget.liveCount, 0)
    assert.equal(budget.liveBytes, 0)

    // Same isolation for async transactions that roll back after releaseOwner().
    budget.reserve({ id: 'oldAsync', category: 'view', bytes: 40, owner: 'ownerY' })
    let rejectAllocate
    const pending = budget.transactionAsync(
        [{ id: 'newAsync', category: 'view', bytes: 80, owner: 'ownerY' }],
        { allocate: () => new Promise((_, reject) => { rejectAllocate = reject }) }
    )
    assert.deepEqual(budget.ids(), ['oldAsync'])
    assert.equal(budget.releaseOwner('ownerY'), 40)
    assert.equal(budget.liveBytes, 80)
    rejectAllocate(new Error('abort async'))
    await assert.rejects(() => pending, /abort async/)
    assert.equal(budget.liveCount, 0)
    assert.equal(budget.liveBytes, 0)
    assert.equal(budget.breakdown().totalBytes, 0)
})

test('computeTextureBytes computes exact mipmap chains for dimensions at or above 2^31 (GAP-449)', () => {
    const dim = 2147483648 // 2^31
    const expected = dim * 2 - 1 // 2^31 + 2^30 + ... + 1
    assert.equal(computeTextureBytes({ width: dim, height: 1, format: 'r8', mipmaps: true }), expected)
    assert.equal(computeTextureBytes({ width: 1, height: dim, format: 'r8', mipmaps: true }), expected)
    assert.equal(computeTextureBytes({ width: 1, height: 1, depth: dim, format: 'r8', mipmaps: true }), expected)
})

test('validatePointOperator rejects duplicate creates, create/drop conflicts, and existing attribute format mismatches', () => {
    const attrs = {
        xyz: { format: 'rgba32f' },
        vel: { format: 'rgba32f' },
        legacyRgba: { format: 'rgba8' },
        ids: { format: 'rgba32f' },
        tag: { format: 'rgba8' },
    }
    assert.throws(
        () => validatePointOperator({
            name: 'dupCreates',
            reads: [],
            writes: [],
            creates: [{ name: 'extra', format: 'rgba32f' }, { name: 'extra', format: 'rgba8' }],
            topologyChange: 'none',
        }, attrs, { kind: 'points' }),
        err => err instanceof PointOperatorContractError && err.code === 'POINT_OPERATOR_CONFLICT'
    )
    assert.throws(
        () => validatePointOperator({
            name: 'createAndDrop',
            reads: [],
            writes: [],
            creates: [{ name: 'extra', format: 'rgba32f' }],
            drops: ['extra'],
            topologyChange: 'none',
        }, attrs, { kind: 'points' }),
        err => err instanceof PointOperatorContractError && err.code === 'POINT_OPERATOR_CONFLICT'
    )
    assert.throws(
        () => validatePointOperator({
            name: 'formatMismatch',
            reads: [],
            writes: [],
            creates: [{ name: 'tag', format: 'rgba32f' }],
            topologyChange: 'none',
        }, attrs, { kind: 'points' }),
        err => err instanceof PointOperatorContractError && err.code === 'POINT_OPERATOR_FORMAT_MISMATCH'
    )
    // Matching existing format remains idempotent and valid.
    assert.ok(validatePointOperator({
        name: 'sameFormat',
        reads: [],
        writes: [],
        creates: [{ name: 'tag', format: 'rgba8' }],
        topologyChange: 'none',
    }, attrs, { kind: 'points' }))
})

test('convertToGaussians handles pre-existing linearColor via reuse or staged replacement', async () => {
    // 1. Pre-existing rgba32f linearColor without override data reuses texture without duplicate budget IDs.
    const backend = createMemoryTrackedWebGpuDouble()
    const budget = new GpuMemoryBudget()
    const reused = PointResource.createStandalone({
        backend,
        budget,
        width: 2,
        height: 1,
    })
    const initialColor = new Float32Array([0.2, 0.4, 0.6, 1, 0.1, 0.3, 0.5, 1])
    await reused.writeLinearColor(initialColor)
    const colorTexBefore = reused.getAttributeTextureId('linearColor')
    const bytesBefore = budget.liveBytes
    const oneRgba32fBytes = computeTextureBytes({ width: 2, height: 1, format: 'rgba32f' })

    await reused.convertToGaussians()
    assert.equal(reused.kind, 'gaussians')
    assert.equal(reused.getAttributeTextureId('linearColor'), colorTexBefore)
    assert.equal(reused.attributes.scale.role, 'gaussian-scale')
    assert.equal(reused.attributes.rotation.role, 'gaussian-rotation')
    assert.equal(reused.attributes.linearColor.role, 'straight-linear-color')
    assert.equal(budget.liveBytes, bytesBefore + oneRgba32fBytes * 2)
    assert.deepEqual((await reused.readAttribute('linearColor')).data, initialColor)
    reused.dispose()
    assert.equal(budget.liveBytes, 0)
    assert.equal(backend.textures.size, 0)

    // 2. Pre-existing linearColor with explicit linearColorData override stages replacement at g+1
    //    and preserves the prior texture on budget refusal before retiring it on commit.
    const backend2 = createMemoryTrackedWebGpuDouble()
    const budget2 = new GpuMemoryBudget()
    const replaced = PointResource.createStandalone({
        backend: backend2,
        budget: budget2,
        width: 1,
        height: 1,
    })
    const oldColor = new Float32Array([0.1, 0.2, 0.3, 1])
    await replaced.writeLinearColor(oldColor)
    const oldColorId = replaced.getAttributeTextureId('linearColor')
    const onePxRgba32fBytes = computeTextureBytes({ width: 1, height: 1, format: 'rgba32f' })

    // Allow only scale + rotation, not simultaneous old + new linearColor -> refuses cleanly without mutating resource.
    const nextColor = new Float32Array([0.9, 0.8, 0.7, 1])
    budget2.setLimitBytes(budget2.liveBytes + onePxRgba32fBytes * 2)
    await assert.rejects(
        () => replaced.convertToGaussians({ linearColorData: nextColor }),
        GpuMemoryBudgetError
    )
    assert.equal(replaced.kind, 'points')
    assert.equal(replaced.getAttributeTextureId('linearColor'), oldColorId)
    assert.equal(backend2.textures.has(oldColorId), true)

    // With sufficient budget, old linearColor is intact before conversion, then replaced atomically at g+1.
    budget2.setLimitBytes(Infinity)
    assert.deepEqual((await replaced.readAttribute('linearColor')).data, oldColor)
    await replaced.convertToGaussians({ linearColorData: nextColor })
    assert.equal(replaced.kind, 'gaussians')
    assert.equal(replaced.attributes.scale.format, 'rgba32f')
    assert.equal(replaced.attributes.rotation.format, 'rgba32f')
    assert.equal(replaced.attributes.linearColor.format, 'rgba32f')
    assert.notEqual(replaced.getAttributeTextureId('linearColor'), oldColorId)
    assert.equal(backend2.textures.has(oldColorId), false)
    assert.deepEqual((await replaced.readAttribute('linearColor')).data, nextColor)
    replaced.dispose()
    assert.equal(budget2.liveBytes, 0)
    assert.equal(backend2.textures.size, 0)
})

test('applyOperator rollback, PointResource.dispose, GaussianRenderer.dispose, and PointView survive teardown errors without leaking budget', async () => {
    // 1. applyOperator rollback releases every created attribute and preserves the original callback error even if destroyTexture throws.
    const backend = createMemoryTrackedWebGpuDouble()
    const budget = new GpuMemoryBudget()
    const points = PointResource.createStandalone({ backend, budget, width: 1, height: 1 })
    const baseBytes = budget.liveBytes
    const origDestroy = backend.destroyTexture.bind(backend)
    const destroyedInRollback = []
    backend.destroyTexture = (id) => {
        destroyedInRollback.push(id)
        if (destroyedInRollback.length === 1) throw new Error('destroy failed during rollback')
        origDestroy(id)
    }
    const callbackError = new Error('operator execute boom')
    await assert.rejects(
        () => points.applyOperator(
            {
                name: 'twoCreates',
                topologyChange: 'none',
                creates: [{ name: 'a', format: 'rgba32f' }, { name: 'b', format: 'rgba32f' }],
            },
            () => { throw callbackError }
        ),
        err => err === callbackError
    )
    assert.equal(destroyedInRollback.length, 2)
    assert.equal(points.attributes.a, undefined)
    assert.equal(points.attributes.b, undefined)
    assert.equal(budget.liveBytes, baseBytes)

    // 2. PointResource.dispose survives a throwing view.dispose(), destroys owned textures, releases budget, clears views, and unregisters.
    backend.destroyTexture = origDestroy
    points.dispose()
    assert.equal(budget.liveBytes, 0)

    const disposeBackend = createMemoryTrackedWebGpuDouble()
    const disposeBudget = new GpuMemoryBudget()
    const disposePoints = PointResource.createStandalone({ backend: disposeBackend, budget: disposeBudget, width: 1, height: 1 })
    let secondViewDisposed = false
    let unregisteredId = null
    disposePoints._pipeline = { _unregisterPointResource(id) { unregisteredId = id } }
    disposePoints._views.add({ dispose() { throw new Error('view dispose boom') } })
    disposePoints._views.add({ dispose() { secondViewDisposed = true } })
    disposePoints.dispose()
    assert.equal(secondViewDisposed, true)
    assert.equal(disposePoints._views.size, 0)
    assert.equal(disposeBudget.liveBytes, 0)
    assert.equal(disposeBackend.textures.size, 0)
    assert.equal(unregisteredId, disposePoints.id)

    // 3. GaussianRenderer.dispose releases budget and remaining resources even when passes.dispose() and destroyTexture() throw.
    const gBudget = new GpuMemoryBudget()
    const gBackend = createMemoryTrackedWebGpuDouble()
    const gPoints = PointResource.createStandalone({ backend: gBackend, budget: gBudget, width: 1, height: 1, kind: 'gaussians' })
    const destroyedGaussianIds = []
    let uniformDestroyed = false
    const gRenderer = new GaussianRenderer({
        device: null,
        gl: null,
        capabilities: { maxTextureSize: 4096 },
        textures: gBackend.textures,
        getName: () => 'webgl2',
        destroyTexture(id) {
            destroyedGaussianIds.push(id)
            if (destroyedGaussianIds.length === 1) throw new Error('gaussian destroy boom')
        },
    }, gPoints)
    gBudget.reserve([
        { id: `${gRenderer.owner}_view_centers_1`, category: 'view', bytes: 64, owner: gRenderer.owner },
        { id: `${gRenderer.owner}_target_color_1`, category: 'target', bytes: 64, owner: gRenderer.owner },
    ])
    gRenderer.passes = { dispose() { throw new Error('passes dispose boom') } }
    gRenderer.storage = {
        centers: `${gRenderer.owner}_view_centers_1`,
        conics: `${gRenderer.owner}_view_conics_1`,
        color: `${gRenderer.owner}_target_color_1`,
        uniform: { destroy() { uniformDestroyed = true } },
    }
    assert.doesNotThrow(() => gRenderer.dispose())
    assert.deepEqual(destroyedGaussianIds, [
        `${gRenderer.owner}_view_centers_1`,
        `${gRenderer.owner}_view_conics_1`,
        `${gRenderer.owner}_target_color_1`,
    ])
    assert.equal(uniformDestroyed, true)
    assert.equal(gRenderer.storage, null)
    assert.equal(gBudget.entries().filter(e => e.owner === gRenderer.owner).length, 0)
    gPoints.dispose()
    assert.equal(gBudget.liveBytes, 0)

    // 4. createPointView rolls back only actually created textures on mid-allocation failure and survives throwing destroyTexture on dispose.
    const pvBackend = createMemoryTrackedWebGpuDouble()
    const pvBudget = new GpuMemoryBudget()
    const pvGraph = {
        textures: new Map([
            ['depthOrderA', { width: 1, height: 1, format: 'rgba32f' }],
            ['depthOrderB', { width: 1, height: 1, format: 'rgba32f' }],
            ['billboardOut', { width: 1, height: 1, format: 'rgba16f' }],
            ['global_billboard_trail', { width: 1, height: 1, format: 'rgba16f' }],
        ]),
        passes: [
            {
                id: 'billboard_order',
                program: 'billboard_order',
                stepIndex: 0,
                effectFunc: 'pointsBillboardRender',
                inputs: {},
                outputs: { fragColor: 'depthOrderA', alt: 'depthOrderB' },
                uniforms: {},
            },
            {
                id: 'billboard_color',
                program: 'billboard_color',
                stepIndex: 0,
                effectFunc: 'pointsBillboardRender',
                inputs: {},
                outputs: { fragColor: 'billboardOut' },
                uniforms: {},
            },
        ],
        programs: {
            billboard_order: { fragment: 'void main() {}' },
            billboard_color: { fragment: 'void main() {}' },
        },
        stepStateKeys: [{
            state: { depthOrderA: 'depthOrderA', depthOrderB: 'depthOrderB', global_billboard_trail: 'global_billboard_trail' },
            shared: {
                xyz: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' },
            },
        }],
    }
    const pvPoints = PointResource.createStandalone({ backend: pvBackend, budget: pvBudget, width: 1, height: 1 })
    pvPoints._legacyBinding = {
        ownerStep: 0,
        consumers: [{ op: 'render.pointsBillboardRender', step: 0 }],
    }
    const fakePipeline = {
        graph: pvGraph,
        backend: pvBackend,
        width: 4,
        height: 4,
        frameIndex: 0,
        lastTime: 0,
        externalState: {},
        surfaces: new Map(),
        _frameOpen: false,
        isCompiling: false,
        getPointResource(id) { return id === pvPoints.id ? pvPoints : null },
    }
    const view = createPointView(fakePipeline, pvPoints, { step: 0 })
    pvBackend.clearTexture = () => {}
    pvBackend.beginFrame = () => {}
    pvBackend.endFrame = () => {}
    pvBackend.abortFrame = () => {}
    pvBackend.executePass = () => {}
    const validCam = { pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 100 }
    const origPvCreate = pvBackend.createTexture.bind(pvBackend)
    const origPvDestroy = pvBackend.destroyTexture.bind(pvBackend)
    let createCalls = 0
    const createdIds = []
    const rollbackDestroyedIds = []
    pvBackend.createTexture = (id, spec) => {
        createCalls++
        if (createCalls === 2) throw new Error('second texture alloc failed')
        createdIds.push(id)
        return origPvCreate(id, spec)
    }
    pvBackend.destroyTexture = (id) => {
        rollbackDestroyedIds.push(id)
        return origPvDestroy(id)
    }
    assert.throws(() => view.render(validCam), /second texture alloc failed/)
    assert.deepEqual(rollbackDestroyedIds, createdIds)
    assert.equal(rollbackDestroyedIds.length, 1)

    // Successful render allocates view targets; throwing destroyTexture during dispose must still destroy remaining targets, release budget, and detach view.
    pvBackend.createTexture = origPvCreate
    pvBackend.destroyTexture = origPvDestroy
    const bytesBeforeView = pvBudget.liveBytes
    view.render(validCam)
    assert.ok(pvBudget.liveBytes > bytesBeforeView)

    const disposeAttempts = []
    pvBackend.destroyTexture = (id) => {
        disposeAttempts.push(id)
        if (disposeAttempts.length === 1) throw new Error('point view destroy boom')
        return origPvDestroy(id)
    }
    assert.doesNotThrow(() => view.dispose())
    assert.equal(disposeAttempts.length, 5)
    assert.equal(pvPoints._views.size, 0)
    assert.equal(pvBudget.liveBytes, bytesBeforeView)
    pvBackend.destroyTexture = origPvDestroy
    pvPoints.dispose()
    assert.equal(pvBudget.liveBytes, 0)
})

test('measurePipelineBytes tolerates null options, non-iterable ID lists, and Symbol texture keys', () => {
    const symKey = Symbol('customTex')
    const pipeline = {
        backend: {
            textures: new Map([
                [symKey, { width: 4, height: 4, format: 'rgba8', handle: { id: 1 } }],
                ['view_main', { width: 2, height: 2, format: 'rgba8', handle: { id: 2 } }],
                ['global_xyz_node_0', { width: 2, height: 2, format: 'rgba8', handle: { id: 3 } }],
            ]),
        },
    }

    const withNullOpts = measurePipelineBytes(pipeline, null)
    assert.equal(withNullOpts.liveHandles, 3)
    assert.equal(withNullOpts.byCategory.target, 64)
    assert.equal(withNullOpts.byCategory.view, 16)
    assert.equal(withNullOpts.byCategory.object, 16)
    assert.equal(withNullOpts.totalBytes, 96)

    const withBadIterables = measurePipelineBytes(pipeline, {
        objectTextureIds: 123,
        orderTextureIds: {},
        viewTextureIds: 'view_main',
        targetTextureIds: null,
    })
    assert.equal(withBadIterables.liveHandles, 3)
    assert.equal(withBadIterables.totalBytes, 96)

    const withExplicitSym = measurePipelineBytes(pipeline, {
        orderTextureIds: [symKey],
    })
    assert.equal(withExplicitSym.byCategory.order, 64)
    assert.equal(withExplicitSym.byCategory.target, 0)
})

test('GpuMemoryBudget and byte helpers safely handle Symbol, null-prototype, null details, and non-iterable IDs (#1002)', async () => {
    const nullProto = Object.create(null)
    const badToString = { toString() { throw new Error('boom') } }
    const sym = Symbol('x')

    for (const bad of [sym, nullProto, badToString]) {
        assert.throws(() => alignBytes(bad), RangeError)
        assert.throws(() => alignBytes(16, bad), RangeError)
        assert.throws(() => bytesPerPixelForFormat(bad), (err) => err instanceof TypeError && /Unsupported texture format/.test(err.message))
    }

    const errWithNull = new GpuMemoryBudgetError('boom', null)
    assert.equal(errWithNull.requiredBytes, 0)
    assert.equal(errWithNull.liveBytes, 0)
    assert.equal(errWithNull.additionalBytes, 0)
    assert.equal(errWithNull.limitBytes, 0)
    assert.equal(errWithNull.context, 'allocation')

    const budget = new GpuMemoryBudget({ limitBytes: 256 })
    for (const bad of [sym, nullProto, badToString]) {
        assert.throws(
            () => budget.reserve({ id: 'bad_cat', category: bad, bytes: 16 }),
            (err) => err instanceof TypeError && /Invalid GPU memory category/.test(err.message)
        )
        assert.throws(
            () => budget.assertCanAdmit(512, bad),
            GpuMemoryBudgetError
        )
        assert.throws(
            () => budget.updateHandle(bad, {}),
            (err) => err instanceof Error && !(err instanceof TypeError) && /unknown GPU memory allocation id/.test(err.message)
        )
    }

    budget.reserve({ id: 'a', category: 'object', bytes: 32, owner: nullProto })
    budget.reserve({ id: 'b', category: 'view', bytes: 16, owner: sym })
    budget.reserve({ id: 'c', category: 'target', bytes: 8, owner: 'node_0' })
    budget.reserve({ id: 'd', category: 'order', bytes: 4, owner: badToString })

    assert.equal(budget.releaseMany(null), 0)
    assert.equal(budget.releaseMany(123), 0)
    assert.equal(budget.releaseMany('a'), 0)
    assert.equal(budget.releaseMany({}), 0)
    assert.equal(budget.liveBytes, 60)

    let stagedBreakdown = null
    const syncRes = budget.transaction(
        [{ id: 'staged_1', category: 'object', bytes: 12, owner: nullProto }],
        {
            releaseIds: 123,
            allocate: () => {
                stagedBreakdown = budget.breakdown()
                return 'ok'
            },
        }
    )
    assert.equal(syncRes, 'ok')
    assert.equal(stagedBreakdown.totalBytes, 72)
    assert.equal(stagedBreakdown.byOwner['[object Object]'], 48)
    assert.equal(stagedBreakdown.byOwner['Symbol(x)'], 16)
    assert.equal(stagedBreakdown.byOwner.node_0, 8)

    const asyncRes = await budget.transactionAsync([], {
        releaseIds: 123,
        allocate: async () => 'async_ok',
    })
    assert.equal(asyncRes, 'async_ok')

    const finalBreakdown = budget.breakdown()
    assert.equal(finalBreakdown.totalBytes, 72)
    assert.equal(finalBreakdown.byOwner.node_0, 8)
    assert.equal(finalBreakdown.byOwner['Symbol(x)'], 16)
    assert.equal(budget.releaseMany(['a', 'b', 'c', 'd', 'staged_1']), 72)
    assert.equal(budget.liveBytes, 0)
})

test('PointResource mutation methods enforce operator topologyChange and apply validated drops only after success', async () => {
    const liveIdentity = async (points) => {
        const ids = (await points.readAttribute('ids')).data
        return decodePointIdLimbs(ids[4], ids[5], ids[6], ids[7])
    }

    // moveCenterByIdentity
    {
        const { points, snapshot } = await mutationFixture()
        const id = await liveIdentity(points)
        const before = snapshot()
        await assert.rejects(
            () => points.moveCenterByIdentity(id, [2, 3, 4], {
                operator: {
                    name: 'badMove',
                    reads: ['xyz', 'ids'],
                    writes: ['xyz'],
                    preserves: 'all-untouched',
                    drops: ['tag'],
                    topologyChange: 'compact',
                },
            }),
            (err) => err instanceof PointOperatorContractError && /topologyChange === "none"/.test(err.message)
        )
        assert.deepEqual(snapshot(), before)

        await assert.rejects(
            () => points.moveCenterByIdentity({ objectId: id.objectId, birthId: id.birthId + 999 }, [2, 3, 4], {
                operator: {
                    name: 'missingMove',
                    reads: ['xyz', 'ids'],
                    writes: ['xyz'],
                    preserves: 'all-untouched',
                    drops: ['tag'],
                    topologyChange: 'none',
                },
            }),
            (err) => err instanceof PointResourceError && err.code === 'POINT_IDENTITY_NOT_FOUND'
        )
        assert.ok(points.attributes.tag)

        const res = await points.moveCenterByIdentity(id, [2, 3, 4], {
            operator: {
                name: 'moveAndDropTag',
                reads: ['xyz', 'ids'],
                writes: ['xyz'],
                preserves: 'all-untouched',
                drops: ['tag'],
                topologyChange: 'none',
            },
        })
        assert.deepEqual(res.position, [2, 3, 4])
        assert.equal(points.attributes.tag, undefined)
        points.dispose()
        assert.equal(points.budget.liveBytes, 0)
    }

    // killByIdentity
    {
        const { points, snapshot } = await mutationFixture()
        const id = await liveIdentity(points)
        const before = snapshot()
        await assert.rejects(
            () => points.killByIdentity(id, {
                operator: {
                    name: 'badKill',
                    reads: ['xyz', 'ids'],
                    writes: ['xyz'],
                    preserves: 'all-untouched',
                    drops: ['tag'],
                    topologyChange: 'respawn',
                },
            }),
            (err) => err instanceof PointOperatorContractError && /topologyChange === "none"/.test(err.message)
        )
        assert.deepEqual(snapshot(), before)

        await assert.rejects(
            () => points.killByIdentity({ objectId: id.objectId, birthId: id.birthId + 999 }, {
                operator: {
                    name: 'missingKill',
                    reads: ['xyz', 'ids'],
                    writes: ['xyz'],
                    preserves: 'all-untouched',
                    drops: ['tag'],
                    topologyChange: 'none',
                },
            }),
            (err) => err instanceof PointResourceError && err.code === 'POINT_IDENTITY_NOT_FOUND'
        )
        assert.ok(points.attributes.tag)

        await points.killByIdentity(id, {
            operator: {
                name: 'killAndDropTag',
                reads: ['xyz', 'ids'],
                writes: ['xyz'],
                preserves: 'all-untouched',
                drops: ['tag'],
                topologyChange: 'none',
            },
        })
        assert.equal(points.attributes.tag, undefined)
        points.dispose()
        assert.equal(points.budget.liveBytes, 0)
    }

    // respawnIntoSlot
    {
        const { points, snapshot } = await mutationFixture()
        const before = snapshot()
        await assert.rejects(
            () => points.respawnIntoSlot(0, { position: [5, 6, 7] }, {
                operator: {
                    name: 'badRespawn',
                    reads: ['xyz', 'ids'],
                    writes: ['xyz', 'vel', 'legacyRgba', 'ids'],
                    preserves: 'all-untouched',
                    drops: ['tag'],
                    topologyChange: 'none',
                },
            }),
            (err) => err instanceof PointOperatorContractError && /topologyChange === "respawn"/.test(err.message)
        )
        assert.deepEqual(snapshot(), before)

        await points.respawnIntoSlot(0, { position: [5, 6, 7] }, {
            operator: {
                name: 'respawnAndDropTag',
                reads: ['xyz', 'ids'],
                writes: ['xyz', 'vel', 'legacyRgba', 'ids'],
                preserves: 'all-untouched',
                drops: ['tag'],
                topologyChange: 'respawn',
            },
        })
        assert.equal(points.attributes.tag, undefined)
        points.dispose()
        assert.equal(points.budget.liveBytes, 0)
    }

    // adaptLegacyRgbaToLinear
    {
        const backend = createMemoryTrackedWebGpuDouble()
        const points = PointResource.createStandalone({
            backend, width: 2, height: 1, kind: 'points', objectId: 9,
            customAttributes: [{ name: 'tag', format: 'rgba8', defaultValue: [1, 2, 3, 4] }],
        })
        await points.writeSlots([
            { slot: 0, xyz: [0, 0, 0, 0], custom: { tag: [99, 88, 77, 255] } },
            { slot: 1, xyz: [1, 0, 0, 1], vel: [50, 60, 70, 80] },
        ], { clearUnlisted: true })
        const snapshot = () => ({
            header: points.getHeader(),
            nextBirth: points.idAllocator.nextBirthIdFor(points.objectId),
            owned: [...points._ownedAllocationIds],
            budget: [points.budget.liveBytes, points.budget.liveCount],
            live: backend.getMemoryStats().liveTotalBytes,
            textures: [...backend.textures].map(([id, { handle }]) => [id, handle._raw.slice()]),
        })
        const before = snapshot()
        await assert.rejects(
            () => points.adaptLegacyRgbaToLinear({
                operator: {
                    name: 'badAdapt',
                    reads: ['legacyRgba'],
                    writes: ['linearColor'],
                    creates: [{ name: 'linearColor', format: 'rgba32f' }],
                    preserves: 'all-untouched',
                    drops: ['tag'],
                    topologyChange: 'compact',
                },
            }),
            (err) => err instanceof PointOperatorContractError && /topologyChange === "none"/.test(err.message)
        )
        assert.deepEqual(snapshot(), before)

        // Failed GPU pass must roll back linearColor and retain tag.
        await assert.rejects(
            () => points.adaptLegacyRgbaToLinear({
                operator: {
                    name: 'failAdaptDropTag',
                    reads: ['legacyRgba'],
                    writes: ['linearColor'],
                    creates: [{ name: 'linearColor', format: 'rgba32f' }],
                    preserves: 'all-untouched',
                    drops: ['tag'],
                    topologyChange: 'none',
                },
            }),
            TypeError
        )
        assert.equal(points.attributes.linearColor, undefined)
        assert.ok(points.attributes.tag)
        assert.deepEqual(snapshot(), before)

        // With minimal WebGPU pass hooks, success creates linearColor and drops tag.
        const passStub = { setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }
        const encoderStub = { beginRenderPass: () => passStub, finish: () => ({}) }
        backend.device = {
            createShaderModule: () => ({}),
            createBindGroupLayout: () => ({}),
            createPipelineLayout: () => ({}),
            createRenderPipeline: () => ({}),
            createBindGroup: () => ({}),
            createCommandEncoder: () => encoderStub,
        }
        backend.queue = { submit() {}, onSubmittedWorkDone: async () => {} }
        const hadStage = Object.hasOwn(globalThis, 'GPUShaderStage')
        const prevStage = globalThis.GPUShaderStage
        globalThis.GPUShaderStage = { FRAGMENT: 2 }
        try {
            await points.adaptLegacyRgbaToLinear({
                operator: {
                    name: 'adaptAndDropTag',
                    reads: ['legacyRgba'],
                    writes: ['linearColor'],
                    creates: [{ name: 'linearColor', format: 'rgba32f' }],
                    preserves: 'all-untouched',
                    drops: ['tag'],
                    topologyChange: 'none',
                },
            })
        } finally {
            if (hadStage) globalThis.GPUShaderStage = prevStage
            else delete globalThis.GPUShaderStage
        }
        assert.ok(points.attributes.linearColor)
        assert.equal(points.attributes.tag, undefined)
        points.dispose()
        assert.equal(points.budget.liveBytes, 0)
    }
})

test('stageReplaceOwnedAttributes and replaceFromPortablePackage complete commit when retiring old textures throws', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const budget = new GpuMemoryBudget()
    const points = PointResource.createStandalone({ backend, budget, width: 1, height: 1 })
    const initialGen = points._generation
    const initialRev = points.revision
    const origDestroy = backend.destroyTexture.bind(backend)
    const oldOwned = points.getOwnedTextureIds()
    assert.ok(oldOwned.length >= 2)
    const attemptedStage = []
    backend.destroyTexture = (id) => {
        attemptedStage.push(id)
        if (id === oldOwned[1]) throw new Error('retired texture destroy failed')
        origDestroy(id)
    }
    const stageResult = await points.stageReplaceOwnedAttributes()
    assert.deepEqual(attemptedStage, oldOwned)
    assert.equal(stageResult.generation, initialGen + 1)
    assert.equal(points._generation, initialGen + 1)
    assert.equal(stageResult.revision, initialRev + 1)
    assert.equal(points.revision, initialRev + 1)
    for (const newId of points.getOwnedTextureIds()) {
        assert.equal(backend.textures.has(newId), true)
    }
    backend.destroyTexture = origDestroy
    points.dispose()
    assert.equal(budget.liveBytes, 0)

    const { files } = buildLayoutV1RoundtripFixture({ centerColor: [31, 64, 94, 127] })
    const pkgBackend = createMemoryTrackedWebGpuDouble()
    const pkgBudget = new GpuMemoryBudget()
    const pkgPoints = await PointResource.fromPortablePackage(files, { backend: pkgBackend, budget: pkgBudget })
    const pkgInitialGen = pkgPoints._generation
    const pkgInitialRev = pkgPoints.revision
    const pkgOrigDestroy = pkgBackend.destroyTexture.bind(pkgBackend)
    const pkgOldOwned = pkgPoints.getOwnedTextureIds()
    assert.ok(pkgOldOwned.length >= 2)
    const attemptedPkg = []
    pkgBackend.destroyTexture = (id) => {
        attemptedPkg.push(id)
        if (id === pkgOldOwned[1]) throw new Error('retired package texture destroy failed')
        pkgOrigDestroy(id)
    }
    await pkgPoints.replaceFromPortablePackage(files)
    assert.deepEqual(attemptedPkg, pkgOldOwned)
    assert.equal(pkgPoints._generation, pkgInitialGen + 1)
    assert.equal(pkgPoints.revision, pkgInitialRev + 1)
    for (const newId of pkgPoints.getOwnedTextureIds()) {
        assert.equal(pkgBackend.textures.has(newId), true)
    }
    pkgBackend.destroyTexture = pkgOrigDestroy
    pkgPoints.dispose()
    assert.equal(pkgBudget.liveBytes, 0)
})

test('convertToGaussians reuses existing linearColor when linearColorData is null (GAP-746)', async () => {
    const backend = createMemoryTrackedWebGpuDouble()
    const budget = new GpuMemoryBudget()
    const points = PointResource.createStandalone({ backend, budget, width: 1, height: 1 })
    const color = new Float32Array([0.25, 0.5, 0.75, 1])
    await points.writeLinearColor(color)
    const oldColorId = points.getAttributeTextureId('linearColor')

    await points.convertToGaussians({ scaleData: null, rotationData: null, linearColorData: null })
    assert.equal(points.kind, 'gaussians')
    assert.equal(points.getAttributeTextureId('linearColor'), oldColorId)
    assert.deepEqual((await points.readAttribute('linearColor')).data, color)
    points.dispose()
    assert.equal(budget.liveBytes, 0)
})

test('validatePointOperator requires own kind option property and handles null options (GAP-826)', () => {
    const gaussianOp = {
        name: 'gap826Gauss',
        topologyChange: 'none',
        reads: ['position'],
        writes: ['position'],
        requiresGaussian: true,
    }
    const gaussianAttrs = { position: {}, scale: {}, rotation: {} }
    assert.throws(
        () => validatePointOperator(gaussianOp, gaussianAttrs, Object.create({ kind: 'gaussians' })),
        (err) => err.code === 'POINT_RESOURCE_NOT_GAUSSIAN'
    )
    assert.throws(
        () => validatePointOperator(gaussianOp, gaussianAttrs, Object.assign(Object.create({ kind: 'gaussians' }), { kind: undefined })),
        (err) => err.code === 'POINT_RESOURCE_NOT_GAUSSIAN'
    )
    assert.throws(
        () => validatePointOperator(gaussianOp, gaussianAttrs, null),
        (err) => err.code === 'POINT_RESOURCE_NOT_GAUSSIAN'
    )
    assert.doesNotThrow(
        () => validatePointOperator(gaussianOp, gaussianAttrs, { kind: 'gaussians' })
    )

    const dropScaleOp = {
        name: 'gap826Drop',
        topologyChange: 'none',
        drops: ['scale'],
    }
    assert.doesNotThrow(
        () => validatePointOperator(dropScaleOp, gaussianAttrs, Object.create({ kind: 'gaussians' }))
    )
    assert.throws(
        () => validatePointOperator(dropScaleOp, gaussianAttrs, { kind: 'gaussians' }),
        (err) => err.code === 'POINT_OPERATOR_REQUIRED_ATTRIBUTE_DROP'
    )
})
