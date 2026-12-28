import test from 'node:test'
import assert from 'node:assert/strict'

import { check, trackHandles } from './helpers/gaussian-handles.mjs'
import {
    loadSceneTriangles,
    instanceGeometry,
    replaceDuringExport,
} from './helpers/scene-geometry.mjs'
import { load as seededDrawLogLoad } from './seeded-draw-log-hooks.mjs'

test('handle tracking retains live allocations when destruction fails', () => {
    let fail = true
    const device = {
        createBuffer() { return { size: 16, destroy() { if (fail) throw new Error('still live') } } },
        createTexture() {},
    }
    const ledger = trackHandles({ device })
    const buffer = device.createBuffer()
    assert.throws(() => buffer.destroy(), /still live/)
    assert.equal(ledger.bytes, 16)
    assert.ok(ledger.live.has(buffer))
    fail = false
    buffer.destroy()
    assert.equal(ledger.bytes, 0)
    assert.throws(() => trackHandles({ gl: {}, device }), /both|exactly one/)
})

test('gaussian-handles trackHandles validates backend object and gl/device presence', () => {
    assert.throws(() => trackHandles(null), /backend|plain object/i)
    assert.throws(() => trackHandles({}), /gl|device/i)
})

test('gaussian-handles trackHandles rejects primitive or array gl/device values', () => {
    assert.throws(() => trackHandles({ gl: true }), { name: 'TypeError', message: /trackHandles backend\.gl must be an object/ })
    assert.throws(() => trackHandles({ gl: [] }), { name: 'TypeError', message: /trackHandles backend\.gl must be an object/ })
    assert.throws(() => trackHandles({ device: 'gpu' }), { name: 'TypeError', message: /trackHandles backend\.device must be an object/ })
    assert.throws(() => trackHandles({ device: [] }), { name: 'TypeError', message: /trackHandles backend\.device must be an object/ })
})

