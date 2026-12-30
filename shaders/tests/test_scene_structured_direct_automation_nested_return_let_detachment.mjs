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

describe('detached nested automation controls in direct automation returns in structured scene bodies', () => {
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
        it(`preserves detached nested automation in active maybe(1) return ${entry.name} with comments`, () => {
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
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: [entry.varName] }), new RegExp(`\\b${entry.varName}\\b`))
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached nested automation in skipped maybe(0) return ${entry.name} without taking skipped branches`, () => {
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
            assert.match(live, new RegExp(`\\b${entry.varName}\\b`))
            const edited = program(enable(live.replace(new RegExp(`^let ${entry.varName} = .+$`, 'm'), entry.editedDecl)))
            entry.verifyEdited(findReturn(edited).value)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, new RegExp(`\\b${entry.varName}\\b`))
            assert.equal(saved.split('// skipped before').length, 2)
            assert.equal(saved.split('/* skipped inline */').length, 2)

            const reopened = program(saved)
            assert.deepEqual(reopened.plans[0].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            const enabled = program(enable(saved))
            assert.equal(findReturn(enabled)?.value?.type, entry.type)
            entry.verifyReopened(findReturn(enabled).value)

            assert.match(unparse(detached, {}, { visibleLets: [entry.varName] }), new RegExp(`\\b${entry.varName}\\b`))
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves part returns, partial visibility, inline nested controls, comments, local scope, and shared-use consensus', () => {
        // Active part body with inner argument comment
        const inPart = program([
            'search synth',
            'let m = midi(channel: 3)',
            'part p {',
            '  if (true) {',
            '    return osc(/* speed */ speed: m)',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const partSaved = unparse({ ...inPart, vars: [] })
        assert.equal(partSaved.split('/* speed */').length, 2)
        assert.match(partSaved, /speed: midi\(channel: 3, mode: velocity, min: 0, max: 1, sensitivity: 1\)/)
        assert.doesNotMatch(partSaved, /\bm\b/)
        assert.equal(findReturn(program(partSaved))?.value?.speed?.channel?.value, 3)
        assert.equal(unparse(program(partSaved)), partSaved)

        // Multi-level nesting with partial visibility in maybe(1)
        const multi = program([
            'search synth',
            'let a = audio(band: mid, channel: 2)',
            'let m = midi(channel: 3, min: a)',
            'maybe(1) { return osc(speed: m) }',
            'render(o0)'
        ].join('\n'))
        const keepInner = unparse({ ...multi, vars: multi.vars.filter(x => x.name === 'a') })
        assert.match(keepInner, /return osc\(type: sine, speed: midi\(channel: 3, min: a\)\)/)
        assert.equal(findReturn(program(keepInner.replace('channel: 2', 'channel: 6')))?.value?.speed?.min?.channel?.value, 6)
        const dropBoth = unparse({ ...multi, vars: [] })
        assert.match(dropBoth, /return osc\(type: sine, speed: midi\(channel: 3, min: audio\(band: mid, channel: 2\)\)\)/)
        assert.equal(unparse(program(dropBoth)), dropBoth)

        // Inline nested automation in active and skipped maybe blocks
        const inlineSkipped = program([
            'search synth',
            'let ch = 3',
            'let o = osc(type: tri, speed: 2)',
            'maybe(0) { return osc(speed: midi(/* ch */ channel: ch, min: o)) }',
            'render(o0)'
        ].join('\n'))
        const inlineSaved = unparse({ ...inlineSkipped, vars: [] })
        assert.equal(inlineSaved.split('/* ch */').length, 2)
        assert.match(inlineSaved, /channel: 3/)
        assert.match(inlineSaved, /min: osc\(type: tri, min: 0, max: 1, speed: 2, offset: 0, seed: 1\)/)
        assert.equal(unparse(program(inlineSaved)), inlineSaved)
        assert.equal(findReturn(program(inlineSaved.replace('maybe(0)', 'maybe(1)')))?.value?.speed?.min?.speed?.value, 2)

        // Local shadowing let stays visible while detached outer nested automation recovers
        const shadowed = program([
            'search synth',
            'let m = midi(channel: 3)',
            'maybe(1) {',
            '  if (false) { return osc(speed: m) }',
            '  let m = midi(channel: 7)',
            '  return osc(speed: m)',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSaved = unparse({ ...shadowed, vars: [] })
        assert.match(shadowSaved, /if \(false\) \{\s*return osc\(type: sine, speed: midi\(channel: 3\)\)/)
        assert.match(shadowSaved, /let m = midi\(channel: 7\)[\s\S]*return osc\(type: sine, speed: m\)/)
        assert.equal(unparse(program(shadowSaved)), shadowSaved)

        // Shared part across skipped and live uses: per-control consensus recovers matching and preserves conflicting
        const shared = program([
            'search synth',
            'let m = midi(channel: 3)',
            'let sp = 2',
            'part p { if (true) { return osc(min: m, speed: sp) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let m = midi(channel: 7)',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const sharedSaved = unparse({ ...shared, vars: [] })
        assert.match(sharedSaved, /return osc\(type: sine, min: m, speed: 2\)/)
        assert.doesNotMatch(sharedSaved, /\bsp\b/)

        const matchingShared = program([
            'search synth',
            'let m = midi(channel: 3)',
            'part p { if (true) { return osc(speed: m) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...matchingShared, vars: [] })
        assert.match(matchSaved, /return osc\(type: sine, speed: midi\(channel: 3\)\)/)
        assert.doesNotMatch(matchSaved, /\bm\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)
    })
})
