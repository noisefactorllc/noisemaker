import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { validate, resolveActivePlans, getStarterOps, isStarterOp, registerStarterOps, withStarterOps } from '../src/lang/validator.js'

test('starter registration only visits the original own names', () => {
    const names = ['a', 'b']
    Object.defineProperty(names, 0, { get() {
        names.push('appended')
        delete names[1]
        return 'a'
    } })
    const inherited = Object.create(Array.prototype)
    Object.defineProperty(inherited, 1, { get() { throw new Error('inherited slot') } })
    Object.setPrototypeOf(names, inherited)
    withStarterOps(new Set(), () => {
        registerStarterOps(names)
        assert.deepEqual([...getStarterOps()], ['a'])
    })
})

test('starter registration, lookup and copying use Set data independently of subclass methods', () => {
    class Custom extends Set {
        has() { throw new Error('custom has') }
        add() { throw new Error('custom add') }
        [Symbol.iterator]() { throw new Error('custom iterator') }
    }
    const ops = new Custom()
    withStarterOps(ops, () => {
        registerStarterOps(['solid', 'filter.solid'])
        assert.equal(isStarterOp('solid'), true)
        assert.equal(isStarterOp('other.solid'), false)
        assert.deepEqual([...getStarterOps()], ['solid', 'filter.solid'])
    })
})

test('foreign Sets work, invalid receivers fail before the callback, and the previous set is restored', () => {
    const before = getStarterOps()
    let calls = 0
    assert.throws(() => withStarterOps(Object.create(Set.prototype), () => { calls++ }), TypeError)
    assert.equal(calls, 0)
    const foreign = runInNewContext('new Set(["foreign"])')
    withStarterOps(foreign, () => assert.equal(isStarterOp('foreign'), true))
    assert.deepEqual(getStarterOps(), before)
})

test('a resolved branch reads its child type once before descending', () => {
    let reads = 0
    const leaf = { type: 'Plan' }
    const child = {
        get type() { return ++reads === 1 ? 'Branch' : 'VarAssign' },
        cond: true, source: { type: 'MaybeStmt' }, then: [leaf]
    }
    const parent = { type: 'Branch', cond: true, source: { type: 'MaybeStmt' }, then: [child] }
    assert.deepEqual(resolveActivePlans([parent]), [leaf])
    assert.equal(reads, 1)
})

test('typed arrays and data views cannot supply AST fields', () => {
    for (const view of [new Uint8Array(1), new DataView(new ArrayBuffer(3)), runInNewContext('new Int32Array(1)')]) {
        Object.defineProperty(view, 'body', { get() { throw new Error('invalid record') } })
        assert.equal(validate(view).diagnostics[0]?.code, 'S001')
    }
})
