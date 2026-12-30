import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { foldCase, loadPortablePackage } from '../src/portable/package.js'
import { compareUtf8Bytes, resolvePackageIncludes, sortOwnArray } from '../src/portable/includes.js'
import { normalizePortableDefinition, toPortablePackage } from '../src/portable/definition.js'
import { normalizeCapabilityDescriptors } from '../src/portable/descriptor.js'
import { packWorkspace, unpackWorkspace } from '../src/portable/workspace.js'
import { PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/portable/grammar.js'

const TEST_DIR = fileURLToPath(new URL('.', import.meta.url))

function withDescriptors(target, patches, fn) {
    const keys = Reflect.ownKeys(patches)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        Object.defineProperty(saved, saved.length, {
            __proto__: null,
            value: { key, prev: Object.getOwnPropertyDescriptor(target, key) },
            writable: true,
            enumerable: true,
            configurable: true,
        })
        const patch = patches[key]
        const descriptor = patch && typeof patch === 'object' && ('get' in patch || 'set' in patch || 'value' in patch)
            ? Object.assign(Object.create(null), { configurable: true }, patch)
            : Object.assign(Object.create(null), { configurable: true, writable: true, value: patch })
        Object.defineProperty(target, key, descriptor)
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const { key, prev } = saved[i]
            if (prev) Object.defineProperty(target, key, Object.assign(Object.create(null), prev))
            else delete target[key]
        }
    }
}

function withObjectProtoGet(fn) {
    const prev = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    try {
        Object.defineProperty(Object.prototype, 'get', {
            __proto__: null,
            configurable: true,
            writable: true,
            value() { return undefined },
        })
        return fn()
    } finally {
        if (prev) Object.defineProperty(Object.prototype, 'get', Object.assign(Object.create(null), prev))
        else delete Object.prototype.get
    }
}

const VALID_V2_DEFINITION = {
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    name: 'Probe',
    func: 'probe',
    namespace: 'user',
    globals: {
        gain: { type: 'float', default: 1, min: 0, max: 2, uniform: 'gain' },
    },
    passes: {
        main: {
            program: 'main',
            inputs: { inputTex: 'inputTex' },
            outputs: { fragColor: 'outputTex' },
        },
    },
}

const SAMPLE_GLSL = '#version 300 es\nprecision highp float;\nuniform sampler2D inputTex;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n'

test('package.js foldCase and loadPortablePackage survive String/Map/Set/Array iterator pollution', () => {
    const enc = new TextEncoder()
    const files = new Map([
        ['definition.json', enc.encode(JSON.stringify(VALID_V2_DEFINITION))],
        ['glsl/main.glsl', enc.encode(SAMPLE_GLSL)],
    ])

    const { folded, loaded } = withDescriptors(String.prototype, {
        [Symbol.iterator]() { throw new Error('String iterator poisoned') },
    }, () => withDescriptors(Map.prototype, {
        entries() { throw new Error('Map.prototype.entries poisoned') },
        [Symbol.iterator]() { throw new Error('Map iterator poisoned') },
    }, () => withDescriptors(Set.prototype, {
        [Symbol.iterator]() { throw new Error('Set iterator poisoned') },
    }, () => withDescriptors(Array.prototype, {
        [Symbol.iterator]() { throw new Error('Array iterator poisoned') },
    }, () => ({
        folded: foldCase('ßaB'),
        loaded: loadPortablePackage(files),
    })))))

    assert.equal(folded, 'ßAB')
    assert.equal(loaded.diagnostics.length, 0)
    assert.equal(loaded.definition.func, 'probe')
})

test('includes.js sortOwnArray and resolvePackageIncludes survive TypedArray.sort, String/Set/Map iterator pollution', () => {
    const enc = new TextEncoder()
    const typedProto = Object.getPrototypeOf(Uint32Array.prototype)
    const fileMap = new Map([
        ['shared/a.glsl', enc.encode('#include "shared/b.glsl"\nfloat a() { return 1.0; }\n')],
        ['shared/b.glsl', enc.encode('#include "shared/a.glsl"\nfloat b() { return 2.0; }\n')],
        ['shared/ok.glsl', enc.encode('float ok() { return 0.5; }\n')],
    ])

    const { sorted, okResult, cycleResult } = withDescriptors(typedProto, {
        sort() { throw new Error('TypedArray.prototype.sort poisoned') },
    }, () => withDescriptors(String.prototype, {
        [Symbol.iterator]() { throw new Error('String iterator poisoned') },
    }, () => withDescriptors(Set.prototype, {
        [Symbol.iterator]() { throw new Error('Set iterator poisoned') },
    }, () => withDescriptors(Map.prototype, {
        keys() { throw new Error('Map.prototype.keys poisoned') },
        [Symbol.iterator]() { throw new Error('Map iterator poisoned') },
    }, () => ({
        sorted: sortOwnArray(['z', 'a', 'm'], compareUtf8Bytes),
        okResult: resolvePackageIncludes({
            stageEntries: [{ stagePath: 'glsl/main.glsl', language: 'glsl', source: '#include "shared/ok.glsl"\nvoid main() {}\n' }],
            declaredIncludes: ['shared/ok.glsl'],
            fileMap: new Map([['shared/ok.glsl', fileMap.get('shared/ok.glsl')]]),
        }),
        cycleResult: resolvePackageIncludes({
            stageEntries: [{ stagePath: 'glsl/main.glsl', language: 'glsl', source: '#include "shared/a.glsl"\nvoid main() {}\n' }],
            declaredIncludes: ['shared/a.glsl', 'shared/b.glsl'],
            fileMap,
        }),
    })))))

    assert.deepEqual(sorted, ['a', 'm', 'z'])
    assert.equal(okResult.diagnostics.length, 0)
    assert.deepEqual(okResult.reachableByStagePath.get('glsl/main.glsl'), ['shared/ok.glsl'])
    assert.ok(cycleResult.diagnostics.some(d => d.code === 'include-cycle'))
})

