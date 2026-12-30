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

function stripSources(compiled) {
    const copy = structuredClone(compiled)
    for (const plan of copy.plans || []) delete plan.source
    return copy
}

describe('detached numeric arguments in math calls on direct audio and MIDI ranges', () => {
    const directCases = [
        {
            name: 'audio channel sin(v)',
            expr: 'audio(band: mid, channel: sin(v))',
            type: 'Audio',
            field: 'channel',
            fn: 'sin',
            expectSaved: /return audio\(band: mid, channel: sin\(0\.4\)\)/
        },
        {
            name: 'midi channel sin(v)',
            expr: 'midi(channel: sin(v))',
            type: 'Midi',
            field: 'channel',
            fn: 'sin',
            expectSaved: /return midi\(channel: sin\(0\.4\)\)/
        },
        {
            name: 'audio min cos(v)',
            expr: 'audio(band: mid, min: cos(v))',
            type: 'Audio',
            field: 'min',
            fn: 'cos',
            expectSaved: /return audio\(band: mid, min: cos\(0\.4\)\)/
        },
        {
            name: 'audio max pow(v, 2)',
            expr: 'audio(band: mid, max: pow(v, 2))',
            type: 'Audio',
            field: 'max',
            fn: 'pow',
            expectSaved: /return audio\(band: mid, max: pow\(0\.4, 2\)\)/
        },
        {
            name: 'midi min sin(v)',
            expr: 'midi(channel: 2, min: sin(v))',
            type: 'Midi',
            field: 'min',
            fn: 'sin',
            expectSaved: /return midi\(channel: 2, min: sin\(0\.4\)\)/
        },
        {
            name: 'midi max max(v, 0.5)',
            expr: 'midi(channel: 2, max: max(v, 0.5))',
            type: 'Midi',
            field: 'max',
            fn: 'max',
            expectSaved: /return midi\(channel: 2, max: max\(0\.4, 0\.5\)\)/
        }
    ]

    for (const entry of directCases) {
        it(`retains detached scalar alias in direct compiled return ${entry.name} with and without source`, () => {
            const compiled = program([
                'search synth',
                'let v = 0.4',
                `return ${entry.expr}`,
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace('let v = 0.4', 'let v = 0.75'))
            assert.equal(findReturn(edited)?.value?.[entry.field]?.args?.[0]?.value, 0.75)

            const detached = structuredClone(compiled)
            detached.vars = []
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            const retVal = findReturn(reopened)?.value
            assert.equal(retVal?.type, entry.type)
            assert.equal(retVal?.[entry.field]?.type, 'Call')
            assert.equal(retVal?.[entry.field]?.name, entry.fn)
            assert.equal(retVal?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(retVal?.[entry.field]?.args?.[0]?.value, 0.4)
            assert.equal(unparse(reopened), saved)

            const noSource = stripSources(compiled)
            noSource.vars = []
            const noSourceSaved = unparse(noSource)
            assert.match(noSourceSaved, entry.expectSaved)
            assert.doesNotMatch(noSourceSaved, /\bv\b/)
            assert.equal(findReturn(program(noSourceSaved))?.value?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(findReturn(program(noSourceSaved))?.value?.[entry.field]?.args?.[0]?.value, 0.4)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`retains detached scalar alias in if (true) and maybe(1) return ${entry.name} with comments`, () => {
            const branched = program([
                'search synth',
                'let v = 0.4',
                'if (true) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))
            const branchSaved = unparse({ ...branched, vars: [] })
            assert.match(branchSaved, entry.expectSaved)
            assert.doesNotMatch(branchSaved, /\bv\b/)
            const branchReopened = program(branchSaved)
            assert.equal(findReturn(branchReopened)?.value?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(findReturn(branchReopened)?.value?.[entry.field]?.args?.[0]?.value, 0.4)
            assert.equal(unparse(branchReopened), branchSaved)

            const structured = program([
                'search synth',
                'let v = 0.4',
                'maybe(1) {',
                '  // before return',
                `  return /* inline */ ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))
            const saved = unparse({ ...structured, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)
            assert.equal(saved.split('// before return').length, 2)
            assert.equal(saved.split('/* inline */').length, 2)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(findReturn(reopened)?.value?.[entry.field]?.args?.[0]?.value, 0.4)
            assert.deepEqual(reopened.compileDecisions, structured.compileDecisions)
            assert.equal(unparse(reopened), saved)
            assert.match(unparse({ ...structured, vars: [] }, {}, { visibleLets: ['v'] }), /\bv\b/)
        })

        it(`retains detached scalar alias in skipped maybe(0) return ${entry.name} without taking branch`, () => {
            const compiled = program([
                'search synth',
                'let v = 0.4',
                'maybe(0) {',
                '  // skipped before',
                `  return /* skipped inline */ ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(enable(live.replace('let v = 0.4', 'let v = 0.65')))
            assert.equal(findReturn(edited)?.value?.[entry.field]?.args?.[0]?.value, 0.65)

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
            assert.equal(findReturn(enabled)?.value?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(findReturn(enabled)?.value?.[entry.field]?.args?.[0]?.value, 0.4)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves partial argument visibility, signed zero, combined controls, and inner comments', () => {
        // Partial visibility inside one binary math call (both source and source-free)
        const partial = program([
            'search synth',
            'let v = 0.4',
            'let w = 2',
            'return audio(band: mid, min: pow(v, w))',
            'render(o0)'
        ].join('\n'))
        const partialDetached = { ...partial, vars: partial.vars.filter(x => x.name === 'w') }
        const partialSaved = unparse(partialDetached)
        assert.match(partialSaved, /return audio\(band: mid, min: pow\(0\.4, w\)\)/)
        assert.doesNotMatch(partialSaved, /\bv\b/)
        const partialEdited = program(partialSaved.replace('let w = 2', 'let w = 3'))
        assert.equal(findReturn(partialEdited)?.value?.min?.args?.[0]?.value, 0.4)
        assert.equal(findReturn(partialEdited)?.value?.min?.args?.[1]?.value, 3)

        const partialNoSource = stripSources(partial)
        partialNoSource.vars = partialNoSource.vars.filter(x => x.name === 'w')
        assert.match(unparse(partialNoSource), /return audio\(band: mid, min: pow\(0\.4, w\)\)/)

        // Combined detached enum, scalar, and both min/max math controls
        const mixedAudio = program([
            'search synth',
            'let b = audioBand.high',
            'let ch = 2',
            'let v = 0.4',
            'let w = 0.8',
            'return audio(band: b, channel: ch, min: cos(v), max: min(w, 1))',
            'render(o0)'
        ].join('\n'))
        const mixedAudioSaved = unparse({ ...mixedAudio, vars: [] })
        assert.match(mixedAudioSaved, /return audio\(band: high, min: cos\(0\.4\), max: min\(0\.8, 1\), channel: 2\)/)
        assert.equal(unparse(program(mixedAudioSaved)), mixedAudioSaved)

        const mixedMidi = program([
            'search synth',
            'let m = midiMode.gateNote',
            'let ch = 3',
            'let v = 0.4',
            'let w = 0.8',
            'return midi(channel: ch, mode: m, min: sin(v), max: max(w, 0.5))',
            'render(o0)'
        ].join('\n'))
        const mixedMidiSaved = unparse({ ...mixedMidi, vars: [] })
        assert.match(mixedMidiSaved, /return midi\(channel: 3, mode: gateNote, min: sin\(0\.4\), max: max\(0\.8, 0\.5\)\)/)
        assert.equal(unparse(program(mixedMidiSaved)), mixedMidiSaved)

        // Signed zero preserved losslessly
        const negZero = program([
            'search synth',
            'let v = -0',
            'return audio(band: mid, min: cos(v))',
            'render(o0)'
        ].join('\n'))
        const negZeroSaved = unparse({ ...negZero, vars: [] })
        assert.match(negZeroSaved, /return audio\(band: mid, min: cos\(-0\)\)/)
        assert.ok(Object.is(findReturn(program(negZeroSaved))?.value?.min?.args?.[0]?.value, -0))

        // Inner field and math argument comments preserved across save/reopen
        const commented = program([
            'search synth',
            'let v = 0.4',
            'part p {',
            '  if (true) {',
            '    return midi(/* ch */ channel: 2, min: sin(/* arg */ v))',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const commentSaved = unparse({ ...commented, vars: [] })
        assert.equal(commentSaved.split('/* ch */').length, 2)
        assert.equal(commentSaved.split('/* arg */').length, 2)
        assert.match(commentSaved, /0\.4/)
        assert.doesNotMatch(commentSaved, /\bv\b/)
        assert.equal(findReturn(program(commentSaved))?.value?.min?.args?.[0]?.value, 0.4)
        assert.equal(unparse(program(commentSaved)), commentSaved)
    })

    it('preserves local shadowing lets and shared-part consensus across live and skipped uses', () => {
        const shadowed = program([
            'search synth',
            'let v = 0.4',
            'maybe(1) {',
            '  if (false) { return audio(band: mid, min: cos(v)) }',
            '  let v = 0.9',
            '  return audio(band: mid, min: cos(v))',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSaved = unparse({ ...shadowed, vars: [] })
        assert.match(shadowSaved, /if \(false\) \{\s*return audio\(band: mid, min: cos\(0\.4\)\)/)
        assert.match(shadowSaved, /let v = 0\.9[\s\S]*return audio\(band: mid, min: cos\(v\)\)/)
        assert.equal(unparse(program(shadowSaved)), shadowSaved)

        const shadowedSkipped = program([
            'search synth',
            'let v = 0.4',
            'maybe(0) {',
            '  if (false) { return midi(channel: 2, max: sin(v)) }',
            '  let v = 0.9',
            '  return midi(channel: 2, max: sin(v))',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSkippedSaved = unparse({ ...shadowedSkipped, vars: [] })
        assert.match(shadowSkippedSaved, /if \(false\) \{\s*return midi\(channel: 2, max: sin\(0\.4\)\)/)
        assert.match(shadowSkippedSaved, /let v = 0\.9[\s\S]*return midi\(channel: 2, max: sin\(v\)\)/)
        assert.deepEqual(program(shadowSkippedSaved).plans[0].then, [])

        // Partial argument consensus across skipped and live part uses
        const partialShared = program([
            'search synth',
            'let a = 0.4',
            'let b = 2',
            'part p { if (true) { return audio(band: mid, max: pow(a, b)) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let b = 3',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const partialSharedSaved = unparse({ ...partialShared, vars: [] })
        assert.match(partialSharedSaved, /return audio\(band: mid, max: pow\(0\.4, b\)\)/)
        assert.doesNotMatch(partialSharedSaved, /\ba\b/)

        // Matching consensus across skipped and live part uses
        const matchingShared = program([
            'search synth',
            'let v = 0.4',
            'part p { if (true) { return midi(channel: 2, min: sin(v)) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...matchingShared, vars: [] })
        assert.match(matchSaved, /return midi\(channel: 2, min: sin\(0\.4\)\)/)
        assert.doesNotMatch(matchSaved, /\bv\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)

        // Signed-zero disagreement refuses detachment
        const zeroConflict = program([
            'search synth',
            'let v = 0',
            'part p { if (true) { return audio(band: mid, min: cos(v)) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = -0',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...zeroConflict, vars: [] }), /return audio\(band: mid, min: cos\(v\)\)/)

        // Finite vs non-finite disagreement refuses detachment
        const nonFiniteConflict = program([
            'search synth',
            'let v = 0.4',
            'part p { if (true) { return midi(channel: 2, max: sin(v)) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = 1 / 0',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /return midi\(channel: 2, max: sin\(v\)\)/)
    })

    it('excludes nested objects, named math, deeper calls, other controls, nested automations, and aliases', () => {
        const excluded = [
            ['nested audio property', 'let v = 0.4\nreturn { nested: { a: audio(band: mid, min: cos(v)) } }', /min: cos\(v\)/],
            ['nested midi property', 'let v = 0.4\nreturn { nested: { m: midi(channel: 2, max: sin(v)) } }', /max: sin\(v\)/],
            ['nested skipped property', 'let v = 0.4\nmaybe(0) { return { nested: { a: audio(band: mid, min: cos(v)) } } }', /min: cos\(v\)/],
            ['named math unary', 'let v = 0.4\nreturn audio(band: mid, min: sin(x: v))', /min: sin\(x: v\)/],
            ['named math binary', 'let v = 0.4\nreturn midi(channel: 2, max: pow(a: v, b: 2))', /max: pow\(a: v, b: 2\)/],
            ['deeper math call', 'let v = 0.4\nreturn audio(band: mid, min: sin(cos(v)))', /min: sin\(cos\(v\)\)/],
            ['deeper binary call', 'let v = 0.4\nreturn midi(channel: 2, max: pow(abs(v), 2))', /max: pow\(abs\(v\), 2\)/],
            ['wrong arity unary', 'let v = 0.4\nreturn audio(band: mid, min: cos(v, 1))', /min: cos\(v, 1\)/],
            ['wrong arity binary', 'let v = 0.4\nreturn midi(channel: 2, max: pow(v))', /max: pow\(v\)/],
            ['non-math snoise', 'let v = 0.4\nreturn audio(band: mid, min: snoise(v))', /min: snoise\(v\)/],
            ['non-math atan2', 'let v = 0.4\nreturn midi(channel: 2, max: atan2(v, 1))', /max: atan2\(v, 1\)/],
            ['named audio channel', 'let v = 2\nreturn audio(band: mid, channel: floor(x: v))', /channel: floor\(x: v\)/],
            ['deeper midi channel', 'let v = 2\nreturn midi(channel: floor(abs(v)))', /channel: floor\(abs\(v\)\)/],
            ['nested midi property', 'let v = 2\nreturn { outer: { m: midi(channel: floor(v)) } }', /channel: floor\(v\)/],
            ['nonfinite audio channel', 'let v = 1 / 0\nreturn { a: audio(band: mid, channel: cos(v)) }', /channel: cos\(v\)/],
            ['nested midi sensitivity', 'let v = 0.5\nreturn {outer: {c: midi(channel: 2, sensitivity: sin(v))}}', /sensitivity: sin\(v\)/],
            ['midi cc', 'let v = 7\nreturn midi(channel: 2, cc: floor(v))', /cc: floor\(v\)/],
            ['midi nrpn', 'let v = 7\nreturn midi(channel: 2, nrpn: floor(v))', /nrpn: floor\(v\)/],
            ['midi members', 'let v = 4\nreturn midi(zone: lower, members: floor(v))', /members: floor\(v\)/],
            ['nested audio in osc', 'let v = 0.4\nreturn osc(min: audio(band: mid, min: cos(v)))', /min: cos\(v\)/],
            ['nested midi in audio', 'let v = 0.4\nreturn audio(band: low, max: midi(channel: 2, min: sin(v)))', /min: sin\(v\)/],
            ['nested audio in midi', 'let v = 0.4\nreturn midi(channel: 1, min: audio(band: mid, max: cos(v)))', /max: cos\(v\)/],
            ['non-finite Infinity', 'let v = 1 / 0\nreturn audio(band: mid, min: cos(v))', /min: cos\(v\)/],
            ['non-finite NaN', 'let v = 0 / 0\nreturn midi(channel: 2, max: sin(v))', /max: sin\(v\)/],
            ['math-call alias', 'let v = 0.4\nlet c = cos(v)\nreturn audio(band: mid, min: c)', /min: c\)/],
            ['automation alias', 'let v = 0.4\nlet a = audio(band: mid, min: cos(v))\nreturn a', /min: cos\(v\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = program(`search synth\n${body}\nrender(o0)`)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }

        // Preserves existing detached automation alias returns
        const existingAudio = program('search synth\nlet a = audio(band: mid, min: 0.2)\nreturn a\nrender(o0)')
        assert.match(unparse({ ...existingAudio, vars: [] }), /return audio\(band: mid, min: 0\.2\)/)
        const existingMidi = program('search synth\nlet m = midi(channel: 2, max: 0.8)\nreturn m\nrender(o0)')
        assert.match(unparse({ ...existingMidi, vars: [] }), /return midi\(channel: 2, max: 0\.8\)/)
    })
})

describe('numeric arguments in audio and MIDI channel math', () => {
    for (const owner of ['audio(band: mid, channel: ', 'midi(channel: ']) {
        for (const [label, wrap] of [['direct', expr => expr], ['inline', expr => '{c: ' + expr + '}']]) {
            it('preserves edited, local and shared channel arguments in ' + label + ' ' + owner.split('(')[0] + ' returns', () => {
                const stmt = 'return ' + wrap(owner + 'pow(v, /* power */ w))')
                const source = 'search synth\nlet v = 0.4\nlet w = 2\n' + stmt + '\nrender(o0)'
                const compiled = program(source)
                const read = text => {
                    const node = findReturn(program(text)).value
                    const channel = (node.properties?.c ?? node).channel
                    assert.equal(channel.name, 'pow')
                    return channel.args.map(arg => {
                        assert.equal(arg.type, 'Number')
                        return arg.value
                    })
                }
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
                assert.deepEqual(read(partial.replace('w = 2', 'w = 4')), [0.4, 4])
                assert.equal(partial.split('/* power */').length, 2)
                const floor = program('search synth\nlet v = 2\nreturn ' + wrap(owner + 'floor(v))') + '\nrender(o0)')
                assert.match(unparse({ ...floor, vars: [] }), /channel: floor\(2\)/)
                const detached = unparse({ ...stripSources(compiled), vars: [] })
                assert.deepEqual(read(detached), [0.4, 2])
                assert.equal(unparse(program(detached)), detached)
                const local = program('search synth\nlet v = 1\nlet w = 2\nif (true) { let v = 3\n' + stmt + ' }\nrender(o0)')
                const saved = unparse({ ...local, vars: [] })
                assert.deepEqual(read(saved.replace('v = 3', 'v = 5')), [5, 2])
                const save = n => {
                    const text = 'search synth\nlet v = 1\nlet w = 2\npart p { if (true) { ' +
                        stmt.replace('/* power */ ', '') + ' } }\nmaybe(0) { use(p, _id: "first") }\n' +
                        'let v = ' + n + '\nuse(p, _id: "last")\nrender(o0)'
                    return unparse({ ...program(text), vars: [] })
                }
                assert.match(save(1), /channel: pow\(1, 2\)/)
                assert.match(save(3), /channel: pow\(v, 2\)/)
            })
        }
    }
})
