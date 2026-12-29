import assert from 'node:assert/strict'
import test from 'node:test'

import {
    GAUSSIAN_PLY_PROFILE,
    GaussianPlyError,
    createGaussianPointResource,
    encodeGaussianPly,
    exportGaussianSourcePackage,
    generateProceduralGaussians,
    normalizeGaussianRawVertex,
} from '../src/runtime/gaussian-ply.js'
import { createGaussianEditor } from '../src/renderer/gaussian-editor.js'
import { SceneTree } from '../src/scene/tree.js'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { SceneInstancingError } from '../src/rendering/mesh-instancing.js'

const VALID_DSL = 'search synth\nscene(group(id: "focus", pos: [0, 0, 0])).write(o0)\nrender(o0)\n'

function makeValidRawVertex(overrides = {}) {
    return {
        x: 0,
        y: 0,
        z: -2,
        f_dc_0: 0,
        f_dc_1: 0,
        f_dc_2: 0,
        opacity: 0,
        scale_0: 0,
        scale_1: 0,
        scale_2: 0,
        rot_0: 1,
        rot_1: 0,
        rot_2: 0,
        rot_3: 0,
        ...overrides,
    }
}

function createMockBackend() {
    if (!globalThis.GPUBufferUsage) globalThis.GPUBufferUsage = { COPY_DST: 8, MAP_READ: 1 }
    if (!globalThis.GPUMapMode) globalThis.GPUMapMode = { READ: 1 }
    const textures = new Map()
    const formatBpp = (format) => (format === 'rgba32f' || format === 'rgba32float' ? 16 : 4)
    let nextHandleId = 0

    return {
        device: {
            createBuffer({ size }) {
                const raw = new Uint8Array(size)
                return {
                    size,
                    _raw: raw,
                    async mapAsync() {},
                    getMappedRange() { return raw.buffer },
                    unmap() {},
                    destroy() {},
                }
            },
            createCommandEncoder() {
                return {
                    copyTextureToBuffer() {},
                    finish() { return { ops: [] } },
                }
            },
        },
        queue: {
            writeTexture() {},
            submit() {},
            async onSubmittedWorkDone() {},
        },
        textures,
        getName() { return 'webgpu' },
        createTexture(id, spec) {
            const format = spec.format === 'rgba32float' ? 'rgba32f' : (spec.format === 'rgba8unorm' ? 'rgba8' : spec.format)
            const bytes = new Uint8Array(spec.width * spec.height * formatBpp(format))
            const handle = {
                _id: ++nextHandleId,
                width: spec.width,
                height: spec.height,
                format,
                _bytes: bytes,
                destroy() { this._destroyed = true },
            }
            const rec = { id, width: spec.width, height: spec.height, format, gpuFormat: format, handle }
            textures.set(id, rec)
            return rec
        },
        destroyTexture(id) {
            const rec = textures.get(id)
            if (rec) {
                rec.handle.destroy()
                textures.delete(id)
            }
        },
    }
}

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

async function withArrayPrototypePollutionAsync(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return await fn()
    } finally {
        delete Array.prototype[index]
    }
}

async function expectPlyReject(fn, code) {
    await assert.rejects(
        fn,
        (err) => err instanceof GaussianPlyError && err.code === code,
        `expected GaussianPlyError(${code})`
    )
}

function makeReplicateIR(repOverrides = {}, meshOverrides = {}, irOverrides = {}) {
    return {
        settings: {},
        materials: {},
        nodes: [
            {
                id: 'rep',
                type: 'replicate',
                parent: null,
                copies: 2,
                mode: 'lerp',
                curve: 'linear',
                origin: [0, 0, 0],
                translation: [1, 0, 0],
                rotation: [0, 0, 0],
                orientation: [0, 0, 0],
                scale: [1, 1, 1],
                children: [1],
                ...repOverrides,
            },
            {
                id: 'box',
                type: 'mesh',
                parent: 0,
                meshType: 'box',
                meshParams: {},
                transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
                children: [],
                ...meshOverrides,
            },
        ],
        ...irOverrides,
    }
}

