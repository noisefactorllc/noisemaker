import assert from 'node:assert/strict'
import test from 'node:test'

import { evaluate } from '../../js/noisemaker/dsl/evaluator.js'
import { parse } from '../../js/noisemaker/dsl/parser.js'
import { tokenize } from '../../js/noisemaker/dsl/tokenizer.js'

const evalExpr = (src) => evaluate(parse(tokenize(src), false))

test('dsl/evaluator.js rejects non-numeric unary and binary operands with TypeError instead of emitting NaN or coercing null', () => {
    const invalidEager = [
        '-"abc"',
        '+"abc"',
        '+""',
        '-[1, "a"]',
        '-null',
        '+null',
        '[1, 2] - [1, "a"]',
        '[1, 2] * [1, "a"]',
        '"abc" - 1',
        '1 - "abc"',
        '"abc" / 2',
        '2 / "abc"',
        '"abc" * "def"',
        'null - 1',
        'null * 2',
        'null / 2',
        '[1, "a"] + 1',
        '1 + [1, "a"]',
        '[1, "a"] - 1',
        '1 - [1, "a"]',
        '[1, "a"] / 2',
        '2 / [1, "a"]',
    ]
    for (const expr of invalidEager) {
        assert.throws(() => evalExpr(expr), TypeError, `expected TypeError for ${expr}`)
    }

    const thunkNeg = evalExpr('-settings.v')
    assert.throws(() => thunkNeg({ v: 'abc' }), TypeError)
    assert.throws(() => thunkNeg({ v: null }), TypeError)
    assert.throws(() => thunkNeg({ v: Symbol('s') }), TypeError)
    assert.equal(thunkNeg({ v: true }), -1)

    const thunkSub = evalExpr('settings.a - settings.b')
    assert.throws(() => thunkSub({ a: 'x', b: 1 }), TypeError)
    assert.throws(() => thunkSub({ a: null, b: 1 }), TypeError)
    assert.throws(() => thunkSub({ a: [1, 'x'], b: [1, 2] }), TypeError)
    assert.deepEqual(thunkSub({ a: [5, 7], b: [2, 3] }), [3, 4])

    const thunkMul = evalExpr('settings.a * settings.b')
    assert.throws(() => thunkMul({ a: 'x', b: 'y' }), TypeError)
    assert.throws(() => thunkMul({ a: [1, 'x'], b: [2, 3] }), TypeError)
    assert.equal(thunkMul({ a: true, b: 3 }), 3)

    const thunkDiv = evalExpr('settings.a / settings.b')
    assert.throws(() => thunkDiv({ a: 'x', b: 2 }), TypeError)
    assert.throws(() => thunkDiv({ a: null, b: 2 }), TypeError)
    assert.throws(() => thunkDiv({ a: [1, 'x'], b: 2 }), TypeError)
    assert.deepEqual(thunkDiv({ a: [4, 6], b: 2 }), [2, 3])

    assert.equal(evalExpr('-true'), -1)
    assert.equal(evalExpr('+false'), 0)
    assert.equal(evalExpr('true - false'), 1)
    assert.deepEqual(evalExpr('+[1, "a"]'), [1, 'a'])
    assert.deepEqual(evalExpr('[1, 2] + [3, 4]'), [1, 2, 3, 4])
})
