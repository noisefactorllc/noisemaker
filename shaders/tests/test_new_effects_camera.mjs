// Shared program-camera verification across new 2.x effect collections on both
// WebGL2 and WebGPU using bundled effect modules.
//
// Verifies:
//   1. usesProgramCamera(effect) returns true across bundled modules for every
//      standalone program-camera effect and false for non-camera effects.
//   2. Asymmetric pos, target, up, and fov changes produce visible pixel shifts
//      on both backends for every tested collection (including materials/mohair,
//      Hub-original scene scenery/colorChapel, and flows/apertureInk).
//   3. Restoring defaultProgramCamera() (or the program default camera) returns
//      exact bit-identical default pixels (maxDiff === 0).
//   4. WebGL2 and WebGPU agree closely across all tested camera poses.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquireServer, releaseServer } from '../../vendor/shade-mcp/harness/index.js'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root

const CASES = [
    { id: 'abstract/almostCopper', dsl: 'search abstract\nalmostCopper().write(o0)\nrender(o0)', expectCap: true },
    { id: 'nano/abaloneFault', dsl: 'search nano\nabaloneFault().write(o0)\nrender(o0)', expectCap: true },
    { id: 'materials/mohair', dsl: 'search materials\nmohair().write(o0)\nrender(o0)', expectCap: true },
    { id: 'materials/abaloneLip', dsl: 'search materials\nabaloneLip().write(o0)\nrender(o0)', expectCap: true },
    { id: 'clouds/apertureAtMidnight', dsl: 'search clouds\napertureAtMidnight().write(o0)\nrender(o0)', expectCap: true },
    { id: 'fractals/aFieldOfSuns', dsl: 'search fractals\naFieldOfSuns().write(o0)\nrender(o0)', expectCap: true },
    { id: 'retro/aQuietQuake', dsl: 'search retro\naQuietQuake().write(o0)\nrender(o0)', expectCap: true },
    { id: 'scenery/aeolianFurnace', dsl: 'search scenery\naeolianFurnace().write(o0)\nrender(o0)', expectCap: true },
    { id: 'tiles/abaloneSteps', dsl: 'search tiles\nabaloneSteps().write(o0)\nrender(o0)', expectCap: true },
    { id: 'tiles/corrugatedTiles', dsl: 'search tiles\ncorrugatedTiles().write(o0)\nrender(o0)', expectCap: true },
    { id: 'vj/afterimageCourt', dsl: 'search vj\nafterimageCourt().write(o0)\nrender(o0)', expectCap: true },
    { id: 'vj/endlessPrint', dsl: 'search vj, synth\nnoise(seed: 43, speed: 0).endlessPrint().write(o0)\nrender(o0)', expectCap: true },
    { id: 'vj/parallaxInk', dsl: 'search vj, synth\nnoise(seed: 28, speed: 0).parallaxInk().write(o0)\nrender(o0)', expectCap: true },
    { id: 'vj/binaryReef', dsl: 'search vj\nbinaryReef().write(o0)\nrender(o0)', expectCap: true },
]

// Add Hub-original scene and Flow particle cases from their prepared definitions.
const colorChapelDef = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects/scenery/colorChapel/definition.json'), 'utf8'))
const apertureInkDef = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects/flows/apertureInk/definition.json'), 'utf8'))
CASES.push(
    {
        id: 'scenery/colorChapel',
        dsl: colorChapelDef.defaultProgram,
        expectCap: false,
        extraLoads: ['filter/fxaa', 'render/renderLandscape3d', 'render/renderLit3d'],
        isScene: true,
    },
    {
        id: 'flows/apertureInk',
        dsl: apertureInkDef.defaultProgram,
        expectCap: false,
        extraLoads: ['synth/gradient', 'render/pointsEmit', 'render/pointsBillboardRender'],
        isFlow: true,
    },
)

const POSES = [
    { name: 'pos', patch: { pos: [1.35, 0.72, 4.45] } },
    { name: 'target', patch: { target: [0.65, -0.42, 0.0] } },
    { name: 'up', patch: { up: [0.35, 0.9367, 0.0] } },
    { name: 'fov', patch: { fov: 42 } },
]

const effectsDir = path.join(root, 'dist/effects')
const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()

