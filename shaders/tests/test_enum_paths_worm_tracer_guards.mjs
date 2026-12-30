import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeMemberPath, bareMemberName, pathStartsWith, parameterChoices, enumArguments } from '../src/lang/enumPaths.js'
import { traceWorms } from '../src/cpu/wormTracer.js'

test('prefix match rechecks a slot deleted by the corresponding path getter', () => {
    class Prefix extends Array {
        get 0() { throw new Error('inherited prefix') }
    }
    const prefix = new Prefix('a')
    const path = ['a']
    Object.defineProperty(path, 0, { get() { delete prefix[0]; return 'a' } })
    assert.equal(pathStartsWith(path, prefix), false)
})

test('a choice table named type uses its checked value', () => {
    let reads = 0
    const choices = { blue: 1 }
    const registry = { get type() { return ++reads === 1 ? choices : null } }
    assert.equal(parameterChoices({ enum: 'type' }, registry), choices)
    assert.equal(reads, 1)
})

test('keyword and positional lookup share a single read of each spec', () => {
    const a = { type: 'Ident' }
    const b = { type: 'Member' }
    const first = { name: 'mode', enum: 'mode' }
    const second = { name: 'shape', enum: 'shape' }
    const specs = [first, second]
    let reads = 0
    Object.defineProperty(specs, 0, { get() {
        assert.equal(++reads, 1)
        return first
    } })
    const call = { type: 'Call', name: 'demo', kwargs: { mode: a }, args: [b] }
    const slots = enumArguments(call, ['fixture'], { 'fixture.demo': specs })
    assert.equal(slots.get(a), first)
    assert.equal(slots.get(b), second)
})

test('worm trace reads the channel once per yield and closes the same ports it used', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'MessageChannel')
    let reads = 0
    let closed = 0
    class Channel {
        constructor() {
            const a = { close() { closed++ } }
            const b = { postMessage() { queueMicrotask(() => a.onmessage()) }, close() { closed++ } }
            let first = 0
            let second = 0
            Object.defineProperty(this, 'port1', { get() { return ++first === 1 ? a : {} } })
            Object.defineProperty(this, 'port2', { get() { return ++second === 1 ? b : {} } })
        }
    }
    Object.defineProperty(globalThis, 'MessageChannel', { configurable: true, get() { reads++; return Channel } })
    try {
        const ctx = { beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} }
        await traceWorms(ctx, { width: 1, height: 1, colorFn: () => ({}) })
        assert.deepEqual({ reads, closed }, { reads: 1, closed: 2 })
    } finally {
        if (original) Object.defineProperty(globalThis, 'MessageChannel', original)
        else delete globalThis.MessageChannel
    }
})

test('a shared path and prefix read their elements once', () => {
    let reads = 0
    const path = ['a']
    Object.defineProperty(path, 0, { get() {
        assert.equal(++reads, 1)
        return 'a'
    } })
    assert.equal(pathStartsWith(path, path), true)
})

test('fractional path lengths are invalid', () => {
    const path = new Proxy(['a'], { get(target, key) {
        return key === 'length' ? 0.5 : target[key]
    } })
    assert.equal(normalizeMemberPath(path), null)
    assert.equal(pathStartsWith(['a'], path), false)
})

test('a pick checks its destination spec once for all nested arguments', () => {
    const value = { type: 'Ident' }
    const pick = { type: 'Random', fn: 'pick', args: [value] }
    let reads = 0
    const spec = { name: 'x', get enum() { assert.equal(++reads, 1); return 'shape' } }
    const call = { type: 'Call', name: 'demo', args: [pick] }
    const slots = enumArguments(call, ['fixture'], { 'fixture.demo': [spec] })
    assert.equal(slots.get(pick), spec)
    assert.equal(slots.get(value), spec)
})

test('bare name fallback uses the first lookup of each choice', () => {
    let reads = 0
    const choices = { get sine() { assert.equal(++reads, 1); return 1 }, wave: 0 }
    assert.equal(bareMemberName({ type: 'Member', path: ['oscKind', 'sine'] }, { choices }), 'wave')
})

test('worm trace reads each clock method once per measurement with its original receiver', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'performance')
    let reads = 0
    let calls = 0
    const clock = { get now() {
        reads++
        return function () { assert.equal(this, clock); calls++; return 0 }
    } }
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: clock })
    try {
        const ctx = { beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} }
        await traceWorms(ctx, { width: 1, height: 1, colorFn: () => ({}) })
        assert.ok(calls > 0)
        assert.equal(reads, calls)
    } finally {
        if (original) Object.defineProperty(globalThis, 'performance', original)
        else delete globalThis.performance
    }
})

test('a recursive pick inspects its node only once', () => {
    let reads = 0
    const pick = { get type() { assert.equal(++reads, 1); return 'Random' }, fn: 'pick' }
    pick.args = [pick]
    const spec = { name: 'x', enum: 'color' }
    const call = { type: 'Call', name: 'demo', args: [pick] }
    assert.equal(enumArguments(call, ['test'], { 'test.demo': [spec] }).get(pick), spec)
})

test('a shared path checks each own slot once', () => {
    let checks = 0
    const path = new Proxy(['x'], { getOwnPropertyDescriptor(target, key) {
        if (key === '0') assert.equal(++checks, 1)
        return Reflect.getOwnPropertyDescriptor(target, key)
    } })
    assert.equal(pathStartsWith(path, path), true)
})

test('a trace obtains the progress canvas lazily and reuses it for the final upload', async () => {
    const canvas = {}
    const seen = []
    let reads = 0
    const ctx = {
        get canvas() { assert.equal(++reads, 1); return canvas },
        beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    }
    const opts = { width: 1, height: 1, colorFn: () => ({}), onProgress: item => seen.push(item) }
    await traceWorms(ctx, { ...opts, isCancelled: () => true })
    assert.equal(reads, 0)
    await traceWorms(ctx, opts)
    assert.deepEqual(seen, [canvas, canvas])
})
