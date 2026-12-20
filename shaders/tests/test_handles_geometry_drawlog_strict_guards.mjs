import test from 'node:test'
import assert from 'node:assert/strict'

import { trackHandles } from './helpers/gaussian-handles.mjs'
import {
    loadSceneTriangles,
    instanceGeometry,
    replaceDuringExport,
} from './helpers/scene-geometry.mjs'
import { load as seededDrawLogLoad } from './seeded-draw-log-hooks.mjs'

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
