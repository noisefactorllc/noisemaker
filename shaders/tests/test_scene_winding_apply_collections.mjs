import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'

const WEAK_MAP_GET = WeakMap.prototype.get
const SET_HAS = Set.prototype.has
const SET_VALUES = Set.prototype.values

function makeRenderer({ customPrograms = false } = {}) {
    const store = Object.create(null)
    const programs = customPrograms
        ? {
            get(id) {
                return Object.hasOwn(store, id) ? store[id] : undefined
            },
            set(id, value) {
                store[id] = value
            }
        }
        : new Map()
    const backend = {
        programs,
        prepareGeometryTargets() {}
    }
    const renderer = new SceneRenderer(backend)
    renderer._winding = new WeakMap()
    renderer._windingPlans = new WeakMap()
    renderer._instancedMeshProgram = 'scene_mesh_instanced_gbuf@1'
    return { renderer, backend }
}

function makeBatch(id = 'scene_mesh_gbuf', withSpec = true) {
    const specs = new Map()
    const spec = withSpec ? { fragment: '', targets: [] } : null
    if (spec) specs.set(id, spec)
    return { batch: { specs, accept: [], extend: [] }, spec }
}

function withMutations(mutations, fn) {
    const saved = mutations.map(([proto, key]) => [proto, key, proto[key]])
    try {
        for (const [proto, key, replacement] of mutations) {
            proto[key] = replacement
        }
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const [proto, key, orig] = saved[i]
            proto[key] = orig
        }
    }
}

function runRepeatedFrontBack(mutations, { customPrograms = false } = {}) {
    const { renderer, backend } = makeRenderer({ customPrograms })
    const { batch, spec } = makeBatch('scene_mesh_gbuf', true)
    const front = new Set(['front'])
    const back = new Set(['back'])
    const empty = new Set()

    withMutations(mutations, () => {
        renderer._applyWinding(batch, front, empty, null)
        renderer._applyWinding(batch, back, empty, null)
    })

    const compiled = { id: 'scene_mesh_gbuf' }
    backend.programs.set('scene_mesh_gbuf', compiled)
    withMutations(mutations, () => {
        for (const fn of batch.accept) fn()
    })

    const recorded = WEAK_MAP_GET.call(renderer._winding, compiled)
    return {
        cullModes: spec.targets.map(t => t.cullMode),
        acceptCount: batch.accept.length,
        recordedModes: recorded ? [...SET_VALUES.call(recorded)].sort() : null
    }
}

test('_applyWinding preserves front and back targets and single accept when WeakMap or Map methods change', () => {
    const baseline = runRepeatedFrontBack([])
    assert.deepEqual([...baseline.cullModes].sort(), ['back', 'front'])
    assert.equal(baseline.acceptCount, 1)
    assert.deepEqual(baseline.recordedModes, ['back', 'front'])

    const nativeMapBackendCases = [
        [[WeakMap.prototype, 'get', () => undefined]],
        [[WeakMap.prototype, 'set', function () { return this }]],
        [[Map.prototype, 'set', function () { return this }]],
        [
            [WeakMap.prototype, 'get', () => undefined],
            [WeakMap.prototype, 'set', function () { return this }],
            [Map.prototype, 'set', function () { return this }]
        ]
    ]

    for (const mutations of nativeMapBackendCases) {
        const result = runRepeatedFrontBack(mutations)
        assert.deepEqual(result.cullModes, baseline.cullModes)
        assert.equal(result.acceptCount, 1)
        assert.deepEqual(result.recordedModes, ['back', 'front'])
    }

    const mapGetCases = [
        [[Map.prototype, 'get', () => undefined]],
        [
            [WeakMap.prototype, 'get', () => undefined],
            [WeakMap.prototype, 'set', function () { return this }],
            [Map.prototype, 'get', () => undefined],
            [Map.prototype, 'set', function () { return this }]
        ]
    ]

    for (const mutations of mapGetCases) {
        const result = runRepeatedFrontBack(mutations, { customPrograms: true })
        assert.deepEqual(result.cullModes, baseline.cullModes)
        assert.equal(result.acceptCount, 1)
        assert.deepEqual(result.recordedModes, ['back', 'front'])
    }
})

test('_applyWinding preserves targets, repeat merges, and acceptance when Set.has, Set.add, and Set.values change', () => {
    const baseline = runRepeatedFrontBack([])

    const nativeMapBackendCases = [
        [[Set.prototype, 'has', () => false]],
        [[Set.prototype, 'add', function () { return this }]],
        [[Set.prototype, 'values', () => [][Symbol.iterator]()]]
    ]

    for (const mutations of nativeMapBackendCases) {
        const result = runRepeatedFrontBack(mutations)
        assert.deepEqual(result.cullModes, baseline.cullModes)
        assert.equal(result.acceptCount, 1)
        assert.deepEqual(result.recordedModes, ['back', 'front'])
    }

    const combined = runRepeatedFrontBack([
        [Set.prototype, 'has', () => false],
        [Set.prototype, 'add', function () { return this }],
        [Set.prototype, 'values', () => [][Symbol.iterator]()],
        [WeakMap.prototype, 'get', () => undefined],
        [WeakMap.prototype, 'set', function () { return this }],
        [Map.prototype, 'get', () => undefined],
        [Map.prototype, 'set', function () { return this }]
    ], { customPrograms: true })
    assert.deepEqual(combined.cullModes, baseline.cullModes)
    assert.equal(combined.acceptCount, 1)
    assert.deepEqual(combined.recordedModes, ['back', 'front'])
})