try {
    const byBackend = {}
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width: 128, height: 128 } })
        const errors = []
        page.on('pageerror', e => errors.push(e.message))
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent('<canvas width="64" height="64"></canvas>')
        byBackend[backend] = await page.evaluate(async ({ baseUrl, backend, cases, poses }) => {
            const { CanvasRenderer, defaultProgramCamera, getEffect, usesProgramCamera } = await import(`${baseUrl}/dist/shaders/noisemaker-shaders-core.esm.js`)
            const r = new CanvasRenderer({
                canvas: document.querySelector('canvas'),
                width: 64,
                height: 64,
                basePath: baseUrl,
                bundlePath: `${baseUrl}/dist/effects`,
                useBundles: true,
                preferWebGPU: backend === 'webgpu',
            })
            await r.loadManifest()
            await r.loadEffect('synth/solid')
            await r.loadEffect('synth/noise')
            await r.loadEffect('filter/blur')
            const nonCamera = {
                noise: usesProgramCamera(getEffect('synth/noise')),
                blur: usesProgramCamera(getEffect('filter/blur')),
            }

            const readCam = () => ({ pos: [...r.camera.pos], target: [...r.camera.target], up: [...r.camera.up], fov: r.camera.fov, height: r.camera.height, near: r.camera.near, far: r.camera.far })
            const diff = (a, b) => {
                let maxD = 0, changed = 0
                for (let i = 0; i < a.length; i += 4) {
                    const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]))
                    maxD = Math.max(maxD, d, Math.abs(a[i + 3] - b[i + 3]))
                    if (d > 2) changed++
                }
                return { maxD, changed }
            }

            const results = {}
            for (const c of cases) {
                if (c.extraLoads) {
                    for (const extra of c.extraLoads) await r.loadEffect(extra)
                }
                await r.loadEffect(c.id)
                const eff = getEffect(c.id)
                const capFlag = usesProgramCamera(eff)
                const renderPose = async (patch) => {
                    if (c.isFlow) {
                        await r.compile('search synth\nsolid().write(o0)\nrender(o0)')
                        await r.compile(c.dsl)
                        r.stop()
                        if (patch) r.camera.set(patch)
                        for (let step = 0; step < 3; step++) await r.render(step * 0.05)
                    } else {
                        const cam0 = c.isScene ? baseCam : defaultProgramCamera()
                        const nextCam = patch ? { ...cam0, ...patch } : cam0
                        r.camera.set(nextCam)
                        r.pipeline.markEdit?.()
                        await r.render(0.25)
                        r.camera.set(nextCam)
                        await r.render(0.25)
                    }
                    await r.pipeline.backend.device?.queue?.onSubmittedWorkDone?.()
                    const { data } = await r.pipeline.backend.readPixels(r.pipeline.surfaces.get('o0').read)
                    return Array.from(data)
                }
                await r.compile(c.dsl)
                r.stop()
                const baseCam = readCam()
                const cam0 = baseCam
                const base = await renderPose(null)
                const poseDiffs = {}
                const poseFrames = { base }
                for (const p of poses) {
                    const nextPatch = c.isFlow
                        ? (p.name === 'pos' ? { pos: [cam0.pos[0] + 1.5, cam0.pos[1] + 0.8, cam0.pos[2] + 1.2] }
                            : p.name === 'target' ? { target: [cam0.target[0] + 0.6, cam0.target[1] - 0.5, cam0.target[2]] }
                            : p.name === 'fov' ? { fov: 95 }
                            : p.patch)
                        : p.patch
                    const frame = await renderPose(nextPatch)
                    poseFrames[p.name] = frame
                    poseDiffs[p.name] = diff(base, frame)
                }
                const resetFrame = await renderPose(c.isFlow ? cam0 : null)
                const resetDiff = diff(base, resetFrame)
                results[c.id] = { capFlag, poseDiffs, resetDiff, poseFrames }
            }
            return {
                actualBackend: r.pipeline.backend.getName().toLowerCase(),
                nonCamera,
                results,
            }
        }, { baseUrl, backend, cases: CASES, poses: POSES })
        assert.deepEqual(errors, [], `${backend}: browser errors`)
        assert.equal(byBackend[backend].actualBackend, backend, `expected ${backend}`)
        assert.equal(byBackend[backend].nonCamera.noise, false, `${backend}: synth/noise must not use program camera`)
        assert.equal(byBackend[backend].nonCamera.blur, false, `${backend}: filter/blur must not use program camera`)
        await page.close()
    }

    for (const c of CASES) {
        for (const backend of ['webgl2', 'webgpu']) {
            const entry = byBackend[backend].results[c.id]
            assert.equal(entry.capFlag, c.expectCap, `${backend} ${c.id}: usesProgramCamera mismatch`)
            for (const p of POSES) {
                assert.ok(entry.poseDiffs[p.name].changed > 0, `${backend} ${c.id}: ${p.name} produced no pixel change`)
            }
            assert.equal(entry.resetDiff.maxD, 0, `${backend} ${c.id}: reset did not return bit-identical frame (maxD=${entry.resetDiff.maxD})`)
        }
        // Cross-backend agreement on standalone shader poses (allow small tolerance on rasterized/analytic shading)
        const gl = byBackend.webgl2.results[c.id].poseFrames
        const gpu = byBackend.webgpu.results[c.id].poseFrames
        for (const key of ['base', 'pos', 'target', 'up', 'fov']) {
            let maxD = 0, meanSum = 0
            for (let i = 0; i < gl[key].length; i += 4) {
                const d = Math.max(Math.abs(gl[key][i] - gpu[key][i]), Math.abs(gl[key][i + 1] - gpu[key][i + 1]), Math.abs(gl[key][i + 2] - gpu[key][i + 2]))
                if (d > maxD) maxD = d
                meanSum += d
            }
            const mean = meanSum / (gl[key].length / 4)
            assert.ok(mean <= 3.0, `${c.id} ${key}: WebGL2/WebGPU mean diff ${mean.toFixed(2)} > 3.0 (maxD=${maxD})`)
        }
        console.log(`PASS ${c.id}: cap=${c.expectCap}, all 4 poses moved, reset maxD=0 on WebGL2+WebGPU`)
    }
    console.log(`\nAll ${CASES.length} new 2.x camera collection checks passed on WebGL2 and WebGPU.`)
} finally {
    await browser.close()
    await releaseServer()
}
