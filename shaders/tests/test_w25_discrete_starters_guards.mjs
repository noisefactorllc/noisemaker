import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    auditEffectDiscreteInts,
    parseDiscreteIntArgs,
} from '../../scripts/check-w25-discrete-ints.mjs'
import {
    isStatefulStarter,
    parseStarterArgs,
} from '../../scripts/check-w25-starters.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('check-w25-discrete-ints and check-w25-starters import safely under node -e without process.argv[1]', () => {
    for (const rel of ['scripts/check-w25-discrete-ints.mjs', 'scripts/check-w25-starters.mjs']) {
        const res = spawnSync(process.execPath, ['-e', `await import('./${rel}')`], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
        })
        assert.equal(res.status, 0, `${rel} failed import without argv[1]: ${res.stderr}`)
    }
})

test('check-w25-discrete-ints validates --fixture values and guards prototype required params', () => {
    assert.throws(() => parseDiscreteIntArgs(['--fixture']), /--fixture requires a path/)
    assert.throws(() => parseDiscreteIntArgs(['--fixture', '--other']), /--fixture requires a path/)
    assert.throws(() => parseDiscreteIntArgs(['--unknown']), /Unknown argument/)
    assert.deepEqual(parseDiscreteIntArgs(['--fixture', 'a.json']), { fixture: 'a.json' })

    const audit = auditEffectDiscreteInts('synth/test', { globals: {} }, { requiredIntParams: ['toString'] })
    assert.equal(audit.violations.length, 1)
    assert.match(audit.violations[0].reason, /missing from globals/)
})

test('check-w25-starters handles keyed pass objects in isStatefulStarter and validates CLI args', () => {
    assert.equal(isStatefulStarter(null), false)
    assert.equal(isStatefulStarter({ passes: { sim: { outputs: { out: 'global_state' } } } }), true)
    assert.equal(isStatefulStarter({ passes: { main: { outputs: { out: 'outputTex' } } } }), false)

    assert.deepEqual(parseStarterArgs(['--write-expected', '--skip-git-check']), {
        writeExpected: true,
        skipGitCheck: true,
    })
    assert.throws(() => parseStarterArgs(['--bogus']), /Unknown argument/)
})
