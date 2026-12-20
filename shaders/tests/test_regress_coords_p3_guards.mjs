import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as regressMod from '../../scripts/regress.js'

const {
    compareSimplexValues,
    parseArgs,
    runRegression,
} = regressMod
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

test('regress.js safely handles throwing pyError.message getters, preserves own-message checks, and guards isDirectEntry argv1', () => {
    const throwingErr = new Error('hidden')
    Object.defineProperty(throwingErr, 'message', {
        get() { throw new Error('getter-boom') },
        configurable: true,
    })
    assert.throws(
        () => runRegression({ shape: [1, 1], spawn: () => ({ status: 3, error: throwingErr, stdout: '', stderr: '' }) }),
        (err) => err instanceof Error && err.exitCode === 3 && err.message !== 'getter-boom' && err.message.length > 0,
    )

    const throwingPlain = {
        get message() { throw new Error('plain-getter-boom') },
    }
    assert.throws(
        () => runRegression({ shape: [1, 1], spawn: () => ({ status: 4, error: throwingPlain, stdout: '', stderr: '' }) }),
        (err) => err instanceof Error && err.exitCode === 4 && err.message === '[object Object]',
    )

    const inheritedPlain = Object.create({ message: 'inherited-should-be-ignored' })
    assert.throws(
        () => runRegression({ shape: [1, 1], spawn: () => ({ status: 5, error: inheritedPlain, stdout: '', stderr: '' }) }),
        (err) => err instanceof Error && err.exitCode === 5 && !err.message.includes('inherited-should-be-ignored'),
    )

    assert.equal(typeof regressMod.isDirectEntry, 'function')
    const regressPath = fileURLToPath(new URL('../../scripts/regress.js', import.meta.url))
    assert.equal(regressMod.isDirectEntry(regressPath), true)
    assert.equal(regressMod.isDirectEntry(fileURLToPath(import.meta.url)), false)
    assert.equal(regressMod.isDirectEntry(''), false)
    assert.equal(regressMod.isDirectEntry(null), false)
    assert.equal(regressMod.isDirectEntry({}), false)
    assert.equal(regressMod.isDirectEntry(123), false)
})

test('regress.js validates dense string CLI args upfront and guards isDirectEntry NUL bytes', () => {
    assert.throws(() => parseArgs(['--unknown', 123]), TypeError)
    const sparse = ['--unknown', 'drop']
    delete sparse[1]
    assert.throws(() => parseArgs(sparse), TypeError)
    assert.throws(() => parseArgs(['--unknown']), /Unknown argument: --unknown/)

    assert.equal(regressMod.isDirectEntry('/tmp/regress\0.js'), false)
    assert.equal(regressMod.isDirectEntry(Buffer.from('scripts/regress.js')), false)
    assert.equal(regressMod.isDirectEntry(fileURLToPath(new URL('../../scripts/regress.js', import.meta.url))), true)
})
