import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { jsonForScript } from '../scripts/corpus-page.mjs'
import { checkCases, legacyPrograms } from '../scripts/framing-corpus.mjs'
import { buildCatalog } from '../scripts/generate-effect-strings.mjs'
import { renderLightKernel, stripShaderComments, writeLightKernel } from '../scripts/generate-light-kernel.mjs'
import { generatedMarcherShaders, parseMarcherArgs } from '../scripts/generate-marcher-shaders.mjs'
import { buildManifest } from '../scripts/generate-shader-manifest.mjs'
import { PAGE_FILE, readDocumentation } from '../scripts/generate-stability-docs.mjs'
import { bundleSources, parsePinCliArgs } from '../scripts/pin-effect-pixels.mjs'
import { sha256File } from '../scripts/wide-gamut-corpus.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = name => fs.readFileSync(path.resolve(root, name), 'utf8')
const run = (script, ...args) => spawnSync(process.execPath, [path.join(root, 'shaders/scripts', script), ...args],
    { cwd: root, encoding: 'utf8', timeout: 15000 })

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shader-files-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    return dir
}

test('the shader parameter map only cites published files', () => {
    const header = read('shaders/scripts/param-rename-map.js').split('export const renameMap')[0]
    for (const [file] of header.matchAll(/[\w/-]+\.(?:md|tsv)\b/g)) {
        assert.ok(fs.existsSync(path.join(root, file)), 'missing parameter reference')
    }
})

test('the guides point to the versioned scenery skill and registered contract tests', () => {
    const full = read('llms-full.txt')
    for (const guide of [full, read('llms.txt')]) {
        assert.ok(guide.includes('/noisemaker/2.x/.agents/skills/noisemaker-scenery/SKILL.md'))
    }
    const paths = [...full.matchAll(/[\x60]((?:shaders\/tests\/test[_-])[\w-]+\.m?js)[\x60]/g)].map(m => m[1])
    assert.ok(paths.includes('shaders/tests/test_harness.js'))
    const registered = read('scripts/run-js-tests.js')
    for (const file of paths) {
        assert.ok(fs.statSync(path.join(root, file)).isFile())
        if (file.includes('test_contract_')) assert.ok(registered.includes(file))
    }
})

test('the marcher writer recognizes the canonical checkout directory', t => {
    const alternate = fixture(t)
    const resolve = fs.realpathSync
    t.mock.method(fs, 'realpathSync', name => resolve(name === alternate ? root : name))
    assert.throws(() => parseMarcherArgs(['--out-dir', alternate]), /Hub checkout/)
})

test('marcher checks ignore CRLF without changing files and still flag drift', t => {
    const dir = fixture(t)
    assert.throws(() => parseMarcherArgs(['--out-dir', root]), /Hub checkout/)
    for (const { path: name, source } of generatedMarcherShaders()) {
        const target = path.join(dir, name)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, source.replaceAll('\n', '\r\n'))
    }
    const check = () => run('generate-marcher-shaders.mjs', '--check', '--out-dir', dir)
    const current = check()
    assert.equal(current.status, 0, current.stderr)
    const first = path.join(dir, generatedMarcherShaders()[0].path)
    assert.match(fs.readFileSync(first, 'utf8'), /\r\n/)
    fs.appendFileSync(first, 'changed')
    assert.equal(check().status, 1)
})

function kernelSources(dir) {
    for (const name of ['gi.glsl', 'gi.wgsl', 'emitter.glsl', 'emitter.wgsl']) {
        fs.writeFileSync(path.join(dir, name), '// header\nvoid light() {}\n')
    }
}

test('kernel creation handles new folders, CRLF, and directory targets', t => {
    const dir = fixture(t)
    kernelSources(dir)
    const file = path.join(dir, 'output', 'kernel.js')
    writeLightKernel(dir, file)
    const windows = renderLightKernel(dir).replaceAll('\n', '\r\n')
    fs.writeFileSync(file, windows)
    writeLightKernel(dir, file)
    assert.equal(fs.readFileSync(file, 'utf8'), windows)
    assert.throws(() => writeLightKernel(dir, dir), /regular file/)
    assert.throws(() => stripShaderComments(null, 'shader'), /string/)
})

test('shader comments stop at each supported line ending', () => {
    for (const ending of ['\r', '\r\n', '\n']) {
        const source = ['// header', '  float gain;', ''].join(ending)
        assert.equal(stripShaderComments(source, 'gi.glsl'), 'float gain;\n')
    }
})

