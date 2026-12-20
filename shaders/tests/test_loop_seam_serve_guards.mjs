import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

import {
    parseInteger,
    parseLoopSeamArgs,
    parseSize,
} from '../../scripts/loop-seam.mjs'
import {
    irregularSteps,
    measureLoopSeam,
    seamFrames,
    seamFrameTime,
} from '../../scripts/lib/loop-seam.mjs'
import {
    isPathInsideRoot,
    parseServerPort,
} from '../scripts/serve.js'

test('scripts/loop-seam rejects blank positional paths and invalid parseInteger name or min arguments', () => {
    assert.throws(() => parseLoopSeamArgs(['   ']), /Usage|program|non-empty/i)
    assert.throws(() => parseLoopSeamArgs(['   ', '--backend', 'webgl2']), /Usage|program|non-empty/i)
    assert.throws(() => parseInteger('', '10', 0), TypeError)
    assert.throws(() => parseInteger(null, '10', 0), TypeError)
    assert.throws(() => parseInteger('frames', '10', Number.NaN), TypeError)
    assert.throws(() => parseInteger('frames', '10', '1'), TypeError)
    assert.throws(() => parseInteger('frames', '10', 1.5), TypeError)
})

test('scripts/lib/loop-seam guards safe integer bounds and validates effects, meshInputs, and shared options before browser launch', async () => {
    const unsafe = Number.MAX_SAFE_INTEGER + 2
    assert.throws(() => seamFrameTime(unsafe, 60, 0), /Invalid frame index/)
    assert.throws(() => seamFrameTime(0, unsafe, 0), /Invalid frame count/)
    assert.throws(() => seamFrameTime(0, 60, unsafe), /Invalid warmup loops/)
    assert.throws(() => seamFrames(unsafe, 0), /Invalid frame count/)
    assert.throws(() => seamFrames(1_000_000_000, 10_000_000), /exceeds safe integer|overflow/i)
    assert.throws(() => irregularSteps([], unsafe), /Invalid frame count/)

    await assert.rejects(() => measureLoopSeam('render(o0)', { effects: 'synth/noise' }), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { effects: [123] }), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { effects: ['   '] }), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { meshInputs: 'mesh.obj' }), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { meshInputs: [null] }), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { meshInputs: [{ path: '', mesh: 'mesh0' }] }), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { shared: [] }), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { shared: { baseUrl: '', browser: {} } }), TypeError)
    await assert.rejects(() => measureLoopSeam('render(o0)', { shared: { baseUrl: 'http://127.0.0.1:8080', browser: null } }), TypeError)
})

test('shaders/scripts/serve.js validates parseServerPort fallback and rejects blank or NUL-byte paths in isPathInsideRoot', () => {
    assert.throws(() => parseServerPort(undefined, -1), RangeError)
    assert.throws(() => parseServerPort(undefined, 70000), RangeError)
    assert.throws(() => parseServerPort(undefined, Number.NaN), RangeError)
    assert.throws(() => parseServerPort('', 'bad'), RangeError)
    assert.throws(() => parseServerPort(null, null), RangeError)

    assert.equal(isPathInsideRoot('   ', '/tmp/a'), false)
    assert.equal(isPathInsideRoot('/tmp', '   '), false)
    assert.equal(isPathInsideRoot('/tmp\0bad', '/tmp/a'), false)
    assert.equal(isPathInsideRoot('/tmp', '/tmp/a\0b'), false)
})

test('scripts/loop-seam rejects RGBA size overflow, warmup/frame product overflow, and directory program paths', () => {
    assert.throws(() => parseSize('1000000000x1000000000'), /exceed safe RGBA byte size/)
    assert.throws(() => parseSize(`1x${Number.MAX_SAFE_INTEGER}`), /exceed safe RGBA byte size/)
    assert.throws(
        () => parseLoopSeamArgs(['prog.dsl', '--frames', '1000000000', '--warmup-loops', '10000000']),
        /exceed safe integer range/,
    )

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-seam-cli-dir-'))
    const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/loop-seam.mjs')
    try {
        const res = spawnSync(process.execPath, [scriptPath, tmpDir], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(res.status, 1)
        assert.match(res.stderr, /program path must be a regular file/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})
