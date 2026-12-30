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

function readMapCall(source, inline = false, key = 'c') {
    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const value = findReturnPlan(active)?.value
    const call = inline ? value?.properties?.[key] : value
    assert.equal(call?.type, 'Call')
    assert.equal(call.name, 'map')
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

describe('detached signal aliases inside positional signals of inline map ranges', () => {
    const cases = [
        {
            name: 'math alias inside from-range cos with scalar map input',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)'],
            expr: 'map(/* in */ x, /* from */ vec2(0, cos(w)), /* to */ vec2(1, 2) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(0, cos\(sin\(0\.4\)\)\),\s*\/\* to \*\/\s*vec2\(1, 2\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.8)
                assert.equal(call.args[1].args[0].value, 0)
                assert.equal(call.args[1].args[1].name, 'cos')
                assert.equal(call.args[1].args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[1].args[0].args[0].value, 0.4)
                assert.deepEqual(call.args[2].args.map(n => n.value), [1, 2])
            }
        },
        {
            name: 'snoise alias inside to-range snoise with scalar map input',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = snoise(1, v)'],
            expr: 'map(/* in */ x, /* from */ vec2(0, 1), /* to */ vec2(snoise(w, x), 2) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(snoise\(snoise\(1, 0\.4\), 0\.8\), 2\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.8)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.equal(call.args[2].args[0].name, 'snoise')
                assert.equal(call.args[2].args[0].args[0].name, 'snoise')
                assert.deepEqual(call.args[2].args[0].args[0].args.map(n => n.value), [1, 0.4])
                assert.equal(call.args[2].args[0].args[1].value, 0.8)
                assert.equal(call.args[2].args[1].value, 2)
            }
        },
        {
            name: 'both inline ranges wrapping signal aliases with inline signal map input',
            vars: ['let x = 0.8', 'let v = 0.4', 'let t = 0.6', 'let w = sin(v)', 'let u = snoise(1, t)'],
            expr: 'map(/* in */ sin(x), /* from */ vec2(cos(w), 1), /* to */ vec2(2, max(u, x)) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*sin\(0\.8\),\s*\/\* from \*\/\s*vec2\(cos\(sin\(0\.4\)\), 1\),\s*\/\* to \*\/\s*vec2\(2, max\(snoise\(1, 0\.6\), 0\.8\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(t|u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'cos')
                assert.equal(call.args[1].args[0].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.equal(call.args[2].args[0].value, 2)
                assert.equal(call.args[2].args[1].name, 'max')
                assert.equal(call.args[2].args[1].args[0].name, 'snoise')
                assert.deepEqual(call.args[2].args[1].args[0].args.map(n => n.value), [1, 0.6])
                assert.equal(call.args[2].args[1].args[1].value, 0.8)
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
                        entry.verify(readMapCall(live, inline))

                        const saved = unparse({ ...compiled, vars: [] })
                        assert.doesNotMatch(saved, entry.forbidden, `${mode} ${scopeName} detached`)
                        entry.verify(readMapCall(saved, inline))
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

    it('preserves live edits, partial visibility, source-free plans, signed zero, shadowing, and shared parts', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, other: o }`]
        ]) {
            const source = [
                'search synth',
                'let x = 0.8',
                'let v = 0.4',
                'let w = sin(v)',
                ...(inline ? ['let o = 5'] : []),
                `return ${wrap('map(x, vec2(0, cos(w)), vec2(snoise(w, x), 2))')}`,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [], mode)

            const live = unparse(compiled)
            const edited = readMapCall(live.replace('v = 0.4', 'v = 0.85').replace('x = 0.8', 'x = 0.25'), inline)
            assert.equal(edited.args[0].value, 0.25, `${mode} live x`)
            assert.equal(edited.args[1].args[1].args[0].args[0].value, 0.85, `${mode} live v`)

            for (const subject of [compiled, stripSources(compiled)]) {
                const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                assert.match(keepV, /\bv\b/, `${mode} keepV v`)
                assert.doesNotMatch(keepV, /\b(w|x)\b/, `${mode} keepV drops w,x`)

                const keepW = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'w' || item.name === 'v') })
                assert.match(keepW, /\bw\b/, `${mode} keepW w`)
                assert.doesNotMatch(keepW, /\bx\b/, `${mode} keepW drops x`)

                const saved = unparse({ ...subject, vars: [] })
                assert.doesNotMatch(saved, /\b(v|w|x)\b/, `${mode} full detach`)
                assert.equal(unparse(compile(saved)), saved, `${mode} stable`)
            }

            const negZero = compile([
                'search synth',
                'let x = -0',
                'let v = -0',
                'let w = sin(v)',
                ...(inline ? ['let o = 5'] : []),
                `return ${wrap('map(x, vec2(0, cos(w)), vec2(snoise(w, x), 2))')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const negCall = readMapCall(unparse({ ...negZero, vars: [] }), inline)
            assert.ok(Object.is(negCall.args[0].value, -0), `${mode} negZero x`)
            assert.ok(Object.is(negCall.args[1].args[1].args[0].args[0].value, -0), `${mode} negZero v`)

            for (const block of [
                'if (true) {\n  let v = 0.9\n  RETURN\n}',
                'maybe(1) {\n  let v = 0.9\n  RETURN\n}'
            ]) {
                const shadowed = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let w = sin(v)',
                    'let o = 5',
                    block.replace('RETURN', `return ${wrap('map(x, vec2(0, cos(w)), vec2(1, 2))')}`),
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(shadowed.diagnostics, [], `${mode} shadowed`)
                const expected = 'map(0.8, vec2(0, cos(sin(0.4))), vec2(1, 2))'
                assert.ok(unparse({ ...shadowed, vars: [] }).includes(expected), `${mode} shadowed`)
                const keepShadow = unparse({ ...shadowed, vars: shadowed.vars.filter(item => item.name === 'v') })
                assert.ok(keepShadow.includes(expected), `${mode} shadowed keep: ${keepShadow}`)
            }

            const shared = overrideLines => {
                const program = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let w = sin(v)',
                    'let o = 5',
                    `part p { if (true) { return ${wrap('map(x, vec2(0, cos(w)), vec2(snoise(w, x), 2))')} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    ...overrideLines,
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(program.diagnostics, [], `${mode} shared`)
                return unparse({ ...program, vars: [] })
            }
            assert.ok(shared([]).includes('map(0.8, vec2(0, cos(sin(0.4))), vec2(snoise(sin(0.4), 0.8), 2))'), `${mode} shared agree`)
            assert.ok(shared(['let v = 0.9', 'let w = sin(v)']).includes('map(0.8, vec2(0, cos(w)), vec2(snoise(w, 0.8), 2))'), `${mode} shared w-disagree`)
            assert.ok(shared(['let x = 0.2']).includes('map(x, vec2(0, cos(sin(0.4))), vec2(snoise(sin(0.4), x), 2))'), `${mode} shared x-disagree`)
        }
    })

    it('requires matching bindings on tampered plans and preserves exclusions', () => {
        const tampered = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nreturn map(x, vec2(0, cos(w)), vec2(1, 2))\nrender(o0)')
        assert.deepEqual(tampered.diagnostics, [])
        findReturnPlan(tampered).value.args[1].args[1].args[0]._varRef = 'other'
        assert.match(unparse({ ...tampered, vars: [] }), /map\(0\.8, vec2\(0, cos\(w\)\), vec2\(1, 2\)\)/)

        const sparse = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = snoise(1, v)\nreturn map(x, vec2(0, cos(w)), vec2(1, 2))\nrender(o0)')
        assert.deepEqual(sparse.diagnostics, [])
        delete findReturnPlan(sparse).value.args[1].args[1].args[0].args[1]
        assert.match(unparse({ ...sparse, vars: [] }), /map\(0\.8, vec2\(0, cos\(w\)\), vec2\(1, 2\)\)/)

        const excluded = [
            ['inline deeper call inside range direct', 'let x = 0.8\nlet v = 0.4\nreturn map(x, vec2(0, cos(sin(v))), vec2(1, 2))', /cos\(sin\(v\)\)/],
            ['deeper alias inside range direct', 'let x = 0.8\nlet v = 0.4\nlet w = abs(sin(v))\nreturn map(x, vec2(0, cos(w)), vec2(1, 2))', /cos\(w\)/],
            ['named range signal arg inline', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nreturn { c: map(x, vec2(0, snoise(x: w)), vec2(1, 2)) }', /snoise\(x: w\)/],
            ['non-finite arg inside alias direct', 'let x = 0.8\nlet bad = 1 / 0\nlet w = sin(bad)\nreturn map(x, vec2(0, cos(w)), vec2(1, 2))', /cos\(w\)/],
            ['automation inside alias inline', 'let x = 0.8\nlet m = midi(channel: 3)\nlet w = sin(m)\nreturn { c: map(x, vec2(0, cos(w)), vec2(1, 2)) }', /cos\(w\)/],
            ['4-arg map direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nreturn map(x, vec2(0, cos(w)), vec2(1, 2), true)', /cos\(w\)/],
            ['named map controls inline', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nreturn { c: map(x, from: vec2(0, cos(w)), to: vec2(1, 2)) }', /cos\(w\)/],
            ['nested object compiled', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nreturn { outer: { c: map(x, vec2(0, cos(w)), vec2(1, 2)) } }', /cos\(w\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
