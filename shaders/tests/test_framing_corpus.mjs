// The analytic projection proof checks migration independently of rendering.
// Compare the verified 2.x distribution against the source checkout on both
// backends at every fixture resolution. Align discrete inputs and state sizes
// on opposite sides of migration and require the same program on both paths.
// Check native coverage, then isolate projection with shared particle positions
// and height surfaces. Separately audit authored particle sizes and inheritance
// with no alignment overrides on either path.
//
// Coverage is extracted directly from each 3D renderer's own GPU surface before
// downstream 2D filters:
//   - renderLandscape3d: set bgAlpha = 0 on the step (leaving ray/voxel geometry
//     untouched; miss writes alpha 0, hit writes alpha 1) and read the landscape
//     pass's output color texture (covered iff alpha > 0).
//   - pointsRender / pointsBillboardRender: read the step's deposited trailTex
//     buffer directly without altering downstream blending (covered iff any RGBA
//     channel > 0).
//
// Particle programs render at fixed frame 0 (time = 0, no time advance) using a
// fresh CanvasRenderer, canvas, Pipeline, and GPU context/device per case with
// explicit frame-0 boundary assertions and bounded page recycling, so neither
// frameIndex/SimulationClock/ProgramCamera state nor GL program handles
// can survive across cases. Section 8.4 exemptions (case 1: orthographic
// particles on non-square outputs) are enforced strictly by case number and
// resolution.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractEffectNamesFromDsl } from '../../demo/shaders/lib/demo-ui.js'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { auditInheritedParticleStateSize } from '../../scripts/lib/legacy-statesize-ref.mjs'
import { readW25Waves } from '../../scripts/lib/w25-waves.mjs'
import { extractShadersPragma } from '../src/runtime/shaders-pragma.js'
import { migrate } from '../src/lang/migration.js'
import {
    FIXTURE,
    applyReferenceInputs,
    applyStateSizeInputs,
    applySubstitutedReferenceInputs,
    emitterSizes,
    migratedLineOffset,
    proofProblems,
    referenceInputProblems,
    renderProblems,
    stateSizeInputProblems,
    surfaceInputProblems,
    validateSurfaceCaptureAndBinding,
} from '../scripts/framing-corpus.mjs'
import { OUTPUTS, TOLERANCE_PX, proveProgram, readProgram } from './camera-migration-projection.mjs'
import { CASES_PER_PAGE } from './framing-corpus-lifecycle.mjs'
import { matchedCatalogBundles, mountCatalogBundles } from './portable-catalog-render.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const fixture = JSON.parse(fs.readFileSync(path.join(root, FIXTURE), 'utf8'))
const POPCOUNT = new Uint8Array(256)
for (let i = 0; i < 256; i++) POPCOUNT[i] = POPCOUNT[i >> 1] + (i & 1)

function maskIoU(b64a, b64b) {
    const a = Buffer.from(b64a, 'base64')
    const b = Buffer.from(b64b, 'base64')
    assert.equal(a.length, b.length, 'coverage mask byte lengths must match')
    let inter = 0
    let uni = 0
    for (let i = 0; i < a.length; i++) {
        inter += POPCOUNT[a[i] & b[i]]
        uni += POPCOUNT[a[i] | b[i]]
    }
    return { inter, uni, iou: uni ? inter / uni : 0 }
}

// Check (a): analytic projection proof across every listed corpus program.
assert.deepEqual(OUTPUTS.map(out => [out.width, out.height]), fixture.check.resolutions)
assert.equal(TOLERANCE_PX, fixture.check.projectionTolerancePixels)
const proofResults = new Map()
for (const entry of fixture.cases) {
    const dsl = fs.readFileSync(path.join(root, entry.file), 'utf8')
    proofResults.set(entry.ids[0].id, proveProgram(entry.ids[0].id, dsl))
}
assert.deepEqual(proofProblems(fixture.cases, proofResults), [], 'check (a) analytic projection proof failed')
assert.equal(fixture.check.frame, 0, 'framing corpus rendered check must render single frame 0')
assert.equal(fixture.check.time, 0, 'framing corpus rendered check must render at time 0')
assert.deepEqual(
    referenceInputProblems(fixture.cases, file => fs.readFileSync(path.join(root, file), 'utf8'), fixture.check),
    [],
    'framing corpus referenceInputs validation failed',
)
assert.deepEqual(
    stateSizeInputProblems(fixture.cases, file => fs.readFileSync(path.join(root, file), 'utf8')),
    [],
    'framing corpus stateSizeInputs validation failed',
)
assert.deepEqual(
    surfaceInputProblems(fixture.cases, file => fs.readFileSync(path.join(root, file), 'utf8'), fixture.check),
    [],
    'framing corpus surfaceInputs validation failed',
)

const { bundles, source, manifest } = matchedCatalogBundles(root)
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(path.join(bundles, file))).digest('hex')
const ref = {
    version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version,
    source,
    hub: JSON.parse(fs.readFileSync(path.join(root, 'hub.json'))).commit,
    manifestSha256: digest('effects/manifest.json'),
    coreSha256: digest('shaders/noisemaker-shaders-core.esm.js'),
}
assert.match(ref.version, /^2\./)
assert.match(ref.hub, /^[0-9a-f]{40}$/)

function nativeProgram(raw, id) {
    const result = migrate(raw)
    assert.deepEqual(result.report.filter(item => item.kind === 'failed'), [], id + ': unresolved migration')
    assert.ok(!extractShadersPragma(result.source), id + ': expected a native program')
    return result.source
}

const cases = fixture.cases.map(entry => {
    const id = entry.ids[0].id
    const raw = fs.readFileSync(path.join(root, entry.file), 'utf8')
    const aligned = applyReferenceInputs(raw, entry.referenceInputs, fixture.check)
    const bundleDsl = nativeProgram(applyStateSizeInputs(aligned, entry.stateSizeInputs), id)
    const migrated = nativeProgram(raw, id)
    const sized = applyStateSizeInputs(migrated, entry.stateSizeInputs, {
        lineOffset: migratedLineOffset(raw, migrated),
    })
    const inputIds = entry.referenceInputs?.map(item => item.effect) || []
    const sourceDsl = applySubstitutedReferenceInputs(sized, entry.referenceInputs, inputIds, fixture.check, { raw1x: raw })
    assert.equal(bundleDsl, sourceDsl, id + ': alignment changed the migrated scene')
    const authoredDsl = entry.stateSizeInputs?.length ? migrated : null
    const authoredEmitters = authoredDsl ? emitterSizes(raw) : []
    if (authoredDsl) {
        assert.ok(authoredEmitters.length, id + ': missing written emitter')
        assert.deepEqual(emitterSizes(authoredDsl), authoredEmitters, id + ': migration changed particle sizes')
    }
    const effects = extractEffectNamesFromDsl(sourceDsl, manifest).map(effect => effect.effectId)
    assert.ok(effects.length, id + ': no native effects')
    if (authoredDsl) {
        assert.deepEqual(extractEffectNamesFromDsl(authoredDsl, manifest).map(effect => effect.effectId), effects,
            id + ': alignment changed the effect inventory')
    }
    return {
        id, bundleDsl, sourceDsl, authoredDsl, effects,
        expectedEmitters: authoredEmitters.map(({ stateSize }) => ({ stateSize })),
        exempt: entry.exempt,
        coverage: entry.coverage,
        zeroDensity: readProgram(raw).renderers.map(call =>
            call.kwargs?.density?.type === 'Number' && call.kwargs.density.value === 0),
        surfaceInputs: entry.surfaceInputs || [],
    }
})
const authoredFixtureCases = fixture.cases.filter(entry => entry.stateSizeInputs?.length)

