/**
 * Toggle Switch Web Component
 *
 * A slider-style toggle for boolean values, replacing the default HTML checkbox.
 * Styled to match the Noisedeck design language.
 *
 * Note: This component does NOT use Shadow DOM. Styles are injected into the
 * document head once, using the 'ts-' prefix for scoping.
 *
 * @module ui/toggleSwitch
 */

/** Flag to track if styles have been injected */
let stylesInjected = false

/**
 * Inject component styles into document head (once)
 */
function injectStyles() {
    if (stylesInjected) return
    if (typeof document === 'undefined' || !document.head) return
    if (typeof document.createElement !== 'function' || typeof document.head.appendChild !== 'function') return
    if (typeof document.getElementById === 'function' && document.getElementById('toggle-switch-styles')) {
        stylesInjected = true
        return
    }

    const style = document.createElement('style')
    if (!style || typeof style !== 'object') return
    style.id = 'toggle-switch-styles'
    style.textContent = `
        toggle-switch {
            display: inline-block;
            vertical-align: middle;
            cursor: pointer;
            -webkit-tap-highlight-color: transparent;
        }

        toggle-switch[disabled] {
            cursor: not-allowed;
            opacity: 0.5;
            pointer-events: none;
        }

        toggle-switch .ts-track {
            position: relative;
            width: 2rem;
            height: 1rem;
            background: color-mix(in srgb, var(--color4, #26314f) 60%, var(--color3, #1b2538) 40%);
            border-radius: var(--ui-corner-radius-pill, 999px);
            transition: background 0.15s ease;
            box-sizing: border-box;
        }

        toggle-switch:hover .ts-track {
            background: color-mix(in srgb, var(--color4, #26314f) 75%, var(--color3, #1b2538) 25%);
        }

        toggle-switch:focus-visible {
            outline: none;
        }

        toggle-switch:focus-visible .ts-track {
            box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent3, #a5b8ff) 25%, transparent 75%);
        }

        toggle-switch .ts-track.ts-checked {
            background: color-mix(in srgb, var(--accent3, #a5b8ff) 35%, var(--color3, #1b2538) 65%);
        }

        toggle-switch:hover .ts-track.ts-checked {
            background: color-mix(in srgb, var(--accent3, #a5b8ff) 45%, var(--color3, #1b2538) 55%);
        }

        toggle-switch .ts-thumb {
            position: absolute;
            top: 50%;
            left: 0.125rem;
            transform: translateY(-50%);
            width: 0.75rem;
            height: 0.75rem;
            background: var(--color5, #98a7c8);
            border-radius: 50%;
            transition: left 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
            box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
        }

        toggle-switch .ts-track.ts-checked .ts-thumb {
            left: calc(100% - 0.875rem);
            background: var(--accent3, #a5b8ff);
            box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
        }

        toggle-switch:active .ts-thumb {
            width: 0.875rem;
        }

        toggle-switch:active .ts-track.ts-checked .ts-thumb {
            left: calc(100% - 1rem);
        }
    `
    document.head.appendChild(style)
    stylesInjected = true
}

/**
 * ToggleSwitch - Web component for boolean value toggles
 * @extends HTMLElement
 *
 * @example
 * <toggle-switch checked></toggle-switch>
 *
 * @fires change - Fires when the toggle state changes
 */
const BaseElement = typeof HTMLElement !== 'undefined' ? HTMLElement : class {}

class ToggleSwitch extends BaseElement {
    constructor() {
        super()

        /** @type {boolean} */
        this._checked = false

        /** @type {boolean} */
        this._disabled = false

        /** @type {HTMLElement|null} */
        this._track = null

        this._boundTrack = null
        this._handleTrackClick = (e) => {
            if (!e || this._disabled) return
            if (typeof e.preventDefault === 'function') e.preventDefault()
            if (typeof e.stopPropagation === 'function') e.stopPropagation()
            this._toggle()
        }
        this._handleTrackKeydown = (e) => {
            if (!e || this._disabled) return
            if (e.key === ' ' || e.key === 'Enter') {
                if (typeof e.preventDefault === 'function') e.preventDefault()
                this._toggle()
            }
        }

        this._hostClickAttached = false
        this._handleHostClick = (e) => {
            if (!e || this._disabled) return
            // Prevent double-toggle if event came from track
            if (e.target === this._track || (typeof this._track?.contains === 'function' && this._track.contains(e.target))) return
            if (typeof e.preventDefault === 'function') e.preventDefault()
            this._toggle()
        }
    }

    static get observedAttributes() {
        return ['checked', 'disabled']
    }

