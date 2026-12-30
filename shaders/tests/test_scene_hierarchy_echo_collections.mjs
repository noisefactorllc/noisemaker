import assert from 'node:assert/strict'
import test from 'node:test'

import { expandEcho } from '../src/scene/echo.js'
import { sceneAncestry, sceneCameras } from '../src/scene/hierarchy.js'

function withPoisonedCollectionProtos(fn) {
    const targets = [
        { proto: Map.prototype, key: 'get', label: 'Map.get' },
        { proto: Map.prototype, key: 'set', label: 'Map.set' },
        { proto: Map.prototype, key: 'has', label: 'Map.has' },
        { proto: Set.prototype, key: 'add', label: 'Set.add' },
        { proto: Set.prototype, key: 'has', label: 'Set.has' },
        { proto: WeakSet.prototype, key: 'add', label: 'WeakSet.add' },
        { proto: WeakSet.prototype, key: 'has', label: 'WeakSet.has' },
    ]
    const saved = []
    for (let i = 0; i < targets.length; i++) {
        const entry = targets[i]
        const prev = Object.getOwnPropertyDescriptor(entry.proto, entry.key)
        saved[saved.length] = { proto: entry.proto, key: entry.key, prev }
        Object.defineProperty(entry.proto, entry.key, {
            __proto__: null,
            configurable: true,
            writable: true,
            value() {
                throw new Error(`unexpected prototype call: ${entry.label}`)
            },
        })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const item = saved[i]
            if (item.prev) {
                Object.defineProperty(item.proto, item.key, Object.assign(Object.create(null), item.prev))
            } else {
                delete item.proto[item.key]
            }
        }
    }
}

test('scene/hierarchy.js sceneAncestry preserves parent resolution and cycle checks after Map/Set method replacement', () => {
    const nodes = [
        { id: 'root', children: [1] },
        { id: 'mid', children: [2] },
        { id: 'leaf' },
    ]
    const cyclicNodes = [
        { id: 'a', parent: 1 },
        { id: 'b', parent: 0 },
    ]

    assert.deepEqual([...sceneAncestry(nodes, 'probe')(2)], [2, 1, 0])

    const ancestry = withPoisonedCollectionProtos(() => [...sceneAncestry(nodes, 'probe')(2)])
    assert.deepEqual(ancestry, [2, 1, 0])

    assert.throws(
        () => withPoisonedCollectionProtos(() => [...sceneAncestry(cyclicNodes, 'probe')(0)]),
        RangeError
    )
})

test('scene/hierarchy.js sceneCameras preserves nested, repeated, and cyclic group traversal after WeakSet method replacement', () => {
    const camA = { type: 'Call', name: 'camera', id: 'camA', args: [] }
    const camB = { type: 'Call', name: 'camera', id: 'camB', args: [] }
    const camC = { type: 'Call', name: 'camera', id: 'camC', args: [] }
    const sharedGroup = { type: 'Call', name: 'group', args: [camB] }
    const cyclicGroup = { type: 'Call', name: 'group', args: [camC] }
    cyclicGroup.args.push(cyclicGroup)
    const sceneAst = {
        type: 'Call',
        name: 'scene',
        args: [camA, sharedGroup, sharedGroup, cyclicGroup],
    }

    const baseline = [...sceneCameras(sceneAst)].map(c => c.id)
    assert.deepEqual(baseline, ['camA', 'camB', 'camC'])

    const polluted = withPoisonedCollectionProtos(() => [...sceneCameras(sceneAst)].map(c => c.id))
    assert.deepEqual(polluted, ['camA', 'camB', 'camC'])
})

test('scene/echo.js expandEcho caches shared accessor records and targets after Map method replacement', () => {
    const makeFixture = () => {
        let descriptorReads = 0
        let targetReads = 0
        let dirtyCalls = 0
        const sharedDescriptor = {
            type: 'SceneSignal',
            get op() {
                descriptorReads++
                return 'time'
            },
            args: [],
        }
        const pos = [41, 42, 0]
        const sharedTarget = {
            get _position() {
                targetReads++
                return pos
            },
            _markDirty() {
                dirtyCalls++
            },
        }
        const bindings = [
            {
                descriptor: sharedDescriptor,
                target: sharedTarget,
                channel: 'position',
                kind: 'transform',
                index: 0,
            },
            {
                descriptor: sharedDescriptor,
                target: sharedTarget,
                channel: 'position',
                kind: 'transform',
                index: 1,
            },
        ]
        return {
            pos,
            bindings,
            capture: () => [pos[0], pos[1]],
            counts: () => ({ descriptorReads, targetReads, dirtyCalls }),
        }
    }

    const base = makeFixture()
    const baseRecords = expandEcho({ copies: 3, step: 0.25, phase: 0.5, bindings: base.bindings }, base.capture)

    const polluted = makeFixture()
    const pollutedRecords = withPoisonedCollectionProtos(() =>
        expandEcho({ copies: 3, step: 0.25, phase: 0.5, bindings: polluted.bindings }, polluted.capture)
    )

    assert.equal(pollutedRecords.length, baseRecords.length)
    for (let i = 0; i < baseRecords.length; i++) {
        assert.deepEqual(Array.from(pollutedRecords[i].values), Array.from(baseRecords[i].values))
    }
    assert.deepEqual(polluted.pos, [41, 42, 0])
    assert.equal(polluted.counts().descriptorReads, 1)
    assert.equal(polluted.counts().targetReads, 1)
    assert.ok(polluted.counts().dirtyCalls > 0)
})
