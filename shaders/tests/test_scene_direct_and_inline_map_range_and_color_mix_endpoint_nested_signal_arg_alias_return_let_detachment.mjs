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

function readReturnCall(source, name, inline = false, key = 'c') {
    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const value = findReturnPlan(active)?.value
    const call = inline ? value?.properties?.[key] : value
    assert.equal(call?.type, 'Call')
    assert.equal(call.name, name)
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

describe('detached dependent signal aliases inside inline map range and colorMix endpoint component signals', () => {
    const cases = [
        {
            name: 'inline map ranges with math and snoise signals wrapping dependent math alias',
            callee: 'map',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)', 'let u = cos(w)'],
            expr: 'map(/* in */ x, /* from */ vec2(sin(u), 1), /* to */ vec2(2, snoise(u, x)) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(sin\(cos\(sin\(0\.4\)\)\), 1\),\s*\/\* to \*\/\s*vec2\(2, snoise\(cos\(sin\(0\.4\)\), 0\.8\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.8)
                assert.equal(call.args[1].name, 'vec2')
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].name, 'cos')
                assert.equal(call.args[1].args[0].args[0].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].args[0].args[0].value, 0.4)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].name, 'cos')
                assert.equal(call.args[2].args[1].args[1].value, 0.8)
            }
        },
        {
            name: 'inline map range opposite whole vec2 alias in either order wrapping dependent snoise alias',
            callee: 'map',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = snoise(1, v)', 'let u = max(w, x)', 'let rng = vec2(2, 3)'],
            expr: 'map(/* in */ x, /* from */ rng, /* to */ vec2(2, snoise(u, x)) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(2, 3\),\s*\/\* to \*\/\s*vec2\(2, snoise\(max\(snoise\(1, 0\.4\), 0\.8\), 0\.8\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(rng|u|v|w|x)\b/,
            verify(call) {
                assert.deepEqual(call.args[1].args.map(n => n.value), [2, 3])
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].name, 'max')
                assert.equal(call.args[2].args[1].args[0].args[0].name, 'snoise')
            }
        },
        {
            name: 'inline map range first opposite whole vec2 alias wrapping dependent math alias',
            callee: 'map',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)', 'let u = cos(w)', 'let rng = vec2(2, 3)'],
            expr: 'map(/* in */ x, /* from */ vec2(sin(u), 1), /* to */ rng /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(sin\(cos\(sin\(0\.4\)\)\), 1\),\s*\/\* to \*\/\s*vec2\(2, 3\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(rng|u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].name, 'cos')
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 3])
            }
        },
        {
            name: 'inline colorMix rgb endpoints with math and snoise signals wrapping dependent math alias',
            callee: 'colorMix',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)', 'let u = cos(w)'],
            expr: 'colorMix(/* first */ rgb(sin(u), 1, 0), /* second */ rgb(0, snoise(u, x), 0), /* amt */ x /* end */)',
            pattern: /colorMix\(\s*\/\* first \*\/\s*rgb\(sin\(cos\(sin\(0\.4\)\)\), 1, 0\),\s*\/\* second \*\/\s*rgb\(0, snoise\(cos\(sin\(0\.4\)\), 0\.8\), 0\),\s*\/\* amt \*\/\s*0\.8\s*\/\* end \*\/\s*\)/,
            markers: ['/* first */', '/* second */', '/* amt */', '/* end */'],
            forbidden: /\b(u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'rgb')
                assert.equal(call.args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].name, 'cos')
                assert.equal(call.args[0].args[0].args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].name, 'snoise')
                assert.equal(call.args[1].args[1].args[0].name, 'cos')
                assert.equal(call.args[2].value, 0.8)
            }
        },
        {
            name: 'inline colorMix rgba and hsl endpoints wrapping dependent snoise alias',
            callee: 'colorMix',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = snoise(1, v)', 'let u = max(w, x)'],
            expr: 'colorMix(/* first */ rgba(sin(u), 0.2, 0.3, 1), /* second */ hsl(snoise(u, x), 0.5, 0.5), /* amt */ x /* end */)',
            pattern: /colorMix\(\s*\/\* first \*\/\s*rgba\(sin\(max\(snoise\(1, 0\.4\), 0\.8\)\), 0\.2, 0\.3, 1\),\s*\/\* second \*\/\s*hsl\(snoise\(max\(snoise\(1, 0\.4\), 0\.8\), 0\.8\), 0\.5, 0\.5\),\s*\/\* amt \*\/\s*0\.8\s*\/\* end \*\/\s*\)/,
            markers: ['/* first */', '/* second */', '/* amt */', '/* end */'],
            forbidden: /\b(u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'rgba')
                assert.equal(call.args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].name, 'max')
                assert.equal(call.args[1].name, 'hsl')
                assert.equal(call.args[1].args[0].name, 'snoise')
                assert.equal(call.args[2].value, 0.8)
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
        [false, 'direct', expr => `// before return\nreturn ${expr}`],
        [true, 'inline', expr => `// before return\nreturn /* root */ { /* prop */ c: /* call */ ${expr}, other: o }`]
    ]) {
        for (const entry of cases) {
            it(`retains ${entry.name} in ${mode} returns across all scopes`, () => {
                for (const [scopeName, body] of scopes) {
                    const decls = inline ? [...entry.vars, 'let o = 5'] : entry.vars
                    const source = ['search synth', ...decls, body.replace('RETURN', wrap(entry.expr)), 'render(o0)'].join('\n')
                    const original = compile(source)
                    assert.deepEqual(original.diagnostics, [], `${mode} ${scopeName}`)

                    const variants = body.includes('maybe') || body.includes('part')
                        ? [original]
                        : [original, structuredClone(original)]
                    for (const compiled of variants) {
                        const live = unparse(compiled)
                        entry.verify(readReturnCall(live, entry.callee, inline))

                        const saved = unparse({ ...compiled, vars: [] })
                        assert.doesNotMatch(saved, entry.forbidden, `${mode} ${scopeName} detached`)
                        entry.verify(readReturnCall(saved, entry.callee, inline))
                        if (inline) assert.match(saved, /other: 5/, `${mode} ${scopeName} sibling`)

                        if (compiled === original) {
                            assert.match(saved, entry.pattern, `${mode} ${scopeName} saved`)
                            assert.equal(saved.split('// before return').length, 2, `${mode} ${scopeName} leading`)
                            for (const marker of entry.markers) {
                                assert.equal(saved.split(marker).length, 2, `${mode} ${scopeName} ${marker}`)
                            }
                            if (inline) {
                                for (const marker of ['/* root */', '/* prop */', '/* call */']) {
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
        for (const [callee, expr, slotIndex, expectedDetached, expectedKeepV, expectedKeepW, expectedKeepU, expectedDisagree] of [
            [
                'map',
                'map(x, vec2(sin(u), 1), vec2(2, snoise(u, x)))',
                1,
                'map(0.8, vec2(sin(cos(sin(0.4))), 1), vec2(2, snoise(cos(sin(0.4)), 0.8)))',
                'map(0.8, vec2(sin(cos(sin(v))), 1), vec2(2, snoise(cos(sin(v)), 0.8)))',
                'map(0.8, vec2(sin(cos(w)), 1), vec2(2, snoise(cos(w), 0.8)))',
                'map(0.8, vec2(sin(u), 1), vec2(2, snoise(u, 0.8)))',
                'map(0.8, vec2(sin(u), 1), vec2(2, snoise(u, 0.8)))'
            ],
            [
                'colorMix',
                'colorMix(rgb(sin(u), 1, 0), rgb(0, snoise(u, x), 0), x)',
                0,
                'colorMix(rgb(sin(cos(sin(0.4))), 1, 0), rgb(0, snoise(cos(sin(0.4)), 0.8), 0), 0.8)',
                'colorMix(rgb(sin(cos(sin(v))), 1, 0), rgb(0, snoise(cos(sin(v)), 0.8), 0), 0.8)',
                'colorMix(rgb(sin(cos(w)), 1, 0), rgb(0, snoise(cos(w), 0.8), 0), 0.8)',
                'colorMix(rgb(sin(u), 1, 0), rgb(0, snoise(u, 0.8), 0), 0.8)',
                'colorMix(rgb(sin(u), 1, 0), rgb(0, snoise(u, 0.8), 0), 0.8)'
            ]
        ]) {
            for (const [inline, mode, wrap] of [
                [false, 'direct', callExpr => callExpr],
                [true, 'inline', callExpr => `{ c: ${callExpr}, other: o }`]
            ]) {
                const source = [
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let w = sin(v)',
                    'let u = cos(w)',
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap(expr)}`,
                    'render(o0)'
                ].join('\n')
                const compiled = compile(source)
                assert.deepEqual(compiled.diagnostics, [], `${callee} ${mode}`)

                const live = unparse(compiled)
                const edited = readReturnCall(live.replace('v = 0.4', 'v = 0.85'), callee, inline)
                assert.equal(edited.args[slotIndex].args[0].args[0].args[0].args[0].value, 0.85, `${callee} ${mode} live v`)

                for (const subject of [compiled, stripSources(compiled)]) {
                    const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                    assert.ok(keepV.includes(expectedKeepV), `${callee} ${mode} keepV: ${keepV}`)
                    assert.doesNotMatch(keepV, /\b(u|w|x)\b/, `${callee} ${mode} keepV drops others`)

                    const keepW = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'w' || item.name === 'v') })
                    assert.ok(keepW.includes(expectedKeepW), `${callee} ${mode} keepW: ${keepW}`)
                    assert.doesNotMatch(keepW, /\b(u|x)\b/, `${callee} ${mode} keepW drops u,x`)

                    const keepU = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'u' || item.name === 'w' || item.name === 'v') })
                    assert.ok(keepU.includes(expectedKeepU), `${callee} ${mode} keepU: ${keepU}`)
                    assert.doesNotMatch(keepU, /\bx\b/, `${callee} ${mode} keepU drops x`)

                    const saved = unparse({ ...subject, vars: [] })
                    assert.ok(saved.includes(expectedDetached), `${callee} ${mode} detach: ${saved}`)
                    assert.equal(unparse(compile(saved)), saved, `${callee} ${mode} stable`)
                }

                const negZero = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = -0',
                    'let w = sin(v)',
                    'let u = cos(w)',
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap(expr)}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(negZero.diagnostics, [], `${callee} ${mode} negZero`)
                const negCall = readReturnCall(unparse({ ...negZero, vars: [] }), callee, inline)
                assert.ok(Object.is(negCall.args[slotIndex].args[0].args[0].args[0].args[0].value, -0), `${callee} ${mode} negZero v`)

                for (const block of [
                    'if (true) {\n  let v = 0.9\n  let w = 0.9\n  RETURN\n}',
                    'maybe(1) {\n  let v = 0.9\n  let w = 0.9\n  RETURN\n}'
                ]) {
                    const shadowed = compile([
                        'search synth',
                        'let x = 0.8',
                        'let v = 0.4',
                        'let w = sin(v)',
                        'let u = cos(w)',
                        'let o = 5',
                        block.replace('RETURN', `return ${wrap(expr)}`),
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(shadowed.diagnostics, [], `${callee} ${mode} shadowed`)
                    assert.ok(unparse({ ...shadowed, vars: [] }).includes(expectedDetached), `${callee} ${mode} shadowed detach`)
                    const keepShadow = unparse({ ...shadowed, vars: shadowed.vars.filter(item => item.name === 'v' || item.name === 'w') })
                    assert.ok(keepShadow.includes(expectedDetached), `${callee} ${mode} shadowed keep: ${keepShadow}`)
                }

                const localOnly = compile([
                    'search synth',
                    'let o = 5',
                    `if (true) {\n  let x = 0.8\n  let v = 0.4\n  let w = sin(v)\n  let u = cos(w)\n  return ${wrap(expr)}\n}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(localOnly.diagnostics, [], `${callee} ${mode} local`)
                const localSaved = unparse({ ...localOnly, vars: [] })
                assert.ok(localSaved.includes(expr), `${callee} ${mode} local stays u,x`)
                assert.equal(unparse(compile(localSaved)), localSaved, `${callee} ${mode} local stable`)

                const shared = overrideLines => {
                    const program = compile([
                        'search synth',
                        'let x = 0.8',
                        'let v = 0.4',
                        'let w = sin(v)',
                        'let u = cos(w)',
                        'let o = 5',
                        `part p { if (true) { return ${wrap(expr)} } }`,
                        'maybe(0) { use(p, _id: "first") }',
                        ...overrideLines,
                        'use(p, _id: "second")',
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(program.diagnostics, [], `${callee} ${mode} shared`)
                    return unparse({ ...program, vars: [] })
                }
                assert.ok(shared([]).includes(expectedDetached), `${callee} ${mode} shared agree`)
                assert.ok(shared(['let v = 0.9', 'let w = sin(v)', 'let u = cos(w)']).includes(expectedDisagree), `${callee} ${mode} shared disagree`)
            }
        }
    })

    it('retains multi-input dependent aliases inside inline map range and colorMix endpoint signals', () => {
        for (const [callee, expr, expectedDetached, expectedKeepW1] of [
            [
                'map',
                'map(0.5, vec2(sin(u), 1), vec2(2, 3))',
                'map(0.5, vec2(sin(max(sin(0.25), snoise(1, 0.75))), 1), vec2(2, 3))',
                'map(0.5, vec2(sin(max(w1, snoise(1, 0.75))), 1), vec2(2, 3))'
            ],
            [
                'colorMix',
                'colorMix(rgb(sin(u), 1, 0), #000000, 0.5)',
                'colorMix(rgb(sin(max(sin(0.25), snoise(1, 0.75))), 1, 0), #000000, 0.5)',
                'colorMix(rgb(sin(max(w1, snoise(1, 0.75))), 1, 0), #000000, 0.5)'
            ]
        ]) {
            for (const [inline, mode, wrap] of [
                [false, 'direct', callExpr => callExpr],
                [true, 'inline', callExpr => `{ c: ${callExpr}, other: o }`]
            ]) {
                const compiled = compile([
                    'search synth',
                    'let v1 = 0.25',
                    'let v2 = 0.75',
                    'let w1 = sin(v1)',
                    'let w2 = snoise(1, v2)',
                    'let u = max(w1, w2)',
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap(expr)}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(compiled.diagnostics, [], `${callee} ${mode} multi`)

                const detached = unparse({ ...compiled, vars: [] })
                assert.ok(detached.includes(expectedDetached), `${callee} ${mode} multi detach: ${detached}`)
                assert.equal(unparse(compile(detached)), detached, `${callee} ${mode} multi stable`)

                const keepW1 = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v1' || item.name === 'w1') })
                assert.ok(keepW1.includes(expectedKeepW1), `${callee} ${mode} multi keepW1: ${keepW1}`)
            }
        }
    })

    it('requires matching bindings on tampered plans and preserves deeper and unrelated exclusions', () => {
        const tamperedMap = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn map(x, vec2(sin(u), 1), vec2(2, 3))\nrender(o0)')
        assert.deepEqual(tamperedMap.diagnostics, [])
        findReturnPlan(tamperedMap).value.args[1].args[0].args[0]._varRef = 'other'
        assert.match(unparse({ ...tamperedMap, vars: [] }), /map\(0\.8, vec2\(sin\(u\), 1\), vec2\(2, 3\)\)/)

        const tamperedMix = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn colorMix(rgb(sin(u), 1, 0), #000000, x)\nrender(o0)')
        assert.deepEqual(tamperedMix.diagnostics, [])
        findReturnPlan(tamperedMix).value.args[0].args[0].args[0]._varRef = 'other'
        assert.match(unparse({ ...tamperedMix, vars: [] }), /colorMix\(rgb\(sin\(u\), 1, 0\), #000000, 0\.8\)/)

        const sparse = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = snoise(1, v)\nlet u = cos(w)\nreturn colorMix(rgb(sin(u), 1, 0), #000000, x)\nrender(o0)')
        assert.deepEqual(sparse.diagnostics, [])
        delete findReturnPlan(sparse).value.args[0].args[0].args[0].args[0].args[1]
        assert.match(unparse({ ...sparse, vars: [] }), /colorMix\(rgb\(sin\(u\), 1, 0\), #000000, 0\.8\)/)

        const whole = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet rng = vec2(sin(u), 1)\nreturn map(x, rng, vec2(2, 3))\nrender(o0)')
        assert.deepEqual(whole.diagnostics, [])
        assert.match(unparse({ ...whole, vars: [] }), /map\(0\.8, vec2\(sin\(cos\(sin\(0\.4\)\)\), 1\), vec2\(2, 3\)\)/)

        const wholeMix = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet ep = rgb(sin(u), 1, 0)\nreturn colorMix(ep, #000000, x)\nrender(o0)')
        assert.deepEqual(wholeMix.diagnostics, [])
        assert.match(unparse({ ...wholeMix, vars: [] }), /colorMix\(rgb\(sin\(cos\(sin\(0\.4\)\)\), 1, 0\), #000000, 0\.8\)/)

        const excluded = [
            ['whole vec2 range with deeper nesting', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet rng = vec2(abs(sin(u)), 1)\nreturn map(x, rng, vec2(2, 3))', /map\(0\.8, rng, vec2\(2, 3\)\)/],
            ['whole colorMix endpoint with deeper nesting', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet ep = rgb(abs(sin(u)), 1, 0)\nreturn colorMix(ep, #000000, x)', /colorMix\(ep, #000000, 0\.8\)/],
            ['two-layer alias chain inside map range signal', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet t = cos(w)\nlet u = abs(t)\nreturn map(x, vec2(sin(u), 1), vec2(2, 3))', /map\(0\.8, vec2\(sin\(u\), 1\), vec2\(2, 3\)\)/],
            ['two-layer alias chain inside colorMix endpoint signal', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet t = cos(w)\nlet u = abs(t)\nreturn colorMix(rgb(sin(u), 1, 0), #000000, x)', /colorMix\(rgb\(sin\(u\), 1, 0\), #000000, 0\.8\)/],
            ['unaliased deeper call in u for map range', 'let x = 0.8\nlet v = 0.4\nlet u = cos(sin(v))\nreturn map(x, vec2(sin(u), 1), vec2(2, 3))', /map\(0\.8, vec2\(sin\(u\), 1\), vec2\(2, 3\)\)/],
            ['deeper inline nesting abs(sin(u)) in colorMix endpoint', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn colorMix(rgb(abs(sin(u)), 1, 0), #000000, x)', /colorMix\(rgb\(abs\(sin\(u\)\), 1, 0\), #000000, 0\.8\)/],
            ['named inner signal in w', 'let x = 0.8\nlet v = 0.4\nlet w = snoise(x: v)\nlet u = cos(w)\nreturn map(x, vec2(sin(u), 1), vec2(2, 3))', /map\(0\.8, vec2\(sin\(u\), 1\), vec2\(2, 3\)\)/],
            ['non-finite arg in w', 'let x = 0.8\nlet bad = 1 / 0\nlet w = sin(bad)\nlet u = cos(w)\nreturn colorMix(rgb(sin(u), 1, 0), #000000, x)', /colorMix\(rgb\(sin\(u\), 1, 0\), #000000, 0\.8\)/],
            ['automation inside w', 'let x = 0.8\nlet m = midi(channel: 3)\nlet w = sin(m)\nlet u = cos(w)\nreturn map(x, vec2(sin(u), 1), vec2(2, 3))', /map\(0\.8, vec2\(sin\(u\), 1\), vec2\(2, 3\)\)/],
            ['4-arg map', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn map(x, vec2(sin(u), 1), vec2(2, 3), true)', /map\(0\.8, vec2\(sin\(u\), 1\), vec2\(2, 3\), true\)/],
            ['4-arg colorMix', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn colorMix(rgb(sin(u), 1, 0), #000000, x, oklab)', /colorMix\(rgb\(sin\(u\), 1, 0\), #000000, 0\.8, oklab\)/],
            ['nested object colorMix', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn { outer: { c: colorMix(rgb(sin(u), 1, 0), #000000, x) } }', /colorMix\(rgb\(sin\(u\), 1, 0\), #000000, x\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
