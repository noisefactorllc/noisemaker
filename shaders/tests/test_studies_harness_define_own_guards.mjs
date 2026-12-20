import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const STUDIES_URL = pathToFileURL(path.join(TESTS_DIR, 'helpers/scene-studies.mjs')).href
const HARNESS_URL = pathToFileURL(path.join(TESTS_DIR, 'test-harness.js')).href
const RECOMPILE_URL = pathToFileURL(path.join(TESTS_DIR, 'test-define-recompile.mjs')).href
const VARIANTS_URL = pathToFileURL(path.join(TESTS_DIR, 'test-define-variants.mjs')).href

function withProtoPolluted(props, fn) {
    const saved = new Map()
    for (const [key, val] of Object.entries(props)) {
        if (Object.hasOwn(Object.prototype, key)) {
            saved.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key))
        }
        Object.defineProperty(Object.prototype, key, {
            value: val,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    const restore = () => {
        for (const key of Object.keys(props)) {
            if (saved.has(key)) {
                Object.defineProperty(Object.prototype, key, saved.get(key))
            } else {
                delete Object.prototype[key]
            }
        }
    }
    try {
        const res = fn()
        if (res && typeof res.then === 'function') {
            return res.finally(restore)
        }
        restore()
        return res
    } catch (err) {
        restore()
        throw err
    }
}

test('scene-studies guards sampleStudy, registerStudyOps, view builders, reliefMask, and compareRelief', async () => {
    const mod = await import(STUDIES_URL)

    await assert.rejects(() => mod.sampleStudy(null, async () => ({}), 1), TypeError)
    await assert.rejects(() => mod.sampleStudy({}, null, 1), TypeError)
    await assert.rejects(() => mod.sampleStudy({}, async () => ({}), Symbol('ms')), RangeError)
    await assert.rejects(() => mod.sampleStudy({}, async () => ({}), -1), RangeError)
    await assert.rejects(() => mod.sampleStudy({}, async () => ({}), Number.NaN), RangeError)
    await assert.rejects(() => mod.sampleStudy({}, async () => ({}), '12'), RangeError)

    // Real caller shape 1: finite firstFrameMs (including 0) + prototype-polluted exposure/texture fields.
    await withProtoPolluted({
        exposure: 99,
        cube: true,
        isCube: true,
        width: 100,
        height: 100,
        format: 'rgba32f',
    }, async () => {
        const settings = {}
        const backend = {
            textures: new Map([['t0', { size: 4 }]]),
            executePass() {},
            uploadDataTexture() {},
        }
        let renderCalls = 0
        const renderer = {
            sceneRenderer: { backend },
            sceneTree: { settings },
            pipeline: { markEdit() {} },
            async render() {
                renderCalls++
                backend.executePass({
                    drawMode: 'triangles',
                    count: 3,
                    instanceCount: 2,
                    inputs: { u_positions: 'pos' },
                })
                backend.uploadDataTexture('inst', new Float32Array(4))
            },
        }
        const readPresented = async () => ({
            data: new Uint8Array([renderCalls === 2 ? 200 : 100, 0, 0, 255]),
        })
        const summary = await mod.sampleStudy(renderer, readPresented, 12.5)
        assert.equal(summary.firstFrameMs, 12.5)
        assert.equal(summary.liveTextureBytes, 64)
        assert.equal(summary.peakTextureBytes, 64)
        assert.equal(summary.draws, 1)
        assert.equal(summary.vertices, 6)
        assert.equal(summary.uploadBytes, 16)
        assert.equal(Object.hasOwn(settings, 'exposure'), false)
    })

    // Real caller shape 2: firstFrameMs === null sentinel for 16384 single-draw and 16385 split-draw instancing studies.
    for (const [counts, expectedDraws, expectedVertices] of [
        [[16384], 1, 3 * 16384],
        [[16384, 1], 2, 3 * 16385],
    ]) {
        const settings = { exposure: 1 }
        const backend = {
            textures: new Map([['scene_color', { width: 16, height: 16, format: 'rgba8' }]]),
            executePass() {},
            uploadDataTexture() {},
        }
        let calls = 0
        const renderer = {
            sceneRenderer: { backend },
            sceneTree: { settings },
            pipeline: { markEdit() {} },
            async render() {
                calls++
                for (const inst of counts) {
                    backend.executePass({
                        drawMode: 'triangles',
                        count: 3,
                        instanceCount: inst,
                        inputs: { u_positions: 'pos' },
                    })
                }
                backend.uploadDataTexture('inst', new Float32Array(16))
            },
        }
        const readPresented = async () => ({
            data: new Uint8Array([calls === 2 ? 180 : 90, 0, 0, 255]),
        })
        const nullTimingSummary = await mod.sampleStudy(renderer, readPresented, null)
        assert.equal(nullTimingSummary.firstFrameMs, null)
        assert.equal(nullTimingSummary.draws, expectedDraws)
        assert.equal(nullTimingSummary.vertices, expectedVertices)
        assert.equal(settings.exposure, 1)
    }

    assert.throws(() => mod.registerStudyOps(null, () => {}, () => ({})), TypeError)
    assert.throws(() => mod.registerStudyOps(() => {}, null, () => ({})), TypeError)
    assert.throws(() => mod.registerStudyOps(() => {}, () => {}, null), TypeError)
    assert.throws(
        () => mod.registerStudyOps(() => {}, () => {}, () => Object.create({ namespace: 'synth', func: 'f', globals: {} })),
        TypeError
    )

    assert.throws(() => mod.printViews(null), TypeError)
    assert.throws(() => mod.printViews('scene()'), /template|missing/i)
    assert.throws(() => mod.waveViews(null), TypeError)
    assert.throws(() => mod.reliefViews(null), TypeError)

    assert.throws(() => mod.reliefMask({ length: 4 }, { length: 4 }), TypeError)
    withProtoPolluted({ 0: 1, 3: 0 }, () => {
        const sparseDepth = [0, 0, 0, 0]
        delete sparseDepth[0]
        const albedo = [0, 0, 0, 0]
        assert.throws(() => mod.reliefMask(sparseDepth, albedo), RangeError)

        const denseDepth = [1, 0, 0, 0]
        const sparseAlbedo = [0, 0, 0, 0]
        delete sparseAlbedo[3]
        assert.throws(() => mod.reliefMask(denseDepth, sparseAlbedo), RangeError)
    })

    assert.deepEqual(Array.from(mod.reliefMask(
        new Uint8Array([0, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0]),
        new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 128])
    )), [0, 1, 2])

    assert.throws(() => mod.compareRelief(null, {}, 'smooth'), TypeError)
    assert.throws(() => mod.compareRelief({}, null, 'smooth'), TypeError)

    const validMask = new Uint8Array([0, 1, 2])
    const validData = new Uint8Array(12).fill(50)
    withProtoPolluted({ mask: validMask, data: validData }, () => {
        assert.throws(() => mod.compareRelief({}, {}, 'smooth'), /missing|mask/i)
    })

    withProtoPolluted({ 0: 0, 4: 50 }, () => {
        const sparseMask = [0, 1, 2]
        delete sparseMask[0]
        assert.throws(
            () => mod.compareRelief({ mask: sparseMask, data: Array.from(validData) }, { mask: [0, 1, 2], data: Array.from(validData) }, 'smooth'),
            RangeError
        )

        const sparseData = Array.from(validData)
        delete sparseData[4]
        assert.throws(
            () => mod.compareRelief({ mask: [0, 1, 2], data: sparseData }, { mask: [0, 1, 2], data: Array.from(validData) }, 'smooth'),
            RangeError
        )
    })

    const compared = mod.compareRelief(
        { mask: validMask, data: validData },
        { mask: validMask, data: new Uint8Array([50, 50, 50, 50, 51, 50, 50, 50, 50, 50, 50, 50]) },
        'smooth'
    )
    assert.equal(compared.maxDelta, 1)
    assert.equal(compared.diffPixels, 1)
})

