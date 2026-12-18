import test from 'node:test'
import assert from 'node:assert/strict'

import { compareFrames } from './agreement-cases.mjs'
import {
    computeTemporalDiff,
    isLowVariety,
    isNoAnimation,
} from './frame-metrics.js'
import {
    featureEntry,
    generateFrom,
    markGrammar,
    regionBody,
} from '../scripts/generate-stability-docs.mjs'

test('agreement-cases.mjs compareFrames rejects NaN/non-finite channels, non-safe-integer dimensions, and invalid frame buffers', () => {
    assert.throws(() => compareFrames(null, { width: 1, height: 1, data: [0, 0, 0, 255] }), /width, height, and data|Frame/i)
    assert.throws(() => compareFrames({ width: 1, height: 1, data: 'bad!' }, { width: 1, height: 1, data: [0, 0, 0, 255] }), /typed array or array/i)
    assert.throws(
        () => compareFrames(
            { width: Number.MAX_SAFE_INTEGER + 1, height: 1, data: new Uint8Array(4) },
            { width: Number.MAX_SAFE_INTEGER + 1, height: 1, data: new Uint8Array(4) },
        ),
        /Frame dimensions differ or are empty/i,
    )
    assert.throws(
        () => compareFrames(
            { width: 1, height: 1, data: [NaN, 0, 0, 255] },
            { width: 1, height: 1, data: [0, 0, 0, 255] },
        ),
        /Non-finite/i,
    )
    assert.throws(
        () => compareFrames(
            { width: 1, height: 1, data: [0, 0, 0, 255] },
            { width: 1, height: 1, data: [Infinity, 0, 0, 255] },
        ),
        /Non-finite/i,
    )
})

test('generate-stability-docs.mjs rejects array features/prose and malformed feature prose entries or text tuples', () => {
    assert.throws(() => featureEntry('doc.rst', 'scene.fog', []), TypeError)
    assert.throws(() => featureEntry('doc.rst', 'scene.fog', { 'scene.fog': [] }), TypeError)
    assert.throws(() => featureEntry('doc.rst', 'scene.fog', { 'scene.fog': { title: 'Fog' } }), TypeError)
    assert.throws(() => regionBody('doc.rst', 'scene.fog', {}, []), TypeError)
    assert.throws(() => markGrammar('   Prod ::= "x"', []), TypeError)
    assert.throws(() => generateFrom([null], {}, {}), TypeError)
    assert.throws(() => generateFrom([[123, 'body']], {}, {}), TypeError)
})

test('frame-metrics.js rejects non-triple lengths, non-finite samples, negative temporalDiff, and unsafe integer uniqueColors', () => {
    assert.throws(() => computeTemporalDiff([0, 1], [0, 1]), /multiple of 3/i)
    assert.throws(() => computeTemporalDiff([NaN, 0, 0], [0, 0, 0]), /finite/i)
    assert.throws(() => computeTemporalDiff([0, 0, 0], [Infinity, 0, 0]), /finite/i)
    assert.throws(() => isNoAnimation(-0.01), /non-negative|finite/i)
    assert.throws(() => isLowVariety(Number.MAX_SAFE_INTEGER + 1), /non-negative|safe integer/i)
})
