import test from 'node:test'
import assert from 'node:assert/strict'

import {
    activeCount,
    active,
    templates,
    permutation,
    pixelError,
    lastVerified,
} from './helpers/gaussian-capacity.mjs'
import { measureParticleFrameIntervals } from './helpers/particle-frame-intervals.mjs'
import {
    buildLayoutV1RoundtripFixture,
    buildLayoutMismatchVariants,
    buildExtraLayoutNegativeVariants,
} from './helpers/point-attribute-layout-fixtures.mjs'

test('gaussian-capacity strict guards reject empty pixel comparisons, unknown occupancy, and invalid specs', () => {
    assert.throws(() => pixelError([], []), /empty|non-empty/i)
    assert.throws(() => pixelError({ length: 0 }, { length: 0 }), /array|typed|buffer/i)
    assert.throws(
        () => pixelError(new Float64Array([Number.NaN]), new Float64Array([0])),
        (err) => err instanceof RangeError && /pixel error/i.test(err.message) && /finite/i.test(err.message)
    )
    assert.throws(() => activeCount({ occupancy: 'bogus', count: 16 }), /occupancy/i)
    assert.throws(() => activeCount({ occupancy: 'full', count: -1 }), /count|safe integer/i)
    assert.throws(() => active({ occupancy: 'bogus' }, 0), /occupancy/i)
    assert.throws(() => active({ occupancy: 'full' }, -1), /slot|safe integer/i)
    assert.throws(() => templates({ grid: 0, sigma: 0.1 }), /grid/i)
    assert.throws(() => templates({ grid: 3, sigma: Number.NaN }), /sigma/i)
    assert.throws(() => permutation({ count: 0, objects: 1 }, { slots: [], distance: [] }, [], []), /count/i)
    assert.throws(() => lastVerified(null, () => true), /rows|iterable|array/i)
    assert.throws(() => lastVerified([], null), /accept|function/i)
})

test('particle-frame-intervals strict guards reject invalid callbacks and non-finite timestamps', async () => {
    await assert.rejects(() => measureParticleFrameIntervals(null, (cb) => cb(0)), /renderFrame|function/i)
    await assert.rejects(() => measureParticleFrameIntervals(async () => {}, null), /requestFrame|function/i)
    await assert.rejects(
        () => measureParticleFrameIntervals(async () => {}, (cb) => cb(Number.NaN)),
        /finite|timestamp/i
    )
    await assert.rejects(
        () => measureParticleFrameIntervals(async () => {}, (cb) => cb(Symbol('t'))),
        { name: 'RangeError', message: /Symbol\(t\)/ }
    )
    await assert.rejects(
        () => measureParticleFrameIntervals(async () => {}, (cb) => cb(Object.create(null))),
        { name: 'RangeError', message: /\[unprintable\]/ }
    )
    let call = 0
    await assert.rejects(
        () => measureParticleFrameIntervals(async () => {}, (cb) => cb(call++ === 0 ? 10 : 5)),
        { name: 'RangeError', message: /decreasing|monotonic|negative/i }
    )
    let overflowCall = 0
    await assert.rejects(
        () => measureParticleFrameIntervals(async () => {}, (cb) => cb(overflowCall++ === 0 ? -1e308 : 1e308)),
        { name: 'RangeError', message: /finite|overflow/i }
    )
})

