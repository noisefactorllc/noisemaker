import test from 'node:test'
import assert from 'node:assert/strict'

import {
    caseVariants,
    isolatedGitEnv,
    parseArgs,
    perfBudget,
    pinPath,
    providerPinPath,
    readPackageDir,
} from '../../scripts/audit-portable-migration.mjs'

test('audit-portable-migration.mjs validates perfBudget, pinPath, providerPinPath, caseVariants, readPackageDir, isolatedGitEnv, and duplicate CLI flags', () => {
    assert.throws(() => perfBudget([]), RangeError)
    assert.throws(() => perfBudget([NaN]), RangeError)
    assert.throws(() => perfBudget([-1]), RangeError)
    assert.throws(() => perfBudget('bad'), TypeError)

    assert.throws(() => pinPath('/tmp/repo\0bad', 'synth/noise'), /without NUL bytes/i)
    assert.throws(() => pinPath('/tmp/repo', '../escape'), /Invalid effect ID/i)
    assert.throws(() => providerPinPath('/tmp/repo\0bad', 'synth/noise'), /without NUL bytes/i)
    assert.throws(() => providerPinPath('/tmp/repo', '../escape'), /Invalid effect ID/i)

    assert.throws(() => caseVariants('synth/noise', null), TypeError)
    assert.throws(() => caseVariants('synth/noise', []), TypeError)
    assert.throws(() => readPackageDir('/tmp/pkg\0bad'), /without NUL bytes/i)
    assert.throws(() => isolatedGitEnv('/tmp/home\0bad'), /without NUL bytes/i)

    assert.throws(() => parseArgs(['--check', '--check']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--record', '--record', '--reference', '1.5.0']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--pins', '--pins', '--check']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--perf', '--perf', '--check']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--pins', '--check', '--providers', '--providers']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--record', '--consumers', '--consumers']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--record', '--reference', '1.5.0', '--replace-baseline', '--replace-baseline']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--perf', '--record', '--replace-budgets', '--replace-budgets']), /duplicate|once/i)
})
