import test from 'node:test'
import assert from 'node:assert/strict'

import * as harness from './scene-composition-harness.mjs'
import { checkPresentedTextureFinite } from './portable-presented-finite.js'
import {
    renderCaseAtFrame,
    runIsolatedCase,
} from './framing-corpus-lifecycle.mjs'

test('scene-composition-harness.mjs validates CLI args strictly and blocks prefix/NUL static path escapes', () => {
    assert.throws(() => harness.parseRunnerArgs('bad'), TypeError)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--backend', 'webgpu']), /once|duplicate/i)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--workers', 'NaN']), /positive integer|workers/i)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--workers', '0']), /positive integer|workers/i)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--retries', '-1']), /non-negative integer|retries/i)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--cycles', '0']), /positive integer|cycles/i)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--workers', '2', '--workers', '4']), /once|duplicate/i)
    assert.equal(typeof harness.resolveStaticFilePath, 'function')
    assert.equal(harness.resolveStaticFilePath('/../noisemaker-2.x-evil/secret.txt', '/tmp/noisemaker-2.x'), null)
    assert.equal(harness.resolveStaticFilePath('/index\0.html', '/tmp/noisemaker-2.x'), null)
    assert.equal(harness.resolveStaticFilePath('/%E0%A4%A', '/tmp/noisemaker-2.x'), null)
})

test('portable-presented-finite.js validates backend, textureId, and safe-integer texture dimensions', async () => {
    await assert.rejects(() => checkPresentedTextureFinite(null, 'o0'), TypeError)
    await assert.rejects(() => checkPresentedTextureFinite({ textures: new Map() }, ''), TypeError)
    const badBackend = {
        textures: new Map([['o0', { handle: {}, width: Number.MAX_SAFE_INTEGER + 1, height: 1 }]]),
        getName: () => 'webgl2',
    }
    await assert.rejects(() => checkPresentedTextureFinite(badBackend, 'o0'), /Invalid presented texture dimensions/i)
})

test('framing-corpus-lifecycle.mjs validates renderTime, expectedFrame, createRenderer, backend, and dsl', async () => {
    const fakeRenderer = { pipeline: { frameIndex: 0, backend: {} } }
    await assert.rejects(() => renderCaseAtFrame(fakeRenderer, NaN, 0), RangeError)
    await assert.rejects(() => renderCaseAtFrame(fakeRenderer, 0, -1), RangeError)
    await assert.rejects(() => renderCaseAtFrame(fakeRenderer, 0, Number.MAX_SAFE_INTEGER + 1), RangeError)
    await assert.rejects(() => runIsolatedCase(null, { dsl: 'x', backend: 'webgl2' }), TypeError)
    await assert.rejects(() => runIsolatedCase(() => ({}), null), TypeError)
    await assert.rejects(() => runIsolatedCase(() => ({}), { dsl: 'x', backend: 'metal' }), /backend/i)
    await assert.rejects(() => runIsolatedCase(() => ({}), { dsl: '', backend: 'webgl2' }), /dsl/i)
    await assert.rejects(() => runIsolatedCase(() => ({}), { dsl: 'x', backend: 'webgl2', renderTime: Infinity }), RangeError)
})
