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

test('gradientProvider keeps endpoint colors when finite channel differences overflow or cancel', async () => {
    const fills = []
    const provider = gradientProvider.create({
        bindings: { parameters: { top: 'a', bottom: 'b' }, textures: { target: 'g' } },
        host: { createCanvas: () => ({
            getContext: () => ({ fillRect() { fills.push(this.fillStyle) } }),
        }) },
    })
    const high = Number.MAX_VALUE
    await provider.asyncInit({
        width: 1, height: 5,
        params: { a: [high, -high, 2 ** 60], b: [-high, high, 0.5] },
        updateTexture() {},
    })
    assert.deepEqual(fills, [
        'rgb(255, 0, 255)', 'rgb(255, 0, 255)', 'rgb(0, 0, 255)',
        'rgb(0, 255, 255)', 'rgb(0, 255, 128)',
    ])
})

test('gradientProvider validates bindings, canvas/2D context, updateTexture, own params, and post-loop cancellation', async () => {
    // Missing or malformed bindings throw clear TypeError
    assert.throws(() => gradientProvider.create(), TypeError)
    assert.throws(() => gradientProvider.create(null), TypeError)
    assert.throws(() => gradientProvider.create({ bindings: {} }), TypeError)
    assert.throws(
        () => gradientProvider.create({ bindings: { parameters: { top: 'a', bottom: '' }, textures: { target: 't' } } }),
        TypeError
    )

    // Missing updateTexture throws TypeError before drawing
    let canvasCalls = 0
    const noCtxProvider = gradientProvider.create({
        bindings: { parameters: { top: 'toString', bottom: 'bottomColor' }, textures: { target: 'gradTex' } },
        host: {
            createCanvas: () => {
                canvasCalls++
                return { getContext: () => null }
            },
        },
    })
    await assert.rejects(() => noCtxProvider.asyncInit({ width: 2, height: 2, params: {} }), TypeError)
    assert.equal(canvasCalls, 0)

    // Null 2D context throws descriptive Error instead of null fillStyle TypeError
    await assert.rejects(
        () => noCtxProvider.asyncInit({ width: 2, height: 2, params: {}, updateTexture: () => {} }),
        /2D canvas context/
    )

    // Own-property param check ignores prototype keys and post-loop cancellation skips updateTexture
    const fills = []
    let uploadCalls = 0
    let cancelChecks = 0
    const protoProvider = gradientProvider.create({
        bindings: { parameters: { top: 'toString', bottom: 'constructor' }, textures: { target: 'gradTex' } },
        host: {
            createCanvas: (w, h) => ({
                width: w,
                height: h,
                getContext: () => ({
                    set fillStyle(v) { fills.push(v) },
                    fillRect() {},
                }),
            }),
        },
    })
    await protoProvider.asyncInit({
        width: 2,
        height: 2,
        params: {},
        isCancelled: () => ++cancelChecks > 2,
        updateTexture: () => { uploadCalls++ },
    })
    assert.deepEqual(fills, ['rgb(0, 0, 0)', 'rgb(255, 255, 255)'])
    assert.equal(uploadCalls, 0)
})

test('gradientProvider guards non-function isCancelled hooks, preserves this-binding on isCancelled, and rejects stub 2D contexts missing fillRect', async () => {
    const fills = []
    let uploads = 0
    const provider = gradientProvider.create({
        bindings: { parameters: { top: 'topColor', bottom: 'bottomColor' }, textures: { target: 'gradTex' } },
        host: {
            createCanvas: (w, h) => ({
                width: w,
                height: h,
                getContext: () => ({
                    set fillStyle(v) { fills.push(v) },
                    fillRect() {},
                }),
            }),
        },
    })

    // Truthy non-function isCancelled does not throw TypeError
    await provider.asyncInit({
        width: 2,
        height: 2,
        params: {},
        isCancelled: true,
        updateTexture: () => { uploads++ },
    })
    assert.deepEqual(fills, ['rgb(0, 0, 0)', 'rgb(255, 255, 255)'])
    assert.equal(uploads, 1)

    // Method isCancelled receives context as `this`
    fills.length = 0
    uploads = 0
    await provider.asyncInit({
        width: 2,
        height: 2,
        params: {},
        cancelled: true,
        isCancelled() { return this.cancelled },
        updateTexture: () => { uploads++ },
    })
    assert.deepEqual(fills, [])
    assert.equal(uploads, 0)

    // Stub 2D context missing fillRect throws descriptive Error
    const stubProvider = gradientProvider.create({
        bindings: { parameters: { top: 'topColor', bottom: 'bottomColor' }, textures: { target: 'gradTex' } },
        host: {
            createCanvas: () => ({ getContext: () => ({ fillStyle: '' }) }),
        },
    })
    await assert.rejects(
        () => stubProvider.asyncInit({ width: 2, height: 2, params: {}, updateTexture: () => {} }),
        /2D canvas context/
    )
})
