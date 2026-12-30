import assert from 'node:assert/strict'
import test from 'node:test'
import { buildForwardMeshShaders } from '../src/rendering/forward-shaders.js'
import { GiLightingPrograms, OwnPrograms } from '../src/rendering/own-programs.js'
import { GaussianRenderer } from '../src/rendering/gaussian-renderer.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { GpuMemoryBudget, computeTextureBytes, computeStagingBufferBytes, measurePipelineBytes } from '../src/runtime/gpu-memory-budget.js'
import { mat4 } from '../src/scene/math.js'

function mockResource(budget = new GpuMemoryBudget()) {
    return {
        kind: 'gaussians',
        disposed: false,
        width: 2,
        height: 2,
        capacity: 4,
        budget,
        localTransform: mat4.create(),
        revision: 1,
        attributes: {
            xyz: { textureId: 'xyz_tex', owned: false },
            scale: { textureId: 'scale_tex', owned: false },
            rotation: { textureId: 'rot_tex', owned: false },
            linearColor: { textureId: 'color_tex', owned: false },
            ids: { textureId: 'ids_tex', owned: false },
        },
        getAttributeTextureId: () => 'ids_tex',
    }
}

function mockBackend(extra = {}) {
    return {
        gl: null,
        device: null,
        textures: new Map(),
        capabilities: { maxTextureSize: 4096 },
        getName: () => 'webgl2',
        createTexture: () => ({}),
        destroyTexture: () => {},
        ...extra,
    }
}

function singleReadCamera() {
    const camera = { near: 0.1, far: 100 }
    for (const name of ['getViewMatrix', 'getProjectionMatrix']) {
        let reads = 0
        Object.defineProperty(camera, name, {
            get() {
                assert.equal(++reads, 1, name)
                return function (aspect) {
                    assert.equal(this, camera)
                    assert.equal(aspect, name === 'getProjectionMatrix' ? 2 : undefined)
                    return mat4.create()
                }
            },
        })
    }
    return camera
}

test('Gaussian scene rendering calls the camera methods it validated', () => {
    const textures = new Map([
        ['scene_gbuf_depth', { width: 64, height: 32 }],
        ['scene_lit_color', { width: 64, height: 32 }],
    ])
    const renderer = new GaussianRenderer(mockBackend({ textures }), mockResource())
    renderer._draw = () => 'drawn'
    assert.equal(renderer.renderScene(singleReadCamera(), 64, 32), 'drawn')
    renderer.dispose()
})

test('mesh rendering calls the camera methods it validated', () => {
    const renderer = new MeshRenderer(null)
    const box = { meshType: 'box', meshParams: {}, getWorldMatrix: () => mat4.create() }
    assert.equal(renderer.buildMeshPasses([box], {}, singleReadCamera(), 64, 32).length, 1)
})

test('GaussianRenderer keeps the shared budget and alignment it validated', () => {
    const budget = new GpuMemoryBudget()
    const resource = mockResource(budget)
    let budgetReads = 0
    Object.defineProperty(resource, 'budget', {
        get() { return ++budgetReads === 1 ? budget : null },
    })
    let alignmentReads = 0
    const limits = {
        get minUniformBufferOffsetAlignment() { return ++alignmentReads === 1 ? 256 : 1 },
    }
    const renderer = new GaussianRenderer(mockBackend({ device: { limits } }), [resource, mockResource(budget)])
    assert.equal(renderer.budget, budget)
    assert.equal(renderer.uniformStride, 256)
    assert.equal(budgetReads, 1)
    assert.equal(alignmentReads, 1)
    renderer.dispose()
    assert.throws(() => new GaussianRenderer(mockBackend(), [mockResource(), mockResource()]), /share a GPU budget/)
})

