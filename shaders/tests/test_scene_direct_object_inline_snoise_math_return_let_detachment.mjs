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

function readProp(text, key = 'c') {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    return findReturnPlan(active)?.value?.properties?.[key]
}

describe('detached numeric arguments inside math calls of inline snoise properties in direct object returns', () => {
    for (const [label, decl, fromText, toText, expr, mathIndex, mathName, expectedOrig, expectedEdited] of [
        ['snoise(snoise(v))', 'let v = 0.4', '0.4', '0.9', 'snoise(/* outer */ snoise(/* inner */ v /* innerEnd */) /* outerEnd */)', 0, 'snoise', 0.4, 0.9],
        ['snoise(2, snoise(v, 1))', 'let v = 0.4', '0.4', '0.9', 'snoise(2, /* outer */ snoise(/* inner */ v, 1 /* innerEnd */) /* outerEnd */)', 1, 'snoise', 0.4, 0.9],
        ['snoise(0, 1, 2, snoise(v, 1, 2, 3))', 'let v = 0.4', '0.4', '0.9', 'snoise(0, 1, 2, /* outer */ snoise(/* inner */ v, 1, 2, 3 /* innerEnd */) /* outerEnd */)', 3, 'snoise', 0.4, 0.9],
        ['snoise(sin(v))', 'let v = 0.4', '0.4', '0.9', 'snoise(/* outer */ sin(/* inner */ v /* innerEnd */) /* outerEnd */)', 0, 'sin', 0.4, 0.9],
        ['snoise(0, cos(v))', 'let v = -0.25', '-0.25', '0.75', 'snoise(0, /* outer */ cos(/* inner */ v /* innerEnd */) /* outerEnd */)', 1, 'cos', -0.25, 0.75],
        ['snoise(1, 0, pow(v, 2))', 'let v = 0.4', '0.4', '0.8', 'snoise(1, 0, /* outer */ pow(/* inner */ v, 2 /* innerEnd */) /* outerEnd */)', 2, 'pow', 0.4, 0.8],
        ['snoise(1, 0, 1, abs(v))', 'let v = -0.5', '-0.5', '0.6', 'snoise(1, 0, 1, /* outer */ abs(/* inner */ v /* innerEnd */) /* outerEnd */)', 3, 'abs', -0.5, 0.6]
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
                    const editedProp = readProp(live.replace(fromText, toText))
                    assert.equal(editedProp?.type, 'Call')
                    assert.equal(editedProp?.name, 'snoise')
                    assert.equal(editedProp?.args?.[mathIndex]?.type, 'Call')
                    assert.equal(editedProp?.args?.[mathIndex]?.name, mathName)
                    assert.equal(editedProp?.args?.[mathIndex]?.args?.[0]?.type, 'Number')
                    assert.equal(editedProp?.args?.[mathIndex]?.args?.[0]?.value, expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedProp = readProp(saved)
                    assert.equal(savedProp?.type, 'Call')
                    assert.equal(savedProp?.name, 'snoise')
                    assert.equal(savedProp?.args?.[mathIndex]?.type, 'Call')
                    assert.equal(savedProp?.args?.[mathIndex]?.name, mathName)
                    assert.equal(savedProp?.args?.[mathIndex]?.args?.[0]?.type, 'Number')
                    assert.equal(savedProp?.args?.[mathIndex]?.args?.[0]?.value, expectedOrig)
                    assert.doesNotMatch(saved, /\bv\b/)

                    if (compiled === result) {
                        for (const comment of ['/* root */', '/* prop */', '/* call */', '/* outer */', '/* inner */', '/* innerEnd */', '/* outerEnd */', '/* end */']) {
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

    it('preserves sibling numeric args, binary math args, partial visibility, whole aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: snoise(pow(x, y), z, cos(w), q), whole: wholeNoise}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: snoise(pow(x, y), z, cos(w), q), whole: wholeNoise}\n}']
        ]) {
            const source = [
                'search synth',
                'let x = 0.4',
                'let y = 2',
                'let z = 0.7',
                'let w = 0.3',
                'let q = 1.5',
                'let wholeNoise = snoise(0.5)',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepY = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'y') })
            assert.match(keepY, /snoise\(pow\(0\.4, y\), 0\.7, cos\(0\.3\), 1\.5\)/)
            assert.match(keepY, /whole: snoise\(0\.5\)/)
            const editedKeepY = readProp(keepY.replace('let y = 2', 'let y = 5'), 'a')
            assert.equal(editedKeepY?.args?.[0]?.args?.[0]?.value, 0.4)
            assert.equal(editedKeepY?.args?.[0]?.args?.[1]?.value, 5)
            assert.equal(editedKeepY?.args?.[1]?.value, 0.7)
            assert.equal(editedKeepY?.args?.[2]?.args?.[0]?.value, 0.3)
            assert.equal(editedKeepY?.args?.[3]?.value, 1.5)

            const keepQ = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'q') })
            assert.match(keepQ, /snoise\(pow\(0\.4, 2\), 0\.7, cos\(0\.3\), q\)/)
            assert.equal(readProp(keepQ.replace('let q = 1.5', 'let q = 2.5'), 'a')?.args?.[3]?.value, 2.5)

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, /snoise\(pow\(0\.4, 2\), 0\.7, cos\(0\.3\), 1\.5\)/)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet x = 0.4\nlet y = 0.7\nreturn {c: snoise(sin(x), y)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        const prop = readProp(saved)
        assert.equal(prop?.name, 'snoise')
        assert.equal(prop?.args?.[0]?.name, 'sin')
        assert.equal(prop?.args?.[0]?.args?.[0]?.value, 0.4)
        assert.equal(prop?.args?.[1]?.value, 0.7)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-argument shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = 0.4\nmaybe(1) {\n  let v = 0.8\n  return {c: snoise(sin(v))}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /snoise\(sin\(v\)\)/)
        assert.equal(readProp(savedLocal.replace('0.8', '0.2'))?.args?.[0]?.args?.[0]?.value, 0.2)

        const shared = (secondY, secondZ) => {
            const program = compile(`search synth
let x = 0.4
let y = 2
let z = 0.7
let g = 0.5
part p {
  if (true) {
    return {c: snoise(pow(x, y), z), other: g}
  }
}
maybe(0) { use(p, _id: "first") }
let y = ${secondY}
let z = ${secondZ}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }

        assert.match(shared(2, 0.7), /snoise\(pow\(0\.4, 2\), 0\.7\)/)
        assert.match(shared(5, 0.7), /snoise\(pow\(0\.4, y\), 0\.7\)/)
        assert.match(shared(2, 0.9), /snoise\(pow\(0\.4, 2\), z\)/)
    })

    it('restores signal aliases and excludes nested objects, deeper nesting, nested snoise, named/mixed args, automation, non-finite, and arbitrary calls', () => {
        const cases = [
            ['nested object inline snoise math', 'search synth\nlet v = 0.4\nreturn {outer: {c: snoise(sin(v))}}\nrender(o0)', /snoise\(sin\(v\)\)/],
            ['deeper nested math inside inline snoise', 'search synth\nlet v = 0.4\nreturn {c: snoise(abs(sin(v)))}\nrender(o0)', /sin\(v\)/],
            ['deeper snoise', 'search synth\nlet v = 0.4\nreturn {c: snoise(snoise(snoise(v)))}\nrender(o0)', /snoise\(snoise\(snoise\(v\)\)\)/],
            ['named inner snoise', 'search synth\nlet v = 0.4\nreturn {c: snoise(snoise(x: v))}\nrender(o0)', /snoise\(x: v\)/],
            ['named outer snoise', 'search synth\nlet v = 0.4\nreturn {c: snoise(x: snoise(v))}\nrender(o0)', /snoise\(v\)/],
            ['excess outer arguments', 'search synth\nlet v = 0.4\nreturn {c: snoise(0, 1, 2, 3, snoise(v))}\nrender(o0)', /snoise\(v\)/],
            ['named control in inline snoise', 'search synth\nlet v = 0.4\nreturn {c: snoise(x: sin(v))}\nrender(o0)', /x: sin\(v\)/],
            ['mixed kwargs in inline snoise', 'search synth\nlet v = 0.4\nreturn {c: snoise(sin(v), speed: 1)}\nrender(o0)', /sin\(v\)/],
            ['named control inside math in inline snoise', 'search synth\nlet v = 0.4\nreturn {c: snoise(sin(x: v))}\nrender(o0)', /x: v/],
            ['wrong inner math arity in inline snoise', 'search synth\nlet v = 0.4\nreturn {c: snoise(sin(v, 1))}\nrender(o0)', /sin\(v, 1\)/],
            ['too many snoise args in inline snoise', 'search synth\nlet v = 0.4\nreturn {c: snoise(sin(v), 1, 2, 3, 4)}\nrender(o0)', /sin\(v\)/],
            ['automation inside math in inline snoise', 'search synth\nlet m = midi(channel: 3)\nreturn {c: snoise(sin(m))}\nrender(o0)', /snoise\(sin\(m\)\)/],
            ['automation sibling in inline snoise', 'search synth\nlet m = midi(channel: 3)\nreturn {c: snoise(m, 0.5)}\nrender(o0)', /snoise\(m, 0\.5\)/],
            ['let-bound math alias in inline snoise', 'search synth\nlet v = 0.4\nlet s = sin(v)\nreturn {c: snoise(s)}\nrender(o0)', /snoise\(sin\(0\.4\)\)/],
            ['nested let-bound math alias in inline snoise', 'search synth\nlet v = 0.4\nlet s = sin(cos(v))\nreturn {c: snoise(s)}\nrender(o0)', /snoise\(s\)/],
            ['non-finite numeric arg in inline snoise math', 'search synth\nlet v = 1 / 0\nreturn {c: snoise(sin(v))}\nrender(o0)', /sin\(v\)/],
            ['arbitrary inner call in inline snoise', 'search synth\nlet v = 0.4\nreturn {c: snoise(unknownFn(v))}\nrender(o0)', /unknownFn\(v\)/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            if (!label.includes('arbitrary')) assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
