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

function readNestedVector(text, key = 'c') {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const leaf = findReturnPlan(active)?.value?.properties?.outer?.properties?.[key]
    assert.equal(leaf?.type, 'Call')
    return {
        name: leaf.name,
        values: (leaf.args || []).map(arg => {
            assert.equal(arg.type, 'Number')
            return arg.value
        })
    }
}

describe('detached vector leaves in nested direct object literals', () => {
    for (const [label, decl, editedDecl, expectedOrig, expectedEdited] of [
        ['vec2', 'let v = vec2(1, 2)', 'let v = vec2(3, 4)', { name: 'vec2', values: [1, 2] }, { name: 'vec2', values: [3, 4] }],
        ['vec3', 'let v = vec3(1, 2, 3)', 'let v = vec3(4, 5, 6)', { name: 'vec3', values: [1, 2, 3] }, { name: 'vec3', values: [4, 5, 6] }],
        ['vec4', 'let v = vec4(1, 2, 3, 4)', 'let v = vec4(5, 6, 7, 8)', { name: 'vec4', values: [1, 2, 3, 4] }, { name: 'vec4', values: [5, 6, 7, 8] }]
    ]) {
        for (const [scope, body] of [
            ['top-level', 'RETURN'],
            ['branch', 'if (true) {\n  RETURN\n}'],
            ['active maybe', 'maybe(1) {\n  RETURN\n}'],
            ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
            ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
            ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
        ]) {
            it(`retains detached ${label} leaf in ${scope} returns`, () => {
                const statement = 'return /* root */ {/* outer */ outer: {/* leaf */ c: v /* inner */} /* end */}'
                const source = `search synth\n${decl}\n${body.replace('RETURN', statement)}\nrender(o0)`
                const result = compile(source)
                assert.deepEqual(result.diagnostics, [])

                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    assert.deepEqual(readNestedVector(live.replace(decl, editedDecl)), expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(readNestedVector(saved), expectedOrig)

                    if (compiled === result) {
                        for (const comment of ['/* root */', '/* outer */', '/* leaf */', '/* inner */', '/* end */']) {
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

    it('supports partial visibility alongside nested color/scalar leaves and inner vector bindings', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {outer: {p: pos, c: tint, w: weight}}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {outer: {p: pos, c: tint, w: weight}}\n}']
        ]) {
            const source = `search synth\nlet x = 1\nlet pos = vec2(x, 2)\nlet tint = #0080ff80\nlet weight = 3\n${body}\nrender(o0)`
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepInner = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'x') })
            assert.match(keepInner, /p: vec2\(x, 2\)/)
            assert.match(keepInner, /c: #0080ff80/i)
            assert.match(keepInner, /w: 3/)
            assert.deepEqual(readNestedVector(keepInner.replace('x = 1', 'x = 9'), 'p'), { name: 'vec2', values: [9, 2] })

            const keepVec = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'pos' || item.name === 'x') })
            assert.match(keepVec, /p: pos\b/)
            assert.match(keepVec, /c: #0080ff80/i)
            assert.match(keepVec, /w: 3/)

            const saved = unparse({ ...compiled, vars: [] })
            assert.deepEqual(readNestedVector(saved, 'p'), { name: 'vec2', values: [1, 2] })
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet v = vec2(1, 2)\nreturn {outer: {c: v}}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.deepEqual(readNestedVector(saved), { name: 'vec2', values: [1, 2] })
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local and shadowed references and resolves shared part consensus independently', () => {
        const local = compile('search synth\nlet v = vec2(1, 2)\nmaybe(1) {\n  let v = vec2(3, 4)\n  return {outer: {c: v}}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /c: v\b/)
        assert.deepEqual(readNestedVector(savedLocal.replace('vec2(3, 4)', 'vec2(7, 8)')), { name: 'vec2', values: [7, 8] })

        const shared = secondVec => {
            const program = compile(`search synth
let a = vec2(1, 2)
let b = vec3(3, 4, 5)
part p {
  if (true) {
    return {outer: {first: a, second: b}}
  }
}
maybe(0) { use(p, _id: "first") }
let a = ${secondVec}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(shared('vec2(1, 2)'), /first: vec2\(1, 2\), second: vec3\(3, 4, 5\)/)
        assert.match(shared('vec2(9, 2)'), /first: a, second: vec3\(3, 4, 5\)/)
    })

    it('composes with nested arrays and automation and excludes object aliases, deeper nesting, and non-numeric vector components', () => {
        const cases = [
            ['nested array and vector', 'search synth\nlet a = [1, 2]\nlet v = vec2(3, 4)\nreturn {outer: {arr: a, pos: v}}\nrender(o0)', /arr: \[1, 2\], pos: vec2\(3, 4\)/],
            ['nested automation and vector', 'search synth\nlet m = midi(channel: 3)\nlet v = vec2(1, 2)\nreturn {outer: {ctrl: m, pos: v}}\nrender(o0)', /ctrl: midi\(channel: 3\), pos: vec2\(1, 2\)/],
            ['whole object alias with vector', 'search synth\nlet obj = {p: vec2(1, 2)}\nreturn obj\nrender(o0)', /return obj/],
            ['nested object alias with vector', 'search synth\nlet inner = {p: vec2(1, 2)}\nreturn {outer: inner}\nrender(o0)', /outer: inner/],
            ['deeper nested vector leaf', 'search synth\nlet v = vec2(1, 2)\nreturn {a: {b: {c: v}}}\nrender(o0)', /c: v\b/],
            ['non-numeric vector component', 'search synth\nlet m = midi(channel: 3)\nlet v = vec2(m, 2)\nreturn {outer: {c: v}}\nrender(o0)', /c: v\b/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
