import test from 'node:test'
import assert from 'node:assert/strict'

import {
    cropImage,
    featureSimilarity,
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
