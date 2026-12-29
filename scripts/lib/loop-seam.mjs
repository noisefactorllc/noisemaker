/**
 * The loop seam of a program: how much its frame at phase 1 differs from its
 * frame at phase 0, after one loop.
 *
 * A program renders through one loop of `frames` frames on WebGL2 and on
 * WebGPU. Frame k is at time (k mod frames) / frames, counted from 0 and never
 * accumulated, and the last frame is at time 1, not wrapped to 0. The frame at
 * phase 0 is frame `warmupLoops * frames`, and the frame at phase 1 is frame
 * `(warmupLoops + 1) * frames`. Each frame is one step for a stateful effect.
 *
 * The top level of this module imports nothing, so a page can import its
 * frame driver, `renderSeamFrames()`. `measureLoopSeam()` loads the browser and
 * the rest only when it is called.
 */

/** The frames of one loop: the renderer's 10-second loop at the 60 frames a second of stepFrame(). */
export const DEFAULT_FRAMES = 600
/** The agreement harness's frame size. */
export const DEFAULT_SIZE = Object.freeze({ width: 96, height: 96 })
/** A step differs from one frame of the loop when it is off by more than this. */
export const STEP_TOLERANCE = 1e-9
/** Settle renders: the render at time 0 before a program's inputs are bound. */
export const SETTLE_RENDERS = 1

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function formatOptionValue(value) {
    if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
    if (typeof value === 'bigint') return `${value}n`
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[object]'
        }
    }
}

function extractErrorMessage(error) {
    if (error && (typeof error === 'object' || typeof error === 'function')) {
        try {
            const msg = error.message
            if (typeof msg === 'string' && msg) return msg
        } catch {
            // Fall through to safe diagnostic formatting.
        }
    }
    return formatOptionValue(error)
}

/** The time of frame `k`: (k mod frames) / frames, and 1 for the frame at phase 1. */
export function seamFrameTime(k, frames, warmupLoops) {
    if (!Number.isSafeInteger(k) || k < 0) throw new Error(`Invalid frame index: ${formatOptionValue(k)}`)
    if (!Number.isSafeInteger(frames) || frames < 1) throw new Error(`Invalid frame count: ${formatOptionValue(frames)}`)
    if (!Number.isSafeInteger(warmupLoops) || warmupLoops < 0) throw new Error(`Invalid warmup loops: ${formatOptionValue(warmupLoops)}`)
    if (warmupLoops + 1 > Math.floor(Number.MAX_SAFE_INTEGER / frames)) {
        throw new Error(`Frame count overflows safe integer range: (${warmupLoops} + 1) * ${frames}`)
    }
    const end = (warmupLoops + 1) * frames
    if (k > end) throw new Error(`Invalid frame index: ${k}`)
    return k === end ? 1 : (k % frames) / frames
}

export function seamTextureId(pass, name) {
    return ownProp(pass.inputs, name) ?? `${name}_step_${pass.stepIndex}`
}

/** The frame indexes at phase 0 and at phase 1. */
export function seamFrames(frames, warmupLoops) {
    if (!Number.isSafeInteger(frames) || frames < 1) throw new Error(`Invalid frame count: ${formatOptionValue(frames)}`)
    if (!Number.isSafeInteger(warmupLoops) || warmupLoops < 0) throw new Error(`Invalid warmup loops: ${formatOptionValue(warmupLoops)}`)
    if (warmupLoops + 1 > Math.floor(Number.MAX_SAFE_INTEGER / frames)) {
        throw new Error(`Frame count exceeds safe integer range: (${warmupLoops} + 1) * ${frames}`)
    }
    return { phase0: warmupLoops * frames, phase1: (warmupLoops + 1) * frames }
}

/**
 * Render frames `from` to `to`, both included, and return the step that the
 * runtime gave each one (`pipeline.globalUniforms.deltaTime`). A frame counts
 * when `pipeline.frameIndex` advances; a render that the runtime skips while
 * it compiles is not a step, and the frame is rendered again after `settle()`.
 * @param {object} options
 * @param {{frameIndex: number, globalUniforms: {deltaTime: number}, backend: {waitForIdle: () => Promise<void>}}} options.pipeline
 * @param {(time: number) => (void|Promise<void>)} options.render
 * @param {number} options.frames
 * @param {number} options.warmupLoops
 * @param {number} options.from
 * @param {number} options.to
 * @param {() => Promise<unknown>} [options.settle]
 * @returns {Promise<number[]>}
 */
