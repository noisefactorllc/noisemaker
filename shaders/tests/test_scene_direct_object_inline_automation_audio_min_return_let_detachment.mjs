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

    it('restores cross-type maxima and preserves unsupported audio aliases', () => {
        const cases = [
            ['audio min audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: audio(band: low, min: v)}\nrender(o0)', /min: v\b/],
            ['osc max audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: osc(max: v)}\nrender(o0)', /max: audio\(band: mid\)/],
            ['midi max audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: midi(channel: 1, max: v)}\nrender(o0)', /max: audio\(band: mid\)/],
            ['osc speed audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: osc(speed: v)}\nrender(o0)', /speed: audio\(band: mid\)/],
            ['midi sensitivity audio alias', 'search synth\nlet v = audio(band: mid)\nreturn {c: midi(channel: 1, sensitivity: v)}\nrender(o0)', /sensitivity: audio\(band: mid\)/],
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

describe('literal audio max aliases in inline automation return properties', () => {
    const read = text => {
        const program = compile(text.replace('maybe(0)', 'maybe(1)'))
        assert.deepEqual(program.diagnostics, [])
        const { c } = findReturnPlan(program).value.properties
        assert.equal(c.max.type, 'Audio')
        return [c.type, c.max.band.name, c.max.min.value, c.max.max.value]
    }
    for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(0) { RETURN }', 'maybe(1) { RETURN }',
        'part p { if (true) { RETURN } }\nuse(p)', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']) {
        it('restores the detached maximum in ' + body, () => {
            for (const [expr, type] of [['osc(max: v)', 'Oscillator'], ['midi(channel: 1, max: v)', 'Midi'],
                ['osc(speed: 2, /* limit */ max: v)', 'Oscillator'], ['midi(channel: 3, /* limit */ max: v)', 'Midi']]) {
                const notes = expr.includes('/* limit */')
                const statement = notes ? 'return {/* prop */ c: ' + expr + ' /* end */}' : 'return {c: ' + expr + '}'
                const decl = notes ? 'audio(band: mid, min: 0.25, max: 0.75)' : 'audio(band: mid)'
                const source = 'search synth\nlet v = ' + decl + '\n' + body.replace('RETURN', statement) + '\nrender(o0)'
                const original = compile(source)
                assert.deepEqual(original.diagnostics, [])
                const bounds = notes ? [0.25, 0.75] : [0, 1]
                for (const compiled of /part|maybe/.test(body) ? [original] : [original, structuredClone(original)]) {
                    const live = unparse(compiled)
                    assert.deepEqual(read(live.replace('band: mid', 'band: high')), [type, 'high', ...bounds])
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved), [type, 'mid', ...bounds])
                    if (notes && compiled === original) {
                        for (const marker of ['/* prop */', '/* limit */', '/* end */']) assert.equal(saved.split(marker).length, 2)
                    }
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('preserves independently editable controls and local audio bindings', () => {
        const local = compile('search synth\nlet v = audio(band: mid)\nif (true) { let v = audio(band: low)\nreturn {c: osc(max: v)} }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /max: v\b/)
        assert.deepEqual(read(saved.replace('band: low', 'band: high')), ['Oscillator', 'high', 0, 1])
        const program = compile('search synth\nlet v = audio(band: mid)\nlet n = 2\nreturn {c: midi(channel: n, max: v)}\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        const partial = unparse({ ...program, vars: program.vars.filter(item => item.name === 'n') })
        assert.deepEqual(read(partial), ['Midi', 'mid', 0, 1])
        assert.equal(findReturnPlan(compile(partial.replace('n = 2', 'n = 3'))).value.properties.c.channel.value, 3)
    })

    it('requires shared audio maxima to agree while preserving other controls', () => {
        const save = band => {
            const program = compile('search synth\nlet v = audio(band: mid)\nlet n = 2\n' +
                'part p { if (true) { return {c: midi(channel: n, max: v)} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = audio(band: ' + band + ')\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save('mid'), /channel: 2, max: audio\(band: mid\)/)
        assert.match(save('high'), /channel: 2, max: v\b/)
    })

    it('leaves nonliteral and deeper references untouched', () => {
        for (const body of [
            'let n = 0.25\nlet v = audio(band: mid, max: n)\nreturn {c: osc(max: v)}',
            'let v = audio(band: mid, min: midi(channel: 3))\nreturn {c: midi(channel: 1, max: v)}',
            'let v = audio(band: mid)\nreturn {nested: {c: osc(max: v)}}'
        ]) {
            const program = compile('search synth\n' + body + '\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            assert.match(unparse({ ...program, vars: [] }), /max: v\b/)
        }
    })
})

describe('math arguments in inline audio and MIDI controls of direct object returns', () => {
    const read = (text, field) => {
        const node = readAutomationProp(text)
        const call = node[field]
        assert.equal(call.type, 'Call')
        return [node.type, call.name, ...call.args.map(arg => {
            assert.equal(arg.type, 'Number')
            return arg.value
        })]
    }

    for (const [scope, body] of [
        ['direct', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
        ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it('preserves numeric arguments in ' + scope + ' returns', () => {
            for (const [field, expr] of [
                ['channel', 'audio(band: mid, channel: sin(v))'], ['channel', 'midi(channel: sin(v))'],
                ['channel', 'audio(band: mid, channel: pow(v, 2))'], ['channel', 'midi(channel: pow(v, 2))'],
                ['min', 'audio(band: mid, min: cos(v))'], ['max', 'audio(band: mid, max: pow(v, 2))'],
                ['min', 'midi(channel: 3, min: sin(v))'], ['max', 'midi(channel: 3, max: sin(v))'],
                ['max', 'midi(channel: 3, max: /* call */ pow(v, /* inner */ w) /* end */)']
            ]) {
                const src = 'search synth\nlet v = 0.4\nlet w = 2\n' + body.replace('RETURN', 'return {c: ' + expr + '}') + '\nrender(o0)'
                const compiled = compile(src)
                assert.deepEqual(compiled.diagnostics, [])
                const live = unparse(compiled)
                assert.deepEqual(read(live.replace('v = 0.4', 'v = 0'), field), read(src.replace('v = 0.4', 'v = 0'), field))
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
                assert.deepEqual(read(partial.replace('w = 2', 'w = 5'), field), read(src.replace('w = 2', 'w = 5'), field))
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(read(saved, field), read(src, field))
                if (expr.includes('/* call */')) {
                    for (const marker of ['/* call */', '/* inner */', '/* end */']) assert.equal(saved.split(marker).length, 2)
                }
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('keeps local names editable and requires per-argument agreement across part uses', () => {
        const local = compile('search synth\nlet v = 1\nif (true) { let v = 2\nreturn {c: audio(band: mid, min: cos(v))} }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const text = unparse({ ...local, vars: [] })
        assert.deepEqual(read(text.replace('v = 2', 'v = 3'), 'min'), ['Audio', 'cos', 3])
        const save = n => {
            const compiled = compile('search synth\nlet v = 1\nlet w = 2\n' +
                'part p { if (true) { return {c: midi(channel: 3, min: pow(v, w), max: cos(w))} } }\n' +
                'maybe(0) { use(p, _id: "first") }\nlet v = ' + n + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save(1), /min: pow\(1, 2\), max: cos\(2\)/)
        assert.match(save(3), /min: pow\(v, 2\), max: cos\(2\)/)
    })

    it('preserves source-free math next to an automation alias', () => {
        const compiled = compile('search synth\nlet v = 0.4\nlet m = midi(channel: 3)\nreturn {c: audio(band: mid, min: m, max: cos(v))}\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [], ast: undefined, plans: compiled.plans.map(plan => ({ ...plan, source: undefined })) })
        assert.deepEqual(read(saved, 'max'), ['Audio', 'cos', 0.4])
        assert.equal(readAutomationProp(saved).min.type, 'Midi')
        assert.equal(unparse(compile(saved)), saved)
    })

    it('leaves other controls, nested properties and unsupported math untouched', () => {
        for (const expr of ['audio(band: mid, min: sin(cos(v)))', 'midi(channel: 1, min: cos(x: v))',
            'audio(band: mid, max: pow(v))', 'audio(band: mid, max: foo(v))', 'midi(channel: 1, max: cos(m))',
            'audio(band: mid, min: sin(z))', 'midi(channel: 1, sensitivity: sin(z))',
            '{x: audio(band: mid, min: cos(v))}']) {
            const compiled = compile('search synth\nlet v = 1\nlet m = midi(channel: 2)\nlet z = 1 / 0\nreturn {c: ' + expr + '}\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            assert.equal(unparse({ ...compiled, vars: [] }).split('return ')[1], unparse(compiled).split('return ')[1])
        }
    })
})
