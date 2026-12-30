import { scanIncludeDirectives } from '../src/portable/includes.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import {
    compareUtf8Bytes,
    resolvePackageIncludes,
    computeStageIncludeDigest,
} from '../src/portable/includes.js'
import {
    normalizeCapabilityDescriptors,
    checkCapabilityDeclarations,
    sameDescriptor,
} from '../src/portable/descriptor.js'
import { inferEffectTilingRestrictions } from '../src/portable/tiling-spec.js'
import { swapGraph } from '../src/runtime/compiler.js'

test('includes helpers handle Symbol, null-prototype, and non-string map keys without TypeError', () => {
    assert.equal(typeof compareUtf8Bytes(Symbol('a'), 'b'), 'number')
    assert.equal(typeof compareUtf8Bytes(Object.create(null), 'b'), 'number')

    const res = resolvePackageIncludes({
        fileMap: new Map([
            [null, 'ignored'],
            [123, 'ignored'],
            [Symbol('k'), 'ignored'],
            ['shared/extra.glsl', 'float x() { return 1.0; }'],
        ]),
        declaredIncludes: [],
        stageEntries: [],
    })
    assert.equal(res.diagnostics.length, 1)
    assert.equal(res.diagnostics[0].code, 'undeclared-shared-file')

    const digest = computeStageIncludeDigest({
        stagePath: 'glsl/a.glsl',
        sourceBytes: Object.create(null),
        reachableIncludes: [Symbol('dep'), Object.create(null)],
    })
    assert.match(digest, /^[0-9a-f]{64}$/)
})

test('descriptor comparisons distinguish non-finite numbers and opaque collections', () => {
    const set = new Set()
    assert.equal(sameDescriptor({ v: set }, { v: set }), true)
    assert.equal(sameDescriptor({ v: NaN }, { v: NaN }), true)
    for (const [a, b] of [[NaN, null], [Infinity, -Infinity], [set, {}], [new Map(), {}], [set, new Map()]]) {
        assert.equal(sameDescriptor({ v: a }, { v: b }), false)
    }
})

test('declaration options, bindings and role maps report malformed values at their own path', () => {
    const desc = { id: 'acme/demo', version: 1 }
    const defaults = checkCapabilityDeclarations({ capabilities: [{ ...desc, options: null }] }, [desc])
    assert.equal(defaults.complete, true)
    assert.deepEqual(defaults.diagnostics, [])
    for (const [key, value] of [['options', 5], ['bindings', null], ['bindings.parameters', []], ['options', new Map()]]) {
        const field = key === 'bindings.parameters' ? { bindings: { parameters: value } } : { [key]: value }
        const result = checkCapabilityDeclarations({ capabilities: [{ ...desc, ...field }] }, [desc])
        assert.equal(result.complete, false)
        assert.deepEqual(result.diagnostics.map(d => [d.code, d.path]), [['invalid-value', 'capabilities.0.' + key]])
    }
})

test('descriptor helpers safely format Symbol/null-prototype values and distinguish Symbols in sameDescriptor', () => {
    const symRead = normalizeCapabilityDescriptors([{}], Symbol('caps'))
    assert.ok(symRead.diagnostics.length > 0)
    assert.ok(symRead.diagnostics[0].path.startsWith('Symbol(caps).0'))

    const nullProtoRead = normalizeCapabilityDescriptors([{}], Object.create(null))
    assert.ok(nullProtoRead.diagnostics.length > 0)
    assert.ok(nullProtoRead.diagnostics[0].path.startsWith('[object Object].0'))

    const desc = {
        id: 'acme/demo',
        version: 1,
        bindings: { parameters: { gain: { types: ['float'] } } },
    }

    const verCheck = checkCapabilityDeclarations(
        { capabilities: [{ id: 'acme/demo', version: Symbol('v') }] },
        [desc]
    )
    assert.equal(verCheck.diagnostics.length, 1)
    assert.equal(verCheck.diagnostics[0].code, 'unsupported-capability-version')
    assert.ok(verCheck.diagnostics[0].message.includes('Symbol(v)'))

    const typeCheck = checkCapabilityDeclarations(
        {
            globals: { g: { type: Symbol('t') } },
            capabilities: [{ id: 'acme/demo', version: 1, bindings: { parameters: { gain: 'g' } } }],
        },
        [desc]
    )
    assert.equal(typeCheck.diagnostics.length, 1)
    assert.equal(typeCheck.diagnostics[0].code, 'invalid-binding')
    assert.ok(typeCheck.diagnostics[0].message.includes('Symbol(t)'))

    const boundNameCheck = checkCapabilityDeclarations(
        {
            globals: { g: { type: 'float' } },
            capabilities: [{ id: 'acme/demo', version: 1, bindings: { parameters: { gain: Object.create(null) } } }],
        },
        [desc]
    )
    assert.equal(boundNameCheck.diagnostics.length, 1)
    assert.equal(boundNameCheck.diagnostics[0].code, 'invalid-binding')
    assert.ok(boundNameCheck.diagnostics[0].message.includes('[object Object]'))

    const sharedSym = Symbol('same')
    assert.equal(sameDescriptor(sharedSym, sharedSym), true)
    assert.equal(sameDescriptor(Symbol('a'), Symbol('a')), false)
    assert.equal(sameDescriptor(Symbol('a'), Symbol('b')), false)
    assert.doesNotThrow(() => sameDescriptor({ toJSON() { throw new Error('boom') } }, {}))
    assert.equal(sameDescriptor({ toJSON() { return undefined } }, { a: 1 }), false)
})

