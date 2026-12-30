#!/usr/bin/env node
// Portable packages as files (shaders/src/portable/package.js), with no GPU:
// the file map and its paths, ZIP archives, split GLSL stages, backend
// coverage, assets kept byte-exact, and a refused package leaving every
// registry as it was. The render fixtures are in test_portable_package_render.mjs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { CanvasRenderer, getEffect } from '../src/index.js'
import * as grammar from '../src/portable/grammar.js'
import { normalizeCapabilityDescriptor } from '../src/portable/descriptor.js'
import { resolvePackageIncludes as resolveIncludes, validateDeclaredIncludes } from '../src/portable/includes.js'
import { instantiatePortableEffect } from '../src/portable/instantiate.js'
import { fileMapFromZip, loadPortablePackage, normalizePackagePath, overlappingZipEntry, packageFiles, readFileMap } from '../src/portable/package.js'
import { packWorkspace, readPortable, serializeWorkspace, unpackWorkspace } from '../src/portable/workspace.js'
import { readPackage } from '../../demo/shaders/lib/portable-host.js'

const { INERT_PASS_KEYS, PASS_KEYS, RESOURCE_FORMS } = grammar

const FORMS = JSON.parse(fs.readFileSync(new URL('./fixtures/portable/package-forms.json', import.meta.url), 'utf8'))

const FRAGMENT = '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n'
const VERTEX = '#version 300 es\nvoid main() { gl_Position = vec4(0.0, 0.0, 0.0, 1.0); gl_PointSize = 1.0; }\n'
const WGSL = '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n'

function v2(func, passes = { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } }, extra = {}) {
    return { format: 'noisemaker-portable-effect', version: 2, name: func, func, passes, ...extra }
}
function files(entries) {
    return new Map(Object.entries(entries).map(([path, content]) =>
        [path, typeof content === 'object' && !(content instanceof Uint8Array) ? JSON.stringify(content) : content]))
}
const codes = result => result.diagnostics.map(entry => entry.code)
const refused = (result, code, path) => {
    assert.equal(result.definition, null)
    assert.ok(result.diagnostics.some(entry => entry.code === code && (path === undefined || entry.path === path)),
        `${code} ${path ?? ''}: ${JSON.stringify(result.diagnostics)}`)
}

// A ZIP writer for the tests: stored or deflated entries, with each record as
// APPNOTE.TXT gives it. Options let a test damage or mark one entry.
const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
})
function crc32(bytes) {
    let crc = 0xffffffff
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
    return (crc ^ 0xffffffff) >>> 0
}
async function deflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
}
async function zip(entries, options = {}) {
    const encoder = new TextEncoder()
    const parts = []
    const central = []
    let offset = 0
    const placed = []
    for (const entry of entries) {
        const name = encoder.encode(entry.name)
        const extra = entry.extra ?? new Uint8Array()
        const comment = typeof entry.comment === 'string' ? encoder.encode(entry.comment) : (entry.comment ?? new Uint8Array())
        const content = typeof entry.content === 'string' ? encoder.encode(entry.content) : (entry.content ?? new Uint8Array())
        const method = entry.method ?? 8
        const body = entry.body ?? (method === 8 ? await deflate(content) : content)
        const crc = entry.crc ?? crc32(content)
        const flags = (entry.flags ?? 0) | 0x800
        // An alias entry points its central record at an earlier entry's data.
        const alias = entry.aliasOf !== undefined ? placed[entry.aliasOf] : null
        const localOffset = alias ? alias.offset : offset
        if (!alias) {
            const localName = encoder.encode(entry.localName ?? entry.name)
            const local = new DataView(new ArrayBuffer(30))
            local.setUint32(0, 0x04034b50, true)
            local.setUint16(4, 20, true)
            local.setUint16(6, flags, true)
            local.setUint16(8, entry.localMethod ?? method, true)
            local.setUint32(14, crc, true)
            local.setUint32(18, body.length, true)
            local.setUint32(22, content.length, true)
            local.setUint16(26, localName.length, true)
            parts.push(new Uint8Array(local.buffer), localName, body)
            offset += 30 + localName.length + body.length
        }
        placed.push({ offset: localOffset })
        const record = new DataView(new ArrayBuffer(46))
        record.setUint32(0, 0x02014b50, true)
        record.setUint16(4, (entry.madeBy ?? 3) << 8 | 20, true)
        record.setUint16(6, 20, true)
        record.setUint16(8, flags, true)
        record.setUint16(10, method, true)
        record.setUint32(16, crc, true)
        record.setUint32(20, body.length, true)
        record.setUint32(24, entry.size ?? content.length, true)
        record.setUint16(28, entry.nameLength ?? name.length, true)
        record.setUint16(30, entry.extraLength ?? extra.length, true)
        record.setUint16(32, entry.commentLength ?? comment.length, true)
        record.setUint16(34, entry.disk ?? 0, true)
        record.setUint32(38, (entry.mode ?? 0o100644) << 16 >>> 0, true)
        record.setUint32(42, localOffset, true)
        central.push(new Uint8Array(record.buffer), name, extra, comment)
    }
    const centralTrailing = options.centralTrailing ?? new Uint8Array()
    const centralSize = central.reduce((sum, part) => sum + part.length, 0) + centralTrailing.length
    const end = new DataView(new ArrayBuffer(22))
    end.setUint32(0, 0x06054b50, true)
    end.setUint16(8, entries.length, true)
    end.setUint16(10, entries.length, true)
    end.setUint32(12, options.centralSize ?? centralSize, true)
    end.setUint32(16, offset, true)
    const all = [...parts, ...central, centralTrailing, new Uint8Array(end.buffer)]
    const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0))
    let at = 0
    for (const part of all) { out.set(part, at); at += part.length }
    return out
}

test('file map and package loading ignore buffer views as option records', () => {
    const bytes = new Uint8Array([1, 2, 3])
    const input = new Map([['sample.bin', bytes]])
    const options = runInNewContext('new Uint8Array(3)')
    for (const key of ['copy', 'backend']) {
        Object.defineProperty(options, key, { get() { throw new Error('view ' + key) } })
    }
    const copy = readFileMap(input, options).files.get('sample.bin')
    assert.deepEqual(copy, bytes)
    assert.notEqual(copy, bytes)
    assert.deepEqual(loadPortablePackage(input, options), loadPortablePackage(input))
})

test('shader include resolution ignores option getters on DataView', () => {
    const options = new DataView(new ArrayBuffer(4))
    for (const key of ['stageEntries', 'declaredIncludes', 'fileMap']) {
        Object.defineProperty(options, key, { get() { throw new Error('view ' + key) } })
    }
    assert.deepEqual(resolveIncludes(options), resolveIncludes())
})

test('failed package loads return a null include digest map', () => {
    const result = loadPortablePackage({}, { backend: 'unknown' })
    assert.equal(result.diagnostics[0].code, 'unsupported-backend')
    assert.equal(result.includeDigests, null)
})

test('package limits reject oversized declarations before inflation', async t => {
    // Only the central directory declares large sizes. No large payload is created.
    const bytes = await zip(['a', 'b'].map(name => ({ name, size: 1024 ** 3 })))
    const inflate = t.mock.method(globalThis, 'DecompressionStream', function () {
        assert.fail('unexpected inflate')
    })
    const before = process.memoryUsage.rss()
    const result = await fileMapFromZip(bytes, { maxUncompressedBytes: 2 * 1024 ** 3 })
    const growth = process.memoryUsage.rss() - before
    assert.equal(result.files, null)
    assert.equal(result.diagnostics[0].code, 'damaged-archive')
    assert.match(result.diagnostics[0].message, /uncompressed size limit/)
    assert.equal(inflate.mock.callCount(), 0)
    assert.ok(growth < 8 * 1024 ** 2, 'unexpected RSS growth')
    t.diagnostic('RSS change in bytes: ' + growth)
})

test('package limits count every record and cannot be raised', async () => {
    const entries = Array.from({ length: 4097 }, (_, i) => ({ name: String(i), method: 0 }))
    const bytes = await zip(entries)
    for (const limits of [undefined, { maxEntries: entries.length }]) {
        const result = await fileMapFromZip(bytes, limits)
        assert.equal(result.files, null)
        assert.equal(result.diagnostics[0].code, 'damaged-archive')
        assert.match(result.diagnostics[0].message, /entry limit/)
    }
})

test('package limits reject invalid host values and honor zero', async () => {
    const bytes = await zip([{ name: 'a', method: 0, content: 'x' }])
    for (const key of ['maxEntries', 'maxUncompressedBytes']) {
        for (const value of [0, -1, 0.5, NaN, Infinity, '1']) {
            const result = await fileMapFromZip(bytes, { [key]: value })
            assert.equal(result.files, null)
            assert.equal(result.diagnostics[0].code, 'damaged-archive')
        }
    }
})

test('package limits check the whole directory before reading the first file', async t => {
    const bytes = await zip([{ name: 'definition.json', content: '{}' }, { name: 'a', method: 0, content: 'x' }])
    const exact = await fileMapFromZip(bytes, { maxEntries: 2, maxUncompressedBytes: 3 })
    assert.equal(exact.files.size, 2)
    const inflate = t.mock.method(globalThis, 'DecompressionStream', function () {
        assert.fail('unexpected inflate')
    })
    for (const limits of [{ maxEntries: 1 }, { maxUncompressedBytes: 2 }]) {
        const result = await fileMapFromZip(bytes, limits)
        assert.equal(result.files, null)
        assert.equal(result.diagnostics[0].code, 'damaged-archive')
        await assert.rejects(readPortable(bytes, limits), {
            code: 'damaged-archive', diagnostics: result.diagnostics,
        })
    }
    assert.equal(inflate.mock.callCount(), 0)
})

test('workspace writers reject required fields that serialization would omit', () => {
    for (const hide of [
        w => Object.defineProperty(w, 'revision', { enumerable: false }),
        w => Object.defineProperty(w.effects[0].files['help.md'], 'data', { enumerable: false }),
    ]) {
        const source = JSON.parse(fs.readFileSync(new URL('../portable/fixtures/two-effect-workspace.json', import.meta.url), 'utf8'))
        hide(source)
        for (const save of [serializeWorkspace, packWorkspace]) {
            assert.throws(() => save(source), /missing a required field/)
        }
    }
})

