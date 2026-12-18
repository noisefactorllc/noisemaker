// The framing corpus rendered check:
//
// For every program listed in shaders/tests/fixtures/camera/framing-corpus.json,
// on both WebGL2 and WebGPU, at 1024x1024 and 1920x1080:
//   (a) the analytic projection check keeps fixed points within 0.5 px and
//       matches each program's recorded proof plan;
//   (b) rendering the 1.x program with the pinned 1.5.0 release from
//       shaders.noisedeck.app (verified against its recorded SHA256SUMS and core
//       digest) — with declared `referenceInputs` aligning non-camera discrete
//       integer parameters on the 1.x side only, and declared `stateSizeInputs`
//       aligning `pointsEmit(stateSize: ...)` to `x256` on both 1.x and 2.x
//       where 1.5.0 otherwise runs split-brain (256x256 textures with uniform
//       `stateSize = N`) so check (b) measures camera framing on identical
//       scenes — and rendering the migrated 2.x program must cover the same
//       3D pixels per renderer call with IoU >= 0.98. For particles, check
//       native coverage and zero density separately, then project the same
//       captured positions with neutral markers on both renderers;
//   (c) for every case carrying `stateSizeInputs`, also rendering the original
//       written `stateSize` program on pinned 1.5.0 (with matching explicit
//       downstream `stateSize` supplied ONLY on the isolated 1.5.0 reference
//       so 1.5.0 renders at the authored emitter size instead of split-brain
//       256x256) and unmodified under the `shaders 1` edition on the 2.x
//       runtime (using the same verified pinned 1.5.0 delivery via
//       `legacyShadersProvider`) matches 1.5.0 coverage with IoU >= 0.98 and
//       passes independent expected-membership GPU dimension and inheritance
//       audits across all backends and resolutions.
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
// frameIndex/SimulationClock/ProgramCamera state nor 1.5.0 GL program handles
// can survive across cases. Section 8.4 exemptions (case 1: orthographic
// particles on non-square outputs) are enforced strictly by case number and
// resolution.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readDefinitionJson } from '../../scripts/lib/portable-catalog.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import {
    applyLegacy1xReferenceStateSize,
    auditInheritedParticleStateSize,
    validateLegacy1xReferenceStateSize,
} from '../../scripts/lib/legacy-statesize-ref.mjs'
import { readW25Waves } from '../../scripts/lib/w25-waves.mjs'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { migrate } from '../src/lang/migration.js'
import {
    FIXTURE,
    addShaders1Pragma,
    applyReferenceInputs,
    applyStateSizeInputs,
    applySubstitutedParamAliases,
    applySubstitutedReferenceInputs,
    effectInterfacesMatch,
    isCameraOrRendererEffect,
    migratedLineOffset,
    proofProblems,
    referenceInputProblems,
    renderProblems,
    resolveAwaitingSubstitutions,
    stateSizeInputProblems,
    substitutedParamAliases,
    surfaceInputProblems,
    validateSurfaceCaptureAndBinding,
    w25SubstitutionCandidates,
} from '../scripts/framing-corpus.mjs'
import { OUTPUTS, TOLERANCE_PX, proveProgram, readProgram } from './camera-migration-projection.mjs'
import { CASES_PER_PAGE } from './framing-corpus-lifecycle.mjs'
import { fetchDeliveryReference } from './portable-delivery-reference.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const fixture = JSON.parse(fs.readFileSync(path.join(root, FIXTURE), 'utf8'))
const baseline = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/catalog-baseline.json'), 'utf8'))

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

