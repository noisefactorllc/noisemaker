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

describe('named signal opposite a removed whole literal range or endpoint in retained returns', () => {
    const cases = [
        {
            name: 'map named sin(v) in second inline vec2 opposite first whole literal vec2',
            callee: 'map',
            decls: ['let v = 0.4', 'let s = sin(/* arg */ v)', 'let w = vec2(/* inner */ 0, 2)', 'let a = map(0.5, /* whole */ w, vec2(/* sig */ s, 1))'],
            verify(call, expectedV = 0.4, expectedW1 = 2) {
                assert.equal(call.args[0].value, 0.5)
                assert.equal(call.args[1].name, 'vec2')
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0, expectedW1])
                assert.equal(call.args[2].name, 'vec2')
                assert.equal(call.args[2].args[0].name, 'sin')
                assert.equal(call.args[2].args[0].args[0].value, expectedV)
                assert.equal(call.args[2].args[1].value, 1)
            }
        },
        {
            name: 'map named snoise(1, v) in first inline vec2 opposite second whole literal vec2',
            callee: 'map',
            decls: ['let v = 0.4', 'let s = snoise(1, /* arg */ v)', 'let w = vec2(/* inner */ 0, 2)', 'let a = map(0.5, vec2(0, /* sig */ s), /* whole */ w)'],
            verify(call, expectedV = 0.4, expectedW1 = 2) {
                assert.equal(call.args[0].value, 0.5)
                assert.equal(call.args[1].name, 'vec2')
                assert.equal(call.args[1].args[0].value, 0)
                assert.equal(call.args[1].args[1].name, 'snoise')
                assert.equal(call.args[1].args[1].args[0].value, 1)
                assert.equal(call.args[1].args[1].args[1].value, expectedV)
                assert.equal(call.args[2].name, 'vec2')
                assert.deepEqual(call.args[2].args.map(arg => arg.value), [0, expectedW1])
            }
        },
        {
            name: 'colorMix named sin(v) in second inline rgb opposite first whole literal rgb',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let s = sin(/* arg */ v)', 'let w = rgb(/* inner */ 1, 0.2, 0)', 'let a = colorMix(/* whole */ w, rgb(/* sig */ s, 1, 0), 0.4)'],
            verify(call, expectedV = 0.4, expectedW1 = 0.2) {
                assert.equal(call.args[0].name, 'rgb')
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [1, expectedW1, 0])
                assert.equal(call.args[1].name, 'rgb')
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, expectedV)
                assert.equal(call.args[1].args[1].value, 1)
                assert.equal(call.args[1].args[2].value, 0)
                assert.equal(call.args[2].value, 0.4)
            }
        },
        {
            name: 'colorMix named snoise(1, v) in first inline rgb opposite second whole literal rgb',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let s = snoise(1, /* arg */ v)', 'let w = rgb(/* inner */ 1, 0.2, 0)', 'let a = colorMix(rgb(0, /* sig */ s, 1), /* whole */ w, 0.4)'],
            verify(call, expectedV = 0.4, expectedW1 = 0.2) {
                assert.equal(call.args[0].name, 'rgb')
                assert.equal(call.args[0].args[0].value, 0)
                assert.equal(call.args[0].args[1].name, 'snoise')
                assert.equal(call.args[0].args[1].args[0].value, 1)
                assert.equal(call.args[0].args[1].args[1].value, expectedV)
                assert.equal(call.args[0].args[2].value, 1)
                assert.equal(call.args[1].name, 'rgb')
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [1, expectedW1, 0])
                assert.equal(call.args[2].value, 0.4)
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
                    assert.match(live, /\bs\b/, `${mode} ${scopeName} live keeps s`)

                    const keepA = inline ? ['a', 'o'] : ['a']
                    const saved = unparse({ ...original, vars: original.vars.filter(item => keepA.includes(item.name)) })
                    assert.match(saved, refPattern, `${mode} ${scopeName} keeps a`)
                    assert.doesNotMatch(saved, /\b(v|s|w)\b/, `${mode} ${scopeName} drops v,s,w`)
                    for (const comment of ['/* inner */', '/* arg */', '/* sig */', '/* whole */']) {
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
                    assert.doesNotMatch(partialV, /\b(s|w)\b/, `${mode} ${scopeName} partialV drops s,w`)
                    assert.match(partialV, /\bv\b/, `${mode} ${scopeName} partialV keeps v`)
                    entry.verify(readReturnCall(partialV.replace('v = 0.4', 'v = 0.65'), entry.callee, inline), 0.65)

                    const keepSVA = inline ? ['v', 's', 'a', 'o'] : ['v', 's', 'a']
                    const partialS = unparse({ ...original, vars: original.vars.filter(item => keepSVA.includes(item.name)) })
                    assert.doesNotMatch(partialS, /\bw\b/, `${mode} ${scopeName} partialS drops w`)
                    assert.match(partialS, /\bs\b/, `${mode} ${scopeName} partialS keeps s`)
                    entry.verify(readReturnCall(partialS.replace('v = 0.4', 'v = 0.72'), entry.callee, inline), 0.72)

                    const keepWA = inline ? ['w', 'a', 'o'] : ['w', 'a']
                    const partialW = unparse({ ...original, vars: original.vars.filter(item => keepWA.includes(item.name)) })
                    assert.match(partialW, /\bw\b/, `${mode} ${scopeName} partialW keeps w`)
                    assert.doesNotMatch(partialW, /\b(v|s)\b/, `${mode} ${scopeName} partialW drops v,s`)
                    const editedW = entry.callee === 'map'
                        ? partialW.replace(/2(?=\s*\))/, '3')
                        : partialW.replace('0.2', '0.75')
                    entry.verify(readReturnCall(editedW, entry.callee, inline), 0.4, entry.callee === 'map' ? 3 : 0.75)

                    assert.equal(unparse(original), live, `${mode} ${scopeName} unmutated`)
                }
            })
        }
    }

    it('preserves visibility, live edits, signed zero, scope rebindings, shadows, and shared uses', () => {
        for (const [callee, wDecl, aDecl, expected, wholeIdx, sibIdx] of [
            [
                'map',
                'let w = vec2(0, 2)',
                'let a = map(0.5, w, vec2(s, 1))',
                'let a = map(0.5, vec2(0, 2), vec2(sin(0.4), 1))',
                1,
                2
            ],
            [
                'colorMix',
                'let w = rgb(1, 0.2, 0)',
                'let a = colorMix(w, rgb(s, 1, 0), 0.4)',
                'let a = colorMix(rgb(1, 0.2, 0), rgb(sin(0.4), 1, 0), 0.4)',
                0,
                1
            ]
        ]) {
            for (const [inline, mode, stmt, refPattern] of [
                [false, 'direct', 'return a', /return a\b/],
                [true, 'inline', 'return { c: a }', /c:\s*a\b/]
            ]) {
                const live = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(live.diagnostics, [])
                const edited = readReturnCall(unparse(live).replace('v = 0.4', 'v = 0.7'), callee, inline)
                assert.equal(edited.args[sibIdx].args[0].args[0].value, 0.7, `${callee} ${mode} live`)

                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['w'] }), /\bw\b/)
                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['s'] }), /\bs\b/)
                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['v'] }), /\bv\b/)

                const negZero = compile(`search synth\nlet v = -0\nlet s = sin(v)\n${wDecl.replace('0', '-0')}\n${aDecl}\n${stmt}\nrender(o0)`)
                const negSaved = unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') })
                const negCall = readReturnCall(negSaved, callee, inline)
                assert.ok(Object.is(negCall.args[sibIdx].args[0].args[0].value, -0), `${callee} ${mode} -0 sig`)

                const litSig = compile(`search synth\nlet s = sin(0.4)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.ok(unparse({ ...litSig, vars: litSig.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} litSig`)

                const rebound = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\nlet v = 0.9\nlet s = cos(0.9)\nlet w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}\n${stmt}\nrender(o0)`)
                const reboundSaved = unparse({ ...rebound, vars: rebound.vars.slice(-4) })
                assert.ok(reboundSaved.includes(expected), `${callee} ${mode} rebound:\n${reboundSaved}`)

                const shadow = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\nif (true) {\n  let v = 0.9\n  let s = cos(0.9)\n  let w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}\n  ${stmt}\n}\nrender(o0)`)
                assert.ok(unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shadow`)

                const editedW = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                editedW.vars.at(-1).expr.args[wholeIdx].name = 'changedW'
                assert.match(unparse({ ...editedW, vars: editedW.vars.filter(item => item.name === 'a') }), /changedW/)

                const editedS = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                editedS.vars.at(-1).expr.args[sibIdx].args[0].name = 'changedS'
                assert.match(unparse({ ...editedS, vars: editedS.vars.filter(item => item.name === 'a') }), /changedS/)

                assert.match(unparse({ ...live, vars: [] }), refPattern)

                const sharedAgree = compile([
                    'search synth',
                    'let v = 0.4',
                    'let s = sin(v)',
                    wDecl,
                    aDecl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                const agreeSaved = unparse({ ...sharedAgree, vars: sharedAgree.vars.filter(item => item.name === 'a') })
                assert.ok(agreeSaved.includes(expected), `${callee} ${mode} shared agree:\n${agreeSaved}`)
                assert.match(agreeSaved, refPattern)

                const conflictSig = compile([
                    'search synth',
                    'let v = 0.4',
                    'let s = sin(v)',
                    wDecl,
                    aDecl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                const slotSig = inline ? findReturnPlan(conflictSig).value.properties.c : findReturnPlan(conflictSig).value
                slotSig.args[sibIdx].args[0].args[0].value = 0.9
                assert.match(unparse({ ...conflictSig, vars: conflictSig.vars.filter(item => item.name === 'a') }), /\bw\b/)

                const conflictWhole = compile([
                    'search synth',
                    'let v = 0.4',
                    'let s = sin(v)',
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

    it('restores a named scalar amount alongside the named signal', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            for (const [name, body] of [
                ['map', 'let v = 0.4\nlet u = 0.5\nlet s = sin(v)\nlet w = vec2(0, 2)\nlet a = map(u, w, vec2(s, 1))'],
                ['colorMix', 'let v = 0.4\nlet u = 0.4\nlet s = sin(v)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(s, 1, 0), u)']
            ]) {
                const p = compile('search synth\n' + body + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                const saved = unparse({ ...p, vars: p.vars.filter(item => item.name === 'a') })
                const args = readReturnCall(saved, name, inline).args
                assert.equal(args[name === 'map' ? 0 : 2].value, name === 'map' ? 0.5 : 0.4)
                const signal = args[name === 'map' ? 2 : 1].args[0]
                assert.equal(signal.name, 'sin')
                assert.equal(signal.args[0].value, 0.4)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('restores scalar components in the whole operand alongside the named signal', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            for (const [name, body] of [
                ['map', 'let v = 0.4\nlet x = 2\nlet s = sin(v)\nlet w = vec2(0, x)\nlet a = map(0.5, w, vec2(s, 1))'],
                ['colorMix', 'let v = 0.4\nlet x = 0.2\nlet s = sin(v)\nlet w = rgb(1, x, 0)\nlet a = colorMix(w, rgb(s, 1, 0), 0.4)']
            ]) {
                const p = compile('search synth\n' + body + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                const saved = unparse({ ...p, vars: p.vars.filter(item => item.name === 'a') })
                const args = readReturnCall(saved, name, inline).args
                assert.equal(args[name === 'map' ? 0 : 2].value, name === 'map' ? 0.5 : 0.4)
                const whole = args[name === 'map' ? 1 : 0]
                assert.deepEqual(whole.args.map(arg => arg.value), name === 'map' ? [0, 2] : [1, 0.2, 0])
                const signal = args[name === 'map' ? 2 : 1].args[0]
                assert.equal(signal.name, 'sin')
                assert.equal(signal.args[0].value, 0.4)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('restores independent components alongside a literal whole operand', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            for (const [body, expected] of [
                ['let v = 0.4\nlet w = vec2(0, 2)\nlet a = map(0.5, w, vec2(sin(v), cos(v)))', 'map(0.5, vec2(0, 2), vec2(sin(0.4), cos(0.4)))'],
                ['let v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(sin(v), cos(v), 0), 0.4)', 'colorMix(rgb(1, 0.2, 0), rgb(sin(0.4), cos(0.4), 0), 0.4)']
            ]) {
                const p = compile('search synth\n' + body + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                const saved = unparse({ ...p, vars: p.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), saved)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('excludes deeper calls, nonliteral operands, automation, keywords, direct calls, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['deeper nested signal in map sibling', 'let v = 0.4\nlet s = sin(cos(v))\nlet w = vec2(0, 2)\nlet a = map(0.5, w, vec2(s, 1))'],
                ['deeper chained signal in colorMix sibling', 'let v = 0.4\nlet u = sin(v)\nlet s = cos(u)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(s, 1, 0), 0.4)'],
                ['nested named signal inside map whole range', 'let v = 0.4\nlet s = sin(v)\nlet t = cos(sin(v))\nlet w = vec2(0, t)\nlet a = map(0.5, w, vec2(s, 1))'],
                ['nested signal map input', 'let v = 0.4\nlet s = sin(v)\nlet w = vec2(0, 2)\nlet a = map(sin(cos(v)), w, vec2(s, 1))'],
                ['nested signal colorMix amount', 'let v = 0.4\nlet s = sin(v)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(s, 1, 0), sin(cos(v)))'],
                ['rgba whole endpoint', 'let v = 0.4\nlet s = sin(v)\nlet w = rgba(1, 0.2, 0, 1)\nlet a = colorMix(w, rgb(s, 1, 0), 0.4)'],
                ['rgba sibling endpoint', 'let v = 0.4\nlet s = sin(v)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgba(s, 1, 0, 1), 0.4)'],
                ['automation in named signal', 'let m = midi(channel: 1)\nlet s = sin(m)\nlet w = vec2(0, 2)\nlet a = map(0.5, w, vec2(s, 1))'],
                ['keyword snoise in named signal', 'let v = 0.4\nlet s = snoise(x: v)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(s, 1, 0), 0.4)'],
                ['four-arg colorMix', 'let v = 0.4\nlet s = sin(v)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(s, 1, 0), 0.4, "hsl")'],
                ['non-finite scalar in named signal', 'let bad = 1 / 0\nlet s = sin(bad)\nlet w = vec2(0, 2)\nlet a = map(0.5, w, vec2(s, 1))']
            ]
            for (const [label, body] of excluded) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], `${inline ? 'inline' : 'direct'} ${label}`)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(saved, /\bw\b/, `expected exclusion for ${inline ? 'inline' : 'direct'} ${label}, got:\n${saved}`)
            }

            for (const mut of [
                n => { n._varRef = 'other' },
                n => { delete n.args[1].args[0].args[0] },
                n => { n.args[1].args[0].args[0].value = Infinity },
                n => { n.args[1].args[0].args[0]._varRef = 'other' },
                n => { n.args[1].args[0]._varRef = 'other' },
                n => { n.args[1].args[0].name = 'cos' },
                n => { n.args[1]._varRef = 'other' },
                n => { n.args[1].args[1].value = 9 },
                n => { n.args[0]._varRef = 'other' },
                n => { n.args[0].args[1].value = 0.9 },
                n => { n.args[2].value = 0.9 },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(s, 1, 0), 0.4)\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }

            const tamperedLit = compile(`search synth\nlet v = 0.4\nlet s = snoise(1, v)\nlet w = vec2(0, 2)\nlet a = map(0.5, w, vec2(s, 1))\n${stmt}\nrender(o0)`)
            const tamperedNode = inline ? findReturnPlan(tamperedLit).value.properties.c : findReturnPlan(tamperedLit).value
            tamperedNode.args[2].args[0].args[0].value = 9
            assert.match(unparse({ ...tamperedLit, vars: tamperedLit.vars.filter(item => item.name === 'a') }), /\bw\b/)
        }
    })
})
