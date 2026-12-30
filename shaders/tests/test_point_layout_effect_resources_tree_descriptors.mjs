import assert from 'node:assert/strict'
import test from 'node:test'

import {
    normalizePointAttributeLayout,
    PointAttributeLayoutError,
} from '../src/portable/point-attribute-layout.js'
import { Effect, groupGlobalsByCategory } from '../src/runtime/effect.js'
import { allocateResources, analyzeLiveness } from '../src/runtime/resources.js'
import { SceneTree } from '../src/scene/tree.js'

function withObjectProtoAccessor(key, fn) {
    const prev = Object.getOwnPropertyDescriptor(Object.prototype, key)
    try {
        Object.defineProperty(Object.prototype, key, {
            __proto__: null,
            configurable: true,
            writable: true,
            value() { return undefined },
        })
        return fn()
    } finally {
        if (prev) Object.defineProperty(Object.prototype, key, Object.assign(Object.create(null), prev))
        else delete Object.prototype[key]
    }
}

test('point-attribute-layout.js normalizePointAttributeLayout and PointAttributeLayoutError survive Object.prototype.get/set descriptor pollution', () => {
    const localTransform = [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
    ]
    const layout = {
        version: 1,
        kind: 'points',
        width: 1,
        height: 1,
        capacity: 1,
        localTransform,
        attributes: [
            { name: 'xyz', format: 'rgba32f' },
            { name: 'vel', format: 'rgba32f' },
            { name: 'legacyRgba', format: 'rgba8' },
            { name: 'ids', format: 'rgba32f' },
        ],
    }

    const result = withObjectProtoAccessor('get', () => normalizePointAttributeLayout(layout))
    assert.equal(result.diagnostics.length, 0)
    assert.equal(result.layout.attributes.length, 4)
    assert.deepEqual(result.layout.localTransform, localTransform)

    const err = withObjectProtoAccessor('set', () => new PointAttributeLayoutError([
        { code: 'invalid-value', path: 'count', message: 'bad count' },
    ]))
    assert.equal(err.diagnostics.length, 1)
    assert.equal(err.code, 'invalid-value')
})

test('effect.js Effect starter property and groupGlobalsByCategory survive Object.prototype.get/set descriptor pollution', () => {
    const effect = withObjectProtoAccessor('get', () => new Effect({
        name: 'Probe',
        func: 'probe',
        starter: true,
        globals: {
            gain: { type: 'float', default: 1, ui: { category: 'tone' } },
            mix: { type: 'float', default: 0.5 },
        },
    }))
    assert.equal(effect.starter, true)

    const grouped = withObjectProtoAccessor('set', () => groupGlobalsByCategory({
        gain: { type: 'float', default: 1, ui: { category: 'tone' } },
        mix: { type: 'float', default: 0.5 },
    }))
    assert.deepEqual(Object.keys(grouped), ['general', 'tone'])
    assert.equal(grouped.tone.length, 1)
})

test('resources.js analyzeLiveness and allocateResources survive Object.prototype.get/set descriptor pollution', () => {
    const passes = [
        { name: 'p0', program: 'a', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 't0' } },
        { name: 'p1', program: 'b', inputs: { inputTex: 't0' }, outputs: { fragColor: 'outputTex' } },
    ]
    const liveness = withObjectProtoAccessor('get', () => analyzeLiveness(passes))
    assert.ok(liveness)

    const allocation = withObjectProtoAccessor('set', () => allocateResources({
        passes,
        textures: {
            t0: { width: 64, height: 64, format: 'rgba8' },
        },
    }))
    assert.ok(allocation)
})

test('scene/tree.js SceneTree.fromIR survives Object.prototype.get/set descriptor pollution', () => {
    const ir = {
        nodes: [],
        materials: {
            m0: { baseColor: [0.5, 0.5, 0.5] },
        },
        lights: [
            { type: 'directional', dir: [0, -1, 0], intensity: 1 },
        ],
        settings: {
            ambient: [0.1, 0.2, 0.3],
        },
    }

    const tree = withObjectProtoAccessor('get', () => SceneTree.fromIR(ir))
    assert.equal(tree.lights.length, 1)
    assert.deepEqual(tree.materials.m0.baseColor, [0.5, 0.5, 0.5])
    assert.deepEqual(tree.settings.ambient, [0.1, 0.2, 0.3])

    const tree2 = withObjectProtoAccessor('set', () => SceneTree.fromIR(ir))
    assert.equal(tree2.lights.length, 1)
    assert.deepEqual(tree2.materials.m0.baseColor, [0.5, 0.5, 0.5])
})
