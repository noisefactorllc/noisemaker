import test from 'node:test'
import assert from 'node:assert/strict'
import { packageProgram, errorText as realmErrorText, startPackageRealm } from '../demo/shaders/lib/portable-realm.js'
import { readPackage, errorText as hostErrorText, startPortableHost } from '../demo/shaders/lib/portable-host.js'
import { ControlFactory } from '../demo/shaders/lib/control-factory.js'
import { HandfishControlFactory } from '../demo/shaders/lib/handfish-control-factory.js'
import { extractEffectsFromDsl } from '../demo/shaders/lib/dsl-utils.js'
import { EffectSelect } from '../demo/shaders/lib/effect-select.js'
import { registerOp, registerStarterOps } from '../shaders/src/index.js'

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
            if (desc === undefined) delete proto[key]
            else Object.defineProperty(proto, key, desc)
        }
    }
}

async function withPrototypePollutionAsync(proto, entries, fn) {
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
        return await fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc === undefined) delete proto[key]
            else Object.defineProperty(proto, key, desc)
        }
    }
}

function makeFakeDocument() {
    const makeEl = (tag) => {
        const el = {
            tagName: tag.toUpperCase(),
            attributes: new Map(),
            dataset: {},
            style: {},
            children: [],
            options: [],
            selectedIndex: -1,
            value: '',
            checked: false,
            textContent: '',
            className: '',
            classList: {
                items: new Set(),
                add(c) { this.items.add(c) },
            },
            setAttribute(k, v) {
                if (typeof v === 'symbol') throw new TypeError('Cannot convert a Symbol value to a string')
                this.attributes.set(k, String(v))
            },
            appendChild(child) {
                this.children.push(child)
                if (tag === 'select') this.options.push(child)
                return child
            },
            setOptions(items) {
                this._options = items
            },
        }
        return el
    }
    return {
        createElement: makeEl,
    }
}

test('portable-realm ignores inherited definition fields, guards sparse diagnostics under Array.prototype pollution, and rejects array demo configs', () => {
    withPrototypePollution(Object.prototype, {
        defaultProgram: 'noise().write(o0)',
        func: 'forgedFunc',
        outputTex3d: true,
    }, () => {
        assert.throws(() => packageProgram({}, false), /defaultProgram/)
        assert.throws(() => packageProgram({}, true), TypeError)
        const dsl = packageProgram({ func: 'cleanStarter' }, true)
        assert.equal(dsl.includes('.render3d()'), false)
        assert.match(dsl, /cleanStarter\(\)\.write\(o0\)/)
    })

    withPrototypePollution(Array.prototype, {
        0: { message: 'leaked-array-proto-diag' },
    }, () => {
        const sparse = new Array(2)
        sparse[1] = { message: 'real-diag' }
        const text = realmErrorText({ diagnostics: sparse })
        assert.equal(text.includes('leaked-array-proto-diag'), false)
        assert.match(text, /real-diag/)
    })

    assert.throws(() => startPackageRealm([]), TypeError)
})

