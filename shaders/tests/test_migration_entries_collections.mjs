import assert from 'node:assert/strict'
import test from 'node:test'

import {
    MIGRATION_ENTRIES,
    drawKeyParamName,
    drawKeySplitParamName,
    isMergeOrRenameOrigin,
    isValidDrawOrigin,
    isValidSplitOrigin,
} from '../src/lang/migration-entries.js'

function withPoisonedSetProto(fn) {
    const targets = [
        { key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { key: 'add', label: 'Set.add' },
        { key: 'has', label: 'Set.has' },
        { key: 'delete', label: 'Set.delete' },
        { key: 'values', label: 'Set.values' },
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

test('drawKeyParamName survives Set.prototype.has and Set.prototype.add changes after import', () => {
    const entries = [
        { kind: 'renameParam', op: 'scene.mesh', from: 'length', to: 'size', revision: 1 },
    ]
    assert.equal(drawKeyParamName('scene.mesh', 'size', entries), 'length')
    const result = withPoisonedSetProto(() => drawKeyParamName('scene.mesh', 'size', entries))
    assert.equal(result, 'length')
})

test('drawKeyParamName handles tile turn inputs and rename cycles under poisoned Set.prototype', () => {
    const cyclicEntries = [
        { kind: 'renameParam', op: 'scene.mesh', from: 'a', to: 'b', revision: 1 },
        { kind: 'renameParam', op: 'scene.mesh', from: 'b', to: 'a', revision: 2 },
    ]
    const result = withPoisonedSetProto(() => ({
        tileAngle: drawKeyParamName('tiles.abaloneSteps', 'rotation', MIGRATION_ENTRIES),
        cyclic: drawKeyParamName('scene.mesh', 'b', cyclicEntries),
    }))
    assert.equal(result.tileAngle, 'angle')
    assert.equal(result.cyclic, 'a')
})

test('isMergeOrRenameOrigin, isValidSplitOrigin, isValidDrawOrigin, and drawKeySplitParamName survive poisoned Set.prototype', () => {
    const entries = [
        { kind: 'renameEffect', from: 'scene.oldMesh', to: 'scene.midMesh', revision: 1 },
        { kind: 'mergeEffect', from: 'scene.midMesh', to: 'scene.mesh', revision: 2 },
        { kind: 'renameParam', op: 'scene.oldMesh', from: 'length', to: 'size', revision: 3 },
        { kind: 'splitParam', fromOp: 'scene.mesh', fromParam: 'size', toOp: 'scene.shade', toParam: 'scale', revision: 4 },
    ]
    const result = withPoisonedSetProto(() => ({
        merged: isMergeOrRenameOrigin('scene.oldMesh', 'scene.mesh', entries),
        split: isValidSplitOrigin('scene.oldMesh', 'scene.shade', entries),
        drawOrigin: isValidDrawOrigin('scene.oldMesh', 'scene.shade', entries),
        splitParam: drawKeySplitParamName('scene.oldMesh', 'scene.shade', 'scale', entries),
    }))
    assert.equal(result.merged, true)
    assert.equal(result.split, true)
    assert.equal(result.drawOrigin, true)
    assert.equal(result.splitParam, 'length')
})
