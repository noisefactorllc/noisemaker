import assert from 'node:assert/strict'
import test from 'node:test'

import {
    compareSimplexValues,
    parseArgs,
    runRegression,
} from '../../scripts/regress.js'
import {
    featureSimilarity,
    generateBlackReference,
    imageFeatures,
    orientationScores,
    remapOrientationScores,
} from '../../scripts/lib/w25-coordinates.mjs'
import {
    compareExactRgbaFrames,
    loadP3Cases,
    resolveLineRelease,
} from '../../scripts/lib/w25-p3.mjs'

test('regress.js rejects non-string CLI entries, string/DataView sample buffers, and array options', () => {
    assert.throws(() => parseArgs([123]), TypeError)
    assert.throws(() => compareSimplexValues('1234', [1, 2, 3, 4]), TypeError)
    assert.throws(() => compareSimplexValues(new DataView(new ArrayBuffer(4)), [1, 2, 3, 4]), TypeError)
    assert.throws(() => compareSimplexValues([1, 2, 3, 4], '1234'), TypeError)
    assert.throws(() => runRegression([]), TypeError)
    assert.throws(() => runRegression('bad'), TypeError)
})

test('regress.js guards sparse CLI/sample/shape arrays, BigInt buffers, Symbol/null-proto formatting, and null spawn results', () => {
    const sparseCli = new Array(1)
    Object.setPrototypeOf(sparseCli, Object.assign(Object.create(Array.prototype), { 0: '--help' }))
    assert.throws(() => parseArgs(sparseCli), TypeError)

    assert.throws(() => compareSimplexValues(new BigInt64Array(4), [0, 0, 0, 0]), TypeError)
    assert.throws(() => compareSimplexValues([0, 0, 0, 0], new BigUint64Array(4)), TypeError)

    const sparseSamples = new Array(2)
    sparseSamples[1] = 0
    Object.setPrototypeOf(sparseSamples, Object.assign(Object.create(Array.prototype), { 0: 0 }))
    assert.throws(() => compareSimplexValues(sparseSamples, [0, 0]), /Non-finite JS simplex sample at index 0/)
    assert.throws(() => compareSimplexValues([0, 0], sparseSamples), /Non-finite Python simplex sample at index 0/)

    const toxic = [Symbol('x'), Object.create(null), { toString() { throw new Error('boom') } }]
    for (const bad of toxic) {
        assert.throws(() => compareSimplexValues([0], [0], bad), /Invalid tolerance/)
        assert.throws(() => compareSimplexValues([bad], [0]), /Non-finite JS simplex sample at index 0/)
        assert.throws(() => compareSimplexValues([0], [bad]), /Non-finite Python simplex sample at index 0/)
        assert.throws(() => runRegression({ shape: [bad, 2] }), RangeError)
    }

    const sparseShape = new Array(2)
    sparseShape[1] = 2
    Object.setPrototypeOf(sparseShape, Object.assign(Object.create(Array.prototype), { 0: 2 }))
    assert.throws(() => runRegression({ shape: sparseShape }), RangeError)

    assert.throws(
        () => runRegression({ shape: [1, 1], spawn: () => null }),
        /Python simplex subprocess returned no result/,
    )
})

test('w25-coordinates rejects array images, string/DataView RGBA buffers, null feature sets, and non-function remapFn', () => {
    assert.throws(() => imageFeatures([]), TypeError)
    assert.throws(() => imageFeatures({ width: 1, height: 1, data: '1234' }), TypeError)
    assert.throws(() => imageFeatures({ width: 1, height: 1, data: new DataView(new ArrayBuffer(4)) }), TypeError)

    const img = generateBlackReference(2, 2)
    const feat = imageFeatures(img)
    assert.throws(() => featureSimilarity(null, feat), TypeError)
    assert.throws(() => featureSimilarity(feat, null), TypeError)
    assert.throws(() => orientationScores(null, img), TypeError)
    assert.throws(() => orientationScores(img, null), TypeError)
    assert.throws(() => remapOrientationScores(img, img, 'not-a-fn'), TypeError)
})

test('w25-p3 rejects string/DataView RGBA buffers, array options, and blank loadP3Cases paths', async () => {
    assert.throws(() => compareExactRgbaFrames('1234', new Uint8Array(4), { width: 1, height: 1 }), TypeError)
    assert.throws(
        () => compareExactRgbaFrames(new DataView(new ArrayBuffer(4)), new Uint8Array(4), { width: 1, height: 1 }),
        TypeError,
    )
    assert.throws(() => compareExactRgbaFrames(new Uint8Array(4), new Uint8Array(4), []), TypeError)

    await assert.rejects(() => resolveLineRelease('1', []), TypeError)
    assert.throws(() => loadP3Cases(''), TypeError)
    assert.throws(() => loadP3Cases(null), TypeError)
    assert.throws(() => loadP3Cases('/example/repo', ''), TypeError)
})
