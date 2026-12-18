import assert from 'node:assert/strict'
import test from 'node:test'

import { gradientProvider } from '../portable/host-providers/gradient.js'

test('gradientProvider clamps non-finite/short colors and guards dimensions and optional host hooks', async () => {
    const fills = []
    let uploaded = null
    const provider = gradientProvider.create({
        bindings: {
            parameters: { top: 'topColor', bottom: 'bottomColor' },
            textures: { target: 'gradTex' },
        },
        host: {
            createCanvas: (width, height) => ({
                width,
                height,
                getContext: () => ({
                    set fillStyle(v) { fills.push(v) },
                    fillRect() {},
                }),
            }),
        },
    })

    // Non-finite and short arrays fall back to valid finite RGB defaults instead of NaN/undefined
    await provider.asyncInit({
        width: 4,
        height: 2,
        params: { topColor: [Number.NaN], bottomColor: [1] },
        updateTexture: (name, canvas) => { uploaded = { name, width: canvas.width, height: canvas.height } },
    })
    assert.deepEqual(fills, ['rgb(0, 0, 0)', 'rgb(255, 255, 255)'])
    assert.deepEqual(uploaded, { name: 'gradTex', width: 4, height: 2 })

    // TypedArray colors and out-of-range finite channels clamp cleanly into [0, 255]
    fills.length = 0
    await provider.asyncInit({
        width: 2,
        height: 2,
        params: { topColor: new Float32Array([-0.5, 0.5, 2]), bottomColor: 'not-a-color' },
        isCancelled: () => false,
        updateTexture: () => {},
    })
    assert.deepEqual(fills, ['rgb(0, 128, 255)', 'rgb(255, 255, 255)'])

    // Invalid dimensions throw RangeError upfront
    await assert.rejects(
        () => provider.asyncInit({ width: 0, height: 4, params: {}, updateTexture: () => {} }),
        RangeError
    )
    await assert.rejects(
        () => provider.asyncInit({ width: 4, height: Number.NaN, params: {}, updateTexture: () => {} }),
        RangeError
    )
})
