import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const NOISE_RANGE_CASES_RELATIVE = 'shaders/tests/fixtures/w25/noise-range-cases.json'

const CHANNEL_INDEX = Object.freeze({ r: 0, g: 1, b: 2, a: 3 })
const BACKENDS = ['webgl2', 'webgpu']
const EVALUATE_DEADLINE_MS = 10 * 60_000

/**
 * Decode an IEEE-754 binary16 (half-float) 16-bit unsigned integer to a JS number.
 * Preserves signed zero, subnormals, negative values, values > 1, Inf and NaN.
 */
export function decodeFloat16(bits) {
    const sign = (bits & 0x8000) ? -1 : 1
    const exp = (bits >> 10) & 0x1f
    const frac = bits & 0x03ff
    if (exp === 0) {
        if (frac === 0) return sign * 0
        return sign * Math.pow(2, -14) * (frac / 1024)
    }
    if (exp === 0x1f) {
        return frac === 0 ? sign * Infinity : Number.NaN
    }
    return sign * Math.pow(2, exp - 15) * (1 + frac / 1024)
}

/**
 * Encode a JS number into IEEE-754 binary16 (used in unit tests for round-trip checks).
 */
export function encodeFloat16(value) {
    if (Number.isNaN(value)) return 0x7e00
    const sign = value < 0 || Object.is(value, -0) ? 0x8000 : 0
    const abs = Math.abs(value)
    if (!Number.isFinite(abs)) return sign | 0x7c00
    if (abs === 0) return sign
    if (abs < Math.pow(2, -14)) {
        const frac = Math.round(abs / Math.pow(2, -24))
        return sign | Math.min(0x03ff, frac)
    }
    const exp = Math.floor(Math.log2(abs))
    if (exp > 15) return sign | 0x7c00
    const biased = exp + 15
    const mantissa = Math.round((abs / Math.pow(2, exp) - 1) * 1024)
    if (mantissa === 1024) {
        return biased + 1 >= 31 ? (sign | 0x7c00) : (sign | ((biased + 1) << 10))
    }
    return sign | (biased << 10) | mantissa
}

/**
 * Decode packed raw RGBA bytes from a GPU texture into a Float64Array, preserving
 * negative and > 1 float values and refusing any non-finite sample.
 */
export function decodeRawTextureValues(bytes, format) {
    const normalized = String(format || '').toLowerCase()
    const view = bytes instanceof Uint8Array
        ? bytes
        : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)

    let out
    if (normalized === 'rgba32f' || normalized === 'rgba32float') {
        if (view.byteLength % 16 !== 0) throw new Error(`rgba32f buffer length ${view.byteLength} is not a multiple of 16`)
        const dv = new DataView(view.buffer, view.byteOffset, view.byteLength)
        const count = view.byteLength / 4
        out = new Float64Array(count)
        for (let i = 0; i < count; i++) out[i] = dv.getFloat32(i * 4, true)
    } else if (normalized === 'rgba16f' || normalized === 'rgba16float') {
        if (view.byteLength % 8 !== 0) throw new Error(`rgba16f buffer length ${view.byteLength} is not a multiple of 8`)
        const dv = new DataView(view.buffer, view.byteOffset, view.byteLength)
        const count = view.byteLength / 2
        out = new Float64Array(count)
        for (let i = 0; i < count; i++) out[i] = decodeFloat16(dv.getUint16(i * 2, true))
    } else if (normalized === 'rgba8' || normalized === 'rgba8unorm') {
        if (view.byteLength % 4 !== 0) throw new Error(`rgba8 buffer length ${view.byteLength} is not a multiple of 4`)
        out = new Float64Array(view.byteLength)
        for (let i = 0; i < view.byteLength; i++) out[i] = view[i] / 255
    } else {
        throw new Error(`Unsupported raw texture format: ${format}`)
    }

    for (let i = 0; i < out.length; i++) {
        if (!Number.isFinite(out[i])) {
            throw new Error(`Non-finite texture sample (${out[i]}) at element ${i} in format ${format}`)
        }
    }
    return out
}

/**
 * Compute linear-interpolated percentile `p` (0 <= p <= 1) over an unsorted or sorted numeric array.
 */
export function percentile(values, p) {
    if (!values || values.length === 0) throw new Error('Cannot compute percentile of empty array')
    if (!(p >= 0 && p <= 1)) throw new Error(`Percentile must be in [0, 1], got ${p}`)
    const sorted = Float64Array.from(values).sort()
    const index = p * (sorted.length - 1)
    const lo = Math.floor(index)
    const hi = Math.ceil(index)
    if (lo === hi) return sorted[lo]
    const weight = index - lo
    return sorted[lo] * (1 - weight) + sorted[hi] * weight
}

