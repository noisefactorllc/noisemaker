#!/usr/bin/env node
/**
 * Regression test for colorBurn division in filter/refract and mixer/coalesce:
 *   1. Both exact 256x256 programs produce finite raw effect outputs and finite
 *      final float surfaces before canvas conversion on WebGPU (rgba16float)
 *      and WebGL2.
 *   2. Individual +0.0 and -0.0 channels in color2 (with alpha = 1.0) produce
 *      finite 0.0 outputs, while nonzero denominators preserve the color burn
 *      formula `max(1 - (1 - color1) / color2, 0)`.
 *
 *   node shaders/tests/test_color_burn_finite_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { decodeRawTextureValues } from '../../scripts/lib/w25-noise-range.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/portable/grammar.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const backendArg = process.argv.indexOf('--backend')
const requested = backendArg >= 0 ? process.argv[backendArg + 1] : 'both'
const backends = requested === 'both' ? ['webgpu', 'webgl2'] : [requested]
if (!backends.every((b) => b === 'webgpu' || b === 'webgl2')) {
    throw new Error(`backend must be webgl2, webgpu, or both (got ${requested})`)
}

const REFRACT_PROGRAM = `search synth, classicNoisedeck
migration 9
noise(seed: 1, scaleX: 50, scaleY: 50).from(filter, refract(blendMode: colorBurn)).write(o0)
render(o0)`

const COALESCE_PROGRAM = `search synth, filter, classicNoisedeck
migration 9
noise(seed: 1, scaleX: 50, scaleY: 50).write(o0)
gradient(seed: 1).from(mixer, coalesce(blendTex: o0, blendMode: colorBurn)).write(o1)
render(o1)`

function buildSignedZeroProbe(func, { rExprGlsl, gExprGlsl, bExprGlsl, rExprWgsl, gExprWgsl, bExprWgsl }) {
    return {
        format: PORTABLE_FORMAT,
        version: PORTABLE_VERSION,
        name: func,
        namespace: 'user',
        func,
        globals: {},
        passes: {
            main: {
                program: 'main',
                inputs: {},
                outputs: { fragColor: 'outputTex' },
            },
        },
        shaders: {
            main: {
                glsl: `#version 300 es
precision highp float;
out vec4 fragColor;
void main() {
    fragColor = vec4(${rExprGlsl}, ${gExprGlsl}, ${bExprGlsl}, 1.0);
}
`,
                wgsl: `@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let _p = pos.xy;
    return vec4<f32>(${rExprWgsl}, ${gExprWgsl}, ${bExprWgsl}, 1.0);
}
`,
            },
        },
    }
}

const PROBE_PACKAGES = [
    // color1 for coalesce: finite values in (0, 1)
    buildSignedZeroProbe('cbColor1', {
        rExprGlsl: '0.8',
        gExprGlsl: '0.8',
        bExprGlsl: '0.75',
        rExprWgsl: '0.8',
        gExprWgsl: '0.8',
        bExprWgsl: '0.75',
    }),
    // color2 for coalesce: +0.0, -0.0, 0.5, alpha 1.0
    buildSignedZeroProbe('cbColor2', {
        rExprGlsl: '0.0',
        gExprGlsl: 'uintBitsToFloat(0x80000000u)',
        bExprGlsl: '0.5',
        rExprWgsl: '0.0',
        gExprWgsl: 'bitcast<f32>(0x80000000u)',
        bExprWgsl: '0.5',
    }),
    // input for refract (both color1 and color2 when amount == 0): +0.0, -0.0, 0.75, alpha 1.0
    buildSignedZeroProbe('cbRefractIn', {
        rExprGlsl: '0.0',
        gExprGlsl: 'uintBitsToFloat(0x80000000u)',
        bExprGlsl: '0.75',
        rExprWgsl: '0.0',
        gExprWgsl: 'bitcast<f32>(0x80000000u)',
        bExprWgsl: '0.75',
    }),
]

const PROBE_REFRACT_PROGRAM = `search user, filter
cbRefractIn().refract(amount: 0, mix: 50, blendMode: colorBurn).write(o0)
render(o0)`

const PROBE_COALESCE_PROGRAM = `search user, mixer
cbColor2().write(o0)
cbColor1().coalesce(blendTex: o0, refractAAmt: 0, refractBAmt: 0, mix: 0, blendMode: colorBurn).write(o1)
render(o1)`

async function runBackend(browser, baseUrl, backendName) {
    const preferWebGPU = backendName === 'webgpu'
    const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 })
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

    await page.goto(`${baseUrl}/shaders/tests/blank.html`)
    await page.setContent(`<canvas id="canvas" width="256" height="256"></canvas>`)
    await page.evaluate(async ({ baseUrl: base, preferWebGPU: useGpu, probePackages }) => {
        const { CanvasRenderer } = await import(`${base}/shaders/src/index.js`)
        const renderer = new CanvasRenderer({
            canvas: document.getElementById('canvas'),
            width: 256,
            height: 256,
            basePath: `${base}`, useBundles: true, bundlePath: `${base}/effects`,
            preferWebGPU: useGpu,
        })
        await renderer.loadManifest()
        await renderer.loadEffects(['synth/noise', 'synth/gradient', 'filter/refract', 'mixer/coalesce'])
        for (const pkg of probePackages) {
            await renderer.registerPortableEffect(pkg)
        }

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

        window.runCase = async ({ dsl, width, height, frames, time, effectKey, surfaceName, extraSurface }) => {
            renderer.resize(width, height)
            await renderer.compile(dsl)
            renderer.stop()
            const p = renderer.pipeline
            if (typeof p.clearSurfaces === 'function') p.clearSurfaces()
            for (let f = 0; f < frames; f++) {
                await renderer.render(time)
            }
            if (p.backend.device?.queue) {
                await p.backend.device.queue.onSubmittedWorkDone()
            }
            const pass = p.graph.passes.find((cand) => cand.effectKey === effectKey)
            if (!pass) throw new Error(`pass not found for ${effectKey}`)
            const effectOutputName = Object.values(pass.outputs || {})[0]
            const effectTexId = p.surfaces.get(effectOutputName)?.read ?? effectOutputName
            const surfaceTexId = p.surfaces.get(surfaceName)?.read ?? surfaceName
            const out = {
                backend: p.backend.getName(),
                effectTexId,
                surfaceTexId,
                effectRaw: await readRawTexture(effectTexId),
                surfaceRaw: await readRawTexture(surfaceTexId),
            }
            if (extraSurface) {
                const extraTexId = p.surfaces.get(extraSurface)?.read ?? extraSurface
                out.extraTexId = extraTexId
                out.extraRaw = await readRawTexture(extraTexId)
            }
            return out
        }
    }, { baseUrl, preferWebGPU, probePackages: PROBE_PACKAGES })

    const expectedBackend = preferWebGPU ? 'WebGPU' : 'WebGL2'

    // 1. Exact filter/refract 256x256 8-frame repro.
    const refractRes = await page.evaluate((arg) => window.runCase(arg), {
        dsl: REFRACT_PROGRAM,
        width: 256,
        height: 256,
        frames: 8,
        time: 0.25,
        effectKey: 'filter.refract',
        surfaceName: 'o0',
    })
    assert.equal(refractRes.backend, expectedBackend)
    const refractEffectVals = decodeRawTextureValues(new Uint8Array(refractRes.effectRaw.bytes), refractRes.effectRaw.format)
    const refractSurfVals = decodeRawTextureValues(new Uint8Array(refractRes.surfaceRaw.bytes), refractRes.surfaceRaw.format)
    assert.equal(refractEffectVals.length, 256 * 256 * 4)
    assert.equal(refractSurfVals.length, 256 * 256 * 4)
    console.log(`PASS ${backendName} filter/refract raw float finite (${refractRes.effectTexId}/${refractRes.surfaceTexId}, format=${refractRes.surfaceRaw.format})`)

    // 2. Exact mixer/coalesce 256x256 8-frame repro.
    const coalesceRes = await page.evaluate((arg) => window.runCase(arg), {
        dsl: COALESCE_PROGRAM,
        width: 256,
        height: 256,
        frames: 8,
        time: 0.25,
        effectKey: 'mixer.coalesce',
        surfaceName: 'o1',
    })
    assert.equal(coalesceRes.backend, expectedBackend)
    const coalesceEffectVals = decodeRawTextureValues(new Uint8Array(coalesceRes.effectRaw.bytes), coalesceRes.effectRaw.format)
    const coalesceSurfVals = decodeRawTextureValues(new Uint8Array(coalesceRes.surfaceRaw.bytes), coalesceRes.surfaceRaw.format)
    assert.equal(coalesceEffectVals.length, 256 * 256 * 4)
    assert.equal(coalesceSurfVals.length, 256 * 256 * 4)
    console.log(`PASS ${backendName} mixer/coalesce raw float finite (${coalesceRes.effectTexId}/${coalesceRes.surfaceTexId}, format=${coalesceRes.surfaceRaw.format})`)

    // 3. Synthetic +0.0 / -0.0 / nonzero probe for filter/refract.
    const probeRefract = await page.evaluate((arg) => window.runCase(arg), {
        dsl: PROBE_REFRACT_PROGRAM,
        width: 16,
        height: 16,
        frames: 1,
        time: 0,
        effectKey: 'filter.refract',
        surfaceName: 'o0',
    })
    const prVals = decodeRawTextureValues(new Uint8Array(probeRefract.surfaceRaw.bytes), probeRefract.surfaceRaw.format)
    assert.equal(prVals[0], 0, `${backendName} refract +0.0 channel expected 0, got ${prVals[0]}`)
    assert.equal(prVals[1], 0, `${backendName} refract -0.0 channel expected 0, got ${prVals[1]}`)
    assert.ok(Math.abs(prVals[2] - (2 / 3)) < 1e-2, `${backendName} refract nonzero channel expected ~0.6667, got ${prVals[2]}`)
    assert.ok(Math.abs(prVals[3] - 1.0) < 1e-3, `${backendName} refract alpha expected 1.0, got ${prVals[3]}`)
    console.log(`PASS ${backendName} filter/refract +0/-0/nonzero probe: rgba=[${prVals[0]}, ${prVals[1]}, ${prVals[2].toFixed(4)}, ${prVals[3]}]`)

    // 4. Synthetic +0.0 / -0.0 / nonzero probe for mixer/coalesce.
    const probeCoalesce = await page.evaluate((arg) => window.runCase(arg), {
        dsl: PROBE_COALESCE_PROGRAM,
        width: 16,
        height: 16,
        frames: 1,
        time: 0,
        effectKey: 'mixer.coalesce',
        surfaceName: 'o1',
        extraSurface: 'o0',
    })
    // Confirm the probe actually delivered -0.0 into o0.g on float surfaces.
    const o0Bytes = new Uint8Array(probeCoalesce.extraRaw.bytes)
    const o0Dv = new DataView(o0Bytes.buffer, o0Bytes.byteOffset, o0Bytes.byteLength)
    if (probeCoalesce.extraRaw.format === 'rgba16float') {
        assert.equal(o0Dv.getUint16(2, true), 0x8000, `${backendName} expected -0.0 (0x8000) in o0.g`)
    } else if (probeCoalesce.extraRaw.format === 'rgba32f') {
        assert.equal(o0Dv.getUint32(4, true), 0x80000000, `${backendName} expected -0.0 (0x80000000) in o0.g`)
    }
    const pcVals = decodeRawTextureValues(new Uint8Array(probeCoalesce.surfaceRaw.bytes), probeCoalesce.surfaceRaw.format)
    assert.equal(pcVals[0], 0, `${backendName} coalesce +0.0 channel expected 0, got ${pcVals[0]}`)
    assert.equal(pcVals[1], 0, `${backendName} coalesce -0.0 channel expected 0, got ${pcVals[1]}`)
    assert.ok(Math.abs(pcVals[2] - 0.5) < 1e-2, `${backendName} coalesce nonzero channel expected 0.5, got ${pcVals[2]}`)
    assert.ok(Math.abs(pcVals[3] - 1.0) < 1e-3, `${backendName} coalesce alpha expected 1.0, got ${pcVals[3]}`)
    console.log(`PASS ${backendName} mixer/coalesce +0/-0/nonzero probe: rgba=[${pcVals[0]}, ${pcVals[1]}, ${pcVals[2].toFixed(4)}, ${pcVals[3]}]`)

    assert.deepEqual(errors, [], `${backendName} page/console errors:\n${errors.join('\n')}`)
    await page.close()
}

const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()
try {
    for (const backendName of backends) {
        await runBackend(browser, baseUrl, backendName)
    }
} finally {
    await browser.close()
    await releaseServer()
}
