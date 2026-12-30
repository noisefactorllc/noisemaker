import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { inferEffectTilingRestrictions } from '../src/portable/tiling-spec.js'
import { mat4, quat } from '../src/scene/linalg.js'
import { colorMix, hexRgb } from '../src/scene/colors.js'
import { loadPortablePackage } from '../src/portable/package.js'
import { toPortablePackage } from '../src/portable/definition.js'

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

test('inferEffectTilingRestrictions skips sparse passes holes under Array.prototype pollution', () => {
    const sparsePasses = new Array(2)
    sparsePasses[1] = { inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }
    withArrayPrototypePollution({ 0: { inputs: { fb: 'feedback' } } }, () => {
        const inferred = inferEffectTilingRestrictions({ passes: sparsePasses })
        assert.equal(inferred.requiresNone, false)
        assert.deepEqual(inferred.reasons, [])
    })
})

test('mat4.getRotation returns identity quaternion on sparse matrix under Array.prototype pollution', () => {
    const sparseMat = new Array(16)
    withArrayPrototypePollution({
        0: 0, 1: 1, 2: 0,
        4: -1, 5: 0, 6: 0,
        8: 0, 9: 0, 10: 1,
    }, () => {
        const out = mat4.getRotation(quat.create(), sparseMat)
        assert.deepEqual(Array.from(out), [0, 0, 0, 1])
    })
})

test('scene colors use the intrinsic extent of foreign numeric views', () => {
    const rgb = runInNewContext('new Float32Array([0, 0.5, 1])')
    Object.defineProperties(rgb, {
        buffer: { get() { throw new Error('shadow buffer') } },
        length: { get() { throw new Error('shadow length') } },
    })
    assert.deepEqual(hexRgb(rgb), hexRgb([0, 0.5, 1]))
    assert.deepEqual(colorMix(rgb, [1, 0.5, 0], 0.5, 'linear'), [0.5, 0.5, 0.5])
})

test('scene colors distinguish empty views from invalidated views', () => {
    const buffer = new ArrayBuffer(8, { maxByteLength: 8 })
    const rgb = new Uint8Array(buffer, 2, 3)
    buffer.resize(1)
    assert.throws(() => hexRgb(rgb), TypeError)
    assert.throws(() => colorMix(rgb, [0, 0, 0], 0, 'linear'), TypeError)
    assert.deepEqual(hexRgb(new Uint8Array(0)), [])
})

test('scene colors colorMix and hexRgb do not pull Array.prototype entries on sparse color arrays', () => {
    const sparseA = new Array(3)
    sparseA[1] = 0.5
    sparseA[2] = 0.25
    const denseB = [0.2, 0.4, 0.6]
    withArrayPrototypePollution({ 0: 0.9 }, () => {
        const clamped0 = colorMix(sparseA, denseB, 0, 'linear')
        assert.equal(clamped0[0], undefined)
        const linear = colorMix(sparseA, denseB, 0.5, 'linear')
        assert.equal(Number.isNaN(linear[0]), true)
        assert.throws(() => hexRgb(sparseA), TypeError)
    })
})

test('loadPortablePackage rejects sparse capabilityDescriptors holes under Array.prototype pollution', () => {
    const files = {
        'definition.json': JSON.stringify({
            format: 'noisemaker-portable-effect',
            version: 2,
            name: 'testFx',
            passes: { main: { program: 'main' } },
        }),
        'glsl/main.glsl': '#version 300 es\nvoid main() {}\n',
    }
    const leakedDescriptor = { id: 'nf/cap', version: 1 }
    const sparseDescriptors = new Array(1)
    withArrayPrototypePollution({ 0: leakedDescriptor }, () => {
        const loaded = loadPortablePackage(files, { capabilityDescriptors: sparseDescriptors })
        assert.equal(loaded.definition, null)
        assert.equal(loaded.diagnostics.some(d => d.path === 'capabilityDescriptors.0'), true)
    })
})

test('toPortablePackage rejects sparse passes holes under Array.prototype pollution', () => {
    const sparsePasses = new Array(1)
    withArrayPrototypePollution({ 0: { name: 'main', program: 'main' } }, () => {
        assert.throws(
            () => toPortablePackage({ name: 'testFx', passes: sparsePasses }),
            TypeError
        )
    })
})
