import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizePortableDefinition } from '../src/portable/definition.js'
import {
    loadPortablePackage,
    overlappingZipEntry,
    packageFiles,
    readFileMap,
} from '../src/portable/package.js'
import {
    effectFileMap,
    packWorkspace,
    parseWorkspace,
    readPortable,
    unpackWorkspace,
} from '../src/portable/workspace.js'

function withPoisonedCollectionProtos(fn) {
    const targets = [
        { proto: Map.prototype, key: Symbol.iterator, label: 'Map[Symbol.iterator]' },
        { proto: Map.prototype, key: 'get', label: 'Map.get' },
        { proto: Map.prototype, key: 'set', label: 'Map.set' },
        { proto: Map.prototype, key: 'has', label: 'Map.has' },
        { proto: Map.prototype, key: 'delete', label: 'Map.delete' },
        { proto: Map.prototype, key: 'clear', label: 'Map.clear' },
        { proto: Map.prototype, key: 'keys', label: 'Map.keys' },
        { proto: Map.prototype, key: 'values', label: 'Map.values' },
        { proto: Map.prototype, key: 'entries', label: 'Map.entries' },
        { proto: Map.prototype, key: 'size', label: 'Map.size', getter: true },
        { proto: Set.prototype, key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { proto: Set.prototype, key: 'add', label: 'Set.add' },
        { proto: Set.prototype, key: 'has', label: 'Set.has' },
        { proto: Set.prototype, key: 'delete', label: 'Set.delete' },
        { proto: Set.prototype, key: 'values', label: 'Set.values' },
        { proto: Set.prototype, key: 'size', label: 'Set.size', getter: true },
        { proto: WeakMap.prototype, key: 'get', label: 'WeakMap.get' },
        { proto: WeakMap.prototype, key: 'set', label: 'WeakMap.set' },
        { proto: Array.prototype, key: Symbol.iterator, label: 'Array[Symbol.iterator]' },
    ]
    const saved = []
    for (let i = 0; i < targets.length; i++) {
        const entry = targets[i]
        const prev = Object.getOwnPropertyDescriptor(entry.proto, entry.key)
        saved[saved.length] = { proto: entry.proto, key: entry.key, prev }
        if (entry.getter) {
            Object.defineProperty(entry.proto, entry.key, {
                __proto__: null,
                configurable: true,
                get() {
                    throw new Error(`unexpected prototype getter: ${entry.label}`)
                },
            })
        } else {
            Object.defineProperty(entry.proto, entry.key, {
                __proto__: null,
                configurable: true,
                writable: true,
                value() {
                    throw new Error(`unexpected prototype call: ${entry.label}`)
                },
            })
        }
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const item = saved[i]
            if (item.prev) {
                Object.defineProperty(item.proto, item.key, Object.assign(Object.create(null), item.prev))
            } else {
                delete item.proto[item.key]
            }
        }
    }
}

const LEGACY_DEF = {
    name: 'Probe',
    namespace: 'user',
    func: 'probe',
    passes: [
        { name: 'main', program: 'main' },
    ],
}

test('portable/definition.js normalizePortableDefinition survives Map/Set/Array prototype pollution', () => {
    const pkg = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'Probe',
        namespace: 'user',
        func: 'probe',
        shaders: { main: { glsl: 'void main() {}' } },
        globals: {
            gain: { type: 'float', default: 1 },
        },
        textures: {
            scratch: { format: 'rgba8unorm' },
        },
        textures3d: {
            vol: { format: 'rgba8unorm' },
        },
        outputTex3d: 'vol',
        cooperatingGroups: [
            { group: 'grp', role: 'producer', resources: { global_a: 'write' } },
            { group: 'grp', role: 'consumer', resources: { global_a: 'read' } },
        ],
        capabilities: [
            {
                id: 'user/cap',
                version: 1,
                bindings: {
                    parameters: { gainRole: 'gain' },
                    textures: { texRole: 'scratch', missingRole: 'missing_tex' },
                },
            },
            { id: 'user/cap', version: 1 },
        ],
        passes: {
            main: { program: 'main' },
        },
    }

    const res = withPoisonedCollectionProtos(() => normalizePortableDefinition(pkg, { loadedShaders: true }))
    assert.equal(res.profile, 'v2')
    const codes = res.diagnostics.map(d => d.code)
    assert.ok(codes.includes('duplicate-group'))
    assert.ok(codes.includes('duplicate-capability'))
    assert.ok(codes.includes('unknown-binding'))
    assert.ok(codes.includes('unsupported-field'))
    assert.ok(!res.diagnostics.some(d => /unexpected prototype/.test(d.message)))
})

