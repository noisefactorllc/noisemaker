import assert from 'node:assert/strict'
import test from 'node:test'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { ProgramCamera, programCameraWrites } from '../src/scene/camera-contract.js'
import { ViewContext } from '../src/renderer/view-context.js'
import { getAllEffects, withEffectsMap } from '../src/runtime/registry.js'
import { getStarterOps, withStarterOps } from '../src/lang/validator.js'

function withoutIterator(Type, run) {
    const prior = Object.getOwnPropertyDescriptor(Type.prototype, Symbol.iterator)
    try {
        Object.defineProperty(Type.prototype, Symbol.iterator, {
            ...prior, value() { throw new Error('unexpected ' + Type.name + ' iteration') }
        })
        return run()
    } finally {
        Object.defineProperty(Type.prototype, Symbol.iterator, prior)
    }
}

async function checkGeometryAcceptance(run) {
    const backend = new WebGPUBackend({})
    const program = { pipelineCache: new Map([['original', 1]]) }
    const set = Map.prototype.set
    backend._duringBuild = start => start()
    backend.resolveMRTRenderPipeline = candidate => {
        assert.equal(candidate.pipelineCache.get('original'), 1)
        set.call(candidate.pipelineCache, 'added', 2)
    }
    const accept = await run(() => backend.prepareGeometryTargets('mesh', program, [{ formats: [] }]))
    assert.equal(program.pipelineCache.has('added'), false)
    program.pipelineCache.set('original', 3)
    run(accept)
    assert.deepEqual([...program.pipelineCache], [['original', 3], ['added', 2]])
}

test('geometry pipeline candidates stay separate until acceptance and preserve concurrent entries', () =>
    checkGeometryAcceptance(run => withoutIterator(Map, run)))

for (const [key, replacement] of [
    ['set', function () { return this }],
    ['entries', function* () {}]
]) {
    test(`geometry preparation and acceptance retain pipelines after Map.${key} changes`, () =>
        checkGeometryAcceptance(run => withPatchedProto(Map.prototype, key, replacement, run)))
}

test('entry point analysis still follows helper calls and masks local parameters', () => {
    const backend = new WebGPUBackend({})
    const source = `
        @group(0) @binding(0) var<uniform> visible: f32;
        @group(0) @binding(1) var<uniform> hidden: f32;
        fn read(hidden: f32) -> f32 { return visible + hidden; }
        @compute @workgroup_size(1) fn main() { let x = read(1.0); }
    `
    const bindings = backend.parseShaderBindings(source)
    const selected = withoutIterator(Set, () => backend.parseEntryPointBindings(source, bindings))
    assert.deepEqual([...selected.get('main')], [0])
    for (const [key, replacement] of [
        ['add', function () { return this }],
        ['values', function* () {}]
    ]) {
        const reachable = withPatchedProto(Set.prototype, key, replacement, () =>
            backend.parseEntryPointBindings(source, bindings))
        assert.deepEqual([...reachable.get('main')], [0], key)
    }
})

test('nested uniform paths remain independent for sibling fields and arrays', () => {
    const backend = new WebGPUBackend({})
    const source = `
        struct Pair { pos: vec4f, dir: vec4f }
        struct Container { a: Pair, b: Pair, pairs: array<Pair, 2> }
        @group(0) @binding(0) var<uniform> data: Container;
    `
    const layout = () => backend.getBindingStructLayout({ _wgslSources: [source], _bindingLayoutCache: new Map() }, 'Container')
    const expected = layout()
    assert.ok(expected)
    assert.deepEqual(withoutIterator(Set, layout), expected)
    assert.equal(withoutIterator(Set, () => backend.parseDeclaredUniformBufferSize(source)), 128)
})

