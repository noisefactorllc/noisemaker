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

describe('detached vec2 aliases built from math and snoise with scalar and signal map inputs', () => {
    const cases = [
        {
            name: 'scalar input + math vec2 alias from + literal vec2 to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let a = vec2(sin(v), 1)'],
            expr: 'map(/* in */ x, /* from */ a, /* to */ vec2(2, 10) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 10])
            }
        },
        {
            name: 'scalar input + snoise vec2 alias from + literal vec2 to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let a = vec2(snoise(v), 1)'],
            expr: 'map(/* in */ x, /* from */ a, /* to */ vec2(2, 10) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(snoise\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'snoise')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 10])
            }
        },
        {
            name: 'math input + math vec2 alias from + literal vec2 to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let a = vec2(sin(v), 1)'],
            expr: 'map(/* in */ sin(x), /* from */ a, /* to */ vec2(2, 10) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*sin\(0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|x)\b/,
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
            name: 'snoise input + snoise vec2 alias from + literal vec2 to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let a = vec2(snoise(v), 1)'],
            expr: 'map(/* in */ snoise(x), /* from */ a, /* to */ vec2(2, 10) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(0\.8\),\s*\/\* from \*\/\s*vec2\(snoise\(0\.4\), 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|x)\b/,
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
            name: 'scalar input + literal vec2 from + math vec2 alias to',
            vars: ['let x = 0.8', 'let v = 0.4', 'let a = vec2(0, cos(v))'],
            expr: 'map(/* in */ x, /* from */ vec2(2, 10), /* to */ a /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(2, 10\),\s*\/\* to \*\/\s*vec2\(0, cos\(0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.8)
                assert.deepEqual(call.args[1].args.map(n => n.value), [2, 10])
                assert.equal(call.args[2].args[0].value, 0)
                assert.equal(call.args[2].args[1].name, 'cos')
                assert.equal(call.args[2].args[1].args[0].value, 0.4)
            }
        },
        {
            name: 'multi-arg math input + literal vec2 from + multi-arg signal vec2 alias to',
            vars: ['let x = 0.8', 'let y = 3', 'let u = 2', 'let v = 0.4', 'let a = vec2(pow(v, u), snoise(1, v))'],
            expr: 'map(/* in */ pow(x, y), /* from */ vec2(0, 1), /* to */ a /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*pow\(0\.8, 3\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(pow\(0\.4, 2\), snoise\(1, 0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|u|v|x|y)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'pow')
                assert.deepEqual(call.args[0].args.map(n => n.value), [0.8, 3])
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.equal(call.args[2].args[0].name, 'pow')
                assert.deepEqual(call.args[2].args[0].args.map(n => n.value), [0.4, 2])
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.deepEqual(call.args[2].args[1].args.map(n => n.value), [1, 0.4])
            }
        },
        {
            name: 'multi-arg snoise input + math and scalar let vec2 alias from + literal vec2 to',
            vars: ['let x = 0.8', 'let u = -1', 'let v = 0.4', 'let a = vec2(sin(v), u)'],
            expr: 'map(/* in */ snoise(1, x), /* from */ a, /* to */ vec2(2, 10) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(1, 0\.8\),\s*\/\* from \*\/\s*vec2\(sin\(0\.4\), -1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|u|v|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.deepEqual(call.args[0].args.map(n => n.value), [1, 0.8])
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, -1)
                assert.deepEqual(call.args[2].args.map(n => n.value), [2, 10])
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
            for (const [inputExpr, isCall] of [
                ['x', false],
                ['sin(x)', true],
                ['snoise(x)', true]
            ]) {
                for (const [decl, expr, side] of [
                    ['let a = vec2(sin(v), 1)', `map(${inputExpr}, a, vec2(2, 10))`, 1],
                    ['let a = vec2(0, snoise(v))', `map(${inputExpr}, vec2(2, 10), a)`, 2]
                ]) {
                    const source = [
                        'search synth',
                        'let x = 0.8',
                        'let v = 0.4',
                        decl,
                        ...(inline ? ['let w = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                        `return ${wrap(expr)}`,
                        'render(o0)'
                    ].join('\n')
                    const compiled = compile(source)
                    assert.deepEqual(compiled.diagnostics, [], `${mode} ${expr}`)

                    const live = unparse(compiled)
                    const editedLive = readMapCall(live.replace('x = 0.8', 'x = 0.65').replace('v = 0.4', 'v = 0.85'), inline)
                    const sigIdx = side === 1 ? 0 : 1
                    assert.equal(isCall ? editedLive.args[0].args[0].value : editedLive.args[0].value, 0.65, `${mode} live x edit`)
                    assert.equal(editedLive.args[side].args[sigIdx].args[0].value, 0.85, `${mode} live v edit`)

                    for (const subject of [compiled, stripSources(compiled)]) {
                        // Keep x, drop v and a
                        const keepX = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'x') })
                        assert.match(keepX, /\bx\b/, `${mode} keepX`)
                        assert.doesNotMatch(keepX, /\b(a|v)\b/, `${mode} keepX drops a and v`)
                        const editedKeepX = readMapCall(keepX.replace('x = 0.8', 'x = 0.25'), inline)
                        assert.equal(isCall ? editedKeepX.args[0].args[0].value : editedKeepX.args[0].value, 0.25, `${mode} keepX edit`)

                        // Keep v, drop x and a
                        const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                        assert.match(keepV, /\bv\b/, `${mode} keepV`)
                        assert.doesNotMatch(keepV, /\b(a|x)\b/, `${mode} keepV drops a and x`)
                        const editedKeepV = readMapCall(keepV.replace('v = 0.4', 'v = 0.9'), inline)
                        assert.equal(editedKeepV.args[side].args[sigIdx].args[0].value, 0.9, `${mode} keepV edit`)

                        // Keep a + v, drop x -> a stays editable, x detached
                        const keepAV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v' || item.name === 'a') })
                        assert.match(keepAV, /\ba\b/, `${mode} keepAV`)
                        assert.doesNotMatch(keepAV, /\bx\b/, `${mode} keepAV drops x`)

                        const saved = unparse({ ...subject, vars: [] })
                        assert.doesNotMatch(saved, /\b(a|v|x)\b/, `${mode} full detach`)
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
                `return ${wrap('map(x, a, vec2(2, 10))')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const negCall = readMapCall(unparse({ ...negZero, vars: [] }), inline)
            assert.ok(Object.is(negCall.args[0].value, -0), `${mode} negZero x`)
            assert.ok(Object.is(negCall.args[1].args[0].args[0].value, -0), `${mode} negZero v`)
        }
    })

    it('preserves local shadowing without capturing shadowed child lets and enforces shared-part consensus', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, other: o }`]
        ]) {
            for (const [inputExpr, expectedDetachedInput] of [
                ['x', '0.8'],
                ['sin(x)', 'sin(0.8)'],
                ['snoise(x)', 'snoise(0.8)']
            ]) {
                const localAlias = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let a = vec2(sin(v), 1)',
                    'let o = 5',
                    'if (true) {',
                    '  let a = vec2(2, 3)',
                    `  return ${wrap(`map(${inputExpr}, a, vec2(2, 10))`)}`,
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
                        'let x = 0.8',
                        'let v = 0.4',
                        'let a = vec2(sin(v), 1)',
                        'let o = 5',
                        block.replace('RETURN', `return ${wrap(`map(${inputExpr}, a, vec2(2, 10))`)}`),
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(shadowedChild.diagnostics, [], `${mode} shadowedChild ${inputExpr}`)
                    const saved = unparse({ ...shadowedChild, vars: [] })
                    assert.ok(saved.includes(`map(${expectedDetachedInput}, vec2(sin(0.4), 1), vec2(2, 10))`), `${mode} shadowedChild ${inputExpr}: ${saved}`)
                    const savedKeepV = unparse({ ...shadowedChild, vars: shadowedChild.vars.filter(item => item.name === 'v') })
                    assert.ok(savedKeepV.includes(`map(${expectedDetachedInput}, vec2(sin(0.4), 1), vec2(2, 10))`), `${mode} shadowedChild keepV ${inputExpr}: ${savedKeepV}`)
                }

                const shared = overrideLines => {
                    const program = compile([
                        'search synth',
                        'let x = 0.8',
                        'let v = 0.4',
                        'let a = vec2(snoise(v), 1)',
                        'let o = 5',
                        `part p { if (true) { return ${wrap(`map(${inputExpr}, a, vec2(2, 10))`)} } }`,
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

                const xDisagrees = shared(['let x = 0.2'])
                assert.ok(xDisagrees.includes(`map(${inputExpr}, vec2(snoise(0.4), 1), vec2(2, 10))`), `${mode} shared x-disagree ${inputExpr}: ${xDisagrees}`)

                if (inline) {
                    assert.match(aDisagrees, /other: 5/, `${mode} shared a-disagree sibling ${inputExpr}`)
                    assert.match(xDisagrees, /other: 5/, `${mode} shared x-disagree sibling ${inputExpr}`)
                }
            }
        }
    })

    it('requires matching bindings on tampered plans and excludes invalid or out-of-scope shapes', () => {
        const directTampered = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(x, a, vec2(2, 10))\nrender(o0)')
        assert.deepEqual(directTampered.diagnostics, [])
        findReturnPlan(directTampered).value.args[1]._varRef = 'other'
        assert.match(unparse({ ...directTampered, vars: [] }), /map\(0\.8, a, vec2\(2, 10\)\)/)

        const inlineTampered = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { c: map(sin(x), a, vec2(2, 10)) }\nrender(o0)')
        assert.deepEqual(inlineTampered.diagnostics, [])
        findReturnPlan(inlineTampered).value.properties.c.args[1]._varRef = 'other'
        assert.match(unparse({ ...inlineTampered, vars: [] }), /c: map\(sin\(0\.8\), a, vec2\(2, 10\)\)/)

        const excluded = [
            ['opposite deeper signal range from scalar input direct', 'let x = 0.8\nlet v = 0.4\nlet w = 2\nlet a = vec2(sin(v), 1)\nreturn map(x, a, vec2(abs(sin(w)), 10))', /map\(0\.8, a, vec2\(abs\(sin\(w\)\), 10\)\)/],
            ['opposite deeper signal range to signal input direct', 'let x = 0.8\nlet v = 0.4\nlet w = 2\nlet a = vec2(sin(v), 1)\nreturn map(sin(x), vec2(abs(sin(w)), 10), a)', /map\(sin\(0\.8\), vec2\(abs\(sin\(w\)\), 10\), a\)/],
            ['opposite deeper signal range snoise input inline', 'let x = 0.8\nlet v = 0.4\nlet w = 2\nlet a = vec2(snoise(v), 1)\nreturn { c: map(snoise(x), a, vec2(abs(sin(w)), 10)) }', /c: map\(snoise\(x\), a, vec2\(abs\(sin\(w\)\), 10\)\)/],
            ['opposite deeper cos range scalar input direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(x, a, vec2(0, abs(cos(v))))', /map\(0\.8, a, vec2\(0, abs\(cos\(v\)\)\)\)/],
            ['opposite deeper cos range signal input inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { c: map(sin(x), a, vec2(0, abs(cos(v)))) }', /c: map\(sin\(x\), a, vec2\(0, abs\(cos\(v\)\)\)\)/],
            ['nonfinite second alias scalar input direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nlet b = vec2(2, sin(1 / 0))\nreturn map(x, a, b)', /map\(0\.8, a, b\)/],
            ['automated second alias signal input inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(v), 1)\nlet b = vec2(2, midi(channel: 3))\nreturn { c: map(snoise(x), a, b) }', /c: map\(snoise\(x\), a, b\)/],
            ['deeper math inside a scalar input direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(abs(sin(v)), 1)\nreturn map(x, a, vec2(2, 10))', /map\(0\.8, a, vec2\(2, 10\)\)/],
            ['deeper snoise inside a signal input inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(snoise(v)), 1)\nreturn { c: map(sin(x), a, vec2(2, 10)) }', /c: map\(sin\(x\), a, vec2\(2, 10\)\)/],
            ['deeper signal map input direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(abs(sin(x)), a, vec2(2, 10))', /map\(abs\(sin\(x\)\), a, vec2\(2, 10\)\)/],
            ['deeper aliased signal map input inline', 'let x = 0.8\nlet s = abs(sin(x))\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { c: map(s, a, vec2(2, 10)) }', /c: map\(s, a, vec2\(2, 10\)\)/],
            ['named signal arg inside a direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(x: v), 1)\nreturn map(x, a, vec2(2, 10))', /map\(0\.8, a, vec2\(2, 10\)\)/],
            ['malformed 5-arg snoise inside a inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(1, 2, 3, 4, v), 1)\nreturn { c: map(sin(x), a, vec2(2, 10)) }', /c: map\(sin\(x\), a, vec2\(2, 10\)\)/],
            ['wrong arity math inside a direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(pow(v), 1)\nreturn map(x, a, vec2(2, 10))', /map\(0\.8, a, vec2\(2, 10\)\)/],
            ['unknown call inside a inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(foo(v), 1)\nreturn { c: map(snoise(x), a, vec2(2, 10)) }', /c: map\(snoise\(x\), a, vec2\(2, 10\)\)/],
            ['nested aliased signal inside a direct', 'let x = 0.8\nlet v = 0.4\nlet s = sin(cos(v))\nlet a = vec2(s, 1)\nreturn map(x, a, vec2(2, 10))', /map\(0\.8, a, vec2\(2, 10\)\)/],
            ['non-finite arg inside a direct', 'let x = 0.8\nlet v = 1 / 0\nlet a = vec2(sin(v), 1)\nreturn map(x, a, vec2(2, 10))', /map\(0\.8, a, vec2\(2, 10\)\)/],
            ['automation inside a inline', 'let x = 0.8\nlet m = midi(channel: 3)\nlet a = vec2(sin(m), 1)\nreturn { c: map(sin(x), a, vec2(2, 10)) }', /c: map\(sin\(x\), a, vec2\(2, 10\)\)/],
            ['automation map input direct', 'let m = midi(channel: 3)\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(m, a, vec2(2, 10))', /map\(m, a, vec2\(2, 10\)\)/],
            ['non-vec2 signal alias direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec3(sin(v), 1, 2)\nreturn map(x, a, vec2(2, 10))', /map\(0\.8, a, vec2\(2, 10\)\)/],
            ['4-arg map direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn map(x, a, vec2(2, 10), true)', /map\(0\.8, a, vec2\(2, 10\), true\)/],
            ['named map controls inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { c: map(x, from: a, to: vec2(2, 10)) }', /from: a/],
            ['nested object compiled', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nreturn { outer: { c: map(x, a, vec2(2, 10)) } }', /c: map\(x, a, vec2\(2, 10\)\)/],
            ['nested object skipped', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(v), 1)\nmaybe(0) { return { outer: { c: map(sin(x), a, vec2(2, 10)) } } }', /c: map\(sin\(x\), a, vec2\(2, 10\)\)/],
            ['whole aliased map direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(sin(v), 1)\nlet m = map(x, a, vec2(2, 10))\nreturn m', /return m/],
            ['whole aliased map inline', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(snoise(v), 1)\nlet m = map(snoise(x), a, vec2(2, 10))\nreturn { c: m }', /c: m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
