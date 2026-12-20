// Per-case lifecycle and frame-boundary enforcement for test_framing_corpus.mjs.
// Pure ESM (no Node-only imports) so both the browser harness and Node CPU tests
// execute the exact same teardown and rendering-boundary assertions.

export const CASES_PER_PAGE = 16

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function readClassOrOwnProp(obj, key) {
    if (!isPlainRecord(obj)) return undefined
    let cur = obj
    while (cur && cur !== Object.prototype) {
        if (Object.hasOwn(cur, key)) {
            return obj[key]
        }
        cur = Object.getPrototypeOf(cur)
    }
    return undefined
}

function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

/**
 * Fully tear down a single case's CanvasRenderer, Pipeline, Backend, and canvas
 * so neither 1.5.0 GL program handles nor WebGPU devices nor renderer/camera
 * state can survive across cases.
 *
 * @param {object|null|undefined} renderer
 * @param {'webgl2'|'webgpu'} backend
 */
export async function disposeCaseRenderer(renderer, backend) {
    if (renderer === null || renderer === undefined) return
    if (!isPlainRecord(renderer)) {
        throw new TypeError('disposeCaseRenderer requires a renderer object or nullish')
    }
    if (backend !== 'webgl2' && backend !== 'webgpu') {
        throw new RangeError(`disposeCaseRenderer backend must be webgl2 or webgpu (got ${formatVal(backend)})`)
    }
    const pipeline = renderer.pipeline ?? null
    const gpuDevice = backend === 'webgpu' ? (pipeline?.backend?.device ?? null) : null
    const canvas = renderer.canvas ?? null
    try {
        if (typeof renderer.dispose === 'function') {
            await renderer.dispose({ loseContext: backend === 'webgl2', resetCanvas: false })
        }
    } finally {
        try {
            if (typeof gpuDevice?.destroy === 'function') gpuDevice.destroy()
        } finally {
            if (typeof canvas?.remove === 'function') canvas.remove()
        }
    }
    if (renderer.pipeline != null) {
        throw new Error(`disposeCaseRenderer(${formatVal(backend)}): renderer.pipeline remained attached after dispose`)
    }
}

/**
 * Render one frame on a freshly compiled pipeline and assert that every
 * beginFrame() and executePass() call at the rendering boundary observes
 * `expectedFrame` (default 0) and advances `pipeline.frameIndex` by 1.
 *
 * @param {object} renderer
 * @param {number} renderTime
 * @param {number} [expectedFrame=0]
 * @returns {Promise<{ frameIndexBefore: number, frameIndexAfter: number, beginFrames: number[], passFrames: number[] }>}
 */
export async function renderCaseAtFrame(renderer, renderTime, expectedFrame = 0) {
    if (!isPlainRecord(renderer)) {
        throw new TypeError('renderCaseAtFrame requires a renderer object')
    }
    if (typeof renderTime !== 'number' || !Number.isFinite(renderTime)) {
        throw new RangeError(`renderCaseAtFrame requires a finite renderTime (got ${formatVal(renderTime)})`)
    }
    if (typeof expectedFrame !== 'number' || !Number.isSafeInteger(expectedFrame) || expectedFrame < 0 || expectedFrame >= Number.MAX_SAFE_INTEGER) {
        throw new RangeError(`renderCaseAtFrame requires a non-negative safe integer expectedFrame (got ${formatVal(expectedFrame)})`)
    }
    const pipeline = renderer?.pipeline
    const backend = isPlainRecord(pipeline) ? pipeline.backend : null
    if (!isPlainRecord(pipeline) || !isPlainRecord(backend)) {
        throw new Error('renderCaseAtFrame: renderer has no compiled pipeline/backend')
    }
    if (typeof renderer.render !== 'function') {
        throw new TypeError('renderCaseAtFrame requires a renderer with render()')
    }
    const frameIndexBefore = pipeline.frameIndex
    if (frameIndexBefore !== expectedFrame) {
        throw new Error(`Expected pipeline.frameIndex === ${expectedFrame} before render, got ${formatVal(frameIndexBefore)}`)
    }

    const beginFrames = []
    const beginTimes = []
    const passFrames = []
    const passTimes = []

    const hadOwnBeginFrame = Object.prototype.hasOwnProperty.call(backend, 'beginFrame')
    const origBeginFrame = backend.beginFrame
    const hadOwnExecutePass = Object.prototype.hasOwnProperty.call(backend, 'executePass')
    const origExecutePass = backend.executePass

    if (typeof origBeginFrame === 'function') {
        backend.beginFrame = function (state, ...rest) {
            const uniforms = isPlainRecord(state?.globalUniforms) ? state.globalUniforms : null
            beginFrames.push(ownProp(uniforms, 'frame'))
            if (uniforms && Object.hasOwn(uniforms, 'time')) {
                beginTimes.push(uniforms.time)
            }
            return origBeginFrame.call(this, state, ...rest)
        }
    }
    if (typeof origExecutePass === 'function') {
        backend.executePass = function (...args) {
            const uniforms = isPlainRecord(pipeline.globalUniforms) ? pipeline.globalUniforms : null
            passFrames.push(ownProp(uniforms, 'frame'))
            if (uniforms && Object.hasOwn(uniforms, 'time')) {
                passTimes.push(uniforms.time)
            }
            return origExecutePass.apply(this, args)
        }
    }

    try {
        await renderer.render(renderTime)
    } finally {
        if (typeof origBeginFrame === 'function') {
            if (hadOwnBeginFrame) backend.beginFrame = origBeginFrame
            else delete backend.beginFrame
        }
        if (typeof origExecutePass === 'function') {
            if (hadOwnExecutePass) backend.executePass = origExecutePass
            else delete backend.executePass
        }
    }

    const frameIndexAfter = pipeline.frameIndex
    if (beginFrames.length === 0) {
        throw new Error('renderCaseAtFrame: backend.beginFrame was not called during render')
    }
    if (beginFrames.some(frame => frame !== expectedFrame)) {
        throw new Error(`Expected beginFrame globalUniforms.frame === ${expectedFrame}, observed [${beginFrames.map(formatVal).join(', ')}]`)
    }
    if (beginTimes.some(time => time !== renderTime)) {
        throw new Error(`Expected beginFrame globalUniforms.time === ${renderTime}, observed [${beginTimes.map(formatVal).join(', ')}]`)
    }
    const graphPassCount = pipeline.graph?.passes?.length ?? 0
    if (graphPassCount > 0 && passFrames.length === 0) {
        throw new Error(`renderCaseAtFrame: expected at least one executePass for ${graphPassCount}-pass graph`)
    }
    if (passFrames.some(frame => frame !== expectedFrame)) {
        throw new Error(`Expected executePass globalUniforms.frame === ${expectedFrame}, observed [${passFrames.map(formatVal).join(', ')}]`)
    }
    if (passTimes.some(time => time !== renderTime)) {
        throw new Error(`Expected executePass globalUniforms.time === ${renderTime}, observed [${passTimes.map(formatVal).join(', ')}]`)
    }
    if (frameIndexAfter !== expectedFrame + 1) {
        throw new Error(`Expected pipeline.frameIndex === ${expectedFrame + 1} after render, got ${formatVal(frameIndexAfter)}`)
    }
    const clockSteps = readClassOrOwnProp(pipeline.clock, 'stepsSinceStart')
    if (clockSteps !== undefined) {
        if (typeof clockSteps !== 'number' || !Number.isSafeInteger(clockSteps) || clockSteps < 0 || clockSteps > 1) {
            throw new Error(`Expected single-frame simulation render (stepsSinceStart in {0, 1}), got ${formatVal(clockSteps)}`)
        }
    }

    return { frameIndexBefore, frameIndexAfter, beginFrames, beginTimes, passFrames, passTimes }
}

