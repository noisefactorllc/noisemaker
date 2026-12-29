import assert from 'node:assert/strict'
import test from 'node:test'
import { GpuMemoryBudget, GpuMemoryBudgetError } from '../src/runtime/gpu-memory-budget.js'
import {
    DEFAULT_SHADERS_CDN_ORIGIN,
    createLegacyEdition,
    isLegacy1xEdition,
    registerLegacyEffectInEdition,
    registerLegacyManifestStarterOps,
    resolveShadersPragmaSource,
} from '../src/runtime/shaders-pragma.js'
import { EditHistory } from '../src/renderer/edit-history.js'
import { crossLayout } from '../src/renderer/cubeExport.js'
import { createPointView } from '../src/renderer/point-view.js'

test('GpuMemoryBudget and GpuMemoryBudgetError require own option, detail, and record properties', () => {
    const budget = new GpuMemoryBudget(Object.create({ limitBytes: -1 }))
    assert.equal(budget.limitBytes, Infinity)
    assert.throws(() => new GpuMemoryBudget({ limitBytes: -1 }), RangeError)

    const limited = new GpuMemoryBudget({ limitBytes: 64 })
    assert.equal(limited.limitBytes, 64)

    const err = new GpuMemoryBudgetError('exceeded', Object.create({
        requiredBytes: 100,
        liveBytes: 60,
        additionalBytes: 40,
        limitBytes: 80,
        context: 'inherited-context',
    }))
    assert.equal(err.requiredBytes, 0)
    assert.equal(err.liveBytes, 0)
    assert.equal(err.additionalBytes, 0)
    assert.equal(err.limitBytes, 0)
    assert.equal(err.context, 'allocation')

    assert.throws(
        () => limited.reserve(Object.create({ id: 'buf', category: 'target', bytes: 16 })),
        TypeError
    )
    assert.throws(
        () => limited.reserve(Object.assign(Object.create({ category: 'target', bytes: 16 }), { id: 'buf' })),
        TypeError
    )
    assert.throws(
        () => limited.reserve(Object.assign(Object.create({ bytes: 16 }), { id: 'buf', category: 'target' })),
        RangeError
    )

    const recordWithProtoMetadata = Object.assign(
        Object.create({ owner: 'protoOwner', handle: { leaked: true }, label: 'protoLabel' }),
        { id: 'ownBuf', category: 'target', bytes: 16 }
    )
    limited.reserve(recordWithProtoMetadata)
    assert.deepEqual(limited.get('ownBuf'), {
        id: 'ownBuf',
        category: 'target',
        bytes: 16,
        owner: null,
        handle: null,
        label: '',
    })
})

test('shaders-pragma helpers require own fields on graphs, options, providers, manifests, and effects', () => {
    assert.equal(isLegacy1xEdition(Object.create({ shaders: '1.0' })), false)
    assert.equal(isLegacy1xEdition({ shaders: '1.0' }), true)

    const resolvedDefault = resolveShadersPragmaSource(
        '1.0',
        Object.create({
            legacyShadersOrigin: 'https://inherited.example',
            legacyShadersProvider: () => 'https://inherited.example/bundle',
        })
    )
    assert.equal(resolvedDefault.kind, 'cdn')
    assert.equal(resolvedDefault.baseUrl, `${DEFAULT_SHADERS_CDN_ORIGIN}/1.0`)

    class ProviderWithProtoMethod {
        loadEffect() {
            return null
        }
    }
    Object.assign(ProviderWithProtoMethod.prototype, {
        baseUrl: 'https://inherited.example',
        manifestUrl: 'https://inherited.example/manifest.json',
        manifest: { 'synth/noise': { starter: true } },
    })
    const resolvedProvider = resolveShadersPragmaSource('1.0', {
        legacyShadersProvider: () => new ProviderWithProtoMethod(),
    })
    assert.equal(resolvedProvider.kind, 'host-provider')
    assert.equal(resolvedProvider.baseUrl, null)
    assert.equal(resolvedProvider.manifestUrl, null)
    assert.equal(resolvedProvider.manifest, null)
    assert.equal(typeof resolvedProvider.loadEffect, 'function')

    const edition = createLegacyEdition('1.0', resolvedDefault)
    edition.manifest = {
        'synth/protoStarter': Object.create({ starter: true, func: 'protoStarter' }),
        'synth/ownStarter': Object.assign(Object.create({ func: 'protoFunc' }), { starter: true }),
    }
    registerLegacyManifestStarterOps(edition)
    assert.equal(edition.starterOps.has('protoStarter'), false)
    assert.equal(edition.starterOps.has('synth.protoStarter'), false)
    assert.equal(edition.starterOps.has('ownStarter'), true)
    assert.equal(edition.starterOps.has('protoFunc'), false)

    assert.throws(
        () => registerLegacyEffectInEdition(
            edition,
            Object.create({ namespace: 'synth', name: 'noise', instance: { func: 'noise' } })
        ),
        TypeError
    )
    assert.throws(
        () => registerLegacyEffectInEdition(
            edition,
            Object.assign(Object.create({ name: 'noise' }), { namespace: 'synth', instance: {} })
        ),
        TypeError
    )

    registerLegacyEffectInEdition(edition, {
        namespace: 'synth',
        name: 'customNoise',
        instance: { func: 'customNoise', globals: {} },
    })
    assert.equal(edition.effects.has('synth/customNoise'), true)
})

