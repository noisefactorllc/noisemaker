import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagSkippedFilterSkipFlag'
const OP_NAME = '_diagSkippedFilterSkipFlag'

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

function skipFlags(source) {
    return findFilterSteps(program(source)).map(({ step }) => step.args._skip === true)
}

describe('detached filter _skip flags in skipped scene blocks', () => {
    for (const muted of [true, false]) {
        it(`recovers detached ${muted} _skip flag in skipped maybe(0) statements without shifting overrides`, () => {
            const compiled = program([
                'search filter',
                `let f = ${muted}`,
                'scene(mesh("box")).write(o1)',
                `maybe(0) { read(o1).${OP_NAME}(/* flag */ _skip: f /* end */).write(o0) }`,
                `read(o1).${OP_NAME}(amount: 0.25).write(o2)`,
                'render(o2)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const live = unparse(compiled)
            assert.deepEqual(skipFlags(enable(live.replace(`= ${muted}`, `= ${!muted}`))), [!muted, false])

            const followIndex = findFilterSteps(compiled)[0].index
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached, { [followIndex]: { amount: 0.85 } })
            const reopened = program(saved)
            assert.deepEqual(reopened.plans[1].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(findFilterSteps(reopened)[0].step.args.amount, 0.85)
            assert.deepEqual(skipFlags(saved), [false])
            assert.deepEqual(skipFlags(enable(saved)), [muted, false])
            assert.doesNotMatch(saved, /\bf\b/)
            assert.equal(saved.split('/* flag */').length, 2)
            assert.ok(saved.indexOf('/* flag */') < saved.indexOf('/* end */'))
            assert.equal(unparse(reopened), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['f'] }), /_skip: f/)
            assert.equal(unparse(compiled), live)
        })

        it(`recovers detached ${muted} _skip flag in skipped maybe(0) tails without shifting overrides`, () => {
            const compiled = program([
                'search filter',
                `let f = ${muted}`,
                'scene(mesh("box")).write(o1)',
                'read(o1)',
                `  .maybe(0) { .${OP_NAME}(/* flag */ _skip: f /* end */) }`,
                `  .${OP_NAME}(amount: 0.25)`,
                '  .write(o0)',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const live = unparse(compiled)
            assert.deepEqual(skipFlags(enable(live.replace(`= ${muted}`, `= ${!muted}`))), [!muted, false])

            const followIndex = findFilterSteps(compiled)[0].index
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached, { [followIndex]: { amount: 0.75 } })
            const reopened = program(saved)
            assert.equal(findFilterSteps(reopened).length, 1)
            assert.equal(findFilterSteps(reopened)[0].step.args.amount, 0.75)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.deepEqual(skipFlags(saved), [false])
            assert.deepEqual(skipFlags(enable(saved)), [muted, false])
            assert.doesNotMatch(saved, /\bf\b/)
            assert.equal(saved.split('/* flag */').length, 2)
            assert.ok(saved.indexOf('/* flag */') < saved.indexOf('/* end */'))
            assert.equal(unparse(reopened), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['f'] }), /_skip: f/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves local lets and shared-part consensus across skipped and live filter _skip uses', () => {
        const enable = source => source.replace('maybe(0)', 'maybe(1)')

        const localCompiled = program([
            'search filter',
            'let outerOff = true',
            'scene(mesh("box")).write(o1)',
            'maybe(0) {',
            '  let localOff = false',
            `  read(o1).${OP_NAME}(_skip: localOff).${OP_NAME}(_skip: outerOff).write(o0)`,
            '}',
            'render(o0)'
        ].join('\n'))
        const localSaved = unparse({ ...localCompiled, vars: [] })
        assert.match(localSaved, /_skip: localOff/)
        assert.match(localSaved, /_skip: true/)
        assert.doesNotMatch(localSaved, /\bouterOff\b/)
        assert.deepEqual(skipFlags(enable(localSaved)), [false, true])
        assert.equal(unparse(program(localSaved)), localSaved)

        const sharedCompiled = program([
            'search filter',
            'let f = true',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(_skip: f).write(o0) }`,
            'maybe(0) { use(layer, _id: "skipped") }',
            'use(layer, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const sharedSaved = unparse({ ...sharedCompiled, vars: [] })
        assert.doesNotMatch(sharedSaved, /\bf\b/)
        assert.deepEqual(skipFlags(enable(sharedSaved)), [true, true])
        assert.equal(unparse(program(sharedSaved)), sharedSaved)

        const conflictCompiled = program([
            'search filter',
            'let f = true',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(_skip: f).write(o0) }`,
            'maybe(0) { use(layer, _id: "skipped") }',
            'let f = false',
            'use(layer, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.match(unparse({ ...conflictCompiled, vars: [] }), /_skip: f/)
    })
})
