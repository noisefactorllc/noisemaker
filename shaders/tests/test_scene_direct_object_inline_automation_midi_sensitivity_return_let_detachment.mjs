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

describe('detached oscillator and audio sensitivity aliases in inline MIDI properties of direct object returns', () => {
    for (const [label, decl, fromText, toText, expectedAliasType, readVal, expectedOrig, expectedEdited] of [
        ['midi(channel: 1, sensitivity: v) with osc(speed: 2)', 'let v = osc(speed: 2)', 'speed: 2', 'speed: 5', 'Oscillator', s => s?.speed?.value, 2, 5],
        ['midi(channel: 1, sensitivity: v) with audio(band: mid)', 'let v = audio(band: mid)', 'band: mid', 'band: high', 'Audio', s => s?.band?.name, 'mid', 'high'],
        ['midi(channel: 1, sensitivity: v) with osc(type: saw, speed: 3)', 'let v = osc(type: saw, speed: 3)', 'speed: 3', 'speed: 6', 'Oscillator', s => s?.speed?.value, 3, 6]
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
                const statement = 'return /* root */ {/* prop */ c: /* call */ midi(channel: 1, /* ctrl */ sensitivity: v) /* end */}'
                const source = `search synth\n${decl}\n${body.replace('RETURN', statement)}\nrender(o0)`
                const result = compile(source)
                assert.deepEqual(result.diagnostics, [])

                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    const editedProp = readAutomationProp(live.replace(fromText, toText))
                    assert.equal(editedProp?.type, 'Midi')
                    assert.equal(editedProp?.sensitivity?.type, expectedAliasType)
                    assert.equal(readVal(editedProp?.sensitivity), expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedProp = readAutomationProp(saved)
                    assert.equal(savedProp?.type, 'Midi')
                    assert.equal(savedProp?.sensitivity?.type, expectedAliasType)
                    assert.equal(readVal(savedProp?.sensitivity), expectedOrig)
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

    it('preserves min, max, numeric, and enum controls, partial visibility, whole aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: midi(channel: ch, mode: md, min: o, max: hi, sensitivity: sens), b: midi(channel: 2, min: lo, sensitivity: au), whole: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: midi(channel: ch, mode: md, min: o, max: hi, sensitivity: sens), b: midi(channel: 2, min: lo, sensitivity: au), whole: w}\n}']
        ]) {
            const source = [
                'search synth',
                'let ch = 3',
                'let md = midiMode.gateNote',
                'let o = osc(speed: 2)',
                'let hi = 0.9',
                'let sens = osc(speed: 3)',
                'let lo = 0.1',
                'let au = audio(band: mid)',
                'let w = midi(channel: 5)',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepSens = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'sens') })
            assert.match(keepSens, /channel: 3/)
            assert.match(keepSens, /mode: gateNote/)
            assert.match(keepSens, /min: osc\(type: sine, speed: 2\)/)
            assert.match(keepSens, /max: 0\.9/)
            assert.match(keepSens, /sensitivity: sens\b/)
            assert.match(keepSens, /min: 0\.1/)
            assert.match(keepSens, /sensitivity: audio\(band: mid\)/)
            assert.match(keepSens, /whole: midi\(channel: 5\)/)
            assert.equal(readAutomationProp(keepSens.replace('speed: 3', 'speed: 8'), 'a')?.sensitivity?.speed?.value, 8)

            const saved = unparse({ ...compiled, vars: [] })
            const propA = readAutomationProp(saved, 'a')
            assert.equal(propA?.channel?.value, 3)
            assert.equal(propA?.min?.speed?.value, 2)
            assert.equal(propA?.max?.value, 0.9)
            assert.equal(propA?.sensitivity?.type, 'Oscillator')
            assert.equal(propA?.sensitivity?.speed?.value, 3)
            const propB = readAutomationProp(saved, 'b')
            assert.equal(propB?.min?.value, 0.1)
            assert.equal(propB?.sensitivity?.type, 'Audio')
            assert.equal(propB?.sensitivity?.band?.name, 'mid')
            assert.equal(readAutomationProp(saved, 'whole')?.channel?.value, 5)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet o = osc(speed: 2)\nlet a = audio(band: mid)\nreturn {o: midi(channel: 1, sensitivity: o), a: midi(channel: 1, sensitivity: a)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.equal(readAutomationProp(saved, 'o')?.sensitivity?.type, 'Oscillator')
        assert.equal(readAutomationProp(saved, 'o')?.sensitivity?.speed?.value, 2)
        assert.equal(readAutomationProp(saved, 'a')?.sensitivity?.type, 'Audio')
        assert.equal(readAutomationProp(saved, 'a')?.sensitivity?.band?.name, 'mid')
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-control shared part consensus/disagreement', () => {
        const localOsc = compile('search synth\nlet v = osc(speed: 2)\nmaybe(1) {\n  let v = osc(speed: 6)\n  return {c: midi(channel: 1, sensitivity: v)}\n}\nrender(o0)')
        assert.deepEqual(localOsc.diagnostics, [])
        const savedLocalOsc = unparse({ ...localOsc, vars: [] })
        assert.match(savedLocalOsc, /sensitivity: v\b/)
        assert.equal(readAutomationProp(savedLocalOsc.replace('speed: 6', 'speed: 9'))?.sensitivity?.speed?.value, 9)

        const localAudio = compile('search synth\nlet v = audio(band: mid)\nmaybe(1) {\n  let v = audio(band: high)\n  return {c: midi(channel: 1, sensitivity: v)}\n}\nrender(o0)')
        assert.deepEqual(localAudio.diagnostics, [])
        const savedLocalAudio = unparse({ ...localAudio, vars: [] })
        assert.match(savedLocalAudio, /sensitivity: v\b/)
        assert.equal(readAutomationProp(savedLocalAudio.replace('band: high', 'band: low'))?.sensitivity?.band?.name, 'low')

        const shared = (firstExpr, secondExpr) => {
            const program = compile(`search synth
let s = ${firstExpr}
let ch = 3
let g = 0.5
part p {
  if (true) {
    return {c: midi(channel: ch, sensitivity: s), other: g}
  }
}
maybe(0) { use(p, _id: "first") }
let s = ${secondExpr}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }

        const agreedOsc = shared('osc(speed: 2)', 'osc(speed: 2)')
        assert.match(agreedOsc, /channel: 3/)
        assert.match(agreedOsc, /sensitivity: osc\(type: sine, speed: 2\)/)
        assert.match(agreedOsc, /other: 0\.5/)

        const disagreedOsc = shared('osc(speed: 2)', 'osc(speed: 7)')
        assert.match(disagreedOsc, /channel: 3/)
        assert.match(disagreedOsc, /sensitivity: s\b/)
        assert.match(disagreedOsc, /other: 0\.5/)

        const agreedAudio = shared('audio(band: mid)', 'audio(band: mid)')
        assert.match(agreedAudio, /channel: 3/)
        assert.match(agreedAudio, /sensitivity: audio\(band: mid\)/)
        assert.match(agreedAudio, /other: 0\.5/)

        const disagreedAudio = shared('audio(band: mid)', 'audio(band: high)')
        assert.match(disagreedAudio, /channel: 3/)
        assert.match(disagreedAudio, /sensitivity: s\b/)
        assert.match(disagreedAudio, /other: 0\.5/)

        const disagreedType = shared('osc(speed: 2)', 'audio(band: mid)')
        assert.match(disagreedType, /channel: 3/)
        assert.match(disagreedType, /sensitivity: s\b/)
        assert.match(disagreedType, /other: 0\.5/)
    })

    it('excludes midi sensitivity alias, unrelated controls, deeper automation, non-literal aliases, and nested objects', () => {
        const cases = [
            ['midi sensitivity midi alias', 'search synth\nlet v = midi(channel: 3)\nreturn {c: midi(channel: 1, sensitivity: v)}\nrender(o0)', /sensitivity: v\b/],
            ['osc offset osc alias', 'search synth\nlet v = osc(speed: 2)\nreturn {c: osc(offset: v)}\nrender(o0)', /offset: v\b/],
            ['osc seed osc alias', 'search synth\nlet v = osc(speed: 2)\nreturn {c: osc(seed: v)}\nrender(o0)', /seed: v\b/],
            ['deeper nested automation inside osc sensitivity alias', 'search synth\nlet inner = osc(speed: 1)\nlet v = osc(min: inner)\nreturn {c: midi(channel: 1, sensitivity: v)}\nrender(o0)', /sensitivity: v\b/],
            ['deeper nested automation inside audio sensitivity alias', 'search synth\nlet inner = midi(channel: 2)\nlet v = audio(band: mid, min: inner)\nreturn {c: midi(channel: 1, sensitivity: v)}\nrender(o0)', /sensitivity: v\b/],
            ['non-literal speed alias inside osc sensitivity alias', 'search synth\nlet sp = 2\nlet v = osc(speed: sp)\nreturn {c: midi(channel: 1, sensitivity: v)}\nrender(o0)', /sensitivity: v\b/],
            ['non-literal band alias inside audio sensitivity alias', 'search synth\nlet b = audioBand.mid\nlet v = audio(band: b)\nreturn {c: midi(channel: 1, sensitivity: v)}\nrender(o0)', /sensitivity: v\b/],
            ['inline nested osc with detached control', 'search synth\nlet sp = 2\nreturn {c: midi(channel: 1, sensitivity: osc(speed: sp))}\nrender(o0)', /speed: sp\b/],
            ['inline nested audio with detached control', 'search synth\nlet lo = 0.2\nreturn {c: midi(channel: 1, sensitivity: audio(band: mid, min: lo))}\nrender(o0)', /min: lo\b/],
            ['nested object inline midi sensitivity osc', 'search synth\nlet v = osc(speed: 2)\nreturn {outer: {c: midi(channel: 1, sensitivity: v)}}\nrender(o0)', /sensitivity: v\b/],
            ['nested object inline midi sensitivity audio', 'search synth\nlet v = audio(band: mid)\nreturn {outer: {c: midi(channel: 1, sensitivity: v)}}\nrender(o0)', /sensitivity: v\b/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