export async function renderSeamFrames(options) {
    if (!isPlainRecord(options)) {
        throw new TypeError('renderSeamFrames requires an options object')
    }
    const pipeline = ownProp(options, 'pipeline')
    const render = ownProp(options, 'render')
    const frames = ownProp(options, 'frames')
    const warmupLoops = ownProp(options, 'warmupLoops')
    const from = ownProp(options, 'from')
    const to = ownProp(options, 'to')
    const settle = ownOr(options, 'settle', async () => {})
    if (!pipeline || typeof pipeline !== 'object' || Array.isArray(pipeline)) {
        throw new TypeError('renderSeamFrames requires a pipeline object')
    }
    if (typeof render !== 'function') {
        throw new TypeError('renderSeamFrames requires a render function')
    }
    if (!Number.isSafeInteger(from) || from < 0) {
        throw new Error(`Invalid start frame index: ${formatOptionValue(from)}`)
    }
    if (!Number.isSafeInteger(to) || to < from) {
        throw new Error(`Invalid end frame index: ${formatOptionValue(to)} (from ${formatOptionValue(from)})`)
    }
    if (typeof settle !== 'function') {
        throw new TypeError('renderSeamFrames settle must be a function')
    }
    if (!pipeline.globalUniforms || typeof pipeline.globalUniforms !== 'object' || Array.isArray(pipeline.globalUniforms)) {
        throw new TypeError('renderSeamFrames requires pipeline.globalUniforms')
    }
    if (typeof pipeline.frameIndex !== 'number' || !Number.isFinite(pipeline.frameIndex)) {
        throw new TypeError('renderSeamFrames requires a finite pipeline.frameIndex')
    }
    // Validate the entire range before a render advances the simulation.
    const lastTime = seamFrameTime(to, frames, warmupLoops)
    const steps = []
    for (let k = from; k <= to; k++) {
        const time = k === to ? lastTime : seamFrameTime(k, frames, warmupLoops)
        for (let attempt = 0; ; attempt++) {
            const before = pipeline.frameIndex
            // CanvasRenderer.render() is async for a scene program.
            await render(time)
            if (typeof pipeline.frameIndex !== 'number' || !Number.isFinite(pipeline.frameIndex)) {
                throw new TypeError('renderSeamFrames requires a finite pipeline.frameIndex')
            }
            if (pipeline.frameIndex !== before) break
            if (attempt === 99) throw new Error(`Frame ${k} was never rendered: the runtime skipped it 100 times`)
            await settle()
        }
        steps.push(pipeline.globalUniforms.deltaTime)
    }
    // Finish the phase on the GPU before the canvas capture starts its own deadline.
    if (!isPlainRecord(pipeline.backend) || typeof pipeline.backend.waitForIdle !== 'function') {
        throw new TypeError('renderSeamFrames requires pipeline.backend.waitForIdle')
    }
    await pipeline.backend.waitForIdle()
    return steps
}

/** The frames whose step differs from one frame of the loop, 1 / frames, by more than STEP_TOLERANCE. */
export function irregularSteps(steps, frames) {
    if (!Array.isArray(steps)) throw new Error('steps must be an array')
    if (!Number.isSafeInteger(frames) || frames < 1) throw new Error(`Invalid frame count: ${formatOptionValue(frames)}`)
    const bad = []
    for (let frame = 0; frame < steps.length; frame++) {
        if (!Object.hasOwn(steps, frame)) {
            bad.push({ frame, step: undefined })
            continue
        }
        const step = steps[frame]
        if (typeof step !== 'number' || !(Math.abs(step - 1 / frames) <= STEP_TOLERANCE)) {
            bad.push({ frame, step })
        }
    }
    return bad
}

/**
 * Compare two RGBA frames of 0 to 255 channels.
 * @param {{width: number, height: number, data: ArrayLike<number>}} a
 * @param {{width: number, height: number, data: ArrayLike<number>}} b
 * @returns {{maxDifference: number, pixelsAbove2: number, fractionAbove2: number, meanAbsoluteDifference: number, pixelCount: number}}
 */
function isPixelBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

