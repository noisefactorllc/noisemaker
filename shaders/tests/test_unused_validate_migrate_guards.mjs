import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import * as unusedMod from '../../scripts/find-unused-shaders.js'
import { parseValidatePortableArgs, readPackageDirectory } from '../../scripts/validate-portable.mjs'
import * as migrateMod from '../../scripts/migrate-portable-effects.mjs'

test('find-unused-shaders validates CLI flags, directory paths, and confines referenced program names', async () => {
    assert.equal(typeof unusedMod.parseFindUnusedShadersArgs, 'function')
    assert.throws(() => unusedMod.parseFindUnusedShadersArgs('bad'), TypeError)
    assert.throws(() => unusedMod.parseFindUnusedShadersArgs(['--unknown']), /Unknown argument/)
    assert.deepEqual(unusedMod.parseFindUnusedShadersArgs([]), {})

    assert.deepEqual(unusedMod.findWgslFiles(42), [])
    assert.deepEqual(unusedMod.findDefinitionDirs(null), [])
    await assert.rejects(() => unusedMod.findReferencedPrograms(''), TypeError)
    await assert.rejects(() => unusedMod.findReferencedPrograms(null), TypeError)
    await assert.rejects(() => unusedMod.analyzeUnusedShaders(''), TypeError)
    await assert.rejects(() => unusedMod.analyzeUnusedShaders(null), TypeError)

    // A malicious program name like '../escape' must never mark a file outside wgsl/ as used.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unused-shaders-guard-'))
    try {
        const effectDir = path.join(tmp, 'filter', 'badProg')
        fs.mkdirSync(path.join(effectDir, 'wgsl'), { recursive: true })
        const escapedWgsl = path.join(effectDir, 'escape.wgsl')
        fs.writeFileSync(escapedWgsl, '@fragment fn main() -> @location(0) vec4f { return vec4f(0.0); }\n')
        const defName = ['definition', 'js'].join('.')
        fs.writeFileSync(
            path.join(effectDir, defName),
            "export default { name: 'BadProg', namespace: 'filter', func: 'badProg', globals: {}, passes: [{ program: '../escape' }] }\n",
        )
        const analysis = await unusedMod.analyzeUnusedShaders(tmp)
        assert.equal(analysis.usedWgslFiles.has(escapedWgsl), false)
        assert.ok(analysis.missingPrograms.some((m) => m.prog === '../escape'))
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('validate-portable validates non-empty string dir and array CLI arguments', () => {
    assert.throws(() => readPackageDirectory(''), TypeError)
    assert.throws(() => readPackageDirectory(null), TypeError)
    assert.throws(() => parseValidatePortableArgs('--backend'), TypeError)
    assert.throws(() => parseValidatePortableArgs(null), TypeError)
    assert.throws(() => parseValidatePortableArgs([123]), TypeError)
})

test('migrate-portable-effects exports strict CLI parser and rejects invalid options/roots', () => {
    assert.equal(typeof migrateMod.parseMigratePortableArgs, 'function')
    assert.throws(() => migrateMod.parseMigratePortableArgs('bad'), TypeError)
    assert.throws(() => migrateMod.parseMigratePortableArgs(['--effects-root']), /--effects-root/)
    assert.throws(() => migrateMod.parseMigratePortableArgs(['--effects-root', '-x']), /--effects-root/)
    assert.throws(() => migrateMod.parseMigratePortableArgs(['--effects-root', 'a', '--effects-root', 'b']), /once/)
    assert.throws(() => migrateMod.parseMigratePortableArgs(['--convert']), /--convert/)
    assert.throws(() => migrateMod.parseMigratePortableArgs(['--convert', 'synth/noise', '--check']), /separate/)
    assert.throws(() => migrateMod.parseMigratePortableArgs(['--unknown']), /unknown argument/)

    assert.throws(() => migrateMod.wrapperDrift({ effectsRoot: '' }), TypeError)
    assert.throws(() => migrateMod.wrapperDrift({ effectsRoot: null }), TypeError)
    assert.throws(() => migrateMod.wrapperDrift([]), TypeError)
})
