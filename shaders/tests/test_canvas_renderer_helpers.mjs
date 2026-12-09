import assert from 'node:assert/strict'
import test from 'node:test'

import {
    CanvasRenderer,
    cloneParamValue,
    getVolGeoParams,
    isStarterEffect,
    isValidIdentifier,
    needsInputTex3d,
    sanitizeEnumName,
} from '../src/renderer/canvas.js'

test('isValidIdentifier rejects null, undefined, and non-string values', () => {
    assert.equal(isValidIdentifier(null), false)
    assert.equal(isValidIdentifier(undefined), false)
    assert.equal(isValidIdentifier(123), false)
    assert.equal(isValidIdentifier({}), false)
    assert.equal(isValidIdentifier(['abc']), false)
    assert.equal(isValidIdentifier(''), false)
    assert.equal(isValidIdentifier('1abc'), false)
    assert.equal(isValidIdentifier('valid_name_1'), true)
    assert.equal(isValidIdentifier('_private'), true)
})

test('sanitizeEnumName returns null for non-string and invalid inputs', () => {
    assert.equal(sanitizeEnumName(null), null)
    assert.equal(sanitizeEnumName(undefined), null)
    assert.equal(sanitizeEnumName(42), null)
    assert.equal(sanitizeEnumName({}), null)
    assert.equal(sanitizeEnumName('   '), null)
    assert.equal(sanitizeEnumName('123'), null)
    assert.equal(sanitizeEnumName('Cell Scale'), 'CellScale')
    assert.equal(sanitizeEnumName('my-enum value!'), 'myenumValue')
})

test('cloneParamValue deep-clones nested arrays and objects without mutating caller data', () => {
    const nested = [[1, 2], [{ x: 3 }, [4, 5]]]
    const cloned = cloneParamValue(nested)
    assert.deepEqual(cloned, nested)
    assert.notEqual(cloned, nested)
    assert.notEqual(cloned[0], nested[0])
    assert.notEqual(cloned[1], nested[1])
    assert.notEqual(cloned[1][0], nested[1][0])
    assert.notEqual(cloned[1][1], nested[1][1])

    cloned[0][0] = 99
    cloned[1][0].x = 77
    cloned[1][1][0] = 88
    assert.equal(nested[0][0], 1)
    assert.equal(nested[1][0].x, 3)
    assert.equal(nested[1][1][0], 4)

    const cyclic = [1]
    cyclic.push(cyclic)
    const clonedCyclic = cloneParamValue(cyclic)
    assert.notEqual(clonedCyclic, cyclic)
    assert.equal(clonedCyclic[0], 1)
    assert.equal(clonedCyclic[1], clonedCyclic)

    assert.equal(cloneParamValue(null), null)
    assert.equal(cloneParamValue(5), 5)
    assert.equal(cloneParamValue('ok'), 'ok')
})

test('isStarterEffect guards null effects, malformed passes, and null pass entries', () => {
    assert.equal(isStarterEffect(null), false)
    assert.equal(isStarterEffect(undefined), false)
    assert.equal(isStarterEffect({}), false)
    assert.equal(isStarterEffect({ instance: null }), false)
    assert.equal(isStarterEffect({ instance: { passes: [null, { inputs: null }] } }), true)
    assert.equal(isStarterEffect({ instance: { passes: [null, { inputs: { inputTex: 'inputTex' } }] } }), false)
    assert.equal(isStarterEffect({ instance: { passes: [{ inputs: { tex: 'noiseTex' } }] } }), true)
})

test('getVolGeoParams guards null effects, non-object globals, and null global specs', () => {
    assert.deepEqual(getVolGeoParams(null), { volParam: null, geoParam: null })
    assert.deepEqual(getVolGeoParams({ instance: null }), { volParam: null, geoParam: null })
    assert.deepEqual(getVolGeoParams({ instance: { globals: null } }), { volParam: null, geoParam: null })
    assert.deepEqual(
        getVolGeoParams({ instance: { globals: { a: null, b: undefined, vol: { type: 'volume' }, geo: { type: 'geometry' } } } }),
        { volParam: 'vol', geoParam: 'geo' }
    )
})

test('needsInputTex3d guards null effects, non-array passes, and null pass entries', () => {
    assert.equal(needsInputTex3d(null), false)
    assert.equal(needsInputTex3d(undefined), false)
    assert.equal(needsInputTex3d({ instance: { passes: null } }), false)
    assert.equal(needsInputTex3d({ instance: { passes: [null, { inputs: null }] } }), false)
    assert.equal(needsInputTex3d({ instance: { passes: [null, { inputs: { vol: 'inputTex3d' } }] } }), true)
})

