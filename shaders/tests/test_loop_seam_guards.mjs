import test from 'node:test'
import assert from 'node:assert/strict'

import {
    compareSeamFrames,
    irregularSteps,
    measureLoopSeam,
    seamFrames,
    seamFrameTime,
} from '../../scripts/lib/loop-seam.mjs'

test('seamFrameTime, seamFrames, and irregularSteps reject invalid frame counts and non-array steps', () => {
    assert.throws(() => seamFrameTime(0, 0, 0), /Invalid frame count/)
    assert.throws(() => seamFrameTime(-1, 60, 0), /Invalid frame index/)
    assert.throws(() => seamFrameTime(0, 60, -1), /Invalid warmup loops/)
    assert.throws(() => seamFrames(0, 0), /Invalid frame count/)
    assert.throws(() => seamFrames(60, -1), /Invalid warmup loops/)
    assert.throws(() => irregularSteps(null, 60), /steps must be an array/)
    assert.throws(() => irregularSteps([1 / 60], 0), /Invalid frame count/)
})

test('compareSeamFrames rejects null frames and fails closed on NaN or non-finite pixel values', () => {
    assert.throws(() => compareSeamFrames(null, { width: 1, height: 1, data: [0, 0, 0, 255] }), /Both frames/)
    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: 1, data: [Number.NaN, 0, 0, 255] },
            { width: 1, height: 1, data: [0, 0, 0, 255] },
        ),
        /Non-finite pixel channel/,
    )
    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: 1, data: [0, 0, 0, 255] },
            { width: 1, height: 1, data: [0, Infinity, 0, 255] },
        ),
        /Non-finite pixel channel/,
    )
})

test('loop-seam guards throwing Symbol.toStringTag values, Symbol/BigInt/string irregularSteps entries, and dimension overflow in compareSeamFrames', () => {
    const throwingTag = Object.create(null)
    Object.defineProperty(throwingTag, Symbol.toStringTag, {
        get() {
            throw new Error('toStringTag boom')
        },
    })
    assert.throws(() => seamFrameTime(throwingTag, 60, 0), /Invalid frame index: \[object\]/)
    assert.throws(() => seamFrames(throwingTag, 0), /Invalid frame count: \[object\]/)

    const symStep = Symbol('step')
    const bad = irregularSteps([0.5, symStep, 1n, '0.5'], 2)
    assert.equal(bad.length, 3)
    assert.equal(bad[0].frame, 1)
    assert.equal(bad[0].step, symStep)
    assert.equal(bad[1].frame, 2)
    assert.equal(bad[1].step, 1n)
    assert.equal(bad[2].frame, 3)
    assert.equal(bad[2].step, '0.5')

    // Dimensions whose width * height * 4 exceeds Number.MAX_SAFE_INTEGER must fail as invalid dimensions
    assert.throws(
        () => compareSeamFrames(
            { width: 1e9, height: 1e9, data: [0, 0, 0, 0] },
            { width: 1e9, height: 1e9, data: [0, 0, 0, 0] },
        ),
        /Frame dimensions/,
    )
    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: Number.MAX_SAFE_INTEGER, data: [0, 0, 0, 0] },
            { width: 1, height: Number.MAX_SAFE_INTEGER, data: [0, 0, 0, 0] },
        ),
        /Frame dimensions/,
    )
})

test('compareSeamFrames rejects detached typed-array pixel buffers', () => {
    const valid = new Uint8Array([0, 0, 0, 255])
    const detachedA = new Uint8Array(4)
    const detachedB = new Uint8Array(4)
    structuredClone(detachedA, { transfer: [detachedA.buffer] })
    structuredClone(detachedB, { transfer: [detachedB.buffer] })

    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: 1, data: detachedA },
            { width: 1, height: 1, data: detachedB },
        ),
        (err) => err instanceof TypeError && /detached/i.test(err.message),
    )
    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: 1, data: detachedA },
            { width: 1, height: 1, data: valid },
        ),
        (err) => err instanceof TypeError && /detached/i.test(err.message),
    )
    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: 1, data: valid },
            { width: 1, height: 1, data: detachedB },
        ),
        (err) => err instanceof TypeError && /detached/i.test(err.message),
    )
})

test('measureLoopSeam fails fast on RGBA/frame overflow, NUL paths, invalid shared URLs, and handles non-Error page failures', async () => {
    const failBrowser = {
        version() {
            throw new Error('must not reach browser')
        },
    }
    const validShared = { baseUrl: 'http://127.0.0.1:8080', browser: failBrowser }

    await assert.rejects(
        () => measureLoopSeam('render(o0)', { width: 1e9, height: 1e9, shared: validShared }),
        /Frame dimensions exceed safe RGBA byte size/,
    )
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { frames: 1_000_000_000, warmupLoops: 10_000_000, shared: validShared }),
        /exceeds safe integer/i,
    )
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { effects: ['synth/noise\0bad'], shared: validShared }),
        TypeError,
    )
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { meshInputs: [{ path: 'a\0b.obj', mesh: 'm0' }], shared: validShared }),
        TypeError,
    )
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { meshInputs: [{ path: 'a.obj', mesh: 'm0\0bad' }], shared: validShared }),
        TypeError,
    )
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { shared: { baseUrl: 'http://127.0.0.1:8080\0bad', browser: failBrowser } }),
        TypeError,
    )
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { shared: { baseUrl: 'not-a-url', browser: failBrowser } }),
        TypeError,
    )
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { shared: { baseUrl: 'ftp://127.0.0.1:8080', browser: failBrowser } }),
        TypeError,
    )

    const prevProjectRoot = process.env.SHADE_PROJECT_ROOT
    const prevEffectsDir = process.env.SHADE_EFFECTS_DIR
    let closedCount = 0
    const makeMockBrowser = (throwValue) => ({
        version: () => 'mock-browser',
        async newPage() {
            return {
                on() {},
                async route() {},
                async goto() {
                    throw throwValue
                },
                async close() {
                    closedCount++
                },
            }
        },
    })

    try {
        await assert.rejects(
            () => measureLoopSeam('render(o0)', {
                backend: 'webgl2',
                shared: { baseUrl: 'http://127.0.0.1:8080', browser: makeMockBrowser(null) },
            }),
            /^Error: webgl2: null$|webgl2: null/,
        )
        const throwingErr = {}
        Object.defineProperty(throwingErr, 'message', {
            get() {
                throw new Error('message getter boom')
            },
        })
        await assert.rejects(
            () => measureLoopSeam('render(o0)', {
                backend: 'webgl2',
                shared: { baseUrl: 'http://127.0.0.1:8080', browser: makeMockBrowser(throwingErr) },
            }),
            /webgl2:/,
        )
        assert.equal(closedCount, 2)
    } finally {
        if (prevProjectRoot === undefined) delete process.env.SHADE_PROJECT_ROOT
        else process.env.SHADE_PROJECT_ROOT = prevProjectRoot
        if (prevEffectsDir === undefined) delete process.env.SHADE_EFFECTS_DIR
        else process.env.SHADE_EFFECTS_DIR = prevEffectsDir
    }
})
