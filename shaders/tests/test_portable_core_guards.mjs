import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import {
    capabilityUseOf,
    dependencyGlobals,
    dependencyTextures,
    markProgramCamera,
    resolvePortableCapabilities,
    setCapabilityUse,
    usesProgramCamera,
} from '../src/portable/capabilities.js'
import { normalizePortableDefinition, toPortablePackage } from '../src/portable/definition.js'
import { checkCapabilityDeclarations, normalizeCapabilityDescriptor, normalizeCapabilityDescriptors, sameDescriptor } from '../src/portable/descriptor.js'
import { PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/portable/grammar.js'
import {
    computeStageIncludeDigest,
    resolvePackageIncludes,
    resolveStageIncludes,
    scanIncludeDirectives,
    validateDeclaredIncludes,
    sha256Hex,
} from '../src/portable/includes.js'
import {
    archiveLimits, fileMapFromZip, loadPortablePackage, normalizePackagePath, overlappingZipEntry, packageFiles, readFileMap,
} from '../src/portable/package.js'
import { inferEffectTilingRestrictions } from '../src/portable/tiling-spec.js'
import { checkComposition } from '../src/portable/workspace.js'

function detachBuffer(bytes) {
    const ab = bytes.buffer.slice(0)
    const view = new Uint8Array(ab)
    structuredClone(ab, { transfer: [ab] })
    return { ab, view }
}

test('portable definition and pass records exclude foreign buffer views', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(4))')
    Object.defineProperty(view, 'loadedShaders', { get() { assert.fail('read view option') } })
    assert.equal(normalizePortableDefinition(view).diagnostics[0]?.code, 'not-an-object')
    assert.deepEqual(normalizePortableDefinition({}, view), normalizePortableDefinition({}))
    assert.throws(() => toPortablePackage(view), TypeError)
    Object.assign(view, { name: 'main', program: 'paint' })
    assert.throws(() => toPortablePackage({ passes: [view] }), TypeError)
    const result = normalizePortableDefinition({ format: PORTABLE_FORMAT, version: PORTABLE_VERSION, passes: { main: view } })
    assert.ok(result.diagnostics.some(d => d.path === 'passes.main' && d.code === 'invalid-value'))
})

test('capability declarations reject buffer views without reading their fields', () => {
    const view = runInNewContext('new Uint8Array(0)')
    Object.defineProperty(view, 'id', { get() { assert.fail('read view id') } })
    const result = checkCapabilityDeclarations({ capabilities: [view] })
    assert.equal(result.diagnostics[0]?.path, 'capabilities.0')
    assert.equal(result.complete, false)
    assert.equal(sameDescriptor(view, new Uint8Array(0)), false)
    assert.equal(sameDescriptor(view, view), true)
})

test('capability array options reject invalid lengths before reading items', () => {
    const samples = new Proxy([], { get() { return -1 } })
    const descriptor = { id: 'test/demo', version: 1, options: { samples: { type: 'array', items: { type: 'integer' } } } }
    const definition = { capabilities: [{ id: 'test/demo', version: 1, options: { samples } }] }
    const result = checkCapabilityDeclarations(definition, [descriptor])
    assert.equal(result.diagnostics[0]?.path, 'capabilities.0.options.samples')
    assert.equal(result.complete, false)
})

test('invalid list lengths cannot silently discard passes or capability requirements', () => {
    for (const length of [-1, 0.5, '0', 2 ** 32, Infinity]) {
        const list = new Proxy([], {
            get(target, key) { return key === 'length' ? length : target[key] },
            getOwnPropertyDescriptor() { assert.fail('read an index with invalid length') },
        })
        assert.throws(() => toPortablePackage({ passes: list }), TypeError)
        const pkg = normalizePortableDefinition({ format: PORTABLE_FORMAT, version: PORTABLE_VERSION, capabilities: list })
        assert.ok(pkg.diagnostics.some(d => d.path === 'capabilities' && d.code === 'invalid-value'))
        assert.equal(normalizeCapabilityDescriptors(list).diagnostics[0]?.code, 'invalid-value')
        assert.equal(checkCapabilityDeclarations({ capabilities: list }).complete, false)
        assert.equal(sameDescriptor(list, []), false)
    }
})

