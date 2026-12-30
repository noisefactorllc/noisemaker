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

describe('detached math and snoise vec2 aliases opposite inline scalar range components in map returns', () => {
    const cases = [
        {
            name: 'literal input + math vec2 alias from + inline scalar vec2 to',
            vars: ['let v = 0.4', 'let a = vec2(sin(v), 1)'],
            expr: 'map(0.5, /* from */ a, /* to */ vec2(2, v) /* end */)',
            pattern: /map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 0\.4\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.5)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 0.4])
            }
        },
        {
            name: 'scalar input + math vec2 alias from + inline scalar vec2 to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let a = vec2(sin(v), 1)'],
            expr: 'map(/* in */ x, /* from */ a, /* to */ vec2(2, v) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 0\.4\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 0.4])
            }
        },
        {
            name: 'math input + math vec2 alias from + inline scalar vec2 to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = 2', 'let a = vec2(sin(v), 1)'],
            expr: 'map(/* in */ sin(x), /* from */ a, /* to */ vec2(w, v) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*sin\(0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 0\.4\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 0.4])
            }
        },
        {
            name: 'snoise input + snoise vec2 alias from + inline scalar vec2 to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let a = vec2(snoise(v), 1)'],
            expr: 'map(/* in */ snoise(x), /* from */ a, /* to */ vec2(2, v) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(0\.8\),\s*\/\* from \*\/\s*vec2\(snoise\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 0\.4\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'snoise')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 0.4])
            }
        },
        {
            name: 'literal input + inline scalar vec2 from + math vec2 alias to',
            vars: ['let v = 0.4', 'let w = 2', 'let a = vec2(0, cos(v))'],
            expr: 'map(0.5, /* from */ vec2(w, 10), /* to */ a /* end */)',
            pattern: /map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(2, 10\),\s*\/\* to \*\/\s*vec2\(0, cos\(0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.5)
                assert.deepEqual(call.args[1].args.map(n => n.value), [2, 10])
                assert.equal(call.args[2].args[0].value, 0)
                assert.equal(call.args[2].args[1].name, 'cos')
                assert.equal(call.args[2].args[1].args[0].value, 0.4)
            }
        },
        {
            name: 'multi-arg math input + inline scalar vec2 from + multi-arg signal vec2 alias to',
            vars: ['let x = 0.8', 'let y = 3', 'let u = 2', 'let v = 0.4', 'let a = vec2(pow(v, u), snoise(1, v))'],
            expr: 'map(/* in */ pow(x, y), /* from */ vec2(u, v), /* to */ a /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*pow\(0\.8, 3\),\s*\/\* from \*\/\s*vec2\(2, 0\.4\),\s*\/\* to \*\/\s*vec2\(pow\(0\.4, 2\), snoise\(1, 0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|u|v|x|y)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'pow')
                assert.deepEqual(call.args[0].args.map(n => n.value), [0.8, 3])
                assert.deepEqual(call.args[1].args.map(n => n.value), [2, 0.4])
                assert.equal(call.args[2].args[0].name, 'pow')
                assert.deepEqual(call.args[2].args[0].args.map(n => n.value), [0.4, 2])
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
            [true, 'inline', expr => `{ c: ${expr}, whole: w, fixed: map(0.2, vec2(0, 1), vec2(2, 4)) }`]
        ]) {
            for (const [inputExpr, isCall, isLiteral] of [
                ['0.5', false, true],
                ['x', false, false],
                ['sin(x)', true, false],
                ['snoise(x)', true, false]
            ]) {
                for (const [decl, expr, side] of [
                    ['let a = vec2(sin(v), 1)', `map(${inputExpr}, a, vec2(2, v))`, 1],
                    ['let a = vec2(0, snoise(v))', `map(${inputExpr}, vec2(u, 10), a)`, 2]
                ]) {
                    const source = [
                        'search synth',
                        ...(isLiteral ? [] : ['let x = 0.8']),
                        'let u = 2',
                        'let v = 0.4',
                        decl,
                        ...(inline ? ['let w = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                        `return ${wrap(expr)}`,
                        'render(o0)'
                    ].join('\n')
                    const compiled = compile(source)
                    assert.deepEqual(compiled.diagnostics, [], `${mode} ${expr}`)

                    const live = unparse(compiled)
                    const editedLive = readMapCall(live.replace('v = 0.4', 'v = 0.85').replace('u = 2', 'u = 3'), inline)
                    const sigIdx = side === 1 ? 0 : 1
                    assert.equal(editedLive.args[side].args[sigIdx].args[0].value, 0.85, `${mode} live v edit`)
                    assert.equal(editedLive.args[3 - side].args[side === 1 ? 1 : 0].value, side === 1 ? 0.85 : 3, `${mode} live opposite edit`)

                    for (const subject of [compiled, stripSources(compiled)]) {
                        // Keep v only: a detaches preserving v inside signal AND v inside opposite inline vec2
                        const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                        assert.match(keepV, /\bv\b/, `${mode} keepV`)
                        assert.doesNotMatch(keepV, /\ba\b/, `${mode} keepV drops a`)
                        if (!isLiteral) assert.doesNotMatch(keepV, /\bx\b/, `${mode} keepV drops x`)
                        const editedKeepV = readMapCall(keepV.replace('v = 0.4', 'v = 0.9'), inline)
                        assert.equal(editedKeepV.args[side].args[sigIdx].args[0].value, 0.9, `${mode} keepV edit`)
                        if (side === 1) assert.equal(editedKeepV.args[2].args[1].value, 0.9, `${mode} keepV opposite edit`)

                        // Keep a + v -> a stays editable, u/x detached
                        const keepAV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v' || item.name === 'a') })
                        assert.match(keepAV, /\ba\b/, `${mode} keepAV`)
                        if (!isLiteral) assert.doesNotMatch(keepAV, /\bx\b/, `${mode} keepAV drops x`)
                        if (side === 2) assert.doesNotMatch(keepAV, /\bu\b/, `${mode} keepAV drops u`)

                        const saved = unparse({ ...subject, vars: [] })
                        assert.doesNotMatch(saved, isLiteral ? /\b(a|u|v)\b/ : /\b(a|u|v|x)\b/, `${mode} full detach`)
                        if (inline) {
                            assert.match(saved, /whole: map\(0\.3, vec2\(-1, 1\), vec2\(0, 5\)\)/)
                            assert.match(saved, /fixed: map\(0\.2, vec2\(0, 1\), vec2\(2, 4\)\)/)
                        }
                        assert.equal(unparse(compile(saved)), saved, `${mode} stable`)
                    }
                }
            }

            const negZero = compile([
                'search synth',
                'let x = -0',
                'let v = -0',
                'let a = vec2(sin(v), 1)',
                ...(inline ? ['let w = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                `return ${wrap('map(x, a, vec2(2, v))')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const negCall = readMapCall(unparse({ ...negZero, vars: [] }), inline)
            assert.ok(Object.is(negCall.args[0].value, -0), `${mode} negZero x`)
            assert.ok(Object.is(negCall.args[1].args[0].args[0].value, -0), `${mode} negZero v in a`)
            assert.ok(Object.is(negCall.args[2].args[1].value, -0), `${mode} negZero v in opposite`)
        }
    })

    it('preserves local shadowing without capturing shadowed child lets and enforces shared-part consensus', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, other: o }`]
        ]) {
            for (const [inputExpr, expectedDetachedInput, isLiteral] of [
                ['0.5', '0.5', true],
                ['x', '0.8', false],
                ['sin(x)', 'sin(0.8)', false],
                ['snoise(x)', 'snoise(0.8)', false]
            ]) {
                const declX = isLiteral ? [] : ['let x = 0.8']
                const localAlias = compile([
                    'search synth',
                    ...declX,
                    'let v = 0.4',
                    'let u = 2',
                    'let a = vec2(sin(v), 1)',
                    'let o = 5',
                    'if (true) {',
                    '  let a = vec2(2, 3)',
                    `  return ${wrap(`map(${inputExpr}, a, vec2(u, 10))`)}`,
                    '}',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(localAlias.diagnostics, [], `${mode} localAlias ${inputExpr}`)
                const localAliasSaved = unparse({ ...localAlias, vars: [] })
                assert.ok(localAliasSaved.includes(`map(${expectedDetachedInput}, a, vec2(2, 10))`), `${mode} localAlias ${inputExpr}: ${localAliasSaved}`)

                for (const block of [
                    'if (true) {\n  let v = 0.9\n  RETURN\n}',
                    'maybe(1) {\n  let v = 0.9\n  RETURN\n}'
                ]) {
                    const shadowedChild = compile([
                        'search synth',
                        ...declX,
                        'let v = 0.4',
                        'let a = vec2(sin(v), 1)',
                        'let o = 5',
                        block.replace('RETURN', `return ${wrap(`map(${inputExpr}, a, vec2(2, v))`)}`),
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(shadowedChild.diagnostics, [], `${mode} shadowedChild ${inputExpr}`)
                    const saved = unparse({ ...shadowedChild, vars: [] })
                    assert.ok(saved.includes(`map(${expectedDetachedInput}, vec2(sin(0.4), 1), vec2(2, v))`), `${mode} shadowedChild ${inputExpr}: ${saved}`)
                    const savedKeepV = unparse({ ...shadowedChild, vars: shadowedChild.vars.filter(item => item.name === 'v') })
                    assert.ok(savedKeepV.includes(`map(${expectedDetachedInput}, vec2(sin(0.4), 1), vec2(2, v))`), `${mode} shadowedChild keepV ${inputExpr}: ${savedKeepV}`)
                }

                const shared = overrideLines => {
                    const program = compile([
                        'search synth',
                        ...declX,
                        'let v = 0.4',
                        'let u = 2',
                        'let a = vec2(snoise(v), 1)',
                        'let o = 5',
                        `part p { if (true) { return ${wrap(`map(${inputExpr}, a, vec2(u, 10))`)} } }`,
                        'maybe(0) { use(p, _id: "first") }',
                        ...overrideLines,
                        'use(p, _id: "second")',
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(program.diagnostics, [], `${mode} shared ${inputExpr}`)
                    return unparse({ ...program, vars: [] })
                }
                const allAgree = shared([])
                assert.ok(allAgree.includes(`map(${expectedDetachedInput}, vec2(snoise(0.4), 1), vec2(2, 10))`), `${mode} shared agree ${inputExpr}: ${allAgree}`)

                const aDisagrees = shared(['let v = 0.9', 'let a = vec2(snoise(v), 1)'])
                assert.ok(aDisagrees.includes(`map(${expectedDetachedInput}, a, vec2(2, 10))`), `${mode} shared a-disagree ${inputExpr}: ${aDisagrees}`)

                const uDisagrees = shared(['let u = 5'])
                assert.ok(uDisagrees.includes(`map(${expectedDetachedInput}, vec2(snoise(0.4), 1), vec2(u, 10))`), `${mode} shared u-disagree ${inputExpr}: ${uDisagrees}`)

                if (!isLiteral) {
                    const xDisagrees = shared(['let x = 0.2'])
                    assert.ok(xDisagrees.includes(`map(${inputExpr}, vec2(snoise(0.4), 1), vec2(2, 10))`), `${mode} shared x-disagree ${inputExpr}: ${xDisagrees}`)
                    if (inline) assert.match(xDisagrees, /other: 5/, `${mode} shared x-disagree sibling ${inputExpr}`)
                }
                if (inline) {
                    assert.match(aDisagrees, /other: 5/, `${mode} shared a-disagree sibling ${inputExpr}`)
                    assert.match(uDisagrees, /other: 5/, `${mode} shared u-disagree sibling ${inputExpr}`)
                }
            }
        }
    })

    it('requires matching bindings on tampered plans and excludes invalid or out-of-scope shapes', () => {
        const directTampered = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(x, a, vec2(2, v))\nrender(o0)')
        assert.deepEqual(directTampered.diagnostics, [])
        findReturnPlan(directTampered).value.args[1]._varRef = 'other'
        assert.match(unparse({ ...directTampered, vars: [] }), /map\(0\.8, a, vec2\(2, 0\.4\)\)/)

        const inlineTampered = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { c: map(sin(x), a, vec2(2, v)) }\nrender(o0)')
        assert.deepEqual(inlineTampered.diagnostics, [])
        findReturnPlan(inlineTampered).value.properties.c.args[1]._varRef = 'other'
        assert.match(unparse({ ...inlineTampered, vars: [] }), /c: map\(sin\(0\.8\), a, vec2\(2, 0\.4\)\)/)

        const excluded = [
            ['opposite deeper signal range literal input direct', 'let v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(0.5, a, vec2(0, abs(cos(v))))', /map\(0\.5, a, vec2\(0, abs\(cos\(v\)\)\)\)/],
            ['opposite deeper signal range scalar input direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(x, a, vec2(0, abs(cos(v))))', /map\(0\.8, a, vec2\(0, abs\(cos\(v\)\)\)\)/],
            ['opposite deeper signal range signal input inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { c: map(sin(x), a, vec2(0, abs(cos(v)))) }', /c: map\(sin\(x\), a, vec2\(0, abs\(cos\(v\)\)\)\)/],
            ['short alias opposite signal direct', 'let v = 0.4\nlet a = vec2(sin(v), 1)\nlet b = vec2(v)\nreturn map(0.5, a, b)', /map\(0\.5, a, b\)/],
            ['wrong vector opposite signal inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(v), 1)\nlet b = vec3(2, v, 1)\nreturn { c: map(x, a, b) }', /c: map\(x, a, b\)/],
            ['deeper math inside a literal input direct', 'let v = 0.4\nlet a = vec2(abs(sin(v)), 1)\nreturn map(0.5, a, vec2(2, v))', /map\(0\.5, a, vec2\(2, v\)\)/],
            ['deeper snoise inside a signal input inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(snoise(v)), 1)\nreturn { c: map(snoise(x), a, vec2(2, v)) }', /c: map\(snoise\(x\), a, vec2\(2, v\)\)/],
            ['deeper signal map input direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(abs(sin(x)), a, vec2(2, v))', /map\(abs\(sin\(x\)\), a, vec2\(2, v\)\)/],
            ['deeper aliased signal map input inline', 'let x = 0.8\nlet s = abs(sin(x))\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { c: map(s, a, vec2(2, v)) }', /c: map\(s, a, vec2\(2, v\)\)/],
            ['named signal arg inside a direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(x: v), 1)\nreturn map(x, a, vec2(2, v))', /map\(0\.8, a, vec2\(2, v\)\)/],
            ['non-finite opposite component direct', 'let v = 0.4\nlet bad = 1 / 0\nlet a = vec2(sin(v), 1)\nreturn map(0.5, a, vec2(2, bad))', /map\(0\.5, a, vec2\(2, bad\)\)/],
            ['automation opposite component inline', 'let v = 0.4\nlet m = midi(channel: 3)\nlet a = vec2(sin(v), 1)\nreturn { c: map(0.5, a, vec2(2, m)) }', /c: map\(0\.5, a, vec2\(2, m\)\)/],
            ['non-vec2 opposite range direct', 'let v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(0.5, a, vec3(2, v, 3))', /map\(0\.5, a, vec3\(2, v, 3\)\)/],
            ['named vec2 opposite range inline', 'let v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { c: map(0.5, a, vec2(x: 2, y: v)) }', /c: map\(0\.5, a, vec2\(x: 2, y: v\)\)/],
            ['non-finite arg inside a direct', 'let x = 0.8\nlet v = 1 / 0\nlet a = vec2(sin(v), 1)\nreturn map(x, a, vec2(2, x))', /map\(0\.8, a, vec2\(2, x\)\)/],
            ['automation inside a inline', 'let x = 0.8\nlet m = midi(channel: 3)\nlet a = vec2(sin(m), 1)\nreturn { c: map(sin(x), a, vec2(2, x)) }', /c: map\(sin\(x\), a, vec2\(2, x\)\)/],
            ['4-arg map direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(x, a, vec2(2, v), true)', /map\(0\.8, a, vec2\(2, v\), true\)/],
            ['named map controls inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { c: map(x, from: a, to: vec2(2, v)) }', /from: a/],
            ['nested object compiled', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { outer: { c: map(x, a, vec2(2, v)) } }', /c: map\(x, a, vec2\(2, v\)\)/],
            ['nested object skipped', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(v), 1)\nmaybe(0) { return { outer: { c: map(sin(x), a, vec2(2, v)) } } }', /c: map\(sin\(x\), a, vec2\(2, v\)\)/],
            ['whole aliased map direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nlet m = map(x, a, vec2(2, v))\nreturn m', /return m/],
            ['whole aliased map inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(v), 1)\nlet m = map(snoise(x), a, vec2(2, v))\nreturn { c: m }', /c: m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
