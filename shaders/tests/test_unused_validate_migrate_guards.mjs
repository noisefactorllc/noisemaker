import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import * as unusedMod from '../../scripts/find-unused-shaders.js'
import { DEFAULT_PACKAGE, parseValidatePortableArgs, readPackageDirectory, validatePortable } from '../../scripts/validate-portable.mjs'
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

test('validate-portable rejects non-function onNotice options and whitespace-only --backend values', async () => {
    assert.throws(() => parseValidatePortableArgs(['--backend', '   ']), /--backend requires a value/)
    assert.throws(() => parseValidatePortableArgs(['--backend=   ']), /--backend requires a value/)

    for (const badNotice of ['not-a-fn', null, 123, {}]) {
        await assert.rejects(
            () => validatePortable(DEFAULT_PACKAGE, { onNotice: badNotice }),
            (err) => err instanceof TypeError && /validatePortable onNotice must be a function/.test(err.message),
        )
    }

    const prevNotice = Object.getOwnPropertyDescriptor(Object.prototype, 'onNotice')
    Object.defineProperty(Object.prototype, 'onNotice', {
        value: 'forged-not-a-fn',
        configurable: true,
        writable: true,
    })
    try {
        assert.deepEqual(await validatePortable(DEFAULT_PACKAGE, {}), [])
    } finally {
        if (prevNotice) Object.defineProperty(Object.prototype, 'onNotice', prevNotice)
        else delete Object.prototype.onNotice
    }
})

test('find-unused-shaders skips blank/whitespace program names and guards isDirectEntry argv1', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unused-shaders-blank-'))
    try {
        const effectDir = path.join(tmp, 'filter', 'blankProg')
        fs.mkdirSync(effectDir, { recursive: true })
        const defName = ['definition', 'js'].join('.')
        const defPath = path.join(effectDir, defName)
        fs.writeFileSync(
            defPath,
            "export default { name: 'BlankProg', namespace: 'filter', func: 'blankProg', globals: {}, passes: [{ program: '' }, { program: '   ' }, { program: 'validPass' }] }\n",
        )
        const progs = await unusedMod.findReferencedPrograms(defPath)
        assert.deepEqual([...progs], ['validPass'])
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    assert.equal(typeof unusedMod.isDirectEntry, 'function')
    assert.equal(unusedMod.isDirectEntry(path.resolve('scripts/find-unused-shaders.js')), true)
    assert.equal(unusedMod.isDirectEntry(path.resolve('scripts/bundle.js')), false)
    assert.equal(unusedMod.isDirectEntry(''), false)
    assert.equal(unusedMod.isDirectEntry(null), false)
    assert.equal(unusedMod.isDirectEntry(123), false)
    assert.equal(unusedMod.isDirectEntry('/tmp/unused\0.js'), false)
})

test('migrate-portable-effects exports isDirectEntry and guards non-string argv1', () => {
    assert.equal(typeof migrateMod.isDirectEntry, 'function')
    const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/migrate-portable-effects.mjs')
    assert.equal(migrateMod.isDirectEntry(scriptPath), true)
    assert.equal(migrateMod.isDirectEntry(''), false)
    assert.equal(migrateMod.isDirectEntry(null), false)
    assert.equal(migrateMod.isDirectEntry(123), false)
    assert.equal(migrateMod.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(migrateMod.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(migrateMod.isDirectEntry(path.join(path.dirname(scriptPath), 'does-not-exist.mjs')), false)
})
