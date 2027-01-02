import assert from 'node:assert/strict'
import test from 'node:test'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { effectFileMap } from '../src/portable/workspace.js'
import { loadPortablePackage } from '../src/portable/package.js'
import { mergeIntoIsolatedEnumStore } from '../src/lang/enums.js'
import { isStarterOp } from '../src/lang/validator.js'

import {
    CanvasRenderer,
    cloneParamValue,
    getPrimarySurfaceParam,
    getVolGeoParams,
    is3dGenerator,
    is3dProcessor,
    isStarterEffect,
    isValidIdentifier,
    needsInputTex3d,
    sanitizeEnumName,
} from '../src/renderer/canvas.js'

test('scene staging uses a single draw list and camera without array subclass hooks', async () => {
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    const { sceneIR } = compileGraph('search synth\nscene(mesh("box")).write(o0)')
    class Draws extends Array {
        static get [Symbol.species]() { throw new Error('unexpected species lookup') }
    }
    const entries = new Draws({ ir: sceneIR }, { ir: sceneIR })
    let lists = 0, cameras = 0
    const state = await renderer._prepareSceneState({
        get sceneDraws() {
            lists++
            return entries
        },
        get camera() {
            cameras++
            return null
        }
    })
    assert.deepEqual([lists, cameras], [1, 1])
    assert.equal(state.draws.length, 2)
    assert.equal(state.draws[1].draw, entries[1])
})

test('scene staging rejects missing draw slots without consuming inherited scenes', async () => {
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    const entries = new Array(1)
    Object.setPrototypeOf(entries, Object.create(Array.prototype, { 0: { get() { throw new Error('inherited slot') } } }))
    await assert.rejects(renderer._prepareSceneState({ sceneDraws: entries }), /Missing compiled scene for draw/)
})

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

test('cloneParamValue preserves typed values and cycles without sharing mutable data', () => {
    const data = new Float32Array([3, NaN])
    const input = { data, items: [data, NaN] }
    input.self = input
    const copy = cloneParamValue(input)
    assert.notEqual(copy, input)
    assert.equal(copy.self, copy)
    assert.deepEqual(copy.data, data)
    assert.equal(copy.data, copy.items[0])
    assert.notEqual(copy.data.buffer, data.buffer)
    assert.ok(Number.isNaN(copy.items[1]))
    copy.data[0] = 9
    assert.equal(data[0], 3)
})

test('cloneParamValue keeps non-cloneable host parameters usable', () => {
    for (const value of [{ callback() {} }, { handle: Symbol('handle') }]) {
        assert.equal(cloneParamValue(value), value)
    }
})

test('3D effect predicates return false without a volume output', () => {
    assert.equal(is3dGenerator({ instance: { func: 'noise3d' } }), false)
    assert.equal(is3dProcessor({ instance: { func: 'flow3d' } }), false)
    assert.equal(is3dGenerator({ instance: { func: 'noise3d', outputTex3d: 'volume' } }), true)
    assert.equal(is3dProcessor({ instance: { func: 'flow3d', outputTex3d: 'volume' } }), true)
})

test('stepFrame rejects invalid times before simulation and rendering', () => {
    const renderer = new CanvasRenderer()
    const renders = []
    renderer._renderSingleFrame = time => renders.push(time)
    renderer._pipeline = { hasSimulation: false }
    for (const base of [-1, NaN, Infinity, '0']) assert.equal(renderer.stepFrame(base), null)
    renderer._pipeline = { hasSimulation: true, clock: { seekPending: true }, syncTime: assert.fail }
    assert.equal(renderer.stepFrame(-0.5), null)
    assert.deepEqual(renders, [])
})