test('scene-studies rejects incomplete renderers, detached/empty buffers, and whitespace/NUL op identifiers', async () => {
    const mod = await import(STUDIES_URL)
    const detach = (arr) => {
        structuredClone(arr.buffer, { transfer: [arr.buffer] })
        return arr
    }
    const makeValidRenderer = () => {
        const backend = {
            textures: new Map([['t0', { size: 4 }]]),
            executePass() {},
            uploadDataTexture() {},
        }
        return {
            sceneRenderer: { backend },
            sceneTree: { settings: {} },
            pipeline: { markEdit() {} },
            async render() {},
        }
    }

    // Structural renderer checks before mutating settings or rendering
    await assert.rejects(
        () => mod.sampleStudy({}, async () => ({ data: new Uint8Array(4) }), 0),
        { name: 'TypeError', message: /sampleStudy requires renderer\.sceneRenderer\.backend/ },
    )
    await assert.rejects(
        () => mod.sampleStudy({ sceneRenderer: { backend: {} } }, async () => ({ data: new Uint8Array(4) }), 0),
        { name: 'TypeError', message: /sampleStudy requires renderer\.sceneRenderer\.backend/ },
    )
    const missingSettings = makeValidRenderer()
    missingSettings.sceneTree = {}
    await assert.rejects(
        () => mod.sampleStudy(missingSettings, async () => ({ data: new Uint8Array(4) }), 0),
        { name: 'TypeError', message: /sampleStudy requires renderer\.sceneTree\.settings/ },
    )
    const missingPipeline = makeValidRenderer()
    missingPipeline.pipeline = {}
    await assert.rejects(
        () => mod.sampleStudy(missingPipeline, async () => ({ data: new Uint8Array(4) }), 0),
        { name: 'TypeError', message: /sampleStudy requires renderer\.pipeline\.markEdit and renderer\.render/ },
    )
    const missingRender = makeValidRenderer()
    missingRender.render = null
    await assert.rejects(
        () => mod.sampleStudy(missingRender, async () => ({ data: new Uint8Array(4) }), 0),
        { name: 'TypeError', message: /sampleStudy requires renderer\.pipeline\.markEdit and renderer\.render/ },
    )

    // Detached and empty edit buffers in sampleStudy
    await assert.rejects(
        () => mod.sampleStudy(makeValidRenderer(), async () => ({ data: detach(new Uint8Array(4)) }), 0),
        { name: 'TypeError', message: /study edit buffer must not use a detached ArrayBuffer/ },
    )
    await assert.rejects(
        () => mod.sampleStudy(makeValidRenderer(), async () => ({ data: new Uint8Array(0) }), 0),
        { name: 'Error', message: /study edit buffer mismatch/ },
    )

    // Whitespace / NUL-byte op identifiers in registerStudyOps
    assert.throws(
        () => mod.registerStudyOps(() => {}, () => {}, () => ({ namespace: '   ', func: 'f', globals: {} })),
        { name: 'TypeError', message: /registerStudyOps read\([^)]+\) requires own non-empty namespace, func, and globals/ },
    )
    assert.throws(
        () => mod.registerStudyOps(() => {}, () => {}, () => ({ namespace: 'synth', func: 'bad\0fn', globals: {} })),
        { name: 'TypeError', message: /registerStudyOps read\([^)]+\) requires own non-empty namespace, func, and globals/ },
    )

    // Detached TypedArrays in reliefMask and compareRelief
    assert.throws(
        () => mod.reliefMask(detach(new Uint8Array(4)), new Uint8Array(4)),
        { name: 'TypeError', message: /reliefMask buffers must not use a detached ArrayBuffer/ },
    )
    assert.throws(
        () => mod.reliefMask(new Uint8Array(4), detach(new Uint8Array(4))),
        { name: 'TypeError', message: /reliefMask buffers must not use a detached ArrayBuffer/ },
    )
    const validMask = new Uint8Array([0, 1, 2])
    const validData = new Uint8Array(12).fill(50)
    assert.throws(
        () => mod.compareRelief({ mask: detach(new Uint8Array([0, 1, 2])), data: validData }, { mask: validMask, data: validData }, 'smooth'),
        { name: 'TypeError', message: /compareRelief buffers must not use a detached ArrayBuffer/ },
    )
    assert.throws(
        () => mod.compareRelief({ mask: validMask, data: validData }, { mask: validMask, data: detach(new Uint8Array(12)) }, 'smooth'),
        { name: 'TypeError', message: /compareRelief buffers must not use a detached ArrayBuffer/ },
    )
})

