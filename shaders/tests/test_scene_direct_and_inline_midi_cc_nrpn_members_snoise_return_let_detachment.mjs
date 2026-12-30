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

describe('detached snoise inputs on direct and inline MIDI cc, nrpn and members controls', () => {
    const cases = [
        {
            name: 'midi cc 1-arg snoise(v)',
            expr: 'midi(channel: 2, cc: snoise(v))',
            field: 'cc',
            argIndex: 0,
            expectPattern: /midi\(channel: 2, cc: snoise\(0\.4\)\)/
        },
        {
            name: 'midi nrpn 2-arg snoise(1, v)',
            expr: 'midi(channel: 2, nrpn: snoise(1, v))',
            field: 'nrpn',
            argIndex: 1,
            expectPattern: /midi\(channel: 2, nrpn: snoise\(1, 0\.4\)\)/
        },
        {
            name: 'midi zone lower members 4-arg snoise(1, 2, 3, v)',
            expr: 'midi(zone: lower, members: snoise(1, 2, 3, v))',
            field: 'members',
            argIndex: 3,
            expectPattern: /midi\(zone: lower, members: snoise\(1, 2, 3, 0\.4\)\)/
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
                    'let v = 0.4',
                    `return ${wrap(entry.expr)}`,
                    'render(o0)'
                ].join('\n'))

                const live = unparse(compiled)
                assert.match(live, /\bv\b/)
                assert.equal(readMidi(live.replace('let v = 0.4', 'let v = 0.75'), inline)?.[entry.field]?.args?.[entry.argIndex]?.value, 0.75)

                const detached = structuredClone(compiled)
                detached.vars = []
                const saved = unparse(detached)
                assert.match(saved, entry.expectPattern)
                assert.doesNotMatch(saved, /\bv\b/)

                const reopened = program(saved)
                const midi = inline ? findReturn(reopened)?.value?.properties?.c : findReturn(reopened)?.value
                assert.equal(midi?.type, 'Midi')
                assert.equal(midi?.[entry.field]?.type, 'Call')
                assert.equal(midi?.[entry.field]?.name, 'snoise')
                assert.equal(midi?.[entry.field]?.args?.[entry.argIndex]?.type, 'Number')
                assert.equal(midi?.[entry.field]?.args?.[entry.argIndex]?.value, 0.4)
                assert.equal(unparse(reopened), saved)

                const noSource = stripSources(compiled)
                noSource.vars = []
                const noSourceSaved = unparse(noSource)
                assert.match(noSourceSaved, entry.expectPattern)
                assert.doesNotMatch(noSourceSaved, /\bv\b/)
                assert.equal(readMidi(noSourceSaved, inline)?.[entry.field]?.args?.[entry.argIndex]?.type, 'Number')
                assert.equal(readMidi(noSourceSaved, inline)?.[entry.field]?.args?.[entry.argIndex]?.value, 0.4)

                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
                assert.equal(unparse(compiled), live)
            })

            it(`retains detached scalar alias in ${surface} if (true), maybe(1) and skipped maybe(0) for ${entry.name}`, () => {
                const branched = program([
                    'search synth',
                    'let v = 0.4',
                    'if (true) {',
                    `  return ${wrap(entry.expr)}`,
                    '}',
                    'render(o0)'
                ].join('\n'))
                const branchSaved = unparse({ ...branched, vars: [] })
                assert.match(branchSaved, entry.expectPattern)
                assert.doesNotMatch(branchSaved, /\bv\b/)
                assert.equal(readMidi(branchSaved, inline)?.[entry.field]?.args?.[entry.argIndex]?.type, 'Number')
                assert.equal(readMidi(branchSaved, inline)?.[entry.field]?.args?.[entry.argIndex]?.value, 0.4)
                assert.equal(unparse(program(branchSaved)), branchSaved)

                for (const prob of [1, 0]) {
                    const compiled = program([
                        'search synth',
                        'let v = 0.4',
                        `maybe(${prob}) {`,
                        '  // before return',
                        `  return /* inline */ ${wrap(entry.expr)}`,
                        '}',
                        'render(o0)'
                    ].join('\n'))

                    const live = unparse(compiled)
                    assert.match(live, /\bv\b/)
                    assert.equal(readMidi(live.replace('let v = 0.4', 'let v = 0.65'), inline)?.[entry.field]?.args?.[entry.argIndex]?.value, 0.65)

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
                    assert.equal(activeMidi?.[entry.field]?.args?.[entry.argIndex]?.type, 'Number')
                    assert.equal(activeMidi?.[entry.field]?.args?.[entry.argIndex]?.value, 0.4)
                    assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
                }
            })
        }
    }

    it('preserves partial visibility, signed zero, combined controls, existing math, and inner comments', () => {
        for (const [inline, wrap] of [[false, e => e], [true, e => `{ c: ${e} }`]]) {
            const partial = program([
                'search synth',
                'let v = 0.4',
                'let u = 2',
                `return ${wrap('midi(channel: 2, nrpn: snoise(v, u), min: cos(v))')}`,
                'render(o0)'
            ].join('\n'))
            const partialSaved = unparse({ ...partial, vars: partial.vars.filter(x => x.name === 'u') })
            assert.match(partialSaved, /midi\(channel: 2, min: cos\(0\.4\), nrpn: snoise\(0\.4, u\)\)/)
            assert.doesNotMatch(partialSaved, /\bv\b/)
            assert.deepEqual(readMidi(partialSaved.replace('let u = 2', 'let u = 5'), inline)?.nrpn?.args?.map(a => a.value), [0.4, 5])

            const partialNoSource = stripSources(partial)
            partialNoSource.vars = partialNoSource.vars.filter(x => x.name === 'u')
            assert.match(unparse(partialNoSource), /midi\(channel: 2, min: cos\(0\.4\), nrpn: snoise\(0\.4, u\)\)/)

            const negZero = program([
                'search synth',
                'let v = -0',
                `return ${wrap('midi(channel: 2, cc: snoise(v))')}`,
                'render(o0)'
            ].join('\n'))
            const negZeroSaved = unparse({ ...negZero, vars: [] })
            assert.match(negZeroSaved, /cc: snoise\(-0\)/)
            assert.ok(Object.is(readMidi(negZeroSaved, inline)?.cc?.args?.[0]?.value, -0))
        }

        const commented = program([
            'search synth',
            'let v = 0.4',
            'part p {',
            '  if (true) {',
            '    return /* root */ { /* prop */ c: midi(/* z */ zone: lower, /* m */ members: /* fn */ snoise(/* x */ 1, /* y */ v)) /* end */ }',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const commentSaved = unparse({ ...commented, vars: [] })
        for (const marker of ['/* root */', '/* prop */', '/* z */', '/* m */', '/* fn */', '/* x */', '/* y */', '/* end */']) {
            assert.equal(commentSaved.split(marker).length, 2, marker)
        }
        assert.doesNotMatch(commentSaved, /\bv\b/)
        assert.equal(readMidi(commentSaved, true)?.members?.args?.[1]?.value, 0.4)
        assert.equal(unparse(program(commentSaved)), commentSaved)
    })

    it('preserves local shadowing lets and shared-part consensus across live and skipped uses', () => {
        for (const [inline, wrap] of [[false, e => e], [true, e => `{c: ${e}}`]]) {
            const shadowed = program([
                'search synth',
                'let v = 0.4',
                'maybe(1) {',
                `  if (false) { return ${wrap('midi(channel: 2, cc: snoise(v))')} }`,
                '  let v = 0.9',
                `  return ${wrap('midi(channel: 2, cc: snoise(v))')}`,
                '}',
                'render(o0)'
            ].join('\n'))
            const shadowSaved = unparse({ ...shadowed, vars: [] })
            assert.match(shadowSaved, /cc: snoise\(0\.4\)/)
            assert.match(shadowSaved, /let v = 0\.9[\s\S]*cc: snoise\(v\)/)
            assert.equal(unparse(program(shadowSaved)), shadowSaved)

            // Partial argument agreement across skipped and live part uses
            const partialShared = program([
                'search synth',
                'let a = 0.4',
                'let b = 2',
                `part p { if (true) { return ${wrap('midi(channel: 2, nrpn: snoise(a, b))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let b = 5',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            const partialSharedSaved = unparse({ ...partialShared, vars: [] })
            assert.match(partialSharedSaved, /nrpn: snoise\(0\.4, b\)/)
            assert.doesNotMatch(partialSharedSaved, /\ba\b/)

            // Matching consensus across skipped and live part uses
            const matchingShared = program([
                'search synth',
                'let v = 0.4',
                `part p { if (true) { return ${wrap('midi(zone: lower, members: snoise(1, v))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            const matchSaved = unparse({ ...matchingShared, vars: [] })
            assert.match(matchSaved, /members: snoise\(1, 0\.4\)/)
            assert.doesNotMatch(matchSaved, /\bv\b/)
            assert.equal(unparse(program(matchSaved)), matchSaved)

            // Signed-zero disagreement refuses detachment
            const zeroConflict = program([
                'search synth',
                'let v = 0',
                `part p { if (true) { return ${wrap('midi(channel: 2, cc: snoise(v))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let v = -0',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            assert.match(unparse({ ...zeroConflict, vars: [] }), /cc: snoise\(v\)/)

            // Finite vs non-finite disagreement refuses detachment
            const nonFiniteConflict = program([
                'search synth',
                'let v = 0.4',
                `part p { if (true) { return ${wrap('midi(channel: 2, nrpn: snoise(v))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let v = 1 / 0',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /nrpn: snoise\(v\)/)
        }
    })

    it('excludes nested objects, nested automations, named/malformed/deeper calls, and aliases', () => {
        const excluded = [
            ['nested object cc', 'let v = 0.4\nreturn { outer: { c: midi(channel: 2, cc: snoise(v)) } }', /cc: snoise\(v\)/],
            ['nested object nrpn', 'let v = 0.4\nreturn { outer: { c: midi(channel: 2, nrpn: snoise(1, v)) } }', /nrpn: snoise\(1, v\)/],
            ['nested object members', 'let v = 0.4\nreturn { outer: { c: midi(zone: lower, members: snoise(v)) } }', /members: snoise\(v\)/],
            ['nested object skipped', 'let v = 0.4\nmaybe(0) { return { outer: { c: midi(channel: 2, cc: snoise(v)) } } }', /cc: snoise\(v\)/],
            ['nested midi in osc', 'let v = 0.4\nreturn osc(min: midi(channel: 2, cc: snoise(v)))', /cc: snoise\(v\)/],
            ['nested midi in audio prop', 'let v = 0.4\nreturn { c: audio(band: mid, min: midi(channel: 2, nrpn: snoise(v))) }', /nrpn: snoise\(v\)/],
            ['named snoise direct', 'let v = 0.4\nreturn midi(channel: 2, cc: snoise(x: v))', /snoise\(x: v\)/],
            ['named snoise inline', 'let v = 0.4\nreturn { c: midi(channel: 2, nrpn: snoise(1, y: v)) }', /y: v/],
            ['malformed 5-arg snoise direct', 'let v = 0.4\nreturn midi(channel: 2, cc: snoise(1, 2, 3, 4, v))', /snoise\(1, 2, 3, 4, v\)/],
            ['malformed 5-arg snoise inline', 'let v = 0.4\nreturn { c: midi(zone: lower, members: snoise(1, 2, 3, 4, v)) }', /snoise\(1, 2, 3, 4, v\)/],
            ['deeper math in snoise direct', 'let v = 0.4\nreturn midi(channel: 2, cc: snoise(sin(v)))', /snoise\(sin\(v\)\)/],
            ['deeper snoise in math inline', 'let v = 0.4\nreturn { c: midi(channel: 2, nrpn: sin(snoise(v))) }', /sin\(snoise\(v\)\)/],
            ['deeper snoise in snoise', 'let v = 0.4\nreturn midi(zone: lower, members: snoise(snoise(v)))', /snoise\(snoise\(v\)\)/],
            ['non-finite Infinity direct', 'let v = 1 / 0\nreturn midi(channel: 2, cc: snoise(v))', /cc: snoise\(v\)/],
            ['non-finite NaN inline', 'let v = 0 / 0\nreturn { c: midi(zone: lower, members: snoise(v)) }', /members: snoise\(v\)/],
            ['snoise alias direct', 'let v = 0.4\nlet s = snoise(v)\nreturn midi(channel: 2, cc: s)', /cc: s\)/],
            ['midi alias direct', 'let v = 0.4\nlet m = midi(channel: 2, cc: snoise(v))\nreturn m', /cc: snoise\(v\)/],
            ['midi alias inline', 'let v = 0.4\nlet m = midi(channel: 2, nrpn: snoise(v))\nreturn { c: m }', /nrpn: snoise\(v\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = program(`search synth\n${body}\nrender(o0)`)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
