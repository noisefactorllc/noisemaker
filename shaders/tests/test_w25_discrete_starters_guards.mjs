import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as discreteIntsMod from '../../scripts/check-w25-discrete-ints.mjs'
const {
    auditEffectDiscreteInts,
    checkW25DiscreteInts,
    parseDiscreteIntArgs,
} = discreteIntsMod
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

test('check-w25-discrete-ints formats Symbol/null-proto/BigInt/throwing spec values and rejects non-object --fixture JSON cleanly', () => {
    const nullProto = Object.create(null)
    const throwingToStr = {
        toString() { throw new Error('boom') },
    }
    const audit = auditEffectDiscreteInts(
        'synth/test',
        {
            globals: {
                badType: { type: Symbol('float') },
                badTypeNull: { type: nullProto },
                badBounds: {
                    type: 'int',
                    default: nullProto,
                    min: Symbol('min'),
                    max: throwingToStr,
                    step: 1n,
                },
            },
        },
        { requiredIntParams: ['badType', 'badTypeNull'] },
    )
    assert.equal(audit.intParams.length, 1)
    assert.ok(audit.violations.some(v => v.param === 'badType' && v.reason.includes('Symbol(float)')))
    assert.ok(audit.violations.some(v => v.param === 'badTypeNull' && v.reason.includes('[object Object]')))
    assert.ok(audit.violations.some(v => v.param === 'badBounds' && v.reason.includes('default [object Object]')))
    assert.ok(audit.violations.some(v => v.param === 'badBounds' && v.reason.includes('min Symbol(min)')))
    assert.ok(audit.violations.some(v => v.param === 'badBounds' && v.reason.includes('max [object Object]')))
    assert.ok(audit.violations.some(v => v.param === 'badBounds' && v.reason.includes('step 1n')))

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discrete-int-fixture-'))
    try {
        const nullFixture = path.join(tmpDir, 'null.json')
        fs.writeFileSync(nullFixture, 'null\n')
        const res = spawnSync(process.execPath, ['scripts/check-w25-discrete-ints.mjs', '--fixture', nullFixture], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
        })
        assert.equal(res.status, 1)
        assert.match(res.stderr, /FAIL:.*JSON object/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('check-w25-discrete-ints rejects NUL-byte identifiers, non-directory repoRoots, and non-regular --fixture paths', async () => {
    assert.throws(() => auditEffectDiscreteInts('synth/test\0bad', { globals: {} }), TypeError)
    assert.throws(() => auditEffectDiscreteInts('synth/test', { globals: {} }, { requiredIntParams: ['rad\0x'] }), TypeError)
    await assert.rejects(
        () => checkW25DiscreteInts(REPO_ROOT, { approvedParams: [{ effectId: 'synth/test\0bad', param: 'x' }] }),
        TypeError,
    )
    await assert.rejects(
        () => checkW25DiscreteInts(REPO_ROOT, { approvedParams: [{ effectId: 'synth/test', param: 'x\0bad' }] }),
        TypeError,
    )

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'discrete-int-dir-guards-'))
    const fileRoot = path.join(tmpRoot, 'not-a-dir')
    const missingRoot = path.join(tmpRoot, 'missing-root')
    try {
        fs.writeFileSync(fileRoot, 'not a directory\n')
        await assert.rejects(
            () => checkW25DiscreteInts(fileRoot),
            /requires an existing repoRoot directory/,
        )
        await assert.rejects(
            () => checkW25DiscreteInts(missingRoot),
            /requires an existing repoRoot directory/,
        )

        const dirFixtureRes = spawnSync(process.execPath, ['scripts/check-w25-discrete-ints.mjs', '--fixture', tmpRoot], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(dirFixtureRes.status, 1)
        assert.match(dirFixtureRes.stderr, /FAIL:.*must be a regular file/)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('check-w25-discrete-ints flags inverted/out-of-range int bounds, non-string --fixture values, and non-string isDirectEntry', () => {
    const inverted = auditEffectDiscreteInts('synth/test', {
        globals: {
            span: { type: 'int', min: 10, max: 2 },
        },
    })
    assert.equal(inverted.violations.length, 1)
    assert.match(inverted.violations[0].reason, /min 10 exceeds max 2/)

    const belowMin = auditEffectDiscreteInts('synth/test', {
        globals: {
            span: { type: 'int', min: 2, max: 10, default: 1 },
        },
    })
    assert.equal(belowMin.violations.length, 1)
    assert.match(belowMin.violations[0].reason, /default 1 is below min 2/)

    const aboveMax = auditEffectDiscreteInts('synth/test', {
        globals: {
            span: { type: 'int', min: 2, max: 10, default: 11 },
        },
    })
    assert.equal(aboveMax.violations.length, 1)
    assert.match(aboveMax.violations[0].reason, /default 11 exceeds max 10/)

    const atBounds = auditEffectDiscreteInts('synth/test', {
        globals: {
            lo: { type: 'int', min: 2, max: 10, default: 2, step: 1 },
            hi: { type: 'int', min: 2, max: 10, default: 10, step: 1 },
        },
    })
    assert.deepEqual(atBounds.violations, [])

    assert.throws(() => parseDiscreteIntArgs(['--fixture', 123]), TypeError)
    assert.throws(() => parseDiscreteIntArgs(['--fixture', null]), TypeError)

    assert.equal(typeof discreteIntsMod.isDirectEntry, 'function')
    assert.equal(discreteIntsMod.isDirectEntry(123), false)
    assert.equal(discreteIntsMod.isDirectEntry({}), false)
    assert.equal(discreteIntsMod.isDirectEntry(Symbol('entry')), false)
    assert.equal(discreteIntsMod.isDirectEntry(''), false)
    assert.equal(discreteIntsMod.isDirectEntry(null), false)
    const scriptPath = path.join(REPO_ROOT, 'scripts/check-w25-discrete-ints.mjs')
    assert.equal(discreteIntsMod.isDirectEntry(scriptPath), true)
    assert.equal(discreteIntsMod.isDirectEntry(fileURLToPath(import.meta.url)), false)
})

test('check-w25-starters validates trailing CLI entries and sparse holes upfront', () => {
    assert.throws(() => parseStarterArgs(['--unknown', 123]), TypeError)
    assert.throws(() => parseStarterArgs(['--write-expected', '--write-expected', 123]), TypeError)
    assert.throws(() => parseStarterArgs(['--skip-git-check', '--skip-git-check', 123]), TypeError)
    const trailingHole = ['--unknown', undefined]
    delete trailingHole[1]
    Object.defineProperty(Array.prototype, 1, { value: '--skip-git-check', configurable: true, writable: true })
    try {
        assert.throws(() => parseStarterArgs(trailingHole), TypeError)
    } finally {
        delete Array.prototype[1]
    }
})
