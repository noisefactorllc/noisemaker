import test from 'node:test'
import assert from 'node:assert/strict'

import { errorText, packageProgram, startPackageRealm } from '../../demo/shaders/lib/portable-realm.js'
import { baselineForGpu, pinCaseErrors, withGpuBaseline } from '../scripts/pin-baselines.mjs'
import {
    evaluateParticleHeightmapComparison,
    matchesNearHost,
    selectParticleHeightmapNearPolicy,
} from '../../scripts/lib/particle-heightmap-near.mjs'

test('portable-realm.js validates startPackageRealm args, guards prototype backend lookup and malformed load/edits, and removes message listener on dispose', async (t) => {
    assert.throws(() => startPackageRealm(null), TypeError)
    assert.throws(() => startPackageRealm({}), TypeError)

    const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
    const listeners = new Map()
    const posted = []
    const parent = { postMessage: (msg, origin) => posted.push({ msg, origin }) }
    globalThis.location = { origin: 'https://example.test' }
    globalThis.window = {
        parent,
        dispatchEvent() {},
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set())
            listeners.get(type).add(fn)
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn)
        },
    }
    t.after(() => {
        if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow)
        else delete globalThis.window
        if (prevLocation) Object.defineProperty(globalThis, 'location', prevLocation)
        else delete globalThis.location
    })

    const ui = {
        programState: {
            on() {},
            getStructure: () => [],
            batch: (fn) => fn(),
            setValue() {},
        },
        setDsl() {},
        _syncControlValuesFromState() {},
    }
    const renderer = {
        backend: 'toString',
        stop() {},
        async dispose() {},
        async render() {},
    }

    startPackageRealm({
        renderer,
        ui,
        compileDsl: async () => {},
        setPaused: () => {},
        setPausedTime: () => {},
    })

    assert.equal(listeners.get('message')?.size, 1)
    assert.equal(posted[0].msg.type, 'ready')

    // Malformed load payload (non-array files) must emit a clean failed message instead of uncaught rejection.
    const [handler] = [...listeners.get('message')]
    handler({
        source: parent,
        origin: 'https://example.test',
        data: { source: 'portable-viewer', type: 'load', revision: 1, files: 'not-an-array', edits: [] },
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const failed = posted.find((entry) => entry.msg.type === 'failed')
    assert.ok(failed, 'expected failed message for malformed files payload')
    assert.equal(failed.msg.revision, 1)
    assert.match(failed.msg.error, /files/i)

    await globalThis.window.__portableRealm.dispose()
    assert.equal(listeners.get('message')?.size, 0, 'dispose must remove global message listener')
})

test('portable starter programs use one trimmed function identifier', () => {
    assert.match(packageProgram({ func: '  wave2  ' }, true), /\nwave2\(\)\.write\(o0\)/)
    assert.throws(() => packageProgram({ func: 'two words' }, true), /identifier/)
})

test('portable-realm.js rejects NUL bytes in packageProgram, rejects blank/NUL load file paths, and preserves BigInt suffix in errorText', async (t) => {
    assert.throws(() => packageProgram({ defaultProgram: 'search synth\0bad' }, false), /without NUL bytes|NUL/i)
    assert.throws(() => packageProgram({ func: 'bad\0fx' }, true), /without NUL bytes|NUL/i)
    assert.equal(errorText(42n), '42n')
    assert.equal(errorText({ diagnostics: [42n] }), '42n')

    const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
    t.after(() => {
        if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow)
        else delete globalThis.window
        if (prevLocation) Object.defineProperty(globalThis, 'location', prevLocation)
        else delete globalThis.location
    })

    for (const badPath of ['   ', 'definition\0.json']) {
        const listeners = new Map()
        const posted = []
        const parent = { postMessage: (msg, origin) => posted.push({ msg, origin }) }
        globalThis.location = { origin: 'https://example.test' }
        globalThis.window = {
            parent,
            dispatchEvent() {},
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, new Set())
                listeners.get(type).add(fn)
            },
            removeEventListener(type, fn) {
                listeners.get(type)?.delete(fn)
            },
        }
        startPackageRealm({
            renderer: { backend: 'glsl', stop() {}, async dispose() {}, async render() {} },
            ui: { programState: { on() {}, getStructure: () => [], batch: (fn) => fn(), setValue() {} }, setDsl() {}, _syncControlValuesFromState() {} },
            compileDsl: async () => {},
            setPaused: () => {},
            setPausedTime: () => {},
        })
        const [handler] = [...listeners.get('message')]
        handler({
            source: parent,
            origin: 'https://example.test',
            data: { source: 'portable-viewer', type: 'load', revision: 2, files: [[badPath, new Uint8Array([1])]], edits: {} },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
        const failed = posted.find((entry) => entry.msg.type === 'failed')
        assert.ok(failed, `expected failed message for invalid file path ${JSON.stringify(badPath)}`)
        assert.match(failed.msg.error, /without NUL bytes/)
        await globalThis.window.__portableRealm.dispose()
    }
})

