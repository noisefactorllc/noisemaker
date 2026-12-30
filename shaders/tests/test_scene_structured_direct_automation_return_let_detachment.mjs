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

describe('detached numeric controls in direct automation returns in structured scene bodies', () => {
    const cases = [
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
        },
        {
            name: 'midi(channel: v)',
            expr: 'midi(channel: v)',
            type: 'Midi',
            field: 'channel',
            expectSaved: /return midi\(channel: 2\)/
        }
    ]

    for (const entry of cases) {
        it(`preserves detached numeric control in active maybe(1) return ${entry.name} with comments`, () => {
            const compiled = program([
                'search synth',
                'let v = 2',
                'maybe(1) {',
                '  // before return',
                `  return /* inline */ ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace('let v = 2', 'let v = 5'))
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
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached numeric control in skipped maybe(0) return ${entry.name} without taking skipped branches`, () => {
            const compiled = program([
                'search synth',
                'let v = 2',
                'maybe(0) {',
                '  // skipped before',
                `  return /* skipped inline */ ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(enable(live.replace('let v = 2', 'let v = 6')))
            assert.equal(findReturn(edited)?.value?.[entry.field]?.value, 6)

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
            assert.equal(findReturn(enabled)?.value?.[entry.field]?.value, 2)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves part returns, partial controls, inner comments, local scope, and shared-use consensus', () => {
        // Active part body with inner argument comment
        const inPart = program([
            'search synth',
            'let v = 2',
            'part p {',
            '  if (true) {',
            '    return midi(/* ch */ channel: v)',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const partSaved = unparse({ ...inPart, vars: [] })
        assert.equal(partSaved.split('/* ch */').length, 2)
        assert.match(partSaved, /channel: 2/)
        assert.doesNotMatch(partSaved, /\bv\b/)
        assert.equal(findReturn(program(partSaved))?.value?.channel?.value, 2)
        assert.equal(unparse(program(partSaved)), partSaved)

        // Partial controls: detached channel resolves while visible default min stays editable
        const partial = program([
            'search synth',
            'let ch = 2',
            'let mn = 0',
            'maybe(1) { return midi(channel: ch, min: mn) }',
            'render(o0)'
        ].join('\n'))
        const partialSaved = unparse({ ...partial, vars: partial.vars.filter(x => x.name === 'mn') })
        assert.match(partialSaved, /return midi\(channel: 2, min: mn\)/)
        assert.doesNotMatch(partialSaved, /\bch\b/)
        const partialEdited = program(partialSaved.replace('let mn = 0', 'let mn = 0.25'))
        assert.equal(findReturn(partialEdited)?.value?.channel?.value, 2)
        assert.equal(findReturn(partialEdited)?.value?.min?.value, 0.25)
        assert.equal(unparse(program(partialSaved)), partialSaved)

        // Block-local shadowing let stays visible while detached outer control recovers
        const shadowed = program([
            'search synth',
            'let v = 2',
            'maybe(1) {',
            '  if (false) { return osc(speed: v) }',
            '  let v = 4',
            '  return osc(speed: v)',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSaved = unparse({ ...shadowed, vars: [] })
        assert.match(shadowSaved, /if \(false\) \{\s*return osc\(type: sine, speed: 2\)/)
        assert.match(shadowSaved, /let v = 4[\s\S]*return osc\(type: sine, speed: v\)/)
        assert.equal(unparse(program(shadowSaved)), shadowSaved)

        // Shared part across skipped and live uses: per-control consensus recovers matching and preserves conflicting
        const shared = program([
            'search synth',
            'let sp = 2',
            'let off = 0.25',
            'part p { if (true) { return osc(speed: sp, offset: off) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let off = 0.75',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const sharedSaved = unparse({ ...shared, vars: [] })
        assert.match(sharedSaved, /return osc\(type: sine, speed: 2, offset: off\)/)
        assert.doesNotMatch(sharedSaved, /\bsp\b/)

        const matchingShared = program([
            'search synth',
            'let v = 2',
            'part p { if (true) { return audio(band: mid, channel: v) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...matchingShared, vars: [] })
        assert.match(matchSaved, /return audio\(band: mid, channel: 2\)/)
        assert.doesNotMatch(matchSaved, /\bv\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)
    })
})
