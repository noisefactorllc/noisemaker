import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    checkCatalogLoops,
    checkEffectLoop,
    measureExactLoopSeam,
    measureLoopMotion,
    measureNoiseLoopSeam,
    measurePlaybackWrap,
    quantizedLoopRates,
    scanCatalogLoopTerms,
    scanEffectLoopTerms,
    validateTimeEvenReview,
} from '../../scripts/lib/w25-loop-check.mjs'
import { auditCameraRenderer } from '../../scripts/lib/w25-camera.mjs'

test('w25-loop-check guards null shaders, null options, and invalid frame counts or tolerance bounds', async () => {
    assert.throws(
        () => validateTimeEvenReview('synth/test', { reviewer: 'rev', glsl: 'sin(time)', wgsl: 'sin(time)' }, null),
        /missing or stale time-even glsl expression/,
    )
    assert.deepEqual(quantizedLoopRates(null), [])
    assert.deepEqual(quantizedLoopRates({ a: null, b: { glsl: null } }), [])

    const frame = { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }
    const sample = async () => frame

    const nullOpts = await measureLoopMotion(frame, sample, null)
    assert.equal(nullOpts.kind, 'stationary')
    await assert.rejects(() => measureLoopMotion(frame, sample, { maxPixelsAbove2: Number.NaN }), /Invalid maxPixelsAbove2/)

    await assert.rejects(() => measurePlaybackWrap(2, sample), /Invalid playback wrap frame count/)
    await assert.rejects(() => measurePlaybackWrap(60, sample, -1), /Invalid maxPixelsAbove2/)
})

test('auditCameraRenderer guards null input and prototype-named effectIds without leaking CAMERA_RENDERER_SPECS', () => {
    const nullRes = auditCameraRenderer('render/meshRender', null)
    assert.equal(nullRes.ok, false)
    assert.match(nullRes.problems[0], /missing definition/)

    // Prototype key 'toString' must fall back to default rules (rotation, translation, zoom) instead of Function.prototype.
    const protoRes = auditCameraRenderer('toString', {
        definition: { capabilities: [], globals: {} },
        shaders: {},
    })
    assert.equal(protoRes.ok, false)
    assert.ok(protoRes.problems.some(p => p.includes("missing vec3 parameter 'rotation'")))
    assert.ok(protoRes.problems.some(p => p.includes("missing float parameter 'zoom'")))
})

test('w25-loop-check validates non-plain reviews, zeroSpeed, upfront first frames, and measure effectId', async () => {
    const validShaders = { main: { glsl: 'sin(time)', wgsl: 'sin(time)' } }
    for (const badReview of [null, undefined, 'rev', 123, false]) {
        assert.throws(
            () => validateTimeEvenReview('synth/test', badReview, validShaders),
            (err) => err instanceof TypeError && /time-even review must be a plain object/.test(err.message),
        )
    }

    const frame = { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }
    let sampleCalls = 0
    const countingSample = async () => {
        sampleCalls++
        return frame
    }

    for (const badZeroSpeed of ['yes', 1, Symbol('z')]) {
        await assert.rejects(
            () => measureLoopMotion(frame, countingSample, { zeroSpeed: badZeroSpeed }),
            (err) => err instanceof TypeError && /measureLoopMotion zeroSpeed must be a boolean/.test(err.message),
        )
    }

    const ab = new ArrayBuffer(4)
    const detachedData = new Uint8Array(ab)
    ab.transfer()
    for (const badFirst of [
        null,
        { width: 1, height: 1, data: detachedData },
        { width: 1, height: 1, data: [0, Number.NaN, 0, 255] },
    ]) {
        sampleCalls = 0
        await assert.rejects(() => measureLoopMotion(badFirst, countingSample))
        assert.equal(sampleCalls, 0)
    }

    const stubShared = {
        baseUrl: 'http://127.0.0.1:1',
        browser: {
            version() {
                throw new Error('unexpected-session-use')
            },
        },
    }
    const dsl = 'search synth\nnoise().write(o0)\nrender(o0)'
    for (const badEffectId of [123, '', '   ', 'synth/noise\0bad', Symbol('id')]) {
        await assert.rejects(
            () => measureExactLoopSeam(dsl, { effectId: badEffectId, shared: stubShared }),
            (err) => err instanceof TypeError && /Invalid effectId:/.test(err.message),
        )
        await assert.rejects(
            () => measureNoiseLoopSeam(dsl, { effectId: badEffectId, shared: stubShared }),
            (err) => err instanceof TypeError && /Invalid effectId:/.test(err.message),
        )
    }
})

