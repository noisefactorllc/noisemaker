import assert from 'node:assert/strict'
import test from 'node:test'

import { GiRenderer } from '../src/rendering/gi-renderer.js'
import { CameraNode } from '../src/scene/camera.js'

function withPoisonedSetProto(fn) {
    const targets = [
        { key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { key: 'add', label: 'Set.add' },
        { key: 'has', label: 'Set.has' },
        { key: 'delete', label: 'Set.delete' },
    ]
    const saved = []
    for (let i = 0; i < targets.length; i++) {
        const entry = targets[i]
        const prev = Object.getOwnPropertyDescriptor(Set.prototype, entry.key)
        saved[saved.length] = { key: entry.key, prev }
        Object.defineProperty(Set.prototype, entry.key, {
            __proto__: null,
            configurable: true,
            writable: true,
            value() {
                throw new Error(`unexpected prototype call: ${entry.label}`)
            },
        })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const item = saved[i]
            if (item.prev) {
                Object.defineProperty(Set.prototype, item.key, Object.assign(Object.create(null), item.prev))
            } else {
                delete Set.prototype[item.key]
            }
        }
    }
}

class InheritedGiConfig {
    get intensity() {
        return 1.75
    }

    get radius() {
        return 6.5
    }
}

class InheritedSceneLayout {
    get lightCount() {
        return 3
    }
}

class InheritedCamera extends CameraNode {
    constructor() {
        super({ id: 'inherited-cam' })
    }
}

test('GiRenderer.prepare resolves inherited scene, gi, and camera properties after Set.prototype method changes', () => {
    const gi = new InheritedGiConfig()
    const scene = new InheritedSceneLayout()
    const camera = new InheritedCamera()
    camera.fov = 55
    camera.near = 0.25
    camera.far = 250

    const baselineRenderer = new GiRenderer({}, 'glsl', 'screen')
    baselineRenderer.prepare(gi, [], {}, camera, 640, 360, false, scene)

    const pollutedRenderer = new GiRenderer({}, 'glsl', 'screen')
    withPoisonedSetProto(() => {
        pollutedRenderer.prepare(gi, [], {}, camera, 640, 360, false, scene)
    })

    assert.equal(pollutedRenderer._intensity, 1.75)
    assert.equal(pollutedRenderer.gatherPass.uniforms.u_giRadius, 6.5)
    assert.equal(pollutedRenderer.cubePass.uniforms.u_giRadius, 6.5)
    assert.equal(pollutedRenderer.camera.near, baselineRenderer.camera.near)
    assert.equal(pollutedRenderer.camera.far, baselineRenderer.camera.far)
    assert.equal(pollutedRenderer.camera.projection, baselineRenderer.camera.projection)
    assert.equal(pollutedRenderer.camera.fov, baselineRenderer.camera.fov)
    assert.equal(pollutedRenderer._lighting._count, baselineRenderer._lighting._count)
})

test('GiRenderer.prepare preserves finite prototype traversal and cycle protection under poisoned Set.prototype', () => {
    const camera = new CameraNode({ id: 'cam' })
    const cyclicTarget = {}
    const cyclicProxy = new Proxy(cyclicTarget, {
        getPrototypeOf() {
            return cyclicProxy
        },
    })

    // Build a prototype chain deeper than MAX_PROTO_DEPTH (64) where intensity sits past the limit.
    let deepProto = { intensity: 99, radius: 88 }
    for (let i = 0; i < 70; i++) {
        deepProto = Object.create(deepProto)
    }
    const deepGi = Object.create(deepProto)

    const renderer = new GiRenderer({}, 'glsl', 'screen')
    withPoisonedSetProto(() => {
        renderer.prepare(cyclicProxy, [], {}, camera, 320, 180, false, cyclicProxy)
    })
    assert.equal(renderer._intensity, undefined)
    assert.equal(renderer.gatherPass.uniforms.u_giRadius, undefined)

    const deepRenderer = new GiRenderer({}, 'glsl', 'screen')
    withPoisonedSetProto(() => {
        deepRenderer.prepare(deepGi, [], {}, camera, 320, 180, false, {})
    })
    assert.equal(deepRenderer._intensity, undefined)
    assert.equal(deepRenderer.gatherPass.uniforms.u_giRadius, undefined)
})
