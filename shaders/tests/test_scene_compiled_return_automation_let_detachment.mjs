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

describe('detached automation returns in compiled scene programs', () => {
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
        it(`preserves detached top-level ${entry.name} returns with comments`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                '// before return',
                'return /* inline */ v',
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
            assert.equal(saved.split('// before return').length, 2)
            assert.equal(saved.split('/* inline */').length, 2)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            entry.verifyOrig(findReturn(reopened).value)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached ${entry.name} returns inside compiled if/elif/else branches`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'if (true) {',
                '  return v',
                '}',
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
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves partial nested lets, local scope isolation, bare returns, and source-less Return plans', () => {
        // Partial detachment keeps visible nested default and enum lets editable
        const partial = program([
            'search synth',
            'let k = oscKind.tri',
            'let sp = 1',
            'let v = osc(type: k, speed: sp)',
            'if (true) {',
            '  return v',
            '}',
            'render(o0)'
        ].join('\n'))
        const keepNested = unparse({ ...partial, vars: partial.vars.filter(x => x.name !== 'v') })
        assert.match(keepNested, /return osc\(type: k, speed: sp\)/)
        const edited = program(keepNested.replace('let sp = 1', 'let sp = 3'))
        assert.equal(findReturn(edited)?.value?.speed?.value, 3)
        assert.equal(unparse(program(keepNested)), keepNested)

        // Block-local let stays visible in its own arm without leaking to sibling else arm
        const scoped = program([
            'search synth',
            'let v = audio(band: mid, channel: 2)',
            'if (true) {',
            '  if (false) {',
            '    return v',
            '  }',
            '  let v = midi(channel: 4)',
            '  return v',
            '} else {',
            '  return v',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedSaved = unparse({ ...scoped, vars: [] })
        const scopedReopened = program(scopedSaved)
        assert.equal(scopedReopened.plans[0].then[0].then[0].value.type, 'Audio')
        assert.equal(scopedReopened.plans[0].then[2].value.type, 'Midi')
        assert.equal(scopedReopened.plans[0].then[2].value.channel.value, 4)
        assert.equal(scopedReopened.plans[0].else[0].value.type, 'Audio')
        assert.match(scopedSaved, /let v = midi\(channel: 4\)[\s\S]*return v[\s\S]*else \{[\s\S]*return audio\(band: mid, channel: 2\)/)
        assert.equal(unparse(scopedReopened), scopedSaved)

        // Source-less compiled Return plan with detached _varRef recovers automation expression
        const base = program('search synth\nlet v = midi(channel: 2)\nreturn v\nrender(o0)')
        const sourceless = {
            ...base,
            vars: [],
            plans: [{ type: 'Return', value: base.plans[0].value }]
        }
        const sourcelessSaved = unparse(sourceless)
        assert.match(sourcelessSaved, /return midi\(channel: 2\)/)
        assert.equal(findReturn(program(sourcelessSaved))?.value?.type, 'Midi')
    })
})
