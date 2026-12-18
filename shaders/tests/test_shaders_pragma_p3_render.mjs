#!/usr/bin/env node
/**
 * Dual-backend GPU P3 verification for the 1.x `shaders` pragma:
 *   1. Resolves floating `/1/` and `/1.0/` lines ONCE via `deployment-meta.json`
 *      so reference 1.x captures and 2.x pragma captures pin the exact same
 *      immutable release (and records `{ resolvedVersion, gitHash }`).
 *   2. Renders every original 1.x record of the regression corpus with
 *      `shaders 1` (WebGL2-only for the 5 GLSL-only custom-effect programs),
 *      plus the explicit `shaders 1.0` and `shaders 1.0.353` cases, on both
 *      the pinned 1.x release and `2.x` via the pragma, asserting epsilon-0
 *      equality on presented RGBA bytes.
 *   3. Renders `shaders 1` + `gamut p3` on a Display P3 canvas on both
 *      backends, verifying out-of-sRGB Display P3 red survives the unclamped
 *      present step while omitting `gamut p3` clamps to sRGB.
 *
 * Usage:
 *   node shaders/tests/test_shaders_pragma_p3_render.mjs
 *       [--subset full|push]
 *       [--backend webgl2|webgpu|both]
 *       [--group parity|basics|classic|curated|pinned|gamut]
 *       [--only <caseId>]
 *       [--limit <n>]
 *       [--out <report.json>]
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { PNG } from 'pngjs'

import { withPageDeadline } from '../../scripts/lib/agreement-browser.mjs'
import { isReadbackPerformanceWarning, matchesTargetEffectPass, timelineTimes, TIMELINE_DEFAULT_LOOP_SECONDS } from '../../scripts/lib/shader-parity-attestation.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { auditInheritedParticleStateSize } from '../../scripts/lib/legacy-statesize-ref.mjs'
import {
    REPO_ROOT,
    compareExactRgbaFrames,
    isUniformAllowed,
    loadP3Cases,
    resolveLineRelease,
} from '../../scripts/lib/w25-p3.mjs'

function flagValue(name) {
    const idx = process.argv.indexOf(name)
    return idx >= 0 ? process.argv[idx + 1] : null
}

const subsetFlag = flagValue('--subset') ?? 'full'
if (subsetFlag !== 'full' && subsetFlag !== 'push') {
    throw new Error(`Invalid --subset value "${subsetFlag}": expected "full" or "push"`)
}
const backendFlag = flagValue('--backend') ?? 'both'
const allowedBackends = new Set(backendFlag === 'both' ? ['webgl2', 'webgpu'] : [backendFlag])
const groupFilter = flagValue('--group')
const onlyFilter = flagValue('--only')
const limitFlag = flagValue('--limit') ? Number(flagValue('--limit')) : null
const outPath = flagValue('--out')

const p3 = loadP3Cases(REPO_ROOT)
const origin = p3.config.cdnOrigin

// Pin floating `/1/` and `/1.0/` and verify `/1.0.353/` ONCE for the entire run.
const releases = {}
for (const ver of ['1', '1.0', '1.0.353']) {
    releases[ver] = await resolveLineRelease(ver, { origin })
}
const pinned10353Case = p3.pinnedCases.find((c) => c.pragmaVersion === '1.0.353')
if (pinned10353Case?.expectedGitHash && releases['1.0.353'].gitHash) {
    assert.equal(
        releases['1.0.353'].gitHash,
        pinned10353Case.expectedGitHash,
        '1.0.353 deployment-meta.json git_hash mismatch',
    )
}
console.log('P3 pinned releases:', JSON.stringify(
    Object.fromEntries(Object.entries(releases).map(([k, v]) => [k, { version: v.resolvedVersion, gitHash: v.gitHash }])),
))

const baseCorpusCases = subsetFlag === 'push'
    ? p3.corpusCases.filter((c) => p3.pushSubsetSet.has(c.id))
    : p3.corpusCases
let selectedCases = [...baseCorpusCases, ...p3.pinnedCases]
if (groupFilter && groupFilter !== 'gamut') {
    selectedCases = selectedCases.filter((c) => c.group === groupFilter)
} else if (groupFilter === 'gamut') {
    selectedCases = []
}
if (onlyFilter) {
    selectedCases = selectedCases.filter((c) => c.id === onlyFilter)
}
if (limitFlag !== null && Number.isFinite(limitFlag) && limitFlag >= 0) {
    selectedCases = selectedCases.slice(0, limitFlag)
}

const runGamutCheck = (!groupFilter || groupFilter === 'gamut') && (!onlyFilter || onlyFilter === p3.gamutCase.id)

process.env.SHADE_PROJECT_ROOT ??= REPO_ROOT
process.env.SHADE_EFFECTS_DIR ??= path.join(REPO_ROOT, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(0, REPO_ROOT, process.env.SHADE_EFFECTS_DIR)

async function renderCaseInPage({
    baseUrl: url,
    line,
    pinnedBaseUrl,
    pragmaVersion,
    backend,
    caseSpec,
    captureTimes,
    feedbackTimes,
    loopSeconds,
    matchesTargetSrc,
}) {
    const [width, height] = caseSpec.resolution
    const errors = []
    const canvas = document.querySelector('canvas')
    canvas.width = width
    canvas.height = height

    let renderer
    let coreModule
    if (line === '1.x') {
        coreModule = await import(`${pinnedBaseUrl}/noisemaker-shaders-core.esm.min.js`)
        renderer = new coreModule.CanvasRenderer({
            canvas,
            width,
            height,
            basePath: pinnedBaseUrl,
            useBundles: true,
            bundlePath: `${pinnedBaseUrl}/effects`,
            preferWebGPU: backend === 'webgpu',
            onError: (e) => errors.push(e?.message || String(e)),
        })
        await renderer.loadManifest()
        for (const def of caseSpec.userEffects || []) {
            await renderer.registerPortableEffect(structuredClone(def))
        }
        if (caseSpec.effects?.length) {
            await renderer.loadEffects(caseSpec.effects)
        }
    } else {
        coreModule = await import(`${url}/shaders/src/index.js`)
        renderer = new coreModule.CanvasRenderer({
            canvas,
            width,
            height,
            basePath: `${url}/shaders`,
            preferWebGPU: backend === 'webgpu',
            legacyShadersProvider: { [pragmaVersion]: pinnedBaseUrl },
            onError: (e) => errors.push(e?.message || String(e)),
        })
        await renderer.loadManifest()
        for (const def of caseSpec.userEffects || []) {
            await renderer.registerPortableEffect(structuredClone(def))
        }
    }

    if (caseSpec.timeline) {
        renderer.setLoopDuration?.(loopSeconds)
    }
    const dsl = line === '1.x' ? (caseSpec.referenceDsl || caseSpec.originalDsl) : caseSpec.pragmaDsl
    try {
        await renderer.compile(dsl)
    } catch (err) {
        if (err instanceof Error) throw err
        throw new Error(typeof err === 'string' ? err : JSON.stringify(err))
    }
    renderer.stop()
    if (errors.length) throw new Error(errors.join('; '))
    const actual = renderer.pipeline.backend.getName().toLowerCase()
    if (actual !== backend) throw new Error(`${backend} unavailable: got ${actual}`)

    await renderer.render(captureTimes[0])
    const hasTextureInputs = (caseSpec.textureInputs?.length || 0) > 0
    const hasMeshInputs = (caseSpec.meshInputs?.length || 0) > 0
    const matchesTarget = new Function(`return (${matchesTargetSrc})`)()
    for (const texture of caseSpec.textureInputs || []) {
        const srcCanvas = document.createElement('canvas')
        srcCanvas.width = texture.width
        srcCanvas.height = texture.height
        srcCanvas.getContext('2d').putImageData(
            new ImageData(new Uint8ClampedArray(texture.data), texture.width, texture.height),
            0,
            0,
        )
        const passes = renderer.pipeline.graph.passes.filter((pass) => matchesTarget(pass, texture.effect))
        for (const pass of passes) {
            const texId = pass.inputs?.[texture.uniform]
            if (typeof texId === 'string') {
                renderer.updateTextureFromSource(texId, srcCanvas, { flipY: false })
            }
        }
    }
    for (const mesh of caseSpec.meshInputs || []) {
        const loaded = await renderer.loadOBJFromURL(`${url}/${mesh.path}`, mesh.mesh)
        if (!loaded.success || !loaded.vertexCount) throw new Error(`Mesh load failed: ${mesh.path}`)
    }
    for (const t of captureTimes.slice(1)) {
        await renderer.render(t)
    }
    if (caseSpec.settleMs > 0) {
        await new Promise((r) => setTimeout(r, caseSpec.settleMs))
    }
    if (hasTextureInputs || hasMeshInputs || caseSpec.settleMs > 0) {
        await renderer.render(captureTimes.at(-1))
    }
    await renderer.pipeline.backend.waitForIdle?.()
    if (errors.length) throw new Error(errors.join('; '))

    let particleSnapshot = null
    if (caseSpec.legacyStateSizeRefEdits?.length > 0) {
        const graph = renderer.pipeline.graph
        const b = renderer.pipeline.backend
        const cloneDim = (d) => (d && typeof d === 'object' ? { param: d.param ?? null, default: d.default ?? null } : d ?? null)
        const cloneDefTextures = (texMap) => {
            const out = {}
            for (const [tk, ts] of Object.entries(texMap || {})) {
                if (ts && typeof ts === 'object') {
                    out[tk] = { width: cloneDim(ts.width), height: cloneDim(ts.height) }
                }
            }
            return out
        }
        const activeDefs = {}
        const reg = graph.effectRegistry
        if (reg instanceof Map && reg.size > 0) {
            for (const [k, def] of reg.entries()) {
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
            if (typeof coreModule?.getEffect === 'function') {
                for (const p of graph.passes || []) {
                    const key = p.effectKey || p.effectFunc
                    if (key && !activeDefs[key]) {
                        const def = coreModule.getEffect(key) || (p.effectFunc ? coreModule.getEffect(p.effectFunc) : null)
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
        const clonePrimitiveUniforms = (u) => {
            const out = {}
            for (const [k, v] of Object.entries(u || {})) {
                if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' || v === null) {
                    out[k] = v
                }
            }
            return out
        }
        const cloneStringMap = (m) => {
            const out = {}
            for (const [k, v] of Object.entries(m || {})) {
                if (typeof v === 'string') out[k] = v
            }
            return out
        }
        particleSnapshot = {
            passes: (graph.passes || []).map((p) => ({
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

    const capture = () => canvas.toDataURL('image/png').slice('data:image/png;base64,'.length)
    let checkpoint = null
    if (feedbackTimes.length) {
        checkpoint = capture()
        for (const t of feedbackTimes) await renderer.render(t)
        await renderer.pipeline.backend.waitForIdle?.()
        if (errors.length) throw new Error(errors.join('; '))
    }
    const pngB64 = capture()
    renderer.dispose?.()
    return {
        pngB64,
        checkpoint,
        particleSnapshot,
    }
}

async function renderGamutPresentInPage({ baseUrl: url, pinnedBaseUrl, backend, dsl, resolution }) {
    const [width, height] = resolution
    const p3Query = new EventTarget()
    p3Query.media = '(color-gamut: p3)'
    p3Query.matches = true
    const origMatchMedia = window.matchMedia.bind(window)
    window.matchMedia = (media) => (media === '(color-gamut: p3)' ? p3Query : origMatchMedia(media))

    const { CanvasRenderer } = await import(`${url}/shaders/src/index.js`)
    const { displayP3ToSrgb } = await import(`${url}/shaders/src/runtime/display-p3-conversion.js`)
    const errors = []
    const canvas = document.querySelector('canvas')
    canvas.width = width
    canvas.height = height
    const r = new CanvasRenderer({
        canvas,
        width,
        height,
        basePath: `${url}/shaders`,
        preferWebGPU: backend === 'webgpu',
        colorOutput: 'display-p3',
        legacyShadersProvider: { '1': pinnedBaseUrl },
        onError: (e) => errors.push(e?.message || String(e)),
    })
    await r.loadManifest()
    await r.compile(dsl)
    r.stop()
    if (errors.length) throw new Error(errors.join('; '))
    if (r.colorOutput !== 'display-p3') throw new Error(`expected display-p3 colorOutput, got ${r.colorOutput}`)
    const actual = r.pipeline.backend.getName().toLowerCase()
    if (actual !== backend) throw new Error(`${backend} unavailable: got ${actual}`)

    await r.render(0)
    let frame
    if (actual === 'webgl2') {
        await r.render(0)
        frame = await r.pipeline.backend.readCanvasCopy()
    } else {
        const pending = r.pipeline.backend.readCanvasCopy()
        await r.render(0)
        frame = await pending
    }
    const floats = frame.format === 'rgba16float'
        ? Array.from(new Uint16Array(frame.data.buffer, frame.data.byteOffset, 4), (h) => {
            const e = (h >> 10) & 31
            const f = h & 1023
            const s = h >> 15 ? -1 : 1
            return s * (e === 0 ? f * 2 ** -24 : e === 31 ? (f ? NaN : Infinity) : (1 + f / 1024) * 2 ** (e - 15))
        })
        : Array.from(new Float32Array(frame.data.buffer, frame.data.byteOffset, 4))
    r.dispose?.()
    return { p3: floats, srgb: displayP3ToSrgb(floats.slice(0, 3)) }
}

let browser
const results = []
const failures = []

try {
    browser = await launchShaderTestBrowser()

    for (const caseSpec of selectedCases) {
        const rel = releases[caseSpec.pragmaVersion]
        const times = caseSpec.timeline ? timelineTimes(caseSpec.timeline) : [caseSpec.time]
        const feedbackTimes = caseSpec.feedbackTimeline ? timelineTimes(caseSpec.feedbackTimeline) : []
        const loopSeconds = caseSpec.timeline?.loopSeconds ?? TIMELINE_DEFAULT_LOOP_SECONDS
        const backends = caseSpec.backends.filter((b) => allowedBackends.has(b))

        for (const backend of backends) {
            try {
                const captures = {}
                const checkpoints = {}
                const snapshots = {}
                for (const line of ['1.x', '2.x']) {
                    const page = await browser.newPage({
                        viewport: { width: caseSpec.resolution[0], height: caseSpec.resolution[1] },
                        deviceScaleFactor: 1,
                    })
                    const errors = []
                    page.on('pageerror', (err) => errors.push(err.message))
                    page.on('console', (msg) => {
                        if (isReadbackPerformanceWarning(msg.type(), msg.text())) return
                        if (msg.type() === 'error') errors.push(msg.text())
                    })
                    try {
                        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                        await page.setContent(`<canvas width="${caseSpec.resolution[0]}" height="${caseSpec.resolution[1]}"></canvas>`)
                        const out = await withPageDeadline(
                            page,
                            () => page.evaluate(renderCaseInPage, {
                                baseUrl,
                                line,
                                pinnedBaseUrl: rel.pinnedBaseUrl,
                                pragmaVersion: caseSpec.pragmaVersion,
                                backend,
                                caseSpec,
                                captureTimes: times,
                                feedbackTimes,
                                loopSeconds,
                                matchesTargetSrc: matchesTargetEffectPass.toString(),
                            }),
                            60_000,
                        )
                        assert.deepEqual(errors, [], `${caseSpec.id}/${backend}/${line} errors: ${errors.join('; ')}`)
                        captures[line] = PNG.sync.read(Buffer.from(out.pngB64, 'base64')).data
                        if (feedbackTimes.length) checkpoints[line] = PNG.sync.read(Buffer.from(out.checkpoint, 'base64')).data
                        snapshots[line] = out.particleSnapshot
                    } finally {
                        await page.close()
                    }
                }

                if (feedbackTimes.length) {
                    // Compare even a black startup frame exactly. The later
                    // capture below must also contain spatial variation.
                    assert.ok(checkpoints['1.x'].equals(checkpoints['2.x']),
                        `${caseSpec.id}/${backend}: feedback startup frame differs`)
                }
                if (caseSpec.legacyStateSizeRefEdits?.length > 0) {
                    const refAudit = auditInheritedParticleStateSize({
                        ...snapshots['1.x'],
                        expectedEmitters: caseSpec.expectedParticleEmitters,
                        requireInheritsFlag: false,
                    })
                    assert.equal(refAudit.ok, true, `${caseSpec.id} (${backend}) 1.x reference stateSize audit failed: ${refAudit.problems.join('; ')}`)
                    const candAudit = auditInheritedParticleStateSize({
                        ...snapshots['2.x'],
                        expectedEmitters: caseSpec.expectedParticleEmitters,
                        requireInheritsFlag: true,
                    })
                    assert.equal(candAudit.ok, true, `${caseSpec.id} (${backend}) 2.x shaders 1 stateSize audit failed: ${candAudit.problems.join('; ')}`)
                }

                const cmp = compareExactRgbaFrames(captures['1.x'], captures['2.x'], {
                    width: caseSpec.resolution[0],
                    height: caseSpec.resolution[1],
                    caseId: caseSpec.id,
                    acceptedDifferences: p3.acceptedDifferences,
                    allowUniform: isUniformAllowed(p3, caseSpec.id, backend) || caseSpec.allowUniform === true,
                })
                results.push({
                    id: caseSpec.id,
                    pragmaVersion: caseSpec.pragmaVersion,
                    resolvedVersion: rel.resolvedVersion,
                    backend,
                    ...cmp,
                })
                if (!cmp.passed) {
                    const reason = cmp.uniformRejected
                        ? `reference frame is uniform (${Array.from(captures['1.x'].subarray(0, 4)).join(',')}; exact=${cmp.exact}, diffPixels=${cmp.diffPixels}, maxDelta=${cmp.maxChannelDelta}) and case is not listed in uniformAllowedIds`
                        : `${cmp.diffPixels}/${cmp.totalPixels} pixels differ (maxDelta=${cmp.maxChannelDelta})`
                    failures.push(`${caseSpec.id} (${backend}, shaders ${caseSpec.pragmaVersion} -> ${rel.resolvedVersion}): ${reason}`)
                    console.error(`FAIL ${caseSpec.id} [${backend}] ${reason}`)
                } else {
                    console.log(`PASS ${caseSpec.id} [${backend}] shaders ${caseSpec.pragmaVersion} (${rel.resolvedVersion}) exact=${cmp.exact}`)
                }
            } catch (err) {
                const detail = err instanceof Error ? err.message : JSON.stringify(err)
                results.push({
                    id: caseSpec.id,
                    pragmaVersion: caseSpec.pragmaVersion,
                    resolvedVersion: rel.resolvedVersion,
                    backend,
                    passed: false,
                    error: detail,
                })
                failures.push(`${caseSpec.id} (${backend}, shaders ${caseSpec.pragmaVersion} -> ${rel.resolvedVersion}): error: ${detail}`)
                console.error(`FAIL ${caseSpec.id} [${backend}] error: ${detail}`)
            }
        }
    }

    let gamutExecuted = 0
    if (runGamutCheck) {
        const g = p3.gamutCase
        const rel = releases[g.pragmaVersion]
        for (const backend of g.backends.filter((b) => allowedBackends.has(b))) {
            gamutExecuted++
            try {
                const readOne = async (dsl) => {
                    const page = await browser.newPage({ viewport: { width: g.resolution[0], height: g.resolution[1] }, deviceScaleFactor: 1 })
                    try {
                        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                        await page.setContent(`<canvas width="${g.resolution[0]}" height="${g.resolution[1]}"></canvas>`)
                        return await withPageDeadline(
                            page,
                            () => page.evaluate(renderGamutPresentInPage, {
                                baseUrl,
                                pinnedBaseUrl: rel.pinnedBaseUrl,
                                backend,
                                dsl,
                                resolution: g.resolution,
                            }),
                            60_000,
                        )
                    } finally {
                        await page.close()
                    }
                }
                const withGamut = await readOne(g.dslWithGamut)
                const withoutGamut = await readOne(g.dslWithoutGamut)
                assert.ok(withGamut.p3[0] > 0.99 && Math.max(withGamut.p3[1], withGamut.p3[2]) < 0.01, `${g.id}/${backend}: expected Display P3 red on canvas, got ${JSON.stringify(withGamut)}`)
                assert.ok(withGamut.srgb[0] > 1.05 && withGamut.srgb[1] < -0.15 && withGamut.srgb[2] < -0.1, `${g.id}/${backend}: expected unclamped Display P3 red with gamut p3, got ${JSON.stringify(withGamut)}`)
                assert.ok(Math.abs(withoutGamut.srgb[0] - 1) < 0.01 && Math.abs(withoutGamut.srgb[1]) < 0.01 && Math.abs(withoutGamut.srgb[2]) < 0.01, `${g.id}/${backend}: expected sRGB-clamped red without gamut p3, got ${JSON.stringify(withoutGamut)}`)
                console.log(`PASS ${g.id} [${backend}] shaders 1 + gamut p3: with=${JSON.stringify(withGamut)} without=${JSON.stringify(withoutGamut)}`)
            } catch (err) {
                const detail = err instanceof Error ? err.message : JSON.stringify(err)
                failures.push(`${g.id} (${backend}, shaders ${g.pragmaVersion} + gamut p3): error: ${detail}`)
                console.error(`FAIL ${g.id} [${backend}] error: ${detail}`)
            }
        }
    }

    if (outPath) {
        fs.writeFileSync(outPath, `${JSON.stringify({ subset: subsetFlag, releases, results, failures }, null, 2)}\n`)
    }
    if (failures.length > 0) {
        console.error(`P3 FAILED (${failures.length} failures)`)
        process.exit(1)
    }
    if (results.length === 0 && gamutExecuted === 0) {
        console.error('P3 FAILED: selection matched 0 case-backend pairs')
        process.exit(1)
    }
    console.log(`P3 PASS (${subsetFlag}): ${results.length} case-backend pairs verified at epsilon 0${gamutExecuted ? `, ${gamutExecuted} gamut checks` : ''}`)
} finally {
    try {
        await browser?.close()
    } finally {
        await releaseServer()
    }
}
