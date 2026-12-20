import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import * as loopSeamMod from '../../scripts/loop-seam.mjs'
const {
    parseInteger,
    parseLoopSeamArgs,
    parseSize,
} = loopSeamMod
import {
    compareSeamFrames,
    measureLoopSeam,
    renderSeamFrames,
} from '../../scripts/lib/loop-seam.mjs'
import * as validatePortableMod from '../../scripts/validate-portable.mjs'
const {
    DEFAULT_PACKAGE,
    parseValidatePortableArgs,
    readPackageDirectory,
    validatePortable,
} = validatePortableMod

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const LOOP_SEAM_SCRIPT = path.join(REPO_ROOT, 'scripts/loop-seam.mjs')
const VALIDATE_SCRIPT = path.join(REPO_ROOT, 'scripts/validate-portable.mjs')

test('loop-seam CLI imports cleanly without running main and validates dimensions, bounds, and backend', () => {
    const importRes = spawnSync(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            `await import(${JSON.stringify(pathToFileURL(LOOP_SEAM_SCRIPT).href)}); console.log('IMPORT_OK')`,
        ],
        { encoding: 'utf8', timeout: 15000 }
    )
    assert.equal(importRes.status, 0, importRes.stderr)
    assert.match(importRes.stdout, /IMPORT_OK/)
    assert.equal(importRes.stderr, '')

    assert.deepEqual(parseSize('64x32'), { width: 64, height: 32 })
    assert.throws(() => parseSize('0x64'), /positive integers/)
    assert.throws(() => parseSize('64x0'), /positive integers/)
    assert.throws(() => parseSize('bad'), /--size must be/)
    assert.equal(parseInteger('frames', '12', 1), 12)
    assert.throws(() => parseInteger('frames', '0', 1), /integer >= 1/)
    assert.throws(() => parseInteger('frames', '99999999999999999999', 1), /integer >= 1/)

    assert.deepEqual(parseLoopSeamArgs(['prog.dsl', '--backend', 'webgpu', '--size', '32x16', '--frames', '10']), {
        programPath: 'prog.dsl',
        backend: 'webgpu',
        width: 32,
        height: 16,
        frames: 10,
        warmupLoops: 0,
        out: undefined,
    })
    assert.throws(() => parseLoopSeamArgs([]), /Usage:/)
    assert.throws(() => parseLoopSeamArgs(['a.dsl', 'b.dsl']), /Usage:/)
    assert.throws(() => parseLoopSeamArgs(['a.dsl', '--backend', 'invalid']), /--backend must be/)
})

test('loop-seam library validates renderSeamFrames bounds, integer dimensions, and measureLoopSeam inputs', async () => {
    await assert.rejects(() => renderSeamFrames(null), TypeError)
    await assert.rejects(
        () => renderSeamFrames({ pipeline: null, render: () => {}, frames: 10, warmupLoops: 0, from: 0, to: 1 }),
        TypeError
    )
    await assert.rejects(
        () => renderSeamFrames({ pipeline: {}, render: () => {}, frames: 10, warmupLoops: 0, from: -1, to: 1 }),
        /Invalid start frame index/
    )
    await assert.rejects(
        () => renderSeamFrames({ pipeline: {}, render: () => {}, frames: 10, warmupLoops: 0, from: 5, to: 2 }),
        /Invalid end frame index/
    )

    // Fractional dimensions must be rejected even if width * height is an integer
    assert.throws(
        () => compareSeamFrames(
            { width: 1.5, height: 2, data: new Uint8Array(12) },
            { width: 1.5, height: 2, data: new Uint8Array(12) }
        ),
        /Frame dimensions differ or are empty/
    )

    await assert.rejects(() => measureLoopSeam(''), TypeError)
    await assert.rejects(() => measureLoopSeam(null), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { backend: Symbol('gpu') }), /--backend must be/)
    await assert.rejects(() => measureLoopSeam('render(o0)', { seekFrames: null }), TypeError)
})

