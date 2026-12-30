import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizePortableDefinition, toPortablePackage } from '../src/portable/definition.js'
import { checkCapabilityDeclarations, sameDescriptor } from '../src/portable/descriptor.js'
import { resolvePackageIncludes, computeStageIncludeDigest } from '../src/portable/includes.js'
import { loadPortablePackage, overlappingZipEntry } from '../src/portable/package.js'

function without(key, run) {
    const old = Object.getOwnPropertyDescriptor(Array.prototype, key)
    const length = Array.prototype.length
    const fail = () => { throw new Error('unexpected array access ' + String(key)) }
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            ...(old ? { value: fail } : { get: fail, set: fail })
        })
        return run()
    } finally {
        if (old) Object.defineProperty(Array.prototype, key, old)
        else delete Array.prototype[key]
        Array.prototype.length = length
    }
}

const definition = {
    format: 'noisemaker-portable-effect', version: 2, name: 'tint', func: 'tint',
    passes: { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } }
}

test('package export keeps the pass name in its key and leaves the declaration untouched', () => {
    const pass = { name: 'main', ...definition.passes.main }
    const declaration = { name: 'tint', func: 'tint', passes: [pass] }
    for (const key of ['includes', Symbol.iterator, '0']) {
        assert.deepEqual(without(key, () => toPortablePackage(declaration)), definition)
    }
    assert.equal(pass.name, 'main')
})

test('portable declarations keep keyed pass order and diagnostics', () => {
    const normalize = () => normalizePortableDefinition(definition)
    const expected = normalize()
    assert.deepEqual(expected.diagnostics, [])
    for (const key of ['includes', 'filter', 'some', Symbol.iterator]) {
        assert.deepEqual(without(key, normalize), expected)
    }
})

test('matching and validation preserve descriptor versions and option order', () => {
    const descriptor = {
        id: 'example/colors', version: 1, methods: ['sampleColor'],
        options: { color: { type: 'string', enum: ['red', 'blue'] } }
    }
    const capabilities = [
        { id: descriptor.id, version: 1, options: { color: 'green' } },
        { id: descriptor.id, version: 3 }
    ]
    const descriptors = [{ ...descriptor, version: 2 }, descriptor]
    const check = () => checkCapabilityDeclarations({ capabilities }, descriptors)
    const expected = check()
    assert.deepEqual(expected.diagnostics.map(d => d.code), ['invalid-option', 'unsupported-capability-version'])
    assert.match(expected.diagnostics[1].message, /version 2, 1, not 3/)
    for (const key of ['filter', 'some', 'map', 'find', 'join', 'includes', Symbol.iterator, '1']) {
        assert.deepEqual(without(key, check), expected)
    }
})

test('descriptor equality canonicalizes unsorted fields without inherited sort', () => {
    const a = { b: ['x', 'y'], a: 'z' }
    assert.equal(without('sort', () => sameDescriptor(a, { a: 'z', b: ['x', 'y'] })), true)
})

test('include resolution and stage digests ignore overridden array methods', () => {
    const stagePath = 'glsl/main.glsl'
    const source = '#include "shared/z.glsl"\nvoid main() {}'
    const stageEntries = [{ language: 'glsl', stagePath, source }]
    const declaredIncludes = ['shared/a.glsl', 'shared/z.glsl']
    const fileMap = new Map([
        ['shared/z.glsl', '#include "shared/a.glsl"\nfloat z;'],
        ['shared/a.glsl', 'float a;']
    ])
    const resolve = () => resolvePackageIncludes({ stageEntries, declaredIncludes, fileMap })
    const digest = () => computeStageIncludeDigest({
        stagePath, sourceBytes: source, reachableIncludes: ['shared/z.glsl', 'shared/a.glsl'], fileMap
    })
    const expected = resolve()
    assert.deepEqual(expected.diagnostics, [])
    assert.equal(expected.expandedByStagePath.get(stagePath), 'float a;\nfloat z;\nvoid main() {}')
    assert.deepEqual(expected.reachableByStagePath.get(stagePath), ['shared/a.glsl', 'shared/z.glsl'])
    const hash = digest()
    assert.notEqual(hash, computeStageIncludeDigest({ stagePath, sourceBytes: source }))
    for (const key of ['map', 'sort', 'join', Symbol.iterator]) {
        assert.deepEqual(without(key, resolve), expected)
        assert.equal(without(key, digest), hash)
    }
})

test('package loading retains source and stage coverage without array methods', () => {
    const files = new Map([
        ['definition.json', JSON.stringify(definition)],
        ['glsl/main.glsl', '#version 300 es\nvoid main() {}']
    ])
    const load = () => loadPortablePackage(files)
    const expected = load()
    assert.deepEqual(expected.diagnostics, [])
    for (const key of ['filter', 'every', 'join', Symbol.iterator, '1']) {
        assert.deepEqual(without(key, load), expected)
    }
})

test('archive overlap detection retains offset order without array sort', () => {
    const entries = [
        { localOffset: 5, start: 7, compressedSize: 2, name: 'second' },
        { localOffset: 0, start: 2, compressedSize: 5, name: 'first' }
    ]
    assert.equal(without('sort', () => overlappingZipEntry(entries)).name, 'second')
})
