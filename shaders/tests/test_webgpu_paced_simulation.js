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
    renderer._loopSimPending = null
    renderer._loopGpuInFlight = []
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

for (const mode of ['advance', 'advancePaced', 'catch-up', 'draw']) {
    test(`a failed simulation pass in ${mode} discards the WebGPU frame and preserves the error`, async () => {
        const { pipeline, backend, events } = createSimPipeline({ webgpu: true })
        if (mode === 'catch-up') pipeline.render(0)
        if (mode === 'draw') {
            pipeline._simulation.sceneDrawPasses.add(1)
            pipeline.advance(0)
        }
        events.length = 0
        const failure = new Error('pass failed')
        backend.executePass = () => { throw failure }
        if (mode === 'catch-up') {
            await assert.rejects(pipeline.advancePaced(2 / 600), err => err === failure)
        } else {
            assert.throws(() => pipeline[mode](0), err => err === failure)
        }
        assert.equal(events.some(event => event.kind === 'endFrame'), false)
        assert.equal(backend.commandEncoder, null)
        assert.equal(pipeline._frameOpen, false)
        assert.equal(pipeline._writtenSurfaces, null)
        pipeline.draw()
        assert.equal(events.some(event => event.kind === 'present'), false)
    })
}

test('a backend abort failure cannot replace the simulation pass error', () => {
    const { pipeline, backend } = createSimPipeline({ webgpu: true })
    const failure = new Error('pass failed')
    backend.executePass = () => { throw failure }
    backend.abortFrame = () => { throw new Error('abort failed') }
    assert.throws(() => pipeline.advance(0), err => err === failure)
    assert.equal(pipeline._frameOpen, false)
    assert.equal(pipeline._writtenSurfaces, null)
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
    const { pipeline, events, workGates } = createSimPipeline({ webgpu: true })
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
        const gen1Initial = scheduled.pop()
        const firstLoop = renderer._renderLoop(0)
        assert.equal(events.filter(e => e.kind === 'present').length, 1, 'generation 1 frame submits synchronously on fast path')
        assert.equal(workGates.length, 1, 'generation 1 frame tracks GPU completion')
        assert.equal(scheduled.filter(e => !e.cancelled).length, 1, 'generation 1 schedules next rAF upfront')

        // Stop and immediately start generation 2 while generation 1 is still on GPU
        renderer.stop()
        assert.equal(scheduled.filter(e => !e.cancelled).length, 0, 'stop() cancels the pending rAF')
        renderer.start()
        const gen2Initial = scheduled.filter(e => !e.cancelled)
        assert.equal(gen2Initial.length, 1, 'start() schedules exactly one rAF for generation 2')
        gen2Initial[0].cancelled = true // simulate browser consuming gen 2 rAF callback

        // Fire generation 2's rAF while generation 1's GPU work is still pending (1 in flight < 2, so gen 2 pipelines cleanly)
        const secondLoop = renderer._renderLoop(16.67)
        await Promise.resolve()
        assert.equal(events.filter(e => e.kind === 'present').length, 2, 'generation 2 submits within the 2-frame in-flight bound')
        assert.equal(scheduled.filter(e => !e.cancelled).length, 1, 'generation 2 keeps exactly one active rAF')

        // Release generation 1's GPU gate: generation 1 MUST NOT schedule an extra rAF
        const scheduledBeforeGen1Done = scheduled.length
        workGates.shift().resolve()
        await firstLoop
        assert.equal(scheduled.length, scheduledBeforeGen1Done, 'completing generation 1 must never schedule a second rAF loop')
        assert.equal(scheduled.filter(e => !e.cancelled).length, 1, 'still exactly one active rAF after generation 1 settles')

        // Release generation 2's GPU gate
        let gen2Done = false
        secondLoop.then(() => { gen2Done = true })
        let safety = 0
        while (!gen2Done && safety++ < 40) {
            if (workGates.length > 0) workGates.shift().resolve()
            await new Promise(resolve => setImmediate(resolve))
        }
        await secondLoop
        while (workGates.length > 0) {
            workGates.shift().resolve()
            await new Promise(resolve => setImmediate(resolve))
        }
        assert.equal(events.filter(e => e.kind === 'present').length, 2, 'generation 2 presents once')
        assert.equal(scheduled.length, scheduledBeforeGen1Done, 'no duplicate rAF scheduled on completion')
        assert.equal(renderer._loopGpuInFlight.length, 0, 'all in-flight GPU work drained')
        assert.ok(gen1Initial, 'gen1 rAF handle captured')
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

test('WebGPU _renderLoop schedules rAF upfront, bounds in-flight work to 2 via single-waiter guard, and serializes stop()+render()', async () => {
    const { pipeline, events, workGates } = createSimPipeline({ webgpu: true })
    const renderer = createStubCanvasRenderer(pipeline)
    const origRAF = globalThis.requestAnimationFrame
    const origCAF = globalThis.cancelAnimationFrame
    let rafCount = 0
    let cancelCount = 0
    globalThis.requestAnimationFrame = () => ++rafCount
    globalThis.cancelAnimationFrame = () => { cancelCount++ }

    try {
        renderer._isRunning = true
        renderer._boundRenderLoop = () => {}
        pipeline.setLoopRunning(true)

        // rAF 1 (fast path, single-step at t=0): schedules next rAF upfront and submits synchronously
        const loop1 = renderer._renderLoop(0)
        assert.equal(rafCount, 1, 'next rAF must be scheduled upfront to preserve vsync lock')
        assert.equal(events.filter(e => e.kind === 'present').length, 1, 'frame 1 submits synchronously inside rAF')
        assert.equal(workGates.length, 1, 'live loop tracks onSubmittedWorkDone on WebGPU simulation')
        assert.equal(renderer._loopGpuInFlight.length, 1, 'frame 1 tracked in _loopGpuInFlight')
        await loop1

        // rAF 2 arrives while frame 1 is still on GPU -> pipelines frame 2 synchronously (depth = 2)
        const loop2 = renderer._renderLoop(16.67)
        assert.equal(rafCount, 2)
        assert.equal(events.filter(e => e.kind === 'present').length, 2, 'frame 2 pipelines synchronously while frame 1 finishes on GPU')
        assert.equal(workGates.length, 2)
        assert.equal(renderer._loopGpuInFlight.length, 2)
        await loop2

        // Slow GPU (2 frames in flight = full): vsync 3 queues ONE waiter and vsyncs 4 & 5 are skipped
        const loop3 = renderer._renderLoop(33.34)
        const token3 = renderer._loopSimPending
        assert.notEqual(token3, null, 'vsync 3 at full depth claims single-waiter token')
        const loop4 = renderer._renderLoop(50.01)
        const loop5 = renderer._renderLoop(66.67)
        await Promise.all([loop4, loop5])
        assert.equal(renderer._loopSimPending, token3, 'skipped vsyncs leave single-waiter token intact')
        assert.equal(events.filter(e => e.kind === 'present').length, 2, 'no 3rd frame submits while 2 frames are in flight')
        assert.equal(workGates.length, 2, 'skipped vsyncs must not submit GPU work or pile up waiters')

        // Release frame 1's GPU gate -> depth drops 2->1 -> vsync 3 submits frame 3 (depth back to 2) and clears token
        workGates.shift().resolve()
        await loop3
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(events.filter(e => e.kind === 'present').length, 3, 'queued waiter submits frame 3 once oldest frame retires')
        assert.equal(renderer._loopSimPending, null, 'waiter token clears after frame 3 submits')
        assert.equal(renderer._loopGpuInFlight.length, 2, 'frames 2 and 3 remain in flight (max depth 2)')
        assert.equal(workGates.length, 2)

        // Back-to-back full depth: vsync 6 claims a NEW token while frames 2 & 3 are on GPU; vsync 7 is skipped
        const loop6 = renderer._renderLoop(50.01)
        const token6 = renderer._loopSimPending
        assert.notEqual(token6, null, 'vsync 6 claims a fresh waiter token at full depth')
        const loop7 = renderer._renderLoop(66.67)
        await loop7
        assert.equal(renderer._loopSimPending, token6, 'skipped vsync 7 leaves vsync 6 token intact')
        assert.equal(events.filter(e => e.kind === 'present').length, 3)

        // Release frame 2's GPU gate -> loop6 submits frame 4 (frames 3 and 4 in flight)
        workGates.shift().resolve()
        await loop6
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(events.filter(e => e.kind === 'present').length, 4, 'vsync 6 submits frame 4 once frame 2 retires')
        assert.equal(renderer._loopGpuInFlight.length, 2, 'frames 3 and 4 are now in flight')
        assert.equal(workGates.length, 2)

        // Now stop() + explicit render(0.137) while frames 3 & 4 are still on GPU
        renderer.stop()
        assert.ok(cancelCount >= 1, 'stop() cancels pending rAF')
        const rafsAtStop = rafCount
        const followUp = renderer.render(0.137)
        await Promise.resolve()
        assert.equal(events.filter(e => e.kind === 'present').length, 4, 'follow-up render must wait for all in-flight live-loop GPU work')

        // Release frame 3 only: followUp must STILL wait for frame 4!
        workGates.shift().resolve()
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(events.filter(e => e.kind === 'present').length, 4, 'follow-up render must wait until frame 4 also retires')

        // Release frame 4 and any follow-up paced gates
        let followDone = false
        followUp.then(() => { followDone = true })
        let safety = 0
        while (!followDone && safety++ < 60) {
            if (workGates.length > 0) workGates.shift().resolve()
            await new Promise(resolve => setImmediate(resolve))
        }
        await followUp
        assert.equal(rafCount, rafsAtStop, 'stopped loop must not schedule another rAF')
        assert.equal(events.filter(e => e.kind === 'present').length, 5, 'follow-up render completes and presents after all in-flight loop frames drain')
        assert.equal(renderer._simRenderQueue, null)
        assert.equal(renderer._loopSimPending, null)
        assert.equal(renderer._loopGpuInFlight.length, 0)

        // Multi-step 2-step catch-up in _renderLoop does not hold _loopSimPending across post-draw GPU drain,
        // allowing immediate 60Hz recovery while still tracking the draw submission in _loopGpuInFlight.
        renderer.start()
        const catchupPromise = renderer._renderLoop(0.137 * 10000 + 33.34)
        await catchupPromise
        assert.equal(renderer._loopSimPending, null, '2-step catch-up clears single-waiter token once draw() submits')
        assert.equal(renderer._loopGpuInFlight.length, 1, '2-step catch-up tracks post-draw GPU completion in _loopGpuInFlight')
        assert.equal(events.filter(e => e.kind === 'present').length, 6, '2-step catch-up presented')
        renderer.stop()
        while (workGates.length > 0) {
            workGates.shift().resolve()
            await new Promise(resolve => setImmediate(resolve))
        }
        assert.equal(renderer._loopGpuInFlight.length, 0)
    } finally {
        globalThis.requestAnimationFrame = origRAF
        globalThis.cancelAnimationFrame = origCAF
    }
})

test('WebGPUBackend.trackPendingFrameWork cleans up rejected paced work without unhandled rejections', async () => {
    const unhandled = []
    const onUnhandled = (reason) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)

    try {
        const { pipeline, backend, workGates } = createSimPipeline({ webgpu: true })
        const renderer = createStubCanvasRenderer(pipeline)

        // Direct rejected promise tracked on backend (caller handles the returned promise)
        const boom = new Error('simulated paced failure')
        const direct = deferred()
        const tracked = backend.trackPendingFrameWork(direct.promise)
        assert.equal(backend._pendingFrameWork.size, 1)
        const handled = tracked.catch(err => err)
        direct.reject(boom)
        assert.equal(await handled, boom)
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(backend._pendingFrameWork.size, 0, 'rejected work must be removed from _pendingFrameWork')
        assert.deepEqual(unhandled, [], 'trackPendingFrameWork must never create an unhandled derived rejection')

        // Direct failing multi-step Pipeline.renderPaced() call (host catches rejection)
        renderer.render(0)
        const origExecutePass = backend.executePass
        let stepCount = 0
        backend.executePass = (pass, state) => {
            if (pass.id === 'sim_step' && ++stepCount === 2) {
                throw new Error('step 2 gpu error')
            }
            return origExecutePass(pass, state)
        }
        const directPaced = pipeline.renderPaced(3 / 600)
        assert.ok(directPaced, 'multi-step renderPaced should return a promise')
        let directCaught = null
        let directDone = false
        directPaced.catch(err => { directCaught = err }).finally(() => { directDone = true })
        let directSafety = 0
        while (!directDone && directSafety++ < 40) {
            if (workGates.length > 0) workGates.shift().resolve()
            await new Promise(resolve => setImmediate(resolve))
        }
        assert.equal(directDone, true)
        assert.match(directCaught?.message ?? '', /step 2 gpu error/)
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(backend._pendingFrameWork.size, 0, 'failed renderPaced must not leak in _pendingFrameWork')
        assert.deepEqual(unhandled, [], 'failed renderPaced must not emit unhandledRejection')

        // Failing multi-step paced render through CanvasRenderer.render()
        stepCount = 0
        const errors = []
        renderer._onError = (err) => errors.push(err)

        const renderPromise = renderer.render(6 / 600)
        let done = false
        renderPromise.finally(() => { done = true })
        let safety = 0
        while (!done && safety++ < 40) {
            if (workGates.length > 0) workGates.shift().resolve()
            await new Promise(resolve => setImmediate(resolve))
        }
        await renderPromise
        await new Promise(resolve => setImmediate(resolve))

        assert.equal(errors.length, 1, 'render error should be forwarded to _onError')
        assert.match(errors[0].message, /step 2 gpu error/)
        assert.equal(backend._pendingFrameWork.size, 0, 'failed paced render must not leak in _pendingFrameWork')
        assert.equal(renderer._simRenderQueue, null, 'failed paced render must clear _simRenderQueue')
        assert.deepEqual(unhandled, [], 'failed paced render must not emit unhandledRejection')
    } finally {
        process.off('unhandledRejection', onUnhandled)
    }
})

test('Tiled WebGPU simulation render serializes overlapping calls across whenAsyncInitsSettled()', async () => {
    const { pipeline, events, workGates } = createSimPipeline({ webgpu: true })
    const renderer = createStubCanvasRenderer(pipeline)

    renderer.render(0)
    events.length = 0

    const initGate1 = deferred()
    let initCalls = 0
    pipeline.whenAsyncInitsSettled = () => {
        initCalls++
        return initCalls === 1 ? initGate1.promise : Promise.resolve()
    }
    renderer._tileRegion = { x: 0, y: 0, width: 4, height: 4 }

    // Start tiled multi-step render 1 while asyncInit is still settling, then overlap render 2 immediately
    const p1 = renderer.render(2 / 600)
    assert.notEqual(renderer._simRenderQueue, null, 'tiled paced WebGPU render must claim _simRenderQueue before awaiting whenAsyncInitsSettled()')
    const p2 = renderer.render(4 / 600)

    await new Promise(resolve => setImmediate(resolve))
    assert.equal(initCalls, 1, 'overlapping tiled render must wait in queue rather than entering whenAsyncInitsSettled() concurrently')
    assert.equal(events.filter(e => e.kind === 'pass').length, 0, 'neither render may run passes before render 1 asyncInit settles')

    initGate1.resolve()
    let allDone = false
    const settled = Promise.all([p1, p2]).then(() => { allDone = true })
    let safety = 0
    while (!allDone && safety++ < 100) {
        if (workGates.length > 0) workGates.shift().resolve()
        await new Promise(resolve => setImmediate(resolve))
    }
    assert.equal(allDone, true, 'both overlapping tiled renders should complete')
    await settled

    const simSteps = events.filter(e => e.kind === 'pass' && e.id === 'sim_step').map(e => e.frame)
    assert.deepEqual(simSteps, [1, 2, 3, 4], 'overlapping tiled renders must run steps in strict FIFO order')
    assert.equal(events.filter(e => e.kind === 'present').length, 2, 'both overlapping tiled renders must present')
    assert.equal(initCalls, 2, 'render 2 must run its own whenAsyncInitsSettled() after render 1 completes')
    assert.equal(renderer._simRenderQueue, null)
})

test('renderCubemap waits for in-flight single-step live-loop WebGPU work before exporting', async () => {
    const { pipeline, backend, workGates } = createSimPipeline({ webgpu: true })
    const renderer = createStubCanvasRenderer(pipeline)

    const inFlight = deferred()
    renderer._trackLoopGpuWork(inFlight.promise, backend)
    assert.equal(renderer._loopGpuInFlight.length, 1)

    let cubemapCalls = 0
    pipeline.renderCubemap = async () => {
        cubemapCalls++
        return ['face0']
    }

    const exportPromise = renderer.renderCubemap({ size: 64 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(cubemapCalls, 0, 'renderCubemap must wait for _loopGpuInFlight to drain before running')

    inFlight.resolve()
    const faces = await exportPromise
    assert.equal(cubemapCalls, 1, 'renderCubemap runs once _loopGpuInFlight settles')
    assert.deepEqual(faces, ['face0'])
    assert.equal(renderer._loopGpuInFlight.length, 0)
    assert.equal(workGates.length, 0)
})

test('a ready candidate closes frame admission before waiting for a slow simulation', async () => {
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    const { pipeline, backend } = createSimPipeline()
    // There is no GPU allocation in this model. Exercise the real queue and
    // graph change with a frame that the test completes by hand.
    backend.textures.clear()
    pipeline.createSurfaces = () => {}
    pipeline.recreateTextures = () => {}
    pipeline.resize = (width, height) => { pipeline.width = width; pipeline.height = height }
    renderer._pipeline = pipeline
    const ready = deferred()
    const admitted = deferred()
    const draining = deferred()
    const frame = deferred()
    const installed = []
    pipeline.compilePrograms = async (graph, takeover) => {
        admitted.resolve()
        await ready.promise
        await takeover(() => { installed.push(graph) })
    }
    renderer._waitForSimRenderQueue = function () {
        draining.resolve()
        return CanvasRenderer.prototype._waitForSimRenderQueue.call(this)
    }
    renderer._isRunning = true
    const request = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 1
    try {
        const next = renderer.compile('search synth\nread(o0).write(o0)\nrender(o0)')
        await admitted.promise
        assert.equal(pipeline.isCompiling, false)
        renderer._loopGpuInFlight.push(frame.promise)
        ready.resolve()
        await draining.promise
        assert.equal(pipeline.isCompiling, true)
        const count = renderer.frameCount
        await renderer._renderLoop(20)
        assert.equal(renderer.frameCount, count)
        assert.equal(installed.length, 0)
        renderer._loopGpuInFlight.length = 0
        frame.resolve()
        assert.equal(await next, pipeline)
        assert.equal(pipeline.isCompiling, false)
        assert.deepEqual(installed, [pipeline.graph])
    } finally {
        renderer._isRunning = false
        frame.resolve()
        globalThis.requestAnimationFrame = request
    }
})

test('disposal releases the compile queue before the first runtime answers', async () => {
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    const entered = deferred()
    const abandoned = deferred()
    const dsl = 'search synth\nread(o0).write(o0)\nrender(o0)'
    renderer._createRuntime = () => {
        entered.resolve()
        return abandoned.promise
    }
    const first = renderer.compile(dsl)
    await entered.promise
    await renderer.dispose()
    const next = { width: 8, height: 8 }
    renderer._createRuntime = async () => next
    assert.equal(await renderer.compile(dsl), next)
    assert.equal(await first, null)
    const released = deferred()
    abandoned.resolve({ dispose: () => released.resolve() })
    await released.promise
    assert.equal(renderer.pipeline, next)
})

const reloadSource = 'search synth\nread(o0).write(o0)\nrender(o0)'

test('a paused host can draw immediately from onContextRestored', async () => {
    let frame, draws = 0
    const renderer = new CanvasRenderer({
        width: 8, height: 8,
        onContextRestored() { frame = renderer.render(0.5) }
    })
    renderer._isContextLost = true
    renderer._replaceLostContext = async () => {
        renderer._isContextLost = false
        return true
    }
    renderer._createRuntime = async () => ({
        width: 8, height: 8, render() { draws++ }
    })
    await renderer.compile(reloadSource)
    await frame
    assert.equal(draws, 1)
})

test('the accepted runtime draws during a rebuild and drains before retirement', async () => {
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    const { pipeline } = createSimPipeline()
    renderer._pipeline = pipeline
    pipeline.compilePrograms = (graph, takeover) => takeover(() => {})
    pipeline.createSurfaces = () => { throw new Error('rebuild required') }
    const building = deferred()
    const replacement = deferred()
    const retired = deferred()
    pipeline.dispose = () => retired.resolve()
    renderer._createRuntime = () => {
        building.resolve()
        return replacement.promise
    }
    const result = renderer.compile(reloadSource)
    await building.promise
    assert.equal(pipeline.isCompiling, false)
    const frame = deferred()
    renderer._loopGpuInFlight.push(frame.promise)
    replacement.resolve({ width: 8, height: 8 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(renderer.pipeline, pipeline)
    assert.equal(pipeline.isCompiling, true)
    renderer._loopGpuInFlight.length = 0
    frame.resolve()
    assert.equal(await result, await replacement.promise)
    await retired.promise
})

test('a scene build cancelled by disposal does not report an error to the host', async () => {
    const errors = []
    const renderer = new CanvasRenderer({ onError: err => errors.push(err) })
    const build = deferred()
    renderer._isScene = true
    renderer._sceneTree = {}
    renderer._advanceSceneState = () => {}
    renderer._sceneRenderer = { render: () => build.promise, dispose() {} }
    const pending = renderer._renderScene(0, 0)
    await renderer.dispose()
    build.reject(new Error('closed before the first frame'))
    await pending
    assert.deepEqual(errors, [])
})

test('a rejected edit and device recovery preserve the host program with its media address', async () => {
    const media = ' // url: "picture.png"'
    const fullText = reloadSource + media
    class Host extends CanvasRenderer {
        async compile(text, options) {
            const pipeline = await super.compile(text.replace(media, ''), options)
            this.currentDsl = text
            return pipeline
        }
    }
    const renderer = new Host({ width: 8, height: 8 })
    const built = []
    renderer._createRuntime = async source => {
        built.push(source)
        return { width: 8, height: 8 }
    }
    await renderer.compile(fullText)
    await assert.rejects(renderer.compile('bad('))
    assert.equal(renderer.currentDsl, fullText)
    renderer._isContextLost = true
    renderer._replaceLostContext = async () => {
        renderer._pipeline = null
        renderer._isContextLost = false
        return true
    }
    const schedule = globalThis.setTimeout
    let recover
    try {
        globalThis.setTimeout = callback => { recover = callback; return 1 }
        renderer._scheduleContextRecovery()
        recover()
    } finally {
        globalThis.setTimeout = schedule
    }
    await renderer._compileQueue
    assert.deepEqual(built, [reloadSource, reloadSource])
    assert.equal(renderer.currentDsl, fullText)
})
