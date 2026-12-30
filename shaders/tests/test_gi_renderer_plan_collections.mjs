import assert from 'node:assert/strict'
import test from 'node:test'
import { GiRenderer } from '../src/rendering/gi-renderer.js'

function without(Type, key, run, replacement) {
    const original = Object.getOwnPropertyDescriptor(Type.prototype, key)
    const value = replacement ?? (() => { throw new Error(`${Type.name} ${String(key)}`) })
    try {
        Object.defineProperty(Type.prototype, key, original.get
            ? { ...original, get: value }
            : { ...original, value })
        return run()
    } finally {
        Object.defineProperty(Type.prototype, key, original)
    }
}

test('GiRenderer.plan deduplicates native batch specs without Map.prototype.has and preserves external registries', () => {
    const gi = new GiRenderer({}, 'glsl', 'screen')
    const config = { getDeferredLightingShader: () => 'lighting' }
    const batch = { specs: new Map(), accept: [] }

    without(Map, 'has', () => gi.plan(config, 1, false, false, batch, true))
    const stagedIds = [...batch.specs.keys()]
    const gatherId = stagedIds.find(id => id.includes('gather'))
    const firstGatherSpec = batch.specs.get(gatherId)
    const acceptCount = batch.accept.length
    assert.ok(gatherId)
    assert.ok(stagedIds.length >= 4)
    assert.ok(acceptCount > 0)

    without(Map, 'has', () => gi.plan(config, 1, false, false, batch, true), () => false)
    assert.deepEqual([...batch.specs.keys()], stagedIds)
    assert.equal(batch.specs.get(gatherId), firstGatherSpec)
    assert.equal(batch.accept.length, acceptCount)

    const customStore = new Map()
    const customHasCalls = []
    const customRegistry = {
        has(id) {
            customHasCalls.push(id)
            return customStore.has(id)
        },
        set(id, spec) {
            customStore.set(id, spec)
        }
    }
    const externalBatch = { specs: customRegistry, accept: [] }
    gi.plan(config, 1, false, false, externalBatch, true)
    const externalAcceptCount = externalBatch.accept.length
    const firstHasCount = customHasCalls.length
    assert.ok(firstHasCount >= 3)
    gi.plan(config, 1, false, false, externalBatch, true)
    assert.ok(customHasCalls.length > firstHasCount)
    assert.equal(externalBatch.accept.length, externalAcceptCount)
})

for (const key of ['has', 'add']) {
    test(`GiRenderer.plan records shadow acceptance once per batch after replacing WeakSet ${key}`, () => {
        const gi = new GiRenderer({}, 'glsl', 'screen')
        const config = { getDeferredLightingShader: () => 'lighting' }
        const batch = { specs: new Map(), accept: [] }

        without(WeakSet, key, () => gi.plan(config, 1, false, true, batch, false))
        const acceptAfterFirst = batch.accept.length
        assert.equal(gi.shadowed, false)

        const silent = key === 'has' ? () => false : function () { return this }
        without(WeakSet, key, () => gi.plan(config, 1, false, true, batch, false), silent)
        assert.equal(batch.accept.length, acceptAfterFirst)

        for (const accept of batch.accept) accept()
        assert.equal(gi.shadowed, true)

        const secondBatch = { specs: new Map(), accept: [] }
        without(WeakSet, key, () => gi.plan(config, 1, false, false, secondBatch, false))
        const secondAcceptCount = secondBatch.accept.length
        without(WeakSet, key, () => gi.plan(config, 1, false, false, secondBatch, false), silent)
        assert.equal(secondBatch.accept.length, secondAcceptCount)
        assert.equal(gi.shadowed, true)
        for (const accept of secondBatch.accept) accept()
        assert.equal(gi.shadowed, false)
    })
}
