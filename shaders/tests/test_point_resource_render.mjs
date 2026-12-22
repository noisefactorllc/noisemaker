/**
 * Typed Point Resources — Dual-Backend GPU Acceptance Suite
 *
 * Fixture: `sparse-respawn`
 * Covers bounded GPU memory accounting and typed point resource behavior
 * on both WebGL2 and WebGPU with realized-backend assertions, zero fallback,
 * zero console/page/GPU validation errors, analytic oracle checks prior to
 * cross-backend comparison, and zero surviving GPU handles after disposal.
 *
 * Run: node --test shaders/tests/test_point_resource_render.mjs
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { decodeSrgb } from '../src/runtime/display-p3-conversion.js'
import {
    MAX_POINT_BIRTH_ID,
    MAX_POINT_OBJECT_ID,
    comparePointIdLimbs,
    decodeLegacyPremulRgba8ToLinear,
    decodePointIdLimbs,
    encodePointIdLimbs,
} from '../src/runtime/point-resource.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const VIEWPORT_SIZE = 64
const BOUNDARY_OBJECT_IDS = [0, 65535, 65536, MAX_POINT_OBJECT_ID]
const BOUNDARY_BIRTH_IDS = [0, (2 ** 24) - 1, 2 ** 24, (2 ** 24) + 1, MAX_POINT_BIRTH_ID]
const LINEAR_ADAPTER_CASES = [
    [64, 64, 64, 128],
    [1, 1, 1, 255],
    [255, 0, 0, 255],
    [0, 0, 0, 0],
    [255, 128, 64, 128],
]

const MIGRATED_CAMERA = 'camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)'
const EMIT_BILLBOARD_DSL = [
    'search synth, render',
    MIGRATED_CAMERA,
    'solid(color: #ffffff).pointsEmit(stateSize: x64, layout: center).pointsBillboardRender(viewMode: perspective, blendMode: alpha, rotation: [0, 0, 0], translation: [0, 0, 0], pointSize: 32, shapeMode: square, depositOpacity: 100, density: 100, intensity: 0, inputIntensity: 0).write(o0)',
    'render(o0)',
].join('\n')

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

function arrayEquals(a, b) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false
    }
    return true
}

test('attached float emitter decodes extended premultiplied color on WebGL2 and WebGPU', async () => {
    const dsl = EMIT_BILLBOARD_DSL.replace('search synth, render', 'search synth, render\ngamut p3')
    const colors = [[-0.25, 1.25, 0.125, 0.5], [2, -1, 1, 0]]
    const expected = [decodeSrgb(-0.5), decodeSrgb(2.5), decodeSrgb(0.25), 0.5, 0, 0, 0, 0]
    for (const backend of ['webgl2', 'webgpu']) {
        const { page, errors } = await openBackendPage(backend)
        try {
            const result = await page.evaluate(async ({ dsl, colors }) => {
                const r = window.renderer
                try {
                    await r.compile(dsl)
                    r.stop()
                    await r.render(0)
                    const points = r.attachPointResource()
                    await points.writeSlots(colors.map((legacyRgba, slot) => ({
                        slot, xyz: [slot, 0, 0, 1], legacyRgba,
                    })), { clearUnlisted: true })
                    await points.adaptLegacyRgbaToLinear()
                    const read = async name => Array.from((await points.readAttribute(name)).data.slice(0, colors.length * 4))
                    return {
                        realized: r.pipeline.backend.getName().toLowerCase(),
                        stored: await read('legacyRgba'),
                        linear: await read('linearColor'),
                    }
                } finally {
                    await r.dispose()
                }
            }, { dsl, colors })
            assert.equal(result.realized, backend)
            assert.deepEqual(result.stored, colors.flat())
            for (const [index, value] of expected.entries()) {
                assert.ok(Math.abs(result.linear[index] - value) < 1e-5 * Math.max(1, Math.abs(value)),
                    `${backend} linear channel ${index} expected ${value}, got ${result.linear[index]}`)
            }
            assert.deepEqual(errors, [])
        } finally {
            await page.close()
        }
    }
})

test('sparse-respawn: legacy coexistence, identity-preserving compaction/move/kill/respawn, linear adapter, ID boundary round-trip, exhaustion, and bounded memory on WebGL2 and WebGPU', async () => {
    const backendResults = new Map()

    for (const backend of ['webgl2', 'webgpu']) {
        const { page, errors } = await openBackendPage(backend)
        try {
            // 1. Legacy pointsEmit + pointsBillboardRender bytes & pixels unchanged before/after attaching PointResource.
            const legacyAttach = await page.evaluate(async ({ dsl }) => {
                const {
                    readRawRgbaTexture,
                    writeRawRgbaTexture,
                    assertGaussianRenderable,
                    assertRgbaPointFormat,
                } = window.nm
                const r = window.renderer
                await r.compile(dsl)
                r.stop()
                await r.render(0)
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()

                const realizedBackend = r.pipeline.backend.getName().toLowerCase()
                const stepsBefore = r.pipeline.clock.stepsSinceStart
                const stepKeys = r.pipeline.graph.stepStateKeys
                const emitEntry = Object.entries(stepKeys).find(([, rec]) => typeof rec?.op === 'string' && (rec.op === 'pointsEmit' || rec.op.endsWith('.pointsEmit')))
                const xyzSurf = r.pipeline.surfaces.get(r.pipeline.parseGlobalName(emitEntry[1].state.global_xyz))
                const velSurf = r.pipeline.surfaces.get(r.pipeline.parseGlobalName(emitEntry[1].state.global_vel))
                const rgbaSurf = r.pipeline.surfaces.get(r.pipeline.parseGlobalName(emitEntry[1].state.global_rgba))

                // Inject a pre-attach sparse fixture with W in {0, 1, 2} and distinct velocity/RGBA8 directly into legacy surfaces
                // BEFORE attaching PointResource so we prove legacy sparse bytes & legacy pointsBillboardRender pixels
                // are bit-identical before and after attachment.
                const preSparseXyz = new Float32Array(64 * 64 * 4)
                const preSparseVel = new Float32Array(64 * 64 * 4)
                const preSparseRgba = new Uint8Array(64 * 64 * 4)
                // Slot 0: dead (W = 0)
                preSparseXyz.set([5, 5, 5, 0], 0 * 4)
                preSparseVel.set([9, 8, 7, 6], 0 * 4)
                preSparseRgba.set([12, 34, 56, 255], 0 * 4)
                // Slot 2: alive (W = 1) opaque red center
                preSparseXyz.set([0, 0, 20, 1], 2 * 4)
                preSparseVel.set([1.25, -2.5, 0.375, -0.125], 2 * 4)
                preSparseRgba.set([255, 0, 0, 255], 2 * 4)
                // Slot 63: respawn-marked (W = 2) offscreen blue
                preSparseXyz.set([120, 0, -10, 2], 63 * 4)
                preSparseVel.set([-3.0, 4.5, 0.75, 0.25], 63 * 4)
                preSparseRgba.set([0, 0, 255, 255], 63 * 4)
                await writeRawRgbaTexture(r.pipeline.backend, xyzSurf.read, preSparseXyz)
                await writeRawRgbaTexture(r.pipeline.backend, velSurf.read, preSparseVel)
                await writeRawRgbaTexture(r.pipeline.backend, rgbaSurf.read, preSparseRgba)
                await r.renderFrozenPointConsumers()

                const beforeXyz = Array.from((await readRawRgbaTexture(r.pipeline.backend, xyzSurf.read)).data)
                const beforeVel = Array.from((await readRawRgbaTexture(r.pipeline.backend, velSurf.read)).data)
                const beforeRgba = Array.from((await readRawRgbaTexture(r.pipeline.backend, rgbaSurf.read)).data)
                const beforeO0 = Array.from((await r.pipeline.backend.readPixels(r.pipeline.surfaces.get('o0').read)).data)

                // Verify non-RGBA formats are refused before attachment.
                let rejectedR32f = false
                let rejectedRgba32uint = false
                try { assertRgbaPointFormat('r32f') } catch { rejectedR32f = true }
                try { assertRgbaPointFormat('rgba32uint') } catch { rejectedRgba32uint = true }

                const budget = new window.nm.GpuMemoryBudget({ limitBytes: Infinity })
                const points = r.attachPointResource({
                    id: 'sparse_respawn_primary',
                    objectId: 7,
                    budget,
                    capacity: 4000, // Logical capacity intentionally smaller than 64*64 = 4096 to verify dimension independence.
                    customAttributes: [
                        { name: 'customFloat', format: 'rgba32f', defaultValue: [0, 0, 0, 0] },
                        { name: 'customTag', format: 'rgba8', defaultValue: [0, 0, 0, 0] },
                    ],
                })
                await points.syncFromLegacyGpu({ assignIds: true })

                const afterXyz = Array.from((await readRawRgbaTexture(r.pipeline.backend, xyzSurf.read)).data)
                const afterVel = Array.from((await readRawRgbaTexture(r.pipeline.backend, velSurf.read)).data)
                const afterRgba = Array.from((await readRawRgbaTexture(r.pipeline.backend, rgbaSurf.read)).data)

                // Re-render pointsBillboardRender on the frozen state without advancing simulation steps.
                await r.renderFrozenPointConsumers()
                const stepsAfter = r.pipeline.clock.stepsSinceStart
                const afterO0 = Array.from((await r.pipeline.backend.readPixels(r.pipeline.surfaces.get('o0').read)).data)

                // Ordinary point resource must allocate zero Gaussian scale/rotation textures and refuse Gaussian render.
                const textureIds = [...r.pipeline.backend.textures.keys()]
                const hasGaussianTextures = textureIds.some(id => /_scale_|_rotation_/.test(id))
                let gaussianRefusedCode = null
                try {
                    assertGaussianRenderable(points)
                } catch (err) {
                    gaussianRefusedCode = err.code
                }

                window._testBudget = budget
                window._testPoints = points

                return {
                    realizedBackend,
                    stepsBefore,
                    stepsAfter,
                    xyzUnchanged: beforeXyz.length === afterXyz.length && beforeXyz.every((v, i) => v === afterXyz[i]),
                    velUnchanged: beforeVel.length === afterVel.length && beforeVel.every((v, i) => v === afterVel[i]),
                    rgbaUnchanged: beforeRgba.length === afterRgba.length && beforeRgba.every((v, i) => v === afterRgba[i]),
                    o0Unchanged: beforeO0.length === afterO0.length && beforeO0.every((v, i) => v === afterO0[i]),
                    header: points.getHeader(),
                    width: points.width,
                    height: points.height,
                    consumers: points.consumers,
                    hasGaussianTextures,
                    gaussianRefusedCode,
                    rejectedR32f,
                    rejectedRgba32uint,
                    beforeO0,
                }
            }, { dsl: EMIT_BILLBOARD_DSL })

            assert.equal(legacyAttach.realizedBackend, backend, 'requested backend must execute with zero fallback')
            assert.equal(legacyAttach.stepsAfter, legacyAttach.stepsBefore, `${backend}: frozen consumer render must run 0 extra simulation steps`)
            assert.equal(legacyAttach.xyzUnchanged, true, `${backend}: legacy global_xyz bytes must be unchanged after attaching PointResource`)
            assert.equal(legacyAttach.velUnchanged, true, `${backend}: legacy global_vel bytes must be unchanged after attaching PointResource`)
            assert.equal(legacyAttach.rgbaUnchanged, true, `${backend}: legacy global_rgba bytes must be unchanged after attaching PointResource`)
            assert.equal(legacyAttach.o0Unchanged, true, `${backend}: legacy pointsBillboardRender output must be unchanged after attaching PointResource`)
            assert.equal(legacyAttach.header.capacity, 4000, `${backend}: logical capacity must be independent of backing 64x64 dimensions`)
            assert.equal(legacyAttach.width, 64)
            assert.equal(legacyAttach.height, 64)
            assert.equal(legacyAttach.header.kind, 'points')
            assert.equal(legacyAttach.header.attributes.scale, undefined, `${backend}: ordinary points must not allocate scale`)
            assert.equal(legacyAttach.header.attributes.rotation, undefined, `${backend}: ordinary points must not allocate rotation`)
            assert.equal(legacyAttach.hasGaussianTextures, false, `${backend}: zero Gaussian GPU textures for ordinary points`)
            assert.equal(legacyAttach.gaussianRefusedCode, 'POINT_RESOURCE_NOT_GAUSSIAN')
            assert.equal(legacyAttach.rejectedR32f, true)
            assert.equal(legacyAttach.rejectedRgba32uint, true)
            assert.ok(legacyAttach.consumers.some(c => typeof c.op === 'string' && (c.op === 'pointsBillboardRender' || c.op.endsWith('.pointsBillboardRender'))), `${backend}: pointsBillboardRender consumer binding must resolve`)

            const legacyCanvasBeforeFixture = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data

            // 2. Fixture `sparse-respawn`: inject sparse W in {0, 1, 2}, compact across row boundary in reverse order,
            //    move live center by ID, kill one slot, respawn new particle into reused slot without payload carryover,
            //    and verify unknown custom attributes survive non-dropping operators and respect declared drops.
            const topologyResult = await page.evaluate(async () => {
                const { pointIdKey, readRawRgbaTexture, writeRawRgbaTexture } = window.nm
                const r = window.renderer
                const points = window._testPoints
                const backend = r.pipeline.backend

                // Build 66 sparse live particles spanning rows 0..4 (width = 64) plus explicit dead slots (W = 0).
                // Hero slots straddle row boundaries (slots 2, 63, 64, 255) so contiguous reverse compaction into 0..65
                // moves hero particles across the 63 | 64 row boundary in exact reverse slot order!
                const entries = [
                    // Explicit dead slot (W = 0)
                    {
                        slot: 0,
                        xyz: [5, 5, 5, 0],
                        vel: [99, 99, 99, 99],
                        legacyRgba: [12, 34, 56, 255],
                        custom: { customFloat: [1, 1, 1, 1], customTag: [9, 9, 9, 9] },
                    },
                    // Hero A (row 0, slot 2, W = 1): opaque red center visible at (32, 32)
                    {
                        slot: 2,
                        xyz: [0, 0, 20, 1],
                        vel: [1.25, -2.5, 0.375, -0.125],
                        legacyRgba: [255, 0, 0, 255],
                        custom: { customFloat: [11.5, -22.25, 33.75, 44.0], customTag: [10, 20, 30, 255] },
                    },
                    // Hero B (row 0 last col, slot 63, W = 2): offscreen blue respawn-marked particle
                    {
                        slot: 63,
                        xyz: [120, 0, -10, 2],
                        vel: [-3.0, 4.5, 0.75, 0.25],
                        legacyRgba: [0, 0, 255, 255],
                        custom: { customFloat: [55.5, 66.25, 77.75, 88.0], customTag: [40, 50, 60, 200] },
                    },
                    // Hero C (row 1 col 0 — right across row boundary, slot 64, W = 1): offscreen yellow
                    {
                        slot: 64,
                        xyz: [-120, 15, -15, 1],
                        vel: [0.5, 0.25, -0.125, 0.875],
                        legacyRgba: [255, 255, 0, 255],
                        custom: { customFloat: [99.25, 101.5, 102.75, 103.0], customTag: [70, 80, 90, 180] },
                    },
                    // Explicit dead slot (W = 0)
                    {
                        slot: 65,
                        xyz: [0, 0, 0, 0],
                        vel: [0, 0, 0, 0],
                        legacyRgba: [0, 0, 0, 0],
                        custom: { customFloat: [2, 2, 2, 2], customTag: [8, 8, 8, 8] },
                    },
                ]

                // 62 offscreen filler particles on rows 1..3 so activeCount = 66 (> 64 row width).
                for (let k = 0; k < 62; k++) {
                    const slot = 70 + k * 2
                    entries.push({
                        slot,
                        xyz: [140 + k * 0.25, -90, -25, k % 5 === 0 ? 2 : 1],
                        vel: [k * 0.5, -k * 0.25, 0.125, -0.25],
                        legacyRgba: [(k * 3) & 255, (k * 5) & 255, 200, 255],
                        custom: {
                            customFloat: [k + 0.5, -(k + 1.25), k * 2.0, 1000 + k],
                            customTag: [k & 255, (255 - k) & 255, (k * 7) & 255, 255],
                        },
                    })
                }
                // Hero D (row 3 last col, slot 255, W = 2): offscreen cyan
                entries.push({
                    slot: 255,
                    xyz: [-150, -80, -30, 2],
                    vel: [7.0, 8.0, 9.0, 10.0],
                    legacyRgba: [0, 255, 255, 255],
                    custom: { customFloat: [-1.5, 2.5, -3.5, 4.5], customTag: [110, 120, 130, 255] },
                })

                // Inject fixture directly through PointResource.
                const writeRes = await points.writeSlots(entries, { clearUnlisted: true })
                const preCompactSnap = await points.readSnapshot()
                const heroAId = { objectId: preCompactSnap.slots[2].objectId, birthId: preCompactSnap.slots[2].birthId }
                const heroBId = { objectId: preCompactSnap.slots[63].objectId, birthId: preCompactSnap.slots[63].birthId }
                const heroCId = { objectId: preCompactSnap.slots[64].objectId, birthId: preCompactSnap.slots[64].birthId }
                const heroDId = { objectId: preCompactSnap.slots[255].objectId, birthId: preCompactSnap.slots[255].birthId }

                // Render sparse fixture through unchanged pointsBillboardRender and verify center pixel is opaque red.
                const steps0 = r.pipeline.clock.stepsSinceStart
                await r.renderFrozenPointConsumers()
                const steps1 = r.pipeline.clock.stepsSinceStart
                const o0Initial = await backend.readPixels(r.pipeline.surfaces.get('o0').read)
                const centerPixel = (px) => {
                    const idx = (32 * px.width + 32) * 4
                    return Array.from(px.data.slice(idx, idx + 4))
                }
                const initialCenter = centerPixel(o0Initial)

                // Verify legacy global_xyz/vel/rgba bytes match exact injected values before vs after detached readback.
                const rawXyz = (await readRawRgbaTexture(backend, points.getAttributeTextureId('xyz'))).data
                const rawVel = (await readRawRgbaTexture(backend, points.getAttributeTextureId('vel'))).data
                const rawRgba = (await readRawRgbaTexture(backend, points.getAttributeTextureId('legacyRgba'))).data
                const injectedSpotCheck = {
                    slot0W: rawXyz[0 * 4 + 3],
                    slot2W: rawXyz[2 * 4 + 3],
                    slot63W: rawXyz[63 * 4 + 3],
                    slot2Vel: Array.from(rawVel.slice(2 * 4, 2 * 4 + 4)),
                    slot2Rgba: Array.from(rawRgba.slice(2 * 4, 2 * 4 + 4)),
                }

                // Step A: Compact across row boundary (63 | 64) in REVERSE slot order into contiguous slots 0..65.
                const compactRes = await points.compact({ order: 'reverse' })
                const postCompactSnap = await points.readSnapshot()
                await r.renderFrozenPointConsumers()
                const postCompactCenter = centerPixel(await backend.readPixels(r.pipeline.surfaces.get('o0').read))

                // Verify every surviving identity kept exact xyz, vel, legacyRgba, and both unknown custom payloads.
                let allSurvivingMatchedAfterCompact = true
                for (const [idKey, beforeEntry] of preCompactSnap.byIdentity.entries()) {
                    const afterEntry = postCompactSnap.byIdentity.get(idKey)
                    if (!afterEntry) { allSurvivingMatchedAfterCompact = false; break }
                    const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
                    if (!eq(beforeEntry.xyz, afterEntry.xyz) ||
                        !eq(beforeEntry.vel, afterEntry.vel) ||
                        !eq(beforeEntry.legacyRgba, afterEntry.legacyRgba) ||
                        !eq(beforeEntry.custom.customFloat, afterEntry.custom.customFloat) ||
                        !eq(beforeEntry.custom.customTag, afterEntry.custom.customTag)) {
                        allSurvivingMatchedAfterCompact = false
                        break
                    }
                }

                const heroSlotsAfterCompact = {
                    heroD: postCompactSnap.byIdentity.get(pointIdKey(heroDId.objectId, heroDId.birthId)).slot,
                    heroC: postCompactSnap.byIdentity.get(pointIdKey(heroCId.objectId, heroCId.birthId)).slot,
                    heroB: postCompactSnap.byIdentity.get(pointIdKey(heroBId.objectId, heroBId.birthId)).slot,
                    heroA: postCompactSnap.byIdentity.get(pointIdKey(heroAId.objectId, heroAId.birthId)).slot,
                }

                // Step B: Move Hero A's live center offscreen BY IDENTITY (now at slot 65, not slot 2).
                const moveRes = await points.moveCenterByIdentity(heroAId, [100, 0, 20])
                const postMoveSnap = await points.readSnapshot()
                const heroAAfterMove = postMoveSnap.byIdentity.get(pointIdKey(heroAId.objectId, heroAId.birthId))
                await r.renderFrozenPointConsumers()
                const postMoveCenter = centerPixel(await backend.readPixels(r.pipeline.surfaces.get('o0').read))

                // Step C: Kill Hero A by identity -> W = 0, activeCount decrements by 1.
                const killRes = await points.killByIdentity(heroAId)
                const postKillSnap = await points.readSnapshot()

                // Step D: Respawn a new green center particle into that exact reused slot -> W = 2, fresh birthId,
                // zero carryover of Hero A's customFloat or customTag payloads!
                const maxBirthBeforeRespawn = Math.max(...[...preCompactSnap.byIdentity.values()].map(e => e.birthId))
                const respawnRes = await points.respawnIntoSlot(killRes.slot, {
                    position: [0, 0, 20],
                    vel: [0.125, 0.25, 0.5, 0.75],
                    legacyRgba: [0, 255, 0, 255],
                })
                const postRespawnSnap = await points.readSnapshot()
                const reusedSlotEntry = postRespawnSnap.slots[killRes.slot]
                await r.renderFrozenPointConsumers()
                const postRespawnCenter = centerPixel(await backend.readPixels(r.pipeline.surfaces.get('o0').read))

                // Verify all other surviving identities (B, C, D, and all 62 fillers) kept their exact payloads.
                let otherSurvivorsIntact = true
                for (const [idKey, beforeEntry] of preCompactSnap.byIdentity.entries()) {
                    if (idKey === pointIdKey(heroAId.objectId, heroAId.birthId)) continue
                    const afterEntry = postRespawnSnap.byIdentity.get(idKey)
                    if (!afterEntry) { otherSurvivorsIntact = false; break }
                    const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
                    if (!eq(beforeEntry.xyz, afterEntry.xyz) ||
                        !eq(beforeEntry.vel, afterEntry.vel) ||
                        !eq(beforeEntry.legacyRgba, afterEntry.legacyRgba) ||
                        !eq(beforeEntry.custom.customFloat, afterEntry.custom.customFloat) ||
                        !eq(beforeEntry.custom.customTag, afterEntry.custom.customTag)) {
                        otherSurvivorsIntact = false
                        break
                    }
                }

                // Verify operator contract: undeclared drop fails without changing revision; declared drop removes only customTag.
                const revBeforeBadOp = points.revision
                let badOpCode = null
                try {
                    await points.applyOperator({
                        name: 'undeclaredLoss',
                        reads: ['xyz'],
                        writes: ['xyz'],
                        preserves: ['vel', 'legacyRgba', 'ids', 'customFloat'],
                        drops: [],
                        topologyChange: 'none',
                    })
                } catch (err) {
                    badOpCode = err.code
                }
                const revAfterBadOp = points.revision

                const customTagTexBeforeDrop = points.getAttributeTextureId('customTag')
                await points.applyOperator({
                    name: 'dropCustomTagExplicit',
                    reads: ['xyz'],
                    writes: [],
                    preserves: 'all-untouched',
                    drops: ['customTag'],
                    topologyChange: 'none',
                })
                const customTagRemovedFromBackend = !backend.textures.has(customTagTexBeforeDrop)
                const customFloatStillPresent = Boolean(points.getAttributeTextureId('customFloat'))
                const customFloatAfterDrop = (await points.readAttribute('customFloat')).data
                const heroDEntryAfterDrop = postRespawnSnap.byIdentity.get(pointIdKey(heroDId.objectId, heroDId.birthId))
                const heroDCustomFloatAfterDrop = Array.from(
                    customFloatAfterDrop.slice(heroDEntryAfterDrop.slot * 4, heroDEntryAfterDrop.slot * 4 + 4)
                )

                const stepsFinal = r.pipeline.clock.stepsSinceStart

                // Keep writeRawRgbaTexture referenced in scope check
                assertNotNull(writeRawRgbaTexture)
                function assertNotNull(v) { if (!v) throw new Error('missing export') }

                return {
                    writeActiveCount: writeRes.activeCount,
                    injectedSpotCheck,
                    initialCenter,
                    compactMovedCount: compactRes.movedCount,
                    allSurvivingMatchedAfterCompact,
                    heroSlotsAfterCompact,
                    postCompactCenter,
                    moveSlot: moveRes.slot,
                    movePreservedCustomFloat: heroAAfterMove.custom.customFloat,
                    movePreservedCustomTag: heroAAfterMove.custom.customTag,
                    movePreservedVel: heroAAfterMove.vel,
                    postMoveCenter,
                    killSlot: killRes.slot,
                    killedSlotW: postKillSnap.slots[killRes.slot].w,
                    postKillActiveCount: postKillSnap.header.activeCount,
                    maxBirthBeforeRespawn,
                    respawnBirthId: respawnRes.birthId,
                    reusedSlot: {
                        w: reusedSlotEntry.w,
                        objectId: reusedSlotEntry.objectId,
                        birthId: reusedSlotEntry.birthId,
                        customFloat: reusedSlotEntry.custom.customFloat,
                        customTag: reusedSlotEntry.custom.customTag,
                    },
                    postRespawnCenter,
                    otherSurvivorsIntact,
                    badOpCode,
                    revUnchangedOnBadOp: revBeforeBadOp === revAfterBadOp,
                    customTagRemovedFromBackend,
                    customFloatStillPresent,
                    heroDCustomFloatAfterDrop,
                    stepsDelta: stepsFinal - steps0,
                    stepsAfterInitial: steps1 - steps0,
                }
            })

            assert.equal(topologyResult.writeActiveCount, 66, `${backend}: expected 66 live sparse particles`)
            assert.equal(topologyResult.injectedSpotCheck.slot0W, 0)
            assert.equal(topologyResult.injectedSpotCheck.slot2W, 1)
            assert.equal(topologyResult.injectedSpotCheck.slot63W, 2)
            assert.deepEqual(topologyResult.injectedSpotCheck.slot2Vel, [1.25, -2.5, 0.375, -0.125])
            assert.deepEqual(topologyResult.injectedSpotCheck.slot2Rgba, [255, 0, 0, 255])
            assert.deepEqual(topologyResult.initialCenter, [255, 0, 0, 255], `${backend}: sparse red center particle must render`)
            assert.equal(topologyResult.compactMovedCount, 66)
            assert.equal(topologyResult.allSurvivingMatchedAfterCompact, true, `${backend}: all surviving payloads and unknown custom attributes must survive reverse compaction`)
            // Reverse slot order across the 63 | 64 row boundary:
            // slot 255 (row 3) -> slot 0 (row 0); slot 64 (row 1) -> slot 63 (row 0);
            // slot 63 (row 0) -> slot 64 (row 1); slot 2 (row 0) -> slot 65 (row 1)!
            assert.deepEqual(topologyResult.heroSlotsAfterCompact, {
                heroD: 0,
                heroC: 63,
                heroB: 64,
                heroA: 65,
            }, `${backend}: reverse compaction must cross the row 0 | row 1 boundary accurately`)
            assert.deepEqual(topologyResult.postCompactCenter, [255, 0, 0, 255], `${backend}: red center must stay visible after reverse compaction`)
            assert.equal(topologyResult.moveSlot, 65, `${backend}: moveCenterByIdentity must locate Hero A at post-compaction slot 65`)
            assert.deepEqual(topologyResult.movePreservedCustomFloat, [11.5, -22.25, 33.75, 44.0])
            assert.deepEqual(topologyResult.movePreservedCustomTag, [10, 20, 30, 255])
            assert.deepEqual(topologyResult.movePreservedVel, [1.25, -2.5, 0.375, -0.125])
            assert.deepEqual(topologyResult.postMoveCenter, [0, 0, 0, 0], `${backend}: moving Hero A offscreen must clear center pixel`)
            assert.equal(topologyResult.killSlot, 65)
            assert.equal(topologyResult.killedSlotW, 0)
            assert.equal(topologyResult.postKillActiveCount, 65)
            assert.ok(topologyResult.respawnBirthId > topologyResult.maxBirthBeforeRespawn, `${backend}: respawn must allocate a fresh monotonic birthId`)
            assert.equal(topologyResult.reusedSlot.w, 2, `${backend}: respawned slot must carry W = 2`)
            assert.equal(topologyResult.reusedSlot.birthId, topologyResult.respawnBirthId)
            assert.deepEqual(topologyResult.reusedSlot.customFloat, [0, 0, 0, 0], `${backend}: respawn must NOT inherit dead particle customFloat`)
            assert.deepEqual(topologyResult.reusedSlot.customTag, [0, 0, 0, 0], `${backend}: respawn must NOT inherit dead particle customTag`)
            assert.deepEqual(topologyResult.postRespawnCenter, [0, 255, 0, 255], `${backend}: respawned green particle must render at center`)
            assert.equal(topologyResult.otherSurvivorsIntact, true, `${backend}: all other surviving identities must stay intact after kill+respawn`)
            assert.equal(topologyResult.badOpCode, 'POINT_OPERATOR_UNDECLARED_DROP')
            assert.equal(topologyResult.revUnchangedOnBadOp, true)
            assert.equal(topologyResult.customTagRemovedFromBackend, true)
            assert.equal(topologyResult.customFloatStillPresent, true)
            assert.deepEqual(topologyResult.heroDCustomFloatAfterDrop, [-1.5, 2.5, -3.5, 4.5])
            assert.equal(topologyResult.stepsDelta, 0, `${backend}: frozen consumer renders must advance 0 simulation steps`)

            // 3. Separate GPU RGBA32F straight-linear adapter + exact 20-pair RGBA32F ID limb round-trip + GPU lexicographic compare.
            const storageProbe = await page.evaluate(async ({ linearCases, boundaryObjs, boundaryBirths }) => {
                const {
                    encodePointIdLimbs,
                    readRawRgbaTexture,
                    writeRawRgbaTexture,
                    runUnfilteredRgba32fCopyGpuPass,
                    runPointIdCompareGpuPass,
                } = window.nm
                const r = window.renderer
                const points = window._testPoints
                const backend = r.pipeline.backend

                // Write exact RGBA8 test pixels into legacy global_rgba slots 0..linearCases.length-1.
                const legacyTexId = points.getAttributeTextureId('legacyRgba')
                const beforeLegacy = (await readRawRgbaTexture(backend, legacyTexId)).data
                const modifiedLegacy = new Uint8Array(beforeLegacy)
                for (let i = 0; i < linearCases.length; i++) {
                    modifiedLegacy.set(linearCases[i], i * 4)
                }
                await writeRawRgbaTexture(backend, legacyTexId, modifiedLegacy)

                // Run real GPU unfiltered premul RGBA8 -> straight linear RGBA32F adapter.
                await points.adaptLegacyRgbaToLinear()
                const afterLegacy = (await readRawRgbaTexture(backend, legacyTexId)).data
                const legacyIntactAfterAdapt = afterLegacy.every((v, i) => v === modifiedLegacy[i])
                const linearReadback = (await points.readAttribute('linearColor')).data
                const linearOutputs = linearCases.map((_, i) => Array.from(linearReadback.slice(i * 4, i * 4 + 4)))

                // Restore original legacy bytes so subsequent render pixel checks see the sparse-respawn scene.
                await writeRawRgbaTexture(backend, legacyTexId, beforeLegacy)

                // Test all 20 boundary (objectId, birthId) pairs through unfiltered GPU shader copy + lexicographic GPU compare.
                const pairs = []
                for (const obj of boundaryObjs) {
                    for (const birth of boundaryBirths) {
                        pairs.push([obj, birth])
                    }
                }
                const idSrc = 'point_id_probe_src'
                const idDst = 'point_id_probe_dst'
                const idAlt = 'point_id_probe_alt'
                const idCmp = 'point_id_probe_cmp'
                const w = 5
                const h = 4
                for (const texId of [idSrc, idDst, idAlt, idCmp]) {
                    backend.createTexture(texId, { width: w, height: h, format: 'rgba32f', usage: ['render', 'sample', 'copySrc', 'copyDst'] })
                }
                let roundTrippedLimbs
                let gpuCmpValues
                try {
                    const srcData = new Float32Array(w * h * 4)
                    const altData = new Float32Array(w * h * 4)
                    for (let i = 0; i < pairs.length; i++) {
                        encodePointIdLimbs(pairs[i][0], pairs[i][1], srcData, i * 4)
                        const altPair = pairs[(i + 1) % pairs.length]
                        encodePointIdLimbs(altPair[0], altPair[1], altData, i * 4)
                    }
                    await writeRawRgbaTexture(backend, idSrc, srcData)
                    await writeRawRgbaTexture(backend, idAlt, altData)
                    await runUnfilteredRgba32fCopyGpuPass(backend, idSrc, idDst)
                    await runPointIdCompareGpuPass(backend, idSrc, idAlt, idCmp)

                    const dstRead = (await readRawRgbaTexture(backend, idDst)).data
                    const cmpRead = (await readRawRgbaTexture(backend, idCmp)).data
                    roundTrippedLimbs = pairs.map((_, i) => Array.from(dstRead.slice(i * 4, i * 4 + 4)))
                    gpuCmpValues = pairs.map((_, i) => cmpRead[i * 4])
                } finally {
                    for (const texId of [idSrc, idDst, idAlt, idCmp]) {
                        backend.destroyTexture(texId)
                    }
                }

                return {
                    legacyIntactAfterAdapt,
                    linearOutputs,
                    pairs,
                    roundTrippedLimbs,
                    gpuCmpValues,
                }
            }, {
                linearCases: LINEAR_ADAPTER_CASES,
                boundaryObjs: BOUNDARY_OBJECT_IDS,
                boundaryBirths: BOUNDARY_BIRTH_IDS,
            })

            assert.equal(storageProbe.legacyIntactAfterAdapt, true, `${backend}: linear adapter must keep legacy RGBA8 intact`)
            let maxLinearError = 0
            for (let i = 0; i < LINEAR_ADAPTER_CASES.length; i++) {
                const expected = decodeLegacyPremulRgba8ToLinear(...LINEAR_ADAPTER_CASES[i])
                const actual = storageProbe.linearOutputs[i]
                for (let c = 0; c < 4; c++) {
                    const err = Math.abs(actual[c] - expected[c])
                    if (err > maxLinearError) maxLinearError = err
                    assert.ok(
                        err <= 1e-6,
                        `${backend}: linear adapter case ${JSON.stringify(LINEAR_ADAPTER_CASES[i])} ch ${c}: expected ${expected[c]}, got ${actual[c]} (err ${err})`
                    )
                }
            }
            for (let i = 0; i < storageProbe.pairs.length; i++) {
                const [obj, birth] = storageProbe.pairs[i]
                const expectedLimbs = encodePointIdLimbs(obj, birth)
                assert.deepEqual(
                    storageProbe.roundTrippedLimbs[i],
                    expectedLimbs,
                    `${backend}: GPU RGBA32F ID round-trip mismatch at (${obj}, ${birth})`
                )
                assert.deepEqual(decodePointIdLimbs(...storageProbe.roundTrippedLimbs[i]), { objectId: obj, birthId: birth })
                const altPair = storageProbe.pairs[(i + 1) % storageProbe.pairs.length]
                const expectedCmp = comparePointIdLimbs(expectedLimbs, encodePointIdLimbs(altPair[0], altPair[1]))
                assert.equal(
                    storageProbe.gpuCmpValues[i],
                    expectedCmp,
                    `${backend}: GPU lexicographic ID compare mismatch at index ${i}`
                )
            }

            // 4. Preflight refusal on birthId and objectId exhaustion preserving prior revision and GPU payloads.
            const exhaustionResult = await page.evaluate(async () => {
                const {
                    MAX_POINT_OBJECT_ID,
                    MAX_POINT_BIRTH_ID,
                    PointIdAllocator,
                    PointResource,
                    GpuMemoryBudget,
                    readRawRgbaTexture,
                } = window.nm
                const backend = window.renderer.pipeline.backend

                // Birth ID exhaustion on a standalone point resource near 2^48 - 1.
                const birthBudget = new GpuMemoryBudget({ limitBytes: Infinity })
                const birthRes = PointResource.createStandalone({
                    id: 'birth_exhaust_probe',
                    backend,
                    width: 4,
                    height: 4,
                    capacity: 16,
                    objectId: 12,
                    initialBirthId: MAX_POINT_BIRTH_ID - 1,
                    budget: birthBudget,
                })

                let batchRefusedCode = null
                const revBeforeBatch = birthRes.revision
                const idsBeforeBatch = Array.from((await readRawRgbaTexture(backend, birthRes.getAttributeTextureId('ids'))).data)
                try {
                    // Only 2 birth IDs remain (2^48 - 2 and 2^48 - 1); batch of 3 must fail preflight untouched.
                    await birthRes.writeSlots([
                        { slot: 0, xyz: [1, 2, 3, 1] },
                        { slot: 1, xyz: [4, 5, 6, 1] },
                        { slot: 2, xyz: [7, 8, 9, 1] },
                    ])
                } catch (err) {
                    batchRefusedCode = err.code
                }
                const revAfterBatchRefusal = birthRes.revision
                const idsAfterBatchRefusal = Array.from((await readRawRgbaTexture(backend, birthRes.getAttributeTextureId('ids'))).data)

                // Now allocate the 2 remaining birth IDs cleanly.
                await birthRes.writeSlots([
                    { slot: 0, xyz: [1, 2, 3, 1] },
                    { slot: 1, xyz: [4, 5, 6, 1] },
                ])
                const revAtMax = birthRes.revision
                const idsAtMax = Array.from((await readRawRgbaTexture(backend, birthRes.getAttributeTextureId('ids'))).data)
                let respawnRefusedCode = null
                try {
                    await birthRes.respawnIntoSlot(2, { position: [0, 0, 0] })
                } catch (err) {
                    respawnRefusedCode = err.code
                }
                const revAfterRespawnRefusal = birthRes.revision
                const idsAfterRespawnRefusal = Array.from((await readRawRgbaTexture(backend, birthRes.getAttributeTextureId('ids'))).data)
                birthRes.dispose()

                // Object ID exhaustion near 2^32 - 1 must refuse BEFORE allocating any GPU textures.
                const objAlloc = new PointIdAllocator({ initialObjectId: MAX_POINT_OBJECT_ID })
                const objBudget = new GpuMemoryBudget({ limitBytes: Infinity })
                const lastObj = PointResource.createStandalone({
                    id: 'last_obj',
                    backend,
                    width: 2,
                    height: 2,
                    idAllocator: objAlloc,
                    budget: objBudget,
                })
                const texCountBeforeObjExhaust = backend.textures.size
                const bytesBeforeObjExhaust = objBudget.liveBytes
                const lastObjRevBefore = lastObj.revision
                let objectRefusedCode = null
                try {
                    PointResource.createStandalone({
                        id: 'overflow_obj',
                        backend,
                        width: 2,
                        height: 2,
                        idAllocator: objAlloc,
                        budget: objBudget,
                    })
                } catch (err) {
                    objectRefusedCode = err.code
                }
                const texCountAfterObjExhaust = backend.textures.size
                const bytesAfterObjExhaust = objBudget.liveBytes
                const lastObjRevAfter = lastObj.revision
                lastObj.dispose()

                return {
                    batchRefusedCode,
                    batchRevUnchanged: revBeforeBatch === revAfterBatchRefusal,
                    batchIdsUnchanged: idsBeforeBatch.every((v, i) => v === idsAfterBatchRefusal[i]),
                    respawnRefusedCode,
                    respawnRevUnchanged: revAtMax === revAfterRespawnRefusal,
                    respawnIdsUnchanged: idsAtMax.every((v, i) => v === idsAfterRespawnRefusal[i]),
                    birthBudgetEmptyAfterDispose: birthBudget.liveCount === 0 && birthBudget.liveBytes === 0,
                    objectRefusedCode,
                    objTexCountUnchanged: texCountBeforeObjExhaust === texCountAfterObjExhaust,
                    objBytesUnchanged: bytesBeforeObjExhaust === bytesAfterObjExhaust,
                    lastObjRevUnchanged: lastObjRevBefore === lastObjRevAfter,
                    objBudgetEmptyAfterDispose: objBudget.liveCount === 0 && objBudget.liveBytes === 0,
                }
            })

            assert.equal(exhaustionResult.batchRefusedCode, 'POINT_BIRTH_ID_EXHAUSTED')
            assert.equal(exhaustionResult.batchRevUnchanged, true)
            assert.equal(exhaustionResult.batchIdsUnchanged, true)
            assert.equal(exhaustionResult.respawnRefusedCode, 'POINT_BIRTH_ID_EXHAUSTED')
            assert.equal(exhaustionResult.respawnRevUnchanged, true)
            assert.equal(exhaustionResult.respawnIdsUnchanged, true)
            assert.equal(exhaustionResult.birthBudgetEmptyAfterDispose, true)
            assert.equal(exhaustionResult.objectRefusedCode, 'POINT_OBJECT_ID_EXHAUSTED')
            assert.equal(exhaustionResult.objTexCountUnchanged, true)
            assert.equal(exhaustionResult.objBytesUnchanged, true)
            assert.equal(exhaustionResult.lastObjRevUnchanged, true)
            assert.equal(exhaustionResult.objBudgetEmptyAfterDispose, true)

            // 5. Shared bounded-memory gate:
            //    - Measure exact padded bytes per object, order, view, and target
            //    - Simultaneous old + new residency on staged replacement at required-1 (refused), required, required+1
            //    - On refusal: prior pixels, revision, live GPU handle identity, and live bytes unchanged
            //    - Resize viewport (64x64 -> 97x67 -> 64x64), remove secondary view, dispose -> 0 surviving handles
            const memoryGate = await page.evaluate(async () => {
                const { computeStagingBufferBytes, computeTextureBytes, measurePipelineBytes } = window.nm
                const r = window.renderer
                const pipeline = r.pipeline
                const backend = pipeline.backend
                const points = window._testPoints
                const budget = window._testBudget

                // Register live pipeline textures (legacy object, billboard order, render targets) in the shared budget
                // alongside the already-tracked PointResource owned textures, plus an explicit secondary view.
                const measuredBefore = measurePipelineBytes(pipeline, {
                    objectTextureIds: points.getOwnedTextureIds(),
                })
                const ownedSet = new Set(points.getOwnedTextureIds())
                const emitterTextureBytes = measuredBefore.textures
                    .filter(t => /^global_(?:xyz|vel|rgba)_/.test(t.id))
                    .reduce((sum, t) => sum + t.bytes, 0)
                const ownedPointResourceBytes = measuredBefore.textures
                    .filter(t => ownedSet.has(t.id))
                    .reduce((sum, t) => sum + t.bytes, 0)
                const backendName = backend.getName().toLowerCase()
                const npotStagingBytes = computeStagingBufferBytes({
                    width: 97,
                    height: 67,
                    format: 'rgba8',
                    backend: backendName,
                })
                const pipelineRegisteredIds = []
                for (const tex of measuredBefore.textures) {
                    if (budget.has(tex.id)) continue
                    budget.reserve({
                        id: tex.id,
                        category: tex.category,
                        bytes: tex.bytes,
                        owner: 'pipeline',
                        handle: measuredBefore.handleMap.get(tex.id),
                    })
                    pipelineRegisteredIds.push(tex.id)
                }

                // Allocate a secondary view target + per-view order pair so all 4 memory categories are active.
                const secViewTargetId = 'secondary_view_color'
                const secViewOrderId = 'secondary_view_order'
                const secViewTargetBytes = computeTextureBytes({ width: 64, height: 64, format: 'rgba16f' })
                const secViewOrderBytes = computeTextureBytes({ width: 64, height: 64, format: 'rgba32f' })
                backend.createTexture(secViewTargetId, { width: 64, height: 64, format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] })
                backend.createTexture(secViewOrderId, { width: 64, height: 64, format: 'rgba32f', usage: ['render', 'sample', 'copySrc', 'copyDst'] })
                budget.reserve([
                    { id: secViewTargetId, category: 'view', bytes: secViewTargetBytes, owner: 'secondary_view', handle: backend.textures.get(secViewTargetId)?.handle },
                    { id: secViewOrderId, category: 'order', bytes: secViewOrderBytes, owner: 'secondary_view', handle: backend.textures.get(secViewOrderId)?.handle },
                ])

                const breakdownAll = budget.breakdown()

                // Compute exact simultaneous old + new residency required to stage-replace PointResource owned attributes.
                const ownedIds = points.getOwnedTextureIds()
                let replacementBytes = 0
                for (const id of ownedIds) {
                    replacementBytes += budget.get(id).bytes
                }
                const liveBeforeRefusal = budget.liveBytes
                const required = liveBeforeRefusal + replacementBytes

                // Snapshot prior pixels, revision, exact GPU handle identities, and texture count.
                await r.renderFrozenPointConsumers()
                const pixelsBeforeRefusal = Array.from((await backend.readPixels(pipeline.surfaces.get('o0').read)).data)
                const revBeforeRefusal = points.revision
                const handleSnapshotBefore = new Map()
                for (const [id, rec] of backend.textures.entries()) {
                    handleSnapshotBefore.set(id, rec.handle)
                }

                // (a) limit = required - 1 -> MUST REFUSE without altering pixels, revision, handles, or live bytes.
                budget.setLimitBytes(required - 1)
                let refusedCode = null
                let refusedRequired = null
                try {
                    await points.stageReplaceOwnedAttributes()
                } catch (err) {
                    refusedCode = err.code
                    refusedRequired = err.requiredBytes
                }
                await r.renderFrozenPointConsumers()
                const pixelsAfterRefusal = Array.from((await backend.readPixels(pipeline.surfaces.get('o0').read)).data)
                const revAfterRefusal = points.revision
                const liveAfterRefusal = budget.liveBytes
                let allHandlesIdenticalAfterRefusal = backend.textures.size === handleSnapshotBefore.size
                if (allHandlesIdenticalAfterRefusal) {
                    for (const [id, handle] of handleSnapshotBefore.entries()) {
                        if (backend.textures.get(id)?.handle !== handle) {
                            allHandlesIdenticalAfterRefusal = false
                            break
                        }
                    }
                }

                // (b) limit = required -> MUST ADMIT and record simultaneous peak == required.
                const oldOwnedHandles = points.getOwnedGpuHandles()
                budget.setLimitBytes(required)
                const replaceExact = await points.stageReplaceOwnedAttributes()
                const peakAtExact = budget.peakBytes
                const liveAfterExact = budget.liveBytes
                const newOwnedHandles = points.getOwnedGpuHandles()
                let oldHandlesRetired = true
                for (const oldTexId of oldOwnedHandles.keys()) {
                    if (backend.textures.has(oldTexId)) oldHandlesRetired = false
                }

                // (c) limit = required + 1 -> MUST ADMIT.
                budget.setLimitBytes(required + 1)
                const replacePlusOne = await points.stageReplaceOwnedAttributes()

                // Verify point resource handles survive viewport resize (64x64 -> 97x67 -> 64x64).
                const handlesBeforeResize = new Map()
                for (const texId of [
                    ...points.getOwnedTextureIds(),
                    points.getAttributeTextureId('xyz'),
                    points.getAttributeTextureId('vel'),
                    points.getAttributeTextureId('legacyRgba'),
                ]) {
                    handlesBeforeResize.set(texId, backend.textures.get(texId)?.handle)
                }
                r.resize(97, 67)
                r.resize(64, 64)
                let handlesRetainedAcrossResize = true
                for (const [texId, handle] of handlesBeforeResize.entries()) {
                    if (backend.textures.get(texId)?.handle !== handle) {
                        handlesRetainedAcrossResize = false
                        break
                    }
                }

                // Remove secondary view and verify zero surviving secondary-view handles and 0 view bytes.
                backend.destroyTexture(secViewTargetId)
                backend.destroyTexture(secViewOrderId)
                budget.releaseOwner('secondary_view')
                const breakdownAfterViewRemove = budget.breakdown()
                const secViewDestroyed = !backend.textures.has(secViewTargetId) && !backend.textures.has(secViewOrderId)

                // Dispose PointResource and CanvasRenderer -> assert 0 surviving GPU handles and 0 live budget bytes.
                points.dispose()
                budget.releaseOwner('pipeline')
                await r.dispose()
                const survivingTextures = backend.textures.size
                const survivingFbos = backend.fbos ? backend.fbos.size : 0
                const survivingDepthBuffers = backend.depthBuffers ? backend.depthBuffers.size : 0

                return {
                    measuredBeforeByCategory: measuredBefore.byCategory,
                    emitterTextureBytes,
                    ownedPointResourceBytes,
                    npotStagingBytes,
                    breakdownAll,
                    replacementBytes,
                    required,
                    refusedCode,
                    refusedRequired,
                    pixelsUnchangedOnRefusal: pixelsBeforeRefusal.every((v, i) => v === pixelsAfterRefusal[i]),
                    revUnchangedOnRefusal: revBeforeRefusal === revAfterRefusal,
                    liveBytesUnchangedOnRefusal: liveBeforeRefusal === liveAfterRefusal,
                    allHandlesIdenticalAfterRefusal,
                    replaceExactRev: replaceExact.revision,
                    peakAtExact,
                    liveAfterExact,
                    oldHandlesRetired,
                    newHandleCount: newOwnedHandles.size,
                    replacePlusOneRev: replacePlusOne.revision,
                    handlesRetainedAcrossResize,
                    secViewDestroyed,
                    viewBytesAfterRemove: breakdownAfterViewRemove.byCategory.view,
                    pointsDisposed: points.disposed,
                    budgetLiveCountAfterDispose: budget.liveCount,
                    budgetLiveBytesAfterDispose: budget.liveBytes,
                    survivingTextures,
                    survivingFbos,
                    survivingDepthBuffers,
                }
            })

            // Verify exact baseline payload math on 64x64:
            // Legacy emitter (72 B/slot = 294,912 B), PointResource owned ids/customFloat/linearColor (3 * 65,536 = 196,608 B),
            // and billboard depth order pair (32 B/slot = 131,072 B).
            assert.equal(memoryGate.emitterTextureBytes, 64 * 64 * 72, `${backend}: exact legacy emitter bytes mismatch`)
            assert.equal(memoryGate.ownedPointResourceBytes, 3 * 64 * 64 * 16, `${backend}: exact PointResource owned bytes mismatch`)
            assert.ok(
                memoryGate.measuredBeforeByCategory.object >= memoryGate.emitterTextureBytes + memoryGate.ownedPointResourceBytes,
                `${backend}: total object bytes must include emitter and PointResource allocations`
            )
            assert.equal(memoryGate.measuredBeforeByCategory.order, 64 * 64 * 32, `${backend}: exact billboard order bytes mismatch`)
            assert.equal(
                memoryGate.npotStagingBytes,
                backend === 'webgpu' ? Math.ceil((97 * 4) / 256) * 256 * 67 : 97 * 4 * 67,
                `${backend}: non-power-of-two staging row padding mismatch`
            )
            assert.ok(memoryGate.breakdownAll.byCategory.object > 0, `${backend}: object bytes must be accounted`)
            assert.ok(memoryGate.breakdownAll.byCategory.order > 0, `${backend}: order bytes must be accounted`)
            assert.ok(memoryGate.breakdownAll.byCategory.view > 0, `${backend}: view bytes must be accounted`)
            assert.ok(memoryGate.breakdownAll.byCategory.target > 0, `${backend}: target bytes must be accounted`)
            assert.equal(memoryGate.refusedCode, 'GPU_MEMORY_BUDGET_EXCEEDED', `${backend}: limit = required - 1 must be refused`)
            assert.equal(memoryGate.refusedRequired, memoryGate.required)
            assert.equal(memoryGate.pixelsUnchangedOnRefusal, true, `${backend}: refusal must leave prior pixels unchanged`)
            assert.equal(memoryGate.revUnchangedOnRefusal, true, `${backend}: refusal must leave prior revision unchanged`)
            assert.equal(memoryGate.liveBytesUnchangedOnRefusal, true, `${backend}: refusal must leave live bytes unchanged`)
            assert.equal(memoryGate.allHandlesIdenticalAfterRefusal, true, `${backend}: refusal must leave every live GPU handle identity unchanged`)
            assert.equal(memoryGate.peakAtExact, memoryGate.required, `${backend}: exact budget admission must count simultaneous old+new peak residency`)
            assert.equal(memoryGate.oldHandlesRetired, true, `${backend}: replaced handles must be destroyed`)
            assert.ok(memoryGate.newHandleCount >= 2, `${backend}: replacement must install live handles`)
            assert.equal(memoryGate.replacePlusOneRev, memoryGate.replaceExactRev + 1, `${backend}: required + 1 must admit`)
            assert.equal(memoryGate.handlesRetainedAcrossResize, true, `${backend}: point resource handles must survive viewport resize`)
            assert.equal(memoryGate.secViewDestroyed, true, `${backend}: secondary view handles must be destroyed on removal`)
            assert.equal(memoryGate.viewBytesAfterRemove, 0, `${backend}: view bytes must return to 0 after removal`)
            assert.equal(memoryGate.pointsDisposed, true)
            assert.equal(memoryGate.budgetLiveCountAfterDispose, 0)
            assert.equal(memoryGate.budgetLiveBytesAfterDispose, 0)
            assert.equal(memoryGate.survivingTextures, 0, `${backend}: 0 surviving GPU textures after disposal`)
            assert.equal(memoryGate.survivingFbos, 0, `${backend}: 0 surviving WebGL2 FBOs after disposal`)
            assert.equal(memoryGate.survivingDepthBuffers, 0, `${backend}: 0 surviving depth buffers after disposal`)

            assert.deepEqual(errors, [], `${backend}: zero console, page, or GPU validation errors permitted`)

            backendResults.set(backend, {
                legacyCanvasBeforeFixture,
                beforeO0: legacyAttach.beforeO0,
                linearOutputs: storageProbe.linearOutputs,
                roundTrippedLimbs: storageProbe.roundTrippedLimbs,
                gpuCmpValues: storageProbe.gpuCmpValues,
                maxLinearError,
                memoryBreakdown: memoryGate.breakdownAll.byCategory,
                peakAtExact: memoryGate.peakAtExact,
            })
            console.log(
                `point-resource ${backend}: sparse-respawn ok, 20/20 ID boundary pairs exact, ` +
                `maxLinearErr=${maxLinearError.toExponential(6)}, ` +
                `budget=${JSON.stringify(memoryGate.breakdownAll.byCategory)}, ` +
                `peakExact=${memoryGate.peakAtExact} B, survivingHandles=0`
            )
        } finally {
            await page.close()
        }
    }

    // Cross-backend agreement check AFTER independent analytic oracle verification on both backends.
    const gl = backendResults.get('webgl2')
    const gpu = backendResults.get('webgpu')
    assert.equal(arrayEquals(gl.beforeO0, gpu.beforeO0), true, 'WebGL2 and WebGPU legacy pointsBillboardRender o0 must match')
    assert.equal(gl.legacyCanvasBeforeFixture.equals(gpu.legacyCanvasBeforeFixture), true, 'WebGL2 and WebGPU canvas pixels must match')
    assert.deepEqual(gl.roundTrippedLimbs, gpu.roundTrippedLimbs, 'WebGL2 and WebGPU boundary ID limbs must match bit-for-bit')
    assert.deepEqual(gl.gpuCmpValues, gpu.gpuCmpValues, 'WebGL2 and WebGPU lexicographic ID comparisons must match')
    for (let i = 0; i < LINEAR_ADAPTER_CASES.length; i++) {
        for (let c = 0; c < 4; c++) {
            assert.ok(
                Math.abs(gl.linearOutputs[i][c] - gpu.linearOutputs[i][c]) <= 1e-6,
                `WebGL2 vs WebGPU linear adapter case ${i} ch ${c} diverged`
            )
        }
    }
})

test('renderFrozenPointConsumers preserves all persistent state in pointsEmit -> points/flow -> pointsBillboardRender on WebGL2 and WebGPU', async () => {
    const flowDsl = [
        'search synth, points, render',
        MIGRATED_CAMERA,
        'noise(seed: 1).pointsEmit(stateSize: x64, layout: grid).flow(stride: 10, kink: 2).pointsBillboardRender(viewMode: perspective, blendMode: alpha, intensity: 50, pointSize: 8, shapeMode: square, depositOpacity: 100, density: 100, inputIntensity: 0).write(o0)',
        'render(o0)',
    ].join('\n')

    const frozenCaptures = new Map()
    for (const backend of ['webgl2', 'webgpu']) {
        const { page, errors } = await openBackendPage(backend)
        try {
            const res = await page.evaluate(async ({ dsl }) => {
                const { readRawRgbaTexture } = window.nm
                const r = window.renderer
                await r.loadEffects(['synth/noise', 'points/flow'])
                await r.compile(dsl)
                r.stop()
                // Run two simulation steps so points/flow moves particles and populates
                // global_flow_base_color and global_billboard_trail.
                await r.render(0)
                await r.render(1 / 600)
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()

                const realizedBackend = r.pipeline.backend.getName().toLowerCase()
                const pipeline = r.pipeline
                const gpuBackend = pipeline.backend
                const points = r.attachPointResource({ id: 'flow_frozen_guard', objectId: 19 })
                await points.syncFromLegacyGpu({ assignIds: true })

                const stepKeys = pipeline.graph.stepStateKeys
                const flowStep = Object.values(stepKeys).find(
                    rec => typeof rec?.op === 'string' && (rec.op === 'flow' || rec.op.endsWith('.flow'))
                )
                const bbStep = Object.values(stepKeys).find(
                    rec => typeof rec?.op === 'string' && (rec.op === 'pointsBillboardRender' || rec.op.endsWith('.pointsBillboardRender'))
                )
                const baseColorSurfName = pipeline.parseGlobalName(flowStep.state.global_flow_base_color)
                const trailSurfName = pipeline.parseGlobalName(bbStep.state.global_billboard_trail)
                const baseColorSurf = pipeline.surfaces.get(baseColorSurfName)
                const trailSurf = pipeline.surfaces.get(trailSurfName)

                const snapshotPersistentState = async () => ({
                    steps: pipeline.clock.stepsSinceStart,
                    xyz: Array.from((await readRawRgbaTexture(gpuBackend, points.getAttributeTextureId('xyz'))).data),
                    vel: Array.from((await readRawRgbaTexture(gpuBackend, points.getAttributeTextureId('vel'))).data),
                    rgba: Array.from((await readRawRgbaTexture(gpuBackend, points.getAttributeTextureId('legacyRgba'))).data),
                    flowBaseColor: Array.from((await readRawRgbaTexture(gpuBackend, baseColorSurf.read)).data),
                    trailReadId: trailSurf.read,
                    trailHandle: gpuBackend.textures.get(trailSurf.read)?.handle ?? null,
                    trailPixels: Array.from((await gpuBackend.readPixels(trailSurf.read)).data),
                    textureCount: gpuBackend.textures.size,
                })

                const before = await snapshotPersistentState()
                await r.renderFrozenPointConsumers()
                const o0Frozen1 = Array.from((await gpuBackend.readPixels(pipeline.surfaces.get('o0').read)).data)
                const after1 = await snapshotPersistentState()
                await r.renderFrozenPointConsumers()
                const o0Frozen2 = Array.from((await gpuBackend.readPixels(pipeline.surfaces.get('o0').read)).data)
                const after2 = await snapshotPersistentState()

                // Negative control: one real simulation step DOES advance points/flow state.
                await r.render(2 / 600)
                await gpuBackend.device?.queue.onSubmittedWorkDone()
                const afterRealStep = await snapshotPersistentState()

                const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
                const realStepChangedXyz = !eq(before.xyz, afterRealStep.xyz)

                points.dispose()
                await r.dispose()
                const survivingTextures = gpuBackend.textures.size
                const survivingFbos = gpuBackend.fbos ? gpuBackend.fbos.size : 0
                const survivingDepthBuffers = gpuBackend.depthBuffers ? gpuBackend.depthBuffers.size : 0

                return {
                    realizedBackend,
                    stepsUnchanged: before.steps === after1.steps && before.steps === after2.steps,
                    xyzUnchanged1: eq(before.xyz, after1.xyz),
                    xyzUnchanged2: eq(before.xyz, after2.xyz),
                    velUnchanged1: eq(before.vel, after1.vel),
                    velUnchanged2: eq(before.vel, after2.vel),
                    rgbaUnchanged1: eq(before.rgba, after1.rgba),
                    rgbaUnchanged2: eq(before.rgba, after2.rgba),
                    flowBaseColorUnchanged1: eq(before.flowBaseColor, after1.flowBaseColor),
                    flowBaseColorUnchanged2: eq(before.flowBaseColor, after2.flowBaseColor),
                    trailUnchanged1: before.trailReadId === after1.trailReadId && before.trailHandle === after1.trailHandle && eq(before.trailPixels, after1.trailPixels),
                    trailUnchanged2: before.trailReadId === after2.trailReadId && before.trailHandle === after2.trailHandle && eq(before.trailPixels, after2.trailPixels),
                    textureCountUnchanged: before.textureCount === after1.textureCount && before.textureCount === after2.textureCount,
                    frozenOutputsIdentical: eq(o0Frozen1, o0Frozen2),
                    frozenHasNonZeroPixels: o0Frozen1.some(v => v !== 0),
                    realStepAdvancedClock: afterRealStep.steps === before.steps + 1,
                    realStepChangedXyz,
                    o0Frozen1,
                    survivingTextures,
                    survivingFbos,
                    survivingDepthBuffers,
                }
            }, { dsl: flowDsl })

            assert.equal(res.realizedBackend, backend, 'requested backend must execute with zero fallback')
            assert.equal(res.stepsUnchanged, true, `${backend}: renderFrozenPointConsumers must advance 0 simulation steps`)
            assert.equal(res.xyzUnchanged1, true, `${backend}: global_xyz must be bit-identical after 1st frozen render`)
            assert.equal(res.xyzUnchanged2, true, `${backend}: global_xyz must be bit-identical after 2nd frozen render`)
            assert.equal(res.velUnchanged1, true, `${backend}: global_vel must be bit-identical after 1st frozen render`)
            assert.equal(res.velUnchanged2, true, `${backend}: global_vel must be bit-identical after 2nd frozen render`)
            assert.equal(res.rgbaUnchanged1, true, `${backend}: global_rgba must be bit-identical after 1st frozen render`)
            assert.equal(res.rgbaUnchanged2, true, `${backend}: global_rgba must be bit-identical after 2nd frozen render`)
            assert.equal(res.flowBaseColorUnchanged1, true, `${backend}: points/flow global_flow_base_color must be bit-identical after 1st frozen render`)
            assert.equal(res.flowBaseColorUnchanged2, true, `${backend}: points/flow global_flow_base_color must be bit-identical after 2nd frozen render`)
            assert.equal(res.trailUnchanged1, true, `${backend}: global_billboard_trail persistent read buffer must be bit-identical after 1st frozen render`)
            assert.equal(res.trailUnchanged2, true, `${backend}: global_billboard_trail persistent read buffer must be bit-identical after 2nd frozen render`)
            assert.equal(res.textureCountUnchanged, true, `${backend}: temporary trail backup texture must not leak`)
            assert.equal(res.frozenOutputsIdentical, true, `${backend}: repeated frozen renders must produce identical o0 pixels`)
            assert.equal(res.frozenHasNonZeroPixels, true, `${backend}: frozen render must draw visible particles`)
            assert.equal(res.realStepAdvancedClock, true, `${backend}: negative control must advance simulation clock`)
            assert.equal(res.realStepChangedXyz, true, `${backend}: negative control must verify points/flow actually moves agents when stepped`)
            assert.equal(res.survivingTextures, 0, `${backend}: 0 surviving textures after dispose`)
            assert.equal(res.survivingFbos, 0, `${backend}: 0 surviving FBOs after dispose`)
            assert.equal(res.survivingDepthBuffers, 0, `${backend}: 0 surviving depth buffers after dispose`)
            assert.deepEqual(errors, [], `${backend}: zero console, page, or GPU validation errors permitted`)
            frozenCaptures.set(backend, res.o0Frozen1)
            console.log(`point-resource ${backend}: pointsEmit -> points/flow -> pointsBillboardRender frozen state invariant ok (xyz/vel/rgba/flow_base_color/billboard_trail bit-identical, 0 leaks)`)
        } finally {
            await page.close()
        }
    }

    assert.equal(
        arrayEquals(frozenCaptures.get('webgl2'), frozenCaptures.get('webgpu')),
        true,
        'WebGL2 and WebGPU frozen points/flow render outputs must match'
    )
})

test('mixed explicit/auto births, legacy sync survivor preservation on W=2 respawn, and independent driver allocation accounting on narrow padded rows on WebGL2 and WebGPU', async () => {
    for (const backend of ['webgl2', 'webgpu']) {
        const { page, errors } = await openBackendPage(backend)
        try {
            const res = await page.evaluate(async ({ dsl }) => {
                const {
                    MAX_POINT_BIRTH_ID,
                    MAX_POINT_OBJECT_ID,
                    GpuMemoryBudget,
                    PointResource,
                    encodePointIdLimbs,
                    readRawRgbaTexture,
                    writeRawRgbaTexture,
                } = window.nm
                const r = window.renderer
                await r.compile(dsl)
                r.stop()
                await r.render(0)
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()

                const gpuBackend = r.pipeline.backend
                const realizedBackend = gpuBackend.getName().toLowerCase()

                // --- A. Mixed explicit + automatic births on real GPU (both orders + MAX_POINT_BIRTH_ID refusal) ---
                const mixedA = PointResource.createStandalone({
                    id: 'mixed_a',
                    backend: gpuBackend,
                    width: 2,
                    height: 1,
                    objectId: 7,
                    initialBirthId: 0,
                })
                await mixedA.writeSlots([
                    { slot: 0, xyz: [1, 1, 1, 1], birthId: 0 },
                    { slot: 1, xyz: [2, 1, 1, 1] },
                ], { clearUnlisted: true })
                const snapMixedA = await mixedA.readSnapshot()
                const mixedANext = mixedA.idAllocator.nextBirthIdFor(7)
                await mixedA.convertToGaussians()
                const scale = await mixedA.readAttribute('scale')
                const rotation = await mixedA.readAttribute('rotation')
                mixedA.dispose()

                const mixedB = PointResource.createStandalone({
                    id: 'mixed_b',
                    backend: gpuBackend,
                    width: 2,
                    height: 1,
                    objectId: 7,
                    initialBirthId: 0,
                })
                await mixedB.writeSlots([
                    { slot: 0, xyz: [1, 1, 1, 1] },
                    { slot: 1, xyz: [2, 1, 1, 1], birthId: 0 },
                ], { clearUnlisted: true })
                const snapMixedB = await mixedB.readSnapshot()
                const mixedBNext = mixedB.idAllocator.nextBirthIdFor(7)
                mixedB.dispose()

                const mixedMax = PointResource.createStandalone({
                    id: 'mixed_max',
                    backend: gpuBackend,
                    width: 2,
                    height: 1,
                    objectId: 7,
                    initialBirthId: MAX_POINT_BIRTH_ID,
                })
                const maxRevBefore = mixedMax.revision
                const maxNextBefore = mixedMax.idAllocator.nextBirthIdFor(7)
                const maxIdsBefore = Array.from((await mixedMax.readAttribute('ids')).data)
                let maxOrder1Code = null
                try {
                    await mixedMax.writeSlots([
                        { slot: 0, xyz: [1, 1, 1, 1], birthId: MAX_POINT_BIRTH_ID },
                        { slot: 1, xyz: [2, 1, 1, 1] },
                    ], { clearUnlisted: true })
                } catch (err) {
                    maxOrder1Code = err.code
                }
                let maxOrder2Code = null
                try {
                    await mixedMax.writeSlots([
                        { slot: 0, xyz: [1, 1, 1, 1] },
                        { slot: 1, xyz: [2, 1, 1, 1], birthId: MAX_POINT_BIRTH_ID },
                    ], { clearUnlisted: true })
                } catch (err) {
                    maxOrder2Code = err.code
                }
                const maxRevAfter = mixedMax.revision
                const maxNextAfter = mixedMax.idAllocator.nextBirthIdFor(7)
                const maxIdsAfter = Array.from((await mixedMax.readAttribute('ids')).data)
                mixedMax.dispose()

                // --- B. Attached legacy syncFromLegacyGpu: preserve survivor slot 0, reset custom payload on W=2 respawn at slot 1, idempotent repeat ---
                const attached = r.attachPointResource({
                    id: 'sync_survivor_test',
                    objectId: 9,
                    customAttributes: [{ name: 'tag', format: 'rgba8', defaultValue: [0, 0, 0, 0] }],
                })
                await attached.writeSlots([
                    { slot: 0, xyz: [1, 0, 0, 1], birthId: 0, custom: { tag: [31, 0, 0, 255] } },
                    { slot: 1, xyz: [2, 0, 0, 1], birthId: 1, custom: { tag: [73, 0, 0, 255] } },
                ], { clearUnlisted: true })

                const xyzTexId = attached.getAttributeTextureId('xyz')
                const rawLegacyXyz = (await readRawRgbaTexture(gpuBackend, xyzTexId)).data
                // Update ONLY slot 1 in legacy XYZ directly to a new center with W = 2 (respawn).
                rawLegacyXyz.set([9, 4, -2, 2], 1 * 4)
                await writeRawRgbaTexture(gpuBackend, xyzTexId, rawLegacyXyz)

                await attached.syncFromLegacyGpu()
                const syncSnap1 = await attached.readSnapshot()
                const revAfterSync1 = attached.revision
                const nextAfterSync1 = attached.idAllocator.nextBirthIdFor(9)
                // Repeat sync on exact same unchanged frame -> must stay idempotent.
                await attached.syncFromLegacyGpu()
                const syncSnap2 = await attached.readSnapshot()
                const revAfterSync2 = attached.revision
                const nextAfterSync2 = attached.idAllocator.nextBirthIdFor(9)
                attached.dispose()

                // --- C. Independent GPU driver allocation spy on narrow padded 2x1 row replacement + WebGPU 256 B staging ---
                let driverLiveDelta = 0
                let driverPeakDelta = 0
                let driverBuffersCreatedDuringReplace = 0
                const recordDriverDelta = () => {
                    if (driverLiveDelta > driverPeakDelta) driverPeakDelta = driverLiveDelta
                }

                let unhook = () => {}
                if (realizedBackend === 'webgpu') {
                    const dev = gpuBackend.device
                    const origCreateTex = dev.createTexture.bind(dev)
                    const origCreateBuf = dev.createBuffer.bind(dev)
                    const texBytesMap = new WeakMap()
                    const bufBytesMap = new WeakMap()
                    dev.createTexture = (desc) => {
                        const tex = origCreateTex(desc)
                        const bpp = desc.format === 'rgba32float' ? 16 : (desc.format === 'rgba16float' ? 8 : 4)
                        const w = Array.isArray(desc.size) ? desc.size[0] : desc.size.width
                        const h = Array.isArray(desc.size) ? desc.size[1] : desc.size.height
                        const bytes = w * h * bpp
                        texBytesMap.set(tex, { bytes, destroyed: false })
                        driverLiveDelta += bytes
                        recordDriverDelta()
                        const origDestroy = tex.destroy.bind(tex)
                        tex.destroy = () => {
                            const rec = texBytesMap.get(tex)
                            if (rec && !rec.destroyed) {
                                rec.destroyed = true
                                driverLiveDelta -= rec.bytes
                            }
                            return origDestroy()
                        }
                        return tex
                    }
                    dev.createBuffer = (desc) => {
                        const buf = origCreateBuf(desc)
                        const bytes = desc.size
                        driverBuffersCreatedDuringReplace += 1
                        bufBytesMap.set(buf, { bytes, destroyed: false })
                        driverLiveDelta += bytes
                        recordDriverDelta()
                        const origDestroy = buf.destroy.bind(buf)
                        buf.destroy = () => {
                            const rec = bufBytesMap.get(buf)
                            if (rec && !rec.destroyed) {
                                rec.destroyed = true
                                driverLiveDelta -= rec.bytes
                            }
                            return origDestroy()
                        }
                        return buf
                    }
                    unhook = () => {
                        dev.createTexture = origCreateTex
                        dev.createBuffer = origCreateBuf
                    }
                } else {
                    const origCreate = gpuBackend.createTexture.bind(gpuBackend)
                    const origDestroy = gpuBackend.destroyTexture.bind(gpuBackend)
                    const trackedSizes = new Map()
                    gpuBackend.createTexture = (id, spec) => {
                        const handle = origCreate(id, spec)
                        const bpp = spec.format === 'rgba32f' ? 16 : (spec.format === 'rgba16f' ? 8 : 4)
                        const bytes = spec.width * spec.height * bpp
                        if (trackedSizes.has(id)) driverLiveDelta -= trackedSizes.get(id)
                        trackedSizes.set(id, bytes)
                        driverLiveDelta += bytes
                        recordDriverDelta()
                        return handle
                    }
                    gpuBackend.destroyTexture = (id) => {
                        if (trackedSizes.has(id)) {
                            driverLiveDelta -= trackedSizes.get(id)
                            trackedSizes.delete(id)
                        }
                        return origDestroy(id)
                    }
                    unhook = () => {
                        gpuBackend.createTexture = origCreate
                        gpuBackend.destroyTexture = origDestroy
                    }
                }

                let narrowResults
                try {
                    // Narrow 2x1 standalone resource: xyz(32) + vel(32) + legacyRgba(8) + ids(32) + tag(8) = 112 B!
                    const narrowBudget = new GpuMemoryBudget({ limitBytes: Infinity })
                    const narrow = PointResource.createStandalone({
                        id: 'narrow_2x1',
                        backend: gpuBackend,
                        width: 2,
                        height: 1,
                        objectId: MAX_POINT_OBJECT_ID,
                        budget: narrowBudget,
                        customAttributes: [{ name: 'tag', format: 'rgba8', defaultValue: [0, 0, 0, 0] }],
                    })
                    await narrow.writeSlots([
                        { slot: 0, xyz: [1, 2, 3, 1], birthId: 0, custom: { tag: [11, 22, 33, 255] } },
                        { slot: 1, xyz: [4, 5, 6, 2], birthId: MAX_POINT_BIRTH_ID, custom: { tag: [44, 55, 66, 255] } },
                    ], { clearUnlisted: true })

                    const liveBytes = narrowBudget.liveBytes // 112 B
                    const required = liveBytes * 2 // 224 B

                    // Refused at required - 1: driver peak must NOT increase at all!
                    driverPeakDelta = driverLiveDelta
                    driverBuffersCreatedDuringReplace = 0
                    narrowBudget.setLimitBytes(required - 1)
                    let narrowRefusedCode = null
                    try {
                        await narrow.stageReplaceOwnedAttributes()
                    } catch (err) {
                        narrowRefusedCode = err.code
                    }
                    const driverPeakOnRefusal = driverPeakDelta
                    const buffersOnRefusal = driverBuffersCreatedDuringReplace

                    // Admitted at exact required (224 B): zero-staging GPU-to-GPU copy -> driver peak == 224 B, 0 staging buffers!
                    driverPeakDelta = driverLiveDelta
                    driverBuffersCreatedDuringReplace = 0
                    narrowBudget.setLimitBytes(required)
                    await narrow.stageReplaceOwnedAttributes()
                    const ledgerPeakAtExact = narrowBudget.peakBytes
                    const driverPeakAtExact = driverPeakDelta
                    const buffersAtExact = driverBuffersCreatedDuringReplace

                    // Admitted at required + 1 (225 B).
                    narrowBudget.setLimitBytes(required + 1)
                    await narrow.stageReplaceOwnedAttributes()

                    // Verify exact boundary ID limbs (MAX_POINT_OBJECT_ID, MAX_POINT_BIRTH_ID) + custom tag survived zero-staging GPU copy!
                    narrowBudget.setLimitBytes(Infinity)
                    const narrowSnap = await narrow.readSnapshot()
                    const expectedMaxLimbs = encodePointIdLimbs(MAX_POINT_OBJECT_ID, MAX_POINT_BIRTH_ID)

                    // On WebGPU, test DEFAULT budgeted 256 B narrow-row staging via public readAttribute & syncFromLegacyGpu
                    // at live + 255 (refusal, 0 staging buffers, revision unchanged) and live + 256 (exact admission).
                    let stagingRefusedCode = null
                    let stagingSyncRefusedCode = null
                    let stagingSyncRevUnchanged = null
                    let stagingDriverPeakOnRefusal = null
                    let stagingBuffersOnRefusal = null
                    let stagingDriverPeakAtExact = null
                    let stagingBudgetLiveAfter = null
                    if (realizedBackend === 'webgpu') {
                        const stagingExact = liveBytes + 256
                        const revBeforeStaging = narrow.revision
                        driverPeakDelta = driverLiveDelta
                        driverBuffersCreatedDuringReplace = 0
                        narrowBudget.setLimitBytes(stagingExact - 1)
                        try {
                            await narrow.readAttribute('ids')
                        } catch (err) {
                            stagingRefusedCode = err.code
                        }
                        try {
                            await narrow.syncFromLegacyGpu()
                        } catch (err) {
                            stagingSyncRefusedCode = err.code
                        }
                        stagingSyncRevUnchanged = narrow.revision === revBeforeStaging
                        stagingDriverPeakOnRefusal = driverPeakDelta
                        stagingBuffersOnRefusal = driverBuffersCreatedDuringReplace

                        driverPeakDelta = driverLiveDelta
                        narrowBudget.setLimitBytes(stagingExact)
                        await narrow.readAttribute('ids')
                        await narrow.syncFromLegacyGpu()
                        stagingDriverPeakAtExact = driverPeakDelta
                        stagingBudgetLiveAfter = narrowBudget.liveBytes
                    }

                    narrow.dispose()
                    narrowResults = {
                        liveBytes,
                        required,
                        narrowRefusedCode,
                        driverPeakOnRefusal,
                        buffersOnRefusal,
                        ledgerPeakAtExact,
                        driverPeakAtExact,
                        buffersAtExact,
                        narrowLiveAfterDispose: driverLiveDelta,
                        narrowBudgetEmpty: narrowBudget.liveCount === 0 && narrowBudget.liveBytes === 0,
                        slot0Tag: narrowSnap.slots[0].custom.tag,
                        slot1Tag: narrowSnap.slots[1].custom.tag,
                        slot1Limbs: narrowSnap.slots[1].idLimbs,
                        expectedMaxLimbs,
                        stagingRefusedCode,
                        stagingSyncRefusedCode,
                        stagingSyncRevUnchanged,
                        stagingDriverPeakOnRefusal,
                        stagingBuffersOnRefusal,
                        stagingDriverPeakAtExact,
                        stagingBudgetLiveAfter,
                    }
                } finally {
                    unhook()
                }

                await r.dispose()
                const survivingTextures = gpuBackend.textures.size
                const survivingFbos = gpuBackend.fbos ? gpuBackend.fbos.size : 0
                const survivingDepthBuffers = gpuBackend.depthBuffers ? gpuBackend.depthBuffers.size : 0

                return {
                    realizedBackend,
                    scale: Array.from(scale.data),
                    rotation: Array.from(rotation.data),
                    mixedA: {
                        activeCount: snapMixedA.header.activeCount,
                        byIdSize: snapMixedA.byIdentity.size,
                        slot0Birth: snapMixedA.slots[0].birthId,
                        slot1Birth: snapMixedA.slots[1].birthId,
                        nextBirth: mixedANext,
                    },
                    mixedB: {
                        activeCount: snapMixedB.header.activeCount,
                        byIdSize: snapMixedB.byIdentity.size,
                        slot0Birth: snapMixedB.slots[0].birthId,
                        slot1Birth: snapMixedB.slots[1].birthId,
                        nextBirth: mixedBNext,
                    },
                    mixedMax: {
                        maxOrder1Code,
                        maxOrder2Code,
                        revUnchanged: maxRevBefore === maxRevAfter,
                        nextUnchanged: maxNextBefore === maxNextAfter,
                        idsUnchanged: maxIdsBefore.every((v, i) => v === maxIdsAfter[i]),
                    },
                    legacySync: {
                        slot0Birth1: syncSnap1.slots[0].birthId,
                        slot0Tag1: syncSnap1.slots[0].custom.tag,
                        slot1W1: syncSnap1.slots[1].w,
                        slot1Birth1: syncSnap1.slots[1].birthId,
                        slot1Tag1: syncSnap1.slots[1].custom.tag,
                        slot0Birth2: syncSnap2.slots[0].birthId,
                        slot1Birth2: syncSnap2.slots[1].birthId,
                        repeatRevUnchanged: revAfterSync1 === revAfterSync2,
                        repeatNextUnchanged: nextAfterSync1 === nextAfterSync2,
                    },
                    narrowResults,
                    survivingTextures,
                    survivingFbos,
                    survivingDepthBuffers,
                }
            }, { dsl: EMIT_BILLBOARD_DSL })

            assert.equal(res.realizedBackend, backend)
            assert.deepEqual(res.scale, [1, 1, 1, 0, 1, 1, 1, 0])
            assert.deepEqual(res.rotation, [0, 0, 0, 1, 0, 0, 0, 1])
            assert.deepEqual(res.mixedA, { activeCount: 2, byIdSize: 2, slot0Birth: 0, slot1Birth: 1, nextBirth: 2 })
            assert.deepEqual(res.mixedB, { activeCount: 2, byIdSize: 2, slot0Birth: 1, slot1Birth: 0, nextBirth: 2 })
            assert.equal(res.mixedMax.maxOrder1Code, 'POINT_BIRTH_ID_EXHAUSTED')
            assert.equal(res.mixedMax.maxOrder2Code, 'POINT_BIRTH_ID_EXHAUSTED')
            assert.equal(res.mixedMax.revUnchanged, true)
            assert.equal(res.mixedMax.nextUnchanged, true)
            assert.equal(res.mixedMax.idsUnchanged, true)

            assert.equal(res.legacySync.slot0Birth1, 0, `${backend}: legacy sync must preserve survivor slot 0 birthId`)
            assert.deepEqual(res.legacySync.slot0Tag1, [31, 0, 0, 255], `${backend}: legacy sync must preserve survivor slot 0 custom tag`)
            assert.equal(res.legacySync.slot1W1, 2)
            assert.equal(res.legacySync.slot1Birth1, 2, `${backend}: legacy sync must issue fresh birthId on W=2 respawn`)
            assert.deepEqual(res.legacySync.slot1Tag1, [0, 0, 0, 0], `${backend}: legacy sync must reset custom tag on W=2 respawn`)
            assert.equal(res.legacySync.slot0Birth2, 0)
            assert.equal(res.legacySync.slot1Birth2, 2)
            assert.equal(res.legacySync.repeatRevUnchanged, true)
            assert.equal(res.legacySync.repeatNextUnchanged, true)

            const nr = res.narrowResults
            assert.equal(nr.liveBytes, 112)
            assert.equal(nr.required, 224)
            assert.equal(nr.narrowRefusedCode, 'GPU_MEMORY_BUDGET_EXCEEDED')
            assert.equal(nr.driverPeakOnRefusal, 112, `${backend}: refused replacement must not exceed live driver bytes`)
            assert.equal(nr.buffersOnRefusal, 0)
            assert.equal(nr.ledgerPeakAtExact, 224)
            assert.equal(nr.driverPeakAtExact, 224, `${backend}: independent driver peak must equal exact admitted 224 B`)
            assert.equal(nr.buffersAtExact, 0, `${backend}: zero-staging GPU-to-GPU replacement must allocate 0 staging buffers`)
            assert.deepEqual(nr.slot0Tag, [11, 22, 33, 255])
            assert.deepEqual(nr.slot1Tag, [44, 55, 66, 255])
            assert.deepEqual(nr.slot1Limbs, nr.expectedMaxLimbs, `${backend}: zero-staging GPU replacement must preserve exact boundary RGBA32F ID limbs`)
            if (backend === 'webgpu') {
                assert.equal(nr.stagingRefusedCode, 'GPU_MEMORY_BUDGET_EXCEEDED')
                assert.equal(nr.stagingSyncRefusedCode, 'GPU_MEMORY_BUDGET_EXCEEDED')
                assert.equal(nr.stagingSyncRevUnchanged, true)
                assert.equal(nr.stagingDriverPeakOnRefusal, 112)
                assert.equal(nr.stagingBuffersOnRefusal, 0)
                assert.equal(nr.stagingDriverPeakAtExact, 112 + 256)
                assert.equal(nr.stagingBudgetLiveAfter, 112)
            }
            assert.equal(nr.narrowLiveAfterDispose, 0)
            assert.equal(nr.narrowBudgetEmpty, true)
            assert.equal(res.survivingTextures, 0)
            assert.equal(res.survivingFbos, 0)
            assert.equal(res.survivingDepthBuffers, 0)
            assert.deepEqual(errors, [], `${backend}: zero console, page, or GPU validation errors`)
            console.log(`point-resource ${backend}: mixed explicit/auto births, W=2 legacy sync reset, and narrow 2x1 independent driver accounting ok (driverPeakExact=${nr.driverPeakAtExact} B, stagingBuffers=${nr.buffersAtExact})`)
        } finally {
            await page.close()
        }
    }
})
