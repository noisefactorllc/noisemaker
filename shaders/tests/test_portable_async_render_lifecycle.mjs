import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { before, after, test } from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { validatePresentedFrame } from './portable-presented-frames.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
let browser, baseUrl, releaseServer
before(async () => {
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    releaseServer = harness.releaseServer
    const effectsDir = process.env.SHADE_EFFECTS_DIR
    if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
    baseUrl = await harness.acquireServer(0, root, effectsDir)
    browser = await launchShaderTestBrowser()
})
after(async () => {
    try { await browser?.close() }
    finally { if (releaseServer) await releaseServer() }
})

for (const backend of ['webgl2', 'webgpu']) {
    test(`${backend}: cancelled Portable initialization cannot overwrite presented pixels after parameter, resize, recompile or disposal`, { timeout: 60000 }, async () => {
        const page = await browser.newPage()
        const errors = []
        const deadline = setTimeout(() => { void page.close().catch(() => {}) }, 55000)
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => {
            if (['error', 'warning'].includes(message.type()) && !isReadbackPerformanceWarning(message.type(), message.text())) errors.push(message.text())
        })
        try {
            await page.goto(`${baseUrl}/shaders/tests/blank.html`)
            const result = await page.evaluate(async ({ backend, baseUrl }) => {
                const { CanvasRenderer, createCapabilityRegistry } = await import(`${baseUrl}/shaders/src/index.js`)
                const { readPresentedCanvas } = await import(`${baseUrl}/shaders/tests/portable-presented-canvas.js`)
                const { checkPresentedTextureFinite } = await import(`${baseUrl}/shaders/tests/portable-presented-finite.js`)
                const registry = createCapabilityRegistry()
                const renderers = [], frames = [], cancellations = [], lifetimes = new Set(), gates = []
                let nextGate, gpu
                function holdNext() {
                    const gate = {}
                    gate.started = new Promise(resolve => { gate.start = resolve })
                    gate.blocked = new Promise(resolve => { gate.release = resolve })
                    gate.completed = new Promise(resolve => { gate.finish = resolve })
                    gates.push(gate)
                    nextGate = gate
                    return gate
                }
                registry.register({
                    id: 'test/delayed-texture', version: 1,
                    descriptor: { id: 'test/delayed-texture', version: 1,
                        bindings: { parameters: { tint: { types: ['vec3'], required: true } }, textures: { target: { required: true } } },
                        dependencies: { parameters: ['tint'], resources: ['target'] }, uploadOrientation: 'none' },
                    create({ bindings }) {
                        return { async asyncInit(context) {
                            lifetimes.add(context.lifetimeSignal)
                            const gate = nextGate
                            nextGate = null
                            if (gate) {
                                gate.context = context
                                gate.start()
                                await gate.blocked
                            }
                            try {
                                const canvas = document.createElement('canvas')
                                canvas.width = context.width; canvas.height = context.height
                                const drawing = canvas.getContext('2d')
                                const tint = context.params.tint
                                drawing.fillStyle = `rgb(${tint.map(value => Math.round(value * 255)).join(',')})`
                                drawing.fillRect(0, 0, canvas.width, canvas.height)
                                // Intentionally attempt the late upload: the engine owns cancellation.
                                context.updateTexture(bindings.textures.target, canvas, { orientation: 'none' })
                            } finally { gate?.finish() }
                        } }
                    },
                })
                const definition = {
                    format: 'noisemaker-portable-effect', version: 2, name: 'Delayed texture lifecycle', func: 'delayedTexture', namespace: 'user',
                    globals: { tint: { type: 'vec3', default: [1, 0, 0], uniform: 'tint' } },
                    textures: { overlayTex: { width: 'screen', height: 'screen', format: 'rgba8' } },
                    capabilities: [{ id: 'test/delayed-texture', version: 1,
                        bindings: { parameters: { tint: 'tint' }, textures: { target: 'overlayTex' } } }],
                    passes: { main: { program: 'main', inputs: { overlayTex: 'overlayTex' }, outputs: { fragColor: 'outputTex' } } },
                    shaders: { main: {
                        glsl: '#version 300 es\nprecision highp float;\nuniform sampler2D overlayTex;\nout vec4 fragColor;\nvoid main() { fragColor = texelFetch(overlayTex, ivec2(gl_FragCoord.xy), 0); }',
                        wgsl: '@group(0) @binding(0) var overlayTex: texture_2d<f32>;\n@fragment fn main(@builtin(position) p: vec4<f32>) -> @location(0) vec4<f32> { return textureLoad(overlayTex, vec2<i32>(p.xy), 0); }',
                    } },
                }
                const source = 'search user\ndelayedTexture().write(o0)\nrender(o0)'
                async function create() {
                    const canvas = document.createElement('canvas')
                    canvas.width = 16; canvas.height = 16
                    document.body.append(canvas)
                    const renderer = new CanvasRenderer({ canvas, width: 16, height: 16, basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                    const entry = { canvas, renderer }
                    renderers.push(entry)
                    if (renderers.length === 1) await renderer.registerPortableEffect(definition, { capabilities: registry })
                    await renderer.compile(source)
                    renderer.stop()
                    await renderer.pipeline.whenAsyncInitsSettled()
                    const device = renderer.pipeline.backend
                    if (device.getName().toLowerCase() !== backend) throw new Error('Wrong GPU backend')
                    const info = device.device?.adapterInfo
                    const debug = device.gl?.getExtension('WEBGL_debug_renderer_info')
                    const identity = backend === 'webgl2' ? (debug ? device.gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : '') :
                        (info ? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') : '')
                    if (!identity || /swiftshader|llvmpipe|lavapipe|software|basic render|\bwarp\b/i.test(identity)) throw new Error(`Unqualified GPU: ${identity}`)
                    if (gpu && gpu !== identity) throw new Error('GPU changed between renderer lifetimes')
                    gpu = identity
                    return entry
                }
                async function observe({ canvas, renderer }, name, expected) {
                    const device = renderer.pipeline.backend
                    const original = device.present, execute = device.executePass
                    let capture, finite, presentCount = 0, targetPassCount = 0
                    device.executePass = function (pass, ...args) {
                        const result = execute.call(this, pass, ...args)
                        if (pass.effectKey === 'user.delayedTexture') targetPassCount++
                        return result
                    }
                    device.present = function (...args) {
                        const result = original.apply(this, args)
                        capture = readPresentedCanvas(canvas)
                        finite = checkPresentedTextureFinite(this, args[0])
                        presentCount++
                        return result
                    }
                    try {
                        await renderer.render(0)
                        if (!capture || !finite) throw new Error(`${name}: no presentation`)
                        frames.push({ name, expected, ...capture, presentCount, targetPassCount, finiteSamples: (await finite).samples })
                    } finally { device.present = original; device.executePass = execute }
                }
                async function release(gate, name, lifetimeEnded) {
                    cancellations.push({ name, aborted: gate.context.signal.aborted, lifetimeEnded: gate.context.lifetimeSignal.aborted, expectedLifetimeEnded: lifetimeEnded })
                    gate.release()
                    await gate.completed
                }
                try {
                    const a = await create(), b = await create()
                    await observe(a, 'initial', [255, 0, 0, 255])
                    await observe(b, 'other-initial', [255, 0, 0, 255])
                    let held = holdNext()
                    a.renderer.applyStepParameterValues({ step_0: { tint: [0, 1, 0] } })
                    await held.started
                    await observe(a, 'pending-green-keeps-red', [255, 0, 0, 255])
                    const superseded = new Promise(resolve => held.context.signal.addEventListener('abort', resolve, { once: true }))
                    a.renderer.applyStepParameterValues({ step_0: { tint: [0, 0, 1] } })
                    await superseded
                    await a.renderer.pipeline.whenAsyncInitsSettled()
                    await observe(a, 'blue-replaces-green', [0, 0, 255, 255])
                    await release(held, 'parameter', false)
                    await observe(a, 'late-green-cannot-overwrite-blue', [0, 0, 255, 255])
                    held = holdNext()
                    a.renderer.applyStepParameterValues({ step_0: { tint: [0, 1, 0] } })
                    await held.started
                    a.canvas.width = 32; a.canvas.height = 8
                    a.renderer.resize(32, 8)
                    await a.renderer.pipeline.whenAsyncInitsSettled()
                    await release(held, 'resize', false)
                    await observe(a, 'resize-keeps-current-tint', [0, 255, 0, 255])
                    held = holdNext()
                    a.renderer.applyStepParameterValues({ step_0: { tint: [0, 0, 1] } })
                    await held.started
                    await a.renderer.compile(source)
                    a.renderer.stop()
                    await a.renderer.pipeline.whenAsyncInitsSettled()
                    await release(held, 'recompile', true)
                    await observe(a, 'recompile-cannot-receive-old-blue', [255, 0, 0, 255])
                    held = holdNext()
                    a.renderer.applyStepParameterValues({ step_0: { tint: [0, 1, 0] } })
                    await held.started
                    await a.renderer.dispose()
                    await release(held, 'dispose', true)
                    await observe(b, 'other-survives-cancellation', [255, 0, 0, 255])
                    const next = await create()
                    await observe(next, 'next-lifetime', [255, 0, 0, 255])
                } finally {
                    for (const gate of gates) { gate.release(); if (!gate.context) gate.finish() }
                    for (const { renderer, canvas } of renderers) {
                        try { await renderer.dispose() }
                        finally { canvas.remove() }
                    }
                    await Promise.all(gates.map(gate => gate.completed))
                }
                return { frames, cancellations, gpu, lifetimes: lifetimes.size, allLifetimesEnded: [...lifetimes].every(signal => signal.aborted) }
            }, { backend, baseUrl })
            assert.deepEqual(errors, [], 'Cancelled initialization must not emit browser errors')
            assert.equal(result.frames.length, 9)
            assert.ok(result.gpu)
            assert.ok(result.lifetimes >= 4, 'Recompile and new renderer must create fresh node lifetimes')
            assert.equal(result.allLifetimesEnded, true, 'All provider lifetimes must end on disposal')
            assert.deepEqual(result.cancellations.map(item => item.name), ['parameter', 'resize', 'recompile', 'dispose'])
            for (const cancellation of result.cancellations) {
                assert.equal(cancellation.aborted, true, `${cancellation.name}: old initialization must be cancelled`)
                assert.equal(cancellation.lifetimeEnded, cancellation.expectedLifetimeEnded, `${cancellation.name}: node lifetime differs from regeneration lifetime`)
            }
            for (const frame of result.frames) {
                validatePresentedFrame(frame, [frame.width, frame.height])
                assert.ok(frame.finiteSamples >= frame.width * frame.height * 4)
                assert.ok(frame.data.every((value, index) => value === frame.expected[index % 4]), `${frame.name}: stale initialization changed actual presented pixels`)
            }
        } finally { clearTimeout(deadline); await page.close() }
    })
}
