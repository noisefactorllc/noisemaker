#!/usr/bin/env node
/**
 * Versioned Typed-Point Attribute Layout — CPU Contract & Package Round-Trip Suite
 *
 * Fixtures:
 *   - `layout-v1-roundtrip`: version 1 layout with built-in attributes and two
 *     unknown custom attributes (`rgba32f` and `rgba8`), each with a non-zero
 *     `defaultValue`, whose payloads are `assets/*.bin` files in the package.
 *   - `layout-mismatch`: the same package with exactly one change per variant:
 *     changed attribute format, missing payload, payload of the wrong size,
 *     unsupported layout version, and duplicate attribute name.
 *
 * Run: node --test shaders/tests/test_point_attribute_layout.mjs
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
    checkPointAttributeLayoutCompatibility,
    decodePointAttributePayload,
    encodePointAttributePayload,
    expectedPointAttributePayloadBytes,
    fileMapFromZip,
    loadPortablePackage,
    normalizePointAttributeLayout,
    packageFiles,
} from '../src/index.js'
import { validatePackagePointAttributePayloads } from '../src/portable/point-attribute-layout.js'
import {
    CUSTOM_FLAGS_DEFAULT,
    CUSTOM_SIGNAL_DEFAULT,
    buildExtraLayoutNegativeVariants,
    buildLayoutMismatchVariants,
    buildLayoutV1RoundtripFixture,
} from './helpers/point-attribute-layout-fixtures.mjs'

const PACKAGE_MODULE_URL = pathToFileURL(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/portable/package.js')
).href

function writeFileMapToDir(dir, fileMap) {
    for (const [relPath, bytes] of fileMap.entries()) {
        const dest = path.join(dir, ...relPath.split('/'))
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, bytes)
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
        const assetsB64 = Object.fromEntries(
            [...loaded.assets.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([k, v]) => [k, Buffer.from(v).toString('base64')])
        )
        console.log(JSON.stringify({
            profile: loaded.profile,
            layout: loaded.pointAttributeLayout,
            filesB64,
            assetsB64,
        }))
    `
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        encoding: 'utf8',
    })
    return JSON.parse(stdout)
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
                copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, { width, height }) {
                    ops.push(() => {
                        const rowBytes = width * texture._bpp
                        for (let y = 0; y < height; y++) {
                            buffer._raw.set(
                                texture._raw.subarray(y * rowBytes, (y + 1) * rowBytes),
                                y * bytesPerRow
                            )
                        }
                    })
                },
                copyTextureToTexture({ texture: src }, { texture: dst }) {
                    ops.push(() => { dst._raw.set(src._raw) })
                },
                finish() { return ops },
            }
        },
    }
    const queue = {
        writeTexture({ texture }, data, { bytesPerRow }, { width, height }) {
            const srcBytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            const dstRowBytes = width * texture._bpp
            for (let y = 0; y < height; y++) {
                texture._raw.set(
                    srcBytes.subarray(y * bytesPerRow, y * bytesPerRow + dstRowBytes),
                    y * dstRowBytes
                )
            }
        },
        submit(lists) {
            for (const ops of lists) {
                for (const fn of ops) fn()
            }
        },
        async onSubmittedWorkDone() {},
    }

    return {
        device,
        queue,
        textures,
        createTexture(id, spec) {
            const bpp = formatBpp(spec.format)
            const raw = new Uint8Array(spec.width * spec.height * bpp)
            const handle = { id: `mock_handle_${++nextHandleId}`, _raw: raw, _bpp: bpp }
            textures.set(id, { width: spec.width, height: spec.height, format: spec.format, handle })
            return handle
        },
        destroyTexture(id) {
            textures.delete(id)
        },
    }
}

test('layout-v1-roundtrip survives load, ZIP packaging, and reopen in a fresh process byte-for-byte on both backend profiles', (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-point-layout-roundtrip-'))
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const fixture = buildLayoutV1RoundtripFixture({ width: 4, height: 4, capacity: 14, objectId: 7 })
    const expectedFilesB64 = Object.fromEntries(
        [...fixture.files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => [k, Buffer.from(v).toString('base64')])
    )
    const expectedAssetsB64 = Object.fromEntries(
        Object.entries(fixture.payloads).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => [k, Buffer.from(v).toString('base64')])
    )

    for (const backend of ['webgl2', 'webgpu']) {
        const loaded = loadPortablePackage(fixture.files, { backend, requirePointPayloads: true })
        assert.deepEqual(loaded.diagnostics, [], `${backend}: initial load diagnostics must be empty`)
        assert.equal(loaded.profile, 'v2')
        assert.deepEqual(loaded.pointAttributeLayout, fixture.layout)

        const pkgDir = path.join(tmpDir, `pkg-${backend}`)
        writeFileMapToDir(pkgDir, packageFiles(loaded))
        const zipPath = path.join(tmpDir, `pkg-${backend}.zip`)
        fs.writeFileSync(zipPath, zipEntries(packageEntries(pkgDir)))

        // Second load runs in a fresh Node process from the packaged ZIP archive.
        const reopened = reopenZipInFreshProcess(zipPath, backend)
        assert.equal(reopened.profile, 'v2')
        assert.deepEqual(reopened.layout, fixture.layout, `${backend}: reopened layout declaration must match`)
        assert.deepEqual(reopened.filesB64, expectedFilesB64, `${backend}: every package file must survive byte-for-byte`)
        assert.deepEqual(reopened.assetsB64, expectedAssetsB64, `${backend}: every assets/*.bin payload must survive byte-for-byte`)

        // Verify the two unknown custom attributes kept names, formats, non-zero defaultValues, and exact bytes.
        const customAttrs = reopened.layout.attributes.filter(attr => attr.role === 'custom')
        assert.deepEqual(
            customAttrs.map(({ name, format, defaultValue, asset }) => ({ name, format, defaultValue, asset })),
            [
                {
                    name: 'customSignal',
                    format: 'rgba32f',
                    defaultValue: [...CUSTOM_SIGNAL_DEFAULT],
                    asset: 'assets/points-customSignal.bin',
                },
                {
                    name: 'customFlags',
                    format: 'rgba8',
                    defaultValue: [...CUSTOM_FLAGS_DEFAULT],
                    asset: 'assets/points-customFlags.bin',
                },
            ],
            `${backend}: unknown custom attributes must preserve names, formats, defaultValues, and asset paths`
        )

        const reopenedSignalBytes = new Uint8Array(Buffer.from(reopened.assetsB64['assets/points-customSignal.bin'], 'base64'))
        const reopenedFlagsBytes = new Uint8Array(Buffer.from(reopened.assetsB64['assets/points-customFlags.bin'], 'base64'))
        assert.deepEqual([...reopenedSignalBytes], [...fixture.payloads['assets/points-customSignal.bin']])
        assert.deepEqual([...reopenedFlagsBytes], [...fixture.payloads['assets/points-customFlags.bin']])

        const decodedSignal = decodePointAttributePayload(reopenedSignalBytes, 'rgba32f', 4, 4)
        const decodedFlags = decodePointAttributePayload(reopenedFlagsBytes, 'rgba8', 4, 4)
        assert.deepEqual([...decodedSignal], [...fixture.buffers.customSignal])
        assert.deepEqual([...decodedFlags], [...fixture.buffers.customFlags])
    }
})

test('layout-mismatch variants each fail with their named diagnostic on both backend profiles, and unknown top-level fields still fail unknown-field', () => {
    const fixture = buildLayoutV1RoundtripFixture({ width: 4, height: 4, capacity: 14, objectId: 7 })
    const variants = buildLayoutMismatchVariants(fixture.files)
    const extras = buildExtraLayoutNegativeVariants(fixture.files, 4, 4)

    for (const backend of ['webgl2', 'webgpu']) {
        for (const variant of variants) {
            const loaded = loadPortablePackage(variant.files, {
                backend,
                expectedPointLayout: fixture.layout,
                requirePointPayloads: true,
            })
            assert.equal(loaded.definition, null, `${backend}/${variant.name}: refused package must yield null definition`)
            assert.equal(loaded.pointAttributeLayout, null, `${backend}/${variant.name}: refused package must yield null layout`)
            assert.ok(
                loaded.diagnostics.some(d => d.code === variant.expectedCode && d.path === variant.expectedPath),
                `${backend}/${variant.name}: expected ${variant.expectedCode} at ${variant.expectedPath}, got ${JSON.stringify(loaded.diagnostics)}`
            )

            // Also verify standalone load without expectedPointLayout refuses every canonical mismatch variant.
            const standalone = loadPortablePackage(variant.files, { backend, requirePointPayloads: true })
            assert.equal(standalone.definition, null, `${backend}/${variant.name} standalone must fail`)
            assert.ok(
                standalone.diagnostics.some(d => d.code === variant.expectedCode),
                `${backend}/${variant.name} standalone expected ${variant.expectedCode}, got ${JSON.stringify(standalone.diagnostics)}`
            )
        }

        // Unknown top-level field still fails `unknown-field`.
        const unknownTop = loadPortablePackage(extras.unknownTopLevel, { backend })
        assert.equal(unknownTop.definition, null)
        assert.ok(
            unknownTop.diagnostics.some(d => d.code === 'unknown-field' && d.path === 'outputIds'),
            `${backend}: unknown top-level field must fail unknown-field: ${JSON.stringify(unknownTop.diagnostics)}`
        )

        // Disallowed non-RGBA point format (`rgba16f`) fails `invalid-attribute-format`.
        const badFormat = loadPortablePackage(extras.disallowedFormat, { backend })
        assert.equal(badFormat.definition, null)
        assert.ok(
            badFormat.diagnostics.some(d => d.code === 'invalid-attribute-format' && d.path === 'pointAttributeLayout.attributes.4.format'),
            `${backend}: non-RGBA format must fail invalid-attribute-format: ${JSON.stringify(badFormat.diagnostics)}`
        )

        // Changing a custom attribute format (`customFlags`: rgba8 -> rgba32f) fails
        // `attribute-format-mismatch` when checked against the prior layout.
        const customSingle = loadPortablePackage(extras.customFormatSingleChange, {
            backend,
            expectedPointLayout: fixture.layout,
            requirePointPayloads: true,
        })
        assert.equal(customSingle.definition, null)
        assert.ok(
            customSingle.diagnostics.some(d => d.code === 'attribute-format-mismatch' && d.path === 'pointAttributeLayout.attributes.5.format'),
            `${backend}: custom format change must fail attribute-format-mismatch before payload check: ${JSON.stringify(customSingle.diagnostics)}`
        )

        // Standalone-valid package with retyped custom attribute still fails compatibility check.
        const retypedStandalone = loadPortablePackage(extras.customFormatStandaloneValid, { backend, requirePointPayloads: true })
        assert.deepEqual(retypedStandalone.diagnostics, [])
        const compat = checkPointAttributeLayoutCompatibility(fixture.layout, retypedStandalone.pointAttributeLayout)
        assert.equal(compat.ok, false)
        assert.ok(compat.diagnostics.some(d => d.code === 'attribute-format-mismatch' && d.path === 'pointAttributeLayout.attributes.5.format'))
    }
})

test('PointResource exports, reopens in a fresh process, preserves non-zero custom defaults, and refuses layout-mismatch and over-budget replacement without mutation', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-point-resource-pkg-'))
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const backend = createMemoryTrackedMockBackend()
    const budget = new GpuMemoryBudget({ limitBytes: Infinity })
    const initialFixture = buildLayoutV1RoundtripFixture({ width: 4, height: 4, capacity: 14, objectId: 7 })

    // 1. Create resource from layout-v1-roundtrip and export it back out through PointResource.exportToPortablePackage().
    const resource = await PointResource.fromPortablePackage(initialFixture.files, {
        id: 'cpu_roundtrip_points',
        backend,
        budget,
    })
    assert.equal(resource.activeCount, 2)
    assert.equal(resource.capacity, 14)

    const exported = await resource.exportToPortablePackage(initialFixture.files, { chargeBudget: false })
    const pkgDir = path.join(tmpDir, 'exported')
    writeFileMapToDir(pkgDir, exported.files)
    const zipPath = path.join(tmpDir, 'exported.zip')
    fs.writeFileSync(zipPath, zipEntries(packageEntries(pkgDir)))

    const reopenedFresh = reopenZipInFreshProcess(zipPath, 'webgpu')
    assert.deepEqual(reopenedFresh.layout, initialFixture.layout)
    for (const [assetPath, expectedBytes] of Object.entries(initialFixture.payloads)) {
        const reopenedBytes = new Uint8Array(Buffer.from(reopenedFresh.assetsB64[assetPath], 'base64'))
        assert.deepEqual([...reopenedBytes], [...expectedBytes], `${assetPath} must survive GPU->export->ZIP->fresh-process`)
    }

    // Also reopen into a second PointResource from the ZIP bytes on its own budget
    // and verify respawn applies non-zero custom defaultValues.
    const zipRead = await fileMapFromZip(new Uint8Array(fs.readFileSync(zipPath)))
    assert.deepEqual(zipRead.diagnostics, [])
    const restoredBudget = new GpuMemoryBudget({ limitBytes: Infinity })
    const restored = await PointResource.fromPortablePackage(zipRead.files, {
        id: 'cpu_restored_points',
        backend,
        budget: restoredBudget,
    })
    await restored.respawnIntoSlot(0, { position: [1, 2, 3] })
    const restoredSnap = await restored.readSnapshot()
    assert.deepEqual(restoredSnap.slots[0].custom.customSignal, [...CUSTOM_SIGNAL_DEFAULT])
    assert.deepEqual(restoredSnap.slots[0].custom.customFlags, [...CUSTOM_FLAGS_DEFAULT])
    restored.dispose()
    assert.equal(restoredBudget.liveBytes, 0)

    // 2. Attempt replacement with every layout-mismatch variant + extras -> revision, handles, bytes, and data stay untouched.
    const revBefore = resource.revision
    const handlesBefore = resource.getOwnedGpuHandles()
    const liveBytesBefore = budget.liveBytes
    const signalBefore = Array.from((await resource.readAttribute('customSignal', { chargeBudget: false })).data)
    const flagsBefore = Array.from((await resource.readAttribute('customFlags', { chargeBudget: false })).data)

    const mismatches = buildLayoutMismatchVariants(initialFixture.files)
    const extras = buildExtraLayoutNegativeVariants(initialFixture.files, 4, 4)

    for (const variant of [
        ...mismatches,
        { name: 'unknown-top-level', expectedCode: 'unknown-field', files: extras.unknownTopLevel },
        { name: 'disallowed-format', expectedCode: 'invalid-attribute-format', files: extras.disallowedFormat },
        { name: 'custom-format-single-change', expectedCode: 'attribute-format-mismatch', files: extras.customFormatSingleChange },
        { name: 'custom-format-standalone-valid', expectedCode: 'attribute-format-mismatch', files: extras.customFormatStandaloneValid },
    ]) {
        await assert.rejects(
            () => resource.replaceFromPortablePackage(variant.files),
            (err) => err instanceof PointAttributeLayoutError && err.code === variant.expectedCode,
            `${variant.name} must throw PointAttributeLayoutError(${variant.expectedCode})`
        )
        assert.equal(resource.revision, revBefore, `${variant.name}: revision must stay unchanged`)
        assert.equal(budget.liveBytes, liveBytesBefore, `${variant.name}: liveBytes must stay unchanged`)
        const handlesAfter = resource.getOwnedGpuHandles()
        assert.equal(handlesAfter.size, handlesBefore.size, `${variant.name}: handle count unchanged`)
        for (const [texId, handle] of handlesBefore.entries()) {
            assert.equal(handlesAfter.get(texId), handle, `${variant.name}: handle identity for ${texId} unchanged`)
        }
    }

    // 3. Budget refusal at required - 1, exact admission at required, and admission at required + 1.
    const replacementFixture = buildLayoutV1RoundtripFixture({
        width: 4,
        height: 4,
        capacity: 14,
        objectId: 9,
        centerColor: [0, 255, 0, 255],
        customSignalDefault: [3.25, -4.5, 5.75, 6.0],
        customFlagsDefault: [41, 42, 43, 255],
        customSignalSlot0: [77.5, -88.25, 99.75, 111.0],
        customFlagsSlot0: [12, 34, 56, 200],
    })
    const required = liveBytesBefore * 2
    budget.setLimitBytes(required - 1)
    await assert.rejects(
        () => resource.replaceFromPortablePackage(replacementFixture.files),
        (err) => err instanceof GpuMemoryBudgetError && err.code === 'GPU_MEMORY_BUDGET_EXCEEDED' && err.requiredBytes === required
    )
    assert.equal(resource.revision, revBefore)
    assert.equal(budget.liveBytes, liveBytesBefore)
    assert.deepEqual(Array.from((await resource.readAttribute('customSignal', { chargeBudget: false })).data), signalBefore)
    assert.deepEqual(Array.from((await resource.readAttribute('customFlags', { chargeBudget: false })).data), flagsBefore)

    budget.setLimitBytes(required)
    const replaced = await resource.replaceFromPortablePackage(replacementFixture.files)
    assert.equal(replaced.revision, revBefore + 1)
    assert.equal(budget.peakBytes, required)
    assert.equal(budget.liveBytes, liveBytesBefore)
    assert.deepEqual(
        Array.from((await resource.readAttribute('customSignal', { chargeBudget: false })).data),
        Array.from(replacementFixture.buffers.customSignal)
    )
    assert.deepEqual(
        Array.from((await resource.readAttribute('customFlags', { chargeBudget: false })).data),
        Array.from(replacementFixture.buffers.customFlags)
    )

    budget.setLimitBytes(required + 1)
    const replacedAgain = await resource.replaceFromPortablePackage(initialFixture.files)
    assert.equal(replacedAgain.revision, revBefore + 2)

    resource.dispose()
    assert.equal(budget.liveCount, 0)
    assert.equal(budget.liveBytes, 0)
    assert.equal(backend.textures.size, 0)
})

test('point transforms must remain finite in the float32 resource matrix', () => {
    const localTransform = Array.from({ length: 16 }, (_, i) => Number(i % 5 === 0))
    const read = () => normalizePointAttributeLayout({
        version: 1, kind: 'points', width: 1, height: 1, capacity: 1, localTransform,
        attributes: [
            { name: 'xyz', format: 'rgba32f' },
            { name: 'vel', format: 'rgba32f' },
            { name: 'legacyRgba', format: 'rgba8' },
            { name: 'ids', format: 'rgba32f' },
        ],
    })
    assert.deepEqual(read().layout.localTransform, localTransform)
    localTransform[12] = Number.MAX_VALUE
    const result = read()
    assert.ok(result.diagnostics.some(d => d.path === 'pointAttributeLayout.localTransform' && d.code === 'invalid-value'))
    assert.equal(result.layout, null)
})

function pointLayout() {
    return {
        version: 1, kind: 'points', width: 1, height: 1, capacity: 1,
        attributes: ['xyz', 'vel', 'legacyRgba', 'ids'].map(name => ({
            name, format: name === 'legacyRgba' ? 'rgba8' : 'rgba32f', asset: `assets/${name}.bin`,
        })),
    }
}

test('point layouts retain duplicate and required attribute checks after Set methods change', () => {
    const layout = pointLayout()
    const invalid = pointLayout()
    invalid.attributes[3] = invalid.attributes[0]
    const { has, add } = Set.prototype
    let valid, rejected
    try {
        Set.prototype.has = Set.prototype.add = () => { throw new Error('unexpected Set method') }
        valid = normalizePointAttributeLayout(layout)
        rejected = normalizePointAttributeLayout(invalid)
    } finally {
        Set.prototype.has = has
        Set.prototype.add = add
    }
    assert.deepEqual(valid.diagnostics, [])
    assert.deepEqual(valid.layout.attributes.map(a => a.asset), layout.attributes.map(a => a.asset))
    assert.equal(rejected.layout, null)
    assert.deepEqual(rejected.diagnostics.map(d => d.code), [
        'duplicate-attribute-name', 'duplicate-attribute-asset', 'missing-required-attribute',
    ])
})

test('point layout replacement retains live and format checks after Map methods change', () => {
    const current = pointLayout()
    const candidate = pointLayout()
    candidate.attributes.pop()
    candidate.attributes[0].format = 'rgba8'
    const { get, has, set, values, forEach } = Map.prototype
    let valid, rejected
    try {
        Map.prototype.get = Map.prototype.has = Map.prototype.set = Map.prototype.values = Map.prototype.forEach =
            () => { throw new Error('unexpected Map method') }
        valid = checkPointAttributeLayoutCompatibility(current, current)
        rejected = checkPointAttributeLayoutCompatibility(current, candidate)
    } finally {
        Object.assign(Map.prototype, { get, has, set, values, forEach })
    }
    assert.deepEqual(valid, { ok: true, diagnostics: [] })
    assert.equal(rejected.ok, false)
    assert.deepEqual(rejected.diagnostics.map(d => d.code), ['missing-live-attribute', 'attribute-format-mismatch'])
})

test('a missing attribute never becomes a duplicate through the array prototype', () => {
    const attributes = ['xyz', 'vel', 'legacyRgba', 'ids'].map(name => ({
        name, format: name === 'legacyRgba' ? 'rgba8' : 'rgba32f',
    }))
    attributes.length = 5
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, 4)
    let result
    try {
        Object.defineProperty(Array.prototype, 4, { value: attributes[0], configurable: true, writable: true })
        result = normalizePointAttributeLayout({ version: 1, kind: 'points', width: 2, height: 2, capacity: 4, attributes })
    } finally {
        if (previous) Object.defineProperty(Array.prototype, 4, previous)
        else delete Array.prototype[4]
    }
    assert.equal(result.layout, null)
    assert.deepEqual(result.diagnostics.map(d => [d.code, d.path]), [['invalid-value', 'pointAttributeLayout.attributes.4']])
})

test('an unreadable layout prototype returns a diagnostic', () => {
    const layout = new Proxy({}, { getPrototypeOf() { throw new Error('unavailable') } })
    const result = normalizePointAttributeLayout(layout)
    assert.equal(result.layout, null)
    assert.deepEqual(result.diagnostics.map(d => [d.code, d.path]), [['invalid-value', 'pointAttributeLayout']])
})

test('normalizePointAttributeLayout diagnoses impossible attribute array lengths before allocation', () => {
    const { layout } = buildLayoutV1RoundtripFixture()
    for (const length of [-1, 1.5, 2 ** 32]) {
        const attributes = new Proxy(layout.attributes, {
            get(target, key, receiver) {
                return key === 'length' ? length : Reflect.get(target, key, receiver)
            },
        })
        const result = normalizePointAttributeLayout({ ...layout, attributes })
        assert.equal(result.layout, null)
        assert.ok(result.diagnostics.some(d => d.path === 'pointAttributeLayout.attributes' && d.code === 'invalid-value'))
    }
})

test('normalizePointAttributeLayout copies the checked transform, attribute and tuple lengths', () => {
    const { layout } = buildLayoutV1RoundtripFixture()
    const expected = normalizePointAttributeLayout(layout)
    assert.deepEqual(expected.diagnostics, [])
    function shrinking(values) {
        let reads = 0
        return new Proxy(values, {
            get(target, key, receiver) {
                if (key === 'length' && ++reads > 1) return 0
                return Reflect.get(target, key, receiver)
            },
        })
    }
    const attributes = layout.attributes.map(a => ({ ...a, defaultValue: shrinking(a.defaultValue) }))
    const result = normalizePointAttributeLayout({
        ...layout,
        localTransform: shrinking(layout.localTransform),
        attributes: shrinking(attributes),
    })
    assert.deepEqual(result.diagnostics, [])
    assert.deepEqual(result.layout, expected.layout)
})

test('normalizePointAttributeLayout rejects malformed inputs, reserved keys, Gaussian attributes on ordinary points, and partial asset declarations', () => {
    assert.equal(normalizePointAttributeLayout(null).layout, null)
    assert.equal(normalizePointAttributeLayout([]).layout, null)

    const gaussianOnPoints = normalizePointAttributeLayout({
        version: 1,
        kind: 'points',
        width: 2,
        height: 2,
        capacity: 4,
        attributes: [
            { name: 'xyz', format: 'rgba32f' },
            { name: 'vel', format: 'rgba32f' },
            { name: 'legacyRgba', format: 'rgba8' },
            { name: 'ids', format: 'rgba32f' },
            { name: 'scale', format: 'rgba32f' },
        ],
    })
    assert.equal(gaussianOnPoints.layout, null)
    assert.ok(gaussianOnPoints.diagnostics.some(d => d.code === 'gaussian-attribute-not-allowed'))

    const partialAssets = normalizePointAttributeLayout({
        version: 1,
        kind: 'points',
        width: 2,
        height: 2,
        capacity: 4,
        attributes: [
            { name: 'xyz', format: 'rgba32f', asset: 'assets/points-xyz.bin' },
            { name: 'vel', format: 'rgba32f' },
            { name: 'legacyRgba', format: 'rgba8', asset: 'assets/points-legacyRgba.bin' },
            { name: 'ids', format: 'rgba32f', asset: 'assets/points-ids.bin' },
        ],
    })
    assert.equal(partialAssets.layout, null)
    assert.ok(partialAssets.diagnostics.some(d => d.code === 'missing-attribute-payload' && d.path === 'pointAttributeLayout.attributes.1.asset'))

    const partialExplicitUndefinedAsset = normalizePointAttributeLayout({
        version: 1,
        kind: 'points',
        width: 2,
        height: 2,
        capacity: 4,
        attributes: [
            { name: 'xyz', format: 'rgba32f', asset: 'assets/points-xyz.bin' },
            { name: 'vel', format: 'rgba32f', asset: undefined },
            { name: 'legacyRgba', format: 'rgba8', asset: 'assets/points-legacyRgba.bin' },
            { name: 'ids', format: 'rgba32f', asset: 'assets/points-ids.bin' },
        ],
    })
    assert.equal(partialExplicitUndefinedAsset.layout, null)
    assert.ok(
        partialExplicitUndefinedAsset.diagnostics.some(d => d.code === 'missing-attribute-payload' && d.path === 'pointAttributeLayout.attributes.1.asset'),
        'explicit asset: undefined alongside declared assets must still emit missing-attribute-payload'
    )

    assert.throws(
        () => encodePointAttributePayload(new Float32Array(4), Symbol('bad-format')),
        (err) => err instanceof TypeError && /format must be 'rgba32f' or 'rgba8'/.test(err.message)
    )

    const accessorLayout = {
        version: 1,
        kind: 'points',
        width: 2,
        height: 2,
        capacity: 4,
        attributes: [],
    }
    let getterRan = false
    Object.defineProperty(accessorLayout, 'space', {
        enumerable: true,
        get() {
            getterRan = true
            return 'local'
        },
    })
    const accessorResult = normalizePointAttributeLayout(accessorLayout)
    assert.equal(getterRan, false, 'getters must never execute during layout normalization')
    assert.ok(accessorResult.diagnostics.some(d => d.code === 'accessor-value' && d.path === 'pointAttributeLayout.space'))

    const arrayGetterAttrs = []
    let elemGetterRan = false
    Object.defineProperty(arrayGetterAttrs, 0, {
        enumerable: true,
        get() {
            elemGetterRan = true
            return { name: 'xyz', format: 'rgba32f' }
        },
    })
    const elemGetterRes = normalizePointAttributeLayout({
        version: 1,
        kind: 'points',
        width: 2,
        height: 2,
        capacity: 4,
        attributes: arrayGetterAttrs,
    })
    assert.equal(elemGetterRan, false, 'array element getters must never execute during layout normalization')
    assert.ok(elemGetterRes.diagnostics.some(d => d.code === 'accessor-value' && d.path === 'pointAttributeLayout.attributes.0'))
})

test('PointResource preserves imported attribute order, built-in defaults, and custom payload paths without clobbering unrelated sentinel assets', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-point-layout-preserve-'))
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const encoder = new TextEncoder()
    const decoder = new TextDecoder()
    const sentinelBytes = Uint8Array.of(17, 22, 13)
    const extraSentinelBytes = Uint8Array.of(99, 88, 77, 66)

    const baseFixture = buildLayoutV1RoundtripFixture({ width: 4, height: 4, capacity: 14, objectId: 7 })
    const customFiles = new Map([...baseFixture.files].map(([k, v]) => [k, new Uint8Array(v)]))
    const def = JSON.parse(decoder.decode(customFiles.get('definition.json')))

    // Move customFlags payload to a non-default path, place a sentinel at the default path,
    // move customFlags to index 0 of attributes, and customize vel.defaultValue.
    const flagsPayload = customFiles.get('assets/points-customFlags.bin')
    customFiles.set('assets/my-special.bin', new Uint8Array(flagsPayload))
    customFiles.set('assets/points-customFlags.bin', new Uint8Array(sentinelBytes))
    customFiles.set('assets/points-extraTag.bin', new Uint8Array(extraSentinelBytes))

    const flagsIdx = def.pointAttributeLayout.attributes.findIndex(attr => attr.name === 'customFlags')
    const [flagsEntry] = def.pointAttributeLayout.attributes.splice(flagsIdx, 1)
    flagsEntry.asset = 'assets/my-special.bin'
    def.pointAttributeLayout.attributes.unshift(flagsEntry)
    const velEntry = def.pointAttributeLayout.attributes.find(attr => attr.name === 'vel')
    velEntry.defaultValue = [1, 2, 3, 4]
    customFiles.set('definition.json', encoder.encode(`${JSON.stringify(def, null, 2)}\n`))

    const validated = loadPortablePackage(customFiles, { backend: 'webgpu', requirePointPayloads: true })
    assert.deepEqual(validated.diagnostics, [])

    const backend = createMemoryTrackedMockBackend()
    const budget = new GpuMemoryBudget({ limitBytes: Infinity })
    const resource = await PointResource.fromPortablePackage(customFiles, {
        id: 'preserve_declaration_points',
        backend,
        budget,
    })

    // Live resource layout declaration preserves imported order, vel.defaultValue, and non-default asset path.
    const liveLayout = resource.getAttributeLayout()
    assert.equal(liveLayout.attributes[0].name, 'customFlags')
    assert.equal(liveLayout.attributes[0].asset, 'assets/my-special.bin')
    assert.deepEqual(liveLayout.attributes.find(a => a.name === 'vel').defaultValue, [1, 2, 3, 4])

    // Default save preserves exact declaration, writes customFlags to assets/my-special.bin,
    // creates no duplicates, and leaves unrelated sentinel bytes untouched.
    const exported = await resource.exportToPortablePackage(customFiles, { chargeBudget: false })
    assert.deepEqual(exported.layout, validated.pointAttributeLayout)
    assert.deepEqual([...exported.files.get('assets/points-customFlags.bin')], [...sentinelBytes])
    assert.deepEqual([...exported.files.get('assets/my-special.bin')], [...flagsPayload])
    assert.deepEqual([...exported.files.get('assets/points-extraTag.bin')], [...extraSentinelBytes])

    const pkgDir = path.join(tmpDir, 'preserved')
    writeFileMapToDir(pkgDir, exported.files)
    const zipPath = path.join(tmpDir, 'preserved.zip')
    fs.writeFileSync(zipPath, zipEntries(packageEntries(pkgDir)))

    const reopened = reopenZipInFreshProcess(zipPath, 'webgpu')
    assert.equal(reopened.layout.attributes[0].name, 'customFlags')
    assert.equal(reopened.layout.attributes[0].asset, 'assets/my-special.bin')
    assert.deepEqual(reopened.layout.attributes.find(a => a.name === 'vel').defaultValue, [1, 2, 3, 4])
    assert.deepEqual(
        [...new Uint8Array(Buffer.from(reopened.assetsB64['assets/points-customFlags.bin'], 'base64'))],
        [...sentinelBytes]
    )
    assert.deepEqual(
        [...new Uint8Array(Buffer.from(reopened.assetsB64['assets/my-special.bin'], 'base64'))],
        [...flagsPayload]
    )

    // Explicit relocation onto an unrelated sentinel path must be refused without overwriting sentinel bytes.
    await assert.rejects(
        () => resource.exportToPortablePackage(customFiles, { assetPrefix: 'assets/points-', chargeBudget: false }),
        (err) => err instanceof PointAttributeLayoutError && err.code === 'attribute-asset-collision'
    )
    assert.deepEqual([...customFiles.get('assets/points-customFlags.bin')], [...sentinelBytes])

    // Explicit relocation to a clean free prefix succeeds, removes stale base point payloads, and keeps sentinels.
    const relocated = await resource.exportToPortablePackage(customFiles, { assetPrefix: 'assets/relocated-', chargeBudget: false })
    assert.equal(relocated.layout.attributes[0].asset, 'assets/relocated-customFlags.bin')
    assert.equal(relocated.files.has('assets/my-special.bin'), false, 'stale relocated point payload must be removed')
    assert.deepEqual([...relocated.files.get('assets/points-customFlags.bin')], [...sentinelBytes])

    // Replacement with another reordered/custom-path declaration (plus a brand-new custom attribute)
    // updates the preserved declaration and survives a default export.
    const replaceFiles = new Map([...customFiles].map(([k, v]) => [k, new Uint8Array(v)]))
    const replaceDef = JSON.parse(decoder.decode(replaceFiles.get('definition.json')))
    const extraPayload = new Uint8Array(4 * 4 * 4).fill(77)
    replaceFiles.set('assets/replaced-extra.bin', extraPayload)
    replaceFiles.set('assets/replaced-flags.bin', new Uint8Array(flagsPayload))
    replaceDef.pointAttributeLayout.attributes[0].asset = 'assets/replaced-flags.bin'
    replaceDef.pointAttributeLayout.attributes.find(a => a.name === 'vel').defaultValue = [5, 6, 7, 8]
    replaceDef.pointAttributeLayout.attributes.push({
        name: 'customExtra',
        format: 'rgba8',
        role: 'custom',
        defaultValue: [9, 8, 7, 255],
        asset: 'assets/replaced-extra.bin',
    })
    replaceFiles.set('definition.json', encoder.encode(`${JSON.stringify(replaceDef, null, 2)}\n`))

    const replaced = await resource.replaceFromPortablePackage(replaceFiles)
    assert.equal(replaced.layout.attributes[0].name, 'customFlags')
    assert.equal(replaced.layout.attributes[0].asset, 'assets/replaced-flags.bin')
    assert.deepEqual(replaced.layout.attributes.find(a => a.name === 'vel').defaultValue, [5, 6, 7, 8])
    assert.equal(replaced.layout.attributes.at(-1).name, 'customExtra')
    assert.equal(replaced.layout.attributes.at(-1).asset, 'assets/replaced-extra.bin')

    const exportedAfterReplace = await resource.exportToPortablePackage(replaceFiles, { chargeBudget: false })
    assert.equal(exportedAfterReplace.layout.attributes[0].asset, 'assets/replaced-flags.bin')
    assert.deepEqual(exportedAfterReplace.layout.attributes.find(a => a.name === 'vel').defaultValue, [5, 6, 7, 8])
    assert.equal(exportedAfterReplace.layout.attributes.at(-1).asset, 'assets/replaced-extra.bin')
    assert.deepEqual([...exportedAfterReplace.files.get('assets/points-customFlags.bin')], [...sentinelBytes])

    // Adding a brand-new attribute via applyOperator whose default path collides with an unrelated sentinel
    // must be refused by exportToPortablePackage before overwriting unrelated bytes.
    await resource.applyOperator({
        name: 'addExtraTag',
        reads: ['xyz'],
        writes: ['extraTag'],
        creates: [{ name: 'extraTag', format: 'rgba8', defaultValue: [1, 2, 3, 255] }],
        preserves: 'all-untouched',
        drops: [],
        topologyChange: 'none',
    })
    await assert.rejects(
        () => resource.exportToPortablePackage(replaceFiles, { chargeBudget: false }),
        (err) => err instanceof PointAttributeLayoutError && err.code === 'attribute-asset-collision'
    )
    assert.deepEqual([...replaceFiles.get('assets/points-extraTag.bin')], [...extraSentinelBytes])

    resource.dispose()
    assert.equal(budget.liveBytes, 0)
})

test('replaceFromPortablePackage refuses missing or renamed live attributes before mutating revision, handles, budget, or bytes', async () => {
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()
    const backend = createMemoryTrackedMockBackend()
    const budget = new GpuMemoryBudget({ limitBytes: Infinity })
    const initialFixture = buildLayoutV1RoundtripFixture({ width: 4, height: 4, capacity: 14, objectId: 7 })

    const resource = await PointResource.fromPortablePackage(initialFixture.files, {
        id: 'missing_live_attr_points',
        backend,
        budget,
    })

    const revBefore = resource.revision
    const handlesBefore = resource.getOwnedGpuHandles()
    const liveBytesBefore = budget.liveBytes
    const flagsBefore = Array.from((await resource.readAttribute('customFlags', { chargeBudget: false })).data)

    // 1. Omitting live customFlags and its payload must fail with missing-live-attribute.
    const omittedFiles = new Map([...initialFixture.files].map(([k, v]) => [k, new Uint8Array(v)]))
    omittedFiles.delete('assets/points-customFlags.bin')
    const omittedDef = JSON.parse(decoder.decode(omittedFiles.get('definition.json')))
    omittedDef.pointAttributeLayout.attributes = omittedDef.pointAttributeLayout.attributes.filter(a => a.name !== 'customFlags')
    omittedFiles.set('definition.json', encoder.encode(`${JSON.stringify(omittedDef, null, 2)}\n`))

    assert.deepEqual(loadPortablePackage(omittedFiles, { backend: 'webgpu', requirePointPayloads: true }).diagnostics, [])
    await assert.rejects(
        () => resource.replaceFromPortablePackage(omittedFiles),
        (err) => err instanceof PointAttributeLayoutError &&
            err.code === 'missing-live-attribute' &&
            err.diagnostics.some(d => d.code === 'missing-live-attribute' && d.message.includes('customFlags'))
    )

    // 2. Renaming live customFlags -> customFlagsRenamed must also fail with missing-live-attribute.
    const renamedFiles = new Map([...initialFixture.files].map(([k, v]) => [k, new Uint8Array(v)]))
    const flagsBytes = renamedFiles.get('assets/points-customFlags.bin')
    renamedFiles.delete('assets/points-customFlags.bin')
    renamedFiles.set('assets/points-customFlagsRenamed.bin', flagsBytes)
    const renamedDef = JSON.parse(decoder.decode(renamedFiles.get('definition.json')))
    const flagsEntry = renamedDef.pointAttributeLayout.attributes.find(a => a.name === 'customFlags')
    flagsEntry.name = 'customFlagsRenamed'
    flagsEntry.asset = 'assets/points-customFlagsRenamed.bin'
    renamedFiles.set('definition.json', encoder.encode(`${JSON.stringify(renamedDef, null, 2)}\n`))

    assert.deepEqual(loadPortablePackage(renamedFiles, { backend: 'webgpu', requirePointPayloads: true }).diagnostics, [])
    await assert.rejects(
        () => resource.replaceFromPortablePackage(renamedFiles),
        (err) => err instanceof PointAttributeLayoutError &&
            err.code === 'missing-live-attribute' &&
            err.diagnostics.some(d => d.code === 'missing-live-attribute' && d.message.includes('customFlags'))
    )

    // Prior revision, live bytes, live handle identities, and live customFlags bytes stay completely untouched.
    assert.equal(resource.revision, revBefore)
    assert.equal(budget.liveBytes, liveBytesBefore)
    const handlesAfter = resource.getOwnedGpuHandles()
    assert.equal(handlesAfter.size, handlesBefore.size)
    for (const [texId, handle] of handlesBefore.entries()) {
        assert.equal(handlesAfter.get(texId), handle)
    }
    assert.deepEqual(Array.from((await resource.readAttribute('customFlags', { chargeBudget: false })).data), flagsBefore)

    resource.dispose()
    assert.equal(budget.liveBytes, 0)
})

test('PointAttributeLayoutError formats null-prototype and throwing entry.code values without raw TypeError', () => {
    const nullProto = Object.create(null)
    const badCode = { toString() { throw new Error('boom') } }
    for (const code of [nullProto, badCode, Symbol('c')]) {
        const err = new PointAttributeLayoutError([{ code, path: 'pointAttributeLayout', message: 'bad' }])
        assert.equal(err instanceof PointAttributeLayoutError, true)
        assert.equal(typeof err.code, 'string')
        assert.ok(err.code.length > 0)
    }
})

test('expectedPointAttributePayloadBytes formats Symbol, null-prototype, and throwing inputs safely', () => {
    const toxic = [Symbol('x'), Object.create(null), { toString() { throw new Error('boom') } }]
    for (const bad of toxic) {
        assert.throws(
            () => expectedPointAttributePayloadBytes(bad, 1, 'rgba8'),
            (e) => e instanceof RangeError && /^Point attribute dimensions must be positive safe integers, got /.test(e.message)
        )
        assert.throws(
            () => expectedPointAttributePayloadBytes(1, bad, 'rgba8'),
            (e) => e instanceof RangeError && /^Point attribute dimensions must be positive safe integers, got /.test(e.message)
        )
        assert.throws(
            () => expectedPointAttributePayloadBytes(1, 1, bad),
            (e) => e instanceof TypeError && /^Point attribute format must be 'rgba32f' or 'rgba8', got /.test(e.message)
        )
    }
})

test('payload validation reports invalid dimensions and formats through layout diagnostics', () => {
    const assets = new Map([['points', new Uint8Array(4)]])
    for (const [width, height, format, code] of [
        [0, 1, 'rgba8', 'invalid-value'],
        [Number.MAX_SAFE_INTEGER, 2, 'rgba8', 'invalid-value'],
        [1, 1, 'unknown', 'invalid-attribute-format'],
    ]) {
        const attributes = [{ asset: 'points', name: 'xyz', format }]
        const result = validatePackagePointAttributePayloads({ width, height, attributes }, assets)
        assert.equal(result.length, 1)
        assert.equal(result[0].code, code)
        assert.ok(result[0].path.startsWith('pointAttributeLayout'))
    }
})

test('GAP-802: validatePackagePointAttributePayloads and checkPointAttributeLayoutCompatibility require own option properties', () => {
    const inh = Object.create({ requireAllPayloads: true, basePath: 'evilBase', requireMatchingDimensions: true })
    assert.deepEqual(
        validatePackagePointAttributePayloads({ attributes: [{ name: 'xyz' }] }, new Map(), inh),
        []
    )
    const ownVal = validatePackagePointAttributePayloads(
        { attributes: [{ name: 'xyz' }] },
        new Map(),
        { requireAllPayloads: true, basePath: 'customBase' }
    )
    assert.equal(ownVal.length, 1)
    assert.equal(ownVal[0].path, 'customBase.attributes.0.asset')

    const cur = { version: 1, kind: 'core', width: 2, height: 2, attributes: [] }
    const cand = { version: 1, kind: 'core', width: 4, height: 4, attributes: [] }
    const inhCompat = checkPointAttributeLayoutCompatibility(cur, cand, inh)
    assert.equal(inhCompat.ok, true)
    assert.deepEqual(inhCompat.diagnostics, [])

    const ownCompat = checkPointAttributeLayoutCompatibility(cur, cand, { requireMatchingDimensions: true, basePath: 'customBase' })
    assert.equal(ownCompat.ok, false)
    assert.equal(ownCompat.diagnostics[0].path, 'customBase')
})

test('GAP-811: normalizePointAttributeLayout requires own basePath option property', () => {
    const inh = Object.create({ basePath: 'evilBase' })
    assert.equal(normalizePointAttributeLayout(null, inh).diagnostics[0].path, 'pointAttributeLayout')
    assert.equal(
        normalizePointAttributeLayout(null, Object.assign(Object.create({ basePath: 'evilBase' }), { basePath: undefined })).diagnostics[0].path,
        'pointAttributeLayout'
    )
    assert.equal(normalizePointAttributeLayout(null, { basePath: 'customBase' }).diagnostics[0].path, 'customBase')
})
