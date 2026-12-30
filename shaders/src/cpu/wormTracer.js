/**
 * CPU worm tracer for one-shot canvas rendering.
 * Draws worm trails onto a Canvas 2D context with proper alpha.
 */

const TAU = Math.PI * 2
const MAX_FLOW_FREQ = 4096
const MAX_FLOW_FIELD_ELEMENTS = 16384 * 16384
const MAX_WORM_COUNT = 1000000
const MAX_WORM_ITERATIONS = 1000000
const applyMethod = Reflect.apply

function safeNumber(value, fallback = 0) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : fallback
    if (typeof value === 'symbol' || typeof value === 'bigint' || value === null || value === undefined) return fallback
    try {
        const number = Number(value)
        return Number.isFinite(number) ? number : fallback
    } catch {
        return fallback
    }
}

function formatValue(value) {
    if (typeof value === 'string') return value
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

function ownProp(obj, key) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined
    return Object.hasOwn(obj, key) ? obj[key] : undefined
}

/**
 * Longest stretch, in milliseconds, that the tracer draws before it gives the
 * event loop a turn. A worm is never split, so a slice can run one worm past
 * this.
 */
export const WORM_TRACE_SLICE_MS = 8

function now() {
    const clock = globalThis.performance
    const measure = clock?.now
    return typeof measure === 'function' ? applyMethod(measure, clock, []) : Date.now()
}

/**
 * Give the event loop one turn. Browsers clamp nested zero-delay timers, so a
 * message on a fresh channel is used wherever one exists.
 * @returns {Promise<void>}
 */
function yieldToEventLoop() {
    const Channel = globalThis.MessageChannel
    if (typeof Channel !== 'function') {
        return new Promise(resolve => setTimeout(resolve, 0))
    }
    return new Promise(resolve => {
        const { port1, port2 } = new Channel()
        port1.onmessage = () => {
            port1.close?.()
            port2.close?.()
            resolve()
        }
        port2.postMessage(null)
    })
}

/**
 * Simple seeded PRNG (PCG-based)
 */
export class SeededRNG {
    constructor(seed) {
        this.state = ((safeNumber(seed, 0) >>> 0) * 747796405 + 2891336453) >>> 0
    }
    next() {
        this.state = (this.state * 747796405 + 2891336453) >>> 0
        const word = (((this.state >>> ((this.state >>> 28) + 4)) ^ this.state) * 277803737) >>> 0
        return ((word >>> 22) ^ word) >>> 0
    }
    float() {
        return this.next() / 4294967295
    }
    int(min, max) {
        const draw = this.next()
        const safeMin = safeNumber(min, NaN)
        const safeMax = safeNumber(max, NaN)
        const lo = Math.trunc(Math.min(safeMin, safeMax))
        const hi = Math.trunc(Math.max(safeMin, safeMax))
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return 0
        const span = hi - lo + 1
        if (!Number.isFinite(span) || span <= 1) return lo
        return lo + (draw % span)
    }
    normal(mean = 0, std = 1) {
        const safeMean = safeNumber(mean, 0)
        const safeStd = safeNumber(std, 1)
        const u1 = Math.max(this.float(), 1e-10)
        const u2 = this.float()
        const radius = Math.sqrt(-2 * Math.log(u1))
        const cosine = Math.cos(TAU * u2)
        const scaled = safeStd * radius
        return safeMean + (Number.isFinite(scaled) ? scaled * cosine : safeStd * (radius * cosine))
    }
}

/**
 * Generate a low-frequency value noise field for worm flow direction.
 * Returns Float32Array of w*h values in [0, 1].
 */
function valueNoiseField(w, h, freq, rng) {
    const safeW = Number.isFinite(w) && w > 0 ? Math.max(1, Math.floor(w)) : 0
    const safeH = Number.isFinite(h) && h > 0 ? Math.max(1, Math.floor(h)) : 0
    const fieldElements = safeW * safeH
    if (!Number.isFinite(fieldElements) || fieldElements > MAX_FLOW_FIELD_ELEMENTS) {
        throw new RangeError(`valueNoiseField: flowField dimensions ${safeW}x${safeH} exceed maximum safe element count ${MAX_FLOW_FIELD_ELEMENTS}`)
    }
    const safeFreq = Number.isFinite(freq) && freq > 0 ? freq : 0
    if (safeFreq > MAX_FLOW_FREQ) {
        throw new RangeError(`valueNoiseField: flowFreq must be <= ${MAX_FLOW_FREQ} (got ${freq})`)
    }
    const gw = Math.ceil(safeFreq) + 2
    const gh = Math.ceil(safeFreq) + 2
    const grid = new Float32Array(gw * gh)
    for (let i = 0, count = grid.length; i < count; i++) grid[i] = rng.float()

    const field = new Float32Array(safeW * safeH)
    for (let y = 0; y < safeH; y++) {
        for (let x = 0; x < safeW; x++) {
            const fx = (x / safeW) * safeFreq
            const fy = (y / safeH) * safeFreq
            const ix = Math.floor(fx)
            const iy = Math.floor(fy)
            const dx = fx - ix
            const dy = fy - iy
            const sx = dx * dx * (3 - 2 * dx)
            const sy = dy * dy * (3 - 2 * dy)
            const tl = grid[iy * gw + ix]
            const tr = grid[iy * gw + ix + 1]
            const bl = grid[(iy + 1) * gw + ix]
            const br = grid[(iy + 1) * gw + ix + 1]
            field[y * safeW + x] = (tl * (1 - sx) + tr * sx) * (1 - sy) +
                                (bl * (1 - sx) + br * sx) * sy
        }
    }
    return field
}

