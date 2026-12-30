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

describe('detached nested automation controls in direct automation returns in compiled scene programs', () => {
    const cases = [
        {
            name: 'osc(speed: m) with midi(channel: 3)',
            varName: 'm',
            decl: 'let m = midi(channel: 3)',
            editedDecl: 'let m = midi(channel: 7)',
            expr: 'osc(speed: m)',
            type: 'Oscillator',
            expectSaved: /return osc\(type: sine, speed: midi\(channel: 3\)\)/,
            verifyReopened: val => {
                assert.equal(val.speed?.type, 'Midi')
                assert.equal(val.speed?.channel?.value, 3)
            },
            verifyEdited: val => {
                assert.equal(val.speed?.type, 'Midi')
                assert.equal(val.speed?.channel?.value, 7)
            }
        },
        {
            name: 'midi(channel: 1, min: o) with osc(type: tri, speed: 2)',
            varName: 'o',
            decl: 'let o = osc(type: tri, speed: 2)',
            editedDecl: 'let o = osc(type: saw, speed: 4)',
            expr: 'midi(channel: 1, min: o)',
            type: 'Midi',
            expectSaved: /return midi\(channel: 1, min: osc\(type: tri, speed: 2\)\)/,
            verifyReopened: val => {
                assert.equal(val.min?.type, 'Oscillator')
                assert.equal(val.min?.oscType?.name, 'tri')
                assert.equal(val.min?.speed?.value, 2)
            },
            verifyEdited: val => {
                assert.equal(val.min?.type, 'Oscillator')
                assert.equal(val.min?.oscType?.name, 'saw')
                assert.equal(val.min?.speed?.value, 4)
            }
        },
        {
            name: 'audio(band: mid, min: o) with osc(type: sine, speed: 2)',
            varName: 'o',
            decl: 'let o = osc(type: sine, speed: 2)',
            editedDecl: 'let o = osc(type: tri, speed: 5)',
            expr: 'audio(band: mid, min: o)',
            type: 'Audio',
            expectSaved: /return audio\(band: mid, min: osc\(type: sine, speed: 2\)\)/,
            verifyReopened: val => {
                assert.equal(val.min?.type, 'Oscillator')
                assert.equal(val.min?.oscType?.name, 'sine')
                assert.equal(val.min?.speed?.value, 2)
            },
            verifyEdited: val => {
                assert.equal(val.min?.type, 'Oscillator')
                assert.equal(val.min?.oscType?.name, 'tri')
                assert.equal(val.min?.speed?.value, 5)
            }
        },
        {
            name: 'osc(type: saw, speed: a) with audio(band: low, channel: 2)',
            varName: 'a',
            decl: 'let a = audio(band: low, channel: 2)',
            editedDecl: 'let a = audio(band: high, channel: 4)',
            expr: 'osc(type: saw, speed: a)',
            type: 'Oscillator',
            expectSaved: /return osc\(type: saw, speed: audio\(band: low, channel: 2\)\)/,
            verifyReopened: val => {
                assert.equal(val.speed?.type, 'Audio')
                assert.equal(val.speed?.band?.name, 'low')
                assert.equal(val.speed?.channel?.value, 2)
            },
            verifyEdited: val => {
                assert.equal(val.speed?.type, 'Audio')
                assert.equal(val.speed?.band?.name, 'high')
                assert.equal(val.speed?.channel?.value, 4)
            }
        },
        {
            name: 'midi(channel: 2, max: a) with audio(band: high, channel: 3)',
            varName: 'a',
            decl: 'let a = audio(band: high, channel: 3)',
            editedDecl: 'let a = audio(band: mid, channel: 5)',
            expr: 'midi(channel: 2, max: a)',
            type: 'Midi',
            expectSaved: /return midi\(channel: 2, max: audio\(band: high, channel: 3\)\)/,
            verifyReopened: val => {
                assert.equal(val.max?.type, 'Audio')
                assert.equal(val.max?.band?.name, 'high')
                assert.equal(val.max?.channel?.value, 3)
            },
            verifyEdited: val => {
                assert.equal(val.max?.type, 'Audio')
                assert.equal(val.max?.band?.name, 'mid')
                assert.equal(val.max?.channel?.value, 5)
            }
        },
        {
            name: 'audio(band: low, max: m) with midi(zone: upper, mode: midiMode.cc)',
            varName: 'm',
            decl: 'let m = midi(zone: upper, mode: midiMode.cc)',
            editedDecl: 'let m = midi(zone: lower, mode: noteChange)',
            expr: 'audio(band: low, max: m)',
            type: 'Audio',
            expectSaved: /return audio\(band: low, max: midi\(mode: cc, zone: upper\)\)/,
            verifyReopened: val => {
                assert.equal(val.max?.type, 'Midi')
                assert.equal(val.max?.mode?.name, 'cc')
                assert.equal(val.max?.zone?.name, 'upper')
            },
            verifyEdited: val => {
                assert.equal(val.max?.type, 'Midi')
                assert.equal(val.max?.mode?.name, 'noteChange')
                assert.equal(val.max?.zone?.name, 'lower')
            }
        }
    ]

    for (const entry of cases) {
        it(`preserves detached nested automation in top-level return ${entry.name} with comments`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                '// before return',
                `return /* inline */ ${entry.expr}`,
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, new RegExp(`\\b${entry.varName}\\b`))
            const edited = program(live.replace(new RegExp(`^let ${entry.varName} = .+$`, 'm'), entry.editedDecl))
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

        it(`preserves detached nested automation in compiled if (true) return ${entry.name}`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'if (true) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, new RegExp(`\\b${entry.varName}\\b`))
            const edited = program(live.replace(new RegExp(`^let ${entry.varName} = .+$`, 'm'), entry.editedDecl))
            entry.verifyEdited(findReturn(edited).value)

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, new RegExp(`\\b${entry.varName}\\b`))

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            entry.verifyReopened(findReturn(reopened).value)
            assert.equal(unparse(reopened), saved)
        })
    }

    it('preserves multi-level nesting, partial visibility, inline nested controls, comments, scope, and excludes structured bodies', () => {
        // Multi-level nesting: keep inner visible or detach all
        const multi = program([
            'search synth',
            'let a = audio(band: mid, channel: 2)',
            'let m = midi(channel: 3, min: a)',
            'return osc(speed: m)',
            'render(o0)'
        ].join('\n'))
        const keepInner = unparse({ ...multi, vars: multi.vars.filter(x => x.name === 'a') })
        assert.match(keepInner, /return osc\(type: sine, speed: midi\(channel: 3, min: a\)\)/)
        assert.equal(findReturn(program(keepInner.replace('channel: 2', 'channel: 6')))?.value?.speed?.min?.channel?.value, 6)
        const dropBoth = unparse({ ...multi, vars: [] })
        assert.match(dropBoth, /return osc\(type: sine, speed: midi\(channel: 3, min: audio\(band: mid, channel: 2\)\)\)/)
        assert.equal(unparse(program(dropBoth)), dropBoth)

        // Nested automation referencing a visible vs detached inner numeric/default enum let
        const innerLet = program([
            'search synth',
            'let ch = 3',
            'let md = midiMode.velocity',
            'let m = midi(channel: ch, mode: md)',
            'return osc(speed: m)',
            'render(o0)'
        ].join('\n'))
        const keepInnerLets = unparse({ ...innerLet, vars: innerLet.vars.filter(x => x.name !== 'm') })
        assert.match(keepInnerLets, /return osc\(type: sine, speed: midi\(channel: ch, mode: md\)\)/)
        const dropAll = unparse({ ...innerLet, vars: [] })
        assert.match(dropAll, /return osc\(type: sine, speed: midi\(channel: 3\)\)/)
        assert.equal(unparse(program(dropAll)), dropAll)

        // Inline nested automation with inner detached numeric, enum, and nested automation controls
        const inlineNested = program([
            'search synth',
            'let ch = 3',
            'let md = midiMode.cc',
            'let o = osc(type: tri, speed: 2)',
            'return osc(speed: midi(/* ch */ channel: ch, mode: md, min: o))',
            'render(o0)'
        ].join('\n'))
        const inlineSaved = unparse({ ...inlineNested, vars: [] })
        assert.equal(inlineSaved.split('/* ch */').length, 2)
        assert.match(inlineSaved, /channel: 3/)
        assert.match(inlineSaved, /mode: cc/)
        assert.match(inlineSaved, /min: osc\(type: tri, min: 0, max: 1, speed: 2, offset: 0, seed: 1\)/)
        const inlineReopened = program(inlineSaved)
        assert.equal(findReturn(inlineReopened)?.value?.speed?.min?.speed?.value, 2)
        assert.equal(unparse(inlineReopened), inlineSaved)

        // Inner argument comment directly before detached nested automation control
        const innerComment = program([
            'search synth',
            'let m = midi(channel: 3)',
            'return osc(/* speed */ speed: m)',
            'render(o0)'
        ].join('\n'))
        const innerCommentSaved = unparse({ ...innerComment, vars: [] })
        assert.equal(innerCommentSaved.split('/* speed */').length, 2)
        assert.match(innerCommentSaved, /speed: midi\(channel: 3, mode: velocity, min: 0, max: 1, sensitivity: 1\)/)
        assert.doesNotMatch(innerCommentSaved, /\bm\b/)
        assert.equal(findReturn(program(innerCommentSaved))?.value?.speed?.channel?.value, 3)
        assert.equal(unparse(program(innerCommentSaved)), innerCommentSaved)

        // Local shadowing let stays visible while outer branch recovers detached nested automation
        const scoped = program([
            'search synth',
            'let m = midi(channel: 3)',
            'if (true) {',
            '  let m = midi(channel: 7)',
            '  return osc(speed: m)',
            '} else {',
            '  return osc(speed: m)',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedSaved = unparse({ ...scoped, vars: [] })
        const scopedReopened = program(scopedSaved)
        assert.equal(scopedReopened.plans[0].then[1].value.speed.channel.value, 7)
        assert.equal(scopedReopened.plans[0].else[0].value.speed.channel.value, 3)
        assert.match(scopedSaved, /let m = midi\(channel: 7\)[\s\S]*return osc\(type: sine, speed: m\)[\s\S]*else \{[\s\S]*return osc\(type: sine, speed: midi\(channel: 3\)\)/)
        assert.equal(unparse(scopedReopened), scopedSaved)

        // No-source compiled return also recovers detached nested automation
        const noSource = program([
            'search synth',
            'let m = midi(channel: 3)',
            'return osc(speed: m)',
            'render(o0)'
        ].join('\n'))
        const stripped = {
            ...noSource,
            vars: [],
            plans: noSource.plans.map(p => ({ ...p, source: undefined }))
        }
        const strippedSaved = unparse(stripped)
        assert.match(strippedSaved, /return osc\(type: sine, speed: midi\(channel: 3\)\)/)
        assert.equal(findReturn(program(strippedSaved))?.value?.speed?.channel?.value, 3)

        // Structured bodies remain excluded from this compiled-only change
        const structured = program([
            'search synth',
            'let m = midi(channel: 3)',
            'maybe(1) { return osc(speed: m) }',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...structured, vars: [] }), /return osc\(type: sine, speed: m\)/)
    })
})
