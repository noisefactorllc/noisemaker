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

describe('detached numeric arguments inside math calls in direct positional snoise returns', () => {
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
                const statement = `return /* root */ ${expr}`
                const source = `search synth\n${decl}\n${body.replace('RETURN', statement)}\nrender(o0)`
                const result = compile(source)
                assert.deepEqual(result.diagnostics, [])

                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    const editedVal = readReturnValue(live.replace(fromText, toText))
                    assert.equal(editedVal?.type, 'Call')
                    assert.equal(editedVal?.name, 'snoise')
                    assert.equal(editedVal?.args?.[mathIndex]?.type, 'Call')
                    assert.equal(editedVal?.args?.[mathIndex]?.name, mathName)
                    assert.equal(editedVal?.args?.[mathIndex]?.args?.[0]?.type, 'Number')
                    assert.equal(editedVal?.args?.[mathIndex]?.args?.[0]?.value, expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedVal = readReturnValue(saved)
                    assert.equal(savedVal?.type, 'Call')
                    assert.equal(savedVal?.name, 'snoise')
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

    it('preserves sibling numeric args, binary math args, partial visibility, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return snoise(pow(a, b), y, cos(z), w)\n}'],
            ['skipped maybe', 'maybe(0) {\n  return snoise(pow(a, b), y, cos(z), w)\n}']
        ]) {
            const source = [
                'search synth',
                'let a = 0.4',
                'let b = 2',
                'let y = 0.5',
                'let z = 0.3',
                'let w = 1.5',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepB = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'b') })
            assert.match(keepB, /snoise\(pow\(0\.4, b\), 0\.5, cos\(0\.3\), 1\.5\)/)
            const editedKeepB = readReturnValue(keepB.replace('let b = 2', 'let b = 5'))
            assert.equal(editedKeepB?.args?.[0]?.args?.[0]?.value, 0.4)
            assert.equal(editedKeepB?.args?.[0]?.args?.[1]?.value, 5)
            assert.equal(editedKeepB?.args?.[1]?.value, 0.5)
            assert.equal(editedKeepB?.args?.[2]?.args?.[0]?.value, 0.3)
            assert.equal(editedKeepB?.args?.[3]?.value, 1.5)

            const keepW = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
            assert.match(keepW, /snoise\(pow\(0\.4, 2\), 0\.5, cos\(0\.3\), w\)/)
            assert.equal(readReturnValue(keepW.replace('let w = 1.5', 'let w = 2.5'))?.args?.[3]?.value, 2.5)

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, /snoise\(pow\(0\.4, 2\), 0\.5, cos\(0\.3\), 1\.5\)/)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet a = 0.4\nlet b = 0.7\nreturn snoise(sin(a), b)\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        const val = readReturnValue(saved)
        assert.equal(val?.name, 'snoise')
        assert.equal(val?.args?.[0]?.name, 'sin')
        assert.equal(val?.args?.[0]?.args?.[0]?.value, 0.4)
        assert.equal(val?.args?.[1]?.value, 0.7)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-argument shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = 0.4\nmaybe(1) {\n  let v = 0.8\n  return snoise(sin(v))\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /snoise\(sin\(v\)\)/)
        assert.equal(readReturnValue(savedLocal.replace('0.8', '0.2'))?.args?.[0]?.args?.[0]?.value, 0.2)

        const shared = (secondB, secondY) => {
            const program = compile(`search synth
let a = 0.4
let b = 2
let y = 0.5
part p {
  if (true) {
    return snoise(pow(a, b), y)
  }
}
maybe(0) { use(p, _id: "first") }
let b = ${secondB}
let y = ${secondY}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }

        assert.match(shared(2, 0.5), /snoise\(pow\(0\.4, 2\), 0\.5\)/)
        assert.match(shared(5, 0.5), /snoise\(pow\(0\.4, b\), 0\.5\)/)
        assert.match(shared(2, 0.9), /snoise\(pow\(0\.4, 2\), y\)/)
    })

    it('restores signal aliases and excludes named/mixed arguments, object properties, deeper nesting, nested snoise, automation, and non-finite args', () => {
        const cases = [
            ['named snoise arg', 'search synth\nlet v = 0.4\nreturn snoise(x: sin(v))\nrender(o0)', /x: sin\(v\)/],
            ['mixed snoise kwargs', 'search synth\nlet v = 0.4\nreturn snoise(sin(v), speed: 1)\nrender(o0)', /sin\(v\)/],
            ['object property snoise math', 'search synth\nlet v = 0.4\nreturn {c: snoise(sin(v))}\nrender(o0)', /snoise\(sin\(0\.4\)\)/],
            ['deeper nested math inside snoise', 'search synth\nlet v = 0.4\nreturn snoise(abs(sin(v)))\nrender(o0)', /sin\(v\)/],
            ['deeper snoise', 'search synth\nlet v = 0.4\nreturn snoise(snoise(snoise(v)))\nrender(o0)', /snoise\(snoise\(snoise\(v\)\)\)/],
            ['named inner snoise', 'search synth\nlet v = 0.4\nreturn snoise(snoise(x: v))\nrender(o0)', /snoise\(x: v\)/],
            ['named outer snoise', 'search synth\nlet v = 0.4\nreturn snoise(x: snoise(v))\nrender(o0)', /snoise\(v\)/],
            ['excess inner arguments', 'search synth\nlet v = 0.4\nreturn snoise(snoise(0, 1, 2, 3, v))\nrender(o0)', /snoise\(0, 1, 2, 3, v\)/],
            ['named control inside math in snoise', 'search synth\nlet v = 0.4\nreturn snoise(sin(x: v))\nrender(o0)', /x: v/],
            ['wrong inner math arity in snoise', 'search synth\nlet v = 0.4\nreturn snoise(sin(v, 1))\nrender(o0)', /sin\(v, 1\)/],
            ['too many snoise args', 'search synth\nlet v = 0.4\nreturn snoise(sin(v), 1, 2, 3, 4)\nrender(o0)', /sin\(v\)/],
            ['automation arg inside math in snoise', 'search synth\nlet m = midi(channel: 3)\nreturn snoise(sin(m))\nrender(o0)', /snoise\(sin\(m\)\)/],
            ['automation sibling arg in snoise', 'search synth\nlet m = midi(channel: 3)\nreturn snoise(m, 0.5)\nrender(o0)', /snoise\(m, 0\.5\)/],
            ['let-bound math alias in snoise', 'search synth\nlet v = 0.4\nlet s = sin(v)\nreturn snoise(s)\nrender(o0)', /snoise\(sin\(0\.4\)\)/],
            ['nested let-bound math alias in snoise', 'search synth\nlet v = 0.4\nlet s = sin(cos(v))\nreturn snoise(s)\nrender(o0)', /snoise\(s\)/],
            ['non-finite numeric arg in snoise math', 'search synth\nlet v = 1 / 0\nreturn snoise(sin(v))\nrender(o0)', /sin\(v\)/],
            ['arbitrary inner call in snoise', 'search synth\nlet v = 0.4\nreturn snoise(unknownFn(v))\nrender(o0)', /unknownFn\(v\)/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            if (!label.includes('arbitrary')) assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
