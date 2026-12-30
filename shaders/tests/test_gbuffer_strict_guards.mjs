import assert from 'node:assert/strict'
import test from 'node:test'
import { GBufferConfig } from '../src/rendering/gbuffer.js'

test('GBufferConfig owns its dimensions and attachments despite inherited setters', () => {
    class Derived extends GBufferConfig {}
    for (const key of ['width', 'height', 'targets']) {
        Object.defineProperty(Derived.prototype, key, {
            set() { throw new Error(`inherited setter for ${key}`) }
        })
    }
    const config = new Derived(32, 64)
    const original = new GBufferConfig(32, 64)
    assert.deepEqual({ ...config }, { ...original })
    const targets = config.targets
    config.resize(128, 256)
    assert.equal(config.width, 128)
    assert.equal(config.height, 256)
    assert.equal(config.targets, targets)
})

test('GBufferConfig rejects unsafe integer dimensions in constructor and resize', () => {
    for (const badDim of [Number.MAX_SAFE_INTEGER + 1, 1e25, 1e30]) {
        assert.throws(() => new GBufferConfig(badDim, 64), RangeError)
        assert.throws(() => new GBufferConfig(64, badDim), RangeError)
    }

    const config = new GBufferConfig(128, 128)
    for (const badDim of [Number.MAX_SAFE_INTEGER + 1, 1e25]) {
        assert.throws(() => config.resize(badDim, 64), RangeError)
        assert.throws(() => config.resize(64, badDim), RangeError)
    }
    assert.equal(config.width, 128)
    assert.equal(config.height, 128)
})

test('deferred lighting never takes optional shader fragments from the object prototype', () => {
    const config = new GBufferConfig(1, 1)
    for (const key of ['normal', 'place', 'view']) {
        const saved = Object.getOwnPropertyDescriptor(Object.prototype, key)
        try {
            Object.defineProperty(Object.prototype, key, {
                value: 'inheritedFragment', writable: true, configurable: true
            })
            for (const backend of ['glsl', 'wgsl']) {
                for (const gi of [false, true, 'hits']) {
                    assert.doesNotMatch(config.getDeferredLightingShader(backend, 1, gi), /inheritedFragment/)
                }
            }
        } finally {
            if (saved) Object.defineProperty(Object.prototype, key, saved)
            else delete Object.prototype[key]
        }
    }
})

test('GBufferConfig.getDeferredLightingShader rejects numLights above 32-bit signed integer range', () => {
    const config = new GBufferConfig(64, 64)
    for (const backend of ['glsl', 'wgsl']) {
        for (const badLights of [0x80000000, 0x100000000, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, 1e25]) {
            assert.throws(
                () => config.getDeferredLightingShader(backend, badLights),
                RangeError
            )
        }
        const ok = config.getDeferredLightingShader(backend, 4)
        assert.match(ok, /NUM_LIGHTS/)
        const maxOk = config.getDeferredLightingShader(backend, 0x7fffffff)
        assert.match(maxOk, /2147483647/)
    }
})
