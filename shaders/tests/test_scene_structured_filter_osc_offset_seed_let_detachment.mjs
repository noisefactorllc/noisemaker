import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagStructuredOscOffsetSeed'
const OP_NAME = '_diagStructuredOscOffsetSeed'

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

describe('detached oscillator offset and seed lets in structured scene filters', () => {
    it('recovers detached offset and seed in active part and maybe filters while preserving visible names, defaults, and overrides', () => {
        const partSrc = [
            'search filter',
            'let off = 0.2',
            'let sd = 7',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(amount: osc(offset: off, seed: sd)).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(partSrc)
        assert.deepEqual(compiled.diagnostics, [])
        const { step, index } = findFilterStep(compiled)
        const expected = oscSummary(step.args.amount)
        assert.equal(expected.offset, 0.2)
        assert.equal(expected.seed, 7)

        // Visible declarations stay live and editable
        const live = unparse(compiled)
        assert.match(live, /osc\(type: sine, offset: off, seed: sd\)/)
        const editedLive = compile(live.replace('let off = 0.2', 'let off = 0.4').replace('let sd = 7', 'let sd = 9'))
        assert.deepEqual(editedLive.diagnostics, [])
        assert.equal(findFilterStep(editedLive).step.args.amount.offset, 0.4)
        assert.equal(findFilterStep(editedLive).step.args.amount.seed, 9)

        // Partial detachment recovers only the missing let
        const offRemoved = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'sd') })
        assert.match(offRemoved, /osc\(type: sine, offset: 0\.2, seed: sd\)/)
        assert.doesNotMatch(offRemoved, /\boff\b/)
        const offRemovedRecompiled = compile(offRemoved)
        assert.deepEqual(offRemovedRecompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(offRemovedRecompiled).step.args.amount), expected)
        assert.equal(unparse(offRemovedRecompiled), offRemoved)

        const sdRemoved = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'off') })
        assert.match(sdRemoved, /osc\(type: sine, offset: off, seed: 7\)/)
        assert.doesNotMatch(sdRemoved, /\bsd\b/)
        const sdRemovedRecompiled = compile(sdRemoved)
        assert.deepEqual(sdRemovedRecompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(sdRemovedRecompiled).step.args.amount), expected)
        assert.equal(unparse(sdRemovedRecompiled), sdRemoved)

        // Full detachment recovers both values and round-trips stably
        const detached = unparse({ ...compiled, vars: [] })
        assert.match(detached, /osc\(type: sine, offset: 0\.2, seed: 7\)/)
        assert.doesNotMatch(detached, /\b(?:off|sd)\b/)
        const recompiled = compile(detached)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(recompiled).step.args.amount), expected)
        assert.equal(unparse(recompiled), detached)

        // Echo override keeps detached recovery; real host edit overrides cleanly
        const echoed = unparse({ ...compiled, vars: [] }, { [index]: { amount: step.args.amount } })
        assert.match(echoed, /osc\(type: sine, offset: 0\.2, seed: 7\)/)
        assert.deepEqual(compile(echoed).diagnostics, [])

        const edited = unparse({ ...compiled, vars: [] }, {
            [index]: { amount: { type: 'Oscillator', oscType: 5, min: 0, max: 1, speed: 1, offset: 0.75, seed: 3 } }
        })
        assert.match(edited, /type: noise1d, offset: 0\.75, seed: 3/)
        const editedRecompiled = compile(edited)
        assert.deepEqual(editedRecompiled.diagnostics, [])
        assert.equal(findFilterStep(editedRecompiled).step.args.amount.offset, 0.75)
        assert.equal(findFilterStep(editedRecompiled).step.args.amount.seed, 3)

        // Active maybe(1) body recovery with positional arg and comments
        const maybeSrc = [
            'search filter',
            'let off = 0.35',
            'let sd = 11',
            'scene(mesh("box")).write(o1)',
            'maybe(1) {',
            `  read(o1).${OP_NAME}(/* phase */ osc(offset: off, seed: sd)).write(o0)`,
            '}',
            'render(o0)'
        ].join('\n')
        const maybeCompiled = compile(maybeSrc)
        assert.deepEqual(maybeCompiled.diagnostics, [])
        const expectedMaybe = oscSummary(findFilterStep(maybeCompiled).step.args.amount)
        const maybeDetached = unparse({ ...maybeCompiled, vars: [] })
        assert.match(maybeDetached, /\/\* phase \*\/\s*\n\s*osc\(type: sine, offset: 0\.35, seed: 11\)/)
        const maybeRecompiled = compile(maybeDetached)
        assert.deepEqual(maybeRecompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(maybeRecompiled).step.args.amount), expectedMaybe)
        assert.equal(unparse(maybeRecompiled), maybeDetached)
    })

    it('preserves default-valued visible lets, local part lets, and shared-part consensus', () => {
        // Visible default-valued offset=0 and seed=1 stay editable across intact and partial saves
        const defaultSrc = [
            'search filter',
            'let off = 0',
            'let sd = 1',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(amount: osc(offset: off, seed: sd)).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const defCompiled = compile(defaultSrc)
        assert.deepEqual(defCompiled.diagnostics, [])
        assert.match(unparse(defCompiled), /osc\(type: sine, offset: off, seed: sd\)/)

        const defOffOnly = unparse({ ...defCompiled, vars: defCompiled.vars.filter(v => v.name === 'sd') })
        assert.match(defOffOnly, /osc\(type: sine, seed: sd\)/)
        assert.doesNotMatch(defOffOnly, /\boff\b/)
        assert.deepEqual(compile(defOffOnly).diagnostics, [])

        const defAllDetached = unparse({ ...defCompiled, vars: [] })
        assert.match(defAllDetached, /osc\(type: sine\)/)
        assert.doesNotMatch(defAllDetached, /\b(?:off|sd)\b/)
        assert.deepEqual(compile(defAllDetached).diagnostics, [])

        // Local let inside part stays editable while outer let recovers
        const localSrc = [
            'search filter',
            'let outerOff = 0.25',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            '  let localSeed = 5',
            `  read(o1).${OP_NAME}(amount: osc(offset: outerOff, seed: localSeed)).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const localCompiled = compile(localSrc)
        assert.deepEqual(localCompiled.diagnostics, [])
        const localDetached = unparse({ ...localCompiled, vars: [] })
        assert.match(localDetached, /osc\(type: sine, offset: 0\.25, seed: localSeed\)/)
        assert.deepEqual(compile(localDetached).diagnostics, [])
        assert.equal(unparse(compile(localDetached)), localDetached)

        // Shared part consensus: identical values recover, conflicting values do not guess
        const sameUse = compile([
            'search filter',
            'let off = 0.2',
            'let sd = 4',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(amount: osc(offset: off, seed: sd)).write(o0) }`,
            'use(layer)',
            'use(layer)',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(sameUse.diagnostics, [])
        const sameDetached = unparse({ ...sameUse, vars: [] })
        assert.match(sameDetached, /osc\(type: sine, offset: 0\.2, seed: 4\)/)
        assert.deepEqual(compile(sameDetached).diagnostics, [])

        const diffUse = compile([
            'search filter',
            'let off = 0.2',
            'let sd = 4',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(amount: osc(offset: off, seed: sd)).write(o0) }`,
            'use(layer)',
            'let off = 0.6',
            'use(layer)',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(diffUse.diagnostics, [])
        assert.match(unparse({ ...diffUse, vars: [] }), /osc\(type: sine, offset: off, seed: 4\)/)
    })
})
