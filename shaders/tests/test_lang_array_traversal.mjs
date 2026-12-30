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

function withoutCollectionMethods(type, keys, run) {
    const proto = type.prototype
    const saved = keys.map(key => Object.getOwnPropertyDescriptor(proto, key))
    try {
        for (const key of keys) {
            Object.defineProperty(proto, key, {
                configurable: true,
                value() { throw new Error('unexpected ' + type.name + ' hook ' + String(key)) }
            })
        }
        return run()
    } finally {
        for (let i = 0; i < keys.length; i++) Object.defineProperty(proto, keys[i], saved[i])
    }
}

const mapHooks = ['get', 'has', 'set', 'entries', Symbol.iterator]
const setHooks = ['add', 'has', 'delete', 'values', Symbol.iterator]

test('typed keyword and positional enum arguments survive replaced map and set methods', () => {
    const mode = { type: 'Ident', name: 'note' }
    const extra = { type: 'Ident', name: 'sine' }
    const spec = [{ name: 'mode', enum: 'midiMode' }, { name: 'wave', enum: 'oscKind' }]
    const call = { type: 'Call', name: 'fixture', kwargs: { mode }, args: [extra] }
    const slots = () => enumArguments(call, ['test'], { 'test.fixture': spec })
    for (const result of [withoutCollectionMethods(Map, mapHooks, slots), withoutCollectionMethods(Set, setHooks, slots)]) {
        assert.equal(result.get(mode), spec[0])
        assert.equal(result.get(extra), spec[1])
    }
})

test('part counts include nested uses without map and set iterators or lookups', () => {
    const use = name => ({ type: 'Use', target: { type: 'Ident', name } })
    const parts = [{ name: 'a' }, { name: 'b', body: [use('a'), use('a')] }]
    const plans = [{ source: [use('b'), use('a')] }]
    const count = () => partInstanceCount({ parts, plans }, 'a')
    assert.equal(withoutCollectionMethods(Map, mapHooks, count), 3)
    assert.equal(withoutCollectionMethods(Set, setHooks, count), 3)
})

test('scene recompile keys still terminate cyclic input without set methods', () => {
    const cameraStatement = { zoom: 2 }
    cameraStatement.ref = cameraStatement
    const key = () => compiledRecompileKey({ cameraStatement })
    const expected = key()
    assert.match(expected, /Circular/)
    assert.equal(withoutCollectionMethods(Set, setHooks, key), expected)
})

test('unpin preserves shared seeds and updates each source once without collection hooks', () => {
    const source = { type: 'Random', kwargs: { seed: 7, other: 42 } }
    const step = { randomSources: { x: source, y: source }, args: { x: 5, y: 5 } }
    const program = { plans: [{ chain: [step] }] }
    const keep = new Set([[0, 'y']])
    assert.equal(withoutCollectionMethods(Set, setHooks, () => unpinParameter(program, 0, 'x', keep)), false)
    assert.equal(source.kwargs.seed, 7)
    assert.equal(withoutCollectionMethods(Map, mapHooks, () => unpinParameter(program, 0, 'x')), true)
    assert.deepEqual(source.kwargs, { other: 42 })
})

test('pinning writes the same seed to the compiled call and its source without set iteration', () => {
    const origin = { type: 'Random' }
    const written = { type: 'Random', _draw: 123 }
    Object.defineProperty(written, '_origin', { value: origin })
    const program = { plans: [{ chain: [{ randomSources: { x: written }, args: { x: 5 } }] }] }
    assert.equal(withoutCollectionMethods(Set, setHooks, () => pinParameter(program, 0, 'x')), true)
    assert.equal(written.kwargs.seed.type, 'Number')
    assert.deepEqual(origin.kwargs, written.kwargs)
})
