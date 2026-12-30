import assert from 'node:assert/strict'
import test from 'node:test'

function installComponentEnv() {
    const defined = new Map()
    const headChildren = []

    class MockClassList {
        constructor() { this.set = new Set() }
        add(c) { this.set.add(c) }
        remove(c) { this.set.delete(c) }
        toggle(c, force) {
            if (force === undefined) {
                if (this.set.has(c)) this.set.delete(c)
                else this.set.add(c)
            } else if (force) {
                this.set.add(c)
            } else {
                this.set.delete(c)
            }
        }
        has(c) { return this.set.has(c) }
    }

    class MockElement {
        constructor(tag = 'div') {
            this.tagName = tag
            this.attributes = new Map()
            this.listeners = new Map()
            this.classList = new MockClassList()
            this.dataset = {}
            this.children = []
            this.textContent = ''
            this._innerHTML = ''
            this._queries = new Map()
        }
        setAttribute(k, v) { this.attributes.set(k, String(v)) }
        removeAttribute(k) { this.attributes.delete(k) }
        hasAttribute(k) { return this.attributes.has(k) }
        getAttribute(k) { return this.attributes.get(k) ?? null }
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, [])
            this.listeners.get(type).push(fn)
        }
        removeEventListener(type, fn) {
            const list = this.listeners.get(type)
            if (!list) return
            const idx = list.indexOf(fn)
            if (idx >= 0) list.splice(idx, 1)
        }
        dispatchEvent(ev) {
            const list = [...(this.listeners.get(ev.type) || [])]
            for (const fn of list) fn(ev)
            return true
        }
        appendChild(child) { this.children.push(child); return child }
        replaceChildren(...nodes) { this.children = [...nodes] }
        contains(target) { return target === this || this.children.includes(target) }
        querySelector(sel) { return this._queries.get(sel) || null }
        querySelectorAll() { return [] }
        set innerHTML(html) {
            this._innerHTML = html
            if (html.includes('ts-track')) {
                const track = new MockElement('div')
                this._queries.set('.ts-track', track)
            }
            if (html.includes('es-trigger')) {
                const trigger = new MockElement('button')
                const triggerText = new MockElement('span')
                const dropdown = new MockElement('div')
                this._queries.set('.es-trigger', trigger)
                this._queries.set('.es-trigger-text', triggerText)
                this._queries.set('.es-dropdown', dropdown)
            }
        }
        get innerHTML() { return this._innerHTML }
    }

    const prev = {
        HTMLElement: globalThis.HTMLElement,
        customElements: globalThis.customElements,
        document: globalThis.document,
    }

    globalThis.HTMLElement = MockElement
    globalThis.customElements = {
        get(name) { return defined.get(name) },
        define(name, ctor) { defined.set(name, ctor) },
    }
    globalThis.document = {
        head: { appendChild(el) { headChildren.push(el) } },
        getElementById(id) { return headChildren.find(el => el.id === id) || null },
        createElement(tag) { return new MockElement(tag) },
        addEventListener() {},
        removeEventListener() {},
    }

    return {
        defined,
        restore() {
            for (const [k, v] of Object.entries(prev)) {
                if (v === undefined) delete globalThis[k]
                else globalThis[k] = v
            }
        },
    }
}

test('ToggleSwitch does not stack duplicate host click listeners across reconnect cycles', async () => {
    const env = installComponentEnv()
    try {
        const { ToggleSwitch } = await import('../../demo/shaders/lib/toggle-switch.js')
        const sw = new ToggleSwitch()
        sw.connectedCallback()
        sw.disconnectedCallback()
        sw.connectedCallback()

        assert.equal((sw.listeners.get('click') || []).length, 1)
        assert.equal(sw.checked, false)
        sw.dispatchEvent({ type: 'click', target: sw, preventDefault() {}, stopPropagation() {} })
        assert.equal(sw.checked, true)
    } finally {
        env.restore()
    }
})

