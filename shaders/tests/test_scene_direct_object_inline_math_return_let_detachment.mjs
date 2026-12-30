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

    it('restores supported inline properties and leaves unsupported calls intact', () => {
        const cases = [
            ['nested object inline math', 'search synth\nlet v = 0.4\nreturn {outer: {c: sin(v)}}\nrender(o0)', /c: sin\(v\)/],
            ['snoise inline call', 'search synth\nlet v = 0.4\nreturn {c: snoise(v)}\nrender(o0)', /c: snoise\(0\.4\)/],
            ['rgb inline call', 'search synth\nlet v = 0.4\nreturn {c: rgb(v, 0.2, 0.3)}\nrender(o0)', /c: rgb\(0\.4, 0\.2, 0\.3\)/],
            ['vec2 inline call', 'search synth\nlet v = 0.4\nreturn {c: vec2(v, 0.2)}\nrender(o0)', /c: vec2\(0\.4, 0\.2\)/],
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

describe('numeric arguments inside math calls in direct object properties', () => {
    const read = text => {
        const active = compile(text.replace('maybe(0)', 'maybe(1)'))
        assert.deepEqual(active.diagnostics, [])
        const value = node => {
            if (node.type === 'Call') return [node.name, ...node.args.map(value)]
            assert.equal(node.type, 'Number')
            return node.value
        }
        return value(findReturnPlan(active).value.properties.c)
    }
    for (const [scope, body] of [
        ['direct', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
        ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it('preserves detached inner arguments in ' + scope + ' returns', () => {
            for (const expr of ['abs(sin(v))', 'pow(sin(v), 2)', 'sin(cos(v))', 'pow(w, cos(v))',
                'rgb(sin(v), 0, 0)', 'rgba(1, cos(v), 0, 1)', 'hsl(0, 1, pow(v, 2))',
                'rgba(0, 0, 1, /* call */ pow(v, /* inner */ w) /* end */)',
                'pow(/* call */ pow(v, /* inner */ w), sin(v) /* end */)']) {
                const statement = 'return {c: ' + expr + ', enabled: true}'
                const source = 'search synth\nlet v = 0.4\nlet w = 2\n' + body.replace('RETURN', statement) + '\nrender(o0)'
                const program = compile(source)
                assert.deepEqual(program.diagnostics, [])
                for (const compiled of /part|maybe/.test(body) ? [program] : [program, structuredClone(program)]) {
                    const live = unparse(compiled)
                    assert.deepEqual(read(live.replace('v = 0.4', 'v = 0')), read(source.replace('v = 0.4', 'v = 0')))
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
                    assert.deepEqual(read(partial.replace('w = 2', 'w = 5')), read(source.replace('w = 2', 'w = 5')))
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved), read(source))
                    if (program === compiled && expr.includes('/* call */')) {
                        for (const marker of ['/* call */', '/* inner */', '/* end */']) assert.equal(saved.split(marker).length, 2)
                    }
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
                    if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('preserves local names and requires agreement across part uses', () => {
        const local = compile('search synth\nlet v = 1\nif (true) { let v = 2\nreturn {c: abs(sin(v))} }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /abs\(sin\(v\)\)/)
        assert.deepEqual(read(saved.replace('v = 2', 'v = 4')), ['abs', ['sin', 4]])
        const localColor = compile('search synth\nlet v = 1\nif (true) { let v = 2\nreturn {c: rgb(sin(v), 0, 0)} }\nrender(o0)')
        assert.deepEqual(localColor.diagnostics, [])
        const savedColor = unparse({ ...localColor, vars: [] })
        assert.deepEqual(read(savedColor.replace('v = 2', 'v = 4')), ['rgb', ['sin', 4], 0, 0])
        const save = (n, expr = 'pow(sin(v), w)') => {
            const program = compile('search synth\nlet v = 1\nlet w = 2\n' +
                'part p { if (true) { return {c: ' + expr + '} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = ' + n + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save(1), /pow\(sin\(1\), 2\)/)
        assert.match(save(3), /pow\(sin\(v\), 2\)/)
        assert.match(save(3, 'sin(pow(v, w))'), /sin\(pow\(v, 2\)\)/)
        assert.match(save(1, 'rgb(sin(v), w, 0)'), /rgb\(sin\(1\), 2, 0\)/)
        assert.match(save(3, 'rgb(sin(v), w, 0)'), /rgb\(sin\(v\), 2, 0\)/)
        assert.match(save(3, 'hsl(0, 1, pow(v, w))'), /hsl\(0, 1, pow\(v, 2\)\)/)
    })

    it('preserves unsupported and deeper expressions', () => {
        for (const expr of ['sin(cos(abs(v)))', '{d: sin(cos(v))}', 'sin(foo(v))', 'foo(sin(v))',
            'rgb(sin(cos(v)), 0, 1)', '{d: hsl(sin(v), 1, 0)}', 'rgb(foo(v), 0, 0)',
            'hsl(h: sin(v), s: 1, l: 0)', 'hsl(sin(v), s: 1, l: 0)', 'rgba(1, cos(x: v), 0, 1)',
            'rgb(sin(v), 0)', 'rgb(pow(v), 0, 0)', 'rgb(sin(m), 0, 1)', 'rgb(sin(z), 0, 0)',
            'pow(sin(v))', 'sin(pow(v))', 'abs(sin(x: v))', 'abs(x: sin(v))',
            'sin(vec2(v, 1))', 'sin(cos(m))', 'sin(cos(z))']) {
            const program = compile('search synth\nlet v = 2\nlet m = midi(channel: 3)\nlet z = 1 / 0\nreturn {c: ' + expr + '}\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            assert.equal(unparse({ ...program, vars: [] }).split('return ')[1], unparse(program).split('return ')[1])
        }
        const vecMath = compile('search synth\nlet v = 2\nreturn {c: vec2(sin(v), 1)}\nrender(o0)')
        assert.deepEqual(vecMath.diagnostics, [])
        assert.match(unparse({ ...vecMath, vars: [] }), /vec2\(sin\(2\), 1\)/)
    })
})
