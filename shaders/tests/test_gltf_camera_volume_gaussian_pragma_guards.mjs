import assert from 'node:assert/strict'
import test from 'node:test'

import { parseGLTF } from '../src/geometry/gltf-loader.js'
import { CameraNode } from '../src/scene/camera.js'
import { VolumeRenderer } from '../src/rendering/volume-renderer.js'
import { GaussianRenderer } from '../src/rendering/gaussian-renderer.js'
import { createLegacyEdition, withLegacyEdition } from '../src/runtime/shaders-pragma.js'
import { isStarterOp } from '../src/lang/validator.js'

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc) {
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

test('parseGLTF ignores Array.prototype entries on sparse buffer arrays', () => {
    const buf = new ArrayBuffer(36)
    const sparseBuffers = new Array(1)
    const json = {
        asset: { version: '2.0' },
        buffers: [{ byteLength: 36 }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }
    withArrayPrototypePollution({ 0: buf }, () => {
        assert.throws(
            () => parseGLTF(json, sparseBuffers),
            /glTF buffer 0 is missing/
        )
    })
})

test('CameraNode.getViewMatrix warns when parentWorld is a sparse Array even under Array.prototype identity pollution', () => {
    const cam = new CameraNode({ position: [0, 0, 5] })
    const sparseIdentity = new Array(16)
    cam.parent = {
        getWorldMatrix() {
            return sparseIdentity
        },
    }
    const warnings = []
    const origWarn = console.warn
    console.warn = (...args) => warnings.push(args.join(' '))
    try {
        withArrayPrototypePollution({
            0: 1, 1: 0, 2: 0, 3: 0,
            4: 0, 5: 1, 6: 0, 7: 0,
            8: 0, 9: 0, 10: 1, 11: 0,
            12: 0, 13: 0, 14: 0, 15: 1,
        }, () => {
            cam.getViewMatrix()
        })
    } finally {
        console.warn = origWarn
    }
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /transformed parent/)
})

test('VolumeRenderer.buildVolumePasses skips sparse volumeNodes, rejects Array materials/nodes, and accepts class-instance nodes', () => {
    const identity = new Float32Array([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
    ])
    const meshRenderer = {
        getGeometry() {
            return { meshId: 'box_0', vertexCount: 36, texWidth: 6 }
        },
    }
    const camera = {
        _position: [0, 0, 5],
        getViewMatrix: () => identity,
        getProjectionMatrix: () => identity,
    }
    class ClassVolumeNode {
        constructor(matId) {
            this.surface = 'vol0'
            this.materialId = matId
            this.threshold = 0.5
            this.mode = 'smooth'
        }
        getWorldMatrix() {
            return identity
        }
    }

    const renderer = new VolumeRenderer(meshRenderer)
    const sparseNodes = new Array(1)
    const leakedNode = new ClassVolumeNode('m0')
    withArrayPrototypePollution({ 0: leakedNode }, () => {
        const passes = renderer.buildVolumePasses(sparseNodes, {}, camera, 64, 64)
        assert.deepEqual(passes, [])
    })

    const arrayNode = Object.assign([], {
        surface: 'vol0',
        getWorldMatrix: () => identity,
    })
    assert.deepEqual(renderer.buildVolumePasses([arrayNode], {}, camera, 64, 64), [])

    const inheritedMat = Object.create({ baseColor: [0.2, 0.4, 0.6], emission: 2, pbr: { metallic: 0.9, roughness: 0.2 } })
    const passes = renderer.buildVolumePasses([new ClassVolumeNode('m0')], { m0: inheritedMat }, camera, 64, 64)
    assert.equal(passes.length, 1)
    assert.equal(passes[0].uniforms.u_metallic, 0)
    assert.equal(passes[0].uniforms.u_roughness, 1)
    assert.equal(passes[0].uniforms.u_emissionStrength, 0)
})

test('GaussianRenderer.renderScene rejects Array camera while accepting class-instance camera', () => {
    const budget = {
        get() { return { handle: 'h' } },
        releaseOwner() {},
    }
    const backend = {
        textures: new Map(),
        capabilities: { maxTextureSize: 4096 },
        getName() { return 'webgl2' },
        destroyTexture() {},
    }
    const resource = {
        kind: 'gaussians',
        disposed: false,
        width: 4,
        height: 4,
        capacity: 16,
        budget,
        attributes: {
            xyz: { format: 'rgba32f', textureId: 'xyz' },
            vel: { format: 'rgba32f', textureId: 'vel' },
            legacyRgba: { format: 'rgba32f', textureId: 'rgba' },
            ids: { format: 'rgba32f', textureId: 'ids' },
            linearColor: { format: 'rgba32f', textureId: 'lc' },
            scale: { format: 'rgba32f', textureId: 'sc' },
            rotation: { format: 'rgba32f', textureId: 'rot' },
        },
        getAttributeTextureId(name) { return name },
    }
    const gr = new GaussianRenderer(backend, resource)
    const arrayCam = Object.assign([], {
        near: 0.1,
        far: 100,
        getViewMatrix() { return new Float32Array(16) },
        getProjectionMatrix() { return new Float32Array(16) },
    })
    assert.throws(
        () => gr.renderScene(arrayCam, 64, 64),
        (err) => err instanceof TypeError && /requires a camera with getViewMatrix/.test(err.message)
    )
})

test('withLegacyEdition rejects Array edition and ignores Array.prototype holes in user effect passes', () => {
    const edition = createLegacyEdition('1.0')
    const arrayEdition = Object.assign([], edition)
    assert.throws(
        () => withLegacyEdition(arrayEdition, () => {}),
        TypeError
    )

    const sparsePasses = new Array(1)
    const userEffects = new Map([
        ['user/sparseStarter', {
            name: 'sparseStarter',
            instance: {
                func: 'sparseStarter',
                passes: sparsePasses,
            },
        }],
    ])
    withArrayPrototypePollution({ 0: { inputs: { inputTex: 'inputTex' } } }, () => {
        const starter = withLegacyEdition(edition, () => isStarterOp('user.sparseStarter'), { userEffects })
        assert.equal(starter, true)
    })
})
