#!/usr/bin/env node
/**
 * Dual-backend regression test for ridge continuity across positive and
 * negative cell boundaries in synth/curl and synth/perlin (2D and 3D).
 *
 *   node shaders/tests/test_ridge_boundary_continuity_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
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

const EXPECTED_RIDGES_OFF_SHA256_PREFIX = {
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
}

// Independently pinned 4x4 top-down RGB reference probes for all six
// ridges:false cases (160px and 320px). Enforced unconditionally on every
// renderer and backend (exact 0 on Apple hardware, <= 1 on software/other GPUs
// where transcendental rounding can shift individual pixels by 1 LSB).
const EXPECTED_RIDGES_OFF_RGB_PROBES = {
    'curl-160-off': [[197, 166, 194], [81, 169, 100], [72, 191, 199], [159, 99, 108], [60, 104, 181], [153, 105, 147], [53, 184, 92], [174, 60, 135], [131, 110, 201], [113, 105, 38], [181, 64, 105], [89, 156, 123], [118, 216, 60], [114, 95, 136], [146, 142, 162], [142, 150, 95]],
    'curl-320-off': [[199, 167, 197], [79, 167, 99], [73, 190, 198], [158, 103, 108], [60, 104, 181], [156, 105, 147], [53, 185, 93], [175, 60, 137], [136, 109, 201], [113, 106, 37], [180, 64, 105], [88, 157, 125], [122, 216, 59], [119, 93, 138], [147, 141, 161], [141, 145, 94]],
    'perlin2d-160-off': [[85, 92, 206], [120, 78, 185], [164, 144, 74], [172, 146, 64], [146, 122, 114], [139, 177, 66], [1, 172, 209], [54, 181, 147], [157, 54, 171], [206, 86, 91], [137, 80, 165], [121, 52, 209], [107, 249, 26], [169, 166, 48], [83, 146, 153], [78, 178, 126]],
    'perlin2d-320-off': [[86, 91, 205], [118, 78, 187], [166, 142, 74], [171, 146, 65], [146, 123, 113], [138, 179, 65], [1, 172, 209], [55, 180, 147], [156, 53, 173], [206, 86, 90], [135, 82, 165], [123, 52, 207], [108, 249, 26], [167, 167, 49], [84, 147, 151], [77, 178, 127]],
    'perlin3d-160-off': [[66, 181, 110], [133, 149, 119], [120, 96, 116], [77, 171, 94], [163, 134, 126], [154, 64, 179], [128, 110, 130], [198, 99, 105], [137, 103, 85], [159, 103, 163], [138, 163, 120], [201, 49, 148], [149, 85, 154], [86, 80, 113], [55, 144, 98], [151, 127, 116]],
    'perlin3d-320-off': [[65, 180, 110], [134, 149, 119], [120, 97, 117], [76, 172, 95], [163, 134, 127], [155, 65, 180], [129, 108, 130], [197, 99, 105], [137, 104, 83], [158, 102, 162], [138, 164, 119], [201, 49, 149], [150, 86, 154], [87, 80, 114], [54, 144, 98], [151, 126, 117]],
}

function maxOffProbeDiff(bytes, width, height, expectedProbes, flipY) {
    let maxDiff = 0
    let idx = 0
    for (let gy = 0; gy < 4; gy++) {
        for (let gx = 0; gx < 4; gx++) {
            const x = Math.floor(((gx + 0.5) * width) / 4)
            const yTop = Math.floor(((gy + 0.5) * height) / 4)
            const y = flipY ? (height - 1 - yTop) : yTop
            const off = (y * width + x) * 4
            const exp = expectedProbes[idx++]
            for (let c = 0; c < 3; c++) {
                const d = Math.abs(bytes[off + c] - exp[c])
                if (d > maxDiff) maxDiff = d
            }
        }
    }
    return maxDiff
}

function assertContinuousFoldFormulaInShaders() {
    const shaderPaths = [
        'shaders/effects/synth/curl/glsl/curl.glsl',
        'shaders/effects/synth/curl/wgsl/curl.wgsl',
        'shaders/effects/synth/perlin/glsl/perlin.glsl',
        'shaders/effects/synth/perlin/wgsl/perlin.wgsl',
    ]
    const brokenPattern = /floor\([^)]+\)\s*\+\s*\(1\.0\s*-\s*abs\(2\.0\s*\*/
    for (const rel of shaderPaths) {
        const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
        assert.ok(
            !brokenPattern.test(src),
            `${rel} still contains discontinuous floor(p) + (1.0 - abs(2.0 * fract(p) - 1.0)) ridge expression`,
        )
        assert.ok(
            /return\s+floor\(q\)\s*\+\s*abs\(abs\(3\.0\s*\*\s*fract\(q\)\s*-\s*1\.0\)\s*-\s*1\.0\)\s*-\s*0\.5\s*;/.test(src),
            `${rel} must define continuous ridgeFold(p) = floor(q) + abs(abs(3.0 * fract(q) - 1.0) - 1.0) - 0.5 with q = p + 0.5`,
        )
    }

    // Float32 limit check of ridgeFold(p) across positive, zero, and negative
    // integer and half-integer boundaries (including -1e-8 float32 fract rounding).
    const ridgeFoldF32 = (x) => {
        const p = Math.fround(x)
        const q = Math.fround(p + 0.5)
        const fl = Math.fround(Math.floor(q))
        const fr = Math.fround(q - fl)
        const inner = Math.fround(Math.abs(Math.fround(Math.fround(3.0 * fr) - 1.0)))
        const folded = Math.fround(Math.abs(Math.fround(inner - 1.0)))
        return Math.fround(Math.fround(fl + folded) - 0.5)
    }
    for (let i = -10; i <= 10; i++) {
        const boundary = i * 0.5
        for (const eps of [1e-4, 1e-6, 1e-8]) {
            const left = ridgeFoldF32(boundary - eps)
            const at = ridgeFoldF32(boundary)
            const right = ridgeFoldF32(boundary + eps)
            const tol = Math.max(1e-3, 4 * eps)
            assert.ok(
                Math.abs(left - at) <= tol && Math.abs(right - at) <= tol,
                `ridgeFold discontinuous at boundary=${boundary}, eps=${eps}: left=${left}, at=${at}, right=${right}`,
            )
        }
    }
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

    const backends = backend === 'both' ? ['webgl2', 'webgpu'] : [backend]
    const frames = new Map()
    const gpuInfoByBackend = new Map()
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

            const widths = [...new Set(specs.map((spec) => spec.width))]
            for (const b of backends) {
                for (const width of widths) {
                    const widthSpecs = specs.filter((spec) => spec.width === width)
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
                        await renderer.loadEffects(['synth/curl', 'synth/perlin'])
                        let gpuInfo = ''
                        if (!useGpu) {
                            const probe = document.createElement('canvas')
                            const gl = probe.getContext('webgl2')
                            const dbg = gl?.getExtension('WEBGL_debug_renderer_info')
                            gpuInfo = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : ''
                            gl?.getExtension('WEBGL_lose_context')?.loseContext()
                        } else if (navigator.gpu) {
                            const adapter = await navigator.gpu.requestAdapter()
                            const info = adapter?.info
                            gpuInfo = info ? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') : ''
                        }
                        window.__ridgeState = { canvas, renderer, localErrors, size }
                        return { gpuInfo, errors: localErrors.splice(0) }
                    }, {
                        base: baseUrl,
                        useGpu: b === 'webgpu',
                        size: width,
                    }), CASE_DEADLINE_MS)
                    assert.deepEqual(initInfo.errors, [], `${b} (${width}px) init errors`)
                    if (!gpuInfoByBackend.has(b)) {
                        gpuInfoByBackend.set(b, initInfo.gpuInfo)
                    }
                    console.log(`[${b} ${width}px] init=${(performance.now() - setupStart).toFixed(0)}ms renderer="${initInfo.gpuInfo}"`)

                    try {
                        const renderSpec = async (spec) => {
                            const caseStart = performance.now()
                            const item = await withPageDeadline(page, () => page.evaluate(async ({ dsl, size }) => {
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
                                    await renderer.render(0)

                                    phase = 'render'
                                    await renderer.render(0)
                                    await renderer.render(0)
                                    await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone?.()
                                    const renderMs = performance.now() - t1

                                    phase = 'readback'
                                    const t2 = performance.now()
                                    const actualBackend = renderer.pipeline.backend.getName()
                                    let method
                                    let b64
                                    if (actualBackend === 'WebGL2') {
                                        const gl = canvas.getContext('webgl2')
                                        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                                        const data = new Uint8Array(size * size * 4)
                                        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, data)
                                        method = 'readPixels'
                                        b64 = toBase64(data)
                                    } else {
                                        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
                                        const pngBytes = new Uint8Array(await blob.arrayBuffer())
                                        method = 'toBlob'
                                        b64 = toBase64(pngBytes)
                                    }
                                    const readbackMs = performance.now() - t2
                                    return {
                                        ok: true,
                                        backend: actualBackend,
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
                                size: width,
                            }), CASE_DEADLINE_MS)
                            const totalMs = performance.now() - caseStart
                            assert.ok(
                                totalMs < CASE_DEADLINE_MS,
                                `${spec.id} [${b}] exceeded ${CASE_DEADLINE_MS}ms per-case deadline (${totalMs.toFixed(0)}ms)`,
                            )
                            assert.ok(item.ok, `${spec.id} [${b}] failed in phase=${item.phase}: ${item.error}`)
                            assert.deepEqual(item.errors, [], `${spec.id} [${b}] renderer errors`)
                            assert.equal(
                                item.backend.toLowerCase(),
                                b,
                                `${spec.id}: expected ${b}, got ${item.backend}`,
                            )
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
                                frames.set(`${spec.id}:${b}`, { width, height: width, bytes })
                            } else {
                                const png = PNG.sync.read(Buffer.from(item.b64, 'base64'))
                                assert.equal(png.width, width, `${spec.id}: unexpected PNG width`)
                                assert.equal(png.height, width, `${spec.id}: unexpected PNG height`)
                                frames.set(`${spec.id}:${b}`, { width: png.width, height: png.height, bytes: png.data })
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
                const gpuInfo = gpuInfoByBackend.get(b) || ''
                const isSoftware = SOFTWARE_RENDERER_RE.test(gpuInfo)
                const isAppleHardware = !isSoftware && (process.platform === 'darwin' || /\bapple\b/i.test(gpuInfo))
                if (isAppleHardware) {
                    const expectedPrefix = EXPECTED_RIDGES_OFF_SHA256_PREFIX[`${spec.id}:${b}`]
                    if (expectedPrefix && !hash.startsWith(expectedPrefix)) {
                        failures.push(`${spec.id} [${b}] ridges:false output changed: got ${hash.slice(0, 16)}, expected ${expectedPrefix}`)
                    }
                }
                const expectedProbes = EXPECTED_RIDGES_OFF_RGB_PROBES[spec.id]
                if (expectedProbes) {
                    const probeDiff = maxOffProbeDiff(frame.bytes, frame.width, frame.height, expectedProbes, b === 'webgl2')
                    const probeLimit = isAppleHardware ? 0 : 1
                    if (probeDiff > probeLimit) {
                        failures.push(`${spec.id} [${b}] ridges:false diverged from pinned off probes: maxChannelDiff=${probeDiff} > limit=${probeLimit}`)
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

    // Ridges on must visibly differ from ridges off
    for (const prefix of ['curl-160', 'curl-320', 'perlin2d-160', 'perlin2d-320', 'perlin3d-160', 'perlin3d-320']) {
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
    assertContinuousFoldFormulaInShaders()
    console.log(`PASS: test_ridge_boundary_continuity_render (${backend}, ${specs.length} cases)`)
}

main().catch((err) => {
    console.error(err?.stack || err?.message || String(err))
    process.exit(1)
})
