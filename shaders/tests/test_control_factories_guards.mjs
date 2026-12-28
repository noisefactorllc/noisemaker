import assert from 'node:assert/strict'
import test from 'node:test'

import { ControlFactory } from '../../demo/shaders/lib/control-factory.js'
import { HandfishControlFactory } from '../../demo/shaders/lib/handfish-control-factory.js'

function withMockDom(fn) {
    const prevDoc = globalThis.document
    const prevRaf = globalThis.requestAnimationFrame
    const rafQueue = []
    globalThis.requestAnimationFrame = (cb) => {
        rafQueue.push(cb)
        return rafQueue.length
    }
    globalThis.document = {
        createElement(tag) {
            const el = {
                tagName: tag,
                type: '',
                className: '',
                value: '',
                textContent: '',
                checked: false,
                selectedIndex: 0,
                style: {},
                dataset: {},
                options: [],
                children: [],
                classList: {
                    items: new Set(),
                    add(name) { this.items.add(name) },
                },
                setAttribute(k, v) { this[k] = v },
                appendChild(child) {
                    this.children.push(child)
                    if (tag === 'select') this.options.push(child)
                    return child
                },
                set innerHTML(v) {
                    if (v === '') {
                        this.children = []
                        this.options = []
                    }
                },
            }
            return el
        },
    }
    try {
        return fn({
            flushRaf() {
                while (rafQueue.length) rafQueue.shift()()
            },
        })
    } finally {
        if (prevDoc === undefined) delete globalThis.document
        else globalThis.document = prevDoc
        if (prevRaf === undefined) delete globalThis.requestAnimationFrame
        else globalThis.requestAnimationFrame = prevRaf
    }
}

test('ControlFactory guards malformed color hex, non-finite vectors/alpha, null options, and stale createTextDisplay getValue', () => {
    withMockDom(() => {
        const cf = new ControlFactory()

        // createTextDisplay.getValue() must reflect updates made by setValue()
        const td = cf.createTextDisplay({ text: 'initial' })
        assert.equal(td.getValue(), 'initial')
        td.setValue('updated')
        assert.equal(td.getValue(), 'updated')

        // Malformed hex and non-finite alpha must never produce NaN channels
        const color = cf.createColorPicker({ value: [1, 0, 0, Number.NaN], hasAlpha: true })
        assert.deepEqual(color.getValue(), [1, 0, 0, 1])
        color.element.value = 'not-a-color'
        assert.deepEqual(color.getValue(), [0, 0, 0, 1])
        color.element.value = '#f0a'
        assert.deepEqual(color.getValue(), [1, 0, 170 / 255, 1])
        color.setValue([0, 1, 0, 2.5])
        assert.deepEqual(color.getValue(), [0, 1, 0, 1])

        // Vector pickers guard non-finite values and null options
        const v2 = cf.createVector2dPicker({ value: [Number.NaN, Infinity] })
        assert.deepEqual(v2.getValue(), [0, 0])
        v2.setValue([0.5, Number.NaN])
        assert.deepEqual(v2.getValue(), [0.5, 0])
        const v3 = cf.createVector3dPicker(null)
        assert.deepEqual(v3.getValue(), [0, 0, 0])

        // Select handles null options, cyclic choice.data (including null-prototype and Symbol), and null setChoices
        const cyclic = {}
        cyclic.self = cyclic
        const cyclicNullProto = Object.create(null)
        cyclicNullProto.self = cyclicNullProto
        const sel = cf.createSelect({
            choices: [{ label: 'A', value: 1, data: { cyc: cyclic, nullProto: cyclicNullProto, sym: Symbol('tag'), nil: null } }],
            value: 1,
        })
        assert.equal(sel.getValue(), 1)
        assert.equal(sel.getSelectedData().nil, '')
        assert.equal(sel.getSelectedData().nullProto, '[object Object]')
        assert.equal(sel.getSelectedData().sym, 'Symbol(tag)')
        sel.setChoices(null)
        assert.equal(sel.getValue(), undefined)
        assert.doesNotThrow(() => cf.createSelect(null))
        assert.doesNotThrow(() => cf.createSlider(null))
        assert.doesNotThrow(() => cf.createToggle(null))
        assert.doesNotThrow(() => cf.createButton(null))
        assert.doesNotThrow(() => cf.createValueDisplay(null))
    })
})

