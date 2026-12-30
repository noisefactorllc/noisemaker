import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagSkippedEnumLet'
const OP_NAME = '_diagSkippedEnumLet'

registerOp(OP_KEY, {
    name: OP_NAME,
    namespace: 'filter',
    args: [
        { name: 'mode', type: 'member', enum: 'oscKind', default: 0 },
        { name: 'band', type: 'member', enum: 'audioBand', default: 0 },
        { name: 'kind', type: 'int', enum: 'oscKind', default: 0 },
        { name: 'pick', type: 'int', choices: { alpha: 0, beta: 1 }, default: 0 }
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

function numericArg(value) {
    return value && typeof value === 'object' && Object.hasOwn(value, 'value') ? value.value : value
}

describe('detached enum members in skipped scene filters', () => {
    for (const [label, form] of [
        ['named', `/* mode */ mode: k, /* band */ band: b, kind: k /* end */`],
        ['positional', `/* mode */ k, /* band */ b, k /* end */`]
    ]) {
        it(`preserves detached ${label} enum members in skipped maybe(0) statements without shifting overrides`, () => {
            const compiled = program([
                'search filter',
                'let k = oscKind.saw',
                'let b = audioBand.mid',
                'scene(mesh("box")).write(o1)',
                `maybe(0) { read(o1).${OP_NAME}(${form}).write(o0) }`,
                `read(o1).${OP_NAME}(mode: sine, band: low, kind: sine).write(o2)`,
                'render(o2)'
            ].join('\n'))

            const live = unparse(compiled)
            const enabledArgs = (source) => {
                const first = findFilterSteps(program(source.replace('maybe(0)', 'maybe(1)')))[0].step.args
                return [numericArg(first.mode), numericArg(first.band), numericArg(first.kind)]
            }

            // Live declarations stay editable
            assert.deepEqual(
                enabledArgs(live.replace('oscKind.saw', 'oscKind.tri').replace('audioBand.mid', 'audioBand.high')),
                [1, 2, 1]
            )

            // Partial detachment recovers only the missing binding
            const onlyKDetached = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'b') })
            assert.match(onlyKDetached, /\bb\b/)
            assert.doesNotMatch(onlyKDetached, /\bk\b/)
            assert.deepEqual(enabledArgs(onlyKDetached.replace('audioBand.mid', 'audioBand.high')), [2, 2, 2])

            const onlyBDetached = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'k') })
            assert.match(onlyBDetached, /\bk\b/)
            assert.doesNotMatch(onlyBDetached, /\bb\b/)
            assert.deepEqual(enabledArgs(onlyBDetached.replace('oscKind.saw', 'oscKind.square')), [4, 1, 4])

            // Full detachment preserves enum values, skipped state, compile decisions, comments, and following live override
            const liveFollowIndex = findFilterSteps(compiled)[0].index
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached, { [liveFollowIndex]: { band: 2 } })
            const reopened = program(saved)
            assert.deepEqual(reopened.plans[1].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(numericArg(findFilterSteps(reopened)[0].step.args.band), 2)
            assert.deepEqual(enabledArgs(saved), [2, 1, 2])
            assert.doesNotMatch(saved, /\b(?:k|b)\b/)
            for (const mark of ['/* mode */', '/* band */', '/* end */']) {
                assert.equal(saved.split(mark).length, 2)
            }
            assert.equal(unparse(reopened), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['k', 'b'] }), /\bk\b[\s\S]*\bb\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached ${label} enum members in skipped maybe(0) tails without shifting overrides`, () => {
            const compiled = program([
                'search filter',
                'let k = oscKind.saw',
                'let b = audioBand.mid',
                'scene(mesh("box")).write(o1)',
                'read(o1)',
                `  .maybe(0) { .${OP_NAME}(${form}) }`,
                `  .${OP_NAME}(mode: sine, band: low, kind: sine)`,
                '  .write(o0)',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            const enabledArgs = (source) => {
                const first = findFilterSteps(program(source.replace('maybe(0)', 'maybe(1)')))[0].step.args
                return [numericArg(first.mode), numericArg(first.band), numericArg(first.kind)]
            }

            assert.deepEqual(
                enabledArgs(live.replace('oscKind.saw', 'oscKind.tri').replace('audioBand.mid', 'audioBand.high')),
                [1, 2, 1]
            )

            const liveFollowIndex = findFilterSteps(compiled)[0].index
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached, { [liveFollowIndex]: { band: 2 } })
            const reopened = program(saved)
            assert.equal(findFilterSteps(reopened).length, 1)
            assert.equal(numericArg(findFilterSteps(reopened)[0].step.args.band), 2)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.deepEqual(enabledArgs(saved), [2, 1, 2])
            assert.doesNotMatch(saved, /\b(?:k|b)\b/)
            for (const mark of ['/* mode */', '/* band */', '/* end */']) {
                assert.equal(saved.split(mark).length, 2)
            }
            assert.equal(unparse(reopened), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['k', 'b'] }), /\bk\b[\s\S]*\bb\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves local lets, choices-backed enums, and shared-part consensus across skipped and live uses', () => {
        // Local let inside maybe(0) stays live while outer enum let recovers
        const localCompiled = program([
            'search filter',
            'let k = oscKind.saw',
            'scene(mesh("box")).write(o1)',
            'maybe(0) {',
            '  let localBand = audioBand.high',
            `  read(o1).${OP_NAME}(mode: k, band: localBand).write(o0)`,
            '}',
            'render(o0)'
        ].join('\n'))
        const localSaved = unparse({ ...localCompiled, vars: [] })
        assert.match(localSaved, /mode: saw, band: localBand/)
        const localEnabled = findFilterSteps(program(localSaved.replace('maybe(0)', 'maybe(1)')))[0].step.args
        assert.deepEqual([numericArg(localEnabled.mode), numericArg(localEnabled.band)], [2, 2])
        assert.equal(unparse(program(localSaved)), localSaved)

        // Shared part across skipped and live uses: matching recovers, conflicting does not guess
        const sharedCompiled = program([
            'search filter',
            'let k = oscKind.saw',
            'let b = audioBand.mid',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(mode: k, band: b).write(o0) }`,
            'maybe(0) { use(layer, _id: "skipped") }',
            'use(layer, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const sharedSaved = unparse({ ...sharedCompiled, vars: [] })
        assert.doesNotMatch(sharedSaved, /\b(?:k|b)\b/)
        const sharedEnabled = findFilterSteps(program(sharedSaved.replace('maybe(0)', 'maybe(1)')))
        assert.equal(sharedEnabled.length, 2)
        assert.deepEqual(
            sharedEnabled.map(({ step }) => [numericArg(step.args.mode), numericArg(step.args.band)]),
            [[2, 1], [2, 1]]
        )
        assert.equal(unparse(program(sharedSaved)), sharedSaved)

        const conflictCompiled = program([
            'search filter',
            'let k = oscKind.saw',
            'let b = audioBand.mid',
            'scene(mesh("box")).write(o1)',
            `part layer { read(o1).${OP_NAME}(mode: k, band: b).write(o0) }`,
            'maybe(0) { use(layer, _id: "skipped") }',
            'let k = oscKind.tri',
            'use(layer, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const conflictSaved = unparse({ ...conflictCompiled, vars: [] })
        assert.match(conflictSaved, /mode: k, band: mid/)
    })
})