// Fetch and verify the pinned 1.x reference delivery once into a fresh temp directory.
const refDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-framing-ref-'))
let browser
let releaseServer
try {
    const ref = await fetchDeliveryReference(refDir, {
        expectedIds: baseline.referenceEffectIds,
        version: fixture.reference.version,
        source: fixture.reference.gitHash,
    })
    assert.equal(ref.manifestSha256, fixture.reference.sha256sums, '1.x SHA256SUMS digest differs from pinned fixture')
    const coreEntry = ref.files.find(file => file.path === fixture.reference.core)
    assert.ok(coreEntry, `1.x delivery lacks ${fixture.reference.core}`)
    assert.equal(coreEntry.sha256, fixture.reference.coreSha256, '1.x core bundle digest differs from pinned fixture')

    // An effect that 2.x moved to another namespace has a different ID on each
    // line, so each line loads the IDs that its own manifest gives for the
    // functions a case calls.
    const funcIndex = manifest => {
        const byFunc = new Map()
        for (const [id, meta] of Object.entries(manifest)) {
            const fn = meta.func || id.split('/')[1]
            if (!byFunc.has(fn)) byFunc.set(fn, [])
            byFunc.get(fn).push(id)
        }
        return byFunc
    }
    const manifest1x = JSON.parse(fs.readFileSync(path.join(refDir, 'shaders/effects/manifest.json'), 'utf8'))
    const byFunc1x = funcIndex(manifest1x)
    const byFunc2x = funcIndex(JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects/manifest.json'), 'utf8')))

    // On the 2.x leg, non-camera upstream effects listed in W25 waves.json
    // `awaiting` or `waves` whose interface still matches 1.5.0's are supplied
    // from the pinned 1.5.0 reference so check (b) measures 2.x camera and
    // renderer framing on identical upstream scenes even after a boundary
    // empties `awaiting`. 2.x core, the camera, and every renderer always stay
    // live.
    const waves = readW25Waves(root)
    assert.ok(waves && Array.isArray(waves.awaiting), 'W25 waves fixture must provide an awaiting list')
    assert.ok(waves.waves && typeof waves.waves === 'object', 'W25 waves fixture must provide wave lists')
    const substitutionCandidates = w25SubstitutionCandidates(waves)
    const cameraEffects = new Set(waves.scopeSets?.camera || [])
    const awaitingDefinitions = new Map()
    for (const effectId of substitutionCandidates) {
        if (isCameraOrRendererEffect(effectId, cameraEffects)) continue
        if (!manifest1x[effectId]) continue
        const [ns, name] = effectId.split('/')
        const bundlePath = path.join(refDir, 'effects', ns, `${name}.js`)
        const liveEffectDir = path.join(root, 'shaders/effects', effectId)
        if (!fs.existsSync(bundlePath) || !fs.existsSync(liveEffectDir)) continue
        const mod = await import(pathToFileURL(bundlePath).href)
        const exported = mod.default
        if (!exported) continue
        const def1x = typeof exported === 'function' ? new exported() : exported
        const { definition: def2x, diagnostics } = readDefinitionJson(liveEffectDir, { catalog: true })
        if (diagnostics.length === 0) {
            awaitingDefinitions.set(effectId, { name, def1x, def2x })
        }
    }

    const allowedSubstitutedIds = new Set()
    const cases = fixture.cases.map(entry => {
        const dsl1xRaw = fs.readFileSync(path.join(root, entry.file), 'utf8')
        const dsl1x = applyReferenceInputs(dsl1xRaw, entry.referenceInputs, fixture.check)
        const dsl1xFraming = applyStateSizeInputs(dsl1x, entry.stateSizeInputs)
        const dsl2xMigrated = migrate(dsl1xRaw).source
        const dsl2x = applyStateSizeInputs(dsl2xMigrated, entry.stateSizeInputs, {
            lineOffset: migratedLineOffset(dsl1xRaw, dsl2xMigrated),
        })
        const dsl2xAst = parse(lex(dsl2x))
        const dsl1xLegacy = entry.stateSizeInputs?.length ? addShaders1Pragma(dsl1x) : null
        let dsl1xLegacyRef = null
        let legacyExpectedEmitters = null
        if (entry.stateSizeInputs?.length) {
            const rewritten = applyLegacy1xReferenceStateSize(dsl1x, {
                emitterLines: entry.stateSizeInputs.map(item => item.line),
            })
            assert.deepEqual(
                validateLegacy1xReferenceStateSize(dsl1x, rewritten.dsl, {
                    requireChange: rewritten.edits.length > 0 || !rewritten.emitters.some(item => item.isFunctionSource),
                }),
                [],
                `${entry.ids[0].id}: invalid isolated 1.5.0 reference stateSize rewrite`,
            )
            dsl1xLegacyRef = rewritten.dsl
            legacyExpectedEmitters = rewritten.emitters
        }
        const effectsFor = byFunc => {
            const caseEffects = new Set()
            for (const source of [dsl1xRaw, dsl2x]) {
                const tokens = lex(source)
                for (let i = 0; i + 1 < tokens.length; i++) {
                    if (tokens[i].type === 'IDENT' && tokens[i + 1].type === 'LPAREN') {
                        for (const effectId of byFunc.get(tokens[i].lexeme) || []) caseEffects.add(effectId)
                    }
                }
            }
            return [...caseEffects].sort()
        }
        const effects2x = effectsFor(byFunc2x)
        const substituted2x = resolveAwaitingSubstitutions({
            caseEffects: effects2x,
            waveFile: waves,
            cameraEffects,
            interfacesMatch: effectId => {
                const defs = awaitingDefinitions.get(effectId)
                if (!defs) return false
                return effectInterfacesMatch(defs.def1x, defs.def2x, defs.name, { ast: dsl2xAst, effectId })
            },
        })
        for (const id of substituted2x) allowedSubstitutedIds.add(id)
        const substitutedAliases = substituted2x
            .map(effectId => {
                const defs = awaitingDefinitions.get(effectId)
                if (!defs) return null
                const aliases = substitutedParamAliases(defs.def1x, defs.def2x, defs.name, effectId)
                if (!aliases || Object.keys(aliases).length === 0) return null
                return {
                    effectId,
                    func: defs.def2x.func || defs.def1x.func || defs.name,
                    aliases,
                }
            })
            .filter(Boolean)
        const dsl2xAligned = applySubstitutedReferenceInputs(dsl2x, entry.referenceInputs, substituted2x, fixture.check, {
            raw1x: dsl1xRaw,
        })
        const dsl2xSubstituted = applySubstitutedParamAliases(dsl2xAligned, substitutedAliases)
        return {
            id: entry.ids[0].id,
            exempt: entry.exempt,
            coverage: entry.coverage,
            zeroDensity: readProgram(dsl1xRaw).renderers.map(call =>
                call.kwargs?.density?.type === 'Number' && call.kwargs.density.value === 0),
            surfaceInputs: entry.surfaceInputs || [],
            effects1x: effectsFor(byFunc1x),
            effects2x,
            substituted2x,
            dsl1x,
            dsl1xFraming,
            dsl2x: dsl2xSubstituted,
            dsl1xLegacy,
            dsl1xLegacyRef,
            legacyExpectedEmitters,
        }
    })
    for (const entry of cases) {
        const list = entry.substituted2x.length ? entry.substituted2x.join(', ') : 'none (fully live)'
        console.log(`SUBSTITUTE ${entry.id}: ${list}`)
    }
    const legacyFixtureCases = fixture.cases.filter(entry => entry.stateSizeInputs?.length)

    process.env.SHADE_PROJECT_ROOT = root
    process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    releaseServer = harness.releaseServer
    const baseUrl = await harness.acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()

    const refCoreRelative = `shaders/${fixture.reference.core}`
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
        const prefix = '/__framing_ref_1x__/'
        await page.route('**/*', async route => {
            const url = route.request().url()
            if (url.startsWith(`${baseUrl}${surfacePrefix}`)) {
                const parsedUrl = new URL(url)
                const token = decodeURIComponent(parsedUrl.pathname.slice(surfacePrefix.length))
                const method = route.request().method()
                if (method === 'PUT') {
                    if (line !== '1.x') {
                        await route.fulfill({ status: 403, body: 'Aligned surface capture is only permitted on the 1.x reference leg' })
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
                    if (line !== '1.x' && line !== '2.x') {
                        await route.fulfill({ status: 403, body: 'Aligned surface read is only permitted on 1.x/2.x comparison legs' })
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
            if (url.startsWith(`${baseUrl}${prefix}`)) {
                const rel = decodeURIComponent(new URL(url).pathname.slice(prefix.length))
                if (line === '2.x') {
                    const match = /^effects\/([^/]+)\/([^/]+)\.js$/.exec(rel)
                    const requestedId = match ? `${match[1]}/${match[2]}` : null
                    if (!requestedId || !allowedSubstitutedIds.has(requestedId) || isCameraOrRendererEffect(requestedId, cameraEffects)) {
                        await route.fulfill({ status: 403, body: '1.x reference path not permitted on 2.x leg' })
                        return
                    }
                } else if (line === '2.x-legacy') {
                    const isLegacyManifest = rel === 'shaders/effects/manifest.json'
                    const isLegacyBundle = /^effects\/([^/]+)\/([^/]+)\.js$/.test(rel)
                    if (!isLegacyManifest && !isLegacyBundle) {
                        await route.fulfill({ status: 403, body: '1.x reference path not permitted on 2.x-legacy leg' })
                        return
                    }
                } else if (line !== '1.x') {
                    await route.fulfill({ status: 403, body: 'Unexpected framing corpus line' })
                    return
                }
                const full = path.resolve(refDir, rel)
                if (!full.startsWith(`${refDir}${path.sep}`) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
                    await route.fulfill({ status: 404, body: 'Reference file missing' })
                    return
                }
                const contentType = { '.js': 'text/javascript', '.json': 'application/json' }[path.extname(full)] || 'application/octet-stream'
                await route.fulfill({ path: full, contentType })
                return
            }
            if (url.startsWith(`${baseUrl}/`) || url === baseUrl || url === 'about:blank' || url.startsWith('data:') || url.startsWith('blob:')) {
                await route.continue()
                return
            }
            await route.abort('blockedbyclient')
        })
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent('<div id="framing-stage"></div>')
        await page.evaluate(async ({ baseUrl, prefix, surfacePrefix, refCoreRelative, line, backend, width, height }) => {
            // In 1.5.0 WebGL2, CPU overlay progress callbacks (filter/fibers) can
            // invoke thousands of full-resolution Canvas2D texImage2D uploads in a
            // single un-flushed Metal command buffer at 1920x1080, exhausting staging
            // memory without affecting output pixels. Flushing periodically keeps the
            // command buffer bounded while executing 1.5.0's shaders unmodified.
            if (line === '1.x' && backend === 'webgl2') {
                const origTexImage2D = WebGL2RenderingContext.prototype.texImage2D
                let canvasUploads = 0
                WebGL2RenderingContext.prototype.texImage2D = function (...args) {
                    const result = origTexImage2D.apply(this, args)
                    if (args.length === 6 && args[5] instanceof HTMLCanvasElement && (++canvasUploads % 16 === 0)) {
                        this.finish()
                    }
                    return result
                }
            }
            const coreUrl = line === '1.x'
                ? `${baseUrl}${prefix}${refCoreRelative}`
                : `${baseUrl}/shaders/src/index.js`
            const [{ CanvasRenderer, getEffect }, lifecycle] = await Promise.all([
                import(coreUrl),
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
                        throw new Error(`1.x ${backend}: aligned surface PUT chunk ${chunk}/${totalChunks} failed (${putResp.status})`)
                    }
                    putAck = await putResp.json()
                }
                if (!putAck || putAck.sha256 !== digest || putAck.byteLength !== bytes.byteLength) {
                    throw new Error(`1.x ${backend}: aligned surface transfer digest mismatch (${putAck?.sha256} vs ${digest})`)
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
                getEffect,
                sha256Hex,
                putCapture,
                inspectRgba16fRange,
                readRawRgba16f,
                uploadRawRgba16f,
                async createCaseRenderer(caseEffects, { substitutedEffects = [], useLegacyShaders = false } = {}) {
                    if (useLegacyShaders && line !== '2.x-legacy') {
                        throw new Error(`${line} ${backend}: useLegacyShaders requires dedicated 2.x-legacy page`)
                    }
                    const canvas = document.createElement('canvas')
                    canvas.width = width
                    canvas.height = height
                    stage.replaceChildren(canvas)
                    const renderer = new CanvasRenderer({
                        canvas,
                        canvasContainer: stage,
                        width,
                        height,
                        basePath: line === '1.x' ? `${baseUrl}${prefix}shaders` : `${baseUrl}/shaders`,
                        ...(line === '1.x'
                            ? { useBundles: true, bundlePath: `${baseUrl}${prefix}effects` }
                            : (useLegacyShaders
                                ? {
                                    legacyShadersProvider: {
                                        '1': {
                                            manifestUrl: `${baseUrl}${prefix}shaders/effects/manifest.json`,
                                            effectBundleUrl: (ns, name) => `${baseUrl}${prefix}effects/${ns}/${name}.js`,
                                        },
                                    },
                                }
                                : {})),
                        preferWebGPU: backend === 'webgpu',
                    })
                    await renderer.loadManifest()
                    if (!useLegacyShaders) {
                        if (line === '2.x' && substitutedEffects.length > 0) {
                            const subSet = new Set(substitutedEffects)
                            const liveEffects = caseEffects.filter(id => !subSet.has(id))
                            const prevUseBundles = renderer._useBundles
                            const prevBundlePath = renderer._bundlePath
                            let loadedSub
                            try {
                                renderer._useBundles = true
                                renderer._bundlePath = `${baseUrl}${prefix}effects`
                                loadedSub = await renderer.loadEffects(substitutedEffects)
                            } finally {
                                renderer._useBundles = prevUseBundles
                                renderer._bundlePath = prevBundlePath
                            }
                            if (loadedSub.failed?.length) {
                                await lifecycle.disposeCaseRenderer(renderer, backend)
                                throw new Error(`${line} ${backend}: loadEffects (1.5.0 substitution) failed for ${loadedSub.failed.map(item => item.effectId).join(', ')}`)
                            }
                            const loadedLive = await renderer.loadEffects(liveEffects)
                            if (loadedLive.failed?.length) {
                                await lifecycle.disposeCaseRenderer(renderer, backend)
                                throw new Error(`${line} ${backend}: loadEffects failed for ${loadedLive.failed.map(item => item.effectId).join(', ')}`)
                            }
                        } else {
                            const loaded = await renderer.loadEffects(caseEffects)
                            if (loaded.failed?.length) {
                                await lifecycle.disposeCaseRenderer(renderer, backend)
                                throw new Error(`${line} ${backend}: loadEffects failed for ${loaded.failed.map(item => item.effectId).join(', ')}`)
                            }
                        }
                    }
                    await Promise.resolve()
                    await Promise.resolve()
                    return renderer
                },
            }
        }, { baseUrl, prefix, surfacePrefix, refCoreRelative, line, backend, width, height })
        return { page, errors }
    }

    async function captureReferenceSurfaces(page, dsl, caseEffects, surfaceInputs, renderTime, expectedFrame, tokenPrefix, refMeta) {
        return page.evaluate(async ({ dsl, caseEffects, surfaceInputs, renderTime, expectedFrame, tokenPrefix, refMeta }) => {
            const { line, backend, width, height, lifecycle, createCaseRenderer, readRawRgba16f, inspectRgba16fRange, putCapture } = window.__framingHost
            if (line !== '1.x') throw new Error(`captureReferenceSurfaces requires 1.x line, got ${line}`)
            return lifecycle.runIsolatedCase(() => createCaseRenderer(caseEffects, {}), {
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
                            throw new Error(`1.x ${backend}: expected 1 ${spec.effect} pass reading ${expectedInput} on ${spec.param}, found ${matched.length}`)
                        }
                        const surf = renderer.pipeline.surfaces?.get(spec.surface)
                        const resolvedId = renderer.pipeline.frameReadTextures?.get(spec.surface) ?? surf?.read
                        if (!resolvedId || !b.textures.has(resolvedId)) {
                            throw new Error(`1.x ${backend}: missing rendered surface ${spec.surface} (${resolvedId})`)
                        }
                        const raw = await readRawRgba16f(b, resolvedId)
                        if (raw.width !== width || raw.height !== height) {
                            throw new Error(`1.x ${backend}: captured ${spec.surface} dimensions ${raw.width}x${raw.height} != ${width}x${height}`)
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

    async function renderCaseMasks(page, dsl, caseEffects, substitutedEffects, renderTime, expectedFrame, { useLegacyShaders = false, alignedSurfaces = [], captureParticleAudit = false, captureParticles = false, particleInputs = null } = {}) {
        return page.evaluate(async ({ dsl, caseEffects, substitutedEffects, renderTime, expectedFrame, useLegacyShaders, alignedSurfaces, captureParticleAudit, captureParticles, particleInputs }) => {
            const { line, backend, baseUrl, surfacePrefix, lifecycle, getEffect, createCaseRenderer, sha256Hex, uploadRawRgba16f } = window.__framingHost
            let targetSteps = null
            const surfaceBindings = []
            const boundPasses = []
            return lifecycle.runIsolatedCase(() => createCaseRenderer(caseEffects, { substitutedEffects, useLegacyShaders }), {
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
                        const { readRawRgbaTexture, writeRawRgbaTexture } = await import('/shaders/src/runtime/point-resource.js')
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
                    // 1.5.0 WebGPUBackend.readPixels returned bottom-up rows before the 2.x
                    // readbackOrder contract unified both backends to top-row-first.
                    const flipY = line === '1.x' && backend === 'webgpu' && !b.readbackOrder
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
                            const srcY = flipY ? (h - 1 - y) : y
                            const rowOff = srcY * w * 4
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
                        const { readRawRgbaTexture } = await import('/shaders/src/runtime/point-resource.js')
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
        }, { dsl, caseEffects, substitutedEffects, renderTime, expectedFrame, useLegacyShaders, alignedSurfaces, captureParticleAudit, captureParticles, particleInputs })
    }

    async function verifySurfaceAlignmentMutations(p2Page, entry, s1Steps, alignedSurfaces, key) {
        const minIou = fixture.check.coverageIntersectionOverUnion
        // 1. Input digest mismatch must fail closed.
        const corrupted = alignedSurfaces.map((s, idx) => idx === 0
            ? { ...s, sha256: (s.sha256[0] === '0' ? '1' : '0') + s.sha256.slice(1) }
            : s)
        await assert.rejects(
            () => renderCaseMasks(p2Page, entry.dsl2x, entry.effects2x, entry.substituted2x, fixture.check.time, fixture.check.frame, { alignedSurfaces: corrupted }),
            /uploadedSha256 mismatch|sha256 mismatch/i,
            `${entry.id} (${key}): corrupted aligned surface digest must fail closed`,
        )

        // 2. Deliberate 2.x-only camera mutation must still fail coverage (IoU < 0.98).
        const camMutatedDsl = entry.dsl2x.replace(/\bfov:\s*21\b/, 'fov: 45')
        assert.notEqual(camMutatedDsl, entry.dsl2x, `${entry.id} (${key}): camera mutation must alter 2.x DSL`)
        const camRes = await renderCaseMasks(p2Page, camMutatedDsl, entry.effects2x, entry.substituted2x, fixture.check.time, fixture.check.frame, { alignedSurfaces })
        const camIou = maskIoU(s1Steps[0].b64, camRes.steps[0].b64).iou
        assert.ok(camIou < minIou, `${entry.id} (${key}): 2.x camera mutation unexpectedly passed coverage (IoU=${camIou.toFixed(6)})`)

        // 3. Deliberate 2.x-only height/position mutation must still fail coverage (IoU < 0.98).
        const heightMutatedDsl = entry.dsl2x.replace(/\bheightScale:\s*100\b/, 'heightScale: 20')
        assert.notEqual(heightMutatedDsl, entry.dsl2x, `${entry.id} (${key}): heightScale mutation must alter 2.x DSL`)
        const heightRes = await renderCaseMasks(p2Page, heightMutatedDsl, entry.effects2x, entry.substituted2x, fixture.check.time, fixture.check.frame, { alignedSurfaces })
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
                // The pinned shader admitted slot zero at density zero.
                assert.equal(current[i].lit, 0, label + ' drew at zero density')
            } else {
                assert.ok(reference[i].lit > 0 && current[i].lit > 0, label + ' has empty native coverage')
            }
        }
    }

    async function verifyParticleMutations(page, entry, reference, particleInputs, key) {
        const draw = (dsl, inputs) => renderCaseMasks(page, dsl, entry.effects2x, entry.substituted2x,
            fixture.check.time, fixture.check.frame, { particleInputs: inputs })
        const corrupted = particleInputs.map(input => ({ ...input, sha256: '0'.repeat(64) }))
        await assert.rejects(() => draw(entry.dsl2x, corrupted), /Particle input digest mismatch/)
        const mutations = {
            camera: entry.dsl2x.replace(/\bfov:\s*\d+/, 'fov: 42'),
            translation: entry.dsl2x.replace('translation: vec3(0,', 'translation: vec3(0.5,'),
        }
        for (const [field, dsl] of Object.entries(mutations)) {
            assert.notEqual(dsl, entry.dsl2x, field + ' mutation must change the migrated program')
            const changed = await draw(dsl, particleInputs)
            const { iou } = maskIoU(reference[0].b64, changed.steps[0].b64)
            assert.ok(iou < fixture.check.coverageIntersectionOverUnion, field + ' mutation passed for ' + entry.id)
            particleMutations.push({ id: entry.id, key, renderer: reference[0].renderer, field, iou })
        }
    }

    const renderResults = new Map(cases.map(entry => [entry.id, {}]))
    const legacyResults = new Map(legacyFixtureCases.map(entry => [entry.ids[0].id, {}]))
    const summaries = []
    for (const backend of fixture.check.backends) {
        for (const [width, height] of fixture.check.resolutions) {
            const key = `${backend}:${width}x${height}`
            let nonEmptyCompared = 0
            let exemptCase1 = 0
            let emptyExpected = 0
            let minNonExemptIou = 1
            let legacyCasesCompared = 0
            let legacyNonEmptyCompared = 0
            let legacyMinIou = 1
            for (let offset = 0; offset < cases.length; offset += CASES_PER_PAGE) {
                const chunk = cases.slice(offset, offset + CASES_PER_PAGE)
                const hasLegacy = chunk.some(entry => entry.dsl1xLegacy)
                const p1 = await openLinePage('1.x', backend, width, height)
                let p2 = await openLinePage('2.x', backend, width, height)
                const p2LiveEffects = new Set()
                const p2SubEffects = new Set()
                const p2Legacy = hasLegacy ? await openLinePage('2.x-legacy', backend, width, height) : null
                try {
                    for (const entry of chunk) {
                        let alignedSurfaces = []
                        try {
                            const subSet = new Set(entry.substituted2x)
                            const liveSet = entry.effects2x.filter(id => !subSet.has(id))
                            const registryConflict = entry.substituted2x.some(id => p2LiveEffects.has(id))
                                || liveSet.some(id => p2SubEffects.has(id))
                            if (registryConflict) {
                                assert.deepEqual(p2.errors, [], `2.x page errors (${key}): ${p2.errors.join('; ')}`)
                                await p2.page.close()
                                p2 = await openLinePage('2.x', backend, width, height)
                                p2LiveEffects.clear()
                                p2SubEffects.clear()
                            }
                            for (const id of entry.substituted2x) p2SubEffects.add(id)
                            for (const id of liveSet) p2LiveEffects.add(id)
                            if (entry.surfaceInputs.length > 0) {
                                const tokenPrefix = `${backend}_${width}x${height}_${entry.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
                                alignedSurfaces = await captureReferenceSurfaces(
                                    p1.page,
                                    entry.dsl1xFraming,
                                    entry.effects1x,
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
                            const native1 = await renderCaseMasks(p1.page, entry.dsl1xFraming, entry.effects1x, [], fixture.check.time, fixture.check.frame, { alignedSurfaces, captureParticles: hasParticles })
                            const native2 = await renderCaseMasks(p2.page, entry.dsl2x, entry.effects2x, entry.substituted2x, fixture.check.time, fixture.check.frame, { alignedSurfaces })
                            let r1 = native1
                            let r2 = native2
                            if (hasParticles) {
                                checkParticleCoverage(entry, native1.steps, native2.steps, key)
                                const particleInputs = native1.captures
                                const options = { alignedSurfaces, particleInputs }
                                r1 = await renderCaseMasks(p1.page, entry.dsl1xFraming, entry.effects1x, [], fixture.check.time, fixture.check.frame, options)
                                r2 = await renderCaseMasks(p2.page, entry.dsl2x, entry.effects2x, entry.substituted2x, fixture.check.time, fixture.check.frame, options)
                                const plan = entry.coverage[0]
                                if (width === height && entry.coverage.length === 1 && plan.mode === 'perspective' &&
                                    entry.dsl2x.includes('.heightGrid(') && !alignedSurfaces.length &&
                                    !particleMutations.some(m => m.key === key && m.renderer === plan.renderer)) {
                                    await verifyParticleMutations(p2.page, entry, r1.steps, particleInputs, key)
                                }
                            }
                            const s1 = r1.steps
                            const s2 = r2.steps
                            if (alignedSurfaces.length > 0) {
                                assert.equal(r1.surfaceBindings.length, alignedSurfaces.length, `${entry.id} (${key}): 1.x surface binding count mismatch`)
                                assert.equal(r2.surfaceBindings.length, alignedSurfaces.length, `${entry.id} (${key}): 2.x surface binding count mismatch`)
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
                                        `${entry.id} (${key}) 1.x aligned surface validation failed`,
                                    )
                                    assert.deepEqual(
                                        validateSurfaceCaptureAndBinding(cap, r2.surfaceBindings[i], expected),
                                        [],
                                        `${entry.id} (${key}) 2.x aligned surface validation failed`,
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
                                    console.log(`SURFACE-ALIGN ${entry.id} (${key}): ${cap.effect}.${cap.param}<-${cap.surface} ${cap.width}x${cap.height} ${cap.format} bytes=${cap.byteLength} sha256=${cap.sha256} (1x=2x exact, range=[${receipt.minValue},${receipt.maxValue}], nz=${cap.nonZeroTexels})`)
                                }
                                if (width === 1024 && height === 1024) {
                                    await verifySurfaceAlignmentMutations(p2.page, entry, s1, alignedSurfaces, key)
                                }
                            }
                            assert.equal(s1.length, s2.length, `${entry.id} (${key}): 1.x/2.x step count mismatch (${s1.length} vs ${s2.length})`)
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

                            if (entry.dsl1xLegacy) {
                                const r1Legacy = await renderCaseMasks(
                                    p1.page,
                                    entry.dsl1xLegacyRef,
                                    entry.effects1x,
                                    [],
                                    fixture.check.time,
                                    fixture.check.frame,
                                    { captureParticleAudit: true },
                                )
                                const r2Legacy = await renderCaseMasks(
                                    p2Legacy.page,
                                    entry.dsl1xLegacy,
                                    [],
                                    [],
                                    fixture.check.time,
                                    fixture.check.frame,
                                    { useLegacyShaders: true, captureParticleAudit: true },
                                )
                                const refAudit = auditInheritedParticleStateSize({
                                    ...r1Legacy.particleSnapshot,
                                    expectedEmitters: entry.legacyExpectedEmitters,
                                    requireInheritsFlag: false,
                                })
                                assert.equal(
                                    refAudit.ok,
                                    true,
                                    `${entry.id} (${key}) [1.5.0 ref stateSize audit]: ${refAudit.problems.join('; ')}`,
                                )
                                const candAudit = auditInheritedParticleStateSize({
                                    ...r2Legacy.particleSnapshot,
                                    expectedEmitters: entry.legacyExpectedEmitters,
                                    requireInheritsFlag: true,
                                })
                                assert.equal(
                                    candAudit.ok,
                                    true,
                                    `${entry.id} (${key}) [shaders 1 stateSize audit]: ${candAudit.problems.join('; ')}`,
                                )
                                const s1Legacy = r1Legacy.steps
                                const s2Legacy = r2Legacy.steps
                                assert.equal(
                                    s1Legacy.length,
                                    s2Legacy.length,
                                    `${entry.id} (${key}) [shaders 1]: step count mismatch (${s1Legacy.length} vs ${s2Legacy.length})`,
                                )
                                const legacyRows = []
                                for (let i = 0; i < s1Legacy.length; i++) {
                                    assert.equal(
                                        s1Legacy[i].renderer,
                                        s2Legacy[i].renderer,
                                        `${entry.id} (${key}) [shaders 1] step ${i}: renderer mismatch`,
                                    )
                                    const { inter, uni, iou } = maskIoU(s1Legacy[i].b64, s2Legacy[i].b64)
                                    legacyRows.push({ renderer: s1Legacy[i].renderer, lit1: s1Legacy[i].lit, lit2: s2Legacy[i].lit, inter, uni, iou })
                                    if (s1Legacy[i].lit > 0 || s2Legacy[i].lit > 0) {
                                        legacyNonEmptyCompared++
                                        if (iou < legacyMinIou) legacyMinIou = iou
                                    }
                                }
                                legacyResults.get(entry.id)[key] = legacyRows
                                legacyCasesCompared++
                            }
                        } finally {
                            alignedSurfaceBlobs.clear()
                        }
                    }
                    assert.deepEqual(p1.errors, [], `${key} 1.x browser errors (cases ${offset}-${offset + chunk.length - 1})`)
                    assert.deepEqual(p2.errors, [], `${key} 2.x browser errors (cases ${offset}-${offset + chunk.length - 1})`)
                    if (p2Legacy) {
                        assert.deepEqual(p2Legacy.errors, [], `${key} 2.x-legacy browser errors (cases ${offset}-${offset + chunk.length - 1})`)
                    }
                } finally {
                    await p1.page.close()
                    await p2.page.close()
                    if (p2Legacy) await p2Legacy.page.close()
                }
            }
            const summary = {
                key,
                cases: cases.length,
                nonEmptyCompared,
                exemptCase1,
                emptyExpected,
                minNonExemptIou: +minNonExemptIou.toFixed(6),
                legacyCases: legacyCasesCompared,
                legacyNonEmptyCompared,
                legacyMinIou: +legacyMinIou.toFixed(6),
            }
            summaries.push(summary)
            console.log(`PASS ${key}: cases=${summary.cases}, compared=${summary.nonEmptyCompared}, exemptCase1=${summary.exemptCase1}, empty=${summary.emptyExpected}, minIoU=${summary.minNonExemptIou}, shaders1Cases=${summary.legacyCases}, shaders1Compared=${summary.legacyNonEmptyCompared}, shaders1MinIoU=${summary.legacyMinIou}`)
        }
    }

    for (const backend of fixture.check.backends) {
        for (const renderer of ['pointsRender', 'pointsBillboardRender']) {
            const controls = particleMutations.filter(m => m.key.startsWith(backend + ':') && m.renderer === renderer)
            assert.deepEqual(controls.map(m => m.field), ['camera', 'translation'], backend + ' missing controls for ' + renderer)
        }
    }
    const expectedFramingFailures = Array.isArray(waves.expectedFailures?.framing) ? waves.expectedFailures.framing : []
    const problems = renderProblems(fixture.cases, renderResults, fixture.check, expectedFramingFailures)
    const legacyProblems = renderProblems(
        legacyFixtureCases.map(entry => ({ ...entry, exempt: [] })),
        legacyResults,
        fixture.check,
    )
    if (process.env.FRAMING_CORPUS_REPORT) {
        fs.writeFileSync(process.env.FRAMING_CORPUS_REPORT, JSON.stringify({
            reference: {
                version: ref.version,
                source: ref.source,
                manifestSha256: ref.manifestSha256,
                coreSha256: coreEntry.sha256,
            },
            check: fixture.check,
            proofCases: proofResults.size,
            proofPoints: [...proofResults.values()].reduce((sum, n) => sum + n, 0),
            substitutions: Object.fromEntries(cases.map(entry => [entry.id, entry.substituted2x])),
            surfaceAlignments: surfaceAlignmentReceipts,
            surfaceMutations: surfaceMutationReceipts,
            particleMutations,
            summaries,
            problems,
            legacyProblems,
            results: Object.fromEntries(renderResults),
            legacyResults: Object.fromEntries(legacyResults),
        }, null, 2) + '\n')
    }
    assert.deepEqual(problems, [], `check (b) rendered coverage check failed:\n${problems.join('\n')}`)
    assert.deepEqual(legacyProblems, [], `check (c) shaders 1 legacy coverage check failed:\n${legacyProblems.join('\n')}`)
    console.log(`All ${cases.length} framing corpus cases (${legacyFixtureCases.length} also verified under shaders 1) passed checks (a), (b), and (c) across ${summaries.length} backend/resolution pairs.`)
} finally {
    try { await browser?.close() } finally {
        if (releaseServer) releaseServer()
        fs.rmSync(refDir, { recursive: true, force: true })
    }
}
