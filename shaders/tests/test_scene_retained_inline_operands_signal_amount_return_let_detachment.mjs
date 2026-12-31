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

describe('retained map and colorMix with inline operands and signal amounts', () => {
    const scopes = [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) {\n  RETURN\n}'],
        ['active maybe', 'maybe(1) {\n  RETURN\n}'],
        ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
        ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
        ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
    ]

    const op1Variants = [
        ['(s,t)', '/* a0 */ s', '/* a1 */ t', 'sin', [0.4], 'cos', [0.7]],
        ['(s,cos(x))', '/* a0 */ s', 'cos(/* a1arg */ x)', 'sin', [0.4], 'cos', [0.7]],
        ['(s,x)', '/* a0 */ s', '/* a1 */ x', 'sin', [0.4], null, [0.7]],
        ['(snoise,x)', 'snoise(1, /* a0arg */ v)', '/* a1 */ x', 'snoise', [1, 0.4], null, [0.7]],
        ['(x,1)', '/* a0 */ x', '1', null, [0.7], null, [1]]
    ]

    const op2Variants = [
        ['(0,1)', '0', '1', null, [0]],
        ['(x,1)', '/* b0 */ x', '1', null, [0.7]],
        ['(s,1)', '/* b0 */ s', '1', 'sin', [0.4]],
        ['(sin(v),1)', 'sin(/* b0arg */ v)', '1', 'sin', [0.4]]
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
            it(`restores all ${callee} inline-operand + signal-amount combinations in ${mode} returns across scopes and orders`, () => {
                let orderToggle = 0
                for (const [n1, c0, c1, fn0, args0, fn1, args1] of op1Variants) {
                    for (const [n2, d0, d1, dfn0, dargs0] of op2Variants) {
                        for (const [aName, amtExpr, aFn, aArgs] of amountVariants) {
                            const reversed = (orderToggle++ % 2) === 1
                            const op1 = callee === 'map'
                                ? `vec2(${c0}, ${c1})`
                                : `rgb(${c0}, ${c1}, /* op1lit */ 0)`
                            const op2 = callee === 'map'
                                ? `vec2(${d0}, ${d1})`
                                : `rgb(${d0}, ${d1}, /* op2lit */ 0)`
                            const aDecl = callee === 'map'
                                ? (reversed
                                    ? `let a = map(${amtExpr}, ${op2}, ${op1})`
                                    : `let a = map(${amtExpr}, ${op1}, ${op2})`)
                                : (reversed
                                    ? `let a = colorMix(${op2}, ${op1}, ${amtExpr})`
                                    : `let a = colorMix(${op1}, ${op2}, ${amtExpr})`)
                            const idx1 = callee === 'map' ? (reversed ? 2 : 1) : (reversed ? 1 : 0)
                            const idx2 = callee === 'map' ? (reversed ? 1 : 2) : (reversed ? 0 : 1)
                            const amtIdx = callee === 'map' ? 0 : 2
                            const tag = `${callee} ${mode} op1:${n1} op2:${n2} amt:${aName} rev:${reversed}`

                            for (const [scopeName, body] of scopes) {
                                const source = [
                                    'search synth',
                                    'let x = 0.7',
                                    'let v = 0.4',
                                    'let s = sin(/* sarg */ v)',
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
                                assert.doesNotMatch(saved, /\b(x|v|s|t)\b/, `${tag} ${scopeName} drops deps:\n${saved}`)

                                const call = readReturnCall(saved, callee, inline)
                                assert.equal(call.args[amtIdx].name, aFn, `${tag} ${scopeName} amt fn`)
                                assert.deepEqual(call.args[amtIdx].args.map(arg => arg.value), aArgs, `${tag} ${scopeName} amt args`)
                                if (fn0 === null) {
                                    assert.equal(call.args[idx1].args[0].value, args0[0], `${tag} ${scopeName} op1 c0 scalar`)
                                } else {
                                    assert.equal(call.args[idx1].args[0].name, fn0, `${tag} ${scopeName} op1 c0 fn`)
                                    assert.deepEqual(call.args[idx1].args[0].args.map(arg => arg.value), args0, `${tag} ${scopeName} op1 c0 args`)
                                }
                                if (fn1 === null) {
                                    assert.equal(call.args[idx1].args[1].value, args1[0], `${tag} ${scopeName} op1 c1 scalar`)
                                } else {
                                    assert.equal(call.args[idx1].args[1].name, fn1, `${tag} ${scopeName} op1 c1 fn`)
                                    assert.deepEqual(call.args[idx1].args[1].args.map(arg => arg.value), args1, `${tag} ${scopeName} op1 c1 args`)
                                }
                                if (dfn0 === null) {
                                    assert.equal(call.args[idx2].args[0].value, dargs0[0], `${tag} ${scopeName} op2 d0 scalar`)
                                } else {
                                    assert.equal(call.args[idx2].args[0].name, dfn0, `${tag} ${scopeName} op2 d0 fn`)
                                    assert.deepEqual(call.args[idx2].args[0].args.map(arg => arg.value), dargs0, `${tag} ${scopeName} op2 d0 args`)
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
        for (const [callee, aDecl, expected, amtIdx, idx1, idx2] of [
            [
                'map',
                'let a = map(s, vec2(s, t), vec2(x, 1))',
                'let a = map(sin(0.4), vec2(sin(0.4), cos(0.7)), vec2(0.7, 1))',
                0,
                1,
                2
            ],
            [
                'colorMix',
                'let a = colorMix(rgb(s, t, 0), rgb(x, 1, 0), s)',
                'let a = colorMix(rgb(sin(0.4), cos(0.7), 0), rgb(0.7, 1, 0), sin(0.4))',
                2,
                0,
                1
            ]
        ]) {
            for (const [inline, mode, stmt, refPattern] of [
                [false, 'direct', 'return a', /return a\b/],
                [true, 'inline', 'return { c: a }', /c:\s*a\b/]
            ]) {
                const live = compile(`search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\n${aDecl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(live.diagnostics, [])
                assert.ok(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} restore`)

                const keepVA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 'v') })
                assert.match(keepVA, /\bv\b/)
                assert.doesNotMatch(keepVA, /\b(x|s|t)\b/)
                const editedV = readReturnCall(keepVA.replace('v = 0.4', 'v = 0.9'), callee, inline)
                assert.equal(editedV.args[amtIdx].args[0].value, 0.9, `${callee} ${mode} partial v amt`)
                assert.equal(editedV.args[idx1].args[0].args[0].value, 0.9, `${callee} ${mode} partial v c0`)
                assert.equal(editedV.args[idx2].args[0].value, 0.7, `${callee} ${mode} partial v d0`)

                const keepXA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 'x') })
                assert.match(keepXA, /\bx\b/)
                assert.doesNotMatch(keepXA, /\b(v|s|t)\b/)
                const editedX = readReturnCall(keepXA.replace('x = 0.7', 'x = 0.25'), callee, inline)
                assert.equal(editedX.args[idx1].args[1].args[0].value, 0.25, `${callee} ${mode} partial x c1`)
                assert.equal(editedX.args[idx2].args[0].value, 0.25, `${callee} ${mode} partial x d0`)

                const keepSA = unparse({ ...live, vars: live.vars.filter(item => item.name === 'a' || item.name === 's' || item.name === 'v') })
                assert.match(keepSA, /\bs\b/)
                assert.doesNotMatch(keepSA, /\b(x|t)\b/)
                const editedS = readReturnCall(keepSA.replace('sin(v)', 'tan(v)'), callee, inline)
                assert.equal(editedS.args[amtIdx].name, 'tan', `${callee} ${mode} partial s amt`)
                assert.equal(editedS.args[idx1].args[0].name, 'tan', `${callee} ${mode} partial s c0`)

                for (const name of ['s', 't', 'v', 'x']) {
                    assert.match(
                        unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: [name] }),
                        new RegExp(`\\b${name}\\b`),
                        `${callee} ${mode} visible ${name}`
                    )
                }

                const negZero = compile(`search synth\nlet x = -0\nlet v = -0\nlet s = sin(v)\nlet t = cos(x)\n${aDecl}\n${stmt}\nrender(o0)`)
                const negCall = readReturnCall(unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') }), callee, inline)
                assert.ok(Object.is(negCall.args[amtIdx].args[0].value, -0), `${callee} ${mode} -0 amt`)
                assert.ok(Object.is(negCall.args[idx1].args[0].args[0].value, -0), `${callee} ${mode} -0 c0`)
                assert.ok(Object.is(negCall.args[idx2].args[0].value, -0), `${callee} ${mode} -0 d0`)

                const rebound = compile([
                    'search synth',
                    'let x = 0.7',
                    'let v = 0.4',
                    'let s = sin(v)',
                    'let t = cos(x)',
                    aDecl,
                    'let x = 0.9',
                    'let v = 0.9',
                    'let s = cos(0.9)',
                    'let t = sin(0.9)',
                    stmt,
                    'render(o0)'
                ].join('\n'))
                assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-5) }).includes(expected), `${callee} ${mode} rebound`)

                const shadow = compile([
                    'search synth',
                    'let x = 0.7',
                    'let v = 0.4',
                    'let s = sin(v)',
                    'let t = cos(x)',
                    aDecl,
                    'if (true) {',
                    '  let x = 0.9',
                    '  let v = 0.9',
                    '  let s = cos(0.9)',
                    '  let t = sin(0.9)',
                    `  ${stmt}`,
                    '}',
                    'render(o0)'
                ].join('\n'))
                assert.ok(unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'a') }).includes(expected), `${callee} ${mode} shadow`)

                const editedAmt = compile(`search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\n${aDecl}\n${stmt}\nrender(o0)`)
                editedAmt.vars.at(-1).expr.args[amtIdx].name = 'changedAmt'
                assert.match(unparse({ ...editedAmt, vars: editedAmt.vars.filter(item => item.name === 'a') }), /changedAmt/)

                assert.match(unparse({ ...live, vars: [] }), refPattern)

                const sharedSource = [
                    'search synth',
                    'let x = 0.7',
                    'let v = 0.4',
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

                const conflictC0 = compile(sharedSource)
                const slotC0 = inline ? findReturnPlan(conflictC0).value.properties.c : findReturnPlan(conflictC0).value
                slotC0.args[idx1].args[0].args[0].value = 0.9
                assert.match(unparse({ ...conflictC0, vars: conflictC0.vars.filter(item => item.name === 'a') }), /\bs\b/)

                const conflictD0 = compile(sharedSource)
                const slotD0 = inline ? findReturnPlan(conflictD0).value.properties.c : findReturnPlan(conflictD0).value
                slotD0.args[idx2].args[0].value = 0.9
                assert.match(unparse({ ...conflictD0, vars: conflictD0.vars.filter(item => item.name === 'a') }), /\bx\b/)

                const conflictAmt = compile(sharedSource)
                const slotAmt = inline ? findReturnPlan(conflictAmt).value.properties.c : findReturnPlan(conflictAmt).value
                slotAmt.args[amtIdx].args[0].value = 0.9
                assert.match(unparse({ ...conflictAmt, vars: conflictAmt.vars.filter(item => item.name === 'a') }), /\bs\b/)
            }
        }
    })

    it('excludes deeper calls, automation, keywords, rgba with deps, four-arg colorMix, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['nested signal inside inline map range', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet a = map(s, vec2(0, sin(cos(v))), vec2(x, 1))'],
                ['nested signal inside inline colorMix endpoint', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet a = colorMix(rgb(1, sin(cos(v)), 0), rgb(x, 1, 0), s)'],
                ['nested signal amount with inline operands', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet a = map(sin(cos(x)), vec2(0, s), vec2(x, 1))'],
                ['automation in inline operand signal', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet m = midi(channel: 1)\nlet a = map(s, vec2(0, sin(m)), vec2(x, 1))'],
                ['automation amount with inline operands', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet m = midi(channel: 1)\nlet a = map(m, vec2(0, s), vec2(x, 1))'],
                ['keyword snoise in inline operand', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet a = colorMix(rgb(1, snoise(x: v), 0), rgb(x, 1, 0), s)'],
                ['rgba inline endpoint with signal dependency', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet a = colorMix(rgba(1, s, 0, 1), rgb(x, 1, 0), s)'],
                ['four-arg colorMix', 'let x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet a = colorMix(rgb(1, s, 0), rgb(x, 1, 0), s, "hsl")'],
                ['non-finite scalar in inline operand signal', 'let x = 0.7\nlet bad = 1 / 0\nlet s = sin(0.4)\nlet a = map(s, vec2(0, sin(bad)), vec2(x, 1))']
            ]
            for (const [label, body] of excluded) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], `${inline ? 'inline' : 'direct'} ${label}`)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(saved, /\b(s|x|m|v|bad)\b/, `expected exclusion for ${inline ? 'inline' : 'direct'} ${label}, got:\n${saved}`)
            }

            for (const mut of [
                n => { n._varRef = 'other' },
                n => { delete n.args[0].args[0].args[0] },
                n => { n.args[0].args[0].args[0].value = Infinity },
                n => { n.args[0].args[1]._varRef = 'other' },
                n => { n.args[0].args[1].name = 'sin' },
                n => { n.args[1].args[0].value = Infinity },
                n => { n.args[2]._varRef = 'other' },
                n => { n.args[2].args[0].value = Infinity },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\nlet a = colorMix(rgb(s, t, 0), rgb(x, 1, 0), s)\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bs\b/)
            }
        }
    })
})