test('_applyWinding skips already-ready modes, merges extend updates, and preserves custom backend programs table API', () => {
    const { renderer, backend } = makeRenderer({ customPrograms: true })
    const compiled = { id: 'scene_mesh_gbuf' }
    backend.programs.set('scene_mesh_gbuf', compiled)
    renderer._winding.set(compiled, new Set(['back']))

    const { batch } = makeBatch('scene_mesh_gbuf', false)
    const repeatBack = new Set(['back'])
    const front = new Set(['front'])
    const frontAgain = new Set(['front'])
    const none = new Set(['none'])
    const empty = new Set()

    const allMutations = [
        [Set.prototype, 'has', () => false],
        [Set.prototype, 'add', function () { return this }],
        [Set.prototype, 'values', () => [][Symbol.iterator]()],
        [WeakMap.prototype, 'get', () => undefined],
        [WeakMap.prototype, 'set', function () { return this }],
        [Map.prototype, 'get', () => undefined],
        [Map.prototype, 'set', function () { return this }]
    ]

    withMutations(allMutations, () => {
        renderer._applyWinding(batch, repeatBack, empty, null)
        assert.equal(batch.extend.length, 0)
        assert.equal(batch.accept.length, 0)

        renderer._applyWinding(batch, front, empty, null)
        renderer._applyWinding(batch, frontAgain, empty, null)
        renderer._applyWinding(batch, none, empty, null)
    })

    assert.equal(batch.extend.length, 1)
    assert.equal(batch.accept.length, 1)
    assert.equal(batch.extend[0][0], 'scene_mesh_gbuf')
    assert.equal(batch.extend[0][1], compiled)
    assert.deepEqual(batch.extend[0][2].map(t => t.cullMode).sort(), ['front', 'none'])

    withMutations(allMutations, () => {
        for (const fn of batch.accept) fn()
    })

    const recorded = WEAK_MAP_GET.call(renderer._winding, compiled)
    assert.equal(SET_HAS.call(recorded, 'back'), true)
    assert.equal(SET_HAS.call(recorded, 'front'), true)
    assert.equal(SET_HAS.call(recorded, 'none'), true)

    const noopBatch = makeBatch('scene_mesh_gbuf', false).batch
    withMutations(allMutations, () => {
        renderer._applyWinding(noopBatch, front, empty, null)
        renderer._applyWinding(noopBatch, none, empty, null)
    })
    assert.equal(noopBatch.extend.length, 0)
    assert.equal(noopBatch.accept.length, 0)
})

for (const phase of ['plan', 'accept']) {
    test(`_applyWinding retains compiled mesh extensions after Map.get changes during ${phase}`, () => {
        const { renderer, backend } = makeRenderer()
        const program = { id: 'scene_mesh_gbuf' }
        backend.programs.set(program.id, program)
        renderer._winding.set(program, new Set(['back']))
        const { batch } = makeBatch(program.id, false)
        const mutations = [[Map.prototype, 'get', () => undefined]]
        withMutations(phase === 'plan' ? mutations : [], () => {
            renderer._applyWinding(batch, new Set(['front']), new Set(), null)
        })
        assert.equal(batch.extend.length, 1)
        assert.equal(batch.extend[0][1], program)
        assert.deepEqual(batch.extend[0][2].map(target => target.cullMode), ['front'])
        assert.equal(batch.accept.length, 1)
        withMutations(phase === 'accept' ? mutations : [], batch.accept[0])
        assert.deepEqual([...renderer._winding.get(program)], ['back', 'front'])
    })
}

test('_applyWinding honors program table overrides and rechecks identity at acceptance', () => {
    class Programs extends Map {
        get(id) { return this.current.id === id ? this.current : undefined }
    }
    for (const programs of [new Programs(), new Map()]) {
        if (!(programs instanceof Programs)) programs.get = Programs.prototype.get
        const { renderer, backend } = makeRenderer()
        const program = { id: 'scene_mesh_gbuf' }
        programs.current = program
        backend.programs = programs
        const { batch } = makeBatch(program.id, false)
        withMutations([[Map.prototype, 'get', () => undefined]], () => {
            renderer._applyWinding(batch, new Set(['front']), new Set(), null)
            programs.current = { id: program.id }
            batch.accept[0]()
        })
        assert.equal(batch.extend[0][1], program)
        assert.equal(renderer._winding.has(program), false)
        assert.equal(renderer._winding.has(programs.current), false)
    }
})

test('_applyWinding uses the receiver provided by a wrapped program table', () => {
    const { renderer, backend } = makeRenderer()
    const program = { id: 'scene_mesh_gbuf' }
    backend.programs.set(program.id, program)
    const get = backend.programs.get.bind(backend.programs)
    backend.programs = new Proxy(backend.programs, {
        get(table, key) { return key === 'get' ? get : table[key] }
    })
    const { batch } = makeBatch(program.id, false)
    withMutations([[Map.prototype, 'get', () => undefined]], () => {
        renderer._applyWinding(batch, new Set(['front']), new Set(), null)
        batch.accept[0]()
    })
    assert.equal(batch.extend[0][1], program)
    assert.deepEqual([...renderer._winding.get(program)], ['front'])
})
