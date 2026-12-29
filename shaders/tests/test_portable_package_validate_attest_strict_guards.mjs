import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { compareEngineVersion, packWorkspace } from '../src/portable/workspace.js'
import { fileMapFromZip } from '../src/portable/package.js'
import * as packagePortableMod from '../../scripts/package-portable.mjs'
const {
    collectionPackage,
    packageEntries,
    packagePortable,
    parsePackagePortableArgs,
    readWorkspaceFromFileMap,
    zipEntries,
} = packagePortableMod
import {
    DEFAULT_PACKAGE,
    parseValidatePortableArgs,
    readPackageDirectory,
    validatePortable,
} from '../../scripts/validate-portable.mjs'
import { programCameraProvider } from '../src/portable/providers/program-camera.js'
import { generateWrapper, instantiateCatalogDefinition } from '../../scripts/lib/portable-catalog.mjs'
import { attestPortableCatalog } from '../../scripts/attest-portable-catalog.mjs'

test('workspace engine comparisons keep arbitrarily long numeric identifiers ordered', () => {
    const digits = '9'.repeat(320)
    for (const prefix of ['2.0.', '2.0.0-pre.']) {
        const earlier = prefix + digits
        const later = prefix + '1' + digits
        assert.equal(compareEngineVersion(earlier, later).ok, false)
        assert.equal(compareEngineVersion(later, earlier).ok, true)
    }
    assert.equal(compareEngineVersion(digits + '.0.0', '1' + digits + '.0.0').ok, false)
})

test('workspace files reject device names and paths that collide on disk', () => {
    const file = { encoding: 'utf8', data: 'text' }
    const pack = assets => packWorkspace({
        format: 'noisefactor-workspace', version: 2, id: 'paths', revision: 0, engine: { noisemaker: '2.0.0' },
        effects: [], assets, composition: { dsl: 'search synth\nnoise().write(o0)\nrender(o0)', effectIds: [] }
    })
    assert.doesNotThrow(() => pack({ 'safe/auxiliary.txt': file }))
    for (const path of ['con', 'dir/NUL.txt', 'aux./a', 'a<bc>', 'final.', 'nested /file', 'lpt3.log']) {
        assert.throws(() => pack({ [path]: file }), /unsafe path/, path)
    }
    assert.throws(() => pack({ 'dir/Name': file, 'dir/name': file }), /duplicate path/i)
})

