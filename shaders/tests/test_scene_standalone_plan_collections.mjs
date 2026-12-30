import assert from 'node:assert/strict'
import test from 'node:test'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'

const MAP_SET = Map.prototype.set

function makeInitializedRenderer(shaderLang = 'glsl') {
    const programs = new Map()
    const backend = {
        programs,
        compileProgram(id, spec) {
            MAP_SET.call(programs, id, spec)
        },
        destroyProgram(id) {
            programs.delete(id)
        }
    }
    const renderer = new SceneRenderer(backend)
    renderer.gbufferConfig = new GBufferConfig(4, 4)
    renderer._shaderLang = shaderLang
    renderer._initialized = true
    renderer._renewPrograms()
    return { renderer, backend }
}

function withMutatedMapSet(replacement, fn) {
    const original = Map.prototype.set
    try {
        Map.prototype.set = replacement
        return fn()
    } finally {
        Map.prototype.set = original
    }
}

test('_planLighting and _planInstances insert specs matching acceptance callbacks under no-op Map.prototype.set (glsl)', () => {
    const { renderer, backend } = makeInitializedRenderer('glsl')
    assert.match(renderer._instancedMeshProgram, /^scene_mesh_instanced_gbuf@\d+$/)

    const batch = { specs: new Map(), accept: [] }
    withMutatedMapSet(function () { return this }, () => {
        renderer._planLighting(batch, 2)
        renderer._planInstances(batch)
    })

    const keys = [...batch.specs.keys()]
    assert.equal(keys.length, 2)
    assert.equal(batch.accept.length, 2)

    const lightingId = keys.find(id => id.startsWith('scene_lighting@'))
    assert.ok(lightingId, 'expected direct lighting program spec')
    assert.equal(batch.specs.has(renderer._instancedMeshProgram), true)

    const lightingSpec = batch.specs.get(lightingId)
    assert.equal(lightingSpec.fragment, renderer.gbufferConfig.getDeferredLightingShader('glsl', 2))
    assert.equal(lightingSpec.perBindingUniforms, true)

    const instanceSpec = batch.specs.get(renderer._instancedMeshProgram)
    assert.deepEqual(instanceSpec, renderer._instancedMeshSpec())
    assert.equal(typeof instanceSpec.vertex, 'string')
    assert.equal(typeof instanceSpec.fragment, 'string')

    for (const [id, spec] of batch.specs) backend.compileProgram(id, spec)
    for (const fn of batch.accept) fn()

    assert.equal(renderer._hasLightingProgram(2), true)
    assert.equal(renderer._instancedMeshProgramCompiled, true)

    const cachedBatch = { specs: new Map(), accept: [] }
    withMutatedMapSet(function () { return this }, () => {
        renderer._planLighting(cachedBatch, 2)
        renderer._planInstances(cachedBatch)
    })
    assert.equal(cachedBatch.specs.size, 0)
    assert.equal(cachedBatch.accept.length, 0)

    const nextCountBatch = { specs: new Map(), accept: [] }
    withMutatedMapSet(function () { return this }, () => {
        renderer._planLighting(nextCountBatch, 3)
    })
    assert.equal(nextCountBatch.specs.size, 1)
    assert.equal(nextCountBatch.accept.length, 1)
    const [nextLightingId] = nextCountBatch.specs.keys()
    assert.match(nextLightingId, /^scene_lighting@\d+$/)
    assert.equal(
        nextCountBatch.specs.get(nextLightingId).fragment,
        renderer.gbufferConfig.getDeferredLightingShader('glsl', 3)
    )
})

test('_planLighting and _planInstances preserve WGSL specs under throwing Map.prototype.set', () => {
    const { renderer } = makeInitializedRenderer('wgsl')
    const batch = { specs: new Map(), accept: [] }

    withMutatedMapSet(() => {
        throw new Error('Map.prototype.set mutated')
    }, () => {
        renderer._planLighting(batch, 2)
        renderer._planInstances(batch)
    })

    const keys = [...batch.specs.keys()]
    assert.equal(keys.length, 2)
    assert.equal(batch.accept.length, 2)

    const lightingId = keys.find(id => id.startsWith('scene_lighting@'))
    assert.ok(lightingId, 'expected WGSL direct lighting program spec')
    assert.equal(
        batch.specs.get(lightingId).fragment,
        renderer.gbufferConfig.getDeferredLightingShader('wgsl', 2)
    )
    assert.equal(batch.specs.get(lightingId).perBindingUniforms, true)

    const instanceSpec = batch.specs.get(renderer._instancedMeshProgram)
    assert.deepEqual(instanceSpec, renderer._instancedMeshSpec())
    assert.equal(typeof instanceSpec.vertexWGSL, 'string')
    assert.equal(typeof instanceSpec.fragment, 'string')
    assert.equal(instanceSpec.perBindingUniforms, true)
})

test('_planLighting replans when backend evicts a cached lighting program while _planInstances stays cached', () => {
    const { renderer, backend } = makeInitializedRenderer('glsl')
    const initialBatch = { specs: new Map(), accept: [] }
    withMutatedMapSet(() => {
        throw new Error('Map.prototype.set mutated')
    }, () => {
        renderer._planLighting(initialBatch, 2)
        renderer._planInstances(initialBatch)
    })

    const [lightingId] = [...initialBatch.specs.keys()].filter(id => id.startsWith('scene_lighting@'))
    for (const [id, spec] of initialBatch.specs) backend.compileProgram(id, spec)
    for (const fn of initialBatch.accept) fn()

    backend.programs.delete(lightingId)
    assert.equal(renderer._hasLightingProgram(2), false)

    const replanBatch = { specs: new Map(), accept: [] }
    withMutatedMapSet(() => {
        throw new Error('Map.prototype.set mutated')
    }, () => {
        renderer._planLighting(replanBatch, 2)
        renderer._planInstances(replanBatch)
    })

    assert.equal(replanBatch.specs.size, 1)
    assert.equal(replanBatch.accept.length, 1)
    const [replannedId] = replanBatch.specs.keys()
    assert.match(replannedId, /^scene_lighting@\d+$/)
    assert.notEqual(replannedId, lightingId)
})

test('_plan caches base shaders only on installation despite an empty Map keys iterator', async () => {
    const { renderer, backend } = makeInitializedRenderer()
    renderer._basePrograms = new Set()
    const tree = { settings: { ssao: 1, reflections: 1 } }
    const plan = () => renderer._plan(tree, [], false, false, [], [])
    const planWithEmptyKeys = () => {
        const original = Map.prototype.keys
        try {
            Map.prototype.keys = () => [][Symbol.iterator]()
            return plan()
        } finally {
            Map.prototype.keys = original
        }
    }
    const expected = ['scene_tonemap_present', 'scene_ssao', 'scene_ssr']
    const discarded = await renderer._stage(planWithEmptyKeys())
    discarded.discard()
    for (const id of expected) {
        assert.equal(renderer._basePrograms.has(id), false)
        assert.equal(backend.programs.has(id), false)
    }
    const retry = planWithEmptyKeys()
    for (const id of expected) assert.ok(retry.specs.has(id))
    const staged = await renderer._stage(retry)
    staged.install()
    const next = plan()
    assert.deepEqual([...next.specs.keys()], [])
    for (const id of expected) {
        assert.ok(renderer._basePrograms.has(id))
        assert.ok(backend.programs.has(id))
    }
})
