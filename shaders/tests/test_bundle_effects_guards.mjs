import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadEffectShaders, parseBundleEffectsArgs } from '../../scripts/bundle-effects.js'

test('loadEffectShaders rejects path traversal and non-shared include paths', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-effects-'))
    try {
        const effectsRoot = path.join(tmp, 'effects')
        const sharedRoot = path.join(tmp, 'shaders')
        fs.mkdirSync(path.join(effectsRoot, 'synth', 'probe', 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(sharedRoot, 'shared'), { recursive: true })
        fs.writeFileSync(path.join(tmp, 'secret.glsl'), '// outside shared root\n')
        fs.writeFileSync(path.join(effectsRoot, 'synth', 'probe', 'glsl', 'main.glsl'), 'void main() {}\n')

        assert.throws(
            () => loadEffectShaders(
                'synth',
                'probe',
                { 'synth/probe': { glsl: { main: 'combined' }, includes: ['shared/../../secret.glsl'] } },
                false,
                { effectsRoot, sharedRoot }
            ),
            /invalid shared shader include path/
        )
        assert.throws(
            () => loadEffectShaders(
                'synth',
                'probe',
                { 'synth/probe': { glsl: { main: 'combined' }, includes: ['../secret.glsl'] } },
                false,
                { effectsRoot, sharedRoot }
            ),
            /invalid shared shader include path/
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('loadEffectShaders guards null manifests, prototype keys, and null glsl stage entries', () => {
    assert.deepEqual(loadEffectShaders('synth', 'probe', null, false), {})
    assert.deepEqual(loadEffectShaders('synth', 'toString', {}, false), {})
    assert.deepEqual(
        loadEffectShaders('synth', 'probe', { 'synth/probe': { glsl: { main: null } } }, false),
        { main: {} }
    )
})

test('parseBundleEffectsArgs validates required option values and unknown flags', () => {
    assert.deepEqual(
        parseBundleEffectsArgs(['--namespace', 'synth', '--effect', 'noise', '--minify-shaders']),
        { specificNamespace: 'synth', specificEffect: 'noise', minifyShaders: true }
    )
    assert.throws(() => parseBundleEffectsArgs(['--namespace']), /--namespace requires a value/)
    assert.throws(() => parseBundleEffectsArgs(['--namespace', '--minify-shaders']), /--namespace requires a value/)
    assert.throws(() => parseBundleEffectsArgs(['--effect']), /--effect requires a value/)
    assert.throws(() => parseBundleEffectsArgs(['--unknown']), /Unknown option/)
})