test('portable-host ignores inherited definition passes/capabilities/url and guards sparse diagnostics under Array.prototype pollution', async () => {
    await withPrototypePollutionAsync(Object.prototype, {
        passes: [{ program: 'forgedPass' }],
        program: 'inheritedProg',
        capabilities: [{ id: 'forged/cap', version: 1 }],
        url: 'http://evil.invalid/pkg/',
    }, async () => {
        const fetched = []
        const defBytes = new TextEncoder().encode(JSON.stringify({}))
        await readPackage(new URL('http://localhost/pkg/'), async (url) => {
            const href = String(url)
            fetched.push(href)
            if (href.endsWith('/definition.json')) {
                return { ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => defBytes.buffer }
            }
            return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) }
        })
        assert.equal(fetched.some(u => u.includes('forgedPass') || u.includes('inheritedProg') || u.includes('forged/cap')), false, fetched.join('\n'))

        // __portableSelectEffect must ignore inherited Object.prototype.url
        const prevWin = globalThis.window
        const prevDoc = globalThis.document
        const prevLoc = globalThis.location
        const prevFetch = globalThis.fetch
        const prevSetInterval = globalThis.setInterval
        const hostFetched = []
        const fakeWin = { addEventListener() {}, removeEventListener() {} }
        globalThis.window = fakeWin
        globalThis.document = { getElementById: () => null, createElement: () => ({ classList: { add() {} }, remove() {} }) }
        globalThis.location = { href: 'http://localhost/demo/shaders/package.html?package=/pkg/', origin: 'http://localhost', search: '?package=/pkg/' }
        globalThis.setInterval = () => 1
        globalThis.fetch = async (url) => {
            hostFetched.push(String(url))
            return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) }
        }
        try {
            startPortableHost()
            await fakeWin.__portableSelectEffect('cleanfx', {})
            assert.equal(hostFetched.some(u => u.includes('evil.invalid')), false, hostFetched.join('\n'))
        } finally {
            if (prevWin !== undefined) globalThis.window = prevWin
            else delete globalThis.window
            if (prevDoc !== undefined) globalThis.document = prevDoc
            else delete globalThis.document
            if (prevLoc !== undefined) globalThis.location = prevLoc
            else delete globalThis.location
            if (prevFetch !== undefined) globalThis.fetch = prevFetch
            else delete globalThis.fetch
            globalThis.setInterval = prevSetInterval
        }
    })

    withPrototypePollution(Array.prototype, {
        0: { message: 'leaked-host-diag' },
    }, () => {
        const sparse = new Array(2)
        sparse[1] = { message: 'real-host-diag' }
        const text = hostErrorText({ diagnostics: sparse })
        assert.equal(text.includes('leaked-host-diag'), false)
        assert.match(text, /real-host-diag/)
    })
})

test('ControlFactory guards inherited options, sparse choices holes, Symbol labels/tooltips, and sparse array equality', () => {
    const prevDoc = globalThis.document
    globalThis.document = makeFakeDocument()
    try {
        const factory = new ControlFactory()
        withPrototypePollution(Object.prototype, {
            label: 'inherited-label',
            tooltip: 'inherited-tooltip',
            className: 'inherited-class',
            value: 99,
            hasAlpha: true,
        }, () => {
            const btn = factory.createButton({})
            assert.equal(btn.element.textContent, '')
            assert.equal(btn.element.className, '')
            assert.equal(btn.element.dataset.title, undefined)

            const symBtn = factory.createButton({ label: Symbol('go'), tooltip: Symbol('tip') })
            assert.equal(symBtn.element.textContent, 'Symbol(go)')
            assert.equal(symBtn.element.dataset.title, 'Symbol(tip)')

            const picker = factory.createColorPicker({})
            assert.equal(picker.getValue().length, 3)

            // Array options must be rejected as non-record
            const toggleFromArr = factory.createToggle(['truthy'])
            assert.equal(toggleFromArr.getValue(), false)
        })

        withPrototypePollution(Array.prototype, {
            0: { value: 'ghost', label: 'Ghost' },
        }, () => {
            const sparseChoices = new Array(2)
            sparseChoices[1] = { value: 'real', label: 'Real' }
            const sel = factory.createSelect({ choices: sparseChoices, value: 'real' })
            assert.equal(sel.element.options.length, 1)
            assert.equal(sel.getValue(), 'real')

            const sparseA = new Array(1)
            const denseB = [undefined]
            assert.equal(factory._valuesEqual(sparseA, denseB), false)
        })
    } finally {
        if (prevDoc !== undefined) globalThis.document = prevDoc
        else delete globalThis.document
    }
})

