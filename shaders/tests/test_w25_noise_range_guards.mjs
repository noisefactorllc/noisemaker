import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'

import {
    REPO_ROOT,
    collectRequiredCatalogEffects,
    computeReferenceTolerance,
    decodeFloat16,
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
    setUpNoiseRangePage,
} from '../../scripts/lib/w25-noise-range.mjs'
import { acquireServer, releaseServer } from '../../vendor/shade-mcp/harness/index.js'

test('noise range basePath resolves prepared effect runtime imports on the harness server', async () => {
    const baseUrl = await acquireServer(0, REPO_ROOT, path.join(REPO_ROOT, 'shaders/effects'))
    let seenBasePath = null
    const hooks = registerHooks({
        resolve(specifier, context, next) {
            if (specifier === baseUrl + '/shaders/src/index.js') {
                return { url: 'test:noise-range', shortCircuit: true }
            }
            return next(specifier, context)
        },
        load(url, context, next) {
            if (url === 'test:noise-range') return {
                format: 'module', shortCircuit: true,
                source: `export class CanvasRenderer {
                    constructor({ basePath }) {
                        this.basePath = basePath
                        this.manifest = basePath + '/effects/manifest.json'
                    }
                    loadManifest() { return {} }
                }`
            }
            return next(url, context)
        }
    })
    const saved = [globalThis.window, globalThis.document]
    try {
        globalThis.window = {}
        globalThis.document = { querySelector: () => ({}) }
        await setUpNoiseRangePage({ baseUrl, backend: 'webgpu', width: 1, height: 1 })
        seenBasePath = window.w25NoiseRange.r.basePath
        assert.equal(seenBasePath, `${baseUrl}/shaders`)
        assert.equal(window.w25NoiseRange.r.manifest, `${baseUrl}/shaders/effects/manifest.json`)

        // Prepared effect modules import '../../../src/runtime/effect.js' relative to
        // `${basePath}/effects/<namespace>/<name>/definition.js`. Verify the live harness
        // server serves that resolved runtime module (200) and rejects the unprefixed mount (404).
        const resolvedRuntime = new URL('../../../src/runtime/effect.js', `${seenBasePath}/effects/synth/noise/definition.js`).href
        assert.equal(resolvedRuntime, `${baseUrl}/shaders/src/runtime/effect.js`)
        const okRes = await fetch(resolvedRuntime)
        assert.equal(okRes.status, 200)
        const okBody = await okRes.text()
        assert.match(okBody, /\bclass Effect\b/)

        const unprefixedRes = await fetch(new URL('../../../src/runtime/effect.js', `${baseUrl}/effects/synth/noise/definition.js`).href)
        assert.equal(unprefixedRes.status, 404)
    } finally {
        hooks.deregister()
        for (const [i, key] of ['window', 'document'].entries()) {
            if (saved[i] === undefined) delete globalThis[key]
            else globalThis[key] = saved[i]
        }
        await releaseServer()
    }
})

test('noise templates count write and read steps across chains and ignore comments and strings', () => {
    const dslTemplate = [
        'search synth, // generators',
        '  filter // transforms',
        '// bad().write(o0)',
        'noise(seed: {seed}, label: "x).fake(").write(o0)',
        'read(o0)',
        '  .blur(radius: {octaves})',
        '  .write(o1)',
        'render(o1)',
    ].join('\n')
    assert.deepEqual(parseStepPlaceholderBindings(dslTemplate), [
        { stepKey: 'step_0', paramName: 'seed', placeholder: 'seed' },
        { stepKey: 'step_3', paramName: 'radius', placeholder: 'octaves' },
    ])
    const cases = { 'synth/noise': { dslTemplate } }
    assert.deepEqual(collectRequiredCatalogEffects(['synth/noise'], { cases }),
        ['filter/blur', 'filter/noise', 'synth/blur', 'synth/noise'])
})

test('noise templates reject missing substitutions and invalid binary16 inputs', () => {
    assert.throws(() => renderNoiseCaseDsl({ dslTemplate: '{seed}' }, {}), /seed/)
    assert.equal(renderNoiseCaseDsl({ dslTemplate: '{ridges}' }, { ridges: false }), 'false')
    assert.throws(() => encodeFloat16('1'), TypeError)
    for (const value of [-1, 65536, NaN, 1.1, '1']) assert.throws(() => decodeFloat16(value))
    for (const value of [NaN, Infinity, -Infinity, -0, 1]) {
        assert.ok(Object.is(decodeFloat16(encodeFloat16(value)), value))
    }
})