test('EffectSelect guards null values, malformed effects, out-of-range focusedIndex Enter, and pending timers', async () => {
    const env = installComponentEnv()
    try {
        const { EffectSelect } = await import('../../demo/shaders/lib/effect-select.js')
        // Missing document.head and null ownerDocument on first connect must not throw or poison style injection
        const detached = new EffectSelect()
        detached.ownerDocument = null
        const prevHead = globalThis.document.head
        globalThis.document.head = null
        try {
            assert.doesNotThrow(() => detached.connectedCallback())
        } finally {
            globalThis.document.head = prevHead
        }
        assert.equal(globalThis.document.getElementById('effect-select-styles'), null)

        const sel = new EffectSelect()
        sel.ownerDocument = globalThis.document

        // Calling _openDropdown before connect must not crash
        assert.doesNotThrow(() => sel._openDropdown())

        sel.connectedCallback()
        assert.ok(globalThis.document.getElementById('effect-select-styles') !== null)

        // Malformed or null setEffects inputs must not crash
        assert.doesNotThrow(() => sel.setEffects(null))
        assert.doesNotThrow(() => sel.setEffects([null, { namespace: 'synth' }, { namespace: 'synth', name: 'noise' }]))
        assert.equal(sel.options.length, 1)

        // Setting value to null must clear attribute instead of storing literal 'null'
        sel.value = 'synth/noise'
        assert.equal(sel.getAttribute('value'), 'synth/noise')
        sel.value = null
        assert.equal(sel.value, '')
        assert.equal(sel.getAttribute('value'), null)

        // Removing attribute must normalize to ''
        sel.attributeChangedCallback('value', 'synth/noise', null)
        assert.equal(sel.value, '')

        // Out-of-bounds _focusedIndex on dropdown Enter must close cleanly without TypeError
        sel._isOpen = true
        sel._focusedIndex = 99
        const dropdown = sel.querySelector('.es-dropdown')
        assert.doesNotThrow(() => {
            dropdown.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} })
        })
        assert.equal(sel._isOpen, false)

        // Type-ahead timeout is cleared cleanly on disconnect
        sel._handleTypeAhead('n')
        assert.ok(sel._searchTimeout !== null)
        sel.disconnectedCallback()
        assert.equal(sel._searchTimeout, null)

        // Symbol and null-prototype values and descriptions format safely without coercion TypeError
        assert.doesNotThrow(() => sel.setEffects([
            { namespace: 'synth', name: 'noise', description: Symbol('desc') },
            { namespace: 'synth', name: 'wave', description: Object.create(null) },
        ]))
        assert.equal(sel.options.length, 2)
        assert.equal(sel.options[0].text, 'noise: Symbol(desc)')
        assert.equal(sel.options[1].text, 'wave: [object Object]')
        assert.doesNotThrow(() => { sel.value = Object.create(null) })
        assert.equal(sel.value, '[object Object]')
        assert.doesNotThrow(() => { sel.value = Symbol('val') })
        assert.equal(sel.value, 'Symbol(val)')
    } finally {
        env.restore()
    }
})

test('ToggleSwitch imports cleanly without global HTMLElement', async () => {
    const prevHtmlElement = globalThis.HTMLElement
    delete globalThis.HTMLElement
    try {
        const mod = await import(`../../demo/shaders/lib/toggle-switch.js?headless=${Date.now()}`)
        assert.equal(typeof mod.ToggleSwitch, 'function')
    } finally {
        if (prevHtmlElement !== undefined) globalThis.HTMLElement = prevHtmlElement
    }
})

test('ToggleSwitch tolerates null click/keydown events and minimal DOM stubs without throwing', async () => {
    const env = installComponentEnv()
    try {
        const { ToggleSwitch } = await import('../../demo/shaders/lib/toggle-switch.js')
        const sw = new ToggleSwitch()
        sw.connectedCallback()
        assert.doesNotThrow(() => sw._handleHostClick(null))
        assert.doesNotThrow(() => sw._handleHostClick({ target: sw }))
        assert.equal(sw.checked, true)

        const track = sw.querySelector('.ts-track')
        for (const fn of track.listeners.get('click') || []) {
            assert.doesNotThrow(() => fn(null))
            assert.doesNotThrow(() => fn({ target: track }))
        }
        assert.equal(sw.checked, false)
        for (const fn of track.listeners.get('keydown') || []) {
            assert.doesNotThrow(() => fn(null))
            assert.doesNotThrow(() => fn({ key: 'Enter' }))
        }
        assert.equal(sw.checked, true)

        sw._track = {}
        assert.doesNotThrow(() => sw._updateVisualState())
    } finally {
        env.restore()
    }
})

