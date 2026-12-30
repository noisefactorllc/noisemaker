import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {
    GpuMemoryBudget,
    GpuMemoryBudgetError,
    computeStagingBufferBytes,
    computeTextureBytes,
    measurePipelineBytes,
} from '../src/runtime/gpu-memory-budget.js'
import {
    DISPLAY_P3,
    SRGB,
    configureWebGL2Canvas,
    configureWebGL2ColorOutput,
    configureWebGPUCanvas,
    configureWebGPUColorOutput,
    displaySupportsP3,
    gamutQuery,
    resolveColorOutput,
    restoreWebGL2Canvas,
    webgpuConfiguredColorSpace,
} from '../src/runtime/color-output.js'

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

test('gpu-memory-budget.js: rejects cross-realm ArrayBuffer views and Infinity-length Proxy arrays without probing index 0', () => {
    const foreignView = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.width = 4; a.height = 4; a.format = "rgba8";
        a.id = "t0"; a.category = "target"; a.bytes = 64;
        a.limitBytes = 1024; a.requiredBytes = 99;
        a.allocate = () => ({ ok: true });
        a.backend = { textures: new Map([["t0", a]]) };
        a;
    `)
    assert.throws(() => computeTextureBytes(foreignView), TypeError)
    assert.throws(() => computeStagingBufferBytes(foreignView), TypeError)
    const err = new GpuMemoryBudgetError('boom', foreignView)
    assert.equal(err.requiredBytes, 0)
    const budget = new GpuMemoryBudget(foreignView)
    assert.equal(budget.limitBytes, Infinity)
    assert.throws(() => budget.reserve(foreignView), TypeError)
    assert.throws(() => budget.transaction([], foreignView), TypeError)
    const measured = measurePipelineBytes(foreignView, foreignView)
    assert.equal(measured.totalBytes, 0)

    const b2 = new GpuMemoryBudget({ limitBytes: 4096 })
    assert.equal(b2.releaseMany(makeHostileArray(Infinity)), 0)
    assert.throws(() => b2.reserve(makeHostileArray(Infinity)), RangeError)
    assert.throws(() => b2.transaction(makeHostileArray(Infinity), { allocate: () => 1 }), RangeError)
    const txRes = b2.transaction([], { releaseIds: makeHostileArray(Infinity), allocate: () => 'ok' })
    assert.equal(txRes, 'ok')
})

test('gpu-memory-budget.js: survives Array.prototype and Object.prototype pollution across reserve, release, transaction, and measurePipelineBytes', () => {
    const budget = new GpuMemoryBudget({ limitBytes: 4096 })
    let entriesOut
    let idsOut
    let txOut
    let measured
    let releasedBytes
    withPrototypePollutionSync(Object.prototype, {
        then() { throw new Error('Object.prototype.then polluted') },
        backend: { textures: new Map([['spoof', { width: 4, height: 4, format: 'rgba8' }]]) },
    }, () => {
        txOut = budget.transaction(
            [{ id: 'a', category: 'target', bytes: 64, owner: 'o1' }],
            { allocate: () => ({ ok: true }), commit: (v) => v }
        )
        assert.equal(measurePipelineBytes({}).totalBytes, 0)
    })
    assert.deepEqual(txOut, { ok: true })

    const texMap = new Map([
        ['t0', { width: 2, height: 2, format: 'rgba8', handle: {} }],
    ])
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'poison' } },
    }, () => {
        budget.reserve({ id: 'b', category: 'object', bytes: 128, owner: 'o1' })
        idsOut = budget.ids()
        entriesOut = budget.entries()
        measured = measurePipelineBytes({
            backend: {
                textures: texMap,
            },
        })
        releasedBytes = budget.releaseOwner('o1')
    })
    assert.deepEqual(idsOut, ['a', 'b'])
    assert.equal(entriesOut.length, 2)
    assert.equal(measured.totalBytes, 16)
    assert.equal(releasedBytes, 192)
})

test('color-output.js: rejects cross-realm ArrayBuffer views and survives Object.prototype and Array.prototype pollution', () => {
    const foreignView = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.matchMedia = () => ({ matches: true });
        a.configure = () => {};
        a.getConfiguration = () => ({ colorSpace: "display-p3", format: "rgba16float", toneMapping: { mode: "extended" } });
        a.drawingBufferColorSpace = "display-p3";
        a.drawingBufferFormat = 0x881A;
        a.drawingBufferStorage = () => {};
        a.getExtension = () => ({});
        a.requested = "display-p3";
        a.backend = "webgl2";
        a.gl = a;
        a;
    `)
    assert.equal(gamutQuery(foreignView), null)
    assert.equal(displaySupportsP3(foreignView), false)
    assert.equal(webgpuConfiguredColorSpace(foreignView), SRGB)
    assert.equal(configureWebGPUColorOutput(foreignView, { device: {} }), SRGB)
    assert.equal(configureWebGPUCanvas(foreignView, { device: {} }, foreignView).colorOutput, SRGB)
    assert.equal(configureWebGL2ColorOutput(foreignView), SRGB)
    assert.equal(configureWebGL2Canvas(foreignView, foreignView), SRGB)
    assert.equal(resolveColorOutput(foreignView), SRGB)

    withPrototypePollutionSync(Object.prototype, {
        matchMedia: () => ({ matches: true }),
        matches: true,
        configure() {},
        getConfiguration: () => ({ colorSpace: DISPLAY_P3, format: 'rgba16float', toneMapping: { mode: 'extended' } }),
        colorSpace: DISPLAY_P3,
        format: 'rgba16float',
        toneMapping: { mode: 'extended' },
        mode: 'extended',
        drawingBufferColorSpace: DISPLAY_P3,
        drawingBufferFormat: 0x881A,
        drawingBufferStorage() {},
        getExtension: () => ({}),
    }, () => {
        assert.equal(displaySupportsP3({}), false)
        assert.equal(displaySupportsP3({ matchMedia: () => ({}) }), false)
        assert.equal(webgpuConfiguredColorSpace({}), SRGB)
        assert.equal(configureWebGPUColorOutput({}, { device: {} }), SRGB)
        assert.equal(configureWebGL2ColorOutput({}), SRGB)
        assert.equal(configureWebGL2Canvas({}, { requested: DISPLAY_P3, env: { matchMedia: () => ({ matches: true }) } }), SRGB)
        restoreWebGL2Canvas({})
    })

    let gpuRes
    let lastCfg = null
    const mockCtx = {
        configure(cfg) { lastCfg = cfg },
        getConfiguration() { return lastCfg },
    }
    const mockEnv = { matchMedia: () => ({ matches: true }) }
    withPrototypePollutionSync(Array.prototype, {
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
    }, () => {
        gpuRes = configureWebGPUCanvas(
            mockCtx,
            { device: {}, format: 'bgra8unorm', usage: 0x10 },
            { requested: DISPLAY_P3, toneMapping: 'extended', env: mockEnv }
        )
    })
    assert.equal(gpuRes.colorOutput, DISPLAY_P3)
})
