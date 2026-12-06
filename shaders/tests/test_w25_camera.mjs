#!/usr/bin/env node
/**
 * CPU-only unit tests for the program-camera check: verifies all five camera
 * renderers declare noisemaker/program-camera@1, expose the program-camera
 * inputs in world/degree units with vector3 controls, read VIEW_GLOBALS in both
 * GLSL and WGSL, reject an own-camera mutation fixture, keep cameraPosition
 * non-aliased, and integrate with waves.json expectedFailures.camera.
 *
 *   node --test shaders/tests/test_w25_camera.mjs
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    CAMERA_RENDERER_SPECS,
    REPO_ROOT,
    auditCameraCatalog,
    auditCameraRenderer,
    createLegacy1xMeshRenderEffect,
    createOwnCameraMutationEffect,
    evaluateCameraFailures,
} from '../../scripts/lib/w25-camera.mjs'
import { CAMERA_RENDERER_IDS, readW25Waves } from '../../scripts/lib/w25-waves.mjs'
import { resolveParamAliases } from '../src/lang/paramAliases.js'
import { migrate } from '../src/lang/migration.js'

test('all five catalog camera renderers satisfy the program camera contract', () => {
    assert.deepEqual(Object.keys(CAMERA_RENDERER_SPECS).sort(), [...CAMERA_RENDERER_IDS].sort())
    const audit = auditCameraCatalog(REPO_ROOT)
    assert.equal(audit.ok, true, `camera catalog audit failed: ${JSON.stringify(Object.fromEntries(audit.results))}`)
    assert.deepEqual(audit.failingIds, [])
})

test('render/renderLit3d cameraPosition is not registered as a deprecated param alias', () => {
    const kwargs = { cameraPosition: [0, 0.5, 1] }
    const diag = []
    resolveParamAliases('render.renderLit3d', kwargs, diag)
    assert.ok(Object.hasOwn(kwargs, 'cameraPosition'), 'cameraPosition must not be silently renamed by paramAliases')
    assert.equal(diag.length, 0, 'no alias rewrite diagnostic should fire for cameraPosition')
})

test('own-camera mutation fixture fails the camera contract audit', () => {
    const mutation = createOwnCameraMutationEffect()
    const audit = auditCameraRenderer('user/ownCameraMutation', {
        definition: mutation,
        shaders: mutation.shaders,
    })
    assert.equal(audit.ok, false, 'own-camera mutation must fail the camera check')
    assert.ok(audit.problems.some(p => p.includes('noisemaker/program-camera@1')), `expected capability failure, got ${JSON.stringify(audit.problems)}`)
    assert.ok(audit.problems.some(p => p.includes('viewMatrix')), `expected VIEW_GLOBALS failure, got ${JSON.stringify(audit.problems)}`)
})

test('legacy 1.x meshRender reference fixture fails the camera contract audit', () => {
    const legacy = createLegacy1xMeshRenderEffect()
    const audit = auditCameraRenderer('render/meshRender', {
        definition: legacy,
        shaders: legacy.shaders,
    })
    assert.equal(audit.ok, false, 'legacy 1.x meshRender must fail the 2.x camera check')
    assert.ok(audit.problems.some(p => p.includes('noisemaker/program-camera@1')))
    assert.ok(audit.problems.some(p => p.includes('rotateX')))
    assert.ok(audit.problems.some(p => p.includes('clipPos.y flip')))
})

test('camera migration rules are idempotent across all five camera renderers', () => {
    const programs = [
        'search synth, points, render\nsolid().pointsEmit().pointsRender(viewMode: perspective, rotateX: 0.5, posX: 10).write(o0)\nrender(o0)',
        'search synth, points, render\nsolid().pointsEmit().pointsBillboardRender(viewMode: ortho, rotateY: 0.4, focalDistance: 80).write(o0)\nrender(o0)',
        'search synth, synth3d, render\nheightmap3d(heightTex: solid()).renderLandscape3d(viewMode: perspective, rotateZ: 0.2, zoom: 1.5).write(o0)\nrender(o0)',
        'search render\nmeshLoader().meshRender(offsetX: 0.2, rotateX: 30, rotateY: -20, posX: 0.5, viewScale: 1.5).write(o0)\nrender(o0)',
        'search synth3d, render\nnoise3d().renderLit3d(cameraPosition: [0.3, 0.2, 0.9], orbitSpeed: 2).write(o0)\nrender(o0)',
    ]
    for (const src of programs) {
        const once = migrate(src)
        assert.equal(once.changed, true, src)
        const twice = migrate(once.source)
        assert.equal(twice.changed, false, `idempotence failed for ${once.source}`)
        assert.equal(twice.source, once.source)
    }
})

test('ratchet evaluation accepts listed expectedFailures.camera and rejects unexpected failures', () => {
    const liveWave = readW25Waves(REPO_ROOT)
    assert.ok(liveWave, 'wave file must exist')
    const sampleWave = {
        ...liveWave,
        expectedFailures: {
            ...liveWave.expectedFailures,
            camera: ['render/meshRender'],
        },
    }
    assert.equal(evaluateCameraFailures(['render/meshRender'], REPO_ROOT, sampleWave).ok, true)
    const unexpected = evaluateCameraFailures(['render/meshRender', 'render/renderLit3d'], REPO_ROOT, sampleWave)
    assert.equal(unexpected.ok, false)
    assert.deepEqual(unexpected.unexpected, ['render/renderLit3d'])
    assert.deepEqual(unexpected.expected, ['render/meshRender'])
})
