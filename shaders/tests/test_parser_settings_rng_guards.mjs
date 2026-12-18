import assert from 'node:assert/strict'
import test from 'node:test'

import { parse } from '../../js/noisemaker/dsl/parser.js'
import { tokenize } from '../../js/noisemaker/dsl/tokenizer.js'
import { SettingsDict, UnusedKeys } from '../../js/noisemaker/settings.js'
import { Random, normal, setSeed, uniform } from '../../js/noisemaker/rng.js'

test('dsl/parser.js safely formats Symbol and null-prototype tokens, rejects non-string keys or identifiers, and bounds nesting depth', () => {
    assert.throws(
        () => parse([{ type: 'unknown', value: Symbol('tok'), line: 1, column: 1 }], false),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Unexpected token/.test(err.message)
    )
    assert.throws(
        () => parse([{ type: 'unknown', value: Object.create(null), line: 2, column: 3 }], false),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Unexpected token/.test(err.message)
    )

    assert.throws(
        () => parse([
            { type: '{' },
            { type: 'identifier', value: Symbol('k'), line: 1, column: 2 },
            { type: ':' },
            { type: 'number', value: 1 },
            { type: '}' },
        ], false),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Unexpected token/.test(err.message)
    )
    assert.throws(
        () => parse([
            { type: 'identifier', value: 'foo' },
            { type: '(' },
            { type: 'identifier', value: Symbol('arg'), line: 1, column: 5 },
            { type: ':' },
            { type: 'number', value: 1 },
            { type: ')' },
        ], false),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Unexpected token/.test(err.message)
    )
    assert.throws(
        () => parse([{ type: 'identifier', value: Symbol('id'), line: 1, column: 1 }], false),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Unexpected token/.test(err.message)
    )

    const deepParens = tokenize('('.repeat(600) + '1' + ')'.repeat(600))
    assert.throws(
        () => parse(deepParens, false),
        (err) => err instanceof Error && !(err instanceof RangeError) && /nesting depth/i.test(err.message)
    )

    const deepUnary = tokenize('-'.repeat(600) + '1')
    assert.throws(
        () => parse(deepUnary, false),
        (err) => err instanceof Error && !(err instanceof RangeError) && /nesting depth/i.test(err.message)
    )
})

test('settings.js guards non-string wasAccessed keys, isolates Symbol properties from __data, ignores array constructor input, and tolerates non-string allowed keys', () => {
    const fromArray = new SettingsDict([10, 20])
    assert.deepEqual(Object.keys(fromArray), [])

    const dict = new SettingsDict({ alpha_beta: 1 })
    assert.equal(dict.wasAccessed(Object.create(null)), false)
    assert.equal(dict.wasAccessed(Symbol('k')), false)
    assert.equal(dict.wasAccessed(null), false)
    assert.equal(dict.wasAccessed(123), false)

    const sym = Symbol('meta')
    dict[sym] = 'hidden'
    assert.equal(dict[sym], 'hidden')
    assert.equal(sym in dict, true)
    assert.deepEqual(Reflect.ownKeys(dict.__data), ['alphaBeta'])
    delete dict[sym]
    assert.equal(sym in dict, false)

    assert.throws(
        () => dict.raiseIfUnaccessed([Object.create(null), Symbol('skip')]),
        UnusedKeys
    )
    assert.equal(dict.alphaBeta, 1)
    assert.doesNotThrow(() => dict.raiseIfUnaccessed([Object.create(null), Symbol('skip')]))
})

test('rng.js rejects Symbol and BigInt seeds or counts with explicit TypeErrors and avoids mutating RNG state on non-integer choice lengths', () => {
    for (const badSeed of [Symbol('seed'), 1n, Object.create(null)]) {
        assert.throws(
            () => new Random(badSeed),
            (err) => err instanceof TypeError && /seed/i.test(err.message)
        )
        assert.throws(
            () => setSeed(badSeed),
            (err) => err instanceof TypeError && /seed/i.test(err.message)
        )
    }

    for (const badCount of [Symbol('n'), 1n, Object.create(null)]) {
        assert.throws(
            () => uniform(badCount),
            (err) => err instanceof TypeError && /count|dimension|number/i.test(err.message)
        )
        assert.throws(
            () => uniform([badCount]),
            (err) => err instanceof TypeError && /count|dimension|number/i.test(err.message)
        )
        assert.throws(
            () => normal(badCount),
            (err) => err instanceof TypeError && /count|dimension|number/i.test(err.message)
        )
    }

    for (const badArr of [{ length: Number.NaN }, { length: Number.POSITIVE_INFINITY }, { length: 1.5, 0: 'a' }]) {
        const rng = new Random(42)
        const stateBefore = rng.state
        assert.equal(rng.choice(badArr), undefined)
        assert.equal(rng.state, stateBefore)
    }
})
