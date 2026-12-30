import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagCompiledMidiControlLet'
const OP_NAME = '_diagCompiledMidiControlLet'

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

function midiSummary(midi) {
    if (!midi || typeof midi !== 'object') return midi
    return {
        type: midi.type,
        channel: midi.channel,
        mode: midi.mode,
        cc: midi.cc,
        nrpn: midi.nrpn,
        zone: midi.zone,
        members: midi.members,
        min: midiSummary(midi.min),
        max: midiSummary(midi.max),
        sensitivity: midiSummary(midi.sensitivity),
        name: midi.name,
        id: midi.id
    }
}

describe('detached midi control lets in compiled scene filters', () => {
    it('recovers detached channel, min, max, and sensitivity while keeping visible lets editable and round-trips stable', () => {
        const src = [
            'search filter',
            'let ch = 3',
            'let lo = 0.2',
            'let hi = 0.8',
            'let s = 2',
            'scene(mesh("box")).write(o1)',
            `read(o1).${OP_NAME}(amount: midi(channel: ch, min: lo, max: hi, sensitivity: s)).write(o0)`,
            'render(o0)'
        ].join('\n')

        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        const { step, index } = findFilterStep(compiled)
        const expected = midiSummary(step.args.amount)
        assert.equal(expected.channel, 3)
        assert.equal(expected.min, 0.2)
        assert.equal(expected.max, 0.8)
        assert.equal(expected.sensitivity, 2)

        // Intact declarations preserve editable let names
        const normal = unparse(compiled)
        assert.match(normal, /midi\(channel: ch, min: lo, max: hi, sensitivity: s\)/)
        const normalRecompiled = compile(normal)
        assert.deepEqual(normalRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(normalRecompiled).step.args.amount), expected)

        // Partial detachment keeps visible declarations and recovers detached ones
        const partial = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'ch' || v.name === 'hi') })
        assert.match(partial, /midi\(channel: ch, min: 0\.2, max: hi, sensitivity: 2\)/)
        const partialRecompiled = compile(partial)
        assert.deepEqual(partialRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(partialRecompiled).step.args.amount), expected)
        assert.equal(unparse(partialRecompiled), partial)

        // Full detachment recovers every midi parameter
        const detached = unparse({ ...compiled, vars: [] })
        assert.match(detached, /midi\(channel: 3, min: 0\.2, max: 0\.8, sensitivity: 2\)/)
        assert.doesNotMatch(detached, /\b(?:ch|lo|hi|s)\b/)
        const recompiled = compile(detached)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(recompiled).step.args.amount), expected)
        assert.equal(unparse(recompiled), detached)

        // Echo override on detached program still recovers resolved values
        const echoedDetached = unparse({ ...compiled, vars: [] }, { [index]: { amount: step.args.amount } })
        assert.match(echoedDetached, /midi\(channel: 3, min: 0\.2, max: 0\.8, sensitivity: 2\)/)
        assert.deepEqual(compile(echoedDetached).diagnostics, [])

        // Real host edits override compiled midi values
        const editedMidi = unparse(compiled, {
            [index]: { amount: { type: 'Midi', channel: 7, mode: 4, min: 0.1, max: 0.9, sensitivity: 1 } }
        })
        assert.match(editedMidi, /midi\(channel: 7, min: 0\.1, max: 0\.9\)/)
        assert.equal(midiSummary(findFilterStep(compile(editedMidi)).step.args.amount).channel, 7)
    })

    it('recovers detached midi aliases, mode/cc/nrpn/zone lets, and saved filter calls', () => {
        // Saved midi alias under intact, partial, and full detachment
        const aliasSrc = [
            'search filter',
            'let ch = 3',
            'let lo = 0.2',
            'let m = midi(channel: ch, min: lo)',
            'scene(mesh("box")).write(o1)',
            `read(o1).${OP_NAME}(amount: m).write(o0)`,
            'render(o0)'
        ].join('\n')
        const alias = compile(aliasSrc)
        assert.deepEqual(alias.diagnostics, [])
        const expectedAlias = midiSummary(findFilterStep(alias).step.args.amount)
        assert.match(unparse(alias), /amount: m\b/)

        const aliasOnlyRemoved = unparse({ ...alias, vars: alias.vars.filter(v => v.name === 'ch' || v.name === 'lo') })
        assert.match(aliasOnlyRemoved, /midi\(channel: ch, min: lo\)/)
        const aliasOnlyRecompiled = compile(aliasOnlyRemoved)
        assert.deepEqual(aliasOnlyRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(aliasOnlyRecompiled).step.args.amount), expectedAlias)

        const aliasDetached = unparse({ ...alias, vars: [] })
        assert.match(aliasDetached, /midi\(channel: 3, min: 0\.2\)/)
        assert.doesNotMatch(aliasDetached, /\b(?:ch|lo|m)\b/)
        const aliasRecompiled = compile(aliasDetached)
        assert.deepEqual(aliasRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(aliasRecompiled).step.args.amount), expectedAlias)
        assert.equal(unparse(aliasRecompiled), aliasDetached)

        // Detached mode and cc bindings recover enum keyword + cc number
        const ccSrc = [
            'search filter',
            'let ch = 2',
            'let c = 74',
            'let md = midiMode.cc',
            'scene(mesh("box")).write(o1)',
            `read(o1).${OP_NAME}(amount: midi(channel: ch, mode: md, cc: c)).write(o0)`,
            'render(o0)'
        ].join('\n')
        const cc = compile(ccSrc)
        assert.deepEqual(cc.diagnostics, [])
        const expectedCc = midiSummary(findFilterStep(cc).step.args.amount)
        assert.match(unparse(cc), /midi\(channel: ch, mode: md, cc: c\)/)

        const ccDetached = unparse({ ...cc, vars: [] })
        assert.match(ccDetached, /midi\(channel: 2, mode: cc, cc: 74\)/)
        assert.doesNotMatch(ccDetached, /\b(?:ch|md|c)\b/)
        const ccRecompiled = compile(ccDetached)
        assert.deepEqual(ccRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(ccRecompiled).step.args.amount), expectedCc)
        assert.equal(unparse(ccRecompiled), ccDetached)

        // Saved filter call with midi control lets
        const savedFilterSrc = [
            'search filter',
            'let ch = 4',
            'let s = 1.5',
            `let fx = ${OP_NAME}(amount: midi(channel: ch, sensitivity: s))`,
            'scene(mesh("box")).write(o1)',
            'read(o1).fx().write(o0)',
            'render(o0)'
        ].join('\n')
        const savedFilter = compile(savedFilterSrc)
        assert.deepEqual(savedFilter.diagnostics, [])
        const expectedSaved = midiSummary(findFilterStep(savedFilter).step.args.amount)
        const savedDetached = unparse({ ...savedFilter, vars: [] })
        assert.match(savedDetached, /midi\(channel: 4, sensitivity: 1\.5\)/)
        const savedRecompiled = compile(savedDetached)
        assert.deepEqual(savedRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(savedRecompiled).step.args.amount), expectedSaved)
        assert.equal(unparse(savedRecompiled), savedDetached)
    })
})
