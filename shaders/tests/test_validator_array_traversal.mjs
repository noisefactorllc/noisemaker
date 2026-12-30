import assert from 'node:assert/strict'
import test from 'node:test'
import { lex, parse } from '../src/lang/index.js'
import { analyzeSceneDependencies, registerStarterOps, validate } from '../src/lang/validator.js'
import { registerOp } from '../src/lang/ops.js'

function withoutMethod(name, run) {
    const before = Object.getOwnPropertyDescriptor(Array.prototype, name)
    try {
        Object.defineProperty(Array.prototype, name, {
            configurable: true,
            value() { throw new Error('unexpected array method ' + String(name)) }
        })
        return run()
    } finally {
        Object.defineProperty(Array.prototype, name, before)
    }
}

function scenePair() {
    const ref = { type: 'OutputRef', name: 'o0' }
    const read = { type: 'Call', name: 'surface', args: [ref] }
    return [
        { chain: [{ op: '_scene.scene', args: { _ast: { kwargs: { nested: read } } } }] },
        { chain: [{ op: '_scene.scene', args: {} }], write: { name: 'o0' } }
    ]
}

test('dependency ordering creates its working arrays without map or array species', () => {
    const plans = scenePair()
    const result = withoutMethod('map', () => analyzeSceneDependencies(plans))
    assert.deepEqual(result, { order: [1, 0], diagnostics: [] })
})

test('the final writer has no inherited following writer', () => {
    const plans = scenePair()
    const saved = Object.getOwnPropertyDescriptor(Array.prototype, '1')
    let result
    try {
        Object.defineProperty(Array.prototype, '1', {
            configurable: true,
            get() { throw new Error('inherited writer') },
            set() { throw new Error('inherited write') }
        })
        result = analyzeSceneDependencies(plans)
    } finally {
        if (saved) Object.defineProperty(Array.prototype, '1', saved)
        else delete Array.prototype[1]
    }
    assert.deepEqual(result.order, [1, 0])
})

test('missing part diagnostics preserve declaration order without array join', () => {
    const ast = parse(lex('search synth\nuse(missing)'))
    ast.parts = [{ name: 'first', body: [] }, { name: 'second', body: [] }]
    const result = withoutMethod('join', () => validate(ast))
    assert.match(result.diagnostics[0].message, /Parts: first, second/)
})

test('validator plan filtering and scene checks ignore shadow methods', () => {
    for (const name of ['filter', 'some', 'forEach', 'slice']) {
        const ast = parse(lex('search synth\nuse(missing)'))
        const result = withoutMethod(name, () => validate(ast))
        assert.equal(result.diagnostics[0].code, 'S012')
    }
})

test('positional parameter tracking ignores a shadow indexOf', () => {
    registerOp('synth.sample', {
        name: 'sample',
        args: [{ name: 'amount', type: 'float', default: 0 }]
    })
    registerStarterOps(['synth.sample'])
    const ast = parse(lex('search synth\nsample(2).write(o0)'))
    const result = withoutMethod('indexOf', () => validate(ast))
    assert.deepEqual(result.plans[0].chain[0].sourcePositionalParams.get(0), ['amount'])
})
