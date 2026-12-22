#!/usr/bin/env node
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const VOLUME_SIZE = 32
const CANVAS_SIZE = 64
const MAX_CHANNEL_DIFF = 1

const CASES = [
    ...Array.from({ length: 16 }, (_, seed) => ({
        name: `seed:${seed}`,
        volumeSize: VOLUME_SIZE,
        dsl: `search synth3d, render\nnoise3d(volumeSize: x${VOLUME_SIZE}, seed: ${seed}, speed: 0).render3d().write(o0)\nrender(o0)`,
    })),
    {
        name: 'scale:100',
        volumeSize: 64,
        dsl: 'search synth3d, render\nnoise3d(volumeSize: x64, scale: 100, speed: 0).render3d().write(o0)\nrender(o0)',
    },
]

async function captureBackendVolumes(browser, baseUrl, backend) {
    const page = await browser.newPage({ viewport: { width: CANVAS_SIZE, height: CANVAS_SIZE }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', error => errors.push(`pageerror: ${error.message}`))
    page.on('console', message => {
        if (isReadbackPerformanceWarning(message.type(), message.text())) return
        if (['error', 'warning'].includes(message.type())) errors.push(`${message.type()}: ${message.text()}`)
    })
    try {
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent(`<canvas width="${CANVAS_SIZE}" height="${CANVAS_SIZE}"></canvas>`)
        await page.evaluate(async ({ baseUrl, backend, size }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
            window._renderer = new CanvasRenderer({
                canvas: document.querySelector('canvas'),
                width: size,
                height: size,
                basePath: `${baseUrl}`, useBundles: true, bundlePath: `${baseUrl}/effects`,
                preferWebGPU: backend === 'webgpu',
            })
            await window._renderer.loadManifest()
            await window._renderer.loadEffects(['synth3d/noise3d', 'render/render3d'])
        }, { baseUrl, backend, size: CANVAS_SIZE })

        const results = new Map()
        for (const c of CASES) {
            const out = await page.evaluate(async ({ dsl, backend }) => {
                const r = window._renderer
                await r.dispose()
                await r.compile(dsl)
                r.stop()
                const gpuBackend = r.pipeline.backend
                const actual = gpuBackend.getName().toLowerCase()
                if (actual !== backend) throw new Error(`Requested ${backend}, executed ${actual}`)
                if (gpuBackend.device) gpuBackend.device.pushErrorScope('validation')
                await r.render(0)
                await gpuBackend.device?.queue.onSubmittedWorkDone()
                const pass = r.pipeline.graph.passes.find(p => p.effectFunc === 'noise3d')
                if (!pass || !pass.outputs?.color) throw new Error('noise3d precompute pass output missing')
                const vol = await gpuBackend.readPixels(pass.outputs.color)
                let gpuError = null
                if (gpuBackend.gl) {
                    const gl = gpuBackend.gl
                    const err = gl.getError()
                    if (err !== gl.NO_ERROR) gpuError = `gl.getError()=0x${err.toString(16)}`
                } else if (gpuBackend.device) {
                    const err = await gpuBackend.device.popErrorScope()
                    if (err) gpuError = err.message
                }
                return { width: vol.width, height: vol.height, data: Array.from(vol.data), gpuError }
            }, { dsl: c.dsl, backend })
            assert.equal(out.gpuError, null, `${backend}/${c.name}: GPU validation error: ${out.gpuError}`)
            assert.equal(out.width, c.volumeSize, `${backend}/${c.name}: volume width`)
            assert.equal(out.height, c.volumeSize * c.volumeSize, `${backend}/${c.name}: volume height`)
            results.set(c.name, out)
        }
        await page.evaluate(() => window._renderer.dispose())
        assert.deepEqual(errors, [], `${backend}: console/page errors`)
        return results
    } finally {
        await page.close()
    }
}

function compareVolume(ref, cand) {
    assert.equal(ref.data.length, cand.data.length, 'volume buffer length mismatch')
    const width = ref.width
    const height = ref.height
    let differingTexels = 0
    let maxDiff = 0
    let firstDiff = null
    // Iterate in shader pixelCoord.y order (0 .. height - 1), mapping readback row = height - 1 - py.
    for (let py = 0; py < height; py++) {
        const row = height - 1 - py
        for (let px = 0; px < width; px++) {
            const idx = (row * width + px) * 4
            let texelMax = 0
            for (let ch = 0; ch < 4; ch++) {
                const d = Math.abs(ref.data[idx + ch] - cand.data[idx + ch])
                if (d > texelMax) texelMax = d
            }
            if (texelMax > maxDiff) maxDiff = texelMax
            if (texelMax > MAX_CHANNEL_DIFF) {
                differingTexels++
                if (!firstDiff) {
                    firstDiff = {
                        pixelCoord: [px, py],
                        voxel: [px, py % width, Math.floor(py / width)],
                        webgl2: ref.data.slice(idx, idx + 4),
                        webgpu: cand.data.slice(idx, idx + 4),
                        diff: texelMax,
                    }
                }
            }
        }
    }
    return { texelCount: width * height, differingTexels, maxDiff, firstDiff }
}

let browser
try {
    const baseUrl = await acquireServer(0, root, effectsDir)
    browser = await launchShaderTestBrowser()
    const glVolumes = await captureBackendVolumes(browser, baseUrl, 'webgl2')
    const gpuVolumes = await captureBackendVolumes(browser, baseUrl, 'webgpu')

    const failures = []
    const summaries = []
    for (const c of CASES) {
        const ref = glVolumes.get(c.name)
        const cand = gpuVolumes.get(c.name)
        let minVal = 255
        let maxVal = 0
        for (let i = 0; i < ref.data.length; i += 4) {
            if (ref.data[i] < minVal) minVal = ref.data[i]
            if (ref.data[i] > maxVal) maxVal = ref.data[i]
        }
        assert.ok(maxVal - minVal > 32, `${c.name}: volume must show non-trivial noise variation (range ${minVal}..${maxVal})`)
        const cmp = compareVolume(ref, cand)
        summaries.push(`${c.name}(diff>${MAX_CHANNEL_DIFF}=${cmp.differingTexels},max=${cmp.maxDiff})`)
        if (cmp.differingTexels > 0) {
            failures.push(
                `${c.name}: ${cmp.differingTexels}/${cmp.texelCount} texels > ${MAX_CHANNEL_DIFF} ` +
                `(max=${cmp.maxDiff}, first=${JSON.stringify(cmp.firstDiff)})`
            )
        }
    }
    if (failures.length > 0) {
        assert.fail(`synth3d/noise3d precompute volume WebGPU/WebGL2 mismatch:\n  ${failures.join('\n  ')}`)
    }
    console.log(`PASS synth3d/noise3d precompute volume WebGPU/WebGL2 agreement: ${summaries.join(', ')}`)
} finally {
    await browser?.close()
    await releaseServer()
}
