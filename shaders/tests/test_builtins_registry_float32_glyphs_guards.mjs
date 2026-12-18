import assert from 'node:assert/strict'
import test from 'node:test'

import { mask_freq } from '../../js/noisemaker/dsl/builtins.js'
import { EFFECT_METADATA, EFFECTS, register } from '../../js/noisemaker/effectsRegistry.js'
import { packetEnd } from '../../js/noisemaker/float32.js'
import { loadGlyphs } from '../../js/noisemaker/glyphs.js'

test('dsl builtins mask_freq rejects negative repeat values instead of emitting negative frequencies', () => {
    assert.throws(() => mask_freq(1, -10), RangeError)
    assert.throws(() => mask_freq(1, -0.1), RangeError)
    const [h, w] = mask_freq(1, 0)
    assert.ok(h >= 1 && w >= 1)
    const [h2, w2] = mask_freq(1, 2)
    assert.ok(h2 > h && w2 > w)
})

test('effectsRegistry.register rejects reserved default parameter names like func and __proto__', () => {
    const withFuncParam = (tensor, shape, time, speed, func = 1) => ({ tensor, shape, time, speed, func })
    assert.throws(() => register('__test_reserved_func_param', withFuncParam, { func: 1 }), /reserved/i)
    assert.equal(Object.hasOwn(EFFECTS, '__test_reserved_func_param'), false)
    assert.equal(Object.hasOwn(EFFECT_METADATA, '__test_reserved_func_param'), false)
})

test('float32.packetEnd validates non-negative safe integer counts', () => {
    assert.throws(() => packetEnd(-5), RangeError)
    assert.throws(() => packetEnd(2.5), RangeError)
    assert.throws(() => packetEnd(Number.NaN), RangeError)
    assert.throws(() => packetEnd(Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => packetEnd(Symbol('c')), RangeError)
    assert.throws(() => packetEnd('8'), RangeError)

    assert.equal(packetEnd(0), 0)
    assert.equal(packetEnd(3), 0)
    assert.equal(packetEnd(4), 4)
    assert.equal(packetEnd(15), 12)
})

test('glyphs.loadGlyphs rejects 4D+ shapes and out-of-range channel counts', () => {
    assert.throws(() => loadGlyphs([2, 2, 1, 99]), RangeError)
    assert.throws(() => loadGlyphs([2, 2, 5]), RangeError)
    assert.deepEqual(loadGlyphs([2, 2]), [])
    assert.deepEqual(loadGlyphs([2, 2, 1]), [])
})