export function compareSeamFrames(a, b) {
    const aData = ownProp(a, 'data')
    const bData = ownProp(b, 'data')
    if (!isPlainRecord(a) || !isPlainRecord(b) || !aData || !bData) {
        throw new Error('Both frames must provide width, height, and data')
    }
    if (!isPixelBuffer(aData) || !isPixelBuffer(bData)) {
        throw new Error('Frame data must be a typed array or array')
    }
    if ((ArrayBuffer.isView(aData) && aData.buffer?.detached) || (ArrayBuffer.isView(bData) && bData.buffer?.detached)) {
        throw new TypeError('Frame data buffers must not be detached')
    }
    const aWidth = ownProp(a, 'width')
    const aHeight = ownProp(a, 'height')
    const bWidth = ownProp(b, 'width')
    const bHeight = ownProp(b, 'height')
    if (
        !Number.isSafeInteger(aWidth) || !Number.isSafeInteger(aHeight) ||
        aWidth !== bWidth || aHeight !== bHeight ||
        !(aWidth > 0 && aHeight > 0) ||
        aWidth > Math.floor(Number.MAX_SAFE_INTEGER / 4) ||
        aHeight > Math.floor(Number.MAX_SAFE_INTEGER / 4 / aWidth)
    ) {
        throw new Error('Frame dimensions differ or are empty')
    }
    const pixelCount = aWidth * aHeight
    if (aData.length !== pixelCount * 4 || bData.length !== pixelCount * 4) throw new Error('Invalid frame data length')
    const aIsArray = Array.isArray(aData)
    const bIsArray = Array.isArray(bData)
    let pixelsAbove2 = 0
    let maxDifference = 0
    let total = 0
    for (let i = 0; i < aData.length; i += 4) {
        let difference = 0
        for (let c = 0; c < 4; c++) {
            const idx = i + c
            if ((aIsArray && !Object.hasOwn(aData, idx)) || (bIsArray && !Object.hasOwn(bData, idx))) {
                throw new Error(`Non-finite pixel channel at index ${idx}`)
            }
            const av = aData[idx]
            const bv = bData[idx]
            if (!Number.isFinite(av) || !Number.isFinite(bv)) {
                throw new Error(`Non-finite pixel channel at index ${idx}`)
            }
            if (av < 0 || av > 255 || bv < 0 || bv > 255) {
                throw new Error(`Pixel channel out of range at index ${idx}`)
            }
            const channel = Math.abs(av - bv)
            total += channel
            difference = Math.max(difference, channel)
        }
        // A pixel counts as compareFrames() counts it: its largest channel difference is above 2.
        if (difference > 2) pixelsAbove2++
        maxDifference = Math.max(maxDifference, difference)
    }
    return { maxDifference, pixelsAbove2, fractionAbove2: pixelsAbove2 / pixelCount, meanAbsoluteDifference: total / (pixelCount * 4), pixelCount }
}

const BACKENDS = ['webgl2', 'webgpu']
/** The longest that one step in the page may take: the setup, or the frames of one phase. */
const EVALUATE_DEADLINE_MS = 10 * 60_000

function checkOptions({ backend, width, height, frames, warmupLoops }) {
    const requested = backend === 'both' ? BACKENDS : [backend]
    if (!requested.every(name => BACKENDS.includes(name))) {
        throw new Error(`--backend must be webgl2, webgpu or both, not ${formatOptionValue(backend)}`)
    }
    for (const [name, value, least] of [['width', width, 1], ['height', height, 1], ['frames', frames, 1], ['warmup loops', warmupLoops, 0]]) {
        if (!Number.isSafeInteger(value) || value < least) {
            throw new Error(`The ${name} must be an integer of at least ${least}, not ${formatOptionValue(value)}`)
        }
    }
    if (width > Math.floor(Number.MAX_SAFE_INTEGER / 4) || height > Math.floor(Number.MAX_SAFE_INTEGER / 4 / width)) {
        throw new Error(`Frame dimensions exceed safe RGBA byte size: ${width}x${height}`)
    }
    return requested
}

