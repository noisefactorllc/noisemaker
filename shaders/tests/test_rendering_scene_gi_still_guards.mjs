import assert from 'node:assert/strict'
import test from 'node:test'

import { GiRenderer } from '../src/rendering/gi-renderer.js'
import { compileProgramCamera, compileProgramCameraCall, compileScene } from '../src/rendering/scene-compiler.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { KeptMeans, programReads, StillSurfaces } from '../src/rendering/still-surfaces.js'
import { FOG_DEFAULTS, FOG_MODE_CODE } from '../src/scene/fog.js'

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('still-surfaces.js guards programReads, StillSurfaces._makers, and KeptMeans against arrays, inherited props, and sparse vectors', () => {
    assert.equal(programReads(Object.assign([], { glsl: 'uniform float size;' })), null)
    assert.equal(programReads(Object.create({ glsl: 'uniform float size;' })), null)

    const wgsl = 'struct U { data: vec4f, }\n@group(0) @binding(0) var<uniform> u: U;'
    const inheritedByteLayout = Object.create({ type: 'byte', layout: [{ name: 'size' }] })
    assert.deepEqual([...programReads({ wgsl, uniformLayout: inheritedByteLayout })], ['data'])

    const sparseLayout = new Array(1)
    withArrayPrototypePollution(0, { name: 'size' }, () => {
        assert.equal(programReads({ wgsl, uniformLayout: sparseLayout }), null)
    })

    const badGraphPipeline = {
        width: 64,
        height: 64,
        frameIndex: 0,
        globalUniforms: { resolution: [64, 64], fullResolution: [64, 64], tileOffset: [0, 0], renderScale: 1 },
        graph: {
            programs: {},
            passes: [null, Object.create({ outputs: { color: 'global_o1' } })],
        },
        sceneStartIndex: () => 2,
    }
    assert.equal(new StillSurfaces(badGraphPipeline).version('o1'), 0)

    const still = { version: () => 1, frame: 1 }
    const means = new KeptMeans(still)
    assert.equal(means.due(-1, 'o1', [1, 1], [0, 0], {}), true)
    assert.equal(means.due('toString', 'o1', [1, 1], [0, 0], {}), true)
    assert.equal(Object.hasOwn(means._columns, -1), false)
    assert.equal(Object.hasOwn(means._columns, 'toString'), false)

    assert.equal(means.due(0, 'o1', null, [0, 0], {}), true)
    const sparseScale = [1]
    sparseScale.length = 2
    withArrayPrototypePollution(1, 1, () => {
        for (let f = 1; f <= 5; f++) {
            still.frame = f
            assert.equal(means.due(0, 'o1', sparseScale, [0, 0], {}), true)
        }
    })
})

test('gi-renderer.js validates turn() index/extent and rolls back partial guide and table allocations on error', () => {
    const textures = new Map()
    let failOn = null
    let failUpload = false
    const backend = {
        textures,
        createTexture(id, spec) {
            if (id === failOn) throw new Error(`alloc failed: ${id}`)
            textures.set(id, { ...spec })
        },
        destroyTexture(id) {
            textures.delete(id)
        },
        uploadDataTexture(id) {
            if (failUpload) throw new Error(`upload failed: ${id}`)
            textures.set(id, { data: true })
        },
    }

    const gi = new GiRenderer(backend, 'glsl', 'screen')
    for (const bad of [-1, 6, 1.5, NaN, '0']) {
        assert.throws(() => gi.turn(bad), RangeError)
    }
    gi._up[0] = gi._up[1] = gi._up[2] = 0
    assert.throws(() => gi.turn(0), RangeError)

    gi._size = [32, 32]
    failOn = 'scene_gi_light_a'
    assert.throws(() => gi.allocate(), /alloc failed: scene_gi_light_a/)
    assert.equal(textures.size, 0)
    assert.equal(gi.width, 0)
    assert.equal(gi.height, 0)
    assert.equal(gi._guideShadowed, false)

    failOn = null
    failUpload = true
    assert.throws(() => gi.allocate(), /upload failed: scene_gi_emitters/)
    assert.equal(textures.has('scene_gi_emitter_means'), false)
    assert.equal(gi._hasTables, false)
})

