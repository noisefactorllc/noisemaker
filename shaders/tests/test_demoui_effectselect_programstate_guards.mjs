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

test('demo automation recognizes nested vectors and ignores cycles', () => {
    const values = []
    values.push(values, [{ _ast: { type: 'Midi' } }])
    assert.equal(UIController.prototype._isAutomationValue(values), true)
    assert.equal(UIController.prototype._isAutomationValue([0, 1, 2]), false)
})

test('starter DSL preserves an existing volume size prefix exactly once', () => {
    const ui = Object.create(UIController.prototype)
    const inputs = { vol: { type: 'volume' }, geo: { type: 'geometry' } }
    for (const [func, extra] of [['cell3d', inputs], ['custom3d', inputs], ['flow3d', {}]]) {
        const globals = { ...extra, volumeSize: { type: 'int' } }
        const effect = { namespace: 'filter3d', instance: { func, starter: func !== 'flow3d', outputTex3d: 'vol', globals } }
        for (const value of [64, '64', 'x64', 'v64']) {
            ui._parameterValues = { volumeSize: value }
            assert.match(ui._buildStarterSource(effect), /noise3d\(volumeSize: x64\)/)
        }
    }
})

test('ProgramState keeps starters first and 3D writes last during chain edits', () => {
    const state = chain => {
        const ps = new ProgramState({ renderer: { currentDsl: 'search filter\n' + chain + '\nrender(o1)' } })
        ps.fromDsl = () => {}
        return ps
    }
    const volume = 'read3d(vol0, geo0).write3d(vol1, geo1)'
    const deleted = state(volume).deleteStep(0)
    assert.equal(deleted.success, true)
    assert.doesNotMatch(deleted.newDsl, /write3d/)
    for (const [chain, index] of [[volume, 1], [volume, -1], ['read(o0).write(o1)', -1]]) {
        const result = state(chain).insertStep(index, 'filter/blur')
        assert.equal(result.success, true)
        assert.equal(result.newStepIndex, 1)
        assert.match(result.newDsl, /read(?:3d)?\([^)]+\)\s*\.blur\(\)\s*\.write(?:3d)?\(/)
    }
})

test('ProgramState edits branch chains in source order and ignores non-string routing', () => {
    const renderer = { currentDsl: 'search filter\nif (true) {read(o0).write(o1)} else {read(o1).write(o2)}\nread(o2).write(o3)' }
    const ps = new ProgramState({ renderer })
    ps.fromDsl(renderer.currentDsl)
    assert.deepEqual(ps.getStructure().map(s => s.stepIndex), [0, 1, 2, 3, 4, 5])
    ps.setReadSource(0, null)
    ps.setWriteStepTarget(1, 7)
    ps.setWriteTarget(0, {})
    ps.setReadSource(2, 'o3')
    ps.setWriteTarget(1, 'o0')
    ps.setRenderTarget('o3')
    assert.match(ps.toDsl(), /read\(o0\)\s*\.write\(o1\).*read\(o3\)\s*\.write\(o0\).*read\(o2\)\s*\.write\(o3\).*render\(o3\)/s)
    const result = ps.deleteStep(2)
    assert.equal(result.success, true)
    assert.doesNotMatch(result.newDsl, /read\(o3\)/)
    assert.match(result.newDsl, /read\(o2\)/)
})

test('ProgramState accepts typed vectors and keeps explicit color alpha', () => {
    const ps = new ProgramState({})
    assert.deepEqual(ps._validateValue(new Float32Array([1, 0.5]), { type: 'vec2' }), [1, 0.5])
    for (const color of [[1, 0, 0, 0], new Float32Array([1, 0, 0, 0]), '#ff000000']) {
        assert.deepEqual(ps._validateValue(color, { type: 'color' }), [1, 0, 0, 0])
    }
    assert.deepEqual(ps._validateValue('#fff', { type: 'color' }), [1, 1, 1])
})

test('shader overrides follow surviving steps after deleting a chain and keep empty edits', async () => {
    const ui = Object.create(UIController.prototype)
    let steps = [{}, {}, {}]
    ui._programState = {
        getStructure: () => steps,
        deleteStep() { steps = [{}]; return { success: true, newDsl: 'search filter\nread(o0).write(o1)' } },
    }
    ui.setDsl = ui.createEffectControlsFromState = ui._recompilePipeline = () => {}
    ui._renderer = { backend: 'wgsl' }
    ui._shaderOverrides = { 0: { fx: { wgsl: 'deleted' } }, 2: { fx: { wgsl: '' } } }
    await ui._deleteStepAtIndex(0)
    assert.deepEqual(ui._shaderOverrides, { 0: { fx: { wgsl: '' } } })
    const textarea = {}
    ui._updateShaderEditorContent({ stepIndex: 0 }, { shaders: { fx: { wgsl: 'original' } } }, 'fx', { querySelector: () => textarea })
    assert.equal(textarea.value, '')
})

