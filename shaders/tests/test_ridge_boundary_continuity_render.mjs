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

import { forEachCanvasFrame } from '../scripts/wide-gamut-corpus.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')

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
    const renderCasesDoc = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/portable/render-cases.json'), 'utf8'),
    )
    const curlBase = renderCasesDoc.cases['synth/curl']
    const perlinBase = renderCasesDoc.cases['synth/perlin']
    assert.ok(curlBase && perlinBase, 'Missing synth/curl or synth/perlin in render-cases.json')

    const specs = [
        { id: 'curl-160-on', base: curlBase, width: 160, ridges: true, dsl: 'search synth\ncurl(ridges: true).write(o0)\nrender(o0)', cols: [16, 48, 80, 112, 144] },
        { id: 'curl-160-off', base: curlBase, width: 160, ridges: false, dsl: 'search synth\ncurl(ridges: false).write(o0)\nrender(o0)', cols: [16, 48, 80, 112, 144] },
        { id: 'curl-320-on', base: curlBase, width: 320, ridges: true, dsl: 'search synth\ncurl(ridges: true).write(o0)\nrender(o0)', cols: [32, 96, 160, 224, 288] },
        { id: 'curl-320-off', base: curlBase, width: 320, ridges: false, dsl: 'search synth\ncurl(ridges: false).write(o0)\nrender(o0)', cols: [32, 96, 160, 224, 288] },
        { id: 'perlin2d-160-on', base: perlinBase, width: 160, ridges: true, dsl: 'search synth\nperlin(seed: 3, dimensions: 2, ridges: true).write(o0)\nrender(o0)', cols: [40, 80, 120] },
        { id: 'perlin2d-160-off', base: perlinBase, width: 160, ridges: false, dsl: 'search synth\nperlin(seed: 3, dimensions: 2, ridges: false).write(o0)\nrender(o0)', cols: [40, 80, 120] },
        { id: 'perlin2d-320-on', base: perlinBase, width: 320, ridges: true, dsl: 'search synth\nperlin(seed: 3, dimensions: 2, ridges: true).write(o0)\nrender(o0)', cols: [80, 160, 240] },
        { id: 'perlin2d-320-off', base: perlinBase, width: 320, ridges: false, dsl: 'search synth\nperlin(seed: 3, dimensions: 2, ridges: false).write(o0)\nrender(o0)', cols: [80, 160, 240] },
        { id: 'perlin3d-160-on', base: perlinBase, width: 160, ridges: true, dsl: 'search synth\nperlin(seed: 3, dimensions: 3, ridges: true).write(o0)\nrender(o0)', cols: [40, 80, 120] },
        { id: 'perlin3d-160-off', base: perlinBase, width: 160, ridges: false, dsl: 'search synth\nperlin(seed: 3, dimensions: 3, ridges: false).write(o0)\nrender(o0)', cols: [40, 80, 120] },
        { id: 'perlin3d-320-on', base: perlinBase, width: 320, ridges: true, dsl: 'search synth\nperlin(seed: 3, dimensions: 3, ridges: true).write(o0)\nrender(o0)', cols: [80, 160, 240] },
        { id: 'perlin3d-320-off', base: perlinBase, width: 320, ridges: false, dsl: 'search synth\nperlin(seed: 3, dimensions: 3, ridges: false).write(o0)\nrender(o0)', cols: [80, 160, 240] },
    ]

    const cases = specs.map((spec) => ({
        ...spec.base,
        id: spec.id,
        dsl: spec.dsl,
        resolution: [spec.width, spec.width],
        backends: backend === 'both' ? ['webgl2', 'webgpu'] : [backend],
    }))

    const frames = new Map()
    await forEachCanvasFrame(cases, {
        only: backend === 'both' ? null : backend,
        root: REPO_ROOT,
        visit(frame) {
            if (frame.error) {
                throw new Error(`${frame.caseFile} (${frame.backend}) failed: ${frame.error}`)
            }
            frames.set(`${frame.caseFile}:${frame.backend}`, frame)
        },
    })

    const backends = backend === 'both' ? ['webgl2', 'webgpu'] : [backend]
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
                const expectedPrefix = EXPECTED_RIDGES_OFF_SHA256_PREFIX[`${spec.id}:${b}`]
                if (expectedPrefix && !hash.startsWith(expectedPrefix)) {
                    failures.push(`${spec.id} [${b}] ridges:false output changed: got ${hash.slice(0, 16)}, expected ${expectedPrefix}`)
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
