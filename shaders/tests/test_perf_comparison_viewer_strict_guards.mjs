import test from 'node:test'
import assert from 'node:assert/strict'

import { comparePerformanceReference } from './portable-performance-comparison.mjs'
import { captureCanvas, fileFor } from '../../scripts/lib/portable-viewer-server.mjs'

test('portable-performance-comparison.mjs rejects malformed reference, candidate, and options inputs', () => {
    assert.throws(() => comparePerformanceReference(null, {}, { effectIds: ['synth/noise'] }), TypeError)
    assert.throws(() => comparePerformanceReference({}, null, { effectIds: ['synth/noise'] }), TypeError)
    assert.throws(() => comparePerformanceReference([], {}, { effectIds: ['synth/noise'] }), TypeError)
    assert.throws(() => comparePerformanceReference({}, {}, null), TypeError)
    assert.throws(() => comparePerformanceReference({}, {}, { effectIds: 'synth/noise' }), TypeError)
    assert.throws(() => comparePerformanceReference({}, {}, { effectIds: 123 }), TypeError)
})

test('portable-viewer-server.mjs rejects backslash pathnames and invalid captureCanvas frames', () => {
    assert.equal(fileFor('/effect\\..\\package.json'), null)
    assert.equal(fileFor('/effect/%5c..%5cpackage.json'), null)
    assert.throws(() => captureCanvas(null), TypeError)
    assert.throws(() => captureCanvas({}), TypeError)
})