test('scene-compiler.js rejects Array camera calls, inherited cameraStatement, and sparse Chain/args/group.args holes', () => {
    const arrayCameraCall = Object.assign([], { type: 'Call', name: 'camera', args: [], kwargs: {} })
    assert.throws(() => compileProgramCameraCall(arrayCameraCall), SyntaxError)

    const inheritedResult = Object.create({
        cameraStatement: {
            call: {
                type: 'Call',
                name: 'camera',
                args: [],
                kwargs: { fov: { type: 'Number', value: 120 } },
            },
        },
    })
    const cam = compileProgramCamera(inheritedResult)
    assert.equal(cam.source, 'default')
    assert.equal(cam.fields.fov, 60)

    const sparseGroupArgs = new Array(1)
    const sceneWithSparseGroup = {
        plans: [{
            chain: [{
                op: '_scene.scene',
                args: {
                    _ast: {
                        type: 'Call',
                        name: 'scene',
                        kwargs: {},
                        args: [{
                            type: 'Call',
                            name: 'group',
                            kwargs: {},
                            args: sparseGroupArgs,
                        }],
                    },
                },
            }],
        }],
    }
    const pollutedMesh = {
        type: 'Call',
        name: 'mesh',
        args: [{ type: 'String', value: 'box' }],
        kwargs: {},
    }
    withArrayPrototypePollution(0, pollutedMesh, () => {
        const ir = compileScene(sceneWithSparseGroup)
        assert.equal(ir.nodes.length, 1)
        assert.equal(ir.nodes[0].type, 'group')
        assert.deepEqual(ir.nodes[0].children, [])
    })

    const sparseCameraArgs = []
    sparseCameraArgs[1] = { type: 'Number', value: 99 }
    assert.throws(
        () => compileProgramCameraCall({ type: 'Call', name: 'camera', args: sparseCameraArgs, kwargs: {} }),
        /keyword arguments only/
    )

    const sparseChain = [pollutedMesh]
    sparseChain.length = 2
    const sceneWithSparseChain = {
        plans: [{
            chain: [{
                op: '_scene.scene',
                args: {
                    _ast: {
                        type: 'Call',
                        name: 'scene',
                        kwargs: {},
                        args: [{
                            type: 'Chain',
                            chain: sparseChain,
                        }],
                    },
                },
            }],
        }],
    }
    withArrayPrototypePollution(1, { type: 'Call', name: 'bogusLink', args: [], kwargs: {} }, () => {
        const ir = compileScene(sceneWithSparseChain)
        assert.equal(ir.nodes.length, 1)
        assert.equal(ir.nodes[0].meshType, 'box')
    })
})

test('scene-renderer.js rolls back gbufferConfig on resize failure, resets filtered env state on allocation error, and guards checkCubemapBudget/probe/fog', async () => {
    const textures = new Map()
    let failOn = null
    const backend = {
        textures,
        programs: new Map(),
        createTexture(id, spec) {
            if (id === failOn) throw new Error(`alloc failed: ${id}`)
            textures.set(id, { ...spec })
        },
        destroyTexture(id) {
            textures.delete(id)
        },
        createCubeTexture(id, spec) {
            textures.set(id, { ...spec, cube: true })
        },
        copyTexture() {},
        generateSceneSpecularMipmaps() {},
        async compileProgram(id) {
            backend.programs.set(id, { id })
        },
        releaseProgram() {},
        beginFrame() {},
        executePass() {},
        executePasses() {},
        endFrame() {},
        clearTexture() {},
    }

    const sr = new SceneRenderer(backend, null)
    await sr.initialize(64, 48)
    failOn = 'scene_gbuf_depth'
    assert.throws(() => sr.resize(128, 96), /alloc failed: scene_gbuf_depth/)
    assert.equal(sr._width, 64)
    assert.equal(sr._height, 48)
    assert.equal(sr.gbufferConfig.width, 64)
    assert.equal(sr.gbufferConfig.height, 48)
    failOn = null

    assert.throws(() => sr.checkCubemapBudget(null), TypeError)
    assert.throws(() => sr.checkCubemapBudget([]), TypeError)

    const inheritedSettings = Object.create({ reflectionProbe: [0, 1, 0], reflectionProbeSize: 64 })
    assert.equal(sr._prepareReflectionProbe(inheritedSettings), false)
    assert.equal(sr._prepareReflectionProbe(Object.assign([], { reflectionProbe: [0, 1, 0] })), false)

    const fogState = { pass: { uniforms: {} } }
    const inheritedFog = Object.create({
        mode: 'exp',
        distance: 'plane',
        color: [1, 0.5, 0.25],
        near: 5,
        far: 20,
        density: 0.75,
    })
    sr._buildLightingUniforms(fogState, [0, 0, 5], [], [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0, 0, 0, inheritedFog)
    assert.equal(fogState.pass.uniforms.u_fogMode, FOG_MODE_CODE.linear)
    assert.equal(fogState.pass.uniforms.u_fogNear, FOG_DEFAULTS.near)
    assert.equal(fogState.pass.uniforms.u_fogFar, FOG_DEFAULTS.far)
    assert.equal(fogState.pass.uniforms.u_fogDensity, 0)

    const envTexId = 'global_o1'
    textures.set(envTexId, { width: 16, height: 16, format: 'rgba16f' })
    sr.pipeline = { surfaces: new Map([['o1', { read: envTexId }]]) }
    sr._filteredEnvWidth = 8
    sr._filteredEnvHeight = 8
    sr._filteredEnvFormat = 'rgba16f'
    textures.set('scene_environment_filtered', { width: 8, height: 8, format: 'rgba16f' })
    failOn = 'scene_environment_filtered'
    const minimalTree = {
        camera: null,
        lights: [],
        settings: { reflections: 0, ssao: 0 },
        materials: {},
        environment: { surface: 'o1', intensity: 1 },
        fog: null,
        gi: null,
        getMeshNodes: () => [],
        getVolumeNodes: () => [],
    }
    await assert.rejects(() => sr.render(minimalTree, { elapsed: 0 }), /alloc failed: scene_environment_filtered/)
    assert.equal(sr._filteredEnvWidth, 0)
    assert.equal(sr._filteredEnvHeight, 0)
    assert.equal(sr._filteredEnvFormat, null)
    assert.equal(sr._filteredEnvReady, false)
})
