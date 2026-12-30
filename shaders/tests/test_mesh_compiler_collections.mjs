import assert from 'node:assert/strict'
import test from 'node:test'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { planInstancedBatches } from '../src/rendering/mesh-instancing.js'
import { mat4 } from '../src/scene/linalg.js'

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

function compileBox() {
    const mesh = { type: 'Call', name: 'mesh', args: [{ type: 'String', value: 'box' }], kwargs: {} }
    const scene = { type: 'Call', name: 'scene', args: [mesh], kwargs: {} }
    const step = { op: '_scene.scene', args: { _ast: scene } }
    return compileScene({ plans: [{ chain: [step] }], parts: [{ name: 'boxPart' }] })
}

for (const [Type, key] of [[Set, 'has'], [Set, 'add'], [Set, 'delete'], [Set, 'size'], [Map, 'set'], [Array, Symbol.iterator]]) {
    test(`compiling a mesh preserves its type after replacing ${Type.name} ${String(key)}`, () => {
        const scene = without(Type, key, compileBox)
        assert.equal(scene.nodes[0].meshType, 'box')
    })
}

for (const [Type, key] of [[Set, 'has'], [Set, 'add'], [Set, 'size'], [Map, 'get'], [Map, 'set'], [Map, 'values'], [Map, Symbol.iterator]]) {
    test(`batch grouping keeps both instances after replacing ${Type.name} ${String(key)}`, () => {
        const entry = {
            node: { getWorldMatrix: () => mat4.create() },
            material: {},
            handle: { meshId: 'box', vertexCount: 3 },
            instances: [{}, {}]
        }
        const plan = without(Type, key, () => planInstancedBatches([entry]))
        assert.equal(plan.batchKeyCount, 1)
        assert.equal(plan.draws[0].instanceCount, 2)
        assert.equal(plan.submittedVertices, 6)
    })
}

for (const key of ['get', 'set', 'clear', 'values']) {
    test(`mesh pass caches reuse state and release textures after replacing Map ${key}`, () => {
        const released = []
        const renderer = new MeshRenderer({ destroyTexture: id => released.push(id) })
        renderer._geometryCache.set('box', { meshId: 'box' })
        const same = without(Map, key, () => {
            const state = renderer._variantState('main')
            const reused = renderer._variantState('main')
            renderer.dispose()
            return state === reused
        })
        assert.equal(same, true)
        assert.equal(renderer._geometryCache.size, 0)
        assert.equal(renderer._variantStates.size, 0)
        assert.deepEqual(released, ['global_box_positions', 'global_box_normals', 'global_box_uvs'])
    })
}
