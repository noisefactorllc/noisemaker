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

describe('removed named signal in retained map range and colorMix endpoint components', () => {
    const cases = [
        {
            name: 'map range component named sin(v)',
            callee: 'map',
            decls: ['let v = 0.4', 'let w = sin(v)', 'let a = map(0.5, vec2(0, /* sig */ w), vec2(0, 1))'],
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[1].name, 'vec2')
                assert.equal(call.args[1].args[1].name, 'sin')
                assert.equal(call.args[1].args[1].args[0].value, expectedV)
            }
        },
        {
            name: 'map second range component named snoise(1, v)',
            callee: 'map',
            decls: ['let v = 0.4', 'let w = snoise(1, v)', 'let a = map(0.5, vec2(0, 1), vec2(/* sig */ w, 2))'],
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[2].name, 'vec2')
                assert.equal(call.args[2].args[0].name, 'snoise')
                assert.equal(call.args[2].args[0].args[0].value, 1)
                assert.equal(call.args[2].args[0].args[1].value, expectedV)
            }
        },
        {
            name: 'colorMix first rgb endpoint component named sin(v)',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let w = sin(v)', 'let a = colorMix(rgb(1, /* sig */ w, 0), rgb(0, 1, 0), 0.4)'],
            verify(call, expectedV = 0.4) {
                assert.equal(call.args[0].name, 'rgb')
                assert.equal(call.args[0].args[1].name, 'sin')
                assert.equal(call.args[0].args[1].args[0].value, expectedV)
            }
        },
        {
            name: 'colorMix second rgb endpoint component named snoise(1, v)',
            callee: 'colorMix',
            decls: ['let v = 0.4', 'let w = snoise(1, v)', 'let a = colorMix(rgb(1, 0, 0), rgb(0, 1, /* sig */ w), 0.4)'],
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
                    assert.equal(saved.split('/* sig */').length, 2, `${mode} ${scopeName} keeps comment`)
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

    it('preserves live edits, signed zero, declaration scope, local shadows, and shared uses', () => {
        for (const [callee, decl, literalExpected, outerIdx, innerIdx] of [
            ['map', 'let a = map(0.5, vec2(0, w), vec2(0, 1))', 'let a = map(0.5, vec2(0, sin(0.4)), vec2(0, 1))', 1, 1],
            ['colorMix', 'let a = colorMix(rgb(1, w, 0), rgb(0, 1, 0), 0.4)', 'let a = colorMix(rgb(1, sin(0.4), 0), rgb(0, 1, 0), 0.4)', 0, 1]
        ]) {
            for (const [inline, mode, stmt, refPattern] of [
                [false, 'direct', 'return a', /return a\b/],
                [true, 'inline', 'return { c: a }', /c:\s*a\b/]
            ]) {
                const live = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\n${decl}\n${stmt}\nrender(o0)`)
                assert.deepEqual(live.diagnostics, [])
                const edited = readReturnCall(unparse(live).replace('v = 0.4', 'v = 0.7'), callee, inline)
                assert.equal(edited.args[outerIdx].args[innerIdx].args[0].value, 0.7, `${callee} ${mode} live`)

                assert.match(unparse({ ...live, vars: live.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['w'] }), /\bw\b/)

                const negZero = compile(`search synth\nlet v = -0\nlet w = sin(v)\n${decl}\n${stmt}\nrender(o0)`)
                const negSaved = unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') })
                const negCall = readReturnCall(negSaved, callee, inline)
                assert.ok(Object.is(negCall.args[outerIdx].args[innerIdx].args[0].value, -0), `${callee} ${mode} -0`)

                const rebound = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\n${decl}\nlet w = cos(0.9)\n${stmt}\nrender(o0)`)
                const reboundSaved = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 0 && i !== 1) })
                assert.ok(reboundSaved.includes(literalExpected), `${callee} ${mode} rebound:\n${reboundSaved}`)

                const laterV = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\n${decl}\nlet v = 0.9\n${stmt}\nrender(o0)`)
                const laterVSaved = unparse({ ...laterV, vars: laterV.vars.filter((_, i) => i !== 0 && i !== 1) })
                assert.ok(laterVSaved.includes(literalExpected), `${callee} ${mode} laterV:\n${laterVSaved}`)

                const shadowW = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\n${decl}\nif (true) {\n  let w = cos(0.9)\n  ${stmt}\n}\nrender(o0)`)
                assert.ok(unparse({ ...shadowW, vars: shadowW.vars.filter(item => item.name === 'a') }).includes(literalExpected), `${callee} ${mode} shadowW`)

                const shadowV = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\n${decl}\nif (true) {\n  let v = 0.9\n  ${stmt}\n}\nrender(o0)`)
                assert.ok(unparse({ ...shadowV, vars: shadowV.vars.filter(item => item.name === 'a') }).includes(literalExpected), `${callee} ${mode} shadowV`)

                const litW = compile(`search synth\nlet w = sin(0.4)\n${decl}\n${stmt}\nrender(o0)`)
                assert.ok(unparse({ ...litW, vars: litW.vars.filter(item => item.name === 'a') }).includes(literalExpected))

                const litWTampered = compile(`search synth\nlet w = sin(0.4)\n${decl}\n${stmt}\nrender(o0)`)
                const litTarget = inline ? findReturnPlan(litWTampered).value.properties.c : findReturnPlan(litWTampered).value
                litTarget.args[outerIdx].args[innerIdx].args[0].value = 0.7
                assert.match(unparse({ ...litWTampered, vars: litWTampered.vars.filter(item => item.name === 'a') }), /\bw\b/)

                const editedDecl = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\n${decl}\n${stmt}\nrender(o0)`)
                editedDecl.vars.at(-1).expr.args[outerIdx].args[innerIdx].name = 'changed'
                assert.match(unparse({ ...editedDecl, vars: editedDecl.vars.filter(item => item.name === 'a') }), /changed/)

                assert.match(unparse({ ...live, vars: [] }), refPattern)

                const sharedAgree = compile([
                    'search synth',
                    'let v = 0.4',
                    'let w = sin(v)',
                    decl,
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
                    'let w = sin(v)',
                    decl,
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

    it('restores named signals in removed vec2 ranges and rgb endpoints', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            for (const [body, expected] of [
                ['let r = vec2(0, w)\nlet a = map(0.5, r, vec2(0, 1))', 'map(0.5, vec2(0, sin(0.4)), vec2(0, 1))'],
                ['let c1 = rgb(1, w, 0)\nlet a = colorMix(c1, rgb(0, 1, 0), 0.4)', 'colorMix(rgb(1, sin(0.4), 0), rgb(0, 1, 0), 0.4)']
            ]) {
                const compiled = compile('search synth\nlet v = 0.4\nlet w = sin(v)\n' + body + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), saved)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('restores simultaneous amount and inline operand signals', () => {
        for (const stmt of ['return a', 'return { c: a }']) {
            for (const [body, expected] of [
                ['let a = map(w, vec2(0, w), vec2(0, 1))', 'map(sin(0.4), vec2(0, sin(0.4)), vec2(0, 1))'],
                ['let a = colorMix(rgb(1, w, 0), rgb(0, 1, 0), w)', 'colorMix(rgb(1, sin(0.4), 0), rgb(0, 1, 0), sin(0.4))']
            ]) {
                const compiled = compile('search synth\nlet v = 0.4\nlet w = sin(v)\n' + body + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = ' + expected), saved)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('restores a named component with a signal input in either operand type', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            for (const [name, index, expr] of [
                ['map', 1, 'map(0.5, vec2(0, w), vec2(0, 1))'],
                ['colorMix', 0, 'colorMix(rgb(1, w, 0), rgb(0, 1, 0), 0.4)']
            ]) {
                const compiled = compile(`search synth\nlet v = 0.4\nlet u = sin(v)\nlet w = cos(u)\nlet a = ${expr}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                const component = readReturnCall(saved, name, inline).args[index].args[1]
                assert.equal(component.name, 'cos')
                assert.equal(component.args[0].name, 'sin')
                assert.equal(component.args[0].args[0].value, 0.4)
                assert.equal(unparse(compile(saved)), saved)
            }
        }
    })

    it('excludes deeper chains, automation, keywords, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['deep inline signal inside map range', 'let v = 0.4\nlet a = map(0.5, vec2(0, sin(cos(v))), vec2(0, 1))', /\bv\b/],
                ['deep inline signal inside colorMix rgb endpoint', 'let v = 0.4\nlet a = colorMix(rgb(1, sin(cos(v)), 0), rgb(0, 1, 0), 0.4)', /\bv\b/],
                ['hex endpoint with rgb w', 'let v = 0.4\nlet w = sin(v)\nlet a = colorMix(rgb(1, w, 0), #00ff00, 0.4)', /\bw\b/],
                ['rgba endpoint with w', 'let v = 0.4\nlet w = sin(v)\nlet a = colorMix(rgba(1, w, 0, 1), rgb(0, 1, 0), 0.4)', /\bw\b/],
                ['deeper signal chain in map range', 'let v = 0.4\nlet u = sin(v)\nlet z = sin(u)\nlet w = cos(z)\nlet a = map(0.5, vec2(0, w), vec2(0, 1))', /\bw\b/],
                ['deeper signal chain in colorMix endpoint', 'let v = 0.4\nlet u = sin(v)\nlet z = sin(u)\nlet w = cos(z)\nlet a = colorMix(rgb(1, w, 0), rgb(0, 1, 0), 0.4)', /\bw\b/],
                ['nested signal in w for map range', 'let v = 0.4\nlet w = sin(cos(v))\nlet a = map(0.5, vec2(0, w), vec2(0, 1))', /\bw\b/],
                ['automation input in w', 'let m = midi(channel: 3)\nlet w = sin(m)\nlet a = map(0.5, vec2(0, w), vec2(0, 1))', /\bw\b/],
                ['keyword snoise in w', 'let v = 0.4\nlet w = snoise(x: v)\nlet a = colorMix(rgb(1, w, 0), rgb(0, 1, 0), 0.4)', /\bw\b/],
                ['non-finite scalar in w', 'let bad = 1 / 0\nlet w = sin(bad)\nlet a = map(0.5, vec2(0, w), vec2(0, 1))', /\bw\b/],
                ['four-arg colorMix with endpoint signal', 'let v = 0.4\nlet w = sin(v)\nlet a = colorMix(rgb(1, w, 0), rgb(0, 1, 0), 0.4, "hsl")', /\bw\b/],
                ['keyword map range with signal', 'let v = 0.4\nlet w = sin(v)\nlet a = map(0.5, vec2(x: 0, y: w), vec2(0, 1))', /\bw\b/],
                ['keyword colorMix rgb endpoint with signal', 'let v = 0.4\nlet w = sin(v)\nlet a = colorMix(rgb(r: 1, g: w, b: 0), rgb(0, 1, 0), 0.4)', /\bw\b/]
            ]
            for (const [label, body, pattern] of excluded) {
                const compiled = compile(`search synth\n${body}\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], `${inline ? 'inline' : 'direct'} ${label}`)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(saved, pattern, `expected exclusion for ${inline ? 'inline' : 'direct'} ${label}, got:\n${saved}`)
            }

            const tampered = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\nlet a = map(0.5, vec2(0, w), vec2(0, 1))\n${stmt}\nrender(o0)`)
            const target = inline ? findReturnPlan(tampered).value.properties.c : findReturnPlan(tampered).value
            target._varRef = 'other'
            assert.match(unparse({ ...tampered, vars: tampered.vars.filter(item => item.name === 'a') }), /\bw\b/)

            for (const mut of [
                n => { delete n.args[0].args[1].args[0] },
                n => { n.args[0].args[1].args[0].value = Infinity },
                n => { n.args[0].args[1]._varRef = 'other' },
                n => { n.args[0].args[1].name = 'cos' },
                n => { n.args[0].args.length = 4 }
            ]) {
                const bad = compile(`search synth\nlet v = 0.4\nlet w = sin(v)\nlet a = colorMix(rgb(1, w, 0), rgb(0, 1, 0), 0.4)\n${stmt}\nrender(o0)`)
                const node = inline ? findReturnPlan(bad).value.properties.c : findReturnPlan(bad).value
                mut(node)
                assert.match(unparse({ ...bad, vars: bad.vars.filter(item => item.name === 'a') }), /\bw\b/)
            }
        }
    })
})
