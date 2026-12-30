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

function readAutomationProp(text, key = 'c') {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    return findReturnPlan(active)?.value?.properties?.[key]
}

describe('detached oscillator min controls of inline automation properties in direct object returns', () => {
    for (const [label, decl, fromText, toText, expr, expectedType, expectedOrigSpeed, expectedEditedSpeed] of [
        ['midi(channel: 1, min: v) with osc(speed: 2)', 'let v = osc(speed: 2)', 'speed: 2', 'speed: 5', 'midi(channel: 1, /* ctrl */ min: v)', 'Midi', 2, 5],
        ['audio(band: mid, min: v) with osc(speed: 2)', 'let v = osc(speed: 2)', 'speed: 2', 'speed: 4.5', 'audio(band: mid, /* ctrl */ min: v)', 'Audio', 2, 4.5],
        ['midi(channel: 1, min: v) with osc(type: saw, speed: 3)', 'let v = osc(type: saw, speed: 3)', 'speed: 3', 'speed: 6', 'midi(channel: 1, /* ctrl */ min: v)', 'Midi', 3, 6]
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
                    const editedProp = readAutomationProp(live.replace(fromText, toText))
                    assert.equal(editedProp?.type, expectedType)
                    assert.equal(editedProp?.min?.type, 'Oscillator')
                    assert.equal(editedProp?.min?.speed?.value, expectedEditedSpeed)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedProp = readAutomationProp(saved)
                    assert.equal(savedProp?.type, expectedType)
                    assert.equal(savedProp?.min?.type, 'Oscillator')
                    assert.equal(savedProp?.min?.speed?.value, expectedOrigSpeed)
                    assert.doesNotMatch(saved, /\bv\b/)

                    if (compiled === result) {
                        for (const comment of ['/* root */', '/* prop */', '/* call */', '/* ctrl */', '/* end */']) {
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

    it('preserves numeric, enum, and MIDI references, partial visibility, whole aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: audio(band: b, min: o, max: hi), m: osc(min: midic), whole: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: audio(band: b, min: o, max: hi), m: osc(min: midic), whole: w}\n}']
        ]) {
            const source = [
                'search synth',
                'let b = audioBand.mid',
                'let o = osc(speed: 2)',
                'let hi = 0.8',
                'let midic = midi(channel: 3)',
                'let w = osc(speed: 4)',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepO = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'o') })
            assert.match(keepO, /band: mid/)
            assert.match(keepO, /min: o\b/)
            assert.match(keepO, /max: 0\.8/)
            assert.match(keepO, /m: osc\([^)]*min: midi\(channel: 3\)/)
            assert.match(keepO, /whole: osc\(type: sine, speed: 4\)/)
            assert.equal(readAutomationProp(keepO.replace('speed: 2', 'speed: 7'), 'a')?.min?.speed?.value, 7)

            const saved = unparse({ ...compiled, vars: [] })
            const propA = readAutomationProp(saved, 'a')
            assert.equal(propA?.min?.type, 'Oscillator')
            assert.equal(propA?.min?.speed?.value, 2)
            assert.equal(propA?.max?.value, 0.8)
            assert.equal(readAutomationProp(saved, 'm')?.min?.channel?.value, 3)
            assert.equal(readAutomationProp(saved, 'whole')?.speed?.value, 4)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet o = osc(speed: 2)\nreturn {m: midi(channel: 1, min: o), a: audio(band: mid, min: o)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.equal(readAutomationProp(saved, 'm')?.min?.speed?.value, 2)
        assert.equal(readAutomationProp(saved, 'a')?.min?.speed?.value, 2)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-control shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = osc(speed: 2)\nmaybe(1) {\n  let v = osc(speed: 6)\n  return {c: midi(channel: 1, min: v)}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /min: v\b/)
        assert.equal(readAutomationProp(savedLocal.replace('speed: 6', 'speed: 9'))?.min?.speed?.value, 9)

        const shared = secondSpeed => {
            const program = compile(`search synth
let o = osc(speed: 2)
let ch = 3
let g = 0.5
part p {
  if (true) {
    return {c: midi(channel: ch, min: o), other: g}
  }
}
maybe(0) { use(p, _id: "first") }
let o = osc(speed: ${secondSpeed})
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        const agreed = shared(2)
        assert.match(agreed, /channel: 3/)
        assert.match(agreed, /min: osc\(type: sine, speed: 2\)/)
        assert.match(agreed, /other: 0\.5/)

        const disagreed = shared(7)
        assert.match(disagreed, /channel: 3/)
        assert.match(disagreed, /min: o\b/)
        assert.match(disagreed, /other: 0\.5/)
    })

    it('excludes osc owner, max, unrelated controls, non-oscillator aliases, deeper automation, non-literal osc aliases, and nested objects', () => {
        const cases = [
            ['osc min osc alias', 'search synth\nlet v = osc(speed: 2)\nreturn {c: osc(min: v)}\nrender(o0)', /min: v\b/],
            ['midi max osc alias', 'search synth\nlet v = osc(speed: 2)\nreturn {c: midi(channel: 1, max: v)}\nrender(o0)', /max: osc\(type: sine, speed: 2\)/],
            ['audio max osc alias', 'search synth\nlet v = osc(speed: 2)\nreturn {c: audio(band: mid, max: v)}\nrender(o0)', /max: osc\(type: sine, speed: 2\)/],
            ['midi sensitivity osc alias', 'search synth\nlet v = osc(speed: 2)\nreturn {c: midi(channel: 1, sensitivity: v)}\nrender(o0)', /sensitivity: osc\(type: sine, speed: 2\)/],
            ['midi min midi alias', 'search synth\nlet v = midi(channel: 3)\nreturn {c: midi(channel: 1, min: v)}\nrender(o0)', /min: v\b/],
            ['midi min audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: midi(channel: 1, min: v)}\nrender(o0)', /min: audio\(band: mid\)/],
            ['audio min audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: audio(band: low, min: v)}\nrender(o0)', /min: v\b/],
            ['deeper nested automation inside osc alias', 'search synth\nlet inner = osc(speed: 1)\nlet v = osc(min: inner)\nreturn {c: midi(channel: 1, min: v)}\nrender(o0)', /min: v\b/],
            ['non-literal speed alias inside osc alias', 'search synth\nlet sp = 2\nlet v = osc(speed: sp)\nreturn {c: midi(channel: 1, min: v)}\nrender(o0)', /min: v\b/],
            ['inline nested osc with detached control', 'search synth\nlet sp = 2\nreturn {c: midi(channel: 1, min: osc(speed: sp))}\nrender(o0)', /speed: sp\b/],
            ['nested object inline midi min osc', 'search synth\nlet v = osc(speed: 2)\nreturn {outer: {c: midi(channel: 1, min: v)}}\nrender(o0)', /min: v\b/],
            ['nested object inline audio min osc', 'search synth\nlet v = osc(speed: 2)\nreturn {outer: {c: audio(band: mid, min: v)}}\nrender(o0)', /min: v\b/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
