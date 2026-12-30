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

describe('detached numeric arguments in math calls on direct oscillator min, max and seed returns', () => {
    const directCases = [
        {
            name: 'osc min sin(v)',
            expr: 'osc(min: sin(v))',
            field: 'min',
            fn: 'sin',
            expectSaved: /return osc\(type: sine, min: sin\(0\.4\)\)/
        },
        {
            name: 'osc max pow(v, 2)',
            expr: 'osc(max: pow(v, 2))',
            field: 'max',
            fn: 'pow',
            expectSaved: /return osc\(type: sine, max: pow\(0\.4, 2\)\)/
        },
        {
            name: 'osc seed cos(v)',
            expr: 'osc(seed: cos(v))',
            field: 'seed',
            fn: 'cos',
            expectSaved: /return osc\(type: sine, seed: cos\(0\.4\)\)/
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
            assert.equal(retVal?.type, 'Oscillator')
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
            assert.equal(findReturn(enabled)?.value?.type, 'Oscillator')
            assert.equal(findReturn(enabled)?.value?.[entry.field]?.args?.[0]?.type, 'Number')
            assert.equal(findReturn(enabled)?.value?.[entry.field]?.args?.[0]?.value, 0.4)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves partial visibility, signed zero, combined controls, automation aliases, and inner comments', () => {
        // Partial visibility inside a binary math call (source and source-free)
        const partial = program([
            'search synth',
            'let v = 0.4',
            'let w = 2',
            'return osc(max: pow(v, w))',
            'render(o0)'
        ].join('\n'))
        const partialDetached = { ...partial, vars: partial.vars.filter(x => x.name === 'w') }
        const partialSaved = unparse(partialDetached)
        assert.match(partialSaved, /return osc\(type: sine, max: pow\(0\.4, w\)\)/)
        assert.doesNotMatch(partialSaved, /\bv\b/)
        const partialEdited = program(partialSaved.replace('let w = 2', 'let w = 3'))
        assert.equal(findReturn(partialEdited)?.value?.max?.args?.[0]?.value, 0.4)
        assert.equal(findReturn(partialEdited)?.value?.max?.args?.[1]?.value, 3)

        const partialNoSource = stripSources(partial)
        partialNoSource.vars = partialNoSource.vars.filter(x => x.name === 'w')
        assert.match(unparse(partialNoSource), /return osc\(type: sine, max: pow\(0\.4, w\)\)/)

        // Combined enum, automation alias, and all min/max/seed math controls
        const mixed = program([
            'search synth',
            'let k = oscKind.tri',
            'let a = 0.2',
            'let b = 0.8',
            'let s = 3',
            'let m = midi(channel: 3)',
            'return osc(type: k, min: sin(a), max: min(b, 1), speed: m, seed: floor(s))',
            'render(o0)'
        ].join('\n'))
        const mixedSaved = unparse({ ...mixed, vars: [] })
        assert.match(mixedSaved, /return osc\(type: tri, min: sin\(0\.2\), max: min\(0\.8, 1\), speed: midi\(channel: 3\), seed: floor\(3\)\)/)
        assert.equal(unparse(program(mixedSaved)), mixedSaved)

        // Source-free with adjacent automation alias
        const mixedNoSource = stripSources(mixed)
        mixedNoSource.vars = []
        const mixedNoSourceSaved = unparse(mixedNoSource)
        assert.match(mixedNoSourceSaved, /min: sin\(0\.2\)/)
        assert.match(mixedNoSourceSaved, /max: min\(0\.8, 1\)/)
        assert.match(mixedNoSourceSaved, /seed: floor\(3\)/)
        assert.equal(findReturn(program(mixedNoSourceSaved))?.value?.speed?.type, 'Midi')

        // Signed zero preserved losslessly
        const negZero = program([
            'search synth',
            'let v = -0',
            'return osc(min: sin(v))',
            'render(o0)'
        ].join('\n'))
        const negZeroSaved = unparse({ ...negZero, vars: [] })
        assert.match(negZeroSaved, /return osc\(type: sine, min: sin\(-0\)\)/)
        assert.ok(Object.is(findReturn(program(negZeroSaved))?.value?.min?.args?.[0]?.value, -0))

        // Inner field and math argument comments preserved
        const commented = program([
            'search synth',
            'let v = 0.4',
            'part p {',
            '  if (true) {',
            '    return osc(/* t */ type: tri, /* s */ seed: /* fn */ cos(/* arg */ v))',
            '  }',
            '}',
            'use(p)',
            'render(o0)'
        ].join('\n'))
        const commentSaved = unparse({ ...commented, vars: [] })
        for (const marker of ['/* t */', '/* s */', '/* fn */', '/* arg */']) {
            assert.equal(commentSaved.split(marker).length, 2)
        }
        assert.match(commentSaved, /0\.4/)
        assert.doesNotMatch(commentSaved, /\bv\b/)
        assert.equal(findReturn(program(commentSaved))?.value?.seed?.args?.[0]?.value, 0.4)
        assert.equal(unparse(program(commentSaved)), commentSaved)
    })

    it('preserves local shadowing lets and shared-part consensus across live and skipped uses', () => {
        const shadowed = program([
            'search synth',
            'let v = 0.4',
            'maybe(1) {',
            '  if (false) { return osc(min: sin(v)) }',
            '  let v = 0.9',
            '  return osc(min: sin(v))',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSaved = unparse({ ...shadowed, vars: [] })
        assert.match(shadowSaved, /if \(false\) \{\s*return osc\(type: sine, min: sin\(0\.4\)\)/)
        assert.match(shadowSaved, /let v = 0\.9[\s\S]*return osc\(type: sine, min: sin\(v\)\)/)
        assert.equal(unparse(program(shadowSaved)), shadowSaved)

        const shadowedSkipped = program([
            'search synth',
            'let v = 0.4',
            'maybe(0) {',
            '  if (false) { return osc(seed: cos(v)) }',
            '  let v = 0.9',
            '  return osc(seed: cos(v))',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowSkippedSaved = unparse({ ...shadowedSkipped, vars: [] })
        assert.match(shadowSkippedSaved, /if \(false\) \{\s*return osc\(type: sine, seed: cos\(0\.4\)\)/)
        assert.match(shadowSkippedSaved, /let v = 0\.9[\s\S]*return osc\(type: sine, seed: cos\(v\)\)/)
        assert.deepEqual(program(shadowSkippedSaved).plans[0].then, [])

        // Partial argument agreement across skipped and live part uses
        const partialShared = program([
            'search synth',
            'let a = 0.4',
            'let b = 2',
            'part p { if (true) { return osc(max: pow(a, b)) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let b = 3',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const partialSharedSaved = unparse({ ...partialShared, vars: [] })
        assert.match(partialSharedSaved, /return osc\(type: sine, max: pow\(0\.4, b\)\)/)
        assert.doesNotMatch(partialSharedSaved, /\ba\b/)

        // Matching consensus across skipped and live part uses
        const matchingShared = program([
            'search synth',
            'let v = 0.4',
            'part p { if (true) { return osc(seed: cos(v)) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...matchingShared, vars: [] })
        assert.match(matchSaved, /return osc\(type: sine, seed: cos\(0\.4\)\)/)
        assert.doesNotMatch(matchSaved, /\bv\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)

        // Signed-zero disagreement refuses detachment
        const zeroConflict = program([
            'search synth',
            'let v = 0',
            'part p { if (true) { return osc(min: sin(v)) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = -0',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...zeroConflict, vars: [] }), /return osc\(type: sine, min: sin\(v\)\)/)

        // Finite vs non-finite disagreement refuses detachment
        const nonFiniteConflict = program([
            'search synth',
            'let v = 0.4',
            'part p { if (true) { return osc(seed: cos(v)) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = 1 / 0',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /return osc\(type: sine, seed: cos\(v\)\)/)
    })

    it('excludes nested objects, named or deeper math, other controls, nested automations, and aliases', () => {
        const excluded = [
            ['nested object osc min', 'let v = 0.4\nreturn { outer: { o: osc(min: sin(v)) } }', /min: sin\(v\)/],
            ['nested object osc max', 'let v = 0.4\nreturn { outer: { o: osc(max: pow(v, 2)) } }', /max: pow\(v, 2\)/],
            ['nested object osc seed', 'let v = 0.4\nreturn { outer: { o: osc(seed: cos(v)) } }', /seed: cos\(v\)/],
            ['nested object skipped', 'let v = 0.4\nmaybe(0) { return { outer: { o: osc(min: sin(v)) } } }', /min: sin\(v\)/],
            ['named math unary', 'let v = 0.4\nreturn osc(min: sin(x: v))', /min: sin\(x: v\)/],
            ['named math binary', 'let v = 0.4\nreturn osc(max: pow(a: v, b: 2))', /max: pow\(a: v, b: 2\)/],
            ['deeper math call', 'let v = 0.4\nreturn osc(min: sin(cos(v)))', /min: sin\(cos\(v\)\)/],
            ['deeper binary call', 'let v = 0.4\nreturn osc(max: pow(abs(v), 2))', /max: pow\(abs\(v\), 2\)/],
            ['wrong arity unary', 'let v = 0.4\nreturn osc(seed: cos(v, 1))', /seed: cos\(v, 1\)/],
            ['wrong arity binary', 'let v = 0.4\nreturn osc(max: pow(v))', /max: pow\(v\)/],
            ['named snoise', 'let v = 0.4\nreturn osc(min: snoise(x: v))', /min: snoise\(x: v\)/],
            ['excess snoise arguments', 'let v = 0.4\nreturn osc(offset: snoise(v, 1, 2, 3, 4))', /offset: snoise\(v, 1, 2, 3, 4\)/],
            ['deeper math in snoise', 'let v = 0.4\nreturn osc(max: snoise(sin(v)))', /max: snoise\(sin\(v\)\)/],
            ['non-finite snoise argument', 'let v = 1 / 0\nreturn osc(seed: snoise(v))', /seed: snoise\(v\)/],
            ['nested osc in audio', 'let v = 0.4\nreturn audio(band: mid, min: osc(min: sin(v)))', /min: sin\(v\)/],
            ['nested osc in midi', 'let v = 0.4\nreturn midi(channel: 2, max: osc(seed: cos(v)))', /seed: cos\(v\)/],
            ['nested audio channel control', 'let v = 2\nreturn osc(min: audio(band: mid, channel: floor(v)))', /channel: floor\(v\)/],
            ['non-finite midi sensitivity control', 'let v = 1 / 0\nreturn midi(channel: 2, sensitivity: sin(v))', /sensitivity: sin\(v\)/],
            ['non-finite Infinity', 'let v = 1 / 0\nreturn osc(min: sin(v))', /min: sin\(v\)/],
            ['non-finite NaN', 'let v = 0 / 0\nreturn osc(seed: cos(v))', /seed: cos\(v\)/],
            ['math-call alias', 'let v = 0.4\nlet c = sin(v)\nreturn osc(min: c)', /min: c\)/],
            ['osc alias', 'let v = 0.4\nlet o = osc(min: sin(v))\nreturn o', /min: sin\(v\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = program(`search synth\n${body}\nrender(o0)`)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }

        // Preserves existing detached oscillator alias returns
        const existingOsc = program('search synth\nlet o = osc(type: tri, min: 0.2, seed: 3)\nreturn o\nrender(o0)')
        assert.match(unparse({ ...existingOsc, vars: [] }), /return osc\(type: tri, min: 0\.2, seed: 3\)/)
    })
})

describe('snoise arguments in returned oscillator controls', () => {
    for (const [label, wrap] of [['direct', expr => expr], ['inline', expr => '{c: ' + expr + '}']]) {
        for (const [field, inputs] of [
            ['speed', 'v'], ['offset', 'v, 1'], ['min', 'v, 1, 2'], ['max', 'v, 1, 2, 3'], ['seed', 'v']
        ]) {
            const statement = 'return ' + wrap('osc(' + field + ': snoise(/* value */ ' + inputs + '))')
            for (const [name, body] of [
                ['compiled', 'RETURN'],
                ['branch', 'if (true) { RETURN }'],
                ['active', 'maybe(1) { RETURN }'],
                ['skipped', 'maybe(0) { RETURN }'],
                ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
            ]) {
                it('retains ' + label + ' ' + field + ' in ' + name + ' returns', () => {
                    const source = 'search synth\nlet v = 0.4\n' + body.replace('RETURN', statement) + '\nrender(o0)'
                    const compiled = program(source)
                    const read = text => {
                        const node = findReturn(program(text.replace('maybe(0)', 'maybe(1)'))).value
                        const call = (node.properties?.c ?? node)[field]
                        assert.equal(call.name, 'snoise')
                        assert.equal(call.args[0].type, 'Number')
                        return call.args[0].value
                    }
                    const live = unparse(compiled)
                    assert.equal(read(live.replace('v = 0.4', 'v = 0.7')), 0.7)
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.equal(read(saved), 0.4)
                    assert.equal(saved.split('/* value */').length, 2)
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                })
            }
        }

        it('retains only detached, agreed inputs in ' + label + ' oscillators', () => {
            const statement = 'return ' + wrap('osc(speed: snoise(v, u))')
            const compileBody = body => program('search synth\nlet v = 0.4\nlet u = 0.2\n' + body + '\nrender(o0)')
            const compiled = compileBody(statement)
            const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'u') })
            assert.match(partial, /speed: snoise\(0\.4, u\)/)
            assert.match(unparse({ ...stripSources(compiled), vars: [] }), /speed: snoise\(0\.4, 0\.2\)/)
            const local = compileBody('if (true) { let v = 1\n' + statement + ' }')
            assert.match(unparse({ ...local, vars: [] }), /speed: snoise\(v, 0\.2\)/)
            const part = 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = value => unparse({ ...compileBody(part + 'let v = ' + value + '\nuse(p, _id: "last")'), vars: [] })
            assert.match(shared(0.4), /speed: snoise\(0\.4, 0\.2\)/)
            assert.match(shared(0.7), /speed: snoise\(v, 0\.2\)/)
        })
    }
})
