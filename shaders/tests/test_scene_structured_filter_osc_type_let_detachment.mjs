import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagStructuredOscType'
const OP_NAME = '_diagStructuredOscType'

registerOp(OP_KEY, {
    name: OP_NAME,
    namespace: 'filter',
    args: [
        { name: 'amount', type: 'float', default: 0.5, min: 0, max: 1 }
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
                for (const arm of plan.elif || []) visit(arm.then)
                visit(plan.else)
            }
        }
    }
    visit(compiled.plans)
    return found
}

function oscSummary(osc) {
    return {
        type: osc.type,
        oscType: osc.oscType,
        min: osc.min,
        max: osc.max,
        speed: osc.speed,
        offset: osc.offset,
        seed: osc.seed
    }
}

describe('detached oscillator type enum lets in structured scene filters', () => {
    it('recovers detached oscType enum in active part and maybe filters while preserving visible edits, comments, and overrides', () => {
        const partSrc = [
            'search filter',
            'let k = oscKind.saw',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(amount: osc(type: k)).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(partSrc)
        assert.deepEqual(compiled.diagnostics, [])
        const { step, index } = findFilterStep(compiled)
        const expected = oscSummary(step.args.amount)
        assert.equal(expected.oscType, 2)

        // Visible declaration remains live and editable
        const live = unparse(compiled)
        assert.match(live, /osc\(type: k\)/)
        const liveEdited = compile(live.replace('oscKind.saw', 'oscKind.square'))
        assert.deepEqual(liveEdited.diagnostics, [])
        assert.equal(findFilterStep(liveEdited).step.args.amount.oscType, 4)

        // Detachment recovers oscKind keyword without diagnostics and round-trips stably
        const detached = unparse({ ...compiled, vars: [] })
        assert.match(detached, /osc\(type: saw\)/)
        assert.doesNotMatch(detached, /\bk\b/)
        const recompiled = compile(detached)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(recompiled).step.args.amount), expected)
        assert.equal(unparse(recompiled), detached)
        assert.match(unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['k'] }), /osc\(type: k\)/)

        // Echo override preserves detached recovery; real host edit overrides cleanly
        const echoed = unparse({ ...compiled, vars: [] }, { [index]: { amount: step.args.amount } })
        assert.match(echoed, /osc\(type: saw\)/)
        assert.deepEqual(compile(echoed).diagnostics, [])

        const edited = unparse({ ...compiled, vars: [] }, {
            [index]: { amount: { type: 'Oscillator', oscType: 6, min: 0, max: 1, speed: 1, offset: 0, seed: 5 } }
        })
        assert.match(edited, /osc\(type: noise2d, seed: 5\)/)
        const editedRecompiled = compile(edited)
        assert.deepEqual(editedRecompiled.diagnostics, [])
        assert.equal(findFilterStep(editedRecompiled).step.args.amount.oscType, 6)

        // Active maybe(1) body with positional filter arg and comment
        const maybeSrc = [
            'search filter',
            'let k = oscKind.tri',
            'scene(mesh("box")).write(o1)',
            'maybe(1) {',
            `  read(o1).${OP_NAME}(/* wave */ osc(type: k)).write(o0)`,
            '}',
            'render(o0)'
        ].join('\n')
        const maybeCompiled = compile(maybeSrc)
        assert.deepEqual(maybeCompiled.diagnostics, [])
        const expectedMaybe = oscSummary(findFilterStep(maybeCompiled).step.args.amount)
        const maybeDetached = unparse({ ...maybeCompiled, vars: [] })
        assert.match(maybeDetached, /\/\* wave \*\/\s*\n\s*osc\(type: tri\)/)
        const maybeRecompiled = compile(maybeDetached)
        assert.deepEqual(maybeRecompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(maybeRecompiled).step.args.amount), expectedMaybe)
        assert.equal(unparse(maybeRecompiled), maybeDetached)
    })

    it('preserves default sine lets, partial detachment with sibling lets, local lets, and shared-part consensus', () => {
        // Default oscKind.sine stays editable when visible and recovers type: sine when detached
        const sineCompiled = compile([
            'search filter',
            'let k = oscKind.sine',
            'let sd = 1',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(amount: osc(type: k, seed: sd)).write(o0) }`,
            'use(layer)',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(sineCompiled.diagnostics, [])
        assert.match(unparse(sineCompiled), /osc\(type: k, seed: sd\)/)

        const onlyKRemoved = unparse({ ...sineCompiled, vars: sineCompiled.vars.filter(v => v.name === 'sd') })
        assert.match(onlyKRemoved, /osc\(type: sine, seed: sd\)/)
        assert.doesNotMatch(onlyKRemoved, /\bk\b/)
        assert.deepEqual(compile(onlyKRemoved).diagnostics, [])

        const allRemoved = unparse({ ...sineCompiled, vars: [] })
        assert.match(allRemoved, /osc\(type: sine\)/)
        assert.doesNotMatch(allRemoved, /\b(?:k|sd)\b/)
        assert.deepEqual(compile(allRemoved).diagnostics, [])

        // Local part declaration stays editable while outer type recovers
        const localCompiled = compile([
            'search filter',
            'let outerKind = oscKind.noise1d',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            '  let localSeed = 7',
            `  read(o1).${OP_NAME}(amount: osc(type: outerKind, seed: localSeed)).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(localCompiled.diagnostics, [])
        const localDetached = unparse({ ...localCompiled, vars: [] })
        assert.match(localDetached, /osc\(type: noise1d, seed: localSeed\)/)
        assert.deepEqual(compile(localDetached).diagnostics, [])
        assert.equal(unparse(compile(localDetached)), localDetached)

        // Shared part consensus: identical oscType recovers, conflicting values do not guess
        const sameUse = compile([
            'search filter',
            'let k = oscKind.sawInv',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(amount: osc(type: k)).write(o0) }`,
            'use(layer)',
            'use(layer)',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(sameUse.diagnostics, [])
        const sameDetached = unparse({ ...sameUse, vars: [] })
        assert.match(sameDetached, /osc\(type: sawInv\)/)
        assert.deepEqual(compile(sameDetached).diagnostics, [])

        const diffUse = compile([
            'search filter',
            'let k = oscKind.saw',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(amount: osc(type: k)).write(o0) }`,
            'use(layer)',
            'let k = oscKind.tri',
            'use(layer)',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(diffUse.diagnostics, [])
        assert.match(unparse({ ...diffUse, vars: [] }), /osc\(type: k\)/)
    })
})
