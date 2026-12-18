import assert from 'node:assert/strict'
import test from 'node:test'

import {
    blendLayers,
    expandTile,
    innerTile,
    offsetIndex,
    pixelSort,
    wormsParams,
} from '../../js/noisemaker/effects.js'
import { Tensor } from '../../js/noisemaker/tensor.js'

test('effects.js pixelSort validates angled parameter instead of emitting NaN or crashing on Symbol coercion', async () => {
    const t3 = Tensor.fromArray(null, new Float32Array(48).fill(0.5), [4, 4, 3])
    for (const bad of [Infinity, -Infinity, NaN, 'bad', Symbol('a')]) {
        await assert.rejects(
            () => pixelSort(t3, [4, 4, 3], 0, 1, bad),
            (err) => err instanceof RangeError && /angled/i.test(err.message),
            `pixelSort(angled=${String(bad)}) must throw RangeError`,
        )
    }
    const okBool = await pixelSort(t3, [4, 4, 3], 0, 1, true)
    assert.deepEqual(okBool.shape, [4, 4, 3])
    assert.ok(Array.from(await okBool.read()).every(Number.isFinite))
    const okNum = await pixelSort(t3, [4, 4, 3], 0, 1, 45)
    assert.deepEqual(okNum.shape, [4, 4, 3])
    assert.ok(Array.from(await okNum.read()).every(Number.isFinite))
})

test('effects.js expandTile, innerTile, blendLayers, and offsetIndex reject truncated buffers with RangeError', () => {
    const t3 = Tensor.fromArray(null, new Float32Array(48).fill(0.5), [4, 4, 3])
    const t1 = Tensor.fromArray(null, new Float32Array(16).fill(0.5), [4, 4, 1])
    const tSmall1 = Tensor.fromArray(null, new Float32Array(1).fill(0.5), [1, 1, 1])
    const tShort3 = { ctx: null, shape: [4, 4, 3], read: () => new Float32Array(3) }
    const tShort1 = { ctx: null, shape: [4, 4, 1], read: () => new Float32Array(1) }

    const cases = [
        ['expandTile', () => expandTile(tShort3, [4, 4, 3], [8, 8, 3])],
        ['innerTile', () => innerTile(tShort3, [4, 4, 3], 2)],
        ['blendLayers(layer)', () => blendLayers(t3, [4, 4, 3], 0.5, tShort3, t3)],
        ['blendLayers(small control)', () => blendLayers(tSmall1, [4, 4, 3], 0.5, t3, t3)],
        ['offsetIndex(yIndex)', () => offsetIndex(tShort1, 4, t1, 4)],
        ['offsetIndex(xIndex)', () => offsetIndex(t1, 4, tShort1, 4)],
    ]
    for (const [label, fn] of cases) {
        assert.throws(
            fn,
            (err) => err instanceof RangeError && /data length/i.test(err.message),
            `${label} must throw RangeError on truncated buffer`,
        )
    }

    assert.throws(() => wormsParams([4, 4, 3], 4, 1, 0.05, 1, NaN, 1), RangeError)
    assert.throws(() => wormsParams([4, 4, 3], 4, 1, 0.05, 1, 0, Infinity), RangeError)
})