test('gaussian-handles check formats unprintable messages safely and trackHandles validates gl/device methods and allocation sizes atomically', () => {
    assert.throws(() => check(false, Symbol('bad')), { name: 'Error', message: /^Symbol\(bad\)$/ })
    assert.throws(() => check(false, Object.create(null)), { name: 'Error', message: /^\[unprintable\]$/ })

    // Atomic validation on partial WebGL2 context: no method is wrapped before failure
    const origCreateFramebuffer = () => ({})
    const partialGl = {
        createFramebuffer: origCreateFramebuffer,
        deleteFramebuffer() {},
    }
    assert.throws(
        () => trackHandles({ gl: partialGl }),
        { name: 'TypeError', message: /missing required WebGL2 method/ },
    )
    assert.equal(partialGl.createFramebuffer, origCreateFramebuffer)

    // Atomic validation on partial WebGPU device: no method is wrapped before failure
    const origCreateBuffer = () => ({ size: 16, destroy() {} })
    const partialDevice = { createBuffer: origCreateBuffer }
    assert.throws(
        () => trackHandles({ device: partialDevice }),
        { name: 'TypeError', message: /missing required WebGPU method/ },
    )
    assert.equal(partialDevice.createBuffer, origCreateBuffer)

    // Full WebGL2 mock: reject invalid bufferData size and overflowing texImage2D dimensions without corrupting bytes
    const texHandle = {}
    const bufHandle = {}
    let reportedBufSize = -1
    const gl = {
        PIXEL_PACK_BUFFER: 1,
        PIXEL_PACK_BUFFER_BINDING: 2,
        BUFFER_SIZE: 3,
        TEXTURE_BINDING_2D: 4,
        RGBA32F: 5,
        RGBA8: 6,
        createFramebuffer: () => ({}),
        deleteFramebuffer() {},
        createTexture: () => texHandle,
        deleteTexture() {},
        createProgram: () => ({}),
        deleteProgram() {},
        createShader: () => ({}),
        deleteShader() {},
        createVertexArray: () => ({}),
        deleteVertexArray() {},
        createBuffer: () => bufHandle,
        deleteBuffer() {},
        fenceSync: () => ({}),
        deleteSync() {},
        bufferData() {},
        texImage2D() {},
        getParameter(param) {
            if (param === 2) return bufHandle
            if (param === 4) return texHandle
            return null
        },
        getBufferParameter() {
            return reportedBufSize
        },
    }
    const glTracker = trackHandles({ gl })
    gl.createBuffer()
    gl.createTexture()
    assert.throws(
        () => gl.bufferData(gl.PIXEL_PACK_BUFFER, 16),
        { name: 'RangeError', message: /invalid WebGL2 buffer size/ },
    )
    reportedBufSize = Number.NaN
    assert.throws(
        () => gl.bufferData(gl.PIXEL_PACK_BUFFER, 16),
        { name: 'RangeError', message: /invalid WebGL2 buffer size/ },
    )
    assert.throws(
        () => gl.texImage2D(0, 0, gl.RGBA32F, -4, 4),
        { name: 'RangeError', message: /invalid WebGL2 texture dimensions/ },
    )
    assert.throws(
        () => gl.texImage2D(0, 0, gl.RGBA32F, 2 ** 30, 2 ** 30),
        { name: 'RangeError', message: /invalid WebGL2 texture dimensions/ },
    )
    assert.equal(glTracker.bytes, 0)

    // WebGPU mock: reject null handle, missing destroy(), and unsafe allocation size before mutating live ledger
    let nextBufferHandle = null
    let nextTextureHandle = null
    const device = {
        createBuffer: () => nextBufferHandle,
        createTexture: () => nextTextureHandle,
    }
    const gpuTracker = trackHandles({ device })
    assert.throws(
        () => device.createBuffer({}),
        { name: 'TypeError', message: /WebGPU createBuffer must return a handle with destroy\(\)/ },
    )
    nextBufferHandle = { size: 64 }
    assert.throws(
        () => device.createBuffer({}),
        { name: 'TypeError', message: /WebGPU createBuffer must return a handle with destroy\(\)/ },
    )
    nextBufferHandle = { size: Number.MAX_SAFE_INTEGER + 1, destroy() {} }
    assert.throws(
        () => device.createBuffer({}),
        { name: 'RangeError', message: /invalid WebGPU allocation size/ },
    )
    nextTextureHandle = { format: 'rgba32float', width: 2 ** 30, height: 2 ** 30, destroy() {} }
    assert.throws(
        () => device.createTexture({}),
        { name: 'RangeError', message: /invalid WebGPU allocation size/ },
    )
    assert.equal(gpuTracker.live.size, 0)
    assert.equal(gpuTracker.bytes, 0)
})

