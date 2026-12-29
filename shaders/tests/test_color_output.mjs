// The wide-gamut support checks of shaders/src/runtime/color-output.js, each with
// a stub of the browser behavior it reads.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
    COLOR_OUTPUTS, DISPLAY_P3, SRGB, configureWebGL2Canvas, configureWebGL2ColorOutput,
    configureWebGPUCanvas, configureWebGPUColorOutput, displaySupportsP3, gamutQuery, refuseScreenOutput,
    resolveColorOutput, restoreWebGL2Canvas, webgpuConfiguredColorSpace,
} from '../src/runtime/color-output.js'

const display = matches => ({ matchMedia: query => ({ media: query, matches: query === '(color-gamut: p3)' && matches }) })

const deniedDisplay = { get matchMedia() { throw new Error('display unavailable') } }

test('display support falls back when reading matchMedia is denied', () => {
    assert.equal(displaySupportsP3(deniedDisplay), false)
    assert.equal(resolveColorOutput({ requested: DISPLAY_P3, env: deniedDisplay }), SRGB)
})

test('gamut observation falls back when reading matchMedia is denied', () => {
    assert.equal(gamutQuery(deniedDisplay), null)
    assert.equal(gamutQuery(display(true)).matches, true)
})

test('WebGPU color readback falls back when accessing getConfiguration throws', () => {
    const lost = { get getConfiguration() { throw new Error('lost context') } }
    assert.equal(webgpuConfiguredColorSpace(lost), SRGB)
})

// A WebGPU context that keeps the members it knows and drops the others, as WebIDL does.
function webgpuContext({ knowsColorSpace = true, acceptsP3 = true, hasGetConfiguration = true } = {}) {
    const configures = []
    let current = null
    const context = {
        configures,
        configure(configuration) {
            configures.push(configuration)
            const kept = { ...configuration }
            if (!knowsColorSpace) delete kept.colorSpace
            else if (kept.colorSpace === DISPLAY_P3 && !acceptsP3) throw new TypeError('unsupported color space')
            else kept.colorSpace ??= SRGB
            current = kept
        },
    }
    if (hasGetConfiguration) context.getConfiguration = () => current
    return context
}

test('WebGPU rejects invalid canvas usage before combining P3 flags', () => {
    const options = { requested: DISPLAY_P3, env: display(true) }
    for (const usage of [NaN, Infinity, -1, 1.5, 2 ** 32]) {
        const context = webgpuContext()
        const config = { format: 'bgra8unorm', usage }
        assert.equal(configureWebGPUCanvas(context, config, options).colorOutput, SRGB)
        assert.deepEqual(context.configures, [config])
    }
})

test('extended presentation requires a float P3 canvas and verified extended tone mapping', () => {
    const base = { format: 'bgra8unorm' }
    const options = { requested: DISPLAY_P3, env: display(true), toneMapping: 'extended' }
    for (const behavior of ['accept', 'ignore', 'reject', 'wrong format', 'no P3']) {
        const context = webgpuContext({ acceptsP3: behavior !== 'no P3' })
        const configure = context.configure
        context.configure = config => {
            if (config.toneMapping?.mode === 'extended') {
                if (behavior === 'reject') throw new TypeError()
                if (behavior === 'ignore') return configure({ ...config, toneMapping: undefined })
                if (behavior === 'wrong format') return configure({ ...config, format: base.format })
            }
            configure(config)
        }
        const { configuration, colorOutput } = configureWebGPUCanvas(context, base, options)
        assert.equal(colorOutput, behavior === 'no P3' ? SRGB : DISPLAY_P3)
        assert.equal(configuration.toneMapping?.mode ?? 'standard', behavior === 'accept' ? 'extended' : 'standard')
        assert.equal(context.getConfiguration().toneMapping?.mode, configuration.toneMapping?.mode)
    }
    assert.equal(configureWebGPUCanvas(webgpuContext(), base, { ...options, env: display(false) }).configuration, base)
})

test('a P3 color space with an 8-bit canvas falls back to the original configuration', () => {
    const base = { format: 'bgra8unorm' }
    for (const toneMapping of ['standard', 'extended']) {
        const context = webgpuContext()
        const read = context.getConfiguration
        context.getConfiguration = () => ({ ...read(), format: base.format })
        const result = configureWebGPUCanvas(context, base, { requested: DISPLAY_P3, env: display(true), toneMapping })
        assert.equal(result.colorOutput, SRGB)
        assert.equal(result.configuration, base)
        assert.equal(context.configures.at(-1), base)
        assert.equal(context.getConfiguration().colorSpace, SRGB)
    }
})

