import test from 'node:test'
import assert from 'node:assert/strict'

import {
    checkReference,
    compareP3Frame,
    frameBanding,
    frameRecord,
    referenceFailures,
} from '../scripts/wide-gamut-corpus.mjs'
import {
    parsePinCliArgs,
    resolveServedPath,
} from '../scripts/pin-effect-pixels.mjs'
import {
    formatLayouts,
    parseGenerateUniformLayoutsArgs,
} from '../scripts/generate_uniform_layouts.js'

test('wide-gamut-corpus.mjs validates P3 frame options, dimensions, buffers, and summary objects', () => {
    assert.throws(() => compareP3Frame(null), TypeError)
    assert.throws(() => compareP3Frame({ srgb: [], p3: [], backend: 'webgl2', width: 0, height: 0 }), RangeError)
    assert.throws(() => compareP3Frame({ srgb: [0, 0, 0, 255], p3: [0, 0, 0, 1], backend: 'metal', width: 1, height: 1 }), /backend/i)
    assert.throws(() => compareP3Frame({ srgb: [0, 0], p3: [0, 0, 0, 1], backend: 'webgl2', width: 1, height: 1 }), RangeError)
    assert.throws(() => checkReference(null, { floats: [0, 0, 0, 1], displaySpace: [0, 0, 0, 255], width: 1, height: 1 }), TypeError)
    assert.throws(() => checkReference({ id: 'ref', expected: [[1, 0, 0]], outsideSrgb: false }, { floats: [], displaySpace: [], width: 0, height: 0 }), RangeError)
    assert.throws(() => frameRecord('test', Number.MAX_SAFE_INTEGER + 1, 1, []), RangeError)
    assert.throws(() => frameBanding('bad'), TypeError)
    assert.throws(() => frameBanding([0, 0, 0]), RangeError)
    assert.throws(() => referenceFailures(null), TypeError)
})

test('pin-effect-pixels.mjs rejects NUL-byte roots, NUL-byte entry IDs, empty comma entries, and flag-prefixed entries', () => {
    assert.equal(resolveServedPath('/tmp/root\0bad', 'index.js'), null)
    assert.throws(() => parsePinCliArgs(['--case', 'c.json', '--entry', 'synth/noise\0', '--check', 'p.json']), /without NUL bytes|NUL/i)
    assert.throws(() => parsePinCliArgs(['--case', 'c.json', '--entries', 'synth/noise,,synth/solid', '--pins', 'pins']), /empty/i)
    assert.throws(() => parsePinCliArgs(['--case', 'c.json', '--entries', 'synth/noise,--bad', '--pins', 'pins']), /flag prefix|must not start with/i)
    assert.throws(() => parsePinCliArgs(['--case', 'c.json', '--entries', 'synth/noise\0bad', '--pins', 'pins']), /without NUL bytes|NUL/i)
})

test('generate_uniform_layouts.js rejects NUL-byte effectId args and malformed layout program maps', () => {
    assert.throws(() => parseGenerateUniformLayoutsArgs(['synth/noise\0bad']), /without NUL bytes|NUL/i)
    assert.throws(() => formatLayouts({ programs: { p: null }, isSingleProgram: true, areLayoutsIdentical: true }), TypeError)
    assert.throws(() => formatLayouts({ programs: { p: { a: null } }, isSingleProgram: true, areLayoutsIdentical: true }), TypeError)
})
