import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { registerOp, withOpsMap } from '../src/lang/ops.js'
import { listSteps, predictReplacement, replaceEffect } from '../src/lang/transform.js'
import { withEffectsMap } from '../src/runtime/registry.js'
import { argValueKey } from '../src/lang/argValues.js'

function replace(program) {
    return withOpsMap({}, () => {
        registerOp('filter.blur', { args: [] })
        registerOp('filter.invert', { args: [] })
        const result = replaceEffect(program, 1, 'filter.invert')
        assert.equal(result.success, true, result.error)
        return result.program
    })
}

function fixture() {
    const call = { type: 'Call', name: 'blur', args: [], kwargs: {} }
    const step = { op: 'filter.blur', temp: 1, args: {}, sourceCall: call }
    const chain = [{ op: 'synth.solid', temp: 0 }, step]
    const plan = { chain, source: [call] }
    return { program: { plans: [plan] }, plan, chain, step, call }
}

test('replacement uses the same owned source call and plan source it validated', () => {
    const { program, step, plan, call } = fixture()
    let calls = 0
    let sources = 0
    const source = plan.source
    Object.defineProperty(step, 'sourceCall', { get() { calls++; return call } })
    Object.defineProperty(plan, 'source', { get() { sources++; return source } })
    const result = replace(program)
    assert.deepEqual([calls, sources], [1, 1])
    const next = result.plans[0]
    assert.equal(next.source[0].name, 'invert')
    assert.equal(next.source[0], next.chain[1].sourceCall)
    assert.equal(call.name, 'blur')
})

test('replacement ignores an inherited source call and an inherited let', () => {
    const { program, step } = fixture()
    delete step.sourceCall
    Object.setPrototypeOf(step, {
        get sourceCall() { throw new Error('inherited source') },
        get letCall() { throw new Error('inherited let') }
    })
    assert.equal(replace(program).plans[0].chain[1].op, 'filter.invert')
})

test('source traversal skips properties removed by earlier getters and breaks cycles', () => {
    const { program, plan, call } = fixture()
    const source = Object.create({ get removed() { throw new Error('prototype read') } })
    Object.defineProperty(source, 'first', { enumerable: true, get() { delete this.removed; return this } })
    Object.defineProperty(source, 'removed', { enumerable: true, configurable: true, value: null })
    source.last = call
    plan.source = source
    const output = replace(program)
    assert.equal(output.plans[0].source.last.name, 'invert')
})

test('source traversal ignores appended slots', () => {
    const { program, plan } = fixture()
    const source = [null]
    Object.defineProperty(source, 0, { get() {
        Object.defineProperty(this, 1, { get() { throw new Error('appended') } })
        return this
    } })
    plan.source = source
    assert.equal(replace(program).plans[0].chain[1].op, 'filter.invert')
})

test('a plan or chain getter cannot redirect a replacement into the original program', () => {
    for (const field of ['plans', 'chain']) {
        const { program, plan, chain, call } = fixture()
        const owner = field === 'plans' ? program : plan
        const value = owner[field]
        let reads = 0
        Object.defineProperty(owner, field, { get() { reads++; return value } })
        const next = replace(program)
        assert.equal(chain[1].op, 'filter.blur')
        assert.equal(call.name, 'blur')
        assert.equal(next.plans[0].chain[1].op, 'filter.invert')
        assert.equal(reads, 1)
    }
})

test('a getter-backed op can be replaced without writing through the original getter', () => {
    const { program, step } = fixture()
    let reads = 0
    Object.defineProperty(step, 'op', { get() { reads++; return 'filter.blur' } })
    assert.equal(replace(program).plans[0].chain[1].op, 'filter.invert')
    assert.equal(reads, 1)
})

test('getter-backed plan, step and source slots resolve to the same clones', () => {
    for (const field of ['plan', 'step', 'source']) {
        const { program, plan, chain, step, call } = fixture()
        const [list, index, value] = field === 'plan' ? [program.plans, 0, plan]
            : field === 'step' ? [chain, 1, step] : [plan.source, 0, call]
        let reads = 0
        Object.defineProperty(list, index, { get() { reads++; return value } })
        const next = replace(program)
        assert.equal(next.plans[0].source[0].name, 'invert')
        assert.equal(next.plans[0].chain[1].sourceCall, next.plans[0].source[0])
        assert.equal(reads, 1)
        assert.equal(call.name, 'blur')
    }
})

