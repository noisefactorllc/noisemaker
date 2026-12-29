// A scene renders at its chain's place in the program, as any other chain's
// first step does. It reads this frame of a surface that an earlier chain
// writes, and the previous frame of one that only a later chain writes.
//
// On each backend:
// - The seek test: a scene that reads an animated surface written earlier in
//   the program renders the same frame after a seek as in playback.
// - Same-frame reads: on its first frame, a scene reads what an earlier chain
//   wrote in that frame, in materials-lab.dsl and in a scene of one box.
// - Previous-frame reads: a scene reads the previous frame of a surface that
//   only a later chain writes, and the compiler names that surface (S015).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeSrgb, encodeSrgb } from '../src/runtime/display-p3-conversion.js'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SIZE = 128
const EFFECTS = ['synth/solid', 'synth/noise', 'synth/gradient', 'filter/bloom', 'filter/vignette', 'filter/tint', 'filter/invert']

const materialsLab = fs.readFileSync(path.join(root, 'demo/shaders/scenes/materials-lab.dsl'), 'utf8')
// A box that fills the view, coloured by a surface. Its ambient light is the
// only light, so the box shows the surface's colour.
const boxScene = surface => `scene(
  ambient: 1,
  background: [0, 0, 0],
  camera(pos: [0, 0, 3], target: [0, 0, 0], fov: 60),
  mesh("box", size: [2, 2, 2]).material(surface(${surface}))
).write(o0)`
// Both an emissive material and a white dielectric under uniform light
// reproduce the input radiance. Apply coverage and exposure in linear light.
// Tint brings the result into readPixels' byte range only after the scene.
const extendedRgb = [2.5, -0.5, 0.5]
const extendedScene = environment => `search synth, filter
gamut p3
solid(color: vec3(${extendedRgb.join(', ')}), alpha: 0.5).write(o2)
scene(
  ambient: 0, ssao: 0, reflections: 0, exposure: 0.5,
  camera(pos: [0, 0, 3], target: [0, 0, 0], fov: 60),
  ${environment ? 'environment(o2, intensity: 1),' : ''}
  mesh("box", size: [2, 2, 2]).material(${environment ? 'solid(color: [1, 1, 1])' : 'surface(o2).emit(strength: 1)'})
).write(o1)
read(o1).tint(color: vec3(0.5, 0.5, 0.5), alpha: 0.5).write(o0)
render(o0)`
const filterBetweenScenes = (producer, consumer, reversed) => {
    const lines = [producer, 'read(o1).invert().write(o2)', consumer]
    return ['search synth, filter', ...(reversed ? lines.reverse() : lines), 'render(o0)'].join('\n')
}
const filteredScenes = (reversed, surface = 'o2') => {
    const producer = `scene(
  ambient: 1, ssao: 0, reflections: 0,
  mesh("box", size: [2, 2, 2]).material(solid(color: [time, 0.2, 0.1]))
).write(o1)`
    return filterBetweenScenes(producer, boxScene(surface), reversed)
}
const litScenes = (reversed, environment) => {
    const lighting = `ambient: 0.5, ssao: 0, reflections: 0,
  gi(mode: "full"),
  light(type: "directional", dir: [0, -1, -1], shadow: true)`
    const producer = `scene(
  ${lighting},
  mesh("box", size: [2, 2, 2]).material(solid(color: [time, 0.2, 0.1]))
).write(o1)`
    const receiver = environment
        ? `environment(${environment}),
  mesh("box", size: [2, 2, 2]).material(solid(color: [0.4, 0.4, 0.4]))`
        : `mesh("box", size: [1.2, 1.2, 0.2], pos: [-0.8, 0, 0]).material(surface(o2)),
  mesh("box", size: [1.2, 1.2, 0.2], pos: [0.8, 0, 0]).material(surface(previous(o2)))`
    const consumer = `scene(
  ${lighting},
  camera(pos: [0, 0, 3], target: [0, 0, 0], fov: 60),
  ${receiver}
).write(o0)`
    return filterBetweenScenes(producer, consumer, reversed)
}
const animated = `search synth
noise(scaleX: 4, scaleY: 4, speed: 1, colorMode: 1).write(o2)
${boxScene('o2')}
render(o0)`
const earlierWriter = `search synth
solid(color: #ff8000).write(o2)
${boxScene('o2')}
render(o0)`
const laterWriter = `search synth
${boxScene('o2')}
solid(color: #ff8000).write(o2)
render(o0)`