test('portable pass export reads the list and names once and keeps its initial extent', () => {
    let lists = 0, names = 0
    const passes = [{
        get name() {
            names++
            if (passes.length === 1) passes.push({ name: 'late' })
            return 'main'
        },
        program: 'paint',
    }]
    const result = toPortablePackage({ get passes() { lists++; return passes } })
    assert.deepEqual(result.passes, { main: { program: 'paint' } })
    assert.equal(lists, 1)
    assert.equal(names, 1)
})

test('descriptor comparison detects cyclic arrays before reading their length again', () => {
    let reads = 0
    const items = []
    const proxy = new Proxy(items, { get(target, key) {
        if (key === 'length') assert.equal(++reads, 1)
        return target[key]
    } })
    items.push(proxy)
    const other = []
    other.push(other)
    assert.equal(sameDescriptor(proxy, other), true)
})

test('descriptor comparison ignores array growth during comparison', () => {
    const values = [1]
    Object.defineProperty(values, 0, { get() { values.push(2); return 1 } })
    assert.equal(sameDescriptor(values, [1]), true)
})

test('descriptor normalization visits only entries present before path callbacks', () => {
    const list = [{ id: 'test/demo', version: 1 }]
    const result = normalizeCapabilityDescriptors(list, index => {
        if (index === 0) list.push(null)
        return 'entries.' + index
    })
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.descriptors.length, 1)
})

test('capability resolution keeps the original registry methods and declarations', () => {
    const declarations = [{ id: 'test/demo', version: 1 }]
    let gets = 0, versions = 0
    const registry = {
        get get() {
            gets++
            return function () {
                assert.equal(this, registry)
                if (declarations.length === 1) declarations.push(null)
                return null
            }
        },
        get versions() {
            versions++
            return function () { assert.equal(this, registry); return [2] }
        },
    }
    const result = resolvePortableCapabilities({ capabilities: declarations }, registry)
    assert.deepEqual(result.diagnostics.map(d => d.code), ['incompatible-provider'])
    assert.equal(gets, 1)
    assert.equal(versions, 1)
})

test('capability use snapshots arrays and invokes the original iterable method once', () => {
    const effect = {}
    let reads = 0, resources = 0
    const dependencies = {
        get [Symbol.iterator]() {
            reads++
            return function* () { assert.equal(this, dependencies); yield 'seed' }
        },
    }
    const textures = ['color']
    Object.defineProperty(textures, 0, { get() { textures.push('late'); return 'color' } })
    setCapabilityUse(effect, { dependencies, get resources() { resources++; return textures } })
    assert.deepEqual(capabilityUseOf(effect), { dependencies: ['seed'], resources: ['color'] })
    assert.equal(resources, 1)
    assert.equal(reads, 1)
})

test('dependency lookup captures role arrays before binding reads', () => {
    for (const [lookup, kind, binding] of [
        [dependencyGlobals, 'parameters', 'parameters'],
        [dependencyTextures, 'resources', 'textures'],
    ]) {
        let reads = 0
        const roles = ['one']
        const descriptor = { dependencies: { get [kind]() { reads++; return roles } } }
        const declaration = { bindings: { [binding]: {
            get one() { roles.push('two'); return 'value' },
            two: 'late',
        } } }
        assert.deepEqual(lookup(declaration, descriptor), ['value'])
        assert.equal(reads, 1)
    }
})

test('capability validation sees the declarations that resolved', () => {
    const provider = { descriptor: { id: 'test/demo', version: 1 } }
    let lists = 0, ids = 0
    const declaration = { get id() { ids++; return 'test/demo' }, version: 1 }
    const declarations = [declaration]
    const definition = { get capabilities() { lists++; return declarations } }
    const result = resolvePortableCapabilities(definition, {
        get() { declarations.push(null); return provider },
    })
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.resolved.length, 1)
    assert.equal(lists, 1)
    assert.equal(ids, 1)
})

