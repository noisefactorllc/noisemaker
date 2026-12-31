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

function readReturnColorMix(source, inline = false, key = 'c') {
    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const value = findReturnPlan(active)?.value
    const call = inline ? value?.properties?.[key] : value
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

describe('detached whole colorMix aliases with inline scalar rgb endpoints in direct and inline returns', () => {
    const cases = [
        {
            name: 'colorMix with literal inline rgb endpoints and scalar amount v',
            vars: ['let x = 0.8', 'let v = 0.4', 'let a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), v)'],
            expected: 'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), 0.4)',
            forbidden: /\b(a|v|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'rgb')
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [1, 0, 0])
                assert.equal(call.args[1].name, 'rgb')
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0, 1, 0])
                assert.equal(call.args[2].value, 0.4)
            }
        },
        {
            name: 'colorMix with scalar ref inline rgb endpoint and literal amount',
            vars: ['let x = 0.8', 'let v = 0.4', 'let a = colorMix(rgb(x, 0, 0), rgb(0, 1, 0), 0.5)'],
            expected: 'colorMix(rgb(0.8, 0, 0), rgb(0, 1, 0), 0.5)',
            forbidden: /\b(a|v|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'rgb')
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [0.8, 0, 0])
                assert.equal(call.args[1].name, 'rgb')
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0, 1, 0])
                assert.equal(call.args[2].value, 0.5)
            }
        },
        {
            name: 'colorMix with scalar refs in both inline rgb endpoints and scalar amount v',
            vars: ['let x = 0.8', 'let v = 0.4', 'let a = colorMix(rgb(x, 0, 0), rgb(0, v, 0), v)'],
            expected: 'colorMix(rgb(0.8, 0, 0), rgb(0, 0.4, 0), 0.4)',
            forbidden: /\b(a|v|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'rgb')
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [0.8, 0, 0])
                assert.equal(call.args[1].name, 'rgb')
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0, 0.4, 0])
                assert.equal(call.args[2].value, 0.4)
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

    for (const [inline, mode, wrap] of [
        [false, 'direct', () => '// before return\nreturn /* val */ a'],
        [true, 'inline', () => '// before return\nreturn /* root */ { /* prop */ c: /* val */ a, other: o }']
    ]) {
        for (const entry of cases) {
            it(`retains ${entry.name} in ${mode} returns across all scopes`, () => {
                for (const [scopeName, body] of scopes) {
                    const decls = inline ? [...entry.vars, 'let o = 5'] : entry.vars
                    const source = ['search synth', ...decls, body.replace('RETURN', wrap()), 'render(o0)'].join('\n')
                    const original = compile(source)
                    assert.deepEqual(original.diagnostics, [], `${mode} ${scopeName}`)

                    const variants = body.includes('maybe') || body.includes('part')
                        ? [original]
                        : [original, structuredClone(original)]
                    for (const compiled of variants) {
                        const live = unparse(compiled)
                        entry.verify(readReturnColorMix(live, inline))

                        const saved = unparse({ ...compiled, vars: [] })
                        assert.doesNotMatch(saved, entry.forbidden, `${mode} ${scopeName} detached`)
                        entry.verify(readReturnColorMix(saved, inline))
                        if (inline) assert.match(saved, /other: 5/, `${mode} ${scopeName} sibling`)

                        if (compiled === original) {
                            const expectedLine = inline ? `c: ${entry.expected}` : `return ${entry.expected}`
                            assert.ok(saved.includes(expectedLine), `${mode} ${scopeName} saved:\n${saved}`)
                            assert.equal(saved.split('// before return').length, 2, `${mode} ${scopeName} leading`)
                            assert.equal(saved.split('/* val */').length, 2, `${mode} ${scopeName} val`)
                            if (inline) {
                                for (const marker of ['/* root */', '/* prop */']) {
                                    assert.equal(saved.split(marker).length, 2, `${mode} ${scopeName} ${marker}`)
                                }
                            }
                        }

                        const reopened = compile(saved)
                        assert.deepEqual(reopened.diagnostics, [], `${mode} ${scopeName} reopened`)
                        if (body.includes('maybe(0)')) {
                            assert.equal(findReturnPlan(reopened), null, `${mode} ${scopeName} still skipped`)
                        }
                        assert.deepEqual(reopened.compileDecisions, original.compileDecisions, `${mode} ${scopeName} decisions`)
                        assert.equal(unparse(reopened), saved, `${mode} ${scopeName} stable`)
                        assert.equal(unparse(compiled), live, `${mode} ${scopeName} unmutated`)
                    }
                }
            })
        }
    }

    it('preserves live edits, partial visibility, source-free plans, signed zero, shadowing, local bindings, and shared parts', () => {
        for (const [label, decl, expectedAll, expectedKeepX, expectedKeepV] of [
            [
                'amount ref',
                'let a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), v)',
                'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), 0.4)',
                'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), 0.4)',
                'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), v)'
            ],
            [
                'endpoint ref',
                'let a = colorMix(rgb(x, 0, 0), rgb(0, 1, 0), 0.5)',
                'colorMix(rgb(0.8, 0, 0), rgb(0, 1, 0), 0.5)',
                'colorMix(rgb(x, 0, 0), rgb(0, 1, 0), 0.5)',
                'colorMix(rgb(0.8, 0, 0), rgb(0, 1, 0), 0.5)'
            ],
            [
                'both refs',
                'let a = colorMix(rgb(x, 0, 0), rgb(0, v, 0), v)',
                'colorMix(rgb(0.8, 0, 0), rgb(0, 0.4, 0), 0.4)',
                'colorMix(rgb(x, 0, 0), rgb(0, 0.4, 0), 0.4)',
                'colorMix(rgb(0.8, 0, 0), rgb(0, v, 0), v)'
            ]
        ]) {
            for (const [inline, mode, wrap] of [
                [false, 'direct', expr => expr],
                [true, 'inline', expr => `{ c: ${expr}, other: o }`]
            ]) {
                const compiled = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    decl,
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap('a')}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(compiled.diagnostics, [], `${label} ${mode}`)

                const live = unparse(compiled)
                const edited = readReturnColorMix(live.replace('x = 0.8', 'x = 0.25').replace('v = 0.4', 'v = 0.65'), inline)
                if (label === 'amount ref') assert.equal(edited.args[2].value, 0.65, `${label} ${mode} live v`)
                else assert.equal(edited.args[0].args[0].value, 0.25, `${label} ${mode} live x`)

                for (const subject of [compiled, stripSources(compiled)]) {
                    const keepX = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'x') })
                    assert.ok(keepX.includes(expectedKeepX), `${label} ${mode} keepX: ${keepX}`)
                    assert.doesNotMatch(keepX, /\b(a|v)\b/, `${label} ${mode} keepX drops a,v`)

                    const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                    assert.ok(keepV.includes(expectedKeepV), `${label} ${mode} keepV: ${keepV}`)
                    assert.doesNotMatch(keepV, /\b(a|x)\b/, `${label} ${mode} keepV drops a,x`)

                    const keepA = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'a' || item.name === 'x' || item.name === 'v') })
                    assert.match(keepA, inline ? /c: a/ : /return a/, `${label} ${mode} keepA`)
                    assert.match(unparse({ ...subject, vars: [] }, {}, { visibleLets: ['a'] }), inline ? /c: a/ : /return a/, `${label} ${mode} visibleLets a`)

                    const saved = unparse({ ...subject, vars: [] })
                    assert.ok(saved.includes(expectedAll), `${label} ${mode} full detach: ${saved}`)
                    assert.equal(unparse(compile(saved)), saved, `${label} ${mode} stable`)
                }

                const negZero = compile([
                    'search synth',
                    'let x = -0',
                    'let v = -0',
                    decl,
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap('a')}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(negZero.diagnostics, [], `${label} ${mode} negZero`)
                const negCall = readReturnColorMix(unparse({ ...negZero, vars: [] }), inline)
                const negSlot = label === 'amount ref' ? negCall.args[2] : negCall.args[0].args[0]
                assert.ok(Object.is(negSlot.value, -0), `${label} ${mode} negZero`)

                for (const block of [
                    'if (true) {\n  let x = 0.9\n  let v = 0.9\n  RETURN\n}',
                    'maybe(1) {\n  let x = 0.9\n  let v = 0.9\n  RETURN\n}'
                ]) {
                    const shadowed = compile([
                        'search synth',
                        'let x = 0.8',
                        'let v = 0.4',
                        decl,
                        'let o = 5',
                        block.replace('RETURN', `return ${wrap('a')}`),
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(shadowed.diagnostics, [], `${label} ${mode} shadowed`)
                    assert.ok(unparse({ ...shadowed, vars: [] }).includes(expectedAll), `${label} ${mode} shadowed detach`)
                    const keepShadow = unparse({ ...shadowed, vars: shadowed.vars.filter(item => item.name === 'x' || item.name === 'v') })
                    assert.ok(keepShadow.includes(expectedAll), `${label} ${mode} shadowed keep: ${keepShadow}`)
                }

                const localOnly = compile([
                    'search synth',
                    'let o = 5',
                    `if (true) {\n  let x = 0.8\n  let v = 0.4\n  ${decl}\n  return ${wrap('a')}\n}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(localOnly.diagnostics, [], `${label} ${mode} local`)
                const localSaved = unparse({ ...localOnly, vars: [] })
                assert.match(localSaved, inline ? /c: a/ : /return a/, `${label} ${mode} local stays a`)
                assert.equal(unparse(compile(localSaved)), localSaved, `${label} ${mode} local stable`)

                const shared = overrideLines => {
                    const program = compile([
                        'search synth',
                        'let x = 0.8',
                        'let v = 0.4',
                        decl,
                        'let o = 5',
                        `part p { if (true) { return ${wrap('a')} } }`,
                        'maybe(0) { use(p, _id: "first") }',
                        ...overrideLines,
                        'use(p, _id: "second")',
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(program.diagnostics, [], `${label} ${mode} shared`)
                    return unparse({ ...program, vars: [] })
                }
                assert.ok(shared([]).includes(expectedAll), `${label} ${mode} shared agree`)
                const disagreed = shared(['let x = 0.2', 'let v = 0.9', decl])
                assert.match(disagreed, inline ? /c: a/ : /return a/, `${label} ${mode} shared disagree`)
                if (inline) assert.match(disagreed, /other: 5/, `${label} ${mode} shared disagree keeps agreeing sibling`)
            }
        }
    })

    it('preserves retained colorMix declarations when scalar inputs disappear', () => {
        for (const [stmt, refPat] of [['return a', /return a\b/], ['return { c: a }', /c:\s*a\b/]]) {
            for (const body of [stmt, `maybe(0) { ${stmt} }`]) {
                const compiled = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let a = colorMix(rgb(/* r */ x, 0, 0), rgb(0, 1, 0), /* m */ v)',
                    body,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(compiled.diagnostics, [])
                const keepOnlyA = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(keepOnlyA, refPat)
                assert.match(keepOnlyA, /\/\* r \*\/\s*0\.8/)
                assert.match(keepOnlyA, /\/\* m \*\/\s*0\.4/)
                assert.deepEqual(compile(keepOnlyA).diagnostics, [])
                assert.equal(unparse(compile(keepOnlyA)), keepOnlyA)

                const keepXA = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'x' || item.name === 'a') })
                assert.match(keepXA, /\/\* r \*\/\s*x/)
                assert.match(keepXA, /\/\* m \*\/\s*0\.4/)
                assert.deepEqual(compile(keepXA).diagnostics, [])
            }
            const rebound = compile([
                'search synth',
                'let x = 0.7',
                'let v = 0.4',
                'let a = colorMix(rgb(x, 0, 0), rgb(0, 1, 0), v)',
                'let x = 0.2',
                stmt,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(rebound.diagnostics, [])
            const saved = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 0) })
            assert.ok(saved.includes('let a = colorMix(rgb(0.7, 0, 0), rgb(0, 1, 0), v)'), saved)
            assert.deepEqual(compile(saved).diagnostics, [])
        }
    })

    it('requires matching bindings on tampered plans and preserves exclusions', () => {
        const tamperedDirect = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = colorMix(rgb(x, 0, 0), rgb(0, 1, 0), v)\nreturn a\nrender(o0)')
        assert.deepEqual(tamperedDirect.diagnostics, [])
        findReturnPlan(tamperedDirect).value._varRef = 'other'
        assert.match(unparse({ ...tamperedDirect, vars: [] }), /return a/)

        const tamperedInline = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = colorMix(rgb(x, 0, 0), rgb(0, 1, 0), v)\nreturn { c: a }\nrender(o0)')
        assert.deepEqual(tamperedInline.diagnostics, [])
        findReturnPlan(tamperedInline).value.properties.c._varRef = 'other'
        assert.match(unparse({ ...tamperedInline, vars: [] }), /c: a/)

        const sparseEndpoint = compile('search synth\nlet x = 0.8\nlet a = colorMix(rgb(x, 0, 0), rgb(0, 1, 0), 0.5)\nreturn a\nrender(o0)')
        assert.deepEqual(sparseEndpoint.diagnostics, [])
        delete findReturnPlan(sparseEndpoint).value.args[0].args[1]
        assert.match(unparse({ ...sparseEndpoint, vars: [] }), /return a/)

        const trailingHole = compile('search synth\nlet v = 0.4\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), v)\nreturn { c: a }\nrender(o0)')
        assert.deepEqual(trailingHole.diagnostics, [])
        findReturnPlan(trailingHole).value.properties.c.args.length = 4
        assert.match(unparse({ ...trailingHole, vars: [] }), /c: a/)

        const badCompRef = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = colorMix(rgb(x, 0, 0), rgb(0, 1, 0), v)\nreturn a\nrender(o0)')
        findReturnPlan(badCompRef).value.args[0].args[0]._varRef = 42
        assert.match(unparse({ ...badCompRef, vars: [] }), /return a/)

        const badAmountRef = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = colorMix(rgb(x, 0, 0), rgb(0, 1, 0), v)\nreturn { c: a }\nrender(o0)')
        findReturnPlan(badAmountRef).value.properties.c.args[2]._varRef = 42
        assert.match(unparse({ ...badAmountRef, vars: [] }), /c: a/)

        const excluded = [
            ['rgba endpoint direct', 'let v = 0.4\nlet a = colorMix(rgba(1, 0, 0, 1), rgb(0, 1, 0), v)\nreturn a', /return a/],
            ['hsl endpoint inline', 'let x = 0.8\nlet v = 0.4\nlet a = colorMix(hsl(x, 0.5, 0.5), rgb(0, 1, 0), v)\nreturn { c: a }', /c: a/],
            ['keyword rgb endpoint direct', 'let x = 0.8\nlet v = 0.4\nlet a = colorMix(rgb(r: x, g: 0, b: 0), rgb(0, 1, 0), v)\nreturn a', /return a/],
            ['signal inside inline rgb endpoint direct', 'let x = 0.8\nlet a = colorMix(rgb(sin(x), 0, 0), rgb(0, 1, 0), 0.5)\nreturn a', /return a/],
            ['signal inside inline rgb endpoint inline', 'let x = 0.8\nlet a = colorMix(rgb(sin(x), 0, 0), rgb(0, 1, 0), 0.5)\nreturn { c: a }', /c: a/],
            ['signal amount inside colorMix direct', 'let v = 0.4\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), sin(v))\nreturn a', /return a/],
            ['signal amount inside colorMix inline', 'let v = 0.4\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), sin(v))\nreturn { c: a }', /c: a/],
            ['named signal alias amount direct', 'let v = 0.4\nlet w = sin(v)\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), w)\nreturn a', /return a/],
            ['named signal alias amount inline', 'let v = 0.4\nlet w = sin(v)\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), w)\nreturn { c: a }', /c: a/],
            ['whole endpoint alias direct', 'let c1 = rgb(1, 0, 0)\nlet v = 0.4\nlet a = colorMix(c1, rgb(0, 1, 0), v)\nreturn a', /return a/],
            ['whole endpoint alias inline', 'let c1 = rgb(1, 0, 0)\nlet v = 0.4\nlet a = colorMix(c1, rgb(0, 1, 0), v)\nreturn { c: a }', /c: a/],
            ['hex endpoint mixed with rgb direct', 'let v = 0.4\nlet a = colorMix(#ff0000, rgb(0, 1, 0), v)\nreturn a', /return a/],
            ['hex endpoint mixed with rgb inline', 'let v = 0.4\nlet a = colorMix(rgb(1, 0, 0), #00ff00, 0.5)\nreturn { c: a }', /c: a/],
            ['keyword colorMix direct', 'let v = 0.4\nlet a = colorMix(a: rgb(1, 0, 0), b: rgb(0, 1, 0), amount: v)\nreturn a', /return a/],
            ['keyword space colorMix direct', 'let v = 0.4\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), v, space: "oklab")\nreturn a', /return a/],
            ['non-finite amount direct', 'let bad = 1 / 0\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), bad)\nreturn a', /return a/],
            ['automation amount direct', 'let m = midi(channel: 3)\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), m)\nreturn a', /return a/],
            ['nested object whole colorMix alias', 'let v = 0.4\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), v)\nreturn { outer: { c: a } }', /c: a/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