test('encodeFloat16 rounds normal and subnormal ties to even', () => {
    const midpoint = 1 + 2 ** -11
    assert.equal(encodeFloat16(midpoint), 0x3c00)
    assert.equal(encodeFloat16(midpoint + Number.EPSILON), 0x3c01)
    assert.equal(encodeFloat16(1 + 3 * 2 ** -11), 0x3c02)
    assert.equal(encodeFloat16(-(2 ** -25)), 0x8000)
    assert.equal(encodeFloat16(3 * 2 ** -25), 0x0002)
})

test('noise bindings count calls, ignoring qualifiers, comments and quoted text', () => {
    const dsl = [
        'search synth',
        '// noise(seed: {seed}).write(o0)',
        'synth.noise(seed: {seed}, label: "a).write(o7)").filter.blur(amount: {ridges}).write(o0)',
        'render(o0)'
    ].join('\n')
    assert.deepEqual(parseStepPlaceholderBindings(dsl), [
        { stepKey: 'step_0', paramName: 'seed', placeholder: 'seed' },
        { stepKey: 'step_1', paramName: 'amount', placeholder: 'ridges' }
    ])
    assert.deepEqual(parseStepPlaceholderBindings('synth.noise(seed: {seed}).write(o0)'), [
        { stepKey: 'step_0', paramName: 'seed', placeholder: 'seed' }
    ])
})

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

test('reference means stay finite when summing large finite seed measurements', () => {
    const r = { p005: 1e308, p995: Number.MAX_VALUE }
    const { reference, tolerances } = computeReferenceTolerance([{ r }, { r }, { r }], ['r'])
    assert.deepEqual(reference.r, r)
    assert.deepEqual(tolerances.r, { p005Spread: 0, p995Spread: 0 })
})

