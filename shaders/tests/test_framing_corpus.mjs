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
//       scenes — and the migrated 2.x program on the current tree covers the
//       same 3D pixels per renderer call with IoU >= 0.98, requiring non-empty
//       coverage on every non-empty-planned renderer call;
//   (c) for every case carrying `stateSizeInputs`, also rendering the original
//       written `stateSize` program on pinned 1.5.0 and under the `shaders 1`
//       legacy edition on the 2.x runtime (using the same verified pinned 1.5.0
//       delivery via `legacyShadersProvider`) matches 1.5.0 coverage with
//       IoU >= 0.98 across all backends and resolutions.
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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readDefinitionJson } from '../../scripts/lib/portable-catalog.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { readW25Waves } from '../../scripts/lib/w25-waves.mjs'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { migrate } from '../src/lang/migration.js'
import {
    FIXTURE,
    addShaders1Pragma,
    applyReferenceInputs,
    applyStateSizeInputs,
    effectInterfacesMatch,
    isCameraOrRendererEffect,
    migratedLineOffset,
    proofProblems,
    referenceInputProblems,
    renderProblems,
    resolveAwaitingSubstitutions,
    stateSizeInputProblems,
    w25SubstitutionCandidates,
} from '../scripts/framing-corpus.mjs'
import { OUTPUTS, TOLERANCE_PX, proveProgram } from './camera-migration-projection.mjs'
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
        return {
            id: entry.ids[0].id,
            exempt: entry.exempt,
            coverage: entry.coverage,
            effects1x: effectsFor(byFunc1x),
            effects2x,
            substituted2x,
            dsl1x,
            dsl1xFraming,
            dsl2x,
            dsl1xLegacy,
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
        await page.evaluate(async ({ baseUrl, prefix, refCoreRelative, line, backend, width, height }) => {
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
            const [{ CanvasRenderer }, lifecycle] = await Promise.all([
                import(coreUrl),
                import(`${baseUrl}/shaders/tests/framing-corpus-lifecycle.mjs`),
            ])
            const stage = document.getElementById('framing-stage')
            window.__framingHost = {
                line,
                backend,
                lifecycle,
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
        }, { baseUrl, prefix, refCoreRelative, line, backend, width, height })
        return { page, errors }
    }

    async function renderCaseMasks(page, dsl, caseEffects, substitutedEffects, renderTime, expectedFrame, { useLegacyShaders = false } = {}) {
        return page.evaluate(async ({ dsl, caseEffects, substitutedEffects, renderTime, expectedFrame, useLegacyShaders }) => {
            const { line, backend, lifecycle, createCaseRenderer } = window.__framingHost
            let targetSteps = null
            return lifecycle.runIsolatedCase(() => createCaseRenderer(caseEffects, { substitutedEffects, useLegacyShaders }), {
                dsl,
                backend,
                renderTime,
                expectedFrame,
                prepare(renderer) {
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
                    const overrides = {}
                    for (const [stepIndex, info] of targetSteps) {
                        if (info.func === 'renderLandscape3d') overrides[`step_${stepIndex}`] = { bgAlpha: 0 }
                    }
                    if (Object.keys(overrides).length) renderer.applyStepParameterValues(overrides)
                },
                async afterRender(renderer) {
                    const b = renderer.pipeline.backend
                    await b.device?.queue.onSubmittedWorkDone()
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
                    return steps
                },
            })
        }, { dsl, caseEffects, substitutedEffects, renderTime, expectedFrame, useLegacyShaders })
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
                const p2 = await openLinePage('2.x', backend, width, height)
                const p2Legacy = hasLegacy ? await openLinePage('2.x-legacy', backend, width, height) : null
                try {
                    for (const entry of chunk) {
                        const s1 = await renderCaseMasks(p1.page, entry.dsl1xFraming, entry.effects1x, [], fixture.check.time, fixture.check.frame)
                        const s2 = await renderCaseMasks(p2.page, entry.dsl2x, entry.effects2x, entry.substituted2x, fixture.check.time, fixture.check.frame)
                        assert.equal(s1.length, s2.length, `${entry.id} (${key}): 1.x/2.x step count mismatch (${s1.length} vs ${s2.length})`)
                        const stepRows = []
                        for (let i = 0; i < s1.length; i++) {
                            assert.equal(s1[i].renderer, s2[i].renderer, `${entry.id} (${key}) step ${i}: renderer mismatch`)
                            const { inter, uni, iou } = maskIoU(s1[i].b64, s2[i].b64)
                            stepRows.push({ renderer: s1[i].renderer, lit1: s1[i].lit, lit2: s2[i].lit, inter, uni, iou })
                            const plan = entry.coverage[i]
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
                            const s1Legacy = await renderCaseMasks(p1.page, entry.dsl1x, entry.effects1x, [], fixture.check.time, fixture.check.frame)
                            const s2Legacy = await renderCaseMasks(
                                p2Legacy.page,
                                entry.dsl1xLegacy,
                                [],
                                [],
                                fixture.check.time,
                                fixture.check.frame,
                                { useLegacyShaders: true },
                            )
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
