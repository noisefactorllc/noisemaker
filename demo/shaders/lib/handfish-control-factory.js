/**
 * Handfish Control Factory
 *
 * Extends the default ControlFactory to use handfish web components
 * (slider-value, select-dropdown, toggle-switch) instead of native elements.
 */

import { ControlFactory } from './control-factory.js'

function clampUnit(value, fallback = 0) {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback
}

function parseHexColorRgb(hex) {
    if (typeof hex !== 'string') return [0, 0, 0]
    const trimmed = hex.trim()
    const full = /^#([0-9a-fA-F]{6})$/.exec(trimmed)
    if (full) {
        const raw = full[1]
        return [
            parseInt(raw.slice(0, 2), 16) / 255,
            parseInt(raw.slice(2, 4), 16) / 255,
            parseInt(raw.slice(4, 6), 16) / 255,
        ]
    }
    const short = /^#([0-9a-fA-F]{3})$/.exec(trimmed)
    if (short) {
        const raw = short[1]
        return [
            parseInt(raw[0] + raw[0], 16) / 255,
            parseInt(raw[1] + raw[1], 16) / 255,
            parseInt(raw[2] + raw[2], 16) / 255,
        ]
    }
    return [0, 0, 0]
}

function finiteOr(value, fallback = 0) {
    return Number.isFinite(value) ? value : fallback
}

function isNumericSequence(value) {
    return Array.isArray(value) ||
        (ArrayBuffer.isView(value) && !(value instanceof DataView) &&
         !(value instanceof BigInt64Array) && !(value instanceof BigUint64Array))
}

function setScalarAttribute(el, name, value) {
    if (typeof value === 'number') {
        if (Number.isFinite(value)) el.setAttribute(name, value)
    } else if (typeof value === 'string') {
        el.setAttribute(name, value)
    }
}

function readVectorValue(raw, dims) {
    let parsed = raw
    if (typeof parsed === 'string') {
        try {
            parsed = JSON.parse(parsed)
        } catch {
            parsed = null
        }
    }
    if (isNumericSequence(parsed)) {
        return Array.from({ length: dims }, (_, i) => finiteOr(parsed[i], 0))
    }
    if (parsed && typeof parsed === 'object') {
        const axes = dims === 2 ? ['x', 'y'] : ['x', 'y', 'z']
        return axes.map(axis => finiteOr(parsed[axis], 0))
    }
    return new Array(dims).fill(0)
}

export class HandfishControlFactory extends ControlFactory {
    createSlider(options) {
        const opts = options && typeof options === 'object' ? options : {}
        const slider = document.createElement('slider-value')
        setScalarAttribute(slider, 'min', opts.min)
        setScalarAttribute(slider, 'max', opts.max)
        setScalarAttribute(slider, 'step', opts.step)
        setScalarAttribute(slider, 'value', opts.value)
        // Detect int type from step value
        if (opts.step !== undefined && Number.isInteger(opts.step) && opts.step >= 1) {
            slider.setAttribute('type', 'int')
        }

        return {
            element: slider,
            getValue: () => parseFloat(slider.value),
            setValue: (v) => { slider.value = v }
        }
    }

    createSelect(options) {
        const opts = options && typeof options === 'object' ? options : {}
        const choices = Array.isArray(opts.choices) ? opts.choices.filter(c => c && typeof c === 'object') : []
        const dropdown = document.createElement('select-dropdown')
        if (dropdown.style) dropdown.style.width = '100%'

        // Build items using SelectDropdown's {value, text} format
        let selectedIndex = 0
        const items = choices.map((choice, i) => {
            if (this._valuesEqual(choice.value, opts.value)) {
                selectedIndex = i
            }
            return { value: String(i), text: choice.label ?? '' }
        })

        // Set options after connected without overwriting newer setChoices() calls
        let currentChoices = choices
        let choicesVersion = 0
        const initialVersion = choicesVersion
        const applyInitialOptions = () => {
            if (choicesVersion !== initialVersion) return
            if (dropdown.setOptions) {
                dropdown.setOptions(items)
                if (choices.length) dropdown.value = String(selectedIndex)
            }
        }
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(applyInitialOptions)
        } else {
            applyInitialOptions()
        }

