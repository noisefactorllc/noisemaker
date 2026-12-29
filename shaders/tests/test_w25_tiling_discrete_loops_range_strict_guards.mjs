import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'

import * as tiling from '../../scripts/check-w25-tiling.mjs'
import { parseDiscreteIntArgs } from '../../scripts/check-w25-discrete-ints.mjs'
import { parseLoopCheckArgs } from '../../scripts/check-w25-loops.mjs'
import { quantizedLoopRates, scanEffectLoopTerms, scanPlaybackTerms, scanShaderLoopTerms } from '../../scripts/lib/w25-loop-check.mjs'
import { parseNoiseRangeArgs } from '../../scripts/check-w25-noise-range.mjs'

test('tiling programs bind the canonical mashup and remap textures', () => {
    const mashup = tiling.buildTilingCheckDsl('mixer/mashup', { func: 'mashup' })
    assert.ok(mashup.includes('mashup(baseTex: read(o1), layer0Tex: read(o2))'))
    const remap = tiling.buildTilingCheckDsl('synth/remap', { func: 'remap' })
    assert.ok(remap.includes('zone0Tex: read(o1)'))
})

test('tiling only accepts a complete renderable selection', () => {
    const summary = { exact: ['a/z'], overlap: ['a/b'], none: ['a/c'] }
    assert.deepEqual(tiling.selectTilingEffects(summary, null), ['a/b', 'a/z'])
    assert.deepEqual(tiling.selectTilingEffects(summary, ['a/b']), ['a/b'])
    for (const ids of [[], ['a/c'], ['a/b', 'a/missing']]) {
        assert.throws(() => tiling.selectTilingEffects(summary, ids), /tileable/)
    }
})

test('tiling surfaces backend errors even after a successful comparison', () => {
    assert.doesNotThrow(() => tiling.assertTilingPageClean('webgl2', []))
    assert.throws(() => tiling.assertTilingPageClean('webgpu', ['shader error']), /webgpu.*shader error/)
})

test('loop terms distinguish exact zero comparisons and inspect time initializers', () => {
    for (const comparison of ['time == 0.5', '0.50 == time', 'time == 0.01', '10.0 == time']) {
        assert.deepEqual(scanShaderLoopTerms(comparison), [])
        assert.deepEqual(scanPlaybackTerms(comparison), [])
    }
    for (const comparison of ['time == 0.0', '0.00 == time', '0 == u.time']) {
        assert.deepEqual(scanShaderLoopTerms(comparison).map(hit => hit.rule), ['time-zero-branch'])
        assert.deepEqual(scanPlaybackTerms(comparison), ['frame-zero-branch'])
    }
    assert.deepEqual(scanShaderLoopTerms('0.0 != time').map(hit => hit.rule), ['time-zero-branch'])
    assert.deepEqual(scanShaderLoopTerms('let time = floor(u.time);').map(hit => hit.rule), ['monotonic-integer-time'])
    assert.deepEqual(scanShaderLoopTerms('float time = hash(uniforms.time);').map(hit => hit.rule), ['linear-time-in-noise-or-hash'])
})

test('loop terms label findings with their program and stage source paths', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-terms-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const id = 'synth/probe'
    for (const file of ['glsl/main.frag', 'wgsl/main.wgsl']) {
        const target = path.join(root, 'shaders/effects', id, file)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, 'if (time == 0.0) {}')
    }
    assert.deepEqual(scanEffectLoopTerms(root, id).map(hit => hit.file), [
        'synth/probe/glsl/main.frag', 'synth/probe/wgsl/main.wgsl',
    ])
})

test('playback terms inspect each balanced blend and both quantization orders', () => {
    const envelope = 'float s = sin(time * PI); float e = s * s; '
    assert.deepEqual(scanPlaybackTerms(envelope + 'x = mix(a, vec2(1, 2), e) + mix(c, d, t);'), ['seam-envelope'])
    assert.deepEqual(scanPlaybackTerms(envelope + 'x = mix(a, b, mix(c, e, t));'), [])
    assert.deepEqual(quantizedLoopRates({ main: {
        glsl: 'int x = int(fract(time) * 4.0);',
        wgsl: 'let y = floor(8.0 * fract(u.time)); // floor(9 * fract(time))',
    } }), [4, 8])
})

test('loop terms retain source lines across nested and line comments', () => {
    for (const ending of ['\n', '\r', '\r\n']) {
        const source = [
            '// /*',
            'let n = floor(time);',
            '/* outer',
            '/* inner */ floor(time);',
            '*/',
            'let x = bitcast<u32>(time);',
        ].join(ending)
        assert.deepEqual(scanShaderLoopTerms(source).map(({ line, rule }) => [line, rule]), [
            [2, 'monotonic-integer-time'],
            [6, 'raw-time-bitcast'],
        ])
    }
})

