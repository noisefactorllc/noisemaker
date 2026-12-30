import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
    MeshRenderer,
    SCENE_GBUFFER_PASS_ID,
    isFiniteClipPlane,
} from '../src/rendering/mesh-renderer.js'
import { VolumeRenderer } from '../src/rendering/volume-renderer.js'
import {
    SceneInstancingError,
    determinant3x3,
    validateInstanceTransform,
    validateSceneInstancingBudget,
} from '../src/rendering/mesh-instancing.js'
import { createGaussianGL } from '../src/rendering/gaussian-passes.js'
import { mat4 } from '../src/scene/linalg.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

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

test('mesh and volume clip planes must stay finite in float32 uniforms', () => {
    const mesh = new MeshRenderer(null)
    const volume = new VolumeRenderer(mesh)
    const camera = {
        getViewMatrix: () => mat4.create(),
        getProjectionMatrix: () => mat4.create(),
    }
    const node = { meshType: 'box', meshParams: {}, getWorldMatrix: () => mat4.create() }
    const fog = { surface: 'vol0', getWorldMatrix: () => mat4.create() }
    for (const clipPlane of [[0, 1, 0, -1e39], new Float64Array([1e39, 0, 0, 1])]) {
        assert.throws(() => mesh.buildMeshPasses([node], {}, camera, 16, 16, { clipPlane }), /clipPlane/)
        assert.throws(() => volume.buildVolumePasses([fog], {}, camera, 16, 16, { clipPlane }), /clipPlane/)
    }
    assert.equal(isFiniteClipPlane(new Float64Array([0, 1, 0, -1e30])), true)
})

test('mesh-renderer.js keeps invertOrIdentity JSDoc attached, rejects sparse clip planes, and requires own opts', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'shaders/src/rendering/mesh-renderer.js'), 'utf8')
    assert.match(
        source,
        /\* @returns \{boolean\} Whether the inverse was well-defined\n \*\/\nexport function invertOrIdentity\(/
    )

    withArrayPrototypePollution('1', 0, () => {
        const sparseClip = [0, , 0, 1]
        assert.equal(isFiniteClipPlane(sparseClip), false)
    })

    const renderer = new MeshRenderer(null)
    const camera = {
        getViewMatrix: () => mat4.create(),
        getProjectionMatrix: () => mat4.create(),
    }
    const meshNode = {
        id: 'm0',
        meshType: 'box',
        meshParams: {},
        getWorldMatrix: () => mat4.create(),
    }

    const fromInherited = renderer.buildMeshPasses(
        [meshNode],
        {},
        camera,
        16,
        16,
        Object.create({ passId: 'leaked', cullMode: 'invalid', clipPlane: 'bad' })
    )
    assert.equal(fromInherited.length, 1)
    assert.equal(fromInherited[0].id, SCENE_GBUFFER_PASS_ID)
    assert.equal(fromInherited[0].cullMode, 'back')

    const fromArray = renderer.buildMeshPasses(
        [meshNode],
        {},
        camera,
        16,
        16,
        Object.assign([], { passId: 'leaked', cullMode: 'invalid', clipPlane: 'bad' })
    )
    assert.equal(fromArray.length, 1)
    assert.equal(fromArray[0].id, SCENE_GBUFFER_PASS_ID)
    assert.equal(fromArray[0].cullMode, 'back')
})

test('volume-renderer.js rejects non-vector/sparse matrices and requires own opts in buildVolumePasses', () => {
    const meshRenderer = new MeshRenderer(null)
    const volumeRenderer = new VolumeRenderer(meshRenderer)
    const volumeNode = {
        id: 'v0',
        surface: 'vol0',
        threshold: 0.5,
        mode: 'smooth',
        getWorldMatrix: () => mat4.create(),
    }
    const validCamera = {
        _position: [0, 0, 5],
        getViewMatrix: () => mat4.create(),
        getProjectionMatrix: () => mat4.create(),
    }

    const fromInherited = volumeRenderer.buildVolumePasses(
        [volumeNode],
        {},
        validCamera,
        16,
        16,
        Object.create({ passId: 'leaked', clipPlane: 'bad', firstClear: true })
    )
    assert.equal(fromInherited.length, 1)
    assert.equal(fromInherited[0].id, SCENE_GBUFFER_PASS_ID)
    assert.equal(fromInherited[0].clear, false)

    const fromArray = volumeRenderer.buildVolumePasses(
        [volumeNode],
        {},
        validCamera,
        16,
        16,
        Object.assign([], { passId: 'leaked', clipPlane: 'bad', firstClear: true })
    )
    assert.equal(fromArray.length, 1)
    assert.equal(fromArray[0].id, SCENE_GBUFFER_PASS_ID)
    assert.equal(fromArray[0].clear, false)

    const badObjCamera = {
        getViewMatrix: () => ({ length: 16 }),
        getProjectionMatrix: () => mat4.create(),
    }
    assert.throws(
        () => volumeRenderer.buildVolumePasses([volumeNode], {}, badObjCamera, 16, 16),
        TypeError
    )

    withArrayPrototypePollution('0', 1, () => {
        const sparseMat = Array.from(mat4.create())
        delete sparseMat[0]
        const badSparseCamera = {
            getViewMatrix: () => sparseMat,
            getProjectionMatrix: () => mat4.create(),
        }
        assert.throws(
            () => volumeRenderer.buildVolumePasses([volumeNode], {}, badSparseCamera, 16, 16),
            TypeError
        )
    })
})