test('CanvasRenderer accepts a canvas without a DOM constructor', () => {
    const canvas = Object.assign(new EventTarget(), { width: 12, height: 8 })
    const renderer = new CanvasRenderer({ canvas })
    assert.equal(renderer.canvas, canvas)
    assert.deepEqual([canvas.width, canvas.height], [12, 8])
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

test('effect classification ignores inherited pass slots and input bindings', () => {
    const inputs = { vol: 'inputTex3d' }
    for (const passes of [
        Object.setPrototypeOf(Array(1), [{ inputs }]),
        [Object.create({ inputs })],
    ]) {
        const effect = { instance: { passes } }
        assert.equal(needsInputTex3d(effect), false)
        assert.equal(isStarterEffect(effect), true)
    }
})

test('only declared surface parameters can take precedence', () => {
    const globals = Object.assign(Object.create({ tex: { type: 'surface' } }), {
        indirect: Object.create({ type: 'surface' }),
        diffuse: { type: 'surface' },
    })
    assert.equal(getPrimarySurfaceParam({ globals }), 'diffuse')
    globals.tex = { type: 'surface' }
    assert.equal(getPrimarySurfaceParam({ globals }), 'tex')
})

test('isStarterEffect guards null effects, malformed passes, and null pass entries', () => {
    assert.equal(isStarterEffect(null), false)
    assert.equal(isStarterEffect(undefined), false)
    assert.equal(isStarterEffect({}), false)
    assert.equal(isStarterEffect({ instance: null }), false)
    assert.equal(isStarterEffect({ instance: { passes: [null, { inputs: null }] } }), true)
    assert.equal(isStarterEffect({ instance: { passes: [null, { inputs: { inputTex: 'inputTex' } }] } }), false)
    for (const binding of ['inputColor', 'inputGeo', 'inputXyz', 'inputVel', 'inputRgba', 'src']) {
        assert.equal(
            isStarterEffect({ instance: { passes: [{ inputs: { source: binding } }] } }),
            false,
            `expected ${binding} input to classify effect as non-starter`
        )
    }
    assert.equal(isStarterEffect({ instance: { starter: false, passes: [{ inputs: {} }] } }), false)
    assert.equal(isStarterEffect({ instance: { starter: true, passes: [{ inputs: { source: 'inputTex' } }] } }), true)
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

function warmupRenderer(warmupPasses) {
    const renderer = new CanvasRenderer()
    const state = {}
    const pipeline = {
        backend: { warmupPasses },
        graph: { passes: [], textures: new Map() },
        getFrameState: () => state,
        dispose() {}
    }
    renderer._createRuntime = async () => pipeline
    const compile = () => renderer.compile('search synth\nrender(o0)')
    return { renderer, pipeline, state, compile }
}

test('compile waits for the accepted passes before resuming the renderer', async () => {
    let calls = 0
    const { pipeline, state, compile } = warmupRenderer(async (passes, frame) => {
        assert.equal(pipeline.isCompiling, true)
        assert.equal(passes, pipeline.graph.passes)
        assert.equal(frame, state)
        calls++
    })
    assert.equal(await compile(), pipeline)
    assert.equal(calls, 1)
    assert.equal(pipeline.isCompiling, false)
})

test('a failed optional draw cannot reject an otherwise valid compile', async t => {
    const log = t.mock.method(console, 'warn', () => {})
    const error = new Error('offscreen allocation refused')
    const { pipeline, compile } = warmupRenderer(async () => { throw error })
    assert.equal(await compile(), pipeline)
    assert.equal(pipeline.isCompiling, false)
    assert.ok(log.mock.calls.some(c => c.arguments.includes(error)))
})

for (const loss of ['paused', 'edit', 'delayed']) {
    test('context loss during warm-up cannot replay a first draw: ' + loss, async t => {
        t.mock.method(console, 'warn', () => {})
        const { renderer, pipeline } = warmupRenderer(async () => {
            if (loss === 'delayed') pipeline.backend.gl = { isContextLost: () => true }
            else renderer._onBackendLost('lost during first draw')
            throw new Error('context lost')
        })
        renderer._scheduleContextRecovery = () => {}
        renderer.start = () => assert.fail('restarted after a loss')
        const old = {}, next = {}
        const active = renderer._createCompositionStore()
        const candidate = renderer._createCompositionStore()
        renderer._compositionScopes.set(old, active)
        renderer._compositionScopes.set(next, candidate)
        if (loss === 'edit') {
            renderer._acceptedDsl = 'old program'
            renderer._commitCurrentScope(old, active)
        }
        assert.equal(await renderer.compile('search synth\nrender(o0)', { scope: next }), null)
        if (loss === 'delayed') renderer._onBackendLost('delayed event')
        assert.equal(renderer._rebuildsAfterContextLoss(), false)
        assert.equal(candidate.refCount, 0)
        if (loss === 'edit') {
            assert.equal(renderer._currentScope, old)
            assert.equal(renderer._acceptedDsl, 'old program')
            assert.equal(active.refCount, 1)
        }
    })
}

for (const action of ['dispose', 'replace']) {
    test('compile ignores a stale warm-up after ' + action, async () => {
        let resolve
        const pending = new Promise(done => { resolve = done })
        let entered = false
        const { renderer, compile } = warmupRenderer(() => {
            entered = true
            return pending
        })
        const result = compile()
        await new Promise(done => setImmediate(done))
        assert.equal(entered, true)
        const next = { isCompiling: true }
        if (action === 'dispose') renderer.dispose()
        else renderer._pipeline = next
        resolve()
        assert.equal(await result, null)
        if (action === 'dispose') assert.equal(renderer.pipeline, null)
        else {
            assert.equal(renderer.pipeline, next)
            assert.equal(next.isCompiling, true)
        }
    })
}

test('a rejected program never starts warm-up or replaces the compiler error', async () => {
    let calls = 0
    const { renderer, compile } = warmupRenderer(() => { calls++ })
    const failure = new Error('failed to link')
    renderer._createRuntime = async () => { throw failure }
    await assert.rejects(compile, e => e === failure)
    assert.equal(calls, 0)
})

test('compiling without WebGL warm-up leaves frame state untouched', async () => {
    const { pipeline, compile } = warmupRenderer(undefined)
    pipeline.backend.getName = () => 'WebGPU'
    pipeline.getFrameState = () => assert.fail('unexpected frame state read')
    assert.equal(await compile(), pipeline)
})

test('CanvasRenderer._restoreProgram restores the accepted source and scope without replacing editor text', async () => {
    for (const queued of [false, true]) {
        for (const scope of [Symbol('active scope'), null]) {
            for (const accepted of ['accepted source', null]) {
                const renderer = new CanvasRenderer()
                renderer._currentDsl = 'editor text'
                renderer._acceptedDsl = accepted
                renderer._currentScope = scope
                const calls = []
                for (const method of ['compile', '_compile']) {
                    renderer[method] = async (source, options) => {
                        calls.push({ method, source, options })
                        renderer._currentDsl = source
                    }
                }

                await renderer._restoreProgram(queued)

                assert.deepEqual(calls, [{
                    method: queued ? '_compile' : 'compile',
                    source: accepted ?? 'editor text',
                    options: scope ? { scope } : {},
                }])
                assert.equal(renderer._currentDsl, 'editor text')
            }
        }
    }
})

test('an early animation timestamp renders at the start of the loop', async t => {
    const renderer = new CanvasRenderer({})
    const raf = globalThis.requestAnimationFrame
    t.after(() => { globalThis.requestAnimationFrame = raf })
    globalThis.requestAnimationFrame = () => 1
    renderer._pipeline = {
        lastTime: 0, lastPassCount: 0,
        render(time) { this.lastTime = time },
    }
    let cameraTime
    renderer._preflightCamera = time => { cameraTime = time }
    renderer._isRunning = true
    await renderer._renderLoop(renderer._loopStartTime - 50)
    renderer._isRunning = false
    assert.equal(cameraTime, 0)
    assert.equal(renderer._pipeline.lastTime, 0)
    assert.equal(renderer.stepFrame(), 1 / 600)
})

test('external glTF buffers follow the final response URL for relative and redirected requests', async t => {
    const renderer = new CanvasRenderer({})
    renderer._pipeline = { backend: { uploadMeshData: () => ({ success: true, vertexCount: 3 }) } }
    const json = {
        buffers: [{ uri: 'shape.bin', byteLength: 36 }],
        bufferViews: [{ buffer: 0, byteLength: 36 }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }
    const data = new TextEncoder().encode(JSON.stringify(json)).buffer
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer
    const fetchBefore = globalThis.fetch
    t.after(() => { globalThis.fetch = fetchBefore })
    for (const url of ['models/mesh.gltf', 'https://example.org/start/mesh.gltf']) {
        const fetched = []
        globalThis.fetch = async request => {
            fetched.push(request)
            return request === url
                ? { ok: true, url: 'https://example.org/end/mesh.gltf', arrayBuffer: async () => data }
                : { ok: true, arrayBuffer: async () => positions }
        }
        const result = await renderer.loadGLTFFromURL(url)
        assert.deepEqual(fetched, [url, 'https://example.org/end/shape.bin'])
        assert.equal(result.success, true, result.error)
    }
})

test('mesh slots require a string before upload', () => {
    const renderer = new CanvasRenderer({})
    assert.throws(() => renderer._packCacheAndUploadMesh(['mesh0'], { indices: [0, 1, 2] }), /mesh slot/)
})

test('bundle registration skips entries without a definition object', () => {
    const renderer = new CanvasRenderer({})
    const registered = []
    renderer.registerEffectWithRuntime = effect => { registered.push(effect.name) }
    renderer.registerStarterOpForEffect = () => {}
    const effects = { missing: null, number: 2, list: [], label: 'text', valid: { func: 'valid' } }
    assert.equal(renderer.registerEffectsFromBundle({ namespace: 'user', effects }), 1)
    assert.deepEqual(registered, ['valid'])
    assert.deepEqual([...renderer._loadedEffects.keys()], ['user/valid'])
})

test('manifest starters register the declared function when the directory differs', async t => {
    const renderer = new CanvasRenderer({})
    const fetchBefore = globalThis.fetch
    t.after(() => { globalThis.fetch = fetchBefore })
    globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({ 'synth/exampleDir': { starter: true, func: 'exampleGenerator' } }),
    })
    await renderer.loadManifest()
    assert.equal(isStarterOp('exampleGenerator'), true)
    assert.equal(isStarterOp('synth.exampleGenerator'), true)
    assert.equal(isStarterOp('synth.exampleDir'), false)
})

test('catalog fetches require a locale identifier and support regional tags', async t => {
    const renderer = new CanvasRenderer({})
    const fetched = []
    const fetchBefore = globalThis.fetch
    t.after(() => { globalThis.fetch = fetchBefore })
    globalThis.fetch = async url => {
        fetched.push(url)
        return { ok: true, json: async () => ({}) }
    }
    assert.equal(await renderer.setLocale('fr/CA'), null)
    await renderer._fetchStrings('fr.CA')
    assert.deepEqual(fetched, [])
    assert.equal(await renderer.setLocale('fr-CA'), 'fr-CA')
    assert.equal(fetched.length, 2)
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

test('loadEffectShaders isolates Object.prototype keys and guards invalid effects/passes', async () => {
    const renderer = new CanvasRenderer({})
    renderer._manifest = {
        'synth/test': { glsl: {}, wgsl: {} },
        'synth/normal': { glsl: { main: 'combined' }, wgsl: { main: true } },
    }
    const fetchedUrls = []
    const prevFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
        fetchedUrls.push(String(url))
        return {
            ok: true,
            async arrayBuffer() {
                return new TextEncoder().encode('// shader').buffer
            },
            async text() {
                return '// shader'
            },
        }
    }
    try {
        // Invalid effect inputs return cleanly without throwing
        await renderer.loadEffectShaders(null)
        await renderer.loadEffectShaders(undefined)
        await renderer.loadEffectShaders({})
        await renderer.loadEffectShaders({ namespace: 'synth', name: 'test', instance: {} })
        await renderer.loadEffectShaders({ namespace: 'synth', name: 'test', instance: { passes: [null, {}] } })

        // Prototype-key program name must neither fetch inherited entries nor mutate Object.prototype.toString
        const protoEffect = {
            namespace: 'synth',
            name: 'test',
            instance: { passes: [{ program: 'toString' }, { program: 'constructor' }] },
        }
        await renderer.loadEffectShaders(protoEffect)
        assert.deepEqual(fetchedUrls, [])
        assert.deepEqual(Object.keys(Object.prototype.toString), [])
        assert.equal(Object.hasOwn(Object.prototype.toString, 'wgsl'), false)

        // Prototype-key manifest lookup must not resolve Object.prototype properties
        await renderer.loadEffectShaders({
            namespace: 'toString',
            name: 'valueOf',
            instance: { passes: [{ program: 'main' }] },
        })
        assert.deepEqual(fetchedUrls, [])

        // Normal manifest shader loading continues to work
        const normalEffect = {
            namespace: 'synth',
            name: 'normal',
            instance: { passes: [{ program: 'main' }] },
        }
        await renderer.loadEffectShaders(normalEffect)
        assert.equal(fetchedUrls.length, 2)
        assert.equal(normalEffect.instance.shaders.main.glsl, '// shader')
        assert.equal(normalEffect.instance.shaders.main.wgsl, '// shader')
    } finally {
        delete Object.prototype.toString.wgsl
        delete Object.prototype.toString.glsl
        globalThis.fetch = prevFetch
    }
})

test('setLocale uses null-prototype catalogs, isolates prototype names, and cancels stale concurrent fetches', async () => {
    const fetched = []
    let resolveEn
    let resolveFr
    const prevFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
        const s = String(url)
        fetched.push(s)
        if (s.endsWith('strings.en.json')) {
            if (resolveEn) {
                return new Promise((resolve) => {
                    const orig = resolveEn
                    resolveEn = () => {
                        resolve({ ok: true, async json() { return { 'a/b': 'English' } } })
                        orig()
                    }
                })
            }
            return { ok: true, async json() { return { 'a/b': 'English' } } }
        }
        if (s.endsWith('strings.fr.json')) {
            if (resolveFr) {
                return new Promise((resolve) => {
                    const orig = resolveFr
                    resolveFr = () => {
                        resolve({ ok: true, async json() { return { 'a/b': 'Francais' } } })
                        orig()
                    }
                })
            }
            return { ok: true, async json() { return { 'a/b': 'Francais' } } }
        }
        return { ok: false, status: 404 }
    }
    try {
        // Prototype locale name must not resolve Object.prototype.toString
        const r1 = new CanvasRenderer({})
        assert.equal(Object.getPrototypeOf(r1._strings), null)
        await r1.setLocale('toString')
        assert.equal(r1.localize('name', 'fallback'), 'fallback')
        assert.equal(r1.localize('toString', 'fallback'), 'fallback')
        assert.equal(r1.localize('a/b', 'fallback'), 'English')
        assert.ok(fetched.some((u) => u.endsWith('strings.toString.json')))

        // Concurrent setLocale('fr') cancelled by setLocale(null) must not fetch strings.null.json or commit stale catalogs
        fetched.length = 0
        const r2 = new CanvasRenderer({})
        let enGate
        resolveEn = () => {}
        const pEnReady = new Promise((r) => { enGate = r })
        const origFetch = globalThis.fetch
        let releaseEn
        globalThis.fetch = async (url) => {
            const s = String(url)
            fetched.push(s)
            if (s.endsWith('strings.en.json')) {
                enGate()
                return new Promise((resolve) => {
                    releaseEn = () => resolve({ ok: true, async json() { return { 'a/b': 'English' } } })
                })
            }
            return origFetch(url)
        }
        const pFr = r2.setLocale('fr')
        await pEnReady
        await r2.setLocale(null)
        releaseEn()
        await pFr
        assert.equal(r2.getLocale(), null)
        assert.equal(fetched.some((u) => u.includes('strings.null.json')), false)
        assert.equal(fetched.some((u) => u.includes('strings.fr.json')), false)
        assert.equal(Object.hasOwn(r2._strings, 'null'), false)
        assert.equal(Object.hasOwn(r2._strings, 'en'), false)

        // Normal locale switch works cleanly
        globalThis.fetch = origFetch
        resolveEn = null
        resolveFr = null
        const r3 = new CanvasRenderer({})
        assert.equal(await r3.setLocale('fr'), 'fr')
        assert.equal(r3.localize('a/b', 'fallback'), 'Francais')
    } finally {
        globalThis.fetch = prevFetch
    }
})

function branchWorkspace(dsl) {
    const source = data => ({ encoding: 'utf8', data })
    const definition = {
        format: 'noisemaker-portable-effect', version: 2, name: 'Probe', func: 'probe', namespace: 'user',
        externalTexture: "inputTex", globals: {}, passes: { main: { type: 'render', program: 'probe', inputs: {}, outputs: { color: 'outputTex' } } }
    }
    const files = {
        'definition.json': source(JSON.stringify(definition)),
        'glsl/probe.glsl': source('void main() {}'),
        'wgsl/probe.wgsl': source('@fragment fn main() {}')
    }
    return {
        format: 'noisefactor-workspace', version: 2, id: 'probe', revision: 0,
        engine: { noisemaker: '2.0.0' }, effects: [{ id: 'probe', files }], assets: {},
        composition: { dsl: 'search user\n' + dsl + '\nrender(o0)', effectIds: ['probe'] }
    }
}

test('renderer rejects a supplied v2 definition that differs from its package files', async () => {
    const renderer = new CanvasRenderer()
    const workspace = branchWorkspace('probe().write(o0)')
    const files = effectFileMap(workspace.effects[0])
    const { definition, shaders } = loadPortablePackage(files)
    const store = renderer._createCompositionStore()
    await assert.rejects(renderer._validateAndRegisterEffect(
        { ...definition, name: 'Changed', shaders }, { files }, store, { instantiate: false }
    ), error => error.diagnostics?.[0]?.code === 'definition-mismatch')
    assert.equal(store.effects.size, 0)
})

test('string choices retain their string type on the original and sanitized keys', () => {
    const renderer = new CanvasRenderer()
    const result = renderer.registerEffectWithRuntime({
        namespace: 'user', name: 'stringChoiceProbe',
        instance: { func: 'stringChoiceProbe', globals: {
            mode: { type: 'string', default: 'a', choices: { 'Mode A': 'a' } }
        } }
    })
    const entries = Object.values(result.user.stringChoiceProbe.mode)
    assert.equal(entries.length, 2)
    for (const entry of entries) assert.deepEqual(entry, { type: 'String', value: 'a' })
})

test('uniform conversion parses vec2 and fills sparse vectors and invalid colors', () => {
    const renderer = new CanvasRenderer()
    assert.deepEqual(renderer.convertParameterForUniform(['1.5', '2'], { type: 'vec2' }), [1.5, 2])
    const sparse = ['1', '2', '3']
    delete sparse[1]
    for (const type of ['vec3', 'color']) {
        assert.deepEqual(renderer.convertParameterForUniform(sparse, { type }), [1, 0, 3])
    }
    assert.deepEqual(renderer.convertParameterForUniform('invalid', { type: 'color', default: '#f00' }), [1, 0, 0])
})

test('composition validation and registration accept backend and shader language names', async () => {
    const renderer = new CanvasRenderer()
    const workspace = branchWorkspace('probe().write(o0)')
    for (const backend of ['glsl', 'wgsl', 'webgl2', 'webgpu']) {
        const options = { engineVersion: '2.0.0', backend }
        assert.deepEqual(await renderer.validateComposition(workspace, options), [], backend)
        const handle = await renderer.registerComposition(workspace, options)
        assert.deepEqual(handle.functions, ['probe'])
        handle.dispose()
    }
    const invalid = { engineVersion: '2.0.0', backend: 'other' }
    assert.equal((await renderer.validateComposition(workspace, invalid))[0].code, 'unsupported-backend')
    await assert.rejects(renderer.registerComposition(workspace, invalid), error => error.diagnostics[0].code === 'unsupported-backend')
})

test('composition checks declared dependencies and media in conditional and maybe steps', async () => {
    const renderer = new CanvasRenderer()
    const options = { engineVersion: '2.0.0' }
    for (const arm of ['if (true)', 'if (false) {} elif (true)', 'if (false) {} else', 'maybe(1)']) {
        const workspace = branchWorkspace(arm + ' { probe(_id: "hero").write(o0) }')
        workspace.assets['image.png'] = { encoding: 'binary', data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) }
        workspace.composition.media = [{ id: 'hero', asset: 'image.png' }]
        assert.deepEqual(await renderer.validateComposition(workspace, options), [], arm)
        workspace.composition.effectIds = []
        const errors = await renderer.validateComposition(workspace, options)
        assert.deepEqual(errors.map(error => error.code), ['undeclared-dependency'], arm)
    }
})

test('CanvasRenderer resolves active composition choices without masking other enum entries', () => {
    const renderer = new CanvasRenderer()
    renderer._enums = { user: { other: 3 }, standard: { value: 1 } }
    const scope = {}
    const store = renderer._createCompositionStore()
    mergeIntoIsolatedEnumStore(store.enumStore, { user: { scoped: { pick: { value: 4 } } } })
    renderer._compositionScopes.set(scope, store)
    renderer._commitCurrentScope(scope, store)
    assert.equal(renderer.resolveEnumValue('user.scoped.pick'), 4)
    assert.equal(renderer.resolveEnumValue('user.other'), 3)
    assert.equal(renderer.resolveEnumValue('standard'), 1)
    renderer._commitCurrentScope(null, null)
    assert.equal(renderer.resolveEnumValue('user.scoped.pick'), null)
})

test('CanvasRenderer replays MIDI and audio state on a replacement 2D runtime', async () => {
    const renderer = new CanvasRenderer()
    renderer._createRuntime = async () => ({
        setMidiState(state) { this.midi = state },
        setAudioState(state) { this.audio = state },
        async compilePrograms() {},
        restorePrograms() {},
        dispose() {},
        backend: { programs: new Map(), textures: new Map(), releaseProgram() {} },
        graph: { passes: [], textures: new Map(), mediaSteps: [] },
    })
    const dsl = 'search synth\nread(o0).write(o0)\nrender(o0)'
    await renderer.compile(dsl)
    const first = renderer._pipeline
    renderer.setMidiState({})
    renderer.setAudioState({})
    await renderer.compile(dsl)
    assert.notEqual(renderer._pipeline, first)
    assert.equal(renderer._pipeline.midi, first.midi)
    assert.equal(renderer._pipeline.audio, first.audio)
    await renderer.dispose()
})

test('CanvasRenderer replaces detached canvases on backend switch and attached ones on reset', async () => {
    const renderer = new CanvasRenderer({ preferWebGPU: true })
    renderer._setupCanvasObserver = () => {}
    renderer._setupContextLossHandlers = () => {}
    const original = { width: 10, height: 20, cloneNode() { return { ...this } } }
    renderer._canvas = original
    await renderer.switchBackend('glsl')
    assert.notEqual(renderer.canvas, original)
    const current = renderer.canvas
    const swaps = []
    current.parentNode = { replaceChild: (next, old) => swaps.push([next, old]) }
    await renderer.dispose({ resetCanvas: true })
    assert.notEqual(renderer.canvas, current)
    assert.deepEqual(swaps, [[renderer.canvas, current]])
})

function installTestCanvas(t) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'HTMLCanvasElement')
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'HTMLCanvasElement', previous)
        else delete globalThis.HTMLCanvasElement
    })
    class Canvas extends EventTarget {
        get width() { return this.w ?? 16 }
        set width(value) { this.w = value }
        get height() { return this.h ?? 16 }
        set height(value) { this.h = value }
        cloneNode() { return new Canvas() }
    }
    globalThis.HTMLCanvasElement = Canvas
    return Canvas
}

test('a refused canvas swap preserves context recovery on the original canvas', async t => {
    const Canvas = installTestCanvas(t)
    const canvas = new Canvas()
    const renderer = new CanvasRenderer({ canvas, width: 16, height: 16 })
    renderer._onBackendLost = () => {}
    canvas.parentNode = { replaceChild() { throw new Error('swap refused') } }
    try {
        assert.throws(() => renderer.resetCanvas(), /swap refused/)
        assert.equal(renderer.canvas, canvas)
        const event = new Event('webglcontextlost', { cancelable: true })
        canvas.dispatchEvent(event)
        assert.equal(event.defaultPrevented, true)
    } finally {
        canvas.parentNode = null
        await renderer.dispose()
    }
})

