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

describe('multiple dependent components within removed whole operands opposite literal siblings', () => {
    const scopes = [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) {\n  RETURN\n}'],
        ['active maybe', 'maybe(1) {\n  RETURN\n}'],
        ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
        ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
        ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
    ]

    const pairVariants = [
        ['(s,t)', '/* c0 */ s', '/* c1 */ t', 'sin', [0.4], 'cos', [0.7]],
        ['(s,cos(x))', '/* c0 */ s', 'cos(/* c1arg */ x)', 'sin', [0.4], 'cos', [0.7]],
        ['(s,x)', '/* c0 */ s', '/* c1 */ x', 'sin', [0.4], null, [0.7]],
        ['(sin(v),cos(x))', 'sin(/* c0arg */ v)', 'cos(/* c1arg */ x)', 'sin', [0.4], 'cos', [0.7]],
        ['(sin(v),x)', 'sin(/* c0arg */ v)', '/* c1 */ x', 'sin', [0.4], null, [0.7]],
        ['(x,s)', '/* c0 */ x', '/* c1 */ s', null, [0.7], 'sin', [0.4]],
        ['(cos(x),s)', 'cos(/* c0arg */ x)', '/* c1 */ s', 'cos', [0.7], 'sin', [0.4]],
        ['(snoise,t)', 'snoise(1, /* c0arg */ v)', '/* c1 */ t', 'snoise', [1, 0.4], 'cos', [0.7]]
    ]

    const amountVariants = [
        ['literal', '0.5', null, [0.5]],
        ['scalar', '/* amt */ v', null, [0.4]],
        ['named signal', '/* amt */ s', 'sin', [0.4]],
        ['inline snoise', 'snoise(2, /* aarg */ x)', 'snoise', [2, 0.7]]
    ]

    for (const callee of ['map', 'colorMix']) {
        for (const [inline, mode, wrap, refPattern] of [
            [false, 'direct', 'return a', /return a\b/],
            [true, 'inline', 'return { c: a, other: o }', /c:\s*a\b/]
        ]) {
            it(`restores all ${callee} multi-dependency whole-operand combinations in ${mode} returns across scopes and orders`, () => {
                let orderToggle = 0
                for (const [pName, c0, c1, fn0, args0, fn1, args1] of pairVariants) {
                    for (const [aName, amtExpr, aFn, aArgs] of amountVariants) {
                        const reversed = (orderToggle++ % 2) === 1
                        const wDecl = callee === 'map'
                            ? `let w = vec2(${c0}, ${c1})`
                            : `let w = rgb(${c0}, ${c1}, /* lit */ 0)`
                        const litSib = callee === 'map' ? 'vec2(0, 1)' : 'rgb(0, 1, 0)'
                        const aDecl = callee === 'map'
                            ? (reversed
                                ? `let a = map(${amtExpr}, ${litSib}, /* whole */ w)`
                                : `let a = map(${amtExpr}, /* whole */ w, ${litSib})`)
                            : (reversed
                                ? `let a = colorMix(${litSib}, /* whole */ w, ${amtExpr})`
                                : `let a = colorMix(/* whole */ w, ${litSib}, ${amtExpr})`)
                        const wIdx = callee === 'map' ? (reversed ? 2 : 1) : (reversed ? 1 : 0)
                        const sibIdx = callee === 'map' ? (reversed ? 1 : 2) : (reversed ? 0 : 1)
                        const amtIdx = callee === 'map' ? 0 : 2
                        const tag = `${callee} ${mode} ${pName} amt:${aName} rev:${reversed}`

                        for (const [scopeName, body] of scopes) {
                            const source = [
                                'search synth',
                                'let x = 0.7',
                                'let v = 0.4',
                                'let s = sin(/* sarg */ v)',
                                'let t = cos(/* targ */ x)',
                                wDecl,
                                aDecl,
                                ...(inline ? ['let o = 5'] : []),
                                body.replace('RETURN', wrap),
                                'render(o0)'
                            ].join('\n')
                            const original = compile(source)
                            assert.deepEqual(original.diagnostics, [], `${tag} ${scopeName}`)
                            const live = unparse(original)
                            assert.match(live, /\bw\b/, `${tag} ${scopeName} live w`)

                            const keepA = inline ? ['a', 'o'] : ['a']
                            const saved = unparse({ ...original, vars: original.vars.filter(item => keepA.includes(item.name)) })
                            assert.match(saved, refPattern, `${tag} ${scopeName} keeps a`)
                            assert.doesNotMatch(saved, /\b(x|v|s|t|w)\b/, `${tag} ${scopeName} drops deps:\n${saved}`)
                            assert.equal(saved.split('/* whole */').length, 2, `${tag} ${scopeName} keeps /* whole */`)

                            const call = readReturnCall(saved, callee, inline)
                            if (aFn === null) {
                                assert.equal(call.args[amtIdx].value, aArgs[0], `${tag} ${scopeName} amt scalar`)
                            } else {
                                assert.equal(call.args[amtIdx].name, aFn, `${tag} ${scopeName} amt fn`)
                                assert.deepEqual(call.args[amtIdx].args.map(arg => arg.value), aArgs, `${tag} ${scopeName} amt args`)
                            }
                            if (fn0 === null) {
                                assert.equal(call.args[wIdx].args[0].value, args0[0], `${tag} ${scopeName} c0 scalar`)
                            } else {
                                assert.equal(call.args[wIdx].args[0].name, fn0, `${tag} ${scopeName} c0 fn`)
                                assert.deepEqual(call.args[wIdx].args[0].args.map(arg => arg.value), args0, `${tag} ${scopeName} c0 args`)
                            }
                            if (fn1 === null) {
                                assert.equal(call.args[wIdx].args[1].value, args1[0], `${tag} ${scopeName} c1 scalar`)
                            } else {
                                assert.equal(call.args[wIdx].args[1].name, fn1, `${tag} ${scopeName} c1 fn`)
                                assert.deepEqual(call.args[wIdx].args[1].args.map(arg => arg.value), args1, `${tag} ${scopeName} c1 args`)
                            }
                            assert.deepEqual(call.args[sibIdx].args.map(arg => arg.value), callee === 'map' ? [0, 1] : [0, 1, 0], `${tag} ${scopeName} literal sib`)

                            const reopened = compile(saved)
                            assert.deepEqual(reopened.diagnostics, [], `${tag} ${scopeName} reopened`)
                            if (body.includes('maybe(0)')) {
                                assert.equal(findReturnPlan(reopened), null, `${tag} ${scopeName} still skipped`)
                            }
                            assert.deepEqual(reopened.compileDecisions, original.compileDecisions, `${tag} ${scopeName} decisions`)
                            assert.equal(unparse(reopened), saved, `${tag} ${scopeName} stable`)
                            assert.equal(unparse(original), live, `${tag} ${scopeName} unmutated`)
                        }
                    }
                }
            })
        }
    }

    it('preserves partial retention, visibility, live edits, signed zero, rebindings, shadows, and shared uses', () => {
        for (const [callee, wDecl, aDecl, expected, amtIdx, wIdx] of [
            [
                'map',
                'let w = vec2(s, t)',
                'let a = map(v, w, vec2(0, 1))',
                'let a = map(0.4, vec2(sin(0.4), cos(0.7)), vec2(0, 1))',
                0,
                1
            ],
            [
                'colorMix',
                'let w = rgb(s, t, 0)',
                'let a = colorMix(w, rgb(0, 1, 0), s)',
                'let a = colorMix(rgb(sin(0.4), cos(0.7), 0), rgb(0, 1, 0), sin(0.4))',
                2,
                0
            ]
        ]) {
            for (const [inline, mode, stmt, refPattern] of [
                [false, 'direct', 'return a', /return a\b/],
                [true, 'inline', 'return { c: a }', /c:\s*a\b/]
            ]) {
                const live = compile(`search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(live.diagnostics, [])
                assert.ok(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} restore`)

                const keepVA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 'v') })
                assert.match(keepVA, /\bv\b/)
                assert.doesNotMatch(keepVA, /\b(x|s|t|w)\b/)
                const editedV = readReturnCall(keepVA.replace('v = 0.4', 'v = 0.9'), callee, inline)
                assert.equal(editedV.args[wIdx].args[0].args[0].value, 0.9, `${callee} ${mode} partial v c0`)
                assert.equal(editedV.args[wIdx].args[1].args[0].value, 0.7, `${callee} ${mode} partial v c1`)

                const keepSA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 's' || item.name === 'v') })
                assert.match(keepSA, /\bs\b/)
                assert.doesNotMatch(keepSA, /\b(x|t|w)\b/)
                const editedS = readReturnCall(keepSA.replace('sin(v)', 'tan(v)'), callee, inline)
                assert.equal(editedS.args[wIdx].args[0].name, 'tan', `${callee} ${mode} partial s c0`)

                for (const name of ['w', 's', 't', 'v', 'x']) {
                    assert.match(
                        unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: [name] }),
                        new RegExp(`\\b${name}\\b`),
                        `${callee} ${mode} visible ${name}`
                    )
                }

                const negZero = compile(`search synth\nlet x = -0\nlet v = -0\nlet s = sin(v)\nlet t = cos(x)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                const negCall = readReturnCall(unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') }), callee, inline)
                assert.ok(Object.is(negCall.args[wIdx].args[0].args[0].value, -0), `${callee} ${mode} -0 c0`)
                assert.ok(Object.is(negCall.args[wIdx].args[1].args[0].value, -0), `${callee} ${mode} -0 c1`)

                if (callee === 'colorMix') {
                    const rgb3 = compile(`search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\nlet w = rgb(s, t, x)\nlet a = colorMix(w, rgb(0, 1, 0), s)\n${stmt}\nrender(o0)`)
                    const rgb3Saved = unparse({ ...rgb3, vars: rgb3.vars.filter(item => item.name === 'a') })
                    assert.ok(rgb3Saved.includes('let a = colorMix(rgb(sin(0.4), cos(0.7), 0.7), rgb(0, 1, 0), sin(0.4))'), `${mode} rgb3`)
                    assert.equal(unparse(compile(rgb3Saved)), rgb3Saved, `${mode} rgb3 stable`)
                }

                const rebound = compile([
                    'search synth',
                    'let x = 0.7',
                    'let v = 0.4',
                    'let s = sin(v)',
                    'let t = cos(x)',
                    wDecl,
                    aDecl,
                    'let x = 0.9',
                    'let v = 0.9',
                    'let s = cos(0.9)',
                    'let t = sin(0.9)',
                    `let w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}`,
                    stmt,
                    'render(o0)'
                ].join('\n'))
                assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-6) }).includes(expected), `${callee} ${mode} rebound`)

                const shadow = compile([
                    'search synth',
                    'let x = 0.7',
                    'let v = 0.4',
                    'let s = sin(v)',
                    'let t = cos(x)',
                    wDecl,
                    aDecl,
                    'if (true) {',
                    '  let x = 0.9',
                    '  let v = 0.9',
                    '  let s = cos(0.9)',
                    '  let t = sin(0.9)',
                    `  let w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}`,
                    `  ${stmt}`,
                    '}',
                    'render(o0)'
                ].join('\n'))
                assert.ok(unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shadow`)

                const editedW = compile(`search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                editedW.vars.at(-1).expr.args[wIdx].name = 'changedW'
                assert.match(unparse({ ...editedW, vars: editedW.vars.filter(item => item.name === 'a') }), /changedW/)

                assert.match(unparse({ ...live, vars: [] }), refPattern)

                const sharedSource = [
                    'search synth',
                    'let x = 0.7',
                    'let v = 0.4',
                    'let s = sin(v)',
                    'let t = cos(x)',
                    wDecl,
                    aDecl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n')
                const sharedAgree = compile(sharedSource)
                assert.ok(unparse({ ...sharedAgree, vars: sharedAgree.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shared agree`)

                const conflictC0 = compile(sharedSource)
                const slotC0 = inline ? findReturnPlan(conflictC0).value.properties.c : findReturnPlan(conflictC0).value
                slotC0.args[wIdx].args[0].args[0].value = 0.9
                assert.match(unparse({ ...conflictC0, vars: conflictC0.vars.filter(item => item.name === 'a') }), /\bw\b/)

                const conflictC1 = compile(sharedSource)
                const slotC1 = inline ? findReturnPlan(conflictC1).value.properties.c : findReturnPlan(conflictC1).value
                slotC1.args[wIdx].args[1].args[0].value = 0.9
                assert.match(unparse({ ...conflictC1, vars: conflictC1.vars.filter(item => item.name === 'a') }), /\bw\b/)

                const conflictAmt = compile(sharedSource)
                const slotAmt = inline ? findReturnPlan(conflictAmt).value.properties.c : findReturnPlan(conflictAmt).value
                if (callee === 'map') slotAmt.args[amtIdx].value = 0.9
                else slotAmt.args[amtIdx].args[0].value = 0.9
                assert.match(unparse({ ...conflictAmt, vars: conflictAmt.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })

    it('restores dependent siblings and paired aliases and excludes deeper signals, automation, keywords, rgba, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const restored = [
                ['multi-dep whole opposite second whole alias map', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\nlet w = vec2(s, t)\nlet r = vec2(0, 1)\nlet a = map(s, w, r)', 'map(sin(0.4), vec2(sin(0.4), cos(0.7)), vec2(0, 1))'],
                ['multi-dep whole opposite scalar sibling map', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\nlet w = vec2(s, t)\nlet a = map(0.5, w, vec2(x, 1))', 'map(0.5, vec2(sin(0.4), cos(0.7)), vec2(0.7, 1))'],
                ['multi-dep whole opposite signal sibling colorMix', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\nlet w = rgb(s, t, 0)\nlet a = colorMix(w, rgb(s, 1, 0), 0.5)', 'colorMix(rgb(sin(0.4), cos(0.7), 0), rgb(sin(0.4), 1, 0), 0.5)']
            ]
            for (const [label, body, expected] of restored) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], label)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), label)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [], label)
                assert.equal(unparse(reopened), saved, label)
            }
            const excluded = [
                ['nested signal in multi-dep whole', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = vec2(s, sin(cos(x)))\nlet a = map(0.5, w, vec2(0, 1))'],
                ['automation in multi-dep whole', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet m = midi(channel: 1)\nlet w = vec2(s, sin(m))\nlet a = map(0.5, w, vec2(0, 1))'],
                ['keyword snoise in multi-dep whole', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(s, snoise(x: x), 0)\nlet a = colorMix(w, rgb(0, 1, 0), 0.5)'],
                ['rgba multi-dep whole endpoint', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\nlet w = rgba(s, t, 0, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.5)'],
                ['four-arg colorMix', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\nlet w = rgb(s, t, 0)\nlet a = colorMix(w, rgb(0, 1, 0), 0.5, "hsl")'],
                ['non-finite scalar in multi-dep whole', 'let bad = 1 / 0\nlet v = 0.4\nlet s = sin(v)\nlet w = vec2(s, cos(bad))\nlet a = map(0.5, w, vec2(0, 1))']
            ]
            for (const [label, body] of excluded) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], `${inline ? 'inline' : 'direct'} ${label}`)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(saved, /\bw\b/, `expected exclusion for ${inline ? 'inline' : 'direct'} ${label}, got:\n${saved}`)
            }

            for (const mut of [
                n => { n._varRef = 'other' },
                n => { delete n.args[0].args[0].args[0] },
                n => { n.args[0].args[0].args[0].value = Infinity },
                n => { n.args[0].args[1]._varRef = 'other' },
                n => { n.args[0].args[1].name = 'sin' },
                n => { n.args[0]._varRef = 'other' },
                n => { n.args[1].args[0].value = Infinity },
                n => { n.args[2]._varRef = 'other' },
                n => { n.args[2].args[0].value = Infinity },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\nlet w = rgb(s, t, 0)\nlet a = colorMix(w, rgb(0, 1, 0), s)\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })
})
