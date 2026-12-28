#!/usr/bin/env node
/**
 * Procedural Gaussian Generation & Narrow DC-Only PLY Import CPU Oracle,
 * Validation, and Fresh-Process Portable v2 Package Round-Trip Suite.
 *
 * Run: node --test shaders/tests/test_gaussian_ply_import.mjs
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { packageEntries, zipEntries } from '../../scripts/package-portable.mjs'
import {
    GpuMemoryBudget,
    GpuMemoryBudgetError,
    PointAttributeLayoutError,
    PointResource,
    fileMapFromZip,
} from '../src/index.js'
import {
    GAUSSIAN_PLY_DECODED_BYTES_PER_VERTEX,
    GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX,
    GAUSSIAN_PLY_MAX_HEADER_BYTES,
    GAUSSIAN_PLY_PROFILE,
    GAUSSIAN_PLY_PROPERTIES,
    GAUSSIAN_SOURCE_METADATA_ASSET,
    GAUSSIAN_SOURCE_PLY_ASSET,
    GaussianPlyError,
    createGaussianPointResource,
    decodeGaussianPly,
    encodeGaussianPly,
    exportGaussianSourcePackage,
    generateProceduralGaussians,
    importGaussianSourcePackage,
    loadGaussianPlyIntoPointResource,
    normalizeGaussianRawVertex,
    replacePointResourceFromGaussianPly,
    replacePointResourceFromGaussianSourcePackage,
} from '../src/runtime/gaussian-ply.js'
import { drawOrder, project, rotationRows, sample } from './helpers/gaussian-oracle.mjs'
import {
    CUSTOM_FLAGS_DEFAULT,
    CUSTOM_SIGNAL_DEFAULT,
    buildLayoutV1RoundtripFixture,
} from './helpers/point-attribute-layout-fixtures.mjs'

const INDEX_MODULE_URL = pathToFileURL(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/index.js')
).href
const PLY_MODULE_URL = pathToFileURL(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/runtime/gaussian-ply.js')
).href

function near(actual, expected, eps = 1e-6, label = '') {
    assert.ok(
        Math.abs(actual - expected) <= eps,
        `${label}: expected ${expected} +/- ${eps}, got ${actual} (diff ${Math.abs(actual - expected)})`
    )
}

function makeRawVertex(overrides = {}) {
    return {
        x: 0,
        y: 0,
        z: -2,
        f_dc_0: 0,
        f_dc_1: 0,
        f_dc_2: 0,
        opacity: 0,
        scale_0: 0,
        scale_1: 0,
        scale_2: 0,
        rot_0: 1,
        rot_1: 0,
        rot_2: 0,
        rot_3: 0,
        ...overrides,
    }
}

function buildCustomHeaderPly(headerText, payloadBytes) {
    const header = typeof headerText === 'string' ? new TextEncoder().encode(headerText) : headerText
    const out = new Uint8Array(header.byteLength + payloadBytes.byteLength)
    out.set(header, 0)
    out.set(payloadBytes, header.byteLength)
    return out
}

function createMemoryTrackedMockBackend() {
    if (!globalThis.GPUBufferUsage) globalThis.GPUBufferUsage = { COPY_DST: 8, MAP_READ: 1 }
    if (!globalThis.GPUMapMode) globalThis.GPUMapMode = { READ: 1 }
    const textures = new Map()
    const formatBpp = (format) => (format === 'rgba32f' || format === 'rgba32float' ? 16 : 4)
    let nextHandleId = 0

    const device = {
        createBuffer({ size }) {
            const raw = new Uint8Array(size)
            return {
                size,
                _raw: raw,
                async mapAsync() {},
                getMappedRange() { return raw.buffer },
                unmap() {},
                destroy() {},
            }
        },
        createCommandEncoder() {
            const ops = []
            return {
                copyTextureToBuffer(src, dst, copySize) {
                    ops.push({ src, dst, copySize })
                },
                finish() { return { ops } },
            }
        },
    }

    const queue = {
        writeTexture({ texture }, uploadBytes, { bytesPerRow }, { width, height }) {
            const src = uploadBytes instanceof Uint8Array
                ? uploadBytes
                : new Uint8Array(uploadBytes.buffer, uploadBytes.byteOffset, uploadBytes.byteLength)
            const bpp = formatBpp(texture.format)
            const rowBytes = width * bpp
            for (let row = 0; row < height; row++) {
                texture._bytes.set(
                    src.subarray(row * bytesPerRow, row * bytesPerRow + rowBytes),
                    row * rowBytes
                )
            }
        },
        submit(commandBuffers) {
            for (const cmd of commandBuffers) {
                for (const { src, dst, copySize } of cmd.ops) {
                    const bpp = formatBpp(src.texture.format)
                    const rowBytes = copySize.width * bpp
                    for (let row = 0; row < copySize.height; row++) {
                        dst.buffer._raw.set(
                            src.texture._bytes.subarray(row * rowBytes, (row + 1) * rowBytes),
                            row * dst.bytesPerRow
                        )
                    }
                }
            }
        },
        async onSubmittedWorkDone() {},
    }

    const backend = {
        device,
        queue,
        textures,
        getName() { return 'webgpu' },
        createTexture(id, spec) {
            const format = spec.format === 'rgba32float' ? 'rgba32f' : (spec.format === 'rgba8unorm' ? 'rgba8' : spec.format)
            const bpp = formatBpp(format)
            const bytes = new Uint8Array(spec.width * spec.height * bpp)
            const handle = {
                _id: ++nextHandleId,
                width: spec.width,
                height: spec.height,
                format,
                _bytes: bytes,
                destroy() { this._destroyed = true },
            }
            const rec = { id, width: spec.width, height: spec.height, format, gpuFormat: format, handle }
            textures.set(id, rec)
            return rec
        },
        destroyTexture(id) {
            const rec = textures.get(id)
            if (rec) {
                rec.handle.destroy()
                textures.delete(id)
            }
        },
    }

    return backend
}

function writeFileMapToDir(dir, fileMap) {
    for (const [relPath, bytes] of fileMap.entries()) {
        const dest = path.join(dir, ...relPath.split('/'))
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, bytes)
    }
}

function reopenGaussianPackageInFreshProcess(zipPath, backendProfile) {
    const script = `
        import fs from 'node:fs'
        import { fileMapFromZip, loadPortablePackage } from ${JSON.stringify(INDEX_MODULE_URL)}
        import { GAUSSIAN_SOURCE_METADATA_ASSET, decodeGaussianPly } from ${JSON.stringify(PLY_MODULE_URL)}
        const zipBytes = new Uint8Array(fs.readFileSync(${JSON.stringify(zipPath)}))
        const unzipped = await fileMapFromZip(zipBytes)
        if (!unzipped.files || unzipped.diagnostics.length > 0) {
            throw new Error('unzip failed: ' + JSON.stringify(unzipped.diagnostics))
        }
        const loaded = loadPortablePackage(unzipped.files, { backend: ${JSON.stringify(backendProfile)}, requirePointPayloads: true })
        if (!loaded.definition || loaded.diagnostics.length > 0) {
            throw new Error('load failed: ' + JSON.stringify(loaded.diagnostics))
        }
        const metaBytes = loaded.assets.get(GAUSSIAN_SOURCE_METADATA_ASSET)
        const sourceMetadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(metaBytes))
        let decodedPly = null
        let plyBase64 = null
        if (sourceMetadata.kind === 'ply') {
            const rawPly = loaded.assets.get(sourceMetadata.sourceAsset)
            decodedPly = decodeGaussianPly(rawPly, { profile: sourceMetadata.profile, objectId: sourceMetadata.objectId })
            plyBase64 = Buffer.from(rawPly).toString('base64')
        }
        const assetsB64 = Object.fromEntries(
            [...loaded.assets.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([k, v]) => [k, Buffer.from(v).toString('base64')])
        )
        console.log(JSON.stringify({
            layout: loaded.pointAttributeLayout,
            sourceMetadata,
            decodedPlyCount: decodedPly ? decodedPly.count : null,
            plyBase64,
            assetsB64,
        }))
    `
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        encoding: 'utf8',
    })
    return JSON.parse(stdout)
}

test('ply-reference: neutral point, rotated unequal ellipsoid, reversed property order, and asymmetric WXYZ quaternion', () => {
    // Neutral isolated point: f_dc = 0 -> linear 0.21404114, opacity = 0 -> 0.5, rot = (1,0,0,0).
    const neutralBytes = encodeGaussianPly([makeRawVertex()])
    const neutral = decodeGaussianPly(neutralBytes)
    assert.equal(neutral.profile, GAUSSIAN_PLY_PROFILE)
    assert.equal(neutral.count, 1)
    assert.equal(neutral.payloadBytes, GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX)
    const [p0] = neutral.points
    assert.deepEqual(p0.center, [0, 0, -2])
    assert.deepEqual(p0.scale, [1, 1, 1])
    assert.deepEqual(p0.rotation, [0, 0, 0, 1])
    near(p0.color[0], 0.21404114, 1e-6, 'neutral R linear')
    near(p0.color[1], 0.21404114, 1e-6, 'neutral G linear')
    near(p0.color[2], 0.21404114, 1e-6, 'neutral B linear')
    near(p0.color[3], 0.5, 1e-6, 'neutral opacity')
    assert.deepEqual(p0.id, [0, 0, 0, 0])

    // 90-degree Z rotation (WXYZ = (1,0,0,1)) with reversed property order.
    const reversedOrder = [...GAUSSIAN_PLY_PROPERTIES].reverse()
    const rotZ90Bytes = encodeGaussianPly([
        makeRawVertex({
            scale_0: Math.log(0.02),
            scale_1: Math.log(0.04),
            scale_2: Math.log(0.01),
            rot_0: 1,
            rot_1: 0,
            rot_2: 0,
            rot_3: 1,
        }),
    ], { propertyOrder: reversedOrder })
    const rotZ90 = decodeGaussianPly(rotZ90Bytes)
    assert.deepEqual(rotZ90.propertyOrder, reversedOrder)
    const [rz] = rotZ90.points
    near(rz.rotation[0], 0, 1e-6, 'rotZ90 qx')
    near(rz.rotation[1], 0, 1e-6, 'rotZ90 qy')
    near(rz.rotation[2], Math.SQRT1_2, 1e-6, 'rotZ90 qz')
    near(rz.rotation[3], Math.SQRT1_2, 1e-6, 'rotZ90 qw')
    const size200 = { width: 200, height: 200 }
    for (const backend of ['webgl2', 'webgpu']) {
        for (const projection of ['perspective', 'orthographic']) {
            const proj = project(rz, { projection, backend, size: size200 })
            assert.ok(proj, `${backend}/${projection} rotZ90 projected`)
            near(Math.sqrt(proj.xx), 2, 1e-4, `${backend}/${projection} swapped sx`)
            near(Math.sqrt(proj.yy), 1, 1e-4, `${backend}/${projection} swapped sy`)
            near(proj.xy, 0, 1e-4, `${backend}/${projection} zero xy`)
        }
    }

    // Asymmetric WXYZ (4,1,2,3) checked against exact rotation rows (4,-20,22)/30, (28,10,4)/30, (-10,20,20)/30.
    const asymBytes = encodeGaussianPly([
        makeRawVertex({
            scale_0: Math.log(0.04),
            scale_1: Math.log(0.02),
            scale_2: Math.log(0.01),
            rot_0: 4,
            rot_1: 1,
            rot_2: 2,
            rot_3: 3,
        }),
    ], { propertyOrder: reversedOrder })
    const [asym] = decodeGaussianPly(asymBytes).points
    const rows = rotationRows(asym.rotation)
    const expectedRows = [
        [4 / 30, -20 / 30, 22 / 30],
        [28 / 30, 10 / 30, 4 / 30],
        [-10 / 30, 20 / 30, 20 / 30],
    ]
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
            near(rows[r][c], expectedRows[r][c], 1e-6, `asym row[${r}][${c}]`)
        }
    }
    for (const backend of ['webgl2', 'webgpu']) {
        for (const projection of ['perspective', 'orthographic']) {
            const proj = project(asym, { projection, backend, size: size200 })
            assert.ok(proj)
            near(proj.xx, (4 ** 2 * 4 + 20 ** 2 + 22 ** 2 * 0.25) / 900, 1e-4, `${backend}/${projection} asym xx`)
            near(proj.yy, (28 ** 2 * 4 + 10 ** 2 + 4 ** 2 * 0.25) / 900, 1e-4, `${backend}/${projection} asym yy`)
            const expectedXy = (4 * 28 * 4 - 20 * 10 + 22 * 4 * 0.25) / 900
            near(proj.xy, expectedXy, 1e-4, `${backend}/${projection} asym xy`)
        }
    }
})

test('procedural-vs-ply: seeded procedural Gaussians and equivalent DC-only PLY agree identically on fields, tie order, and oracle pixels under transforms', () => {
    const procA = generateProceduralGaussians({
        seed: 202705,
        count: 12,
        objectId: 7,
        center: [0, 0, -2.5],
        spread: [0.6, 0.5, 0.5],
    })
    const procB = generateProceduralGaussians({
        seed: 202705,
        count: 12,
        objectId: 7,
        center: [0, 0, -2.5],
        spread: [0.6, 0.5, 0.5],
    })
    assert.deepEqual(procA.points, procB.points, 'procedural generation must be deterministic for a fixed seed')

    const permutedOrder = [
        'rot_3', 'rot_2', 'rot_1', 'rot_0',
        'scale_2', 'scale_1', 'scale_0',
        'opacity',
        'f_dc_2', 'f_dc_1', 'f_dc_0',
        'z', 'y', 'x',
    ]
    const plyBytes = encodeGaussianPly(procA.rawVertices, { propertyOrder: permutedOrder })
    const decoded = decodeGaussianPly(plyBytes, { objectId: 7 })
    assert.deepEqual(decoded.points, procA.points, 'decoded PLY points must exactly match seeded procedural points')

    const angle = Math.PI / 6
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    const localTransform = [
        c, s, 0, 0,
        -s, c, 0, 0,
        0, 0, 1, 0,
        0.15, -0.1, -0.25, 1,
    ]
    for (const backend of ['webgl2', 'webgpu']) {
        for (const projection of ['perspective', 'orthographic']) {
            const orderProc = drawOrder(procA.points, { projection, backend, localTransform })
            const orderPly = drawOrder(decoded.points, { projection, backend, localTransform })
            assert.deepEqual(
                orderPly.map(p => p.id),
                orderProc.map(p => p.id),
                `${backend}/${projection}: identical draw/tie order`
            )
            assert.ok(orderProc.length > 0, 'at least one projected procedural Gaussian is visible')
            for (const [col, row] of [[100, 100], [80, 110], [120, 90], [60, 60]]) {
                assert.deepEqual(
                    sample(orderPly, col, row),
                    sample(orderProc, col, row),
                    `${backend}/${projection} pixel (${col},${row}) must match identically`
                )
            }
        }
    }

    // Four-point equal-Z overlap tie check: initial point IDs follow vertex order 0..3.
    const sh1 = 0.5 / (1 / Math.sqrt(4 * Math.PI))
    const sh0 = -0.5 / (1 / Math.sqrt(4 * Math.PI))
    const overlapRaw = [
        makeRawVertex({ z: -2, f_dc_0: sh1, f_dc_1: sh0, f_dc_2: sh0, opacity: 0, scale_0: Math.log(0.25), scale_1: Math.log(0.25), scale_2: Math.log(0.25) }),
        makeRawVertex({ z: -2, f_dc_0: sh0, f_dc_1: sh1, f_dc_2: sh0, opacity: 0, scale_0: Math.log(0.25), scale_1: Math.log(0.25), scale_2: Math.log(0.25) }),
        makeRawVertex({ z: -2, f_dc_0: sh0, f_dc_1: sh0, f_dc_2: sh1, opacity: 0, scale_0: Math.log(0.25), scale_1: Math.log(0.25), scale_2: Math.log(0.25) }),
        makeRawVertex({ z: -2, f_dc_0: sh1, f_dc_1: sh1, f_dc_2: sh1, opacity: 0, scale_0: Math.log(0.25), scale_1: Math.log(0.25), scale_2: Math.log(0.25) }),
    ]
    const overlapDecoded = decodeGaussianPly(encodeGaussianPly(overlapRaw), { objectId: 3 })
    assert.deepEqual(overlapDecoded.points.map(p => p.birthId), [0, 1, 2, 3])
    const overlapOrder = drawOrder(overlapDecoded.points, { projection: 'perspective', backend: 'webgl2' })
    assert.deepEqual(overlapOrder.map(p => p.id[3]), [0, 1, 2, 3])
})

function malformedVertexBytes(changes) {
    const bytes = encodeGaussianPly([makeRawVertex()])
    const payload = new DataView(bytes.buffer, bytes.byteOffset + bytes.byteLength - GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX)
    for (const [name, value] of Object.entries(changes)) {
        payload.setFloat32(GAUSSIAN_PLY_PROPERTIES.indexOf(name) * 4, value, true)
    }
    return bytes
}

test('PLY encoder rejects transforms that cannot decode after float32 conversion', () => {
    const propertyOrder = [...GAUSSIAN_PLY_PROPERTIES].reverse()
    for (const [change, code] of [
        [{ scale_0: 1000 }, 'invalid-scale'],
        [{ scale_1: -1000 }, 'invalid-scale'],
        [{ scale_2: -95 }, 'invalid-scale'],
        [{ rot_0: 0 }, 'zero-quaternion'],
        [{ rot_0: 1e-50 }, 'zero-quaternion'],
    ]) {
        assert.throws(() => encodeGaussianPly([makeRawVertex(), makeRawVertex(change)], { propertyOrder }),
            err => err instanceof GaussianPlyError && err.code === code)
    }
})

test('ply-malformed: narrow DC-only profile refuses every disallowed header, payload, numeric, and budget case', () => {
    const validBytes = encodeGaussianPly([makeRawVertex()])
    const validHeaderEnd = decodeGaussianPly(validBytes).headerBytes
    const validPayload = validBytes.subarray(validHeaderEnd)
    const validHeader = new TextDecoder('ascii').decode(validBytes.subarray(0, validHeaderEnd))

    const expectReject = (label, fn, expectedCode) => {
        assert.throws(
            fn,
            err => err instanceof GaussianPlyError && (!expectedCode || err.code === expectedCode),
            `${label}: expected GaussianPlyError(${expectedCode || '*'})`
        )
    }

    // Numeric / vertex payload rejections.
    expectReject('NaN x', () => decodeGaussianPly(encodeGaussianPly([makeRawVertex({ x: Number.NaN })])), 'non-finite-value')
    expectReject('Infinity z', () => decodeGaussianPly(encodeGaussianPly([makeRawVertex({ z: Number.POSITIVE_INFINITY })])), 'non-finite-value')
    expectReject('float32 overflow x', () => normalizeGaussianRawVertex(makeRawVertex({ x: 1e39 })), 'non-finite-value')
    expectReject('inherited raw property', () => normalizeGaussianRawVertex(Object.create(makeRawVertex())), 'missing-property')
    expectReject('scale +1000', () => decodeGaussianPly(malformedVertexBytes({ scale_0: 1000 })), 'invalid-scale')
    expectReject('scale -1000', () => decodeGaussianPly(malformedVertexBytes({ scale_1: -1000 })), 'invalid-scale')
    expectReject('scale -95 subnormal', () => decodeGaussianPly(malformedVertexBytes({ scale_2: -95 })), 'invalid-scale')
    expectReject('zero quaternion', () => decodeGaussianPly(malformedVertexBytes({ rot_0: 0, rot_1: 0, rot_2: 0, rot_3: 0 })), 'zero-quaternion')

    // Payload length rejections.
    expectReject('truncated payload', () => decodeGaussianPly(validBytes.subarray(0, validBytes.byteLength - 1)), 'payload-truncated')
    const surplus = new Uint8Array(validBytes.byteLength + 1)
    surplus.set(validBytes)
    expectReject('surplus trailing byte', () => decodeGaussianPly(surplus), 'payload-surplus')

    // Raw header byte / syntax rejections.
    const highByteHeader = new Uint8Array(validBytes)
    highByteHeader[4] = 0xF0
    expectReject('non-ASCII header byte 0xF0', () => decodeGaussianPly(highByteHeader), 'invalid-header-byte')
    expectReject('CR in header', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('\n', '\r\n'), validPayload)), 'invalid-header-byte')
    expectReject('property float32 alias', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('property float x', 'property float32 x'), validPayload)), 'invalid-property-line')
    expectReject('property list line', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('end_header\n', 'property list uchar int vertex_indices\nend_header\n'), validPayload)), 'invalid-property-line')
    expectReject('comment line', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('end_header\n', 'comment disallowed\nend_header\n'), validPayload)), 'invalid-property-line')
    expectReject('blank line', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('end_header\n', '\nend_header\n'), validPayload)), 'invalid-property-line')
    expectReject('unknown property f_rest_0', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('end_header\n', 'property float f_rest_0\nend_header\n'), new Uint8Array(60))), 'unknown-property')
    expectReject('unknown property Red (uppercase)', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('end_header\n', 'property float Red\nend_header\n'), new Uint8Array(60))), 'unknown-property')
    expectReject('duplicate property', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('property float y', 'property float x'), validPayload)), 'duplicate-property')
    expectReject('missing property', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('property float rot_3\n', ''), new Uint8Array(52))), 'missing-property')
    expectReject('extra element', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('end_header\n', 'element face 0\nend_header\n'), validPayload)), 'invalid-property-line')
    expectReject('Number.MAX_SAFE_INTEGER vertex count', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('element vertex 1', `element vertex ${Number.MAX_SAFE_INTEGER}`), validPayload)), 'invalid-vertex-count')
    expectReject('zero vertex count', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('element vertex 1', 'element vertex 0'), new Uint8Array(0))), 'invalid-element')
    expectReject('double space in element vertex', () => decodeGaussianPly(buildCustomHeaderPly(validHeader.replace('element vertex 1', 'element  vertex 1'), validPayload)), 'invalid-element')

    // Header exceeding 4096 bytes.
    const hugeHeader = new Uint8Array(GAUSSIAN_PLY_MAX_HEADER_BYTES + 16).fill(0x20)
    expectReject('header > 4096 bytes', () => decodeGaussianPly(hugeHeader), 'header-too-large-or-unterminated')

    // Pre-multiplication budget boundaries: 55/56 input and 79/80 GPU.
    expectReject('input budget 55 fails', () => decodeGaussianPly(validBytes, { inputBudgetBytes: GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX - 1 }), 'input-budget-exceeded')
    assert.equal(decodeGaussianPly(validBytes, { inputBudgetBytes: GAUSSIAN_PLY_INPUT_BYTES_PER_VERTEX }).count, 1)
    expectReject('GPU budget 79 fails', () => decodeGaussianPly(validBytes, { remainingGpuBudgetBytes: GAUSSIAN_PLY_DECODED_BYTES_PER_VERTEX - 1 }), 'gpu-budget-exceeded')
    assert.equal(decodeGaussianPly(validBytes, { remainingGpuBudgetBytes: GAUSSIAN_PLY_DECODED_BYTES_PER_VERTEX }).count, 1)

    // Unsupported and non-string profile selection.
    expectReject('unsupported profile', () => decodeGaussianPly(validBytes, { profile: 'ascii-1.0' }), 'unsupported-profile')
    expectReject('Symbol profile', () => decodeGaussianPly(validBytes, { profile: Symbol('ply') }), 'unsupported-profile')
})

test('portable-source-roundtrip: fresh-process Portable v2 ZIP preserves source bytes/seed, profile, operator params, and non-default unknown custom attributes; malformed/over-budget/mismatched replacement preserves prior set', async () => {
    const backend = createMemoryTrackedMockBackend()
    const budget = new GpuMemoryBudget()
    const baseFixture = buildLayoutV1RoundtripFixture()

    const proc = generateProceduralGaussians({
        seed: 987654,
        count: 6,
        objectId: 11,
        center: [0.1, -0.2, -3.0],
        spread: [0.4, 0.3, 0.2],
    })
    const plyBytes = encodeGaussianPly(proc.rawVertices)
    const customAttributes = [
        { name: 'customSignal', format: 'rgba32f', defaultValue: [...CUSTOM_SIGNAL_DEFAULT] },
        { name: 'customFlags', format: 'rgba8', defaultValue: [...CUSTOM_FLAGS_DEFAULT] },
    ]
    const customSlotValues = (slot) => ({
        customSignal: [slot + 0.5, slot * 2.25, -slot - 0.125, 1],
        customFlags: [(slot * 17) & 0xFF, 200 - slot, 33, 255],
    })

    const customTransform = [
        0, 1, 0, 0,
        -1, 0, 0, 0,
        0, 0, 1, 0,
        0.25, -0.5, -0.75, 1,
    ]
    // 1. PLY-backed Gaussian resource -> Portable v2 ZIP -> fresh process -> reopen.
    const { resource: plyRes } = await loadGaussianPlyIntoPointResource(backend, plyBytes, {
        budget,
        objectId: 11,
        localTransform: customTransform,
        customAttributes,
        customSlotValues,
    })

    // Confirm non-default per-slot custom payloads were actually written (not left at defaults).
    const initialSignal = (await plyRes.readAttribute('customSignal')).data
    const initialFlags = (await plyRes.readAttribute('customFlags')).data
    for (let slot = 0; slot < 6; slot++) {
        const expectedSignal = customSlotValues(slot).customSignal
        const expectedFlags = customSlotValues(slot).customFlags
        for (let c = 0; c < 4; c++) {
            assert.equal(initialSignal[slot * 4 + c], Math.fround(expectedSignal[c]), `initial customSignal slot ${slot}[${c}]`)
            assert.equal(initialFlags[slot * 4 + c], expectedFlags[c], `initial customFlags slot ${slot}[${c}]`)
        }
    }

    const exportedPlyPkg = await exportGaussianSourcePackage(plyRes, baseFixture.files, {
        kind: 'ply',
        profile: GAUSSIAN_PLY_PROFILE,
        plyBytes,
        operatorParams: { normalizeAxes: 'right-handed-local' },
    })

    // 2. Procedural-backed Gaussian resource -> Portable v2 ZIP -> fresh process -> reopen.
    const procRes = await createGaussianPointResource(backend, proc.points, {
        budget,
        objectId: 11,
        localTransform: customTransform,
        customAttributes,
        customSlotValues,
    })
    const exportedProcPkg = await exportGaussianSourcePackage(procRes, baseFixture.files, {
        kind: 'procedural',
        profile: GAUSSIAN_PLY_PROFILE,
        seed: proc.seed,
        operatorParams: proc.operatorParams,
    })

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gaussian-ply-pkg-'))
    try {
        for (const [label, pkg] of [['ply', exportedPlyPkg], ['proc', exportedProcPkg]]) {
            const pkgDir = path.join(tmpDir, label)
            writeFileMapToDir(pkgDir, pkg.files)
            const zipPath = path.join(tmpDir, `${label}.zip`)
            fs.writeFileSync(zipPath, zipEntries(packageEntries(pkgDir)))

            for (const backendProfile of ['webgl2', 'webgpu']) {
                const reopened = reopenGaussianPackageInFreshProcess(zipPath, backendProfile)
                assert.deepEqual(reopened.sourceMetadata, pkg.sourceMetadata, `${label}/${backendProfile}: metadata round-tripped in fresh process`)
                assert.deepEqual(reopened.layout, pkg.layout, `${label}/${backendProfile}: layout (including custom attributes) round-tripped`)
                if (label === 'ply') {
                    assert.equal(reopened.decodedPlyCount, 6)
                    assert.equal(reopened.plyBase64, Buffer.from(plyBytes).toString('base64'))
                }
            }

            const unzipped = await fileMapFromZip(new Uint8Array(fs.readFileSync(zipPath)))
            assert.deepEqual(unzipped.diagnostics, [])
            const restored = await importGaussianSourcePackage(backend, unzipped.files, { budget })
            try {
                assert.deepEqual(restored.sourceMetadata, pkg.sourceMetadata)
                assert.equal(restored.resource.capacity, 6)
                assert.equal(restored.resource.objectId, 11, `${label}: objectId preserved`)
                assert.deepEqual(Array.from(restored.resource.localTransform), customTransform, `${label}: localTransform preserved`)
                const restoredSignal = (await restored.resource.readAttribute('customSignal')).data
                const restoredFlags = (await restored.resource.readAttribute('customFlags')).data
                assert.deepEqual(restoredSignal, initialSignal, `${label}: unknown customSignal rgba32f payload preserved`)
                assert.deepEqual(restoredFlags, initialFlags, `${label}: unknown customFlags rgba8 payload preserved`)
                assert.deepEqual(
                    (await restored.resource.readAttribute('linearColor')).data,
                    (await plyRes.readAttribute('linearColor')).data,
                    `${label}: linearColor preserved`
                )
            } finally {
                restored.resource.dispose()
            }
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }

    // 3. Non-Gaussian target resource is refused without mutating state.
    const ordinaryPoints = PointResource.createStandalone({
        backend,
        budget,
        width: 2,
        height: 2,
        capacity: 4,
        kind: 'points',
    })
    try {
        await assert.rejects(
            () => replacePointResourceFromGaussianPly(ordinaryPoints, plyBytes),
            err => err instanceof GaussianPlyError && err.code === 'invalid-resource-kind'
        )
        await assert.rejects(
            () => exportGaussianSourcePackage(ordinaryPoints, baseFixture.files, { kind: 'ply', plyBytes }),
            err => err instanceof GaussianPlyError && err.code === 'invalid-resource-kind'
        )
    } finally {
        ordinaryPoints.dispose()
    }

    // 4. Malformed PLY, undeclared custom attribute, mismatched layout package, and over-budget
    // replacements must leave prior live resource intact.
    const priorRevision = plyRes.revision
    const priorXyz = new Float32Array((await plyRes.readAttribute('xyz')).data)
    const priorHandles = new Set(plyRes.getOwnedTextureIds().map(id => backend.textures.get(id).handle))
    const priorLiveBytes = budget.liveBytes
    const priorTextures = backend.textures.size

    const assertUntouched = async (label) => {
        assert.equal(plyRes.revision, priorRevision, `${label}: must not advance revision`)
        assert.deepEqual((await plyRes.readAttribute('xyz')).data, priorXyz, `${label}: must preserve prior xyz`)
        const currentHandles = new Set(plyRes.getOwnedTextureIds().map(id => backend.textures.get(id).handle))
        assert.equal(currentHandles.size, priorHandles.size, `${label}: handle count unchanged`)
        for (const h of priorHandles) assert.ok(currentHandles.has(h), `${label}: live handle identity unchanged`)
        assert.equal(budget.liveBytes, priorLiveBytes, `${label}: must not leak budget bytes`)
        assert.equal(backend.textures.size, priorTextures, `${label}: must not leak textures`)
    }

    const malformed = malformedVertexBytes({ scale_0: -95 })
    await assert.rejects(
        () => replacePointResourceFromGaussianPly(plyRes, malformed),
        err => err instanceof GaussianPlyError && err.code === 'invalid-scale'
    )
    await assertUntouched('subnormal scale')

    // Invalid custom slot tuple and undeclared custom attribute must fail BEFORE staging/resizing.
    const resizedPly = encodeGaussianPly(generateProceduralGaussians({ seed: 7, count: 9, objectId: 11 }).rawVertices)
    await assert.rejects(
        () => replacePointResourceFromGaussianPly(plyRes, resizedPly, {
            customSlotValues: () => ({ customFlags: [300, 0, 0, 255] }),
        }),
        err => err instanceof GaussianPlyError && err.code === 'invalid-slot-value'
    )
    assert.equal(plyRes.capacity, 6)
    await assertUntouched('out-of-range rgba8 custom value')

    await assert.rejects(
        () => replacePointResourceFromGaussianPly(plyRes, resizedPly, {
            customSlotValues: () => ({ undeclaredAttr: [1, 2, 3, 4] }),
        }),
        err => err instanceof GaussianPlyError && err.code === 'invalid-slot-value'
    )
    assert.equal(plyRes.capacity, 6)
    await assertUntouched('undeclared custom attribute')

    // Mismatched layout package (missing live custom attribute) must fail before replacement.
    const mismatchedFiles = new Map(exportedPlyPkg.files)
    const mismatchedDef = JSON.parse(new TextDecoder().decode(mismatchedFiles.get('definition.json')))
    mismatchedDef.pointAttributeLayout.attributes = mismatchedDef.pointAttributeLayout.attributes.filter(a => a.name !== 'customFlags')
    mismatchedFiles.set('definition.json', new TextEncoder().encode(`${JSON.stringify(mismatchedDef, null, 2)}\n`))
    await assert.rejects(
        () => replacePointResourceFromGaussianSourcePackage(plyRes, mismatchedFiles),
        err => err instanceof PointAttributeLayoutError
    )
    await assertUntouched('mismatched layout package')

    // Over-budget replacement (limit = required - 1, then exact required, then required + 1).
    const replacementProc = generateProceduralGaussians({ seed: 42, count: 9, objectId: 11 })
    const replacementPly = encodeGaussianPly(replacementProc.rawVertices)
    // 9 slots in 3x3: owned attrs = xyz, vel, ids, linearColor, scale, rotation, customSignal (7 * 16 B) + legacyRgba, customFlags (2 * 4 B) = 120 B/texel * 9 = 1080 B.
    const newResidencyBytes = 9 * (7 * 16 + 2 * 4)
    const required = priorLiveBytes + newResidencyBytes
    budget.setLimitBytes(required - 1)
    await assert.rejects(
        () => replacePointResourceFromGaussianPly(plyRes, replacementPly),
        err => err instanceof GpuMemoryBudgetError || (err instanceof GaussianPlyError && err.code === 'gpu-budget-exceeded')
    )
    await assertUntouched('budget required - 1')

    // Admitted at exact old + new residency limit (`required`).
    budget.setLimitBytes(required)
    const replaced = await replacePointResourceFromGaussianPly(plyRes, replacementPly)
    assert.equal(replaced.decoded.count, 9)
    assert.equal(plyRes.capacity, 9)
    assert.ok(plyRes.revision > priorRevision)

    // Admitted at `required + 1` on a subsequent replacement.
    const secondProc = generateProceduralGaussians({ seed: 43, count: 9, objectId: 11 })
    const secondPly = encodeGaussianPly(secondProc.rawVertices)
    const revBeforePlusOne = plyRes.revision
    budget.setLimitBytes(budget.liveBytes + newResidencyBytes + 1)
    const replacedPlusOne = await replacePointResourceFromGaussianPly(plyRes, secondPly)
    assert.equal(replacedPlusOne.decoded.count, 9)
    assert.ok(plyRes.revision > revBeforePlusOne)

    // Clean disposal leaves zero live budget bytes and zero surviving textures.
    plyRes.dispose()
    procRes.dispose()
    assert.equal(budget.liveBytes, 0)
    assert.equal(budget.liveCount, 0)
    assert.equal(backend.textures.size, 0)
    assert.equal(GAUSSIAN_SOURCE_PLY_ASSET, 'assets/gaussian-source.ply')
    assert.equal(GAUSSIAN_SOURCE_METADATA_ASSET, 'assets/gaussian-source.json')
})
