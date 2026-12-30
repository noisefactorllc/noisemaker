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
