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

function readProp(text, key = 'c') {
    const active = program(text.replace('maybe(0)', 'maybe(1)'))
    return findReturn(active)?.value?.properties?.[key]
}

function stripSources(compiled) {
    const copy = structuredClone(compiled)
    for (const plan of copy.plans || []) delete plan.source
    return copy
}

describe('detached numeric arguments in math calls on inline oscillator min, max and seed properties', () => {
    const inlineCases = [
        {
            name: 'osc min sin(v)',
            expr: 'osc(min: sin(v))',
            field: 'min',
            fn: 'sin',
            expectSaved: /c: osc\(type: sine, min: sin\(0\.4\)\)/
        },
        {
            name: 'osc max pow(v, 2)',
            expr: 'osc(max: pow(v, 2))',
            field: 'max',
            fn: 'pow',
            expectSaved: /c: osc\(type: sine, max: pow\(0\.4, 2\)\)/
        },
        {
            name: 'osc seed cos(v)',
            expr: 'osc(seed: cos(v))',
            field: 'seed',
            fn: 'cos',
            expectSaved: /c: osc\(type: sine, seed: cos\(0\.4\)\)/
        }
    ]

    for (const entry of inlineCases) {
        it(`retains detached scalar alias in direct compiled object return ${entry.name} with and without source`, () => {
            const compiled = program([
                'search synth',
                'let v = 0.4',
                `return { c: ${entry.expr} }`,
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            assert.equal(readProp(live.replace('let v = 0.4', 'let v = 0.75'))?.[entry.field]?.args?.[0]?.value, 0.75)

            const detached = structuredClone(compiled)
            detached.vars = []
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            const prop = findReturn(reopened)?.value?.properties?.c
            assert.equal(prop?.type, 'Oscillator')
            assert.equal(prop?.[entry.field]?.type, 'Call')
            assert.equal(prop?.[entry.field]?.name, entry.fn)
            assert.equal(prop?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(prop?.[entry.field]?.args?.[0]?.value, 0.4)
            assert.equal(unparse(reopened), saved)

            const noSource = stripSources(compiled)
            noSource.vars = []
            const noSourceSaved = unparse(noSource)
            assert.match(noSourceSaved, entry.expectSaved)
            assert.doesNotMatch(noSourceSaved, /\bv\b/)
            assert.equal(readProp(noSourceSaved)?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(readProp(noSourceSaved)?.[entry.field]?.args?.[0]?.value, 0.4)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`retains detached scalar alias in if (true) and maybe(1) object return ${entry.name} with comments`, () => {
            const branched = program([
                'search synth',
                'let v = 0.4',
                'if (true) {',
                `  return { c: ${entry.expr} }`,
                '}',
                'render(o0)'
            ].join('\n'))
            const branchSaved = unparse({ ...branched, vars: [] })
            assert.match(branchSaved, entry.expectSaved)
            assert.doesNotMatch(branchSaved, /\bv\b/)
            assert.equal(readProp(branchSaved)?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(readProp(branchSaved)?.[entry.field]?.args?.[0]?.value, 0.4)
            assert.equal(unparse(program(branchSaved)), branchSaved)

            const structured = program([
                'search synth',
                'let v = 0.4',
                'maybe(1) {',
                '  // before return',
                `  return /* root */ { /* prop */ c: /* call */ ${entry.expr} /* end */ }`,
                '}',
                'render(o0)'
            ].join('\n'))
            const saved = unparse({ ...structured, vars: [] })
            assert.doesNotMatch(saved, /\bv\b/)
            for (const marker of ['// before return', '/* root */', '/* prop */', '/* call */', '/* end */']) {
                assert.equal(saved.split(marker).length, 2, marker)
            }
            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.properties?.c?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(findReturn(reopened)?.value?.properties?.c?.[entry.field]?.args?.[0]?.value, 0.4)
            assert.deepEqual(reopened.compileDecisions, structured.compileDecisions)
            assert.equal(unparse(reopened), saved)
            assert.match(unparse({ ...structured, vars: [] }, {}, { visibleLets: ['v'] }), /\bv\b/)
        })

        it(`retains detached scalar alias in skipped maybe(0) object return ${entry.name} without taking branch`, () => {
            const compiled = program([
                'search synth',
                'let v = 0.4',
                'maybe(0) {',
                '  // skipped before',
                `  return /* skipped root */ { /* prop */ c: ${entry.expr} }`,
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            assert.equal(readProp(live.replace('let v = 0.4', 'let v = 0.65'))?.[entry.field]?.args?.[0]?.value, 0.65)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.doesNotMatch(saved, /\bv\b/)
            for (const marker of ['// skipped before', '/* skipped root */', '/* prop */']) {
                assert.equal(saved.split(marker).length, 2, marker)
            }

            const reopened = program(saved)
            assert.deepEqual(reopened.plans[0].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            const enabledProp = readProp(saved)
            assert.equal(enabledProp?.type, 'Oscillator')
            assert.equal(enabledProp?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(enabledProp?.[entry.field]?.args?.[0]?.value, 0.4)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves partial visibility, signed zero, combined controls, automation aliases, and inner comments', () => {
        const partial = program([
            'search synth',
            'let v = 0.4',
            'let u = 2',
            'return { c: osc(max: pow(v, u)) }',
            'render(o0)'
        ].join('\n'))
        const partialSaved = unparse({ ...partial, vars: partial.vars.filter(x => x.name === 'u') })
        assert.match(partialSaved, /c: osc\(type: sine, max: pow\(0\.4, u\)\)/)
        assert.doesNotMatch(partialSaved, /\bv\b/)
        assert.deepEqual(readProp(partialSaved.replace('let u = 2', 'let u = 3'))?.max?.args?.map(a => a.value), [0.4, 3])

        const partialNoSource = stripSources(partial)
        partialNoSource.vars = partialNoSource.vars.filter(x => x.name === 'u')
        assert.match(unparse(partialNoSource), /c: osc\(type: sine, max: pow\(0\.4, u\)\)/)

        // Combined enum, automation alias, and all min/max/seed math controls
        const mixed = program([
            'search synth',
            'let k = oscKind.tri',
            'let a = 0.2',
            'let b = 0.8',
            'let s = 3',
            'let m = midi(channel: 3)',
            'return { c: osc(type: k, min: sin(a), max: min(b, 1), speed: m, seed: floor(s)) }',
            'render(o0)'
        ].join('\n'))
        const mixedSaved = unparse({ ...mixed, vars: [] })
        assert.match(mixedSaved, /c: osc\(type: tri, min: sin\(0\.2\), max: min\(0\.8, 1\), speed: midi\(channel: 3\), seed: floor\(3\)\)/)
        assert.equal(unparse(program(mixedSaved)), mixedSaved)

        const mixedNoSource = stripSources(mixed)
        mixedNoSource.vars = []
        const mixedNoSourceSaved = unparse(mixedNoSource)
        assert.match(mixedNoSourceSaved, /min: sin\(0\.2\)/)
        assert.match(mixedNoSourceSaved, /max: min\(0\.8, 1\)/)
        assert.match(mixedNoSourceSaved, /seed: floor\(3\)/)
        assert.equal(readProp(mixedNoSourceSaved)?.speed?.type, 'Midi')

        // Signed zero preserved losslessly
        const negZero = program([
            'search synth',
            'let v = -0',
            'return { c: osc(min: sin(v)) }',
            'render(o0)'
        ].join('\n'))
        const negZeroSaved = unparse({ ...negZero, vars: [] })
        assert.match(negZeroSaved, /c: osc\(type: sine, min: sin\(-0\)\)/)
        assert.ok(Object.is(readProp(negZeroSaved)?.min?.args?.[0]?.value, -0))

        // Inner field and math argument comments preserved in part return
        const commented = program([
            'search synth',
            'let v = 0.4',
            'part p {',
            '  if (true) {',
            '    return { /* p */ c: osc(/* t */ type: tri, /* s */ seed: /* fn */ cos(/* arg */ v)) }',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const commentSaved = unparse({ ...commented, vars: [] })
        for (const marker of ['/* p */', '/* t */', '/* s */', '/* fn */', '/* arg */']) {
            assert.equal(commentSaved.split(marker).length, 2, marker)
        }
        assert.doesNotMatch(commentSaved, /\bv\b/)
        assert.equal(readProp(commentSaved)?.seed?.args?.[0]?.value, 0.4)
        assert.equal(unparse(program(commentSaved)), commentSaved)
    })

    it('preserves local shadowing lets and shared-part consensus across live and skipped uses', () => {
        const shadowed = program([
            'search synth',
            'let v = 0.4',
            'maybe(1) {',
            '  if (false) { return { c: osc(min: sin(v)) } }',
            '  let v = 0.9',
            '  return { c: osc(min: sin(v)) }',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSaved = unparse({ ...shadowed, vars: [] })
        assert.match(shadowSaved, /if \(false\) \{\s*return \{c: osc\(type: sine, min: sin\(0\.4\)\)\}/)
        assert.match(shadowSaved, /let v = 0\.9[\s\S]*return \{c: osc\(type: sine, min: sin\(v\)\)\}/)
        assert.equal(unparse(program(shadowSaved)), shadowSaved)

        const shadowedSkipped = program([
            'search synth',
            'let v = 0.4',
            'maybe(0) {',
            '  if (false) { return { c: osc(seed: cos(v)) } }',
            '  let v = 0.9',
            '  return { c: osc(seed: cos(v)) }',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSkippedSaved = unparse({ ...shadowedSkipped, vars: [] })
        assert.match(shadowSkippedSaved, /if \(false\) \{\s*return \{c: osc\(type: sine, seed: cos\(0\.4\)\)\}/)
        assert.match(shadowSkippedSaved, /let v = 0\.9[\s\S]*return \{c: osc\(type: sine, seed: cos\(v\)\)\}/)
        assert.deepEqual(program(shadowSkippedSaved).plans[0].then, [])

        // Partial argument agreement across skipped and live part uses
        const partialShared = program([
            'search synth',
            'let a = 0.4',
            'let b = 2',
            'part p { if (true) { return { c: osc(max: pow(a, b), seed: cos(a)) } } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let b = 3',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const partialSharedSaved = unparse({ ...partialShared, vars: [] })
        assert.match(partialSharedSaved, /c: osc\(type: sine, max: pow\(0\.4, b\), seed: cos\(0\.4\)\)/)
        assert.doesNotMatch(partialSharedSaved, /\ba\b/)

        // Matching consensus across skipped and live part uses
        const matchingShared = program([
            'search synth',
            'let v = 0.4',
            'part p { if (true) { return { c: osc(seed: cos(v)) } } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...matchingShared, vars: [] })
        assert.match(matchSaved, /c: osc\(type: sine, seed: cos\(0\.4\)\)/)
        assert.doesNotMatch(matchSaved, /\bv\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)

        // Signed-zero disagreement refuses detachment
        const zeroConflict = program([
            'search synth',
            'let v = 0',
            'part p { if (true) { return { c: osc(min: sin(v)) } } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = -0',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...zeroConflict, vars: [] }), /c: osc\(type: sine, min: sin\(v\)\)/)

        // Finite vs non-finite disagreement refuses detachment
        const nonFiniteConflict = program([
            'search synth',
            'let v = 0.4',
            'part p { if (true) { return { c: osc(seed: cos(v)) } } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = 1 / 0',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /c: osc\(type: sine, seed: cos\(v\)\)/)
    })

    it('excludes nested objects, named or deeper math, other controls, nested automations, and aliases', () => {
        const excluded = [
            ['nested object osc min', 'let v = 0.4\nreturn { outer: { c: osc(min: sin(v)) } }', /min: sin\(v\)/],
            ['nested object osc max', 'let v = 0.4\nreturn { outer: { c: osc(max: pow(v, 2)) } }', /max: pow\(v, 2\)/],
            ['nested object osc seed', 'let v = 0.4\nreturn { outer: { c: osc(seed: cos(v)) } }', /seed: cos\(v\)/],
            ['nested object skipped', 'let v = 0.4\nmaybe(0) { return { outer: { c: osc(min: sin(v)) } } }', /min: sin\(v\)/],
            ['named math unary', 'let v = 0.4\nreturn { c: osc(min: sin(x: v)) }', /min: sin\(x: v\)/],
            ['named math binary', 'let v = 0.4\nreturn { c: osc(max: pow(a: v, b: 2)) }', /max: pow\(a: v, b: 2\)/],
            ['deeper math call', 'let v = 0.4\nreturn { c: osc(min: sin(cos(v))) }', /min: sin\(cos\(v\)\)/],
            ['deeper binary call', 'let v = 0.4\nreturn { c: osc(max: pow(abs(v), 2)) }', /max: pow\(abs\(v\), 2\)/],
            ['wrong arity unary', 'let v = 0.4\nreturn { c: osc(seed: cos(v, 1)) }', /seed: cos\(v, 1\)/],
            ['wrong arity binary', 'let v = 0.4\nreturn { c: osc(max: pow(v)) }', /max: pow\(v\)/],
            ['named snoise', 'let v = 0.4\nreturn { c: osc(min: snoise(x: v)) }', /min: snoise\(x: v\)/],
            ['deeper snoise', 'let v = 0.4\nreturn { c: osc(speed: abs(snoise(v))) }', /speed: abs\(snoise\(v\)\)/],
            ['nested object snoise', 'let v = 0.4\nreturn { outer: { c: osc(seed: snoise(v)) } }', /seed: snoise\(v\)/],
            ['nested audio channel control', 'let v = 2\nreturn { c: osc(min: audio(band: mid, channel: floor(v))) }', /channel: floor\(v\)/],
            ['nested midi channel control', 'let v = 2\nreturn { c: osc(max: midi(channel: floor(v))) }', /channel: floor\(v\)/],
            ['non-finite midi sensitivity control', 'let v = 1 / 0\nreturn { c: midi(channel: 2, sensitivity: sin(v)) }', /sensitivity: sin\(v\)/],
            ['nested osc in audio prop', 'let v = 0.4\nreturn { c: audio(band: mid, min: osc(min: sin(v))) }', /min: sin\(v\)/],
            ['nested osc in midi prop', 'let v = 0.4\nreturn { c: midi(channel: 2, max: osc(seed: cos(v))) }', /seed: cos\(v\)/],
            ['non-finite Infinity', 'let v = 1 / 0\nreturn { c: osc(min: sin(v)) }', /min: sin\(v\)/],
            ['non-finite NaN', 'let v = 0 / 0\nreturn { c: osc(seed: cos(v)) }', /seed: cos\(v\)/],
            ['math-call alias', 'let v = 0.4\nlet s = sin(v)\nreturn { c: osc(min: s) }', /min: s\)/],
            ['osc alias', 'let v = 0.4\nlet o = osc(min: sin(v))\nreturn { c: o }', /min: sin\(v\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = program(`search synth\n${body}\nrender(o0)`)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }

        // Preserves existing inline automation alias returns
        const existingAlias = program('search synth\nlet m = midi(channel: 3)\nreturn { c: osc(min: m) }\nrender(o0)')
        assert.match(unparse({ ...existingAlias, vars: [] }), /c: osc\(type: sine, min: midi\(channel: 3\)\)/)
    })
})
