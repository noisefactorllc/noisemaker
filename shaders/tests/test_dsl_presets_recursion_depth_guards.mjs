import assert from 'node:assert/strict'
import test from 'node:test'

import { evaluate } from '../../js/noisemaker/dsl/evaluator.js'
import { parse } from '../../js/noisemaker/dsl/parser.js'
import { tokenize } from '../../js/noisemaker/dsl/tokenizer.js'
import { resolveSettingValue } from '../../js/noisemaker/presets.js'

test('dsl/parser.js parseTernary enforces MAX_PARSE_DEPTH on chained ternary and if-else expressions', () => {
    const deepTernary = `${'1 ? 2 : '.repeat(300)}3`
    assert.throws(
        () => parse(tokenize(deepTernary), false),
        /Maximum DSL nesting depth \(256\) exceeded/,
    )

    const deepIfElse = `${'1 if true else '.repeat(300)}3`
    assert.throws(
        () => parse(tokenize(deepIfElse), false),
        /Maximum DSL nesting depth \(256\) exceeded/,
    )

    assert.equal(evaluate(parse(tokenize('1 ? 2 : 3 ? 4 : 5'), false)), 2)
    assert.equal(evaluate(parse(tokenize('10 if false else 20 if true else 30'), false)), 20)
})

test('dsl/evaluator.js bounds AST evaluation, hasFunction, and resolveValue depth without stack overflow', () => {
    const deepAdd = `1${' + 1'.repeat(600)}`
    assert.throws(
        () => evaluate(parse(tokenize(deepAdd), false)),
        (err) => err instanceof RangeError && /Maximum DSL evaluation depth/.test(err.message),
    )

    const deepCallChain = `a${'.b()'.repeat(600)}`
    assert.throws(
        () => evaluate(parse(tokenize(deepCallChain), false)),
        (err) => err instanceof RangeError && /Maximum DSL evaluation depth/.test(err.message),
    )

    const deepMember = `a${'.b'.repeat(600)}`
    assert.throws(
        () => evaluate(parse(tokenize(deepMember), false)),
        (err) => err instanceof RangeError && /Maximum DSL evaluation depth/.test(err.message),
    )

    let nestedObj = { leaf: () => 42 }
    for (let i = 0; i < 600; i += 1) {
        nestedObj = { child: nestedObj }
    }
    const ctx = {
        operations: {
            make: () => nestedObj,
        },
        surfaces: {},
        enums: {},
        enumMethods: {},
    }
    assert.throws(
        () => evaluate(parse(tokenize('make() + 1'), false), ctx),
        (err) => err instanceof RangeError && /Maximum DSL evaluation depth/.test(err.message),
    )

    assert.equal(evaluate(parse(tokenize('1 + 2 + 3'), false)), 6)
})

test('presets.js resolveSettingValue bounds runaway closure unwinding and deep container nesting', () => {
    let calls = 0
    const make = () => {
        calls += 1
        return () => make()
    }
    assert.throws(
        () => resolveSettingValue(make, {}),
        /Runaway dynamic setting function/,
    )
    assert.ok(calls <= 65, `expected bounded closure calls, got ${calls}`)

    let deepObj = { leaf: 1 }
    for (let i = 0; i < 600; i += 1) {
        deepObj = { child: deepObj }
    }
    assert.throws(
        () => resolveSettingValue(deepObj, {}),
        (err) => err instanceof RangeError && /Maximum setting nesting depth/.test(err.message),
    )

    let deepArr = [1]
    for (let i = 0; i < 600; i += 1) {
        deepArr = [deepArr]
    }
    assert.throws(
        () => resolveSettingValue(deepArr, {}),
        (err) => err instanceof RangeError && /Maximum setting nesting depth/.test(err.message),
    )

    const throwingFn = () => {
        throw new Error('user callback failure')
    }
    assert.equal(resolveSettingValue(throwingFn, {}), throwingFn)
    assert.deepEqual(resolveSettingValue({ a: () => () => 7, b: [() => 3] }, {}), { a: 7, b: [3] })
})
