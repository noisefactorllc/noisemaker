import assert from 'node:assert/strict'
import test from 'node:test'
import { VolumeRenderer } from '../src/rendering/volume-renderer.js'
import { mat4 } from '../src/scene/linalg.js'

function without(Type, key, run, replacement) {
    const original = Object.getOwnPropertyDescriptor(Type.prototype, key)
    const value = replacement ?? (() => { throw new Error(Type.name + ' ' + String(key)) })
    try {
        Object.defineProperty(Type.prototype, key, original.get
            ? { ...original, get: value }
            : { ...original, value })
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

test('forgetPasses and dispose release cached volume state after replacing Map clear without disposing mesh geometry', () => {
    const identity = mat4.create()
    class Camera {
        getViewMatrix() { return identity }
        getProjectionMatrix() { return identity }
    }
    const camera = new Camera()
    let meshDisposed = 0
    let meshForgotten = 0
    const renderer = new VolumeRenderer({
        getGeometry: () => ({ meshId: 'box', vertexCount: 36, texWidth: 6 }),
        dispose() { meshDisposed += 1 },
        forgetPasses() { meshForgotten += 1 }
    })
    const a = { surface: 'vol0', getWorldMatrix: () => identity }
    const b = { surface: 'vol1', getWorldMatrix: () => identity }

    const main = renderer.buildVolumePasses([a, b], {}, camera, 64, 64, { passId: 'main' })
    const shadow = renderer.buildVolumePasses([a, b], {}, camera, 64, 64, { passId: 'shadow' })
    const firstMainPass = main[0]
    const firstShadowPass = shadow[0]
    assert.equal(renderer._passStates.size, 2)
    assert.equal(renderer._variantStates.size, 2)

    without(Map, 'clear', () => renderer.forgetPasses())
    assert.equal(renderer._passStates.size, 0)
    assert.equal(renderer._variantStates.size, 2)
    assert.equal(meshDisposed, 0)
    assert.equal(meshForgotten, 0)

    const mainAfterForget = renderer.buildVolumePasses([a, b], {}, camera, 64, 64, { passId: 'main' })
    const shadowAfterForget = renderer.buildVolumePasses([a, b], {}, camera, 64, 64, { passId: 'shadow' })
    assert.equal(mainAfterForget, main)
    assert.equal(shadowAfterForget, shadow)
    assert.notEqual(mainAfterForget, shadowAfterForget)
    assert.notEqual(mainAfterForget[0], firstMainPass)
    assert.notEqual(shadowAfterForget[0], firstShadowPass)
    const forgottenMainPass = mainAfterForget[0]

    without(Map, 'clear', () => renderer.forgetPasses(), () => {})
    assert.equal(renderer._passStates.size, 0)
    assert.equal(renderer._variantStates.size, 2)
    const mainAfterNoopForget = renderer.buildVolumePasses([a, b], {}, camera, 64, 64, { passId: 'main' })
    assert.equal(mainAfterNoopForget, main)
    assert.notEqual(mainAfterNoopForget[0], forgottenMainPass)
    const preDisposePass = mainAfterNoopForget[0]

    without(Map, 'clear', () => renderer.dispose())
    assert.equal(renderer._passStates.size, 0)
    assert.equal(renderer._variantStates.size, 0)
    assert.equal(meshDisposed, 0)
    assert.equal(meshForgotten, 0)

    const mainAfterDispose = renderer.buildVolumePasses([a, b], {}, camera, 64, 64, { passId: 'main' })
    assert.notEqual(mainAfterDispose, main)
    assert.notEqual(mainAfterDispose[0], preDisposePass)

    without(Map, 'clear', () => renderer.dispose(), () => {})
    assert.equal(renderer._passStates.size, 0)
    assert.equal(renderer._variantStates.size, 0)
    assert.equal(meshDisposed, 0)
    assert.equal(meshForgotten, 0)
})
