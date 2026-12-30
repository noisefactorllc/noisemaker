import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeMemberPath, applyEnumPrefix, stripEnumPrefix, parameterChoices, enumArguments } from '../src/lang/enumPaths.js'
import { drawKeyEffectName, drawKeyParamName, drawKeySplitParamName, isValidSplitOrigin } from '../src/lang/migration-entries.js'
import { compiledRecompileKey, partInstanceCount, pinParameter, unpinParameter } from '../src/lang/seeding.js'

function without(key, run) {
    const length = Array.prototype.length
    const old = Object.getOwnPropertyDescriptor(Array.prototype, key)
    const fail = () => { throw new Error('unexpected array access ' + String(key)) }
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            ...(old ? { value: fail } : { get: fail, set: fail })
        })
        return run()
    } finally {
        if (old) Object.defineProperty(Array.prototype, key, old)
        else delete Array.prototype[key]
        Array.prototype.length = length
    }
}

test('enum paths trim text and merge only the missing prefix segments', () => {
    for (const key of ['map', 'filter', 'concat', 'slice', Symbol.isConcatSpreadable, '1']) {
        const path = without(key, () => normalizeMemberPath(' . b . . c. '))
        assert.deepEqual(path, ['b', 'c'])
        assert.deepEqual(without(key, () => applyEnumPrefix(path, ['a', 'b'])), ['a', 'b', 'c'])
        assert.deepEqual(without(key, () => applyEnumPrefix(path, ['x'])), ['x', 'b', 'c'])
        assert.deepEqual(without(key, () => stripEnumPrefix(path, ['a', 'b'])), ['c'])
    }
})

test('enum tables and descriptor fields resolve without array iterators', () => {
    const mode = { type: 'Ident', name: 'note' }
    const choices = { note: 3 }
    assert.equal(without(Symbol.iterator, () => parameterChoices({ enum: 'mode' }, { mode: choices })), choices)
    const slots = without(Symbol.iterator, () => enumArguments({ type: 'Midi', mode }))
    assert.equal(slots.get(mode).enum, 'midiMode')
})

test('draw keys preserve cycle termination, tile aliases and first split matches', () => {
    const entries = [
        { kind: 'renameEffect', from: 'old', to: 'new' },
        { kind: 'renameEffect', from: 'new', to: 'old' },
        { kind: 'splitParam', fromOp: 'old', toOp: 'out', fromParam: 'x', toParam: 'z' },
        { kind: 'splitParam', fromOp: 'old', toOp: 'out', fromParam: 'y', toParam: 'z' },
        { kind: 'rule', revision: 12, name: 'collectionInputs' }
    ]
    for (const key of ['at', 'includes', 'some', 'find', Symbol.iterator, '1']) {
        assert.equal(without(key, () => drawKeyEffectName('new', entries)), 'old')
        assert.equal(without(key, () => drawKeyParamName('tiles.cairoFan', 'rotation', entries)), 'angle')
        assert.equal(without(key, () => isValidSplitOrigin('new', 'out', entries)), true)
        assert.equal(without(key, () => drawKeySplitParamName('new', 'out', 'z', entries)), 'x')
    }
})

test('nested part use counts traverse arrays and map pairs without inherited hooks', () => {
    const use = name => ({ type: 'Use', target: { type: 'Ident', name } })
    const parts = [{ name: 'p' }, { name: 'q', body: [use('p'), use('p')] }]
    const plans = [{ source: use('q') }]
    for (const key of ['map', Symbol.iterator, '1']) {
        assert.equal(without(key, () => partInstanceCount({ parts, plans }, 'p')), 2)
    }
})

test('inherited draws append to dense own seed lists without array iteration', () => {
    const step = { inheritedSeeds: { x: true }, args: { x: 3 }, authoredSeeds: ['y', , 'z'], pinnedSeeds: ['y'] }
    const compiled = { plans: [{ chain: [step] }] }
    assert.equal(without(Symbol.iterator, () => pinParameter(compiled, 0, 'x')), true)
    assert.deepEqual(step.authoredSeeds, ['y', 'z', 'x'])
    assert.deepEqual(step.pinnedSeeds, ['y', 'x'])
})

test('unpin visits a shared written and origin node just once', () => {
    let changes = 0
    let args = { seed: 7, other: 42 }
    const source = { type: 'Random', get kwargs() { return args }, set kwargs(value) { args = value; changes++ } }
    const compiled = { plans: [{ chain: [{ randomSources: { x: source }, args: { x: 5 } }] }] }
    assert.equal(without(Symbol.iterator, () => unpinParameter(compiled, 0, 'x')), true)
    assert.equal(changes, 1)
    assert.deepEqual(args, { other: 42 })
})

test('recompile keys preserve sorted fields and stop at the first true arm', () => {
    const cameraStatement = { zoom: 2, angle: 1 }
    const branch = { type: 'Branch', cond: false, elif: [{ cond: true, then: [] }], else: [] }
    const key = () => compiledRecompileKey({ cameraStatement, plans: [branch] })
    const expected = key()
    assert.ok(expected.includes('"cameraStatement":{"angle":1,"zoom":2}'))
    Object.defineProperty(branch.else, 0, { get() { throw new Error('unreachable arm') } })
    for (const hook of ['sort', Symbol.iterator, '1']) assert.equal(without(hook, key), expected)
})
