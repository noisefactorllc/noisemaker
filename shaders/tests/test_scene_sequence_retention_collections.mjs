import assert from 'node:assert/strict'
import test from 'node:test'

import { compile } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { SceneTree } from '../src/scene/tree.js'

async function withPoisonedSequenceProtos(fn, { includeWeakMap = true, includeSetClear = true } = {}) {
    const targets = [
        { proto: Set.prototype, key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { proto: Set.prototype, key: 'add', label: 'Set.add' },
        { proto: Set.prototype, key: 'has', label: 'Set.has' },
        { proto: Set.prototype, key: 'delete', label: 'Set.delete' },
        { proto: Set.prototype, key: 'values', label: 'Set.values' },
        { proto: Set.prototype, key: 'forEach', label: 'Set.forEach' },
        { proto: WeakSet.prototype, key: 'add', label: 'WeakSet.add' },
        { proto: WeakSet.prototype, key: 'has', label: 'WeakSet.has' },
    ]
    if (includeSetClear) {
        targets.push({ proto: Set.prototype, key: 'clear', label: 'Set.clear' })
    }
    if (includeWeakMap) {
        targets.push(
            { proto: WeakMap.prototype, key: 'get', label: 'WeakMap.get' },
            { proto: WeakMap.prototype, key: 'set', label: 'WeakMap.set' }
        )
    }
    const saved = []
    for (let i = 0; i < targets.length; i++) {
        const entry = targets[i]
        const prev = Object.getOwnPropertyDescriptor(entry.proto, entry.key)
        saved[saved.length] = { proto: entry.proto, key: entry.key, prev }
        if (entry.getter) {
            Object.defineProperty(entry.proto, entry.key, {
                __proto__: null,
                configurable: true,
                get() {
                    throw new Error(`unexpected prototype getter: ${entry.label}`)
                },
            })
        } else {
            Object.defineProperty(entry.proto, entry.key, {
                __proto__: null,
                configurable: true,
                writable: true,
                value() {
                    throw new Error(`unexpected prototype call: ${entry.label}`)
                },
            })
        }
    }
    try {
        return await fn()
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

function makeMockBackend({ withMoveTexture = false } = {}) {
    const textures = new Map()
    const programs = new Map()
    const destroyedTextures = []
    const movedTextures = []
    let textureGetCalls = 0

    const textureTable = {
        get(id) {
            textureGetCalls++
            return Map.prototype.get.call(textures, id)
        },
        set(id, value) {
            return Map.prototype.set.call(textures, id, value)
        },
        has(id) {
            return Map.prototype.has.call(textures, id)
        },
        delete(id) {
            return Map.prototype.delete.call(textures, id)
        },
    }

    const backend = {
        textures: textureTable,
        programs,
        capabilities: { maxTextureSize: 4096 },
        destroyedTextures,
        movedTextures,
        getTextureGetCalls: () => textureGetCalls,
        createTexture(id, spec) {
            textureTable.set(id, {
                handle: id,
                width: spec?.width ?? 32,
                height: spec?.height ?? 32,
                format: spec?.format ?? 'rgba16f',
            })
        },
        createCubeTexture(id, spec) {
            textureTable.set(id, {
                handle: id,
                size: spec?.size ?? 1,
                format: spec?.format ?? 'rgba8',
            })
        },
        destroyTexture(id) {
            if (textureTable.has(id)) {
                destroyedTextures.push(id)
                textureTable.delete(id)
            }
        },
        uploadTextureData() {},
        uploadDataTexture() {},
        uploadMeshData() {},
        clearTexture() {},
        copyTexture() {},
        generateSceneSpecularMipmaps() {},
        async compileProgram(id, spec) {
            const program = { id, spec }
            programs.set(id, program)
            return program
        },
        destroyProgram(id) {
            programs.delete(id)
        },
        beginFrame() {},
        endFrame() {},
        executePass() {},
        executePasses() {},
    }

    if (withMoveTexture) {
        backend.moveTexture = function (fromId, toId) {
            const existing = textureTable.get(fromId)
            if (!existing) return false
            textureTable.delete(fromId)
            textureTable.set(toId, existing)
            movedTextures.push([fromId, toId])
            return true
        }
    }

    backend.createTexture('scene_color', { width: 32, height: 32, format: 'rgba16f' })
    return backend
}

function makeSceneTree(dsl) {
    const tree = SceneTree.fromIR(compileScene(compile(dsl)))
    tree.updateWorldMatrices()
    tree.loopBoxes = () => null
    return tree
}

test('SceneRenderer retains GI sequence ownership across member trees and releases on unrelated tree under poisoned Set/WeakSet/WeakMap prototypes', async () => {
    const backend = makeMockBackend()
    const renderer = new SceneRenderer(backend, null)
    await renderer.initialize(32, 32, true)

    const giTree = makeSceneTree('search synth\nscene(gi(mode: "screen"), light(type: "directional", dir: [0, -1, 0])).write(o0)\nrender(o0)')
    const plainTree = makeSceneTree('search synth\nscene().write(o0)\nrender(o0)')
    const unrelatedTree = makeSceneTree('search synth\nscene().write(o0)\nrender(o0)')

    const staged = await withPoisonedSequenceProtos(() =>
        renderer.prepareSequence([
            { tree: giTree, bindings: [] },
            { tree: plainTree, bindings: [] },
        ], false)
    )
    staged.install()
    const retainedGi = renderer._gi
    assert.ok(retainedGi)

    await withPoisonedSequenceProtos(async () => {
        await renderer.render(giTree, { elapsed: 0 }, 'scene_color')
        assert.equal(renderer._gi, retainedGi)
        assert.ok(renderer._giSequenceTrees !== null)

        await renderer.render(plainTree, { elapsed: 0.1 }, 'scene_color')
        assert.equal(renderer._gi, retainedGi, 'member plain tree must retain sequence GI')
        assert.ok(renderer._giSequenceTrees !== null)

        await renderer.render(unrelatedTree, { elapsed: 0.2 }, 'scene_color')
        assert.equal(renderer._giSequenceTrees, null, 'unrelated tree must clear GI sequence membership')
        assert.equal(renderer._gi, null, 'unrelated tree without GI must release GI')
    }, { includeSetClear: false })

    renderer.dispose()
})

test('SceneRenderer retains shadow sequence and alternate depth swap across mixed member trees and releases on unrelated tree under poisoned Set/WeakSet/WeakMap prototypes', async () => {
    const backend = makeMockBackend({ withMoveTexture: true })
    const renderer = new SceneRenderer(backend, null)
    await renderer.initialize(32, 32, true)

    const shadowTree = makeSceneTree('search synth\nscene(light(type: "directional", dir: [0, -1, 0], shadow: true), mesh("box")).write(o0)\nrender(o0)')
    const plainTree = makeSceneTree('search synth\nscene(mesh("box")).write(o0)\nrender(o0)')
    const unrelatedTree = makeSceneTree('search synth\nscene(mesh("sphere")).write(o0)\nrender(o0)')

    const staged = await withPoisonedSequenceProtos(() =>
        renderer.prepareSequence([
            { tree: shadowTree, bindings: [] },
            { tree: plainTree, bindings: [] },
        ], false)
    )
    staged.install()
    const retainedShadows = renderer._shadows
    assert.ok(retainedShadows)

    await withPoisonedSequenceProtos(async () => {
        await renderer.render(shadowTree, { elapsed: 0 }, 'scene_color')
        assert.equal(renderer._shadows, retainedShadows)
        assert.ok(renderer._shadowSequenceTrees !== null)

        await renderer.render(plainTree, { elapsed: 0.1 }, 'scene_color')
        assert.equal(renderer._shadows, retainedShadows, 'member plain tree must retain sequence shadows')
        assert.ok(renderer._shadowSequenceTrees !== null)

        await renderer.render(shadowTree, { elapsed: 0.2 }, 'scene_color')
        assert.equal(renderer._shadows, retainedShadows)
        assert.ok(backend.movedTextures.length > 0, 'mixed sequence must swap alternate depths via moveTexture')

        await renderer.render(unrelatedTree, { elapsed: 0.3 }, 'scene_color')
        assert.equal(renderer._shadowSequenceTrees, null, 'unrelated tree must clear shadow sequence membership')
        assert.equal(renderer._shadows, null, 'unrelated tree without shadows must release shadows')
    }, { includeWeakMap: false, includeSetClear: false })

    renderer.dispose()
})

test('SceneRenderer retains filtered environment across sequence members, preserves single-scene lifetime and caller-owned surface lookup, and releases on unrelated tree under poisoned Set/WeakSet/WeakMap prototypes', async () => {
    const backend = makeMockBackend()
    backend.createTexture('env_surface_tex', { width: 16, height: 16, format: 'rgba16f' })

    let surfaceGetCalls = 0
    const surfaceEntries = [['o0', { read: 'env_surface_tex' }]]
    const pipeline = {
        surfaces: {
            get(name) {
                surfaceGetCalls++
                return name === 'o0' ? { read: 'env_surface_tex' } : undefined
            },
            [Symbol.iterator]() {
                return surfaceEntries[Symbol.iterator]()
            },
        },
    }

    const renderer = new SceneRenderer(backend, pipeline)
    await renderer.initialize(32, 32, true)

    const envTree = makeSceneTree('search synth\nscene(environment(o0)).write(o1)\nrender(o1)')
    const plainTree = makeSceneTree('search synth\nscene().write(o1)\nrender(o1)')
    const unrelatedTree = makeSceneTree('search synth\nscene().write(o1)\nrender(o1)')

    const staged = await withPoisonedSequenceProtos(() =>
        renderer.prepareSequence([
            { tree: envTree, bindings: [] },
            { tree: plainTree, bindings: [] },
        ], false)
    )
    staged.install()

    await withPoisonedSequenceProtos(async () => {
        await renderer.render(envTree, { elapsed: 0 }, 'scene_color')
        assert.equal(renderer._filteredEnvWidth, 16)
        assert.ok(renderer._filteredEnvSequenceTokens !== null)

        await renderer.render(plainTree, { elapsed: 0.1 }, 'scene_color')
        assert.equal(renderer._filteredEnvWidth, 16, 'member plain tree must retain filtered environment')
        assert.ok(renderer._filteredEnvSequenceTokens !== null)

        await renderer.render(plainTree, { elapsed: 0.2 }, 'scene_color')
        assert.equal(renderer._filteredEnvWidth, 16, 'repeated member plain tree must keep filtered environment')

        await renderer.render(unrelatedTree, { elapsed: 0.3 }, 'scene_color')
        assert.equal(renderer._filteredEnvSequenceTokens, null, 'unrelated tree must clear environment sequence tokens')
        assert.equal(renderer._filteredEnvWidth, 0, 'unrelated tree must release filtered environment')
    })

    // Single-scene prepare clears sequence retention and enforces single-scene lifetime.
    const solo = await withPoisonedSequenceProtos(() => renderer.prepare(envTree, [], false))
    solo.install()
    assert.equal(renderer._filteredEnvSequenceTokens, null)

    await withPoisonedSequenceProtos(async () => {
        await renderer.render(envTree, { elapsed: 0.4 }, 'scene_color')
        assert.equal(renderer._filteredEnvWidth, 16)
        await renderer.render(plainTree, { elapsed: 0.5 }, 'scene_color')
        assert.equal(renderer._filteredEnvWidth, 16, 'first single-scene fallback keeps env for one transition')
        await renderer.render(plainTree, { elapsed: 0.6 }, 'scene_color')
        assert.equal(renderer._filteredEnvWidth, 0, 'second single-scene no-env render releases filtered env')
    })

    assert.ok(surfaceGetCalls > 0, 'caller-owned pipeline.surfaces.get must be preserved')
    assert.ok(backend.getTextureGetCalls() > 0, 'caller-owned backend.textures.get must be preserved')

    renderer.dispose()
})
