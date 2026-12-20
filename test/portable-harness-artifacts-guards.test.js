import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { checkPresentedTextureFinite } from '../shaders/tests/portable-presented-finite.js'
import { preparePresentedCatalog } from '../shaders/tests/portable-presented-catalog.mjs'
import {
    assertCatalogKeys,
    assertManifestCompatibility,
} from '../shaders/tests/helpers/bundle-catalog-keys.mjs'
import { checkCollectionCamera } from '../shaders/tests/helpers/collection-camera.js'
import {
    instanceGeometry,
    loadSceneTriangles,
    replaceDuringExport,
} from '../shaders/tests/helpers/scene-geometry.mjs'

async function withProtoProps(props, fn) {
    const saved = []
    for (const [key, value] of Object.entries(props)) {
        saved.push([key, Object.getOwnPropertyDescriptor(Object.prototype, key)])
        Object.defineProperty(Object.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return await fn()
    } finally {
        for (const [key, desc] of saved.reverse()) {
            if (desc) Object.defineProperty(Object.prototype, key, desc)
            else delete Object.prototype[key]
        }
    }
}

test('portable-presented-finite requires own texture fields and own WebGPU format table lookup', async () => {
    await withProtoProps(
        {
            handle: { inherited: true },
            width: 4,
            height: 4,
            gpuFormat: 'rgba8unorm',
            customFormat: [4, 4],
        },
        async () => {
            const webgpuBackend = {
                getName: () => 'webgpu',
                textures: new Map([
                    ['inherited-handle', {}],
                    ['proto-format', { handle: {}, width: 2, height: 2, gpuFormat: 'toString' }],
                    ['polluted-format', { handle: {}, width: 2, height: 2, gpuFormat: 'customFormat' }],
                    ['symbol-format', { handle: {}, width: 2, height: 2, gpuFormat: Symbol('fmt') }],
                ]),
            }

            await assert.rejects(
                () => checkPresentedTextureFinite(webgpuBackend, 'inherited-handle'),
                /Missing presented texture/,
            )
            await assert.rejects(
                () => checkPresentedTextureFinite(webgpuBackend, 'proto-format'),
                /Unsupported presented texture format/,
            )
            await assert.rejects(
                () => checkPresentedTextureFinite(webgpuBackend, 'polluted-format'),
                /Unsupported presented texture format/,
            )
            await assert.rejects(
                () => checkPresentedTextureFinite(webgpuBackend, 'symbol-format'),
                /Unsupported presented texture format/,
            )
        },
    )
})

test('portable-presented-finite rejects array backend, NUL textureId, array/inherited gl or device, null framebuffer, and short mapped range', async () => {
    const arrayBackend = Object.assign([], { textures: new Map() })
    await assert.rejects(
        () => checkPresentedTextureFinite(arrayBackend, 'o0'),
        { name: 'TypeError', message: /backend with a textures map/ },
    )
    await assert.rejects(
        () => checkPresentedTextureFinite({ textures: new Map() }, 'tex\0bad'),
        { name: 'TypeError', message: /textureId without NUL bytes/ },
    )

    const glTex = { handle: {}, width: 2, height: 2, glFormat: { format: 1, type: 2 } }
    await assert.rejects(
        () => checkPresentedTextureFinite({ getName: () => 'webgl2', textures: new Map([['o0', glTex]]), gl: [] }, 'o0'),
        { name: 'Error', message: /Missing WebGL2 context/ },
    )
    const inheritedGlBackend = Object.assign(Object.create({ gl: { RGBA: 1, FLOAT: 2 } }), {
        getName: () => 'webgl2',
        textures: new Map([['o0', glTex]]),
    })
    await assert.rejects(
        () => checkPresentedTextureFinite(inheritedGlBackend, 'o0'),
        { name: 'Error', message: /Missing WebGL2 context/ },
    )

    const gpuTex = { handle: {}, width: 1, height: 1, gpuFormat: 'rgba32float' }
    await assert.rejects(
        () => checkPresentedTextureFinite({ getName: () => 'webgpu', textures: new Map([['o0', gpuTex]]), device: [] }, 'o0'),
        { name: 'Error', message: /Missing WebGPU device/ },
    )
    const inheritedDeviceBackend = Object.assign(Object.create({ device: {} }), {
        getName: () => 'webgpu',
        textures: new Map([['o0', gpuTex]]),
    })
    await assert.rejects(
        () => checkPresentedTextureFinite(inheritedDeviceBackend, 'o0'),
        { name: 'Error', message: /Missing WebGPU device/ },
    )

    let deletedFb = false
    const nullFbGl = {
        RGBA: 1,
        RED: 9,
        UNSIGNED_BYTE: 10,
        HALF_FLOAT: 11,
        FLOAT: 2,
        NO_ERROR: 0,
        READ_FRAMEBUFFER_BINDING: 100,
        PIXEL_PACK_BUFFER_BINDING: 101,
        PACK_ALIGNMENT: 102,
        PACK_ROW_LENGTH: 103,
        PACK_SKIP_PIXELS: 104,
        PACK_SKIP_ROWS: 105,
        getError: () => 0,
        getParameter: () => null,
        createFramebuffer: () => null,
        deleteFramebuffer: () => { deletedFb = true },
    }
    await assert.rejects(
        () => checkPresentedTextureFinite({ getName: () => 'webgl2', textures: new Map([['o0', glTex]]), gl: nullFbGl }, 'o0'),
        { name: 'Error', message: /Failed to create presented texture framebuffer/ },
    )
    assert.equal(deletedFb, false)

    const prevUsage = globalThis.GPUBufferUsage
    const prevMapMode = globalThis.GPUMapMode
    globalThis.GPUBufferUsage = { COPY_DST: 8, MAP_READ: 1 }
    globalThis.GPUMapMode = { READ: 1 }
    try {
        for (const badMapped of [null, new ArrayBuffer(4)]) {
            let destroyed = false
            let unmapped = false
            const mockBuffer = {
                mapState: 'mapped',
                async mapAsync() {},
                getMappedRange: () => badMapped,
                unmap() { unmapped = true },
                destroy() { destroyed = true },
            }
            const mockDevice = {
                createBuffer: () => mockBuffer,
                createCommandEncoder: () => ({
                    copyTextureToBuffer() {},
                    finish: () => ({}),
                }),
                queue: { submit() {} },
            }
            await assert.rejects(
                () => checkPresentedTextureFinite({ getName: () => 'webgpu', textures: new Map([['o0', gpuTex]]), device: mockDevice }, 'o0'),
                { name: 'RangeError', message: /readback buffer shorter than expected/ },
            )
            assert.equal(unmapped, true)
            assert.equal(destroyed, true)
        }
    } finally {
        if (prevUsage === undefined) delete globalThis.GPUBufferUsage
        else globalThis.GPUBufferUsage = prevUsage
        if (prevMapMode === undefined) delete globalThis.GPUMapMode
        else globalThis.GPUMapMode = prevMapMode
    }
})

test('portable-presented-catalog requires own JSON fields across waves, baseline, and render cases', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-uniti-cat-'))
    try {
        const fixtureDir = path.join(tmp, 'shaders/tests/fixtures/portable')
        const effectDir = path.join(tmp, 'shaders/effects/synth/alpha')
        fs.mkdirSync(fixtureDir, { recursive: true })
        fs.mkdirSync(effectDir, { recursive: true })
        fs.writeFileSync(path.join(effectDir, 'definition.json'), '{}')
        fs.writeFileSync(path.join(effectDir, 'definition.js'), 'export default {}\n')
        fs.writeFileSync(path.join(tmp, 'shaders/effects/manifest.json'), JSON.stringify({ 'synth/alpha': {} }))
        fs.writeFileSync(path.join(fixtureDir, 'waves.json'), '{}')
        fs.writeFileSync(path.join(fixtureDir, 'catalog-baseline.json'), '{}')
        fs.writeFileSync(path.join(fixtureDir, 'render-cases.json'), JSON.stringify({ cases: { 'synth/alpha': {} } }))

        await withProtoProps(
            {
                through: 'E',
                effectIds: ['synth/alpha'],
                cases: { 'synth/alpha': { effects: ['synth/alpha'], dsl: 'alpha()', resolution: [4, 4] } },
                effects: ['synth/alpha'],
                dsl: 'alpha()',
                resolution: [4, 4],
            },
            async () => {
                assert.throws(() => preparePresentedCatalog(tmp), /Wave E/)

                fs.writeFileSync(path.join(fixtureDir, 'waves.json'), JSON.stringify({ through: 'E' }))
                assert.throws(() => preparePresentedCatalog(tmp), /baseline ID set is empty/)

                fs.writeFileSync(path.join(fixtureDir, 'catalog-baseline.json'), JSON.stringify({ effectIds: ['synth/alpha'] }))
                assert.throws(() => preparePresentedCatalog(tmp), /omits its target/)
            },
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('bundle-catalog-keys requires own option, migration, and manifest backend fields', async () => {
    const commit = 'a'.repeat(40)
    await withProtoProps(
        {
            compared: new Set(['synth/alpha']),
            migrations: [],
            explainedDifferences: [{ effectId: 'synth/alpha', change: 'changed', commit }],
            label: 'inherited-label',
            effectId: 'synth/alpha',
            commit,
            reason: 'inherited-reason',
            removed: ['synth/alpha.old'],
            added: [],
            glsl: { main: 'polluted' },
        },
        async () => {
            assert.throws(
                () => assertCatalogKeys({}, {}, {}),
                TypeError,
            )
            assert.throws(
                () => assertCatalogKeys(
                    {},
                    { 'synth/alpha.old': '1' },
                    {
                        compared: new Set(['synth/alpha']),
                        migrations: [{}],
                        explainedDifferences: [{ effectId: 'synth/alpha', change: 'changed', commit }],
                        label: 'keys',
                    },
                ),
                /migration must name a compared effect/,
            )
            assert.throws(
                () => assertManifestCompatibility({}, {}, {}),
                TypeError,
            )
            assert.throws(
                () => assertManifestCompatibility(
                    { 'synth/alpha': { glsl: {}, wgsl: {} } },
                    { 'synth/alpha': { glsl: { main: 'polluted' }, wgsl: {} } },
                    {
                        compared: new Set(['synth/alpha']),
                        migrations: [{
                            effectId: 'synth/alpha',
                            commit,
                            reason: 'test',
                            removed: {},
                            added: {},
                        }],
                        explainedDifferences: [{ effectId: 'synth/alpha', change: 'changed', commit }],
                        label: 'manifest',
                    },
                ),
                /at least one removed, added, or field change/,
            )
        },
    )
})

test('collection-camera requires own definition/shader fields and rejects sparse pixel buffers', async () => {
    await withProtoProps(
        {
            definition: { capabilities: [{ id: 'noisemaker/program-camera', version: 1 }] },
            shaders: { main: { glsl: 'uniform mat4 viewMatrix;' } },
            capabilities: [{ id: 'noisemaker/program-camera', version: 1 }],
            glsl: 'uniform mat4 viewMatrix;',
            1: 128,
        },
        async () => {
            const renderer = {
                camera: { toJSON: () => ({ pos: [0, 0, 1] }) },
            }
            await assert.rejects(
                () => checkCollectionCamera(renderer, {}, [1, 2, 3, 4], async () => [1, 2, 3, 4]),
                TypeError,
            )
            // Missing own capabilities & glsl should not inherit polluted values
            await checkCollectionCamera(
                renderer,
                { definition: {}, shaders: { main: {} } },
                [1, 2, 3, 4],
                async () => { throw new Error('should not draw non-spatial effect') },
            )
            // Sparse reference frame must be rejected even when Object.prototype[1] is numeric
            const sparseFrame = new Array(4)
            sparseFrame[0] = 1
            sparseFrame[2] = 3
            sparseFrame[3] = 4
            await assert.rejects(
                () => checkCollectionCamera(
                    renderer,
                    {
                        definition: { capabilities: [{ id: 'noisemaker/program-camera', version: 1 }] },
                        shaders: { main: { glsl: 'uniform mat4 viewMatrix;' } },
                    },
                    sparseFrame,
                    async () => [9, 9, 9, 9],
                ),
                RangeError,
            )
        },
    )
})

test('scene-geometry requires own result/node fields, rejects sparse original faces, and cleanly restores prototype methods', async () => {
    await withProtoProps(
        {
            success: true,
            vertexCount: 3,
            meshType: 'cone',
        },
        async () => {
            const badLoaderRenderer = {
                loadOBJFromString: async () => ({}),
                loadGLTFFromString: async () => ({}),
            }
            await assert.rejects(
                () => loadSceneTriangles(badLoaderRenderer),
                /expected a complete triangle/,
            )

            const meshNode = { getWorldMatrix: () => new Float32Array(16) }
            const rendererWithInheritedMeshType = {
                sceneTree: { getMeshNodes: () => [meshNode] },
            }
            assert.equal(instanceGeometry(rendererWithInheritedMeshType), 0)
        },
    )

    class MockSceneRenderer {
        async renderCubemapFace() {
            return null
        }
    }
    const sr = new MockSceneRenderer()
    const sparseOriginal = new Array(6)
    await assert.rejects(
        () => replaceDuringExport(
            { sceneRenderer: sr, renderCubemap: async () => [] },
            {},
            async () => {},
            sparseOriginal,
        ),
        TypeError,
    )

    // Verify prototype method is not left shadowed as an own property after renderCubemap throws
    const validOriginal = Array.from({ length: 6 }, () => new Uint8Array([1, 2, 3, 4]))
    await assert.rejects(
        () => replaceDuringExport(
            {
                sceneRenderer: sr,
                renderCubemap: async () => { throw new Error('boom') },
            },
            {},
            async () => {},
            validOriginal,
        ),
        /boom/,
    )
    assert.equal(Object.prototype.hasOwnProperty.call(sr, 'renderCubemapFace'), false)
})
