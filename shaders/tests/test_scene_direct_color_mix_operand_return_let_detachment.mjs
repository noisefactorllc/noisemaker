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

describe('scalar inputs to returned colorMix operands', () => {
    for (const [label, wrap] of [['direct', expr => expr], ['inline', expr => '{c: ' + expr + '}']]) {
        for (const [expr, index, channel] of [
            ['colorMix(rgb(v, 0, 1), #ffffff, 0.5)', 0, 0],
            ['colorMix(rgba(0, 1, 0, v), #ffffff, 0.5)', 0, 3],
            ['colorMix(#ffffff, hsl(0, v, 1), 0.5)', 1, 1]
        ]) {
            for (const [name, body] of [
                ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'],
                ['active', 'maybe(1) { RETURN }'], ['skipped', 'maybe(0) { RETURN }'],
                ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
            ]) {
                it('retains ' + expr + ' in ' + label + ' ' + name + ' returns', () => {
                    const source = 'search synth\nlet v = 0.4\n' + body.replace('RETURN', 'return ' + wrap(expr)) + '\nrender(o0)'
                    const compiled = program(source)
                    const read = text => {
                        const node = findReturn(program(text.replace('maybe(0)', 'maybe(1)'))).value
                        const mix = node.properties?.c ?? node
                        assert.equal(mix.args[2].value, 0.5)
                        const input = mix.args[index].args[channel]
                        assert.equal(input.type, 'Number')
                        return input.value
                    }
                    const live = unparse(compiled)
                    assert.equal(read(live.replace('v = 0.4', 'v = 0.7')), 0.7)
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.equal(read(saved), 0.4)
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                })
            }
        }
        it('keeps ' + label + ' mix controls independent across local and shared bindings', () => {
            const stmt = 'return ' + wrap('colorMix(rgb(v, u, 0), b, a)')
            const build = body => program('search synth\nlet v = 0.4\nlet u = 0.2\nlet b = #ffffff\nlet a = 0.5\n' + body + '\nrender(o0)')
            const save = body => unparse({ ...build(body), vars: [] })
            const compiled = build(stmt)
            assert.match(unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'u') }),
                /colorMix\(rgb\(0\.4, u, 0\), #ffffff, 0\.5\)/)
            assert.match(save('if (true) { let v = 0.7\n' + stmt + ' }'), /rgb\(v, 0\.2, 0\)/)
            const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => save(part + 'let ' + decl + '\nuse(p, _id: "last")')
            assert.match(shared('v = 0.4'), /colorMix\(rgb\(0\.4, 0\.2, 0\), #ffffff, 0\.5\)/)
            assert.match(shared('v = 0.8'), /colorMix\(rgb\(v, 0\.2, 0\), #ffffff, 0\.5\)/)
            assert.match(shared('b = #000000'), /colorMix\(rgb\(0\.4, 0\.2, 0\), b, 0\.5\)/)
            assert.match(shared('a = 0.8'), /colorMix\(rgb\(0\.4, 0\.2, 0\), #ffffff, a\)/)
        })

        it('retains ' + label + ' component comments and signal amounts', () => {
            for (const fn of ['sin', 'snoise']) {
                const expr = 'colorMix(/* a */ hsl(0, v, 1), rgba(0, 1, 0, /* alpha */ v), /* amount */ ' + fn + '(v))'
                const compiled = program('search synth\nlet v = 0.4\nreturn ' + wrap(expr) + '\nrender(o0)')
                const saved = unparse({ ...compiled, vars: [] })
                for (const marker of ['/* a */', '/* alpha */', '/* amount */']) assert.equal(saved.split(marker).length, 2)
                const reopened = program(saved)
                const node = findReturn(reopened).value
                const args = (node.properties?.c ?? node).args
                assert.deepEqual([args[0].args[1].value, args[1].args[3].value, args[2].args[0].value], [0.4, 0.4, 0.4])
                assert.equal(args[2].name, fn)
                assert.equal(unparse(reopened), saved)
            }
        })

        it('preserves ' + label + ' named, malformed and deeper inputs', () => {
            for (const expr of [
                'colorMix(rgb(r: v, g: 0, b: 1), #ffffff, 0.5)',
                'colorMix(a: rgb(v, 0, 1), b: #ffffff, amount: 0.5)',
                'colorMix(rgb(v, 0), #ffffff, 0.5)',
                'colorMix(rgb(v, 0, 1), #ffffff, 0.5, rgb)',
                'colorMix(rgb(abs(sin(v)), 0, 1), #ffffff, 0.5)'
            ]) {
                const compiled = program('search synth\nlet v = 0.4\nreturn ' + wrap(expr) + '\nrender(o0)')
                assert.match(unparse({ ...compiled, vars: [] }), /\bv\b/)
            }
        })
        it('limits ' + label + ' color inputs to finite scalars, including source-free returns', () => {
            const expr = wrap('colorMix(rgb(v, bad, m), #ffffff, 0.5)')
            const compiled = program('search synth\nlet v = 0.4\nlet bad = 1 / 0\nlet m = midi(channel: 3)\nreturn ' + expr + '\nrender(o0)')
            assert.match(unparse({ ...compiled, vars: [] }), /rgb\(0\.4, bad, m\)/)
            const simple = program('search synth\nlet v = 0.4\nreturn ' + wrap('colorMix(#ffffff, rgb(0, v, 1), 0.5)') + '\nrender(o0)')
            const plans = simple.plans.map(plan => ({ ...plan, source: undefined }))
            const saved = unparse({ ...simple, plans, ast: undefined, vars: [] })
            assert.match(saved, /rgb\(0, 0\.4, 1\)/)
            assert.equal(unparse(program(saved)), saved)
        })
    }
})

describe('detached snoise inputs in colorMix operands', () => {
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => inline ? '{ /* prop */ c: ' + expr + ' }' : expr
        const readMix = text => {
            const node = findReturn(program(text.replace('maybe(0)', 'maybe(1)'))).value
            return inline ? node.properties.c : node
        }
        const values = text => {
            const args = readMix(text).args
            return [args[2].value, ...args[0].args[0].args.map(arg => arg.value),
                ...args[1].args[3].args.map(arg => arg.value)]
        }
        for (const [name, body] of [
            ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
            ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('restores both operands of ' + shape + ' ' + name + ' returns', () => {
                const statement = 'return /* root */ ' + wrap(
                    'colorMix(rgb(/* red */ snoise(/* base */ v), 0, 1), rgba(0, 1, 0, /* alpha */ snoise(u, v, 3, 4)), 0.5)')
                const compiled = program('search synth\nlet v = 0.4\nlet u = 2\n' +
                    body.replace('RETURN', statement) + '\nrender(o0)')
                const live = unparse(compiled)
                assert.deepEqual(values(live.replace('v = 0.4', 'v = 0.7')), [0.5, 0.7, 2, 0.7, 3, 4])
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'u') })
                assert.deepEqual(values(partial.replace('u = 2', 'u = 3')), [0.5, 0.4, 3, 0.4, 3, 4])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(values(saved), [0.5, 0.4, 2, 0.4, 3, 4])
                for (const marker of statement.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                const reopened = program(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            })
        }

        const statement = component => 'return ' + wrap('colorMix(#ffffff, hsl(0, ' + component + ', 1), 0.5)')

        it('matches ' + shape + ' operand agreement across skipped and active uses', () => {
            const save = value => {
                const compiled = program('search synth\nlet v = 0.4\npart p { if (true) { ' +
                    statement('snoise(v)') + ' } }\nmaybe(0) { use(p, _id: "first") }\nlet v = ' +
                    value + '\nuse(p, _id: "last")\nrender(o0)')
                return unparse({ ...compiled, vars: [] })
            }
            assert.match(save(0.4), /snoise\(0\.4\)/)
            assert.match(save(0.7), /snoise\(v\)/)
        })

        it('keeps only conflicting operand arguments attached in ' + shape + ' parts', () => {
            for (const value of ['3', '1 / 0']) {
                const compiled = program('search synth\nlet v = 0.4\nlet u = 2\npart p { if (true) { ' +
                    statement('snoise(v, u)') + ' } }\nmaybe(0) { use(p, _id: "first") }\nlet u = ' +
                    value + '\nuse(p, _id: "last")\nrender(o0)')
                assert.match(unparse({ ...compiled, vars: [] }), /snoise\(0\.4, u\)/)
            }
        })

        it('keeps ' + shape + ' source-free operands and honors visible lets', () => {
            const compiled = program('search synth\nlet v = 0.4\n' + statement('snoise(1, v)') + '\nrender(o0)')
            const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
            const saved = unparse({ ...compiled, plans, vars: [], ast: undefined })
            assert.equal(readMix(saved).args[1].args[1].args[1].value, 0.4)
            assert.match(unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['v'] }), /snoise\(1, v\)/)
        })

        it('preserves ' + shape + ' local names, non-finite inputs and unsupported operand calls', () => {
            for (const body of [
                'if (true) { let v = 0.7\n' + statement('snoise(v)') + ' }',
                'let v = 1 / 0\n' + statement('snoise(v)'),
                statement('snoise(x: v)'), statement('snoise(v, 1, 2, 3, 4)'),
                statement('sin(snoise(v))'), statement('snoise(sin(v))'), statement('snoise(snoise(v))')
            ]) {
                const compiled = program('search synth\nlet v = 0.4\n' + body + '\nrender(o0)')
                assert.match(unparse({ ...compiled, vars: [] }), /(?:snoise|sin)\((?:x: )?v\b/)
            }
        })
    }
})
