#!/usr/bin/env node
/**
 * Tiling declaration, state-inference, and dual-backend tiled-vs-single check
 * for the Portable effect catalog.
 *
 *   node scripts/check-w25-tiling.mjs                  checks declarations, inference, and GPU tiled parity against expectedFailures.tiling
 *   node scripts/check-w25-tiling.mjs --static-only    checks declarations, inference, and overlap computation without launching a browser
 *   node scripts/check-w25-tiling.mjs --write-expected runs dual-backend GPU check and writes failing IDs into expectedFailures.tiling
 *   node scripts/check-w25-tiling.mjs --skip-git-check skips full-history git ratchet check
 *   node scripts/check-w25-tiling.mjs --effects a/b,c/d runs GPU check on a comma-separated subset of effects
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { types } from 'node:util'

import { readPortableCatalog } from './lib/portable-catalog.mjs'
import { launchShaderTestBrowser } from './lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from './lib/shader-parity-attestation.mjs'
import {
    REPO_ROOT,
    W25_WAVES_RELATIVE,
    readW25Waves,
    validateW25Ratchet,
} from './lib/w25-waves.mjs'
import {
    CanvasRenderer,
    compile,
    computeClampedTileLayout,
    computeProgramOverlap,
    inferEffectTilingRestrictions,
    isStarterEffect,
    registerStarterOps,
    validateTilingDeclaration,
} from '../shaders/src/index.js'
import { mergeIntoEnums } from '../shaders/src/lang/enums.js'
import { resolvePackageIncludes } from '../shaders/src/portable/includes.js'

const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const hasOwn = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key))
const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)

function setOwnProperty(obj, key, value) {
    Object.defineProperty(obj, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    })
}

function isDirectory(targetPath) {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function isRegularFile(targetPath) {
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

function resolveContainedPath(baseDir, relPath) {
    if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
        return null
    }
    const root = path.resolve(baseDir)
    const resolved = path.resolve(root, relPath)
    const rel = path.relative(root, resolved)
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        return null
    }
    return resolved
}

function formatDiagnostic(value) {
    if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
    if (typeof value === 'bigint') return `${value}n`
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

function is3dGeneratorDef(def) {
    return Boolean(ownProp(def, 'outputTex3d') || ownProp(def, 'outputGeo') || ownProp(def, 'textures3d'))
}

function is3dConsumerDef(def) {
    const rawPasses = ownProp(def, 'passes')
    const passes = Array.isArray(rawPasses)
        ? rawPasses
        : isPlainObject(rawPasses)
            ? Object.values(rawPasses)
            : []
    for (let i = 0; i < passes.length; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const pass = passes[i]
        const passInputs = ownProp(pass, 'inputs')
        if (!isPlainObject(passInputs)) continue
        for (const v of Object.values(passInputs)) {
            if (v === 'inputTex3d' || v === 'inputGeo') return true
        }
    }
    return false
}

/**
 * Build a deterministic test DSL for checking an `exact` or `overlap` effect.
 */
