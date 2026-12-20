import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    collectRequiredCatalogEffects,
    computeReferenceTolerance,
    decodeRawTextureValues,
    encodeFloat16,
    evaluateNoiseRangeGrid,
    measureCatalogNoiseRange,
    measureChannelPercentiles,
    measureEffectNoiseRange,
    parseStepPlaceholderBindings,
    percentile,
    readNoiseRangeCases,
    renderNoiseCaseDsl,
    resolveActiveTolerances,
} from '../../scripts/lib/w25-noise-range.mjs'

test('encodeFloat16 promotes subnormal values rounding to 1024 to smallest normal and decodeRawTextureValues handles ArrayBuffer and rejects null', () => {
    // 1023.6 * 2^-24 is strictly below 2^-14 but rounds to 1024 * 2^-24 = 2^-14 (0x0400).
    const nearNormal = 1023.6 * Math.pow(2, -24)
    assert.equal(encodeFloat16(nearNormal), 0x0400)
    assert.equal(encodeFloat16(-nearNormal), 0x8400)

    const buf = new ArrayBuffer(4)
    new Uint8Array(buf).set([0, 128, 255, 255])
    const decoded = decodeRawTextureValues(buf, 'rgba8')
    assert.equal(decoded.length, 4)
    assert.equal(decoded[0], 0)
    assert.equal(decoded[2], 1)

    assert.throws(() => decodeRawTextureValues(null, 'rgba8'), TypeError)
    assert.throws(() => decodeRawTextureValues([0, 0, 0, 255], 'rgba8'), TypeError)
})

test('measureChannelPercentiles and computeReferenceTolerance guard null options, invalid bounds, prototype keys, and non-finite inputs', () => {
    const rgba = new Float64Array([0, 0.25, 0.5, 1, 0.5, 0.75, 1, 1])
    assert.ok(measureChannelPercentiles(rgba, null).r)
    assert.throws(() => measureChannelPercentiles(rgba, { low: Number.NaN }), /Invalid percentile bounds/)
    assert.throws(() => measureChannelPercentiles(rgba, { low: 0.8, high: 0.2 }), /Invalid percentile bounds/)
    assert.throws(() => measureChannelPercentiles(rgba, { channels: ['toString'] }), /Unknown channel toString/)

    assert.throws(() => computeReferenceTolerance([{}], ['toString']), /Missing or non-finite channel toString/)
    assert.throws(() => computeReferenceTolerance([{ r: { p005: Number.NaN, p995: 1 } }], ['r']), /Missing or non-finite channel r/)
})

test('evaluateNoiseRangeGrid fails closed on NaN observations/tolerances and resolveActiveTolerances guards null options and prototype keys', () => {
    const ref = { r: { p005: 0.1, p995: 0.9 } }
    const tol = { r: { p005Spread: 0.05, p995Spread: 0.05 } }

    const resNaN = evaluateNoiseRangeGrid({
        reference: ref,
        tolerances: tol,
        gridMeasurements: [{ setting: { octaves: 2, ridges: false }, percentiles: { r: { p005: Number.NaN, p995: 0.9 } } }],
        channels: ['r'],
    })
    assert.equal(resNaN.passed, false)
    assert.equal(resNaN.violations.length, 1)
    assert.equal(resNaN.violations[0].metric, 'p005')

    assert.throws(() => evaluateNoiseRangeGrid(null), /reference measurements are required/)

    const missing = resolveActiveTolerances('synth/noise', 'toString', {
        recordedTolerances: {},
        requireRecordedTolerance: true,
    })
    assert.equal(missing.ok, false)
    assert.equal(missing.violation.kind, 'missing-tolerance')

    const nullOpts = resolveActiveTolerances('synth/noise', 'webgl2', null)
    assert.equal(nullOpts.ok, true)
})

test('percentile, measureChannelPercentiles, computeReferenceTolerance, and evaluateNoiseRangeGrid reject sparse array holes', () => {
    const withProto = (key, value, fn) => {
        Object.defineProperty(Object.prototype, key, { value, configurable: true, writable: true })
        try {
            return fn()
        } finally {
            delete Object.prototype[key]
        }
    }

    const sparseNums = new Array(2)
    sparseNums[1] = 1
    assert.throws(() => withProto(0, 0.25, () => percentile(sparseNums, 0.5)), /Non-finite value/)

    const sparseRgba = new Array(4)
    sparseRgba[1] = 0.25
    sparseRgba[2] = 0.5
    sparseRgba[3] = 1
    assert.throws(() => withProto(0, 0.25, () => measureChannelPercentiles(sparseRgba, { channels: ['r'] })), /Non-finite sample/)

    const sparseChannels = new Array(1)
    assert.throws(() => withProto(0, 'r', () => measureChannelPercentiles(new Float64Array([0, 0.25, 0.5, 1]), { channels: sparseChannels })), /Unknown channel/)

    const sparseSeeds = new Array(1)
    assert.throws(() => withProto(0, { r: { p005: 0, p995: 1 } }, () => computeReferenceTolerance(sparseSeeds, ['r'])), /Missing or non-finite channel r/)

    const sparseGrid = new Array(1)
    assert.throws(() => withProto(
        0,
        { setting: { octaves: 1, ridges: false }, percentiles: { r: { p005: 0.1, p995: 0.9 } } },
        () => evaluateNoiseRangeGrid({
            reference: { r: { p005: 0.1, p995: 0.9 } },
            tolerances: { r: { p005Spread: 0.05, p995Spread: 0.05 } },
            gridMeasurements: sparseGrid,
            channels: ['r'],
        }),
    ), /Missing reference, tolerance, or observation/)
})