// A WebGL2 context with or without drawingBufferColorSpace.
function webgl2Context({ hasProperty = true, acceptsP3 = true } = {}) {
    if (!hasProperty) return {}
    let space = SRGB
    return {
        get drawingBufferColorSpace() { return space },
        set drawingBufferColorSpace(value) { if (value === SRGB || (value === DISPLAY_P3 && acceptsP3)) space = value },
    }
}

const configuration = { device: {}, format: 'bgra8unorm', alphaMode: 'premultiplied' }

test('the outputs are srgb and display-p3', () => {
    assert.deepEqual(COLOR_OUTPUTS, ['srgb', 'display-p3'])
})

test('the display check reads the color-gamut media query, and fails closed', () => {
    assert.equal(displaySupportsP3(display(true)), true)
    assert.equal(displaySupportsP3(display(false)), false)
    assert.equal(displaySupportsP3({}), false, 'no matchMedia')
    assert.equal(displaySupportsP3({ matchMedia: () => { throw new Error('denied') } }), false)
    assert.equal(displaySupportsP3(undefined), false)
})

test('WebGPU reports display-p3 only when the configuration reads it back', () => {
    const context = webgpuContext()
    assert.equal(configureWebGPUColorOutput(context, configuration), DISPLAY_P3)
    assert.deepEqual(context.configures.at(-1), { ...configuration, colorSpace: DISPLAY_P3, toneMapping: { mode: 'standard' } })
    assert.equal(webgpuConfiguredColorSpace(context), DISPLAY_P3)
})

test('WebGPU falls back to srgb when the browser drops the unknown colorSpace member', () => {
    const context = webgpuContext({ knowsColorSpace: false })
    assert.equal(configureWebGPUColorOutput(context, configuration), SRGB)
    assert.equal(context.configures.length, 2, 'the context is configured again')
    assert.equal(context.configures.at(-1).colorSpace, SRGB)
})

test('WebGPU falls back to srgb when configure() refuses display-p3', () => {
    const context = webgpuContext({ acceptsP3: false })
    assert.equal(configureWebGPUColorOutput(context, configuration), SRGB)
    assert.equal(context.configures.at(-1).colorSpace, SRGB, 'the context is configured in srgb')
    assert.equal(webgpuConfiguredColorSpace(context), SRGB)
    assert.equal(resolveColorOutput({ requested: DISPLAY_P3, backend: 'webgpu', env: display(true), context: webgpuContext({ acceptsP3: false }), configuration }), SRGB)
})

test('WebGPU without getConfiguration() counts as unsupported', () => {
    const context = webgpuContext({ hasGetConfiguration: false })
    assert.equal(webgpuConfiguredColorSpace(context), SRGB)
    assert.equal(configureWebGPUColorOutput(context, configuration), SRGB)
    assert.equal(webgpuConfiguredColorSpace({ getConfiguration: () => { throw new Error('lost') } }), SRGB)
    assert.equal(webgpuConfiguredColorSpace({ getConfiguration: () => null }), SRGB)
})

test('WebGL2 reports display-p3 only when the drawing buffer reads it back', () => {
    const gl = webgl2Context()
    assert.equal(configureWebGL2ColorOutput(gl), DISPLAY_P3)
    assert.equal(gl.drawingBufferColorSpace, DISPLAY_P3)
    assert.equal(configureWebGL2ColorOutput(webgl2Context({ acceptsP3: false })), SRGB, 'the value is not taken')
})

test('WebGL2 without drawingBufferColorSpace is not given a plain property', () => {
    const gl = webgl2Context({ hasProperty: false })
    assert.equal(configureWebGL2ColorOutput(gl), SRGB)
    assert.equal('drawingBufferColorSpace' in gl, false)
    assert.equal(configureWebGL2ColorOutput(null), SRGB)
    const throwing = { get drawingBufferColorSpace() { return SRGB }, set drawingBufferColorSpace(_) { throw new TypeError('read-only') } }
    assert.equal(configureWebGL2ColorOutput(throwing), SRGB)
})