test('HandfishControlFactory prevents stale rAF choice overwrite and guards vector/color/null options', () => {
    withMockDom(({ flushRaf }) => {
        const hcf = new HandfishControlFactory()

        // Calling setChoices before initial requestAnimationFrame fires must not be clobbered
        const sel = hcf.createSelect({ choices: [{ label: 'Old', value: 'old' }], value: 'old' })
        const applied = []
        sel.element.setOptions = (items) => applied.push(items)
        sel.setChoices([{ label: 'New', value: 'new' }])
        flushRaf()
        assert.equal(applied.length, 1)
        assert.deepEqual(applied[0], [{ value: '0', text: 'New' }])
        assert.equal(sel.getValue(), 'new')

        // Malformed hex and non-finite alpha must never produce NaN
        const color = hcf.createColorPicker({ value: [0, 1, 0, -5], hasAlpha: true })
        assert.deepEqual(color.getValue(), [0, 1, 0, 0])
        color.element.value = 'invalid'
        assert.deepEqual(color.getValue(), [0, 0, 0, 0])

        // Vector pickers handle pre-upgrade JSON string values, null values, and object values
        const v2 = hcf.createVector2dPicker({ value: [0.25, -0.5] })
        assert.deepEqual(v2.getValue(), [0.25, -0.5])
        v2.element.value = null
        assert.deepEqual(v2.getValue(), [0, 0])
        v2.setValue([0.75, Number.NaN])
        assert.deepEqual(v2.getValue(), [0.75, 0])

        const v3 = hcf.createVector3dPicker({ value: [0.1, 0.2, 0.3] })
        assert.deepEqual(v3.getValue(), [0.1, 0.2, 0.3])
        v3.element.value = undefined
        assert.deepEqual(v3.getValue(), [0, 0, 0])
        v3.setValue([1, 2, 3])
        assert.deepEqual(v3.getValue(), [1, 2, 3])

        // Calling setValue before initial requestAnimationFrame fires must not be clobbered
        const early = hcf.createSelect({
            choices: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b', data: { id: 2 } }],
            value: 'b',
        })
        assert.equal(early.getValue(), 'b')
        assert.deepEqual(early.getSelectedData(), { id: 2 })
        const selVal = hcf.createSelect({
            choices: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }],
            value: 'a',
        })
        selVal.element.setOptions = () => { selVal.element.value = '0' }
        selVal.setValue('b')
        assert.equal(selVal.getValue(), 'b')
        flushRaf()
        assert.equal(selVal.getValue(), 'b')

        // createSlider omits undefined attributes instead of writing literal undefined
        const emptySlider = hcf.createSlider({})
        assert.equal(Object.hasOwn(emptySlider.element, 'min'), false)
        assert.equal(Object.hasOwn(emptySlider.element, 'max'), false)

        assert.doesNotThrow(() => hcf.createSelect(null))
        assert.doesNotThrow(() => hcf.createSlider(null))
        assert.doesNotThrow(() => hcf.createToggle(null))
        assert.doesNotThrow(() => hcf.createButton(null))
    })
})

