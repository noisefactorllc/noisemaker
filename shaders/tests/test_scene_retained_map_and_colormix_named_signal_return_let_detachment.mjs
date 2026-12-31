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

describe('removed named signal in retained map input and colorMix amount declarations', () => {
    const cases = [
        {
            name: 'map input named sin(v)',
            callee: 'map',
            signalIndex: 0,
            decls: ['let v = 0.4', 'let w = sin(v)', 'let a = map(/* sig */ w, vec2(0, 1), vec2(0, 1))'],
            expectedAll: 'map(/* sig */ sin(0.4), vec2(0, 1), vec2(0, 1))',
            expectedKeepV: 'map(/* sig */ sin(v), vec2(0, 1), vec2(0, 1))',
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, expectedV)
            }
        },
        {
            name: 'map input named snoise(1, v)',
            callee: 'map',
            signalIndex: 0,
            decls: ['let v = 0.4', 'let w = snoise(1, v)', 'let a = map(/* sig */ w, vec2(0, 1), vec2(2, 3))'],
            expectedAll: 'map(/* sig */ snoise(1, 0.4), vec2(0, 1), vec2(2, 3))',
            expectedKeepV: 'map(/* sig */ snoise(1, v), vec2(0, 1), vec2(2, 3))',
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 1)
                assert.equal(call.args[0].args[1].value, expectedV)
            }
        },
        {
            name: 'colorMix amount named sin(v)',
            callee: 'colorMix',
            signalIndex: 2,
            decls: ['let v = 0.4', 'let w = sin(v)', 'let a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), /* sig */ w)'],
            expectedAll: 'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), /* sig */ sin(0.4))',
            expectedKeepV: 'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), /* sig */ sin(v))',
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[2].name, 'sin')
                assert.equal(call.args[2].args[0].value, expectedV)
            }
        },
        {
            name: 'colorMix amount named snoise(1, v)',
            callee: 'colorMix',
            signalIndex: 2,
            decls: ['let v = 0.4', 'let w = snoise(1, v)', 'let a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), /* sig */ w)'],
            expectedAll: 'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), /* sig */ snoise(1, 0.4))',
            expectedKeepV: 'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), /* sig */ snoise(1, v))',
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[2].name, 'snoise')
                assert.equal(call.args[2].args[0].value, 1)
                assert.equal(call.args[2].args[1].value, expectedV)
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

    for (const [inline, mode, wrap, refPattern] of [
        [false, 'direct', 'return a', /return a\b/],
        [true, 'inline', 'return { c: a, other: o }', /c:\s*a\b/]
    ]) {
        for (const entry of cases) {
            it(`restores ${entry.name} in retained ${mode} declarations across all scopes`, () => {
                for (const [scopeName, body] of scopes) {
                    const source = [
                        'search synth',
                        ...entry.decls,
                        ...(inline ? ['let o = 5'] : []),
                        body.replace('RETURN', wrap),
                        'render(o0)'
                    ].join('\n')
                    const original = compile(source)
                    assert.deepEqual(original.diagnostics, [], `${mode} ${scopeName}`)

                    const live = unparse(original)
                    assert.match(live, /\bw\b/, `${mode} ${scopeName} live keeps w`)

                    const keepA = inline ? ['a', 'o'] : ['a']
                    const saved = unparse({ ...original, vars: original.vars.filter(item => keepA.includes(item.name)) })
                    assert.match(saved, refPattern, `${mode} ${scopeName} keeps a`)
                    assert.doesNotMatch(saved, /\b(v|w)\b/, `${mode} ${scopeName} drops v,w`)
                    assert.equal(saved.split('/* sig */').length, 2, `${mode} ${scopeName} keeps comment`)
                    entry.verify(readReturnCall(saved, entry.callee, inline))

                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [], `${mode} ${scopeName} reopened`)
                    if (body.includes('maybe(0)')) {
                        assert.equal(findReturnPlan(reopened), null, `${mode} ${scopeName} still skipped`)
                    }
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions, `${mode} ${scopeName} decisions`)
                    assert.equal(unparse(reopened), saved, `${mode} ${scopeName} stable`)

                    const keepVA = inline ? ['v', 'a', 'o'] : ['v', 'a']
                    const partial = unparse({ ...original, vars: original.vars.filter(item => keepVA.includes(item.name)) })
                    assert.doesNotMatch(partial, /\bw\b/, `${mode} ${scopeName} partial drops w`)
                    assert.match(partial, /\bv\b/, `${mode} ${scopeName} partial keeps v`)
                    entry.verify(readReturnCall(partial.replace('v = 0.4', 'v = 0.65'), entry.callee, inline), 0.65)
                    assert.equal(unparse(original), live, `${mode} ${scopeName} unmutated`)
                }
            })
        }
    }

    it('preserves live edits, signed zero, declaration scope, local shadows, and shared uses', () => {
        for (const [callee, decl, literalExpected] of [
            ['map', 'let a = map(w, vec2(0, 1), vec2(0, 1))', 'let a = map(sin(0.4), vec2(0, 1), vec2(0, 1))'],
            ['colorMix', 'let a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), w)', 'let a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), sin(0.4))']
        ]) {
            for (const [inline, mode, stmt, refPattern] of [
                [false, 'direct', 'return a', /return a\b/],
                [true, 'inline', 'return { c: a }', /c:\s*a\b/]
            ]) {
                const live = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\n${decl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(live.diagnostics, [])
                const edited = readReturnCall(unparse(live).replace('v = 0.4', 'v = 0.7'), callee, inline)
                assert.equal(edited.args[callee === 'map' ? 0 : 2].args[0].value, 0.7, `${callee} ${mode} live`)

                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['w'] }), /\bw\b/)

                const negZero = compile(`search synth\nlet v = -0\nlet w = sin(v)\n${decl}\n${stmt}\nrender(o0)`)
                const negSaved = unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') })
                const negCall = readReturnCall(negSaved, callee, inline)
                assert.ok(Object.is(negCall.args[callee === 'map' ? 0 : 2].args[0].value, -0), `${callee} ${mode} -0`)

                const rebound = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\n${decl}\nlet w = cos(0.9)\n${stmt}\nrender(o0)`)
                const reboundSaved = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 0 && i !== 1) })
                assert.ok(reboundSaved.includes(literalExpected), `${callee} ${mode} rebound:\n${reboundSaved}`)
                assert.deepEqual(compile(reboundSaved).diagnostics, [])

                const laterV = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\n${decl}\nlet v = 0.9\n${stmt}\nrender(o0)`)
                const laterVSaved = unparse({ ...laterV, vars: laterV.vars.filter((_, i) => i !== 0 && i !== 1) })
                assert.ok(laterVSaved.includes(literalExpected), `${callee} ${mode} laterV:\n${laterVSaved}`)

                const litW = compile(`search synth\nlet w = sin(0.4)\n${decl}\n${stmt}\nrender(o0)`)
                assert.ok(unparse({ ...litW, vars: litW.vars.filter(item => item.name === 'a') }).includes(literalExpected))

                const editedDecl = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\n${decl}\n${stmt}\nrender(o0)`)
                editedDecl.vars.at(-1).expr.args[callee === 'map' ? 0 : 2].name = 'changed'
                assert.match(unparse({ ...editedDecl, vars: editedDecl.vars.filter(item => item.name === 'a') }), /changed/)

                assert.match(unparse({ ...live, vars: [] }), refPattern)

                const sharedAgree = compile([
                    'search synth',
                    'let v = 0.4',
                    'let w = sin(v)',
                    decl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                const agreeSaved = unparse({ ...sharedAgree, vars: sharedAgree.vars.filter(item => item.name === 'a') })
                assert.ok(agreeSaved.includes(literalExpected), `${callee} ${mode} shared agree:\n${agreeSaved}`)
                assert.match(agreeSaved, refPattern)

                const conflict = compile([
                    'search synth',
                    'let v = 0.4',
                    'let w = sin(v)',
                    decl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                const slot = inline ? findReturnPlan(conflict).value.properties.c : findReturnPlan(conflict).value
                slot.args[callee === 'map' ? 0 : 2].args[0].value = 0.9
                assert.match(unparse({ ...conflict, vars: conflict.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })

    it('restores named signal inputs alongside whole literal or scalar-ref inline bounds or colors', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            for (const [body, expected] of [
                ['let r = vec2(0, 1)\nlet a = map(w, r, vec2(0, 1))', 'map(sin(0.4), vec2(0, 1), vec2(0, 1))'],
                ['let c1 = rgb(1, 0, 0)\nlet a = colorMix(c1, rgb(0, 1, 0), w)', 'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), sin(0.4))'],
                ['let x = 0.8\nlet a = map(w, vec2(x, 1), vec2(0, 1))', 'map(sin(0.4), vec2(0.8, 1), vec2(0, 1))'],
                ['let x = 0.8\nlet a = colorMix(rgb(x, 0, 0), rgb(0, 1, 0), w)', 'colorMix(rgb(0.8, 0, 0), rgb(0, 1, 0), sin(0.4))']
            ]) {
                const compiled = compile('search synth\nlet v = 0.4\nlet w = sin(v)\n' + body + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), saved)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('restores named positional amounts fed by detached signals in inline ranges and endpoints', () => {
        const shape = node => node.type === 'Call' ? [node.name, ...node.args.map(shape)] : node.value ?? node.name
        for (const [callee, expr] of [
            ['map', 'map(u, vec2(0, 1), vec2(1, 2))'],
            ['map', 'map(u, vec2(s, x), vec2(v, t))'],
            ['colorMix', 'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), u)'],
            ['colorMix', 'colorMix(rgb(v, 0, s), rgb(1, t, x), u)']
        ]) {
            for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
                for (const s of ['sin(v)', 'snoise(v, x)']) {
                    for (const u of ['cos(s)', 'max(s, x)', 'max(x, s)', 'max(s, t)', 'max(s, s)',
                        'snoise(s, x)', 'snoise(x, s)', 'snoise(t, s)', 'snoise(s, s)']) {
                        const source = ['search synth', 'let v = 0.4', 'let x = 0.7', 'let s = ' + s, 'let t = cos(x)',
                            'let u = ' + u, 'let a = ' + expr, stmt, 'render(o0)'].join('\n')
                        const original = compile(source)
                        assert.deepEqual(original.diagnostics, [])
                        const live = unparse(original)
                        const saved = unparse({ ...original, vars: original.vars.filter(item => item.name === 'a') })
                        assert.doesNotMatch(saved, /\b(v|x|s|t|u)\b/, saved)
                        assert.deepEqual(shape(readReturnCall(saved, callee, inline)), shape(readReturnCall(live, callee, inline)))
                        assert.equal(unparse(compile(saved)), saved)
                        assert.equal(unparse(original), live)
                    }
                }
            }
        }
    })

    it('keeps captures and comments when a named amount loses only some declarations', () => {
        const source = ['search synth', 'let v = 0.4', 'let x = 0.7', 'let s = sin(/* input */ v)',
            'let u = snoise(x, /* nested */ s)', 'let a = map(/* amount */ u, vec2(0, 1), vec2(1, 2))',
            'return a', 'render(o0)'].join('\n')
        const original = compile(source)
        const partial = unparse({ ...original, vars: original.vars.filter(item => ['v', 'x', 'a'].includes(item.name)) })
        for (const comment of ['/* input */', '/* nested */', '/* amount */']) assert.equal(partial.split(comment).length, 2)
        const edited = readReturnCall(partial.replace('v = 0.4', 'v = 0.9').replace('x = 0.7', 'x = 0.5'), 'map')
        assert.equal(edited.args[0].args[0].value, 0.5)
        assert.equal(edited.args[0].args[1].args[0].value, 0.9)
        const detached = { ...original, vars: original.vars.filter(item => item.name === 'a') }
        assert.match(unparse(detached, {}, { visibleLets: ['u'] }), /\bu\b/)
        findReturnPlan(original).value.args[0].args[1].args[0].value = 0.8
        assert.match(unparse(detached), /\bu\b/)
    })

    it('rejects edits to literals inside the named amount and its signal input', () => {
        for (const [expr, index] of [
            ['map(u, vec2(0, x), vec2(1, 2))', 0],
            ['colorMix(rgb(1, x, 0), rgb(0, 1, 0), u)', 2]
        ]) {
            for (const stmt of ['return a', 'return { c: a }']) {
                for (const nested of [false, true]) {
                    const source = ['search synth', 'let v = -0', 'let x = 0.1', 'let s = snoise(v, 0.25)', 'let u = max(s, 0.5)',
                        'let a = ' + expr, stmt, 'render(o0)'].join('\n')
                    const original = compile(source)
                    assert.deepEqual(original.diagnostics, [])
                    const detached = { ...original, vars: original.vars.filter(item => item.name === 'a') }
                    const value = findReturnPlan(original).value
                    const amount = (value.properties?.c ?? value).args[index]
                    assert.doesNotMatch(unparse(detached), /\bu\b/)
                    const call = nested ? amount.args[0] : amount
                    call.args[1].value = 0.75
                    for (const keep of [[], ['s'], ['u']]) {
                        const vars = original.vars.filter(item => item.name === 'a' || keep.includes(item.name))
                        assert.ok(unparse({ ...original, vars }).includes('let a = ' + expr))
                    }
                }
            }
        }
    })

    it('excludes hex endpoints, deeper nesting, automation, keywords, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['hex endpoint in colorMix', 'let v = 0.4\nlet w = sin(v)\nlet a = colorMix(#ff0000, rgb(0, 1, 0), w)'],
                ['deeper dependent signal alias in map', 'let v = 0.4\nlet s = sin(v)\nlet u = cos(s)\nlet w = cos(u)\nlet a = map(w, vec2(0, 1), vec2(0, 1))'],
                ['deeper dependent signal alias in colorMix', 'let v = 0.4\nlet s = sin(v)\nlet u = cos(s)\nlet w = cos(u)\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), w)'],
                ['nested signal in map', 'let v = 0.4\nlet w = sin(cos(v))\nlet a = map(w, vec2(0, 1), vec2(0, 1))'],
                ['nested signal in colorMix', 'let v = 0.4\nlet w = sin(cos(v))\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), w)'],
                ['automation input in w', 'let m = midi(channel: 3)\nlet w = sin(m)\nlet a = map(w, vec2(0, 1), vec2(0, 1))'],
                ['keyword snoise in w', 'let v = 0.4\nlet w = snoise(x: v)\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), w)'],
                ['non-finite scalar in w', 'let bad = 1 / 0\nlet w = sin(bad)\nlet a = map(w, vec2(0, 1), vec2(0, 1))']
            ]
            for (const [label, body] of excluded) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], `${inline ? 'inline' : 'direct'} ${label}`)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(saved, /\bw\b/, `expected exclusion for ${inline ? 'inline' : 'direct'} ${label}, got:\n${saved}`)
            }

            const tampered = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\nlet a = map(w, vec2(0, 1), vec2(0, 1))\n${stmt}\nrender(o0)`)
            const target = inline ? findReturnPlan(tampered).value.properties.c : findReturnPlan(tampered).value
            target._varRef = 'other'
            assert.match(unparse({ ...tampered, vars: tampered.vars.filter(item => item.name === 'a') }), /\bw\b/)

            for (const mut of [
                n => { delete n.args[2].args[0] },
                n => { n.args[2].args[0].value = Infinity },
                n => { n.args[2]._varRef = 'other' },
                n => { n.args[2].name = 'cos' },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\nlet a = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), w)\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })
})
