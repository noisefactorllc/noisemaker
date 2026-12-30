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

describe('detached math and snoise aliases in positional map input signal arguments', () => {
    const cases = [
        {
            name: 'math input wrapping math alias with inline literal ranges',
            vars: ['let v = 0.4', 'let w = sin(v)'],
            expr: 'map(/* in */ cos(w), /* from */ vec2(0, 1), /* to */ vec2(2, 10) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*cos\(sin\(0\.4\)\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'cos')
                assert.equal(call.args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].value, 0.4)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 10])
            }
        },
        {
            name: '2-arg snoise input wrapping math alias and scalar with whole range aliases',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)', 'let a = vec2(0, 1)', 'let b = vec2(2, 10)'],
            expr: 'map(/* in */ snoise(w, x), /* from */ a, /* to */ b /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(sin\(0\.4\), 0\.8\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|b|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].value, 0.4)
                assert.equal(call.args[0].args[1].value, 0.8)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 10])
            }
        },
        {
            name: 'binary math input wrapping scalar and snoise alias with inline scalar range',
            vars: ['let x = 0.8', 'let v = 0.4', 'let t = 0.2', 'let w = snoise(1, v)'],
            expr: 'map(/* in */ max(x, w), /* from */ vec2(t, 1), /* to */ vec2(2, 10) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*max\(0\.8, snoise\(1, 0\.4\)\),\s*\/\* from \*\/\s*vec2\(0\.2, 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(t|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'max')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[0].args[1].name, 'snoise')
                assert.deepEqual(call.args[0].args[1].args.map(n => n.value), [1, 0.4])
                assert.deepEqual(call.args[1].args.map(n => n.value), [0.2, 1])
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 10])
            }
        },
        {
            name: 'snoise input wrapping repeated math alias with single whole alias and inline signal range',
            vars: ['let v = 0.4', 'let u = 0.3', 'let w = sin(v)', 'let a = vec2(0, 1)'],
            expr: 'map(/* in */ snoise(w, w), /* from */ a, /* to */ vec2(2, cos(u)) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(sin\(0\.4\), sin\(0\.4\)\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(2, cos\(0\.3\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|u|v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].value, 0.4)
                assert.equal(call.args[0].args[1].name, 'sin')
                assert.equal(call.args[0].args[1].args[0].value, 0.4)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.equal(call.args[2].args[0].value, 2)
                assert.equal(call.args[2].args[1].name, 'cos')
                assert.equal(call.args[2].args[1].args[0].value, 0.3)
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
                'let a = vec2(0, 1)',
                'let b = vec2(2, 10)',
                ...(inline ? ['let o = 5'] : []),
                `return ${wrap('map(snoise(w, x), a, b)')}`,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [], mode)

            const live = unparse(compiled)
            const edited = readMapCall(live.replace('v = 0.4', 'v = 0.85').replace('x = 0.8', 'x = 0.25'), inline)
            assert.equal(edited.args[0].args[0].args[0].value, 0.85, `${mode} live v`)
            assert.equal(edited.args[0].args[1].value, 0.25, `${mode} live x`)

            for (const subject of [compiled, stripSources(compiled)]) {
                const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                assert.match(keepV, /\bv\b/, `${mode} keepV v`)
                assert.doesNotMatch(keepV, /\b(a|b|w|x)\b/, `${mode} keepV drops a,b,w,x`)
                const editedKeepV = readMapCall(keepV.replace('v = 0.4', 'v = 0.9'), inline)
                assert.equal(editedKeepV.args[0].args[0].args[0].value, 0.9, `${mode} keepV edit`)

                const keepW = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'w' || item.name === 'v') })
                assert.match(keepW, /\bw\b/, `${mode} keepW w`)
                assert.doesNotMatch(keepW, /\b(a|b|x)\b/, `${mode} keepW drops a,b,x`)

                const saved = unparse({ ...subject, vars: [] })
                assert.doesNotMatch(saved, /\b(a|b|v|w|x)\b/, `${mode} full detach`)
                assert.equal(unparse(compile(saved)), saved, `${mode} stable`)
            }

            const negZero = compile([
                'search synth',
                'let x = -0',
                'let v = -0',
                'let w = sin(v)',
                'let a = vec2(0, 1)',
                'let b = vec2(2, 10)',
                ...(inline ? ['let o = 5'] : []),
                `return ${wrap('map(snoise(w, x), a, b)')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const negCall = readMapCall(unparse({ ...negZero, vars: [] }), inline)
            assert.ok(Object.is(negCall.args[0].args[0].args[0].value, -0), `${mode} negZero v`)
            assert.ok(Object.is(negCall.args[0].args[1].value, -0), `${mode} negZero x`)

            for (const block of [
                'if (true) {\n  let v = 0.9\n  let x = 0.9\n  RETURN\n}',
                'maybe(1) {\n  let v = 0.9\n  let x = 0.9\n  RETURN\n}'
            ]) {
                const shadowed = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let w = sin(v)',
                    'let a = vec2(0, 1)',
                    'let b = vec2(2, 10)',
                    'let o = 5',
                    block.replace('RETURN', `return ${wrap('map(snoise(w, x), a, b)')}`),
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(shadowed.diagnostics, [], `${mode} shadowed`)
                const expected = 'map(snoise(sin(0.4), x), vec2(0, 1), vec2(2, 10))'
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
                    'let a = vec2(0, 1)',
                    'let b = vec2(2, 10)',
                    'let o = 5',
                    `part p { if (true) { return ${wrap('map(snoise(w, x), a, b)')} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    ...overrideLines,
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(program.diagnostics, [], `${mode} shared`)
                return unparse({ ...program, vars: [] })
            }
            assert.ok(shared([]).includes('map(snoise(sin(0.4), 0.8), vec2(0, 1), vec2(2, 10))'), `${mode} shared agree`)
            assert.ok(shared(['let v = 0.9', 'let w = sin(v)']).includes('map(snoise(w, 0.8), vec2(0, 1), vec2(2, 10))'), `${mode} shared w-disagree`)
            assert.ok(shared(['let x = 0.2']).includes('map(snoise(sin(0.4), x), vec2(0, 1), vec2(2, 10))'), `${mode} shared x-disagree`)
            assert.ok(shared(['let a = vec2(1, 3)']).includes('map(snoise(sin(0.4), 0.8), a, vec2(2, 10))'), `${mode} shared a-disagree`)
        }
    })

    it('requires matching bindings on tampered plans and preserves exclusions', () => {
        const tampered = compile('search synth\nlet v = 0.4\nlet w = sin(v)\nreturn map(cos(w), vec2(0, 1), vec2(2, 10))\nrender(o0)')
        assert.deepEqual(tampered.diagnostics, [])
        findReturnPlan(tampered).value.args[0].args[0]._varRef = 'other'
        assert.match(unparse({ ...tampered, vars: [] }), /map\(cos\(w\), vec2\(0, 1\), vec2\(2, 10\)\)/)

        const sparse = compile('search synth\nlet v = 0.4\nlet w = snoise(1, v)\nreturn map(cos(w), vec2(0, 1), vec2(2, 10))\nrender(o0)')
        assert.deepEqual(sparse.diagnostics, [])
        delete findReturnPlan(sparse).value.args[0].args[0].args[1]
        assert.match(unparse({ ...sparse, vars: [] }), /map\(cos\(w\), vec2\(0, 1\), vec2\(2, 10\)\)/)

        const excluded = [
            ['inline deeper call direct', 'let v = 0.4\nreturn map(cos(sin(v)), vec2(0, 1), vec2(2, 10))', /map\(cos\(sin\(v\)\), vec2\(0, 1\), vec2\(2, 10\)\)/],
            ['deeper alias inside cos direct', 'let v = 0.4\nlet w = abs(sin(v))\nreturn map(cos(w), vec2(0, 1), vec2(2, 10))', /map\(cos\(w\), vec2\(0, 1\), vec2\(2, 10\)\)/],
            ['named input signal arg inline', 'let v = 0.4\nlet w = sin(v)\nreturn { c: map(snoise(x: w), vec2(0, 1), vec2(2, 10)) }', /c: map\(snoise\(x: w\)/],
            ['named alias signal arg direct', 'let v = 0.4\nlet w = snoise(x: v)\nreturn map(cos(w), vec2(0, 1), vec2(2, 10))', /map\(cos\(w\), vec2\(0, 1\), vec2\(2, 10\)\)/],
            ['non-finite arg inside alias direct', 'let bad = 1 / 0\nlet w = sin(bad)\nreturn map(cos(w), vec2(0, 1), vec2(2, 10))', /map\(cos\(w\), vec2\(0, 1\), vec2\(2, 10\)\)/],
            ['automation inside alias inline', 'let m = midi(channel: 3)\nlet w = sin(m)\nreturn { c: map(cos(w), vec2(0, 1), vec2(2, 10)) }', /c: map\(cos\(w\), vec2\(0, 1\), vec2\(2, 10\)\)/],
            ['4-arg map direct', 'let v = 0.4\nlet w = sin(v)\nreturn map(cos(w), vec2(0, 1), vec2(2, 10), true)', /map\(cos\(w\), vec2\(0, 1\), vec2\(2, 10\), true\)/],
            ['named map controls inline', 'let v = 0.4\nlet w = sin(v)\nreturn { c: map(cos(w), from: vec2(0, 1), to: vec2(2, 10)) }', /from: vec2/],
            ['nested object compiled', 'let v = 0.4\nlet w = sin(v)\nreturn { outer: { c: map(cos(w), vec2(0, 1), vec2(2, 10)) } }', /c: map\(cos\(w\), vec2\(0, 1\), vec2\(2, 10\)\)/],
            ['whole aliased map direct', 'let v = 0.4\nlet w = sin(v)\nlet m = map(cos(w), vec2(0, 1), vec2(2, 10))\nreturn m', /return m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
