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

describe('detached color operands in direct colorMix returns', () => {
    const cases = [
        {
            name: 'positional colorMix(v, #112233, 0.5) with alpha #0080ff80',
            decl: 'let v = #0080ff80',
            editedDecl: 'let v = #ff400040',
            expr: 'colorMix(v, #112233, 0.5)',
            expectSaved: /return colorMix\(#0080ff80, #112233, 0\.5\)/,
            verifyReopened: val => {
                assert.equal(val?.type, 'Call')
                assert.equal(val?.name, 'colorMix')
                assert.equal(val?.args?.[0]?.type, 'Color')
                assert.ok(Math.abs(val.args[0].value[1] - 128 / 255) < 1e-6)
                assert.ok(Math.abs(val.args[0].value[3] - 128 / 255) < 1e-6)
            },
            verifyEdited: val => {
                assert.equal(val?.args?.[0]?.type, 'Color')
                assert.ok(Math.abs(val.args[0].value[0] - 1) < 1e-6)
                assert.ok(Math.abs(val.args[0].value[3] - 64 / 255) < 1e-6)
            }
        },
        {
            name: 'positional second operand colorMix(#112233, v, 0.25) with #33cc66cc',
            decl: 'let v = #33cc66cc',
            editedDecl: 'let v = #22446680',
            expr: 'colorMix(#112233, v, 0.25)',
            expectSaved: /return colorMix\(#112233, #33cc66cc, 0\.25\)/,
            verifyReopened: val => {
                assert.equal(val?.args?.[1]?.type, 'Color')
                assert.ok(Math.abs(val.args[1].value[1] - 0xcc / 255) < 1e-6)
                assert.ok(Math.abs(val.args[1].value[3] - 0xcc / 255) < 1e-6)
            },
            verifyEdited: val => {
                assert.equal(val?.args?.[1]?.type, 'Color')
                assert.ok(Math.abs(val.args[1].value[0] - 0x22 / 255) < 1e-6)
                assert.ok(Math.abs(val.args[1].value[3] - 0x80 / 255) < 1e-6)
            }
        },
        {
            name: 'named colorMix(a: v, b: #112233, amount: 0.5) with alpha #0080ff80',
            decl: 'let v = #0080ff80',
            editedDecl: 'let v = #ff008040',
            expr: 'colorMix(a: v, b: #112233, amount: 0.5)',
            expectSaved: /a: #0080ff80[\s\S]*b: #112233[\s\S]*amount: 0\.5/,
            verifyReopened: val => {
                assert.equal(val?.kwargs?.a?.type, 'Color')
                assert.ok(Math.abs(val.kwargs.a.value[2] - 1) < 1e-6)
                assert.ok(Math.abs(val.kwargs.a.value[3] - 128 / 255) < 1e-6)
            },
            verifyEdited: val => {
                assert.equal(val?.kwargs?.a?.type, 'Color')
                assert.ok(Math.abs(val.kwargs.a.value[0] - 1) < 1e-6)
                assert.ok(Math.abs(val.kwargs.a.value[3] - 64 / 255) < 1e-6)
            }
        },
        {
            name: 'named second operand colorMix(a: #112233, b: v, amount: 0.5)',
            decl: 'let v = #4488cc99',
            editedDecl: 'let v = #884422ff',
            expr: 'colorMix(a: #112233, b: v, amount: 0.5)',
            expectSaved: /a: #112233[\s\S]*b: #4488cc99[\s\S]*amount: 0\.5/,
            verifyReopened: val => {
                assert.equal(val?.kwargs?.b?.type, 'Color')
                assert.ok(Math.abs(val.kwargs.b.value[0] - 0x44 / 255) < 1e-6)
                assert.ok(Math.abs(val.kwargs.b.value[3] - 0x99 / 255) < 1e-6)
            },
            verifyEdited: val => {
                assert.equal(val?.kwargs?.b?.type, 'Color')
                assert.ok(Math.abs(val.kwargs.b.value[0] - 0x88 / 255) < 1e-6)
                assert.ok(Math.abs(val.kwargs.b.value[3] - 1) < 1e-6)
            }
        }
    ]

    for (const entry of cases) {
        it(`preserves detached color operand in top-level compiled return ${entry.name} with comments`, () => {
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
            entry.verifyEdited(findReturn(edited).value)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)
            assert.equal(saved.split('// before return').length, 2)
            assert.equal(saved.split('/* inline */').length, 2)

            const reopened = program(saved)
            entry.verifyReopened(findReturn(reopened).value)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached color operand in compiled if (true) return ${entry.name}`, () => {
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
            entry.verifyReopened(findReturn(reopened).value)
            assert.equal(unparse(reopened), saved)
        })

        it(`preserves detached color operand in active maybe(1) return ${entry.name}`, () => {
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
            entry.verifyEdited(findReturn(edited).value)

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            entry.verifyReopened(findReturn(reopened).value)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)
        })

        it(`preserves detached color operand in skipped maybe(0) return ${entry.name} without taking skipped branches`, () => {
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
            entry.verifyReopened(findReturn(enabled).value)
        })
    }

    it('preserves partial removal, inner comments, local scope, no-source plans, shared-use consensus, and excludes space controls', () => {
        // Partial removal: keep b visible while detaching a (positional and named)
        const partialPos = program([
            'search synth',
            'let a = #0080ff80',
            'let b = #112233',
            'return colorMix(a, b, 0.5)',
            'render(o0)'
        ].join('\n'))
        const keepB = unparse({ ...partialPos, vars: partialPos.vars.filter(x => x.name === 'b') })
        assert.match(keepB, /return colorMix\(#0080ff80, b, 0\.5\)/)
        assert.ok(Math.abs(findReturn(program(keepB.replace('#112233', '#ffffff')))?.value?.args?.[1]?.value?.[0] - 1) < 1e-6)
        const dropBothPos = unparse({ ...partialPos, vars: [] })
        assert.match(dropBothPos, /return colorMix\(#0080ff80, #112233, 0\.5\)/)
        assert.equal(unparse(program(dropBothPos)), dropBothPos)

        // Inner argument comments in positional and named calls stay idempotent
        const commentedPos = program([
            'search synth',
            'let a = #0080ff80',
            'return colorMix(/* first */ a, #112233, 0.5)',
            'render(o0)'
        ].join('\n'))
        const commentPosSaved = unparse({ ...commentedPos, vars: [] })
        assert.equal(commentPosSaved.split('/* first */').length, 2)
        assert.match(commentPosSaved, /#0080ff80/)
        assert.doesNotMatch(commentPosSaved, /\ba\b/)
        assert.equal(unparse(program(commentPosSaved)), commentPosSaved)

        const commentedNamed = program([
            'search synth',
            'let a = #0080ff80',
            'let b = #112233',
            'maybe(1) { return colorMix(/* first */ a: a, /* second */ b: b, amount: 0.5) }',
            'render(o0)'
        ].join('\n'))
        const commentNamedSaved = unparse({ ...commentedNamed, vars: [] })
        assert.equal(commentNamedSaved.split('/* first */').length, 2)
        assert.equal(commentNamedSaved.split('/* second */').length, 2)
        assert.match(commentNamedSaved, /a: #0080ff80/)
        assert.match(commentNamedSaved, /b: #112233/)
        assert.equal(unparse(program(commentNamedSaved)), commentNamedSaved)

        // Local shadowing in compiled if/else and structured maybe
        const scopedCompiled = program([
            'search synth',
            'let c = #0080ff80',
            'if (true) {',
            '  let c = #ff0000',
            '  return colorMix(c, #112233, 0.5)',
            '} else {',
            '  return colorMix(c, #112233, 0.5)',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedSaved = unparse({ ...scopedCompiled, vars: [] })
        assert.match(scopedSaved, /let c = #ff0000[\s\S]*return colorMix\(c, #112233, 0\.5\)[\s\S]*else \{[\s\S]*return colorMix\(#0080ff80, #112233, 0\.5\)/)
        assert.equal(unparse(program(scopedSaved)), scopedSaved)

        const scopedStructured = program([
            'search synth',
            'let c = #0080ff80',
            'maybe(1) {',
            '  if (false) { return colorMix(c, #112233, 0.5) }',
            '  let c = #ff0000',
            '  return colorMix(c, #112233, 0.5)',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedStructSaved = unparse({ ...scopedStructured, vars: [] })
        assert.match(scopedStructSaved, /if \(false\) \{\s*return colorMix\(#0080ff80, #112233, 0\.5\)/)
        assert.match(scopedStructSaved, /let c = #ff0000[\s\S]*return colorMix\(c, #112233, 0\.5\)/)
        assert.equal(unparse(program(scopedStructSaved)), scopedStructSaved)

        // No-source compiled return also recovers detached color operand
        const noSource = program([
            'search synth',
            'let v = #0080ff80',
            'return colorMix(v, #112233, 0.5)',
            'render(o0)'
        ].join('\n'))
        const strippedSaved = unparse({
            ...noSource,
            vars: [],
            plans: noSource.plans.map(p => ({ ...p, source: undefined }))
        })
        assert.match(strippedSaved, /return colorMix\(#0080ff80, #112233, 0\.5\)/)
        assert.equal(unparse(program(strippedSaved)), strippedSaved)

        // Shared part across skipped and live uses: per-operand consensus (alpha disagreement keeps a, recovers matching b)
        const sharedConflict = program([
            'search synth',
            'let a = #0080ff80',
            'let b = #112233',
            'part p { if (true) { return colorMix(a, b, 0.5) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let a = #0080ffff',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const conflictSaved = unparse({ ...sharedConflict, vars: [] })
        assert.match(conflictSaved, /return colorMix\(a, #112233, 0\.5\)/)
        assert.doesNotMatch(conflictSaved, /\bb\b/)

        const sharedMatch = program([
            'search synth',
            'let a = #0080ff80',
            'let b = #112233',
            'part p { if (true) { return colorMix(a: a, b: b, amount: 0.5) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let a = #0080ff80',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...sharedMatch, vars: [] })
        assert.match(matchSaved, /a: #0080ff80/)
        assert.match(matchSaved, /b: #112233/)
        assert.equal(unparse(program(matchSaved)), matchSaved)

        // Space control remains excluded while color operands and amount recover together
        const withSpace = program([
            'search synth',
            'let a = #0080ff80',
            'let t = 0.25',
            'let sp = colorSpace.oklab',
            'maybe(1) { return colorMix(a: a, b: #112233, amount: t, space: sp) }',
            'render(o0)'
        ].join('\n'))
        const spaceSaved = unparse({ ...withSpace, vars: [] })
        assert.match(spaceSaved, /a: #0080ff80/)
        assert.match(spaceSaved, /amount: 0\.25/)
        assert.match(spaceSaved, /space: sp/)
    })
})
