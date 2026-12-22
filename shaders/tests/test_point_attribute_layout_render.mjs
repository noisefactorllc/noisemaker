#!/usr/bin/env node
/**
 * Versioned Typed-Point Attribute Layout — Dual-Backend GPU Acceptance Suite
 *
 * Exercises:
 * - Saving a live drawable typed point resource with `layout-v1-roundtrip`
 *   (built-in attributes plus two unknown custom attributes, `rgba32f` and
 *   `rgba8`, each with a non-zero `defaultValue`) into a Portable package and
 *   reopening it byte-for-byte in a fresh Node process.
 * - Replacing a live drawable resource with each `layout-mismatch` variant
 *   (changed attribute format, missing payload, payload of the wrong size,
 *   unsupported layout version, duplicate attribute name) plus custom-format
 *   mismatch and unknown top-level field: asserting named diagnostics and that
 *   prior `revision`, live GPU handle identity, live byte total, attribute
 *   bytes, and rendered pixels stay unchanged.
 * - Shared bounded-memory gate for replacement on both WebGL2
 *   and WebGPU: measuring padded bytes across object/order/view/target,
 *   testing `limit = required - 1` (refused untouched), `required` (admitted
 *   with simultaneous old + new peak), and `required + 1` (admitted), viewport
 *   resize, secondary view removal, and disposal with 0 surviving GPU handles.
 * - Realized-backend assertion with zero fallback, zero console/page/GPU
 *   validation errors, and independent analytic oracle checks prior to
 *   comparing WebGL2 and WebGPU results.
 *
 * Run: node --test shaders/tests/test_point_attribute_layout_render.mjs
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PNG } from 'pngjs'

import { packageEntries, zipEntries } from '../../scripts/package-portable.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import {
    CUSTOM_FLAGS_DEFAULT,
    CUSTOM_SIGNAL_DEFAULT,
    buildExtraLayoutNegativeVariants,
    buildLayoutMismatchVariants,
    buildLayoutV1RoundtripFixture,
} from './helpers/point-attribute-layout-fixtures.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const PACKAGE_MODULE_URL = pathToFileURL(path.join(root, 'shaders/src/portable/package.js')).href

const VIEWPORT_SIZE = 64
const MIGRATED_CAMERA = 'camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)'
const EMIT_BILLBOARD_DSL = [
    'search synth, render',
    MIGRATED_CAMERA,
    'solid(color: #ffffff).pointsEmit(stateSize: x64, layout: center).pointsBillboardRender(viewMode: perspective, blendMode: alpha, rotation: [0, 0, 0], translation: [0, 0, 0], pointSize: 32, shapeMode: square, depositOpacity: 100, density: 100, intensity: 0, inputIntensity: 0).write(o0)',
    'render(o0)',
].join('\n')

const REPLACEMENT_SIGNAL_DEFAULT = [3.25, -4.5, 5.75, 6.0]
const REPLACEMENT_FLAGS_DEFAULT = [41, 42, 43, 255]
const REPLACEMENT_SIGNAL_SLOT0 = [77.5, -88.25, 99.75, 111.0]
const REPLACEMENT_FLAGS_SLOT0 = [12, 34, 56, 200]

let baseUrl = null
let browser = null

test.before(async () => {
    baseUrl = await acquireServer(0, root, effectsDir)
    browser = await launchShaderTestBrowser()
})

test.after(async () => {
    if (browser) await browser.close()
    await releaseServer()
})

function serializeFileMap(fileMap) {
    return [...fileMap.entries()].map(([filePath, bytes]) => [filePath, Array.from(bytes)])
}

function arrayEquals(a, b) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false
    }
    return true
}

function writeFileMapToDir(dir, entries) {
    for (const [relPath, byteArr] of entries) {
        const dest = path.join(dir, ...relPath.split('/'))
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, Buffer.from(byteArr))
    }
}

function reopenZipInFreshProcess(zipPath, backend) {
    const script = `
        import fs from 'node:fs'
        import { fileMapFromZip, loadPortablePackage, packageFiles } from ${JSON.stringify(PACKAGE_MODULE_URL)}
        const zipBytes = new Uint8Array(fs.readFileSync(${JSON.stringify(zipPath)}))
        const unzipped = await fileMapFromZip(zipBytes)
        if (!unzipped.files || unzipped.diagnostics.length > 0) {
            throw new Error('unzip failed: ' + JSON.stringify(unzipped.diagnostics))
        }
        const loaded = loadPortablePackage(unzipped.files, { backend: ${JSON.stringify(backend)}, requirePointPayloads: true })
        if (!loaded.definition || loaded.diagnostics.length > 0) {
            throw new Error('load failed: ' + JSON.stringify(loaded.diagnostics))
        }
        const exported = packageFiles(loaded)
        const filesB64 = Object.fromEntries(
            [...exported.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([k, v]) => [k, Buffer.from(v).toString('base64')])
        )
        console.log(JSON.stringify({ layout: loaded.pointAttributeLayout, filesB64 }))
    `
    return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }))
}

async function openBackendPage(backend) {
    const page = await browser.newPage({ viewport: { width: VIEWPORT_SIZE, height: VIEWPORT_SIZE } })
    const errors = []
    page.on('pageerror', error => errors.push(`pageerror: ${error.message}`))
    page.on('console', message => {
        if (message.type() === 'error') errors.push(`console.error: ${message.text()}`)
    })
    await page.goto(`${baseUrl}/shaders/tests/blank.html`)
    await page.setContent(`<canvas width="${VIEWPORT_SIZE}" height="${VIEWPORT_SIZE}"></canvas>`)
    await page.evaluate(async ({ baseUrl, backend, size }) => {
        const mod = await import(`${baseUrl}/shaders/src/index.js`)
        window.nm = mod
        window.renderer = new mod.CanvasRenderer({
            canvas: document.querySelector('canvas'),
            width: size,
            height: size,
            basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`,
            preferWebGPU: backend === 'webgpu',
        })
        await window.renderer.loadManifest()
        await window.renderer.loadEffects(['synth/solid', 'render/pointsEmit', 'render/pointsBillboardRender'])
    }, { baseUrl, backend, size: VIEWPORT_SIZE })
    return { page, errors }
}

test('refused layout-mismatch replacement, round-trip persistence, and bounded-memory replacement on WebGL2 and WebGPU', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-point-layout-gpu-'))
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    // Initial drawable 64x64 fixture: opaque red center particle + 2 unknown custom attributes with non-zero defaults.
    const initialFixture = buildLayoutV1RoundtripFixture({
        width: 64,
        height: 64,
        capacity: 4000,
        objectId: 7,
        centerColor: [255, 0, 0, 255],
    })
    // Valid replacement 64x64 fixture: opaque green center particle + distinct unknown custom attribute defaults/bytes.
    const replacementFixture = buildLayoutV1RoundtripFixture({
        width: 64,
        height: 64,
        capacity: 4000,
        objectId: 9,
        centerColor: [0, 255, 0, 255],
        customSignalDefault: REPLACEMENT_SIGNAL_DEFAULT,
        customFlagsDefault: REPLACEMENT_FLAGS_DEFAULT,
        customSignalSlot0: REPLACEMENT_SIGNAL_SLOT0,
        customFlagsSlot0: REPLACEMENT_FLAGS_SLOT0,
    })

    const mismatchVariants = buildLayoutMismatchVariants(replacementFixture.files)
    const extraVariants = buildExtraLayoutNegativeVariants(replacementFixture.files, 64, 64)
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()

    const missingLiveFlagsFiles = new Map([...replacementFixture.files].map(([k, v]) => [k, new Uint8Array(v)]))
    missingLiveFlagsFiles.delete('assets/points-customFlags.bin')
    const missingLiveDef = JSON.parse(decoder.decode(missingLiveFlagsFiles.get('definition.json')))
    missingLiveDef.pointAttributeLayout.attributes = missingLiveDef.pointAttributeLayout.attributes.filter(a => a.name !== 'customFlags')
    missingLiveFlagsFiles.set('definition.json', encoder.encode(`${JSON.stringify(missingLiveDef, null, 2)}\n`))

    const renamedLiveFlagsFiles = new Map([...replacementFixture.files].map(([k, v]) => [k, new Uint8Array(v)]))
    const flagsBytesForRename = renamedLiveFlagsFiles.get('assets/points-customFlags.bin')
    renamedLiveFlagsFiles.delete('assets/points-customFlags.bin')
    renamedLiveFlagsFiles.set('assets/points-customFlagsRenamed.bin', flagsBytesForRename)
    const renamedLiveDef = JSON.parse(decoder.decode(renamedLiveFlagsFiles.get('definition.json')))
    const renamedEntry = renamedLiveDef.pointAttributeLayout.attributes.find(a => a.name === 'customFlags')
    renamedEntry.name = 'customFlagsRenamed'
    renamedEntry.asset = 'assets/points-customFlagsRenamed.bin'
    renamedLiveFlagsFiles.set('definition.json', encoder.encode(`${JSON.stringify(renamedLiveDef, null, 2)}\n`))

    const refusedPayloads = [
        ...mismatchVariants.map(v => ({
            name: v.name,
            expectedCode: v.expectedCode,
            entries: serializeFileMap(v.files),
        })),
        {
            name: 'unknown-top-level',
            expectedCode: 'unknown-field',
            entries: serializeFileMap(extraVariants.unknownTopLevel),
        },
        {
            name: 'custom-format-standalone-valid',
            expectedCode: 'attribute-format-mismatch',
            entries: serializeFileMap(extraVariants.customFormatStandaloneValid),
        },
        {
            name: 'missing-live-customFlags',
            expectedCode: 'missing-live-attribute',
            entries: serializeFileMap(missingLiveFlagsFiles),
        },
        {
            name: 'renamed-live-customFlags',
            expectedCode: 'missing-live-attribute',
            entries: serializeFileMap(renamedLiveFlagsFiles),
        },
    ]

    const initialEntries = serializeFileMap(initialFixture.files)
    const replacementEntries = serializeFileMap(replacementFixture.files)
    const backendResults = new Map()

    for (const backend of ['webgl2', 'webgpu']) {
        const { page, errors } = await openBackendPage(backend)
        try {
            // 1. Initialize drawable pointsEmit -> pointsBillboardRender resource from layout-v1-roundtrip,
            //    render initial red frame, export package from live GPU state, and capture canvas screenshot.
            const initResult = await page.evaluate(async ({ dsl, initialEntries }) => {
                const { GpuMemoryBudget, PointResource } = window.nm
                const r = window.renderer
                await r.compile(dsl)
                r.stop()
                await r.render(0)
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()

                const gpuBackend = r.pipeline.backend
                const realizedBackend = gpuBackend.getName().toLowerCase()
                const gpuValidationErrors = []
                const checkGlError = (phase) => {
                    if (!gpuBackend.gl) return
                    const gl = gpuBackend.gl
                    for (let err = gl.getError(); err !== gl.NO_ERROR; err = gl.getError()) {
                        gpuValidationErrors.push(`${phase}: gl.getError()=0x${err.toString(16)}`)
                    }
                }
                if (gpuBackend.device) {
                    gpuBackend.device.pushErrorScope('validation')
                }
                const budget = new GpuMemoryBudget({ limitBytes: Infinity })
                const fileMap = new Map(initialEntries.map(([k, arr]) => [k, new Uint8Array(arr)]))

                const points = await PointResource.fromPortablePackage(fileMap, {
                    id: 'layout_drawable_primary',
                    pipeline: r.pipeline,
                    budget,
                })
                await r.renderFrozenPointConsumers()

                const o0Initial = Array.from((await gpuBackend.readPixels(r.pipeline.surfaces.get('o0').read)).data)
                const exported = await points.exportToPortablePackage(fileMap, { chargeBudget: false })
                const exportedEntries = [...exported.files.entries()].map(([k, v]) => [k, Array.from(v)])
                checkGlError('initial-upload-and-export')
                if (gpuBackend.device) {
                    await gpuBackend.queue.onSubmittedWorkDone()
                    const wgpuErr = await gpuBackend.device.popErrorScope()
                    if (wgpuErr) gpuValidationErrors.push(`initial-upload-and-export: ${wgpuErr.message}`)
                }

                window._testBudget = budget
                window._testPoints = points

                return {
                    realizedBackend,
                    revision: points.revision,
                    activeCount: points.activeCount,
                    capacity: points.capacity,
                    o0Initial,
                    exportedEntries,
                    gpuValidationErrors,
                }
            }, { dsl: EMIT_BILLBOARD_DSL, initialEntries })

            assert.equal(initResult.realizedBackend, backend, 'requested backend must execute with zero fallback')
            assert.deepEqual(initResult.gpuValidationErrors, [], `${backend}: zero GPU validation errors on initial phase`)
            assert.equal(initResult.activeCount, 2)
            assert.equal(initResult.capacity, 4000)
            const centerIdx = (32 * VIEWPORT_SIZE + 32) * 4
            assert.deepEqual(
                initResult.o0Initial.slice(centerIdx, centerIdx + 4),
                [255, 0, 0, 255],
                `${backend}: analytic oracle requires opaque red center pixel before replacement`
            )
            assert.deepEqual(
                initResult.o0Initial.slice(0, 4),
                [0, 0, 0, 0],
                `${backend}: analytic oracle requires transparent corner pixel`
            )

            // Verify GPU-exported package survives ZIP -> fresh Node process byte-for-byte.
            const pkgDir = path.join(tmpDir, `gpu-export-${backend}`)
            writeFileMapToDir(pkgDir, initResult.exportedEntries)
            const zipPath = path.join(tmpDir, `gpu-export-${backend}.zip`)
            fs.writeFileSync(zipPath, zipEntries(packageEntries(pkgDir)))
            const reopened = reopenZipInFreshProcess(zipPath, backend)
            assert.deepEqual(reopened.layout, initialFixture.layout, `${backend}: fresh-process layout mismatch`)
            for (const [assetPath, expectedBytes] of Object.entries(initialFixture.payloads)) {
                const actualBytes = new Uint8Array(Buffer.from(reopened.filesB64[assetPath], 'base64'))
                assert.deepEqual([...actualBytes], [...expectedBytes], `${backend}: fresh-process ${assetPath} byte mismatch`)
            }

            const canvasBeforeRefusals = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data

            // 2. Register full pipeline memory + secondary view, attempt every refused layout-mismatch replacement,
            //    then run the bounded-memory replacement gate (`required - 1`, `required`, `required + 1`),
            //    resize viewport, remove secondary view, and dispose with 0 surviving GPU handles.
            const replaceAndMemory = await page.evaluate(async ({
                refusedPayloads,
                replacementEntries,
                initialEntries,
                expectedCustomSignalDefault,
                expectedCustomFlagsDefault,
                expectedReplacementSignalSlot0,
                expectedReplacementFlagsSlot0,
                centerSlot,
            }) => {
                const {
                    GpuMemoryBudgetError,
                    PointAttributeLayoutError,
                    PointResource,
                    computeStagingBufferBytes,
                    computeTextureBytes,
                    measurePipelineBytes,
                } = window.nm
                const r = window.renderer
                const pipeline = r.pipeline
                const gpuBackend = pipeline.backend
                const points = window._testPoints
                const budget = window._testBudget
                const gpuValidationErrors = []
                const checkGlError = (phase) => {
                    if (!gpuBackend.gl) return
                    const gl = gpuBackend.gl
                    for (let err = gl.getError(); err !== gl.NO_ERROR; err = gl.getError()) {
                        gpuValidationErrors.push(`${phase}: gl.getError()=0x${err.toString(16)}`)
                    }
                }
                if (gpuBackend.device) {
                    gpuBackend.device.pushErrorScope('validation')
                }

                // Register live pipeline textures + secondary view so all 4 budget categories are active.
                const measuredBefore = measurePipelineBytes(pipeline, {
                    objectTextureIds: points.getOwnedTextureIds(),
                })
                for (const tex of measuredBefore.textures) {
                    if (budget.has(tex.id)) continue
                    budget.reserve({
                        id: tex.id,
                        category: tex.category,
                        bytes: tex.bytes,
                        owner: 'pipeline',
                        handle: measuredBefore.handleMap.get(tex.id),
                    })
                }
                const secViewTargetId = 'secondary_view_color'
                const secViewOrderId = 'secondary_view_order'
                gpuBackend.createTexture(secViewTargetId, { width: 64, height: 64, format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] })
                gpuBackend.createTexture(secViewOrderId, { width: 64, height: 64, format: 'rgba32f', usage: ['render', 'sample', 'copySrc', 'copyDst'] })
                budget.reserve([
                    { id: secViewTargetId, category: 'view', bytes: computeTextureBytes({ width: 64, height: 64, format: 'rgba16f' }), owner: 'secondary_view', handle: gpuBackend.textures.get(secViewTargetId)?.handle },
                    { id: secViewOrderId, category: 'order', bytes: computeTextureBytes({ width: 64, height: 64, format: 'rgba32f' }), owner: 'secondary_view', handle: gpuBackend.textures.get(secViewOrderId)?.handle },
                ])
                const breakdownAll = budget.breakdown()

                const snapshotState = async () => {
                    await r.renderFrozenPointConsumers()
                    const pixels = Array.from((await gpuBackend.readPixels(pipeline.surfaces.get('o0').read)).data)
                    const handles = new Map()
                    for (const [id, rec] of gpuBackend.textures.entries()) {
                        handles.set(id, rec.handle)
                    }
                    const customSignal = Array.from((await points.readAttribute('customSignal', { chargeBudget: false })).data)
                    const customFlags = Array.from((await points.readAttribute('customFlags', { chargeBudget: false })).data)
                    return {
                        revision: points.revision,
                        liveBytes: budget.liveBytes,
                        textureCount: gpuBackend.textures.size,
                        handles,
                        pixels,
                        customSignal,
                        customFlags,
                    }
                }

                const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
                const handlesMatch = (beforeMap, afterMap) => {
                    if (beforeMap.size !== afterMap.size) return false
                    for (const [id, handle] of beforeMap.entries()) {
                        if (afterMap.get(id) !== handle) return false
                    }
                    return true
                }

                const baseline = await snapshotState()
                const mismatchChecks = []
                for (const item of refusedPayloads) {
                    const map = new Map(item.entries.map(([k, arr]) => [k, new Uint8Array(arr)]))
                    let caughtCode = null
                    let isLayoutError = false
                    try {
                        await points.replaceFromPortablePackage(map)
                    } catch (err) {
                        caughtCode = err.code ?? null
                        isLayoutError = err instanceof PointAttributeLayoutError
                    }
                    const after = await snapshotState()
                    checkGlError(`refused:${item.name}`)
                    mismatchChecks.push({
                        name: item.name,
                        expectedCode: item.expectedCode,
                        caughtCode,
                        isLayoutError,
                        revisionUnchanged: after.revision === baseline.revision,
                        liveBytesUnchanged: after.liveBytes === baseline.liveBytes,
                        handlesUnchanged: handlesMatch(baseline.handles, after.handles),
                        pixelsUnchanged: eq(baseline.pixels, after.pixels),
                        customSignalUnchanged: eq(baseline.customSignal, after.customSignal),
                        customFlagsUnchanged: eq(baseline.customFlags, after.customFlags),
                    })
                }

                // Shared bounded-memory gate for replacing with valid green layout-v1-roundtrip package.
                const replacementMap = new Map(replacementEntries.map(([k, arr]) => [k, new Uint8Array(arr)]))
                const initialMap = new Map(initialEntries.map(([k, arr]) => [k, new Uint8Array(arr)]))
                const ownedIds = points.getOwnedTextureIds()
                const replacementOwnedBytes = ownedIds.reduce((sum, id) => sum + budget.get(id).bytes, 0)
                const liveBeforeBudgetTest = budget.liveBytes
                const required = liveBeforeBudgetTest + replacementOwnedBytes

                // (a) limit = required - 1 -> MUST REFUSE without altering pixels, revision, handles, or live bytes.
                budget.setLimitBytes(required - 1)
                let budgetRefusedCode = null
                let budgetRefusedIsError = false
                let budgetRefusedRequired = null
                try {
                    await points.replaceFromPortablePackage(replacementMap)
                } catch (err) {
                    budgetRefusedCode = err.code ?? null
                    budgetRefusedIsError = err instanceof GpuMemoryBudgetError
                    budgetRefusedRequired = err.requiredBytes ?? null
                }
                const afterBudgetRefusal = await snapshotState()
                checkGlError('budget-refusal')

                // (b) limit = required -> MUST ADMIT, peak === required, old handles retired, green pixels & custom attrs live!
                const oldOwnedHandles = points.getOwnedGpuHandles()
                budget.setLimitBytes(required)
                const replaceExact = await points.replaceFromPortablePackage(replacementMap)
                const peakAtExact = budget.peakBytes
                const liveAfterExact = budget.liveBytes
                let oldHandlesRetired = true
                for (const oldTexId of oldOwnedHandles.keys()) {
                    if (gpuBackend.textures.has(oldTexId)) oldHandlesRetired = false
                }
                await r.renderFrozenPointConsumers()
                const o0AfterExact = Array.from((await gpuBackend.readPixels(pipeline.surfaces.get('o0').read)).data)
                const customSignalAfterExact = Array.from((await points.readAttribute('customSignal', { chargeBudget: false })).data)
                const customFlagsAfterExact = Array.from((await points.readAttribute('customFlags', { chargeBudget: false })).data)
                const layoutAfterExact = points.getAttributeLayout()

                // Verify respawn into an unused slot populates the new non-zero custom defaultValues!
                await points.respawnIntoSlot(0, { position: [100, 100, 100] })
                const slot0Signal = Array.from((await points.readAttribute('customSignal', { chargeBudget: false })).data.slice(0, 4))
                const slot0Flags = Array.from((await points.readAttribute('customFlags', { chargeBudget: false })).data.slice(0, 4))
                checkGlError('admitted-replace-exact')

                // (c) limit = required + 1 -> MUST ADMIT cleanly.
                budget.setLimitBytes(required + 1)
                const replacePlusOne = await points.replaceFromPortablePackage(initialMap)
                checkGlError('admitted-replace-plus-one')

                // Verify point resource handles survive viewport resize (64x64 -> 97x67 -> 64x64).
                const handlesBeforeResize = new Map()
                for (const texId of [
                    ...points.getOwnedTextureIds(),
                    points.getAttributeTextureId('xyz'),
                    points.getAttributeTextureId('vel'),
                    points.getAttributeTextureId('legacyRgba'),
                ]) {
                    handlesBeforeResize.set(texId, gpuBackend.textures.get(texId)?.handle)
                }
                r.resize(97, 67)
                r.resize(64, 64)
                let handlesRetainedAcrossResize = true
                for (const [texId, handle] of handlesBeforeResize.entries()) {
                    if (gpuBackend.textures.get(texId)?.handle !== handle) {
                        handlesRetainedAcrossResize = false
                        break
                    }
                }
                checkGlError('viewport-resize')

                // Exercise standalone PointResource refused replacement + exact-budget replacement as well.
                const standaloneBudget = new window.nm.GpuMemoryBudget({ limitBytes: Infinity })
                const standalone = await PointResource.fromPortablePackage(initialMap, {
                    id: 'standalone_layout_probe',
                    backend: gpuBackend,
                    budget: standaloneBudget,
                })
                const standaloneRev0 = standalone.revision
                const standaloneLive0 = standaloneBudget.liveBytes
                let standaloneRefusedCode = null
                try {
                    const badMap = new Map(refusedPayloads[0].entries.map(([k, arr]) => [k, new Uint8Array(arr)]))
                    await standalone.replaceFromPortablePackage(badMap)
                } catch (err) {
                    standaloneRefusedCode = err.code ?? null
                }
                const standaloneIntactAfterRefusal = standalone.revision === standaloneRev0 && standaloneBudget.liveBytes === standaloneLive0
                standaloneBudget.setLimitBytes(standaloneLive0 * 2 - 1)
                let standaloneBudgetRefused = null
                try {
                    await standalone.replaceFromPortablePackage(replacementMap)
                } catch (err) {
                    standaloneBudgetRefused = err.code ?? null
                }
                standaloneBudget.setLimitBytes(standaloneLive0 * 2)
                await standalone.replaceFromPortablePackage(replacementMap)
                const standalonePeakExact = standaloneBudget.peakBytes
                standalone.dispose()
                const standaloneDisposedClean = standaloneBudget.liveCount === 0 && standaloneBudget.liveBytes === 0

                const npotStagingBytes = computeStagingBufferBytes({
                    width: 97,
                    height: 67,
                    format: 'rgba8',
                    backend: gpuBackend.getName().toLowerCase(),
                })

                // Remove secondary view and verify zero view bytes and destroyed handles.
                gpuBackend.destroyTexture(secViewTargetId)
                gpuBackend.destroyTexture(secViewOrderId)
                budget.releaseOwner('secondary_view')
                const breakdownAfterViewRemove = budget.breakdown()
                const secViewDestroyed = !gpuBackend.textures.has(secViewTargetId) && !gpuBackend.textures.has(secViewOrderId)

                // Dispose resource + renderer -> assert 0 surviving GPU handles and 0 live budget bytes.
                points.dispose()
                checkGlError('dispose-points')
                if (gpuBackend.device) {
                    await gpuBackend.queue.onSubmittedWorkDone()
                    const wgpuErr = await gpuBackend.device.popErrorScope()
                    if (wgpuErr) gpuValidationErrors.push(`replace-and-dispose: ${wgpuErr.message}`)
                }
                budget.releaseOwner('pipeline')
                await r.dispose()
                checkGlError('dispose-renderer')

                return {
                    gpuValidationErrors,
                    breakdownAll,
                    npotStagingBytes,
                    mismatchChecks,
                    required,
                    budgetRefusedCode,
                    budgetRefusedIsError,
                    budgetRefusedRequired,
                    budgetRefusalRevisionUnchanged: afterBudgetRefusal.revision === baseline.revision,
                    budgetRefusalLiveBytesUnchanged: afterBudgetRefusal.liveBytes === liveBeforeBudgetTest,
                    budgetRefusalHandlesUnchanged: handlesMatch(baseline.handles, afterBudgetRefusal.handles),
                    budgetRefusalPixelsUnchanged: eq(baseline.pixels, afterBudgetRefusal.pixels),
                    replaceExactRev: replaceExact.revision,
                    baselineRev: baseline.revision,
                    peakAtExact,
                    liveAfterExact,
                    liveBeforeBudgetTest,
                    oldHandlesRetired,
                    o0AfterExact,
                    centerSlotSignalAfterExact: customSignalAfterExact.slice(centerSlot * 4, centerSlot * 4 + 4),
                    centerSlotFlagsAfterExact: customFlagsAfterExact.slice(centerSlot * 4, centerSlot * 4 + 4),
                    slot0Signal,
                    slot0Flags,
                    expectedCustomSignalDefault,
                    expectedCustomFlagsDefault,
                    expectedReplacementSignalSlot0,
                    expectedReplacementFlagsSlot0,
                    layoutAfterExact,
                    replacePlusOneRev: replacePlusOne.revision,
                    handlesRetainedAcrossResize,
                    standaloneRefusedCode,
                    standaloneIntactAfterRefusal,
                    standaloneBudgetRefused,
                    standalonePeakExact,
                    standaloneExpectedPeak: standaloneLive0 * 2,
                    standaloneDisposedClean,
                    secViewDestroyed,
                    viewBytesAfterRemove: breakdownAfterViewRemove.byCategory.view,
                    budgetLiveCountAfterDispose: budget.liveCount,
                    budgetLiveBytesAfterDispose: budget.liveBytes,
                    survivingTextures: gpuBackend.textures.size,
                    survivingFbos: gpuBackend.fbos ? gpuBackend.fbos.size : 0,
                    survivingDepthBuffers: gpuBackend.depthBuffers ? gpuBackend.depthBuffers.size : 0,
                }
            }, {
                refusedPayloads,
                replacementEntries,
                initialEntries,
                expectedCustomSignalDefault: REPLACEMENT_SIGNAL_DEFAULT,
                expectedCustomFlagsDefault: REPLACEMENT_FLAGS_DEFAULT,
                expectedReplacementSignalSlot0: REPLACEMENT_SIGNAL_SLOT0,
                expectedReplacementFlagsSlot0: REPLACEMENT_FLAGS_SLOT0,
                centerSlot: initialFixture.centerSlot,
            })

            // Verify every refused layout-mismatch variant left prior revision, handles, liveBytes, payloads, and pixels unchanged.
            for (const check of replaceAndMemory.mismatchChecks) {
                assert.equal(check.isLayoutError, true, `${backend}/${check.name}: must throw PointAttributeLayoutError`)
                assert.equal(check.caughtCode, check.expectedCode, `${backend}/${check.name}: expected ${check.expectedCode}, got ${check.caughtCode}`)
                assert.equal(check.revisionUnchanged, true, `${backend}/${check.name}: revision must stay unchanged`)
                assert.equal(check.liveBytesUnchanged, true, `${backend}/${check.name}: liveBytes must stay unchanged`)
                assert.equal(check.handlesUnchanged, true, `${backend}/${check.name}: live GPU handle identities must stay unchanged`)
                assert.equal(check.pixelsUnchanged, true, `${backend}/${check.name}: rendered pixels must stay unchanged`)
                assert.equal(check.customSignalUnchanged, true, `${backend}/${check.name}: customSignal bytes must stay unchanged`)
                assert.equal(check.customFlagsUnchanged, true, `${backend}/${check.name}: customFlags bytes must stay unchanged`)
            }

            // Verify shared bounded-memory gate assertions.
            assert.ok(replaceAndMemory.breakdownAll.byCategory.object > 0, `${backend}: object bytes accounted`)
            assert.ok(replaceAndMemory.breakdownAll.byCategory.order > 0, `${backend}: order bytes accounted`)
            assert.ok(replaceAndMemory.breakdownAll.byCategory.view > 0, `${backend}: view bytes accounted`)
            assert.ok(replaceAndMemory.breakdownAll.byCategory.target > 0, `${backend}: target bytes accounted`)
            assert.equal(
                replaceAndMemory.npotStagingBytes,
                backend === 'webgpu' ? Math.ceil((97 * 4) / 256) * 256 * 67 : 97 * 4 * 67,
                `${backend}: non-power-of-two staging row padding mismatch`
            )
            assert.equal(replaceAndMemory.budgetRefusedIsError, true)
            assert.equal(replaceAndMemory.budgetRefusedCode, 'GPU_MEMORY_BUDGET_EXCEEDED', `${backend}: required - 1 must refuse`)
            assert.equal(replaceAndMemory.budgetRefusedRequired, replaceAndMemory.required)
            assert.equal(replaceAndMemory.budgetRefusalRevisionUnchanged, true, `${backend}: budget refusal leaves revision unchanged`)
            assert.equal(replaceAndMemory.budgetRefusalLiveBytesUnchanged, true, `${backend}: budget refusal leaves liveBytes unchanged`)
            assert.equal(replaceAndMemory.budgetRefusalHandlesUnchanged, true, `${backend}: budget refusal leaves GPU handle identities unchanged`)
            assert.equal(replaceAndMemory.budgetRefusalPixelsUnchanged, true, `${backend}: budget refusal leaves pixels unchanged`)
            assert.equal(replaceAndMemory.replaceExactRev, replaceAndMemory.baselineRev + 1)
            assert.equal(replaceAndMemory.peakAtExact, replaceAndMemory.required, `${backend}: exact admission peak must equal simultaneous old + new bytes`)
            assert.equal(replaceAndMemory.liveAfterExact, replaceAndMemory.liveBeforeBudgetTest)
            assert.equal(replaceAndMemory.oldHandlesRetired, true, `${backend}: replaced owned handles must be destroyed`)
            assert.deepEqual(
                replaceAndMemory.o0AfterExact.slice(centerIdx, centerIdx + 4),
                [0, 255, 0, 255],
                `${backend}: analytic oracle requires opaque green center pixel after admitted replacement`
            )
            assert.deepEqual(
                replaceAndMemory.o0AfterExact.slice(0, 4),
                [0, 0, 0, 0],
                `${backend}: analytic oracle requires transparent corner after replacement`
            )
            assert.deepEqual(replaceAndMemory.centerSlotSignalAfterExact, REPLACEMENT_SIGNAL_SLOT0)
            assert.deepEqual(replaceAndMemory.centerSlotFlagsAfterExact, REPLACEMENT_FLAGS_SLOT0)
            assert.deepEqual(replaceAndMemory.slot0Signal, REPLACEMENT_SIGNAL_DEFAULT)
            assert.deepEqual(replaceAndMemory.slot0Flags, REPLACEMENT_FLAGS_DEFAULT)
            assert.equal(replaceAndMemory.replacePlusOneRev, replaceAndMemory.replaceExactRev + 2)
            assert.equal(replaceAndMemory.handlesRetainedAcrossResize, true)
            assert.equal(replaceAndMemory.standaloneRefusedCode, 'attribute-format-mismatch')
            assert.equal(replaceAndMemory.standaloneIntactAfterRefusal, true)
            assert.equal(replaceAndMemory.standaloneBudgetRefused, 'GPU_MEMORY_BUDGET_EXCEEDED')
            assert.equal(replaceAndMemory.standalonePeakExact, replaceAndMemory.standaloneExpectedPeak)
            assert.equal(replaceAndMemory.standaloneDisposedClean, true)
            assert.equal(replaceAndMemory.secViewDestroyed, true)
            assert.equal(replaceAndMemory.viewBytesAfterRemove, 0)
            assert.equal(replaceAndMemory.budgetLiveCountAfterDispose, 0)
            assert.equal(replaceAndMemory.budgetLiveBytesAfterDispose, 0)
            assert.equal(replaceAndMemory.survivingTextures, 0, `${backend}: 0 surviving textures after dispose`)
            assert.equal(replaceAndMemory.survivingFbos, 0, `${backend}: 0 surviving FBOs after dispose`)
            assert.equal(replaceAndMemory.survivingDepthBuffers, 0, `${backend}: 0 surviving depth buffers after dispose`)

            assert.deepEqual(replaceAndMemory.gpuValidationErrors, [], `${backend}: zero GPU validation errors across replace/resize/dispose phases`)
            assert.deepEqual(errors, [], `${backend}: zero console, page, or GPU validation errors permitted`)

            backendResults.set(backend, {
                canvasBeforeRefusals,
                o0Initial: initResult.o0Initial,
                o0AfterExact: replaceAndMemory.o0AfterExact,
                centerSlotSignalAfterExact: replaceAndMemory.centerSlotSignalAfterExact,
                centerSlotFlagsAfterExact: replaceAndMemory.centerSlotFlagsAfterExact,
                peakAtExact: replaceAndMemory.peakAtExact,
                breakdown: replaceAndMemory.breakdownAll.byCategory,
            })
            console.log(
                `point-attribute-layout ${backend}: ${replaceAndMemory.mismatchChecks.length} refused replacements untouched, ` +
                `peakExact=${replaceAndMemory.peakAtExact} B, survivingHandles=0, ` +
                `defaults=${JSON.stringify({ signal: CUSTOM_SIGNAL_DEFAULT, flags: CUSTOM_FLAGS_DEFAULT })}`
            )
        } finally {
            await page.close()
        }
    }

    // Cross-backend agreement check AFTER independent analytic oracle checks on both WebGL2 and WebGPU.
    const gl = backendResults.get('webgl2')
    const gpu = backendResults.get('webgpu')
    assert.equal(arrayEquals(gl.o0Initial, gpu.o0Initial), true, 'WebGL2 and WebGPU initial o0 pixels must match')
    assert.equal(gl.canvasBeforeRefusals.equals(gpu.canvasBeforeRefusals), true, 'WebGL2 and WebGPU initial canvas pixels must match')
    assert.equal(arrayEquals(gl.o0AfterExact, gpu.o0AfterExact), true, 'WebGL2 and WebGPU post-replacement o0 pixels must match')
    assert.deepEqual(gl.centerSlotSignalAfterExact, gpu.centerSlotSignalAfterExact)
    assert.deepEqual(gl.centerSlotFlagsAfterExact, gpu.centerSlotFlagsAfterExact)
})