test('workspace limits include the manifest and accept an exact fit', async () => {
    const source = JSON.parse(fs.readFileSync(new URL('../portable/fixtures/two-effect-workspace.json', import.meta.url), 'utf8'))
    const bytes = packWorkspace(source)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const maxEntries = view.getUint16(bytes.length - 12, true)
    let at = view.getUint32(bytes.length - 6, true)
    let maxUncompressedBytes = 0
    for (let i = 0; i < maxEntries; i++) {
        maxUncompressedBytes += view.getUint32(at + 24, true)
        at += 46 + view.getUint16(at + 28, true)
    }
    const exact = { maxEntries, maxUncompressedBytes }
    assert.deepEqual((await readPortable(bytes, exact)).workspace, source)
    assert.deepEqual(unpackWorkspace(bytes, exact), source)
    assert.deepEqual(packWorkspace(source, exact), bytes)
    for (const key of Object.keys(exact)) {
        for (const value of [exact[key] - 1, 0, -1, 0.5, Infinity, '1']) {
            const limits = { [key]: value }
            await assert.rejects(readPortable(bytes, limits), { code: 'damaged-archive' })
            assert.throws(() => unpackWorkspace(bytes, limits), { code: 'damaged-archive' })
            assert.throws(() => packWorkspace(source, limits), { code: 'damaged-archive' })
        }
    }
})

test('workspace limits prevent saving an archive above the default entry limit', () => {
    const source = JSON.parse(fs.readFileSync(new URL('../portable/fixtures/two-effect-workspace.json', import.meta.url), 'utf8'))
    const count = 1 + source.effects.reduce((sum, effect) => sum + Object.keys(effect.files).length, 0)
    for (let i = count; i < 4096; i++) source.assets[String(i)] = { encoding: 'utf8', data: '' }
    const bytes = packWorkspace(source)
    assert.deepEqual(unpackWorkspace(bytes), source)
    source.assets.extra = { encoding: 'utf8', data: '' }
    assert.throws(() => packWorkspace(source, { maxEntries: 5000 }), { code: 'damaged-archive', message: /entry limit/ })
})

test('workspace limits prevent saving oversized binary assets even if the host requests more', () => {
    const source = JSON.parse(fs.readFileSync(new URL('../portable/fixtures/two-effect-workspace.json', import.meta.url), 'utf8'))
    const data = new Uint8Array(1024 ** 2)
    for (let i = 0; i < 64; i++) source.assets[String(i)] = { encoding: 'binary', data }
    assert.throws(() => packWorkspace(source, { maxUncompressedBytes: 1024 ** 3 }),
        { code: 'damaged-archive', message: /uncompressed size limit/ })
})

test('workspace limits reject a late size excess before copying any entry', async t => {
    const bytes = await zip([
        { name: 'workspace.json', method: 0, content: '{}' },
        { name: 'assets/a', method: 0, content: 'x' },
    ])
    const slice = t.mock.method(Uint8Array.prototype, 'slice')
    await assert.rejects(readPortable(bytes, { maxUncompressedBytes: 2 }),
        { code: 'damaged-archive', message: /uncompressed size limit/ })
    assert.equal(slice.mock.callCount(), 0)
})

test('workspace limits cannot be raised above the package defaults', async () => {
    const entries = Array.from({ length: 4097 }, (_, i) => ({ name: i ? String(i) : 'workspace.json', method: 0 }))
    const many = await zip(entries)
    const large = await zip([{ name: 'workspace.json', method: 0 }])
    const view = new DataView(large.buffer)
    const central = view.getUint32(large.length - 6, true)
    for (const offset of [central + 20, central + 24]) view.setUint32(offset, 64 * 1024 ** 2 + 1, true)
    for (const limits of [undefined, { maxEntries: 5000, maxUncompressedBytes: 1024 ** 3 }]) {
        await assert.rejects(readPortable(many, limits), { code: 'damaged-archive', message: /entry limit/ })
        await assert.rejects(readPortable(large, limits), { code: 'damaged-archive', message: /uncompressed size limit/ })
    }
})

test('package limits bound shared include depth and preserve cycle and duplicate diagnostics', () => {
    function chain(depth, end = '', repeat = false) {
        const includes = Array.from({ length: depth }, (_, i) => 'shared/' + i + '.glsl')
        const include = path => '#include "' + path + '"\n'
        const map = files({
            'definition.json': v2('nested', undefined, { includes: [...includes].sort() }),
            'glsl/main.glsl': FRAGMENT.replace('void main', include(includes[0]).repeat(repeat ? 2 : 1) + 'void main')
        })
        includes.forEach((path, i) => map.set(path, i + 1 < depth ? include(includes[i + 1]) : end))
        return loadPortablePackage(map)
    }
    const boundary = chain(128)
    assert.ok(boundary.definition, JSON.stringify(boundary.diagnostics.slice(0, 3)))
    refused(chain(128, '#include "shared/0.glsl"\n'), 'include-cycle')
    refused(chain(1, '', true), 'duplicate-include')
    refused(chain(3500), 'include-depth', 'shared/127.glsl')
})

test('package paths are relative and normal: traversal, absolute paths and control characters are refused', () => {
    assert.equal(normalizePackagePath('glsl/main.glsl'), 'glsl/main.glsl')
    assert.equal(normalizePackagePath('./glsl/./main.glsl'), 'glsl/main.glsl')
    assert.equal(normalizePackagePath('glsl\\main.glsl'), 'glsl/main.glsl')
    assert.equal(normalizePackagePath('assets/cafe\u0301.bin'), 'assets/caf\u00e9.bin', 'names compare in Unicode NFC')
    for (const path of ['../definition.json', 'glsl/../../x', '/etc/passwd', 'C:/x', 'c:x', 'glsl//main.glsl', '', '.', 'a\u0000b', 'a\nb']) {
        assert.equal(normalizePackagePath(path), null, JSON.stringify(path))
    }
})

test('a file map with a traversing path, or two paths for one file, is refused', () => {
    const base = { 'definition.json': v2('pathCheck'), 'glsl/main.glsl': FRAGMENT }
    refused(loadPortablePackage(files({ ...base, '../escape.bin': 'x' })), 'invalid-path', '../escape.bin')
    refused(loadPortablePackage(files({ ...base, './glsl/main.glsl': FRAGMENT })), 'duplicate-path')
    refused(loadPortablePackage(files({ ...base, 'GLSL/main.glsl': FRAGMENT })), 'duplicate-path',
        undefined, 'paths that differ only in case would overwrite each other on a disk')
    refused(loadPortablePackage(files({ ...base, 'assets/a.bin': 42 })), 'invalid-file', 'assets/a.bin')
    refused(loadPortablePackage(null), 'not-a-file-map')
})

test('a package holds definition.json as UTF-8 JSON at its root', () => {
    refused(loadPortablePackage(files({ 'effect/definition.json': v2('nested'), 'glsl/main.glsl': FRAGMENT })), 'missing-file', 'definition.json')
    refused(loadPortablePackage(files({ 'definition.json': '{ "name": ', 'glsl/main.glsl': FRAGMENT })), 'invalid-json', 'definition.json')
    refused(loadPortablePackage(files({ 'definition.json': new Uint8Array([0xff, 0xfe, 0x7b]), 'glsl/main.glsl': FRAGMENT })), 'invalid-encoding', 'definition.json')
    refused(loadPortablePackage(files({ 'definition.json': v2('badStage'), 'glsl/main.glsl': new Uint8Array([0xc3, 0x28]) })), 'invalid-encoding', 'glsl/main.glsl')
    refused(loadPortablePackage(files({ 'definition.json': v2('noPasses', {}) })), 'invalid-passes', 'passes')
    const legacyNoPasses = loadPortablePackage(files({ 'definition.json': { name: 'legacyBare', func: 'legacyBare' }, 'glsl/legacyBare.glsl': FRAGMENT }))
    refused(legacyNoPasses, 'missing-field', 'passes')
    refused(loadPortablePackage(files({ 'definition.json': v2('declared', undefined, { shaders: { main: {} } }), 'glsl/main.glsl': FRAGMENT })), 'unknown-field', 'shaders')
})

test('split GLSL stages load as vertex and fragment, the keys of the built-in loader', () => {
    const loaded = loadPortablePackage(files({
        'definition.json': v2('splitStages', { deposit: { program: 'deposit', drawMode: 'points', count: 64, inputs: {}, outputs: { fragColor: 'outputTex' } } }),
        'glsl/deposit.vert': VERTEX,
        'glsl/deposit.frag': FRAGMENT,
        'wgsl/deposit.wgsl': WGSL,
    }))
    assert.deepEqual(loaded.diagnostics, [])
    assert.equal(loaded.profile, 'v2')
    assert.equal(loaded.shaders.deposit.vertex, VERTEX)
    assert.equal(loaded.shaders.deposit.fragment, FRAGMENT)
    assert.equal(loaded.shaders.deposit.wgsl, WGSL)
    assert.equal(loaded.shaders.deposit.glsl, undefined)
})

test('a vertex stage without its fragment stage, or a combined program beside split stages, is refused', () => {
    const definition = v2('stageRules', { deposit: { program: 'deposit', inputs: {}, outputs: { fragColor: 'outputTex' } } })
    const missingFragment = loadPortablePackage(files({ 'definition.json': definition, 'glsl/deposit.vert': VERTEX, 'wgsl/deposit.wgsl': WGSL }))
    refused(missingFragment, 'missing-stage', 'shaders/deposit')
    assert.match(missingFragment.diagnostics[0].path, /deposit/)
    refused(loadPortablePackage(files({ 'definition.json': definition, 'glsl/deposit.glsl': FRAGMENT, 'glsl/deposit.frag': FRAGMENT })), 'duplicate-stage', 'shaders/deposit')
    refused(loadPortablePackage(files({ 'definition.json': definition, 'glsl/other.glsl': FRAGMENT })), 'missing-shader', 'shaders/deposit')
})