test('portable-realm.js rejects array config objects, guards non-function host/UI/renderer methods, and ignores null-parent messages', async (t) => {
    const validUi = () => ({
        programState: {
            on() {},
            getStructure: () => [],
            batch: (fn) => fn(),
            setValue() {},
        },
    })
    assert.throws(
        () => startPackageRealm({ renderer: [], ui: validUi(), compileDsl: async () => {}, setPaused: () => {} }),
        TypeError,
    )
    assert.throws(
        () => startPackageRealm({
            renderer: {},
            ui: Object.assign([], { programState: validUi().programState }),
            compileDsl: async () => {},
            setPaused: () => {},
        }),
        TypeError,
    )
    assert.throws(
        () => startPackageRealm({
            renderer: {},
            ui: { programState: Object.assign([], { on() {}, getStructure: () => [] }) },
            compileDsl: async () => {},
            setPaused: () => {},
        }),
        TypeError,
    )

    const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
    const prevEvent = Object.getOwnPropertyDescriptor(globalThis, 'Event')
    t.after(() => {
        if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow)
        else delete globalThis.window
        if (prevLocation) Object.defineProperty(globalThis, 'location', prevLocation)
        else delete globalThis.location
        if (prevEvent) Object.defineProperty(globalThis, 'Event', prevEvent)
        else delete globalThis.Event
    })

    globalThis.location = { origin: 'https://example.test' }

    // Missing and non-function (= 1) host methods on parent/window/renderer must not throw
    for (const hostStub of [
        { parent: {}, dispatchEvent: undefined, addEventListener: undefined, removeEventListener: undefined },
        { parent: { postMessage: 1 }, dispatchEvent: 1, addEventListener: 1, removeEventListener: 1 },
    ]) {
        globalThis.window = { ...hostStub }
        startPackageRealm({
            renderer: { stop: 1, dispose: 1 },
            ui: validUi(),
            compileDsl: async () => {},
            setPaused: () => {},
        })
        await globalThis.window.__portableRealm.dispose()
    }

    // Non-function global Event must not throw on initial resize dispatch
    globalThis.Event = 1
    globalThis.window = { parent: { postMessage() {} }, dispatchEvent() {}, addEventListener() {}, removeEventListener() {} }
    startPackageRealm({
        renderer: {},
        ui: validUi(),
        compileDsl: async () => {},
        setPaused: () => {},
    })
    await globalThis.window.__portableRealm.dispose()
    if (prevEvent) Object.defineProperty(globalThis, 'Event', prevEvent)
    else delete globalThis.Event

    // Real load with non-function ui.setDsl = 1, ui._syncControlValuesFromState = 1, renderer.stop = 1, renderer.dispose = 1
    const defFile = ['definition', 'json'].join('.')
    const defBytes = new TextEncoder().encode(JSON.stringify({
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'RealmFx',
        func: 'realmFx',
        namespace: 'user',
        globals: { amount: { type: 'float', default: 0.5, min: 0, max: 1 } },
        passes: { main: { program: 'main', outputs: { fragColor: 'outputTex' } } },
    }))
    const shaderBytes = new TextEncoder().encode('#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){ fragColor = vec4(1.0); }\n')
    const validFiles = [
        [defFile, defBytes.buffer],
        ['glsl/main.glsl', shaderBytes.buffer],
    ]

    let messageHandler = null
    const posted = []
    const setCalls = []
    const parent = { postMessage(msg) { posted.push(msg) } }
    globalThis.window = {
        parent,
        dispatchEvent() {},
        addEventListener(type, fn) { if (type === 'message') messageHandler = fn },
        removeEventListener(type, fn) { if (type === 'message' && fn === messageHandler) messageHandler = null },
    }
    startPackageRealm({
        renderer: {
            backend: 'glsl',
            stop: 1,
            dispose: 1,
            async render() {},
            async registerPortableEffect(def) {
                return { instance: { func: def.func, starter: true } }
            },
        },
        ui: {
            programState: {
                on() {},
                off() {},
                getStructure: () => [{ effectKey: 'user.realmFx', stepIndex: 0 }],
                batch: (fn) => fn(),
                setValue(stepKey, name, value) { setCalls.push({ stepKey, name, value }) },
            },
            setDsl: 1,
            _syncControlValuesFromState: 1,
        },
        compileDsl: async () => {},
        setPaused: () => {},
    })
    messageHandler({
        source: parent,
        origin: 'https://example.test',
        data: { source: 'portable-viewer', type: 'load', revision: 1, files: validFiles, edits: { amount: 0.75 } },
    })
    for (let i = 0; i < 40 && posted.length < 2; i++) {
        await new Promise((r) => setTimeout(r, 5))
    }
    const accepted = posted.find((m) => m.type === 'accepted')
    assert.ok(accepted, `expected accepted message, got ${JSON.stringify(posted)}`)
    assert.equal(accepted.func, 'realmFx')
    assert.deepEqual(setCalls, [{ stepKey: 'step_0', name: 'amount', value: 0.75 }])
    await globalThis.window.__portableRealm.dispose()

    // Top-level non-iframe window (window.parent === window => parent === null) must ignore source: null load messages
    let topHandler = null
    let registerCalled = false
    const topWindow = {
        dispatchEvent() {},
        addEventListener(type, fn) { if (type === 'message') topHandler = fn },
        removeEventListener() {},
    }
    topWindow.parent = topWindow
    globalThis.window = topWindow
    startPackageRealm({
        renderer: {
            backend: 'glsl',
            async render() {},
            async registerPortableEffect() {
                registerCalled = true
                return { instance: { func: 'realmFx', starter: true } }
            },
        },
        ui: validUi(),
        compileDsl: async () => {},
        setPaused: () => {},
    })
    topHandler({
        source: null,
        origin: 'https://example.test',
        data: { source: 'portable-viewer', type: 'load', revision: 1, files: validFiles, edits: {} },
    })
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(registerCalled, false)
    await globalThis.window.__portableRealm.dispose()
})

