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

function readMapCall(text, propKey = null) {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const val = findReturnPlan(active)?.value
    return propKey ? val?.properties?.[propKey] : val
}

describe('detached numeric arguments inside positional map input math calls in direct and object returns', () => {
    for (const [kind, wrap, propKey] of [
        ['direct return', expr => `return /* root */ ${expr}`, null],
        ['object property', expr => `return /* root */ {/* prop */ c: /* call */ ${expr} /* end */}`, 'c']
    ]) {
        for (const [label, decl, fromText, toText, expr, mathName, expectedOrig, expectedEdited] of [
            ['map(sin(v), vec2(0, 1), vec2(0, 10))', 'let v = 0.4', '0.4', '0.9', 'map(/* outer */ sin(/* inner */ v /* innerEnd */), vec2(0, 1), vec2(0, 10) /* outerEnd */)', 'sin', 0.4, 0.9],
            ['map(pow(v, 2), vec2(0, 1), vec2(-1, 1))', 'let v = 0.4', '0.4', '0.8', 'map(/* outer */ pow(/* inner */ v, 2 /* innerEnd */), vec2(0, 1), vec2(-1, 1) /* outerEnd */)', 'pow', 0.4, 0.8]
        ]) {
            for (const [scope, body] of [
                ['top-level', 'RETURN'],
                ['branch', 'if (true) {\n  RETURN\n}'],
                ['active maybe', 'maybe(1) {\n  RETURN\n}'],
                ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
                ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
                ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
            ]) {
                it(`retains detached ${label} in ${kind} ${scope} returns`, () => {
                    const statement = wrap(expr)
                    const source = `search synth\n${decl}\n${body.replace('RETURN', statement)}\nrender(o0)`
                    const result = compile(source)
                    assert.deepEqual(result.diagnostics, [])

                    const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                    for (const compiled of copies) {
                        const live = unparse(compiled)
                        const editedMap = readMapCall(live.replace(fromText, toText), propKey)
                        assert.equal(editedMap?.type, 'Call')
                        assert.equal(editedMap?.name, 'map')
                        assert.equal(editedMap?.args?.[0]?.type, 'Call')
                        assert.equal(editedMap?.args?.[0]?.name, mathName)
                        assert.equal(editedMap?.args?.[0]?.args?.[0]?.type, 'Number')
                        assert.equal(editedMap?.args?.[0]?.args?.[0]?.value, expectedEdited)

                        const saved = unparse({ ...compiled, vars: [] })
                        const savedMap = readMapCall(saved, propKey)
                        assert.equal(savedMap?.type, 'Call')
                        assert.equal(savedMap?.name, 'map')
                        assert.equal(savedMap?.args?.[0]?.type, 'Call')
                        assert.equal(savedMap?.args?.[0]?.name, mathName)
                        assert.equal(savedMap?.args?.[0]?.args?.[0]?.type, 'Number')
                        assert.equal(savedMap?.args?.[0]?.args?.[0]?.value, expectedOrig)
                        assert.doesNotMatch(saved, /\bv\b/)

                        if (compiled === result) {
                            const markers = propKey
                                ? ['/* root */', '/* prop */', '/* call */', '/* outer */', '/* inner */', '/* innerEnd */', '/* outerEnd */', '/* end */']
                                : ['/* root */', '/* outer */', '/* inner */', '/* innerEnd */', '/* outerEnd */']
                            for (const comment of markers) {
                                assert.equal(saved.split(comment).length, 2, `${kind}/${scope}/${label}: ${comment}`)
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
    }

    it('preserves binary math partial visibility, sibling properties, whole aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled direct', 'if (true) {\n  return map(pow(a, b), vec2(0, 1), vec2(0, 10))\n}'],
            ['skipped direct', 'maybe(0) {\n  return map(pow(a, b), vec2(0, 1), vec2(0, 10))\n}']
        ]) {
            const source = `search synth\nlet a = 0.4\nlet b = 2\n${body}\nrender(o0)`
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepB = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'b') })
            assert.match(keepB, /map\(pow\(0\.4, b\), vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.equal(readMapCall(keepB.replace('let b = 2', 'let b = 5'))?.args?.[0]?.args?.[1]?.value, 5)

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, /map\(pow\(0\.4, 2\), vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        for (const [scope, body] of [
            ['compiled object', 'if (true) {\n  return {m: map(pow(a, b), vec2(0, 1), vec2(0, 10)), whole: w}\n}'],
            ['skipped object', 'maybe(0) {\n  return {m: map(pow(a, b), vec2(0, 1), vec2(0, 10)), whole: w}\n}']
        ]) {
            const source = `search synth\nlet a = 0.4\nlet b = 2\nlet w = map(0.3, vec2(0, 1), vec2(0, 5))\n${body}\nrender(o0)`
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepB = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'b') })
            assert.match(keepB, /m: map\(pow\(0\.4, b\), vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.match(keepB, /whole: map\(0\.3, vec2\(0, 1\), vec2\(0, 5\)\)/)
            assert.equal(readMapCall(keepB.replace('let b = 2', 'let b = 5'), 'm')?.args?.[0]?.args?.[1]?.value, 5)

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, /m: map\(pow\(0\.4, 2\), vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        for (const [label, src, propKey] of [
            ['direct no-source', 'search synth\nlet v = 0.4\nreturn map(sin(v), vec2(0, 1), vec2(0, 10))\nrender(o0)', null],
            ['object no-source', 'search synth\nlet v = 0.4\nreturn {c: map(sin(v), vec2(0, 1), vec2(0, 10))}\nrender(o0)', 'c']
        ]) {
            const compiled = compile(src)
            const noSource = {
                ...compiled,
                ast: undefined,
                plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
            }
            const saved = unparse({ ...noSource, vars: [] })
            const m = readMapCall(saved, propKey)
            assert.equal(m?.name, 'map', label)
            assert.equal(m?.args?.[0]?.name, 'sin', label)
            assert.equal(m?.args?.[0]?.args?.[0]?.value, 0.4, label)
            assert.equal(unparse(compile(saved)), saved, label)
        }
    })

    it('preserves local/shadowed bindings and per-argument shared part consensus/disagreement', () => {
        for (const [body, propKey] of [
            ['return map(sin(v), vec2(0, 1), vec2(0, 10))', null],
            ['return {c: map(sin(v), vec2(0, 1), vec2(0, 10))}', 'c']
        ]) {
            const local = compile(`search synth\nlet v = 0.4\nmaybe(1) {\n  let v = 0.8\n  ${body}\n}\nrender(o0)`)
            assert.deepEqual(local.diagnostics, [])
            const savedLocal = unparse({ ...local, vars: [] })
            assert.match(savedLocal, /map\(sin\(v\), vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.equal(readMapCall(savedLocal.replace('0.8', '0.2'), propKey)?.args?.[0]?.args?.[0]?.value, 0.2)
        }

        const sharedDirect = secondB => {
            const program = compile(`search synth
let a = 0.4
let b = 2
part p {
  if (true) {
    return map(pow(a, b), vec2(0, 1), vec2(0, 10))
  }
}
maybe(0) { use(p, _id: "first") }
let b = ${secondB}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(sharedDirect(2), /map\(pow\(0\.4, 2\), vec2\(0, 1\), vec2\(0, 10\)\)/)
        assert.match(sharedDirect(5), /map\(pow\(0\.4, b\), vec2\(0, 1\), vec2\(0, 10\)\)/)

        const sharedObject = secondB => {
            const program = compile(`search synth
let a = 0.4
let b = 2
let g = 0.5
part p {
  if (true) {
    return {c: map(pow(a, b), vec2(0, 1), vec2(0, 10)), other: g}
  }
}
maybe(0) { use(p, _id: "first") }
let b = ${secondB}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(sharedObject(2), /c: map\(pow\(0\.4, 2\), vec2\(0, 1\), vec2\(0, 10\)\), other: 0\.5/)
        assert.match(sharedObject(5), /c: map\(pow\(0\.4, b\), vec2\(0, 1\), vec2\(0, 10\)\), other: 0\.5/)
    })

    it('excludes deeper math in ranges, 2/4-arg map, named/mixed map, nested objects, deeper math, non-math, automation, let-bound math, and non-finite args', () => {
        const cases = [
            ['direct deeper math inside from range', 'search synth\nlet v = 0.4\nreturn map(0.5, vec2(abs(sin(v)), 1), vec2(0, 1))\nrender(o0)', /sin\(v\)/],
            ['object deeper math inside from range', 'search synth\nlet v = 0.4\nreturn {c: map(0.5, vec2(abs(sin(v)), 1), vec2(0, 1))}\nrender(o0)', /sin\(v\)/],
            ['direct deeper math inside to range', 'search synth\nlet v = 0.4\nreturn map(0.5, vec2(0, 1), vec2(0, abs(cos(v))))\nrender(o0)', /cos\(v\)/],
            ['object deeper math inside to range', 'search synth\nlet v = 0.4\nreturn {c: map(0.5, vec2(0, 1), vec2(0, abs(cos(v))))}\nrender(o0)', /cos\(v\)/],
            ['direct 2-arg map', 'search synth\nlet v = 0.4\nreturn map(sin(v), vec2(0, 1))\nrender(o0)', /sin\(v\)/],
            ['object 2-arg map', 'search synth\nlet v = 0.4\nreturn {c: map(sin(v), vec2(0, 1))}\nrender(o0)', /sin\(v\)/],
            ['direct 4-arg map with clamp', 'search synth\nlet v = 0.4\nreturn map(sin(v), vec2(0, 1), vec2(0, 10), true)\nrender(o0)', /sin\(v\)/],
            ['object 4-arg map with clamp', 'search synth\nlet v = 0.4\nreturn {c: map(sin(v), vec2(0, 1), vec2(0, 10), true)}\nrender(o0)', /sin\(v\)/],
            ['direct named map', 'search synth\nlet v = 0.4\nreturn map(x: sin(v), from: vec2(0, 1), to: vec2(0, 10))\nrender(o0)', /x: sin\(v\)/],
            ['object named map', 'search synth\nlet v = 0.4\nreturn {c: map(x: sin(v), from: vec2(0, 1), to: vec2(0, 10))}\nrender(o0)', /x: sin\(v\)/],
            ['direct mixed map kwargs', 'search synth\nlet v = 0.4\nreturn map(sin(v), vec2(0, 1), vec2(0, 10), clamp: true)\nrender(o0)', /sin\(v\)/],
            ['object mixed map kwargs', 'search synth\nlet v = 0.4\nreturn {c: map(sin(v), vec2(0, 1), vec2(0, 10), clamp: true)}\nrender(o0)', /sin\(v\)/],
            ['nested object map input math', 'search synth\nlet v = 0.4\nreturn {outer: {c: map(sin(v), vec2(0, 1), vec2(0, 10))}}\nrender(o0)', /sin\(v\)/],
            ['direct deeper math in map', 'search synth\nlet v = 0.4\nreturn map(abs(sin(v)), vec2(0, 1), vec2(0, 10))\nrender(o0)', /sin\(v\)/],
            ['object deeper math in map', 'search synth\nlet v = 0.4\nreturn {c: map(abs(sin(v)), vec2(0, 1), vec2(0, 10))}\nrender(o0)', /sin\(v\)/],
            ['direct unknown call in map', 'search synth\nlet v = 0.4\nreturn map(foo(v), vec2(0, 1), vec2(0, 10))\nrender(o0)', /foo\(v\)/],
            ['object unknown call in map', 'search synth\nlet v = 0.4\nreturn {c: map(foo(v), vec2(0, 1), vec2(0, 10))}\nrender(o0)', /foo\(v\)/],
            ['direct automation inside math in map', 'search synth\nlet m = midi(channel: 3)\nreturn map(sin(m), vec2(0, 1), vec2(0, 10))\nrender(o0)', /sin\(m\)/],
            ['object automation inside math in map', 'search synth\nlet m = midi(channel: 3)\nreturn {c: map(sin(m), vec2(0, 1), vec2(0, 10))}\nrender(o0)', /sin\(m\)/],
            ['direct let-bound nested math alias in map', 'search synth\nlet v = 0.4\nlet s = sin(cos(v))\nreturn map(s, vec2(0, 1), vec2(0, 10))\nrender(o0)', /map\(s,/],
            ['object let-bound nested math alias in map', 'search synth\nlet v = 0.4\nlet s = sin(cos(v))\nreturn {c: map(s, vec2(0, 1), vec2(0, 10))}\nrender(o0)', /map\(s,/],
            ['direct non-finite math arg in map', 'search synth\nlet v = 1 / 0\nreturn map(sin(v), vec2(0, 1), vec2(0, 10))\nrender(o0)', /sin\(v\)/],
            ['object non-finite math arg in map', 'search synth\nlet v = 1 / 0\nreturn {c: map(sin(v), vec2(0, 1), vec2(0, 10))}\nrender(o0)', /sin\(v\)/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
