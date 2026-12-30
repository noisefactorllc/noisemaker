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

function readNestedColor(text, key = 'c') {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const leaf = findReturnPlan(active)?.value?.properties?.outer?.properties?.[key]
    assert.equal(leaf?.type, 'Color')
    return leaf.value
}

describe('detached color leaves in nested direct object literals', () => {
    for (const [label, hex, editedHex, expectedAlpha] of [
        ['with alpha', '#0080ff80', '#ff008040', 0x80 / 255],
        ['opaque', '#ff0080', '#112233', 1]
    ]) {
        for (const [scope, body] of [
            ['top-level', 'RETURN'],
            ['branch', 'if (true) {\n  RETURN\n}'],
            ['active maybe', 'maybe(1) {\n  RETURN\n}'],
            ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
            ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
            ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
        ]) {
            it(`retains detached color leaf ${label} in ${scope} returns`, () => {
                const statement = 'return /* root */ {/* outer */ outer: {/* leaf */ c: v /* inner */} /* end */}'
                const source = `search synth\nlet v = ${hex}\n${body.replace('RETURN', statement)}\nrender(o0)`
                const result = compile(source)
                assert.deepEqual(result.diagnostics, [])

                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    const editedVal = readNestedColor(live.replace(hex, editedHex))
                    const expectedEdited = readNestedColor(`search synth\nreturn {outer: {c: ${editedHex}}}\nrender(o0)`)
                    assert.deepEqual(editedVal, expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedVal = readNestedColor(saved)
                    const expectedOrig = readNestedColor(`search synth\nreturn {outer: {c: ${hex}}}\nrender(o0)`)
                    assert.deepEqual(savedVal, expectedOrig)
                    assert.equal(savedVal[3], expectedAlpha)
                    assert.match(saved, new RegExp(hex, 'i'))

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

    it('supports partial removal alongside nested scalar leaves and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {outer: {c: cVal, w: wVal, fixed: #112233}}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {outer: {c: cVal, w: wVal, fixed: #112233}}\n}']
        ]) {
            const source = `search synth\nlet cVal = #0080ff80\nlet wVal = 2\n${body}\nrender(o0)`
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepColor = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'cVal') })
            assert.match(keepColor, /w: 2/)
            assert.match(keepColor, /c: cVal\b/)
            const editedColor = readNestedColor(keepColor.replace('#0080ff80', '#22446680'))
            assert.deepEqual(editedColor, readNestedColor('search synth\nreturn {outer: {c: #22446680}}\nrender(o0)'))

            const keepScalar = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'wVal') })
            assert.match(keepScalar, /c: #0080ff80/i)
            assert.match(keepScalar, /w: wVal\b/)
            const active = compile(keepScalar.replace('maybe(0)', 'maybe(1)').replace('wVal = 2', 'wVal = 5'))
            assert.deepEqual(active.diagnostics, [])
            assert.equal(findReturnPlan(active).value.properties.outer.properties.w.value, 5)
            assert.equal(findReturnPlan(active).value.properties.outer.properties.fixed.type, 'Color')
            assert.equal(unparse(compile(unparse({ ...compiled, vars: [] }))), unparse({ ...compiled, vars: [] }), scope)
        }

        const compiled = compile('search synth\nlet v = #0080ff80\nreturn {outer: {c: v}}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.match(saved, /#0080ff80/i)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local and shadowed references and resolves shared part consensus independently', () => {
        const local = compile('search synth\nlet v = #0080ff80\nmaybe(1) {\n  let v = #ff0080\n  return {outer: {c: v}}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /c: v\b/)
        const editedLocal = readNestedColor(savedLocal.replace('#ff0080', '#336699'))
        assert.deepEqual(editedLocal, readNestedColor('search synth\nreturn {outer: {c: #336699}}\nrender(o0)'))

        const shared = secondHex => {
            const program = compile(`search synth
let a = #0080ff80
let b = #ff0080
part p {
  if (true) {
    return {outer: {first: a, second: b}}
  }
}
maybe(0) { use(p, _id: "first") }
let a = ${secondHex}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(shared('#0080ff80'), /first: #0080ff80, second: #ff0080/i)
        assert.match(shared('#112233'), /first: a, second: #ff0080/i)
    })

    it('keeps automation and vector alongside color and excludes object aliases and deeper nesting', () => {
        const cases = [
            ['whole object alias with color', 'search synth\nlet obj = {c: #0080ff80}\nreturn obj\nrender(o0)', /return obj/],
            ['nested object alias with color', 'search synth\nlet inner = {c: #0080ff80}\nreturn {outer: inner}\nrender(o0)', /outer: inner/],
            ['deeper nested literal color leaf', 'search synth\nlet v = #0080ff80\nreturn {a: {b: {c: v}}}\nrender(o0)', /c: v\b/],
            ['nested vector and color', 'search synth\nlet v = vec3(1, 2, 3)\nlet c = #0080ff80\nreturn {outer: {p: v, color: c}}\nrender(o0)', /p: vec3\(1, 2, 3\), color: #0080ff80/],
            ['nested automation and color', 'search synth\nlet v = midi(channel: 3)\nlet c = #0080ff80\nreturn {outer: {m: v, color: c}}\nrender(o0)', /m: midi\(channel: 3\), color: #0080ff80/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