test('GAP-638: EffectSelect imports cleanly without global HTMLElement and guards null DOM events and Symbol _selectOption', async () => {
    const prevHtmlElement = globalThis.HTMLElement
    delete globalThis.HTMLElement
    try {
        const mod = await import(`../../demo/shaders/lib/effect-select.js?headless=${Date.now()}`)
        assert.equal(typeof mod.EffectSelect, 'function')
    } finally {
        if (prevHtmlElement !== undefined) globalThis.HTMLElement = prevHtmlElement
    }

    const env = installComponentEnv()
    try {
        const { EffectSelect } = await import(`../../demo/shaders/lib/effect-select.js?env=${Date.now()}`)
        const sel = new EffectSelect()
        sel.ownerDocument = globalThis.document
        sel.connectedCallback()

        assert.doesNotThrow(() => sel._handleOutsideClick(null))
        const trigger = sel.querySelector('.es-trigger')
        const dropdown = sel.querySelector('.es-dropdown')
        for (const fn of trigger.listeners.get('click') || []) {
            assert.doesNotThrow(() => fn(null))
        }
        for (const fn of trigger.listeners.get('keydown') || []) {
            assert.doesNotThrow(() => fn(null))
        }
        for (const fn of dropdown.listeners.get('keydown') || []) {
            assert.doesNotThrow(() => fn(null))
        }

        const origSetAttr = sel.setAttribute.bind(sel)
        sel.setAttribute = (k, v) => {
            if (typeof v === 'symbol') throw new TypeError('Cannot convert a Symbol value to a string')
            origSetAttr(k, v)
        }
        assert.doesNotThrow(() => sel._selectOption(Symbol('opt')))
        assert.equal(sel.value, 'Symbol(opt)')
        assert.doesNotThrow(() => sel._selectOption(null))
        assert.equal(sel.value, '')
        assert.equal(sel.getAttribute('value'), null)
    } finally {
        env.restore()
    }
})

test('GAP-645: ToggleSwitch setters, _toggle, _setupEventListeners, disconnectedCallback, and injectStyles work in headless/stub environments', async () => {
    const prevHtmlElement = globalThis.HTMLElement
    const prevDoc = globalThis.document
    delete globalThis.HTMLElement
    globalThis.document = { head: {} }
    try {
        const { ToggleSwitch } = await import(`../../demo/shaders/lib/toggle-switch.js?gap645=${Date.now()}`)
        const sw = new ToggleSwitch()
        assert.doesNotThrow(() => { sw.checked = true })
        assert.equal(sw.checked, true)
        assert.doesNotThrow(() => { sw.checked = false })
        assert.equal(sw.checked, false)
        assert.doesNotThrow(() => { sw.disabled = true })
        assert.equal(sw.disabled, true)
        assert.doesNotThrow(() => { sw.disabled = false })
        assert.equal(sw.disabled, false)
        assert.doesNotThrow(() => sw._toggle())
        assert.equal(sw.checked, true)

        sw._track = {}
        assert.doesNotThrow(() => sw._setupEventListeners())
        assert.equal(sw._hostClickAttached, false)

        sw._hostClickAttached = true
        assert.doesNotThrow(() => sw.disconnectedCallback())
        assert.equal(sw._hostClickAttached, false)

        assert.doesNotThrow(() => sw.connectedCallback())
    } finally {
        if (prevHtmlElement !== undefined) globalThis.HTMLElement = prevHtmlElement
        else delete globalThis.HTMLElement
        if (prevDoc !== undefined) globalThis.document = prevDoc
        else delete globalThis.document
    }
})

