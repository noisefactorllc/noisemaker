import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computeClampedTileLayout } from '../src/runtime/tiling.js'

test('tile limit includes partial edge tiles and allows exactly 65536', () => {
    assert.equal(computeClampedTileLayout(512, 512, 2, 2).length, 65536)
    assert.throws(() => computeClampedTileLayout(513, 512, 2, 2), RangeError)
})

test('unsafe tile counts fail before materializing the grid', () => {
    assert.throws(() => computeClampedTileLayout(1e9, 1e9, 1, 1), RangeError)
})

test('ordinary tiles retain row-major order and exact rectangles', () => {
    const tiles = computeClampedTileLayout(1024, 1024, 256, 256)
    assert.equal(tiles.length, 16)
    for (const [i, tile] of tiles.entries()) {
        const x = (i % 4) * 256
        const y = Math.floor(i / 4) * 256
        assert.deepEqual(tile, {
            regionX: x, regionY: y, regionWidth: 256, regionHeight: 256,
            offsetX: x, offsetY: y, renderWidth: 256, renderHeight: 256,
            cropX: 0, cropY: 0
        })
    }
})
