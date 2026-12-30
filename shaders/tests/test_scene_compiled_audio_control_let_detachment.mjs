import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagCompiledAudioControlLet'
const OP_NAME = '_diagCompiledAudioControlLet'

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

function audioSummary(audio) {
    if (!audio || typeof audio !== 'object') return audio
    return {
        type: audio.type,
        band: audio.band,
        min: audioSummary(audio.min),
        max: audioSummary(audio.max),
        channel: audio.channel,
        name: audio.name,
        id: audio.id
    }
}

describe('detached audio control lets in compiled scene filters', () => {
    it('recovers detached min, max, channel, and band lets while keeping visible names editable and round-trips stable', () => {
        const src = [
            'search filter',
            'let lo = 0.1',
            'let hi = 0.9',
            'let ch = 2',
            'scene(mesh("box")).write(o1)',
            `read(o1).${OP_NAME}(amount: audio(band: mid, min: lo, max: hi, channel: ch)).write(o0)`,
            'render(o0)'
        ].join('\n')

        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        const { step, index } = findFilterStep(compiled)
        const expected = audioSummary(step.args.amount)
        assert.equal(expected.band, 1)
        assert.equal(expected.min, 0.1)
        assert.equal(expected.max, 0.9)
        assert.equal(expected.channel, 2)

        // Intact declarations keep editable let names
        const normal = unparse(compiled)
        assert.match(normal, /audio\(band: mid, min: lo, max: hi, channel: ch\)/)
        const normalRecompiled = compile(normal)
        assert.deepEqual(normalRecompiled.diagnostics, [])
        assert.deepEqual(audioSummary(findFilterStep(normalRecompiled).step.args.amount), expected)

        // Partial detachment keeps visible lets and recovers detached ones
        const partial = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'lo' || v.name === 'ch') })
        assert.match(partial, /audio\(band: mid, min: lo, max: 0\.9, channel: ch\)/)
        const partialRecompiled = compile(partial)
        assert.deepEqual(partialRecompiled.diagnostics, [])
        assert.deepEqual(audioSummary(findFilterStep(partialRecompiled).step.args.amount), expected)
        assert.equal(unparse(partialRecompiled), partial)

        // Full detachment recovers every audio parameter
        const detached = unparse({ ...compiled, vars: [] })
        assert.match(detached, /audio\(band: mid, min: 0\.1, max: 0\.9, channel: 2\)/)
        assert.doesNotMatch(detached, /\b(?:lo|hi|ch)\b/)
        const recompiled = compile(detached)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.deepEqual(audioSummary(findFilterStep(recompiled).step.args.amount), expected)
        assert.equal(unparse(recompiled), detached)

        // Echo override on detached program still recovers resolved values
        const echoedDetached = unparse({ ...compiled, vars: [] }, { [index]: { amount: step.args.amount } })
        assert.match(echoedDetached, /audio\(band: mid, min: 0\.1, max: 0\.9, channel: 2\)/)
        assert.deepEqual(compile(echoedDetached).diagnostics, [])

        // Real host edits override compiled audio values
        const editedAudio = unparse(compiled, {
            [index]: { amount: { type: 'Audio', band: 2, min: 0.25, max: 0.75, channel: 3 } }
        })
        assert.match(editedAudio, /audio\(band: high, min: 0\.25, max: 0\.75, channel: 3\)/)
        assert.equal(audioSummary(findFilterStep(compile(editedAudio)).step.args.amount).band, 2)
    })

    it('recovers detached audio aliases, band enum bindings, and saved filter calls', () => {
        // Saved audio alias under intact, partial, and full detachment
        const aliasSrc = [
            'search filter',
            'let lo = 0.2',
            'let ch = 4',
            'let a = audio(band: high, min: lo, channel: ch)',
            'scene(mesh("box")).write(o1)',
            `read(o1).${OP_NAME}(amount: a).write(o0)`,
            'render(o0)'
        ].join('\n')
        const alias = compile(aliasSrc)
        assert.deepEqual(alias.diagnostics, [])
        const expectedAlias = audioSummary(findFilterStep(alias).step.args.amount)
        assert.match(unparse(alias), /amount: a\b/)

        const aliasOnlyRemoved = unparse({ ...alias, vars: alias.vars.filter(v => v.name === 'lo' || v.name === 'ch') })
        assert.match(aliasOnlyRemoved, /audio\(band: high, min: lo, channel: ch\)/)
        const aliasOnlyRecompiled = compile(aliasOnlyRemoved)
        assert.deepEqual(aliasOnlyRecompiled.diagnostics, [])
        assert.deepEqual(audioSummary(findFilterStep(aliasOnlyRecompiled).step.args.amount), expectedAlias)

        const aliasDetached = unparse({ ...alias, vars: [] })
        assert.match(aliasDetached, /audio\(band: high, min: 0\.2, channel: 4\)/)
        assert.doesNotMatch(aliasDetached, /\b(?:lo|ch|a)\b/)
        const aliasRecompiled = compile(aliasDetached)
        assert.deepEqual(aliasRecompiled.diagnostics, [])
        assert.deepEqual(audioSummary(findFilterStep(aliasRecompiled).step.args.amount), expectedAlias)
        assert.equal(unparse(aliasRecompiled), aliasDetached)

        // Detached band enum let recovers canonical band keyword
        const bandSrc = [
            'search filter',
            'let b = audioBand.vol',
            'let hi = 0.8',
            'scene(mesh("box")).write(o1)',
            `read(o1).${OP_NAME}(amount: audio(band: b, max: hi)).write(o0)`,
            'render(o0)'
        ].join('\n')
        const bandCompiled = compile(bandSrc)
        assert.deepEqual(bandCompiled.diagnostics, [])
        const expectedBand = audioSummary(findFilterStep(bandCompiled).step.args.amount)
        assert.match(unparse(bandCompiled), /audio\(band: b, max: hi\)/)

        const bandDetached = unparse({ ...bandCompiled, vars: [] })
        assert.match(bandDetached, /audio\(band: vol, max: 0\.8\)/)
        assert.doesNotMatch(bandDetached, /\b(?:b|hi)\b/)
        const bandRecompiled = compile(bandDetached)
        assert.deepEqual(bandRecompiled.diagnostics, [])
        assert.deepEqual(audioSummary(findFilterStep(bandRecompiled).step.args.amount), expectedBand)
        assert.equal(unparse(bandRecompiled), bandDetached)

        // Saved filter call with audio control lets
        const savedFilterSrc = [
            'search filter',
            'let lo = 0.15',
            'let ch = 3',
            `let fx = ${OP_NAME}(amount: audio(band: low, min: lo, channel: ch))`,
            'scene(mesh("box")).write(o1)',
            'read(o1).fx().write(o0)',
            'render(o0)'
        ].join('\n')
        const savedFilter = compile(savedFilterSrc)
        assert.deepEqual(savedFilter.diagnostics, [])
        const expectedSaved = audioSummary(findFilterStep(savedFilter).step.args.amount)
        const savedDetached = unparse({ ...savedFilter, vars: [] })
        assert.match(savedDetached, /audio\(band: low, min: 0\.15, channel: 3\)/)
        const savedRecompiled = compile(savedDetached)
        assert.deepEqual(savedRecompiled.diagnostics, [])
        assert.deepEqual(audioSummary(findFilterStep(savedRecompiled).step.args.amount), expectedSaved)
        assert.equal(unparse(savedRecompiled), savedDetached)
    })
})
