import assert from 'node:assert/strict'
import test from 'node:test'

import {
    GAUSSIAN_PLY_PROFILE,
    GaussianPlyError,
    computeGaussianStorageDimensions,
    createGaussianPointResource,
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
