import assert from 'node:assert/strict'
import test from 'node:test'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'

const ALL_FLAGS = {
    meshes: true,
    volumes: true,
    environment: true,
    ssao: true,
    reflections: true
}

const EXPECTED_IDS = [
    'scene_mesh_gbuf',
    'scene_volume_gbuf',
    'scene_present',
    'scene_tonemap_present',
    'scene_ssao',
    'scene_ssr'
]

function makeRenderer(shaderLang = 'glsl', existing = []) {
    const renderer = new SceneRenderer({ compileProgram() {} })
    renderer._shaderLang = shaderLang
    renderer._basePrograms = new Set(existing)
    return renderer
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

test('_baseSpecs preserves all six required base shader families when Map.prototype.set is a no-op (glsl)', () => {
    const config = new GBufferConfig(4, 4)
    const baseline = makeRenderer('glsl')._baseSpecs(config, ALL_FLAGS)
    assert.deepEqual([...baseline.keys()], EXPECTED_IDS)

    const renderer = makeRenderer('glsl')
    const specs = withMutatedMapSet(function () { return this }, () => renderer._baseSpecs(config, ALL_FLAGS))

    assert.deepEqual([...specs.keys()], EXPECTED_IDS)
    for (const id of EXPECTED_IDS) {
        assert.deepEqual(specs.get(id), baseline.get(id))
    }
    assert.equal(typeof specs.get('scene_mesh_gbuf').vertex, 'string')
    assert.equal(typeof specs.get('scene_mesh_gbuf').fragment, 'string')
    assert.equal(typeof specs.get('scene_volume_gbuf').vertex, 'string')
    assert.equal(typeof specs.get('scene_volume_gbuf').fragment, 'string')
    for (const id of ['scene_present', 'scene_tonemap_present', 'scene_ssao', 'scene_ssr']) {
        assert.equal(typeof specs.get(id).fragment, 'string')
        assert.equal(specs.get(id).perBindingUniforms, true)
    }
})

test('_baseSpecs preserves all six required base shader families when Map.prototype.set throws (wgsl)', () => {
    const config = new GBufferConfig(4, 4)
    const baseline = makeRenderer('wgsl')._baseSpecs(config, ALL_FLAGS)
    assert.deepEqual([...baseline.keys()], EXPECTED_IDS)

    const renderer = makeRenderer('wgsl')
    const specs = withMutatedMapSet(() => {
        throw new Error('Map.prototype.set mutated')
    }, () => renderer._baseSpecs(config, ALL_FLAGS))

    assert.deepEqual([...specs.keys()], EXPECTED_IDS)
    for (const id of EXPECTED_IDS) {
        assert.deepEqual(specs.get(id), baseline.get(id))
    }
    assert.equal(typeof specs.get('scene_mesh_gbuf').vertexWGSL, 'string')
    assert.equal(specs.get('scene_mesh_gbuf').perBindingUniforms, true)
    assert.equal(typeof specs.get('scene_volume_gbuf').vertexWGSL, 'string')
    assert.equal(specs.get('scene_volume_gbuf').perBindingUniforms, true)
})

test('_baseSpecs skips already-compiled base programs and honors disabled flags when Map.prototype.set is mutated', () => {
    const config = new GBufferConfig(4, 4)

    const partial = makeRenderer('glsl', ['scene_mesh_gbuf', 'scene_present', 'scene_ssao'])
    const partialSpecs = withMutatedMapSet(function () { return this }, () => partial._baseSpecs(config, ALL_FLAGS))
    assert.deepEqual([...partialSpecs.keys()], [
        'scene_volume_gbuf',
        'scene_tonemap_present',
        'scene_ssr'
    ])

    const complete = makeRenderer('glsl', EXPECTED_IDS)
    const emptySpecs = withMutatedMapSet(() => {
        throw new Error('Map.prototype.set mutated')
    }, () => complete._baseSpecs(config, ALL_FLAGS))
    assert.deepEqual([...emptySpecs.keys()], [])

    const minimal = makeRenderer('glsl')
    const minimalSpecs = withMutatedMapSet(function () { return this }, () => minimal._baseSpecs(config, {
        meshes: false,
        volumes: false,
        environment: false,
        ssao: false,
        reflections: false
    }))
    assert.deepEqual([...minimalSpecs.keys()], ['scene_tonemap_present'])
})