        return {
            element: dropdown,
            getValue: () => {
                const idx = parseInt(dropdown.value, 10)
                return Number.isInteger(idx) && idx >= 0 ? currentChoices[idx]?.value : undefined
            },
            setValue: (v) => {
                for (let i = 0; i < currentChoices.length; i++) {
                    if (this._valuesEqual(currentChoices[i]?.value, v)) {
                        selectedIndex = i
                        dropdown.value = String(i)
                        return
                    }
                }
            },
            getSelectedData: () => {
                const idx = parseInt(dropdown.value, 10)
                const choice = Number.isInteger(idx) && idx >= 0 ? currentChoices[idx] : null
                return choice?.data || {}
            },
            setChoices: (newChoices) => {
                choicesVersion++
                const safeChoices = Array.isArray(newChoices) ? newChoices.filter(c => c && typeof c === 'object') : []
                currentChoices = safeChoices
                const newItems = safeChoices.map((choice, i) => ({
                    value: String(i),
                    text: choice.label ?? ''
                }))
                if (dropdown.setOptions) {
                    dropdown.setOptions(newItems)
                    dropdown.value = safeChoices.length ? '0' : ''
                }
            }
        }
    }

    createToggle(options) {
        const opts = options && typeof options === 'object' ? options : {}
        const toggle = document.createElement('toggle-switch')
        if (opts.value) toggle.setAttribute('checked', '')

        return {
            element: toggle,
            getValue: () => toggle.checked,
            setValue: (v) => { toggle.checked = !!v }
        }
    }

    createColorPicker(options) {
        const opts = options && typeof options === 'object' ? options : {}
        const picker = document.createElement('color-picker')
        if (picker.dataset) picker.dataset.alphaSupported = String(Boolean(opts.hasAlpha))

        // Convert 0-1 RGB array to hex
        const toHexChannel = (value) => {
            const clamped = clampUnit(value, 0)
            return Math.round(clamped * 255).toString(16).padStart(2, '0')
        }
        const toHex = (arr) => {
            if (!isNumericSequence(arr)) return '#000000'
            return `#${toHexChannel(arr[0])}${toHexChannel(arr[1])}${toHexChannel(arr[2])}`
        }

        picker.setAttribute('value', toHex(opts.value))

        let currentAlpha = isNumericSequence(opts.value) && opts.value.length >= 4
            ? clampUnit(opts.value[3], 1)
            : 1

        return {
            element: picker,
            getValue: () => {
                const [r, g, b] = parseHexColorRgb(picker.value)
                return opts.hasAlpha ? [r, g, b, currentAlpha] : [r, g, b]
            },
            setValue: (v) => {
                picker.value = toHex(v)
                if (opts.hasAlpha && isNumericSequence(v) && v.length >= 4) {
                    currentAlpha = clampUnit(v[3], 1)
                }
            }
        }
    }

    createVector2dPicker(options) {
        const opts = options && typeof options === 'object' ? options : {}
        const picker = document.createElement('vector2d-picker')
        const val = isNumericSequence(opts.value)
            ? [finiteOr(opts.value[0], 0), finiteOr(opts.value[1], 0)]
            : [0, 0]

        setScalarAttribute(picker, 'min', opts.min)
        setScalarAttribute(picker, 'max', opts.max)
        setScalarAttribute(picker, 'step', opts.step)
        picker.setAttribute('value', JSON.stringify(val))

        return {
            element: picker,
            getValue: () => readVectorValue(picker.value, 2),
            setValue: (v) => {
                if (isNumericSequence(v)) {
                    picker.value = { x: finiteOr(v[0], 0), y: finiteOr(v[1], 0) }
                }
            }
        }
    }

    createVector3dPicker(options) {
        const opts = options && typeof options === 'object' ? options : {}
        const picker = document.createElement('vector3d-picker')
        const val = isNumericSequence(opts.value)
            ? [finiteOr(opts.value[0], 0), finiteOr(opts.value[1], 0), finiteOr(opts.value[2], 0)]
            : [0, 0, 0]

        setScalarAttribute(picker, 'min', opts.min)
        setScalarAttribute(picker, 'max', opts.max)
        setScalarAttribute(picker, 'step', opts.step)
        picker.setAttribute('value', JSON.stringify(val))

        return {
            element: picker,
            getValue: () => readVectorValue(picker.value, 3),
            setValue: (v) => {
                if (isNumericSequence(v)) {
                    picker.value = { x: finiteOr(v[0], 0), y: finiteOr(v[1], 0), z: finiteOr(v[2], 0) }
                }
            }
        }
    }

    createButton(options) {
        const opts = options && typeof options === 'object' ? options : {}
        const button = document.createElement('button')
        button.textContent = opts.label ?? ''
        button.className = 'hf-action-btn'
        if (opts.tooltip) {
            button.classList.add('tooltip')
            button.dataset.title = opts.tooltip
        }

        return {
            element: button,
            getValue: () => false,
            setValue: () => {}
        }
    }
}
