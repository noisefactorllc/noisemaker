import test from 'node:test'
import assert from 'node:assert/strict'

import {
    compareSeamFrames,
    irregularSteps,
    seamFrames,
    seamFrameTime,
} from '../../scripts/lib/loop-seam.mjs'

test('seamFrameTime, seamFrames, and irregularSteps reject invalid frame counts and non-array steps', () => {
    assert.throws(() => seamFrameTime(0, 0, 0), /Invalid frame count/)
    assert.throws(() => seamFrameTime(-1, 60, 0), /Invalid frame index/)
    assert.throws(() => seamFrameTime(0, 60, -1), /Invalid warmup loops/)
    assert.throws(() => seamFrames(0, 0), /Invalid frame count/)
    assert.throws(() => seamFrames(60, -1), /Invalid warmup loops/)
    assert.throws(() => irregularSteps(null, 60), /steps must be an array/)
    assert.throws(() => irregularSteps([1 / 60], 0), /Invalid frame count/)
})

test('compareSeamFrames rejects null frames and fails closed on NaN or non-finite pixel values', () => {
    assert.throws(() => compareSeamFrames(null, { width: 1, height: 1, data: [0, 0, 0, 255] }), /Both frames/)
    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: 1, data: [Number.NaN, 0, 0, 255] },
            { width: 1, height: 1, data: [0, 0, 0, 255] },
        ),
        /Non-finite pixel channel/,
    )
    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: 1, data: [0, 0, 0, 255] },
            { width: 1, height: 1, data: [0, Infinity, 0, 255] },
        ),
        /Non-finite pixel channel/,
    )
})