test('a failed kernel replacement leaves the original and no staging file', t => {
    const dir = fixture(t)
    kernelSources(dir)
    const file = path.join(dir, 'kernel.js')
    fs.writeFileSync(file, 'previous')
    const before = fs.readdirSync(dir)
    t.mock.method(fs, 'renameSync', () => { throw new Error('rename failed') })
    assert.throws(() => writeLightKernel(dir, file), /rename failed/)
    assert.equal(fs.readFileSync(file, 'utf8'), 'previous')
    assert.deepEqual(fs.readdirSync(dir), before)
})

test('a nested pin name stays under the pins directory and URL bases have one separator', () => {
    const parse = name => parsePinCliArgs(['--case', 'cases.json', '--entries', name, '--pins', 'pins'])
    assert.deepEqual(parse('synth/noise').entries, ['synth/noise'])
    for (const item of ['..', '/effect', 'synth/..', 'synth\\noise']) assert.throws(() => parse(item), /--entries/)
    const base = 'HTTPS://example.test/v2'
    assert.deepEqual(bundleSources(base + '//', base), {
        basePath: base, core: base + '/noisemaker-shaders-core.esm.js', bundlePath: base + '/effects',
    })
})

test('corpus JSON preserves text and rejects unsupported root values consistently', () => {
    const value = ['a --> b', '\u2028', '\u2029', 'x < y']
    const text = jsonForScript(value)
    assert.deepEqual(JSON.parse(text), value)
    assert.doesNotMatch(text, /-->|<|\u2028|\u2029/)
    const cycle = {}
    cycle.self = cycle
    for (const input of [undefined, () => {}, Symbol(), 1n, cycle]) {
        assert.throws(() => jsonForScript(input), TypeError)
    }
})

test('layout generation reports a missing single effect to the shell', () => {
    const missing = run('generate_uniform_layouts.js', 'synth/nonexistentFixture')
    assert.match(missing.stderr, /Effect not found/)
    assert.equal(missing.status, 1)
})

test('stability reads normalize CRLF in guides and generated pages', t => {
    const dir = fixture(t)
    fs.mkdirSync(path.dirname(path.join(dir, PAGE_FILE)), { recursive: true })
    const files = ['README.md', 'llms.txt', 'llms-full.txt', PAGE_FILE]
    for (const name of files) fs.writeFileSync(path.join(dir, name), 'first\r\nsecond\r\n')
    const docs = readDocumentation(dir)
    for (const name of files) assert.equal(docs.get(name), 'first\nsecond\n')
})

test('invalid framing metadata fails before reading the recorded files', () => {
    const readFixture = () => assert.fail('unexpected read')
    for (const record of [null, {}, { test: 'fixture', templateLine: 0 }]) {
        assert.throws(() => legacyPrograms(record, readFixture), TypeError)
    }
    assert.throws(() => legacyPrograms({}, null), TypeError)
})

test('catalog readers refuse linked definitions before loading metadata', async t => {
    const dir = fixture(t)
    const effect = path.join(dir, 'synth', 'sample')
    fs.mkdirSync(effect, { recursive: true })
    const definition = path.join(effect, 'definition.json')
    fs.writeFileSync(definition, JSON.stringify({ name: 'Sample' }))
    const lstat = fs.lstatSync
    t.mock.method(fs, 'lstatSync', (file, ...args) =>
        file === definition ? { isSymbolicLink: () => true } : lstat(file, ...args))
    await assert.rejects(buildCatalog(dir), /symbolic link/)
    await assert.rejects(buildManifest(dir, { exportShapes: new Map() }), /symbolic link/)
})

test('the corpus digest and offline case check use ordinary repository files', t => {
    const lstat = fs.lstatSync
    const files = ['llms.txt', 'shaders/tests/fixtures/camera/framing-corpus.json']
    const linked = new Set(files.map(name => path.join(root, name)))
    assert.match(sha256File(files[0]), /^[a-f0-9]{64}$/)
    t.mock.method(fs, 'lstatSync', (file, ...args) =>
        linked.has(file) ? { isSymbolicLink: () => true } : lstat(file, ...args))
    assert.throws(() => sha256File(files[0]), /symbolic link/)
    assert.throws(() => checkCases(), /symbolic link/)
})
