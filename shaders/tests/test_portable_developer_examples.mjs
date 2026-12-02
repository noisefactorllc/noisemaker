#!/usr/bin/env node
/**
 * Developer experience and worked-example conformance tests for Portable
 * effect packages (CPU, GPU-free).
 *
 * Verifies:
 * 1. Every directory under shaders/portable/examples/ validates with the CLI
 *    validator, packages to a ZIP archive, round-trips through fileMapFromZip
 *    and loadPortablePackage byte-for-byte, and compiles its defaultProgram.
 * 2. Worked examples cover every public feature category (simple filter,
 *    two-input mixer, persistent simulation, volume producer/filter/render
 *    chain, split-stage point geometry, mesh/binary assets, standard
 *    capability, third-party trusted host provider) and all three shader
 *    language modes (GLSL-only, WGSL-only, dual-language).
 * 3. An external author starting from an empty directory with an unfamiliar
 *    effect ID and using only public APIs and CLI scripts can create, receive
 *    structured diagnostics on errors, validate, package, load, register,
 *    modify, export through a workspace archive, and reload byte-for-byte
 *    without displacing built-in catalog IDs or touching Noisemaker internals.
 *
 * Rendered GPU verification of the worked examples and author workflow lives in
 * shaders/tests/test_portable_developer_examples_render.mjs.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
    CanvasRenderer,
    compile,
    createCapabilityRegistry,
    fileMapFromZip,
    getEffect,
    loadPortablePackage,
    packageFiles,
    resolvePortableCapabilities,
} from '../src/index.js'
import { gradientProvider } from '../portable/host-providers/gradient.js'
import {
    exportEffect,
    packWorkspace,
    replaceEffect,
    unpackWorkspace,
} from '../portable/workspace.mjs'
import { readPackageDirectory, validatePortable } from '../../scripts/validate-portable.mjs'
import { packagePortable } from '../../scripts/package-portable.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const EXAMPLES_DIR = path.join(REPO_ROOT, 'shaders/portable/examples')
const VALIDATE_CLI = path.join(REPO_ROOT, 'scripts/validate-portable.mjs')
const PACKAGE_CLI = path.join(REPO_ROOT, 'scripts/package-portable.mjs')

const WORKED_EXAMPLES = [
    { dir: 'gradient-sweep', profile: 'legacy', languages: ['webgl2', 'webgpu'], category: 'legacy-starter-synth' },
    { dir: 'portable-block-3d', profile: 'legacy', languages: ['webgl2', 'webgpu'], category: 'legacy-v1.1-volume-producer' },
    { dir: 'volume-color-3d', profile: 'legacy', languages: ['webgl2', 'webgpu'], category: 'legacy-v1.1-volume-filter' },
    { dir: 'tint-filter', profile: 'v2', languages: ['webgl2', 'webgpu'], category: 'simple-filter' },
    { dir: 'split-mixer', profile: 'v2', languages: ['webgl2', 'webgpu'], category: 'two-input-mixer' },
    { dir: 'trail-sim', profile: 'v2', languages: ['webgl2', 'webgpu'], category: 'persistent-simulation' },
    { dir: 'volume-slab-3d', profile: 'v2', languages: ['webgl2', 'webgpu'], category: 'volume-producer' },
    { dir: 'volume-tint-3d', profile: 'v2', languages: ['webgl2', 'webgpu'], category: 'volume-filter' },
    { dir: 'volume-slice-render', profile: 'v2', languages: ['webgl2', 'webgpu'], category: 'volume-render' },
    { dir: 'point-lattice', profile: 'v2', languages: ['webgl2', 'webgpu'], category: 'point-geometry-split-stages' },
    { dir: 'mesh-normal-card', profile: 'v2', languages: ['webgl2', 'webgpu'], category: 'mesh-and-binary-assets' },
    { dir: 'overlay-threads', profile: 'v2', languages: ['webgl2', 'webgpu'], category: 'standard-capability' },
    { dir: 'host-provider', profile: 'v2', languages: ['webgl2', 'webgpu'], category: 'third-party-host-provider', hostProvider: true },
    { dir: 'glsl-only-tint', profile: 'v2', languages: ['webgl2'], category: 'glsl-only' },
    { dir: 'wgsl-only-tint', profile: 'v2', languages: ['webgpu'], category: 'wgsl-only' },
]

function assertMapsEqual(actual, expected, label) {
    assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort(), `${label}: file paths`)
    for (const [name, bytes] of expected) {
        assert.ok(Buffer.from(actual.get(name)).equals(Buffer.from(bytes)), `${label}: ${name} bytes`)
    }
}

test('worked examples directory covers every required feature category and language mode', () => {
    const actualDirs = fs.readdirSync(EXAMPLES_DIR, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .sort()
    const expectedDirs = WORKED_EXAMPLES.map(entry => entry.dir).sort()
    assert.deepEqual(actualDirs, expectedDirs, 'every directory under shaders/portable/examples/ is tracked in the matrix')

    const categories = new Set(WORKED_EXAMPLES.map(entry => entry.category))
    for (const required of [
        'simple-filter',
        'two-input-mixer',
        'persistent-simulation',
        'volume-producer',
        'volume-filter',
        'volume-render',
        'point-geometry-split-stages',
        'mesh-and-binary-assets',
        'standard-capability',
        'third-party-host-provider',
        'glsl-only',
        'wgsl-only',
    ]) {
        assert.ok(categories.has(required), `missing worked example category: ${required}`)
    }
})

test('every worked example validates, enforces backend language rules, packages to ZIP, and reloads byte-for-byte', async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-dev-examples-'))
    try {
        for (const example of WORKED_EXAMPLES) {
            const dir = path.join(EXAMPLES_DIR, example.dir)
            const problems = await validatePortable(dir)
            assert.deepEqual(problems, [], `${example.dir}: validatePortable`)

            const files = readPackageDirectory(dir)
            const loaded = loadPortablePackage(files)
            assert.deepEqual(loaded.diagnostics, [], `${example.dir}: loadPortablePackage`)
            assert.equal(loaded.profile, example.profile, `${example.dir}: profile`)
            assertMapsEqual(packageFiles(loaded), files, `${example.dir}: packageFiles`)

            for (const backend of ['webgl2', 'webgpu']) {
                const check = await validatePortable(dir, { backend })
                if (example.languages.includes(backend)) {
                    assert.deepEqual(check, [], `${example.dir}: must validate for ${backend}`)
                } else {
                    assert.ok(
                        check.some(problem => problem.code === 'missing-backend'),
                        `${example.dir}: must report missing-backend on ${backend}, got ${JSON.stringify(check)}`
                    )
                }
            }

            assert.equal(typeof loaded.definition.defaultProgram, 'string', `${example.dir}: defaultProgram`)
            assert.doesNotThrow(() => compile(loaded.definition.defaultProgram), `${example.dir}: defaultProgram compiles`)

            const zipPath = path.join(scratch, `${example.dir}.zip`)
            packagePortable(dir, zipPath)
            assert.deepEqual(await validatePortable(zipPath), [], `${example.dir}: packaged ZIP validates`)
            const unzipped = await fileMapFromZip(new Uint8Array(fs.readFileSync(zipPath)))
            assert.deepEqual(unzipped.diagnostics, [], `${example.dir}: fileMapFromZip`)
            assertMapsEqual(unzipped.files, files, `${example.dir}: ZIP round-trip`)
        }
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true })
    }
})

test('split-stage point example, mesh/binary asset example, and host-provider example exercise their contracts', async () => {
    const points = loadPortablePackage(readPackageDirectory(path.join(EXAMPLES_DIR, 'point-lattice')))
    assert.ok(points.shaders.points.vertex && points.shaders.points.fragment && !points.shaders.points.glsl,
        'point-lattice carries split GLSL vertex/fragment stages')
    assert.ok(points.shaders.points.wgsl, 'point-lattice carries WGSL')

    const meshDir = path.join(EXAMPLES_DIR, 'mesh-normal-card')
    const mesh = loadPortablePackage(readPackageDirectory(meshDir))
    assert.deepEqual([...mesh.assets.keys()].sort(), ['assets/palette.bin', 'assets/quad.obj'])
    const paletteBytes = mesh.assets.get('assets/palette.bin')
    assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(paletteBytes),
        'assets/palette.bin is non-UTF-8 binary data')
    assert.ok(Buffer.from(paletteBytes).equals(fs.readFileSync(path.join(meshDir, 'assets/palette.bin'))))

    const hostPkg = loadPortablePackage(readPackageDirectory(path.join(EXAMPLES_DIR, 'host-provider')))
    assert.deepEqual(hostPkg.diagnostics, [])
    // Without the host provider registered in a fresh capability registry, resolution and registration refuse clearly.
    const emptyRegistry = createCapabilityRegistry()
    const missing = resolvePortableCapabilities(hostPkg.definition, emptyRegistry)
    assert.ok(missing.diagnostics.some(d => d.code === 'missing-provider' && d.path === 'capabilities.0'),
        `expected missing-provider without provider, got ${JSON.stringify(missing.diagnostics)}`)
    const hostRenderer = new CanvasRenderer()
    await assert.rejects(
        hostRenderer.registerPortableEffect({ ...hostPkg.definition, shaders: hostPkg.shaders }, { capabilities: emptyRegistry }),
        /no provider is registered for capability example\/gradient version 1/
    )
    // After the trusted host registers gradientProvider via the public API, resolution and registration succeed.
    emptyRegistry.register(gradientProvider)
    const resolved = resolvePortableCapabilities(hostPkg.definition, emptyRegistry)
    assert.deepEqual(resolved.diagnostics, [])
    assert.equal(resolved.resolved.length, 1)
    assert.equal(resolved.resolved[0].provider.id, 'example/gradient')
    const registeredHost = await hostRenderer.registerPortableEffect(
        { ...hostPkg.definition, shaders: hostPkg.shaders },
        { capabilities: emptyRegistry }
    )
    assert.equal(getEffect('user.gradientWash'), registeredHost.instance)
})

test('empty-directory author workflow: diagnostics, CLI validate/package, register, modify, workspace export/reload', async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-empty-author-'))
    try {
        const effectDir = path.join(workdir, 'author-ripple')
        fs.mkdirSync(path.join(effectDir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(effectDir, 'wgsl'), { recursive: true })
        fs.mkdirSync(path.join(effectDir, 'assets'), { recursive: true })

        const makeDefinition = (overrides = {}) => ({
            format: 'noisemaker-portable-effect',
            version: 2,
            name: 'Author Ripple',
            func: 'authorRipple',
            namespace: 'user',
            description: 'Independent author-created filter with a binary lookup asset',
            starter: false,
            tags: ['color'],
            globals: {
                tint: {
                    type: 'color',
                    default: [0.1, 0.4, 0.9],
                    uniform: 'tint',
                    ui: { label: 'tint', control: 'color' },
                },
                strength: {
                    type: 'float',
                    default: 0.5,
                    min: 0.0,
                    max: 1.0,
                    step: 0.01,
                    uniform: 'strength',
                    ui: { label: 'strength', control: 'slider' },
                },
            },
            passes: {
                main: {
                    program: 'ripple',
                    inputs: { inputTex: 'inputTex' },
                    outputs: { fragColor: 'outputTex' },
                },
            },
            defaultProgram: 'search user, synth\n\nsolid(color: #ff0000)\n.authorRipple(strength: 0.5)\n.write(o0)\nrender(o0)',
            ...overrides,
        })

        const glslV1 = `#version 300 es
precision highp float;
uniform sampler2D inputTex;
uniform vec3 tint;
uniform float strength;
out vec4 fragColor;
void main() {
    vec4 base = texelFetch(inputTex, ivec2(gl_FragCoord.xy), 0);
    fragColor = vec4(mix(base.rgb, tint, clamp(strength, 0.0, 1.0)), base.a);
}
`
        const wgslV1 = `@group(0) @binding(0) var inputTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> tint: vec3<f32>;
@group(0) @binding(2) var<uniform> strength: f32;
@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let base = textureLoad(inputTex, vec2<i32>(i32(pos.x), i32(pos.y)), 0);
    return vec4<f32>(mix(base.rgb, tint, clamp(strength, 0.0, 1.0)), base.a);
}
`
        const binaryAsset = Uint8Array.from([0x00, 0xff, 0xfe, 0x89, 0x50, 0x4e, 0x47, 0xc3, 0x28])

        // 1. Structured diagnostics report exact file, field, and pass locations before fixing errors.
        const unknownField = loadPortablePackage(new Map([
            ['definition.json', JSON.stringify(makeDefinition({ unexpectedField: true }))],
            ['glsl/ripple.glsl', glslV1],
            ['wgsl/ripple.wgsl', wgslV1],
        ]))
        assert.ok(unknownField.diagnostics.some(d => d.code === 'unknown-field' && d.path === 'unexpectedField'),
            `expected unknown-field at unexpectedField, got ${JSON.stringify(unknownField.diagnostics)}`)

        const badPassInput = loadPortablePackage(new Map([
            ['definition.json', JSON.stringify(makeDefinition({
                passes: { main: { program: 'ripple', inputs: { inputTex: 'noSuchTexture' }, outputs: { fragColor: 'outputTex' } } },
            }))],
            ['glsl/ripple.glsl', glslV1],
            ['wgsl/ripple.wgsl', wgslV1],
        ]))
        assert.ok(badPassInput.diagnostics.some(d => d.path === 'passes.main'),
            `expected pass diagnostic at passes.main, got ${JSON.stringify(badPassInput.diagnostics)}`)

        const missingShader = loadPortablePackage(new Map([
            ['definition.json', JSON.stringify(makeDefinition())],
        ]))
        assert.ok(missingShader.diagnostics.some(d => d.code === 'missing-shader' && d.path === 'shaders/ripple'),
            `expected missing-shader at shaders/ripple, got ${JSON.stringify(missingShader.diagnostics)}`)

        // Portable packages cannot claim a built-in namespace or displace built-in catalog IDs.
        const builtinNamespace = loadPortablePackage(new Map([
            ['definition.json', JSON.stringify(makeDefinition({ namespace: 'filter', func: 'blur' }))],
            ['glsl/ripple.glsl', glslV1],
            ['wgsl/ripple.wgsl', wgslV1],
        ]))
        assert.deepEqual(builtinNamespace.diagnostics, [])
        await assert.rejects(
            new CanvasRenderer().registerPortableEffect({ ...builtinNamespace.definition, shaders: builtinNamespace.shaders }),
            /namespace must be user/
        )
        assert.equal(getEffect('user.blur'), undefined)

        // 2. Write valid package into the empty directory and run public CLI validate + package commands.
        fs.writeFileSync(path.join(effectDir, 'definition.json'), JSON.stringify(makeDefinition(), null, 2) + '\n')
        fs.writeFileSync(path.join(effectDir, 'glsl/ripple.glsl'), glslV1)
        fs.writeFileSync(path.join(effectDir, 'wgsl/ripple.wgsl'), wgslV1)
        fs.writeFileSync(path.join(effectDir, 'help.md'), '# Author Ripple\n\nAuthor-created effect.\n')
        fs.writeFileSync(path.join(effectDir, 'assets/lut.bin'), binaryAsset)

        const validateRun = spawnSync(process.execPath, [VALIDATE_CLI, effectDir], { encoding: 'utf8' })
        assert.equal(validateRun.status, 0, `CLI validate failed: ${validateRun.stderr}\n${validateRun.stdout}`)

        const zipV1 = path.join(workdir, 'author-ripple-v1.zip')
        const packageRun = spawnSync(process.execPath, [PACKAGE_CLI, effectDir, zipV1], { encoding: 'utf8' })
        assert.equal(packageRun.status, 0, `CLI package failed: ${packageRun.stderr}\n${packageRun.stdout}`)

        const validateZipRun = spawnSync(process.execPath, [VALIDATE_CLI, zipV1], { encoding: 'utf8' })
        assert.equal(validateZipRun.status, 0, `CLI validate ZIP failed: ${validateZipRun.stderr}\n${validateZipRun.stdout}`)

        // 3. Load from ZIP and register through the public CanvasRenderer API.
        const unzippedV1 = await fileMapFromZip(new Uint8Array(fs.readFileSync(zipV1)))
        assert.deepEqual(unzippedV1.diagnostics, [])
        const loadedV1 = loadPortablePackage(unzippedV1.files)
        assert.deepEqual(loadedV1.diagnostics, [])
        assert.ok(Buffer.from(loadedV1.assets.get('assets/lut.bin')).equals(Buffer.from(binaryAsset)))

        const renderer = new CanvasRenderer()
        const registered = await renderer.registerPortableEffect({ ...loadedV1.definition, shaders: loadedV1.shaders })
        assert.equal(getEffect('user.authorRipple'), registered.instance)
        assert.equal(getEffect('filter.authorRipple'), undefined)

        // 4. Modify the effect, pack into a workspace archive, unpack, export, and reload byte-for-byte.
        const defV2 = makeDefinition({
            globals: {
                ...makeDefinition().globals,
                strength: { ...makeDefinition().globals.strength, default: 0.75 },
            },
        })
        const glslV2 = glslV1.replace('mix(base.rgb, tint', 'mix(base.rgb, vec3(1.0) - tint')
        const wgslV2 = wgslV1.replace('mix(base.rgb, tint', 'mix(base.rgb, vec3<f32>(1.0) - tint')
        fs.writeFileSync(path.join(effectDir, 'definition.json'), JSON.stringify(defV2, null, 2) + '\n')
        fs.writeFileSync(path.join(effectDir, 'glsl/ripple.glsl'), glslV2)
        fs.writeFileSync(path.join(effectDir, 'wgsl/ripple.wgsl'), wgslV2)

        const validateV2 = spawnSync(process.execPath, [VALIDATE_CLI, effectDir], { encoding: 'utf8' })
        assert.equal(validateV2.status, 0, `CLI validate v2 failed: ${validateV2.stderr}`)

        const workspaceV1 = {
            format: 'noisefactor-workspace',
            version: 1,
            id: 'author-session',
            revision: 0,
            effects: [{
                id: 'author-ripple',
                files: {
                    'definition.json': { encoding: 'utf8', data: JSON.stringify(makeDefinition(), null, 2) + '\n' },
                    'glsl/ripple.glsl': { encoding: 'utf8', data: glslV1 },
                    'wgsl/ripple.wgsl': { encoding: 'utf8', data: wgslV1 },
                    'help.md': { encoding: 'utf8', data: '# Author Ripple\n\nAuthor-created effect.\n' },
                    'assets/lut.bin': { encoding: 'binary', data: binaryAsset },
                },
            }],
            assets: {},
            composition: { dsl: makeDefinition().defaultProgram, effectIds: ['author-ripple'] },
        }
        const workspaceV2 = replaceEffect(workspaceV1, 'author-ripple', {
            'definition.json': { encoding: 'utf8', data: JSON.stringify(defV2, null, 2) + '\n' },
            'glsl/ripple.glsl': { encoding: 'utf8', data: glslV2 },
            'wgsl/ripple.wgsl': { encoding: 'utf8', data: wgslV2 },
            'help.md': { encoding: 'utf8', data: '# Author Ripple\n\nAuthor-created effect.\n' },
            'assets/lut.bin': { encoding: 'binary', data: binaryAsset },
        }, { expectedRevision: 0 })
        assert.equal(workspaceV2.revision, 1)

        const packed = packWorkspace(workspaceV2)
        const unpacked = unpackWorkspace(packed)
        const exported = exportEffect(unpacked, 'author-ripple')
        const reloadedFiles = new Map(Object.entries(exported).map(([filePath, entry]) => [
            filePath,
            entry.encoding === 'utf8' ? new TextEncoder().encode(entry.data) : entry.data,
        ]))
        const reloaded = loadPortablePackage(reloadedFiles)
        assert.deepEqual(reloaded.diagnostics, [])
        assert.equal(reloaded.definition.globals.strength.default, 0.75)
        assert.ok(reloaded.shaders.ripple.glsl.includes('vec3(1.0) - tint'))
        assert.ok(reloaded.shaders.ripple.wgsl.includes('vec3<f32>(1.0) - tint'))
        assert.ok(Buffer.from(reloaded.assets.get('assets/lut.bin')).equals(Buffer.from(binaryAsset)))
    } finally {
        fs.rmSync(workdir, { recursive: true, force: true })
    }
})
