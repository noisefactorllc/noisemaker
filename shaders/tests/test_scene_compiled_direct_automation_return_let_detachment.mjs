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

describe('detached numeric controls in direct automation returns in compiled scene programs', () => {
    const cases = [
        {
            name: 'midi(channel: v)',
            expr: 'midi(channel: v)',
            type: 'Midi',
            field: 'channel',
            expectSaved: /return midi\(channel: 2\)/
        },
        {
            name: 'osc(speed: v)',
            expr: 'osc(speed: v)',
            type: 'Oscillator',
            field: 'speed',
            expectSaved: /return osc\(type: sine, speed: 2\)/
        },
        {
            name: 'audio(band: mid, channel: v)',
            expr: 'audio(band: mid, channel: v)',
            type: 'Audio',
            field: 'channel',
            expectSaved: /return audio\(band: mid, channel: 2\)/
        }
    ]

    for (const entry of cases) {
        it(`preserves detached numeric control in top-level return ${entry.name} with comments`, () => {
            const compiled = program([
                'search synth',
                'let v = 2',
                '// before return',
                `return /* inline */ ${entry.expr}`,
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace('let v = 2', 'let v = 5'))
            assert.equal(findReturn(edited)?.value?.type, entry.type)
            assert.equal(findReturn(edited)?.value?.[entry.field]?.value, 5)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)
            assert.equal(saved.split('// before return').length, 2)
            assert.equal(saved.split('/* inline */').length, 2)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            assert.equal(findReturn(reopened)?.value?.[entry.field]?.type, 'Number')
            assert.equal(findReturn(reopened)?.value?.[entry.field]?.value, 2)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached numeric control in compiled if (true) return ${entry.name}`, () => {
            const compiled = program([
                'search synth',
                'let v = 2',
                'if (true) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace('let v = 2', 'let v = 6'))
            assert.equal(findReturn(edited)?.value?.[entry.field]?.value, 6)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            assert.equal(findReturn(reopened)?.value?.[entry.field]?.value, 2)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves partial controls, inner comments, local scope isolation, and excludes structured bodies', () => {
        // Partial detachment: detached channel resolves while visible default min stays editable
        const partial = program([
            'search synth',
            'let ch = 2',
            'let mn = 0',
            'return midi(channel: ch, min: mn)',
            'render(o0)'
        ].join('\n'))
        const partialSaved = unparse({ ...partial, vars: partial.vars.filter(x => x.name === 'mn') })
        assert.match(partialSaved, /return midi\(channel: 2, min: mn\)/)
        assert.doesNotMatch(partialSaved, /\bch\b/)
        const partialEdited = program(partialSaved.replace('let mn = 0', 'let mn = 0.25'))
        assert.equal(findReturn(partialEdited)?.value?.channel?.value, 2)
        assert.equal(findReturn(partialEdited)?.value?.min?.value, 0.25)
        assert.equal(unparse(program(partialSaved)), partialSaved)

        // All oscillator numeric controls detached together
        const oscAll = program([
            'search synth',
            'let lo = 0.2',
            'let hi = 0.8',
            'let sp = 2',
            'let off = 0.5',
            'let sd = 7',
            'return osc(type: noise1d, min: lo, max: hi, speed: sp, offset: off, seed: sd)',
            'render(o0)'
        ].join('\n'))
        const oscSaved = unparse({ ...oscAll, vars: [] })
        assert.match(oscSaved, /return osc\(type: noise1d, min: 0\.2, max: 0\.8, speed: 2, offset: 0\.5, seed: 7\)/)
        const oscReopened = program(oscSaved)
        assert.equal(findReturn(oscReopened)?.value?.min?.value, 0.2)
        assert.equal(findReturn(oscReopened)?.value?.max?.value, 0.8)
        assert.equal(findReturn(oscReopened)?.value?.speed?.value, 2)
        assert.equal(findReturn(oscReopened)?.value?.offset?.value, 0.5)
        assert.equal(findReturn(oscReopened)?.value?.seed?.value, 7)
        assert.equal(unparse(oscReopened), oscSaved)

        // Inner argument comment survives detachment
        const innerComment = program([
            'search synth',
            'let v = 2',
            'return midi(/* ch */ channel: v)',
            'render(o0)'
        ].join('\n'))
        const innerSaved = unparse({ ...innerComment, vars: [] })
        assert.equal(innerSaved.split('/* ch */').length, 2)
        assert.match(innerSaved, /channel: 2/)
        assert.doesNotMatch(innerSaved, /\bv\b/)
        assert.equal(findReturn(program(innerSaved))?.value?.channel?.value, 2)
        assert.equal(unparse(program(innerSaved)), innerSaved)

        // Local shadowing let stays visible in its own arm without leaking to sibling else arm
        const scoped = program([
            'search synth',
            'let v = 2',
            'if (true) {',
            '  if (false) {',
            '    return midi(channel: v)',
            '  }',
            '  let v = 4',
            '  return midi(channel: v)',
            '} else {',
            '  return audio(band: mid, channel: v)',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedSaved = unparse({ ...scoped, vars: [] })
        const scopedReopened = program(scopedSaved)
        assert.equal(scopedReopened.plans[0].then[0].then[0].value.channel.value, 2)
        assert.equal(scopedReopened.plans[0].then[2].value.channel.value, 4)
        assert.equal(scopedReopened.plans[0].else[0].value.channel.value, 2)
        assert.match(scopedSaved, /let v = 4[\s\S]*return midi\(channel: v\)[\s\S]*else \{[\s\S]*return audio\(band: mid, channel: 2\)/)
        assert.equal(unparse(scopedReopened), scopedSaved)

        // Structured bodies remain excluded from this compiled-only change
        const structured = program([
            'search synth',
            'let v = 2',
            'maybe(1) { return midi(channel: v) }',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...structured, vars: [] }), /return midi\(channel: v\)/)
    })
})