test('portable/package.js readFileMap, loadPortablePackage, packageFiles, and overlappingZipEntry survive Map/Set/Array prototype pollution', () => {
    const files = new Map([
        ['definition.json', JSON.stringify(LEGACY_DEF)],
        ['glsl/main.glsl', 'void main() {}'],
        ['help.md', '# Probe'],
        ['assets/raw.bin', new Uint8Array([1, 2, 3])],
    ])
    const dupFiles = new Map([
        ['help.md', 'a'],
        ['HELP.MD', 'b'],
    ])
    const recordSet = new Set([
        { name: 'a', localOffset: 0, start: 30, compressedSize: 10 },
        { name: 'b', localOffset: 40, start: 70, compressedSize: 5 },
    ])

    const { loaded, exported, dup, overlap } = withPoisonedCollectionProtos(() => {
        const pkg = loadPortablePackage(files, { backend: 'webgl2' })
        const out = packageFiles(pkg)
        const dupRes = readFileMap(dupFiles)
        const ov = overlappingZipEntry(recordSet)
        return { loaded: pkg, exported: out, dup: dupRes, overlap: ov }
    })
    assert.equal(loaded.diagnostics.length, 0)
    assert.equal(loaded.help, '# Probe')
    assert.equal(exported.size, 4)
    assert.equal(dup.diagnostics.length, 1)
    assert.equal(dup.diagnostics[0].code, 'duplicate-path')
    assert.equal(overlap, null)
})

test('portable/workspace.js parseWorkspace, effectFileMap, packWorkspace, unpackWorkspace, and readPortable survive Map/Set/Array prototype pollution', async () => {
    const v1Workspace = {
        format: 'noisefactor-workspace',
        version: 1,
        id: 'ws-probe',
        revision: 1,
        effects: [
            {
                id: 'probe-fx',
                files: {
                    'definition.json': { encoding: 'utf8', data: JSON.stringify(LEGACY_DEF) },
                    'glsl/main.glsl': { encoding: 'utf8', data: 'void main() {}' },
                },
            },
        ],
        assets: {},
        composition: {
            dsl: 'search user\nprobe().write(o0)\nrender(o0)',
            effectIds: ['probe-fx'],
        },
    }
    const v1Json = JSON.stringify(v1Workspace)

    const v2MediaWorkspace = {
        format: 'noisefactor-workspace',
        version: 2,
        id: 'ws-media',
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: [],
        assets: {
            'img.png': {
                encoding: 'binary',
                data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            },
        },
        composition: {
            dsl: 'render(o0)',
            effectIds: [],
            media: [{ id: 'bg', asset: 'img.png' }],
        },
    }

    const result = await withPoisonedCollectionProtos(async () => {
        const parsed = parseWorkspace(v1Json)
        const map = effectFileMap(parsed.effects[0])
        const packedV1 = packWorkspace(parsed)
        const unpackedV1 = unpackWorkspace(packedV1)
        const portableV1 = await readPortable(packedV1)

        const packedV2 = packWorkspace(v2MediaWorkspace)
        const unpackedV2 = unpackWorkspace(packedV2)
        const portableV2 = await readPortable(packedV2)
        return { map, unpackedV1, portableV1, unpackedV2, portableV2 }
    })

    assert.equal(result.map.size, 2)
    assert.equal(result.unpackedV1.id, 'ws-probe')
    assert.equal(result.portableV1.kind, 'workspace')
    assert.equal(result.portableV1.workspace.id, 'ws-probe')
    assert.equal(result.unpackedV2.id, 'ws-media')
    assert.equal(result.portableV2.kind, 'workspace')
    assert.equal(result.portableV2.workspace.composition.media[0].id, 'bg')
})
