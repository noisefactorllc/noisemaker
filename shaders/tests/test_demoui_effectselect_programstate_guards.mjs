import assert from 'node:assert/strict'
import test from 'node:test'

import { UIController, extractEffectNamesFromDsl, setToastProvider } from '../../demo/shaders/lib/demo-ui.js'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'

function withPrototypePollution(proto, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
        Object.defineProperty(proto, key, {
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
            if (desc === undefined) {
                delete proto[key]
            } else {
                Object.defineProperty(proto, key, desc)
            }
        }
    }
}

test('UIController and demo-ui helpers preserve toast/callback receiver binding and reject array or inherited options', () => {
    class ToastHost {
        constructor() {
            this.messages = []
        }
        showSuccess(msg) {
            this.messages.push(`ok:${msg}`)
        }
        showError(msg) {
            this.messages.push(`err:${msg}`)
        }
        showInfo(msg) {
            this.messages.push(`info:${msg}`)
        }
    }

    const toastHost = new ToastHost()
    setToastProvider(toastHost)
    try {
        const arrManifest = []
        arrManifest['synth/noise'] = { starter: true }
        assert.deepEqual(extractEffectNamesFromDsl('search synth\nnoise().write(o0)', arrManifest), [])

        class UiHost {
            constructor() {
                this.changed = 0
                this.recompiled = 0
            }
            onControlChange() {
                this.changed++
            }
            onRequestRecompile() {
                this.recompiled++
            }
        }

        const host = new UiHost()
        const ui = new UIController({}, host)
        try {
            ui.showStatus('hello', 'success')
            assert.deepEqual(toastHost.messages, ['ok:hello'])
            ui._onControlChangeCallback()
            ui._onRequestRecompileCallback()
            assert.equal(host.changed, 1)
            assert.equal(host.recompiled, 1)
        } finally {
            ui.stopAllMedia?.()
        }

        withPrototypePollution(Object.prototype, {
            meshBasePath: '/leaked/meshes',
            onControlChange: 'not-a-function',
        }, () => {
            const uiFromArray = new UIController({}, [])
            try {
                assert.equal(uiFromArray._meshBasePath, undefined)
                assert.equal(uiFromArray._onControlChangeCallback, null)
            } finally {
                uiFromArray.stopAllMedia?.()
            }
        })
    } finally {
        setToastProvider({
            showSuccess: (m) => console.log(m),
            showError: (m) => console.error(m),
            showInfo: (m) => console.log(m),
        })
    }
})

test('EffectSelect.setEffects skips sparse array holes and rejects inherited namespace, name, and description', async () => {
    const prev = {
        HTMLElement: globalThis.HTMLElement,
        customElements: globalThis.customElements,
        document: globalThis.document,
    }
    const defined = new Map()
    globalThis.HTMLElement = class MockEl {
        querySelector() { return null }
        querySelectorAll() { return [] }
    }
    globalThis.customElements = {
        get(n) { return defined.get(n) },
        define(n, c) { defined.set(n, c) },
    }
    globalThis.document = {
        head: { appendChild() {} },
        getElementById: () => null,
        createElement: () => ({ className: '', textContent: '', dataset: {}, setAttribute() {}, appendChild() {} }),
    }
    try {
        const { EffectSelect } = await import('../../demo/shaders/lib/effect-select.js')
        const el = new EffectSelect()

        withPrototypePollution(Array.prototype, {
            0: { namespace: 'synth', name: 'ghost' },
        }, () => {
            withPrototypePollution(Object.prototype, {
                namespace: 'synth',
                name: 'inherited',
                description: 'leaked desc',
            }, () => {
                const sparse = new Array(3)
                sparse[1] = {}
                sparse[2] = { namespace: 'synth', name: 'noise' }
                el.setEffects(sparse)
                assert.equal(el._effects.length, 1)
                assert.equal(el._flatOptions.length, 1)
                assert.equal(el._flatOptions[0].value, 'synth/noise')
                assert.equal(el._flatOptions[0].description, '')
            })
        })
    } finally {
        for (const [k, v] of Object.entries(prev)) {
            if (v === undefined) delete globalThis[k]
            else globalThis[k] = v
        }
    }
})

test('ProgramState ignores inherited renderer/overrides/_varRef/spec fields and sparse holes during validation and deserialize', () => {
    withPrototypePollution(Object.prototype, {
        renderer: { leaked: true },
        _varRef: true,
        value: 'unwrapped-leak',
        type: 'float',
        default: 99,
        overrides: { renderTarget: 'o9' },
        values: { gain: 777 },
    }, () => {
        const ps = new ProgramState([])
        assert.equal(ps._renderer, null)

        ps._stepStates.set('step_0', {
            effectKey: 'filter.gain',
            effectDef: { globals: {} },
            stepIndex: 0,
            values: { gain: { custom: 1 } },
        })
        assert.deepEqual(ps.getValue('step_0', 'gain'), { custom: 1 })

        ps.deserialize([])
        assert.equal(ps._renderTargetOverride, null)

        ps.deserialize({})
        assert.equal(ps._renderTargetOverride, null)
        assert.deepEqual(ps.getValue('step_0', 'gain'), { custom: 1 })
    })

    withPrototypePollution(Array.prototype, {
        0: 999,
    }, () => {
        const ps = new ProgramState({})
        const sparseVec = new Array(2)
        sparseVec[1] = 0.5
        const validated = ps._validateValue(sparseVec, { type: 'vec2', default: [0.25, 0.75] })
        assert.deepEqual(validated, [0.25, 0.5])
    })
})
