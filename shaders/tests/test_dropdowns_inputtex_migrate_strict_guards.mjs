import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    checkDefinitionDropdowns,
    checkDropdownSpec,
    parseDropdownArgs,
} from '../../scripts/check-w25-dropdowns.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DROPDOWNS_SCRIPT = path.join(REPO_ROOT, 'scripts/check-w25-dropdowns.mjs')
import { parseInputTextureArgs } from '../../scripts/check-w25-input-textures.mjs'
import {
    convertEffects,
    parseMigratePortableArgs,
    wrapperDrift,
    wrapperFor,
} from '../../scripts/migrate-portable-effects.mjs'

test('check-w25-dropdowns.mjs rejects duplicate boolean flags and NUL-byte --fixture paths', () => {
    assert.throws(() => parseDropdownArgs(['--write-expected', '--write-expected']), /once|duplicate/i)
    assert.throws(() => parseDropdownArgs(['--skip-git-check', '--skip-git-check']), /once|duplicate/i)
    assert.throws(() => parseDropdownArgs(['--fixture', '/tmp/def\0.json']), /without NUL bytes|NUL/i)
    assert.throws(() => parseDropdownArgs(['--fixture=/tmp/def\0.json']), /without NUL bytes|NUL/i)
    assert.throws(
        () => parseDropdownArgs(['--fixture', 'demo.json', '--skip-git-check']),
        /--fixture and --skip-git-check cannot be combined/,
    )

    for (const badBaseline of [[], 'bad', 123]) {
        assert.throws(
            () => checkDropdownSpec('synth/test', 'mode', { choices: { a: 0 } }, { baselineSpec: badBaseline }),
            TypeError,
        )
        assert.throws(
            () => checkDefinitionDropdowns('synth/test', { globals: {} }, { baselineDefinition: badBaseline }),
            TypeError,
        )
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-dropdowns-dir-'))
    try {
        const cliDir = spawnSync(process.execPath, [DROPDOWNS_SCRIPT, '--fixture', tmpDir], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(cliDir.status, 1)
        assert.match(cliDir.stderr, /must be a regular file/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('check-w25-input-textures.mjs rejects duplicate boolean flags and NUL-byte --fixture paths', () => {
    assert.throws(() => parseInputTextureArgs(['--write-expected', '--write-expected']), /once|duplicate/i)
    assert.throws(() => parseInputTextureArgs(['--skip-git-check', '--skip-git-check']), /once|duplicate/i)
    assert.throws(() => parseInputTextureArgs(['--fixture', '/tmp/def\0.json']), /without NUL bytes|NUL/i)
    assert.throws(() => parseInputTextureArgs(['--fixture=/tmp/def\0.json']), /without NUL bytes|NUL/i)
})

test('migrate-portable-effects.mjs rejects NUL-byte paths/IDs and duplicate --check flags', async () => {
    const shapes = new Map()
    assert.throws(() => wrapperFor('synth/noise\0', '/tmp', shapes), /without NUL bytes/i)
    assert.throws(() => wrapperFor('synth/noise', '/tmp/dir\0bad', shapes), /without NUL bytes/i)
    assert.throws(() => wrapperDrift({ effectsRoot: '/tmp/effects\0bad', shapes }), /without NUL bytes/i)
    await assert.rejects(() => convertEffects([], { effectsRoot: '/tmp/effects\0bad', shapes }), /without NUL bytes/i)
    assert.throws(() => parseMigratePortableArgs(['--check', '--check']), /once|duplicate/i)
    assert.throws(() => parseMigratePortableArgs(['--effects-root', '/tmp/effects\0bad']), /without NUL bytes|NUL/i)
    assert.throws(() => parseMigratePortableArgs(['--effects-root=/tmp/effects\0bad']), /without NUL bytes|NUL/i)
})
