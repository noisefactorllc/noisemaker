import assert from 'node:assert/strict'
import test from 'node:test'

import { choiceValue, enumArguments } from '../shaders/src/lang/enumPaths.js'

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

test('choiceValue ignores inherited Object.prototype type and value fields', () => {
    const entry = {}
    const result = withObjectPrototypeProps(
        [['type', 'Number'], ['value', 99]],
        () => choiceValue({ a: entry }, 'a')
    )
    assert.equal(result, entry)
})

test('enumArguments ignores inherited spec metadata and arg name fields', () => {
    const map = withObjectPrototypeProps(
        [['choices', { a: 1 }], ['name', 'seed']],
        () => enumArguments(
            { type: 'Call', name: 'noise', kwargs: { seed: { type: 'Ident', name: 'x' } } },
            ['synth'],
            { 'synth.noise': [{}] }
        )
    )
    assert.equal(map.size, 0)
})

test('enumArguments ignores inherited positionalsByIndex and namespace.searchOrder', () => {
    const posNode = { type: 'Ident', name: 'x' }
    const posMap = withObjectPrototypeProps(
        [['positionalsByIndex', true]],
        () => enumArguments(
            {
                type: 'Call',
                name: 'noise',
                args: [posNode],
                kwargs: { seed: { type: 'Ident', name: 'y' } },
            },
            ['synth'],
            { 'synth.noise': [{ name: 'seed', choices: { x: 1 } }, { name: 'mode', choices: { y: 2 } }] }
        )
    )
    assert.equal(posMap.get(posNode)?.name, 'mode')

    const nsMap = withObjectPrototypeProps(
        [['searchOrder', ['synth']]],
        () => enumArguments(
            { type: 'Call', name: 'noise', kwargs: { seed: { type: 'Ident', name: 'x' } }, namespace: {} },
            [],
            { 'synth.noise': [{ name: 'seed', choices: { x: 1 } }] }
        )
    )
    assert.equal(nsMap.size, 0)
})

test('enumArguments ignores inherited call and random-node fields', () => {
    const emptyCallMap = withObjectPrototypeProps(
        [['type', 'Call'], ['name', 'noise'], ['kwargs', { seed: { type: 'Ident', name: 'x' } }]],
        () => enumArguments({}, ['synth'], { 'synth.noise': [{ name: 'seed', choices: { x: 1 } }] })
    )
    assert.equal(emptyCallMap.size, 0)

    const pickMap = withObjectPrototypeProps(
        [['fn', 'pick'], ['args', [{ type: 'Ident', name: 'nested' }]]],
        () => enumArguments(
            { type: 'Call', name: 'noise', kwargs: { seed: { type: 'Random' } } },
            ['synth'],
            { 'synth.noise': [{ name: 'seed', choices: { nested: 1 } }] }
        )
    )
    assert.equal(pickMap.size, 0)
})
