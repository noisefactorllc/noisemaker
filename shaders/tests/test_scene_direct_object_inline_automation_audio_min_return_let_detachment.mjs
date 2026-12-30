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

describe('detached audio min controls in inline automation properties of direct object returns', () => {
    for (const [label, decl, fromText, toText, expr, expectedType, expectedOrigBand, expectedEditedBand] of [
        ['osc(min: v) with audio(band: mid)', 'let v = audio(band: mid)', 'band: mid', 'band: high', 'osc(/* ctrl */ min: v)', 'Oscillator', 'mid', 'high'],
        ['midi(channel: 1, min: v) with audio(band: mid)', 'let v = audio(band: mid)', 'band: mid', 'band: low', 'midi(channel: 1, /* ctrl */ min: v)', 'Midi', 'mid', 'low'],
        ['osc(min: v) with audio(band: high, min: 0.2, max: 0.8)', 'let v = audio(band: high, min: 0.2, max: 0.8)', 'band: high', 'band: vol', 'osc(/* ctrl */ min: v)', 'Oscillator', 'high', 'vol']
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
                    assert.equal(editedProp?.min?.type, 'Audio')
                    assert.equal(editedProp?.min?.band?.name, expectedEditedBand)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedProp = readAutomationProp(saved)
                    assert.equal(savedProp?.type, expectedType)
                    assert.equal(savedProp?.min?.type, 'Audio')
                    assert.equal(savedProp?.min?.band?.name, expectedOrigBand)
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

    it('preserves numeric, enum, MIDI, and oscillator controls, partial visibility, whole aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: osc(type: t, min: au, speed: sp), m: midi(channel: 1, min: o), b: audio(band: mid, min: midic), whole: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: osc(type: t, min: au, speed: sp), m: midi(channel: 1, min: o), b: audio(band: mid, min: midic), whole: w}\n}']
        ]) {
            const source = [
                'search synth',
                'let t = oscKind.saw',
                'let au = audio(band: mid)',
                'let sp = 2.5',
                'let o = osc(speed: 3)',
                'let midic = midi(channel: 4)',
                'let w = audio(band: high)',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepAu = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'au') })
            assert.match(keepAu, /type: saw/)
            assert.match(keepAu, /min: au\b/)
            assert.match(keepAu, /speed: 2\.5/)
            assert.match(keepAu, /m: midi\([^)]*min: osc\(type: sine, speed: 3\)/)
            assert.match(keepAu, /b: audio\([^)]*min: midi\(channel: 4\)/)
            assert.match(keepAu, /whole: audio\(band: high\)/)
            assert.equal(readAutomationProp(keepAu.replace('band: mid', 'band: low'), 'a')?.min?.band?.name, 'low')

            const saved = unparse({ ...compiled, vars: [] })
            const propA = readAutomationProp(saved, 'a')
            assert.equal(propA?.min?.type, 'Audio')
            assert.equal(propA?.min?.band?.name, 'mid')
            assert.equal(propA?.speed?.value, 2.5)
            assert.equal(readAutomationProp(saved, 'm')?.min?.speed?.value, 3)
            assert.equal(readAutomationProp(saved, 'b')?.min?.channel?.value, 4)
            assert.equal(readAutomationProp(saved, 'whole')?.band?.name, 'high')
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet au = audio(band: mid)\nreturn {o: osc(min: au), m: midi(channel: 1, min: au)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.equal(readAutomationProp(saved, 'o')?.min?.band?.name, 'mid')
        assert.equal(readAutomationProp(saved, 'm')?.min?.band?.name, 'mid')
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-control shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = audio(band: mid)\nmaybe(1) {\n  let v = audio(band: high)\n  return {c: osc(min: v)}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /min: v\b/)
        assert.equal(readAutomationProp(savedLocal.replace('band: high', 'band: low'))?.min?.band?.name, 'low')

        const shared = secondBand => {
            const program = compile(`search synth
let au = audio(band: mid)
let sp = 2
let g = 0.5
part p {
  if (true) {
    return {c: osc(min: au, speed: sp), other: g}
  }
}
maybe(0) { use(p, _id: "first") }
let au = audio(band: ${secondBand})
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        const agreed = shared('mid')
        assert.match(agreed, /min: audio\(band: mid\)/)
        assert.match(agreed, /speed: 2/)
        assert.match(agreed, /other: 0\.5/)

        const disagreed = shared('high')
        assert.match(disagreed, /min: au\b/)
        assert.match(disagreed, /speed: 2/)
        assert.match(disagreed, /other: 0\.5/)
    })

    it('excludes audio owner, max, unrelated controls, deeper automation, non-literal audio aliases, and nested objects', () => {
        const cases = [
            ['audio min audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: audio(band: low, min: v)}\nrender(o0)', /min: v\b/],
            ['osc max audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: osc(max: v)}\nrender(o0)', /max: v\b/],
            ['midi max audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: midi(channel: 1, max: v)}\nrender(o0)', /max: v\b/],
            ['osc speed audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: osc(speed: v)}\nrender(o0)', /speed: v\b/],
            ['midi sensitivity audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: midi(channel: 1, sensitivity: v)}\nrender(o0)', /sensitivity: v\b/],
            ['deeper nested automation inside audio alias', 'search synth\nlet inner = midi(channel: 2)\nlet v = audio(band: mid, min: inner)\nreturn {c: osc(min: v)}\nrender(o0)', /min: v\b/],
            ['non-literal numeric control inside audio alias', 'search synth\nlet lo = 0.2\nlet v = audio(band: mid, min: lo)\nreturn {c: osc(min: v)}\nrender(o0)', /min: v\b/],
            ['non-literal enum control inside audio alias', 'search synth\nlet b = audioBand.mid\nlet v = audio(band: b)\nreturn {c: osc(min: v)}\nrender(o0)', /min: v\b/],
            ['inline nested audio with detached control', 'search synth\nlet lo = 0.2\nreturn {c: osc(min: audio(band: mid, min: lo))}\nrender(o0)', /min: lo\b/],
            ['nested object inline osc min audio', 'search synth\nlet v = audio(band: mid)\nreturn {outer: {c: osc(min: v)}}\nrender(o0)', /min: v\b/],
            ['nested object inline midi min audio', 'search synth\nlet v = audio(band: mid)\nreturn {outer: {c: midi(channel: 1, min: v)}}\nrender(o0)', /min: v\b/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})
