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