test('CanvasRenderer compiles at the replacement canvas size after a backend switch', async t => {
    const Canvas = installTestCanvas(t)
    const renderer = new CanvasRenderer({ canvas: new Canvas(), width: 16, height: 16, preferWebGPU: false })
    await renderer.switchBackend('wgsl')
    renderer.canvas.width = 384
    renderer.canvas.height = 256
    await Promise.resolve()
    assert.deepEqual([renderer._width, renderer._height], [16, 16])
    let size
    renderer._createRuntime = async (_dsl, { width, height }) => {
        size = [width, height]
        return { setLoopDuration() {}, setLoopRunning() {}, dispose() {} }
    }
    await renderer.compile('search synth\nrender(o0)')
    assert.deepEqual(size, [384, 256])

    await renderer.switchBackend('glsl')
    renderer.canvas.width = 512
    renderer.resize(128, 64)
    await renderer.compile('search synth\nrender(o0)')
    assert.deepEqual(size, [128, 64], 'a later explicit resize takes precedence')
    await renderer.dispose()
})

test('CanvasRenderer only processes queued dimension changes from its current live canvas', async t => {
    const Canvas = installTestCanvas(t)
    const renderer = new CanvasRenderer({ width: 16, height: 16 })
    const original = new Canvas()
    renderer._canvas = original
    renderer._setupCanvasObserver()
    const calls = []
    renderer.resize = (w, h) => calls.push([w, h])
    original.width = 20
    original.height = 18
    await Promise.resolve()
    assert.deepEqual(calls, [[20, 18]])

    original.width = 22
    renderer._canvas = new Canvas()
    renderer._setupCanvasObserver()
    await Promise.resolve()
    renderer._canvas.height = 20
    await renderer.dispose()
    renderer._canvas.width = 24
    await Promise.resolve()
    assert.deepEqual(calls, [[20, 18]])
})

test('CanvasRenderer ignores pending dimension changes after disposal', async () => {
    const renderer = new CanvasRenderer({ width: 16, height: 16 })
    renderer._canvas = { width: 24, height: 32 }
    await renderer.dispose()
    renderer._onCanvasDimensionsChanged()
    assert.deepEqual([renderer._width, renderer._height], [16, 16])
})

test('CanvasRenderer ignores empty drawing buffers until both observed dimensions recover', () => {
    const renderer = new CanvasRenderer({ width: 512, height: 256 })
    const calls = []
    renderer._pipeline = { resize: (w, h) => calls.push([w, h]) }
    for (const [width, height] of [[0, 256], [0, 0], [640, 0]]) {
        renderer._canvas = { width, height }
        renderer._onCanvasDimensionsChanged()
        assert.deepEqual([renderer._width, renderer._height], [512, 256])
    }
    assert.deepEqual(calls, [])

    renderer._canvas.height = 480
    renderer._onCanvasDimensionsChanged()
    renderer._onCanvasDimensionsChanged()
    assert.deepEqual(calls, [[640, 480]])
    assert.deepEqual([renderer._width, renderer._height], [640, 480])
})

test('CanvasRenderer.resize validates positive integer dimensions and preserves prior state on failure', () => {
    const renderer = new CanvasRenderer({ width: 512, height: 512 })
    const sceneCalls = []
    const pipeCalls = []
    renderer._sceneRenderer = {
        resize(w, h) {
            sceneCalls.push([w, h])
            if (w === 128) throw new Error('scene resize failed')
        },
    }
    renderer._pipeline = {
        resize(w, h) {
            pipeCalls.push([w, h])
            if (w === 256) throw new Error('pipeline resize failed')
        },
    }

    for (const [w, h] of [[0, 0], [0, 512], [512, 0], [-10, 512], [NaN, 512], [512, Infinity], [12.5, 512], ['512', 512], [Number.MAX_SAFE_INTEGER + 1, 512], [512, Number.MAX_SAFE_INTEGER + 1]]) {
        assert.throws(() => renderer.resize(w, h), RangeError)
        assert.equal(renderer._width, 512)
        assert.equal(renderer._height, 512)
    }
    assert.deepEqual(sceneCalls, [])
    assert.deepEqual(pipeCalls, [])

    assert.throws(() => renderer.resize(128, 128), /scene resize failed/)
    assert.equal(renderer._width, 512)
    assert.equal(renderer._height, 512)

    assert.throws(() => renderer.resize(256, 256), /pipeline resize failed/)
    assert.equal(renderer._width, 512)
    assert.equal(renderer._height, 512)
    assert.deepEqual(sceneCalls.at(-1), [512, 512])

    renderer.resize(640, 480)
    assert.equal(renderer._width, 640)
    assert.equal(renderer._height, 480)
    assert.deepEqual(sceneCalls.at(-1), [640, 480])
    assert.deepEqual(pipeCalls.at(-1), [640, 480])
})

test('loadManifest rejects non-object JSON without clobbering manifest, handles non-Error rejections, and skips null entries', async () => {
    const prevFetch = globalThis.fetch
    try {
        const renderer = new CanvasRenderer({})
        const existing = Object.assign(Object.create(null), { 'synth/keep': { starter: true } })
        renderer._manifest = existing

        for (const badPayload of [null, 42, 'bad', []]) {
            globalThis.fetch = async () => ({ ok: true, async json() { return badPayload } })
            await assert.rejects(() => renderer.loadManifest(), /expected JSON object/)
            assert.equal(renderer._manifest, existing)
        }

        // Non-Error rejections construct clean diagnostic errors
        globalThis.fetch = async () => { throw null }
        await assert.rejects(() => renderer.loadManifest(), /Could not load shader manifest.*null/)

        globalThis.fetch = async () => ({ ok: true, async json() { throw 'corrupt' } })
        await assert.rejects(() => renderer.loadManifest(), /Could not read shader manifest.*corrupt/)

        // Null and non-object entries are skipped cleanly while valid entries load
        globalThis.fetch = async () => ({
            ok: true,
            async json() {
                return {
                    'synth/nullEntry': null,
                    'synth/badEntry': 'nope',
                    'synth/good': { starter: true, description: 'ok' },
                }
            },
        })
        const manifest = await renderer.loadManifest()
        assert.equal(Object.getPrototypeOf(manifest), Object.prototype)
        assert.equal(Object.hasOwn(manifest, 'synth/nullEntry'), false)
        assert.equal(Object.hasOwn(manifest, 'synth/badEntry'), false)
        assert.equal(manifest['synth/good'].description, 'ok')
    } finally {
        globalThis.fetch = prevFetch
    }
})

test('resolveEnumValue isolates Object.prototype properties and resolves valid own enum paths', () => {
    const r = new CanvasRenderer({})
    r._enums = {
        color: {
            mono: { type: 'Number', value: 0 },
            flag: true,
            num: 3,
            plain: {}
        }
    }

    assert.equal(r.resolveEnumValue('toString.length'), null)
    assert.equal(r.resolveEnumValue('constructor.length'), null)
    assert.equal(r.resolveEnumValue('color.toString.length'), null)
    assert.equal(r.resolveEnumValue('color.plain.toString'), null)
    assert.equal(r.resolveEnumValue(''), null)
    assert.equal(r.resolveEnumValue('...'), null)
    assert.equal(r.resolveEnumValue('color.mono'), 0)
    assert.equal(r.resolveEnumValue('color.flag'), true)
    assert.equal(r.resolveEnumValue('color.num'), 3)
    assert.equal(r.resolveEnumValue(7), 7)
    assert.equal(r.resolveEnumValue(false), false)
    assert.equal(r.resolveEnumValue(null), null)
})

test('localize, setLocale, and getEffectDescription isolate Object.prototype properties', async () => {
    const r = new CanvasRenderer({})
    r._locale = 'en'
    r._strings = { en: { 'synth/noise#desc': 'Localized noise' } }
    r._manifest = {
        'synth/noise': { description: 'Manifest noise' },
        'synth/solid': { description: 'Manifest solid' }
    }

    assert.equal(r.localize('toString', 'fallback'), 'fallback')
    assert.equal(r.localize('constructor', 'fallback'), 'fallback')
    assert.equal(r.localize('synth/noise#desc', 'fallback'), 'Localized noise')
    assert.equal(r.getEffectDescription('toString'), null)
    assert.equal(r.getEffectDescription('synth/noise'), 'Localized noise')
    assert.equal(r.getEffectDescription('synth/solid'), 'Manifest solid')

    // Prototype locale name must not hit Object.prototype on this._strings
    const fetched = []
    r._fetchStrings = async (locale) => {
        fetched.push(locale)
        return {}
    }
    r._strings = {}
    await r.setLocale('toString')
    assert.deepEqual(fetched, ['en', 'toString'])
    assert.equal(r.localize('toString', 'fallback'), 'fallback')
})

test('registerEffectWithRuntime uses null-prototype maps for choices and guards null effect', () => {
    const r = new CanvasRenderer({})
    assert.equal(r.registerEffectWithRuntime(null), null)
    assert.equal(r.registerEffectWithRuntime({}), null)
    assert.equal(r.registerEffectWithRuntime({ instance: null }), null)

    const choices = r.registerEffectWithRuntime({
        namespace: 'toString',
        name: 'valueOf',
        instance: {
            func: 'valueOf',
            globals: {
                mode: {
                    type: 'int',
                    default: 0,
                    choices: {
                        'First Mode': 0,
                        'Second:': 1,
                        alpha: 2
                    }
                }
            }
        }
    })

    assert.equal(Object.getPrototypeOf(choices), null)
    assert.equal(Object.getPrototypeOf(choices.toString), null)
    assert.equal(Object.getPrototypeOf(choices.toString.valueOf), null)
    assert.equal(Object.getPrototypeOf(choices.toString.valueOf.mode), null)
    assert.deepEqual(choices.toString.valueOf.mode['First Mode'], { type: 'Number', value: 0 })
    assert.deepEqual(choices.toString.valueOf.mode.FirstMode, { type: 'Number', value: 0 })
    assert.equal(Object.hasOwn(choices.toString.valueOf.mode, 'Second:'), false)
    assert.deepEqual(choices.toString.valueOf.mode.alpha, { type: 'Number', value: 2 })
})

test('manifest, loader, portable, starter, bundle, and scene cubemap APIs handle null inputs cleanly', async () => {
    const r = new CanvasRenderer({})
    r._manifest = {
        'synth/visible': { hidden: false },
        'synth/secret': { hidden: true }
    }

    assert.deepEqual(r.getEffectsFromManifest('synth', null), ['visible'])
    assert.deepEqual(r.getEffectsFromManifest('synth', { includeHidden: true }), ['secret', 'visible'])

    r.registerStarterOpForEffect(null)
    r.registerStarterOpForEffect({ instance: null })

    await assert.rejects(
        () => r.registerPortableEffect({}, null),
        (err) => !(err instanceof TypeError) && /Portable effect: func must be a DSL identifier/.test(err.message)
    )

    const loadedNull = await r.loadEffects(null)
    assert.deepEqual([...loadedNull], [])
    assert.deepEqual(loadedNull.failed, [])

    assert.equal(r.registerEffectsFromBundles(null), 0)
    assert.equal(r.registerEffectsFromBundles(undefined), 0)
    assert.equal(r.registerEffectsFromBundles('not-bundles'), 0)

    // _runSceneCubemapExport(null) and renderCubemap(null) normalize null config
    let receivedConfig = null
    let resizedDims = []
    let beginCalled = 0
    let endCalled = 0
    r._isScene = true
    const phases = []
    r._sceneTree = { updateWorldMatrices() { phases.push(this.signalPhase) } }
    r._sceneRenderer = {
        checkCubemapBudget() {},
        resize(w, h) { resizedDims.push([w, h]) },
        beginCubemapExport() { beginCalled++ },
        endCubemapExport() { endCalled++ },
        renderCubemapFace() {}
    }
    r._advanceSceneState = () => {}
    r._preflightCamera = () => null
    r._pipeline = {
        width: 16,
        height: 16,
        async renderCubemap(cfg) {
            receivedConfig = cfg
            return [{ width: 512, height: 512, data: new Uint8Array(4) }]
        }
    }

    const faces = await r.renderCubemap(null)
    assert.equal(faces.length, 1)
    assert.equal(typeof receivedConfig.onFace, 'function')
    assert.equal(beginCalled, 1)
    assert.equal(endCalled, 1)
    assert.deepEqual(resizedDims, [[512, 512], [16, 16]])
    assert.deepEqual(phases, [0], 'the scene takes the values of the export once')
})

test('a cubemap export over the vertex budget is refused before the scene, the camera or a size changes', async () => {
    const r = new CanvasRenderer({})
    const seen = []
    const refuse = what => () => { throw new Error(`${what} must not change`) }
    r._isScene = true
    r._sceneTree = { signalPhase: 0.1, updateWorldMatrices() { seen.push(this.signalPhase) } }
    r._clock = { tick: refuse('the clock') }
    r._pipeline = { width: 16, height: 16, renderCubemap: refuse('a face') }
    r._preflightCamera = refuse('the camera')
    r._sceneRenderer = {
        resize: refuse('the size'),
        beginCubemapExport: refuse('the probe'),
        checkCubemapBudget(tree) {
            assert.equal(tree, r._sceneTree)
            seen.push('counted')
            throw new Error('over the budget')
        }
    }
    await assert.rejects(r.renderCubemap({ time: 0.75 }), /over the budget/)
    // Counted as it is at the export's time, and given back.
    assert.deepEqual([seen, r._sceneTree.signalPhase], [[0.75, 'counted', 0.1], 0.1])
    await assert.rejects(r.renderCubemap({ time: 0.75 }), /over the budget/, 'the refusal leaves no export in flight')
})

