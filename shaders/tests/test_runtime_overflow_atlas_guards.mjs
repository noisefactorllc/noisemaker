import assert from 'node:assert/strict'
import test from 'node:test'

import { ValueMask } from '../../js/noisemaker/constants.js'
import { evaluate } from '../../js/noisemaker/dsl/evaluator.js'
import { tokenize } from '../../js/noisemaker/dsl/tokenizer.js'
import { maskValues } from '../../js/noisemaker/masks.js'
import { oklabToRgb, rgbToOklab } from '../../js/noisemaker/oklab.js'
import { circular, pointCloud, rand, spiral, squareGrid } from '../../js/noisemaker/points.js'
import { Tensor } from '../../js/noisemaker/tensor.js'
import { fromSRGB, shuffle, toSRGB } from '../../js/noisemaker/util.js'

test('dsl tokenizer and evaluator reject overflowing numeric literals and malformed ObjectExpr properties', () => {
    assert.throws(() => tokenize('9'.repeat(400)), /Number literal out of range/)
    assert.throws(() => tokenize('1' + '0'.repeat(309)), /Number literal out of range/)

    const okTokens = tokenize('0.5 12345')
    assert.equal(okTokens.length, 2)
    assert.equal(okTokens[0].value, 0.5)
    assert.equal(okTokens[1].value, 12345)

    assert.throws(
        () => evaluate({ type: 'Program', body: { type: 'ObjectExpr', properties: [null] } }),
        /Invalid ObjectExpr property/
    )
    assert.throws(
        () => evaluate({
            type: 'Program',
            body: {
                type: 'ObjectExpr',
                properties: [{ key: 123, value: { type: 'NumberLiteral', value: 1 } }],
            },
        }),
        /Invalid ObjectExpr property/
    )
    assert.deepEqual(
        evaluate({
            type: 'Program',
            body: {
                type: 'ObjectExpr',
                properties: [{ key: 'a', value: { type: 'NumberLiteral', value: 2 } }],
            },
        }),
        { a: 2 }
    )
})

test('util.js and oklab.js reject invalid shuffle lengths, 4D shapes, and handle oversized read buffers cleanly', () => {
    assert.throws(() => shuffle({ length: Number.POSITIVE_INFINITY }), RangeError)
    assert.throws(() => shuffle({ length: Number.NaN }), RangeError)
    assert.throws(() => shuffle({ length: -1 }), RangeError)
    assert.throws(() => shuffle({ length: 2.5 }), RangeError)
    assert.equal(shuffle(null), null)
    assert.equal(shuffle('abc'), 'abc')
    assert.deepEqual(shuffle({ length: 0 }), { length: 0 })

    const tensor4d = { ctx: null, shape: [2, 2, 3, 2], read: () => new Float32Array(24) }
    assert.throws(() => fromSRGB(tensor4d), RangeError)
    assert.throws(() => toSRGB(tensor4d), RangeError)
    assert.throws(() => rgbToOklab(tensor4d), RangeError)
    assert.throws(() => oklabToRgb(tensor4d), RangeError)

    const overflowShape = { ctx: null, shape: [1e8, 1e8, 3], read: () => new Float32Array(12) }
    assert.throws(() => fromSRGB(overflowShape), /safe integer/i)
    assert.throws(() => rgbToOklab(overflowShape), /safe integer/i)
    assert.throws(() => oklabToRgb(overflowShape), /safe integer/i)

    const oversized = { ctx: null, shape: [1, 1, 3], read: () => new Float32Array([0.5, 0.25, 0.75, 9, 9]) }
    const lin = fromSRGB(oversized)
    assert.deepEqual(lin.shape, [1, 1, 3])
    assert.equal(lin.read().length, 3)
    const srgb = toSRGB({ ctx: null, shape: [1, 1, 3], read: () => new Float32Array([0.2, 0.3, 0.4, 9]) })
    assert.deepEqual(srgb.shape, [1, 1, 3])
    assert.equal(srgb.read().length, 3)

    const valid = Tensor.fromArray(null, new Float32Array([0.2, 0.4, 0.6]), [1, 1, 3])
    assert.deepEqual(oklabToRgb(rgbToOklab(valid)).shape, [1, 1, 3])
})

test('masks.js validates custom atlas entries and caller channel counts in maskValues', () => {
    assert.throws(() => maskValues(ValueMask.halftone, [4, 4, 1], { atlas: 'bad' }), TypeError)
    assert.throws(() => maskValues(ValueMask.halftone, [4, 4, 1], { atlas: [null] }), TypeError)
    assert.throws(() => maskValues(ValueMask.tromino, [4, 4, 1], { atlas: [{}] }), TypeError)
    assert.throws(() => maskValues(ValueMask.truetype, [15, 15, 1], { atlas: [null] }), TypeError)
    assert.throws(() => maskValues(ValueMask.halftone, [4, 4, 1], { atlas: [[[1]]] }), RangeError)
    assert.throws(() => maskValues(ValueMask.halftone, [4, 4, -1]), RangeError)
    assert.throws(() => maskValues(ValueMask.halftone, [4, 4, Number.NaN]), RangeError)

    const [validMask] = maskValues(ValueMask.halftone, [4, 4, 1])
    assert.deepEqual(validMask.shape, [4, 4, 1])
})

test('points.js returns empty clouds instead of NaN coordinates when range, center, or drift arithmetic overflows', () => {
    assert.deepEqual(rand({ freq: 1, centerX: 1e308, rangeX: 1e308 }), [[], []])
    assert.deepEqual(rand({ freq: 1, centerY: -1e308, rangeY: 1e308 }), [[], []])
    assert.deepEqual(squareGrid({ freq: 1, centerX: 1e308, rangeX: 1e308 }), [[], []])
    assert.deepEqual(spiral({ freq: 2, centerX: 1e308, rangeX: 1e308 }), [[], []])
    assert.deepEqual(circular({ freq: 4, centerX: 1e308, rangeX: 1e308 }), [[], []])
    assert.deepEqual(pointCloud(1, { shape: [1e308, 1e308], drift: 1e308 }), [[], []])

    const [xs, ys] = pointCloud(2, { shape: [8, 8], drift: 0.25, seed: 1 })
    assert.ok(xs.length > 0 && xs.length === ys.length)
    assert.ok(xs.every(Number.isFinite) && ys.every(Number.isFinite))
})
