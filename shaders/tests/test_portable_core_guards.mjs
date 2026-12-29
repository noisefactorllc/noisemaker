import assert from 'node:assert/strict'
import test from 'node:test'

import {
    capabilityUseOf,
    markProgramCamera,
    resolvePortableCapabilities,
    setCapabilityUse,
    usesProgramCamera,
} from '../src/portable/capabilities.js'
import { normalizePortableDefinition } from '../src/portable/definition.js'
import { checkCapabilityDeclarations, normalizeCapabilityDescriptor } from '../src/portable/descriptor.js'
import { PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/portable/grammar.js'
import {
    computeStageIncludeDigest,
    resolvePackageIncludes,
    scanIncludeDirectives,
    sha256Hex,
} from '../src/portable/includes.js'
import { archiveLimits, fileMapFromZip, packageFiles } from '../src/portable/package.js'
import { inferEffectTilingRestrictions } from '../src/portable/tiling-spec.js'
import { checkComposition } from '../src/portable/workspace.js'

function detachBuffer(bytes) {
    const ab = bytes.buffer.slice(0)
    const view = new Uint8Array(ab)
    structuredClone(ab, { transfer: [ab] })
    return { ab, view }
}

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
