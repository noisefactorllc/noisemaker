import test from 'node:test'
import assert from 'node:assert/strict'

import {
    classifyOrientation,
    cropImage,
    meanAbsDiffRgb,
    resizeImage,
} from '../../scripts/lib/w25-coordinates.mjs'
import {
    injectShadersPragma,
    resolveLineRelease,
} from '../../scripts/lib/w25-p3.mjs'
import {
    evaluateNoiseRangeGrid,
    measureCatalogNoiseRange,
    measureChannelPercentiles,
    measureEffectNoiseRange,
    renderNoiseCaseDsl,
    resolveActiveTolerances,
} from '../../scripts/lib/w25-noise-range.mjs'

test('w25-coordinates.mjs enforces safe-integer bounds, plain-object options, and finite RGB samples', () => {
    const img = { width: 1, height: 1, data: new Uint8Array([10, 20, 30, 255]) }
    assert.throws(() => cropImage(img, 0, 0, Number.MAX_SAFE_INTEGER + 1, 1), /Invalid crop bounds/i)
    assert.throws(() => resizeImage(img, Number.MAX_SAFE_INTEGER + 1, 1), /Invalid resize dimensions/i)
    assert.throws(() => classifyOrientation({ authored: 0.9, flipY: 0.1 }, []), TypeError)
    assert.throws(() => classifyOrientation({ authored: 0.9, flipY: 0.1 }, 'bad'), TypeError)
    assert.throws(
        () => meanAbsDiffRgb({ width: 1, height: 1, data: [NaN, 0, 0, 255] }, { width: 1, height: 1, data: [0, 0, 0, 255] }),
        /Non-finite/i,
    )
})

test('w25-p3.mjs rejects NUL-byte origin and NUL-byte DSL', async () => {
    await assert.rejects(() => resolveLineRelease('1', { origin: 'https://example.com/\0bad', fetchImpl: async () => ({}) }), /without NUL bytes/i)
    assert.throws(() => injectShadersPragma('search synth\0\nnoise().write(o0)\nrender(o0)'), /without NUL bytes/i)
})

test('w25-noise-range.mjs rejects empty channels, negative tolerances, non-finite DSL params, and blank IDs', () => {
    assert.throws(
        () => evaluateNoiseRangeGrid({ reference: {}, tolerances: {}, gridMeasurements: [], channels: [] }),
        /non-empty|at least one/i,
    )
    assert.throws(
        () => evaluateNoiseRangeGrid({
            reference: { r: { p005: 0, p995: 1 } },
            tolerances: { r: { p005Spread: -0.1, p995Spread: 0.1 } },
            gridMeasurements: [{ setting: 's', percentiles: { r: { p005: 0, p995: 1 } } }],
            channels: ['r'],
        }),
        /non-negative|finite/i,
    )
    assert.throws(() => renderNoiseCaseDsl({ dslTemplate: '{seed} {octaves} {ridges}' }, []), TypeError)
    assert.throws(() => renderNoiseCaseDsl({ dslTemplate: '{seed} {octaves} {ridges}' }, { seed: NaN, octaves: 1, ridges: 0 }), RangeError)
    assert.throws(() => resolveActiveTolerances('', 'webgl2'), TypeError)
    assert.throws(() => resolveActiveTolerances('synth/noise', ''), TypeError)
})

test('w25-noise-range.mjs rejects empty measureChannelPercentiles channels, non-boolean requireRecordedTolerance, and non-plain tolerance maps', async () => {
    assert.throws(
        () => measureChannelPercentiles(new Float64Array([0, 0.25, 0.5, 1]), { channels: [] }),
        { name: 'RangeError', message: /non-empty channels array/ },
    )
    assert.throws(
        () => resolveActiveTolerances('synth/noise', 'webgl2', { requireRecordedTolerance: 'false' }),
        { name: 'TypeError', message: /requireRecordedTolerance must be a boolean/ },
    )
    assert.throws(
        () => resolveActiveTolerances('synth/noise', 'webgl2', { recordedTolerances: [] }),
        { name: 'TypeError', message: /recordedTolerances must be a plain object or null/ },
    )
    assert.throws(
        () => resolveActiveTolerances('synth/noise', 'webgl2', { measuredTolerances: [] }),
        { name: 'TypeError', message: /measuredTolerances must be a plain object or null/ },
    )

    const fakeDoc = {
        resolution: [8, 8],
        time: 0,
        seeds: [1],
        channels: ['r'],
        percentiles: { low: 0.005, high: 0.995 },
        cases: { 'synth/noise': { dslTemplate: 'search synth\nnoise(seed: {seed}).write(o0)\nrender(o0)' } },
    }
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: fakeDoc, recordedTolerances: [] }),
        { name: 'TypeError', message: /recordedTolerances must be a plain object or null/ },
    )
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: fakeDoc, requireRecordedTolerance: 'false' }),
        { name: 'TypeError', message: /requireRecordedTolerance must be a boolean/ },
    )
    await assert.rejects(
        () => measureCatalogNoiseRange({ casesDoc: fakeDoc, ids: ['synth/noise'], requireRecordedTolerance: 'false' }),
        { name: 'TypeError', message: /requireRecordedTolerance must be a boolean/ },
    )
})