test('mesh-instancing.js requires own details/spec/context fields and rejects sparse matrices', () => {
    const errInherited = new SceneInstancingError('CODE', 'msg', Object.create({ field: 'leaked', limit: 5 }))
    assert.equal(errInherited.field, undefined)
    assert.equal(errInherited.limit, undefined)

    const errArray = new SceneInstancingError('CODE', 'msg', Object.assign([], { field: 'leaked' }))
    assert.equal(errArray.field, undefined)

    withArrayPrototypePollution('5', 1, () => {
        const sparseMat = Array.from(mat4.create())
        delete sparseMat[5]
        assert.equal(Number.isNaN(determinant3x3(sparseMat)), true)
    })
    assert.equal(Number.isNaN(determinant3x3(new BigInt64Array(16))), true)

    assert.throws(
        () => validateSceneInstancingBudget(Object.assign([], { leaves: [] })),
        (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_BUDGET'
    )

    const inheritedCapSpec = Object.assign(
        Object.create({ maxInstances: 1 }),
        { leaves: [{ copies: 2, vertexCount: 3 }] }
    )
    const budget = validateSceneInstancingBudget(inheritedCapSpec)
    assert.equal(budget.totalInstances, 2)

    const singular = new Float32Array(16)
    assert.throws(
        () => validateInstanceTransform(singular, mat4.create(), Object.create({ nodeId: 'leaked' })),
        (err) => err instanceof SceneInstancingError && err.nodeId === undefined && err.message.includes("'unnamed'")
    )
})

test('gaussian-passes.js rejects sparse inputs/outputs arrays under Array.prototype pollution', () => {
    const gl = new Proxy({}, {
        get(_target, prop) {
            if (prop === 'NO_ERROR') return 0
            if (prop === 'FRAMEBUFFER_COMPLETE') return 1
            if (prop === 'LINK_STATUS') return 1
            if (prop === 'getProgramParameter') return () => true
            if (prop === 'checkFramebufferStatus') return () => 1
            if (prop === 'getError') return () => 0
            if (prop === 'createProgram' || prop === 'createVertexArray' || prop === 'createFramebuffer') return () => ({})
            if (prop === 'getUniformLocation') return () => ({})
            if (prop === 'getParameter') {
                return (param) => {
                    if (param === 'VIEWPORT') return [0, 0, 1, 1]
                    if (param === 'COLOR_WRITEMASK') return [true, true, true, true]
                    return null
                }
            }
            if (prop === 'isEnabled') return () => false
            if (prop === 'VIEWPORT' || prop === 'COLOR_WRITEMASK') return prop
            if (typeof prop === 'string' && /^[A-Z0-9_]+$/.test(prop)) return 1
            return () => {}
        },
    })
    const backend = {
        gl,
        compileShader: () => ({}),
    }
    const runner = createGaussianGL(backend)
    try {
        withArrayPrototypePollution('0', { height: 4, handle: {} }, () => {
            const sparseInputs = []
            sparseInputs.length = 1
            assert.throws(
                () => runner.run((draw) => draw('project', sparseInputs, [{ width: 4, height: 4, handle: {} }])),
                /input\[0\] must be a texture object/
            )

            const sparseOutputs = []
            sparseOutputs.length = 1
            assert.throws(
                () => runner.run((draw) => draw('project', [{ height: 4, handle: {} }], sparseOutputs)),
                /output\[0\] must be a texture object/
            )
        })
    } finally {
        runner.dispose()
    }
})
