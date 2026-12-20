import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    REPO_ROOT,
    buildCatalogCoordinatePlan,
    cropImage,
    evaluateCoordinateFailures,
    featureSimilarity,
    generateAsymmetricReference,
    generateBlackReference,
    generateUvReference,
    imageFeatures,
    meanAbsDiffRgb,
    orientationScores,
    readStatefulEffectIds,
    remapOrientationScores,
    remapPolar,
    resizeImage,
    transformImage,
    validateCoordinateExemptions,
} from '../../scripts/lib/w25-coordinates.mjs'

test('validateCoordinateExemptions rejects array manifest and null exemptions cleanly', () => {
    assert.throws(() => validateCoordinateExemptions([]), /manifest must be a plain object/)
    assert.throws(() => validateCoordinateExemptions({}, null), /exemptions must be a plain object/)
    assert.throws(() => validateCoordinateExemptions({}, {}, null), /paramExemptions must be a plain object/)
})

test('transformImage, cropImage, resizeImage, and featureSimilarity reject malformed bounds, truncated buffers, and NaN features', () => {
    const valid = { width: 2, height: 2, data: new Uint8Array(16) }

    assert.throws(() => transformImage({ width: 2, height: 2, data: new Uint8Array(4) }, 'authored'), /does not match/)
    assert.throws(() => transformImage({ width: 0, height: 2, data: new Uint8Array(0) }, 'authored'), /invalid dimensions/)

    assert.throws(() => cropImage(valid, -1, 0, 1, 1), /Invalid crop bounds/)
    assert.throws(() => cropImage(valid, 1, 0, 1, 1), /Invalid crop bounds/)
    assert.throws(() => cropImage(valid, 0, 0, 3, 2), /Invalid crop bounds/)

    assert.throws(() => resizeImage(valid, 0, 2), /Invalid resize dimensions/)
    assert.throws(() => resizeImage(valid, 2, -1), /Invalid resize dimensions/)

    const badFeat = {
        width: 2,
        height: 2,
        channels: [new Float32Array([Number.NaN, 0, 0, 0])],
        edge: new Float32Array(4),
    }
    const okFeat = {
        width: 2,
        height: 2,
        channels: [new Float32Array([0, 1, 2, 3])],
        edge: new Float32Array(4),
    }
    assert.throws(() => featureSimilarity(badFeat, okFeat), /Non-finite feature sample/)
})