/**
 * Compute 0.5th and 99.5th percentiles independently for each requested RGBA channel.
 */
export function measureChannelPercentiles(rgbaValues, {
    channels = ['r', 'g', 'b'],
    low = 0.005,
    high = 0.995,
} = {}) {
    if (!rgbaValues || rgbaValues.length === 0 || rgbaValues.length % 4 !== 0) {
        throw new Error('rgbaValues must be a non-empty array whose length is a multiple of 4')
    }
    const pixelCount = rgbaValues.length / 4
    const result = {}
    for (const channel of channels) {
        const offset = CHANNEL_INDEX[channel]
        if (offset === undefined) throw new Error(`Unknown channel ${channel}`)
        const samples = new Float64Array(pixelCount)
        for (let i = 0; i < pixelCount; i++) {
            const v = rgbaValues[i * 4 + offset]
            if (!Number.isFinite(v)) throw new Error(`Non-finite sample ${v} on channel ${channel}`)
            samples[i] = v
        }
        const sorted = samples.sort()
        const at = (p) => {
            const idx = p * (sorted.length - 1)
            const lo = Math.floor(idx)
            const hi = Math.ceil(idx)
            return lo === hi ? sorted[lo] : sorted[lo] * (1 - (idx - lo)) + sorted[hi] * (idx - lo)
        }
        const p05 = at(low)
        const p995 = at(high)
        result[channel] = { p05, p995, span: p995 - p05 }
    }
    return result
}

/**
 * Given per-seed channel percentile measurements at the reference setting
 * (no ridges, one octave), compute the reference means and seed-to-seed spreads.
 */
export function computeReferenceTolerance(seedMeasurements, channels = ['r', 'g', 'b']) {
    if (!Array.isArray(seedMeasurements) || seedMeasurements.length === 0) {
        throw new Error('seedMeasurements must be a non-empty array')
    }
    const reference = {}
    const tolerances = {}
    for (const channel of channels) {
        let min05 = Infinity
        let max05 = -Infinity
        let sum05 = 0
        let min995 = Infinity
        let max995 = -Infinity
        let sum995 = 0
        for (const m of seedMeasurements) {
            const c = m[channel]
            if (!c) throw new Error(`Missing channel ${channel} in reference measurement`)
            if (c.p05 < min05) min05 = c.p05
            if (c.p05 > max05) max05 = c.p05
            sum05 += c.p05
            if (c.p995 < min995) min995 = c.p995
            if (c.p995 > max995) max995 = c.p995
            sum995 += c.p995
        }
        const n = seedMeasurements.length
        reference[channel] = { p05: sum05 / n, p995: sum995 / n }
        tolerances[channel] = {
            p05Spread: max05 - min05,
            p995Spread: max995 - min995,
        }
    }
    return { reference, tolerances }
}

/**
 * Evaluate candidate `(ridges, octaves)` grid measurements against reference percentiles
 * and recorded seed-spread tolerances.
 */
export function evaluateNoiseRangeGrid({
    reference,
    tolerances,
    gridMeasurements,
    channels = ['r', 'g', 'b'],
}) {
    const violations = []
    for (const entry of gridMeasurements) {
        for (const channel of channels) {
            const ref = reference[channel]
            const tol = tolerances[channel]
            const obs = entry.percentiles[channel]
            const diff05 = Math.abs(obs.p05 - ref.p05)
            const diff995 = Math.abs(obs.p995 - ref.p995)
            if (diff05 > tol.p05Spread + 1e-12) {
                violations.push({
                    setting: entry.setting,
                    channel,
                    metric: 'p05',
                    observed: obs.p05,
                    reference: ref.p05,
                    diff: diff05,
                    tolerance: tol.p05Spread,
                })
            }
            if (diff995 > tol.p995Spread + 1e-12) {
                violations.push({
                    setting: entry.setting,
                    channel,
                    metric: 'p995',
                    observed: obs.p995,
                    reference: ref.p995,
                    diff: diff995,
                    tolerance: tol.p995Spread,
                })
            }
        }
    }
    return { passed: violations.length === 0, violations }
}

/**
 * Render a case DSL template with concrete seed, octave, and ridge values.
 */
export function renderNoiseCaseDsl(caseSpec, { seed, octaves, ridges }) {
    return caseSpec.dslTemplate
        .replace(/\{seed\}/g, String(seed))
        .replace(/\{octaves\}/g, String(octaves))
        .replace(/\{ridges\}/g, String(ridges))
}