test('one complete language covers every program; with a backend, that backend\'s language must', () => {
    const definition = v2('coverage', {
        first: { program: 'first', inputs: {}, outputs: { fragColor: 'tmp' } },
        second: { program: 'second', inputs: { inputTex: 'tmp' }, outputs: { fragColor: 'outputTex' } },
    }, { textures: { tmp: { width: 'screen', height: 'screen', format: 'rgba16f' } } })
    const glslOnly = files({ 'definition.json': definition, 'glsl/first.glsl': FRAGMENT, 'glsl/second.frag': FRAGMENT })
    assert.deepEqual(codes(loadPortablePackage(glslOnly)), [], 'a GLSL-only package is valid: third-party packages need one language')
    assert.deepEqual(codes(loadPortablePackage(glslOnly, { backend: 'webgl2' })), [])
    refused(loadPortablePackage(glslOnly, { backend: 'webgpu' }), 'missing-backend', 'shaders/first')

    const partialSecond = files({ 'definition.json': definition, 'glsl/first.glsl': FRAGMENT, 'glsl/second.glsl': FRAGMENT, 'wgsl/first.wgsl': WGSL })
    refused(loadPortablePackage(partialSecond), 'incomplete-language', 'shaders/second')
    refused(loadPortablePackage(partialSecond, { backend: 'webgl2' }), 'incomplete-language', 'shaders/second',
        'a language given for only some programs is refused, as registration refuses it')
    refused(loadPortablePackage(partialSecond, { backend: 'webgpu' }), 'missing-backend', 'shaders/second')
    refused(loadPortablePackage(glslOnly, { backend: 'metal' }), 'unsupported-backend')

    const legacy = files({ 'definition.json': { name: 'legacyWgsl', func: 'legacyWgsl', passes: [{ program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }] }, 'wgsl/main.wgsl': WGSL })
    const loaded = loadPortablePackage(legacy, { backend: 'webgpu' })
    assert.deepEqual(codes(loaded), [], 'a legacy WGSL-only package loads for WebGPU')
    assert.equal(loaded.profile, 'legacy')
    refused(loadPortablePackage(legacy, { backend: 'webgl2' }), 'missing-backend', 'shaders/main')
})

test('assets and every other file survive loading and packaging byte for byte', () => {
    const binary = Uint8Array.from({ length: 512 }, (_, index) => (index * 167 + 13) & 0xff)
    const mesh = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'
    const source = files({
        'definition.json': v2('assetKeeper'),
        'glsl/main.glsl': FRAGMENT,
        'wgsl/main.wgsl': WGSL,
        'help.md': '# Asset keeper\n',
        'assets/lut.bin': binary,
        'assets/mesh.obj': mesh,
        'glsl/unused.glsl': FRAGMENT,
    })
    const loaded = loadPortablePackage(source)
    assert.deepEqual(loaded.diagnostics, [])
    assert.deepEqual([...loaded.assets.get('assets/lut.bin')], [...binary])
    assert.equal(new TextDecoder().decode(loaded.assets.get('assets/mesh.obj')), mesh)
    assert.equal(loaded.help, '# Asset keeper\n')
    assert.equal(loaded.shaders.unused.glsl, FRAGMENT, 'a program no pass runs is kept with the package')
    const exported = packageFiles(loaded)
    assert.deepEqual([...exported.keys()], [...source.keys()])
    for (const [path, content] of source) {
        const expected = typeof content === 'string' ? new TextEncoder().encode(content) : content
        assert.deepEqual([...exported.get(path)], [...expected], path)
    }
    exported.get('assets/lut.bin')[0] ^= 0xff
    assert.equal(loaded.files.get('assets/lut.bin')[0], binary[0], 'the export is a copy')
    assert.deepEqual(codes(loadPortablePackage(exported)), [], 'an export loads again')
})

test('readPortable recognizes a root effect with relative ZIP paths', async () => {
    const entries = [
        { name: './definition.json', content: JSON.stringify(v2('relative')) },
        { name: './glsl/./main.glsl', content: FRAGMENT },
    ]
    const bytes = await zip(entries)
    const direct = await fileMapFromZip(bytes)
    assert.deepEqual(direct.diagnostics, [])
    const result = await readPortable(bytes)
    assert.equal(result.kind, 'effect')
    assert.deepEqual(result.loaded.diagnostics, [])
    assert.deepEqual(result.loaded.files, direct.files)
    assert.equal(result.loaded.shaders.main.glsl, FRAGMENT)
    await assert.rejects(readPortable(bytes, { maxEntries: 1 }), { code: 'damaged-archive' })
    await assert.rejects(readPortable(await zip([...entries, { name: 'workspace.json', content: '{}' }])),
        { code: 'ambiguous-package' })
    await assert.rejects(readPortable(await zip([{ name: 'nested/definition.json', content: '{}' }])),
        { code: 'missing-file' })
})

test('a ZIP archive reads into the same file map, stored or deflated', async () => {
    const binary = Uint8Array.from({ length: 300 }, (_, index) => (index * 31) & 0xff)
    const entries = [
        { name: 'definition.json', content: JSON.stringify(v2('zipped')) },
        { name: 'glsl/', method: 0, mode: 0o40755 },
        { name: 'glsl/main.glsl', content: FRAGMENT },
        { name: 'wgsl/main.wgsl', content: WGSL, method: 0 },
        { name: 'assets/data.bin', content: binary },
        { name: '__MACOSX/._definition.json', content: 'resource fork' },
        { name: 'assets/.DS_Store', content: 'finder' },
    ]
    const read = await fileMapFromZip(await zip(entries))
    assert.deepEqual(read.diagnostics, [])
    assert.deepEqual([...read.files.keys()], ['definition.json', 'glsl/main.glsl', 'wgsl/main.wgsl', 'assets/data.bin'])
    assert.deepEqual([...read.files.get('assets/data.bin')], [...binary])
    const loaded = loadPortablePackage(read.files, { backend: 'webgpu' })
    assert.deepEqual(loaded.diagnostics, [])
    assert.equal(loaded.shaders.main.glsl, FRAGMENT)
})

test('a ZIP entry must start on the archive disk without a ZIP64 disk marker', async () => {
    const entry = { name: 'definition.json', content: '{}', method: 0 }
    for (const [disk, reason] of [[1, /multi-disk/], [0xffff, /ZIP64/]]) {
        const read = await fileMapFromZip(await zip([{ ...entry, disk }]))
        assert.equal(read.files, null)
        assert.equal(read.diagnostics[0].code, 'unsupported-archive')
        assert.equal(read.diagnostics[0].path, entry.name)
        assert.match(read.diagnostics[0].message, reason)
    }
})

test('a ZIP archive is refused for encryption, ZIP64, traversal, duplicate paths, links and damage', async () => {
    const definition = { name: 'definition.json', content: JSON.stringify(v2('zipRefusal')) }
    const shader = { name: 'glsl/main.glsl', content: FRAGMENT }
    const refusedZip = async (entries, code, mutate) => {
        let bytes = await zip(entries)
        if (mutate) bytes = mutate(bytes)
        const read = await fileMapFromZip(bytes)
        assert.equal(read.files, null, code)
        assert.ok(read.diagnostics.some(entry => entry.code === code), `${code}: ${JSON.stringify(read.diagnostics)}`)
    }
    await refusedZip([definition, { ...shader, flags: 0x1 }], 'encrypted-entry')
    await refusedZip([definition, shader], 'unsupported-archive', bytes => {
        const out = new Uint8Array(bytes.length + 20)
        out.set(bytes.subarray(0, bytes.length - 22))
        new DataView(out.buffer).setUint32(bytes.length - 22, 0x07064b50, true)
        out.set(bytes.subarray(bytes.length - 22), bytes.length - 2)
        return out
    })
    await refusedZip([definition, { ...shader, size: 0xffffffff }], 'unsupported-archive')
    await refusedZip([definition, { name: '../evil.glsl', content: FRAGMENT }], 'invalid-path')
    await refusedZip([definition, { name: '/abs/main.glsl', content: FRAGMENT }], 'invalid-path')
    await refusedZip([definition, shader, { ...shader, method: 0 }], 'duplicate-path')
    await refusedZip([definition, shader, { name: 'glsl\\main.glsl', content: FRAGMENT }], 'duplicate-path')
    await refusedZip([definition, { name: 'glsl/main.glsl', content: 'definition.json', mode: 0o120777, method: 0 }], 'link-entry')
    await refusedZip([definition, { name: 'glsl/main.glsl', content: 'definition.json', madeBy: 19, mode: 0o120755, method: 0 }], 'link-entry')
    await refusedZip([definition, { ...shader, extraLength: 50000 }], 'damaged-archive')
    await refusedZip([definition, { ...shader, commentLength: 50000 }], 'damaged-archive')
    await refusedZip([definition, { ...shader, nameLength: 50000 }], 'damaged-archive')
    await refusedZip([definition, { ...shader, method: 12 }], 'unsupported-compression')
    await refusedZip([definition, { ...shader, crc: 1 }], 'damaged-archive')
    await refusedZip([definition, shader], 'damaged-archive', bytes => bytes.subarray(0, bytes.length - 5))
    {
        const zeroCentral = await fileMapFromZip(await zip([definition], { centralSize: 0 }))
        assert.equal(zeroCentral.files, null, 'zero centralSize')
        assert.ok(zeroCentral.diagnostics.some(entry => entry.code === 'damaged-archive'))

        const shortCentral = await fileMapFromZip(await zip([definition], { centralSize: 46 + definition.name.length - 1 }))
        assert.equal(shortCentral.files, null, 'centralSize 1 byte shorter than record')
        assert.ok(shortCentral.diagnostics.some(entry => entry.code === 'damaged-archive'))

        const trailingCentral = await fileMapFromZip(await zip([definition], { centralTrailing: new Uint8Array([0, 0, 0, 0]) }))
        assert.equal(trailingCentral.files, null, 'oversized centralSize with trailing bytes')
        assert.ok(trailingCentral.diagnostics.some(entry => entry.code === 'damaged-archive'))

        const darwinRegular = await fileMapFromZip(await zip([
            { ...definition, madeBy: 19, mode: 0o100644, extra: new Uint8Array([1, 2, 3, 4]), comment: 'ok' },
            { ...shader, madeBy: 19, mode: 0o100644 },
        ]))
        assert.deepEqual(darwinRegular.diagnostics, [])
        assert.deepEqual([...darwinRegular.files.keys()], ['definition.json', 'glsl/main.glsl'])
    }
    const read = await fileMapFromZip('not bytes')
    assert.equal(read.diagnostics[0].code, 'not-an-archive')
})

