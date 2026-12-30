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

describe('detached automation returns inside skipped maybe blocks', () => {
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
        it(`preserves detached ${entry.name} inside skipped maybe(0) blocks without taking skipped branches`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(0) {',
                '  // keep before',
                '  return /* keep inline */ v',
                '}',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const live = unparse(compiled)
            assert.match(live, /return v\b/)
            const edited = program(enable(live.replace(/^let v = .+$/m, entry.editedDecl)))
            assert.equal(findReturn(edited)?.value?.type, entry.type)
            entry.verifyEdited(findReturn(edited).value)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /return v\b/)
            assert.equal(saved.split('// keep before').length, 2)
            assert.equal(saved.split('/* keep inline */').length, 2)

            const reopened = program(saved)
            assert.deepEqual(reopened.plans[0].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            const enabled = program(enable(saved))
            assert.equal(findReturn(enabled)?.value?.type, entry.type)
            entry.verifyOrig(findReturn(enabled).value)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves partial nested lets, local shadowing lets, and shared-part consensus across skipped and live uses', () => {
        const enable = source => source.replace('maybe(0)', 'maybe(1)')

        // Partial detachment keeps visible nested lets editable on re-enable
        const partial = program([
            'search synth',
            'let ch = 2',
            'let mn = 0',
            'let v = audio(band: mid, min: mn, channel: ch)',
            'maybe(0) { return v }',
            'render(o0)'
        ].join('\n'))
        const partialSaved = unparse({ ...partial, vars: partial.vars.filter(x => x.name !== 'v') })
        assert.match(partialSaved, /return audio\(band: mid, min: mn, channel: ch\)/)
        assert.equal(unparse(program(partialSaved)), partialSaved)
        const edited = program(enable(partialSaved.replace('let ch = 2', 'let ch = 6')))
        assert.equal(findReturn(edited)?.value?.channel?.value, 6)

        // Block-local let inside skipped maybe(0) stays visible while detached outer let recovers
        const localShadow = program([
            'search synth',
            'let v = osc(speed: 2)',
            'maybe(0) {',
            '  if (false) { return v }',
            '  let v = midi(channel: 4)',
            '  return v',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSaved = unparse({ ...localShadow, vars: [] })
        assert.match(shadowSaved, /if \(false\) \{\s*return osc\(type: sine, speed: 2\)/)
        assert.match(shadowSaved, /let v = midi\(channel: 4\)[\s\S]*return v/)
        assert.deepEqual(program(shadowSaved).plans[0].then, [])
        assert.equal(unparse(program(shadowSaved)), shadowSaved)

        // Shared part across skipped and live uses: matching recovers, conflicting keeps return v
        const matchingShared = program([
            'search synth',
            'let v = midi(channel: 2)',
            'part layer { if (true) { return v } }',
            'maybe(0) { use(layer, _id: "skipped") }',
            'use(layer, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...matchingShared, vars: [] })
        assert.match(matchSaved, /return midi\(channel: 2\)/)
        assert.doesNotMatch(matchSaved, /return v\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)

        const conflictingShared = program([
            'search synth',
            'let v = midi(channel: 2)',
            'part layer { if (true) { return v } }',
            'maybe(0) { use(layer, _id: "skipped") }',
            'let v = midi(channel: 5)',
            'use(layer, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const conflictSaved = unparse({ ...conflictingShared, vars: [] })
        assert.match(conflictSaved, /return v\b/)
    })
})
