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

function readReturnCall(source, name, argCount, inline = false, key = 'c') {
    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const value = findReturnPlan(active)?.value
    const call = inline ? value?.properties?.[key] : value
    assert.equal(call?.type, 'Call')
    assert.equal(call.name, name)
    assert.equal(call.args?.length, argCount)
    return call
}

describe('surviving aliases of flat positional literal calls in direct and inline returns', () => {
    const cases = [
        ['rgb(0.3, 1, 0)', 'rgb', [0.3, 1, 0]],
        ['rgba(0.3, 1, 0, 1)', 'rgba', [0.3, 1, 0, 1]],
        ['hsl(0.2, 0.5, 0.8)', 'hsl', [0.2, 0.5, 0.8]],
        ['vec2(1, 2)', 'vec2', [1, 2]],
        ['vec3(0, 1, 0.5)', 'vec3', [0, 1, 0.5]],
        ['vec4(0, 1, 0.5, 1)', 'vec4', [0, 1, 0.5, 1]],
        ['sin(0.5)', 'sin', [0.5]],
        ['snoise(1, 0.5)', 'snoise', [1, 0.5]]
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
        it(`restores surviving flat positional literal call aliases in ${mode} returns across all scopes`, () => {
            for (const [expr, callee, values] of cases) {
                for (const [scopeName, body] of scopes) {
                    const source = [
                        'search synth',
                        `let v = ${expr}`,
                        'let a = /* keep */ v',
                        ...(inline ? ['let o = 5'] : []),
                        body.replace('RETURN', wrap),
                        'render(o0)'
                    ].join('\n')
                    const original = compile(source)
                    assert.deepEqual(original.diagnostics, [], `${mode} ${expr} ${scopeName}`)

                    const live = unparse(original)
                    assert.match(live, /let a =[\s\S]*\bv\b/, `${mode} ${expr} ${scopeName} live`)
                    assert.equal(live.split('/* keep */').length, 2, `${mode} ${expr} ${scopeName} live comment`)

                    const keepNames = inline ? ['a', 'o'] : ['a']
                    const saved = unparse({ ...original, vars: original.vars.filter(item => keepNames.includes(item.name)) })
                    assert.match(saved, refPattern, `${mode} ${expr} ${scopeName} keeps a`)
                    assert.equal(saved.split('/* keep */').length, 2, `${mode} ${expr} ${scopeName} keeps comment`)
                    assert.ok(saved.includes(expr), `${mode} ${expr} ${scopeName} restores call:\n${saved}`)
                    assert.doesNotMatch(saved, /\bv\b/, `${mode} ${expr} ${scopeName} drops v`)

                    const call = readReturnCall(saved, callee, values.length, inline)
                    assert.deepEqual(call.args.map(arg => arg.value), values, `${mode} ${expr} ${scopeName} values`)

                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [], `${mode} ${expr} ${scopeName} reopened`)
                    if (body.includes('maybe(0)')) {
                        assert.equal(findReturnPlan(reopened), null, `${mode} ${expr} ${scopeName} still skipped`)
                    }
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions, `${mode} ${expr} ${scopeName} decisions`)
                    assert.equal(unparse(reopened), saved, `${mode} ${expr} ${scopeName} stable`)
                    assert.equal(unparse(original), live, `${mode} ${expr} ${scopeName} unmutated`)
                }
            }
        })
    }

    it('preserves live edits, signed zero, declaration scope, rebindings, local shadows, and shared uses', () => {
        for (const [inline, mode, stmt, refPattern] of [
            [false, 'direct', 'return a', /return a\b/],
            [true, 'inline', 'return { c: a }', /c:\s*a\b/]
        ]) {
            const liveProg = compile(`search synth\nlet v = rgb(0.3, 1, 0)\nlet a = v\n${stmt}\nrender(o0)`)
            assert.deepEqual(liveProg.diagnostics, [])
            const edited = readReturnCall(unparse(liveProg).replace('0.3', '0.75'), 'rgb', 3, inline)
            assert.equal(edited.args[0].value, 0.75, `${mode} live edit`)

            const negZero = compile(`search synth\nlet v = vec2(-0, 2)\nlet a = v\n${stmt}\nrender(o0)`)
            assert.deepEqual(negZero.diagnostics, [])
            const negSaved = unparse({ ...negZero, vars: negZero.vars.filter(item => item.name === 'a') })
            assert.ok(Object.is(readReturnCall(negSaved, 'vec2', 2, inline).args[0].value, -0), `${mode} -0`)

            const rebound = compile(`search synth\nlet v = vec2(1, 2)\nlet a = v\nlet v = vec2(9, 9)\n${stmt}\nrender(o0)`)
            assert.deepEqual(rebound.diagnostics, [])
            const reboundSaved = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 0) })
            assert.ok(reboundSaved.includes('let a = vec2(1, 2)'), `${mode} rebound:\n${reboundSaved}`)
            assert.deepEqual(compile(reboundSaved).diagnostics, [])

            const local = compile(`search synth\nlet v = sin(0.5)\nlet a = v\nif (true) {\n  let a = cos(0.2)\n  ${stmt}\n}\nrender(o0)`)
            assert.deepEqual(local.diagnostics, [])
            const localSaved = unparse({ ...local, vars: local.vars.filter(item => item.name === 'a') })
            assert.match(localSaved, /let a = v/, `${mode} shadowed local a does not claim outer binding`)

            const keepVisible = compile(`search synth\nlet v = rgb(0.3, 1, 0)\nlet a = v\n${stmt}\nrender(o0)`)
            assert.match(unparse({ ...keepVisible, vars: keepVisible.vars.filter(item => item.name === 'a') }, {}, { visibleLets: ['v'] }), /let a = v\b/)

            const commented = compile(`search synth\nlet v = rgb(/* r */ 0.3, 1, 0)\nlet a = /* alias */ v\n${stmt}\nrender(o0)`)
            const commentSaved = unparse({ ...commented, vars: commented.vars.filter(item => item.name === 'a') })
            assert.match(commentSaved, /\/\* alias \*\//)
            assert.match(commentSaved, /\/\* r \*\/\s*0\.3/)
            assert.deepEqual(compile(commentSaved).diagnostics, [])

            const sharedAgree = compile([
                'search synth',
                'let v = snoise(1, 0.5)',
                'let a = v',
                `part p { if (true) { ${stmt} } }`,
                'maybe(0) { use(p, _id: "first") }',
                'use(p, _id: "second")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(sharedAgree.diagnostics, [])
            const agreeSaved = unparse({ ...sharedAgree, vars: sharedAgree.vars.filter(item => item.name === 'a') })
            assert.ok(agreeSaved.includes('let a = snoise(1, 0.5)'), `${mode} shared agree:\n${agreeSaved}`)
            assert.match(agreeSaved, refPattern)

            const sharedConflict = compile([
                'search synth',
                'let v = vec2(1, 2)',
                'let a = v',
                `part p { if (true) { ${stmt} } }`,
                'maybe(0) { use(p, _id: "first") }',
                'use(p, _id: "second")',
                'render(o0)'
            ].join('\n'))
            const conflictTarget = inline ? findReturnPlan(sharedConflict).value.properties.c : findReturnPlan(sharedConflict).value
            conflictTarget.args[0].value = 9
            assert.match(unparse({ ...sharedConflict, vars: sharedConflict.vars.filter(item => item.name === 'a') }), /let a = v\b/)
        }
    })

    it('excludes nested calls, scalar inputs, map, colorMix, automation, named inputs, and malformed plans', () => {
        for (const [inline, stmt] of [[false, 'return a'], [true, 'return { c: a }']]) {
            const excluded = [
                ['nested signal in rgb', 'let v = rgb(sin(0.5), 1, 0)'],
                ['nested signal in vec2', 'let v = vec2(sin(0.5), 2)'],
                ['nested signal in sin', 'let v = sin(cos(0.5))'],
                ['scalar ref inside rgb', 'let x = 0.3\nlet v = rgb(x, 1, 0)'],
                ['scalar ref inside vec2', 'let x = 1\nlet v = vec2(x, 2)'],
                ['scalar ref inside sin', 'let x = 0.5\nlet v = sin(x)'],
                ['map call', 'let v = map(0.5, vec2(0, 1), vec2(2, 3))'],
                ['colorMix hex call', 'let v = colorMix(#000000, #ffffff, 0.5)'],
                ['colorMix rgb call', 'let v = colorMix(rgb(1, 0, 0), rgb(0, 1, 0), 0.5)'],
                ['osc automation', 'let v = osc(sin, 1)'],
                ['audio automation', 'let v = audio(low)'],
                ['midi automation', 'let v = midi(channel: 3)'],
                ['keyword hsl', 'let v = hsl(h: 0.2, s: 0.5, l: 0.8)'],
                ['keyword snoise', 'let v = snoise(x: 0.5)'],
                ['non-finite literal', 'let v = sin(1 / 0)'],
                ['rand call', 'let v = rand(0, 1)'],
                ['pick call', 'let v = pick(0.1, 0.9)']
            ]

            for (const [label, decl] of excluded) {
                const compiled = compile(`search synth\n${decl}\nlet a = v\n${stmt}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [], `${inline ? 'inline' : 'direct'} ${label}`)
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
                assert.match(saved, /let a = v\b/, `expected exclusion for ${inline ? 'inline' : 'direct'} ${label}, got:\n${saved}`)
            }

            const twoHop = compile(`search synth\nlet v = rgb(0.3, 1, 0)\nlet b = v\nlet a = b\n${stmt}\nrender(o0)`)
            assert.match(unparse({ ...twoHop, vars: twoHop.vars.filter(item => item.name === 'a') }), /let a = b\b/)

            const nestedObj = compile('search synth\nlet v = vec2(1, 2)\nlet a = v\nreturn { inner: { c: a } }\nrender(o0)')
            assert.match(unparse({ ...nestedObj, vars: nestedObj.vars.filter(item => item.name === 'a') }), /let a = v\b/)

            const editedDecl = compile(`search synth\nlet v = rgb(0.3, 1, 0)\nlet a = v\n${stmt}\nrender(o0)`)
            editedDecl.vars[1].expr.name = 'changed'
            assert.match(unparse({ ...editedDecl, vars: editedDecl.vars.filter(item => item.name === 'a') }), /let a = changed\b/)

            const renamedRet = compile(`search synth\nlet v = rgb(0.3, 1, 0)\nlet a = v\n${stmt}\nrender(o0)`)
            const retSrc = findReturnPlan(renamedRet).source.value
            if (inline) retSrc.properties.c.name = 'other'
            else retSrc.name = 'other'
            assert.match(unparse({ ...renamedRet, vars: renamedRet.vars.filter(item => item.name === 'a') }), /let a = v\b/)

            const tampered = compile(`search synth\nlet v = vec2(1, 2)\nlet a = v\n${stmt}\nrender(o0)`)
            const target = inline ? findReturnPlan(tampered).value.properties.c : findReturnPlan(tampered).value
            target._varRef = 'other'
            assert.match(unparse({ ...tampered, vars: tampered.vars.filter(item => item.name === 'a') }), /let a = v\b/)

            const sparse = compile(`search synth\nlet v = rgb(0.3, 1, 0)\nlet a = v\n${stmt}\nrender(o0)`)
            const sparseTarget = inline ? findReturnPlan(sparse).value.properties.c : findReturnPlan(sparse).value
            delete sparseTarget.args[1]
            assert.match(unparse({ ...sparse, vars: sparse.vars.filter(item => item.name === 'a') }), /let a = v\b/)

            const trailingHole = compile(`search synth\nlet v = rgb(0.3, 1, 0)\nlet a = v\n${stmt}\nrender(o0)`)
            const holeTarget = inline ? findReturnPlan(trailingHole).value.properties.c : findReturnPlan(trailingHole).value
            holeTarget.args.length = 4
            assert.match(unparse({ ...trailingHole, vars: trailingHole.vars.filter(item => item.name === 'a') }), /let a = v\b/)
        }
    })
})
