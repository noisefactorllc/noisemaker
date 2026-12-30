import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function program(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    return compiled
}

function innerBranch(compiled) {
    const maybePlan = compiled.plans.find(plan => plan?.type === 'Branch')
    return maybePlan?.then?.find(plan => plan?.type === 'Branch') ?? null
}

describe('detached if/elif boolean conditions inside skipped maybe blocks', () => {
    for (const flagVal of [true, false]) {
        it(`preserves detached if (${flagVal}) condition inside skipped maybe(0) blocks`, () => {
            const compiled = program([
                'search synth',
                `let flag = ${flagVal}`,
                'scene(mesh("box")).write(o1)',
                'maybe(0) {',
                '  if (/* guard */ flag) {',
                '    read(o1).write(o0)',
                '  }',
                '}',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const live = unparse(compiled)
            assert.match(live, /if \([\s\S]*flag\)/)
            assert.equal(innerBranch(program(enable(live.replace(`= ${flagVal}`, `= ${!flagVal}`)))).cond, !flagVal)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            const reopened = program(saved)
            assert.deepEqual(reopened.plans[1].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.doesNotMatch(saved, /\bflag\b/)
            assert.equal(saved.split('/* guard */').length, 2)
            assert.equal(unparse(reopened), saved)

            const enabled = program(enable(saved))
            assert.equal(innerBranch(enabled).cond, flagVal)
            assert.match(unparse(detached, {}, { visibleLets: ['flag'] }), /\bflag\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached elif (${flagVal}) condition after if (false) inside skipped maybe(0) blocks`, () => {
            const compiled = program([
                'search synth',
                `let flag = ${flagVal}`,
                'scene(mesh("box")).write(o1)',
                'maybe(0) {',
                '  if (false) {',
                '    read(o1).write(o2)',
                '  } elif (/* alt */ flag) {',
                '    read(o1).write(o0)',
                '  }',
                '}',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const live = unparse(compiled)
            assert.match(live, /elif \([\s\S]*flag\)/)
            assert.equal(innerBranch(program(enable(live.replace(`= ${flagVal}`, `= ${!flagVal}`)))).elif[0].cond, !flagVal)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            const reopened = program(saved)
            assert.deepEqual(reopened.plans[1].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.doesNotMatch(saved, /\bflag\b/)
            assert.equal(saved.split('/* alt */').length, 2)
            assert.equal(unparse(reopened), saved)

            const enabled = program(enable(saved))
            assert.equal(innerBranch(enabled).cond, false)
            assert.equal(innerBranch(enabled).elif[0].cond, flagVal)
            assert.match(unparse(detached, {}, { visibleLets: ['flag'] }), /\bflag\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves partial detachment across if/elif arms, nested ifs, local lets, and shared-part consensus', () => {
        const enable = source => source.replace('maybe(0)', 'maybe(1)')

        // Partial detachment across if and elif arms
        const multi = program([
            'search synth',
            'let first = false',
            'let second = true',
            'scene(mesh("box")).write(o1)',
            'maybe(0) {',
            '  if (first) {',
            '    read(o1).write(o2)',
            '  } elif (second) {',
            '    read(o1).write(o0)',
            '  }',
            '}',
            'render(o0)'
        ].join('\n'))
        const partial = unparse({ ...multi, vars: multi.vars.filter(v => v.name === 'second') })
        assert.match(partial, /if \(false\)/)
        assert.match(partial, /elif \(second\)/)
        assert.doesNotMatch(partial, /\bfirst\b/)
        assert.equal(innerBranch(program(enable(partial.replace('let second = true', 'let second = false')))).elif[0].cond, false)
        assert.equal(unparse(program(partial)), partial)

        // Nested if inside skipped maybe(0) with block-local let
        const nested = program([
            'search synth',
            'let outerFlag = true',
            'scene(mesh("box")).write(o1)',
            'maybe(0) {',
            '  let localFlag = false',
            '  if (outerFlag) {',
            '    if (localFlag) {',
            '      read(o1).write(o0)',
            '    }',
            '  }',
            '}',
            'render(o0)'
        ].join('\n'))
        const nestedSaved = unparse({ ...nested, vars: [] })
        assert.match(nestedSaved, /if \(true\)/)
        assert.match(nestedSaved, /if \(localFlag\)/)
        assert.doesNotMatch(nestedSaved, /\bouterFlag\b/)
        const nestedEnabled = innerBranch(program(enable(nestedSaved.replace('let localFlag = false', 'let localFlag = true'))))
        assert.equal(nestedEnabled.cond, true)
        assert.equal(nestedEnabled.then[0].cond, true)
        assert.equal(unparse(program(nestedSaved)), nestedSaved)

        // Shared part across skipped and live uses: matching recovers, conflicting does not guess
        const shared = program([
            'search synth',
            'let flag = true',
            'scene(mesh("box")).write(o1)',
            'part p {',
            '  if (flag) { read(o1).write(o0) }',
            '}',
            'maybe(0) { use(p, _id: "skipped") }',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const sharedSaved = unparse({ ...shared, vars: [] })
        assert.match(sharedSaved, /if \(true\)/)
        assert.doesNotMatch(sharedSaved, /\bflag\b/)
        assert.equal(unparse(program(sharedSaved)), sharedSaved)

        const conflict = program([
            'search synth',
            'let flag = true',
            'scene(mesh("box")).write(o1)',
            'part p {',
            '  if (flag) { read(o1).write(o0) }',
            '}',
            'maybe(0) { use(p, _id: "skipped") }',
            'let flag = false',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...conflict, vars: [] }), /if \(flag\)/)
    })
})