test('definition.js normalizePortableDefinition and toPortablePackage survive Array.from, Object.fromEntries, and Object.prototype.get pollution', () => {
    const savedFrom = Array.from
    const savedFromEntries = Object.fromEntries
    try {
        Array.from = () => { throw new Error('Array.from poisoned') }
        Object.fromEntries = () => { throw new Error('Object.fromEntries poisoned') }

        const { valid, typo, roundTrip } = withDescriptors(Array.prototype, {
            0: { set() { throw new Error('Array slot 0 setter poisoned') } },
        }, () => withObjectProtoGet(() => {
            const norm = normalizePortableDefinition(VALID_V2_DEFINITION)
            const bad = normalizePortableDefinition({ ...VALID_V2_DEFINITION, nam: 'typo' })
            const pkg = toPortablePackage(norm.definition)
            return { valid: norm, typo: bad, roundTrip: pkg }
        }))

        assert.equal(valid.diagnostics.length, 0)
        assert.ok(typo.diagnostics.some(d => d.message.includes('did you mean name?')))
        assert.equal(roundTrip.format, PORTABLE_FORMAT)
        assert.ok(Object.hasOwn(roundTrip.passes, 'main'))
    } finally {
        Array.from = savedFrom
        Object.fromEntries = savedFromEntries
    }
})

test('descriptor.js normalizeCapabilityDescriptors survives Array.prototype.findIndex and Object.prototype.get pollution', () => {
    const desc = {
        id: 'example/probe',
        version: 1,
        description: 'Probe capability',
        options: { count: { type: 'integer', minimum: 1, maximum: 8 } },
        bindings: { parameters: { gain: { types: ['float'] } } },
        dependencies: { parameters: ['gain'] },
    }

    const result = withDescriptors(Array.prototype, {
        findIndex() { throw new Error('Array.prototype.findIndex poisoned') },
    }, () => withObjectProtoGet(() => normalizeCapabilityDescriptors([desc, desc])))

    assert.equal(result.diagnostics.length, 0)
    assert.equal(result.descriptors.length, 1)
    assert.equal(result.descriptors[0].id, 'example/probe')
})

test('workspace.js loads CRC_TABLE without Array.from and pack/unpack survive Map iterator, TypedArray.slice, and Object.prototype.get pollution', () => {
    const script = `
        const origFrom = Array.from
        try {
            Array.from = () => { throw new Error('poisoned Array.from') }
            const mod = await import('../src/portable/workspace.js?fresh')
            console.log(typeof mod.packWorkspace)
        } finally {
            Array.from = origFrom
        }
    `
    const loadResult = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: TEST_DIR,
        encoding: 'utf8',
    })
    assert.equal(loadResult.status, 0, loadResult.stderr)
    assert.equal(loadResult.stdout.trim(), 'function')

    const workspace = {
        format: 'noisefactor-workspace',
        version: 2,
        id: 'ws_probe',
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: [
            {
                id: 'probe',
                files: {
                    'definition.json': { encoding: 'utf8', data: JSON.stringify(VALID_V2_DEFINITION) },
                    'glsl/main.glsl': { encoding: 'utf8', data: SAMPLE_GLSL },
                },
            },
        ],
        assets: {},
        composition: { dsl: 'search user\nprobe().write(o0)', effectIds: ['probe'] },
    }

    const typedProto = Object.getPrototypeOf(Uint8Array.prototype)
    const unpacked = withDescriptors(Map.prototype, {
        [Symbol.iterator]() { throw new Error('Map iterator poisoned') },
        values() { throw new Error('Map.prototype.values poisoned') },
        keys() { throw new Error('Map.prototype.keys poisoned') },
    }, () => withDescriptors(typedProto, {
        slice() { throw new Error('TypedArray.prototype.slice poisoned') },
    }, () => withObjectProtoGet(() => {
        const packed = packWorkspace(workspace)
        return unpackWorkspace(packed)
    })))

    assert.equal(unpacked.id, 'ws_probe')
    assert.equal(unpacked.effects.length, 1)
})
