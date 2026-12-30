import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function findReturnPlan(compiled) {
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

describe('detached scalar returns in compiled scene programs', () => {
    it('recovers detached numeric, zero, boolean, and string return values while preserving visible names and comments', () => {
        for (const [decl, expectedType, expectedValue, expectedRegex] of [
            ['let n = 2', 'Number', 2, /return 2\b/],
            ['let n = 0', 'Number', 0, /return 0\b/],
            ['let n = -3.5', 'Number', -3.5, /return -3\.5\b/],
            ['let n = true', 'Boolean', true, /return true\b/],
            ['let n = false', 'Boolean', false, /return false\b/],
            ['let n = "ready"', 'String', 'ready', /return "ready"/]
        ]) {
            const src = [
                'search synth',
                decl,
                'scene(mesh("box")).write(o0)',
                'return n',
                'render(o0)'
            ].join('\n')

            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [])
            const origRet = findReturnPlan(compiled)
            assert.equal(origRet?.value?.type, expectedType)
            assert.equal(origRet?.value?.value, expectedValue)

            // Visible declaration keeps editable return name
            const normal = unparse(compiled)
            assert.match(normal, /return n\b/)
            const normalRecompiled = compile(normal)
            assert.deepEqual(normalRecompiled.diagnostics, [])
            assert.equal(findReturnPlan(normalRecompiled)?.value?.type, expectedType)
            assert.equal(findReturnPlan(normalRecompiled)?.value?.value, expectedValue)

            // Detached declaration recovers the resolved scalar literal
            const detached = unparse({ ...compiled, vars: [] })
            assert.match(detached, expectedRegex)
            assert.doesNotMatch(detached, /return n\b/)
            const recompiled = compile(detached)
            assert.deepEqual(recompiled.diagnostics, [])
            const recompiledRet = findReturnPlan(recompiled)
            assert.equal(recompiledRet?.value?.type, expectedType)
            assert.equal(recompiledRet?.value?.value, expectedValue)
            assert.equal(unparse(recompiled), detached)
        }

        // Comments before and on return survive detachment
        const commentedSrc = [
            'search synth',
            'let n = 2',
            'scene(mesh("box")).write(o0)',
            '/* before */',
            'return /* val */ n',
            'render(o0)'
        ].join('\n')
        const commented = compile(commentedSrc)
        assert.deepEqual(commented.diagnostics, [])
        const commentedDetached = unparse({ ...commented, vars: [] })
        assert.match(commentedDetached, /\/\* before \*\/\n\/\* val \*\/\nreturn 2\b/)
        const commentedRecompiled = compile(commentedDetached)
        assert.deepEqual(commentedRecompiled.diagnostics, [])
        assert.equal(findReturnPlan(commentedRecompiled)?.value?.type, 'Number')
        assert.equal(findReturnPlan(commentedRecompiled)?.value?.value, 2)
        assert.equal(unparse(commentedRecompiled), commentedDetached)
    })

    it('preserves bare return, partial detachment, compiled branch returns, and block-local lets', () => {
        // Bare return stays bare
        const bareSrc = [
            'search synth',
            'let unused = 5',
            'scene(mesh("box")).write(o0)',
            'return',
            'render(o0)'
        ].join('\n')
        const bare = compile(bareSrc)
        assert.deepEqual(bare.diagnostics, [])
        const bareDetached = unparse({ ...bare, vars: [] })
        assert.match(bareDetached, /\nreturn\n/)
        const bareRecompiled = compile(bareDetached)
        assert.deepEqual(bareRecompiled.diagnostics, [])
        assert.equal(findReturnPlan(bareRecompiled)?.value, undefined)
        assert.equal(unparse(bareRecompiled), bareDetached)

        // Compiled if branch with detached outer return let vs visible local let
        const branchSrc = [
            'search synth',
            'let outerN = 4.25',
            'scene(mesh("box")).write(o0)',
            'if (true) {',
            '  return outerN',
            '}',
            'render(o0)'
        ].join('\n')
        const branch = compile(branchSrc)
        assert.deepEqual(branch.diagnostics, [])
        const branchDetached = unparse({ ...branch, vars: [] })
        assert.match(branchDetached, /return 4\.25\b/)
        assert.doesNotMatch(branchDetached, /return outerN\b/)
        const branchRecompiled = compile(branchDetached)
        assert.deepEqual(branchRecompiled.diagnostics, [])
        assert.equal(findReturnPlan(branchRecompiled)?.value?.type, 'Number')
        assert.equal(findReturnPlan(branchRecompiled)?.value?.value, 4.25)
        assert.equal(unparse(branchRecompiled), branchDetached)

        const localBranchSrc = [
            'search synth',
            'let unused = 1',
            'scene(mesh("box")).write(o0)',
            'if (true) {',
            '  let localN = 7',
            '  return localN',
            '}',
            'render(o0)'
        ].join('\n')
        const localBranch = compile(localBranchSrc)
        assert.deepEqual(localBranch.diagnostics, [])
        const localDetached = unparse({ ...localBranch, vars: [] })
        assert.match(localDetached, /let localN = 7/)
        assert.match(localDetached, /return localN\b/)
        const localRecompiled = compile(localDetached)
        assert.deepEqual(localRecompiled.diagnostics, [])
        assert.equal(findReturnPlan(localRecompiled)?.value?.type, 'Number')
        assert.equal(findReturnPlan(localRecompiled)?.value?.value, 7)
        assert.equal(unparse(localRecompiled), localDetached)
    })
})
