import assert from 'node:assert/strict'
import test from 'node:test'
import { WorldLight } from '../src/rendering/world-light.js'

function without(Type, key, run) {
    const original = Object.getOwnPropertyDescriptor(Type.prototype, key)
    const fail = () => { throw new Error(Type.name + ' ' + String(key)) }
    try {
        Object.defineProperty(Type.prototype, key, original.get
            ? { ...original, get: fail }
            : { ...original, value: fail })
        return run()
    } finally {
        Object.defineProperty(Type.prototype, key, original)
    }
}

function makeWorld(backend) {
    const guide = { origin: [0, 0, 0], filterPasses: [{}, {}] }
    return new WorldLight(backend, 'glsl', guide, false, 0)
}

for (const key of ['get', 'set']) {
    test(`lighting layouts remain local to the batch after replacing WeakMap ${key}`, () => {
        const world = makeWorld({})
        const config = { getDeferredLightingShader: () => 'lighting' }
        const batch = { specs: new Map(), accept: [] }
        const plan = (target, cube) => without(WeakMap, key,
            () => world.plan(config, 1, cube, false, 'mean', target))
        plan(batch, true)
        plan(batch, true)
        assert.throws(() => plan(batch, false), /cannot mix world lighting layouts/)
        plan({ specs: new Map(), accept: [] }, false)
        assert.equal(world._cube, false)
        for (const accept of batch.accept) accept()
        assert.equal(world._cube, true)
    })
}

for (const key of ['get', 'set', 'has', 'delete']) {
    test(`world textures resize, retry and retire once after replacing Map ${key}`, () => {
        const events = []
        let reject = false
        const world = makeWorld({
            createTexture(id, spec) {
                if (reject) throw new Error('allocation refused')
                events.push([id, spec.width, spec.height, spec.format])
            },
            destroyTexture(id) { events.push([id]) }
        })
        const want = width => without(Map, key, () => world._want('target', width, 8, 'rgba16f'))
        assert.equal(want(16), true)
        assert.equal(want(16), false)
        reject = true
        assert.throws(() => want(32), /allocation refused/)
        reject = false
        assert.equal(want(32), true)
        without(Map, key, () => world._drop('target'))
        without(Map, key, () => world._drop('target'))
        assert.deepEqual(events, [
            ['target', 16, 8, 'rgba16f'], ['target'],
            ['target', 32, 8, 'rgba16f'], ['target']
        ])
    })
}

test('world release destroys each owned texture once after replacing Map clear', () => {
    const created = []
    const destroyed = []
    const world = makeWorld({
        createTexture(id) { created.push(id) },
        destroyTexture(id) { destroyed.push(id) }
    })
    world._want('target', 16, 8, 'rgba16f')
    world._want('history', 16, 8, 'rgba16f')
    assert.deepEqual(created, ['target', 'history'])

    const release = () => without(Map, 'clear', () => world.release(() => {}))
    release()
    assert.deepEqual(destroyed, created)
    assert.equal(world._textures.size, 0)
    release()
    assert.deepEqual(destroyed, created)
})

test('uploaded lighting textures remain tracked on repeated allocations after replacing Map set', () => {
    const uploads = []
    const destroyed = []
    const world = makeWorld({
        createTexture() {},
        uploadDataTexture(id) { uploads.push(id) },
        destroyTexture(id) { destroyed.push(id) }
    })
    world.allocate(16, 8)
    without(Map, 'set', () => world.allocate(16, 8))
    assert.equal(uploads.length, 4)
    assert.equal(uploads[2], uploads[3])
    world.release(() => {})
    for (const id of new Set(uploads)) assert.equal(destroyed.filter(x => x === id).length, 1)
})

test('plan deduplicates native batch specs without Map.prototype.has and preserves external registries', () => {
    const world = makeWorld({})
    const config = { getDeferredLightingShader: () => 'lighting' }
    const batch = { specs: new Map(), accept: [] }

    without(Map, 'has', () => world.plan(config, 1, false, false, 'mean', batch))
    const stagedIds = [...batch.specs.keys()]
    const firstTraceSpec = batch.specs.get(stagedIds.find(id => id.includes('trace')))
    const acceptCount = batch.accept.length
    assert.ok(stagedIds.length >= 5)
    assert.ok(acceptCount > 0)

    const originalHas = Object.getOwnPropertyDescriptor(Map.prototype, 'has')
    try {
        Object.defineProperty(Map.prototype, 'has', { ...originalHas, value: () => false })
        world.plan(config, 1, false, false, 'mean', batch)
    } finally {
        Object.defineProperty(Map.prototype, 'has', originalHas)
    }
    assert.deepEqual([...batch.specs.keys()], stagedIds)
    assert.equal(batch.specs.get(stagedIds.find(id => id.includes('trace'))), firstTraceSpec)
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
    world.plan(config, 1, false, false, 'mean', externalBatch)
    const externalAcceptCount = externalBatch.accept.length
    const hasCountAfterFirst = customHasCalls.length
    assert.ok(hasCountAfterFirst >= 4)
    world.plan(config, 1, false, false, 'mean', externalBatch)
    assert.ok(customHasCalls.length > hasCountAfterFirst)
    assert.equal(externalBatch.accept.length, externalAcceptCount)
})

for (const key of ['has', 'add', 'delete']) {
    test(`keeps traverses cyclic and shared uniform arrays after replacing WeakSet ${key}`, () => {
        const world = makeWorld({})
        world._alive = false
        const shared = [3, 4]
        const cycle = [1, 2]
        cycle.push(cycle)
        const lighting = { uniforms: { u_cycle: cycle, u_shared: [shared, shared] } }

        assert.equal(without(WeakSet, key, () => world.keeps(lighting)), false)
        world.hold()
        assert.equal(without(WeakSet, key, () => world.keeps(lighting)), true)

        shared[1] = 5
        assert.equal(without(WeakSet, key, () => world.keeps(lighting)), false)
        world.hold()
        assert.equal(without(WeakSet, key, () => world.keeps(lighting)), true)

        lighting.uniforms.u_shared = [shared, [3, 6]]
        assert.equal(without(WeakSet, key, () => world.keeps(lighting)), false)
    })
}
