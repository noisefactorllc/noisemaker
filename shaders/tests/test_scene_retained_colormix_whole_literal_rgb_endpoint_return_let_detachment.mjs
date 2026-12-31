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

function readReturnColorMix(source, inline = false, key = 'c') {
    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const value = findReturnPlan(active)?.value
    const call = inline ? value?.properties?.[key] : value
    assert.equal(call?.type, 'Call')
    assert.equal(call.name, 'colorMix')
    assert.equal(call.args?.length, 3)
    return call
}

describe('removed whole literal rgb endpoints in retained colorMix declarations', () => {
    const cases = [
        {
            name: 'first endpoint whole rgb alias',
            decls: ['let w = rgb(/* r */ 0.2, 0.3, 1)', 'let a = colorMix(/* ep */ w, rgb(0, 1, 0), 0.4)'],
            verify(call) {
                assert.equal(call.args[0].name, 'rgb')
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [0.2, 0.3, 1])
                assert.equal(call.args[1].name, 'rgb')
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0, 1, 0])
                assert.equal(call.args[2].value, 0.4)
            }
        },
        {
            name: 'second endpoint whole rgb alias',
            decls: ['let w = rgb(0.2, 0.3, 1)', 'let a = colorMix(rgb(1, 0, 0), /* ep */ w, 0.4)'],
            verify(call) {
                assert.equal(call.args[0].name, 'rgb')
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [1, 0, 0])
                assert.equal(call.args[1].name, 'rgb')
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0.2, 0.3, 1])
                assert.equal(call.args[2].value, 0.4)
            }
        },
        {
            name: 'named signal amount with a whole rgb alias',
            decls: ['let t = sin(0.4)', 'let w = rgb(0.2, 0.3, 1)', 'let a = colorMix(/* ep */ w, rgb(0, 1, 0), t)'],
            verify(call) {
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [0.2, 0.3, 1])
                assert.equal(call.args[2].name, 'sin')
                assert.equal(call.args[2].args[0].value, 0.4)
            }
        },
        {
            name: 'inline signal amount with a whole rgb alias',
            decls: ['let v = 0.4', 'let w = rgb(0.2, 0.3, 1)', 'let a = colorMix(/* ep */ w, rgb(0, 1, 0), sin(v))'],
            verify(call) {
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [0.2, 0.3, 1])
                assert.equal(call.args[2].name, 'sin')
                assert.equal(call.args[2].args[0].value, 0.4)
            }
        },
        {
            name: 'inline signal in sibling endpoint',
            decls: ['let v = 0.5', 'let w = rgb(0.2, 0.3, 1)', 'let a = colorMix(/* ep */ w, rgb(sin(v), 1, 0), 0.4)'],
            verify(call) {
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [0.2, 0.3, 1])
                assert.equal(call.args[1].args[0].name, 'sin')
                assert.equal(call.args[1].args[0].args[0].value, 0.5)
                assert.equal(call.args[2].value, 0.4)
            }
        },
        {
            name: 'named component in the sibling endpoint',
            decls: ['let v = 0.5', 'let w = rgb(0.2, 0.3, 1)', 'let a = colorMix(/* ep */ w, rgb(v, 1, 0), 0.4)'],
            verify(call) {
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [0.2, 0.3, 1])
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0.5, 1, 0])
                assert.equal(call.args[2].value, 0.4)
            }
        },
        {
            name: 'paired endpoint whole rgb alias',
            decls: ['let w = rgb(0.2, 0.3, 1)', 'let a = colorMix(/* ep */ w, w, 0.4)'],
            verify(call) {
                assert.equal(call.args[0].name, 'rgb')
                assert.deepEqual(call.args[0].args.map(arg => arg.value), [0.2, 0.3, 1])
                assert.equal(call.args[1].name, 'rgb')
                assert.deepEqual(call.args[1].args.map(arg => arg.value), [0.2, 0.3, 1])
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

                    const keepA = inline ? ['a', 'o'] : ['a']
                    const saved = unparse({ ...original, vars: original.vars.filter(item => keepA.includes(item.name)) })
                    assert.match(saved, refPattern, `${mode} ${scopeName} keeps a`)
                    assert.doesNotMatch(saved, /\bw\b/, `${mode} ${scopeName} drops w`)
                    assert.equal(saved.split('/* ep */').length, 2, `${mode} ${scopeName} keeps comment`)
                    if (entry.decls[0].includes('/* r */')) {
                        assert.equal(saved.split('/* r */').length, 2, `${mode} ${scopeName} keeps inner comment`)
                    }
                    entry.verify(readReturnColorMix(saved, inline))

                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [], `${mode} ${scopeName} reopened`)
                    if (body.includes('maybe(0)')) {
                        assert.equal(findReturnPlan(reopened), null, `${mode} ${scopeName} still skipped`)
                    }
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions, `${mode} ${scopeName} decisions`)
                    assert.equal(unparse(reopened), saved, `${mode} ${scopeName} stable`)
                    assert.equal(unparse(original), live, `${mode} ${scopeName} unmutated`)
                }
            })
        }
    }

    it('preserves partial retention, live edits, signed zero, scope, rebindings, shadows, and shared uses', () => {
        for (const [inline, mode, stmt, refPattern] of [
            [false, 'direct', 'return a', /return a\b/],
            [true, 'inline', 'return { c: a }', /c:\s*a\b/]
        ]) {
            const pair = compile(`search synth\nlet w = rgb(0.2, 0.3, 1)\nlet u = rgb(0.4, 0.5, 0.6)\nlet a = colorMix(w, u, 0.4)\n${stmt}\nrender(o0)`)
            assert.deepEqual(pair.diagnostics, [])
            const keepW = unparse({ ...pair, vars: pair.vars.filter(item => item.name === 'w' || item.name === 'a') })
            assert.match(keepW, /\bw\b/, `${mode} partial keeps w`)
            assert.doesNotMatch(keepW, /\bu\b/, `${mode} partial drops u`)
            const editedPair = readReturnColorMix(keepW.replace('0.2', '0.75'), inline)
            assert.deepEqual(editedPair.args[0].args.map(arg => arg.value), [0.75, 0.3, 1], `${mode} partial live w`)
            assert.deepEqual(editedPair.args[1].args.map(arg => arg.value), [0.4, 0.5, 0.6], `${mode} partial restored u`)

            const live = compile(`search synth\nlet w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)\n${stmt}\nrender(o0)`)
            assert.deepEqual(live.diagnostics, [])
            const editedLive = readReturnColorMix(unparse(live).replace('0.2', '0.8'), inline)
            assert.equal(editedLive.args[0].args[0].value, 0.8, `${mode} live edit`)

            assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['w'] }), /\bw\b/)

            const negZero = compile(`search synth\nlet w = rgb(-0, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)\n${stmt}\nrender(o0)`)
            const negSaved = unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') })
            assert.ok(Object.is(readReturnColorMix(negSaved, inline).args[0].args[0].value, -0), `${mode} -0`)

            const rebound = compile(`search synth\nlet w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)\nlet w = rgb(0.9, 0.8, 0.7)\n${stmt}\nrender(o0)`)
            const reboundSaved = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 0) })
            assert.ok(reboundSaved.includes('let a = colorMix(rgb(0.2, 0.3, 1), rgb(0, 1, 0), 0.4)'), `${mode} rebound:\n${reboundSaved}`)

            const shadow = compile(`search synth\nlet w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)\nif (true) {\n  let w = rgb(0.9, 0.8, 0.7)\n  ${stmt}\n}\nrender(o0)`)
            assert.ok(unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'a') })
                .includes('let a = colorMix(rgb(0.2, 0.3, 1), rgb(0, 1, 0), 0.4)'), `${mode} shadow`)

            const editedDecl = compile(`search synth\nlet w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)\n${stmt}\nrender(o0)`)
            editedDecl.vars.at(-1).expr.args[0].name = 'changed'
            assert.match(unparse({ ...editedDecl, vars: editedDecl.vars.filter(item => item.name === 'a') }), /changed/)

            assert.match(unparse({ ...live, vars: [] }), refPattern)

            const sharedAgree = compile([
                'search synth',
                'let w = rgb(0.2, 0.3, 1)',
                'let a = colorMix(w, rgb(0, 1, 0), 0.4)',
                `part p { if (true) { ${stmt} } }`,
                'maybe(0) { use(p, _id: "first") }',
                'use(p, _id: "second")',
                'render(o0)'
            ].join('\n'))
            const agreeSaved = unparse({ ...sharedAgree, vars: sharedAgree.vars.filter(item => item.name === 'a') })
            assert.ok(agreeSaved.includes('let a = colorMix(rgb(0.2, 0.3, 1), rgb(0, 1, 0), 0.4)'), `${mode} shared agree`)
            assert.match(agreeSaved, refPattern)

            const conflict = compile([
                'search synth',
                'let w = rgb(0.2, 0.3, 1)',
                'let a = colorMix(w, rgb(0, 1, 0), 0.4)',
                `part p { if (true) { ${stmt} } }`,
                'maybe(0) { use(p, _id: "first") }',
                'use(p, _id: "second")',
                'render(o0)'
            ].join('\n'))
            const slot = inline ? findReturnPlan(conflict).value.properties.c : findReturnPlan(conflict).value
            slot.args[0].args[0].value = 0.9
            assert.match(unparse({ ...conflict, vars: conflict.vars.filter(item => item.name === 'a') }), /\bw\b/)
        }
    })

    it('restores the named signal at the start of a removed rgb endpoint', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            const body = 'let v = 0.2\nlet s = sin(v)\nlet w = rgb(s, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)'
            const compiled = compile('search synth\n' + body + '\n' + stmt + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
            assert.ok(saved.includes('let a = colorMix(rgb(sin(0.2), 0.3, 1), rgb(0, 1, 0), 0.4)'), saved)
            assert.equal(unparse(compile(saved)), saved)
        }
    })

    it('excludes inner signals, signal amounts, hex or rgba endpoints, automation, keywords, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['deep inner signal inside w', 'let w = rgb(sin(cos(0.2)), 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)'],
                ['nested signal amount', 'let t = sin(cos(0.4))\nlet w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), t)'],
                ['nested inline signal amount', 'let v = 0.4\nlet w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), sin(cos(v)))'],
                ['hex endpoint alias', 'let w = #3355ff\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)'],
                ['hex sibling endpoint', 'let w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, #00ff00, 0.4)'],
                ['rgba endpoint alias', 'let w = rgba(0.2, 0.3, 1, 0.5)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)'],
                ['rgba sibling endpoint', 'let w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgba(0, 1, 0, 1), 0.4)'],
                ['automation inside w', 'let m = midi(channel: 1)\nlet w = rgb(m, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)'],
                ['keyword amount', 'let w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), amount: 0.4)'],
                ['keyword rgb in w', 'let w = rgb(r: 0.2, g: 0.3, b: 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)'],
                ['four-arg colorMix', 'let w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4, "hsl")'],
                ['non-finite component in w', 'let w = rgb(1 / 0, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)'],
                ['nested inline signal in sibling endpoint', 'let v = 0.5\nlet w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgb(sin(cos(v)), 1, 0), 0.4)']
            ]
            for (const [label, body] of excluded) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], `${inline ? 'inline' : 'direct'} ${label}`)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(saved, /\bw\b/, `expected exclusion for ${inline ? 'inline' : 'direct'} ${label}, got:\n${saved}`)
            }

            for (const mut of [
                n => { n._varRef = 'other' },
                n => { delete n.args[0].args[0] },
                n => { n.args[0].args[0].value = Infinity },
                n => { n.args[0].args[0].value = 0.9 },
                n => { n.args[0]._varRef = 'other' },
                n => { n.args[0].name = 'rgba' },
                n => { n.args[1].args[1].value = 0.9 },
                n => { n.args[2].value = 0.9 },
                n => { n.args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet w = rgb(0.2, 0.3, 1)\nlet a = colorMix(w, rgb(0, 1, 0), 0.4)\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })
})
