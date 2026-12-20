import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import * as auditMigrationMod from '../../scripts/audit-portable-migration.mjs'
const {
    parseArgs: parseAuditArgs,
    isAncestor,
    migrationClosed,
    manifestEffectIds,
    extractTarArchive,
    exportReferenceSource,
} = auditMigrationMod
import {
    packageEntries,
    zipEntries,
    packagePortable,
    parsePackagePortableArgs,
} from '../../scripts/package-portable.mjs'
import {
    parseSurfaceCheckArgs,
    runSceneCompositionSurfaceCheck,
} from '../scripts/check-scene-composition-surface.mjs'

test('audit-portable-migration rejects single-dash/blank flag values, non-string argv, and invalid repo/ref/dir strings', () => {
    assert.throws(() => parseAuditArgs(['--realms', '--versions', 123]), TypeError)
    assert.throws(() => parseAuditArgs(['--help', 123]), TypeError)
    assert.throws(() => parseAuditArgs(['--realms', '--versions', '-x']), /--versions/)
    assert.throws(() => parseAuditArgs(['--realms', '--versions', '   ']), /--versions/)
    assert.throws(() => parseAuditArgs(['--record', '--effects', '-x', '--commit', 'abc']), /--effects|Unknown/)
    assert.throws(() => parseAuditArgs(['--record', '--effects', 'synth/noise', '--commit', '-x']), /--commit/)
    assert.throws(() => parseAuditArgs(['--record', '--effects', 'synth/noise', '--commit', '   ']), /--commit/)
    assert.throws(() => parseAuditArgs(['--record', '--effects', 'synth/noise', '--commit', 'abc', '--reason', '-x']), /--reason/)
    assert.throws(() => parseAuditArgs(['--record', '--effects', 'synth/noise', '--commit', 'abc', '--reason', '   ']), /--reason/)
    assert.throws(() => parseAuditArgs(['--record', '--reference', '-x']), /--reference/)
    assert.throws(() => parseAuditArgs(['--record', '--reference', '   ']), /--reference/)

    assert.throws(() => isAncestor(null, 'HEAD', 'HEAD'), TypeError)
    assert.throws(() => isAncestor('   ', 'HEAD', 'HEAD'), TypeError)
    assert.throws(() => isAncestor('.', '', 'HEAD'), TypeError)
    assert.throws(() => isAncestor('.', 'HEAD', '   '), TypeError)

    assert.throws(() => migrationClosed(null), TypeError)
    assert.throws(() => migrationClosed('   '), TypeError)

    const validSha = '0'.repeat(40)
    assert.throws(() => exportReferenceSource(null, validSha, path.join(os.tmpdir(), 'nm-exp-ref-1')), TypeError)
    assert.throws(() => exportReferenceSource('   ', validSha, path.join(os.tmpdir(), 'nm-exp-ref-2')), TypeError)
    assert.throws(() => exportReferenceSource('.', validSha, null), TypeError)
    assert.throws(() => exportReferenceSource('.', validSha, '   '), TypeError)
})

test('package-portable rejects whitespace-only directory, output, ZIP entry, and CLI positional arguments', () => {
    assert.throws(() => packageEntries('   '), TypeError)
    assert.throws(() => packagePortable('   ', 'out.zip'), TypeError)
    assert.throws(() => packagePortable('/example/dir', '   '), TypeError)
    assert.throws(() => zipEntries([['   ', '/example/a.txt']]), /Invalid ZIP entry|non-empty/)
    assert.throws(() => zipEntries([['a.txt', '   ']]), /Invalid ZIP entry|non-empty/)
    assert.throws(() => parsePackagePortableArgs(['   ']), /non-empty|empty/)
    assert.throws(() => parsePackagePortableArgs(['my-dir', '   ']), /non-empty|empty/)
})

test('check-scene-composition-surface rejects single-dash/blank CLI values, non-string argv, array args, and blank options', () => {
    assert.throws(() => parseSurfaceCheckArgs([123]), TypeError)
    assert.throws(() => parseSurfaceCheckArgs(['--help', 123]), TypeError)
    assert.throws(() => parseSurfaceCheckArgs(['--feature', '-x']), /Unknown or incomplete|--feature/)
    assert.throws(() => parseSurfaceCheckArgs(['--feature', '   ']), /Unknown or incomplete|--feature/)
    assert.throws(() => parseSurfaceCheckArgs(['--feature', 'fog', '--ports', '-x']), /Unknown or incomplete|--ports/)
    assert.throws(() => parseSurfaceCheckArgs(['--feature', 'fog', '--ports', '   ']), /Unknown or incomplete|--ports/)
    assert.throws(() => parseSurfaceCheckArgs(['--feature', 'fog', '--kits', '-x']), /Unknown or incomplete|--kits/)
    assert.throws(() => parseSurfaceCheckArgs(['--feature', 'fog', '--kits', '   ']), /Unknown or incomplete|--kits/)

    const arrArgs = []
    arrArgs.feature = 'fog'
    assert.throws(() => runSceneCompositionSurfaceCheck(arrArgs), TypeError)
    assert.throws(() => runSceneCompositionSurfaceCheck({ feature: '   ' }), TypeError)
    assert.throws(() => runSceneCompositionSurfaceCheck({ feature: 'fog', ports: 123 }), TypeError)
    assert.throws(() => runSceneCompositionSurfaceCheck({ feature: 'fog', kits: '   ' }), TypeError)
})

