import assert from 'node:assert/strict'
import test from 'node:test'

import {
    createLegacyEdition,
    isLegacy1xEdition,
    registerLegacyEffectInEdition,
    resolveShadersPragmaSource,
    withLegacyEdition,
} from '../src/runtime/shaders-pragma.js'
import { writeUniformAliases } from '../src/runtime/uniform-aliases.js'
import {
    GpuMemoryBudget,
    GpuMemoryBudgetError,
    computeStagingBufferBytes,
    computeTextureBytes,
    measurePipelineBytes,
} from '../src/runtime/gpu-memory-budget.js'
import {
    binderSignal,
    compileSignal,
    evaluateSignal,
    hasTimeSignal,
    isSceneSignal,
    statefulNodes,
} from '../src/scene/signals.js'

test('shaders-pragma.js rejects array options/providers/effects and inherited provider hooks', () => {
    assert.equal(isLegacy1xEdition(Object.assign([], { shaders: '1.0' })), false)

    const fromArrayOpts = resolveShadersPragmaSource('1.0', Object.assign([], { legacyShadersOrigin: 'https://evil.example' }))
    assert.equal(fromArrayOpts.kind, 'cdn')
    assert.equal(fromArrayOpts.baseUrl, 'https://shaders.noisedeck.app/1.0')

    const fromArrayProvider = resolveShadersPragmaSource('1.0', {
        legacyShadersProvider: Object.assign([], { '1.0': 'https://evil.example' }),
    })
    assert.equal(fromArrayProvider.kind, 'cdn')

    class ProtoProvider {
        loadEffect() {
            return 'proto-loader'
        }
        effectBundleUrl() {
            return 'https://host.example/proto.js'
        }
    }
    Object.assign(ProtoProvider.prototype, {
        baseUrl: 'https://inherited.example/1.0',
        manifestUrl: 'https://inherited.example/1.0/manifest.json',
        manifest: { 'synth/noise': { starter: true } },
    })
    const protoProvider = Object.assign(new ProtoProvider(), { baseUrl: 'https://host.example/1.0' })
    const resolvedHost = resolveShadersPragmaSource('1.0', {
        legacyShadersProvider: { '1.0': protoProvider },
    })
    assert.equal(resolvedHost.kind, 'host-provider')
    assert.equal(resolvedHost.baseUrl, 'https://host.example/1.0')
    assert.equal(resolvedHost.manifestUrl, 'https://host.example/1.0/effects/manifest.json')
    assert.equal(resolvedHost.manifest, null)
    assert.equal(typeof resolvedHost.loadEffect, 'function')
    assert.equal(resolvedHost.loadEffect(), 'proto-loader')
    assert.equal(resolvedHost.effectBundleUrl('synth', 'noise'), 'https://host.example/proto.js')

    const edition = createLegacyEdition('1.0', resolvedHost)
    const userEffects = new Map([['user/custom', { name: 'custom', instance: { func: 'custom', globals: {} } }]])
    const sawUserFromArrayOpts = withLegacyEdition(
        edition,
        () => edition.effects.has('user.custom'),
        Object.assign([], { userEffects })
    )
    assert.equal(sawUserFromArrayOpts, false)

    assert.throws(
        () => registerLegacyEffectInEdition(edition, Object.assign([], { namespace: 'synth', name: 'x', instance: {} })),
        TypeError
    )
    assert.throws(
        () => registerLegacyEffectInEdition(edition, { namespace: 'synth', name: 'x', instance: [] }),
        TypeError
    )
})

test('uniform-aliases.js rejects array pass, uniforms, and options', () => {
    const arrayPass = Object.assign([], { uniformAliases: { a: 'p' }, uniforms: {} })
    assert.equal(writeUniformAliases(arrayPass, 'p', 'p', 1), false)

    const arrayUniforms = []
    assert.equal(writeUniformAliases({ uniformAliases: { a: 'p' }, uniforms: arrayUniforms }, 'p', 'p', 1), false)
    assert.equal(Object.hasOwn(arrayUniforms, 'a'), false)

    const uniforms = {}
    const arrayOpts = Object.assign([], { shouldSkip: () => true })
    assert.equal(writeUniformAliases({ uniformAliases: { a: 'p' }, uniforms }, 'p', 'p', 42, arrayOpts), true)
    assert.equal(uniforms.a, 42)
})

