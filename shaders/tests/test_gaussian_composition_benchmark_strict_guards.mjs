import test from 'node:test'
import assert from 'node:assert/strict'

import { runComposition } from './helpers/gaussian-composition.mjs'
import { measure } from './helpers/gaussian-benchmark.mjs'

test('gaussian-composition runComposition validates backend name, points, and views eagerly', async () => {
    await assert.rejects(() => runComposition('metal', [[]], [{}]), /backend|webgl2|webgpu/i)
    await assert.rejects(() => runComposition('webgl2', [], [{}]), /points|non-empty/i)
    await assert.rejects(() => runComposition('webgl2', [[]], []), /views|non-empty/i)
})

test('gaussian-benchmark measure validates workload spec and backend name eagerly', async () => {
    await assert.rejects(() => measure(null, 'webgl2'), /spec|plain object/i)
    await assert.rejects(() => measure({ count: 0, objects: 1, cameras: 1, grid: 1, sigma: 0.08, occupancy: 'full', source: 'ply' }, 'webgl2'), /count/i)
    await assert.rejects(() => measure({ count: 16, objects: 1, cameras: 1, grid: 1, sigma: 0.08, occupancy: 'full', source: 'bogus' }, 'webgl2'), /source/i)
    await assert.rejects(() => measure({ count: 16, objects: 1, cameras: 1, grid: 1, sigma: 0.08, occupancy: 'full', source: 'ply' }, 'metal'), /backend/i)
})