test('swapGraph rejects array pipelines and tolerates thrown errors with throwing getters or undefined toJSON', () => {
    const arrPipeline = []
    assert.equal(swapGraph(arrPipeline, { passes: [] }), false)
    assert.equal(Object.hasOwn(arrPipeline, 'swapRefusal'), false)

    const origError = console.error
    const logged = []
    console.error = (...args) => logged.push(args)
    try {
        const throwingMessageErr = {
            get code() { throw new Error('toxic code') },
            get message() { throw new Error('toxic message') },
            get detail() { throw new Error('toxic detail') },
            toJSON() { throw new Error('toxic json') },
        }
        const pipeline1 = {
            runPendingLifecycleInits() {
                throw throwingMessageErr
            },
        }
        assert.equal(swapGraph(pipeline1, { passes: [] }), false)
        assert.equal(pipeline1.swapRefusal, throwingMessageErr)

        const undefinedJsonErr = { toJSON() { return undefined } }
        const pipeline2 = {
            runPendingLifecycleInits() {
                throw undefinedJsonErr
            },
        }
        assert.equal(swapGraph(pipeline2, { passes: [] }), false)
        assert.equal(logged.length, 2)
        for (const [, text] of logged) {
            assert.equal(typeof text, 'string')
            assert.ok(text.length > 0)
        }
    } finally {
        console.error = origError
    }
})

test('shader includes accept byte views and file maps from another realm', () => {
    const stagePath = 'glsl/main.glsl'
    const path = 'shared/a.glsl'
    const encoder = new TextEncoder()
    const source = encoder.encode('#include "shared/a.glsl"\nvoid main() {}')
    const shared = encoder.encode('float a;')
    const local = new Map([[path, shared]])
    const expected = computeStageIncludeDigest({ stagePath, sourceBytes: source, reachableIncludes: [path], fileMap: local })
    const [sourceBytes, fileMap, invalid] = runInNewContext(`[
        new Uint8Array(source), new Map([[path, new Uint8Array(shared)]]), new Uint8Array([0xc3, 0x28])
    ]`, { source, path, shared })
    const stageEntries = [{ stagePath, source: sourceBytes, language: 'glsl' }]
    const result = resolvePackageIncludes({ stageEntries, declaredIncludes: [path], fileMap })
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.expandedByStagePath.get(stagePath), 'float a;\nvoid main() {}')
    assert.deepEqual(result.reachableByStagePath.get(stagePath), [path])
    assert.equal(computeStageIncludeDigest({ stagePath, sourceBytes, reachableIncludes: [path], fileMap }), expected)
    assert.equal(scanIncludeDirectives(invalid, 'glsl', stagePath).diagnostics[0].code, 'invalid-encoding')
})

test('invalid UTF-8 stage bytes produce a path diagnostic during scanning and expansion', () => {
    const stagePath = 'glsl/main.glsl'
    const source = new Uint8Array([0xc3, 0x28])
    const language = 'glsl'
    const scanned = scanIncludeDirectives(source, language, stagePath)
    const resolved = resolvePackageIncludes({ stageEntries: [{ stagePath, source, language }] })
    for (const result of [scanned, resolved]) {
        assert.deepEqual(result.diagnostics.map(({ code, path }) => [code, path]), [['invalid-encoding', stagePath]])
    }
})

test('descriptor lists report unreadable indices at the supplied path', () => {
    const list = new Proxy([{}], { getOwnPropertyDescriptor() { throw new Error('invalid slot') } })
    const result = normalizeCapabilityDescriptors(list, index => 'entry.' + index)
    assert.deepEqual(result.descriptors, [])
    assert.deepEqual(result.diagnostics.map(d => [d.code, d.path]), [['invalid-value', 'entry.0']])
})

test('descriptor lists report accessor entries without invoking them', () => {
    let reads = 0
    const list = Object.defineProperty([], 0, { get() { reads++; throw new Error('descriptor accessor') } })
    const result = normalizeCapabilityDescriptors(list)
    assert.equal(reads, 0)
    assert.deepEqual(result.descriptors, [])
    assert.deepEqual(result.diagnostics.map(d => [d.code, d.path]), [['accessor-value', 'capabilityDescriptors.0']])
})

