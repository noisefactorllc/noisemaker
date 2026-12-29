import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { test } from 'node:test'
import * as tracer from '../src/cpu/wormTracer.js'

// The worm tracer draws fibers, scratches and stray hair on a CPU canvas in an
// asyncInit. It must keep the page responsive without waiting on clamped
// zero-delay timers, and its scheduling must never change what it draws.

const SLICE_MS = tracer.WORM_TRACE_SLICE_MS ?? 8

const configs = [
    { width: 64, height: 64, seed: 7, density: 1, kink: 1.5, stride: 1, strideDeviation: 0.05, duration: 1.2, behavior: 'obedient', flowFreq: 3, lineWidth: 1 },
    { width: 48, height: 32, seed: 11, density: 0.75, kink: 3, stride: 1.5, strideDeviation: 0.25, duration: 2, behavior: 'unruly', flowFreq: 2.5, lineWidth: 0.5 },
    { width: 40, height: 56, seed: 23, density: 1.25, kink: 0.5, stride: 0.75, strideDeviation: 0.5, duration: 1, behavior: 'chaotic', flowFreq: 4, lineWidth: 2 },
]
const colorFn = (rng, i) => ({ r: Math.floor(rng.float() * 256), g: i % 256, b: Math.floor(rng.float() * 256), a: rng.float() })

// SHA-256 of every drawing operation for the configs above, recorded from the
// tracer before its scheduling changed.
const DRAWING_SHA256 = '360eafa924c7f12203804230a14b178f0bea09a5d43d135307c895ac916d5215'

/**
 * Run traceWorms with a fake clock that advances only when a segment is
 * stroked, and record strokes, progress uploads and every way of yielding.
 */
async function trace(config, { strokeMs = 0, onYield = () => {}, isCancelled = () => false } = {}) {
    let clock = 0
    const events = []
    const ops = []
    const performanceDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'performance')
    const channelDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'MessageChannel')
    const realSetTimeout = globalThis.setTimeout
    const yielded = kind => {
        events.push({ kind, at: clock })
        onYield()
    }
    class CountingChannel {
        constructor() {
            this.port1 = { onmessage: null, close() {} }
            const port1 = this.port1
            this.port2 = {
                postMessage() {
                    yielded('yield')
                    setImmediate(() => port1.onmessage?.({ data: null }))
                },
            }
        }
    }
    Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'MessageChannel', { value: CountingChannel, configurable: true, writable: true })
    globalThis.setTimeout = (callback, delay, ...args) => {
        if (!delay) yielded('timer')
        return realSetTimeout(callback, delay, ...args)
    }
    const ctx = {
        canvas: {},
        beginPath() { ops.push('b') },
        moveTo(x, y) { ops.push(`m${x},${y}`) },
        lineTo(x, y) { ops.push(`l${x},${y}`) },
        stroke() {
            ops.push(`s${this.strokeStyle}|${this.lineWidth}|${this.lineCap}|${this.lineJoin}`)
            events.push({ kind: 'stroke', at: clock })
            clock += strokeMs
        },
    }
    try {
        await tracer.traceWorms(ctx, {
            ...config, colorFn, isCancelled,
            onProgress: canvas => {
                assert.equal(canvas, ctx.canvas)
                events.push({ kind: 'progress', at: clock })
            },
        })
    } finally {
        globalThis.setTimeout = realSetTimeout
        Object.defineProperty(globalThis, 'performance', performanceDescriptor)
        if (channelDescriptor) Object.defineProperty(globalThis, 'MessageChannel', channelDescriptor)
        else delete globalThis.MessageChannel
    }
    return { events, ops }
}

const strokesPerWorm = config => Math.max(1, Math.floor(Math.sqrt(Math.min(config.width, config.height)) * config.duration))
const wormCount = config => Math.max(1, Math.floor(Math.max(config.width, config.height) * config.density))

