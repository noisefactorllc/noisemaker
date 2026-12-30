import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagMaybeProbLet'
const OP_NAME = '_diagMaybeProbLet'

registerOp(OP_KEY, {
    name: OP_NAME,
    namespace: 'filter',
    args: [
        { name: 'amount', type: 'float', default: 0.5, min: 0, max: 1 }
    ]
})

function planSteps(compiled) {
    const out = []
    const visit = (plans) => {
        for (const plan of plans || []) {
            if (Array.isArray(plan?.chain)) {
                out.push(plan.chain.map(step => ({
                    op: step.op,
                    args: step.op === '_scene.scene' ? 'scene' : step.args
                })))
            } else if (plan?.type === 'Branch') {
                visit(plan.then)
                for (const branch of plan.elif || []) visit(branch.then)
                visit(plan.else)
            }
        }
    }
    visit(compiled.plans)
    return out
}

describe('detached maybe probability let bindings in statements and chain tails', () => {
    it('recovers boundary and fractional probabilities in MaybeStmt when detached while keeping visible names editable', () => {
        for (const [probText, expectedRegex] of [
            ['0', /maybe\(0\)/],
            ['1', /maybe\(1\)/],
            ['0.35', /maybe\(0\.35\)/]
        ]) {
            const src = [
                'search filter',
                'seed 7',
                `let p = ${probText}`,
                'scene(mesh("box")).write(o1)',
                'maybe(p) {',
                `  read(o1).${OP_NAME}(amount: 0.8).write(o0)`,
                '}',
                'render(o0)'
            ].join('\n')

            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [])

            // Visible declaration stays editable by name
            const normal = unparse(compiled)
            assert.match(normal, /let p = /)
            assert.match(normal, /maybe\(p\)/)
            const normalRecompiled = compile(normal)
            assert.deepEqual(normalRecompiled.diagnostics, [])
            assert.deepEqual(planSteps(normalRecompiled), planSteps(compiled))
            assert.deepEqual(normalRecompiled.compileDecisions, compiled.compileDecisions)

            // Detached declaration recovers the resolved numeric probability
            const detached = unparse({ ...compiled, vars: [] })
            assert.match(detached, expectedRegex)
            assert.doesNotMatch(detached, /maybe\(p\)/)
            const recompiled = compile(detached)
            assert.deepEqual(recompiled.diagnostics, [])
            assert.deepEqual(planSteps(recompiled), planSteps(compiled))
            assert.deepEqual(recompiled.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(recompiled), detached)

            // Public compiled plan keys stay clean (no enumerable probability helper keys)
            for (const plan of compiled.plans) {
                assert.equal(Object.keys(plan).includes('maybeProbabilities'), false)
                assert.equal(Object.keys(plan).includes('maybeProbability'), false)
            }
        }
    })

    it('recovers boundary and fractional probabilities in MaybeTail when detached while keeping visible names editable', () => {
        for (const [probText, expectedRegex] of [
            ['0', /maybe\(0\)/],
            ['1', /maybe\(1\)/],
            ['0.625', /maybe\(0\.625\)/]
        ]) {
            const src = [
                'search filter',
                'seed 11',
                `let p = ${probText}`,
                'scene(mesh("box")).write(o1)',
                'read(o1)',
                '  maybe(p) {',
                `    .${OP_NAME}(amount: 0.9)`,
                '  }',
                '  .write(o0)',
                'render(o0)'
            ].join('\n')

            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [])

            // Visible declaration stays editable by name
            const normal = unparse(compiled)
            assert.match(normal, /maybe\(p\)/)
            const normalRecompiled = compile(normal)
            assert.deepEqual(normalRecompiled.diagnostics, [])
            assert.deepEqual(planSteps(normalRecompiled), planSteps(compiled))
            assert.deepEqual(normalRecompiled.compileDecisions, compiled.compileDecisions)

            // Detached declaration recovers the resolved numeric probability
            const detached = unparse({ ...compiled, vars: [] })
            assert.match(detached, expectedRegex)
            assert.doesNotMatch(detached, /maybe\(p\)/)
            const recompiled = compile(detached)
            assert.deepEqual(recompiled.diagnostics, [])
            assert.deepEqual(planSteps(recompiled), planSteps(compiled))
            assert.deepEqual(recompiled.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(recompiled), detached)
        }
    })

    it('handles partial detachment, nested maybe blocks, part scopes, comments, and compiled branches', () => {
        // Partial detachment: outer p1 removed, p2 kept visible; nested maybe(p2) inside untaken maybe(0) also recovers
        const nestedSrc = [
            'search filter',
            'seed 19',
            'let p1 = 0',
            'let p2 = 0.25',
            'scene(mesh("box")).write(o1)',
            'maybe(p1) {',
            '  maybe(p2) {',
            `    read(o1).${OP_NAME}(amount: 0.4).write(o0)`,
            '  }',
            '}',
            'render(o0)'
        ].join('\n')
        const nested = compile(nestedSrc)
        assert.deepEqual(nested.diagnostics, [])

        const nestedPartial = unparse({ ...nested, vars: nested.vars.filter(v => v.name === 'p2') })
        assert.match(nestedPartial, /maybe\(0\)/)
        assert.match(nestedPartial, /maybe\(p2\)/)
        const nestedPartialRecompiled = compile(nestedPartial)
        assert.deepEqual(nestedPartialRecompiled.diagnostics, [])
        assert.equal(unparse(nestedPartialRecompiled), nestedPartial)

        const nestedFull = unparse({ ...nested, vars: [] })
        assert.match(nestedFull, /maybe\(0\)/)
        assert.match(nestedFull, /maybe\(0\.25\)/)
        assert.doesNotMatch(nestedFull, /\bp[12]\b/)
        const nestedFullRecompiled = compile(nestedFull)
        assert.deepEqual(nestedFullRecompiled.diagnostics, [])
        assert.deepEqual(nestedFullRecompiled.compileDecisions, nested.compileDecisions)
        assert.equal(unparse(nestedFullRecompiled), nestedFull)

        // Outer detached let vs local let inside part
        const partSrc = [
            'search filter',
            'seed 23',
            'let outerP = 0.75',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            '  let localP = 0.5',
            '  maybe(outerP) {',
            '    read(o1)',
            '      maybe(localP) {',
            `        .${OP_NAME}(amount: 0.6)`,
            '      }',
            '      .write(o0)',
            '  }',
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const partCompiled = compile(partSrc)
        assert.deepEqual(partCompiled.diagnostics, [])
        const partDetached = unparse({ ...partCompiled, vars: [] })
        assert.match(partDetached, /maybe\(0\.75\)/)
        assert.match(partDetached, /maybe\(localP\)/)
        assert.doesNotMatch(partDetached, /\bouterP\b/)
        const partRecompiled = compile(partDetached)
        assert.deepEqual(partRecompiled.diagnostics, [])
        assert.deepEqual(planSteps(partRecompiled), planSteps(partCompiled))
        assert.deepEqual(partRecompiled.compileDecisions, partCompiled.compileDecisions)
        assert.equal(unparse(partRecompiled), partDetached)

        // Compiled if branch containing maybe(p)
        const branchSrc = [
            'search filter',
            'seed 29',
            'let p = 0.4',
            'scene(mesh("box")).write(o1)',
            'if (true) {',
            '  maybe(p) {',
            `    read(o1).${OP_NAME}(amount: 0.7).write(o0)`,
            '  }',
            '}',
            'render(o0)'
        ].join('\n')
        const branchCompiled = compile(branchSrc)
        assert.deepEqual(branchCompiled.diagnostics, [])
        const branchDetached = unparse({ ...branchCompiled, vars: [] })
        assert.match(branchDetached, /maybe\(0\.4\)/)
        assert.doesNotMatch(branchDetached, /maybe\(p\)/)
        const branchRecompiled = compile(branchDetached)
        assert.deepEqual(branchRecompiled.diagnostics, [])
        assert.deepEqual(planSteps(branchRecompiled), planSteps(branchCompiled))
        assert.deepEqual(branchRecompiled.compileDecisions, branchCompiled.compileDecisions)
        assert.equal(unparse(branchRecompiled), branchDetached)

        // Comments around probability bindings survive detachment in statements and tails
        const commentedSrc = [
            'search filter',
            'seed 31',
            'let pStmt = 0.5',
            'let pTail = 0.75',
            'scene(mesh("box")).write(o1)',
            'maybe(/* s1 */ pStmt /* s2 */) {',
            '  read(o1)',
            '    maybe(/* t1 */ pTail /* t2 */) {',
            `      .${OP_NAME}(amount: 0.3)`,
            '    }',
            '    .write(o0)',
            '}',
            'render(o0)'
        ].join('\n')
        const commented = compile(commentedSrc)
        assert.deepEqual(commented.diagnostics, [])
        const commentedDetached = unparse({ ...commented, vars: [] })
        assert.match(commentedDetached, /maybe\(0\.5\)/)
        assert.match(commentedDetached, /maybe\(0\.75\)/)
        for (const comment of ['/* s1 */', '/* s2 */', '/* t1 */', '/* t2 */']) {
            assert.equal(commentedDetached.split(comment).length - 1, 1, `expected ${comment} once`)
        }
        const commentedRecompiled = compile(commentedDetached)
        assert.deepEqual(commentedRecompiled.diagnostics, [])
        assert.deepEqual(commentedRecompiled.compileDecisions, commented.compileDecisions)
        assert.equal(unparse(commentedRecompiled), commentedDetached)

        // Shared part consensus: identical probability across uses recovers, conflicting probabilities do not guess
        const sharedSameSrc = [
            'search filter',
            'seed 37',
            'let p = 0.5',
            'scene(mesh("box")).write(o1)',
            'part fx {',
            '  maybe(p) {',
            `    .${OP_NAME}(amount: 0.8)`,
            '  }',
            '}',
            'read(o1).use(fx).use(fx).write(o0)',
            'render(o0)'
        ].join('\n')
        const sharedSame = compile(sharedSameSrc)
        assert.deepEqual(sharedSame.diagnostics, [])
        const sharedSameDetached = unparse({ ...sharedSame, vars: [] })
        assert.match(sharedSameDetached, /maybe\(0\.5\)/)
        const sharedSameRecompiled = compile(sharedSameDetached)
        assert.deepEqual(sharedSameRecompiled.diagnostics, [])
        assert.deepEqual(sharedSameRecompiled.compileDecisions, sharedSame.compileDecisions)
        assert.equal(unparse(sharedSameRecompiled), sharedSameDetached)

        const sharedConflictSrc = [
            'search filter',
            'seed 41',
            'let p = 0.25',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            '  maybe(p) {',
            `    read(o1).${OP_NAME}(amount: 0.8).write(o0)`,
            '  }',
            '}',
            'use(layer)',
            'let p = 0.75',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const sharedConflict = compile(sharedConflictSrc)
        assert.deepEqual(sharedConflict.diagnostics, [])
        const sharedConflictDetached = unparse({ ...sharedConflict, vars: [] })
        assert.match(sharedConflictDetached, /maybe\(p\)/)
    })
})
