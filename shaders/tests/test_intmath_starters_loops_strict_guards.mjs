import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    discreteIntProblems,
    parseIntegerMathArgs,
    scanCatalogFloatHashes,
} from '../../scripts/check-w25-integer-math.mjs'
import * as startersMod from '../../scripts/check-w25-starters.mjs'

const { checkCatalogStarters, parseStarterArgs } = startersMod
import { parseLoopCheckArgs } from '../../scripts/check-w25-loops.mjs'

test('check-w25-integer-math.mjs rejects non-string CLI entries, duplicate flags, and NUL-byte roots', async () => {
    assert.throws(() => parseIntegerMathArgs([123]), TypeError)
    assert.throws(() => parseIntegerMathArgs(['--write-expected', null]), TypeError)
    assert.throws(() => parseIntegerMathArgs(['--write-expected', '--write-expected']), /Duplicate|--write-expected/i)

    await assert.rejects(() => scanCatalogFloatHashes('/tmp/root\0bad'), /without NUL bytes/i)
    await assert.rejects(() => discreteIntProblems('/tmp/root\0bad'), /without NUL bytes/i)

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-intmath-dir-guards-'))
    const fileRoot = path.join(tmpRoot, 'not-a-dir')
    const missingRoot = path.join(tmpRoot, 'missing-root')
    try {
        fs.writeFileSync(fileRoot, 'not a directory\n')
        await assert.rejects(() => scanCatalogFloatHashes(fileRoot), /requires an existing repoRoot directory/)
        await assert.rejects(() => scanCatalogFloatHashes(missingRoot), /requires an existing repoRoot directory/)
        await assert.rejects(() => discreteIntProblems(fileRoot), /requires an existing repoRoot directory/)
        await assert.rejects(() => discreteIntProblems(missingRoot), /requires an existing repoRoot directory/)

        // Explicit non-object options must still fail with TypeError before directory checks
        await assert.rejects(() => discreteIntProblems(missingRoot, []), TypeError)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('check-w25-starters.mjs rejects non-string CLI entries, duplicate flags, and NUL-byte roots', async () => {
    assert.throws(() => parseStarterArgs([123]), TypeError)
    assert.throws(() => parseStarterArgs(['--skip-git-check', null]), TypeError)
    assert.throws(() => parseStarterArgs(['--write-expected', '--write-expected']), /Duplicate|--write-expected/i)
    assert.throws(() => parseStarterArgs(['--skip-git-check', '--skip-git-check']), /Duplicate|--skip-git-check/i)
    assert.throws(() => parseStarterArgs(['--unknown\0flag']), /without NUL bytes|NUL/i)

    await assert.rejects(() => checkCatalogStarters('/tmp/root\0bad'), /without NUL bytes/i)
})

test('check-w25-loops.mjs rejects non-string CLI entries and duplicate flags', () => {
    assert.throws(() => parseLoopCheckArgs([123]), TypeError)
    assert.throws(() => parseLoopCheckArgs(['--scan', null]), TypeError)
    assert.throws(() => parseLoopCheckArgs(['--write-expected', '--write-expected']), /Duplicate|--write-expected/i)
    assert.throws(() => parseLoopCheckArgs(['--scan', '--scan']), /Duplicate|--scan/i)
    assert.throws(() => parseLoopCheckArgs(['--effect', 'synth/noise', '--effect', 'synth/solid']), /Duplicate|--effect/i)
    assert.throws(() => parseLoopCheckArgs(['--backend', 'webgl2', '--backend', 'webgpu']), /Duplicate|--backend/i)
    assert.throws(() => parseLoopCheckArgs(['--level', 'noise', '--level', 'exact']), /Duplicate|--level/i)
    assert.throws(() => parseLoopCheckArgs(['--dsl', 'a', '--dsl', 'b']), /Duplicate|--dsl/i)
    assert.throws(() => parseLoopCheckArgs(['--frames', '10', '--frames', '20']), /Duplicate|--frames/i)
    assert.throws(() => parseLoopCheckArgs(['--warmup-steps', '1', '--warmup-steps', '2']), /Duplicate|--warmup-steps/i)
    assert.throws(() => parseLoopCheckArgs(['--unknown', 123]), TypeError)
    assert.throws(() => parseLoopCheckArgs(['--write-expected', '--write-expected', 123]), TypeError)
    assert.throws(() => parseLoopCheckArgs(['--unknown\0flag']), /without NUL bytes|NUL/i)
})

test('check-w25-starters.mjs uses repoRoot effectsRoot, guards waves.scopeSets.starters, and defines own failuresByEffect keys', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-starters-guards-'))
    const wavesDir = path.join(tmpRoot, 'shaders', 'tests', 'fixtures', 'w25')
    const wavesPath = path.join(wavesDir, 'waves.json')
    const effectsDir = path.join(tmpRoot, 'shaders', 'effects')
    try {
        await assert.rejects(() => checkCatalogStarters(tmpRoot), /Missing or invalid wave file/)

        fs.mkdirSync(wavesDir, { recursive: true })
        fs.writeFileSync(wavesPath, '[]\n')
        await assert.rejects(() => checkCatalogStarters(tmpRoot), /Missing or invalid wave file/)

        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: { starters: [] } }))
        await assert.rejects(() => checkCatalogStarters(tmpRoot), { code: 'ENOENT' })

        fs.mkdirSync(effectsDir, { recursive: true })

        fs.writeFileSync(wavesPath, '{}\n')
        const prevScopeSets = Object.getOwnPropertyDescriptor(Object.prototype, 'scopeSets')
        Object.defineProperty(Object.prototype, 'scopeSets', {
            value: { starters: ['forged/starter'] },
            configurable: true,
            writable: true,
        })
        try {
            const res = await checkCatalogStarters(tmpRoot)
            assert.deepEqual(res.checkedEffects, [])
            assert.deepEqual(res.failingEffects, [])
            assert.deepEqual(res.failuresByEffect, {})
        } finally {
            if (prevScopeSets) Object.defineProperty(Object.prototype, 'scopeSets', prevScopeSets)
            else delete Object.prototype.scopeSets
        }

        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: {} }))
        const prevStarters = Object.getOwnPropertyDescriptor(Object.prototype, 'starters')
        Object.defineProperty(Object.prototype, 'starters', {
            value: ['forged/starter'],
            configurable: true,
            writable: true,
        })
        try {
            const res = await checkCatalogStarters(tmpRoot)
            assert.deepEqual(res.checkedEffects, [])
            assert.deepEqual(res.failingEffects, [])
            assert.deepEqual(res.failuresByEffect, {})
        } finally {
            if (prevStarters) Object.defineProperty(Object.prototype, 'starters', prevStarters)
            else delete Object.prototype.starters
        }

        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: { starters: 'abc' } }))
        await assert.rejects(() => checkCatalogStarters(tmpRoot), TypeError)

        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: { starters: [123] } }))
        await assert.rejects(() => checkCatalogStarters(tmpRoot), TypeError)

        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: { starters: ['__proto__'] } }))
        const protoRes = await checkCatalogStarters(tmpRoot)
        assert.deepEqual(protoRes.failingEffects, ['__proto__'])
        assert.equal(Object.hasOwn(protoRes.failuresByEffect, '__proto__'), true)
        assert.equal(Object.getPrototypeOf(protoRes.failuresByEffect), Object.prototype)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('check-w25-starters.mjs rejects non-object scopeSets, duplicate starter IDs, and non-string isDirectEntry argv1', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-starters-scope-guards-'))
    const wavesDir = path.join(tmpRoot, 'shaders', 'tests', 'fixtures', 'w25')
    const wavesPath = path.join(wavesDir, 'waves.json')
    try {
        fs.mkdirSync(wavesDir, { recursive: true })
        fs.mkdirSync(path.join(tmpRoot, 'shaders', 'effects'), { recursive: true })

        for (const badScopeSets of [null, [], 'bad', 123]) {
            fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: badScopeSets }))
            await assert.rejects(
                () => checkCatalogStarters(tmpRoot),
                (err) => err instanceof TypeError && /waves\.scopeSets must be a plain object/.test(err.message),
            )
        }

        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: { starters: ['synth/missing', 'synth/missing'] } }))
        await assert.rejects(
            () => checkCatalogStarters(tmpRoot),
            /Duplicate starter ID in waves\.scopeSets\.starters: synth\/missing/,
        )
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }

    assert.equal(typeof startersMod.isDirectEntry, 'function')
    const scriptPath = fileURLToPath(new URL('../../scripts/check-w25-starters.mjs', import.meta.url))
    assert.equal(startersMod.isDirectEntry(scriptPath), true)
    assert.equal(startersMod.isDirectEntry(fileURLToPath(import.meta.url)), false)
    assert.equal(startersMod.isDirectEntry(''), false)
    assert.equal(startersMod.isDirectEntry(null), false)
    assert.equal(startersMod.isDirectEntry({}), false)
    assert.equal(startersMod.isDirectEntry(123), false)
    assert.equal(startersMod.isDirectEntry(`${scriptPath}\0`), false)
})

test('check-w25-integer-math.mjs validates trailing CLI entries and approvedParams type upfront before directory checks', async () => {
    assert.throws(() => parseIntegerMathArgs(['--unknown', 123]), TypeError)
    assert.throws(() => parseIntegerMathArgs(['--write-expected', '--write-expected', 123]), TypeError)
    const trailingHole = ['--unknown', undefined]
    delete trailingHole[1]
    Object.defineProperty(Array.prototype, 1, { value: '--write-expected', configurable: true, writable: true })
    try {
        assert.throws(() => parseIntegerMathArgs(trailingHole), TypeError)
    } finally {
        delete Array.prototype[1]
    }

    const missingRoot = path.join(os.tmpdir(), `w25-intmath-upfront-${process.pid}-missing`)
    for (const badApproved of [null, 'bad', 123, {}]) {
        await assert.rejects(
            () => discreteIntProblems(missingRoot, { approvedParams: badApproved }),
            (err) => err instanceof TypeError && /approvedParams must be an array/.test(err.message),
        )
    }
})
