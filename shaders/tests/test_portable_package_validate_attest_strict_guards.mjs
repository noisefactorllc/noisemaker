import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    collectionPackage,
    packageEntries,
    packagePortable,
    parsePackagePortableArgs,
    zipEntries,
} from '../../scripts/package-portable.mjs'
import {
    DEFAULT_PACKAGE,
    parseValidatePortableArgs,
    readPackageDirectory,
    validatePortable,
} from '../../scripts/validate-portable.mjs'
import { attestPortableCatalog } from '../../scripts/attest-portable-catalog.mjs'

test('package-portable.mjs explicitly rejects NUL bytes in dir and output paths', () => {
    assert.throws(() => collectionPackage('/tmp/dir\0bad', '/tmp/out'), /without NUL bytes/i)
    assert.throws(() => collectionPackage('/tmp/dir', '/tmp/out\0bad'), /without NUL bytes/i)
    assert.throws(() => packageEntries('/tmp/dir\0bad'), /without NUL bytes/i)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-coll-dir-guards-'))
    const filePath = path.join(tmp, 'regular-file')
    const missingDir = path.join(tmp, 'missing-dir')
    const validDir = path.join(tmp, 'valid-dir')
    try {
        fs.writeFileSync(filePath, 'not a dir\n')
        fs.mkdirSync(validDir, { recursive: true })
        assert.throws(() => collectionPackage(filePath, path.join(tmp, 'out')), /Effect directory not found/)
        assert.throws(() => collectionPackage(missingDir, path.join(tmp, 'out')), /Effect directory not found/)
        assert.throws(() => collectionPackage(validDir, filePath), /Collection output path must be a directory/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('package-portable.mjs guards sparse arrays, NUL paths, and non-canonical ZIP entry names', () => {
    assert.throws(() => packagePortable('/tmp/dir\0bad', '/tmp/out.zip'), /without NUL bytes/i)
    assert.throws(() => packagePortable('/tmp/dir', '/tmp/out\0bad.zip'), /without NUL bytes/i)
    assert.throws(() => parsePackagePortableArgs(['/tmp/dir\0bad']), /NUL/i)
    assert.throws(() => parsePackagePortableArgs(['/tmp/dir', '/tmp/out\0bad.zip']), /NUL/i)

    const sparseArgv = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: '/tmp/inherited-dir', configurable: true, writable: true })
    try {
        assert.throws(() => parsePackagePortableArgs(sparseArgv), TypeError)
    } finally {
        delete Array.prototype[0]
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-portable-strict-'))
    try {
        const sample = path.join(tmp, 'sample.txt')
        fs.writeFileSync(sample, 'hello')

        assert.throws(() => zipEntries([['sample.txt', `${sample}\0bad`]]), /NUL/i)
        assert.throws(() => zipEntries([['./sample.txt', sample]]), /Unsafe ZIP entry/i)
        assert.throws(() => zipEntries([['dir//sample.txt', sample]]), /Unsafe ZIP entry/i)
        assert.throws(() => zipEntries([['dir/', sample]]), /Unsafe ZIP entry/i)

        const sparseEntries = new Array(1)
        Object.defineProperty(Array.prototype, 0, { value: ['sample.txt', sample], configurable: true, writable: true })
        try {
            assert.throws(() => zipEntries(sparseEntries), TypeError)
        } finally {
            delete Array.prototype[0]
        }

        const sparseTuple = new Array(2)
        Object.defineProperty(Array.prototype, 0, { value: 'sample.txt', configurable: true, writable: true })
        Object.defineProperty(Array.prototype, 1, { value: sample, configurable: true, writable: true })
        try {
            assert.throws(() => zipEntries([sparseTuple]), TypeError)
        } finally {
            delete Array.prototype[0]
            delete Array.prototype[1]
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('validate-portable.mjs explicitly rejects NUL bytes in directory and CLI package paths', () => {
    assert.throws(() => readPackageDirectory('/tmp/pkg\0bad'), /without NUL bytes/i)
    assert.throws(() => parseValidatePortableArgs(['/tmp/pkg\0.zip']), /NUL/i)
})

test('validate-portable.mjs guards sparse argv, NUL locations, and unformattable backend options', async () => {
    const sparseArgv = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: '/tmp/inherited.zip', configurable: true, writable: true })
    try {
        assert.throws(() => parseValidatePortableArgs(sparseArgv), TypeError)
    } finally {
        delete Array.prototype[0]
    }

    const sparseBackend = ['--backend', undefined]
    delete sparseBackend[1]
    Object.defineProperty(Array.prototype, 1, { value: 'webgl2', configurable: true, writable: true })
    try {
        assert.throws(() => parseValidatePortableArgs(sparseBackend), TypeError)
    } finally {
        delete Array.prototype[1]
    }

    assert.throws(() => parseValidatePortableArgs(['--backend', 123]), TypeError)

    const nulResult = await validatePortable('/tmp/pkg\0bad')
    assert.equal(nulResult.length, 1)
    assert.equal(nulResult[0].code, 'missing-package')
    assert.equal(nulResult[0].message, 'invalid package location')

    const nullProtoBackend = Object.create(null)
    await assert.rejects(
        () => validatePortable(DEFAULT_PACKAGE, { backend: nullProtoBackend }),
        /--backend must be webgl2 or webgpu/,
    )
    const throwingBackend = { toString() { throw new Error('boom') } }
    await assert.rejects(
        () => validatePortable(DEFAULT_PACKAGE, { backend: throwingBackend }),
        /--backend must be webgl2 or webgpu/,
    )
})

test('attest-portable-catalog.mjs explicitly rejects NUL bytes in repoRoot', () => {
    assert.throws(() => attestPortableCatalog('/tmp/repo\0bad'), /without NUL bytes/i)
})

test('package-portable.mjs guards blank/NUL defaultProgram, file-backed collection target, missing ZIP entry files, and missing output parent dirs', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-portable-preflight-'))
    const defJsonName = ['definition', 'json'].join('.')
    try {
        const makeCollectionEffect = (name, defaultProgram) => {
            const dir = path.join(tmp, name)
            fs.mkdirSync(path.join(dir, 'glsl'), { recursive: true })
            fs.mkdirSync(path.join(dir, 'wgsl'), { recursive: true })
            fs.writeFileSync(path.join(dir, 'glsl', 'synthDemo.glsl'), 'void main() {}\n')
            fs.writeFileSync(path.join(dir, 'wgsl', 'synthDemo.wgsl'), '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n')
            fs.writeFileSync(path.join(dir, defJsonName), JSON.stringify({
                namespace: 'abstract',
                func: 'demo',
                passes: { scene: { program: 'synthDemo' } },
                defaultProgram,
            }))
            return dir
        }

        const blankProgDir = makeCollectionEffect('blank-prog', '   ')
        const nulProgDir = makeCollectionEffect('nul-prog', 'search abstract\0\ndemo().write(o0)')
        const validProgDir = makeCollectionEffect('valid-prog', 'search abstract\ndemo().write(o0)\nrender(o0)')
        const outDir = path.join(tmp, 'out')
        fs.mkdirSync(outDir, { recursive: true })

        assert.throws(
            () => collectionPackage(blankProgDir, outDir),
            /Catalog definition is missing a valid defaultProgram/,
        )
        assert.throws(
            () => collectionPackage(nulProgDir, outDir),
            /Catalog definition is missing a valid defaultProgram/,
        )

        const targetFile = path.join(outDir, 'demo')
        fs.writeFileSync(targetFile, 'blocking file\n')
        assert.throws(
            () => collectionPackage(validProgDir, outDir),
            /Collection target path must be a directory/,
        )

        const missingFile = path.join(tmp, 'does-not-exist.txt')
        assert.throws(
            () => zipEntries([['sample.txt', missingFile]]),
            /ZIP entry file must be a regular file/,
        )

        const missingParentZip = path.join(tmp, 'no-such-parent', 'out.zip')
        assert.throws(
            () => packagePortable(validProgDir, missingParentZip),
            /Output parent directory not found/,
        )
        const fileParentZip = path.join(targetFile, 'out.zip')
        assert.throws(
            () => packagePortable(validProgDir, fileParentZip),
            /Output parent directory not found/,
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