function makeThrowingTagObject() {
    const obj = Object.create(null)
    Object.defineProperty(obj, Symbol.toStringTag, {
        get() {
            throw new Error('toStringTag boom')
        },
    })
    return obj
}

test('w25-noise-range rejects BigInt typed arrays in percentile and measureChannelPercentiles', () => {
    assert.throws(() => percentile(new BigInt64Array([1n, 2n]), 0.5), TypeError)
    assert.throws(() => percentile(new BigUint64Array([1n, 2n]), 0.5), TypeError)
    assert.throws(() => measureChannelPercentiles(new BigInt64Array([1n, 2n, 3n, 4n])), TypeError)
    assert.throws(() => measureChannelPercentiles(new BigUint64Array([1n, 2n, 3n, 4n])), TypeError)
})

test('w25-noise-range formats Symbol, null-prototype, and throwing-toStringTag arguments safely', () => {
    const badTag = makeThrowingTagObject()
    const sym = Symbol('x')

    for (const bad of [sym, badTag]) {
        assert.throws(
            () => decodeRawTextureValues(new Uint8Array(4), bad),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Unsupported raw texture format/.test(err.message),
        )
        assert.throws(
            () => percentile([0, 1], bad),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Percentile must be in \[0, 1\]/.test(err.message),
        )
        assert.throws(
            () => percentile([bad, 1], 0.5),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Non-finite value/.test(err.message),
        )
        assert.throws(
            () => measureChannelPercentiles(new Float64Array([0, 0.25, 0.5, 1]), { low: bad }),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Invalid percentile bounds/.test(err.message),
        )
        assert.throws(
            () => measureChannelPercentiles(new Float64Array([0, 0.25, 0.5, 1]), { channels: [bad] }),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Unknown channel/.test(err.message),
        )
        assert.throws(
            () => measureChannelPercentiles([bad, 0.25, 0.5, 1], { channels: ['r'] }),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Non-finite sample/.test(err.message),
        )
        assert.throws(
            () => computeReferenceTolerance([{ r: { p005: 0, p995: 1 } }], [bad]),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Missing or non-finite channel/.test(err.message),
        )
        assert.throws(
            () => evaluateNoiseRangeGrid({
                reference: { r: { p005: 0.1, p995: 0.9 } },
                tolerances: { r: { p005Spread: 0.05, p995Spread: 0.05 } },
                gridMeasurements: [{ setting: { octaves: 1, ridges: false }, percentiles: { r: { p005: 0.1, p995: 0.9 } } }],
                channels: [bad],
            }),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Missing reference, tolerance, or observation/.test(err.message),
        )
        assert.equal(
            typeof renderNoiseCaseDsl({ dslTemplate: '{seed}:{octaves}:{ridges}' }, { seed: bad, octaves: 1, ridges: false }),
            'string',
        )
    }

    const resSymObs = evaluateNoiseRangeGrid({
        reference: { r: { p005: 0.1, p995: 0.9 } },
        tolerances: { r: { p005Spread: 0.05, p995Spread: 0.05 } },
        gridMeasurements: [{ setting: { octaves: 2, ridges: false }, percentiles: { r: { p005: sym, p995: 1n } } }],
        channels: ['r'],
    })
    assert.equal(resSymObs.passed, false)
    assert.equal(resSymObs.violations.length, 2)
})

test('collectRequiredCatalogEffects skips sparse array holes under Array.prototype pollution', () => {
    Object.defineProperty(Array.prototype, 0, {
        value: 'synth/polluted',
        configurable: true,
        writable: true,
    })
    try {
        const sparseIds = new Array(2)
        sparseIds[1] = 'synth/noise'
        assert.deepEqual(
            collectRequiredCatalogEffects(sparseIds, { cases: {} }),
            ['synth/noise'],
        )
    } finally {
        delete Array.prototype[0]
    }
})

