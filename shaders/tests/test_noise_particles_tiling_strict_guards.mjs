import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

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

test('check-w25-tiling.mjs wires repoRoot effectsRoot and releases acquired server when browser launch fails', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-tiling-guards-'))
    const effectsDir = path.join(tmpRoot, 'shaders', 'effects')
    const harnessDir = path.join(tmpRoot, 'vendor', 'shade-mcp', 'harness')
    const eventsPath = path.join(harnessDir, 'events.log')
    const prevGpu = process.env.NOISEMAKER_TEST_GPU
    const prevProjectRoot = process.env.SHADE_PROJECT_ROOT
    const prevEffectsDir = process.env.SHADE_EFFECTS_DIR
    try {
        await assert.rejects(() => checkCatalogTilingDeclarations(tmpRoot), { code: 'ENOENT' })

        fs.mkdirSync(effectsDir, { recursive: true })
        const emptyReport = await checkCatalogTilingDeclarations(tmpRoot)
        assert.deepEqual(emptyReport.checkedEffects, [])
        assert.deepEqual(emptyReport.failingDeclarations, [])
        assert.deepEqual(emptyReport.declarationFailures, {})
        assert.deepEqual(emptyReport.summary, { exact: [], overlap: [], none: [] })

        fs.mkdirSync(harnessDir, { recursive: true })
        fs.writeFileSync(
            path.join(harnessDir, 'index.js'),
            [
                "import fs from 'node:fs'",
                "import path from 'node:path'",
                "import { fileURLToPath } from 'node:url'",
                "const logFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'events.log')",
                'export async function acquireServer() {',
                "    fs.appendFileSync(logFile, 'acquire\\n')",
                "    return 'http://127.0.0.1:0'",
                '}',
                'export async function releaseServer() {',
                "    fs.appendFileSync(logFile, 'release\\n')",
                '}',
                '',
            ].join('\n'),
        )

        process.env.NOISEMAKER_TEST_GPU = 'invalid-cleanup-check'
        await assert.rejects(
            () => checkCatalogTilingRender(tmpRoot),
            /NOISEMAKER_TEST_GPU must be nvidia or unset/,
        )
        assert.equal(fs.readFileSync(eventsPath, 'utf8'), 'acquire\nrelease\n')
    } finally {
        if (prevGpu === undefined) delete process.env.NOISEMAKER_TEST_GPU
        else process.env.NOISEMAKER_TEST_GPU = prevGpu
        if (prevProjectRoot === undefined) delete process.env.SHADE_PROJECT_ROOT
        else process.env.SHADE_PROJECT_ROOT = prevProjectRoot
        if (prevEffectsDir === undefined) delete process.env.SHADE_EFFECTS_DIR
        else process.env.SHADE_EFFECTS_DIR = prevEffectsDir
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})