test('scheduling never changes the drawing operations, their order or the random sequence', async () => {
    const hash = crypto.createHash('sha256')
    for (const config of configs) {
        const { ops } = await trace(config, { strokeMs: 0.37 })
        hash.update(ops.join('\n'))
        hash.update('\n--\n')
    }
    assert.equal(hash.digest('hex'), DRAWING_SHA256)
})

test('the tracer never waits on a zero-delay timer', async () => {
    for (const config of configs) {
        const { events } = await trace(config, { strokeMs: 0.05 })
        assert.deepEqual(events.filter(event => event.kind === 'timer'), [], `${config.behavior}: waited on a clamped timer`)
    }
})

test('cheap worms share a time slice instead of yielding every few worms', async () => {
    const config = configs[0]
    const strokeMs = 0.05
    const { events } = await trace(config, { strokeMs })
    const total = wormCount(config) * strokesPerWorm(config) * strokeMs
    const turns = events.filter(event => event.kind === 'yield' || event.kind === 'timer').length
    assert.ok(turns >= 1, 'the tracer gives the event loop at least one turn')
    assert.ok(turns <= Math.ceil(total / SLICE_MS) + 1, `${turns} turns for ${total} ms of drawing`)
})

test('expensive worms yield after each worm, so no slice runs past one worm beyond the budget', async () => {
    const config = configs[1]
    const strokeMs = 2
    const wormMs = strokesPerWorm(config) * strokeMs
    assert.ok(wormMs > SLICE_MS, 'each worm in this case is longer than a slice')
    const { events } = await trace(config, { strokeMs })
    let last = 0
    for (const event of events) {
        if (event.kind === 'stroke') assert.ok(event.at - last < SLICE_MS + wormMs, `drew ${event.at - last} ms without a turn`)
        if (event.kind === 'yield' || event.kind === 'timer') last = event.at
    }
})

test('progress is uploaded after every third worm and at the end, whatever the slices', async () => {
    for (const config of configs) {
        for (const strokeMs of [0, 0.05, 2]) {
            const { events } = await trace(config, { strokeMs })
            let strokes = 0
            const uploads = []
            for (const event of events) {
                if (event.kind === 'stroke') strokes++
                if (event.kind === 'progress') uploads.push(strokes)
            }
            const perWorm = strokesPerWorm(config)
            const expected = []
            for (let w = 0; w < wormCount(config); w += 3) expected.push((w + 1) * perWorm)
            expected.push(wormCount(config) * perWorm)
            assert.deepEqual(uploads, expected, `${config.behavior} at ${strokeMs} ms per segment: uploads after the same strokes`)
        }
    }
})

test('the trace ends with its final upload and then a turn, so the next layer starts a fresh slice', async () => {
    const { events } = await trace(configs[0], { strokeMs: 0.05 })
    const kinds = events.map(event => event.kind).filter(kind => kind !== 'stroke')
    assert.deepEqual(kinds.slice(-2), ['progress', 'yield'])
})

test('cancellation seen at a turn stops drawing and uploading', async () => {
    let cancelled = false
    let turns = 0
    const { events } = await trace(configs[0], {
        strokeMs: 0.5,
        isCancelled: () => cancelled,
        onYield: () => { if (++turns === 2) cancelled = true },
    })
    const cancelIndex = events.filter(event => event.kind !== 'stroke').findIndex((event, index, list) =>
        (event.kind === 'yield' || event.kind === 'timer') && list.slice(0, index + 1).filter(item => item.kind === 'yield' || item.kind === 'timer').length === 2)
    assert.ok(cancelIndex >= 0, 'the trace reached its second turn')
    let seen = 0
    const after = events.filter(event => {
        if (event.kind === 'yield' || event.kind === 'timer') seen++
        return seen >= 2 && event.kind !== 'yield' && event.kind !== 'timer'
    })
    assert.deepEqual(after, [], 'nothing is drawn or uploaded after cancellation')
})