test('GaussianRenderer constructor validates backend shape and WebGPU uniform alignment capability', () => {
    const res = mockResource()

    for (const badBackend of [
        null,
        undefined,
        'webgl2',
        42,
        [],
        {},
        mockBackend({ textures: null }),
        mockBackend({ textures: {} }),
        mockBackend({ capabilities: null }),
        mockBackend({ getName: 'webgl2' }),
        mockBackend({ destroyTexture: null }),
        mockBackend({ device: {} }),
        mockBackend({ device: { limits: {} } }),
        mockBackend({ device: { limits: { minUniformBufferOffsetAlignment: 0 } } }),
        mockBackend({ device: { limits: { minUniformBufferOffsetAlignment: NaN } } }),
    ]) {
        assert.throws(
            () => new GaussianRenderer(badBackend, res),
            /GaussianRenderer/
        )
    }

    const ok = new GaussianRenderer(mockBackend(), res)
    assert.equal(ok.disposed, false)
    ok.dispose()
})

test('GaussianRenderer.render and renderScene validate disposed state, options, scene camera, dimensions, and matrices', () => {
    const budget = new GpuMemoryBudget()
    const res = mockResource(budget)
    const textures = new Map([
        ['scene_gbuf_depth', { width: 64, height: 64, format: 'r32f' }],
        ['scene_lit_color', { width: 64, height: 64, format: 'rgba16f' }],
    ])
    const backend = mockBackend({ textures })
    const renderer = new GaussianRenderer(backend, res)

    const validCamera = {
        pos: [0, 0, 3],
        target: [0, 0, 0],
        up: [0, 1, 0],
        fov: 60,
        near: 0.1,
        far: 100,
        orthoHeight: 2,
    }

    // render() must reject missing, null, primitive, or array viewport options with a contextual TypeError
    for (const badOptions of [undefined, null, '64x64', 64, []]) {
        assert.throws(
            () => renderer.render(validCamera, badOptions),
            /GaussianRenderer\.render requires a viewport options object/
        )
    }

    // renderScene() must validate camera object, matrix methods, near/far bounds, dimensions, and matrix outputs
    for (const badCam of [
        null,
        undefined,
        {},
        { getViewMatrix: () => mat4.create(), near: 0.1, far: 100 },
        { getProjectionMatrix: () => mat4.create(), near: 0.1, far: 100 },
        { getViewMatrix: () => mat4.create(), getProjectionMatrix: () => mat4.create(), near: NaN, far: 100 },
        { getViewMatrix: () => mat4.create(), getProjectionMatrix: () => mat4.create(), near: 10, far: 10 },
        { getViewMatrix: () => mat4.create(), getProjectionMatrix: () => mat4.create(), near: 10, far: 5 },
    ]) {
        assert.throws(
            () => renderer.renderScene(badCam, 64, 64),
            /GaussianRenderer\.renderScene/
        )
    }

    const okSceneCam = {
        near: 0.1,
        far: 100,
        getViewMatrix: () => mat4.create(),
        getProjectionMatrix: () => mat4.create(),
    }
    for (const near of [0, -1]) {
        assert.throws(() => renderer.renderScene({ ...okSceneCam, near }, 64, 64), /camera\.near/)
    }

    for (const [w, h] of [[0, 64], [64, 0], [-64, 64], [NaN, 64], [64, 1.5]]) {
        assert.throws(
            () => renderer.renderScene(okSceneCam, w, h),
            RangeError
        )
    }

    // Matrix outputs that are non-16-element or contain NaN must be rejected cleanly
    for (const badMatrix of [null, [1, 2, 3], new Float32Array(16).fill(NaN), new BigInt64Array(16)]) {
        assert.throws(
            () => renderer.renderScene({ ...okSceneCam, getViewMatrix: () => badMatrix }, 64, 64),
            /GaussianRenderer\.renderScene/
        )
        assert.throws(
            () => renderer.renderScene({ ...okSceneCam, getProjectionMatrix: () => badMatrix }, 64, 64),
            /GaussianRenderer\.renderScene/
        )
    }

    const overflow = Float64Array.from(mat4.create())
    overflow[0] = 1e40
    for (const method of ['getViewMatrix', 'getProjectionMatrix']) {
        assert.throws(
            () => renderer.renderScene({ ...okSceneCam, [method]: () => overflow }, 64, 64),
            /16-element finite/
        )
    }
    for (const planes of [{ near: 1e-50 }, { far: 1e40 }, { near: 1, far: 1 + Number.EPSILON }]) {
        assert.throws(() => renderer.renderScene({ ...okSceneCam, ...planes }, 64, 64), /camera\.near/)
    }

    // Disposed renderer must fail immediately before reading camera or scene targets
    renderer.dispose()
    assert.throws(
        () => renderer.render(null, null),
        /Cannot render a disposed Gaussian view/
    )
    assert.throws(
        () => renderer.renderScene(null, 0, 0),
        /Cannot render a disposed Gaussian view/
    )
})

