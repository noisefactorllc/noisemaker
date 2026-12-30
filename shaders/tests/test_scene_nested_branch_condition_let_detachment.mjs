import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

function program(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    return compiled
}

describe('detached if/elif boolean conditions inside nested compiled branches', () => {
    for (const outerArm of ['if', 'elif', 'else']) {
        for (const flagVal of [true, false]) {
            it(`preserves detached inner if (${flagVal}) inside outer ${outerArm}`, () => {
                const body = [
                    '  // before inner',
                    '  if (/* inner */ flag) {',
                    '    read(o1).write(o0)',
                    '  }'
                ].join('\n')
                const branch = outerArm === 'if'
                    ? `if (true) {\n${body}\n}`
                    : outerArm === 'elif'
                        ? `if (false) {\n  read(o1).write(o2)\n} elif (true) {\n${body}\n}`
                        : `if (false) {\n  read(o1).write(o2)\n} else {\n${body}\n}`
                const compiled = program([
                    'search synth',
                    `let flag = ${flagVal}`,
                    'scene(mesh("box")).write(o1)',
                    branch,
                    'render(o0)'
                ].join('\n'))

                const innerOf = result => {
                    const outer = result.plans[1]
                    const list = outerArm === 'if' ? outer.then : outerArm === 'elif' ? outer.elif[0].then : outer.else
                    return list.find(plan => plan?.type === 'Branch') ?? null
                }

                const live = unparse(compiled)
                assert.match(live, /if \(flag\)/)
                assert.equal(innerOf(program(live.replace(`= ${flagVal}`, `= ${!flagVal}`))).cond, !flagVal)

                const detached = { ...compiled, vars: [] }
                const saved = unparse(detached)
                const reopened = program(saved)
                assert.equal(innerOf(reopened).cond, flagVal)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.deepEqual(compileScene(reopened), compileScene(compiled))
                assert.doesNotMatch(saved, /\bflag\b/)
                assert.equal(saved.split('// before inner').length, 2)
                assert.equal(saved.split('/* inner */').length, 2)
                assert.equal(unparse(reopened), saved)

                assert.match(unparse(detached, {}, { visibleLets: ['flag'] }), /if \(flag\)/)
                assert.equal(unparse(compiled), live)
            })

            it(`preserves detached inner elif (${flagVal}) inside outer ${outerArm}`, () => {
                const body = [
                    '  if (false) {',
                    '    read(o1).write(o2)',
                    '  } elif (/* alt */ flag) {',
                    '    read(o1).write(o0)',
                    '  }'
                ].join('\n')
                const branch = outerArm === 'if'
                    ? `if (true) {\n${body}\n}`
                    : outerArm === 'elif'
                        ? `if (false) {\n  read(o1).write(o2)\n} elif (true) {\n${body}\n}`
                        : `if (false) {\n  read(o1).write(o2)\n} else {\n${body}\n}`
                const compiled = program([
                    'search synth',
                    `let flag = ${flagVal}`,
                    'scene(mesh("box")).write(o1)',
                    branch,
                    'render(o0)'
                ].join('\n'))

                const innerOf = result => {
                    const outer = result.plans[1]
                    const list = outerArm === 'if' ? outer.then : outerArm === 'elif' ? outer.elif[0].then : outer.else
                    return list.find(plan => plan?.type === 'Branch') ?? null
                }

                const live = unparse(compiled)
                assert.match(live, /elif \(flag\)/)
                assert.equal(innerOf(program(live.replace(`= ${flagVal}`, `= ${!flagVal}`))).elif[0].cond, !flagVal)

                const detached = { ...compiled, vars: [] }
                const saved = unparse(detached)
                const reopened = program(saved)
                assert.equal(innerOf(reopened).cond, false)
                assert.equal(innerOf(reopened).elif[0].cond, flagVal)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.deepEqual(compileScene(reopened), compileScene(compiled))
                assert.doesNotMatch(saved, /\bflag\b/)
                assert.equal(saved.split('/* alt */').length, 2)
                assert.equal(unparse(reopened), saved)

                assert.match(unparse(detached, {}, { visibleLets: ['flag'] }), /elif \(flag\)/)
                assert.equal(unparse(compiled), live)
            })
        }
    }

    it('preserves scope isolation, partial detachment, untaken arms, and deeper branch nesting', () => {
        // Block-local let stays visible inside its own arm without leaking to sibling else arm
        const scoped = program([
            'search synth',
            'let flag = true',
            'scene(mesh("box")).write(o1)',
            'if (true) {',
            '  if (flag) {',
            '    read(o1).write(o2)',
            '  }',
            '  let flag = false',
            '  if (flag) {',
            '    read(o1).write(o0)',
            '  }',
            '} else {',
            '  if (flag) {',
            '    read(o1).write(o0)',
            '  }',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedSaved = unparse({ ...scoped, vars: [] })
        const scopedReopened = program(scopedSaved)
        const thenBranches = scopedReopened.plans[1].then.filter(plan => plan?.type === 'Branch')
        assert.equal(thenBranches.length, 2)
        assert.equal(thenBranches[0].cond, true)
        assert.equal(thenBranches[1].cond, false)
        assert.equal(scopedReopened.plans[1].else[0].cond, true)
        assert.match(scopedSaved, /let flag = false[\s\S]*if \(flag\)[\s\S]*else \{[\s\S]*if \(true\)/)
        const editedLocal = program(scopedSaved.replace('let flag = false', 'let flag = true'))
        assert.equal(editedLocal.plans[1].then.filter(plan => plan?.type === 'Branch')[1].cond, true)
        assert.equal(unparse(scopedReopened), scopedSaved)

        // Partial detachment across nested if/elif arms and deeper untaken arm nesting
        const deep = program([
            'search synth',
            'let first = false',
            'let second = true',
            'let deepFlag = true',
            'scene(mesh("box")).write(o1)',
            'if (first) {',
            '  if (second) {',
            '    if (deepFlag) {',
            '      read(o1).write(o0)',
            '    }',
            '  }',
            '} else {',
            '  if (first) {',
            '    read(o1).write(o2)',
            '  } elif (second) {',
            '    read(o1).write(o0)',
            '  }',
            '}',
            'render(o0)'
        ].join('\n'))
        const partial = unparse({ ...deep, vars: deep.vars.filter(v => v.name === 'second') })
        assert.doesNotMatch(partial, /\b(first|deepFlag)\b/)
        assert.match(partial, /elif \(second\)/)
        assert.match(partial, /if \(true\) \{\nread\(o1\)/)
        const partialReopened = program(partial)
        assert.deepEqual(partialReopened.compileDecisions, deep.compileDecisions)
        assert.equal(partialReopened.plans[1].then[0].then[0].cond, true)
        assert.equal(program(partial.replace('let second = true', 'let second = false')).plans[1].else[0].elif[0].cond, false)
        assert.equal(unparse(partialReopened), partial)
    })
})
