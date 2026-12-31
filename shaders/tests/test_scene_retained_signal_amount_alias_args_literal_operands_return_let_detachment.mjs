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

describe('alias arguments of retained map and colorMix signal amounts with literal operands', () => {
    const scopes = [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) {\n  RETURN\n}'],
        ['active maybe', 'maybe(1) {\n  RETURN\n}'],
        ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
        ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
        ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
    ]

    const sigDefs = [
        ['sin(v)', 'let s = sin(/* sarg */ v)', 'sin', [0.4]],
        ['snoise(v,x)', 'let s = snoise(/* sarg */ v, x)', 'snoise', [0.4, 0.7]]
    ]

    const amountForms = [
        ['cos(s)', 'cos(/* a0 */ s)', 'cos', [{ kind: 's' }]],
        ['max(s,x)', 'max(/* a0 */ s, /* a1 */ x)', 'max', [{ kind: 's' }, { kind: 'num', val: 0.7 }]],
        ['max(x,s)', 'max(/* a0 */ x, /* a1 */ s)', 'max', [{ kind: 'num', val: 0.7 }, { kind: 's' }]],
        ['max(s,t)', 'max(/* a0 */ s, /* a1 */ t)', 'max', [{ kind: 's' }, { kind: 't' }]],
        ['max(s,s)', 'max(/* a0 */ s, /* a1 */ s)', 'max', [{ kind: 's' }, { kind: 's' }]],
        ['snoise(x,s)', 'snoise(/* a0 */ x, /* a1 */ s)', 'snoise', [{ kind: 'num', val: 0.7 }, { kind: 's' }]],
        ['snoise(s,t)', 'snoise(/* a0 */ s, /* a1 */ t)', 'snoise', [{ kind: 's' }, { kind: 't' }]],
        ['snoise(s,s)', 'snoise(/* a0 */ s, /* a1 */ s)', 'snoise', [{ kind: 's' }, { kind: 's' }]]
    ]

    for (const callee of ['map', 'colorMix']) {
        for (const [inline, mode, wrap, refPattern] of [
            [false, 'direct', 'return a', /return a\b/],
            [true, 'inline', 'return { c: a, other: o }', /c:\s*a\b/]
        ]) {
            it(`restores all ${callee} signal-amount alias-argument forms in ${mode} returns across scopes`, () => {
                for (const [sName, sDecl, sFn, sArgs] of sigDefs) {
                    for (const [aName, amtExpr, amtFn, expectedArgs] of amountForms) {
                        const aDecl = callee === 'map'
                            ? `let a = map(/* amt */ ${amtExpr}, vec2(0, 1), vec2(1, 2))`
                            : `let a = colorMix(rgb(0, 0, 0), rgb(1, 0, 0), /* amt */ ${amtExpr})`
                        const amtIdx = callee === 'map' ? 0 : 2
                        const tag = `${callee} ${mode} s:${sName} amt:${aName}`

                        for (const [scopeName, body] of scopes) {
                            const source = [
                                'search synth',
                                'let v = 0.4',
                                'let x = 0.7',
                                sDecl,
                                'let t = cos(/* targ */ x)',
                                aDecl,
                                ...(inline ? ['let o = 5'] : []),
                                body.replace('RETURN', wrap),
                                'render(o0)'
                            ].join('\n')
                            const original = compile(source)
                            assert.deepEqual(original.diagnostics, [], `${tag} ${scopeName}`)
                            const live = unparse(original)
                            assert.match(live, /\bs\b/, `${tag} ${scopeName} live`)

                            const keepA = inline ? ['a', 'o'] : ['a']
                            const saved = unparse({ ...original, vars: original.vars.filter(item => keepA.includes(item.name)) })
                            assert.match(saved, refPattern, `${tag} ${scopeName} keeps a`)
                            assert.doesNotMatch(saved, /\b(v|x|s|t)\b/, `${tag} ${scopeName} drops deps:\n${saved}`)
                            assert.equal(saved.split('/* amt */').length, 2, `${tag} ${scopeName} keeps /* amt */`)
                            assert.equal(saved.split('/* a0 */').length, 2, `${tag} ${scopeName} keeps /* a0 */`)

                            const call = readReturnCall(saved, callee, inline)
                            const amtCall = call.args[amtIdx]
                            assert.equal(amtCall.type, 'Call', `${tag} ${scopeName} amt call`)
                            assert.equal(amtCall.name, amtFn, `${tag} ${scopeName} amt fn`)
                            assert.equal(amtCall.args.length, expectedArgs.length, `${tag} ${scopeName} amt arity`)
                            for (let k = 0; k < expectedArgs.length; k++) {
                                const spec = expectedArgs[k]
                                const actual = amtCall.args[k]
                                if (spec.kind === 'num') {
                                    assert.equal(actual.value, spec.val, `${tag} ${scopeName} arg ${k} num`)
                                } else if (spec.kind === 's') {
                                    assert.equal(actual.name, sFn, `${tag} ${scopeName} arg ${k} s fn`)
                                    assert.deepEqual(actual.args.map(arg => arg.value), sArgs, `${tag} ${scopeName} arg ${k} s args`)
                                } else {
                                    assert.equal(actual.name, 'cos', `${tag} ${scopeName} arg ${k} t fn`)
                                    assert.deepEqual(actual.args.map(arg => arg.value), [0.7], `${tag} ${scopeName} arg ${k} t args`)
                                }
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
            })
        }
    }

    it('preserves partial retention, visibility, live edits, signed zero, rebindings, shadows, and shared uses', () => {
        for (const [callee, aDecl, expected, amtIdx] of [
            [
                'map',
                'let a = map(snoise(x, s), vec2(0, 1), vec2(1, 2))',
                'let a = map(snoise(0.7, sin(0.4)), vec2(0, 1), vec2(1, 2))',
                0
            ],
            [
                'colorMix',
                'let a = colorMix(rgb(0, 0, 0), rgb(1, 0, 0), max(s, t))',
                'let a = colorMix(rgb(0, 0, 0), rgb(1, 0, 0), max(sin(0.4), cos(0.7)))',
                2
            ]
        ]) {
            for (const [inline, mode, stmt, refPattern] of [
                [false, 'direct', 'return a', /return a\b/],
                [true, 'inline', 'return { c: a }', /c:\s*a\b/]
            ]) {
                const live = compile(`search synth\nlet v = 0.4\nlet x = 0.7\nlet s = sin(v)\nlet t = cos(x)\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(live.diagnostics, [])
                assert.ok(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} restore`)

                const keepVA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 'v') })
                assert.match(keepVA, /\bv\b/)
                assert.doesNotMatch(keepVA, /\b(x|s|t)\b/)
                const editedV = readReturnCall(keepVA.replace('v = 0.4', 'v = 0.9'), callee, inline)
                const sSlot = callee === 'map' ? editedV.args[amtIdx].args[1] : editedV.args[amtIdx].args[0]
                assert.equal(sSlot.args[0].value, 0.9, `${callee} ${mode} partial v`)

                const keepSA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 's' || item.name === 'v') })
                assert.match(keepSA, /\bs\b/)
                assert.doesNotMatch(keepSA, /\b(x|t)\b/)
                const editedS = readReturnCall(keepSA.replace('sin(v)', 'tan(v)'), callee, inline)
                const sSlot2 = callee === 'map' ? editedS.args[amtIdx].args[1] : editedS.args[amtIdx].args[0]
                assert.equal(sSlot2.name, 'tan', `${callee} ${mode} partial s`)

                for (const name of callee === 'map' ? ['s', 'v', 'x'] : ['s', 't', 'v', 'x']) {
                    assert.match(
                        unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: [name] }),
                        new RegExp(`\\b${name}\\b`),
                        `${callee} ${mode} visible ${name}`
                    )
                }

                const negZero = compile(`search synth\nlet v = -0\nlet x = -0\nlet s = sin(v)\nlet t = cos(x)\n${aDecl}\n${stmt}\nrender(o0)`)
                const negCall = readReturnCall(unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') }), callee, inline)
                const negS = callee === 'map' ? negCall.args[amtIdx].args[1] : negCall.args[amtIdx].args[0]
                assert.ok(Object.is(negS.args[0].value, -0), `${callee} ${mode} -0`)

                const litAlias = compile(`search synth\nlet s = sin(0.4)\nlet a = ${callee === 'map' ? 'map(cos(s), vec2(0, 1), vec2(1, 2))' : 'colorMix(rgb(0, 0, 0), rgb(1, 0, 0), cos(s))'}\n${stmt}\nrender(o0)`)
                assert.deepEqual(litAlias.diagnostics, [])
                const litSaved = unparse({ ...litAlias, vars: litAlias.vars.filter(item => item.name === 'a') })
                assert.ok(litSaved.includes(callee === 'map' ? 'let a = map(cos(sin(0.4)), vec2(0, 1), vec2(1, 2))' : 'let a = colorMix(rgb(0, 0, 0), rgb(1, 0, 0), cos(sin(0.4)))'), `${callee} ${mode} litAlias`)
                assert.equal(unparse(compile(litSaved)), litSaved, `${callee} ${mode} litAlias stable`)

                const rebound = compile([
                    'search synth',
                    'let v = 0.4',
                    'let x = 0.7',
                    'let s = sin(v)',
                    'let t = cos(x)',
                    aDecl,
                    'let v = 0.9',
                    'let x = 0.9',
                    'let s = cos(0.9)',
                    'let t = sin(0.9)',
                    stmt,
                    'render(o0)'
                ].join('\n'))
                assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-5) }).includes(expected), `${callee} ${mode} rebound`)

                const shadow = compile([
                    'search synth',
                    'let v = 0.4',
                    'let x = 0.7',
                    'let s = sin(v)',
                    'let t = cos(x)',
                    aDecl,
                    'if (true) {',
                    '  let v = 0.9',
                    '  let x = 0.9',
                    '  let s = cos(0.9)',
                    '  let t = sin(0.9)',
                    `  ${stmt}`,
                    '}',
                    'render(o0)'
                ].join('\n'))
                assert.ok(unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shadow`)

                const editedArg = compile(`search synth\nlet v = 0.4\nlet x = 0.7\nlet s = sin(v)\nlet t = cos(x)\n${aDecl}\n${stmt}\nrender(o0)`)
                editedArg.vars.at(-1).expr.args[amtIdx].args[callee === 'map' ? 1 : 0].name = 'changedS'
                assert.match(unparse({ ...editedArg, vars: editedArg.vars.filter(item => item.name === 'a') }), /changedS/)

                assert.match(unparse({ ...live, vars: [] }), refPattern)

                const sharedSource = [
                    'search synth',
                    'let v = 0.4',
                    'let x = 0.7',
                    'let s = sin(v)',
                    'let t = cos(x)',
                    aDecl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n')
                const sharedAgree = compile(sharedSource)
                assert.ok(unparse({ ...sharedAgree, vars: sharedAgree.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shared agree`)

                const conflictS = compile(sharedSource)
                const slotS = inline ? findReturnPlan(conflictS).value.properties.c : findReturnPlan(conflictS).value
                slotS.args[amtIdx].args[callee === 'map' ? 1 : 0].args[0].value = 0.9
                assert.match(unparse({ ...conflictS, vars: conflictS.vars.filter(item => item.name === 'a') }), /\bs\b/)
            }
        }
    })

    it('restores dependent siblings and named whole operands and excludes deeper calls, automation, keywords, rgba, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const restored = [
                ['named whole alias map', 'let v = 0.4\nlet s = sin(v)\nlet w = vec2(0, 1)\nlet a = map(cos(s), w, vec2(1, 2))', 'map(cos(sin(0.4)), vec2(0, 1), vec2(1, 2))'],
                ['named whole alias colorMix', 'let v = 0.4\nlet x = 0.7\nlet s = sin(v)\nlet w = rgb(0, 0, 0)\nlet a = colorMix(w, rgb(1, 0, 0), snoise(x, s))', 'colorMix(rgb(0, 0, 0), rgb(1, 0, 0), snoise(0.7, sin(0.4)))'],
                ['dependent scalar sibling map', 'let v = 0.4\nlet x = 0.7\nlet s = sin(v)\nlet a = map(cos(s), vec2(x, 1), vec2(1, 2))', 'map(cos(sin(0.4)), vec2(0.7, 1), vec2(1, 2))'],
                ['dependent signal sibling colorMix', 'let v = 0.4\nlet x = 0.7\nlet s = sin(v)\nlet a = colorMix(rgb(s, 0, 0), rgb(1, 0, 0), snoise(x, s))', 'colorMix(rgb(sin(0.4), 0, 0), rgb(1, 0, 0), snoise(0.7, sin(0.4)))']
            ]
            for (const [label, body, expected] of restored) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], label)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), saved)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [], label)
                assert.equal(unparse(reopened), saved, label)
            }
            const excluded = [
                ['deeper inline call in amount', 'let v = 0.4\nlet s = sin(v)\nlet a = map(cos(sin(s)), vec2(0, 1), vec2(1, 2))'],
                ['chained signal alias in amount', 'let v = 0.4\nlet s = sin(v)\nlet u = cos(s)\nlet a = map(sin(u), vec2(0, 1), vec2(1, 2))'],
                ['inline signal arg instead of alias', 'let v = 0.4\nlet a = map(cos(sin(v)), vec2(0, 1), vec2(1, 2))'],
                ['automation inside signal alias', 'let m = midi(channel: 1)\nlet s = sin(m)\nlet a = map(cos(s), vec2(0, 1), vec2(1, 2))'],
                ['automation arg alongside alias', 'let v = 0.4\nlet s = sin(v)\nlet m = midi(channel: 1)\nlet a = map(max(m, s), vec2(0, 1), vec2(1, 2))'],
                ['keyword snoise amount with alias', 'let v = 0.4\nlet s = sin(v)\nlet a = colorMix(rgb(0, 0, 0), rgb(1, 0, 0), snoise(x: s))'],
                ['rgba literal operand with nested alias amount', 'let v = 0.4\nlet s = sin(v)\nlet a = colorMix(rgba(0, 0, 0, 1), rgb(1, 0, 0), cos(s))'],
                ['four-arg colorMix', 'let v = 0.4\nlet s = sin(v)\nlet a = colorMix(rgb(0, 0, 0), rgb(1, 0, 0), cos(s), "hsl")'],
                ['non-finite scalar in alias', 'let bad = 1 / 0\nlet s = sin(bad)\nlet a = map(cos(s), vec2(0, 1), vec2(1, 2))']
            ]
            for (const [label, body] of excluded) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], `${inline ? 'inline' : 'direct'} ${label}`)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(saved, /\b(s|u|v|m|w|x)\b/, `expected exclusion for ${inline ? 'inline' : 'direct'} ${label}, got:\n${saved}`)
            }

            for (const mut of [
                n => { n._varRef = 'other' },
                n => { delete n.args[2].args[0].args[0] },
                n => { n.args[2].args[0].args[0].value = Infinity },
                n => { n.args[2].args[0]._varRef = 'other' },
                n => { n.args[2].args[0].name = 'cos' },
                n => { n.args[2]._varRef = 'other' },
                n => { n.args[0].args[0].value = Infinity },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet v = 0.4\nlet x = 0.7\nlet s = sin(v)\nlet t = cos(x)\nlet a = colorMix(rgb(0, 0, 0), rgb(1, 0, 0), max(s, t))\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bs\b/)
            }
        }
    })
})
