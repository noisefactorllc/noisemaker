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

function readObjectColorCall(text, key = 'c') {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const prop = findReturnPlan(active)?.value?.properties?.[key]
    assert.equal(prop?.type, 'Call')
    return {
        name: prop.name,
        values: (prop.args || []).map(arg => {
            assert.equal(arg.type, 'Number')
            return arg.value
        })
    }
}

describe('detached positional color constructor properties in direct object returns', () => {
    for (const [label, decl, editedDecl, expectedOrig, expectedEdited] of [
        ['rgb(1, 0, 0)', 'let v = rgb(1, 0, 0)', 'let v = rgb(0.2, 0.4, 0.6)', { name: 'rgb', values: [1, 0, 0] }, { name: 'rgb', values: [0.2, 0.4, 0.6] }],
        ['rgba(0.1, 0.2, 0.3, 0.5)', 'let v = rgba(0.1, 0.2, 0.3, 0.5)', 'let v = rgba(0.4, 0.5, 0.6, 0.9)', { name: 'rgba', values: [0.1, 0.2, 0.3, 0.5] }, { name: 'rgba', values: [0.4, 0.5, 0.6, 0.9] }],
        ['hsl(0.1, 0.2, 0.3)', 'let v = hsl(0.1, 0.2, 0.3)', 'let v = hsl(0.7, 0.8, 0.5)', { name: 'hsl', values: [0.1, 0.2, 0.3] }, { name: 'hsl', values: [0.7, 0.8, 0.5] }]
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
                const statement = 'return /* root */ {/* prop */ c: v /* end */}'
                const source = `search synth\n${decl}\n${body.replace('RETURN', statement)}\nrender(o0)`
                const result = compile(source)
                assert.deepEqual(result.diagnostics, [])

                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    assert.deepEqual(readObjectColorCall(live.replace(decl, editedDecl)), expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(readObjectColorCall(saved), expectedOrig)

                    if (compiled === result) {
                        for (const comment of ['/* root */', '/* prop */', '/* end */']) {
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

    it('preserves numeric child refs, partial visibility, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: tint, b: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: tint, b: w}\n}']
        ]) {
            const source = `search synth\nlet h = 0.25\nlet tint = hsl(h, 0.5, 0.6)\nlet w = 2\n${body}\nrender(o0)`
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepChild = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'h') })
            assert.match(keepChild, /a: hsl\(h, 0\.5, 0\.6\)/)
            assert.match(keepChild, /b: 2/)
            assert.deepEqual(readObjectColorCall(keepChild.replace('h = 0.25', 'h = 0.75'), 'a'), { name: 'hsl', values: [0.75, 0.5, 0.6] })

            const keepColor = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'tint' || item.name === 'h') })
            assert.match(keepColor, /a: tint\b/)
            assert.match(keepColor, /b: 2/)

            const saved = unparse({ ...compiled, vars: [] })
            assert.deepEqual(readObjectColorCall(saved, 'a'), { name: 'hsl', values: [0.25, 0.5, 0.6] })
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet v = rgb(1, 0, 0)\nreturn {c: v}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.deepEqual(readObjectColorCall(saved), { name: 'rgb', values: [1, 0, 0] })
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed edits and shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = hsl(0.1, 0.2, 0.3)\nmaybe(1) {\n  let v = hsl(0.4, 0.5, 0.6)\n  return {c: v}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /c: v\b/)
        assert.deepEqual(readObjectColorCall(savedLocal.replace('hsl(0.4, 0.5, 0.6)', 'hsl(0.8, 0.9, 0.2)')), { name: 'hsl', values: [0.8, 0.9, 0.2] })

        const shared = secondExpr => {
            const program = compile(`search synth
let a = rgb(1, 0, 0)
let b = hsl(0.1, 0.2, 0.3)
part p {
  if (true) {
    return {first: a, second: b}
  }
}
maybe(0) { use(p, _id: "first") }
let a = ${secondExpr}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(shared('rgb(1, 0, 0)'), /first: rgb\(1, 0, 0\), second: hsl\(0\.1, 0\.2, 0\.3\)/)
        assert.match(shared('rgb(0, 1, 0)'), /first: a, second: hsl\(0\.1, 0\.2, 0\.3\)/)
    })

    it('detaches a whole color call alias returned directly', () => {
        const compiled = compile('search synth\nlet v = rgb(1, 0, 0)\nreturn v\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        assert.match(unparse({ ...compiled, vars: [] }), /return rgb\(1, 0, 0\)/)
    })

    it('excludes named controls, nested objects, object aliases, wrong arity, arbitrary calls, and automation', () => {
        const cases = [
            ['named hsl call', 'search synth\nlet v = hsl(h: 0.1, s: 0.2, l: 0.3)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['mixed hsl call', 'search synth\nlet v = hsl(0.1, s: 0.2, l: 0.3)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['nested object literal color call leaf', 'search synth\nlet v = hsl(0.1, 0.2, 0.3)\nreturn {outer: {c: v}}\nrender(o0)', /c: v\b/],
            ['whole object alias with color call', 'search synth\nlet obj = {c: rgb(1, 0, 0)}\nreturn obj\nrender(o0)', /return obj/],
            ['nested object alias with color call', 'search synth\nlet inner = {c: rgb(1, 0, 0)}\nreturn {outer: inner}\nrender(o0)', /outer: inner/],
            ['automated color call alias return', 'search synth\nlet v = rgb(midi(channel: 3), 0, 0)\nreturn v\nrender(o0)', /return v\b/],
            ['wrong rgb arity', 'search synth\nlet v = rgb(1, 0)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['wrong rgba arity', 'search synth\nlet v = rgba(1, 0, 0)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['arbitrary call', 'search synth\nlet v = other(0.1, 0.2, 0.3)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['named colorMix call', 'search synth\nlet v = colorMix(a: #000, b: #fff, amount: 0.5)\nreturn {c: v}\nrender(o0)', /c: v\b/],
            ['automation arg inside rgb', 'search synth\nlet m = midi(channel: 3)\nlet v = rgb(m, 0.2, 0.3)\nreturn {c: v}\nrender(o0)', /c: v\b/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
