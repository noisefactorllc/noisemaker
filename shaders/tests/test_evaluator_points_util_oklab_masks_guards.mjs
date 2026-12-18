import assert from 'node:assert/strict'
import test from 'node:test'

import { ValueMask } from '../../js/noisemaker/constants.js'
import { evaluate } from '../../js/noisemaker/dsl/evaluator.js'
import { parse } from '../../js/noisemaker/dsl/parser.js'
import { tokenize } from '../../js/noisemaker/dsl/tokenizer.js'
import { maskValues } from '../../js/noisemaker/masks.js'
import { oklabToRgb, rgbToOklab } from '../../js/noisemaker/oklab.js'
import { pointCloud } from '../../js/noisemaker/points.js'
import { fromSRGB, shapeFromParams, toSRGB } from '../../js/noisemaker/util.js'

test('dsl/evaluator.js supports element-wise array division, rejects mismatched lengths, and safely formats Symbol AST nodes', () => {
    assert.deepEqual(evaluate(parse(tokenize('[10, 20] / [2, 4]'))), [5, 5])
    assert.throws(
        () => evaluate(parse(tokenize('[10, 20] / [2]'))),
        (err) => err instanceof RangeError && /matching lengths/i.test(err.message),
    )
    const thunkOp = () => [2, 4]
    thunkOp.__thunk = true
    const thunk = evaluate(parse(tokenize('[10, 20] / fn()')), {
        operations: { fn: thunkOp },
        surfaces: {},
        enums: {},
        enumMethods: {},
    })
    assert.equal(typeof thunk, 'function')
    assert.deepEqual(thunk({}), [5, 5])

    const thunkMismatch = evaluate(parse(tokenize('[10, 20] / fn()')), {
        operations: { fn: Object.assign(() => [2], { __thunk: true }) },
        surfaces: {},
        enums: {},
        enumMethods: {},
    })
    assert.throws(
        () => thunkMismatch({}),
        (err) => err instanceof RangeError && /matching lengths/i.test(err.message),
    )

    assert.throws(
        () => evaluate({ body: { type: 'UnaryExpr', operator: Symbol('u'), argument: { type: 'NumberLiteral', value: 1 } } }),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Symbol\(u\)/.test(err.message),
    )
    assert.throws(
        () => evaluate({
            body: {
                type: 'BinaryExpr',
                operator: Symbol('b'),
                left: { type: 'NumberLiteral', value: 1 },
                right: { type: 'NumberLiteral', value: 2 },
            },
        }),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Symbol\(b\)/.test(err.message),
    )
    assert.throws(
        () => evaluate({ body: { type: Symbol('t') } }),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Symbol\(t\)/.test(err.message),
    )
    assert.throws(
        () => evaluate({
            body: {
                type: 'BinaryExpr',
                operator: '*',
                left: { type: 'ArrayExpr', elements: [{ type: 'NumberLiteral', value: 1 }] },
                right: { type: 'NumberLiteral', value: Symbol('c') },
            },
        }),
        (err) => err instanceof RangeError && /Symbol\(c\)/.test(err.message),
    )
})

test('points.js, util.js, oklab.js, and masks.js safely handle Symbol inputs instead of crashing on coercion', () => {
    assert.throws(
        () => pointCloud(2, { shape: [Symbol('h'), 4] }),
        (err) => err instanceof RangeError && /Symbol\(h\)/.test(err.message),
    )
    assert.throws(
        () => pointCloud(2, { shape: [4, Symbol('w')] }),
        (err) => err instanceof RangeError && /Symbol\(w\)/.test(err.message),
    )
    assert.throws(
        () => pointCloud(2, { distrib: Symbol('d') }),
        (err) => err instanceof TypeError && /distrib|distribution/i.test(err.message),
    )

    assert.throws(
        () => shapeFromParams(Symbol('w'), 4),
        (err) => err instanceof RangeError && /Symbol\(w\)/.test(err.message),
    )
    assert.throws(
        () => shapeFromParams(4, Symbol('h')),
        (err) => err instanceof RangeError && /Symbol\(h\)/.test(err.message),
    )
    assert.throws(
        () => fromSRGB({ shape: [Symbol('h'), 2, 3], read: () => new Float32Array(0) }),
        (err) => err instanceof RangeError && /Symbol\(h\)/.test(err.message),
    )
    assert.throws(
        () => toSRGB({ shape: [2, 2, Symbol('c')], read: () => new Float32Array(0) }),
        (err) => err instanceof RangeError && /Symbol\(c\)/.test(err.message),
    )
    assert.throws(
        () => rgbToOklab({ shape: [Symbol('h'), 2, 3], read: () => new Float32Array(0) }),
        (err) => err instanceof RangeError && /Symbol\(h\)/.test(err.message),
    )
    assert.throws(
        () => oklabToRgb({ shape: [2, Symbol('w'), 3], read: () => new Float32Array(0) }),
        (err) => err instanceof RangeError && /Symbol\(w\)/.test(err.message),
    )
    assert.throws(
        () => maskValues(ValueMask.chess, [Symbol('h'), 4, 1]),
        (err) => err instanceof RangeError && /Symbol\(h\)/.test(err.message),
    )
    assert.throws(
        () => maskValues(ValueMask.chess, [4, 4, Symbol('c')]),
        (err) => err instanceof RangeError && /Symbol\(c\)/.test(err.message),
    )
})
