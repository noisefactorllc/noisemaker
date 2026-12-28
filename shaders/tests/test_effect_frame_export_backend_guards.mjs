import assert from 'node:assert/strict'
import test from 'node:test'

import { Effect, getUniformCategory, groupGlobalsByCategory } from '../src/runtime/effect.js'
import { WebGL2FrameExportAdapter } from '../src/runtime/backends/webgl2-frame-export.js'
import { WebGPUFrameExportAdapter } from '../src/runtime/backends/webgpu-frame-export.js'
import { Backend } from '../src/runtime/backend.js'

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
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
            if (desc) {
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

test('an Effect copied from an existing Effect never delegates back to its own lifecycle methods', async () => {
    const empty = new Effect(new Effect())
    empty.onInit()
    assert.deepEqual(empty.onUpdate({}), {})
    await empty.asyncInit({})
    empty.onDestroy()
    const source = new Effect({ onUpdate: ({ time }) => ({ time }) })
    assert.deepEqual(new Effect(source).onUpdate({ time: 7 }), { time: 7 })
})

test('Effect constructor ignores inherited data fields while accepting class-instance prototype lifecycle hooks, and guards ui/options', async () => {
    const inheritedData = Object.create({
        name: 'Leaked',
        hidden: true,
        starter: true,
    })
    const effect = new Effect(inheritedData)
    assert.equal(effect.name, undefined)
    assert.equal(effect.hidden, undefined)
    assert.equal(effect.starter, undefined)

    const events = []
    class ClassEffectConfig {
        constructor() {
            this.name = 'ClassFx'
        }
        onInit() { events.push('init') }
        onUpdate() { events.push('update'); return { u_ok: 1 } }
        async asyncInit() { events.push('asyncInit') }
        onDestroy() { events.push('destroy') }
    }
    const classEffect = new Effect(new ClassEffectConfig())
    assert.equal(classEffect.name, 'ClassFx')
    classEffect.onInit()
    assert.deepEqual(classEffect.onUpdate({}), { u_ok: 1 })
    await classEffect.asyncInit({})
    classEffect.onDestroy()
    assert.deepEqual(events, ['init', 'update', 'asyncInit', 'destroy'])

    assert.equal(getUniformCategory({ ui: Object.create({ category: 'leaked' }) }), 'general')

    const arrayOptions = []
    arrayOptions.includeHidden = true
    assert.deepEqual(
        groupGlobalsByCategory({ a: { ui: { hidden: true } } }, arrayOptions),
        {}
    )

    const inheritedHidden = groupGlobalsByCategory({
        visible: { ui: Object.create({ hidden: true, control: false }) },
    })
    assert.equal(Object.hasOwn(inheritedHidden, 'general'), true)
    assert.equal(inheritedHidden.general.length, 1)
    assert.equal(inheritedHidden.general[0][0], 'visible')
})

test('WebGL2FrameExportAdapter rejects Array descriptors and descriptors with inherited fields', () => {
    const adapter = new WebGL2FrameExportAdapter({
        gl: {},
        textures: new Map(),
        capabilities: { maxTextureSize: 4096 },
    })
    const validProto = {
        width: 16,
        height: 16,
        format: 'rgba8unorm',
        colorSpace: 'srgb',
        alphaMode: 'straight',
        fps: 30,
    }
    const arrayDescriptor = Object.assign([], validProto)
    assert.throws(
        () => adapter.createSlot(0, arrayDescriptor),
        (err) => err instanceof TypeError && /descriptor must be an object/i.test(err.message)
    )

    const inheritedDescriptor = Object.create(validProto)
    assert.throws(
        () => adapter.createSlot(0, inheritedDescriptor),
        (err) => err instanceof RangeError && /width must be a positive integer/i.test(err.message)
    )
})

test('WebGPUFrameExportAdapter rejects Array descriptors and descriptors with inherited fields', () => {
    const adapter = new WebGPUFrameExportAdapter({
        device: { limits: { maxBufferSize: 1_000_000, maxTextureDimension2D: 4096 } },
        queue: {},
        textures: new Map(),
    }, {})
    const validProto = {
        width: 16,
        height: 16,
        format: 'rgba8unorm',
        colorSpace: 'srgb',
        alphaMode: 'straight',
        fps: 30,
    }
    const arrayDescriptor = Object.assign([], validProto)
    assert.throws(
        () => adapter.createSlot(0, arrayDescriptor),
        (err) => err instanceof TypeError && /descriptor must be an object/i.test(err.message)
    )

    const inheritedDescriptor = Object.create(validProto)
    assert.throws(
        () => adapter.createSlot(0, inheritedDescriptor),
        (err) => err instanceof RangeError && /width must be a positive integer/i.test(err.message)
    )
})

test('Backend byte-layout sizing and uniform writes skip sparse entries/vectors and reject Array entries', () => {
    const backend = new Backend(null)
    backend._resolveUniformAlias = (name, uniforms) => (Object.hasOwn(uniforms, name) ? uniforms[name] : undefined)

    const sparseEntries = new Array(2)
    sparseEntries[1] = { name: 'val', offset: 0, size: 8, type: 'vec2' }
    const arrayEntry = Object.assign([], { name: 'arr', offset: 64, size: 16, type: 'vec4' })
    sparseEntries.push(arrayEntry)

    withArrayPrototypePollution({ 0: { name: 'leaked', offset: 128, size: 16, type: 'vec4' } }, () => {
        assert.equal(backend._byteLayoutSize(sparseEntries), 16)
    })

    const buffer = new ArrayBuffer(16)
    const view = new DataView(buffer)
    const sparseVec = new Array(2)
    sparseVec[1] = 3.5
    withArrayPrototypePollution({ 0: 99 }, () => {
        backend._writeByteUniforms(view, { val: sparseVec }, [{ name: 'val', offset: 0, size: 8, type: 'vec2' }])
    })
    assert.equal(view.getFloat32(0, true), 0)
    assert.equal(view.getFloat32(4, true), 3.5)

    const view2 = new DataView(new ArrayBuffer(16))
    withArrayPrototypePollution({ 0: { name: 'val', offset: 0, size: 4, type: 'float' } }, () => {
        const holeEntries = new Array(1)
        backend._writeByteUniforms(view2, { val: 7.5 }, holeEntries)
    })
    assert.equal(view2.getFloat32(0, true), 0)
})
