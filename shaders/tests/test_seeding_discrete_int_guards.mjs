import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { stepAt, visitPlanSteps, setProgramSeed, bindingOf, compiledRecompileKey, unpinParameter, pinParameter, owningPart, partInstanceCount } from '../src/lang/seeding.js'
import { coerceDiscreteInt } from '../src/lang/discrete-int.js'

const program = step => ({ plans: [{ chain: [step] }] })

function once(value) {
    let read = false
    return () => {
        assert.equal(read, false, 'read twice')
        read = true
        return value
    }
}

function growing(first, extra) {
    const items = []
    Object.defineProperty(items, 0, { get() {
        items.push(extra)
        return first
    } })
    return items
}

test('seed lookup, traversal and recompile keys skip buffer views in step lists', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(4))')
    Object.defineProperty(view, 'op', { get() { assert.fail('read view op') } })
    const step = { op: 'noise' }
    const compiled = { plans: [{ chain: [view, step] }] }
    assert.equal(stepAt(compiled, 0).step, step)
    assert.equal(stepAt(compiled, 1), null)
    const seen = []
    visitPlanSteps(compiled.plans, null, item => seen.push(item))
    assert.deepEqual(seen, [step])
    assert.equal(compiledRecompileKey(compiled), compiledRecompileKey(program(step)))
})

test('program seed and recompile options ignore foreign view records', () => {
    const view = runInNewContext('new Uint8Array(1)')
    Object.defineProperty(view, 'getEffect', { get() { assert.fail('read view option') } })
    const compiled = program({ op: 'noise' })
    assert.equal(compiledRecompileKey(compiled, view), compiledRecompileKey(compiled))
    setProgramSeed(view, 17)
    assert.equal(Object.hasOwn(view, 'seed'), false)
    assert.equal(compiledRecompileKey(view), null)
})

test('step lookup ignores new chain entries and plans added by getters', () => {
    assert.equal(stepAt({ plans: [{ chain: growing({}, {}) }] }, 1), null)
    assert.equal(stepAt({ plans: growing({}, { chain: [{}] }) }, 0), null)
})

test('owningPart ignores newly appended parts and nested nodes', () => {
    const target = {}
    assert.equal(owningPart({ parts: growing({}, { target }) }, target), null)
    assert.equal(owningPart({ parts: [{ nodes: growing({}, target) }] }, target), null)
})

test('a step uses its checked binding map once and preserves local shadowing', () => {
    const step = { args: { x: { _varRef: 'v' } } }
    Object.defineProperty(step, 'letBindings', { get: once(new Map([['v', {}]])) })
    assert.deepEqual(bindingOf(program(step), 0, 'x'), { kind: 'random', let: 'v' })
})

test('a top-level random let uses the same sources map for lookup and draw', () => {
    const decl = { name: 'v' }
    const compiled = program({ args: { x: { _varRef: 'v' } } })
    compiled.vars = [decl]
    Object.defineProperty(compiled, 'letSources', { get: once(new Map([[decl, {}]])) })
    assert.equal(bindingOf(compiled, 0, 'x').let, 'v')
})

test('unpin ignores a keep tuple whose name was deleted by its index getter', () => {
    class Entry extends Array {
        get 1() { throw new Error('inherited name') }
    }
    const entry = new Entry(0, 'x')
    Object.defineProperty(entry, 0, { get() { delete this[1]; return 0 } })
    const source = { type: 'Random', kwargs: { seed: 7 } }
    assert.equal(unpinParameter(program({ randomSources: { x: source } }), 0, 'x', [entry]), true)
    assert.equal(Object.hasOwn(source, 'kwargs'), false)
})

test('recompile key reads a define argument and a nested subchain once', () => {
    const sub = { type: 'subchain' }
    Object.defineProperty(sub, 'steps', { get: once([{ op: 'nested' }]) })
    const args = { sub }
    Object.defineProperty(args, 'n', { enumerable: true, get: once(4) })
    const getEffect = op => op === 'a' ? { globals: { n: { define: true, default: 1 } } } : null
    const key = JSON.parse(compiledRecompileKey(program({ op: 'a', args }), { getEffect }))
    const step = key.plans[0].chain[0]
    assert.deepEqual(step.defines, [['n', 4]])
    assert.equal(step.subchains[0][1][0].op, 'nested')
})

test('recompile key skips own keys removed by an earlier argument getter', () => {
    const args = Object.create({ get z() { throw new Error('inherited argument') } })
    Object.defineProperty(args, 'a', { enumerable: true, get() { delete this.z; return 0 } })
    Object.defineProperty(args, 'z', { configurable: true, enumerable: true, value: 3 })
    assert.deepEqual(JSON.parse(compiledRecompileKey(program({ args }))).plans[0].chain[0].automations, [])
})

