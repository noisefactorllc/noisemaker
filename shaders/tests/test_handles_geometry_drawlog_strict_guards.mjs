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

test('seeded-draw-log-hooks load validates url, nextLoad, and loaded source result', async () => {
    await assert.rejects(() => seededDrawLogLoad(null, {}, async () => ({})), /url|string/i)
    await assert.rejects(() => seededDrawLogLoad('file:///x.js', {}, null), /nextLoad|function/i)
    await assert.rejects(
        () => seededDrawLogLoad('file:///repo/shaders/src/lang/draws.js', {}, async () => null),
        /result|source/i
    )
})
