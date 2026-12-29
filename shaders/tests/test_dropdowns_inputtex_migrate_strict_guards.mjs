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
const INPUT_TEXTURES_SCRIPT = path.join(REPO_ROOT, 'scripts/check-w25-input-textures.mjs')
import {
    checkCatalogInputTextures,
    checkInputTextureName,
    parseInputTextureArgs,
} from '../../scripts/check-w25-input-textures.mjs'
import {
    convertEffects,
    parseMigratePortableArgs,
    stripInertDimKeys,
    wrapperDrift,
    wrapperFor,
} from '../../scripts/migrate-portable-effects.mjs'

test('the dropdown and input checks resolve relative fixtures from the calling directory', t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-check-fixture-'))
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
    fs.writeFileSync(path.join(cwd, 'local.json'), JSON.stringify({ namespace: 'filter', func: 'probe', globals: {} }))
    for (const script of [DROPDOWNS_SCRIPT, INPUT_TEXTURES_SCRIPT]) {
        const result = spawnSync(process.execPath, [script, '--fixture', 'local.json'], {
            cwd, encoding: 'utf8', timeout: 15000,
        })
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /PASS: filter\/probe/)
    }
})

test('volume and geometry inputs reject underscored suffixes like surface inputs', () => {
    for (const [type, suffix] of [['volume', 'Vol'], ['geometry', 'Geo'], ['surface', 'Tex']]) {
        assert.ok(checkInputTextureName('foo_' + suffix, type))
        assert.equal(checkInputTextureName('foo' + suffix, type), null)
    }
})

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

test('check-w25-input-textures.mjs rejects duplicate boolean flags and NUL-byte --fixture paths', async () => {
    assert.throws(() => parseInputTextureArgs(['--write-expected', '--write-expected']), /once|duplicate/i)
    assert.throws(() => parseInputTextureArgs(['--skip-git-check', '--skip-git-check']), /once|duplicate/i)
    assert.throws(() => parseInputTextureArgs(['--fixture', '/tmp/def\0.json']), /without NUL bytes|NUL/i)
    assert.throws(() => parseInputTextureArgs(['--fixture=/tmp/def\0.json']), /without NUL bytes|NUL/i)

    Object.defineProperty(Array.prototype, 1, { value: 'polluted-fixture.json', configurable: true, writable: true })
    try {
        assert.throws(() => parseInputTextureArgs(['--fixture']), /--fixture requires a path/)
    } finally {
        delete Array.prototype[1]
    }

    assert.match(checkInputTextureName('mask\0Tex', 'surface') ?? '', /without NUL bytes/)

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-input-tex-guards-'))
    const fileRoot = path.join(tmpDir, 'not-a-dir')
    const missingRoot = path.join(tmpDir, 'missing-dir')
    try {
        fs.writeFileSync(fileRoot, 'not a dir\n')
        await assert.rejects(() => checkCatalogInputTextures(fileRoot), /requires an existing repoRoot directory/)
        await assert.rejects(() => checkCatalogInputTextures(missingRoot), /requires an existing repoRoot directory/)

        const cliMissing = spawnSync(process.execPath, [INPUT_TEXTURES_SCRIPT, '--fixture', path.join(tmpDir, 'missing.json')], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(cliMissing.status, 1)
        assert.match(cliMissing.stderr, /must be a regular file/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('migration preserves signed zero in the metadata used for comparison', () => {
    const declaration = {
        globals: { gain: { type: 'float', default: -0 } },
        textures: { aux: { width: { inherit: true, default: 8 } } },
    }
    const baseline = stripInertDimKeys(declaration)
    assert.ok(Object.is(baseline.globals.gain.default, -0))
    assert.deepEqual(baseline.textures.aux.width, { default: 8 })
    assert.equal(declaration.textures.aux.width.inherit, true)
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
