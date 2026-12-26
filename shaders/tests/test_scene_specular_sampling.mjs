#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import * as browserHelpers from '../../scripts/lib/shader-test-browser.mjs'

// Small bright sources expose gaps in a rough specular integration kernel:
// each point sample makes a separate spot instead of one continuous lobe.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const size = 512
const materialsLab = fs.readFileSync(path.join(root, 'demo/shaders/scenes/materials-lab.dsl'), 'utf8')
const bindingsVolumeScene = fs.readFileSync(
    path.join(root, 'shaders/tests/fixtures/scene-composition/bindings-volume-scene.dsl'),
    'utf8'
)
const probeScene = materialsLab.replace(/read\(o0\)\.bloom\([^\n]+\n/, '').replace('render(o1)', 'render(o0)')
const noProbeScene = probeScene.replace(/  reflectionProbe: \[[^\n]+\n/, '').replace(/  reflectionProbeSize: [^\n]+\n/, '')
const environmentScene = roughness => `search synth
polygon(sides: 64, radius: 0.045, smooth: 0.002, fgColor: [1, 1, 1], bgColor: [0, 0, 0]).write(o3)
scene(
  background: [0, 0, 0], ambient: 0, ssao: 0, reflections: 0,
  camera(fov: 35, pos: [0, 0, 5], target: [0, 0, 0]),
  environment(o3, intensity: 3),
  mesh("sphere", radius: 1, segments: 64)
    .material(solid(color: [0.8, 0.8, 0.8]).pbr(metallic: 1, roughness: ${roughness}))
).write(o0)
render(o0)`

const isolatedProbeScene = (source = true) => `search synth
scene(
  background: [0, 0, 0], ambient: 0, ssao: 0, reflections: 1,
  reflectionProbe: [0, 0, 1.1], reflectionProbeSize: 128,
  camera(fov: 35, pos: [0, 0, 5], target: [0, 0, 0]),
  mesh("sphere", radius: 1, segments: 64)
    .material(solid(color: [0.8, 0.8, 0.8]).pbr(metallic: 1, roughness: 0.6))
  ${source ? ', mesh("sphere", radius: 0.3, pos: [3, 0, 3]).material(solid(color: [1, 1, 1]).emit(strength: 3))' : ''}
).write(o0)
render(o0)`

const brightness = (data, at) => Math.max(data[at], data[at + 1], data[at + 2])
function centroid(frame) {
    let mass = 0, x = 0, y = 0, maximum = 0
    for (let i = 0; i < frame.width * frame.height; i++) {
        const value = brightness(frame.data, i * 4)
        maximum = Math.max(maximum, value)
        mass += value
        x += i % frame.width * value
        y += Math.floor(i / frame.width) * value
    }
    return { x: x / mass, y: y / mass, mass, maximum }
}

function assertSingleSource(frame, backend, name) {
    const peak = centroid(frame).maximum
    assert.ok(peak >= 40, `${backend}: ${name} must remain visible (peak ${peak})`)
    for (const fraction of [0.55, 0.7, 0.85, 0.95]) {
        const core = connectedBright(frame, brightness, peak * fraction, 8)
        assert.equal(core.components, 1,
            `${backend}: ${name} must have one highlight at ${fraction} of peak (${JSON.stringify(core)})`)
    }
}

function connectedBright(frame, strength, threshold, area = 20) {
    const { data, width, height } = frame
    const seen = new Uint8Array(width * height)
    const queue = new Int32Array(width * height)
    let components = 0
    let pixels = 0
    let maximum = 0
    const bright = index => strength(data, index * 4) >= threshold
    for (let index = 0; index < seen.length; index++) {
        if (seen[index] || !bright(index)) continue
        let head = 0
        let tail = 0
        queue[tail++] = index
        seen[index] = 1
        while (head < tail) {
            const current = queue[head++]
            const value = strength(data, current * 4)
            maximum = Math.max(maximum, value)
            const x = current % width
            const y = Math.floor(current / width)
            for (const next of [x > 0 ? current - 1 : -1, x + 1 < width ? current + 1 : -1,
                y > 0 ? current - width : -1, y + 1 < height ? current + width : -1]) {
                if (next < 0 || seen[next] || !bright(next)) continue
                seen[next] = 1
                queue[tail++] = next
            }
        }
        if (tail >= area) { components++; pixels += tail }
    }
    return { components, pixels, maximum }
}

const baseUrl = await acquireServer(undefined, root, effectsDir)
const browser = browserHelpers.launchShaderTestBrowser
    ? await browserHelpers.launchShaderTestBrowser()
    : await chromium.launch(browserHelpers.shaderTestBrowserOptions())
try {
    const bindingsVolumeFrames = {}
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width: size, height: size } })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
        try {
            await page.goto(`${baseUrl}/effects/manifest.json`)
            await page.setContent(`<link rel="icon" href="data:,"><style>body{margin:0}canvas{display:block}</style><canvas width="${size}" height="${size}"></canvas>`)
            await page.evaluate(async ({ baseUrl, backend, size }) => {
                const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
                window.renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: size, height: size,
                    basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                await renderer.loadManifest()
                await renderer.loadEffects(['synth/polygon', 'synth/noise', 'synth/gradient', 'synth3d/noise3d', 'filter/bloom', 'filter/vignette'])
            }, { baseUrl, backend, size })
            async function frame(dsl) {
                const actualBackend = await page.evaluate(async dsl => {
                    await renderer.dispose()
                    await renderer.compile(dsl)
                    renderer.stop()
                    for (let i = 0; i < 12; i++) await renderer.render(0)
                    await renderer.pipeline.backend.device?.queue.onSubmittedWorkDone()
                    return renderer.pipeline.backend.getName().toLowerCase()
                }, dsl)
                assert.equal(actualBackend, backend)
                return PNG.sync.read(await page.locator('canvas').screenshot())
            }

            const roughEnv = await frame(environmentScene(0.8))
            const lowEnv = await frame(environmentScene(0.08))
            const envLobe = connectedBright(roughEnv, (data, at) => Math.max(data[at], data[at + 1], data[at + 2]), 50)
            const lowLobe = connectedBright(lowEnv, (data, at) => Math.max(data[at], data[at + 1], data[at + 2]), 50)
            assert.ok(envLobe.pixels >= 100 && envLobe.maximum >= 50,
                `${backend}: rough environment source must remain visible (${JSON.stringify(envLobe)})`)
            assert.equal(envLobe.components, 1,
                `${backend}: rough environment source must form one continuous highlight (${JSON.stringify(envLobe)})`)
            // A dim bridge between repeated images is not a single reflection.
            // One isolated emitter must retain one lobe through its bright core.
            assertSingleSource(roughEnv, backend, 'one environment source')
            assert.equal(lowLobe.components, 1,
                `${backend}: low roughness must retain a single sharp source (${JSON.stringify(lowLobe)})`)
            assert.ok(lowLobe.maximum >= 180, `${backend}: a polished surface must preserve source brightness`)
            const roughHalf = connectedBright(roughEnv, brightness, envLobe.maximum * 0.5)
            const lowHalf = connectedBright(lowEnv, brightness, lowLobe.maximum * 0.5)
            assert.ok(roughHalf.pixels > lowHalf.pixels * 5,
                `${backend}: material roughness must broaden one reflection while polished detail remains sharp`)

            const reverseView = await frame(environmentScene(0.8).replace('pos: [0, 0, 5]', 'pos: [0, 0, -5]'))
            assertSingleSource(reverseView, backend, 'environment source from reverse view')
            const right = centroid(roughEnv), left = centroid(reverseView)
            assert.ok(right.x > 290 && left.x < 222,
                `${backend}: the +X source must reflect on the correct side of each view (${JSON.stringify({ right, left })})`)
            assert.ok(Math.abs(right.x + left.x - (size - 1)) < 3 && Math.abs(right.y - left.y) < 2,
                `${backend}: reflection must follow the camera's world orientation`)
            const absent = await frame(environmentScene(0.8).replace('environment(o3, intensity: 3),', ''))
            assert.equal(centroid(absent).maximum, 0, `${backend}: absent environment source must leave no reflection`)

            const isolatedProbe = await frame(isolatedProbeScene())
            assertSingleSource(isolatedProbe, backend, 'one captured emitter')
            const probeCenter = centroid(isolatedProbe)
            assert.ok(probeCenter.x > 280 && Math.abs(probeCenter.y - (size - 1) / 2) < 3,
                `${backend}: captured emitter must reflect in its world direction (${JSON.stringify(probeCenter)})`)
            const absentProbe = await frame(isolatedProbeScene(false))
            assert.equal(centroid(absentProbe).maximum, 0, `${backend}: removed emitter must leave no probe reflection`)

            const probe = await frame(probeScene)
            const noProbe = await frame(noProbeScene)
            const probeLobe = connectedBright(probe, (data, at) => {
                const x = (at / 4) % size
                const y = Math.floor(at / (4 * size))
                if (((x - 382) / 60) ** 2 + ((y - 342) / 55) ** 2 > 0.86) return 0
                return Math.max(0, data[at] - noProbe.data[at], data[at + 1] - noProbe.data[at + 1],
                    data[at + 2] - noProbe.data[at + 2])
            }, 20, 8)
            assert.ok(probeLobe.pixels >= 100 && probeLobe.maximum >= 20,
                `${backend}: the probe's emissive source must remain visible (${JSON.stringify(probeLobe)})`)
            assert.ok(probeLobe.components <= 2,
                `${backend}: rough probe highlight must be continuous (${JSON.stringify(probeLobe)})`)
            bindingsVolumeFrames[backend] = {}
            for (const time of [0, 0.25]) {
                bindingsVolumeFrames[backend][time] = await page.evaluate(async ({ dsl, time }) => {
                    await renderer.dispose()
                    await renderer.compile(dsl)
                    renderer.stop()
                    await renderer.render(time)
                    await renderer.pipeline.backend.device?.queue.onSubmittedWorkDone()
                    const read = await renderer.pipeline.backend.readPixels('scene_color')
                    return Array.from(read.data)
                }, { dsl: bindingsVolumeScene, time })
            }
            assert.deepEqual(errors, [], `${backend}: console errors`)
            console.log(`PASS ${backend}: one source yields one reflection, world orientation follows the camera, removed sources vanish, polished detail stays sharp`)
        } finally { await page.close() }
    }
    for (const time of [0, 0.25]) {
        const gl = bindingsVolumeFrames.webgl2[time]
        const gpu = bindingsVolumeFrames.webgpu[time]
        assert.equal(gl.length, gpu.length)
        let maxDelta = 0
        for (let i = 0; i < gl.length; i++) {
            const delta = Math.abs(gl[i] - gpu[i])
            if (delta > maxDelta) maxDelta = delta
        }
        assert.ok(maxDelta <= 6,
            `bindings-volume-scene.dsl WebGPU vs WebGL2 maxDelta at t=${time} must stay <= 6 (got ${maxDelta})`)
        console.log(`PASS cross-backend bindings-volume-scene.dsl t=${time}: maxDelta=${maxDelta} (ceiling 6)`)
    }
} finally {
    await browser.close()
    await releaseServer()
}