test('capabilities.js rejects Array effects in setCapabilityUse/capabilityUseOf/markProgramCamera and tolerates non-array registry.versions', () => {
    const arr = []
    assert.throws(() => setCapabilityUse(arr, { dependencies: ['seed'] }), TypeError)
    assert.equal(capabilityUseOf(arr), null)
    assert.throws(() => markProgramCamera(arr), TypeError)
    assert.equal(usesProgramCamera(arr), false)

    const customRegistry = {
        get: () => null,
        versions: () => null,
    }
    const res = resolvePortableCapabilities(
        { capabilities: [{ id: 'acme/demo', version: 1 }] },
        customRegistry
    )
    assert.deepEqual(res.resolved, [])
    assert.equal(res.diagnostics.length, 1)
    assert.equal(res.diagnostics[0].code, 'missing-provider')
})

test('sparse capability versions only consult own registry entries', () => {
    const versions = Object.setPrototypeOf(new Array(1), Object.create(Array.prototype, {
        0: { get() { throw new Error('inherited version read') } },
    }))
    const registry = { get: () => null, versions: () => versions }
    const definition = { capabilities: [{ id: 'acme/demo', version: 1 }] }
    const resolve = () => resolvePortableCapabilities(definition, registry).diagnostics[0]
    assert.equal(resolve().code, 'missing-provider')
    versions.push(2)
    assert.equal(resolve().code, 'incompatible-provider')
})

test('definition.js rejects Array options and detects accessors even under Object.prototype.value pollution', () => {
    const basePkg = {
        format: PORTABLE_FORMAT,
        version: PORTABLE_VERSION,
        name: 'ArrayOptProbe',
        func: 'arrayOptProbe',
        namespace: 'user',
        globals: {},
        passes: { main: { program: 'main', outputs: { fragColor: 'outputTex' } } },
        shaders: { main: { glsl: 'void main() {}' } },
    }
    const arrayOpts = Object.assign([], { loadedShaders: true })
    const res = normalizePortableDefinition(basePkg, arrayOpts)
    assert.equal(res.definition, null)
    assert.ok(res.diagnostics.some(d => d.code === 'unknown-field' && d.path === 'shaders'))

    let getterCalled = 0
    const accessorPkg = {
        format: PORTABLE_FORMAT,
        version: PORTABLE_VERSION,
        name: 'AccessorProbe',
        func: 'accessorProbe',
        namespace: 'user',
        globals: {},
        passes: { main: { program: 'main', outputs: { fragColor: 'outputTex' } } },
    }
    Object.defineProperty(accessorPkg, 'description', {
        enumerable: true,
        get() {
            getterCalled++
            return 'leaked'
        },
    })
    Object.defineProperty(Object.prototype, 'value', {
        value: 'polluted',
        configurable: true,
        writable: true,
    })
    try {
        const accRes = normalizePortableDefinition(accessorPkg)
        assert.equal(getterCalled, 0)
        assert.equal(accRes.definition, null)
        assert.ok(accRes.diagnostics.some(d => d.code === 'accessor-value' && d.path === 'description'))
    } finally {
        delete Object.prototype.value
    }
})

test('descriptor.js detects accessors under Object.prototype.value pollution and keeps distinct enum objects separate', () => {
    let getterCalled = 0
    const raw = { id: 'acme/probe', version: 1 }
    Object.defineProperty(raw, 'description', {
        enumerable: true,
        get() {
            getterCalled++
            return 'bad'
        },
    })
    Object.defineProperty(Object.prototype, 'value', {
        value: 'polluted',
        configurable: true,
        writable: true,
    })
    try {
        const res = normalizeCapabilityDescriptor(raw)
        assert.equal(getterCalled, 0)
        assert.equal(res.descriptor, null)
        assert.ok(res.diagnostics.some(d => d.code === 'accessor-value' && d.path === 'description'))
    } finally {
        delete Object.prototype.value
    }

    const enumA = new Date(1000)
    const enumB = new Date(2000)
    const checked = checkCapabilityDeclarations(
        {
            capabilities: [{ id: 'acme/enum', version: 1, options: { stamp: enumB } }],
        },
        [{
            id: 'acme/enum',
            version: 1,
            options: { stamp: { type: 'object', enum: [enumA] } },
        }]
    )
    // Even if descriptor normalization rejects non-plain enum objects, direct
    // option validation must never equate distinct non-plain identities; test
    // via a plain descriptor with object enum checked against a Date instance.
    const checkedPlain = checkCapabilityDeclarations(
        {
            capabilities: [{ id: 'acme/plain', version: 1, options: { cfg: new Date(1000) } }],
        },
        [{
            id: 'acme/plain',
            version: 1,
            options: { cfg: { type: 'object', properties: {} } },
        }]
    )
    assert.equal(checked.complete, false)
    assert.equal(checkedPlain.complete, false)
    assert.ok(checkedPlain.diagnostics.some(d => d.code === 'invalid-option' && d.path === 'capabilities.0.options.cfg'))
})