export function readNoiseRangeCases(repoRoot = REPO_ROOT) {
    return JSON.parse(fs.readFileSync(path.join(repoRoot, NOISE_RANGE_CASES_RELATIVE), 'utf8'))
}

/**
 * Measure an effect's noise dynamic range across its fixed seed and (ridge, octave)
 * grid on WebGL2 and/or WebGPU using private raw-float texture readback.
 */
export async function measureEffectNoiseRange(effectId, {
    repoRoot = REPO_ROOT,
    backend = 'both',
    casesDoc = null,
    recordedTolerances = null,
    dslBuilder = null,
    measureTargetOverride = null,
    packageOverrides = null,
    shared = null,
} = {}) {
    const doc = casesDoc ?? readNoiseRangeCases(repoRoot)
    const caseSpec = doc.cases[effectId]
    if (!caseSpec && !dslBuilder) {
        throw new Error(`No noise-range case defined for ${effectId}`)
    }
    const requested = backend === 'both' ? BACKENDS : [backend]
    if (!requested.every((b) => BACKENDS.includes(b))) {
        throw new Error(`backend must be webgl2, webgpu or both, not ${backend}`)
    }
    const [width, height] = doc.resolution
    const time = doc.time
    const seeds = doc.seeds
    const channels = doc.channels
    const octavesList = caseSpec?.octaves ?? [1, 2, 4]
    const ridgesList = caseSpec?.ridges ?? [false]
    const measureTarget = measureTargetOverride ?? caseSpec?.measureTarget ?? 'o0'

    const [
        { launchShaderTestBrowser },
        { isReadbackPerformanceWarning },
        { withPageDeadline },
    ] = await Promise.all([
        import('./shader-test-browser.mjs'),
        import('./shader-parity-attestation.mjs'),
        import('./agreement-browser.mjs'),
    ])

    process.env.SHADE_PROJECT_ROOT ??= repoRoot
    process.env.SHADE_EFFECTS_DIR ??= path.join(repoRoot, 'shaders/effects')
    const ownsSession = !shared
    let releaseServer = null
    let baseUrl = shared?.baseUrl ?? null
    let browser = shared?.browser ?? null
    const backends = []

    try {
        if (ownsSession) {
            const harness = await import('../../vendor/shade-mcp/harness/index.js')
            releaseServer = harness.releaseServer
            baseUrl = await harness.acquireServer(0, repoRoot, process.env.SHADE_EFFECTS_DIR)
            browser = await launchShaderTestBrowser()
        }
        for (const name of requested) {
            const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
            const errors = []
            page.on('pageerror', (error) => errors.push(error.message))
            page.on('console', (message) => {
                if (isReadbackPerformanceWarning(message.type(), message.text())) return
                if (['warning', 'error'].includes(message.type())) errors.push(message.text())
            })
            page.on('response', (response) => {
                if (response.status() >= 400) errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`)
            })
            await page.route('**/*', (route) => (
                new URL(route.request().url()).origin === new URL(baseUrl).origin
                    ? route.continue()
                    : route.abort()
            ))
            const failIfErrors = (stage) => {
                if (errors.length) throw new Error(`${stage}: ${errors.join('; ')}`)
            }
            const evaluate = (fn, arg) => withPageDeadline(page, () => page.evaluate(fn, arg), EVALUATE_DEADLINE_MS)

            try {
                await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                await page.setContent(`<canvas width="${width}" height="${height}"></canvas>`)
                await evaluate(setUpNoiseRangePage, {
                    baseUrl,
                    backend: name,
                    width,
                    height,
                    packageOverrides,
                })
                failIfErrors('setup')

                const captureCache = new Map()
                const captureSetting = async ({ seed, octaves, ridges }) => {
                    const key = `${seed}:${octaves}:${ridges}`
                    if (captureCache.has(key)) return captureCache.get(key)
                    const dsl = dslBuilder
                        ? dslBuilder({ seed, octaves, ridges })
                        : renderNoiseCaseDsl(caseSpec, { seed, octaves, ridges })
                    const raw = await evaluate(renderAndReadRawTexture, {
                        dsl,
                        time,
                        effectId,
                        measureTarget,
                    })
                    failIfErrors(`render(${seed},${octaves},${ridges})`)
                    const bytes = Uint8Array.from(raw.bytes)
                    const floats = decodeRawTextureValues(bytes, raw.format)
                    const captured = {
                        width: raw.width,
                        height: raw.height,
                        format: raw.format,
                        percentiles: measureChannelPercentiles(floats, {
                            channels,
                            low: doc.percentiles.low,
                            high: doc.percentiles.high,
                        }),
                    }
                    captureCache.set(key, captured)
                    return captured
                }

                // Reference measurements: no ridges (ridgesList[0]), 1 octave (octavesList[0]), across all seeds.
                const refSeeds = []
                let sampleMeta = null
                for (const seed of seeds) {
                    const m = await captureSetting({ seed, octaves: octavesList[0], ridges: ridgesList[0] })
                    sampleMeta ??= { width: m.width, height: m.height, format: m.format }
                    refSeeds.push(m.percentiles)
                }
                const { reference, tolerances: measuredTolerances } = computeReferenceTolerance(refSeeds, channels)
                const activeTolerances = recordedTolerances?.[name] ?? measuredTolerances

                // Sweep every (ridges, octaves) setting averaged across the seed set.
                const gridMeasurements = []
                for (const ridges of ridgesList) {
                    for (const octaves of octavesList) {
                        const seedCaps = []
                        for (const seed of seeds) {
                            const m = await captureSetting({ seed, octaves, ridges })
                            seedCaps.push(m.percentiles)
                        }
                        const avg = {}
                        for (const channel of channels) {
                            const n = seedCaps.length
                            const p05 = seedCaps.reduce((s, c) => s + c[channel].p05, 0) / n
                            const p995 = seedCaps.reduce((s, c) => s + c[channel].p995, 0) / n
                            avg[channel] = { p05, p995, span: p995 - p05 }
                        }
                        gridMeasurements.push({
                            setting: { ridges, octaves },
                            percentiles: avg,
                        })
                    }
                }

                const verdict = evaluateNoiseRangeGrid({
                    reference,
                    tolerances: activeTolerances,
                    gridMeasurements,
                    channels,
                })
                backends.push({
                    backend: name,
                    passed: verdict.passed,
                    sampleMeta,
                    reference,
                    measuredTolerances,
                    activeTolerances,
                    violations: verdict.violations,
                })
            } finally {
                await page.close()
            }
        }
    } finally {
        if (ownsSession) {
            try {
                await browser?.close()
            } finally {
                if (releaseServer) await releaseServer()
            }
        }
    }

    return {
        effectId,
        measureTarget,
        passed: backends.every((b) => b.passed),
        backends,
    }
}

/**
 * Measure noise dynamic range across a list of effects (default: all 10
 * noise-range scope effects) reusing a single browser and static server.
 */
export async function measureCatalogNoiseRange({
    repoRoot = REPO_ROOT,
    ids,
    backend = 'both',
    casesDoc = null,
    recordedTolerancesMap = null,
    log = () => {},
} = {}) {
    const doc = casesDoc ?? readNoiseRangeCases(repoRoot)
    const targets = ids ?? Object.keys(doc.cases).sort()
    const [{ launchShaderTestBrowser }, harness] = await Promise.all([
        import('./shader-test-browser.mjs'),
        import('../../vendor/shade-mcp/harness/index.js'),
    ])
    process.env.SHADE_PROJECT_ROOT ??= repoRoot
    process.env.SHADE_EFFECTS_DIR ??= path.join(repoRoot, 'shaders/effects')
    const baseUrl = await harness.acquireServer(0, repoRoot, process.env.SHADE_EFFECTS_DIR)
    let browser
    const results = []
    const failingIds = []

    try {
        browser = await launchShaderTestBrowser()
        const shared = { browser, baseUrl }
        for (const id of targets) {
            const res = await measureEffectNoiseRange(id, {
                repoRoot,
                backend,
                casesDoc: doc,
                recordedTolerances: recordedTolerancesMap?.[id] ?? null,
                shared,
            })
            results.push(res)
            if (!res.passed) {
                failingIds.push(id)
                const detail = res.backends.map((b) => `${b.backend}:violations=${b.violations.length}`).join(' ')
                log(`FAIL ${id} (${res.measureTarget}) ${detail}`)
            } else {
                const detail = res.backends.map((b) => `${b.backend}:${b.sampleMeta?.width}x${b.sampleMeta?.height}:${b.sampleMeta?.format}`).join(' ')
                log(`ok ${id} (${res.measureTarget}) ${detail}`)
            }
        }
    } finally {
        try {
            await browser?.close()
        } finally {
            await harness.releaseServer()
        }
    }

    failingIds.sort()
    return { targets, failingIds, results }
}

async function setUpNoiseRangePage({ baseUrl, backend, width, height, packageOverrides }) {
    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
    const errors = []
    const r = new CanvasRenderer({
        canvas: document.querySelector('canvas'),
        width,
        height,
        basePath: `${baseUrl}/shaders`,
        preferWebGPU: backend === 'webgpu',
        onError: (error) => errors.push(error.message || String(error)),
    })
    const manifest = await r.loadManifest()
    await r.loadEffects(Object.keys(manifest))
    if (Array.isArray(packageOverrides)) {
        for (const pkg of packageOverrides) {
            await r.registerPortableEffect(pkg)
        }
    }
    window.w25NoiseRange = { r, errors, backend }
}

async function renderAndReadRawTexture({ dsl, time, effectId, measureTarget }) {
    const { r, errors, backend } = window.w25NoiseRange
    errors.length = 0
    try {
        await r.compile(dsl)
    } catch (error) {
        const detail = error?.message || error?.diagnostics?.map((d) => d.message).join('; ') || JSON.stringify(error)
        throw new Error(`compile failed: ${detail}`)
    }
    r.stop()
    if (errors.length) throw new Error(errors.join('; '))
    const actual = r.pipeline.backend.getName().toLowerCase()
    if (actual !== backend) throw new Error(`${backend} unavailable: got ${actual}`)
    await r.render(time)
    await r.pipeline.backend.waitForIdle?.()
    if (errors.length) throw new Error(errors.join('; '))

    const p = r.pipeline
    const b = p.backend
    let textureId
    if (measureTarget === 'o0') {
        textureId = p.surfaces.get('o0')?.read
    } else {
        const targetKey = effectId.replace('/', '.')
        const pass = p.graph.passes.find((candidate) => candidate.effectKey === targetKey)
        if (!pass) throw new Error(`pass not found for ${targetKey}`)
        const outputName = Object.values(pass.outputs || {}).find((name) => name === measureTarget || name.endsWith(`_${measureTarget}`))
            ?? pass.outputs?.fragColor
            ?? Object.values(pass.outputs || {})[0]
        if (!outputName) throw new Error(`no output found on pass for ${targetKey}`)
        textureId = p.surfaces.get(outputName)?.read ?? outputName
    }
    const tex = b.textures.get(textureId)
    if (!tex) throw new Error(`texture ${textureId} not found`)

    if (b.gl) {
        const gl = b.gl
        const oldFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING)
        const fbo = gl.createFramebuffer()
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0)
            const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
            if (status !== gl.FRAMEBUFFER_COMPLETE) {
                throw new Error(`framebuffer incomplete for ${textureId}: 0x${status.toString(16)}`)
            }
            const formatName = String(tex.format || '').toLowerCase()
            if (formatName === 'rgba8' || formatName === 'rgba8unorm') {
                const pixels = new Uint8Array(tex.width * tex.height * 4)
                gl.readPixels(0, 0, tex.width, tex.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
                return {
                    width: tex.width,
                    height: tex.height,
                    format: 'rgba8',
                    bytes: Array.from(pixels),
                }
            }
            const floats = new Float32Array(tex.width * tex.height * 4)
            gl.readPixels(0, 0, tex.width, tex.height, gl.RGBA, gl.FLOAT, floats)
            return {
                width: tex.width,
                height: tex.height,
                format: 'rgba32f',
                bytes: Array.from(new Uint8Array(floats.buffer)),
            }
        } finally {
            gl.bindFramebuffer(gl.FRAMEBUFFER, oldFbo)
            gl.deleteFramebuffer(fbo)
        }
    }

    const gpuFormat = String(tex.gpuFormat || tex.format || 'rgba16float').toLowerCase()
    const bytesPerPixel = gpuFormat.includes('32') ? 16 : (gpuFormat.includes('16') ? 8 : 4)
    const rowBytes = tex.width * bytesPerPixel
    const stride = Math.ceil(rowBytes / 256) * 256
    const buffer = b.device.createBuffer({
        size: stride * tex.height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    })
    try {
        const encoder = b.device.createCommandEncoder()
        encoder.copyTextureToBuffer(
            { texture: tex.handle },
            { buffer, bytesPerRow: stride },
            { width: tex.width, height: tex.height },
        )
        b.queue.submit([encoder.finish()])
        await buffer.mapAsync(GPUMapMode.READ)
        const raw = new Uint8Array(buffer.getMappedRange())
        const packed = new Uint8Array(rowBytes * tex.height)
        for (let y = 0; y < tex.height; y++) {
            packed.set(raw.subarray(y * stride, y * stride + rowBytes), y * rowBytes)
        }
        return {
            width: tex.width,
            height: tex.height,
            format: gpuFormat,
            bytes: Array.from(packed),
        }
    } finally {
        try { buffer.unmap() } catch {}
        buffer.destroy()
    }
}
