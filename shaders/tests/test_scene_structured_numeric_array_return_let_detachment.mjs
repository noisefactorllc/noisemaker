import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function program(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    return compiled
}

function findReturn(compiled) {
    const visit = (plans) => {
        for (const plan of plans || []) {
            if (plan?.type === 'Return') return plan
            if (plan?.type === 'Branch') {
                const inThen = visit(plan.then)
                if (inThen) return inThen
                for (const branch of plan.elif || []) {
                    const inElif = visit(branch.then)
                    if (inElif) return inElif
                }
                const inElse = visit(plan.else)
                if (inElse) return inElse
            }
        }
        return null
    }
    return visit(compiled.plans)
}

function numericElements(returnPlan) {
    assert.equal(returnPlan?.value?.type, 'ArrayLiteral')
    return returnPlan.value.elements.map(el => {
        assert.equal(el.type, 'Number')
        return el.value
    })
}

describe('detached finite numeric array returns in structured scene bodies', () => {
    const arrayCases = [
        { label: '[1, 2, 3]', decl: 'let v = [1, 2, 3]', edited: 'let v = [4, 5]', expected: [1, 2, 3], editedExpected: [4, 5], pattern: /return \[1, 2, 3\]/ },
        { label: '[0, -2.5, 42]', decl: 'let v = [0, -2.5, 42]', edited: 'let v = [7]', expected: [0, -2.5, 42], editedExpected: [7], pattern: /return \[0, -2\.5, 42\]/ },
        { label: '[]', decl: 'let v = []', edited: 'let v = [9]', expected: [], editedExpected: [9], pattern: /return \[\]/ }
    ]

    for (const entry of arrayCases) {
        it(`preserves detached ${entry.label} inside active maybe(1) blocks with comments`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(1) {',
                '  // before array',
                '  return /* inline array */ v',
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /return v\b/)
            const edited = program(live.replace(/^let v = .+$/m, entry.edited))
            assert.deepEqual(numericElements(findReturn(edited)), entry.editedExpected)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.pattern)
            assert.doesNotMatch(saved, /return v\b/)
            assert.equal(saved.split('// before array').length, 2)
            assert.equal(saved.split('/* inline array */').length, 2)

            const reopened = program(saved)
            assert.deepEqual(numericElements(findReturn(reopened)), entry.expected)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached ${entry.label} inside skipped maybe(0) blocks without taking skipped branches`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(0) {',
                '  // skipped before',
                '  return /* skipped inline */ v',
                '}',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const live = unparse(compiled)
            assert.match(live, /return v\b/)
            const edited = program(enable(live.replace(/^let v = .+$/m, entry.edited)))
            assert.deepEqual(numericElements(findReturn(edited)), entry.editedExpected)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.pattern)
            assert.doesNotMatch(saved, /return v\b/)
            assert.equal(saved.split('// skipped before').length, 2)
            assert.equal(saved.split('/* skipped inline */').length, 2)

            const reopened = program(saved)
            assert.deepEqual(reopened.plans[0].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            const enabled = program(enable(saved))
            assert.deepEqual(numericElements(findReturn(enabled)), entry.expected)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves active part returns, local shadowing, shared-use consensus, and excludes nonnumeric or non-finite arrays', () => {
        // Active part body
        const inPart = program([
            'search synth',
            'let v = [1, 2, 3]',
            'part p {',
            '  if (true) {',
            '    return v',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const partSaved = unparse({ ...inPart, vars: [] })
        assert.match(partSaved, /return \[1, 2, 3\]/)
        assert.doesNotMatch(partSaved, /return v\b/)
        assert.deepEqual(numericElements(findReturn(program(partSaved))), [1, 2, 3])
        assert.equal(unparse(program(partSaved)), partSaved)

        // Block-local shadowing let stays visible and editable
        const shadowed = program([
            'search synth',
            'let v = [1, 2, 3]',
            'maybe(1) {',
            '  if (false) { return v }',
            '  let v = [8, 9]',
            '  return v',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSaved = unparse({ ...shadowed, vars: [] })
        assert.match(shadowSaved, /if \(false\) \{\s*return \[1, 2, 3\]/)
        assert.match(shadowSaved, /let v = \[8, 9\][\s\S]*return v/)
        assert.equal(unparse(program(shadowSaved)), shadowSaved)

        // Shared part across skipped and live uses: matching recovers, conflicting keeps return v
        const matchingShared = program([
            'search synth',
            'let v = [1, 2, 3]',
            'part p { if (true) { return v } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = [1, 2, 3]',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...matchingShared, vars: [] })
        assert.match(matchSaved, /return \[1, 2, 3\]/)
        assert.doesNotMatch(matchSaved, /return v\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)

        const conflictingShared = program([
            'search synth',
            'let v = [1, 2, 3]',
            'part p { if (true) { return v } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = [1, 2, 4]',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...conflictingShared, vars: [] }), /return v\b/)

        // Nonnumeric, nested, and non-finite arrays remain excluded
        for (const excluded of ['[1, "a"]', '[1, true]', '[1, 1 / 0]', '[[1, 2], [3, 4]]']) {
            const c = program(`search synth\nlet v = ${excluded}\nmaybe(1) { return v }\nrender(o0)`)
            assert.match(unparse({ ...c, vars: [] }), /return v\b/)
        }
    })
})