test('w25-noise-range validates readNoiseRangeCases files/objects, non-plain recorded tolerances, unbalanced templates, and measure* options/Symbol backends', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-noise-range-cases-'))
    try {
        const casesDir = path.join(tmp, 'shaders', 'tests', 'fixtures', 'w25')
        fs.mkdirSync(casesDir, { recursive: true })
        const casesPath = path.join(casesDir, 'noise-range-cases.json')

        fs.mkdirSync(casesPath)
        assert.throws(() => readNoiseRangeCases(tmp), /regular file/)
        fs.rmSync(casesPath, { recursive: true, force: true })

        fs.writeFileSync(casesPath, '[]\n')
        assert.throws(() => readNoiseRangeCases(tmp), /JSON object/)

        fs.writeFileSync(casesPath, 'null\n')
        assert.throws(() => readNoiseRangeCases(tmp), /JSON object/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    for (const badRecorded of [[], 'bad', 123, true]) {
        const resolved = resolveActiveTolerances('synth/noise', 'webgl2', {
            recordedTolerances: { webgl2: badRecorded },
            requireRecordedTolerance: true,
        })
        assert.equal(resolved.ok, false)
        assert.equal(resolved.tolerances, null)
        assert.equal(resolved.violation.kind, 'missing-tolerance')
    }

    assert.equal(
        parseStepPlaceholderBindings('search synth\nnoise(seed: {seed}.write(o0)\nrender(o0)'),
        null,
    )
    assert.equal(
        parseStepPlaceholderBindings('search synth\nnoise(seed: {seed})).write(o0)\nrender(o0)'),
        null,
    )

    const sym = Symbol('gpu')
    const badTag = makeThrowingTagObject()
    await assert.rejects(() => measureEffectNoiseRange('', {}), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise\0bad', {}), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', []), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', 'bad'), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange([]), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange('bad'), TypeError)

    const fakeDoc = {
        resolution: [8, 8],
        time: 0,
        seeds: [1],
        channels: ['r'],
        percentiles: { low: 0.005, high: 0.995 },
        cases: {
            'synth/noise': { dslTemplate: 'search synth\nnoise(seed: {seed}).write(o0)\nrender(o0)' },
        },
    }
    for (const badBackend of [sym, badTag]) {
        await assert.rejects(
            () => measureEffectNoiseRange('synth/noise', { casesDoc: fakeDoc, backend: badBackend }),
            (err) => err instanceof Error && !(err instanceof TypeError) && /backend must be webgl2, webgpu or both/.test(err.message),
        )
        await assert.rejects(
            () => measureCatalogNoiseRange({ casesDoc: fakeDoc, ids: ['synth/noise'], backend: badBackend }),
            (err) => err instanceof Error && !(err instanceof TypeError) && /backend must be webgl2, webgpu or both/.test(err.message),
        )
    }
})

test('w25-noise-range rejects detached raw/percentile buffers, non-directory/missing readNoiseRangeCases paths, and NUL IDs in resolveActiveTolerances', () => {
    const detachedAb = new ArrayBuffer(16)
    structuredClone(detachedAb, { transfer: [detachedAb] })
    const detachU8 = () => {
        const view = new Uint8Array(16)
        structuredClone(view, { transfer: [view.buffer] })
        return view
    }
    const detachDv = () => {
        const ab = new ArrayBuffer(16)
        const dv = new DataView(ab)
        structuredClone(ab, { transfer: [ab] })
        return dv
    }
    const detachF32 = () => {
        const view = new Float32Array([0.1, 0.2, 0.3, 1.0])
        structuredClone(view, { transfer: [view.buffer] })
        return view
    }

    assert.throws(() => decodeRawTextureValues(detachedAb, 'rgba32f'), (err) => err instanceof TypeError && /detached/i.test(err.message))
    assert.throws(() => decodeRawTextureValues(detachU8(), 'rgba8'), (err) => err instanceof TypeError && /detached/i.test(err.message))
    assert.throws(() => decodeRawTextureValues(detachDv(), 'rgba32f'), (err) => err instanceof TypeError && /detached/i.test(err.message))
    assert.throws(() => percentile(detachF32(), 0.5), (err) => err instanceof TypeError && /detached/i.test(err.message))
    assert.throws(() => measureChannelPercentiles(detachF32()), (err) => err instanceof TypeError && /detached/i.test(err.message))

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-noise-range-root-'))
    const fileRoot = path.join(tmpRoot, 'not-a-dir')
    const missingRoot = path.join(tmpRoot, 'missing-dir')
    const emptyRepo = path.join(tmpRoot, 'empty-repo')
    try {
        fs.writeFileSync(fileRoot, 'not a dir\n')
        fs.mkdirSync(emptyRepo, { recursive: true })
        assert.throws(() => readNoiseRangeCases(fileRoot), /requires an existing repoRoot directory/)
        assert.throws(() => readNoiseRangeCases(missingRoot), /requires an existing repoRoot directory/)
        assert.throws(() => readNoiseRangeCases(emptyRepo), /must be a regular file/)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }

    assert.throws(() => resolveActiveTolerances('synth/noise\0bad', 'webgl2'), TypeError)
    assert.throws(() => resolveActiveTolerances('synth/noise', 'webgl2\0bad'), TypeError)
})
