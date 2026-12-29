import assert from 'node:assert/strict'
import test from 'node:test'

import { createGaussianGL, createGaussianGPU } from '../src/rendering/gaussian-passes.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { GiLightingPrograms, OwnPrograms } from '../src/rendering/own-programs.js'
import { CasterBoxes, ShadowView } from '../src/rendering/shadow-fit.js'
import { ShadowRenderer } from '../src/rendering/shadow-renderer.js'
import { mat4 } from '../src/scene/math.js'

test('own-programs.js handles missing backend.programs on eviction and non-function release callbacks', () => {
    const own = new OwnPrograms(null)
    assert.equal(own.has('p0', 0), false)
    assert.doesNotThrow(() => own.release(null))

    const gi = new GiLightingPrograms({}, 'gi', 1)
    const batch1 = { specs: new Map(), accept: [] }
    gi.plan(batch1, 1, false, () => '', [])
    for (const accept of batch1.accept) accept()
    gi._variants.set(1, { id: 'gi@1', program: {} })

    const batch2 = { specs: new Map(), accept: [] }
    gi.plan(batch2, 2, true, () => '', [])
    assert.doesNotThrow(() => {
        for (const accept of batch2.accept) accept()
    })
    assert.doesNotThrow(() => gi.release(null))
})

test('shadow preparation ignores inherited light slots and clears stale maps for absent lights', () => {
    const renderer = new ShadowRenderer({}, 'glsl')
    const sun = { lightType: 'directional', shadow: true, intensity: 1, direction: [0, -1, 0] }
    const volumes = [{ getWorldMatrix: () => mat4.create() }]
    for (const lights of [Object.setPrototypeOf(Array(1), [sun]), null, undefined]) {
        renderer.prepare([sun], [], volumes, {})
        assert.equal(renderer.count, 1)
        renderer.prepare(lights, [], volumes, {})
        assert.equal(renderer.count, 0)
    }
})

test('shadow-fit.js guards non-array/sparse node lists and skips non-finite casters without poisoning ShadowView', () => {
    const boxes = new CasterBoxes()
    assert.doesNotThrow(() => boxes.collect(null, undefined, () => null))
    assert.equal(boxes.count, 0)

    const goodNode = {
        id: 'good_box',
        meshType: 'box',
        getWorldMatrix: () => mat4.create()
    }
    const nanNode = {
        id: 'nan_box',
        meshType: 'box',
        getWorldMatrix: () => {
            const m = mat4.create()
            m[12] = Number.NaN
            return m
        }
    }

    Array.prototype[0] = goodNode
    try {
        const sparseMeshes = new Array(1)
        const sparseVols = new Array(1)
        boxes.collect(sparseMeshes, sparseVols, () => ({ middle: [0, 0, 0], half: [1, 1, 1] }))
        assert.equal(boxes.count, 0)
    } finally {
        delete Array.prototype[0]
    }

    const sphereA = { id: 'a', meshType: 'sphere', getWorldMatrix: () => mat4.create() }
    const sphereB = {
        id: 'b',
        meshType: 'sphere',
        getWorldMatrix: () => {
            const m = mat4.create()
            m[13] = 2
            return m
        }
    }
    boxes.collect([nanNode, sphereA, sphereB], [], () => ({ middle: [0, 0, 0], half: [0.5, 0.5, 0.5] }))
    assert.equal(boxes.count, 2)
    const view = new ShadowView()
    const used = view.fit([0, -1, 0], boxes)
    assert.equal(used, true)
    assert.equal(Number.isFinite(view.half), true)
    assert.equal(Number.isFinite(view.near), true)
    assert.equal(Number.isFinite(view.range), true)
})