test('GAP-778: computeTextureBytes and computeStagingBufferBytes require own properties', () => {
    assert.throws(() => computeTextureBytes(Object.create({ width: 4, height: 4, format: 'rgba8' })), RangeError)
    assert.equal(
        computeTextureBytes(Object.assign(Object.create({ mipmaps: true, depth: 2 }), { width: 4, height: 4, format: 'rgba8' })),
        64
    )
    assert.equal(
        computeTextureBytes(Object.assign(Object.create({ rowAlignment: 256 }), { width: 4, height: 4, format: 'rgba8' })),
        64
    )
    assert.throws(
        () => computeTextureBytes(Object.assign(Object.create({ format: 'rgba8' }), { width: 4, height: 4 })),
        TypeError
    )
    assert.equal(
        computeTextureBytes({ width: 4, height: 4, depth: 2, format: 'rgba8', mipmaps: true }),
        148
    )

    assert.throws(() => computeStagingBufferBytes(Object.create({ width: 4, height: 4, format: 'rgba8' })), RangeError)
    assert.equal(
        computeStagingBufferBytes(Object.assign(Object.create({ backend: 'webgl2' }), { width: 4, height: 4, format: 'rgba8' })),
        1024
    )
    assert.equal(
        computeStagingBufferBytes(Object.assign(Object.create({ rowAlignment: 512 }), { width: 4, height: 4, format: 'rgba8' })),
        1024
    )
    assert.equal(
        computeStagingBufferBytes({ width: 4, height: 4, format: 'rgba8', backend: 'webgl2' }),
        64
    )
})

test('GAP-782: measurePipelineBytes ignores inherited prototype options', () => {
    const pipeline = {
        backend: {
            textures: new Map([
                ['tex_a', { width: 4, height: 4, format: 'rgba8', handle: {} }],
                ['tex_b', { width: 4, height: 4, format: 'rgba8', handle: {} }],
                ['tex_c', { width: 4, height: 4, format: 'rgba8', handle: {} }],
                ['tex_d', { width: 4, height: 4, format: 'rgba8', handle: {} }],
            ]),
        },
    }

    const inherited = measurePipelineBytes(pipeline, Object.create({
        objectTextureIds: ['tex_a'],
        orderTextureIds: ['tex_b'],
        viewTextureIds: ['tex_c'],
        targetTextureIds: ['tex_d'],
        rowAlignment: 256,
    }))
    assert.equal(inherited.totalBytes, 256)
    assert.deepEqual(inherited.byCategory, { object: 0, order: 0, view: 0, target: 256 })

    const own = measurePipelineBytes(pipeline, {
        objectTextureIds: ['tex_a'],
        orderTextureIds: ['tex_b'],
        viewTextureIds: ['tex_c'],
        targetTextureIds: ['tex_d'],
        rowAlignment: 256,
    })
    assert.equal(own.totalBytes, 4096)
    assert.deepEqual(own.byCategory, { object: 1024, order: 1024, view: 1024, target: 1024 })
})

