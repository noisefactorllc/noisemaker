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

function readObjectMath(text, key = 'c') {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const prop = findReturnPlan(active)?.value?.properties?.[key]
    assert.equal(prop?.type, 'Call')
    return {
        name: prop.name,
        values: (prop.args || []).map(arg => {
            assert.equal(arg.type, 'Number')
            return arg.value
        })
    }
}

describe('detached math call properties in direct object returns', () => {
    for (const [label, decl, editedDecl, expectedOrig, expectedEdited] of [
        ['snoise input', 'let v = snoise(0.4)', 'let v = snoise(0)', { name: 'snoise', values: [0.4] }, { name: 'snoise', values: [0] }],
        ['snoise coordinates', 'let v = snoise(0.4, 0.5, 0.6)', 'let v = snoise(1, 2, 3, 7)',
            { name: 'snoise', values: [0.4, 0.5, 0.6] }, { name: 'snoise', values: [1, 2, 3, 7] }],
        ['unary sin(0.4)', 'let v = sin(0.4)', 'let v = sin(0.9)', { name: 'sin', values: [0.4] }, { name: 'sin', values: [0.9] }],
        ['binary pow(0.2, 2)', 'let v = pow(0.2, 2)', 'let v = pow(0.5, 3)', { name: 'pow', values: [0.2, 2] }, { name: 'pow', values: [0.5, 3] }],
        ['unary fract(1.25)', 'let v = fract(1.25)', 'let v = fract(2.75)', { name: 'fract', values: [1.25] }, { name: 'fract', values: [2.75] }],
        ['binary max(0.2, 0.8)', 'let v = max(0.2, 0.8)', 'let v = max(0.1, 0.6)', { name: 'max', values: [0.2, 0.8] }, { name: 'max', values: [0.1, 0.6] }]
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
                const statement = 'return /* root */ {/* prop */ c: v /* end */}'
                const source = `search synth\n${decl}\n${body.replace('RETURN', statement)}\nrender(o0)`
                const result = compile(source)
                assert.deepEqual(result.diagnostics, [])

                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    assert.deepEqual(readObjectMath(live.replace(decl, editedDecl)), expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(readObjectMath(saved), expectedOrig)

                    if (compiled === result) {
                        for (const comment of ['/* root */', '/* prop */', '/* end */']) {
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

    it('keeps child references and local snoise properties editable', () => {
        const original = compile('search synth\nlet x = 0.25\nlet v = snoise(x, -1)\nreturn {c: v}\nrender(o0)')
        assert.deepEqual(original.diagnostics, [])
        const partial = unparse({ ...original, vars: original.vars.filter(variable => variable.name === 'x') })
        assert.deepEqual(readObjectMath(partial.replace('x = 0.25', 'x = 0.75')).values, [0.75, -1])
        assert.deepEqual(readObjectMath(unparse({ ...original, vars: [] })).values, [0.25, -1])
        const local = compile('search synth\nlet v = snoise(0)\nif (true) { let v = snoise(1)\nreturn {c: v} }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /c: v\b/)
        assert.deepEqual(readObjectMath(saved.replace('snoise(1)', 'snoise(2)')).values, [2])
    })

    it('requires agreement on shared snoise arguments independently of sibling fields', () => {
        const save = x => {
            const result = compile('search synth\nlet v = snoise(1)\nlet n = 3\n' +
                'part p { if (true) { return {c: v, n: n} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = snoise(' + x + ')\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            return unparse({ ...result, vars: [] })
        }
        assert.match(save(1), /c: snoise\(1\), n: 3/)
        assert.match(save(2), /c: v, n: 3/)
    })

    it('preserves numeric child refs, partial visibility, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: m, b: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: m, b: w}\n}']
        ]) {
            const source = `search synth\nlet x = 0.25\nlet m = pow(x, 2)\nlet w = 3\n${body}\nrender(o0)`
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepChild = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'x') })
            assert.match(keepChild, /a: pow\(x, 2\)/)
            assert.match(keepChild, /b: 3/)
            assert.deepEqual(readObjectMath(keepChild.replace('x = 0.25', 'x = 0.75'), 'a'), { name: 'pow', values: [0.75, 2] })

            const keepMath = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'm' || item.name === 'x') })
            assert.match(keepMath, /a: m\b/)
            assert.match(keepMath, /b: 3/)

            const saved = unparse({ ...compiled, vars: [] })
            assert.deepEqual(readObjectMath(saved, 'a'), { name: 'pow', values: [0.25, 2] })
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet v = sin(0.4)\nreturn {c: v}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.deepEqual(readObjectMath(saved), { name: 'sin', values: [0.4] })
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed edits and shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = sin(0.4)\nmaybe(1) {\n  let v = sin(0.8)\n  return {c: v}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /c: v\b/)
        assert.deepEqual(readObjectMath(savedLocal.replace('sin(0.8)', 'sin(0.2)')), { name: 'sin', values: [0.2] })

        const shared = secondExpr => {
            const program = compile(`search synth
let a = sin(0.4)
let b = pow(0.2, 2)
part p {
  if (true) {
    return {first: a, second: b}
  }
}
maybe(0) { use(p, _id: "first") }
let a = ${secondExpr}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(shared('sin(0.4)'), /first: sin\(0\.4\), second: pow\(0\.2, 2\)/)
        assert.match(shared('sin(0.9)'), /first: a, second: pow\(0\.2, 2\)/)
    })

    it('detaches a whole math alias returned directly', () => {
        const compiled = compile('search synth\nlet v = sin(0.4)\nreturn v\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        assert.match(unparse({ ...compiled, vars: [] }), /return sin\(0\.4\)/)
    })

    it('excludes nested object literals, whole object aliases, wrong arity, keywords, arbitrary calls, and automation args', () => {
        const cases = [
            ['nested object literal math leaf', 'search synth\nlet v = sin(0.4)\nreturn {outer: {c: v}}\nrender(o0)', /c: v\b/],
            ['whole object alias with math', 'search synth\nlet obj = {c: sin(0.4)}\nreturn obj\nrender(o0)', /return obj/],
            ['nested object alias with math', 'search synth\nlet inner = {c: sin(0.4)}\nreturn {outer: inner}\nrender(o0)', /outer: inner/],
            ['automated math alias return', 'search synth\nlet v = sin(midi(channel: 3))\nreturn v\nrender(o0)', /return v\b/],
            ['wrong unary arity', 'search synth\nlet v = sin(0.4, 0.5)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['wrong binary arity', 'search synth\nlet v = pow(0.2)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['keyword math call', 'search synth\nlet v = sin(x: 0.4)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['arbitrary call', 'search synth\nlet v = other(0.4)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['nested snoise', 'search synth\nlet v = snoise(0.4)\nreturn {outer: {c: v}}\nrender(o0)', /c: v\b/],
            ['empty snoise', 'search synth\nlet v = snoise()\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['excess snoise arguments', 'search synth\nlet v = snoise(1, 2, 3, 4, 5)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['named snoise', 'search synth\nlet v = snoise(x: 1)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['nonfinite snoise', 'search synth\nlet v = snoise(1 / 0)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['automated snoise', 'search synth\nlet v = snoise(midi(channel: 3))\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['automation argument inside math call', 'search synth\nlet m = midi(channel: 3)\nlet v = sin(m)\nreturn {c: v}\nrender(o0)', /c: v\b/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
