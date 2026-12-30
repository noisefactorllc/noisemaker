import assert from 'node:assert/strict'
import test from 'node:test'

import {
    createCapabilityRegistry,
    markProgramCamera,
    resolvePortableCapabilities,
    usesProgramCamera,
} from '../src/portable/capabilities.js'
import { deformVertex } from '../src/rendering/deform-shaders.js'
import { StatefulSignalStore } from '../src/scene/stateful-signals.js'
import { applyFogLinear, computeFogDistance, FogNode } from '../src/scene/fog.js'
import { countGlowing, GiNode } from '../src/scene/gi.js'

function withDescriptors(target, patches, fn) {
    const keys = Reflect.ownKeys(patches)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        Object.defineProperty(saved, saved.length, {
            __proto__: null,
            value: { key, prev: Object.getOwnPropertyDescriptor(target, key) },
            writable: true,
            enumerable: true,
            configurable: true,
        })
        const patch = patches[key]
        const descriptor = patch && typeof patch === 'object' && ('get' in patch || 'set' in patch || 'value' in patch)
            ? Object.assign(Object.create(null), { configurable: true }, patch)
            : Object.assign(Object.create(null), { configurable: true, writable: true, value: patch })
        Object.defineProperty(target, key, descriptor)
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const { key, prev } = saved[i]
            if (prev) Object.defineProperty(target, key, Object.assign(Object.create(null), prev))
            else delete target[key]
        }
    }
}

function withObjectProtoGet(fn) {
    const prev = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    try {
        Object.defineProperty(Object.prototype, 'get', {
            __proto__: null,
            configurable: true,
            writable: true,
            value() { return undefined },
        })
        return fn()
    } finally {
        if (prev) Object.defineProperty(Object.prototype, 'get', Object.assign(Object.create(null), prev))
        else delete Object.prototype.get
    }
}

const sampleDescriptor = {
    id: 'example/probe',
    version: 1,
    description: 'Probe capability',
    options: {
        count: { type: 'integer', minimum: 1, maximum: 16, required: true },
    },
    bindings: {
        parameters: { seed: { types: ['int', 'float'], required: true } },
        textures: { target: { required: true } },
    },
    dependencies: { parameters: ['seed'], resources: [] },
    uploadOrientation: 'flipY',
}

test('capabilities.js survives Array.prototype[Symbol.iterator], Map.prototype.values, and Object.prototype.get pollution', () => {
    const registry = createCapabilityRegistry()
    const provider = registry.register({
        id: 'example/probe',
        version: 1,
        descriptor: sampleDescriptor,
        create() { return {} },
    })
    assert.equal(provider.id, 'example/probe')

    const protoRegistry = Object.create(Object.create({
        get(id, version) { return registry.get(id, version) },
        versions(id) { return registry.versions(id) },
    }))

    const definition = {
        globals: {
            seed: { type: 'int', default: 1, min: 1, max: 100, uniform: 'seed' },
        },
        capabilities: [
            {
                id: 'example/probe',
                version: 1,
                options: { count: 4 },
                bindings: { parameters: { seed: 'seed' }, textures: { target: 'overlayTex' } },
            },
        ],
    }

    const missingDefinition = {
        globals: {},
        capabilities: [
            {
                id: 'example/probe',
                version: 2,
                options: { count: 4 },
                bindings: { parameters: { seed: 'seed' }, textures: { target: 'overlayTex' } },
            },
        ],
    }

    const { resolvedResult, missingResult } = withDescriptors(Array.prototype, {
        [Symbol.iterator]() { throw new Error('Array iterator poisoned') },
    }, () => withDescriptors(Map.prototype, {
        values() { throw new Error('Map.prototype.values poisoned') },
    }, () => {
        const missing = withObjectProtoGet(() => {
            const versions = registry.versions('example/probe')
            const listed = registry.list()
            assert.deepEqual(versions, [1])
            assert.equal(listed.length, 1)

            const effect = {}
            markProgramCamera(effect)
            assert.equal(usesProgramCamera(effect), true)

            return resolvePortableCapabilities(missingDefinition, protoRegistry)
        })
        const resolved = resolvePortableCapabilities(definition, protoRegistry)
        return { resolvedResult: resolved, missingResult: missing }
    }))

    assert.equal(missingResult.resolved.length, 0)
    assert.equal(missingResult.diagnostics.length, 1)
    assert.equal(missingResult.diagnostics[0].code, 'incompatible-provider')
    assert.equal(resolvedResult.diagnostics.length, 0)
    assert.equal(resolvedResult.resolved.length, 1)
    assert.deepEqual(resolvedResult.resolved[0].declaration.options, { count: 4 })
    assert.deepEqual(resolvedResult.resolved[0].declaration.bindings.parameters, { seed: 'seed' })
})

