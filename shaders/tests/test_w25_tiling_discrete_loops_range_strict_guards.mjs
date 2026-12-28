import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'

import * as tiling from '../../scripts/check-w25-tiling.mjs'
import { parseDiscreteIntArgs } from '../../scripts/check-w25-discrete-ints.mjs'
import { parseLoopCheckArgs } from '../../scripts/check-w25-loops.mjs'
import { scanShaderLoopTerms } from '../../scripts/lib/w25-loop-check.mjs'
import { parseNoiseRangeArgs } from '../../scripts/check-w25-noise-range.mjs'

test('tiling only accepts a complete renderable selection', () => {
    const summary = { exact: ['a/z'], overlap: ['a/b'], none: ['a/c'] }
    assert.deepEqual(tiling.selectTilingEffects(summary, null), ['a/b', 'a/z'])
    assert.deepEqual(tiling.selectTilingEffects(summary, ['a/b']), ['a/b'])
    for (const ids of [[], ['a/c'], ['a/b', 'a/missing']]) {
        assert.throws(() => tiling.selectTilingEffects(summary, ids), /tileable/)
    }
})

test('tiling surfaces backend errors even after a successful comparison', () => {
    assert.doesNotThrow(() => tiling.assertTilingPageClean('webgl2', []))
    assert.throws(() => tiling.assertTilingPageClean('webgpu', ['shader error']), /webgpu.*shader error/)
})

test('loop terms retain source lines across nested and line comments', () => {
    for (const ending of ['\n', '\r', '\r\n']) {
        const source = [
            '// /*',
            'let n = floor(time);',
            '/* outer',
            '/* inner */ floor(time);',
            '*/',
            'let x = bitcast<u32>(time);',
        ].join(ending)
        assert.deepEqual(scanShaderLoopTerms(source).map(({ line, rule }) => [line, rule]), [
            [2, 'monotonic-integer-time'],
            [6, 'raw-time-bitcast'],
        ])
    }
})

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

test('check-w25-tiling.mjs rejects malformed effectId segments, non-string --effects values, and non-string isDirectEntry argv1', () => {
    for (const badId of ['blur', '/blur', 'filter/', '   /blur', 'filter/   ', 'a/b/c']) {
        assert.throws(() => tiling.buildTilingCheckDsl(badId, { func: 'blur' }), TypeError)
    }

    assert.throws(() => tiling.parseTilingArgs(['--effects', 123]), TypeError)
    assert.throws(() => tiling.parseTilingArgs(['--effects', null]), TypeError)
    assert.throws(() => tiling.parseTilingArgs(['--effects', {}]), TypeError)
    assert.throws(() => tiling.parseTilingArgs(['--effects']), /--effects requires/)

    assert.equal(typeof tiling.isDirectEntry, 'function')
    const scriptPath = fileURLToPath(new URL('../../scripts/check-w25-tiling.mjs', import.meta.url))
    assert.equal(tiling.isDirectEntry(scriptPath), true)
    assert.equal(tiling.isDirectEntry(fileURLToPath(import.meta.url)), false)
    assert.equal(tiling.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(tiling.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(tiling.isDirectEntry(''), false)
    assert.equal(tiling.isDirectEntry(null), false)
    assert.equal(tiling.isDirectEntry(123), false)
})

test('check-w25-tiling.mjs validates dense string CLI entries upfront before parsing flags', () => {
    assert.throws(() => tiling.parseTilingArgs(['--unknown', 123]), TypeError)
    assert.throws(() => tiling.parseTilingArgs(['--static-only', '--static-only', 123]), TypeError)
    const sparseAfterUnknown = ['--unknown']
    sparseAfterUnknown.length = 2
    assert.throws(() => tiling.parseTilingArgs(sparseAfterUnknown), TypeError)
    const sparseAfterEffects = ['--effects']
    sparseAfterEffects.length = 2
    assert.throws(() => tiling.parseTilingArgs(sparseAfterEffects), TypeError)
})
