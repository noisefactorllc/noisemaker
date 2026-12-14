import assert from 'node:assert/strict'
import test from 'node:test'
import { Pipeline } from '../src/runtime/pipeline.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'

/**
 * Create a deferred promise with explicit resolve/reject controls.
 */
function deferred() {
    let resolve, reject
    const promise = new Promise((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

/**
 * Minimal two-pass stateful graph: one simulation step pass writing global_state
 * (ping-pong) and one draw pass writing o0 (presented).
 */
function simGraph() {
    return {
        renderSurface: 'o0',
        textures: {
            global_state: { width: 8, height: 8, format: 'rgba16f', isGlobal: true },
        },
        surfaces: {
            o0: { width: 8, height: 8, format: 'rgba8' },
        },
        passes: [
            {
                id: 'sim_step',
                program: 'sim_step',
                effectKey: 'step_0',
                effectFunc: 'feedback',
                inputs: { stateTex: 'global_state' },
                outputs: { color: 'global_state' },
                uniforms: {},
            },
            {
                id: 'draw_out',
                program: 'draw_out',
                effectKey: 'step_0',
                effectFunc: 'feedback',
                inputs: { stateTex: 'global_state' },
                outputs: { color: 'o0' },
                uniforms: {},
            },
        ],
    }
}

/**
 * Build a minimal Pipeline backed by either a mock WebGPU or WebGL2 backend.
 */
function createSimPipeline({ webgpu = true } = {}) {
    const events = []
    const workGates = []
    let nextReadPixelsPixels = new Uint8Array([1, 2, 3, 4])

    const device = {
        addEventListener() {},
        removeEventListener() {},
        createCommandEncoder: () => ({
            copyTextureToBuffer: () => { events.push({ kind: 'readPixelsCopy' }) },
            finish: () => ({ finished: true }),
        }),
        createBuffer: ({ size }) => ({
            size,
            mapAsync: async () => {},
            getMappedRange: () => {
                const buf = new Uint8Array(size)
                buf.set(nextReadPixelsPixels.subarray(0, Math.min(size, nextReadPixelsPixels.length)))
                return buf.buffer
            },
            unmap() {},
            destroy() {},
        }),
        queue: {
            submit: () => { events.push({ kind: 'submit' }) },
            onSubmittedWorkDone: () => {
                const gate = deferred()
                workGates.push(gate)
                events.push({ kind: 'waitStart', gateIndex: workGates.length - 1 })
                return gate.promise
            },
        },
    }

    if (!globalThis.GPUBufferUsage) {
        globalThis.GPUBufferUsage = { COPY_DST: 0x0008, MAP_READ: 0x0001 }
    }
    if (!globalThis.GPUMapMode) {
        globalThis.GPUMapMode = { READ: 0x0001 }
    }

    let backend
    if (webgpu) {
        backend = new WebGPUBackend(device, null)
        backend.textures.set('o0_read', { handle: {}, width: 1, height: 1, gpuFormat: 'rgba8unorm', rowOrder: 'top-down' })
        backend.textures.set('o0_write', { handle: {}, width: 1, height: 1, gpuFormat: 'rgba8unorm', rowOrder: 'top-down' })
        backend.beginFrame = () => {
            events.push({ kind: 'beginFrame' })
            backend.commandEncoder = device.createCommandEncoder()
        }
        backend.endFrame = () => {
            events.push({ kind: 'endFrame' })
            if (backend.commandEncoder) {
                backend.commandEncoder = null
                device.queue.submit([])
            }
        }
        backend.executePass = (pass, state) => {
            events.push({
                kind: 'pass',
                id: pass.id,
                time: state.globalUniforms.time,
                deltaTime: state.globalUniforms.deltaTime,
                frame: state.globalUniforms.frame,
            })
        }
    } else {
        backend = {
            getName: () => 'WebGL2',
            textures: new Map(),
            beginFrame: () => { events.push({ kind: 'beginFrame' }) },
            endFrame: () => { events.push({ kind: 'endFrame' }) },
            abortFrame: () => { events.push({ kind: 'abortFrame' }) },
            executePass: (pass, state) => {
                events.push({
                    kind: 'pass',
                    id: pass.id,
                    time: state.globalUniforms.time,
                    deltaTime: state.globalUniforms.deltaTime,
                    frame: state.globalUniforms.frame,
                })
            },
            readPixels: () => ({ width: 1, height: 1, data: nextReadPixelsPixels }),
            destroy() {},
        }
    }

    const pipeline = new Pipeline(simGraph(), backend, { width: 8, height: 8 })
    pipeline.surfaces = new Map([
        ['state', { read: 'global_state_read', write: 'global_state_write', currentFrame: 0 }],
        ['o0', { read: 'o0_read', write: 'o0_write', currentFrame: 0 }],
    ])
    pipeline.globalTextures = new Map([
        ['state', { read: 'global_state_read', write: 'global_state_write' }],
    ])
    pipeline._simulation = {
        stepPasses: new Set([0]),
        sceneDrawPasses: new Set(),
        stepSurfaces: new Set(['state']),
        drawSurfaces: new Set(['o0']),
        clearKeys: [],
    }
    pipeline.sinkManager = {
        submit: (presentId) => {
            events.push({ kind: 'present', presentId })
        },
        shouldDeferRender: () => false,
    }
    pipeline.setLoopDuration(10) // 600 steps/loop, jumpLimit = 30
    pipeline.resetSimulation(0)

    return {
        pipeline,
        backend,
        events,
        workGates,
        resolveAllGates: async () => {
            while (workGates.length > 0) {
                const gate = workGates.shift()
                gate.resolve()
                await Promise.resolve()
                await Promise.resolve()
            }
        },
        setPixels: (arr) => { nextReadPixelsPixels = arr },
    }
}

function createStubCanvasRenderer(pipeline) {
    const renderer = Object.create(CanvasRenderer.prototype)
    renderer._pipeline = pipeline
    renderer._isScene = false
    renderer._isContextLost = false
    renderer._isDisposed = false
    renderer._isRunning = false
    renderer._frameCount = 0
    renderer._lastPassCount = 0
    renderer._loopDuration = 10
    renderer._loopStartTime = 0
    renderer._frameTimeBuffer = new Float64Array(60)
    renderer._frameTimeBufferSize = 60
    renderer._frameTimeIndex = 0
    renderer._frameTimeCount = 0
    renderer._fpsFrameCount = 0
    renderer._fpsLastUpdateTime = 0
    renderer._currentFPS = 0
    renderer._lastFrameTime = 0
    renderer._deferredFrameCount = 0
    renderer._lifecycleGeneration = 0
    renderer._simRenderQueue = null
    renderer._renderLoopGeneration = 0
    renderer._animationFrameId = null
    renderer._preflightCamera = () => null
    renderer._onError = null
    renderer._onFrame = null
    renderer._onFPS = null
    return renderer
}

test('WebGL2 multi-step simulation stays synchronous and never uses onSubmittedWorkDone', () => {
    const { pipeline, events, workGates } = createSimPipeline({ webgpu: false })
    const renderer = createStubCanvasRenderer(pipeline)

    renderer.render(0)
    events.length = 0

    // 5 due steps (5/600) on WebGL2
    renderer.render(5 / 600)
    assert.equal(workGates.length, 0, 'WebGL2 must never await onSubmittedWorkDone')
    assert.equal(events.filter(e => e.kind === 'beginFrame').length, 1, 'WebGL2 keeps single frame submission')
    assert.equal(events.filter(e => e.kind === 'endFrame').length, 1)
    assert.equal(events.filter(e => e.kind === 'pass' && e.id === 'sim_step').length, 5)
    assert.equal(events.filter(e => e.kind === 'present').length, 1)
    assert.equal(renderer._frameCount, 2)
})

test('WebGPU single-step simulation keeps synchronous single-submit path', () => {
    const { pipeline, events, workGates } = createSimPipeline({ webgpu: true })
    const renderer = createStubCanvasRenderer(pipeline)

    // Start frame (1 step due): must run synchronously before any await
    renderer.render(0)
    assert.equal(workGates.length, 0, 'single-step start must not await onSubmittedWorkDone')
    assert.equal(events.filter(e => e.kind === 'beginFrame').length, 1)
    assert.equal(events.filter(e => e.kind === 'endFrame').length, 1)
    assert.equal(events.filter(e => e.kind === 'present').length, 1)
    assert.equal(renderer._frameCount, 1)

    events.length = 0
    // Next single step (1/600): must also run synchronously
    renderer.render(1 / 600)
    assert.equal(workGates.length, 0, 'single-step advance must not await onSubmittedWorkDone')
    assert.equal(events.filter(e => e.kind === 'beginFrame').length, 1)
    assert.equal(events.filter(e => e.kind === 'endFrame').length, 1)
    assert.equal(events.filter(e => e.kind === 'present').length, 1)
    assert.equal(renderer._frameCount, 2)
})

test('WebGPU multi-step simulation paces 1 step per submit, matches sync step sequence, and delays present/publish/readPixels until done', async () => {
    // Reference synchronous step sequence via Pipeline.advance()
    const syncRef = createSimPipeline({ webgpu: false })
    syncRef.pipeline.render(0)
    syncRef.events.length = 0
    syncRef.pipeline.render(5 / 600)
    const expectedPasses = syncRef.events.filter(e => e.kind === 'pass')

    // Paced WebGPU path
    const { pipeline, backend, events, workGates } = createSimPipeline({ webgpu: true })
    const renderer = createStubCanvasRenderer(pipeline)

    renderer.render(0)
    events.length = 0
    const surfaceBefore = pipeline.surfaces.get('o0').read

    const renderPromise = renderer.render(5 / 600)

    // Step through each queue gate and verify nothing presents, publishes, or
    // runs readPixels while any of the 5 simulation steps are still pending.
    let readPixelsPromise = null
    let readResolved = false
    let stepGatesChecked = 0
    while (workGates.length > 0) {
        const completedSteps = events.filter(e => e.kind === 'pass' && e.id === 'sim_step').length
        if (completedSteps < 5) {
            stepGatesChecked++
            assert.equal(events.filter(e => e.kind === 'present').length, 0, 'must not present while steps are pending')
            assert.equal(pipeline.surfaces.get('o0').read, surfaceBefore, 'must not publish surface.read while steps are pending')
            assert.equal(renderer._frameCount, 1, 'must not increment _frameCount while steps are pending')
        }

        if (stepGatesChecked === 2 && !readPixelsPromise) {
            readPixelsPromise = backend.readPixels('o0_read').then(px => { readResolved = true; return px })
            await Promise.resolve()
            assert.equal(readResolved, false, 'readPixels must wait while paced steps are pending')
        }

        const gate = workGates.shift()
        gate.resolve()
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
    }
    assert.ok(stepGatesChecked >= 4, `expected at least 4 inter-step wait gates, got ${stepGatesChecked}`)

    await renderPromise
    assert.ok(readPixelsPromise, 'readPixels should have been initiated mid-render')
    await readPixelsPromise
    assert.equal(readResolved, true, 'readPixels resolves after paced render completes')

    // Verify exact pass sequence matches synchronous reference
    const actualPasses = events.filter(e => e.kind === 'pass')
    assert.deepEqual(actualPasses, expectedPasses, 'paced step sequence must match synchronous advance identically')

    // Verify 1 step per command buffer (5 beginFrame/endFrame pairs for 5 steps)
    assert.equal(events.filter(e => e.kind === 'beginFrame').length, 5)
    assert.equal(events.filter(e => e.kind === 'endFrame').length, 5)

    // Verify present ran exactly once, after the final draw_out pass, and real readPixels ran after present
    const presentIdx = events.findIndex(e => e.kind === 'present')
    const lastPassIdx = events.findLastIndex(e => e.kind === 'pass')
    const readCopyIdx = events.findIndex(e => e.kind === 'readPixelsCopy')
    assert.equal(events.filter(e => e.kind === 'present').length, 1)
    assert.ok(presentIdx > lastPassIdx, 'present must run after all passes')
    assert.ok(readCopyIdx > presentIdx, 'real WebGPUBackend.readPixels must copy only after paced frame completion')
    assert.equal(renderer._frameCount, 2)
})

test('Backpressure serializes 4 overlapping WebGPU simulation renders without clobbering the queue or releasing readPixels/waitForIdle early', async () => {
    const { pipeline, backend, events, workGates } = createSimPipeline({ webgpu: true })
    const renderer = createStubCanvasRenderer(pipeline)

    renderer.render(0)
    events.length = 0

    // Enqueue 4 overlapping multi-step renders: A(2 steps), B(2 steps), C(2 steps), D(2 steps)
    const pA = renderer.render(2 / 600)
    const pB = renderer.render(4 / 600)
    const pC = renderer.render(6 / 600)
    const pD = renderer.render(8 / 600)
    let readDone = false
    let idleDone = false
    const readPromise = backend.readPixels('o0_read').then(px => { readDone = true; return px })
    const idlePromise = backend.waitForIdle().then(() => { idleDone = true })

    let allDone = false
    const allSettled = Promise.all([pA, pB, pC, pD, readPromise, idlePromise]).then(() => { allDone = true })

    // Step through gates one by one: at no point may readPixels or waitForIdle
    // resolve before all 4 frames have presented.
    let safety = 0
    while (!allDone && safety++ < 200) {
        const presentsSoFar = events.filter(e => e.kind === 'present').length
        if (presentsSoFar < 4) {
            assert.equal(readDone, false, `readPixels resolved early after ${presentsSoFar} presents`)
            assert.equal(idleDone, false, `waitForIdle resolved early after ${presentsSoFar} presents`)
        }
        if (workGates.length > 0) {
            workGates.shift().resolve()
        }
        await new Promise(resolve => setImmediate(resolve))
    }
    assert.equal(allDone, true, `expected all 4 overlapping renders, readPixels, and waitForIdle to settle (remaining gates=${workGates.length}, presents=${events.filter(e => e.kind === 'present').length})`)
    await allSettled
    assert.equal(readDone, true)
    assert.equal(idleDone, true)

    // Verify strict FIFO step sequence [1..8] and 4 presents interleaved strictly after each frame's steps
    const simSteps = events.filter(e => e.kind === 'pass' && e.id === 'sim_step').map(e => e.frame)
    assert.deepEqual(simSteps, [1, 2, 3, 4, 5, 6, 7, 8], 'all 8 steps across 4 overlapping renders must execute in exact FIFO order')
    assert.equal(events.filter(e => e.kind === 'present').length, 4, 'all 4 overlapping frames must present')
    const presentIndices = events.map((e, i) => e.kind === 'present' ? i : -1).filter(i => i >= 0)
    const readCopyIdx = events.findIndex(e => e.kind === 'readPixelsCopy')
    assert.ok(readCopyIdx > presentIndices[3], 'readPixels copy must occur after the 4th frame presents')
    assert.equal(renderer._frameCount, 5)
})

test('start()/stop()/start() while a WebGPU simulation loop frame is in flight never creates duplicate rAF loops', async () => {
    const { pipeline, workGates } = createSimPipeline({ webgpu: true })
    const renderer = createStubCanvasRenderer(pipeline)
    const origRAF = globalThis.requestAnimationFrame
    const origCAF = globalThis.cancelAnimationFrame
    const scheduled = []
    globalThis.requestAnimationFrame = (cb) => {
        const id = scheduled.length + 1
        scheduled.push({ id, cb, cancelled: false })
        return id
    }
    globalThis.cancelAnimationFrame = (id) => {
        const entry = scheduled.find(e => e.id === id)
        if (entry) entry.cancelled = true
    }

    try {
        renderer._boundRenderLoop = (t) => renderer._renderLoop(t)

        // Start loop generation 1 and fire its first rAF
        renderer.start()
        const firstLoop = renderer._renderLoop(0)
        await Promise.resolve()
        assert.equal(workGates.length, 1, 'generation 1 frame should be awaiting GPU completion')

        // Stop and immediately start generation 2 while generation 1 is still on GPU
        renderer.stop()
        renderer.start()
        const activeAfterRestart = scheduled.filter(e => !e.cancelled)
        assert.equal(activeAfterRestart.length, 2, 'start() schedules one rAF for generation 2')

        // Fire generation 2's rAF (sets _animationFrameId = null and queues behind generation 1)
        const secondLoop = renderer._renderLoop(16)
        await Promise.resolve()

        // Release generation 1's GPU gate: generation 1 MUST NOT schedule an extra rAF!
        const scheduledBeforeGen1Done = scheduled.length
        workGates.shift().resolve()
        await firstLoop
        assert.equal(scheduled.length, scheduledBeforeGen1Done, 'stale loop generation must never schedule a second rAF loop')

        // Release generation 2's GPU gate: generation 2 schedules exactly one next rAF
        while (workGates.length > 0) {
            workGates.shift().resolve()
            for (let t = 0; t < 4; t++) await Promise.resolve()
        }
        await secondLoop
        assert.equal(scheduled.length, scheduledBeforeGen1Done + 1, 'current loop generation schedules exactly one next rAF')
    } finally {
        globalThis.requestAnimationFrame = origRAF
        globalThis.cancelAnimationFrame = origCAF
    }
})

test('Backpressure serializes overlapping WebGPU simulation renders without skipping frames or dropping steps', async () => {
    const { pipeline, events, workGates, resolveAllGates } = createSimPipeline({ webgpu: true })
    const renderer = createStubCanvasRenderer(pipeline)

    renderer.render(0)
    events.length = 0

    // Frame 1: 3 steps (3/600). Frame 2: 2 steps (5/600), called immediately while Frame 1 is in flight.
    const p1 = renderer.render(3 / 600)
    const p2 = renderer.render(5 / 600)

    // While Frame 1's first gate is held, Frame 2 must NOT have executed any step.
    await Promise.resolve()
    assert.equal(events.filter(e => e.kind === 'present').length, 0)
    const framesExecutedSoFar = events.filter(e => e.kind === 'pass' && e.id === 'sim_step').map(e => e.frame)
    assert.ok(framesExecutedSoFar.every(f => f <= 1), `Frame 2 steps must not start while Frame 1 is in flight: ${JSON.stringify(framesExecutedSoFar)}`)

    // Drain all gates to completion
    let safety = 0
    while (safety++ < 40) {
        if (workGates.length > 0) {
            await resolveAllGates()
        }
        await Promise.resolve()
    }
    await Promise.all([p1, p2])

    // Every step 1..5 ran in exact order, and BOTH frames presented
    const simSteps = events.filter(e => e.kind === 'pass' && e.id === 'sim_step').map(e => e.frame)
    assert.deepEqual(simSteps, [1, 2, 3, 4, 5], 'no step may be dropped across backpressured frames')
    assert.equal(events.filter(e => e.kind === 'present').length, 2, 'neither frame may be skipped')
    assert.equal(renderer._frameCount, 3)
})

test('WebGPU _renderLoop waits for GPU completion before scheduling the next rAF and serializes stop()+render()', async () => {
    const { pipeline, events, workGates } = createSimPipeline({ webgpu: true })
    const renderer = createStubCanvasRenderer(pipeline)
    const origRAF = globalThis.requestAnimationFrame
    let rafCount = 0
    globalThis.requestAnimationFrame = () => ++rafCount

    try {
        renderer._isRunning = true
        renderer._boundRenderLoop = () => {}
        pipeline.setLoopRunning(true)

        // Start rAF 1 (single-step start at t=0)
        const loopPromise = renderer._renderLoop(0)
        await Promise.resolve()

        // rAF 1 submitted step 0 synchronously and is now waiting on GPU work; next rAF must NOT be scheduled yet!
        assert.equal(rafCount, 0, 'next rAF must wait until WebGPU simulation frame finishes on GPU')
        assert.equal(workGates.length, 1, 'live loop must await onSubmittedWorkDone on WebGPU simulation')

        // Now simulate stop() + render(0.137) arriving while rAF 1 is still on GPU
        renderer._isRunning = false
        pipeline.setLoopRunning(false)
        const followUp = renderer.render(0.137)
        await Promise.resolve()

        // followUp must NOT have started its pass while rAF 1's GPU gate is still pending
        assert.equal(events.filter(e => e.kind === 'present').length, 1, 'follow-up render must wait for in-flight live-loop GPU work')

        // Release rAF 1's GPU gate
        workGates.shift().resolve()
        await loopPromise
        assert.equal(rafCount, 0, 'stopped loop must not schedule another rAF')

        // Release any follow-up gates and await followUp
        while (workGates.length > 0) {
            workGates.shift().resolve()
            await Promise.resolve()
        }
        await followUp

        assert.equal(events.filter(e => e.kind === 'present').length, 2, 'follow-up render must complete and present after live-loop frame drains')
        assert.equal(renderer._frameCount, 2)
    } finally {
        globalThis.requestAnimationFrame = origRAF
    }
})
