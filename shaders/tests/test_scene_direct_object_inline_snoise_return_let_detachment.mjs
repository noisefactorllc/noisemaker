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

function readInlineSnoise(text, key = 'c') {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const prop = findReturnPlan(active)?.value?.properties?.[key]
    assert.equal(prop?.type, 'Call')
    assert.equal(prop.name, 'snoise')
    return (prop.args || []).map(arg => ({
        type: arg.type,
        value: arg.type === 'Number' ? arg.value : arg.name
    }))
}

describe('detached numeric arguments in inline snoise properties of direct object returns', () => {
    for (const [label, decl, editedDecl, expr, expectedOrig, expectedEdited] of [
        ['1-arg snoise(v)', 'let v = 0.4', 'let v = 0.85', 'snoise(/* arg */ v)', [0.4], [0.85]],
        ['2-arg snoise(v, 0.2)', 'let v = 0.4', 'let v = 0.9', 'snoise(/* arg */ v, 0.2)', [0.4, 0.2], [0.9, 0.2]],
        ['3-arg snoise(v, 0.2, 0.3)', 'let v = 0.4', 'let v = -0.5', 'snoise(/* arg */ v, 0.2, 0.3)', [0.4, 0.2, 0.3], [-0.5, 0.2, 0.3]],
        ['4-arg snoise(v, 0.2, 0.3, 7)', 'let v = 0.4', 'let v = 1.25', 'snoise(/* arg */ v, 0.2, 0.3, 7)', [0.4, 0.2, 0.3, 7], [1.25, 0.2, 0.3, 7]]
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
                const statement = `return /* root */ {/* prop */ c: /* call */ ${expr} /* end */}`
                const source = `search synth\n${decl}\n${body.replace('RETURN', statement)}\nrender(o0)`
                const result = compile(source)
                assert.deepEqual(result.diagnostics, [])

                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    assert.deepEqual(
                        readInlineSnoise(live.replace(decl, editedDecl)).map(a => a.value),
                        expectedEdited
                    )

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedArgs = readInlineSnoise(saved)
                    assert.deepEqual(savedArgs.map(a => a.type), expectedOrig.map(() => 'Number'))
                    assert.deepEqual(savedArgs.map(a => a.value), expectedOrig)

                    if (compiled === result) {
                        for (const comment of ['/* root */', '/* prop */', '/* call */', '/* arg */', '/* end */']) {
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

    it('resolves multi-argument inline snoise independently with partial visibility, whole aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: snoise(x, y, 0.3, s), whole: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: snoise(x, y, 0.3, s), whole: w}\n}']
        ]) {
            const source = `search synth\nlet x = 0.2\nlet y = 0.5\nlet s = 7\nlet w = snoise(0.1, 0.2)\n${body}\nrender(o0)`
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepX = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'x') })
            assert.match(keepX, /a: snoise\(x, 0\.5, 0\.3, 7\)/)
            assert.match(keepX, /whole: snoise\(0\.1, 0\.2\)/)
            assert.deepEqual(
                readInlineSnoise(keepX.replace('x = 0.2', 'x = 0.8'), 'a').map(a => a.value),
                [0.8, 0.5, 0.3, 7]
            )

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, /a: snoise\(0\.2, 0\.5, 0\.3, 7\)/)
            assert.match(saved, /whole: snoise\(0\.1, 0\.2\)/)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet v = 0.4\nreturn {c: snoise(v, 0.2, 0.3)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.match(saved, /c: snoise\(0\.4, 0\.2, 0\.3\)/)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings, unknown sibling names, and per-argument shared part consensus', () => {
        const local = compile('search synth\nlet v = 0.4\nmaybe(1) {\n  let v = 0.9\n  return {c: snoise(v, 0.2, 0.3)}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /c: snoise\(v, 0\.2, 0\.3\)/)
        assert.deepEqual(
            readInlineSnoise(savedLocal.replace('v = 0.9', 'v = 0.15')).map(a => a.value),
            [0.15, 0.2, 0.3]
        )

        const unknownSibling = compile('search synth\nlet v = 0.4\nmaybe(0) {\n  return {c: snoise(v, missing, 0.3)}\n}\nrender(o0)')
        assert.deepEqual(unknownSibling.diagnostics, [])
        const savedUnknown = unparse({ ...unknownSibling, vars: [] })
        assert.match(savedUnknown, /c: snoise\(0\.4, missing, 0\.3\)/)

        const shared = secondA => {
            const program = compile(`search synth
let a = 0.2
let b = 0.5
part p {
  if (true) {
    return {c: snoise(a, b, 0.3)}
  }
}
maybe(0) { use(p, _id: "first") }
let a = ${secondA}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(shared(0.2), /c: snoise\(0\.2, 0\.5, 0\.3\)/)
        assert.match(shared(0.7), /c: snoise\(a, 0\.5, 0\.3\)/)
    })

    it('excludes keywords, automation args, wrong arity, arbitrary calls, and nested objects', () => {
        const cases = [
            ['nested object inline snoise', 'search synth\nlet v = 0.4\nreturn {outer: {c: snoise(v, 0.2, 0.3)}}\nrender(o0)', /c: snoise\(v, 0\.2, 0\.3\)/],
            ['keyword snoise call', 'search synth\nlet v = 0.4\nreturn {c: snoise(x: v)}\nrender(o0)', /x: v/],
            ['mixed keyword snoise call', 'search synth\nlet v = 0.4\nreturn {c: snoise(v, y: 0.2)}\nrender(o0)', /snoise\(y: 0\.2, v\)/],
            ['automation arg in inline snoise', 'search synth\nlet m = midi(channel: 3)\nreturn {c: snoise(m, 0.2, 0.3)}\nrender(o0)', /c: snoise\(m, 0\.2, 0\.3\)/],
            ['automation arg stays untouched beside numeric alias', 'search synth\nlet m = midi(channel: 3)\nlet v = 0.4\nreturn {c: snoise(m, v, 0.3)}\nrender(o0)', /c: snoise\(m, 0\.4, 0\.3\)/],
            ['excess arity snoise call', 'search synth\nlet v = 0.4\nreturn {c: snoise(v, 0.2, 0.3, 4, 5)}\nrender(o0)', /c: snoise\(v, 0\.2, 0\.3, 4, 5\)/],
            ['arbitrary call', 'search synth\nlet v = 0.4\nreturn {c: foo(v, 0.2, 0.3)}\nrender(o0)', /c: foo\(v, 0\.2, 0\.3\)/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