test('a leading BOM does not hide stage or shared include directives', () => {
    const stagePath = 'glsl/main.glsl'
    const source = '\uFEFF#include "shared/a.glsl"\r\nvoid main() {}'
    const declaredIncludes = ['shared/a.glsl', 'shared/b.glsl']
    const content = ['\uFEFF#include "shared/b.glsl"', '\uFEFFfloat b;']
    const encoder = new TextEncoder()
    const digests = []
    for (const encode of [text => text, text => encoder.encode(text)]) {
        const fileMap = new Map(declaredIncludes.map((path, i) => [path, encode(content[i])]))
        const stageEntries = [{ stagePath, source: encode(source), language: 'glsl' }]
        const result = resolvePackageIncludes({ stageEntries, declaredIncludes, fileMap })
        assert.deepEqual(result.diagnostics, [])
        assert.equal(result.expandedByStagePath.get(stagePath), 'float b;\r\nvoid main() {}')
        assert.deepEqual(result.reachableByStagePath.get(stagePath), declaredIncludes)
        digests.push(computeStageIncludeDigest({ stagePath, sourceBytes: encode(source), reachableIncludes: declaredIncludes, fileMap }))
    }
    assert.equal(digests[0], digests[1])
})

test('a leading BOM does not hide forbidden shared shader directives', () => {
    for (const [language, line] of [['glsl', '#version 300 es'], ['wgsl', 'enable f16;'], ['wgsl', 'requires foo;']]) {
        const text = '\uFEFF' + line
        for (const source of [text, new TextEncoder().encode(text)]) {
            const result = scanIncludeDirectives(source, language, 'shared/a.' + language, { isIncluded: true })
            assert.deepEqual(result.diagnostics.map(d => d.code), ['forbidden-include-directive'])
        }
    }
})

test('GAP-793: scanIncludeDirectives requires own isIncluded option property', () => {
    const inherited = scanIncludeDirectives('#version 300 es\n', 'glsl', 'main.glsl', Object.create({ isIncluded: true }))
    assert.deepEqual(inherited.diagnostics, [])
    const ownUndef = scanIncludeDirectives('#version 300 es\n', 'glsl', 'main.glsl', { isIncluded: undefined })
    assert.deepEqual(ownUndef.diagnostics, [])
    const ownTrue = scanIncludeDirectives('#version 300 es\n', 'glsl', 'main.glsl', { isIncluded: true })
    assert.ok(ownTrue.diagnostics.some(d => d.code === 'forbidden-include-directive'))
})

function checkCollections(run) {
    const expected = run()
    for (const [type, keys] of [
        [Map, ['has', 'get', 'set', 'delete', 'size']],
        [Set, ['has', 'add', 'delete', 'values', 'size']]
    ]) {
        for (const key of keys) {
            const old = Object.getOwnPropertyDescriptor(type.prototype, key)
            const fail = () => { throw new Error(type.name + ' ' + key) }
            let actual
            try {
                Object.defineProperty(type.prototype, key, old.get ? { ...old, get: fail } : { ...old, value: fail })
                actual = run()
            } finally {
                Object.defineProperty(type.prototype, key, old)
            }
            assert.deepEqual(actual, expected)
        }
    }
    return expected
}

test('capability schemas preserve numeric options when collection methods change', () => {
    const descriptor = { id: 'test/camera', version: 1, options: { zoom: { type: 'number', minimum: 0 } } }
    const result = checkCollections(() => normalizeCapabilityDescriptors([descriptor]))
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.descriptors[0].options.zoom.minimum, 0)
    assert.equal(checkCollections(() => sameDescriptor(descriptor, result.descriptors[0])), true)
})

test('shader include expansion retains dependencies without inherited collection methods', () => {
    const path = 'shared/camera.glsl'
    const stagePath = 'glsl/main.glsl'
    const stageEntries = [{ stagePath, source: '#include "shared/camera.glsl"\nvoid main() {}', language: 'glsl' }]
    const fileMap = new Map([[path, new TextEncoder().encode('float zoom;')]])
    const result = checkCollections(() => resolvePackageIncludes({ stageEntries, declaredIncludes: [path], fileMap }))
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.expandedByStagePath.get(stagePath), 'float zoom;\nvoid main() {}')
    assert.deepEqual(result.reachableByStagePath.get(stagePath), [path])
})

test('frame history still prevents tiling when collection methods change', () => {
    const read = { inputs: { image: 'history' }, outputs: { color: 'outputTex' } }
    const write = { outputs: { color: 'history' }, viewport: { width: 16, height: 16 } }
    const textures = { history: { width: 16, height: 16 } }
    const check = passes => checkCollections(() => inferEffectTilingRestrictions({ textures, passes }))
    assert.equal(check([read, write]).requiresNone, true)
    assert.equal(check([write, read]).requiresNone, false)
})
