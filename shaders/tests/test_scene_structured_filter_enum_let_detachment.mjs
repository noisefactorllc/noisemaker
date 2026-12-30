import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagStructuredEnumLet'
const OP_NAME = '_diagStructuredEnumLet'

registerOp(OP_KEY, {
    name: OP_NAME,
    namespace: 'filter',
    args: [
        { name: 'mode', type: 'member', enum: 'oscKind', default: 0 },
        { name: 'band', type: 'member', enum: 'audioBand', default: 0 },
        { name: 'kind', type: 'int', enum: 'oscKind', default: 0 },
        { name: 'amount', type: 'float', default: 0.5 }
    ]
})

function findFilterStep(compiled) {
    let index = 0
    let found = null
    const visit = (plans) => {
        for (const plan of plans || []) {
            if (Array.isArray(plan?.chain)) {
                for (const step of plan.chain) {
                    if (step.op === OP_KEY && found === null) found = { step, index }
                    index++
                }
            } else if (plan?.type === 'Branch') {
                visit(plan.then)
                for (const branch of plan.elif || []) visit(branch.then)
                visit(plan.else)
            }
        }
    }
    visit(compiled.plans)
    return found
}

describe('detached enum member lets in structured direct filters', () => {
    it('recovers detached enum member arguments in part and maybe bodies while keeping visible names, echo overrides, and real edits', () => {
        const partSrc = [
            'search filter',
            'let k = oscKind.saw',
            'let b = audioBand.mid',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(mode: k, band: b, kind: k).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(partSrc)
        assert.deepEqual(compiled.diagnostics, [])
        const { step, index } = findFilterStep(compiled)
        assert.equal(step.args.mode, 2)
        assert.equal(step.args.band, 1)

        // Visible declarations remain editable by name
        const normal = unparse(compiled)
        assert.match(normal, /mode: k/)
        assert.match(normal, /band: b/)
        assert.match(normal, /kind: k/)
        assert.deepEqual(compile(normal).diagnostics, [])

        // Partial detachment keeps visible enum names and recovers detached ones
        const partial = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'b') })
        assert.match(partial, /mode: saw/)
        assert.match(partial, /band: b/)
        assert.match(partial, /kind: saw/)
        const partialRecompiled = compile(partial)
        assert.deepEqual(partialRecompiled.diagnostics, [])
        assert.equal(findFilterStep(partialRecompiled).step.args.mode, 2)
        assert.equal(findFilterStep(partialRecompiled).step.args.band, 1)
        assert.equal(unparse(partialRecompiled), partial)

        // Full detachment recovers all enum member names
        const detached = unparse({ ...compiled, vars: [] })
        assert.match(detached, /mode: saw, band: mid, kind: saw/)
        assert.doesNotMatch(detached, /mode: k\b/)
        assert.doesNotMatch(detached, /band: b\b/)
        const recompiled = compile(detached)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.equal(findFilterStep(recompiled).step.args.mode, 2)
        assert.equal(findFilterStep(recompiled).step.args.band, 1)
        assert.equal(unparse(recompiled), detached)

        // Echo override on detached program still recovers resolved enum member
        const echoed = unparse({ ...compiled, vars: [] }, { [index]: { mode: 2, band: 1 } })
        assert.match(echoed, /mode: saw/)
        assert.match(echoed, /band: mid/)
        assert.deepEqual(compile(echoed).diagnostics, [])

        // Real host edits take precedence over both visible and detached bindings
        const edited = unparse({ ...compiled, vars: [] }, { [index]: { mode: 4 } })
        assert.match(edited, /mode: square/)
        assert.match(edited, /band: mid/)
        const editedRecompiled = compile(edited)
        assert.deepEqual(editedRecompiled.diagnostics, [])
        assert.equal(findFilterStep(editedRecompiled).step.args.mode, 4)

        // Maybe body recovery
        const maybeSrc = [
            'search filter',
            'let k = oscKind.tri',
            'scene(mesh("box")).write(o1)',
            'maybe(1) {',
            `  read(o1).${OP_NAME}(mode: k).write(o0)`,
            '}',
            'render(o0)'
        ].join('\n')
        const maybeCompiled = compile(maybeSrc)
        assert.deepEqual(maybeCompiled.diagnostics, [])
        const maybeDetached = unparse({ ...maybeCompiled, vars: [] })
        assert.match(maybeDetached, /mode: tri/)
        assert.doesNotMatch(maybeDetached, /mode: k\b/)
        const maybeRecompiled = compile(maybeDetached)
        assert.deepEqual(maybeRecompiled.diagnostics, [])
        assert.equal(findFilterStep(maybeRecompiled).step.args.mode, 1)
        assert.equal(unparse(maybeRecompiled), maybeDetached)
    })

    it('handles positional enum lets, local part declarations, comments, and shared-part consensus', () => {
        // Positional enum argument inside part
        const posSrc = [
            'search filter',
            'let k = oscKind.square',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(k).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const pos = compile(posSrc)
        assert.deepEqual(pos.diagnostics, [])
        const posDetached = unparse({ ...pos, vars: [] })
        assert.match(posDetached, new RegExp(`${OP_NAME}\\(square\\)`))
        const posRecompiled = compile(posDetached)
        assert.deepEqual(posRecompiled.diagnostics, [])
        assert.equal(findFilterStep(posRecompiled).step.args.mode, 4)
        assert.equal(unparse(posRecompiled), posDetached)

        // Local declaration inside part stays editable when outer vars are removed
        const localSrc = [
            'search filter',
            'let outerK = oscKind.saw',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            '  let localB = audioBand.high',
            `  read(o1).${OP_NAME}(mode: outerK, band: localB).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const local = compile(localSrc)
        assert.deepEqual(local.diagnostics, [])
        const localDetached = unparse({ ...local, vars: [] })
        assert.match(localDetached, /mode: saw/)
        assert.match(localDetached, /band: localB/)
        const localRecompiled = compile(localDetached)
        assert.deepEqual(localRecompiled.diagnostics, [])
        assert.equal(findFilterStep(localRecompiled).step.args.mode, 2)
        assert.equal(findFilterStep(localRecompiled).step.args.band, 2)
        assert.equal(unparse(localRecompiled), localDetached)

        // Comments before detached enum argument survive
        const commentSrc = [
            'search filter',
            'let k = oscKind.noise',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(/* pick */ mode: k).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const commented = compile(commentSrc)
        assert.deepEqual(commented.diagnostics, [])
        const commentedDetached = unparse({ ...commented, vars: [] })
        assert.match(commentedDetached, /\/\* pick \*\/\s*\n\s*mode: noise/)
        const commentedRecompiled = compile(commentedDetached)
        assert.deepEqual(commentedRecompiled.diagnostics, [])
        assert.equal(findFilterStep(commentedRecompiled).step.args.mode, 5)
        assert.equal(unparse(commentedRecompiled), commentedDetached)

        // Shared part consensus: identical enum recovers across uses, conflicting values do not guess
        const sameUseSrc = [
            'search filter',
            'let k = oscKind.sawInv',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(mode: k).write(o0)`,
            '}',
            'use(layer)',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const sameUse = compile(sameUseSrc)
        assert.deepEqual(sameUse.diagnostics, [])
        const sameUseDetached = unparse({ ...sameUse, vars: [] })
        assert.match(sameUseDetached, /mode: sawInv/)
        assert.deepEqual(compile(sameUseDetached).diagnostics, [])

        const diffUseSrc = [
            'search filter',
            'let k = oscKind.saw',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(mode: k).write(o0)`,
            '}',
            'use(layer)',
            'let k = oscKind.tri',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const diffUse = compile(diffUseSrc)
        assert.deepEqual(diffUse.diagnostics, [])
        const diffUseDetached = unparse({ ...diffUse, vars: [] })
        assert.match(diffUseDetached, /mode: k\b/)
    })
})
