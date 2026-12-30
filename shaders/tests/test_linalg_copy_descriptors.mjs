import assert from 'node:assert/strict'
import test from 'node:test'
import { mat4 } from '../src/scene/linalg.js'
import { GiRenderer } from '../src/rendering/gi-renderer.js'

function withInheritedAccessor(key, run) {
    const prior = Object.getOwnPropertyDescriptor(Object.prototype, key)
    try {
        Object.defineProperty(Object.prototype, key, {
            __proto__: null, configurable: true, value() { throw new Error('inherited accessor') }
        })
        return run()
    } finally {
        delete Object.prototype[key]
        if (prior) Object.defineProperty(Object.prototype, key, prior)
    }
}

test('matrix copy keeps array output dense and overlapping storage intact', () => {
    const input = Float32Array.from({ length: 17 }, (_, i) => i + 1)
    const expected = Array.from(input.subarray(0, 16))
    const output = new Array(16)
    withInheritedAccessor('get', () => mat4.copy(output, input.subarray(0, 16)))
    assert.deepEqual(output, expected)
    withInheritedAccessor('set', () => mat4.copy(input.subarray(1), input.subarray(0, 16)))
    assert.deepEqual(Array.from(input.subarray(1)), expected)
})

test('GI places the camera without reading an inherited descriptor setter', () => {
    const backend = { textures: new Map(), createTexture() {}, destroyTexture() {}, uploadDataTexture() {} }
    const gi = new GiRenderer(backend, 'glsl', 'world')
    let prepared
    gi.world = { prepare(scene, radius) { prepared = scene; return radius }, release() {} }
    const camera = {
        tile: null, near: 0.1, far: 100, _position: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0],
        projection: 'perspective', fov: 45,
        getViewMatrix: () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -5, 1])
    }
    withInheritedAccessor('set', () => gi.prepare({ intensity: 1, radius: 4 }, [], new Map(), camera,
        64, 64, false, { extra: 'kept' }))
    assert.equal(prepared.extra, 'kept')
})