test('test-harness guards isDirectEntry, sparse CLI args, own structure/result properties, and Symbol compile/render status', async () => {
    const mod = await import(HARNESS_URL)

    assert.equal(mod.isDirectEntry(123), false)
    assert.equal(mod.isDirectEntry(Symbol('argv')), false)
    assert.equal(mod.isDirectEntry('bad\0path.js'), false)

    withProtoPolluted({ 0: '--webgl2', 1: 'webgl2' }, () => {
        const sparseFlags = new Array(1)
        assert.throws(() => mod.parseArgs(sparseFlags), TypeError)

        const sparseBackendVal = ['--backend']
        sparseBackendVal.length = 2
        assert.throws(() => mod.parseArgs(sparseBackendVal), /requires a value|strings/i)
    })

    withProtoPolluted({
        missingDescription: true,
        namingIssues: [{ name: 'leaked' }],
        nameCollisions: [{ message: 'leaked' }],
    }, () => {
        assert.deepEqual(mod.classifyStructureResult({}), [])
    })
    assert.throws(() => mod.classifyStructureResult({ namingIssues: 'not-array' }), TypeError)

    withProtoPolluted({
        compile: 'ok',
        render: 'ok',
        isMonochrome: true,
        runStructure: true,
        consoleErrors: ['leaked'],
    }, () => {
        const emptyRes = mod.classifyEffectResult({})
        assert.equal(emptyRes.passed, false)
        assert.ok(emptyRes.reasons.some((r) => r.startsWith('compile:')))

        const cleanRes = mod.classifyEffectResult({ compile: 'ok', render: 'ok' }, {})
        assert.equal(cleanRes.passed, true)
    })

    const symRes = mod.classifyEffectResult({ compile: Symbol('err'), render: Object.create(null) })
    assert.equal(symRes.passed, false)
    assert.ok(symRes.reasons.some((r) => r.includes('Symbol(err)')))

    const arrStruct = mod.classifyEffectResult({ compile: 'ok', render: 'ok', structure: [] }, { runStructure: true })
    assert.equal(arrStruct.passed, false)
    assert.ok(arrStruct.reasons.includes('missing structure result'))

    assert.throws(() => mod.classifyEffectResult({ compile: 'ok', render: 'ok' }, 'bad'), TypeError)
})

