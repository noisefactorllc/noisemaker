import test from 'node:test'
import assert from 'node:assert/strict'

import {
    measureLoopMotion,
    measurePlaybackWrap,
    quantizedLoopRates,
    validateTimeEvenReview,
} from '../../scripts/lib/w25-loop-check.mjs'
import { auditCameraRenderer } from '../../scripts/lib/w25-camera.mjs'

test('w25-loop-check guards null shaders, null options, and invalid frame counts or tolerance bounds', async () => {
    assert.throws(
        () => validateTimeEvenReview('synth/test', { reviewer: 'rev', glsl: 'sin(time)', wgsl: 'sin(time)' }, null),
        /missing or stale time-even glsl expression/,
    )
    assert.deepEqual(quantizedLoopRates(null), [])
    assert.deepEqual(quantizedLoopRates({ a: null, b: { glsl: null } }), [])

    const frame = { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }
    const sample = async () => frame

    const nullOpts = await measureLoopMotion(frame, sample, null)
    assert.equal(nullOpts.kind, 'stationary')
    await assert.rejects(() => measureLoopMotion(frame, sample, { maxPixelsAbove2: Number.NaN }), /Invalid maxPixelsAbove2/)

    await assert.rejects(() => measurePlaybackWrap(2, sample), /Invalid playback wrap frame count/)
    await assert.rejects(() => measurePlaybackWrap(60, sample, -1), /Invalid maxPixelsAbove2/)
})

test('auditCameraRenderer guards null input and prototype-named effectIds without leaking CAMERA_RENDERER_SPECS', () => {
    const nullRes = auditCameraRenderer('render/meshRender', null)
    assert.equal(nullRes.ok, false)
    assert.match(nullRes.problems[0], /missing definition/)

    // Prototype key 'toString' must fall back to default rules (rotation, translation, zoom) instead of Function.prototype.
    const protoRes = auditCameraRenderer('toString', {
        definition: { capabilities: [], globals: {} },
        shaders: {},
    })
    assert.equal(protoRes.ok, false)
    assert.ok(protoRes.problems.some(p => p.includes("missing vec3 parameter 'rotation'")))
    assert.ok(protoRes.problems.some(p => p.includes("missing float parameter 'zoom'")))
})
