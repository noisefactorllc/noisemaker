import test from 'node:test'
import assert from 'node:assert/strict'

import {
    compareSeamFrames,
    measureLoopSeam,
    renderSeamFrames,
} from '../../scripts/lib/loop-seam.mjs'
import {
    parseInteger,
    parseLoopSeamArgs,
    parseSize,
} from '../../scripts/loop-seam.mjs'
import {
    buildManifest,
    isStarterEffect,
    parseGenerateShaderManifestArgs,
} from '../scripts/generate-shader-manifest.mjs'

test('lib/loop-seam rejects string pixel buffers, array options/pipelines, invalid settle/backend, and invalid inspectMotion/out', async () => {
    // String data and DataView must not be coerced into pixel channels.
    assert.throws(
        () => compareSeamFrames({ width: 1, height: 1, data: '1234' }, { width: 1, height: 1, data: [1, 2, 3, 4] }),
        /typed array|array/i,
    )
    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: 1, data: new DataView(new ArrayBuffer(4)) },
            { width: 1, height: 1, data: new Uint8Array(4) },
        ),
        /typed array|array/i,
    )
    assert.throws(
        () => compareSeamFrames([], { width: 1, height: 1, data: [0, 0, 0, 255] }),
        /Both frames/,
    )

    await assert.rejects(() => renderSeamFrames([]), TypeError)
    await assert.rejects(
        () => renderSeamFrames({ pipeline: [], render: () => {}, frames: 10, warmupLoops: 0, from: 0, to: 1 }),
        TypeError,
    )
    await assert.rejects(
        () => renderSeamFrames({
            pipeline: { frameIndex: 0, globalUniforms: { deltaTime: 0.1 }, backend: { waitForIdle: async () => {} } },
            render: () => {},
            frames: 10,
            warmupLoops: 0,
            from: 0,
            to: 1,
            settle: 'not-a-fn',
        }),
        TypeError,
    )
    await assert.rejects(
        () => renderSeamFrames({
            pipeline: { frameIndex: 0, globalUniforms: null, backend: { waitForIdle: async () => {} } },
            render: () => {},
            frames: 10,
            warmupLoops: 0,
            from: 0,
            to: 0,
        }),
        TypeError,
    )
    const pipelineNoIdle = { frameIndex: 0, globalUniforms: { deltaTime: 0.1 }, backend: {} }
    await assert.rejects(
        () => renderSeamFrames({
            pipeline: pipelineNoIdle,
            render: () => { pipelineNoIdle.frameIndex++ },
            frames: 10,
            warmupLoops: 0,
            from: 0,
            to: 0,
        }),
        TypeError,
    )

    await assert.rejects(() => measureLoopSeam('render(o0)', []), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { inspectMotion: 'bad' }), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { out: '' }), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { out: '   ' }), TypeError)
})

test('scripts/loop-seam validates string parseSize/parseInteger inputs, array args, and non-flag --out values', () => {
    assert.throws(() => parseSize(Symbol('sz')), TypeError)
    assert.throws(() => parseSize(64), TypeError)
    assert.throws(() => parseInteger('frames', Symbol('n'), 1), TypeError)
    assert.throws(() => parseInteger('frames', 10, 1), TypeError)
    assert.throws(() => parseLoopSeamArgs('prog.dsl'), TypeError)
    assert.throws(() => parseLoopSeamArgs(['prog.dsl', '--out', '']), /--out/)
    assert.throws(() => parseLoopSeamArgs(['prog.dsl', '--out', '--backend']), /--out/)
    assert.equal(parseLoopSeamArgs(['prog.dsl', '--out', 'out-dir']).out, 'out-dir')
})

test('starter inference requires each sampled agent surface to be declared', () => {
    const pass = { inputs: { position: 'global_xyz0', velocity: 'global_vel0' } }
    for (const passes of [[pass], { main: pass }]) {
        const textures = { global_xyz0: {} }
        const effect = { passes, textures }
        assert.equal(isStarterEffect(effect), false)
        assert.equal(isStarterEffect({ ...effect, starter: true }), true)
        Object.setPrototypeOf(textures, { global_vel0: {} })
        assert.equal(isStarterEffect(effect), false)
        textures.global_vel0 = {}
        assert.equal(isStarterEffect(effect), true)
    }
})

test('generate-shader-manifest validates array CLI args and non-empty string effectsRoot', async () => {
    assert.throws(() => parseGenerateShaderManifestArgs('--bad'), TypeError)
    assert.throws(() => parseGenerateShaderManifestArgs(null), TypeError)
    assert.deepEqual(parseGenerateShaderManifestArgs([]), {})

    await assert.rejects(() => buildManifest(''), TypeError)
    await assert.rejects(() => buildManifest('   '), TypeError)
    await assert.rejects(() => buildManifest(null), TypeError)
    await assert.rejects(() => buildManifest('/example/effects', []), TypeError)
    assert.equal(isStarterEffect([]), true)
})
