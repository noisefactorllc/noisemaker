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

describe('detached numeric controls of inline automation properties in direct object returns', () => {
    for (const [label, decl, editedDecl, expr, expectedType, field, expectedOrig, expectedEdited] of [
        ['midi(channel: v)', 'let v = 2', 'let v = 6', 'midi(/* ctrl */ channel: v)', 'Midi', 'channel', 2, 6],
        ['osc(speed: v)', 'let v = 2', 'let v = 4.5', 'osc(/* ctrl */ speed: v)', 'Oscillator', 'speed', 2, 4.5],
        ['audio(band: mid, min: v)', 'let v = 0.25', 'let v = 0.6', 'audio(band: mid, /* ctrl */ min: v)', 'Audio', 'min', 0.25, 0.6]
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
                    const editedProp = readAutomationProp(live.replace(decl, editedDecl))
                    assert.equal(editedProp?.type, expectedType)
                    assert.equal(editedProp?.[field]?.type, 'Number')
                    assert.equal(editedProp?.[field]?.value, expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedProp = readAutomationProp(saved)
                    assert.equal(savedProp?.type, expectedType)
                    assert.equal(savedProp?.[field]?.type, 'Number')
                    assert.equal(savedProp?.[field]?.value, expectedOrig)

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

    it('supports all numeric controls, partial visibility, whole automation aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: midi(channel: ch, min: lo, max: hi, sensitivity: sens), whole: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: midi(channel: ch, min: lo, max: hi, sensitivity: sens), whole: w}\n}']
        ]) {
            const source = [
                'search synth',
                'let ch = 2',
                'let lo = 0.1',
                'let hi = 0.9',
                'let sens = 1.5',
                'let w = osc(speed: 3)',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepCh = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'ch') })
            assert.match(keepCh, /channel: ch/)
            assert.match(keepCh, /min: 0\.1/)
            assert.match(keepCh, /max: 0\.9/)
            assert.match(keepCh, /sensitivity: 1\.5/)
            assert.match(keepCh, /whole: osc\(type: sine, speed: 3\)/)
            assert.equal(readAutomationProp(keepCh.replace('ch = 2', 'ch = 5'), 'a')?.channel?.value, 5)

            const saved = unparse({ ...compiled, vars: [] })
            const propA = readAutomationProp(saved, 'a')
            assert.equal(propA?.channel?.value, 2)
            assert.equal(propA?.min?.value, 0.1)
            assert.equal(propA?.max?.value, 0.9)
            assert.equal(propA?.sensitivity?.value, 1.5)
            assert.equal(readAutomationProp(saved, 'whole')?.speed?.value, 3)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet v = 2\nlet s = 3\nreturn {m: midi(channel: v), o: osc(speed: s)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.equal(readAutomationProp(saved, 'm')?.channel?.value, 2)
        assert.equal(readAutomationProp(saved, 'o')?.speed?.value, 3)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-control shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = 2\nmaybe(1) {\n  let v = 7\n  return {c: midi(channel: v)}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /channel: v\b/)
        assert.equal(readAutomationProp(savedLocal.replace('v = 7', 'v = 9'))?.channel?.value, 9)

        const shared = secondCh => {
            const program = compile(`search synth
let ch = 2
let lo = 0.25
let g = 0.5
part p {
  if (true) {
    return {c: midi(channel: ch, min: lo), other: g}
  }
}
maybe(0) { use(p, _id: "first") }
let ch = ${secondCh}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        const agreed = shared(2)
        assert.match(agreed, /channel: 2/)
        assert.match(agreed, /min: 0\.25/)
        assert.match(agreed, /other: 0\.5/)

        const disagreed = shared(7)
        assert.match(disagreed, /channel: ch/)
        assert.match(disagreed, /min: 0\.25/)
        assert.match(disagreed, /other: 0\.5/)
    })

    it('restores supported inline automation controls and excludes nested objects, nested automation, and non-finite controls', () => {
        const cases = [
            ['nested object inline midi', 'search synth\nlet v = 2\nreturn {outer: {c: midi(channel: v)}}\nrender(o0)', /channel: v\b/],
            ['nested object inline osc', 'search synth\nlet v = 2\nreturn {outer: {c: osc(speed: v)}}\nrender(o0)', /speed: v\b/],
            ['midi min alias in osc', 'search synth\nlet m = midi(channel: 3)\nreturn {c: osc(min: m)}\nrender(o0)', /min: midi\(channel: 3\)/],
            ['nested inline automation in osc', 'search synth\nlet v = 2\nreturn {c: osc(min: osc(speed: v))}\nrender(o0)', /speed: v\b/],
            ['audio band enum control', 'search synth\nlet b = audioBand.mid\nreturn {c: audio(band: b)}\nrender(o0)', /band: mid\b/],
            ['osc type enum control', 'search synth\nlet t = oscKind.saw\nreturn {c: osc(type: t)}\nrender(o0)', /type: saw\b/],
            ['midi mode enum control', 'search synth\nlet m = midiMode.gateNote\nreturn {c: midi(channel: 1, mode: m)}\nrender(o0)', /mode: gateNote\b/],
            ['midi mode enum beside numeric channel', 'search synth\nlet m = midiMode.gateNote\nlet ch = 4\nreturn {c: midi(channel: ch, mode: m)}\nrender(o0)', /channel: 4,\s*mode: gateNote\b/],
            ['mixed numeric and enum controls detach both', 'search synth\nlet b = audioBand.mid\nlet v = 0.25\nreturn {c: audio(band: b, min: v)}\nrender(o0)', /band: mid,\s*min: 0\.25/],
            ['non-finite numeric control', 'search synth\nlet v = 1 / 0\nreturn {c: osc(speed: v)}\nrender(o0)', /speed: v\b/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
