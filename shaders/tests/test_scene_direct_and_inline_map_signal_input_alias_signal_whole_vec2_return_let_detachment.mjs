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

describe('detached math and snoise input aliases with positional signals in whole vec2 map aliases', () => {
    const cases = [
        {
            name: 'math input alias + signal whole from + literal whole to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(x)', 'let a = vec2(sin(v), 1)', 'let b = vec2(2, 10)'],
            expr: 'map(/* in */ w, /* from */ a, /* to */ b /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*sin\(0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|b|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 10])
            }
        },
        {
            name: 'snoise input alias + snoise whole from + literal whole to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = snoise(x)', 'let a = vec2(snoise(v), 1)', 'let b = vec2(2, 10)'],
            expr: 'map(/* in */ w, /* from */ a, /* to */ b /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(0\.8\),\s*\/\* from \*\/\s*vec2\(snoise\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|b|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'snoise')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 10])
            }
        },
        {
            name: 'math input alias + both whole signal aliases',
            vars: ['let x = 0.8', 'let u = 0.2', 'let v = 0.4', 'let w = sin(x)', 'let a = vec2(sin(v), 1)', 'let b = vec2(2, snoise(u))'],
            expr: 'map(/* in */ w, /* from */ a, /* to */ b /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*sin\(0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, snoise\(0\.2\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|b|u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.equal(call.args[2].args[0].value, 2)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].value, 0.2)
            }
        },
        {
            name: 'snoise input alias + single whole signal alias opposite inline literal vec2',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = snoise(x)', 'let a = vec2(sin(v), 1)'],
            expr: 'map(/* in */ w, /* from */ a, /* to */ vec2(2, 10) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 10])
            }
        },
        {
            name: 'snoise input alias + literal whole from + signal whole to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = snoise(x)', 'let a = vec2(0, 1)', 'let b = vec2(2, sin(v))'],
            expr: 'map(/* in */ w, /* from */ a, /* to */ b /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(0\.8\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(2, sin\(0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|b|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.equal(call.args[2].args[0].value, 2)
                assert.equal(call.args[2].args[1].name, 'sin')
                assert.equal(call.args[2].args[1].args[0].value, 0.4)
            }
        },
        {
            name: 'math input alias + repeated whole signal alias name and shared scalar child',
            vars: ['let v = 0.4', 'let w = sin(v)', 'let a = vec2(snoise(v), 1)'],
            expr: 'map(/* in */ w, /* from */ a, /* to */ a /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*sin\(0\.4\),\s*\/\* from \*\/\s*vec2\(snoise\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(snoise\(0\.4\), 1\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[0].name, 'snoise')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.equal(call.args[2].args[0].name, 'snoise')
                assert.equal(call.args[2].args[0].args[0].value, 0.4)
                assert.equal(call.args[2].args[1].value, 1)
            }
        },
        {
            name: 'math input alias + whole literal alias opposite inline signal vec2',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(x)', 'let a = vec2(0, 1)'],
            expr: 'map(/* in */ w, /* from */ a, /* to */ vec2(2, snoise(v)) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*sin\(0\.8\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(2, snoise\(0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.equal(call.args[2].args[0].value, 2)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].value, 0.4)
            }
        },
        {
            name: 'snoise input alias + whole signal alias opposite inline scalar let vec2',
            vars: ['let x = 0.8', 'let u = 0.2', 'let v = 0.4', 'let w = snoise(x)', 'let a = vec2(sin(v), 1)'],
            expr: 'map(/* in */ w, /* from */ a, /* to */ vec2(2, u) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 0\.2\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 0.2])
            }
        },
        {
            name: 'math input alias + inline signal vec2 opposite whole signal alias',
            vars: ['let x = 0.8', 'let u = 0.2', 'let v = 0.4', 'let w = cos(x)', 'let a = vec2(0, snoise(v))'],
            expr: 'map(/* in */ w, /* from */ vec2(sin(u), 10), /* to */ a /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*cos\(0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.2\), 10\),\s*\/\* to \*\/\s*vec2\(0, snoise\(0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'cos')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.2)
                assert.equal(call.args[1].args[1].value, 10)
                assert.equal(call.args[2].args[0].value, 0)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].value, 0.4)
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

    it('preserves live edits, partial visibility, source-free plans, signed zero, and whole-alias siblings', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, whole: m, fixed: map(0.2, vec2(0, 1), vec2(2, 4)) }`]
        ]) {
            const source = [
                'search synth',
                'let x = 0.8',
                'let u = 0.2',
                'let v = 0.4',
                'let w = sin(x)',
                'let a = vec2(sin(v), 1)',
                'let b = vec2(2, snoise(u))',
                ...(inline ? ['let m = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                `return ${wrap('map(w, a, b)')}`,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [], mode)

            const live = unparse(compiled)
            const editedLive = readMapCall(live.replace('x = 0.8', 'x = 0.65').replace('v = 0.4', 'v = 0.85').replace('u = 0.2', 'u = 0.55'), inline)
            assert.equal(editedLive.args[0].args[0].value, 0.65, `${mode} live x edit`)
            assert.equal(editedLive.args[1].args[0].args[0].value, 0.85, `${mode} live v edit`)
            assert.equal(editedLive.args[2].args[1].args[0].value, 0.55, `${mode} live u edit`)

            for (const subject of [compiled, stripSources(compiled)]) {
                const keepXV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'x' || item.name === 'v') })
                assert.match(keepXV, /\bx\b/, `${mode} keepXV x`)
                assert.match(keepXV, /\bv\b/, `${mode} keepXV v`)
                assert.doesNotMatch(keepXV, /\b(a|b|u|w)\b/, `${mode} keepXV drops a,b,u,w`)
                const editedKeepXV = readMapCall(keepXV.replace('x = 0.8', 'x = 0.25').replace('v = 0.4', 'v = 0.9'), inline)
                assert.equal(editedKeepXV.args[0].args[0].value, 0.25, `${mode} keepXV x edit`)
                assert.equal(editedKeepXV.args[1].args[0].args[0].value, 0.9, `${mode} keepXV v edit`)

                const keepA = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'a' || item.name === 'v') })
                assert.match(keepA, /\ba\b/, `${mode} keepA`)
                assert.doesNotMatch(keepA, /\b(b|u|w|x)\b/, `${mode} keepA drops b,u,w,x`)

                const keepW = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'w' || item.name === 'x') })
                assert.match(keepW, /\bw\b/, `${mode} keepW`)
                assert.doesNotMatch(keepW, /\b(a|b|u|v)\b/, `${mode} keepW drops a,b,u,v`)

                const saved = unparse({ ...subject, vars: [] })
                assert.doesNotMatch(saved, /\b(a|b|u|v|w|x)\b/, `${mode} full detach`)
                if (inline) {
                    assert.match(saved, /whole: map\(0\.3, vec2\(-1, 1\), vec2\(0, 5\)\)/)
                    assert.match(saved, /fixed: map\(0\.2, vec2\(0, 1\), vec2\(2, 4\)\)/)
                }
                assert.equal(unparse(compile(saved)), saved, `${mode} stable`)
            }

            const negZero = compile([
                'search synth',
                'let x = -0',
                'let v = -0',
                'let w = sin(x)',
                'let a = vec2(sin(v), 1)',
                'let b = vec2(2, 10)',
                ...(inline ? ['let m = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                `return ${wrap('map(w, a, b)')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const negCall = readMapCall(unparse({ ...negZero, vars: [] }), inline)
            assert.ok(Object.is(negCall.args[0].args[0].value, -0), `${mode} negZero x`)
            assert.ok(Object.is(negCall.args[1].args[0].args[0].value, -0), `${mode} negZero v`)
        }
    })

    it('preserves local shadowing without capturing shadowed child lets and enforces shared-part consensus', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, other: o }`]
        ]) {
            for (const block of [
                'if (true) {\n  let x = 0.9\n  let v = 0.9\n  RETURN\n}',
                'maybe(1) {\n  let x = 0.9\n  let v = 0.9\n  RETURN\n}'
            ]) {
                const shadowed = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let w = sin(x)',
                    'let a = vec2(sin(v), 1)',
                    'let b = vec2(2, 10)',
                    'let o = 5',
                    block.replace('RETURN', `return ${wrap('map(w, a, b)')}`),
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(shadowed.diagnostics, [], `${mode} shadowed`)
                const saved = unparse({ ...shadowed, vars: [] })
                assert.ok(saved.includes('map(sin(0.8), vec2(sin(0.4), 1), vec2(2, 10))'), `${mode} shadowed: ${saved}`)
                const savedKeep = unparse({ ...shadowed, vars: shadowed.vars.filter(item => item.name === 'x' || item.name === 'v') })
                assert.ok(savedKeep.includes('map(sin(0.8), vec2(sin(0.4), 1), vec2(2, 10))'), `${mode} shadowed keep: ${savedKeep}`)
            }

            const shared = overrideLines => {
                const program = compile([
                    'search synth',
                    'let x = 0.8',
                    'let u = 0.2',
                    'let v = 0.4',
                    'let w = snoise(x)',
                    'let a = vec2(sin(v), 1)',
                    'let b = vec2(2, snoise(u))',
                    'let o = 5',
                    `part p { if (true) { return ${wrap('map(w, a, b)')} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    ...overrideLines,
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(program.diagnostics, [], `${mode} shared`)
                return unparse({ ...program, vars: [] })
            }
            assert.ok(shared([]).includes('map(snoise(0.8), vec2(sin(0.4), 1), vec2(2, snoise(0.2)))'), `${mode} shared agree`)
            assert.ok(shared(['let x = 0.2', 'let w = snoise(x)']).includes('map(w, vec2(sin(0.4), 1), vec2(2, snoise(0.2)))'), `${mode} shared w-disagree`)
            assert.ok(shared(['let v = 0.9', 'let a = vec2(sin(v), 1)']).includes('map(snoise(0.8), a, vec2(2, snoise(0.2)))'), `${mode} shared a-disagree`)
            assert.ok(shared(['let u = 0.7', 'let b = vec2(2, snoise(u))']).includes('map(snoise(0.8), vec2(sin(0.4), 1), b)'), `${mode} shared b-disagree`)
            if (inline) {
                assert.match(shared(['let v = 0.9', 'let a = vec2(sin(v), 1)']), /other: 5/, `${mode} shared sibling`)
            }
        }
    })

    it('requires matching bindings on tampered plans and excludes invalid or out-of-scope shapes', () => {
        const directTampered = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet a = vec2(sin(v), 1)\nlet b = vec2(2, 10)\nreturn map(w, a, b)\nrender(o0)')
        assert.deepEqual(directTampered.diagnostics, [])
        findReturnPlan(directTampered).value.args[1]._varRef = 'other'
        assert.match(unparse({ ...directTampered, vars: [] }), /map\(sin\(0\.8\), a, vec2\(2, 10\)\)/)

        for (const [label, body, mutate, pattern] of [
            [
                'sparse whole from args direct',
                'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet a = vec2(sin(v), 1)\nlet b = vec2(2, 10)\nreturn map(w, a, b)',
                plan => { delete plan.value.args[1].args[1] },
                /map\(w, a, b\)/
            ],
            [
                'sparse whole to args inline',
                'let x = 0.8\nlet v = 0.4\nlet w = snoise(x)\nlet a = vec2(0, 1)\nlet b = vec2(2, sin(v))\nreturn { c: map(w, a, b) }',
                plan => { delete plan.value.properties.c.args[2].args[1] },
                /c: map\(w, a, b\)/
            ]
        ]) {
            const sparse = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(sparse.diagnostics, [], label)
            mutate(findReturnPlan(sparse))
            assert.match(unparse({ ...sparse, vars: [] }), pattern, label)
        }

        const excluded = [
            ['deeper input signal alias direct', 'let x = 0.8\nlet v = 0.4\nlet w = abs(sin(x))\nlet a = vec2(sin(v), 1)\nlet b = vec2(2, 10)\nreturn map(w, a, b)', /map\(w, a, b\)/],
            ['deeper signal inside a direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet a = vec2(abs(sin(v)), 1)\nlet b = vec2(2, 10)\nreturn map(w, a, b)', /map\(w, a, b\)/],
            ['deeper signal inside b inline', 'let x = 0.8\nlet v = 0.4\nlet w = snoise(x)\nlet a = vec2(sin(v), 1)\nlet b = vec2(2, snoise(snoise(v)))\nreturn { c: map(w, a, b) }', /c: map\(w, a, b\)/],
            ['named signal arg inside a inline', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet a = vec2(snoise(x: v), 1)\nlet b = vec2(2, 10)\nreturn { c: map(w, a, b) }', /c: map\(w, a, b\)/],
            ['non-finite arg inside b direct', 'let x = 0.8\nlet v = 0.4\nlet bad = 1 / 0\nlet w = sin(x)\nlet a = vec2(sin(v), 1)\nlet b = vec2(2, sin(bad))\nreturn map(w, a, b)', /map\(w, a, b\)/],
            ['automation inside a inline', 'let x = 0.8\nlet m = midi(channel: 3)\nlet w = sin(x)\nlet a = vec2(sin(m), 1)\nlet b = vec2(2, 10)\nreturn { c: map(w, a, b) }', /c: map\(w, a, b\)/],
            ['non-vec2 b direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet a = vec2(sin(v), 1)\nlet b = vec3(2, 10, 1)\nreturn map(w, a, b)', /map\(w, a, b\)/],
            ['4-arg map direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet a = vec2(sin(v), 1)\nlet b = vec2(2, 10)\nreturn map(w, a, b, true)', /map\(w, a, b, true\)/],
            ['named map controls inline', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet a = vec2(sin(v), 1)\nlet b = vec2(2, 10)\nreturn { c: map(w, from: a, to: b) }', /from: a/],
            ['nested object compiled', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet a = vec2(sin(v), 1)\nlet b = vec2(2, 10)\nreturn { outer: { c: map(w, a, b) } }', /c: map\(w, a, b\)/],
            ['whole aliased map direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet a = vec2(sin(v), 1)\nlet b = vec2(2, 10)\nlet m = map(w, a, b)\nreturn m', /return m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
