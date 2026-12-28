import test from 'node:test'
import assert from 'node:assert/strict'

import {
    catalogKeys,
    assertCatalogKeys,
    assertManifestCompatibility,
} from './helpers/bundle-catalog-keys.mjs'
import {
    rotationRows,
    project,
    drawOrder,
    sample,
} from './helpers/gaussian-oracle.mjs'
import { checkCollectionCamera } from './helpers/collection-camera.js'

test('bundle-catalog-keys strict guards reject malformed catalogs, options, and migrations', () => {
    assert.throws(() => catalogKeys([], new Set(['a/b'])), /catalog|plain object/i)
    assert.throws(() => catalogKeys({}, ['a/b']), /compared|Set/i)
    assert.throws(() => assertCatalogKeys({}, {}, null), /options|plain object/i)
    assert.throws(
        () => assertCatalogKeys({}, {}, { compared: new Set(), migrations: [null], explainedDifferences: [], label: 's' }),
        /migration|plain object/i
    )
    assert.throws(
        () => assertManifestCompatibility({}, {}, { compared: new Set(), migrations: [], explainedDifferences: null }),
        /explainedDifferences|array/i
    )
})

test('gaussian-oracle strict guards reject zero quaternions, wrong-length tuples, and invalid options', () => {
    assert.throws(() => rotationRows([0, 0, 0, 0]), /zero|norm|rotation/i)
    assert.throws(() => rotationRows([1, 0, 0]), /4|length|rotation/i)
    assert.throws(() => rotationRows([NaN, 0, 0, 1]), /finite|rotation/i)

    const basePoint = {
        id: [0, 0, 0, 0],
        center: [0, 0, -3],
        scale: [0.5, 0.5, 0.5],
        rotation: [0, 0, 0, 1],
        color: [1, 0, 0, 1],
    }
    assert.throws(() => project(null, { projection: 'perspective', backend: 'webgl2' }), /point|plain object/i)
    assert.throws(() => project(basePoint, null), /options|plain object/i)
    assert.throws(() => project({ ...basePoint, center: [] }, { projection: 'perspective', backend: 'webgl2' }), /center|3/i)
    assert.throws(() => project(basePoint, { projection: 'perspective', backend: 'metal' }), /backend/i)
    assert.throws(() => drawOrder('not-array', { projection: 'perspective', backend: 'webgl2' }), /points|array/i)
    assert.throws(() => sample([], Number.NaN, 0), /column|finite/i)

    assert.throws(
        () => project(basePoint, { projection: 'perspective', backend: Object.create(null) }),
        { name: 'TypeError', message: /\[unprintable\]/ },
    )
    assert.throws(() => rotationRows(new BigInt64Array([0n, 0n, 0n, 1n])), TypeError)
    assert.throws(() => project({ ...basePoint, center: new BigInt64Array([0n, 0n, -3n]) }, { projection: 'perspective', backend: 'webgl2' }), TypeError)

    const ab = new ArrayBuffer(16)
    const detachedQuat = new Float32Array(ab)
    structuredClone(ab, { transfer: [ab] })
    assert.throws(() => rotationRows(detachedQuat), { name: 'TypeError', message: /detached/i })
    assert.throws(
        () => project({ ...basePoint, rotation: detachedQuat }, { projection: 'perspective', backend: 'webgl2' }),
        { name: 'TypeError', message: /detached/i },
    )

    const sparsePoints = new Array(1)
    assert.throws(() => drawOrder(sparsePoints, { projection: 'perspective', backend: 'webgl2' }), TypeError)
    const sparseOrder = new Array(1)
    assert.throws(() => sample(sparseOrder, 0, 0), TypeError)
    assert.throws(() => sample([null], 0, 0), TypeError)
    assert.throws(() => sample([{ x: 0, y: 0, color: [1, 0, 0, 1] }], 0, 0), TypeError)
    assert.throws(() => sample([{ x: Number.NaN, y: 0, color: [1, 0, 0, 1], radiusSquared: () => 0 }], 0, 0), RangeError)
    assert.throws(() => sample([{ x: 0, y: 0, color: [1, 0, 0], radiusSquared: () => 0 }], 0, 0), TypeError)

    // Overflowing quaternion norm returns null instead of throwing inside rotationRows
    assert.equal(
        project({ ...basePoint, rotation: [1.5e308, 1.5e308, 0, 0] }, { projection: 'perspective', backend: 'webgl2' }),
        null,
    )

    // Equal-distance drawOrder entries without valid 4-element numeric ids must not throw
    const tiedOrder = drawOrder(
        [
            { ...basePoint, id: undefined },
            { ...basePoint, id: [1, 0, 0, 0] },
        ],
        { projection: 'perspective', backend: 'webgl2' },
    )
    assert.equal(tiedOrder.length, 2)

    // Non-finite, non-number, or negative radiusSquared returns must be skipped without poisoning sample output
    for (const badR2 of [Number.NaN, -1000, '0']) {
        const px = sample([{ x: 0, y: 0, color: [1, 0.5, 0.25, 1], radiusSquared: () => badR2 }], 0, 0)
        assert.deepEqual(px, [0, 0, 0, 0])
    }
})

