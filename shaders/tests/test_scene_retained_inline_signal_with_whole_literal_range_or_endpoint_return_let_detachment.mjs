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

describe('inline signal inputs or amounts with removed whole literal ranges or endpoints in retained returns', () => {
    const cases = [
        {
            name: 'map inline sin(v) input with first whole literal vec2 range',
            callee: 'map',
            decls: ['let v = 0.4', 'let w = vec2(/* inner */ 0, 2)', 'let a = map(sin(/* sig */ v), /* whole */ w, vec2(0, 1))'],
            verify(call, expectedV = 0.4, expectedW1 = 2) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, expectedV)
                assert.equal(call.args[1].name, 'vec2')
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0, expectedW1])
            }
        },
        {
            name: 'map inline snoise(1, v) input with second whole literal vec2 range',
            callee: 'map',
            decls: ['let v = 0.4', 'let w = vec2(/* inner */ 0, 2)', 'let a = map(snoise(1, /* sig */ v), vec2(0, 1), /* whole */ w)'],
            verify(call, expectedV = 0.4, expectedW1 = 2) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 1)
                assert.equal(call.args[0].args[1].value, expectedV)
                assert.equal(call.args[2].name, 'vec2')
                assert.deepEqual(call.args[2].args.map(arg => arg.value), [0, expectedW1])
            }
        },
        {
            name: 'colorMix inline sin(v) amount with first whole literal rgb endpoint',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let w = rgb(/* inner */ 1, 0.2, 0)', 'let a = colorMix(/* whole */ w, rgb(0, 1, 0), sin(/* sig */ v))'],
            verify(call, expectedV = 0.4, expectedW1 = 0.2) {
                assert.equal(call.args[0].name, 'rgb')
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [1, expectedW1, 0])
                assert.equal(call.args[2].name, 'sin')
                assert.equal(call.args[2].args[0].value, expectedV)
            }
        },
        {
            name: 'colorMix inline snoise(1, v) amount with second whole literal rgb endpoint',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let w = rgb(/* inner */ 1, 0.2, 0)', 'let a = colorMix(rgb(0, 1, 0), /* whole */ w, snoise(1, /* sig */ v))'],
            verify(call, expectedV = 0.4, expectedW1 = 0.2) {
                assert.equal(call.args[1].name, 'rgb')
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [1, expectedW1, 0])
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
                    for (const comment of ['/* inner */', '/* sig */', '/* whole */']) {
                        assert.equal(saved.split(comment).length, 2, `${mode} ${scopeName} keeps ${comment}`)
                    }
                    entry.verify(readReturnCall(saved, entry.callee, inline))

                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [], `${mode} ${scopeName} reopened`)
                    if (body.includes('maybe(0)')) {
                        assert.equal(findReturnPlan(reopened), null, `${mode} ${scopeName} still skipped`)
                    }
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions, `${mode} ${scopeName} decisions`)
                    assert.equal(unparse(reopened), saved, `${mode} ${scopeName} stable`)

                    const keepVA = inline ? ['v', 'a', 'o'] : ['v', 'a']
                    const partialV = unparse({ ...original, vars: original.vars.filter(item => keepVA.includes(item.name)) })
                    assert.doesNotMatch(partialV, /\bw\b/, `${mode} ${scopeName} partialV drops w`)
                    assert.match(partialV, /\bv\b/, `${mode} ${scopeName} partialV keeps v`)
                    entry.verify(readReturnCall(partialV.replace('v = 0.4', 'v = 0.65'), entry.callee, inline), 0.65)

                    const keepWA = inline ? ['w', 'a', 'o'] : ['w', 'a']
                    const partialW = unparse({ ...original, vars: original.vars.filter(item => keepWA.includes(item.name)) })
                    assert.match(partialW, /\bw\b/, `${mode} ${scopeName} partialW keeps w`)
                    assert.doesNotMatch(partialW, /\bv\b/, `${mode} ${scopeName} partialW drops v`)
                    const editedW = entry.callee === 'map'
                        ? partialW.replace(/2(?=\s*\))/, '3')
                        : partialW.replace('0.2', '0.75')
                    entry.verify(readReturnCall(editedW, entry.callee, inline), 0.4, entry.callee === 'map' ? 3 : 0.75)

                    assert.equal(unparse(original), live, `${mode} ${scopeName} unmutated`)
                }
            })
        }
    }

    it('restores a numeric sibling with an inline input and a whole literal operand', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            for (const [expr, expected] of [
                ['vec2(0, 2)\nlet a = map(sin(v), w, vec2(x, 1))', 'map(sin(0.4), vec2(0, 2), vec2(0.2, 1))'],
                ['rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(x, 1, 0), sin(v))', 'colorMix(rgb(1, 0.2, 0), rgb(0.2, 1, 0), sin(0.4))']
            ]) {
                const p = compile('search synth\nlet v = 0.4\nlet x = 0.2\nlet w = ' + expr + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                const saved = unparse({ ...p, vars: p.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), saved)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('preserves paired whole args, live edits, signed zero, declaration scope, shadows, and shared uses', () => {
        for (const [callee, wDecl, aDecl, pairedDecl, literalExpected, pairedExpected, sigIdx, wholeIdx] of [
            [
                'map',
                'let w = vec2(0, 2)',
                'let a = map(sin(v), w, vec2(0, 1))',
                'let a = map(sin(v), w, w)',
                'let a = map(sin(0.4), vec2(0, 2), vec2(0, 1))',
                'let a = map(sin(0.4), vec2(0, 2), vec2(0, 2))',
                0,
                1
            ],
            [
                'colorMix',
                'let w = rgb(1, 0.2, 0)',
                'let a = colorMix(w, rgb(0, 1, 0), sin(v))',
                'let a = colorMix(w, w, sin(v))',
                'let a = colorMix(rgb(1, 0.2, 0), rgb(0, 1, 0), sin(0.4))',
                'let a = colorMix(rgb(1, 0.2, 0), rgb(1, 0.2, 0), sin(0.4))',
                2,
                0
            ]
        ]) {
            for (const [inline, mode, stmt, refPattern] of [
                [false, 'direct', 'return a', /return a\b/],
                [true, 'inline', 'return { c: a }', /c:\s*a\b/]
            ]) {
                const paired = compile(`search synth\nlet v = 0.4\n${wDecl}\n${pairedDecl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(paired.diagnostics, [])
                assert.ok(unparse({ ...paired, vars: paired.vars.filter(item => item.name === 'a') }).includes(pairedExpected), `${callee} ${mode} paired`)

                const live = compile(`search synth\nlet v = 0.4\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(live.diagnostics, [])
                const edited = readReturnCall(unparse(live).replace('v = 0.4', 'v = 0.7'), callee, inline)
                assert.equal(edited.args[sigIdx].args[0].value, 0.7, `${callee} ${mode} live`)

                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['w'] }), /\bw\b/)
                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['v'] }), /\bv\b/)

                const negZero = compile(`search synth\nlet v = -0\n${wDecl.replace('0', '-0')}\n${aDecl}\n${stmt}\nrender(o0)`)
                const negSaved = unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') })
                const negCall = readReturnCall(negSaved, callee, inline)
                assert.ok(Object.is(negCall.args[sigIdx].args[0].value, -0), `${callee} ${mode} -0 sig`)

                const rebound = compile(`search synth\nlet v = 0.4\n${wDecl}\n${aDecl}\nlet w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}\n${stmt}\nrender(o0)`)
                const reboundSaved = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 0 && i !== 1) })
                assert.ok(reboundSaved.includes(literalExpected), `${callee} ${mode} rebound:\n${reboundSaved}`)

                const laterV = compile(`search synth\nlet v = 0.4\n${wDecl}\n${aDecl}\nlet v = 0.9\n${stmt}\nrender(o0)`)
                const laterVSaved = unparse({ ...laterV, vars: laterV.vars.filter((_, i) => i !== 0 && i !== 1) })
                assert.ok(laterVSaved.includes(literalExpected), `${callee} ${mode} laterV:\n${laterVSaved}`)

                const shadowW = compile(`search synth\nlet v = 0.4\n${wDecl}\n${aDecl}\nif (true) {\n  let w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}\n  ${stmt}\n}\nrender(o0)`)
                assert.ok(unparse({ ...shadowW, vars: shadowW.vars.filter(item => item.name === 'a') }).includes(literalExpected), `${callee} ${mode} shadowW`)

                const shadowV = compile(`search synth\nlet v = 0.4\n${wDecl}\n${aDecl}\nif (true) {\n  let v = 0.9\n  ${stmt}\n}\nrender(o0)`)
                assert.ok(unparse({ ...shadowV, vars: shadowV.vars.filter(item => item.name === 'a') }).includes(literalExpected), `${callee} ${mode} shadowV`)

                const litSig = compile(`search synth\n${wDecl}\n${aDecl.replace('sin(v)', 'sin(0.4)')}\n${stmt}\nrender(o0)`)
                assert.ok(unparse({ ...litSig, vars: litSig.vars.filter(item => item.name === 'a') }).includes(literalExpected), `${callee} ${mode} litSig`)

                const editedDecl = compile(`search synth\nlet v = 0.4\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                editedDecl.vars.at(-1).expr.args[wholeIdx].name = 'changed'
                assert.match(unparse({ ...editedDecl, vars: editedDecl.vars.filter(item => item.name === 'a') }), /changed/)

                assert.match(unparse({ ...live, vars: [] }), refPattern)

                const sharedAgree = compile([
                    'search synth',
                    'let v = 0.4',
                    wDecl,
                    aDecl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                const agreeSaved = unparse({ ...sharedAgree, vars: sharedAgree.vars.filter(item => item.name === 'a') })
                assert.ok(agreeSaved.includes(literalExpected), `${callee} ${mode} shared agree:\n${agreeSaved}`)
                assert.match(agreeSaved, refPattern)

                const conflictSig = compile([
                    'search synth',
                    'let v = 0.4',
                    wDecl,
                    aDecl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                const slotSig = inline ? findReturnPlan(conflictSig).value.properties.c : findReturnPlan(conflictSig).value
                slotSig.args[sigIdx].args[0].value = 0.9
                assert.match(unparse({ ...conflictSig, vars: conflictSig.vars.filter(item => item.name === 'a') }), /\bw\b/)

                const conflictWhole = compile([
                    'search synth',
                    'let v = 0.4',
                    wDecl,
                    aDecl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                const slotWhole = inline ? findReturnPlan(conflictWhole).value.properties.c : findReturnPlan(conflictWhole).value
                slotWhole.args[wholeIdx].args[1].value = 9
                assert.match(unparse({ ...conflictWhole, vars: conflictWhole.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })

    it('restores signal components and amounts with a literal sibling', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            for (const [body, expected] of [
                ['let v = 0.4\nlet x = 2\nlet w = vec2(0, sin(x))\nlet a = map(sin(v), w, vec2(0, 1))', 'map(sin(0.4), vec2(0, sin(2)), vec2(0, 1))'],
                ['let v = 0.4\nlet x = 0.2\nlet w = rgb(1, sin(x), 0)\nlet a = colorMix(w, rgb(0, 1, 0), sin(v))', 'colorMix(rgb(1, sin(0.2), 0), rgb(0, 1, 0), sin(0.4))'],
                ['let v = 0.4\nlet s = cos(v)\nlet w = vec2(0, s)\nlet a = map(sin(v), w, vec2(0, 1))', 'map(sin(0.4), vec2(0, cos(0.4)), vec2(0, 1))']
            ]) {
                const p = compile('search synth\n' + body + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                const saved = unparse({ ...p, vars: p.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), saved)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('restores a named map input that uses a simple signal argument', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            const body = 'let v = 0.4\nlet u = sin(v)\nlet s = cos(u)\nlet w = vec2(0, 2)\nlet a = map(s, w, vec2(0, 1))'
            const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [])
            const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
            assert.ok(saved.includes('let a = map(cos(sin(0.4)), vec2(0, 2), vec2(0, 1))'), saved)
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.equal(unparse(reopened), saved)
        }
    })

    it('excludes nested signals, hex or rgba, automation, keywords, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['nested inline signal inside map sibling range', 'let v = 0.4\nlet w = vec2(0, 2)\nlet a = map(sin(v), w, vec2(0, sin(cos(v))))'],
                ['nested inline signal in map input', 'let v = 0.4\nlet w = vec2(0, 2)\nlet a = map(sin(cos(v)), w, vec2(0, 1))'],
                ['nested inline signal in colorMix amount', 'let v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(0, 1, 0), sin(cos(v)))'],
                ['deeper named signal chain as map input', 'let v = 0.4\nlet t = sin(v)\nlet u = sin(t)\nlet s = cos(u)\nlet w = vec2(0, 2)\nlet a = map(s, w, vec2(0, 1))'],
                ['hex sibling endpoint', 'let v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, #00ff00, sin(v))'],
                ['rgba whole endpoint', 'let v = 0.4\nlet w = rgba(1, 0.2, 0, 1)\nlet a = colorMix(w, rgb(0, 1, 0), sin(v))'],
                ['rgba sibling endpoint', 'let v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgba(0, 1, 0, 1), sin(v))'],
                ['hsl sibling endpoint', 'let v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, hsl(0, 1, 1), sin(v))'],
                ['automation input in map signal', 'let m = midi(channel: 2)\nlet w = vec2(0, 2)\nlet a = map(sin(m), w, vec2(0, 1))'],
                ['keyword snoise in colorMix amount', 'let v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(0, 1, 0), snoise(x: v))'],
                ['four-arg colorMix', 'let v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(0, 1, 0), sin(v), "hsl")'],
                ['non-finite scalar in map signal', 'let bad = 1 / 0\nlet w = vec2(0, 2)\nlet a = map(sin(bad), w, vec2(0, 1))']
            ]
            for (const [label, body] of excluded) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], `${inline ? 'inline' : 'direct'} ${label}`)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(saved, /\bw\b/, `expected exclusion for ${inline ? 'inline' : 'direct'} ${label}, got:\n${saved}`)
            }

            for (const mut of [
                n => { n._varRef = 'other' },
                n => { delete n.args[2].args[0] },
                n => { n.args[2].args[0].value = Infinity },
                n => { n.args[2].args[0]._varRef = 'other' },
                n => { n.args[2]._varRef = 'other' },
                n => { n.args[2].name = 'cos' },
                n => { n.args[0]._varRef = 'other' },
                n => { n.args[0].args[1].value = 0.9 },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(0, 1, 0), sin(v))\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }

            const tamperedLit = compile(`search synth\nlet v = 0.4\nlet w = vec2(0, 2)\nlet a = map(snoise(1, v), w, vec2(0, 1))\n${stmt}\nrender(o0)`)
            const tamperedNode = inline ? findReturnPlan(tamperedLit).value.properties.c : findReturnPlan(tamperedLit).value
            tamperedNode.args[0].args[0].value = 9
            assert.match(unparse({ ...tamperedLit, vars: tamperedLit.vars.filter(item => item.name === 'a') }), /\bw\b/)
        }
    })
})
