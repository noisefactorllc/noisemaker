import test from 'node:test'
import assert from 'node:assert/strict'

import {
    computeReferenceTolerance,
    decodeRawTextureValues,
    encodeFloat16,
    evaluateNoiseRangeGrid,
    measureChannelPercentiles,
    percentile,
    resolveActiveTolerances,
} from '../../scripts/lib/w25-noise-range.mjs'

test('encodeFloat16 promotes subnormal values rounding to 1024 to smallest normal and decodeRawTextureValues handles ArrayBuffer and rejects null', () => {
    // 1023.6 * 2^-24 is strictly below 2^-14 but rounds to 1024 * 2^-24 = 2^-14 (0x0400).
    const nearNormal = 1023.6 * Math.pow(2, -24)
    assert.equal(encodeFloat16(nearNormal), 0x0400)
    assert.equal(encodeFloat16(-nearNormal), 0x8400)

    const buf = new ArrayBuffer(4)
    new Uint8Array(buf).set([0, 128, 255, 255])
    const decoded = decodeRawTextureValues(buf, 'rgba8')
    assert.equal(decoded.length, 4)
    assert.equal(decoded[0], 0)
    assert.equal(decoded[2], 1)

    assert.throws(() => decodeRawTextureValues(null, 'rgba8'), TypeError)
    assert.throws(() => decodeRawTextureValues([0, 0, 0, 255], 'rgba8'), TypeError)
})

test('measureChannelPercentiles and computeReferenceTolerance guard null options, invalid bounds, prototype keys, and non-finite inputs', () => {
    const rgba = new Float64Array([0, 0.25, 0.5, 1, 0.5, 0.75, 1, 1])
    assert.ok(measureChannelPercentiles(rgba, null).r)
    assert.throws(() => measureChannelPercentiles(rgba, { low: Number.NaN }), /Invalid percentile bounds/)
    assert.throws(() => measureChannelPercentiles(rgba, { low: 0.8, high: 0.2 }), /Invalid percentile bounds/)
    assert.throws(() => measureChannelPercentiles(rgba, { channels: ['toString'] }), /Unknown channel toString/)

    assert.throws(() => computeReferenceTolerance([{}], ['toString']), /Missing or non-finite channel toString/)
    assert.throws(() => computeReferenceTolerance([{ r: { p005: Number.NaN, p995: 1 } }], ['r']), /Missing or non-finite channel r/)
})

test('evaluateNoiseRangeGrid fails closed on NaN observations/tolerances and resolveActiveTolerances guards null options and prototype keys', () => {
    const ref = { r: { p005: 0.1, p995: 0.9 } }
    const tol = { r: { p005Spread: 0.05, p995Spread: 0.05 } }

    const resNaN = evaluateNoiseRangeGrid({
        reference: ref,
        tolerances: tol,
        gridMeasurements: [{ setting: { octaves: 2, ridges: false }, percentiles: { r: { p005: Number.NaN, p995: 0.9 } } }],
        channels: ['r'],
    })
    assert.equal(resNaN.passed, false)
    assert.equal(resNaN.violations.length, 1)
    assert.equal(resNaN.violations[0].metric, 'p005')

    assert.throws(() => evaluateNoiseRangeGrid(null), /reference measurements are required/)

    const missing = resolveActiveTolerances('synth/noise', 'toString', {
        recordedTolerances: {},
        requireRecordedTolerance: true,
    })
    assert.equal(missing.ok, false)
    assert.equal(missing.violation.kind, 'missing-tolerance')

    const nullOpts = resolveActiveTolerances('synth/noise', 'webgl2', null)
    assert.equal(nullOpts.ok, true)
})

test('percentile, measureChannelPercentiles, computeReferenceTolerance, and evaluateNoiseRangeGrid reject sparse array holes', () => {
    const withProto = (key, value, fn) => {
        Object.defineProperty(Object.prototype, key, { value, configurable: true, writable: true })
        try {
            return fn()
        } finally {
            delete Object.prototype[key]
        }
    }

    const sparseNums = new Array(2)
    sparseNums[1] = 1
    assert.throws(() => withProto(0, 0.25, () => percentile(sparseNums, 0.5)), /Non-finite value/)

    const sparseRgba = new Array(4)
    sparseRgba[1] = 0.25
    sparseRgba[2] = 0.5
    sparseRgba[3] = 1
    assert.throws(() => withProto(0, 0.25, () => measureChannelPercentiles(sparseRgba, { channels: ['r'] })), /Non-finite sample/)

    const sparseChannels = new Array(1)
    assert.throws(() => withProto(0, 'r', () => measureChannelPercentiles(new Float64Array([0, 0.25, 0.5, 1]), { channels: sparseChannels })), /Unknown channel/)

    const sparseSeeds = new Array(1)
    assert.throws(() => withProto(0, { r: { p005: 0, p995: 1 } }, () => computeReferenceTolerance(sparseSeeds, ['r'])), /Missing or non-finite channel r/)

    const sparseGrid = new Array(1)
    assert.throws(() => withProto(
        0,
        { setting: { octaves: 1, ridges: false }, percentiles: { r: { p005: 0.1, p995: 0.9 } } },
        () => evaluateNoiseRangeGrid({
            reference: { r: { p005: 0.1, p995: 0.9 } },
            tolerances: { r: { p005Spread: 0.05, p995Spread: 0.05 } },
            gridMeasurements: sparseGrid,
            channels: ['r'],
        }),
    ), /Missing reference, tolerance, or observation/)
})