test('HandfishControlFactory guards inherited options, sparse choices/vector holes, and Symbol labels/tooltips', () => {
    const prevDoc = globalThis.document
    const prevRaf = globalThis.requestAnimationFrame
    globalThis.document = makeFakeDocument()
    globalThis.requestAnimationFrame = (fn) => fn()
    try {
        const factory = new HandfishControlFactory()
        withPrototypePollution(Object.prototype, {
            label: 'inherited-hf-label',
            tooltip: 'inherited-hf-tip',
            min: -999,
            hasAlpha: true,
            x: 42,
        }, () => {
            const btn = factory.createButton({})
            assert.equal(btn.element.textContent, '')
            assert.equal(btn.element.dataset.title, undefined)

            const symBtn = factory.createButton({ label: Symbol('run'), tooltip: Symbol('hint') })
            assert.equal(symBtn.element.textContent, 'Symbol(run)')
            assert.equal(symBtn.element.dataset.title, 'Symbol(hint)')

            const slider = factory.createSlider({})
            assert.equal(slider.element.attributes.has('min'), false)

            const color = factory.createColorPicker({})
            assert.equal(color.getValue().length, 3)

            const vec2 = factory.createVector2dPicker({})
            vec2.element.value = '{}'
            assert.deepEqual(vec2.getValue(), [0, 0])
        })

        withPrototypePollution(Array.prototype, {
            0: { value: 'ghost', label: 'Ghost' },
        }, () => {
            const sparseChoices = new Array(2)
            sparseChoices[1] = { value: 'ok', label: 'OK' }
            const sel = factory.createSelect({ choices: sparseChoices, value: 'ok' })
            assert.equal(sel.element._options.length, 1)
            assert.equal(sel.getValue(), 'ok')
        })

        // Strict bounded choice index: reject Symbol, null-proto, trailing garbage, and out-of-bounds Array.prototype indices
        withPrototypePollution(Array.prototype, {
            5: { value: 'leaked', data: { bad: true } },
        }, () => {
            const sel = factory.createSelect({
                choices: [{ value: 'first', label: 'First', data: { tag: 'a' } }],
                value: 'first',
            })
            sel.element.value = Symbol('bad')
            assert.equal(sel.getValue(), undefined)
            assert.deepEqual(sel.getSelectedData(), {})
            sel.element.value = Object.create(null)
            assert.equal(sel.getValue(), undefined)
            sel.element.value = '0bogus'
            assert.equal(sel.getValue(), undefined)
            assert.deepEqual(sel.getSelectedData(), {})
            sel.element.value = '5'
            assert.equal(sel.getValue(), undefined)
            assert.deepEqual(sel.getSelectedData(), {})
            sel.element.value = '0'
            assert.equal(sel.getValue(), 'first')
            assert.deepEqual(sel.getSelectedData(), { tag: 'a' })
        })

        // Slider getValue handles Symbol and null-prototype values without throwing TypeError
        const slider = factory.createSlider({ value: 0.5 })
        slider.element.value = Symbol('bad')
        assert.equal(Number.isNaN(slider.getValue()), true)
        slider.element.value = Object.create(null)
        assert.equal(Number.isNaN(slider.getValue()), true)
        slider.element.value = '0.25'
        assert.equal(slider.getValue(), 0.25)

        // createButton tolerates missing dataset and classList on minimal elements
        const prevCreate = globalThis.document.createElement
        globalThis.document.createElement = (tag) => {
            const el = prevCreate(tag)
            delete el.dataset
            delete el.classList
            return el
        }
        try {
            assert.doesNotThrow(() => factory.createButton({ label: 'Go', tooltip: 'Run' }))
        } finally {
            globalThis.document.createElement = prevCreate
        }
    } finally {
        if (prevDoc !== undefined) globalThis.document = prevDoc
        else delete globalThis.document
        if (prevRaf !== undefined) globalThis.requestAnimationFrame = prevRaf
        else delete globalThis.requestAnimationFrame
    }
})

test('dsl-utils extractEffectsFromDsl ignores inherited Object.prototype _ast/namespace and handles Symbol/null inputs', () => {
    assert.deepEqual(extractEffectsFromDsl(null), [])
    assert.deepEqual(extractEffectsFromDsl(Symbol('bad')), [])

    registerOp('synth.guardNoise', {
        name: 'guardNoise',
        namespace: 'synth',
        args: [{ name: 'scale', type: 'float', default: 1 }],
    })
    registerStarterOps(['synth.guardNoise'])

    withPrototypePollution(Object.prototype, {
        _ast: { type: 'Oscillator' },
    }, () => {
        const effects = extractEffectsFromDsl('search synth\nguardNoise(scale: 2).write(o0)\nrender(o0)')
        assert.ok(effects.length >= 1)
        const noiseStep = effects.find(e => e.name === 'guardNoise')
        assert.ok(noiseStep, 'expected guardNoise step')
        assert.equal(typeof noiseStep.args.scale, 'number')
        assert.equal(noiseStep.args.scale, 2)
    })
})

