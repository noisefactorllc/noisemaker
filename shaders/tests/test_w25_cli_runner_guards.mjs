import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as intMathMod from '../../scripts/check-w25-integer-math.mjs'

const { parseIntegerMathArgs, scanCatalogFloatHashes } = intMathMod
import * as loopMod from '../../scripts/check-w25-loops.mjs'
import * as noiseRangeMod from '../../scripts/check-w25-noise-range.mjs'
const { parseLoopCheckArgs } = loopMod
const { parseNoiseRangeArgs } = noiseRangeMod

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('check-w25-loops and check-w25-noise-range import cleanly without executing main', () => {
    for (const rel of [
        'scripts/check-w25-loops.mjs',
        'scripts/check-w25-noise-range.mjs',
    ]) {
        const res = spawnSync(process.execPath, ['-e', `await import('./${rel}')`], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            timeout: 5000,
        })
        assert.equal(res.status, 0, `${rel} failed clean import: ${res.stderr}`)
    }
})

test('parseLoopCheckArgs validates flags, backend, level, frames, and warmup-steps', () => {
    assert.deepEqual(
        parseLoopCheckArgs(['--effect', 'synth/noise', '--backend', 'webgl2', '--level', 'exact', '--frames', '120', '--warmup-steps', '0']),
        {
            writeExpected: false,
            scanOnly: false,
            effectId: 'synth/noise',
            backend: 'webgl2',
            frames: 120,
            warmupSteps: 0,
            levelOverride: 'exact',
            dsl: null,
        }
    )
    assert.throws(() => parseLoopCheckArgs(['--effect']), /--effect requires a value/)
    assert.throws(() => parseLoopCheckArgs(['--effect', '--scan']), /--effect requires a value/)
    assert.throws(() => parseLoopCheckArgs(['--backend', 'vulkan']), /Invalid --backend/)
    assert.throws(() => parseLoopCheckArgs(['--level', 'approx']), /Invalid --level/)
    assert.throws(() => parseLoopCheckArgs(['--frames', '0']), /Invalid --frames/)
    assert.throws(() => parseLoopCheckArgs(['--frames', 'abc']), /Invalid --frames/)
    assert.throws(() => parseLoopCheckArgs(['--warmup-steps', '-1']), /Invalid --warmup-steps/)
    assert.throws(() => parseLoopCheckArgs(['--bogus']), /Unknown argument/)

    // Non-string flag values must reject with TypeError consistently with non-string flags.
    assert.throws(() => parseLoopCheckArgs(['--effect', 123]), TypeError)
    assert.throws(() => parseLoopCheckArgs(['--backend', null]), TypeError)
    assert.throws(() => parseLoopCheckArgs(['--frames', 60]), TypeError)

    // Mutually exclusive mode flags and effect-only options must fail closed instead of being silently ignored.
    assert.throws(() => parseLoopCheckArgs(['--scan', '--write-expected']), /cannot be combined/)
    assert.throws(() => parseLoopCheckArgs(['--scan', '--effect', 'synth/noise']), /cannot be combined/)
    assert.throws(() => parseLoopCheckArgs(['--write-expected', '--effect', 'synth/noise']), /cannot be combined/)
    assert.throws(() => parseLoopCheckArgs(['--level', 'exact']), /--level requires --effect/)
    assert.throws(() => parseLoopCheckArgs(['--dsl', 'search synth\nsolid().write(o0)\nrender(o0)']), /--dsl requires --effect/)
})

test('parseNoiseRangeArgs and parseIntegerMathArgs validate CLI flags strictly', () => {
    assert.deepEqual(
        parseNoiseRangeArgs(['--all', '--backend', 'webgpu', '--skip-git-check']),
        { backend: 'webgpu', single: null, all: true, recordTolerances: false, skipGitCheck: true }
    )
    assert.throws(() => parseNoiseRangeArgs(['--effect', '--all']), /--effect requires a value/)
    assert.throws(() => parseNoiseRangeArgs(['--backend', 'invalid']), /Invalid --backend/)
    assert.throws(() => parseNoiseRangeArgs(['--unknown']), /Unknown argument/)

    assert.deepEqual(parseIntegerMathArgs(['--write-expected']), { writeExpected: true })
    assert.throws(() => parseIntegerMathArgs(['--unknown']), /Unknown argument/)
    assert.throws(() => parseIntegerMathArgs(['--unknown\0flag']), /without NUL bytes|NUL/i)
})

