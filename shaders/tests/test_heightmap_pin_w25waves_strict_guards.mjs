import test from 'node:test'
import assert from 'node:assert/strict'
import * as waves from '../../scripts/lib/w25-waves.mjs'

import {
    evaluateParticleHeightmapComparison,
    readParticleHeightmapNearPolicy,
} from '../../scripts/lib/particle-heightmap-near.mjs'
import {
    pinCaseErrors,
    rowsInOrder,
    withGpuBaseline,
} from '../../shaders/scripts/pin-baselines.mjs'
import {
    buildW25WaveDocument,
    parseGenerateW25WavesArgs,
} from '../../shaders/scripts/generate-w25-waves.mjs'

test('wave classification distinguishes uniform declarations and attributed hash inputs', () => {
    assert.equal(waves.readsTimeUniform('uniform highp float phase, time, deltaTime;'), false)
    assert.equal(waves.readsTimeUniform('uniform float time, speed; float phase = speed * time;'), true)
    assert.equal(waves.hasFloatHash('fn hash(@location(0) v: vec2<f32>) -> u32 { return 0u; }'), true)
    assert.equal(waves.hasFloatHash('fn hash(@location(0) v: vec2<u32>) -> f32 { return 1.0; }'), false)
})

test('loop scope includes time reads in shared shaders and excludes declaration-only effects', async () => {
    const { scopeSets } = await waves.computeW25ScopeAndWaves()
    assert.ok(scopeSets.looping.includes('abstract/blueFold'))
    assert.ok(!scopeSets.looping.includes('mixer/coalesce'))
})

test('wave classification ignores nested comment bodies and keeps code after line comments', () => {
    for (const ending of ['\n', '\r', '\r\n']) {
        const active = ['// /*', 'let n = fract(sin(time));', '/* end */'].join(ending)
        const hidden = '/* outer /* inner */ let n = fract(sin(time)); */'
        for (const detect of [waves.hasFloatHash, waves.readsTimeUniform]) {
            assert.equal(detect(active), true)
            assert.equal(detect(hidden), false)
        }
    }
})

test('wave classification accounts for storage texture writes in pass order', () => {
    const write = { storageTextures: { dst: 'buf' } }
    const read = { inputs: { src: 'buf' } }
    const stateful = (...passes) => waves.effectHoldsState({ textures: { buf: {} }, passes })
    assert.equal(stateful({ storageTextures: { dst: 'global_mask' } }), true)
    assert.equal(stateful(write, read), false)
    assert.equal(stateful(read, write), true)
    assert.equal(stateful({ outputs: { out: 'buf' } }, read), false)
})

test('particle-heightmap-near.mjs rejects NUL-byte policy paths, negative metrics, and array nearEntry/bounds', () => {
    assert.throws(() => readParticleHeightmapNearPolicy('/tmp/near\0.json'), /without NUL bytes/i)

    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'case',
            metrics: { changedChannels: -1, changedPixels: 0, maxChannelDelta: 0 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
        }),
        RangeError,
    )
    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'case',
            metrics: { changedChannels: 1, changedPixels: -1, maxChannelDelta: 1 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
        }),
        RangeError,
    )
    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'case',
            metrics: { changedChannels: 1, changedPixels: 1, maxChannelDelta: -1 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
        }),
        RangeError,
    )
    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'case',
            metrics: { changedChannels: 2, changedPixels: 1, maxChannelDelta: 2 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
            nearEntry: [],
        }),
        TypeError,
    )
    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'case',
            metrics: { changedChannels: 2, changedPixels: 1, maxChannelDelta: 2 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
            nearEntry: { bounds: [] },
        }),
        TypeError,
    )
})

test('pin-baselines.mjs rejects invalid otherFields entries, unsafe dimensions, invalid pinFile, and blank pin.case', () => {
    assert.throws(() => pinCaseErrors({}, 'synth/noise', [123]), TypeError)
    assert.throws(() => pinCaseErrors({}, 'synth/noise', ['']), TypeError)
    assert.throws(
        () => rowsInOrder(new Uint8Array(4), Number.MAX_SAFE_INTEGER + 1, 1, 'top-down', 'top-down'),
        /Invalid frame dimensions/i,
    )
    assert.throws(
        () => withGpuBaseline([], { case: 'c', resolution: [4, 4], gpu: 'Apple', webgl2: {}, webgpu: {} }),
        TypeError,
    )
    assert.throws(
        () => withGpuBaseline(null, { case: '', resolution: [4, 4], gpu: 'Apple', webgl2: {}, webgpu: {} }),
        TypeError,
    )
})

test('generate-w25-waves.mjs rejects NUL-byte repoRoot and duplicate --write/--check flags', async () => {
    await assert.rejects(
        () => buildW25WaveDocument('/tmp/repo\0bad'),
        /without NUL bytes/i,
    )
    assert.throws(() => parseGenerateW25WavesArgs(['--write', '--write']), /once|duplicate/i)
    assert.throws(() => parseGenerateW25WavesArgs(['--check', '--check']), /once|duplicate/i)
})
