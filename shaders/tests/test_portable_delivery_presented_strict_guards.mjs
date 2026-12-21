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
    validatePresentedCoverage,
    validatePresentedFrame,
    validatePresentedObservation,
    zeroDensityParticleDsl,
} from './portable-presented-frames.mjs'

test('portable-delivery-reference.mjs rejects NUL-byte paths, flag-prefixed refs, and malformed pinned/options', async () => {
    assert.throws(() => verifyMergedDeliveryReference('/tmp/repo\0bad', { version: '2.0.0-pre.1', source: '0'.repeat(40) }), /without NUL bytes/i)
    assert.throws(() => verifyMergedDeliveryReference('/tmp/repo', { version: '2.0.0-pre.1', source: '0'.repeat(40) }, '--all'), /flag prefix|must not start with/i)
    assert.throws(() => verifyMergedDeliveryReference('/tmp/repo', { version: '2.0.0-pre.1', source: '0'.repeat(40) }, 'HEAD\0bad'), /without NUL bytes/i)
    assert.throws(() => verifyMergedDeliveryReference('/tmp/repo', null), /plain object|pinned/i)
    assert.throws(() => verifyMergedDeliveryReference('/tmp/repo', []), /plain object|pinned/i)
    await assert.rejects(
        () => fetchDeliveryReference('/tmp/dest\0bad', { expectedIds: [], version: '2.0.0-pre.1', source: '0'.repeat(40) }),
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

    const ab1 = new ArrayBuffer(4)
    const detached1 = new Uint8Array(ab1)
    structuredClone(ab1, { transfer: [ab1] })
    const ab2 = new ArrayBuffer(4)
    const detached2 = new Uint8Array(ab2)
    structuredClone(ab2, { transfer: [ab2] })
    assert.throws(() => countDifferentPixels(detached1, detached2), { name: 'TypeError', message: /detached/i })
    assert.throws(() => countDifferentPixels([Number.NaN, 0, 0, 255], [0, 0, 0, 255]), RangeError)
    assert.throws(
        () => validatePresentedFrame({ presented: true, presentCount: 1, targetPassCount: 1, width: 1, height: 1, data: detached1 }, [1, 1]),
        { name: 'TypeError', message: /detached/i },
    )
    assert.throws(
        () => validatePresentedFrame(
            { presented: true, presentCount: 1, targetPassCount: 1, width: 1, height: 1, data: [255, 0, 0, 255] },
            [1, 1],
            { control: { sha256: '0'.repeat(64), diffPixels: Object.create(null) } },
        ),
        err => err.name === 'AssertionError' && /\[unprintable\]/.test(err.message),
    )

    assert.throws(() => zeroDensityParticleDsl('noise().pointsRender(density: 1).write(o0)\0'), TypeError)

    const sparseFrames = new Array(2)
    sparseFrames[0] = 0
    assert.throws(() => presentedFramePlan({ timeline: { frames: sparseFrames } }), TypeError)
    assert.throws(() => presentedFramePlan({ timeline: { frames: [0, 1], loopSeconds: 0 } }), RangeError)
    assert.throws(() => presentedFramePlan({ timeline: { frames: [0, 1], loopSeconds: Number.NaN } }), RangeError)

    assert.throws(
        () => validatePresentedObservation({ effectId: Object.create(null), frames: [] }),
        err => err.name === 'AssertionError' && /\[unprintable\]/.test(err.message),
    )

    const sparseIds = new Array(1)
    assert.throws(() => validatePresentedCoverage({ expectedEffectIds: sparseIds, skipped: [], failed: [], observations: [] }, sparseIds), TypeError)
    assert.throws(
        () => validatePresentedCoverage({ expectedEffectIds: ['synth/noise'], skipped: [], failed: [], observations: [null] }, ['synth/noise']),
        TypeError,
    )
})