test('transform skips view records before inspecting fields', () => {
    const view = runInNewContext('new Uint16Array(1)')
    Object.defineProperty(view, 'plans', { get() { assert.fail('read plans on a view') } })
    assert.deepEqual(listSteps(view), [])
    const options = new DataView(new ArrayBuffer(1))
    Object.defineProperty(options, 'manifest', { get() { assert.fail('read manifest on a view') } })
    assert.deepEqual(predictReplacement('test.op', {}, view, null, options).arguments.unknown, [])
})

test('replacement prediction bounds search order and argument lengths', () => {
    for (const length of [Infinity, 2 ** 32, -1, 2.5, NaN]) {
        const list = new Proxy([], {
            get(target, key, receiver) {
                return key === 'length' ? length : Reflect.get(target, key, receiver)
            },
            getOwnPropertyDescriptor() { assert.fail('inspected invalid list') }
        })
        assert.deepEqual(listSteps({ plans: [] }, { searchOrder: list }), [])
        assert.deepEqual(listSteps({ plans: list }), [])
        withEffectsMap(new Map([['test.op', { passes: list }]]), () => {
            const prediction = predictReplacement('test.op', {}, {}, null, { manifest: { 'test/op': {} } })
            assert.deepEqual(prediction.passes.passes, [])
            assert.deepEqual(prediction.samplerTopology.passInputs, [])
        })
        assert.deepEqual(predictReplacement('test.op', { args: list }, {}).arguments.missing, [])
        const spec = { args: [{ name: 'origin', type: 'vec2' }] }
        assert.equal(predictReplacement('test.op', spec, { origin: list }).types.length, 1)
    }
})

test('argument keys reject impossible Map pair lengths', () => {
    const map = new Map()
    map[Symbol.iterator] = function* () {
        yield new Proxy(['a', 1], {
            get(target, key, receiver) {
                return key === 'length' ? 2 ** 32 : Reflect.get(target, key, receiver)
            }
        })
    }
    assert.equal(argValueKey(map), JSON.stringify('\u0000error:iterator'))
})

test('predictions and argument keys write own array slots', () => {
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    const input = [{ b: new Map([['x', 3]]), a: new Set([4]) }, , 2]
    const expected = argValueKey(input)
    const args = { x: 1, extra: 0 }
    const spec = { args: [{ name: 'x', type: 'vec2', min: 2 }, { name: 'y' }] }
    const effect = { passes: [{ program: 'render', inputs: { color: 'inputTex' } }] }
    const predict = () => withEffectsMap(new Map([['test.op', effect]]), () =>
        predictReplacement('test.op', spec, args, null, { manifest: { 'test/op': { glsl: { render: {} } } } }))
    const prediction = predict()
    let result, key
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited slot') }
        })
        key = argValueKey(input)
        result = predict()
    } finally {
        if (descriptor) Object.defineProperty(Array.prototype, '0', descriptor)
        else delete Array.prototype[0]
    }
    assert.equal(key, expected)
    assert.deepEqual(result, prediction)
})

test('replacement arrays use only owned elements without calling shadowed methods', () => {
    withOpsMap({}, () => {
        registerOp('filter.blur', { args: [] })
        registerOp('filter.invert', { args: [{ name: 'mix', type: 'vec2' }] })
        const { program } = fixture()
        const mix = [0.2, 0.3]
        mix.slice = mix.map = () => assert.fail('called shadowed array method')
        const result = replaceEffect(program, 1, 'filter.invert', { mix })
        assert.equal(result.success, true, result.error)
        assert.deepEqual(result.program.plans[0].source[0].kwargs.mix, [0.2, 0.3])
    })
})

test('prediction messages and argument key ordering survive shadowed list methods', () => {
    const predict = () => predictReplacement('test.op', { args: [{ name: 'x', type: 'vec2', choices: { a: 1 } }] }, { x: 3 })
    const expected = predict()
    const { map, sort } = Array.prototype
    let key, result
    try {
        Array.prototype.map = Array.prototype.sort = () => { throw new Error('shadowed array method') }
        key = argValueKey({ b: 2, a: 1 })
        result = predict()
    } finally {
        Array.prototype.map = map
        Array.prototype.sort = sort
    }
    assert.equal(key, '{"a":1,"b":2}')
    assert.deepEqual(result, expected)
})
