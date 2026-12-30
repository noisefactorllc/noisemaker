import assert from 'node:assert/strict'
import test from 'node:test'

import { GpuMemoryBudget, measurePipelineBytes } from '../src/runtime/gpu-memory-budget.js'
import { GiLightingPrograms, OwnPrograms } from '../src/rendering/own-programs.js'
import { ShadowRenderer } from '../src/rendering/shadow-renderer.js'
import { Backend } from '../src/runtime/backend.js'

function withPoisonedCollectionProtos(fn) {
    const targets = [
        { proto: Map.prototype, key: Symbol.iterator, label: 'Map[Symbol.iterator]' },
        { proto: Map.prototype, key: 'get', label: 'Map.get' },
        { proto: Map.prototype, key: 'set', label: 'Map.set' },
        { proto: Map.prototype, key: 'has', label: 'Map.has' },
        { proto: Map.prototype, key: 'delete', label: 'Map.delete' },
        { proto: Map.prototype, key: 'clear', label: 'Map.clear' },
        { proto: Map.prototype, key: 'keys', label: 'Map.keys' },
        { proto: Map.prototype, key: 'values', label: 'Map.values' },
        { proto: Map.prototype, key: 'entries', label: 'Map.entries' },
        { proto: Set.prototype, key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { proto: Set.prototype, key: 'add', label: 'Set.add' },
        { proto: Set.prototype, key: 'has', label: 'Set.has' },
        { proto: Set.prototype, key: 'delete', label: 'Set.delete' },
        { proto: Set.prototype, key: 'values', label: 'Set.values' },
        { proto: WeakMap.prototype, key: 'get', label: 'WeakMap.get' },
        { proto: WeakMap.prototype, key: 'set', label: 'WeakMap.set' },
        { proto: Array.prototype, key: Symbol.iterator, label: 'Array[Symbol.iterator]' },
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

test('gpu-memory-budget.js GpuMemoryBudget and measurePipelineBytes survive Map/Set prototype pollution', () => {
    const budget = new GpuMemoryBudget({ limitBytes: 1024 * 1024 })
    const releaseSet = new Set(['texA'])
    const releaseB = new Set(['texB'])
    const pipeline = {
        backend: {
            textures: new Map([
                ['texA', { width: 4, height: 4, format: 'rgba8', handle: { id: 1 } }],
            ]),
        },
    }

    const result = withPoisonedCollectionProtos(() => {
        budget.reserve({ id: 'texA', category: 'object', bytes: 64 })
        assert.equal(budget.has('texA'), true)
        assert.equal(budget.get('texA').bytes, 64)
        budget.transaction(
            [{ id: 'texB', category: 'object', bytes: 128 }],
            { releaseIds: releaseSet, allocate: () => ({ ok: true }) },
        )
        const snap = measurePipelineBytes(pipeline, { objectTextureIds: releaseSet })
        budget.releaseMany(releaseB)
        return { liveCount: budget.liveCount, totalBytes: snap.totalBytes }
    })

    assert.equal(result.liveCount, 0)
    assert.equal(result.totalBytes, 64)
})

test('own-programs.js OwnPrograms and GiLightingPrograms survive Map/Set/WeakMap prototype pollution', () => {
    const progMap = new Map()
    const mapGet = Map.prototype.get
    const mapSet = Map.prototype.set
    const mapDelete = Map.prototype.delete
    const mapHas = Map.prototype.has
    const mapForEach = Map.prototype.forEach
    const backend = {
        programs: {
            get(k) { return mapGet.call(progMap, k) },
            set(k, v) { return mapSet.call(progMap, k, v) },
            delete(k) { return mapDelete.call(progMap, k) },
        },
        releaseProgram() {},
    }
    const own = new OwnPrograms(backend)
    const gi = new GiLightingPrograms(backend, 'gi_guide', GiLightingPrograms.nextGeneration())
    const released = []

    withPoisonedCollectionProtos(() => {
        const specs = new Map()
        const batch = {
            specs: {
                set(k, v) { return mapSet.call(specs, k, v) },
                has(k) { return mapHas.call(specs, k) },
            },
            accept: [],
        }
        own.plan(batch, 'p0', { fragment: 'void main(){}' }, 1)
        const p0Obj = { name: 'p0' }
        mapSet.call(progMap, 'p0', p0Obj)
        batch.accept[0]()
        assert.equal(own.has('p0', 1), true)
        own.release(id => { released[released.length] = id })

        const giBatch = {
            specs: {
                set(k, v) { return mapSet.call(specs, k, v) },
                has(k) { return mapHas.call(specs, k) },
            },
            accept: [],
        }
        assert.equal(gi.plan(giBatch, 1, false, () => 'void main(){}', []), true)
        mapSet.call(progMap, gi.id, { name: 'gi1' })
        giBatch.accept[0]()
        gi.release(id => { released[released.length] = id })
    })

    assert.equal(released.length, 2)
})

test('shadow-renderer.js ShadowRenderer survives Map/Set/WeakMap prototype pollution', () => {
    const progMap = new Map()
    const mapGet = Map.prototype.get
    const mapSet = Map.prototype.set
    const mapDelete = Map.prototype.delete
    const mapHas = Map.prototype.has
    const mapForEach = Map.prototype.forEach
    const backend = {
        programs: {
            get(k) { return mapGet.call(progMap, k) },
            set(k, v) { return mapSet.call(progMap, k, v) },
            delete(k) { return mapDelete.call(progMap, k) },
        },
        destroyTexture() {},
        releaseProgram() {},
    }
    const renderer = new ShadowRenderer(backend, 'glsl')
    const config = {
        getMeshVertexShader: () => 'v',
        getMeshFragmentShader: () => 'f',
        getInstancedMeshVertexShader: () => 'iv',
        getInstancedMeshFragmentShader: () => 'if',
        getDeferredLightingShader: () => 'dl',
    }
    const released = []

    withPoisonedCollectionProtos(() => {
        const specs = new Map()
        const batch = {
            specs: {
                set(k, v) { return mapSet.call(specs, k, v) },
                has(k) { return mapHas.call(specs, k) },
            },
            accept: [],
        }
        assert.equal(typeof renderer.receiverFor('scene_mesh_gbuf'), 'string')
        renderer.plan(config, { lightCount: 1, meshes: false, copies: false, volumes: false }, batch)
        let stagedId = null
        mapForEach.call(specs, (_v, k) => { stagedId = k })
        assert.equal(typeof stagedId, 'string')
        mapSet.call(progMap, stagedId, { id: stagedId })
        batch.accept[0]()
        assert.equal(renderer.lightingProgram, stagedId)
        renderer.release(id => { released[released.length] = id })
    })

    assert.equal(released.length, 1)
})

test('backend.js Backend.executePasses and _writeByteUniforms survive Set/Array prototype pollution', () => {
    const executed = []
    class ProbeBackend extends Backend {
        executePass(pass) {
            executed[executed.length] = pass.id
        }

        _resolveUniformAlias(name, uniforms) {
            return uniforms[name]
        }
    }
    const backend = new ProbeBackend({})
    const passes = new Set([{ id: 'p0' }, { id: 'p1' }])

    const buf = new ArrayBuffer(16)
    const customViewProto = {
        byteLength: 16,
        setFloat32(offset, value, le) {
            DataView.prototype.setFloat32.call(new DataView(buf), offset, value, le)
        },
    }
    const customView = Object.create(customViewProto)

    withPoisonedCollectionProtos(() => {
        backend.executePasses(passes, {})
        backend._writeByteUniforms(customView, { gain: 2.5 }, [
            { name: 'gain', type: 'float', offset: 0, size: 4 },
        ])
    })

    assert.deepEqual(executed, ['p0', 'p1'])
    assert.equal(new DataView(buf).getFloat32(0, true), 2.5)
})
