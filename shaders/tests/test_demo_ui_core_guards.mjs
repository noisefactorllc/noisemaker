import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { ControlFactory } from '../../demo/shaders/lib/control-factory.js'
import { UIController } from '../../demo/shaders/lib/demo-ui.js'
import { EffectSelect } from '../../demo/shaders/lib/effect-select.js'
import { HandfishControlFactory } from '../../demo/shaders/lib/handfish-control-factory.js'

function withMockDom(fn) {
    const prevDoc = globalThis.document
    const prevRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb) => {
        cb()
        return 1
    }
    globalThis.document = {
        head: { appendChild() {} },
        getElementById: () => null,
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
                    remove(name) { this.items.delete(name) },
                    toggle(name, force) {
                        if (force) this.items.add(name)
                        else this.items.delete(name)
                    },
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
        return fn()
    } finally {
        if (prevDoc === undefined) delete globalThis.document
        else globalThis.document = prevDoc
        if (prevRaf === undefined) delete globalThis.requestAnimationFrame
        else globalThis.requestAnimationFrame = prevRaf
    }
}

test('ControlFactory and HandfishControlFactory reject cross-realm DataView/BigInt views and handle cross-realm built-ins and mutating getters in _valuesEqual', () => {
    withMockDom(() => {
        const cf = new ControlFactory()
        const hcf = new HandfishControlFactory()

        const crossDataView = vm.runInNewContext('new DataView(new ArrayBuffer(16))')
        const crossBigInt64 = vm.runInNewContext('new BigInt64Array([1n, 2n, 3n])')
        const crossBigUint64 = vm.runInNewContext('new BigUint64Array([1n, 2n, 3n])')
        const crossFloat32 = vm.runInNewContext('new Float32Array([0.25, -0.5, 0.75])')

        const cfV2 = cf.createVector2dPicker({ value: [0.4, -0.2] })
        cfV2.setValue(crossDataView)
        cfV2.setValue(crossBigInt64)
        cfV2.setValue(crossBigUint64)
        assert.deepEqual(cfV2.getValue(), [0.4, -0.2])
        cfV2.setValue(crossFloat32)
        assert.deepEqual(cfV2.getValue(), [0.25, -0.5])

        const hcfV3 = hcf.createVector3dPicker({ value: [0.1, 0.2, 0.3] })
        hcfV3.setValue(crossDataView)
        hcfV3.setValue(crossBigInt64)
        hcfV3.setValue(crossBigUint64)
        assert.deepEqual(hcfV3.getValue(), [0.1, 0.2, 0.3])
        hcfV3.setValue(crossFloat32)
        assert.deepEqual(hcfV3.getValue(), [0.25, -0.5, 0.75])

        assert.equal(cf._valuesEqual(vm.runInNewContext('new Date(0)'), new Date(1000)), false)
        assert.equal(cf._valuesEqual(vm.runInNewContext('new Date(1000)'), new Date(1000)), true)
        assert.equal(cf._valuesEqual(vm.runInNewContext('/foo/i'), /bar/g), false)
        assert.equal(cf._valuesEqual(vm.runInNewContext('/foo/i'), /foo/i), true)
        assert.equal(cf._valuesEqual(vm.runInNewContext('new Map([["a", 1]])'), new Map([['b', 2]])), false)
        assert.equal(cf._valuesEqual(vm.runInNewContext('new Map([["a", 1]])'), new Map([['a', 1]])), true)
        assert.equal(cf._valuesEqual(vm.runInNewContext('new Set([1])'), new Set([2])), false)
        assert.equal(cf._valuesEqual(vm.runInNewContext('new Set([1])'), new Set([1])), true)
        assert.equal(cf._valuesEqual(vm.runInNewContext('new Float32Array([1, 2])'), new Float32Array([1, 2])), true)
        assert.equal(cf._valuesEqual(vm.runInNewContext('new Float32Array([1, 2])'), new Uint8Array([1, 2])), false)

        const proto = { second: 2 }
        const mutatingA = Object.create(proto)
        Object.defineProperty(mutatingA, 'first', {
            enumerable: true,
            configurable: true,
            get() {
                delete mutatingA.second
                return 1
            },
        })
        Object.defineProperty(mutatingA, 'second', {
            value: 99,
            enumerable: true,
            configurable: true,
            writable: true,
        })
        assert.equal(cf._valuesEqual(mutatingA, { first: 1, second: 2 }), false)

        const hidingA = Object.create(proto)
        Object.defineProperty(hidingA, 'first', {
            enumerable: true,
            configurable: true,
            get() {
                Object.defineProperty(hidingA, 'second', { enumerable: false })
                return 1
            },
        })
        Object.defineProperty(hidingA, 'second', {
            value: 2,
            enumerable: true,
            configurable: true,
            writable: true,
        })
        assert.equal(cf._valuesEqual(hidingA, { first: 1, second: 2 }), false)
    })
})

