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

describe('numeric signal inputs and signal siblings opposite removed literal ranges and endpoints', () => {
    const cases = [
        {
            name: 'map named sin(v) input with named cos(u) sibling opposite first whole literal vec2',
            callee: 'map',
            decls: ['let v = 0.4', 'let u = 0.6', 'let s = sin(/* arg1 */ v)', 'let t = cos(/* arg2 */ u)', 'let w = vec2(/* inner */ 0, 2)', 'let a = map(/* amt */ s, /* whole */ w, vec2(/* sib */ t, 1))'],
            verify(call, expectedV = 0.4, expectedU = 0.6, expectedW1 = 2) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, expectedV)
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0, expectedW1])
                assert.equal(call.args[2].args[0].name, 'cos')
                assert.equal(call.args[2].args[0].args[0].value, expectedU)
                assert.equal(call.args[2].args[1].value, 1)
            }
        },
        {
            name: 'map named snoise(1, v) input with inline cos(u) sibling opposite second whole literal vec2',
            callee: 'map',
            decls: ['let v = 0.4', 'let u = 0.6', 'let s = snoise(1, /* arg1 */ v)', 'let w = vec2(/* inner */ 0, 2)', 'let a = map(/* amt */ s, vec2(0, cos(/* arg2 */ u)), /* whole */ w)'],
            verify(call, expectedV = 0.4, expectedU = 0.6, expectedW1 = 2) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 1)
                assert.equal(call.args[0].args[1].value, expectedV)
                assert.equal(call.args[1].args[0].value, 0)
                assert.equal(call.args[1].args[1].name, 'cos')
                assert.equal(call.args[1].args[1].args[0].value, expectedU)
                assert.deepEqual(call.args[2].args.map(arg => arg.value), [0, expectedW1])
            }
        },
        {
            name: 'map inline sin(v) input with named snoise(1, u) sibling opposite first whole literal vec2',
            callee: 'map',
            decls: ['let v = 0.4', 'let u = 0.6', 'let t = snoise(1, /* arg2 */ u)', 'let w = vec2(/* inner */ 0, 2)', 'let a = map(sin(/* arg1 */ v), /* whole */ w, vec2(/* sib */ t, 1))'],
            verify(call, expectedV = 0.4, expectedU = 0.6, expectedW1 = 2) {
                assert.equal(call.args[0].name, 'sin')
                assert.equal(call.args[0].args[0].value, expectedV)
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0, expectedW1])
                assert.equal(call.args[2].args[0].name, 'snoise')
                assert.equal(call.args[2].args[0].args[0].value, 1)
                assert.equal(call.args[2].args[0].args[1].value, expectedU)
                assert.equal(call.args[2].args[1].value, 1)
            }
        },
        {
            name: 'map inline snoise(1, v) input with inline cos(u) sibling opposite second whole literal vec2',
            callee: 'map',
            decls: ['let v = 0.4', 'let u = 0.6', 'let w = vec2(/* inner */ 0, 2)', 'let a = map(snoise(1, /* arg1 */ v), vec2(0, cos(/* arg2 */ u)), /* whole */ w)'],
            verify(call, expectedV = 0.4, expectedU = 0.6, expectedW1 = 2) {
                assert.equal(call.args[0].name, 'snoise')
                assert.equal(call.args[0].args[0].value, 1)
                assert.equal(call.args[0].args[1].value, expectedV)
                assert.equal(call.args[1].args[0].value, 0)
                assert.equal(call.args[1].args[1].name, 'cos')
                assert.equal(call.args[1].args[1].args[0].value, expectedU)
                assert.deepEqual(call.args[2].args.map(arg => arg.value), [0, expectedW1])
            }
        },
        {
            name: 'colorMix named sin(v) amount with named cos(u) sibling opposite first whole literal rgb',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let u = 0.6', 'let s = sin(/* arg1 */ v)', 'let t = cos(/* arg2 */ u)', 'let w = rgb(/* inner */ 1, 0.2, 0)', 'let a = colorMix(/* whole */ w, rgb(/* sib */ t, 1, 0), /* amt */ s)'],
            verify(call, expectedV = 0.4, expectedU = 0.6, expectedW1 = 0.2) {
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [1, expectedW1, 0])
                assert.equal(call.args[1].args[0].name, 'cos')
                assert.equal(call.args[1].args[0].args[0].value, expectedU)
                assert.equal(call.args[1].args[1].value, 1)
                assert.equal(call.args[1].args[2].value, 0)
                assert.equal(call.args[2].name, 'sin')
                assert.equal(call.args[2].args[0].value, expectedV)
            }
        },
        {
            name: 'colorMix named snoise(1, v) amount with inline cos(u) sibling opposite second whole literal rgb',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let u = 0.6', 'let s = snoise(1, /* arg1 */ v)', 'let w = rgb(/* inner */ 1, 0.2, 0)', 'let a = colorMix(rgb(0, cos(/* arg2 */ u), 1), /* whole */ w, /* amt */ s)'],
            verify(call, expectedV = 0.4, expectedU = 0.6, expectedW1 = 0.2) {
                assert.equal(call.args[0].args[0].value, 0)
                assert.equal(call.args[0].args[1].name, 'cos')
                assert.equal(call.args[0].args[1].args[0].value, expectedU)
                assert.equal(call.args[0].args[2].value, 1)
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [1, expectedW1, 0])
                assert.equal(call.args[2].name, 'snoise')
                assert.equal(call.args[2].args[0].value, 1)
                assert.equal(call.args[2].args[1].value, expectedV)
            }
        },
        {
            name: 'colorMix inline sin(v) amount with named snoise(1, u) sibling opposite first whole literal rgb',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let u = 0.6', 'let t = snoise(1, /* arg2 */ u)', 'let w = rgb(/* inner */ 1, 0.2, 0)', 'let a = colorMix(/* whole */ w, rgb(/* sib */ t, 1, 0), sin(/* arg1 */ v))'],
            verify(call, expectedV = 0.4, expectedU = 0.6, expectedW1 = 0.2) {
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [1, expectedW1, 0])
                assert.equal(call.args[1].args[0].name, 'snoise')
                assert.equal(call.args[1].args[0].args[0].value, 1)
                assert.equal(call.args[1].args[0].args[1].value, expectedU)
                assert.equal(call.args[1].args[1].value, 1)
                assert.equal(call.args[1].args[2].value, 0)
                assert.equal(call.args[2].name, 'sin')
                assert.equal(call.args[2].args[0].value, expectedV)
            }
        },
        {
            name: 'colorMix inline snoise(1, v) amount with inline cos(u) sibling opposite second whole literal rgb',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let u = 0.6', 'let w = rgb(/* inner */ 1, 0.2, 0)', 'let a = colorMix(rgb(0, cos(/* arg2 */ u), 1), /* whole */ w, snoise(1, /* arg1 */ v))'],
            verify(call, expectedV = 0.4, expectedU = 0.6, expectedW1 = 0.2) {
                assert.equal(call.args[0].args[0].value, 0)
                assert.equal(call.args[0].args[1].name, 'cos')
                assert.equal(call.args[0].args[1].args[0].value, expectedU)
                assert.equal(call.args[0].args[2].value, 1)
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
                    assert.doesNotMatch(saved, /\b(v|u|s|t|w)\b/, `${mode} ${scopeName} drops v,u,s,t,w`)
                    for (const comment of ['/* inner */', '/* arg1 */', '/* arg2 */', '/* whole */']) {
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
                    assert.doesNotMatch(partialV, /\b(u|s|t|w)\b/, `${mode} ${scopeName} partialV drops u,s,t,w`)
                    assert.match(partialV, /\bv\b/, `${mode} ${scopeName} partialV keeps v`)
                    entry.verify(readReturnCall(partialV.replace('v = 0.4', 'v = 0.75'), entry.callee, inline), 0.75)

                    const keepWA = inline ? ['w', 'a', 'o'] : ['w', 'a']
                    const partialW = unparse({ ...original, vars: original.vars.filter(item => keepWA.includes(item.name)) })
                    assert.match(partialW, /\bw\b/, `${mode} ${scopeName} partialW keeps w`)
                    assert.doesNotMatch(partialW, /\b(v|u|s|t)\b/, `${mode} ${scopeName} partialW drops v,u,s,t`)
                    const editedW = entry.callee === 'map'
                        ? partialW.replace(/2(?=\s*\))/, '3')
                        : partialW.replace('0.2', '0.75')
                    entry.verify(readReturnCall(editedW, entry.callee, inline), 0.4, 0.6, entry.callee === 'map' ? 3 : 0.75)

                    assert.equal(unparse(original), live, `${mode} ${scopeName} unmutated`)
                }
            })
        }
    }

    it('preserves shared signal reuse, visibility, live edits, signed zero, scope rebindings, shadows, and shared uses', () => {
        for (const [callee, wDecl, aDecl, expected, sigIdx, wholeIdx, sibIdx] of [
            [
                'map',
                'let w = vec2(0, 2)',
                'let a = map(s, w, vec2(s, 1))',
                'let a = map(sin(0.4), vec2(0, 2), vec2(sin(0.4), 1))',
                0,
                1,
                2
            ],
            [
                'colorMix',
                'let w = rgb(1, 0.2, 0)',
                'let a = colorMix(w, rgb(s, 1, 0), s)',
                'let a = colorMix(rgb(1, 0.2, 0), rgb(sin(0.4), 1, 0), sin(0.4))',
                2,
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
                assert.ok(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} same-s`)

                const edited = readReturnCall(unparse(live).replace('v = 0.4', 'v = 0.7'), callee, inline)
                assert.equal(edited.args[sigIdx].args[0].value, 0.7, `${callee} ${mode} live sig`)
                assert.equal(edited.args[sibIdx].args[0].args[0].value, 0.7, `${callee} ${mode} live sib`)

                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['w'] }), /\bw\b/)
                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['s'] }), /\bs\b/)
                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['v'] }), /\bv\b/)

                const negZero = compile(`search synth\nlet v = -0\nlet s = sin(v)\n${wDecl.replace('0', '-0')}\n${aDecl}\n${stmt}\nrender(o0)`)
                const negCall = readReturnCall(unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') }), callee, inline)
                assert.ok(Object.is(negCall.args[sigIdx].args[0].value, -0), `${callee} ${mode} -0 sig`)
                assert.ok(Object.is(negCall.args[sibIdx].args[0].args[0].value, -0), `${callee} ${mode} -0 sib`)

                const rebound = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\nlet v = 0.9\nlet s = cos(0.9)\nlet w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}\n${stmt}\nrender(o0)`)
                assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-4) }).includes(expected), `${callee} ${mode} rebound`)

                const shadow = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\nif (true) {\n  let v = 0.9\n  let s = cos(0.9)\n  let w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}\n  ${stmt}\n}\nrender(o0)`)
                assert.ok(unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shadow`)

                const editedW = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                editedW.vars.at(-1).expr.args[wholeIdx].name = 'changedW'
                assert.match(unparse({ ...editedW, vars: editedW.vars.filter(item => item.name === 'a') }), /changedW/)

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
                assert.ok(unparse({ ...sharedAgree, vars: sharedAgree.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shared agree`)

                const conflictSib = compile([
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
                const slotSib = inline ? findReturnPlan(conflictSib).value.properties.c : findReturnPlan(conflictSib).value
                slotSib.args[sibIdx].args[0].args[0].value = 0.9
                assert.match(unparse({ ...conflictSib, vars: conflictSib.vars.filter(item => item.name === 'a') }), /\bw\b/)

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

    it('restores a scalar component opposite named and inline sibling signals', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            for (const [source, expected] of [
                ['let s = sin(v)\nlet w = vec2(0, x)\nlet a = map(s, w, vec2(s, 1))', 'map(sin(0.4), vec2(0, 0.2), vec2(sin(0.4), 1))'],
                ['let s = sin(v)\nlet w = rgb(1, x, 0)\nlet a = colorMix(w, rgb(s, 1, 0), s)', 'colorMix(rgb(1, 0.2, 0), rgb(sin(0.4), 1, 0), sin(0.4))'],
                ['let w = vec2(0, x)\nlet a = map(sin(v), w, vec2(sin(v), 1))', 'map(sin(0.4), vec2(0, 0.2), vec2(sin(0.4), 1))']
            ]) {
                const p = compile('search synth\nlet x = 0.2\nlet v = 0.4\n' + source + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                const saved = unparse({ ...p, vars: p.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), saved)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('restores independent components alongside a literal whole operand', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            for (const [body, expected] of [
                ['let v = 0.4\nlet s = sin(v)\nlet t = cos(v)\nlet w = vec2(0, 2)\nlet a = map(s, w, vec2(s, t))', 'map(sin(0.4), vec2(0, 2), vec2(sin(0.4), cos(0.4)))'],
                ['let v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(sin(v), cos(v), 0), sin(v))', 'colorMix(rgb(1, 0.2, 0), rgb(sin(0.4), cos(0.4), 0), sin(0.4))'],
                ['let x = 0.2\nlet v = 0.4\nlet s = sin(v)\nlet w = vec2(0, 2)\nlet a = map(s, w, vec2(s, x))', 'map(sin(0.4), vec2(0, 2), vec2(sin(0.4), 0.2))'],
                ['let x = 0.2\nlet v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(sin(v), x, 0), sin(v))', 'colorMix(rgb(1, 0.2, 0), rgb(sin(0.4), 0.2, 0), sin(0.4))']
            ]) {
                const p = compile('search synth\n' + body + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                const saved = unparse({ ...p, vars: p.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), saved)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('excludes deeper signals, automation, keywords, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['deeper nested amount signal', 'let v = 0.4\nlet s = sin(v)\nlet w = vec2(0, 2)\nlet a = map(sin(cos(v)), w, vec2(s, 1))'],
                ['deeper nested sibling signal', 'let v = 0.4\nlet s = sin(v)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(sin(cos(v)), 1, 0), s)'],
                ['rgba sibling endpoint', 'let v = 0.4\nlet s = sin(v)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgba(s, 1, 0, 1), s)'],
                ['automation in amount signal', 'let v = 0.4\nlet m = midi(channel: 1)\nlet w = vec2(0, 2)\nlet a = map(sin(m), w, vec2(sin(v), 1))'],
                ['keyword snoise in sibling', 'let v = 0.4\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(snoise(x: v), 1, 0), sin(v))'],
                ['four-arg colorMix', 'let v = 0.4\nlet s = sin(v)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(s, 1, 0), s, "hsl")'],
                ['non-finite scalar in signal', 'let bad = 1 / 0\nlet w = vec2(0, 2)\nlet a = map(sin(bad), w, vec2(sin(bad), 1))']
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
                n => { n.args[1].args[0]._varRef = 'other' },
                n => { n.args[1].args[0].name = 'cos' },
                n => { n.args[1].args[1].value = 9 },
                n => { n.args[0]._varRef = 'other' },
                n => { n.args[0].args[1].value = 0.9 },
                n => { n.args[2].args[0].value = Infinity },
                n => { n.args[2].name = 'cos' },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(1, 0.2, 0)\nlet a = colorMix(w, rgb(s, 1, 0), s)\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }

            const tamperedLit = compile(`search synth\nlet v = 0.4\nlet w = vec2(0, 2)\nlet a = map(snoise(1, v), w, vec2(snoise(2, v), 1))\n${stmt}\nrender(o0)`)
            const tamperedNode = inline ? findReturnPlan(tamperedLit).value.properties.c : findReturnPlan(tamperedLit).value
            tamperedNode.args[2].args[0].args[0].value = 9
            assert.match(unparse({ ...tamperedLit, vars: tamperedLit.vars.filter(item => item.name === 'a') }), /\bw\b/)
        }
    })
})
