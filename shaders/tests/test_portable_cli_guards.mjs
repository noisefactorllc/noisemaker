import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fileMapFromZip, loadPortablePackage } from '../src/portable/package.js'
import {
    collectionPackage,
    packageEntries,
    zipEntries,
    packagePortable,
} from '../../scripts/package-portable.mjs'
import {
    DEFAULT_PACKAGE,
    validatePortable,
} from '../../scripts/validate-portable.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

test('artwork exports retain the Portable identity, passes and complete example program', async () => {
    const effects = path.join(REPO_ROOT, 'shaders', 'effects')
    const manifest = JSON.parse(fs.readFileSync(path.join(effects, 'manifest.json'), 'utf8'))
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artwork-export-'))
    try {
        for (const id of [
            'abstract/amberRoom', 'clouds/highCirrus', 'fractals/dolmenReach',
            'materials/hammeredCopper', 'retro/phaseGarden',
            'flows/filamentBreaker', 'flows/apertureInk',
        ]) {
            const dir = path.join(effects, id)
            const source = JSON.parse(fs.readFileSync(path.join(dir, 'definition.json'), 'utf8'))
            assert.equal(Object.hasOwn(manifest[id], 'name'), false)
            assert.equal(source.namespace + '/' + source.func, id)
            assert.equal(manifest[id].starter, source.namespace !== 'flows')
            const file = path.join(tmp, source.func + '.zip')
            packagePortable(dir, file)
            const { files, diagnostics } = await fileMapFromZip(fs.readFileSync(file))
            assert.deepEqual(diagnostics, [], id)
            for (const backend of ['webgl2', 'webgpu']) {
                const loaded = loadPortablePackage(files, { backend })
                assert.deepEqual(loaded.diagnostics, [], id)
                assert.equal(loaded.definition.namespace, 'user')
                assert.equal(loaded.definition.func, source.func)
                assert.deepEqual(Object.keys(loaded.definition.passes), Object.keys(source.passes))
                assert.equal(loaded.definition.defaultProgram, source.defaultProgram.replace(source.namespace, 'user'))
            }
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('collectionPackage rejects null definition and missing func, passes, or defaultProgram', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-col-guards-'))
    try {
        const writeDef = (name, obj) => {
            const dir = path.join(tmp, name)
            fs.mkdirSync(dir, { recursive: true })
            fs.writeFileSync(path.join(dir, 'definition.json'), JSON.stringify(obj))
            return dir
        }

        assert.throws(
            () => collectionPackage(writeDef('null-def', null), tmp),
            /Expected a collection catalog definition/
        )
        assert.throws(
            () => collectionPackage(writeDef('missing-func', { namespace: 'nano', passes: {}, defaultProgram: 'search nano' }), tmp),
            /missing a valid func name/
        )
        assert.throws(
            () => collectionPackage(writeDef('missing-passes', { namespace: 'nano', func: 'demo', defaultProgram: 'search nano' }), tmp),
            /Unexpected specimen program/
        )
        assert.throws(
            () => collectionPackage(writeDef('missing-program', {
                namespace: 'nano',
                func: 'demo',
                passes: { specimen: { program: 'nanoDemo' } },
            }), tmp),
            /missing a valid defaultProgram/
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('packageEntries rejects invalid dir and catalog shared/ path traversal or NUL bytes', () => {
    assert.throws(() => packageEntries(null), TypeError)
    assert.throws(() => packageEntries(''), TypeError)

    const catalogTmp = fs.mkdtempSync(path.join(REPO_ROOT, 'shaders', 'effects', '.tmp-portable-cli-guard-'))
    try {
        fs.writeFileSync(
            path.join(catalogTmp, 'definition.json'),
            JSON.stringify({ name: 'Traversal', func: 'traversal', includes: ['shared/../../package.json'] })
        )
        assert.throws(() => packageEntries(catalogTmp), /Invalid catalog include path/)

        fs.writeFileSync(
            path.join(catalogTmp, 'definition.json'),
            JSON.stringify({ name: 'Nul', func: 'nul', includes: ['shared/noise.glsl\0extra'] })
        )
        assert.throws(() => packageEntries(catalogTmp), /Invalid catalog include path/)
    } finally {
        fs.rmSync(catalogTmp, { recursive: true, force: true })
    }
})

test('zipEntries validates array input, clamps MS-DOS years past 2107, and rejects filenames over 65535 bytes', t => {
    assert.throws(() => zipEntries(null), TypeError)
    assert.throws(() => zipEntries('not-an-array'), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-zip-guards-'))
    try {
        const sample = path.join(tmp, 'sample.txt')
        fs.writeFileSync(sample, 'hello')
        // Supply a fixed midyear instant without relying on the filesystem's timestamp range.
        const future = new Date('2150-06-15T12:00:00Z')
        const stat = fs.statSync
        t.mock.method(fs, 'statSync', (file, ...args) =>
            file === sample ? { mtime: future } : stat(file, ...args))

        const buf = zipEntries([['sample.txt', sample]])
        const dosDate = buf.readUInt16LE(12)
        const year = ((dosDate >> 9) & 0x7f) + 1980
        assert.equal(year, 2107)

        const tooLongName = 'a'.repeat(65536)
        assert.throws(() => zipEntries([[tooLongName, sample]]), /too long for a ZIP archive/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('packagePortable validates string effectDir and outputPath', () => {
    assert.throws(() => packagePortable(null, 'out.zip'), TypeError)
    assert.throws(() => packagePortable('', 'out.zip'), TypeError)
    assert.throws(() => packagePortable(DEFAULT_PACKAGE, null), TypeError)
    assert.throws(() => packagePortable(DEFAULT_PACKAGE, ''), TypeError)
})

test('validatePortable handles null options, invalid location, and unreadable package files', async () => {
    const nullOpts = await validatePortable(DEFAULT_PACKAGE, null)
    assert.deepEqual(nullOpts, [])

    const missingLoc = await validatePortable(null)
    assert.equal(missingLoc.length, 1)
    assert.equal(missingLoc[0].code, 'missing-package')

    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-val-guards-'))
        const unreadable = path.join(tmp, 'locked.zip')
        try {
            fs.writeFileSync(unreadable, 'PK')
            fs.chmodSync(unreadable, 0o000)
            const problems = await validatePortable(unreadable)
            assert.equal(problems.length, 1)
            assert.equal(problems[0].code, 'unreadable-package')
        } finally {
            try { fs.chmodSync(unreadable, 0o644) } catch { /* ignore */ }
            fs.rmSync(tmp, { recursive: true, force: true })
        }
    }
})

test('validate-portable CLI rejects bare --backend flag without a value', () => {
    const missingVal = spawnSync(
        process.execPath,
        ['scripts/validate-portable.mjs', DEFAULT_PACKAGE, '--backend'],
        { cwd: REPO_ROOT, encoding: 'utf8' }
    )
    assert.equal(missingVal.status, 1)
    assert.match(missingVal.stderr, /--backend requires a value/)

    const nextIsFlag = spawnSync(
        process.execPath,
        ['scripts/validate-portable.mjs', '--backend', '--bogus'],
        { cwd: REPO_ROOT, encoding: 'utf8' }
    )
    assert.equal(nextIsFlag.status, 1)
    assert.match(nextIsFlag.stderr, /--backend requires a value/)
})
