import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { createGaussianGL } from '../src/rendering/gaussian-passes.js'
import { WorldLight } from '../src/rendering/world-light.js'
import { mat4 } from '../src/scene/linalg.js'

function without(key, run) {
    const length = Array.prototype.length
    const old = Object.getOwnPropertyDescriptor(Array.prototype, key)
    const fail = () => { throw new Error('unexpected array access ' + String(key)) }
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            ...(old ? { value: fail } : { get: fail, set: fail })
        })
        return run()
    } finally {
        if (old) Object.defineProperty(Array.prototype, key, old)
        else delete Array.prototype[key]
        Array.prototype.length = length
    }
}

test('standalone staging reads map pairs without array iteration and discards each program once', async () => {
    const released = []
    const renderer = Object.create(SceneRenderer.prototype)
    renderer.backend = { compileProgram() {} }
    renderer._releaseProgram = id => released.push(id)
    const specs = new Map([['a', {}], ['b', {}]])
    const staged = await without(Symbol.iterator, () => renderer._stage({ specs, accept: [], extend: [] }))
    without('splice', () => staged.discard())
    staged.discard()
    assert.deepEqual(released, ['a', 'b'])
})

test('swapping shadow depth formats does not call inherited texture lookups', () => {
    const renderer = Object.create(SceneRenderer.prototype)
    const created = []
    renderer.backend = { destroyTexture() {}, createTexture(id) { created.push(id) } }
    renderer.gbufferConfig = { width: 8, height: 4 }
    without('find', () => renderer._holdShares(true))
    assert.equal(created.length, 2)
    assert.notEqual(created[0], created[1])
})

test('instanced pass states do not read or write prototype slots', () => {
    const renderer = new MeshRenderer(null)
    const state = without('1', () => renderer._instancedPassState('scene_forward', 1))
    assert.equal(renderer._instancedPassState('scene_forward', 1), state)
    assert.equal(state.pass.instanceCount, 1)
})

test('forward mesh passes preserve order without inherited sort', () => {
    const renderer = new MeshRenderer(null)
    const camera = { getViewMatrix: () => mat4.create(), getProjectionMatrix: () => mat4.create() }
    const nodes = ['a', 'b'].map(id => ({ id, meshType: 'box', meshParams: {}, getWorldMatrix: () => mat4.create() }))
    nodes.splice(1, 0, { id: 'empty', instances: [] })
    const passes = without('sort', () => renderer.buildMeshPasses(nodes, {}, camera, 64, 64, { passId: 'scene_forward' }))
    assert.deepEqual(passes.map(p => p.forwardIndex), [0, 2])
})

test('Gaussian backend traversal preserves its validation error without array iteration', () => {
    const backend = Object.create(Object.create({ gl: null }))
    assert.throws(() => without(Symbol.iterator, () => createGaussianGL(backend)), /requires backend\.gl/)
})

test('world light reads filter passes once and ignores inherited surface columns', () => {
    const world = Object.create(WorldLight.prototype)
    world._surfaces = new Array(1)
    assert.equal(without('0', () => world._columnOf('a')), 1)
    let reads = 0
    const wide = {}
    world._guide = { get filterPasses() {
        if (++reads > 1) throw new Error('repeated filter passes')
        return [{}, wide]
    } }
    world._joined = true
    world._filters = { near: {} }
    let last
    world.backend = { executePass(pass) { last = pass } }
    world.draw({}, {})
    assert.equal(last, wide)
})
