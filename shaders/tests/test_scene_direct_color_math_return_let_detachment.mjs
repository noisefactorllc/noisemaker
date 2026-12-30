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

function readReturnValue(text) {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    return findReturnPlan(active)?.value
}

describe('detached numeric arguments in math calls of direct color returns', () => {
    for (const [label, decl, fromText, toText, expr, colorName, mathIndex, mathName, expectedOrig, expectedEdited] of [
        ['rgb(sin(v), 0, 0)', 'let v = 0.4', '0.4', '0.9', 'rgb(/* outer */ sin(/* inner */ v /* innerEnd */), 0, 0 /* outerEnd */)', 'rgb', 0, 'sin', 0.4, 0.9],
        ['rgba(1, cos(v), 0, 1)', 'let v = -0.25', '-0.25', '0.75', 'rgba(1, /* outer */ cos(/* inner */ v /* innerEnd */), 0, 1 /* outerEnd */)', 'rgba', 1, 'cos', -0.25, 0.75],
        ['hsl(0, 1, pow(v, 2))', 'let v = 0.4', '0.4', '0.8', 'hsl(0, 1, /* outer */ pow(/* inner */ v, 2 /* innerEnd */) /* outerEnd */)', 'hsl', 2, 'pow', 0.4, 0.8]
    ]) {
        for (const [scope, body] of [
            ['top-level', 'RETURN'],
            ['branch', 'if (true) {\n  RETURN\n}'],
            ['active maybe', 'maybe(1) {\n  RETURN\n}'],
            ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
            ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
            ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
        ]) {
            it(`retains detached ${label} in ${scope} returns`, () => {
                const statement = `return /* root */ ${expr}`
                const source = `search synth\n${decl}\n${body.replace('RETURN', statement)}\nrender(o0)`
                const result = compile(source)
                assert.deepEqual(result.diagnostics, [])

                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    const editedVal = readReturnValue(live.replace(fromText, toText))
                    assert.equal(editedVal?.type, 'Call')
                    assert.equal(editedVal?.name, colorName)
                    assert.equal(editedVal?.args?.[mathIndex]?.type, 'Call')
                    assert.equal(editedVal?.args?.[mathIndex]?.name, mathName)
                    assert.equal(editedVal?.args?.[mathIndex]?.args?.[0]?.type, 'Number')
                    assert.equal(editedVal?.args?.[mathIndex]?.args?.[0]?.value, expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedVal = readReturnValue(saved)
                    assert.equal(savedVal?.type, 'Call')
                    assert.equal(savedVal?.name, colorName)
                    assert.equal(savedVal?.args?.[mathIndex]?.type, 'Call')
                    assert.equal(savedVal?.args?.[mathIndex]?.name, mathName)
                    assert.equal(savedVal?.args?.[mathIndex]?.args?.[0]?.type, 'Number')
                    assert.equal(savedVal?.args?.[mathIndex]?.args?.[0]?.value, expectedOrig)
                    assert.doesNotMatch(saved, /\bv\b/)

                    if (compiled === result) {
                        for (const comment of ['/* root */', '/* outer */', '/* inner */', '/* innerEnd */', '/* outerEnd */']) {
                            assert.equal(saved.split(comment).length, 2, `${scope}/${label}: ${comment}`)
                        }
                    }

                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                    assert.deepEqual(reopened.compileDecisions, result.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            })
        }
    }

    it('preserves sibling numeric and automation args, binary math args, partial visibility, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return rgba(pow(a, b), g, m, alpha)\n}'],
            ['skipped maybe', 'maybe(0) {\n  return rgba(pow(a, b), g, m, alpha)\n}']
        ]) {
            const source = [
                'search synth',
                'let a = 0.4',
                'let b = 2',
                'let g = 0.5',
                'let m = midi(channel: 3)',
                'let alpha = 0.9',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepB = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'b') })
            assert.match(keepB, /rgba\(pow\(0\.4, b\), 0\.5, midi\(channel: 3\), 0\.9\)/)
            const editedKeepB = readReturnValue(keepB.replace('let b = 2', 'let b = 5'))
            assert.equal(editedKeepB?.args?.[0]?.args?.[0]?.value, 0.4)
            assert.equal(editedKeepB?.args?.[0]?.args?.[1]?.value, 5)
            assert.equal(editedKeepB?.args?.[1]?.value, 0.5)
            assert.equal(editedKeepB?.args?.[2]?.type, 'Midi')
            assert.equal(editedKeepB?.args?.[3]?.value, 0.9)

            const keepAlpha = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'alpha') })
            assert.match(keepAlpha, /rgba\(pow\(0\.4, 2\), 0\.5, midi\(channel: 3\), alpha\)/)
            assert.equal(readReturnValue(keepAlpha.replace('let alpha = 0.9', 'let alpha = 0.2'))?.args?.[3]?.value, 0.2)

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, /rgba\(pow\(0\.4, 2\), 0\.5, midi\(channel: 3\), 0\.9\)/)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet a = 0.4\nlet b = 0.7\nreturn rgb(sin(a), b, 0)\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        const val = readReturnValue(saved)
        assert.equal(val?.name, 'rgb')
        assert.equal(val?.args?.[0]?.name, 'sin')
        assert.equal(val?.args?.[0]?.args?.[0]?.value, 0.4)
        assert.equal(val?.args?.[1]?.value, 0.7)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-argument shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = 0.4\nmaybe(1) {\n  let v = 0.8\n  return rgb(sin(v), 0, 0)\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /rgb\(sin\(v\), 0, 0\)/)
        assert.equal(readReturnValue(savedLocal.replace('0.8', '0.2'))?.args?.[0]?.args?.[0]?.value, 0.2)

        const shared = (secondB, secondG) => {
            const program = compile(`search synth
let a = 0.4
let b = 2
let g = 0.5
part p {
  if (true) {
    return rgb(pow(a, b), g, 0)
  }
}
maybe(0) { use(p, _id: "first") }
let b = ${secondB}
let g = ${secondG}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }

        assert.match(shared(2, 0.5), /rgb\(pow\(0\.4, 2\), 0\.5, 0\)/)
        assert.match(shared(5, 0.5), /rgb\(pow\(0\.4, b\), 0\.5, 0\)/)
        assert.match(shared(2, 0.9), /rgb\(pow\(0\.4, 2\), g, 0\)/)
    })

    it('restores positional colorMix amounts and excludes named/mixed arguments, nested objects, deeper nesting, automation in math, let-bound math, and non-finite args', () => {
        const cases = [
            ['named hsl args', 'search synth\nlet v = 0.4\nreturn hsl(h: sin(v), s: 0.5, l: 0.5)\nrender(o0)', /h: sin\(v\)/],
            ['mixed hsl keyword tail', 'search synth\nlet v = 0.4\nreturn hsl(0, 1, l: pow(v, 2))\nrender(o0)', /l: pow\(v, 2\)/],
            ['mixed hsl positional math with kwargs', 'search synth\nlet v = 0.4\nreturn hsl(sin(v), s: 0.5, l: 0.5)\nrender(o0)', /sin\(v\)/],
            ['nested object property color math', 'search synth\nlet v = 0.4\nreturn {outer: {c: rgb(sin(v), 0, 0)}}\nrender(o0)', /rgb\(sin\(v\), 0, 0\)/],
            ['colorMix constructor with math', 'search synth\nlet v = 0.4\nreturn colorMix(rgb(1, 0, 0), rgb(0, 0, 1), sin(v))\nrender(o0)', /sin\(0\.4\)/],
            ['deeper nested math inside rgb', 'search synth\nlet v = 0.4\nreturn rgb(abs(sin(v)), 0, 0)\nrender(o0)', /sin\(v\)/],
            ['unknown call inside rgb', 'search synth\nlet v = 0.4\nreturn rgb(foo(v), 0, 0)\nrender(o0)', /rgb\(foo\(v\), 0, 0\)/],
            ['named control inside math', 'search synth\nlet v = 0.4\nreturn rgb(sin(x: v), 0, 0)\nrender(o0)', /x: v/],
            ['wrong inner math arity', 'search synth\nlet v = 0.4\nreturn rgb(sin(v, 1), 0, 0)\nrender(o0)', /sin\(v, 1\)/],
            ['wrong color arity', 'search synth\nlet v = 0.4\nreturn rgb(sin(v), 0)\nrender(o0)', /sin\(v\)/],
            ['automation inside math in rgb', 'search synth\nlet m = midi(channel: 3)\nreturn rgb(sin(m), 0, 0)\nrender(o0)', /rgb\(sin\(m\), 0, 0\)/],
            ['deeper let-bound math alias in rgb', 'search synth\nlet v = 0.4\nlet s = abs(sin(v))\nreturn rgb(s, 0, 0)\nrender(o0)', /rgb\(s, 0, 0\)/],
            ['non-finite numeric arg in rgb math', 'search synth\nlet v = 1 / 0\nreturn rgb(sin(v), 0, 0)\nrender(o0)', /sin\(v\)/],
            ['arbitrary inner call in rgb', 'search synth\nlet v = 0.4\nreturn rgb(unknownFn(v), 0, 0)\nrender(o0)', /unknownFn\(v\)/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            if (!label.includes('arbitrary')) assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
