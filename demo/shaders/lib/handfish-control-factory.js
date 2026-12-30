/**
 * Handfish Control Factory
 *
 * Extends the default ControlFactory to use handfish web components
 * (slider-value, select-dropdown, toggle-switch) instead of native elements.
 */

import { ControlFactory } from './control-factory.js'

const typedArrayTag = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype),
    Symbol.toStringTag,
)?.get

function isRecord(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeText(value) {
    if (value === null || value === undefined) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable value]'
        }
    }
}

function filterChoiceRecords(raw) {
    const out = []
    if (!Array.isArray(raw)) return out
    const len = raw.length
    for (let i = 0; i < len; i++) {
        if (!Object.hasOwn(raw, i)) continue
        const entry = raw[i]
        if (isRecord(entry)) out.push(entry)
    }
    return out
}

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
    if (Array.isArray(value)) return true
    if (!ArrayBuffer.isView(value)) return false
    const tag = typedArrayTag ? typedArrayTag.call(value) : undefined
    if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return false
    return !value.buffer?.detached
}

function setScalarAttribute(el, name, value) {
    if (typeof value === 'number') {
        if (Number.isFinite(value)) el.setAttribute(name, value)
    } else if (typeof value === 'string') {
        el.setAttribute(name, value)
    }
}

function parseChoiceIndex(raw, length) {
    if (typeof raw === 'number') {
        return Number.isInteger(raw) && raw >= 0 && raw < length ? raw : -1
    }
    if (typeof raw !== 'string') return -1
    const trimmed = raw.trim()
    if (!/^\d+$/.test(trimmed)) return -1
    const idx = Number(trimmed)
    return Number.isInteger(idx) && idx >= 0 && idx < length ? idx : -1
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
        return Array.from({ length: dims }, (_, i) => finiteOr(!Array.isArray(parsed) || Object.hasOwn(parsed, i) ? parsed[i] : 0, 0))
    }
    if (isRecord(parsed)) {
        const axes = dims === 2 ? ['x', 'y'] : ['x', 'y', 'z']
        return axes.map(axis => finiteOr(ownProp(parsed, axis), 0))
    }
    return new Array(dims).fill(0)
}

export class HandfishControlFactory extends ControlFactory {
    createSlider(options) {
        const opts = isRecord(options) ? options : {}
        const slider = document.createElement('slider-value')
        const step = ownProp(opts, 'step')
        setScalarAttribute(slider, 'min', ownProp(opts, 'min'))
        setScalarAttribute(slider, 'max', ownProp(opts, 'max'))
        setScalarAttribute(slider, 'step', step)
        setScalarAttribute(slider, 'value', ownProp(opts, 'value'))
        // Detect int type from step value
        if (step !== undefined && Number.isInteger(step) && step >= 1) {
            slider.setAttribute('type', 'int')
        }

        return {
            element: slider,
            getValue: () => {
                const raw = slider.value
                if (typeof raw === 'number') return raw
                if (typeof raw === 'string') return parseFloat(raw)
                return Number.NaN
            },
            setValue: (v) => { slider.value = v }
        }
    }

    createSelect(options) {
        const opts = isRecord(options) ? options : {}
        const choices = filterChoiceRecords(ownProp(opts, 'choices'))
        const dropdown = document.createElement('select-dropdown')
        if (dropdown.style) dropdown.style.width = '100%'
        const initialValue = ownProp(opts, 'value')

        // Build items using SelectDropdown's {value, text} format
        let selectedIndex = 0
        const items = choices.map((choice, i) => {
            if (this._valuesEqual(ownProp(choice, 'value'), initialValue)) {
                selectedIndex = i
            }
            return { value: String(i), text: safeText(ownProp(choice, 'label')) }
        })

        // Set options after connected without overwriting newer setChoices() calls
        let currentChoices = choices
        let choicesVersion = 0
        let pending = true
        const currentIndex = () => pending && currentChoices.length
            ? selectedIndex
            : parseChoiceIndex(dropdown.value, currentChoices.length)
        const initialVersion = choicesVersion
        const applyInitialOptions = () => {
            if (choicesVersion !== initialVersion) return
            if (dropdown.setOptions) {
                dropdown.setOptions(items)
                if (choices.length) dropdown.value = String(selectedIndex)
                pending = false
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
                const idx = currentIndex()
                return idx >= 0 ? ownProp(currentChoices[idx], 'value') : undefined
            },
            setValue: (v) => {
                for (let i = 0; i < currentChoices.length; i++) {
                    if (this._valuesEqual(ownProp(currentChoices[i], 'value'), v)) {
                        selectedIndex = i
                        dropdown.value = String(i)
                        return
                    }
                }
            },
            getSelectedData: () => {
                const idx = currentIndex()
                const choice = idx >= 0 ? currentChoices[idx] : null
                const data = ownProp(choice, 'data')
                return isRecord(data) ? data : {}
            },
            setChoices: (newChoices) => {
                choicesVersion++
                const safeChoices = filterChoiceRecords(newChoices)
                currentChoices = safeChoices
                selectedIndex = 0
                const newItems = safeChoices.map((choice, i) => ({
                    value: String(i),
                    text: safeText(ownProp(choice, 'label'))
                }))
                if (dropdown.setOptions) {
                    dropdown.setOptions(newItems)
                    dropdown.value = safeChoices.length ? '0' : ''
                    pending = false
                }
            }
        }
    }