test('a cancellation seen at any turn, the last worm\'s included, stops all drawing and uploading', async () => {
    const isTurn = event => event.kind === 'yield' || event.kind === 'timer'
    const cases = [
        // One worm longer than a slice: its only turns are the slice's and the final one.
        { config: { ...configs[0], density: 0.01 }, strokeMs: 10 },
        // Every worm longer than a slice.
        { config: configs[1], strokeMs: 2 },
    ]
    for (const { config, strokeMs } of cases) {
        const uncancelled = (await trace(config, { strokeMs })).events.filter(isTurn).length
        assert.ok(uncancelled >= 1)
        for (let cancelAt = 1; cancelAt <= uncancelled; cancelAt++) {
            let cancelled = false
            let turns = 0
            const { events } = await trace(config, {
                strokeMs,
                isCancelled: () => cancelled,
                onYield: () => { if (++turns === cancelAt) cancelled = true },
            })
            const turnIndex = events.findIndex(event => isTurn(event) && events.slice(0, events.indexOf(event) + 1).filter(isTurn).length === cancelAt)
            assert.ok(turnIndex >= 0, `${config.behavior}: turn ${cancelAt} happened`)
            assert.deepEqual(events.slice(turnIndex + 1).filter(event => !isTurn(event)), [],
                `${config.behavior}, ${wormCount(config)} worms: nothing is drawn or uploaded after a cancellation at turn ${cancelAt}`)
        }
    }
})

