import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'

import {
    REPO_ROOT,
    buildCatalogCoordinatePlan,
    classifyOrientation,
    createMirrorMutationEffect,
    cropImage,
    evaluateCoordinateFailures,
    featureSimilarity,
    generateBlackReference,
    generateUvReference,
    meanAbsDiffRgb,
    orientationScores,
    readStatefulEffectIds,
    remapOrientationScores,
    remapPolar,
    resizeImage,
    transformImage,
    validateCoordinateExemptions,
    wrapOverrideForDefinition,
} from '../../scripts/lib/w25-coordinates.mjs'
import {
    changedEffectPathsSince,
    effectSharedShaderFiles,
    evaluateCheckResults,
    validateNoiseRangeTolerances,
    validateW25Ratchet,
    verifyAwaitingReplacement,
    verifyDependentAwaitingReplacement,
} from '../../scripts/lib/w25-waves.mjs'

test('w25-coordinates validates own param exemptions, wrap choices, and Symbol formatting', () => {
    const manifest = { 'synth/media': {} }
    assert.throws(
        () => validateCoordinateExemptions(manifest, {}, { 'synth/media': Object.create({ param: 'flip' }) }),
        /must name a parameter/,
    )
    assert.throws(
        () => validateCoordinateExemptions(manifest, {}, { 'synth/media': Object.assign([], { param: 'flip' }) }),
        /must name a parameter/,
    )

    assert.equal(
        wrapOverrideForDefinition(Object.create({ globals: { wrap: { choices: { mirror: 0, clamp: 1 } } } })),
        null,
    )
    assert.equal(
        wrapOverrideForDefinition({ globals: Object.create({ wrap: { choices: { mirror: 0, clamp: 1 } } }) }),
        null,
    )
    assert.equal(
        wrapOverrideForDefinition({ globals: { wrap: Object.create({ choices: { mirror: 0, clamp: 1 } }) } }),
        null,
    )
    assert.equal(
        wrapOverrideForDefinition({ globals: { wrap: { choices: Object.assign([], { mirror: 0, clamp: 1 }) } } }),
        null,
    )
    assert.throws(
        () => wrapOverrideForDefinition({
            namespace: Symbol('ns'),
            func: Symbol('fn'),
            globals: { wrap: { choices: { mirror: 0 } } },
        }),
        /neither clamp nor repeat/,
    )
})

test('w25-coordinates handles plain Array data in cropImage and guards sparse arrays, unsafe ints, and Symbols', () => {
    const arrImg = {
        width: 2,
        height: 2,
        data: [
            1, 2, 3, 4, 5, 6, 7, 8,
            9, 10, 11, 12, 13, 14, 15, 16,
        ],
    }
    const cropped = cropImage(arrImg, 1, 0, 2, 2)
    assert.equal(cropped.width, 1)
    assert.equal(cropped.height, 2)
    assert.deepEqual([...cropped.data], [5, 6, 7, 8, 13, 14, 15, 16])

    const sparseData = new Array(16).fill(0)
    delete sparseData[0]
    Object.setPrototypeOf(sparseData, Object.assign(Object.create(Array.prototype), { 0: 42 }))
    assert.throws(
        () => meanAbsDiffRgb(
            { width: 2, height: 2, data: sparseData },
            { width: 2, height: 2, data: new Uint8Array(16) },
        ),
        RangeError,
    )

    assert.throws(
        () => transformImage({ width: Number.MAX_SAFE_INTEGER + 1, height: 1, data: new Uint8Array(0) }, 'authored'),
        /invalid dimensions/,
    )
    assert.throws(() => generateBlackReference(Symbol('w'), 2), RangeError)
    assert.throws(() => generateUvReference(2, Symbol('h')), RangeError)
    assert.throws(
        () => transformImage({ width: Symbol('w'), height: 2, data: new Uint8Array(16) }, 'authored'),
        /invalid dimensions/,
    )
    const sqImg = generateBlackReference(2, 2)
    const rectImg = generateBlackReference(2, 1)
    assert.throws(() => transformImage(sqImg, Symbol('t')), /Unknown dihedral transform/)
    assert.throws(() => transformImage(rectImg, Symbol('t')), /requires a square image/)
    assert.throws(() => cropImage(sqImg, Symbol('x'), 0, 1, 1), /Invalid crop bounds/)
    assert.throws(() => resizeImage(sqImg, Symbol('w'), 1), /Invalid resize dimensions/)
    assert.throws(() => createMirrorMutationEffect(Symbol('axis')), /Unknown mirror axis/)
})

