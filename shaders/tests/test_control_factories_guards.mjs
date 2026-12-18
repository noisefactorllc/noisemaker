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

        // Select handles null options, cyclic choice.data, and null setChoices
        const cyclic = {}
        cyclic.self = cyclic
        const sel = cf.createSelect({ choices: [{ label: 'A', value: 1, data: { cyc: cyclic, nil: null } }], value: 1 })
        assert.equal(sel.getValue(), 1)
        assert.equal(sel.getSelectedData().nil, '')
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

        assert.doesNotThrow(() => hcf.createSelect(null))
        assert.doesNotThrow(() => hcf.createSlider(null))
        assert.doesNotThrow(() => hcf.createToggle(null))
        assert.doesNotThrow(() => hcf.createButton(null))
    })
})
