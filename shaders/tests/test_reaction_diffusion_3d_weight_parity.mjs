#!/usr/bin/env node
/**
 * reactionDiffusion3d input weight blending must agree between WebGL2 and WebGPU.
 *
 * GLSL mixes the input volume into chemical B before clamping to [0, 1].
 * When a solver step exceeds 1 before mixing at partial weight (for example
 * weight 50 with seed 3 and 2 iterations), clamping before mix caps B at 0.5
 * instead of ~0.632 and drops every voxel below render3d's threshold 0.6.
 *
 * This regression test compares both the full float32-expanded 3D B field and
 * the complete 64x64 rendered foreground mask (plus RGBA pixels) across WebGL2
 * and WebGPU for:
 * - an omitted source and a bound shape3d volume with nonzero and zero regions;
 * - weights 0, 50, and 100;
 * - empty-buffer initialization, the first solver step from initialization, and
 *   the resetState reset followed by its first solver step.
 */
import assert from 'node:assert/strict'
import { referenceHash as hash } from './helpers/scene-signal-reference.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effects = process.env.SHADE_EFFECTS_DIR
if (!effects) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const SIZE = 64
const VOL_SIZE = 16
const VOXELS = VOL_SIZE * VOL_SIZE * VOL_SIZE
const WEIGHTS = [0, 50, 100]
const SOURCES = [
    {
        name: 'omitted',
        build: (rdArgs) => `reactionDiffusion3d(${rdArgs}).render3d(filtering: voxel, threshold: 0.6, orbitSpeed: 0, bgAlpha: 0)`,
    },
    {
        name: 'bound-nonzero-zero',
        build: (rdArgs) => [
            'cellularAutomata3d(volumeSize: x16, seed: 3).write3d(vol0, geo0)',
            `reactionDiffusion3d(seedVol: vol0, ${rdArgs}).render3d(filtering: voxel, threshold: 0.6, orbitSpeed: 0, bgAlpha: 0)`,
        ].join('\n'),
    },
    {
        name: 'chained-shape3d',
        build: (rdArgs) => `shape3d(volumeSize: x16).reactionDiffusion3d(${rdArgs}).render3d(filtering: voxel, threshold: 0.6, orbitSpeed: 0, bgAlpha: 0)`,
    },
]

const base = await acquireServer(undefined, root, effects)
const browser = await launchShaderTestBrowser()

