import assert from 'node:assert/strict'
import test from 'node:test'

import { ValueDistribution } from '../../js/noisemaker/constants.js'
import { Tensor } from '../../js/noisemaker/tensor.js'
import {
    blend,
    combineOctaves,
    refract,
    toValueMap,
    valueMap,
    values,
} from '../../js/noisemaker/value.js'

const shape = [4, 4, 3]
const makeTensor = () => Tensor.fromArray(
    null,
    new Float32Array(4 * 4 * 3).map((_, i) => (i % 7) / 6),
    shape,
)

test('value.js blend rejects non-finite scalar t and non-Tensor mask arguments', () => {
    const t = makeTensor()

    assert.throws(() => blend(t, t, Number.NaN), RangeError)
    assert.throws(() => blend(t, t, Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => blend(t, t, Number.NEGATIVE_INFINITY), RangeError)
    assert.throws(() => blend(t, t, null), /requires a Tensor/)
    assert.throws(() => blend(t, t, {}), /requires a Tensor/)
    assert.throws(() => blend(t, t, '0.5'), /requires a Tensor/)

    const half = blend(t, t, 0.5)
    assert.deepEqual(half.shape, shape)
    assert.ok(Array.from(half.read()).every(Number.isFinite))
})

test('value.js combineOctaves validates tensor arguments and finite weight', () => {
    const t = makeTensor()

    assert.throws(() => combineOctaves({}, t), /requires a Tensor/)
    assert.throws(() => combineOctaves(t, {}), /requires a Tensor/)
    assert.throws(() => combineOctaves(t, t, 0, Number.NaN), RangeError)
    assert.throws(() => combineOctaves(t, t, 0, Number.POSITIVE_INFINITY), RangeError)

    const out = combineOctaves(t, t, 0, 0.5)
    assert.deepEqual(out.shape, shape)
    assert.ok(Array.from(out.read()).every(Number.isFinite))
})

test('value.js valueMap rejects malformed or non-finite palette entries and toValueMap rejects non-Tensor objects', () => {
    const mono = Tensor.fromArray(null, new Float32Array([0, 0.5, 0.75, 1]), [2, 2, 1])

    assert.throws(() => valueMap(mono, [null]), TypeError)
    assert.throws(() => valueMap(mono, [[0.5]]), RangeError)
    assert.throws(() => valueMap(mono, [[Number.NaN, 0, 0]]), RangeError)
    assert.throws(() => valueMap(mono, [[0, Number.POSITIVE_INFINITY, 0]]), RangeError)
    assert.throws(() => toValueMap({}), /requires a Tensor/)

    assert.equal(toValueMap(null), null)
    const mapped = valueMap(mono, [[0, 0, 0], [1, 1, 1]])
    assert.deepEqual(mapped.shape, [2, 2, 3])
    assert.ok(Array.from(mapped.read()).every(Number.isFinite))
})

test('value.js values validates channels, time, and speed upfront and refract validates non-null reference tensors', () => {
    const t = makeTensor()

    assert.throws(() => values(2, [4, 4, -1], { distrib: ValueDistribution.ones }), RangeError)
    assert.throws(() => values(2, [4, 4, -1], { distrib: ValueDistribution.center_circle }), RangeError)
    assert.throws(() => values(2, [4, 4, Number.NaN], { distrib: ValueDistribution.ones }), RangeError)
    assert.throws(() => values(2, shape, { time: Number.NaN }), RangeError)
    assert.throws(() => values(2, shape, { speed: Number.POSITIVE_INFINITY }), RangeError)
    assert.throws(() => refract(t, {}, null, 1), /requires a Tensor/)
    assert.throws(() => refract(t, null, {}, 1), /requires a Tensor/)

    const ok = values(2, [4, 4, 1], { distrib: ValueDistribution.ones, time: 0, speed: 1 })
    assert.deepEqual(ok.shape, [4, 4, 1])
})
