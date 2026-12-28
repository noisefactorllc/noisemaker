import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    compareSeamFrames,
    irregularSteps,
    measureLoopSeam,
    renderSeamFrames,
    seamFrames,
    seamFrameTime,
    seamTextureId,
} from '../../scripts/lib/loop-seam.mjs'

test('seam texture uploads use the bound pass input before the generated step name', () => {
    const inputs = { textTex: 'label', imageTex: 'source' }
    const pass = { stepIndex: 4, inputs }
    assert.equal(seamTextureId(pass, 'textTex'), 'label')
    assert.equal(seamTextureId(pass, 'imageTex'), 'source')
    assert.equal(seamTextureId(pass, 'other'), 'other_step_4')
    assert.equal(seamTextureId({ stepIndex: 0 }, 'textTex'), 'textTex_step_0')
})

test('seamFrameTime includes the final endpoint and rejects later frames', () => {
    assert.equal(seamFrameTime(60, 60, 1), 0)
    assert.equal(seamFrameTime(120, 60, 1), 1)
    assert.throws(() => seamFrameTime(121, 60, 1), /Invalid frame index/)
    assert.throws(() => seamFrameTime(2, 1, 0), /Invalid frame index/)
})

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

test('compareSeamFrames rejects matching out-of-range channels in either frame', () => {
    const valid = { width: 1, height: 1, data: [0, 0, 0, 255] }
    assert.equal(compareSeamFrames(valid, valid).maxDifference, 0)
    for (const data of [[-1, 0, 0, 255], new Uint16Array([0, 0, 0, 256])]) {
        const invalid = { width: 1, height: 1, data }
        assert.throws(() => compareSeamFrames(invalid, invalid), /out of range/)
        assert.throws(() => compareSeamFrames(invalid, valid), /out of range/)
        assert.throws(() => compareSeamFrames(valid, invalid), /out of range/)
    }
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

test('renderSeamFrames rejects non-finite pipeline.frameIndex upfront and after render', async () => {
    let calls = 0
    const nanBefore = {
        frameIndex: Number.NaN,
        globalUniforms: { deltaTime: 0 },
        backend: { async waitForIdle() {} },
    }
    await assert.rejects(
        () => renderSeamFrames({
            pipeline: nanBefore,
            frames: 2,
            warmupLoops: 0,
            from: 0,
            to: 0,
            render: () => { calls++ },
        }),
        (err) => err instanceof TypeError && /finite pipeline\.frameIndex/.test(err.message),
    )
    assert.equal(calls, 0)

    const nanAfter = {
        frameIndex: 0,
        globalUniforms: { deltaTime: 0 },
        backend: { async waitForIdle() {} },
    }
    await assert.rejects(
        () => renderSeamFrames({
            pipeline: nanAfter,
            frames: 2,
            warmupLoops: 0,
            from: 0,
            to: 0,
            render: () => {
                calls++
                nanAfter.frameIndex = Number.NaN
            },
        }),
        (err) => err instanceof TypeError && /finite pipeline\.frameIndex/.test(err.message),
    )
    assert.equal(calls, 1)
})

test('measureLoopSeam rejects NUL DSL, malformed meshInputs paths, whitespace/query/fragment shared.baseUrl, invalid shared.browser, and file-backed out', async () => {
    const failBrowser = {
        version() {
            throw new Error('must not reach browser')
        },
        async newPage() {
            throw new Error('must not reach browser')
        },
    }
    const validShared = { baseUrl: 'http://127.0.0.1:8080', browser: failBrowser }

    await assert.rejects(
        () => measureLoopSeam('render(o0)\0bad', { shared: validShared }),
        (err) => err instanceof TypeError && /without NUL bytes/.test(err.message),
    )

    for (const badPath of ['/abs.obj', 'sub\\mesh.obj', 'share/meshes/a b.obj', '../escape.obj', './cube.obj', 'a//b.obj']) {
        await assert.rejects(
            () => measureLoopSeam('render(o0)', { meshInputs: [{ path: badPath, mesh: 'm0' }], shared: validShared }),
            (err) => err instanceof TypeError && /normalized relative path/.test(err.message),
        )
    }

    await assert.rejects(
        () => measureLoopSeam('render(o0)', { shared: { baseUrl: ' http://127.0.0.1:8080', browser: failBrowser } }),
        (err) => err instanceof TypeError && /whitespace/.test(err.message),
    )
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { shared: { baseUrl: 'http://127.0.0.1:8080?x=1', browser: failBrowser } }),
        (err) => err instanceof TypeError && /without query or fragment/.test(err.message),
    )
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { shared: { baseUrl: 'http://127.0.0.1:8080#frag', browser: failBrowser } }),
        (err) => err instanceof TypeError && /without query or fragment/.test(err.message),
    )

    await assert.rejects(
        () => measureLoopSeam('render(o0)', { shared: { baseUrl: 'http://127.0.0.1:8080', browser: { version: () => 'v1' } } }),
        (err) => err instanceof TypeError && /version\(\) and newPage\(\)/.test(err.message),
    )
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { shared: { baseUrl: 'http://127.0.0.1:8080', browser: { async newPage() {} } } }),
        (err) => err instanceof TypeError && /version\(\) and newPage\(\)/.test(err.message),
    )

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-loop-seam-out-'))
    try {
        const existingFile = path.join(tmp, 'existing-out')
        fs.writeFileSync(existingFile, 'not a dir\n')
        await assert.rejects(
            () => measureLoopSeam('render(o0)', { out: existingFile, shared: validShared }),
            /out must not be an existing file/,
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('loop-seam rejects array pipeline.backend and array shared.browser, and reads shared properties once', async () => {
    const arrayBackendPipeline = {
        frameIndex: 0,
        globalUniforms: { deltaTime: 0.5 },
        backend: Object.assign([], { async waitForIdle() {} }),
    }
    await assert.rejects(
        () => renderSeamFrames({
            pipeline: arrayBackendPipeline,
            render: () => { arrayBackendPipeline.frameIndex++ },
            frames: 2,
            warmupLoops: 0,
            from: 0,
            to: 0,
        }),
        (err) => err instanceof TypeError && /pipeline\.backend\.waitForIdle/.test(err.message),
    )

    const arrayBrowser = Object.assign([], {
        version: () => 'array-browser',
        async newPage() {
            throw new Error('must not reach array browser')
        },
    })
    await assert.rejects(
        () => measureLoopSeam('render(o0)', {
            backend: 'webgl2',
            shared: { baseUrl: 'http://127.0.0.1:8080', browser: arrayBrowser },
        }),
        (err) => err instanceof TypeError && /plain object with baseUrl and browser/.test(err.message),
    )

    let methodCheckBrowserReads = 0
    const mutatingMethodShared = { baseUrl: 'http://127.0.0.1:8080' }
    Object.defineProperty(mutatingMethodShared, 'browser', {
        enumerable: true,
        get() {
            methodCheckBrowserReads++
            if (methodCheckBrowserReads === 1) {
                return { version: () => 'v1' }
            }
            return {
                version: () => 'v1',
                async newPage() {
                    throw new Error('must not re-read shared.browser')
                },
            }
        },
    })
    await assert.rejects(
        () => measureLoopSeam('render(o0)', { backend: 'webgl2', shared: mutatingMethodShared }),
        (err) => err instanceof TypeError && /version\(\) and newPage\(\)/.test(err.message),
    )
    assert.equal(methodCheckBrowserReads, 1)

    const prevProjectRoot = process.env.SHADE_PROJECT_ROOT
    const prevEffectsDir = process.env.SHADE_EFFECTS_DIR
    let baseUrlReads = 0
    let browserReads = 0
    let visitedUrl = null
    let closedCount = 0
    const firstBrowser = {
        version: () => 'validated-browser',
        async newPage() {
            return {
                on() {},
                async route() {},
                async goto(url) {
                    visitedUrl = url
                    throw new Error('stop-at-goto')
                },
                async close() {
                    closedCount++
                },
            }
        },
    }
    const singleReadShared = {}
    Object.defineProperty(singleReadShared, 'baseUrl', {
        enumerable: true,
        get() {
            baseUrlReads++
            return baseUrlReads === 1 ? 'http://127.0.0.1:8080' : 'http://127.0.0.1:9999'
        },
    })
    Object.defineProperty(singleReadShared, 'browser', {
        enumerable: true,
        get() {
            browserReads++
            if (browserReads === 1) return firstBrowser
            return {
                version: () => 'unvalidated-browser',
                async newPage() {
                    throw new Error('re-read unvalidated browser')
                },
            }
        },
    })

    try {
        await assert.rejects(
            () => measureLoopSeam('render(o0)', { backend: 'webgl2', shared: singleReadShared }),
            /webgl2: stop-at-goto/,
        )
        assert.equal(baseUrlReads, 1)
        assert.equal(browserReads, 1)
        assert.equal(visitedUrl, 'http://127.0.0.1:8080/shaders/tests/blank.html')
        assert.equal(closedCount, 1)
    } finally {
        if (prevProjectRoot === undefined) delete process.env.SHADE_PROJECT_ROOT
        else process.env.SHADE_PROJECT_ROOT = prevProjectRoot
        if (prevEffectsDir === undefined) delete process.env.SHADE_EFFECTS_DIR
        else process.env.SHADE_EFFECTS_DIR = prevEffectsDir
    }
})