test('EditHistory requires own options/entry properties and rejects sparse replay arrays cleanly', async () => {
    const renderer = {
        currentDsl: 'search synth\nnoise().write(o0)\nrender(o0)',
        async compile(dsl) {
            this.currentDsl = dsl
            return { ok: true }
        },
    }

    const history = new EditHistory(renderer, Object.create({ maxEntries: -1, maxBytes: -1 }))
    assert.throws(() => new EditHistory(renderer, { maxEntries: -1 }), RangeError)

    await assert.rejects(
        () => history.replay(new Array(1)),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Invalid edit history chain/.test(err.message)
    )

    await assert.rejects(
        () => history.replay([Object.create({
            revision: 1,
            route: 'dsl',
            before: renderer.currentDsl,
            after: 'search synth\nsolid().write(o0)\nrender(o0)',
        })]),
        TypeError
    )

    await assert.rejects(
        () => history.replay([Object.assign(
            Object.create({
                revision: 1,
                before: renderer.currentDsl,
                after: 'search synth\nsolid().write(o0)\nrender(o0)',
            }),
            { route: 'dsl' }
        )]),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Invalid edit history chain/.test(err.message)
    )
})

test('crossLayout keeps the first face and its width stable during validation', () => {
    const face = () => ({ width: 2, height: 2, data: new Uint8Array(16) })
    const replaced = Array.from({ length: 6 }, face)
    let reads = 0
    Object.defineProperty(replaced, 0, {
        get() { return ++reads === 1 ? { ...face(), height: 3 } : face() },
    })
    assert.throws(() => crossLayout(replaced), RangeError)
    assert.equal(reads, 1)

    const valid = Array.from({ length: 6 }, face)
    let widths = 0
    Object.defineProperty(valid[0], 'width', {
        get() { return ++widths === 1 ? 2 : 3 },
    })
    assert.equal(crossLayout(valid).width, 8)
    assert.equal(widths, 1)
})

test('crossLayout requires own face fields and reads face.data once per face', () => {
    const validFace = () => ({ width: 2, height: 2, data: new Uint8Array(16).fill(42) })

    const inheritedFirst = [
        Object.create({ width: 2, height: 2, data: new Uint8Array(16) }),
        validFace(), validFace(), validFace(), validFace(), validFace(),
    ]
    assert.throws(() => crossLayout(inheritedFirst), RangeError)

    const inheritedHeight = [
        validFace(),
        Object.assign(Object.create({ height: 2 }), { width: 2, data: new Uint8Array(16) }),
        validFace(), validFace(), validFace(), validFace(),
    ]
    assert.throws(() => crossLayout(inheritedHeight), RangeError)

    const inheritedData = [
        validFace(),
        Object.assign(Object.create({ data: new Uint8Array(16) }), { width: 2, height: 2 }),
        validFace(), validFace(), validFace(), validFace(),
    ]
    assert.throws(() => crossLayout(inheritedData), TypeError)

    let dataReads = 0
    const singleReadFace = { width: 2, height: 2 }
    Object.defineProperty(singleReadFace, 'data', {
        enumerable: true,
        get() {
            dataReads += 1
            if (dataReads > 1) return new Uint8Array(0)
            return new Uint8Array(16).fill(77)
        },
    })
    const out = crossLayout([singleReadFace, validFace(), validFace(), validFace(), validFace(), validFace()])
    assert.equal(dataReads, 1)
    assert.equal(out.width, 8)
    assert.equal(out.height, 6)
})

test('createPointView ignores inherited options.step while validating own options.step', () => {
    const budget = new GpuMemoryBudget()
    const resource = {
        id: 'pt_0',
        disposed: false,
        width: 2,
        height: 2,
        ownerStep: 0,
        revision: 1,
        budget,
        consumers: [{ op: 'render.pointsBillboardRender', step: 0 }],
        _views: new Set(),
    }
    const pipeline = {
        graph: {
            textures: new Map(),
            passes: [],
            programs: {},
            stepStateKeys: [{
                state: { depthOrderA: 'a', depthOrderB: 'b', global_billboard_trail: 't' },
                shared: { xyz: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' } },
            }],
        },
        backend: {
            textures: new Map(),
            createTexture: () => ({}),
            destroyTexture: () => {},
            clearTexture: () => {},
            beginFrame: () => {},
            endFrame: () => {},
            abortFrame: () => {},
            executePass: () => {},
        },
        width: 4,
        height: 4,
        frameIndex: 0,
        lastTime: 0,
        externalState: {},
        surfaces: new Map(),
        _frameOpen: false,
        isCompiling: false,
        getPointResource(id) { return id === resource.id ? resource : null },
    }

    assert.throws(() => createPointView(pipeline, resource, { step: -1 }), RangeError)
    const view = createPointView(pipeline, resource, Object.create({ step: -1 }))
    view.dispose()
    assert.equal(resource._views.size, 0)
})