test('reference tolerances reject unrepresentable seed spreads', () => {
    const samples = [-1e308, 1e308].map(value => ({ r: { p005: value, p995: value } }))
    assert.throws(() => computeReferenceTolerance(samples, ['r']), /non-finite.*spread/i)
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

test('w25-noise-range guards computeReferenceTolerance empty/proto channels and upfront measure* options, doc config, and shared session', async () => {
    const withProtoAsync = async (key, value, fn) => {
        Object.defineProperty(Object.prototype, key, { value, configurable: true, writable: true })
        try {
            return await fn()
        } finally {
            delete Object.prototype[key]
        }
    }

    assert.throws(
        () => computeReferenceTolerance([{ r: { p005: 0.1, p995: 0.9 } }], []),
        RangeError,
    )
    const protoSeed = JSON.parse('{"__proto__":{"p005":0.1,"p995":0.9}}')
    const protoTol = computeReferenceTolerance([protoSeed], ['__proto__'])
    assert.equal(Object.hasOwn(protoTol.reference, '__proto__'), true)
    assert.equal(Object.hasOwn(protoTol.tolerances, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(protoTol.reference), Object.prototype)
    assert.equal(Object.getPrototypeOf(protoTol.tolerances), Object.prototype)

    const baseDoc = {
        resolution: [8, 8],
        time: 0,
        seeds: [1],
        channels: ['r'],
        percentiles: { low: 0.005, high: 0.995 },
        cases: {
            'synth/noise': {
                octaves: [1],
                ridges: [false],
                measureTarget: 'o0',
                dslTemplate: 'search synth\nnoise(seed: {seed}, octaves: {octaves}, ridges: {ridges}).write(o0)\nrender(o0)',
            },
        },
    }

    // measureEffectNoiseRange upfront option validation
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, repoRoot: 123 }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, repoRoot: '' }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, repoRoot: 'bad\0root' }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: [] }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: 'bad' }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, dslBuilder: 'bad' }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, packageOverrides: {} }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, packageOverrides: [null] }), TypeError)
    const sparseOverrides = new Array(1)
    await assert.rejects(
        () => withProtoAsync(0, { func: 'polluted' }, () => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, packageOverrides: sparseOverrides })),
        TypeError,
    )
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, shared: [] }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, shared: 'bad' }), TypeError)
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, cases: { 'synth/noise': 'bad' } } }),
        TypeError,
    )

    // casesDoc.resolution guards (type, length, sparse holes, bounds, RGBA byte overflow)
    for (const badRes of [null, '8x8', [8], [8, 8, 8]]) {
        await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, resolution: badRes } }), TypeError)
        await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: { ...baseDoc, resolution: badRes }, ids: ['synth/noise'] }), TypeError)
    }
    const sparseRes0 = new Array(2)
    sparseRes0[1] = 8
    const sparseRes1 = new Array(2)
    sparseRes1[0] = 8
    await assert.rejects(
        () => withProtoAsync(0, 8, () => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, resolution: sparseRes0 } })),
        TypeError,
    )
    await assert.rejects(
        () => withProtoAsync(1, 8, () => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, resolution: sparseRes1 } })),
        TypeError,
    )
    const maxSafeWidth = Math.floor(Number.MAX_SAFE_INTEGER / 4) + 1
    for (const badRange of [[0, 8], [8, -1], [1.5, 8], [8, Number.NaN], [maxSafeWidth, 1], [67108864, 67108864]]) {
        await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, resolution: badRange } }), RangeError)
        await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: { ...baseDoc, resolution: badRange }, ids: ['synth/noise'] }), RangeError)
    }

    // casesDoc time, seeds, channels, percentiles, octaves, ridges, measureTarget
    for (const badTime of ['0', Number.NaN, Infinity]) {
        await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, time: badTime } }), TypeError)
    }
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, seeds: null } }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, seeds: [] } }), TypeError)
    const sparseSeeds = new Array(1)
    await assert.rejects(
        () => withProtoAsync(0, 1, () => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, seeds: sparseSeeds } })),
        TypeError,
    )

    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, channels: [] } }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, channels: ['z'] } }), /unknown channel/i)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, channels: ['toString'] } }), /unknown channel/i)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, channels: [Symbol('c')] } }), /unknown channel/i)

    for (const badPct of [
        null,
        { low: '0.1', high: 0.9 },
        { low: 0.1, high: '0.9' },
        { low: -0.1, high: 0.9 },
        { low: 0.9, high: 0.1 },
        { low: 0.1, high: 1.5 },
        { low: Number.NaN, high: 0.9 },
    ]) {
        await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: { ...baseDoc, percentiles: badPct } }), RangeError)
    }

    const withCaseField = (patch) => ({
        ...baseDoc,
        cases: { 'synth/noise': { ...baseDoc.cases['synth/noise'], ...patch } },
    })
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: withCaseField({ octaves: [] }) }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: withCaseField({ octaves: 'bad' }) }), TypeError)
    const sparseOctaves = new Array(1)
    await assert.rejects(
        () => withProtoAsync(0, 1, () => measureEffectNoiseRange('synth/noise', { casesDoc: withCaseField({ octaves: sparseOctaves }) })),
        TypeError,
    )
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: withCaseField({ ridges: [] }) }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: withCaseField({ ridges: 'bad' }) }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: withCaseField({ measureTarget: 123 }) }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: withCaseField({ measureTarget: '' }) }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, measureTargetOverride: '' }), TypeError)
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, measureTargetOverride: 'o0\0bad' }), TypeError)

    // shared session & pages validation + Object.prototype isolation
    await assert.rejects(() => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, backend: 'webgl2', shared: { pages: [] } }), TypeError)
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, backend: 'webgl2', shared: { pages: { webgl2: 'bad' } } }),
        TypeError,
    )
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, backend: 'webgl2', shared: { pages: { webgl2: { evaluate() {} } } } }),
        TypeError,
    )
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, backend: 'webgl2', shared: { pages: { webgl2: { failIfErrors() {} } } } }),
        TypeError,
    )
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, backend: 'webgl2', shared: {} }),
        TypeError,
    )
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, backend: 'webgl2', shared: { baseUrl: '   ', browser: { newPage() {} } } }),
        TypeError,
    )
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, backend: 'webgl2', shared: { baseUrl: 'http://127.0.0.1:1\0', browser: { newPage() {} } } }),
        TypeError,
    )
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, backend: 'webgl2', shared: { baseUrl: 'http://127.0.0.1:1', browser: null } }),
        TypeError,
    )
    await assert.rejects(
        () => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, backend: 'webgl2', shared: { baseUrl: 'http://127.0.0.1:1', browser: {} } }),
        TypeError,
    )
    await assert.rejects(
        () => withProtoAsync('webgl2', { evaluate: async () => ({}), failIfErrors() {} }, () =>
            measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, backend: 'webgl2', shared: { pages: {} } }),
        ),
        TypeError,
    )

    // Non-directory repoRoot fails upfront before server/session startup
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-noise-range-measure-'))
    try {
        const notADir = path.join(tmpRoot, 'not-a-dir')
        fs.writeFileSync(notADir, 'file\n')
        await assert.rejects(
            () => measureEffectNoiseRange('synth/noise', { casesDoc: baseDoc, repoRoot: notADir }),
            /requires an existing repoRoot directory/,
        )
        await assert.rejects(
            () => measureCatalogNoiseRange({ casesDoc: baseDoc, ids: ['synth/noise'], repoRoot: notADir }),
            /requires an existing repoRoot directory/,
        )
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }

    // measureCatalogNoiseRange upfront option validation
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: baseDoc, repoRoot: 123 }), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: baseDoc, repoRoot: '' }), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: baseDoc, repoRoot: 'bad\0root' }), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: [] }), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: baseDoc, recordedTolerancesMap: [] }), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: baseDoc, log: 'bad' }), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: baseDoc, log: null }), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: baseDoc, ids: 'synth/noise' }), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: baseDoc, ids: [123] }), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: baseDoc, ids: [''] }), TypeError)
    await assert.rejects(() => measureCatalogNoiseRange({ casesDoc: baseDoc, ids: ['synth/noise\0bad'] }), TypeError)
    const sparseIds = new Array(1)
    await assert.rejects(
        () => withProtoAsync(0, 'synth/noise', () => measureCatalogNoiseRange({ casesDoc: baseDoc, ids: sparseIds })),
        TypeError,
    )

    // Positive in-process verification with a shared mock page context (no live browser launched)
    const seenArgs = []
    const mockPage = {
        async evaluate(_fn, arg) {
            seenArgs.push(arg)
            if (arg.packageOverrides) return
            return {
                sampleMeta: { width: 8, height: 8, format: 'rgba32f' },
                results: [{ seed: 1, octaves: 1, ridges: false, percentiles: { r: { p005: 0.1, p995: 0.9, span: 0.8 } } }],
            }
        },
        failIfErrors() {},
    }
    const res = await measureEffectNoiseRange('synth/noise', {
        casesDoc: baseDoc,
        backend: 'webgl2',
        packageOverrides: [{ func: 'demoProbe' }],
        shared: { pages: { webgl2: mockPage } },
    })
    assert.equal(res.passed, true)
    assert.equal(res.measureTarget, 'o0')
    assert.equal(res.backends.length, 1)
    assert.equal(seenArgs.length, 2)
    assert.deepEqual(seenArgs[0].packageOverrides, [{ func: 'demoProbe' }])
    assert.equal(seenArgs[1].low, 0.005)
    assert.equal(seenArgs[1].high, 0.995)
})