test('GAP-638: ControlFactory and HandfishControlFactory support TypedArray colors/vectors and guard throwing getters, Symbol attributes, and missing dataset', () => {
    withMockDom(() => {
        const cf = new ControlFactory()
        const hcf = new HandfishControlFactory()

        // TypedArray colors and vectors preserve values instead of collapsing to black/zero
        const cfColor = cf.createColorPicker({ value: new Float32Array([1, 0, 0, 0.5]), hasAlpha: true })
        assert.equal(cfColor.element.value, '#ff0000')
        assert.deepEqual(cfColor.getValue(), [1, 0, 0, 0.5])
        cfColor.setValue(new Float64Array([0, 1, 0, 0.25]))
        assert.equal(cfColor.element.value, '#00ff00')
        assert.deepEqual(cfColor.getValue(), [0, 1, 0, 0.25])

        const cfV2 = cf.createVector2dPicker({ value: new Float32Array([0.5, -0.5]) })
        assert.deepEqual(cfV2.getValue(), [0.5, -0.5])
        cfV2.setValue(new Float32Array([-0.25, 0.75]))
        assert.deepEqual(cfV2.getValue(), [-0.25, 0.75])

        const cfV3 = cf.createVector3dPicker({ value: new Float32Array([0.1, 0.2, 0.3]) })
        assert.deepEqual(cfV3.getValue().map(v => Math.round(v * 10)), [1, 2, 3])
        cfV3.setValue(new Float64Array([0.4, 0.5, 0.6]))
        assert.deepEqual(cfV3.getValue(), [0.4, 0.5, 0.6])

        const hcfColor = hcf.createColorPicker({ value: new Float32Array([1, 0, 0, 0.5]), hasAlpha: true })
        assert.equal(hcfColor.element.value, '#ff0000')
        assert.deepEqual(hcfColor.getValue(), [1, 0, 0, 0.5])

        const hcfV2 = hcf.createVector2dPicker({ value: new Float32Array([0.5, -0.5]) })
        assert.deepEqual(hcfV2.getValue(), [0.5, -0.5])
        hcfV2.element.value = new Float32Array([0.25, -0.75])
        assert.deepEqual(hcfV2.getValue(), [0.25, -0.75])

        const hcfV3 = hcf.createVector3dPicker({ value: new Float64Array([0.1, 0.2, 0.3]) })
        assert.deepEqual(hcfV3.getValue(), [0.1, 0.2, 0.3])

        // _valuesEqual returns false instead of throwing on throwing getters or Proxies
        const throwing = {}
        Object.defineProperty(throwing, 'a', { enumerable: true, get() { throw new Error('boom') } })
        assert.equal(cf._valuesEqual(throwing, { a: 1 }), false)
        const throwingProxy = new Proxy({}, { ownKeys() { throw new Error('boom') } })
        assert.equal(cf._valuesEqual(throwingProxy, { a: 1 }), false)

        // Symbol and null-prototype attributes are omitted instead of crashing setAttribute
        const prevCreate = globalThis.document.createElement
        globalThis.document.createElement = (tag) => {
            const el = prevCreate(tag)
            delete el.dataset
            el.setAttribute = (k, v) => {
                if (typeof v === 'symbol') throw new TypeError('Cannot convert a Symbol value to a string')
                el[k] = String(v)
            }
            return el
        }
        try {
            assert.doesNotThrow(() => hcf.createSlider({ min: Symbol('m'), max: Object.create(null), step: NaN, value: Symbol('v') }))
            assert.doesNotThrow(() => hcf.createVector2dPicker({ min: Symbol('m'), max: Infinity, value: [0, 0] }))
            assert.doesNotThrow(() => hcf.createVector3dPicker({ min: Symbol('m'), value: [0, 0, 0] }))
            assert.doesNotThrow(() => hcf.createColorPicker({ value: [1, 0, 0], hasAlpha: true }))
        } finally {
            globalThis.document.createElement = prevCreate
        }
    })
})

test('ControlFactory distinguishes built-in objects in _valuesEqual, stringifies toJSON()->undefined dataset values, and bounds-checks select.selectedIndex', () => {
    withMockDom(() => {
        const cf = new ControlFactory()

        // 1. _valuesEqual distinguishes Date, RegExp, Map, Set, and TypedArray/DataView
        assert.equal(cf._valuesEqual(new Date(0), new Date(1000)), false)
        assert.equal(cf._valuesEqual(new Date(1000), new Date(1000)), true)
        assert.equal(cf._valuesEqual(new Date(0), {}), false)

        assert.equal(cf._valuesEqual(/foo/i, /bar/g), false)
        assert.equal(cf._valuesEqual(/foo/i, /foo/i), true)
        assert.equal(cf._valuesEqual(/foo/, {}), false)

        assert.equal(cf._valuesEqual(new Map([['a', 1]]), new Map([['b', 2]])), false)
        assert.equal(cf._valuesEqual(new Map([['a', [1, 2]]]), new Map([['a', [1, 2]]])), true)
        assert.equal(cf._valuesEqual(new Set([1]), new Set([2])), false)
        assert.equal(cf._valuesEqual(new Set([1, 2]), new Set([1, 2])), true)

        assert.equal(cf._valuesEqual(new Float32Array([1, 2]), { 0: 1, 1: 2 }), false)
        assert.equal(cf._valuesEqual(new Uint8Array([1, 2]), new Int16Array([1, 2])), false)
        assert.equal(cf._valuesEqual(new Float32Array([1, 2]), new Float32Array([1, 2])), true)
        assert.equal(cf._valuesEqual(new Float32Array([1, 2]), new Float32Array([1, 3])), false)

        // 2. serializeDatasetValue falls back to String() when toJSON() returns undefined
        const selToJson = cf.createSelect({
            choices: [{ label: 'T', value: 't', data: { undefJson: { toJSON: () => undefined, toString: () => 'custom-text' } } }],
            value: 't',
        })
        assert.equal(selToJson.getSelectedData().undefJson, 'custom-text')

        // 3. Empty select (selectedIndex === -1) does not leak Array.prototype[-1]
        const prevNeg1 = Object.getOwnPropertyDescriptor(Array.prototype, '-1')
        Object.defineProperty(Array.prototype, '-1', {
            value: { value: 'polluted', dataset: { leaked: 'yes' } },
            writable: true,
            configurable: true,
            enumerable: false,
        })
        try {
            const emptySel = cf.createSelect({ choices: [] })
            assert.equal(emptySel.getValue(), undefined)
            assert.deepEqual(emptySel.getSelectedData(), {})
        } finally {
            if (prevNeg1) Object.defineProperty(Array.prototype, '-1', prevNeg1)
            else delete Array.prototype['-1']
        }
    })
})