test('uniform aliases ignore reserved getters and read an own skip callback once', () => {
    const options = Object.create({ shouldSkip: () => true })
    Object.defineProperty(options, 'shouldSkip', {
        configurable: true,
        get() {
            delete this.shouldSkip
            return () => false
        }
    })
    const pass = { uniforms: {}, uniformAliases: { target: 'p' } }
    assert.equal(writeUniformAliases(pass, 'p', 'p', 2, options), true)
    assert.equal(pass.uniforms.target, 2)
    Object.defineProperty(pass.uniformAliases, 'constructor', {
        enumerable: true, get() { throw new Error('reserved alias read') }
    })
    assert.equal(writeUniformAliases(pass, 'p', 'p', 3), true)
    assert.deepEqual(pass.uniforms, { target: 3 })
})

test('budget reservation, staging and release use only the initial batch', () => {
    const growing = (first, extra) => {
        const list = []
        Object.defineProperty(list, 0, { get() { list.push(extra); return first } })
        return list
    }
    const a = { id: 'a', category: 'object', bytes: 4 }
    const b = { ...a, id: 'b' }
    for (const staged of [false, true]) {
        const budget = new GpuMemoryBudget()
        if (staged) budget.transaction(growing(a, b), { allocate() {} })
        else budget.reserve(growing(a, b))
        assert.equal(budget.liveBytes, 4)
        budget.reserve(b)
        assert.equal(budget.releaseMany(growing('a', 'b')), 4)
        assert.equal(budget.has('b'), true)
    }
})

test('budget transactions invoke the supplied callbacks even when call is shadowed', async () => {
    for (const method of ['transaction', 'transactionAsync']) {
        const budget = new GpuMemoryBudget()
        const failure = new Error('commit failed')
        let rolledBack
        const callbacks = {
            allocate() {
                assert.equal(this, callbacks)
                return 'handle'
            },
            commit(handle) {
                assert.equal(this, callbacks)
                assert.equal(handle, 'handle')
                throw failure
            },
            rollback(error) {
                assert.equal(this, callbacks)
                rolledBack = error
            },
        }
        for (const callback of Object.values(callbacks)) {
            Object.defineProperty(callback, 'call', { value: null })
        }
        const records = [{ id: 'tex', category: 'object', bytes: 4 }]
        await assert.rejects(async () => budget[method](records, callbacks), error => error === failure)
        assert.equal(rolledBack, failure)
        assert.equal(budget.liveBytes, 0)
    }
})

test('budget release ignores an array iterator and measurement preserves the map receiver', () => {
    const budget = new GpuMemoryBudget()
    budget.reserve({ id: 'a', category: 'object', bytes: 4 })
    const ids = ['a']
    Object.defineProperty(ids, Symbol.iterator, { get() { throw new Error('not needed') } })
    assert.equal(budget.releaseMany(ids), 4)
    const textures = new Map([['a', { handle: {}, width: 2, height: 2, format: 'rgba8' }]])
    function entries() { return Map.prototype.entries.call(this) }
    Object.defineProperty(entries, 'call', { value: null })
    textures.entries = entries
    assert.equal(measurePipelineBytes({ backend: { textures } }).totalBytes, 16)
})

test('budget release reads the iterable method only once', () => {
    const budget = new GpuMemoryBudget()
    budget.reserve({ id: 'a', category: 'object', bytes: 4 })
    let reads = 0
    const ids = { get [Symbol.iterator]() { reads++; return function* () { yield 'a' } } }
    assert.equal(budget.releaseMany(ids), 4)
    assert.equal(reads, 1)
    budget.reserve({ id: 'b', category: 'object', bytes: 4 })
    const callable = () => {}
    callable[Symbol.iterator] = function* () { yield 'b' }
    assert.equal(budget.releaseMany(callable), 4)
})

