/**
 * Control Factory for Noisemaker Shader Demo
 *
 * This module provides a pluggable interface for creating UI controls.
 * Downstream projects can provide their own ControlFactory implementation
 * to substitute custom web components for the default HTML elements.
 *
 * ## Architecture
 *
 * Each control method returns a ControlHandle object with:
 * - `element`: The DOM element to append to the container
 * - `getValue()`: Returns the current control value
 * - `setValue(v)`: Updates the control to display value v
 *
 * The UIController stores these handles on control groups (`controlGroup._controlHandle`)
 * so that controls can be updated without knowing their implementation.
 *
 * ## Usage
 *
 * ```javascript
 * import { ControlFactory, UIController } from './lib/demo-ui.js'
 *
 * // Custom factory using web components
 * class CustomControlFactory extends ControlFactory {
 *     createSelect(options) {
 *         const el = document.createElement('my-custom-dropdown')
 *         el.items = options.choices.map(c => ({ value: c.value, label: c.label }))
 *         el.value = options.value
 *         return {
 *             element: el,
 *             getValue: () => el.value,
 *             setValue: (v) => { el.value = v }
 *         }
 *     }
 *
 *     createSlider(options) {
 *         const el = document.createElement('my-custom-slider')
 *         el.min = options.min
 *         el.max = options.max
 *         el.value = options.value
 *         return {
 *             element: el,
 *             getValue: () => el.value,
 *             setValue: (v) => { el.value = v }
 *         }
 *     }
 * }
 *
 * const ui = new UIController(renderer, {
 *     controlFactory: new CustomControlFactory(),
 *     // ... other options
 * })
 * ```
 *
 * ## Current Integration Point
 *
 * The UIController currently stores control handles on control group elements
 * (`container._controlHandle`) after creating each control. The `checkStructureAndApplyState`
 * method checks for these handles first:
 *
 * ```javascript
 * if (controlGroup._controlHandle?.setValue) {
 *     controlGroup._controlHandle.setValue(value)
 * }
 * ```
 *
 * This allows downstream projects to:
 * 1. Extend this class and override `create*` methods
 * 2. OR subclass UIController and override `_create*Control` methods
 * 3. OR replace control elements post-creation and attach `_controlHandle`
 */

/**
 * @typedef {object} ControlHandle
 * @property {HTMLElement} element - The DOM element for the control
 * @property {function(): *} getValue - Get the current control value
 * @property {function(*): void} setValue - Set the control value
 * @property {function(function): void} [onChange] - Optional: set change handler (if not using events)
 * @property {function(Array<{value: *, label: string}>): void} [setChoices] - Optional: update dropdown choices dynamically (select controls only)
 */

/**
 * Default control factory using native HTML elements.
 * Override methods to substitute custom web components.
 */
const typedArrayTag = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype),
    Symbol.toStringTag,
)?.get
const dateGetTime = Date.prototype.getTime
const regExpSource = Object.getOwnPropertyDescriptor(RegExp.prototype, 'source')?.get
const regExpFlags = Object.getOwnPropertyDescriptor(RegExp.prototype, 'flags')?.get
const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size')?.get
const mapHas = Map.prototype.has
const mapGet = Map.prototype.get
const mapEntries = Map.prototype.entries
const setSize = Object.getOwnPropertyDescriptor(Set.prototype, 'size')?.get
const setHas = Set.prototype.has
const setValues = Set.prototype.values
const dataViewByteLength = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength')?.get

function dateTimeOrNull(value) {
    if (value instanceof Date) return dateGetTime.call(value)
    if (value instanceof Object) return null
    try {
        return dateGetTime.call(value)
    } catch {
        return null
    }
}

function regExpPartsOrNull(value) {
    if (value instanceof RegExp) return [regExpSource.call(value), regExpFlags.call(value)]
    if (value instanceof Object) return null
    try {
        const source = regExpSource.call(value)
        return [source, regExpFlags.call(value)]
    } catch {
        return null
    }
}

