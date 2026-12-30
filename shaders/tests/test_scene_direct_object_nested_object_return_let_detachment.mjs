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

describe('detached flat scalar object-valued properties in direct object returns', () => {
    const cases = [
        {
            name: '{cfg: v} with {a: 1, b: true}',
            decl: 'let v = {a: 1, b: true}',
            editedDecl: 'let v = {a: 9, b: false}',
            expr: '{cfg: v}',
            prop: 'cfg',
            expectSaved: /return \{cfg: \{a: 1, b: true\}\}/,
            verifyReopened: val => {
                assert.equal(val?.type, 'Object')
                assert.equal(val?.properties?.a?.value, 1)
                assert.equal(val?.properties?.b?.value, true)
            },
            verifyEdited: val => {
                assert.equal(val?.type, 'Object')
                assert.equal(val?.properties?.a?.value, 9)
                assert.equal(val?.properties?.b?.value, false)
            }
        },
        {
            name: '{meta: v} with {label: "ok", weight: 0.5}',
            decl: 'let v = {label: "ok", weight: 0.5}',
            editedDecl: 'let v = {label: "hi", weight: 0.25}',
            expr: '{meta: v}',
            prop: 'meta',
            expectSaved: /return \{meta: \{label: "ok", weight: 0\.5\}\}/,
            verifyReopened: val => {
                assert.equal(val?.type, 'Object')
                assert.equal(val?.properties?.label?.value, 'ok')
                assert.equal(val?.properties?.weight?.value, 0.5)
            },
            verifyEdited: val => {
                assert.equal(val?.type, 'Object')
                assert.equal(val?.properties?.label?.value, 'hi')
                assert.equal(val?.properties?.weight?.value, 0.25)
            }
        }
    ]

    for (const entry of cases) {
        it(`preserves detached object property in top-level compiled return ${entry.name} with comments`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                '// before return',
                `return /* inline */ ${entry.expr}`,
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace(/^let v = .+$/m, entry.editedDecl))
            entry.verifyEdited(findReturn(edited).value.properties[entry.prop])

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)
            assert.equal(saved.split('// before return').length, 2)
            assert.equal(saved.split('/* inline */').length, 2)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, 'Object')
            entry.verifyReopened(findReturn(reopened).value.properties[entry.prop])
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached object property in compiled if (true) return ${entry.name}`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'if (true) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            entry.verifyReopened(findReturn(reopened).value.properties[entry.prop])
            assert.equal(unparse(reopened), saved)
        })

        it(`preserves detached object property in active maybe(1) return ${entry.name}`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(1) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace(/^let v = .+$/m, entry.editedDecl))
            entry.verifyEdited(findReturn(edited).value.properties[entry.prop])

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            entry.verifyReopened(findReturn(reopened).value.properties[entry.prop])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)
        })

        it(`preserves detached object property in skipped maybe(0) return ${entry.name} without taking skipped branches`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(0) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            assert.deepEqual(reopened.plans[0].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            const enabled = program(enable(saved))
            entry.verifyReopened(findReturn(enabled).value.properties[entry.prop])
        })
    }

    it('preserves partial visibility, inner comments, local scope, no-source plans, shared-use consensus, and excludes deeper nesting or literal inner leaves', () => {
        // Partial inner scalar visibility in compiled and structured returns
        const partial = program([
            'search synth',
            'let n = 4',
            'let v = {a: n, b: true}',
            'maybe(1) { return {cfg: v} }',
            'render(o0)'
        ].join('\n'))
        const keepInner = unparse({ ...partial, vars: partial.vars.filter(x => x.name === 'n') })
        assert.match(keepInner, /return \{cfg: \{a: n, b: true\}\}/)
        assert.equal(findReturn(program(keepInner.replace('let n = 4', 'let n = 8')))?.value?.properties?.cfg?.properties?.a?.value, 8)
        const dropAll = unparse({ ...partial, vars: [] })
        assert.match(dropAll, /return \{cfg: \{a: 4, b: true\}\}/)
        assert.equal(unparse(program(dropAll)), dropAll)

        // Inner property comment stays idempotent
        const commented = program([
            'search synth',
            'let v = {a: 1, b: true}',
            'return {/* cfg */ cfg: v}',
            'render(o0)'
        ].join('\n'))
        const commentSaved = unparse({ ...commented, vars: [] })
        assert.equal(commentSaved.split('/* cfg */').length, 2)
        assert.match(commentSaved, /cfg: \{a: 1, b: true\}/)
        assert.doesNotMatch(commentSaved, /\bv\b/)
        assert.equal(findReturn(program(commentSaved))?.value?.properties?.cfg?.properties?.a?.value, 1)
        assert.equal(unparse(program(commentSaved)), commentSaved)

        // Local shadowing in compiled if/else and structured maybe
        const scopedCompiled = program([
            'search synth',
            'let v = {a: 1, b: true}',
            'if (true) {',
            '  let v = {a: 2, b: false}',
            '  return {cfg: v}',
            '} else {',
            '  return {cfg: v}',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedSaved = unparse({ ...scopedCompiled, vars: [] })
        assert.match(scopedSaved, /let v = \{a: 2, b: false\}[\s\S]*return \{cfg: v\}[\s\S]*else \{[\s\S]*return \{cfg: \{a: 1, b: true\}\}/)
        assert.equal(unparse(program(scopedSaved)), scopedSaved)

        const scopedStructured = program([
            'search synth',
            'let v = {a: 1, b: true}',
            'maybe(1) {',
            '  if (false) { return {cfg: v} }',
            '  let v = {a: 2, b: false}',
            '  return {cfg: v}',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedStructSaved = unparse({ ...scopedStructured, vars: [] })
        assert.match(scopedStructSaved, /if \(false\) \{\s*return \{cfg: \{a: 1, b: true\}\}/)
        assert.match(scopedStructSaved, /let v = \{a: 2, b: false\}[\s\S]*return \{cfg: v\}/)
        assert.equal(unparse(program(scopedStructSaved)), scopedStructSaved)

        // No-source compiled return also recovers detached object property
        const noSource = program([
            'search synth',
            'let v = {a: 1, b: true}',
            'return {cfg: v}',
            'render(o0)'
        ].join('\n'))
        const strippedSaved = unparse({
            ...noSource,
            vars: [],
            plans: noSource.plans.map(p => ({ ...p, source: undefined }))
        })
        assert.match(strippedSaved, /return \{cfg: \{a: 1, b: true\}\}/)
        assert.equal(findReturn(program(strippedSaved))?.value?.properties?.cfg?.properties?.a?.value, 1)

        // Shared part across skipped and live uses: per-property consensus
        const sharedConflict = program([
            'search synth',
            'let v = {a: 1, b: true}',
            'let g = 0.5',
            'part p { if (true) { return {cfg: v, gain: g} } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = {a: 2, b: true}',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const conflictSaved = unparse({ ...sharedConflict, vars: [] })
        assert.match(conflictSaved, /return \{cfg: v, gain: 0\.5\}/)
        assert.doesNotMatch(conflictSaved, /\bg\b/)

        const sharedMatch = program([
            'search synth',
            'let v = {a: 1, b: true}',
            'part p { if (true) { return {cfg: v} } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = {a: 1, b: true}',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...sharedMatch, vars: [] })
        assert.match(matchSaved, /return \{cfg: \{a: 1, b: true\}\}/)
        assert.doesNotMatch(matchSaved, /\bv\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)

        // Deeper nesting, literal inner leaves, and whole aliases remain excluded
        const deeper = program([
            'search synth',
            'let inner = {x: 1}',
            'let v = {sub: inner}',
            'return {cfg: v}',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...deeper, vars: [] }), /return \{cfg: v\}/)

        const literalLeaf = program([
            'search synth',
            'let x = 2',
            'return {outer: {x: x}}',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...literalLeaf, vars: [] }), /return \{outer: \{x: x\}\}/)

        const wholeAlias = program([
            'search synth',
            'let v = {a: 1, b: true}',
            'let obj = {cfg: v}',
            'return obj',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...wholeAlias, vars: [] }), /return obj/)
    })
})
