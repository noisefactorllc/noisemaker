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

describe('detached signal aliases inside positional signals of whole vec2 map ranges', () => {
    const cases = [
        {
            name: 'both whole vec2 aliases with math and snoise signal-alias components',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)', 'let a = vec2(cos(w), 0)', 'let b = vec2(0, snoise(w, x))'],
            expr: 'map(/* in */ x, /* from */ a, /* to */ b /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(cos\(sin\(0\.4\)\), 0\),\s*\/\* to \*\/\s*vec2\(0, snoise\(sin\(0\.4\), 0\.8\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|b|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'cos')
                assert.equal(call.args[1].args[0].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 0)
                assert.equal(call.args[2].args[0].value, 0)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].name, 'sin')
                assert.equal(call.args[2].args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[2].args[1].args[1].value, 0.8)
            }
        },
        {
            name: 'whole from alias with snoise alias opposite inline literal range',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = snoise(1, v)', 'let a = vec2(cos(w), 0)'],
            expr: 'map(/* in */ x, /* from */ a, /* to */ vec2(1, 2) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.8,\s*\/\* from \*\/\s*vec2\(cos\(snoise\(1, 0\.4\)\), 0\),\s*\/\* to \*\/\s*vec2\(1, 2\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'cos')
                assert.equal(call.args[1].args[0].args[0].name, 'snoise')
                assert.deepEqual(call.args[1].args[0].args[0].args.map(n => n.value), [1, 0.4])
                assert.equal(call.args[1].args[1].value, 0)
                assert.deepEqual(call.args[2].args.map(n => n.value), [1, 2])
            }
        },
        {
            name: 'inline literal range opposite whole to alias with signal-alias component',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)', 'let b = vec2(0, snoise(w, x))'],
            expr: 'map(/* in */ 0.5, /* from */ vec2(0, 1), /* to */ b /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*0\.5,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(0, snoise\(sin\(0\.4\), 0\.8\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(b|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.5)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.equal(call.args[2].args[0].value, 0)
                assert.equal(call.args[2].args[1].name, 'snoise')
                assert.equal(call.args[2].args[1].args[0].name, 'sin')
                assert.equal(call.args[2].args[1].args[0].args[0].value, 0.4)
                assert.equal(call.args[2].args[1].args[1].value, 0.8)
            }
        },
        {
            name: 'signal map input with whole alias opposite inline signal-alias range',
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)', 'let a = vec2(cos(w), 0)'],
            expr: 'map(/* in */ sin(x), /* from */ a, /* to */ vec2(0, max(w, x)) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*sin\(0\.8\),\s*\/\* from \*\/\s*vec2\(cos\(sin\(0\.4\)\), 0\),\s*\/\* to \*\/\s*vec2\(0, max\(sin\(0\.4\), 0\.8\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.8)
                assert.equal(call.args[1].args[0].name, 'cos')
                assert.equal(call.args[1].args[0].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].args[0].value, 0.4)
                assert.equal(call.args[1].args[1].value, 0)
                assert.equal(call.args[2].args[0].value, 0)
                assert.equal(call.args[2].args[1].name, 'max')
                assert.equal(call.args[2].args[1].args[0].name, 'sin')
                assert.equal(call.args[2].args[1].args[0].args[0].value, 0.4)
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
                'let a = vec2(cos(w), 0)',
                'let b = vec2(0, snoise(w, x))',
                ...(inline ? ['let o = 5'] : []),
                `return ${wrap('map(x, a, b)')}`,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [], mode)

            const live = unparse(compiled)
            const edited = readMapCall(live.replace('v = 0.4', 'v = 0.85').replace('x = 0.8', 'x = 0.25'), inline)
            assert.equal(edited.args[0].value, 0.25, `${mode} live x`)
            assert.equal(edited.args[1].args[0].args[0].args[0].value, 0.85, `${mode} live v`)

            for (const subject of [compiled, stripSources(compiled)]) {
                const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                assert.match(keepV, /\bv\b/, `${mode} keepV v`)
                assert.doesNotMatch(keepV, /\b(a|b|w|x)\b/, `${mode} keepV drops a,b,w,x`)

                const keepW = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'w' || item.name === 'v') })
                assert.match(keepW, /\bw\b/, `${mode} keepW w`)
                assert.doesNotMatch(keepW, /\b(a|b|x)\b/, `${mode} keepW drops a,b,x`)

                const keepA = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'a' || item.name === 'w' || item.name === 'v') })
                assert.match(keepA, /\ba\b/, `${mode} keepA a`)
                assert.doesNotMatch(keepA, /\b(b|x)\b/, `${mode} keepA drops b,x`)

                const saved = unparse({ ...subject, vars: [] })
                assert.doesNotMatch(saved, /\b(a|b|v|w|x)\b/, `${mode} full detach`)
                assert.equal(unparse(compile(saved)), saved, `${mode} stable`)
            }

            const negZero = compile([
                'search synth',
                'let x = -0',
                'let v = -0',
                'let w = sin(v)',
                'let a = vec2(cos(w), 0)',
                'let b = vec2(0, snoise(w, x))',
                ...(inline ? ['let o = 5'] : []),
                `return ${wrap('map(x, a, b)')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const negCall = readMapCall(unparse({ ...negZero, vars: [] }), inline)
            assert.ok(Object.is(negCall.args[0].value, -0), `${mode} negZero x`)
            assert.ok(Object.is(negCall.args[1].args[0].args[0].args[0].value, -0), `${mode} negZero v`)

            for (const block of [
                'if (true) {\n  let v = 0.9\n  let w = 0.9\n  RETURN\n}',
                'maybe(1) {\n  let v = 0.9\n  let w = 0.9\n  RETURN\n}'
            ]) {
                const shadowed = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let w = sin(v)',
                    'let a = vec2(cos(w), 0)',
                    'let b = vec2(0, 10)',
                    'let o = 5',
                    block.replace('RETURN', `return ${wrap('map(x, a, b)')}`),
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(shadowed.diagnostics, [], `${mode} shadowed`)
                const expected = 'map(0.8, vec2(cos(sin(0.4)), 0), vec2(0, 10))'
                assert.ok(unparse({ ...shadowed, vars: [] }).includes(expected), `${mode} shadowed`)
                const keepShadow = unparse({ ...shadowed, vars: shadowed.vars.filter(item => item.name === 'v' || item.name === 'w') })
                assert.ok(keepShadow.includes(expected), `${mode} shadowed keep: ${keepShadow}`)
            }

            const shared = overrideLines => {
                const program = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let w = sin(v)',
                    'let a = vec2(cos(w), 0)',
                    'let b = vec2(0, snoise(w, x))',
                    'let o = 5',
                    `part p { if (true) { return ${wrap('map(x, a, b)')} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    ...overrideLines,
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(program.diagnostics, [], `${mode} shared`)
                return unparse({ ...program, vars: [] })
            }
            assert.ok(shared([]).includes('map(0.8, vec2(cos(sin(0.4)), 0), vec2(0, snoise(sin(0.4), 0.8)))'), `${mode} shared agree`)
            assert.ok(shared(['let a = vec2(1, 0)']).includes('map(0.8, a, vec2(0, snoise(sin(0.4), 0.8)))'), `${mode} shared a-disagree`)
            assert.ok(shared(['let b = vec2(0, 2)']).includes('map(0.8, vec2(cos(sin(0.4)), 0), b)'), `${mode} shared b-disagree`)
        }
    })

    it('requires matching bindings on tampered plans and preserves exclusions', () => {
        const tampered = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet a = vec2(cos(w), 0)\nlet b = vec2(0, 10)\nreturn map(x, a, b)\nrender(o0)')
        assert.deepEqual(tampered.diagnostics, [])
        findReturnPlan(tampered).value.args[1]._varRef = 'other'
        assert.match(unparse({ ...tampered, vars: [] }), /map\(0\.8, a, vec2\(0, 10\)\)/)

        const sparse = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = snoise(1, v)\nlet a = vec2(cos(w), 0)\nlet b = vec2(0, 10)\nreturn map(x, a, b)\nrender(o0)')
        assert.deepEqual(sparse.diagnostics, [])
        delete findReturnPlan(sparse).value.args[1].args[0].args[0].args[1]
        assert.match(unparse({ ...sparse, vars: [] }), /map\(0\.8, a, b\)/)

        const excluded = [
            ['inline deeper call inside whole alias direct', 'let x = 0.8\nlet v = 0.4\nlet a = vec2(cos(sin(v)), 0)\nlet b = vec2(0, 10)\nreturn map(x, a, b)', /map\(0\.8, a, b\)/],
            ['three-layer alias chain inside whole alias direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet t = cos(w)\nlet q = sin(t)\nlet a = vec2(abs(q), 0)\nlet b = vec2(0, 10)\nreturn map(x, a, b)', /map\(0\.8, a, b\)/],
            ['deeper alias inside whole alias direct', 'let x = 0.8\nlet v = 0.4\nlet w = abs(sin(v))\nlet a = vec2(cos(w), 0)\nlet b = vec2(0, 10)\nreturn map(x, a, b)', /map\(0\.8, a, b\)/],
            ['named signal arg inside whole alias inline', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet a = vec2(snoise(x: w), 0)\nlet b = vec2(0, 10)\nreturn { c: map(x, a, b) }', /c: map\(x, a, b\)/],
            ['non-finite arg inside alias direct', 'let x = 0.8\nlet bad = 1 / 0\nlet w = sin(bad)\nlet a = vec2(cos(w), 0)\nlet b = vec2(0, 10)\nreturn map(x, a, b)', /map\(0\.8, a, b\)/],
            ['automation inside alias inline', 'let x = 0.8\nlet m = midi(channel: 3)\nlet w = sin(m)\nlet a = vec2(cos(w), 0)\nlet b = vec2(0, 10)\nreturn { c: map(x, a, b) }', /c: map\(x, a, b\)/],
            ['4-arg map direct', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet a = vec2(cos(w), 0)\nlet b = vec2(0, 10)\nreturn map(x, a, b, true)', /map\(0\.8, a, b, true\)/],
            ['named map controls inline', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet a = vec2(cos(w), 0)\nlet b = vec2(0, 10)\nreturn { c: map(x, from: a, to: b) }', /from: a/],
            ['nested object compiled', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet a = vec2(cos(w), 0)\nlet b = vec2(0, 10)\nreturn { outer: { c: map(x, a, b) } }', /c: map\(x, a, b\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})

describe('whole map ranges with dependent signal aliases', () => {
    for (const inline of [false, true]) {
        const label = inline ? 'inline' : 'direct'
        const wrap = expr => 'return ' + (inline ? '{c: ' + expr + '}' : expr)
        const stmt = wrap('map(x, /* from */ a, /* to */ b)')
        const ranges = 'let a = vec2(u, 1)\nlet b = vec2(0, u)\n'
        for (const [name, signal] of [['sin', 'sin(v)'], ['snoise', 'snoise(1, v)']]) {
            const program = (body, value = 'cos(w)') => {
                const source = 'search synth\nlet v = 0.4\nlet x = 0.8\nlet w = ' + signal + '\nlet u = ' + value + '\n'
                const compiled = compile(source + ranges + body + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                return compiled
            }
            const check = (text, value = 0.4) => {
                const args = readMapCall(text, inline).args
                for (const [index, slot] of [[1, 0], [2, 1]]) {
                    const range = args[index]
                    assert.equal(range.type, 'Call')
                    assert.equal(range.name, 'vec2')
                    assert.equal(range.args[1 - slot].value, 1 - slot)
                    const outer = range.args[slot]
                    assert.equal(outer.name, 'cos')
                    assert.equal(outer.args[0].name, name)
                    assert.equal(outer.args[0].args.at(-1).value, value)
                }
            }
            it('restores ' + label + ' ranges depending on ' + signal, () => {
                for (const body of [stmt, 'if (true) { ' + stmt + ' }', 'maybe(0) { ' + stmt + ' }',
                    'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                    const compiled = program(body)
                    const save = (...keep) => unparse({ ...compiled, vars: compiled.vars.filter(item => keep.includes(item.name)) })
                    const saved = save()
                    check(saved)
                    assert.match(saved, /map\(\s*0\.8,\s*\/\* from \*\/\s*vec2\(.*\),\s*\/\* to \*\/\s*vec2\(/)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    check(unparse(compiled).replace('v = 0.4', 'v = 0.6'), 0.6)
                    check(save('v').replace('v = 0.4', 'v = 0.7'), 0.7)
                    assert.match(save('v', 'w'), /vec2\(cos\(w\), 1\)[\s\S]*vec2\(0, cos\(w\)\)/)
                    assert.match(save('v', 'w', 'u'), /vec2\(u, 1\)[\s\S]*vec2\(0, u\)/)
                    assert.match(save('v', 'w', 'u', 'a'), /\/\* from \*\/\s*a,\s*\/\* to \*\/\s*vec2\(0, u\)/)
                }
            })
            it('keeps ' + label + ' local shadows and source-free visibility for ' + signal, () => {
                for (const shadow of ['let v = 0.9', 'let w = cos(0.9)', 'let u = sin(0.9)']) {
                    const compiled = program('if (true) { ' + shadow + '\n' + stmt + ' }')
                    for (const keep of [[], ['v'], ['v', 'w'], ['v', 'w', 'u']]) {
                        check(unparse({ ...compiled, vars: compiled.vars.filter(item => keep.includes(item.name)) }))
                    }
                }
                const stripped = { ...stripSources(program(stmt)), vars: [] }
                check(unparse(stripped))
                const visible = value => unparse(stripped, {}, { visibleLets: [value] })
                assert.match(visible('w'), /vec2\(cos\(w\), 1\)[\s\S]*vec2\(0, cos\(w\)\)/)
                assert.match(visible('u'), /vec2\(u, 1\)[\s\S]*vec2\(0, u\)/)
                assert.match(visible('a'), /map\(0\.8, a, vec2\(/)
            })
            it('keeps only conflicting ' + label + ' shared names for ' + signal, () => {
                const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = defs => unparse({ ...program(part + defs + '\nuse(p, _id: "last")'), vars: [] })
                check(shared(ranges))
                const changedInput = shared('let x = 0.9')
                check(changedInput)
                assert.match(changedInput, /map\(\s*x,/)
                const changedRange = shared('let w = sin(0.9)\nlet u = cos(w)\nlet a = vec2(u, 1)')
                assert.match(changedRange, /map\(\s*0\.8,\s*\/\* from \*\/\s*a,\s*\/\* to \*\/\s*vec2\(0, cos\(/)
            })
            it('excludes ' + label + ' deeper, named and invalid calls with ' + signal, () => {
                const deeper = program('let t = abs(u)\nlet a = vec2(t, 1)\n' + stmt)
                assert.match(unparse({ ...deeper, vars: [] }), /\/\* from \*\/\s*a,/)
                for (const input of ['cos(sin(w))', 'cos(x: w)', 'cos(w, 0)', 'max(w, 1 / 0)']) {
                    const saved = unparse({ ...program(stmt, input), vars: [] })
                    assert.match(saved, /\/\* from \*\/\s*a,\s*\/\* to \*\/\s*b/)
                }
            })
        }
    }
})

it('restores a whole map range with abs of a dependent alias', () => {
    const compiled = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet t = cos(w)\nlet a = vec2(abs(t), 0)\nlet b = vec2(0, 10)\nreturn map(x, a, b)\nrender(o0)')
    assert.deepEqual(compiled.diagnostics, [])
    assert.match(unparse({ ...compiled, vars: [] }), /map\(0\.8, vec2\(abs\(cos\(sin\(0\.4\)\)\), 0\), vec2\(0, 10\)\)/)
})

describe('dependent signal arguments inside whole map ranges', () => {
    for (const inline of [false, true]) {
        const label = inline ? 'inline' : 'direct'
        const stmt = inline ? 'return {c: map(x, a, /* to */ b)}' : 'return map(x, a, /* to */ b)'
        const ranges = 'let a = vec2(sin(u), 1)\nlet b = vec2(0, snoise(u, x))\n'
        for (const [child, signal] of [['sin', 'sin(v)'], ['snoise', 'snoise(1, v)']]) {
            const program = (body, value = 'cos(w)') => {
                const compiled = compile('search synth\nlet v = 0.4\nlet x = 0.8\nlet w = ' + signal + '\nlet u = ' + value + '\n' + ranges + body + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                return compiled
            }
            const check = (text, v = 0.4) => {
                const [, a, b] = readMapCall(text, inline).args
                assert.equal(a.type, 'Call')
                assert.equal(b.type, 'Call')
                assert.equal(a.args[0].name, 'sin')
                assert.equal(b.args[1].name, 'snoise')
                assert.equal(b.args[1].args[1].value, 0.8)
                for (const call of [a.args[0], b.args[1]]) {
                    const input = call.args[0]
                    assert.equal(input.name, 'cos')
                    assert.equal(input.args[0].name, child)
                    assert.equal(input.args[0].args.at(-1).value, v)
                }
            }
            it('reopens ' + label + ' ranges with arguments depending on ' + signal, () => {
                for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', 'if (true) { ' + stmt + ' }',
                    'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                    const compiled = program(body)
                    const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                    const saved = save()
                    check(saved)
                    assert.equal(saved.split('/* to */').length, 2)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    check(unparse(compiled).replace('v = 0.4', 'v = 0.6'), 0.6)
                    check(save('v').replace('v = 0.4', 'v = 0.7'), 0.7)
                    assert.match(save('v', 'w'), /snoise\(cos\(w\), 0\.8\)/)
                    assert.match(save('v', 'w', 'u'), /snoise\(u, 0\.8\)/)
                }
            })
            it('preserves ' + label + ' visibility and shadows for ' + signal + ' range arguments', () => {
                for (const key of ['v', 'w', 'u', 'x']) {
                    const compiled = program('if (true) { let ' + key + ' = 0.9\n' + stmt + ' }')
                    check(unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === key) }))
                }
                const stripped = { ...stripSources(program(stmt)), vars: [] }
                check(unparse(stripped))
                const visible = key => unparse(stripped, {}, { visibleLets: [key] })
                assert.match(visible('w'), /sin\(cos\(w\)\)/)
                assert.match(visible('u'), /snoise\(u, 0\.8\)/)
                assert.match(visible('a'), /map\(0\.8, a, vec2\(/)
            })
            it('compares ' + label + ' whole ranges using ' + signal + ' across skipped uses', () => {
                const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "one") }\n'
                const shared = defs => unparse({ ...program(part + defs + '\nuse(p, _id: "two")'), vars: [] })
                check(shared(ranges))
                const changed = shared('let w = cos(0.7)\nlet u = cos(w)\nlet b = vec2(0, snoise(u, x))')
                assert.match(changed, /vec2\(sin\(cos\(/)
                assert.match(changed, /\/\* to \*\/\s*b\b/)
            })
            it('retains malformed and deeper ' + label + ' ranges with ' + signal, () => {
                for (const value of ['cos(x: w)', 'cos(w, 1)', 'sin(cos(w))', 'max(w, 1 / 0)']) {
                    assert.match(unparse({ ...program(stmt, value), vars: [] }), /\/\* to \*\/\s*b\b/)
                }
                const sparse = program(stmt)
                const val = findReturnPlan(sparse).value
                delete (inline ? val.properties.c : val).args[2].args[1].args[0].args[0].args[0]
                assert.match(unparse({ ...sparse, vars: [] }), /\/\* to \*\/\s*b\b/)
            })
        }
    }
})
