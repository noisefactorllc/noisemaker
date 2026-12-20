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