test('catalog loads bound concurrency and keep results, failures and callbacks in request order', async t => {
    const renderer = new CanvasRenderer({})
    const ids = Array.from({ length: 120 }, (_, i) => 'vj/item' + i)
    const cached = ids[5]
    renderer._loadedEffects.set(cached, cached)
    ids.push(ids[0], ids[1])
    const failures = new Set([ids[0], ids[9]])
    const calls = []
    const progress = []
    const options = { onProgress() {} }
    let active = 0, peak = 0
    t.mock.method(console, 'error', () => {})
    renderer._onLoadingStart = batch => progress.push(batch)
    renderer._onLoadingEnd = () => progress.push('end')
    renderer.loadEffect = async (id, opts) => {
        assert.equal(opts, options)
        calls.push(id)
        peak = Math.max(peak, ++active)
        if (id === ids[0]) await new Promise(resolve => setImmediate(resolve))
        else await Promise.resolve()
        active--
        if (failures.has(id)) throw new Error(id)
        renderer._loadedEffects.set(id, id)
        return id
    }
    const results = await renderer.loadEffects(ids, options)
    assert.ok(peak > 1 && peak <= 32, 'concurrent loads: ' + peak)
    assert.deepEqual(calls, [...new Set(ids.filter(id => id !== cached))])
    assert.deepEqual([...results], ids.filter(id => !failures.has(id)))
    assert.deepEqual(results.failed.map(({ effectId, error }) => [effectId, error.message]),
        ids.filter(id => failures.has(id)).map(id => [id, id]))
    assert.deepEqual(progress, [ids.filter(id => id !== cached), 'end'])
})

test('CanvasRenderer guards Symbol/null-prototype inputs, malformed options/bundles, and uniform specs (GAP-660)', async () => {
    const renderer = new CanvasRenderer({ width: 64, height: 64 })
    const nullProto = Object.create(null)

    assert.throws(() => renderer.resize(Symbol('w'), 64), RangeError)
    assert.throws(() => renderer.resize(nullProto, 64), RangeError)
    assert.throws(() => renderer.resize(64, Symbol('h')), RangeError)

    renderer._pipeline = {
        graph: {
            elementKeys: { a: null, b: { state: { s: 'k_s' } } },
            stepStateKeys: { 0: null, 1: { state: { t: 'k_t' } } },
            passes: [{ stepIndex: 0, effectFunc: 'f', effectKey: 'synth/f', uniforms: { u: 1 } }],
        },
        markEdit() {},
    }
    assert.equal(renderer.keyOf(nullProto, 's'), null)
    assert.equal(renderer.keyOf(Symbol('id'), 's'), null)
    assert.equal(renderer.keyOf('a', 's'), null)
    assert.equal(renderer.keyOf('b', nullProto), null)
    assert.equal(renderer.keyOf('b', 's'), 'k_s')
    assert.equal(renderer.stateKeysOf(nullProto), null)
    assert.equal(renderer.stateKeysOf(Symbol('idx')), null)
    assert.equal(renderer.stateKeysOf(0), null)
    assert.deepEqual(renderer.stateKeysOf(1), { t: 'k_t' })

    renderer._manifest = { 'synth/noise': { description: 'Noise' } }
    renderer._locale = 'en'
    renderer._strings = { en: { 'synth/noise#desc': 'Localized noise' } }
    assert.deepEqual(renderer.getEffectsFromManifest(Symbol('ns')), [])
    assert.deepEqual(renderer.getEffectsFromManifest(nullProto), [])
    assert.equal(renderer.getEffectDescription(Symbol('id')), null)
    assert.equal(renderer.getEffectDescription(nullProto), null)
    assert.equal(renderer.localize(Symbol('id'), 'fb'), 'fb')
    assert.equal(renderer.localize(nullProto, 'fb'), 'fb')

    await assert.rejects(() => renderer.loadEffect(null), /Invalid effect ID: null/)
    await assert.rejects(() => renderer.loadEffect(Symbol('x')), /Invalid effect ID: Symbol\(x\)/)
    await assert.rejects(() => renderer.loadEffect(nullProto), /Invalid effect ID:/)
    renderer.loadEffectDefinition = async (ns, name) => ({ namespace: ns, name, instance: { func: name, passes: [], globals: {} } })
    renderer.loadEffectShaders = async () => {}
    const loaded = await renderer.loadEffect('synth/nullOptsProbe', null)
    assert.equal(loaded.name, 'nullOptsProbe')
    const loadedBadProg = await renderer.loadEffect('synth/badProgressProbe', { onProgress: true })
    assert.equal(loadedBadProg.name, 'badProgressProbe')

    const prevFetch = globalThis.fetch
    try {
        globalThis.fetch = async () => { throw Symbol('net') }
        await assert.rejects(() => renderer.loadManifest(), /Could not load shader manifest.*Symbol\(net\)/)
        const badErr = new Error('hidden')
        Object.defineProperty(badErr, 'message', { get() { throw new Error('getter boom') } })
        globalThis.fetch = async () => ({ ok: true, async json() { throw badErr } })
        await assert.rejects(() => renderer.loadManifest(), /Could not read shader manifest/)
    } finally {
        globalThis.fetch = prevFetch
    }

    assert.equal(renderer.registerEffectsFromBundle({ namespace: Symbol('ns'), effects: { a: {} } }), 0)
    assert.equal(renderer.registerEffectsFromBundle({ namespace: nullProto, effects: { a: {} } }), 0)
    assert.equal(renderer.registerEffectsFromBundle({ namespace: 'synth', effects: 'not-object' }), 0)
    assert.equal(renderer.registerEffectsFromBundle({ namespace: 'synth', effects: [] }), 0)

    assert.equal(renderer.convertParameterForUniform('x', { enum: Symbol('e') }), 'x')
    assert.equal(renderer.convertParameterForUniform('x', { enumPath: nullProto }), 'x')

    renderer.buildUniformBindings({ instance: { func: 'f', passes: 123, globals: { a: null, u: { type: 'float', uniform: nullProto } } } })
    renderer._uniformBindings = new Map([['a', [{ passIndex: 0, uniformName: 'u' }]]])
    renderer.applyParameterValues({ instance: { func: 'f', globals: { a: null } } }, { a: 2 })
    renderer._pipeline.graph.effectRegistry = new Map([['synth/f', { globals: { bad: null, u: { type: 'float', uniform: nullProto } } }]])
    renderer.applyStepParameterValues({ step_0: { bad: 1, u: 3.5 } })
    assert.equal(renderer._pipeline.graph.passes[0].uniforms.u, 3.5)
})

test('registerEffectWithRuntime skips null choice entries matching shaders-pragma and effect-validator (GAP-729)', () => {
    const renderer = Object.create(CanvasRenderer.prototype)
    const registered = renderer.registerEffectWithRuntime({
        namespace: 'user',
        name: 'gap729NullChoices',
        instance: {
            func: 'gap729NullChoices',
            globals: {
                mode: {
                    type: 'int',
                    default: 0,
                    choices: { 'Section:': null, divider: null, 'alt divider': null, alpha: 0, beta: 1 },
                },
            },
        },
    })
    const modeChoices = registered.user.gap729NullChoices.mode
    assert.deepEqual(Object.keys(modeChoices), ['alpha', 'beta'])
    assert.deepEqual(modeChoices.alpha, { type: 'Number', value: 0 })
    assert.deepEqual(modeChoices.beta, { type: 'Number', value: 1 })
})

test('registerEffectsFromBundle catches rejected enum merge promises instead of leaking unhandledRejection (GAP-742)', async () => {
    const renderer = Object.create(CanvasRenderer.prototype)
    renderer._loadedEffects = new Map()
    renderer._pendingEnumMerges = [{
        synth: {
            get gap742Boom() {
                throw new Error('enum merge getter boom')
            },
        },
    }]
    renderer.registerEffectWithRuntime = () => null
    renderer.registerStarterOpForEffect = () => {}

    const unhandled = []
    const onUnhandled = (reason) => unhandled.push(reason)
    const warnings = []
    const origWarn = console.warn
    process.on('unhandledRejection', onUnhandled)
    console.warn = (...args) => warnings.push(args.join(' '))
    try {
        assert.equal(renderer.registerEffectsFromBundle({
            namespace: 'synth',
            effects: { gap742Probe: {} },
        }), 1)
        await new Promise(resolve => setImmediate(resolve))
    } finally {
        process.off('unhandledRejection', onUnhandled)
        console.warn = origWarn
    }
    assert.equal(unhandled.length, 0)
    assert.ok(warnings.some(msg => msg.includes('[registerEffectsFromBundle]') && msg.includes('enum merge getter boom')))
})

test('parameter bindings follow the effect when successive effects share a parameter', () => {
    const renderer = new CanvasRenderer()
    const effect = func => ({ instance: { func, globals: { gain: { type: 'float' } } } })
    const passes = ['first', 'second'].map(effectFunc => ({ effectFunc, uniforms: { gain: 0 } }))
    renderer._pipeline = { graph: { passes } }
    renderer.applyParameterValues(effect('first'), { gain: 2 })
    renderer.applyParameterValues(effect('second'), { gain: 3 })
    assert.deepEqual(passes.map(pass => pass.uniforms.gain), [2, 3])
})

test('step replay preserves an inherited volume size when its control has no default', () => {
    const renderer = new CanvasRenderer()
    const effect = { globals: { volumeSize: { type: 'int' }, amount: { type: 'float' } } }
    const pass = {
        effectKey: 'user.volumeColor3d', stepIndex: 1, inheritsVolumeSize: true,
        uniforms: { volumeSize: 16, amount: 0.75 }
    }
    renderer._pipeline = { graph: { passes: [pass], effectRegistry: new Map([[pass.effectKey, effect]]) } }
    renderer.applyStepParameterValues({ step_1: { volumeSize: undefined, amount: 0 } })
    assert.deepEqual(pass.uniforms, { volumeSize: 16, amount: 0 })
    assert.throws(() => renderer.applyStepParameterValues({ step_1: { volumeSize: NaN } }), RangeError)
})

test('uniform aliases respect inherited sizes and scene volume constraints on both edit paths', () => {
    for (const [name, inherited] of [['stateSize', true], ['volumeSize', true], ['volumeSize', false]]) {
        const renderer = new CanvasRenderer()
        const effect = {
            func: 'probe', globals: { [name]: { type: 'int' } },
            passes: [{ uniforms: { alias: name } }]
        }
        const pass = {
            effectKey: 'probe', stepIndex: 0,
            inheritsStateSize: inherited, inheritsVolumeSize: inherited,
            uniforms: { alias: 8 }, uniformAliases: { alias: name }
        }
        renderer._pipeline = {
            graph: { passes: [pass], effectRegistry: new Map([['probe', effect]]) },
            applySceneVolumeAtlasConstraint: () => 8
        }
        renderer.applyParameterValues({ instance: effect }, { [name]: 16 })
        assert.equal(pass.uniforms.alias, 8, name)
        renderer.applyStepParameterValues({ step_0: { [name]: 32 } })
        assert.equal(pass.uniforms.alias, 8, name)
    }
})

test('applyParameterValues does not skip prototype-inherited _varRef, type, or _ast (GAP-756)', () => {
    const makeHarness = () => {
        const pass = { uniforms: {} }
        const renderer = Object.create(CanvasRenderer.prototype)
        renderer._pipeline = { graph: { passes: [pass] }, markEdit: () => {} }
        renderer._uniformBindings = new Map([['gain', [{ passIndex: 0, uniformName: 'gain' }]]])
        renderer._isEffectPass = () => true
        renderer._sceneVolumeSizeRefused = () => false
        renderer.convertParameterForUniform = (v) => v
        return { renderer, pass }
    }
    const effect = { instance: { globals: { gain: { type: 'float', default: 1 } } } }

    for (const val of [
        Object.create({ _varRef: 'x' }),
        Object.create({ type: 'Oscillator' }),
        Object.create({ type: 'Midi' }),
        Object.create({ type: 'Audio' }),
        Object.create({ _ast: { type: 'Oscillator' } }),
        [Object.create({ _varRef: 'x' })],
        [Object.create({ type: 'Oscillator' })],
    ]) {
        const { renderer, pass } = makeHarness()
        renderer.applyParameterValues(effect, { gain: val })
        assert.equal(Object.hasOwn(pass.uniforms, 'gain'), true, 'inherited automation props must not skip update')
    }

    for (const val of [
        { _varRef: 'x' },
        { type: 'Oscillator' },
        { type: 'Midi' },
        { type: 'Audio' },
        { _ast: { type: 'Oscillator' } },
        [{ _varRef: 'x' }],
    ]) {
        const { renderer, pass } = makeHarness()
        renderer.applyParameterValues(effect, { gain: val })
        assert.equal(Object.hasOwn(pass.uniforms, 'gain'), false, 'own automation props must still skip update')
    }
})

