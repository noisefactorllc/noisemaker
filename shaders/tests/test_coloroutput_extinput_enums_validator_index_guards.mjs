import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { configureWebGPUCanvas, resolveColorOutput } from '../src/runtime/color-output.js'
import { AudioState, MidiState } from '../src/runtime/external-input.js'
import enums, {
    createIsolatedEnumStore,
    mergeIntoEnums,
    mergeIntoIsolatedEnumStore,
    withEnumsStore,
} from '../src/lang/enums.js'
import { isStarterOp, registerStarterOps, withStarterOps } from '../src/lang/validator.js'
import { createNoisemakerPipeline } from '../src/index.js'

test('enum copies keep the original array extent and skip deleted own entries', () => {
    const source = () => ({ __proto__: { late: 9 }, get early() { delete this.late; return 1 }, late: 2 })
    assert.deepEqual(createIsolatedEnumStore(source()).frozen, { early: 1 })
    assert.deepEqual(mergeIntoIsolatedEnumStore(createIsolatedEnumStore(), source()), { early: 1 })
    const items = [1, 2]
    Object.defineProperty(items, 0, { get() { items.length = 1; return 1 } })
    assert.deepEqual(createIsolatedEnumStore({ items }).frozen.items, [1, undefined])
})

test('enum namespaces initialized from a shared source remain independent', () => {
    const store = createIsolatedEnumStore()
    const shared = { first: 1 }
    mergeIntoIsolatedEnumStore(store, { left: shared, right: shared })
    const result = mergeIntoIsolatedEnumStore(store, { left: { extra: 2 } })
    assert.deepEqual(result.left, { first: 1, extra: 2 })
    assert.deepEqual(result.right, { first: 1 })
})

test('throwing enum inputs cannot leave partial choices for the next merge', async () => {
    const source = { ns: { added: 2 }, get late() { throw new Error('invalid enum') } }
    const base = { ns: { first: 1 } }
    const isolated = createIsolatedEnumStore(base)
    const active = createIsolatedEnumStore(base)
    assert.throws(() => mergeIntoIsolatedEnumStore(isolated, source), /invalid enum/)
    await assert.rejects(withEnumsStore(active, () => mergeIntoEnums(source)), /invalid enum/)
    for (const store of [isolated, active]) {
        assert.deepEqual(store.mutable, base)
        assert.deepEqual(store.frozen, base)
        assert.deepEqual(mergeIntoIsolatedEnumStore(store, { final: 3 }), { ...base, final: 3 })
    }
})

test('enum activation and isolated merges use the validated store fields', () => {
    let mutableReads = 0, frozenReads = 0
    const base = createIsolatedEnumStore({ ok: 1 })
    const store = {
        get mutable() { mutableReads++; return base.mutable },
        get frozen() { frozenReads++; return base.frozen },
        set frozen(value) { base.frozen = value }
    }
    const before = enums
    withEnumsStore(store, () => assert.equal(enums, base.frozen))
    assert.equal(enums, before)
    assert.deepEqual([mutableReads, frozenReads], [1, 1])
    assert.equal(mergeIntoIsolatedEnumStore(store, { added: 2 }), base.frozen)
    assert.deepEqual([mutableReads, frozenReads], [2, 1])
})

test('audio ignores foreign bigint views and inherited input samples', () => {
    const state = new AudioState()
    state.setSpectrum([255])
    state.setWaveform([0])
    state.setSpectrum(runInNewContext('new BigInt64Array([1n])'))
    state.setWaveform(runInNewContext('new BigUint64Array([1n])'))
    assert.equal(state.spectrum[0], 1)
    assert.equal(state.waveform[0], 0)
    const sparse = new Array(1)
    Object.setPrototypeOf(sparse, { 0: 255 })
    state.setSpectrum(sparse)
    state.setWaveform(sparse)
    assert.equal(state.spectrum[0], 0)
    assert.equal(state.waveform[0], 0.5)
})

test('audio ignores out-of-bounds and detached views but honors empty views', () => {
    const audio = new AudioState()
    const fixed = runInNewContext('new Uint8Array(new ArrayBuffer(8, { maxByteLength: 8 }), 2, 4)')
    fixed.buffer.resize(1)
    const detached = new Uint8Array(4)
    structuredClone(detached.buffer, { transfer: [detached.buffer] })
    audio.setSpectrum([255])
    audio.setWaveform([0])
    for (const invalid of [fixed, detached]) {
        audio.setSpectrum(invalid)
        audio.setWaveform(invalid)
        assert.equal(audio.spectrum[0], 1)
        assert.equal(audio.waveform[0], 0)
    }
    audio.setSpectrum(new Uint8Array(0))
    audio.setWaveform(new Uint8Array(0))
    assert.equal(audio.spectrum[0], 0)
    assert.equal(audio.waveform[0], 0.5)
})

test('audio and MIDI do not read a shadowed buffer detached property', () => {
    const data = runInNewContext('new Uint8Array([0xd0, 23])')
    Object.defineProperty(data.buffer, 'detached', { get() { throw new Error('shadow detached') } })
    const audio = new AudioState()
    const midi = new MidiState()
    audio.setSpectrum(data)
    midi.handleMessage(data)
    assert.equal(audio.spectrum[0], Math.fround(0xd0 / 255))
    assert.equal(midi.getChannel(1).pressure, 23)
})

