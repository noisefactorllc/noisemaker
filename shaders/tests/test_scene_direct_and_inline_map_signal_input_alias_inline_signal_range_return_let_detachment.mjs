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

describe('detached math and snoise input aliases with positional signals in inline map ranges', () => {
    const cases = [
        {
            name: 'math input alias + both inline signal ranges',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(x)'],
            expr: 'map(/* in */ w, /* from */ vec2(sin(v), 1), /* to */ vec2(2, snoise(v)) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*sin\(0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, snoise\(0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.equal(call.args[2].args[0].value, 2)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].value, 0.4)
            }
        },
        {
            name: 'snoise input alias + both inline signal ranges',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = snoise(x)'],
            expr: 'map(/* in */ w, /* from */ vec2(sin(v), 1), /* to */ vec2(2, snoise(v)) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, snoise\(0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.equal(call.args[2].args[0].value, 2)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].value, 0.4)
            }
        },
        {
            name: 'math input alias + signal from range opposite literal vec2',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(x)'],
            expr: 'map(/* in */ w, /* from */ vec2(sin(v), 1), /* to */ vec2(2, 10) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*sin\(0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(v|w|x)\b/,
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
            name: 'snoise input alias + literal from range opposite signal to range',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = snoise(x)'],
            expr: 'map(/* in */ w, /* from */ vec2(0, 1), /* to */ vec2(2, snoise(v)) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(0\.8\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(2, snoise\(0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.equal(call.args[2].args[0].value, 2)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].value, 0.4)
            }
        },
        {
            name: 'multi-arg math input alias + multi-arg signal inline ranges',
            vars: ['let x = 0.8', 'let y = 3', 'let u = 2', 'let v = 0.4', 'let w = pow(x, y)'],
            expr: 'map(/* in */ w, /* from */ vec2(pow(v, u), 1), /* to */ vec2(2, snoise(1, v)) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*pow\(0\.8, 3\),\s*\/\* from \*\/\s*vec2\(pow\(0\.4, 2\), 1\),\s*\/\* to \*\/\s*vec2\(2, snoise\(1, 0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(u|v|w|x|y)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'pow')
                assert.deepEqual(call.args[0].args.map(n => n.value), [0.8, 3])
                assert.equal(call.args[1].args[0].name, 'pow')
                assert.deepEqual(call.args[1].args[0].args.map(n => n.value), [0.4, 2])
                assert.equal(call.args[1].args[1].value, 1)
                assert.equal(call.args[2].args[0].value, 2)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.deepEqual(call.args[2].args[1].args.map(n => n.value), [1, 0.4])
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
            for (const decl of ['let w = sin(x)', 'let w = snoise(x)']) {
                const source = [
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    decl,
                    ...(inline ? ['let m = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                    `return ${wrap('map(w, vec2(sin(v), 1), vec2(2, snoise(v)))')}`,
                    'render(o0)'
                ].join('\n')
                const compiled = compile(source)
                assert.deepEqual(compiled.diagnostics, [], `${mode} ${decl}`)

                const live = unparse(compiled)
                const editedLive = readMapCall(live.replace('x = 0.8', 'x = 0.65').replace('v = 0.4', 'v = 0.85'), inline)
                assert.equal(editedLive.args[0].args[0].value, 0.65, `${mode} live x edit`)
                assert.equal(editedLive.args[1].args[0].args[0].value, 0.85, `${mode} live v edit 1`)
                assert.equal(editedLive.args[2].args[1].args[0].value, 0.85, `${mode} live v edit 2`)

                for (const subject of [compiled, stripSources(compiled)]) {
                    // Keep x, drop w and v
                    const keepX = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'x') })
                    assert.match(keepX, /\bx\b/, `${mode} keepX`)
                    assert.doesNotMatch(keepX, /\b(v|w)\b/, `${mode} keepX drops w and v`)
                    const editedKeepX = readMapCall(keepX.replace('x = 0.8', 'x = 0.25'), inline)
                    assert.equal(editedKeepX.args[0].args[0].value, 0.25, `${mode} keepX edit`)

                    // Keep v, drop x and w
                    const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                    assert.match(keepV, /\bv\b/, `${mode} keepV`)
                    assert.doesNotMatch(keepV, /\b(w|x)\b/, `${mode} keepV drops w and x`)
                    const editedKeepV = readMapCall(keepV.replace('v = 0.4', 'v = 0.9'), inline)
                    assert.equal(editedKeepV.args[1].args[0].args[0].value, 0.9, `${mode} keepV edit`)
                    assert.equal(editedKeepV.args[2].args[1].args[0].value, 0.9, `${mode} keepV edit 2`)

                    // Keep w + x, drop v
                    const keepWX = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'w' || item.name === 'x') })
                    assert.match(keepWX, /\bw\b/, `${mode} keepWX`)
                    assert.doesNotMatch(keepWX, /\bv\b/, `${mode} keepWX drops v`)

                    const saved = unparse({ ...subject, vars: [] })
                    assert.doesNotMatch(saved, /\b(v|w|x)\b/, `${mode} full detach`)
                    if (inline) {
                        assert.match(saved, /whole: map\(0\.3, vec2\(-1, 1\), vec2\(0, 5\)\)/)
                        assert.match(saved, /fixed: map\(0\.2, vec2\(0, 1\), vec2\(2, 4\)\)/)
                    }
                    assert.equal(unparse(compile(saved)), saved, `${mode} stable`)
                }
            }

            const negZero = compile([
                'search synth',
                'let x = -0',
                'let v = -0',
                'let w = sin(x)',
                ...(inline ? ['let m = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                `return ${wrap('map(w, vec2(sin(v), 1), vec2(2, snoise(v)))')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const negCall = readMapCall(unparse({ ...negZero, vars: [] }), inline)
            assert.ok(Object.is(negCall.args[0].args[0].value, -0), `${mode} negZero x`)
            assert.ok(Object.is(negCall.args[1].args[0].args[0].value, -0), `${mode} negZero v1`)
            assert.ok(Object.is(negCall.args[2].args[1].args[0].value, -0), `${mode} negZero v2`)
        }
    })

    it('preserves local shadowing without capturing shadowed child lets and enforces shared-part consensus', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, other: o }`]
        ]) {
            const localAlias = compile([
                'search synth',
                'let x = 0.8',
                'let v = 0.4',
                'let w = sin(x)',
                'let o = 5',
                'if (true) {',
                '  let w = 0.2',
                `  return ${wrap('map(w, vec2(sin(v), 1), vec2(2, snoise(v)))')}`,
                '}',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(localAlias.diagnostics, [], `${mode} localAlias`)
            const localAliasSaved = unparse({ ...localAlias, vars: [] })
            assert.ok(localAliasSaved.includes('map(w, vec2(sin(0.4), 1), vec2(2, snoise(0.4)))'), `${mode} localAlias: ${localAliasSaved}`)

            for (const block of [
                'if (true) {\n  let x = 0.9\n  RETURN\n}',
                'maybe(1) {\n  let x = 0.9\n  RETURN\n}'
            ]) {
                const shadowedChild = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let w = sin(x)',
                    'let o = 5',
                    block.replace('RETURN', `return ${wrap('map(w, vec2(sin(v), 1), vec2(2, snoise(v)))')}`),
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(shadowedChild.diagnostics, [], `${mode} shadowedChild`)
                const saved = unparse({ ...shadowedChild, vars: [] })
                assert.ok(saved.includes('map(sin(0.8), vec2(sin(0.4), 1), vec2(2, snoise(0.4)))'), `${mode} shadowedChild: ${saved}`)
                const savedKeepX = unparse({ ...shadowedChild, vars: shadowedChild.vars.filter(item => item.name === 'x') })
                assert.ok(savedKeepX.includes('map(sin(0.8), vec2(sin(0.4), 1), vec2(2, snoise(0.4)))'), `${mode} shadowedChild keepX: ${savedKeepX}`)
            }

            const shared = overrideLines => {
                const program = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let w = snoise(x)',
                    'let o = 5',
                    `part p { if (true) { return ${wrap('map(w, vec2(sin(v), 1), vec2(2, snoise(v)))')} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    ...overrideLines,
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(program.diagnostics, [], `${mode} shared`)
                return unparse({ ...program, vars: [] })
            }
            assert.ok(shared([]).includes('map(snoise(0.8), vec2(sin(0.4), 1), vec2(2, snoise(0.4)))'), `${mode} shared agree`)
            assert.ok(shared(['let x = 0.2', 'let w = snoise(x)']).includes('map(w, vec2(sin(0.4), 1), vec2(2, snoise(0.4)))'), `${mode} shared w-disagree`)
            assert.ok(shared(['let v = 0.9']).includes('map(snoise(0.8), vec2(sin(v), 1), vec2(2, snoise(v)))'), `${mode} shared v-disagree`)
            if (inline) {
                assert.match(shared(['let x = 0.2', 'let w = snoise(x)']), /other: 5/, `${mode} shared w-disagree sibling`)
                assert.match(shared(['let v = 0.9']), /other: 5/, `${mode} shared v-disagree sibling`)
            }
        }
    })

    it('requires matching bindings on tampered plans and excludes invalid or out-of-scope shapes', () => {
        const directTampered = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(x)\nreturn map(w, vec2(sin(v), 1), vec2(2, snoise(v)))\nrender(o0)')
        assert.deepEqual(directTampered.diagnostics, [])
        findReturnPlan(directTampered).value.args[0]._varRef = 'other'
        assert.match(unparse({ ...directTampered, vars: [] }), /map\(w, vec2\(sin\(0\.4\), 1\), vec2\(2, snoise\(0\.4\)\)\)/)

        const inlineTampered = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(x)\nreturn { c: map(w, vec2(sin(v), 1), vec2(2, snoise(v))) }\nrender(o0)')
        assert.deepEqual(inlineTampered.diagnostics, [])
        findReturnPlan(inlineTampered).value.properties.c.args[0]._varRef = 'other'
        assert.match(unparse({ ...inlineTampered, vars: [] }), /c: map\(w, vec2\(sin\(0\.4\), 1\), vec2\(2, snoise\(0\.4\)\)\)/)

        const excluded = [
            ['deeper input signal alias direct', 'let x = 0.8\nlet v = 0.4\nlet w = abs(sin(x))\nreturn map(w, vec2(sin(v), 1), vec2(2, 10))', /map\(w, vec2\(sin\(v\), 1\), vec2\(2, 10\)\)/],
            ['deeper range signal direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nreturn map(w, vec2(abs(sin(v)), 1), vec2(2, 10))', /map\(w, vec2\(abs\(sin\(v\)\), 1\), vec2\(2, 10\)\)/],
            ['deeper range signal inline', 'let x = 0.8\nlet v = 0.4\nlet w = snoise(x)\nreturn { c: map(w, vec2(0, 1), vec2(2, snoise(snoise(v)))) }', /c: map\(w, vec2\(0, 1\), vec2\(2, snoise\(snoise\(v\)\)\)\)/],
            ['named input signal alias direct', 'let x = 0.8\nlet v = 0.4\nlet w = snoise(x: x)\nreturn map(w, vec2(sin(v), 1), vec2(2, 10))', /map\(w, vec2\(sin\(v\), 1\), vec2\(2, 10\)\)/],
            ['named range signal arg inline', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nreturn { c: map(w, vec2(snoise(x: v), 1), vec2(2, 10)) }', /c: map\(w, vec2\(snoise\(x: v\), 1\), vec2\(2, 10\)\)/],
            ['malformed 5-arg snoise input alias direct', 'let x = 0.8\nlet v = 0.4\nlet w = snoise(1, 2, 3, 4, x)\nreturn map(w, vec2(sin(v), 1), vec2(2, 10))', /map\(w, vec2\(sin\(v\), 1\), vec2\(2, 10\)\)/],
            ['wrong arity math input alias direct', 'let x = 0.8\nlet v = 0.4\nlet w = pow(x)\nreturn map(w, vec2(sin(v), 1), vec2(2, 10))', /map\(w, vec2\(sin\(v\), 1\), vec2\(2, 10\)\)/],
            ['unknown input alias call inline', 'let x = 0.8\nlet v = 0.4\nlet w = foo(x)\nreturn { c: map(w, vec2(sin(v), 1), vec2(2, 10)) }', /c: map\(w, vec2\(sin\(v\), 1\), vec2\(2, 10\)\)/],
            ['non-finite input alias arg direct', 'let x = 1 / 0\nlet v = 0.4\nlet w = sin(x)\nreturn map(w, vec2(sin(v), 1), vec2(2, 10))', /map\(w, vec2\(sin\(v\), 1\), vec2\(2, 10\)\)/],
            ['automation input alias inline', 'let m = midi(channel: 3)\nlet v = 0.4\nlet w = sin(m)\nreturn { c: map(w, vec2(sin(v), 1), vec2(2, 10)) }', /c: map\(w, vec2\(sin\(v\), 1\), vec2\(2, 10\)\)/],
            ['nested aliased range signal direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet s = sin(cos(v))\nreturn map(w, vec2(s, 1), vec2(2, 10))', /map\(w, vec2\(s, 1\), vec2\(2, 10\)\)/],
            ['4-arg map direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nreturn map(w, vec2(sin(v), 1), vec2(2, snoise(v)), true)', /map\(w, vec2\(sin\(v\), 1\), vec2\(2, snoise\(v\)\), true\)/],
            ['named map controls inline', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nreturn { c: map(w, from: vec2(sin(v), 1), to: vec2(2, 10)) }', /from: vec2\(sin\(v\), 1\)/],
            ['nested object compiled', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nreturn { outer: { c: map(w, vec2(sin(v), 1), vec2(2, snoise(v))) } }', /c: map\(w, vec2\(sin\(v\), 1\), vec2\(2, snoise\(v\)\)\)/],
            ['nested object skipped', 'let x = 0.8\nlet v = 0.4\nlet w = snoise(x)\nmaybe(0) { return { outer: { c: map(w, vec2(sin(v), 1), vec2(2, snoise(v))) } } }', /c: map\(w, vec2\(sin\(v\), 1\), vec2\(2, snoise\(v\)\)\)/],
            ['whole aliased map direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(x)\nlet m = map(w, vec2(sin(v), 1), vec2(2, snoise(v)))\nreturn m', /return m/],
            ['whole aliased map inline', 'let x = 0.8\nlet v = 0.4\nlet w = snoise(x)\nlet m = map(w, vec2(sin(v), 1), vec2(2, snoise(v)))\nreturn { c: m }', /c: m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
