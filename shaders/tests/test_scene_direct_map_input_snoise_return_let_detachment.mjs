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

function readMap(text, inline, key = 'c') {
    const active = program(text.replace('maybe(0)', 'maybe(1)'))
    const value = findReturn(active)?.value
    return inline ? value?.properties?.[key] : value
}

function stripSources(compiled) {
    const copy = structuredClone(compiled)
    for (const plan of copy.plans || []) delete plan.source
    return copy
}

describe('detached numeric arguments in snoise inputs to direct and inline map returns', () => {
    const cases = [
        {
            name: '1-arg snoise(v)',
            expr: 'map(snoise(v), vec2(0, 1), vec2(0, 10))',
            argIndex: 0,
            expectPattern: /map\(snoise\(0\.4\), vec2\(0, 1\), vec2\(0, 10\)\)/
        },
        {
            name: '2-arg snoise(1, v)',
            expr: 'map(snoise(1, v), vec2(0, 1), vec2(0, 10))',
            argIndex: 1,
            expectPattern: /map\(snoise\(1, 0\.4\), vec2\(0, 1\), vec2\(0, 10\)\)/
        },
        {
            name: '3-arg snoise(1, v, 2)',
            expr: 'map(snoise(1, v, 2), vec2(0, 1), vec2(0, 10))',
            argIndex: 1,
            expectPattern: /map\(snoise\(1, 0\.4, 2\), vec2\(0, 1\), vec2\(0, 10\)\)/
        },
        {
            name: '4-arg snoise(1, 2, 3, v)',
            expr: 'map(snoise(1, 2, 3, v), vec2(0, 1), vec2(0, 10))',
            argIndex: 3,
            expectPattern: /map\(snoise\(1, 2, 3, 0\.4\), vec2\(0, 1\), vec2\(0, 10\)\)/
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
                assert.equal(readMap(live.replace('let v = 0.4', 'let v = 0.75'), inline)?.args?.[0]?.args?.[entry.argIndex]?.value, 0.75)

                const detached = structuredClone(compiled)
                detached.vars = []
                const saved = unparse(detached)
                assert.match(saved, entry.expectPattern)
                assert.doesNotMatch(saved, /\bv\b/)

                const reopened = program(saved)
                const mapNode = inline ? findReturn(reopened)?.value?.properties?.c : findReturn(reopened)?.value
                assert.equal(mapNode?.type, 'Call')
                assert.equal(mapNode?.name, 'map')
                assert.equal(mapNode?.args?.[0]?.type, 'Call')
                assert.equal(mapNode?.args?.[0]?.name, 'snoise')
                assert.equal(mapNode?.args?.[0]?.args?.[entry.argIndex]?.type, 'Number')
                assert.equal(mapNode?.args?.[0]?.args?.[entry.argIndex]?.value, 0.4)
                assert.equal(unparse(reopened), saved)

                const noSource = stripSources(compiled)
                noSource.vars = []
                const noSourceSaved = unparse(noSource)
                assert.match(noSourceSaved, entry.expectPattern)
                assert.doesNotMatch(noSourceSaved, /\bv\b/)
                assert.equal(readMap(noSourceSaved, inline)?.args?.[0]?.args?.[entry.argIndex]?.type, 'Number')
                assert.equal(readMap(noSourceSaved, inline)?.args?.[0]?.args?.[entry.argIndex]?.value, 0.4)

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
                assert.equal(readMap(branchSaved, inline)?.args?.[0]?.args?.[entry.argIndex]?.type, 'Number')
                assert.equal(readMap(branchSaved, inline)?.args?.[0]?.args?.[entry.argIndex]?.value, 0.4)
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
                    assert.equal(readMap(live.replace('let v = 0.4', 'let v = 0.65'), inline)?.args?.[0]?.args?.[entry.argIndex]?.value, 0.65)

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

                    const activeMap = readMap(saved, inline)
                    assert.equal(activeMap?.args?.[0]?.args?.[entry.argIndex]?.type, 'Number')
                    assert.equal(activeMap?.args?.[0]?.args?.[entry.argIndex]?.value, 0.4)
                    assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
                }
            })
        }
    }

    it('preserves partial visibility, signed zero, sibling properties, and inner comments', () => {
        for (const [inline, wrap] of [[false, e => e], [true, e => `{ c: ${e}, other: o }`]]) {
            const partial = program([
                'search synth',
                'let v = 0.4',
                'let u = 2',
                'let o = 0.5',
                `return ${wrap('map(snoise(v, u), vec2(0, 1), vec2(0, 10))')}`,
                'render(o0)'
            ].join('\n'))
            const partialSaved = unparse({ ...partial, vars: partial.vars.filter(x => x.name === 'u') })
            assert.match(partialSaved, /map\(snoise\(0\.4, u\), vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.doesNotMatch(partialSaved, /\bv\b/)
            if (inline) assert.match(partialSaved, /other: 0\.5/)
            assert.deepEqual(readMap(partialSaved.replace('let u = 2', 'let u = 5'), inline)?.args?.[0]?.args?.map(a => a.value), [0.4, 5])

            const partialNoSource = stripSources(partial)
            partialNoSource.vars = partialNoSource.vars.filter(x => x.name === 'u')
            assert.match(unparse(partialNoSource), /map\(snoise\(0\.4, u\), vec2\(0, 1\), vec2\(0, 10\)\)/)

            const negZero = program([
                'search synth',
                'let v = -0',
                'let o = 0.5',
                `return ${wrap('map(snoise(v), vec2(0, 1), vec2(0, 10))')}`,
                'render(o0)'
            ].join('\n'))
            const negZeroSaved = unparse({ ...negZero, vars: [] })
            assert.match(negZeroSaved, /map\(snoise\(-0\), vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.ok(Object.is(readMap(negZeroSaved, inline)?.args?.[0]?.args?.[0]?.value, -0))
        }

        const commented = program([
            'search synth',
            'let v = 0.4',
            'part p {',
            '  if (true) {',
            '    return /* root */ { /* prop */ c: /* call */ map(/* sig */ snoise(/* x */ 1, /* y */ v), vec2(0, 1), vec2(0, 10)) /* end */ }',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const commentSaved = unparse({ ...commented, vars: [] })
        for (const marker of ['/* root */', '/* prop */', '/* call */', '/* sig */', '/* x */', '/* y */', '/* end */']) {
            assert.equal(commentSaved.split(marker).length, 2, marker)
        }
        assert.doesNotMatch(commentSaved, /\bv\b/)
        assert.equal(readMap(commentSaved, true)?.args?.[0]?.args?.[1]?.value, 0.4)
        assert.equal(unparse(program(commentSaved)), commentSaved)
    })

    it('preserves local shadowing lets and shared-part consensus across live and skipped uses', () => {
        for (const [inline, wrap] of [[false, e => e], [true, e => `{c: ${e}, other: o}`]]) {
            const shadowed = program([
                'search synth',
                'let v = 0.4',
                'let o = 0.5',
                'maybe(1) {',
                `  if (false) { return ${wrap('map(snoise(v), vec2(0, 1), vec2(0, 10))')} }`,
                '  let v = 0.9',
                `  return ${wrap('map(snoise(v), vec2(0, 1), vec2(0, 10))')}`,
                '}',
                'render(o0)'
            ].join('\n'))
            const shadowSaved = unparse({ ...shadowed, vars: [] })
            assert.match(shadowSaved, /snoise\(0\.4\)/)
            assert.match(shadowSaved, /let v = 0\.9[\s\S]*snoise\(v\)/)
            assert.equal(unparse(program(shadowSaved)), shadowSaved)

            // Partial argument agreement across skipped and live part uses
            const partialShared = program([
                'search synth',
                'let a = 0.4',
                'let b = 2',
                'let o = 0.5',
                `part p { if (true) { return ${wrap('map(snoise(a, b), vec2(0, 1), vec2(0, 10))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let b = 5',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            const partialSharedSaved = unparse({ ...partialShared, vars: [] })
            assert.match(partialSharedSaved, /map\(snoise\(0\.4, b\), vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.doesNotMatch(partialSharedSaved, /\ba\b/)

            // Matching consensus across skipped and live part uses
            const matchingShared = program([
                'search synth',
                'let v = 0.4',
                'let o = 0.5',
                `part p { if (true) { return ${wrap('map(snoise(1, v), vec2(0, 1), vec2(0, 10))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            const matchSaved = unparse({ ...matchingShared, vars: [] })
            assert.match(matchSaved, /map\(snoise\(1, 0\.4\), vec2\(0, 1\), vec2\(0, 10\)\)/)
            assert.doesNotMatch(matchSaved, /\bv\b/)
            assert.equal(unparse(program(matchSaved)), matchSaved)

            // Signed-zero disagreement refuses detachment
            const zeroConflict = program([
                'search synth',
                'let v = 0',
                'let o = 0.5',
                `part p { if (true) { return ${wrap('map(snoise(v), vec2(0, 1), vec2(0, 10))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let v = -0',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            assert.match(unparse({ ...zeroConflict, vars: [] }), /map\(snoise\(v\), vec2\(0, 1\), vec2\(0, 10\)\)/)

            // Finite vs non-finite disagreement refuses detachment
            const nonFiniteConflict = program([
                'search synth',
                'let v = 0.4',
                'let o = 0.5',
                `part p { if (true) { return ${wrap('map(snoise(v), vec2(0, 1), vec2(0, 10))')} } }`,
                'maybe(0) { use(p, _id: "skipped") }',
                'let v = 1 / 0',
                'use(p, _id: "live")',
                'render(o0)'
            ].join('\n'))
            assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /map\(snoise\(v\), vec2\(0, 1\), vec2\(0, 10\)\)/)
        }
    })

    it('excludes named/malformed/deeper calls, other signal owners, map ranges, non-3-arg/named map, nested objects, and aliases', () => {
        const excluded = [
            ['named snoise direct', 'let v = 0.4\nreturn map(snoise(x: v), vec2(0, 1), vec2(0, 10))', /snoise\(x: v\)/],
            ['named snoise inline', 'let v = 0.4\nreturn { c: map(snoise(1, y: v), vec2(0, 1), vec2(0, 10)) }', /y: v/],
            ['malformed 5-arg snoise direct', 'let v = 0.4\nreturn map(snoise(1, 2, 3, 4, v), vec2(0, 1), vec2(0, 10))', /snoise\(1, 2, 3, 4, v\)/],
            ['malformed 5-arg snoise inline', 'let v = 0.4\nreturn { c: map(snoise(1, 2, 3, 4, v), vec2(0, 1), vec2(0, 10)) }', /snoise\(1, 2, 3, 4, v\)/],
            ['deeper math in snoise direct', 'let v = 0.4\nreturn map(snoise(sin(v)), vec2(0, 1), vec2(0, 10))', /snoise\(sin\(v\)\)/],
            ['deeper math in snoise inline', 'let v = 0.4\nreturn { c: map(snoise(sin(v)), vec2(0, 1), vec2(0, 10)) }', /snoise\(sin\(v\)\)/],
            ['deeper snoise in snoise', 'let v = 0.4\nreturn map(snoise(snoise(v)), vec2(0, 1), vec2(0, 10))', /snoise\(snoise\(v\)\)/],
            ['deeper snoise in math in map', 'let v = 0.4\nreturn map(sin(snoise(v)), vec2(0, 1), vec2(0, 10))', /sin\(snoise\(v\)\)/],
            ['snoise inside nested vector input', 'let v = 0.4\nreturn map(vec2(snoise(v), 1), vec2(0, 1), vec2(0, 10))', /snoise\(v\)/],
            ['snoise inside named rgb', 'let v = 0.4\nreturn rgb(r: snoise(v), g: 0.2, b: 0.3)', /snoise\(v\)/],
            ['snoise inside named math', 'let v = 0.4\nreturn sin(x: snoise(v))', /snoise\(v\)/],
            ['non-finite snoise inside map from range', 'let v = 1 / 0\nreturn map(0.5, vec2(snoise(v), 1), vec2(0, 1))', /snoise\(v\)/],
            ['non-finite snoise inside map to range', 'let v = 1 / 0\nreturn { c: map(0.5, vec2(0, 1), vec2(0, snoise(v))) }', /snoise\(v\)/],
            ['2-arg map direct', 'let v = 0.4\nreturn map(snoise(v), vec2(0, 1))', /snoise\(v\)/],
            ['4-arg map inline', 'let v = 0.4\nreturn { c: map(snoise(v), vec2(0, 1), vec2(0, 10), true) }', /snoise\(v\)/],
            ['named map direct', 'let v = 0.4\nreturn map(x: snoise(v), from: vec2(0, 1), to: vec2(0, 10))', /x: snoise\(v\)/],
            ['mixed map kwargs inline', 'let v = 0.4\nreturn { c: map(snoise(v), vec2(0, 1), vec2(0, 10), clamp: true) }', /snoise\(v\)/],
            ['nested object map snoise', 'let v = 0.4\nreturn { outer: { c: map(snoise(v), vec2(0, 1), vec2(0, 10)) } }', /snoise\(v\)/],
            ['nested object skipped', 'let v = 0.4\nmaybe(0) { return { outer: { c: map(snoise(v), vec2(0, 1), vec2(0, 10)) } } }', /snoise\(v\)/],
            ['automation inside snoise', 'let m = midi(channel: 3)\nreturn map(snoise(m), vec2(0, 1), vec2(0, 10))', /snoise\(m\)/],
            ['let-bound nested snoise alias direct', 'let v = 0.4\nlet s = snoise(sin(v))\nreturn map(s, vec2(0, 1), vec2(0, 10))', /map\(s,/],
            ['let-bound nested snoise alias inline', 'let v = 0.4\nlet s = snoise(sin(v))\nreturn { c: map(s, vec2(0, 1), vec2(0, 10)) }', /map\(s,/],
            ['non-finite Infinity direct', 'let v = 1 / 0\nreturn map(snoise(v), vec2(0, 1), vec2(0, 10))', /snoise\(v\)/],
            ['non-finite NaN inline', 'let v = 0 / 0\nreturn { c: map(snoise(v), vec2(0, 1), vec2(0, 10)) }', /snoise\(v\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = program(`search synth\n${body}\nrender(o0)`)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})

describe('detached snoise inputs in map ranges', () => {
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => inline ? '{ /* prop */ c: ' + expr + ' }' : expr
        const values = text => {
            const args = readMap(text, inline).args
            return [args[0].value, ...args[1].args[0].args.map(arg => arg.value),
                ...args[2].args[1].args.map(arg => arg.value)]
        }
        for (const [name, body] of [
            ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
            ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('restores both ranges of ' + shape + ' ' + name + ' returns', () => {
                const statement = 'return /* root */ ' + wrap(
                    'map(0.5, vec2(/* from */ snoise(/* base */ v), 1), vec2(0, /* to */ snoise(u, v, 3, 4)))')
                const compiled = program('search synth\nlet v = 0.4\nlet u = 2\n' +
                    body.replace('RETURN', statement) + '\nrender(o0)')
                const live = unparse(compiled)
                assert.deepEqual(values(live.replace('v = 0.4', 'v = 0.7')), [0.5, 0.7, 2, 0.7, 3, 4])
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'u') })
                assert.deepEqual(values(partial.replace('u = 2', 'u = 3')), [0.5, 0.4, 3, 0.4, 3, 4])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(values(saved), [0.5, 0.4, 2, 0.4, 3, 4])
                for (const marker of statement.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                const reopened = program(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            })
        }

        const statement = component => 'return ' + wrap('map(0.5, vec2(0, 1), vec2(0, ' + component + '))')

        it('matches ' + shape + ' range agreement across skipped and active uses', () => {
            const save = value => {
                const compiled = program('search synth\nlet v = 0.4\npart p { if (true) { ' +
                    statement('snoise(v)') + ' } }\nmaybe(0) { use(p, _id: "first") }\nlet v = ' +
                    value + '\nuse(p, _id: "last")\nrender(o0)')
                return unparse({ ...compiled, vars: [] })
            }
            assert.match(save(0.4), /snoise\(0\.4\)/)
            assert.match(save(0.7), /snoise\(v\)/)
        })

        it('keeps only conflicting range arguments attached in ' + shape + ' parts', () => {
            for (const value of ['3', '1 / 0']) {
                const compiled = program('search synth\nlet v = 0.4\nlet u = 2\npart p { if (true) { ' +
                    statement('snoise(v, u)') + ' } }\nmaybe(0) { use(p, _id: "first") }\nlet u = ' +
                    value + '\nuse(p, _id: "last")\nrender(o0)')
                assert.match(unparse({ ...compiled, vars: [] }), /snoise\(0\.4, u\)/)
            }
        })

        it('keeps ' + shape + ' source-free ranges and honors visible lets', () => {
            const compiled = program('search synth\nlet v = 0.4\n' + statement('snoise(1, v)') + '\nrender(o0)')
            const saved = unparse({ ...stripSources(compiled), vars: [], ast: undefined })
            assert.equal(readMap(saved, inline).args[2].args[1].args[1].value, 0.4)
            assert.match(unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['v'] }), /snoise\(1, v\)/)
        })

        it('preserves ' + shape + ' local names, non-finite inputs and unsupported range calls', () => {
            for (const body of [
                'if (true) { let v = 0.7\n' + statement('snoise(v)') + ' }',
                'let v = 1 / 0\n' + statement('snoise(v)'),
                statement('snoise(x: v)'), statement('snoise(v, 1, 2, 3, 4)'),
                statement('sin(snoise(v))'), statement('snoise(sin(v))'), statement('snoise(snoise(v))')
            ]) {
                const compiled = program('search synth\nlet v = 0.4\n' + body + '\nrender(o0)')
                assert.match(unparse({ ...compiled, vars: [] }), /(?:snoise|sin)\((?:x: )?v\b/)
            }
        })
    }
})

describe('detached scalar ranges with snoise map inputs', () => {
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => inline ? '{ /* prop */ c: ' + expr + ' }' : expr
        const values = text => {
            const args = readMap(text, inline).args
            return [...args[0].args.map(arg => arg.value), args[1].args[0].value, args[2].args[1].value]
        }
        for (const [name, body] of [
            ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
            ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('restores both ranges of ' + shape + ' ' + name + ' returns', () => {
                const statement = 'return /* root */ ' + wrap(
                    'map(snoise(/* x */ v, u, 3, 4), vec2(/* from */ v, 1), vec2(0, /* to */ u))')
                const compiled = program('search synth\nlet v = 0.4\nlet u = 2\n' +
                    body.replace('RETURN', statement) + '\nrender(o0)')
                const live = unparse(compiled)
                assert.deepEqual(values(live.replace('v = 0.4', 'v = 0.7')), [0.7, 2, 3, 4, 0.7, 2])
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'u') })
                assert.deepEqual(values(partial.replace('u = 2', 'u = 3')), [0.4, 3, 3, 4, 0.4, 3])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(values(saved), [0.4, 2, 3, 4, 0.4, 2])
                for (const marker of statement.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                const reopened = program(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            })
        }

        const statement = 'return ' + wrap('map(snoise(x), vec2(v, 1), vec2(0, u))')
        const build = body => program('search synth\nlet x = 0.8\nlet v = 0.4\nlet u = 2\n' + body + '\nrender(o0)')

        it('keeps shared ' + shape + ' inputs and range components independent', () => {
            const part = 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => unparse({ ...build(part + 'let ' + decl + '\nuse(p, _id: "last")'), vars: [] })
            assert.match(shared('v = 0.4'), /map\(snoise\(0\.8\), vec2\(0\.4, 1\), vec2\(0, 2\)\)/)
            assert.match(shared('v = 0.7'), /map\(snoise\(0\.8\), vec2\(v, 1\), vec2\(0, 2\)\)/)
            assert.match(shared('x = 0.7'), /map\(snoise\(x\), vec2\(0\.4, 1\), vec2\(0, 2\)\)/)
        })

        it('keeps ' + shape + ' source-free ranges and honors visible and local lets', () => {
            const compiled = build(statement)
            const saved = unparse({ ...stripSources(compiled), vars: [], ast: undefined })
            assert.deepEqual(values(saved), [0.8, 0.4, 2])
            assert.equal(unparse(program(saved)), saved)
            assert.match(unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['v'] }), /vec2\(v, 1\)/)
            const local = build('if (true) { let v = 0.7\n' + statement + ' }')
            assert.match(unparse({ ...local, vars: [] }), /vec2\(v, 1\)/)
        })

        it('leaves unsupported ' + shape + ' inputs and non-finite ranges attached', () => {
            for (const input of ['snoise(x: x)', 'snoise(x, 1, 2, 3, 4)', 'snoise(sin(x))']) {
                const compiled = build(statement.replace('snoise(x)', input))
                assert.match(unparse({ ...compiled, vars: [] }), /vec2\(v, 1\)/)
            }
            assert.match(unparse({ ...build('let v = 1 / 0\n' + statement), vars: [] }), /vec2\(v, 1\)/)
        })
    }
})

describe('detached vec2 aliases with positional map signals', () => {
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => inline ? '{ /* prop */ c: ' + expr + ' }' : expr
        const values = text => {
            const args = readMap(text, inline).args
            return args.map(arg => arg.args?.map(field => field.value))
        }
        const build = body => program('search synth\nlet x = 0.8\nlet v = 0.4\nlet r = vec2(1, 2)\n' + body + '\nrender(o0)')
        for (const [signal, range, expected] of [
            ['sin', '/* low */ r, vec2(0, /* high */ v)', v => [[1, 2], [0, v]]],
            ['snoise', 'vec2(/* low */ v, 1), /* high */ r', v => [[v, 1], [1, 2]]]
        ]) {
            const stmt = 'return ' + wrap('map(' + signal + '(/* input */ x), ' + range + ')')
            for (const [label, body] of [
                ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['skipped', 'maybe(0) { RETURN }'],
                ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
            ]) {
                it('restores ' + shape + ' ' + signal + ' ranges in ' + label + ' returns', () => {
                    const compiled = build(body.replace('RETURN', stmt))
                    const live = unparse(compiled)
                    assert.deepEqual(values(live.replace('v = 0.4', 'v = 0.7')), [[0.8], ...expected(0.7)])
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'x') })
                    assert.deepEqual(values(partial.replace('x = 0.8', 'x = 0.6')), [[0.6], ...expected(0.4)])
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(values(saved), [[0.8], ...expected(0.4)])
                    for (const marker of stmt.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                })
            }
            it('retains visible ' + shape + ' ranges in ' + signal + ' returns without source', () => {
                const compiled = build(stmt)
                const detached = { ...stripSources(compiled), vars: [], ast: undefined }
                const saved = unparse(detached)
                assert.deepEqual(values(saved), [[0.8], ...expected(0.4)])
                assert.equal(unparse(program(saved)), saved)
                assert.match(unparse(detached, {}, { visibleLets: ['r'] }), /\br\b/)
            })
        }


        it('restores ' + shape + ' whole aliases with a literal opposite range', () => {
            for (const [expr, expected] of [
                ['map(cos(x), r, vec2(0, 10))', [[0.8], [1, 2], [0, 10]]],
                ['map(snoise(x, 2), vec2(0, 1), r)', [[0.8, 2], [0, 1], [1, 2]]]
            ]) {
                const compiled = build('return ' + wrap(expr))
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(values(saved), expected)
                assert.equal(unparse(program(saved)), saved)
            }
        })

        const statement = 'return ' + wrap('map(snoise(x), r, vec2(0, v))')
        it('preserves ' + shape + ' visible and local range aliases while detaching independent values', () => {
            const compiled = build(statement)
            const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'r') })
            assert.deepEqual(values(partial.replace('vec2(1, 2)', 'vec2(2, 4)')), [[0.8], [2, 4], [0, 0.4]])
            const local = build('if (true) { let r = vec2(3, 4)\n' + statement + ' }')
            assert.match(unparse({ ...local, vars: [] }), /map\(snoise\(0\.8\), r, vec2\(0, 0\.4\)\)/)
        })

        it('preserves ' + shape + ' shared agreement across active and skipped uses', () => {
            const part = 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => unparse({ ...build(part + 'let ' + decl + '\nuse(p, _id: "last")'), vars: [] })
            assert.match(shared('r = vec2(1, 2)'), /map\(snoise\(0\.8\), vec2\(1, 2\), vec2\(0, 0\.4\)\)/)
            assert.match(shared('x = 0.7'), /map\(snoise\(x\), vec2\(1, 2\), vec2\(0, 0\.4\)\)/)
            assert.match(shared('r = vec2(3, 4)'), /map\(snoise\(0\.8\), r, vec2\(0, 0\.4\)\)/)
            assert.match(shared('v = 0.7'), /map\(snoise\(0\.8\), vec2\(1, 2\), vec2\(0, v\)\)/)
        })

        it('excludes ' + shape + ' malformed signals, named inputs and unsupported ranges', () => {
            for (const expr of [
                'map(sin(x: x), r, vec2(0, v))', 'map(sin(x, v), r, vec2(0, v))',
                'map(snoise(x), r, vec2(0, v), true)', 'map(snoise(x), r, vec3(0, v, 1))',
                'map(snoise(x), r, vec2(0, 1 / 0))', 'map(snoise(x), r, vec2(0, abs(sin(v))))'
            ]) {
                const compiled = build('return ' + wrap(expr))
                assert.match(unparse({ ...compiled, vars: [] }), /\br\b/)
            }
        })
    }
})

describe('detached scalar-backed vec2 aliases with positional map signals', () => {
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => inline ? '{ /* prop */ c: ' + expr + ' }' : expr
        const values = text => {
            const args = readMap(text, inline).args
            return args.map(arg => arg.args?.map(field => field.value))
        }
        const build = body => program('search synth\nlet x = 0.8\nlet v = 0.4\nlet r = vec2(v, 2)\n' + body + '\nrender(o0)')
        for (const [signal, range, expected] of [
            ['sin', '/* low */ r, vec2(0, /* high */ 10)', v => [[v, 2], [0, 10]]],
            ['snoise', 'vec2(/* low */ 0, 1), /* high */ r', v => [[0, 1], [v, 2]]]
        ]) {
            const stmt = 'return ' + wrap('map(' + signal + '(/* input */ x), ' + range + ')')
            for (const [label, body] of [
                ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['skipped', 'maybe(0) { RETURN }'],
                ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
            ]) {
                it('restores ' + shape + ' ' + signal + ' ranges in ' + label + ' returns', () => {
                    const compiled = build(body.replace('RETURN', stmt))
                    const live = unparse(compiled)
                    assert.deepEqual(values(live.replace('v = 0.4', 'v = 0.7')), [[0.8], ...expected(0.7)])
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'x') })
                    assert.deepEqual(values(partial.replace('x = 0.8', 'x = 0.6')), [[0.6], ...expected(0.4)])
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(values(saved), [[0.8], ...expected(0.4)])
                    for (const marker of stmt.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                })
            }
            it('retains visible ' + shape + ' ranges in ' + signal + ' returns without source', () => {
                const compiled = build(stmt)
                const detached = { ...stripSources(compiled), vars: [], ast: undefined }
                const saved = unparse(detached)
                assert.deepEqual(values(saved), [[0.8], ...expected(0.4)])
                assert.equal(unparse(program(saved)), saved)
                assert.match(unparse(detached, {}, { visibleLets: ['r'] }), /\br\b/)
            })
        }

        const statement = 'return ' + wrap('map(snoise(x), r, vec2(0, 10))')
        it('retains ' + shape + ' visible children without capturing a shadowed binding', () => {
            const keepV = compiled => unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v') })
            const partial = keepV(build(statement))
            assert.deepEqual(values(partial.replace('v = 0.4', 'v = 0.7')), [[0.8], [0.7, 2], [0, 10]])
            const child = build('if (true) { let v = 0.9\n' + statement + ' }')
            assert.deepEqual(values(keepV(child)), [[0.8], [0.4, 2], [0, 10]])
            const parent = build('if (true) { let r = vec2(3, 4)\n' + statement + ' }')
            assert.match(unparse({ ...parent, vars: [] }), /map\(snoise\(0\.8\), r, vec2\(0, 10\)\)/)
        })

        it('preserves ' + shape + ' shared range agreement across active and skipped uses', () => {
            const part = 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => unparse({ ...build(part + 'let ' + decl + '\nuse(p, _id: "last")'), vars: [] })
            assert.match(shared('r = vec2(v, 2)'), /map\(snoise\(0\.8\), vec2\(0\.4, 2\), vec2\(0, 10\)\)/)
            assert.match(shared('x = 0.7'), /map\(snoise\(x\), vec2\(0\.4, 2\), vec2\(0, 10\)\)/)
            assert.match(shared('r = vec2(3, 4)'), /map\(snoise\(0\.8\), r, vec2\(0, 10\)\)/)
        })

        it('excludes ' + shape + ' malformed signals, named inputs and unsupported ranges', () => {
            for (const expr of [
                'map(sin(x: x), r, vec2(0, 10))', 'map(sin(x, v), r, vec2(0, 10))',
                'map(snoise(x), r, vec2(0, 10), true)', 'map(snoise(x), r, vec3(0, v, 1))',
                'map(sin(x), r, vec2(0, sin(v, 1)))', 'map(snoise(x), r, vec2(0, snoise(sin(v))))',
                'map(snoise(x), r, vec2(0, 1 / 0))', 'map(snoise(x), r, vec2(0, abs(sin(v))))'
            ]) {
                const compiled = build('return ' + wrap(expr))
                assert.match(unparse({ ...compiled, vars: [] }), /\br\b/)
            }
        })
    }
})

describe('detached scalar lets in whole and inline vec2 map ranges', () => {
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => inline ? '{ c: ' + expr + ' }' : expr
        const build = body => program('search synth\nlet x = 0.8\nlet v = 0.4\nlet r = vec2(v, 1)\n' + body + '\nrender(o0)')
        const values = text => readMap(text, inline).args.map(arg => arg.args?.map(item => item.value) ?? arg.value)
        for (const [input, x] of [['x', 0.8], ['sin(x)', [0.8]], ['snoise(x)', [0.8]]]) {
            for (const reverse of [false, true]) {
                const ranges = reverse ? 'vec2(2, /* to */ v), /* from */ r' : '/* from */ r, vec2(2, /* to */ v)'
                const expected = v => [x, ...(reverse ? [[2, v], [v, 1]] : [[v, 1], [2, v]])]
                const statement = 'return ' + wrap('map(' + input + ', ' + ranges + ')')
                for (const [label, body] of [
                    ['active', statement], ['skipped', 'maybe(0) { ' + statement + ' }'],
                    ['skipped part', 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p) }']
                ]) {
                    it('restores ' + shape + ' ' + label + ' map with ' + input + ' and ' + ranges, () => {
                        const compiled = build(body)
                        const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v') })
                        assert.deepEqual(values(partial.replace('v = 0.4', 'v = 0.7')), expected(0.7))
                        const saved = unparse({ ...compiled, vars: [] })
                        assert.deepEqual(values(saved), expected(0.4))
                        for (const comment of ['/* from */', '/* to */']) assert.equal(saved.split(comment).length, 2)
                        const reopened = program(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                    })
                }
            }
        }

        const statement = 'return ' + wrap('map(sin(x), r, vec2(2, v))')
        it('keeps ' + shape + ' child references live without capturing shadowing declarations', () => {
            const compiled = build(statement)
            const live = unparse(compiled)
            assert.deepEqual(values(live.replace('v = 0.4', 'v = 0.7')), [[0.8], [0.7, 1], [2, 0.7]])
            const detached = { ...stripSources(compiled), vars: [], ast: undefined }
            const saved = unparse(detached)
            assert.deepEqual(values(saved), [[0.8], [0.4, 1], [2, 0.4]])
            assert.equal(unparse(program(saved)), saved)
            const local = build('if (true) { let v = 0.9\n' + statement + ' }')
            assert.deepEqual(values(unparse({ ...local, vars: [] })), [[0.8], [0.4, 1], [2, 0.9]])
        })

        it('retains ' + shape + ' shared values only where the active and skipped uses agree', () => {
            const part = 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => unparse({ ...build(part + 'let ' + decl + '\nuse(p, _id: "last")'), vars: [] })
            assert.match(shared('r = vec2(v, 1)'), /map\(sin\(0\.8\), vec2\(0\.4, 1\), vec2\(2, 0\.4\)\)/)
            assert.match(shared('r = vec2(3, 4)'), /map\(sin\(0\.8\), r, vec2\(2, 0\.4\)\)/)
            assert.match(shared('x = 0.7'), /map\(sin\(x\), vec2\(0\.4, 1\), vec2\(2, 0\.4\)\)/)
            assert.match(shared('v = 0.7'), /map\(sin\(0\.8\), vec2\(0\.4, 1\), vec2\(2, v\)\)/)
        })

        it('keeps ' + shape + ' independent range bindings and rejects mismatched names', () => {
            const compiled = build('let w = 0.6\nreturn ' + wrap('map(snoise(x), vec2(w, 2), r)'))
            const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
            assert.deepEqual(values(partial.replace('w = 0.6', 'w = 0.9')), [[0.8], [0.9, 2], [0.4, 1]])
            const result = findReturn(compiled).value
            const call = inline ? result.properties.c : result
            call.args[2]._varRef = 'other'
            assert.match(unparse({ ...compiled, vars: [] }), /, r\)/)
        })
    }
})

describe('detached scalar-backed vec2 alias opposite a signal component', () => {
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => inline ? '{ c: ' + expr + ' }' : expr
        const build = body => program('search synth\nlet x = 0.8\nlet v = 0.4\nlet r = vec2(v, 1)\n' + body + '\nrender(o0)')
        const values = text => readMap(text, inline).args.map(arg => arg.args?.map(item => item.args?.map(field => field.value) ?? item.value) ?? arg.value)
        for (const [input, x] of [['x', 0.8], ['sin(x)', [0.8]], ['snoise(x)', [0.8]]]) {
            for (const reverse of [false, true]) {
                const ranges = reverse ? 'vec2(2, snoise(/* to */ v)), /* from */ r' : '/* from */ r, vec2(2, sin(/* to */ v))'
                const expected = v => [x, ...(reverse ? [[2, [v]], [v, 1]] : [[v, 1], [2, [v]]])]
                const statement = 'return ' + wrap('map(' + input + ', ' + ranges + ')')
                for (const [label, body] of [
                    ['active', statement], ['skipped', 'maybe(0) { ' + statement + ' }'],
                    ['skipped part', 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p) }']
                ]) {
                    it('restores ' + shape + ' ' + label + ' map with ' + input + ' and ' + ranges, () => {
                        const compiled = build(body)
                        const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v') })
                        assert.deepEqual(values(partial.replace('v = 0.4', 'v = 0.7')), expected(0.7))
                        const saved = unparse({ ...compiled, vars: [] })
                        assert.deepEqual(values(saved), expected(0.4))
                        for (const comment of ['/* from */', '/* to */']) assert.equal(saved.split(comment).length, 2)
                        const reopened = program(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                    })
                }
            }
        }

        const statement = 'return ' + wrap('map(snoise(x), r, vec2(2, sin(v)))')
        it('respects ' + shape + ' live children, local shadows and source-free returns', () => {
            const compiled = build(statement)
            const live = unparse(compiled)
            assert.deepEqual(values(live.replace('v = 0.4', 'v = 0.7')), [[0.8], [0.7, 1], [2, [0.7]]])
            const saved = unparse({ ...stripSources(compiled), vars: [], ast: undefined })
            assert.deepEqual(values(saved), [[0.8], [0.4, 1], [2, [0.4]]])
            assert.equal(unparse(program(saved)), saved)
            const local = build('if (true) { let v = 0.9\n' + statement + ' }')
            assert.deepEqual(values(unparse({ ...local, vars: [] })), [[0.8], [0.4, 1], [2, [0.9]]])
        })

        it('preserves ' + shape + ' agreement for individual mixed range arguments', () => {
            const part = 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => unparse({ ...build(part + 'let ' + decl + '\nuse(p, _id: "last")'), vars: [] })
            assert.match(shared('r = vec2(v, 1)'), /map\(snoise\(0\.8\), vec2\(0\.4, 1\), vec2\(2, sin\(0\.4\)\)\)/)
            assert.match(shared('r = vec2(3, 4)'), /map\(snoise\(0\.8\), r, vec2\(2, sin\(0\.4\)\)\)/)
            assert.match(shared('v = 0.7'), /map\(snoise\(0\.8\), vec2\(0\.4, 1\), vec2\(2, sin\(v\)\)\)/)
        })
    }
})

describe('detached map signal input aliases with literal ranges', () => {
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => inline ? '{ c: ' + expr + ' }' : expr
        const build = (signal, body) => program('search synth\nlet x = 0.8\nlet w = ' + signal + '\n' + body + '\nrender(o0)')
        const statement = 'return ' + wrap('map(/* input */ w, vec2(0, 1), vec2(2, 10))')
        const check = (text, name, args) => {
            const input = readMap(text, inline).args[0]
            assert.equal(input.type, 'Call')
            assert.equal(input.name, name)
            assert.deepEqual(input.args.map(arg => arg.value), args)
        }
        for (const [name, signal, expected] of [
            ['sin', 'sin(x)', x => [x]], ['snoise', 'snoise(1, x)', x => [1, x]]
        ]) {
            for (const [label, body] of [
                ['active', statement], ['branch', 'if (true) { ' + statement + ' }'],
                ['skipped', 'maybe(0) { ' + statement + ' }'],
                ['skipped part', 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p) }']
            ]) {
                it('restores ' + shape + ' ' + label + ' map with ' + signal, () => {
                    const compiled = build(signal, body)
                    const live = unparse(compiled)
                    check(live.replace('x = 0.8', 'x = 0.7'), name, expected(0.7))
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'x') })
                    check(partial.replace('x = 0.8', 'x = 0.6'), name, expected(0.6))
                    const saved = unparse({ ...compiled, vars: [] })
                    check(saved, name, expected(0.8))
                    assert.equal(saved.split('/* input */').length, 2)
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                })
            }
        }

        it('handles ' + shape + ' input aliases in source-free and locally shadowed returns', () => {
            const compiled = build('sin(x)', statement)
            const detached = { ...stripSources(compiled), vars: [], ast: undefined }
            const saved = unparse(detached)
            check(saved, 'sin', [0.8])
            assert.equal(unparse(program(saved)), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['w'] }), /\bw\b/)
            const shadow = build('sin(x)', 'if (true) { let x = 0.3\n' + statement + ' }')
            check(unparse({ ...shadow, vars: [] }), 'sin', [0.8])
            const local = build('sin(x)', 'if (true) { let w = cos(x)\n' + statement + ' }')
            assert.match(unparse({ ...local, vars: [] }), /input \*\/\s+w,/)
        })

        it('restores ' + shape + ' shared input aliases only when calls agree', () => {
            const part = 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = signal => unparse({ ...build('sin(x)', part + 'let w = ' + signal + '\nuse(p, _id: "last")'), vars: [] })
            assert.match(shared('sin(x)'), /input \*\/\s+sin\(0\.8\),/)
            assert.match(shared('sin(0.7)'), /input \*\/\s+w,/)
            assert.match(shared('cos(x)'), /input \*\/\s+w,/)
        })

        it('excludes ' + shape + ' unsupported signal aliases and mismatched names', () => {
            for (const signal of ['sin(x, 1)', 'sin(x: x)', 'sin(cos(x))', 'snoise(1 / 0)', 'snoise(x, 1, 2, 3, 4)']) {
                const compiled = build(signal, statement)
                assert.match(unparse({ ...compiled, vars: [] }), /input \*\/\s+w,/, signal)
            }
            const compiled = build('sin(x)', statement)
            const result = findReturn(compiled).value
            const call = inline ? result.properties.c : result
            call.args[0]._varRef = 'other'
            assert.match(unparse({ ...compiled, vars: [] }), /input \*\/\s+w,/)
        })

        it('restricts ' + shape + ' detached map signal inputs to positional literal ranges', () => {
            for (const expr of [
                'map(w, vec2(0, 1), vec2(2, 10), true)', 'map(w, vec3(0, 1, 2), vec2(2, 10))',
                'map(w, vec2(0, 1), vec2(2, 1 / 0))', 'map(w, vec2(x: 0, y: 1), vec2(2, 10))'
            ]) {
                const compiled = build('sin(x)', 'return ' + wrap(expr))
                assert.match(unparse({ ...compiled, vars: [] }), /map\(w,/, expr)
            }
        })
    }
})

describe('detached map signal input aliases with whole literal vec2 ranges', () => {
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => 'return ' + (inline ? '{ c: ' + expr + ' }' : expr)
        const defs = 'search synth\nlet x = 0.8\nlet a = vec2(0, 1)\nlet b = vec2(2, 10)\n'
        const build = (signal, body) => program(defs + 'let w = ' + signal + '\n' + body + '\nrender(o0)')
        for (const fn of ['sin', 'snoise']) {
            for (const ranges of ['a, vec2(2, 10)', 'vec2(0, 1), b', 'a, b']) {
                const expr = wrap('map(/* keep */ w, ' + ranges + ')')
                for (const [phase, body] of [
                    ['active', expr], ['skipped', 'part p { if (true) { ' + expr + ' } }\nmaybe(0) { use(p) }']
                ]) {
                    it('restores ' + shape + ' ' + phase + ' ' + fn + ' input with ' + ranges, () => {
                        const compiled = build(fn + '(x)', body)
                        const live = unparse(compiled)
                        const partial = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name !== 'w') })
                        assert.ok(partial.replace(/\s+/g, ' ').includes(fn + '(x), ' + ranges))
                        const saved = unparse({ ...compiled, vars: [] })
                        const [input, from, to] = readMap(saved, inline).args
                        assert.equal(input.name, fn)
                        assert.equal(input.args[0].value, 0.8)
                        assert.deepEqual([from, to].map(r => [r.name, ...r.args.map(a => a.value)]),
                            [['vec2', 0, 1], ['vec2', 2, 10]])
                        assert.equal(saved.split('/* keep */').length, 2)
                        const reopened = program(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        assert.equal(unparse(compiled), live)
                    })
                }
            }
        }
        const call = wrap('map(w, a, b)')
        it('respects source-free and shadowed ' + shape + ' range aliases', () => {
            const compiled = build('sin(x)', call)
            const detached = { ...stripSources(compiled), ast: undefined, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, /map\(sin\(0\.8\), vec2\(0, 1\), vec2\(2, 10\)\)/)
            assert.equal(unparse(program(saved)), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['w', 'b'] }), /map\(w, vec2\(0, 1\), b\)/)
            const local = build('sin(x)', 'if (true) { let a = vec2(1, 3)\n' + call + ' }')
            assert.match(unparse({ ...local, vars: [] }), /map\(sin\(0\.8\), a, vec2\(2, 10\)\)/)
            const shadow = build('sin(x)', 'if (true) { let x = 0.3\n' + call + ' }')
            assert.match(unparse({ ...shadow, vars: [] }), /map\(sin\(0\.8\), vec2\(0, 1\), vec2\(2, 10\)\)/)
        })

        it('handles shared ' + shape + ' whole ranges without selecting conflicting values', () => {
            const part = 'part p { if (true) { ' + call + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const save = range => unparse({ ...build('sin(x)', part + range + '\nuse(p, _id: "last")'), vars: [] })
            assert.match(save(''), /map\(sin\(0\.8\), vec2\(0, 1\), vec2\(2, 10\)\)/)
            assert.match(save('let a = vec2(1, 3)'), /map\(sin\(0\.8\), a, vec2\(2, 10\)\)/)
        })

        it('preserves the agreed ' + shape + ' arguments across mixed range conflicts', () => {
            for (const [ranges, updated, pattern] of [
                ['a, vec2(2, 10)', 'let a = vec2(1, 3)', /map\(sin\(0\.8\), a, vec2\(2, 10\)\)/],
                ['vec2(0, 1), b', 'let b = vec2(2, 3)', /map\(sin\(0\.8\), vec2\(0, 1\), b\)/],
                ['a, b', 'let w = cos(x)', /map\(w, vec2\(0, 1\), vec2\(2, 10\)\)/]
            ]) {
                const expr = wrap('map(w, ' + ranges + ')')
                const part = 'part p { if (true) { ' + expr + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const compiled = build('sin(x)', part + updated + '\nuse(p, _id: "last")')
                assert.match(unparse({ ...compiled, vars: [] }), pattern)
            }
        })
        it('rejects malformed or mismatched ' + shape + ' whole ranges', () => {
            for (const range of ['vec3(0, 1, 2)', 'vec2(x: 0, y: 1)', 'vec2(0, 1 / 0)', 'vec2(0, sin(cos(x)))']) {
                const compiled = build('sin(x)', 'let a = ' + range + '\n' + call)
                assert.match(unparse({ ...compiled, vars: [] }), /map\(w, a, b\)/, range)
            }
            const compiled = build('sin(x)', call)
            const result = findReturn(compiled).value
            const map = inline ? result.properties.c : result
            map.args[1]._varRef = 'other'
            assert.match(unparse({ ...compiled, vars: [] }), /map\([^,]+, a, /)
        })
    }
})
