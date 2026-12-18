import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'

import {
    parseArgs as parseAuditArgs,
    isAncestor,
    migrationClosed,
    exportReferenceSource,
} from '../../scripts/audit-portable-migration.mjs'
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