test('GAP-799: CanvasRenderer constructor and _compileSource require own option properties', async () => {
    const inheritedCb = () => {}
    const proto = {
        canvas: { tagName: 'CANVAS', addEventListener() {}, removeEventListener() {} },
        canvasContainer: { tagName: 'DIV' },
        width: 320,
        height: 240,
        basePath: '/evil',
        preferWebGPU: true,
        colorOutput: 'display-p3',
        toneMapping: 'extended',
        softwareRendering: 'on',
        useBundles: true,
        bundlePath: '/evil-bundles',
        legacyShadersOrigin: 'https://evil.example',
        legacyShadersProvider: () => null,
        onFrame: inheritedCb,
        onFPS: inheritedCb,
        onError: inheritedCb,
        onLoadingStart: inheritedCb,
        onLoadingProgress: inheritedCb,
        onLoadingEnd: inheritedCb,
        onContextLost: inheritedCb,
        onContextRestored: inheritedCb,
    }
    const inherited = Object.create(proto)
    const prevHTMLCanvasElement = globalThis.HTMLCanvasElement
    if (!prevHTMLCanvasElement) globalThis.HTMLCanvasElement = class {}
    let r
    try {
        r = new CanvasRenderer(inherited)
    } finally {
        if (!prevHTMLCanvasElement) delete globalThis.HTMLCanvasElement
    }
    assert.equal(r._canvas, undefined)
    assert.equal(r._canvasContainer, null)
    assert.equal(r._width, 1024)
    assert.equal(r._height, 1024)
    assert.equal(r._basePath, '../../shaders')
    assert.equal(r._preferWebGPU, false)
    assert.equal(r._requestedColorOutput, 'srgb')
    assert.equal(r._requestedToneMapping, 'standard')
    assert.equal(r._softwareRendering.mode, 'off')
    assert.equal(r._useBundles, false)
    assert.equal(r._bundlePath, '../../dist/effects')
    assert.equal(r._legacyShadersOrigin, null)
    assert.equal(r._legacyShadersProvider, null)
    assert.equal(r._onFrame, null)
    assert.equal(r._onFPS, null)
    assert.equal(r._onError, null)
    assert.equal(r._onLoadingStart, null)
    assert.equal(r._onLoadingProgress, null)
    assert.equal(r._onLoadingEnd, null)
    assert.equal(r._onContextLost, null)
    assert.equal(r._onContextRestored, null)

    const own = new CanvasRenderer({
        width: 640,
        height: 360,
        basePath: '/custom',
        preferWebGPU: true,
        colorOutput: 'display-p3',
        toneMapping: 'extended',
        useBundles: true,
        bundlePath: '/custom-bundles',
        onFrame: inheritedCb,
    })
    assert.equal(own._width, 640)
    assert.equal(own._height, 360)
    assert.equal(own._basePath, '/custom')
    assert.equal(own._preferWebGPU, true)
    assert.equal(own._requestedColorOutput, 'display-p3')
    assert.equal(own._requestedToneMapping, 'extended')
    assert.equal(own._useBundles, true)
    assert.equal(own._bundlePath, '/custom-bundles')
    assert.equal(own._onFrame, inheritedCb)

    const ownUndef = new CanvasRenderer(Object.assign(Object.create(proto), {
        width: undefined,
        colorOutput: undefined,
        basePath: undefined,
    }))
    assert.equal(ownUndef._width, 1024)
    assert.equal(ownUndef._requestedColorOutput, 'srgb')
    assert.equal(ownUndef._basePath, '../../shaders')

    let shaderOverridesGetterCalled = false
    const compileProto = {}
    Object.defineProperty(compileProto, 'shaderOverrides', {
        get() {
            shaderOverridesGetterCalled = true
            return { evil: true }
        },
    })
    const compileRenderer = Object.create(CanvasRenderer.prototype)
    compileRenderer._lifecycleGeneration = 0
    compileRenderer._isContextLost = false
    compileRenderer._simRenderQueue = null
    compileRenderer._loopGpuInFlight = []
    compileRenderer._loadedEffects = new Map()
    await assert.rejects(() => compileRenderer._compileSource('', Object.create(compileProto)))
    assert.equal(shaderOverridesGetterCalled, false)
})

test('GAP-809: CanvasRenderer.loadEffect requires own onProgress option property', async () => {
    const mk = () => {
        const r = Object.create(CanvasRenderer.prototype)
        r._loadedEffects = new Map()
        r._effectLoadingPromises = new Map()
        r._useBundles = true
        r.loadEffectFromBundle = async () => ({ id: 'ns/fx' })
        return r
    }

    let inheritedCalled = 0
    const inh = Object.create({ onProgress() { inheritedCalled++ } })
    await mk().loadEffect('ns/fx', inh)
    assert.equal(inheritedCalled, 0)

    let ownCalled = 0
    await mk().loadEffect('ns/fx', { onProgress() { ownCalled++ } })
    assert.equal(ownCalled, 2)

    let shadowedCalled = 0
    const shadowed = Object.assign(Object.create({ onProgress() { shadowedCalled++ } }), { onProgress: undefined })
    await mk().loadEffect('ns/fx', shadowed)
    assert.equal(shadowedCalled, 0)
})

test('GAP-827: CanvasRenderer.dispose requires own loseContext and resetCanvas option properties', async () => {
    const run = async (options) => {
        const r = new CanvasRenderer({ basePath: '/x' })
        let disposeArg = null
        let resetCalls = 0
        r._pipeline = { backend: {}, dispose(arg) { disposeArg = arg } }
        r.resetCanvas = () => { resetCalls++ }
        await r.dispose(options)
        return { disposeArg, resetCalls }
    }

    const inherited = Object.create({ loseContext: true, resetCanvas: true })
    assert.deepEqual(await run(inherited), { disposeArg: { loseContext: false }, resetCalls: 0 })

    Object.prototype.loseContext = true
    Object.prototype.resetCanvas = true
    try {
        assert.deepEqual(await run({}), { disposeArg: { loseContext: false }, resetCalls: 0 })
        assert.deepEqual(await run(null), { disposeArg: { loseContext: false }, resetCalls: 0 })
        assert.deepEqual(await run({ loseContext: undefined, resetCanvas: undefined }), { disposeArg: { loseContext: false }, resetCalls: 0 })
        assert.deepEqual(await run({ loseContext: true, resetCanvas: true }), { disposeArg: { loseContext: true }, resetCalls: 1 })
        assert.deepEqual(await run({ loseContext: false, resetCanvas: false }), { disposeArg: { loseContext: false }, resetCalls: 0 })
    } finally {
        delete Object.prototype.loseContext
        delete Object.prototype.resetCanvas
    }
})

test('GAP-828: CanvasRenderer.getEffectsFromManifest and registerPortableEffect require own option properties', async () => {
    const manifestRenderer = Object.create(CanvasRenderer.prototype)
    manifestRenderer._manifest = { 'synth/visible': {}, 'synth/secret': { hidden: true } }

    const inhManifest = Object.create({ includeHidden: true })
    assert.deepEqual(manifestRenderer.getEffectsFromManifest('synth', inhManifest), ['visible'])

    Object.prototype.includeHidden = true
    try {
        assert.deepEqual(manifestRenderer.getEffectsFromManifest('synth', {}), ['visible'])
        assert.deepEqual(manifestRenderer.getEffectsFromManifest('synth', null), ['visible'])
        assert.deepEqual(manifestRenderer.getEffectsFromManifest('synth', { includeHidden: undefined }), ['visible'])
        assert.deepEqual(manifestRenderer.getEffectsFromManifest('synth', { includeHidden: true }), ['secret', 'visible'])
    } finally {
        delete Object.prototype.includeHidden
    }

    const r = new CanvasRenderer({ basePath: '/x' })
    const hits = []
    for (const key of ['capabilities', 'host', 'files']) {
        Object.defineProperty(Object.prototype, key, {
            configurable: true,
            get() {
                hits.push(key)
                return undefined
            },
        })
    }
    try {
        await assert.rejects(() => r.registerPortableEffect(null, {}))
    } finally {
        for (const key of ['capabilities', 'host', 'files']) {
            delete Object.prototype[key]
        }
    }
    assert.deepEqual(hits, [])
})

for (const path of ['ProgramState', 'applyStepParameterValues', 'applyParameterValues']) {
    test(`${path} updates live vector components while preserving compiled automation`, () => {
        const spec = { type: 'vec3', uniform: 'uRotation', min: -180, max: 180 }
        const effect = { func: 'meshRender', globals: { rotation: spec } }
        const oscillator = { type: 'Oscillator', oscType: 2, speed: 1, offset: 0, _varRef: 'wobble' }
        const original = Object.freeze([25, oscillator, 0])
        const pass = {
            id: 'node_0_meshRender', stepIndex: 0, effectKey: effect.func,
            uniforms: { uRotation: original, alias: original },
            uniformAliases: { alias: 'rotation' }
        }
        const pipeline = Object.create(Pipeline.prototype)
        pipeline.graph = { passes: [pass], effectRegistry: new Map([[effect.func, effect]]) }
        pipeline.markEdit = () => {}
        pipeline.checkAsyncRegen = null
        const renderer = Object.create(CanvasRenderer.prototype)
        renderer._pipeline = pipeline
        renderer._uniformBindings = new Map([['rotation', [{ passIndex: 0, uniformName: 'uRotation' }]]])
        const values = { rotation: [25, { _varRef: 'wobble' }, 40] }
        if (path === 'ProgramState') {
            const state = new ProgramState()
            state._renderer = renderer
            state._stepStates.set('step_0', { effectDef: effect, values })
            state._applyToPipeline()
        } else if (path === 'applyStepParameterValues') {
            renderer.applyStepParameterValues({ step_0: values })
        } else {
            renderer.applyParameterValues({ instance: effect }, values)
        }

        for (const vector of [pass.uniforms.uRotation, pass.uniforms.alias]) {
            assert.equal(vector[1], oscillator)
            assert.deepEqual(pipeline.resolveUniformValue(vector, 0.125, spec), [25, -135, 40])
            assert.deepEqual(pipeline.resolveUniformValue(vector, 0.375, spec), [25, -45, 40])
        }
        assert.equal(original[2], 0)
    })
}

test('manifest selection ignores inherited filter, map and sort hooks', () => {
    const renderer = Object.create(CanvasRenderer.prototype)
    renderer._manifest = { 's/b': {}, 's/a': {}, 'x/c': {}, 's/d': { hidden: true } }
    const { filter, map, sort } = Array.prototype
    let entries
    try {
        Array.prototype.filter = Array.prototype.map = Array.prototype.sort = () => { throw new Error('inherited manifest operation') }
        entries = renderer.getEffectsFromManifest('s')
    } finally {
        Object.assign(Array.prototype, { filter, map, sort })
    }
    assert.deepEqual(entries, ['a', 'b'])
})

test('loop GPU cleanup retires only the completed submission without list hooks', () => {
    const renderer = Object.create(CanvasRenderer.prototype)
    const earlier = {}
    const later = {}
    const queue = renderer._loopGpuInFlight = [earlier]
    const fail = () => { throw new Error('inherited cleanup operation') }
    queue.indexOf = queue.splice = fail
    let finish
    const tracked = { then(resolve) { finish = resolve } }
    renderer._trackLoopGpuWork({ then() {}, catch: () => tracked })
    queue[queue.length] = later
    finish()
    assert.deepEqual([...queue], [earlier, later])
})

function previewFixture(allow = () => true) {
    const renderer = new CanvasRenderer({ width: 1280, height: 720, adaptivePreview: allow })
    const graph = {
        renderSurface: 'o0',
        textures: new Map([['image', { width: 'screen', height: 'screen', format: 'rgba16f' }]]),
        passes: [
            { effectNamespace: 'retro', program: 'scene', inputs: { inputTex: 'inputTex' }, outputs: { color: 'image' } },
            { type: 'render', program: 'blit', inputs: { src: 'image' }, outputs: { color: 'global_o0' } },
        ],
    }
    const backend = { present() {}, textures: new Map() }
    const pipeline = renderer._pipeline = new Pipeline(graph, backend)
    pipeline.width = renderer._width
    pipeline.height = renderer._height
    pipeline.recreateTexturePreserving = (id, spec) => backend.textures.set(id, spec)
    const draws = []
    pipeline.render = time => {
        pipeline.updateGlobalUniforms(time, 0)
        draws.push([time, ...pipeline.globalUniforms.resolution])
    }
    let time = 0
    function tick(ms, frames = 30) {
        for (let i = 0; i < frames; ++i) renderer._fitPreview(pipeline, time += ms)
    }
    return { renderer, pipeline, graph, draws, tick }
}

test('preview adapts to sustained pressure and redraws the held frame at native size', () => {
    const { renderer, pipeline, draws, tick } = previewFixture()
    tick(1000 / 60)
    tick(180, 1)
    tick(1000 / 60)
    assert.equal(pipeline.previewSize, null)
    for (let i = 0; i < 40 && !pipeline.previewSize; i++) tick(34, 1)
    tick(1000 / 60)
    const { width, height } = pipeline.previewSize
    assert.ok(width < 1280 && height < 720)
    assert.equal(pipeline.backend.textures.get('image').width, width)
    pipeline.updateGlobalUniforms(0.3, 0)
    assert.deepEqual(pipeline.globalUniforms.fullResolution, [width, height])
    assert.deepEqual(pipeline.globalUniforms.invFullResolution, [1 / width, 1 / height])
    assert.equal(pipeline.width, 1280)
    assert.equal(pipeline.height, 720)
    renderer.syncTime(0.4)
    renderer.stop()
    assert.deepEqual(draws, [[0.4, 1280, 720]])
    assert.equal(pipeline.previewSize, null)
    assert.equal(pipeline.backend.textures.get('image').width, 1280)
    assert.equal(renderer.restorePreviewResolution(), false)
})

test('preview leaves explicit renders, additional sinks, tiles and replacement graphs at native size', async () => {
    const { renderer, pipeline, graph, draws, tick } = previewFixture()
    tick(40)
    assert.ok(pipeline.previewSize)
    await renderer.render(0.3)
    assert.deepEqual(draws, [[0.3, 1280, 720]])
    tick(40)
    assert.ok(pipeline.previewSize)
    const remove = pipeline.addSink({ configure() {}, submit() {}, close() {} })
    tick(40)
    assert.equal(pipeline.previewSize, null)
    remove()
    tick(40)
    assert.ok(pipeline.previewSize)
    pipeline.graph = { ...graph }
    assert.equal(pipeline.previewSize, null)
    tick(40)
    assert.ok(pipeline.previewSize)
    renderer.setTileRegion({ offset: [0, 0], fullResolution: [2560, 1440] })
    tick(40)
    assert.equal(pipeline.previewSize, null)
})

test('preview requires host opt-in and a stateless, self-contained generator', () => {
    for (const allow of [null, () => false]) {
        const { tick, pipeline } = previewFixture(allow)
        tick(34)
        assert.equal(pipeline.previewSize, null)
    }
    for (const mutate of [
        (g, p) => { p._simulation = { stepPasses: new Set([0]) } },
        g => { g.shaders = '1' },
        g => { g.textures.get('image').persistent = true },
        g => { g.passes[0].inputs.inputTex = 'global_o0' },
        g => { g.passes[0].inputs.inputTex = 'image' },
        g => { g.passes[0].effectNamespace = 'synth' },
        g => { g.passes[1].outputs.color = 'global_o1' },
        g => { g.passes[0].viewport = { width: '50%' } },
    ]) {
        const { pipeline, graph, tick } = previewFixture()
        mutate(graph, pipeline)
        tick(34)
        assert.equal(pipeline.previewSize, null)
    }
})