test('w25-coordinates guards feature objects, remap inputs, classifyOrientation options, plan args, and failure evaluation', async () => {
    const okFeat = {
        width: 2,
        height: 2,
        channels: [new Float32Array([0, 1, 2, 3])],
        edge: new Float32Array([0, 1, 2, 3]),
    }
    const inheritedFeat = Object.create(okFeat)
    assert.throws(() => featureSimilarity(inheritedFeat, okFeat), TypeError)
    assert.throws(() => featureSimilarity({ width: 2, height: 2, channels: [new Float32Array(4)], edge: null }, okFeat), TypeError)
    assert.throws(() => featureSimilarity({ width: 2, height: 2, channels: [null], edge: new Float32Array(4) }, okFeat), TypeError)

    assert.throws(() => orientationScores(inheritedFeat, okFeat), TypeError)
    assert.throws(() => orientationScores({ width: 2, height: 2, channels: 'bad' }, okFeat), TypeError)

    const sqImg = generateBlackReference(2, 2)
    assert.throws(() => remapPolar(null), TypeError)
    assert.throws(() => remapOrientationScores(null, sqImg, remapPolar), TypeError)
    assert.throws(() => remapOrientationScores(sqImg, null, remapPolar), TypeError)

    assert.equal(
        classifyOrientation({ authored: 0.4, mirrorX: 0.25 }, Object.create({ margin: 0.5, floor: 0.9 })),
        'upright',
    )
    assert.throws(() => classifyOrientation({ authored: 0.9, mirrorX: 0.1 }, { margin: null }), RangeError)
    assert.throws(() => classifyOrientation({ authored: 0.9, mirrorX: 0.1 }, { margin: Symbol('m') }), RangeError)
    assert.throws(() => classifyOrientation({ authored: 0.9, mirrorX: Symbol('s') }), /must be finite/)

    await assert.rejects(() => buildCatalogCoordinatePlan(''), TypeError)
    await assert.rejects(() => buildCatalogCoordinatePlan('/tmp/root\0bad'), /without NUL bytes/i)
    await assert.rejects(() => buildCatalogCoordinatePlan(REPO_ROOT, null), /plain object/i)
    await assert.rejects(() => buildCatalogCoordinatePlan(REPO_ROOT, []), /plain object/i)
    await assert.rejects(() => buildCatalogCoordinatePlan(REPO_ROOT, { size: 0 }), RangeError)

    assert.throws(() => evaluateCoordinateFailures([], REPO_ROOT, []), /waveFile must be a plain object or null/)
    assert.throws(() => evaluateCoordinateFailures([], REPO_ROOT, 123), /waveFile must be a plain object or null/)

    const inheritedWave = Object.create({ expectedFailures: { coordinates: ['filter/blur'] } })
    const evalRes = evaluateCoordinateFailures(['filter/blur'], REPO_ROOT, inheritedWave)
    assert.equal(evalRes.ok, false)
    assert.deepEqual(evalRes.unexpected, ['filter/blur'])
    assert.deepEqual(evalRes.expected, [])

    const sparseFailing = new Array(1)
    Object.setPrototypeOf(sparseFailing, Object.assign(Object.create(Array.prototype), { 0: 'filter/blur' }))
    assert.throws(() => evaluateCoordinateFailures(sparseFailing, REPO_ROOT, { expectedFailures: {} }), TypeError)
})