/**
 * Trace worms onto a canvas 2D context.
 *
 * @param {CanvasRenderingContext2D} ctx - 2D context to draw on
 * @param {Object} opts
 * @param {number} opts.width - Canvas width
 * @param {number} opts.height - Canvas height
 * @param {number} opts.seed - Seed for deterministic PRNG
 * @param {number} opts.density - Worm count scaling (used as: maxDim * density)
 * @param {number} opts.kink - Flow field influence multiplier
 * @param {number} opts.stride - Base stride in normalized units
 * @param {number} opts.strideDeviation - Stride randomness std dev
 * @param {number} opts.duration - Controls iteration count: sqrt(minDim) * duration
 * @param {string} opts.behavior - 'obedient' | 'unruly' | 'chaotic'
 * @param {number} opts.flowFreq - Frequency of the flow noise field
 * @param {number} opts.lineWidth - Trail width in pixels
 * @param {function} opts.colorFn - (rng, wormIndex) => {r, g, b, a}
 * @param {function} opts.isCancelled - () => boolean
 * @param {function} opts.onProgress - (canvas) => void, called for progressive upload
 * @returns {Promise<void>}
 */
export async function traceWorms(ctx, opts) {
    if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) {
        throw new TypeError('traceWorms: ctx must be a non-null 2D canvas context object')
    }
    const width = ownProp(opts, 'width')
    const height = ownProp(opts, 'height')
    const seed = ownProp(opts, 'seed')
    const density = ownProp(opts, 'density')
    const kink = ownProp(opts, 'kink')
    const stride = ownProp(opts, 'stride')
    const strideDeviation = ownProp(opts, 'strideDeviation')
    const duration = ownProp(opts, 'duration')
    const behavior = ownProp(opts, 'behavior')
    const flowFreq = ownProp(opts, 'flowFreq')
    const colorFn = ownProp(opts, 'colorFn')
    const lineWidth = ownProp(opts, 'lineWidth')
    const isCancelled = ownProp(opts, 'isCancelled')
    const onProgress = ownProp(opts, 'onProgress')

    if (typeof colorFn !== 'function') {
        throw new TypeError('traceWorms: colorFn must be a function')
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new RangeError(`traceWorms: width and height must be positive finite numbers (got ${formatValue(width)}x${formatValue(height)})`)
    }
    const checkCancelled = typeof isCancelled === 'function' ? isCancelled : () => false
    const reportProgress = typeof onProgress === 'function' ? onProgress : null
    const fieldW = Math.max(1, Math.floor(width))
    const fieldH = Math.max(1, Math.floor(height))
    const fieldElements = fieldW * fieldH
    if (!Number.isFinite(fieldElements) || fieldElements > MAX_FLOW_FIELD_ELEMENTS) {
        throw new RangeError(`traceWorms: flowField dimensions ${fieldW}x${fieldH} exceed maximum safe element count ${MAX_FLOW_FIELD_ELEMENTS}`)
    }
    const safeFlowFreq = Number.isFinite(flowFreq) && flowFreq > 0 ? flowFreq : 0
    if (safeFlowFreq > MAX_FLOW_FREQ) {
        throw new RangeError(`traceWorms: flowFreq must be <= ${MAX_FLOW_FREQ} (got ${flowFreq})`)
    }
    const safeDensity = Number.isFinite(density) && density > 0 ? density : 0
    const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0
    const safeKink = Number.isFinite(kink) ? kink : 0
    const safeStride = Number.isFinite(stride) ? stride : 0
    const safeStrideDeviation = Number.isFinite(strideDeviation) ? strideDeviation : 0
    const safeLineWidth = Number.isFinite(lineWidth) && lineWidth > 0 ? lineWidth : 1

    const minDim = Math.min(width, height)
    const maxDim = Math.max(width, height)
    const count = Math.max(1, Math.floor(maxDim * safeDensity))
    if (count > MAX_WORM_COUNT) {
        throw new RangeError(`traceWorms: worm count ${count} exceeds maximum safe limit ${MAX_WORM_COUNT}`)
    }
    const iterations = Math.max(1, Math.floor(Math.sqrt(minDim) * safeDuration))
    if (iterations > MAX_WORM_ITERATIONS) {
        throw new RangeError(`traceWorms: worm iterations ${iterations} exceeds maximum safe limit ${MAX_WORM_ITERATIONS}`)
    }
    const beginPath = ctx.beginPath
    const moveTo = ctx.moveTo
    const lineTo = ctx.lineTo
    const stroke = ctx.stroke
    if (
        typeof beginPath !== 'function' ||
        typeof moveTo !== 'function' ||
        typeof lineTo !== 'function' ||
        typeof stroke !== 'function'
    ) {
        throw new TypeError('traceWorms: ctx must provide beginPath, moveTo, lineTo, and stroke methods')
    }

    // Progress is uploaded after every third worm and at the end, as it always
    // was. The event loop gets a turn at the end of each time slice instead;
    // a cancellation seen after a turn stops the trace before it draws or
    // uploads again.
    let sliceStart = now()
    const endSlice = async () => {
        await yieldToEventLoop()
        sliceStart = now()
    }

    const safeSeed = safeNumber(seed, 0)
    const rng = new SeededRNG(safeSeed)
    const strideScale = maxDim / 1024

    // Generate flow field
    const flowField = valueNoiseField(fieldW, fieldH, safeFlowFreq, new SeededRNG(safeSeed * 31337))

    // For obedient behavior, all worms share one base rotation
    const sharedRot = rng.float() * TAU

    // Initialize worms
    const worms = []
    for (let i = 0; i < count; i++) {
        const x = rng.float() * width
        const y = rng.float() * height
        const rawStride = rng.normal(safeStride, safeStrideDeviation) * strideScale
        const rot = behavior === 'obedient' ? sharedRot : rng.float() * TAU
        const rawColor = colorFn(rng, i)
        const rawR = ownProp(rawColor, 'r')
        const rawG = ownProp(rawColor, 'g')
        const rawB = ownProp(rawColor, 'b')
        const rawA = ownProp(rawColor, 'a')
        const color = {
            r: Number.isFinite(rawR) ? rawR : 0,
            g: Number.isFinite(rawG) ? rawG : 0,
            b: Number.isFinite(rawB) ? rawB : 0,
            a: Number.isFinite(rawA) ? rawA : 1
        }
        Object.defineProperty(worms, i, {
            __proto__: null,
            value: { x, y, stride: Number.isFinite(rawStride) ? rawStride : 0, rot, color },
            enumerable: true,
            writable: true,
            configurable: true
        })
    }

    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.lineWidth = safeLineWidth

    // Trace each worm
    let progressCanvas
    for (let w = 0; w < count; w++) {
        if (checkCancelled()) return

        const worm = worms[w]
        const { r, g, b, a } = worm.color

        let wx = worm.x
        let wy = worm.y

        for (let iter = 0; iter < iterations; iter++) {
            // Exposure ramp: 0 → 1 → 0 over lifetime
            const t = iterations > 1 ? iter / (iterations - 1) : 1
            const exposure = 1 - Math.abs(1 - t * 2)

            // Flow field lookup (wrap coordinates)
            const fx = Math.min(fieldW - 1, Math.floor(((wx % fieldW) + fieldW) % fieldW))
            const fy = Math.min(fieldH - 1, Math.floor(((wy % fieldH) + fieldH) % fieldH))
            const fieldVal = flowField[fy * fieldW + fx]
            let angle = fieldVal * TAU * safeKink

            if (behavior === 'obedient') {
                angle += sharedRot
            } else {
                angle += worm.rot
            }

            const newX = wx + Math.sin(angle) * worm.stride
            const newY = wy + Math.cos(angle) * worm.stride
            if (!Number.isFinite(newX) || !Number.isFinite(newY)) break

            // Draw segment with alpha modulated by exposure
            ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${a * exposure})`
            applyMethod(beginPath, ctx, [])
            applyMethod(moveTo, ctx, [wx, wy])
            applyMethod(lineTo, ctx, [newX, newY])
            applyMethod(stroke, ctx, [])

            wx = newX
            wy = newY
        }

        if (w % 3 === 0 && reportProgress) {
            if (w === 0) progressCanvas = ctx.canvas
            reportProgress(progressCanvas)
        }
        // The last worm's turn is the final one below, after the final upload,
        // so no upload can follow a turn without a cancellation check.
        if (w < count - 1 && now() - sliceStart >= WORM_TRACE_SLICE_MS) await endSlice()
    }

    // Upload the final drawing, and give the event loop a turn before the
    // caller starts its next layer.
    if (reportProgress) reportProgress(progressCanvas)
    await endSlice()
}
