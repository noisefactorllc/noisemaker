import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { mapFieldToInstances } from '../src/scene/instance-sample.js'
import { createWeightedScatter, scatterWeighted } from '../src/scene/scatter-weighted.js'

const grid = { width: 2, height: 2, channels: 1, data: new Float32Array([0, 2, 4, 6]) }

test('mapFieldToInstances reads instances.length once and rejects invalid Proxy lengths', () => {
  let lenReads = 0
  const proxyInstances = new Proxy([{ uv: [0.25, 0.25], position: [1, 2, 3] }], {
    get(target, prop, receiver) {
      if (prop === 'length') {
        lenReads += 1
        return lenReads === 1 ? 1 : 999999
      }
      return Reflect.get(target, prop, receiver)
    }
  })
  const mapped = mapFieldToInstances(proxyInstances, grid, { baseColor: 'r' })
  assert.equal(mapped.length, 1)
  assert.equal(lenReads, 1)

  for (const badLen of [NaN, -1, 1.5, Infinity]) {
    const badProxy = new Proxy([], {
      get(target, prop, receiver) {
        if (prop === 'length') return badLen
        return Reflect.get(target, prop, receiver)
      }
    })
    assert.throws(() => mapFieldToInstances(badProxy, grid, { baseColor: 'r' }), RangeError)
  }

  // Mutating instances.length from a mappings getter does not expand the batch.
  const growing = [{ uv: [0.25, 0.25], position: [1, 2, 3] }]
  const mappings = {
    get baseColor() {
      growing.push({ uv: [0.75, 0.75], position: [4, 5, 6] })
      return 'r'
    }
  }
  const out = mapFieldToInstances(growing, grid, mappings)
  assert.equal(out.length, 1)
})

test('instance-sample vectors use intrinsic TypedArray lengths and reject sparse/mutating arrays', () => {
  const detachedPos = new Float32Array([1, 2, 3])
  structuredClone(detachedPos.buffer, { transfer: [detachedPos.buffer] })
  Object.defineProperty(detachedPos, 'length', { value: 3 })
  assert.throws(
    () => mapFieldToInstances([{ uv: [0.25, 0.25], position: detachedPos }], grid, { baseColor: 'r' }),
    TypeError
  )

  const rab = new ArrayBuffer(12, { maxByteLength: 16 })
  const shrunkPos = new Float32Array(rab, 0, 3)
  rab.resize(4)
  Object.defineProperty(shrunkPos, 'length', { value: 3 })
  assert.throws(
    () => mapFieldToInstances([{ uv: [0.25, 0.25], position: shrunkPos }], grid, { baseColor: 'r' }),
    TypeError
  )

  const spoofedView = new DataView(new ArrayBuffer(12))
  Object.defineProperty(spoofedView, 'length', { value: 3 })
  assert.throws(
    () => mapFieldToInstances([{ uv: [0.25, 0.25], position: spoofedView }], grid, { baseColor: 'r' }),
    TypeError
  )

  const bigInts = new BigInt64Array([1n, 2n, 3n])
  assert.throws(
    () => mapFieldToInstances([{ uv: [0.25, 0.25], position: bigInts }], grid, { baseColor: 'r' }),
    TypeError
  )

  // Cross-realm TypedArrays with throwing own length getters remain accepted.
  const foreignPos = runInNewContext('new Float32Array([1, 2, 3])')
  const foreignUv = runInNewContext('new Float32Array([0.25, 0.25])')
  Object.defineProperty(foreignPos, 'length', { get() { throw new Error('shadow length') } })
  Object.defineProperty(foreignUv, 'length', { get() { throw new Error('shadow length') } })
  const [ok] = mapFieldToInstances([{ position: foreignPos, uv: foreignUv }], grid, { baseColor: 'r' })
  assert.deepEqual([...ok.position], [1, 2, 3])

  // Sparse array rejects before firing slot 0 getter.
  let sparseReads = 0
  const sparsePos = new Array(3)
  Object.defineProperty(sparsePos, 0, {
    enumerable: true,
    configurable: true,
    get() {
      sparseReads += 1
      return 1
    }
  })
  sparsePos[2] = 3
  assert.throws(
    () => mapFieldToInstances([{ uv: [0.25, 0.25], position: sparsePos }], grid, { baseColor: 'r' }),
    TypeError
  )
  assert.equal(sparseReads, 0)

  // Mutating slot 0 deleting slot 1 must not leak prototype[1].
  const mutatingPos = [1, 2, 3]
  Object.setPrototypeOf(mutatingPos, Object.assign(Object.create(Array.prototype), { 1: 2 }))
  Object.defineProperty(mutatingPos, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete mutatingPos[1]
      return 1
    }
  })
  assert.throws(
    () => mapFieldToInstances([{ uv: [0.25, 0.25], position: mutatingPos }], grid, { baseColor: 'r' }),
    TypeError
  )
})

