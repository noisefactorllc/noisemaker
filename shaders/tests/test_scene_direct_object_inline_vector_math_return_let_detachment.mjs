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

describe('detached numeric arguments inside math calls in inline vector properties of direct object returns', () => {
    for (const [label, decl, fromText, toText, expr, vecName, mathIndex, mathName, expectedOrig, expectedEdited] of [
        ['vec2(snoise(v), 1)', 'let v = 0.4', '0.4', '0.9', 'vec2(/* outer */ snoise(/* inner */ v /* innerEnd */), 1 /* outerEnd */)', 'vec2', 0, 'snoise', 0.4, 0.9],
        ['vec3(1, snoise(v, 1), 0)', 'let v = 0.4', '0.4', '0.9', 'vec3(1, /* outer */ snoise(/* inner */ v, 1 /* innerEnd */), 0 /* outerEnd */)', 'vec3', 1, 'snoise', 0.4, 0.9],
        ['vec4(0, 1, 0, snoise(v, 1, 2, 3))', 'let v = 0.4', '0.4', '0.9', 'vec4(0, 1, 0, /* outer */ snoise(/* inner */ v, 1, 2, 3 /* innerEnd */) /* outerEnd */)', 'vec4', 3, 'snoise', 0.4, 0.9],
        ['vec2(sin(v), 0.5)', 'let v = 0.4', '0.4', '0.9', 'vec2(/* outer */ sin(/* inner */ v /* innerEnd */), 0.5 /* outerEnd */)', 'vec2', 0, 'sin', 0.4, 0.9],
        ['vec3(1, cos(v), 0)', 'let v = -0.25', '-0.25', '0.75', 'vec3(1, /* outer */ cos(/* inner */ v /* innerEnd */), 0 /* outerEnd */)', 'vec3', 1, 'cos', -0.25, 0.75],
        ['vec4(0, 1, 0, pow(v, 2))', 'let v = 0.4', '0.4', '0.8', 'vec4(0, 1, 0, /* outer */ pow(/* inner */ v, 2 /* innerEnd */) /* outerEnd */)', 'vec4', 3, 'pow', 0.4, 0.8]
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
                    assert.equal(editedProp?.name, vecName)
                    assert.equal(editedProp?.args?.[mathIndex]?.type, 'Call')
                    assert.equal(editedProp?.args?.[mathIndex]?.name, mathName)
                    assert.equal(editedProp?.args?.[mathIndex]?.args?.[0]?.type, 'Number')
                    assert.equal(editedProp?.args?.[mathIndex]?.args?.[0]?.value, expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedProp = readProp(saved)
                    assert.equal(savedProp?.type, 'Call')
                    assert.equal(savedProp?.name, vecName)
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

    it('preserves sibling numeric components, binary math args, partial visibility, whole aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: vec3(pow(x, y), z, cos(w)), whole: wholeVec}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: vec3(pow(x, y), z, cos(w)), whole: wholeVec}\n}']
        ]) {
            const source = [
                'search synth',
                'let x = 0.4',
                'let y = 2',
                'let z = 0.7',
                'let w = 0.3',
                'let wholeVec = vec2(1, 2)',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepY = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'y') })
            assert.match(keepY, /vec3\(pow\(0\.4, y\), 0\.7, cos\(0\.3\)\)/)
            assert.match(keepY, /whole: vec2\(1, 2\)/)
            const editedKeepY = readProp(keepY.replace('let y = 2', 'let y = 5'), 'a')
            assert.equal(editedKeepY?.args?.[0]?.args?.[0]?.value, 0.4)
            assert.equal(editedKeepY?.args?.[0]?.args?.[1]?.value, 5)
            assert.equal(editedKeepY?.args?.[1]?.value, 0.7)
            assert.equal(editedKeepY?.args?.[2]?.args?.[0]?.value, 0.3)

            const keepZ = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'z') })
            assert.match(keepZ, /vec3\(pow\(0\.4, 2\), z, cos\(0\.3\)\)/)
            assert.equal(readProp(keepZ.replace('let z = 0.7', 'let z = 0.9'), 'a')?.args?.[1]?.value, 0.9)

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, /vec3\(pow\(0\.4, 2\), 0\.7, cos\(0\.3\)\)/)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet x = 0.4\nlet z = 0.7\nreturn {c: vec2(sin(x), z)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        const prop = readProp(saved)
        assert.equal(prop?.name, 'vec2')
        assert.equal(prop?.args?.[0]?.name, 'sin')
        assert.equal(prop?.args?.[0]?.args?.[0]?.value, 0.4)
        assert.equal(prop?.args?.[1]?.value, 0.7)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-argument shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = 0.4\nmaybe(1) {\n  let v = 0.8\n  return {c: vec2(sin(v), 0.5)}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /vec2\(sin\(v\), 0\.5\)/)
        assert.equal(readProp(savedLocal.replace('0.8', '0.2'))?.args?.[0]?.args?.[0]?.value, 0.2)

        const shared = (secondY, secondZ) => {
            const program = compile(`search synth
let x = 0.4
let y = 2
let z = 0.7
let g = 0.5
part p {
  if (true) {
    return {c: vec2(pow(x, y), z), other: g}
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

        assert.match(shared(2, 0.7), /vec2\(pow\(0\.4, 2\), 0\.7\)/)
        assert.match(shared(5, 0.7), /vec2\(pow\(0\.4, y\), 0\.7\)/)
        assert.match(shared(2, 0.9), /vec2\(pow\(0\.4, 2\), z\)/)
    })

    it('preserves direct vector returns and excludes nested objects, map ranges, deeper nesting, non-math/named/unknown calls, automation, let-bound math, and non-finite args', () => {
        const cases = [
            ['direct vector return', 'search synth\nlet v = 0.4\nreturn vec2(sin(v), 0.5)\nrender(o0)', /vec2\(sin\(0\.4\), 0\.5\)/],
            ['map range deeper vector math', 'search synth\nlet v = 0.4\nreturn {c: map(0.5, vec2(abs(sin(v)), 1), vec2(0, 1))}\nrender(o0)', /sin\(v\)/],
            ['nested object inline vector math', 'search synth\nlet v = 0.4\nreturn {outer: {c: vec2(sin(v), 0.5)}}\nrender(o0)', /vec2\(sin\(v\), 0\.5\)/],
            ['deeper nested math inside inline vector', 'search synth\nlet v = 0.4\nreturn {c: vec2(abs(sin(v)), 0.5)}\nrender(o0)', /sin\(v\)/],
            ['inline color property with math', 'search synth\nlet v = 0.4\nreturn {c: rgb(sin(v), 0, 0)}\nrender(o0)', /rgb\(sin\(0\.4\), 0, 0\)/],
            ['named snoise inside inline vector', 'search synth\nlet v = 0.4\nreturn {c: vec2(snoise(x: v), 0.5)}\nrender(o0)', /vec2\(snoise\(x: v\), 0\.5\)/],
            ['nested vector property', 'search synth\nlet v = 0.4\nreturn {outer: {c: vec2(snoise(v), 0.5)}}\nrender(o0)', /vec2\(snoise\(v\), 0\.5\)/],
            ['snoise inside invalid vector', 'search synth\nlet v = 0.4\nreturn {c: vec3(snoise(v), 0.5)}\nrender(o0)', /vec3\(snoise\(v\), 0\.5\)/],
            ['named control in inner math', 'search synth\nlet v = 0.4\nreturn {c: vec2(sin(x: v), 0.5)}\nrender(o0)', /x: v/],
            ['named control on vector', 'search synth\nlet v = 0.4\nreturn {c: vec2(x: sin(v), y: 0.5)}\nrender(o0)', /sin\(v\)/],
            ['wrong inner math arity', 'search synth\nlet v = 0.4\nreturn {c: vec2(sin(v, 1), 0.5)}\nrender(o0)', /sin\(v, 1\)/],
            ['wrong vector arity', 'search synth\nlet v = 0.4\nreturn {c: vec2(sin(v))}\nrender(o0)', /sin\(v\)/],
            ['automation arg inside vector math', 'search synth\nlet m = midi(channel: 3)\nreturn {c: vec2(sin(m), 0.5)}\nrender(o0)', /vec2\(sin\(m\), 0\.5\)/],
            ['deeper let-bound math alias inside vector', 'search synth\nlet v = 0.4\nlet s = abs(sin(v))\nreturn {c: vec2(s, 0.5)}\nrender(o0)', /vec2\(s, 0\.5\)/],
            ['non-finite numeric argument', 'search synth\nlet v = 1 / 0\nreturn {c: vec2(sin(v), 0.5)}\nrender(o0)', /sin\(v\)/],
            ['arbitrary inner call', 'search synth\nlet v = 0.4\nreturn {c: vec2(unknownFn(v), 0.5)}\nrender(o0)', /unknownFn\(v\)/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            if (!label.includes('arbitrary')) assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
