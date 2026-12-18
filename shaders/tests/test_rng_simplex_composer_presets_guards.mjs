import assert from 'node:assert/strict'
import test from 'node:test'

import { Effect, Preset, render } from '../../js/noisemaker/composer.js'
import { PRESETS, stash } from '../../js/noisemaker/presets.js'
import { Random, normal, randomInt, setSeed as setRngSeed, uniform } from '../../js/noisemaker/rng.js'
import { OpenSimplex, fromSeed, random as simplexRandom, setSeed as setSimplexSeed, simplex } from '../../js/noisemaker/simplex.js'

test('rng.js rejects non-finite seeds, non-finite bounds, and negative or non-finite normal stddev', () => {
    assert.throws(() => new Random(Number.NaN), RangeError)
    assert.throws(() => new Random(Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => setRngSeed(Number.NaN), RangeError)
    assert.throws(() => setRngSeed(Number.NEGATIVE_INFINITY), RangeError)

    assert.throws(() => uniform(null, Number.NaN, 1), RangeError)
    assert.throws(() => uniform(4, 0, Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => uniform(null, '0', 1), RangeError)

    assert.throws(() => normal(null, Number.NaN, 1), RangeError)
    assert.throws(() => normal(null, 0, -1), RangeError)
    assert.throws(() => normal(4, 0, Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => normal(null, 0, Number.NaN), RangeError)

    assert.throws(() => randomInt(Number.NaN, 5), RangeError)
    assert.throws(() => randomInt(1, Number.POSITIVE_INFINITY), RangeError)
    const r = new Random(1)
    assert.throws(() => r.float(Number.NaN, 1), RangeError)
    assert.throws(() => r.float(0, Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => r.int(Number.NaN, 5), RangeError)
    assert.throws(() => r.floatFixed(Number.NaN, 1), RangeError)

    // Valid calls stay finite and exact
    setRngSeed(42)
    assert.ok(Number.isFinite(uniform(null, 0, 1)))
    assert.equal(normal(null, 5, 0), 5)
    assert.ok(Number.isInteger(randomInt(1, 10)))
})

test('simplex.js rejects non-finite numeric seeds across setSeed, OpenSimplex, fromSeed, random, and simplex', () => {
    assert.throws(() => setSimplexSeed(Number.NaN), RangeError)
    assert.throws(() => setSimplexSeed(Number.POSITIVE_INFINITY), RangeError)
    assert.throws(() => new OpenSimplex(Number.NaN), RangeError)
    assert.throws(() => fromSeed(Number.NEGATIVE_INFINITY), RangeError)
    assert.throws(() => simplexRandom(0, Number.NaN), RangeError)
    assert.throws(() => simplex([4, 4, 1], { seed: Number.POSITIVE_INFINITY }), RangeError)

    setSimplexSeed(7)
    const out = simplex([4, 4, 1], { seed: 7 })
    assert.deepEqual(out.shape, [4, 4, 1])
})

test('composer.js Effect/render and presets.js stash reject invalid param objects, seeds, time/speed, and non-string keys', async () => {
    assert.throws(() => Effect('invert', 'bad'), TypeError)
    assert.throws(() => Effect('invert', 123), TypeError)
    assert.throws(() => Effect('invert', [1]), TypeError)
    assert.equal(typeof Effect('invert'), 'function')
    assert.equal(typeof Effect('invert', null), 'function')

    const preset = new Preset('basic', PRESETS())
    await assert.rejects(() => preset.render(Number.NaN, { width: 4, height: 4 }), RangeError)
    await assert.rejects(() => preset.render(Number.POSITIVE_INFINITY, { width: 4, height: 4 }), RangeError)
    await assert.rejects(() => preset.render('bad', { width: 4, height: 4 }), TypeError)
    await assert.rejects(() => preset.render(1, { width: 4, height: 4, time: Number.NaN }), RangeError)
    await assert.rejects(() => preset.render(1, { width: 4, height: 4, speed: Number.POSITIVE_INFINITY }), RangeError)
    await assert.rejects(() => render(preset, Number.NaN, { width: 4, height: 4 }), RangeError)

    assert.throws(() => stash(null, 1), TypeError)
    assert.throws(() => stash(Symbol('k'), 1), TypeError)
    assert.throws(() => stash('', 1), TypeError)
    assert.equal(stash('__guard_test_key', 123), 123)
    assert.equal(stash('__guard_test_key'), 123)
})
