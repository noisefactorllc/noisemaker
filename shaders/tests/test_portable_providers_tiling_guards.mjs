import assert from 'node:assert/strict'
import test from 'node:test'
import { createMediaDimensions } from '../src/portable/providers/media-dimensions.js'
import { programCameraProvider } from '../src/portable/providers/program-camera.js'
import { validateSamplingRadius, validateTilingDeclaration, inferEffectTilingRestrictions } from '../src/portable/tiling-spec.js'
import { toPortablePackage, effectiveLoopLevel } from '../src/portable/definition.js'
import { createCapabilityRegistry, setCapabilityUse } from '../src/portable/capabilities.js'
import { instantiatePortableEffect } from '../src/portable/instantiate.js'

test('media dimensions reported before initialization survive initialization', () => {
    const hooks = createMediaDimensions({ uniforms: { size: 'imageSize' } })
    const effect = {}
    hooks.methods.setMediaDimensions.call(effect, 1080, 720)
    hooks.onInit.call(effect)
    assert.deepEqual(hooks.onUpdate.call(effect).imageSize, [1080, 720])
    for (const bad of [0, -1, NaN, Infinity]) {
        hooks.methods.setMediaDimensions.call(effect, bad, 480)
        assert.deepEqual(hooks.onUpdate.call(effect).imageSize, [1, 480])
    }
})

test('an invalid starting depth cannot disable sampling radius validation', () => {
    for (const depth of [NaN, -1, 0.5, -Infinity]) {
        const result = validateSamplingRadius({ sum: [1] }, null, 'radius', depth)
        assert.deepEqual(result.map(d => [d.code, d.path]), [['invalid-value', 'radius']])
    }
})

test('matching malformed viewport dimensions do not prove a complete write', () => {
    const restricted = width => inferEffectTilingRestrictions({
        textures: { work: { width, height: 10 } },
        passes: [{ outputs: { out: 'work' }, viewport: { width, height: 10 } }],
    }).requiresNone
    for (const multiply of [Infinity, -Infinity, NaN]) {
        assert.equal(restricted({ param: 'size', multiply }), true)
    }
    assert.equal(restricted([NaN]), true)
    assert.equal(restricted(new Array(1)), true)
    assert.equal(restricted({ param: 'size', multiply: 2 }), false)
})

test('viewport dimensions cannot establish full coverage with an invalid extent', () => {
    const restrictions = (width, height) => inferEffectTilingRestrictions({
        textures: { work: { width, height } },
        passes: [{ outputs: { out: 'work' }, viewport: { width, height } }],
    })
    for (const bad of [0, -1, Infinity, NaN]) {
        assert.equal(restrictions(bad, 20).requiresNone, true)
        assert.equal(restrictions(24, bad).requiresNone, true)
    }
    assert.equal(restrictions(24, 20).requiresNone, false)
    assert.equal(restrictions('screen', '100%').requiresNone, false)
})

test('media dimensions fall back when they cannot bind as positive finite float32 values', () => {
    const hooks = createMediaDimensions({ uniforms: { size: 'imageSize' } })
    const effect = {}
    hooks.methods.setMediaDimensions.call(effect, Number.MAX_VALUE, Number.MIN_VALUE)
    assert.deepEqual(hooks.onUpdate.call(effect), { imageSize: [1, 1] })
})

test('createMediaDimensions requires own uniforms/size and never mutates prototype state', () => {
    assert.throws(
        () => createMediaDimensions(Object.create({ uniforms: { size: 'u_size' } })),
        TypeError
    )
    assert.throws(
        () => createMediaDimensions({ uniforms: Object.create({ size: 'u_size' }) }),
        TypeError
    )

    const lifecycle = createMediaDimensions({ uniforms: { size: 'u_size' } })
    const protoState = { imageWidth: 640, imageHeight: 480 }
    const receiver = Object.create({ state: protoState })

    // onUpdate must ignore prototype state
    assert.deepEqual(lifecycle.onUpdate.call(receiver), { u_size: [1, 1] })

    // onInit and setMediaDimensions must allocate own state instead of mutating protoState
    lifecycle.onInit.call(receiver)
    assert.equal(Object.hasOwn(receiver, 'state'), true)
    assert.deepEqual(protoState, { imageWidth: 640, imageHeight: 480 })

    const receiver2 = Object.create({ state: protoState })
    lifecycle.methods.setMediaDimensions.call(receiver2, 1920, 1080)
    assert.equal(Object.hasOwn(receiver2, 'state'), true)
    assert.deepEqual(protoState, { imageWidth: 640, imageHeight: 480 })
    assert.deepEqual(lifecycle.onUpdate.call(receiver2), { u_size: [1920, 1080] })
})

test('createMediaDimensions keeps the latest host size across pipeline initialization', () => {
    const lifecycle = createMediaDimensions({ uniforms: { size: 'u_size' } })
    const effect = { state: { frame: 7 } }
    lifecycle.methods.setMediaDimensions.call(effect, 1080, 1920)
    lifecycle.onInit.call(effect)
    assert.deepEqual(lifecycle.onUpdate.call(effect), { u_size: [1080, 1920] })

    lifecycle.methods.setMediaDimensions.call(effect, 640, 360)
    lifecycle.onInit.call(effect)
    assert.deepEqual(lifecycle.onUpdate.call(effect), { u_size: [640, 360] })
    assert.equal(effect.state.frame, 7)

    const other = { state: Object.create(effect.state) }
    lifecycle.onInit.call(other)
    assert.deepEqual({ ...other.state }, { imageWidth: 1, imageHeight: 1 })
    assert.deepEqual(lifecycle.onUpdate.call(other), { u_size: [1, 1] })
})