    connectedCallback() {
        injectStyles()
        this._render()
        this._setupEventListeners()
    }

    disconnectedCallback() {
        this._detachTrackListeners()
        if (this._hostClickAttached) {
            if (typeof this.removeEventListener === 'function') {
                this.removeEventListener('click', this._handleHostClick)
            }
            this._hostClickAttached = false
        }
    }

    attributeChangedCallback(name, oldVal, newVal) {
        if (name === 'checked') {
            this._checked = newVal !== null && newVal !== undefined
        } else if (name === 'disabled') {
            this._disabled = newVal !== null && newVal !== undefined
        }
        this._updateVisualState()
    }

    /** @returns {boolean} Current checked state */
    get checked() {
        return this._checked
    }

    /** @param {boolean} val - New checked state */
    set checked(val) {
        const newVal = Boolean(val)
        if (this._checked !== newVal) {
            this._checked = newVal
            if (newVal) {
                if (typeof this.setAttribute === 'function') this.setAttribute('checked', '')
            } else {
                if (typeof this.removeAttribute === 'function') this.removeAttribute('checked')
            }
            this._updateVisualState()
        }
    }

    /** @returns {boolean} Current disabled state */
    get disabled() {
        return this._disabled
    }

    /** @param {boolean} val - New disabled state */
    set disabled(val) {
        const newVal = Boolean(val)
        if (this._disabled !== newVal) {
            this._disabled = newVal
            if (newVal) {
                if (typeof this.setAttribute === 'function') this.setAttribute('disabled', '')
            } else {
                if (typeof this.removeAttribute === 'function') this.removeAttribute('disabled')
            }
            this._updateVisualState()
        }
    }

    _detachTrackListeners() {
        if (this._boundTrack && typeof this._boundTrack.removeEventListener === 'function') {
            this._boundTrack.removeEventListener('click', this._handleTrackClick)
            this._boundTrack.removeEventListener('keydown', this._handleTrackKeydown)
        }
        this._boundTrack = null
    }

    /**
     * Render the component's DOM
     * @private
     */
    _render() {
        this._detachTrackListeners()
        this.innerHTML = `
            <div class="ts-track" role="switch" aria-checked="false" tabindex="0">
                <div class="ts-thumb"></div>
            </div>
        `
        this._track = typeof this.querySelector === 'function' ? this.querySelector('.ts-track') : null

        // Sync initial state from attributes
        this._checked = typeof this.hasAttribute === 'function' ? Boolean(this.hasAttribute('checked')) : this._checked
        this._disabled = typeof this.hasAttribute === 'function' ? Boolean(this.hasAttribute('disabled')) : this._disabled
        this._updateVisualState()
    }

    /**
     * Set up event listeners
     * @private
     */
    _setupEventListeners() {
        if (!this._track) {
            this._detachTrackListeners()
            return
        }

        if (this._boundTrack !== this._track) {
            this._detachTrackListeners()
            if (typeof this._track.addEventListener === 'function') {
                this._track.addEventListener('click', this._handleTrackClick)
                this._track.addEventListener('keydown', this._handleTrackKeydown)
                this._boundTrack = this._track
            }
        }

        // Also listen on host element for clicks that miss the track (attach once per connection)
        if (!this._hostClickAttached && typeof this.addEventListener === 'function') {
            this.addEventListener('click', this._handleHostClick)
            this._hostClickAttached = true
        }
    }

    /**
     * Toggle the checked state
     * @private
     */
    _toggle() {
        this.checked = !this._checked
        if (typeof this.dispatchEvent === 'function' && typeof Event === 'function') {
            this.dispatchEvent(new Event('change', { bubbles: true }))
        }
    }

    /**
     * Update the visual state to match the checked property
     * @private
     */
    _updateVisualState() {
        if (!this._track) return
        if (typeof this._track.classList?.toggle === 'function') {
            this._track.classList.toggle('ts-checked', this._checked)
        }
        if (typeof this._track.setAttribute === 'function') {
            this._track.setAttribute('aria-checked', String(this._checked))
            this._track.setAttribute('aria-disabled', String(this._disabled))
            this._track.setAttribute('tabindex', this._disabled ? '-1' : '0')
        }
    }
}

// Guard against re-definition (allows local overrides to take precedence)
if (
    typeof customElements !== 'undefined' &&
    typeof customElements.define === 'function' &&
    (typeof customElements.get !== 'function' || !customElements.get('toggle-switch'))
) {
    customElements.define('toggle-switch', ToggleSwitch)
}

export { ToggleSwitch }
