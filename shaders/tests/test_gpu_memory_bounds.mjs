import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeStagingBufferBytes, computeTextureBytes, GpuMemoryBudget, measurePipelineBytes } from '../src/runtime/gpu-memory-budget.js'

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

test('pipeline dimensions default only when absent and reject invalid supplied extents', () => {
    const textures = new Map()
    const pipeline = { backend: { textures } }
    for (const field of ['width', 'height', 'depth']) {
        for (const value of [0, NaN, -1, 1.5, Infinity, max + 1]) {
            textures.set('tex', { ...pixel, [field]: value })
            assert.throws(() => measurePipelineBytes(pipeline), RangeError, field)
        }
    }
    textures.set('tex', { format: 'r8' })
    const [texture] = measurePipelineBytes(pipeline).textures
    assert.deepEqual([texture.width, texture.height, texture.depth, texture.bytes], [1, 1, 1, 1])
})

test('pipeline accounting rejects invalid formats instead of estimating RGBA8', () => {
    const measure = record => measurePipelineBytes({ backend: { textures: new Map([['tex', record]]) } })
    for (const field of ['format', 'gpuFormat']) {
        for (const value of [NaN, 0, false, '']) {
            assert.throws(() => measure({ [field]: value }), TypeError)
        }
    }
    assert.equal(measure({ gpuFormat: 'r8' }).textures[0].bytes, 1)
    assert.equal(measure({}).textures[0].bytes, 4)
})

test('pipeline accounting distinguishes a zero handle from absent handles', () => {
    for (const [handle, count] of [[0, 1], [null, 2], [undefined, 2]]) {
        const texture = { width: 1, height: 1, format: 'r8', handle }
        const textures = new Map([['target', texture], ['alias', texture]])
        const measured = measurePipelineBytes({ backend: { textures } })
        assert.equal(measured.liveHandles, count)
        assert.equal(measured.totalBytes, count)
    }
})

test('pipeline accounting counts every cube face at every mip level once per handle', () => {
    const cube = { width: 4, height: 4, format: 'rgba16f', cube: true, handle: {} }
    const textures = new Map([['probe', cube], ['alias', cube]])
    const pipeline = { backend: { textures } }
    assert.equal(measurePipelineBytes(pipeline).totalBytes, 6 * 4 * 4 * 8)

    cube.mipmaps = true
    const measured = measurePipelineBytes(pipeline, { rowAlignment: 16 })
    const expected = 6 * (4 * 32 + 2 * 16 + 16)
    assert.equal(measured.liveHandles, 1)
    assert.equal(measured.textures[0].bytes, expected)
    assert.equal(measured.byCategory.target, expected)
    assert.equal(measured.totalBytes, expected)

    textures.set('huge', { ...pixel, width: 2 ** 26, height: 2 ** 26, cube: true })
    assert.throws(() => measurePipelineBytes(pipeline), RangeError)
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
