import assert from 'node:assert/strict'
import test from 'node:test'
import { createCapabilityRegistry } from '../src/portable/capabilities.js'
import { instantiatePortableEffect } from '../src/portable/instantiate.js'
import { configureWebGPUColorOutput, DISPLAY_P3 } from '../src/runtime/color-output.js'
import { SceneTree } from '../src/scene/tree.js'

function without(Type, key, run, duringCreation = false) {
    const original = Object.getOwnPropertyDescriptor(Type.prototype, key)
    const fail = () => { throw new Error(Type.name + ' ' + String(key)) }
    const block = () => Object.defineProperty(Type.prototype, key, { ...original, value: fail })
    try {
        if (!duringCreation) block()
        return run(block)
    } finally {
        Object.defineProperty(Type.prototype, key, original)
    }
}

for (const name of ['has', 'add']) {
    test('tree search and traversal handle cycles without Set.' + name, () => {
        const tree = new SceneTree()
        const target = { id: 'target', children: [] }
        tree.root = { children: [target] }
        target.children.push(tree.root)
        assert.equal(without(Set, name, () => tree.getById('target')), target)
        assert.equal(without(Set, name, () => tree.getById('missing')), null)
        assert.deepEqual(without(Set, name, () => tree.getMeshNodes()), [])
    })

    test('WebGPU configuration keeps the requested format without Set.' + name, () => {
        let current
        class Context {
            configure(config) { current = config }
            getConfiguration() { return current }
        }
        const result = without(Set, name, () =>
            configureWebGPUColorOutput(new Context(), { format: 'rgba8unorm', colorSpace: 'srgb' }))
        assert.equal(result, DISPLAY_P3)
        assert.equal(current.format, 'rgba8unorm')
        assert.equal(current.colorSpace, DISPLAY_P3)
    })
}

for (const [Type, names] of [
    [Map, ['get', 'set', 'has', 'keys', 'entries', Symbol.iterator]],
    [Set, ['add', 'has', Symbol.iterator]]
]) {
    for (const name of names) {
        test('portable method registration without ' + Type.name + ' ' + String(name), () => {
            // Install the hook after capability descriptor validation.
            let blockRegistration
            const capabilities = createCapabilityRegistry()
            capabilities.register({
                id: 'test/echo', version: 1,
                descriptor: { id: 'test/echo', version: 1, methods: ['echo'] },
                create() {
                    blockRegistration()
                    return { methods: { echo(value) { return this.func + value } } }
                }
            })
            const definition = {
                name: 'Echo', func: 'echoTest', namespace: 'user', globals: {}, passes: [],
                capabilities: [{ id: 'test/echo', version: 1 }]
            }
            const effect = without(Type, name, block => {
                blockRegistration = block
                return instantiatePortableEffect({ definition, shaders: {} }, { capabilities })
            }, true)
            assert.equal(effect.echo('!'), 'echoTest!')
        })
    }
}
