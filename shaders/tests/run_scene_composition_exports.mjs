#!/usr/bin/env node
/**
 * W26 Section 4 export determinism GPU gate (direct, seek, tiled, cubemap).
 *
 * Usage:
 *   node shaders/tests/run_scene_composition_exports.mjs --backend webgl2 --workers=1 --retries=0
 *   node shaders/tests/run_scene_composition_exports.mjs --backend webgpu --workers=1 --retries=0
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
    REPO_ROOT,
    ORTHO_MIRROR,
    parseRunnerArgs,
    withSceneBrowser,
    openCleanPage
} from './scene-composition-harness.mjs'

const FIXTURES_DIR = path.join(REPO_ROOT, 'shaders/tests/fixtures/scene-composition')
const args = parseRunnerArgs(process.argv.slice(2))

// A small, offset emissive box crosses each pair of adjacent cube faces.
// Distinct colours identify swapped sides even when two faces have similar coverage.
function edgeFixture() {
    const markers = []
    const meshes = []
    for (let axis = 0; axis < 3; axis++) {
        for (const a of [-2, 2]) {
            for (const b of [-2, 2]) {
                const delta = [a, b]
                delta.splice(axis, 0, a * b > 0 ? 0.375 : -0.625)
                const pos = [delta[0], delta[1], delta[2] + 5]
                const color = [0.2 + 0.3 * axis, a > 0 ? 0.8 : 0.2, b > 0 ? 0.8 : 0.2]
                markers.push({ delta, color })
                meshes.push(`mesh("box", size: [0.4, 0.4, 0.4], pos: [${pos}])
    .material(solid(color: [${color}]).emit(strength: 1))`)
            }
        }
    }
    return {
        name: 'orthographic-edges',
        markers,
        dsl: `search synth
scene(ambient: 0, ssao: 0, reflections: 0,
  group(pos: [-1, 0, 0],
    camera(projection: "orthographic", pos: [1, 0, 5], target: [1, 0, 0], height: 4, near: 0.4, far: 10)),
  ${meshes.join(',\n  ')}).write(o0)
render(o0)`
    }
}

await withSceneBrowser(async ({ browser, port }) => {
    const { context, page, errors } = await openCleanPage(browser, port)
    try {
        const fixtureNames = (await fs.readdir(FIXTURES_DIR))
            .filter(name => name.startsWith('fog-') && name.endsWith('.dsl'))
            .sort()
        fixtureNames.push('camera-ortho.dsl', 'camera-parented.dsl', 'light-parented.dsl')
        const fixtures = []
        for (const name of fixtureNames) {
            fixtures.push({
                name,
                dsl: await fs.readFile(path.join(FIXTURES_DIR, name), 'utf8')
            })
        }

        fixtures.push({ name: 'orthographic-mirror', dsl: ORTHO_MIRROR }, edgeFixture())
        const report = await page.evaluate(async ({ backend, fixtures }) => {
            const { CanvasRenderer } = await import('/shaders/src/renderer/canvas.js')
            const { extractEffectNamesFromDsl } = await import('/demo/shaders/lib/demo-ui.js')

            const { CUBE_FACES, faceRight } = await import('/shaders/src/renderer/cubeCamera.js')
            const checkEdges = (markers, faces) => {
                const dot = (v, w) => v.reduce((s, x, i) => s + x * w[i], 0)
                const pixel = c => Math.max(0, Math.min(63, Math.floor((1 + c / 2) * 32)))
                let samples = 0
                for (const { delta, color } of markers) {
                    for (let fi = 0; fi < CUBE_FACES.length; fi++) {
                        const { forward, up } = CUBE_FACES[fi]
                        if (dot(delta, forward) !== 2) continue
                        // Cubemap exports are top-row-first. The top points along -up.
                        const x = pixel(dot(delta, faceRight(fi)))
                        const y = pixel(dot(delta, up))
                        const offset = (y * 64 + x) * 4
                        for (let k = 0; k < 3; k++) {
                            const expected = Math.round(255 * Math.pow(color[k] / (1 + color[k]), 1 / 2.2))
                            const actual = faces[fi][offset + k]
                            if (Math.abs(actual - expected) > 2) {
                                throw new Error(`Face ${fi} edge (${x},${y}) channel ${k} got ${actual}, expected ${expected}`)
                            }
                        }
                        samples++
                    }
                }
                if (samples !== 24) throw new Error('Missing cubemap edge samples')
                return samples
            }

            const W = 128
            const H = 128
            const tileW = W / 2
            const tileH = H / 2
            const canvas = document.createElement('canvas')
            canvas.width = W
            canvas.height = H
            document.body.appendChild(canvas)

            const gpuErrors = []
            const renderer = new CanvasRenderer({
                canvas,
                width: W,
                height: H,
                basePath: '/shaders',
                preferWebGPU: backend === 'webgpu',
                onError: (err) => gpuErrors.push(err?.message || String(err))
            })
            await renderer.loadManifest()

            let realizedBackend = null
            const summary = {}

            const checkCubemapPerspectiveRefs = async (fix, time, faces) => {
                const size = 64
                const { near, far } = renderer.camera
                const position = fix.name === 'orthographic-mirror' ? [0, 3, 4] : [0, 0, 5]
                const maxDelta = (a, b) => {
                    if (a.length !== b.length || a.length !== size * size * 4) throw new Error('Face size mismatch')
                    let delta = 0
                    for (let i = 0; i < a.length; i++) delta = Math.max(delta, Math.abs(a[i] - b[i]))
                    return delta
                }
                renderer.resize(size, size)
                const sr = renderer.sceneRenderer
                let rotatedOrderMaxDelta = 0
                sr.beginCubemapExport()
                try {
                    for (const fi of [3, 4, 5, 0, 1, 2]) {
                        await sr.renderCubemapFace(renderer.sceneTree, renderer.clock, fi, 'scene_color')
                        const rotated = await sr.backend.readPixels('scene_color')
                        rotatedOrderMaxDelta = Math.max(rotatedOrderMaxDelta, maxDelta(faces[fi], rotated.data))
                    }
                } finally {
                    sr.endCubemapExport()
                }
                const faceDeltas = []
                // The test fixtures use literal cameras. Place an independent
                // world-space camera at scene level, outside any authored rig.
                const rest = fix.dsl.replace(/\bcamera\([^()]*\),?/, '')
                for (let fi = 0; fi < CUBE_FACES.length; fi++) {
                    const { forward, up } = CUBE_FACES[fi]
                    const target = position.map((p, k) => p + forward[k])
                    const eye = `camera(pos: [${position}], target: [${target}], up: [${up.map(v => -v)}],
                        fov: 90, near: ${near}, far: ${far})`
                    await renderer.compile(rest.replace('scene(', 'scene(' + eye + ','))
                    renderer.stop()
                    if (renderer.pipeline.backend.getName().toLowerCase() !== backend) throw new Error('Reference fallback')
                    await renderer.render(time)
                    const surface = renderer.pipeline.surfaces.get('o0')
                    const ref = await renderer.pipeline.backend.readPixels(surface.read)
                    faceDeltas.push(maxDelta(faces[fi], ref.data))
                }
                renderer.resize(W, H)
                return { faceDeltas, rotatedOrderMaxDelta }
            }

            for (const fix of fixtures) {
                const needed = extractEffectNamesFromDsl(fix.dsl, renderer.manifest)
                    .map(e => e.effectId)
                    .filter(id => !renderer.loadedEffects.has(id))
                if (needed.length > 0) await renderer.loadEffects(needed)
                await renderer.compile(fix.dsl)
                renderer.stop()
                realizedBackend = renderer.pipeline.backend.getName().toLowerCase()
                if (realizedBackend !== backend) {
                    throw new Error(`Backend fallback forbidden: requested ${backend}, realized ${realizedBackend}`)
                }
                if (renderer.pipeline?.backend?.device && !renderer.pipeline.backend._w26ExpHooked) {
                    renderer.pipeline.backend._w26ExpHooked = true
                    renderer.pipeline.backend.device.addEventListener('uncapturederror', (ev) => {
                        gpuErrors.push(`webgpu uncapturederror: ${ev.error?.message || String(ev.error)}`)
                    })
                }

                // 1. Direct & seek determinism at t=0.25
                renderer.clearTileRegion()
                renderer.resize(W, H)
                await renderer.render(0.25)
                const direct1 = new Uint8Array((await renderer.sceneRenderer.backend.readPixels('scene_color')).data)
                await renderer.render(0.75)
                await renderer.render(0.25)
                const seekBack = new Uint8Array((await renderer.sceneRenderer.backend.readPixels('scene_color')).data)
                let seekMaxDelta = 0
                for (let i = 0; i < direct1.length; i++) {
                    seekMaxDelta = Math.max(seekMaxDelta, Math.abs(direct1[i] - seekBack[i]))
                }

                // 2. 2x2 tiled export vs untiled full frame (ssao=0, reflections=0)
                const stitched = new Uint8Array(W * H * 4)
                const offsets = [[0, 0], [tileW, 0], [0, tileH], [tileW, tileH]]
                renderer.resize(tileW, tileH)
                for (const [ox, oy] of offsets) {
                    renderer.setTileRegion({ offset: [ox, oy], fullResolution: [W, H] })
                    await renderer.render(0.25)
                    const tile = await renderer.sceneRenderer.backend.readPixels('scene_color')
                    for (let y = 0; y < tileH; y++) {
                        // readPixels returns top-row-first; offset oy is bottom-left in pipeline coords
                        const destRow = (H - oy - tileH) + y
                        const srcStart = y * tileW * 4
                        const dstStart = (destRow * W + ox) * 4
                        stitched.set(tile.data.subarray(srcStart, srcStart + tileW * 4), dstStart)
                    }
                }
                renderer.clearTileRegion()
                renderer.resize(W, H)

                let fullMaxDelta = 0
                let seamMaxDelta = 0
                let interiorMaxDelta = 0
                for (let y = 0; y < H; y++) {
                    for (let x = 0; x < W; x++) {
                        const idx = (y * W + x) * 4
                        const d = Math.max(
                            Math.abs(direct1[idx] - stitched[idx]),
                            Math.abs(direct1[idx + 1] - stitched[idx + 1]),
                            Math.abs(direct1[idx + 2] - stitched[idx + 2]),
                            Math.abs(direct1[idx + 3] - stitched[idx + 3])
                        )
                        if (d > fullMaxDelta) fullMaxDelta = d
                        const nearSeam = Math.abs(x - tileW) < 18 || Math.abs(y - tileH) < 18
                        if (nearSeam) {
                            if (d > seamMaxDelta) seamMaxDelta = d
                        } else if (d > interiorMaxDelta) {
                            interiorMaxDelta = d
                        }
                    }
                }

                // 3. Cubemap export determinism (6 faces, repeat exact)
                const faces1 = (await renderer.renderCubemap({ size: 64, time: 0.25 }))
                    .map(f => new Uint8Array(f.data))
                const faces2 = (await renderer.renderCubemap({ size: 64, time: 0.25 }))
                    .map(f => new Uint8Array(f.data))
                let cubemapRepeatDelta = 0
                for (let fi = 0; fi < 6; fi++) {
                    for (let i = 0; i < faces1[fi].length; i++) {
                        cubemapRepeatDelta = Math.max(cubemapRepeatDelta, Math.abs(faces1[fi][i] - faces2[fi][i]))
                    }
                }

                await renderer.render(0.25)
                const restored = await renderer.sceneRenderer.backend.readPixels('scene_color')
                if (direct1.length !== restored.data.length || direct1.some((v, i) => v !== restored.data[i])) {
                    throw new Error(fix.name + ' main view changed across export')
                }
                const refs = fix.name.startsWith('fog-') ? {} : await checkCubemapPerspectiveRefs(fix, 0.25, faces1)
                if (renderer.pipeline.backend.gl?.getError()) throw new Error('GL error after ' + fix.name)
                summary[fix.name] = {
                    ...refs,
                    seekMaxDelta,
                    tileFullMaxDelta: fullMaxDelta,
                    tileSeamMaxDelta: seamMaxDelta,
                    tileInteriorMaxDelta: interiorMaxDelta,
                    edgeSamples: fix.markers ? checkEdges(fix.markers, faces1) : undefined,
                    cubemapFaceCount: faces1.length,
                    cubemapRepeatDelta
                }
            }

            await renderer.dispose()
            return { realizedBackend, gpuErrors, summary }
        }, { backend: args.backend, fixtures })

        assert.equal(report.realizedBackend, args.backend)
        assert.deepEqual(report.gpuErrors, [], `GPU errors: ${JSON.stringify(report.gpuErrors)}`)
        assert.deepEqual(errors, [], `Page/console errors: ${JSON.stringify(errors)}`)

        for (const [name, s] of Object.entries(report.summary)) {
            if (!name.startsWith('fog-')) {
                assert.equal(s.tileFullMaxDelta, 0, name + ' full frame')
                assert.deepEqual(s.faceDeltas, Array(6).fill(0), name + ' independent perspective cameras')
                assert.equal(s.rotatedOrderMaxDelta, 0, name + ' rotated capture order')
            }
            assert.equal(s.seekMaxDelta, 0, `${name}: seekMaxDelta must be 0`)
            assert.ok(s.tileFullMaxDelta <= 1, `${name}: tileFullMaxDelta=${s.tileFullMaxDelta}`)
            assert.equal(s.cubemapFaceCount, 6, `${name}: cubemap must produce 6 faces`)
            assert.equal(s.cubemapRepeatDelta, 0, `${name}: cubemap repeat must be exact`)
        }

        console.log(JSON.stringify({
            runner: 'run_scene_composition_exports',
            backend: report.realizedBackend,
            summary: report.summary
        }, null, 2))
    } finally {
        await context.close()
    }
})
