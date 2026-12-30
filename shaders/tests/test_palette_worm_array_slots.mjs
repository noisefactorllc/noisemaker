import assert from 'node:assert/strict'
import test from 'node:test'
import { traceWorms } from '../src/cpu/wormTracer.js'
import { PALETTES, samplePalette } from '../src/palettes.js'

function withGuardedSlots(run) {
    const first = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    const second = Object.getOwnPropertyDescriptor(Array.prototype, '1')
    const trap = { configurable: true, set() { throw new Error('inherited slot') } }
    try {
        Object.defineProperty(Array.prototype, '0', trap)
        Object.defineProperty(Array.prototype, '1', trap)
        return run()
    } finally {
        if (first) Object.defineProperty(Array.prototype, '0', first)
        else delete Array.prototype[0]
        if (second) Object.defineProperty(Array.prototype, '1', second)
        else delete Array.prototype[1]
    }
}

test('palette samples retain independent RGB values under inherited setters', () => {
    const name = Object.keys(PALETTES)[0]
    const expected = samplePalette(name, 0.375)
    const actual = withGuardedSlots(() => samplePalette(name, 0.375))
    assert.deepEqual(actual, expected)
    actual[0]++
    assert.deepEqual(samplePalette(name, 0.375), expected)
})

test('guarded worm storage preserves the seeded drawing sequence', async () => {
    function trace(run) {
        let path = ''
        const ctx = {
            beginPath() {},
            moveTo(x, y) { path += `M${x},${y}` },
            lineTo(x, y) { path += `L${x},${y}` },
            stroke() { path += this.strokeStyle }
        }
        const opts = {
            width: 8, height: 8, seed: 12, density: 0.5, duration: 1, stride: 1,
            colorFn: (rng, i) => ({ r: rng.float(), g: i / 4, b: 0.25, a: 1 })
        }
        return run(() => traceWorms(ctx, opts)).then(() => path)
    }
    const expected = await trace(run => run())
    assert.ok(expected.includes('L'))
    assert.equal(await trace(withGuardedSlots), expected)
})
