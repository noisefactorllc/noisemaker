import test from 'node:test'
import assert from 'node:assert/strict'

import {
    fetchDeliveryReference,
    verifyMergedDeliveryReference,
} from './portable-delivery-reference.mjs'
import {
    collectionAdditions,
    pairMovedIds,
} from './portable-delivery-cases.mjs'
import {
    countDifferentPixels,
    particleDepositCaseIds,
    presentedFramePlan,
    validatePresentedFrame,
} from './portable-presented-frames.mjs'

test('portable-delivery-reference.mjs rejects NUL-byte paths, flag-prefixed refs, and malformed pinned/options', async () => {
    assert.throws(() => verifyMergedDeliveryReference('/tmp/repo\0bad', { version: '1.5.0', source: '0'.repeat(40) }), /without NUL bytes/i)
    assert.throws(() => verifyMergedDeliveryReference('/tmp/repo', { version: '1.5.0', source: '0'.repeat(40) }, '--all'), /flag prefix|must not start with/i)
    assert.throws(() => verifyMergedDeliveryReference('/tmp/repo', { version: '1.5.0', source: '0'.repeat(40) }, 'HEAD\0bad'), /without NUL bytes/i)
    assert.throws(() => verifyMergedDeliveryReference('/tmp/repo', null), /plain object|pinned/i)
    assert.throws(() => verifyMergedDeliveryReference('/tmp/repo', []), /plain object|pinned/i)
    await assert.rejects(
        () => fetchDeliveryReference('/tmp/dest\0bad', { expectedIds: [], version: '1.5.0', source: '0'.repeat(40) }),
        /without NUL bytes/i,
    )
    await assert.rejects(
        () => fetchDeliveryReference('/tmp/dest', null),
        /plain object|options/i,
    )
})

test('portable-delivery-cases.mjs rejects non-array lists and NUL-byte root paths', () => {
    assert.throws(() => pairMovedIds(null, []), TypeError)
    assert.throws(() => pairMovedIds([], 'bad'), TypeError)
    assert.throws(() => pairMovedIds([], [], 'bad'), TypeError)
    assert.throws(() => collectionAdditions('/tmp/repo\0bad', '0'.repeat(40), []), /without NUL bytes/i)
    assert.throws(() => collectionAdditions('/tmp/repo', '0'.repeat(40), null), TypeError)
})

test('portable-presented-frames.mjs validates plain objects, RGBA buffers, and safe-integer dimensions', () => {
    assert.throws(() => particleDepositCaseIds(null), /plain object|cases/i)
    assert.throws(() => particleDepositCaseIds([]), /plain object|cases/i)
    assert.throws(() => countDifferentPixels({ length: 4 }, { length: 4 }), /typed array or array/i)
    assert.throws(() => presentedFramePlan(null), /plain object|renderCase/i)
    assert.throws(() => presentedFramePlan({ timeline: { frames: 'bad' } }), /array/i)
    assert.throws(
        () => validatePresentedFrame(
            { presented: true, presentCount: 1, targetPassCount: 1, width: 1, height: 1, data: [255, 0, 0, 255] },
            [1, 1],
            null,
        ),
        /plain object|options/i,
    )
    assert.throws(
        () => validatePresentedFrame(
            { presented: true, presentCount: 1, targetPassCount: 1, width: Number.MAX_SAFE_INTEGER + 1, height: 1, data: [255, 0, 0, 255] },
            [Number.MAX_SAFE_INTEGER + 1, 1],
        ),
        /invalid frame dimensions/i,
    )
})