test('instance-sample guards planar bounds and baseColor arrays against sparse/TOCTOU leaks', () => {
  // Planar bounds slot 0 deleting slot 1 must not leak Array.prototype[1].
  const bounds = [[0, 0], [1, 1]]
  Object.setPrototypeOf(bounds, Object.assign(Object.create(Array.prototype), { 1: [1, 1] }))
  Object.defineProperty(bounds, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete bounds[1]
      return [0, 0]
    }
  })
  assert.throws(
    () => mapFieldToInstances([{ position: [0.5, 0.5, 0] }], grid, { projection: 'xy', bounds, baseColor: 'r' }),
    TypeError
  )

  // bounds[0][0] deleting bounds[1] must also fail without leaking prototype[1].
  const innerLo = [0, 0]
  const nestedBounds = [innerLo, [1, 1]]
  Object.setPrototypeOf(nestedBounds, Object.assign(Object.create(Array.prototype), { 1: [1, 1] }))
  Object.defineProperty(innerLo, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete nestedBounds[1]
      return 0
    }
  })
  assert.throws(
    () => mapFieldToInstances([{ position: [0.5, 0.5, 0] }], grid, { projection: 'xy', bounds: nestedBounds, baseColor: 'r' }),
    TypeError
  )

  // Sparse baseColor array rejects before firing slot 0 getter.
  let colorReads = 0
  const sparseColor = new Array(3)
  Object.defineProperty(sparseColor, 0, {
    enumerable: true,
    configurable: true,
    get() {
      colorReads += 1
      return 'r'
    }
  })
  sparseColor[2] = 'b'
  assert.throws(
    () => mapFieldToInstances([{ uv: [0.25, 0.25], position: [1, 2, 3] }], grid, { baseColor: sparseColor }),
    RangeError
  )
  assert.equal(colorReads, 0)
})

test('mapFieldToInstances detects field buffer detachment, RAB shrink, and NaN writes mid-batch', () => {
  for (const filter of ['nearest', 'bilinear']) {
    const data = new Float32Array([0, 2, 4, 6])
    const field = { width: 2, height: 2, channels: 1, data }
    const detaching = {
      position: [1, 2, 3],
      get uv() {
        structuredClone(data.buffer, { transfer: [data.buffer] })
        return [0.25, 0.25]
      }
    }
    assert.throws(
      () => mapFieldToInstances([detaching], field, { filter, baseColor: 'r' }),
      TypeError
    )
  }

  for (const filter of ['nearest', 'bilinear']) {
    const rab = new ArrayBuffer(16, { maxByteLength: 16 })
    const data = new Float32Array(rab)
    data.set([0, 2, 4, 6])
    const field = { width: 2, height: 2, channels: 1, data }
    const shrinking = {
      position: [1, 2, 3],
      get uv() {
        rab.resize(4)
        return [0.75, 0.75]
      }
    }
    assert.throws(
      () => mapFieldToInstances([shrinking], field, { filter, baseColor: 'r' }),
      TypeError
    )
  }

  const mutableData = new Float32Array([0, 2, 4, 6])
  const mutableField = { width: 2, height: 2, channels: 1, data: mutableData }
  const poisoning = {
    position: [1, 2, 3],
    get uv() {
      mutableData[0] = NaN
      return [0.25, 0.25]
    }
  }
  assert.throws(
    () => mapFieldToInstances([poisoning], mutableField, { filter: 'nearest', baseColor: 'r' }),
    RangeError
  )
})

