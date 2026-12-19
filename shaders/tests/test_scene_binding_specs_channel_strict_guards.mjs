import assert from 'node:assert/strict'
import test from 'node:test'
import { validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'

test('validateEvaluatedSceneBindings skips non-string, Symbol, null-prototype, throwing, empty, and unsafe channel keys without throwing', () => {
  const nullProto = Object.create(null)
  const badToString = { toString() { throw new Error('boom') } }
  const sym = Symbol('ch')

  for (const kind of ['transform', 'light-vector', 'vector', undefined]) {
    for (const badChannel of [sym, nullProto, badToString, '__proto__', 'constructor', 'prototype', '', null, undefined, 42]) {
      assert.doesNotThrow(() => validateEvaluatedSceneBindings(null, [{
        target: { _position: [0, 0, 0], color: [0, 0, 0] },
        kind,
        channel: badChannel,
        index: 0,
        scope: 'node',
        field: 'test',
      }]))
    }
  }
})

test('validateEvaluatedSceneBindings still rejects invalid finite values on valid channels', () => {
  assert.throws(() => validateEvaluatedSceneBindings(null, [{
    target: { _position: [Number.NaN, 0, 0] },
    kind: 'transform',
    channel: 'position',
    index: 0,
    scope: 'node',
    field: 'position',
  }]), RangeError)
  assert.throws(() => validateEvaluatedSceneBindings(null, [{
    target: { color: [-1, 0, 0] },
    kind: 'light-vector',
    channel: 'color',
    index: 0,
    scope: 'light_0',
    field: 'color',
  }]), RangeError)
  assert.throws(() => validateEvaluatedSceneBindings(null, [{
    target: { uvScale: [Number.POSITIVE_INFINITY, 1] },
    kind: 'vector',
    channel: 'uvScale',
    index: 0,
    scope: 'mat_0',
    field: 'uvScale',
  }]), RangeError)
})