test('gaussian-handles trackHandles skips null WebGL2 handles, keeps failed texImage2D and cumulative overflow atomic, and validates WebGPU texture dimensions', () => {
    const texA = {}
    const texB = {}
    const bufA = {}
    let nextTex = null
    let boundTex = null
    let boundBuf = null
    let reportedBufSize = 64
    let shouldThrowTexImage = false
    const gl = {
        PIXEL_PACK_BUFFER: 1,
        PIXEL_PACK_BUFFER_BINDING: 2,
        BUFFER_SIZE: 3,
        TEXTURE_BINDING_2D: 4,
        RGBA32F: 5,
        RGBA8: 6,
        createFramebuffer: () => null,
        deleteFramebuffer() {},
        createTexture: () => nextTex,
        deleteTexture() {},
        createProgram: () => null,
        deleteProgram() {},
        createShader: () => null,
        deleteShader() {},
        createVertexArray: () => null,
        deleteVertexArray() {},
        createBuffer: () => bufA,
        deleteBuffer() {},
        fenceSync: () => null,
        deleteSync() {},
        bufferData() {},
        texImage2D() {
            if (shouldThrowTexImage) throw new Error('texImage2D failed')
        },
        getParameter(param) {
            if (param === 2) return boundBuf
            if (param === 4) return boundTex
            return null
        },
        getBufferParameter() {
            return reportedBufSize
        },
    }
    const glTracker = trackHandles({ gl })

    // Null WebGL2 create handles (e.g., context loss) must not enter live or increment allocations
    assert.equal(gl.createTexture(), null)
    assert.equal(gl.createFramebuffer(), null)
    assert.equal(glTracker.live.size, 0)
    assert.equal(glTracker.allocations, 0)

    // Unbound PIXEL_PACK_BUFFER (null binding) must not insert null into live
    gl.bufferData(gl.PIXEL_PACK_BUFFER, 64)
    assert.equal(glTracker.live.size, 0)
    assert.equal(glTracker.bytes, 0)

    // Failed gl.texImage2D must not inflate bytes, peak, or allocations
    nextTex = texA
    gl.createTexture()
    boundTex = texA
    shouldThrowTexImage = true
    assert.throws(
        () => gl.texImage2D(0, 0, gl.RGBA32F, 4, 4),
        { name: 'Error', message: /^texImage2D failed$/ },
    )
    assert.equal(glTracker.bytes, 0)
    assert.equal(glTracker.peak, 0)
    assert.equal(glTracker.allocations, 1)

    // Successful texImage2D charges bytes, then cumulative safe-integer overflow rejects atomically
    shouldThrowTexImage = false
    gl.texImage2D(0, 0, gl.RGBA32F, 4, 4)
    assert.equal(glTracker.bytes, 256)
    gl.createBuffer()
    boundBuf = bufA
    reportedBufSize = Number.MAX_SAFE_INTEGER
    assert.throws(
        () => gl.bufferData(gl.PIXEL_PACK_BUFFER, 16),
        { name: 'RangeError', message: /cumulative bytes exceeded safe integer range/ },
    )
    assert.equal(glTracker.live.has(bufA), true)
    assert.equal(glTracker.bytes, 256)
    assert.equal(glTracker.peak, 256)

    // Re-allocating an existing texture updates live atomically when total stays safe
    nextTex = texB
    gl.createTexture()
    boundTex = texB
    gl.texImage2D(0, 0, gl.RGBA8, 2, 2)
    assert.equal(glTracker.bytes, 272)

    // WebGPU createTexture rejects negative or fractional dimensions and cumulative safe-integer overflow
    let nextBuf = { size: Number.MAX_SAFE_INTEGER - 8, destroy() {} }
    let nextGpuTex = { format: 'rgba32float', width: -4, height: -4, destroy() {} }
    const device = {
        createBuffer: () => nextBuf,
        createTexture: () => nextGpuTex,
    }
    const gpuTracker = trackHandles({ device })
    assert.throws(
        () => device.createTexture({}),
        { name: 'RangeError', message: /invalid WebGPU texture dimensions/ },
    )
    nextGpuTex = { format: 'rgba32float', width: 1.5, height: 2, destroy() {} }
    assert.throws(
        () => device.createTexture({}),
        { name: 'RangeError', message: /invalid WebGPU texture dimensions/ },
    )
    assert.equal(gpuTracker.live.size, 0)

    device.createBuffer({})
    assert.equal(gpuTracker.bytes, Number.MAX_SAFE_INTEGER - 8)
    nextBuf = { size: 16, destroy() {} }
    assert.throws(
        () => device.createBuffer({}),
        { name: 'RangeError', message: /cumulative bytes exceeded safe integer range/ },
    )
    assert.equal(gpuTracker.live.size, 1)
    assert.equal(gpuTracker.bytes, Number.MAX_SAFE_INTEGER - 8)
})

test('scene-geometry helpers validate renderer, options, and cubemap arguments', async () => {
    await assert.rejects(() => loadSceneTriangles(null), /renderer/i)
    await assert.rejects(
        () => loadSceneTriangles({
            loadOBJFromString: async () => null,
            loadGLTFFromString: async () => ({ success: true, vertexCount: 3 }),
        }),
        /complete triangle|result/i
    )
    assert.throws(() => instanceGeometry(null), /renderer/i)
    assert.throws(
        () => instanceGeometry({ sceneTree: { getMeshNodes: () => [] } }, 'yes'),
        /includePlane|boolean/i
    )
    await assert.rejects(() => replaceDuringExport(null, {}, async () => {}, []), /renderer/i)
    await assert.rejects(
        () => replaceDuringExport({ sceneRenderer: { renderCubemapFace: async () => {} } }, {}, 'bad', new Array(6)),
        /prepare|function/i
    )
    await assert.rejects(
        () => replaceDuringExport({ sceneRenderer: { renderCubemapFace: async () => {} } }, {}, async () => {}, []),
        /original|6/i
    )
})

