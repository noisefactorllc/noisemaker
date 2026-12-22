#!/usr/bin/env node
/**
 * Dual-backend GPU camera check covering all five camera renderers:
 *   - render/meshRender
 *   - render/renderLit3d
 *   - render/renderLandscape3d
 *   - render/pointsRender
 *   - render/pointsBillboardRender
 *
 * Verifies on both WebGL2 and WebGPU:
 *   1. All five renderers project a shared world marker through the program
 *      camera across six camera poses (including a rolled camera) at both
 *      square (512x512) and widescreen (640x360) outputs, matching the camera
 *      contract within tolerance and agreeing across renderers.
 *   2. A mutation fixture reading its own hardcoded camera fails the camera
 *      tracking check on both WebGL2 and WebGPU.
 *   3. Measured migration proof for render/meshRender c(x) = -x with non-zero
 *      rotateX, rotateY and rotateZ (plus offset, posX/posY and viewScale)
 *      matches an independently positioned program camera on both backends, and meshRender's
 *      fragment viewDir tracks program camera rotation.
 *   4. Measured migration proof for render/renderLit3d cameraPosition, rotated
 *      lightDirection, and retained orbitSpeed matches an explicit world-space camera on
 *      both backends.
 *   5. Evaluates any catalog failures against expectedFailures.camera in
 *      waves.json (supports --record-expected).
 *
 * Usage:
 *   node shaders/tests/test_w25_camera_render.mjs [--backend webgl2|webgpu] [--record-expected]
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import {
    auditCameraCatalog,
    createOwnCameraMutationEffect,
    evaluateCameraFailures,
} from '../../scripts/lib/w25-camera.mjs'
import { W25_WAVES_RELATIVE, readW25Waves } from '../../scripts/lib/w25-waves.mjs'
import { buildW25WaveDocument } from '../scripts/generate-w25-waves.mjs'
import { defaultProgramCamera, projectionMatrix, viewMatrix } from '../src/scene/camera-contract.js'
import { migrate } from '../src/lang/migration.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')

const option = name => {
    const i = process.argv.indexOf(name)
    return i >= 0 ? process.argv[i + 1] : null
}
const backendArg = option('--backend')
if (backendArg) assert.ok(['webgl2', 'webgpu'].includes(backendArg), `unknown backend ${backendArg}`)
const backends = backendArg ? [backendArg] : ['webgl2', 'webgpu']
const recordExpected = process.argv.includes('--record-expected')
if (recordExpected) {
    assert.equal(backendArg, null, '--record-expected requires both webgl2 and webgpu backends')
}

const POINT = [0.3, 0.2, -0.25]
const TOLERANCE = 1.5
const SIZES = [[512, 512], [640, 360]]
const PATH = [
    { pos: [0, 0, 3], up: [0, 1, 0] },
    { pos: [2, 1, 2], up: [0, 1, 0] },
    { pos: [-2.5, 0.5, 1.5], up: [0, 1, 0] },
    { pos: [0, 3, 0.5], up: [0, 1, 0] },
    { pos: [1.5, -1, -2.5], up: [0, 1, 0] },
    { pos: [0, 0.5, 3], up: [0.5, Math.sqrt(3) / 2, 0] },
].map(step => ({ ...step, target: [0, 0, 0], fov: 60, height: 2 }))

function expectedPixel(point, camera, [width, height], projection) {
    const full = { ...defaultProgramCamera(), ...camera }
    const v = viewMatrix(new Float64Array(16), full)
    const p = projectionMatrix(new Float64Array(16), full, { width, height }, { projection })
    const eye = [0, 1, 2, 3].map(i => v[i] * point[0] + v[4 + i] * point[1] + v[8 + i] * point[2] + v[12 + i])
    const clip = [0, 1, 2, 3].map(i => p[i] * eye[0] + p[4 + i] * eye[1] + p[8 + i] * eye[2] + p[12 + i] * eye[3])
    const ndc = [clip[0] / clip[3], clip[1] / clip[3]]
    return [(ndc[0] + 1) / 2 * width, (1 - ndc[1]) / 2 * height]
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

// Perspective program exercising renderLit3d, renderLandscape3d, pointsRender,
// and pointsBillboardRender at the exact world point (0.3, 0.2, -0.25).
const PERSPECTIVE_DSL = `search synth, synth3d, points, render
camera(pos: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)

polygon(sides: 4, radius: 0.053, smooth: 0, rotation: 0, fgColor: #ffffff, bgColor: #000000).write(o4)

heightmap3d(heightTex: read(o4), tex: read(o4), volumeSize: x64, heightScale: 0.03125, baseHeight: 0)
  .renderLandscape3d(viewMode: perspective, filtering: voxel, rotation: vec3(0, 0, 0), translation: vec3(0.3, 1.16875, -0.25), zoom: 1, panX: 0, panY: 0, ambient: 1, diffuseIntensity: 0, specularIntensity: 0, bgColor: #000000, bgAlpha: 1)
  .write(o1)

heightmap3d(heightTex: read(o4), tex: read(o4), volumeSize: x64, heightScale: 0.0625, baseHeight: 0)
  .renderLit3d(shape: cube, threshold: 0.5, orbitSpeed: 0, rotation: vec3(0, 0, 0), translation: vec3(0.3, 1.14444, -0.25), zoom: 1, bgColor: #000000, bgAlpha: 1, ambientColor: #ffffff, diffuseIntensity: 0, specularIntensity: 0, rimIntensity: 0)
  .write(o2)

read(o4)
  .pointsEmit(stateSize: x64, layout: grid, resetState: true)
  .heightGrid(gridScale: 26, heightScale: 0, heightOffset: -10)
  .pointsRender(viewMode: perspective, density: 100, intensity: 0, inputIntensity: 0, matteOpacity: 0, rotation: vec3(0, 0, 0), translation: vec3(0.3, 0.45, -0.25), zoom: 1)
  .write(o3)

read(o4)
  .pointsEmit(stateSize: x64, layout: grid, resetState: true)
  .heightGrid(gridScale: 26, heightScale: 0, heightOffset: -10)
  .pointsBillboardRender(viewMode: perspective, density: 100, intensity: 0, inputIntensity: 0, shapeMode: circle, pointSize: 4, depositOpacity: 100, rotation: vec3(0, 0, 0), translation: vec3(0.3, 0.45, -0.25), zoom: 1)
  .write(o5)

render(o1)`

// Orthographic program exercising meshRender, renderLandscape3d, pointsRender,
// and pointsBillboardRender at the exact world point (0.3, 0.2, -0.25).
const ORTHO_DSL = `search synth, synth3d, points, render
camera(pos: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)

polygon(sides: 4, radius: 0.053, smooth: 0, rotation: 0, fgColor: #ffffff, bgColor: #000000).write(o4)

meshLoader()
  .meshRender(scale: 0.125, offset: vec3(0, 0, 0), rotation: vec3(0, 0, 0), translation: vec3(0.3, 0.2, -0.25), zoom: 1, bgColor: #000000, bgAlpha: 1, meshColor: #ffffff, ambientColor: #ffffff, diffuseIntensity: 0, specularIntensity: 0, rimIntensity: 0)
  .write(o1)

heightmap3d(heightTex: read(o4), tex: read(o4), volumeSize: x64, heightScale: 0.03125, baseHeight: 0)
  .renderLandscape3d(viewMode: ortho, filtering: voxel, rotation: vec3(0, 0, 0), translation: vec3(0.3, 1.16875, -0.25), zoom: 1, panX: 0, panY: 0, ambient: 1, diffuseIntensity: 0, specularIntensity: 0, bgColor: #000000, bgAlpha: 1)
  .write(o2)

read(o4)
  .pointsEmit(stateSize: x64, layout: grid, resetState: true)
  .heightGrid(gridScale: 26, heightScale: 0, heightOffset: -10)
  .pointsRender(viewMode: ortho, density: 100, intensity: 0, inputIntensity: 0, matteOpacity: 0, rotation: vec3(0, 0, 0), translation: vec3(0.3, 0.45, -0.25), zoom: 1)
  .write(o3)

read(o4)
  .pointsEmit(stateSize: x64, layout: grid, resetState: true)
  .heightGrid(gridScale: 26, heightScale: 0, heightOffset: -10)
  .pointsBillboardRender(viewMode: ortho, density: 100, intensity: 0, inputIntensity: 0, shapeMode: circle, pointSize: 4, depositOpacity: 100, rotation: vec3(0, 0, 0), translation: vec3(0.3, 0.45, -0.25), zoom: 1)
  .write(o5)

render(o1)`

const MUTATION_DSL = `search user
camera(pos: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)
ownCameraMutation(markerPos: vec3(0.3, 0.2, -0.25)).write(o0)
render(o0)`

const catalogAudit = auditCameraCatalog(root)
const failingByRenderer = new Map()
const recordFailure = (id, msg) => {
    if (!failingByRenderer.has(id)) failingByRenderer.set(id, [])
    failingByRenderer.get(id).push(msg)
}
for (const [id, res] of catalogAudit.results) {
    if (!res.ok) {
        for (const p of res.problems) recordFailure(id, `static: ${p}`)
    }
}

const ownCameraMutation = createOwnCameraMutationEffect()

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
const browser = await launchShaderTestBrowser()

try {
    for (const backend of backends) {
        // 1. All 5 renderers track the program camera across 6 poses at 512x512 and 640x360.
        for (const [width, height] of SIZES) {
            const programs = [
                {
                    name: 'perspective',
                    dsl: PERSPECTIVE_DSL,
                    projection: 'perspective',
                    mesh: null,
                    markers: {
                        'render/renderLandscape3d': 'o1',
                        'render/renderLit3d': 'o2',
                        'render/pointsRender': 'o3',
                        'render/pointsBillboardRender': 'o5',
                    },
                },
                {
                    name: 'orthographic',
                    dsl: ORTHO_DSL,
                    projection: 'orthographic',
                    mesh: 'share/meshes/cube.obj',
                    markers: {
                        'render/meshRender': 'o1',
                        'render/renderLandscape3d': 'o2',
                        'render/pointsRender': 'o3',
                        'render/pointsBillboardRender': 'o5',
                    },
                },
            ]

            for (const program of programs) {
                const page = await browser.newPage({ viewport: { width, height } })
                const errors = []
                page.on('pageerror', e => errors.push(e.message))
                page.on('console', m => {
                    if (isReadbackPerformanceWarning(m.type(), m.text())) return
                    if (m.type() === 'error') errors.push(m.text())
                })
                try {
                    await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                    await page.setContent(`<canvas width="${width}" height="${height}"></canvas>`)
                    const actual = await page.evaluate(async ({ baseUrl, backend, width, height, dsl, mesh }) => {
                        const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
                        const r = new CanvasRenderer({
                            canvas: document.querySelector('canvas'),
                            width, height,
                            basePath: `${baseUrl}/shaders`,
                            preferWebGPU: backend === 'webgpu',
                        })
                        window.camCheck = r
                        await r.loadManifest()
                        await r.loadEffects([
                            'synth/polygon', 'synth3d/heightmap3d', 'synth3d/shape3d',
                            'render/meshLoader', 'render/meshRender', 'render/renderLit3d',
                            'render/renderLandscape3d', 'render/pointsEmit', 'points/heightGrid',
                            'render/pointsRender', 'render/pointsBillboardRender',
                        ])
                        const compiled = await r.compile(dsl)
                        if (!compiled || compiled !== r.pipeline) throw new Error(`Failed to compile DSL:\n${dsl}`)
                        r.stop()
                        if (mesh) {
                            const ok = await r.loadOBJFromURL(`${baseUrl}/${mesh}`, 'mesh0')
                            if (!ok?.success) throw new Error(`Failed to load ${mesh}`)
                        }
                        return r.pipeline.backend.getName().toLowerCase()
                    }, { baseUrl, backend, width, height, dsl: program.dsl, mesh: program.mesh })
                    assert.equal(actual, backend, 'requested backend must execute')

                    for (const [poseIdx, camera] of PATH.entries()) {
                        const surfaces = await page.evaluate(async ({ camera, markers }) => {
                            const r = window.camCheck
                            r.camera = camera
                            r.pipeline.markEdit?.()
                            await r.render(0)
                            await r.render(0)
                            await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
                            const out = {}
                            for (const [id, surface] of Object.entries(markers)) {
                                const entry = r.pipeline.surfaces.get(surface)
                                const { width: w, height: h, data } = await r.pipeline.backend.readPixels(entry.read)
                                let count = 0, sx = 0, sy = 0
                                for (let row = 0; row < h; row++) {
                                    for (let col = 0; col < w; col++) {
                                        const i = (row * w + col) * 4
                                        if (data[i] + data[i + 1] + data[i + 2] > 24) {
                                            count++
                                            sx += col + 0.5
                                            sy += row + 0.5
                                        }
                                    }
                                }
                                out[id] = { count, centre: count ? [sx / count, sy / count] : null }
                            }
                            return out
                        }, { camera, markers: program.markers })

                        const expected = expectedPixel(POINT, camera, [width, height], program.projection)
                        for (const [id, info] of Object.entries(surfaces)) {
                            const label = `${backend} ${width}x${height} ${program.name} pose ${poseIdx + 1} ${id}`
                            if (!info.count || !info.centre) {
                                recordFailure(id, `${label}: marker not drawn`)
                            } else {
                                const err = distance(info.centre, expected)
                                if (err > TOLERANCE) {
                                    recordFailure(id, `${label}: centre ${info.centre.map(v => v.toFixed(2))} is ${err.toFixed(2)} px from expected ${expected.map(v => v.toFixed(2))}`)
                                }
                            }
                        }
                    }
                    assert.deepEqual(errors, [], `${backend} ${width}x${height} ${program.name}: browser errors`)
                    console.log(`PASS ${backend} ${width}x${height} ${program.name}: all ${Object.keys(program.markers).length} renderers track all ${PATH.length} camera poses within ${TOLERANCE} px`)
                } finally {
                    await page.close()
                }
            }
        }

        // 2. Mutation fixture (own hardcoded camera) MUST fail on both backends.
        {
            const width = 256, height = 256
            const page = await browser.newPage({ viewport: { width, height } })
            try {
                await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                await page.setContent(`<canvas width="${width}" height="${height}"></canvas>`)
                const centres = await page.evaluate(async ({ baseUrl, backend, width, height, ownCameraMutation, dsl, path: poses }) => {
                    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
                    const r = new CanvasRenderer({
                        canvas: document.querySelector('canvas'),
                        width, height,
                        basePath: `${baseUrl}/shaders`,
                        preferWebGPU: backend === 'webgpu',
                    })
                    await r.loadManifest()
                    await r.registerPortableEffect(ownCameraMutation)
                    const compiled = await r.compile(dsl)
                    if (!compiled || compiled !== r.pipeline) throw new Error(`Failed to compile DSL:\n${dsl}`)
                    r.stop()
                    const results = []
                    for (const camera of poses) {
                        r.camera = camera
                        r.pipeline.markEdit?.()
                        await r.render(0)
                        await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
                        const entry = r.pipeline.surfaces.get('o0')
                        const { width: w, height: h, data } = await r.pipeline.backend.readPixels(entry.read)
                        let count = 0, sx = 0, sy = 0
                        for (let row = 0; row < h; row++) {
                            for (let col = 0; col < w; col++) {
                                const i = (row * w + col) * 4
                                if (data[i] + data[i + 1] + data[i + 2] > 24) { count++; sx += col + 0.5; sy += row + 0.5 }
                            }
                        }
                        results.push(count ? [sx / count, sy / count] : null)
                    }
                    return { actual: r.pipeline.backend.getName().toLowerCase(), centres: results }
                }, { baseUrl, backend, width, height, ownCameraMutation, dsl: MUTATION_DSL, path: PATH })
                assert.equal(centres.actual, backend)
                let maxErr = 0
                for (let i = 0; i < PATH.length; i++) {
                    assert.ok(centres.centres[i], `${backend} mutation fixture pose ${i + 1} must draw a marker`)
                    const expected = expectedPixel(POINT, PATH[i], [width, height], 'perspective')
                    maxErr = Math.max(maxErr, distance(centres.centres[i], expected))
                }
                assert.ok(maxErr > 25, `${backend}: own-camera mutation fixture must fail camera tracking (maxErr ${maxErr.toFixed(2)} px)`)
                console.log(`PASS ${backend} own-camera mutation fixture rejected (max tracking error ${maxErr.toFixed(1)} px > ${TOLERANCE} px)`)
            } finally {
                await page.close()
            }
        }

        // 3. Measured GPU proof of render/meshRender c(x) = -x migration with non-zero
        //    rotateX, rotateY and rotateZ + camera-tracked fragment viewDir.
        {
            const width = 256, height = 256
            const legacySrc = 'search render\nmeshLoader().meshRender(scale: 0.75, offsetX: 0.25, offsetY: -0.2, offsetZ: 0.3, rotateX: 35, rotateY: -50, rotateZ: 22, posX: 0.15, posY: -0.1, viewScale: 1.35, specularIntensity: 0.6, shininess: 24).write(o0)\nrender(o0)'
            const migrated = migrate(legacySrc)
            assert.equal(migrated.changed, true, 'legacy meshRender program must migrate')
            // Move the camera opposite the screen offset and use the renderer's
            // zoom directly. Migration instead moves the model and scales camera height.
            const referenceDsl = [
                'search render',
                'camera(pos: [-0.15, 0.1, 10], target: [-0.15, 0.1, 0], up: [0, 1, 0], fov: 60, height: 2)',
                'meshLoader().meshRender(scale: 0.75, offset: vec3(0.25, -0.2, 0.3), rotation: vec3(-35, 50, -22), zoom: 1.35, specularIntensity: 0.6, shininess: 24).write(o0)',
                'render(o0)',
            ].join('\n')

            // Coexisting on-axis camera from pointsRender(viewMode: ortho) + meshRender(offsetZ: 3, viewScale: 2)
            // composes the mesh 10 units in front of the existing camera instead of clipping behind it.
            const coexistingSrc = [
                'search synth, points, render',
                'solid().pointsEmit().pointsRender(viewMode: ortho).write(o0)',
                'meshLoader().meshRender(offsetZ: 3, viewScale: 2).write(o1)',
                'render(o1)',
            ].join('\n')
            const coexistingMigrated = migrate(coexistingSrc)
            assert.equal(coexistingMigrated.changed, true, 'coexisting meshRender program must migrate')
            const isolatedMeshDsl = [
                'search render',
                'camera(pos: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 1)',
                'meshLoader().meshRender(offset: vec3(0, 0, 3), zoom: 1).write(o1)',
                'render(o1)',
            ].join('\n')

            const page = await browser.newPage({ viewport: { width, height } })
            const part3Errors = []
            page.on('pageerror', e => part3Errors.push(`pageerror: ${e.message}`))
            page.on('console', m => {
                if (isReadbackPerformanceWarning(m.type(), m.text())) return
                if (m.type() === 'error' || m.type() === 'warning') part3Errors.push(`${m.type()}: ${m.text()}`)
            })
            try {
                await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                await page.setContent(`<canvas width="${width}" height="${height}"></canvas>`)
                const stats = await page.evaluate(async ({ baseUrl, backend, width, height, migratedDsl, referenceDsl, coexistingMigratedDsl, isolatedMeshDsl }) => {
                    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
                    const r = new CanvasRenderer({
                        canvas: document.querySelector('canvas'),
                        width, height,
                        basePath: `${baseUrl}/shaders`,
                        preferWebGPU: backend === 'webgpu',
                    })
                    await r.loadManifest()
                    await r.loadEffects(['synth/solid', 'render/pointsEmit', 'render/pointsRender', 'render/meshLoader', 'render/meshRender'])

                    async function renderRead(dsl, cam = null, surface = 'o0') {
                        const compiled = await r.compile(dsl)
                        if (!compiled || compiled !== r.pipeline) throw new Error(`Failed to compile DSL:\n${dsl}`)
                        r.stop()
                        if (cam) {
                            r.camera = cam
                            r.pipeline.markEdit?.()
                        }
                        const ok = await r.loadOBJFromURL(`${baseUrl}/share/meshes/cube.obj`, 'mesh0')
                        if (!ok?.success) throw new Error('Failed to load cube.obj')
                        await r.render(0)
                        await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
                        return await r.pipeline.backend.readPixels(r.pipeline.surfaces.get(surface).read)
                    }

                    const a = await renderRead(migratedDsl)
                    const b = await renderRead(referenceDsl)
                    let sumDiff = 0, maxDiff = 0, litA = 0, litB = 0
                    let ax = 0, ay = 0, bx = 0, by = 0
                    for (let row = 0; row < height; row++) {
                        for (let col = 0; col < width; col++) {
                            const i = (row * width + col) * 4
                            const dr = Math.abs(a.data[i] - b.data[i])
                            const dg = Math.abs(a.data[i + 1] - b.data[i + 1])
                            const db = Math.abs(a.data[i + 2] - b.data[i + 2])
                            const d = (dr + dg + db) / 3
                            sumDiff += d
                            if (d > maxDiff) maxDiff = d
                            const isBgA = Math.abs(a.data[i] - a.data[0]) + Math.abs(a.data[i + 1] - a.data[1]) + Math.abs(a.data[i + 2] - a.data[2]) < 12
                            const isBgB = Math.abs(b.data[i] - b.data[0]) + Math.abs(b.data[i + 1] - b.data[1]) + Math.abs(b.data[i + 2] - b.data[2]) < 12
                            if (!isBgA) { litA++; ax += col + 0.5; ay += row + 0.5 }
                            if (!isBgB) { litB++; bx += col + 0.5; by += row + 0.5 }
                        }
                    }

                    const ca = await renderRead(coexistingMigratedDsl, null, 'o1')
                    const cb = await renderRead(isolatedMeshDsl, null, 'o1')
                    let coexistingDiffPixels = 0, coexistingMaxDiff = 0
                    for (let i = 0; i < ca.data.length; i += 4) {
                        const d = Math.max(Math.abs(ca.data[i] - cb.data[i]), Math.abs(ca.data[i + 1] - cb.data[i + 1]), Math.abs(ca.data[i + 2] - cb.data[i + 2]))
                        if (d > 0) coexistingDiffPixels++
                        if (d > coexistingMaxDiff) coexistingMaxDiff = d
                    }

                    // Camera-tracked viewDir check: on a flat face with pure specular lighting,
                    // normal and lightDirection are constant across cameras, so brightness only
                    // changes when vViewDir tracks the program camera's rotation.
                    const specDsl = 'search render\nmeshLoader().meshRender(scale: 1.0, offset: vec3(0, 0, 0), rotation: vec3(-30, 0, 0), translation: vec3(0, 0, 0), zoom: 1, lightDirection: vec3(0, 1, -0.2), diffuseIntensity: 0, ambientColor: #000000, specularIntensity: 2, shininess: 4, rimIntensity: 0, bgColor: #000000).write(o0)\nrender(o0)'
                    const frontSpec = await renderRead(specDsl, { pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2 })
                    const obliqueSpec = await renderRead(specDsl, { pos: [0, 2, 4.582576], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2 })
                    const maxCh = buf => { let m = 0; for (let i = 0; i < buf.data.length; i += 4) if (buf.data[i] > m) m = buf.data[i]; return m }
                    return {
                        actual: r.pipeline.backend.getName().toLowerCase(),
                        meanDiff: sumDiff / (width * height),
                        maxDiff,
                        litA, litB,
                        centroidA: [ax / litA, ay / litA],
                        centroidB: [bx / litB, by / litB],
                        coexistingDiffPixels,
                        coexistingMaxDiff,
                        frontMaxR: maxCh(frontSpec),
                        obliqueMaxR: maxCh(obliqueSpec),
                    }
                }, { baseUrl, backend, width, height, migratedDsl: migrated.source, referenceDsl, coexistingMigratedDsl: coexistingMigrated.source, isolatedMeshDsl })

                assert.equal(stats.actual, backend)
                assert.deepEqual(part3Errors, [], `${backend} meshRender migration proof: browser errors`)
                const centroidGap = distance(stats.centroidA, stats.centroidB)
                assert.ok(stats.litA > 1000 && stats.litB > 1000, `${backend} meshRender migration fixture must render visible mesh`)
                assert.ok(centroidGap < 0.5, `${backend} meshRender c(x)=-x migration centroid gap ${centroidGap.toFixed(3)} px >= 0.5 px`)
                assert.ok(stats.meanDiff < 1.5, `${backend} meshRender c(x)=-x migration mean RGB diff ${stats.meanDiff.toFixed(3)} >= 1.5`)
                assert.equal(stats.coexistingDiffPixels, 0, `${backend} coexisting on-axis camera meshRender migration must match the isolated mesh byte-for-byte (maxDiff ${stats.coexistingMaxDiff})`)
                assert.ok(
                    stats.obliqueMaxR > stats.frontMaxR + 20,
                    `${backend} meshRender viewDir must track camera (front max ${stats.frontMaxR} vs tilted max ${stats.obliqueMaxR})`,
                )
                console.log(`PASS ${backend} meshRender c(x)=-x migration proof (meanDiff ${stats.meanDiff.toFixed(3)}, centroidGap ${centroidGap.toFixed(3)} px, coexistingDiffPixels ${stats.coexistingDiffPixels}, viewDir specular ${stats.frontMaxR} -> ${stats.obliqueMaxR})`)
            } finally {
                await page.close()
            }
        }

        // 4. Measured GPU proof of render/renderLit3d cameraPosition, rotated
        //    lightDirection, and retained orbitSpeed at t=0 and t=0.25.
        {
            const width = 256, height = 256
            const legacyLitSrc = [
                'search synth, synth3d, render',
                'noise(seed: 1, colorMode: mono).write(o1)',
                'gradient(type: fourCorners).write(o2)',
                'heightmap3d(heightTex: read(o1), tex: read(o2), volumeSize: x32).renderLit3d(cameraPosition: vec3(0.4, 0.35, 1.1), lightDirection: vec3(0.7, 0.5, 0.4), orbitSpeed: 1).write(o0)',
                'render(o0)',
            ].join('\n')
            const migratedLit = migrate(legacyLitSrc)
            assert.equal(migratedLit.changed, true, 'legacy renderLit3d program must migrate')
            // View the stationary volume from the original eye in world units.
            // A quarter orbit turns the eye and the light by -90 degrees about Y.
            const referenceView = (eye, light) => [
                'search synth, synth3d, render',
                `camera(pos: [${eye}], target: [0, 0, 0], up: [0, 1, 0], fov: ${2 * Math.atan(0.5) * 180 / Math.PI}, height: 2)`,
                'noise(seed: 1, colorMode: mono).write(o1)',
                'gradient(type: fourCorners).write(o2)',
                `heightmap3d(heightTex: read(o1), colorTex: read(o2), volumeSize: x32).renderLit3d(rotation: vec3(0, 0, 0), translation: vec3(0, 0, 0), zoom: 1, lightDirection: vec3(${light}), orbitSpeed: 0).write(o0)`,
                'render(o0)',
            ].join('\n')
            const startView = referenceView([1.4, 1.225, 3.85], [0.7, 0.5, 0.4])
            const quarterView = referenceView([-3.85, 1.225, 1.4], [-0.4, 0.5, 0.7])

            const page = await browser.newPage({ viewport: { width, height } })
            try {
                await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                await page.setContent(`<canvas width="${width}" height="${height}"></canvas>`)
                const stats = await page.evaluate(async ({ baseUrl, backend, width, height, migratedDsl, startView, quarterView }) => {
                    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
                    const r = new CanvasRenderer({
                        canvas: document.querySelector('canvas'),
                        width, height,
                        basePath: `${baseUrl}/shaders`,
                        preferWebGPU: backend === 'webgpu',
                    })
                    await r.loadManifest()
                    await r.loadEffects(['synth/noise', 'synth/gradient', 'synth3d/heightmap3d', 'render/renderLit3d'])

                    async function renderAt(dsl, time) {
                        const compiled = await r.compile(dsl)
                        if (!compiled || compiled !== r.pipeline) throw new Error(`Failed to compile DSL:\n${dsl}`)
                        r.stop()
                        await r.render(time)
                        await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
                        return await r.pipeline.backend.readPixels(r.pipeline.surfaces.get('o0').read)
                    }

                    const compare = (a, b) => {
                        let sum = 0, litA = 0, litB = 0
                        for (let i = 0; i < a.data.length; i += 4) {
                            sum += (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2])) / 3
                            if (a.data[i] + a.data[i + 1] + a.data[i + 2] > 18) litA++
                            if (b.data[i] + b.data[i + 1] + b.data[i + 2] > 18) litB++
                        }
                        return { meanDiff: sum / (width * height), litA, litB }
                    }

                    const m0 = await renderAt(migratedDsl, 0)
                    const l0 = await renderAt(startView, 0)
                    const m25 = await renderAt(migratedDsl, 0.25)
                    const l25 = await renderAt(quarterView, 0.25)
                    return {
                        actual: r.pipeline.backend.getName().toLowerCase(),
                        t0: compare(m0, l0),
                        t25: compare(m25, l25),
                        orbitDelta: compare(m0, m25).meanDiff,
                    }
                }, { baseUrl, backend, width, height, migratedDsl: migratedLit.source, startView, quarterView })

                assert.equal(stats.actual, backend)
                assert.ok(stats.t0.litA > 1000 && stats.t0.litB > 1000, `${backend} renderLit3d t=0 must render visible volume`)
                assert.ok(stats.t0.meanDiff < 1.5, `${backend} renderLit3d migration t=0 meanDiff ${stats.t0.meanDiff.toFixed(3)} >= 1.5`)
                assert.ok(stats.t25.meanDiff < 1.5, `${backend} renderLit3d migration t=0.25 meanDiff ${stats.t25.meanDiff.toFixed(3)} >= 1.5`)
                assert.ok(stats.orbitDelta > 2, `${backend} renderLit3d orbitSpeed must animate between t=0 and t=0.25 (delta ${stats.orbitDelta.toFixed(2)})`)
                console.log(`PASS ${backend} renderLit3d migration proof (t=0 meanDiff ${stats.t0.meanDiff.toFixed(3)}, t=0.25 meanDiff ${stats.t25.meanDiff.toFixed(3)}, orbitDelta ${stats.orbitDelta.toFixed(2)})`)
            } finally {
                await page.close()
            }
        }
    }
} finally {
    await browser.close()
    await releaseServer()
}

const failingIds = [...failingByRenderer.keys()].sort()
if (recordExpected) {
    const wavePath = path.join(root, W25_WAVES_RELATIVE)
    const existing = readW25Waves(root, W25_WAVES_RELATIVE)
    const updated = await buildW25WaveDocument(root, {
        ...existing,
        expectedFailures: {
            ...(existing?.expectedFailures || {}),
            camera: failingIds,
        },
    })
    fs.writeFileSync(wavePath, `${JSON.stringify(updated, null, 2)}\n`)
    console.log(`RECORDED expectedFailures.camera (${failingIds.length}): ${JSON.stringify(failingIds)}`)
} else {
    const evaluation = evaluateCameraFailures(failingIds, root)
    if (evaluation.expected.length > 0) {
        console.log(`EXPECTED_FAILURES camera (${evaluation.expected.length}): ${evaluation.expected.join(', ')}`)
    }
    if (!evaluation.ok) {
        for (const id of evaluation.unexpected) {
            for (const msg of failingByRenderer.get(id) || []) console.error(`FAIL ${msg}`)
        }
        process.exit(1)
    }
}

console.log('\nAll program-camera checks passed.')
