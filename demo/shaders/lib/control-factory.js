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
            return JSON.stringify(val)
        } catch {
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
    }
    return String(val)
}

function finiteOr(value, fallback = 0) {
    return Number.isFinite(value) ? value : fallback
}

function isNumericSequence(value) {
    return Array.isArray(value) ||
        (ArrayBuffer.isView(value) && !(value instanceof DataView) &&
         !(value instanceof BigInt64Array) && !(value instanceof BigUint64Array))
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
        const opts = options && typeof options === 'object' ? options : {}
        const choices = Array.isArray(opts.choices) ? opts.choices.filter(c => c && typeof c === 'object') : []
        const select = document.createElement('select')
        if (opts.className) select.className = opts.className
        select.name = opts.name || 'select'

        let selectedIndex = 0
        choices.forEach((choice, i) => {
            const option = document.createElement('option')
            option.value = i
            option.textContent = choice.label ?? ''
            // Store custom data attributes
            if (choice.data && typeof choice.data === 'object') {
                for (const [key, val] of Object.entries(choice.data)) {
                    option.dataset[key] = serializeDatasetValue(val)
                }
            }
            // Match by value
            if (this._valuesEqual(choice.value, opts.value)) {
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
                return currentChoices[select.selectedIndex]?.value
            },
            setValue: (v) => {
                for (let i = 0; i < currentChoices.length; i++) {
                    if (this._valuesEqual(currentChoices[i]?.value, v)) {
                        select.selectedIndex = i
                        return
                    }
                }
            },
            getSelectedData: () => {
                const opt = select.options?.[select.selectedIndex]
                return opt?.dataset || {}
            },
            /**
             * Update the available choices dynamically
             * @param {Array<{value: *, label: string, data?: object}>} newChoices
             */
            setChoices: (newChoices) => {
                // Clear existing options
                select.innerHTML = ''
                const safeChoices = Array.isArray(newChoices) ? newChoices.filter(c => c && typeof c === 'object') : []
                currentChoices = safeChoices

                // Add new options
                safeChoices.forEach((choice, i) => {
                    const option = document.createElement('option')
                    option.value = i
                    option.textContent = choice.label ?? ''
                    if (choice.data && typeof choice.data === 'object') {
                        for (const [key, val] of Object.entries(choice.data)) {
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
        const opts = options && typeof options === 'object' ? options : {}
        const slider = document.createElement('input')
        slider.type = 'range'
        if (opts.className) slider.className = opts.className
        slider.min = opts.min
        slider.max = opts.max
        if (opts.step !== undefined) slider.step = opts.step
        slider.value = opts.value

        return {
            element: slider,
            getValue: () => parseFloat(slider.value),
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
        const opts = options && typeof options === 'object' ? options : {}
        const toggle = document.createElement('toggle-switch')
        toggle.checked = !!opts.value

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
        const opts = options && typeof options === 'object' ? options : {}
        const colorInput = document.createElement('input')
        colorInput.type = 'color'
        if (opts.className) colorInput.className = opts.className

        // Convert array to hex
        const toHexChannel = (value) => {
            const clamped = clampUnit(value, 0)
            return Math.round(clamped * 255).toString(16).padStart(2, '0')
        }
        const toHex = (arr) => {
            if (!isNumericSequence(arr)) return '#000000'
            return `#${toHexChannel(arr[0])}${toHexChannel(arr[1])}${toHexChannel(arr[2])}`
        }

        colorInput.value = toHex(opts.value)

        // Store alpha separately since HTML color input doesn't support it
        let currentAlpha = isNumericSequence(opts.value) && opts.value.length >= 4
            ? clampUnit(opts.value[3], 1)
            : 1

        return {
            element: colorInput,
            getValue: () => {
                const [r, g, b] = parseHexColorRgb(colorInput.value)
                return opts.hasAlpha ? [r, g, b, currentAlpha] : [r, g, b]
            },
            setValue: (v) => {
                colorInput.value = toHex(v)
                if (opts.hasAlpha && isNumericSequence(v) && v.length >= 4) {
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
        const opts = options && typeof options === 'object' ? options : {}
        // Default: two sliders as fallback
        const container = document.createElement('div')
        container.className = 'vector-picker-fallback'

        const min = opts.min ?? -1
        const max = opts.max ?? 1
        const step = opts.step ?? 0.01
        const val = isNumericSequence(opts.value) ? opts.value : [0, 0]

        const sliders = ['x', 'y'].map((axis, i) => {
            const row = document.createElement('div')
            const label = document.createElement('span')
            label.textContent = axis + ': '
            const slider = document.createElement('input')
            slider.type = 'range'
            slider.min = min
            slider.max = max
            slider.step = step
            slider.value = finiteOr(val[i], 0)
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
                    sliders.forEach((s, i) => { s.value = finiteOr(v[i], 0) })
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
        const opts = options && typeof options === 'object' ? options : {}
        // Default: three sliders as fallback
        const container = document.createElement('div')
        container.className = 'vector-picker-fallback'

        const min = opts.min ?? -1
        const max = opts.max ?? 1
        const step = opts.step ?? 0.01
        const val = isNumericSequence(opts.value) ? opts.value : [0, 0, 0]

        const sliders = ['x', 'y', 'z'].map((axis, i) => {
            const row = document.createElement('div')
            const label = document.createElement('span')
            label.textContent = axis + ': '
            const slider = document.createElement('input')
            slider.type = 'range'
            slider.min = min
            slider.max = max
            slider.step = step
            slider.value = finiteOr(val[i], 0)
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
                    sliders.forEach((s, i) => { s.value = finiteOr(v[i], 0) })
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
        const opts = options && typeof options === 'object' ? options : {}
        const button = document.createElement('button')
        button.textContent = opts.label ?? ''
        if (opts.className) button.className = opts.className
        if (opts.tooltip) {
            button.classList.add('tooltip')
            button.dataset.title = opts.tooltip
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
        const opts = options && typeof options === 'object' ? options : {}
        const span = document.createElement('span')
        span.textContent = opts.text ?? ''
        if (opts.className) span.className = opts.className

        return {
            element: span,
            getValue: () => span.textContent,
            setValue: (v) => { span.textContent = v ?? '' }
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
        const opts = options && typeof options === 'object' ? options : {}
        const span = document.createElement('span')
        if (opts.className) span.className = opts.className
        span.textContent = opts.value ?? ''

        return {
            element: span,
            getValue: () => span.textContent,
            setValue: (v) => { span.textContent = v ?? '' }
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
            if (Array.isArray(a)) {
                if (a.length !== b.length) return false
                for (let i = 0; i < a.length; i++) {
                    if (!this._valuesEqual(a[i], b[i], pairs)) return false
                }
                return true
            }
            const keysA = Object.keys(a)
            const keysB = Object.keys(b)
            if (keysA.length !== keysB.length) return false
            for (const key of keysA) {
                if (!Object.hasOwn(b, key)) return false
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
