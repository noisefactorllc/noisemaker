import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { WorldLight } from '../src/rendering/world-light.js'
import {
    composeWorldMatrix,
    instancedDraws,
    planInstancedBatches,
    readFiniteVec,
    validateSceneInstancingBudget,
} from '../src/rendering/mesh-instancing.js'
import { GpuMemoryBudget, measurePipelineBytes } from '../src/runtime/gpu-memory-budget.js'

const TEST_DIR = fileURLToPath(new URL('.', import.meta.url))

function withArrayPrototypePollution(keys, fn) {
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(Array.prototype, key)]
    }
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const isIndex = typeof key === 'string' && /^\d+$/.test(key)
        Object.defineProperty(Array.prototype, key, isIndex
            ? {
                __proto__: null,
                configurable: true,
                get() { throw new Error(`poisoned Array.prototype[${key}] get`) },
                set() { throw new Error(`poisoned Array.prototype[${key}] set`) },
            }
            : {
                __proto__: null,
                configurable: true,
                writable: true,
                value() { throw new Error(`poisoned Array.prototype.${String(key)}`) },
            })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const key = saved[i][0]
            const desc = saved[i][1]
            if (desc) Object.defineProperty(Array.prototype, key, Object.assign(Object.create(null), desc))
            else delete Array.prototype[key]
        }
    }
}