/**
 * Execute one corpus case in a fresh CanvasRenderer instance and unconditionally
 * tear down its pipeline, compiled programs, textures, WebGL2 context / WebGPU
 * device, and canvas element before returning.
 *
 * @param {() => Promise<object>|object} createRenderer
 * @param {{ dsl: string, backend: 'webgl2'|'webgpu', renderTime?: number, expectedFrame?: number, prepare?: (renderer: object) => Promise<void>|void, afterRender?: (renderer: object, frameTrace: object) => Promise<any>|any }} options
 */
export async function runIsolatedCase(createRenderer, options) {
    if (typeof createRenderer !== 'function') {
        throw new TypeError('runIsolatedCase requires a createRenderer function')
    }
    if (!isPlainRecord(options)) {
        throw new TypeError('runIsolatedCase requires a plain options object')
    }
    const dsl = ownProp(options, 'dsl')
    const backend = ownProp(options, 'backend')
    const renderTime = ownOr(options, 'renderTime', 0)
    const expectedFrame = ownOr(options, 'expectedFrame', 0)
    const prepare = ownOr(options, 'prepare', null)
    const afterRender = ownOr(options, 'afterRender', null)
    if (typeof dsl !== 'string' || !dsl.trim() || dsl.includes('\0')) {
        throw new TypeError('runIsolatedCase requires a non-empty string dsl without NUL bytes')
    }
    if (backend !== 'webgl2' && backend !== 'webgpu') {
        throw new RangeError(`runIsolatedCase backend must be webgl2 or webgpu (got ${formatVal(backend)})`)
    }
    if (typeof renderTime !== 'number' || !Number.isFinite(renderTime)) {
        throw new RangeError(`runIsolatedCase requires a finite renderTime (got ${formatVal(renderTime)})`)
    }
    if (typeof expectedFrame !== 'number' || !Number.isSafeInteger(expectedFrame) || expectedFrame < 0 || expectedFrame >= Number.MAX_SAFE_INTEGER) {
        throw new RangeError(`runIsolatedCase requires a non-negative safe integer expectedFrame (got ${formatVal(expectedFrame)})`)
    }
    if (prepare !== null && typeof prepare !== 'function') {
        throw new TypeError('runIsolatedCase prepare must be a function or null')
    }
    if (afterRender !== null && typeof afterRender !== 'function') {
        throw new TypeError('runIsolatedCase afterRender must be a function or null')
    }
    const renderer = await createRenderer()
    if (!renderer || typeof renderer !== 'object' || Array.isArray(renderer) || typeof renderer.compile !== 'function') {
        throw new TypeError('runIsolatedCase createRenderer must return a renderer with compile()')
    }
    try {
        if (renderer.pipeline != null) {
            throw new Error(`runIsolatedCase(${backend}): createRenderer must return a fresh renderer without an active pipeline`)
        }
        await renderer.compile(dsl)
        if (typeof renderer.stop === 'function') renderer.stop()
        if (typeof renderer.pipeline?.whenAsyncInitsSettled === 'function') {
            await renderer.pipeline.whenAsyncInitsSettled()
        }
        if (prepare) await prepare(renderer)
        const frameTrace = await renderCaseAtFrame(renderer, renderTime, expectedFrame)
        if (afterRender) return await afterRender(renderer, frameTrace)
        return frameTrace
    } finally {
        await disposeCaseRenderer(renderer, backend)
    }
}
