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

function readReturnCall(source, name, inline = false, key = 'c') {
    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const value = findReturnPlan(active)?.value
    const call = inline ? value?.properties?.[key] : value
    assert.equal(call?.type, 'Call')
    assert.equal(call.name, name)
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

describe('detached positional signal aliases with aliased inputs in map and colorMix returns', () => {
    const cases = [
        {
            name: 'map input alias wrapping math alias with inline ranges',
            callee: 'map',
            vars: ['let v = 0.4', 'let w = sin(v)', 'let u = cos(w)'],
            expr: 'map(/* in */ u, /* from */ vec2(0, 1), /* to */ vec2(1, 2) /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*cos\(sin\(0\.4\)\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(1, 2\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(u|v|w)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'cos')
                assert.equal(call.args[0].args[0].name, 'sin')
                assert.equal(call.args[0].args[0].args[0].value, 0.4)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.deepEqual(call.args[2].args.map(n => n.value), [1, 2])
            }
        },
        {
            name: 'map input alias wrapping snoise alias with whole vec2 aliases',
            callee: 'map',
            vars: ['let v = 0.4', 'let x = 0.8', 'let w = snoise(1, v)', 'let u = snoise(w, x)', 'let a = vec2(0, 1)', 'let b = vec2(1, 2)'],
            expr: 'map(/* in */ u, /* from */ a, /* to */ b /* end */)',
            pattern: /map\(\s*\/\* in \*\/\s*snoise\(snoise\(1, 0\.4\), 0\.8\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(1, 2\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* in */', '/* from */', '/* to */', '/* end */'],
            forbidden: /\b(a|b|u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].name, 'snoise')
                assert.deepEqual(call.args[0].args[0].args.map(n => n.value), [1, 0.4])
                assert.equal(call.args[0].args[1].value, 0.8)
                assert.deepEqual(call.args[1].args.map(n => n.value), [0, 1])
                assert.deepEqual(call.args[2].args.map(n => n.value), [1, 2])
            }
        },
        {
            name: 'colorMix amount alias wrapping math alias with hex endpoints',
            callee: 'colorMix',
            vars: ['let v = 0.4', 'let w = sin(v)', 'let u = cos(w)'],
            expr: 'colorMix(/* a */ #ffffff, /* b */ #000000, /* amt */ u /* end */)',
            pattern: /colorMix\(\s*\/\* a \*\/\s*#ffffff,\s*\/\* b \*\/\s*#000000,\s*\/\* amt \*\/\s*cos\(sin\(0\.4\)\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* a */', '/* b */', '/* amt */', '/* end */'],
            forbidden: /\b(u|v|w)\b/,
            verify(call) {
                assert.equal(call.args[2].name, 'cos')
                assert.equal(call.args[2].args[0].name, 'sin')
                assert.equal(call.args[2].args[0].args[0].value, 0.4)
            }
        },
        {
            name: 'colorMix amount alias wrapping snoise alias with inline rgb endpoints',
            callee: 'colorMix',
            vars: ['let v = 0.4', 'let x = 0.8', 'let w = snoise(1, v)', 'let u = max(w, x)'],
            expr: 'colorMix(/* a */ rgb(1, 0, 0), /* b */ rgb(0, 1, 0), /* amt */ u /* end */)',
            pattern: /colorMix\(\s*\/\* a \*\/\s*rgb\(1, 0, 0\),\s*\/\* b \*\/\s*rgb\(0, 1, 0\),\s*\/\* amt \*\/\s*max\(snoise\(1, 0\.4\), 0\.8\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* a */', '/* b */', '/* amt */', '/* end */'],
            forbidden: /\b(u|v|w|x)\b/,
            verify(call) {
                assert.equal(call.args[2].name, 'max')
                assert.equal(call.args[2].args[0].name, 'snoise')
                assert.deepEqual(call.args[2].args[0].args.map(n => n.value), [1, 0.4])
                assert.equal(call.args[2].args[1].value, 0.8)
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
                        entry.verify(readReturnCall(live, entry.callee, inline))

                        const saved = unparse({ ...compiled, vars: [] })
                        assert.doesNotMatch(saved, entry.forbidden, `${mode} ${scopeName} detached`)
                        entry.verify(readReturnCall(saved, entry.callee, inline))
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
        for (const [callee, expr, slotIndex, expectedDetached, expectedDisagree] of [
            ['map', 'map(u, vec2(0, 1), vec2(1, 2))', 0, 'map(cos(sin(0.4)), vec2(0, 1), vec2(1, 2))', 'map(u, vec2(0, 1), vec2(1, 2))'],
            ['colorMix', 'colorMix(#ffffff, #000000, u)', 2, 'colorMix(#ffffff, #000000, cos(sin(0.4)))', 'colorMix(#ffffff, #000000, u)']
        ]) {
            for (const [inline, mode, wrap] of [
                [false, 'direct', callExpr => callExpr],
                [true, 'inline', callExpr => `{ c: ${callExpr}, other: o }`]
            ]) {
                const source = [
                    'search synth',
                    'let v = 0.4',
                    'let w = sin(v)',
                    'let u = cos(w)',
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap(expr)}`,
                    'render(o0)'
                ].join('\n')
                const compiled = compile(source)
                assert.deepEqual(compiled.diagnostics, [], `${callee} ${mode}`)

                const live = unparse(compiled)
                const edited = readReturnCall(live.replace('v = 0.4', 'v = 0.85'), callee, inline)
                assert.equal(edited.args[slotIndex].args[0].args[0].value, 0.85, `${callee} ${mode} live v`)

                for (const subject of [compiled, stripSources(compiled)]) {
                    const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                    assert.match(keepV, /\bv\b/, `${callee} ${mode} keepV v`)
                    assert.doesNotMatch(keepV, /\b(u|w)\b/, `${callee} ${mode} keepV drops u,w`)

                    const keepW = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'w' || item.name === 'v') })
                    assert.match(keepW, /\bw\b/, `${callee} ${mode} keepW w`)
                    assert.doesNotMatch(keepW, /\bu\b/, `${callee} ${mode} keepW drops u`)

                    const keepU = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'u' || item.name === 'w' || item.name === 'v') })
                    assert.match(keepU, /\bu\b/, `${callee} ${mode} keepU u`)

                    const saved = unparse({ ...subject, vars: [] })
                    assert.doesNotMatch(saved, /\b(u|v|w)\b/, `${callee} ${mode} full detach`)
                    assert.equal(unparse(compile(saved)), saved, `${callee} ${mode} stable`)
                }

                const negZero = compile([
                    'search synth',
                    'let v = -0',
                    'let w = sin(v)',
                    'let u = cos(w)',
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap(expr)}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(negZero.diagnostics, [], `${callee} ${mode} negZero`)
                const negCall = readReturnCall(unparse({ ...negZero, vars: [] }), callee, inline)
                assert.ok(Object.is(negCall.args[slotIndex].args[0].args[0].value, -0), `${callee} ${mode} negZero v`)

                for (const block of [
                    'if (true) {\n  let v = 0.9\n  let w = 0.9\n  RETURN\n}',
                    'maybe(1) {\n  let v = 0.9\n  let w = 0.9\n  RETURN\n}'
                ]) {
                    const shadowed = compile([
                        'search synth',
                        'let v = 0.4',
                        'let w = sin(v)',
                        'let u = cos(w)',
                        'let o = 5',
                        block.replace('RETURN', `return ${wrap(expr)}`),
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(shadowed.diagnostics, [], `${callee} ${mode} shadowed`)
                    assert.ok(unparse({ ...shadowed, vars: [] }).includes(expectedDetached), `${callee} ${mode} shadowed`)
                    const keepShadow = unparse({ ...shadowed, vars: shadowed.vars.filter(item => item.name === 'v' || item.name === 'w') })
                    assert.ok(keepShadow.includes(expectedDetached), `${callee} ${mode} shadowed keep: ${keepShadow}`)

                    const localOnly = compile([
                        'search synth',
                        'let o = 5',
                        `if (true) {\n  let v = 0.4\n  let w = sin(v)\n  let u = cos(w)\n  return ${wrap(expr)}\n}`,
                        'render(o0)'
                    ].join('\n'))
                    assert.deepEqual(localOnly.diagnostics, [], `${callee} ${mode} local`)
                    const localSaved = unparse({ ...localOnly, vars: [] })
                    assert.ok(localSaved.includes(expectedDisagree), `${callee} ${mode} local stays u`)
                    assert.equal(unparse(compile(localSaved)), localSaved, `${callee} ${mode} local stable`)
                }

                const shared = overrideLines => {
                    const program = compile([
                        'search synth',
                        'let v = 0.4',
                        'let w = sin(v)',
                        'let u = cos(w)',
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
                assert.ok(shared([]).includes(expectedDetached), `${callee} ${mode} shared agree`)
                assert.ok(shared(['let v = 0.9', 'let w = sin(v)', 'let u = cos(w)']).includes(expectedDisagree), `${callee} ${mode} shared u-disagree`)
            }
        }
    })

    it('retains multi-input nested signal aliases with partial visibility in map and colorMix', () => {
        for (const [callee, expr, slotIndex, expectedAll, expectedKeepW1, expectedKeepV2] of [
            [
                'map',
                'map(u, vec2(0, 1), vec2(1, 2))',
                0,
                'map(max(sin(0.25), snoise(1, 0.75)), vec2(0, 1), vec2(1, 2))',
                'map(max(w1, snoise(1, 0.75)), vec2(0, 1), vec2(1, 2))',
                'map(max(sin(0.25), snoise(1, v2)), vec2(0, 1), vec2(1, 2))'
            ],
            [
                'colorMix',
                'colorMix(#ffffff, #000000, u)',
                2,
                'colorMix(#ffffff, #000000, max(sin(0.25), snoise(1, 0.75)))',
                'colorMix(#ffffff, #000000, max(w1, snoise(1, 0.75)))',
                'colorMix(#ffffff, #000000, max(sin(0.25), snoise(1, v2)))'
            ]
        ]) {
            for (const [inline, mode, wrap] of [
                [false, 'direct', callExpr => callExpr],
                [true, 'inline', callExpr => `{ c: ${callExpr}, other: o }`]
            ]) {
                const compiled = compile([
                    'search synth',
                    'let v1 = 0.25',
                    'let v2 = 0.75',
                    'let w1 = sin(v1)',
                    'let w2 = snoise(1, v2)',
                    'let u = max(w1, w2)',
                    ...(inline ? ['let o = 5'] : []),
                    `return ${wrap(expr)}`,
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(compiled.diagnostics, [], `${callee} ${mode} multi`)

                const detached = unparse({ ...compiled, vars: [] })
                assert.ok(detached.includes(expectedAll), `${callee} ${mode} multi detach: ${detached}`)
                assert.doesNotMatch(detached, /\b(u|v1|v2|w1|w2)\b/, `${callee} ${mode} multi no refs`)
                const call = readReturnCall(detached, callee, inline)
                assert.equal(call.args[slotIndex].name, 'max')
                assert.equal(call.args[slotIndex].args[0].name, 'sin')
                assert.equal(call.args[slotIndex].args[1].name, 'snoise')
                assert.equal(unparse(compile(detached)), detached, `${callee} ${mode} multi stable`)

                const keepW1 = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v1' || item.name === 'w1') })
                assert.ok(keepW1.includes(expectedKeepW1), `${callee} ${mode} multi keepW1: ${keepW1}`)
                assert.doesNotMatch(keepW1, /\b(u|v2|w2)\b/, `${callee} ${mode} multi keepW1 no u/v2/w2`)

                const keepV2 = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v2') })
                assert.ok(keepV2.includes(expectedKeepV2), `${callee} ${mode} multi keepV2: ${keepV2}`)
                assert.doesNotMatch(keepV2, /\b(u|v1|w1|w2)\b/, `${callee} ${mode} multi keepV2 no u/v1/w1/w2`)
            }
        }
    })

    it('requires matching bindings on tampered plans and preserves depth and shape exclusions', () => {
        const tamperedMap = compile('search synth\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn map(u, vec2(0, 1), vec2(1, 2))\nrender(o0)')
        assert.deepEqual(tamperedMap.diagnostics, [])
        findReturnPlan(tamperedMap).value.args[0]._varRef = 'other'
        assert.match(unparse({ ...tamperedMap, vars: [] }), /map\(u, vec2\(0, 1\), vec2\(1, 2\)\)/)

        const tamperedMix = compile('search synth\nlet v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn colorMix(#ffffff, #000000, u)\nrender(o0)')
        assert.deepEqual(tamperedMix.diagnostics, [])
        findReturnPlan(tamperedMix).value.args[2]._varRef = 'other'
        assert.match(unparse({ ...tamperedMix, vars: [] }), /colorMix\(#ffffff, #000000, u\)/)

        const sparse = compile('search synth\nlet v = 0.4\nlet w = snoise(1, v)\nlet u = cos(w)\nreturn colorMix(#ffffff, #000000, u)\nrender(o0)')
        assert.deepEqual(sparse.diagnostics, [])
        delete findReturnPlan(sparse).value.args[2].args[0].args[1]
        assert.match(unparse({ ...sparse, vars: [] }), /colorMix\(#ffffff, #000000, u\)/)

        const excluded = [
            ['two-layer aliased chain in map direct', 'let v = 0.4\nlet w = sin(v)\nlet t = cos(w)\nlet u = abs(t)\nreturn map(u, vec2(0, 1), vec2(1, 2))', /map\(u, vec2\(0, 1\), vec2\(1, 2\)\)/],
            ['two-layer aliased chain in colorMix inline', 'let v = 0.4\nlet w = sin(v)\nlet t = cos(w)\nlet u = abs(t)\nreturn { c: colorMix(#ffffff, #000000, u) }', /colorMix\(#ffffff, #000000, u\)/],
            ['unaliased deeper call in map alias', 'let v = 0.4\nlet u = cos(sin(v))\nreturn map(u, vec2(0, 1), vec2(1, 2))', /map\(u, vec2\(0, 1\), vec2\(1, 2\)\)/],
            ['unaliased deeper call in colorMix alias', 'let v = 0.4\nlet u = cos(sin(v))\nreturn colorMix(#ffffff, #000000, u)', /colorMix\(#ffffff, #000000, u\)/],
            ['named inner signal in alias', 'let v = 0.4\nlet w = snoise(x: v)\nlet u = cos(w)\nreturn map(u, vec2(0, 1), vec2(1, 2))', /map\(u, vec2\(0, 1\), vec2\(1, 2\)\)/],
            ['non-finite arg in alias', 'let bad = 1 / 0\nlet w = sin(bad)\nlet u = cos(w)\nreturn colorMix(#ffffff, #000000, u)', /colorMix\(#ffffff, #000000, u\)/],
            ['automation inside alias', 'let m = midi(channel: 3)\nlet w = sin(m)\nlet u = cos(w)\nreturn map(u, vec2(0, 1), vec2(1, 2))', /map\(u, vec2\(0, 1\), vec2\(1, 2\)\)/],
            ['named colorMix amount', 'let v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn colorMix(#ffffff, #000000, amount: u)', /amount: u/],
            ['4-arg map direct', 'let v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn map(u, vec2(0, 1), vec2(1, 2), true)', /map\(u, vec2\(0, 1\), vec2\(1, 2\), true\)/],
            ['inline map range deeper alias slot', 'let v = 0.4\nlet w = sin(v)\nlet t = cos(w)\nlet u = cos(t)\nreturn map(0.5, vec2(u, 1), vec2(1, 2))', /map\(0\.5, vec2\(u, 1\), vec2\(1, 2\)\)/],
            ['inline colorMix endpoint deeper alias slot', 'let v = 0.4\nlet w = sin(v)\nlet t = cos(w)\nlet u = cos(t)\nreturn colorMix(rgb(u, 0, 0), #000000, 0.5)', /colorMix\(rgb\(u, 0, 0\), #000000, 0\.5\)/],
            ['nested object colorMix', 'let v = 0.4\nlet w = sin(v)\nlet u = cos(w)\nreturn { outer: { c: colorMix(#ffffff, #000000, u) } }', /colorMix\(#ffffff, #000000, u\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
