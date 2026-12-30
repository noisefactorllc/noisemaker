import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { withEffectsMap } from '../src/runtime/registry.js'
import { withStarterOps } from '../src/lang/validator.js'

const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const SET_HAS = Set.prototype.has

function withPatchedProto(proto, key, value, run) {
    const prior = Object.getOwnPropertyDescriptor(proto, key)
    Object.defineProperty(proto, key, { ...prior, value })
    try {
        return run()
    } finally {
        Object.defineProperty(proto, key, prior)
    }
}

test('CanvasRenderer.compile retains 2.x scoped effect registry, precedence, isolation, and scoped instances under Map/Set prototype replacement', async () => {
    const dsl = 'search synth\nread(o1).write(o0)\nrender(o0)'
    const globalOnly = { id: 'global-only' }
    const globalShared = { id: 'global-shared' }
    const scopedOnly = { id: 'scoped-only' }
    const scopedOverride = { id: 'scoped-override' }
    const instanceA = { id: 'inst-a' }
    const instanceB = { id: 'inst-b' }

    const patches = [
        [Map.prototype, 'set', function () { return this }],
        [Map.prototype, 'entries', function* () {}],
        [Set.prototype, 'values', function* () {}],
        [Set.prototype, 'add', function () { return this }]
    ]

    for (const [proto, key, replacement] of patches) {
        const canvas = new CanvasRenderer()
        const handle = { id: `scope-${key}` }
        const store = canvas._createCompositionStore()
        store.effects.set('demo.scoped', scopedOnly)
        store.effects.set('demo.shared', scopedOverride)
        store.instances.add(instanceA)
        store.instances.add(instanceB)
        canvas._compositionScopes.set(handle, store)
        canvas._isLifecycleCurrent = () => true

        let installedGraph = null
        canvas._installGraph = async (_dsl, graph) => {
            installedGraph = graph
            return graph
        }

        const globalEffects = new Map([
            ['demo.global', globalOnly],
            ['demo.shared', globalShared]
        ])

        await withEffectsMap(globalEffects, () =>
            withStarterOps(new Set(), async () => {
                await withPatchedProto(proto, key, replacement, () =>
                    canvas.compile(dsl, { scope: handle })
                )
            })
        )

        assert.ok(installedGraph, `expected compiled graph under ${proto.constructor.name}.prototype.${key}`)
        assert.notEqual(installedGraph.effectRegistry, globalEffects)
        assert.notEqual(installedGraph.effectRegistry, store.effects)
        assert.notEqual(installedGraph.scopedInstances, store.instances)

        // Global lookup, scoped lookup, and scoped precedence over global.
        assert.equal(MAP_GET.call(installedGraph.effectRegistry, 'demo.global'), globalOnly)
        assert.equal(MAP_GET.call(installedGraph.effectRegistry, 'demo.scoped'), scopedOnly)
        assert.equal(MAP_GET.call(installedGraph.effectRegistry, 'demo.shared'), scopedOverride)

        // Scoped instance ownership retained.
        assert.equal(SET_HAS.call(installedGraph.scopedInstances, instanceA), true)
        assert.equal(SET_HAS.call(installedGraph.scopedInstances, instanceB), true)
        assert.equal(installedGraph.scopedInstances.size, 2)

        // Global and store isolation: mutating snapshots does not leak back, and global registry is untouched.
        assert.equal(MAP_HAS.call(globalEffects, 'demo.scoped'), false)
        assert.equal(MAP_GET.call(globalEffects, 'demo.shared'), globalShared)
        installedGraph.effectRegistry.set('demo.mutated', { id: 'mutated' })
        installedGraph.scopedInstances.add({ id: 'mutated-inst' })
        assert.equal(globalEffects.has('demo.mutated'), false)
        assert.equal(store.effects.has('demo.mutated'), false)
        assert.equal(store.instances.size, 2)
    }
})

test('CanvasRenderer.compile retains custom iterable effect tables in 2.x scoped graphs under Map.set replacement', async () => {
    const dsl = 'search synth\nread(o1).write(o0)\nrender(o0)'
    const customGlobal = { id: 'custom-global' }
    const scopedOnly = { id: 'scoped-only' }
    const inst = { id: 'inst-1' }

    const canvas = new CanvasRenderer()
    const handle = { id: 'scope-custom' }
    const store = canvas._createCompositionStore()
    store.effects.set('demo.scoped', scopedOnly)
    store.instances.add(inst)
    canvas._compositionScopes.set(handle, store)
    canvas._isLifecycleCurrent = () => true

    let installedGraph = null
    canvas._installGraph = async (_dsl, graph) => {
        installedGraph = graph
        return graph
    }

    const backing = new Map([['demo.custom', customGlobal]])
    const customTable = {
        get: key => backing.get(key),
        set: (key, value) => { backing.set(key, value); return customTable },
        delete: key => backing.delete(key),
        [Symbol.iterator]: () => backing.entries()
    }

    await withEffectsMap(customTable, () =>
        withStarterOps(new Set(), async () => {
            await withPatchedProto(Map.prototype, 'set', function () { return this }, () =>
                canvas.compile(dsl, { scope: handle })
            )
        })
    )

    assert.equal(installedGraph.effectRegistry.get('demo.custom'), customGlobal)
    assert.equal(installedGraph.effectRegistry.get('demo.scoped'), scopedOnly)
    assert.equal(installedGraph.scopedInstances.has(inst), true)
    assert.equal(backing.has('demo.scoped'), false)
})
