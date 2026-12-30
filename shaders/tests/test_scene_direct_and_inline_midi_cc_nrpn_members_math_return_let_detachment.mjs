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

function readMidi(text, inline, key = 'c') {
    const active = program(text.replace('maybe(0)', 'maybe(1)'))
    const value = findReturn(active)?.value
    return inline ? value?.properties?.[key] : value
}

function stripSources(compiled) {
    const copy = structuredClone(compiled)
    for (const plan of copy.plans || []) delete plan.source
    return copy
}

describe('detached math arguments in direct and inline MIDI cc, nrpn and members returns', () => {
    const cases = [
        {
            name: 'midi cc floor(v)',
            decl: 'let v = 7',
            editedDecl: 'let v = 12',
            origVal: 7,
            editedVal: 12,
            expr: 'midi(channel: 2, cc: floor(v))',
            field: 'cc',
            fn: 'floor',
            expectPattern: /midi\(channel: 2, cc: floor\(7\)\)/
        },
        {
            name: 'midi nrpn pow(v, 2)',
            decl: 'let v = 7',
            editedDecl: 'let v = 9',
            origVal: 7,
            editedVal: 9,
            expr: 'midi(channel: 2, nrpn: pow(v, 2))',
            field: 'nrpn',
            fn: 'pow',
            expectPattern: /midi\(channel: 2, nrpn: pow\(7, 2\)\)/
        },
        {
            name: 'midi zone lower members floor(v)',
            decl: 'let v = 4',
            editedDecl: 'let v = 6',
            origVal: 4,
            editedVal: 6,
            expr: 'midi(zone: lower, members: floor(v))',
            field: 'members',
            fn: 'floor',
            expectPattern: /midi\(zone: lower, members: floor\(4\)\)/
        }
    ]

    for (const [surface, inline, wrap] of [
        ['direct', false, expr => expr],
        ['inline object', true, expr => `{ c: ${expr} }`]
    ]) {
        for (const entry of cases) {
            it(`retains detached scalar alias in ${surface} compiled return ${entry.name} with and without source`, () => {
                const compiled = program([
                    'search synth',
                    entry.decl,
                    `return ${wrap(entry.expr)}`,
                    'render(o0)'
                ].join('\n'))

                const live = unparse(compiled)
                assert.match(live, /\bv\b/)
                assert.equal(readMidi(live.replace(entry.decl, entry.editedDecl), inline)?.[entry.field]?.args?.[0]?.value, entry.editedVal)

                const detached = structuredClone(compiled)
                detached.vars = []
                const saved = unparse(detached)
                assert.match(saved, entry.expectPattern)
                assert.doesNotMatch(saved, /\bv\b/)

                const reopened = program(saved)
                const midi = inline ? findReturn(reopened)?.value?.properties?.c : findReturn(reopened)?.value
                assert.equal(midi?.type, 'Midi')
                assert.equal(midi?.[entry.field]?.type, 'Call')
                assert.equal(midi?.[entry.field]?.name, entry.fn)
                assert.equal(midi?.[entry.field]?.args?.[0]?.type, 'Number')
                assert.equal(midi?.[entry.field]?.args?.[0]?.value, entry.origVal)
                assert.equal(unparse(reopened), saved)

                const noSource = stripSources(compiled)
                noSource.vars = []
                const noSourceSaved = unparse(noSource)
                assert.match(noSourceSaved, entry.expectPattern)
                assert.doesNotMatch(noSourceSaved, /\bv\b/)
                assert.equal(readMidi(noSourceSaved, inline)?.[entry.field]?.args?.[0]?.type, 'Number')
                assert.equal(readMidi(noSourceSaved, inline)?.[entry.field]?.args?.[0]?.value, entry.origVal)

                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
                assert.equal(unparse(compiled), live)
            })

            it(`retains detached scalar alias in ${surface} if (true), maybe(1) and skipped maybe(0) for ${entry.name}`, () => {
                const branched = program([
                    'search synth',
                    entry.decl,
                    'if (true) {',
                    `  return ${wrap(entry.expr)}`,
                    '}',
                    'render(o0)'
                ].join('\n'))
                const branchSaved = unparse({ ...branched, vars: [] })
                assert.match(branchSaved, entry.expectPattern)
                assert.doesNotMatch(branchSaved, /\bv\b/)
                assert.equal(readMidi(branchSaved, inline)?.[entry.field]?.args?.[0]?.type, 'Number')
                assert.equal(readMidi(branchSaved, inline)?.[entry.field]?.args?.[0]?.value, entry.origVal)
                assert.equal(unparse(program(branchSaved)), branchSaved)

                for (const prob of [1, 0]) {
                    const compiled = program([
                        'search synth',
                        entry.decl,
                        `maybe(${prob}) {`,
                        '  // before return',
                        `  return /* inline */ ${wrap(entry.expr)}`,
                        '}',
                        'render(o0)'
                    ].join('\n'))

                    const live = unparse(compiled)
                    assert.match(live, /\bv\b/)
                    assert.equal(readMidi(live.replace(entry.decl, entry.editedDecl), inline)?.[entry.field]?.args?.[0]?.value, entry.editedVal)

                    const detached = { ...compiled, vars: [] }
                    const saved = unparse(detached)
                    assert.match(saved, entry.expectPattern)
                    assert.doesNotMatch(saved, /\bv\b/)
                    assert.equal(saved.split('// before return').length, 2)
                    assert.equal(saved.split('/* inline */').length, 2)

                    const reopened = program(saved)
                    if (prob === 0) assert.deepEqual(reopened.plans[0].then, [])
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)

                    const activeMidi = readMidi(saved, inline)
                    assert.equal(activeMidi?.type, 'Midi')
                    assert.equal(activeMidi?.[entry.field]?.args?.[0]?.type, 'Number')
                    assert.equal(activeMidi?.[entry.field]?.args?.[0]?.value, entry.origVal)
                    assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
                }
            })
        }
    }

    it('preserves partial visibility, signed zero, combined controls, automation aliases, and inner comments', () => {
        for (const [inline, wrap] of [[false, e => e], [true, e => `{ c: ${e} }`]]) {
            const partial = program([
                'search synth',
                'let v = 7',
                'let u = 2',
                `return ${wrap('midi(channel: 2, nrpn: pow(v, u))')}`,
                'render(o0)'
            ].join('\n'))
            const partialSaved = unparse({ ...partial, vars: partial.vars.filter(x => x.name === 'u') })
            assert.match(partialSaved, /nrpn: pow\(7, u\)/)
            assert.doesNotMatch(partialSaved, /\bv\b/)
            assert.deepEqual(readMidi(partialSaved.replace('let u = 2', 'let u = 3'), inline)?.nrpn?.args?.map(a => a.value), [7, 3])

            const partialNoSource = stripSources(partial)
            partialNoSource.vars = partialNoSource.vars.filter(x => x.name === 'u')
            assert.match(unparse(partialNoSource), /nrpn: pow\(7, u\)/)

            // Combined enum, automation alias, range math, and cc math
            const mixed = program([
                'search synth',
                'let m = midiMode.cc',
                'let ch = 3',
                'let o = osc(speed: 2)',
                'let c = 11',
                `return ${wrap('midi(channel: ch, mode: m, min: o, cc: floor(c))')}`,
                'render(o0)'
            ].join('\n'))
            const mixedSaved = unparse({ ...mixed, vars: [] })
            assert.match(mixedSaved, /midi\(channel: 3, mode: cc, min: osc\(type: sine, speed: 2\), cc: floor\(11\)\)/)
            assert.equal(unparse(program(mixedSaved)), mixedSaved)

            // Signed zero preserved losslessly
            const negZero = program([
                'search synth',
                'let v = -0',
                `return ${wrap('midi(channel: 2, cc: floor(v))')}`,
                'render(o0)'
            ].join('\n'))
            const negZeroSaved = unparse({ ...negZero, vars: [] })
            assert.match(negZeroSaved, /cc: floor\(-0\)/)
            assert.ok(Object.is(readMidi(negZeroSaved, inline)?.cc?.args?.[0]?.value, -0))
        }

        // Inner field and math argument comments preserved in part return
        const commented = program([
            'search synth',
            'let v = 4',
            'part p {',
            '  if (true) {',
            '    return { /* p */ c: midi(/* z */ zone: lower, /* m */ members: /* fn */ floor(/* arg */ v)) }',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const commentSaved = unparse({ ...commented, vars: [] })
        for (const marker of ['/* p */', '/* z */', '/* m */', '/* fn */', '/* arg */']) {
            assert.equal(commentSaved.split(marker).length, 2, marker)
        }
        assert.doesNotMatch(commentSaved, /\bv\b/)
        assert.equal(readMidi(commentSaved, true)?.members?.args?.[0]?.value, 4)
        assert.equal(unparse(program(commentSaved)), commentSaved)
    })

    it('preserves local shadowing lets and shared-part consensus across live and skipped uses', () => {
        for (const [inline, wrap] of [[false, e => e], [true, e => `{c: ${e}}`]]) {
            const shadowed = program([
                'search synth',
                'let v = 7',
                'maybe(1) {',
                `  if (false) { return ${wrap('midi(channel: 2, cc: floor(v))')} }`,
                '  let v = 15',
                `  return ${wrap('midi(channel: 2, cc: floor(v))')}`,
                '}',
                'render(o0)'
            ].join('\n'))
            const shadowSaved = unparse({ ...shadowed, vars: [] })
            assert.match(shadowSaved, /cc: floor\(7\)/)
            assert.match(shadowSaved, /let v = 15[\s\S]*cc: floor\(v\)/)
            assert.equal(unparse(program(shadowSaved)), shadowSaved)

            // Partial argument agreement across skipped and live part uses
            const partialShared = program([
                'search synth',
                'let a = 7',
                'let b = 2',
                `part p { if (true) { return ${wrap('midi(channel: 2, nrpn: pow(a, b))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let b = 3',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            const partialSharedSaved = unparse({ ...partialShared, vars: [] })
            assert.match(partialSharedSaved, /nrpn: pow\(7, b\)/)
            assert.doesNotMatch(partialSharedSaved, /\ba\b/)

            // Matching consensus across skipped and live part uses
            const matchingShared = program([
                'search synth',
                'let v = 4',
                `part p { if (true) { return ${wrap('midi(zone: lower, members: floor(v))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            const matchSaved = unparse({ ...matchingShared, vars: [] })
            assert.match(matchSaved, /members: floor\(4\)/)
            assert.doesNotMatch(matchSaved, /\bv\b/)
            assert.equal(unparse(program(matchSaved)), matchSaved)

            // Signed-zero disagreement refuses detachment
            const zeroConflict = program([
                'search synth',
                'let v = 0',
                `part p { if (true) { return ${wrap('midi(channel: 2, cc: floor(v))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let v = -0',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            assert.match(unparse({ ...zeroConflict, vars: [] }), /cc: floor\(v\)/)

            // Finite vs non-finite disagreement refuses detachment
            const nonFiniteConflict = program([
                'search synth',
                'let v = 7',
                `part p { if (true) { return ${wrap('midi(channel: 2, nrpn: floor(v))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let v = 1 / 0',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /nrpn: floor\(v\)/)
        }
    })

    it('excludes nested objects, named or deeper math, unrelated controls, nested automations, and aliases', () => {
        const excluded = [
            ['nested object cc', 'let v = 7\nreturn { outer: { c: midi(channel: 2, cc: floor(v)) } }', /cc: floor\(v\)/],
            ['nested object nrpn', 'let v = 7\nreturn { outer: { c: midi(channel: 2, nrpn: pow(v, 2)) } }', /nrpn: pow\(v, 2\)/],
            ['nested object members', 'let v = 4\nreturn { outer: { c: midi(zone: lower, members: floor(v)) } }', /members: floor\(v\)/],
            ['nested object skipped', 'let v = 7\nmaybe(0) { return { outer: { c: midi(channel: 2, cc: floor(v)) } } }', /cc: floor\(v\)/],
            ['named math direct', 'let v = 7\nreturn midi(channel: 2, cc: floor(x: v))', /cc: floor\(x: v\)/],
            ['named math inline', 'let v = 7\nreturn { c: midi(channel: 2, nrpn: pow(a: v, b: 2)) }', /nrpn: pow\(a: v, b: 2\)/],
            ['deeper math direct', 'let v = 7\nreturn midi(channel: 2, cc: floor(abs(v)))', /cc: floor\(abs\(v\)\)/],
            ['deeper math inline', 'let v = 4\nreturn { c: midi(zone: lower, members: floor(ceil(v))) }', /members: floor\(ceil\(v\)\)/],
            ['wrong arity direct', 'let v = 7\nreturn midi(channel: 2, cc: floor(v, 1))', /cc: floor\(v, 1\)/],
            ['wrong arity inline', 'let v = 7\nreturn { c: midi(channel: 2, nrpn: pow(v)) }', /nrpn: pow\(v\)/],
            ['non-math atan2', 'let v = 7\nreturn midi(channel: 2, cc: atan2(v, 1))', /cc: atan2\(v, 1\)/],
            ['nested midi in osc', 'let v = 7\nreturn osc(min: midi(channel: 2, cc: floor(v)))', /cc: floor\(v\)/],
            ['nested midi in audio prop', 'let v = 7\nreturn { c: audio(band: mid, min: midi(channel: 2, nrpn: floor(v))) }', /nrpn: floor\(v\)/],
            ['non-finite Infinity', 'let v = 1 / 0\nreturn midi(channel: 2, cc: floor(v))', /cc: floor\(v\)/],
            ['non-finite NaN', 'let v = 0 / 0\nreturn { c: midi(zone: lower, members: floor(v)) }', /members: floor\(v\)/],
            ['math-call alias', 'let v = 7\nlet f = floor(v)\nreturn midi(channel: 2, cc: f)', /cc: f\)/],
            ['midi alias direct', 'let v = 7\nlet m = midi(channel: 2, cc: floor(v))\nreturn m', /cc: floor\(v\)/],
            ['midi alias inline', 'let v = 7\nlet m = midi(channel: 2, nrpn: floor(v))\nreturn { c: m }', /nrpn: floor\(v\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = program(`search synth\n${body}\nrender(o0)`)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }

        // Preserves existing detached MIDI alias returns
        const existing = program('search synth\nlet m = midi(channel: 2, cc: 7)\nreturn { c: m }\nrender(o0)')
        assert.match(unparse({ ...existing, vars: [] }), /c: midi\(channel: 2, cc: 7\)/)
    })
})
