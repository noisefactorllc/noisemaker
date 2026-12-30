import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'

async function withInheritedAccessor(key, run) {
    const prior = Object.getOwnPropertyDescriptor(Object.prototype, key)
    try {
        Object.defineProperty(Object.prototype, key, {
            __proto__: null, configurable: true, value() { throw new Error('inherited accessor') }
        })
        return await run()
    } finally {
        delete Object.prototype[key]
        if (prior) Object.defineProperty(Object.prototype, key, prior)
    }
}

test('WebGL2 filters packed layouts with inherited descriptor getters', async () => {
    const backend = new WebGL2Backend({})
    const slot = { name: 'gain', slot: 0, components: 'x' }
    const layout = await withInheritedAccessor('get', () => backend.normalizePackedUniformLayout([, slot]))
    assert.deepEqual(layout, [slot])
})

test('canvas copies cached effects without inherited descriptor setters', async () => {
    const canvas = Object.create(CanvasRenderer.prototype)
    const effect = { name: 'tint' }
    canvas._loadedEffects = new Map([['demo/tint', effect]])
    const loaded = await withInheritedAccessor('set', () => canvas.loadEffects(['demo/tint']))
    assert.equal(loaded[0], effect)
    assert.deepEqual(loaded.failed, [])
})

test('canvas tracks pending work and shifts the next item into its own slot', async () => {
    const canvas = Object.create(CanvasRenderer.prototype)
    let finish
    const tracked = { then(resolve) { finish = resolve } }
    const later = {}
    await withInheritedAccessor('get', () => {
        canvas._trackLoopGpuWork({ then() {}, catch: () => tracked })
        canvas._loopGpuInFlight.push(later)
        finish()
    })
    assert.deepEqual(canvas._loopGpuInFlight, [later])
})

test('canvas loads manifest entries and shader buckets with inherited accessors', async () => {
    const canvas = Object.create(CanvasRenderer.prototype)
    const original = globalThis.fetch
    const entry = { wgsl: { main: true } }
    const instance = { passes: [{ program: 'main' }], shaders: { main: { vertex: 'retained' } } }
    try {
        globalThis.fetch = async () => ({ ok: true, json: () => ({ 'demo/tint': entry }), text: () => 'shader' })
        await withInheritedAccessor('get', () => canvas.loadManifest())
        await withInheritedAccessor('set', () => canvas.loadEffectShaders({ namespace: 'demo', name: 'tint', instance }))
    } finally {
        globalThis.fetch = original
    }
    assert.equal(canvas._manifest['demo/tint'], entry)
    assert.deepEqual(instance.shaders.main, { vertex: 'retained', wgsl: 'shader' })
})
