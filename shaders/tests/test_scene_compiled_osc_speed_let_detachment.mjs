import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagCompiledOscSpeedLet'
const OP_NAME = '_diagCompiledOscSpeedLet'

registerOp(OP_KEY, {
    name: OP_NAME,
    namespace: 'filter',
    args: [
        { name: 'amount', type: 'float', default: 0.5, min: 0, max: 1 }
    ]
})

function findFilterStep(compiled) {
    let index = 0
    for (const plan of compiled.plans || []) {
        if (!Array.isArray(plan?.chain)) continue
        for (const step of plan.chain) {
            if (step.op === OP_KEY) return { step, index }
            index++
        }
    }
    return null
}

function oscSummary(osc) {
    if (!osc || typeof osc !== 'object') return osc
    return {
        type: osc.type,
        oscType: osc.oscType,
        min: osc.min,
        max: osc.max,
        speed: oscSummary(osc.speed),
        offset: oscSummary(osc.offset),
        seed: oscSummary(osc.seed)
    }
}

describe('detached osc parameter lets in compiled scene filters', () => {
    it('recovers detached osc speed and other osc parameters while preserving live visible names and round trips', () => {
        const src = [
            'search filter',
            'let f = 2',
            'scene(mesh("box")).write(o1)',
            `read(o1).${OP_NAME}(amount: osc(speed: f)).write(o0)`,
            'render(o0)'
        ].join('\n')

        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        const { step, index } = findFilterStep(compiled)
        const expected = oscSummary(step.args.amount)
        assert.equal(expected.speed, 2)

        // Visible declaration keeps live let name
        const normal = unparse(compiled)
        assert.match(normal, /let f = 2/)
        assert.match(normal, /osc\(type: sine, speed: f\)/)
        const normalRecompiled = compile(normal)
        assert.deepEqual(normalRecompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(normalRecompiled).step.args.amount), expected)

        // Detached declaration recovers the resolved speed literal
        const detached = unparse({ ...compiled, vars: [] })
        assert.match(detached, /osc\(type: sine, speed: 2\)/)
        assert.doesNotMatch(detached, /speed: f\b/)
        const recompiled = compile(detached)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(recompiled).step.args.amount), expected)
        assert.equal(unparse(recompiled), detached)

        // Echo override on detached program still recovers resolved speed
        const echoedDetached = unparse({ ...compiled, vars: [] }, { [index]: { amount: step.args.amount } })
        assert.match(echoedDetached, /osc\(type: sine, speed: 2\)/)
        assert.deepEqual(compile(echoedDetached).diagnostics, [])

        // Real host edits take precedence on both intact and detached programs
        const editedOsc = unparse(compiled, {
            [index]: { amount: { type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 5, offset: 0, seed: 1 } }
        })
        assert.match(editedOsc, /osc\(type: sine, speed: 5\)/)
        assert.equal(oscSummary(findFilterStep(compile(editedOsc)).step.args.amount).speed, 5)

        const editedScalar = unparse({ ...compiled, vars: [] }, { [index]: { amount: 0.75 } })
        assert.match(editedScalar, /amount: 0\.75/)
        assert.equal(findFilterStep(compile(editedScalar)).step.args.amount, 0.75)
    })

    it('handles partial detachment across osc fields, nested osc speed, saved osc aliases, and saved filter calls', () => {
        // Multi-field osc under full and partial detachment
        const multiSrc = [
            'search filter',
            'let lo = 0.2',
            'let hi = 0.8',
            'let f = 2.5',
            'let off = 0.25',
            'let sd = 7',
            'scene(mesh("box")).write(o1)',
            `read(o1).${OP_NAME}(amount: osc(type: noise, min: lo, max: hi, speed: f, offset: off, seed: sd)).write(o0)`,
            'render(o0)'
        ].join('\n')
        const multi = compile(multiSrc)
        assert.deepEqual(multi.diagnostics, [])
        const expectedMulti = oscSummary(findFilterStep(multi).step.args.amount)

        const multiPartial = unparse({ ...multi, vars: multi.vars.filter(v => v.name === 'lo' || v.name === 'sd') })
        assert.match(multiPartial, /min: lo/)
        assert.match(multiPartial, /seed: sd/)
        assert.match(multiPartial, /max: 0\.8/)
        assert.match(multiPartial, /speed: 2\.5/)
        assert.match(multiPartial, /offset: 0\.25/)
        const multiPartialRecompiled = compile(multiPartial)
        assert.deepEqual(multiPartialRecompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(multiPartialRecompiled).step.args.amount), expectedMulti)
        assert.equal(unparse(multiPartialRecompiled), multiPartial)

        const multiDetached = unparse({ ...multi, vars: [] })
        assert.match(multiDetached, /osc\(type: noise, min: 0\.2, max: 0\.8, speed: 2\.5, offset: 0\.25, seed: 7\)/)
        const multiRecompiled = compile(multiDetached)
        assert.deepEqual(multiRecompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(multiRecompiled).step.args.amount), expectedMulti)
        assert.equal(unparse(multiRecompiled), multiDetached)

        // Nested osc(speed: osc(speed: f2))
        const nestedSrc = [
            'search filter',
            'let f2 = 0.5',
            'scene(mesh("box")).write(o1)',
            `read(o1).${OP_NAME}(amount: osc(speed: osc(speed: f2))).write(o0)`,
            'render(o0)'
        ].join('\n')
        const nested = compile(nestedSrc)
        assert.deepEqual(nested.diagnostics, [])
        const expectedNested = oscSummary(findFilterStep(nested).step.args.amount)
        assert.match(unparse(nested), /speed: osc\(type: sine, speed: f2\)/)
        const nestedDetached = unparse({ ...nested, vars: [] })
        assert.match(nestedDetached, /speed: osc\(type: sine, speed: 0\.5\)/)
        const nestedRecompiled = compile(nestedDetached)
        assert.deepEqual(nestedRecompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(nestedRecompiled).step.args.amount), expectedNested)
        assert.equal(unparse(nestedRecompiled), nestedDetached)

        // Saved osc alias `let o = osc(speed: f)` under intact, partial, and full detachment
        const aliasSrc = [
            'search filter',
            'let f = 3',
            'let o = osc(speed: f)',
            'scene(mesh("box")).write(o1)',
            `read(o1).${OP_NAME}(amount: o).write(o0)`,
            'render(o0)'
        ].join('\n')
        const alias = compile(aliasSrc)
        assert.deepEqual(alias.diagnostics, [])
        const expectedAlias = oscSummary(findFilterStep(alias).step.args.amount)
        assert.match(unparse(alias), /amount: o\b/)

        const aliasOnlyRemoved = unparse({ ...alias, vars: alias.vars.filter(v => v.name === 'f') })
        assert.match(aliasOnlyRemoved, /osc\(type: sine, speed: f\)/)
        assert.deepEqual(compile(aliasOnlyRemoved).diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(compile(aliasOnlyRemoved)).step.args.amount), expectedAlias)

        const aliasDetached = unparse({ ...alias, vars: [] })
        assert.match(aliasDetached, /osc\(type: sine, speed: 3\)/)
        assert.doesNotMatch(aliasDetached, /\b[fo]\b/)
        const aliasRecompiled = compile(aliasDetached)
        assert.deepEqual(aliasRecompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(aliasRecompiled).step.args.amount), expectedAlias)
        assert.equal(unparse(aliasRecompiled), aliasDetached)

        // Saved filter call with osc speed let
        const savedFilterSrc = [
            'search filter',
            'let f = 4',
            `let fx = ${OP_NAME}(amount: osc(speed: f))`,
            'scene(mesh("box")).write(o1)',
            'read(o1).fx().write(o0)',
            'render(o0)'
        ].join('\n')
        const savedFilter = compile(savedFilterSrc)
        assert.deepEqual(savedFilter.diagnostics, [])
        const expectedSavedFilter = oscSummary(findFilterStep(savedFilter).step.args.amount)
        const savedFilterDetached = unparse({ ...savedFilter, vars: [] })
        assert.match(savedFilterDetached, /osc\(type: sine, speed: 4\)/)
        const savedFilterRecompiled = compile(savedFilterDetached)
        assert.deepEqual(savedFilterRecompiled.diagnostics, [])
        assert.deepEqual(oscSummary(findFilterStep(savedFilterRecompiled).step.args.amount), expectedSavedFilter)
        assert.equal(unparse(savedFilterRecompiled), savedFilterDetached)
    })
})