    createToggle(options) {
        const opts = isRecord(options) ? options : {}
        const toggle = document.createElement('toggle-switch')
        if (ownProp(opts, 'value')) toggle.setAttribute('checked', '')

        return {
            element: toggle,
            getValue: () => toggle.checked,
            setValue: (v) => { toggle.checked = !!v }
        }
    }

    createColorPicker(options) {
        const opts = isRecord(options) ? options : {}
        const picker = document.createElement('color-picker')
        const hasAlpha = Boolean(ownProp(opts, 'hasAlpha'))
        const initialValue = ownProp(opts, 'value')
        if (picker.dataset) picker.dataset.alphaSupported = String(hasAlpha)

        // Convert 0-1 RGB array to hex
        const toHexChannel = (value) => {
            const clamped = clampUnit(value, 0)
            return Math.round(clamped * 255).toString(16).padStart(2, '0')
        }
        const toHex = (arr) => {
            if (!isNumericSequence(arr)) return '#000000'
            const r = !Array.isArray(arr) || Object.hasOwn(arr, 0) ? arr[0] : 0
            const g = !Array.isArray(arr) || Object.hasOwn(arr, 1) ? arr[1] : 0
            const b = !Array.isArray(arr) || Object.hasOwn(arr, 2) ? arr[2] : 0
            return `#${toHexChannel(r)}${toHexChannel(g)}${toHexChannel(b)}`
        }

        picker.setAttribute('value', toHex(initialValue))

        let currentAlpha = isNumericSequence(initialValue) && initialValue.length >= 4 &&
            (!Array.isArray(initialValue) || Object.hasOwn(initialValue, 3))
            ? clampUnit(initialValue[3], 1)
            : 1

        return {
            element: picker,
            getValue: () => {
                const [r, g, b] = parseHexColorRgb(picker.value)
                return hasAlpha ? [r, g, b, currentAlpha] : [r, g, b]
            },
            setValue: (v) => {
                picker.value = toHex(v)
                if (hasAlpha && isNumericSequence(v) && v.length >= 4 && (!Array.isArray(v) || Object.hasOwn(v, 3))) {
                    currentAlpha = clampUnit(v[3], 1)
                }
            }
        }
    }

    createVector2dPicker(options) {
        const opts = isRecord(options) ? options : {}
        const picker = document.createElement('vector2d-picker')
        const rawVal = ownProp(opts, 'value')
        const val = isNumericSequence(rawVal)
            ? [
                finiteOr(!Array.isArray(rawVal) || Object.hasOwn(rawVal, 0) ? rawVal[0] : 0, 0),
                finiteOr(!Array.isArray(rawVal) || Object.hasOwn(rawVal, 1) ? rawVal[1] : 0, 0),
            ]
            : [0, 0]

        setScalarAttribute(picker, 'min', ownProp(opts, 'min'))
        setScalarAttribute(picker, 'max', ownProp(opts, 'max'))
        setScalarAttribute(picker, 'step', ownProp(opts, 'step'))
        picker.setAttribute('value', JSON.stringify(val))

        return {
            element: picker,
            getValue: () => readVectorValue(picker.value, 2),
            setValue: (v) => {
                if (isNumericSequence(v)) {
                    picker.value = {
                        x: finiteOr(!Array.isArray(v) || Object.hasOwn(v, 0) ? v[0] : 0, 0),
                        y: finiteOr(!Array.isArray(v) || Object.hasOwn(v, 1) ? v[1] : 0, 0),
                    }
                }
            }
        }
    }

    createVector3dPicker(options) {
        const opts = isRecord(options) ? options : {}
        const picker = document.createElement('vector3d-picker')
        const rawVal = ownProp(opts, 'value')
        const val = isNumericSequence(rawVal)
            ? [
                finiteOr(!Array.isArray(rawVal) || Object.hasOwn(rawVal, 0) ? rawVal[0] : 0, 0),
                finiteOr(!Array.isArray(rawVal) || Object.hasOwn(rawVal, 1) ? rawVal[1] : 0, 0),
                finiteOr(!Array.isArray(rawVal) || Object.hasOwn(rawVal, 2) ? rawVal[2] : 0, 0),
            ]
            : [0, 0, 0]

        setScalarAttribute(picker, 'min', ownProp(opts, 'min'))
        setScalarAttribute(picker, 'max', ownProp(opts, 'max'))
        setScalarAttribute(picker, 'step', ownProp(opts, 'step'))
        picker.setAttribute('value', JSON.stringify(val))

        return {
            element: picker,
            getValue: () => readVectorValue(picker.value, 3),
            setValue: (v) => {
                if (isNumericSequence(v)) {
                    picker.value = {
                        x: finiteOr(!Array.isArray(v) || Object.hasOwn(v, 0) ? v[0] : 0, 0),
                        y: finiteOr(!Array.isArray(v) || Object.hasOwn(v, 1) ? v[1] : 0, 0),
                        z: finiteOr(!Array.isArray(v) || Object.hasOwn(v, 2) ? v[2] : 0, 0),
                    }
                }
            }
        }
    }

    createButton(options) {
        const opts = isRecord(options) ? options : {}
        const button = document.createElement('button')
        button.textContent = safeText(ownProp(opts, 'label'))
        button.className = 'hf-action-btn'
        const tooltip = ownProp(opts, 'tooltip')
        if (tooltip) {
            button.classList?.add('tooltip')
            if (button.dataset) button.dataset.title = safeText(tooltip)
        }

        return {
            element: button,
            getValue: () => false,
            setValue: () => {}
        }
    }
}