test('the resolved output is display-p3 only when it is requested and every check passes', () => {
    assert.equal(resolveColorOutput({ backend: 'webgl2', env: display(true), gl: webgl2Context() }), SRGB, 'srgb is the default')
    assert.equal(resolveColorOutput({ requested: SRGB, backend: 'webgl2', env: display(true), gl: webgl2Context() }), SRGB)
    assert.equal(resolveColorOutput({ requested: DISPLAY_P3, backend: 'webgl2', env: display(true), gl: webgl2Context() }), DISPLAY_P3)
    assert.equal(resolveColorOutput({ requested: DISPLAY_P3, backend: 'webgl2', env: display(false), gl: webgl2Context() }), SRGB, 'an sRGB display')
    assert.equal(resolveColorOutput({ requested: DISPLAY_P3, backend: 'webgpu', env: display(true), context: webgpuContext(), configuration }), DISPLAY_P3)
    assert.equal(resolveColorOutput({ requested: DISPLAY_P3, backend: 'webgpu', env: display(true), context: webgpuContext({ knowsColorSpace: false }), configuration }), SRGB)
    assert.equal(resolveColorOutput({ requested: DISPLAY_P3, backend: 'webgpu', env: display(false), context: webgpuContext(), configuration }), SRGB)
    const untouched = webgpuContext()
    resolveColorOutput({ requested: DISPLAY_P3, backend: 'webgpu', env: display(false), context: untouched, configuration })
    assert.equal(untouched.configures.length, 0, 'an sRGB display is not configured for P3')
    assert.equal(resolveColorOutput({ requested: DISPLAY_P3, backend: 'cpu', env: display(true) }), SRGB)
    assert.equal(resolveColorOutput({ requested: 'rec2020', backend: 'webgl2', env: display(true), gl: webgl2Context() }), SRGB, 'only display-p3 asks for wide gamut')
})

test('unreadable WebGPU configure methods fall back to sRGB', () => {
    const context = { get configure() { throw new Error('context lost') } }
    const options = { requested: DISPLAY_P3, env: display(true) }
    assert.equal(configureWebGPUColorOutput(context, configuration), SRGB)
    assert.deepEqual(configureWebGPUCanvas(context, configuration, options), { colorOutput: SRGB, configuration })
    assert.equal(resolveColorOutput({ ...options, backend: 'webgpu', context, configuration }), SRGB)
})

test('WebGPU fallback reuses the configured method with the original receiver', () => {
    for (const configure of [
        ctx => configureWebGPUColorOutput(ctx, configuration),
        ctx => configureWebGPUCanvas(ctx, configuration, { requested: DISPLAY_P3, env: display(true) }).colorOutput,
    ]) {
        let reads = 0
        const calls = []
        const context = {
            get configure() {
                reads++
                return function (config) { calls.push([this, config.colorSpace]) }
            },
        }
        assert.equal(configure(context), SRGB)
        assert.equal(reads, 1)
        assert.equal(calls.length, 2)
        assert.ok(calls.every(([receiver]) => receiver === context))
        assert.equal(calls[0][1], DISPLAY_P3)
    }
})

test('color-output helpers fail closed to srgb on null options, primitive contexts, and invalid WebGPU contexts', () => {
    const p3Env = display(true)

    assert.equal(configureWebGPUColorOutput(null, configuration), SRGB)
    assert.equal(configureWebGPUColorOutput({}, configuration), SRGB)

    const mockCtx = { configure() {} }
    assert.deepEqual(configureWebGPUCanvas(mockCtx, configuration, null), { colorOutput: SRGB, configuration })
    assert.deepEqual(configureWebGPUCanvas(mockCtx, null, { requested: DISPLAY_P3, env: p3Env }), { colorOutput: SRGB, configuration: null })
    assert.deepEqual(configureWebGPUCanvas({}, configuration, { requested: DISPLAY_P3, env: p3Env }), { colorOutput: SRGB, configuration })

    assert.equal(configureWebGL2ColorOutput(42), SRGB)
    assert.equal(configureWebGL2ColorOutput('gl'), SRGB)
    assert.doesNotThrow(() => restoreWebGL2Canvas(42))
    assert.doesNotThrow(() => restoreWebGL2Canvas('gl'))
    assert.equal(configureWebGL2Canvas(null, null), SRGB)
    assert.equal(configureWebGL2Canvas(42, null), SRGB)

    assert.equal(resolveColorOutput(null), SRGB)
    assert.equal(resolveColorOutput({
        requested: DISPLAY_P3,
        backend: 'webgpu',
        env: p3Env,
        context: {},
        configuration: {}
    }), SRGB)
})

