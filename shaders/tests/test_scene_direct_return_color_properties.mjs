import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function tint(source) {
    const compiled = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(compiled.diagnostics, [])
    let plan = compiled.plans[0]
    while (plan.type === 'Branch') plan = plan.then.at(-1)
    assert.equal(plan.type, 'Return')
    const color = plan.value.properties.tint
    assert.equal(color.type, 'Color')
    return color.value
}

describe('detached color properties of direct object returns', () => {
    const expr = 'return /* data */ {tint: /* color */ v, b: true}'
    for (const [name, body, keepSource] of [
        ['direct', expr, true],
        ['branch', `if (true) { ${expr} }`, true],
        ['without source', expr, false],
        ['active', `maybe(1) { ${expr} }`, true],
        ['skipped', `maybe(0) { ${expr} }`, true],
        ['shared', `part p { if (true) { ${expr} } }\nuse(p)`, true]
    ]) {
        it(`preserves color and edits in the ${name} case`, () => {
            for (const literal of ['#ff008080', '#334455', '#abcdef00']) {
                const source = `search synth\nlet v = ${literal}\n${body}\nrender(o0)`
                const original = compile(source)
                assert.deepEqual(original.diagnostics, [])
                const program = keepSource ? original : structuredClone(original)
                const live = unparse(program)
                assert.match(live, /tint: v\b/)
                assert.deepEqual(tint(live.replace(literal, '#ff0000')), [1, 0, 0, 1])
                const detached = { ...program, vars: [] }
                const saved = unparse(detached)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                assert.deepEqual(tint(saved), tint(source))
                assert.match(saved, /b: true/)
                if (keepSource) {
                    assert.equal(saved.split('/* data */').length, 2)
                    assert.equal(saved.split('/* color */').length, 2)
                }
                assert.equal(unparse(reopened), saved)
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /tint: v\b/)
                assert.equal(unparse(program), live)
            }
        })
    }

    it('only replaces agreed properties in shared returns across active and skipped uses', () => {
        const save = color => {
            const compiled = compile([
                'search synth',
                'let v = #11223380',
                'let level = 4',
                'part p { if (true) { return {tint: v, depth: level} } }',
                'maybe(0) { use(p, _id: "skipped") }',
                `let v = ${color}`,
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save('#11223380'), /tint: #11223380, depth: 4/)
        assert.match(save('#11223381'), /tint: v, depth: 4/)
    })

    it('retains the local color when a global let is removed', () => {
        const compiled = compile('search synth\nlet outer = 2\nif (true) { let v = #ff0000\nreturn {tint: v} }\nrender(o0)')
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /tint: v\b/)
        assert.deepEqual(tint(saved.replace('#ff0000', '#00ff00')), [0, 1, 0, 1])
    })
})
