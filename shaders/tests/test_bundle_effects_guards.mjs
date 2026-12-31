import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as bundleEffectsMod from '../../scripts/bundle-effects.js'

const { buildDslSource, buildEffectBundle, loadEffectShaders, parseBundleEffectsArgs } = bundleEffectsMod

test('loadEffectShaders reports missing and empty declared stages instead of dropping them', () => {
    const effectsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-effects-'))
    try {
        for (const [stage, declaration] of [
            ['glsl/main.glsl', { glsl: { main: 'combined' } }],
            ['glsl/main.vert', { glsl: { main: { v: true } } }],
            ['glsl/main.frag', { glsl: { main: { f: true } } }],
            ['wgsl/main.wgsl', { wgsl: { main: 1 } }],
        ]) {
            const file = path.join(effectsRoot, 'synth', 'probe', stage)
            const load = () => loadEffectShaders('synth', 'probe', { 'synth/probe': declaration }, false, { effectsRoot })
            assert.throws(load, { message: 'synth/probe: missing shader ' + stage })
            fs.mkdirSync(path.dirname(file), { recursive: true })
            for (const source of ['', '  \n']) {
                fs.writeFileSync(file, source)
                assert.throws(load, { message: 'synth/probe: empty shader ' + stage })
            }
        }
    } finally {
        fs.rmSync(effectsRoot, { recursive: true, force: true })
    }
})

