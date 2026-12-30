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

function readInlineMap(text, key = 'c') {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const prop = findReturnPlan(active)?.value?.properties?.[key]
    assert.equal(prop?.type, 'Call')
    assert.equal(prop.name, 'map')
    assert.equal(prop.args?.length, 3)
    const [x, from, to] = prop.args
    assert.equal(x.type, 'Number')
    assert.equal(from.type, 'Call')
    assert.equal(from.name, 'vec2')
    assert.equal(to.type, 'Call')
    assert.equal(to.name, 'vec2')
    return [x.value, ...from.args.map(a => a.value), ...to.args.map(a => a.value)]
}

describe('detached numeric inputs in inline map properties of direct object returns', () => {
    for (const [scope, body] of [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) {\n  RETURN\n}'],
        ['active maybe', 'maybe(1) {\n  RETURN\n}'],
        ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
        ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
        ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
    ]) {
        it(`retains detached positional input in ${scope} returns`, () => {
            const statement = 'return /* root */ {/* prop */ c: /* call */ map(/* arg */ v, /* from */ vec2(0, 1), /* to */ vec2(0, 10)) /* end */}'
            const source = `search synth\nlet v = 0.4\n${body.replace('RETURN', statement)}\nrender(o0)`
            const result = compile(source)
            assert.deepEqual(result.diagnostics, [])

            const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
            for (const compiled of copies) {
                const live = unparse(compiled)
                assert.deepEqual(readInlineMap(live.replace('let v = 0.4', 'let v = 0.85')), [0.85, 0, 1, 0, 10])

                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(readInlineMap(saved), [0.4, 0, 1, 0, 10])

                if (compiled === result) {
                    for (const comment of ['/* root */', '/* prop */', '/* call */', '/* arg */', '/* from */', '/* to */', '/* end */']) {
                        assert.equal(saved.split(comment).length, 2, `${scope}: ${comment}`)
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

    it('preserves whole aliases, partial visibility, literal inline siblings, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: map(x, vec2(0, 1), vec2(0, 10)), whole: w, fixed: map(0.2, vec2(0, 1), vec2(2, 4))}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: map(x, vec2(0, 1), vec2(0, 10)), whole: w, fixed: map(0.2, vec2(0, 1), vec2(2, 4))}\n}']
        ]) {
            const source = `search synth\nlet x = 0.4\nlet w = map(0.3, vec2(-1, 1), vec2(0, 5))\n${body}\nrender(o0)`
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepX = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'x') })
            assert.match(keepX, /a: map\(x, vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.match(keepX, /whole: map\(0\.3, vec2\(-1, 1\), vec2\(0, 5\)\)/)
            assert.deepEqual(readInlineMap(keepX.replace('x = 0.4', 'x = 0.75'), 'a'), [0.75, 0, 1, 0, 10])

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, /a: map\(0\.4, vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.match(saved, /whole: map\(0\.3, vec2\(-1, 1\), vec2\(0, 5\)\)/)
            assert.match(saved, /fixed: map\(0\.2, vec2\(0, 1\), vec2\(2, 4\)\)/)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet v = 0.4\nreturn {c: map(v, vec2(0, 1), vec2(0, 10))}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.deepEqual(readInlineMap(saved), [0.4, 0, 1, 0, 10])
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = 0.4\nmaybe(1) {\n  let v = 0.9\n  return {c: map(v, vec2(0, 1), vec2(0, 10))}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /c: map\(v, vec2\(0, 1\), vec2\(0, 10\)\)/)
        assert.deepEqual(readInlineMap(savedLocal.replace('v = 0.9', 'v = 0.25')), [0.25, 0, 1, 0, 10])

        const shared = secondA => {
            const program = compile(`search synth
let a = 0.2
let b = 3
part p {
  if (true) {
    return {c: map(a, vec2(0, 1), vec2(0, 10)), other: b}
  }
}
maybe(0) { use(p, _id: "first") }
let a = ${secondA}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(shared(0.2), /c: map\(0\.2, vec2\(0, 1\), vec2\(0, 10\)\), other: 3/)
        assert.match(shared(0.7), /c: map\(a, vec2\(0, 1\), vec2\(0, 10\)\), other: 3/)
    })

    it('restores both literal range aliases and their input in an inline map', () => {
        const compiled = compile('search synth\nlet v = 0.4\nlet r = vec2(0, 1)\nlet t = vec2(0, 10)\nreturn {c: map(v, r, t)}\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /c: map\(0\.4, vec2\(0, 1\), vec2\(0, 10\)\)/)
        assert.deepEqual(readInlineMap(saved), [0.4, 0, 1, 0, 10])
    })

    it('excludes nested objects, extra arguments, named controls, invalid ranges, and automation', () => {
        const cases = [
            ['nested object inline map', 'search synth\nlet v = 0.4\nreturn {outer: {c: map(v, vec2(0, 1), vec2(0, 10))}}\nrender(o0)', /c: map\(v, vec2\(0, 1\), vec2\(0, 10\)\)/],
            ['1-arg map', 'search synth\nlet v = 0.4\nreturn {c: map(v)}\nrender(o0)', /c: map\(v\)/],
            ['2-arg map', 'search synth\nlet v = 0.4\nreturn {c: map(v, vec2(0, 1))}\nrender(o0)', /c: map\(v, vec2\(0, 1\)\)/],
            ['4-arg map with clamp', 'search synth\nlet v = 0.4\nreturn {c: map(v, vec2(0, 1), vec2(0, 10), true)}\nrender(o0)', /c: map\(v, vec2\(0, 1\), vec2\(0, 10\), true\)/],
            ['named map controls', 'search synth\nlet v = 0.4\nreturn {c: map(x: v, from: vec2(0, 1), to: vec2(0, 10))}\nrender(o0)', /x: v/],
            ['mixed keyword map controls', 'search synth\nlet v = 0.4\nreturn {c: map(v, from: vec2(0, 1), to: vec2(0, 10))}\nrender(o0)', /from: vec2\(0, 1\),\s*to: vec2\(0, 10\),\s*v/],
            ['clamp keyword map', 'search synth\nlet v = 0.4\nreturn {c: map(v, vec2(0, 1), vec2(0, 10), clamp: true)}\nrender(o0)', /clamp: true,\s*v/],
            ['automation input', 'search synth\nlet m = midi(channel: 3)\nreturn {c: map(m, vec2(0, 1), vec2(0, 10))}\nrender(o0)', /c: map\(m, vec2\(0, 1\), vec2\(0, 10\)\)/],
            ['short second range alias', 'search synth\nlet v = 0.4\nlet r = vec2(0, 1)\nlet t = vec2(0)\nreturn {c: map(v, r, t)}\nrender(o0)', /c: map\(v, r, t\)/],
            ['non-finite component of an aliased vec2 range', 'search synth\nlet v = 0.4\nlet a = 1 / 0\nlet r = vec2(a, 1)\nreturn {c: map(v, r, vec2(0, 10))}\nrender(o0)', /c: map\(v, r, vec2\(0, 10\)\)/],
            ['non-finite range alias', 'search synth\nlet v = 0.4\nlet lo = 1 / 0\nreturn {c: map(v, vec2(lo, 1), vec2(0, 10))}\nrender(o0)', /c: map\(v, vec2\(lo, 1\), vec2\(0, 10\)\)/],
            ['non-vec2 range', 'search synth\nlet v = 0.4\nreturn {c: map(v, vec3(0, 1, 2), vec2(0, 10))}\nrender(o0)', /c: map\(v, vec3\(0, 1, 2\), vec2\(0, 10\)\)/],
            ['non-finite range component', 'search synth\nlet v = 0.4\nreturn {c: map(v, vec2(0, 1), vec2(0, 1 / 0))}\nrender(o0)', /c: map\(v, vec2\(0, 1\), vec2\(0, 1 \/ 0\)\)/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})

describe('detached scalar map inputs with scalar range bindings', () => {
    for (const [label, wrap] of [['direct', expr => expr], ['inline', expr => '{c: ' + expr + '}']]) {
        const build = source => {
            const result = compile(source)
            assert.deepEqual(result.diagnostics, [])
            return result
        }
        const program = body => build('search synth\nlet x = 0.8\nlet v = 0.4\nlet u = 10\n' + body + '\nrender(o0)')
        const statement = 'return ' + wrap('map(x, vec2(v, 1), vec2(0, u))')
        for (const [name, body] of [
            ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'],
            ['active', 'maybe(1) { RETURN }'], ['skipped', 'maybe(0) { RETURN }'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('retains both ranges in ' + label + ' ' + name + ' returns', () => {
                const expr = 'map(/* input */ x, vec2(/* from */ v, 1), vec2(0, /* to */ u))'
                const compiled = program(body.replace('RETURN', 'return ' + wrap(expr)))
                const read = text => {
                    const value = findReturnPlan(build(text.replace('maybe(0)', 'maybe(1)'))).value
                    const [x, from, to] = (value.properties?.c ?? value).args
                    assert.equal(from.args[0].type, 'Number')
                    return [x.value, from.args[0].value, to.args[1].value]
                }
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(read(saved), [0.8, 0.4, 10])
                for (const marker of ['/* input */', '/* from */', '/* to */']) assert.equal(saved.split(marker).length, 2)
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name !== 'v') })
                assert.deepEqual(read(partial.replace('x = 0.8', 'x = 0.6').replace('u = 10', 'u = 7')), [0.6, 0.4, 7])
                const reopened = build(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
            })
        }

        it('preserves local names and conflicting values in ' + label + ' maps', () => {
            const save = body => unparse({ ...program(body), vars: [] })
            const compiled = program(statement)
            const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
            assert.match(unparse({ ...compiled, vars: [], ast: undefined, plans }), /map\(0\.8, vec2\(0\.4, 1\), vec2\(0, 10\)\)/)
            assert.match(save('if (true) { let v = 0.9\n' + statement + ' }'), /map\(0\.8, vec2\(v, 1\), vec2\(0, 10\)\)/)
            const part = 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => save(part + 'let ' + decl + '\nuse(p, _id: "last")')
            assert.match(shared('x = 0.1'), /map\(x, vec2\(0\.4, 1\), vec2\(0, 10\)\)/)
            assert.match(shared('v = 0.3'), /map\(0\.8, vec2\(v, 1\), vec2\(0, 10\)\)/)
            assert.match(shared('u = 8'), /map\(0\.8, vec2\(0\.4, 1\), vec2\(0, u\)\)/)
            for (const field of ['sin(x: v)', 'snoise(x: v)', 'sin(cos(v))', 'snoise(sin(v))', 'sin(v, 1)']) {
                assert.match(save(statement.replace('vec2(v', 'vec2(' + field)), /\bv\b/)
            }
        })
    }
})
