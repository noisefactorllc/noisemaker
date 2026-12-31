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

describe('signal components of removed whole ranges and endpoints alongside sibling dependencies', () => {
    const scopes = [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) {\n  RETURN\n}'],
        ['active maybe', 'maybe(1) {\n  RETURN\n}'],
        ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
        ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
        ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
    ]

    const wholeVariants = [
        ['named sin', ['let v = 0.4', 'let s = sin(/* warg */ v)'], '/* wsig */ s', 'sin', [0.4]],
        ['inline snoise', ['let v = 0.4'], 'snoise(1, /* warg */ v)', 'snoise', [1, 0.4]]
    ]
    const amountVariants = [
        ['literal', [], (callee) => callee === 'map' ? '0.5' : '0.4', (callee) => callee === 'map' ? 0.5 : 0.4],
        ['scalar', ['let k = 0.6'], () => '/* amt */ k', () => 0.6]
    ]
    const siblingVariants = [
        ['scalar', ['let x = 0.2'], '/* sib */ x', null, [0.2]],
        ['named cos', ['let u = 0.3', 'let t = cos(/* sarg */ u)'], '/* sib */ t', 'cos', [0.3]],
        ['inline snoise', ['let u = 0.3'], 'snoise(2, /* sarg */ u)', 'snoise', [2, 0.3]]
    ]

    for (const callee of ['map', 'colorMix']) {
        for (const [inline, mode, wrap, refPattern] of [
            [false, 'direct', 'return a', /return a\b/],
            [true, 'inline', 'return { c: a, other: o }', /c:\s*a\b/]
        ]) {
            it(`restores all 12 ${callee} signal-whole combinations in ${mode} returns across scopes and orders`, () => {
                let orderToggle = 0
                for (const [wName, wDecls, wComp, wFn, wArgs] of wholeVariants) {
                    for (const [aName, aDecls, aExprFn, aValFn] of amountVariants) {
                        for (const [sName, sDecls, sComp, sFn, sArgs] of siblingVariants) {
                            const reversed = (orderToggle++ % 2) === 1
                            const wDecl = callee === 'map'
                                ? `let w = vec2(/* inner */ 0, ${wComp})`
                                : `let w = rgb(/* inner */ 1, ${wComp}, 0)`
                            const sibExpr = callee === 'map'
                                ? `vec2(${sComp}, 1)`
                                : `rgb(${sComp}, 1, 0)`
                            const amtExpr = aExprFn(callee)
                            const aDecl = callee === 'map'
                                ? (reversed ? `let a = map(${amtExpr}, ${sibExpr}, /* whole */ w)` : `let a = map(${amtExpr}, /* whole */ w, ${sibExpr})`)
                                : (reversed ? `let a = colorMix(${sibExpr}, /* whole */ w, ${amtExpr})` : `let a = colorMix(/* whole */ w, ${sibExpr}, ${amtExpr})`)
                            const wholeIdx = callee === 'map' ? (reversed ? 2 : 1) : (reversed ? 1 : 0)
                            const sibIdx = callee === 'map' ? (reversed ? 1 : 2) : (reversed ? 0 : 1)
                            const amtIdx = callee === 'map' ? 0 : 2
                            const tag = `${callee} ${mode} ${wName}+${aName}+${sName}`

                            for (const [scopeName, body] of scopes) {
                                const source = [
                                    'search synth',
                                    ...wDecls,
                                    ...aDecls,
                                    ...sDecls,
                                    wDecl,
                                    aDecl,
                                    ...(inline ? ['let o = 5'] : []),
                                    body.replace('RETURN', wrap),
                                    'render(o0)'
                                ].join('\n')
                                const original = compile(source)
                                assert.deepEqual(original.diagnostics, [], `${tag} ${scopeName}`)
                                const live = unparse(original)
                                assert.match(live, /\bw\b/, `${tag} ${scopeName} live`)

                                const keepA = inline ? ['a', 'o'] : ['a']
                                const saved = unparse({ ...original, vars: original.vars.filter(item => keepA.includes(item.name)) })
                                assert.match(saved, refPattern, `${tag} ${scopeName} keeps a`)
                                assert.doesNotMatch(saved, /\b(v|s|k|x|u|t|w)\b/, `${tag} ${scopeName} drops deps:\n${saved}`)
                                for (const comment of ['/* inner */', '/* warg */', '/* whole */']) {
                                    assert.equal(saved.split(comment).length, 2, `${tag} ${scopeName} keeps ${comment}`)
                                }

                                const call = readReturnCall(saved, callee, inline)
                                assert.equal(call.args[amtIdx].value, aValFn(callee), `${tag} ${scopeName} amt`)
                                assert.equal(call.args[wholeIdx].args[1].name, wFn, `${tag} ${scopeName} whole fn`)
                                assert.deepEqual(call.args[wholeIdx].args[1].args.map(arg => arg.value), wArgs, `${tag} ${scopeName} whole args`)
                                if (sFn === null) {
                                    assert.equal(call.args[sibIdx].args[0].value, sArgs[0], `${tag} ${scopeName} sib scalar`)
                                } else {
                                    assert.equal(call.args[sibIdx].args[0].name, sFn, `${tag} ${scopeName} sib fn`)
                                    assert.deepEqual(call.args[sibIdx].args[0].args.map(arg => arg.value), sArgs, `${tag} ${scopeName} sib args`)
                                }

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
                }
            })
        }
    }

    it('preserves partial retention, visibility, live edits, signed zero, rebindings, shadows, and shared uses', () => {
        for (const [callee, wDecl, aDecl, expected, amtIdx, wholeIdx, sibIdx] of [
            [
                'map',
                'let w = vec2(0, s)',
                'let a = map(v, w, vec2(x, 1))',
                'let a = map(0.4, vec2(0, sin(0.4)), vec2(0.2, 1))',
                0,
                1,
                2
            ],
            [
                'colorMix',
                'let w = rgb(1, s, 0)',
                'let a = colorMix(w, rgb(s, 1, 0), v)',
                'let a = colorMix(rgb(1, sin(0.4), 0), rgb(sin(0.4), 1, 0), 0.4)',
                2,
                0,
                1
            ]
        ]) {
            for (const [inline, mode, stmt, refPattern] of [
                [false, 'direct', 'return a', /return a\b/],
                [true, 'inline', 'return { c: a }', /c:\s*a\b/]
            ]) {
                const live = compile(`search synth\nlet x = 0.2\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(live.diagnostics, [])
                assert.ok(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} restore`)

                const keepVA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 'v') })
                assert.match(keepVA, /\bv\b/)
                assert.doesNotMatch(keepVA, /\b(s|w)\b/)
                const editedV = readReturnCall(keepVA.replace('v = 0.4', 'v = 0.7'), callee, inline)
                assert.equal(editedV.args[amtIdx].value, 0.7, `${callee} ${mode} partial v amt`)
                assert.equal(editedV.args[wholeIdx].args[1].args[0].value, 0.7, `${callee} ${mode} partial v whole`)

                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['w'] }), /\bw\b/)
                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['s'] }), /\bs\b/)
                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['v'] }), /\bv\b/)

                const negZero = compile(`search synth\nlet x = -0\nlet v = -0\nlet s = sin(v)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                const negCall = readReturnCall(unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') }), callee, inline)
                assert.ok(Object.is(negCall.args[amtIdx].value, -0), `${callee} ${mode} -0 amt`)
                assert.ok(Object.is(negCall.args[wholeIdx].args[1].args[0].value, -0), `${callee} ${mode} -0 whole`)

                const rebound = compile(`search synth\nlet x = 0.2\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\nlet x = 0.9\nlet v = 0.9\nlet s = cos(0.9)\nlet w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}\n${stmt}\nrender(o0)`)
                assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-5) }).includes(expected), `${callee} ${mode} rebound`)

                const shadow = compile(`search synth\nlet x = 0.2\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\nif (true) {\n  let x = 0.9\n  let v = 0.9\n  let s = cos(0.9)\n  let w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}\n  ${stmt}\n}\nrender(o0)`)
                assert.ok(unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shadow`)

                const editedW = compile(`search synth\nlet x = 0.2\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                editedW.vars.at(-1).expr.args[wholeIdx].name = 'changedW'
                assert.match(unparse({ ...editedW, vars: editedW.vars.filter(item => item.name === 'a') }), /changedW/)

                assert.match(unparse({ ...live, vars: [] }), refPattern)

                const sharedAgree = compile([
                    'search synth',
                    'let x = 0.2',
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

                const conflictWhole = compile([
                    'search synth',
                    'let x = 0.2',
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
                slotWhole.args[wholeIdx].args[1].args[0].value = 0.9
                assert.match(unparse({ ...conflictWhole, vars: conflictWhole.vars.filter(item => item.name === 'a') }), /\bw\b/)

                const conflictSib = compile([
                    'search synth',
                    'let x = 0.2',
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
                if (callee === 'map') slotSib.args[sibIdx].args[0].value = 0.9
                else slotSib.args[sibIdx].args[0].args[0].value = 0.9
                assert.match(unparse({ ...conflictSib, vars: conflictSib.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })

    it('restores signal amounts with a signal in the removed operand', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const supported = [
                ['named signal amount with signal whole map', 'let x = 0.2\nlet v = 0.4\nlet s = sin(v)\nlet w = vec2(0, s)\nlet a = map(s, w, vec2(x, 1))', 'map(sin(0.4), vec2(0, sin(0.4)), vec2(0.2, 1))'],
                ['inline signal amount with signal whole map', 'let x = 0.2\nlet v = 0.4\nlet s = sin(v)\nlet w = vec2(0, s)\nlet a = map(sin(v), w, vec2(x, 1))', 'map(sin(0.4), vec2(0, sin(0.4)), vec2(0.2, 1))'],
                ['named signal amount with signal whole colorMix', 'let x = 0.2\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(1, s, 0)\nlet a = colorMix(w, rgb(x, 1, 0), s)', 'colorMix(rgb(1, sin(0.4), 0), rgb(0.2, 1, 0), sin(0.4))'],
                ['inline signal amount with signal whole colorMix', 'let x = 0.2\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(1, s, 0)\nlet a = colorMix(w, rgb(x, 1, 0), sin(v))', 'colorMix(rgb(1, sin(0.4), 0), rgb(0.2, 1, 0), sin(0.4))'],
            ]
            for (const [label, body, expected] of supported) {
                const p = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(p.diagnostics, [], label)
                const saved = unparse({ ...p, vars: p.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), `${inline ? 'inline' : 'direct'} ${label}: ${saved}`)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('excludes nested signals, automation, keywords, rgba, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['nested signal in whole map range', 'let x = 0.2\nlet v = 0.4\nlet w = vec2(0, sin(cos(v)))\nlet a = map(0.5, w, vec2(x, 1))'],
                ['nested signal in sibling colorMix endpoint', 'let v = 0.4\nlet s = sin(v)\nlet w = rgb(1, s, 0)\nlet a = colorMix(w, rgb(sin(cos(v)), 1, 0), 0.4)'],
                ['automation in whole signal', 'let x = 0.2\nlet m = midi(channel: 1)\nlet w = vec2(0, sin(m))\nlet a = map(0.5, w, vec2(x, 1))'],
                ['keyword snoise in whole signal', 'let x = 0.2\nlet v = 0.4\nlet w = rgb(1, snoise(x: v), 0)\nlet a = colorMix(w, rgb(x, 1, 0), 0.4)'],
                ['rgba whole endpoint', 'let x = 0.2\nlet v = 0.4\nlet s = sin(v)\nlet w = rgba(1, s, 0, 1)\nlet a = colorMix(w, rgb(x, 1, 0), 0.4)'],
                ['four-arg colorMix', 'let x = 0.2\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(1, s, 0)\nlet a = colorMix(w, rgb(x, 1, 0), 0.4, "hsl")'],
                ['non-finite scalar in whole signal', 'let x = 0.2\nlet bad = 1 / 0\nlet w = vec2(0, sin(bad))\nlet a = map(0.5, w, vec2(x, 1))']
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
                n => { n.args[0].args[1]._varRef = 'other' },
                n => { n.args[0].args[1].name = 'cos' },
                n => { n.args[0]._varRef = 'other' },
                n => { n.args[1].args[0].value = Infinity },
                n => { n.args[2].value = Infinity },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet x = 0.2\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(1, s, 0)\nlet a = colorMix(w, rgb(x, 1, 0), v)\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })
})