test('with the real event loop, a trace completes without zero-delay timers', async () => {
    const realSetTimeout = globalThis.setTimeout
    let timers = 0
    globalThis.setTimeout = (callback, delay, ...args) => {
        if (!delay) timers++
        return realSetTimeout(callback, delay, ...args)
    }
    const ops = []
    const ctx = { canvas: {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { ops.push(1) } }
    try {
        await tracer.traceWorms(ctx, { ...configs[2], colorFn, isCancelled: () => false, onProgress: () => {} })
    } finally {
        globalThis.setTimeout = realSetTimeout
    }
    assert.equal(ops.length, wormCount(configs[2]) * strokesPerWorm(configs[2]))
    assert.equal(timers, 0)
})

test('SeededRNG.normal keeps representable samples when the scaled radius overflows', () => {
    const rng = new tracer.SeededRNG(0)
    const draws = [0.5, 1 / 6]
    rng.float = () => draws.shift()
    const sample = rng.normal(0, Number.MAX_VALUE)
    assert.ok(Math.abs(sample / Number.MAX_VALUE - Math.sqrt(2 * Math.LN2) / 2) < 1e-15)
    assert.equal(draws.length, 0)
})

test('SeededRNG.normal falls back after non-finite numeric coercion', () => {
    for (const input of ['bad', 'Infinity', { valueOf: () => -Infinity }]) {
        const rng = new tracer.SeededRNG(5)
        assert.equal(rng.normal(input, input), new tracer.SeededRNG(5).normal())
    }
    assert.equal(new tracer.SeededRNG(5).normal('7', '0'), 7)
})

test('SeededRNG.int normalizes reversed and adjacent bounds without NaN (GAP-236)', () => {
    const rng = new tracer.SeededRNG(1)
    for (let i = 0; i < 32; i++) {
        const adj = rng.int(5, 4)
        assert.ok(Number.isInteger(adj) && adj >= 4 && adj <= 5, `int(5, 4) out of [4, 5]: ${adj}`)
        const rev = rng.int(5, 2)
        assert.ok(Number.isInteger(rev) && rev >= 2 && rev <= 5, `int(5, 2) out of [2, 5]: ${rev}`)
        assert.equal(rng.int(3, 3), 3, 'equal bounds return bound')
    }
    assert.ok(Number.isFinite(rng.int(NaN, 5)), 'non-finite bound returns finite integer')
})

test('traceWorms guards negative/non-finite flowFreq, invalid dimensions, and omitted isCancelled (GAP-236)', async () => {
    for (const badFreq of [-1, -5.5, NaN, Infinity, -Infinity]) {
        const coords = []
        const ctx = {
            canvas: {},
            beginPath() {},
            moveTo(x, y) { coords.push(x, y) },
            lineTo(x, y) { coords.push(x, y) },
            stroke() {},
        }
        await tracer.traceWorms(ctx, {
            width: 8, height: 8, seed: 1, density: 0.25, kink: 1, stride: 1, strideDeviation: 0,
            duration: 1, behavior: 'obedient', flowFreq: badFreq,
            colorFn: () => ({ r: 1, g: 1, b: 1, a: 1 }),
            lineWidth: 1,
        })
        assert.ok(coords.length > 0, `flowFreq=${String(badFreq)} should emit segments`)
        for (const c of coords) {
            assert.ok(Number.isFinite(c), `flowFreq=${String(badFreq)} emitted non-finite coordinate ${c}`)
        }
    }

    const noopCtx = { canvas: {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} }
    for (const [w, h] of [[0, 8], [8, 0], [-4, 8], [8, -4], [NaN, 8], [8, Infinity]]) {
        await assert.rejects(
            () => tracer.traceWorms(noopCtx, {
                width: w, height: h, seed: 1, density: 0.2, kink: 1, stride: 1, strideDeviation: 0,
                duration: 1, behavior: 'obedient', flowFreq: 2,
                colorFn: () => ({ r: 1, g: 1, b: 1, a: 1 }),
                lineWidth: 1,
            }),
            RangeError,
            `invalid dimensions ${w}x${h} must reject with RangeError`
        )
    }
})

test('traceWorms validates ctx/colorFn upfront, bounds density/duration/flowFreq/kink/stride, and guards color objects and onProgress', async () => {
    const base = {
        width: 8, height: 8, seed: 1, density: 0.25, kink: 1, stride: 1, strideDeviation: 0,
        duration: 1, behavior: 'obedient', flowFreq: 2, lineWidth: 1,
        colorFn: () => ({ r: 1, g: 2, b: 3, a: 1 })
    }

    // 1. Null/non-object ctx and non-function colorFn reject upfront with TypeError before allocating buffers
    for (const badCtx of [null, undefined, 'ctx', 42]) {
        await assert.rejects(
            () => tracer.traceWorms(badCtx, { ...base, flowFreq: 1e20 }),
            { name: 'TypeError', message: /traceWorms: ctx/ }
        )
    }
    const makeCtx = () => {
        const pts = []
        let strokes = 0
        return {
            pts,
            get strokes() { return strokes },
            ctx: {
                canvas: {},
                beginPath() {},
                moveTo(x, y) { pts.push([x, y]) },
                lineTo(x, y) { pts.push([x, y]) },
                stroke() { strokes++ }
            }
        }
    }
    for (const badColorFn of [null, undefined, 123, {}]) {
        const rec = makeCtx()
        await assert.rejects(
            () => tracer.traceWorms(rec.ctx, { ...base, colorFn: badColorFn }),
            { name: 'TypeError', message: /traceWorms: colorFn/ }
        )
    }

    // 2. Non-finite density, duration, flowFreq, kink, stride, strideDeviation cannot hang, OOM, skip drawing, or emit NaN coords
    const badParamCases = [
        { density: NaN },
        { density: Infinity },
        { duration: NaN },
        { duration: Infinity },
        { flowFreq: NaN },
        { flowFreq: Infinity },
        { kink: NaN },
        { kink: Infinity },
        { stride: NaN },
        { stride: Infinity },
        { strideDeviation: NaN },
        { strideDeviation: Infinity },
        { lineWidth: NaN },
        { onProgress: 123 },
        { colorFn: () => null },
        { colorFn: () => ({ r: NaN, g: Infinity, b: undefined, a: NaN }) }
    ]
    for (const patch of badParamCases) {
        const rec = makeCtx()
        await tracer.traceWorms(rec.ctx, { ...base, ...patch })
        assert.ok(rec.strokes > 0, `case ${JSON.stringify(patch)} must emit strokes (got ${rec.strokes})`)
        for (const [x, y] of rec.pts) {
            assert.ok(Number.isFinite(x) && Number.isFinite(y), `case ${JSON.stringify(patch)} emitted non-finite point [${x}, ${y}]`)
        }
    }

    // 3. Unbounded finite flowFreq / count / iterations reject upfront with RangeError instead of OOMing or throwing typed-array length errors
    for (const overflowPatch of [{ flowFreq: 1e20 }, { density: 1e20 }, { duration: 1e20 }]) {
        const rec = makeCtx()
        await assert.rejects(
            () => tracer.traceWorms(rec.ctx, { ...base, ...overflowPatch }),
            RangeError
        )
        assert.equal(rec.strokes, 0)
    }

    // 4. Schema-valid finite inputs (high flowFreq, negative strideDeviation, high duration, high density) preserve exact unmodified output
    const hashRun = async (patch) => {
        const ops = []
        let strokes = 0
        const ctx = {
            canvas: {},
            set lineCap(v) { ops.push('c:' + v) },
            set lineJoin(v) { ops.push('j:' + v) },
            set lineWidth(v) { ops.push('w:' + v) },
            set strokeStyle(v) { ops.push('s:' + v) },
            beginPath() {},
            moveTo(x, y) { ops.push('m:' + x + ',' + y) },
            lineTo(x, y) { ops.push('l:' + x + ',' + y) },
            stroke() { strokes++ }
        }
        await tracer.traceWorms(ctx, {
            width: 64, height: 64, seed: 1, density: 0.25, kink: 1, stride: 1, strideDeviation: 0.2,
            duration: 2, behavior: 'obedient', flowFreq: 4, lineWidth: 1,
            colorFn: () => ({ r: 1, g: 2, b: 3, a: 1 }),
            ...patch
        })
        return { strokes, hash: crypto.createHash('sha256').update(ops.join('\n')).digest('hex').slice(0, 16) }
    }
    const highFreq = await hashRun({ flowFreq: 600 })
    const midFreq = await hashRun({ flowFreq: 512 })
    assert.equal(highFreq.strokes, 256)
    assert.notEqual(highFreq.hash, midFreq.hash, 'flowFreq=600 must not be clamped to 512')
    const negDev = await hashRun({ strideDeviation: -0.2 })
    assert.equal(negDev.strokes, 256)
    const posDev = await hashRun({ strideDeviation: 0.2 })
    assert.notEqual(negDev.hash, posDev.hash, 'negative strideDeviation must not collapse to 0 or +strideDeviation')
    const zeroDev = await hashRun({ strideDeviation: 0 })
    assert.notEqual(negDev.hash, zeroDev.hash, 'negative strideDeviation must not collapse to 0')
    const highDuration = await hashRun({ width: 6400, height: 6400, density: 1 / 6400, duration: 127 })
    assert.equal(highDuration.strokes, 10160, 'duration=127 at 6400x6400 must trace all 10160 iterations')
    const highDensity = await hashRun({ width: 12800, height: 1, density: 8, duration: 1 })
    assert.equal(highDensity.strokes, 102400, 'density=8 at 12800x1 must trace all 102400 worms')

    // 5. GAP-343: Symbol, null-prototype, and unformattable dimensions reject with RangeError rather than coercion TypeError
    const np = Object.create(null)
    const unformattable = Object.create(null)
    Object.defineProperty(unformattable, Symbol.toStringTag, { get() { throw new Error('no tag') } })
    for (const [bad, pattern] of [
        [Symbol('w'), /Symbol\(w\)/],
        [np, /\[object Object\]/],
        [unformattable, /\[unformattable\]/],
    ]) {
        await assert.rejects(
            () => tracer.traceWorms({}, { width: bad, height: 10, colorFn: () => ({}) }),
            (err) => err instanceof RangeError && pattern.test(err.message)
        )
        await assert.rejects(
            () => tracer.traceWorms({}, { width: 10, height: bad, colorFn: () => ({}) }),
            (err) => err instanceof RangeError && pattern.test(err.message)
        )
    }
})

test('GAP-635: SeededRNG and traceWorms handle Symbol and BigInt seeds and non-numeric int bounds without coercion TypeError', async () => {
    const symRng = new tracer.SeededRNG(Symbol('s'))
    const bigRng = new tracer.SeededRNG(1n)
    const zeroRng = new tracer.SeededRNG(0)
    assert.equal(symRng.state, zeroRng.state)
    assert.equal(bigRng.state, zeroRng.state)
    assert.equal(symRng.int(Symbol('a'), 5), 0)
    assert.equal(symRng.int(0, 5n), 0)

    const ctx = { canvas: {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} }
    await tracer.traceWorms(ctx, {
        width: 8, height: 8, seed: Symbol('s'), density: 0, duration: 0,
        colorFn: () => ({ r: 1, g: 1, b: 1, a: 1 })
    })
    await tracer.traceWorms(ctx, {
        width: 8, height: 8, seed: 42n, density: 0, duration: 0,
        colorFn: () => ({ r: 1, g: 1, b: 1, a: 1 })
    })
})

test('SeededRNG and traceWorms handle Symbol/null-prototype numeric inputs, cap flowField elements, and close both MessageChannel ports', async () => {
    const nullProto = Object.create(null)
    for (const bad of [Symbol('s'), nullProto]) {
        const rng = new tracer.SeededRNG(bad)
        assert.equal(Number.isInteger(rng.next()), true)
        assert.equal(rng.int(bad, 5), 0)
        assert.equal(rng.int(1, bad), 0)
        assert.ok(Number.isFinite(rng.normal(bad, 1)))
        assert.ok(Number.isFinite(rng.normal(0, bad)))
    }

    const noopCtx = { canvas: {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} }
    // Documented print-export maximum (16384x16384) passes the flowField element guard.
    await tracer.traceWorms(noopCtx, {
        width: 16384, height: 16384, seed: 1, density: 0, kink: 1, stride: 1, strideDeviation: 0,
        duration: 0, behavior: 'obedient', flowFreq: 2, lineWidth: 1,
        colorFn: () => ({ r: 1, g: 1, b: 1, a: 1 }),
    })
    await assert.rejects(
        () => tracer.traceWorms(noopCtx, {
            width: 1e9, height: 1e9, seed: 1, density: 0, kink: 1, stride: 1, strideDeviation: 0,
            duration: 1, behavior: 'obedient', flowFreq: 2, lineWidth: 1,
            colorFn: () => ({ r: 1, g: 1, b: 1, a: 1 }),
        }),
        (err) => err instanceof RangeError && /flowField dimensions/.test(err.message)
    )

    let port1Closed = 0
    let port2Closed = 0
    const channelDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'MessageChannel')
    class TrackingChannel {
        constructor() {
            this.port1 = { onmessage: null, close() { port1Closed++ } }
            const port1 = this.port1
            this.port2 = {
                close() { port2Closed++ },
                postMessage() { setImmediate(() => port1.onmessage?.({ data: null })) },
            }
        }
    }
    Object.defineProperty(globalThis, 'MessageChannel', { value: TrackingChannel, configurable: true, writable: true })
    try {
        await tracer.traceWorms(noopCtx, {
            width: 8, height: 8, seed: Symbol('s'), density: 0.25, kink: 1, stride: 1, strideDeviation: 0,
            duration: 1, behavior: 'obedient', flowFreq: 2, lineWidth: 1,
            colorFn: () => ({ r: 1, g: 1, b: 1, a: 1 }),
        })
    } finally {
        if (channelDescriptor) Object.defineProperty(globalThis, 'MessageChannel', channelDescriptor)
        else delete globalThis.MessageChannel
    }
    assert.ok(port1Closed >= 1)
    assert.equal(port2Closed, port1Closed)
})
