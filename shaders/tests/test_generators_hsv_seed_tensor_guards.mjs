import assert from 'node:assert/strict'
import test from 'node:test'

import { ColorSpace } from '../../js/noisemaker/constants.js'
import { basic, multires } from '../../js/noisemaker/generators.js'
import { getSeed, setSeed } from '../../js/noisemaker/rng.js'

test('generators.js basic and multires reject <3-channel shapes in HSV color space instead of emitting NaN', async () => {
    await assert.rejects(
        () => basic(2, [4, 4, 1]),
        (err) => err instanceof RangeError && /hsv|channel/i.test(err.message),
    )
    await assert.rejects(
        () => basic(2, [4, 4, 2]),
        (err) => err instanceof RangeError && /hsv|channel/i.test(err.message),
    )
    await assert.rejects(
        () => multires(2, [4, 4, 1]),
        (err) => err instanceof RangeError && /hsv|channel/i.test(err.message),
    )

    // Grayscale 1ch/2ch and HSV 3ch/4ch continue to render finite tensors
    for (const [shape, colorSpace] of [
        [[4, 4, 1], ColorSpace.grayscale],
        [[4, 4, 2], ColorSpace.grayscale],
        [[4, 4, 3], ColorSpace.hsv],
        [[4, 4, 4], ColorSpace.hsv],
    ]) {
        const out = await basic(2, shape, { color_space: colorSpace })
        assert.deepEqual(out.shape, shape)
        const data = await out.read()
        assert.ok(Array.from(data).every(Number.isFinite))
    }
})

test('generators.js basic and multires validate explicit seed values while preserving seed=0 no-reseed semantics', async () => {
    for (const badFinite of [NaN, Infinity, -Infinity]) {
        await assert.rejects(() => basic(2, [4, 4, 3], { seed: badFinite }), RangeError)
        await assert.rejects(() => multires(2, [4, 4, 3], { seed: badFinite }), RangeError)
    }
    for (const badType of ['abc', Symbol('s'), {}]) {
        await assert.rejects(() => basic(2, [4, 4, 3], { seed: badType }), TypeError)
        await assert.rejects(() => multires(2, [4, 4, 3], { seed: badType }), TypeError)
    }

    // seed=0, null, undefined remain accepted and skip reseeding
    setSeed(12345)
    const before = getSeed()
    await basic(2, [4, 4, 3], { seed: 0 })
    assert.notEqual(getSeed(), 0)
    assert.ok(before !== 0)
})

test('generators.js basic rejects non-finite octave and multires rejects malformed or truncated input tensors', async () => {
    await assert.rejects(() => basic(2, [4, 4, 3], { octave: NaN }), RangeError)
    await assert.rejects(() => basic(2, [4, 4, 3], { octave: Infinity }), RangeError)
    await assert.rejects(() => basic(2, [4, 4, 3], { octave: Symbol('o') }), RangeError)

    await assert.rejects(
        () => multires(2, [4, 4, 3], { tensor: { ctx: null, shape: [0, 4, 3], read: () => new Float32Array(0) } }),
        RangeError,
    )
    await assert.rejects(
        () => multires(2, [4, 4, 3], { tensor: { ctx: null, shape: [4, 4], read: () => new Float32Array(16) } }),
        Error,
    )
    await assert.rejects(
        () => multires(2, [4, 4, 3], { tensor: { ctx: null, shape: [4, 4, 3], read: () => new Float32Array(3) } }),
        (err) => err instanceof RangeError && /data length/i.test(err.message),
    )
})
