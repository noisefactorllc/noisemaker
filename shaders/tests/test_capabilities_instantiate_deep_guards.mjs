import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {
    capabilityUseOf,
    createCapabilityRegistry,
    dependencyGlobals,
    dependencyTextures,
    markProgramCamera,
    providerContext,
    resolvePortableCapabilities,
    setCapabilityUse,
    usesProgramCamera,
} from '../src/portable/capabilities.js'
import {
    abortPortableEffect,
    composeCatalogCapabilities,
    instantiatePortableEffect,
} from '../src/portable/instantiate.js'

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(proto, key)])
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const desc = descriptors[key]
        const isPropDesc = desc && typeof desc === 'object' && !ArrayBuffer.isView(desc) &&
            (Object.hasOwn(desc, 'get') || Object.hasOwn(desc, 'set') || Object.hasOwn(desc, 'value'))
        Object.defineProperty(proto, key, isPropDesc
            ? { configurable: true, ...desc }
            : { value: desc, writable: true, enumerable: false, configurable: true })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const entry = saved[i]
            const key = entry[0]
            const prev = entry[1]
            if (prev === undefined) {
                delete proto[key]
            } else {
                Object.defineProperty(proto, key, prev)
            }
        }
    }
}

function makeHostileArray(lengthValue) {
    return new Proxy([], {
        get(target, prop, receiver) {
            if (prop === 'length') return lengthValue
            if (prop === '0') throw new Error(`unbounded loop accessed index 0 on length=${String(lengthValue)}`)
            return Reflect.get(target, prop, receiver)
        },
        getOwnPropertyDescriptor(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop probed index 0 on length=${String(lengthValue)}`)
            return Reflect.getOwnPropertyDescriptor(target, prop)
        },
        has(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop checked index 0 on length=${String(lengthValue)}`)
            return Reflect.has(target, prop)
        },
    })
}

const SAMPLE_DESCRIPTOR = {
    id: 'test/cap',
    version: 1,
    uploadOrientation: 'flipY',
    methods: ['ping'],
    dependencies: { parameters: ['p'], resources: ['t'] },
    bindings: { parameters: { p: {} }, textures: { t: {} } },
}

test('capabilities.js: rejects cross-realm ArrayBuffer views and Infinity-length Proxy arrays without probing index 0', () => {
    const foreignView = vm.runInNewContext('const a = new Float32Array(2); a.id = "test/cap"; a.version = 1; a.create = () => ({}); a.get = () => null; a.dependencies = ["a"]; a.uploadOrientation = "none"; a')
    const reg = createCapabilityRegistry()
    assert.throws(() => reg.register(foreignView))
    assert.throws(() => resolvePortableCapabilities({}, foreignView), TypeError)
    assert.throws(() => setCapabilityUse(foreignView, { dependencies: [] }), TypeError)
    assert.throws(() => setCapabilityUse({}, foreignView), TypeError)
    assert.equal(capabilityUseOf(foreignView), null)
    assert.throws(() => markProgramCamera(foreignView), TypeError)
    assert.equal(usesProgramCamera(foreignView), false)
    assert.throws(() => providerContext(foreignView, {}), TypeError)

    const ctx = providerContext({ updateTexture(n, s, o) { return o } }, foreignView)
    assert.deepEqual(ctx.updateTexture('a', {}, undefined), { orientation: 'flipY' })

    const infRes = resolvePortableCapabilities({ capabilities: makeHostileArray(Infinity) }, reg)
    assert.deepEqual(infRes.resolved, [])

    const fakeReg = {
        get() { return null },
        versions() { return makeHostileArray(Infinity) },
    }
    const infVers = resolvePortableCapabilities({ capabilities: [{ id: 'x/y', version: 1 }] }, fakeReg)
    assert.equal(infVers.diagnostics[0].code, 'missing-provider')

    assert.throws(() => setCapabilityUse({}, { dependencies: makeHostileArray(Infinity) }), TypeError)
    assert.deepEqual(dependencyGlobals({ bindings: { parameters: { p: 'u' } } }, { dependencies: { parameters: makeHostileArray(Infinity) } }), [])
    assert.deepEqual(dependencyTextures({ bindings: { textures: { t: 'tex' } } }, { dependencies: { resources: makeHostileArray(Infinity) } }), [])
})

