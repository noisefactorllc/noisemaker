import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

function program(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    return compiled
}

function innerBranch(compiled) {
    const maybePlan = compiled.plans.find(plan => plan?.type === 'Branch')
    return maybePlan?.then?.find(plan => plan?.type === 'Branch') ?? null
}

describe('detached if/elif boolean conditions inside active maybe blocks', () => {
    for (const flagVal of [true, false]) {
        it(`preserves detached if (${flagVal}) condition inside active maybe(1) blocks`, () => {
            const compiled = program([
                'search synth',
                `let flag = ${flagVal}`,
                'scene(mesh("box")).write(o1)',
                'maybe(1) {',
                '  if (/* guard */ flag) {',
                '    read(o1).write(o0)',
                '  }',
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /if \([\s\S]*flag\)/)
            assert.equal(innerBranch(program(live.replace(`= ${flagVal}`, `= ${!flagVal}`))).cond, !flagVal)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            const reopened = program(saved)
            assert.equal(innerBranch(reopened).cond, flagVal)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.deepEqual(compileScene(reopened), compileScene(compiled))
            assert.doesNotMatch(saved, /\bflag\b/)
            assert.equal(saved.split('/* guard */').length, 2)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['flag'] }), /\bflag\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached elif (${flagVal}) condition after if (false) inside active maybe(1) blocks`, () => {
            const compiled = program([
                'search synth',
                `let flag = ${flagVal}`,
                'scene(mesh("box")).write(o1)',
                'maybe(1) {',
                '  if (false) {',
                '    read(o1).write(o2)',
                '  } elif (/* alt */ flag) {',
                '    read(o1).write(o0)',
                '  }',
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /elif \([\s\S]*flag\)/)
            assert.equal(innerBranch(program(live.replace(`= ${flagVal}`, `= ${!flagVal}`))).elif[0].cond, !flagVal)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            const reopened = program(saved)
            assert.equal(innerBranch(reopened).cond, false)
            assert.equal(innerBranch(reopened).elif[0].cond, flagVal)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.deepEqual(compileScene(reopened), compileScene(compiled))
            assert.doesNotMatch(saved, /\bflag\b/)
            assert.equal(saved.split('/* alt */').length, 2)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['flag'] }), /\bflag\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves partial detachment, nested active ifs, local shadowing lets, and outer branch nesting', () => {
        // Partial detachment across if and elif arms
        const multi = program([
            'search synth',
            'let first = false',
            'let second = true',
            'scene(mesh("box")).write(o1)',
            'maybe(1) {',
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
        assert.equal(innerBranch(program(partial.replace('let second = true', 'let second = false'))).elif[0].cond, false)
        assert.equal(unparse(program(partial)), partial)

        // Nested if inside active maybe(1) with detached outer let and shadowing local let
        const shadowed = program([
            'search synth',
            'let flag = true',
            'scene(mesh("box")).write(o1)',
            'maybe(1) {',
            '  if (flag) {',
            '    read(o1).write(o2)',
            '  }',
            '  let flag = false',
            '  if (flag) {',
            '    read(o1).write(o0)',
            '  }',
            '}',
            'render(o0)'
        ].join('\n'))
        const shadowedSaved = unparse({ ...shadowed, vars: [] })
        const shadowedBranches = program(shadowedSaved).plans[1].then.filter(plan => plan?.type === 'Branch')
        assert.equal(shadowedBranches.length, 2)
        assert.equal(shadowedBranches[0].cond, true)
        assert.equal(shadowedBranches[1].cond, false)
        assert.match(shadowedSaved, /if \(true\)/)
        assert.match(shadowedSaved, /let flag = false[\s\S]*if \(flag\)/)
        const editedLocal = program(shadowedSaved.replace('let flag = false', 'let flag = true'))
        assert.equal(editedLocal.plans[1].then.filter(plan => plan?.type === 'Branch')[1].cond, true)
        assert.equal(unparse(program(shadowedSaved)), shadowedSaved)

        // Nested if inside untaken arm of active maybe(1)
        const untaken = program([
            'search synth',
            'let outerFlag = false',
            'let innerFlag = true',
            'scene(mesh("box")).write(o1)',
            'maybe(1) {',
            '  if (outerFlag) {',
            '    if (innerFlag) {',
            '      read(o1).write(o0)',
            '    }',
            '  } else {',
            '    read(o1).write(o0)',
            '  }',
            '}',
            'render(o0)'
        ].join('\n'))
        const untakenSaved = unparse({ ...untaken, vars: [] })
        assert.match(untakenSaved, /if \(false\)[\s\S]*if \(true\)/)
        assert.doesNotMatch(untakenSaved, /\b(outerFlag|innerFlag)\b/)
        const untakenReopened = program(untakenSaved)
        assert.deepEqual(untakenReopened.compileDecisions, untaken.compileDecisions)
        assert.equal(unparse(untakenReopened), untakenSaved)

        // Active maybe(1) nested inside top-level if
        const insideTopIf = program([
            'search synth',
            'let flag = true',
            'scene(mesh("box")).write(o1)',
            'if (true) {',
            '  maybe(1) {',
            '    if (flag) {',
            '      read(o1).write(o0)',
            '    }',
            '  }',
            '}',
            'render(o0)'
        ].join('\n'))
        const insideTopIfSaved = unparse({ ...insideTopIf, vars: [] })
        assert.doesNotMatch(insideTopIfSaved, /\bflag\b/)
        const insideTopIfReopened = program(insideTopIfSaved)
        assert.deepEqual(insideTopIfReopened.compileDecisions, insideTopIf.compileDecisions)
        assert.equal(unparse(insideTopIfReopened), insideTopIfSaved)
    })
})
