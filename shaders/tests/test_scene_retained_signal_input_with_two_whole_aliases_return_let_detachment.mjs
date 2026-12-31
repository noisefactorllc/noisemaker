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

describe('signal inputs with two removed whole aliases containing signal components', () => {
    const scopes = [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) {\n  RETURN\n}'],
        ['active maybe', 'maybe(1) {\n  RETURN\n}'],
        ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
        ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
        ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
    ]

    const wVariants = [
        ['named sin', '/* wsig */ s', 'sin', [0.4]],
        ['inline snoise', 'snoise(1, /* warg */ v)', 'snoise', [1, 0.4]]
    ]
    const rVariants = [
        ['literal', '0', null, [0]],
        ['scalar', '/* rsc */ x', null, [0.7]],
        ['named sin', '/* rsig */ s', 'sin', [0.4]],
        ['inline sin', 'sin(/* rarg */ v)', 'sin', [0.4]]
    ]
    const amountVariants = [
        ['named sin', '/* amt */ s', 'sin', [0.4]],
        ['inline snoise', 'snoise(2, /* aarg */ x)', 'snoise', [2, 0.7]]
    ]

    for (const callee of ['map', 'colorMix']) {
        for (const [inline, mode, wrap, refPattern] of [
            [false, 'direct', 'return a', /return a\b/],
            [true, 'inline', 'return { c: a, other: o }', /c:\s*a\b/]
        ]) {
            it(`restores all 16 ${callee} two-whole-alias combinations in ${mode} returns across scopes and orders`, () => {
                let orderToggle = 0
                for (const [wName, wComp, wFn, wArgs] of wVariants) {
                    for (const [rName, rComp, rFn, rArgs] of rVariants) {
                        for (const [aName, amtExpr, aFn, aArgs] of amountVariants) {
                            const reversed = (orderToggle++ % 2) === 1
                            const wDecl = callee === 'map'
                                ? `let w = vec2(/* wInner */ 0, ${wComp})`
                                : `let w = rgb(/* wInner */ 1, ${wComp}, 0)`
                            const rDecl = callee === 'map'
                                ? `let r = vec2(${rComp}, /* rInner */ 1)`
                                : `let r = rgb(${rComp}, /* rInner */ 1, 0)`
                            const aDecl = callee === 'map'
                                ? (reversed
                                    ? `let a = map(${amtExpr}, /* rWhole */ r, /* wWhole */ w)`
                                    : `let a = map(${amtExpr}, /* wWhole */ w, /* rWhole */ r)`)
                                : (reversed
                                    ? `let a = colorMix(/* rWhole */ r, /* wWhole */ w, ${amtExpr})`
                                    : `let a = colorMix(/* wWhole */ w, /* rWhole */ r, ${amtExpr})`)
                            const wIdx = callee === 'map' ? (reversed ? 2 : 1) : (reversed ? 1 : 0)
                            const rIdx = callee === 'map' ? (reversed ? 1 : 2) : (reversed ? 0 : 1)
                            const amtIdx = callee === 'map' ? 0 : 2
                            const tag = `${callee} ${mode} w:${wName} r:${rName} amt:${aName} rev:${reversed}`

                            for (const [scopeName, body] of scopes) {
                                const source = [
                                    'search synth',
                                    'let x = 0.7',
                                    'let v = 0.4',
                                    'let s = sin(/* sarg */ v)',
                                    wDecl,
                                    rDecl,
                                    aDecl,
                                    ...(inline ? ['let o = 5'] : []),
                                    body.replace('RETURN', wrap),
                                    'render(o0)'
                                ].join('\n')
                                const original = compile(source)
                                assert.deepEqual(original.diagnostics, [], `${tag} ${scopeName}`)
                                const live = unparse(original)
                                assert.match(live, /\bw\b/, `${tag} ${scopeName} live w`)
                                assert.match(live, /\br\b/, `${tag} ${scopeName} live r`)

                                const keepA = inline ? ['a', 'o'] : ['a']
                                const saved = unparse({ ...original, vars: original.vars.filter(item => keepA.includes(item.name)) })
                                assert.match(saved, refPattern, `${tag} ${scopeName} keeps a`)
                                assert.doesNotMatch(saved, /\b(x|v|s|w|r)\b/, `${tag} ${scopeName} drops deps:\n${saved}`)
                                for (const comment of ['/* wInner */', '/* rInner */', '/* wWhole */', '/* rWhole */']) {
                                    assert.equal(saved.split(comment).length, 2, `${tag} ${scopeName} keeps ${comment}`)
                                }

                                const call = readReturnCall(saved, callee, inline)
                                assert.equal(call.args[amtIdx].name, aFn, `${tag} ${scopeName} amt fn`)
                                assert.deepEqual(call.args[amtIdx].args.map(arg => arg.value), aArgs, `${tag} ${scopeName} amt args`)
                                assert.equal(call.args[wIdx].args[1].name, wFn, `${tag} ${scopeName} w fn`)
                                assert.deepEqual(call.args[wIdx].args[1].args.map(arg => arg.value), wArgs, `${tag} ${scopeName} w args`)
                                if (rFn === null) {
                                    assert.equal(call.args[rIdx].args[0].value, rArgs[0], `${tag} ${scopeName} r scalar`)
                                } else {
                                    assert.equal(call.args[rIdx].args[0].name, rFn, `${tag} ${scopeName} r fn`)
                                    assert.deepEqual(call.args[rIdx].args[0].args.map(arg => arg.value), rArgs, `${tag} ${scopeName} r args`)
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
        for (const [callee, wDecl, rDecl, aDecl, expected, amtIdx, wIdx, rIdx] of [
            [
                'map',
                'let w = vec2(0, s)',
                'let r = vec2(x, 1)',
                'let a = map(s, w, r)',
                'let a = map(sin(0.4), vec2(0, sin(0.4)), vec2(0.7, 1))',
                0,
                1,
                2
            ],
            [
                'colorMix',
                'let w = rgb(1, s, 0)',
                'let r = rgb(x, 1, 0)',
                'let a = colorMix(w, r, s)',
                'let a = colorMix(rgb(1, sin(0.4), 0), rgb(0.7, 1, 0), sin(0.4))',
                2,
                0,
                1
            ]
        ]) {
            for (const [inline, mode, stmt, refPattern] of [
                [false, 'direct', 'return a', /return a\b/],
                [true, 'inline', 'return { c: a }', /c:\s*a\b/]
            ]) {
                const live = compile(`search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${rDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(live.diagnostics, [])
                assert.ok(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} restore`)

                const keepVA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 'v') })
                assert.match(keepVA, /\bv\b/)
                assert.doesNotMatch(keepVA, /\b(x|s|w|r)\b/)
                const editedV = readReturnCall(keepVA.replace('v = 0.4', 'v = 0.9'), callee, inline)
                assert.equal(editedV.args[amtIdx].args[0].value, 0.9, `${callee} ${mode} partial v amt`)
                assert.equal(editedV.args[wIdx].args[1].args[0].value, 0.9, `${callee} ${mode} partial v w`)
                assert.equal(editedV.args[rIdx].args[0].value, 0.7, `${callee} ${mode} partial v r`)

                const keepXA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 'x') })
                assert.match(keepXA, /\bx\b/)
                assert.doesNotMatch(keepXA, /\b(v|s|w|r)\b/)
                const editedX = readReturnCall(keepXA.replace('x = 0.7', 'x = 0.25'), callee, inline)
                assert.equal(editedX.args[rIdx].args[0].value, 0.25, `${callee} ${mode} partial x r`)

                const keepSA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 's' || item.name === 'v') })
                assert.match(keepSA, /\bs\b/)
                assert.doesNotMatch(keepSA, /\b(x|w|r)\b/)
                const editedS = readReturnCall(keepSA.replace('sin(v)', 'cos(v)'), callee, inline)
                assert.equal(editedS.args[amtIdx].name, 'cos', `${callee} ${mode} partial s amt`)
                assert.equal(editedS.args[wIdx].args[1].name, 'cos', `${callee} ${mode} partial s w`)

                const keepWA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 'w') })
                assert.match(keepWA, /\bw\b/)
                assert.doesNotMatch(keepWA, /\b(x|r)\b/)

                const keepRA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 'r') })
                assert.match(keepRA, /\br\b/)
                assert.doesNotMatch(keepRA, /\b(v|s|w)\b/)

                for (const name of ['w', 'r', 's', 'v', 'x']) {
                    assert.match(
                        unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: [name] }),
                        new RegExp(`\\b${name}\\b`),
                        `${callee} ${mode} visible ${name}`
                    )
                }

                const negZero = compile(`search synth\nlet x = -0\nlet v = -0\nlet s = sin(v)\n${wDecl}\n${rDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                const negCall = readReturnCall(unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') }), callee, inline)
                assert.ok(Object.is(negCall.args[amtIdx].args[0].value, -0), `${callee} ${mode} -0 amt`)
                assert.ok(Object.is(negCall.args[wIdx].args[1].args[0].value, -0), `${callee} ${mode} -0 w`)
                assert.ok(Object.is(negCall.args[rIdx].args[0].value, -0), `${callee} ${mode} -0 r`)

                const sameAlias = compile(`search synth\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${callee === 'map' ? 'let a = map(s, w, w)' : 'let a = colorMix(w, w, s)'}\n${stmt}\nrender(o0)`)
                assert.deepEqual(sameAlias.diagnostics, [])
                const sameSaved = unparse({ ...sameAlias, vars: sameAlias.vars.filter(item => item.name === 'a') })
                assert.doesNotMatch(sameSaved, /\b(v|s|w)\b/, `${callee} ${mode} same alias`)
                assert.equal(unparse(compile(sameSaved)), sameSaved, `${callee} ${mode} same alias stable`)

                const litInline = compile(`search synth\nlet x = 0.7\nlet s = sin(0.4)\n${callee === 'map' ? 'let w = vec2(0, sin(0.4))' : 'let w = rgb(1, sin(0.4), 0)'}\n${rDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(litInline.diagnostics, [])
                const litSaved = unparse({ ...litInline, vars: litInline.vars.filter(item => item.name === 'a') })
                assert.ok(litSaved.includes(expected), `${callee} ${mode} literal-arg inline signal`)
                assert.equal(unparse(compile(litSaved)), litSaved, `${callee} ${mode} literal-arg stable`)

                const rebound = compile([
                    'search synth',
                    'let x = 0.7',
                    'let v = 0.4',
                    'let s = sin(v)',
                    wDecl,
                    rDecl,
                    aDecl,
                    'let x = 0.9',
                    'let v = 0.9',
                    'let s = cos(0.9)',
                    `let w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}`,
                    `let r = ${callee === 'map' ? 'vec2(8, 8)' : 'rgb(0.2, 0.3, 0.4)'}`,
                    stmt,
                    'render(o0)'
                ].join('\n'))
                assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-6) }).includes(expected), `${callee} ${mode} rebound`)

                const shadow = compile([
                    'search synth',
                    'let x = 0.7',
                    'let v = 0.4',
                    'let s = sin(v)',
                    wDecl,
                    rDecl,
                    aDecl,
                    'if (true) {',
                    '  let x = 0.9',
                    '  let v = 0.9',
                    '  let s = cos(0.9)',
                    `  let w = ${callee === 'map' ? 'vec2(9, 9)' : 'rgb(0.9, 0.8, 0.7)'}`,
                    `  let r = ${callee === 'map' ? 'vec2(8, 8)' : 'rgb(0.2, 0.3, 0.4)'}`,
                    `  ${stmt}`,
                    '}',
                    'render(o0)'
                ].join('\n'))
                assert.ok(unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shadow`)

                for (const [idx, renamed] of [[wIdx, 'changedW'], [rIdx, 'changedR'], [amtIdx, 'changedAmt']]) {
                    const edited = compile(`search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\n${wDecl}\n${rDecl}\n${aDecl}\n${stmt}\nrender(o0)`)
                    edited.vars.at(-1).expr.args[idx].name = renamed
                    assert.match(unparse({ ...edited, vars: edited.vars.filter(item => item.name === 'a') }), new RegExp(renamed))
                }

                assert.match(unparse({ ...live, vars: [] }), refPattern)

                const sharedSource = [
                    'search synth',
                    'let x = 0.7',
                    'let v = 0.4',
                    'let s = sin(v)',
                    wDecl,
                    rDecl,
                    aDecl,
                    `part p { if (true) { ${stmt} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n')
                const sharedAgree = compile(sharedSource)
                assert.ok(unparse({ ...sharedAgree, vars: sharedAgree.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shared agree`)

                const conflictW = compile(sharedSource)
                const slotW = inline ? findReturnPlan(conflictW).value.properties.c : findReturnPlan(conflictW).value
                slotW.args[wIdx].args[1].args[0].value = 0.9
                assert.match(unparse({ ...conflictW, vars: conflictW.vars.filter(item => item.name === 'a') }), /\bw\b/)

                const conflictR = compile(sharedSource)
                const slotR = inline ? findReturnPlan(conflictR).value.properties.c : findReturnPlan(conflictR).value
                slotR.args[rIdx].args[0].value = 0.9
                assert.match(unparse({ ...conflictR, vars: conflictR.vars.filter(item => item.name === 'a') }), /\br\b/)

                const conflictAmt = compile(sharedSource)
                const slotAmt = inline ? findReturnPlan(conflictAmt).value.properties.c : findReturnPlan(conflictAmt).value
                slotAmt.args[amtIdx].args[0].value = 0.9
                assert.match(unparse({ ...conflictAmt, vars: conflictAmt.vars.filter(item => item.name === 'a') }), /\bs\b/)
            }
        }
    })

    it('restores multiple signals in paired named operands', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const supported = [
                ['two named signals in one whole alias', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(v)\nlet w = vec2(s, t)\nlet r = vec2(x, 1)\nlet a = map(s, w, r)', 'map(sin(0.4), vec2(sin(0.4), cos(0.4)), vec2(0.7, 1))'],
                ['two inline signals in one whole alias', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(sin(v), cos(v), 0)\nlet r = rgb(x, 1, 0)\nlet a = colorMix(w, r, s)', 'colorMix(rgb(sin(0.4), cos(0.4), 0), rgb(0.7, 1, 0), sin(0.4))'],
                ['named and inline signal in one whole alias', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = vec2(s, cos(v))\nlet r = vec2(x, 1)\nlet a = map(s, w, r)', 'map(sin(0.4), vec2(sin(0.4), cos(0.4)), vec2(0.7, 1))'],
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

    it('excludes deeper expressions, automation, keywords, rgba, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['nested signal in whole map range', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = vec2(0, sin(cos(v)))\nlet r = vec2(x, 1)\nlet a = map(s, w, r)'],
                ['nested signal in second whole map range', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = vec2(0, s)\nlet r = vec2(sin(cos(v)), 1)\nlet a = map(s, w, r)'],
                ['nested signal in second whole colorMix endpoint', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(1, s, 0)\nlet r = rgb(sin(cos(v)), 1, 0)\nlet a = colorMix(w, r, s)'],
                ['nested signal amount with two whole aliases', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = vec2(0, s)\nlet r = vec2(x, 1)\nlet a = map(sin(cos(x)), w, r)'],
                ['automation in whole signal', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet m = midi(channel: 1)\nlet w = vec2(0, sin(m))\nlet r = vec2(x, 1)\nlet a = map(s, w, r)'],
                ['automation amount with two whole aliases', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet m = midi(channel: 1)\nlet w = vec2(0, s)\nlet r = vec2(x, 1)\nlet a = map(m, w, r)'],
                ['keyword snoise in whole signal', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(1, snoise(x: v), 0)\nlet r = rgb(x, 1, 0)\nlet a = colorMix(w, r, s)'],
                ['rgba whole endpoint', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = rgba(1, s, 0, 1)\nlet r = rgb(x, 1, 0)\nlet a = colorMix(w, r, s)'],
                ['four-arg colorMix', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(1, s, 0)\nlet r = rgb(x, 1, 0)\nlet a = colorMix(w, r, s, "hsl")'],
                ['non-finite scalar in whole signal', 'let x = 0.7\nlet bad = 1 / 0\nlet s = sin(0.4)\nlet w = vec2(0, sin(bad))\nlet r = vec2(x, 1)\nlet a = map(s, w, r)']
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
                n => { n.args[1]._varRef = 'other' },
                n => { n.args[1].args[0].value = Infinity },
                n => { n.args[2]._varRef = 'other' },
                n => { n.args[2].args[0].value = Infinity },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = rgb(1, s, 0)\nlet r = rgb(x, 1, 0)\nlet a = colorMix(w, r, s)\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })
})
