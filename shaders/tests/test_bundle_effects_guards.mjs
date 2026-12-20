import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildEffectBundle, loadEffectShaders, parseBundleEffectsArgs } from '../../scripts/bundle-effects.js'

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

test('isSafeEffectSegment rejects control characters, line terminators, and outer whitespace across CLI, shader loading, and bundling', async () => {
    for (const bad of ['synth\ninject', 'synth\rinject', 'synth\u2028x', 'synth\u2029x', 'synth\x1bx', ' synth', 'synth ']) {
        assert.throws(() => parseBundleEffectsArgs(['--namespace', bad]), /Invalid --namespace/)
        assert.throws(() => parseBundleEffectsArgs(['--effect', bad]), /Invalid --effect/)
        assert.throws(() => loadEffectShaders(bad, 'probe', {}, false), TypeError)
        assert.throws(() => loadEffectShaders('synth', bad, {}, false), TypeError)
        assert.throws(
            () => loadEffectShaders('synth', 'probe', { 'synth/probe': { glsl: { [bad]: 'combined' } } }, false),
            /invalid shader program name/
        )
        await assert.rejects(() => buildEffectBundle(bad, 'probe', {}, false), TypeError)
        await assert.rejects(() => buildEffectBundle('synth', bad, {}, false), TypeError)
    }
})

test('loadEffectShaders ignores directory-named shaders, rejects non-array includes and file-backed shared root, and formats exotic include values', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-effects-dir-'))
    try {
        const effectsRoot = path.join(tmp, 'effects')
        const sharedRoot = path.join(tmp, 'shaders')
        const glslDir = path.join(effectsRoot, 'synth', 'probe', 'glsl')
        const wgslDir = path.join(effectsRoot, 'synth', 'probe', 'wgsl')
        fs.mkdirSync(path.join(glslDir, 'main.glsl'), { recursive: true })
        fs.mkdirSync(path.join(glslDir, 'split.vert'), { recursive: true })
        fs.writeFileSync(path.join(glslDir, 'split.frag'), 'void main() {}\n')
        fs.mkdirSync(path.join(wgslDir, 'main.wgsl'), { recursive: true })
        fs.mkdirSync(sharedRoot, { recursive: true })
        fs.writeFileSync(path.join(sharedRoot, 'shared'), 'not a directory\n')

        const shaders = loadEffectShaders(
            'synth',
            'probe',
            {
                'synth/probe': {
                    glsl: { main: 'combined', split: { v: 1, f: 1 } },
                    wgsl: { main: 1 },
                },
            },
            false,
            { effectsRoot, sharedRoot }
        )
        assert.deepEqual(shaders, { main: {}, split: { fragment: 'void main() {}\n' } })

        const arrayManifest = []
        arrayManifest['synth/probe'] = { glsl: { split: { f: 1 } } }
        assert.deepEqual(loadEffectShaders('synth', 'probe', arrayManifest, false, { effectsRoot, sharedRoot }), {})
        assert.deepEqual(
            loadEffectShaders('synth', 'probe', { 'synth/probe': [] }, false, { effectsRoot, sharedRoot }),
            {}
        )

        assert.throws(
            () => loadEffectShaders('synth', 'probe', { 'synth/probe': { includes: 'shared/util.glsl' } }, false, { effectsRoot, sharedRoot }),
            TypeError
        )
        assert.throws(
            () => loadEffectShaders('synth', 'probe', { 'synth/probe': { includes: [Symbol('bad')] } }, false, { effectsRoot, sharedRoot }),
            /invalid shared shader include path: Symbol\(bad\)/
        )
        const unformattable = {
            toString() { throw new Error('boom') },
            get [Symbol.toStringTag]() { throw new Error('tag') },
        }
        assert.throws(
            () => loadEffectShaders('synth', 'probe', { 'synth/probe': { includes: [unformattable] } }, false, { effectsRoot, sharedRoot }),
            /invalid shared shader include path: \[unformattable\]/
        )
        assert.throws(
            () => loadEffectShaders('synth', 'probe', { 'synth/probe': { includes: ['shared/util.glsl'] } }, false, { effectsRoot, sharedRoot }),
            /missing shared shader shaders\/shared\/util\.glsl/
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('buildEffectBundle tolerates a directory-named help.md without EISDIR', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-help-dir-'))
    try {
        const effectsRoot = path.join(tmp, 'effects')
        const sharedRoot = path.join(tmp, 'shaders')
        const outRoot = path.join(tmp, 'out')
        const effectDir = path.join(effectsRoot, 'synth', 'probe')
        fs.mkdirSync(path.join(effectDir, 'help.md'), { recursive: true })
        fs.mkdirSync(sharedRoot, { recursive: true })
        fs.writeFileSync(
            path.join(effectDir, 'definition.js'),
            'export default { name: "Probe", namespace: "synth", func: "probe", tags: ["starter"], globals: {}, passes: [] }\n'
        )

        const outfile = await buildEffectBundle('synth', 'probe', { 'synth/probe': {} }, false, {
            effectsRoot,
            sharedRoot,
            outRoot,
        })
        const built = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`)
        assert.equal(built.help, null)
        assert.equal(built.effectId, 'synth/probe')
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
