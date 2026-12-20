import assert from 'node:assert/strict'
import test from 'node:test'

import { parseNoiseRangeArgs } from '../../scripts/check-w25-noise-range.mjs'
import {
    evaluateNoiseRangeGrid,
    measureChannelPercentiles,
    readNoiseRangeCases,
    resolveActiveTolerances,
} from '../../scripts/lib/w25-noise-range.mjs'
import {
    evaluateParticleHeightmapComparison,
    measureParticleHeightmapFrameDiff,
    readParticleHeightmapNearPolicy,
} from '../../scripts/lib/particle-heightmap-near.mjs'

test('check-w25-noise-range rejects single-dash/blank --effect values and non-string argv entries', () => {
    assert.throws(() => parseNoiseRangeArgs(['--effect', '-x']), /--effect requires a value/)
    assert.throws(() => parseNoiseRangeArgs(['--effect', '   ']), /--effect requires a value/)
    assert.throws(() => parseNoiseRangeArgs(['--backend', '-x']), /--backend requires a value/)
    assert.throws(() => parseNoiseRangeArgs([123]), TypeError)
})

test('check-w25-noise-range rejects non-string flag values and conflicting --skip-git-check combinations', () => {
    assert.throws(() => parseNoiseRangeArgs(['--effect', 123]), TypeError)
    assert.throws(() => parseNoiseRangeArgs(['--effect', undefined]), TypeError)
    assert.throws(() => parseNoiseRangeArgs(['--backend', null]), TypeError)
    assert.throws(
        () => parseNoiseRangeArgs(['--effect', 'synth/noise', '--skip-git-check']),
        /--skip-git-check cannot be combined with --effect/,
    )
    assert.throws(
        () => parseNoiseRangeArgs(['--record-tolerances', '--skip-git-check']),
        /--skip-git-check cannot be combined with --record-tolerances/,
    )
    assert.deepEqual(
        parseNoiseRangeArgs(['--effect', 'synth/noise', '--record-tolerances']),
        {
            backend: 'both',
            single: 'synth/noise',
            all: false,
            recordTolerances: true,
            skipGitCheck: false,
        },
    )
})

test('w25-noise-range rejects string/DataView RGBA buffers, array options, non-array channels, and invalid repoRoot', () => {
    assert.throws(() => measureChannelPercentiles('1234'), TypeError)
    assert.throws(() => measureChannelPercentiles(new DataView(new ArrayBuffer(4))), TypeError)
    assert.throws(() => measureChannelPercentiles([0, 0.5, 1, 1], []), TypeError)
    assert.throws(() => measureChannelPercentiles([0, 0.5, 1, 1], { channels: 'rgb' }), TypeError)

    assert.throws(() => readNoiseRangeCases(''), TypeError)
    assert.throws(() => readNoiseRangeCases(null), TypeError)

    assert.throws(() => evaluateNoiseRangeGrid([]), TypeError)
    assert.throws(
        () => evaluateNoiseRangeGrid({ reference: {}, tolerances: {}, gridMeasurements: [], channels: 'rgb' }),
        TypeError,
    )

    assert.throws(() => resolveActiveTolerances('synth/noise', 'webgl2', []), TypeError)
})

test('particle-heightmap-near validates policy file paths, pixel buffer types, and options/metrics objects', () => {
    assert.throws(() => readParticleHeightmapNearPolicy(''), TypeError)
    assert.throws(() => readParticleHeightmapNearPolicy(null), TypeError)

    assert.throws(() => measureParticleHeightmapFrameDiff('1234', '1234'), TypeError)
    assert.throws(
        () => measureParticleHeightmapFrameDiff(new DataView(new ArrayBuffer(4)), new Uint8Array(4)),
        TypeError,
    )
    assert.throws(() => measureParticleHeightmapFrameDiff(new Uint8Array(4), new Uint8Array(4), []), TypeError)

    assert.throws(() => evaluateParticleHeightmapComparison([]), TypeError)
    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'caseA',
            metrics: [],
            strictMaxChannels: 0,
            strictMaxDelta: 0,
        }),
        TypeError,
    )
})
