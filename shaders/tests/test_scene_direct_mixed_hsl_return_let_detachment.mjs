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

function readMixedHsl(text) {
    const compiled = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(compiled.diagnostics, [])
    const call = findReturnPlan(compiled)?.value
    assert.equal(call?.type, 'Call')
    assert.equal(call?.name, 'hsl')
    return {
        args: (call.args || []).map(arg => ({ type: arg.type, value: arg.value, name: arg.name })),
        kwargs: Object.fromEntries(
            Object.entries(call.kwargs || {}).map(([key, arg]) => [key, { type: arg.type, value: arg.value, name: arg.name }])
        )
    }
}

describe('detached numeric arguments in direct mixed HSL returns', () => {
    for (const [label, expr, expectedArgs, expectedKwargs] of [
        ['positional h with named s and l', 'hsl(v, s: 0.2, l: 0.8)', [0.4], { s: 0.2, l: 0.8 }],
        ['positional h and s with named l', 'hsl(0.1, v, l: 0.8)', [0.1, 0.4], { l: 0.8 }],
        ['positional h with named s alias and l', 'hsl(0.1, s: v, l: 0.8)', [0.1], { s: 0.4, l: 0.8 }],
        ['positional h and s with named l alias', 'hsl(0.1, 0.2, l: v)', [0.1, 0.2], { l: 0.4 }],
        ['positional h alias with omitted s and named l', 'hsl(v, l: 0.8)', [0.4], { l: 0.8 }],
        ['positional h alias with named s and omitted l', 'hsl(v, s: 0.2)', [0.4], { s: 0.2 }]
    ]) {
        for (const [scope, wrap] of [
            ['top-level compiled', body => `return ${body}`],
            ['if (true) compiled', body => `if (true) {\n  return ${body}\n}`],
            ['active maybe(1)', body => `maybe(1) {\n  return ${body}\n}`],
            ['skipped maybe(0)', body => `maybe(0) {\n  return ${body}\n}`],
            ['active part', body => `part p {\n  if (true) {\n    return ${body}\n  }\n}\nuse(p)`],
            ['skipped part', body => `part p {\n  if (true) {\n    return ${body}\n  }\n}\nmaybe(0) {\n  use(p)\n}`]
        ]) {
            it(`retains ${label} in ${scope} returns`, () => {
                const source = `search synth\nlet v = 0.4\n${wrap(expr)}\nrender(o0)`
                const program = compile(source)
                assert.deepEqual(program.diagnostics, [])

                const live = unparse(program)
                const saved = unparse({ ...program, vars: [] })
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, program.compileDecisions)

                const resolved = readMixedHsl(saved)
                assert.deepEqual(
                    resolved.args,
                    expectedArgs.map(value => ({ type: 'Number', value, name: undefined }))
                )
                assert.deepEqual(
                    resolved.kwargs,
                    Object.fromEntries(Object.entries(expectedKwargs).map(([k, value]) => [k, { type: 'Number', value, name: undefined }]))
                )

                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(program), live)
            })
        }
    }

    it('supports mixed positional and named aliases together with comments, visible edits, and partial visibility', () => {
        for (const [scope, wrap] of [
            ['compiled', body => `if (true) {\n  return /* ret */ ${body}\n}`],
            ['active maybe', body => `maybe(1) {\n  return /* ret */ ${body}\n}`],
            ['skipped maybe', body => `maybe(0) {\n  if (true) {\n    return /* ret */ ${body}\n  }\n}`]
        ]) {
            const expr = 'hsl(/* hue */ hVal, s: /* sat */ sVal, l: 0.8 /* end */)'
            const source = `search synth\nlet hVal = 0.15\nlet sVal = 0.65\n${wrap(expr)}\nrender(o0)`
            const program = compile(source)
            assert.deepEqual(program.diagnostics, [])

            const live = unparse(program)
            const editedLive = readMixedHsl(live.replace('hVal = 0.15', 'hVal = 0.75').replace('sVal = 0.65', 'sVal = 0.35'))
            assert.equal(editedLive.args[0].value, 0.75)
            assert.equal(editedLive.kwargs.s.value, 0.35)

            const keepHue = unparse({ ...program, vars: program.vars.filter(v => v.name === 'hVal') })
            const editedHue = readMixedHsl(keepHue.replace('hVal = 0.15', 'hVal = 0.9'))
            assert.equal(editedHue.args[0].value, 0.9)
            assert.equal(editedHue.kwargs.s.value, 0.65)
            assert.doesNotMatch(keepHue, /\bsVal\b/)

            const keepSat = unparse({ ...program, vars: program.vars.filter(v => v.name === 'sVal') })
            const editedSat = readMixedHsl(keepSat.replace('sVal = 0.65', 'sVal = 0.25'))
            assert.equal(editedSat.args[0].value, 0.15)
            assert.equal(editedSat.kwargs.s.value, 0.25)
            assert.doesNotMatch(keepSat, /\bhVal\b/)

            const saved = unparse({ ...program, vars: [] })
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            const resolved = readMixedHsl(saved)
            assert.equal(resolved.args[0].value, 0.15)
            assert.equal(resolved.kwargs.s.value, 0.65)
            assert.equal(resolved.kwargs.l.value, 0.8)
            for (const comment of ['/* ret */', '/* hue */', '/* sat */', '/* end */']) {
                assert.equal(saved.split(comment).length, 2, `${scope}: ${comment}`)
            }
            assert.equal(unparse(reopened), saved, scope)
            assert.equal(unparse(program), live, scope)
        }
    })

    it('retains detached numeric aliases in no-source compiled mixed HSL returns', () => {
        const program = compile('search synth\nlet hVal = 0.2\nlet sVal = 0.7\nreturn hsl(hVal, s: sVal, l: 0.5)\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        const noSource = {
            ...program,
            ast: undefined,
            plans: program.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        const resolved = readMixedHsl(saved)
        assert.equal(resolved.args[0].value, 0.2)
        assert.equal(resolved.kwargs.s.value, 0.7)
        assert.equal(resolved.kwargs.l.value, 0.5)
        assert.equal(unparse(compile(saved)), saved)

        const partial = unparse({ ...noSource, vars: program.vars.filter(v => v.name === 'hVal') })
        const edited = readMixedHsl(partial.replace('hVal = 0.2', 'hVal = 0.8'))
        assert.equal(edited.args[0].value, 0.8)
        assert.equal(edited.kwargs.s.value, 0.7)
    })

    it('preserves local bindings, shadowed lets, and unknown names beside detached mixed HSL aliases', () => {
        const skipped = compile('search synth\nlet v = 0.5\nmaybe(0) {\n  let u = 0.2\n  return hsl(u, s: v, l: missing)\n}\nrender(o0)')
        assert.deepEqual(skipped.diagnostics, [])
        const savedSkipped = unparse({ ...skipped, vars: [] })
        assert.match(savedSkipped, /\bu\b/)
        assert.match(savedSkipped, /s: 0\.5/)
        assert.match(savedSkipped, /l: missing/)

        const shadowed = compile('search synth\nlet v = 0.4\nlet w = 0.7\nif (true) {\n  let v = 0.9\n  return hsl(v, s: w, l: 0.5)\n}\nrender(o0)')
        assert.deepEqual(shadowed.diagnostics, [])
        const savedShadowed = unparse({ ...shadowed, vars: [] })
        assert.match(savedShadowed, /let v = 0\.9/)
        assert.match(savedShadowed, /s: 0\.7/)
        const editedShadowed = readMixedHsl(savedShadowed.replace('let v = 0.9', 'let v = 0.3'))
        assert.equal(editedShadowed.args[0].value, 0.3)
        assert.equal(editedShadowed.kwargs.s.value, 0.7)
    })

    it('substitutes only agreeing mixed HSL aliases across shared part uses', () => {
        const disagreePos = compile(`search synth
let h = 0.1
let s = 0.2
part p {
  if (true) {
    return hsl(h, s: s, l: 0.8)
  }
}
maybe(0) { use(p, _id: "skipped") }
let h = 0.6
use(p, _id: "live")
render(o0)`)
        assert.deepEqual(disagreePos.diagnostics, [])
        const savedPos = unparse({ ...disagreePos, vars: [] })
        assert.match(savedPos, /s: 0\.2/)
        assert.match(savedPos, /\bh\b/)

        const disagreeKw = compile(`search synth
let h = 0.1
let s = 0.2
part p {
  if (true) {
    return hsl(h, s: s, l: 0.8)
  }
}
maybe(0) { use(p, _id: "skipped") }
let s = 0.7
use(p, _id: "live")
render(o0)`)
        assert.deepEqual(disagreeKw.diagnostics, [])
        const savedKw = unparse({ ...disagreeKw, vars: [] })
        assert.match(savedKw, /s: s/)
        assert.match(savedKw, /0\.1/)
        assert.doesNotMatch(savedKw, /\bh\b/)
    })

    it('preserves named-only and positional-only HSL behavior and excludes unsupported mixed HSL, non-numeric controls, and arbitrary calls', () => {
        const namedOnly = compile('search synth\nlet v = 0.4\nreturn hsl(h: v, s: 0.2, l: 0.8)\nrender(o0)')
        assert.match(unparse({ ...namedOnly, vars: [] }), /h: 0\.4/)

        const posOnly = compile('search synth\nlet v = 0.4\nreturn hsl(v, 0.2, 0.8)\nrender(o0)')
        assert.match(unparse({ ...posOnly, vars: [] }), /hsl\(0\.4, 0\.2, 0\.8\)/)

        const shortPosOnly = compile('search synth\nlet v = 0.4\nreturn hsl(v, 0.2)\nrender(o0)')
        assert.match(unparse({ ...shortPosOnly, vars: [] }), /hsl\(v, 0\.2\)/)

        for (const [label, src, expectedPattern] of [
            ['duplicate h keyword', 'search synth\nlet v = 0.4\nreturn hsl(v, h: 0.2, l: 0.8)\nrender(o0)', /\bv\b/],
            ['duplicate s keyword', 'search synth\nlet v = 0.4\nreturn hsl(0.1, v, s: 0.2, l: 0.8)\nrender(o0)', /\bv\b/],
            ['duplicate l with 3 positional args', 'search synth\nlet v = 0.4\nreturn hsl(0.1, 0.2, 0.8, l: v)\nrender(o0)', /l: v/],
            ['unknown keyword on mixed hsl', 'search synth\nlet v = 0.4\nreturn hsl(v, foo: 0.2)\nrender(o0)', /\bv\b/],
            ['arbitrary call', 'search synth\nlet v = 0.4\nreturn other(v, s: 0.2, l: 0.8)\nrender(o0)', /\bv\b/],
            ['non-numeric boolean alias', 'search synth\nlet v = true\nreturn hsl(v, s: 0.2, l: 0.8)\nrender(o0)', /\bv\b/],
            ['automation alias in mixed hsl', 'search synth\nlet v = osc(speed: 2)\nreturn hsl(v, s: 0.2, l: 0.8)\nrender(o0)', /\bv\b/]
        ]) {
            const compiled = compile(src)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, expectedPattern, label)
        }
    })
})
