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

test('fractional overlap rounds up before cropping the last partial tile', () => {
    const tiles = computeClampedTileLayout(9, 7, 4, 3, 1.25)
    assert.equal(tiles.length, 9)
    assert.deepEqual(tiles.at(-1), {
        regionX: 8, regionY: 6, regionWidth: 1, regionHeight: 1,
        offsetX: 6, offsetY: 4, renderWidth: 3, renderHeight: 3,
        cropX: 2, cropY: 2
    })
})

test('overlap wider than the frame keeps each crop aligned to its own region', () => {
    const tiles = computeClampedTileLayout(9, 7, 4, 3, Number.MAX_VALUE)
    assert.equal(tiles.length, 9)
    for (const tile of tiles) {
        assert.deepEqual([tile.offsetX, tile.offsetY, tile.renderWidth, tile.renderHeight], [0, 0, 9, 7])
        assert.deepEqual([tile.cropX, tile.cropY], [tile.regionX, tile.regionY])
    }
})
