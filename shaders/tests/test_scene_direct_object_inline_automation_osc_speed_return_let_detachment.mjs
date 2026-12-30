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

describe('detached MIDI and audio speed aliases in inline oscillator properties of direct object returns', () => {
    for (const [label, decl, fromText, toText, expectedAliasType, readVal, expectedOrig, expectedEdited] of [
        ['osc(speed: v) with midi(channel: 3)', 'let v = midi(channel: 3)', 'channel: 3', 'channel: 7', 'Midi', s => s?.channel?.value, 3, 7],
        ['osc(speed: v) with audio(band: mid)', 'let v = audio(band: mid)', 'band: mid', 'band: high', 'Audio', s => s?.band?.name, 'mid', 'high'],
        ['osc(speed: v) with midi(channel: 3, mode: cc, cc: 7)', 'let v = midi(channel: 3, mode: cc, cc: 7)', 'cc: 7', 'cc: 12', 'Midi', s => s?.cc?.value, 7, 12]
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
                const statement = 'return /* root */ {/* prop */ c: /* call */ osc(/* ctrl */ speed: v) /* end */}'
                const source = `search synth\n${decl}\n${body.replace('RETURN', statement)}\nrender(o0)`
                const result = compile(source)
                assert.deepEqual(result.diagnostics, [])

                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    const editedProp = readAutomationProp(live.replace(fromText, toText))
                    assert.equal(editedProp?.type, 'Oscillator')
                    assert.equal(editedProp?.speed?.type, expectedAliasType)
                    assert.equal(readVal(editedProp?.speed), expectedEdited)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedProp = readAutomationProp(saved)
                    assert.equal(savedProp?.type, 'Oscillator')
                    assert.equal(savedProp?.speed?.type, expectedAliasType)
                    assert.equal(readVal(savedProp?.speed), expectedOrig)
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
            ['compiled', 'if (true) {\n  return {a: osc(type: t, min: midic, max: hi, speed: sp), b: osc(min: lo, speed: au), whole: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: osc(type: t, min: midic, max: hi, speed: sp), b: osc(min: lo, speed: au), whole: w}\n}']
        ]) {
            const source = [
                'search synth',
                'let t = oscKind.saw',
                'let midic = midi(channel: 2)',
                'let hi = 0.9',
                'let sp = midi(channel: 3)',
                'let lo = 0.1',
                'let au = audio(band: mid)',
                'let w = osc(speed: 4)',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepSp = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'sp') })
            assert.match(keepSp, /type: saw/)
            assert.match(keepSp, /min: midi\(channel: 2\)/)
            assert.match(keepSp, /max: 0\.9/)
            assert.match(keepSp, /speed: sp\b/)
            assert.match(keepSp, /min: 0\.1/)
            assert.match(keepSp, /speed: audio\(band: mid\)/)
            assert.match(keepSp, /whole: osc\(type: sine, speed: 4\)/)
            assert.equal(readAutomationProp(keepSp.replace('channel: 3', 'channel: 8'), 'a')?.speed?.channel?.value, 8)

            const saved = unparse({ ...compiled, vars: [] })
            const propA = readAutomationProp(saved, 'a')
            assert.equal(propA?.min?.channel?.value, 2)
            assert.equal(propA?.max?.value, 0.9)
            assert.equal(propA?.speed?.type, 'Midi')
            assert.equal(propA?.speed?.channel?.value, 3)
            const propB = readAutomationProp(saved, 'b')
            assert.equal(propB?.min?.value, 0.1)
            assert.equal(propB?.speed?.type, 'Audio')
            assert.equal(propB?.speed?.band?.name, 'mid')
            assert.equal(readAutomationProp(saved, 'whole')?.speed?.value, 4)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet m = midi(channel: 3)\nlet a = audio(band: mid)\nreturn {m: osc(speed: m), a: osc(speed: a)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.equal(readAutomationProp(saved, 'm')?.speed?.type, 'Midi')
        assert.equal(readAutomationProp(saved, 'm')?.speed?.channel?.value, 3)
        assert.equal(readAutomationProp(saved, 'a')?.speed?.type, 'Audio')
        assert.equal(readAutomationProp(saved, 'a')?.speed?.band?.name, 'mid')
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-control shared part consensus/disagreement', () => {
        const localMidi = compile('search synth\nlet v = midi(channel: 3)\nmaybe(1) {\n  let v = midi(channel: 6)\n  return {c: osc(speed: v)}\n}\nrender(o0)')
        assert.deepEqual(localMidi.diagnostics, [])
        const savedLocalMidi = unparse({ ...localMidi, vars: [] })
        assert.match(savedLocalMidi, /speed: v\b/)
        assert.equal(readAutomationProp(savedLocalMidi.replace('channel: 6', 'channel: 9'))?.speed?.channel?.value, 9)

        const localAudio = compile('search synth\nlet v = audio(band: mid)\nmaybe(1) {\n  let v = audio(band: high)\n  return {c: osc(speed: v)}\n}\nrender(o0)')
        assert.deepEqual(localAudio.diagnostics, [])
        const savedLocalAudio = unparse({ ...localAudio, vars: [] })
        assert.match(savedLocalAudio, /speed: v\b/)
        assert.equal(readAutomationProp(savedLocalAudio.replace('band: high', 'band: low'))?.speed?.band?.name, 'low')

        const shared = (firstExpr, secondExpr) => {
            const program = compile(`search synth
let sp = ${firstExpr}
let lo = 0.2
let g = 0.5
part p {
  if (true) {
    return {c: osc(min: lo, speed: sp), other: g}
  }
}
maybe(0) { use(p, _id: "first") }
let sp = ${secondExpr}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }

        const agreedMidi = shared('midi(channel: 3)', 'midi(channel: 3)')
        assert.match(agreedMidi, /min: 0\.2/)
        assert.match(agreedMidi, /speed: midi\(channel: 3\)/)
        assert.match(agreedMidi, /other: 0\.5/)

        const disagreedMidi = shared('midi(channel: 3)', 'midi(channel: 7)')
        assert.match(disagreedMidi, /min: 0\.2/)
        assert.match(disagreedMidi, /speed: sp\b/)
        assert.match(disagreedMidi, /other: 0\.5/)

        const agreedAudio = shared('audio(band: mid)', 'audio(band: mid)')
        assert.match(agreedAudio, /min: 0\.2/)
        assert.match(agreedAudio, /speed: audio\(band: mid\)/)
        assert.match(agreedAudio, /other: 0\.5/)

        const disagreedAudio = shared('audio(band: mid)', 'audio(band: high)')
        assert.match(disagreedAudio, /min: 0\.2/)
        assert.match(disagreedAudio, /speed: sp\b/)
        assert.match(disagreedAudio, /other: 0\.5/)

        const disagreedType = shared('midi(channel: 3)', 'audio(band: mid)')
        assert.match(disagreedType, /min: 0\.2/)
        assert.match(disagreedType, /speed: sp\b/)
        assert.match(disagreedType, /other: 0\.5/)
    })

    it('excludes osc speed alias, unrelated controls, deeper automation, non-literal aliases, and nested objects', () => {
        const cases = [
            ['osc speed osc alias', 'search synth\nlet v = osc(speed: 2)\nreturn {c: osc(speed: v)}\nrender(o0)', /speed: v\b/],
            ['osc offset midi alias', 'search synth\nlet v = midi(channel: 3)\nreturn {c: osc(offset: v)}\nrender(o0)', /offset: v\b/],
            ['osc offset audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: osc(offset: v)}\nrender(o0)', /offset: v\b/],
            ['osc seed midi alias', 'search synth\nlet v = midi(channel: 3)\nreturn {c: osc(seed: v)}\nrender(o0)', /seed: v\b/],
            ['osc seed audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: osc(seed: v)}\nrender(o0)', /seed: v\b/],
            ['midi sensitivity audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: midi(channel: 1, sensitivity: v)}\nrender(o0)', /sensitivity: audio\(band: mid\)/],
            ['deeper nested automation inside midi speed alias', 'search synth\nlet inner = midi(channel: 2)\nlet v = midi(channel: 3, min: inner)\nreturn {c: osc(speed: v)}\nrender(o0)', /speed: v\b/],
            ['deeper nested automation inside audio speed alias', 'search synth\nlet inner = midi(channel: 2)\nlet v = audio(band: mid, min: inner)\nreturn {c: osc(speed: v)}\nrender(o0)', /speed: v\b/],
            ['non-literal channel alias inside midi speed alias', 'search synth\nlet ch = 3\nlet v = midi(channel: ch)\nreturn {c: osc(speed: v)}\nrender(o0)', /speed: v\b/],
            ['non-literal band alias inside audio speed alias', 'search synth\nlet b = audioBand.mid\nlet v = audio(band: b)\nreturn {c: osc(speed: v)}\nrender(o0)', /speed: v\b/],
            ['inline nested midi with detached control', 'search synth\nlet ch = 3\nreturn {c: osc(speed: midi(channel: ch))}\nrender(o0)', /channel: ch\b/],
            ['inline nested audio with detached control', 'search synth\nlet lo = 0.2\nreturn {c: osc(speed: audio(band: mid, min: lo))}\nrender(o0)', /min: lo\b/],
            ['nested object inline osc speed midi', 'search synth\nlet v = midi(channel: 3)\nreturn {outer: {c: osc(speed: v)}}\nrender(o0)', /speed: v\b/],
            ['nested object inline osc speed audio', 'search synth\nlet v = audio(band: mid)\nreturn {outer: {c: osc(speed: v)}}\nrender(o0)', /speed: v\b/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
