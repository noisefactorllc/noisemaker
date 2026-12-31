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

function readReturnCall(source, name, argCount, inline = false, key = 'c') {
    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const value = findReturnPlan(active)?.value
    const call = inline ? value?.properties?.[key] : value
    assert.equal(call?.type, 'Call')
    assert.equal(call.name, name)
    assert.equal(call.args?.length, argCount)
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

describe('detached positional math and snoise component aliases in vector and color returns', () => {
    const cases = [
        {
            name: 'vec2 with math alias',
            callee: 'vec2',
            argCount: 2,
            vars: ['let v = 0.4', 'let w = sin(v)'],
            expr: 'vec2(/* a */ w, /* b */ 1 /* end */)',
            pattern: /vec2\(\s*\/\* a \*\/\s*sin\(0\.4\),\s*\/\* b \*\/\s*1\s*\/\* end \*\/\s*\)/,
            markers: ['/* a */', '/* b */', '/* end */'],
            forbidden: /\b(v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.4)
                assert.equal(call.args[1].value, 1)
            }
        },
        {
            name: 'vec3 with math alias',
            callee: 'vec3',
            argCount: 3,
            vars: ['let v = 0.4', 'let w = sin(v)'],
            expr: 'vec3(/* a */ w, /* b */ 0, /* c */ 1 /* end */)',
            pattern: /vec3\(\s*\/\* a \*\/\s*sin\(0\.4\),\s*\/\* b \*\/\s*0,\s*\/\* c \*\/\s*1\s*\/\* end \*\/\s*\)/,
            markers: ['/* a */', '/* b */', '/* c */', '/* end */'],
            forbidden: /\b(v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.4)
                assert.equal(call.args[1].value, 0)
                assert.equal(call.args[2].value, 1)
            }
        },
        {
            name: 'vec3 with 2-arg snoise alias',
            callee: 'vec3',
            argCount: 3,
            vars: ['let v = 0.4', 'let w = snoise(1, v)'],
            expr: 'vec3(/* a */ w, /* b */ 0, /* c */ 1 /* end */)',
            pattern: /vec3\(\s*\/\* a \*\/\s*snoise\(1, 0\.4\),\s*\/\* b \*\/\s*0,\s*\/\* c \*\/\s*1\s*\/\* end \*\/\s*\)/,
            markers: ['/* a */', '/* b */', '/* c */', '/* end */'],
            forbidden: /\b(v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.deepEqual(call.args[0].args.map(n => n.value), [1, 0.4])
                assert.equal(call.args[1].value, 0)
                assert.equal(call.args[2].value, 1)
            }
        },
        {
            name: 'vec4 with mixed math and snoise aliases and scalar let',
            callee: 'vec4',
            argCount: 4,
            vars: ['let v = 0.4', 'let t = 0.7', 'let k = 0.25', 'let w = sin(v)', 'let u = snoise(1, t)'],
            expr: 'vec4(/* a */ w, /* b */ k, /* c */ u, /* d */ 1 /* end */)',
            pattern: /vec4\(\s*\/\* a \*\/\s*sin\(0\.4\),\s*\/\* b \*\/\s*0\.25,\s*\/\* c \*\/\s*snoise\(1, 0\.7\),\s*\/\* d \*\/\s*1\s*\/\* end \*\/\s*\)/,
            markers: ['/* a */', '/* b */', '/* c */', '/* d */', '/* end */'],
            forbidden: /\b(k|t|u|v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.4)
                assert.equal(call.args[1].value, 0.25)
                assert.equal(call.args[2].name, 'snoise')
                assert.deepEqual(call.args[2].args.map(n => n.value), [1, 0.7])
                assert.equal(call.args[3].value, 1)
            }
        },
        {
            name: 'rgb with math alias and inline nested signal',
            callee: 'rgb',
            argCount: 3,
            vars: ['let v = 0.4', 'let t = 0.2', 'let w = sin(v)'],
            expr: 'rgb(/* a */ w, /* b */ cos(t), /* c */ 1 /* end */)',
            pattern: /rgb\(\s*\/\* a \*\/\s*sin\(0\.4\),\s*\/\* b \*\/\s*cos\(0\.2\),\s*\/\* c \*\/\s*1\s*\/\* end \*\/\s*\)/,
            markers: ['/* a */', '/* b */', '/* c */', '/* end */'],
            forbidden: /\b(t|v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.4)
                assert.equal(call.args[1].name, 'cos')
                assert.equal(call.args[1].args[0].value, 0.2)
                assert.equal(call.args[2].value, 1)
            }
        },
        {
            name: 'rgba with snoise alias and repeated alias name',
            callee: 'rgba',
            argCount: 4,
            vars: ['let v = 0.4', 'let w = snoise(1, v)'],
            expr: 'rgba(/* a */ w, /* b */ 0, /* c */ w, /* d */ 1 /* end */)',
            pattern: /rgba\(\s*\/\* a \*\/\s*snoise\(1, 0\.4\),\s*\/\* b \*\/\s*0,\s*\/\* c \*\/\s*snoise\(1, 0\.4\),\s*\/\* d \*\/\s*1\s*\/\* end \*\/\s*\)/,
            markers: ['/* a */', '/* b */', '/* c */', '/* d */', '/* end */'],
            forbidden: /\b(v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.deepEqual(call.args[0].args.map(n => n.value), [1, 0.4])
                assert.equal(call.args[1].value, 0)
                assert.equal(call.args[2].name, 'snoise')
                assert.deepEqual(call.args[2].args.map(n => n.value), [1, 0.4])
                assert.equal(call.args[3].value, 1)
            }
        },
        {
            name: 'positional hsl with math and snoise aliases',
            callee: 'hsl',
            argCount: 3,
            vars: ['let v = 0.4', 'let t = 0.6', 'let w = sin(v)', 'let u = snoise(1, t)'],
            expr: 'hsl(/* a */ w, /* b */ u, /* c */ 0.5 /* end */)',
            pattern: /hsl\(\s*\/\* a \*\/\s*sin\(0\.4\),\s*\/\* b \*\/\s*snoise\(1, 0\.6\),\s*\/\* c \*\/\s*0\.5\s*\/\* end \*\/\s*\)/,
            markers: ['/* a */', '/* b */', '/* c */', '/* end */'],
            forbidden: /\b(t|u|v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.4)
                assert.equal(call.args[1].name, 'snoise')
                assert.deepEqual(call.args[1].args.map(n => n.value), [1, 0.6])
                assert.equal(call.args[2].value, 0.5)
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
                        entry.verify(readReturnCall(live, entry.callee, entry.argCount, inline))

                        const saved = unparse({ ...compiled, vars: [] })
                        assert.doesNotMatch(saved, entry.forbidden, `${mode} ${scopeName} detached`)
                        entry.verify(readReturnCall(saved, entry.callee, entry.argCount, inline))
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
        for (const [callee, expr, expectedZero] of [
            ['vec3', 'vec3(w, u, 1)', 'vec3(sin(-0), snoise(1, -0), 1)'],
            ['rgb', 'rgb(w, u, 1)', 'rgb(sin(-0), snoise(1, -0), 1)']
        ]) {
            for (const [inline, mode, wrap] of [
                [false, 'direct', callExpr => callExpr],
                [true, 'inline', callExpr => `{ c: ${callExpr}, other: o }`]
            ]) {
                const source = [
                    'search synth',
                    'let v = 0.4',
                    'let t = 0.6',
                    'let w = sin(v)',
                    'let u = snoise(1, t)',
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap(expr)}`,
                    'render(o0)'
                ].join('\n')
                const compiled = compile(source)
                assert.deepEqual(compiled.diagnostics, [], `${callee} ${mode}`)

                const live = unparse(compiled)
                const edited = readReturnCall(live.replace('v = 0.4', 'v = 0.85').replace('t = 0.6', 't = 0.25'), callee, 3, inline)
                assert.equal(edited.args[0].args[0].value, 0.85, `${callee} ${mode} live v`)
                assert.equal(edited.args[1].args[1].value, 0.25, `${callee} ${mode} live t`)

                for (const subject of [compiled, stripSources(compiled)]) {
                    const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                    assert.match(keepV, /\bv\b/, `${callee} ${mode} keepV v`)
                    assert.doesNotMatch(keepV, /\b(t|u|w)\b/, `${callee} ${mode} keepV drops t,u,w`)
                    const editedKeepV = readReturnCall(keepV.replace('v = 0.4', 'v = 0.9'), callee, 3, inline)
                    assert.equal(editedKeepV.args[0].args[0].value, 0.9, `${callee} ${mode} keepV edit`)

                    const keepW = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'w' || item.name === 'v') })
                    assert.match(keepW, /\bw\b/, `${callee} ${mode} keepW w`)
                    assert.doesNotMatch(keepW, /\b(t|u)\b/, `${callee} ${mode} keepW drops t,u`)

                    const saved = unparse({ ...subject, vars: [] })
                    assert.doesNotMatch(saved, /\b(t|u|v|w)\b/, `${callee} ${mode} full detach`)
                    assert.equal(unparse(compile(saved)), saved, `${callee} ${mode} stable`)
                }

                const negZero = compile([
                    'search synth',
                    'let v = -0',
                    'let t = -0',
                    'let w = sin(v)',
                    'let u = snoise(1, t)',
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap(expr)}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(negZero.diagnostics, [], `${callee} ${mode} negZero`)
                const negSaved = unparse({ ...negZero, vars: [] })
                assert.ok(negSaved.includes(expectedZero), `${callee} ${mode} negZero: ${negSaved}`)
                const negCall = readReturnCall(negSaved, callee, 3, inline)
                assert.ok(Object.is(negCall.args[0].args[0].value, -0), `${callee} ${mode} negZero w`)
                assert.ok(Object.is(negCall.args[1].args[1].value, -0), `${callee} ${mode} negZero u`)

                for (const block of [
                    'if (true) {\n  let v = 0.9\n  let t = 0.9\n  RETURN\n}',
                    'maybe(1) {\n  let v = 0.9\n  let t = 0.9\n  RETURN\n}'
                ]) {
                    const shadowed = compile([
                        'search synth',
                        'let v = 0.4',
                        'let t = 0.6',
                        'let w = sin(v)',
                        'let u = snoise(1, t)',
                        'let o = 5',
                        block.replace('RETURN', `return ${wrap(expr)}`),
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(shadowed.diagnostics, [], `${callee} ${mode} shadowed`)
                    const expected = `${callee}(sin(0.4), snoise(1, 0.6), 1)`
                    assert.ok(unparse({ ...shadowed, vars: [] }).includes(expected), `${callee} ${mode} shadowed`)
                    const keepShadow = unparse({ ...shadowed, vars: shadowed.vars.filter(item => item.name === 'v' || item.name === 't') })
                    assert.ok(keepShadow.includes(expected), `${callee} ${mode} shadowed keep: ${keepShadow}`)
                }

                const shared = overrideLines => {
                    const program = compile([
                        'search synth',
                        'let v = 0.4',
                        'let t = 0.6',
                        'let w = sin(v)',
                        'let u = snoise(1, t)',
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
                assert.ok(shared([]).includes(`${callee}(sin(0.4), snoise(1, 0.6), 1)`), `${callee} ${mode} shared agree`)
                assert.ok(shared(['let v = 0.9', 'let w = sin(v)']).includes(`${callee}(w, snoise(1, 0.6), 1)`), `${callee} ${mode} shared w-disagree`)
                assert.ok(shared(['let t = 0.9', 'let u = snoise(1, t)']).includes(`${callee}(sin(0.4), u, 1)`), `${callee} ${mode} shared u-disagree`)
            }
        }
    })

    it('restores a named signal in a detached vec3 alias', () => {
        const compiled = compile('search synth\nlet v = 0.4\nlet w = sin(v)\nlet m = vec3(w, 0, 1)\nreturn m\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /return vec3\(sin\(0\.4\), 0, 1\)/)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('restores a named signal in a detached inline rgb alias', () => {
        const compiled = compile('search synth\nlet v = 0.4\nlet w = sin(v)\nlet m = rgb(w, 0, 1)\nreturn { c: m }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /c: rgb\(sin\(0\.4\), 0, 1\)/)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('requires matching bindings on tampered plans and preserves exclusions', () => {
        const tampered = compile('search synth\nlet v = 0.4\nlet w = sin(v)\nreturn vec3(w, 0, 1)\nrender(o0)')
        assert.deepEqual(tampered.diagnostics, [])
        findReturnPlan(tampered).value.args[0]._varRef = 'other'
        assert.match(unparse({ ...tampered, vars: [] }), /vec3\(w, 0, 1\)/)

        const inlineTampered = compile('search synth\nlet v = 0.4\nlet w = sin(v)\nreturn { c: rgb(w, 0, 1) }\nrender(o0)')
        assert.deepEqual(inlineTampered.diagnostics, [])
        findReturnPlan(inlineTampered).value.properties.c.args[0]._varRef = 'other'
        assert.match(unparse({ ...inlineTampered, vars: [] }), /c: rgb\(w, 0, 1\)/)

        const sparse = compile('search synth\nlet v = 0.4\nlet w = snoise(1, v)\nreturn rgb(w, 0, 1)\nrender(o0)')
        assert.deepEqual(sparse.diagnostics, [])
        delete findReturnPlan(sparse).value.args[0].args[1]
        assert.match(unparse({ ...sparse, vars: [] }), /rgb\(w, 0, 1\)/)

        const inlineSparse = compile('search synth\nlet v = 0.4\nlet w = snoise(1, v)\nreturn { c: vec3(w, 0, 1) }\nrender(o0)')
        assert.deepEqual(inlineSparse.diagnostics, [])
        delete findReturnPlan(inlineSparse).value.properties.c.args[0].args[1]
        assert.match(unparse({ ...inlineSparse, vars: [] }), /c: vec3\(w, 0, 1\)/)

        const excluded = [
            ['deeper math alias in vec3 direct', 'let v = 0.4\nlet w = abs(sin(v))\nreturn vec3(w, 0, 1)', /vec3\(w, 0, 1\)/],
            ['deeper snoise alias in rgb inline', 'let v = 0.4\nlet w = snoise(1, sin(v))\nreturn { c: rgb(w, 0, 1) }', /c: rgb\(w, 0, 1\)/],
            ['named snoise arg alias in vec3 inline', 'let v = 0.4\nlet w = snoise(x: v)\nreturn { c: vec3(w, 0, 1) }', /c: vec3\(w, 0, 1\)/],
            ['non-finite arg alias in rgb direct', 'let bad = 1 / 0\nlet w = sin(bad)\nreturn rgb(w, 0, 1)', /rgb\(w, 0, 1\)/],
            ['automation inside alias in vec3 direct', 'let m = midi(channel: 3)\nlet w = sin(m)\nreturn vec3(w, 0, 1)', /vec3\(w, 0, 1\)/],
            ['keyword hsl direct', 'let v = 0.4\nlet w = sin(v)\nreturn hsl(h: w, s: 0.5, l: 0.5)', /hsl\(\s*h: w/],
            ['mixed hsl direct', 'let v = 0.4\nlet w = sin(v)\nreturn hsl(w, s: 0.5, l: 0.5)', /hsl\(\s*s: 0\.5,\s*l: 0\.5,\s*w\s*\)/],
            ['nested object vec3', 'let v = 0.4\nlet w = sin(v)\nreturn { outer: { c: vec3(w, 0, 1) } }', /c: vec3\(w, 0, 1\)/],
            ['dependent signal in whole aliased vec3 direct', 'let v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet m = vec3(u, 0, 1)\nreturn m', /return m/],
            ['dependent signal in whole aliased rgb inline', 'let v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nlet m = rgb(u, 0, 1)\nreturn { c: m }', /c: m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})

describe('detached signal aliases inside positional vector and color signals', () => {
    const program = source => {
        const result = compile(source)
        assert.deepEqual(result.diagnostics, [])
        return result
    }
    const defs = 'search synth\nlet v = 0.4\nlet w = sin(v)\nlet u = snoise(1, v)\n'
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const stmt = expr => 'return ' + (inline ? '{c: ' + expr + '}' : expr)
        for (const name of ['vec3', 'rgb']) {
            const expr = stmt(name + '(cos(w), snoise(u, v), 1)')
            it('retains local ' + shape + ' ' + name + ' arguments without capturing outer values', () => {
                const local = decl => {
                    const result = program(defs + 'if (true) { ' + decl + '\n' + expr + ' }\nrender(o0)')
                    return unparse({ ...result, vars: result.vars.filter(item => item.name === 'v') })
                }
                const shadow = local('let v = 0.7')
                assert.ok(shadow.includes('cos(sin(0.4)), snoise(snoise(1, 0.4), v)'))
                const [a, b] = readReturnCall(shadow, name, 3, inline).args
                assert.equal(a.args[0].args[0].value, 0.4)
                assert.equal(b.args[0].args[1].value, 0.4)
                assert.equal(b.args[1].value, 0.7)
                assert.ok(local('let w = cos(0.6)').includes('cos(w)'))
            })

            it('compares shared ' + shape + ' ' + name + ' signal arguments independently', () => {
                const shared = signal => {
                    const part = 'part p { if (true) { ' + expr + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                    const result = program(defs + part + 'let w = ' + signal + '\nuse(p, _id: "last")\nrender(o0)')
                    return unparse({ ...result, vars: [] })
                }
                assert.ok(shared('sin(v)').includes('cos(sin(0.4)), snoise(snoise(1, 0.4), 0.4)'))
                for (const signal of ['sin(0.9)', 'cos(v)']) {
                    assert.ok(shared(signal).includes('cos(w), snoise(snoise(1, 0.4), 0.4)'))
                }
            })

            it('excludes unsupported ' + shape + ' ' + name + ' inner aliases', () => {
                for (const signal of ['sin(cos(v))', 'sin(v, 1)', 'snoise(x: v)', 'sin(1 / 0)']) {
                    const source = defs + 'let t = ' + signal + '\n' + stmt(name + '(cos(t), 0, 1)') + '\nrender(o0)'
                    assert.ok(unparse({ ...program(source), vars: [] }).includes('cos(t)'))
                }
            })
        }

        for (const [name, count] of [['vec2', 2], ['vec3', 3], ['vec4', 4], ['rgb', 3], ['rgba', 4], ['hsl', 3]]) {
            const call = name + '(cos(/* keep */ w), snoise(u, v)' + ', 1'.repeat(count - 2) + ')'
            const read = text => readReturnCall(text, name, count, inline).args
            for (const mode of ['compiled', 'skipped']) {
                it('restores ' + mode + ' ' + shape + ' ' + name + ' inner signal aliases', () => {
                    const body = mode === 'compiled' ? stmt(call) : 'part p { if (true) { ' + stmt(call) + ' } }\nmaybe(0) { use(p) }'
                    const compiled = program(defs + body + '\nrender(o0)')
                    const save = names => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                    const check = (text, value) => {
                        const [a, b] = read(text)
                        assert.equal(a.name, 'cos')
                        assert.equal(a.args[0].name, 'sin')
                        assert.equal(a.args[0].args[0].value, value)
                        assert.equal(b.name, 'snoise')
                        assert.equal(b.args[0].name, 'snoise')
                        assert.deepEqual(b.args[0].args.map(arg => arg.value), [1, value])
                        assert.equal(b.args[1].value, value)
                    }
                    const live = unparse(compiled)
                    check(live.replace('v = 0.4', 'v = 0.7'), 0.7)
                    const detached = save([])
                    check(detached, 0.4)
                    assert.equal(detached.split('/* keep */').length, 2)
                    const reopened = program(detached)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), detached)
                    check(save(['v']).replace('v = 0.4', 'v = 0.9'), 0.9)
                    assert.equal(unparse(compiled), live)
                    if (mode === 'compiled') {
                        const plan = { ...stripSources(compiled), vars: [] }
                        check(unparse(plan), 0.4)
                        const visible = unparse(plan, {}, { visibleLets: ['w', 'u'] })
                        assert.match(visible, /cos\((?:\/\* keep \*\/ )?w\), snoise\(u, 0\.4\)/)
                        const child = unparse(plan, {}, { visibleLets: ['v'] })
                        assert.ok(child.includes('sin(v)'))
                        assert.ok(child.includes('snoise(snoise(1, v), v)'))
                    }
                })
            }
        }
    }
})

describe('aliased inputs of positional return signal aliases', () => {
    for (const inline of [false, true]) {
        const label = inline ? 'inline' : 'direct'
        const statement = expr => 'return ' + (inline ? '{c: ' + expr + '}' : expr)
        const program = (body, w, u = 'cos(w)') => {
            const compiled = compile('search synth\nlet v = 0.4\nlet x = 0.8\nlet w = ' + w + '\nlet u = ' + u + '\n' + body + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return compiled
        }
        for (const [name, signal] of [['sin', 'sin(v)'], ['snoise', 'snoise(1, v)']]) {
            for (const [expr, callee, count, slot] of [
                ['vec3(u, 0, 1)', 'vec3', 3, 0], ['rgb(0, u, 1)', 'rgb', 3, 1],
                ['max(u, x)', 'max', 2, 0], ['snoise(u, 1)', 'snoise', 2, 0]
            ]) {
                const stmt = statement(expr.replace(/\bu\b/, '/* signal */ u'))
                const read = text => {
                    const call = readReturnCall(text, callee, count, inline).args[slot]
                    assert.equal(call.type, 'Call')
                    assert.equal(call.name, 'cos')
                    assert.equal(call.args[0].type, 'Call')
                    assert.equal(call.args[0].name, name)
                    return call.args[0].args.at(-1).value
                }
                it('saves ' + label + ' ' + expr + ' with ' + signal + ' as an input', () => {
                    for (const body of [stmt, 'if (true) { ' + stmt + ' }', 'maybe(0) { ' + stmt + ' }',
                        'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                        const source = program(body, signal)
                        const save = (...names) => unparse({ ...source, vars: source.vars.filter(item => names.includes(item.name)) })
                        const saved = save()
                        assert.equal(read(saved), 0.4)
                        assert.equal(saved.split('/* signal */').length, 2)
                        assert.match(unparse(source), /\/\* signal \*\/\s*u\b/)
                        assert.equal(read(unparse(source).replace('v = 0.4', 'v = 0.6')), 0.6)
                        assert.equal(read(save('v').replace('v = 0.4', 'v = 0.7')), 0.7)
                        assert.match(save('v', 'w'), /cos\(w\)/)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, source.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        if (body === stmt) {
                            const stripped = { ...stripSources(source), vars: [] }
                            assert.equal(read(unparse(stripped)), 0.4)
                            assert.match(unparse(stripped, {}, { visibleLets: ['w'] }), /cos\(w\)/)
                            assert.match(unparse(stripped, {}, { visibleLets: ['u'] }), /\bu\b/)
                        }
                    }
                })
                it('preserves ' + label + ' ' + expr + ' through local shadows and shared ' + signal + ' uses', () => {
                    for (const shadow of ['let v = 0.9', 'let w = sin(0.9)']) {
                        const local = program('if (true) { ' + shadow + '\n' + stmt + ' }', signal)
                        const saved = unparse({ ...local, vars: local.vars.filter(item => item.name !== 'u') })
                        assert.equal(read(saved), 0.4)
                    }
                    const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                    const shared = expr => unparse({ ...program(part + 'let u = ' + expr + '\nuse(p, _id: "last")', signal), vars: [] })
                    assert.equal(read(shared('cos(w)')), 0.4)
                    assert.match(shared('sin(w)'), /\/\* signal \*\/\s*u\b/)
                    assert.match(shared('cos(x)'), /\/\* signal \*\/\s*u\b/)
                })
            }
        }
        it('limits ' + label + ' expansion to a single layer of aliased inputs', () => {
            const stmt = statement('max(u, x)')
            const save = (body, value) => unparse({ ...program(body, 'sin(v)', value), vars: [] })
            assert.match(save(stmt, 'snoise(1, w)'), /max\(snoise\(1, sin\(0\.4\)\), 0\.8\)/)
            assert.match(save(stmt, 'pow(w, w)'), /max\(pow\(sin\(0\.4\), sin\(0\.4\)\), 0\.8\)/)
            const deeper = save('let t = abs(u)\n' + statement('max(t, x)'), 'cos(w)')
            assert.match(deeper, /max\(t, 0\.8\)/)
        })
        it('retains unsupported or deeper ' + label + ' aliases', () => {
            const save = (expr, u, w = 'sin(v)') => unparse({ ...program(statement(expr), w, u), vars: [] })
            for (const input of ['cos(sin(v))', 'cos(x: w)', 'cos(w, 1)', 'snoise(x: w)']) {
                assert.match(save('vec3(u, 0, 1)', input), /vec3\(u, 0, 1\)/)
            }
            for (const inner of ['sin(x: v)', 'sin(cos(v))', 'sin(1 / 0)', 'snoise(1, 2, 3, 4, 5)']) {
                assert.match(save('max(u, x)', 'cos(w)', inner), /max\(u, 0\.8\)/)
            }
        })
    }
})

describe('dependent aliases inside vector and color component signals', () => {
    for (const inline of [false, true]) {
        const label = inline ? 'inline' : 'direct'
        const wrap = expr => 'return ' + (inline ? '{c: ' + expr + '}' : expr)
        const program = (body, signal, value = 'cos(w)') => {
            const source = 'search synth\nlet v = 0.4\nlet x = 0.8\nlet w = ' + signal + '\nlet u = ' + value + '\n'
            const compiled = compile(source + body + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return compiled
        }
        for (const [name, count] of [['vec2', 2], ['rgb', 3]]) {
            const stmt = wrap(name + '(sin(/* keep */ u), ' + (count === 3 ? '0, ' : '') + 'snoise(u, x))')
            const read = text => readReturnCall(text, name, count, inline).args
            for (const [child, signal] of [['sin', 'sin(v)'], ['snoise', 'snoise(1, v)']]) {
                const check = (text, v = 0.4) => {
                    const args = read(text)
                    assert.equal(args[0].name, 'sin')
                    assert.equal(args.at(-1).name, 'snoise')
                    for (const arg of [args[0], args.at(-1)]) {
                        const nested = arg.args[0]
                        assert.equal(nested.type, 'Call')
                        assert.equal(nested.name, 'cos')
                        assert.equal(nested.args[0].name, child)
                        assert.equal(nested.args[0].args.at(-1).value, v)
                    }
                }
                it('restores ' + label + ' ' + name + ' component inputs depending on ' + signal, () => {
                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', 'if (true) { ' + stmt + ' }',
                        'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                        const compiled = program(body, signal)
                        const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                        const saved = save()
                        check(saved)
                        assert.equal(read(saved).at(-1).args[1].value, 0.8)
                        assert.equal(saved.split('/* keep */').length, 2)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        check(unparse(compiled).replace('v = 0.4', 'v = 0.6'), 0.6)
                        check(save('v').replace('v = 0.4', 'v = 0.7'), 0.7)
                        assert.match(save('v', 'w'), /snoise\(cos\(w\), 0\.8\)/)
                        assert.match(save('v', 'w', 'u'), /snoise\(u, 0\.8\)/)
                    }
                })
                it('honors ' + label + ' ' + name + ' local and visible names for ' + signal, () => {
                    for (const shadow of ['let v = 0.9', 'let w = cos(0.9)']) {
                        const compiled = program('if (true) { ' + shadow + '\n' + stmt + ' }', signal)
                        check(unparse({ ...compiled, vars: compiled.vars.filter(item => item.name !== 'u') }))
                        check(unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v') }))
                    }
                    const local = program('if (true) { let u = 0.9\n' + stmt + ' }', signal)
                    assert.match(unparse({ ...local, vars: [] }), /snoise\(u, 0\.8\)/)
                    const stripped = { ...stripSources(program(stmt, signal)), vars: [] }
                    check(unparse(stripped))
                    assert.match(unparse(stripped, {}, { visibleLets: ['w'] }), /snoise\(cos\(w\), 0\.8\)/)
                    assert.match(unparse(stripped, {}, { visibleLets: ['u'] }), /snoise\(u, 0\.8\)/)
                })
                it('compares shared ' + label + ' ' + name + ' inputs depending on ' + signal, () => {
                    const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "a") }\n'
                    const shared = defs => unparse({ ...program(part + defs + '\nuse(p, _id: "b")', signal), vars: [] })
                    check(shared('let u = cos(w)'))
                    const changed = shared('let x = 0.9')
                    check(changed)
                    assert.match(changed, /, x\)/)
                    assert.match(shared('let w = sin(0.9)\nlet u = cos(w)'), /snoise\(u, 0\.8\)/)
                })
            }
            it('rejects unsupported ' + label + ' ' + name + ' component inputs', () => {
                for (const value of ['cos(x: w)', 'cos(w, 1)', 'cos(sin(w))', 'max(1 / 0, w)']) {
                    assert.match(unparse({ ...program(stmt, 'sin(v)', value), vars: [] }), /snoise\(u, 0\.8\)/)
                }
                const deeper = program('let t = abs(u)\n' + stmt.replace(/\bu\b/g, 't'), 'sin(v)')
                assert.match(unparse({ ...deeper, vars: [] }), /snoise\(t, 0\.8\)/)
                const sparse = program(stmt, 'snoise(1, v)')
                const value = findReturnPlan(sparse).value
                const call = inline ? value.properties.c : value
                delete call.args.at(-1).args[0].args[0].args[1]
                assert.match(unparse({ ...sparse, vars: [] }), /snoise\(u, 0\.8\)/)
            })
        }
    }
})