test('collection camera checks each shader language and split stage', async () => {
    for (const key of ['wgsl', 'vertex', 'fragment']) {
        const renderer = { camera: { toJSON: () => ({}) } }
        const data = { definition: { capabilities: [{ id: 'noisemaker/program-camera', version: 1 }] },
            shaders: { main: { [key]: 'viewMatrix' } } }
        let frames = 0
        await checkCollectionCamera(renderer, data, new Uint8Array([0]), async () => new Uint8Array([++frames === 3 ? 0 : 1]))
        assert.equal(frames, 3)
    }
})

test('collection-camera strict guards reject malformed inputs and empty, truncated, or NaN frames', async () => {
    await assert.rejects(() => checkCollectionCamera(null, {}, new Uint8Array(4), async () => new Uint8Array(4)), /renderer/i)
    await assert.rejects(() => checkCollectionCamera({ camera: { toJSON: () => ({}) } }, null, new Uint8Array(4), async () => new Uint8Array(4)), /data/i)

    const spatialData = {
        definition: { capabilities: [{ id: 'noisemaker/program-camera', version: 1 }] },
        shaders: { main: { glsl: 'uniform mat4 viewMatrix;' } },
    }
    const makeRenderer = () => ({ camera: { toJSON: () => ({ pos: [0, 0, 5] }) } })

    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(), spatialData, new Uint8Array(0), async () => new Uint8Array(0)),
        /reference|non-empty/i
    )

    // Truncated moved frame must not silently pass as "camera moved"
    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(), spatialData, new Uint8Array([1, 2, 3, 4]), async () => new Uint8Array([1, 2])),
        /length|match/i
    )

    // Empty restored frame must not silently pass restored.some(...) === false
    let calls = 0
    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(), spatialData, new Uint8Array([1, 2, 3, 4]), async () => {
            calls++
            return calls <= 2 ? new Uint8Array([9, 9, 9, 4]) : new Uint8Array(0)
        }),
        /length|match|empty/i
    )

    // NaN in moved frame must not silently pass as "camera moved"
    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(), spatialData, new Float32Array([1, 2, 3, 4]), async () => new Float32Array([Number.NaN, 2, 3, 4])),
        /finite/i
    )
})

test('collection-camera guards BigInt/detached pixel buffers, array renderer, invalid toJSON(), and malformed capabilities', async () => {
    const spatialData = {
        definition: { capabilities: [{ id: 'noisemaker/program-camera', version: 1 }] },
        shaders: { main: { glsl: 'uniform mat4 viewMatrix;' } },
    }
    const makeRenderer = (toJSON = () => ({ pos: [0, 0, 5] })) => ({ camera: { toJSON } })

    const arrayRenderer = Object.assign([], makeRenderer())
    await assert.rejects(() => checkCollectionCamera(arrayRenderer, spatialData, new Uint8Array(4), async () => new Uint8Array(4)), TypeError)

    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(), spatialData, new BigInt64Array([1n, 2n, 3n, 4n]), async () => new Uint8Array(4)),
        TypeError
    )
    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(), spatialData, new BigUint64Array([1n, 2n, 3n, 4n]), async () => new Uint8Array(4)),
        TypeError
    )

    const ab = new ArrayBuffer(4)
    const detached = new Uint8Array(ab)
    structuredClone(ab, { transfer: [ab] })
    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(), spatialData, detached, async () => new Uint8Array(4)),
        { name: 'TypeError', message: /detached/i }
    )

    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(() => null), spatialData, new Uint8Array([1, 2, 3, 4]), async () => new Uint8Array([9, 2, 3, 4])),
        TypeError
    )
    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(() => []), spatialData, new Uint8Array([1, 2, 3, 4]), async () => new Uint8Array([9, 2, 3, 4])),
        TypeError
    )

    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(), { definition: { capabilities: 'bad' }, shaders: spatialData.shaders }, new Uint8Array(4), async () => new Uint8Array(4)),
        TypeError
    )
    const sparseCaps = new Array(1)
    Object.setPrototypeOf(sparseCaps, Object.assign(Object.create(Array.prototype), { 0: { id: 'noisemaker/program-camera', version: 1 } }))
    await assert.rejects(
        () => checkCollectionCamera(makeRenderer(), { definition: { capabilities: sparseCaps }, shaders: spatialData.shaders }, new Uint8Array(4), async () => new Uint8Array(4)),
        TypeError
    )
})
