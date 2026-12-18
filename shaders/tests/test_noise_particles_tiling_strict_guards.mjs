import test from 'node:test'
import assert from 'node:assert/strict'

import { parseNoiseRangeArgs } from '../../scripts/check-w25-noise-range.mjs'
import { checkCatalogParticles, parseParticleArgs } from '../../scripts/check-w25-particles.mjs'
import {
    checkCatalogTilingDeclarations,
    checkCatalogTilingRender,
    parseTilingArgs,
} from '../../scripts/check-w25-tiling.mjs'

test('check-w25-noise-range.mjs rejects duplicate flags and conflicting --all + --effect', () => {
    assert.throws(() => parseNoiseRangeArgs(['--all', '--all']), /Duplicate|--all/i)
    assert.throws(() => parseNoiseRangeArgs(['--record-tolerances', '--record-tolerances']), /Duplicate|--record-tolerances/i)
    assert.throws(() => parseNoiseRangeArgs(['--skip-git-check', '--skip-git-check']), /Duplicate|--skip-git-check/i)
    assert.throws(() => parseNoiseRangeArgs(['--effect', 'synth/noise', '--effect', 'synth/solid']), /Duplicate|--effect/i)
    assert.throws(() => parseNoiseRangeArgs(['--backend', 'webgl2', '--backend', 'webgpu']), /Duplicate|--backend/i)
    assert.throws(() => parseNoiseRangeArgs(['--all', '--effect', 'synth/noise']), /cannot be combined|--all|--effect/i)
})

test('check-w25-particles.mjs rejects NUL bytes in --fixture and repoRoot', async () => {
    assert.throws(() => parseParticleArgs(['--fixture', '/tmp/def\0.json']), /NUL|invalid/i)
    assert.throws(() => parseParticleArgs(['--fixture=/tmp/def\0.json']), /NUL|invalid/i)
    await assert.rejects(() => checkCatalogParticles('/tmp/root\0bad'), /without NUL bytes/i)
})

test('check-w25-tiling.mjs rejects duplicate boolean flags, NUL-byte roots, and invalid options.effects entries', async () => {
    assert.throws(() => parseTilingArgs(['--static-only', '--static-only']), /Duplicate|--static-only/i)
    assert.throws(() => parseTilingArgs(['--write-expected', '--write-expected']), /Duplicate|--write-expected/i)
    assert.throws(() => parseTilingArgs(['--skip-git-check', '--skip-git-check']), /Duplicate|--skip-git-check/i)

    await assert.rejects(() => checkCatalogTilingDeclarations('/tmp/root\0bad'), /without NUL bytes/i)
    await assert.rejects(() => checkCatalogTilingRender('/tmp/root\0bad'), /without NUL bytes/i)
    await assert.rejects(() => checkCatalogTilingRender('/tmp', { effects: [123] }), TypeError)
    await assert.rejects(() => checkCatalogTilingRender('/tmp', { effects: [''] }), TypeError)
})
