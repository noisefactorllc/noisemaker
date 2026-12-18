import test from 'node:test'
import assert from 'node:assert/strict'

import {
    discreteIntProblems,
    parseIntegerMathArgs,
    scanCatalogFloatHashes,
} from '../../scripts/check-w25-integer-math.mjs'
import { checkCatalogStarters, parseStarterArgs } from '../../scripts/check-w25-starters.mjs'
import { parseLoopCheckArgs } from '../../scripts/check-w25-loops.mjs'

test('check-w25-integer-math.mjs rejects non-string CLI entries, duplicate flags, and NUL-byte roots', async () => {
    assert.throws(() => parseIntegerMathArgs([123]), TypeError)
    assert.throws(() => parseIntegerMathArgs(['--write-expected', null]), TypeError)
    assert.throws(() => parseIntegerMathArgs(['--write-expected', '--write-expected']), /Duplicate|--write-expected/i)

    await assert.rejects(() => scanCatalogFloatHashes('/tmp/root\0bad'), /without NUL bytes/i)
    await assert.rejects(() => discreteIntProblems('/tmp/root\0bad'), /without NUL bytes/i)
})

test('check-w25-starters.mjs rejects non-string CLI entries, duplicate flags, and NUL-byte roots', async () => {
    assert.throws(() => parseStarterArgs([123]), TypeError)
    assert.throws(() => parseStarterArgs(['--skip-git-check', null]), TypeError)
    assert.throws(() => parseStarterArgs(['--write-expected', '--write-expected']), /Duplicate|--write-expected/i)
    assert.throws(() => parseStarterArgs(['--skip-git-check', '--skip-git-check']), /Duplicate|--skip-git-check/i)

    await assert.rejects(() => checkCatalogStarters('/tmp/root\0bad'), /without NUL bytes/i)
})

test('check-w25-loops.mjs rejects non-string CLI entries and duplicate flags', () => {
    assert.throws(() => parseLoopCheckArgs([123]), TypeError)
    assert.throws(() => parseLoopCheckArgs(['--scan', null]), TypeError)
    assert.throws(() => parseLoopCheckArgs(['--write-expected', '--write-expected']), /Duplicate|--write-expected/i)
    assert.throws(() => parseLoopCheckArgs(['--scan', '--scan']), /Duplicate|--scan/i)
    assert.throws(() => parseLoopCheckArgs(['--effect', 'synth/noise', '--effect', 'synth/solid']), /Duplicate|--effect/i)
    assert.throws(() => parseLoopCheckArgs(['--backend', 'webgl2', '--backend', 'webgpu']), /Duplicate|--backend/i)
    assert.throws(() => parseLoopCheckArgs(['--level', 'noise', '--level', 'exact']), /Duplicate|--level/i)
    assert.throws(() => parseLoopCheckArgs(['--dsl', 'a', '--dsl', 'b']), /Duplicate|--dsl/i)
    assert.throws(() => parseLoopCheckArgs(['--frames', '10', '--frames', '20']), /Duplicate|--frames/i)
    assert.throws(() => parseLoopCheckArgs(['--warmup-steps', '1', '--warmup-steps', '2']), /Duplicate|--warmup-steps/i)
})