test('GAP-794: GaussianRenderer.render requires own width, height, and projection option properties', () => {
    const validCam = { pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 100 }
    const renderer = Object.create(GaussianRenderer.prototype)
    renderer.disposed = false
    renderer.view = new Float32Array(16)
    renderer.camera = { projection: new Float32Array(16) }
    renderer.backend = mockBackend()
    let drawn = null
    renderer._draw = (cam, width, height) => { drawn = { width, height }; return 'ok' }

    // Inherited width/height must NOT satisfy projectionMatrix dimensions
    assert.throws(
        () => renderer.render(validCam, Object.create({ width: 4, height: 4, projection: 'orthographic' }))
    )
    // Own width/height with inherited orthographic must use perspective (different projection[15])
    renderer.render(validCam, Object.assign(Object.create({ projection: 'orthographic' }), { width: 4, height: 4 }))
    const inheritedProj15 = renderer.camera.projection[15]
    assert.equal(inheritedProj15, 0)
    assert.deepEqual(drawn, { width: 4, height: 4 })

    // Explicit own orthographic sets projection[15] === 1
    renderer.render(validCam, { width: 4, height: 4, projection: 'orthographic' })
    assert.equal(renderer.camera.projection[15], 1)

    // Explicit own undefined projection falls back to perspective
    renderer.render(validCam, { width: 4, height: 4, projection: undefined })
    assert.equal(renderer.camera.projection[15], 0)
})

function withInheritedArraySetter(fn) {
    const original = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited slot') },
        })
        return fn()
    } finally {
        if (original) Object.defineProperty(Array.prototype, '0', original)
        else delete Array.prototype[0]
    }
}

test('GaussianRenderer rejects buffer views as backend or capabilities', () => {
    const backend = Object.assign(new Uint8Array(1), mockBackend())
    assert.throws(() => new GaussianRenderer(backend, mockResource()), /requires a backend object/)
    const capabilities = new DataView(new ArrayBuffer(8))
    assert.throws(() => new GaussianRenderer(mockBackend({ capabilities }), mockResource()), /backend.capabilities/)
})

test('GaussianRenderer validates point list length before allocation or reading a resource', () => {
    for (const length of [1.5, Infinity, 2 ** 32, -1, NaN]) {
        const list = new Proxy([], {
            get(target, key, receiver) {
                return key === 'length' ? length : Reflect.get(target, key, receiver)
            },
            getOwnPropertyDescriptor() { assert.fail('inspected invalid resource list') },
        })
        assert.throws(() => new GaussianRenderer(mockBackend(), list), /requires a point resource/)
    }
})

test('GaussianRenderer prepares owned resize records and retired texture handles', () => {
    const stop = new Error('allocation boundary')
    let allocations, retired
    const budget = new GpuMemoryBudget()
    budget.transaction = (records, options) => {
        allocations = records
        retired = options.releaseIds
        throw stop
    }
    const renderer = new GaussianRenderer(mockBackend(), mockResource(budget))
    renderer.storage = { width: 2, height: 2, resourceWidth: 2, resourceHeight: 2, color: 'old' }
    assert.throws(() => withInheritedArraySetter(() => renderer._renderView(4, 4, 2, 2, () => {})), stop)
    assert.deepEqual(retired, ['old'])
    assert.equal(allocations[0].name, 'color')
})

test('forward shader generation preserves uniform order under inherited setters', () => {
    const options = { hasSurface: true, hasFog: true }
    const expected = buildForwardMeshShaders(options)
    assert.deepEqual(withInheritedArraySetter(() => buildForwardMeshShaders(options)), expected)
})

test('program ownership ignores attached tables on buffer views', () => {
    const backend = new DataView(new ArrayBuffer(8))
    Object.defineProperty(backend, 'programs', { get() { assert.fail('read view programs') } })
    const owner = new OwnPrograms(backend)
    const batch = { specs: new Map(), accept: [] }
    owner.plan(batch, 'a', {})
    batch.accept[0]()
    assert.ok(owner.has('a'))
})

test('program owners append their own installation callbacks', () => {
    const batch = { specs: new Map(), accept: [] }
    const owner = new OwnPrograms({})
    const lighting = new GiLightingPrograms({}, 'lighting', 1)
    withInheritedArraySetter(() => owner.plan(batch, 'a', {}))
    const second = { specs: new Map(), accept: [] }
    withInheritedArraySetter(() => lighting.plan(second, 1, false, () => '', []))
    batch.accept[0]()
    second.accept[0]()
    assert.ok(owner.has('a'))
})