test('gaussian-passes.js validates camera.firstRow and always closes WebGPU render pass on error', () => {
    if (typeof globalThis.GPUShaderStage === 'undefined') {
        globalThis.GPUShaderStage = { FRAGMENT: 2 }
    }
    let passEnded = false
    const gpuBackend = {
        device: {
            createShaderModule: () => ({}),
            createBindGroupLayout: () => ({}),
            createPipelineLayout: () => ({}),
            createRenderPipeline: () => ({}),
            createBindGroup: () => { throw new Error('bind group fail') },
            createCommandEncoder: () => ({
                beginRenderPass: () => ({
                    setViewport() {},
                    setPipeline() {},
                    setBindGroup() {},
                    draw() {},
                    end() { passEnded = true }
                }),
                finish: () => ({})
            })
        },
        queue: { writeBuffer() {}, submit() {} }
    }
    const gpuRunner = createGaussianGPU(gpuBackend)
    const tex = { width: 4, height: 4, renderView: {} }
    assert.throws(
        () => gpuRunner.run(draw => draw('project', [tex], [tex], { offset: 0, bytes: new Uint8Array(16) }, {})),
        (err) => err instanceof TypeError && /camera\.firstRow/i.test(err.message)
    )
    assert.throws(
        () => gpuRunner.run(draw => draw('project', [tex], [tex], { firstRow: [0], offset: 0, bytes: new Uint8Array(16) }, {})),
        /bind group fail/
    )
    assert.equal(passEnded, true, 'WebGPU render pass must be ended in finally even when createBindGroup throws')
    gpuRunner.dispose()

    const glBackend = {
        gl: {
            VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3, BLEND: 4, CULL_FACE: 5,
            DEPTH_TEST: 6, SCISSOR_TEST: 7, STENCIL_TEST: 8, RASTERIZER_DISCARD: 9,
            DRAW_FRAMEBUFFER_BINDING: 10, READ_FRAMEBUFFER_BINDING: 11, CURRENT_PROGRAM: 12,
            VERTEX_ARRAY_BINDING: 13, VIEWPORT: 14, COLOR_WRITEMASK: 15, ACTIVE_TEXTURE: 16,
            TEXTURE0: 100, TEXTURE_BINDING_2D: 17, SAMPLER_BINDING: 18,
            createVertexArray: () => ({}), createFramebuffer: () => ({}), createProgram: () => ({}),
            attachShader() {}, linkProgram() {}, getProgramParameter: () => true, getUniformLocation: () => ({}),
            deleteShader() {}, deleteProgram() {}, deleteVertexArray() {}, deleteFramebuffer() {},
            getParameter: (p) => (p === 14 ? [0, 0, 1, 1] : p === 15 ? [true, true, true, true] : null),
            isEnabled: () => false, disable() {}, enable() {}, activeTexture() {}, bindTexture() {},
            bindSampler() {}, colorMask() {}, viewport() {}, bindFramebuffer() {}, useProgram() {}, bindVertexArray() {}
        },
        compileShader: () => ({})
    }
    const glRunner = createGaussianGL(glBackend)
    assert.throws(
        () => glRunner.run(draw => draw('project', [{ width: 4, height: 4, handle: {} }], [{ width: 4, height: 4, handle: {} }], {})),
        (err) => err instanceof TypeError && /camera\.firstRow/i.test(err.message)
    )
    glRunner.dispose()
})

test('mesh-renderer.js guards non-array/sparse meshNodes and prototype-inherited material fields', () => {
    const renderer = new MeshRenderer(null)
    assert.equal(renderer.countInstancedVertices(null), 0)

    const camera = {
        getViewMatrix: () => mat4.create(),
        getProjectionMatrix: () => mat4.create()
    }
    const box = { id: 'box', meshType: 'box', meshParams: {}, materialId: 'm0', getWorldMatrix: () => mat4.create() }

    Object.prototype.baseColor = [0.2, 0.3, 0.4]
    Object.prototype.albedoSurface = 'polluted_surface'
    Object.prototype.pbr = { metallic: 0.9, roughness: 0.1 }
    try {
        const mat = renderer.resolveMaterial(box, { m0: {} })
        assert.deepEqual(mat.baseColor, [1, 1, 1])
        assert.equal(mat.albedoSurface, null)
        assert.equal(mat.metallic, 0)
        assert.equal(mat.roughness, 1)

        const passes = renderer.buildMeshPasses([box], { m0: {} }, camera, 64, 64)
        assert.equal(passes.length, 1)
        assert.deepEqual(passes[0].uniforms.u_baseColor, [1, 1, 1, 1])
        assert.equal(passes[0].uniforms.u_hasAlbedoTexture, 0)
        assert.equal(passes[0].uniforms.u_metallic, 0)
        assert.equal(passes[0].uniforms.u_roughness, 1)
    } finally {
        delete Object.prototype.baseColor
        delete Object.prototype.albedoSurface
        delete Object.prototype.pbr
    }

    Array.prototype[0] = box
    try {
        const sparse = new Array(1)
        assert.equal(renderer.countInstancedVertices(sparse), 0)
        const passes = renderer.buildMeshPasses(sparse, {}, camera, 64, 64)
        assert.equal(passes.length, 0)
    } finally {
        delete Array.prototype[0]
    }
})
