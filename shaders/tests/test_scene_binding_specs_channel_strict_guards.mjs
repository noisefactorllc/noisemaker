import assert from 'node:assert/strict'
import test from 'node:test'
import { collectBindings, evaluateBindings, keepBindingValues } from '../src/scene/bindings.js'
import { validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'

const descriptor = { type: 'Oscillator', oscType: 2, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }

test('animated fog near and far retain their minimum distances', () => {
  const fog = { mode: 'linear', near: descriptor, far: descriptor }
  const bindings = collectBindings({ fog })
  assert.deepEqual(bindings.map(b => [b.channel, b.min]), [['near', 0], ['far', 0]])
  assert.throws(() => validateEvaluatedSceneBindings({ fog: { mode: 'linear', near: 0, far: -1 } }, []), /fog.far/)
})

test('keeping absent bindings returns a usable restore callback', () => {
  keepBindingValues(null)()
  keepBindingValues(undefined)()
})

test('linear fog binding distances cannot be negative', () => {
  const fog = { mode: 'linear', near: -1, far: 1 }
  assert.throws(() => validateEvaluatedSceneBindings({ fog }, []), /fog.near/)
})

test('binding evaluation does not create missing vector components', () => {
  const target = { _position: [, 0, 0] }
  const binding = { target, channel: 'position', index: 0, descriptor }
  assert.throws(() => evaluateBindings([binding], 0.25), RangeError)
  assert.equal(Object.hasOwn(target._position, 0), false)
  keepBindingValues([binding])()
  assert.equal(Object.hasOwn(target._position, 0), false)
})

test('binding validation checks every linear fog target and rolls back invalid changes', () => {
  const fog = far => ({ mode: 'linear', near: 0, far })
  const targets = [fog(2), fog(0.2)]
  const bindings = targets.map(target => ({ target, kind: 'fog', channel: 'near', descriptor }))
  assert.throws(() => evaluateBindings(bindings, 0.25), /fog.far/)
  assert.deepEqual(targets.map(t => t.near), [0, 0])
  assert.throws(() => validateEvaluatedSceneBindings({ fog: fog(Infinity) }, bindings), /fog.far/)
})

test('light direction binding rejects non-finite float32 length before upload', () => {
  const target = { direction: [1, 0, 0] }
  const binding = {
    target, kind: 'light-vector', channel: 'direction', index: 0, descriptor,
    range: { min: 0, max: 1e30 },
  }
  assert.throws(() => evaluateBindings([binding], 0.5), /non-finite/)
  assert.deepEqual(target.direction, [1, 0, 0])
})

test('binding validation rejects cyclic parent transforms', () => {
  let reads = 0
  const target = {
    _scale: [1, 1, 1], children: [{}],
    get parent() {
      if (++reads > 2) throw new Error('unbounded traversal')
      return this
    },
  }
  assert.throws(() => validateEvaluatedSceneBindings(null, [
    { target, channel: 'scale', index: 0, kind: 'transform' },
  ]), /parent cycle/)
})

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