test('includes.js guards sha256Hex against sparse/non-array/detached chunks, decodeUtf8 against detached bytes, and resolvePackageIncludes non-string stagePath', () => {
    assert.throws(() => sha256Hex('not-an-array'), TypeError)
    const sparse = [new Uint8Array([1])]
    sparse.length = 2
    Object.defineProperty(Array.prototype, 1, {
        value: new Uint8Array([2]),
        configurable: true,
        writable: true,
    })
    try {
        assert.throws(() => sha256Hex(sparse), TypeError)
    } finally {
        delete Array.prototype[1]
    }
    const { view: detached } = detachBuffer(new Uint8Array([1, 2, 3]))
    assert.throws(() => sha256Hex([detached]), TypeError)
    assert.throws(() => computeStageIncludeDigest({ stagePath: 'glsl/a.glsl', sourceBytes: detached }), TypeError)

    const scan = scanIncludeDirectives(detached, 'glsl', 'glsl/a.glsl')
    assert.equal(scan.diagnostics.length, 1)
    assert.equal(scan.diagnostics[0].code, 'invalid-encoding')

    const pkgRes = resolvePackageIncludes({
        stageEntries: [{ stagePath: undefined, source: 'void main(){}', language: 'glsl' }],
        declaredIncludes: [],
        fileMap: new Map(),
    })
    assert.equal(pkgRes.expandedByStagePath.has(undefined), false)
    assert.equal(pkgRes.reachableByStagePath.has(undefined), false)
})

test('package.js rejects detached buffers in packageFiles/fileMapFromZip and invalid entry counts in archiveLimits', async () => {
    const { ab: detachedAb, view: detachedView } = detachBuffer(new Uint8Array([80, 75, 5, 6]))
    assert.throws(
        () => packageFiles({ files: new Map([['definition.json', detachedView]]) }),
        TypeError
    )

    const fromDetachedView = await fileMapFromZip(detachedView)
    assert.equal(fromDetachedView.files, null)
    assert.equal(fromDetachedView.diagnostics[0].code, 'not-an-archive')

    const fromDetachedAb = await fileMapFromZip(detachedAb)
    assert.equal(fromDetachedAb.files, null)
    assert.equal(fromDetachedAb.diagnostics[0].code, 'not-an-archive')

    for (const badEntries of [NaN, -1, 1.5, Infinity, '1']) {
        const lim = archiveLimits({}, badEntries)
        assert.equal(typeof lim.error, 'string')
    }
})

test('tiling-spec.js rejects empty/boolean/empty-object matching viewport extents as full coverage', () => {
    const restricted = (width) => inferEffectTilingRestrictions({
        textures: { work: { width, height: 10 } },
        passes: [{ outputs: { out: 'work' }, viewport: { width, height: 10 } }],
    }).requiresNone
    for (const bad of ['', '   ', false, true, {}, { extra: undefined }]) {
        assert.equal(restricted(bad), true, `malformed extent ${JSON.stringify(bad)} must not prove full coverage`)
    }
    assert.equal(restricted({ param: 'size', multiply: 2 }), false)
})