test('EffectSelect guards missing and non-function DOM methods in outside-click, value/select, close, and focus updates', () => {
    // 1. _handleOutsideClick and disconnectedCallback/_closeDropdown tolerate missing or non-function contains/classList.remove
    const sel = new EffectSelect()
    sel.querySelector = () => null
    sel.contains = 1
    sel.classList = { remove: 1 }
    sel._isOpen = true
    assert.doesNotThrow(() => sel._handleOutsideClick({ target: {} }))
    assert.equal(sel._isOpen, false)

    sel.contains = () => true
    sel._isOpen = true
    sel._handleOutsideClick({ target: {} })
    assert.equal(sel._isOpen, true)
    delete sel.classList
    assert.doesNotThrow(() => sel.disconnectedCallback())
    assert.equal(sel._isOpen, false)
    assert.equal(sel._focusedIndex, -1)

    // 2. set value and _selectOption tolerate missing or non-function setAttribute, removeAttribute, and dispatchEvent
    const dispatched = []
    const noSetAttr = new EffectSelect()
    noSetAttr.querySelector = () => null
    noSetAttr.setAttribute = 1
    noSetAttr.removeAttribute = 1
    noSetAttr.dispatchEvent = (ev) => dispatched.push(ev)
    noSetAttr.setEffects([{ namespace: 'synth', name: 'noise' }])
    assert.doesNotThrow(() => { noSetAttr.value = 'synth/noise' })
    assert.equal(noSetAttr.value, 'synth/noise')
    assert.equal(dispatched.length, 1)
    assert.doesNotThrow(() => noSetAttr._selectOption('synth/noise'))
    assert.equal(dispatched.length, 2)
    assert.equal(dispatched[1].detail.value, 'synth/noise')
    assert.doesNotThrow(() => { noSetAttr.value = '' })
    assert.equal(noSetAttr.value, '')
    assert.doesNotThrow(() => noSetAttr._selectOption(''))
    assert.equal(dispatched.length, 3)
    assert.equal(dispatched[2].detail.value, '')

    const attrs = []
    const noDispatch = new EffectSelect()
    noDispatch.querySelector = () => null
    noDispatch.setAttribute = (k, v) => attrs.push([k, v])
    noDispatch.dispatchEvent = 1
    noDispatch.setEffects([{ namespace: 'synth', name: 'noise' }])
    assert.doesNotThrow(() => { noDispatch.value = 'synth/noise' })
    assert.deepEqual(attrs, [['value', 'synth/noise']])
    assert.doesNotThrow(() => noDispatch._selectOption('synth/noise'))
    assert.equal(attrs.length, 2)

    // 3. _updateFocusedOption tolerates missing/non-function classList.add and getBoundingClientRect without requiring global document
    const makeFocusHost = (dropdown, option) => {
        const host = new EffectSelect()
        host.querySelector = () => null
        host.setEffects([{ namespace: 'synth', name: 'noise' }])
        host.querySelector = (q) => (q === '.es-dropdown' ? dropdown : null)
        dropdown.querySelector = () => option
        dropdown.querySelectorAll = (q) => (q === '.es-option' ? [option] : [])
        host._focusedIndex = 0
        return host
    }

    const focusedClasses = new Set()
    const optWithRect = {
        dataset: { value: 'synth/noise' },
        classList: { add(c) { focusedClasses.add(c) } },
        getBoundingClientRect: () => ({ top: 80, bottom: 120 }),
    }
    const dropNoRect = { scrollTop: 0, getBoundingClientRect: 1 }
    assert.doesNotThrow(() => makeFocusHost(dropNoRect, optWithRect)._updateFocusedOption())
    assert.equal(focusedClasses.has('focused'), true)

    const optNoRectNoClass = {
        dataset: { value: 'synth/noise' },
        classList: { add: 1 },
        getBoundingClientRect: 1,
    }
    const dropWithRect = { scrollTop: 0, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) }
    assert.doesNotThrow(() => makeFocusHost(dropWithRect, optNoRectNoClass)._updateFocusedOption())
    assert.equal(dropWithRect.scrollTop, 0)

    const dropScroll = { scrollTop: 0, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) }
    makeFocusHost(dropScroll, optWithRect)._updateFocusedOption()
    assert.equal(dropScroll.scrollTop, 20)
})
