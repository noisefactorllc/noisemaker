import assert from 'node:assert/strict'
import test from 'node:test'

import { evaluateBindings } from '../shaders/src/scene/bindings.js'

function withObjectPrototypeProps(entries, fn) {
    const saved = entries.map(([key]) => ({
        key,
        hadOwn: Object.hasOwn(Object.prototype, key),
        descriptor: Object.getOwnPropertyDescriptor(Object.prototype, key),
    }))
    for (const [key, value] of entries) {
        Object.defineProperty(Object.prototype, key, {
            value,
            configurable: true,
            writable: true,
        })
    }
    try {
        return fn()
    } finally {
        for (const { key, hadOwn, descriptor } of saved) {
            if (hadOwn && descriptor) {
                Object.defineProperty(Object.prototype, key, descriptor)
            } else {
                delete Object.prototype[key]
            }
        }
    }
}

test('evaluateBindings ignores inherited target, channel, and descriptor fields on binding records', () => {
    const target = { intensity: 0.5 }
    withObjectPrototypeProps([
        ['target', target],
        ['channel', 'intensity'],
        ['descriptor', { type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0 }],
    ], () => {
        evaluateBindings([{}], 0)
    })
    assert.equal(target.intensity, 0.5)
})

test('evaluateBindings ignores inherited kind, index, and range fields on binding records', () => {
    const target = { _position: [1, 2, 3], position: [9, 9, 9] }
    withObjectPrototypeProps([
        ['kind', 'transform'],
        ['index', 0],
        ['range', { min: 100, max: 200 }],
    ], () => {
        evaluateBindings([{
            target,
            channel: 'position',
            descriptor: { type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0 },
        }], 0)
    })
    assert.deepEqual(target._position, [1, 2, 3])
    assert.deepEqual(target.position, [9, 9, 9])

    const scalarTarget = { intensity: 0.5 }
    withObjectPrototypeProps([['range', { min: 100, max: 200 }]], () => {
        evaluateBindings([{
            target: scalarTarget,
            channel: 'intensity',
            descriptor: { type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0 },
        }], 0)
    })
    assert.equal(scalarTarget.intensity, 0)
})
