import assert from 'node:assert/strict'
import test from 'node:test'

import { measure } from '../shaders/tests/helpers/gaussian-benchmark.mjs'
import { openBackend, populate, read } from '../shaders/tests/helpers/gaussian-render.mjs'
import { runComposition } from '../shaders/tests/helpers/gaussian-composition.mjs'
import { checkDla } from '../shaders/tests/helpers/dla-lattice.mjs'
import { verifySignalVectors } from '../shaders/tests/helpers/scene-signal-gpu.mjs'
import { referenceNoise } from '../shaders/tests/helpers/scene-signal-reference.mjs'

async function withProtoProps(props, fn) {
    const saved = []
    for (const [key, value] of Object.entries(props)) {
        saved.push([key, Object.getOwnPropertyDescriptor(Object.prototype, key)])
        Object.defineProperty(Object.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return await fn()
    } finally {
        for (const [key, desc] of saved.reverse()) {
            if (desc) Object.defineProperty(Object.prototype, key, desc)
            else delete Object.prototype[key]
        }
    }
}

test('gaussian-benchmark requires own workload spec fields', async () => {
    await withProtoProps(
        {
            count: 4,
            objects: 1,
            cameras: 1,
            grid: 1,
            sigma: 0.1,
            source: 'ply',
            occupancy: 'full',
        },
        async () => {
            await assert.rejects(() => measure({}, 'webgl2'), RangeError)
        },
    )
})

test('gaussian-render requires own texture/device/point fields and rejects sparse inputs', async () => {
    await assert.rejects(() => openBackend('invalid', []), /openBackend backend must be webgl2 or webgpu/)

    await withProtoProps(
        {
            device: {},
            width: 8,
            height: 8,
            center: [0, 0, -2],
            scale: [1, 1, 1],
            rotation: [0, 0, 0, 1],
            color: [1, 1, 1, 1],
            id: [0, 1, 0, 0],
            0: 0,
        },
        async () => {
            const backend = { textures: new Map([['tex0', {}]]) }
            const budget = { reserve() { throw new Error('should not reserve inherited dims') }, release() {} }
            await assert.rejects(
                () => read(backend, budget, 'tex0'),
                /invalid texture dimensions/i,
            )

            const sparsePoints = new Array(1)
            await assert.rejects(() => populate({}, {}, sparsePoints, [0]), TypeError)

            const sparseSlots = new Array(1)
            await assert.rejects(
                () => populate(
                    {},
                    {},
                    [{ center: [0, 0, -2], scale: [1, 1, 1], rotation: [0, 0, 0, 1], color: [1, 1, 1, 1], id: [0, 1, 0, 0] }],
                    sparseSlots,
                ),
                RangeError,
            )

            await assert.rejects(() => populate({}, {}, [{}], [0]), TypeError)
        },
    )
})

test('gaussian-composition rejects sparse points and views arrays', async () => {
    const sparse = new Array(1)
    await assert.rejects(() => runComposition('webgl2', sparse, [{ pos: [0, 0, 0] }]), RangeError)
    await assert.rejects(() => runComposition('webgl2', [[{ center: [0, 0, 0] }]], sparse), RangeError)
})

test('dla-lattice requires own births and final properties on page evaluation result', async () => {
    await withProtoProps(
        {
            births: { xyz: new Float32Array(16), vel: new Float32Array(16) },
            final: { xyz: new Float32Array(16), vel: new Float32Array(16), status: [-1] },
        },
        async () => {
            const page = { evaluate: async () => ({}) }
            await assert.rejects(
                () => checkDla(page, 'http://localhost', 'webgl2'),
                /checkDla expected evaluation result with own births and final/,
            )
        },
    )
})

test('dla-lattice checkDla validates finite entries, power-of-two pool bounds, and matching buffer lengths before simulate', async () => {
    const validPool = 128
    const makeValid = () => ({
        births: {
            xyz: new Array(validPool * 4).fill(0.5),
            vel: new Array(validPool * 4).fill(0),
        },
        final: {
            xyz: new Array(validPool * 4).fill(0.5),
            vel: new Array(validPool * 4).fill(0),
            status: new Array(validPool).fill(1),
        },
    })

    // Non-finite values in each buffer rejected cleanly
    for (const [bucket, field] of [
        ['births', 'xyz'],
        ['births', 'vel'],
        ['final', 'xyz'],
        ['final', 'vel'],
        ['final', 'status'],
    ]) {
        const data = makeValid()
        data[bucket][field][0] = Number.NaN
        await assert.rejects(
            () => checkDla({ evaluate: async () => data }, 'http://localhost', 'webgl2'),
            { name: 'RangeError', message: new RegExp(`checkDla ${bucket}\\.${field}\\[0\\] must be a finite number`) },
        )
    }

    // Empty or non-multiple-of-4 births.xyz rejected
    const empty = makeValid()
    empty.births.xyz = []
    await assert.rejects(
        () => checkDla({ evaluate: async () => empty }, 'http://localhost', 'webgl2'),
        { name: 'RangeError', message: /positive multiple of 4/ },
    )
    const badMod = makeValid()
    badMod.births.xyz = [0, 0, 0]
    await assert.rejects(
        () => checkDla({ evaluate: async () => badMod }, 'http://localhost', 'webgl2'),
        { name: 'RangeError', message: /positive multiple of 4/ },
    )

    // Non-power-of-two pool and too-small power-of-two pool (64 => root=64 >= pool) rejected
    for (const badPool of [96, 64]) {
        const data = {
            births: { xyz: new Array(badPool * 4).fill(0.5), vel: new Array(badPool * 4).fill(0) },
            final: { xyz: new Array(badPool * 4).fill(0.5), vel: new Array(badPool * 4).fill(0), status: new Array(badPool).fill(1) },
        }
        await assert.rejects(
            () => checkDla({ evaluate: async () => data }, 'http://localhost', 'webgl2'),
            { name: 'RangeError', message: /power of two larger than the emitter root offset/ },
        )
    }

    // Mismatched births.vel, final.xyz, final.vel, and final.status lengths rejected
    const shortBirthVel = makeValid()
    shortBirthVel.births.vel = new Array(validPool * 4 - 4).fill(0)
    await assert.rejects(
        () => checkDla({ evaluate: async () => shortBirthVel }, 'http://localhost', 'webgl2'),
        { name: 'RangeError', message: /births\.vel length must match births\.xyz length/ },
    )

    const shortFinalXyz = makeValid()
    shortFinalXyz.final.xyz = new Array(validPool * 4 - 4).fill(0.5)
    await assert.rejects(
        () => checkDla({ evaluate: async () => shortFinalXyz }, 'http://localhost', 'webgl2'),
        { name: 'RangeError', message: /final\.xyz length must match births\.xyz length/ },
    )

    const shortFinalVel = makeValid()
    shortFinalVel.final.vel = new Array(validPool * 4 - 4).fill(0)
    await assert.rejects(
        () => checkDla({ evaluate: async () => shortFinalVel }, 'http://localhost', 'webgl2'),
        { name: 'RangeError', message: /final\.vel length must match births\.xyz length/ },
    )

    const shortStatus = makeValid()
    shortStatus.final.status = new Array(validPool - 1).fill(1)
    await assert.rejects(
        () => checkDla({ evaluate: async () => shortStatus }, 'http://localhost', 'webgl2'),
        { name: 'RangeError', message: /final\.status length must match particle pool size/ },
    )
})

test('scene-signal-gpu and scene-signal-reference validate backend and finite coordinate/uint32 seed inputs', async () => {
    await assert.rejects(() => verifySignalVectors(null), TypeError)
    await assert.rejects(() => verifySignalVectors({}), TypeError)
    await assert.rejects(
        () => verifySignalVectors(Object.assign([], { getName: () => 'webgl2', gl: {} })),
        { name: 'TypeError', message: /backend with getName/i },
    )
    await assert.rejects(
        () => verifySignalVectors({ getName: () => 'metal', gl: {} }),
        { name: 'RangeError', message: /webgl2 or webgpu/i },
    )
    await assert.rejects(
        () => verifySignalVectors({ getName: () => Symbol('gpu'), gl: {} }),
        { name: 'RangeError', message: /Symbol\(gpu\)/ },
    )
    await assert.rejects(
        () => verifySignalVectors({ getName: () => Object.create(null), gl: {} }),
        { name: 'RangeError', message: /\[unprintable\]/ },
    )
    await assert.rejects(
        () => verifySignalVectors({ getName: () => 'webgpu', device: null }),
        { name: 'TypeError', message: /own device object/i },
    )
    await assert.rejects(
        () => verifySignalVectors({ getName: () => 'webgpu', device: [] }),
        { name: 'TypeError', message: /own device object/i },
    )
    await assert.rejects(
        () => verifySignalVectors({ getName: () => 'webgl2', gl: null }),
        { name: 'TypeError', message: /own gl object/i },
    )
    await assert.rejects(
        () => verifySignalVectors(Object.assign(Object.create({ gl: {} }), { getName: () => 'webgl2' })),
        { name: 'TypeError', message: /own gl object/i },
    )

    assert.throws(() => referenceNoise(NaN, 0, 0, 0), RangeError)
    assert.throws(() => referenceNoise(0, Infinity, 0, 0), RangeError)
    assert.throws(() => referenceNoise(1e39, 0, 0, 0), { name: 'RangeError', message: /float32 lattice range/i })
    assert.throws(() => referenceNoise(3e38, 0, 0, 0), { name: 'RangeError', message: /float32 lattice range/i })
    assert.throws(() => referenceNoise(0, 0, 0, -1), RangeError)
    assert.throws(() => referenceNoise(0, 0, 0, 1.5), RangeError)
    assert.throws(() => referenceNoise(0, 0, 0, 4294967296), RangeError)
    assert.throws(() => referenceNoise(0, 0, 0, Symbol('seed')), TypeError)
})