process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const { compile } = await import('../src/lang/index.js')
const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()
let failures = 0
const check = async (name, fn) => {
    try {
        await fn()
        console.log(`PASS ${name}`)
    } catch (error) {
        failures++
        console.error(`FAIL ${name}: ${error.message}`)
    }
}

try {
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.evaluate(async ({ baseUrl, effects }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
            window.programOrder = {
                // A fresh renderer on its own canvas, so no frame carries over.
                async open(backend, size) {
                    const canvas = document.createElement('canvas')
                    canvas.width = size
                    canvas.height = size
                    document.body.appendChild(canvas)
                    const r = new CanvasRenderer({ canvas, width: size, height: size,
                        basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                    await r.loadManifest()
                    await r.loadEffects(effects)
                    return r
                },
                // Render the times in order; return o0 after the last, and the backend.
                async frames(backend, size, dsl, times, initialDsl) {
                    const r = await this.open(backend, initialDsl ? size / 2 : size)
                    try {
                        if (initialDsl) {
                            await r.compile(initialDsl)
                            r.stop()
                            await r.render(0.125)
                            r.resize(size, size)
                        }
                        await r.compile(dsl)
                        r.stop()
                        for (const time of times) await r.render(time)
                        await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
                        const surface = r.pipeline.surfaces.get('o0')
                        const pixels = await r.pipeline.backend.readPixels(surface.read)
                        return { backend: r.pipeline.backend.getName().toLowerCase(), data: Array.from(pixels.data) }
                    } finally {
                        r.dispose?.()
                    }
                }
            }
        }, { baseUrl, effects: EFFECTS })
        const frames = (dsl, times, initialDsl) => page.evaluate(({ backend, size, dsl, times, initialDsl }) =>
            window.programOrder.frames(backend, size, dsl, times, initialDsl), { backend, size: SIZE, dsl, times, initialDsl })
        const centre = data => data.slice(((SIZE / 2) * SIZE + SIZE / 2) * 4, ((SIZE / 2) * SIZE + SIZE / 2) * 4 + 4)
        const differing = (a, b) => a.reduce((count, value, i) => count + (value !== b[i] ? 1 : 0), 0)

        await check(`${backend}: alternating shadow depth formats preserve both scene images`, async () => {
            const lit = 'scene(gi(mode: "full"), light(dir: [0, -1, -1]), mesh("box", size: [2, 2, 2]))'
            const shadow = 'scene(light(dir: [0, -1, -1], shadow: true), mesh("box", size: [2, 2, 2]))'
            for (const [first, last] of [[lit, shadow], [shadow, lit]]) {
                const tail = `${last}.write(o0)\nrender(o0)`
                const single = await frames(`search synth\n${tail}`, [0.25, 0.25])
                const both = await frames(`search synth\n${first}.write(o1)\n${tail}`, [0.25, 0.25])
                assert.equal(both.backend, backend)
                assert.ok(centre(single.data)[0] > 0, 'the reference box must be visible')
                assert.equal(differing(single.data, both.data), 0, 'depth layout switch changed the final draw')
            }
        })

        await check(`${backend}: scene materials follow filtered writes and explicit frame history in either order`, async () => {
            const first = await frames(filteredScenes(false), [0.25])
            const next = await frames(filteredScenes(false), [0.75])
            assert.equal(first.backend, backend)
            assert.ok(centre(first.data)[0] > centre(next.data)[0], 'inversion must darken the rising red channel')
            const reordered = await frames(filteredScenes(true), [0.75])
            assert.equal(differing(next.data, reordered.data), 0, 'current material changed with statement order')
            for (const reversed of [false, true]) {
                const history = await frames(filteredScenes(reversed, 'previous(o2)'), [0.25, 0.75])
                assert.equal(history.backend, backend)
                assert.equal(differing(first.data, history.data), 0, 'material did not sample the preceding filtered frame')
            }
        })

        await check(`${backend}: shadowed full GI scenes keep current and previous filtered materials distinct`, async () => {
            // Invert makes the newer red darker. Only the right box should
            // retain the earlier colour from the same filtered surface.
            const red = (data, x) => data[((SIZE / 2) * SIZE + x) * 4]
            const ordered = await frames(litScenes(false), [0.25, 0.75])
            const reversed = await frames(litScenes(true), [0.25, 0.75])
            assert.equal(ordered.backend, backend)
            assert.equal(reversed.backend, backend)
            const current = red(ordered.data, SIZE / 4)
            const previous = red(ordered.data, 3 * SIZE / 4)
            assert.ok(current > 0 && previous > current, `current red ${current}, previous red ${previous}`)
            assert.equal(differing(ordered.data, reversed.data), 0, 'lit materials changed with statement order')
        })

        await check(`${backend}: filtered environment history survives a resize and a change of scene order`, async () => {
            const first = await frames(litScenes(false, 'o2'), [0.25])
            const current = await frames(litScenes(false, 'o2'), [0.75])
            assert.equal(first.backend, backend)
            assert.equal(current.backend, backend)
            assert.ok(centre(first.data)[0] > centre(current.data)[0], 'lighting must follow the inverted red channel')
            for (const reversed of [false, true]) {
                const history = await frames(litScenes(reversed, 'previous(o2)'), [0.25, 0.75], litScenes(!reversed, 'o2'))
                assert.equal(history.backend, backend)
                assert.equal(history.data.length, first.data.length)
                assert.equal(differing(history.data, first.data), 0, 'lighting did not sample the previous filtered frame')
            }
        })

        await check(`${backend}: materials-lab.dsl's scene reads this frame's o2 and o3 on its first frame`, async () => {
            // Its scene reads surface(o2) and environment(o3), which the chains
            // before it write. A first frame at a time renders as a second
            // frame at the same time does, which reads the same o2 and o3 from
            // the frame before. (After a seek through other times, the scene's
            // own clock differs, so the test compares a repeated time.)
            const first = await frames(materialsLab, [0.5])
            assert.equal(first.backend, backend, 'the requested backend must execute')
            const second = await frames(materialsLab, [0.5, 0.5])
            assert.equal(differing(first.data, second.data), 0, 'the first frame differs from the second at the same time')
        })

        await check(`${backend}: a scene that reads an animated surface renders the same frame after a seek as in playback`, async () => {
            const seek = await frames(animated, [0.5])
            const playback = await frames(animated, [0.1, 0.2, 0.3, 0.4, 0.5])
            assert.equal(differing(seek.data, playback.data), 0, 'o0 after a seek differs from o0 in playback')
            // The surface moves, so the frame before does differ.
            const before = await frames(animated, [0.4])
            assert.ok(differing(before.data, playback.data) > 0, 'the animated surface must change between the frames')
        })

        await check(`${backend}: on its first frame, a scene reads what an earlier chain wrote in that frame`, async () => {
            const [r, g, b] = centre((await frames(earlierWriter, [0])).data)
            assert.ok(r > 128 && g > 32 && b < 32, `the box shows the earlier chain's orange: ${[r, g, b]}`)
        })

        for (const environment of [false, true]) {
            await check(`${backend}: gamut p3 preserves signed and bright ${environment ? 'environment' : 'material'} RGB`, async () => {
                const frame = await frames(extendedScene(environment), [0])
                assert.equal(frame.backend, backend)
                const actual = centre(frame.data)
                const expected = extendedRgb.map(v => Math.round(255 * (0.25 + 0.5 * encodeSrgb(0.25 * decodeSrgb(v)))))
                assert.ok(expected.every((v, i) => Math.abs(actual[i] - v) <= 2), `expected ${expected}, got ${actual}`)
                assert.equal(actual[3], 255)
            })
        }

        await check(`${backend}: a scene reads the previous frame of a surface that only a later chain writes`, async () => {
            const [r1, g1, b1] = centre((await frames(laterWriter, [0])).data)
            assert.ok(r1 < 16 && g1 < 16 && b1 < 16, `the first frame's box has nothing to show yet: ${[r1, g1, b1]}`)
            const [r2, g2, b2] = centre((await frames(laterWriter, [0, 0.1])).data)
            assert.ok(r2 > 128 && g2 > 32 && b2 < 32, `the second frame's box shows the first frame's orange: ${[r2, g2, b2]}`)
        })

        assert.deepEqual(errors, [], `${backend}: browser errors`)
        await page.close()
    }

    await check('the compiler names a surface that the scene reads from a later chain (S015)', async () => {
        const named = program => compile(program).diagnostics.filter(d => d.code === 'S015').map(d => [d.severity, d.identifier])
        assert.deepEqual(named(laterWriter), [['info', 'o2']])
        assert.deepEqual(named(earlierWriter), [])
        assert.deepEqual(named(materialsLab), [])
    })
} finally {
    await browser.close()
    await releaseServer()
}

if (failures) {
    console.error(`\n${failures} program-order check(s) failed`)
    process.exit(1)
}
console.log('\nAll scene program-order checks passed.')