test('w25-coordinates guards null-proto/throwing formatVal, inherited image fields, BigInt buffers, sparse features/expectedFailures, and readStatefulEffectIds', () => {
    const nullProto = Object.create(null)
    const throwingObj = { toString() { throw new Error('boom') } }
    assert.throws(() => generateBlackReference(nullProto, 2), RangeError)
    assert.throws(() => generateBlackReference(throwingObj, 2), RangeError)
    assert.throws(() => createMirrorMutationEffect(nullProto), /Unknown mirror axis/)
    assert.throws(() => createMirrorMutationEffect(throwingObj), /Unknown mirror axis/)

    // BigInt typed arrays rejected in image and feature validators
    assert.throws(
        () => transformImage({ width: 1, height: 1, data: new BigInt64Array(4) }, 'authored'),
        TypeError,
    )
    assert.throws(
        () => transformImage({ width: 1, height: 1, data: new BigUint64Array(4) }, 'authored'),
        TypeError,
    )

    // Inherited width/height/data must be rejected by assertValidRgbaImage
    assert.throws(
        () => transformImage(Object.create({ width: 1, height: 1, data: new Uint8Array(4) }), 'authored'),
        TypeError,
    )
    assert.throws(
        () => transformImage(Object.assign(Object.create({ width: 1, height: 1 }), { data: new Uint8Array(4) }), 'authored'),
        /invalid dimensions/,
    )

    // Sparse JS arrays in featureSimilarity must reject holes even when Array.prototype[0] is polluted
    const sparseChannel = new Array(4)
    sparseChannel[1] = 1
    sparseChannel[2] = 2
    sparseChannel[3] = 3
    Object.setPrototypeOf(sparseChannel, Object.assign(Object.create(Array.prototype), { 0: 0 }))
    assert.throws(
        () => featureSimilarity(
            { width: 2, height: 2, channels: [sparseChannel], edge: new Float32Array([0, 1, 2, 3]) },
            { width: 2, height: 2, channels: [new Float32Array([0, 1, 2, 3])], edge: new Float32Array([0, 1, 2, 3]) },
        ),
        /Non-finite feature sample at index 0/,
    )

    // readStatefulEffectIds validates repoRoot
    assert.throws(() => readStatefulEffectIds(''), TypeError)
    assert.throws(() => readStatefulEffectIds('/tmp/root\0bad'), TypeError)
    assert.throws(() => readStatefulEffectIds(null), TypeError)

    // evaluateCoordinateFailures must not inherit sparse expectedFailures.coordinates holes
    const sparseExpected = new Array(1)
    Object.setPrototypeOf(sparseExpected, Object.assign(Object.create(Array.prototype), { 0: 'filter/blur' }))
    const res = evaluateCoordinateFailures(['filter/blur'], REPO_ROOT, { expectedFailures: { coordinates: sparseExpected } })
    assert.deepEqual(res.expected, [])
    assert.deepEqual(res.unexpected, ['filter/blur'])
})

test('w25-waves validates own properties, arrays, sparse lists, and Symbols in tolerance and check evaluators', () => {
    const prevTol = {
        'synth/noise': {
            webgl2: {
                r: { p005Spread: 0.1, p995Spread: 0.1 },
            },
        },
    }
    const inheritedOptProblems = validateNoiseRangeTolerances(
        {},
        prevTol,
        'boundary',
        Object.create({ activeScopeIds: new Set() }),
    )
    assert.ok(inheritedOptProblems.some((p) => /synth\/noise was removed/.test(p)))

    assert.throws(() => validateNoiseRangeTolerances({}, {}, 'boundary', { activeScopeIds: 123 }), TypeError)
    assert.throws(() => validateNoiseRangeTolerances({}, {}, 'boundary', { refByKey: 'bad' }), TypeError)

    const inheritedMetricProblems = validateNoiseRangeTolerances(
        { 'synth/noise': { webgl2: { r: Object.create({ p005Spread: 0.05, p995Spread: 0.05 }) } } },
        null,
    )
    assert.equal(inheritedMetricProblems.length, 2)

    const arrayMetricProblems = validateNoiseRangeTolerances(
        { 'synth/noise': { webgl2: { r: Object.assign([], { p005Spread: 0.05, p995Spread: 0.05 }) } } },
        null,
    )
    assert.equal(arrayMetricProblems.length, 2)

    const inheritedPrevProblems = validateNoiseRangeTolerances(
        { 'synth/noise': { webgl2: { r: { p005Spread: 0.5, p995Spread: 0.5 } } } },
        { 'synth/noise': { webgl2: { r: Object.create({ p005Spread: 0.01 }) } } },
    )
    assert.deepEqual(inheritedPrevProblems, [])

    const symLabelProblems = validateNoiseRangeTolerances({}, prevTol, Symbol('b'))
    assert.ok(symLabelProblems.some((p) => p.includes('Symbol(b)')))

    const inheritedExpectedProblems = evaluateCheckResults(
        Object.create({ expectedFailures: { loops: ['synth/noise'] } }),
        { loops: ['synth/noise'] },
    )
    assert.equal(inheritedExpectedProblems.length, 1)

    assert.deepEqual(evaluateCheckResults({ expectedFailures: {} }, [['synth/noise']]), [])

    const sparseExpected = new Array(1)
    Object.setPrototypeOf(sparseExpected, Object.assign(Object.create(Array.prototype), { 0: 'synth/noise' }))
    assert.equal(
        evaluateCheckResults({ expectedFailures: { loops: sparseExpected } }, { loops: ['synth/noise'] }).length,
        1,
    )

    const symFailProblems = evaluateCheckResults({ expectedFailures: {} }, { loops: [Symbol('bad')] })
    assert.ok(symFailProblems.some((p) => p.includes('Symbol(bad)')))
})

