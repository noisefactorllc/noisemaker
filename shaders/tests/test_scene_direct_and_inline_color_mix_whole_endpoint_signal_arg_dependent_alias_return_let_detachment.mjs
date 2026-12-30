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

describe('detached whole colorMix endpoint aliases with dependent signal arguments', () => {
    const cases = [
        {
            name: 'paired rgb endpoint aliases with math and snoise signals wrapping dependent math alias',
            vars: ['let v = 0.4', 'let x = 0.8', 'let w = sin(v)', 'let u = cos(w)', 'let a = rgb(sin(u), 1, 0)', 'let b = rgb(0, snoise(u, x), 0)'],
            expr: 'colorMix(/* first */ a, /* second */ b, /* amt */ x /* end */)',
            pattern: /colorMix\(\s*\/\* first \*\/\s*rgb\(sin\(cos\(sin\(0\.4\)\)\), 1, 0\),\s*\/\* second \*\/\s*rgb\(0, snoise\(cos\(sin\(0\.4\)\), 0\.8\), 0\),\s*\/\* amt \*\/\s*0\.8\s*\/\* end \*\/\s*\)/,
            markers: ['/* first */', '/* second */', '/* amt */', '/* end */'],
            forbidden: /\b(a|b|u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'rgb')
                assert.equal(call.args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].name, 'cos')
                assert.equal(call.args[0].args[0].args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].name, 'rgb')
                assert.equal(call.args[1].args[1].name, 'snoise')
                assert.equal(call.args[1].args[1].args[0].name, 'cos')
                assert.equal(call.args[1].args[1].args[1].value, 0.8)
                assert.equal(call.args[2].value, 0.8)
            }
        },
        {
            name: 'paired rgba and hsl endpoint aliases wrapping dependent snoise alias',
            vars: ['let v = 0.4', 'let x = 0.8', 'let w = snoise(1, v)', 'let u = max(w, x)', 'let a = rgba(sin(u), 0.2, 0.3, 1)', 'let b = hsl(snoise(u, x), 0.5, 0.5)'],
            expr: 'colorMix(/* first */ a, /* second */ b, /* amt */ x /* end */)',
            pattern: /colorMix\(\s*\/\* first \*\/\s*rgba\(sin\(max\(snoise\(1, 0\.4\), 0\.8\)\), 0\.2, 0\.3, 1\),\s*\/\* second \*\/\s*hsl\(snoise\(max\(snoise\(1, 0\.4\), 0\.8\), 0\.8\), 0\.5, 0\.5\),\s*\/\* amt \*\/\s*0\.8\s*\/\* end \*\/\s*\)/,
            markers: ['/* first */', '/* second */', '/* amt */', '/* end */'],
            forbidden: /\b(a|b|u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'rgba')
                assert.equal(call.args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].name, 'max')
                assert.equal(call.args[1].name, 'hsl')
                assert.equal(call.args[1].args[0].name, 'snoise')
                assert.equal(call.args[2].value, 0.8)
            }
        },
        {
            name: 'single first rgb endpoint alias opposite hex endpoint',
            vars: ['let v = 0.4', 'let x = 0.8', 'let w = sin(v)', 'let u = cos(w)', 'let a = rgb(sin(u), 1, 0)'],
            expr: 'colorMix(/* first */ a, /* second */ #000000, /* amt */ x /* end */)',
            pattern: /colorMix\(\s*\/\* first \*\/\s*rgb\(sin\(cos\(sin\(0\.4\)\)\), 1, 0\),\s*\/\* second \*\/\s*#000000,\s*\/\* amt \*\/\s*0\.8\s*\/\* end \*\/\s*\)/,
            markers: ['/* first */', '/* second */', '/* amt */', '/* end */'],
            forbidden: /\b(a|u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'rgb')
                assert.equal(call.args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].name, 'cos')
                assert.equal(call.args[1].type, 'Color')
                assert.equal(call.args[2].value, 0.8)
            }
        },
        {
            name: 'single second hsl endpoint alias opposite inline rgb endpoint',
            vars: ['let v = 0.4', 'let x = 0.8', 'let w = snoise(1, v)', 'let u = cos(w)', 'let b = hsl(snoise(u, x), 0.5, 0.5)'],
            expr: 'colorMix(/* first */ rgb(1, 0, 0), /* second */ b, /* amt */ x /* end */)',
            pattern: /colorMix\(\s*\/\* first \*\/\s*rgb\(1, 0, 0\),\s*\/\* second \*\/\s*hsl\(snoise\(cos\(snoise\(1, 0\.4\)\), 0\.8\), 0\.5, 0\.5\),\s*\/\* amt \*\/\s*0\.8\s*\/\* end \*\/\s*\)/,
            markers: ['/* first */', '/* second */', '/* amt */', '/* end */'],
            forbidden: /\b(b|u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'rgb')
                assert.equal(call.args[1].name, 'hsl')
                assert.equal(call.args[1].args[0].name, 'snoise')
                assert.equal(call.args[1].args[0].args[0].name, 'cos')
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
                        entry.verify(readReturnColorMix(live, inline))

                        const saved = unparse({ ...compiled, vars: [] })
                        assert.doesNotMatch(saved, entry.forbidden, `${mode} ${scopeName} detached`)
                        entry.verify(readReturnColorMix(saved, inline))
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
        const expr = 'colorMix(a, b, x)'
        const expectedDetached = 'colorMix(rgb(sin(cos(sin(0.4))), 1, 0), rgb(0, snoise(cos(sin(0.4)), 0.8), 0), 0.8)'
        for (const [inline, mode, wrap] of [
            [false, 'direct', callExpr => callExpr],
            [true, 'inline', callExpr => `{ c: ${callExpr}, other: o }`]
        ]) {
            const source = [
                'search synth',
                'let v = 0.4',
                'let x = 0.8',
                'let w = sin(v)',
                'let u = cos(w)',
                'let a = rgb(sin(u), 1, 0)',
                'let b = rgb(0, snoise(u, x), 0)',
                ...(inline ? ['let o = 5'] : []),
                `return ${wrap(expr)}`,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [], mode)

            const live = unparse(compiled)
            const edited = readReturnColorMix(live.replace('v = 0.4', 'v = 0.85'), inline)
            assert.equal(edited.args[0].args[0].args[0].args[0].args[0].value, 0.85, `${mode} live v`)

            for (const subject of [compiled, stripSources(compiled)]) {
                const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                assert.ok(keepV.includes('colorMix(rgb(sin(cos(sin(v))), 1, 0), rgb(0, snoise(cos(sin(v)), 0.8), 0), 0.8)'), `${mode} keepV: ${keepV}`)
                assert.doesNotMatch(keepV, /\b(a|b|u|w|x)\b/, `${mode} keepV drops others`)

                const keepW = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'w' || item.name === 'v') })
                assert.ok(keepW.includes('colorMix(rgb(sin(cos(w)), 1, 0), rgb(0, snoise(cos(w), 0.8), 0), 0.8)'), `${mode} keepW: ${keepW}`)
                assert.doesNotMatch(keepW, /\b(a|b|u|x)\b/, `${mode} keepW drops a,b,u,x`)

                const keepU = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'u' || item.name === 'w' || item.name === 'v') })
                assert.ok(keepU.includes('colorMix(rgb(sin(u), 1, 0), rgb(0, snoise(u, 0.8), 0), 0.8)'), `${mode} keepU: ${keepU}`)
                assert.doesNotMatch(keepU, /\b(a|b|x)\b/, `${mode} keepU drops a,b,x`)

                const keepA = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'a' || item.name === 'u' || item.name === 'w' || item.name === 'v') })
                assert.ok(keepA.includes('colorMix(a, rgb(0, snoise(u, 0.8), 0), 0.8)'), `${mode} keepA: ${keepA}`)

                const saved = unparse({ ...subject, vars: [] })
                assert.ok(saved.includes(expectedDetached), `${mode} full detach: ${saved}`)
                assert.equal(unparse(compile(saved)), saved, `${mode} stable`)
            }

            const negZero = compile([
                'search synth',
                'let v = -0',
                'let x = 0.8',
                'let w = sin(v)',
                'let u = cos(w)',
                'let a = rgb(sin(u), 1, 0)',
                'let b = rgb(0, snoise(u, x), 0)',
                ...(inline ? ['let o = 5'] : []),
                `return ${wrap(expr)}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const negCall = readReturnColorMix(unparse({ ...negZero, vars: [] }), inline)
            assert.ok(Object.is(negCall.args[0].args[0].args[0].args[0].args[0].value, -0), `${mode} negZero v`)

            for (const block of [
                'if (true) {\n  let v = 0.9\n  let w = 0.9\n  let u = 0.9\n  RETURN\n}',
                'maybe(1) {\n  let v = 0.9\n  let w = 0.9\n  let u = 0.9\n  RETURN\n}'
            ]) {
                const shadowed = compile([
                    'search synth',
                    'let v = 0.4',
                    'let x = 0.8',
                    'let w = sin(v)',
                    'let u = cos(w)',
                    'let a = rgb(sin(u), 1, 0)',
                    'let b = rgb(0, snoise(u, x), 0)',
                    'let o = 5',
                    block.replace('RETURN', `return ${wrap(expr)}`),
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(shadowed.diagnostics, [], `${mode} shadowed`)
                assert.ok(unparse({ ...shadowed, vars: [] }).includes(expectedDetached), `${mode} shadowed detach`)
                const keepShadow = unparse({ ...shadowed, vars: shadowed.vars.filter(item => item.name === 'v' || item.name === 'w' || item.name === 'u') })
                assert.ok(keepShadow.includes(expectedDetached), `${mode} shadowed keep: ${keepShadow}`)
            }

            const localOnly = compile([
                'search synth',
                'let o = 5',
                `if (true) {\n  let v = 0.4\n  let x = 0.8\n  let w = sin(v)\n  let u = cos(w)\n  let a = rgb(sin(u), 1, 0)\n  let b = rgb(0, snoise(u, x), 0)\n  return ${wrap(expr)}\n}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(localOnly.diagnostics, [], `${mode} local`)
            const localSaved = unparse({ ...localOnly, vars: [] })
            assert.ok(localSaved.includes('colorMix(a, b, x)'), `${mode} local stays a,b,x`)
            assert.equal(unparse(compile(localSaved)), localSaved, `${mode} local stable`)

            const shared = overrideLines => {
                const program = compile([
                    'search synth',
                    'let v = 0.4',
                    'let x = 0.8',
                    'let w = sin(v)',
                    'let u = cos(w)',
                    'let a = rgb(sin(u), 1, 0)',
                    'let b = rgb(0, snoise(u, x), 0)',
                    'let o = 5',
                    `part p { if (true) { return ${wrap(expr)} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    ...overrideLines,
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(program.diagnostics, [], `${mode} shared`)
                return unparse({ ...program, vars: [] })
            }
            assert.ok(shared([]).includes(expectedDetached), `${mode} shared agree`)
            assert.ok(shared(['let v = 0.9', 'let w = sin(v)', 'let u = cos(w)', 'let a = rgb(sin(u), 1, 0)']).includes('colorMix(a, rgb(0, snoise(cos(sin(0.4)), 0.8), 0), 0.8)'), `${mode} shared a-disagree`)
            assert.match(shared(['let v = 0.9', 'let w = sin(v)', 'let u = cos(w)', 'let a = rgb(sin(u), 1, 0)', 'let b = rgb(0, snoise(u, x), 0)']), /colorMix\(a, b, (0\.8|x)\)/, `${mode} shared both-disagree`)
        }
    })

    it('retains multi-input dependent aliases inside whole colorMix endpoint signals with partial visibility', () => {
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
                'let a = rgb(sin(u), 1, 0)',
                'let b = rgb(0, snoise(u, 0.5), 0)',
                ...(inline ? ['let o = 5'] : []),
                `return ${wrap('colorMix(a, b, 0.5)')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(compiled.diagnostics, [], `${mode} multi`)

            const detached = unparse({ ...compiled, vars: [] })
            assert.ok(detached.includes('colorMix(rgb(sin(max(sin(0.25), snoise(1, 0.75))), 1, 0), rgb(0, snoise(max(sin(0.25), snoise(1, 0.75)), 0.5), 0), 0.5)'), `${mode} multi detach: ${detached}`)
            assert.equal(unparse(compile(detached)), detached, `${mode} multi stable`)

            const keepW1 = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v1' || item.name === 'w1') })
            assert.ok(keepW1.includes('colorMix(rgb(sin(max(w1, snoise(1, 0.75))), 1, 0), rgb(0, snoise(max(w1, snoise(1, 0.75)), 0.5), 0), 0.5)'), `${mode} multi keepW1: ${keepW1}`)
        }
    })

    it('requires matching bindings on tampered plans and preserves deeper and unrelated exclusions', () => {
        const tampered = compile('search synth\nlet v = 0.4\nlet x = 0.8\nlet w = sin(v)\nlet u = cos(w)\nlet a = rgb(sin(u), 1, 0)\nlet b = rgb(0, snoise(u, x), 0)\nreturn colorMix(a, b, x)\nrender(o0)')
        assert.deepEqual(tampered.diagnostics, [])
        findReturnPlan(tampered).value.args[0]._varRef = 'other'
        assert.match(unparse({ ...tampered, vars: [] }), /colorMix\(a, rgb\(0, snoise\(cos\(sin\(0\.4\)\), 0\.8\), 0\), 0\.8\)/)

        const sparse = compile('search synth\nlet v = 0.4\nlet x = 0.8\nlet w = snoise(1, v)\nlet u = cos(w)\nlet a = rgb(sin(u), 1, 0)\nreturn colorMix(a, #000000, x)\nrender(o0)')
        assert.deepEqual(sparse.diagnostics, [])
        delete findReturnPlan(sparse).value.args[0].args[0].args[0].args[0].args[1]
        assert.match(unparse({ ...sparse, vars: [] }), /colorMix\(a, #000000, 0\.8\)/)

        const excluded = [
            ['two-layer alias chain inside whole endpoint signal direct', 'let v = 0.4\nlet w = sin(v)\nlet t = cos(w)\nlet u = abs(t)\nlet a = rgb(sin(u), 1, 0)\nreturn colorMix(a, #000000, 0.5)', /colorMix\(a, #000000, 0\.5\)/],
            ['two-layer alias chain inside whole endpoint signal inline', 'let v = 0.4\nlet w = sin(v)\nlet t = cos(w)\nlet u = abs(t)\nlet a = rgb(sin(u), 1, 0)\nreturn { c: colorMix(a, #000000, 0.5) }', /colorMix\(a, #000000, 0\.5\)/],
            ['unaliased deeper call in u inside whole endpoint signal', 'let v = 0.4\nlet u = cos(sin(v))\nlet a = rgb(sin(u), 1, 0)\nreturn colorMix(a, #000000, 0.5)', /colorMix\(a, #000000, 0\.5\)/],
            ['deeper bare signal abs(sin(u)) inside whole endpoint', 'let v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet a = rgb(abs(sin(u)), 1, 0)\nreturn colorMix(a, #000000, 0.5)', /colorMix\(a, #000000, 0\.5\)/],
            ['named inner signal in w', 'let v = 0.4\nlet w = snoise(x: v)\nlet u = cos(w)\nlet a = rgb(sin(u), 1, 0)\nreturn colorMix(a, #000000, 0.5)', /colorMix\(a, #000000, 0\.5\)/],
            ['non-finite arg in w', 'let bad = 1 / 0\nlet w = sin(bad)\nlet u = cos(w)\nlet a = rgb(sin(u), 1, 0)\nreturn colorMix(a, #000000, 0.5)', /colorMix\(a, #000000, 0\.5\)/],
            ['automation inside w', 'let m = midi(channel: 3)\nlet w = sin(m)\nlet u = cos(w)\nlet a = rgb(sin(u), 1, 0)\nreturn colorMix(a, #000000, 0.5)', /colorMix\(a, #000000, 0\.5\)/],
            ['4-arg colorMix', 'let v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet a = rgb(sin(u), 1, 0)\nreturn colorMix(a, #000000, 0.5, oklab)', /colorMix\(a, #000000, 0\.5, oklab\)/],
            ['kwarg space colorMix', 'let v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet a = rgb(sin(u), 1, 0)\nreturn colorMix(a, #000000, 0.5, space: oklab)', /colorMix\(\s*space: oklab,\s*a,\s*#000000,\s*0\.5\s*\)/],
            ['whole colorMix alias in inline object', 'let v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet a = rgb(sin(u), 1, 0)\nlet m = colorMix(a, #000000, 0.5)\nreturn { c: m }', /c: m/],
            ['nested object colorMix', 'let v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet a = rgb(sin(u), 1, 0)\nreturn { outer: { c: colorMix(a, #000000, 0.5) } }', /colorMix\(a, #000000, 0\.5\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