test('gaussian-ply.js rejects array options, inherited point/sourceSpec fields, sparse arrays, and DataView/BigInt tuples', async () => {
    const arrayOpts = Object.assign([], { seed: 99, count: 2, objectId: 7 })
    const generated = generateProceduralGaussians(arrayOpts)
    assert.equal(generated.seed, 1)
    assert.equal(generated.count, 8)
    assert.equal(generated.points[0].objectId, 0)

    const validRaw = makeValidRawVertex()
    const validPoint = normalizeGaussianRawVertex(validRaw)
    const backend = createMockBackend()

    await expectPlyReject(
        () => createGaussianPointResource(backend, [Object.create(validPoint)]),
        'invalid-input'
    )
    await expectPlyReject(
        () => createGaussianPointResource(backend, [{ ...validPoint, center: new BigInt64Array([1n, 2n, 3n]) }]),
        'invalid-input'
    )

    await withArrayPrototypePollutionAsync('1', validRaw, async () => {
        const sparseRaw = [validRaw]
        sparseRaw.length = 2
        assert.throws(
            () => encodeGaussianPly(sparseRaw),
            (err) => err instanceof GaussianPlyError && err.code === 'invalid-input'
        )
    })

    await withArrayPrototypePollutionAsync('1', validPoint, async () => {
        const sparsePoints = [validPoint]
        sparsePoints.length = 2
        await expectPlyReject(
            () => createGaussianPointResource(backend, sparsePoints),
            'invalid-input'
        )
    })

    await withArrayPrototypePollutionAsync('1', 2, async () => {
        const sparseCenter = [0, , -2]
        await expectPlyReject(
            () => createGaussianPointResource(backend, [{ ...validPoint, center: sparseCenter }]),
            'invalid-input'
        )

        const sparseCustom = [1, , 3, 4]
        await expectPlyReject(
            () => createGaussianPointResource(backend, [validPoint], {
                customAttributes: [{ name: 'tag', format: 'rgba32f' }],
                customSlotValues: () => ({ tag: sparseCustom }),
            }),
            'invalid-slot-value'
        )
    })

    await expectPlyReject(
        () => createGaussianPointResource(backend, [validPoint], {
            customAttributes: [{ name: 'tag', format: 'rgba32f' }],
            customSlotValues: () => ({ tag: new DataView(new ArrayBuffer(16)) }),
        }),
        'invalid-slot-value'
    )
    await expectPlyReject(
        () => createGaussianPointResource(backend, [validPoint], {
            customAttributes: [{ name: 'tag', format: 'rgba32f' }],
            customSlotValues: () => ({ tag: new BigInt64Array([1n, 2n, 3n, 4n]) }),
        }),
        'invalid-slot-value'
    )

    const fakeGaussianResource = {
        disposed: false,
        kind: 'gaussians',
        objectId: 0,
        localTransform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    }
    const fakeBaseLoaded = {
        definition: {},
        diagnostics: [],
        files: new Map(),
    }

    await expectPlyReject(
        () => exportGaussianSourcePackage(
            fakeGaussianResource,
            fakeBaseLoaded,
            Object.create({ kind: 'procedural', profile: GAUSSIAN_PLY_PROFILE, seed: 1 })
        ),
        'invalid-source-spec'
    )
    await expectPlyReject(
        () => exportGaussianSourcePackage(
            fakeGaussianResource,
            fakeBaseLoaded,
            Object.assign([], { kind: 'procedural', profile: GAUSSIAN_PLY_PROFILE, seed: 1 })
        ),
        'invalid-source-spec'
    )
    await expectPlyReject(
        () => exportGaussianSourcePackage(
            fakeGaussianResource,
            fakeBaseLoaded,
            Object.assign(Object.create({ seed: 1 }), { kind: 'procedural', profile: GAUSSIAN_PLY_PROFILE })
        ),
        'invalid-source-spec'
    )

    const resource = await createGaussianPointResource(backend, [validPoint])
    assert.equal(resource.capacity, 1)
    resource.dispose()
})

test('gaussian-editor.js requires own identity fields and rejects sparse center arrays', async () => {
    const resource = {
        id: 'res0',
        kind: 'gaussians',
        disposed: false,
        attributes: { scale: {}, rotation: {} },
        _views: new Set(),
    }
    let compileCalls = 0
    const focusNode = { id: 'focus', position: [0, 0, 0] }
    const pipeline = { backend: {}, graph: {} }
    const renderer = {
        pipeline,
        sceneTree: {
            root: { id: 'root' },
            getById(id) { return id === 'focus' ? focusNode : null },
        },
        currentDsl: VALID_DSL,
        getPointResource(id) { return id === resource.id ? resource : null },
        compile(dsl) {
            compileCalls++
            renderer.currentDsl = dsl
            return Promise.resolve(pipeline)
        },
    }

    assert.throws(
        () => createGaussianEditor(renderer, resource, Object.create({ objectId: 1, birthId: 1 }), 'focus'),
        RangeError
    )

    const editor = createGaussianEditor(renderer, resource, { objectId: 1, birthId: 1 }, 'focus')
    const sparse = [1, , 3]
    assert.throws(() => editor.moveCenter(sparse), /Expected a finite Gaussian center/)
    assert.throws(() => editor.applyNode({ id: 'focus', position: sparse }), /Expected a finite Gaussian center/)
    assert.equal(compileCalls, 0)

    withArrayPrototypePollution('1', 2, () => {
        assert.throws(() => editor.moveCenter(sparse), /Expected a finite Gaussian center/)
    })
    assert.equal(compileCalls, 0)

    const entry = await editor.moveCenter([1, 2, 3])
    assert.equal(compileCalls, 1)
    assert.ok(entry && entry.after.includes('[1, 2, 3]'))
})