function buildTarEntry(name, payload, typeFlag = '0') {
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8')
    const header = Buffer.alloc(512, 0)
    header.write(name, 0, Math.min(Buffer.byteLength(name), 100), 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header.write(typeFlag, 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let sum = 0
    for (let i = 0; i < 512; i++) sum += header[i]
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    const pad = (512 - (data.length % 512)) % 512
    return Buffer.concat([header, data, Buffer.alloc(pad, 0)])
}

test('audit-portable-migration enforces strict PAX parsing, detached buffers, NUL-byte paths, and regular-file/directory checks', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-audit-tar-guards-'))
    try {
        // Detached ArrayBuffer and detached Uint8Array must be rejected with TypeError
        const detachedBuf = new ArrayBuffer(1024)
        const detachedView = new Uint8Array(detachedBuf)
        structuredClone(detachedBuf, { transfer: [detachedBuf] })
        assert.throws(() => extractTarArchive(detachedBuf, path.join(tmp, 'out-ab')), TypeError)
        assert.throws(() => extractTarArchive(detachedView, path.join(tmp, 'out-view')), TypeError)

        // NUL byte in destDir and file-backed destDir
        assert.throws(() => extractTarArchive(Buffer.alloc(0), path.join(tmp, 'bad\0dir')), TypeError)
        const existingFile = path.join(tmp, 'dest-file')
        fs.writeFileSync(existingFile, 'not a dir\n')
        assert.throws(() => extractTarArchive(Buffer.alloc(0), existingFile), /not a directory/)

        // PAX record length with trailing non-digits must be rejected
        const badPaxLenPayload = Buffer.from('14abc a=b    \n', 'utf8')
        const badPaxLenTar = Buffer.concat([
            buildTarEntry('PaxHeader', badPaxLenPayload, 'x'),
            buildTarEntry('file.txt', 'hi'),
            Buffer.alloc(1024, 0),
        ])
        assert.throws(() => extractTarArchive(badPaxLenTar, path.join(tmp, 'bad-pax-len')), /Invalid PAX record length/)

        // PAX size with trailing non-digits must be rejected
        const badSizeEntry = 'size=2junk\n'
        const badSizeRecord = `${Buffer.byteLength(badSizeEntry) + 3} ${badSizeEntry}`
        const badPaxSizeTar = Buffer.concat([
            buildTarEntry('PaxHeader', badSizeRecord, 'x'),
            buildTarEntry('file.txt', 'hi'),
            Buffer.alloc(1024, 0),
        ])
        assert.throws(() => extractTarArchive(badPaxSizeTar, path.join(tmp, 'bad-pax-size')), /Invalid tar entry size/)

        // exportReferenceSource NUL-byte paths and non-directory repo
        const validSha = '0'.repeat(40)
        assert.throws(() => exportReferenceSource(path.join(tmp, 'r\0bad'), validSha, path.join(tmp, 'out1')), TypeError)
        assert.throws(() => exportReferenceSource(tmp, validSha, path.join(tmp, 'o\0bad')), TypeError)
        assert.throws(() => exportReferenceSource(existingFile, validSha, path.join(tmp, 'out2')), /existing directory/)

        // migrationClosed NUL-byte repo and directory-named waves.json
        assert.throws(() => migrationClosed(path.join(tmp, 'r\0bad')), TypeError)
        const dirWavesRepo = path.join(tmp, 'dir-waves')
        fs.mkdirSync(path.join(dirWavesRepo, 'shaders', 'tests', 'fixtures', 'portable', 'waves.json'), { recursive: true })
        assert.equal(migrationClosed(dirWavesRepo), false)

        // manifestEffectIds directory-named manifest.json and non-object JSON
        const dirManifestRepo = path.join(tmp, 'dir-manifest')
        fs.mkdirSync(path.join(dirManifestRepo, 'shaders', 'effects', 'manifest.json'), { recursive: true })
        assert.throws(() => manifestEffectIds(dirManifestRepo), /Missing or invalid manifest file/)

        const arrayManifestRepo = path.join(tmp, 'arr-manifest')
        fs.mkdirSync(path.join(arrayManifestRepo, 'shaders', 'effects'), { recursive: true })
        fs.writeFileSync(path.join(arrayManifestRepo, 'shaders', 'effects', 'manifest.json'), '[]\n')
        assert.throws(() => manifestEffectIds(arrayManifestRepo), /must be a JSON object/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('audit-portable-migration rejects leading-dash comma items in --versions/--effects and guards isDirectEntry argv1', () => {
    assert.throws(() => parseAuditArgs(['--realms', '--versions', '1.0.0, -bad']), /--versions/)
    assert.throws(() => parseAuditArgs(['--record', '--effects', 'synth/noise, -bad', '--commit', 'abc']), /--effects/)

    assert.equal(typeof auditMigrationMod.isDirectEntry, 'function')
    const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/audit-portable-migration.mjs')
    assert.equal(auditMigrationMod.isDirectEntry(scriptPath), true)
    assert.equal(auditMigrationMod.isDirectEntry(''), false)
    assert.equal(auditMigrationMod.isDirectEntry(null), false)
    assert.equal(auditMigrationMod.isDirectEntry(123), false)
    assert.equal(auditMigrationMod.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(auditMigrationMod.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(auditMigrationMod.isDirectEntry(path.join(path.dirname(scriptPath), 'does-not-exist.mjs')), false)
})