test('ToggleSwitch detaches and deduplicates track listeners, coerces hasAttribute, handles undefined attributes, and guards null style creation', async () => {
    const prevHtmlElement = globalThis.HTMLElement
    const prevDoc = globalThis.document
    delete globalThis.HTMLElement
    let returnNullStyle = true
    const appended = []
    globalThis.document = {
        head: {
            appendChild(el) {
                appended.push(el)
            },
        },
        createElement(tag) {
            if (returnNullStyle) return null
            return { tagName: tag, id: '', textContent: '' }
        },
        getElementById() {
            return null
        },
    }
    try {
        const { ToggleSwitch } = await import(`../../demo/shaders/lib/toggle-switch.js?toggle-guards=${Date.now()}`)

        // Null createElement('style') must not throw or permanently suppress later style injection
        const sw = new ToggleSwitch()
        assert.doesNotThrow(() => sw.connectedCallback())
        assert.equal(appended.length, 0)

        returnNullStyle = false
        sw.connectedCallback()
        assert.equal(appended.length, 1)
        assert.equal(appended[0].id, 'toggle-switch-styles')

        // attributeChangedCallback must treat undefined newVal as absent (false)
        sw.checked = true
        sw.attributeChangedCallback('checked', '', undefined)
        assert.equal(sw.checked, false)
        sw.disabled = true
        sw.attributeChangedCallback('disabled', '', undefined)
        assert.equal(sw.disabled, false)

        // _render must coerce non-boolean hasAttribute results to booleans
        sw.hasAttribute = (name) => (name === 'checked' ? 1 : 0)
        sw._render()
        assert.strictEqual(sw.checked, true)
        assert.strictEqual(sw.disabled, false)

        // Track click/keydown listeners must not duplicate across reconnects and must detach on disconnect
        const listeners = { click: [], keydown: [] }
        const trackAttrs = new Map()
        const track = {
            addEventListener(type, fn) {
                listeners[type].push(fn)
            },
            removeEventListener(type, fn) {
                const idx = listeners[type].indexOf(fn)
                if (idx >= 0) listeners[type].splice(idx, 1)
            },
            classList: { toggle() {} },
            setAttribute(name, value) {
                trackAttrs.set(name, value)
            },
        }
        sw.hasAttribute = () => false
        sw.querySelector = () => track
        sw.connectedCallback()
        sw.connectedCallback()
        assert.equal(listeners.click.length, 1)
        assert.equal(listeners.keydown.length, 1)
        assert.equal(trackAttrs.get('aria-disabled'), 'false')
        assert.equal(trackAttrs.get('tabindex'), '0')

        // disabled property and attributeChangedCallback keep aria-disabled and tabindex synchronized
        sw.disabled = true
        assert.equal(trackAttrs.get('aria-disabled'), 'true')
        assert.equal(trackAttrs.get('tabindex'), '-1')
        sw.attributeChangedCallback('disabled', '', null)
        assert.equal(trackAttrs.get('aria-disabled'), 'false')
        assert.equal(trackAttrs.get('tabindex'), '0')
        sw.attributeChangedCallback('disabled', null, '')
        assert.equal(trackAttrs.get('aria-disabled'), 'true')
        assert.equal(trackAttrs.get('tabindex'), '-1')
        sw.disabled = false
        assert.equal(trackAttrs.get('aria-disabled'), 'false')
        assert.equal(trackAttrs.get('tabindex'), '0')

        // One click toggles once (false -> true), not twice
        for (const fn of [...listeners.click]) fn({ preventDefault() {}, stopPropagation() {} })
        assert.strictEqual(sw.checked, true)

        // disconnectedCallback detaches both track listeners
        sw.disconnectedCallback()
        assert.equal(listeners.click.length, 0)
        assert.equal(listeners.keydown.length, 0)
    } finally {
        if (prevHtmlElement !== undefined) globalThis.HTMLElement = prevHtmlElement
        else delete globalThis.HTMLElement
        if (prevDoc !== undefined) globalThis.document = prevDoc
        else delete globalThis.document
    }
})
