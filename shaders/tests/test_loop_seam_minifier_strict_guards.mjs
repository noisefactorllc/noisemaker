import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import {
    compareSeamFrames,
    measureLoopSeam,
    renderSeamFrames,
} from '../../scripts/lib/loop-seam.mjs'
import {
    checkCatalogLoops,
    checkEffectLoop,
    measureLoopMotion,
    measurePlaybackWrap,
    scanCatalogLoopTerms,
    scanEffectLoopTerms,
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

test('w25-loop-check.mjs guards NUL repoRoot, Symbol/null-proto effectId, unsafe wrap frames, and inherited log option', async () => {
    assert.throws(() => scanEffectLoopTerms('/tmp/repo\0bad', 'synth/noise'), /without NUL bytes/i)
    await assert.rejects(() => checkEffectLoop('/tmp/repo\0bad', 'synth/noise'), /without NUL bytes/i)

    assert.throws(() => scanEffectLoopTerms('/tmp/repo', Symbol('eff')), /Invalid effectId: Symbol\(eff\)/)
    assert.throws(() => scanEffectLoopTerms('/tmp/repo', Object.create(null)), /Invalid effectId:/)
    assert.throws(
        () => scanEffectLoopTerms('/tmp/repo', { toString() { throw new Error('boom') } }),
        /Invalid effectId:/,
    )

    await assert.rejects(
        () => measurePlaybackWrap(Number.MAX_SAFE_INTEGER + 10, async () => ({ width: 1, height: 1, data: new Uint8Array(4) })),
        /Invalid playback wrap frame count/,
    )

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-loop-check-guard-'))
    try {
        await assert.rejects(
            () => checkCatalogLoops(tmpDir, Object.create({ log: 'not-a-function' })),
            (err) => err?.code === 'ENOENT',
        )
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('a block comment cannot end a preprocessor definition early', () => {
    const source = '#define VALUE /* start\n end */ 1.0\nfloat a = VALUE;'
    assert.match(minifyShader(source), /^#define VALUE[ \t]+1\.0\n/)
})

test('shader-minifier.js minifyShader rejects embedded NUL bytes', () => {
    assert.throws(() => minifyShader('void main() {\0}'), TypeError)
})