test('check-w25-integer-math rejects missing or file-backed shaders/effects directories and guards isDirectEntry argv1', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-intmath-effects-dir-'))
    try {
        const emptyRepo = path.join(tmp, 'empty-repo')
        fs.mkdirSync(emptyRepo, { recursive: true })
        await assert.rejects(
            () => scanCatalogFloatHashes(emptyRepo),
            /requires an existing shaders\/effects directory/,
        )

        const fileEffectsRepo = path.join(tmp, 'file-effects-repo')
        fs.mkdirSync(path.join(fileEffectsRepo, 'shaders'), { recursive: true })
        fs.writeFileSync(path.join(fileEffectsRepo, 'shaders', 'effects'), 'not a dir\n')
        await assert.rejects(
            () => scanCatalogFloatHashes(fileEffectsRepo),
            /requires an existing shaders\/effects directory/,
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    assert.equal(typeof intMathMod.isDirectEntry, 'function')
    assert.equal(intMathMod.isDirectEntry(path.join(REPO_ROOT, 'scripts', 'check-w25-integer-math.mjs')), true)
    assert.equal(intMathMod.isDirectEntry(path.join(REPO_ROOT, 'scripts', 'check-w25-loops.mjs')), false)
    assert.equal(intMathMod.isDirectEntry(''), false)
    assert.equal(intMathMod.isDirectEntry(null), false)
    assert.equal(intMathMod.isDirectEntry({}), false)
    assert.equal(intMathMod.isDirectEntry(123), false)
    assert.equal(intMathMod.isDirectEntry(`${path.join(REPO_ROOT, 'scripts', 'check-w25-integer-math.mjs')}\0`), false)
})

test('check-w25-noise-range validates waveFile/targets upfront and guards isDirectEntry argv1', () => {
    assert.equal(typeof noiseRangeMod.resolveNoiseRangeTargets, 'function')
    assert.throws(() => noiseRangeMod.resolveNoiseRangeTargets(null, { recordTolerances: true }), /must exist and contain a JSON object/)
    assert.throws(() => noiseRangeMod.resolveNoiseRangeTargets([], { recordTolerances: true }), /must exist and contain a JSON object/)
    assert.throws(() => noiseRangeMod.resolveNoiseRangeTargets({ scopeSets: null }), /scopeSets\.noiseRange/)
    assert.throws(() => noiseRangeMod.resolveNoiseRangeTargets({ scopeSets: { noiseRange: 'synth/noise' } }), /scopeSets\.noiseRange/)
    assert.throws(() => noiseRangeMod.resolveNoiseRangeTargets({ scopeSets: { noiseRange: [''] } }), /scopeSets\.noiseRange/)
    assert.throws(() => noiseRangeMod.resolveNoiseRangeTargets({ scopeSets: { noiseRange: ['synth/noise\0bad'] } }), /scopeSets\.noiseRange/)
    const sparseTargets = new Array(1)
    assert.throws(() => noiseRangeMod.resolveNoiseRangeTargets({ scopeSets: { noiseRange: sparseTargets } }), /scopeSets\.noiseRange/)
    assert.deepEqual(
        noiseRangeMod.resolveNoiseRangeTargets({ scopeSets: { noiseRange: ['synth/noise'] } }, { recordTolerances: true }),
        ['synth/noise'],
    )

    assert.equal(typeof noiseRangeMod.isDirectEntry, 'function')
    assert.equal(noiseRangeMod.isDirectEntry(path.join(REPO_ROOT, 'scripts', 'check-w25-noise-range.mjs')), true)
    assert.equal(noiseRangeMod.isDirectEntry(path.join(REPO_ROOT, 'scripts', 'check-w25-loops.mjs')), false)
    assert.equal(noiseRangeMod.isDirectEntry(''), false)
    assert.equal(noiseRangeMod.isDirectEntry(null), false)
    assert.equal(noiseRangeMod.isDirectEntry(123), false)
    assert.equal(noiseRangeMod.isDirectEntry('/tmp/noise-range\0.mjs'), false)
})

test('check-w25-loops validates writable waveFile upfront and guards isDirectEntry argv1', () => {
    assert.equal(typeof loopMod.assertWritableWaveFile, 'function')
    assert.throws(() => loopMod.assertWritableWaveFile(null), /must exist and contain a JSON object/)
    assert.throws(() => loopMod.assertWritableWaveFile([]), /must exist and contain a JSON object/)
    assert.throws(() => loopMod.assertWritableWaveFile('bad'), /must exist and contain a JSON object/)
    assert.deepEqual(loopMod.assertWritableWaveFile({ expectedFailures: {} }), { expectedFailures: {} })

    assert.equal(typeof loopMod.isDirectEntry, 'function')
    assert.equal(loopMod.isDirectEntry(path.join(REPO_ROOT, 'scripts', 'check-w25-loops.mjs')), true)
    assert.equal(loopMod.isDirectEntry(path.join(REPO_ROOT, 'scripts', 'check-w25-noise-range.mjs')), false)
    assert.equal(loopMod.isDirectEntry(''), false)
    assert.equal(loopMod.isDirectEntry(null), false)
    assert.equal(loopMod.isDirectEntry(123), false)
    assert.equal(loopMod.isDirectEntry('/tmp/loops\0.mjs'), false)
})
