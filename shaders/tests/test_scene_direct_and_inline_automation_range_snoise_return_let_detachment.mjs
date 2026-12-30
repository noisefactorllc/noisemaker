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

function readNode(text, inline, key = 'c') {
    const active = program(text.replace('maybe(0)', 'maybe(1)'))
    const value = findReturn(active)?.value
    return inline ? value?.properties?.[key] : value
}

function stripSources(compiled) {
    const copy = structuredClone(compiled)
    for (const plan of copy.plans || []) delete plan.source
    return copy
}

describe('detached numeric inputs in snoise calls on direct and inline audio and MIDI ranges', () => {
    const cases = [
        {
            name: 'audio min 1-arg snoise(v)',
            expr: 'audio(band: mid, min: snoise(v))',
            type: 'Audio',
            field: 'min',
            argIndex: 0,
            expectPattern: /audio\(band: mid, min: snoise\(0\.4\)\)/
        },
        {
            name: 'audio max 2-arg snoise(1, v)',
            expr: 'audio(band: mid, max: snoise(1, v))',
            type: 'Audio',
            field: 'max',
            argIndex: 1,
            expectPattern: /audio\(band: mid, max: snoise\(1, 0\.4\)\)/
        },
        {
            name: 'midi min 3-arg snoise(1, v, 2)',
            expr: 'midi(channel: 2, min: snoise(1, v, 2))',
            type: 'Midi',
            field: 'min',
            argIndex: 1,
            expectPattern: /midi\(channel: 2, min: snoise\(1, 0\.4, 2\)\)/
        },
        {
            name: 'midi max 4-arg snoise(1, 2, 3, v)',
            expr: 'midi(channel: 2, max: snoise(1, 2, 3, v))',
            type: 'Midi',
            field: 'max',
            argIndex: 3,
            expectPattern: /midi\(channel: 2, max: snoise\(1, 2, 3, 0\.4\)\)/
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
                assert.equal(readNode(live.replace('let v = 0.4', 'let v = 0.75'), inline)?.[entry.field]?.args?.[entry.argIndex]?.value, 0.75)

                const detached = structuredClone(compiled)
                detached.vars = []
                const saved = unparse(detached)
                assert.match(saved, entry.expectPattern)
                assert.doesNotMatch(saved, /\bv\b/)

                const reopened = program(saved)
                const node = inline ? findReturn(reopened)?.value?.properties?.c : findReturn(reopened)?.value
                assert.equal(node?.type, entry.type)
                assert.equal(node?.[entry.field]?.type, 'Call')
                assert.equal(node?.[entry.field]?.name, 'snoise')
                assert.equal(node?.[entry.field]?.args?.[entry.argIndex]?.type, 'Number')
                assert.equal(node?.[entry.field]?.args?.[entry.argIndex]?.value, 0.4)
                assert.equal(unparse(reopened), saved)

                const noSource = stripSources(compiled)
                noSource.vars = []
                const noSourceSaved = unparse(noSource)
                assert.match(noSourceSaved, entry.expectPattern)
                assert.doesNotMatch(noSourceSaved, /\bv\b/)
                assert.equal(readNode(noSourceSaved, inline)?.[entry.field]?.args?.[entry.argIndex]?.type, 'Number')
                assert.equal(readNode(noSourceSaved, inline)?.[entry.field]?.args?.[entry.argIndex]?.value, 0.4)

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
                assert.equal(readNode(branchSaved, inline)?.[entry.field]?.args?.[entry.argIndex]?.type, 'Number')
                assert.equal(readNode(branchSaved, inline)?.[entry.field]?.args?.[entry.argIndex]?.value, 0.4)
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
                    assert.equal(readNode(live.replace('let v = 0.4', 'let v = 0.65'), inline)?.[entry.field]?.args?.[entry.argIndex]?.value, 0.65)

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

                    const activeNode = readNode(saved, inline)
                    assert.equal(activeNode?.type, entry.type)
                    assert.equal(activeNode?.[entry.field]?.args?.[entry.argIndex]?.type, 'Number')
                    assert.equal(activeNode?.[entry.field]?.args?.[entry.argIndex]?.value, 0.4)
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
                `return ${wrap('audio(band: mid, min: snoise(v, u), max: cos(v))')}`,
                'render(o0)'
            ].join('\n'))
            const partialSaved = unparse({ ...partial, vars: partial.vars.filter(x => x.name === 'u') })
            assert.match(partialSaved, /audio\(band: mid, min: snoise\(0\.4, u\), max: cos\(0\.4\)\)/)
            assert.doesNotMatch(partialSaved, /\bv\b/)
            assert.deepEqual(readNode(partialSaved.replace('let u = 2', 'let u = 5'), inline)?.min?.args?.map(a => a.value), [0.4, 5])

            const partialNoSource = stripSources(partial)
            partialNoSource.vars = partialNoSource.vars.filter(x => x.name === 'u')
            assert.match(unparse(partialNoSource), /audio\(band: mid, min: snoise\(0\.4, u\), max: cos\(0\.4\)\)/)

            const negZero = program([
                'search synth',
                'let v = -0',
                `return ${wrap('midi(channel: 2, min: snoise(v))')}`,
                'render(o0)'
            ].join('\n'))
            const negZeroSaved = unparse({ ...negZero, vars: [] })
            assert.match(negZeroSaved, /midi\(channel: 2, min: snoise\(-0\)\)/)
            assert.ok(Object.is(readNode(negZeroSaved, inline)?.min?.args?.[0]?.value, -0))
        }

        const commented = program([
            'search synth',
            'let v = 0.4',
            'part p {',
            '  if (true) {',
            '    return /* root */ { /* prop */ c: midi(/* ch */ channel: 2, /* mx */ max: /* fn */ snoise(/* x */ 1, /* y */ v)) /* end */ }',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const commentSaved = unparse({ ...commented, vars: [] })
        for (const marker of ['/* root */', '/* prop */', '/* ch */', '/* mx */', '/* fn */', '/* x */', '/* y */', '/* end */']) {
            assert.equal(commentSaved.split(marker).length, 2, marker)
        }
        assert.doesNotMatch(commentSaved, /\bv\b/)
        assert.equal(readNode(commentSaved, true)?.max?.args?.[1]?.value, 0.4)
        assert.equal(unparse(program(commentSaved)), commentSaved)
    })

    it('preserves local shadowing lets and shared-part consensus across live and skipped uses', () => {
        for (const [inline, wrap] of [[false, e => e], [true, e => `{c: ${e}}`]]) {
            const shadowed = program([
                'search synth',
                'let v = 0.4',
                'maybe(1) {',
                `  if (false) { return ${wrap('audio(band: mid, min: snoise(v))')} }`,
                '  let v = 0.9',
                `  return ${wrap('audio(band: mid, min: snoise(v))')}`,
                '}',
                'render(o0)'
            ].join('\n'))
            const shadowSaved = unparse({ ...shadowed, vars: [] })
            assert.match(shadowSaved, /min: snoise\(0\.4\)/)
            assert.match(shadowSaved, /let v = 0\.9[\s\S]*min: snoise\(v\)/)
            assert.equal(unparse(program(shadowSaved)), shadowSaved)

            // Partial argument agreement across skipped and live part uses
            const partialShared = program([
                'search synth',
                'let a = 0.4',
                'let b = 2',
                `part p { if (true) { return ${wrap('midi(channel: 2, max: snoise(a, b))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let b = 5',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            const partialSharedSaved = unparse({ ...partialShared, vars: [] })
            assert.match(partialSharedSaved, /max: snoise\(0\.4, b\)/)
            assert.doesNotMatch(partialSharedSaved, /\ba\b/)

            // Matching consensus across skipped and live part uses
            const matchingShared = program([
                'search synth',
                'let v = 0.4',
                `part p { if (true) { return ${wrap('audio(band: mid, max: snoise(1, v))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            const matchSaved = unparse({ ...matchingShared, vars: [] })
            assert.match(matchSaved, /max: snoise\(1, 0\.4\)/)
            assert.doesNotMatch(matchSaved, /\bv\b/)
            assert.equal(unparse(program(matchSaved)), matchSaved)

            // Signed-zero disagreement refuses detachment
            const zeroConflict = program([
                'search synth',
                'let v = 0',
                `part p { if (true) { return ${wrap('midi(channel: 2, min: snoise(v))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let v = -0',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            assert.match(unparse({ ...zeroConflict, vars: [] }), /min: snoise\(v\)/)

            // Finite vs non-finite disagreement refuses detachment
            const nonFiniteConflict = program([
                'search synth',
                'let v = 0.4',
                `part p { if (true) { return ${wrap('audio(band: mid, min: snoise(v))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let v = 1 / 0',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /min: snoise\(v\)/)
        }
    })

    it('excludes other controls, nested objects, nested automations, named/malformed/deeper calls, and aliases', () => {
        const excluded = [
            ['audio channel snoise direct', 'let v = 2\nreturn audio(band: mid, channel: snoise(v))', /channel: snoise\(v\)/],
            ['audio channel snoise inline', 'let v = 2\nreturn { c: audio(band: mid, channel: snoise(v)) }', /channel: snoise\(v\)/],
            ['midi channel snoise direct', 'let v = 2\nreturn midi(channel: snoise(v))', /channel: snoise\(v\)/],
            ['midi sensitivity snoise direct', 'let v = 0.5\nreturn midi(channel: 2, sensitivity: snoise(v))', /sensitivity: snoise\(v\)/],
            ['midi cc snoise direct', 'let v = 7\nreturn midi(channel: 2, cc: snoise(v))', /cc: snoise\(v\)/],
            ['midi nrpn snoise inline', 'let v = 7\nreturn { c: midi(channel: 2, nrpn: snoise(v)) }', /nrpn: snoise\(v\)/],
            ['midi members snoise direct', 'let v = 4\nreturn midi(zone: lower, members: snoise(v))', /members: snoise\(v\)/],
            ['nested object audio min', 'let v = 0.4\nreturn { outer: { c: audio(band: mid, min: snoise(v)) } }', /min: snoise\(v\)/],
            ['nested object midi max', 'let v = 0.4\nreturn { outer: { c: midi(channel: 2, max: snoise(v)) } }', /max: snoise\(v\)/],
            ['nested object skipped', 'let v = 0.4\nmaybe(0) { return { outer: { c: audio(band: mid, min: snoise(v)) } } }', /min: snoise\(v\)/],
            ['nested audio in osc', 'let v = 0.4\nreturn osc(min: audio(band: mid, min: snoise(v)))', /min: snoise\(v\)/],
            ['nested midi in audio', 'let v = 0.4\nreturn audio(band: low, max: midi(channel: 2, min: snoise(v)))', /min: snoise\(v\)/],
            ['named snoise direct', 'let v = 0.4\nreturn audio(band: mid, min: snoise(x: v))', /snoise\(x: v\)/],
            ['named snoise inline', 'let v = 0.4\nreturn { c: midi(channel: 2, max: snoise(1, y: v)) }', /y: v/],
            ['malformed 5-arg snoise direct', 'let v = 0.4\nreturn audio(band: mid, min: snoise(1, 2, 3, 4, v))', /snoise\(1, 2, 3, 4, v\)/],
            ['malformed 5-arg snoise inline', 'let v = 0.4\nreturn { c: midi(channel: 2, max: snoise(1, 2, 3, 4, v)) }', /snoise\(1, 2, 3, 4, v\)/],
            ['deeper math in snoise direct', 'let v = 0.4\nreturn audio(band: mid, min: snoise(sin(v)))', /snoise\(sin\(v\)\)/],
            ['deeper snoise in math inline', 'let v = 0.4\nreturn { c: midi(channel: 2, max: sin(snoise(v))) }', /sin\(snoise\(v\)\)/],
            ['deeper snoise in snoise', 'let v = 0.4\nreturn audio(band: mid, min: snoise(snoise(v)))', /snoise\(snoise\(v\)\)/],
            ['non-finite Infinity direct', 'let v = 1 / 0\nreturn audio(band: mid, min: snoise(v))', /min: snoise\(v\)/],
            ['non-finite NaN inline', 'let v = 0 / 0\nreturn { c: midi(channel: 2, max: snoise(v)) }', /max: snoise\(v\)/],
            ['snoise alias direct', 'let v = 0.4\nlet s = snoise(v)\nreturn audio(band: mid, min: s)', /min: s\)/],
            ['audio alias direct', 'let v = 0.4\nlet a = audio(band: mid, min: snoise(v))\nreturn a', /min: snoise\(v\)/],
            ['midi alias inline', 'let v = 0.4\nlet m = midi(channel: 2, max: snoise(v))\nreturn { c: m }', /max: snoise\(v\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = program(`search synth\n${body}\nrender(o0)`)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