test('scene/tree.js rejects array/inherited IR fields and sparse camera/children vectors', () => {
    const inheritedIr = Object.create({
        camera: { fov: 60, position: [1, 2, 3] },
        lights: [{ type: 'point' }],
        settings: { reflections: 0 },
        materials: { m: { baseColor: [1, 0, 0] } },
        environment: { type: 'sky' },
        nodes: [{ id: 'g', type: 'group' }],
    })
    const fromInherited = SceneTree.fromIR(inheritedIr)
    assert.equal(fromInherited.camera, null)
    assert.deepEqual(fromInherited.lights, [])
    assert.deepEqual(fromInherited.settings, {})
    assert.deepEqual(fromInherited.materials, {})
    assert.equal(fromInherited.environment, null)
    assert.equal(fromInherited.root.children.length, 0)

    const arrayIr = Object.assign([], { camera: { fov: 60 } })
    assert.equal(SceneTree.fromIR(arrayIr).camera, null)

    const defaultCamTree = SceneTree.fromIR({ camera: {} })
    const inheritedCamTree = SceneTree.fromIR({
        camera: Object.create({
            fov: 75,
            near: 0.5,
            far: 200,
            position: [1, 2, 3],
            projection: 'orthographic',
        }),
    })
    assert.equal(inheritedCamTree.camera.fov, defaultCamTree.camera.fov)
    assert.deepEqual(inheritedCamTree.camera.pos, defaultCamTree.camera.pos)
    assert.equal(inheritedCamTree.projection, 'perspective')

    withArrayPrototypePollution('1', 2, () => {
        const sparsePos = [1, , 3]
        const sparseCamTree = SceneTree.fromIR({ camera: { position: sparsePos } })
        assert.deepEqual(sparseCamTree.camera.pos, defaultCamTree.camera.pos)
    })

    assert.throws(
        () => SceneTree.fromIR({ nodes: [Object.create({ id: 'g', type: 'group' })] }),
        /Unknown scene node type/
    )

    const inheritedTransformTree = SceneTree.fromIR({
        nodes: [{
            id: 'g',
            type: 'group',
            transform: Object.create({ position: [9, 8, 7] }),
        }],
    })
    assert.deepEqual(inheritedTransformTree.getById('g').position, [0, 0, 0])

    withArrayPrototypePollution('0', 1, () => {
        const sparseChildren = new Array(1)
        assert.throws(
            () => SceneTree.fromIR({
                nodes: [
                    { id: 'parent', type: 'group', children: sparseChildren },
                    { id: 'child', type: 'group' },
                ],
            }),
            RangeError
        )
    })
})

test('replication budgets count only own shadow lights in a sparse array', () => {
    const lights = new Array(2)
    const shadow = { shadow: true, intensity: 1 }
    Object.setPrototypeOf(lights, Object.assign(Object.create(Array.prototype), { 1: shadow }))
    const budget = () => createReplicationPlan(makeReplicateIR({}, {}, { lights })).budget
    const empty = budget()
    assert.equal(empty.totalSubmittedVertices, empty.totalVerticesPerView)
    lights[0] = shadow
    const one = budget()
    assert.equal(one.totalSubmittedVertices, 2 * one.totalVerticesPerView)
})

test('scene/replicate.js requires own IR/node/settings properties and rejects sparse node lists and vectors', () => {
    const valid = makeReplicateIR()

    assert.throws(
        () => createReplicationPlan(Object.create(valid)),
        /ir\.nodes/
    )

    const ownProbePlan = createReplicationPlan(
        makeReplicateIR({}, {}, { settings: { reflectionProbe: true } })
    )
    assert.equal(ownProbePlan.budget.totalSubmittedVertices, ownProbePlan.budget.totalVerticesPerView * 7)

    const inheritedSettingsPlan = createReplicationPlan(
        makeReplicateIR({}, {}, { settings: Object.create({ reflectionProbe: true }) })
    )
    assert.equal(inheritedSettingsPlan.budget.totalSubmittedVertices, inheritedSettingsPlan.budget.totalVerticesPerView)
    assert.equal(inheritedSettingsPlan.budget.totalInstances, 2)

    const inheritedRepNode = Object.assign(
        Object.create({ copies: 2, mode: 'lerp', curve: 'linear' }),
        {
            id: 'rep',
            type: 'replicate',
            parent: null,
            origin: [0, 0, 0],
            translation: [1, 0, 0],
            rotation: [0, 0, 0],
            orientation: [0, 0, 0],
            scale: [1, 1, 1],
            children: [1],
        }
    )
    assert.throws(
        () => createReplicationPlan({ settings: {}, materials: {}, nodes: [inheritedRepNode, valid.nodes[1]] }),
        RangeError
    )

    withArrayPrototypePollution('1', valid.nodes[1], () => {
        const sparseNodes = [valid.nodes[0]]
        sparseNodes.length = 2
        assert.throws(
            () => createReplicationPlan({ settings: {}, materials: {}, nodes: sparseNodes }),
            TypeError
        )
    })

    withArrayPrototypePollution('1', 2, () => {
        const sparseTranslation = [1, , 0]
        assert.throws(
            () => createReplicationPlan(makeReplicateIR({ translation: sparseTranslation })),
            (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_TRANSFORM'
        )
    })
})
