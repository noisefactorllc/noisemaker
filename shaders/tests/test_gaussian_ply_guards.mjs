import assert from 'node:assert/strict'
import test from 'node:test'

import {
    GAUSSIAN_PLY_PROFILE,
    GaussianPlyError,
    computeGaussianStorageDimensions,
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

function makeValidRawVertex(overrides = {}) {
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

test('Gaussian replacement snapshots reusable custom tuples before the next callback', async () => {
    const bytes = encodeGaussianPly([makeValidRawVertex(), makeValidRawVertex()])
    for (const tuple of [[0, 0, 0, 0], new Float32Array(4)]) {
        let written
        const resource = {
            kind: 'gaussians', objectId: 0,
            attributes: { heat: { role: 'custom', format: 'rgba32f' } },
            stageReplaceOwnedAttributes() { tuple[0] = 9 },
            writeSlots(rows) { written = rows.map(row => row.custom.heat[0]) },
        }
        await replacePointResourceFromGaussianPly(resource, bytes, {
            customSlotValues(slot) {
                tuple[0] = slot
                return { heat: tuple }
            },
        })
        assert.deepEqual(written, [0, 1])
    }
})

function expectPlyError(fn, code) {
    assert.throws(
        fn,
        (err) => err instanceof GaussianPlyError && err.code === code,
        `expected GaussianPlyError(${code})`
    )
}

async function expectPlyReject(fn, code) {
    await assert.rejects(
        fn,
        (err) => err instanceof GaussianPlyError && err.code === code,
        `expected rejected GaussianPlyError(${code})`
    )
}

test('PLY encoding keeps the declared vertex count when getters shrink or grow the list', () => {
    const vertex = makeValidRawVertex()
    const shrinking = [vertex, vertex]
    Object.defineProperty(shrinking, 0, { get() { shrinking.length = 1; return vertex } })
    expectPlyError(() => encodeGaussianPly(shrinking), 'invalid-input')

    const growing = [vertex]
    Object.defineProperty(growing, 0, { get() { growing.push(vertex); return vertex } })
    assert.deepEqual(encodeGaussianPly(growing), encodeGaussianPly([vertex]))
})

test('Gaussian array options use validated indices without consulting custom iterators', () => {
    const vertex = makeValidRawVertex()
    const center = [1, 2, 3]
    const propertyOrder = Object.keys(vertex)
    for (const list of [center, propertyOrder]) {
        Object.defineProperty(list, Symbol.iterator, { get() { throw new Error('unexpected iterator') } })
    }
    assert.deepEqual(encodeGaussianPly([vertex], { propertyOrder }), encodeGaussianPly([vertex]))
    assert.deepEqual(generateProceduralGaussians({ center }).operatorParams.center, [1, 2, 3])
    Object.defineProperty(center, 0, { get() { center.length = 1; return 1 } })
    assert.throws(() => generateProceduralGaussians({ center }), /center must be 3 finite numbers/)
})

test('Gaussian slot callbacks cannot remove a required point before resource allocation', async () => {
    const { points } = generateProceduralGaussians({ count: 2 })
    await expectPlyReject(() => createGaussianPointResource({}, points, {
        customSlotValues() { points.length = 1 },
    }), 'invalid-input')
})

test('normalizeGaussianRawVertex and encodeGaussianPly reject non-object records, non-iterable propertyOrder, missing or non-numeric properties, and Symbol/null-proto formatting without raw TypeError', () => {
    expectPlyError(() => normalizeGaussianRawVertex(null, 0, Symbol('birth')), 'invalid-input')
    expectPlyError(() => normalizeGaussianRawVertex(null, 0, Object.create(null)), 'invalid-input')
    expectPlyError(() => normalizeGaussianRawVertex([], 0, 0), 'invalid-input')

    const valid = makeValidRawVertex()
    expectPlyError(() => encodeGaussianPly([valid], { propertyOrder: 123 }), 'invalid-property-order')
    expectPlyError(() => encodeGaussianPly([valid], { propertyOrder: {} }), 'invalid-property-order')
    expectPlyError(() => encodeGaussianPly([valid], { propertyOrder: 'xyz' }), 'invalid-property-order')
    expectPlyError(() => encodeGaussianPly([[]]), 'invalid-input')
    expectPlyError(() => encodeGaussianPly([{}]), 'missing-property')
    expectPlyError(() => encodeGaussianPly([Object.create(valid)]), 'missing-property')
    expectPlyError(() => encodeGaussianPly([{ ...valid, x: Symbol('x') }]), 'invalid-input')
    expectPlyError(() => encodeGaussianPly([{ ...valid, x: '0' }]), 'invalid-input')
    expectPlyError(() => encodeGaussianPly([{ ...valid, x: 1n }]), 'invalid-input')
})

test('Gaussian PLY encoding rejects values outside finite float32 before writing a file', () => {
    const valid = makeValidRawVertex()
    const propertyOrder = Object.keys(valid).reverse()
    for (const prop of propertyOrder) {
        for (const value of [1e39, -1e39, NaN, Infinity, -Infinity]) {
            expectPlyError(() => encodeGaussianPly([valid, { ...valid, [prop]: value }], { propertyOrder }), 'non-finite-value')
        }
    }

    const max = 3.4028234663852886e38
    const bytes = encodeGaussianPly([{ ...valid, x: max, y: -max }], { propertyOrder })
    assert.deepEqual(decodeGaussianPly(bytes).points[0].center, [max, -max, -2])
})

test('Gaussian PLY decoding rejects non-finite floats in external data', () => {
    const bytes = encodeGaussianPly([makeValidRawVertex()])
    const { headerBytes } = decodeGaussianPly(bytes)
    for (const value of [NaN, Infinity, -Infinity]) {
        new DataView(bytes.buffer, bytes.byteOffset).setFloat32(headerBytes, value, true)
        expectPlyError(() => decodeGaussianPly(bytes), 'non-finite-value')
    }
})

test('generateProceduralGaussians and computeGaussianStorageDimensions reject non-iterable or falsy vector options and unsafe dimension counts/products', () => {
    for (const key of ['center', 'spread', 'logScaleRange', 'opacityLogitRange']) {
        assert.throws(() => generateProceduralGaussians({ [key]: 123 }), RangeError)
        assert.throws(() => generateProceduralGaussians({ [key]: {} }), RangeError)
        assert.throws(() => generateProceduralGaussians({ [key]: false }), RangeError)
        assert.throws(() => generateProceduralGaussians({ [key]: 0 }), RangeError)
        assert.throws(() => generateProceduralGaussians({ [key]: '' }), RangeError)
        assert.throws(() => generateProceduralGaussians({ [key]: null }), RangeError)
    }

    assert.throws(() => computeGaussianStorageDimensions(1e20), RangeError)
    assert.throws(() => computeGaussianStorageDimensions(Number.MAX_SAFE_INTEGER), RangeError)
    assert.throws(() => computeGaussianStorageDimensions(1, { width: 1e9, height: 1e9 }), RangeError)
    assert.throws(() => computeGaussianStorageDimensions(1, { width: 1e20, height: 1 }), RangeError)
})

test('gaussian point resource and package helpers validate point records, customSlotValues, explicit budgets, Symbol resource kinds, cyclic operatorParams, and preloaded diagnostics', async () => {
    const valid = makeValidRawVertex()
    const validPoint = normalizeGaussianRawVertex(valid)
    const validBytes = encodeGaussianPly([valid])

    await expectPlyReject(() => createGaussianPointResource({}, [null]), 'invalid-input')
    await expectPlyReject(() => createGaussianPointResource({}, [{}]), 'invalid-input')
    await expectPlyReject(
        () => createGaussianPointResource({}, [{ ...validPoint, center: 123 }]),
        'invalid-input'
    )
    await expectPlyReject(
        () => createGaussianPointResource({}, [validPoint], { customSlotValues: 123 }),
        'invalid-slot-value'
    )

    await expectPlyReject(
        () => loadGaussianPlyIntoPointResource({}, validBytes, { remainingGpuBudgetBytes: '' }),
        'invalid-budget'
    )
    await expectPlyReject(
        () => loadGaussianPlyIntoPointResource({}, validBytes, { remainingGpuBudgetBytes: false }),
        'invalid-budget'
    )
    await expectPlyReject(
        () => loadGaussianPlyIntoPointResource({}, validBytes, { remainingGpuBudgetBytes: '1000' }),
        'invalid-budget'
    )
    await expectPlyReject(
        () => loadGaussianPlyIntoPointResource({}, validBytes, { remainingGpuBudgetBytes: Symbol('budget') }),
        'invalid-budget'
    )
    await expectPlyReject(
        () => loadGaussianPlyIntoPointResource({}, validBytes, { remainingGpuBudgetBytes: Object.create(null) }),
        'invalid-budget'
    )

    const symbolKindResource = { disposed: false, kind: Symbol('custom') }
    const nullProtoKindResource = { disposed: false, kind: Object.create(null) }
    await expectPlyReject(
        () => replacePointResourceFromGaussianPly(symbolKindResource, validBytes),
        'invalid-resource-kind'
    )
    await expectPlyReject(
        () => replacePointResourceFromGaussianPly(nullProtoKindResource, validBytes),
        'invalid-resource-kind'
    )
    await expectPlyReject(
        () => exportGaussianSourcePackage(symbolKindResource, null, { kind: 'ply' }),
        'invalid-resource-kind'
    )
    await expectPlyReject(
        () => replacePointResourceFromGaussianSourcePackage(symbolKindResource, null),
        'invalid-resource-kind'
    )

    await expectPlyReject(
        () => importGaussianSourcePackage({}, { files: new Map(), diagnostics: null, definition: {} }),
        'invalid-package'
    )
    await expectPlyReject(
        () => replacePointResourceFromGaussianSourcePackage(
            { disposed: false, kind: 'gaussians' },
            { files: new Map(), diagnostics: null, definition: {} }
        ),
        'invalid-package'
    )

    const cyclic = {}
    cyclic.self = cyclic
    const fakeGaussianResource = {
        disposed: false,
        kind: 'gaussians',
        objectId: 0,
        localTransform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    }
    const fakeBaseLoaded = {
        definition: {},
        diagnostics: [],
        files: new Map(),
    }
    await expectPlyReject(
        () => exportGaussianSourcePackage(
            fakeGaussianResource,
            { files: new Map(), definition: {}, diagnostics: null },
            { kind: 'procedural', profile: GAUSSIAN_PLY_PROFILE, seed: 1 }
        ),
        'invalid-base-package'
    )
    await expectPlyReject(
        () => exportGaussianSourcePackage(
            fakeGaussianResource,
            fakeBaseLoaded,
            { kind: 'procedural', profile: GAUSSIAN_PLY_PROFILE, seed: 1, operatorParams: cyclic }
        ),
        'invalid-source-spec'
    )
    await expectPlyReject(
        () => exportGaussianSourcePackage(
            fakeGaussianResource,
            fakeBaseLoaded,
            { kind: 'ply', profile: GAUSSIAN_PLY_PROFILE, plyBytes: validBytes, operatorParams: { bad: 1n } }
        ),
        'invalid-source-spec'
    )
    await expectPlyReject(
        () => exportGaussianSourcePackage(
            fakeGaussianResource,
            fakeBaseLoaded,
            { kind: 'procedural', profile: GAUSSIAN_PLY_PROFILE, seed: 1, operatorParams: { toJSON() { throw null } } }
        ),
        'invalid-source-spec'
    )
    await expectPlyReject(
        () => importGaussianSourcePackage(
            {},
            { files: new Map(), diagnostics: [], definition: {}, pointAttributeLayout: { kind: 'gaussians' }, assets: {} }
        ),
        'missing-source-metadata'
    )
})

test('GAP-797: gaussian-ply.js option reads require own properties', async () => {
    const inherited = generateProceduralGaussians(Object.create({ seed: 99, count: 4, objectId: 7 }))
    assert.equal(inherited.seed, 1)
    assert.equal(inherited.count, 8)
    assert.equal(inherited.points[0].objectId, 0)

    const own = generateProceduralGaussians({ seed: 99, count: 4, objectId: 7 })
    assert.equal(own.seed, 99)
    assert.equal(own.count, 4)
    assert.equal(own.points[0].objectId, 7)

    const ownUndef = generateProceduralGaussians({ seed: undefined, count: undefined, objectId: undefined })
    assert.equal(ownUndef.seed, 1)
    assert.equal(ownUndef.count, 8)
    assert.equal(ownUndef.points[0].objectId, 0)

    // readFiniteVectorOption ignores inherited center/spread/logScaleRange/opacityLogitRange
    assert.deepEqual(
        generateProceduralGaussians(Object.create({
            center: [5, 5, 5],
            spread: [0, 0, 0],
            logScaleRange: [0, 0],
            opacityLogitRange: [0, 0],
        })),
        generateProceduralGaussians({})
    )

    // computeGaussianStorageDimensions ignores inherited width/height
    assert.deepEqual(
        computeGaussianStorageDimensions(4, Object.create({ width: 99, height: 99 })),
        computeGaussianStorageDimensions(4)
    )
    // encodeGaussianPly ignores inherited propertyOrder
    const v = [makeValidRawVertex()]
    const plyBytes = encodeGaussianPly(v)
    assert.deepEqual(
        encodeGaussianPly(v, Object.create({ propertyOrder: ['invalid'] })),
        plyBytes
    )

    // validateGaussianSourceMetadata (via importGaussianSourcePackage) ignores inherited budget options
    const metaBytes = new TextEncoder().encode(JSON.stringify({
        version: 1,
        kind: 'ply',
        profile: 'binary_little_endian-1.0-dc-only',
        sourceAsset: 'assets/source.ply',
    }))
    const loaded = {
        files: new Map(),
        diagnostics: [],
        definition: {},
        pointAttributeLayout: { kind: 'gaussians' },
        assets: new Map([
            ['assets/gaussian-source.json', metaBytes],
            ['assets/source.ply', plyBytes],
        ]),
    }
    await assert.rejects(
        () => importGaussianSourcePackage(null, loaded, Object.create({ inputBudgetBytes: 10 })),
        /requires a GPU backend/
    )
    await assert.rejects(
        () => importGaussianSourcePackage(null, loaded, Object.create({ remainingGpuBudgetBytes: 10 })),
        /requires a GPU backend/
    )
    await assert.rejects(
        () => importGaussianSourcePackage(null, loaded, { inputBudgetBytes: 10 }),
        (err) => err?.code === 'input-budget-exceeded'
    )
    await assert.rejects(
        () => importGaussianSourcePackage(null, loaded, { remainingGpuBudgetBytes: 10 }),
        (err) => err?.code === 'gpu-budget-exceeded'
    )
})

function createMockWebGpuBackend() {
    if (!globalThis.GPUBufferUsage) globalThis.GPUBufferUsage = { COPY_DST: 8, MAP_READ: 1 }
    if (!globalThis.GPUMapMode) globalThis.GPUMapMode = { READ: 1 }
    const textures = new Map()
    const formatBpp = (format) => (format === 'rgba32f' || format === 'rgba32float' ? 16 : 4)
    let nextHandleId = 0

    return {
        device: {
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
                return {
                    copyTextureToBuffer() {},
                    finish() { return { ops: [] } },
                }
            },
        },
        queue: {
            writeTexture() {},
            submit() {},
            async onSubmittedWorkDone() {},
        },
        textures,
        getName() { return 'webgpu' },
        createTexture(id, spec) {
            const format = spec.format === 'rgba32float' ? 'rgba32f' : (spec.format === 'rgba8unorm' ? 'rgba8' : spec.format)
            const bytes = new Uint8Array(spec.width * spec.height * formatBpp(format))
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
}

function makeMinimalBasePackageFiles() {
    const definition = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'Gaussian Guard',
        func: 'gaussianGuard',
        passes: {
            main: {
                program: 'main',
                inputs: {},
                outputs: { fragColor: 'outputTex' },
            },
        },
    }
    const wgsl = '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(0.0); }\n'
    return new Map([
        ['definition.json', new TextEncoder().encode(JSON.stringify(definition))],
        ['wgsl/main.wgsl', new TextEncoder().encode(wgsl)],
    ])
}

async function withPrototypeProps(proto, props, fn) {
    const keys = Object.keys(props)
    const originals = new Map()
    for (const key of keys) {
        originals.set(key, Object.getOwnPropertyDescriptor(proto, key))
        Object.defineProperty(proto, key, {
            value: props[key],
            configurable: true,
            writable: true,
            enumerable: false,
        })
    }
    try {
        return await fn()
    } finally {
        for (const key of keys) {
            const desc = originals.get(key)
            if (desc) Object.defineProperty(proto, key, desc)
            else delete proto[key]
        }
    }
}

test('generateProceduralGaussians rejects sparse vector arrays under Array.prototype pollution while preserving dense iterables', async () => {
    await withPrototypeProps(Array.prototype, { 0: 0.5 }, () => {
        const sparse3 = new Array(3)
        sparse3[1] = 0
        sparse3[2] = -2
        assert.throws(() => generateProceduralGaussians({ center: sparse3 }), RangeError)
        assert.throws(() => generateProceduralGaussians({ spread: sparse3 }), RangeError)

        const sparse2 = new Array(2)
        sparse2[1] = -1
        assert.throws(() => generateProceduralGaussians({ logScaleRange: sparse2 }), RangeError)
        assert.throws(() => generateProceduralGaussians({ opacityLogitRange: sparse2 }), RangeError)
    })

    const dense = generateProceduralGaussians({
        seed: 3,
        count: 2,
        center: new Float32Array([0, 1, -2]),
        spread: new Set([0.5, 0.25, 0.75]),
        logScaleRange: [-2, -1],
        opacityLogitRange: [0, 1],
    })
    assert.equal(dense.count, 2)
    assert.deepEqual(dense.operatorParams.center, [0, 1, -2])
    assert.deepEqual(dense.operatorParams.spread, [0.5, 0.25, 0.75])
})

test('exportGaussianSourcePackage and importGaussianSourcePackage reject control, Windows-reserved, and non-NFC sourceAsset paths', async () => {
    const valid = makeValidRawVertex()
    const validBytes = encodeGaussianPly([valid])
    const fakeGaussianResource = {
        disposed: false,
        kind: 'gaussians',
        objectId: 0,
        localTransform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    }
    const fakeBaseLoaded = {
        definition: {},
        diagnostics: [],
        files: new Map(),
    }

    const badAssetPaths = [
        'assets/bad\0.ply',
        'assets/bad\n.ply',
        'assets/nul.ply',
        'assets/con.ply',
        'assets/bad:name.ply',
        'assets/dir /ok.ply',
        'assets/cafe\u0301.ply',
    ]
    for (const sourceAsset of badAssetPaths) {
        await expectPlyReject(
            () => exportGaussianSourcePackage(
                fakeGaussianResource,
                fakeBaseLoaded,
                { kind: 'ply', profile: GAUSSIAN_PLY_PROFILE, plyBytes: validBytes, sourceAsset }
            ),
            'invalid-source-asset'
        )
        const metaBytes = new TextEncoder().encode(JSON.stringify({
            version: 1,
            kind: 'ply',
            profile: GAUSSIAN_PLY_PROFILE,
            sourceAsset,
        }))
        const loaded = {
            files: new Map(),
            diagnostics: [],
            definition: {},
            pointAttributeLayout: { kind: 'gaussians' },
            assets: new Map([
                ['assets/gaussian-source.json', metaBytes],
                [sourceAsset, validBytes],
            ]),
        }
        await expectPlyReject(
            () => importGaussianSourcePackage(null, loaded),
            'invalid-source-asset'
        )
    }
})

test('gaussian source package helpers require own properties on preloaded packages and parsed metadata', async () => {
    const valid = makeValidRawVertex()
    const validBytes = encodeGaussianPly([valid])
    const fakeGaussianResource = {
        disposed: false,
        kind: 'gaussians',
        objectId: 0,
        localTransform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    }

    const inheritedBaseLoaded = Object.assign(
        Object.create({ definition: {}, diagnostics: [] }),
        { files: new Map() }
    )
    await expectPlyReject(
        () => exportGaussianSourcePackage(
            fakeGaussianResource,
            inheritedBaseLoaded,
            { kind: 'procedural', profile: GAUSSIAN_PLY_PROFILE, seed: 1 }
        ),
        'invalid-base-package'
    )

    const validMetaBytes = new TextEncoder().encode(JSON.stringify({
        version: 1,
        kind: 'procedural',
        profile: GAUSSIAN_PLY_PROFILE,
        seed: 1,
    }))
    const inheritedDefLoaded = Object.assign(
        Object.create({ definition: {} }),
        {
            files: new Map(),
            diagnostics: [],
            pointAttributeLayout: { kind: 'gaussians' },
            assets: new Map([['assets/gaussian-source.json', validMetaBytes]]),
        }
    )
    await expectPlyReject(() => importGaussianSourcePackage(null, inheritedDefLoaded), 'invalid-package')
    await expectPlyReject(
        () => replacePointResourceFromGaussianSourcePackage(fakeGaussianResource, inheritedDefLoaded),
        'invalid-package'
    )

    const inheritedLayoutLoaded = Object.assign(
        Object.create({ pointAttributeLayout: { kind: 'gaussians' } }),
        {
            files: new Map(),
            diagnostics: [],
            definition: {},
            assets: new Map([['assets/gaussian-source.json', validMetaBytes]]),
        }
    )
    await expectPlyReject(() => importGaussianSourcePackage(null, inheritedLayoutLoaded), 'invalid-layout-kind')

    const inheritedLayoutKindLoaded = {
        files: new Map(),
        diagnostics: [],
        definition: {},
        pointAttributeLayout: Object.create({ kind: 'gaussians' }),
        assets: new Map([['assets/gaussian-source.json', validMetaBytes]]),
    }
    await expectPlyReject(() => importGaussianSourcePackage(null, inheritedLayoutKindLoaded), 'invalid-layout-kind')

    const inheritedAssetsLoaded = Object.assign(
        Object.create({ assets: new Map([['assets/gaussian-source.json', validMetaBytes]]) }),
        {
            files: new Map(),
            diagnostics: [],
            definition: {},
            pointAttributeLayout: { kind: 'gaussians' },
        }
    )
    await expectPlyReject(() => importGaussianSourcePackage(null, inheritedAssetsLoaded), 'missing-source-metadata')

    const makeLoadedWithMeta = (metaObj, extraAssets = []) => ({
        files: new Map(),
        diagnostics: [],
        definition: {},
        pointAttributeLayout: { kind: 'gaussians' },
        assets: new Map([
            ['assets/gaussian-source.json', new TextEncoder().encode(JSON.stringify(metaObj))],
            ...extraAssets,
        ]),
    })

    await withPrototypeProps(Object.prototype, { version: 1 }, async () => {
        await expectPlyReject(
            () => importGaussianSourcePackage(null, makeLoadedWithMeta({ kind: 'procedural', profile: GAUSSIAN_PLY_PROFILE, seed: 1 })),
            'invalid-source-metadata'
        )
    })
    await withPrototypeProps(Object.prototype, { profile: GAUSSIAN_PLY_PROFILE }, async () => {
        await expectPlyReject(
            () => importGaussianSourcePackage(null, makeLoadedWithMeta({ version: 1, kind: 'procedural', seed: 1 })),
            'unsupported-profile'
        )
    })
    await withPrototypeProps(Object.prototype, { kind: 'procedural', seed: 1 }, async () => {
        await expectPlyReject(
            () => importGaussianSourcePackage(null, makeLoadedWithMeta({ version: 1, profile: GAUSSIAN_PLY_PROFILE })),
            'invalid-source-metadata'
        )
    })
    await withPrototypeProps(Object.prototype, { sourceAsset: 'assets/source.ply' }, async () => {
        await expectPlyReject(
            () => importGaussianSourcePackage(
                null,
                makeLoadedWithMeta({ version: 1, kind: 'ply', profile: GAUSSIAN_PLY_PROFILE }, [['assets/source.ply', validBytes]])
            ),
            'invalid-source-asset'
        )
    })
    await withPrototypeProps(Object.prototype, { objectId: 'bad', localTransform: 'bad', operatorParams: 123 }, async () => {
        await assert.rejects(
            () => importGaussianSourcePackage(null, makeLoadedWithMeta({ version: 1, kind: 'procedural', profile: GAUSSIAN_PLY_PROFILE, seed: 1 })),
            /requires a GPU backend/
        )
    })

    // End-to-end round-trip: inherited Object.prototype.objectId / localTransform must not leak when omitted from metadata JSON
    const backend = createMockWebGpuBackend()
    const generated = generateProceduralGaussians({ seed: 7, count: 2, objectId: 0 })
    const resource = await createGaussianPointResource(backend, generated.points, { objectId: 0 })
    const exported = await exportGaussianSourcePackage(
        resource,
        makeMinimalBasePackageFiles(),
        { kind: 'procedural', profile: GAUSSIAN_PLY_PROFILE, seed: 7 },
        { backendProfile: 'webgpu' }
    )
    const strippedFiles = new Map(exported.files)
    strippedFiles.set(
        'assets/gaussian-source.json',
        new TextEncoder().encode(JSON.stringify({
            version: 1,
            kind: 'procedural',
            profile: GAUSSIAN_PLY_PROFILE,
            seed: 7,
        }))
    )
    const pollutedTransform = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 9, 9, 9, 1]
    await withPrototypeProps(Object.prototype, { objectId: 777, localTransform: pollutedTransform }, async () => {
        const imported = await importGaussianSourcePackage(backend, strippedFiles, { backendProfile: 'webgpu' })
        assert.equal(imported.resource.objectId, 0)
        assert.deepEqual(Array.from(imported.resource.localTransform), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
        imported.resource.dispose()
    })
    resource.dispose()
})

test('PLY vertex counts reject non-integer array lengths before allocation or coercion', async () => {
    const vertex = makeValidRawVertex()
    const { points } = generateProceduralGaussians({ count: 1 })
    for (const length of ['1', 0.5, -1, NaN, 2 ** 32, { valueOf() { throw new Error('coercion') } }]) {
        const handler = { get: (target, key) => key === 'length' ? length : target[key] }
        expectPlyError(() => encodeGaussianPly(new Proxy([vertex], handler)), 'invalid-vertex-count')
        await expectPlyReject(() => createGaussianPointResource({}, new Proxy(points, handler)), 'invalid-vertex-count')
    }
})

test('PLY property order and procedural parameters read iterable methods once with their receiver', () => {
    function once(values) {
        let reads = 0
        return {
            values,
            get [Symbol.iterator]() {
                assert.equal(++reads, 1)
                return function () { return this.values[Symbol.iterator]() }
            },
        }
    }
    const vertex = makeValidRawVertex()
    const reversed = Object.keys(vertex).reverse()
    assert.deepEqual(encodeGaussianPly([vertex], { propertyOrder: once(reversed) }),
        encodeGaussianPly([vertex], { propertyOrder: reversed }))
    assert.deepEqual(generateProceduralGaussians({ center: once([1, 2, 3]) }).operatorParams.center, [1, 2, 3])
})

test('Gaussian procedural vectors read typed components without consulting shadow iterators', () => {
    const center = new Float32Array([1, 2, 3])
    Object.defineProperty(center, Symbol.iterator, { get() { throw new Error('shadow iterator') } })
    assert.deepEqual(generateProceduralGaussians({ center }).operatorParams.center, [1, 2, 3])
    const detached = new Float32Array([1, 2, 3])
    structuredClone(detached.buffer, { transfer: [detached.buffer] })
    const buffer = new ArrayBuffer(12, { maxByteLength: 12 })
    const shrunk = new Float32Array(buffer, 0, 3)
    buffer.resize(4)
    for (const view of [new DataView(new ArrayBuffer(12)), detached, shrunk, new Float32Array(2)]) {
        Object.defineProperty(view, Symbol.iterator, { value: () => [1, 2, 3].values() })
        assert.throws(() => generateProceduralGaussians({ center: view }), /center must be 3 finite numbers/)
    }
})

test('PLY property order rejects a view with a spoofed iterator and closes oversized iterables', () => {
    const vertex = makeValidRawVertex()
    const names = Object.keys(vertex)
    const view = new DataView(new ArrayBuffer(1))
    view[Symbol.iterator] = () => names.values()
    expectPlyError(() => encodeGaussianPly([vertex], { propertyOrder: view }), 'invalid-property-order')
    let closed = false
    function* oversized() {
        try {
            yield* names
            yield 'extra'
            assert.fail('read past the first extra property')
        } finally {
            closed = true
        }
    }
    expectPlyError(() => encodeGaussianPly([vertex], { propertyOrder: oversized() }), 'invalid-property-order')
    assert.equal(closed, true)
})
