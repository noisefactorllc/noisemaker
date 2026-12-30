import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function findReturnPlan(compiled) {
    let found = null
    const visit = (plans) => {
        for (const plan of plans || []) {
            if (!plan || typeof plan !== 'object') continue
            if (plan.type === 'Return' && found === null) {
                found = plan
                return
            }
            if (plan.type === 'Branch') {
                visit(plan.then)
                for (const arm of plan.elif || []) visit(arm.then)
                visit(plan.else)
            }
        }
    }
    visit(compiled.plans)
    return found
}

describe('detached scalar returns inside skipped maybe blocks', () => {
    for (const [scope, body] of [
        ['direct', 'maybe(0) { return /* value */ v }'],
        ['nested-if', 'maybe(0) { if (true) { return /* value */ v } }'],
        ['part-use', 'part p { if (true) { return /* value */ v } }\nmaybe(0) { use(p) }']
    ]) {
        it(`preserves detached scalar returns in skipped ${scope} maybe(0) blocks across all scalar types`, () => {
            for (const [literal, expectedType, expectedValue] of [
                ['2', 'Number', 2],
                ['0', 'Number', 0],
                ['-3.5', 'Number', -3.5],
                ['true', 'Boolean', true],
                ['false', 'Boolean', false],
                ['"ready"', 'String', 'ready']
            ]) {
                const compiled = compile(`search synth\nlet v = ${literal}\n${body}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const enable = source => source.replace('maybe(0)', 'maybe(1)')

                // Live save keeps v editable
                const live = unparse(compiled)
                assert.match(live, /return v\b/)
                const liveEdited = compile(enable(live.replace(`= ${literal}`, '= 9')))
                assert.deepEqual(liveEdited.diagnostics, [])
                assert.deepEqual([findReturnPlan(liveEdited).value.type, findReturnPlan(liveEdited).value.value], ['Number', 9])

                // Detached save recovers resolved scalar, preserves skipped state, decisions, comments, and round-trips stably
                const detached = { ...compiled, vars: [] }
                const saved = unparse(detached)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.equal(findReturnPlan(reopened), null)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(saved.split('/* value */').length, 2)
                assert.equal(unparse(reopened), saved)

                const enabled = compile(enable(saved))
                assert.deepEqual(enabled.diagnostics, [])
                const ret = findReturnPlan(enabled)
                assert.ok(ret)
                assert.deepEqual([ret.value.type, ret.value.value], [expectedType, expectedValue])
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('preserves block-local lets, bare returns, and shared-part consensus across skipped and live uses', () => {
        const enable = source => source.replace('maybe(0)', 'maybe(1)')

        // Block-local let inside maybe(0) stays live; bare return stays bare
        const localCompiled = compile([
            'search synth',
            'let unused = 5',
            'maybe(0) {',
            '  let local = false',
            '  if (true) { return local } else { return }',
            '}',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(localCompiled.diagnostics, [])
        const localSaved = unparse({ ...localCompiled, vars: [] })
        assert.match(localSaved, /return local\b/)
        assert.match(localSaved, /else \{\s*return\s*\}/)
        const localEnabled = compile(enable(localSaved.replace('= false', '= true')))
        assert.deepEqual(localEnabled.diagnostics, [])
        assert.deepEqual([findReturnPlan(localEnabled).value.type, findReturnPlan(localEnabled).value.value], ['Boolean', true])
        assert.equal(unparse(compile(localSaved)), localSaved)

        // Shared part across skipped and live uses: common value recovers, conflicting values do not guess
        const sharedCompiled = compile([
            'search synth',
            'let v = 2',
            'part p { if (true) { return v } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(sharedCompiled.diagnostics, [])
        const sharedSaved = unparse({ ...sharedCompiled, vars: [] })
        assert.match(sharedSaved, /return 2\b/)
        assert.doesNotMatch(sharedSaved, /\bv\b/)
        assert.equal(unparse(compile(sharedSaved)), sharedSaved)

        const conflictCompiled = compile([
            'search synth',
            'let v = 2',
            'part p { if (true) { return v } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = 3',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(conflictCompiled.diagnostics, [])
        assert.match(unparse({ ...conflictCompiled, vars: [] }), /return v\b/)
    })
})

describe('detached vector returns in skipped scenes', () => {
    for (const [scope, body] of [
        ['statement', 'return /* result */ v'],
        ['branch', 'if (true) { return /* result */ v }'],
        ['nested', 'maybe(1) { return /* result */ v }']
    ]) {
        it(`restores the ${scope} vector only on re-enable`, () => {
            for (const values of [[0.25, 0.8], [-1, 0, 1], [0.123456, 0.4, 0.7, 1]]) {
                const name = `vec${values.length}`
                const literal = `${name}(${values.join(', ')})`
                const compiled = compile(`search synth\nlet v = ${literal}\nmaybe(0) { ${body} }\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const enable = source => {
                    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    return findReturnPlan(active).value
                }
                const live = unparse(compiled)
                assert.match(live, /return v\b/)
                const edited = enable(live.replace(`= ${literal}`, '= vec2(2, 3)'))
                assert.deepEqual(edited.args.map(arg => arg.value), [2, 3])
                const saved = unparse({ ...compiled, vars: [] })
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.equal(findReturnPlan(reopened), null)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(saved.split('/* result */').length, 2)
                assert.equal(unparse(reopened), saved)
                const restored = enable(saved)
                assert.equal(restored.type, 'Call')
                assert.equal(restored.name, name)
                assert.deepEqual(restored.args.map(arg => arg.value), values)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('leaves an unresolved skipped return untouched', () => {
        const compiled = compile('search synth\nmaybe(0) { return missing }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse(compiled)
        assert.match(saved, /return missing\b/)
        const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
        assert.deepEqual(active.diagnostics, [])
        assert.equal(findReturnPlan(active).value.type, 'Ident')
    })
})
