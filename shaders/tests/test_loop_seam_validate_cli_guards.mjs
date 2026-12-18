import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    parseInteger,
    parseLoopSeamArgs,
    parseSize,
} from '../../scripts/loop-seam.mjs'
import {
    compareSeamFrames,
    measureLoopSeam,
    renderSeamFrames,
} from '../../scripts/lib/loop-seam.mjs'
import {
    DEFAULT_PACKAGE,
    parseValidatePortableArgs,
} from '../../scripts/validate-portable.mjs'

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
