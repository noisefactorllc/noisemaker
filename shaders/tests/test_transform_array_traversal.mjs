import assert from 'node:assert/strict'
import test from 'node:test'
import { compile } from '../src/lang/index.js'
import { withStarterOps } from '../src/lang/validator.js'
import { registerOp, withOpsMap } from '../src/lang/ops.js'
import { predictReplacement, replaceEffect, getCompatibleReplacements } from '../src/lang/transform.js'

function unexpected() { throw new Error('unexpected array access') }

function without(key, run, descriptor = { value: unexpected }) {
    const old = Object.getOwnPropertyDescriptor(Array.prototype, key)
    try {
        Object.defineProperty(Array.prototype, key, { configurable: true, ...descriptor })
        return run()
    } finally {
        if (old) Object.defineProperty(Array.prototype, key, old)
        else delete Array.prototype[key]
    }
}

function predict() {
    const spec = { args: [{ name: 'x', type: 'vec2', choices: { a: 1, b: 2 } }] }
    return predictReplacement('test.op', spec, { x: 3, extra: 1, another: 2 })
}

test('prediction preserves unknown, type and choice diagnostics without inherited array methods', () => {
    const expected = predict()
    assert.match(expected.issues[0].message, /extra, another/)
    for (const key of ['join', 'includes', Symbol.iterator]) {
        assert.deepEqual(without(key, predict), expected)
    }
})

function fixture(run) {
    return withOpsMap({}, () => {
        registerOp('filter.blur', { args: [] })
        registerOp('filter.invert', { args: [{ name: 'color', type: 'color' }] })
        const call = { type: 'Call', name: 'blur', args: [], kwargs: {} }
        const step = { op: 'filter.blur', temp: 1, sourceCall: call, args: {} }
        const chain = [{ op: 'synth.solid', temp: 0 }, step]
        const program = { plans: [{ chain, source: [call] }], searchNamespaces: ['synth'] }
        return run(program)
    })
}

test('color replacements preserve their source call without iterator or map', () => {
    fixture(program => {
        const replace = () => replaceEffect(program, 1, 'filter.invert', { color: [0.1, 0.2, 0.3] })
        const expected = replace()
        assert.equal(expected.success, true, expected.error)
        for (const key of ['map', Symbol.iterator]) {
            const result = without(key, replace)
            assert.deepEqual(result, expected)
            assert.equal(result.program.plans[0].source[0].kwargs.color.name, 'vec3')
        }
        assert.equal(program.plans[0].source[0].name, 'blur')
    })
})

test('compatible replacement order does not depend on array iteration', () => {
    fixture(program => {
        const classify = () => getCompatibleReplacements(program, 1, { preflight: true })
        const expected = classify()
        assert.equal(expected.success, true)
        assert.deepEqual(without(Symbol.iterator, classify), expected)
    })
})

test('inherited numeric accessors cannot redirect prediction output', () => {
    const expected = predict()
    assert.deepEqual(without('1', predict, { get: unexpected, set: unexpected }), expected)
})

test('positional let uses keep their binding and arguments across replacement', () => {
    const starters = new Set(['synth.source', 'synth.next'])
    withStarterOps(starters, () => withOpsMap({}, () => {
        for (const name of ['source', 'next']) {
            registerOp('synth.' + name, { name, args: [{ name: 'amount', type: 'float', default: 1 }] })
        }
        const program = compile('search synth\nlet base = source()\nbase(5).write(o0)')
        assert.deepEqual(program.diagnostics, [])
        const replace = () => replaceEffect(program, 0, 'synth.next')
        const expected = replace()
        assert.equal(expected.success, true, expected.error)
        for (const key of ['every', 'slice', 'reverse', 'filter']) {
            const result = without(key, replace)
            assert.deepEqual(result, expected)
            assert.equal(result.program.plans[0].chain[0].args.amount, 5)
        }
    }))
})
