import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { MATH_ARITY } from '../src/scene/signal-specs.js'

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

function readInlineMath(text, key = 'c') {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const prop = findReturnPlan(active)?.value?.properties?.[key]
    assert.equal(prop?.type, 'Call')
    return {
        name: prop.name,
        args: (prop.args || []).map(arg => ({ type: arg.type, value: arg.value, name: arg.name }))
    }
}

describe('detached numeric arguments in inline math properties of direct object returns', () => {
    for (const [scope, body] of [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) {\n  RETURN\n}'],
        ['active maybe', 'maybe(1) {\n  RETURN\n}'],
        ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
        ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
        ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
    ]) {
        it(`retains detached MATH_ARITY inline arguments in ${scope} returns`, () => {
            for (const [name, arity] of Object.entries(MATH_ARITY)) {
                const call = `${name}(/* arg */ v${arity === 2 ? ', 2' : ''})`
                const statement = `return /* root */ {/* prop */ c: /* call */ ${call} /* end */}`
                const source = `search synth\nlet v = 0.4\n${body.replace('RETURN', statement)}\nrender(o0)`
                const result = compile(source)
                assert.deepEqual(result.diagnostics, [])

                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    const edited = readInlineMath(live.replace('v = 0.4', 'v = 0.75'))
                    assert.equal(edited.name, name)
                    assert.equal(edited.args[0].value, 0.75)

                    const saved = unparse({ ...compiled, vars: [] })
                    const resolved = readInlineMath(saved)
                    assert.equal(resolved.name, name)
                    assert.equal(resolved.args.length, arity)
                    assert.equal(resolved.args[0].type, 'Number')
                    assert.equal(resolved.args[0].value, 0.4)
                    if (arity === 2) assert.equal(resolved.args[1].value, 2)

                    if (compiled === result) {
                        for (const comment of ['/* root */', '/* prop */', '/* call */', '/* arg */', '/* end */']) {
                            assert.equal(saved.split(comment).length, 2, `${scope}/${name}: ${comment}`)
                        }
                    }

                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                    assert.deepEqual(reopened.compileDecisions, result.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('resolves multi-argument inline math independently with partial visibility, whole-call aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: pow(x, y), whole: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: pow(x, y), whole: w}\n}']
        ]) {
            const source = `search synth\nlet x = 0.2\nlet y = 3\nlet w = sin(0.5)\n${body}\nrender(o0)`
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepX = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'x') })
            assert.match(keepX, /a: pow\(x, 3\)/)
            assert.match(keepX, /whole: sin\(0\.5\)/)
            const editedX = readInlineMath(keepX.replace('x = 0.2', 'x = 0.8'), 'a')
            assert.equal(editedX.args[0].value, 0.8)
            assert.equal(editedX.args[1].value, 3)

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, /a: pow\(0\.2, 3\)/)
            assert.match(saved, /whole: sin\(0\.5\)/)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet v = 0.4\nreturn {c: sin(v)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.match(saved, /c: sin\(0\.4\)/)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings, unknown sibling names, and per-argument shared part consensus', () => {
        const local = compile('search synth\nlet v = 0.4\nmaybe(1) {\n  let v = 0.9\n  return {c: sin(v)}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /c: sin\(v\)/)
        assert.equal(readInlineMath(savedLocal.replace('v = 0.9', 'v = 0.15')).args[0].value, 0.15)

        const unknownSibling = compile('search synth\nlet v = 0.4\nmaybe(0) {\n  return {c: pow(v, missing)}\n}\nrender(o0)')
        assert.deepEqual(unknownSibling.diagnostics, [])
        const savedUnknown = unparse({ ...unknownSibling, vars: [] })
        assert.match(savedUnknown, /c: pow\(0\.4, missing\)/)

        const shared = secondA => {
            const program = compile(`search synth
let a = 0.2
let b = 3
part p {
  if (true) {
    return {c: pow(a, b)}
  }
}
maybe(0) { use(p, _id: "first") }
let a = ${secondA}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(shared(0.2), /c: pow\(0\.2, 3\)/)
        assert.match(shared(0.7), /c: pow\(a, 3\)/)
    })

    it('excludes nested objects, other signal types, automation args, wrong arity, unknown calls, and keywords', () => {
        const cases = [
            ['nested object inline math', 'search synth\nlet v = 0.4\nreturn {outer: {c: sin(v)}}\nrender(o0)', /c: sin\(v\)/],
            ['snoise inline call', 'search synth\nlet v = 0.4\nreturn {c: snoise(v)}\nrender(o0)', /c: snoise\(v\)/],
            ['rgb inline call', 'search synth\nlet v = 0.4\nreturn {c: rgb(v, 0.2, 0.3)}\nrender(o0)', /c: rgb\(v, 0\.2, 0\.3\)/],
            ['vec2 inline call', 'search synth\nlet v = 0.4\nreturn {c: vec2(v, 0.2)}\nrender(o0)', /c: vec2\(v, 0\.2\)/],
            ['automation arg in inline math', 'search synth\nlet m = midi(channel: 3)\nreturn {c: sin(m)}\nrender(o0)', /c: sin\(m\)/],
            ['wrong unary arity', 'search synth\nlet v = 0.4\nreturn {c: sin(v, 1)}\nrender(o0)', /c: sin\(v, 1\)/],
            ['wrong binary arity', 'search synth\nlet v = 0.4\nreturn {c: pow(v)}\nrender(o0)', /c: pow\(v\)/],
            ['unknown call', 'search synth\nlet v = 0.4\nreturn {c: foo(v)}\nrender(o0)', /c: foo\(v\)/],
            ['keyword math call', 'search synth\nlet v = 0.4\nreturn {c: sin(x: v)}\nrender(o0)', /x: v/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
