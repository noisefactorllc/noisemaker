import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    classifyOrientation,
    generateAsymmetricCubeReference,
    generateAsymmetricReference,
    generateBlackReference,
    generateQuadrantReference,
    generateUvReference,
    imageFeatures,
    meanAbsDiffRgb,
} from '../../scripts/lib/w25-coordinates.mjs'
import {
    collectRequiredCatalogEffects,
    percentile,
    renderNoiseCaseDsl,
} from '../../scripts/lib/w25-noise-range.mjs'
import {
    isUniformAllowed,
    loadP3Cases,
    resolveLineRelease,
} from '../../scripts/lib/w25-p3.mjs'

test('w25-coordinates.mjs validates reference dimensions, classifyOrientation inputs, imageFeatures, and meanAbsDiffRgb', () => {
    for (const gen of [
        generateAsymmetricReference,
        generateAsymmetricCubeReference,
        generateUvReference,
        generateQuadrantReference,
        generateBlackReference,
    ]) {
        assert.throws(() => gen(0, 4), RangeError)
        assert.throws(() => gen(-4, 4), RangeError)
        assert.throws(() => gen(2.5, 4), RangeError)
        assert.throws(() => gen(Number.NaN, 4), RangeError)
    }

    assert.throws(() => classifyOrientation(null), TypeError)
    assert.throws(() => classifyOrientation({}), /authored|scores/i)
    assert.throws(() => classifyOrientation({ authored: 1 }), /orientation/i)
    assert.throws(() => classifyOrientation({ authored: Number.NaN, mirrorX: 0.1 }), /finite/i)
    assert.throws(() => classifyOrientation({ authored: 0.9, mirrorX: Number.NaN }), /finite/i)
    assert.throws(() => classifyOrientation({ authored: 0.9, mirrorX: 0.1 }, { margin: Number.NaN }), RangeError)
    assert.throws(() => classifyOrientation({ authored: 0.9, mirrorX: 0.1 }, { floor: -0.1 }), RangeError)

    assert.throws(() => imageFeatures(null), TypeError)
    assert.throws(() => imageFeatures({ width: 2, height: 2, data: new Uint8Array(4) }), /does not match/)

    const imgA = generateBlackReference(2, 2)
    const imgB = generateBlackReference(1, 2)
    assert.throws(() => meanAbsDiffRgb(null, imgA), TypeError)
    assert.throws(() => meanAbsDiffRgb(imgA, imgB), /mismatch|dimensions/i)
    assert.equal(meanAbsDiffRgb(imgA, imgA), 0)
})

test('w25-noise-range.mjs rejects NaN/non-finite elements in percentile and guards renderNoiseCaseDsl and collectRequiredCatalogEffects', () => {
    assert.throws(() => percentile([0, 0.5, Number.NaN, 1], 0.995), /Non-finite/)
    assert.throws(() => percentile([0, Number.POSITIVE_INFINITY, 1], 0.5), /Non-finite/)
    assert.throws(() => percentile(['bad', 1], 0.5), /Non-finite/)

    assert.throws(() => renderNoiseCaseDsl(null, { seed: 1, octaves: 1, ridges: false }), TypeError)
    assert.throws(() => renderNoiseCaseDsl({ dslTemplate: 'x' }, null), TypeError)

    assert.throws(() => collectRequiredCatalogEffects(null, {}), TypeError)
    assert.deepEqual(
        collectRequiredCatalogEffects(['toString'], { cases: {} }),
        ['toString']
    )
})

test('w25-p3.mjs validates resolveLineRelease options and deployment-meta version, guards isUniformAllowed symbols, and validates loadP3Cases JSON shapes', async () => {
    await assert.rejects(() => resolveLineRelease('1', { origin: '' }), TypeError)
    await assert.rejects(() => resolveLineRelease('1', { fetchImpl: null }), TypeError)
    await assert.rejects(
        () => resolveLineRelease('1', {
            origin: 'https://example.test',
            fetchImpl: async () => ({ ok: true, json: async () => ({ version: '../evil' }) }),
        }),
        /version|pragma/i
    )
    const resolved = await resolveLineRelease('1', {
        origin: 'https://example.test/',
        fetchImpl: async () => ({ ok: true, json: async () => ({ version: '1.5.9', git_hash: 'abc' }) }),
    })
    assert.equal(resolved.pinnedBaseUrl, 'https://example.test/1.5.9')

    const lookup = new Map([['case1::*', { id: 'case1' }]])
    assert.equal(isUniformAllowed({ uniformAllowedLookup: lookup }, Symbol('x')), false)
    assert.equal(isUniformAllowed({ uniformAllowedLookup: lookup }, 'case1', Symbol('b')), true)
    assert.equal(isUniformAllowed({ uniformAllowedLookup: lookup }, null), false)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-p3-guard-'))
    try {
        const p3Path = path.join(tmp, 'p3.json')
        fs.writeFileSync(p3Path, 'null\n')
        assert.throws(() => loadP3Cases(tmp, 'p3.json'), /object/i)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-p3.mjs loadP3Cases ignores inherited Object.prototype config, corpus, and case fields', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-p3-own-'))
    try {
        fs.writeFileSync(path.join(tmp, 'case.json'), JSON.stringify({
            dsl: 'search synth\nsolid().write(o0)\nrender(o0)',
            effects: ['synth/solid'],
        }))
        fs.writeFileSync(path.join(tmp, 'corpus.json'), JSON.stringify({
            cases: [{ id: 'parity/demo', case: 'case.json' }],
        }))
        fs.writeFileSync(path.join(tmp, 'migrated.json'), JSON.stringify({
            programs: [],
        }))
        fs.writeFileSync(path.join(tmp, 'p3.json'), JSON.stringify({
            corpusPath: 'corpus.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
        }))
        const protoProps = {
            pinnedCases: [{ id: 'evil', dsl: 'search synth\nsolid().write(o0)\nrender(o0)', pragmaVersion: '1' }],
            uniformAllowedIds: [{ id: 'parity/demo', reason: 'inherited' }],
            gamutCase: { id: 'evil-gamut' },
            acceptedDifferences: [{ id: 'parity/demo' }],
            feedbackCaptureFrames: { 'parity/demo': 999 },
            resolution: [999, 999],
            surface: 'o9',
        }
        const keys = Object.keys(protoProps)
        for (const k of keys) {
            Object.defineProperty(Object.prototype, k, {
                value: protoProps[k],
                configurable: true,
                writable: true,
            })
        }
        try {
            const loaded = loadP3Cases(tmp, 'p3.json')
            assert.deepEqual(loaded.pinnedCases, [])
            assert.deepEqual(loaded.uniformAllowedEntries, [])
            assert.equal(loaded.gamutCase, undefined)
            assert.equal(loaded.acceptedDifferences.size, 0)
            assert.deepEqual(loaded.corpusCases[0].resolution, [64, 64])
            assert.equal(loaded.corpusCases[0].surface, 'o0')
        } finally {
            for (const k of keys) delete Object.prototype[k]
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