test('package-portable.mjs explicitly rejects NUL bytes in dir and output paths', () => {
    assert.throws(() => collectionPackage('/tmp/dir\0bad', '/tmp/out'), /without NUL bytes/i)
    assert.throws(() => collectionPackage('/tmp/dir', '/tmp/out\0bad'), /without NUL bytes/i)
    assert.throws(() => packageEntries('/tmp/dir\0bad'), /without NUL bytes/i)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-coll-dir-guards-'))
    const filePath = path.join(tmp, 'regular-file')
    const missingDir = path.join(tmp, 'missing-dir')
    const validDir = path.join(tmp, 'valid-dir')
    try {
        fs.writeFileSync(filePath, 'not a dir\n')
        fs.mkdirSync(validDir, { recursive: true })
        assert.throws(() => collectionPackage(filePath, path.join(tmp, 'out')), /Effect directory not found/)
        assert.throws(() => collectionPackage(missingDir, path.join(tmp, 'out')), /Effect directory not found/)
        assert.throws(() => collectionPackage(validDir, filePath), /Collection output path must be a directory/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('package-portable.mjs guards sparse arrays, NUL paths, and non-canonical ZIP entry names', () => {
    assert.throws(() => packagePortable('/tmp/dir\0bad', '/tmp/out.zip'), /without NUL bytes/i)
    assert.throws(() => packagePortable('/tmp/dir', '/tmp/out\0bad.zip'), /without NUL bytes/i)
    assert.throws(() => parsePackagePortableArgs(['/tmp/dir\0bad']), /NUL/i)
    assert.throws(() => parsePackagePortableArgs(['/tmp/dir', '/tmp/out\0bad.zip']), /NUL/i)

    const sparseArgv = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: '/tmp/inherited-dir', configurable: true, writable: true })
    try {
        assert.throws(() => parsePackagePortableArgs(sparseArgv), TypeError)
    } finally {
        delete Array.prototype[0]
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-portable-strict-'))
    try {
        const sample = path.join(tmp, 'sample.txt')
        fs.writeFileSync(sample, 'hello')

        assert.throws(() => zipEntries([['sample.txt', `${sample}\0bad`]]), /NUL/i)
        assert.throws(() => zipEntries([['./sample.txt', sample]]), /Unsafe ZIP entry/i)
        assert.throws(() => zipEntries([['dir//sample.txt', sample]]), /Unsafe ZIP entry/i)
        assert.throws(() => zipEntries([['dir/', sample]]), /Unsafe ZIP entry/i)

        const sparseEntries = new Array(1)
        Object.defineProperty(Array.prototype, 0, { value: ['sample.txt', sample], configurable: true, writable: true })
        try {
            assert.throws(() => zipEntries(sparseEntries), TypeError)
        } finally {
            delete Array.prototype[0]
        }

        const sparseTuple = new Array(2)
        Object.defineProperty(Array.prototype, 0, { value: 'sample.txt', configurable: true, writable: true })
        Object.defineProperty(Array.prototype, 1, { value: sample, configurable: true, writable: true })
        try {
            assert.throws(() => zipEntries([sparseTuple]), TypeError)
        } finally {
            delete Array.prototype[0]
            delete Array.prototype[1]
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('validate-portable.mjs explicitly rejects NUL bytes in directory and CLI package paths', () => {
    assert.throws(() => readPackageDirectory('/tmp/pkg\0bad'), /without NUL bytes/i)
    assert.throws(() => parseValidatePortableArgs(['/tmp/pkg\0.zip']), /NUL/i)
})

test('validate-portable.mjs guards sparse argv, NUL locations, and unformattable backend options', async () => {
    const sparseArgv = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: '/tmp/inherited.zip', configurable: true, writable: true })
    try {
        assert.throws(() => parseValidatePortableArgs(sparseArgv), TypeError)
    } finally {
        delete Array.prototype[0]
    }

    const sparseBackend = ['--backend', undefined]
    delete sparseBackend[1]
    Object.defineProperty(Array.prototype, 1, { value: 'webgl2', configurable: true, writable: true })
    try {
        assert.throws(() => parseValidatePortableArgs(sparseBackend), TypeError)
    } finally {
        delete Array.prototype[1]
    }

    assert.throws(() => parseValidatePortableArgs(['--backend', 123]), TypeError)

    const nulResult = await validatePortable('/tmp/pkg\0bad')
    assert.equal(nulResult.length, 1)
    assert.equal(nulResult[0].code, 'missing-package')
    assert.equal(nulResult[0].message, 'invalid package location')

    const nullProtoBackend = Object.create(null)
    await assert.rejects(
        () => validatePortable(DEFAULT_PACKAGE, { backend: nullProtoBackend }),
        /--backend must be webgl2 or webgpu/,
    )
    const throwingBackend = { toString() { throw new Error('boom') } }
    await assert.rejects(
        () => validatePortable(DEFAULT_PACKAGE, { backend: throwingBackend }),
        /--backend must be webgl2 or webgpu/,
    )
})

test('generated catalog classes require valid module bindings', () => {
    const shape = { definition: { func: 'probe' }, exportKind: 'class' }
    for (const className of ['class', 'default', 'await', 'yield', 'let', 'arguments', 'implements', 'Effect']) {
        assert.throws(() => generateWrapper({ ...shape, className }), /class name/)
    }
    assert.match(generateWrapper({ ...shape, className: 'Class' }), /class Class extends Effect/)
})

test('generated catalog classes cannot shadow bindings used by their camera capability', () => {
    const { id, version } = programCameraProvider
    const shape = { definition: { func: 'probe', capabilities: [{ id, version }] }, exportKind: 'class' }
    for (const className of ['capabilities', 'composeCatalogCapabilities', 'defaultCapabilityRegistry', 'programCameraProvider']) {
        const conflict = { ...shape, className }
        assert.throws(() => generateWrapper(conflict), /invalid class name/)
        assert.throws(() => instantiateCatalogDefinition(conflict), /invalid class name/)
        assert.doesNotThrow(() => generateWrapper({ ...conflict, definition: { func: 'probe' } }))
    }
    assert.match(generateWrapper({ ...shape, className: 'wormOverlayProvider' }), /class wormOverlayProvider extends Effect/)
})

test('attest-portable-catalog.mjs explicitly rejects NUL bytes in repoRoot', () => {
    assert.throws(() => attestPortableCatalog('/tmp/repo\0bad'), /without NUL bytes/i)
})

test('packagePortable excludes its own previous archive and keeps other ZIP assets', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-portable-repeat-'))
    try {
        const dir = path.join(tmp, 'effect')
        fs.cpSync(DEFAULT_PACKAGE, dir, { recursive: true })
        const assets = path.join(dir, 'assets')
        fs.mkdirSync(assets, { recursive: true })
        const output = path.join(assets, 'effect.zip')
        const asset = path.join(dir, 'effect.zip')
        fs.writeFileSync(asset, zipEntries([['source.json', path.join(dir, 'definition.json')]]))
        const expected = zipEntries(packageEntries(dir))
        packagePortable(dir, output)
        assert.ok(fs.readFileSync(output).equals(expected))
        packagePortable(dir, path.relative(process.cwd(), output))
        assert.ok(fs.readFileSync(output).equals(expected))
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

async function unpackFixture(t) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-validation-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const workspace = JSON.parse(fs.readFileSync(new URL('../portable/fixtures/two-effect-workspace.json', import.meta.url)))
    workspace.composition = { dsl: 'search synth\nnoise().write(o0)\nrender(o0)', effectIds: [] }
    const { files } = await fileMapFromZip(packWorkspace(workspace))
    for (const [name, bytes] of files) {
        const dest = path.join(tmp, name)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, bytes)
    }
    return tmp
}

test('workspace validation loads instance exports from the local catalog', async t => {
    const dir = await unpackFixture(t)
    assert.deepEqual(await validatePortable(dir), [])
})

test('workspace directory validation ignores archive metadata', async t => {
    const dir = await unpackFixture(t)
    const keys = [...readPackageDirectory(dir).keys()]
    fs.mkdirSync(path.join(dir, '__MACOSX'))
    fs.writeFileSync(path.join(dir, '__MACOSX', 'junk'), '')
    fs.writeFileSync(path.join(dir, 'effects', '.DS_Store'), '')
    assert.deepEqual([...readPackageDirectory(dir).keys()], keys)
})

test('workspace packaging excludes only the previous output from its own input', async t => {
    const dir = await unpackFixture(t)
    const out = path.join(dir, 'effect.zip')
    packagePortable(dir, out)
    const first = fs.readFileSync(out)
    packagePortable(dir, out)
    assert.deepEqual(fs.readFileSync(out), first)
    fs.writeFileSync(path.join(dir, 'unrelated.zip'), '')
    assert.throws(() => packagePortable(dir, out), /Unexpected file/)
})

test('collection export rewrites its search and all complete calls without changing siblings', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-portable-tiles-'))
    try {
        const dir = path.join(tmp, 'effect')
        const name = ['definition', 'json'].join('.')
        fs.mkdirSync(path.join(dir, 'shared'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'shared', 'grid.glsl'), 'float gridSize;')
        fs.writeFileSync(path.join(dir, 'shared', 'unused.glsl'), '')
        for (const language of ['glsl', 'wgsl']) fs.mkdirSync(path.join(dir, language), { recursive: true })
        fs.writeFileSync(path.join(dir, name), JSON.stringify({
            namespace: 'tiles',
            func: 'grid',
            passes: { render: { program: 'tileGrid' } },
            includes: ['shared/grid.glsl'],
            defaultProgram: '// tiles grid()\nsearch synth, tiles\nsubgrid().grid(label: "grid()").grid().write(o0)',
        }))
        const folder = collectionPackage(dir, path.join(tmp, 'out'))
        assert.equal(fs.readFileSync(path.join(folder, 'shared', 'grid.glsl'), 'utf8'), 'float gridSize;')
        assert.equal(fs.existsSync(path.join(folder, 'shared', 'unused.glsl')), false)
        const result = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'))
        assert.equal(result.defaultProgram, '// tiles grid()\nsearch synth, user\nsubgrid().tileGrid(label: "grid()").tileGrid().write(o0)')
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('collectionPackage exports the passes declared by a scenery effect and checks both languages', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-portable-scenery-'))
    try {
        const dir = path.join(tmp, 'effect')
        const out = path.join(tmp, 'out')
        fs.cpSync(path.join(DEFAULT_PACKAGE, '..', 'trail-sim'), dir, { recursive: true })
        const name = ['definition', 'json'].join('.')
        const def = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
        const shared = path.join(dir, 'shared')
        fs.mkdirSync(shared)
        def.includes = ['shared/hash.glsl', 'shared/hash.wgsl']
        for (const file of def.includes) {
            const src = fileURLToPath(new URL('../' + file, import.meta.url))
            fs.copyFileSync(src, path.join(dir, file))
            const lang = path.extname(file).slice(1)
            const shader = path.join(dir, lang, 'step.' + lang)
            const source = fs.readFileSync(shader, 'utf8')
            const pos = lang === 'glsl' ? source.indexOf('uniform') : 0
            fs.writeFileSync(shader, source.slice(0, pos) + '#include "' + file + '"\n' + source.slice(pos))
        }
        const original = def.defaultProgram
        def.namespace = 'scenery'
        def.defaultProgram = original.replace('search user', 'search scenery')
        fs.writeFileSync(path.join(dir, name), JSON.stringify(def))
        const folder = collectionPackage(dir, out)
        const portable = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'))
        assert.equal(portable.namespace, 'user')
        assert.equal(portable.func, def.func)
        assert.deepEqual(portable.passes, def.passes)
        assert.equal(portable.defaultProgram, original)
        for (const file of def.includes) {
            assert.deepEqual(fs.readFileSync(path.join(folder, file)), fs.readFileSync(path.join(dir, file)))
        }
        const hash = path.join(shared, 'hash.glsl')
        fs.unlinkSync(hash)
        const missing = path.join(tmp, 'missing')
        assert.throws(() => collectionPackage(dir, missing), /hash\.glsl/)
        assert.equal(fs.existsSync(missing), false)
        fs.copyFileSync(path.join(folder, 'shared', 'hash.glsl'), hash)
        fs.unlinkSync(path.join(dir, 'wgsl', 'copy.wgsl'))
        const bad = path.join(tmp, 'bad')
        assert.throws(() => collectionPackage(dir, bad), /Invalid scenery.*copy/)
        assert.equal(fs.existsSync(bad), false)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('package-portable.mjs guards blank/NUL defaultProgram, file-backed collection target, missing ZIP entry files, and missing output parent dirs', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-portable-preflight-'))
    const defJsonName = ['definition', 'json'].join('.')
    try {
        const makeCollectionEffect = (name, defaultProgram) => {
            const dir = path.join(tmp, name)
            fs.mkdirSync(path.join(dir, 'glsl'), { recursive: true })
            fs.mkdirSync(path.join(dir, 'wgsl'), { recursive: true })
            fs.writeFileSync(path.join(dir, 'glsl', 'synthDemo.glsl'), 'void main() {}\n')
            fs.writeFileSync(path.join(dir, 'wgsl', 'synthDemo.wgsl'), '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n')
            fs.writeFileSync(path.join(dir, defJsonName), JSON.stringify({
                namespace: 'abstract',
                func: 'demo',
                passes: { scene: { program: 'synthDemo' } },
                defaultProgram,
            }))
            return dir
        }

        const blankProgDir = makeCollectionEffect('blank-prog', '   ')
        const nulProgDir = makeCollectionEffect('nul-prog', 'search abstract\0\ndemo().write(o0)')
        const validProgDir = makeCollectionEffect('valid-prog', 'search abstract\ndemo().write(o0)\nrender(o0)')
        const outDir = path.join(tmp, 'out')
        fs.mkdirSync(outDir, { recursive: true })

        assert.throws(
            () => collectionPackage(blankProgDir, outDir),
            /Catalog definition is missing a valid defaultProgram/,
        )
        assert.throws(
            () => collectionPackage(nulProgDir, outDir),
            /Catalog definition is missing a valid defaultProgram/,
        )

        const targetFile = path.join(outDir, 'demo')
        fs.writeFileSync(targetFile, 'blocking file\n')
        assert.throws(
            () => collectionPackage(validProgDir, outDir),
            /Collection target path must be a directory/,
        )

        const missingFile = path.join(tmp, 'does-not-exist.txt')
        assert.throws(
            () => zipEntries([['sample.txt', missingFile]]),
            /ZIP entry file must be a regular file/,
        )

        const missingParentZip = path.join(tmp, 'no-such-parent', 'out.zip')
        assert.throws(
            () => packagePortable(validProgDir, missingParentZip),
            /Output parent directory not found/,
        )
        const fileParentZip = path.join(targetFile, 'out.zip')
        assert.throws(
            () => packagePortable(validProgDir, fileParentZip),
            /Output parent directory not found/,
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('package-portable.mjs guards readWorkspaceFromFileMap bytes, own-properties, __proto__ keys, trailing CLI entries, and isDirectEntry argv1', () => {
    const encoder = new TextEncoder()
    const validManifestJson = JSON.stringify({
        format: 'noisefactor-workspace',
        version: 2,
        id: 'ws',
        revision: 0,
        effects: [],
        assets: {},
        composition: { dsl: '', effectIds: [] },
    })

    // manifestBytes must be an attached Uint8Array
    assert.throws(
        () => readWorkspaceFromFileMap(new Map([['workspace.json', encoder.encode(validManifestJson).buffer]])),
        TypeError,
    )
    assert.throws(
        () => readWorkspaceFromFileMap(new Map([['workspace.json', undefined]])),
        TypeError,
    )
    const detachedManifestBuf = new ArrayBuffer(8)
    const detachedManifestView = new Uint8Array(detachedManifestBuf)
    structuredClone(detachedManifestBuf, { transfer: [detachedManifestBuf] })
    assert.throws(
        () => readWorkspaceFromFileMap(new Map([['workspace.json', detachedManifestView]])),
        TypeError,
    )

    // Referenced workspace file bytes must be attached Uint8Arrays
    const utf8Manifest = encoder.encode(JSON.stringify({
        version: 2,
        effects: [{ id: 'tint', files: { 'a.glsl': { encoding: 'utf8' } } }],
        assets: {},
    }))
    assert.throws(
        () => readWorkspaceFromFileMap(new Map([
            ['workspace.json', utf8Manifest],
            ['effects/tint/a.glsl', undefined],
        ])),
        TypeError,
    )
    assert.throws(
        () => readWorkspaceFromFileMap(new Map([
            ['workspace.json', utf8Manifest],
            ['effects/tint/a.glsl', encoder.encode('void main() {}').buffer],
        ])),
        TypeError,
    )

    const binaryManifest = encoder.encode(JSON.stringify({
        version: 2,
        effects: [],
        assets: { 'blob.bin': { encoding: 'binary' } },
    }))
    const detachedAssetBuf = new ArrayBuffer(4)
    const detachedAssetView = new Uint8Array(detachedAssetBuf)
    structuredClone(detachedAssetBuf, { transfer: [detachedAssetBuf] })
    assert.throws(
        () => readWorkspaceFromFileMap(new Map([
            ['workspace.json', binaryManifest],
            ['assets/blob.bin', detachedAssetView],
        ])),
        TypeError,
    )

    // Own-property reads ignore Object.prototype pollution on manifest and effect fields
    const protoBackup = {}
    const pollutions = {
        version: 2,
        effects: [],
        assets: {},
        id: 'polluted',
        files: {},
        engine: { noisemaker: '9.9.9' },
    }
    for (const [key, value] of Object.entries(pollutions)) {
        protoBackup[key] = Object.getOwnPropertyDescriptor(Object.prototype, key)
        Object.defineProperty(Object.prototype, key, { value, configurable: true, writable: true })
    }
    try {
        assert.throws(
            () => readWorkspaceFromFileMap(new Map([['workspace.json', encoder.encode('{}')]])),
            /version 1 or 2/,
        )
        assert.throws(
            () => readWorkspaceFromFileMap(new Map([
                ['workspace.json', encoder.encode(JSON.stringify({ version: 1, effects: [{}], assets: {} }))],
            ])),
            /effect entry must have string id and files object/,
        )
        const cleanWs = readWorkspaceFromFileMap(new Map([
            ['workspace.json', encoder.encode(JSON.stringify({ version: 2, effects: [], assets: {} }))],
        ]))
        assert.equal(cleanWs.engine, undefined)
    } finally {
        for (const [key, desc] of Object.entries(protoBackup)) {
            if (desc) Object.defineProperty(Object.prototype, key, desc)
            else delete Object.prototype[key]
        }
    }

    // __proto__ keys in effect.files and manifest.assets are stored as own data properties
    const protoKeyManifest = encoder.encode(
        '{"version":2,"effects":[{"id":"fx","files":{"__proto__":{"encoding":"utf8"}}}],"assets":{"__proto__":{"encoding":"utf8"}}}',
    )
    const protoKeyWs = readWorkspaceFromFileMap(new Map([
        ['workspace.json', protoKeyManifest],
        ['effects/fx/__proto__', encoder.encode('fx-data')],
        ['assets/__proto__', encoder.encode('asset-data')],
    ]))
    assert.equal(Object.getPrototypeOf(protoKeyWs.effects[0].files), Object.prototype)
    assert.equal(Object.hasOwn(protoKeyWs.effects[0].files, '__proto__'), true)
    assert.equal(Object.getOwnPropertyDescriptor(protoKeyWs.effects[0].files, '__proto__').value.data, 'fx-data')
    assert.equal(Object.getPrototypeOf(protoKeyWs.assets), Object.prototype)
    assert.equal(Object.hasOwn(protoKeyWs.assets, '__proto__'), true)
    assert.equal(Object.getOwnPropertyDescriptor(protoKeyWs.assets, '__proto__').value.data, 'asset-data')

    // Upfront dense-string validation in parsePackagePortableArgs catches trailing non-strings and holes
    assert.throws(() => parsePackagePortableArgs(['--unknown', 123]), TypeError)
    assert.throws(() => parsePackagePortableArgs(['   ', 123]), TypeError)
    assert.throws(() => parsePackagePortableArgs(['bad\0path', 123]), TypeError)
    const trailingHole = ['--unknown', undefined]
    delete trailingHole[1]
    Object.defineProperty(Array.prototype, 1, { value: 'out.zip', configurable: true, writable: true })
    try {
        assert.throws(() => parsePackagePortableArgs(trailingHole), TypeError)
    } finally {
        delete Array.prototype[1]
    }

    // Exported isDirectEntry handles non-string argv1 cleanly
    assert.equal(typeof packagePortableMod.isDirectEntry, 'function')
    const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/package-portable.mjs')
    assert.equal(packagePortableMod.isDirectEntry(scriptPath), true)
    assert.equal(packagePortableMod.isDirectEntry(''), false)
    assert.equal(packagePortableMod.isDirectEntry(null), false)
    assert.equal(packagePortableMod.isDirectEntry(123), false)
    assert.equal(packagePortableMod.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(packagePortableMod.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(packagePortableMod.isDirectEntry(path.join(path.dirname(scriptPath), 'does-not-exist.mjs')), false)
})
