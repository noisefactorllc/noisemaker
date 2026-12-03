import { installPerformanceInstrumentation, observeEffectInitialization } from './portable-performance-browser.js'
import { readPresentedCanvas } from './portable-presented-canvas.js'

const requireValue = (condition, message) => { if (!condition) throw new Error(message) }
const average = values => values.reduce((a, b) => a + b, 0) / values.length

/** One isolated legacy-source case. Source and fixture routing belong to the runner. */
export async function startPerformanceCase({ baseUrl, effectId, renderCase, backendName, warmupFrames = 10, measuredFrames = 30 }) {
    const instrumentation = installPerformanceInstrumentation()
    const started = performance.now(), images = [], initializations = new Map()
    let renderer, backend, originalPresent, originalExecute, observe = false, capture, targetPasses = 0, presentations = 0, disposed = false
    const canvas = document.createElement('canvas')
    const [width, height] = renderCase.resolution
    canvas.width = width; canvas.height = height
    document.body.append(canvas)
    const sync = async () => {
        if (backend.device) await backend.device.queue.onSubmittedWorkDone()
        else backend.gl.finish()
    }
    const cleanup = async () => {
        if (disposed) return
        disposed = true
        if (backend) {
            if (originalPresent) backend.present = originalPresent
            if (originalExecute) backend.executePass = originalExecute
        }
        try { if (renderer) await renderer.dispose() }
        finally {
            try { await instrumentation.dispose() }
            finally { images.forEach(image => image.close()); canvas.remove() }
        }
    }
    try {
        const engine = await import(baseUrl + '/shaders/src/index.js')
        renderer = new engine.CanvasRenderer({ canvas, width, height, basePath: baseUrl + '/shaders', preferWebGPU: backendName === 'webgpu' })
        await renderer.loadManifest()
        const loadStarted = performance.now()
        const loaded = await renderer.loadEffects(renderCase.effects)
        requireValue(!loaded.failed?.length, 'Case definitions did not load')
        const loadRegisterMs = performance.now() - loadStarted
        for (const effect of loaded) {
            initializations.set(effect.namespace + '/' + effect.name, observeEffectInitialization(effect.instance, engine.Effect.prototype))
        }
        renderer.setLoopDuration(renderCase.timeline?.loopSeconds ?? 10)
        if (renderCase.audio === 'ramps') {
            const audio = renderer.setAudioState()
            audio.waveform.set(Float32Array.from({ length: 128 }, (_, i) => i / 127))
            audio.spectrum.set(Float32Array.from({ length: 128 }, (_, i) => (127 - i) / 127))
        }
        const midi = renderCase.midiMessages?.length || renderCase.midiInputs?.length ? renderer.setMidiState() : null
        if (renderCase.midiInputs?.length) {
            const now = Date.now
            Date.now = () => 0
            try {
                for (const input of renderCase.midiInputs) for (const note of input.notes) {
                    midi.handleMessage(new Uint8Array([0x90 | (note.channel - 1), note.key, note.velocity]))
                }
            } finally { Date.now = now }
        }
        await renderer.compile(renderCase.dsl)
        renderer.stop()
        requireValue(!renderer.isScene, 'stepFrame measurement requires a non-scene catalog case')
        await renderer.pipeline.whenAsyncInitsSettled()
        backend = renderer.pipeline.backend
        requireValue(backend.getName().toLowerCase() === backendName, 'Requested performance backend was not created')
        originalPresent = backend.present
        originalExecute = backend.executePass
        backend.present = function (...args) {
            const result = originalPresent.apply(this, args)
            presentations++
            if (observe) capture = readPresentedCanvas(canvas)
            return result
        }
        backend.executePass = function (pass, ...args) {
            const result = originalExecute.call(this, pass, ...args)
            if (globalThis.matchesPerformanceTarget(pass, effectId)) targetPasses++
            return result
        }
        await renderer.render(0)
        const upload = (texture, source) => {
            const passes = renderer.pipeline.graph.passes.filter(pass => globalThis.matchesPerformanceTarget(pass, texture.effect) &&
                typeof pass.inputs?.[texture.uniform] === 'string')
            requireValue(passes.length, 'Texture input has no executing binding')
            for (const pass of passes) renderer.updateTextureFromSource(pass.inputs[texture.uniform], source, { flipY: false })
        }
        for (const texture of renderCase.textureInputs ?? []) {
            const source = document.createElement('canvas')
            source.width = texture.width; source.height = texture.height
            source.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(texture.data), texture.width, texture.height), 0, 0)
            upload(texture, source)
        }
        for (const image of renderCase.imageInputs ?? []) {
            const response = await fetch(baseUrl + '/' + image.path)
            requireValue(response.ok, 'Image input failed to load')
            const source = await createImageBitmap(await response.blob())
            images.push(source)
            upload(image, source)
        }
        for (const mesh of renderCase.meshInputs ?? []) {
            const loaded = await renderer.loadOBJFromURL(baseUrl + '/' + mesh.path, mesh.mesh)
            requireValue(loaded.success && loaded.vertexCount, 'Mesh input failed to load')
        }
        for (const message of renderCase.midiMessages ?? []) midi.handleMessage(new Uint8Array(message.data))
        await renderer.render(0)
        await renderer.pipeline.whenAsyncInitsSettled()
        // Timed fixtures may intentionally present black at frame zero. Prime
        // their declared timeline before requiring meaningful measured output.
        const timelineFrames = renderCase.timeline?.frames?.at(-1) ?? 0
        for (let frame = 1; frame <= timelineFrames; frame++) { await renderer.stepFrame(); await sync() }
        await sync()
        const startupMs = performance.now() - started
        // Pixel readback and stability checks verify the result after startup.
        // They must not inflate the measured startup cost or its regression bar.
        observe = true
        await renderer.stepFrame()
        await sync()
        if (renderCase.settleMs) {
            const deadline = performance.now() + renderCase.settleMs
            let settled = false
            while (performance.now() < deadline) {
                const previous = capture
                await new Promise(resolve => setTimeout(resolve, 250))
                await renderer.render(0)
                await sync()
                if (previous && capture && previous.data.every((value, i) => value === capture.data[i])) { settled = true; break }
            }
            requireValue(settled, 'Overlay did not settle')
        }
        await sync()
        requireValue(capture && capture.data.some((value, i) => i % 4 !== 3 && value !== 0), 'The performance case has blank presented output')
        requireValue(targetPasses > 0 && presentations > 0, 'The target effect did not execute and present')
        observe = false
        for (let i = 0; i < warmupFrames; i++) { await renderer.stepFrame(); await sync() }
        const identityCanvas = document.createElement('canvas'), gl = identityCanvas.getContext('webgl2')
        const extension = gl.getExtension('WEBGL_debug_renderer_info')
        const gpu = gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)
        gl.getExtension('WEBGL_lose_context').loseContext()
        requireValue(!/swiftshader|llvmpipe|lavapipe|software/i.test(gpu), 'A hardware GPU is required')
        const initialResources = instrumentation.snapshot()
        const initialization = initializations.get(effectId) ?? []
        const metadata = { backend: backendName, gpu,
            webgpuAdapter: backendName === 'webgpu' ? instrumentation.adapterInfo(backend.device) : null,
            startupMs, loadRegisterMs, timelineFrames,
            overlayInitMs: initialization.length ? initialization.reduce((total, value) => total + value.ms, 0) : null,
            overlayInitCalls: initialization.length, initializationHooks: initialization.map(value => value.hook), initialResources }
        return {
            metadata,
            async measureFrameTiming() {
                const submission = [], wall = []
                for (let i = 0; i < measuredFrames; i++) {
                    const start = performance.now()
                    await renderer.stepFrame()
                    submission.push(performance.now() - start)
                    await sync()
                    wall.push(performance.now() - start)
                }
                return { frameSubmissionWallMs: average(submission), frameWallMs: average(wall),
                    framesPerSecond: 1000 / average(wall), measuredFrames, resources: instrumentation.snapshot() }
            },
            async measureGpuTiming() {
                const gpuTimes = []
                // Query/readback overhead is outside the CPU and frame-rate pass.
                for (let i = 0; i < measuredFrames; i++) {
                    instrumentation.beginFrame(backend)
                    await renderer.stepFrame()
                    const result = await instrumentation.endFrame()
                    gpuTimes.push(result.gpuMs)
                }
                return { frameGpuMs: average(gpuTimes) }
            },
            async measureAllocations() {
                const before = instrumentation.snapshot()
                for (let i = 0; i < measuredFrames; i++) { await renderer.stepFrame(); await sync() }
                const after = instrumentation.snapshot()
                return { textureAllocations: after.textureAllocations - before.textureAllocations,
                    bufferAllocations: after.bufferAllocations - before.bufferAllocations,
                    renderbufferAllocations: after.renderbufferAllocations - before.renderbufferAllocations,
                    resources: after }
            },
            async finish() {
                try {
                    observe = true
                    capture = null
                    await renderer.stepFrame()
                    await sync()
                    requireValue(capture && capture.data.some((value, i) => i % 4 !== 3 && value !== 0), 'Final presented output is blank')
                    return { targetPasses, presentations }
                } finally { await cleanup() }
            },
            dispose: cleanup,
        }
    } catch (error) {
        await cleanup()
        throw error
    }
}
