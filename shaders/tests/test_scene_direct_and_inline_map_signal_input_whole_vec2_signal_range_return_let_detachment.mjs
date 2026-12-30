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

describe('whole vec2 aliases opposite math and snoise ranges with signal map inputs', () => {
    const cases = [
        {
            name: 'math input + whole alias from + snoise in to',
            vars: ['let bounds = vec2(0, 1)', 'let x = 0.8', 'let v = 0.4'],
            expr: 'map(/* input */ sin(/* iarg */ x), /* from */ bounds, /* to */ vec2(0, /* rfn */ snoise(/* rarg */ v)) /* end */)',
            pattern: /map\(\s*\/\* input \*\/\s*sin\(\s*\/\* iarg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* rfn \*\/\s*snoise\(\s*\/\* rarg \*\/\s*0\.4\s*\)\s*\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* input */', '/* iarg */', '/* from */', '/* to */', '/* rfn */', '/* rarg */', '/* end */'],
            forbidden: /\b(bounds|x|v)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.equal(call.args[2].args[0].value, 0)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].value, 0.4)
            }
        },
        {
            name: 'snoise input + math in from + whole alias to',
            vars: ['let bounds = vec2(2, 10)', 'let x = 0.8', 'let v = 0.4'],
            expr: 'map(/* input */ snoise(/* iarg */ x), /* from */ vec2(/* rfn */ sin(/* rarg */ v), 1), /* to */ bounds /* end */)',
            pattern: /map\(\s*\/\* input \*\/\s*snoise\(\s*\/\* iarg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(\s*\/\* rfn \*\/\s*sin\(\s*\/\* rarg \*\/\s*0\.4\s*\),\s*1\s*\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* input */', '/* iarg */', '/* from */', '/* to */', '/* rfn */', '/* rarg */', '/* end */'],
            forbidden: /\b(bounds|x|v)\b/,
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
            name: 'multi-arg math input + whole alias from + multi-arg math and scalar alias in to',
            vars: ['let bounds = vec2(-1, 1)', 'let x = 0.8', 'let u = 2', 'let v = 0.4'],
            expr: 'map(/* input */ pow(/* iarg */ x, 2), /* from */ bounds, /* to */ vec2(/* comp */ u, /* rfn */ max(1, /* rarg */ v)) /* end */)',
            pattern: /map\(\s*\/\* input \*\/\s*pow\(\s*\/\* iarg \*\/\s*0\.8,\s*2\s*\),\s*\/\* from \*\/\s*vec2\(-1, 1\),\s*\/\* to \*\/\s*vec2\(\s*\/\* comp \*\/\s*2,\s*\/\* rfn \*\/\s*max\(\s*1,\s*\/\* rarg \*\/\s*0\.4\s*\)\s*\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* input */', '/* iarg */', '/* from */', '/* to */', '/* comp */', '/* rfn */', '/* rarg */', '/* end */'],
            forbidden: /\b(bounds|x|u|v)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'pow')
                assert.deepEqual(call.args[0].args.map(n => n.value), [0.8, 2])
                assert.deepEqual(call.args[1].args.map(n => n.value), [-1, 1])
                assert.equal(call.args[2].args[0].value, 2)
                assert.equal(call.args[2].args[1].name, 'max')
                assert.deepEqual(call.args[2].args[1].args.map(n => n.value), [1, 0.4])
            }
        },
        {
            name: 'multi-arg snoise input + both signal components in from + whole alias to',
            vars: ['let bounds = vec2(0, 10)', 'let x = 0.8', 'let u = 1.5', 'let v = 0.4'],
            expr: 'map(/* input */ snoise(1, /* iarg */ x), /* from */ vec2(/* rfn1 */ cos(/* rarg1 */ u), /* rfn2 */ snoise(1, /* rarg2 */ v)), /* to */ bounds /* end */)',
            pattern: /map\(\s*\/\* input \*\/\s*snoise\(\s*1,\s*\/\* iarg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(\s*\/\* rfn1 \*\/\s*cos\(\s*\/\* rarg1 \*\/\s*1\.5\s*\),\s*\/\* rfn2 \*\/\s*snoise\(\s*1,\s*\/\* rarg2 \*\/\s*0\.4\s*\)\s*\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* input */', '/* iarg */', '/* from */', '/* rfn1 */', '/* rarg1 */', '/* rfn2 */', '/* rarg2 */', '/* to */', '/* end */'],
            forbidden: /\b(bounds|x|u|v)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.deepEqual(call.args[0].args.map(n => n.value), [1, 0.8])
                assert.equal(call.args[1].args[0].name, 'cos')
                assert.equal(call.args[1].args[0].args[0].value, 1.5)
                assert.equal(call.args[1].args[1].name, 'snoise')
                assert.deepEqual(call.args[1].args[1].args.map(n => n.value), [1, 0.4])
                assert.deepEqual(call.args[2].args.map(n => n.value), [0, 10])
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

    it('preserves partial visibility, source-free plans, signed zero, and whole-alias siblings', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, whole: w, fixed: map(0.2, vec2(0, 1), vec2(2, 4)) }`]
        ]) {
            for (const expr of [
                'map(sin(x), bounds, vec2(0, snoise(v)))',
                'map(snoise(x), vec2(sin(v), 1), bounds)'
            ]) {
                const source = [
                    'search synth',
                    'let bounds = vec2(0, 1)',
                    'let x = 0.8',
                    'let v = 0.4',
                    ...(inline ? ['let w = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                    `return ${wrap(expr)}`,
                    'render(o0)'
                ].join('\n')
                const compiled = compile(source)
                assert.deepEqual(compiled.diagnostics, [], `${mode} ${expr}`)

                for (const subject of [compiled, stripSources(compiled)]) {
                    const keepX = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'x') })
                    assert.match(keepX, /\bx\b/, `${mode} keepX`)
                    assert.doesNotMatch(keepX, /\b(bounds|v)\b/, `${mode} keepX`)
                    const xEdited = readMapCall(keepX.replace('let x = 0.8', 'let x = 0.25'), inline)
                    assert.equal(xEdited.args[0].args[0].value, 0.25, `${mode} keepX edit`)

                    const keepBounds = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'bounds') })
                    assert.match(keepBounds, /\bbounds\b/, `${mode} keepBounds`)
                    assert.doesNotMatch(keepBounds, /\b(x|v)\b/, `${mode} keepBounds`)
                    const boundsEdited = readMapCall(keepBounds.replace('let bounds = vec2(0, 1)', 'let bounds = vec2(3, 7)'), inline)
                    const wholeArg = expr.includes('bounds, vec2') ? boundsEdited.args[1] : boundsEdited.args[2]
                    assert.deepEqual(wholeArg.args.map(n => n.value), [3, 7], `${mode} keepBounds edit`)

                    const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                    assert.match(keepV, /\bv\b/, `${mode} keepV`)
                    assert.doesNotMatch(keepV, /\b(bounds|x)\b/, `${mode} keepV`)
                    const vEdited = readMapCall(keepV.replace('let v = 0.4', 'let v = 0.9'), inline)
                    const sigArg = expr.includes('bounds, vec2') ? vEdited.args[2].args[1] : vEdited.args[1].args[0]
                    assert.equal(sigArg.args[0].value, 0.9, `${mode} keepV edit`)

                    const saved = unparse({ ...subject, vars: [] })
                    assert.doesNotMatch(saved, /\b(bounds|x|v)\b/, `${mode} full detach`)
                    if (inline) {
                        assert.match(saved, /whole: map\(0\.3, vec2\(-1, 1\), vec2\(0, 5\)\)/)
                        assert.match(saved, /fixed: map\(0\.2, vec2\(0, 1\), vec2\(2, 4\)\)/)
                    }
                    assert.equal(unparse(compile(saved)), saved, `${mode} stable`)
                }
            }

            const negZero = compile([
                'search synth',
                'let bounds = vec2(-0, 1)',
                'let x = -0',
                'let v = -0',
                ...(inline ? ['let w = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                `return ${wrap('map(sin(x), bounds, vec2(0, snoise(v)))')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const negCall = readMapCall(unparse({ ...negZero, vars: [] }), inline)
            assert.ok(Object.is(negCall.args[0].args[0].value, -0), `${mode} negZero x`)
            assert.ok(Object.is(negCall.args[1].args[0].value, -0), `${mode} negZero bounds`)
            assert.ok(Object.is(negCall.args[2].args[1].args[0].value, -0), `${mode} negZero v`)
        }
    })

    it('preserves local shadowing and shared-part consensus and partial disagreement', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, other: o }`]
        ]) {
            for (const [localDecl, expectedPattern, editFrom, editTo, check] of [
                ['let x = 0.2', /map\(sin\(x\), vec2\(0, 1\), vec2\(0, snoise\(0\.4\)\)\)/, 'x = 0.2', 'x = 0.65', call => assert.equal(call.args[0].args[0].value, 0.65)],
                ['let bounds = vec2(2, 3)', /map\(sin\(0\.8\), bounds, vec2\(0, snoise\(0\.4\)\)\)/, '2, 3', '4, 5', call => assert.deepEqual(call.args[1].args.map(n => n.value), [4, 5])],
                ['let v = 0.9', /map\(sin\(0\.8\), vec2\(0, 1\), vec2\(0, snoise\(v\)\)\)/, 'v = 0.9', 'v = 0.15', call => assert.equal(call.args[2].args[1].args[0].value, 0.15)]
            ]) {
                const shadowed = compile([
                    'search synth',
                    'let bounds = vec2(0, 1)',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let o = 5',
                    'if (true) {',
                    `  ${localDecl}`,
                    `  return ${wrap('map(sin(x), bounds, vec2(0, snoise(v)))')}`,
                    '}',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(shadowed.diagnostics, [], `${mode} ${localDecl}`)
                const saved = unparse({ ...shadowed, vars: [] })
                assert.match(saved, expectedPattern, `${mode} ${localDecl}`)
                check(readMapCall(saved.replace(editFrom, editTo), inline))
                assert.equal(unparse(compile(saved)), saved, `${mode} ${localDecl} stable`)
            }

            for (const [expr, fmt] of [
                ['map(sin(x), bounds, vec2(0, snoise(v)))', (x, b, v) => `map(sin(${x}), ${b}, vec2(0, snoise(${v})))`],
                ['map(snoise(x), vec2(sin(v), 1), bounds)', (x, b, v) => `map(snoise(${x}), vec2(sin(${v}), 1), ${b})`]
            ]) {
                const shared = (overrideLines, thirdUse = false) => {
                    const program = compile([
                        'search synth',
                        'let bounds = vec2(0, 1)',
                        'let x = 0.8',
                        'let v = 0.4',
                        'let o = 5',
                        `part p { if (true) { return ${wrap(expr)} } }`,
                        'maybe(0) { use(p, _id: "first") }',
                        ...overrideLines,
                        'use(p, _id: "second")',
                        ...(thirdUse ? ['let bounds = vec2(0, 1)', 'use(p, _id: "third")'] : []),
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(program.diagnostics, [], `${mode} ${expr}`)
                    return unparse({ ...program, vars: [] })
                }

                assert.ok(shared([]).includes(fmt('0.8', 'vec2(0, 1)', '0.4')), `${mode} ${expr} all agree`)
                assert.ok(shared(['let x = 0.2']).includes(fmt('x', 'vec2(0, 1)', '0.4')), `${mode} ${expr} x disagrees`)
                assert.ok(shared(['let bounds = vec2(0, 2)']).includes(fmt('0.8', 'bounds', '0.4')), `${mode} ${expr} bounds disagrees`)
                assert.ok(shared(['let bounds = vec2(0, 2)'], true).includes(fmt('0.8', 'bounds', '0.4')), `${mode} ${expr} bounds disagrees 3 uses`)
                assert.ok(shared(['let v = 0.9']).includes(fmt('0.8', 'vec2(0, 1)', 'v')), `${mode} ${expr} v disagrees`)
                assert.ok(shared(['let x = 0.2', 'let bounds = vec2(0, 2)']).includes(fmt('x', 'bounds', '0.4')), `${mode} ${expr} x and bounds disagree`)
                assert.ok(shared(['let x = 0.2', 'let v = 0.9']).includes(fmt('x', 'vec2(0, 1)', 'v')), `${mode} ${expr} x and v disagree`)
                assert.ok(shared(['let bounds = vec2(0, 2)', 'let v = 0.9']).includes(fmt('0.8', 'bounds', 'v')), `${mode} ${expr} bounds and v disagree`)
                if (inline) {
                    assert.match(shared(['let bounds = vec2(0, 2)']), /other: 5/, `${mode} ${expr} sibling preserved`)
                }
            }
        }
    })

    it('requires matching bindings on tampered plans and excludes deeper, malformed, and out-of-scope shapes', () => {
        const directTampered = compile('search synth\nlet bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(sin(x), bounds, vec2(0, snoise(v)))\nrender(o0)')
        assert.deepEqual(directTampered.diagnostics, [])
        findReturnPlan(directTampered).value.args[1]._varRef = 'other'
        assert.match(unparse({ ...directTampered, vars: [] }), /map\(sin\(0\.8\), bounds, vec2\(0, snoise\(0\.4\)\)\)/)

        const inlineTampered = compile('search synth\nlet bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), bounds, vec2(0, snoise(v))) }\nrender(o0)')
        assert.deepEqual(inlineTampered.diagnostics, [])
        findReturnPlan(inlineTampered).value.properties.c.args[1]._varRef = 'other'
        assert.match(unparse({ ...inlineTampered, vars: [] }), /c: map\(sin\(0\.8\), bounds, vec2\(0, snoise\(0\.4\)\)\)/)

        const excluded = [
            ['non-vector second range direct', 'let a = vec2(0, 1)\nlet b = vec3(0, 10, 1)\nlet x = 0.8\nreturn map(sin(x), a, b)', /map\(sin\(0\.8\), a, b\)/],
            ['non-vector second range inline', 'let a = vec2(0, 1)\nlet b = vec3(0, 10, 1)\nlet x = 0.8\nreturn { c: map(sin(x), a, b) }', /c: map\(sin\(x\), a, b\)/],
            ['nested math in whole vec2 alias direct', 'let a = 0\nlet bounds = vec2(abs(sin(a)), 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(sin(x), bounds, vec2(0, snoise(v)))', /map\(sin\(0\.8\), bounds, vec2\(0, snoise\(v\)\)\)/],
            ['nested math in whole vec2 alias inline', 'let a = 0\nlet bounds = vec2(abs(sin(a)), 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), bounds, vec2(0, snoise(v))) }', /c: map\(sin\(x\), bounds, vec2\(0, snoise\(v\)\)\)/],
            ['deeper input signal direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(abs(sin(x)), bounds, vec2(0, snoise(v)))', /map\(abs\(sin\(x\)\), bounds, vec2\(0, snoise\(v\)\)\)/],
            ['deeper input signal inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(snoise(snoise(x)), vec2(sin(v), 1), bounds) }', /c: map\(snoise\(snoise\(x\)\), vec2\(sin\(v\), 1\), bounds\)/],
            ['deeper range signal direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(sin(x), bounds, vec2(0, abs(snoise(v))))', /map\(sin\(0\.8\), bounds, vec2\(0, abs\(snoise\(v\)\)\)\)/],
            ['deeper range signal inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(snoise(x), vec2(abs(sin(v)), 1), bounds) }', /c: map\(snoise\(x\), vec2\(abs\(sin\(v\)\), 1\), bounds\)/],
            ['named input signal direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(snoise(x: x), bounds, vec2(0, sin(v)))', /bounds, vec2\(0, sin\(v\)\)/],
            ['named range signal inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), bounds, vec2(0, snoise(x: v))) }', /bounds,\s*vec2\(0, snoise\(x: v\)\)/],
            ['malformed 5-arg snoise range direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(sin(x), bounds, vec2(0, snoise(1, 2, 3, 4, v)))', /bounds, vec2\(0, snoise\(1, 2, 3, 4, v\)\)/],
            ['wrong arity math range inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(snoise(x), vec2(pow(v), 1), bounds) }', /vec2\(pow\(v\), 1\), bounds/],
            ['unknown range call direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(sin(x), bounds, vec2(0, foo(v)))', /bounds, vec2\(0, foo\(v\)\)/],
            ['non-finite input arg direct', 'let bounds = vec2(0, 1)\nlet x = 1 / 0\nlet v = 0.4\nreturn map(sin(x), bounds, vec2(0, snoise(v)))', /map\(sin\(x\), bounds, vec2\(0, snoise\(v\)\)\)/],
            ['non-finite range signal arg direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 1 / 0\nreturn map(sin(x), bounds, vec2(0, snoise(v)))', /map\(sin\(0\.8\), bounds, vec2\(0, snoise\(v\)\)\)/],
            ['non-finite whole vec2 alias inline', 'let bounds = vec2(0, 1 / 0)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), bounds, vec2(0, snoise(v))) }', /c: map\(sin\(x\), bounds, vec2\(0, snoise\(v\)\)\)/],
            ['automation inside input signal direct', 'let bounds = vec2(0, 1)\nlet m = midi(channel: 3)\nlet v = 0.4\nreturn map(sin(m), bounds, vec2(0, snoise(v)))', /bounds, vec2\(0, snoise\(v\)\)/],
            ['automation inside range signal direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet m = midi(channel: 3)\nreturn map(sin(x), bounds, vec2(0, snoise(m)))', /map\(sin\(0\.8\), bounds, vec2\(0, snoise\(m\)\)\)/],
            ['automation whole alias inline', 'let m = midi(channel: 3)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), m, vec2(0, snoise(v))) }', /c: map\(sin\(x\), m, vec2\(0, snoise\(v\)\)\)/],
            ['non-vec2 whole alias direct', 'let bounds = vec3(0, 1, 2)\nlet x = 0.8\nlet v = 0.4\nreturn map(sin(x), bounds, vec2(0, snoise(v)))', /map\(sin\(0\.8\), bounds, vec2\(0, snoise\(v\)\)\)/],
            ['non-vec2 opposite range inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), bounds, vec3(0, snoise(v), 2)) }', /c: map\(sin\(x\), bounds, vec3\(0, snoise\(v\), 2\)\)/],
            ['4-arg map direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(sin(x), bounds, vec2(0, snoise(v)), true)', /bounds, vec2\(0, snoise\(v\)\), true/],
            ['4-arg map inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(snoise(x), vec2(sin(v), 1), bounds, true) }', /vec2\(sin\(v\), 1\), bounds, true/],
            ['named map direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(x: sin(x), from: bounds, to: vec2(0, snoise(v)))', /from: bounds/],
            ['clamp keyword inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), bounds, vec2(0, snoise(v)), clamp: true) }', /bounds,\s*vec2\(0, snoise\(v\)\)/],
            ['nested object compiled', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { outer: { c: map(sin(x), bounds, vec2(0, snoise(v))) } }', /c: map\(sin\(x\), bounds, vec2\(0, snoise\(v\)\)\)/],
            ['nested object skipped', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nmaybe(0) { return { outer: { c: map(snoise(x), vec2(sin(v), 1), bounds) } } }', /c: map\(snoise\(x\), vec2\(sin\(v\), 1\), bounds\)/],
            ['deeper aliased input signal direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet s = abs(sin(x))\nlet v = 0.4\nreturn map(s, bounds, vec2(0, snoise(v)))', /map\(s, bounds, vec2\(0, snoise\(v\)\)\)/],
            ['nested aliased range signal direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nlet s = snoise(cos(v))\nreturn map(sin(x), bounds, vec2(0, s))', /map\(sin\(0\.8\), bounds, vec2\(0, s\)\)/],
            ['whole aliased map direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nlet m = map(sin(x), bounds, vec2(0, snoise(v)))\nreturn m', /return m/],
            ['whole aliased map inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nlet m = map(snoise(x), vec2(sin(v), 1), bounds)\nreturn { c: m }', /c: m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
