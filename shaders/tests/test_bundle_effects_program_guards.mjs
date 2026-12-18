import test from 'node:test'
import assert from 'node:assert/strict'

import { loadEffectShaders } from '../../scripts/bundle-effects.js'

test('bundle-effects.js loadEffectShaders rejects traversal, NUL-byte, and prototype-key program names and non-plain glsl/wgsl maps', () => {
    assert.throws(
        () => loadEffectShaders('synth', 'noise', { 'synth/noise': { glsl: { '../escape': 'combined' } } }, false),
        /Invalid.*program|program name/i,
    )
    assert.throws(
        () => loadEffectShaders('synth', 'noise', { 'synth/noise': { wgsl: { 'sub/escape': 1 } } }, false),
        /Invalid.*program|program name/i,
    )
    assert.throws(
        () => loadEffectShaders('synth', 'noise', { 'synth/noise': { glsl: { 'bad\0prog': 'combined' } } }, false),
        /Invalid.*program|program name/i,
    )
    assert.throws(
        () => loadEffectShaders('synth', 'noise', { 'synth/noise': { glsl: { constructor: 'combined' } } }, false),
        /Invalid.*program|program name/i,
    )
    assert.throws(
        () => loadEffectShaders('synth', 'noise', { 'synth/noise': { glsl: [] } }, false),
        TypeError,
    )
    assert.throws(
        () => loadEffectShaders('synth', 'noise', { 'synth/noise': { wgsl: [] } }, false),
        TypeError,
    )
})