test('test-define-recompile and test-define-variants guard isDirectEntry, sparse arrays, and null-prototype backend formatting', async () => {
    const recompile = await import(RECOMPILE_URL)
    const variants = await import(VARIANTS_URL)

    assert.equal(recompile.isDirectEntry(123), false)
    assert.equal(recompile.isDirectEntry(Symbol('argv')), false)
    assert.equal(recompile.isDirectEntry('bad\0path.mjs'), false)

    assert.equal(variants.isDirectEntry(123), false)
    assert.equal(variants.isDirectEntry(Symbol('argv')), false)
    assert.equal(variants.isDirectEntry('bad\0path.mjs'), false)

    assert.throws(() => recompile.buildViewerUrl('http://127.0.0.1:8001/demo/shaders/', Object.create(null)), RangeError)
    assert.throws(() => recompile.buildViewerUrl('http://127.0.0.1:8001/demo/shaders/', Symbol('wgsl')), RangeError)

    withProtoPolluted({ 0: '--backend', 1: 'wgsl' }, () => {
        const sparseRecompile = new Array(2)
        assert.throws(() => recompile.parseDefineRecompileArgs(sparseRecompile), TypeError)

        const sparseBackendArg = ['--backend']
        sparseBackendArg.length = 2
        assert.throws(() => recompile.parseDefineRecompileArgs(sparseBackendArg), /--backend|strings/i)
    })

    withProtoPolluted({ 0: 'leaked error' }, () => {
        const sparseVariantArgs = new Array(1)
        assert.throws(() => variants.parseDefineVariantsArgs(sparseVariantArgs), TypeError)

        const sparseErrors = new Array(1)
        assert.throws(() => variants.filterVariantErrors(sparseErrors), TypeError)
    })
})