test('automation detection and normalization share the original type and vector slots', () => {
    const value = { channel: 2 }
    Object.defineProperty(value, 'type', { enumerable: true, get: once('Midi') })
    const vec = [0]
    Object.defineProperty(vec, 1, { get: once(value) })
    const key = JSON.parse(compiledRecompileKey(program({ args: { v: vec } })))
    assert.deepEqual(key.plans[0].chain[0].automations, [['v', [0, { channel: 2, type: 'Midi' }]]])
})

test('compile decisions honor the original length and receiver of a serialization method', () => {
    class Decision {
        get toJSON() {
            assert.equal(this.read, undefined)
            this.read = true
            return function () { return this.value }
        }
    }
    const first = Object.assign(new Decision(), { value: 'a' })
    const key = JSON.parse(compiledRecompileKey({ compileDecisions: growing(first, 'b') }))
    assert.deepEqual(key.decisions, ['a'])
})

test('integer coercion checks the current own maximum after reading the minimum', () => {
    const bounds = Object.create({ get max() { throw new Error('inherited maximum') } })
    Object.defineProperty(bounds, 'max', { configurable: true, value: 2 })
    Object.defineProperty(bounds, 'min', { get() { delete this.max; return 1 } })
    assert.equal(coerceDiscreteInt(5, bounds).value, 5)
})

test('a use reads its target once while counting part instances', () => {
    let reads = 0
    const source = { type: 'Use', get target() {
        assert.equal(++reads, 1)
        return { type: 'Ident', name: 'p' }
    } }
    assert.equal(partInstanceCount({ parts: [{ name: 'p' }], plans: [{ source }] }, 'p'), 1)
})

test('compile decisions keep a non-callable toJSON value from the first read', () => {
    let reads = 0
    const item = { get toJSON() { return ++reads } }
    const key = JSON.parse(compiledRecompileKey({ compileDecisions: [item] }))
    assert.deepEqual(key.decisions, [{ toJSON: 1 }])
})

test('a keep iterable supplies its receiver-bound iterator only once', () => {
    const keep = {}
    Object.defineProperty(keep, Symbol.iterator, { get: once(function* () {
        assert.equal(this, keep)
        yield [0, 'x']
    }) })
    const source = { type: 'Random', kwargs: { seed: 1 } }
    assert.equal(unpinParameter(program({ randomSources: { x: source } }), 0, 'x', keep), false)
})

test('unpinning reuses argument reads and keeps other enumerable properties', () => {
    const marker = Symbol()
    const kwargs = { [marker]: true }
    Object.defineProperty(kwargs, 'seed', { enumerable: true, get: once(5) })
    Object.defineProperty(kwargs, 'limit', { enumerable: true, get: once(3) })
    const source = { type: 'Random', kwargs }
    assert.equal(unpinParameter(program({ randomSources: { x: source } }), 0, 'x'), true)
    assert.deepEqual(source.kwargs, { limit: 3, [marker]: true })
})

test('the shared part check reuses the random source of an argument', () => {
    const source = { type: 'Random', kwargs: { seed: 3 } }
    const randomSources = {}
    Object.defineProperty(randomSources, 'x', { enumerable: true, get: once(source) })
    const compiled = program({ randomSources, args: { x: 5 } })
    compiled.parts = [{ name: 'p', body: source }]
    assert.equal(pinParameter(compiled, 0, 'x'), true)
})

test('shared part checks ignore inherited names', () => {
    const sourceCall = {}
    const compiled = program({ sourceCall, inheritedSeeds: { x: true }, args: { x: 3 } })
    const part = Object.create({ get name() { throw new Error('inherited name') } })
    part.body = sourceCall
    compiled.parts = [part]
    assert.equal(pinParameter(compiled, 0, 'x'), true)
})

test('the random origin is read once even when enumerable', () => {
    const source = { type: 'Random', kwargs: { seed: 3 } }
    Object.defineProperty(source, '_origin', { enumerable: true, get: once(source) })
    assert.equal(unpinParameter(program({ randomSources: { x: source } }), 0, 'x'), true)
})

test('a target other than an identifier does not need a hidden name', () => {
    const target = { type: 'Group', value: { type: 'Ident', name: 'p' } }
    Object.defineProperty(target, 'name', { get() { throw new Error('unused name') } })
    const source = { type: 'Use', target }
    assert.equal(partInstanceCount({ parts: [{ name: 'p' }], plans: [{ source }] }, 'p'), 1)
})
