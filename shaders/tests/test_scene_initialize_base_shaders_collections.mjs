import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'

const EXPECTED_BASE_SHADERS = [
    'scene_mesh_gbuf',
    'scene_volume_gbuf',
    'scene_present',
    'scene_tonemap_present',
    'scene_ssao',
    'scene_ssr'
]

function makeStubBackend({ onCompile } = {}) {
    const compiled = []
    const releasedPrograms = []
    const createdTextures = []
    const destroyedTextures = []
    const programs = new Map()
    const backend = {
        programs,
        capabilities: { maxColorBytesPerSample: 32 },
        createTexture(id) {
            createdTextures.push(id)
        },
        destroyTexture(id) {
            destroyedTextures.push(id)
        },
        async compileProgram(id, spec) {
            if (onCompile) await onCompile(id, spec, compiled)
            compiled.push(id)
            programs.set(id, { id, spec })
        },
        releaseProgram(program) {
            releasedPrograms.push(program.id)
        }
    }
    return { backend, compiled, releasedPrograms, createdTextures, destroyedTextures }
}

async function withMutatedMapProp(key, replacement, fn) {
    const original = Map.prototype[key]
    try {
        Map.prototype[key] = replacement
        return await fn()
    } finally {
        Map.prototype[key] = original
    }
}

test('initialize compiles all six base shaders in async order when Map iterator or entries changes', async () => {
    const baseline = makeStubBackend({
        async onCompile() {
            await Promise.resolve()
        }
    })
    const baselineRenderer = new SceneRenderer(baseline.backend)
    await baselineRenderer.initialize(32, 32)
    assert.equal(baselineRenderer._initialized, true)
    assert.deepEqual(baseline.compiled, EXPECTED_BASE_SHADERS)
    assert.deepEqual([...baselineRenderer._basePrograms], EXPECTED_BASE_SHADERS)

    const mutations = [
        [Symbol.iterator, () => [][Symbol.iterator]()],
        [Symbol.iterator, () => { throw new Error('Map iterator mutated') }],
        ['entries', () => [][Symbol.iterator]()]
    ]

    for (const [key, replacement] of mutations) {
        const stub = makeStubBackend({
            async onCompile() {
                await Promise.resolve()
            }
        })
        const renderer = new SceneRenderer(stub.backend)
        await withMutatedMapProp(key, replacement, () => renderer.initialize(32, 32))
        assert.equal(renderer._initialized, true)
        assert.deepEqual(stub.compiled, EXPECTED_BASE_SHADERS)
        assert.deepEqual([...renderer._basePrograms], EXPECTED_BASE_SHADERS)
    }

    const deferred = makeStubBackend()
    const deferredRenderer = new SceneRenderer(deferred.backend)
    await withMutatedMapProp(Symbol.iterator, () => {
        throw new Error('Map iterator mutated')
    }, () => deferredRenderer.initialize(32, 32, { deferPrograms: true }))
    assert.equal(deferredRenderer._initialized, true)
    assert.deepEqual(deferred.compiled, [])
    assert.deepEqual([...deferredRenderer._basePrograms], [])
})

test('initialize preserves failure cleanup when a base shader compile rejects under mutated Map iterator', async () => {
    const stub = makeStubBackend({
        async onCompile(id) {
            await Promise.resolve()
            if (id === 'scene_tonemap_present') {
                throw new Error('compile failed at tonemap')
            }
        }
    })
    const renderer = new SceneRenderer(stub.backend)

    await assert.rejects(
        () => withMutatedMapProp(Symbol.iterator, () => [][Symbol.iterator](), () => renderer.initialize(32, 32)),
        /compile failed at tonemap/
    )

    assert.equal(renderer._initialized, false)
    assert.deepEqual(stub.compiled, ['scene_mesh_gbuf', 'scene_volume_gbuf', 'scene_present'])
    assert.equal(stub.backend.programs.size, 0)
    for (const id of stub.compiled) {
        assert.equal(stub.releasedPrograms.includes(id), true)
    }
    for (const texId of stub.createdTextures) {
        assert.equal(stub.destroyedTextures.includes(texId), true)
    }
})

test('initialize cleans up compiled base shaders and textures when disposed mid-initialization under mutated Map iterator', async () => {
    let renderer
    const stub = makeStubBackend({
        async onCompile(id) {
            await Promise.resolve()
            if (id === 'scene_volume_gbuf') {
                renderer.dispose()
            }
        }
    })
    renderer = new SceneRenderer(stub.backend)

    await withMutatedMapProp(Symbol.iterator, () => [][Symbol.iterator](), () => renderer.initialize(32, 32))

    assert.equal(renderer._initialized, false)
    assert.deepEqual(stub.compiled, EXPECTED_BASE_SHADERS)
    assert.equal(stub.backend.programs.size, 0)
    for (const id of stub.compiled) {
        assert.equal(stub.releasedPrograms.includes(id), true)
    }
    for (const texId of stub.createdTextures) {
        assert.equal(stub.destroyedTextures.includes(texId), true)
    }
})
