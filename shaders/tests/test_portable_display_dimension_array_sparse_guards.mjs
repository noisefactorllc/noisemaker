import assert from 'node:assert/strict'
import test from 'node:test'

import {
    createCapabilityRegistry,
    dependencyGlobals,
    dependencyTextures,
    providerContext,
    resolvePortableCapabilities,
} from '../src/portable/capabilities.js'
import { programCameraProvider } from '../src/portable/providers/program-camera.js'
import { WORM_OVERLAY_RECIPES, drawWormOverlay } from '../src/portable/providers/worm-overlay.js'
import { parseDimensionPercent } from '../src/runtime/dimension-percent.js'
import { exportDisplayP3, presentDisplayP3 } from '../src/runtime/display-p3-conversion.js'

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('capabilities.js rejects sparse/array capabilities, array/inherited providerContext, and non-string dependency roles', () => {
    const registry = createCapabilityRegistry()

    assert.throws(
        () => resolvePortableCapabilities({}, Object.assign([], { get: () => null })),
        /requires a capability registry/
    )

    const arrayDef = Object.assign([], { capabilities: [{ id: 'missing/cap', version: 1 }] })
    assert.deepEqual(resolvePortableCapabilities(arrayDef, registry), { resolved: [], diagnostics: [] })

    const sparseCaps = []
    sparseCaps.length = 1
    const sparseResult = resolvePortableCapabilities({ capabilities: sparseCaps }, registry)
    assert.equal(sparseResult.resolved.length, 0)
    assert.equal(sparseResult.diagnostics.length, 1)
    assert.equal(sparseResult.diagnostics[0].code, 'invalid-capability')

    assert.throws(() => providerContext([], {}), /requires an asyncInit context object/)

    const seenOrientations = []
    const ctx = {
        updateTexture(_name, _source, opts) {
            seenOrientations.push(opts.orientation)
        },
    }
    providerContext(ctx, Object.create({ uploadOrientation: 'none' })).updateTexture('tex', {})
    providerContext(ctx, Object.assign([], { uploadOrientation: 'none' })).updateTexture('tex', {})
    providerContext(ctx, { uploadOrientation: 'none' }).updateTexture('tex', {})
    assert.deepEqual(seenOrientations, ['flipY', 'flipY', 'none'])

    const fakeRole = { toString: () => 'seed' }
    assert.deepEqual(
        dependencyGlobals(
            { bindings: { parameters: { seed: 'u_seed' } } },
            { dependencies: { parameters: [fakeRole, 'seed'] } }
        ),
        ['u_seed']
    )
    const fakeTexRole = { toString: () => 'overlay' }
    assert.deepEqual(
        dependencyTextures(
            { bindings: { textures: { overlay: 'tex_overlay' } } },
            { dependencies: { resources: [fakeTexRole, 'overlay'] } }
        ),
        ['tex_overlay']
    )
})

test('program-camera.js rejects sparse vector arrays under Array.prototype pollution', () => {
    const lifecycle = programCameraProvider.create()
    const validUniforms = {
        viewMatrix: new Float32Array(16),
        projectionMatrix: new Float32Array(16),
        inverseViewProjection: new Float32Array(16),
        viewPosition: [0, 0, 5],
        viewNear: 0.1,
        viewFar: 1000,
        viewTanHalfFov: 0.5,
        viewOrthoHeight: 2,
    }

    withArrayPrototypePollution('1', 0, () => {
        const sparsePos = [0, , 5]
        assert.throws(
            () => lifecycle.onUpdate({ uniforms: { ...validUniforms, viewPosition: sparsePos } }),
            /ERR_PORTABLE_EXECUTION_CAPABILITY/
        )
    })
})

test('worm-overlay.js requires own context, host, and cache fields in drawWormOverlay', async () => {
    const recipe = WORM_OVERLAY_RECIPES.strayHair
    let created = 0
    const drawnSources = []
    const makeCanvas = () => {
        created++
        return {
            getContext: () => ({
                clearRect() {},
                beginPath() {},
                moveTo() {},
                lineTo() {},
                stroke() {},
                drawImage(source) { drawnSources.push(source) },
            }),
        }
    }
    class ContextWithProtoMethods {
        updateTexture(tex, source) {
            drawnSources.push(source)
        }
        isCancelled() {
            return false
        }
    }
    class HostWithProtoCreateCanvas {
        createCanvas() {
            return makeCanvas()
        }
    }

    const protoCtx = Object.assign(new ContextWithProtoMethods(), {
        width: 8,
        height: 8,
        params: {},
        fullResolution: [16, 16],
        tileOffset: [0, 0],
    })
    const protoHost = new HostWithProtoCreateCanvas()
    const protoCache = Object.create({ key: '16x16|1|0.5', canvas: { leaked: true } })
    await drawWormOverlay(recipe, { seed: 'seed' }, 'tex', protoCtx, protoHost, protoCache)
    assert.ok(created > 0, 'class-instance host.createCanvas must be called')
    assert.ok(drawnSources.length > 0, 'class-instance context.updateTexture must be called')
    assert.ok(drawnSources.every(s => !s?.leaked), 'inherited cache entry must not be reused')
    assert.equal(Object.hasOwn(protoCache, 'canvas'), true)

    // Inherited data fields on context are still refused.
    const baseDataCtx = { width: 8, height: 8, params: {} }
    await assert.rejects(
        () => drawWormOverlay(recipe, { seed: 'seed' }, 'tex', Object.assign(Object.create(baseDataCtx), { updateTexture() {} }), protoHost),
        /width/
    )

    // Array host is still rejected and falls back to defaultCreateCanvas.
    const prevDoc = globalThis.document
    let defaultCreated = 0
    globalThis.document = {
        createElement: () => {
            defaultCreated++
            return makeCanvas()
        },
    }
    try {
        const arrayHost = Object.assign([], { createCanvas() { throw new Error('array host.createCanvas must not be called') } })
        await drawWormOverlay(recipe, { seed: 'seed' }, 'tex', Object.assign(new ContextWithProtoMethods(), { width: 8, height: 8, params: {} }), arrayHost)
        assert.ok(defaultCreated > 0)
    } finally {
        if (prevDoc === undefined) delete globalThis.document
        else globalThis.document = prevDoc
    }
})

test('dimension-percent.js rejects array options in parseDimensionPercent', () => {
    const arrayOpts = Object.assign([], { allowZero: true })
    assert.equal(parseDimensionPercent('0%', arrayOpts), null)
    assert.equal(parseDimensionPercent('0%', { allowZero: true }), 0)
})

test('display-p3-conversion.js rejects array options in presentDisplayP3 and exportDisplayP3', () => {
    const unclampedOpts = Object.assign([], { clampToSrgb: false })
    assert.deepEqual(
        presentDisplayP3([2, 0, 0, 1], unclampedOpts),
        presentDisplayP3([2, 0, 0, 1])
    )

    const exportArrayOpts = Object.assign([], { clampToSrgb: false, alphaMode: 'opaque' })
    const fromArrayOpts = exportDisplayP3([0.5, 0, 0, 0.5], exportArrayOpts)
    const fromDefault = exportDisplayP3([0.5, 0, 0, 0.5])
    assert.deepEqual(fromArrayOpts, fromDefault)
    assert.equal(fromArrayOpts[3], 0.5)
})