test('preview responds early to a consistently slow native start', () => {
    for (const onTime of [0, 1]) {
        const { renderer, pipeline, tick } = previewFixture()
        tick(1000 / 60, 8 + onTime)
        tick(50, 9)
        assert.equal(pipeline.previewSize, null)
        tick(50, 1)
        assert.ok(pipeline.previewSize)
        const scale = pipeline.previewSize.width / pipeline.width
        assert.ok(scale >= 0.5 && 50 * scale * scale < 1000 / 60)
        renderer.stop()
        assert.equal(pipeline.previewSize, null)
    }

    for (const [delay, last] of [[50, 1000 / 60], [1000 / 30, 150]]) {
        const mixed = previewFixture()
        mixed.tick(1000 / 60, 8)
        mixed.tick(delay, 9)
        mixed.tick(last, 1)
        assert.equal(mixed.pipeline.previewSize, null)
    }
})

test('preview preserves a fixed refresh limit across small cadence changes', () => {
    const capped = previewFixture()
    capped.tick(50, 44)
    assert.equal(capped.pipeline.previewSize, null)
    capped.tick(50, 6)
    capped.tick(47, 10)
    capped.tick(53, 10)
    assert.equal(capped.pipeline.previewSize, null)
})

test('a return to native detail keeps the full measurement window', () => {
    const recovering = previewFixture()
    recovering.tick(22, 28)
    assert.ok(recovering.pipeline.previewSize)
    recovering.tick(1000 / 60, 606 * 3)
    assert.equal(recovering.pipeline.previewSize, null)
    recovering.tick(50, 16)
    assert.equal(recovering.pipeline.previewSize, null)
    recovering.tick(50, 10)
    assert.ok(recovering.pipeline.previewSize)
})

test('preview responds to repeated missed refreshes and repeated long stalls', () => {
    for (const [delay, gap] of [[1000 / 30, 19], [550, 19], [1000 / 30, 39]]) {
        const { pipeline, tick } = previewFixture()
        tick(1000 / 60, 8)
        for (let i = 0; i < 2; i++) {
            tick(1000 / 60, gap)
            tick(delay, 1)
        }
        assert.ok(pipeline.previewSize)
        tick(1000 / 60, 40)
        assert.ok(pipeline.previewSize)
    }
})

test('restoring native preview resolves the camera at the frozen time before drawing', () => {
    const { renderer, pipeline, draws, tick } = previewFixture()
    tick(40)
    const times = []
    renderer._preflightCamera = t => {
        times.push(t)
        return t === 0.7 ? new RangeError('camera refused') : null
    }
    renderer.syncTime(0.7)
    assert.throws(() => renderer.restorePreviewResolution(), /camera refused/)
    assert.equal(draws.length, 0)
    assert.ok(pipeline.previewSize)
    renderer.syncTime(0.8)
    assert.equal(renderer.restorePreviewResolution(), true)
    assert.deepEqual(times, [0.7, 0.8])
    assert.deepEqual(draws, [[0.8, 1280, 720]])
})

test('preview targets the selected output and never writes an intermediate to another surface', () => {
    const { renderer, pipeline, graph, tick } = previewFixture()
    graph.renderSurface = 'o2'
    graph.passes[1].outputs.color = 'global_o2'
    tick(40)
    assert.ok(pipeline.previewSize)
    renderer.stop()
    graph.passes[0].outputs.other = 'global_o1'
    tick(40)
    assert.equal(pipeline.previewSize, null)
})

test('preview restores native detail when scaling cannot improve the refresh rate', () => {
    for (const hz of [24, 30, 48, 50, 57, 59.94, 60]) {
        const { pipeline, tick } = previewFixture()
        tick(1000 / hz, hz * 20)
        assert.equal(pipeline.previewSize, null, String(hz))
        tick(1000 / 60, 60)
        assert.equal(pipeline.previewSize, null)
        tick(1000 / 30, 22)
        assert.ok(pipeline.previewSize)
    }
})

test('preview retains an effective scale and keeps the capture warmup native', () => {
    const { renderer, pipeline, tick } = previewFixture()
    tick(1000 / 30)
    const scaled = pipeline.previewSize
    assert.ok(scaled)
    tick(1000 / 60, 120)
    assert.equal(pipeline.previewSize, scaled)
    assert.equal(renderer.restorePreviewResolution(), true)
    tick(1000 / 30, 27)
    assert.equal(pipeline.previewSize, null)
    tick(1000 / 30, 1)
    assert.ok(pipeline.previewSize)
})

test('preview keeps bloom radius in output pixels and excludes unverified companion filters', () => {
    for (const func of ['bloom', 'blur', 'grain', 'crt', 'outline']) {
        const { pipeline, graph, tick } = previewFixture()
        graph.textures.set('filtered', { width: 'screen', height: 'screen', format: 'rgba16f' })
        graph.passes[1].inputs.src = 'filtered'
        graph.passes.splice(1, 0, {
            effectNamespace: 'filter', effectFunc: func, inputs: { inputTex: 'image' }, outputs: { color: 'filtered' },
        })
        tick(40)
        pipeline.updateGlobalUniforms(0.3, 0)
        if (func === 'bloom') {
            assert.ok(pipeline.previewSize)
            assert.equal(pipeline.globalUniforms.renderScale, pipeline.previewSize.width / pipeline.width)
        } else {
            assert.equal(pipeline.previewSize, null)
            assert.equal(pipeline.globalUniforms.renderScale, 1)
        }
    }
})

test('preview judges a resolution change independently of a single late frame', () => {
    for (const [cost, stall] of [[18, 50], [20, 80], [22, 130]]) {
        const { pipeline, tick } = previewFixture()
        tick(cost, 28)
        assert.ok(pipeline.previewSize)
        tick(1000 / 60, 6)
        tick(stall, 1)
        tick(1000 / 60, 19)
        assert.ok(pipeline.previewSize)
        assert.ok(cost * (pipeline.previewSize.width / pipeline.width) ** 2 < 1000 / 60)
    }
    const { pipeline, tick } = previewFixture()
    tick(20, 8)
    tick(40, 1)
    tick(20, 100)
    assert.equal(pipeline.previewSize, null)
})

test('a failed detail increase restores the working scale and defers another probe', () => {
    const { pipeline, tick } = previewFixture()
    tick(30, 28)
    const width = pipeline.previewSize.width
    tick(1000 / 60, 606)
    assert.ok(pipeline.previewSize.width > width)
    tick(21, 26)
    assert.equal(pipeline.previewSize.width, width)
    tick(1000 / 60, 606)
    assert.equal(pipeline.previewSize.width, width)
})

test('preview reacts to sustained near-budget pressure but keeps native detail at a fixed cadence', () => {
    const { pipeline, tick } = previewFixture()
    tick(1000 / 58.5, 28)
    assert.ok(pipeline.previewSize)
    tick(1000 / 60, 180)
    assert.ok(pipeline.previewSize)
    tick(1000 / 30, 180)
    assert.equal(pipeline.previewSize, null)
})

test('periodic missed refreshes must improve after scaling, including during recovery', () => {
    function simulate(period, delay, responsive) {
        const { pipeline, tick } = previewFixture()
        let changes = 0
        let previous = null
        for (let i = 1; i <= 3600; ++i) {
            const late = i % period === 0 && (!responsive || !pipeline.previewSize)
            tick(late ? delay : 1000 / 60, 1)
            if (previous !== pipeline.previewSize) changes++
            previous = pipeline.previewSize
        }
        return { size: pipeline.previewSize, changes }
    }
    for (const period of [61, 79, 90, 120]) {
        assert.equal(simulate(period, 50, false).changes, 0)
    }
    for (const period of [10, 15, 16, 17, 18, 20, 22, 25, 30, 40, 60]) {
        for (const delay of [1000 / 30, 50]) {
            const label = `delay ${delay} every ${period} ticks`
            const fixed = simulate(period, delay, false)
            assert.equal(fixed.size, null, label)
            assert.equal(fixed.changes, 2, label)
            const responsive = simulate(period, delay, true)
            assert.ok(responsive.size, label)
            assert.ok(responsive.size.width >= 960, label)
            assert.ok(responsive.changes <= 7, label)
        }
    }
})

test('a successful detail increase clears the penalty for an earlier failed probe', () => {
    const { pipeline, tick } = previewFixture()
    tick(30, 28)
    const width = pipeline.previewSize.width
    tick(1000 / 60, 606)
    tick(21, 26)
    assert.equal(pipeline.previewSize.width, width)
    tick(1000 / 60, 1206)
    const recovered = pipeline.previewSize.width
    assert.ok(recovered > width)
    tick(1000 / 60, 606)
    assert.ok(pipeline.previewSize.width > recovered)
})

test('unrelated irregular stalls cannot accumulate preview reductions', () => {
    for (const cost of [5, 20, 33]) {
        const { pipeline, tick } = previewFixture()
        let seed = 1729
        let minimum = 1280
        let total = 0
        for (let i = 0; i < 10800; ++i) {
            seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
            const scale = (pipeline.previewSize?.width ?? pipeline.width) / pipeline.width
            const stall = seed < 0x100000000 / 60 ? 50 : 0
            tick(Math.max(1000 / 60, 1 + (cost - 1) * scale * scale + stall), 1)
            const width = pipeline.previewSize?.width ?? pipeline.width
            minimum = Math.min(minimum, width)
            total += width
        }
        assert.ok(minimum >= (cost === 5 ? 960 : 570), String(cost))
        assert.ok(total / 10800 >= (cost === 5 ? 1240 : 730), String(cost))
    }
})

test('preview defers a detail increase until the GPU has spare capacity', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    tick(30, 28)
    const width = pipeline.previewSize.width
    let finish
    pipeline.backend.waitForIdle = () => new Promise(resolve => { finish = resolve })
    tick(1000 / 60, 596)
    renderer._measurePreviewWork(pipeline, performance.now() - 20)
    tick(1000 / 60, 10)
    assert.equal(pipeline.previewSize.width, width)
    finish()
    await Promise.resolve()
    tick(1000 / 60, 30)
    assert.equal(pipeline.previewSize.width, width)
    renderer._measurePreviewWork(pipeline, performance.now())
    finish()
    await Promise.resolve()
    tick(1000 / 60, 10)
    assert.ok(pipeline.previewSize.width > width)
})

test('preview ignores a completion from a previous scale and a rejected timing sample', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    tick(30, 28)
    const sample = renderer._previewTiming
    let finish
    pipeline.backend.waitForIdle = () => new Promise(resolve => { finish = resolve })
    tick(1000 / 60, 16)
    renderer._measurePreviewWork(pipeline, performance.now() - 50)
    tick(21, 10)
    finish()
    await Promise.resolve()
    assert.equal(sample.gpuMs, 0)
    tick(1000 / 60, 16)
    pipeline.backend.waitForIdle = () => Promise.reject(new Error('unavailable'))
    renderer._measurePreviewWork(pipeline, performance.now())
    await Promise.resolve()
    assert.equal(sample.pending, null)
    assert.equal(sample.gpuMs, 0)
})

test('preview responds to a growing GPU queue before missing refreshes', async t => {
    t.mock.method(performance, 'now', () => 1000)
    for (const hz of [59.94, 60, 61, 75, 120, 144]) {
        const { renderer, pipeline, tick } = previewFixture()
        const dt = 1000 / hz
        pipeline.backend.waitForIdle = async () => {}
        tick(dt, 8)
        async function sample(delay) {
            tick(dt, 10)
            renderer._measurePreviewWork(pipeline, performance.now() - delay)
            await Promise.resolve()
            tick(dt, 10)
        }
        for (const delay of [25, 25, 25, 6, 23, 32, 27, 6, 20, 24]) {
            await sample(delay)
            assert.equal(pipeline.previewSize, null)
        }
        await sample(36)
        if (hz > 60) {
            assert.equal(pipeline.previewSize, null)
        } else {
            assert.ok(pipeline.previewSize)
            const width = pipeline.previewSize.width
            tick(dt, 6)
            for (const delay of [23, 29, 35]) await sample(delay)
            assert.equal(pipeline.previewSize.width, width)
            for (const delay of [12, 12, 12, 23, 29, 35]) await sample(delay)
            assert.equal(pipeline.previewSize.width, width)
            tick(1000 / 30, 2)
            tick(dt, 18)
            assert.ok(pipeline.previewSize.width < width)
        }
    }
})

test('variable completion delays alone cannot ratchet down preview detail', async t => {
    t.mock.method(performance, 'now', () => 1000)
    for (const [base, range] of [[3, 25], [8, 35], [8, 12]]) {
        const { renderer, pipeline, tick } = previewFixture()
        let seed = 1729
        pipeline.backend.waitForIdle = async () => {}
        for (let i = 0; i < 7200; ++i) {
            tick(1000 / 60, 1)
            seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
            renderer._measurePreviewWork(pipeline, performance.now() - base - range * seed / 2 ** 32)
            await Promise.resolve()
            assert.ok((pipeline.previewSize?.width ?? pipeline.width) >= pipeline.width * 0.85)
        }
    }
})

test('preview confirms a developing queue before the next sampling window', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    let calls = 0
    pipeline.backend.waitForIdle = async () => { calls++ }
    tick(1000 / 60, 8)
    for (let i = 1; i <= 20; ++i) {
        tick(1000 / 60, 1)
        renderer._measurePreviewWork(pipeline, performance.now() - (24 + 5 * calls))
        await Promise.resolve()
    }
    assert.equal(calls, 3)
    assert.ok(pipeline.previewSize)
})

test('preview detects a backed-up queue but leaves it alone while it drains', async t => {
    t.mock.method(performance, 'now', () => 1000)
    for (const [delays, reduce] of [[[84, 82, 83], true], [[98, 76, 55], false]]) {
        const { renderer, pipeline, tick } = previewFixture()
        pipeline.backend.waitForIdle = async () => {}
        tick(1000 / 60, 8)
        for (const delay of delays) {
            tick(1000 / 60, 10)
            renderer._measurePreviewWork(pipeline, performance.now() - delay)
            await Promise.resolve()
            tick(1000 / 60, 10)
        }
        assert.equal(!!pipeline.previewSize, reduce)
    }
})