test('capabilities.js: survives Array.prototype and Object.prototype pollution across registry and resolution', () => {
    const reg = createCapabilityRegistry()
    let versions
    let listed
    let deps
    let texDeps
    let useTarget
    withPrototypePollutionSync(Object.prototype, {
        create() { return {} },
        uploadOrientation: 'none',
    }, () => {
        assert.throws(() => reg.register({ id: 'test/cap', version: 1, descriptor: SAMPLE_DESCRIPTOR }))
        const pctx = providerContext({ updateTexture(n, s, o) { return o } }, {})
        assert.deepEqual(pctx.updateTexture('a', {}, undefined), { orientation: 'flipY' })
    })

    reg.register({
        id: 'test/cap',
        version: 1,
        descriptor: SAMPLE_DESCRIPTOR,
        create: () => ({ methods: { ping: () => 42 } }),
    })

    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        filter() { throw new Error('Array.prototype.filter poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'poison' } },
    }, () => {
        versions = reg.versions('test/cap')
        listed = reg.list()
        deps = dependencyGlobals({ bindings: { parameters: { p: 'u_p' } } }, SAMPLE_DESCRIPTOR)
        texDeps = dependencyTextures({ bindings: { textures: { t: 't0' } } }, SAMPLE_DESCRIPTOR)
        useTarget = {}
        setCapabilityUse(useTarget, { dependencies: ['u_p'], resources: ['t0'] })
    })
    assert.deepEqual(versions, [1])
    assert.equal(listed.length, 1)
    assert.deepEqual(deps, ['u_p'])
    assert.deepEqual(texDeps, ['t0'])
    assert.deepEqual(capabilityUseOf(useTarget), { dependencies: ['u_p'], resources: ['t0'] })
})

test('instantiate.js: rejects cross-realm ArrayBuffer views, Infinity Proxy error.diagnostics/methods, and survives Array.prototype/Object.prototype pollution', () => {
    const foreignDef = vm.runInNewContext('const a = new Float32Array(2); a.namespace = "user"; a.name = "bad"; a')
    assert.throws(() => instantiatePortableEffect({ definition: foreignDef, shaders: {} }))
    assert.throws(() => composeCatalogCapabilities(foreignDef))

    const regInfErr = createCapabilityRegistry()
    regInfErr.register({
        id: 'test/inf',
        version: 1,
        descriptor: { id: 'test/inf', version: 1 },
        create() {
            const err = new Error('boom')
            err.diagnostics = makeHostileArray(Infinity)
            throw err
        },
    })
    assert.throws(() => instantiatePortableEffect({
        definition: {
            name: 'InfErr',
            func: 'infErr',
            namespace: 'user',
            globals: {},
            passes: [],
            capabilities: [{ id: 'test/inf', version: 1 }],
        },
        shaders: {},
    }, { capabilities: regInfErr }), (err) => {
        assert.doesNotMatch(err.message, /unbounded loop/)
        return true
    })

    const regGood = createCapabilityRegistry()
    let destroyed = 0
    let aborted = false
    regGood.register({
        id: 'test/ok',
        version: 1,
        descriptor: { id: 'test/ok', version: 1, methods: ['ping'] },
        create({ signal }) {
            signal.addEventListener('abort', () => { aborted = true })
            return {
                onInit() {},
                onUpdate() { return { gain: 1 } },
                onDestroy() { destroyed += 1 },
                methods: { ping: () => 'pong' },
            }
        },
    })

    const badLifecycleReg = createCapabilityRegistry()
    badLifecycleReg.register({
        id: 'test/view',
        version: 1,
        descriptor: { id: 'test/view', version: 1 },
        create() {
            return vm.runInNewContext('new Float32Array(2)')
        },
    })
    assert.throws(() => instantiatePortableEffect({
        definition: {
            name: 'ViewLc',
            func: 'viewLc',
            namespace: 'user',
            globals: {},
            passes: [],
            capabilities: [{ id: 'test/view', version: 1 }],
        },
        shaders: {},
    }, { capabilities: badLifecycleReg }))

    let effect
    let updateOut
    withPrototypePollutionSync(Object.prototype, {
        onInit: 'not-a-function',
        onUpdate: 'not-a-function',
    }, () => {
        effect = instantiatePortableEffect({
            definition: {
                name: 'OkFx',
                func: 'okFx',
                namespace: 'user',
                globals: {},
                passes: [],
                capabilities: [{ id: 'test/ok', version: 1 }],
            },
            shaders: {},
        }, { capabilities: regGood })
    })
    assert.equal(effect.ping(), 'pong')

    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        forEach() { throw new Error('Array.prototype.forEach poisoned') },
        flatMap() { throw new Error('Array.prototype.flatMap poisoned') },
        some() { throw new Error('Array.prototype.some poisoned') },
        reverse() { throw new Error('Array.prototype.reverse poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'poison' } },
    }, () => {
        effect.onInit()
        updateOut = effect.onUpdate({})
        effect.onDestroy()
        abortPortableEffect(effect)
    })
    assert.deepEqual(updateOut, { gain: 1 })
    assert.equal(destroyed, 1)
    assert.equal(aborted, true)
})
