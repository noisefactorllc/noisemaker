import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile, lex, parse, validate } from '../src/lang/index.js'

function nestedSource(id) {
    return `search synth, filter
scene(mesh("box", pos: [smooth(pulse(1, _id: "a"), 0.1, _id: "${id}"), 0, 0])).write(o0)
render(o0)`
}

function compileNested(id, method) {
    const source = nestedSource(id)
    const original = WeakMap.prototype[method]
    try {
        WeakMap.prototype[method] = () => { throw new Error(`late WeakMap.${method}`) }
        return compile(source)
    } finally {
        WeakMap.prototype[method] = original
    }
}

for (const method of ['get', 'set', 'delete']) {
    test(`nested scene signals retain the duplicate ID location after WeakMap.${method} changes`, () => {
        const { diagnostics } = compileNested('a', method)
        assert.deepEqual(diagnostics.map(d => d.code), ['S010'])
        assert.deepEqual(diagnostics[0].location, { line: 2, column: 46 })
    })

    test(`nested scene signals with distinct IDs compile after WeakMap.${method} changes`, () => {
        const { diagnostics, plans } = compileNested('b', method)
        assert.deepEqual(diagnostics, [])
        assert.equal(plans.length, 1)
    })
}

for (const stage of ['parse', 'validate']) {
    test(`nested signal errors keep the token source position when WeakMap.set changes during ${stage}`, () => {
        const tokens = lex(nestedSource('a')).map(token => token.position.line === 2 && token.position.column === 46
            ? { ...token, line: 10, col: 1, position: token.position }
            : token)
        const original = WeakMap.prototype.set
        const ignoreWrite = function () { return this }
        let result
        try {
            if (stage === 'parse') WeakMap.prototype.set = ignoreWrite
            const ast = parse(tokens)
            WeakMap.prototype.set = stage === 'validate' ? ignoreWrite : original
            result = validate(ast)
        } finally {
            WeakMap.prototype.set = original
        }
        assert.deepEqual(result.diagnostics.map(d => [d.code, d.location]), [
            ['S010', { line: 2, column: 46 }]
        ])
    })
}
