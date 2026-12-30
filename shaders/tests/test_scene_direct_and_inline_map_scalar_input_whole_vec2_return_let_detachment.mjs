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

function readMapValues(source, inline = false, key = 'c') {
    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const value = findReturnPlan(active)?.value
    const call = inline ? value?.properties?.[key] : value
    assert.equal(call?.type, 'Call')
    assert.equal(call.name, 'map')
    assert.equal(call.args?.length, 3)
    const [x, from, to] = call.args
    assert.equal(x.type, 'Number')
    const vector = range => {
        assert.equal(range.type, 'Call')
        assert.equal(range.name, 'vec2')
        assert.equal(range.args?.length, 2)
        for (const item of range.args) assert.equal(item.type, 'Number')
        return range.args.map(item => item.value)
    }
    return [x.value, vector(from), vector(to)]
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

describe('detached scalar map input paired with a whole vec2 alias and opposite positional vec2', () => {
    const cases = [
        {
            name: 'whole alias from + scalar alias component to',
            vars: ['let bounds = vec2(0, 1)', 'let x = 0.8', 'let v = 0.4'],
            expr: 'map(/* input */ x, /* from */ bounds, /* to */ vec2(0, /* comp */ v) /* end */)',
            expected: [0.8, [0, 1], [0, 0.4]],
            pattern: /map\(\s*\/\* input \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* comp \*\/\s*0\.4\s*\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* input */', '/* from */', '/* to */', '/* comp */', '/* end */'],
            forbidden: /\b(bounds|x|v)\b/
        },
        {
            name: 'scalar alias component from + whole alias to',
            vars: ['let bounds = vec2(2, 10)', 'let x = 0.8', 'let v = 0.4'],
            expr: 'map(/* input */ x, /* from */ vec2(/* comp */ v, 1), /* to */ bounds /* end */)',
            expected: [0.8, [0.4, 1], [2, 10]],
            pattern: /map\(\s*\/\* input \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(\s*\/\* comp \*\/\s*0\.4,\s*1\s*\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* input */', '/* from */', '/* to */', '/* comp */', '/* end */'],
            forbidden: /\b(bounds|x|v)\b/
        },
        {
            name: 'whole alias from + literal vec2 to',
            vars: ['let bounds = vec2(0, 1)', 'let x = 0.8'],
            expr: 'map(/* input */ x, /* from */ bounds, /* to */ vec2(0, 10) /* end */)',
            expected: [0.8, [0, 1], [0, 10]],
            pattern: /map\(\s*\/\* input \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* input */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(bounds|x)\b/
        },
        {
            name: 'literal vec2 from + whole alias to',
            vars: ['let bounds = vec2(2, 10)', 'let x = 0.8'],
            expr: 'map(/* input */ x, /* from */ vec2(0, 1), /* to */ bounds /* end */)',
            expected: [0.8, [0, 1], [2, 10]],
            pattern: /map\(\s*\/\* input \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(2, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* input */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(bounds|x)\b/
        },
        {
            name: 'whole alias from + both opposite components aliased',
            vars: ['let bounds = vec2(0, 1)', 'let x = 0.8', 'let u = -2', 'let v = 0.4'],
            expr: 'map(/* input */ x, /* from */ bounds, /* to */ vec2(/* lo */ u, /* hi */ v) /* end */)',
            expected: [0.8, [0, 1], [-2, 0.4]],
            pattern: /map\(\s*\/\* input \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*\/\* lo \*\/\s*-2,\s*\/\* hi \*\/\s*0\.4\s*\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* input */', '/* from */', '/* to */', '/* lo */', '/* hi */', '/* end */'],
            forbidden: /\b(bounds|x|u|v)\b/
        },
        {
            name: 'shared scalar alias in input and opposite range + whole alias',
            vars: ['let bounds = vec2(0, 1)', 'let v = 0.4'],
            expr: 'map(/* input */ v, /* from */ bounds, /* to */ vec2(0, /* comp */ v) /* end */)',
            expected: [0.4, [0, 1], [0, 0.4]],
            pattern: /map\(\s*\/\* input \*\/\s*0\.4,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* comp \*\/\s*0\.4\s*\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* input */', '/* from */', '/* to */', '/* comp */', '/* end */'],
            forbidden: /\b(bounds|v)\b/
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
                        assert.deepEqual(readMapValues(live, inline), entry.expected, `${mode} ${scopeName} live`)

                        const saved = unparse({ ...compiled, vars: [] })
                        assert.doesNotMatch(saved, entry.forbidden, `${mode} ${scopeName} detached`)
                        assert.deepEqual(readMapValues(saved, inline), entry.expected, `${mode} ${scopeName} values`)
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
                'map(x, bounds, vec2(0, v))',
                'map(x, vec2(0, v), bounds)'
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
                    const xEdited = keepX.replace('let x = 0.8', 'let x = 0.25')
                    assert.equal(readMapValues(xEdited, inline)[0], 0.25, `${mode} keepX edit`)

                    const keepBounds = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'bounds') })
                    assert.match(keepBounds, /\bbounds\b/, `${mode} keepBounds`)
                    assert.doesNotMatch(keepBounds, /\b(x|v)\b/, `${mode} keepBounds`)
                    const boundsEdited = keepBounds.replace('let bounds = vec2(0, 1)', 'let bounds = vec2(3, 7)')
                    const editedVals = readMapValues(boundsEdited, inline)
                    assert.deepEqual(expr.startsWith('map(x, bounds') ? editedVals[1] : editedVals[2], [3, 7], `${mode} keepBounds edit`)

                    const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                    assert.match(keepV, /\bv\b/, `${mode} keepV`)
                    assert.doesNotMatch(keepV, /\b(bounds|x)\b/, `${mode} keepV`)
                    const vEdited = keepV.replace('let v = 0.4', 'let v = 0.9')
                    const vVals = readMapValues(vEdited, inline)
                    assert.equal(expr.startsWith('map(x, bounds') ? vVals[2][1] : vVals[1][1], 0.9, `${mode} keepV edit`)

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
                `return ${wrap('map(x, bounds, vec2(0, v))')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const negSaved = unparse({ ...negZero, vars: [] })
            const [nx, nFrom, nTo] = readMapValues(negSaved, inline)
            assert.ok(Object.is(nx, -0), `${mode} negZero x`)
            assert.ok(Object.is(nFrom[0], -0), `${mode} negZero bounds`)
            assert.ok(Object.is(nTo[1], -0), `${mode} negZero v`)
        }
    })

    it('preserves local shadowing and shared-part consensus and partial disagreement', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, other: o }`]
        ]) {
            for (const [localDecl, expectedPattern, editFrom, editTo, check] of [
                ['let x = 0.2', /map\(x, vec2\(0, 1\), vec2\(0, 0\.4\)\)/, 'x = 0.2', 'x = 0.65', vals => assert.equal(vals[0], 0.65)],
                ['let bounds = vec2(2, 3)', /map\(0\.8, bounds, vec2\(0, 0\.4\)\)/, '2, 3', '4, 5', vals => assert.deepEqual(vals[1], [4, 5])],
                ['let v = 0.9', /map\(0\.8, vec2\(0, 1\), vec2\(0, v\)\)/, 'v = 0.9', 'v = 0.15', vals => assert.equal(vals[2][1], 0.15)]
            ]) {
                const shadowed = compile([
                    'search synth',
                    'let bounds = vec2(0, 1)',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let o = 5',
                    'if (true) {',
                    `  ${localDecl}`,
                    `  return ${wrap('map(x, bounds, vec2(0, v))')}`,
                    '}',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(shadowed.diagnostics, [], `${mode} ${localDecl}`)
                const saved = unparse({ ...shadowed, vars: [] })
                assert.match(saved, expectedPattern, `${mode} ${localDecl}`)
                check(readMapValues(saved.replace(editFrom, editTo), inline))
                assert.equal(unparse(compile(saved)), saved, `${mode} ${localDecl} stable`)
            }

            for (const expr of [
                'map(x, bounds, vec2(0, v))',
                'map(x, vec2(0, v), bounds)'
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

                const isFromFirst = expr.startsWith('map(x, bounds')
                const fmt = (a, b, c) => isFromFirst ? `map(${a}, ${b}, ${c})` : `map(${a}, ${c}, ${b})`

                assert.ok(shared([]).includes(fmt('0.8', 'vec2(0, 1)', 'vec2(0, 0.4)')), `${mode} ${expr} all agree`)
                assert.ok(shared(['let x = 0.2']).includes(fmt('x', 'vec2(0, 1)', 'vec2(0, 0.4)')), `${mode} ${expr} x disagrees`)
                assert.ok(shared(['let bounds = vec2(0, 2)']).includes(fmt('0.8', 'bounds', 'vec2(0, 0.4)')), `${mode} ${expr} bounds disagrees`)
                assert.ok(shared(['let bounds = vec2(0, 2)'], true).includes(fmt('0.8', 'bounds', 'vec2(0, 0.4)')), `${mode} ${expr} bounds disagrees across 3 uses`)
                assert.ok(shared(['let v = 0.9']).includes(fmt('0.8', 'vec2(0, 1)', 'vec2(0, v)')), `${mode} ${expr} v disagrees`)
                assert.ok(shared(['let x = 0.2', 'let bounds = vec2(0, 2)']).includes(fmt('x', 'bounds', 'vec2(0, 0.4)')), `${mode} ${expr} x and bounds disagree`)
                assert.ok(shared(['let x = 0.2', 'let v = 0.9']).includes(fmt('x', 'vec2(0, 1)', 'vec2(0, v)')), `${mode} ${expr} x and v disagree`)
                assert.ok(shared(['let bounds = vec2(0, 2)', 'let v = 0.9']).includes(fmt('0.8', 'bounds', 'vec2(0, v)')), `${mode} ${expr} bounds and v disagree`)
                if (inline) {
                    assert.match(shared(['let bounds = vec2(0, 2)']), /other: 5/, `${mode} ${expr} sibling preserved`)
                }
            }
        }
    })

    it('requires matching bindings on tampered plans and excludes out-of-scope and malformed shapes', () => {
        const directTampered = compile('search synth\nlet bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(x, bounds, vec2(0, v))\nrender(o0)')
        assert.deepEqual(directTampered.diagnostics, [])
        findReturnPlan(directTampered).value.args[1]._varRef = 'other'
        assert.match(unparse({ ...directTampered, vars: [] }), /map\(0\.8, bounds, vec2\(0, 0\.4\)\)/)

        const inlineTampered = compile('search synth\nlet bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(x, bounds, vec2(0, v)) }\nrender(o0)')
        assert.deepEqual(inlineTampered.diagnostics, [])
        findReturnPlan(inlineTampered).value.properties.c.args[1]._varRef = 'other'
        assert.match(unparse({ ...inlineTampered, vars: [] }), /c: map\(0\.8, bounds, vec2\(0, 0\.4\)\)/)

        const excluded = [
            ['non-finite first range direct', 'let a = vec2(0, 1 / 0)\nlet b = vec2(0, 10)\nlet x = 0.8\nreturn map(x, a, b)', /map\(0\.8, a, b\)/],
            ['non-finite first range inline', 'let a = vec2(0, 1 / 0)\nlet b = vec2(0, 10)\nlet x = 0.8\nreturn { c: map(x, a, b) }', /c: map\(x, a, b\)/],
            ['nested signal in whole vec2 alias direct', 'let a = 0\nlet bounds = vec2(abs(sin(a)), 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(x, bounds, vec2(0, v))', /map\(0\.8, bounds, vec2\(0, v\)\)/],
            ['nested signal in whole vec2 alias inline', 'let a = 0\nlet bounds = vec2(abs(sin(a)), 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(x, bounds, vec2(0, v)) }', /c: map\(x, bounds, vec2\(0, v\)\)/],
            ['named whole vec2 alias with literal opposite inline', 'let a = 0\nlet bounds = vec2(x: a, y: 1)\nlet x = 0.8\nreturn { c: map(x, bounds, vec2(0, 10)) }', /c: map\(x, bounds, vec2\(0, 10\)\)/],
            ['deeper math in opposite vec2 direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(x, bounds, vec2(0, sin(cos(v))))', /map\(0\.8, bounds, vec2\(0, sin\(cos\(v\)\)\)\)/],
            ['deeper math in opposite vec2 inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(x, bounds, vec2(0, sin(cos(v)))) }', /c: map\(x, bounds, vec2\(0, sin\(cos\(v\)\)\)\)/],
            ['named snoise in opposite vec2 direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(x, vec2(snoise(x: v), 1), bounds)', /map\(0\.8, vec2\(snoise\(x: v\), 1\), bounds\)/],
            ['named snoise in opposite vec2 inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(x, vec2(snoise(x: v), 1), bounds) }', /c: map\(x, vec2\(snoise\(x: v\), 1\), bounds\)/],
            ['math input with repeated named range direct', 'let bounds = vec2(x: 0, y: 1)\nlet x = 0.8\nreturn map(sin(x), bounds, bounds)', /map\(sin\(0\.8\), bounds, bounds\)/],
            ['math input with repeated named range inline', 'let bounds = vec2(x: 0, y: 1)\nlet x = 0.8\nreturn { c: map(sin(x), bounds, bounds) }', /c: map\(sin\(x\), bounds, bounds\)/],
            ['snoise input with repeated short range direct', 'let bounds = vec2(0)\nlet x = 0.8\nreturn map(snoise(x), bounds, bounds)', /map\(snoise\(0\.8\), bounds, bounds\)/],
            ['snoise input with repeated short range inline', 'let bounds = vec2(0)\nlet x = 0.8\nreturn { c: map(snoise(x), bounds, bounds) }', /c: map\(snoise\(x\), bounds, bounds\)/],
            ['automation input direct', 'let bounds = vec2(0, 1)\nlet m = midi(channel: 3)\nlet v = 0.4\nreturn map(m, bounds, vec2(0, v))', /map\(m, bounds, vec2\(0, v\)\)/],
            ['automation range alias inline', 'let m = midi(channel: 3)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(x, m, vec2(0, v)) }', /c: map\(x, m, vec2\(0, v\)\)/],
            ['automation opposite component direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet m = midi(channel: 3)\nreturn map(x, bounds, vec2(0, m))', /map\(0\.8, bounds, vec2\(0, m\)\)/],
            ['non-finite scalar input direct', 'let bounds = vec2(0, 1)\nlet x = 1 / 0\nlet v = 0.4\nreturn map(x, bounds, vec2(0, v))', /map\(x, bounds, vec2\(0, v\)\)/],
            ['non-finite whole vec2 alias inline', 'let bounds = vec2(0, 1 / 0)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(x, bounds, vec2(0, v)) }', /c: map\(x, bounds, vec2\(0, v\)\)/],
            ['non-finite opposite component direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 1 / 0\nreturn map(x, bounds, vec2(0, v))', /map\(0\.8, bounds, vec2\(0, v\)\)/],
            ['non-vec2 whole alias direct', 'let bounds = vec3(0, 1, 2)\nlet x = 0.8\nlet v = 0.4\nreturn map(x, bounds, vec2(0, v))', /map\(0\.8, bounds, vec2\(0, v\)\)/],
            ['non-vec2 opposite range inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(x, bounds, vec3(0, v, 2)) }', /c: map\(x, bounds, vec3\(0, v, 2\)\)/],
            ['4-arg map direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(x, bounds, vec2(0, v), true)', /map\(0\.8, bounds, vec2\(0, v\), true\)/],
            ['4-arg map inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(x, bounds, vec2(0, v), true) }', /c: map\(x, bounds, vec2\(0, v\), true\)/],
            ['named controls direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn map(x: x, from: bounds, to: vec2(0, v))', /from: bounds/],
            ['clamp keyword inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { c: map(x, bounds, vec2(0, v), clamp: true) }', /bounds,\s*vec2\(0, v\)/],
            ['nested object compiled', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nreturn { outer: { c: map(x, bounds, vec2(0, v)) } }', /c: map\(x, bounds, vec2\(0, v\)\)/],
            ['nested object skipped', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nmaybe(0) { return { outer: { c: map(x, bounds, vec2(0, v)) } } }', /c: map\(x, bounds, vec2\(0, v\)\)/],
            ['whole aliased map direct', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nlet m = map(x, bounds, vec2(0, v))\nreturn m', /return m/],
            ['whole aliased map inline', 'let bounds = vec2(0, 1)\nlet x = 0.8\nlet v = 0.4\nlet m = map(x, bounds, vec2(0, v))\nreturn { c: m }', /c: m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
