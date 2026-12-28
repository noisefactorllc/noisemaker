#!/usr/bin/env node
/**
 * Dual-Backend GPU Verification for Procedural Gaussian Generation, Narrow
 * DC-Only PLY Import, Fresh-Process Portable v2 Reopen, Malformed Replacement
 * Refusal, and Bounded-Memory Replacement / Resize Gate.
 *
 * Run: node --test shaders/tests/test_gaussian_ply_import_render.mjs
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { packageEntries, zipEntries } from '../../scripts/package-portable.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { buildLayoutV1RoundtripFixture } from './helpers/point-attribute-layout-fixtures.mjs'
import { camera, drawOrder, raster, sample } from './helpers/gaussian-oracle.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const INDEX_MODULE_URL = pathToFileURL(path.join(root, 'shaders/src/index.js')).href
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const PROJECTION_MODES = ['perspective', 'orthographic']
const ORACLE_TOLERANCE = 1e-5

function roundTripZipInFreshProcess(filesB64, backend) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gaussian-ply-gpu-zip-'))
    try {
        const pkgDir = path.join(tmpDir, 'pkg')
        for (const [relPath, b64] of Object.entries(filesB64)) {
            const dest = path.join(pkgDir, ...relPath.split('/'))
            fs.mkdirSync(path.dirname(dest), { recursive: true })
            fs.writeFileSync(dest, Buffer.from(b64, 'base64'))
        }
        const zipPath = path.join(tmpDir, 'pkg.zip')
        fs.writeFileSync(zipPath, zipEntries(packageEntries(pkgDir)))
        const script = `
            import fs from 'node:fs'
            import { fileMapFromZip, loadPortablePackage, packageFiles } from ${JSON.stringify(INDEX_MODULE_URL)}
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
            const out = Object.fromEntries(
                [...exported.entries()].map(([k, v]) => [k, Buffer.from(v).toString('base64')])
            )
            console.log(JSON.stringify(out))
        `
        const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
        return JSON.parse(stdout)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
}

function verifyAgainstAnalyticOracle(points, actualPixels, { projection, backend, localTransform, size = raster, label }) {
    const order = drawOrder(points, { projection, backend, localTransform, size })
    const expected = []
    for (let row = 0; row < size.height; row++) {
        for (let col = 0; col < size.width; col++) {
            const rgba = sample(order, col, row, size)
            if (rgba[3] !== 0) expected.push([col, row, ...rgba])
        }
    }
    assert.ok(expected.length > 0, `${label}: oracle produced zero nonzero pixels`)
    assert.equal(actualPixels.length, expected.length, `${label}: nonzero pixel count mismatch (${actualPixels.length} vs ${expected.length})`)
    let maxErr = 0
    for (let i = 0; i < expected.length; i++) {
        const a = actualPixels[i]
        const e = expected[i]
        assert.equal(a[0], e[0], `${label}: pixel ${i} x mismatch`)
        assert.equal(a[1], e[1], `${label}: pixel ${i} row mismatch`)
        for (let c = 2; c < 6; c++) {
            const diff = Math.abs(a[c] - e[c])
            if (diff > maxErr) maxErr = diff
        }
    }
    assert.ok(maxErr <= ORACLE_TOLERANCE, `${label}: oracle max error ${maxErr} > ${ORACLE_TOLERANCE}`)
    return { orderIds: order.map(p => p.id), maxErr }
}

test('procedural Gaussians and equivalent DC-only PLY render identically, round-trip through Portable v2 ZIP, and uphold malformed refusal and bounded-memory gates on WebGL2 and WebGPU', async () => {
    const baseFixture = buildLayoutV1RoundtripFixture()
    const baseFilesB64 = Object.fromEntries(
        [...baseFixture.files.entries()].map(([k, v]) => [k, Buffer.from(v).toString('base64')])
    )

    const angle = Math.PI / 5
    const cosA = Math.cos(angle)
    const sinA = Math.sin(angle)
    const localTransform = [
        cosA, sinA, 0, 0,
        -sinA, cosA, 0, 0,
        0, 0, 1, 0,
        0.12, -0.08, -0.2, 1,
    ]

    let browser
    try {
        const baseUrl = await acquireServer(0, root, effectsDir)
        browser = await launchShaderTestBrowser()

        const backendResults = {}
        for (const backendName of ['webgl2', 'webgpu']) {
            const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 })
            const errors = []
            page.on('pageerror', err => errors.push(`pageerror: ${err.message}`))
            page.on('console', msg => {
                if (isReadbackPerformanceWarning(msg.type(), msg.text())) return
                if (['error', 'warning'].includes(msg.type())) {
                    errors.push(`${msg.type()}: ${msg.text()}`)
                }
            })

            try {
                await page.exposeFunction('roundTripZipInFreshProcess', (filesB64) => roundTripZipInFreshProcess(filesB64, backendName))
                await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                const res = await page.evaluate(async ({
                    baseUrl, backendName, baseFilesB64, localTransform, camera, raster,
                }) => {
                    const { openBackend, trackHandles, read, check, checkLive } = await import(`${baseUrl}/shaders/tests/helpers/gaussian-render.mjs`)
                    const { GaussianRenderer } = await import(`${baseUrl}/shaders/src/rendering/gaussian-renderer.js`)
                    const {
                        GpuMemoryBudget,
                        GpuMemoryBudgetError,
                        PointAttributeLayoutError,
                        measurePipelineBytes,
                    } = await import(`${baseUrl}/shaders/src/index.js`)
                    const {
                        GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX,
                        GAUSSIAN_PLY_PROFILE,
                        GAUSSIAN_PLY_PROPERTIES,
                        GaussianPlyError,
                        createGaussianPointResource,
                        decodeGaussianPly,
                        encodeGaussianPly,
                        exportGaussianSourcePackage,
                        generateProceduralGaussians,
                        importGaussianSourcePackage,
                        loadGaussianPlyIntoPointResource,
                        replacePointResourceFromGaussianPly,
                        replacePointResourceFromGaussianSourcePackage,
                    } = await import(`${baseUrl}/shaders/src/runtime/gaussian-ply.js`)

                    const fromBase64 = (b64) => {
                        const bin = atob(b64)
                        const out = new Uint8Array(bin.length)
                        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
                        return out
                    }
                    const toBase64 = (bytes) => {
                        let str = ''
                        for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i])
                        return btoa(str)
                    }
                    const fileMapToB64 = (map) => Object.fromEntries([...map.entries()].map(([k, v]) => [k, toBase64(v)]))
                    const b64ToFileMap = (obj) => new Map(Object.entries(obj).map(([k, v]) => [k, fromBase64(v)]))
                    const baseFiles = new Map(Object.entries(baseFilesB64).map(([k, v]) => [k, fromBase64(v)]))

                    // Extract every nonzero pixel in top-row-first order to match the analytic oracle.
                    const extractPixels = (data, { width, height }) => {
                        const out = []
                        for (let row = 0; row < height; row++) {
                            for (let col = 0; col < width; col++) {
                                const idx = 4 * ((height - 1 - row) * width + col)
                                if (data[idx] !== 0 || data[idx + 1] !== 0 || data[idx + 2] !== 0 || data[idx + 3] !== 0) {
                                    out.push([col, row, data[idx], data[idx + 1], data[idx + 2], data[idx + 3]])
                                }
                            }
                        }
                        return out
                    }

                    const readProjectedIds = async (backend, budget, resource, output) => {
                        const order = await read(backend, budget, output.order)
                        const ids = await read(backend, budget, resource.getAttributeTextureId('ids'))
                        const out = []
                        for (let i = 0; i < order.length; i += 4) {
                            if (order[i + 2] === 0) continue
                            const j = 4 * (order[i + 1] * resource.width + order[i])
                            out.push(Array.from(ids.subarray(j, j + 4)))
                        }
                        return out
                    }

                    const gpuErrors = []
                    const backend = await openBackend(backendName, gpuErrors)
                    try {
                        await backend.init()
                        const actualBackend = backend.getName().toLowerCase()
                        check(actualBackend === backendName, `requested ${backendName}, executed ${actualBackend}`)
                        const tracker = trackHandles(backend)
                        const budget = new GpuMemoryBudget()

                        // 1. Fixture procedural-vs-ply-gpu: seeded procedural Gaussian set vs equivalent
                        //    DC-only PLY (permuted properties) in fresh resources with identical local IDs.
                        const proc = generateProceduralGaussians({
                            seed: 202705,
                            count: 10,
                            objectId: 7,
                            center: [0, 0, -2.5],
                            spread: [0.55, 0.45, 0.45],
                            logScaleRange: [-2.1, -1.5],
                            opacityLogitRange: [-0.2, 1.2],
                        })
                        const permuted = [
                            'rot_3', 'rot_2', 'rot_1', 'rot_0',
                            'scale_2', 'scale_1', 'scale_0',
                            'opacity',
                            'f_dc_2', 'f_dc_1', 'f_dc_0',
                            'z', 'y', 'x',
                        ]
                        const plyBytes = encodeGaussianPly(proc.rawVertices, { propertyOrder: permuted })
                        const customAttributes = [
                            { name: 'customSignal', format: 'rgba32f', defaultValue: [0.25, -0.5, 0.75, 1] },
                            { name: 'customFlags', format: 'rgba8', defaultValue: [11, 22, 33, 255] },
                        ]
                        const customSlotValues = (slot) => ({
                            customSignal: [slot + 0.25, -slot * 0.5, 0.75, 1],
                            customFlags: [(slot * 19) & 0xFF, 180 - slot, 44, 255],
                        })

                        const procRes = await createGaussianPointResource(backend, proc.points, {
                            budget,
                            objectId: 7,
                            localTransform,
                            customAttributes,
                            customSlotValues,
                        })
                        const { resource: plyRes } = await loadGaussianPlyIntoPointResource(backend, plyBytes, {
                            budget,
                            objectId: 7,
                            localTransform,
                            customAttributes,
                            customSlotValues,
                        })

                        const assertBitIdenticalAttributes = async (resA, resB, names, label) => {
                            for (const name of names) {
                                const dA = (await resA.readAttribute(name)).data
                                const dB = (await resB.readAttribute(name)).data
                                check(dA.byteLength === dB.byteLength, `${label}: ${name} byte length mismatch`)
                                const bA = new Uint8Array(dA.buffer, dA.byteOffset, dA.byteLength)
                                const bB = new Uint8Array(dB.buffer, dB.byteOffset, dB.byteLength)
                                for (let i = 0; i < bA.length; i++) {
                                    check(bA[i] === bB[i], `${label}: ${name} byte ${i} mismatch`)
                                }
                            }
                        }

                        const assertImagesClose = (imgA, imgB, tol, label) => {
                            check(imgA.length === imgB.length, `${label}: buffer length mismatch`)
                            let maxDiff = 0
                            for (let i = 0; i < imgA.length; i++) {
                                const diff = Math.abs(imgA[i] - imgB[i])
                                if (diff > maxDiff) maxDiff = diff
                            }
                            check(maxDiff <= tol, `${label}: max pixel diff ${maxDiff} > ${tol}`)
                        }

                        await assertBitIdenticalAttributes(
                            procRes,
                            plyRes,
                            ['xyz', 'vel', 'legacyRgba', 'ids', 'linearColor', 'scale', 'rotation', 'customSignal', 'customFlags'],
                            `${backendName} proc vs ply attributes`
                        )

                        const procView = new GaussianRenderer(backend, procRes)
                        const plyView = new GaussianRenderer(backend, plyRes)
                        const renders = {}
                        for (const projection of ['perspective', 'orthographic']) {
                            const procOut = procView.render(camera, { ...raster, projection })
                            const plyOut = plyView.render(camera, { ...raster, projection })
                            const imgProc = await read(backend, budget, procOut.texture)
                            const imgPly = await read(backend, budget, plyOut.texture)
                            assertImagesClose(imgProc, imgPly, 1e-5, `${backendName}/${projection}: procedural vs PLY`)
                            const procIds = await readProjectedIds(backend, budget, procRes, procOut)
                            const plyIds = await readProjectedIds(backend, budget, plyRes, plyOut)
                            check(JSON.stringify(procIds) === JSON.stringify(plyIds), `${projection}: tie order mismatch`)
                            renders[projection] = {
                                orderIds: plyIds,
                                procPixels: extractPixels(imgProc, raster),
                                pixels: extractPixels(imgPly, raster),
                            }
                        }

                        // 2. Fixture portable-reopen-gpu: round-trip PLY-backed and procedural-backed resources
                        //    (including non-default unknown custom attributes) through Portable v2 ZIP in
                        //    a fresh Node process.
                        const imgPlyBaseline = await read(backend, budget, plyView.render(camera, { ...raster, projection: 'perspective' }).texture)
                        const origCustomSignal = (await plyRes.readAttribute('customSignal')).data
                        const origCustomFlags = (await plyRes.readAttribute('customFlags')).data
                        for (let slot = 0; slot < proc.count; slot++) {
                            const expectedSig = customSlotValues(slot).customSignal
                            const expectedFlg = customSlotValues(slot).customFlags
                            for (let c = 0; c < 4; c++) {
                                check(origCustomSignal[slot * 4 + c] === Math.fround(expectedSig[c]), `orig customSignal slot ${slot}[${c}]`)
                                check(origCustomFlags[slot * 4 + c] === expectedFlg[c], `orig customFlags slot ${slot}[${c}]`)
                            }
                        }

                        const exportedPly = await exportGaussianSourcePackage(plyRes, baseFiles, {
                            kind: 'ply',
                            profile: GAUSSIAN_PLY_PROFILE,
                            plyBytes,
                            operatorParams: { normalizeAxes: 'right-handed-local' },
                        })
                        const reopenedPlyFiles = b64ToFileMap(await window.roundTripZipInFreshProcess(fileMapToB64(exportedPly.files)))
                        const reopenedPly = await importGaussianSourcePackage(backend, reopenedPlyFiles, { budget })
                        await assertBitIdenticalAttributes(
                            plyRes,
                            reopenedPly.resource,
                            ['xyz', 'vel', 'legacyRgba', 'ids', 'linearColor', 'scale', 'rotation', 'customSignal', 'customFlags'],
                            `${backendName} reopened PLY attributes`
                        )
                        const reopenedPlyView = new GaussianRenderer(backend, reopenedPly.resource)
                        const imgReopenedPly = await read(backend, budget, reopenedPlyView.render(camera, { ...raster, projection: 'perspective' }).texture)
                        assertImagesClose(imgReopenedPly, imgPlyBaseline, 1e-5, `${backendName}: reopened PLY render`)
                        check(reopenedPly.plyBytes.length === plyBytes.length, 'reopened PLY byte length mismatch')
                        for (let i = 0; i < plyBytes.length; i++) {
                            check(reopenedPly.plyBytes[i] === plyBytes[i], `reopened PLY byte differed at ${i}`)
                        }
                        check(reopenedPly.sourceMetadata.profile === GAUSSIAN_PLY_PROFILE, 'reopened PLY profile mismatch')
                        check(reopenedPly.sourceMetadata.operatorParams?.normalizeAxes === 'right-handed-local', 'reopened PLY operatorParams mismatch')
                        const reopenedSignal = (await reopenedPly.resource.readAttribute('customSignal')).data
                        const reopenedFlags = (await reopenedPly.resource.readAttribute('customFlags')).data
                        for (let i = 0; i < origCustomSignal.length; i++) {
                            check(reopenedSignal[i] === origCustomSignal[i], `reopened customSignal differed at ${i}`)
                        }
                        for (let i = 0; i < origCustomFlags.length; i++) {
                            check(reopenedFlags[i] === origCustomFlags[i], `reopened customFlags differed at ${i}`)
                        }
                        reopenedPlyView.dispose()
                        reopenedPly.resource.dispose()

                        const exportedProc = await exportGaussianSourcePackage(procRes, baseFiles, {
                            kind: 'procedural',
                            profile: GAUSSIAN_PLY_PROFILE,
                            seed: proc.seed,
                            operatorParams: proc.operatorParams,
                        })
                        const reopenedProcFiles = b64ToFileMap(await window.roundTripZipInFreshProcess(fileMapToB64(exportedProc.files)))
                        const reopenedProc = await importGaussianSourcePackage(backend, reopenedProcFiles, { budget })
                        await assertBitIdenticalAttributes(
                            procRes,
                            reopenedProc.resource,
                            ['xyz', 'vel', 'legacyRgba', 'ids', 'linearColor', 'scale', 'rotation', 'customSignal', 'customFlags'],
                            `${backendName} reopened procedural attributes`
                        )
                        check(reopenedProc.sourceMetadata.seed === proc.seed, 'reopened procedural seed mismatch')
                        check(JSON.stringify(reopenedProc.sourceMetadata.operatorParams) === JSON.stringify(proc.operatorParams), 'reopened procedural operatorParams mismatch')
                        const reopenedProcView = new GaussianRenderer(backend, reopenedProc.resource)
                        const imgReopenedProc = await read(backend, budget, reopenedProcView.render(camera, { ...raster, projection: 'perspective' }).texture)
                        assertImagesClose(imgReopenedProc, imgPlyBaseline, 1e-5, `${backendName}: reopened procedural render`)
                        const reopenedProcSignal = (await reopenedProc.resource.readAttribute('customSignal')).data
                        const reopenedProcFlags = (await reopenedProc.resource.readAttribute('customFlags')).data
                        for (let i = 0; i < origCustomSignal.length; i++) {
                            check(reopenedProcSignal[i] === origCustomSignal[i], `reopened procedural customSignal differed at ${i}`)
                        }
                        for (let i = 0; i < origCustomFlags.length; i++) {
                            check(reopenedProcFlags[i] === origCustomFlags[i], `reopened procedural customFlags differed at ${i}`)
                        }
                        reopenedProcView.dispose()
                        reopenedProc.resource.dispose()
                        procView.dispose()
                        procRes.dispose()

                        // 3. Fixture malformed-and-budget-gate: attach a secondary orthographic view,
                        //    verify per-category accounting, refuse malformed/mismatched replacements
                        //    untouched, test required-1 / required / required+1 on PLY replacement and
                        //    viewport resize, remove secondary view, and dispose with 0 survivors.
                        const secondaryView = new GaussianRenderer(backend, plyRes)
                        secondaryView.render(camera, { ...raster, projection: 'orthographic' })
                        checkLive(budget, tracker)
                        const breakdown = budget.breakdown().byCategory
                        const measured = measurePipelineBytes({ backend }).byCategory
                        for (const category of ['object', 'order', 'view', 'target']) {
                            const uniforms = category === 'view' && backend.device ? 2 * 160 : 0
                            check(measured[category] + uniforms === breakdown[category], `wrong ${category} accounting: ${measured[category] + uniforms} vs ${breakdown[category]}`)
                        }

                        const assertUntouched = async (label, snapshot) => {
                            check(plyRes.revision === snapshot.revision, `${label}: revision mutated`)
                            check(budget.liveBytes === snapshot.liveBytes, `${label}: liveBytes mutated`)
                            check(tracker.allocations === snapshot.allocations, `${label}: allocated GPU handles`)
                            check(
                                snapshot.handles.size === tracker.live.size &&
                                [...snapshot.handles.keys()].every(h => tracker.live.has(h)),
                                `${label}: live GPU handle set changed`
                            )
                            checkLive(budget, tracker)
                            const out = plyView.render(camera, { ...raster, projection: 'perspective' })
                            const prevLimit = budget.limitBytes
                            budget.setLimitBytes(Infinity)
                            try {
                                const after = await read(backend, budget, out.texture)
                                for (let i = 0; i < after.length; i++) {
                                    check(after[i] === snapshot.pixels[i], `${label}: rendered pixels mutated at ${i}`)
                                }
                            } finally {
                                budget.setLimitBytes(prevLimit)
                            }
                        }

                        const snap = () => ({
                            revision: plyRes.revision,
                            liveBytes: budget.liveBytes,
                            allocations: tracker.allocations,
                            handles: new Map(tracker.live),
                            pixels: imgPlyBaseline,
                        })

                        // 3a. Unknown PLY property (f_rest_0).
                        const validHeaderText = new TextDecoder('ascii').decode(plyBytes.subarray(0, decodeGaussianPly(plyBytes).headerBytes))
                        const badPropHeader = new TextEncoder().encode(validHeaderText.replace('end_header\n', 'property float f_rest_0\nend_header\n'))
                        const badPropPly = new Uint8Array(badPropHeader.byteLength + 60)
                        badPropPly.set(badPropHeader, 0)
                        const sUnknown = snap()
                        let badPropErr = null
                        try {
                            await replacePointResourceFromGaussianPly(plyRes, badPropPly)
                        } catch (e) { badPropErr = e }
                        check(badPropErr instanceof GaussianPlyError && badPropErr.code === 'unknown-property', 'unknown property must fail')
                        await assertUntouched('unknown property PLY', sUnknown)

                        // 3b. Subnormal scale (-95).
                        const subnormalPly = encodeGaussianPly([{
                            x: 0, y: 0, z: -2, f_dc_0: 0, f_dc_1: 0, f_dc_2: 0,
                            opacity: 0, scale_0: 0, scale_1: 0, scale_2: 0, rot_0: 1, rot_1: 0, rot_2: 0, rot_3: 0,
                        }])
                        // Corrupt the encoded payload so the rejection exercises replacement.
                        const payload = new DataView(subnormalPly.buffer, subnormalPly.byteOffset + subnormalPly.byteLength - GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX)
                        payload.setFloat32(GAUSSIAN_PLY_PROPERTIES.indexOf('scale_0') * 4, -95, true)
                        const sSubnormal = snap()
                        let subnormalErr = null
                        try {
                            await replacePointResourceFromGaussianPly(plyRes, subnormalPly)
                        } catch (e) { subnormalErr = e }
                        check(subnormalErr instanceof GaussianPlyError && subnormalErr.code === 'invalid-scale', 'subnormal scale must fail')
                        await assertUntouched('subnormal scale PLY', sSubnormal)

                        // 3c. Truncated PLY payload.
                        const sTrunc = snap()
                        let truncErr = null
                        try {
                            await replacePointResourceFromGaussianPly(plyRes, plyBytes.subarray(0, plyBytes.byteLength - 1))
                        } catch (e) { truncErr = e }
                        check(truncErr instanceof GaussianPlyError && truncErr.code === 'payload-truncated', 'truncated PLY must fail')
                        await assertUntouched('truncated PLY', sTrunc)

                        // 3d. Mismatched Portable v2 layout package (missing live custom attribute).
                        const mismatchedFiles = new Map(exportedPly.files)
                        const mismatchedDef = JSON.parse(new TextDecoder().decode(mismatchedFiles.get('definition.json')))
                        mismatchedDef.pointAttributeLayout.attributes = mismatchedDef.pointAttributeLayout.attributes.filter(a => a.name !== 'customFlags')
                        mismatchedFiles.set('definition.json', new TextEncoder().encode(`${JSON.stringify(mismatchedDef, null, 2)}\n`))
                        const sMismatch = snap()
                        let mismatchErr = null
                        try {
                            await replacePointResourceFromGaussianSourcePackage(plyRes, mismatchedFiles)
                        } catch (e) { mismatchErr = e }
                        check(mismatchErr instanceof PointAttributeLayoutError, 'mismatched layout package must fail')
                        await assertUntouched('mismatched layout package', sMismatch)

                        // 4a. Bounded-memory simultaneous old+new residency for PLY replacement:
                        //     required - 1 (refused untouched), required (admitted), required + 1 (admitted).
                        const nextProc = generateProceduralGaussians({ seed: 99, count: 16, objectId: 7 })
                        const nextPly = encodeGaussianPly(nextProc.rawVertices)
                        // 16 slots in 4x4: 7 rgba32f (112 B) + 2 rgba8 (8 B) = 120 B/texel * 16 = 1920 B.
                        const nextResidencyBytes = 16 * (7 * 16 + 2 * 4)
                        const sBudget = snap()
                        const requiredReplace = budget.liveBytes + nextResidencyBytes
                        budget.setLimitBytes(requiredReplace - 1)
                        let budgetErr = null
                        try {
                            await replacePointResourceFromGaussianPly(plyRes, nextPly)
                        } catch (e) { budgetErr = e }
                        check(
                            budgetErr instanceof GpuMemoryBudgetError || (budgetErr instanceof GaussianPlyError && budgetErr.code === 'gpu-budget-exceeded'),
                            `expected budget refusal, got ${budgetErr}`
                        )
                        await assertUntouched('PLY replace required - 1', sBudget)

                        budget.setLimitBytes(requiredReplace)
                        tracker.resetPeak()
                        await replacePointResourceFromGaussianPly(plyRes, nextPly)
                        check(plyRes.capacity === 16 && plyRes.revision > sBudget.revision, 'admitted replacement at required did not commit')
                        check(tracker.peak <= requiredReplace, `driver peak ${tracker.peak} exceeded required ${requiredReplace}`)
                        checkLive(budget, tracker)

                        // Subsequent replacement admitted at required + 1.
                        const thirdProc = generateProceduralGaussians({ seed: 100, count: 16, objectId: 7 })
                        const thirdPly = encodeGaussianPly(thirdProc.rawVertices)
                        const revBeforePlusOne = plyRes.revision
                        const requiredPlusOne = budget.liveBytes + nextResidencyBytes + 1
                        budget.setLimitBytes(requiredPlusOne)
                        tracker.resetPeak()
                        await replacePointResourceFromGaussianPly(plyRes, thirdPly)
                        check(plyRes.revision > revBeforePlusOne, 'admitted replacement at required + 1 did not commit')
                        check(tracker.peak <= requiredPlusOne, `driver peak ${tracker.peak} exceeded required + 1`)
                        checkLive(budget, tracker)

                        // Render replaced resource (resize point-dependent view storage under budget).
                        budget.setLimitBytes(Infinity)
                        const replacedOut = plyView.render(camera, { ...raster, projection: 'perspective' })
                        secondaryView.render(camera, { ...raster, projection: 'orthographic' })
                        checkLive(budget, tracker)
                        const imgAfterReplace = await read(backend, budget, replacedOut.texture)
                        const replacedPixels = extractPixels(imgAfterReplace, raster)

                        // 4b. Viewport resize bounded-memory gate (required - 1 refused, required & required + 1 admitted),
                        //     then secondary view removal, then clean disposal with 0 surviving handles.
                        const resizeDims = { width: 257, height: 213 }
                        const sResize = {
                            revision: plyRes.revision,
                            liveBytes: budget.liveBytes,
                            allocations: tracker.allocations,
                            handles: new Map(tracker.live),
                            pixels: imgAfterReplace,
                        }
                        const requiredResize = budget.liveBytes + resizeDims.width * resizeDims.height * 16
                        budget.setLimitBytes(requiredResize - 1)
                        let resizeRefused = false
                        try {
                            plyView.render(camera, { ...resizeDims, projection: 'perspective' })
                        } catch (e) {
                            if (!(e instanceof GpuMemoryBudgetError) || e.requiredBytes !== requiredResize) throw e
                            resizeRefused = true
                        }
                        check(resizeRefused, 'viewport resize at required - 1 must be refused')
                        await assertUntouched('viewport resize required - 1', sResize)

                        for (const extra of [0, 1]) {
                            const dims = extra ? raster : resizeDims
                            const req = budget.liveBytes + dims.width * dims.height * 16
                            budget.setLimitBytes(req + extra)
                            tracker.resetPeak()
                            const out = plyView.render(camera, { ...dims, projection: 'perspective' })
                            check(tracker.peak === req, `viewport resize peak ${tracker.peak} !== ${req}`)
                            checkLive(budget, tracker)
                            budget.setLimitBytes(Infinity)
                            const resizedRead = await read(backend, budget, out.texture)
                            check(resizedRead.length === dims.width * dims.height * 4, 'resized readback length')
                        }

                        secondaryView.dispose()
                        checkLive(budget, tracker)
                        const afterSecondaryRemoval = await read(backend, budget, plyView.render(camera, { ...raster, projection: 'perspective' }).texture)
                        for (let i = 0; i < afterSecondaryRemoval.length; i++) {
                            check(afterSecondaryRemoval[i] === imgAfterReplace[i], 'secondary view removal changed primary output')
                        }

                        plyView.dispose()
                        plyRes.dispose()
                        check(budget.liveBytes === 0 && budget.liveCount === 0, `leaked budget bytes: ${budget.liveBytes}`)
                        check(tracker.live.size === 0 && backend.textures.size === 0, `leaked GPU handles: ${tracker.live.size}/${backend.textures.size}`)

                        let validationError = null
                        if (backend.gl) {
                            const err = backend.gl.getError()
                            if (err !== backend.gl.NO_ERROR) validationError = `gl.getError()=0x${err.toString(16)}`
                        } else if (backend.device) {
                            await backend.queue.onSubmittedWorkDone()
                            const err = await backend.device.popErrorScope()
                            if (err) validationError = err.message
                        }
                        check(!validationError && gpuErrors.length === 0, `GPU errors: ${validationError || gpuErrors.join('; ')}`)

                        return {
                            backend: actualBackend,
                            points: proc.points,
                            thirdPoints: thirdProc.points,
                            renders,
                            replacedPixels,
                            survivors: tracker.live.size,
                        }
                    } finally {
                        backend.destroy()
                        backend.device?.destroy()
                    }
                }, {
                    baseUrl,
                    backendName,
                    baseFilesB64,
                    localTransform,
                    camera,
                    raster,
                })

                assert.deepEqual(errors, [], `${backendName}: console/page errors`)
                assert.equal(res.survivors, 0, `${backendName}: zero surviving handles`)

                // Verify full nonzero-pixel images and tie order against the double-precision analytic
                // oracle BEFORE comparing WebGL2 and WebGPU.
                for (const projection of PROJECTION_MODES) {
                    verifyAgainstAnalyticOracle(res.points, res.renders[projection].procPixels, {
                        projection,
                        backend: backendName,
                        localTransform,
                        label: `${backendName}/${projection} procedural`,
                    })
                    const oracle = verifyAgainstAnalyticOracle(res.points, res.renders[projection].pixels, {
                        projection,
                        backend: backendName,
                        localTransform,
                        label: `${backendName}/${projection} ply`,
                    })
                    assert.deepEqual(res.renders[projection].orderIds, oracle.orderIds, `${backendName}/${projection}: tie order vs oracle`)
                }
                verifyAgainstAnalyticOracle(res.thirdPoints, res.replacedPixels, {
                    projection: 'perspective',
                    backend: backendName,
                    localTransform,
                    label: `${backendName}/perspective replaced`,
                })
                backendResults[backendName] = res
            } finally {
                await page.close()
            }
        }

        // Cross-backend agreement check (WebGL2 vs WebGPU) across every nonzero pixel.
        for (const projection of PROJECTION_MODES) {
            const glPixels = backendResults.webgl2.renders[projection].pixels
            const gpuPixels = backendResults.webgpu.renders[projection].pixels
            assert.equal(glPixels.length, gpuPixels.length, `${projection}: WebGL2 vs WebGPU nonzero pixel count`)
            let maxBackendDiff = 0
            for (let i = 0; i < glPixels.length; i++) {
                assert.equal(glPixels[i][0], gpuPixels[i][0], `${projection}: pixel ${i} x mismatch`)
                assert.equal(glPixels[i][1], gpuPixels[i][1], `${projection}: pixel ${i} row mismatch`)
                for (let c = 2; c < 6; c++) {
                    maxBackendDiff = Math.max(maxBackendDiff, Math.abs(glPixels[i][c] - gpuPixels[i][c]))
                }
            }
            assert.ok(maxBackendDiff <= ORACLE_TOLERANCE, `${projection}: WebGL2/WebGPU diff ${maxBackendDiff} > ${ORACLE_TOLERANCE}`)
        }
        console.log('PASS procedural/PLY GPU render, Portable v2 round-trip, malformed refusal, and bounded-memory gate on WebGL2 and WebGPU')
    } finally {
        await browser?.close()
        await releaseServer()
    }
})
