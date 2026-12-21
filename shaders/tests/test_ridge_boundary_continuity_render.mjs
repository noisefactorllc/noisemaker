#!/usr/bin/env node
/**
 * Dual-backend regression test for ridge continuity across positive and
 * negative cell boundaries in synth/curl and synth/perlin (2D and 3D).
 * Check both axes for accidental reflections, including filter/reverb.
 *
 *   node shaders/tests/test_ridge_boundary_continuity_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { withPageDeadline } from '../../scripts/lib/agreement-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

const CASE_DEADLINE_MS = 60_000
const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|microsoft basic render driver|apple software renderer/i

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')
const EFFECTS_DIR = path.join(REPO_ROOT, 'shaders/effects')
const REFERENCE_DIR = path.join(REPO_ROOT, 'shaders/tests/fixtures/ridge-continuity')
process.env.SHADE_EFFECTS_DIR = EFFECTS_DIR
process.env.SHADE_PROJECT_ROOT = REPO_ROOT
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

function parseArgs(argv) {
    let backend = 'both'
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--backend' && argv[i + 1]) {
            backend = argv[++i]
        } else if (argv[i].startsWith('--backend=')) {
            backend = argv[i].slice('--backend='.length)
        }
    }
    if (!['webgl2', 'webgpu', 'both'].includes(backend)) {
        throw new Error(`Invalid --backend value "${backend}" (expected webgl2, webgpu, or both)`)
    }
    return { backend }
}

function sha256(bytes) {
    return crypto.createHash('sha256').update(Buffer.from(bytes)).digest('hex')
}

function meanColDiff(bytes, width, height, x) {
    let sum = 0
    for (let y = 0; y < height; y++) {
        const i1 = (y * width + x) * 4
        const i0 = (y * width + (x - 1)) * 4
        sum += Math.abs(bytes[i1] - bytes[i0])
            + Math.abs(bytes[i1 + 1] - bytes[i0 + 1])
            + Math.abs(bytes[i1 + 2] - bytes[i0 + 2])
    }
    return sum / (height * 3)
}

function meanRowDiff(bytes, width, height, y) {
    let sum = 0
    for (let x = 0; x < width; x++) {
        const i1 = (y * width + x) * 4
        const i0 = ((y - 1) * width + x) * 4
        sum += Math.abs(bytes[i1] - bytes[i0])
            + Math.abs(bytes[i1 + 1] - bytes[i0 + 1])
            + Math.abs(bytes[i1 + 2] - bytes[i0 + 2])
    }
    return sum / (width * 3)
}

function summarizeBoundaries(bytes, width, height, indices, diffFn) {
    const perBoundary = indices.map((idx) => {
        const at = diffFn(bytes, width, height, idx)
        const beside = (diffFn(bytes, width, height, idx - 1) + diffFn(bytes, width, height, idx + 1)) / 2
        return { idx, at, beside }
    })
    const boundaryMean = perBoundary.reduce((acc, item) => acc + item.at, 0) / perBoundary.length
    const besideMean = perBoundary.reduce((acc, item) => acc + item.beside, 0) / perBoundary.length
    return { boundaryMean, besideMean, perBoundary }
}

function maxRgbDiff(a, b, width = 0, height = 0, flipYB = false) {
    assert.equal(a.length, b.length, 'Buffer length mismatch between backends')
    let maxDiff = 0
    if (!flipYB) {
        for (let i = 0; i < a.length; i += 4) {
            for (let c = 0; c < 3; c++) {
                const d = Math.abs(a[i + c] - b[i + c])
                if (d > maxDiff) maxDiff = d
            }
        }
        return maxDiff
    }
    for (let y = 0; y < height; y++) {
        const yb = height - 1 - y
        for (let x = 0; x < width; x++) {
            const ia = (y * width + x) * 4
            const ib = (yb * width + x) * 4
            for (let c = 0; c < 3; c++) {
                const d = Math.abs(a[ia + c] - b[ib + c])
                if (d > maxDiff) maxDiff = d
            }
        }
    }
    return maxDiff
}

const HOST_CHIP = String(os.cpus()?.[0]?.model || '').trim()

const APPLE_CHIP_REFERENCES = {
    'Apple M4': {
        subdir: '',
        digests: {
            'curl-160-off:webgl2': 'aa0ad236bf52f129',
            'curl-160-off:webgpu': 'd657f7110806f3b6',
            'curl-320-off:webgl2': '4ebdd6ab73e58642',
            'curl-320-off:webgpu': 'e7a74d50e7235615',
            'perlin2d-160-off:webgl2': '3f8aa9a0bcca21d1',
            'perlin2d-160-off:webgpu': '18a24f71c72a7a79',
            'perlin2d-320-off:webgl2': '05d1b0eedefaa431',
            'perlin2d-320-off:webgpu': 'bba926afa5506b2b',
            'perlin3d-160-off:webgl2': '5dccc47a226a3b1a',
            'perlin3d-160-off:webgpu': '263a8b93b10b89b0',
            'perlin3d-320-off:webgl2': 'cb6e1c513c7b2505',
            'perlin3d-320-off:webgpu': '01f8537b5c290b6e',
        },
    },
    'Apple M2': {
        subdir: 'apple-m2',
        digests: {
            'curl-160-off:webgl2': '1915a26e19c06e74',
            'curl-160-off:webgpu': '8720159c823531f7',
            'curl-320-off:webgl2': '35bb1d4d34bb94bc',
            'curl-320-off:webgpu': '2e1abda83d970eaf',
            'perlin2d-160-off:webgl2': '3f8aa9a0bcca21d1',
            'perlin2d-160-off:webgpu': '18a24f71c72a7a79',
            'perlin2d-320-off:webgl2': '6f4ea1bc3bff40a5',
            'perlin2d-320-off:webgpu': '98975163af52085e',
            'perlin3d-160-off:webgl2': '5dccc47a226a3b1a',
            'perlin3d-160-off:webgpu': '263a8b93b10b89b0',
            'perlin3d-320-off:webgl2': 'cb6e1c513c7b2505',
            'perlin3d-320-off:webgpu': '01f8537b5c290b6e',
        },
    },
}

function classifyRenderer(gpuInfo, isFallbackAdapter, hostChip = HOST_CHIP) {
    const info = String(gpuInfo || '').trim()
    if (/swiftshader/i.test(info)) {
        return { kind: 'swiftshader', chip: null, subdir: '', digests: null, limit: 1 }
    }
    if (!isFallbackAdapter && !SOFTWARE_RENDERER_RE.test(info) && /\bapple\b/i.test(info)) {
        const chip = String(hostChip || '').trim()
        const chipRef = chip && Object.hasOwn(APPLE_CHIP_REFERENCES, chip) ? APPLE_CHIP_REFERENCES[chip] : null
        if (!chipRef) {
            return { kind: 'unknown', chip, subdir: '', digests: null, limit: null }
        }
        return { kind: 'apple', chip, subdir: chipRef.subdir, digests: chipRef.digests, limit: 0 }
    }
    return { kind: 'unknown', chip: null, subdir: '', digests: null, limit: null }
}

function loadOffReference(specId, backend, width, height, subdir = '') {
    const candidates = subdir
        ? [
            path.join(REFERENCE_DIR, subdir, `${specId}-${backend}.png`),
            path.join(REFERENCE_DIR, subdir, `${specId}.png`),
            path.join(REFERENCE_DIR, `${specId}-${backend}.png`),
            path.join(REFERENCE_DIR, `${specId}.png`),
        ]
        : [
            path.join(REFERENCE_DIR, `${specId}-${backend}.png`),
            path.join(REFERENCE_DIR, `${specId}.png`),
        ]
    const refPath = candidates.find((candidate) => fs.existsSync(candidate))
    assert.ok(refPath, `Missing ridges:false reference fixture for ${specId} [${backend}]`)
    const png = PNG.sync.read(fs.readFileSync(refPath))
    assert.equal(png.width, width, `${specId} [${backend}] reference width mismatch`)
    assert.equal(png.height, height, `${specId} [${backend}] reference height mismatch`)
    return png.data
}

function compareAgainstReference(bytes, width, height, refBytes, flipY) {
    let maxDiff = 0
    let diffPixels = 0
    let worst = null
    for (let yTop = 0; yTop < height; yTop++) {
        const ySrc = flipY ? (height - 1 - yTop) : yTop
        for (let x = 0; x < width; x++) {
            const iSrc = (ySrc * width + x) * 4
            const iRef = (yTop * width + x) * 4
            let pxMax = 0
            for (let c = 0; c < 4; c++) {
                const d = Math.abs(bytes[iSrc + c] - refBytes[iRef + c])
                if (d > pxMax) pxMax = d
            }
            if (pxMax > 0) {
                diffPixels++
                if (pxMax > maxDiff) {
                    maxDiff = pxMax
                    worst = {
                        x,
                        y: yTop,
                        got: [bytes[iSrc], bytes[iSrc + 1], bytes[iSrc + 2], bytes[iSrc + 3]],
                        ref: [refBytes[iRef], refBytes[iRef + 1], refBytes[iRef + 2], refBytes[iRef + 3]],
                    }
                }
            }
        }
    }
    return { maxDiff, diffPixels, totalPixels: width * height, worst }
}

// The old domain fold reflected adjacent thirds of each noise cell.
// A whole-frame reflection test misses that local symmetry. Reverb used
// a half-frame reflection, including on its scaled echoes.
function meanReflectionDiff({ bytes, width, height }, span, vertical) {
    const across = vertical ? width : height
    const step = vertical ? width : 1
    const stride = vertical ? 1 : width
    let sum = 0
    for (let i = 0; i < across; i++) {
        for (let j = 0; j < span / 2; j++) {
            const a = (i * stride + j * step) * 4
            const b = (i * stride + (span - 1 - j) * step) * 4
            for (let c = 0; c < 3; c++) sum += Math.abs(bytes[a + c] - bytes[b + c])
        }
    }
    return sum / (across * (span / 2) * 3)
}

async function main() {
    const { backend } = parseArgs(process.argv.slice(2))

    const specs = [
        { id: 'curl-160-on', width: 160, ridges: true, dsl: 'search synth\ncurl(ridges: true).write(o0)\nrender(o0)', cols: [16, 48, 80, 112, 144] },
        { id: 'curl-160-off', width: 160, ridges: false, dsl: 'search synth\ncurl(ridges: false).write(o0)\nrender(o0)', cols: [16, 48, 80, 112, 144] },
        { id: 'curl-320-on', width: 320, ridges: true, dsl: 'search synth\ncurl(ridges: true).write(o0)\nrender(o0)', cols: [32, 96, 160, 224, 288] },
        { id: 'curl-320-off', width: 320, ridges: false, dsl: 'search synth\ncurl(ridges: false).write(o0)\nrender(o0)', cols: [32, 96, 160, 224, 288] },
        { id: 'perlin2d-160-on', width: 160, ridges: true, dsl: 'search synth\nperlin(seed: 3, dimensions: 2, ridges: true).write(o0)\nrender(o0)', cols: [40, 80, 120] },
        { id: 'perlin2d-160-off', width: 160, ridges: false, dsl: 'search synth\nperlin(seed: 3, dimensions: 2, ridges: false).write(o0)\nrender(o0)', cols: [40, 80, 120] },
        { id: 'perlin2d-320-on', width: 320, ridges: true, dsl: 'search synth\nperlin(seed: 3, dimensions: 2, ridges: true).write(o0)\nrender(o0)', cols: [80, 160, 240] },
        { id: 'perlin2d-320-off', width: 320, ridges: false, dsl: 'search synth\nperlin(seed: 3, dimensions: 2, ridges: false).write(o0)\nrender(o0)', cols: [80, 160, 240] },
        { id: 'perlin3d-160-on', width: 160, ridges: true, dsl: 'search synth\nperlin(seed: 3, dimensions: 3, ridges: true).write(o0)\nrender(o0)', cols: [40, 80, 120] },
        { id: 'perlin3d-160-off', width: 160, ridges: false, dsl: 'search synth\nperlin(seed: 3, dimensions: 3, ridges: false).write(o0)\nrender(o0)', cols: [40, 80, 120] },
        { id: 'perlin3d-320-on', width: 320, ridges: true, dsl: 'search synth\nperlin(seed: 3, dimensions: 3, ridges: true).write(o0)\nrender(o0)', cols: [80, 160, 240] },
        { id: 'perlin3d-320-off', width: 320, ridges: false, dsl: 'search synth\nperlin(seed: 3, dimensions: 3, ridges: false).write(o0)\nrender(o0)', cols: [80, 160, 240] },
    ]

    // Frame a single noise cell with pixel-aligned thirds. Repeat wrapping
    // keeps Reverb's intentional mirror mode out of the measurement.
    const probes = [
        { id: 'curl', source: 'curl(seed: 3, scale: 20' },
        { id: 'perlin2d', source: 'perlin(seed: 3, dimensions: 2, scale: 100' },
        { id: 'perlin3d', source: 'perlin(seed: 3, dimensions: 3, scale: 100' },
        { id: 'reverb', source: 'perlin(seed: 3, dimensions: 2).reverb(wrap: repeat, alpha: 1' },
    ]
    const reflectionSpecs = probes.flatMap(({ id, source }) => [false, true].map(ridges => ({
        id: `${id}-240-${ridges ? 'on' : 'off'}`,
        width: 240,
        time: 0.19,
        dsl: `search synth, filter\n${source}, ridges: ${ridges}).write(o0)\nrender(o0)`,
    })))
    const allSpecs = [...specs, ...reflectionSpecs]
    const backends = backend === 'both' ? ['webgl2', 'webgpu'] : [backend]
    const frames = new Map()
    const defaultSpecs = [
        { id: 'curl-160-on', width: 160, dsl: 'search synth\ncurl().write(o0)\nrender(o0)' },
        { id: 'perlin2d-160-off', width: 160, dsl: 'search synth\nperlin(seed: 3, dimensions: 2).write(o0)\nrender(o0)' },
        { id: 'perlin3d-160-off', width: 160, dsl: 'search synth\nperlin(seed: 3, dimensions: 3).write(o0)\nrender(o0)' },
    ]
    const defaultFrames = new Map()
    const baseUrl = await acquireServer(0, REPO_ROOT, EFFECTS_DIR)
    const browser = await launchShaderTestBrowser()
    try {
        const page = await browser.newPage({ viewport: { width: 320, height: 320 }, deviceScaleFactor: 1 })
        const pageErrors = []
        await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
        page.on('pageerror', (e) => pageErrors.push(e.message))
        page.on('console', (m) => {
            if (isReadbackPerformanceWarning(m.type(), m.text())) return
            if (m.type() === 'warning' && /Software WebGL|swiftshader/i.test(m.text())) return
            if (['warning', 'error'].includes(m.type())) {
                pageErrors.push(`${m.type()}: ${m.text()}`)
            }
        })
        try {
            await page.goto(`${baseUrl}/shaders/effects/manifest.json`, { waitUntil: 'load' })
            await page.setContent('<link rel="icon" href="data:,"><style>body{margin:0}canvas{display:block}</style>')

            const widths = [...new Set(allSpecs.map((spec) => spec.width))]
            for (const b of backends) {
                for (const width of widths) {
                    const widthSpecs = allSpecs.filter((spec) => spec.width === width)
                    const setupStart = performance.now()
                    const initInfo = await withPageDeadline(page, () => page.evaluate(async ({ base, useGpu, size }) => {
                        const { CanvasRenderer } = await import(`${base}/shaders/src/index.js`)
                        const canvas = document.createElement('canvas')
                        canvas.width = size
                        canvas.height = size
                        document.body.replaceChildren(canvas)

                        const localErrors = []
                        const renderer = new CanvasRenderer({
                            canvas,
                            width: size,
                            height: size,
                            basePath: `${base}/shaders`,
                            preferWebGPU: useGpu,
                            onError: (e) => localErrors.push(e?.message || String(e)),
                        })
                        await renderer.loadManifest()
                        await renderer.loadEffects(['synth/curl', 'synth/perlin', 'filter/reverb'])
                        window.__ridgeState = { canvas, renderer, localErrors, size }
                        return { errors: localErrors.splice(0) }
                    }, {
                        base: baseUrl,
                        useGpu: b === 'webgpu',
                        size: width,
                    }), CASE_DEADLINE_MS)
                    assert.deepEqual(initInfo.errors, [], `${b} (${width}px) init errors`)
                    console.log(`[${b} ${width}px] init=${(performance.now() - setupStart).toFixed(0)}ms`)

                    try {
                        let widthRenderer = null
                        const renderSpec = async (spec) => {
                            const caseStart = performance.now()
                            const item = await withPageDeadline(page, () => page.evaluate(async ({ dsl, size, time }) => {
                                const state = window.__ridgeState
                                const { canvas, renderer, localErrors } = state
                                const toBase64 = (uint8) => {
                                    let binary = ''
                                    const chunk = 0x8000
                                    for (let i = 0; i < uint8.length; i += chunk) {
                                        binary += String.fromCharCode(...uint8.subarray(i, i + chunk))
                                    }
                                    return btoa(binary)
                                }
                                let phase = 'compile'
                                try {
                                    const t0 = performance.now()
                                    await renderer.compile(dsl)
                                    renderer.stop()
                                    const compileMs = performance.now() - t0

                                    phase = 'warmup'
                                    const t1 = performance.now()
                                    await renderer.render(time)

                                    phase = 'render'
                                    await renderer.render(time)
                                    await renderer.render(time)
                                    const activeBackend = renderer.pipeline.backend
                                    await activeBackend.device?.queue?.onSubmittedWorkDone?.()
                                    const renderMs = performance.now() - t1

                                    phase = 'readback'
                                    const t2 = performance.now()
                                    const actualBackend = activeBackend.getName()
                                    let gpuInfo = ''
                                    let isFallbackAdapter = false
                                    let method
                                    let b64
                                    if (actualBackend === 'WebGL2') {
                                        const gl = activeBackend.gl
                                        const dbg = gl?.getExtension('WEBGL_debug_renderer_info')
                                        gpuInfo = dbg
                                            ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '')
                                            : String(gl?.getParameter(gl.RENDERER) || '')
                                        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                                        const data = new Uint8Array(size * size * 4)
                                        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, data)
                                        method = 'readPixels'
                                        b64 = toBase64(data)
                                    } else {
                                        const info = activeBackend.device?.adapterInfo
                                        isFallbackAdapter = Boolean(info?.isFallbackAdapter)
                                        gpuInfo = info
                                            ? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ')
                                            : ''
                                        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
                                        const pngBytes = new Uint8Array(await blob.arrayBuffer())
                                        method = 'toBlob'
                                        b64 = toBase64(pngBytes)
                                    }
                                    const readbackMs = performance.now() - t2
                                    return {
                                        ok: true,
                                        backend: actualBackend,
                                        gpuInfo,
                                        isFallbackAdapter,
                                        method,
                                        b64,
                                        timings: { compileMs, renderMs, readbackMs },
                                        errors: localErrors.splice(0),
                                    }
                                } catch (error) {
                                    return {
                                        ok: false,
                                        phase,
                                        error: String(error?.message ?? error),
                                        errors: localErrors.splice(0),
                                    }
                                }
                            }, {
                                dsl: spec.dsl,
                                time: spec.time ?? 0,
                                size: width,
                            }), CASE_DEADLINE_MS)
                            const totalMs = performance.now() - caseStart
                            assert.ok(item.ok, `${spec.id} [${b}] failed in phase=${item.phase}: ${item.error}`)
                            assert.deepEqual(item.errors, [], `${spec.id} [${b}] renderer errors`)
                            assert.equal(
                                item.backend.toLowerCase(),
                                b,
                                `${spec.id}: expected ${b}, got ${item.backend}`,
                            )
                            if (!widthRenderer) {
                                widthRenderer = {
                                    gpuInfo: item.gpuInfo,
                                    isFallbackAdapter: item.isFallbackAdapter,
                                }
                                console.log(`[${b} ${width}px] active renderer="${item.gpuInfo}" fallback=${item.isFallbackAdapter} hostChip="${HOST_CHIP}"`)
                            } else {
                                assert.equal(
                                    item.gpuInfo,
                                    widthRenderer.gpuInfo,
                                    `${spec.id} [${b} ${width}px]: renderer changed mid-run from "${widthRenderer.gpuInfo}" to "${item.gpuInfo}"`,
                                )
                                assert.equal(
                                    item.isFallbackAdapter,
                                    widthRenderer.isFallbackAdapter,
                                    `${spec.id} [${b} ${width}px]: fallback adapter flag changed mid-run`,
                                )
                            }
                            return { item, totalMs }
                        }

                        for (const spec of widthSpecs) {
                            const { item, totalMs } = await renderSpec(spec)
                            console.log(
                                `${spec.id} [${b}] timing compile=${item.timings.compileMs.toFixed(0)}ms `
                                + `render=${item.timings.renderMs.toFixed(0)}ms `
                                + `readback=${item.timings.readbackMs.toFixed(0)}ms total=${totalMs.toFixed(0)}ms`,
                            )
                            if (item.method === 'readPixels') {
                                const bytes = Buffer.from(item.b64, 'base64')
                                assert.equal(bytes.length, width * width * 4, `${spec.id}: unexpected readPixels byte length`)
                                frames.set(`${spec.id}:${b}`, {
                                    width,
                                    height: width,
                                    bytes,
                                    gpuInfo: item.gpuInfo,
                                    isFallbackAdapter: item.isFallbackAdapter,
                                })
                            } else {
                                const png = PNG.sync.read(Buffer.from(item.b64, 'base64'))
                                assert.equal(png.width, width, `${spec.id}: unexpected PNG width`)
                                assert.equal(png.height, width, `${spec.id}: unexpected PNG height`)
                                frames.set(`${spec.id}:${b}`, {
                                    width: png.width,
                                    height: png.height,
                                    bytes: png.data,
                                    gpuInfo: item.gpuInfo,
                                    isFallbackAdapter: item.isFallbackAdapter,
                                })
                            }
                        }

                        for (const defSpec of defaultSpecs.filter((s) => s.width === width)) {
                            const { item } = await renderSpec({ id: `${defSpec.id}-default`, dsl: defSpec.dsl })
                            if (item.method === 'readPixels') {
                                defaultFrames.set(`${defSpec.id}:${b}`, Buffer.from(item.b64, 'base64'))
                            } else {
                                defaultFrames.set(`${defSpec.id}:${b}`, PNG.sync.read(Buffer.from(item.b64, 'base64')).data)
                            }
                        }
                    } finally {
                        if (!page.isClosed()) {
                            await page.evaluate(() => {
                                const state = window.__ridgeState
                                if (state) {
                                    state.renderer.dispose?.()
                                    state.canvas.remove()
                                    delete window.__ridgeState
                                }
                            })
                        }
                    }
                }
            }
            assert.deepEqual(pageErrors, [], 'Unexpected browser page/console errors')
        } finally {
            if (!page.isClosed()) await page.close()
        }
    } finally {
        await browser.close()
        releaseServer()
    }

    const failures = []

    for (const spec of specs) {
        for (const b of backends) {
            const frame = frames.get(`${spec.id}:${b}`)
            assert.ok(frame, `Missing frame for ${spec.id} on ${b}`)
            const colStats = summarizeBoundaries(frame.bytes, frame.width, frame.height, spec.cols, meanColDiff)
            const rowStats = summarizeBoundaries(frame.bytes, frame.width, frame.height, spec.cols, meanRowDiff)
            const hash = sha256(frame.bytes)
            console.log(
                `${spec.id} [${b}] colBoundary=${colStats.boundaryMean.toFixed(2)} colBeside=${colStats.besideMean.toFixed(2)} `
                + `rowBoundary=${rowStats.boundaryMean.toFixed(2)} rowBeside=${rowStats.besideMean.toFixed(2)} sha256=${hash.slice(0, 16)}`,
            )

            // Check no abrupt seam at cell boundaries (mean and every individual boundary, including negative coords)
            const colLimit = colStats.besideMean * 1.5 + 1.0
            const rowLimit = rowStats.besideMean * 1.5 + 1.0
            if (colStats.boundaryMean > colLimit) {
                failures.push(`${spec.id} [${b}] column boundary seam: boundary=${colStats.boundaryMean.toFixed(2)} > limit=${colLimit.toFixed(2)} (beside=${colStats.besideMean.toFixed(2)})`)
            }
            if (rowStats.boundaryMean > rowLimit) {
                failures.push(`${spec.id} [${b}] row boundary seam: boundary=${rowStats.boundaryMean.toFixed(2)} > limit=${rowLimit.toFixed(2)} (beside=${rowStats.besideMean.toFixed(2)})`)
            }
            for (const entry of colStats.perBoundary) {
                const entryLimit = entry.beside * 1.75 + 1.5
                if (entry.at > entryLimit) {
                    failures.push(`${spec.id} [${b}] col x=${entry.idx} seam: at=${entry.at.toFixed(2)} > limit=${entryLimit.toFixed(2)} (beside=${entry.beside.toFixed(2)})`)
                }
            }
            for (const entry of rowStats.perBoundary) {
                const entryLimit = entry.beside * 1.75 + 1.5
                if (entry.at > entryLimit) {
                    failures.push(`${spec.id} [${b}] row y=${entry.idx} seam: at=${entry.at.toFixed(2)} > limit=${entryLimit.toFixed(2)} (beside=${entry.beside.toFixed(2)})`)
                }
            }
            // Check no abrupt seam anywhere across all columns/rows (e.g., fold points 1/3 and 2/3)
            let maxColVal = 0
            let maxColIdx = 0
            let sumAllCols = 0
            for (let x = 1; x < frame.width; x++) {
                const v = meanColDiff(frame.bytes, frame.width, frame.height, x)
                sumAllCols += v
                if (v > maxColVal) {
                    maxColVal = v
                    maxColIdx = x
                }
            }
            const avgAllCols = sumAllCols / (frame.width - 1)
            if (maxColVal > avgAllCols * 2.0 + 2.0) {
                failures.push(`${spec.id} [${b}] col x=${maxColIdx} spike: ${maxColVal.toFixed(2)} > limit=${(avgAllCols * 2.0 + 2.0).toFixed(2)} (avg=${avgAllCols.toFixed(2)})`)
            }

            if (!spec.ridges) {
                const classified = classifyRenderer(frame.gpuInfo, frame.isFallbackAdapter)
                if (classified.kind === 'unknown') {
                    const chipDetail = classified.chip !== null ? `, chip="${classified.chip}"` : ''
                    failures.push(`${spec.id} [${b}] no reference for this renderer (renderer="${frame.gpuInfo}"${chipDetail})`)
                } else {
                    const refBytes = loadOffReference(spec.id, b, frame.width, frame.height, classified.subdir)
                    const cmp = compareAgainstReference(frame.bytes, frame.width, frame.height, refBytes, b === 'webgl2')
                    const chipLog = classified.chip ? ` chip="${classified.chip}"` : ''
                    console.log(
                        `${spec.id} [${b}] refCompare kind=${classified.kind}${chipLog} maxDiff=${cmp.maxDiff} `
                        + `diffPixels=${cmp.diffPixels}/${cmp.totalPixels} limit=${classified.limit}`,
                    )
                    if (cmp.maxDiff > classified.limit) {
                        const detail = cmp.worst
                            ? ` worst=(${cmp.worst.x},${cmp.worst.y}) got=[${cmp.worst.got}] ref=[${cmp.worst.ref}]`
                            : ''
                        failures.push(
                            `${spec.id} [${b}] ridges:false diverged from parent reference: `
                            + `maxDiff=${cmp.maxDiff} > limit=${classified.limit} (diffPixels=${cmp.diffPixels}/${cmp.totalPixels})${detail}`,
                        )
                    }
                    if (classified.kind === 'apple') {
                        const expectedPrefix = classified.digests[`${spec.id}:${b}`]
                        assert.ok(expectedPrefix, `Missing expected Apple digest prefix for ${spec.id} [${b}] (${classified.chip})`)
                        if (!hash.startsWith(expectedPrefix)) {
                            failures.push(`${spec.id} [${b}] ridges:false output changed: got ${hash.slice(0, 16)}, expected ${expectedPrefix}`)
                        }
                    }
                }
            }
            const defaultBytes = defaultFrames.get(`${spec.id}:${b}`)
            if (defaultBytes) {
                const defaultHash = sha256(defaultBytes)
                if (defaultHash !== hash) {
                    failures.push(`${spec.id} [${b}] explicit ridges:${spec.ridges} diverged from default omitted ridges: got ${hash.slice(0, 16)}, default ${defaultHash.slice(0, 16)}`)
                }
            }
        }

        if (backend === 'both') {
            const gl = frames.get(`${spec.id}:webgl2`)
            const gpu = frames.get(`${spec.id}:webgpu`)
            // curl and perlin render with readback orientation (WebGL2 canvas presentation flips Y relative to WebGPU).
            const diff = maxRgbDiff(gl.bytes, gpu.bytes, gl.width, gl.height, true)
            if (diff > 1) {
                failures.push(`${spec.id} cross-backend mismatch (Y-aligned): maxRgbDiff=${diff} (expected <= 1)`)
            }
        }
    }

    for (const { id } of probes) {
        const span = id === 'reverb' ? 240 : 160
        for (const b of backends) {
            for (const mode of ['off', 'on']) {
                const key = `${id}-240-${mode}:${b}`
                const frame = frames.get(key)
                const x = meanReflectionDiff(frame, span, false)
                const y = meanReflectionDiff(frame, span, true)
                console.log(`${key} reflected RGB difference x=${x.toFixed(3)} y=${y.toFixed(3)}`)
                // Interpolated echoes can differ by more than one code value even when mirrored.
                if (!(x > 5 && y > 5)) failures.push(`${key} repeated a reflected band: x=${x}, y=${y}`)
            }
        }
    }

    // Ridges on must visibly differ from ridges off
    for (const prefix of ['curl-160', 'curl-320', 'perlin2d-160', 'perlin2d-320', 'perlin3d-160', 'perlin3d-320', ...probes.map(p => `${p.id}-240`)]) {
        for (const b of backends) {
            const onFrame = frames.get(`${prefix}-on:${b}`)
            const offFrame = frames.get(`${prefix}-off:${b}`)
            const diff = maxRgbDiff(onFrame.bytes, offFrame.bytes)
            if (diff < 10) {
                failures.push(`${prefix} [${b}] ridges:true too close to ridges:false (maxRgbDiff=${diff})`)
            }
        }
    }

    assert.equal(failures.length, 0, `Ridge boundary continuity failures:\n  - ${failures.join('\n  - ')}`)
    console.log(`PASS: test_ridge_boundary_continuity_render (${backend}, ${allSpecs.length} cases)`)
}

main().catch((err) => {
    console.error(err?.stack || err?.message || String(err))
    process.exit(1)
})