test('tiling validates pixel buffer types across realms', () => {
    const { views, big, unsigned, bytes } = runInNewContext(`({
        views: [1, 2].map(x => new DataView(Uint8Array.of(x).buffer)),
        big: new BigInt64Array(0),
        unsigned: new BigUint64Array(0),
        bytes: Uint8Array.of(1, 0, 0, 255)
    })`)
    assert.throws(() => tiling.comparePixels(...views), TypeError)
    assert.throws(() => tiling.comparePixels(big, big), TypeError)
    assert.throws(() => tiling.comparePixels(unsigned, unsigned), TypeError)
    assert.deepEqual(tiling.comparePixels(bytes, [2, 0, 0, 255]), { count: 1, max: 1 })
})

test('check-w25-tiling.mjs rejects NaN pixels in comparePixels and malformed --effects entries', () => {
    assert.equal(typeof tiling.comparePixels, 'function')
    assert.throws(() => tiling.comparePixels(null, [0, 0, 0, 255]), TypeError)
    assert.throws(() => tiling.comparePixels([NaN, 0, 0, 255], [0, 0, 0, 255]), RangeError)
    assert.throws(() => tiling.comparePixels([0, 0, 0, 255], [Infinity, 0, 0, 255]), RangeError)
    assert.throws(() => tiling.parseTilingArgs(['--effects', 'synth/noise\0bad']), /without NUL bytes|NUL/i)
    assert.throws(() => tiling.parseTilingArgs(['--effects', 'synth/noise,,synth/solid']), /empty/i)
    assert.throws(() => tiling.parseTilingArgs(['--effects', 'synth/noise,--bad']), /flag prefix|must not start with/i)
})

test('check-w25-discrete-ints.mjs, check-w25-loops.mjs, and check-w25-noise-range.mjs reject NUL-byte CLI values', () => {
    assert.throws(() => parseDiscreteIntArgs(['--fixture', '/tmp/def\0.json']), /without NUL bytes|NUL/i)
    assert.throws(() => parseLoopCheckArgs(['--effect', 'synth/noise\0bad']), /without NUL bytes|NUL/i)
    assert.throws(() => parseLoopCheckArgs(['--dsl', 'search synth\0']), /without NUL bytes|NUL/i)
    assert.throws(() => parseNoiseRangeArgs(['--effect', 'synth/noise\0bad']), /without NUL bytes|NUL/i)
})

test('check-w25-tiling.mjs rejects malformed effectId segments, non-string --effects values, and non-string isDirectEntry argv1', () => {
    for (const badId of ['blur', '/blur', 'filter/', '   /blur', 'filter/   ', 'a/b/c']) {
        assert.throws(() => tiling.buildTilingCheckDsl(badId, { func: 'blur' }), TypeError)
    }

    assert.throws(() => tiling.parseTilingArgs(['--effects', 123]), TypeError)
    assert.throws(() => tiling.parseTilingArgs(['--effects', null]), TypeError)
    assert.throws(() => tiling.parseTilingArgs(['--effects', {}]), TypeError)
    assert.throws(() => tiling.parseTilingArgs(['--effects']), /--effects requires/)

    assert.equal(typeof tiling.isDirectEntry, 'function')
    const scriptPath = fileURLToPath(new URL('../../scripts/check-w25-tiling.mjs', import.meta.url))
    assert.equal(tiling.isDirectEntry(scriptPath), true)
    assert.equal(tiling.isDirectEntry(fileURLToPath(import.meta.url)), false)
    assert.equal(tiling.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(tiling.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(tiling.isDirectEntry(''), false)
    assert.equal(tiling.isDirectEntry(null), false)
    assert.equal(tiling.isDirectEntry(123), false)
})

test('check-w25-tiling.mjs validates dense string CLI entries upfront before parsing flags', () => {
    assert.throws(() => tiling.parseTilingArgs(['--unknown', 123]), TypeError)
    assert.throws(() => tiling.parseTilingArgs(['--static-only', '--static-only', 123]), TypeError)
    const sparseAfterUnknown = ['--unknown']
    sparseAfterUnknown.length = 2
    assert.throws(() => tiling.parseTilingArgs(sparseAfterUnknown), TypeError)
    const sparseAfterEffects = ['--effects']
    sparseAfterEffects.length = 2
    assert.throws(() => tiling.parseTilingArgs(sparseAfterEffects), TypeError)
})