test('createWeightedScatter prevents re-entrant rebuild budget bypass and restores budget on rollback', () => {
  const fieldA = { width: 2, height: 1, channels: 1, data: new Float32Array([0, 1]) }
  const fieldB = { width: 2, height: 1, channels: 1, data: new Float32Array([1, 0]) }

  // With maxRebuilds: 1, a re-entrant scatter call inside an option getter must fail immediately
  // and must never drive the remaining rebuild count negative.
  const single = createWeightedScatter({ maxRebuilds: 1 })
  let innerError = null
  const outerRows = single({
    source: fieldA,
    get albedo() {
      try {
        single({ source: fieldB })
      } catch (err) {
        innerError = err
      }
      return undefined
    }
  })
  assert.equal(outerRows.length, 1)
  assert.equal(outerRows[0].cell, 1)
  assert.ok(innerError instanceof RangeError)
  assert.throws(() => single({ source: fieldB }), RangeError)

  // If a re-entrant error propagates out of the outer call, the reserved budget rolls back atomically.
  const rollback = createWeightedScatter({ maxRebuilds: 1 })
  assert.throws(() => rollback({
    source: fieldA,
    get albedo() {
      rollback({ source: fieldB })
      return undefined
    }
  }), RangeError)
  assert.equal(rollback({ source: fieldB })[0].cell, 0)
  assert.throws(() => rollback({ source: fieldA }), RangeError)

  // With maxRebuilds: 2, one outer + one inner rebuild consume both slots and reject a third.
  const dual = createWeightedScatter({ maxRebuilds: 2 })
  let innerRows = null
  const outerDual = dual({
    source: fieldA,
    get albedo() {
      innerRows = dual({ source: fieldB })
      return undefined
    }
  })
  assert.equal(outerDual[0].cell, 1)
  assert.equal(innerRows[0].cell, 0)
  assert.throws(() => dual({ source: fieldA }), RangeError)
})

test('scatter-weighted ignores shadowed diagnostics.push, Array subclass setters, and sparse vector getters', () => {
  const shadowed = []
  Object.defineProperty(shadowed, 'push', {
    value() { throw new Error('shadowed push') }
  })
  assert.deepEqual(scatterWeighted({ diagnostics: shadowed }), [])
  assert.equal(shadowed.length, 1)
  assert.equal(shadowed[0].code, 'missing-source')

  class GuardedDiagnostics extends Array {}
  let setterCalled = false
  Object.defineProperty(GuardedDiagnostics.prototype, 0, {
    configurable: true,
    set() { setterCalled = true },
    get() { return undefined }
  })
  const subclassDiag = new GuardedDiagnostics()
  assert.deepEqual(scatterWeighted({ source: null, diagnostics: subclassDiag }), [])
  assert.equal(setterCalled, false)
  assert.equal(subclassDiag.length, 1)
  assert.equal(subclassDiag[0].code, 'no-source')

  // Sparse extent rejects before firing slot 0 getter.
  let extentReads = 0
  const sparseExtent = new Array(3)
  Object.defineProperty(sparseExtent, 0, {
    enumerable: true,
    configurable: true,
    get() {
      extentReads += 1
      return 1
    }
  })
  sparseExtent[2] = 1
  const src = { width: 1, height: 1, channels: 1, data: new Float32Array([1]) }
  assert.throws(() => scatterWeighted({ source: src, extent: sparseExtent }), TypeError)
  assert.equal(extentReads, 0)
})

test('scatter-weighted and instance-sample define output fields without invoking Object.prototype setters', () => {
  const traps = ['baseColor', 'opacity', 'cell', 'uv']
  let trapHits = 0
  try {
    for (const key of traps) {
      Object.defineProperty(Object.prototype, key, {
        configurable: true,
        set() { trapHits += 1 },
        get() { return undefined }
      })
    }
    const src = { width: 1, height: 1, channels: 1, data: new Float32Array([1]) }
    const rows = scatterWeighted({ source: src, albedo: src })
    assert.equal(rows.length, 1)
    assert.equal(Object.hasOwn(rows[0], 'cell'), true)
    assert.equal(Object.hasOwn(rows[0], 'uv'), true)
    assert.equal(Object.hasOwn(rows[0], 'baseColor'), true)

    const mapped = mapFieldToInstances(
      [{ position: [1, 2, 3], uv: [0.25, 0.25] }],
      grid,
      { baseColor: 'r', opacity: { channel: 'a' } }
    )
    assert.equal(Object.hasOwn(mapped[0], 'baseColor'), true)
    assert.equal(Object.hasOwn(mapped[0], 'opacity'), true)
    assert.equal(trapHits, 0)
  } finally {
    for (const key of traps) {
      delete Object.prototype[key]
    }
  }
})