test('signal traversal respects original dependency bounds', () => {
    const values = []
    Object.defineProperty(values, 0, { get() { values.push({ type: 'SceneSignal', op: 'time', args: [] }); return 1 } })
    assert.equal(hasTimeSignal(values), false)
    const nodes = []
    const state = id => ({ type: 'SceneSignal', op: 'stateful', args: [id] })
    const first = state('a')
    Object.defineProperty(nodes, 0, { get() { nodes.push(state('b')); return first } })
    assert.deepEqual(statefulNodes(nodes), [first])
})

test('stateful traversal uses the validated arguments for dependencies and id', () => {
    let reads = 0
    const signal = { type: 'SceneSignal', op: 'stateful', get args() { reads++; return ['id'] } }
    assert.deepEqual(statefulNodes([signal]), [signal])
    assert.equal(reads, 1)
})

test('stateful traversal retains the first id read during dependency collection', () => {
    let reads = 0
    const args = []
    Object.defineProperty(args, 0, { get() { return ++reads === 1 ? 'a' : 'b' } })
    const a = { type: 'SceneSignal', op: 'stateful', args }
    const b = { type: 'SceneSignal', op: 'stateful', args: ['b'] }
    assert.deepEqual(statefulNodes([a, b]), [a, b])
    assert.equal(reads, 1)
})

test('gpu-memory-budget.js rejects array specs/options/records and inherited transaction callbacks', async () => {
    assert.throws(() => computeTextureBytes(Object.assign([], { width: 4, height: 4, format: 'rgba8' })), TypeError)
    assert.throws(() => computeStagingBufferBytes(Object.assign([], { width: 4, height: 4, format: 'rgba8' })), TypeError)

    const err = new GpuMemoryBudgetError('boom', Object.assign([], { requiredBytes: 99, limitBytes: 10 }))
    assert.equal(err.requiredBytes, 0)
    assert.equal(err.limitBytes, 0)

    const budget = new GpuMemoryBudget(Object.assign([], { limitBytes: 10 }))
    assert.equal(budget.limitBytes, Infinity)

    assert.throws(
        () => budget.reserve([Object.assign([], { id: 'a', category: 'object', bytes: 8 })]),
        TypeError
    )

    assert.throws(
        () => budget.transaction([{ id: 'a', category: 'object', bytes: 8 }], Object.create({ allocate: () => 'ok' })),
        TypeError
    )
    assert.throws(
        () => budget.transaction([{ id: 'a', category: 'object', bytes: 8 }], Object.assign([], { allocate: () => 'ok' })),
        TypeError
    )
    await assert.rejects(
        () => budget.transactionAsync([{ id: 'a', category: 'object', bytes: 8 }], Object.create({ allocate: async () => 'ok' })),
        TypeError
    )

    const pipeline = {
        backend: {
            textures: new Map([['t0', { width: 3, height: 2, format: 'rgba8' }]]),
        },
    }
    const measured = measurePipelineBytes(pipeline, Object.assign([], { rowAlignment: 256 }))
    assert.equal(measured.totalBytes, 3 * 2 * 4)
})

test('scene/signals.js rejects array signals, inherited/array binders, and Object.prototype call names', () => {
    assert.equal(isSceneSignal(Object.assign([], { type: 'SceneSignal', op: 'time', args: [] })), false)

    const sig = binderSignal('item', 'index', { line: 1, col: 1 })
    assert.throws(
        () => evaluateSignal(sig, 0, new Map(), Object.create({ item: { index: 7 } })),
        (err) => err instanceof ReferenceError && err.code === 'ERR_SCENE_SIGNAL_TYPE'
    )
    assert.throws(
        () => evaluateSignal(sig, 0, new Map(), { item: Object.assign([], { index: 7 }) }),
        (err) => err instanceof ReferenceError && err.code === 'ERR_SCENE_SIGNAL_TYPE'
    )

    assert.throws(
        () => compileSignal(
            { type: 'Call', name: 'toString', args: [], kwargs: {}, loc: { line: 2, col: 3 } },
            () => 0,
            { loc: { line: 1, col: 1 } }
        ),
        (err) => err instanceof TypeError && err.code === 'ERR_SCENE_SIGNAL_TYPE'
    )
})