export function buildTilingCheckDsl(effectId, instance) {
    if (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0')) {
        throw new TypeError('effectId must be a non-empty string without NUL bytes')
    }
    if (!isPlainObject(instance)) {
        throw new TypeError(`effect definition for '${effectId}' must be an object`)
    }
    const func = ownProp(instance, 'func')
    if (typeof func !== 'string' || !func.trim() || func.includes('\0')) {
        throw new TypeError(`effect definition for '${effectId}' must declare a non-empty func without NUL bytes`)
    }
    const parts = effectId.split('/')
    if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
        throw new TypeError(`effectId must be a 'namespace/name' string: ${effectId}`)
    }
    const [ns] = parts

    if (effectId === 'synth/remap') {
        return [
            'search synth',
            'testPattern(pattern: uvMap).write(o1)',
            'remap(zoneCount: 1, zone0_count: 4, zone0_v0: [0.08, 0.12, 0.85, 0.12], zone0_v1: [0.85, 0.72, 0.08, 0.72], zone0_alpha: 1, zone0Tex: read(o1), smoothEdge: 0, bgColor: #102030, bgAlpha: 1).write(o0)',
            'render(o0)',
        ].join('\n')
    }
    if (effectId === 'filter/grade') {
        return `search synth, filter\ntestPattern(pattern: uvMap).grade(vignetteAmount: 60).write(o0)\nrender(o0)`
    }
    if (effectId === 'filter/text') {
        return `search synth, filter\ntestPattern(pattern: uvMap).text(matteOpacity: 0).write(o0)\nrender(o0)`
    }
    if (effectId === 'mixer/channelCombine') {
        return `search synth, mixer\ntestPattern(pattern: uvMap).write(o1)\ntestPattern(pattern: checkerboard).write(o2)\nchannelCombine(rTex: read(o1), gTex: read(o2), bTex: read(o1)).write(o0)\nrender(o0)`
    }
    if (effectId === 'mixer/mashup') {
        return `search synth, mixer\ntestPattern(pattern: uvMap).write(o1)\ntestPattern(pattern: checkerboard).write(o2)\nmashup(baseTex: read(o1), layer0Tex: read(o2)).write(o0)\nrender(o0)`
    }
    if (ns === 'synth3d' || is3dGeneratorDef(instance)) {
        if (is3dConsumerDef(instance)) {
            return `search synth3d, filter3d, render\nnoise3d(volumeSize: x32).${func}().renderLit3d().write(o0)\nrender(o0)`
        }
        const size = Object.hasOwn(ownProp(instance, 'globals') ?? {}, 'volumeSize') ? 'volumeSize: x32' : ''
        return `search ${ns}, render\n${func}(${size}).renderLit3d().write(o0)\nrender(o0)`
    }
    if (is3dConsumerDef(instance)) {
        if (ns === 'render') {
            return `search synth3d, render\nnoise3d(volumeSize: x32).${func}().write(o0)\nrender(o0)`
        }
        return `search synth3d, ${ns}, render\nnoise3d(volumeSize: x32).${func}().renderLit3d().write(o0)\nrender(o0)`
    }
    if (isStarterEffect({ instance })) {
        return `search ${ns}\n${func}().write(o0)\nrender(o0)`
    }
    const rawGlobals = ownProp(instance, 'globals')
    const globals = isPlainObject(rawGlobals) ? rawGlobals : {}
    if (ns === 'mixer' || Object.values(globals).some(g => ownProp(g, 'type') === 'surface')) {
        const surfaceParam = Object.entries(globals).find(([, g]) => ownProp(g, 'type') === 'surface')?.[0]
        if (surfaceParam) {
            return `search synth, ${ns}\ntestPattern(pattern: uvMap).write(o1)\ntestPattern(pattern: checkerboard).${func}(${surfaceParam}: read(o1)).write(o0)\nrender(o0)`
        }
    }
    return `search synth, ${ns}\ntestPattern(pattern: uvMap).${func}().write(o0)\nrender(o0)`
}

async function registerCatalogForTilingCheck(repoRoot) {
    const catalog = await readPortableCatalog({ effectsRoot: path.join(repoRoot, 'shaders/effects') })
    const renderer = new CanvasRenderer()
    const starterOps = []
    const byId = new Map()

    for (const entry of catalog) {
        const modPath = path.join(repoRoot, 'shaders/effects', entry.effectId, 'definition.js')
        if (!isRegularFile(modPath)) continue
        const { default: exported } = await import(pathToFileURL(modPath).href)
        const instance = typeof exported === 'function' ? new exported() : exported
        const [namespace] = entry.effectId.split('/')
        const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
        if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
        if (isStarterEffect({ instance })) {
            starterOps.push(`${namespace}.${instance.func}`)
            if (namespace === 'synth' || namespace === 'synth3d' || namespace === 'mixer') starterOps.push(instance.func)
        }
        byId.set(entry.effectId, { ...entry, instance, namespace, func: instance.func })
    }
    registerStarterOps(starterOps)
    return { catalog, byId }
}

