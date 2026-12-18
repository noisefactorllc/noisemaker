import assert from 'node:assert/strict'
import test from 'node:test'

import { Preset } from '../../js/noisemaker/composer.js'
import { ColorSpace, ValueMask } from '../../js/noisemaker/constants.js'
import { Context } from '../../js/noisemaker/context.js'
import { mask_freq } from '../../js/noisemaker/dsl/builtins.js'
import { palette, warp, wobble } from '../../js/noisemaker/effects.js'
import { Tensor } from '../../js/noisemaker/tensor.js'

test('effects.js wobble/offsetTensor rejects truncated tensor buffers with RangeError', async () => {
    const shortTensor = {
        ctx: null,
        shape: [4, 4, 3],
        read: () => new Float32Array(2),
        readSync: () => new Float32Array(2),
    }
    await assert.rejects(() => wobble(shortTensor, [4, 4, 3], 0.3, 1), RangeError)

    const valid = Tensor.fromArray(null, new Float32Array(4 * 4 * 3).fill(0.25), [4, 4, 3])
    const out = await wobble(valid, [4, 4, 3], 0.3, 1)
    assert.deepEqual(out.shape, [4, 4, 3])
    const data = await out.read()
    assert.equal(data.length, 48)
    for (let i = 0; i < data.length; i += 1) {
        assert.ok(Number.isFinite(data[i]))
    }
})

test('effects.js palette validates time, speed, and scalar or tensor alpha cleanly', async () => {
    const valid = Tensor.fromArray(null, new Float32Array(2 * 2 * 3).fill(0.5), [2, 2, 3])
    const shortAlpha = {
        ctx: null,
        shape: [2, 2, 1],
        read: () => new Float32Array(1),
        readSync: () => new Float32Array(1),
    }

    await assert.rejects(() => palette(valid, [2, 2, 3], Number.NaN, 1, 'ghostly', 1), RangeError)
    await assert.rejects(() => palette(valid, [2, 2, 3], Number.POSITIVE_INFINITY, 1, 'ghostly', 1), RangeError)
    await assert.rejects(() => palette(valid, [2, 2, 3], 0, Number.NaN, 'ghostly', 1), RangeError)
    await assert.rejects(() => palette(valid, [2, 2, 3], 0, 1, 'ghostly', Number.NaN), RangeError)
    await assert.rejects(() => palette(valid, [2, 2, 3], 0, 1, 'ghostly', null), TypeError)
    await assert.rejects(() => palette(valid, [2, 2, 3], 0, 1, 'ghostly', { notATensor: true }), TypeError)
    await assert.rejects(() => palette(valid, [2, 2, 3], 0, 1, 'ghostly', shortAlpha), RangeError)

    const alphaTensor = Tensor.fromArray(null, new Float32Array([0.2, 0.4, 0.6, 0.8]), [2, 2, 1])
    const out = await palette(valid, [2, 2, 3], 0, 1, 'ghostly', alphaTensor)
    assert.deepEqual(out.shape, [2, 2, 3])
    const data = await out.read()
    for (let i = 0; i < data.length; i += 1) {
        assert.ok(Number.isFinite(data[i]))
    }
})

test('effects.js warp validates octaves and displacement upfront and formats Symbol freq safely', async () => {
    const valid = Tensor.fromArray(null, new Float32Array(2 * 2 * 3).fill(0.5), [2, 2, 3])

    await assert.rejects(() => warp(valid, [2, 2, 3], 0, 1, 2, Number.NaN), RangeError)
    await assert.rejects(() => warp(valid, [2, 2, 3], 0, 1, 2, -1), RangeError)
    await assert.rejects(() => warp(valid, [2, 2, 3], 0, 1, 2, 1, Number.NaN), RangeError)
    await assert.rejects(() => warp(valid, [2, 2, 3], 0, 1, 2, 1, Number.POSITIVE_INFINITY), RangeError)
    await assert.rejects(
        () => warp(valid, [2, 2, 3], 0, 1, Symbol('f')),
        (err) => err instanceof Error && /Symbol\(f\)/.test(err.message),
    )
    await assert.rejects(
        () => warp(valid, [2, 2, 3], 0, 1, [Symbol('f'), 2]),
        (err) => err instanceof Error && /Symbol\(f\)/.test(err.message),
    )
})

test('dsl/builtins.js mask_freq rejects results that overflow Number.MAX_SAFE_INTEGER', () => {
    assert.throws(() => mask_freq(ValueMask.chess, 1e308), RangeError)
    assert.throws(() => mask_freq(ValueMask.chess, 1e16), RangeError)
    assert.deepEqual(mask_freq(ValueMask.chess, 2), [5, 5])
})

test('composer.js Preset and Preset.render reject non-object presets/settings/opts and truncated canvas buffers', async () => {
    assert.throws(() => new Preset('ok', []), TypeError)
    assert.throws(() => new Preset('ok', { ok: { settings: () => ({}) } }, 42), TypeError)
    assert.throws(() => new Preset('ok', { ok: { settings: () => ({}) } }, ['bad']), TypeError)

    const p = new Preset('ok', {
        ok: {
            settings: () => ({}),
            generator: () => ({ color_space: ColorSpace.grayscale, freq: 2 }),
        },
    })

    await assert.rejects(() => p.render(1, 123), TypeError)
    await assert.rejects(() => p.render(1, [1]), TypeError)

    const okNullOpts = await p.render(1, null)
    assert.deepEqual(okNullOpts.shape, [256, 256, 1])

    const fakeCanvas = {
        width: 0,
        height: 0,
        getContext() {
            return {
                createImageData(w, h) {
                    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }
                },
                putImageData() {},
            }
        },
    }
    const ctx = new Context(fakeCanvas)
    const truncatingEffect = (tensor) => ({
        ctx: tensor.ctx,
        shape: [2, 2, 1],
        read: () => new Float32Array(1),
        readSync: () => new Float32Array(1),
    })
    const pTrunc = new Preset('trunc', {
        trunc: {
            settings: () => ({}),
            generator: () => ({ color_space: ColorSpace.grayscale, freq: 2 }),
            final: () => [truncatingEffect],
        },
    })
    await assert.rejects(
        () => pTrunc.render(1, { ctx, width: 2, height: 2 }),
        RangeError,
    )
})
