import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

const OP_KEY = 'filter._diagStructuredMidiLet'
const OP_NAME = '_diagStructuredMidiLet'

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
                for (const branch of plan.elif || []) visit(branch.then)
                visit(plan.else)
            }
        }
    }
    visit(compiled.plans)
    return found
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

describe('detached midi control lets in structured direct filters', () => {
    it('recovers detached midi control parameters in part and maybe bodies while keeping visible names, echo overrides, and real edits', () => {
        const partSrc = [
            'search filter',
            'let ch = 3',
            'let lo = 0.2',
            'let hi = 0.8',
            'let s = 2',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(amount: midi(channel: ch, min: lo, max: hi, sensitivity: s)).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(partSrc)
        assert.deepEqual(compiled.diagnostics, [])
        const { step, index } = findFilterStep(compiled)
        const expected = midiSummary(step.args.amount)
        assert.equal(expected.channel, 3)
        assert.equal(expected.min, 0.2)
        assert.equal(expected.max, 0.8)
        assert.equal(expected.sensitivity, 2)

        // Visible declarations remain editable by name
        const normal = unparse(compiled)
        assert.match(normal, /midi\(channel: ch, min: lo, max: hi, sensitivity: s\)/)
        assert.deepEqual(compile(normal).diagnostics, [])

        // Partial detachment keeps visible lets and recovers detached ones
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
        const echoed = unparse({ ...compiled, vars: [] }, { [index]: { amount: step.args.amount } })
        assert.match(echoed, /midi\(channel: 3, min: 0\.2, max: 0\.8, sensitivity: 2\)/)
        assert.deepEqual(compile(echoed).diagnostics, [])

        // Real host edits override midi arguments
        const edited = unparse({ ...compiled, vars: [] }, {
            [index]: { amount: { type: 'Midi', channel: 6, mode: 4, min: 0.1, max: 0.9, sensitivity: 1 } }
        })
        assert.match(edited, /midi\(channel: 6, min: 0\.1, max: 0\.9\)/)
        const editedRecompiled = compile(edited)
        assert.deepEqual(editedRecompiled.diagnostics, [])
        assert.equal(midiSummary(findFilterStep(editedRecompiled).step.args.amount).channel, 6)

        // Maybe body recovery
        const maybeSrc = [
            'search filter',
            'let ch = 5',
            'let lo = 0.25',
            'scene(mesh("box")).write(o1)',
            'maybe(1) {',
            `  read(o1).${OP_NAME}(amount: midi(channel: ch, min: lo)).write(o0)`,
            '}',
            'render(o0)'
        ].join('\n')
        const maybeCompiled = compile(maybeSrc)
        assert.deepEqual(maybeCompiled.diagnostics, [])
        const expectedMaybe = midiSummary(findFilterStep(maybeCompiled).step.args.amount)
        const maybeDetached = unparse({ ...maybeCompiled, vars: [] })
        assert.match(maybeDetached, /midi\(channel: 5, min: 0\.25\)/)
        const maybeRecompiled = compile(maybeDetached)
        assert.deepEqual(maybeRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(maybeRecompiled).step.args.amount), expectedMaybe)
        assert.equal(unparse(maybeRecompiled), maybeDetached)
    })

    it('handles midi aliases, mode/cc lets, positional args, local part lets, comments, and shared-part consensus', () => {
        // Saved midi alias passed to structured direct filter
        const aliasSrc = [
            'search filter',
            'let ch = 3',
            'let lo = 0.2',
            'let m = midi(channel: ch, min: lo)',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(amount: m).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const alias = compile(aliasSrc)
        assert.deepEqual(alias.diagnostics, [])
        const expectedAlias = midiSummary(findFilterStep(alias).step.args.amount)
        assert.match(unparse(alias), /amount: m\b/)

        const aliasOnlyRemoved = unparse({ ...alias, vars: alias.vars.filter(v => v.name === 'ch' || v.name === 'lo') })
        assert.match(aliasOnlyRemoved, /midi\(channel: ch, min: lo\)/)
        assert.deepEqual(compile(aliasOnlyRemoved).diagnostics, [])

        const aliasDetached = unparse({ ...alias, vars: [] })
        assert.match(aliasDetached, /midi\(channel: 3, min: 0\.2\)/)
        const aliasRecompiled = compile(aliasDetached)
        assert.deepEqual(aliasRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(aliasRecompiled).step.args.amount), expectedAlias)
        assert.equal(unparse(aliasRecompiled), aliasDetached)

        // Mode/cc + positional arg + comments inside part
        const ccPosSrc = [
            'search filter',
            'let ch = 2',
            'let md = midiMode.cc',
            'let c = 74',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(/* ctrl */ midi(channel: ch, mode: md, cc: c)).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const ccPos = compile(ccPosSrc)
        assert.deepEqual(ccPos.diagnostics, [])
        const expectedCcPos = midiSummary(findFilterStep(ccPos).step.args.amount)
        const ccPosDetached = unparse({ ...ccPos, vars: [] })
        assert.match(ccPosDetached, /\/\* ctrl \*\/\s*\n\s*midi\(channel: 2, mode: cc, cc: 74\)/)
        const ccPosRecompiled = compile(ccPosDetached)
        assert.deepEqual(ccPosRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(ccPosRecompiled).step.args.amount), expectedCcPos)
        assert.equal(unparse(ccPosRecompiled), ccPosDetached)

        // Local declaration inside part stays editable while outer detached let recovers
        const localSrc = [
            'search filter',
            'let outerCh = 4',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            '  let localLo = 0.3',
            `  read(o1).${OP_NAME}(amount: midi(channel: outerCh, min: localLo)).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const local = compile(localSrc)
        assert.deepEqual(local.diagnostics, [])
        const localDetached = unparse({ ...local, vars: [] })
        assert.match(localDetached, /midi\(channel: 4, min: localLo\)/)
        const localRecompiled = compile(localDetached)
        assert.deepEqual(localRecompiled.diagnostics, [])
        assert.equal(unparse(localRecompiled), localDetached)

        // Shared part consensus: identical midi values recover, conflicting values do not guess
        const sameUseSrc = [
            'search filter',
            'let ch = 3',
            'let lo = 0.2',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(amount: midi(channel: ch, min: lo)).write(o0)`,
            '}',
            'use(layer)',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const sameUse = compile(sameUseSrc)
        assert.deepEqual(sameUse.diagnostics, [])
        const sameUseDetached = unparse({ ...sameUse, vars: [] })
        assert.match(sameUseDetached, /midi\(channel: 3, min: 0\.2\)/)
        assert.deepEqual(compile(sameUseDetached).diagnostics, [])

        const diffUseSrc = [
            'search filter',
            'let ch = 3',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(amount: midi(channel: ch, min: 0.2)).write(o0)`,
            '}',
            'use(layer)',
            'let ch = 7',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const diffUse = compile(diffUseSrc)
        assert.deepEqual(diffUse.diagnostics, [])
        const diffUseDetached = unparse({ ...diffUse, vars: [] })
        assert.match(diffUseDetached, /midi\(channel: ch, min: 0\.2\)/)
    })

    it('preserves visible default-valued midi lets across intact saves, partial detachment, and detached aliases', () => {
        const defaultSrc = [
            'search filter',
            'let ch = 2',
            'let md = midiMode.velocity',
            'let lo = 0',
            'let hi = 1',
            'let s = 1',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(amount: midi(channel: ch, mode: md, min: lo, max: hi, sensitivity: s)).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(defaultSrc)
        assert.deepEqual(compiled.diagnostics, [])
        const expected = midiSummary(findFilterStep(compiled).step.args.amount)

        // Live save preserves all visible default-valued lets
        const live = unparse(compiled)
        assert.match(live, /midi\(channel: ch, mode: md, min: lo, max: hi, sensitivity: s\)/)
        const liveRecompiled = compile(live)
        assert.deepEqual(liveRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(liveRecompiled).step.args.amount), expected)
        assert.equal(unparse(liveRecompiled), live)

        // Removing only ch recovers channel: 2 while keeping visible default-valued mode/min/max/sensitivity editable
        const chRemoved = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name !== 'ch') })
        assert.match(chRemoved, /midi\(channel: 2, mode: md, min: lo, max: hi, sensitivity: s\)/)
        assert.doesNotMatch(chRemoved, /\bch\b/)
        const chRemovedRecompiled = compile(chRemoved)
        assert.deepEqual(chRemovedRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(chRemovedRecompiled).step.args.amount), expected)
        assert.equal(unparse(chRemovedRecompiled), chRemoved)

        // Removing only lo drops detached default min while keeping ch/mode/max/sensitivity editable
        const loRemoved = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name !== 'lo') })
        assert.match(loRemoved, /midi\(channel: ch, mode: md, max: hi, sensitivity: s\)/)
        assert.doesNotMatch(loRemoved, /\blo\b/)
        const loRemovedRecompiled = compile(loRemoved)
        assert.deepEqual(loRemovedRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(loRemovedRecompiled).step.args.amount), expected)

        // Removing all lets emits clean canonical midi(channel: 2)
        const allRemoved = unparse({ ...compiled, vars: [] })
        assert.match(allRemoved, /midi\(channel: 2\)/)
        assert.doesNotMatch(allRemoved, /\b(?:ch|md|lo|hi|s)\b/)
        const allRemovedRecompiled = compile(allRemoved)
        assert.deepEqual(allRemovedRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(allRemovedRecompiled).step.args.amount), expected)
        assert.equal(unparse(allRemovedRecompiled), allRemoved)

        // Detached saved midi alias still preserves visible default-valued lets
        const aliasDefaultSrc = [
            'search filter',
            'let ch = 2',
            'let md = midiMode.velocity',
            'let lo = 0',
            'let hi = 1',
            'let s = 1',
            'let m = midi(channel: ch, mode: md, min: lo, max: hi, sensitivity: s)',
            'scene(mesh("box")).write(o1)',
            'maybe(1) {',
            `  read(o1).${OP_NAME}(amount: m).write(o0)`,
            '}',
            'render(o0)'
        ].join('\n')
        const aliasCompiled = compile(aliasDefaultSrc)
        assert.deepEqual(aliasCompiled.diagnostics, [])
        const aliasOnlyRemoved = unparse({ ...aliasCompiled, vars: aliasCompiled.vars.filter(v => v.name !== 'm') })
        assert.match(aliasOnlyRemoved, /midi\(channel: ch, mode: md, min: lo, max: hi, sensitivity: s\)/)
        assert.deepEqual(compile(aliasOnlyRemoved).diagnostics, [])
        assert.equal(unparse(compile(aliasOnlyRemoved)), aliasOnlyRemoved)

        const aliasAndChRemoved = unparse({ ...aliasCompiled, vars: aliasCompiled.vars.filter(v => v.name !== 'm' && v.name !== 'ch') })
        assert.match(aliasAndChRemoved, /midi\(channel: 2, mode: md, min: lo, max: hi, sensitivity: s\)/)
        assert.deepEqual(compile(aliasAndChRemoved).diagnostics, [])
        assert.equal(unparse(compile(aliasAndChRemoved)), aliasAndChRemoved)

        // Zone + members partial and full detachment
        const zoneSrc = [
            'search filter',
            'let z = midiZone.upper',
            'let mem = 4',
            'let lo = 0',
            'scene(mesh("box")).write(o1)',
            'part layer {',
            `  read(o1).${OP_NAME}(amount: midi(zone: z, members: mem, min: lo)).write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const zoneCompiled = compile(zoneSrc)
        assert.deepEqual(zoneCompiled.diagnostics, [])
        const expectedZone = midiSummary(findFilterStep(zoneCompiled).step.args.amount)
        const zonePartial = unparse({ ...zoneCompiled, vars: zoneCompiled.vars.filter(v => v.name !== 'z') })
        assert.match(zonePartial, /midi\(min: lo, zone: upper, members: mem\)/)
        assert.deepEqual(compile(zonePartial).diagnostics, [])
        const zoneFull = unparse({ ...zoneCompiled, vars: [] })
        assert.match(zoneFull, /midi\(zone: upper, members: 4\)/)
        const zoneRecompiled = compile(zoneFull)
        assert.deepEqual(zoneRecompiled.diagnostics, [])
        assert.deepEqual(midiSummary(findFilterStep(zoneRecompiled).step.args.amount), expectedZone)
    })
})