test('collectRequiredCatalogEffects preserves keyword namespace names such as render in search and qualified calls', () => {
    const searchDoc = {
        cases: {
            'synth3d/noise3d': {
                dslTemplate: 'search synth3d, render\nmigration 12\nnoise3d(volumeSize: x32, seed: {seed}, octaves: {octaves}, ridges: {ridges}).render3d().write(o0)\nrender(o0)',
            },
        },
    }
    const fromSearch = collectRequiredCatalogEffects(['synth3d/noise3d'], searchDoc)
    assert.ok(fromSearch.includes('render/render3d'), 'search synth3d, render must include render/render3d')
    assert.ok(fromSearch.includes('synth3d/noise3d'), 'search synth3d, render must include synth3d/noise3d')

    const qualifiedDoc = {
        cases: {
            'synth3d/noise3d': {
                dslTemplate: 'search synth3d\nmigration 12\nnoise3d(volumeSize: x32, seed: {seed}, octaves: {octaves}, ridges: {ridges}).render.render3d().write(o0)\nrender(o0)',
            },
        },
    }
    const fromQualified = collectRequiredCatalogEffects(['synth3d/noise3d'], qualifiedDoc)
    assert.ok(fromQualified.includes('render/render3d'), 'qualified render.render3d() must include render/render3d')

    // Statement-only keywords excluded by parser.js (let, search, subchain) and non-namespace tokens must not be treated as namespaces
    const invalidSearchDoc = {
        cases: {
            'synth3d/noise3d': {
                dslTemplate: 'search synth3d, let, search, subchain, 42\nmigration 12\nnoise3d(volumeSize: x32, seed: {seed}, octaves: {octaves}, ridges: {ridges}).render3d().write(o0)\nrender(o0)',
            },
        },
    }
    const fromInvalidSearch = collectRequiredCatalogEffects(['synth3d/noise3d'], invalidSearchDoc)
    assert.ok(!fromInvalidSearch.some((id) => /^(let|search|subchain|42)\//.test(id)), 'excluded keywords and literals must not be collected as namespaces')

    const invalidQualifiedDoc = {
        cases: {
            'synth3d/noise3d': {
                dslTemplate: 'search synth3d\nmigration 12\nnoise3d(volumeSize: x32, seed: {seed}, octaves: {octaves}, ridges: {ridges}).let.render3d().subchain.foo().write(o0)\nrender(o0)',
            },
        },
    }
    const fromInvalidQualified = collectRequiredCatalogEffects(['synth3d/noise3d'], invalidQualifiedDoc)
    assert.ok(!fromInvalidQualified.includes('let/render3d'), 'excluded keyword let must not qualify a call')
    assert.ok(!fromInvalidQualified.includes('subchain/foo'), 'excluded keyword subchain must not qualify a call')
})