test('point-attribute-layout-fixtures strict guards reject malformed options and baseFiles Maps', () => {
    assert.throws(() => buildLayoutV1RoundtripFixture(null), /options|plain object/i)
    assert.throws(() => buildLayoutV1RoundtripFixture([]), /options|plain object/i)
    assert.throws(() => buildLayoutV1RoundtripFixture({ width: 0 }), /width/i)
    assert.throws(() => buildLayoutV1RoundtripFixture({ width: Object.create(null) }), { name: 'RangeError', message: /\[unprintable\]/ })
    assert.throws(() => buildLayoutV1RoundtripFixture({ func: 'bad\0func' }), TypeError)
    assert.throws(() => buildLayoutV1RoundtripFixture({ space: '   ' }), TypeError)
    assert.throws(() => buildLayoutV1RoundtripFixture({ space: 'agent\0' }), TypeError)
    assert.throws(() => buildLayoutV1RoundtripFixture({ centerSlot: 2, secondarySlot: 2 }), /slot|distinct/i)
    assert.throws(() => buildLayoutV1RoundtripFixture({ centerColor: [255, 0] }), /centerColor|4/i)
    assert.throws(() => buildLayoutMismatchVariants(null), /Map/i)
    assert.throws(() => buildLayoutMismatchVariants(new Map()), /missing/i)

    const valid = buildLayoutV1RoundtripFixture()
    const badKeyMap = new Map(valid.files)
    badKeyMap.set('bad\0key', new Uint8Array(4))
    assert.throws(
        () => buildLayoutMismatchVariants(badKeyMap),
        { name: 'TypeError', message: /keys must be non-empty strings without NUL bytes/ }
    )

    const badEntryMap = new Map(valid.files)
    badEntryMap.set('assets/points-customFlags.bin', 'not-bytes')
    assert.throws(
        () => buildLayoutMismatchVariants(badEntryMap),
        { name: 'TypeError', message: /must be a Uint8Array/ }
    )

    const ab = new ArrayBuffer(16)
    const detached = new Uint8Array(ab)
    structuredClone(ab, { transfer: [ab] })
    const detachedMap = new Map(valid.files)
    detachedMap.set('assets/points-customFlags.bin', detached)
    assert.throws(
        () => buildLayoutMismatchVariants(detachedMap),
        { name: 'TypeError', message: /package file .* must not use a detached ArrayBuffer/ }
    )

    const shortFlagsMap = new Map(valid.files)
    shortFlagsMap.set('assets/points-customFlags.bin', new Uint8Array(2))
    assert.throws(() => buildLayoutMismatchVariants(shortFlagsMap), RangeError)

    assert.throws(
        () => buildExtraLayoutNegativeVariants(valid.files, 2 ** 51, 1),
        { name: 'RangeError', message: /positive safe-integer width and height/ }
    )
})

test('gaussian-capacity guards null-proto formatLabel, BigInt/detached buffers, permutation expected buffers, and sparse lastVerified rows', () => {
    const nullProto = Object.create(null)

    assert.throws(() => activeCount({ occupancy: nullProto, count: 1 }), { name: 'TypeError', message: /\[unprintable\]/ })
    assert.throws(() => activeCount({ occupancy: 'full', count: nullProto }), { name: 'RangeError', message: /\[unprintable\]/ })

    assert.throws(() => pixelError(new BigInt64Array([1n]), new Float64Array([1])), TypeError)
    assert.throws(() => pixelError(new Float64Array([1]), new BigUint64Array([1n])), TypeError)

    const ab = new ArrayBuffer(8)
    const detached = new Float64Array(ab)
    structuredClone(ab, { transfer: [ab] })
    assert.throws(() => pixelError(detached, new Float64Array([1])), TypeError)
    assert.throws(() => pixelError(new Float64Array([1]), detached), TypeError)

    assert.throws(
        () => permutation({ count: 1, objects: 1 }, { slots: {}, distance: [0] }, [0, 0, 0, 1], [0, 1, 0, 0]),
        TypeError
    )
    assert.throws(
        () => permutation({ count: 1, objects: 1 }, { slots: [0], distance: {} }, [0, 0, 0, 1], [0, 1, 0, 0]),
        TypeError
    )

    const sparseRows = new Array(1)
    Object.setPrototypeOf(sparseRows, Object.assign(Object.create(Array.prototype), { 0: { value: 42 } }))
    assert.throws(() => lastVerified(sparseRows, () => true), TypeError)
})

test('point-attribute-layout-fixtures rejects slots*4 overflow, out-of-range rgba8 tuples, and whitespace package keys', () => {
    assert.throws(
        () => buildLayoutV1RoundtripFixture({ width: 2 ** 51, height: 1 }),
        { name: 'RangeError', message: /safe buffer bounds/ },
    )

    for (const field of ['centerColor', 'customFlagsDefault', 'customFlagsSlot0', 'customFlagsSlot1']) {
        for (const badByteTuple of [[-1, 0, 0, 255], [256, 0, 0, 255], [1.5, 0, 0, 255]]) {
            assert.throws(
                () => buildLayoutV1RoundtripFixture({ [field]: badByteTuple }),
                { name: 'RangeError', message: new RegExp(`${field} elements must be integer bytes`) },
            )
        }
    }

    const valid = buildLayoutV1RoundtripFixture()
    const blankKeyMap = new Map(valid.files)
    blankKeyMap.set('   ', new Uint8Array(4))
    assert.throws(
        () => buildLayoutMismatchVariants(blankKeyMap),
        { name: 'TypeError', message: /keys must be non-empty strings without NUL bytes/ },
    )
})
