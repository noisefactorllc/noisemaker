import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile } from '../src/lang/index.js'

function compileLet(expression, method) {
    const source = `search synth, filter
let value = pulse(1, _id: "a")
scene(mesh("box", pos: [${expression}, 0, 0])).write(o0)
render(o0)`
    const original = Set.prototype[method]
    try {
        Set.prototype[method] = () => { throw new Error(`late Set.${method}`) }
        return compile(source)
    } finally {
        Set.prototype[method] = original
    }
}

for (const method of ['has', 'add']) {
    test(`a repeated stateful scene binding keeps the authored location after Set.${method} changes`, () => {
        const { diagnostics } = compileLet('value + value', method)
        assert.deepEqual(diagnostics.map(d => d.code), ['S011'])
        assert.deepEqual(diagnostics[0].location, { line: 2, column: 27 })
    })

    test(`a single stateful scene binding compiles after Set.${method} changes`, () => {
        const { diagnostics, plans } = compileLet('value', method)
        assert.deepEqual(diagnostics, [])
        assert.equal(plans.length, 1)
    })
}