test('registration refuses a package before any registry changes when the backend lacks its language', async () => {
    const renderer = new CanvasRenderer()
    assert.equal(renderer.backend, 'glsl')
    const wgslOnly = { ...v2('wgslOnlyHere'), shaders: { main: { wgsl: WGSL } } }
    await assert.rejects(renderer.registerPortableEffect(wgslOnly), error => {
        assert.deepEqual(error.diagnostics?.map(entry => [entry.code, entry.path]), [['missing-backend', 'shaders/main']])
        return true
    })
    assert.equal(getEffect('user.wgslOnlyHere'), undefined)
    assert.equal(getEffect('user/wgslOnlyHere'), undefined)

    const split = { ...v2('splitRegistered'), shaders: { main: { vertex: VERTEX, fragment: FRAGMENT } } }
    const effect = await renderer.registerPortableEffect(split)
    assert.equal(effect.instance.shaders.main.vertex, VERTEX)
    assert.equal(getEffect('user.splitRegistered'), effect.instance)

    await assert.rejects(renderer.registerPortableEffect({ ...v2('combinedAndSplit'), shaders: { main: { glsl: FRAGMENT, fragment: FRAGMENT } } }),
        error => error.diagnostics?.[0]?.code === 'duplicate-stage')
    await assert.rejects(renderer.registerPortableEffect({ ...v2('vertexAlone'), shaders: { main: { vertex: VERTEX, wgsl: WGSL } } }),
        error => error.diagnostics?.[0]?.code === 'missing-stage')
    assert.equal(getEffect('user.combinedAndSplit'), undefined)
    assert.equal(getEffect('user.vertexAlone'), undefined)
})

test('a loaded package registers through registerPortableEffect', async () => {
    const loaded = loadPortablePackage(files({
        'definition.json': v2('loadedThenRegistered'),
        'glsl/main.vert': VERTEX,
        'glsl/main.frag': FRAGMENT,
    }), { backend: 'webgl2' })
    assert.deepEqual(loaded.diagnostics, [])
    const effect = await new CanvasRenderer().registerPortableEffect({ ...loaded.definition, shaders: loaded.shaders })
    assert.equal(getEffect('user.loadedThenRegistered'), effect.instance)
    assert.equal(effect.instance.shaders.main.fragment, FRAGMENT)
})

// The fixtures of package-forms.json as file maps, with minimal sources for
// the stage files each one names.
function fixtureFiles(fixture) {
    const map = new Map([['definition.json', JSON.stringify({
        format: 'noisemaker-portable-effect', version: 2,
        name: fixture.id.replace(/-(.)/g, (_, c) => c.toUpperCase()),
        func: fixture.id.replace(/-(.)/g, (_, c) => c.toUpperCase()),
        ...fixture.definition,
    })]])
    const sources = { glsl: ['glsl', '.glsl', FRAGMENT], vertex: ['glsl', '.vert', VERTEX], fragment: ['glsl', '.frag', FRAGMENT], wgsl: ['wgsl', '.wgsl', WGSL] }
    for (const [program, stages] of Object.entries(fixture.shaders)) {
        for (const stage of stages) {
            const [directory, extension, source] = sources[stage]
            map.set(`${directory}/${program}${extension}`, source)
        }
    }
    return map
}

test('every pass property and every resource form of the grammar has a positive and a negative fixture', () => {
    const covered = { positive: new Set(), negative: new Set() }
    const known = new Set([...PASS_KEYS.map(key => `pass:${key}`), ...RESOURCE_FORMS.map(form => `resource:${form}`)])
    const ids = new Set()
    for (const fixture of FORMS.fixtures) {
        assert.ok(!ids.has(fixture.id), `fixture ${fixture.id} is listed twice`)
        ids.add(fixture.id)
        assert.ok(['positive', 'negative'].includes(fixture.kind), fixture.id)
        for (const entry of fixture.covers) {
            assert.ok(known.has(entry), `${fixture.id} covers ${entry}, which the grammar does not list`)
            covered[fixture.kind].add(entry)
        }
    }
    // A field that has no effect is refused in version 2, so its fixture is a refusal.
    const inert = new Set(INERT_PASS_KEYS.map(key => `pass:${key}`))
    for (const entry of known) {
        if (!inert.has(entry)) assert.ok(covered.positive.has(entry), `${entry} has no positive fixture`)
        assert.ok(covered.negative.has(entry), `${entry} has no negative fixture`)
    }
    for (const entry of inert) {
        assert.ok(!covered.positive.has(entry), `${entry} has no effect, so no version 2 package may declare it`)
    }
    // Each value with no effect has a fixture that version 2 refuses.
    for (const entry of [...inert, 'pass:workgroups', 'pass:inputs']) {
        assert.ok(FORMS.fixtures.some(fixture => fixture.covers.includes(entry) && fixture.expect?.code === 'unsupported-field'), entry)
    }
})

for (const fixture of FORMS.fixtures) {
    test(`fixture ${fixture.id} (${fixture.kind}: ${fixture.covers.join(', ')})`, async () => {
        const loaded = loadPortablePackage(fixtureFiles(fixture))
        if (fixture.kind === 'negative') {
            refused(loaded, fixture.expect.code, fixture.expect.path)
            return
        }
        assert.deepEqual(loaded.diagnostics, [])
        const effect = await new CanvasRenderer().registerPortableEffect({ ...loaded.definition, shaders: loaded.shaders })
        assert.equal(getEffect(`user.${loaded.definition.func}`), effect.instance)
        assert.deepEqual(Object.keys(effect.instance.shaders), Object.keys(fixture.shaders))
    })
}

test('a program named after a prototype key is refused, and no object of the realm gains a stage', async () => {
    const definition = v2('protoNames')
    for (const path of ['wgsl/__proto__.wgsl', 'glsl/__proto__.vert', 'glsl/constructor.glsl', 'wgsl/toString.wgsl']) {
        refused(loadPortablePackage(files({ 'definition.json': definition, 'glsl/main.glsl': FRAGMENT, [path]: 'POLLUTED' })), 'reserved-name', path)
    }
    assert.equal(({}).wgsl, undefined)
    assert.equal(({}).vertex, undefined)
    assert.equal(({ ...{ glsl: FRAGMENT } }).vertex, undefined)
    // A pass whose program is a prototype key has no shader of its own.
    const constructorPass = v2('protoPass', { main: { program: 'constructor', inputs: {}, outputs: { fragColor: 'outputTex' } } })
    refused(loadPortablePackage(files({ 'definition.json': constructorPass })), 'missing-shader', 'shaders/constructor')
    await assert.rejects(new CanvasRenderer().registerPortableEffect({ ...constructorPass, shaders: {} }), /reserved program name constructor/)
    assert.equal(getEffect('user.protoPass'), undefined)
})

test('the backend is judged when it is certain: a renderer that prefers WebGPU may still fall back', async () => {
    const legacyGlsl = {
        name: 'fallbackGlsl', func: 'fallbackGlsl',
        passes: [{ program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        shaders: { main: { glsl: FRAGMENT } },
    }
    const renderer = new CanvasRenderer({ preferWebGPU: true })
    const effect = await renderer.registerPortableEffect(legacyGlsl)
    assert.equal(getEffect('user.fallbackGlsl'), effect.instance, 'a GLSL package registers before the first compile, for the WebGL2 fallback')
})

test('a shader must still contain source after include expansion', () => {
    const load = source => loadPortablePackage(files({
        'definition.json': v2('emptyStage', undefined, { includes: ['shared/a.glsl'] }),
        'glsl/main.glsl': source,
        'shared/a.glsl': '  \n',
    }))
    const directive = '#include "shared/a.glsl"'
    refused(load(directive), 'empty-stage', 'glsl/main.glsl')
    const populated = load(FRAGMENT.replace('void main', directive + '\nvoid main'))
    assert.deepEqual(populated.diagnostics, [])
    assert.ok(populated.shaders.main.glsl.includes('void main'))
})

test('a stage file that holds only white space is refused', () => {
    const definition = v2('emptyStage')
    refused(loadPortablePackage(files({ 'definition.json': definition, 'glsl/main.glsl': '  \n\t' })), 'empty-stage', 'glsl/main.glsl')
    refused(loadPortablePackage(files({ 'definition.json': definition, 'glsl/main.glsl': '', 'glsl/main.vert': VERTEX, 'glsl/main.frag': FRAGMENT })),
        'empty-stage', 'glsl/main.glsl', 'an empty combined program beside split stages is not silently dropped')
})

test('paths a Windows disk would change or cannot hold are refused, and so are names that fold to one file', () => {
    const base = { 'definition.json': v2('windowsNames'), 'glsl/main.glsl': FRAGMENT }
    for (const path of ['help.md.', 'assets/a.bin ', 'assets/CON', 'assets/nul.txt', 'definition.json:alt', 'assets/a<b', 'assets/a|b', 'assets/a?b']) {
        refused(loadPortablePackage(files({ ...base, [path]: 'x' })), 'invalid-path', path)
    }
    refused(loadPortablePackage(files({ ...base, 'assets/s.bin': 'a', 'assets/ſ.bin': 'b' })), 'duplicate-path')
})

test('a loaded package keeps its own copy of the bytes it was given', () => {
    const asset = Uint8Array.from([1, 2, 3, 4])
    const loaded = loadPortablePackage(new Map([['definition.json', JSON.stringify(v2('ownBytes'))], ['glsl/main.glsl', FRAGMENT], ['assets/a.bin', asset]]))
    assert.deepEqual(loaded.diagnostics, [])
    asset[0] = 99
    assert.deepEqual([...loaded.assets.get('assets/a.bin')], [1, 2, 3, 4])
    assert.deepEqual([...packageFiles(loaded).get('assets/a.bin')], [1, 2, 3, 4])
})

test('a ZIP archive is refused when entries share bytes, a local header disagrees, a stream is damaged or a size is impossible', async () => {
    const definition = { name: 'definition.json', content: JSON.stringify(v2('zipHardening')) }
    const big = new Uint8Array(4096)
    const expectRefused = async (entries, code) => {
        const read = await fileMapFromZip(await zip(entries))
        assert.equal(read.files, null, code)
        assert.ok(read.diagnostics.some(entry => entry.code === code), `${code}: ${JSON.stringify(read.diagnostics)}`)
    }
    await expectRefused([definition, { name: 'assets/a.bin', content: big }, { name: 'assets/b.bin', content: big, aliasOf: 1 }], 'damaged-archive')
    await expectRefused([definition, { name: 'glsl/main.glsl', localName: '../../evil.sh', content: FRAGMENT }], 'damaged-archive')
    await expectRefused([definition, { name: 'glsl/main.glsl', content: FRAGMENT, localMethod: 0 }], 'damaged-archive')
    await expectRefused([definition, { name: 'assets/a.bin', content: big, body: Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]) }], 'damaged-archive')
    await expectRefused([definition, { name: 'assets/a.bin', content: Uint8Array.from([1]), size: 0x7ffffff0 }], 'damaged-archive')
    // An entry that records its sizes in a data descriptor (flag bit 3) reads from its central record.
    const read = await fileMapFromZip(await zip([definition, { name: 'glsl/main.glsl', content: FRAGMENT, flags: 0x8 }]))
    assert.deepEqual(read.diagnostics, [])
    assert.equal(new TextDecoder().decode(read.files.get('glsl/main.glsl')), FRAGMENT)
})