test('scene-geometry rejects array renderers, formats null-proto/Symbol errors safely, and rejects fake/detached face buffers', async () => {
    const nullProto = Object.create(null)
    const throwing = { toString() { throw new Error('boom') } }
    const arrayLoader = Object.assign([], {
        loadOBJFromString: async () => ({ success: true, vertexCount: 3 }),
        loadGLTFFromString: async () => ({ success: true, vertexCount: 3 }),
    })
    await assert.rejects(
        () => loadSceneTriangles(arrayLoader),
        { name: 'TypeError', message: /loadSceneTriangles requires a renderer with loadOBJFromString and loadGLTFFromString/ },
    )
    await assert.rejects(
        () => loadSceneTriangles({
            loadOBJFromString: async () => ({ success: false, error: nullProto }),
            loadGLTFFromString: async () => ({ success: true, vertexCount: 3 }),
        }),
        { name: 'Error', message: /^\[unprintable\]$/ },
    )
    await assert.rejects(
        () => loadSceneTriangles({
            loadOBJFromString: async () => ({ success: false, error: throwing }),
            loadGLTFFromString: async () => ({ success: true, vertexCount: 3 }),
        }),
        { name: 'Error', message: /^\[unprintable\]$/ },
    )
    await assert.rejects(
        () => loadSceneTriangles({
            loadOBJFromString: async () => ({ success: false, error: Symbol('objErr') }),
            loadGLTFFromString: async () => ({ success: true, vertexCount: 3 }),
        }),
        { name: 'Error', message: /^Symbol\(objErr\)$/ },
    )

    const arraySceneTree = Object.assign([], { sceneTree: { getMeshNodes: () => [] } })
    assert.throws(
        () => instanceGeometry(arraySceneTree),
        { name: 'TypeError', message: /instanceGeometry requires a renderer with sceneTree\.getMeshNodes/ },
    )
    assert.throws(
        () => instanceGeometry({ sceneTree: Object.assign([], { getMeshNodes: () => [] }) }),
        { name: 'TypeError', message: /instanceGeometry requires a renderer with sceneTree\.getMeshNodes/ },
    )

    const validFaces = Array.from({ length: 6 }, () => new Uint8Array(4))
    const arrayExportRenderer = Object.assign([], { sceneRenderer: { renderCubemapFace: async () => {} } })
    await assert.rejects(
        () => replaceDuringExport(arrayExportRenderer, {}, async () => {}, validFaces),
        { name: 'TypeError', message: /replaceDuringExport requires a renderer with sceneRenderer\.renderCubemapFace/ },
    )
    await assert.rejects(
        () => replaceDuringExport({ sceneRenderer: Object.assign([], { renderCubemapFace: async () => {} }) }, {}, async () => {}, validFaces),
        { name: 'TypeError', message: /replaceDuringExport requires a renderer with sceneRenderer\.renderCubemapFace/ },
    )

    const fakeFaces = Array.from({ length: 6 }, () => ({ length: 4 }))
    await assert.rejects(
        () => replaceDuringExport({ sceneRenderer: { renderCubemapFace: async () => {} } }, {}, async () => {}, fakeFaces),
        { name: 'TypeError', message: /replaceDuringExport requires original\[0\] to be a face buffer/ },
    )
    const bigintFaces = Array.from({ length: 6 }, () => new BigInt64Array(4))
    await assert.rejects(
        () => replaceDuringExport({ sceneRenderer: { renderCubemapFace: async () => {} } }, {}, async () => {}, bigintFaces),
        { name: 'TypeError', message: /replaceDuringExport requires original\[0\] to be a face buffer/ },
    )
    const detachedFace = new Uint8Array(4)
    structuredClone(detachedFace.buffer, { transfer: [detachedFace.buffer] })
    const detachedFaces = [detachedFace, ...validFaces.slice(1)]
    await assert.rejects(
        () => replaceDuringExport({ sceneRenderer: { renderCubemapFace: async () => {} } }, {}, async () => {}, detachedFaces),
        { name: 'TypeError', message: /replaceDuringExport original\[0\] must not use a detached ArrayBuffer/ },
    )
})

