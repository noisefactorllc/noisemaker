import test from 'node:test'
import assert from 'node:assert/strict'

import { evaluateCoordinateFailures } from '../../scripts/lib/w25-coordinates.mjs'
import { compareExactRgbaFrames, loadP3Cases } from '../../scripts/lib/w25-p3.mjs'
import {
    computeReferenceTolerance,
    evaluateNoiseRangeGrid,
    percentile,
    readNoiseRangeCases,
} from '../../scripts/lib/w25-noise-range.mjs'

test('w25-coordinates.mjs evaluateCoordinateFailures validates failingIds array and repoRoot', () => {
    assert.throws(() => evaluateCoordinateFailures('synth/noise'), TypeError)
    assert.throws(() => evaluateCoordinateFailures(null), TypeError)
    assert.throws(() => evaluateCoordinateFailures([123]), TypeError)
    assert.throws(() => evaluateCoordinateFailures(['']), TypeError)
    assert.throws(() => evaluateCoordinateFailures([], '/tmp/root\0bad'), /without NUL bytes/i)
    assert.throws(() => evaluateCoordinateFailures([], ''), TypeError)
})

test('w25-p3.mjs rejects NUL-byte paths in loadP3Cases and unsafe integer dimensions in compareExactRgbaFrames', () => {
    assert.throws(() => loadP3Cases('/tmp/root\0bad'), /without NUL bytes/i)
    assert.throws(() => loadP3Cases('/tmp', 'p3\0.json'), /without NUL bytes/i)
    assert.throws(
        () => compareExactRgbaFrames(new Uint8Array(4), new Uint8Array(4), { width: Number.MAX_SAFE_INTEGER + 1, height: 1 }),
        /Invalid frame dimensions/i,
    )
})

test('w25-noise-range.mjs rejects string percentile inputs, non-array channels, array maps, and NUL-byte repoRoot', () => {
    assert.throws(() => percentile('1234', 0.5), TypeError)
    assert.throws(() => computeReferenceTolerance([{ r: { p005: 0, p995: 1 } }], 'r'), TypeError)
    assert.throws(
        () => evaluateNoiseRangeGrid({ reference: [], tolerances: {}, gridMeasurements: [] }),
        TypeError,
    )
    assert.throws(
        () => evaluateNoiseRangeGrid({ reference: {}, tolerances: [], gridMeasurements: [] }),
        TypeError,
    )
    assert.throws(() => readNoiseRangeCases('/tmp/root\0bad'), /without NUL bytes/i)
})

test('w25-coordinates.mjs evaluateCoordinateFailures rejects malformed waveFile.expectedFailures and coordinates entries', () => {
    for (const badExpected of [[], 'bad', 123]) {
        assert.throws(
            () => evaluateCoordinateFailures([], process.cwd(), { expectedFailures: badExpected }),
            (err) => err instanceof TypeError && /expectedFailures must be a plain object/.test(err.message),
        )
    }
    for (const badCoords of [{}, 'filter/blur', 42]) {
        assert.throws(
            () => evaluateCoordinateFailures([], process.cwd(), { expectedFailures: { coordinates: badCoords } }),
            (err) => err instanceof TypeError && /expectedFailures\.coordinates must be an array/.test(err.message),
        )
    }
    for (const badEntry of [123, '', '   ', 'filter/blur\0bad']) {
        assert.throws(
            () => evaluateCoordinateFailures([], process.cwd(), { expectedFailures: { coordinates: [badEntry] } }),
            (err) => err instanceof TypeError && /expectedFailures\.coordinates entries must be non-empty strings/.test(err.message),
        )
    }
    assert.equal(evaluateCoordinateFailures([], process.cwd(), { expectedFailures: null }).ok, true)
    assert.equal(evaluateCoordinateFailures([], process.cwd(), { expectedFailures: { coordinates: null } }).ok, true)
    const matched = evaluateCoordinateFailures(['filter/blur'], process.cwd(), { expectedFailures: { coordinates: ['filter/blur'] } })
    assert.equal(matched.ok, true)
    assert.deepEqual(matched.expected, ['filter/blur'])
    assert.deepEqual(matched.unexpected, [])
})
