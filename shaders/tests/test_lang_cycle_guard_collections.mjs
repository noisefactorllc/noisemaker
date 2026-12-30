import assert from 'node:assert/strict'
import test from 'node:test'
import { containsRandom, RandomCallError, resolveRandom } from '../src/lang/randomize.js'
import { argValueKey } from '../src/lang/argValues.js'

function withPatchedProto(proto, key, value, run) {
    const prior = Object.getOwnPropertyDescriptor(proto, key)
    Object.defineProperty(proto, key, { ...prior, value })
    try {
        return run()
    } finally {
        Object.defineProperty(proto, key, prior)
    }
}

test('resolveRandom and containsRandom preserve cycle detection and noncyclic repeated values under Set prototype replacement', () => {
    const cyclic = { type: 'Binary', op: '+', right: { type: 'Number', value: 1 } }
    cyclic.left = cyclic

    const sharedNum = { type: 'Number', value: 3 }
    const sharedDag = {
        type: 'ArrayLiteral',
        elements: [
            { type: 'Binary', op: '+', left: sharedNum, right: sharedNum },
            { type: 'Binary', op: '*', left: sharedNum, right: sharedNum }
        ]
    }
    const cleanDag = resolveRandom(sharedDag, { seed: 7, key: 'pos' })

    const sharedRand = { type: 'Random', fn: 'rand', args: [{ type: 'Number', value: -1 }, { type: 'Number', value: 1 }] }
    const sharedRandDag = { type: 'ArrayLiteral', elements: [sharedRand, sharedRand] }

    const patches = [
        [Set.prototype, 'has', () => false],
        [Set.prototype, 'add', function () { return this }],
        [Set.prototype, 'delete', () => { throw new Error('tampered Set.prototype.delete') }]
    ]

    for (const [proto, key, replacement] of patches) {
        withPatchedProto(proto, key, replacement, () => {
            assert.throws(
                () => resolveRandom(cyclic, { seed: 7, key: 'pos' }),
                err => err instanceof RandomCallError && err.message === 'cyclic expression cannot be resolved',
                `expected RandomCallError under Set.prototype.${key}`
            )
            assert.equal(containsRandom(cyclic), false, `cyclic containsRandom under Set.prototype.${key}`)
            assert.equal(containsRandom(sharedDag), false, `noncyclic containsRandom under Set.prototype.${key}`)
            assert.equal(containsRandom(sharedRandDag), true, `random DAG containsRandom under Set.prototype.${key}`)
            assert.deepEqual(
                resolveRandom(sharedDag, { seed: 7, key: 'pos' }),
                cleanDag,
                `noncyclic repeated values changed under Set.prototype.${key}`
            )
        })
    }

    // Returning true from tampered Set.prototype.has must not falsely flag noncyclic expressions as cyclic.
    withPatchedProto(Set.prototype, 'has', () => true, () => {
        assert.deepEqual(resolveRandom(sharedDag, { seed: 7, key: 'pos' }), cleanDag)
        assert.equal(containsRandom(sharedRandDag), true)
    })
})

test('argValueKey preserves circular markers and noncyclic repeated values under Map prototype replacement', () => {
    const cyclic = { a: 1 }
    cyclic.self = cyclic
    const cleanCyclic = argValueKey(cyclic)
    assert.equal(cleanCyclic, '{"a":1,"self":"\\u0000circular:0"}')

    const shared = { x: 2, y: 3 }
    const noncyclicDag = { first: shared, second: shared, list: [shared, shared] }
    const cleanDag = argValueKey(noncyclicDag)
    assert.equal(cleanDag, '{"first":{"x":2,"y":3},"list":[{"x":2,"y":3},{"x":2,"y":3}],"second":{"x":2,"y":3}}')

    const patches = [
        [Map.prototype, 'has', () => false],
        [Map.prototype, 'get', () => 999],
        [Map.prototype, 'set', function () { return this }],
        [Map.prototype, 'delete', () => { throw new Error('tampered Map.prototype.delete') }]
    ]

    for (const [proto, key, replacement] of patches) {
        withPatchedProto(proto, key, replacement, () => {
            assert.equal(argValueKey(cyclic), cleanCyclic, `cyclic marker failed under Map.prototype.${key}`)
            assert.equal(argValueKey(noncyclicDag), cleanDag, `noncyclic DAG failed under Map.prototype.${key}`)
        })
    }

    // Returning true from tampered Map.prototype.has must not falsely mark noncyclic objects as circular.
    withPatchedProto(Map.prototype, 'has', () => true, () => {
        assert.equal(argValueKey(noncyclicDag), cleanDag)
    })

    // Tampered Map.prototype.size getter must not corrupt the circular depth index.
    const priorSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size')
    Object.defineProperty(Map.prototype, 'size', { configurable: true, get() { return 42 } })
    try {
        assert.equal(argValueKey(cyclic), cleanCyclic)
        assert.equal(argValueKey(noncyclicDag), cleanDag)
    } finally {
        Object.defineProperty(Map.prototype, 'size', priorSize)
    }
})
