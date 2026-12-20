import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseIntegerMathArgs } from '../../scripts/check-w25-integer-math.mjs'
import { parseLoopCheckArgs } from '../../scripts/check-w25-loops.mjs'
import { parseNoiseRangeArgs } from '../../scripts/check-w25-noise-range.mjs'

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
})
