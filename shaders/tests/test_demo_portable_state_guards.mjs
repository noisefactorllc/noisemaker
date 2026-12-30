import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { chainPlans } from '../../demo/shaders/lib/dsl-utils.js'
import { readPackage, resolvePackageChildUrl, startPortableHost } from '../../demo/shaders/lib/portable-host.js'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'

test('portable-host readPackage accepts cross-realm ArrayBuffers and resolvePackageChildUrl reads url.href once', async () => {
    const defText = JSON.stringify({ func: 'crossTest', passes: [] })
    const defBytes = Array.from(new TextEncoder().encode(defText))
    const fetchImpl = async (url) => {
        if (url.pathname.endsWith('/definition.json')) {
            return {
                ok: true,
                status: 200,
                headers: { get: () => null },
                async arrayBuffer() {
                    return vm.runInNewContext(`new Uint8Array(${JSON.stringify(defBytes)}).buffer`)
                },
            }
        }
        return { ok: false, status: 404, headers: { get: () => null } }
    }
    const pkg = await readPackage(new URL('https://example.test/pkg/'), fetchImpl)
    assert.ok(pkg.files.has('definition.json'))
    assert.equal(new TextDecoder().decode(pkg.files.get('definition.json')), defText)

    let hrefReads = 0
    const urlLike = {
        get href() {
            hrefReads += 1
            return hrefReads === 1 ? 'https://example.test/pkg/' : 'not a url'
        },
    }
    const child = resolvePackageChildUrl(urlLike, 'help.md')
    assert.equal(hrefReads, 1)
    assert.equal(child?.href, 'https://example.test/pkg/help.md')
})

test('portable-host edit message listener checks source/type before reading message.name', async () => {
    const prevWindow = globalThis.window
    const prevDocument = globalThis.document
    const prevLocation = globalThis.location
    const prevSetInterval = globalThis.setInterval
    const prevFetch = globalThis.fetch
    const listeners = []
    const frameWindow = { postMessage() {}, __portableRealm: null }
    const createdFrames = []
    globalThis.setInterval = () => 1
    globalThis.fetch = async () => ({ ok: false, status: 404, headers: { get: () => null } })
    globalThis.location = { href: 'https://example.test/demo/shaders/package.html', origin: 'https://example.test', search: '' }
    globalThis.document = {
        getElementById: () => ({ textContent: '', className: '', appendChild(f) { createdFrames.push(f) } }),
        createElement: () => ({ className: '', title: '', src: '', contentWindow: frameWindow, classList: { add() {} }, remove() {} }),
    }
    globalThis.window = {
        addEventListener(type, fn) {
            if (type === 'message') listeners.push(fn)
        },
        removeEventListener() {},
    }
    try {
        startPortableHost()
        assert.ok(listeners.length >= 1)
        // Drive a non-portable message whose name getter throws — must not throw or even read name
        let nameReads = 0
        const unrelatedMsg = {
            source: 'other-origin-widget',
            type: 'ping',
            get name() {
                nameReads += 1
                throw new Error('should not read unrelated message.name')
            },
        }
        for (const fn of listeners) {
            // Simulate even when visibleSource matches by testing with frameWindow
            assert.doesNotThrow(() => fn({ origin: 'https://example.test', source: frameWindow, data: unrelatedMsg }))
        }
        assert.equal(nameReads, 0)
    } finally {
        globalThis.window = prevWindow
        globalThis.document = prevDocument
        globalThis.location = prevLocation
        globalThis.setInterval = prevSetInterval
        globalThis.fetch = prevFetch
    }
})

test('ProgramState rejects spoofed DataView vectors and distinguishes TypedArrays from plain objects in deep equality', () => {
    const state = new ProgramState()
    const spoofedDv = Object.assign(new DataView(new ArrayBuffer(16)), { length: 4, 0: 0.1, 1: 0.2, 2: 0.3, 3: 0.4 })
    const validatedColor = state._validateValue(spoofedDv, { type: 'color', default: [1, 0, 0] })
    assert.deepEqual(validatedColor, [1, 0, 0])

    const crossDv = vm.runInNewContext('Object.assign(new DataView(new ArrayBuffer(16)), { length: 2, 0: 5, 1: 6 })')
    const validatedVec2 = state._validateValue(crossDv, { type: 'vec2', default: [2, 3] })
    assert.deepEqual(validatedVec2, [2, 3])

    // _updateValuesFromDsl must not treat Float32Array([1, 2]) as deeply equal to plain { '0': 1, '1': 2 }
    state._stepStates.set('step_0', {
        effectKey: 'synth.noise',
        effectDef: {},
        stepIndex: 0,
        values: { vec: { 0: 1, 1: 2 } },
    })
    state._updateValuesFromDsl([{ stepIndex: 0, args: { vec: new Float32Array([1, 2]) } }])
    assert.ok(state._stepStates.get('step_0').values.vec instanceof Float32Array)
})

test('dsl-utils chainPlans reads plan.chain once per plan', () => {
    let chainReads = 0
    const step = { op: 'synth.noise' }
    const plan = {
        get chain() {
            chainReads += 1
            return chainReads === 1 ? [step] : []
        },
    }
    const yielded = [...chainPlans([plan])]
    assert.equal(chainReads, 1)
    assert.equal(yielded.length, 1)
    assert.deepEqual(yielded[0].chain, [step])
})
