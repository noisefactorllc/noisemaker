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

test('loop-seam guards throwing Symbol.toStringTag values, Symbol/BigInt/string irregularSteps entries, and dimension overflow in compareSeamFrames', () => {
    const throwingTag = Object.create(null)
    Object.defineProperty(throwingTag, Symbol.toStringTag, {
        get() {
            throw new Error('toStringTag boom')
        },
    })
    assert.throws(() => seamFrameTime(throwingTag, 60, 0), /Invalid frame index: \[object\]/)
    assert.throws(() => seamFrames(throwingTag, 0), /Invalid frame count: \[object\]/)

    const symStep = Symbol('step')
    const bad = irregularSteps([0.5, symStep, 1n, '0.5'], 2)
    assert.equal(bad.length, 3)
    assert.equal(bad[0].frame, 1)
    assert.equal(bad[0].step, symStep)
    assert.equal(bad[1].frame, 2)
    assert.equal(bad[1].step, 1n)
    assert.equal(bad[2].frame, 3)
    assert.equal(bad[2].step, '0.5')

    // Dimensions whose width * height * 4 exceeds Number.MAX_SAFE_INTEGER must fail as invalid dimensions
    assert.throws(
        () => compareSeamFrames(
            { width: 1e9, height: 1e9, data: [0, 0, 0, 0] },
            { width: 1e9, height: 1e9, data: [0, 0, 0, 0] },
        ),
        /Frame dimensions/,
    )
})