test('ProgramState emits the routing change for each 3D override', () => {
    const ps = new ProgramState({})
    const events = []
    ps.on('change', event => events.push(event))
    ps.setRead3dVolume(0, 'vol1')
    ps.setRead3dGeometry(1, 'geo2')
    ps.setWrite3dVolume(2, 'vol3')
    ps.setWrite3dGeometry(3, 'geo4')
    assert.deepEqual(events, ['read3dVol', 'read3dGeo', 'write3dVol', 'write3dGeo'].map((key, stepIndex) => ({
        type: 'routing', key, stepIndex, value: ['vol1', 'geo2', 'vol3', 'geo4'][stepIndex],
    })))
})

test('ProgramState leaves automated state sizes to the pipeline', () => {
    const writes = []
    const pipeline = { graph: { passes: [] }, setUniform: (...args) => writes.push(args) }
    const ps = new ProgramState({ renderer: { pipeline } })
    const values = { stateSize: { type: 'Oscillator' } }
    ps._stepStates.set('step_0', { values })
    ps._applyToPipeline()
    values.stateSize = 256
    ps._applyToPipeline()
    assert.deepEqual(writes, [['stateSize_node_0', 256]])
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

test('ProgramState resets sparse vector defaults without copying inherited components', () => {
    const ps = new ProgramState({})
    const value = new Array(2)
    value[1] = 0.75
    const proto = Object.create(Array.prototype)
    Object.defineProperty(proto, '0', { value: 999 })
    Object.setPrototypeOf(value, proto)
    ps._stepStates.set('step_0', {
        effectKey: 'filter.demo',
        effectDef: { globals: { offset: { type: 'vec2', default: value } } },
        stepIndex: 0,
        values: { offset: [0, 0], _skip: true },
    })
    ps.resetStep('step_0')
    const result = ps.getValue('step_0', 'offset')
    assert.deepEqual(result, [undefined, 0.75])
    assert.equal(ps.isSkipped('step_0'), true)
    result[1] = 0
    assert.equal(value[1], 0.75)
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

test('ProgramState enforces own-property, sparse-array, and __proto__ guards across setValue, _valuesEqual, getStepValues, resetStep, skip, pipeline, and serialize', () => {
    // 1. setValue: ignore inherited/array globals, inherited _varRef, and inherited define
    const psSet = new ProgramState({})
    let recompileCount = 0
    psSet.on('recompileNeeded', () => { recompileCount++ })
    psSet._stepStates.set('step_0', {
        effectKey: 'filter.demo',
        effectDef: {},
        stepIndex: 0,
        values: { gain: { custom: 1 }, oscParam: { _varRef: 'v1', value: 1 } },
    })
    psSet._stepStates.set('step_1', {
        effectKey: 'filter.arr',
        effectDef: { globals: [{ type: 'float', max: 1 }] },
        stepIndex: 1,
        values: { 0: 0.5 },
    })
    psSet._stepStates.set('step_2', {
        effectKey: 'filter.plain',
        effectDef: { globals: { plain: { type: 'float' }, defParam: { type: 'int', define: 'DEF_PARAM' } } },
        stepIndex: 2,
        values: { plain: 0.2, defParam: 1 },
    })

    withPrototypePollution(Object.prototype, {
        globals: { gain: { type: 'float', max: 1 } },
        _varRef: true,
        define: 'LEAKED_DEF',
    }, () => {
        psSet.setValue('step_0', 'gain', 5)
        assert.equal(psSet._stepStates.get('step_0').values.gain, 5)
        psSet.setValue('step_0', 'oscParam', 2)
        assert.deepEqual(psSet._stepStates.get('step_0').values.oscParam, { _varRef: 'v1', value: 2 })

        psSet.setValue('step_1', '0', 5)
        assert.equal(psSet._stepStates.get('step_1').values['0'], 5)

        psSet.setValue('step_2', 'plain', 0.8)
        assert.equal(recompileCount, 0)
        psSet.setValue('step_2', 'defParam', 2)
        assert.equal(recompileCount, 1)
    })

    // 2. _valuesEqual: distinguish sparse holes from undefined and inherited Array.prototype elements
    const sparseA = new Array(2)
    sparseA[1] = 1
    const sparseB = new Array(2)
    sparseB[1] = 1
    assert.equal(psSet._valuesEqual(sparseA, [undefined, 1]), false)
    withPrototypePollution(Array.prototype, { 0: 0.5 }, () => {
        assert.equal(psSet._valuesEqual(sparseA, [0.5, 1]), false)
    })
    withPrototypePollution(Array.prototype, { 0: Number.NaN }, () => {
        assert.equal(psSet._valuesEqual(sparseA, sparseB), true)
    })

    // 3. getStepValues: ignore inherited _varRef/value and preserve own __proto__ without mutating prototype
    const psStepVals = new ProgramState({})
    const rawStepValues = {
        plainObj: { custom: 1 },
        bound: { _varRef: 'v1', value: 7 },
        boundNoOwnVal: { _varRef: 'v2' },
    }
    Object.defineProperty(rawStepValues, '__proto__', {
        value: { marker: 1 },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    psStepVals._stepStates.set('step_0', {
        effectKey: 'filter.demo',
        effectDef: { globals: {} },
        stepIndex: 0,
        values: rawStepValues,
    })
    withPrototypePollution(Object.prototype, { _varRef: true, value: 'unwrapped-leak' }, () => {
        const vals = psStepVals.getStepValues('step_0')
        assert.deepEqual(vals.plainObj, { custom: 1 })
        assert.equal(vals.bound, 7)
        assert.equal(vals.boundNoOwnVal, undefined)
        assert.equal(Object.hasOwn(vals, '__proto__'), true)
        assert.deepEqual(vals['__proto__'], { marker: 1 })
        assert.equal(Object.getPrototypeOf(vals), Object.prototype)
    })

    // 4. resetStep, setSkip, isSkipped: ignore inherited/array globals, null/bare spec defaults, inherited _skip, and __proto__ globals
    const psReset = new ProgramState({})
    const resetGlobals = { bad: null, bare: {}, ok: { default: 3 } }
    Object.defineProperty(resetGlobals, '__proto__', {
        value: { default: { safe: true } },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    psReset._stepStates.set('step_0', {
        effectKey: 'filter.noGlobals',
        effectDef: {},
        stepIndex: 0,
        values: { keep: 10 },
    })
    psReset._stepStates.set('step_1', {
        effectKey: 'filter.arrGlobals',
        effectDef: { globals: [{ default: 99 }] },
        stepIndex: 1,
        values: { keep: 20 },
    })
    psReset._stepStates.set('step_2', {
        effectKey: 'filter.mixed',
        effectDef: { globals: resetGlobals },
        stepIndex: 2,
        values: { ok: 9 },
    })
    const skipChanges = []
    psReset.on('change', (ev) => skipChanges.push(ev))

    withPrototypePollution(Object.prototype, {
        globals: { leaked: { default: 99 } },
        default: 77,
        _skip: true,
    }, () => {
        psReset.resetStep('step_0')
        assert.deepEqual(psReset._stepStates.get('step_0').values, { keep: 10 })

        psReset.resetStep('step_1')
        assert.deepEqual(psReset._stepStates.get('step_1').values, { keep: 20 })

        psReset.resetStep('step_2')
        const resetVals = psReset._stepStates.get('step_2').values
        assert.equal(resetVals.ok, 3)
        assert.equal(Object.hasOwn(resetVals, 'bad'), false)
        assert.equal(Object.hasOwn(resetVals, 'bare'), false)
        assert.equal(Object.hasOwn(resetVals, '_skip'), false)
        assert.equal(Object.hasOwn(resetVals, '__proto__'), true)
        assert.deepEqual(resetVals['__proto__'], { safe: true })
        assert.equal(Object.getPrototypeOf(resetVals), Object.prototype)

        assert.equal(psReset.isSkipped('step_0'), false)
        assert.equal(psReset.isSkipped('step_999'), false)
        psReset.setSkip('step_0', false)
        assert.equal(skipChanges.length, 1)
        assert.equal(skipChanges[0].previousValue, undefined)
        psReset.setSkip('step_0', true)
        assert.equal(psReset.isSkipped('step_0'), true)
    })

    // 5. getAllStepValues, _applyToPipeline stateSize, and serialize: own-property and __proto__ safety
    const uniformCalls = []
    const psPipe = new ProgramState({
        renderer: {
            currentDsl: '',
            pipeline: {
                graph: { passes: [] },
                setUniform(name, value) { uniformCalls.push([name, value]) },
            },
        },
    })
    psPipe._stepStates.set('step_0', {
        effectKey: 'filter.demo',
        effectDef: { globals: {} },
        stepIndex: 0,
        values: { gain: 1 },
    })
    psPipe._stepStates.set('step_1', {
        effectKey: 'points.emit',
        effectDef: { globals: {} },
        stepIndex: 1,
        values: { stateSize: 128 },
    })
    psPipe._stepStates.set('__proto__', {
        effectKey: 'filter.proto',
        effectDef: { globals: {} },
        stepIndex: 2,
        values: { x: 4 },
    })

    withPrototypePollution(Object.prototype, { stateSize: 64, _skip: true }, () => {
        psPipe._applyToPipeline()
        assert.deepEqual(uniformCalls, [['stateSize_node_1', 128]])

        const allVals = psPipe.getAllStepValues()
        assert.equal(Object.hasOwn(allVals, '__proto__'), true)
        assert.deepEqual(allVals['__proto__'], { x: 4 })
        assert.equal(Object.getPrototypeOf(allVals), Object.prototype)

        const serialized = psPipe.serialize()
        assert.equal(serialized.stepStates.step_0._skip, undefined)
        assert.equal(Object.hasOwn(serialized.stepStates, '__proto__'), true)
        assert.deepEqual(serialized.stepStates['__proto__'].values, { x: 4 })
        assert.equal(Object.getPrototypeOf(serialized.stepStates), Object.prototype)
    })
})
