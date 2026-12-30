/**
 * Custom Effect Selector Web Component
 *
 * A stylable dropdown replacement that supports rich formatting for effect names
 * and descriptions, with grouped categories.
 *
 * Note: This component does NOT use Shadow DOM. Styles are injected into the
 * document head once, using the 'es-' prefix for scoping.
 */

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeString(value) {
    if (value == null) return ''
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

/**
 * Convert camelCase to space-separated words
 * @param {string} str - camelCase string
 * @returns {string} Space-separated string
 */
function camelToSpaceCase(str) {
    return safeString(str)
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
}

/** Flag to track if styles have been injected */
let stylesInjected = false

/**
 * Inject component styles into document head (once)
 */
function injectStyles() {
    if (stylesInjected) return
    if (typeof document === 'undefined' || !document.head) return
    if (typeof document.getElementById === 'function' && document.getElementById('effect-select-styles')) {
        stylesInjected = true
        return
    }
    stylesInjected = true

    const style = document.createElement('style')
    style.id = 'effect-select-styles'
    style.textContent = `
        effect-select {
            display: block;
            position: relative;
            font-family: var(--hf-font-family);
            width: 280px;
        }

        effect-select.open {
            z-index: 10000;
        }

        effect-select .es-trigger {
            width: 100%;
            padding: 0.25rem 0.375rem;
            padding-right: 1.5rem;
            background: color-mix(in srgb, var(--accent3) 15%, transparent 85%);
            border: 1px solid color-mix(in srgb, var(--accent3) 25%, transparent 75%);
            border-radius: var(--ui-corner-radius-small, 0.375rem);
            color: var(--color6, #d9deeb);
            font-family: var(--hf-font-family);
            font-size: 0.6875rem;
            font-weight: 560;
            outline: none;
            cursor: pointer;
            transition: all 0.15s ease;
            text-align: left;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            position: relative;
            box-sizing: border-box;
        }

        effect-select .es-trigger-name {
            font-size: 0.6875rem;
            font-weight: 600;
            color: var(--color6, #d9deeb);
        }

        effect-select .es-trigger-description {
            font-size: 0.625rem;
            font-weight: 400;
            color: var(--color5, #98a7c8);
        }

        effect-select .es-trigger::after {
            content: '▼';
            position: absolute;
            right: 0.375rem;
            top: 50%;
            transform: translateY(-50%);
            font-size: 0.5rem;
            opacity: 0.6;
            pointer-events: none;
        }

        effect-select .es-trigger:hover {
            background: color-mix(in srgb, var(--accent3) 22%, transparent 78%);
            border-color: color-mix(in srgb, var(--accent3) 35%, transparent 65%);
        }

        effect-select .es-trigger:focus,
        effect-select.open .es-trigger {
            border-color: var(--accent3, #a5b8ff);
            background: color-mix(in srgb, var(--accent3) 25%, transparent 75%);
            box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent3) 25%, transparent 75%);
        }

        effect-select .es-dropdown {
            display: none;
            position: absolute;
            top: calc(100% + 0.25rem);
            left: 0;
            min-width: 100%;
            width: max-content;
            max-width: 500px;
            max-height: 400px;
            overflow-y: auto;
            overflow-x: hidden;
            background: color-mix(in srgb, var(--color2, #101522) 95%, transparent 5%);
            border: 1px solid color-mix(in srgb, var(--accent3) 35%, transparent 65%);
            border-radius: var(--ui-corner-radius-small, 0.375rem);
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
            z-index: 10000;
            backdrop-filter: blur(12px);
        }

        effect-select.open .es-dropdown {
            display: block;
        }

        effect-select.flip-up .es-dropdown {
            top: auto;
            bottom: calc(100% + 0.25rem);
        }

        effect-select .es-group-header {
            padding: 0.5rem 0.5rem 0.25rem;
            font-size: 0.625rem;
            font-weight: 700;
            text-transform: lowercase;
            letter-spacing: 0.05em;
            color: var(--accent3, #a5b8ff);
            background: color-mix(in srgb, var(--accent1, #141a2d) 50%, transparent 50%);
            border-bottom: 1px solid color-mix(in srgb, var(--accent3) 15%, transparent 85%);
            position: sticky;
            top: 0;
            z-index: 1;
        }

        effect-select .es-option {
            padding: 0.375rem 0.5rem;
            cursor: pointer;
            transition: background 0.1s ease;
            border-bottom: 1px solid color-mix(in srgb, var(--accent3) 8%, transparent 92%);
        }

        effect-select .es-option:last-child {
            border-bottom: none;
        }

        effect-select .es-option:hover,
        effect-select .es-option.focused {
            background: color-mix(in srgb, var(--accent3) 20%, transparent 80%);
        }

        effect-select .es-option.selected {
            background: color-mix(in srgb, var(--accent3) 30%, transparent 70%);
        }

        effect-select .es-option-name {
            font-size: 0.6875rem;
            font-weight: 600;
            color: var(--color6, #d9deeb);
        }

        effect-select .es-option-description {
            font-size: 0.625rem;
            font-weight: 400;
            color: var(--color5, #98a7c8);
        }

        /* Scrollbar styling */
        effect-select .es-dropdown::-webkit-scrollbar {
            width: 0.375rem;
        }

        effect-select .es-dropdown::-webkit-scrollbar-track {
            background: transparent;
        }

        effect-select .es-dropdown::-webkit-scrollbar-thumb {
            background: color-mix(in srgb, var(--accent3) 30%, transparent 70%);
            border-radius: 0.25rem;
        }

        effect-select .es-dropdown::-webkit-scrollbar-thumb:hover {
            background: color-mix(in srgb, var(--accent3) 50%, transparent 50%);
        }

        effect-select .es-dropdown {
            scrollbar-width: thin;
            scrollbar-color: color-mix(in srgb, var(--accent3) 30%, transparent 70%) transparent;
        }
    `
    document.head.appendChild(style)
}

const BaseElement = typeof HTMLElement === 'function' ? HTMLElement : class {}

class EffectSelect extends BaseElement {
    constructor() {
        super()
        this._effects = []
        this._value = ''
        this._isOpen = false
        this._selectedIndex = -1
        this._focusedIndex = -1
        this._flatOptions = [] // Flat list for keyboard navigation
        this._outsideClickDocument = null
        this._handleOutsideClick = (event) => {
            if (!event) return
            if (typeof this.contains !== 'function' || !this.contains(event.target)) this._closeDropdown()
        }

        // Type-ahead search state (mimics native select behavior)
        this._searchString = ''
        this._searchTimeout = null
        this._lastSearchTime = 0
    }

    connectedCallback() {
        if (this._outsideClickDocument) return
        injectStyles()
        this._render()
        this._setupEventListeners()
        this._renderDropdown()
        this._updateDisplay()
        this._outsideClickDocument = this.ownerDocument && typeof this.ownerDocument.addEventListener === 'function'
            ? this.ownerDocument
            : null
        this._outsideClickDocument?.addEventListener('click', this._handleOutsideClick)
    }

    disconnectedCallback() {
        this._outsideClickDocument?.removeEventListener('click', this._handleOutsideClick)
        this._outsideClickDocument = null
        if (this._searchTimeout) {
            clearTimeout(this._searchTimeout)
            this._searchTimeout = null
        }
        this._closeDropdown()
    }

    static get observedAttributes() {
        return ['value']
    }

    attributeChangedCallback(name, oldValue, newValue) {
        if (name === 'value' && oldValue !== newValue) {
            this._value = newValue == null ? '' : safeString(newValue)
            this._updateDisplay()
        }
    }

    get value() {
        return this._value
    }

    set value(val) {
        const oldValue = this._value
        const nextValue = val == null ? '' : safeString(val)
        this._value = nextValue
        if (nextValue === '') {
            if (typeof this.removeAttribute === 'function') this.removeAttribute('value')
        } else if (typeof this.setAttribute === 'function') {
            this.setAttribute('value', nextValue)
        }
        this._updateDisplay()

        // If value changed, dispatch change event (for test harness compatibility)
        // This ensures setting .value programmatically triggers change handlers
        if (
            oldValue !== nextValue &&
            this._flatOptions.some(opt => opt.value === nextValue) &&
            typeof this.dispatchEvent === 'function'
        ) {
            this.dispatchEvent(new Event('change', { bubbles: true }))
        }
    }

    /**
     * Get the selected index (native select compatibility)
     */
    get selectedIndex() {
        return this._flatOptions.findIndex(opt => opt.value === this._value)
    }

    set selectedIndex(idx) {
        if (Number.isInteger(idx) && idx >= 0 && idx < this._flatOptions.length) {
            this.value = this._flatOptions[idx].value
        }
    }

    /**
     * Get options array (native select compatibility for test harness)
     * Returns an array-like object with .length and iterable options
     */
    get options() {
        return this._flatOptions.map(opt => ({
            value: opt.value,
            text: opt.description
                ? `${camelToSpaceCase(opt.name)}: ${opt.description}`
                : camelToSpaceCase(opt.name),
            selected: opt.value === this._value
        }))
    }

    /**
     * Populate the selector with effects
     * @param {Array} effects - Array of { namespace, name, description? }
     */
    setEffects(effects) {
        const filtered = []
        if (Array.isArray(effects)) {
            const count = effects.length
            for (let i = 0; i < count; i++) {
                if (!Object.hasOwn(effects, i)) continue
                const effect = effects[i]
                const namespace = ownProp(effect, 'namespace')
                const name = ownProp(effect, 'name')
                if (typeof namespace === 'string' && typeof name === 'string') {
                    const desc = ownProp(effect, 'description')
                    filtered.push({
                        namespace,
                        name,
                        description: desc == null ? '' : safeString(desc)
                    })
                }
            }
        }
        this._effects = filtered
        this._buildFlatOptions()
        this._renderDropdown()
        this._updateDisplay()
    }

    _groupAndSortEffects() {
        const grouped = Object.create(null)
        for (const effect of this._effects) {
            if (!grouped[effect.namespace]) {
                grouped[effect.namespace] = []
            }
            grouped[effect.namespace].push(effect)
        }
        const sortedNamespaces = Object.keys(grouped).sort((a, b) => {
            const aIsClassic = a.startsWith('classic')
            const bIsClassic = b.startsWith('classic')
            if (aIsClassic && !bIsClassic) return 1
            if (!aIsClassic && bIsClassic) return -1
            return a.localeCompare(b)
        })
        return { grouped, sortedNamespaces }
    }

    _buildFlatOptions() {
        this._flatOptions = []
        const { grouped, sortedNamespaces } = this._groupAndSortEffects()

        for (const namespace of sortedNamespaces) {
            grouped[namespace].sort((a, b) => a.name.localeCompare(b.name)).forEach(effect => {
                const desc = ownProp(effect, 'description')
                this._flatOptions.push({
                    value: `${namespace}/${effect.name}`,
                    namespace,
                    name: effect.name,
                    description: desc == null ? '' : safeString(desc)
                })
            })
        }
    }

    _render() {
        this.innerHTML = `
            <button class="es-trigger" tabindex="0" aria-haspopup="listbox">
                <span class="es-trigger-text">Select effect...</span>
            </button>
            <div class="es-dropdown" role="listbox"></div>
        `
    }

    _renderDropdown() {
        const dropdown = this.querySelector('.es-dropdown')
        if (!dropdown) return

        dropdown.innerHTML = ''

        const { grouped, sortedNamespaces } = this._groupAndSortEffects()

        sortedNamespaces.forEach(namespace => {
            const header = document.createElement('div')
            header.className = 'es-group-header'
            header.textContent = camelToSpaceCase(namespace)
            dropdown.appendChild(header)

            grouped[namespace].sort((a, b) => a.name.localeCompare(b.name)).forEach(effect => {
                const option = document.createElement('div')
                option.className = 'es-option'
                option.dataset.value = `${namespace}/${effect.name}`
                option.setAttribute('role', 'option')

                const nameSpan = document.createElement('span')
                nameSpan.className = 'es-option-name'
                nameSpan.textContent = camelToSpaceCase(effect.name)
                option.appendChild(nameSpan)

                const desc = ownProp(effect, 'description')
                const descriptionText = desc == null ? '' : safeString(desc)
                if (descriptionText) {
                    const descSpan = document.createElement('span')
                    descSpan.className = 'es-option-description'
                    descSpan.textContent = `: ${descriptionText}`
                    option.appendChild(descSpan)
                }

                dropdown.appendChild(option)
            })
        })

        this._updateSelectedOption()
    }

    _updateDisplay() {
        const trigger = this.querySelector('.es-trigger-text')
        if (!trigger) return

        const selectedEffect = this._flatOptions.find(opt => opt.value === this._value)
        if (selectedEffect) {
            const nameSpan = document.createElement('span')
            nameSpan.className = 'es-trigger-name'
            nameSpan.textContent = camelToSpaceCase(selectedEffect.name)
            trigger.replaceChildren(nameSpan)
            if (selectedEffect.description) {
                const descriptionSpan = document.createElement('span')
                descriptionSpan.className = 'es-trigger-description'
                descriptionSpan.textContent = `: ${selectedEffect.description}`
                trigger.appendChild(descriptionSpan)
            }
        } else {
            trigger.textContent = 'Select effect...'
        }

        this._updateSelectedOption()
    }

    _updateSelectedOption() {
        const dropdown = this.querySelector('.es-dropdown')
        if (!dropdown) return

        dropdown.querySelectorAll('.es-option').forEach(opt => {
            opt.classList.toggle('selected', opt.dataset.value === this._value)
        })
    }

    _setupEventListeners() {
        const trigger = this.querySelector('.es-trigger')
        const dropdown = this.querySelector('.es-dropdown')
        if (!trigger || !dropdown) return

        // Toggle dropdown on trigger click
        trigger.addEventListener('click', (e) => {
            if (!e) return
            e.stopPropagation?.()
            this._toggleDropdown()
        })

        // Handle option clicks
        dropdown.addEventListener('click', (e) => {
            const option = typeof e?.target?.closest === 'function' ? e.target.closest('.es-option') : null
            if (option) {
                this._selectOption(option.dataset.value)
            }
        })

        // Keyboard navigation
        trigger.addEventListener('keydown', (e) => {
            if (!e) return
            switch (e.key) {
                case 'Enter':
                    e.preventDefault?.()
                    if (this._isOpen) {
                        // Select focused item (if any) and close dropdown
                        if (this._focusedIndex >= 0 && this._focusedIndex < this._flatOptions.length) {
                            this._selectOption(this._flatOptions[this._focusedIndex].value)
                        } else {
                            this._closeDropdown()
                        }
                    } else {
                        this._openDropdown()
                    }
                    break
                case ' ':
                    e.preventDefault?.()
                    this._openDropdown()
                    break
                case 'ArrowDown':
                    e.preventDefault?.()
                    if (!this._isOpen) {
                        // When closed, arrow down moves to next option (like native select)
                        this._moveSelection(1)
                    } else {
                        // When open, move focus down
                        this._moveFocus(1)
                    }
                    break
                case 'ArrowUp':
                    e.preventDefault?.()
                    if (!this._isOpen) {
                        // When closed, arrow up moves to previous option (like native select)
                        this._moveSelection(-1)
                    } else {
                        // When open, move focus up
                        this._moveFocus(-1)
                    }
                    break
                case 'Escape':
                    this._closeDropdown()
                    break
                case 'Home':
                    e.preventDefault?.()
                    if (this._flatOptions.length > 0) {
                        if (this._isOpen) {
                            this._focusedIndex = 0
                            this._updateFocusedOption()
                        } else {
                            this._selectOption(this._flatOptions[0].value)
                        }
                    }
                    break
                case 'End':
                    e.preventDefault?.()
                    if (this._flatOptions.length > 0) {
                        if (this._isOpen) {
                            this._focusedIndex = this._flatOptions.length - 1
                            this._updateFocusedOption()
                        } else {
                            this._selectOption(this._flatOptions[this._flatOptions.length - 1].value)
                        }
                    }
                    break
                default:
                    // Handle type-ahead for printable characters
                    if (typeof e.key === 'string' && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                        e.preventDefault?.()
                        this._handleTypeAhead(e.key)
                    }
            }
        })

        dropdown.addEventListener('keydown', (e) => {
            if (!e) return
            switch (e.key) {
                case 'ArrowDown':
                    e.preventDefault?.()
                    this._moveFocus(1)
                    break
                case 'ArrowUp':
                    e.preventDefault?.()
                    this._moveFocus(-1)
                    break
                case 'Enter':
                    e.preventDefault?.()
                    if (this._focusedIndex >= 0 && this._focusedIndex < this._flatOptions.length) {
                        this._selectOption(this._flatOptions[this._focusedIndex].value)
                    } else {
                        this._closeDropdown()
                    }
                    break
                case 'Escape':
                    this._closeDropdown()
                    break
                case 'Home':
                    e.preventDefault?.()
                    if (this._flatOptions.length > 0) {
                        this._focusedIndex = 0
                        this._updateFocusedOption()
                    }
                    break
                case 'End':
                    e.preventDefault?.()
                    if (this._flatOptions.length > 0) {
                        this._focusedIndex = this._flatOptions.length - 1
                        this._updateFocusedOption()
                    }
                    break
                default:
                    // Handle type-ahead for printable characters when dropdown is open
                    if (typeof e.key === 'string' && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                        e.preventDefault?.()
                        this._handleTypeAhead(e.key)
                    }
            }
        })
    }

    _toggleDropdown() {
        if (this._isOpen) {
            this._closeDropdown()
        } else {
            this._openDropdown()
        }
    }

    _openDropdown() {
        const dropdown = this.querySelector('.es-dropdown')
        const trigger = this.querySelector('.es-trigger')
        if (!dropdown || !trigger) return
        this._isOpen = true
        this.classList?.add('open')

        // Determine if we need to flip upward
        if (typeof trigger.getBoundingClientRect === 'function') {
            const triggerRect = trigger.getBoundingClientRect()
            const dropdownHeight = Math.min(400, this._flatOptions.length * 28 + 100) // Estimate
            const viewportHeight = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 0
            const spaceBelow = viewportHeight - triggerRect.bottom
            const spaceAbove = triggerRect.top

            // Flip up if not enough space below but enough above
            if (spaceBelow < dropdownHeight && spaceAbove > spaceBelow) {
                this.classList?.add('flip-up')
            } else {
                this.classList?.remove('flip-up')
            }
        } else {
            this.classList?.remove('flip-up')
        }

        // Set initial focus to selected item
        const selectedIdx = this._flatOptions.findIndex(opt => opt.value === this._value)
        this._focusedIndex = selectedIdx >= 0 ? selectedIdx : (this._flatOptions.length > 0 ? 0 : -1)
        this._updateFocusedOption()

        // Scroll selected into view within the dropdown only.
        // Using scrollIntoView() would propagate to ancestor scroll containers
        // (like #left-panel), shifting all panel content when the dropdown
        // extends beyond the panel width.
        const selectedOption = dropdown.querySelector('.es-option.selected')
        if (selectedOption && typeof dropdown.getBoundingClientRect === 'function' && typeof selectedOption.getBoundingClientRect === 'function') {
            const dropdownRect = dropdown.getBoundingClientRect()
            const optionRect = selectedOption.getBoundingClientRect()
            const optionCenter = optionRect.top + optionRect.height / 2
            const dropdownCenter = dropdownRect.top + dropdownRect.height / 2
            dropdown.scrollTop += optionCenter - dropdownCenter
        }
    }

    _closeDropdown() {
        this._isOpen = false
        if (typeof this.classList?.remove === 'function') {
            this.classList.remove('open')
            this.classList.remove('flip-up')
        }
        this._focusedIndex = -1
        this._clearFocus()
    }

    _selectOption(value) {
        const nextValue = value == null ? '' : safeString(value)
        this._value = nextValue
        if (nextValue === '') {
            if (typeof this.removeAttribute === 'function') this.removeAttribute('value')
        } else if (typeof this.setAttribute === 'function') {
            this.setAttribute('value', nextValue)
        }
        this._updateDisplay()
        this._closeDropdown()

        // Dispatch change event
        if (typeof this.dispatchEvent === 'function') {
            this.dispatchEvent(new CustomEvent('change', {
                bubbles: true,
                detail: { value: nextValue }
            }))
        }
    }

    _moveFocus(direction) {
        if (this._flatOptions.length === 0 || !Number.isInteger(direction) || direction === 0) return

        this._focusedIndex += direction
        if (this._focusedIndex < 0) this._focusedIndex = this._flatOptions.length - 1
        if (this._focusedIndex >= this._flatOptions.length) this._focusedIndex = 0

        this._updateFocusedOption()
    }

    /**
     * Move selection when dropdown is closed (arrow keys change value directly like native select)
     * @param {number} direction - 1 for next, -1 for previous
     */
    _moveSelection(direction) {
        if (this._flatOptions.length === 0 || !Number.isInteger(direction) || direction === 0) return

        const currentIdx = this._flatOptions.findIndex(opt => opt.value === this._value)
        let newIdx = currentIdx + direction

        // Clamp to bounds (don't wrap when closed, like native select)
        if (newIdx < 0) newIdx = 0
        if (newIdx >= this._flatOptions.length) newIdx = this._flatOptions.length - 1

        if (newIdx !== currentIdx) {
            this._selectOption(this._flatOptions[newIdx].value)
        }
    }

    _updateFocusedOption() {
        this._clearFocus()

        if (this._focusedIndex >= 0 && this._focusedIndex < this._flatOptions.length) {
            const value = this._flatOptions[this._focusedIndex].value
            const dropdown = this.querySelector('.es-dropdown')
            if (!dropdown) return
            const option = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                ? dropdown.querySelector(`.es-option[data-value="${CSS.escape(value)}"]`)
                : [...dropdown.querySelectorAll('.es-option')].find(opt => opt.dataset?.value === value)
            if (option) {
                if (typeof option.classList?.add === 'function') {
                    option.classList.add('focused')
                }
                // Scroll within dropdown only (avoid propagating to ancestor scroll containers)
                if (typeof dropdown.getBoundingClientRect === 'function' && typeof option.getBoundingClientRect === 'function') {
                    const drRect = dropdown.getBoundingClientRect()
                    const optRect = option.getBoundingClientRect()
                    if (optRect.bottom > drRect.bottom) {
                        dropdown.scrollTop += optRect.bottom - drRect.bottom
                    } else if (optRect.top < drRect.top) {
                        dropdown.scrollTop -= drRect.top - optRect.top
                    }
                }
            }
        }
    }

    _clearFocus() {
        const dropdown = this.querySelector('.es-dropdown')
        if (!dropdown) return
        dropdown.querySelectorAll('.es-option.focused').forEach(opt => {
            opt.classList.remove('focused')
        })
    }

    /**
     * Handle type-ahead search like a native select element.
     * - Typing a single character jumps to the first matching option
     * - Typing quickly builds a multi-character search string
     * - Repeating the same character cycles through matching options
     * @param {string} char - The character typed
     */
    _handleTypeAhead(char) {
        if (typeof char !== 'string' || char.length === 0 || this._flatOptions.length === 0) return
        const now = Date.now()
        const timeSinceLastKey = now - this._lastSearchTime
        this._lastSearchTime = now

        // Clear the search timeout
        if (this._searchTimeout) {
            clearTimeout(this._searchTimeout)
        }

        // If more than 500ms since last keypress, start a new search
        // (native select typically uses ~500-1000ms)
        if (timeSinceLastKey > 500) {
            this._searchString = ''
        }

        const previousSearch = this._searchString
        this._searchString += char.toLowerCase()

        // Reset search string after delay (like native select)
        this._searchTimeout = setTimeout(() => {
            this._searchString = ''
        }, 1000)

        // Get display names for matching
        const optionsWithNames = this._flatOptions.map((opt, idx) => ({
            ...opt,
            idx,
            displayName: camelToSpaceCase(opt.name).toLowerCase()
        }))

        // Find matching options
        let matchingOptions = optionsWithNames.filter(opt =>
            opt.displayName.startsWith(this._searchString)
        )

        // If no match with full string but we just added a repeated character,
        // cycle through options starting with that character
        if (matchingOptions.length === 0 && this._searchString.length > 1) {
            // Try matching with just the new character
            const singleCharMatches = optionsWithNames.filter(opt =>
                opt.displayName.startsWith(char.toLowerCase())
            )

            if (singleCharMatches.length > 0) {
                // Reset to single character search
                this._searchString = char.toLowerCase()
                matchingOptions = singleCharMatches
            }
        }

        // If single character is repeated (e.g., "aaa"), cycle through matches
        const isRepeatedChar = this._searchString.length > 1 &&
            this._searchString.split('').every(c => c === this._searchString[0])

        if (isRepeatedChar && previousSearch.length > 0) {
            const singleCharMatches = optionsWithNames.filter(opt =>
                opt.displayName.startsWith(this._searchString[0])
            )

            if (singleCharMatches.length > 1) {
                // Find current position in the cycle
                const currentIdx = this._isOpen ? this._focusedIndex : this.selectedIndex
                const currentMatchIdx = singleCharMatches.findIndex(opt => opt.idx === currentIdx)

                // Move to next match (with wrap)
                const nextMatchIdx = (currentMatchIdx + 1) % singleCharMatches.length
                const targetIdx = singleCharMatches[nextMatchIdx].idx

                if (this._isOpen) {
                    this._focusedIndex = targetIdx
                    this._updateFocusedOption()
                } else {
                    this._selectOption(this._flatOptions[targetIdx].value)
                }
                return
            }
        }

        // Jump to first match
        if (matchingOptions.length > 0) {
            const targetIdx = matchingOptions[0].idx

            if (this._isOpen) {
                this._focusedIndex = targetIdx
                this._updateFocusedOption()
            } else {
                // When closed, select the option directly (like native select)
                this._selectOption(this._flatOptions[targetIdx].value)
            }
        }
    }
}

if (
    typeof customElements !== 'undefined' &&
    typeof customElements.define === 'function' &&
    (typeof customElements.get !== 'function' || !customElements.get('effect-select'))
) {
    customElements.define('effect-select', EffectSelect)
}

export { EffectSelect }
