import test from 'node:test'
import assert from 'node:assert/strict'

import { parsePinCliArgs } from '../../shaders/scripts/pin-effect-pixels.mjs'
import { parseCliArgs, pinPath } from '../../shaders/scripts/wide-gamut-corpus.mjs'
import {
    findAllEffects,
    parseGenerateUniformLayoutsArgs,
    processEffect,
} from '../../shaders/scripts/generate_uniform_layouts.js'

test('pin-effect-pixels.mjs rejects duplicate --allow-blank and NUL-byte path flags', () => {
    assert.throws(
        () => parsePinCliArgs(['--case', 'a.json', '--out', 'b.json', '--allow-blank', '--allow-blank']),
        /Duplicate|--allow-blank/i,
    )
    assert.throws(() => parsePinCliArgs(['--case', 'a\0.json', '--out', 'b.json']), /NUL/i)
    assert.throws(() => parsePinCliArgs(['--case', 'a.json', '--out', 'b\0.json']), /NUL/i)
    assert.throws(() => parsePinCliArgs(['--case', 'a.json', '--check', 'b\0.json']), /NUL/i)
    assert.throws(() => parsePinCliArgs(['--case', 'a.json', '--check', 'b.json', '--bundles', '/tmp/d\0']), /NUL/i)
    assert.throws(() => parsePinCliArgs(['--case', 'a.json', '--entries', 'x', '--pins', '/tmp/p\0']), /NUL/i)
})

test('wide-gamut-corpus.mjs rejects duplicate boolean flags and NUL-byte paths', () => {
    assert.throws(() => parseCliArgs(['p3check', '--headed', '--headed']), /Duplicate|--headed/i)
    assert.throws(() => parseCliArgs(['p3check', '--check', '--check']), /Duplicate|--check/i)
    assert.throws(() => parseCliArgs(['cases', '--programs', '/tmp/p\0']), /NUL/i)
    assert.throws(() => parseCliArgs(['frames', '--root', '/tmp/r\0']), /NUL/i)
    assert.throws(() => parseCliArgs(['banding', '--frames', '/tmp/f\0.json']), /NUL/i)
    assert.throws(() => pinPath('shaders/effects/synth/noise/parity-case\0.json'), /without NUL bytes/i)
})

test('generate_uniform_layouts.js rejects blank effect IDs and NUL-byte effectsRoot', () => {
    assert.throws(() => parseGenerateUniformLayoutsArgs(['']), /empty|effect/i)
    assert.throws(() => parseGenerateUniformLayoutsArgs(['   ']), /empty|effect/i)
    assert.throws(() => processEffect('synth/noise', '/tmp/effects\0bad'), /without NUL bytes/i)
    assert.throws(() => findAllEffects('/tmp/effects\0bad'), /without NUL bytes/i)
})