test('scene-geometry instanceGeometry and replaceDuringExport validate mesh nodes, world matrices, sparse faces, cubemap frames, and readPixels', async () => {
    assert.throws(
        () => instanceGeometry({ sceneTree: { getMeshNodes: () => 'not-array' } }),
        { name: 'TypeError', message: /sceneTree\.getMeshNodes\(\) must return an array/ },
    )
    const sparseNodes = new Array(2)
    sparseNodes[1] = { meshType: 'cone', getWorldMatrix: () => new Float32Array(16) }
    assert.throws(
        () => instanceGeometry({ sceneTree: { getMeshNodes: () => sparseNodes } }),
        { name: 'RangeError', message: /must not contain sparse holes/ },
    )

    // Atomic validation: failing second node must not leave first node mutated
    const goodNode = { meshType: 'cone', getWorldMatrix: () => new Float32Array(16) }
    const noMethodNode = { meshType: 'grid' }
    assert.throws(
        () => instanceGeometry({ sceneTree: { getMeshNodes: () => [goodNode, noMethodNode] } }),
        { name: 'TypeError', message: /mesh node 1 requires getWorldMatrix\(\)/ },
    )
    assert.equal(Object.hasOwn(goodNode, 'instances'), false)

    const detachedMat = new Float32Array(16)
    structuredClone(detachedMat.buffer, { transfer: [detachedMat.buffer] })
    assert.throws(
        () => instanceGeometry({ sceneTree: { getMeshNodes: () => [{ meshType: 'cone', getWorldMatrix: () => detachedMat }] } }),
        { name: 'TypeError', message: /worldMatrix must not use a detached ArrayBuffer/ },
    )
    assert.throws(
        () => instanceGeometry({ sceneTree: { getMeshNodes: () => [{ meshType: 'cone', getWorldMatrix: () => new Float32Array(9) }] } }),
        { name: 'RangeError', message: /16-element numeric buffer/ },
    )
    const sparseMat = new Array(16).fill(0)
    delete sparseMat[3]
    assert.throws(
        () => instanceGeometry({ sceneTree: { getMeshNodes: () => [{ meshType: 'cone', getWorldMatrix: () => sparseMat }] } }),
        { name: 'RangeError', message: /worldMatrix must not contain sparse holes/ },
    )
    const nanMat = new Float32Array(16)
    nanMat[5] = Number.NaN
    assert.throws(
        () => instanceGeometry({ sceneTree: { getMeshNodes: () => [{ meshType: 'cone', getWorldMatrix: () => nanMat }] } }),
        { name: 'RangeError', message: /worldMatrix\[5\] must be a finite number/ },
    )

    const validMat = new Float32Array(16)
    validMat[0] = 1
    const okNode = { meshType: 'cone', getWorldMatrix: () => validMat }
    assert.equal(instanceGeometry({ sceneTree: { getMeshNodes: () => [okNode] } }), 1)
    assert.equal(okNode.instances.length, 1)
    assert.equal(okNode.instances[0].worldMatrix[0], 1)

    const validFaces = Array.from({ length: 6 }, () => new Uint8Array([1, 2, 3, 4]))
    const sparseFace = new Array(4)
    sparseFace[0] = 1
    await assert.rejects(
        () => replaceDuringExport(
            { sceneRenderer: { renderCubemapFace: async () => {} }, renderCubemap: async () => [] },
            {},
            async () => {},
            [sparseFace, ...validFaces.slice(1)],
        ),
        { name: 'RangeError', message: /original\[0\] must not contain sparse holes/ },
    )

    // Missing renderCubemap rejected upfront without touching sceneRenderer.renderCubemapFace
    const origDrawFace = async () => {}
    const sr = { renderCubemapFace: origDrawFace }
    await assert.rejects(
        () => replaceDuringExport({ sceneRenderer: sr }, {}, async () => {}, validFaces),
        { name: 'TypeError', message: /requires renderer\.renderCubemap\(\)/ },
    )
    assert.equal(sr.renderCubemapFace, origDrawFace)

    // Non-array, sparse, or bad-data cubemap frames rejected cleanly
    await assert.rejects(
        () => replaceDuringExport(
            { sceneRenderer: { renderCubemapFace: async () => {} }, renderCubemap: async () => null },
            {},
            async () => {},
            validFaces,
        ),
        { name: 'Error', message: /loaded mesh changed within a cubemap/ },
    )
    const sparseFrames = new Array(6)
    sparseFrames[1] = { data: new Uint8Array([1, 2, 3, 4]) }
    await assert.rejects(
        () => replaceDuringExport(
            { sceneRenderer: { renderCubemapFace: async () => {} }, renderCubemap: async () => sparseFrames },
            {},
            async () => {},
            validFaces,
        ),
        { name: 'TypeError', message: /cubemap frames\[0\] must not be sparse/ },
    )
    const badFrameData = Array.from({ length: 6 }, () => ({ data: { length: 4 } }))
    await assert.rejects(
        () => replaceDuringExport(
            { sceneRenderer: { renderCubemapFace: async () => {} }, renderCubemap: async () => badFrameData },
            {},
            async () => {},
            validFaces,
        ),
        { name: 'TypeError', message: /cubemap frames\[0\]\.data must be a face buffer/ },
    )

    // Missing renderer.render, missing backend.readPixels, and bad readPixels data rejected cleanly after cubemap pass
    const makePassingCubemapRenderer = (extra = {}) => {
        const sceneRenderer = {
            async renderCubemapFace() {},
            ...(extra.sceneRenderer || {}),
        }
        return {
            sceneRenderer,
            loadOBJFromString: async () => ({ success: true, vertexCount: 3 }),
            async renderCubemap() {
                for (let i = 0; i < 6; i++) await sceneRenderer.renderCubemapFace()
                return Array.from({ length: 6 }, () => ({ data: new Uint8Array([1, 2, 3, 4]) }))
            },
            ...extra.renderer,
        }
    }
    await assert.rejects(
        () => replaceDuringExport(makePassingCubemapRenderer(), {}, async () => {}, validFaces),
        { name: 'TypeError', message: /requires renderer\.render\(\)/ },
    )
    await assert.rejects(
        () => replaceDuringExport(
            makePassingCubemapRenderer({ renderer: { render: async () => {} } }),
            {},
            async () => {},
            validFaces,
        ),
        { name: 'TypeError', message: /requires sceneRenderer\.backend\.readPixels\(\)/ },
    )
    await assert.rejects(
        () => replaceDuringExport(
            makePassingCubemapRenderer({
                renderer: { render: async () => {} },
                sceneRenderer: { backend: { readPixels: async () => ({ data: null }) } },
            }),
            {},
            async () => {},
            validFaces,
        ),
        { name: 'TypeError', message: /readPixels data must be a face buffer/ },
    )
})

