#!/usr/bin/env node
/**
 * W26 Section 4 GPU resource lifecycle gate (100 compile/render/dispose cycles).
 *
 * Usage:
 *   node shaders/tests/run_scene_composition_resources.mjs --backend webgl2 --cycles=100
 *   node shaders/tests/run_scene_composition_resources.mjs --backend webgpu --cycles=100
 */
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    REPO_ROOT,
    isRenderableFixture,
    parseRunnerArgs,
    withSceneBrowser,
    openCleanPage
} from './scene-composition-harness.mjs'

import { FORWARD_MIRROR, PHASE_TWO_EXPORT } from './run_scene_composition_exports.mjs'

export function phaseTwoLifecycleCases() {
    return [
        {
            dsl: PHASE_TWO_EXPORT,
            refused: PHASE_TWO_EXPORT.replace('layout: "grid"', 'layout: "invalid"'),
            diagnostic: 'Unknown scatter() layout'
        },
        {
            dsl: FORWARD_MIRROR,
            refused: FORWARD_MIRROR.replace('mode: "add"', 'mode: "invalid"'),
            diagnostic: 'blend() mode must be'
        }
    ]
}

const FIXTURES_DIR = path.join(REPO_ROOT, 'shaders/tests/fixtures/scene-composition')

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return Object.prototype.toString.call(value)
    }
}

function collectionSize(col, name) {
    if (col === undefined || col === null) return 0
    if (typeof col !== 'object' || Array.isArray(col)) {
        throw new TypeError(`computeResourceSnapshot backend.${name} must be a Map or collection object`)
    }
    const size = (col instanceof Map || col instanceof Set)
        ? col.size
        : (Object.hasOwn(col, 'size') ? col.size : 0)
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
        throw new RangeError(`computeResourceSnapshot backend.${name}.size must be a non-negative safe integer (got ${formatVal(size)})`)
    }
    return size
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

export function formatBytesPerPixel(fmt) {
    if (fmt === undefined || fmt === null) return 4
    if (typeof fmt !== 'string' || fmt.includes('\0')) {
        throw new TypeError(`formatBytesPerPixel format must be a string without NUL bytes (got ${formatVal(fmt)})`)
    }
    if (fmt === 'rgba32f' || fmt === 'rgba32float') return 16
    if (fmt === 'rgba16f' || fmt === 'rgba16float') return 8
    if (fmt === 'rg16f' || fmt === 'r32f' || fmt === 'r32float') return 4
    return 4
}

export function computeResourceSnapshot(backend) {
    if (!isPlainObject(backend)) {
        throw new TypeError('computeResourceSnapshot requires a backend object')
    }
    let textureBytes = 0
    const textures = ownProp(backend, 'textures')
    if (textures !== undefined && textures !== null) {
        if (typeof textures !== 'object' || Array.isArray(textures) || typeof textures.values !== 'function') {
            throw new TypeError('computeResourceSnapshot backend.textures must be a collection with values()')
        }
        const valuesIter = textures.values()
        if (!valuesIter || typeof valuesIter[Symbol.iterator] !== 'function') {
            throw new TypeError('computeResourceSnapshot backend.textures.values() must return an iterable')
        }
        for (const tex of valuesIter) {
            if (!isPlainObject(tex)) {
                throw new TypeError('computeResourceSnapshot texture entry must be an object')
            }
            const w = ownProp(tex, 'width') ?? ownProp(tex, 'size') ?? 0
            const h = ownProp(tex, 'height') ?? ownProp(tex, 'size') ?? 0
            if (typeof w !== 'number' || !Number.isSafeInteger(w) || w < 0 || typeof h !== 'number' || !Number.isSafeInteger(h) || h < 0) {
                throw new RangeError(`Invalid texture dimensions: width=${formatVal(w)}, height=${formatVal(h)}`)
            }
            const faces = ownProp(tex, 'cube') || ownProp(tex, 'isCube') ? 6 : 1
            const bytes = w * h * faces * formatBytesPerPixel(ownProp(tex, 'format'))
            if (!Number.isSafeInteger(bytes)) {
                throw new RangeError('textureBytes entry exceeds MAX_SAFE_INTEGER')
            }
            textureBytes += bytes
            if (!Number.isSafeInteger(textureBytes)) {
                throw new RangeError('textureBytes total exceeds MAX_SAFE_INTEGER')
            }
        }
    }
    return {
        textures: collectionSize(textures, 'textures'),
        textureBytes,
        programs: collectionSize(ownProp(backend, 'programs'), 'programs'),
        uniformBuffers: collectionSize(ownProp(backend, 'uniformBuffers'), 'uniformBuffers'),
        fbos: collectionSize(ownProp(backend, 'fbos'), 'fbos'),
        mrtAttachments: collectionSize(ownProp(backend, 'mrtAttachments'), 'mrtAttachments'),
        depthBuffers: collectionSize(ownProp(backend, 'depthBuffers'), 'depthBuffers'),
        pipelines: collectionSize(ownProp(backend, 'pipelines'), 'pipelines'),
        bindGroups: collectionSize(ownProp(backend, 'bindGroups'), 'bindGroups'),
        storageBuffers: collectionSize(ownProp(backend, 'storageBuffers'), 'storageBuffers')
    }
}

