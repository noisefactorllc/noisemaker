import assert from 'node:assert/strict'
import test from 'node:test'

import { configureWebGPUCanvas, resolveColorOutput } from '../src/runtime/color-output.js'
import { AudioState, MidiState } from '../src/runtime/external-input.js'
import {
    createIsolatedEnumStore,
    mergeIntoIsolatedEnumStore,
    withEnumsStore,
} from '../src/lang/enums.js'
import { isStarterOp, registerStarterOps, withStarterOps } from '../src/lang/validator.js'
import { createNoisemakerPipeline } from '../src/index.js'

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