test('numeric audio and MIDI views use their actual buffer and extent', () => {
    const data = new Uint8Array([0xd0, 23])
    Object.defineProperties(data, {
        buffer: { get() { throw new Error('shadow buffer') } },
        length: { get() { throw new Error('shadow length') } },
    })
    const midi = new MidiState()
    const audio = new AudioState()
    midi.handleMessage(data)
    audio.setSpectrum(data)
    assert.equal(midi.getChannel(1).pressure, 23)
    assert.equal(audio.spectrum[0], Math.fround(0xd0 / 255))
})

test('MIDI aggregate and source state use the same validated message bytes', () => {
    const state = new MidiState()
    let reads = 0
    const message = [0xd0, 42]
    Object.defineProperty(message, 1, { get() { return ++reads === 1 ? 42 : 9 } })
    state.handleMessage(message)
    assert.equal(reads, 1)
    assert.equal(state.getChannel(1).pressure, 42)
    assert.equal(state._unscopedState.getChannel(1).pressure, 42)
})

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc) {
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

test('color-output rejects Array options and Array WebGPU configurations', () => {
    const env = { matchMedia: () => ({ matches: true }) }
    const makeCtx = () => ({
        configured: null,
        configure(cfg) {
            this.configured = cfg
        },
        getConfiguration() {
            return this.configured
        },
    })

    const ctx1 = makeCtx()
    const arrayOpts = Object.assign([], { requested: 'display-p3', env })
    assert.equal(configureWebGPUCanvas(ctx1, { format: 'bgra8unorm' }, arrayOpts).colorOutput, 'srgb')

    const ctx2 = makeCtx()
    const arrayCfg = Object.assign([], { format: 'bgra8unorm' })
    assert.equal(
        configureWebGPUCanvas(ctx2, arrayCfg, { requested: 'display-p3', env }).colorOutput,
        'srgb'
    )

    assert.equal(resolveColorOutput({
        requested: 'display-p3', backend: 'webgpu', env, context: makeCtx(), configuration: arrayCfg,
    }), 'srgb')

    const ctx3 = makeCtx()
    const arrayResolveOpts = Object.assign([], {
        requested: 'display-p3',
        backend: 'webgpu',
        env,
        context: ctx3,
        configuration: { format: 'bgra8unorm' },
    })
    assert.equal(resolveColorOutput(arrayResolveOpts), 'srgb')
})

test('external-input guards Array selectors/options and sparse MIDI/inventory arrays under Array.prototype pollution', () => {
    const midi = new MidiState()
    midi.registerPort({ id: 'p1', name: 'Synth' })
    assert.equal(midi.getPortState(Object.assign([], { id: 'p1' })), midi)

    midi.handleMessage([0x91, 60, 100])
    assert.equal(midi.getZoneVoice(Object.assign([], { zone: 0 })), null)

    withArrayPrototypePollution({ 0: 0xf8 }, () => {
        const sparseClock = new Array(1)
        midi.handleMessage(sparseClock)
    })
    assert.equal(midi.clockCount, 0)

    withArrayPrototypePollution({ 0: { id: 'leaked', name: 'Leaked', connected: true } }, () => {
        midi.setPortInventory(new Array(1))
    })
    assert.equal(midi._portInventory.has('Leaked'), false)

    const audio = new AudioState()
    withArrayPrototypePollution({ 0: { id: 'd0', name: 'LeakedMic', connected: true } }, () => {
        audio.setDeviceInventory(new Array(1))
    })
    assert.equal(audio._deviceInventory.has('LeakedMic'), false)
})

test('lang/enums guards sparse arrays during deepClone and requires own mutable/frozen store fields', () => {
    const sparseValues = new Array(2)
    sparseValues[1] = 'ok'
    let store
    withArrayPrototypePollution({ 0: 'leaked' }, () => {
        store = createIsolatedEnumStore({ sample: { values: sparseValues } })
    })
    assert.equal(store.frozen.sample.values[0], undefined)
    assert.equal(store.frozen.sample.values[1], 'ok')

    const protoStore = Object.create({ mutable: {}, frozen: {} })
    assert.equal(mergeIntoIsolatedEnumStore(protoStore, { a: { value: 1 } }), null)
    assert.throws(
        () => withEnumsStore(protoStore, () => {}),
        TypeError
    )
})

test('lang/validator registerStarterOps skips sparse holes under Array.prototype pollution', () => {
    const isolated = new Set()
    withStarterOps(isolated, () => {
        withArrayPrototypePollution({ 0: 'leakedStarter' }, () => {
            const sparseNames = new Array(2)
            sparseNames[1] = 'synth.okStarter'
            registerStarterOps(sparseNames)
        })
        assert.equal(isStarterOp('leakedStarter'), false)
        assert.equal(isStarterOp('synth.okStarter'), true)
    })
})

test('createNoisemakerPipeline rejects Array canvas input', async () => {
    const arrayCanvas = Object.assign([], { width: 64, height: 64 })
    await assert.rejects(
        () => createNoisemakerPipeline(arrayCanvas, 'search synth\nnoise().write(o0)'),
        (err) => err instanceof TypeError && /canvas must be a non-null object/.test(err.message)
    )
})
