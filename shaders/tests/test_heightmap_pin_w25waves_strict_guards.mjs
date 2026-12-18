import test from 'node:test'
import assert from 'node:assert/strict'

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
