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
