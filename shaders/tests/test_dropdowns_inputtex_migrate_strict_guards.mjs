import test from 'node:test'
import assert from 'node:assert/strict'

import { parseDropdownArgs } from '../../scripts/check-w25-dropdowns.mjs'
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