test('w25-loop-check validates repoRoot directories, upfront render options, ids safety, resolvedDsl, and time-even.json', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-loop-strict-'))
    const missingRoot = path.join(tmp, 'missing-repo')
    const fileRoot = path.join(tmp, 'file-repo')
    const stubShared = {
        baseUrl: 'http://127.0.0.1:1',
        browser: {
            version() {
                throw new Error('unexpected-session-use')
            },
        },
    }
    try {
        fs.writeFileSync(fileRoot, 'not a directory\n')

        await assert.rejects(() => scanCatalogLoopTerms(missingRoot), /scanCatalogLoopTerms requires an existing repoRoot directory/)
        await assert.rejects(() => scanCatalogLoopTerms(fileRoot), /scanCatalogLoopTerms requires an existing repoRoot directory/)

        for (const [opts, pattern] of [
            [{ backend: 'vulkan' }, /backend must be webgl2, webgpu or both, not vulkan/],
            [{ width: 0 }, /Invalid width: 0/],
            [{ width: 1e9, height: 1e9 }, /Invalid height:/],
            [{ frames: 0 }, /Invalid frame count: 0/],
            [{ warmupLoops: -1 }, /Invalid warmup loops: -1/],
            [{ frames: 1e9, warmupLoops: 1e9 }, /Frame count exceeds safe integer range/],
            [{ warmupSteps: -1 }, /Invalid warmupSteps: -1/],
            [{ maxPixelsAbove2: -1 }, /Invalid maxPixelsAbove2: -1/],
        ]) {
            await assert.rejects(() => checkEffectLoop(missingRoot, 'synth/probe', opts), pattern)
            await assert.rejects(() => checkCatalogLoops(missingRoot, opts), pattern)
        }
        await assert.rejects(
            () => checkEffectLoop(missingRoot, 'synth/probe', { shared: { baseUrl: '', browser: {} } }),
            (err) => err instanceof TypeError && /checkEffectLoop shared must be a plain object/.test(err.message),
        )

        for (const badId of ['../escape', 'onlyone', 'synth/noise\0bad']) {
            await assert.rejects(
                () => checkCatalogLoops(missingRoot, { ids: [badId] }),
                /Invalid effectId|escapes/,
            )
        }

        await assert.rejects(() => checkEffectLoop(missingRoot, 'synth/probe'), /checkEffectLoop requires an existing repoRoot directory/)
        await assert.rejects(() => checkEffectLoop(fileRoot, 'synth/probe'), /checkEffectLoop requires an existing repoRoot directory/)
        await assert.rejects(() => checkCatalogLoops(missingRoot), /checkCatalogLoops requires an existing repoRoot directory/)
        await assert.rejects(() => checkCatalogLoops(fileRoot), /checkCatalogLoops requires an existing repoRoot directory/)

        const repo = path.join(tmp, 'repo')
        const fxDir = path.join(repo, 'shaders', 'effects', 'synth', 'probe')
        const portableDir = path.join(repo, 'shaders', 'tests', 'fixtures', 'portable')
        const w25Dir = path.join(repo, 'shaders', 'tests', 'fixtures', 'w25')
        fs.mkdirSync(fxDir, { recursive: true })
        fs.mkdirSync(portableDir, { recursive: true })
        fs.mkdirSync(w25Dir, { recursive: true })

        const casesPath = path.join(portableDir, 'render-cases.json')
        const defJsonName = ['definition', 'json'].join('.')
        const defPath = path.join(fxDir, defJsonName)
        const timeEvenPath = path.join(w25Dir, 'time-even.json')

        fs.writeFileSync(casesPath, JSON.stringify({ cases: { 'synth/probe': { dsl: 123 } } }))
        await assert.rejects(() => checkEffectLoop(repo, 'synth/probe'), /No DSL program available for synth\/probe/)

        fs.rmSync(casesPath)
        fs.writeFileSync(defPath, JSON.stringify({ defaultProgram: '   ' }))
        await assert.rejects(() => checkEffectLoop(repo, 'synth/probe'), /No DSL program available for synth\/probe/)

        fs.writeFileSync(timeEvenPath, '[]')
        await assert.rejects(
            () => checkEffectLoop(repo, 'synth/probe', {
                dsl: 'search synth\nsolid().write(o0)\nrender(o0)',
                shared: stubShared,
            }),
            (err) => err instanceof TypeError && /Invalid time-even judgments file \(expected JSON object\)/.test(err.message),
        )

        fs.writeFileSync(casesPath, JSON.stringify({
            cases: { 'synth/probe': { dsl: 'search synth\nsolid().write(o0)\nrender(o0)' } },
        }))
        fs.writeFileSync(timeEvenPath, JSON.stringify({ 'synth/probe': false }))
        await assert.rejects(
            () => checkEffectLoop(repo, 'synth/probe', { shared: stubShared }),
            (err) => err instanceof TypeError && /synth\/probe: time-even review must be a plain object/.test(err.message),
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-loop-check rejects array/NUL shared options, non-object scopeSets, NUL looping IDs, and whitespace-only effectId segments', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-loop-extra-guards-'))
    const wavesDir = path.join(tmp, 'shaders', 'tests', 'fixtures', 'w25')
    const wavesPath = path.join(wavesDir, 'waves.json')
    try {
        fs.mkdirSync(wavesDir, { recursive: true })
        fs.mkdirSync(path.join(tmp, 'shaders', 'effects'), { recursive: true })

        await assert.rejects(
            () => checkEffectLoop(tmp, 'synth/probe', { shared: { baseUrl: 'http://127.0.0.1:1\0', browser: {} } }),
            (err) => err instanceof TypeError && /checkEffectLoop shared must be a plain object/.test(err.message),
        )
        await assert.rejects(
            () => checkEffectLoop(tmp, 'synth/probe', { shared: { baseUrl: 'http://127.0.0.1:1', browser: [] } }),
            (err) => err instanceof TypeError && /checkEffectLoop shared must be a plain object/.test(err.message),
        )

        for (const badScopeSets of [null, [], 'bad', 123]) {
            fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: badScopeSets }))
            await assert.rejects(
                () => scanCatalogLoopTerms(tmp),
                (err) => err instanceof TypeError && /waves\.scopeSets must be a plain object/.test(err.message),
            )
        }

        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: { looping: ['synth/noise\0bad'] } }))
        await assert.rejects(
            () => scanCatalogLoopTerms(tmp),
            (err) => err instanceof TypeError && /without NUL bytes/.test(err.message),
        )

        assert.throws(() => scanEffectLoopTerms(tmp, '   /noise'), /Invalid effectId/)
        assert.throws(() => scanEffectLoopTerms(tmp, 'synth/   '), /Invalid effectId/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-loop-check validates NUL DSL/effects/meshInputs, normalized mesh paths, shared URLs/methods, single-read shared, and non-Error page failures', async () => {
    const failBrowser = {
        version() {
            throw new Error('must not reach browser')
        },
        async newPage() {
            throw new Error('must not reach browser')
        },
    }
    const validShared = { baseUrl: 'http://127.0.0.1:8080', browser: failBrowser }
    const dsl = 'search synth\nnoise().write(o0)\nrender(o0)'

    await assert.rejects(
        () => measureNoiseLoopSeam('render(o0)\0bad', { shared: validShared }),
        (err) => err instanceof TypeError && /without NUL bytes/.test(err.message),
    )
    await assert.rejects(
        () => checkEffectLoop('/repo', 'synth/probe', { dsl: 'render(o0)\0bad', shared: validShared }),
        (err) => err instanceof TypeError && /without NUL bytes/.test(err.message),
    )
    await assert.rejects(
        () => measureNoiseLoopSeam(dsl, { effects: ['synth/noise\0bad'], shared: validShared }),
        (err) => err instanceof TypeError && /without NUL bytes/.test(err.message),
    )
    await assert.rejects(
        () => measureNoiseLoopSeam(dsl, { meshInputs: [{ path: 'a\0b.obj', mesh: 'm0' }], shared: validShared }),
        (err) => err instanceof TypeError && /without NUL bytes/.test(err.message),
    )
    await assert.rejects(
        () => measureNoiseLoopSeam(dsl, { meshInputs: [{ path: 'a.obj', mesh: 'm0\0bad' }], shared: validShared }),
        (err) => err instanceof TypeError && /without NUL bytes/.test(err.message),
    )
    for (const badPath of ['/abs.obj', 'sub\\mesh.obj', 'share/meshes/a b.obj', '../escape.obj', './cube.obj', 'a//b.obj']) {
        await assert.rejects(
            () => measureNoiseLoopSeam(dsl, { meshInputs: [{ path: badPath, mesh: 'm0' }], shared: validShared }),
            (err) => err instanceof TypeError && /normalized relative path/.test(err.message),
        )
    }

    for (const [badUrl, pattern] of [
        [' http://127.0.0.1:8080', /whitespace/],
        ['not-a-url', /valid http\(s\) URL/],
        ['ftp://127.0.0.1:8080', /without query or fragment/],
        ['http://127.0.0.1:8080?x=1', /without query or fragment/],
        ['http://127.0.0.1:8080#frag', /without query or fragment/],
    ]) {
        await assert.rejects(
            () => measureNoiseLoopSeam(dsl, { shared: { baseUrl: badUrl, browser: failBrowser } }),
            (err) => err instanceof TypeError && pattern.test(err.message),
        )
        await assert.rejects(
            () => checkEffectLoop('/repo', 'synth/probe', { shared: { baseUrl: badUrl, browser: failBrowser } }),
            (err) => err instanceof TypeError && pattern.test(err.message),
        )
    }

    await assert.rejects(
        () => measureNoiseLoopSeam(dsl, { shared: { baseUrl: 'http://127.0.0.1:8080', browser: { version: () => 'v1' } } }),
        (err) => err instanceof TypeError && /version\(\) and newPage\(\)/.test(err.message),
    )
    await assert.rejects(
        () => measureNoiseLoopSeam(dsl, { shared: { baseUrl: 'http://127.0.0.1:8080', browser: { async newPage() {} } } }),
        (err) => err instanceof TypeError && /version\(\) and newPage\(\)/.test(err.message),
    )

    const prevProjectRoot = process.env.SHADE_PROJECT_ROOT
    const prevEffectsDir = process.env.SHADE_EFFECTS_DIR
    let closedCount = 0
    const makeMockBrowser = (throwValue, onGoto) => ({
        version: () => 'mock-browser',
        async newPage() {
            return {
                on() {},
                async route() {},
                async goto(url) {
                    if (onGoto) onGoto(url)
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
            () => measureNoiseLoopSeam(dsl, {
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
            () => measureNoiseLoopSeam(dsl, {
                backend: 'webgl2',
                shared: { baseUrl: 'http://127.0.0.1:8080', browser: makeMockBrowser(throwingErr) },
            }),
            /webgl2:/,
        )

        let baseUrlReads = 0
        let browserReads = 0
        let visitedUrl = null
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
                if (browserReads === 1) {
                    return makeMockBrowser(new Error('stop-at-goto'), (url) => { visitedUrl = url })
                }
                return {
                    version: () => 'unvalidated-browser',
                    async newPage() {
                        throw new Error('re-read unvalidated browser')
                    },
                }
            },
        })
        await assert.rejects(
            () => measureNoiseLoopSeam(dsl, { backend: 'webgl2', shared: singleReadShared }),
            /webgl2: stop-at-goto/,
        )
        assert.equal(baseUrlReads, 1)
        assert.equal(browserReads, 1)
        assert.equal(visitedUrl, 'http://127.0.0.1:8080/shaders/tests/blank.html')
        assert.equal(closedCount, 3)
    } finally {
        if (prevProjectRoot === undefined) delete process.env.SHADE_PROJECT_ROOT
        else process.env.SHADE_PROJECT_ROOT = prevProjectRoot
        if (prevEffectsDir === undefined) delete process.env.SHADE_EFFECTS_DIR
        else process.env.SHADE_EFFECTS_DIR = prevEffectsDir
    }
})
