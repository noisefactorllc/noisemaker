import assert from 'node:assert/strict'
import test from 'node:test'

import { DistanceMetric, PointDistribution, VoronoiDiagramType } from '../../js/noisemaker/constants.js'
import { dla, refractEffect, voronoi, worms } from '../../js/noisemaker/effects.js'
import { getSeed, setSeed } from '../../js/noisemaker/rng.js'
import { Tensor } from '../../js/noisemaker/tensor.js'
import { randomHue as valueRandomHue } from '../../js/noisemaker/value.js'

const shape = [8, 8, 3]
function makeTensor() {
    const arr = new Float32Array(shape[0] * shape[1] * shape[2])
    for (let i = 0; i < arr.length; i += 1) {
        arr[i] = ((i * 37) % 100) / 100
    }
    return Tensor.fromArray(null, arr, shape)
}

test('effects.js voronoi and dla validate xy point-cloud tuples instead of crashing on destructuring or out-of-bounds counts', async () => {
    const t = makeTensor()
    const callVoronoi = (xy) =>
        voronoi(
            t, shape, 0, 1,
            VoronoiDiagramType.range, 0, DistanceMetric.euclidean, 3,
            1, 0, false, true, 3, 1, PointDistribution.random, 0, false, xy,
        )

    await assert.rejects(() => callVoronoi(42), TypeError)
    await assert.rejects(() => callVoronoi([123, 456]), TypeError)
    await assert.rejects(() => callVoronoi([[1, 2], [3, 4], Number.NaN]), RangeError)
    await assert.rejects(() => callVoronoi([[1, 2], [3, 4], 5]), RangeError)
    await assert.rejects(() => callVoronoi([[1, 2], [3, 4], -1]), RangeError)

    const emptyVoronoi = await callVoronoi([[], [], 0])
    assert.equal(emptyVoronoi, t)
    const validVoronoi = await callVoronoi([[2, 6], [2, 6], 2])
    assert.deepEqual(validVoronoi.shape, shape)

    await assert.rejects(() => dla(t, shape, 0, 1, 2, 0.01, 0.125, 42), TypeError)
    await assert.rejects(() => dla(t, shape, 0, 1, 2, 0.01, 0.125, [123, 456]), TypeError)
    await assert.rejects(() => dla(t, shape, 0, 1, 2, 0.01, 0.125, [[1], [2], Number.NaN]), RangeError)
    await assert.rejects(() => dla(t, shape, 0, 1, 2, 0.01, 0.125, [[1], [2], 3]), RangeError)

    const emptyDla = await dla(t, shape, 0, 1, 2, 0.01, 0.125, [[], [], 0])
    assert.equal(emptyDla, t)
    const validDla = await dla(t, shape, 0, 1, 2, 0.01, 0.125, [[2, 4], [2, 4], 2])
    assert.deepEqual(validDla.shape, shape)
})

test('effects.js refractEffect validates referenceX/referenceY tensors and buffer length upfront', async () => {
    const t = makeTensor()
    const shortT = {
        ctx: null,
        shape,
        read: () => new Float32Array(2),
        readSync: () => new Float32Array(2),
    }

    await assert.rejects(() => refractEffect(t, shape, 0, 1, 0.5, { bad: 1 }), TypeError)
    await assert.rejects(() => refractEffect(t, shape, 0, 1, 0.5, Symbol('rx')), TypeError)
    await assert.rejects(() => refractEffect(t, shape, 0, 1, 0.5, t, { bad: 1 }), TypeError)
    await assert.rejects(() => refractEffect(t, shape, 0, 1, 0.5, shortT), RangeError)

    const ok = await refractEffect(t, shape, 0, 1, 0.5, t, t)
    assert.deepEqual(ok.shape, shape)
})

test('effects.js worms validates colors tensor or numeric array upfront', async () => {
    const t = makeTensor()
    const shortT = {
        ctx: null,
        shape,
        read: () => new Float32Array(2),
        readSync: () => new Float32Array(2),
    }

    await assert.rejects(
        () => worms(t, shape, 0, 1, 1, 1, 1, 1, 0.05, 0.5, 1, 0, false, { bad: 1 }),
        TypeError,
    )
    await assert.rejects(
        () => worms(t, shape, 0, 1, 1, 1, 1, 1, 0.05, 0.5, 1, 0, false, shortT),
        RangeError,
    )
    await assert.rejects(
        () => worms(t, shape, 0, 1, 1, 1, 1, 1, 0.05, 0.5, 1, 0, false, new Float32Array(4)),
        RangeError,
    )

    const ok = await worms(t, shape, 0, 1, 1, 1, 1, 1, 0.05, 0.5, 1, 0, false, t)
    assert.deepEqual(ok.shape, shape)
})

test('value.js randomHue validates finite numeric range before advancing RNG state', () => {
    const t = makeTensor()
    setSeed(42)
    const before = getSeed()

    assert.throws(() => valueRandomHue(t, Symbol('r')), RangeError)
    assert.equal(getSeed(), before)

    assert.throws(() => valueRandomHue(t, Number.NaN), RangeError)
    assert.equal(getSeed(), before)

    assert.throws(() => valueRandomHue(t, Number.POSITIVE_INFINITY), RangeError)
    assert.equal(getSeed(), before)

    const out = valueRandomHue(t, 0.1)
    assert.deepEqual(out.shape, shape)
})
