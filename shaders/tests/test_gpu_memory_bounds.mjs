import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeStagingBufferBytes, computeTextureBytes, GpuMemoryBudget } from '../src/runtime/gpu-memory-budget.js'

const max = Number.MAX_SAFE_INTEGER
const pixel = { width: 1, height: 1, format: 'r8' }

test('texture dimensions and row alignment must be positive safe integers', () => {
    for (const field of ['width', 'height', 'depth', 'rowAlignment']) {
        for (const value of [0, -1, 1.5, NaN, Infinity, max + 1]) {
            assert.throws(() => computeTextureBytes({ ...pixel, [field]: value }), RangeError, field)
        }
    }
})

test('texture accounting rejects overflow at each level without allocating a texture', () => {
    const row = { ...pixel, width: max }
    assert.equal(computeTextureBytes(row), max)
    assert.throws(() => computeTextureBytes({ ...row, format: 'rg8' }), RangeError)
    assert.throws(() => computeTextureBytes({ ...row, height: 2 }), RangeError)
    assert.throws(() => computeTextureBytes({ ...row, depth: 2 }), RangeError)
    assert.throws(() => computeStagingBufferBytes({ ...row, backend: 'webgpu' }), RangeError)

    // A one-dimensional chain starting at 2^52 sums to exactly 2^53 - 1.
    const chain = { ...pixel, width: 2 ** 52, mipmaps: true }
    assert.equal(computeTextureBytes(chain), max)
    assert.throws(() => computeTextureBytes({ ...chain, width: chain.width + 1 }), RangeError)
})

test('an overflowing replacement leaves the live allocation and its handle intact', () => {
    const budget = new GpuMemoryBudget()
    const handle = {}
    const record = { id: 'image', category: 'target', bytes: 1, handle }
    budget.reserve(record)
    const replacement = { ...record, bytes: max, handle: null }
    let calls = 0
    const callbacks = { releaseIds: [record.id], allocate() { calls++ } }
    assert.throws(() => budget.transaction([replacement], callbacks), RangeError)
    assert.equal(calls, 0)
    assert.equal(budget.get(record.id).handle, handle)
    assert.equal(budget.liveBytes, 1)
    assert.equal(budget.peakBytes, 1)

    // Staging one byte less fits alongside the old allocation, and reuses the ID.
    budget.transaction([{ ...replacement, bytes: max - 1 }], callbacks)
    assert.equal(calls, 1)
    assert.equal(budget.liveCount, 1)
    assert.equal(budget.liveBytes, max - 1)
    assert.equal(budget.peakBytes, max)
})
