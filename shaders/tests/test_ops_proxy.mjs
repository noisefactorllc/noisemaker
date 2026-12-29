import assert from 'node:assert/strict'
import test from 'node:test'

import { ops, registerOp, withOpsMap } from '../src/lang/ops.js'

test('registerOp creates an own entry even over an inherited setter', () => {
    const scoped = Object.create({ set blur(value) { assert.fail(value) } })
    withOpsMap(scoped, () => {
        const spec = { args: [] }
        registerOp('blur', spec)
        assert.equal(ops.blur, spec)
        assert.equal(scoped.blur, spec)
    })
})

test('ops Proxy enumerates frozen scoped maps without Proxy invariant TypeError', () => {
    const frozenMap = Object.freeze({
        frozenAlpha: { name: 'frozenAlpha' },
        frozenBeta: { name: 'frozenBeta' },
    })

    const result = withOpsMap(frozenMap, () => ({
        keys: Object.keys(ops),
        entries: Object.entries(ops),
        spread: { ...ops },
        desc: Object.getOwnPropertyDescriptor(ops, 'frozenAlpha'),
    }))

    assert.deepEqual(result.keys, ['frozenAlpha', 'frozenBeta'])
    assert.deepEqual(result.entries, [
        ['frozenAlpha', { name: 'frozenAlpha' }],
        ['frozenBeta', { name: 'frozenBeta' }],
    ])
    assert.deepEqual(result.spread, {
        frozenAlpha: { name: 'frozenAlpha' },
        frozenBeta: { name: 'frozenBeta' },
    })
    assert.equal(result.desc.configurable, true)
    assert.equal(result.desc.enumerable, true)
    assert.deepEqual(result.desc.value, { name: 'frozenAlpha' })
    assert.equal(Object.hasOwn(ops, 'frozenAlpha'), false)
})

test('Object.defineProperty on ops inside withOpsMap targets activeOps without leaking to defaultOps', () => {
    const scoped = Object.create(null)
    const key = '__ops_proxy_scoped_define_test__'
    assert.equal(Object.hasOwn(ops, key), false)

    withOpsMap(scoped, () => {
        Object.defineProperty(ops, key, {
            value: { name: 'scopedOp' },
            writable: true,
            enumerable: true,
            configurable: true,
        })
        assert.deepEqual(ops[key], { name: 'scopedOp' })
        assert.deepEqual(scoped[key], { name: 'scopedOp' })
    })

    assert.equal(Object.hasOwn(ops, key), false)
    assert.equal(ops[key], undefined)
    assert.deepEqual(scoped[key], { name: 'scopedOp' })
})
