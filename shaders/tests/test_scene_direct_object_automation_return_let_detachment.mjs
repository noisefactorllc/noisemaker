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

describe('detached automation properties in direct object returns', () => {
    const cases = [
        {
            name: '{speed: v} with midi(channel: 3)',
            decl: 'let v = midi(channel: 3)',
            editedDecl: 'let v = midi(channel: 7)',
            expr: '{speed: v}',
            prop: 'speed',
            expectSaved: /return \{speed: midi\(channel: 3\)\}/,
            verifyReopened: val => {
                assert.equal(val?.type, 'Midi')
                assert.equal(val?.channel?.value, 3)
            },
            verifyEdited: val => {
                assert.equal(val?.type, 'Midi')
                assert.equal(val?.channel?.value, 7)
            }
        },
        {
            name: '{rate: v} with osc(type: tri, speed: 2)',
            decl: 'let v = osc(type: tri, speed: 2)',
            editedDecl: 'let v = osc(type: saw, speed: 4)',
            expr: '{rate: v}',
            prop: 'rate',
            expectSaved: /return \{rate: osc\(type: tri, speed: 2\)\}/,
            verifyReopened: val => {
                assert.equal(val?.type, 'Oscillator')
                assert.equal(val?.oscType?.name, 'tri')
                assert.equal(val?.speed?.value, 2)
            },
            verifyEdited: val => {
                assert.equal(val?.type, 'Oscillator')
                assert.equal(val?.oscType?.name, 'saw')
                assert.equal(val?.speed?.value, 4)
            }
        },
        {
            name: '{level: v} with audio(band: mid, channel: 2)',
            decl: 'let v = audio(band: mid, channel: 2)',
            editedDecl: 'let v = audio(band: high, channel: 5)',
            expr: '{level: v}',
            prop: 'level',
            expectSaved: /return \{level: audio\(band: mid, channel: 2\)\}/,
            verifyReopened: val => {
                assert.equal(val?.type, 'Audio')
                assert.equal(val?.band?.name, 'mid')
                assert.equal(val?.channel?.value, 2)
            },
            verifyEdited: val => {
                assert.equal(val?.type, 'Audio')
                assert.equal(val?.band?.name, 'high')
                assert.equal(val?.channel?.value, 5)
            }
        }
    ]

    for (const entry of cases) {
        it(`preserves detached automation property in top-level compiled return ${entry.name} with comments`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                '// before return',
                `return /* inline */ ${entry.expr}`,
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace(/^let v = .+$/m, entry.editedDecl))
            entry.verifyEdited(findReturn(edited).value.properties[entry.prop])

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)
            assert.equal(saved.split('// before return').length, 2)
            assert.equal(saved.split('/* inline */').length, 2)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, 'Object')
            entry.verifyReopened(findReturn(reopened).value.properties[entry.prop])
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached automation property in compiled if (true) return ${entry.name}`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'if (true) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            entry.verifyReopened(findReturn(reopened).value.properties[entry.prop])
            assert.equal(unparse(reopened), saved)
        })

        it(`preserves detached automation property in active maybe(1) return ${entry.name}`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(1) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace(/^let v = .+$/m, entry.editedDecl))
            entry.verifyEdited(findReturn(edited).value.properties[entry.prop])

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            entry.verifyReopened(findReturn(reopened).value.properties[entry.prop])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)
        })

        it(`preserves detached automation property in skipped maybe(0) return ${entry.name} without taking skipped branches`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(0) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            assert.deepEqual(reopened.plans[0].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            const enabled = program(enable(saved))
            entry.verifyReopened(findReturn(enabled).value.properties[entry.prop])
        })
    }

    it('preserves mixed properties, partial visibility, inner comments, local scope, no-source plans, shared-use consensus, and excludes whole aliases', () => {
        // Mixed detached scalar + automation + partial inner visibility
        const mixed = program([
            'search synth',
            'let ch = 3',
            'let m = midi(channel: ch)',
            'let gain = 0.5',
            'return {speed: m, gain: gain}',
            'render(o0)'
        ].join('\n'))
        const keepCh = unparse({ ...mixed, vars: mixed.vars.filter(x => x.name === 'ch') })
        assert.match(keepCh, /return \{speed: midi\(channel: ch\), gain: 0\.5\}/)
        assert.equal(findReturn(program(keepCh.replace('let ch = 3', 'let ch = 8')))?.value?.properties?.speed?.channel?.value, 8)
        const dropAll = unparse({ ...mixed, vars: [] })
        assert.match(dropAll, /return \{speed: midi\(channel: 3\), gain: 0\.5\}/)
        assert.equal(unparse(program(dropAll)), dropAll)

        // Inner property comment stays idempotent
        const commented = program([
            'search synth',
            'let m = midi(channel: 3)',
            'return {/* speed */ speed: m}',
            'render(o0)'
        ].join('\n'))
        const commentSaved = unparse({ ...commented, vars: [] })
        assert.equal(commentSaved.split('/* speed */').length, 2)
        assert.match(commentSaved, /speed: midi\(channel: 3, mode: velocity, min: 0, max: 1, sensitivity: 1\)/)
        assert.doesNotMatch(commentSaved, /\bm\b/)
        assert.equal(findReturn(program(commentSaved))?.value?.properties?.speed?.channel?.value, 3)
        assert.equal(unparse(program(commentSaved)), commentSaved)

        // Local shadowing in compiled if/else and structured maybe
        const scopedCompiled = program([
            'search synth',
            'let m = midi(channel: 3)',
            'if (true) {',
            '  let m = midi(channel: 7)',
            '  return {speed: m}',
            '} else {',
            '  return {speed: m}',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedSaved = unparse({ ...scopedCompiled, vars: [] })
        assert.match(scopedSaved, /let m = midi\(channel: 7\)[\s\S]*return \{speed: m\}[\s\S]*else \{[\s\S]*return \{speed: midi\(channel: 3\)\}/)
        assert.equal(unparse(program(scopedSaved)), scopedSaved)

        const scopedStructured = program([
            'search synth',
            'let m = midi(channel: 3)',
            'maybe(1) {',
            '  if (false) { return {speed: m} }',
            '  let m = midi(channel: 7)',
            '  return {speed: m}',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedStructSaved = unparse({ ...scopedStructured, vars: [] })
        assert.match(scopedStructSaved, /if \(false\) \{\s*return \{speed: midi\(channel: 3\)\}/)
        assert.match(scopedStructSaved, /let m = midi\(channel: 7\)[\s\S]*return \{speed: m\}/)
        assert.equal(unparse(program(scopedStructSaved)), scopedStructSaved)

        // No-source compiled return also recovers detached automation property
        const noSource = program([
            'search synth',
            'let m = midi(channel: 3)',
            'return {speed: m}',
            'render(o0)'
        ].join('\n'))
        const strippedSaved = unparse({
            ...noSource,
            vars: [],
            plans: noSource.plans.map(p => ({ ...p, source: undefined }))
        })
        assert.match(strippedSaved, /return \{speed: midi\(channel: 3\)\}/)
        assert.equal(findReturn(program(strippedSaved))?.value?.properties?.speed?.channel?.value, 3)

        // Shared part across skipped and live uses: per-property consensus (including different lines with same value)
        const sharedConflict = program([
            'search synth',
            'let m = midi(channel: 3)',
            'let g = 0.5',
            'part p { if (true) { return {speed: m, gain: g} } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let m = midi(channel: 7)',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const conflictSaved = unparse({ ...sharedConflict, vars: [] })
        assert.match(conflictSaved, /return \{speed: m, gain: 0\.5\}/)
        assert.doesNotMatch(conflictSaved, /\bg\b/)

        const sharedMatch = program([
            'search synth',
            'let m = midi(channel: 3)',
            'part p { if (true) { return {speed: m} } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let m = midi(channel: 3)',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...sharedMatch, vars: [] })
        assert.match(matchSaved, /return \{speed: midi\(channel: 3\)\}/)
        assert.doesNotMatch(matchSaved, /\bm\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)

        // Whole aliases remain excluded
        const wholeAlias = program([
            'search synth',
            'let m = midi(channel: 3)',
            'let obj = {speed: m}',
            'return obj',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...wholeAlias, vars: [] }), /return obj/)

        const nested = program([
            'search synth',
            'let x = 2',
            'let m = midi(channel: 3)',
            'return {outer: {x: x}, speed: m}',
            'render(o0)'
        ].join('\n'))
        const fields = findReturn(program(unparse({ ...nested, vars: [] }))).value.properties
        assert.equal(fields.outer.properties.x.value, 2)
        assert.equal(fields.speed.channel.value, 3)
    })
})
