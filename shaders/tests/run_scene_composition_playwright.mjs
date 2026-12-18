#!/usr/bin/env node
/**
 * W26 Section 4 Playwright visual and analytic GPU gate.
 *
 * Covers all fixtures in `shaders/tests/fixtures/scene-composition/` (`fog-*`
 * and `bindings-*`), analytic fog distance/formula/probe contracts (P1-4), and
 * equal-input MIDI/audio/osc parity, ambient inheritance, and invalid-tuple
 * rejection contracts (`scene.bindings2`).
 *
 * Usage:
 *   node shaders/tests/run_scene_composition_playwright.mjs --backend webgl2 --workers=1 --retries=0
 *   node shaders/tests/run_scene_composition_playwright.mjs --backend webgpu --workers=1 --retries=0
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { PNG } from 'pngjs'

import {
    REPO_ROOT,
    ORTHO_MIRROR,
    parseRunnerArgs,
    withSceneBrowser,
    openCleanPage
} from './scene-composition-harness.mjs'

const FIXTURES_DIR = path.join(REPO_ROOT, 'shaders/tests/fixtures/scene-composition')
const REF_DIR = path.join(REPO_ROOT, 'shaders/tests/.artifacts/scene-composition/webgl2-ref')
const RGBA8_PARITY_CEILING = 6
const WIDTH = 256
const HEIGHT = 256

function expectedTonemappedByte(linear, exposure = 1) {
    const hdr = Math.max(0, linear) * exposure
    const mapped = hdr / (hdr + 1)
    const srgb = Math.pow(mapped, 1 / 2.2)
    return Math.round(Math.max(0, Math.min(1, srgb)) * 255)
}

function expectedFoggedRgb8(lit, fogColor, weight) {
    return [0, 1, 2].map(i => expectedTonemappedByte(lit[i] * (1 - weight) + fogColor[i] * weight, 1))
}

function writePng(filePath, width, height, rgba) {
    const png = new PNG({ width, height })
    png.data = Buffer.from(rgba)
    return fs.writeFile(filePath, PNG.sync.write(png))
}

function diffRgba(a, b) {
    let maxDelta = 0
    let diffPixels = 0
    for (let i = 0; i < a.length; i += 4) {
        const d = Math.max(
            Math.abs(a[i] - b[i]),
            Math.abs(a[i + 1] - b[i + 1]),
            Math.abs(a[i + 2] - b[i + 2]),
            Math.abs(a[i + 3] - b[i + 3])
        )
        if (d > 0) diffPixels++
        if (d > maxDelta) maxDelta = d
    }
    return { maxDelta, diffPixels }
}

const args = parseRunnerArgs(process.argv.slice(2))

await withSceneBrowser(async ({ browser, port }) => {
    const { context, page, errors } = await openCleanPage(browser, port)
    try {
        const fixtureNames = (await fs.readdir(FIXTURES_DIR))
            .filter(name => name.endsWith('.dsl') && !name.includes('-invalid'))
            .sort()
        for (const req of [
            'fog-bound.dsl', 'fog-exp.dsl', 'fog-exp2.dsl', 'fog-linear.dsl',
            'camera-ortho.dsl', 'camera-parented.dsl', 'light-parented.dsl',
            'bindings-fog.dsl', 'bindings-light.dsl', 'bindings-material.dsl', 'bindings-volume-scene.dsl'
        ]) {
            assert.ok(fixtureNames.includes(req), `missing required fixture ${req}`)
        }

        const fixtures = []
        for (const name of fixtureNames) {
            fixtures.push({
                name,
                dsl: await fs.readFile(path.join(FIXTURES_DIR, name), 'utf8')
            })
        }

        fixtures.push({ name: 'orthographic-mirror', dsl: ORTHO_MIRROR })
        // Identical volumes at different depths. A perspective ray would
        // change both the size and the sampled cells of the farther copy.
        for (const mode of ['smooth', 'voxel']) {
            const volume = (x, z) => `volume(vol0, mode: "${mode}", threshold: 0.5,
                pos: [${x}, 0, ${z}], scale: [0.75, 0.75, 0.75])
                .material(solid(color: [1, 0, 0]).emit(strength: 1))`
            fixtures.push({ name: 'orthographic-' + mode, volume: true, dsl: `search synth3d
noise3d(speed: 0, seed: 4, scale: 3).write3d(vol0, geo0)
scene(ambient: 0, ssao: 0, reflections: 0,
  camera(projection: "orthographic", height: 4),
  ${volume(-1, 1)}, ${volume(1, -2)}).write(o0)
render(o0)` })
        }

        // Keep the shared-camera landscape and particle projections on the
        // local program camera while only the scene inherits its rig.
        const mixed = (await fs.readFile(path.join(FIXTURES_DIR, '../camera/shared-camera.dsl'), 'utf8'))
            .replace(/camera\((pos:[^()]+)\),/, 'group(pos: [0.6, 0, 0], camera(projection: "orthographic", $1)),')
        const runResult = await page.evaluate(async ({ backend, fixtures, width, height, mixed }) => {
            const { CanvasRenderer, MidiState, AudioState } = await import('/shaders/src/renderer/canvas.js')
            const { extractEffectNamesFromDsl } = await import('/demo/shaders/lib/demo-ui.js')

            const canvas = document.createElement('canvas')
            canvas.width = width
            canvas.height = height
            document.body.appendChild(canvas)

            const gpuErrors = []
            let captureExpectedErrors = null
            const renderer = new CanvasRenderer({
                canvas,
                width,
                height,
                basePath: '/shaders',
                preferWebGPU: backend === 'webgpu',
                onError: (err) => {
                    const msg = err?.message || String(err)
                    if (captureExpectedErrors) {
                        captureExpectedErrors.push(msg)
                    } else {
                        gpuErrors.push(msg)
                    }
                }
            })
            await renderer.loadManifest()

            const compileAndPrepare = async (dsl) => {
                const needed = extractEffectNamesFromDsl(dsl, renderer.manifest)
                    .map(e => e.effectId)
                    .filter(id => !renderer.loadedEffects.has(id))
                if (needed.length > 0) await renderer.loadEffects(needed)
                await renderer.compile(dsl)
                renderer.stop()
                if (renderer.pipeline?.backend?.device && !renderer.pipeline.backend._w26ErrHooked) {
                    renderer.pipeline.backend._w26ErrHooked = true
                    renderer.pipeline.backend.device.addEventListener('uncapturederror', (ev) => {
                        gpuErrors.push(`webgpu uncapturederror: ${ev.error?.message || String(ev.error)}`)
                    })
                }
            }

            const readPresented = async () => {
                const img = await renderer.sceneRenderer.backend.readPixels('scene_color')
                return { width: img.width, height: img.height, data: Array.from(img.data) }
            }

            const sampleAt = (img, x, y) => {
                const idx = (y * img.width + x) * 4
                return [img.data[idx], img.data[idx + 1], img.data[idx + 2], img.data[idx + 3]]
            }

            const maxDiffArrays = (a, b) => {
                let d = 0
                for (let i = 0; i < a.length; i++) {
                    d = Math.max(d, Math.abs(a[i] - b[i]))
                }
                return d
            }

            const results = {}
            let realizedBackend = null

            for (const fix of fixtures) {
                await compileAndPrepare(fix.dsl)
                realizedBackend = renderer.pipeline.backend.getName().toLowerCase()
                if (realizedBackend !== backend) {
                    throw new Error(`Backend fallback forbidden: requested ${backend}, realized ${realizedBackend}`)
                }

                // The volume atlas used by the scene comes from the preceding frame.
                if (fix.volume) await renderer.render(0)
                await renderer.render(0)
                const frame0 = await readPresented()
                await renderer.render(0)
                const repeat0 = await readPresented()

                await renderer.render(0.25)
                const frameMid = await readPresented()
                await renderer.render(0)
                const seekBack0 = await readPresented()

                const cx = Math.floor(width / 2)
                const cy = Math.floor(height / 2)
                results[fix.name] = {
                    width: frame0.width,
                    height: frame0.height,
                    data: frame0.data,
                    repeatDiff: maxDiffArrays(frame0.data, repeat0.data),
                    seekBackDiff: maxDiffArrays(frame0.data, seekBack0.data),
                    midDiff: maxDiffArrays(frame0.data, frameMid.data),
                    centerPixel: sampleAt(frame0, cx, cy),
                    offAxisPixel: sampleAt(frame0, Math.floor(width * 0.85), cy),
                    farLeftPixel: sampleAt(frame0, Math.floor(width * 0.22), cy),
                    bgPixel: sampleAt(frame0, 8, 8)
                }
                if (fix.name === 'orthographic-mirror') {
                    const read = target => renderer.sceneRenderer.backend.readPixels(target)
                    const direct = await read('scene_lit_color')
                    const mirror = await read('scene_planar_lit')
                    const composite = await read('scene_reflect_color')
                    const coverage = async prefix => {
                        const { data } = await read(prefix + 'gbuf_albedo_metallic')
                        let hits = 0
                        for (let i = 0; i < data.length; i += 4) {
                            if (data[i + 1] > data[i] + 10 || data[i + 2] > data[i] + 10) {
                                throw new Error(prefix + ' failed depth or near clipping')
                            }
                            if (data[i] > data[i + 1] + 100) hits++
                        }
                        return hits
                    }
                    results[fix.name].mirror = {
                        directCoverage: await coverage('scene_'),
                        mirrorCoverage: await coverage('scene_planar_'),
                        direct: [64, 192].map(x => sampleAt(direct, x, 91)[0]),
                        mirrored: [64, 192].map(x => sampleAt(mirror, x, 184)[0]),
                        added: [64, 192].map(x => sampleAt(composite, x, 184)[0] - sampleAt(direct, x, 184)[0])
                    }
                }
                if (fix.name === 'camera-parented.dsl') {
                    const rig = renderer.sceneRenderer._mainView
                    const local = renderer.camera.pos
                    const before = [...rig.position]
                    const up = [...rig.up]
                    renderer.camera.set({ pos: [2, 0, 5] })
                    await renderer.render(0)
                    results[fix.name].rig = {
                        local, before, up, after: [...rig.position], target: [...rig.target],
                        written: renderer.camera.pos
                    }
                }
                if (fix.name === 'light-parented.dsl') {
                    const lighting = renderer.sceneRenderer._lightingPassState.pass.uniforms
                    results[fix.name].light = {
                        position: [...lighting['u_lights[0].position']],
                        direction: [...lighting['u_lights[1].direction']],
                        intensity: lighting['u_lights[0].intensity'],
                        eye: [...lighting.u_orthoView]
                    }
                }
                if (renderer.pipeline.backend.gl?.getError()) throw new Error(`GL error after ${fix.name}`)
            }

            // P1-4 synthetic off-axis & negative-projection real-GPU shader checks
            const synthDsl = `search synth
migration 10
scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.05, 0.1, 0.2],
  camera(fov: 60, near: 0.1, far: 100, pos: [3, 0, 0], target: [3, 0, -4]),
  fog(mode: "linear", distance: "radial", color: [0.2, 0.5, 0.9], near: 0, far: 10),
  mesh("plane", width: 4, height: 4, pos: [3, 0, -4], rot: [90, 0, 0])
    .material(solid(color: [0.8, 0.2, 0.1]).emit(strength: 1))
).write(o0)
render(o0)
`
            await compileAndPrepare(synthDsl)
            await renderer.render(0)

            const sr = renderer.sceneRenderer
            const b = sr.backend
            const cx = Math.floor(width / 2)
            const cy = Math.floor(height / 2)
            const identityView = new Float32Array([
                1, 0, 0, 0,
                0, 1, 0, 0,
                0, 0, 1, 0,
                0, 0, 0, 1
            ])
            const flipZView = new Float32Array([
                1, 0, 0, 0,
                0, 1, 0, 0,
                0, 0, -1, 0,
                0, 0, 0, 1
            ])

            const evalDeferredFog = async (distanceMode, viewMatrix) => {
                const frameState = sr._frameState
                b.beginFrame(frameState)
                const lighting = sr._lightingPassState
                lighting.pass.inputs.u_ssao = 'scene_albedo_fallback'
                lighting.pass.inputs.u_envTexture = 'scene_albedo_fallback'
                lighting.pass.inputs.u_reflectionProbe = 'scene_reflection_probe_fallback'
                sr._buildLightingUniforms(
                    lighting,
                    [0, 0, 0],
                    [],
                    [0.05, 0.1, 0.2],
                    [0, 0, 0],
                    [0, 0, 0],
                    0,
                    0,
                    0,
                    0,
                    { mode: 'linear', distance: distanceMode, color: [0.2, 0.5, 0.9], near: 0, far: 10, density: 0.01 },
                    viewMatrix
                )
                b.executePass(lighting.pass, frameState)
                const present = sr._presentPass
                present.inputs.u_texture = 'scene_lit_color'
                present.outputs.color = 'scene_color'
                present.uniforms.u_exposure = 1
                b.executePass(present, frameState)
                b.endFrame()

                const px = await readPresented()
                return sampleAt(px, cx, cy)
            }

            const synthetic = {
                offAxisRadial: await evalDeferredFog('radial', identityView),
                offAxisPlane: await evalDeferredFog('plane', identityView),
                offAxisPlaneAbs: await evalDeferredFog('planeAbs', identityView),
                negProjRadial: await evalDeferredFog('radial', flipZView),
                negProjPlane: await evalDeferredFog('plane', flipZView),
                negProjPlaneAbs: await evalDeferredFog('planeAbs', flipZView)
            }

            // P1-4 end-to-end unfogged reflection probe & unfogged environment background
            const makeProbeScene = (fogClause) => `search synth
migration 10
solid(color: [0.1, 0.4, 0.8]).write(o2)
scene(
  ambient: 0,
  ssao: 0,
  reflections: 1,
  exposure: 1,
  background: [0.05, 0.1, 0.2],
  reflectionProbe: [0, 0, 0],
  reflectionProbeSize: 64,
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 3], target: [0, 0, 0]),
  environment(o2, intensity: 0.2),
  ${fogClause}
  mesh("sphere", radius: 0.9, pos: [0, 0, 0])
    .material(solid(color: [1, 1, 1]).pbr(metallic: 1, roughness: 0.05)),
  mesh("plane", width: 20, height: 20, pos: [0, 0, 15], rot: [-90, 0, 0])
    .material(solid(color: [0.95, 0.1, 0.1]).emit(strength: 2))
).write(o0)
render(o0)
`
            await compileAndPrepare(makeProbeScene('fog(mode: "linear", distance: "radial", color: [0.0, 1.0, 0.0], near: 10, far: 20),'))
            await renderer.render(0)
            const probeFogImg = await readPresented()
            const probeFogBg = sampleAt(probeFogImg, 8, 8)
            const probeFogSphere = sampleAt(probeFogImg, cx, cy)

            await compileAndPrepare(makeProbeScene(''))
            await renderer.render(0)
            const probeNoFogImg = await readPresented()
            const probeNoFogBg = sampleAt(probeNoFogImg, 8, 8)
            const probeNoFogSphere = sampleAt(probeNoFogImg, cx, cy)

            // scene.bindings2 GPU check 1: MIDI, audio, and osc produce pixel-exact output at equal normalized input
            const makeParityDsl = (expr) => `search synth
migration 10
scene(
  ambient: ${expr},
  ssao: 0,
  reflections: 0,
  exposure: ${expr},
  background: [${expr}, 0.08, 0.14],
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 4], target: [0, 0, 0]),
  light(type: "directional", dir: [0.4, -0.7, -0.5], color: [${expr}, 0.8, 0.6], intensity: ${expr}),
  mesh("sphere", radius: 1.1, pos: [0, 0, 0])
    .material(solid(color: [0.7, ${expr}, 0.4]).pbr(metallic: 0.2, roughness: 0.5).emit(strength: ${expr}))
).write(o0)
render(o0)
`
            const normVal = 64 / 127
            await compileAndPrepare(makeParityDsl('osc(type: saw, min: 0.15, max: 0.85)'))
            await renderer.render(normVal)
            const oscImg = await readPresented()

            await compileAndPrepare(makeParityDsl('midi(channel: 1, mode: cc, cc: 7, min: 0.15, max: 0.85)'))
            const midiState = new MidiState()
            midiState.getChannel(1).controlChange(7, 64)
            renderer.setMidiState(midiState)
            await renderer.render(0)
            const midiImg = await readPresented()

            await compileAndPrepare(makeParityDsl('audio(band: low, min: 0.15, max: 0.85)'))
            const audioState = new AudioState()
            audioState.low = normVal
            renderer.setAudioState(audioState)
            await renderer.render(0)
            const audioImg = await readPresented()

            renderer.setMidiState(null)
            renderer.setAudioState(null)

            // scene.bindings2 GPU check 2: ambient inheritance vs explicit gray sky
            const ambInheritedDsl = `search synth
migration 10
scene(
  ambient: osc(type: saw, min: 0.05, max: 0.5),
  ssao: 0,
  reflections: 0,
  exposure: 1,
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 1.5, 4], target: [0, 0, 0]),
  mesh("sphere", radius: 1.1, pos: [0, 0, 0])
    .material(solid(color: [0.8, 0.8, 0.8]).pbr(metallic: 0, roughness: 1))
).write(o0)
render(o0)
`
            await compileAndPrepare(ambInheritedDsl)
            await renderer.render(0)
            const ambLowPx = sampleAt(await readPresented(), cx, cy)
            await renderer.render(0.95)
            const ambHighPx = sampleAt(await readPresented(), cx, cy)

            const ambExplicitSkyDsl = `search synth
migration 10
scene(
  ambient: osc(type: saw, min: 0.05, max: 0.5),
  sky: [0.2, 0.2, 0.2],
  ground: [0.2, 0.2, 0.2],
  ssao: 0,
  reflections: 0,
  exposure: 1,
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 1.5, 4], target: [0, 0, 0]),
  mesh("sphere", radius: 1.1, pos: [0, 0, 0])
    .material(solid(color: [0.8, 0.8, 0.8]).pbr(metallic: 0, roughness: 1))
).write(o0)
render(o0)
`
            await compileAndPrepare(ambExplicitSkyDsl)
            await renderer.render(0)
            const explicitLowPx = sampleAt(await readPresented(), cx, cy)
            await renderer.render(0.95)
            const explicitHighPx = sampleAt(await readPresented(), cx, cy)

            // scene.bindings2 GPU check 3: invalid evaluated tuple (zero light direction) triggers deterministic onError
            const invalidDirDsl = `search synth
migration 10
scene(
  ssao: 0,
  reflections: 0,
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 4], target: [0, 0, 0]),
  light(type: "directional", dir: [osc(type: saw), osc(type: saw), osc(type: saw)]),
  mesh("sphere")
).write(o0)
render(o0)
`
            await compileAndPrepare(invalidDirDsl)
            captureExpectedErrors = []
            const origConsoleError = console.error
            console.error = () => {}
            try {
                await renderer.render(0.5)
            } finally {
                console.error = origConsoleError
            }
            const invalidDirErrors = [...captureExpectedErrors]
            captureExpectedErrors = null

            // P1-6 mixed camera/scene markers at 1024x1024
            const side = 1024
            renderer.resize(side, side)
            await compileAndPrepare(mixed)
            if (renderer.pipeline.backend.getName().toLowerCase() !== backend) throw new Error('Mixed backend fallback')
            const markers = []
            for (const fov of [60, 45]) {
                renderer.camera.set({ fov })
                renderer.pipeline.markEdit()
                await renderer.render(0)
                await renderer.render(0)
                const distance = 3.25 * Math.tan(fov * Math.PI / 360)
                for (const id of ['o1', 'o2', 'o3']) {
                    const output = renderer.pipeline.surfaces.get(id)
                    const { data } = await renderer.pipeline.backend.readPixels(output.read)
                    let count = 0, x = 0, y = 0
                    for (let i = 0; i < data.length; i += 4) {
                        if (!(data[i] || data[i + 1] || data[i + 2])) continue
                        count++
                        x += (i / 4) % side + 0.5
                        y += Math.floor(i / 4 / side) + 0.5
                    }
                    const ex = side / 2 * (1 + (id === 'o1' ? -0.3 : 0.3 / distance))
                    const ey = side / 2 * (1 - (id === 'o1' ? 0.2 : 0.2 / distance))
                    const offset = Math.hypot(x / count - ex, y / count - ey)
                    if (!count || offset > 1) throw new Error(`Mixed ${id} fov ${fov} offset ${offset}, hits ${count}`)
                    markers.push({ id, fov, offset })
                }
            }
            if (renderer.pipeline.backend.gl?.getError()) throw new Error('GL error after mixed program')
            await renderer.dispose()
            return {
                markers,
                realizedBackend,
                gpuErrors,
                results,
                synthetic,
                probe: { probeFogBg, probeNoFogBg, probeFogSphere, probeNoFogSphere },
                bindingsGpu: {
                    midiVsOscMaxDelta: maxDiffArrays(oscImg.data, midiImg.data),
                    audioVsOscMaxDelta: maxDiffArrays(oscImg.data, audioImg.data),
                    ambLowPx,
                    ambHighPx,
                    explicitLowPx,
                    explicitHighPx,
                    invalidDirErrors
                }
            }
        }, { backend: args.backend, fixtures, width: WIDTH, height: HEIGHT, mixed })

        assert.equal(runResult.realizedBackend, args.backend, 'realized backend must match requested backend')
        assert.deepEqual(runResult.gpuErrors, [], `GPU/renderer errors: ${JSON.stringify(runResult.gpuErrors)}`)
        assert.deepEqual(errors, [], `Page/console errors: ${JSON.stringify(errors)}`)

        const assertRgbNear = (actual, expected, tol, label) => {
            for (let i = 0; i < 3; i++) {
                assert.ok(
                    Math.abs(actual[i] - expected[i]) <= tol,
                    `${label}[${i}]: expected ${expected[i]} (±${tol}), got ${actual[i]} (actual=${JSON.stringify(actual)}, expected=${JSON.stringify(expected)})`
                )
            }
        }

        // 1. P1-4 fog analytic & fixture checks
        const lin = runResult.results['fog-linear.dsl']
        assert.equal(lin.repeatDiff, 0, 'fog-linear repeat must be exact')
        assert.equal(lin.seekBackDiff, 0, 'fog-linear seek-away-and-back must be exact')
        assertRgbNear(lin.centerPixel, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.25), 2, 'fog-linear center (d=4, w=0.25)')
        assert.ok(lin.offAxisPixel[2] > lin.centerPixel[2], `fog-linear off-axis radial fog stronger (${lin.offAxisPixel[2]} > ${lin.centerPixel[2]})`)
        assertRgbNear(lin.bgPixel, [0.05, 0.1, 0.2].map(c => expectedTonemappedByte(c, 1)), 2, 'fog-linear unfogged background')

        const exp = runResult.results['fog-exp.dsl']
        const wExp4 = 1 - Math.exp(-0.2 * 4)
        assert.equal(exp.repeatDiff, 0, 'fog-exp repeat must be exact')
        assert.equal(exp.seekBackDiff, 0, 'fog-exp seek-away-and-back must be exact')
        assertRgbNear(exp.centerPixel, expectedFoggedRgb8([0.9, 0.2, 0.15], [0.1, 0.7, 0.4], wExp4), 2, 'fog-exp center (d=4)')
        assertRgbNear(exp.offAxisPixel, expectedFoggedRgb8([0.9, 0.2, 0.15], [0.1, 0.7, 0.4], wExp4), 2, 'fog-exp off-axis plane matches on-axis')
        assertRgbNear(exp.bgPixel, [0.04, 0.08, 0.16].map(c => expectedTonemappedByte(c, 1)), 2, 'fog-exp unfogged background')

        const exp2 = runResult.results['fog-exp2.dsl']
        const wExp24 = 1 - Math.exp(-Math.pow(0.18 * 4, 2))
        assert.equal(exp2.repeatDiff, 0, 'fog-exp2 repeat must be exact')
        assert.equal(exp2.seekBackDiff, 0, 'fog-exp2 seek-away-and-back must be exact')
        assertRgbNear(exp2.centerPixel, expectedFoggedRgb8([0.15, 0.25, 0.85], [0.85, 0.65, 0.15], wExp24), 2, 'fog-exp2 center (d=4)')
        assertRgbNear(exp2.offAxisPixel, expectedFoggedRgb8([0.15, 0.25, 0.85], [0.85, 0.65, 0.15], wExp24), 2, 'fog-exp2 off-axis planeAbs matches on-axis')
        assertRgbNear(exp2.bgPixel, [0.06, 0.06, 0.14].map(c => expectedTonemappedByte(c, 1)), 2, 'fog-exp2 unfogged background')

        const bnd = runResult.results['fog-bound.dsl']
        assert.equal(bnd.repeatDiff, 0, 'fog-bound repeat must be exact')
        assert.equal(bnd.seekBackDiff, 0, 'fog-bound seek-away-and-back must be exact')
        assert.ok(bnd.midDiff > 10, `fog-bound must vary between t=0 and t=0.25 (got maxDiff=${bnd.midDiff})`)

        const s = runResult.synthetic
        assertRgbNear(s.offAxisRadial, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.5), 2, 'GPU off-axis radial (w=0.5)')
        assertRgbNear(s.offAxisPlane, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.4), 2, 'GPU off-axis plane (w=0.4)')
        assertRgbNear(s.offAxisPlaneAbs, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.4), 2, 'GPU off-axis planeAbs (w=0.4)')
        assertRgbNear(s.negProjRadial, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.5), 2, 'GPU neg-proj radial (w=0.5)')
        assertRgbNear(s.negProjPlane, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.0), 2, 'GPU neg-proj plane clamped to 0 (w=0.0)')
        assertRgbNear(s.negProjPlaneAbs, expectedFoggedRgb8([0.8, 0.2, 0.1], [0.2, 0.5, 0.9], 0.4), 2, 'GPU neg-proj planeAbs (w=0.4)')

        assert.deepEqual(runResult.probe.probeFogBg, runResult.probe.probeNoFogBg, 'background with environment() stays unfogged')
        assertRgbNear(runResult.probe.probeFogSphere, runResult.probe.probeNoFogSphere, 2, 'reflection probe capture stays unfogged')
        assert.ok(runResult.probe.probeFogSphere[0] > runResult.probe.probeFogSphere[1] + 40, 'mirror sphere reflects unfogged red wall')

        // 2. scene.bindings2 fixtures & GPU contract checks
        for (const name of ['bindings-fog.dsl', 'bindings-light.dsl', 'bindings-material.dsl', 'bindings-volume-scene.dsl']) {
            const r = runResult.results[name]
            assert.equal(r.repeatDiff, 0, `${name}: repeat must be exact`)
            assert.equal(r.seekBackDiff, 0, `${name}: seek-away-and-back must be exact`)
            assert.ok(r.midDiff > 5, `${name}: must animate visibly between t=0 and t=0.25 (got midDiff=${r.midDiff})`)
        }

        const bg = runResult.bindingsGpu
        assert.equal(bg.midiVsOscMaxDelta, 0, `MIDI vs OSC equal-input parity must be exact (got ${bg.midiVsOscMaxDelta})`)
        assert.equal(bg.audioVsOscMaxDelta, 0, `Audio vs OSC equal-input parity must be exact (got ${bg.audioVsOscMaxDelta})`)
        assert.ok(bg.ambHighPx[0] > bg.ambLowPx[0] + 20, `omitted sky/ground must brighten with bound ambient (${bg.ambHighPx[0]} vs ${bg.ambLowPx[0]})`)
        assert.deepEqual(bg.explicitHighPx, bg.explicitLowPx, 'explicit sky/ground stays fixed while bound ambient changes')
        assert.ok(
            bg.invalidDirErrors.some(msg => /light\[0\]\.dir.*zero-length/i.test(msg)),
            `invalid zero direction must report light[0].dir deterministically (got ${JSON.stringify(bg.invalidDirErrors)})`
        )

        for (const fix of fixtures.filter(fix => !fix.name.startsWith('fog-') && !fix.name.startsWith('bindings-'))) {
            const { data, width, height, repeatDiff, seekBackDiff } = runResult.results[fix.name]
            assert.equal(repeatDiff, 0, fix.name + ' repeat')
            assert.equal(seekBackDiff, 0, fix.name + ' return after seek')
            assert.ok(data.some((v, i) => i % 4 === 0 && v > 30), fix.name + ' visible surface')
            if (fix.volume) {
                let hits = 0
                let disagreements = 0
                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width / 2; x++) {
                        const i = (y * width + x) * 4
                        if (data[i] > 30) hits++
                        if (data[i] !== data[i + width * 2]) disagreements++
                    }
                }
                assert.ok(hits > 0 && hits <= 96 * 96, fix.name + ' off-axis volume silhouette')
                assert.equal(disagreements, 0, fix.name + ' parallel rays sample identical volumes')
            }
        }
        const ortho = runResult.results['camera-ortho.dsl']
        const pixel = (x, y) => ortho.data.slice((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3)
        const near = [expectedTonemappedByte(0.85), 0, 0]
        const far = [expectedTonemappedByte(0.55), 0, 0]
        assertRgbNear(pixel(64, 128), near, 2, 'near box occludes green box')
        assertRgbNear(pixel(192, 128), far, 2, 'farther box has stronger plane fog')
        for (let y = 0; y < HEIGHT; y++) {
            for (let x = 0; x < WIDTH; x++) {
                const visible = y >= 96 && y < 160 && x % 128 >= 32 && x % 128 < 96
                const i = (y * WIDTH + x) * 4
                if ((ortho.data[i] > 30) !== visible || ortho.data[i + 1] || ortho.data[i + 2]) {
                    assert.fail(`wrong orthographic silhouette or clipping at ${x},${y}: ${pixel(x, y)}`)
                }
            }
        }
        const { mirror } = runResult.results['orthographic-mirror']
        assert.ok(mirror.directCoverage > 0, 'mirror fixture has visible geometry')
        assert.equal(mirror.mirrorCoverage, mirror.directCoverage, 'mirrored orthographic silhouettes')
        for (const pair of [mirror.direct, mirror.mirrored]) {
            assert.ok(pair[0] > 80 && pair[0] === pair[1], 'parallel highlights ' + JSON.stringify(mirror))
        }
        assert.ok(mirror.added.every(d => d > 30), 'both planar highlights reach the composite ' + JSON.stringify(mirror))
        const { rig } = runResult.results['camera-parented.dsl']
        assert.deepEqual(rig.local, [1, 0, 5])
        assert.deepEqual(rig.before, [0, 0, 5])
        assert.deepEqual(rig.written, [2, 0, 5])
        assert.deepEqual(rig.after, [-2, 0, 5])
        assert.deepEqual(rig.target, [0, 0, 0])
        assertRgbNear(rig.up, [-1 / Math.sqrt(5), 2 / Math.sqrt(5), 0], 1e-6, 'camera up')
        const { light } = runResult.results['light-parented.dsl']
        assert.deepEqual(light.position, [0, 2, 3])
        assert.equal(light.intensity, 4)
        assertRgbNear(light.direction, [-1 / 3, -2 / 3, -2 / 3], 1e-6, 'light direction')
        assertRgbNear(light.eye, [0, 0, 1], 1e-6, 'parallel eye vector')

        // 3. WebGL2 reference save / WebGPU cross-backend parity per §2.3
        //    (6 for mesh and background; 8 for smooth volume, 7 for voxel volume)
        const SMOOTH_VOLUME_PARITY_CEILING = 8
        const VOXEL_VOLUME_PARITY_CEILING = 7
        await fs.mkdir(REF_DIR, { recursive: true })
        const paritySummary = {}
        for (const fix of fixtures) {
            const refPath = path.join(REF_DIR, `${fix.name}.png`)
            const cur = runResult.results[fix.name]
            if (args.backend === 'webgl2') {
                await writePng(refPath, cur.width, cur.height, cur.data)
                paritySummary[fix.name] = { role: 'webgl2-reference', saved: true }
            } else {
                const refBuf = await fs.readFile(refPath)
                const refPng = PNG.sync.read(refBuf)
                assert.equal(refPng.width, cur.width)
                assert.equal(refPng.height, cur.height)
                const { maxDelta, diffPixels } = diffRgba(refPng.data, cur.data)
                const hasVolume = /\bvolume\s*\(/.test(fix.dsl)
                const isVoxel = hasVolume && /mode\s*:\s*"voxel"/.test(fix.dsl)
                const ceiling = !hasVolume
                    ? RGBA8_PARITY_CEILING
                    : (isVoxel ? VOXEL_VOLUME_PARITY_CEILING : SMOOTH_VOLUME_PARITY_CEILING)
                assert.ok(
                    maxDelta <= ceiling,
                    `${fix.name}: WebGPU vs WebGL2 maxDelta=${maxDelta} exceeds §2.3 ceiling ${ceiling}`
                )
                paritySummary[fix.name] = { maxDelta, diffPixels, ceiling }
            }
        }

        console.log(JSON.stringify({
            runner: 'run_scene_composition_playwright',
            backend: runResult.realizedBackend,
            fixtures: fixtureNames,
            mixedCameraOffsets: runResult.markers,
            syntheticPassed: true,
            probeUnfoggedPassed: true,
            probeMirrorPixel: runResult.probe.probeFogSphere,
            bindingsGpu: {
                midiVsOscMaxDelta: bg.midiVsOscMaxDelta,
                audioVsOscMaxDelta: bg.audioVsOscMaxDelta,
                ambLowPx: bg.ambLowPx,
                ambHighPx: bg.ambHighPx,
                explicitLowPx: bg.explicitLowPx,
                explicitHighPx: bg.explicitHighPx,
                invalidDirErrorCount: bg.invalidDirErrors.length
            },
            paritySummary
        }, null, 2))
    } finally {
        await context.close()
    }
})