test('scene-studies guards throwing toStringTag, invalid exposure, NaN/trailing-sparse edit samples, draw/upload counter overflow, and relief delta overflow', async () => {
    const mod = await import(STUDIES_URL)

    const poisonTag = Object.create(null)
    Object.defineProperty(poisonTag, Symbol.toStringTag, {
        get() { throw new Error('tag boom') },
    })
    await assert.rejects(
        () => mod.sampleStudy({}, async () => ({}), poisonTag),
        { name: 'RangeError', message: /\[unprintable\]/ },
    )

    const makeStudyHost = ({ exposure = 1, passCountArg = 3, instanceCountArg = 1, uploadData = new Float32Array(4), frames } = {}) => {
        const settings = exposure === undefined ? {} : { exposure }
        const backend = {
            textures: new Map([['t0', { size: 4 }]]),
            executePass() {},
            uploadDataTexture() {},
        }
        let calls = 0
        const renderer = {
            sceneRenderer: { backend },
            sceneTree: { settings },
            pipeline: { markEdit() {} },
            async render() {
                calls++
                backend.executePass({
                    drawMode: 'triangles',
                    count: passCountArg,
                    instanceCount: instanceCountArg,
                    inputs: { u_positions: 'pos' },
                })
                backend.uploadDataTexture('inst', uploadData)
            },
        }
        const readPresented = async () => ({
            data: frames ? frames(calls) : new Uint8Array([calls === 2 ? 200 : 100, 0, 0, 255]),
        })
        return { renderer, readPresented }
    }

    const badExposure = makeStudyHost({ exposure: Number.NaN })
    await assert.rejects(
        () => mod.sampleStudy(badExposure.renderer, badExposure.readPresented, 1),
        { name: 'RangeError', message: /finite settings\.exposure/ },
    )

    const nanEdit = makeStudyHost({ frames: () => [Number.NaN, 0, 0, 255] })
    await assert.rejects(
        () => mod.sampleStudy(nanEdit.renderer, nanEdit.readPresented, 1),
        { name: 'RangeError', message: /non-finite study pixel sample at index 0/ },
    )

    const trailingSparseEdit = makeStudyHost({
        frames: (c) => {
            const arr = [c === 2 ? 200 : 100, 0, 0, 255]
            if (c === 2) delete arr[3]
            return arr
        },
    })
    await assert.rejects(
        () => mod.sampleStudy(trailingSparseEdit.renderer, trailingSparseEdit.readPresented, 1),
        { name: 'RangeError', message: /missing study pixel sample at index 3/ },
    )

    const badCount = makeStudyHost({ passCountArg: -3 })
    await assert.rejects(
        () => mod.sampleStudy(badCount.renderer, badCount.readPresented, 1),
        { name: 'RangeError', message: /invalid study draw counts/ },
    )

    const overflowVerts = makeStudyHost({ passCountArg: 1e308, instanceCountArg: 10 })
    await assert.rejects(
        () => mod.sampleStudy(overflowVerts.renderer, overflowVerts.readPresented, 1),
        { name: 'RangeError', message: /vertex counter overflowed finite range/ },
    )

    const badUpload = makeStudyHost({ uploadData: null })
    await assert.rejects(
        () => mod.sampleStudy(badUpload.renderer, badUpload.readPresented, 1),
        { name: 'RangeError', message: /invalid study texture upload byteLength/ },
    )

    assert.throws(
        () => mod.compareRelief(
            { mask: [0, 1, 2], data: [1e308, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255] },
            { mask: [0, 1, 2], data: [-1e308, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255] },
            'smooth',
        ),
        { name: 'RangeError', message: /non-finite relief pixel delta at 0/ },
    )
})