try {
    const byBackend = {}
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } })
        const errors = []
        page.on('pageerror', err => errors.push(err.message))
        page.on('console', msg => {
            if (!['warning', 'error'].includes(msg.type())) return
            if (isReadbackPerformanceWarning(msg.type(), msg.text())) return
            errors.push(msg.text())
        })
        await page.goto(`${base}/shaders/tests/blank.html`)

        const results = await page.evaluate(async ({ backend, base, size, volSize, weights, sourceSpecs }) => {
            const { CanvasRenderer } = await import(`${base}/shaders/src/renderer/canvas.js`)

            function halfToFloat(h) {
                const s = (h & 0x8000) >> 15
                const e = (h & 0x7c00) >> 10
                const f = h & 0x03ff
                let v
                if (e === 0) {
                    v = f === 0 ? 0 : Math.pow(2, -14) * (f / 1024)
                } else if (e === 31) {
                    v = f === 0 ? Infinity : NaN
                } else {
                    v = Math.pow(2, e - 15) * (1 + f / 1024)
                }
                return s ? -v : v
            }

            async function readRgbaFloat(backendInst, texId) {
                const tex = backendInst.textures.get(texId)
                if (!tex?.handle) throw new Error(`Missing texture ${texId}`)
                const { width, height } = tex
                if (backendInst.getName().toLowerCase() === 'webgl2') {
                    const gl = backendInst.gl
                    const prevFbo = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
                    const prevPbo = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)
                    const fbo = gl.createFramebuffer()
                    try {
                        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo)
                        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0)
                        if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
                            throw new Error(`Incomplete framebuffer for ${texId}`)
                        }
                        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
                        const buf = new Float32Array(width * height * 4)
                        gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, buf)
                        return { width, height, data: buf }
                    } finally {
                        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevFbo)
                        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPbo)
                        gl.deleteFramebuffer(fbo)
                    }
                }
                const device = backendInst.device
                const bytesPerRow = Math.ceil(width * 8 / 256) * 256
                const staging = device.createBuffer({
                    size: bytesPerRow * height,
                    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
                })
                try {
                    const encoder = device.createCommandEncoder()
                    encoder.copyTextureToBuffer({ texture: tex.handle }, { buffer: staging, bytesPerRow }, [width, height])
                    device.queue.submit([encoder.finish()])
                    await staging.mapAsync(GPUMapMode.READ)
                    const u16 = new Uint16Array(staging.getMappedRange())
                    const buf = new Float32Array(width * height * 4)
                    const rowStride = bytesPerRow / 2
                    for (let y = 0; y < height; y++) {
                        const srcRow = y * rowStride
                        const dstRow = y * width * 4
                        for (let x = 0; x < width * 4; x++) {
                            buf[dstRow + x] = halfToFloat(u16[srcRow + x])
                        }
                    }
                    return { width, height, data: buf }
                } finally {
                    if (staging.mapState === 'mapped') staging.unmap()
                    staging.destroy()
                }
            }

            function extractBField(rgbaFloat) {
                const count = rgbaFloat.width * rgbaFloat.height
                const out = new Array(count)
                for (let i = 0; i < count; i++) out[i] = rgbaFloat.data[i * 4]
                return out
            }

            const r = new CanvasRenderer({
                canvas: document.createElement('canvas'),
                width: size,
                height: size,
                basePath: `${base}`, useBundles: true, bundlePath: `${base}/effects`,
                preferWebGPU: backend === 'webgpu',
                onError: e => { throw e },
            })
            await r.loadManifest()
            await r.loadEffects(['synth3d/shape3d', 'synth3d/cellularAutomata3d', 'synth3d/reactionDiffusion3d', 'render/render3d'])
            r.setLoopDuration(1)

            const compile = async (code) => {
                await r.compile(`search synth3d, render\n${code}.write(o0)\nrender(o0)`)
                r.stop()
                await r.pipeline.whenAsyncInitsSettled()
                if (r.pipeline.backend.getName().toLowerCase() !== backend) {
                    throw new Error(`Expected ${backend}, got ${r.pipeline.backend.getName()}`)
                }
            }

            const getRdPass = () => {
                const pass = r.pipeline.graph.passes.find(p => p.effectKey === 'synth3d.reactionDiffusion3d')
                if (!pass) throw new Error('Missing reactionDiffusion3d pass')
                return pass
            }

            const resolveTexId = (texId) => {
                const surfaceName = r.pipeline.parseGlobalName?.(texId)
                if (surfaceName && r.pipeline.surfaces.has(surfaceName)) {
                    return r.pipeline.surfaces.get(surfaceName).read
                }
                return r.pipeline.surfaces.get(texId)?.read || texId
            }

            const captureSnapshot = async (rdPass) => {
                await r.pipeline.backend.device?.queue?.onSubmittedWorkDone()
                const stateTexId = resolveTexId(rdPass.outputs.color)
                const stateRgba = await readRgbaFloat(r.pipeline.backend, stateTexId)
                if (stateRgba.width !== volSize || stateRgba.height !== volSize * volSize) {
                    throw new Error(`Unexpected state atlas ${stateRgba.width}x${stateRgba.height}`)
                }
                const o0Id = resolveTexId('o0')
                const o0 = (await r.pipeline.backend.readPixels(o0Id)).data
                if (o0.length !== size * size * 4) throw new Error(`Unexpected o0 length ${o0.length}`)
                const mask = new Array(size * size)
                let hits = 0
                for (let i = 0; i < size * size; i++) {
                    const fg = o0[i * 4 + 3] > 0 ? 1 : 0
                    mask[i] = fg
                    hits += fg
                }
                return {
                    bField: extractBField(stateRgba),
                    mask,
                    hits,
                    rgba: Array.from(o0),
                }
            }

            const out = {}

            // Verify bound volume actually contains both nonzero and zero voxels.
            await compile('cellularAutomata3d(volumeSize: x16, seed: 3).write3d(vol0, geo0)\nreactionDiffusion3d(seedVol: vol0, volumeSize: x16, seed: 3, iterations: 1, weight: 50).render3d(filtering: voxel, threshold: 0.6, orbitSpeed: 0, bgAlpha: 0)')
            r.pipeline.resetSimulation(0)
            await r.render(0)
            await r.pipeline.backend.device?.queue?.onSubmittedWorkDone()
            const probeRdPass = getRdPass()
            const seedTexId = resolveTexId(probeRdPass.inputs.seedTex)
            const seedRgba = await readRgbaFloat(r.pipeline.backend, seedTexId)
            let seedNonZero = 0
            let seedZero = 0
            for (let i = 0; i < seedRgba.width * seedRgba.height; i++) {
                const lum = 0.299 * seedRgba.data[i * 4] + 0.587 * seedRgba.data[i * 4 + 1] + 0.114 * seedRgba.data[i * 4 + 2]
                if (lum > 0) seedNonZero++
                else seedZero++
            }
            out.seedRegions = { nonZero: seedNonZero, zero: seedZero }

            for (const source of sourceSpecs) {
                for (const weight of weights) {
                    const keyBase = `${source.name}:w${weight}`
                    const cases = source.dsls[weight]

                    // 1. Initialization only (iterations: 1 from empty buffer).
                    await compile(cases.init)
                    r.pipeline.resetSimulation(0)
                    await r.render(0)
                    out[`${keyBase}:init`] = await captureSnapshot(getRdPass())

                    // 2. Initialization + first solver step (iterations: 2, solver B > 1 before mix).
                    await compile(cases.initStep)
                    r.pipeline.resetSimulation(0)
                    await r.render(0)
                    out[`${keyBase}:init-step`] = await captureSnapshot(getRdPass())

                    // 3. Explicit resetState reset followed by the first solver step after reset.
                    await compile(cases.reset)
                    r.pipeline.resetSimulation(0)
                    await r.render(0)
                    const rdPass = getRdPass()
                    out[`${keyBase}:reset`] = await captureSnapshot(rdPass)

                    r.applyStepParameterValues({ [`step_${rdPass.stepIndex}`]: { resetState: false } })
                    await r.render(1 / 60)
                    out[`${keyBase}:reset-step`] = await captureSnapshot(rdPass)
                }
            }

            r.dispose()
            return out
        }, {
            backend,
            base,
            size: SIZE,
            volSize: VOL_SIZE,
            weights: WEIGHTS,
            sourceSpecs: SOURCES.map(s => ({
                name: s.name,
                dsls: Object.fromEntries(WEIGHTS.map(w => [w, {
                    init: s.build(`volumeSize: x16, seed: 3, iterations: 1, weight: ${w}`),
                    initStep: s.build(`volumeSize: x16, seed: 3, iterations: 2, weight: ${w}`),
                    reset: s.build(`volumeSize: x16, seed: 3, iterations: 1, weight: ${w}, resetState: true`),
                }])),
            })),
        })

        assert.deepEqual(errors, [], `${backend} console/page errors:\n${errors.join('\n')}`)
        assert.ok(results.seedRegions.nonZero > 0 && results.seedRegions.zero > 0,
            `${backend}: bound shape3d volume must contain both nonzero (${results.seedRegions.nonZero}) and zero (${results.seedRegions.zero}) regions`)
        byBackend[backend] = results
        await page.close()
    }

    const keys = Object.keys(byBackend.webgl2).filter(k => k !== 'seedRegions')
    for (const key of keys) {
        const gl = byBackend.webgl2[key]
        const gpu = byBackend.webgpu[key]

        assert.equal(gl.bField.length, VOXELS, `${key}: webgl2 B field length`)
        assert.equal(gpu.bField.length, VOXELS, `${key}: webgpu B field length`)

        let maxBDiff = 0
        let bDiffCount = 0
        for (let i = 0; i < VOXELS; i++) {
            const d = Math.abs(gl.bField[i] - gpu.bField[i])
            if (d > maxBDiff) maxBDiff = d
            if (d > 0) bDiffCount++
        }
        assert.equal(maxBDiff, 0,
            `${key}: WebGL2 and WebGPU B fields differ on ${bDiffCount}/${VOXELS} voxels (max abs diff ${maxBDiff})`)

        let maskDiffs = 0
        for (let i = 0; i < gl.mask.length; i++) {
            if (gl.mask[i] !== gpu.mask[i]) maskDiffs++
        }
        assert.equal(maskDiffs, 0,
            `${key}: foreground mask differs on ${maskDiffs}/${SIZE * SIZE} pixels (webgl2 hits=${gl.hits}, webgpu hits=${gpu.hits})`)

        let rgbaDiffs = 0
        for (let i = 0; i < gl.rgba.length; i++) {
            if (gl.rgba[i] !== gpu.rgba[i]) rgbaDiffs++
        }
        assert.equal(rgbaDiffs, 0, `${key}: rendered RGBA differs on ${rgbaDiffs} channels`)
    }

    // Confirm partial weight 50 with omitted source actually exercises solver B > 1 before mix:
    // clamping B to 1 before 50% mix toward black would cap B at 0.5 and produce 0 voxels > 0.6.
    for (const stage of ['init-step', 'reset-step']) {
        const snap = byBackend.webgpu[`omitted:w50:${stage}`]
        const maxB = Math.max(...snap.bField)
        assert.ok(maxB > 0.6, `omitted:w50:${stage}: expected B > 0.6 from mix-before-clamp, got maxB=${maxB}`)
        assert.ok(snap.hits > 0, `omitted:w50:${stage}: expected visible foreground voxels above threshold 0.6, got ${snap.hits}`)
    }

    // The seeded fill is independent of continuous input weight.
    // Check each voxel against an independent integer hash calculation.
    const expected = Array.from({ length: VOXELS }, (_, i) => {
        const x = i % VOL_SIZE
        const y = Math.floor(i / VOL_SIZE) % VOL_SIZE
        const z = Math.floor(i / (VOL_SIZE * VOL_SIZE))
        const draw = (hash(x ^ hash(y ^ hash(z ^ hash(3)))) >>> 8) / 16777216
        return Number(draw >= Math.fround(0.95))
    })
    for (const source of SOURCES) {
        for (const weight of WEIGHTS) {
            const key = `${source.name}:w${weight}`
            for (const phase of ['init', 'reset']) {
                assert.deepEqual(byBackend.webgpu[`${key}:${phase}`].bField, expected, `${key}:${phase} seeded volume`)
            }
        }
    }

    console.log(
        `reactionDiffusion3d weight parity PASS (${keys.length} cases, omitted w50 init-step hits=${byBackend.webgpu['omitted:w50:init-step'].hits} maxB=${Math.max(...byBackend.webgpu['omitted:w50:init-step'].bField)}, reset-step hits=${byBackend.webgpu['omitted:w50:reset-step'].hits} maxB=${Math.max(...byBackend.webgpu['omitted:w50:reset-step'].bField)})`
    )
} finally {
    await browser.close()
    await releaseServer()
}