test('buildCatalogCoordinatePlan reads portable catalog from repoRoot shaders/effects instead of live REPO_ROOT', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-coords-root-'))
    try {
        const effectsDir = path.join(tmpRoot, 'shaders/effects')
        const testsDir = path.join(tmpRoot, 'shaders/tests')
        fs.mkdirSync(effectsDir, { recursive: true })
        fs.mkdirSync(testsDir, { recursive: true })
        const requiredIds = [
            'filter/flipMirror',
            'filter/lensFlare',
            'filter/tile',
            'mixer/split',
            'synth/media',
        ]
        const manifest = Object.fromEntries(requiredIds.map((id) => [id, {}]))
        fs.writeFileSync(path.join(effectsDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
        fs.writeFileSync(
            path.join(testsDir, 'test_simulation_reproducibility_render.mjs'),
            'const STATEFUL = Object.freeze([])\n',
        )

        // Empty tmpRoot/shaders/effects must fail rather than silently falling back to live REPO_ROOT.
        await assert.rejects(
            () => buildCatalogCoordinatePlan(tmpRoot),
            /Parameter coordinate exemption synth\/media\.flip is missing from its definition/,
        )

        // Populating tmpRoot/shaders/effects with only those effects builds a self-contained plan.
        const copiedIds = [...requiredIds, 'synth/solid']
        for (const id of copiedIds) {
            const dst = path.join(effectsDir, id)
            fs.mkdirSync(path.dirname(dst), { recursive: true })
            fs.cpSync(path.join(REPO_ROOT, 'shaders/effects', id), dst, { recursive: true })
        }
        manifest['synth/solid'] = {}
        fs.writeFileSync(path.join(effectsDir, 'manifest.json'), JSON.stringify(manifest, null, 2))

        const plan = await buildCatalogCoordinatePlan(tmpRoot)
        assert.deepEqual(plan.allIds, [...copiedIds].sort())
        const solidCase = plan.cases.find((c) => c.id === 'synth/solid')
        assert.equal(solidCase?.kind, 'agree')
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('orientationScores rejects feature plane length mismatches and dimension overflow', () => {
    const validFeat = {
        width: 2,
        height: 2,
        channels: [new Float32Array([0, 1, 2, 3])],
        edge: new Float32Array([0, 1, 2, 3]),
    }
    const shortChannel = {
        width: 2,
        height: 2,
        channels: [new Float32Array([0, 1])],
        edge: new Float32Array([0, 1, 2, 3]),
    }
    const longChannel = {
        width: 2,
        height: 2,
        channels: [new Float32Array([0, 1, 2, 3, 4, 5])],
        edge: new Float32Array([0, 1, 2, 3]),
    }
    const shortEdge = {
        width: 2,
        height: 2,
        channels: [new Float32Array([0, 1, 2, 3])],
        edge: new Float32Array([0, 1]),
    }
    const overflowFeat = {
        width: 1e9,
        height: 1e9,
        channels: [new Float32Array(1)],
        edge: new Float32Array(1),
    }

    assert.throws(() => orientationScores(shortChannel, shortChannel), /observed channel 0 length 2 does not match 2x2/)
    assert.throws(() => orientationScores(longChannel, longChannel), /observed channel 0 length 6 does not match 2x2/)
    assert.throws(() => orientationScores(shortEdge, shortEdge), /observed edge length 2 does not match 2x2/)
    assert.throws(() => orientationScores(validFeat, shortEdge), /reference edge length 2 does not match 2x2/)
    assert.throws(
        () => orientationScores(overflowFeat, overflowFeat),
        { name: 'RangeError', message: /overflow safe integer length/ },
    )
})

test('remapOrientationScores validates observed dimensions, plane lengths, and remap output dimensions', () => {
    const img2x4 = generateAsymmetricReference(2, 4)
    const img4x2 = generateAsymmetricReference(4, 2)
    const ref4x4 = generateAsymmetricReference(4, 4)

    // Transposed same-area images must not silently compare as matching dimensions.
    assert.throws(
        () => remapOrientationScores(img2x4, img4x2, (src) => src),
        /Image size mismatch: observed 2x4 vs reference 4x2/,
    )

    // Precomputed feature objects require own positive safe-integer dimensions and matching plane lengths.
    const noDimsFeat = {
        channels: [new Float32Array(16)],
        edge: new Float32Array(16),
    }
    const inheritedDimsFeat = Object.assign(
        Object.create({ width: 4, height: 4 }),
        { channels: [new Float32Array(16)], edge: new Float32Array(16) },
    )
    const badPlaneFeat = {
        width: 4,
        height: 4,
        channels: [new Float32Array(4)],
        edge: new Float32Array(16),
    }
    assert.throws(
        () => remapOrientationScores(noDimsFeat, ref4x4, (src) => src),
        TypeError,
    )
    assert.throws(
        () => remapOrientationScores(inheritedDimsFeat, ref4x4, (src) => src),
        TypeError,
    )
    assert.throws(
        () => remapOrientationScores(badPlaneFeat, ref4x4, (src) => src),
        /observed channel 0 length 4 does not match 4x4/,
    )

    // A remap callback returning a transposed same-area image must fail closed.
    assert.throws(
        () => remapOrientationScores(img4x2, img4x2, () => img2x4),
        /Remap output size mismatch for authored: expected 4x2, got 2x4/,
    )
})

test('w25-coordinates rejects detached buffers, overflowing RGBA dimensions, and directory-named or file-backed repo paths', async () => {
    const valid = { width: 2, height: 2, data: new Uint8Array(16) }

    // Detached RGBA data buffer rejected with TypeError
    const detachedImgBuf = new ArrayBuffer(16)
    const detachedImgView = new Uint8Array(detachedImgBuf)
    structuredClone(detachedImgBuf, { transfer: [detachedImgBuf] })
    assert.throws(() => transformImage({ width: 2, height: 2, data: detachedImgView }, 'authored'), TypeError)

    // Detached feature channel / edge buffers rejected with TypeError
    const detachedFeatBuf = new ArrayBuffer(16)
    const detachedFeatView = new Float32Array(detachedFeatBuf)
    structuredClone(detachedFeatBuf, { transfer: [detachedFeatBuf] })
    const okFeat = { width: 2, height: 2, channels: [new Float32Array(4)], edge: new Float32Array(4) }
    assert.throws(
        () => featureSimilarity({ width: 2, height: 2, channels: [detachedFeatView], edge: new Float32Array(4) }, okFeat),
        TypeError,
    )
    assert.throws(
        () => featureSimilarity({ width: 2, height: 2, channels: [new Float32Array(4)], edge: detachedFeatView }, okFeat),
        TypeError,
    )

    // Overflowing RGBA dimensions rejected upfront before TypedArray allocation
    assert.throws(() => generateUvReference(1e9, 1e9), RangeError)
    assert.throws(() => generateBlackReference(1e9, 1e9), RangeError)
    assert.throws(() => resizeImage(valid, 1e9, 1e9), /Invalid resize dimensions/)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-coords-types-'))
    try {
        const fileRoot = path.join(tmp, 'file-root')
        fs.writeFileSync(fileRoot, 'not a dir\n')
        assert.throws(() => readStatefulEffectIds(fileRoot), /existing directory/)
        await assert.rejects(() => buildCatalogCoordinatePlan(fileRoot), /existing directory/)

        const repoDir = path.join(tmp, 'repo')
        fs.mkdirSync(path.join(repoDir, 'shaders', 'tests', 'test_simulation_reproducibility_render.mjs'), { recursive: true })
        fs.mkdirSync(path.join(repoDir, 'shaders', 'effects', 'manifest.json'), { recursive: true })
        assert.throws(() => readStatefulEffectIds(repoDir), /Missing or invalid reproducibility test file/)
        await assert.rejects(() => buildCatalogCoordinatePlan(repoDir), /Missing or invalid manifest file/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-coordinates rejects blank/NUL paramExemptions, non-finite RGBA array/float samples across image ops, and NUL/missing-root failure evaluations', () => {
    const manifest = { 'synth/media': {} }
    assert.throws(
        () => validateCoordinateExemptions(manifest, {}, { 'synth/media': { param: '   ' } }),
        /must name a parameter/,
    )
    assert.throws(
        () => validateCoordinateExemptions(manifest, {}, { 'synth/media': { param: 'flip\0bad' } }),
        /must name a parameter/,
    )

    const valid1x1 = { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }
    const badBuffers = [
        [Number.NaN, 0, 0, 255],
        [0, 0, 0, Number.POSITIVE_INFINITY],
        ['1', 0, 0, 255],
        new Float32Array([Number.NaN, 0, 0, 255]),
        new Float32Array([0, 0, 0, Number.NEGATIVE_INFINITY]),
        new Float64Array([Number.POSITIVE_INFINITY, 0, 0, 255]),
    ]
    if (typeof globalThis.Float16Array === 'function') {
        badBuffers.push(new globalThis.Float16Array([Number.NaN, 0, 0, 255]))
    }
    for (const data of badBuffers) {
        const badImg = { width: 1, height: 1, data }
        assert.throws(() => transformImage(badImg, 'authored'), RangeError)
        assert.throws(() => cropImage(badImg, 0, 0, 1, 1), RangeError)
        assert.throws(() => resizeImage(badImg, 1, 1), RangeError)
        assert.throws(() => imageFeatures(badImg), RangeError)
        assert.throws(() => remapPolar(badImg), RangeError)
        assert.throws(() => meanAbsDiffRgb(badImg, valid1x1), RangeError)
        assert.throws(() => meanAbsDiffRgb(valid1x1, badImg), RangeError)
    }

    assert.throws(() => evaluateCoordinateFailures(['filter/blur\0bad'], REPO_ROOT, { expectedFailures: {} }), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-coords-eval-'))
    try {
        const fileRoot = path.join(tmp, 'file-root')
        const missingRoot = path.join(tmp, 'missing-root')
        const emptyDir = path.join(tmp, 'empty-dir')
        fs.writeFileSync(fileRoot, 'not a dir\n')
        fs.mkdirSync(emptyDir)

        assert.throws(() => evaluateCoordinateFailures([], fileRoot), /existing repoRoot directory/)
        assert.throws(() => evaluateCoordinateFailures([], missingRoot), /existing repoRoot directory/)
        assert.equal(evaluateCoordinateFailures([], emptyDir).ok, true)
        assert.equal(evaluateCoordinateFailures([], fileRoot, { expectedFailures: {} }).ok, true)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
