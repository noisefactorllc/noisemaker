import assert from 'node:assert/strict'
import test from 'node:test'

import {
    checkCatalogParticles,
    checkPointsEmitDefinition,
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

test('check-w25-particles rejects sparse CLI arrays and ignores Array.prototype entries in passes', () => {
    const restore = []
    const pollute = (key, value) => {
        restore.push([key, Object.getOwnPropertyDescriptor(Array.prototype, key)])
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }

    try {
        pollute(0, '--fixture=/tmp/polluted.json')
        pollute(1, '/tmp/polluted.json')
        const sparseCli = new Array(1)
        assert.throws(() => parseParticleArgs(sparseCli), TypeError)

        const sparseFixtureVal = new Array(2)
        sparseFixtureVal[0] = '--fixture'
        assert.throws(() => parseParticleArgs(sparseFixtureVal), /--fixture requires a path/)

        pollute(0, { program: 'init', inputs: { diffuseTex: 'diffuseTex' } })
        const sparsePasses = new Array(1)
        const problems = checkPointsEmitDefinition({
            globals: {
                heightTex: { type: 'surface', unset: 'chain', colorModeUniform: 'fieldActive', ui: { category: 'input', control: 'surface' } },
                diffuseTex: { type: 'surface', unset: 'chain', colorModeUniform: 'diffuseActive', ui: { category: 'input', control: 'surface' } },
            },
            passes: sparsePasses,
        })
        assert.equal(problems.some((p) => p.includes('missing init pass')), true)
    } finally {
        for (const [key, desc] of restore.reverse()) {
            if (desc) Object.defineProperty(Array.prototype, key, desc)
            else delete Array.prototype[key]
        }
    }
})
