import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function returnedProperties(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    const first = compiled.plans[0]
    const plan = first.type === 'Branch' ? first.then.at(-1) : first
    assert.equal(plan.type, 'Return')
    assert.equal(plan.value.type, 'Object')
    return Object.entries(plan.value.properties).map(([key, node]) => [key, node.type, node.value])
}

describe('detached scalar object returns in compiled control flow', () => {
    for (const body of ['return /* data */ v', 'if (true) { return /* data */ v }']) {
        for (const keepSource of [true, false]) {
            it(`preserves ${body} with source metadata ${keepSource ? 'present' : 'removed'}`, () => {
                for (const literal of ['{a: 1, b: true}', '{a: -3.5, b: false, c: "ready"}']) {
                    const source = `search synth\nlet v = ${literal}\n${body}\nrender(o0)`
                    const original = compile(source)
                    const compiled = keepSource ? original : structuredClone(original)
                    const live = unparse(compiled)
                    assert.match(live, /return v\b/)
                    assert.deepEqual(returnedProperties(live.replace(literal, '{x: 0}')), [['x', 'Number', 0]])
                    const detached = { ...compiled, vars: [] }
                    const saved = unparse(detached)
                    assert.deepEqual(returnedProperties(saved), returnedProperties(source))
                    if (keepSource) assert.equal(saved.split('/* data */').length, 2)
                    assert.equal(unparse(compile(saved)), saved)
                    assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
                    assert.equal(unparse(compiled), live)
                }
            })
        }
    }

    it('keeps scalar component names only while their declarations are visible', () => {
        const compiled = compile('search synth\nlet n = 1\nlet v = {a: n, b: true}\nreturn v\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const partial = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'n') })
        assert.match(partial, /return \{a: n, b: true\}/)
        assert.deepEqual(returnedProperties(partial.replace('n = 1', 'n = 7'))[0], ['a', 'Number', 7])
        const saved = unparse({ ...compiled, vars: [] })
        assert.deepEqual(returnedProperties(saved)[0], ['a', 'Number', 1])
        assert.equal(unparse(compile(saved)), saved)
    })

    it('retains local bindings and leaves nested expressions alone', () => {
        const local = compile('search synth\nlet unused = 1\nif (true) { let v = {a: 1}\nreturn v }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /return v\b/)
        assert.deepEqual(returnedProperties(saved.replace('{a: 1}', '{b: false}')), [['b', 'Boolean', false]])
        const nested = compile('search synth\nlet v = {a: [1, 3]}\nreturn v\nrender(o0)')
        assert.deepEqual(nested.diagnostics, [])
        assert.match(unparse({ ...nested, vars: [] }), /return v\b/)
    })
})
