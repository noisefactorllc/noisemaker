import test from 'node:test'
import assert from 'node:assert/strict'

import { preparePresentedCatalog } from './portable-presented-catalog.mjs'
import { renderCatalogCase } from './portable-catalog-render.mjs'
import {
    nearOutput,
    provable,
    proveProgram,
    readProgram,
} from './camera-migration-projection.mjs'

test('portable-presented-catalog.mjs rejects non-string, blank, and NUL-byte root paths', () => {
    assert.throws(() => preparePresentedCatalog(null), TypeError)
    assert.throws(() => preparePresentedCatalog('   '), TypeError)
    assert.throws(() => preparePresentedCatalog('/tmp/repo\0bad'), /without NUL bytes/i)
})

test('portable-catalog-render.mjs rejects malformed options, NUL-byte repoRoot, and non-safe-integer resolutions', async () => {
    await assert.rejects(() => renderCatalogCase(null), TypeError)
    await assert.rejects(() => renderCatalogCase([]), TypeError)
    await assert.rejects(
        () => renderCatalogCase({
            mode: 'native',
            backend: 'webgl2',
            repoRoot: '/tmp/repo\0bad',
            effectId: 'synth/noise',
            renderCase: { effects: ['synth/noise'], resolution: [8, 8], dsl: 'search synth\nnoise().write(o0)\nrender(o0)' },
        }),
        /without NUL bytes/i,
    )
    await assert.rejects(
        () => renderCatalogCase({
            mode: 'modules',
            backend: 'webgl2',
            repoRoot: '/tmp/repo',
            effectId: 'synth/noise',
            renderCase: { effects: ['synth/noise'], resolution: [Number.MAX_SAFE_INTEGER + 1, 8], dsl: 'search synth\nnoise().write(o0)\nrender(o0)' },
        }),
        /resolution/i,
    )
})

test('camera-migration-projection.mjs validates source strings, reports, line numbers, and point/output bounds', () => {
    assert.throws(() => readProgram(null), TypeError)
    assert.throws(() => provable(null, 1), TypeError)
    assert.throws(() => provable([], 0), RangeError)
    assert.throws(() => provable([], Number.MAX_SAFE_INTEGER + 1), RangeError)
    assert.throws(() => nearOutput(null, { width: 100, height: 100 }), TypeError)
    assert.throws(() => nearOutput([0, 0], { width: 0, height: 100 }), RangeError)
    assert.throws(() => proveProgram(123, 'search synth\nnoise().write(o0)\nrender(o0)'), TypeError)
    assert.throws(() => proveProgram('case', null), TypeError)
})
