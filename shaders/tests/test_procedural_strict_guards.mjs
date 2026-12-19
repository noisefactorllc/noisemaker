import assert from 'node:assert/strict'
import test from 'node:test'
import { marchingCubes } from '../src/geometry/procedural.js'

test('marchingCubes rejects BigInt typed arrays with descriptive TypeError instead of crashing in gradient math', () => {
  const bi64 = new BigInt64Array([0n, 2n, 2n, 2n, 2n, 2n, 2n, 2n])
  const bu64 = new BigUint64Array([0n, 2n, 2n, 2n, 2n, 2n, 2n, 2n])

  for (const field of [bi64, bu64]) {
    assert.throws(
      () => marchingCubes(field, 2, 2, 2, 1),
      (err) => err instanceof TypeError && /marchingCubes field/.test(err.message)
    )
  }
})

test('marchingCubes rejects non-numeric array/array-like scalar field entries cleanly', () => {
  const badSamples = [
    Symbol('s'),
    Object.create(null),
    { valueOf() { throw new Error('boom') } },
    1n,
    '-1',
    undefined,
    null,
  ]

  for (const bad of badSamples) {
    const arr = [bad, 1, 1, 1, 1, 1, 1, 1]
    assert.throws(
      () => marchingCubes(arr, 2, 2, 2, 0),
      (err) => err instanceof TypeError && /marchingCubes field\[0\]/.test(err.message)
    )
  }

  // Sparse / fake array-like with missing indices must also be rejected upfront.
  assert.throws(
    () => marchingCubes({ length: 8 }, 2, 2, 2, 0),
    (err) => err instanceof TypeError && /marchingCubes field\[0\]/.test(err.message)
  )

  // Valid numeric JS arrays and typed arrays (including NaN/Infinity per existing contract) still work.
  const geo = marchingCubes([-1, 1, 1, 1, 1, 1, 1, 1], 2, 2, 2, 0)
  assert.ok(geo.vertexCount > 0)
})