test('winding acceptance merges into the live set without mutating the old snapshot', () => {
    const renderer = Object.create(SceneRenderer.prototype)
    const id = 'scene_mesh_gbuf'
    const program = {}
    const ready = new Set(['back'])
    renderer.backend = { prepareGeometryTargets() {}, programs: new Map([[id, program]]) }
    renderer._winding = new WeakMap([[program, ready]])
    const batch = { specs: new Map(), extend: [], accept: [] }
    const desired = new Set(['front'])
    withoutIterator(Set, () => renderer._applyWinding(batch, desired, new Set()))
    ready.add('none')
    withoutIterator(Set, () => batch.accept[0]())
    assert.deepEqual([...ready], ['back', 'none'])
    assert.deepEqual([...renderer._winding.get(program)], ['back', 'none', 'front'])
})

test('canvas rollback restores camera writes without the default set iterator', () => {
    const canvas = Object.create(CanvasRenderer.prototype)
    const camera = canvas._camera = new ProgramCamera()
    canvas._view = new ViewContext(camera)
    canvas._pipeline = { writeViewGlobals() {} }
    programCameraWrites(camera).add('fov')
    const restore = withoutIterator(Set, () => canvas._keepPreparedView({}))
    programCameraWrites(camera).clear()
    withoutIterator(Set, restore)
    assert.ok(programCameraWrites(camera).has('fov'))
})

test('canvas composition snapshots add scoped effects without changing the registry', () => {
    const canvas = Object.create(CanvasRenderer.prototype)
    const store = canvas._createCompositionStore()
    const effect = {}
    store.effects.set('demo.temp', effect)
    const before = getAllEffects()
    const read = () => canvas._withCompositionScope(store, () => getAllEffects().get('demo.temp'))
    assert.equal(withoutIterator(Map, read), effect)
    assert.equal(withoutIterator(Set, read), effect)
    assert.equal(getAllEffects(), before)
    assert.equal(before.has('demo.temp'), false)
})

function withPatchedProto(proto, key, value, run) {
    const prior = Object.getOwnPropertyDescriptor(proto, key)
    Object.defineProperty(proto, key, { ...prior, value })
    try {
        return run()
    } finally {
        Object.defineProperty(proto, key, prior)
    }
}

test('composition validation loads manifest aliases and prefers exact effect IDs after Map changes', async () => {
    const canvas = new CanvasRenderer()
    canvas._manifest = {
        'synth/clouds': { func: 'noise' },
        'synth/flat': { func: 'solid' },
        'synth/solid': {}
    }
    const workspace = {
        format: 'noisefactor-workspace', version: 2, id: 'sample', revision: 0,
        engine: { noisemaker: '2.0.0' }, effects: [], assets: {},
        composition: {
            dsl: 'search synth\nnoise().write(o0)\nsolid().write(o1)\nmissing().write(o2)\nrender(o0)',
            effectIds: []
        }
    }
    for (const key of ['set', 'get', 'has']) {
        const original = Map.prototype[key]
        const loaded = []
        canvas.loadEffects = async ids => { loaded.push(...ids) }
        const diagnostics = await withPatchedProto(Map.prototype, key, function (name, ...args) {
            if (typeof name === 'string' && name.startsWith('synth/')) return key === 'set' ? this : undefined
            return original.call(this, name, ...args)
        }, () => canvas.validateComposition(workspace, { engineVersion: '2.0.0' }))
        assert.deepEqual(loaded, ['synth/clouds', 'synth/solid'], key)
        assert.ok(diagnostics.some(d => d.code === 'compile-error' && d.message.includes('missing')), key)
    }
})

