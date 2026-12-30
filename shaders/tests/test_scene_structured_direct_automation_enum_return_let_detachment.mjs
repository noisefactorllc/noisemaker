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

describe('detached enum controls in direct automation returns in structured scene bodies', () => {
    const cases = [
        {
            name: 'audio(band: v, channel: 2)',
            decl: 'let v = audioBand.mid',
            editedDecl: 'let v = audioBand.high',
            expr: 'audio(band: v, channel: 2)',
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
            name: 'osc(type: v, speed: 2)',
            decl: 'let v = oscKind.tri',
            editedDecl: 'let v = oscKind.saw',
            expr: 'osc(type: v, speed: 2)',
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
            name: 'midi(channel: 2, mode: v) with midiMode.cc',
            decl: 'let v = midiMode.cc',
            editedDecl: 'let v = midiMode.noteChange',
            expr: 'midi(channel: 2, mode: v)',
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
            name: 'midi(channel: 2, mode: v) with midiMode.note',
            decl: 'let v = midiMode.note',
            editedDecl: 'let v = midiMode.cc',
            expr: 'midi(channel: 2, mode: v)',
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
            name: 'midi(zone: v) with midiZone.upper',
            decl: 'let v = midiZone.upper',
            editedDecl: 'let v = midiZone.lower',
            expr: 'midi(zone: v)',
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
        it(`preserves detached enum control in active maybe(1) return ${entry.name} with comments`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(1) {',
                '  // before return',
                `  return /* inline */ ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace(entry.decl, entry.editedDecl))
            entry.verifyEdited(findReturn(edited).value)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)
            assert.equal(saved.split('// before return').length, 2)
            assert.equal(saved.split('/* inline */').length, 2)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            entry.verifyReopened(findReturn(reopened).value)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached enum control in skipped maybe(0) return ${entry.name} without taking skipped branches`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(0) {',
                '  // skipped before',
                `  return /* skipped inline */ ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(enable(live.replace(entry.decl, entry.editedDecl)))
            entry.verifyEdited(findReturn(edited).value)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)
            assert.equal(saved.split('// skipped before').length, 2)
            assert.equal(saved.split('/* skipped inline */').length, 2)

            const reopened = program(saved)
            assert.deepEqual(reopened.plans[0].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            const enabled = program(enable(saved))
            assert.equal(findReturn(enabled)?.value?.type, entry.type)
            entry.verifyReopened(findReturn(enabled).value)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves part returns, default visible enum lets, inner comments, local scope, and shared-use consensus', () => {
        // Active part body with inner argument comment
        const inPart = program([
            'search synth',
            'let b = audioBand.mid',
            'part p {',
            '  if (true) {',
            '    return audio(/* band */ band: b, channel: 2)',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const partSaved = unparse({ ...inPart, vars: [] })
        assert.equal(partSaved.split('/* band */').length, 2)
        assert.match(partSaved, /band: mid/)
        assert.doesNotMatch(partSaved, /\bb\b/)
        assert.equal(findReturn(program(partSaved))?.value?.band?.name, 'mid')
        assert.equal(unparse(program(partSaved)), partSaved)

        // Default visible midiMode.velocity stays editable when kept, omits when detached
        const vel = program([
            'search synth',
            'let ch = 2',
            'let m = midiMode.velocity',
            'maybe(1) { return midi(channel: ch, mode: m) }',
            'render(o0)'
        ].join('\n'))
        const keepMode = unparse({ ...vel, vars: vel.vars.filter(x => x.name === 'm') })
        assert.match(keepMode, /return midi\(channel: 2, mode: m\)/)
        assert.equal(findReturn(program(keepMode.replace('midiMode.velocity', 'midiMode.cc')))?.value?.mode?.value, 5)
        const dropAll = unparse({ ...vel, vars: [] })
        assert.match(dropAll, /return midi\(channel: 2\)/)
        assert.equal(unparse(program(dropAll)), dropAll)

        // Local shadowing let stays visible while detached outer enum recovers
        const shadowed = program([
            'search synth',
            'let k = oscKind.tri',
            'maybe(1) {',
            '  if (false) { return osc(type: k, speed: 2) }',
            '  let k = oscKind.saw',
            '  return osc(type: k, speed: 2)',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSaved = unparse({ ...shadowed, vars: [] })
        assert.match(shadowSaved, /if \(false\) \{\s*return osc\(type: tri, speed: 2\)/)
        assert.match(shadowSaved, /let k = oscKind\.saw[\s\S]*return osc\(type: k, speed: 2\)/)
        assert.equal(unparse(program(shadowSaved)), shadowSaved)

        // Shared part across skipped and live uses: per-control consensus recovers matching and preserves conflicting
        const shared = program([
            'search synth',
            'let k = oscKind.tri',
            'let sp = 2',
            'part p { if (true) { return osc(type: k, speed: sp) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let k = oscKind.saw',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const sharedSaved = unparse({ ...shared, vars: [] })
        assert.match(sharedSaved, /return osc\(type: k, speed: 2\)/)
        assert.doesNotMatch(sharedSaved, /\bsp\b/)

        const matchingShared = program([
            'search synth',
            'let z = midiZone.upper',
            'part p { if (true) { return midi(zone: z) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...matchingShared, vars: [] })
        assert.match(matchSaved, /return midi\(zone: upper\)/)
        assert.doesNotMatch(matchSaved, /\bz\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)
    })
})