test('loop-seam CLI preflights programPath and --out paths and guards isDirectEntry argv1', async () => {
    assert.equal(typeof loopSeamMod.assertLoopSeamPaths, 'function')
    assert.equal(typeof loopSeamMod.isDirectEntry, 'function')

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-loop-seam-paths-'))
    try {
        const progFile = path.join(tmp, 'prog.dsl')
        const progDir = path.join(tmp, 'prog-dir')
        const fileOut = path.join(tmp, 'file-out')
        const okOut = path.join(tmp, 'ok-out')
        fs.writeFileSync(progFile, 'render(o0)\n')
        fs.mkdirSync(progDir)
        fs.writeFileSync(fileOut, 'not a dir\n')
        fs.mkdirSync(okOut)

        await assert.rejects(() => loopSeamMod.assertLoopSeamPaths(progDir), /program path must be a regular file/)
        await assert.rejects(() => loopSeamMod.assertLoopSeamPaths(path.join(tmp, 'missing.dsl')), /program path must be a regular file/)
        await assert.rejects(() => loopSeamMod.assertLoopSeamPaths(progFile, fileOut), /--out path exists and is not a directory/)
        await assert.doesNotReject(() => loopSeamMod.assertLoopSeamPaths(progFile, okOut))
        await assert.doesNotReject(() => loopSeamMod.assertLoopSeamPaths(progFile, path.join(tmp, 'new-out')))
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    assert.equal(loopSeamMod.isDirectEntry(LOOP_SEAM_SCRIPT), true)
    assert.equal(loopSeamMod.isDirectEntry(VALIDATE_SCRIPT), false)
    assert.equal(loopSeamMod.isDirectEntry(''), false)
    assert.equal(loopSeamMod.isDirectEntry(null), false)
    assert.equal(loopSeamMod.isDirectEntry(123), false)
    assert.equal(loopSeamMod.isDirectEntry('/tmp/loop-seam\0.mjs'), false)
})

test('validate-portable CLI parser rejects extra positionals, single-dash flags, duplicate or invalid --backend', () => {
    assert.deepEqual(parseValidatePortableArgs([]), { location: DEFAULT_PACKAGE, backend: undefined })
    assert.deepEqual(parseValidatePortableArgs(['--backend=webgpu']), { location: DEFAULT_PACKAGE, backend: 'webgpu' })
    assert.throws(() => parseValidatePortableArgs(['--backend', 'opengl']), /--backend must be webgl2 or webgpu/)
    assert.throws(() => parseValidatePortableArgs(['--backend', '-x']), /--backend requires a value/)
    assert.throws(() => parseValidatePortableArgs(['--backend', 'webgl2', '--backend', 'webgpu']), /only be passed once/)
    assert.throws(() => parseValidatePortableArgs(['-x']), /unknown option -x/)
    assert.throws(() => parseValidatePortableArgs(['pkgA', 'pkgB']), /unexpected extra package argument/)

    const cliExtra = spawnSync(process.execPath, [VALIDATE_SCRIPT, DEFAULT_PACKAGE, DEFAULT_PACKAGE], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliExtra.status, 1)
    assert.match(cliExtra.stderr, /unexpected extra package argument/)

    const cliInvalidBackend = spawnSync(process.execPath, [VALIDATE_SCRIPT, '--backend', 'opengl'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliInvalidBackend.status, 1)
    assert.match(cliInvalidBackend.stderr, /--backend must be webgl2 or webgpu/)
})

test('validate-portable guards trailing --backend lookahead, throwing toStringTag, non-regular files, and readPackageDirectory file paths', async () => {
    // 1. Trailing --backend must not read inherited Array.prototype[1]
    const prevIdx1 = Object.getOwnPropertyDescriptor(Array.prototype, 1)
    try {
        Object.defineProperty(Array.prototype, 1, { value: 'webgl2', configurable: true, writable: true })
        assert.throws(() => parseValidatePortableArgs(['--backend']), /--backend requires a value/)
    } finally {
        if (prevIdx1) Object.defineProperty(Array.prototype, 1, prevIdx1)
        else delete Array.prototype[1]
    }

    // 2. Throwing Symbol.toStringTag on null-prototype backend option must not crash formatting
    const badBackend = Object.create(null)
    Object.defineProperty(badBackend, Symbol.toStringTag, {
        get() { throw new Error('tag boom') },
    })
    await assert.rejects(
        () => validatePortable(DEFAULT_PACKAGE, { backend: badBackend }),
        /--backend must be webgl2 or webgpu, not \[unformattable\]/,
    )

    // 3. readPackageDirectory rejects a regular file path with TypeError
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-valport-'))
    const regularFile = path.join(tmpDir, 'not-a-dir.txt')
    fs.writeFileSync(regularFile, 'hello')
    try {
        assert.throws(() => readPackageDirectory(regularFile), /not a directory/i)

        // 4. validatePortable rejects non-directory, non-regular-file stat targets without calling readFileSync
        const origStatSync = fs.statSync
        const origReadFileSync = fs.readFileSync
        let readCalled = false
        fs.statSync = () => ({ isDirectory: () => false, isFile: () => false })
        fs.readFileSync = () => {
            readCalled = true
            throw new Error('should not read non-regular file')
        }
        try {
            const problems = await validatePortable(regularFile)
            assert.equal(readCalled, false)
            assert.equal(problems.length, 1)
            assert.equal(problems[0].code, 'unreadable-package')
            assert.match(problems[0].message, /not a regular file or directory/)
        } finally {
            fs.statSync = origStatSync
            fs.readFileSync = origReadFileSync
        }

        // 5. validatePortable tolerates a throwing error.message getter when reading fails
        const throwingErr = {}
        Object.defineProperty(throwingErr, 'message', {
            get() { throw new Error('message getter boom') },
        })
        fs.readFileSync = () => { throw throwingErr }
        try {
            const problems = await validatePortable(regularFile)
            assert.equal(problems.length, 1)
            assert.equal(problems[0].code, 'unreadable-package')
            assert.match(problems[0].message, /could not read package/)
        } finally {
            fs.readFileSync = origReadFileSync
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('validate-portable exports isDirectEntry and guards non-string argv1', () => {
    assert.equal(typeof validatePortableMod.isDirectEntry, 'function')
    assert.equal(validatePortableMod.isDirectEntry(VALIDATE_SCRIPT), true)
    assert.equal(validatePortableMod.isDirectEntry(''), false)
    assert.equal(validatePortableMod.isDirectEntry(null), false)
    assert.equal(validatePortableMod.isDirectEntry(123), false)
    assert.equal(validatePortableMod.isDirectEntry(Buffer.from(VALIDATE_SCRIPT)), false)
    assert.equal(validatePortableMod.isDirectEntry(pathToFileURL(VALIDATE_SCRIPT)), false)
    assert.equal(validatePortableMod.isDirectEntry(path.join(path.dirname(VALIDATE_SCRIPT), 'does-not-exist.mjs')), false)
})