test('loadEffectShaders minifies block comments using the stage language', () => {
    const effectsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-effects-'))
    try {
        const dir = path.join(effectsRoot, 'synth', 'probe')
        fs.mkdirSync(path.join(dir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(dir, 'wgsl'))
        fs.writeFileSync(path.join(dir, 'glsl/main.frag'), 'float /* outer /* marker */ x = 1.;')
        fs.writeFileSync(path.join(dir, 'wgsl/main.wgsl'), 'let /* outer /* marker */ hidden */ x = 1.;')
        const manifest = { 'synth/probe': { glsl: { main: { f: true } }, wgsl: { main: 1 } } }
        const { main } = loadEffectShaders('synth', 'probe', manifest, true, { effectsRoot })
        assert.equal(main.fragment, 'float x=1.;\n')
        assert.equal(main.wgsl, 'let x=1.;\n')
    } finally {
        fs.rmSync(effectsRoot, { recursive: true, force: true })
    }
})

test('bundle starter inference honors explicit flags, pipeline inputs and agent surfaces', () => {
    const effect = { namespace: 'filter', func: 'probe', tags: ['starter'], starter: false }
    assert.equal(bundleEffectsMod.isStarterEffect(effect), false)
    assert.match(buildDslSource(effect), /\.probe\(\)/)
    for (const input of ['inputColor', 'inputTex3d', 'inputGeo', 'global_xyz0', 'o7']) {
        const pass = { inputs: { source: input } }
        for (const passes of [[pass], { main: pass }]) {
            assert.equal(bundleEffectsMod.isStarterEffect({ passes }), false)
            assert.equal(bundleEffectsMod.isStarterEffect({ passes, starter: true }), true)
        }
    }
    const passes = { main: { inputs: { position: 'global_xyz0' } } }
    assert.equal(bundleEffectsMod.isStarterEffect({ passes, textures: { global_xyz0: {} } }), true)
})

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

test('bundle-effects reports a failed build when an explicit selection matches no effects', () => {
    const script = fileURLToPath(new URL('../../scripts/bundle-effects.js', import.meta.url))
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-selection-'))
    try {
        for (const filters of [
            ['--namespace', 'nonexistentNamespace'],
            ['--effect', 'nonexistentEffect'],
            ['--namespace', 'synth', '--effect', 'nonexistentEffect'],
        ]) {
            const result = spawnSync(process.execPath, [script, ...filters, '--out', out], { encoding: 'utf8' })
            assert.equal(result.status, 1, result.stdout)
            assert.match(result.stderr, /No effects matched/)
            assert.doesNotMatch(result.stdout, /Built 0 effect bundles/)
        }
        assert.deepEqual(fs.readdirSync(out), [])
    } finally {
        fs.rmSync(out, { recursive: true, force: true })
    }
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

test('buildDslSource preserves the authored Wacky Worlds program', () => {
    const defaultProgram = 'search wacky\n\nrainbowRun().write(o0)\nrender(o0)'
    assert.equal(buildDslSource({ namespace: 'wacky', func: 'rainbowRun', defaultProgram }), defaultProgram)
})

test('buildDslSource preserves the camera and optics in scenery programs', () => {
    const defaultProgram = 'search scenery, filter\n\ncamera(fov: 55)\nvista().fxaa().write(o0)\nrender(o0)'
    assert.equal(buildDslSource({ namespace: 'scenery', func: 'vista', defaultProgram }), defaultProgram)
})

test('buildDslSource normalizes non-string/whitespace namespaces and rejects blank flows defaultProgram', () => {
    for (const badNamespace of [Symbol('ns'), Object.create(null), 123, {}, '   ']) {
        assert.equal(
            buildDslSource({ namespace: badNamespace, func: 'probe', tags: ['starter'] }),
            'probe()\n  .write(o0)\n\nrender(o0)',
        )
    }
    assert.equal(
        buildDslSource({ namespace: 'flows', defaultProgram: '   ', func: 'flowDemo', tags: ['starter'] }),
        'search flows\n\nflowDemo()\n  .write(o0)\n\nrender(o0)',
    )
})

test('loadEffectShaders rejects backslash shared includes and buildEffectBundle guards roots, definition files, and temp cleanup', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-strict-'))
    try {
        const effectsRoot = path.join(tmp, 'effects')
        const sharedRoot = path.join(tmp, 'shaders')
        const outRoot = path.join(tmp, 'out')
        const missingEffectsRoot = path.join(tmp, 'missing-effects')
        const fileEffectsRoot = path.join(tmp, 'effects-as-file')
        const fileOutRoot = path.join(tmp, 'out-as-file')

        fs.mkdirSync(path.join(effectsRoot, 'synth', 'probe', 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(sharedRoot, 'shared'), { recursive: true })
        fs.writeFileSync(path.join(effectsRoot, 'synth', 'probe', 'glsl', 'main.glsl'), 'void main() {}\n')
        fs.writeFileSync(fileEffectsRoot, 'not a directory\n')
        fs.writeFileSync(fileOutRoot, 'not a directory\n')

        assert.throws(
            () => loadEffectShaders(
                'synth',
                'probe',
                { 'synth/probe': { glsl: { main: 'combined' }, includes: ['shared/..\\secret.glsl'] } },
                false,
                { effectsRoot, sharedRoot },
            ),
            /invalid shared shader include path/,
        )

        // Missing or file-backed effectsRoot rejects before creating output/temp directories
        await assert.rejects(
            () => buildEffectBundle('synth', 'probe', {}, false, { effectsRoot: missingEffectsRoot, sharedRoot, outRoot }),
            /buildEffectBundle requires an existing effectsRoot directory \(missing:/,
        )
        await assert.rejects(
            () => buildEffectBundle('synth', 'probe', {}, false, { effectsRoot: fileEffectsRoot, sharedRoot, outRoot }),
            /buildEffectBundle requires an existing effectsRoot directory \(missing:/,
        )
        assert.equal(fs.existsSync(outRoot), false)

        // Missing or directory-backed definition.js rejects before creating output/temp directories
        await assert.rejects(
            () => buildEffectBundle('synth', 'probe', {}, false, { effectsRoot, sharedRoot, outRoot }),
            /synth\/probe: missing effect definition file/,
        )
        const defPath = path.join(effectsRoot, 'synth', 'probe', 'definition.js')
        fs.mkdirSync(defPath, { recursive: true })
        await assert.rejects(
            () => buildEffectBundle('synth', 'probe', {}, false, { effectsRoot, sharedRoot, outRoot }),
            /synth\/probe: missing effect definition file/,
        )
        assert.equal(fs.existsSync(outRoot), false)

        fs.rmSync(defPath, { recursive: true, force: true })
        fs.writeFileSync(
            defPath,
            'export default { name: "Probe", namespace: "synth", func: "probe", tags: ["starter"], globals: {}, passes: [] }\n',
        )

        // File-backed outRoot or outRoot/<namespace> rejects cleanly before mkdirSync
        await assert.rejects(
            () => buildEffectBundle('synth', 'probe', {}, false, { effectsRoot, sharedRoot, outRoot: fileOutRoot }),
            /buildEffectBundle outRoot exists and is not a directory/,
        )
        const badNsOutRoot = path.join(tmp, 'out-bad-ns')
        fs.mkdirSync(badNsOutRoot, { recursive: true })
        fs.writeFileSync(path.join(badNsOutRoot, 'synth'), 'not a directory\n')
        await assert.rejects(
            () => buildEffectBundle('synth', 'probe', {}, false, { effectsRoot, sharedRoot, outRoot: badNsOutRoot }),
            /buildEffectBundle output directory path exists and is not a directory/,
        )

        // Failure inside generateEffectModule must clean up outRoot/.temp via finally
        await assert.rejects(
            () => buildEffectBundle('synth', 'probe', { 'synth/probe': { glsl: 'not-a-map' } }, false, {
                effectsRoot,
                sharedRoot,
                outRoot,
            }),
            TypeError,
        )
        assert.equal(fs.existsSync(path.join(outRoot, '.temp')), false)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('bundle-effects guards non-directory .temp, directory outfile, non-string flag values, and isDirectEntry argv1', async () => {
    assert.throws(() => parseBundleEffectsArgs(['--namespace', 123]), TypeError)
    assert.throws(() => parseBundleEffectsArgs(['--effect', null]), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-preflight-'))
    try {
        const effectsRoot = path.join(tmp, 'effects')
        const sharedRoot = path.join(tmp, 'shaders')
        fs.mkdirSync(path.join(effectsRoot, 'synth', 'probe', 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(sharedRoot, 'shared'), { recursive: true })
        fs.writeFileSync(path.join(effectsRoot, 'synth', 'probe', 'glsl', 'main.glsl'), 'void main() {}\n')
        fs.writeFileSync(
            path.join(effectsRoot, 'synth', 'probe', 'definition.js'),
            'export default { name: "Probe", namespace: "synth", func: "probe", tags: ["starter"], globals: {}, passes: [] }\n',
        )

        // Regular file at outRoot/.temp must fail closed without deleting the user file
        const tempFileOutRoot = path.join(tmp, 'out-temp-file')
        fs.mkdirSync(tempFileOutRoot, { recursive: true })
        const existingTempFile = path.join(tempFileOutRoot, '.temp')
        fs.writeFileSync(existingTempFile, 'keep-me\n')
        await assert.rejects(
            () => buildEffectBundle('synth', 'probe', {}, false, { effectsRoot, sharedRoot, outRoot: tempFileOutRoot }),
            /buildEffectBundle temp directory path exists and is not a directory/,
        )
        assert.equal(fs.readFileSync(existingTempFile, 'utf8'), 'keep-me\n')

        // Directory at outfile (outRoot/<ns>/<effect>.js) must fail closed before creating .temp
        const dirOutfileRoot = path.join(tmp, 'out-outfile-dir')
        fs.mkdirSync(path.join(dirOutfileRoot, 'synth', 'probe.js'), { recursive: true })
        await assert.rejects(
            () => buildEffectBundle('synth', 'probe', {}, false, { effectsRoot, sharedRoot, outRoot: dirOutfileRoot }),
            /buildEffectBundle output file path exists and is not a regular file/,
        )
        assert.equal(fs.existsSync(path.join(dirOutfileRoot, '.temp')), false)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    assert.equal(typeof bundleEffectsMod.isDirectEntry, 'function')
    const scriptPath = fileURLToPath(new URL('../../scripts/bundle-effects.js', import.meta.url))
    assert.equal(bundleEffectsMod.isDirectEntry(scriptPath), true)
    assert.equal(bundleEffectsMod.isDirectEntry(fileURLToPath(import.meta.url)), false)
    assert.equal(bundleEffectsMod.isDirectEntry(''), false)
    assert.equal(bundleEffectsMod.isDirectEntry(null), false)
    assert.equal(bundleEffectsMod.isDirectEntry({}), false)
    assert.equal(bundleEffectsMod.isDirectEntry(123), false)
})

test('parseBundleEffectsArgs validates dense string entries upfront and isDirectEntry rejects NUL bytes', () => {
    assert.throws(() => parseBundleEffectsArgs(['--unknown', 123]), TypeError)
    const sparse = ['--unknown', 'drop']
    delete sparse[1]
    assert.throws(() => parseBundleEffectsArgs(sparse), TypeError)
    assert.throws(() => parseBundleEffectsArgs(['--unknown']), /Unknown option/)

    assert.equal(bundleEffectsMod.isDirectEntry('/tmp/bundle-effects\0.js'), false)
    assert.equal(bundleEffectsMod.isDirectEntry(Buffer.from('scripts/bundle-effects.js')), false)
    assert.equal(bundleEffectsMod.isDirectEntry(fileURLToPath(new URL('../../scripts/bundle-effects.js', import.meta.url))), true)
})