test('programCameraProvider ignores prototype uniforms/entries and rejects DataView and BigInt typed arrays', () => {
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

    assert.doesNotThrow(() => lifecycle.onUpdate({ uniforms: validUniforms }))
    assert.throws(() => lifecycle.onUpdate(Object.create({ uniforms: validUniforms })), /ERR_PORTABLE_EXECUTION_CAPABILITY/)
    assert.throws(() => lifecycle.onUpdate({ uniforms: Object.create(validUniforms) }), /ERR_PORTABLE_EXECUTION_CAPABILITY/)
    assert.throws(() => lifecycle.onUpdate({
        uniforms: { ...validUniforms, viewMatrix: new BigInt64Array(16) }
    }), /ERR_PORTABLE_EXECUTION_CAPABILITY/)
    assert.throws(() => lifecycle.onUpdate({
        uniforms: { ...validUniforms, viewMatrix: new DataView(new ArrayBuffer(64)) }
    }), /ERR_PORTABLE_EXECUTION_CAPABILITY/)
})

test('tiling-spec ignores inherited definition/pass fields and skips non-record keyed passes', () => {
    const inheritedDef = Object.create({
        tiling: 'overlap',
        tilingReason: 'should not leak',
        samplingRadius: 4,
    })
    assert.deepEqual(validateTilingDeclaration(inheritedDef), [])

    const inheritedStateDef = Object.create({
        textures: { buf: { persistent: true } },
        externalMesh: 'hostMesh',
        passes: [{ drawMode: 'points', inputs: { a: 'feedback' } }],
    })
    assert.deepEqual(inferEffectTilingRestrictions(inheritedStateDef), { requiresNone: false, reasons: [] })

    const inheritedPassField = {
        passes: [Object.create({ drawMode: 'points', inputs: { a: 'feedback' } })],
    }
    assert.deepEqual(inferEffectTilingRestrictions(inheritedPassField), { requiresNone: false, reasons: [] })

    // Keyed passes with non-record entries (null / string) must not crash or trigger false restrictions
    assert.deepEqual(
        inferEffectTilingRestrictions({ passes: { main: null, extra: 'bad' } }),
        { requiresNone: false, reasons: [] }
    )
})

test('definition toPortablePackage and effectiveLoopLevel require own properties', () => {
    const inheritedPass = Object.create({ name: 'main' })
    assert.throws(() => toPortablePackage({ name: 'fx', passes: [inheritedPass] }), RangeError)

    assert.equal(effectiveLoopLevel(Object.create({ loopLevel: 'exact' })), 'noise')
    assert.equal(effectiveLoopLevel({ loopLevel: 'exact' }), 'exact')
})

test('capabilities registry/setCapabilityUse require own fields and instantiate restores own null fallbacks', () => {
    const registry = createCapabilityRegistry()
    const descriptor = {
        id: 'example/null-fallback',
        version: 1,
        description: 'Checks own null fallback on uniform and options',
        bindings: { parameters: { size: { types: ['vec2'], required: true } } },
        dependencies: { parameters: [], resources: [] },
    }

    assert.throws(
        () => registry.register(Object.create({
            id: descriptor.id,
            version: 1,
            descriptor,
            create: () => ({}),
        })),
        (err) => Array.isArray(err?.diagnostics) && err.diagnostics.length > 0
    )
    assert.throws(
        () => registry.register(Object.assign(Object.create({
            id: descriptor.id,
            version: 1,
            create: () => ({}),
        }), { descriptor })),
        (err) => Array.isArray(err?.diagnostics) &&
            err.diagnostics.some(d => d.code === 'invalid-descriptor') &&
            !err.diagnostics.some(d => d.code === 'invalid-provider')
    )
    class ClassCapabilityProvider {
        create() {
            return { methods: {} }
        }
    }
    const classProvider = Object.assign(new ClassCapabilityProvider(), {
        id: 'example/class-provider',
        version: 1,
        descriptor: { ...descriptor, id: 'example/class-provider' },
    })
    assert.equal(registry.register(classProvider).id, 'example/class-provider')

    assert.throws(
        () => setCapabilityUse({}, Object.create({ dependencies: ['seed'] })),
        TypeError
    )

    let seenInput = null
    registry.register({
        id: descriptor.id,
        version: 1,
        descriptor,
        create(input) {
            seenInput = input
            return {}
        },
    })

    const declaration = {
        id: descriptor.id,
        version: 1,
        options: null,
        bindings: { parameters: { size: 'imgSize' } },
    }
    const packageData = {
        definition: {
            name: 'nullFallbackFx',
            globals: { imgSize: { type: 'vec2', uniform: null, default: [1, 1] } },
            passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
            capabilities: [declaration],
        },
    }
    instantiatePortableEffect(packageData, { capabilities: registry })

    assert.equal(declaration.options, null)
    assert.deepEqual(seenInput.options, {})
    assert.deepEqual(seenInput.uniforms, { size: 'imgSize' })
    declaration.options = false
    assert.throws(() => instantiatePortableEffect(packageData, { capabilities: registry }),
        err => err.diagnostics.some(d => d.path === 'capabilities.0.options' && d.code === 'invalid-value'))
})
