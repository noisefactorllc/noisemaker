import test from 'node:test'
import assert from 'node:assert/strict'

import { ValueMask } from '../../js/noisemaker/constants.js'
import { getAtlas, maskAtlas, maskValues } from '../../js/noisemaker/masks.js'
import { circular, pointCloud, rand, spiral, squareGrid } from '../../js/noisemaker/points.js'
import { evaluate } from '../../js/noisemaker/dsl/evaluator.js'

test('masks.js validates glyphShape/uvNoise in maskValues and avoids caching unknown keys in maskAtlas', () => {
    assert.throws(() => maskValues(ValueMask.chess, 42), TypeError)
    assert.throws(() => maskValues(ValueMask.chess, [0, 4, 1]), RangeError)
    assert.throws(() => maskValues(ValueMask.chess, [-4, 4, 1]), RangeError)
    assert.throws(() => maskValues(ValueMask.chess, [Number.NaN, 4, 1]), RangeError)
    assert.throws(() => maskValues(ValueMask.chess, [4.5, 4, 1]), RangeError)
    assert.throws(() => maskValues(ValueMask.chess, [4, 4, 1], { uvNoise: [] }), RangeError)

    const sizeBefore = maskAtlas.size
    const unknownKey = { bogus: true }
    assert.equal(getAtlas(unknownKey), null)
    assert.equal(getAtlas('nonexistent_mask_key'), null)
    assert.equal(maskAtlas.size, sizeBefore)
    assert.equal(maskAtlas.has(unknownKey), false)

    const [tensor] = maskValues(ValueMask.chess, [4, 4, 1])
    assert.deepEqual(tensor.shape, [4, 4, 1])
})

test('points.js returns empty clouds for non-finite center, range, drift, time, or speed inputs', () => {
    assert.deepEqual(rand({ freq: 2, centerX: Number.NaN }), [[], []])
    assert.deepEqual(rand({ freq: 2, rangeY: Number.POSITIVE_INFINITY }), [[], []])
    assert.deepEqual(squareGrid({ freq: 2, centerY: Number.NaN }), [[], []])
    assert.deepEqual(spiral({ freq: 2, rangeX: Number.NEGATIVE_INFINITY }), [[], []])
    assert.deepEqual(circular({ freq: 2, centerX: Number.POSITIVE_INFINITY }), [[], []])

    assert.deepEqual(pointCloud(2, { drift: Number.NaN }), [[], []])
    assert.deepEqual(pointCloud(2, { time: Number.POSITIVE_INFINITY }), [[], []])
    assert.deepEqual(pointCloud(2, { speed: Number.NaN }), [[], []])

    // Array options must be ignored rather than crashing or corrupting defaults.
    const [xs, ys] = pointCloud(2, [])
    assert.equal(xs.length, ys.length)
    assert.ok(xs.length > 0)
})

test('dsl evaluator rejects array contexts and malformed AST node structures cleanly', () => {
    const okAst = { type: 'Program', body: { type: 'NumberLiteral', value: 7 } }
    assert.throws(() => evaluate(okAst, []), TypeError)
    assert.throws(() => evaluate({ type: 'Program', body: { type: 'MemberExpr', object: null, property: null } }), TypeError)
    assert.throws(() => evaluate({ type: 'Program', body: { type: 'ArrayExpr', elements: 'bad' } }), TypeError)
    assert.throws(() => evaluate({ type: 'Program', body: { type: 'ObjectExpr', properties: null } }), TypeError)
    assert.throws(() => evaluate({ type: 'Program', body: { type: 'CallExpr', callee: null, args: { positional: [] } } }), TypeError)
    assert.throws(() => evaluate({ type: 'Program', body: { type: 'CallExpr', callee: { type: 'Identifier', name: 'x' }, args: null } }), TypeError)
    assert.equal(evaluate(okAst), 7)
})
