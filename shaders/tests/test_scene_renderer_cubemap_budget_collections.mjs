import assert from 'node:assert/strict'
import test from 'node:test'

import { SceneRenderer } from '../src/rendering/scene-renderer.js'

function withPoisonedSetProto(fn) {
    const targets = [
        { key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { key: 'add', label: 'Set.add' },
        { key: 'has', label: 'Set.has' },
        { key: 'delete', label: 'Set.delete' },
    ]
    const saved = []
    for (let i = 0; i < targets.length; i++) {
        const entry = targets[i]
        const prev = Object.getOwnPropertyDescriptor(Set.prototype, entry.key)
        saved[saved.length] = { key: entry.key, prev }
        Object.defineProperty(Set.prototype, entry.key, {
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
                Object.defineProperty(Set.prototype, item.key, Object.assign(Object.create(null), item.prev))
            } else {
                delete Set.prototype[item.key]
            }
        }
    }
}

class InheritedSceneTree {
    getMeshNodes() {
        return []
    }

    getVolumeNodes() {
        return []
    }
}

test('SceneRenderer.checkCubemapBudget with inherited scene tree methods survives Set.prototype.add and Set.prototype.has changes after import', () => {
    const renderer = new SceneRenderer({}, {})
    const tree = new InheritedSceneTree()

    assert.doesNotThrow(() => renderer.checkCubemapBudget(tree))
    assert.doesNotThrow(() => {
        withPoisonedSetProto(() => renderer.checkCubemapBudget(tree))
    })
})

test('SceneRenderer.checkCubemapBudget preserves invalid-tree TypeError and cyclic-prototype safety under poisoned Set.prototype', () => {
    const renderer = new SceneRenderer({}, {})
    const cyclic = {}
    const proto = {}
    Object.setPrototypeOf(cyclic, proto)
    const proxyTree = new Proxy(cyclic, {
        getPrototypeOf() {
            return proxyTree
        },
    })

    assert.throws(
        () => withPoisonedSetProto(() => renderer.checkCubemapBudget({})),
        TypeError
    )
    assert.throws(
        () => withPoisonedSetProto(() => renderer.checkCubemapBudget(proxyTree)),
        TypeError
    )
})
