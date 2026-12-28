import assert from 'node:assert/strict'
import test from 'node:test'

import { classifyOrientation, remapCpuImage } from '../../scripts/lib/w25-coordinates.mjs'
import * as noiseCheck from '../../scripts/check-w25-noise-range.mjs'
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

test('skipping Git still validates the noise range wave file', async () => {
    const problems = await noiseCheck.noiseRangeProblems([], [], true)
    assert.ok(problems.some(problem => problem.includes('wave file is missing or invalid')))
})

test('recording a scoped noise measurement preserves other effects, backends and expected failures', () => {
    const wave = {
        noiseRangeTolerances: { 'synth/noise': { webgl2: { r: 0.5 } }, 'synth/other': {} },
        expectedFailures: { noiseRange: ['synth/other'] }
    }
    const results = [{ effectId: 'synth/noise', backends: [{ backend: 'webgpu', measuredTolerances: { r: 0.25 } }] }]
    const next = noiseCheck.withNoiseRangeMeasurements(wave, results)
    assert.deepEqual(next.noiseRangeTolerances, {
        'synth/noise': { webgl2: { r: 0.5 }, webgpu: { r: 0.25 } }, 'synth/other': {}
    })
    assert.deepEqual(next.expectedFailures.noiseRange, ['synth/other'])
    assert.deepEqual(wave.noiseRangeTolerances['synth/noise'], { webgl2: { r: 0.5 } })
    assert.deepEqual(noiseCheck.withNoiseRangeMeasurements(wave, results, []).expectedFailures.noiseRange, [])
})

test('particle frames reject identical out-of-range channel values', () => {
    for (const frame of [[-1, 0, 0, 255], [256, 0, 0, 255], [0, 0, 0, 256]]) {
        assert.throws(() => measureParticleHeightmapFrameDiff(frame, frame), /RGBA/)
    }
    const valid = [255, 0, 0, 255]
    assert.equal(measureParticleHeightmapFrameDiff(valid, valid).changedChannels, 0)
})

test('orientation ties are inconclusive even at zero margin', () => {
    const options = { margin: 0, floor: 0 }
    assert.equal(classifyOrientation({ authored: 1, x: 1 }, options), 'inconclusive')
    assert.equal(classifyOrientation({ authored: 0, x: 1, y: 1 }, options), 'inconclusive')
    assert.equal(classifyOrientation({ authored: 1, x: 0, y: 0 }, options), 'upright')
    assert.equal(classifyOrientation({ authored: 0, x: 1, y: 0 }, options), 'FLIPPED:x')
    assert.equal(classifyOrientation({ authored: 0, x: 0 }, options), 'no-image')
})

test('remapped images reject non-finite coordinates and blend values', () => {
    const image = { width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }
    const point = { u: 0.5, v: 0.5 }
    assert.deepEqual(remapCpuImage(image, () => point), image)
    for (const bad of [{ u: NaN }, { v: Infinity }, { whiteMix: NaN }]) {
        assert.throws(() => remapCpuImage(image, () => ({ ...point, ...bad })), /finite/)
    }
})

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