test('CanvasRenderer constructor normalizes null and non-object options', () => {
    const fromNull = new CanvasRenderer(null)
    assert.equal(fromNull._width, 1024)
    assert.equal(fromNull._height, 1024)
    assert.equal(fromNull.canvas, undefined)
    assert.equal(fromNull.useBundles, false)
    assert.equal(fromNull.bundlePath, '../../dist/effects')
    assert.equal(fromNull.colorOutput, 'srgb')

    const fromUndefined = new CanvasRenderer(undefined)
    assert.equal(fromUndefined._width, 1024)
    assert.equal(fromUndefined._height, 1024)
    assert.equal(fromUndefined.canvas, undefined)

    const fromPrimitive = new CanvasRenderer(42)
    assert.equal(fromPrimitive._width, 1024)
    assert.equal(fromPrimitive._height, 1024)
})

test('CanvasRenderer.dispose normalizes null and non-object options without leaking resources', async () => {
    for (const badOptions of [null, undefined, 42, 'invalid']) {
        const renderer = new CanvasRenderer({})
        const pipeDisposeCalls = []
        let sceneDisposed = false
        renderer._pipeline = {
            backend: { isContextLost: false },
            dispose(opts) { pipeDisposeCalls.push(opts) },
        }
        renderer._sceneRenderer = {
            backend: { isContextLost: false },
            dispose() { sceneDisposed = true },
        }
        const timer = setTimeout(() => {}, 60000)
        timer.unref?.()
        renderer._contextRecoveryTimer = timer

        await renderer.dispose(badOptions)

        assert.equal(renderer._isDisposed, true)
        assert.equal(renderer._pipeline, null)
        assert.equal(renderer._sceneRenderer, null)
        assert.equal(renderer._contextRecoveryTimer, null)
        assert.deepEqual(pipeDisposeCalls, [{ loseContext: false }])
        assert.equal(sceneDisposed, true)
    }

    const withLoseContext = new CanvasRenderer({})
    const loseCalls = []
    let sceneDisposed = false
    withLoseContext._pipeline = {
        backend: { isContextLost: false },
        dispose(opts) { loseCalls.push(opts) },
    }
    withLoseContext._sceneRenderer = {
        backend: { isContextLost: false },
        dispose() { sceneDisposed = true },
    }
    await withLoseContext.dispose({ loseContext: true })
    assert.deepEqual(loseCalls, [{ loseContext: true }])
    assert.equal(sceneDisposed, false)
})

test('CanvasRenderer.compile normalizes null and non-object options', async () => {
    const dsl = 'search synth\nrender(o0)'
    const seenOverrides = []

    for (const opts of [null, undefined, 42, 'invalid', { shaderOverrides: { step_0: 'override' } }]) {
        const renderer = new CanvasRenderer({})
        const fakePipeline = {
            setLoopDuration() {},
            setLoopRunning() {},
            dispose() {},
        }
        renderer._createRuntime = async (_dsl, runtimeOpts) => {
            seenOverrides.push(runtimeOpts.shaderOverrides)
            return fakePipeline
        }
        const compiled = await renderer.compile(dsl, opts)
        assert.equal(compiled, fakePipeline)
    }

    assert.deepEqual(seenOverrides, [undefined, undefined, undefined, undefined, { step_0: 'override' }])
})

test('CanvasRenderer.setLoopDuration ignores non-positive, non-finite, and non-numeric durations', async () => {
    const renderer = new CanvasRenderer({})
    const pipelineDurations = []
    const renderedTimes = []
    renderer._pipeline = {
        hasSimulation: false,
        lastPassCount: 0,
        lastTime: 0,
        setLoopDuration(d) { pipelineDurations.push(d) },
        render(t) { renderedTimes.push(t) },
    }

    for (const invalid of [0, -5, NaN, Infinity, -Infinity, '10', null, undefined]) {
        renderer.setLoopDuration(invalid)
        assert.equal(renderer._loopDuration, 10)
    }
    assert.deepEqual(pipelineDurations, [])

    const stepped = renderer.stepFrame(0)
    assert.ok(Number.isFinite(stepped))
    assert.equal(stepped, 1 / 600)
    assert.equal(renderedTimes.length, 1)
    assert.ok(Number.isFinite(renderedTimes[0]))

    let loopNormalizedTime = null
    const prevRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 1
    try {
        renderer._isRunning = true
        renderer._preflightCamera = (normalizedTime) => {
            loopNormalizedTime = normalizedTime
            return 'stop-after-check'
        }
        await renderer._renderLoop(renderer._loopStartTime + 250)
    } finally {
        renderer._isRunning = false
        globalThis.requestAnimationFrame = prevRaf
    }
    assert.ok(Number.isFinite(loopNormalizedTime))
    assert.ok(Math.abs(loopNormalizedTime - 0.025) < 1e-6)

    renderer.setLoopDuration(5)
    assert.equal(renderer._loopDuration, 5)
    assert.deepEqual(pipelineDurations, [5])
    assert.equal(renderer.stepFrame(0), 1 / 300)
})
