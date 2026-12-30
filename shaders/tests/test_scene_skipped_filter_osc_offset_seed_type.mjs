import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagSkippedOscOffsetSeedType'
const OP_NAME = '_diagSkippedOscOffsetSeedType'

registerOp(OP_KEY, {
    name: OP_NAME,
    namespace: 'filter',
    args: [
        { name: 'amount', type: 'float', default: 0.5, min: 0, max: 1 }
    ]
})

function program(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    return compiled
}

function findFilterSteps(compiled) {
    const found = []
    let index = 0
    const visit = (plans) => {
        for (const plan of plans || []) {
            if (Array.isArray(plan?.chain)) {
                for (const step of plan.chain) {
                    if (step.op === OP_KEY) found.push({ step, index })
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

function oscTriple(osc) {
    return [osc.oscType, osc.offset, osc.seed]
}

describe('detached oscillator offset, seed, and type in skipped scene filters', () => {
    for (const [label, form] of [
        ['named', '/* osc */ amount: osc(type: k, offset: off, seed: sd) /* end */'],
        ['positional', '/* osc */ osc(type: k, offset: off, seed: sd) /* end */']
    ]) {
        it(`preserves detached ${label} osc type/offset/seed in skipped maybe(0) statements without shifting overrides`, () => {
            const compiled = program([
                'search filter',
                'let k = oscKind.saw',
                'let off = 0.2',
                'let sd = 7',
                'scene(mesh("box")).write(o1)',
                `maybe(0) { read(o1).${OP_NAME}(${form}).write(o0) }`,
                `read(o1).${OP_NAME}(amount: 0.25).write(o2)`,
                'render(o2)'
            ].join('\n'))

            const live = unparse(compiled)
            const enabledTriple = (source) => oscTriple(findFilterSteps(program(source.replace('maybe(0)', 'maybe(1)')))[0].step.args.amount)

            // Visible declarations remain live and editable
            assert.deepEqual(
                enabledTriple(
                    live.replace('oscKind.saw', 'oscKind.noise1d')
                        .replace('let off = 0.2', 'let off = 0.45')
                        .replace('let sd = 7', 'let sd = 11')
                ),
                [5, 0.45, 11]
            )

            // Partial detachment keeps visible lets editable and recovers missing ones
            const partial = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'off') })
            assert.match(partial, /osc\(type: saw, offset: off, seed: 7\)/)
            assert.doesNotMatch(partial, /\b(?:k|sd)\b/)
            assert.deepEqual(enabledTriple(partial.replace('let off = 0.2', 'let off = 0.6')), [2, 0.6, 7])

            // Full detachment preserves resolved values, skipped state, decisions, comments, and following live override
            const followIndex = findFilterSteps(compiled)[0].index
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached, { [followIndex]: { amount: 0.9 } })
            const reopened = program(saved)
            assert.deepEqual(reopened.plans[1].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(findFilterSteps(reopened)[0].step.args.amount, 0.9)
            assert.deepEqual(enabledTriple(saved), [2, 0.2, 7])
            assert.doesNotMatch(saved, /\b(?:k|off|sd)\b/)
            for (const mark of ['/* osc */', '/* end */']) assert.equal(saved.split(mark).length, 2)
            assert.equal(unparse(reopened), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['k', 'off', 'sd'] }), /osc\(type: k, offset: off, seed: sd\)/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached ${label} osc type/offset/seed in skipped maybe(0) tails without shifting overrides`, () => {
            const compiled = program([
                'search filter',
                'let k = oscKind.tri',
                'let off = 0.35',
                'let sd = 9',
                'scene(mesh("box")).write(o1)',
                'read(o1)',
                `  .maybe(0) { .${OP_NAME}(${form}) }`,
                `  .${OP_NAME}(amount: 0.25)`,
                '  .write(o0)',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            const enabledTriple = (source) => oscTriple(findFilterSteps(program(source.replace('maybe(0)', 'maybe(1)')))[0].step.args.amount)

            assert.deepEqual(
                enabledTriple(
                    live.replace('oscKind.tri', 'oscKind.square')
                        .replace('let off = 0.35', 'let off = 0.5')
                        .replace('let sd = 9', 'let sd = 13')
                ),
                [4, 0.5, 13]
            )

            const followIndex = findFilterSteps(compiled)[0].index
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached, { [followIndex]: { amount: 0.8 } })
            const reopened = program(saved)
            assert.equal(findFilterSteps(reopened).length, 1)
            assert.equal(findFilterSteps(reopened)[0].step.args.amount, 0.8)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.deepEqual(enabledTriple(saved), [1, 0.35, 9])
            assert.doesNotMatch(saved, /\b(?:k|off|sd)\b/)
            for (const mark of ['/* osc */', '/* end */']) assert.equal(saved.split(mark).length, 2)
            assert.equal(unparse(reopened), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['k', 'off', 'sd'] }), /osc\(type: k, offset: off, seed: sd\)/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves default values, individual field detachment, local lets, and shared-part consensus across skipped and live uses', () => {
        // Default sine/0/1 values stay editable when visible and recover cleanly when detached
        const defCompiled = program([
            'search filter',
            'let k = oscKind.sine',
            'let off = 0',
            'let sd = 1',
            'scene(mesh("box")).write(o1)',
            `maybe(0) { read(o1).${OP_NAME}(amount: osc(type: k, offset: off, seed: sd)).write(o0) }`,
            'render(o0)'
        ].join('\n'))
        assert.match(unparse(defCompiled), /osc\(type: k, offset: off, seed: sd\)/)
        const defPartial = unparse({ ...defCompiled, vars: defCompiled.vars.filter(v => v.name === 'off' || v.name === 'sd') })
        assert.match(defPartial, /osc\(type: sine, offset: off, seed: sd\)/)
        assert.doesNotMatch(defPartial, /\bk\b/)
        assert.deepEqual(oscTriple(findFilterSteps(program(defPartial.replace('maybe(0)', 'maybe(1)')))[0].step.args.amount), [0, 0, 1])

        const defAll = unparse({ ...defCompiled, vars: [] })
        assert.match(defAll, /osc\(type: sine\)/)
        assert.doesNotMatch(defAll, /\b(?:k|off|sd)\b/)
        assert.deepEqual(oscTriple(findFilterSteps(program(defAll.replace('maybe(0)', 'maybe(1)')))[0].step.args.amount), [0, 0, 1])
        assert.equal(unparse(program(defAll)), defAll)

        // Single-field detachment (only offset, only seed, only type)
        for (const [field, val, expected] of [
            ['offset', '0.25', [0, 0.25, 1]],
            ['seed', '12', [0, 0, 12]],
            ['type', 'oscKind.sawInv', [3, 0, 1]]
        ]) {
            const single = program([
                'search filter',
                `let f = ${val}`,
                'scene(mesh("box")).write(o1)',
                `maybe(0) { read(o1).${OP_NAME}(amount: osc(${field}: f)).write(o0) }`,
                'render(o0)'
            ].join('\n'))
            const saved = unparse({ ...single, vars: [] })
            assert.doesNotMatch(saved, /\bf\b/)
            assert.deepEqual(oscTriple(findFilterSteps(program(saved.replace('maybe(0)', 'maybe(1)')))[0].step.args.amount), expected)
            assert.equal(unparse(program(saved)), saved)
        }

        // Local let inside maybe(0) stays editable while outer lets recover
        const localCompiled = program([
            'search filter',
            'let outerType = oscKind.noise2d',
            'scene(mesh("box")).write(o1)',
            'maybe(0) {',
            '  let localSeed = 8',
            `  read(o1).${OP_NAME}(amount: osc(type: outerType, seed: localSeed)).write(o0)`,
            '}',
            'render(o0)'
        ].join('\n'))
        const localSaved = unparse({ ...localCompiled, vars: [] })
        assert.match(localSaved, /osc\(type: noise2d, seed: localSeed\)/)
        assert.deepEqual(oscTriple(findFilterSteps(program(localSaved.replace('maybe(0)', 'maybe(1)')))[0].step.args.amount), [6, 0, 8])

        // Shared part consensus across skipped and live uses
        const sharedCompiled = program([
            'search filter',
            'let k = oscKind.saw',
            'let off = 0.2',
            'let sd = 4',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(amount: osc(type: k, offset: off, seed: sd)).write(o0) }`,
            'maybe(0) { use(layer, _id: "skipped") }',
            'use(layer, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const sharedSaved = unparse({ ...sharedCompiled, vars: [] })
        assert.doesNotMatch(sharedSaved, /\b(?:k|off|sd)\b/)
        const sharedEnabled = findFilterSteps(program(sharedSaved.replace('maybe(0)', 'maybe(1)')))
        assert.equal(sharedEnabled.length, 2)
        assert.deepEqual(sharedEnabled.map(({ step }) => oscTriple(step.args.amount)), [[2, 0.2, 4], [2, 0.2, 4]])
        assert.equal(unparse(program(sharedSaved)), sharedSaved)

        const conflictCompiled = program([
            'search filter',
            'let k = oscKind.saw',
            'let off = 0.2',
            'let sd = 4',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(amount: osc(type: k, offset: off, seed: sd)).write(o0) }`,
            'maybe(0) { use(layer, _id: "skipped") }',
            'let off = 0.8',
            'use(layer, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...conflictCompiled, vars: [] }), /osc\(type: saw, offset: off, seed: 4\)/)
    })
})
