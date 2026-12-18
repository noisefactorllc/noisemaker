import test from 'node:test'
import assert from 'node:assert/strict'

import {
    UIController,
    createEffectDefCallback,
    getBackendFromURL,
    getEffectFromURL,
    getUseBundlesFromURL,
    setToastProvider,
} from '../../demo/shaders/lib/demo-ui.js'
import { asyncLoop, yieldToMain, YieldController } from '../../js/noisemaker/asyncHelpers.js'
import { preset, random_int } from '../../js/noisemaker/dsl/builtins.js'

test('demo-ui guards non-callable toast providers, invalid lookup callbacks/namespaces, and missing window URLs', () => {
    const calls = []
    const restoreProvider = {
        showSuccess: (m) => calls.push(['success', m]),
        showError: (m) => calls.push(['error', m]),
        showInfo: (m) => calls.push(['info', m]),
    }

    setToastProvider(restoreProvider)
    try {
        // Non-callable provider properties must not overwrite working toast functions.
        setToastProvider({ showSuccess: 'not-a-fn', showError: 42, showInfo: {} })
        UIController.prototype.showStatus.call({}, 'ok', 'success')
        UIController.prototype.showStatus.call({}, 'err', 'error')
        UIController.prototype.showStatus.call({}, 'info', 'info')
        assert.deepEqual(calls, [
            ['success', 'ok'],
            ['error', 'err'],
            ['info', 'info'],
        ])
    } finally {
        setToastProvider({
            showSuccess: (m) => console.log(m),
            showError: (m) => console.error(m),
            showInfo: (m) => console.log(m),
        })
    }

    // createEffectDefCallback must handle non-function getEffect and non-string namespace safely.
    assert.equal(createEffectDefCallback(null)('filter.grade'), null)
    assert.equal(createEffectDefCallback('bad')('filter.grade'), null)
    const lookup = createEffectDefCallback(() => null)
    assert.equal(lookup('grade', Symbol('ns')), null)
    assert.equal(lookup('grade', { toString: () => 'filter' }), null)

    // URL helpers must not throw ReferenceError when window or window.location is absent.
    const prevWindow = globalThis.window
    try {
        delete globalThis.window
        assert.equal(getBackendFromURL(), null)
        assert.equal(getUseBundlesFromURL(), false)
        assert.equal(getEffectFromURL(), null)

        globalThis.window = {}
        assert.equal(getBackendFromURL(), null)
        assert.equal(getUseBundlesFromURL(), false)
        assert.equal(getEffectFromURL(), null)

        // Malformed effect query values with empty namespace or name must return null.
        globalThis.window = { location: { search: '?effect=.grade' } }
        assert.equal(getEffectFromURL(), null)
        globalThis.window = { location: { search: '?effect=filter.' } }
        assert.equal(getEffectFromURL(), null)
        globalThis.window = { location: { search: '?effect=filter.grade&backend=webgpu&bundles=1' } }
        assert.equal(getEffectFromURL(), 'filter/grade')
        assert.equal(getBackendFromURL(), 'webgpu')
        assert.equal(getUseBundlesFromURL(), true)
    } finally {
        if (prevWindow === undefined) {
            delete globalThis.window
        } else {
            globalThis.window = prevWindow
        }
    }
})

test('asyncHelpers validates asyncLoop arguments and falls back when requestIdleCallback is unusable', async () => {
    await assert.rejects(
        () => asyncLoop(Number.POSITIVE_INFINITY, () => { throw new Error('loop-started') }),
        RangeError,
    )
    await assert.rejects(() => asyncLoop(Number.NaN, () => {}), RangeError)
    await assert.rejects(() => asyncLoop(-1, () => {}), RangeError)
    await assert.rejects(() => asyncLoop(1.5, () => {}), RangeError)
    await assert.rejects(() => asyncLoop(1, null), TypeError)
    await assert.rejects(() => asyncLoop(1, () => {}, {}), TypeError)
    await assert.rejects(() => asyncLoop(1, () => {}, 'bad'), TypeError)

    const seen = []
    await asyncLoop(3, (i) => {
        seen.push(i)
    }, new YieldController({ enabled: false }))
    assert.deepEqual(seen, [0, 1, 2])

    // Array options must fall back to defaults instead of reading numeric indices.
    const arrCtrl = new YieldController([])
    assert.equal(arrCtrl.yieldIntervalMs, 16)
    assert.equal(arrCtrl.yieldEveryNOps, 100)

    // yieldToMain must fall back to setTimeout if requestIdleCallback is non-callable or throws.
    const prevScheduler = globalThis.scheduler
    const prevRic = globalThis.requestIdleCallback
    try {
        globalThis.scheduler = undefined
        globalThis.requestIdleCallback = 'not-a-function'
        await yieldToMain()

        globalThis.requestIdleCallback = () => {
            throw new Error('idle callback failed')
        }
        await yieldToMain()
    } finally {
        if (prevScheduler === undefined) delete globalThis.scheduler
        else globalThis.scheduler = prevScheduler
        if (prevRic === undefined) delete globalThis.requestIdleCallback
        else globalThis.requestIdleCallback = prevRic
    }
})

test('dsl builtins rejects non-finite random_int bounds and preserves prototype on __proto__ preset settings', () => {
    assert.throws(() => random_int(0, Number.NaN), RangeError)
    assert.throws(() => random_int(Number.NaN, 5), RangeError)
    assert.throws(() => random_int(0, Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => random_int(Number.NEGATIVE_INFINITY, 5), RangeError)
    const validInt = random_int(2, 4)
    assert.ok(Number.isInteger(validInt) && validInt >= 2 && validInt <= 4)

    // Own __proto__ key in preset settings must be preserved as an own key (and rejected as unused)
    // rather than mutating the resolved object's prototype and being silently ignored.
    const maliciousSettings = JSON.parse('{"__proto__":{"polluted":true}}')
    const thunk = preset('basic', maliciousSettings)
    assert.throws(() => thunk(), /is unused/)
})
