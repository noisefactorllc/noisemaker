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

test('ProgramState handles cyclic automation arrays, BigInt/cyclic define and DSL updates, and own-property override/preserve checks', () => {
    const ps = new ProgramState({})

    // Cyclic array in _validateValue must not overflow call stack in isAutomationBound
    const cyclicArr = []
    cyclicArr.push(cyclicArr)
    assert.deepEqual(ps._validateValue(cyclicArr, { type: 'vec2', default: [0.1, 0.2] }), [0.1, 0.2])

    // _defineValues must format BigInt and cyclic values safely and ignore inherited define/globals
    const circularObj = {}
    circularObj.self = circularObj
    ps._stepStates.set('step_0', {
        effectKey: 'filter.demo',
        effectDef: {
            globals: {
                bigDef: { type: 'int', define: 'BIG_DEF' },
                cycDef: { type: 'object', define: 'CYC_DEF' },
                plain: { type: 'float' },
            },
        },
        stepIndex: 0,
        values: { bigDef: 1n, cycDef: circularObj, plain: 0.5 },
    })
    withPrototypePollution(Object.prototype, { define: 'LEAKED_DEF' }, () => {
        const defs = ps._defineValues()
        assert.match(defs, /step_0\.bigDef=1/)
        assert.match(defs, /step_0\.cycDef=\[object Object\]/)
        assert.equal(defs.includes('plain='), false)
    })

    // _updateValuesFromDsl must not crash on BigInt/circular values and must guard __proto__
    const argsWithProto = {}
    Object.defineProperty(argsWithProto, '__proto__', { value: 123, enumerable: true, configurable: true, writable: true })
    argsWithProto.bigDef = 2n
    argsWithProto.cycDef = circularObj
    ps._updateValuesFromDsl([{ stepIndex: 0, args: argsWithProto }])
    assert.equal(ps._stepStates.get('step_0').values.bigDef, 2n)
    assert.equal(Object.hasOwn(ps._stepStates.get('step_0').values, '__proto__'), true)
    assert.equal(ps._stepStates.get('step_0').values['__proto__'], 123)
    assert.equal(Object.getPrototypeOf(ps._stepStates.get('step_0').values), Object.prototype)

    // _buildParameterOverrides must not let inherited ui/control suppress parameter overrides
    ps._structure = [{ effectKey: 'filter.demo', args: {} }]
    ps._stepStates.set('step_0', {
        effectKey: 'filter.demo',
        effectDef: { globals: { gain: { type: 'float', default: 1 } } },
        stepIndex: 0,
        values: { gain: 0.5 },
    })
    withPrototypePollution(Object.prototype, { ui: { control: false }, control: 'button' }, () => {
        const overrides = ps._buildParameterOverrides()
        assert.equal(overrides[0]?.gain, 0.5)
    })

    // _rebuildStepStates must preserve own param named 'toString' when effect.args does not own it
    ps._stepStates.set('step_0', {
        effectKey: 'filter.demo',
        effectDef: { globals: {} },
        stepIndex: 0,
        values: { toString: 42 },
    })
    const preserved = ps._preserveValuesByOccurrence()
    ps._rebuildStepStates([{ effectKey: 'filter.demo', stepIndex: 0, args: {} }], preserved)
    assert.equal(ps._stepStates.get('step_0').values.toString, 42)
})

test('EffectSelect guards non-integer navigation directions, empty dropdown focus/typeahead timer, headless layout rects, and minimal keydown events', async () => {
    const { EffectSelect } = await import('../../demo/shaders/lib/effect-select.js')
    const sel = new EffectSelect()
    const classes = new Set()
    const triggerListeners = new Map()
    const dropdownListeners = new Map()
    const trigger = {
        addEventListener(type, fn) { triggerListeners.set(type, fn) },
    }
    const dropdown = {
        innerHTML: '',
        scrollTop: 0,
        addEventListener(type, fn) { dropdownListeners.set(type, fn) },
        appendChild() {},
        querySelector() { return null },
        querySelectorAll() { return [] },
    }
    sel.classList = {
        add(c) { classes.add(c) },
        remove(c) { classes.delete(c) },
    }
    sel.setAttribute = () => {}
    sel.removeAttribute = () => {}
    sel.dispatchEvent = () => {}
    sel.querySelector = (q) => (q === '.es-trigger' ? trigger : q === '.es-dropdown' ? dropdown : null)
    sel._setupEventListeners()

    // 1. Empty dropdown: _openDropdown keeps _focusedIndex at -1 and tolerates missing getBoundingClientRect
    sel._openDropdown()
    assert.equal(sel._isOpen, true)
    assert.equal(sel._focusedIndex, -1)
    assert.equal(classes.has('open'), true)

    // 2. Empty _handleTypeAhead must not schedule a lingering timeout handle
    sel._handleTypeAhead('a')
    assert.equal(sel._searchTimeout, null)

    // 3. Minimal keydown event without preventDefault() must not throw
    const triggerKeydown = triggerListeners.get('keydown')
    const dropdownKeydown = dropdownListeners.get('keydown')
    assert.doesNotThrow(() => triggerKeydown({ key: 'ArrowDown' }))
    assert.doesNotThrow(() => dropdownKeydown({ key: 'ArrowUp' }))
    assert.doesNotThrow(() => triggerKeydown({ key: 'Enter' }))

    // 4. Non-integer / zero / NaN / string directions must be ignored in _moveFocus and _moveSelection
    sel._flatOptions = [
        { value: 'filter/alpha', namespace: 'filter', name: 'alpha', description: '' },
        { value: 'filter/beta', namespace: 'filter', name: 'beta', description: '' },
    ]
    sel._value = 'filter/alpha'
    sel._focusedIndex = 0
    for (const badDir of [Number.NaN, Infinity, 0.5, 0, '1', null, undefined]) {
        assert.doesNotThrow(() => sel._moveFocus(badDir))
        assert.equal(sel._focusedIndex, 0)
        assert.doesNotThrow(() => sel._moveSelection(badDir))
        assert.equal(sel._value, 'filter/alpha')
    }
    sel._moveFocus(1)
    assert.equal(sel._focusedIndex, 1)
    sel._moveSelection(1)
    assert.equal(sel._value, 'filter/beta')
})