test('w25-waves guards ratchet, awaiting replacement, dependent replacement, changedEffectPathsSince, and effectSharedShaderFiles', async () => {
    await assert.rejects(
        () => validateW25Ratchet('/tmp/repo\0bad', { skipScopeCheck: true, skipGitCheck: true }),
        /without NUL bytes/i,
    )

    const missingRoot = path.join(os.tmpdir(), `w25-ratchet-missing-${process.pid}`)
    const inheritedRatchetOpts = Object.create({
        waveFile: { through: null, awaiting: [], expectedFailures: {} },
        skipScopeCheck: true,
        skipGitCheck: true,
    })
    const missingProblems = await validateW25Ratchet(missingRoot, inheritedRatchetOpts)
    assert.ok(missingProblems.some((p) => /missing or invalid/.test(p)))

    const arrayWaveProblems = await validateW25Ratchet('.', {
        waveFile: [],
        skipScopeCheck: true,
        skipGitCheck: true,
    })
    assert.ok(arrayWaveProblems.some((p) => /missing or invalid/.test(p)))

    const inheritedDoc = Object.create({ through: null, awaiting: [], expectedFailures: {} })
    const inheritedDocProblems = await validateW25Ratchet('.', {
        waveFile: inheritedDoc,
        skipScopeCheck: true,
        skipGitCheck: true,
    })
    assert.equal(inheritedDocProblems.length, 3)

    await assert.rejects(
        () => validateW25Ratchet('.', {
            waveFile: { through: null, awaiting: [], expectedFailures: {} },
            skipScopeCheck: true,
            skipGitCheck: false,
            mainRef: '--all',
        }),
        /Invalid git ref|flag prefix/i,
    )

    await assert.rejects(() => verifyAwaitingReplacement('/tmp/repo\0bad', 'synth/noise'), /without NUL bytes/i)
    await assert.rejects(() => verifyAwaitingReplacement('.', '', {}), TypeError)
    await assert.rejects(() => verifyAwaitingReplacement('.', 'synth/noise', null), /plain object/i)
    await assert.rejects(() => verifyAwaitingReplacement('.', 'synth/noise', []), /plain object/i)

    const inheritedAllowOpts = Object.assign(
        Object.create({ allowFinishedWave: true }),
        {
            waveFile: {
                through: 'A',
                waves: { A: ['synth/noise'] },
                awaiting: [],
                expectedFailures: {},
            },
            checkFailures: { loops: 'synth/noise' },
        },
    )
    const awaitingRes = await verifyAwaitingReplacement(missingRoot, 'synth/noise', inheritedAllowOpts)
    assert.equal(awaitingRes.ok, false)
    assert.ok(awaitingRes.errors.some((e) => /finished wave/.test(e)))
    assert.ok(!awaitingRes.errors.some((e) => /loops: synth\/noise failed/.test(e)))

    await assert.rejects(() => verifyDependentAwaitingReplacement('/tmp/repo\0bad', 'synth/noise', {}), /without NUL bytes/i)
    await assert.rejects(() => verifyDependentAwaitingReplacement('.', 'synth/noise', {}, null), /plain object/i)
    await assert.rejects(() => verifyDependentAwaitingReplacement('.', 'synth/noise', {}, []), /plain object/i)

    const depRes = await verifyDependentAwaitingReplacement(
        missingRoot,
        'synth/noise',
        Object.create({ effects: ['filter/blur'] }),
        { waveFile: { awaiting: ['filter/blur'] } },
    )
    assert.equal(depRes.ok, false)
    assert.deepEqual(depRes.awaitingDeps, [])
    assert.ok(depRes.errors.some((e) => /does not depend on any awaiting effect/.test(e)))

    assert.throws(() => changedEffectPathsSince('/tmp/repo\0bad', 'HEAD', 'synth/noise'), /without NUL bytes/i)
    assert.throws(() => changedEffectPathsSince('.', '--all', 'synth/noise'), /Invalid git ref|flag prefix/i)
    assert.throws(() => changedEffectPathsSince('.', 'HEAD', '../escape'), /effectId/i)

    assert.deepEqual(effectSharedShaderFiles('/tmp/repo\0bad', 'synth/noise'), [])
})