test('preview needs current headroom before trying a larger size', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    tick(30, 28)
    const width = pipeline.previewSize.width
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 556)
    for (const elapsed of [12, 15, 15]) {
        renderer._measurePreviewWork(pipeline, performance.now() - elapsed)
        await Promise.resolve()
        tick(1000 / 60, 20)
    }
    assert.equal(pipeline.previewSize.width, width)
    renderer._measurePreviewWork(pipeline, performance.now() - 10)
    await Promise.resolve()
    tick(1000 / 60, 10)
    assert.ok(pipeline.previewSize.width > width)
})

test('recurring pressure defers a larger preview until the GPU stays ahead', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    tick(30, 28)
    const width = pipeline.previewSize.width
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 6)
    async function play(elapsed) {
        tick(1000 / 60, 10)
        renderer._measurePreviewWork(pipeline, performance.now() - elapsed)
        await Promise.resolve()
        tick(1000 / 60, 10)
    }
    for (let i = 0; i < 90; ++i) {
        await play(i % 30 < 5 ? 15 : 10)
        assert.equal(pipeline.previewSize.width, width)
    }
    for (let i = 0; i < 5; ++i) await play(10)
    assert.ok(pipeline.previewSize.width > width)
})

test('preview can recover detail after startup on a faster display with queued work', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    tick(30, 28)
    const width = pipeline.previewSize.width
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 120, 16)
    renderer._measurePreviewWork(pipeline, performance.now() - 24)
    await Promise.resolve()
    tick(1000 / 120, 600)
    assert.ok(pipeline.previewSize.width > width)
})

test('WebGL polling near the next refresh still lets light previews regain detail', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.getName = () => 'WebGL2'
    pipeline.backend.waitForIdle = async () => {}
    tick(30, 28)
    const width = pipeline.previewSize.width
    assert.ok(width < pipeline.width)
    for (let i = 0; i < 3600; ++i) {
        tick(1000 / 60, 1)
        const sample = renderer._previewTiming
        const delay = sample.stable % 10 === 8 ? 13 : 17.2
        renderer._measurePreviewWork(pipeline, performance.now() - delay)
        await Promise.resolve()
    }
    assert.equal(pipeline.previewSize, null)
})

test('a sustained queue can miss GPU deadlines while callbacks stay on time', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 8)
    async function play(delays) {
        for (const delay of delays) {
            tick(1000 / 60, 10)
            renderer._measurePreviewWork(pipeline, performance.now() - delay)
            await Promise.resolve()
            tick(1000 / 60, 10)
        }
    }
    await play([21, 26, 34])
    const width = pipeline.previewSize.width
    tick(1000 / 60, 6)
    await play([17, 17, 17, 17, 17, 17, 22, 23, 22, 22, 27, 33, 46])
    assert.ok(pipeline.previewSize.width < width)
    const reduced = pipeline.previewSize.width
    tick(1000 / 60, 6)
    await play([17, 17, 17, 17, 17, 17, 22, 23, 22, 22, 27, 33, 46])
    assert.equal(pipeline.previewSize.width, reduced)
})

test('an old queue draining during a size trial cannot trigger an immediate return to native', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 24)
    tick(1000 / 30, 4)
    const width = pipeline.previewSize.width
    tick(1000 / 30, 16)
    renderer._measurePreviewWork(pipeline, performance.now() - 150)
    await Promise.resolve()
    tick(1000 / 30, 10)
    assert.equal(pipeline.previewSize.width, width)
    tick(1000 / 60, 120)
    assert.equal(pipeline.previewSize.width, width)
})

test('a full frame of further GPU slip permits a bounded response before callbacks stall', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 8)
    async function windowAt(elapsed) {
        tick(1000 / 60, 10)
        renderer._measurePreviewWork(pipeline, performance.now() - elapsed)
        await Promise.resolve()
        tick(1000 / 60, 10)
    }
    for (const elapsed of [37, 42, 48]) await windowAt(elapsed)
    const width = pipeline.previewSize.width
    tick(1000 / 60, 6)
    for (const elapsed of [17, 17, 17, 17, 17, 17, 37, 36, 41, 57]) await windowAt(elapsed)
    assert.ok(pipeline.previewSize.width < width)
})

test('a busy size change still responds to a growing queue before more missed refreshes', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 18)
    renderer._measurePreviewWork(pipeline, performance.now() - 100)
    await Promise.resolve()
    tick(1000 / 60, 5)
    tick(1000 / 30, 5)
    const width = pipeline.previewSize.width
    tick(1000 / 60, 6)
    for (const elapsed of [43, 39, 37, 32, 65, 95]) {
        tick(1000 / 60, 10)
        renderer._measurePreviewWork(pipeline, performance.now() - elapsed)
        await Promise.resolve()
        tick(1000 / 60, 10)
    }
    assert.ok(pipeline.previewSize.width < width)
})

test('a queue growing after several clean windows rolls back a detail increase', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 8)
    async function windowAt(elapsed) {
        tick(1000 / 60, 10)
        renderer._measurePreviewWork(pipeline, performance.now() - elapsed)
        await Promise.resolve()
        tick(1000 / 60, 10)
    }
    for (const elapsed of [22, 27, 35]) await windowAt(elapsed)
    const width = pipeline.previewSize.width
    tick(1000 / 60, 6)
    for (let i = 0; i < 30; i++) await windowAt(10)
    assert.ok(pipeline.previewSize.width > width)
    tick(1000 / 60, 6)
    for (const elapsed of [14, 15, 16, 17, 18, 19, 20, 24]) await windowAt(elapsed)
    assert.equal(pipeline.previewSize.width, width)
})

test('a fast preview recovers between unrelated bursts of GPU work', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 8)
    for (let i = 0; i < 5; ++i) {
        tick(1000 / 60, 10)
        renderer._measurePreviewWork(pipeline, performance.now() - 60)
        await Promise.resolve()
        tick(60, 2)
        tick(1000 / 60, 8)
        for (let j = 0; j < 580; ++j) {
            tick(1000 / 60, 1)
            renderer._measurePreviewWork(pipeline, performance.now() - [8, 9, 11][j % 3])
            await Promise.resolve()
        }
        assert.equal(pipeline.previewSize, null)
    }
})

test('a WebGL fence on the same refresh still detects a widening completion gap', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.getName = () => 'WebGL2'
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 8)
    for (const delay of [23, 22.4, 22, 32]) {
        tick(1000 / 60, 10)
        renderer._measurePreviewWork(pipeline, performance.now() - delay)
        await Promise.resolve()
        tick(1000 / 60, 10)
    }
    assert.ok(pipeline.previewSize)
})

test('a growing queue several frames behind warrants a second reduction', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 8)
    async function play(delays) {
        for (const delay of delays) {
            tick(1000 / 60, 10)
            renderer._measurePreviewWork(pipeline, performance.now() - delay)
            await Promise.resolve()
            tick(1000 / 60, 10)
        }
    }
    await play([26, 33, 41])
    const width = pipeline.previewSize.width
    tick(1000 / 60, 6)
    await play([16, 16, 16, 16, 16, 16, 34, 36, 45])
    assert.ok(pipeline.previewSize.width < width)
})

test('sustained WebGL pressure can widen by a refresh between consecutive fence polls', async t => {
    t.mock.method(performance, 'now', () => 1000)
    for (const delays of [[21, 21, 21, 21, 21, 21, 21, 26, 35], [21, 21.5, 21.2, 21.6, 31]]) {
        const { renderer, pipeline, tick } = previewFixture()
        pipeline.backend.getName = () => 'WebGL2'
        pipeline.backend.waitForIdle = async () => {}
        tick(1000 / 60, 8)
        async function windowAt(elapsed) {
            tick(1000 / 60, 10)
            renderer._measurePreviewWork(pipeline, performance.now() - elapsed)
            await Promise.resolve()
            tick(1000 / 60, 10)
        }
        for (const elapsed of [21, 26, 39]) await windowAt(elapsed)
        const width = pipeline.previewSize.width
        tick(1000 / 60, 6)
        for (const elapsed of delays.slice(0, -1)) await windowAt(elapsed)
        assert.equal(pipeline.previewSize.width, width)
        await windowAt(delays.at(-1))
        assert.ok(pipeline.previewSize.width < width)
    }
})

test('fast WebGL fence pairs respect the backoff after a failed detail increase', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.getName = () => 'WebGL2'
    pipeline.backend.waitForIdle = async () => {}
    tick(30, 28)
    const width = pipeline.previewSize.width
    async function quickWindow() {
        tick(1000 / 60, 10)
        renderer._measurePreviewWork(pipeline, performance.now() - 12.3)
        await Promise.resolve()
        tick(1000 / 60, 10)
    }
    tick(1000 / 60, 606)
    assert.ok(pipeline.previewSize.width > width)
    for (const windows of [60, 120, 240, 240]) {
        const failedWidth = pipeline.previewSize.width
        tick(21, 26)
        assert.equal(pipeline.previewSize.width, width)
        tick(1000 / 60, 6)
        for (let i = 1; i < windows; ++i) {
            await quickWindow()
            assert.equal(pipeline.previewSize.width, width)
        }
        await quickWindow()
        assert.ok(pipeline.previewSize.width > width)
        assert.equal(pipeline.previewSize.width, failedWidth)
    }
    const recovered = pipeline.previewSize.width
    tick(1000 / 60, 6)
    for (let i = 0; i < 30; ++i) await quickWindow()
    assert.ok(pipeline.previewSize.width > recovered)
})

test('an overloaded WebGL size needs sustained headroom or a bounded retry', async t => {
    t.mock.method(performance, 'now', () => 1000)
    for (const recover of [false, true]) {
        const { renderer, pipeline, tick } = previewFixture()
        pipeline.backend.getName = () => 'WebGL2'
        pipeline.backend.waitForIdle = async () => {}
        async function windowAt(ms) {
            tick(1000 / 60, 10)
            renderer._measurePreviewWork(pipeline, 1000 - ms)
            await Promise.resolve()
            tick(1000 / 60, 10)
        }
        tick(30, 28)
        const width = pipeline.previewSize.width
        tick(1000 / 60, 606)
        const failedWidth = pipeline.previewSize.width
        assert.ok(failedWidth > width)
        tick(1000 / 60, 6)
        for (const ms of [21, 26, 38]) await windowAt(ms)
        assert.equal(pipeline.previewSize.width, width)
        tick(1000 / 60, 6)
        const wait = recover ? 60 : 240
        for (let i = 1; i < wait; i++) {
            await windowAt((recover && i > 30) || i % 4 === 0 ? 12 : 17)
            assert.equal(pipeline.previewSize.width, width)
        }
        await windowAt(12)
        assert.equal(pipeline.previewSize.width, failedWidth)
    }
})

test('WebGL remembers a reduced size abandoned to GPU pressure even outside a trial', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.getName = () => 'WebGL2'
    pipeline.backend.waitForIdle = async () => {}
    async function windowAt(ms) {
        tick(1000 / 60, 10)
        renderer._measurePreviewWork(pipeline, 1000 - ms)
        await Promise.resolve()
        tick(1000 / 60, 10)
    }
    tick(30, 28)
    const abandoned = pipeline.previewSize.width
    tick(1000 / 60, 6)
    for (const ms of [17, 17, 17, 17, 17, 17, 21, 26, 39]) await windowAt(ms)
    const reduced = pipeline.previewSize.width
    assert.ok(reduced < abandoned)
    tick(1000 / 60, 6)
    for (let i = 1; i <= 30; i++) await windowAt(i % 5 === 0 ? 12 : 17)
    const safe = pipeline.previewSize.width
    assert.ok(safe > reduced && safe < abandoned)
    tick(1000 / 60, 6)
    for (let i = 1; i <= 30; i++) await windowAt(i % 5 === 0 ? 12 : 17)
    assert.equal(pipeline.previewSize.width, safe)
    for (let i = 0; i < 30 && pipeline.previewSize.width === safe; i++) await windowAt(12)
    assert.ok(pipeline.previewSize.width > abandoned)
})

test('a native refresh trial cannot loosen a smaller WebGL pressure limit', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.getName = () => 'WebGL2'
    pipeline.backend.waitForIdle = async () => {}
    tick(30, 28)
    const smaller = pipeline.previewSize.width
    tick(1000 / 60, 6)
    for (const ms of [21, 26, 39]) {
        tick(1000 / 60, 10)
        renderer._measurePreviewWork(pipeline, 1000 - ms)
        await Promise.resolve()
        tick(1000 / 60, 10)
    }
    assert.ok(pipeline.previewSize.width < smaller)
    tick(22, 26)
    assert.equal(pipeline.previewSize, null)
    tick(1000 / 60, 686)
    tick(24, 20)
    assert.ok(pipeline.previewSize.width > smaller)
    tick(1000 / 60, 16)
    renderer._measurePreviewWork(pipeline, 940)
    await Promise.resolve()
    tick(1000 / 30, 6)
    tick(1000 / 60, 4)
    assert.ok(pipeline.previewSize.width < smaller)
    assert.equal(renderer._previewTiming.failedWidth, smaller)
})