test('EffectSelect.setEffects snapshots own namespace, name, and description once', () => {
    withMockDom(() => {
        const dropdownChildren = []
        const dropdown = {
            set innerHTML(v) {
                if (v === '') dropdownChildren.length = 0
            },
            appendChild(child) { dropdownChildren.push(child) },
            querySelectorAll() { return [] },
        }
        const el = new EffectSelect()
        el.querySelector = (q) => (q === '.es-dropdown' ? dropdown : null)

        let nsReads = 0
        let nameReads = 0
        let descReads = 0
        const effect = {}
        Object.defineProperty(effect, 'namespace', {
            enumerable: true,
            configurable: true,
            get() {
                nsReads += 1
                return nsReads === 1 ? 'synth' : null
            },
        })
        Object.defineProperty(effect, 'name', {
            enumerable: true,
            configurable: true,
            get() {
                nameReads += 1
                return nameReads === 1 ? 'noise' : null
            },
        })
        Object.defineProperty(effect, 'description', {
            enumerable: true,
            configurable: true,
            get() {
                descReads += 1
                return descReads === 1 ? 'procedural noise' : 'mutated'
            },
        })

        el.setEffects([
            {
                namespace: null,
                get name() {
                    throw new Error('unused name')
                },
            },
            effect,
        ])
        assert.equal(nsReads, 1)
        assert.equal(nameReads, 1)
        assert.equal(descReads, 1)
        assert.equal(el._flatOptions.length, 1)
        assert.equal(el._flatOptions[0].value, 'synth/noise')
        assert.equal(el._flatOptions[0].description, 'procedural noise')
        assert.equal(dropdownChildren.length, 2)
    })
})

test('UIController rejects cross-realm DataView/BigInt vectors, resolves cross-realm legacy edition Maps, snapshots populateEffectSelector once, and reads _evaluateCondition operators once', () => {
    withMockDom(() => {
        const ui = Object.create(UIController.prototype)

        const dv1 = vm.runInNewContext('const b = new ArrayBuffer(4); new Uint8Array(b)[0] = 1; new DataView(b)')
        const dv2 = vm.runInNewContext('const b = new ArrayBuffer(4); new Uint8Array(b)[0] = 2; new DataView(b)')
        assert.equal(ui._valuesEqual(dv1, dv2), false)
        const crossBigInt = vm.runInNewContext('new BigInt64Array([1n, 2n])')
        assert.equal(ui._valuesEqual(crossBigInt, [1, 2]), false)

        ui._renderer = {
            _legacyEditions: vm.runInNewContext('new Map([["1", { id: "legacy-1" }]])'),
        }
        assert.equal(ui._resolveLegacyEdition('1', { isVersion: true })?.id, 'legacy-1')

        const selectChildren = []
        ui._effectSelect = {
            set innerHTML(v) {
                if (v === '') selectChildren.length = 0
            },
            appendChild(child) { selectChildren.push(child) },
        }
        const prevNs = Object.getOwnPropertyDescriptor(Object.prototype, 'namespace')
        const prevName = Object.getOwnPropertyDescriptor(Object.prototype, 'name')
        const prevDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'description')
        Object.defineProperty(Object.prototype, 'namespace', { value: 'synth', writable: true, configurable: true })
        Object.defineProperty(Object.prototype, 'name', { value: 'leaked', writable: true, configurable: true })
        Object.defineProperty(Object.prototype, 'description', { value: 'inherited desc', writable: true, configurable: true })
        try {
            let nsReads = 0
            let nameReads = 0
            let descReads = 0
            const dynamic = {}
            Object.defineProperty(dynamic, 'namespace', {
                enumerable: true,
                configurable: true,
                get() {
                    nsReads += 1
                    return nsReads === 1 ? 'filter' : null
                },
            })
            Object.defineProperty(dynamic, 'name', {
                enumerable: true,
                configurable: true,
                get() {
                    nameReads += 1
                    return nameReads === 1 ? 'blur' : null
                },
            })
            Object.defineProperty(dynamic, 'description', {
                enumerable: true,
                configurable: true,
                get() {
                    descReads += 1
                    return descReads === 1 ? 'soften' : 'changed'
                },
            })
            const sparse = new Array(4)
            sparse[1] = {}
            sparse[2] = {
                namespace: null,
                get name() {
                    throw new Error('unused name')
                },
            }
            sparse[3] = dynamic
            ui.populateEffectSelector(sparse)
            assert.equal(nsReads, 1)
            assert.equal(nameReads, 1)
            assert.equal(descReads, 1)
            assert.equal(ui._allEffects.length, 1)
            assert.equal(ui._allEffects[0], dynamic)
            assert.equal(selectChildren.length, 1)
            assert.equal(selectChildren[0].children[0].value, 'filter/blur')
            assert.equal(selectChildren[0].children[0].textContent, 'blur: soften')
        } finally {
            if (prevNs) Object.defineProperty(Object.prototype, 'namespace', prevNs)
            else delete Object.prototype.namespace
            if (prevName) Object.defineProperty(Object.prototype, 'name', prevName)
            else delete Object.prototype.name
            if (prevDesc) Object.defineProperty(Object.prototype, 'description', prevDesc)
            else delete Object.prototype.description
        }

        let eqReads = 0
        let inReads = 0
        let orReads = 0
        const eqCondition = { param: 'mode' }
        Object.defineProperty(eqCondition, 'eq', {
            enumerable: true,
            configurable: true,
            get() {
                eqReads += 1
                return eqReads === 1 ? 'solid' : 'other'
            },
        })
        assert.equal(ui._evaluateCondition(eqCondition, { mode: 'solid' }), true)
        assert.equal(eqReads, 1)

        const inCondition = { param: 'mode' }
        Object.defineProperty(inCondition, 'in', {
            enumerable: true,
            configurable: true,
            get() {
                inReads += 1
                return inReads === 1 ? ['solid', 'glow'] : []
            },
        })
        assert.equal(ui._evaluateCondition(inCondition, { mode: 'glow' }), true)
        assert.equal(inReads, 1)

        const orCondition = {}
        Object.defineProperty(orCondition, 'or', {
            enumerable: true,
            configurable: true,
            get() {
                orReads += 1
                return orReads === 1 ? [{ param: 'enabled', eq: true }] : []
            },
        })
        assert.equal(ui._evaluateCondition(orCondition, { enabled: true }), true)
        assert.equal(orReads, 1)
    })
})