test('workspace.js checkComposition validates backend even when workspace has no effects', () => {
    const emptyEffectsWorkspace = {
        format: 'noisefactor-workspace',
        version: 2,
        id: 'empty-fx',
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: [],
        assets: {},
        composition: { dsl: 'search synth\nnoise().write(o0)\nrender(o0)', effectIds: [] },
    }
    const diag = checkComposition(emptyEffectsWorkspace, { backend: 'metal' })
    assert.equal(diag.length, 1)
    assert.equal(diag[0].code, 'unsupported-backend')

    const okDiag = checkComposition(emptyEffectsWorkspace, { backend: 'webgpu' })
    assert.deepEqual(okDiag, [])
})

function withInheritedArraySetter(fn, slot = 0) {
    const length = Array.prototype.length
    const original = Object.getOwnPropertyDescriptor(Array.prototype, slot)
    try {
        Object.defineProperty(Array.prototype, slot, {
            configurable: true,
            set() { throw new Error('inherited slot') },
        })
        return fn()
    } finally {
        if (original) Object.defineProperty(Array.prototype, slot, original)
        else delete Array.prototype[slot]
        Array.prototype.length = length
    }
}

test('include paths, stage lines and diagnostics append their own entries', () => {
    const path = 'shared/fog.glsl'
    const errors = []
    Object.defineProperty(errors, 'push', { value() { throw new Error('unexpected push') } })
    const valid = withInheritedArraySetter(() => validateDeclaredIncludes([path, path], errors))
    assert.deepEqual(valid, [path])
    assert.equal(errors[0].code, 'duplicate-include')
    const stage = { stagePath: 'glsl/main.glsl', language: 'glsl', source: '#include "' + path + '"' }
    const result = withInheritedArraySetter(() => resolvePackageIncludes({ stageEntries: [stage] }))
    assert.deepEqual(result.diagnostics, resolvePackageIncludes({ stageEntries: [stage] }).diagnostics)
    assert.ok(result.diagnostics.length)
})

test('digest chunks preserve order and use only the initial chunk list', () => {
    const options = { stagePath: 'glsl/main.glsl', sourceBytes: 'paint', reachableIncludes: ['shared/fog.glsl'] }
    assert.equal(withInheritedArraySetter(() => computeStageIncludeDigest(options), 1),
        computeStageIncludeDigest(options))
    const bytes = new Uint8Array([1, 2])
    let reads = 0
    const chunks = new Proxy([bytes], {
        get(target, key) {
            if (key === 'length' && ++reads > 1) throw new Error('repeated length')
            return target[key]
        },
    })
    assert.equal(sha256Hex(chunks), sha256Hex([bytes]))
})

test('package paths, file diagnostics and archive offsets append own entries', () => {
    assert.equal(withInheritedArraySetter(() => normalizePackagePath('glsl/./main.glsl')), 'glsl/main.glsl')
    const invalid = withInheritedArraySetter(() => readFileMap({ '../outside': 'text' }))
    assert.equal(invalid.diagnostics[0].code, 'invalid-path')
    const records = [{ localOffset: 0, start: 10, compressedSize: 2 }]
    assert.equal(withInheritedArraySetter(() => overlappingZipEntry(records)), null)
})

test('include and package lists reject impossible lengths before indexing', () => {
    for (const length of [-1, 1.5, NaN, 0x100000000]) {
        const list = new Proxy([], {
            get(target, key) { return key === 'length' ? length : target[key] },
            getOwnPropertyDescriptor() { assert.fail('invalid length led to an index read') },
        })
        const diagnostics = []
        assert.deepEqual(validateDeclaredIncludes(list, diagnostics), [])
        assert.equal(diagnostics[0]?.path, 'includes')
        assert.equal(resolvePackageIncludes({ stageEntries: list }).diagnostics[0]?.path, 'stageEntries')
        assert.equal(resolveStageIncludes({ declaredIncludes: list }).diagnostics[0]?.path, 'includes')
        assert.equal(loadPortablePackage({}, { capabilityDescriptors: list }).diagnostics[0]?.path, 'capabilityDescriptors')
        assert.throws(() => computeStageIncludeDigest({ reachableIncludes: list }), TypeError)
        assert.throws(() => sha256Hex(list), TypeError)
        assert.throws(() => overlappingZipEntry(list), TypeError)
    }
})
