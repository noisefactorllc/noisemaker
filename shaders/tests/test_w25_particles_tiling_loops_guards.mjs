import assert from 'node:assert/strict'
import test from 'node:test'

import {
    checkCatalogParticles,
    parseParticleArgs,
} from '../../scripts/check-w25-particles.mjs'
import {
    checkCatalogTilingDeclarations,
    checkCatalogTilingRender,
    parseTilingArgs,
} from '../../scripts/check-w25-tiling.mjs'
import { parseLoopCheckArgs } from '../../scripts/check-w25-loops.mjs'

test('check-w25-particles requires array CLI args and non-empty string repoRoot', async () => {
    assert.throws(() => parseParticleArgs('--fixture'), TypeError)
    assert.throws(() => parseParticleArgs(null), TypeError)
    assert.throws(() => parseParticleArgs(123), TypeError)
    assert.throws(() => parseParticleArgs([123]), TypeError)

    await assert.rejects(() => checkCatalogParticles(''), TypeError)
    await assert.rejects(() => checkCatalogParticles('   '), TypeError)
    await assert.rejects(() => checkCatalogParticles(null), TypeError)
})

test('check-w25-tiling requires array CLI args, valid repoRoot, and validated render options', async () => {
    assert.throws(() => parseTilingArgs('--static-only'), TypeError)
    assert.throws(() => parseTilingArgs(null), TypeError)
    assert.throws(() => parseTilingArgs(123), TypeError)
    assert.throws(() => parseTilingArgs([123]), TypeError)

    await assert.rejects(() => checkCatalogTilingDeclarations(''), TypeError)
    await assert.rejects(() => checkCatalogTilingDeclarations(null), TypeError)

    await assert.rejects(() => checkCatalogTilingRender(''), TypeError)
    await assert.rejects(() => checkCatalogTilingRender('/example/repo', []), TypeError)
    await assert.rejects(() => checkCatalogTilingRender('/example/repo', { effects: 'synth/noise' }), TypeError)
})

test('check-w25-loops rejects single-dash/blank --effect/--dsl values and unsafe integer --frames/--warmup-steps', () => {
    assert.throws(() => parseLoopCheckArgs(['--effect', '-x']), /--effect requires a value/)
    assert.throws(() => parseLoopCheckArgs(['--effect', '   ']), /--effect requires a value/)
    assert.throws(() => parseLoopCheckArgs(['--dsl', '   ']), /--dsl requires a value/)
    assert.throws(() => parseLoopCheckArgs(['--frames', '99999999999999999999']), /Invalid --frames/)
    assert.throws(() => parseLoopCheckArgs(['--warmup-steps', '99999999999999999999']), /Invalid --warmup-steps/)
    assert.throws(() => parseLoopCheckArgs(['--warmup-steps', '-1']), /Invalid --warmup-steps/)
})