function pushOwn(list, value) {
    Object.defineProperty(list, list.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function makeWorldLightHarness() {
    const createdTextures = []
    const destroyedTextures = []
    const uploadedTextures = []
    const executedPasses = []
    const backend = {
        programs: new Map(),
        createTexture(id, spec) { pushOwn(createdTextures, { id, spec }) },
        destroyTexture(id) { pushOwn(destroyedTextures, id) },
        uploadDataTexture(id, data, width, height) { pushOwn(uploadedTextures, { id, width, height }) },
        executePass(pass) { pushOwn(executedPasses, pass.id) },
        destroyProgram() {},
    }
    const guide = {
        source: 'guide_src',
        normal: 'guide_nrm',
        means: 'guide_means',
        cubeLight: 'guide_cube_light',
        cubeNormal: 'guide_cube_nrm',
        gathered: 'guide_gathered',
        forward: [0, 0, -1, 0],
        right: [1, 0, 0, 0],
        up: [0, 1, 0, 0],
        origin: [0, 0, 0],
        filterPasses: [
            { id: 'near', program: 'p_near', inputs: { u_giLight: 'x' }, outputs: { color: 'a' } },
            { id: 'wide', program: 'p_wide', inputs: { u_giLight: 'x' }, outputs: { color: 'b' } },
        ],
    }
    const config = {
        getDeferredLightingShader() { return 'void main() {}' },
    }
    return { backend, guide, config, createdTextures, destroyedTextures, uploadedTextures, executedPasses }
}

test('WorldLight constructor, _columnOf, plan, allocate, keeps, trace, and release survive Array.prototype pollution', () => {
    const { backend, guide, config, destroyedTextures, executedPasses } = makeWorldLightHarness()
    const batch = { specs: new Map(), accept: [] }
    const lightingPass = { uniforms: { u_test: [1, 2, 3], u_val: 0.5 } }

    let wl
    withArrayPrototypePollution(['map', 'indexOf', 'push', '0', '1', '2'], () => {
        wl = new WorldLight(backend, 'glsl', guide, true, 1)
    })

    let col0a, col0b, col1
    withArrayPrototypePollution(['map', 'indexOf', 'push', Symbol.iterator, '0', '1', '2'], () => {
        col0a = wl._columnOf('o0')
        col0b = wl._columnOf('o0')
        col1 = wl._columnOf('o1')

        wl.plan(config, 1, false, true, 'mean_prog', batch)
    })
    for (let i = 0; i < batch.accept.length; i++) batch.accept[i]()

    withArrayPrototypePollution(['map', 'indexOf', 'push', Symbol.iterator, '0', '1', '2'], () => {
        wl.allocate(64, 64)
        wl.keeps(lightingPass)
        wl.trace({ surfaces: {} })
    })
    withArrayPrototypePollution(['map', 'indexOf', 'push', '0', '1', '2'], () => {
        wl.release(() => {})
    })
    assert.equal(col0a, 0)
    assert.equal(col0b, 0)
    assert.equal(col1, 1)
    assert.ok(batch.specs.size >= 4)
    assert.ok(executedPasses.length >= 1)
    assert.ok(destroyedTextures.length >= 1)
})

test('mesh-instancing.js loads cleanly when Array.prototype[Symbol.iterator] throws', () => {
    const source = `
        const orig = Array.prototype[Symbol.iterator]
        try {
            Array.prototype[Symbol.iterator] = () => { throw new Error('poisoned iterator') }
            const mod = await import('../src/rendering/mesh-instancing.js?fresh')
            console.log(mod.normalizeCullMode('back'))
        } finally {
            Array.prototype[Symbol.iterator] = orig
        }
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
        cwd: TEST_DIR,
        encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /back/)
})

test('mesh-instancing.js composeWorldMatrix, readFiniteVec, planInstancedBatches, and instancedDraws survive Array.prototype pollution', () => {
    const identity = new Float32Array([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
    ])
    const entry = {
        node: {
            id: 'box-node',
            getWorldMatrix() { return identity },
        },
        handle: { meshId: 'box', vertexCount: 36 },
        material: {
            baseColor: [0.8, 0.5, 0.2],
            uvScale: [1, 1],
            uvOffset: [0, 0],
            metallic: 0.1,
            roughness: 0.5,
            emission: 0,
        },
        instances: [
            {
                position: new Float32Array([1, 2, 3]),
                rotation: [0, 0, 0],
                scale: [1, 1, 1],
                baseColor: new Float32Array([0.4, 0.6, 0.8]),
                scalars: [0.25, 0.5],
            },
            {
                position: [0, 1, 0],
                scale: [-1, 1, 1],
                baseColor: [0.9, 0.2, 0.1],
            },
        ],
    }

    const vecInput = new Float32Array([1, 2, 3])
    const out = new Float32Array(16)
    let vec, plan, draws
    withArrayPrototypePollution(['includes', 'push', 'map', 'filter', Symbol.iterator, '0', '1', '2'], () => {
        vec = readFiniteVec(vecInput, 3, [0, 0, 0], 'position', 'n', [0])
        composeWorldMatrix(out, identity, { position: [1, 2, 3], scale: [2, 2, 2] }, 'n', [0])
        plan = planInstancedBatches([entry], { cullMode: 'back', clipEnabled: false })
        draws = instancedDraws(plan.groups, 'back', false)
    })
    assert.equal(vec[1], 2)
    assert.equal(out[12], 1)
    assert.equal(plan.totalInstances, 2)
    assert.equal(plan.groups.length, 1)
    assert.equal(plan.draws.length, 2)
    assert.equal(draws.length, 2)
})

test('mesh-instancing.js rejects or bounds hostile Proxy array lengths without probing slot 0', () => {
    for (const badLength of [Infinity, 0x100000000, -1, Number.NaN]) {
        const hostile = new Proxy([], {
            get(target, prop, receiver) {
                if (prop === 'length') return badLength
                if (prop === '0') throw new Error('must not probe slot 0 on invalid length')
                return Reflect.get(target, prop, receiver)
            },
        })
        assert.throws(() => validateSceneInstancingBudget({ leaves: hostile }), { code: 'ERR_SCENE_INSTANCE_BUDGET' })
        assert.throws(() => planInstancedBatches(hostile), { code: 'ERR_SCENE_INSTANCE_RECORD' })
        assert.deepEqual(instancedDraws(hostile, 'back', false), [])
    }
})

test('gpu-memory-budget.js loads cleanly when Array.prototype[Symbol.iterator] throws', () => {
    const source = `
        const orig = Array.prototype[Symbol.iterator]
        try {
            Array.prototype[Symbol.iterator] = () => { throw new Error('poisoned iterator') }
            const mod = await import('../src/runtime/gpu-memory-budget.js?fresh')
            const b = new mod.GpuMemoryBudget({ limitBytes: 1024 })
            b.reserve({ id: 'tex0', category: 'target', bytes: 64 })
            console.log(b.liveBytes)
        } finally {
            Array.prototype[Symbol.iterator] = orig
        }
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
        cwd: TEST_DIR,
        encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /64/)
})

test('gpu-memory-budget.js survives Object.prototype descriptor pollution, sparse entry pairs, and collection method overrides', () => {
    const origObjGet = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    const origObjSet = Object.getOwnPropertyDescriptor(Object.prototype, 'set')
    const origMapKeys = Object.getOwnPropertyDescriptor(Map.prototype, 'keys')
    const origMapValues = Object.getOwnPropertyDescriptor(Map.prototype, 'values')
    const origSetValues = Object.getOwnPropertyDescriptor(Set.prototype, 'values')

    try {
        Object.defineProperty(Object.prototype, 'get', { __proto__: null, configurable: true, value() { return 'poison' } })
        Object.defineProperty(Object.prototype, 'set', { __proto__: null, configurable: true, value() {} })
        Map.prototype.keys = () => { throw new Error('poisoned Map.prototype.keys') }
        Map.prototype.values = () => { throw new Error('poisoned Map.prototype.values') }
        Set.prototype.values = () => { throw new Error('poisoned Set.prototype.values') }

        let ids, entryCount, totalBytes, releasedBytes, measured
        withArrayPrototypePollution(['push', Symbol.iterator, '0', '1'], () => {
            const budget = new GpuMemoryBudget({ limitBytes: 4096 })
            budget.reserve([
                { id: 't1', category: 'target', bytes: 256, owner: 'scene' },
                { id: 't2', category: 'object', bytes: 128, owner: 'scene' },
            ])
            ids = budget.ids()
            entryCount = budget.entries().length
            totalBytes = budget.breakdown().totalBytes
            releasedBytes = budget.releaseOwner('scene')

            const fakePipeline = {
                backend: {
                    textures: {
                        entries() {
                            const pairs = [
                                [, { width: 2, height: 2, format: 'rgba8' }],
                                ['live_tex', { width: 2, height: 2, format: 'rgba8' }],
                            ]
                            let idx = 0
                            return {
                                next() {
                                    if (idx >= pairs.length) return { done: true, value: undefined }
                                    return { done: false, value: pairs[idx++] }
                                },
                            }
                        },
                    },
                },
            }
            measured = measurePipelineBytes(fakePipeline)
        })
        assert.equal(ids.length, 2)
        assert.equal(ids[0], 't1')
        assert.equal(ids[1], 't2')
        assert.equal(entryCount, 2)
        assert.equal(totalBytes, 384)
        assert.equal(releasedBytes, 384)
        assert.equal(measured.textures.length, 2)
        assert.equal(measured.textures[0].id, undefined)
        assert.equal(measured.textures[1].id, 'live_tex')
    } finally {
        if (origObjGet) Object.defineProperty(Object.prototype, 'get', Object.assign(Object.create(null), origObjGet))
        else delete Object.prototype.get
        if (origObjSet) Object.defineProperty(Object.prototype, 'set', Object.assign(Object.create(null), origObjSet))
        else delete Object.prototype.set
        if (origMapKeys) Object.defineProperty(Map.prototype, 'keys', origMapKeys)
        if (origMapValues) Object.defineProperty(Map.prototype, 'values', origMapValues)
        if (origSetValues) Object.defineProperty(Set.prototype, 'values', origSetValues)
    }
})