test('WebGL reacts when sustained delays jump a full frame after a brief dip', async t => {
    t.mock.method(performance, 'now', () => 1000)
    for (const [delays, reduce] of [
        [[22, 21, 21, 43.8, 35, 54], true],
        [[22, 21, 21, 43.8, 35, 49], false],
        [[22, 21, 21, 43.8, 35, 51], false],
        [[23, 31.4, 28, 56.6], false],
        [[34, 36.2, 35, 55.4], true],
        [[33.9, 40.2, 38.9, 78.3], true],
        [[35, 40.2, 38.9, 51], false],
        [[35, 85.3, 38.9, 78.3], false],
        [[52, 49, 35, 54], false],
        [[98, 76, 55, 35, 54], false],
        [[53, 35, 53, 35, 53], false],
        [[53, 35, 53, 35, 54], false],
        [[20, 21, 26.8, 31.4, 28, 56.6], true],
        [[51.1, 49.2, 54.3, 39, 58.8], true]
    ]) {
        const { renderer, pipeline, tick } = previewFixture()
        pipeline.backend.getName = () => 'WebGL2'
        pipeline.backend.waitForIdle = async () => {}
        async function windowAt(ms) {
            tick(1000 / 60, 10)
            renderer._measurePreviewWork(pipeline, 1000 - ms)
            await Promise.resolve()
            tick(1000 / 60, 10)
        }
        tick(1000 / 60, 8)
        for (const ms of [21, 26, 39]) await windowAt(ms)
        const reduced = pipeline.previewSize.width
        tick(1000 / 60, 6)
        for (const ms of delays.slice(0, -1)) await windowAt(ms)
        assert.equal(pipeline.previewSize.width, reduced)
        await windowAt(delays.at(-1))
        if (reduce) assert.ok(pipeline.previewSize.width < reduced)
        else assert.equal(pipeline.previewSize.width, reduced)
    }
})

test('native GPU samples distinguish independent delays from a growing queue', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    let calls = 0
    pipeline.backend.waitForIdle = async () => { calls++ }
    async function windowWithMisses(elapsed) {
        tick(1000 / 60, 9)
        tick(1000 / 30, 1)
        renderer._measurePreviewWork(pipeline, performance.now() - elapsed)
        await Promise.resolve()
        tick(1000 / 60, 9)
        tick(1000 / 30, 1)
    }
    tick(1000 / 60, 8)
    for (let i = 0; i < 4; ++i) await windowWithMisses(3)
    assert.equal(calls, 4)
    assert.equal(pipeline.previewSize, null)
    for (let i = 0; i < 3 && !pipeline.previewSize; ++i) await windowWithMisses(19)
    assert.ok(pipeline.previewSize)
    const width = pipeline.previewSize.width
    await windowWithMisses(10)
    assert.equal(pipeline.previewSize.width, width)
})

test('a sustained GPU backlog can break a prior limit on reducing preview size', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    tick(1000 / 60, 8)
    function miss() {
        tick(1000 / 60, 9)
        tick(1000 / 30, 1)
    }
    miss()
    miss()
    tick(1000 / 60, 6)
    miss()
    miss()
    assert.equal(pipeline.previewSize, null)
    pipeline.backend.waitForIdle = async () => {}
    tick(1000 / 60, 6)
    for (let i = 0; i < 3 && !pipeline.previewSize; ++i) {
        miss()
        renderer._measurePreviewWork(pipeline, performance.now() - 18)
        await Promise.resolve()
        miss()
    }
    assert.ok(pipeline.previewSize)
})

test('preview measurements expire when native targets are recreated or disposed', async t => {
    t.mock.method(performance, 'now', () => 1000)
    for (const dispose of [false, true]) {
        const { renderer, pipeline, tick } = previewFixture()
        tick(30, 28)
        tick(1000 / 60, 16)
        let finish
        pipeline.backend.waitForIdle = () => new Promise(resolve => { finish = resolve })
        renderer._measurePreviewWork(pipeline, performance.now() - 50)
        const old = renderer._previewTiming
        if (dispose) {
            pipeline.dispose = () => {}
            await renderer.dispose()
        } else {
            pipeline.resize = () => pipeline.setPreviewScale(1)
            renderer.resize(1280, 720)
            tick(1000 / 60, 1)
        }
        finish()
        await Promise.resolve()
        assert.notEqual(renderer._previewTiming, old)
        assert.equal(old.gpuMs, 0)
    }
})

test('an isolated late GPU sample cannot erase measured headroom at the same scale', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.waitForIdle = async () => {}
    tick(30, 28)
    tick(1000 / 60, 16)
    const sample = renderer._previewTiming
    async function measure(delay) {
        renderer._measurePreviewWork(pipeline, performance.now() - delay)
        await Promise.resolve()
        tick(1000 / 60, 20)
    }
    await measure(4)
    await measure(50)
    await measure(40)
    assert.ok(sample.gpuMs < 16)
    await measure(25)
    assert.ok(sample.gpuMs >= 25)
    tick(30, 10)
    assert.equal(sample.gpuMs, 0)
    tick(1000 / 60, 16)
    await measure(35)
    assert.ok(sample.gpuMs >= 35)
})

test('WebGL can respond once to renewed saturation after a failed increase', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const { renderer, pipeline, tick } = previewFixture()
    pipeline.backend.getName = () => 'WebGL2'
    pipeline.backend.waitForIdle = async () => {}
    async function windowAt(ms) {
        tick(1000 / 60, 10)
        renderer._measurePreviewWork(pipeline, 1000 - ms)
        await Promise.resolve()
        tick(1000 / 60, 10)
    }
    const pressure = [21, 21, 21, 21, 26, 21, 58]
    tick(1000 / 60, 8)
    for (const ms of [21, 26, 39]) await windowAt(ms)
    const first = pipeline.previewSize.width
    tick(1000 / 60, 6)
    for (const ms of pressure) await windowAt(ms)
    const safe = pipeline.previewSize.width
    assert.ok(safe < first)
    tick(1000 / 60, 6)
    for (let i = 0; i < 30; i++) await windowAt(21)
    for (const ms of pressure) await windowAt(ms)
    assert.equal(pipeline.previewSize.width, safe)
    for (let i = 0; i < 6 && pipeline.previewSize.width === safe; i++) await windowAt(12)
    assert.ok(pipeline.previewSize.width > safe)
    tick(1000 / 60, 6)
    for (const ms of [21, 26, 44]) await windowAt(ms)
    assert.equal(pipeline.previewSize.width, safe)
    tick(1000 / 60, 6)
    for (let i = 0; i < 23; i++) await windowAt(21)
    for (const ms of pressure) await windowAt(ms)
    assert.equal(pipeline.previewSize.width, safe)
    // A failed poll cannot carry an earlier jump across the settling boundary.
    pipeline.backend.waitForIdle = async () => { throw new Error('unavailable') }
    await windowAt(21)
    assert.equal(pipeline.previewSize.width, safe)
    pipeline.backend.waitForIdle = async () => {}
    for (let i = 0; i < 30; i++) await windowAt(21)
    for (const ms of [23, 23, 43, 37, 18, 17]) await windowAt(ms)
    assert.equal(pipeline.previewSize.width, safe)
    for (const ms of pressure) await windowAt(ms)
    const reduced = pipeline.previewSize.width
    assert.ok(reduced < safe)
    tick(1000 / 60, 6)
    for (let i = 0; i < 60; i++) await windowAt(21)
    for (const ms of pressure) await windowAt(ms)
    assert.equal(pipeline.previewSize.width, reduced)
})

test('WebGL waits for sustained depth before treating a short spike as a backlog', async t => {
    t.mock.method(performance, 'now', () => 1000)
    for (const delays of [[23, 31.4, 28, 56.6], [39, 37, 62]]) {
        const { renderer, pipeline, tick } = previewFixture()
        pipeline.backend.getName = () => 'WebGL2'
        pipeline.backend.waitForIdle = async () => {}
        tick(1000 / 60, 8)
        for (const ms of delays) {
            tick(1000 / 60, 10)
            renderer._measurePreviewWork(pipeline, 1000 - ms)
            await Promise.resolve()
            tick(1000 / 60, 10)
        }
        assert.equal(pipeline.previewSize, null)
    }
})

test('WebGL recognizes a deepening native queue while the next poll is outstanding', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const dt = 1000 / 60
    async function replay(first, second, { backend = 'WebGL2', windows = 9, reduced = false, third } = {}) {
        const { renderer, pipeline, tick } = previewFixture()
        pipeline.backend.getName = () => backend
        pipeline.backend.waitForIdle = async () => {}
        if (reduced) {
            tick(30, 28)
            tick(dt, 6)
        } else {
            tick(dt, 8)
        }
        const before = pipeline.previewSize?.width ?? pipeline.width
        function poll(ms) {
            renderer._measurePreviewWork(pipeline, 1000 - ms)
            return Promise.resolve()
        }
        for (let i = 0; i < windows; i++) {
            tick(dt, 10)
            await poll(17.1)
            tick(dt, 10)
        }
        tick(dt, 10)
        await poll(first)
        tick(dt, 3)
        await poll(second)
        tick(dt, 4)
        if (third !== undefined) {
            await poll(third)
            tick(dt, 3)
            return (pipeline.previewSize?.width ?? pipeline.width) < before
        }
        let finish
        pipeline.backend.waitForIdle = () => new Promise(resolve => { finish = resolve })
        renderer._measurePreviewWork(pipeline, 940)
        tick(dt, 3)
        const after = pipeline.previewSize?.width ?? pipeline.width
        finish()
        await Promise.resolve()
        return after < before
    }
    assert.equal(await replay(43.2, 52.9), true)
    assert.equal(await replay(36.2, 57.8), true)
    assert.equal(await replay(43.2, 52.9, { windows: 8 }), false)
    assert.equal(await replay(43.2, 52.9, { reduced: true }), false)
    assert.equal(await replay(43.2, 52.9, { backend: 'WebGPU' }), false)
    assert.equal(await replay(43.2, 52.9, { third: 12 }), false)
    assert.equal(await replay(60, 40, { third: 55 }), false)
    assert.equal(await replay(32, 57.8), false)
    assert.equal(await replay(43.2, 51), false)
    assert.equal(await replay(62.1, 52.9), false)
})

test('WebGL cannot carry native pressure across a failed poll or a sampling window', async t => {
    t.mock.method(performance, 'now', () => 1000)
    const dt = 1000 / 60
    const reduced = []
    for (const mode of ['rejected', 'split', 'missed polls', 'fast display', 'third rejected']) {
        const { renderer, pipeline, tick } = previewFixture()
        pipeline.backend.getName = () => 'WebGL2'
        async function poll(ms) {
            pipeline.backend.waitForIdle = async () => {
                if (!ms) throw new Error('unavailable')
            }
            renderer._measurePreviewWork(pipeline, 1000 - ms)
            await Promise.resolve()
        }
        tick(dt, 8 + 9 * 20)
        const interval = mode === 'fast display' ? 1000 / 61 : dt
        tick(interval, 10)
        await poll(36)
        if (mode === 'split' || mode === 'missed polls') {
            tick(dt, 20)
            if (mode === 'missed polls') {
                for (let i = 0; i < 10; i++) {
                    await poll(0)
                    tick(dt, 20)
                }
            }
        } else {
            tick(interval, 3)
            if (mode === 'rejected') {
                await poll(0)
                tick(dt, 1)
            }
        }
        await poll(46)
        if (mode === 'third rejected') {
            tick(dt, 3)
            await poll(0)
        }
        tick(interval, 20 - renderer._previewTiming.frames)
        tick(dt, 20)
        if (pipeline.previewSize) reduced.push(mode)
    }
    assert.deepEqual(reduced, [])
})

test('adaptive preview keeps paper relief and downstream grading at output resolution', () => {
    const { renderer, pipeline, graph, tick } = previewFixture()
    const paper = {
        effectNamespace: 'filter', effectFunc: 'texture', program: 'paper', uniforms: { mode: 3 },
        inputs: { inputTex: 'image' }, outputs: { fragColor: 'print' },
    }
    const grade = {
        effectNamespace: 'filter', effectFunc: 'grade', program: 'grade',
        inputs: { inputTex: 'print' }, outputs: { fragColor: 'graded' },
    }
    graph.passes[1].inputs.src = 'graded'
    graph.passes.splice(1, 0, paper, grade)
    graph.textures.set('print', { width: 'screen', height: 'screen', format: 'rgba16f' })
    graph.textures.set('graded', { width: 'input', height: 'input', format: 'rgba16f' })
    const submitted = []
    pipeline.backend.executePass = pass => submitted.push(pass)
    tick(40)
    assert.ok(pipeline.previewSize)
    assert.ok(pipeline.backend.textures.get('image').width < pipeline.width)
    pipeline.updateGlobalUniforms(0.4, 0)
    for (const pass of [paper, grade]) {
        const texture = pipeline.backend.textures.get(pass.outputs.fragColor)
        assert.deepEqual([texture.width, texture.height], [1280, 720])
        pipeline.executeGraphPass(pass, 0.4)
        assert.deepEqual(submitted.at(-1).samplerTypes, pass === paper ? { u_sampler: 'default' } : undefined)
        assert.equal(pass.samplerTypes, undefined)
        const uniforms = submitted.at(-1).uniforms
        assert.deepEqual(uniforms.fullResolution, [1280, 720])
        assert.deepEqual(uniforms.resolution, [1280, 720])
        assert.equal(uniforms.renderScale, 1)
        assert.equal(pass.uniforms?.fullResolution, undefined)
    }
    pipeline.executeGraphPass(graph.passes.at(-1), 0.4, new Set())
    assert.equal(submitted.at(-1).samplerTypes, undefined)
    assert.ok(pipeline.globalUniforms.resolution[0] < pipeline.width)
    renderer.stop()
    assert.equal(pipeline.previewSize, null)
    assert.equal(pipeline.backend.textures.get('image').width, pipeline.width)
    pipeline.executeGraphPass(paper, 0.4)
    assert.equal(submitted.at(-1).samplerTypes, undefined)
    paper.inputs.extra = 'image'
    assert.equal(pipeline._canScalePreview(), false)
    delete paper.inputs.extra
    grade.inputs.inputTex = 'image'
    assert.equal(pipeline._canScalePreview(), false)
    grade.inputs.inputTex = 'print'
    paper.uniforms.mode = 4
    assert.equal(pipeline._canScalePreview(), false)
    paper.uniforms.mode = 3
    grade.effectFunc = 'bloom'
    assert.equal(pipeline._canScalePreview(), false)
    grade.effectFunc = 'grade'
    paper.inputs.inputTex = 'inputTex'
    assert.equal(pipeline._canScalePreview(), false)
})