/**
 * Static declaration + state/history inference + overlap computation check
 * across all catalog effects (pure CPU, no browser).
 */
export async function checkCatalogTilingDeclarations(repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('checkCatalogTilingDeclarations requires a non-empty repoRoot path without NUL bytes')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`checkCatalogTilingDeclarations requires an existing repoRoot directory: ${repoRoot}`)
    }
    const { catalog, byId } = await registerCatalogForTilingCheck(repoRoot)
    const checkedEffects = []
    const declarationFailures = {}
    const summary = { exact: [], overlap: [], none: [] }

    for (const entry of catalog) {
        const id = entry.effectId
        checkedEffects.push(id)
        const info = byId.get(id)
        if (!info) {
            setOwnProperty(declarationFailures, id, ['missing effect instance'])
            continue
        }
        const def = info.instance
        const errs = []

        if (def.tiling === undefined) {
            errs.push('missing required catalog tiling declaration')
        } else {
            for (const d of validateTilingDeclaration(def)) {
                errs.push(`${d.path}: ${d.message}`)
            }
            const inferred = inferEffectTilingRestrictions(def)
            if (inferred.requiresNone && def.tiling !== 'none') {
                errs.push(`state/history contradiction: declared '${def.tiling}' but ${inferred.reasons.join('; ')}`)
            }
        }

        if (errs.length === 0) {
            summary[def.tiling].push(id)
            if (def.tiling === 'exact' || def.tiling === 'overlap') {
                const dsl = buildTilingCheckDsl(id, def)
                const compiled = compile(dsl)
                const compileErrors = (compiled.diagnostics || []).filter(d => d.severity === 'error')
                if (compileErrors.length > 0) {
                    errs.push(`test DSL compile error: ${compileErrors.map(d => `${d.code}: ${d.message}`).join('; ')}`)
                } else {
                    const ov = computeProgramOverlap(compiled, { renderScale: 1 })
                    if (!ov.canTile || !Number.isInteger(ov.overlap) || ov.overlap < 0) {
                        errs.push(`computeProgramOverlap failed for ${def.tiling} effect: ${JSON.stringify(ov.blockers)}`)
                    }
                    if (def.tiling === 'exact' && ov.overlap !== 0) {
                        errs.push(`exact effect reported non-zero overlap ${ov.overlap}`)
                    }
                }
            }
        }

        if (errs.length > 0) setOwnProperty(declarationFailures, id, errs)
    }

    checkedEffects.sort(compareIds)
    const failingDeclarations = Object.keys(declarationFailures).sort(compareIds)
    return {
        checkedEffects,
        failingDeclarations,
        declarationFailures,
        summary,
        byId,
    }
}

function isPixelBuffer(value) {
    return Array.isArray(value) || (types.isTypedArray(value) &&
        !types.isBigInt64Array(value) && !types.isBigUint64Array(value))
}

export function comparePixels(a, b) {
    if (!isPixelBuffer(a) || !isPixelBuffer(b)) {
        throw new TypeError('comparePixels requires array or typed-array pixel buffers')
    }
    if ((ArrayBuffer.isView(a) && a.buffer?.detached) || (ArrayBuffer.isView(b) && b.buffer?.detached)) {
        throw new TypeError('comparePixels requires attached pixel buffers')
    }
    if (a.length !== b.length) return { count: Math.max(a.length, b.length), max: 255 }
    let count = 0
    let max = 0
    const aIsArray = Array.isArray(a)
    const bIsArray = Array.isArray(b)
    for (let i = 0; i < a.length; i++) {
        const av = aIsArray && !Object.hasOwn(a, i) ? undefined : a[i]
        const bv = bIsArray && !Object.hasOwn(b, i) ? undefined : b[i]
        if (typeof av !== 'number' || typeof bv !== 'number' || !Number.isFinite(av) || !Number.isFinite(bv)) {
            throw new RangeError(`Non-finite pixel channel sample at index ${i}`)
        }
        const diff = Math.abs(av - bv)
        if (diff > 0) {
            count++
            if (diff > max) max = diff
        }
    }
    return { count, max }
}

