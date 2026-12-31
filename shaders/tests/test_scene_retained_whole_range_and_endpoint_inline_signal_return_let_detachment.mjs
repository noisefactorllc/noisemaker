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

describe('inline numeric signals in removed whole ranges and endpoints of retained returns', () => {
    const cases = [
        {
            name: 'map first whole vec2 range with inline sin(v)',
            callee: 'map',
            decls: ['let v = 0.4', 'let w = vec2(0, /* sig */ sin(v))', 'let a = map(0.5, /* whole */ w, vec2(0, 1))'],
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[1].name, 'vec2')
                assert.equal(call.args[1].args[1].name, 'sin')
                assert.equal(call.args[1].args[1].args[0].value, expectedV)
            }
        },
        {
            name: 'map second whole vec2 range with inline snoise(1, v)',
            callee: 'map',
            decls: ['let v = 0.4', 'let w = vec2(/* sig */ snoise(1, v), 2)', 'let a = map(0.5, vec2(0, 1), /* whole */ w)'],
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[2].name, 'vec2')
                assert.equal(call.args[2].args[0].name, 'snoise')
                assert.equal(call.args[2].args[0].args[0].value, 1)
                assert.equal(call.args[2].args[0].args[1].value, expectedV)
            }
        },
        {
            name: 'colorMix first whole rgb endpoint with inline sin(v)',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let w = rgb(1, /* sig */ sin(v), 0)', 'let a = colorMix(/* whole */ w, rgb(0, 1, 0), 0.4)'],
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[0].name, 'rgb')
                assert.equal(call.args[0].args[1].name, 'sin')
                assert.equal(call.args[0].args[1].args[0].value, expectedV)
            }
        },
        {
            name: 'colorMix second whole rgb endpoint with inline snoise(1, v)',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let w = rgb(0, 1, /* sig */ snoise(1, v))', 'let a = colorMix(rgb(1, 0, 0), /* whole */ w, 0.4)'],
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[1].name, 'rgb')
                assert.equal(call.args[1].args[2].name, 'snoise')
                assert.equal(call.args[1].args[2].args[0].value, 1)
                assert.equal(call.args[1].args[2].args[1].value, expectedV)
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
                    assert.equal(saved.split('/* whole */').length, 2, `${mode} ${scopeName} keeps outer comment`)
                    assert.equal(saved.split('/* sig */').length, 2, `${mode} ${scopeName} keeps inner comment`)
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

    it('preserves live edits, signed zero, declaration scope, shadows, and shared uses', () => {
        for (const [callee, wDecl, aDecl, literalExpected, outerIdx, innerIdx] of [
            ['map', 'let w = vec2(0, sin(v))', 'let a = map(0.5, w, vec2(0, 1))', 'let a = map(0.5, vec2(0, sin(0.4)), vec2(0, 1))', 1, 1],
            ['colorMix', 'let w = rgb(1, sin(v), 0)', 'let a = colorMix(w, rgb(0, 1, 0), 0.4)', 'let a = colorMix(rgb(1, sin(0.4), 0), rgb(0, 1, 0), 0.4)', 0, 1]
        ]) {
            for (const [inline, mode, stmt, refPattern] of [
                [false, 'direct', 'return a', /return a\b/],
                [true, 'inline', 'return { c: a }', /c:\s*a\b/]
            ]) {
                const live = compile(`search synth\nlet v = 0.4\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(live.diagnostics, [])
                const edited = readReturnCall(unparse(live).replace('v = 0.4', 'v = 0.7'), callee, inline)
                assert.equal(edited.args[outerIdx].args[innerIdx].args[0].value, 0.7, `${callee} ${mode} live`)

                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['w'] }), /\bw\b/)

                const negZero = compile(`search synth\nlet v = -0\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                const negSaved = unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') })
                assert.ok(Object.is(readReturnCall(negSaved, callee, inline).args[outerIdx].args[innerIdx].args[0].value, -0), `${callee} ${mode} -0`)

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

                const litW = compile(`search synth\n${wDecl.replace('sin(v)', 'sin(0.4)')}\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.ok(unparse({ ...litW, vars: litW.vars.filter(item => item.name === 'a') }).includes(literalExpected), `${callee} ${mode} litW`)

                const editedDecl = compile(`search synth\nlet v = 0.4\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                editedDecl.vars.at(-1).expr.args[outerIdx].name = 'changed'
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

                const conflict = compile([
                    'search synth',
                    'let v = 0.4',
                    wDecl,
                    aDecl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                const slot = inline ? findReturnPlan(conflict).value.properties.c : findReturnPlan(conflict).value
                slot.args[outerIdx].args[innerIdx].args[0].value = 0.9
                assert.match(unparse({ ...conflict, vars: conflict.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })

    it('restores signal components and amounts with a literal sibling', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            for (const [body, expected] of [
                ['let t = cos(0.5)\nlet v = 0.4\nlet w = vec2(0, sin(v))\nlet a = map(t, w, vec2(0, 1))', 'map(cos(0.5), vec2(0, sin(0.4)), vec2(0, 1))'],
                ['let t = cos(0.4)\nlet v = 0.4\nlet w = rgb(1, sin(v), 0)\nlet a = colorMix(w, rgb(0, 1, 0), t)', 'colorMix(rgb(1, sin(0.4), 0), rgb(0, 1, 0), cos(0.4))']
            ]) {
                const p = compile('search synth\n' + body + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                const saved = unparse({ ...p, vars: p.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), saved)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('excludes deeper calls, hex or rgba, automation, keywords, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['deeper inline call in map range', 'let v = 0.4\nlet w = vec2(0, sin(cos(v)))\nlet a = map(0.5, w, vec2(0, 1))'],
                ['deeper inline call in colorMix endpoint', 'let v = 0.4\nlet w = rgb(1, sin(cos(v)), 0)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)'],
                ['hex sibling endpoint', 'let v = 0.4\nlet w = rgb(1, sin(v), 0)\nlet a = colorMix(w, #00ff00, 0.4)'],
                ['rgba whole endpoint', 'let v = 0.4\nlet w = rgba(1, sin(v), 0, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)'],
                ['automation input inside w', 'let m = midi(channel: 2)\nlet w = vec2(0, sin(m))\nlet a = map(0.5, w, vec2(0, 1))'],
                ['keyword snoise inside w', 'let v = 0.4\nlet w = rgb(1, snoise(x: v), 0)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)'],
                ['four-arg colorMix', 'let v = 0.4\nlet w = rgb(1, sin(v), 0)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4, "hsl")'],
                ['non-finite scalar inside w', 'let bad = 1 / 0\nlet w = vec2(0, sin(bad))\nlet a = map(0.5, w, vec2(0, 1))']
            ]
            for (const [label, body] of excluded) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], `${inline ? 'inline' : 'direct'} ${label}`)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(saved, /\bw\b/, `expected exclusion for ${inline ? 'inline' : 'direct'} ${label}, got:\n${saved}`)
            }

            for (const mut of [
                n => { n._varRef = 'other' },
                n => { delete n.args[0].args[1].args[0] },
                n => { n.args[0].args[1].args[0].value = Infinity },
                n => { n.args[0].args[1].args[0]._varRef = 'other' },
                n => { n.args[0]._varRef = 'other' },
                n => { n.args[0].args[1].name = 'cos' },
                n => { n.args[2].value = 0.9 },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet v = 0.4\nlet w = rgb(1, sin(v), 0)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })
})