test('pin-baselines.mjs rejects non-object pinCase, non-array otherFields, and array baselines', () => {
    assert.deepEqual(pinCaseErrors(null, 'synth/noise'), ['pin case must be a plain object'])
    assert.deepEqual(pinCaseErrors([], 'synth/noise'), ['pin case must be a plain object'])
    assert.throws(() => pinCaseErrors({ effects: ['synth/noise'], dsl: 'noise().write(o0)\nrender(o0)', surface: 'o0', resolution: [4, 4] }, 'synth/noise', 'not-an-array'), TypeError)

    assert.throws(() => baselineForGpu({ baselines: [{ webgl2: {}, webgpu: {} }] }, '0'), /No pin baseline/)
    const updated = withGpuBaseline({ case: 'c', resolution: [4, 4], baselines: [{ webgl2: {}, webgpu: {} }] }, {
        case: 'c',
        resolution: [4, 4],
        gpu: 'Apple M4',
        webgl2: { sha256: 'a' },
        webgpu: { sha256: 'b' },
    })
    assert.equal(Object.hasOwn(updated.baselines, '0'), false)
    assert.equal(Object.hasOwn(updated.baselines, 'Apple M4'), true)
})

test('particle-heightmap-near.mjs guards malformed hostSpec, policy entries, strict thresholds, and nearEntry bounds', () => {
    const validIdentity = {
        platform: 'win32',
        webgl2Renderer: 'ANGLE (NVIDIA)',
        webgpu: { vendor: 'nvidia', fallback: false },
    }
    assert.equal(matchesNearHost({ platform: 'win32', webgl2RendererPatterns: null, webgpuVendor: 'nvidia' }, validIdentity), false)
    assert.equal(matchesNearHost({ platform: 'win32', webgl2RendererPatterns: ['['], webgpuVendor: 'nvidia' }, validIdentity), false)
    assert.equal(matchesNearHost({ platform: 'win32', webgl2RendererPatterns: ['NVIDIA'], webgpuVendor: null }, validIdentity), false)

    assert.equal(selectParticleHeightmapNearPolicy({ entries: 'bad' }, 'caseA', validIdentity), null)
    assert.equal(selectParticleHeightmapNearPolicy({ entries: [null, { case: 'caseA', host: null }] }, 'caseA', validIdentity), null)

    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'caseA',
            metrics: { changedChannels: 1, changedPixels: 1, maxChannelDelta: 1 },
            strictMaxChannels: Number.NaN,
            strictMaxDelta: 0,
        }),
        /strictMaxChannels|strictMaxDelta/i
    )
    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'caseA',
            metrics: { changedChannels: 2, changedPixels: 1, maxChannelDelta: 1 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
            nearEntry: { mechanism: 'fma-contraction', bounds: null },
        }),
        /bounds/i
    )
})