test('a ZIP archive padded with zero bytes after its end record reads, as some archivers write it', async () => {
    const archive = await zip([
        { name: 'definition.json', content: JSON.stringify(v2('paddedZip')) },
        { name: 'glsl/main.glsl', content: FRAGMENT },
    ])
    const padded = new Uint8Array(10240)
    padded.set(archive)
    const read = await fileMapFromZip(padded)
    assert.deepEqual(read.diagnostics, [])
    assert.deepEqual([...read.files.keys()], ['definition.json', 'glsl/main.glsl'])
    const junk = new Uint8Array(archive.length + 4)
    junk.set(archive)
    junk.set([1, 2, 3, 4], archive.length)
    assert.equal((await fileMapFromZip(junk)).files, null, 'bytes other than zero after the end record are refused')
})

test('reserved device names are refused in each form a Windows disk reserves, and other names are kept apart', () => {
    for (const path of ['assets/COM¹', 'assets/lpt³.bin', 'assets/con .txt', 'assets/CONIN$', 'assets/conout$.log']) {
        assert.equal(normalizePackagePath(path), null, path)
    }
    for (const path of ['assets/console.txt', 'assets/conf.json', 'assets/a ', 'assets/com.json']) {
        assert.equal(normalizePackagePath(path), path, path)
    }
    const base = { 'definition.json': v2('distinctNames'), 'glsl/main.glsl': FRAGMENT }
    const twoFiles = loadPortablePackage(files({ ...base, 'assets/straße.png': 'a', 'assets/strasse.png': 'b' }))
    assert.deepEqual(twoFiles.diagnostics, [], 'a letter whose upper case is two letters keeps its name apart')
    // Names compare in NFC, where the Kelvin sign is the letter K.
    refused(loadPortablePackage(files({ ...base, 'assets/K.png': 'a', 'assets/k.png': 'b' })), 'duplicate-path')
})

test('the backend option names a backend, not an inherited key', () => {
    const glsl = files({ 'definition.json': v2('backendOption'), 'glsl/main.glsl': FRAGMENT })
    for (const backend of ['constructor', 'toString', '__proto__']) {
        refused(loadPortablePackage(glsl, { backend }), 'unsupported-backend')
    }
})