export function selectTilingEffects(summary, requested) {
    const eligible = new Set([...summary.exact, ...summary.overlap])
    const selected = requested ? new Set(requested) : eligible
    if (!selected.size) throw new Error('No tileable effects selected')
    for (const id of selected) {
        if (!eligible.has(id)) throw new Error(`Unknown or non-tileable effect: ${id}`)
    }
    return [...selected].sort(compareIds)
}

export function assertTilingPageClean(backend, errors) {
    if (errors.length) throw new Error(`${backend} tiling page: ${errors.join('; ')}`)
}

/**
 * Dual-backend GPU tiled-vs-single check over all `exact` and `overlap`
 * catalog effects (or a requested subset), plus the required WGSL `tileOffset`
 * mutation fixture check.
 */
export async function checkCatalogTilingRender(repoRoot = REPO_ROOT, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('checkCatalogTilingRender requires a non-empty repoRoot path without NUL bytes')
    }
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('checkCatalogTilingRender options must be a plain object')
    }
    const safeOptions = options && typeof options === 'object' ? options : {}
    const rawEffects = ownProp(safeOptions, 'effects')
    let validatedEffects = null
    if (rawEffects !== undefined && rawEffects !== null) {
        if (!Array.isArray(rawEffects)) {
            throw new TypeError('checkCatalogTilingRender options.effects must be an array')
        }
        validatedEffects = []
        for (let i = 0; i < rawEffects.length; i++) {
            const id = Object.hasOwn(rawEffects, i) ? rawEffects[i] : undefined
            if (typeof id !== 'string' || !id.trim() || id.includes('\0')) {
                throw new TypeError('checkCatalogTilingRender options.effects entries must be non-empty strings without NUL bytes')
            }
            validatedEffects.push(id)
        }
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`checkCatalogTilingRender requires an existing repoRoot directory: ${repoRoot}`)
    }
    const staticReport = await checkCatalogTilingDeclarations(repoRoot)
    if (staticReport.failingDeclarations.length > 0) {
        return {
            ...staticReport,
            failingEffects: staticReport.failingDeclarations,
            failuresByEffect: staticReport.declarationFailures,
            wgslMutationPassed: false,
        }
    }

    const candidates = selectTilingEffects(staticReport.summary, validatedEffects)

    const harnessPath = path.join(repoRoot, 'vendor/shade-mcp/harness/index.js')
    if (!isRegularFile(harnessPath)) {
        throw new Error(`checkCatalogTilingRender requires a regular shade-mcp harness file: ${harnessPath}`)
    }
    process.env.SHADE_PROJECT_ROOT = repoRoot
    process.env.SHADE_EFFECTS_DIR = path.join(repoRoot, 'shaders/effects')
    const { acquireServer, releaseServer } = await import(pathToFileURL(harnessPath).href)
    const baseUrl = await acquireServer(undefined, repoRoot, process.env.SHADE_EFFECTS_DIR)
    let browser

    const failuresByEffect = {}
    let wgslMutationPassed = false

    try {
        browser = await launchShaderTestBrowser()
        for (const backend of ['webgl2', 'webgpu']) {
            const page = await browser.newPage({ viewport: { width: 256, height: 256 } })
            const pageErrors = []
            page.on('pageerror', e => pageErrors.push(e.message))
            page.on('console', m => {
                if (isReadbackPerformanceWarning(m.type(), m.text())) return
                if (m.type() === 'error') pageErrors.push(m.text())
            })
            try {
                await page.goto(`${baseUrl}/shaders/effects/manifest.json`)
                await page.setContent('<link rel="icon" href="data:,">')
                await page.evaluate(async ({ baseUrl, backend }) => {
                    const { CanvasRenderer, computeClampedTileLayout } = await import(`${baseUrl}/shaders/src/index.js`)
                    const { disposeCaseRenderer } = await import(`${baseUrl}/shaders/tests/framing-corpus-lifecycle.mjs`)
                    window.__computeClampedTileLayout = computeClampedTileLayout
                    window.__makeRenderer = async (w, h, effects) => {
                        const canvas = document.createElement('canvas')
                        canvas.width = w
                        canvas.height = h
                        document.body.appendChild(canvas)
                        const renderer = new CanvasRenderer({
                            canvas,
                            width: w,
                            height: h,
                            basePath: `${baseUrl}/shaders`,
                            preferWebGPU: backend === 'webgpu',
                        })
                        try {
                            await renderer.loadManifest()
                            await renderer.loadEffects(effects)
                            return renderer
                        } catch (error) {
                            await disposeCaseRenderer(renderer, backend)
                            throw error
                        }
                    }
                    window.__uploadMediaOrText = (renderer, fullW, fullH) => {
                        const steps = renderer.getMediaSteps?.() || []
                        for (const step of steps) {
                            const c = document.createElement('canvas')
                            c.width = fullW
                            c.height = fullH
                            const ctx = c.getContext('2d')
                            ctx.fillStyle = '#cc2233'
                            ctx.fillRect(0, 0, fullW / 2, fullH)
                            ctx.fillStyle = '#22bb44'
                            ctx.fillRect(fullW / 2, 0, fullW / 2, fullH / 2)
                            ctx.fillStyle = '#2255dd'
                            ctx.fillRect(fullW / 2, fullH / 2, fullW / 2, fullH / 2)
                            renderer.updateTextureFromSource(step.textureId, c, { flipY: true })
                        }
                    }
                    window.__readSurface = async (renderer) => {
                        await renderer.render(0)
                        await renderer.render(0)
                        await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone?.()
                        const surf = renderer.pipeline.surfaces.get('o0')
                        const pixels = await renderer.pipeline.backend.readPixels(surf.read)
                        return {
                            width: pixels.width,
                            height: pixels.height,
                            data: Array.from(pixels.data),
                            backend: renderer.pipeline.backend.getName().toLowerCase(),
                        }
                    }
                    window.__runTiledComparison = async ({ dsl, effects, full, tile, overlap, shaderOverrides }) => {
                        const referenceRenderer = await window.__makeRenderer(full, full, effects)
                        try {
                            await referenceRenderer.compile(dsl, shaderOverrides ? { shaderOverrides } : undefined)
                            referenceRenderer.stop()
                            referenceRenderer.clearTileRegion()
                            window.__uploadMediaOrText(referenceRenderer, full, full)
                            const reference = await window.__readSurface(referenceRenderer)

                            const layout = window.__computeClampedTileLayout(full, full, tile, tile, overlap)
                            const stitched = new Array(full * full * 4).fill(0)
                            for (const t of layout) {
                                const tileRenderer = await window.__makeRenderer(t.renderWidth, t.renderHeight, effects)
                                try {
                                    await tileRenderer.compile(dsl, shaderOverrides ? { shaderOverrides } : undefined)
                                    tileRenderer.stop()
                                    tileRenderer.setTileRegion({
                                        offset: [t.offsetX, t.offsetY],
                                        fullResolution: [full, full],
                                        renderScale: 1,
                                    })
                                    window.__uploadMediaOrText(tileRenderer, full, full)
                                    const out = await window.__readSurface(tileRenderer)
                                    // Readback rows run top-first; tile offsets count from bottom-left.
                                    for (let ry = 0; ry < t.regionHeight; ry++) {
                                        const globalBottomY = t.regionY + ry
                                        const fullTopRow = full - 1 - globalBottomY
                                        const tileLocalBottomY = t.cropY + ry
                                        const tileTopRow = t.renderHeight - 1 - tileLocalBottomY
                                        for (let rx = 0; rx < t.regionWidth; rx++) {
                                            const srcIdx = (tileTopRow * t.renderWidth + (t.cropX + rx)) * 4
                                            const dstIdx = (fullTopRow * full + (t.regionX + rx)) * 4
                                            stitched[dstIdx] = out.data[srcIdx]
                                            stitched[dstIdx + 1] = out.data[srcIdx + 1]
                                            stitched[dstIdx + 2] = out.data[srcIdx + 2]
                                            stitched[dstIdx + 3] = out.data[srcIdx + 3]
                                        }
                                    }
                                } finally {
                                    await disposeCaseRenderer(tileRenderer, backend)
                                }
                            }
                            return { reference, stitched }
                        } finally {
                            await disposeCaseRenderer(referenceRenderer, backend)
                        }
                    }
                }, { baseUrl, backend })

                for (const id of candidates) {
                    const info = staticReport.byId.get(id)
                    const dsl = buildTilingCheckDsl(id, info.instance)
                    const ov = computeProgramOverlap(dsl, { renderScale: 1 })
                    const overlap = ov.overlap ?? 0
                    const tile = overlap >= 48 ? 128 : 64
                    const full = tile * 2
                    const loadList = [...new Set([
                        id,
                        'synth/testPattern',
                        'synth3d/noise3d',
                        'render/renderLit3d',
                    ])]
                    try {
                        const res = await page.evaluate(args => window.__runTiledComparison(args), {
                            dsl,
                            effects: loadList,
                            full,
                            tile,
                            overlap,
                        })
                        if (res.reference.backend !== backend) {
                            throw new Error(`requested ${backend}, got ${res.reference.backend}`)
                        }
                        const diff = comparePixels(res.stitched, res.reference.data)
                        if (diff.count > 0) {
                            if (!hasOwn(failuresByEffect, id)) failuresByEffect[id] = []
                            failuresByEffect[id].push(`${backend}: ${diff.count} channel values differ (max ${diff.max}, overlap=${overlap})`)
                        }
                    } catch (err) {
                        if (!hasOwn(failuresByEffect, id)) failuresByEffect[id] = []
                        const message = typeof err?.message === 'string' && err.message ? err.message : formatDiagnostic(err)
                        failuresByEffect[id].push(`${backend}: ${message}`)
                    }
                }

                // Required mutation fixture: ignoring tileOffset on WGSL must fail WebGPU.
                if (backend === 'webgpu') {
                    const noiseDefPath = path.join(repoRoot, 'shaders/effects/synth/noise/definition.json')
                    if (!isRegularFile(noiseDefPath)) {
                        throw new Error(`WGSL tileOffset mutation requires a regular definition file: ${noiseDefPath}`)
                    }
                    const noiseDef = JSON.parse(fs.readFileSync(noiseDefPath, 'utf8'))
                    const wgslPath = path.join(repoRoot, 'shaders/effects/synth/noise/wgsl/noise.wgsl')
                    if (!isRegularFile(wgslPath)) {
                        throw new Error(`WGSL tileOffset mutation requires a regular WGSL file: ${wgslPath}`)
                    }
                    let wgslSrc = fs.readFileSync(wgslPath, 'utf8')
                    const rawIncludes = ownProp(noiseDef, 'includes')
                    const declaredIncludes = []
                    if (Array.isArray(rawIncludes)) {
                        for (let i = 0; i < rawIncludes.length; i++) {
                            if (!Object.hasOwn(rawIncludes, i)) continue
                            const inc = rawIncludes[i]
                            if (typeof inc === 'string' && inc.endsWith('.wgsl')) {
                                declaredIncludes.push(inc)
                            }
                        }
                    }
                    if (declaredIncludes.length > 0) {
                        const shadersRoot = path.join(repoRoot, 'shaders')
                        const fileMap = new Map()
                        for (const incPath of declaredIncludes) {
                            const resolvedIncPath = resolveContainedPath(shadersRoot, incPath)
                            if (!resolvedIncPath || !isRegularFile(resolvedIncPath)) {
                                throw new Error(`WGSL tileOffset mutation requires a regular include file inside shaders/: ${incPath}`)
                            }
                            fileMap.set(incPath, fs.readFileSync(resolvedIncPath))
                        }
                        const resolved = resolvePackageIncludes({
                            stageEntries: [{ stagePath: 'wgsl/noise.wgsl', language: 'wgsl', source: wgslSrc }],
                            declaredIncludes,
                            fileMap,
                        })
                        if (resolved.diagnostics.length > 0) {
                            throw new Error(`WGSL tileOffset mutation include expansion failed: ${resolved.diagnostics.map(d => d.message).join('; ')}`)
                        }
                        wgslSrc = resolved.expandedByStagePath.get('wgsl/noise.wgsl')
                    }
                    const tileOffsetDecl = /\blet\s+tileOffset\s*=\s*uniforms\.data\[\d+\]\.xy;/
                    const mutatedWgsl = wgslSrc.replace(tileOffsetDecl, 'let tileOffset = vec2<f32>(0.0, 0.0);')
                    if (mutatedWgsl === wgslSrc) {
                        throw new Error('WGSL tileOffset mutation did not alter synth/noise WGSL source')
                    }
                    const dsl = 'search synth\nnoise().write(o0)\nrender(o0)'
                    const mutRes = await page.evaluate(args => window.__runTiledComparison(args), {
                        dsl,
                        effects: ['synth/noise'],
                        full: 128,
                        tile: 64,
                        overlap: 0,
                        shaderOverrides: { 0: { noise: { wgsl: mutatedWgsl } } },
                    })
                    const diff = comparePixels(mutRes.stitched, mutRes.reference.data)
                    if (diff.count === 0) {
                        throw new Error('WGSL tileOffset mutation unexpectedly passed on WebGPU')
                    }
                    wgslMutationPassed = true
                }
            } finally {
                await page.close()
            }
            assertTilingPageClean(backend, pageErrors)
        }
    } finally {
        try {
            if (browser) await browser.close()
        } finally {
            await releaseServer()
        }
    }

    const failingEffects = Object.keys(failuresByEffect).sort(compareIds)
    return {
        ...staticReport,
        checkedRenderEffects: candidates,
        failingEffects,
        failuresByEffect,
        wgslMutationPassed,
    }
}

