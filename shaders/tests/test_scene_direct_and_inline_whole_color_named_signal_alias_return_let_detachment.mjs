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

function readReturnColor(source, name, argCount, inline = false, key = 'c') {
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

describe('detached whole color aliases with named signal components in direct and inline returns', () => {
    const cases = [
        {
            name: 'rgb whole alias with named sin(v) component w',
            callee: 'rgb',
            argCount: 3,
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)', 'let a = rgb(w, v, 1)'],
            expected: 'rgb(sin(0.4), 0.4, 1)',
            forbidden: /\b(a|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, 0.4)
                assert.equal(call.args[1].value, 0.4)
                assert.equal(call.args[2].value, 1)
            }
        },
        {
            name: 'rgba whole alias with named sin(v) component w',
            callee: 'rgba',
            argCount: 4,
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)', 'let a = rgba(1, v, w, 1)'],
            expected: 'rgba(1, 0.4, sin(0.4), 1)',
            forbidden: /\b(a|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 1)
                assert.equal(call.args[1].value, 0.4)
                assert.equal(call.args[2].name, 'sin')
                assert.equal(call.args[2].args[0].value, 0.4)
                assert.equal(call.args[3].value, 1)
            }
        },
        {
            name: 'hsl whole alias with scalar x and named sin(v) component w',
            callee: 'hsl',
            argCount: 3,
            vars: ['let x = 0.8', 'let v = 0.4', 'let w = sin(v)', 'let a = hsl(x, w, 1)'],
            expected: 'hsl(0.8, sin(0.4), 1)',
            forbidden: /\b(a|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].value, 0.8)
                assert.equal(call.args[1].name, 'sin')
                assert.equal(call.args[1].args[0].value, 0.4)
                assert.equal(call.args[2].value, 1)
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
        [false, 'direct', () => '// before return\nreturn /* val */ a'],
        [true, 'inline', () => '// before return\nreturn /* root */ { /* prop */ c: /* val */ a, other: o }']
    ]) {
        for (const entry of cases) {
            it(`retains ${entry.name} in ${mode} returns across all scopes`, () => {
                for (const [scopeName, body] of scopes) {
                    const decls = inline ? [...entry.vars, 'let o = 5'] : entry.vars
                    const source = ['search synth', ...decls, body.replace('RETURN', wrap()), 'render(o0)'].join('\n')
                    const original = compile(source)
                    assert.deepEqual(original.diagnostics, [], `${mode} ${scopeName}`)

                    const variants = body.includes('maybe') || body.includes('part')
                        ? [original]
                        : [original, structuredClone(original)]
                    for (const compiled of variants) {
                        const live = unparse(compiled)
                        entry.verify(readReturnColor(live, entry.callee, entry.argCount, inline))

                        const saved = unparse({ ...compiled, vars: [] })
                        assert.doesNotMatch(saved, entry.forbidden, `${mode} ${scopeName} detached`)
                        entry.verify(readReturnColor(saved, entry.callee, entry.argCount, inline))
                        if (inline) assert.match(saved, /other: 5/, `${mode} ${scopeName} sibling`)

                        if (compiled === original) {
                            const expectedLine = inline ? `c: ${entry.expected}` : `return ${entry.expected}`
                            assert.ok(saved.includes(expectedLine), `${mode} ${scopeName} saved:\n${saved}`)
                            assert.equal(saved.split('// before return').length, 2, `${mode} ${scopeName} leading`)
                            assert.equal(saved.split('/* val */').length, 2, `${mode} ${scopeName} val`)
                            if (inline) {
                                for (const marker of ['/* root */', '/* prop */']) {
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

    it('preserves live edits, partial visibility, source-free plans, signed zero, shadowing, local bindings, and shared parts', () => {
        for (const [callee, argCount, decl, expectedAll, expectedKeepW, expectedKeepV] of [
            ['rgb', 3, 'let a = rgb(w, v, 1)', 'rgb(sin(0.4), 0.4, 1)', 'rgb(w, 0.4, 1)', 'rgb(sin(v), v, 1)'],
            ['rgba', 4, 'let a = rgba(1, v, w, 1)', 'rgba(1, 0.4, sin(0.4), 1)', 'rgba(1, 0.4, w, 1)', 'rgba(1, v, sin(v), 1)'],
            ['hsl', 3, 'let a = hsl(x, w, 1)', 'hsl(0.8, sin(0.4), 1)', 'hsl(0.8, w, 1)', 'hsl(0.8, sin(v), 1)']
        ]) {
            for (const [inline, mode, wrap] of [
                [false, 'direct', expr => expr],
                [true, 'inline', expr => `{ c: ${expr}, other: o }`]
            ]) {
                const compiled = compile([
                    'search synth',
                    'let x = 0.8',
                    'let v = 0.4',
                    'let w = sin(v)',
                    decl,
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap('a')}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(compiled.diagnostics, [], `${callee} ${mode}`)

                const live = unparse(compiled)
                const edited = readReturnColor(live.replace('v = 0.4', 'v = 0.65'), callee, argCount, inline)
                const signalSlot = callee === 'rgb' ? edited.args[0] : callee === 'rgba' ? edited.args[2] : edited.args[1]
                assert.equal(signalSlot.args[0].value, 0.65, `${callee} ${mode} live v`)

                for (const subject of [compiled, stripSources(compiled)]) {
                    const keepW = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'w') })
                    assert.ok(keepW.includes(expectedKeepW), `${callee} ${mode} keepW: ${keepW}`)
                    assert.doesNotMatch(keepW, /\b(a|x)\b/, `${callee} ${mode} keepW drops a,x`)

                    const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                    assert.ok(keepV.includes(expectedKeepV), `${callee} ${mode} keepV: ${keepV}`)
                    assert.doesNotMatch(keepV, /\b(a|w|x)\b/, `${callee} ${mode} keepV drops a,w,x`)

                    const keepA = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'a' || item.name === 'w' || item.name === 'v' || item.name === 'x') })
                    assert.match(keepA, inline ? /c: a/ : /return a/, `${callee} ${mode} keepA`)
                    assert.match(unparse({ ...subject, vars: [] }, {}, { visibleLets: ['a'] }), inline ? /c: a/ : /return a/, `${callee} ${mode} visibleLets a`)

                    const saved = unparse({ ...subject, vars: [] })
                    assert.ok(saved.includes(expectedAll), `${callee} ${mode} full detach: ${saved}`)
                    assert.equal(unparse(compile(saved)), saved, `${callee} ${mode} stable`)
                }

                const negZero = compile([
                    'search synth',
                    'let x = -0',
                    'let v = -0',
                    'let w = sin(v)',
                    decl,
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap('a')}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(negZero.diagnostics, [], `${callee} ${mode} negZero`)
                const negCall = readReturnColor(unparse({ ...negZero, vars: [] }), callee, argCount, inline)
                const negSignal = callee === 'rgb' ? negCall.args[0] : callee === 'rgba' ? negCall.args[2] : negCall.args[1]
                assert.ok(Object.is(negSignal.args[0].value, -0), `${callee} ${mode} negZero v`)

                for (const block of [
                    'if (true) {\n  let x = 0.9\n  let v = 0.9\n  let w = cos(0.9)\n  RETURN\n}',
                    'maybe(1) {\n  let x = 0.9\n  let v = 0.9\n  let w = cos(0.9)\n  RETURN\n}'
                ]) {
                    const shadowed = compile([
                        'search synth',
                        'let x = 0.8',
                        'let v = 0.4',
                        'let w = sin(v)',
                        decl,
                        'let o = 5',
                        block.replace('RETURN', `return ${wrap('a')}`),
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(shadowed.diagnostics, [], `${callee} ${mode} shadowed`)
                    assert.ok(unparse({ ...shadowed, vars: [] }).includes(expectedAll), `${callee} ${mode} shadowed detach`)
                    const keepShadow = unparse({ ...shadowed, vars: shadowed.vars.filter(item => item.name === 'x' || item.name === 'v' || item.name === 'w') })
                    assert.ok(keepShadow.includes(expectedAll), `${callee} ${mode} shadowed keep: ${keepShadow}`)
                }

                const localOnly = compile([
                    'search synth',
                    'let o = 5',
                    `if (true) {\n  let x = 0.8\n  let v = 0.4\n  let w = sin(v)\n  ${decl}\n  return ${wrap('a')}\n}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(localOnly.diagnostics, [], `${callee} ${mode} local`)
                const localSaved = unparse({ ...localOnly, vars: [] })
                assert.match(localSaved, inline ? /c: a/ : /return a/, `${callee} ${mode} local stays a`)
                assert.equal(unparse(compile(localSaved)), localSaved, `${callee} ${mode} local stable`)

                const shared = overrideLines => {
                    const program = compile([
                        'search synth',
                        'let x = 0.8',
                        'let v = 0.4',
                        'let w = sin(v)',
                        decl,
                        'let o = 5',
                        `part p { if (true) { return ${wrap('a')} } }`,
                        'maybe(0) { use(p, _id: "first") }',
                        ...overrideLines,
                        'use(p, _id: "second")',
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(program.diagnostics, [], `${callee} ${mode} shared`)
                    return unparse({ ...program, vars: [] })
                }
                assert.ok(shared([]).includes(expectedAll), `${callee} ${mode} shared agree`)
                const disagreed = shared(['let w = cos(v)', decl])
                assert.match(disagreed, inline ? /c: a/ : /return a/, `${callee} ${mode} shared disagree`)
                if (inline) assert.match(disagreed, /other: 5/, `${callee} ${mode} shared disagree keeps agreeing sibling`)
            }
        }
        const multiArg = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = snoise(1, v)\nlet a = hsl(x, w, 1)\nreturn { c: a }\nrender(o0)')
        assert.deepEqual(multiArg.diagnostics, [])
        assert.ok(unparse({ ...multiArg, vars: [] }).includes('c: hsl(0.8, snoise(1, 0.4), 1)'))
    })

    it('requires matching bindings on tampered plans and preserves exclusions', () => {
        const tamperedDirect = compile('search synth\nlet v = 0.4\nlet w = sin(v)\nlet a = rgb(w, v, 1)\nreturn a\nrender(o0)')
        assert.deepEqual(tamperedDirect.diagnostics, [])
        findReturnPlan(tamperedDirect).value._varRef = 'other'
        assert.match(unparse({ ...tamperedDirect, vars: [] }), /return a/)

        const tamperedInline = compile('search synth\nlet v = 0.4\nlet w = sin(v)\nlet a = rgb(w, v, 1)\nreturn { c: a }\nrender(o0)')
        assert.deepEqual(tamperedInline.diagnostics, [])
        findReturnPlan(tamperedInline).value.properties.c._varRef = 'other'
        assert.match(unparse({ ...tamperedInline, vars: [] }), /c: a/)

        const sparse = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = snoise(1, v)\nlet a = hsl(x, w, 1)\nreturn a\nrender(o0)')
        assert.deepEqual(sparse.diagnostics, [])
        delete findReturnPlan(sparse).value.args[1].args[1]
        assert.match(unparse({ ...sparse, vars: [] }), /return a/)

        const trailingHole = compile('search synth\nlet v = 0.4\nlet w = sin(v)\nlet a = rgb(w, v, 1)\nreturn { c: a }\nrender(o0)')
        assert.deepEqual(trailingHole.diagnostics, [])
        findReturnPlan(trailingHole).value.properties.c.args.length = 4
        assert.match(unparse({ ...trailingHole, vars: [] }), /c: a/)

        const excluded = [
            ['dependent signal alias inside whole rgb direct', 'let v = 0.4\nlet u = sin(v)\nlet w = cos(u)\nlet a = rgb(w, v, 1)\nreturn a', /return a/],
            ['dependent signal alias inside whole rgb inline', 'let v = 0.4\nlet u = sin(v)\nlet w = cos(u)\nlet a = rgb(w, v, 1)\nreturn { c: a }', /c: a/],
            ['inline signal over signal alias inside whole rgb direct', 'let v = 0.4\nlet w = sin(v)\nlet a = rgb(cos(w), v, 1)\nreturn a', /return a/],
            ['inline signal over signal alias inside whole rgb inline', 'let v = 0.4\nlet w = sin(v)\nlet a = rgba(1, v, cos(w), 1)\nreturn { c: a }', /c: a/],
            ['inline nested signal direct', 'let v = 0.4\nlet a = rgb(cos(sin(v)), v, 1)\nreturn a', /return a/],
            ['inline nested signal inline', 'let v = 0.4\nlet a = rgba(1, v, cos(sin(v)), 1)\nreturn { c: a }', /c: a/],
            ['keyword color constructor hsl', 'let x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet a = hsl(h: x, s: w, l: 1)\nreturn a', /return a/],
            ['named signal argument inside w', 'let x = 0.8\nlet v = 0.4\nlet w = snoise(x: v)\nlet a = hsl(x, w, 1)\nreturn a', /return a/],
            ['non-finite arg inside w', 'let bad = 1 / 0\nlet v = 0.4\nlet w = sin(bad)\nlet a = rgb(w, v, 1)\nreturn a', /return a/],
            ['automation arg inside w', 'let m = midi(channel: 3)\nlet v = 0.4\nlet w = sin(m)\nlet a = rgb(w, v, 1)\nreturn a', /return a/],
            ['nested object whole color alias', 'let v = 0.4\nlet w = sin(v)\nlet a = rgb(w, v, 1)\nreturn { outer: { c: a } }', /c: a/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
