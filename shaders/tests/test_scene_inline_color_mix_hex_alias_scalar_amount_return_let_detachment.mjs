import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function findReturnPlan(compiled) {
    const visit = plans => {
        for (const plan of plans || []) {
            if (plan.type === 'Return') return plan
            const inner = visit(plan.then) || visit(plan.else)
            if (inner) return inner
            for (const branch of plan.elif || []) {
                const found = visit(branch.then)
                if (found) return found
            }
        }
        return null
    }
    return visit(compiled.plans)
}

function readInlineColorMix(source, key = 'c') {
    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const value = findReturnPlan(active)?.value
    const call = value?.properties?.[key]
    assert.equal(call?.type, 'Call')
    assert.equal(call.name, 'colorMix')
    assert.equal(call.args?.length, 3)
    return call
}

function stripSources(compiled) {
    const clear = plans => (plans || []).map(plan => ({
        ...plan,
        source: undefined,
        then: plan.then ? clear(plan.then) : undefined,
        else: plan.else ? clear(plan.else) : undefined,
        elif: plan.elif ? plan.elif.map(branch => ({ ...branch, then: clear(branch.then) })) : undefined
    }))
    return { ...compiled, ast: undefined, plans: clear(compiled.plans) }
}

describe('detached inline colorMix hex color aliases with scalar amount aliases', () => {
    const cases = [
        {
            name: 'paired hex color aliases with scalar amount alias',
            vars: ['let a = #ffffff', 'let b = #000000', 'let x = 0.8', 'let o = 5'],
            expr: 'colorMix(/* first */ a, /* second */ b, /* amt */ x /* end */)',
            pattern: /colorMix\(\s*\/\* first \*\/\s*#ffffff,\s*\/\* second \*\/\s*#000000,\s*\/\* amt \*\/\s*0\.8\s*\/\* end \*\/\s*\)/,
            markers: ['/* first */', '/* second */', '/* amt */', '/* end */'],
            forbidden: /\b(a|b|x)\b/,
            verify(call) {
                assert.equal(call.args[0].type, 'Color')
                assert.equal(call.args[1].type, 'Color')
                assert.equal(call.args[2].value, 0.8)
            }
        },
        {
            name: 'first hex color alias opposite literal hex with scalar amount alias',
            vars: ['let a = #ffffff', 'let x = 0.8', 'let o = 5'],
            expr: 'colorMix(/* first */ a, /* second */ #000000, /* amt */ x /* end */)',
            pattern: /colorMix\(\s*\/\* first \*\/\s*#ffffff,\s*\/\* second \*\/\s*#000000,\s*\/\* amt \*\/\s*0\.8\s*\/\* end \*\/\s*\)/,
            markers: ['/* first */', '/* second */', '/* amt */', '/* end */'],
            forbidden: /\b(a|x)\b/,
            verify(call) {
                assert.equal(call.args[0].type, 'Color')
                assert.equal(call.args[1].type, 'Color')
                assert.equal(call.args[2].value, 0.8)
            }
        },
        {
            name: 'second hex color alias opposite literal hex with scalar amount alias',
            vars: ['let a = #ffffff', 'let x = 0.8', 'let o = 5'],
            expr: 'colorMix(/* first */ #000000, /* second */ a, /* amt */ x /* end */)',
            pattern: /colorMix\(\s*\/\* first \*\/\s*#000000,\s*\/\* second \*\/\s*#ffffff,\s*\/\* amt \*\/\s*0\.8\s*\/\* end \*\/\s*\)/,
            markers: ['/* first */', '/* second */', '/* amt */', '/* end */'],
            forbidden: /\b(a|x)\b/,
            verify(call) {
                assert.equal(call.args[0].type, 'Color')
                assert.equal(call.args[1].type, 'Color')
                assert.equal(call.args[2].value, 0.8)
            }
        },
        {
            name: 'paired alpha hex color aliases with scalar amount alias',
            vars: ['let a = #11223344', 'let b = #55667788', 'let x = 0.25', 'let o = 5'],
            expr: 'colorMix(/* first */ a, /* second */ b, /* amt */ x /* end */)',
            pattern: /colorMix\(\s*\/\* first \*\/\s*#11223344,\s*\/\* second \*\/\s*#55667788,\s*\/\* amt \*\/\s*0\.25\s*\/\* end \*\/\s*\)/,
            markers: ['/* first */', '/* second */', '/* amt */', '/* end */'],
            forbidden: /\b(a|b|x)\b/,
            verify(call) {
                assert.equal(call.args[0].type, 'Color')
                assert.equal(call.args[1].type, 'Color')
                assert.equal(call.args[2].value, 0.25)
            }
        }
    ]

    const scopes = [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) {\n  RETURN\n}'],
        ['active maybe', 'maybe(1) {\n  RETURN\n}'],
        ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
        ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
        ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
    ]

    for (const entry of cases) {
        it(`retains ${entry.name} in inline returns across all scopes`, () => {
            for (const [scopeName, body] of scopes) {
                const wrap = expr => `// before return\nreturn /* root */ { /* prop */ c: /* call */ ${expr}, other: o }`
                const source = ['search synth', ...entry.vars, body.replace('RETURN', wrap(entry.expr)), 'render(o0)'].join('\n')
                const original = compile(source)
                assert.deepEqual(original.diagnostics, [], scopeName)

                const variants = body.includes('maybe') || body.includes('part')
                    ? [original]
                    : [original, structuredClone(original)]
                for (const compiled of variants) {
                    const live = unparse(compiled)
                    entry.verify(readInlineColorMix(live))

                    const saved = unparse({ ...compiled, vars: [] })
                    assert.doesNotMatch(saved, entry.forbidden, `${scopeName} detached`)
                    entry.verify(readInlineColorMix(saved))
                    assert.match(saved, /other: 5/, `${scopeName} sibling`)

                    if (compiled === original) {
                        assert.match(saved, entry.pattern, `${scopeName} saved`)
                        assert.equal(saved.split('// before return').length, 2, `${scopeName} leading`)
                        for (const marker of [...entry.markers, '/* root */', '/* prop */', '/* call */']) {
                            assert.equal(saved.split(marker).length, 2, `${scopeName} ${marker}`)
                        }
                    }

                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [], `${scopeName} reopened`)
                    if (body.includes('maybe(0)')) {
                        assert.equal(findReturnPlan(reopened), null, `${scopeName} still skipped`)
                    }
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions, `${scopeName} decisions`)
                    assert.equal(unparse(reopened), saved, `${scopeName} stable`)
                    assert.equal(unparse(compiled), live, `${scopeName} unmutated`)
                }
            }
        })
    }

    it('preserves live edits, partial visibility, source-free plans, signed zero, local bindings, and shared parts', () => {
        const compiled = compile([
            'search synth',
            'let a = #ffffff',
            'let b = #000000',
            'let x = 0.8',
            'let o = 5',
            'return { c: colorMix(a, b, x), other: o }',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(compiled.diagnostics, [])

        const live = unparse(compiled)
        const edited = readInlineColorMix(live.replace('x = 0.8', 'x = 0.35'))
        assert.equal(edited.args[2].value, 0.35, 'live x edit')

        for (const subject of [compiled, stripSources(compiled)]) {
            const keepA = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'a') })
            assert.ok(keepA.includes('colorMix(a, #000000, 0.8)'), `keepA: ${keepA}`)
            assert.doesNotMatch(keepA, /\b(b|x)\b/, 'keepA drops b,x')

            const keepB = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'b') })
            assert.ok(keepB.includes('colorMix(#ffffff, b, 0.8)'), `keepB: ${keepB}`)
            assert.doesNotMatch(keepB, /\b(a|x)\b/, 'keepB drops a,x')

            const keepX = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'x') })
            assert.ok(keepX.includes('colorMix(#ffffff, #000000, x)'), `keepX: ${keepX}`)
            assert.doesNotMatch(keepX, /\b(a|b)\b/, 'keepX drops a,b')

            const saved = unparse({ ...subject, vars: [] })
            assert.ok(saved.includes('colorMix(#ffffff, #000000, 0.8)'), `full detach: ${saved}`)
            assert.match(saved, /other: 5/, 'sibling detached')
            assert.equal(unparse(compile(saved)), saved, 'stable')
        }

        const negZero = compile('search synth\nlet a = #ffffff\nlet b = #000000\nlet x = -0\nlet o = 5\nreturn { c: colorMix(a, b, x), other: o }\nrender(o0)')
        assert.deepEqual(negZero.diagnostics, [])
        const negCall = readInlineColorMix(unparse({ ...negZero, vars: [] }))
        assert.ok(Object.is(negCall.args[2].value, -0), 'negZero amount')

        const localOnly = compile('search synth\nlet o = 5\nif (true) {\n  let a = #ffffff\n  let b = #000000\n  let x = 0.8\n  return { c: colorMix(a, b, x), other: o }\n}\nrender(o0)')
        assert.deepEqual(localOnly.diagnostics, [])
        const localSaved = unparse({ ...localOnly, vars: [] })
        assert.ok(localSaved.includes('colorMix(a, b, x)'), `local stays: ${localSaved}`)
        assert.match(localSaved, /other: 5/, 'local sibling detached')
        assert.equal(unparse(compile(localSaved)), localSaved, 'local stable')

        const shared = overrideLines => {
            const program = compile([
                'search synth',
                'let a = #ffffff',
                'let b = #000000',
                'let x = 0.8',
                'let o = 5',
                'part p { if (true) { return { c: colorMix(a, b, x), other: o } } }',
                'maybe(0) { use(p, _id: "first") }',
                ...overrideLines,
                'use(p, _id: "second")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.ok(shared([]).includes('colorMix(#ffffff, #000000, 0.8)'), 'shared agree')
        assert.ok(shared(['let a = #ff0000']).includes('colorMix(a, #000000, 0.8)'), 'shared a-disagree')
        assert.ok(shared(['let x = 0.2']).includes('colorMix(#ffffff, #000000, x)'), 'shared x-disagree')
    })

    it('requires matching bindings on tampered plans and preserves exclusions', () => {
        const tamperedA = compile('search synth\nlet a = #ffffff\nlet b = #000000\nlet x = 0.8\nreturn { c: colorMix(a, b, x) }\nrender(o0)')
        assert.deepEqual(tamperedA.diagnostics, [])
        findReturnPlan(tamperedA).value.properties.c.args[0]._varRef = 'other'
        assert.match(unparse({ ...tamperedA, vars: [] }), /colorMix\(a, #000000, 0\.8\)/)

        const tamperedX = compile('search synth\nlet a = #ffffff\nlet b = #000000\nlet x = 0.8\nreturn { c: colorMix(a, b, x) }\nrender(o0)')
        assert.deepEqual(tamperedX.diagnostics, [])
        findReturnPlan(tamperedX).value.properties.c.args[2]._varRef = 'other'
        assert.match(unparse({ ...tamperedX, vars: [] }), /colorMix\(#ffffff, #000000, x\)/)

        const excluded = [
            ['non-finite amount', 'let a = #ffffff\nlet b = #000000\nlet x = 1 / 0\nreturn { c: colorMix(a, b, x) }', /colorMix\(a, b, x\)/],
            ['automation amount', 'let a = #ffffff\nlet b = #000000\nlet m = midi(channel: 3)\nreturn { c: colorMix(a, b, m) }', /colorMix\(a, b, m\)/],
            ['4-arg inline colorMix', 'let a = #ffffff\nlet b = #000000\nlet x = 0.8\nreturn { c: colorMix(a, b, x, oklab) }', /colorMix\(a, b, x, oklab\)/],
            ['kwarg space inline colorMix', 'let a = #ffffff\nlet b = #000000\nlet x = 0.8\nreturn { c: colorMix(a, b, x, space: oklab) }', /colorMix\(\s*space: oklab,\s*a,\s*b,\s*x\s*\)/],
            ['named colorMix args', 'let a = #ffffff\nlet b = #000000\nlet x = 0.8\nreturn { c: colorMix(a: a, b: b, amount: x) }', /a: a/],
            ['whole colorMix alias in inline object', 'let a = #ffffff\nlet b = #000000\nlet x = 0.8\nlet m = colorMix(a, b, x)\nreturn { c: m }', /c: m/],
            ['nested object colorMix', 'let a = #ffffff\nlet b = #000000\nlet x = 0.8\nreturn { outer: { c: colorMix(a, b, x) } }', /colorMix\(a, b, x\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
