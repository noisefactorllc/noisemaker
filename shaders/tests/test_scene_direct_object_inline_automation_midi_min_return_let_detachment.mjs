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

describe('detached MIDI min controls of inline automation properties in direct object returns', () => {
    for (const [label, decl, editedDecl, expr, expectedType, expectedOrigCh, expectedEditedCh] of [
        ['osc(min: v) with midi(channel: 3)', 'let v = midi(channel: 3)', 'let v = midi(channel: 8)', 'osc(/* ctrl */ min: v)', 'Oscillator', 3, 8],
        ['audio(band: mid, min: v) with midi(channel: 3)', 'let v = midi(channel: 3)', 'let v = midi(channel: 5)', 'audio(band: mid, /* ctrl */ min: v)', 'Audio', 3, 5],
        ['osc(min: v) with midi(channel: 3, mode: cc, cc: 7)', 'let v = midi(channel: 3, mode: cc, cc: 7)', 'let v = midi(channel: 4, mode: cc, cc: 11)', 'osc(/* ctrl */ min: v)', 'Oscillator', 3, 4]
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
                    assert.equal(editedProp?.min?.type, 'Midi')
                    assert.equal(editedProp?.min?.channel?.value, expectedEditedCh)

                    const saved = unparse({ ...compiled, vars: [] })
                    const savedProp = readAutomationProp(saved)
                    assert.equal(savedProp?.type, expectedType)
                    assert.equal(savedProp?.min?.type, 'Midi')
                    assert.equal(savedProp?.min?.channel?.value, expectedOrigCh)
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

    it('preserves numeric and enum controls, partial visibility, whole aliases, and no-source plans', () => {
        for (const [scope, body] of [
            ['compiled', 'if (true) {\n  return {a: osc(type: t, min: m, speed: sp), whole: w}\n}'],
            ['skipped maybe', 'maybe(0) {\n  return {a: osc(type: t, min: m, speed: sp), whole: w}\n}']
        ]) {
            const source = [
                'search synth',
                'let t = oscKind.saw',
                'let m = midi(channel: 3)',
                'let sp = 2.5',
                'let w = midi(channel: 9)',
                body,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [])

            const keepM = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'm') })
            assert.match(keepM, /type: saw/)
            assert.match(keepM, /min: m\b/)
            assert.match(keepM, /speed: 2\.5/)
            assert.match(keepM, /whole: midi\(channel: 9\)/)
            assert.equal(readAutomationProp(keepM.replace('channel: 3', 'channel: 6'), 'a')?.min?.channel?.value, 6)

            const saved = unparse({ ...compiled, vars: [] })
            const propA = readAutomationProp(saved, 'a')
            assert.equal(propA?.min?.type, 'Midi')
            assert.equal(propA?.min?.channel?.value, 3)
            assert.equal(propA?.speed?.value, 2.5)
            assert.equal(readAutomationProp(saved, 'whole')?.channel?.value, 9)
            assert.equal(unparse(compile(saved)), saved, scope)
        }

        const compiled = compile('search synth\nlet m = midi(channel: 3)\nreturn {o: osc(min: m), a: audio(band: mid, min: m)}\nrender(o0)')
        const noSource = {
            ...compiled,
            ast: undefined,
            plans: compiled.plans.map(plan => ({ ...plan, source: undefined }))
        }
        const saved = unparse({ ...noSource, vars: [] })
        assert.equal(readAutomationProp(saved, 'o')?.min?.channel?.value, 3)
        assert.equal(readAutomationProp(saved, 'a')?.min?.channel?.value, 3)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('preserves local/shadowed bindings and per-control shared part consensus/disagreement', () => {
        const local = compile('search synth\nlet v = midi(channel: 3)\nmaybe(1) {\n  let v = midi(channel: 7)\n  return {c: osc(min: v)}\n}\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const savedLocal = unparse({ ...local, vars: [] })
        assert.match(savedLocal, /min: v\b/)
        assert.equal(readAutomationProp(savedLocal.replace('channel: 7', 'channel: 9'))?.min?.channel?.value, 9)

        const shared = secondCh => {
            const program = compile(`search synth
let m = midi(channel: 3)
let sp = 2
let g = 0.5
part p {
  if (true) {
    return {c: osc(min: m, speed: sp), other: g}
  }
}
maybe(0) { use(p, _id: "first") }
let m = midi(channel: ${secondCh})
use(p, _id: "last")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        const agreed = shared(3)
        assert.match(agreed, /min: midi\(channel: 3\)/)
        assert.match(agreed, /speed: 2/)
        assert.match(agreed, /other: 0\.5/)

        const disagreed = shared(7)
        assert.match(disagreed, /min: m\b/)
        assert.match(disagreed, /speed: 2/)
        assert.match(disagreed, /other: 0\.5/)
    })

    it('retains MIDI max aliases and excludes unrelated controls, midi properties, non-MIDI aliases, deeper automation, non-literal MIDI aliases, and nested objects', () => {
        const cases = [
            ['osc max midi alias', 'search synth\nlet v = midi(channel: 3)\nreturn {c: osc(max: v)}\nrender(o0)', /max: midi\(channel: 3\)/],
            ['audio max midi alias', 'search synth\nlet v = midi(channel: 3)\nreturn {c: audio(band: mid, max: v)}\nrender(o0)', /max: midi\(channel: 3\)/],
            ['osc speed midi alias', 'search synth\nlet v = midi(channel: 3)\nreturn {c: osc(speed: v)}\nrender(o0)', /speed: midi\(channel: 3\)/],
            ['midi min midi alias', 'search synth\nlet v = midi(channel: 3)\nreturn {c: midi(channel: 1, min: v)}\nrender(o0)', /min: v\b/],
            ['osc min osc alias', 'search synth\nlet v = osc(speed: 2)\nreturn {c: osc(min: v)}\nrender(o0)', /min: v\b/],
            ['osc min audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: osc(min: v)}\nrender(o0)', /min: audio\(band: mid\)/],
            ['deeper nested automation inside midi alias', 'search synth\nlet inner = midi(channel: 2)\nlet v = midi(channel: 3, min: inner)\nreturn {c: osc(min: v)}\nrender(o0)', /min: v\b/],
            ['non-literal channel alias inside midi alias', 'search synth\nlet ch = 3\nlet v = midi(channel: ch)\nreturn {c: osc(min: v)}\nrender(o0)', /min: v\b/],
            ['inline nested midi with detached control', 'search synth\nlet ch = 3\nreturn {c: osc(min: midi(channel: ch))}\nrender(o0)', /channel: ch\b/],
            ['nested object inline osc min midi', 'search synth\nlet v = midi(channel: 3)\nreturn {outer: {c: osc(min: v)}}\nrender(o0)', /min: v\b/],
            ['nested object inline audio min midi', 'search synth\nlet v = midi(channel: 3)\nreturn {outer: {c: audio(band: mid, min: v)}}\nrender(o0)', /min: v\b/]
        ]
        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, label)
        }
    })
})

describe('MIDI max aliases in inline automation return properties', () => {
    for (const [type, expr] of [
        ['Oscillator', 'osc(/* upper */ max: v)'],
        ['Audio', 'audio(band: mid, /* upper */ max: v)']
    ]) {
        for (const [scope, body] of [
            ['compiled', 'RETURN'],
            ['branch', 'if (true) { RETURN }'],
            ['active', 'maybe(1) { RETURN }'],
            ['skipped', 'maybe(0) { RETURN }'],
            ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('retains the ' + type + ' maximum in ' + scope + ' returns', () => {
                const statement = 'return /* root */ {/* property */ c: ' + expr + ' /* end */}'
                const result = compile('search synth\nlet v = midi(channel: 3)\n' + body.replace('RETURN', statement) + '\nrender(o0)')
                assert.deepEqual(result.diagnostics, [])
                const channel = source => {
                    const prop = readAutomationProp(source)
                    assert.equal(prop.type, type)
                    assert.equal(prop.max.type, 'Midi')
                    assert.equal(prop.max.channel.type, 'Number')
                    return prop.max.channel.value
                }
                const live = unparse(result)
                assert.equal(channel(live.replace('channel: 3', 'channel: 7')), 7)
                const saved = unparse({ ...result, vars: [] })
                assert.equal(channel(saved), 3)
                for (const marker of ['/* root */', '/* property */', '/* upper */', '/* end */']) assert.equal(saved.split(marker).length, 2)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, result.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(result), live)
            })
        }
    }

    it('preserves the maximum independently from visible edits and sibling bindings', () => {
        const program = compile('search synth\nlet v = midi(channel: 3)\nlet x = 0.2\n' +
            'return {c: osc(min: x, max: v), weight: x}\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        const keep = name => unparse({ ...program, vars: program.vars.filter(variable => variable.name === name) })
        const detached = readAutomationProp(keep('x').replace('x = 0.2', 'x = 0.3'))
        assert.equal(detached.max.channel.value, 3)
        assert.equal(detached.min.value, 0.3)
        const visible = readAutomationProp(keep('v').replace('channel: 3', 'channel: 7'))
        assert.equal(visible.max.channel.value, 7)
        assert.equal(visible.min.value, 0.2)
        const clone = structuredClone(program)
        const noSource = { ...clone, plans: clone.plans.map(plan => ({ ...plan, source: undefined })) }
        assert.equal(readAutomationProp(unparse({ ...noSource, vars: [] })).max.channel.value, 3)
    })

    it('requires agreement on MIDI max across uses without losing a shared minimum', () => {
        const save = channel => {
            const program = compile('search synth\nlet v = midi(channel: 3)\nlet x = 0.2\n' +
                'part p { if (true) { return {c: audio(band: mid, min: x, max: v)} } }\n' +
                'maybe(0) { use(p, _id: "first") }\nlet v = midi(channel: ' + channel + ')\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save(3), /min: 0\.2,\s*max: midi\(channel: 3\)/)
        assert.match(save(4), /min: 0\.2,\s*max: v\b/)
    })

    it('preserves local references, unrelated controls and nested objects', () => {
        for (const body of [
            'if (true) { let v = midi(channel: 6)\nreturn {c: osc(max: v)} }',
            'return {outer: {c: osc(max: v)}}',
            'return {c: midi(channel: 1, max: v)}'
        ]) {
            const result = compile('search synth\nlet v = midi(channel: 3)\n' + body + '\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            assert.match(unparse({ ...result, vars: [] }), /max: v\b/)
        }
    })
})
