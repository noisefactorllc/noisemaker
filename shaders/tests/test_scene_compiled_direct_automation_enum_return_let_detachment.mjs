import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function program(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    return compiled
}

function findReturn(compiled) {
    const visit = (plans) => {
        for (const plan of plans || []) {
            if (plan?.type === 'Return') return plan
            if (plan?.type === 'Branch') {
                const inThen = visit(plan.then)
                if (inThen) return inThen
                for (const branch of plan.elif || []) {
                    const inElif = visit(branch.then)
                    if (inElif) return inElif
                }
                const inElse = visit(plan.else)
                if (inElse) return inElse
            }
        }
        return null
    }
    return visit(compiled.plans)
}

describe('detached enum controls in direct automation returns in compiled scene programs', () => {
    const cases = [
        {
            name: 'audio(band: b, channel: 2)',
            varName: 'b',
            decl: 'let b = audioBand.mid',
            editedDecl: 'let b = audioBand.high',
            expr: 'audio(band: b, channel: 2)',
            type: 'Audio',
            expectSaved: /return audio\(band: mid, channel: 2\)/,
            verifyReopened: val => {
                assert.equal(val.band?.type, 'Ident')
                assert.equal(val.band?.name, 'mid')
            },
            verifyEdited: val => {
                assert.equal(val.band?.value, 2)
            }
        },
        {
            name: 'osc(type: k, speed: 2)',
            varName: 'k',
            decl: 'let k = oscKind.tri',
            editedDecl: 'let k = oscKind.saw',
            expr: 'osc(type: k, speed: 2)',
            type: 'Oscillator',
            expectSaved: /return osc\(type: tri, speed: 2\)/,
            verifyReopened: val => {
                assert.equal(val.oscType?.type, 'Ident')
                assert.equal(val.oscType?.name, 'tri')
            },
            verifyEdited: val => {
                assert.equal(val.oscType?.value, 2)
            }
        },
        {
            name: 'midi(channel: 2, mode: m) with midiMode.cc',
            varName: 'm',
            decl: 'let m = midiMode.cc',
            editedDecl: 'let m = midiMode.noteChange',
            expr: 'midi(channel: 2, mode: m)',
            type: 'Midi',
            expectSaved: /return midi\(channel: 2, mode: cc\)/,
            verifyReopened: val => {
                assert.equal(val.mode?.type, 'Ident')
                assert.equal(val.mode?.name, 'cc')
            },
            verifyEdited: val => {
                assert.equal(val.mode?.value, 0)
            }
        },
        {
            name: 'midi(channel: 2, mode: m) with midiMode.note',
            varName: 'm',
            decl: 'let m = midiMode.note',
            editedDecl: 'let m = midiMode.cc',
            expr: 'midi(channel: 2, mode: m)',
            type: 'Midi',
            expectSaved: /return midi\(channel: 2, mode: midiMode\.note\)/,
            verifyReopened: val => {
                assert.equal(val.mode?.type, 'Member')
                assert.deepEqual(val.mode?.path, ['midiMode', 'note'])
            },
            verifyEdited: val => {
                assert.equal(val.mode?.value, 5)
            }
        },
        {
            name: 'midi(zone: z) with midiZone.upper',
            varName: 'z',
            decl: 'let z = midiZone.upper',
            editedDecl: 'let z = midiZone.lower',
            expr: 'midi(zone: z)',
            type: 'Midi',
            expectSaved: /return midi\(zone: upper\)/,
            verifyReopened: val => {
                assert.equal(val.zone?.type, 'Ident')
                assert.equal(val.zone?.name, 'upper')
            },
            verifyEdited: val => {
                assert.equal(val.zone?.value, 0)
            }
        }
    ]

    for (const entry of cases) {
        it(`preserves detached enum control in top-level return ${entry.name} with comments`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                '// before return',
                `return /* inline */ ${entry.expr}`,
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, new RegExp(`\\b${entry.varName}\\b`))
            const edited = program(live.replace(entry.decl, entry.editedDecl))
            assert.equal(findReturn(edited)?.value?.type, entry.type)
            entry.verifyEdited(findReturn(edited).value)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, new RegExp(`\\b${entry.varName}\\b`))
            assert.equal(saved.split('// before return').length, 2)
            assert.equal(saved.split('/* inline */').length, 2)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            entry.verifyReopened(findReturn(reopened).value)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: [entry.varName] }), new RegExp(`\\b${entry.varName}\\b`))
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached enum control in compiled if (true) return ${entry.name}`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'if (true) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, new RegExp(`\\b${entry.varName}\\b`))

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            entry.verifyReopened(findReturn(reopened).value)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)
        })
    }

    it('preserves default visible enum lets, mixed numeric/enum detachment, inner comments, scope, and excludes structured bodies', () => {
        // Default midiMode.velocity omits on detachment but stays visible/editable when kept
        const vel = program([
            'search synth',
            'let ch = 2',
            'let m = midiMode.velocity',
            'return midi(channel: ch, mode: m)',
            'render(o0)'
        ].join('\n'))
        const keepMode = unparse({ ...vel, vars: vel.vars.filter(x => x.name === 'm') })
        assert.match(keepMode, /return midi\(channel: 2, mode: m\)/)
        assert.equal(findReturn(program(keepMode.replace('midiMode.velocity', 'midiMode.cc')))?.value?.mode?.value, 5)
        const dropAll = unparse({ ...vel, vars: [] })
        assert.match(dropAll, /return midi\(channel: 2\)/)
        assert.doesNotMatch(dropAll, /\b(ch|m)\b/)
        assert.equal(unparse(program(dropAll)), dropAll)

        // Inner argument comment survives enum detachment
        const inner = program([
            'search synth',
            'let b = audioBand.mid',
            'return audio(/* band */ band: b, channel: 2)',
            'render(o0)'
        ].join('\n'))
        const innerSaved = unparse({ ...inner, vars: [] })
        assert.equal(innerSaved.split('/* band */').length, 2)
        assert.match(innerSaved, /band: mid/)
        assert.doesNotMatch(innerSaved, /\bb\b/)
        assert.equal(findReturn(program(innerSaved))?.value?.band?.name, 'mid')
        assert.equal(unparse(program(innerSaved)), innerSaved)

        // Local shadowing let stays visible in its arm without leaking to else arm
        const scoped = program([
            'search synth',
            'let k = oscKind.tri',
            'if (true) {',
            '  if (false) {',
            '    return osc(type: k, speed: 2)',
            '  }',
            '  let k = oscKind.saw',
            '  return osc(type: k, speed: 2)',
            '} else {',
            '  return osc(type: k, speed: 2)',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedSaved = unparse({ ...scoped, vars: [] })
        const scopedReopened = program(scopedSaved)
        assert.equal(scopedReopened.plans[0].then[0].then[0].value.oscType.name, 'tri')
        assert.equal(scopedReopened.plans[0].then[2].value.oscType.value, 2)
        assert.equal(scopedReopened.plans[0].else[0].value.oscType.name, 'tri')
        assert.match(scopedSaved, /let k = oscKind\.saw[\s\S]*return osc\(type: k, speed: 2\)[\s\S]*else \{[\s\S]*return osc\(type: tri, speed: 2\)/)
        assert.equal(unparse(scopedReopened), scopedSaved)

        // Structured bodies remain excluded from this compiled-only change
        const structured = program([
            'search synth',
            'let b = audioBand.mid',
            'maybe(1) { return audio(band: b, channel: 2) }',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...structured, vars: [] }), /return audio\(band: b, channel: 2\)/)
    })
})
