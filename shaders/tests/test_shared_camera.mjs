// One program camera, shared by the scene, the landscape and the particles.
//
// shared-camera.dsl puts a scene sphere, a landscape block and a particle
// marker at one world point, each on its own surface. shared-camera-ortho.dsl
// keeps the landscape and the particles, in ortho mode, because the scene
// renders in perspective only. This check moves the program camera along a
// fixed path of eight positions, one of them rolled, and reads each marker's
// surface. On each backend, at 1024 x 1024 and at 1920 x 1080, every marker's
// centre must lie within 1 pixel of every other marker's centre, and of the
// point the camera contract projects.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { defaultProgramCamera, projectionMatrix, viewMatrix } from '../src/scene/camera-contract.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const fixtures = path.join(root, 'shaders/tests/fixtures/camera')
const POINT = [0.3, 0.2, -0.25]
const TOLERANCE = 1
const SIZES = [[1024, 1024], [1920, 1080]]
const PROGRAMS = [
    { name: 'perspective', file: 'shared-camera.dsl', projection: 'perspective', markers: { scene: 'o1', landscape: 'o2', particles: 'o3' } },
    { name: 'ortho', file: 'shared-camera-ortho.dsl', projection: 'orthographic', markers: { landscape: 'o2', particles: 'o3' } },
]
// The camera path. Every position looks at the origin, so the marker point is
// off the image centre and moves across the image as the camera moves. The
// seventh position rolls the camera by 30 degrees.
const PATH = [
    { pos: [0, 0, 3], up: [0, 1, 0] },
    { pos: [2, 1, 2], up: [0, 1, 0] },
    { pos: [-2.5, 0.5, 1.5], up: [0, 1, 0] },
    { pos: [0, 3, 0.5], up: [0, 1, 0] },
    { pos: [1.5, -1, -2.5], up: [0, 1, 0] },
    { pos: [-1, 2, -2], up: [0, 1, 0] },
    { pos: [0, 0.5, 3], up: [0.5, Math.sqrt(3) / 2, 0] },
    { pos: [2.5, -0.5, 0.5], up: [0, 1, 0] },
].map(step => ({ ...step, target: [0, 0, 0], fov: 60, height: 2 }))

/** The pixel position, from the top left, where the camera contract puts a world point. */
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

process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()
let failures = 0
let checks = 0
try {
    for (const backend of ['webgl2', 'webgpu']) {
        for (const [width, height] of SIZES) {
            for (const program of PROGRAMS) {
                const dsl = fs.readFileSync(path.join(fixtures, program.file), 'utf8')
                const page = await browser.newPage({ viewport: { width, height } })
                const errors = []
                page.on('pageerror', error => errors.push(error.message))
                page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
                try {
                    await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                    await page.setContent(`<canvas width="${width}" height="${height}"></canvas>`)
                    const actual = await page.evaluate(async ({ baseUrl, backend, width, height, dsl }) => {
                        const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
                        const r = new CanvasRenderer({ canvas: document.querySelector('canvas'), width, height,
                            basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                        window.sharedCamera = r
                        await r.loadManifest()
                        await r.loadEffects(['synth/polygon', 'synth/solid', 'synth3d/heightmap3d', 'render/renderLandscape3d',
                            'render/pointsEmit', 'points/heightGrid', 'render/pointsRender'])
                        await r.compile(dsl)
                        r.stop()
                        return r.pipeline.backend.getName().toLowerCase()
                    }, { baseUrl, backend, width, height, dsl })
                    assert.equal(actual, backend, 'the requested backend must execute')
                    for (const [index, camera] of PATH.entries()) {
                        const surfaces = await page.evaluate(async ({ camera, markers }) => {
                            const r = window.sharedCamera
                            r.camera = camera
                            r.pipeline.markEdit?.()
                            // Two frames, so both buffers of every surface hold this camera's frame.
                            await r.render(0)
                            await r.render(0)
                            await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
                            // The centre of each surface's lit pixels, from the top
                            // left, is found here, so that only it leaves the page.
                            const out = {}
                            for (const [marker, surface] of Object.entries(markers)) {
                                const entry = r.pipeline.surfaces.get(surface)
                                const { width, height, data } = await r.pipeline.backend.readPixels(entry.read)
                                let count = 0, x = 0, y = 0
                                for (let row = 0; row < height; row++) {
                                    for (let column = 0; column < width; column++) {
                                        const i = (row * width + column) * 4
                                        if (data[i] || data[i + 1] || data[i + 2]) {
                                            count++
                                            x += column + 0.5
                                            y += row + 0.5
                                        }
                                    }
                                }
                                out[marker] = { width, height, count, centre: count ? [x / count, y / count] : null }
                            }
                            return out
                        }, { camera, markers: program.markers })
                        const expected = expectedPixel(POINT, camera, [width, height], program.projection)
                        const centres = {}
                        const label = `${backend} ${width}x${height} ${program.name} camera ${index + 1}`
                        try {
                            for (const [marker, { width: surfaceWidth, height: surfaceHeight, count, centre }] of Object.entries(surfaces)) {
                                assert.deepEqual([surfaceWidth, surfaceHeight], [width, height], `${marker}: surface size`)
                                assert.ok(count > 0, `${marker}: the marker is not drawn`)
                                centres[marker] = centre
                                const offset = distance(centre, expected)
                                assert.ok(offset <= TOLERANCE, `${marker}: centre ${centre.map(v => v.toFixed(2))} is ${offset.toFixed(3)} px from the projected point ${expected.map(v => v.toFixed(2))}`)
                            }
                            const names = Object.keys(centres)
                            for (let a = 0; a < names.length; a++) {
                                for (let b = a + 1; b < names.length; b++) {
                                    const gap = distance(centres[names[a]], centres[names[b]])
                                    assert.ok(gap <= TOLERANCE, `${names[a]} and ${names[b]} are ${gap.toFixed(3)} px apart`)
                                }
                            }
                            checks++
                            console.log(`PASS ${label}: offsets from the projected point ${Object.entries(centres).map(([n, c]) => `${n} (${(c[0] - expected[0]).toFixed(3)}, ${(c[1] - expected[1]).toFixed(3)})`).join(', ')} px`)
                        } catch (error) {
                            failures++
                            console.error(`FAIL ${label}: ${error.message}`)
                        }
                    }
                    assert.deepEqual(errors, [], `${backend} ${width}x${height} ${program.name}: browser errors`)
                } finally {
                    await page.close()
                }
            }
        }
    }
} finally {
    await browser.close()
    await releaseServer()
}

if (failures) {
    console.error(`\n${failures} of ${failures + checks} shared-camera checks failed`)
    process.exit(1)
}
console.log(`\nAll ${checks} shared-camera checks passed.`)