// outputTex3d and outputGeo hand on a 2D texture the expander resolves: the
// field's own chain input, a texture declared in textures (blank when no pass
// writes it) and, for outputTex3d only, a chain-scoped global_ texture.
// Version 2 refuses any other name, even one a pass writes or the effect
// declares; the legacy profile accepts it.
test('a version 2 outputTex3d or outputGeo names a 2D texture the expander can hand on', () => {
    const write = name => ({ fill: { program: 'main', inputs: {}, outputs: { fragColor: name } } })
    const compute = target => ({ sim: { program: 'main', type: 'compute', inputs: {}, storageTextures: { v: target } }, ...write('atlas') })
    const texture = { width: 8, height: 8, format: 'rgba16f' }
    const volume = { ...texture, depth: 8 }
    const textures = { atlas: texture, unwritten: texture, both: texture, global_g: texture, feedback_trail: texture }
    const textures3d = { volume, both: volume, global_vol: volume }
    const load = (extra, passes = write('atlas')) =>
        loadPortablePackage(files({ 'definition.json': v2('handOn', passes, { textures, textures3d, ...extra }), 'glsl/main.glsl': FRAGMENT }))
    const remedy = field => field === 'outputTex3d'
        ? 'name a 2D texture declared in textures, a global_ texture of the chain, or inputTex3d to pass the input through'
        : 'name a 2D texture declared in textures, or inputGeo to pass the input through'
    for (const [extra, passes] of [
        [{ outputTex3d: 'atlas' }], [{ outputTex3d: 'unwritten' }], [{ outputTex3d: 'inputTex3d' }],
        [{ outputTex3d: 'global_ca_state' }], [{ outputTex3d: 'global_g' }], [{ outputTex3d: 'unwritten' }, compute('unwritten')],
        [{ outputGeo: 'atlas' }], [{ outputGeo: 'unwritten' }], [{ outputGeo: 'inputGeo' }],
    ]) {
        const result = load(extra, passes)
        assert.deepEqual(result.diagnostics, [], JSON.stringify(extra))
        assert.ok(result.definition, JSON.stringify(extra))
    }
    // A pipeline name, a feedback_ name, a 3D texture, an undeclared storage
    // target or the other field's passthrough is never one, even when a pass
    // writes it or the effect declares it.
    const undeclared = 'not a texture the effect declares in textures'
    const pipelineName = 'a pipeline name'
    const threeD = 'declared in textures3d, a 3D texture'
    const feedback = 'a feedback_ texture'
    for (const [field, value, reason, passes] of [
        ['outputTex3d', 'missing', undeclared], ['outputTex3d', 'global_', 'the global_ prefix alone'],
        ['outputTex3d', 'volume', threeD], ['outputTex3d', 'both', threeD], ['outputTex3d', 'global_vol', threeD],
        ['outputTex3d', 'scratch', undeclared, compute('scratch')], ['outputTex3d', 'volume', threeD, compute('volume')],
        ['outputTex3d', 'outputTex', pipelineName, write('outputTex')], ['outputTex3d', 'inputGeo', pipelineName, write('inputGeo')],
        ['outputTex3d', 'feedback_trail', feedback, write('feedback_trail')],
        ['outputGeo', 'missing', undeclared], ['outputGeo', 'volume', threeD], ['outputGeo', 'both', threeD],
        ['outputGeo', 'global_g', 'a global_ texture, and outputGeo is node-local'],
        ['outputGeo', 'global_scratch', 'a global_ texture, and outputGeo is node-local', write('global_scratch')],
        ['outputGeo', 'scratch', undeclared, compute('scratch')], ['outputGeo', 'inputTex3d', pipelineName, write('inputTex3d')],
        ['outputGeo', 'outputTex3d', pipelineName, write('outputTex3d')], ['outputGeo', 'feedback_trail', feedback],
    ]) {
        const result = load({ [field]: value }, passes)
        refused(result, 'unsupported-field', field)
        assert.equal(result.diagnostics.find(entry => entry.path === field).message,
            `${field} names "${value}", which is ${reason}; ${remedy(field)}`, `${field} ${value}`)
    }
    // The expander ignores outputTex3d, passthrough or not, when a pass writes
    // the pipeline output outputTex3d.
    const writesOut3d = { ...write('atlas'), out: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex3d' } } }
    for (const value of ['atlas', 'global_g', 'inputTex3d']) {
        const shadowed = load({ outputTex3d: value }, writesOut3d)
        refused(shadowed, 'unsupported-field', 'outputTex3d')
        assert.equal(shadowed.diagnostics.find(entry => entry.path === 'outputTex3d').message,
            'outputTex3d has no effect when a pass writes outputTex3d; remove the field or that pass output', value)
    }
    assert.deepEqual(load({}, writesOut3d).diagnostics, [])
    // An invalid passes field and a handed-on name the effect does not declare
    // are both reported.
    const array = load({ outputTex3d: 'missing' }, [{ name: 'fill', program: 'main', outputs: { fragColor: 'atlas' } }])
    assert.deepEqual(array.diagnostics.map(entry => [entry.code, entry.path]), [['invalid-passes', 'passes'], ['unsupported-field', 'outputTex3d']])
})

test('a legacy package keeps accepting an outputTex3d or outputGeo that nothing produces', () => {
    for (const field of ['outputTex3d', 'outputGeo']) {
        const legacy = { name: 'handOnLegacy', func: 'handOnLegacy', passes: [{ name: 'fill', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }], [field]: 'missing' }
        const result = loadPortablePackage(files({ 'definition.json': legacy, 'glsl/main.glsl': FRAGMENT }))
        assert.equal(result.profile, 'legacy')
        assert.ok(result.definition, JSON.stringify(result.diagnostics))
        assert.equal(result.definition[field], 'missing')
    }
})

// Permanent public-spec gate: every public grammar entry in
// shaders/src/portable/grammar.js must be demonstrated by an
// independent non-catalog fixture (or explicitly refused when inert).
function collectObservedGrammar(packageDefs, descriptorDefs) {
    const seen = {
        topLevel: new Set(),
        globalTypes: new Set(),
        globalSpecKeys: new Set(),
        uiKeys: new Set(),
        uiControls: new Set(),
        enabledByOps: new Set(),
        textureSpecKeys: new Set(),
        textureFilters: new Set(),
        samplerTypes: new Set(),
        dimKeywords: new Set(),
        dimSpecKeys: new Set(),
        formats: new Set(),
        drawModes: new Set(),
        passTypes: new Set(),
        pipelineInputs: new Set(),
        pipelineOutputs: new Set(),
        conditionContainers: new Set(),
        layoutEntryKeys: new Set(),
        byteLayoutKeys: new Set(),
        capabilityKeys: new Set(),
        bindingKinds: new Set(),
        descriptorKeys: new Set(),
        optionSchemaKeys: new Set(),
        optionTypes: new Set(),
        bindingSlotKeys: new Set(),
        dependencyKinds: new Set(),
        uploadOrientations: new Set(),
    }

    const recordDim = (dim) => {
        if (typeof dim === 'string' && grammar.DIM_KEYWORDS.includes(dim)) seen.dimKeywords.add(dim)
        if (dim && typeof dim === 'object' && !Array.isArray(dim)) {
            for (const k of Object.keys(dim)) seen.dimSpecKeys.add(k)
        }
    }

    const recordLayout = (layout) => {
        const entries = Array.isArray(layout) ? layout : (layout && typeof layout === 'object' ? Object.values(layout).flat() : [])
        for (const entry of entries) {
            if (!entry || typeof entry !== 'object') continue
            for (const k of Object.keys(entry)) {
                if (grammar.LAYOUT_ENTRY_KEYS.includes(k)) seen.layoutEntryKeys.add(k)
                if (grammar.BYTE_LAYOUT_KEYS.includes(k)) seen.byteLayoutKeys.add(k)
            }
        }
    }

    for (const def of packageDefs) {
        for (const k of Object.keys(def)) seen.topLevel.add(k)
        for (const spec of Object.values(def.globals || {})) {
            if (spec.type) seen.globalTypes.add(spec.type)
            for (const k of Object.keys(spec)) seen.globalSpecKeys.add(k)
            if (spec.ui && typeof spec.ui === 'object') {
                for (const k of Object.keys(spec.ui)) seen.uiKeys.add(k)
                if (typeof spec.ui.control === 'string') seen.uiControls.add(spec.ui.control)
                if (spec.ui.enabledBy && typeof spec.ui.enabledBy === 'object') {
                    const walkEnabledBy = (node) => {
                        if (!node || typeof node !== 'object') return
                        if (Array.isArray(node)) { node.forEach(walkEnabledBy); return }
                        for (const op of grammar.ENABLED_BY_OPS) {
                            if (Object.hasOwn(node, op)) seen.enabledByOps.add(op)
                        }
                        if (node.and) walkEnabledBy(node.and)
                        if (node.or) walkEnabledBy(node.or)
                        if (node.not) walkEnabledBy(node.not)
                    }
                    walkEnabledBy(spec.ui.enabledBy)
                }
            }
        }
        for (const texMap of [def.textures, def.textures3d]) {
            for (const tex of Object.values(texMap || {})) {
                for (const k of Object.keys(tex)) seen.textureSpecKeys.add(k)
                if (tex.format) seen.formats.add(tex.format)
                if (tex.filter) seen.textureFilters.add(tex.filter)
                recordDim(tex.width)
                recordDim(tex.height)
                recordDim(tex.depth)
            }
        }
        for (const pass of Object.values(def.passes || {})) {
            if (pass.type) seen.passTypes.add(pass.type)
            if (pass.drawMode) seen.drawModes.add(pass.drawMode)
            if (pass.viewport && typeof pass.viewport === 'object') {
                recordDim(pass.viewport.width)
                recordDim(pass.viewport.height)
            }
            if (pass.samplerTypes && typeof pass.samplerTypes === 'object') {
                for (const s of Object.values(pass.samplerTypes)) seen.samplerTypes.add(s)
            }
            if (pass.conditions && typeof pass.conditions === 'object') {
                for (const k of Object.keys(pass.conditions)) seen.conditionContainers.add(k)
            }
            for (const src of Object.values(pass.inputs || {})) {
                if (typeof src === 'string') seen.pipelineInputs.add(src)
            }
            for (const dst of Object.values(pass.outputs || {})) {
                if (typeof dst === 'string') seen.pipelineOutputs.add(dst)
            }
        }
        if (def.uniformLayout) recordLayout(def.uniformLayout)
        if (def.uniformLayouts && typeof def.uniformLayouts === 'object') {
            for (const layout of Object.values(def.uniformLayouts)) recordLayout(layout)
        }
        for (const cap of def.capabilities || []) {
            for (const k of Object.keys(cap)) seen.capabilityKeys.add(k)
            if (cap.bindings && typeof cap.bindings === 'object') {
                for (const k of Object.keys(cap.bindings)) seen.bindingKinds.add(k)
            }
        }
    }

    const recordOptionSchema = (schema) => {
        if (!schema || typeof schema !== 'object') return
        for (const k of Object.keys(schema)) seen.optionSchemaKeys.add(k)
        if (schema.type) seen.optionTypes.add(schema.type)
        if (schema.properties && typeof schema.properties === 'object') {
            for (const child of Object.values(schema.properties)) recordOptionSchema(child)
        }
        if (schema.items) recordOptionSchema(schema.items)
    }

    for (const desc of descriptorDefs) {
        for (const k of Object.keys(desc)) seen.descriptorKeys.add(k)
        if (desc.uploadOrientation) seen.uploadOrientations.add(desc.uploadOrientation)
        for (const opt of Object.values(desc.options || {})) recordOptionSchema(opt)
        for (const kind of Object.keys(desc.bindings || {})) {
            seen.bindingKinds.add(kind)
            for (const slot of Object.values(desc.bindings[kind] || {})) {
                for (const k of Object.keys(slot)) seen.bindingSlotKeys.add(k)
            }
        }
        for (const k of Object.keys(desc.dependencies || {})) seen.dependencyKinds.add(k)
    }
    return seen
}

test('every public grammar vocabulary entry has an independent non-catalog fixture', async () => {
    const positiveFixtures = [...FORMS.fixtures, ...(FORMS.grammarFixtures || [])].filter(f => f.kind === 'positive')
    const packageDefs = []
    for (const fixture of positiveFixtures) {
        const pkgMap = fixtureFiles(fixture)
        const loaded = loadPortablePackage(pkgMap)
        assert.deepEqual(loaded.diagnostics, [], `fixture ${fixture.id} must load cleanly: ${JSON.stringify(loaded.diagnostics)}`)
        if (FORMS.grammarFixtures?.includes(fixture)) {
            const effect = await new CanvasRenderer().registerPortableEffect({ ...loaded.definition, shaders: loaded.shaders })
            assert.equal(getEffect(`user.${loaded.definition.func}`), effect.instance, fixture.id)
        }
        packageDefs.push(JSON.parse(pkgMap.get('definition.json')))
    }

    const descriptorDefs = FORMS.descriptorFixtures || []
    for (const entry of descriptorDefs) {
        const result = normalizeCapabilityDescriptor(entry.descriptor)
        assert.deepEqual(result.diagnostics, [], `descriptor fixture ${entry.id}: ${JSON.stringify(result.diagnostics)}`)
    }

    const seen = collectObservedGrammar(packageDefs, descriptorDefs.map(entry => entry.descriptor))
    const required = [
        ['DECLARATIVE_TOP_LEVEL_KEYS', grammar.DECLARATIVE_TOP_LEVEL_KEYS, seen.topLevel],
        ['GLOBAL_TYPES', grammar.GLOBAL_TYPES, seen.globalTypes],
        ['GLOBAL_SPEC_KEYS', grammar.GLOBAL_SPEC_KEYS, seen.globalSpecKeys],
        ['UI_KEYS', grammar.UI_KEYS, seen.uiKeys],
        ['UI_CONTROLS', grammar.UI_CONTROLS, seen.uiControls],
        ['ENABLED_BY_OPS', grammar.ENABLED_BY_OPS, seen.enabledByOps],
        ['TEXTURE_SPEC_KEYS', grammar.TEXTURE_SPEC_KEYS, seen.textureSpecKeys],
        ['TEXTURE_FILTERS', grammar.TEXTURE_FILTERS, seen.textureFilters],
        ['SAMPLER_TYPES', grammar.SAMPLER_TYPES, seen.samplerTypes],
        ['DIM_KEYWORDS', grammar.DIM_KEYWORDS, seen.dimKeywords],
        ['DIM_SPEC_KEYS (active)', grammar.DIM_SPEC_KEYS.filter(k => !grammar.INERT_DIM_SPEC_KEYS.includes(k)), seen.dimSpecKeys],
        ['FORMATS', grammar.FORMATS, seen.formats],
        ['DRAW_MODES', grammar.DRAW_MODES, seen.drawModes],
        ['PASS_TYPES', grammar.PASS_TYPES, seen.passTypes],
        ['PIPELINE_INPUTS (active)', grammar.PIPELINE_INPUTS.filter(k => !grammar.INERT_PIPELINE_INPUTS.includes(k)), seen.pipelineInputs],
        ['PIPELINE_OUTPUTS', grammar.PIPELINE_OUTPUTS, seen.pipelineOutputs],
        ['CONDITION_CONTAINER_KEYS', grammar.CONDITION_CONTAINER_KEYS, seen.conditionContainers],
        ['LAYOUT_ENTRY_KEYS', grammar.LAYOUT_ENTRY_KEYS, seen.layoutEntryKeys],
        ['BYTE_LAYOUT_KEYS', grammar.BYTE_LAYOUT_KEYS, seen.byteLayoutKeys],
        ['CAPABILITY_KEYS', grammar.CAPABILITY_KEYS, seen.capabilityKeys],
        ['BINDING_KINDS', grammar.BINDING_KINDS, seen.bindingKinds],
        ['DESCRIPTOR_KEYS', grammar.DESCRIPTOR_KEYS, seen.descriptorKeys],
        ['OPTION_SCHEMA_KEYS', grammar.OPTION_SCHEMA_KEYS, seen.optionSchemaKeys],
        ['OPTION_TYPES', grammar.OPTION_TYPES, seen.optionTypes],
        ['BINDING_SLOT_KEYS', grammar.BINDING_SLOT_KEYS, seen.bindingSlotKeys],
        ['DEPENDENCY_KINDS', grammar.DEPENDENCY_KINDS, seen.dependencyKinds],
        ['UPLOAD_ORIENTATIONS', grammar.UPLOAD_ORIENTATIONS, seen.uploadOrientations],
    ]
    const missing = []
    for (const [label, expected, actual] of required) {
        const absent = expected.filter(entry => !actual.has(entry))
        if (absent.length) missing.push(`${label}: ${absent.join(', ')}`)
    }
    assert.deepEqual(missing, [], `public grammar entries missing independent fixtures:\n${missing.join('\n')}`)
})

test('Portable viewer readPackage fetches and stamps declared v2 shared includes for directory packages', async () => {
    const def = v2(
        'includeDemo',
        { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
        { includes: ['shared/common.glsl', 'shared/nested/helper.wgsl'] }
    )
    const resources = new Map([
        ['http://127.0.0.1/pkg/definition.json', { body: JSON.stringify(def), etag: '"def-1"' }],
        ['http://127.0.0.1/pkg/glsl/main.glsl', {
            body: '#version 300 es\nprecision highp float;\n#include "shared/common.glsl"\nout vec4 fragColor;\nvoid main() { fragColor = helperColor(); }\n',
            etag: '"glsl-1"'
        }],
        ['http://127.0.0.1/pkg/wgsl/main.wgsl', {
            body: '#include "shared/nested/helper.wgsl"\n@fragment fn main() -> @location(0) vec4<f32> { return helperColor(); }\n',
            etag: '"wgsl-1"'
        }],
        ['http://127.0.0.1/pkg/shared/common.glsl', {
            body: 'vec4 helperColor() { return vec4(1.0); }\n',
            etag: '"inc-glsl-1"'
        }],
        ['http://127.0.0.1/pkg/shared/nested/helper.wgsl', {
            body: 'fn helperColor() -> vec4<f32> { return vec4<f32>(1.0); }\n',
            lastModified: 'Wed, 09 Dec 2026 00:00:00 GMT'
        }]
    ])

    const requested = []
    const mockFetch = async (url) => {
        const href = url instanceof URL ? url.href : String(url)
        requested.push(href)
        const entry = resources.get(href)
        if (!entry) {
            return {
                ok: false,
                status: 404,
                headers: new Headers(),
                async arrayBuffer() { return new ArrayBuffer(0) }
            }
        }
        const headers = new Headers()
        if (entry.etag) headers.set('ETag', entry.etag)
        if (entry.lastModified) headers.set('Last-Modified', entry.lastModified)
        const bytes = new TextEncoder().encode(entry.body)
        return {
            ok: true,
            status: 200,
            headers,
            async arrayBuffer() { return bytes.slice().buffer }
        }
    }

    const { files: fetchedFiles, stamps } = await readPackage(new URL('http://127.0.0.1/pkg/'), mockFetch)

    assert.equal(fetchedFiles.has('shared/common.glsl'), true)
    assert.equal(fetchedFiles.has('shared/nested/helper.wgsl'), true)
    assert.equal(stamps.get('http://127.0.0.1/pkg/shared/common.glsl'), '"inc-glsl-1"')
    assert.equal(stamps.get('http://127.0.0.1/pkg/shared/nested/helper.wgsl'), 'Wed, 09 Dec 2026 00:00:00 GMT')

    const packageMap = new Map([...fetchedFiles].map(([path, buf]) => [path, new Uint8Array(buf)]))
    const loaded = loadPortablePackage(packageMap)
    assert.deepEqual(loaded.diagnostics, [])
    assert.match(loaded.shaders.main.glsl, /vec4 helperColor\(\)/)
    assert.match(loaded.shaders.main.wgsl, /fn helperColor\(\)/)
})

test('Portable viewer readPackage deduplicates includes, refuses traversal/invalid entries, and watches missing valid includes', async () => {
    const def = v2(
        'includeGuardDemo',
        { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
        {
            includes: [
                'shared/common.glsl',
                'shared/common.glsl',
                'shared/Common.glsl',
                'shared/missing.glsl',
                '../escape.glsl',
                '/etc/passwd.glsl',
                'shared/../escape.glsl',
                'shared/not-a-shader.txt',
                'glsl/main.glsl',
                null,
                42
            ]
        }
    )
    const resources = new Map([
        ['http://127.0.0.1/pkg/definition.json', { body: JSON.stringify(def), etag: '"def-1"' }],
        ['http://127.0.0.1/pkg/glsl/main.glsl', { body: FRAGMENT, etag: '"glsl-1"' }],
        ['http://127.0.0.1/pkg/shared/common.glsl', { body: 'vec4 h() { return vec4(1.0); }\n', etag: '"inc-1"' }]
    ])

    const requested = []
    const mockFetch = async (url) => {
        const href = url instanceof URL ? url.href : String(url)
        requested.push(href)
        const entry = resources.get(href)
        if (!entry) {
            return { ok: false, status: 404, headers: new Headers(), async arrayBuffer() { return new ArrayBuffer(0) } }
        }
        const headers = new Headers()
        if (entry.etag) headers.set('ETag', entry.etag)
        const bytes = new TextEncoder().encode(entry.body)
        return { ok: true, status: 200, headers, async arrayBuffer() { return bytes.slice().buffer } }
    }

    const { files: fetchedFiles, stamps } = await readPackage(new URL('http://127.0.0.1/pkg/'), mockFetch)

    assert.equal(requested.filter(u => u === 'http://127.0.0.1/pkg/shared/common.glsl').length, 1)
    assert.equal(requested.some(u => u.includes('Common.glsl')), false)
    assert.equal(requested.some(u => u.includes('escape.glsl') || u.includes('passwd') || u.includes('not-a-shader.txt')), false)
    assert.equal(fetchedFiles.has('shared/common.glsl'), true)
    assert.equal(stamps.get('http://127.0.0.1/pkg/shared/common.glsl'), '"inc-1"')
    assert.equal(stamps.has('http://127.0.0.1/pkg/shared/missing.glsl'), true)
    assert.equal(stamps.get('http://127.0.0.1/pkg/shared/missing.glsl'), null)
})

test('readFileMap, loadPortablePackage, and instantiatePortableEffect normalize null or non-object options', () => {
    const mapResult = readFileMap({}, null)
    assert.deepEqual(mapResult.diagnostics, [])
    assert.equal(mapResult.files.size, 0)

    const loadedEmpty = loadPortablePackage({}, null)
    assert.equal(loadedEmpty.definition, null)
    assert.ok(loadedEmpty.diagnostics.some(entry => entry.code === 'missing-file' && entry.path === 'definition.json'))

    const loadedValid = loadPortablePackage(files({
        'definition.json': v2('nullOptionsDemo'),
        'glsl/main.glsl': FRAGMENT,
    }), null)
    assert.deepEqual(loadedValid.diagnostics, [])

    assert.throws(() => instantiatePortableEffect({}, null), error => {
        assert.ok(Array.isArray(error.diagnostics) && error.diagnostics.some(entry => entry.code === 'not-an-object'))
        return true
    })
    const instantiated = instantiatePortableEffect(loadedValid, null)
    assert.equal(instantiated.func, 'nullOptionsDemo')
})

test('validateDeclaredIncludes rejects empty-stem dotfiles at any subdirectory depth', () => {
    const diagnostics = []
    const valid = validateDeclaredIncludes([
        'shared/.glsl',
        'shared/sub/.glsl',
        'shared/a/b/.wgsl',
        'shared/sub/ok.glsl',
    ], diagnostics)
    assert.deepEqual(valid, ['shared/sub/ok.glsl'])
    assert.deepEqual(
        diagnostics.map(entry => [entry.code, entry.path]),
        [
            ['invalid-include-path', 'includes.0'],
            ['invalid-include-path', 'includes.1'],
            ['invalid-include-path', 'includes.2'],
        ],
    )
})

test('loadPortablePackage diagnoses non-object legacy passes and omitted pass.program without matching glsl/undefined.glsl', () => {
    for (const badPass of [null, 42, 'main', []]) {
        const result = loadPortablePackage({
            'definition.json': JSON.stringify({ passes: [badPass] }),
            'glsl/undefined.glsl': FRAGMENT,
        })
        assert.equal(result.profile, 'legacy')
        refused(result, 'invalid-value', 'passes.0')
    }

    for (const badPass of [{}, { program: '' }, { program: '   ' }, { program: 123 }, { program: null }]) {
        const result = loadPortablePackage({
            'definition.json': JSON.stringify({ passes: [badPass] }),
            'glsl/undefined.glsl': FRAGMENT,
        })
        assert.equal(result.profile, 'legacy')
        refused(result, 'missing-field', 'passes.0.program')
    }

    const mixed = loadPortablePackage({
        'definition.json': JSON.stringify({ passes: [{ program: 'main' }, null, {}] }),
        'glsl/main.glsl': FRAGMENT,
        'glsl/undefined.glsl': FRAGMENT,
    })
    assert.equal(mixed.profile, 'legacy')
    assert.equal(mixed.definition, null)
    assert.deepEqual(
        mixed.diagnostics.map(entry => [entry.code, entry.path]),
        [
            ['invalid-value', 'passes.1'],
            ['missing-field', 'passes.2.program'],
        ],
    )
})

test('readFileMap rejects arrays and diagnoses BigInt, Symbol, null-prototype, cyclic, and throwing Map keys without throwing', () => {
    const arrayMap = readFileMap(['a'])
    assert.equal(arrayMap.files, null)
    assert.deepEqual(arrayMap.diagnostics.map(entry => entry.code), ['not-a-file-map'])

    const arrayPkg = loadPortablePackage(['a'])
    refused(arrayPkg, 'not-a-file-map')

    const cyclic = {}
    cyclic.self = cyclic
    const throwingKey = {
        toString() { throw new Error('toString boom') },
        toJSON() { throw new Error('toJSON boom') },
    }
    const badKeys = [
        1n,
        Symbol('bad-path'),
        Object.create(null),
        cyclic,
        throwingKey,
    ]
    for (const key of badKeys) {
        const res = readFileMap(new Map([[key, 'x']]))
        assert.equal(res.files, null)
        assert.equal(res.diagnostics.length, 1)
        assert.equal(res.diagnostics[0].code, 'invalid-path')
        assert.equal(typeof res.diagnostics[0].path, 'string')
        assert.equal(typeof res.diagnostics[0].message, 'string')
    }
})

test('loadPortablePackage, packageProgram, errorText, and readPackage handle Symbol, BigInt, cyclic, null, and null-prototype inputs', async () => {
    const { packageProgram, errorText: realmErrorText } = await import('../../demo/shaders/lib/portable-realm.js')
    const hostMod = await import('../../demo/shaders/lib/portable-host.js')
    const hostErrorText = hostMod.errorText

    const np = Object.create(null)
    const cyclic = {}
    cyclic.self = cyclic
    const toxic = {
        toString() { throw new Error('toxic toString') },
        get [Symbol.toStringTag]() { throw new Error('toxic tag') },
    }

    // loadPortablePackage backend option validation
    for (const badBackend of [np, Symbol('wgsl'), 123, 'vulkan', 'toString']) {
        const res = loadPortablePackage({}, { backend: badBackend })
        refused(res, 'unsupported-backend')
    }

    // packageProgram null / non-object definition and bad func guards
    for (const badDef of [null, undefined, 42, 'def', {}, { func: np }, { func: Symbol('f') }]) {
        assert.throws(
            () => packageProgram(badDef, true),
            err => err instanceof TypeError && /definition/i.test(err.message) && !err.message.includes('Cannot read properties'),
        )
    }

    // errorText in both portable-realm.js and portable-host.js
    assert.equal(typeof hostErrorText, 'function', 'portable-host.js must export errorText')
    for (const fn of [realmErrorText, hostErrorText]) {
        assert.equal(fn(new Error('plain')), 'plain')
        assert.equal(fn({ diagnostics: [{ message: 'a' }, { code: 'b' }] }), 'a; {"code":"b"}')
        for (const bad of [
            np,
            Symbol('err'),
            toxic,
            { message: np },
            { message: Symbol('m') },
            { diagnostics: [null] },
            { diagnostics: [undefined] },
            { diagnostics: [{ a: 1n }] },
            { diagnostics: [cyclic] },
            { diagnostics: [np, Symbol('d'), toxic] },
            { diagnostics: [{ message: np }] },
        ]) {
            const text = fn(bad)
            assert.equal(typeof text, 'string')
            assert.ok(text.length > 0)
        }
    }

    // readPackage preserves stamps when fetchImpl rejects with null-prototype, Symbol, or toxic values
    for (const reason of [np, Symbol('net-fail'), toxic]) {
        const pkgUrl = new URL('http://example.com/pkg/')
        let caught = null
        try {
            await readPackage(pkgUrl, () => Promise.reject(reason))
        } catch (err) {
            caught = err
        }
        assert.ok(caught instanceof Error, 'readPackage must reject with an Error instance')
        assert.ok(caught.stamps instanceof Map, 'readPackage rejection must preserve stamps Map')
        assert.equal(caught.stamps.has('http://example.com/pkg/definition.json'), true)
    }
})

test('portable includes reject empty-stem dotfiles, handle escaped quotes in strings, and guard null inputs (GAP-307)', async () => {
    const {
        scanIncludeDirectives,
        validateDeclaredIncludes,
        resolveStageIncludes,
        resolvePackageIncludes,
        computeStageIncludeDigest,
    } = await import('../src/portable/includes.js')

    for (const badPath of ['shared/.glsl', 'shared/sub/.glsl', 'shared/.wgsl', 'shared/a/b/.wgsl']) {
        const lang = badPath.endsWith('.wgsl') ? 'wgsl' : 'glsl'
        const scanned = scanIncludeDirectives(`#include "${badPath}"\n`, lang, `frag.${lang}`)
        assert.deepEqual(scanned.directives, [], `dotfile ${badPath} must not emit a directive`)
        assert.ok(
            scanned.diagnostics.some(d => d.code === 'invalid-include-path'),
            `dotfile ${badPath} must emit invalid-include-path: ${JSON.stringify(scanned.diagnostics)}`
        )
    }

    const escapedSrc = 'const s = "hello \\" /*";\n#include "shared/a.glsl"\n'
    const escapedRes = scanIncludeDirectives(escapedSrc, 'glsl', 'frag.glsl')
    assert.deepEqual(escapedRes.diagnostics, [])
    assert.deepEqual(escapedRes.directives, [{ lineNumber: 2, target: 'shared/a.glsl', eol: '\n' }])

    // Escaped backslash immediately before closing quote still allows following block comment
    const backslashClose = 'const s = "hello\\\\"; /*\n#include "shared/a.glsl"\n*/\n'
    const backslashRes = scanIncludeDirectives(backslashClose, 'glsl', 'frag.glsl')
    assert.deepEqual(backslashRes.directives, [])

    assert.deepEqual(scanIncludeDirectives(null, 'glsl', 'a.glsl'), { lines: [], directives: [], diagnostics: [] })
    assert.deepEqual(validateDeclaredIncludes(123, null), [])
    const stageNull = resolveStageIncludes(null)
    assert.equal(stageNull.expanded, '')
    assert.deepEqual(stageNull.diagnostics, [])
    const pkgNull = resolvePackageIncludes(null)
    assert.deepEqual(pkgNull.diagnostics, [])
    const pkgNonStringKey = resolvePackageIncludes({ fileMap: new Map([[null, 'x'], [Symbol('k'), 'y']]) })
    assert.deepEqual(pkgNonStringKey.diagnostics, [])
    const digestNull = computeStageIncludeDigest(null)
    assert.match(digestNull, /^[0-9a-f]{64}$/)
})

test('GAP-635: packageFiles rejects non-string paths and non-Uint8Array byte payloads with TypeError', () => {
    assert.throws(
        () => packageFiles({ files: new Map([['a.txt', Symbol('x')]]) }),
        (err) => err instanceof TypeError && /Uint8Array/.test(err.message)
    )
    assert.throws(
        () => packageFiles({ files: new Map([['a.txt', 1e9]]) }),
        (err) => err instanceof TypeError && /Uint8Array/.test(err.message)
    )
    assert.throws(
        () => packageFiles({ files: new Map([[123, new Uint8Array([1])]]) }),
        (err) => err instanceof TypeError && /string paths/.test(err.message)
    )
})

test('file maps reject detached bytes in both copy modes while accepting empty files', () => {
    const path = 'assets/a.bin'
    const bytes = new Uint8Array(1)
    structuredClone(bytes.buffer, { transfer: [bytes.buffer] })
    const files = { [path]: bytes }
    for (const copy of [true, false]) {
        const invalid = readFileMap(files, { copy })
        assert.equal(invalid.files, null)
        assert.deepEqual(invalid.diagnostics.map(d => [d.code, d.path]), [['invalid-file', path]])
        assert.equal(readFileMap({ [path]: new Uint8Array() }, { copy }).files.get(path).length, 0)
    }
    assert.equal(loadPortablePackage(files).diagnostics[0].code, 'invalid-file')
})

test('readFileMap keeps the actual byte window when a subclass changes the reported length', () => {
    class Bytes extends Uint8Array {
        get length() { return 0 }
        get byteOffset() { return 0 }
        get byteLength() { return 0 }
    }
    const source = new Uint8Array([10, 20, 30, 40])
    const bytes = new Bytes(source.buffer, 1, 2)
    const loaded = readFileMap({ 'data.bin': bytes }, { copy: false }).files.get('data.bin')
    assert.equal(loaded.length, 2)
    assert.equal(loaded.byteLength, 2)
    assert.equal(loaded.byteOffset, 1)
    assert.equal(loaded.buffer, source.buffer)
    assert.deepEqual([...loaded], [20, 30])
})

test('archive entries keep the same offsets for sorting and comparison', () => {
    let reads = 0
    const left = { name: 'a', localOffset: 0, start: 20, compressedSize: 10 }
    const right = { name: 'b', get localOffset() { return ++reads === 1 ? 30 : 0 }, start: 50, compressedSize: 1 }
    assert.equal(overlappingZipEntry([right, left]), null)
    assert.equal(reads, 1)
    assert.throws(() => overlappingZipEntry({ length: 0 }), TypeError)
})

test('archive comparison visits only the original own slots of a record array', () => {
    const records = [{ name: 'a', localOffset: 0, start: 20, compressedSize: 10 }]
    Object.defineProperty(records, 1, {
        get() {
            records.push({ name: 'late', localOffset: 1, start: 21, compressedSize: 2 })
            return { name: 'b', localOffset: 30, start: 50, compressedSize: 1 }
        },
    })
    assert.equal(overlappingZipEntry(records), null)
})

test('archive comparison rejects holes before reading inherited records or offsets', () => {
    const records = [{ name: 'a', localOffset: 0, start: 20, compressedSize: 10 }]
    records.length = 2
    const prototype = Object.create(Array.prototype)
    Object.defineProperty(prototype, 1, { get: () => assert.fail('inherited entry') })
    Object.setPrototypeOf(records, prototype)
    assert.throws(() => overlappingZipEntry(records), TypeError)
    const inherited = Object.create({ get localOffset() { assert.fail('inherited offset') } })
    assert.throws(() => overlappingZipEntry([inherited, { name: 'b', localOffset: 30, start: 50, compressedSize: 1 }]), TypeError)
})

test('GAP-793: readFileMap requires own copy option property', () => {
    const bytes = new Uint8Array([1, 2, 3])
    const inherited = readFileMap({ 'a.txt': bytes }, Object.create({ copy: false }))
    assert.notEqual(inherited.files.get('a.txt'), bytes)
    const ownUndef = readFileMap({ 'a.txt': bytes }, { copy: undefined })
    assert.notEqual(ownUndef.files.get('a.txt'), bytes)
    const ownFalse = readFileMap({ 'a.txt': bytes }, { copy: false })
    assert.equal(ownFalse.files.get('a.txt'), bytes)
})