let browser
let releaseServer
try {
    process.env.SHADE_PROJECT_ROOT = root
    process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    releaseServer = harness.releaseServer
    const baseUrl = await harness.acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()

    const surfacePrefix = '/__framing_aligned_surface__/'
    const alignedSurfaceBlobs = new Map()
    const surfaceAlignmentReceipts = []
    const surfaceMutationReceipts = []
    const particleMutations = []

    async function openLinePage(line, backend, width, height) {
        const page = await browser.newPage({ viewport: { width, height } })
        const errors = []
        page.on('pageerror', error => errors.push(`pageerror: ${error.message}`))
        page.on('console', message => {
            if (message.type() === 'error') errors.push(`console.error: ${message.text()}`)
        })
        const isBundle = line === 'bundle'
        const engine = isBundle ? await mountCatalogBundles(page, baseUrl, bundles, bundles)
            : { core: baseUrl + '/shaders/src/index.js', basePath: baseUrl + '/shaders' }
        const requests = new Set()
        await page.route('**/*', async route => {
            const url = route.request().url()
            if (url.startsWith(`${baseUrl}${surfacePrefix}`)) {
                const parsedUrl = new URL(url)
                const token = decodeURIComponent(parsedUrl.pathname.slice(surfacePrefix.length))
                const method = route.request().method()
                if (method === 'PUT') {
                    if (line !== 'bundle') {
                        await route.fulfill({ status: 403, body: 'Aligned surface capture is only permitted on the bundle reference leg' })
                        return
                    }
                    const buf = route.request().postDataBuffer()
                    if (!buf || buf.byteLength === 0) {
                        await route.fulfill({ status: 400, body: 'Empty aligned surface payload' })
                        return
                    }
                    const chunkIndex = Number.parseInt(parsedUrl.searchParams.get('chunk') ?? '0', 10)
                    const totalChunks = Number.parseInt(parsedUrl.searchParams.get('total') ?? '1', 10)
                    let state = alignedSurfaceBlobs.get(token)
                    if (chunkIndex === 0 || !state?.chunks) {
                        state = { chunks: new Array(totalChunks), received: 0, buffer: null, sha256: null }
                        alignedSurfaceBlobs.set(token, state)
                    }
                    state.chunks[chunkIndex] = buf
                    state.received++
                    if (state.received < totalChunks) {
                        await route.fulfill({
                            status: 200,
                            contentType: 'application/json',
                            body: JSON.stringify({ chunk: chunkIndex, received: state.received, total: totalChunks }),
                        })
                        return
                    }
                    const combined = Buffer.concat(state.chunks)
                    const digest = crypto.createHash('sha256').update(combined).digest('hex')
                    alignedSurfaceBlobs.set(token, { buffer: combined, sha256: digest })
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({ sha256: digest, byteLength: combined.byteLength }),
                    })
                    return
                }
                if (method === 'GET') {
                    if (line !== 'bundle' && line !== 'source') {
                        await route.fulfill({ status: 403, body: 'Aligned surface read is only permitted on bundle/source comparison legs' })
                        return
                    }
                    const rec = alignedSurfaceBlobs.get(token)
                    if (!rec) {
                        await route.fulfill({ status: 404, body: `Aligned surface ${token} not found` })
                        return
                    }
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/octet-stream',
                        body: rec.buffer,
                    })
                    return
                }
                await route.fulfill({ status: 405, body: 'Method not allowed' })
                return
            }
            if (url.startsWith(baseUrl + '/') &&
                !(isBundle && (url.startsWith(baseUrl + '/shaders/src/') || url.startsWith(baseUrl + '/shaders/effects/'))) &&
                !(!isBundle && url.startsWith(baseUrl + '/__catalog_bundles__/'))) {
                requests.add(url)
                await route.fallback()
                return
            }
            errors.push('Unexpected dependency: ' + url)
            await route.abort('blockedbyclient')
        })
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent('<div id="framing-stage"></div>')
        await page.evaluate(async ({ baseUrl, engine, surfacePrefix, line, backend, width, height }) => {
            const [{ CanvasRenderer, getEffect, readRawRgbaTexture, writeRawRgbaTexture }, lifecycle] = await Promise.all([
                import(engine.core),
                import(`${baseUrl}/shaders/tests/framing-corpus-lifecycle.mjs`),
            ])
            const stage = document.getElementById('framing-stage')
            const _f32 = new Float32Array(1)
            const _u32 = new Uint32Array(_f32.buffer)
            function f16ToF32(h) {
                const sign = (h & 0x8000) ? -1 : 1
                const exp = (h >> 10) & 0x1f
                const mant = h & 0x3ff
                if (exp === 0) return mant === 0 ? (sign === -1 ? -0 : 0) : sign * mant * (2 ** -24)
                if (exp === 0x1f) return mant === 0 ? sign * Infinity : NaN
                return sign * (1 + mant / 1024) * (2 ** (exp - 15))
            }
            function f32ToF16(v) {
                _f32[0] = v
                const bits = _u32[0]
                const sign = (bits >>> 16) & 0x8000
                const exp = (bits >>> 23) & 0xff
                const mant = bits & 0x7fffff
                if (exp === 0xff) return mant === 0 ? (sign | 0x7c00) : (sign | 0x7e00)
                const unbiased = exp - 127
                if (unbiased > 15) return sign | 0x7c00
                if (unbiased < -14) {
                    if (unbiased < -25) return sign
                    const sig = 0x800000 | mant
                    const shift = -14 - unbiased + 13
                    return sign | ((sig + ((1 << (shift - 1)) - 1) + ((sig >>> shift) & 1)) >>> shift)
                }
                const hExp = unbiased + 15
                const roundedMant = mant + 0xfff + ((mant >>> 13) & 1)
                if (roundedMant >= 0x800000) return sign | ((hExp + 1) << 10)
                return sign | (hExp << 10) | (roundedMant >>> 13)
            }
            async function sha256Hex(bytes) {
                const digest = await crypto.subtle.digest('SHA-256', bytes)
                return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('')
            }
            async function putCapture(token, bytes) {
                const digest = await sha256Hex(bytes)
                const CHUNK_BYTES = 2 * 1024 * 1024
                const totalChunks = Math.ceil(bytes.byteLength / CHUNK_BYTES)
                let putAck = null
                for (let chunk = 0; chunk < totalChunks; chunk++) {
                    const start = chunk * CHUNK_BYTES
                    const slice = bytes.subarray(start, Math.min(start + CHUNK_BYTES, bytes.byteLength))
                    const putResp = await fetch(
                        `${baseUrl}${surfacePrefix}${encodeURIComponent(token)}?chunk=${chunk}&total=${totalChunks}`,
                        {
                            method: 'PUT',
                            headers: { 'Content-Type': 'application/octet-stream' },
                            body: slice,
                        },
                    )
                    if (!putResp.ok) {
                        throw new Error(`bundle ${backend}: aligned surface PUT chunk ${chunk}/${totalChunks} failed (${putResp.status})`)
                    }
                    putAck = await putResp.json()
                }
                if (!putAck || putAck.sha256 !== digest || putAck.byteLength !== bytes.byteLength) {
                    throw new Error(`bundle ${backend}: aligned surface transfer digest mismatch (${putAck?.sha256} vs ${digest})`)
                }
                return digest
            }
            function inspectRgba16fRange(bytes) {
                const u16 = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)
                let minValue = Infinity
                let maxValue = -Infinity
                let nonZeroTexels = 0
                for (let i = 0; i < u16.length; i += 4) {
                    const r = f16ToF32(u16[i])
                    const g = f16ToF32(u16[i + 1])
                    const bVal = f16ToF32(u16[i + 2])
                    if (r !== 0 || g !== 0 || bVal !== 0) nonZeroTexels++
                    if (r < minValue) minValue = r
                    if (g < minValue) minValue = g
                    if (bVal < minValue) minValue = bVal
                    if (r > maxValue) maxValue = r
                    if (g > maxValue) maxValue = g
                    if (bVal > maxValue) maxValue = bVal
                }
                return { minValue, maxValue, nonZeroTexels }
            }
            async function readRawRgba16f(b, texId) {
                const tex = b.textures.get(texId)
                if (!tex) throw new Error(`${line} ${backend}: missing surface texture ${texId}`)
                const w = tex.width
                const h = tex.height
                if (backend === 'webgpu') {
                    if (tex.gpuFormat !== 'rgba16float') {
                        throw new Error(`${line} webgpu: expected rgba16float surface for ${texId}, got ${tex.gpuFormat}`)
                    }
                    const rowBytes = w * 8
                    const bytesPerRow = Math.ceil(rowBytes / 256) * 256
                    const readBuf = b.device.createBuffer({
                        size: bytesPerRow * h,
                        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
                    })
                    try {
                        const encoder = b.device.createCommandEncoder()
                        encoder.copyTextureToBuffer(
                            { texture: tex.handle },
                            { buffer: readBuf, bytesPerRow, rowsPerImage: h },
                            { width: w, height: h, depthOrArrayLayers: 1 },
                        )
                        b.device.queue.submit([encoder.finish()])
                        await b.device.queue.onSubmittedWorkDone()
                        await readBuf.mapAsync(GPUMapMode.READ)
                        const mapped = new Uint8Array(readBuf.getMappedRange())
                        const tight = new Uint8Array(rowBytes * h)
                        for (let y = 0; y < h; y++) {
                            tight.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + rowBytes), y * rowBytes)
                        }
                        readBuf.unmap()
                        return { width: w, height: h, format: 'rgba16f', bytes: tight }
                    } finally {
                        readBuf.destroy()
                    }
                }
                const gl = b.gl
                if (tex.glFormat?.internalFormat !== gl.RGBA16F) {
                    throw new Error(`${line} webgl2: expected RGBA16F surface for ${texId}, got ${tex.format}`)
                }
                const fbo = gl.createFramebuffer()
                const f32 = new Float32Array(w * h * 4)
                try {
                    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
                    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0)
                    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
                    if (status !== gl.FRAMEBUFFER_COMPLETE) {
                        throw new Error(`${line} webgl2: incomplete FBO 0x${status.toString(16)} reading ${texId}`)
                    }
                    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, f32)
                } finally {
                    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                    gl.deleteFramebuffer(fbo)
                }
                const u16 = new Uint16Array(f32.length)
                for (let i = 0; i < f32.length; i++) u16[i] = f32ToF16(f32[i])
                return { width: w, height: h, format: 'rgba16f', bytes: new Uint8Array(u16.buffer) }
            }
            async function uploadRawRgba16f(b, texId, rawBytes, expectedW, expectedH) {
                if (rawBytes.byteLength !== expectedW * expectedH * 8) {
                    throw new Error(`${line} ${backend}: expected ${expectedW * expectedH * 8} rgba16f bytes, got ${rawBytes.byteLength}`)
                }
                b.createTexture(texId, {
                    width: expectedW,
                    height: expectedH,
                    format: 'rgba16f',
                    usage: ['render', 'sample', 'copySrc', 'copyDst'],
                })
                const tex = b.textures.get(texId)
                if (!tex) throw new Error(`${line} ${backend}: failed to create aligned surface texture ${texId}`)
                if (backend === 'webgpu') {
                    if (tex.gpuFormat !== 'rgba16float') {
                        throw new Error(`${line} webgpu: created texture ${texId} has format ${tex.gpuFormat}, expected rgba16float`)
                    }
                    b.device.queue.writeTexture(
                        { texture: tex.handle },
                        rawBytes,
                        { bytesPerRow: expectedW * 8, rowsPerImage: expectedH },
                        { width: expectedW, height: expectedH, depthOrArrayLayers: 1 },
                    )
                    await b.device.queue.onSubmittedWorkDone()
                } else {
                    const gl = b.gl
                    if (tex.glFormat?.internalFormat !== gl.RGBA16F) {
                        throw new Error(`${line} webgl2: created texture ${texId} is not RGBA16F (${tex.format})`)
                    }
                    const prevAlign = gl.getParameter(gl.UNPACK_ALIGNMENT)
                    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
                    gl.bindTexture(gl.TEXTURE_2D, tex.handle)
                    try {
                        const u16 = new Uint16Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength / 2)
                        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, expectedW, expectedH, gl.RGBA, gl.HALF_FLOAT, u16)
                    } finally {
                        gl.bindTexture(gl.TEXTURE_2D, null)
                        gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevAlign)
                    }
                    const err = gl.getError()
                    if (err !== gl.NO_ERROR) {
                        throw new Error(`${line} webgl2: gl.texSubImage2D failed with error 0x${err.toString(16)}`)
                    }
                }
                const rb = await readRawRgba16f(b, texId)
                const readbackSha256 = await sha256Hex(rb.bytes)
                return { width: rb.width, height: rb.height, format: rb.format, readbackSha256 }
            }
            window.__framingHost = {
                line,
                backend,
                width,
                height,
                baseUrl,
                surfacePrefix,
                lifecycle,
                getEffect, readRawRgbaTexture, writeRawRgbaTexture,
                sha256Hex,
                putCapture,
                inspectRgba16fRange,
                readRawRgba16f,
                uploadRawRgba16f,
                async createCaseRenderer(caseEffects) {
                    const canvas = document.createElement('canvas')
                    canvas.width = width
                    canvas.height = height
                    stage.replaceChildren(canvas)
                    const renderer = new CanvasRenderer({
                        canvas,
                        canvasContainer: stage,
                        width,
                        height,
                        basePath: engine.basePath,
                        ...(engine.bundlePath ? { useBundles: true, bundlePath: engine.bundlePath } : {}),
                        preferWebGPU: backend === 'webgpu',
                    })
                    await renderer.loadManifest()
                    const loaded = await renderer.loadEffects(caseEffects)
                    if (loaded.failed?.length) {
                        await lifecycle.disposeCaseRenderer(renderer, backend)
                        throw new Error(`${line} ${backend}: loadEffects failed for ${loaded.failed.map(item => item.effectId).join(', ')}`)
                    }
                    await Promise.resolve()
                    await Promise.resolve()
                    return renderer
                },
            }
        }, { baseUrl, engine, surfacePrefix, line, backend, width, height })
        return { page, errors, verify(effects) {
            assert.ok(requests.has(engine.core), line + ': missing engine')
            for (const id of effects) {
                const expected = isBundle ? engine.bundlePath + '/' + id + '.js' : engine.basePath + '/effects/' + id + '/definition.js'
                assert.ok(requests.has(expected), line + ': missing ' + id)
            }
        } }
    }

    async function captureReferenceSurfaces(page, dsl, caseEffects, surfaceInputs, renderTime, expectedFrame, tokenPrefix, refMeta) {
        return page.evaluate(async ({ dsl, caseEffects, surfaceInputs, renderTime, expectedFrame, tokenPrefix, refMeta }) => {
            const { line, backend, width, height, lifecycle, createCaseRenderer, readRawRgba16f, inspectRgba16fRange, putCapture } = window.__framingHost
            if (line !== 'bundle') throw new Error(`captureReferenceSurfaces requires bundle line, got ${line}`)
            return lifecycle.runIsolatedCase(() => createCaseRenderer(caseEffects), {
                dsl,
                backend,
                renderTime,
                expectedFrame,
                prepare(renderer) {
                    const b = renderer.pipeline.backend
                    if (b.getName().toLowerCase() !== backend) {
                        throw new Error(`${line}: requested ${backend}, got ${b.getName()}`)
                    }
                },
                async afterRender(renderer) {
                    const b = renderer.pipeline.backend
                    await b.device?.queue.onSubmittedWorkDone()
                    const passes = renderer.pipeline.graph.passes
                    const captured = []
                    for (let i = 0; i < surfaceInputs.length; i++) {
                        const spec = surfaceInputs[i]
                        const effectFunc = spec.effect.split('/').pop()
                        const expectedInput = `global_${spec.surface}`
                        const matched = passes.filter(p => p.effectFunc === effectFunc && p.inputs?.[spec.param] === expectedInput)
                        if (matched.length !== 1) {
                            throw new Error(`bundle ${backend}: expected 1 ${spec.effect} pass reading ${expectedInput} on ${spec.param}, found ${matched.length}`)
                        }
                        const surf = renderer.pipeline.surfaces?.get(spec.surface)
                        const resolvedId = renderer.pipeline.frameReadTextures?.get(spec.surface) ?? surf?.read
                        if (!resolvedId || !b.textures.has(resolvedId)) {
                            throw new Error(`bundle ${backend}: missing rendered surface ${spec.surface} (${resolvedId})`)
                        }
                        const raw = await readRawRgba16f(b, resolvedId)
                        if (raw.width !== width || raw.height !== height) {
                            throw new Error(`bundle ${backend}: captured ${spec.surface} dimensions ${raw.width}x${raw.height} != ${width}x${height}`)
                        }
                        const stats = inspectRgba16fRange(raw.bytes)
                        const token = `${tokenPrefix}_${i}`
                        const digest = await putCapture(token, raw.bytes)
                        captured.push({
                            token,
                            version: refMeta.version,
                            source: refMeta.source,
                            effect: spec.effect,
                            param: spec.param,
                            surface: spec.surface,
                            width: raw.width,
                            height: raw.height,
                            format: raw.format,
                            byteLength: raw.bytes.byteLength,
                            sha256: digest,
                            minValue: stats.minValue,
                            maxValue: stats.maxValue,
                            nonZeroTexels: stats.nonZeroTexels,
                        })
                    }
                    return captured
                },
            })
        }, { dsl, caseEffects, surfaceInputs, renderTime, expectedFrame, tokenPrefix, refMeta })
    }

    async function renderCaseMasks(page, dsl, caseEffects, renderTime, expectedFrame, { alignedSurfaces = [], captureParticleAudit = false, captureParticles = false, particleInputs = null } = {}) {
        return page.evaluate(async ({ dsl, caseEffects, renderTime, expectedFrame, alignedSurfaces, captureParticleAudit, captureParticles, particleInputs }) => {
            const { line, backend, baseUrl, surfacePrefix, lifecycle, getEffect, readRawRgbaTexture, writeRawRgbaTexture, createCaseRenderer, sha256Hex, uploadRawRgba16f } = window.__framingHost
            let targetSteps = null
            const surfaceBindings = []
            const boundPasses = []
            return lifecycle.runIsolatedCase(() => createCaseRenderer(caseEffects), {
                dsl,
                backend,
                renderTime,
                expectedFrame,
                async prepare(renderer) {
                    const b = renderer.pipeline.backend
                    if (b.getName().toLowerCase() !== backend) {
                        throw new Error(`${line}: requested ${backend}, got ${b.getName()}`)
                    }
                    const passes = renderer.pipeline.graph.passes
                    targetSteps = new Map()
                    for (const p of passes) {
                        if (['renderLandscape3d', 'pointsRender', 'pointsBillboardRender'].includes(p.effectFunc)) {
                            if (!targetSteps.has(p.stepIndex)) targetSteps.set(p.stepIndex, { func: p.effectFunc, passes: [] })
                            targetSteps.get(p.stepIndex).passes.push({ program: p.program, inputs: p.inputs, outputs: p.outputs })
                        }
                    }
                    for (let i = 0; i < alignedSurfaces.length; i++) {
                        const spec = alignedSurfaces[i]
                        const effectFunc = spec.effect.split('/').pop()
                        const expectedInput = `global_${spec.surface}`
                        const matched = passes.filter(p => p.effectFunc === effectFunc && p.inputs?.[spec.param] === expectedInput)
                        if (matched.length !== 1) {
                            throw new Error(`${line} ${backend}: expected 1 ${spec.effect} pass reading ${expectedInput} on ${spec.param}, found ${matched.length}`)
                        }
                        const resp = await fetch(`${baseUrl}${surfacePrefix}${encodeURIComponent(spec.token)}`)
                        if (!resp.ok) {
                            throw new Error(`${line} ${backend}: aligned surface GET ${spec.token} failed (${resp.status})`)
                        }
                        const rawBytes = new Uint8Array(await resp.arrayBuffer())
                        const uploadedSha256 = await sha256Hex(rawBytes)
                        if (uploadedSha256 !== spec.sha256) {
                            throw new Error(`${line} ${backend}: aligned surface uploadedSha256 mismatch (${uploadedSha256} != ${spec.sha256})`)
                        }
                        const texId = `__framing_surface_input_${i}`
                        const rb = await uploadRawRgba16f(b, texId, rawBytes, spec.width, spec.height)
                        if (rb.readbackSha256 !== spec.sha256) {
                            throw new Error(`${line} ${backend}: aligned surface readbackSha256 mismatch (${rb.readbackSha256} != ${spec.sha256})`)
                        }
                        matched[0].inputs[spec.param] = texId
                        boundPasses.push({ pass: matched[0], param: spec.param, texId })
                        surfaceBindings.push({
                            effect: spec.effect,
                            param: spec.param,
                            surface: spec.surface,
                            width: rb.width,
                            height: rb.height,
                            format: rb.format,
                            uploadedSha256,
                            readbackSha256: rb.readbackSha256,
                        })
                    }
                    const overrides = {}
                    for (const [stepIndex, info] of targetSteps) {
                        if (info.func === 'renderLandscape3d') overrides[`step_${stepIndex}`] = { bgAlpha: 0 }
                    }
                    if (particleInputs) {
                        const targets = [...targetSteps]
                        if (targets.length !== particleInputs.length) throw new Error('Particle input count mismatch')
                        for (const [index, [step, info]] of targets.entries()) {
                            const input = particleInputs[index]
                            if (info.func === 'renderLandscape3d' && input === null) continue
                            if (input?.renderer !== info.func) throw new Error('Particle input renderer mismatch')
                            const { token, width, height, sha256 } = input
                            const response = await fetch(baseUrl + surfacePrefix + encodeURIComponent(token))
                            if (!response.ok) throw new Error('Particle input GET failed for ' + token)
                            const xyz = new Float32Array(await response.arrayBuffer())
                            if (xyz.length !== width * height * 4 || await sha256Hex(xyz) !== sha256) {
                                throw new Error('Particle input digest mismatch for ' + token)
                            }
                            // Keep the captured positions and live flags. An opaque white
                            // marker makes the mask independent of the particle palette.
                            const textures = { xyzTex: xyz, rgbaTex: new Float32Array(xyz.length).fill(1) }
                            for (const [param, data] of Object.entries(textures)) {
                                const readers = info.passes.filter(pass => pass.inputs?.[param])
                                if (!readers.length) throw new Error(info.func + ' has no reader for ' + param)
                                const texId = '__framing_' + param + '_' + step
                                b.createTexture(texId, { width, height, format: 'rgba32f', filter: 'nearest' })
                                await writeRawRgbaTexture(b, texId, data)
                                const readback = await readRawRgbaTexture(b, texId)
                                if (readback.width !== width || readback.height !== height ||
                                    await sha256Hex(readback.data) !== (param === 'xyzTex' ? sha256 : await sha256Hex(data))) {
                                    throw new Error('Particle readback mismatch for ' + texId)
                                }
                                for (const pass of readers) {
                                    pass.inputs[param] = texId
                                    boundPasses.push({ pass, param, texId })
                                }
                            }
                            // Preserve view mode, camera, rotation, translation and zoom.
                            overrides[`step_${step}`] = info.func === 'pointsRender' ? { density: 100 } : {
                                density: 100, shapeMode: 3, pointSize: 2, rotationVar: 0, sizeVariation: 0,
                                aperture: 0, sizeDistance: 0, brightnessDistance: 0, depositOpacity: 100,
                            }
                        }
                    }
                    if (Object.keys(overrides).length) renderer.applyStepParameterValues(overrides)
                },
                async afterRender(renderer) {
                    const b = renderer.pipeline.backend
                    await b.device?.queue.onSubmittedWorkDone()
                    for (const bp of boundPasses) {
                        if (bp.pass.inputs?.[bp.param] !== bp.texId || !b.textures.has(bp.texId)) {
                            throw new Error(`${line} ${backend}: aligned surface binding ${bp.texId} did not remain attached on ${bp.param}`)
                        }
                    }
                    const steps = []
                    for (const [, info] of targetSteps) {
                        const lastPass = info.passes[info.passes.length - 1]
                        const texId = info.func === 'renderLandscape3d'
                            ? (lastPass.outputs?.color || lastPass.outputs?.fragColor)
                            : (info.passes.find(p => p.program === 'blend' || p.program?.endsWith('_blend')) || lastPass).inputs?.trailTex
                        let resolvedId = texId
                        if (texId && !b.textures.has(texId)) {
                            const surfName = texId.startsWith('global_') ? texId.slice(7) : texId
                            const surf = renderer.pipeline.surfaces?.get(surfName)
                            resolvedId = renderer.pipeline.frameReadTextures?.get(surfName) ?? surf?.read ?? texId
                        }
                        if (!resolvedId || !b.textures.has(resolvedId)) {
                            throw new Error(`${line} ${backend}: missing coverage texture ${texId} -> ${resolvedId} for ${info.func}`)
                        }
                        const px = await b.readPixels(resolvedId)
                        const w = px.width
                        const h = px.height
                        const data = px.data
                        const bits = new Uint8Array(((w * h) + 7) >> 3)
                        let lit = 0
                        for (let y = 0; y < h; y++) {
                            const rowOff = y * w * 4
                            const dstRow = y * w
                            if (info.func === 'renderLandscape3d') {
                                for (let x = 0; x < w; x++) {
                                    if (data[rowOff + x * 4 + 3] > 0) {
                                        const idx = dstRow + x
                                        bits[idx >> 3] |= (1 << (idx & 7))
                                        lit++
                                    }
                                }
                            } else {
                                for (let x = 0; x < w; x++) {
                                    const o = rowOff + x * 4
                                    if (data[o] > 0 || data[o + 1] > 0 || data[o + 2] > 0 || data[o + 3] > 0) {
                                        const idx = dstRow + x
                                        bits[idx >> 3] |= (1 << (idx & 7))
                                        lit++
                                    }
                                }
                            }
                        }
                        let bin = ''
                        for (let i = 0; i < bits.length; i += 0x8000) {
                            bin += String.fromCharCode(...bits.subarray(i, i + 0x8000))
                        }
                        steps.push({ renderer: info.func, lit, b64: btoa(bin) })
                    }
                    let particleSnapshot = null
                    if (captureParticleAudit) {
                        const graph = renderer.pipeline.graph
                        const cloneDim = d => (d && typeof d === 'object' ? { param: d.param ?? null, default: d.default ?? null } : d ?? null)
                        const cloneDefTextures = texMap => {
                            const out = {}
                            for (const [tk, ts] of Object.entries(texMap || {})) {
                                if (ts && typeof ts === 'object') {
                                    out[tk] = { width: cloneDim(ts.width), height: cloneDim(ts.height) }
                                }
                            }
                            return out
                        }
                        const activeDefs = {}
                        if (graph.effectRegistry instanceof Map && graph.effectRegistry.size > 0) {
                            for (const [k, def] of graph.effectRegistry.entries()) {
                                if (def && typeof def === 'object') {
                                    activeDefs[k] = { func: def.func || null, textures: cloneDefTextures(def.textures) }
                                }
                            }
                        } else {
                            if (renderer._loadedEffects instanceof Map) {
                                for (const [k, entry] of renderer._loadedEffects.entries()) {
                                    const def = entry?.instance || entry
                                    if (def && typeof def === 'object' && !activeDefs[k]) {
                                        activeDefs[k] = { func: def.func || null, textures: cloneDefTextures(def.textures) }
                                    }
                                }
                            }
                            if (typeof getEffect === 'function') {
                                for (const p of graph.passes || []) {
                                    const key = p.effectKey || p.effectFunc
                                    if (key && !activeDefs[key]) {
                                        const def = getEffect(key) || (p.effectFunc ? getEffect(p.effectFunc) : null)
                                        if (def && typeof def === 'object') {
                                            activeDefs[key] = { func: def.func || null, textures: cloneDefTextures(def.textures) }
                                        }
                                    }
                                }
                            }
                        }
                        const texEntries = graph.textures instanceof Map ? [...graph.textures.entries()] : Object.entries(graph.textures || {})
                        const textures = {}
                        for (const [k, ts] of texEntries) {
                            textures[k] = ts && typeof ts === 'object' ? { width: cloneDim(ts.width), height: cloneDim(ts.height) } : null
                        }
                        const backendTextures = {}
                        for (const [k, t] of b.textures.entries()) {
                            backendTextures[k] = { width: t?.width ?? null, height: t?.height ?? null }
                        }
                        const surfaces = {}
                        if (renderer.pipeline.surfaces instanceof Map) {
                            for (const [k, s] of renderer.pipeline.surfaces.entries()) {
                                surfaces[k] = { read: s?.read ?? null }
                            }
                        }
                        const frameReadTextures = renderer.pipeline.frameReadTextures instanceof Map
                            ? Object.fromEntries(renderer.pipeline.frameReadTextures.entries())
                            : {}
                        const clonePrimitiveUniforms = u => {
                            const out = {}
                            for (const [k, v] of Object.entries(u || {})) {
                                if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' || v === null) {
                                    out[k] = v
                                } else if (v && typeof v === 'object' && typeof v.fn === 'function') {
                                    out[k] = '__function__'
                                }
                            }
                            return out
                        }
                        const cloneStringMap = m => {
                            const out = {}
                            for (const [k, v] of Object.entries(m || {})) {
                                if (typeof v === 'string') out[k] = v
                            }
                            return out
                        }
                        particleSnapshot = {
                            passes: (graph.passes || []).map(p => ({
                                id: p.id,
                                nodeId: p.nodeId,
                                stateId: p.stateId || null,
                                effectKey: p.effectKey || null,
                                effectFunc: p.effectFunc || null,
                                inheritsStateSize: p.inheritsStateSize === true,
                                uniforms: clonePrimitiveUniforms(p.uniforms),
                                inputs: cloneStringMap(p.inputs),
                                outputs: cloneStringMap(p.outputs),
                            })),
                            textures,
                            backendTextures,
                            surfaces,
                            frameReadTextures,
                            activeDefs,
                        }
                    }
                    const captures = []
                    if (captureParticles) {
                        for (const info of targetSteps.values()) {
                            if (info.func === 'renderLandscape3d') {
                                captures.push(null)
                                continue
                            }
                            const source = info.passes.find(pass => pass.inputs?.xyzTex)?.inputs.xyzTex
                            if (!source) throw new Error(info.func + ' has no particle positions')
                            const name = source.replace(/^global_/, '')
                            const id = b.textures.has(source) ? source :
                                renderer.pipeline.frameReadTextures?.get(name) ?? renderer.pipeline.surfaces.get(name)?.read
                            const { data, width, height } = await readRawRgbaTexture(b, id)
                            if (!(data instanceof Float32Array) || !data.every(Number.isFinite)) {
                                throw new Error('Invalid captured particle positions for ' + source)
                            }
                            const token = 'particles_' + captures.length
                            const sha256 = await window.__framingHost.putCapture(token, new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
                            captures.push({ renderer: info.func, token, width, height, sha256 })
                        }
                    }
                    return { steps, surfaceBindings, particleSnapshot, captures }
                },
            })
        }, { dsl, caseEffects, renderTime, expectedFrame, alignedSurfaces, captureParticleAudit, captureParticles, particleInputs })
    }

    async function verifySurfaceAlignmentMutations(p2Page, entry, s1Steps, alignedSurfaces, key) {
        const minIou = fixture.check.coverageIntersectionOverUnion
        // 1. Input digest mismatch must fail closed.
        const corrupted = alignedSurfaces.map((s, idx) => idx === 0
            ? { ...s, sha256: (s.sha256[0] === '0' ? '1' : '0') + s.sha256.slice(1) }
            : s)
        await assert.rejects(
            () => renderCaseMasks(p2Page, entry.sourceDsl, entry.effects, fixture.check.time, fixture.check.frame, { alignedSurfaces: corrupted }),
            /uploadedSha256 mismatch|sha256 mismatch/i,
            `${entry.id} (${key}): corrupted aligned surface digest must fail closed`,
        )

        // 2. Deliberate source-only camera mutation must still fail coverage (IoU < 0.98).
        const camMutatedDsl = entry.sourceDsl.replace(/\bfov:\s*21\b/, 'fov: 45')
        assert.notEqual(camMutatedDsl, entry.sourceDsl, `${entry.id} (${key}): camera mutation must alter 2.x DSL`)
        const camRes = await renderCaseMasks(p2Page, camMutatedDsl, entry.effects, fixture.check.time, fixture.check.frame, { alignedSurfaces })
        const camIou = maskIoU(s1Steps[0].b64, camRes.steps[0].b64).iou
        assert.ok(camIou < minIou, `${entry.id} (${key}): 2.x camera mutation unexpectedly passed coverage (IoU=${camIou.toFixed(6)})`)

        // 3. Deliberate source-only height/position mutation must still fail coverage (IoU < 0.98).
        const heightMutatedDsl = entry.sourceDsl.replace(/\bheightScale:\s*100\b/, 'heightScale: 20')
        assert.notEqual(heightMutatedDsl, entry.sourceDsl, `${entry.id} (${key}): heightScale mutation must alter 2.x DSL`)
        const heightRes = await renderCaseMasks(p2Page, heightMutatedDsl, entry.effects, fixture.check.time, fixture.check.frame, { alignedSurfaces })
        const heightIou = maskIoU(s1Steps[0].b64, heightRes.steps[0].b64).iou
        assert.ok(heightIou < minIou, `${entry.id} (${key}): 2.x heightScale mutation unexpectedly passed coverage (IoU=${heightIou.toFixed(6)})`)

        const receipt = {
            id: entry.id,
            key,
            inputMismatchRejected: true,
            cameraMutationIou: +camIou.toFixed(6),
            heightMutationIou: +heightIou.toFixed(6),
        }
        surfaceMutationReceipts.push(receipt)
        console.log(`MUTATION-CHECK ${entry.id} (${key}): inputMismatchRejected=true, cameraMutationIoU=${receipt.cameraMutationIou}, heightMutationIoU=${receipt.heightMutationIou}`)
    }

    function checkParticleCoverage(entry, reference, current, key) {
        for (const [i, plan] of entry.coverage.entries()) {
            if (plan.renderer === 'renderLandscape3d') continue
            const label = `${entry.id} (${key}) ${plan.renderer} step ${i}`
            assert.equal(reference[i]?.renderer, plan.renderer, label)
            assert.equal(current[i]?.renderer, plan.renderer, label)
            if (entry.zeroDensity[i]) {
                assert.equal(reference[i].lit, 0, label + ' bundle drew at zero density')
                assert.equal(current[i].lit, 0, label + ' source drew at zero density')
            } else {
                assert.ok(reference[i].lit > 0 && current[i].lit > 0, label + ' has empty native coverage')
            }
        }
    }

    async function renderMarkers(page, dsl, entry, particleInputs, alignedSurfaces = []) {
        return renderCaseMasks(page, dsl, entry.effects, fixture.check.time, fixture.check.frame,
            { alignedSurfaces, particleInputs })
    }

    async function verifyParticleMutations(page, entry, reference, particleInputs, key) {
        const draw = (dsl, inputs) => renderCaseMasks(page, dsl, entry.effects,
            fixture.check.time, fixture.check.frame, { particleInputs: inputs })
        const corrupted = particleInputs.map(input => ({ ...input, sha256: '0'.repeat(64) }))
        await assert.rejects(() => draw(entry.sourceDsl, corrupted), /Particle input digest mismatch/)
        const mutations = {
            camera: entry.sourceDsl.replace(/\bfov:\s*\d+/, 'fov: 42'),
            translation: entry.sourceDsl.replace('translation: vec3(0,', 'translation: vec3(0.5,'),
        }
        for (const [field, dsl] of Object.entries(mutations)) {
            assert.notEqual(dsl, entry.sourceDsl, field + ' mutation must change the migrated program')
            const changed = await draw(dsl, particleInputs)
            const { iou } = maskIoU(reference[0].b64, changed.steps[0].b64)
            assert.ok(iou < fixture.check.coverageIntersectionOverUnion, field + ' mutation passed for ' + entry.id)
            particleMutations.push({ id: entry.id, key, renderer: reference[0].renderer, field, iou })
        }
    }

    const renderResults = new Map(cases.map(entry => [entry.id, {}]))
    const authoredResults = new Map(authoredFixtureCases.map(entry => [entry.ids[0].id, {}]))
    const summaries = []
    for (const backend of fixture.check.backends) {
        for (const [width, height] of fixture.check.resolutions) {
            const key = `${backend}:${width}x${height}`
            let nonEmptyCompared = 0
            let exemptCase1 = 0
            let emptyExpected = 0
            let minNonExemptIou = 1
            let authoredCasesCompared = 0
            let authoredNonEmptyCompared = 0
            let authoredMinIou = 1
            for (let offset = 0; offset < cases.length; offset += CASES_PER_PAGE) {
                const chunk = cases.slice(offset, offset + CASES_PER_PAGE)
                const p1 = await openLinePage('bundle', backend, width, height)
                const p2 = await openLinePage('source', backend, width, height)
                try {
                    for (const entry of chunk) {
                        let alignedSurfaces = []
                        try {
                            if (entry.surfaceInputs.length > 0) {
                                const tokenPrefix = `${backend}_${width}x${height}_${entry.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
                                alignedSurfaces = await captureReferenceSurfaces(
                                    p1.page,
                                    entry.bundleDsl,
                                    entry.effects,
                                    entry.surfaceInputs,
                                    fixture.check.time,
                                    fixture.check.frame,
                                    tokenPrefix,
                                    { version: ref.version, source: ref.source },
                                )
                            }
                            // Native passes exercise the authored density and optics before
                            // the projection comparison isolates each renderer from motion.
                            const hasParticles = entry.coverage.some(plan => plan.renderer !== 'renderLandscape3d')
                            const native1 = await renderCaseMasks(p1.page, entry.bundleDsl, entry.effects, fixture.check.time, fixture.check.frame, { alignedSurfaces, captureParticles: hasParticles })
                            const native2 = await renderCaseMasks(p2.page, entry.sourceDsl, entry.effects, fixture.check.time, fixture.check.frame, { alignedSurfaces })
                            let r1 = native1
                            let r2 = native2
                            if (hasParticles) {
                                checkParticleCoverage(entry, native1.steps, native2.steps, key)
                                const particleInputs = native1.captures
                                r1 = await renderMarkers(p1.page, entry.bundleDsl, entry, particleInputs, alignedSurfaces)
                                r2 = await renderMarkers(p2.page, entry.sourceDsl, entry, particleInputs, alignedSurfaces)
                                const plan = entry.coverage[0]
                                if (width === height && entry.coverage.length === 1 && plan.mode === 'perspective' &&
                                    entry.sourceDsl.includes('.heightGrid(') && !alignedSurfaces.length &&
                                    !particleMutations.some(m => m.key === key && m.renderer === plan.renderer)) {
                                    await verifyParticleMutations(p2.page, entry, r1.steps, particleInputs, key)
                                }
                            }
                            const s1 = r1.steps
                            const s2 = r2.steps
                            if (alignedSurfaces.length > 0) {
                                assert.equal(r1.surfaceBindings.length, alignedSurfaces.length, `${entry.id} (${key}): bundle surface binding count mismatch`)
                                assert.equal(r2.surfaceBindings.length, alignedSurfaces.length, `${entry.id} (${key}): source surface binding count mismatch`)
                                for (let i = 0; i < alignedSurfaces.length; i++) {
                                    const cap = alignedSurfaces[i]
                                    const expected = {
                                        referenceVersion: ref.version,
                                        referenceGitHash: ref.source,
                                        effect: cap.effect,
                                        param: cap.param,
                                        surface: cap.surface,
                                        width,
                                        height,
                                    }
                                    assert.deepEqual(
                                        validateSurfaceCaptureAndBinding(cap, r1.surfaceBindings[i], expected),
                                        [],
                                        `${entry.id} (${key}) bundle aligned surface validation failed`,
                                    )
                                    assert.deepEqual(
                                        validateSurfaceCaptureAndBinding(cap, r2.surfaceBindings[i], expected),
                                        [],
                                        `${entry.id} (${key}) source aligned surface validation failed`,
                                    )
                                    const receipt = {
                                        id: entry.id,
                                        key,
                                        version: cap.version,
                                        source: cap.source,
                                        effect: cap.effect,
                                        param: cap.param,
                                        surface: cap.surface,
                                        width: cap.width,
                                        height: cap.height,
                                        format: cap.format,
                                        byteLength: cap.byteLength,
                                        sha256: cap.sha256,
                                        leg1ReadbackSha256: r1.surfaceBindings[i].readbackSha256,
                                        leg2ReadbackSha256: r2.surfaceBindings[i].readbackSha256,
                                        minValue: +cap.minValue.toFixed(6),
                                        maxValue: +cap.maxValue.toFixed(6),
                                        nonZeroTexels: cap.nonZeroTexels,
                                    }
                                    surfaceAlignmentReceipts.push(receipt)
                                    console.log(`SURFACE-ALIGN ${entry.id} (${key}): ${cap.effect}.${cap.param}<-${cap.surface} ${cap.width}x${cap.height} ${cap.format} bytes=${cap.byteLength} sha256=${cap.sha256} (bundle=source exact, range=[${receipt.minValue},${receipt.maxValue}], nz=${cap.nonZeroTexels})`)
                                }
                                if (width === 1024 && height === 1024) {
                                    await verifySurfaceAlignmentMutations(p2.page, entry, s1, alignedSurfaces, key)
                                }
                            }
                            assert.equal(s1.length, s2.length, `${entry.id} (${key}): bundle/source step count mismatch (${s1.length} vs ${s2.length})`)
                            const stepRows = []
                            for (let i = 0; i < s1.length; i++) {
                                assert.equal(s1[i].renderer, s2[i].renderer, `${entry.id} (${key}) step ${i}: renderer mismatch`)
                                const { inter, uni, iou } = maskIoU(s1[i].b64, s2[i].b64)
                                const plan = entry.coverage[i]
                                const row = { renderer: s1[i].renderer, lit1: s1[i].lit, lit2: s2[i].lit, inter, uni, iou }
                                if (plan.renderer !== 'renderLandscape3d') {
                                    assert.ok(row.lit1 && row.lit2, entry.id + ' has empty marker coverage')
                                    row.input = native1.captures[i]
                                    row.native = { lit1: native1.steps[i].lit, lit2: native2.steps[i].lit, zeroDensity: entry.zeroDensity[i] }
                                }
                                stepRows.push(row)
                                const isExempt = width !== height && plan?.mode === 'ortho' &&
                                    plan.renderer !== 'renderLandscape3d' && entry.exempt.includes(1)
                                if (s1[i].lit === 0 && s2[i].lit === 0) emptyExpected++
                                else if (isExempt) exemptCase1++
                                else {
                                    nonEmptyCompared++
                                    if (iou < minNonExemptIou) minNonExemptIou = iou
                                }
                            }
                            renderResults.get(entry.id)[key] = stepRows

                            if (entry.authoredDsl) {
                                const needsMarkers = entry.zeroDensity.some(Boolean)
                                const runAuthored = page => renderCaseMasks(page, entry.authoredDsl, entry.effects,
                                    fixture.check.time, fixture.check.frame, {
                                        captureParticleAudit: true,
                                        captureParticles: needsMarkers && page === p1.page,
                                    })
                                const r1Authored = await runAuthored(p1.page)
                                const r2Authored = await runAuthored(p2.page)
                                const refAudit = auditInheritedParticleStateSize({
                                    ...r1Authored.particleSnapshot,
                                    expectedEmitters: entry.expectedEmitters,
                                    requireInheritsFlag: true,
                                })
                                assert.equal(
                                    refAudit.ok,
                                    true,
                                    `${entry.id} (${key}) [bundle stateSize audit]: ${refAudit.problems.join('; ')}`,
                                )
                                const candAudit = auditInheritedParticleStateSize({
                                    ...r2Authored.particleSnapshot,
                                    expectedEmitters: entry.expectedEmitters,
                                    requireInheritsFlag: true,
                                })
                                assert.equal(
                                    candAudit.ok,
                                    true,
                                    `${entry.id} (${key}) [source stateSize audit]: ${candAudit.problems.join('; ')}`,
                                )
                                const s1Authored = r1Authored.steps
                                const s2Authored = r2Authored.steps
                                assert.equal(
                                    s1Authored.length,
                                    s2Authored.length,
                                    `${entry.id} (${key}) [authored size]: step count mismatch (${s1Authored.length} vs ${s2Authored.length})`,
                                )
                                // Native zero-density steps must be empty. Measure their projection
                                // separately with positions captured at the authored allocation.
                                checkParticleCoverage(entry, s1Authored, s2Authored, key)
                                const markers = []
                                if (needsMarkers) {
                                    for (const page of [p1.page, p2.page]) {
                                        markers.push(await renderMarkers(page, entry.authoredDsl, entry, r1Authored.captures))
                                    }
                                }
                                const authoredRows = []
                                for (let i = 0; i < s1Authored.length; i++) {
                                    assert.equal(
                                        s1Authored[i].renderer,
                                        s2Authored[i].renderer,
                                        `${entry.id} (${key}) [authored size] step ${i}: renderer mismatch`,
                                    )
                                    const a = entry.zeroDensity[i] ? markers[0].steps[i] : s1Authored[i]
                                    const b = entry.zeroDensity[i] ? markers[1].steps[i] : s2Authored[i]
                                    const { inter, uni, iou } = maskIoU(a.b64, b.b64)
                                    const row = { renderer: a.renderer, lit1: a.lit, lit2: b.lit, inter, uni, iou }
                                    if (entry.zeroDensity[i]) {
                                        assert.equal(a.renderer, b.renderer)
                                        assert.ok(a.lit && b.lit, entry.id + ' has empty authored marker coverage')
                                        row.input = r1Authored.captures[i]
                                        row.native = { lit1: s1Authored[i].lit, lit2: s2Authored[i].lit, zeroDensity: true }
                                    }
                                    authoredRows.push(row)
                                    if (a.lit > 0 || b.lit > 0) {
                                        authoredNonEmptyCompared++
                                        if (iou < authoredMinIou) authoredMinIou = iou
                                    }
                                }
                                authoredResults.get(entry.id)[key] = authoredRows
                                authoredCasesCompared++
                            }
                        } finally {
                            alignedSurfaceBlobs.clear()
                        }
                    }
                    assert.deepEqual(p1.errors, [], `${key} bundle browser errors (cases ${offset}-${offset + chunk.length - 1})`)
                    assert.deepEqual(p2.errors, [], `${key} source browser errors (cases ${offset}-${offset + chunk.length - 1})`)
                    for (const entry of chunk) {
                        p1.verify(entry.effects)
                        p2.verify(entry.effects)
                    }
                } finally {
                    await p1.page.close()
                    await p2.page.close()
                }
            }
            const summary = {
                key,
                cases: cases.length,
                nonEmptyCompared,
                exemptCase1,
                emptyExpected,
                minNonExemptIou: +minNonExemptIou.toFixed(6),
                authoredCases: authoredCasesCompared,
                authoredNonEmptyCompared,
                authoredMinIou: +authoredMinIou.toFixed(6),
            }
            summaries.push(summary)
            console.log(`PASS ${key}: cases=${summary.cases}, compared=${summary.nonEmptyCompared}, exemptCase1=${summary.exemptCase1}, empty=${summary.emptyExpected}, minIoU=${summary.minNonExemptIou}, authoredCases=${summary.authoredCases}, authoredCompared=${summary.authoredNonEmptyCompared}, authoredMinIoU=${summary.authoredMinIou}`)
        }
    }

    for (const backend of fixture.check.backends) {
        for (const renderer of ['pointsRender', 'pointsBillboardRender']) {
            const controls = particleMutations.filter(m => m.key.startsWith(backend + ':') && m.renderer === renderer)
            assert.deepEqual(controls.map(m => m.field), ['camera', 'translation'], backend + ' missing controls for ' + renderer)
        }
    }
    const waves = readW25Waves(root)
    const expectedFramingFailures = Array.isArray(waves.expectedFailures?.framing) ? waves.expectedFailures.framing : []
    const problems = renderProblems(fixture.cases, renderResults, fixture.check, expectedFramingFailures)
    const authoredProblems = renderProblems(
        authoredFixtureCases.map(entry => ({ ...entry, exempt: [] })),
        authoredResults,
        fixture.check,
    )
    if (process.env.FRAMING_CORPUS_REPORT) {
        fs.writeFileSync(process.env.FRAMING_CORPUS_REPORT, JSON.stringify({
            reference: ref,
            check: fixture.check,
            proofCases: proofResults.size,
            proofPoints: [...proofResults.values()].reduce((sum, n) => sum + n, 0),
            surfaceAlignments: surfaceAlignmentReceipts,
            surfaceMutations: surfaceMutationReceipts,
            particleMutations,
            summaries,
            problems,
            authoredProblems,
            results: Object.fromEntries(renderResults),
            authoredResults: Object.fromEntries(authoredResults),
        }, null, 2) + '\n')
    }
    assert.deepEqual(problems, [], `check (b) rendered coverage check failed:\n${problems.join('\n')}`)
    assert.deepEqual(authoredProblems, [], `check (c) authored state size coverage check failed:\n${authoredProblems.join('\n')}`)
    console.log(`All ${cases.length} framing corpus cases (${authoredFixtureCases.length} also verified at authored sizes) passed checks (a), (b), and (c) across ${summaries.length} backend/resolution pairs.`)
} finally {
    try { await browser?.close() } finally {
        if (releaseServer) releaseServer()
    }
}
