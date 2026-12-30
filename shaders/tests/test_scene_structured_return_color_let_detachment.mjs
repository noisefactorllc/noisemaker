import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function returnedColor(source) {
    const compiled = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(compiled.diagnostics, [])
    let plan = compiled.plans[0]
    while (plan.type === 'Branch') plan = plan.then.at(-1)
    assert.equal(plan.type, 'Return')
    assert.equal(plan.value.type, 'Color')
    return plan.value.value
}

describe('detached color returns in structured bodies', () => {
    for (const body of [
        'maybe(1) { return /* tint */ v }',
        'maybe(0) { if (true) { return /* tint */ v } }',
        'part p { if (true) { return /* tint */ v } }\nuse(p)',
        'part p { if (true) { return /* tint */ v } }\nmaybe(0) { use(p) }'
    ]) {
        it(`retains the literal and live edits for ${body}`, () => {
            for (const literal of ['#ff0080', '#0080ff80', '#01234500']) {
                const source = `search synth\nlet v = ${literal}\n${body}\nrender(o0)`
                const compiled = compile(source)
                assert.deepEqual(compiled.diagnostics, [])
                const live = unparse(compiled)
                assert.match(live, /return v\b/)
                assert.deepEqual(returnedColor(live.replace(literal, '#00ff00')), [0, 1, 0, 1])

                const detached = { ...compiled, vars: [] }
                const saved = unparse(detached)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.deepEqual(returnedColor(saved), returnedColor(source))
                assert.equal(saved.split('/* tint */').length, 2)
                assert.equal(unparse(reopened), saved)
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('keeps the local binding when an outer color is detached', () => {
        const compiled = compile('search synth\nlet v = #112233\nmaybe(0) { let v = #112244\nreturn v }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /return v\b/)
        assert.deepEqual(returnedColor(saved.replace('#112244', '#ff0000')), [1, 0, 0, 1])
    })

    it('compares the components of separately resolved colors across skipped and active uses', () => {
        const save = literal => {
            const compiled = compile([
                'search synth',
                'let v = #01020380',
                'part p { if (true) { return v } }',
                'maybe(0) { use(p, _id: "skipped") }',
                `let v = ${literal}`,
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save('#01020380'), /return #01020380/)
        assert.match(save('#01020381'), /return v\b/)
    })
})
