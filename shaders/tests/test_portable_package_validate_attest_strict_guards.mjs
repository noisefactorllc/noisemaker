import test from 'node:test'
import assert from 'node:assert/strict'

import { collectionPackage, packageEntries } from '../../scripts/package-portable.mjs'
import { parseValidatePortableArgs, readPackageDirectory } from '../../scripts/validate-portable.mjs'
import { attestPortableCatalog } from '../../scripts/attest-portable-catalog.mjs'

test('package-portable.mjs explicitly rejects NUL bytes in dir and output paths', () => {
    assert.throws(() => collectionPackage('/tmp/dir\0bad', '/tmp/out'), /without NUL bytes/i)
    assert.throws(() => collectionPackage('/tmp/dir', '/tmp/out\0bad'), /without NUL bytes/i)
    assert.throws(() => packageEntries('/tmp/dir\0bad'), /without NUL bytes/i)
})

test('validate-portable.mjs explicitly rejects NUL bytes in directory and CLI package paths', () => {
    assert.throws(() => readPackageDirectory('/tmp/pkg\0bad'), /without NUL bytes/i)
    assert.throws(() => parseValidatePortableArgs(['/tmp/pkg\0.zip']), /NUL/i)
})

test('attest-portable-catalog.mjs explicitly rejects NUL bytes in repoRoot', () => {
    assert.throws(() => attestPortableCatalog('/tmp/repo\0bad'), /without NUL bytes/i)
})
