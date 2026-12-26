#!/usr/bin/env node
/**
 * Regression test for negative HDR values reaching scene tonemapPresentShader:
 *   1. cell(seed: 2) produces negative channels that smooth metallic surfaces
 *      reflect through environment(o3, intensity: 1.5). Clamping hdr >= 0
 *      before Reinhard tone mapping and gamma pow avoids NaN in o0 and prevents
 *      NaN from spreading through downstream 2D filters on WebGL2 and WebGPU.
 *   2. Non-negative cell(seed: 2, variation: 0) renders finite visible output.
 *   3. gamut p3 preserves signed extended-sRGB output through nmEncodeSrgb
 *      without NaN and without clamping negative extended-sRGB channels.
 *
 *   node shaders/tests/test_scene_tonemap_finite_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { decodeRawTextureValues } from '../../scripts/lib/w25-noise-range.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const backendArg = process.argv.indexOf('--backend')
const requested = backendArg >= 0 ? process.argv[backendArg + 1] : 'both'
const backends = requested === 'both' ? ['webgl2', 'webgpu'] : [requested]
if (!backends.every((b) => b === 'webgpu' || b === 'webgl2')) {
    throw new Error(`backend must be webgl2, webgpu, or both (got ${requested})`)
}

const SIZE = 256

const NEGATIVE_HDR_REPRO = `search synth, filter
cell(seed: 2).write(o3)
scene(
  background: [0, 0, 0], ambient: 0, ssao: 0, reflections: 0,
  camera(fov: 35, pos: [0, 0, 5], target: [0, 0, 0]),
  environment(o3, intensity: 1.5),
  mesh("sphere", radius: 1, segments: 64)
    .material(solid(color: [0.8, 0.8, 0.8]).pbr(metallic: 1, roughness: 0.02))
).write(o0)
read(o0).blur(radiusX: 4, radiusY: 4).write(o1)
render(o1)`

const VARIATION_ZERO_SCENE = `search synth
cell(seed: 2, variation: 0).write(o3)
scene(
  background: [0, 0, 0], ambient: 0, ssao: 0, reflections: 0,
  camera(fov: 35, pos: [0, 0, 5], target: [0, 0, 0]),
  environment(o3, intensity: 1.5),
  mesh("sphere", radius: 1, segments: 64)
    .material(solid(color: [0.8, 0.8, 0.8]).pbr(metallic: 1, roughness: 0.02))
).write(o0)
render(o0)`

const GAMUT_P3_SCENE = `search synth
gamut p3
cell(seed: 2).write(o3)
scene(
  background: [0, 0, 0], ambient: 0, ssao: 0, reflections: 0,
  camera(fov: 35, pos: [0, 0, 5], target: [0, 0, 0]),
  environment(o3, intensity: 1.5),
  mesh("sphere", radius: 1, segments: 64)
    .material(solid(color: [0.8, 0.8, 0.8]).pbr(metallic: 1, roughness: 0.02))
).write(o0)
render(o0)`

function rgbMinMax(values) {
    let minVal = Infinity
    let maxVal = -Infinity
    for (let i = 0; i < values.length; i += 4) {
        for (let c = 0; c < 3; c++) {
            const v = values[i + c]
            if (v < minVal) minVal = v
            if (v > maxVal) maxVal = v
        }
    }
    return { minVal, maxVal }
}

async function runBackend(browser, baseUrl, backendName) {
    const preferWebGPU = backendName === 'webgpu'
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 })
    const errors = []
    await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
        if (['warning', 'error'].includes(m.type())) {
            const text = m.text()
            if (m.type() === 'warning' && text.includes('GL Driver Message (OpenGL, Performance')) return
            if (/Readback|Software WebGL|swiftshader/i.test(text)) return
            errors.push(text)
        }
    })

    try {
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent(`<canvas id="canvas" width="${SIZE}" height="${SIZE}"></canvas>`)
        await page.evaluate(async ({ baseUrl: base, preferWebGPU: useGpu, size }) => {
            const { CanvasRenderer } = await import(`${base}/shaders/src/index.js`)
            const renderer = new CanvasRenderer({
                canvas: document.getElementById('canvas'),
                width: size,
                height: size,
                basePath: `${base}`,
                useBundles: true,
                bundlePath: `${base}/effects`,
                preferWebGPU: useGpu,
            })
            await renderer.loadManifest()
            await renderer.loadEffects(['synth/cell', 'filter/blur'])

            const readRawTexture = async (textureId) => {
                const b = renderer.pipeline.backend
                const tex = b.textures.get(textureId)
                if (!tex) throw new Error(`texture ${textureId} not found`)
                if (b.gl) {
                    const gl = b.gl
                    const oldFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING)
                    const fbo = gl.createFramebuffer()
                    try {
                        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
                        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0)
                        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
                        if (status !== gl.FRAMEBUFFER_COMPLETE) {
                            throw new Error(`framebuffer incomplete for ${textureId}: 0x${status.toString(16)}`)
                        }
                        const formatName = String(tex.format || '').toLowerCase()
                        if (formatName === 'rgba8' || formatName === 'rgba8unorm') {
                            const pixels = new Uint8Array(tex.width * tex.height * 4)
                            gl.readPixels(0, 0, tex.width, tex.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
                            return { width: tex.width, height: tex.height, format: 'rgba8', bytes: Array.from(pixels) }
                        }
                        const floats = new Float32Array(tex.width * tex.height * 4)
                        gl.readPixels(0, 0, tex.width, tex.height, gl.RGBA, gl.FLOAT, floats)
                        const bytes = new Uint8Array(floats.buffer, floats.byteOffset, floats.byteLength)
                        return { width: tex.width, height: tex.height, format: 'rgba32f', bytes: Array.from(bytes) }
                    } finally {
                        gl.bindFramebuffer(gl.FRAMEBUFFER, oldFbo)
                        gl.deleteFramebuffer(fbo)
                    }
                }

                const gpuFormat = String(tex.gpuFormat || tex.format || 'rgba16float').toLowerCase()
                const bytesPerPixel = gpuFormat.includes('32') ? 16 : (gpuFormat.includes('16') ? 8 : 4)
                const rowBytes = tex.width * bytesPerPixel
                const stride = Math.ceil(rowBytes / 256) * 256
                const buf = b.device.createBuffer({
                    size: stride * tex.height,
                    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
                })
                const encoder = b.device.createCommandEncoder()
                encoder.copyTextureToBuffer(
                    { texture: tex.handle },
                    { buffer: buf, bytesPerRow: stride },
                    { width: tex.width, height: tex.height },
                )
                b.queue.submit([encoder.finish()])
                await buf.mapAsync(GPUMapMode.READ)
                try {
                    const mapped = new Uint8Array(buf.getMappedRange())
                    const compact = new Uint8Array(rowBytes * tex.height)
                    for (let y = 0; y < tex.height; y++) {
                        compact.set(mapped.subarray(y * stride, y * stride + rowBytes), y * rowBytes)
                    }
                    return { width: tex.width, height: tex.height, format: gpuFormat, bytes: Array.from(compact) }
                } finally {
                    buf.unmap()
                    buf.destroy()
                }
            }

            window.runScene = async ({ dsl, surfaces }) => {
                await renderer.dispose()
                await renderer.compile(dsl)
                renderer.stop()
                await renderer.render(0)
                if (renderer.pipeline.backend.device?.queue) {
                    await renderer.pipeline.backend.device.queue.onSubmittedWorkDone()
                }
                const out = { backend: renderer.pipeline.backend.getName(), raw: {} }
                for (const name of surfaces) {
                    const texId = renderer.pipeline.surfaces.get(name)?.read ?? name
                    out.raw[name] = await readRawTexture(texId)
                }
                return out
            }
        }, { baseUrl, preferWebGPU, size: SIZE })

        const expectedBackend = preferWebGPU ? 'WebGPU' : 'WebGL2'

        // 1. Negative-HDR cell environment reflected by smooth metal + downstream 2D blur.
        const reproRes = await page.evaluate((arg) => window.runScene(arg), {
            dsl: NEGATIVE_HDR_REPRO,
            surfaces: ['o3', 'o0', 'o1'],
        })
        assert.equal(reproRes.backend, expectedBackend)
        const envVals = decodeRawTextureValues(new Uint8Array(reproRes.raw.o3.bytes), reproRes.raw.o3.format)
        const envStats = rgbMinMax(envVals)
        assert.ok(envStats.minVal < 0,
            `${backendName}: expected cell(seed: 2) environment to produce negative HDR input (min=${envStats.minVal})`)

        const sceneVals = decodeRawTextureValues(new Uint8Array(reproRes.raw.o0.bytes), reproRes.raw.o0.format)
        const sceneStats = rgbMinMax(sceneVals)
        assert.ok(sceneStats.minVal >= 0 && sceneStats.maxVal > 0.05,
            `${backendName}: tonemapped o0 must stay non-negative and visible (min=${sceneStats.minVal}, max=${sceneStats.maxVal})`)

        const blurVals = decodeRawTextureValues(new Uint8Array(reproRes.raw.o1.bytes), reproRes.raw.o1.format)
        const blurStats = rgbMinMax(blurVals)
        assert.ok(blurStats.maxVal > 0.05,
            `${backendName}: downstream 2D blur o1 must remain finite and visible (max=${blurStats.maxVal})`)
        console.log(`PASS ${backendName} negative-HDR tonemap finite (envMin=${envStats.minVal.toFixed(4)}, o0=[${sceneStats.minVal.toFixed(4)},${sceneStats.maxVal.toFixed(4)}], blurMax=${blurStats.maxVal.toFixed(4)})`)

        // 2. Non-negative variation: 0 control.
        const varZeroRes = await page.evaluate((arg) => window.runScene(arg), {
            dsl: VARIATION_ZERO_SCENE,
            surfaces: ['o3', 'o0'],
        })
        assert.equal(varZeroRes.backend, expectedBackend)
        const varZeroEnv = decodeRawTextureValues(new Uint8Array(varZeroRes.raw.o3.bytes), varZeroRes.raw.o3.format)
        const varZeroScene = decodeRawTextureValues(new Uint8Array(varZeroRes.raw.o0.bytes), varZeroRes.raw.o0.format)
        const varZeroStats = rgbMinMax(varZeroScene)
        assert.ok(rgbMinMax(varZeroEnv).minVal >= 0, `${backendName}: variation: 0 environment should stay non-negative`)
        assert.ok(varZeroStats.minVal >= 0 && varZeroStats.maxVal > 0.05,
            `${backendName}: variation: 0 scene o0 must stay finite and visible`)
        console.log(`PASS ${backendName} variation:0 scene finite (o0=[${varZeroStats.minVal.toFixed(4)},${varZeroStats.maxVal.toFixed(4)}])`)

        // 3. gamut p3 extended-color path preserves signed negative values without NaN.
        const p3Res = await page.evaluate((arg) => window.runScene(arg), {
            dsl: GAMUT_P3_SCENE,
            surfaces: ['o0'],
        })
        assert.equal(p3Res.backend, expectedBackend)
        const p3Vals = decodeRawTextureValues(new Uint8Array(p3Res.raw.o0.bytes), p3Res.raw.o0.format)
        const p3Stats = rgbMinMax(p3Vals)
        assert.ok(p3Stats.minVal < 0 && p3Stats.maxVal > 0.05,
            `${backendName}: gamut p3 must preserve signed extended-sRGB values without clamping (min=${p3Stats.minVal}, max=${p3Stats.maxVal})`)
        console.log(`PASS ${backendName} gamut p3 signed extended-color preserved (o0=[${p3Stats.minVal.toFixed(4)},${p3Stats.maxVal.toFixed(4)}])`)

        assert.deepEqual(errors, [], `${backendName}: browser errors`)
        return { sceneVals }
    } finally {
        await page.close()
    }
}

const baseUrl = await acquireServer(undefined, root, effectsDir)
const browser = await launchShaderTestBrowser()
try {
    const byBackend = {}
    for (const backend of backends) {
        byBackend[backend] = await runBackend(browser, baseUrl, backend)
    }
    if (byBackend.webgl2 && byBackend.webgpu) {
        const gl = byBackend.webgl2.sceneVals
        const gpu = byBackend.webgpu.sceneVals
        assert.equal(gl.length, gpu.length)
        let maxDiff = 0
        for (let i = 0; i < gl.length; i++) {
            const d = Math.abs(gl[i] - gpu[i])
            if (d > maxDiff) maxDiff = d
        }
        assert.ok(maxDiff <= 0.05,
            `WebGL2 vs WebGPU negative-HDR tonemap maxDiff must stay <= 0.05 (got ${maxDiff})`)
        console.log(`PASS cross-backend negative-HDR tonemap parity (maxDiff=${maxDiff.toFixed(5)})`)
    }
} finally {
    await browser.close()
    await releaseServer()
}