test('deform-shaders.js deformVertex twist and noise survive Array.prototype[Symbol.iterator] pollution', () => {
    const expectedTwist = deformVertex('twist', [1, 2, 3], [0, 1, 0], { strength: 0.5 })
    const expectedNoise = deformVertex('noise', [0.25, 0.5, 0.75], [0, 1, 0], { strength: 0.3, frequency: 2, seed: 7 })

    const { twist, noise } = withDescriptors(Array.prototype, {
        [Symbol.iterator]() { throw new Error('Array iterator poisoned') },
    }, () => ({
        twist: deformVertex('twist', [1, 2, 3], [0, 1, 0], { strength: 0.5 }),
        noise: deformVertex('noise', [0.25, 0.5, 0.75], [0, 1, 0], { strength: 0.3, frequency: 2, seed: 7 }),
    }))

    assert.deepEqual(twist.position, expectedTwist.position)
    assert.deepEqual(twist.normal, expectedTwist.normal)
    assert.deepEqual(noise.position, expectedNoise.position)
    assert.deepEqual(noise.normal, expectedNoise.normal)
})

test('stateful-signals.js select and StatefulSignalStore survive Array.from, Array.prototype slot, Map.prototype, and Object.prototype.get pollution', () => {
    const store = new StatefulSignalStore(1 / 60)
    const savedFrom = Array.from
    try {
        Array.from = () => { throw new Error('Array.from poisoned') }
        withDescriptors(Array.prototype, {
            0: { set() { throw new Error('Array slot 0 setter poisoned') } },
            [Symbol.iterator]() { throw new Error('Array iterator poisoned') },
        }, () => withDescriptors(Map.prototype, {
            [Symbol.iterator]() { throw new Error('Map iterator poisoned') },
            forEach() { throw new Error('Map.prototype.forEach poisoned') },
        }, () => withObjectProtoGet(() => {
            store.step([
                { _id: 'pick', op: 'select', values: [10, 20, 30], index: 1 },
            ])
            assert.equal(store.get('pick'), 20)
            const restore = store.keep()
            store.step([
                { _id: 'pick', op: 'select', values: [10, 20, 30], index: 2 },
            ])
            assert.equal(store.get('pick'), 30)
            restore()
            assert.equal(store.get('pick'), 20)
        })))
    } finally {
        Array.from = savedFrom
    }
})

test('fog.js FogNode survives Array.prototype.includes pollution and bounds hostile vector lengths', () => {
    const node = withDescriptors(Array.prototype, {
        includes() { throw new Error('Array.prototype.includes poisoned') },
    }, () => new FogNode({
        mode: 'exp2',
        distance: 'planeAbs',
        color: [0.1, 0.2, 0.3],
    }))
    assert.equal(node.mode, 'exp2')
    assert.equal(node.distance, 'planeAbs')
    assert.deepEqual(node.color, [0.1, 0.2, 0.3])

    const hostile = new Proxy([], {
        get(target, prop, receiver) {
            if (prop === 'length') return Infinity
            if (prop === '0') throw new Error('probed index 0')
            return Reflect.get(target, prop, receiver)
        },
        getOwnPropertyDescriptor(target, prop) {
            if (prop === '0') throw new Error('probed index 0')
            return Reflect.getOwnPropertyDescriptor(target, prop)
        },
    })
    const fallbackNode = new FogNode({ color: hostile })
    assert.deepEqual(fallbackNode.color, [0, 0, 0])
    assert.equal(computeFogDistance(hostile), 0)
    assert.deepEqual(applyFogLinear(hostile, [1, 1, 1], 0.5), [0.5, 0.5, 0.5])
})

test('gi.js GiNode and countGlowing survive Array.prototype includes/reverse/iterator pollution', () => {
    const ir = {
        nodes: [
            { type: 'iterate', count: 2, binder: 'outer', children: [1] },
            { type: 'iterate', count: 3, binder: 'inner', children: [2] },
            { type: 'mesh', meshType: 'box', material: 'emissive' },
        ],
        materials: {
            emissive: {
                emission: { type: 'SceneSignal', op: 'binder', args: ['inner', 'index'] },
            },
        },
    }

    const { node, glowing } = withDescriptors(Array.prototype, {
        includes() { throw new Error('Array.prototype.includes poisoned') },
        reverse() { throw new Error('Array.prototype.reverse poisoned') },
        [Symbol.iterator]() { throw new Error('Array iterator poisoned') },
    }, () => ({
        node: new GiNode({ mode: 'world', intensity: 1.5, radius: 12 }),
        glowing: countGlowing(ir, () => true),
    }))

    assert.equal(node.mode, 'world')
    assert.equal(node.intensity, 1.5)
    assert.equal(node.radius, 12)
    // inner.index is 0, 1, 2 across 2 outer copies -> 4 glowing copies
    assert.equal(glowing, 4)
})