async function main() {
    const args = parseRunnerArgs(process.argv.slice(2))
    await withSceneBrowser(async ({ browser, port }) => {
    const { context, page, errors } = await openCleanPage(browser, port)
    try {
        const fixtureNames = (await fs.readdir(FIXTURES_DIR))
            .filter(isRenderableFixture)
            .sort()
        if (fixtureNames.length === 0) {
            throw new Error(`No renderable scene-composition fixtures found in ${FIXTURES_DIR}`)
        }
        const dsls = []
        for (const name of fixtureNames) {
            dsls.push(await fs.readFile(path.join(FIXTURES_DIR, name), 'utf8'))
        }

        const phaseTwo = phaseTwoLifecycleCases()
        dsls.push(...phaseTwo.map(entry => entry.dsl))
        const report = await page.evaluate(async ({ backend, cycles, dsls, phaseTwo }) => {
            const { CanvasRenderer } = await import('/shaders/src/renderer/canvas.js')
            const { extractEffectNamesFromDsl } = await import('/demo/shaders/lib/demo-ui.js')
            const { mat4 } = await import('/shaders/src/scene/math.js')

            const makeInstances = (count) => {
                const out = new Array(count)
                for (let k = 0; k < count; k++) {
                    const m = mat4.create()
                    m[12] = ((k % 32) - 16) * 0.25
                    m[13] = (Math.floor(k / 32) - 4) * 0.25
                    m[14] = -2.0
                    out[k] = {
                        worldMatrix: m,
                        baseColor: [0.3 + (k % 7) * 0.1, 0.5, 0.8],
                        metallic: 0.2,
                        roughness: 0.4,
                        indexPath: [k]
                    }
                }
                return out
            }

            const canvas = document.createElement('canvas')
            canvas.width = 96
            canvas.height = 96
            document.body.appendChild(canvas)

            const gpuErrors = []
            const renderer = new CanvasRenderer({
                canvas,
                width: 96,
                height: 96,
                basePath: '/dist', useBundles: true, bundlePath: '/dist/effects',
                preferWebGPU: backend === 'webgpu',
                onError: (err) => gpuErrors.push(err?.message || String(err))
            })
            await renderer.loadManifest()
            for (const dsl of dsls) {
                const needed = extractEffectNamesFromDsl(dsl, renderer.manifest)
                    .map(e => e.effectId)
                    .filter(id => !renderer.loadedEffects.has(id))
                if (needed.length > 0) await renderer.loadEffects(needed)
            }

            const formatBytesPerPixel = (fmt) => {
                if (fmt === 'rgba32f' || fmt === 'rgba32float') return 16
                if (fmt === 'rgba16f' || fmt === 'rgba16float') return 8
                if (fmt === 'rg16f' || fmt === 'r32f' || fmt === 'r32float') return 4
                return 4
            }

            let backendRef = null
            const countResources = () => {
                const b = backendRef || renderer.pipeline?.backend
                let textureBytes = 0
                if (b?.textures) {
                    for (const tex of b.textures.values()) {
                        const w = tex?.width ?? tex?.size ?? 0
                        const h = tex?.height ?? tex?.size ?? 0
                        if (typeof w !== 'number' || !Number.isFinite(w) || w < 0 || typeof h !== 'number' || !Number.isFinite(h) || h < 0) {
                            throw new RangeError(`Invalid texture dimensions: width=${String(w)}, height=${String(h)}`)
                        }
                        const faces = tex?.cube || tex?.isCube ? 6 : 1
                        textureBytes += w * h * faces * formatBytesPerPixel(tex?.format)
                        if (!Number.isFinite(textureBytes)) {
                            throw new RangeError('Non-finite textureBytes total')
                        }
                    }
                }
                return {
                    textures: b?.textures?.size ?? 0,
                    textureBytes,
                    programs: b?.programs?.size ?? 0,
                    uniformBuffers: b?.uniformBuffers?.size ?? 0,
                    fbos: b?.fbos?.size ?? 0,
                    mrtAttachments: b?.mrtAttachments?.size ?? 0,
                    depthBuffers: b?.depthBuffers?.size ?? 0,
                    pipelines: b?.pipelines?.size ?? 0,
                    bindGroups: b?.bindGroups?.size ?? 0,
                    storageBuffers: b?.storageBuffers?.size ?? 0
                }
            }

            const checkRefusal = async (source, diagnostic, time) => {
                const previous = renderer.sceneTree
                const before = JSON.stringify(countResources())
                let error
                try {
                    await renderer.compile(source)
                } catch (cause) { error = cause }
                if (!error?.message.includes(diagnostic) || !previous || renderer.sceneTree !== previous ||
                    JSON.stringify(countResources()) !== before) {
                    throw new Error('Expected refusal (' + diagnostic + ') with the active scene and resources intact: ' + error)
                }
                await renderer.render(time)
            }

            // Warm one pass over every fixture shape and record each fixture's
            // exact steady-state resource footprint (different fixtures have
            // different 2D/3D pre-scene pass counts that swapGraph allocates
            // and frees on switch).
            let realizedBackend = null
            const baselineByFixture = []
            const { loadSceneTriangles, instanceGeometry } = await import('/shaders/tests/helpers/scene-geometry.mjs')
            for (const dsl of dsls) {
                await renderer.compile(dsl)
                renderer.stop()
                if (!backendRef) {
                    backendRef = renderer.pipeline.backend
                    realizedBackend = backendRef.getName().toLowerCase()
                    if (realizedBackend !== backend) {
                        throw new Error(`Backend fallback forbidden: requested ${backend}, realized ${realizedBackend}`)
                    }
                    if (backendRef?.device) {
                        backendRef.device.addEventListener('uncapturederror', (ev) => {
                            gpuErrors.push(`webgpu uncapturederror: ${ev.error?.message || String(ev.error)}`)
                        })
                    }
                }
                if (!baselineByFixture.length) await loadSceneTriangles(renderer)
                const warmTemplate = renderer.sceneTree?.getById?.('instanced_template')
                if (warmTemplate) warmTemplate.instances = makeInstances(2)
                instanceGeometry(renderer)
                await renderer.render(0)
                if (dsl.includes('replicate(copies: 16385,')) {
                    await checkRefusal(dsl.replace('copies: 16385', 'copies: 65536'), '65535', 0)
                }
                renderer.sceneRenderer?.dispose?.()
                renderer._sceneRenderer = null
                baselineByFixture.push(countResources())
            }
            const endIdx = (cycles - 1) % dsls.length
            const baseline = baselineByFixture[endIdx]

            let midpoint = null
            const midCycle = Math.floor(cycles / 2)
            const instanceCounts = [2, 257, 2048]
            for (let i = 0; i < cycles; i++) {
                const idx = i % dsls.length
                await renderer.compile(dsls[idx])
                renderer.stop()
                const tmpl = renderer.sceneTree?.getById?.('instanced_template')
                instanceGeometry(renderer)
                if (tmpl) {
                    tmpl.instances = makeInstances(instanceCounts[i % instanceCounts.length])
                }
                const time = (i % 10) / 10
                await renderer.render(time)
                const candidate = phaseTwo.find(entry => entry.dsl === dsls[idx])
                if (candidate) await checkRefusal(candidate.refused, candidate.diagnostic, time)
                renderer.sceneRenderer.dispose()
                renderer._sceneRenderer = null
                const live = countResources()
                if (midpoint === null && i + 1 >= midCycle && idx === endIdx) midpoint = live
                const expected = baselineByFixture[idx]
                if (JSON.stringify(live) !== JSON.stringify(expected)) {
                    throw new Error(`Resource drift after cycle ${i + 1} (fixture ${idx}): ${JSON.stringify({ expected, live })}`)
                }
            }
            renderer.sceneRenderer?.dispose?.()
            renderer._sceneRenderer = null
            const afterCycles = countResources()

            await renderer.dispose()
            const afterDispose = countResources()
            return { realizedBackend, cycles, gpuErrors, baseline, midpoint, afterCycles, afterDispose }
        }, { backend: args.backend, cycles: args.cycles, dsls, phaseTwo })

        assert.equal(report.realizedBackend, args.backend)
        assert.deepEqual(report.gpuErrors, [], `GPU errors: ${JSON.stringify(report.gpuErrors)}`)
        assert.deepEqual(errors, [], `Page/console errors: ${JSON.stringify(errors)}`)
        assert.deepEqual(report.midpoint, report.baseline, 'midpoint resource counts and bytes must match baseline')
        assert.deepEqual(report.afterCycles, report.baseline, 'resource counts and bytes after cycles must match baseline')
        assert.equal(report.afterDispose.textures, 0, 'all textures freed on dispose')
        assert.equal(report.afterDispose.textureBytes, 0, 'all texture bytes freed on dispose')
        assert.equal(report.afterDispose.programs, 0, 'all programs freed on dispose')

        console.log(JSON.stringify({
            runner: 'run_scene_composition_resources',
            backend: report.realizedBackend,
            cycles: report.cycles,
            baseline: report.baseline,
            midpoint: report.midpoint,
            afterCycles: report.afterCycles,
            afterDispose: report.afterDispose
        }, null, 2))
    } finally {
        await context.close()
    }
    })
}

if (isDirectEntry()) {
    main().catch((err) => {
        console.error(formatVal(err?.stack || err?.message || err))
        process.exit(1)
    })
}
