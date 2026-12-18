import assert from 'node:assert/strict'
import { test } from 'node:test'
import { random, simplex } from '../js/noisemaker/simplex.js'

test('simplex validates positive safe integer dimensions and safe element count', () => {
  assert.throws(() => simplex([Number.NaN, 4, 1]), RangeError)
  assert.throws(() => simplex([4, 0, 1]), RangeError)
  assert.throws(() => simplex([-2, 4, 1]), RangeError)
  assert.throws(() => simplex([2.5, 4, 1]), RangeError)
  assert.throws(() => simplex([4, 4, 0]), RangeError)
  assert.throws(() => simplex([1e8, 1e8, 1]), RangeError)
})

test('simplex and random reject non-finite time and speed', () => {
  assert.throws(() => random(Number.NaN, 1, 1), RangeError)
  assert.throws(() => random(0, 1, Number.POSITIVE_INFINITY), RangeError)
  assert.throws(() => simplex([2, 2, 1], { time: Number.NaN }), RangeError)
  assert.throws(() => simplex([2, 2, 1], { speed: Number.POSITIVE_INFINITY }), RangeError)

  const val = random(0.25, 1, 1)
  assert.ok(Number.isFinite(val))
  const t = simplex([2, 2, 1], { seed: 1, time: 0.25, speed: 1 })
  assert.deepEqual(t.shape, [2, 2, 1])
  assert.equal(t.read().length, 4)
})
