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

    it('restores direct vector arguments and signal aliases and excludes deeper nesting, nested objects, automation, named controls, non-finite numbers, and arbitrary calls', () => {
        const cases = [
            ['deeper nesting abs(sin(cos(v)))', 'search synth\nlet v = 0.4\nreturn abs(sin(cos(v)))\nrender(o0)', /cos\(v\)/],
            ['nested object property math', 'search synth\nlet v = 0.4\nreturn {outer: {c: abs(sin(v))}}\nrender(o0)', /abs\(sin\(v\)\)/],
            ['vector outer call with nested math', 'search synth\nlet v = 0.4\nreturn vec2(sin(v), 1)\nrender(o0)', /vec2\(sin\(0\.4\), 1\)/],
            ['snoise outer call with nested math', 'search synth\nlet v = 0.4\nreturn snoise(sin(v))\nrender(o0)', /snoise\(sin\(0\.4\)\)/],
            ['snoise inner call inside math', 'search synth\nlet v = 0.4\nreturn abs(snoise(v))\nrender(o0)', /abs\(snoise\(0\.4\)\)/],
            ['automation arg inside nested math', 'search synth\nlet m = midi(channel: 3)\nreturn abs(sin(m))\nrender(o0)', /abs\(sin\(m\)\)/],
            ['vector arg inside nested math', 'search synth\nlet v = vec2(1, 2)\nreturn abs(sin(v))\nrender(o0)', /abs\(sin\(v\)\)/],
            ['named control in outer math', 'search synth\nlet v = 0.4\nreturn abs(x: sin(v))\nrender(o0)', /sin\(v\)/],
            ['named control in inner math', 'search synth\nlet v = 0.4\nreturn abs(sin(x: v))\nrender(o0)', /x: v/],
            ['wrong inner math arity', 'search synth\nlet v = 0.4\nreturn abs(sin(v, 1))\nrender(o0)', /sin\(v, 1\)/],
            ['wrong outer math arity', 'search synth\nlet v = 0.4\nreturn pow(sin(v))\nrender(o0)', /sin\(v\)/],
            ['let-bound inner math call', 'search synth\nlet v = 0.4\nlet s = sin(v)\nreturn abs(s)\nrender(o0)', /abs\(sin\(0\.4\)\)/],
            ['nested let-bound inner math call', 'search synth\nlet v = 0.4\nlet s = sin(cos(v))\nreturn abs(s)\nrender(o0)', /abs\(s\)/],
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

describe('detached math arguments in direct vector returns', () => {
    const check = source => {
        const result = compile(source)
        assert.deepEqual(result.diagnostics, [])
        return result
    }

    for (const [expr, index, slot, other] of [
        ['vec2(/* call */ snoise(/* value */ v), u)', 0, 0, 1],
        ['vec3(u, /* call */ snoise(u, /* value */ v), 0)', 1, 1, 0],
        ['vec4(0, 1, u, /* call */ snoise(u, 1, 2, /* value */ v))', 3, 3, 2],
        ['vec2(/* call */ sin(/* value */ v), u)', 0, 0, 1],
        ['vec3(u, /* call */ cos(/* value */ v), 0)', 1, 0, 0],
        ['vec4(0, 1, u, /* call */ pow(u, /* value */ v))', 3, 1, 2]
    ]) {
        for (const [name, body] of [
            ['compiled', 'RETURN'],
            ['branch', 'if (true) { RETURN }'],
            ['active', 'maybe(1) { RETURN }'],
            ['skipped', 'maybe(0) { RETURN }'],
            ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('retains ' + expr + ' in ' + name + ' returns', () => {
                const statement = 'return /* vector */ ' + expr
                const compiled = check('search synth\nlet v = 0.4\nlet u = 0.2\n' + body.replace('RETURN', statement) + '\nrender(o0)')
                const read = text => findReturnPlan(check(text.replace('maybe(0)', 'maybe(1)'))).value.args
                const live = unparse(compiled)
                assert.equal(read(live.replace('v = 0.4', 'v = 0.7'))[index].args[slot].value, 0.7)
                const partial = { ...compiled, vars: compiled.vars.filter(variable => variable.name === 'u') }
                const saved = unparse(partial)
                const args = read(saved.replace('u = 0.2', 'u = 0.3'))
                assert.equal(args[index].args[slot].value, 0.4)
                assert.equal(args[other].value, 0.3)
                if (slot === 1) assert.equal(args[index].args[0].value, 0.3)
                const reopened = check(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                for (const marker of ['/* vector */', '/* call */', '/* value */']) assert.equal(saved.split(marker).length, 2)
                assert.equal(unparse(compiled), live)
            })
        }
    }

    it('retains a detached argument in a source-free compiled return', () => {
        const compiled = check('search synth\nlet v = 0.4\nreturn vec2(sin(v), 0.5)\nrender(o0)')
        const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
        const saved = unparse({ ...compiled, plans, vars: [] })
        const reopened = check(saved)
        assert.equal(findReturnPlan(reopened).value.args[0].args[0].value, 0.4)
        assert.equal(unparse(reopened), saved)
    })

    it('checks shared part agreement for each argument independently', () => {
        const save = value => {
            const compiled = check('search synth\nlet v = 0.4\nlet u = 0.2\n' +
                'part p { if (true) { return vec2(pow(u, v), sin(v)) } }\n' +
                'maybe(0) { use(p, _id: "first") }\nlet v = ' + value + '\nuse(p, _id: "last")\nrender(o0)')
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save(0.4), /vec2\(pow\(0\.2, 0\.4\), sin\(0\.4\)\)/)
        assert.match(save(0.7), /vec2\(pow\(0\.2, v\), sin\(v\)\)/)
    })

    it('keeps local, visible, nonnumeric and deeper bindings', () => {
        for (const [decl, body] of [
            ['0.4', 'if (true) { let v = 0.7\nreturn vec2(sin(v), 0) }'],
            ['midi(channel: 3)', 'return vec2(sin(v), 0)'],
            ['0.4', 'return vec2(abs(sin(v)), 0)'],
            ['0.4', 'return vec2(snoise(x: v), 0)'],
            ['0.4', 'return vec2(snoise(v, 1, 2, 3, 4), 0)'],
            ['0.4', 'return vec2(abs(snoise(v)), 0)'],
            ['0.4', 'return vec3(snoise(v), 0)'],
            ['0.4', 'return vec2(snoise(v), y: 0)'],
            ['0.4', 'return vec2(unknown(v), 0)'],
            ['0.4', 'return vec2(sin(x: v), 0)'],
            ['0.4', 'return vec2(sin(v, 0), 0)'],
            ['0.4', 'return map(0.5, vec2(abs(sin(v)), 1), vec2(0, 1))'],
            ['0.4', 'return {c: map(0.5, vec2(sin(x: v), 1), vec2(0, 1))}']
        ]) {
            const compiled = check('search synth\nlet v = ' + decl + '\n' + body + '\nrender(o0)')
            assert.match(unparse({ ...compiled, vars: [] }), /(?:sin|snoise|unknown)\((?:x: )?v\b/)
        }
        const compiled = check('search synth\nlet v = 0.4\nreturn vec2(sin(v), 0)\nrender(o0)')
        assert.match(unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['v'] }), /sin\(v\)/)
    })
})

for (const inline of [false, true]) {
    const wrap = expr => inline ? '{ /* prop */ c: ' + expr + ' }' : expr
    const read = text => {
        const value = readReturnValue(text)
        return inline ? value.properties.c : value
    }
    const program = src => {
        const compiled = compile('search synth\nlet v = 0.4\nlet u = 2\n' + src + '\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }

    describe('positional signal aliases in ' + (inline ? 'inline' : 'direct') + ' numeric returns', () => {
        for (const [fn, signal] of [['sin', 'sin(v)'], ['snoise', 'snoise(1, v)']]) {
            const build = body => program('let w = ' + signal + '\n' + body)
            for (const [expr, slot] of [
                ['sin(w)', 0], ['pow(w, u)', 0], ['max(u, w)', 1],
                ['snoise(w)', 0], ['snoise(w, u)', 0], ['snoise(u, w)', 1],
                ['snoise(u, v, w)', 2], ['snoise(u, v, 1, w)', 3]
            ]) {
                it('restores ' + signal + ' in ' + expr, () => {
                    const statement = 'return ' + wrap(expr.replace(/\bw\b/, '/* signal */ w'))
                    const input = text => {
                        const outer = read(text)
                        assert.equal(outer.name, expr.split('(')[0])
                        const call = outer.args[slot]
                        assert.equal(call.type, 'Call')
                        assert.equal(call.name, fn)
                        if (fn === 'snoise') assert.equal(call.args[0].value, 1)
                        return call.args.at(-1).value
                    }
                    for (const body of [statement, 'if (true) { ' + statement + ' }', 'maybe(0) { ' + statement + ' }',
                        'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p) }']) {
                        const compiled = build(body)
                        const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                        assert.equal(input(unparse(compiled).replace('v = 0.4', 'v = 0.7')), 0.7)
                        const saved = save()
                        assert.equal(input(saved), 0.4)
                        assert.equal(saved.split('/* signal */').length, 2)
                        assert.equal(input(save('v').replace('v = 0.4', 'v = 0.8')), 0.8)
                        assert.match(save('v', 'w'), /\/\* signal \*\/\s*w\b/)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        if (body === statement) {
                            const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
                            const plan = { ...compiled, plans, vars: [], ast: undefined }
                            assert.equal(input(unparse(plan)), 0.4)
                            assert.match(unparse(plan, {}, { visibleLets: ['w'] }), /\bw\b/)
                        }
                    }
                })
            }
            for (const [expr, outer, slot] of [
                ['sin(cos(w))', 0, 0], ['max(u, cos(w))', 1, 0], ['sin(snoise(w, u))', 0, 0],
                ['snoise(cos(w), v)', 0, 0], ['snoise(snoise(w, u), v)', 0, 0], ['snoise(u, snoise(v, w))', 1, 1]
            ]) {
                it('restores the inner ' + signal + ' alias in ' + expr, () => {
                    const statement = 'return ' + wrap(expr.replace('w', '/* inner */ w'))
                    const input = text => {
                        const inner = read(text).args[outer].args[slot]
                        assert.equal(inner.type, 'Call')
                        assert.equal(inner.name, fn)
                        if (fn === 'snoise') assert.equal(inner.args[0].value, 1)
                        return inner.args.at(-1).value
                    }
                    for (const body of [statement, 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p) }']) {
                        const compiled = build(body)
                        const live = unparse(compiled)
                        assert.equal(input(live.replace('v = 0.4', 'v = 0.7')), 0.7)
                        const saved = unparse({ ...compiled, vars: [] })
                        assert.equal(input(saved), 0.4)
                        assert.equal(saved.split('/* inner */').length, 2)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v') })
                        assert.equal(input(partial.replace('v = 0.4', 'v = 0.8')), 0.8)
                        assert.equal(unparse(compiled), live)
                        if (body === statement) {
                            const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
                            const plan = { ...compiled, plans, vars: [], ast: undefined }
                            assert.equal(input(unparse(plan)), 0.4)
                            assert.match(unparse(plan, {}, { visibleLets: ['w'] }), /\bw\b/)
                        }
                    }
                })
            }
            it('resolves ' + signal + ' inside shared and shadowed signal arguments', () => {
                const stmt = 'return ' + wrap('max(snoise(w, u), v)')
                const local = build('if (true) { let v = 0.9\n' + stmt + ' }')
                const partial = unparse({ ...local, vars: local.vars.filter(item => item.name === 'v') })
                assert.equal(read(partial).args[0].args[0].args.at(-1).value, 0.4)
                assert.equal(read(partial).args[1].value, 0.9)
                const shadow = build('if (true) { let w = cos(0.4)\n' + stmt + ' }')
                assert.match(unparse({ ...shadow, vars: [] }), /max\(snoise\(w, 2\), 0\.4\)/)
                const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = decl => unparse({ ...build(part + decl + '\nuse(p, _id: "last")'), vars: [] })
                assert.equal(read(shared('let w = ' + signal)).args[0].args[0].args.at(-1).value, 0.4)
                assert.match(shared('let w = cos(v)'), /max\(snoise\(w, 2\), 0\.4\)/)
                assert.match(shared('let w = ' + signal.replace('v', '0.7')), /max\(snoise\(w, 2\), 0\.4\)/)
                assert.match(shared('let u = 5'), /max\(snoise\((sin|snoise)\(.*\), u\), 0\.4\)/)
            })
            it('requires a matching reference for the inner ' + signal + ' alias', () => {
                const saved = mutate => {
                    const compiled = build('return ' + wrap('snoise(cos(w), u)'))
                    const val = findReturnPlan(compiled).value
                    const call = inline ? val.properties.c : val
                    mutate(call.args[0].args[0])
                    return unparse({ ...compiled, vars: [] })
                }
                assert.match(saved(arg => { arg._varRef = 'other' }), /cos\(w\)/)
                assert.match(saved(arg => { delete arg.args[0] }), /cos\(w\)/)
                assert.match(saved(arg => { arg.args[0].value = Infinity }), /cos\(w\)/)
            })
            for (const [expr, outer, slot] of [
                ['sin(cos(z))', 0, 0], ['max(u, cos(z))', 1, 0], ['sin(snoise(z, u))', 0, 0],
                ['snoise(cos(z), v)', 0, 0], ['snoise(snoise(z, u), v)', 0, 0], ['snoise(u, snoise(v, z))', 1, 1]
            ]) {
                it('restores a dependent ' + signal + ' alias in ' + expr, () => {
                    const statement = 'return ' + wrap(expr.replace('z', '/* alias */ z'))
                    const input = text => {
                        const alias = read(text).args[outer].args[slot]
                        assert.equal(alias.name, 'cos')
                        const inner = alias.args[0]
                        assert.equal(inner.name, fn)
                        if (fn === 'snoise') assert.equal(inner.args[0].value, 1)
                        return inner.args.at(-1).value
                    }
                    for (const body of [statement, 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p) }']) {
                        const compiled = build('let z = cos(w)\n' + body)
                        const live = unparse(compiled)
                        assert.equal(input(live.replace('v = 0.4', 'v = 0.7')), 0.7)
                        const saved = unparse({ ...compiled, vars: [] })
                        assert.equal(input(saved), 0.4)
                        assert.equal(saved.split('/* alias */').length, 2)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v') })
                        assert.equal(input(partial.replace('v = 0.4', 'v = 0.8')), 0.8)
                        assert.equal(unparse(compiled), live)
                        if (body === statement) {
                            const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
                            const plan = { ...compiled, plans, vars: [], ast: undefined }
                            assert.equal(input(unparse(plan)), 0.4)
                            assert.match(unparse(plan, {}, { visibleLets: ['z'] }), /\bz\b/)
                        }
                    }
                })
            }
            it('preserves shared and shadowed inputs of a dependent ' + signal + ' alias', () => {
                const stmt = 'return ' + wrap('max(snoise(z, u), v)')
                const save = (body, keep = []) => {
                    const compiled = build('let z = cos(w)\n' + body)
                    return unparse({ ...compiled, vars: compiled.vars.filter(item => keep.includes(item.name)) })
                }
                const input = text => read(text).args[0].args[0].args[0].args.at(-1).value
                assert.match(save(stmt, ['v', 'w']), /cos\(w\)/)
                assert.equal(input(save('if (true) { let w = 0.7\n' + stmt + ' }', ['v', 'w'])), 0.4)
                const shadow = save('if (true) { let v = 0.9\n' + stmt + ' }', ['v'])
                assert.equal(input(shadow), 0.4)
                assert.equal(read(shadow).args[1].value, 0.9)
                const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = decl => save(part + decl + '\nuse(p, _id: "last")')
                assert.equal(input(shared('let z = cos(w)')), 0.4)
                assert.match(shared('let w = sin(0.7)\nlet z = cos(w)'), /max\(snoise\(z, 2\), 0\.4\)/)
                assert.match(shared('let u = 5'), /max\(snoise\(cos\(.*\), u\), 0\.4\)/)
            })
            it('checks dependent ' + signal + ' bindings and depth', () => {
                const saved = mutate => {
                    const compiled = build('let z = cos(w)\nreturn ' + wrap('snoise(cos(z), u)'))
                    const val = findReturnPlan(compiled).value
                    const call = inline ? val.properties.c : val
                    mutate(call.args[0].args[0])
                    return unparse({ ...compiled, vars: [] })
                }
                assert.match(saved(arg => { arg._varRef = 'other' }), /cos\(z\)/)
                assert.match(saved(arg => { delete arg.args[0].args[0] }), /cos\(z\)/)
                assert.match(saved(arg => { arg.args[0].args[0].value = Infinity }), /cos\(z\)/)
                const deeper = build('let z = cos(w)\nlet t = sin(z)\nreturn ' + wrap('snoise(cos(t), u)'))
                assert.match(unparse({ ...deeper, vars: [] }), /cos\(t\)/)
            })
            it('keeps local and conflicting aliases in ' + signal, () => {
                const stmt = 'return ' + wrap('max(w, u)')
                const local = build('if (true) { let v = 0.9\n' + stmt + ' }')
                const partial = unparse({ ...local, vars: local.vars.filter(item => item.name === 'v') })
                const call = read(partial).args[0]
                assert.equal(call.type, 'Call')
                assert.equal(call.args.at(-1).value, 0.4)
                const shadow = build('if (true) { let w = cos(0.8)\n' + stmt + ' }')
                assert.match(unparse({ ...shadow, vars: [] }), /max\(w, 2\)/)
                const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = decl => unparse({ ...build(part + decl + '\nuse(p, _id: "last")'), vars: [] })
                assert.equal(read(shared('let w = ' + signal)).args[0].args.at(-1).value, 0.4)
                assert.match(shared('let w = cos(v)'), /max\(w, 2\)/)
                assert.match(shared('let w = ' + signal.replace('v', '0.7')), /max\(w, 2\)/)
                assert.match(shared('let u = 5'), /max\((sin|snoise)\(.*\), u\)/)
            })
        }
        it('retains repeated signal aliases with signed zero in every input', () => {
            const compiled = program('let w = pow(-0, u)\nreturn ' + wrap('snoise(w, w, w, w)'))
            const saved = unparse({ ...compiled, vars: [] })
            const args = read(saved).args
            assert.equal(args.length, 4)
            for (const call of args) {
                assert.equal(call.name, 'pow')
                assert.deepEqual(call.args.map(arg => arg.value), [-0, 2])
            }
            assert.equal(unparse(compile(saved)), saved)
        })

        it('retains excluded and mismatched aliases', () => {
            const save = (signal, call) => unparse({ ...program('let w = ' + signal + '\nreturn ' + wrap(call)), vars: [] })
            for (const signal of ['sin(x: v)', 'sin(v, u)', 'sin(cos(v))', 'snoise(x: v)', 'sin(1 / 0)']) {
                assert.match(save(signal, 'abs(w)'), /abs\(w\)/)
            }
            for (const call of ['sin(x: w)', 'abs(cos(sin(w)))', 'sin(w, u)', 'snoise(w, 1, 2, 3, 4)', 'unknown(w)']) {
                assert.match(save('sin(v)', call), /\bw\b/)
            }
            const compiled = program('let w = sin(v)\nreturn ' + wrap('abs(w)'))
            const val = findReturnPlan(compiled).value
            const call = inline ? val.properties.c : val
            call.args[0]._varRef = 'other'
            assert.match(unparse({ ...compiled, vars: [] }), /abs\(w\)/)
        })
    })

    describe('detached snoise inputs in ' + (inline ? 'inline' : 'direct') + ' math returns', () => {
        for (const [name, body] of [
            ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
            ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('restores both arguments in ' + name + ' returns', () => {
                const statement = 'return /* root */ ' + wrap('pow(2, /* call */ snoise(/* base */ v, u))')
                const compiled = program(body.replace('RETURN', statement))
                const values = text => read(text).args[1].args.map(arg => arg.value)
                const live = unparse(compiled)
                assert.deepEqual(values(live.replace('v = 0.4', 'v = 0.7')), [0.7, 2])
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'u') })
                assert.deepEqual(values(partial.replace('u = 2', 'u = 3')), [0.4, 3])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(values(saved), [0.4, 2])
                for (const marker of statement.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            })
        }

        it('restores only agreed arguments across skipped and active uses', () => {
            const save = value => {
                const compiled = program('part p { if (true) { return ' + wrap('abs(snoise(v, u, 1))') + ' } }\n' +
                    'maybe(0) { use(p, _id: "first") }\nlet u = ' + value + '\nuse(p, _id: "last")')
                return unparse({ ...compiled, vars: [] })
            }
            assert.match(save(2), /abs\(snoise\(0\.4, 2, 1\)\)/)
            assert.match(save(3), /abs\(snoise\(0\.4, u, 1\)\)/)
        })

        it('retains inputs in source-free plans and respects visible bindings', () => {
            const compiled = program('return ' + wrap('sin(snoise(v))'))
            const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
            const saved = unparse({ ...compiled, plans, vars: [], ast: undefined })
            assert.equal(read(saved).args[0].args[0].value, 0.4)
            assert.match(unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['v'] }), /snoise\(v\)/)
        })

        it('detaches finite inputs only and preserves visible references', () => {
            const compiled = program('let bad = 1 / 0\nreturn ' + wrap('sin(snoise(v, u, bad, v))'))
            assert.match(unparse({ ...compiled, vars: [] }), /sin\(snoise\(0\.4, 2, bad, 0\.4\)\)/)
            const aliased = program('let s = snoise(v)\nreturn ' + wrap('abs(s)'))
            assert.match(unparse(aliased), /abs\(s\)/)
            assert.match(unparse({ ...aliased, vars: [] }), /abs\(snoise\(0\.4\)\)/)
        })

        it('preserves local bindings, unsupported math and deeper expressions', () => {
            for (const body of [
                'if (true) { let v = 0.7\nreturn ' + wrap('abs(snoise(v))') + ' }',
                'return ' + wrap('abs(sin(snoise(v)))'), 'return ' + wrap('abs(snoise(x: v))'),
                'return ' + wrap('sin(x: snoise(v))'), 'return ' + wrap('sin(snoise(v), 2)'),
                'return ' + wrap('sin(snoise(v, 2, 3, 4, 5, 6))'), 'return ' + wrap('unknown(snoise(v))')
            ]) {
                assert.match(unparse({ ...program(body), vars: [] }), /snoise\((?:x: )?v\b/)
            }
        })
    })
}

describe('snoise bindings in returned vectors and snoise calls', () => {
    for (const expr of [
        'vec2(snoise(v, u), 1)', '{c: vec2(snoise(v, u), 1)}',
        'snoise(snoise(v, u))', '{c: snoise(snoise(v, u))}'
    ]) {
        it('preserves local and conflicting names independently in ' + expr, () => {
            const save = body => {
                const compiled = compile('search synth\nlet v = 0.4\nlet u = 0.2\n' + body + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                return unparse({ ...compiled, vars: [] })
            }
            const local = save('if (true) { let v = 0.7\nreturn ' + expr + ' }')
            assert.match(local, /snoise\(v, 0\.2\)/)
            const part = 'part p { if (true) { return ' + expr + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = value => save(part + 'let v = ' + value + '\nuse(p, _id: "last")')
            assert.match(shared(0.4), /snoise\(0\.4, 0\.2\)/)
            assert.match(shared(0.7), /snoise\(v, 0\.2\)/)
        })
    }
})