test('refuseScreenOutput formats Symbol, null-prototype, and unformattable passIds without TypeError', () => {
    const nullProto = Object.create(null)
    const unformattable = Object.create(null)
    Object.defineProperty(unformattable, Symbol.toStringTag, { get() { throw new Error('no tag') } })

    assert.doesNotThrow(() => refuseScreenOutput(SRGB, Symbol('p')))
    assert.doesNotThrow(() => refuseScreenOutput(SRGB, nullProto))

    for (const [passId, expected] of [
        [Symbol('p'), /Pass Symbol\(p\) writes to screen/],
        [nullProto, /Pass \[object Object\] writes to screen/],
        [unformattable, /Pass \[unformattable\] writes to screen/],
    ]) {
        assert.throws(
            () => refuseScreenOutput(DISPLAY_P3, passId),
            (err) => err instanceof Error && !(err instanceof TypeError) && expected.test(err.message)
        )
    }
})

test('configureWebGL2Canvas and restoreWebGL2Canvas fall back to srgb when lost-context getters throw (GAP-355)', () => {
    const throwingGl = {
        get drawingBufferColorSpace() { throw new Error('context lost') },
        set drawingBufferColorSpace(_) {},
        get drawingBufferFormat() { throw new Error('context lost') },
        getExtension() { throw new Error('context lost') },
        drawingBufferStorage() { throw new Error('context lost') }
    }
    const p3Env = { matchMedia: () => ({ matches: true }) }
    assert.equal(configureWebGL2ColorOutput(throwingGl), SRGB)
    assert.equal(configureWebGL2Canvas(throwingGl, { requested: DISPLAY_P3, env: p3Env }), SRGB)
    assert.equal(configureWebGL2Canvas(throwingGl, { requested: SRGB, env: p3Env }), SRGB)
    assert.doesNotThrow(() => restoreWebGL2Canvas(throwingGl))
})

test('GAP-789: configureWebGPUCanvas, configureWebGL2Canvas, and resolveColorOutput ignore inherited prototype options', () => {
    const p3Env = display(true)
    const gl = webgl2Context()
    const glForCanvas = {
        ...webgl2Context(),
        RGBA16F: 0x881A,
        drawingBufferFormat: 0x881A,
        getExtension: name => name === 'EXT_color_buffer_float' ? {} : null,
        drawingBufferStorage() {},
    }
    const ctx = webgpuContext()

    const inhResolve = resolveColorOutput(Object.create({
        requested: DISPLAY_P3,
        backend: 'webgl2',
        env: p3Env,
        gl,
    }))
    assert.equal(inhResolve, SRGB)
    assert.equal(resolveColorOutput({ requested: DISPLAY_P3, backend: 'webgl2', env: p3Env, gl }), DISPLAY_P3)

    const inhGpu = configureWebGPUCanvas(ctx, configuration, Object.create({ requested: DISPLAY_P3, env: p3Env }))
    assert.equal(inhGpu.colorOutput, SRGB)
    const inhTone = configureWebGPUCanvas(
        webgpuContext(),
        configuration,
        Object.assign(Object.create({ toneMapping: 'extended' }), { requested: DISPLAY_P3, env: p3Env })
    )
    assert.equal(inhTone.colorOutput, DISPLAY_P3)
    assert.equal(inhTone.configuration.toneMapping?.mode, 'standard')
    assert.equal(configureWebGPUCanvas(webgpuContext(), configuration, { requested: DISPLAY_P3, env: p3Env }).colorOutput, DISPLAY_P3)

    const inhGl = configureWebGL2Canvas(glForCanvas, Object.create({ requested: DISPLAY_P3, env: p3Env }))
    assert.equal(inhGl, SRGB)
    const ownGl = {
        drawingBufferColorSpace: SRGB,
        RGBA16F: 0x881A,
        drawingBufferFormat: 0x881A,
        getExtension: name => name === 'EXT_color_buffer_float' ? {} : null,
        drawingBufferStorage() {},
    }
    assert.equal(configureWebGL2Canvas(ownGl, { requested: DISPLAY_P3, env: p3Env }), DISPLAY_P3)
})
