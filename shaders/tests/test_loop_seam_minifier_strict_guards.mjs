import test from 'node:test'
import assert from 'node:assert/strict'

import {
    compareSeamFrames,
    measureLoopSeam,
    renderSeamFrames,
} from '../../scripts/lib/loop-seam.mjs'
import {
    measureLoopMotion,
    scanCatalogLoopTerms,
} from '../../scripts/lib/w25-loop-check.mjs'
import { minifyShader } from '../../scripts/shader-minifier.js'

test('loop-seam.mjs enforces safe integer frame indices/dimensions and rejects NUL bytes in out', async () => {
    const pipeline = { frameIndex: 0, globalUniforms: { deltaTime: 0.1 }, backend: { waitForIdle: async () => {} } }
    await assert.rejects(
        () => renderSeamFrames({
            pipeline,
            render: async () => { pipeline.frameIndex++ },
            frames: 10,
            warmupLoops: 0,
            from: Number.MAX_SAFE_INTEGER + 1,
            to: Number.MAX_SAFE_INTEGER + 1,
        }),
        /Invalid start frame index/i,
    )
    await assert.rejects(
        () => renderSeamFrames({
            pipeline,
            render: async () => { pipeline.frameIndex++ },
            frames: 10,
            warmupLoops: 0,
            from: 0,
            to: Number.MAX_SAFE_INTEGER + 1,
        }),
        /Invalid end frame index/i,
    )
    assert.throws(
        () => compareSeamFrames(
            { width: Number.MAX_SAFE_INTEGER + 1, height: 1, data: new Uint8Array(4) },
            { width: Number.MAX_SAFE_INTEGER + 1, height: 1, data: new Uint8Array(4) },
        ),
        /Frame dimensions differ or are empty/i,
    )
    await assert.rejects(
        () => measureLoopSeam('search synth\nsolid().write(o0)\nrender(o0)', { out: '/tmp/out\0bad' }),
        /without NUL bytes/i,
    )
})

test('w25-loop-check.mjs rejects NUL-byte repoRoot and non-plain-object options in measureLoopMotion', async () => {
    await assert.rejects(() => scanCatalogLoopTerms('/tmp/repo\0bad'), /without NUL bytes/i)
    await assert.rejects(() => measureLoopMotion(new Uint8Array(4), async () => new Uint8Array(4), []), TypeError)
    await assert.rejects(() => measureLoopMotion(new Uint8Array(4), async () => new Uint8Array(4), 'bad'), TypeError)
})

test('shader-minifier.js minifyShader rejects embedded NUL bytes', () => {
    assert.throws(() => minifyShader('void main() {\0}'), TypeError)
})