function isMapInstance(value) {
    if (value instanceof Map) return true
    if (value instanceof Object) return false
    try {
        mapSize.call(value)
        return true
    } catch {
        return false
    }
}

function isSetInstance(value) {
    if (value instanceof Set) return true
    if (value instanceof Object) return false
    try {
        setSize.call(value)
        return true
    } catch {
        return false
    }
}

function viewTag(value) {
    const tag = typedArrayTag ? typedArrayTag.call(value) : undefined
    if (tag) return tag
    try {
        dataViewByteLength.call(value)
        return 'DataView'
    } catch {
        return undefined
    }
}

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

function serializeDatasetValue(val) {
    if (val === null || val === undefined) return ''
    if (typeof val === 'symbol') return val.toString()
    if (typeof val === 'object') {
        try {
            const json = JSON.stringify(val)
            if (typeof json === 'string') return json
        } catch {
            // Fall through to String(val) / toString fallback.
        }
        try {
            return String(val)
        } catch {
            try {
                return Object.prototype.toString.call(val)
            } catch {
                return '[unformattable value]'
            }
        }
    }
    return String(val)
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

export class ControlFactory {
    /**
     * Create a select/dropdown control
     * @param {object} options
     * @param {Array<{value: *, label: string, data?: object}>} options.choices - Available options
     * @param {*} options.value - Initial selected value
     * @param {string} [options.className] - CSS class name
     * @returns {ControlHandle}
     */
    createSelect(options) {
        const opts = isRecord(options) ? options : {}
        const choices = filterChoiceRecords(ownProp(opts, 'choices'))
        const select = document.createElement('select')
        const className = ownProp(opts, 'className')
        if (typeof className === 'string' && className) select.className = className
        const name = ownProp(opts, 'name')
        select.name = typeof name === 'string' && name ? name : 'select'
        const initialValue = ownProp(opts, 'value')

        let selectedIndex = 0
        choices.forEach((choice, i) => {
            const option = document.createElement('option')
            option.value = i
            option.textContent = safeText(ownProp(choice, 'label'))
            // Store custom data attributes
            const choiceData = ownProp(choice, 'data')
            if (isRecord(choiceData)) {
                for (const [key, val] of Object.entries(choiceData)) {
                    option.dataset[key] = serializeDatasetValue(val)
                }
            }
            // Match by value
            if (this._valuesEqual(ownProp(choice, 'value'), initialValue)) {
                selectedIndex = i
            }
            select.appendChild(option)
        })
        select.selectedIndex = choices.length ? selectedIndex : -1

        // Keep reference to choices for getValue/setValue
        let currentChoices = choices

        return {
            element: select,
            getValue: () => {
                // Return the original choice value, not the index
                const idx = select.selectedIndex
                return Number.isInteger(idx) && idx >= 0 && idx < currentChoices.length
                    ? ownProp(currentChoices[idx], 'value')
                    : undefined
            },
            setValue: (v) => {
                for (let i = 0; i < currentChoices.length; i++) {
                    if (this._valuesEqual(ownProp(currentChoices[i], 'value'), v)) {
                        select.selectedIndex = i
                        return
                    }
                }
            },
            getSelectedData: () => {
                const idx = select.selectedIndex
                const optsList = select.options
                const opt = optsList && Number.isInteger(idx) && idx >= 0 && idx < optsList.length ? optsList[idx] : undefined
                return opt?.dataset || {}
            },
            /**
             * Update the available choices dynamically
             * @param {Array<{value: *, label: string, data?: object}>} newChoices
             */
            setChoices: (newChoices) => {
                // Clear existing options
                select.innerHTML = ''
                const safeChoices = filterChoiceRecords(newChoices)
                currentChoices = safeChoices

                // Add new options
                safeChoices.forEach((choice, i) => {
                    const option = document.createElement('option')
                    option.value = i
                    option.textContent = safeText(ownProp(choice, 'label'))
                    const choiceData = ownProp(choice, 'data')
                    if (isRecord(choiceData)) {
                        for (const [key, val] of Object.entries(choiceData)) {
                            option.dataset[key] = serializeDatasetValue(val)
                        }
                    }
                    select.appendChild(option)
                })

                select.selectedIndex = safeChoices.length ? 0 : -1
            }
        }
    }

    /**
     * Create a slider/range control
     * @param {object} options
     * @param {number} options.value - Initial value
     * @param {number} options.min - Minimum value
     * @param {number} options.max - Maximum value
     * @param {number} [options.step] - Step increment
     * @param {string} [options.className] - CSS class name
     * @returns {ControlHandle}
     */
    createSlider(options) {
        const opts = isRecord(options) ? options : {}
        const slider = document.createElement('input')
        slider.type = 'range'
        const className = ownProp(opts, 'className')
        if (typeof className === 'string' && className) slider.className = className
        slider.min = ownProp(opts, 'min')
        slider.max = ownProp(opts, 'max')
        const step = ownProp(opts, 'step')
        if (step !== undefined) slider.step = step
        slider.value = ownProp(opts, 'value')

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

    /**
     * Create a toggle/switch control for boolean values
     * @param {object} options
     * @param {boolean} options.value - Initial checked state
     * @param {string} [options.className] - CSS class name
     * @returns {ControlHandle}
     */
    createToggle(options) {
        const opts = isRecord(options) ? options : {}
        const toggle = document.createElement('toggle-switch')
        toggle.checked = !!ownProp(opts, 'value')

        return {
            element: toggle,
            getValue: () => toggle.checked,
            setValue: (v) => { toggle.checked = !!v }
        }
    }

    /**
     * Create a color picker control
     * @param {object} options
     * @param {Array<number>} options.value - RGB or RGBA array (0-1 range)
     * @param {boolean} [options.hasAlpha] - Whether to include alpha channel
     * @param {string} [options.className] - CSS class name
     * @returns {ControlHandle}
     */
    createColorPicker(options) {
        const opts = isRecord(options) ? options : {}
        const colorInput = document.createElement('input')
        colorInput.type = 'color'
        const className = ownProp(opts, 'className')
        if (typeof className === 'string' && className) colorInput.className = className
        const hasAlpha = Boolean(ownProp(opts, 'hasAlpha'))
        const initialValue = ownProp(opts, 'value')

        // Convert array to hex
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

        colorInput.value = toHex(initialValue)

        // Store alpha separately since HTML color input doesn't support it
        let currentAlpha = isNumericSequence(initialValue) && initialValue.length >= 4 &&
            (!Array.isArray(initialValue) || Object.hasOwn(initialValue, 3))
            ? clampUnit(initialValue[3], 1)
            : 1

        return {
            element: colorInput,
            getValue: () => {
                const [r, g, b] = parseHexColorRgb(colorInput.value)
                return hasAlpha ? [r, g, b, currentAlpha] : [r, g, b]
            },
            setValue: (v) => {
                colorInput.value = toHex(v)
                if (hasAlpha && isNumericSequence(v) && v.length >= 4 && (!Array.isArray(v) || Object.hasOwn(v, 3))) {
                    currentAlpha = clampUnit(v[3], 1)
                }
            }
        }
    }

    /**
     * Create a 2D vector picker control
     * @param {object} options
     * @param {Array<number>} options.value - [x, y] array
     * @param {number} [options.min] - Minimum value for both axes (default: -1)
     * @param {number} [options.max] - Maximum value for both axes (default: 1)
     * @param {number} [options.step] - Step increment (default: 0.01)
     * @returns {ControlHandle}
     */
    createVector2dPicker(options) {
        const opts = isRecord(options) ? options : {}
        // Default: two sliders as fallback
        const container = document.createElement('div')
        container.className = 'vector-picker-fallback'

        const min = ownProp(opts, 'min') ?? -1
        const max = ownProp(opts, 'max') ?? 1
        const step = ownProp(opts, 'step') ?? 0.01
        const rawVal = ownProp(opts, 'value')
        const val = isNumericSequence(rawVal) ? rawVal : [0, 0]

        const sliders = ['x', 'y'].map((axis, i) => {
            const row = document.createElement('div')
            const label = document.createElement('span')
            label.textContent = axis + ': '
            const slider = document.createElement('input')
            slider.type = 'range'
            slider.min = min
            slider.max = max
            slider.step = step
            slider.value = finiteOr(!Array.isArray(val) || Object.hasOwn(val, i) ? val[i] : 0, 0)
            row.appendChild(label)
            row.appendChild(slider)
            container.appendChild(row)
            return slider
        })

        return {
            element: container,
            getValue: () => sliders.map(s => finiteOr(parseFloat(s.value), 0)),
            setValue: (v) => {
                if (isNumericSequence(v)) {
                    sliders.forEach((s, i) => { s.value = finiteOr(!Array.isArray(v) || Object.hasOwn(v, i) ? v[i] : 0, 0) })
                }
            }
        }
    }

    /**
     * Create a 3D vector picker control
     * @param {object} options
     * @param {Array<number>} options.value - [x, y, z] array
     * @param {number} [options.min] - Minimum value for all axes (default: -1)
     * @param {number} [options.max] - Maximum value for all axes (default: 1)
     * @param {number} [options.step] - Step increment (default: 0.01)
     * @returns {ControlHandle}
     */
    createVector3dPicker(options) {
        const opts = isRecord(options) ? options : {}
        // Default: three sliders as fallback
        const container = document.createElement('div')
        container.className = 'vector-picker-fallback'

        const min = ownProp(opts, 'min') ?? -1
        const max = ownProp(opts, 'max') ?? 1
        const step = ownProp(opts, 'step') ?? 0.01
        const rawVal = ownProp(opts, 'value')
        const val = isNumericSequence(rawVal) ? rawVal : [0, 0, 0]

        const sliders = ['x', 'y', 'z'].map((axis, i) => {
            const row = document.createElement('div')
            const label = document.createElement('span')
            label.textContent = axis + ': '
            const slider = document.createElement('input')
            slider.type = 'range'
            slider.min = min
            slider.max = max
            slider.step = step
            slider.value = finiteOr(!Array.isArray(val) || Object.hasOwn(val, i) ? val[i] : 0, 0)
            row.appendChild(label)
            row.appendChild(slider)
            container.appendChild(row)
            return slider
        })

        return {
            element: container,
            getValue: () => sliders.map(s => finiteOr(parseFloat(s.value), 0)),
            setValue: (v) => {
                if (isNumericSequence(v)) {
                    sliders.forEach((s, i) => { s.value = finiteOr(!Array.isArray(v) || Object.hasOwn(v, i) ? v[i] : 0, 0) })
                }
            }
        }
    }

    /**
     * Create a button control (momentary trigger)
     * @param {object} options
     * @param {string} options.label - Button text
     * @param {string} [options.className] - CSS class name
     * @param {string} [options.tooltip] - Tooltip text
     * @returns {ControlHandle}
     */
    createButton(options) {
        const opts = isRecord(options) ? options : {}
        const button = document.createElement('button')
        button.textContent = safeText(ownProp(opts, 'label'))
        const className = ownProp(opts, 'className')
        if (typeof className === 'string' && className) button.className = className
        const tooltip = ownProp(opts, 'tooltip')
        if (tooltip) {
            button.classList?.add('tooltip')
            if (button.dataset) button.dataset.title = safeText(tooltip)
        }

        // Buttons don't have get/set values in the traditional sense
        // The change event IS the action
        return {
            element: button,
            getValue: () => false,
            setValue: () => {}
        }
    }

    /**
     * Create a text display element (for read-only values like "automatic")
     * @param {object} options
     * @param {string} options.text - Display text
     * @param {string} [options.className] - CSS class name
     * @returns {ControlHandle}
     */
    createTextDisplay(options) {
        const opts = isRecord(options) ? options : {}
        const span = document.createElement('span')
        span.textContent = safeText(ownProp(opts, 'text'))
        const className = ownProp(opts, 'className')
        if (typeof className === 'string' && className) span.className = className

        return {
            element: span,
            getValue: () => span.textContent,
            setValue: (v) => { span.textContent = safeText(v) }
        }
    }

    /**
     * Create a value display element (for showing slider values, etc.)
     * @param {object} options
     * @param {string|number} options.value - Display value
     * @param {string} [options.className] - CSS class name
     * @returns {ControlHandle}
     */
    createValueDisplay(options) {
        const opts = isRecord(options) ? options : {}
        const span = document.createElement('span')
        const className = ownProp(opts, 'className')
        if (typeof className === 'string' && className) span.className = className
        span.textContent = safeText(ownProp(opts, 'value'))

        return {
            element: span,
            getValue: () => span.textContent,
            setValue: (v) => { span.textContent = safeText(v) }
        }
    }

    /**
     * Helper to compare values for equality (handles objects, arrays, null)
     * @private
     */
    _valuesEqual(a, b, seen = null) {
        if (a === b) return true
        if (a == null || b == null) return false
        if (typeof a !== typeof b) return false
        if (typeof a !== 'object') return false
        if (Array.isArray(a) !== Array.isArray(b)) return false
        const pairs = seen || new WeakMap()
        let matched = pairs.get(a)
        if (matched && matched.has(b)) return true
        if (!matched) {
            matched = new WeakSet()
            pairs.set(a, matched)
        }
        matched.add(b)
        try {
            const timeA = dateTimeOrNull(a)
            const timeB = dateTimeOrNull(b)
            if (timeA !== null || timeB !== null) {
                if (timeA === null || timeB === null) return false
                return Object.is(timeA, timeB)
            }
            const reA = regExpPartsOrNull(a)
            const reB = regExpPartsOrNull(b)
            if (reA !== null || reB !== null) {
                if (reA === null || reB === null) return false
                return reA[0] === reB[0] && reA[1] === reB[1]
            }
            if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
                if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) return false
                if (a.buffer?.detached || b.buffer?.detached) return false
                const tagA = viewTag(a)
                const tagB = viewTag(b)
                if (!tagA || tagA !== tagB) return false
                if (a.byteLength !== b.byteLength) return false
                const bytesA = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
                const bytesB = new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
                for (let i = 0; i < bytesA.length; i++) {
                    if (bytesA[i] !== bytesB[i]) return false
                }
                return true
            }
            const mapA = isMapInstance(a)
            const mapB = isMapInstance(b)
            if (mapA || mapB) {
                if (!mapA || !mapB) return false
                if (mapSize.call(a) !== mapSize.call(b)) return false
                for (const [k, v] of mapEntries.call(a)) {
                    if (!mapHas.call(b, k) || !this._valuesEqual(v, mapGet.call(b, k), pairs)) return false
                }
                return true
            }
            const setA = isSetInstance(a)
            const setB = isSetInstance(b)
            if (setA || setB) {
                if (!setA || !setB) return false
                if (setSize.call(a) !== setSize.call(b)) return false
                for (const v of setValues.call(a)) {
                    if (!setHas.call(b, v)) return false
                }
                return true
            }
            if (Array.isArray(a)) {
                const len = a.length
                if (len !== b.length) return false
                for (let i = 0; i < len; i++) {
                    const hasA = Object.hasOwn(a, i)
                    const hasB = Object.hasOwn(b, i)
                    if (hasA !== hasB) return false
                    if (hasA && !this._valuesEqual(a[i], b[i], pairs)) return false
                }
                return true
            }
            const keysA = Object.keys(a)
            const keysB = Object.keys(b)
            if (keysA.length !== keysB.length) return false
            for (const key of keysA) {
                if (
                    !Object.prototype.propertyIsEnumerable.call(a, key) ||
                    !Object.prototype.propertyIsEnumerable.call(b, key)
                ) return false
                if (!this._valuesEqual(a[key], b[key], pairs)) return false
            }
            return true
        } catch {
            return false
        }
    }
}

/**
 * Default factory instance - used when no custom factory is provided
 */
export const defaultControlFactory = new ControlFactory()
