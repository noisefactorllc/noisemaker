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

describe('detached numeric arguments in nested math calls of direct returns', () => {
    for (const [label, decl, fromText, toText, expr, outerName, innerName, expectedOrig, expectedEdited] of [
        ['abs(sin(v))', 'let v = 0.4', '0.4', '0.9', 'abs(/* outer */ sin(/* inner */ v /* innerEnd */) /* outerEnd */)', 'abs', 'sin', 0.4, 0.9],
        ['sin(cos(v))', 'let v = -0.25', '-0.25', '0.75', 'sin(/* outer */ cos(/* inner */ v /* innerEnd */) /* outerEnd */)', 'sin', 'cos', -0.25, 0.75],
        ['pow(sin(v), 2)', 'let v = 0.4', '0.4', '0.8', 'pow(/* outer */ sin(/* inner */ v /* innerEnd */), 2 /* outerEnd */)', 'pow', 'sin', 0.4, 0.8]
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
                    assert.equal(editedVal?.name, outerName)
                    assert.equal(editedVal?.args?.[0]?.type, 'Call')
                    assert.equal(editedVal?.args?.[0]?.name, innerName)
                    assert.equal(editedVal?.args?.[0]?.args?.[0]?.type, 'Number')
                    assert.equal(editedVal?.args?.[0]?.args?.[0]?.value, expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedVal = readReturnValue(saved)
                    assert.equal(savedVal?.type, 'Call')
                    assert.equal(savedVal?.name, outerName)
                    assert.equal(savedVal?.args?.[0]?.type, 'Call')
                    assert.equal(savedVal?.args?.[0]?.name, innerName)
                    assert.equal(savedVal?.args?.[0]?.args?.[0]?.type, 'Number')
                    assert.equal(savedVal?.args?.[0]?.args?.[0]?.value, expectedOrig)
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

    it('preserves sibling numeric arguments, binary inner math calls, partial visibility, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return pow(pow(a, b), exp)\n}'],
            ['skipped maybe', 'maybe(0) {\n  return pow(pow(a, b), exp)\n}']
        ]) {
            const source = `search synth\nlet a = 0.4\nlet b = 2\nlet exp = 3\n${body}\nrender(o0)`
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepB = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'b') })
            assert.match(keepB, /pow\(pow\(0\.4, b\), 3\)/)
            const editedKeepB = readReturnValue(keepB.replace('let b = 2', 'let b = 5'))
            assert.equal(editedKeepB?.args?.[0]?.args?.[0]?.value, 0.4)
            assert.equal(editedKeepB?.args?.[0]?.args?.[1]?.value, 5)
            assert.equal(editedKeepB?.args?.[1]?.value, 3)

            const keepExp = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'exp') })
            assert.match(keepExp, /pow\(pow\(0\.4, 2\), exp\)/)
            const editedKeepExp = readReturnValue(keepExp.replace('let exp = 3', 'let exp = 4'))
            assert.equal(editedKeepExp?.args?.[0]?.args?.[0]?.value, 0.4)
            assert.equal(editedKeepExp?.args?.[0]?.args?.[1]?.value, 2)
            assert.equal(editedKeepExp?.args?.[1]?.value, 4)

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, /pow\(pow\(0\.4, 2\), 3\)/)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet a = 0.4\nlet b = 2\nreturn pow(sin(a), b)\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        const val = readReturnValue(saved)
        assert.equal(val?.name, 'pow')
        assert.equal(val?.args?.[0]?.name, 'sin')
        assert.equal(val?.args?.[0]?.args?.[0]?.value, 0.4)
        assert.equal(val?.args?.[1]?.value, 2)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-argument shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = 0.4\nmaybe(1) {\n  let v = 0.8\n  return abs(sin(v))\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /abs\(sin\(v\)\)/)
        assert.equal(readReturnValue(savedLocal.replace('0.8', '0.2'))?.args?.[0]?.args?.[0]?.value, 0.2)

        const shared = (secondB, secondExp) => {
            const program = compile(`search synth
let a = 0.4
let b = 2
let exp = 3
part p {
  if (true) {
    return pow(pow(a, b), exp)
  }
}
maybe(0) { use(p, _id: "first") }
let b = ${secondB}
let exp = ${secondExp}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }

        assert.match(shared(2, 3), /pow\(pow\(0\.4, 2\), 3\)/)
        assert.match(shared(5, 3), /pow\(pow\(0\.4, b\), 3\)/)
        assert.match(shared(2, 7), /pow\(pow\(0\.4, 2\), exp\)/)
    })

    it('excludes deeper nesting, nested objects, vectors, automation, named controls, let-bound inner calls, non-finite numbers, and arbitrary calls', () => {
        const cases = [
            ['deeper nesting abs(sin(cos(v)))', 'search synth\nlet v = 0.4\nreturn abs(sin(cos(v)))\nrender(o0)', /cos\(v\)/],
            ['nested object property math', 'search synth\nlet v = 0.4\nreturn {outer: {c: abs(sin(v))}}\nrender(o0)', /abs\(sin\(v\)\)/],
            ['vector outer call with nested math', 'search synth\nlet v = 0.4\nreturn vec2(sin(v), 1)\nrender(o0)', /vec2\(sin\(v\), 1\)/],
            ['snoise outer call with nested math', 'search synth\nlet v = 0.4\nreturn snoise(sin(v))\nrender(o0)', /snoise\(sin\(v\)\)/],
            ['snoise inner call inside math', 'search synth\nlet v = 0.4\nreturn abs(snoise(v))\nrender(o0)', /abs\(snoise\(v\)\)/],
            ['automation arg inside nested math', 'search synth\nlet m = midi(channel: 3)\nreturn abs(sin(m))\nrender(o0)', /abs\(sin\(m\)\)/],
            ['vector arg inside nested math', 'search synth\nlet v = vec2(1, 2)\nreturn abs(sin(v))\nrender(o0)', /abs\(sin\(v\)\)/],
            ['named control in outer math', 'search synth\nlet v = 0.4\nreturn abs(x: sin(v))\nrender(o0)', /sin\(v\)/],
            ['named control in inner math', 'search synth\nlet v = 0.4\nreturn abs(sin(x: v))\nrender(o0)', /x: v/],
            ['wrong inner math arity', 'search synth\nlet v = 0.4\nreturn abs(sin(v, 1))\nrender(o0)', /sin\(v, 1\)/],
            ['wrong outer math arity', 'search synth\nlet v = 0.4\nreturn pow(sin(v))\nrender(o0)', /sin\(v\)/],
            ['let-bound inner math call', 'search synth\nlet v = 0.4\nlet s = sin(v)\nreturn abs(s)\nrender(o0)', /abs\(s\)/],
            ['non-finite numeric argument', 'search synth\nlet v = 1 / 0\nreturn abs(sin(v))\nrender(o0)', /sin\(v\)/],
            ['arbitrary inner call', 'search synth\nlet v = 0.4\nreturn abs(unknownFn(v))\nrender(o0)', /unknownFn\(v\)/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            if (!label.includes('arbitrary')) assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
