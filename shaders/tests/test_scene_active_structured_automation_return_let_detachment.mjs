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

describe('detached automation returns in active structured scene bodies', () => {
    const cases = [
        {
            name: 'audio(band: mid, channel: 2)',
            decl: 'let v = audio(band: mid, channel: 2)',
            editedDecl: 'let v = audio(band: high, channel: 3)',
            type: 'Audio',
            expectSaved: /return audio\(band: mid, channel: 2\)/,
            verifyOrig: value => {
                assert.equal(value.band?.name, 'mid')
                assert.equal(value.channel?.value, 2)
            },
            verifyEdited: value => {
                assert.equal(value.band?.name, 'high')
                assert.equal(value.channel?.value, 3)
            }
        },
        {
            name: 'osc(speed: 2)',
            decl: 'let v = osc(speed: 2)',
            editedDecl: 'let v = osc(speed: 4)',
            type: 'Oscillator',
            expectSaved: /return osc\(type: sine, speed: 2\)/,
            verifyOrig: value => {
                assert.equal(value.oscType?.name, 'sine')
                assert.equal(value.speed?.value, 2)
            },
            verifyEdited: value => {
                assert.equal(value.speed?.value, 4)
            }
        },
        {
            name: 'midi(channel: 2)',
            decl: 'let v = midi(channel: 2)',
            editedDecl: 'let v = midi(channel: 5)',
            type: 'Midi',
            expectSaved: /return midi\(channel: 2\)/,
            verifyOrig: value => {
                assert.equal(value.channel?.value, 2)
            },
            verifyEdited: value => {
                assert.equal(value.channel?.value, 5)
            }
        }
    ]

    for (const entry of cases) {
        it(`preserves detached ${entry.name} inside active maybe(1) blocks with comments`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(1) {',
                '  // keep before',
                '  return /* keep inline */ v',
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /return v\b/)
            const edited = program(live.replace(/^let v = .+$/m, entry.editedDecl))
            assert.equal(findReturn(edited)?.value?.type, entry.type)
            entry.verifyEdited(findReturn(edited).value)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /return v\b/)
            assert.equal(saved.split('// keep before').length, 2)
            assert.equal(saved.split('/* keep inline */').length, 2)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            entry.verifyOrig(findReturn(reopened).value)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached ${entry.name} inside active part bodies`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'part layer {',
                '  if (true) {',
                '    return v',
                '  }',
                '}',
                'use(layer)',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /return v\b/)
            const edited = program(live.replace(/^let v = .+$/m, entry.editedDecl))
            entry.verifyEdited(findReturn(edited).value)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /return v\b/)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            entry.verifyOrig(findReturn(reopened).value)
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves partial nested lets, local shadowing lets, and shared-part consensus', () => {
        // Partial detachment keeps visible nested default and enum lets editable
        const partialAudio = program([
            'search synth',
            'let b = audioBand.mid',
            'let mn = 0',
            'let v = audio(band: b, min: mn, channel: 2)',
            'maybe(1) { return v }',
            'render(o0)'
        ].join('\n'))
        const keepNestedAudio = unparse({ ...partialAudio, vars: partialAudio.vars.filter(x => x.name !== 'v') })
        assert.match(keepNestedAudio, /return audio\(band: b, min: mn, channel: 2\)/)
        const editedAudio = program(keepNestedAudio.replace('let mn = 0', 'let mn = 0.25'))
        assert.equal(findReturn(editedAudio)?.value?.min?.value, 0.25)
        assert.equal(unparse(program(keepNestedAudio)), keepNestedAudio)

        const partialOsc = program([
            'search synth',
            'let k = oscKind.tri',
            'let sp = 1',
            'let v = osc(type: k, speed: sp)',
            'maybe(1) { return v }',
            'render(o0)'
        ].join('\n'))
        const keepNestedOsc = unparse({ ...partialOsc, vars: partialOsc.vars.filter(x => x.name !== 'v') })
        assert.match(keepNestedOsc, /return osc\(type: k, speed: sp\)/)
        const editedOsc = program(keepNestedOsc.replace('let sp = 1', 'let sp = 3'))
        assert.equal(findReturn(editedOsc)?.value?.speed?.value, 3)
        assert.equal(unparse(program(keepNestedOsc)), keepNestedOsc)
        const fullyDetachedOsc = unparse({ ...partialOsc, vars: [] })
        assert.match(fullyDetachedOsc, /return osc\(type: tri\)/)
        assert.equal(unparse(program(fullyDetachedOsc)), fullyDetachedOsc)

        const partialMidi = program([
            'search synth',
            'let ch = 2',
            'let m = midiMode.velocity',
            'let mn = 0',
            'let v = midi(channel: ch, mode: m, min: mn)',
            'maybe(1) { return v }',
            'render(o0)'
        ].join('\n'))
        const keepNestedMidi = unparse({ ...partialMidi, vars: partialMidi.vars.filter(x => x.name !== 'v') })
        assert.match(keepNestedMidi, /return midi\(channel: ch, mode: m, min: mn\)/)
        const editedMidi = program(keepNestedMidi.replace('let mn = 0', 'let mn = 0.2'))
        assert.equal(findReturn(editedMidi)?.value?.min?.value, 0.2)
        assert.equal(unparse(program(keepNestedMidi)), keepNestedMidi)

        // Block-local let stays visible and editable while detached outer let recovers
        const localShadow = program([
            'search synth',
            'let v = audio(band: mid, channel: 2)',
            'maybe(1) {',
            '  if (false) { return v }',
            '  let v = osc(speed: 3)',
            '  return v',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSaved = unparse({ ...localShadow, vars: [] })
        assert.match(shadowSaved, /if \(false\) \{\s*return audio\(band: mid, channel: 2\)/)
        assert.match(shadowSaved, /let v = osc\(type: sine, speed: 3\)[\s\S]*return v/)
        assert.equal(unparse(program(shadowSaved)), shadowSaved)

        // Shared part: matching across uses recovers; conflicting keeps return v
        const matchingShared = program([
            'search synth',
            'let v = osc(speed: 2)',
            'part layer { if (true) { return v } }',
            'use(layer, _id: "a")',
            'let v = osc(speed: 2)',
            'use(layer, _id: "b")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...matchingShared, vars: [] })
        assert.match(matchSaved, /return osc\(type: sine, speed: 2\)/)
        assert.doesNotMatch(matchSaved, /return v\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)

        const conflictingShared = program([
            'search synth',
            'let v = osc(speed: 2)',
            'part layer { if (true) { return v } }',
            'use(layer, _id: "a")',
            'let v = osc(speed: 4)',
            'use(layer, _id: "b")',
            'render(o0)'
        ].join('\n'))
        const conflictSaved = unparse({ ...conflictingShared, vars: [] })
        assert.match(conflictSaved, /return v\b/)
    })
})
