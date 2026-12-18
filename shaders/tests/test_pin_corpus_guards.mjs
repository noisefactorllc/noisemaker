import assert from 'node:assert/strict'
import test from 'node:test'

import {
    checkPinBatch,
    classifyPinReplacement,
    parsePinCliArgs,
} from '../scripts/pin-effect-pixels.mjs'
import {
    compareFrame,
    rowsInOrder,
    withGpuBaseline,
} from '../scripts/pin-baselines.mjs'
import {
    frameRecord,
    parseCliArgs,
    pinPath,
    roundTripExcesses,
} from '../scripts/wide-gamut-corpus.mjs'

test('pin-effect-pixels validates single-dash/blank CLI values, non-string argv, awaitingSet, and checkPinBatch args', async () => {
    assert.throws(() => parsePinCliArgs(['--case', '-x', '--check', 'b.json']), /--case: no value given/)
    assert.throws(() => parsePinCliArgs(['--case', '   ', '--check', 'b.json']), /--case: no value given/)
    assert.throws(() => parsePinCliArgs(['--case', 'a.json', '--pins', '-x', '--entries', 'synth/noise']), /--pins: no value given/)
    assert.throws(() => parsePinCliArgs([123]), TypeError)

    // Non-Set object with numeric size must not throw awaitingSet.has is not a function
    assert.equal(classifyPinReplacement('synth/noise', null, { size: 1 }), null)

    await assert.rejects(() => checkPinBatch('not-array', async () => ({ replaced: false }), async () => {}), TypeError)
    await assert.rejects(() => checkPinBatch([], null, async () => {}), TypeError)
    await assert.rejects(() => checkPinBatch([], async () => ({ replaced: false }), async () => {}, 'not-fn'), TypeError)
})

test('pin-baselines rejects string/DataView byte buffers, array capture/before/pin, and whitespace GPU keys', () => {
    assert.throws(() => rowsInOrder('1234', 1, 1, 'top-down', 'top-down'), TypeError)
    assert.throws(() => rowsInOrder(new DataView(new ArrayBuffer(4)), 1, 1, 'top-down', 'top-down'), TypeError)

    assert.throws(() => compareFrame('webgl2', null, []), TypeError)
    assert.throws(
        () => compareFrame('webgl2', [], { width: 1, height: 1, data: new Uint8Array(4) }),
        TypeError,
    )

    assert.throws(() => withGpuBaseline(null, []), /GPU could not be identified/)
    assert.throws(
        () => withGpuBaseline(null, { case: 'c', resolution: [1, 1], gpu: '   ', webgl2: {}, webgpu: {} }),
        /GPU could not be identified/,
    )
})

test('wide-gamut-corpus validates single-dash/blank CLI values, frameRecord buffers, roundTripExcesses summary, and pinPath', () => {
    assert.throws(() => parseCliArgs(['cases', '--programs', '-x']), /--programs requires a value/)
    assert.throws(() => parseCliArgs(['cases', '--programs', '   ']), /--programs requires a value/)
    assert.throws(() => parseCliArgs(['cases', 123]), TypeError)

    assert.throws(() => frameRecord('readPixels', 1, 1, '1234'), TypeError)
    assert.throws(() => frameRecord('readPixels', 1, 1, new DataView(new ArrayBuffer(4))), TypeError)

    assert.throws(() => roundTripExcesses(null), TypeError)
    assert.throws(() => roundTripExcesses([]), TypeError)
    assert.throws(() => roundTripExcesses({ backend: 'toString' }), /Unknown backend/)
    assert.throws(() => roundTripExcesses({ backend: 'vulkan' }), /Unknown backend/)

    assert.throws(() => pinPath(''), TypeError)
    assert.throws(() => pinPath(null), TypeError)
})