export function parseTilingArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseTilingArgs requires an argument array')
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('parseTilingArgs requires string arguments')
        }
    }
    let staticOnly = false
    let writeExpected = false
    let skipGitCheck = false
    let effects = null

    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === '--static-only') {
            if (staticOnly) {
                throw new Error('Duplicate argument: --static-only')
            }
            staticOnly = true
        } else if (arg === '--write-expected') {
            if (writeExpected) {
                throw new Error('Duplicate argument: --write-expected')
            }
            writeExpected = true
        } else if (arg === '--skip-git-check') {
            if (skipGitCheck) {
                throw new Error('Duplicate argument: --skip-git-check')
            }
            skipGitCheck = true
        } else if (arg === '--effects' || arg.startsWith('--effects=')) {
            let raw
            if (arg === '--effects') {
                i += 1
                if (i < args.length) {
                    raw = args[i]
                }
            } else {
                raw = arg.slice('--effects='.length)
            }
            if (typeof raw !== 'string' || !raw.trim() || raw.startsWith('-')) {
                throw new Error('--effects requires a comma-separated list of effect IDs')
            }
            if (raw.includes('\0')) {
                throw new Error('--effects values must be without NUL bytes')
            }
            const parsed = raw.split(',').map(s => s.trim())
            if (parsed.length === 0 || parsed.some(s => s.length === 0)) {
                throw new Error('--effects requires a non-empty comma-separated list without empty entries')
            }
            if (parsed.some(s => s.startsWith('-'))) {
                throw new Error('--effects entries must not start with a flag prefix')
            }
            effects = effects ? [...effects, ...parsed] : parsed
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }

    if (writeExpected && effects) {
        throw new Error('--write-expected cannot be combined with --effects')
    }
    if (staticOnly && (writeExpected || effects)) {
        throw new Error('--static-only cannot be combined with --write-expected or --effects')
    }

    return { staticOnly, writeExpected, skipGitCheck, effects }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    let parsed
    try {
        parsed = parseTilingArgs(process.argv.slice(2))
    } catch (err) {
        console.error(`ERROR: ${typeof err?.message === 'string' && err.message ? err.message : formatDiagnostic(err)}`)
        process.exit(2)
    }
    const { staticOnly, writeExpected, skipGitCheck, effects } = parsed

    if (staticOnly) {
        const report = await checkCatalogTilingDeclarations(REPO_ROOT)
        if (report.failingDeclarations.length > 0) {
            console.error(`FAIL: ${report.failingDeclarations.length} tiling declaration/inference failure(s):`)
            for (const id of report.failingDeclarations) {
                console.error(`  - ${id}: ${report.declarationFailures[id].join('; ')}`)
            }
            process.exit(1)
        }
        console.log(
            `PASS (static): checked ${report.checkedEffects.length} effects ` +
            `(exact=${report.summary.exact.length}, overlap=${report.summary.overlap.length}, none=${report.summary.none.length})`
        )
        process.exit(0)
    }

    const report = await checkCatalogTilingRender(REPO_ROOT, { effects })

    if (writeExpected) {
        const wavesPath = path.join(REPO_ROOT, W25_WAVES_RELATIVE)
        const waves = readW25Waves(REPO_ROOT)
        if (!isPlainObject(waves)) {
            console.error(`FAIL: missing or invalid wave file at ${W25_WAVES_RELATIVE}`)
            process.exit(1)
        }
        const existingExpected = ownProp(waves, 'expectedFailures')
        waves.expectedFailures = {
            ...(isPlainObject(existingExpected) ? existingExpected : {}),
            tiling: report.failingEffects,
        }
        fs.writeFileSync(wavesPath, `${JSON.stringify(waves, null, 2)}\n`)
        console.log(`Wrote expectedFailures.tiling (${report.failingEffects.length} IDs) to ${W25_WAVES_RELATIVE}`)
        for (const id of report.failingEffects) {
            console.log(`  - ${id}: ${report.failuresByEffect[id].join('; ')}`)
        }
        process.exit(0)
    }

    if (report.failingDeclarations.length > 0) {
        console.error(`FAIL: ${report.failingDeclarations.length} tiling declaration/inference failure(s):`)
        for (const id of report.failingDeclarations) {
            console.error(`  - ${id}: ${report.declarationFailures[id].join('; ')}`)
        }
        process.exit(1)
    }

    if (!report.wgslMutationPassed) {
        console.error('FAIL: WGSL tileOffset mutation fixture did not trigger failure')
        process.exit(1)
    }

    if (effects) {
        if (report.failingEffects.length > 0) {
            console.error(`FAIL: ${report.failingEffects.length} effect(s) failed tiled-vs-single parity:`)
            for (const id of report.failingEffects) {
                console.error(`  - ${id}: ${report.failuresByEffect[id].join('; ')}`)
            }
            process.exit(1)
        }
        console.log(`PASS: ${report.checkedRenderEffects.length} requested effect(s) matched tiled-vs-single on both backends`)
        process.exit(0)
    }

    const ratchetProblems = await validateW25Ratchet(REPO_ROOT, {
        checkFailures: { tiling: report.failingEffects },
        skipGitCheck,
    })
    if (ratchetProblems.length > 0) {
        console.error('FAIL: tiling check failed ratchet validation:')
        for (const err of ratchetProblems) {
            console.error(`  - ${err}`)
            const idMatch = /^tiling: (\S+) failed/.exec(err)
            if (idMatch && hasOwn(report.failuresByEffect, idMatch[1])) {
                for (const detail of report.failuresByEffect[idMatch[1]]) {
                    console.error(`      ${detail}`)
                }
            }
        }
        process.exit(1)
    }

    console.log(
        `PASS: checked ${report.checkedEffects.length} effects ` +
        `(${report.checkedRenderEffects.length} rendered on both backends, ` +
        `${report.failingEffects.length} in expectedFailures.tiling, WGSL tileOffset mutation verified)`
    )
}
