import assert from 'node:assert/strict'
import test from 'node:test'
import { VolumeRenderer } from '../src/rendering/volume-renderer.js'
import { mat4 } from '../src/scene/linalg.js'

function without(Type, key, run) {
    const original = Object.getOwnPropertyDescriptor(Type.prototype, key)
    const fail = () => { throw new Error(Type.name + ' ' + String(key)) }
    try {
        Object.defineProperty(Type.prototype, key, original.get
            ? { ...original, get: fail }
            : { ...original, value: fail })
        return run()
    } finally {
        Object.defineProperty(Type.prototype, key, original)
    }
}

for (const Type of [Set, Map, WeakMap]) {
    for (const key of Type === Set ? ['has', 'add'] : ['get', 'set']) {
        test(`volume passes keep separate nodes and variants after replacing ${Type.name} ${key}`, () => {
            const identity = mat4.create()
            class Camera {
                getViewMatrix() { return identity }
                getProjectionMatrix() { return identity }
            }
            const camera = new Camera()
            const renderer = new VolumeRenderer({
                getGeometry: () => ({ meshId: 'box', vertexCount: 36, texWidth: 6 })
            })
            const a = { surface: 'vol0', getWorldMatrix: () => identity }
            const b = { surface: 'vol1', getWorldMatrix: () => identity }
            const render = passId => without(Type, key,
                () => renderer.buildVolumePasses([a, b], {}, camera, 64, 64, { passId }))
            const main = render('main')
            const first = main[0]
            const second = main[1]
            assert.equal(main.length, 2)
            assert.notEqual(first, second)
            const shadow = render('shadow')
            assert.notEqual(shadow, main)
            assert.notEqual(shadow[0], first)
            a.surface = 'vol2'
            const next = render('main')
            assert.equal(next, main)
            assert.equal(next[0], first)
            assert.equal(next[1], second)
            assert.equal(first.inputs.u_volumeAtlas, 'global_vol2')
            assert.equal(second.inputs.u_volumeAtlas, 'global_vol1')
            assert.equal(shadow[0].inputs.u_volumeAtlas, 'global_vol0')
        })
    }
}
