import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function returnedNumbers(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    const first = compiled.plans[0]
    const result = first.type === 'Branch' ? first.then.at(-1) : first
    assert.equal(result.type, 'Return')
    assert.equal(result.value.type, 'ArrayLiteral')
    return result.value.elements.map(element => {
        assert.equal(element.type, 'Number')
        return element.value
    })
}

describe('detached numeric array returns in compiled scene programs', () => {
    for (const body of ['return /* values */ v', 'if (true) { return /* values */ v }']) {
        for (const keepSource of [true, false]) {
            it(`preserves ${body} with source metadata ${keepSource ? 'present' : 'removed'}`, () => {
                for (const values of [[1, 2, 3], [0.2, 0.6, 0.4, 0.8], [0, -2.75]]) {
                    const literal = '[' + values.join(', ') + ']'
                    const original = compile(`search synth\nlet v = ${literal}\n${body}\nrender(o0)`)
                    assert.deepEqual(original.diagnostics, [])
                    const compiled = keepSource ? original : structuredClone(original)
                    const live = unparse(compiled)
                    assert.match(live, /return v\b/)
                    assert.deepEqual(returnedNumbers(live.replace(literal, '[4, 8]')), [4, 8])

                    const detached = { ...compiled, vars: [] }
                    const saved = unparse(detached)
                    assert.deepEqual(returnedNumbers(saved), values)
                    if (keepSource) assert.equal(saved.split('/* values */').length, 2)
                    assert.equal(unparse(compile(saved)), saved)
                    assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
                    assert.equal(unparse(compiled), live)
                }
            })
        }
    }

    it('keeps the local array editable and does not substitute a mixed array', () => {
        const local = compile('search synth\nlet outer = [0, 1]\nif (true) { let v = [2, 3]\nreturn v }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /return v\b/)
        assert.deepEqual(returnedNumbers(saved.replace('[2, 3]', '[9, 8]')), [9, 8])
        const mixed = compile('search synth\nlet v = [1, true]\nreturn v\nrender(o0)')
        assert.deepEqual(mixed.diagnostics, [])
        assert.match(unparse({ ...mixed, vars: [] }), /return v\b/)
    })
})
