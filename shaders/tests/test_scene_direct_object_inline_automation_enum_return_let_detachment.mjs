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

function readEnumValue(node, names) {
    if (node?.type === 'Ident') return node.name
    if (node?.type === 'Number') return names[node.value]
    return undefined
}

const BAND_NAMES = ['low', 'mid', 'high', 'vol', 'raw']
const OSC_NAMES = ['sine', 'tri', 'saw', 'sawInv', 'square', 'noise1d', 'noise2d']
const MIDI_MODE_NAMES = ['noteChange', 'gateNote', 'gateVelocity', 'triggerNote', 'velocity', 'cc', 'cc14', 'nrpn', 'pitchBend', 'pressure', 'polyPressure']

describe('detached enum controls of inline automation properties in direct object returns', () => {
    for (const [label, decl, editedDecl, expr, expectedType, field, names, expectedOrigName, expectedEditedName] of [
        ['audio(band: v)', 'let v = audioBand.mid', 'let v = audioBand.high', 'audio(/* ctrl */ band: v)', 'Audio', 'band', BAND_NAMES, 'mid', 'high'],
        ['osc(type: v)', 'let v = oscKind.saw', 'let v = oscKind.square', 'osc(/* ctrl */ type: v)', 'Oscillator', 'oscType', OSC_NAMES, 'saw', 'square'],
        ['midi(channel: 1, mode: v)', 'let v = midiMode.velocity', 'let v = midiMode.gateNote', 'midi(channel: 1, /* ctrl */ mode: v)', 'Midi', 'mode', MIDI_MODE_NAMES, 'velocity', 'gateNote']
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
                    assert.equal(readEnumValue(editedProp?.[field], names), expectedEditedName)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedProp = readAutomationProp(saved)
                    assert.equal(savedProp?.type, expectedType)
                    assert.equal(readEnumValue(savedProp?.[field], names), expectedOrigName)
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

    it('preserves numeric controls, partial visibility, whole aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: audio(band: b, min: lo), whole: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: audio(band: b, min: lo), whole: w}\n}']
        ]) {
            const source = [
                'search synth',
                'let b = audioBand.mid',
                'let lo = 0.25',
                'let w = osc(type: oscKind.tri, speed: 2)',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepBand = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'b') })
            assert.match(keepBand, /band: b/)
            assert.match(keepBand, /min: 0\.25/)
            assert.match(keepBand, /whole: osc\(type: tri, speed: 2\)/)
            assert.equal(readEnumValue(readAutomationProp(keepBand.replace('audioBand.mid', 'audioBand.high'), 'a')?.band, BAND_NAMES), 'high')

            const saved = unparse({ ...compiled, vars: [] })
            const propA = readAutomationProp(saved, 'a')
            assert.equal(readEnumValue(propA?.band, BAND_NAMES), 'mid')
            assert.equal(propA?.min?.value, 0.25)
            assert.equal(readEnumValue(readAutomationProp(saved, 'whole')?.oscType, OSC_NAMES), 'tri')
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet b = audioBand.mid\nlet t = oscKind.saw\nreturn {a: audio(band: b), o: osc(type: t)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.equal(readEnumValue(readAutomationProp(saved, 'a')?.band, BAND_NAMES), 'mid')
        assert.equal(readEnumValue(readAutomationProp(saved, 'o')?.oscType, OSC_NAMES), 'saw')
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-control shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = audioBand.mid\nmaybe(1) {\n  let v = audioBand.high\n  return {c: audio(band: v)}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /band: v\b/)
        assert.equal(readEnumValue(readAutomationProp(savedLocal.replace('audioBand.high', 'audioBand.low'))?.band, BAND_NAMES), 'low')

        const shared = secondBand => {
            const program = compile(`search synth
let b = audioBand.mid
let lo = 0.25
let g = 0.5
part p {
  if (true) {
    return {c: audio(band: b, min: lo), other: g}
  }
}
maybe(0) { use(p, _id: "first") }
let b = ${secondBand}
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        const agreed = shared('audioBand.mid')
        assert.match(agreed, /band: mid/)
        assert.match(agreed, /min: 0\.25/)
        assert.match(agreed, /other: 0\.5/)

        const disagreed = shared('audioBand.high')
        assert.match(disagreed, /band: b/)
        assert.match(disagreed, /min: 0\.25/)
        assert.match(disagreed, /other: 0\.5/)
    })

    it('excludes nested objects, nested automation, and unrelated/out-of-range enum controls', () => {
        const cases = [
            ['nested object inline audio band', 'search synth\nlet b = audioBand.mid\nreturn {outer: {c: audio(band: b)}}\nrender(o0)', /band: b\b/],
            ['nested object inline osc type', 'search synth\nlet t = oscKind.saw\nreturn {outer: {c: osc(type: t)}}\nrender(o0)', /type: t\b/],
            ['nested object inline midi mode', 'search synth\nlet m = midiMode.velocity\nreturn {outer: {c: midi(channel: 1, mode: m)}}\nrender(o0)', /mode: m\b/],
            ['midi min alias in osc', 'search synth\nlet m = midi(channel: 3)\nreturn {c: osc(min: m)}\nrender(o0)', /min: midi\(channel: 3\)/],
            ['nested inline automation enum in osc', 'search synth\nlet t = oscKind.saw\nreturn {c: osc(min: osc(type: t))}\nrender(o0)', /type: t\b/],
            ['out-of-range numeric audio band', 'search synth\nlet b = 99\nreturn {c: audio(band: b)}\nrender(o0)', /band: b\b/],
            ['out-of-range numeric osc type', 'search synth\nlet t = 99\nreturn {c: osc(type: t)}\nrender(o0)', /type: t\b/],
            ['out-of-range numeric midi mode', 'search synth\nlet m = 99\nreturn {c: midi(channel: 1, mode: m)}\nrender(o0)', /mode: m\b/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
