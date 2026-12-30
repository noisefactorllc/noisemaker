import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile } from '../src/lang/index.js'

function compileNested(id, method) {
    const source = `search synth, filter
scene(mesh("box", pos: [smooth(pulse(1, _id: "a"), 0.1, _id: "${id}"), 0, 0])).write(o0)
render(o0)`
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