/**
 * Measure the loop seam of a program on each requested backend.
 * @param {string} dsl
 * @param {object} [options]
 * @param {'webgl2'|'webgpu'|'both'} [options.backend]
 * @param {number} [options.width]
 * @param {number} [options.height]
 * @param {number} [options.frames]
 * @param {number} [options.warmupLoops]
 * @param {number[]} [options.seekFrames] - After measuring the seam, compare these loop-relative frames with phase zero.
 * @param {Function} [options.inspectMotion] - Optional W25 probe after the endpoint and timing measurements.
 * @param {string} [options.out] - A directory for the two compared frames of each backend, as PNG files
 * @returns {Promise<{run: object, backends: object[]}>}
 */
export async function measureLoopSeam(dsl, options = {}) {
    if (typeof dsl !== 'string' || !dsl.trim() || dsl.includes('\0')) {
        throw new TypeError('measureLoopSeam requires a non-empty DSL string without NUL bytes')
    }
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('measureLoopSeam options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const backend = ownOr(opts, 'backend', 'both')
    const width = ownOr(opts, 'width', DEFAULT_SIZE.width)
    const height = ownOr(opts, 'height', DEFAULT_SIZE.height)
    const frames = ownOr(opts, 'frames', DEFAULT_FRAMES)
    const warmupLoops = ownOr(opts, 'warmupLoops', 0)
    const out = ownProp(opts, 'out')
    const effects = ownOr(opts, 'effects', null)
    const meshInputs = ownOr(opts, 'meshInputs', [])
    const shared = ownOr(opts, 'shared', null)
    const seekFrames = ownOr(opts, 'seekFrames', [])
    const inspectMotion = ownOr(opts, 'inspectMotion', null)
    if (inspectMotion !== null && inspectMotion !== undefined && typeof inspectMotion !== 'function') {
        throw new TypeError('measureLoopSeam inspectMotion must be a function')
    }
    if (out !== undefined && out !== null && (typeof out !== 'string' || !out.trim() || out.includes('\0'))) {
        throw new TypeError('measureLoopSeam out must be a non-empty directory path string without NUL bytes')
    }
    if (effects !== null && effects !== undefined) {
        if (!Array.isArray(effects)) {
            throw new TypeError('measureLoopSeam effects must be an array of non-empty strings')
        }
        for (let i = 0; i < effects.length; i++) {
            if (!Object.hasOwn(effects, i) || typeof effects[i] !== 'string' || !effects[i].trim() || effects[i].includes('\0')) {
                throw new TypeError('measureLoopSeam effects must be an array of non-empty strings without NUL bytes')
            }
        }
    }
    if (meshInputs !== null && meshInputs !== undefined) {
        if (!Array.isArray(meshInputs)) {
            throw new TypeError('measureLoopSeam meshInputs must be an array')
        }
        for (let i = 0; i < meshInputs.length; i++) {
            if (!Object.hasOwn(meshInputs, i)) {
                throw new TypeError('measureLoopSeam meshInputs entries must be { path, mesh } objects with non-empty strings')
            }
            const item = meshInputs[i]
            const itemPath = ownProp(item, 'path')
            const itemMesh = ownProp(item, 'mesh')
            if (
                !isPlainRecord(item) ||
                typeof itemPath !== 'string' || !itemPath.trim() || itemPath.includes('\0') ||
                typeof itemMesh !== 'string' || !itemMesh.trim() || itemMesh.includes('\0')
            ) {
                throw new TypeError('measureLoopSeam meshInputs entries must be { path, mesh } objects with non-empty strings without NUL bytes')
            }
            if (
                itemPath.startsWith('/') ||
                itemPath.includes('\\') ||
                /\s/.test(itemPath) ||
                itemPath.split('/').some(seg => seg === '' || seg === '.' || seg === '..')
            ) {
                throw new TypeError(`measureLoopSeam meshInputs path must be a normalized relative path: ${formatOptionValue(itemPath)}`)
            }
        }
    }
    let sharedBaseUrl = null
    let sharedBrowser = null
    if (shared !== null && shared !== undefined) {
        sharedBaseUrl = ownProp(shared, 'baseUrl')
        sharedBrowser = ownProp(shared, 'browser')
        if (
            !isPlainRecord(shared) ||
            typeof sharedBaseUrl !== 'string' || !sharedBaseUrl.trim() || sharedBaseUrl.includes('\0') ||
            !isPlainRecord(sharedBrowser)
        ) {
            throw new TypeError('measureLoopSeam shared must be a plain object with baseUrl and browser')
        }
        if (/\s/.test(sharedBaseUrl)) {
            throw new TypeError(`measureLoopSeam shared.baseUrl must not contain whitespace: ${formatOptionValue(sharedBaseUrl)}`)
        }
        let parsedBaseUrl
        try {
            parsedBaseUrl = new URL(sharedBaseUrl)
        } catch {
            throw new TypeError(`measureLoopSeam shared.baseUrl must be a valid http(s) URL: ${formatOptionValue(sharedBaseUrl)}`)
        }
        if ((parsedBaseUrl.protocol !== 'http:' && parsedBaseUrl.protocol !== 'https:') || parsedBaseUrl.search || parsedBaseUrl.hash) {
            throw new TypeError(`measureLoopSeam shared.baseUrl must be a valid http(s) base URL without query or fragment: ${formatOptionValue(sharedBaseUrl)}`)
        }
    }
    const requested = checkOptions({ backend, width, height, frames, warmupLoops })
    const { phase0, phase1 } = seamFrames(frames, warmupLoops)
    if (!Array.isArray(seekFrames)) {
        throw new TypeError('seekFrames must be an array of frame indices')
    }
    for (let i = 0; i < seekFrames.length; i++) {
        if (!Object.hasOwn(seekFrames, i)) {
            throw new Error(`Invalid seek frame: ${formatOptionValue(undefined)}`)
        }
        const frame = seekFrames[i]
        if (!Number.isInteger(frame) || frame < 0 || frame > frames) throw new Error(`Invalid seek frame: ${formatOptionValue(frame)}`)
    }
    if (shared !== null && shared !== undefined) {
        if (typeof sharedBrowser.version !== 'function' || typeof sharedBrowser.newPage !== 'function') {
            throw new TypeError('measureLoopSeam shared.browser must provide version() and newPage() methods')
        }
    }
    const [{ PNG }, fs, path, { execFileSync }, { fileURLToPath }, { launchShaderTestBrowser }, { isReadbackPerformanceWarning }, { withPageDeadline }] = await Promise.all([
        import('pngjs'), import('node:fs/promises'), import('node:path'), import('node:child_process'),
        import('node:url'), import('./shader-test-browser.mjs'), import('./shader-parity-attestation.mjs'), import('./agreement-browser.mjs'),
    ])
    if (out) {
        const outStat = await fs.stat(out).catch(() => null)
        if (outStat && !outStat.isDirectory()) {
            throw new Error(`measureLoopSeam out must not be an existing file: ${out}`)
        }
    }
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    process.env.SHADE_PROJECT_ROOT ??= root
    const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    const run = {
        type: 'run', source: git(['rev-parse', 'HEAD']), dirty: git(['status', '--porcelain']) !== '',
        size: { width, height }, frames, warmupLoops, settleRenders: SETTLE_RENDERS,
    }
    const backends = []
    const ownsSession = !shared
    let releaseServer = null
    let baseUrl = sharedBaseUrl
    let browser = sharedBrowser
    try {
        if (ownsSession) {
            if (!process.env.SHADE_EFFECTS_DIR) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
            const harness = await import('../../vendor/shade-mcp/harness/index.js')
            releaseServer = harness.releaseServer
            baseUrl = await harness.acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
            browser = await launchShaderTestBrowser()
        }
        const browserBuild = browser.version()
        for (const name of requested) {
            const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
            const errors = []
            page.on('pageerror', error => errors.push(error.message))
            page.on('console', message => {
                if (isReadbackPerformanceWarning(message.type(), message.text())) return
                if (['warning', 'error'].includes(message.type())) errors.push(message.text())
            })
            page.on('response', response => { if (response.status() >= 400) errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`) })
            await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseUrl).origin ? route.continue() : route.abort())
            const failIfErrors = stage => { if (errors.length) throw new Error(`${stage}: ${errors.join('; ')}`) }
            const evaluate = (fn, arg) => withPageDeadline(page, () => page.evaluate(fn, arg), EVALUATE_DEADLINE_MS)
            const readFrame = async () => {
                const frame = PNG.sync.read(await page.locator('canvas').screenshot())
                if (frame.width !== width || frame.height !== height) throw new Error(`presented ${frame.width}x${frame.height}, not ${width}x${height}`)
                return frame
            }
            try {
                await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                await page.setContent(`<style>body{margin:0;background:#000}canvas{display:block}</style><canvas width="${width}" height="${height}"></canvas>`)
                const gpu = await evaluate(setUpProgram, { baseUrl, backend: name, width, height, dsl, effects, meshInputs })
                failIfErrors('setup')
                await evaluate(renderPhase, { baseUrl, frames, warmupLoops, from: 0, to: phase0 })
                failIfErrors('render')
                const first = await readFrame()
                await evaluate(renderPhase, { baseUrl, frames, warmupLoops, from: phase0 + 1, to: phase1 })
                failIfErrors('render')
                const last = await readFrame()
                const steps = await evaluate(() => window.loopSeam.steps)
                if (out) {
                    await fs.mkdir(out, { recursive: true })
                    await fs.writeFile(path.join(out, `${name}-phase0.png`), PNG.sync.write(first))
                    await fs.writeFile(path.join(out, `${name}-phase1.png`), PNG.sync.write(last))
                }
                const result = { type: 'backend', backend: name, ...compareSeamFrames(first, last), irregularSteps: irregularSteps(steps, frames), gpu, browser: browserBuild }
                if (seekFrames.length) {
                    result.seeks = []
                    for (const frame of seekFrames) {
                        const index = phase0 + frame
                        await evaluate(renderPhase, { baseUrl, frames, warmupLoops, from: index, to: index })
                        result.seeks.push(compareSeamFrames(first, await readFrame()))
                        failIfErrors('seek')
                    }
                }
                if (inspectMotion) result.motion = await inspectMotion({ evaluate, readFrame, failIfErrors, first })
                backends.push(result)
            } catch (error) {
                // The cause, without Playwright's prefix and the page's stack.
                const cause = extractErrorMessage(error).replace(/^page\.evaluate: (Error: )?/, '').split('\n').filter(line => !/^\s+at /.test(line)).join('; ')
                throw new Error(`${name}: ${cause}`)
            } finally {
                await page.close()
            }
        }
    } finally {
        if (ownsSession) {
            try { await browser?.close() } finally { if (releaseServer) await releaseServer() }
        }
    }
    return { run, backends }
}

// In the page: compile the program on the requested backend, bind its inputs
// as the agreement harness does, and settle it. Returns the GPU.
async function setUpProgram({ baseUrl, backend, width, height, dsl, effects, meshInputs }) {
    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
    const { ProgramState } = await import(`${baseUrl}/demo/shaders/lib/program-state.js`)
    const { UIController } = await import(`${baseUrl}/demo/shaders/lib/demo-ui.js`)
    const { seamTextureId } = await import(`${baseUrl}/scripts/lib/loop-seam.mjs`)
    const errors = []
    let adapterInfo = null
    if (navigator.gpu) {
        const request = navigator.gpu.requestAdapter.bind(navigator.gpu)
        navigator.gpu.requestAdapter = async (...args) => {
            const adapter = await request(...args)
            if (adapter) adapterInfo = Object.fromEntries(['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter'].map(key => [key, adapter.info[key]]))
            return adapter
        }
    }
    const r = new CanvasRenderer({ canvas: document.querySelector('canvas'), width, height, basePath: baseUrl,
        useBundles: true, bundlePath: `${baseUrl}/effects`,
        preferWebGPU: backend === 'webgpu', onError: error => errors.push(error.message || String(error)) })
    const manifest = await r.loadManifest()
    const toLoad = Array.isArray(effects) && effects.length > 0 ? effects : Object.keys(manifest)
    await r.loadEffects(toLoad)
    const image = new Image()
    image.src = `${baseUrl}/demo/shaders/img/testcard.png`
    await image.decode()
    const audio = r.setAudioState()
    audio.waveform.set(Float32Array.from({ length: 128 }, (_, i) => i / 127))
    audio.spectrum.set(Float32Array.from({ length: 128 }, (_, i) => (127 - i) / 127))
    const midi = r.setMidiState()
    midi.channels[1].noteOn(48, 110, { time: 0, order: 1 })
    midi.channels[3].noteOn(67, 75, { time: 0, order: 2 })
    try {
        await r.compile(dsl)
    } catch (error) {
        // The compiler throws diagnostics as plain objects as well as errors.
        let detail = error?.message || error?.diagnostics?.map(d => d.message).join('; ')
        if (!detail) {
            try {
                detail = JSON.stringify(error)
            } catch {
                detail = String(error)
            }
        }
        throw new Error(`The program did not compile: ${detail}`)
    }
    r.stop()
    if (errors.length) throw new Error(`The program did not compile: ${errors.join('\n')}`)
    const actual = r.pipeline.backend.getName().toLowerCase()
    if (actual !== backend) throw new Error(`${backend} is not available: the renderer ran ${actual}`)
    let gpu = adapterInfo
    const gl = r.pipeline.backend.gl
    if (gl) {
        const debug = gl.getExtension('WEBGL_debug_renderer_info')
        gpu = { renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER), vendor: gl.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : gl.VENDOR) }
    }
    // The settle render, at time 0, before the inputs are bound.
    await r.render(0)
    const loadedMeshes = new Set()
    for (const mesh of meshInputs || []) {
        const loaded = await r.loadOBJFromURL(`${baseUrl}/${mesh.path}`, mesh.mesh)
        if (!loaded?.success || !loaded.vertexCount) throw new Error(`Mesh fixture did not load: ${mesh.path} ${loaded?.error || ''}`)
        loadedMeshes.add(mesh.mesh)
    }
    const uploaded = new Set()
    for (const pass of r.pipeline.graph.passes) {
        if (uploaded.has(pass.stepIndex)) continue
        uploaded.add(pass.stepIndex)
        const effect = r.loadedEffects.get(pass.effectKey?.replace('.', '/'))?.instance
        if (effect?.externalTexture === 'textTex') {
            const state = new ProgramState()
            state.fromDsl(dsl)
            const params = state.getStepValues(`step_${pass.stepIndex}`)
            const ui = Object.create(UIController.prototype)
            ui._renderer = r
            ui._programState = state
            ui._textInputs = new Map([[pass.stepIndex, {
                ...params, textContent: params.text, canvas: document.createElement('canvas'),
                textureId: seamTextureId(pass, effect.externalTexture),
            }]])
            ui._renderTextToCanvas(pass.stepIndex)
            r.applyStepParameterValues({ [`step_${pass.stepIndex}`]: { textSize: state.getStepValues(`step_${pass.stepIndex}`).textSize } })
        } else if (effect?.externalTexture) {
            const id = seamTextureId(pass, effect.externalTexture)
            const upload = r.updateTextureFromSource(id, image, { flipY: false })
            if (!upload?.width) throw new Error(`Input upload failed: ${id}`)
            r.applyStepParameterValues({ [`step_${pass.stepIndex}`]: { imageSize: [upload.width, upload.height] } })
        }
        if (effect?.externalMesh && !loadedMeshes.has(effect.externalMesh)) {
            const source = Object.values(effect.builtinMeshes || {})[0]
            if (!source) throw new Error(`No standard mesh for ${pass.effectKey}`)
            const loaded = await r.loadOBJFromURL(`${baseUrl}/${source}`, effect.externalMesh)
            if (!loaded.success || !loaded.vertexCount) throw new Error(`Mesh upload failed: ${pass.effectKey}`)
        }
    }
    await r.pipeline.whenAsyncInitsSettled()
    if (errors.length) throw new Error(`The program did not render: ${errors.join('\n')}`)
    window.loopSeam = { renderer: r, errors, steps: [] }
    return gpu
}

// In the page: render frames `from` to `to`, and wait until the GPU has done them.
async function renderPhase({ baseUrl, frames, warmupLoops, from, to }) {
    const { renderSeamFrames } = await import(`${baseUrl}/scripts/lib/loop-seam.mjs`)
    const { renderer, errors, steps } = window.loopSeam
    // A render that throws does not advance the frame either. Name its cause
    // instead of retrying it as a skipped render.
    const render = async time => {
        if (!renderer.pipeline || renderer.isContextLost) throw new Error('The program did not render: the renderer has no pipeline or lost its context')
        await renderer.render(time)
        if (errors.length) throw new Error(`The program did not render: ${errors.join('; ')}`)
    }
    steps.push(...await renderSeamFrames({
        pipeline: renderer.pipeline, render, frames, warmupLoops, from, to,
        settle: () => renderer.pipeline.whenAsyncInitsSettled(),
    }))
    if (errors.length) throw new Error(`The program did not render: ${errors.join('\n')}`)
}
