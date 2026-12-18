import test from 'node:test'
import assert from 'node:assert/strict'

import * as tiling from '../../scripts/check-w25-tiling.mjs'
import { parseDiscreteIntArgs } from '../../scripts/check-w25-discrete-ints.mjs'
import { parseLoopCheckArgs } from '../../scripts/check-w25-loops.mjs'
import { parseNoiseRangeArgs } from '../../scripts/check-w25-noise-range.mjs'

test('check-w25-tiling.mjs rejects NaN pixels in comparePixels and malformed --effects entries', () => {
    assert.equal(typeof tiling.comparePixels, 'function')
    assert.throws(() => tiling.comparePixels(null, [0, 0, 0, 255]), TypeError)
    assert.throws(() => tiling.comparePixels([NaN, 0, 0, 255], [0, 0, 0, 255]), RangeError)
    assert.throws(() => tiling.comparePixels([0, 0, 0, 255], [Infinity, 0, 0, 255]), RangeError)
    assert.throws(() => tiling.parseTilingArgs(['--effects', 'synth/noise\0bad']), /without NUL bytes|NUL/i)
    assert.throws(() => tiling.parseTilingArgs(['--effects', 'synth/noise,,synth/solid']), /empty/i)
    assert.throws(() => tiling.parseTilingArgs(['--effects', 'synth/noise,--bad']), /flag prefix|must not start with/i)
})

test('check-w25-discrete-ints.mjs, check-w25-loops.mjs, and check-w25-noise-range.mjs reject NUL-byte CLI values', () => {
    assert.throws(() => parseDiscreteIntArgs(['--fixture', '/tmp/def\0.json']), /without NUL bytes|NUL/i)
    assert.throws(() => parseLoopCheckArgs(['--effect', 'synth/noise\0bad']), /without NUL bytes|NUL/i)
    assert.throws(() => parseLoopCheckArgs(['--dsl', 'search synth\0']), /without NUL bytes|NUL/i)
    assert.throws(() => parseNoiseRangeArgs(['--effect', 'synth/noise\0bad']), /without NUL bytes|NUL/i)
})