test('canvas composition scope retains global and scoped effects and starterOps under Map.set/entries and Set.values/add replacement', () => {
    const canvas = Object.create(CanvasRenderer.prototype)
    const store = canvas._createCompositionStore()
    const globalEffect = { id: 'global' }
    const scopedEffect = { id: 'scoped' }
    const overrideEffect = { id: 'override' }
    store.effects.set('demo.scoped', scopedEffect)
    store.effects.set('demo.shared', overrideEffect)
    store.starterOps.add('scopedStarter')

    const globalEffects = new Map([
        ['demo.global', globalEffect],
        ['demo.shared', { id: 'baseShared' }]
    ])
    const globalStarters = new Set(['globalStarter'])

    const patches = [
        [Map.prototype, 'set', function () { return this }],
        [Map.prototype, 'entries', function* () {}],
        [Set.prototype, 'values', function* () {}],
        [Set.prototype, 'add', function () { return this }]
    ]

    for (const [proto, key, replacement] of patches) {
        withEffectsMap(globalEffects, () => {
            withStarterOps(globalStarters, () => {
                const inside = withPatchedProto(proto, key, replacement, () =>
                    canvas._withCompositionScope(store, () => {
                        const activeEffects = getAllEffects()
                        const activeStarters = getStarterOps()
                        return {
                            hasGlobalEffect: Map.prototype.get.call(activeEffects, 'demo.global') === globalEffect,
                            hasScopedEffect: Map.prototype.get.call(activeEffects, 'demo.scoped') === scopedEffect,
                            scopedOverridesGlobal: Map.prototype.get.call(activeEffects, 'demo.shared') === overrideEffect,
                            hasGlobalStarter: Set.prototype.has.call(activeStarters, 'globalStarter'),
                            hasScopedStarter: Set.prototype.has.call(activeStarters, 'scopedStarter')
                        }
                    })
                )
                assert.deepEqual(inside, {
                    hasGlobalEffect: true,
                    hasScopedEffect: true,
                    scopedOverridesGlobal: true,
                    hasGlobalStarter: true,
                    hasScopedStarter: true
                }, `failed under ${proto.constructor.name}.prototype.${key}`)

                // Global registries are isolated and restored after scope exit.
                assert.equal(getAllEffects(), globalEffects)
                assert.equal(globalEffects.has('demo.scoped'), false)
                assert.deepEqual(globalEffects.get('demo.shared'), { id: 'baseShared' })
                assert.equal(getStarterOps().has('globalStarter'), true)
                assert.equal(getStarterOps().has('scopedStarter'), false)
            })
        })
    }
})

test('canvas composition scope retains custom iterable effect tables and restores registries on throw', () => {
    const canvas = Object.create(CanvasRenderer.prototype)
    const store = canvas._createCompositionStore()
    const customGlobal = { id: 'custom-global' }
    const scopedEffect = { id: 'custom-scoped' }
    store.effects.set('demo.scoped', scopedEffect)
    store.starterOps.add('scopedStarter')

    const backing = new Map([['demo.custom', customGlobal]])
    const customTable = {
        get: key => backing.get(key),
        set: (key, value) => { backing.set(key, value); return customTable },
        delete: key => backing.delete(key),
        [Symbol.iterator]: () => backing.entries()
    }
    const globalStarters = new Set(['globalStarter'])

    withEffectsMap(customTable, () => {
        withStarterOps(globalStarters, () => {
            const inside = withPatchedProto(Map.prototype, 'set', function () { return this }, () =>
                canvas._withCompositionScope(store, () => ({
                    hasCustomGlobal: getAllEffects().get('demo.custom') === customGlobal,
                    hasScoped: getAllEffects().get('demo.scoped') === scopedEffect,
                    hasGlobalStarter: getStarterOps().has('globalStarter'),
                    hasScopedStarter: getStarterOps().has('scopedStarter')
                }))
            )
            assert.deepEqual(inside, {
                hasCustomGlobal: true,
                hasScoped: true,
                hasGlobalStarter: true,
                hasScopedStarter: true
            })
            assert.equal(getAllEffects(), customTable)
            assert.equal(backing.has('demo.scoped'), false)

            assert.throws(() => canvas._withCompositionScope(store, () => {
                throw new Error('boom')
            }), /boom/)
            assert.equal(getAllEffects(), customTable)
            assert.equal(getStarterOps().has('scopedStarter'), false)
        })
    })
})