test('seeded-draw-log-hooks load validates url, nextLoad, and loaded source result', async () => {
    await assert.rejects(() => seededDrawLogLoad(null, {}, async () => ({})), /url|string/i)
    await assert.rejects(() => seededDrawLogLoad('file:///x.js', {}, null), /nextLoad|function/i)
    await assert.rejects(
        () => seededDrawLogLoad('file:///repo/shaders/src/lang/draws.js', {}, async () => null),
        /result|source/i
    )
})

test('seeded-draw-log-hooks load rejects NUL-byte URLs and detached ArrayBuffer/TypedArray sources', async () => {
    await assert.rejects(
        () => seededDrawLogLoad('file:///repo/\0draws.js', {}, async () => ({})),
        { name: 'TypeError', message: /seeded-draw-log-hooks load requires a non-empty url string without NUL bytes/ },
    )
    const detachedAb = new ArrayBuffer(8)
    structuredClone(detachedAb, { transfer: [detachedAb] })
    await assert.rejects(
        () => seededDrawLogLoad('file:///repo/shaders/src/lang/draws.js', {}, async () => ({ source: detachedAb })),
        { name: 'TypeError', message: /seeded-draw-log-hooks load source buffer must not be detached/ },
    )
    const detachedView = new Uint8Array(8)
    structuredClone(detachedView.buffer, { transfer: [detachedView.buffer] })
    await assert.rejects(
        () => seededDrawLogLoad('file:///repo/shaders/src/lang/draws.js', {}, async () => ({ source: detachedView })),
        { name: 'TypeError', message: /seeded-draw-log-hooks load source buffer must not be detached/ },
    )
})
