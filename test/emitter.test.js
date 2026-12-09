import assert from 'node:assert/strict'
import test from 'node:test'

import { Emitter } from '../demo/shaders/lib/emitter.js'

test('off removes listeners registered with once before emission', () => {
    const emitter = new Emitter()
    let calls = 0
    const handler = () => { calls++ }

    emitter.once('evt', handler)
    emitter.off('evt', handler)
    emitter.emit('evt', 1)

    assert.equal(calls, 0)
})

test('once removes itself after firing once and allows cancelling duplicate once registrations', () => {
    const emitter = new Emitter()
    let singleCalls = 0
    const single = () => { singleCalls++ }

    emitter.once('single', single)
    emitter.emit('single', 1)
    emitter.emit('single', 2)
    assert.equal(singleCalls, 1)

    let dupCalls = 0
    const dup = () => { dupCalls++ }
    emitter.once('dup', dup)
    emitter.once('dup', dup)
    emitter.off('dup', dup)
    emitter.emit('dup', 1)
    assert.equal(dupCalls, 0)
})

test('emit iterates a snapshot so listeners added during emit do not run in the same tick', () => {
    const emitter = new Emitter()
    const order = []

    emitter.on('tick', () => {
        order.push('first')
        emitter.on('tick', () => order.push('added'))
    })

    emitter.emit('tick', 1)
    assert.deepEqual(order, ['first'])

    emitter.emit('tick', 2)
    assert.deepEqual(order, ['first', 'first', 'added'])
})

test('emit skips listeners removed via off or removeAllListeners during emission', () => {
    const emitter = new Emitter()
    const order = []
    const second = () => order.push('second')

    emitter.on('rem', () => {
        order.push('first')
        emitter.off('rem', second)
    })
    emitter.on('rem', second)
    emitter.emit('rem', 1)
    assert.deepEqual(order, ['first'])

    const clearedOrder = []
    emitter.on('clear', () => {
        clearedOrder.push('first')
        emitter.removeAllListeners('clear')
    })
    emitter.on('clear', () => clearedOrder.push('second'))
    emitter.emit('clear', 1)
    assert.deepEqual(clearedOrder, ['first'])
})

test('removeAllListeners("") clears only the empty-string event and keeps other events', () => {
    const emitter = new Emitter()
    let keptCalls = 0
    let emptyCalls = 0

    emitter.on('keep', () => { keptCalls++ })
    emitter.on('', () => { emptyCalls++ })

    emitter.removeAllListeners('')
    emitter.emit('keep', 1)
    emitter.emit('', 1)

    assert.equal(keptCalls, 1)
    assert.equal(emptyCalls, 0)

    emitter.removeAllListeners()
    emitter.emit('keep', 2)
    assert.equal(keptCalls, 1)
})