test('ControlFactory and HandfishControlFactory reject detached typed arrays in vector pickers, bound select options, and guard slider/button edge inputs', () => {
    withMockDom(() => {
        const cf = new ControlFactory()
        const hcf = new HandfishControlFactory()

        const makeDetached = () => {
            const view = new Float32Array([0.9, 0.8, 0.7])
            structuredClone(view.buffer, { transfer: [view.buffer] })
            return view
        }

        const cfV2 = cf.createVector2dPicker({ value: [0.5, -0.25] })
        cfV2.setValue(makeDetached())
        assert.deepEqual(cfV2.getValue(), [0.5, -0.25])

        const cfV3 = cf.createVector3dPicker({ value: [0.1, 0.2, 0.3] })
        cfV3.setValue(makeDetached())
        assert.deepEqual(cfV3.getValue(), [0.1, 0.2, 0.3])

        const hcfV2 = hcf.createVector2dPicker({ value: [0.5, -0.25] })
        hcfV2.setValue(makeDetached())
        assert.deepEqual(hcfV2.getValue(), [0.5, -0.25])

        const hcfV3 = hcf.createVector3dPicker({ value: [0.1, 0.2, 0.3] })
        hcfV3.setValue(makeDetached())
        assert.deepEqual(hcfV3.getValue(), [0.1, 0.2, 0.3])

        // Out-of-bounds positive selectedIndex must not leak Array.prototype[5]
        const prev5 = Object.getOwnPropertyDescriptor(Array.prototype, '5')
        Object.defineProperty(Array.prototype, '5', {
            value: { dataset: { leaked: 'yes' } },
            writable: true,
            configurable: true,
            enumerable: false,
        })
        try {
            const sel = cf.createSelect({
                choices: [{ label: 'One', value: 1, data: { tag: 'a' } }],
                value: 1,
            })
            sel.element.selectedIndex = 5
            assert.deepEqual(sel.getSelectedData(), {})
        } finally {
            if (prev5) Object.defineProperty(Array.prototype, '5', prev5)
            else delete Array.prototype['5']
        }

        // ControlFactory createSlider getValue handles Symbol, null-prototype, and numeric values safely
        const slider = cf.createSlider({ value: 0.5 })
        assert.equal(slider.getValue(), 0.5)
        slider.element.value = '0.25'
        assert.equal(slider.getValue(), 0.25)
        slider.element.value = Symbol('bad')
        assert.equal(Number.isNaN(slider.getValue()), true)
        slider.element.value = Object.create(null)
        assert.equal(Number.isNaN(slider.getValue()), true)

        // ControlFactory createButton tolerates minimal elements without classList or dataset
        const prevCreate = globalThis.document.createElement
        globalThis.document.createElement = (tag) => {
            const el = prevCreate(tag)
            delete el.classList
            delete el.dataset
            return el
        }
        try {
            assert.doesNotThrow(() => cf.createButton({ label: 'Run', tooltip: 'Execute' }))
        } finally {
            globalThis.document.createElement = prevCreate
        }
    })
})
