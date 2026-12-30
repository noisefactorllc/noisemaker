import assert from 'node:assert/strict'
import test from 'node:test'
import { registerOp, withOpsMap } from '../src/lang/ops.js'
import { replaceEffect } from '../src/lang/transform.js'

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
