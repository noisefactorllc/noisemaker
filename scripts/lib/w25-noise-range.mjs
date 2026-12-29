import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { lex, RESERVED_KEYWORDS } from '../../shaders/src/lang/lexer.js'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const NOISE_RANGE_CASES_RELATIVE = 'shaders/tests/fixtures/w25/noise-range-cases.json'

const CHANNEL_INDEX = Object.freeze({ r: 0, g: 1, b: 2, a: 3 })
const BACKENDS = ['webgl2', 'webgpu']
const EVALUATE_DEADLINE_MS = 10 * 60_000
const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function defineOwn(target, key, value) {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    })
}

function assertValidResolution(resolution, fnName) {
    if (
        !Array.isArray(resolution) ||
        resolution.length !== 2 ||
        !Object.hasOwn(resolution, 0) ||
        !Object.hasOwn(resolution, 1)
    ) {
        throw new TypeError(`${fnName} casesDoc.resolution must be a [width, height] pair`)
    }
    const [width, height] = resolution
    if (
        !Number.isSafeInteger(width) ||
        width < 1 ||
        !Number.isSafeInteger(height) ||
        height < 1 ||
        width > Math.floor(Number.MAX_SAFE_INTEGER / 4) ||
        height > Math.floor(Number.MAX_SAFE_INTEGER / (width * 4))
    ) {
        throw new RangeError(`${fnName} casesDoc.resolution must have positive safe-integer RGBA dimensions`)
    }
    return [width, height]
}

function assertNonEmptyDenseArray(value, label) {
    if (!Array.isArray(value) || value.length === 0) {
        throw new TypeError(`${label} must be a non-empty array`)
    }
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) {
            throw new TypeError(`${label} must not contain sparse holes`)
        }
        out[i] = value[i]
    }
    return out
}

function isDirectory(targetPath) {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function isRegularFile(targetPath) {
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

function isDetachedBuffer(value) {
    if (value instanceof ArrayBuffer) return value.detached === true
    return ArrayBuffer.isView(value) && value.buffer?.detached === true
}

function assertAttachedBuffer(value, label) {
    if (isDetachedBuffer(value)) {
        throw new TypeError(`${label} buffer is detached`)
    }
}

function formatValue(value) {
    if (typeof value === 'symbol') return value.toString()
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

/**
 * Decode an IEEE-754 binary16 (half-float) 16-bit unsigned integer to a JS number.
 * Preserves signed zero, subnormals, negative values, values > 1, Inf and NaN.
 */
export function decodeFloat16(bits) {
    if (!Number.isInteger(bits) || bits < 0 || bits > 0xffff) {
        throw new RangeError('decodeFloat16 requires an unsigned 16-bit integer')
    }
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

function roundToEven(value) {
    const floor = Math.floor(value)
    return value - floor === 0.5 && floor % 2 === 0 ? floor : Math.round(value)
}

/**
 * Encode a JS number into IEEE-754 binary16 (used in unit tests for round-trip checks).
 */
export function encodeFloat16(value) {
    if (typeof value !== 'number') throw new TypeError('encodeFloat16 requires a number')
    if (Number.isNaN(value)) return 0x7e00
    const sign = value < 0 || Object.is(value, -0) ? 0x8000 : 0
    const abs = Math.abs(value)
    if (!Number.isFinite(abs)) return sign | 0x7c00
    if (abs === 0) return sign
    if (abs < Math.pow(2, -14)) {
        const frac = roundToEven(abs / Math.pow(2, -24))
        if (frac >= 0x0400) return sign | 0x0400
        return sign | frac
    }
    const exp = Math.floor(Math.log2(abs))
    if (exp > 15) return sign | 0x7c00
    const biased = exp + 15
    const mantissa = roundToEven((abs / Math.pow(2, exp) - 1) * 1024)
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
    assertAttachedBuffer(bytes, 'decodeRawTextureValues')
    const normalized = typeof format === 'string' ? format.toLowerCase() : ''
    let view
    if (bytes instanceof Uint8Array) {
        view = bytes
    } else if (bytes instanceof ArrayBuffer) {
        view = new Uint8Array(bytes)
    } else if (ArrayBuffer.isView(bytes)) {
        view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    } else {
        throw new TypeError('decodeRawTextureValues requires a TypedArray, DataView, or ArrayBuffer')
    }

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
        throw new Error(`Unsupported raw texture format: ${formatValue(format)}`)
    }

    for (let i = 0; i < out.length; i++) {
        if (!Number.isFinite(out[i])) {
            throw new Error(`Non-finite texture sample (${out[i]}) at element ${i} in format ${formatValue(format)}`)
        }
    }
    return out
}

/**
 * Compute linear-interpolated percentile `p` (0 <= p <= 1) over an unsorted or sorted numeric array.
 */
export function percentile(values, p) {
    assertAttachedBuffer(values, 'percentile values')
    if (!isNumericBuffer(values)) {
        throw new TypeError('percentile requires an array or typed array of numbers')
    }
    if (values.length === 0) throw new Error('Cannot compute percentile of empty array')
    if (typeof p !== 'number' || !(p >= 0 && p <= 1)) throw new Error(`Percentile must be in [0, 1], got ${formatValue(p)}`)
    const isArr = Array.isArray(values)
    const copy = new Float64Array(values.length)
    for (let i = 0; i < values.length; i++) {
        const v = isArr && !Object.hasOwn(values, i) ? undefined : values[i]
        if (typeof v !== 'number' || !Number.isFinite(v)) {
            throw new Error(`Non-finite value (${formatValue(v)}) at index ${i} in percentile`)
        }
        copy[i] = v
    }
    const sorted = copy.sort()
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
function isNumericBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

export function measureChannelPercentiles(rgbaValues, options = {}) {
    assertAttachedBuffer(rgbaValues, 'measureChannelPercentiles rgbaValues')
    if (!isNumericBuffer(rgbaValues)) {
        throw new TypeError('measureChannelPercentiles requires an array or typed array of RGBA values')
    }
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('measureChannelPercentiles options must be a plain object')
    }
    const opts = options ?? {}
    const channels = ownOrDefault(opts, 'channels', ['r', 'g', 'b'])
    const low = ownOrDefault(opts, 'low', 0.005)
    const high = ownOrDefault(opts, 'high', 0.995)
    if (!Array.isArray(channels)) {
        throw new TypeError('measureChannelPercentiles channels must be an array')
    }
    if (channels.length === 0) {
        throw new RangeError('measureChannelPercentiles requires a non-empty channels array')
    }
    if (!rgbaValues || rgbaValues.length === 0 || rgbaValues.length % 4 !== 0) {
        throw new Error('rgbaValues must be a non-empty array whose length is a multiple of 4')
    }
    if (
        typeof low !== 'number' || typeof high !== 'number'
        || !(low >= 0 && low <= 1) || !(high >= 0 && high <= 1) || low > high
    ) {
        throw new Error(`Invalid percentile bounds: low=${formatValue(low)}, high=${formatValue(high)}`)
    }
    const pixelCount = rgbaValues.length / 4
    const rgbaIsArr = Array.isArray(rgbaValues)
    const result = {}
    for (let chIdx = 0; chIdx < channels.length; chIdx++) {
        const channel = Object.hasOwn(channels, chIdx) ? channels[chIdx] : undefined
        const offset = typeof channel === 'string' && Object.hasOwn(CHANNEL_INDEX, channel) ? CHANNEL_INDEX[channel] : undefined
        if (offset === undefined) throw new Error(`Unknown channel ${formatValue(channel)}`)
        const samples = new Float64Array(pixelCount)
        for (let i = 0; i < pixelCount; i++) {
            const idx = i * 4 + offset
            const v = rgbaIsArr && !Object.hasOwn(rgbaValues, idx) ? undefined : rgbaValues[idx]
            if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Non-finite sample ${formatValue(v)} on channel ${channel}`)
            samples[i] = v
        }
        const sorted = samples.sort()
        const at = (p) => {
            const idx = p * (sorted.length - 1)
            const lo = Math.floor(idx)
            const hi = Math.ceil(idx)
            return lo === hi ? sorted[lo] : sorted[lo] * (1 - (idx - lo)) + sorted[hi] * (idx - lo)
        }
        const p005 = at(low)
        const p995 = at(high)
        result[channel] = { p005, p995, span: p995 - p005 }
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
    if (!Array.isArray(channels)) {
        throw new TypeError('computeReferenceTolerance channels must be an array')
    }
    if (channels.length === 0) {
        throw new RangeError('computeReferenceTolerance requires a non-empty channels array')
    }
    const reference = {}
    const tolerances = {}
    for (let chIdx = 0; chIdx < channels.length; chIdx++) {
        const channel = Object.hasOwn(channels, chIdx) ? channels[chIdx] : undefined
        if (typeof channel !== 'string' || !channel) {
            throw new Error(`Missing or non-finite channel ${formatValue(channel)} in reference measurement`)
        }
        let min005 = Infinity
        let max005 = -Infinity
        let sum005 = 0
        let min995 = Infinity
        let max995 = -Infinity
        let sum995 = 0
        let mean005 = 0
        let mean995 = 0
        for (let mIdx = 0; mIdx < seedMeasurements.length; mIdx++) {
            const m = Object.hasOwn(seedMeasurements, mIdx) ? seedMeasurements[mIdx] : undefined
            const c = ownProp(m, channel)
            const p005 = ownProp(c, 'p005')
            const p995 = ownProp(c, 'p995')
            if (typeof p005 !== 'number' || !Number.isFinite(p005) || typeof p995 !== 'number' || !Number.isFinite(p995)) {
                throw new Error(`Missing or non-finite channel ${formatValue(channel)} in reference measurement`)
            }
            if (p005 < min005) min005 = p005
            if (p005 > max005) max005 = p005
            sum005 += p005
            if (p995 < min995) min995 = p995
            if (p995 > max995) max995 = p995
            sum995 += p995
            // Keep a running mean as a fallback when the sum overflows.
            mean005 += (p005 - mean005) / (mIdx + 1)
            mean995 += (p995 - mean995) / (mIdx + 1)
        }
        const n = seedMeasurements.length
        const p005Spread = max005 - min005
        const p995Spread = max995 - min995
        if (!Number.isFinite(p005Spread) || !Number.isFinite(p995Spread)) {
            throw new RangeError(`Non-finite seed spread for channel ${formatValue(channel)}`)
        }
        defineOwn(reference, channel, {
            p005: Number.isFinite(sum005) ? sum005 / n : mean005,
            p995: Number.isFinite(sum995) ? sum995 / n : mean995,
        })
        defineOwn(tolerances, channel, { p005Spread, p995Spread })
    }
    return { reference, tolerances }
}

/**
 * Evaluate candidate `(ridges, octaves)` grid measurements against reference percentiles
 * and recorded seed-spread tolerances.
 */
export function evaluateNoiseRangeGrid(options = {}) {
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('evaluateNoiseRangeGrid options must be a plain object')
    }
    const opts = options ?? {}
    const reference = ownProp(opts, 'reference')
    const tolerances = ownProp(opts, 'tolerances')
    const gridMeasurements = ownProp(opts, 'gridMeasurements')
    const channels = ownOrDefault(opts, 'channels', ['r', 'g', 'b'])
    if (!Array.isArray(channels)) {
        throw new TypeError('evaluateNoiseRangeGrid requires a channels array')
    }
    if (channels.length === 0) {
        throw new RangeError('evaluateNoiseRangeGrid requires a non-empty channels array')
    }
    if (!reference || typeof reference !== 'object' || Array.isArray(reference)) {
        throw new TypeError('reference measurements are required')
    }
    if (!tolerances || typeof tolerances !== 'object' || Array.isArray(tolerances)) {
        throw new TypeError('tolerances are required')
    }
    if (!Array.isArray(gridMeasurements)) throw new Error('gridMeasurements must be an array')
    const violations = []
    for (let gIdx = 0; gIdx < gridMeasurements.length; gIdx++) {
        const entry = Object.hasOwn(gridMeasurements, gIdx) ? gridMeasurements[gIdx] : undefined
        const entryPercentiles = ownProp(entry, 'percentiles')
        const setting = ownProp(entry, 'setting')
        for (let chIdx = 0; chIdx < channels.length; chIdx++) {
            const channel = Object.hasOwn(channels, chIdx) ? channels[chIdx] : undefined
            if (typeof channel !== 'string' || !channel) {
                throw new Error(`Missing reference, tolerance, or observation for channel ${formatValue(channel)}`)
            }
            const ref = ownProp(reference, channel)
            const tol = ownProp(tolerances, channel)
            const obs = ownProp(entryPercentiles, channel)
            if (!isPlainObject(ref) || !isPlainObject(tol) || !isPlainObject(obs)) {
                throw new Error(`Missing reference, tolerance, or observation for channel ${formatValue(channel)}`)
            }
            const p005Spread = ownProp(tol, 'p005Spread')
            const p995Spread = ownProp(tol, 'p995Spread')
            if (
                typeof p005Spread !== 'number' || !Number.isFinite(p005Spread) || p005Spread < 0
                || typeof p995Spread !== 'number' || !Number.isFinite(p995Spread) || p995Spread < 0
            ) {
                throw new RangeError(`evaluateNoiseRangeGrid tolerances for channel ${formatValue(channel)} must be non-negative finite numbers`)
            }
            const obsP005 = ownProp(obs, 'p005')
            const obsP995 = ownProp(obs, 'p995')
            const refP005 = ownProp(ref, 'p005')
            const refP995 = ownProp(ref, 'p995')
            const diff005 = (typeof obsP005 === 'number' && typeof refP005 === 'number')
                ? Math.abs(obsP005 - refP005)
                : Number.NaN
            const diff995 = (typeof obsP995 === 'number' && typeof refP995 === 'number')
                ? Math.abs(obsP995 - refP995)
                : Number.NaN
            if (!(diff005 <= p005Spread + 1e-12)) {
                violations.push({
                    setting,
                    channel,
                    metric: 'p005',
                    observed: obsP005,
                    reference: refP005,
                    diff: diff005,
                    tolerance: p005Spread,
                })
            }
            if (!(diff995 <= p995Spread + 1e-12)) {
                violations.push({
                    setting,
                    channel,
                    metric: 'p995',
                    observed: obsP995,
                    reference: refP995,
                    diff: diff995,
                    tolerance: p995Spread,
                })
            }
        }
    }
    return { passed: violations.length === 0, violations }
}

/**
 * Render a case DSL template with concrete seed, octave, and ridge values.
 */
export function renderNoiseCaseDsl(caseSpec, params) {
    const dslTemplate = ownProp(caseSpec, 'dslTemplate')
    if (typeof dslTemplate !== 'string') {
        throw new TypeError('renderNoiseCaseDsl requires a caseSpec object with a string dslTemplate')
    }
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
        throw new TypeError('renderNoiseCaseDsl requires a plain params object')
    }
    const seed = ownProp(params, 'seed')
    const octaves = ownProp(params, 'octaves')
    const ridges = ownProp(params, 'ridges')
    for (const [name, value] of [['seed', seed], ['octaves', octaves], ['ridges', ridges]]) {
        if (value === undefined && dslTemplate.includes('{' + name + '}')) {
            throw new TypeError(`renderNoiseCaseDsl requires ${name}`)
        }
        if (typeof value === 'number' && !Number.isFinite(value)) {
            throw new RangeError(`renderNoiseCaseDsl ${name} must be finite (got ${value})`)
        }
    }
    return dslTemplate
        .replace(/\{seed\}/g, () => formatValue(seed))
        .replace(/\{octaves\}/g, () => formatValue(octaves))
        .replace(/\{ridges\}/g, () => formatValue(ridges))
}

export function readNoiseRangeCases(repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('readNoiseRangeCases requires a non-empty repoRoot path without NUL bytes')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`readNoiseRangeCases requires an existing repoRoot directory: ${repoRoot}`)
    }
    const casesPath = path.join(repoRoot, NOISE_RANGE_CASES_RELATIVE)
    if (!isRegularFile(casesPath)) {
        throw new Error(`${NOISE_RANGE_CASES_RELATIVE} must be a regular file`)
    }
    const parsed = JSON.parse(fs.readFileSync(casesPath, 'utf8'))
    if (!isPlainObject(parsed)) {
        throw new Error(`${NOISE_RANGE_CASES_RELATIVE} must contain a JSON object`)
    }
    return parsed
}

/**
 * Resolve active tolerances for an effect/backend. When `requireRecordedTolerance`
 * is true (the tolerance table already exists), a missing record fails closed
 * instead of silently falling back to the current run's measured spread.
 */
export function resolveActiveTolerances(effectId, backendName, options = {}) {
    if (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0')) {
        throw new TypeError('resolveActiveTolerances requires a non-empty string effectId without NUL bytes')
    }
    if (typeof backendName !== 'string' || !backendName.trim() || backendName.includes('\0')) {
        throw new TypeError('resolveActiveTolerances requires a non-empty string backendName without NUL bytes')
    }
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('resolveActiveTolerances options must be a plain object')
    }
    const opts = options ?? {}
    const recordedTolerances = ownOrDefault(opts, 'recordedTolerances', null)
    const measuredTolerances = ownOrDefault(opts, 'measuredTolerances', null)
    const requireRecordedTolerance = ownOrDefault(opts, 'requireRecordedTolerance', false)
    if (typeof requireRecordedTolerance !== 'boolean') {
        throw new TypeError('resolveActiveTolerances requireRecordedTolerance must be a boolean')
    }
    if (recordedTolerances !== null && !isPlainObject(recordedTolerances)) {
        throw new TypeError('resolveActiveTolerances recordedTolerances must be a plain object or null')
    }
    if (measuredTolerances !== null && !isPlainObject(measuredTolerances)) {
        throw new TypeError('resolveActiveTolerances measuredTolerances must be a plain object or null')
    }
    const rawRecorded = isPlainObject(recordedTolerances) && Object.hasOwn(recordedTolerances, backendName)
        ? recordedTolerances[backendName]
        : null
    const recorded = isPlainObject(rawRecorded) ? rawRecorded : null
    if (recorded) {
        return { ok: true, tolerances: recorded, violation: null }
    }
    if (requireRecordedTolerance) {
        return {
            ok: false,
            tolerances: null,
            violation: {
                kind: 'missing-tolerance',
                effectId,
                backend: backendName,
                message: `missing recorded noiseRangeTolerances for ${effectId} (${backendName})`,
            },
        }
    }
    return { ok: true, tolerances: measuredTolerances, violation: null }
}

// Derive accepted namespace tokens from lexer RESERVED_KEYWORDS (the single source of
// truth), excluding statement-only keywords that parser.js rejects as namespaces.
const NON_NAMESPACE_KEYWORDS = new Set(['LET', 'SEARCH', 'SUBCHAIN'])
const NAMESPACE_TOKEN_TYPES = new Set([
    'IDENT',
    ...Object.values(RESERVED_KEYWORDS).filter((tokenType) => !NON_NAMESPACE_KEYWORDS.has(tokenType)),
])

function noiseTemplateCalls(dslTemplate) {
    let tokens
    try {
        tokens = lex(dslTemplate).filter(token => token.type !== 'COMMENT')
    } catch {
        return null
    }
    const namespaces = []
    const calls = []
    let chain = []
    let depth = 0
    let start = 0
    for (let i = 0; i < tokens.length; i++) {
        const { type } = tokens[i]
        if (type === 'SEARCH') {
            while (NAMESPACE_TOKEN_TYPES.has(tokens[i + 1]?.type)) {
                namespaces.push(tokens[++i].lexeme)
                if (tokens[i + 1]?.type !== 'COMMA') break
                i++
            }
        } else if (type === 'LPAREN') {
            if (depth++ === 0) start = i
        } else if (type === 'RPAREN') {
            if (--depth < 0) return null
            if (depth !== 0) continue
            const name = tokens[start - 1]?.lexeme
            if (!name) return null
            const qualifier = tokens[start - 2]?.type === 'DOT' && NAMESPACE_TOKEN_TYPES.has(tokens[start - 3]?.type)
                ? tokens[start - 3].lexeme : null
            chain.push({ name, qualifier, args: tokens.slice(start + 1, i) })
            if (tokens[i + 1]?.type !== 'DOT') {
                if (name === 'write') calls.push(...chain)
                chain = []
            }
        }
    }
    if (depth || !calls.length) return null
    return { namespaces, calls, tokens }
}

/**
 * Parse `{seed}`, `{octaves}`, `{ridges}` placeholder bindings from a chain DSL
 * template into `{ stepKey, paramName, placeholder }` entries. Returns null if
 * the template cannot be mapped cleanly onto step calls (caller falls back to
 * recompiling per setting).
 */
export function parseStepPlaceholderBindings(dslTemplate) {
    if (typeof dslTemplate !== 'string' || !dslTemplate.includes('{')) return null
    const template = noiseTemplateCalls(dslTemplate)
    if (!template) return null
    const bindings = []
    const placeholderAt = (tokens, i) => {
        if (tokens[i]?.type !== 'LBRACE' || tokens[i + 2]?.type !== 'RBRACE') return null
        const name = tokens[i + 1].lexeme
        return ['seed', 'octaves', 'ridges'].includes(name) ? name : null
    }
    // Read and write also consume a step index in the compiled chain.
    for (const [index, { args }] of template.calls.entries()) {
        let depth = 0
        for (let i = 0; i < args.length; i++) {
            if (args[i].type === 'LPAREN') depth++
            if (args[i].type === 'RPAREN') depth--
            if (depth || args[i].type !== 'COLON' || args[i - 1]?.type !== 'IDENT') continue
            const placeholder = placeholderAt(args, i + 1)
            if (placeholder && (!args[i + 4] || args[i + 4].type === 'COMMA')) {
                bindings.push({ stepKey: `step_${index}`, paramName: args[i - 1].lexeme, placeholder })
            }
        }
    }
    const total = template.tokens.filter((_, i) => placeholderAt(template.tokens, i)).length
    return bindings.length === total ? bindings : null
}

/**
 * Collect the exact catalog effect IDs referenced by a set of noise-range cases
 * so a backend page loads only those effects rather than the entire catalog.
 */
export function collectRequiredCatalogEffects(effectIds, doc) {
    if (!effectIds || typeof effectIds[Symbol.iterator] !== 'function' || typeof effectIds === 'string') {
        throw new TypeError('collectRequiredCatalogEffects requires an iterable list of effect IDs')
    }
    const rawCases = ownProp(doc, 'cases')
    const cases = isPlainObject(rawCases) ? rawCases : null
    const needed = new Set()
    const idList = []
    if (Array.isArray(effectIds)) {
        for (let i = 0; i < effectIds.length; i++) {
            if (Object.hasOwn(effectIds, i)) idList.push(effectIds[i])
        }
    } else {
        for (const id of effectIds) idList.push(id)
    }
    for (const id of idList) {
        if (typeof id !== 'string' || !id) continue
        if (!id.startsWith('user/')) needed.add(id)
        const spec = cases ? ownProp(cases, id) : undefined
        const dslTemplate = ownProp(spec, 'dslTemplate')
        if (typeof dslTemplate !== 'string') continue
        const template = noiseTemplateCalls(dslTemplate)
        if (!template) continue
        for (const { name, qualifier } of template.calls) {
            if (name === 'write' || name === 'read' || name === 'read3d') continue
            for (const ns of qualifier ? [qualifier] : template.namespaces) {
                if (ns !== 'user') needed.add(`${ns}/${name}`)
            }
        }
    }
    return [...needed].sort()
}

async function openNoiseRangeBackendPage({
    browser,
    baseUrl,
    backend,
    width,
    height,
    effectIdsToLoad,
    packageOverrides,
    isReadbackPerformanceWarning,
    withPageDeadline,
}) {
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
        if (errors.length) {
            const msg = errors.join('; ')
            errors.length = 0
            throw new Error(`${stage}: ${msg}`)
        }
    }
    const evaluate = (fn, arg) => withPageDeadline(page, () => page.evaluate(fn, arg), EVALUATE_DEADLINE_MS)

    await page.goto(`${baseUrl}/shaders/tests/blank.html`)
    await page.setContent(`<canvas width="${width}" height="${height}"></canvas>`)
    await evaluate(setUpNoiseRangePage, {
        baseUrl,
        backend,
        width,
        height,
        effectIdsToLoad,
        packageOverrides,
    })
    failIfErrors(`setup(${backend})`)
    return { page, evaluate, failIfErrors, width, height }
}

/**
 * Measure an effect's noise dynamic range across its fixed seed and (ridge, octave)
 * grid on WebGL2 and/or WebGPU using private raw-float texture readback.
 */
export async function measureEffectNoiseRange(effectId, options = {}) {
    if (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0')) {
        throw new TypeError('measureEffectNoiseRange requires a non-empty string effectId without NUL bytes')
    }
    if (options !== undefined && options !== null && !isPlainObject(options)) {
        throw new TypeError('measureEffectNoiseRange options must be a plain object')
    }
    const opts = options ?? {}
    const repoRoot = ownOrDefault(opts, 'repoRoot', REPO_ROOT)
    const backend = ownOrDefault(opts, 'backend', 'both')
    const casesDoc = ownOrDefault(opts, 'casesDoc', null)
    const recordedTolerances = ownOrDefault(opts, 'recordedTolerances', null)
    const requireRecordedTolerance = ownOrDefault(opts, 'requireRecordedTolerance', false)
    const dslBuilder = ownOrDefault(opts, 'dslBuilder', null)
    const measureTargetOverride = ownOrDefault(opts, 'measureTargetOverride', null)
    const packageOverrides = ownOrDefault(opts, 'packageOverrides', null)
    const shared = ownOrDefault(opts, 'shared', null)
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('measureEffectNoiseRange repoRoot must be a non-empty string without NUL bytes')
    }
    if (casesDoc !== null && !isPlainObject(casesDoc)) {
        throw new TypeError('measureEffectNoiseRange casesDoc must be a plain object')
    }
    if (recordedTolerances !== null && !isPlainObject(recordedTolerances)) {
        throw new TypeError('measureEffectNoiseRange recordedTolerances must be a plain object or null')
    }
    if (typeof requireRecordedTolerance !== 'boolean') {
        throw new TypeError('measureEffectNoiseRange requireRecordedTolerance must be a boolean')
    }
    if (dslBuilder !== null && typeof dslBuilder !== 'function') {
        throw new TypeError('measureEffectNoiseRange dslBuilder must be a function')
    }
    let validatedPackageOverrides = null
    if (packageOverrides !== null) {
        if (!Array.isArray(packageOverrides)) {
            throw new TypeError('measureEffectNoiseRange packageOverrides must be an array')
        }
        validatedPackageOverrides = new Array(packageOverrides.length)
        for (let i = 0; i < packageOverrides.length; i++) {
            if (!Object.hasOwn(packageOverrides, i) || !isPlainObject(packageOverrides[i])) {
                throw new TypeError('measureEffectNoiseRange packageOverrides entries must be plain objects')
            }
            validatedPackageOverrides[i] = packageOverrides[i]
        }
    }
    if (shared !== null && !isPlainObject(shared)) {
        throw new TypeError('measureEffectNoiseRange shared must be a plain object')
    }
    const doc = casesDoc ?? readNoiseRangeCases(repoRoot)
    const docCases = ownProp(doc, 'cases')
    const caseSpec = ownProp(docCases, effectId)
    if (!caseSpec && !dslBuilder) {
        throw new Error(`No noise-range case defined for ${effectId}`)
    }
    if (caseSpec !== undefined && !isPlainObject(caseSpec)) {
        throw new TypeError(`measureEffectNoiseRange case spec for ${effectId} must be a plain object`)
    }
    const requested = backend === 'both' ? BACKENDS : [backend]
    if (!requested.every((b) => BACKENDS.includes(b))) {
        throw new Error(`backend must be webgl2, webgpu or both, not ${formatValue(backend)}`)
    }
    const [width, height] = assertValidResolution(ownProp(doc, 'resolution'), 'measureEffectNoiseRange')
    const time = ownProp(doc, 'time')
    if (typeof time !== 'number' || !Number.isFinite(time)) {
        throw new TypeError('measureEffectNoiseRange casesDoc.time must be a finite number')
    }
    const seeds = assertNonEmptyDenseArray(ownProp(doc, 'seeds'), 'measureEffectNoiseRange casesDoc.seeds')
    const channels = assertNonEmptyDenseArray(ownProp(doc, 'channels'), 'measureEffectNoiseRange casesDoc.channels')
    for (const ch of channels) {
        if (typeof ch !== 'string' || !Object.hasOwn(CHANNEL_INDEX, ch)) {
            throw new Error(`measureEffectNoiseRange casesDoc.channels contains unknown channel ${formatValue(ch)}`)
        }
    }
    const docPercentiles = ownProp(doc, 'percentiles')
    const low = ownProp(docPercentiles, 'low')
    const high = ownProp(docPercentiles, 'high')
    if (
        typeof low !== 'number' ||
        typeof high !== 'number' ||
        !(low >= 0 && low <= 1) ||
        !(high >= 0 && high <= 1) ||
        low > high
    ) {
        throw new RangeError('measureEffectNoiseRange casesDoc.percentiles must provide 0 <= low <= high <= 1')
    }
    const rawOctaves = ownProp(caseSpec, 'octaves')
    const octavesList = rawOctaves === undefined || rawOctaves === null
        ? [1, 2, 4]
        : assertNonEmptyDenseArray(rawOctaves, 'measureEffectNoiseRange case.octaves')
    const rawRidges = ownProp(caseSpec, 'ridges')
    const ridgesList = rawRidges === undefined || rawRidges === null
        ? [false]
        : assertNonEmptyDenseArray(rawRidges, 'measureEffectNoiseRange case.ridges')
    const measureTarget = measureTargetOverride ?? ownProp(caseSpec, 'measureTarget') ?? 'o0'
    if (typeof measureTarget !== 'string' || !measureTarget.trim() || measureTarget.includes('\0')) {
        throw new TypeError('measureEffectNoiseRange measureTarget must be a non-empty string without NUL bytes')
    }
    const sharedBaseUrl = ownProp(shared, 'baseUrl')
    const sharedBrowser = ownProp(shared, 'browser')
    const sharedPages = ownProp(shared, 'pages')
    if (sharedPages !== undefined && sharedPages !== null && !isPlainObject(sharedPages)) {
        throw new TypeError('measureEffectNoiseRange shared.pages must be a plain object')
    }
    if (shared !== null) {
        let needsSharedBrowser = false
        for (const name of requested) {
            const pageCtx = ownProp(sharedPages, name)
            if (pageCtx !== undefined && pageCtx !== null) {
                if (!isPlainObject(pageCtx) || typeof pageCtx.evaluate !== 'function' || typeof pageCtx.failIfErrors !== 'function') {
                    throw new TypeError(`measureEffectNoiseRange shared.pages.${name} must provide evaluate() and failIfErrors() methods`)
                }
            } else {
                needsSharedBrowser = true
            }
        }
        if (needsSharedBrowser) {
            if (typeof sharedBaseUrl !== 'string' || !sharedBaseUrl.trim() || sharedBaseUrl.includes('\0')) {
                throw new TypeError('measureEffectNoiseRange shared.baseUrl must be a non-empty string without NUL bytes')
            }
            if (!isPlainObject(sharedBrowser) || typeof sharedBrowser.newPage !== 'function') {
                throw new TypeError('measureEffectNoiseRange shared.browser must provide a newPage() method')
            }
        }
    } else if (!isDirectory(repoRoot)) {
        throw new Error(`measureEffectNoiseRange requires an existing repoRoot directory: ${repoRoot}`)
    }

    const template = ownProp(caseSpec, 'dslTemplate')
        ?? (dslBuilder ? dslBuilder({ seed: '{seed}', octaves: '{octaves}', ridges: '{ridges}' }) : null)
    const placeholderBindings = parseStepPlaceholderBindings(template)

    // Precompute every unique (ridges, octaves, seed) setting + its fallback DSL.
    const settings = []
    for (const ridges of ridgesList) {
        for (const octaves of octavesList) {
            for (const seed of seeds) {
                const dsl = dslBuilder
                    ? dslBuilder({ seed, octaves, ridges })
                    : renderNoiseCaseDsl(caseSpec, { seed, octaves, ridges })
                settings.push({ seed, octaves, ridges, dsl })
            }
        }
    }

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
    let baseUrl = sharedBaseUrl ?? null
    let browser = sharedBrowser ?? null
    const backends = []

    try {
        if (ownsSession) {
            const harness = await import('../../vendor/shade-mcp/harness/index.js')
            baseUrl = await harness.acquireServer(0, repoRoot, process.env.SHADE_EFFECTS_DIR)
            releaseServer = harness.releaseServer
            browser = await launchShaderTestBrowser()
        }
        const effectIdsToLoad = collectRequiredCatalogEffects([effectId], doc)
        for (const name of requested) {
            const sharedPage = ownProp(sharedPages, name) ?? null
            const ownsPage = !sharedPage
            const pageCtx = sharedPage ?? await openNoiseRangeBackendPage({
                browser,
                baseUrl,
                backend: name,
                width,
                height,
                effectIdsToLoad,
                packageOverrides: validatedPackageOverrides,
                isReadbackPerformanceWarning,
                withPageDeadline,
            })

            try {
                if (sharedPage && Array.isArray(validatedPackageOverrides) && validatedPackageOverrides.length > 0) {
                    await pageCtx.evaluate(registerNoiseRangePackagesInPage, { packageOverrides: validatedPackageOverrides })
                    pageCtx.failIfErrors(`registerPackages(${effectId},${name})`)
                }
                const batch = await pageCtx.evaluate(runEffectGridInPage, {
                    effectId,
                    measureTarget,
                    width,
                    height,
                    time,
                    channels,
                    low,
                    high,
                    placeholderBindings,
                    settings,
                })
                pageCtx.failIfErrors(`renderGrid(${effectId},${name})`)

                const sampleMeta = batch.sampleMeta
                const byKey = new Map()
                for (const item of batch.results) {
                    byKey.set(`${item.seed}:${item.octaves}:${item.ridges}`, item.percentiles)
                }

                // Reference measurements: no ridges (ridgesList[0]), 1 octave (octavesList[0]), across all seeds.
                const refSeeds = seeds.map((seed) => byKey.get(`${seed}:${octavesList[0]}:${ridgesList[0]}`))
                const { reference, tolerances: measuredTolerances } = computeReferenceTolerance(refSeeds, channels)
                const resolvedTol = resolveActiveTolerances(effectId, name, {
                    recordedTolerances,
                    measuredTolerances,
                    requireRecordedTolerance,
                })
                if (!resolvedTol.ok) {
                    backends.push({
                        backend: name,
                        passed: false,
                        sampleMeta,
                        reference,
                        measuredTolerances,
                        activeTolerances: null,
                        violations: [resolvedTol.violation],
                    })
                    continue
                }
                const activeTolerances = resolvedTol.tolerances

                // Sweep every (ridges, octaves) setting averaged across the seed set.
                const gridMeasurements = []
                for (const ridges of ridgesList) {
                    for (const octaves of octavesList) {
                        const seedCaps = seeds.map((seed) => byKey.get(`${seed}:${octaves}:${ridges}`))
                        const avg = {}
                        for (const channel of channels) {
                            const n = seedCaps.length
                            const p005 = seedCaps.reduce((s, c) => s + c[channel].p005, 0) / n
                            const p995 = seedCaps.reduce((s, c) => s + c[channel].p995, 0) / n
                            avg[channel] = { p005, p995, span: p995 - p005 }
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
                if (ownsPage) await pageCtx.page.close()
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
 * noise-range scope effects) reusing a single browser, static server, and
 * one page per backend.
 */
export async function measureCatalogNoiseRange(options = {}) {
    if (options !== undefined && options !== null && !isPlainObject(options)) {
        throw new TypeError('measureCatalogNoiseRange options must be a plain object')
    }
    const opts = options ?? {}
    const repoRoot = ownOrDefault(opts, 'repoRoot', REPO_ROOT)
    const ids = ownProp(opts, 'ids')
    const backend = ownOrDefault(opts, 'backend', 'both')
    const casesDoc = ownOrDefault(opts, 'casesDoc', null)
    const recordedTolerancesMap = ownOrDefault(opts, 'recordedTolerancesMap', null)
    const requireRecordedTolerance = ownOrDefault(opts, 'requireRecordedTolerance', false)
    const log = ownOrDefault(opts, 'log', () => {})
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('measureCatalogNoiseRange repoRoot must be a non-empty string without NUL bytes')
    }
    if (casesDoc !== null && !isPlainObject(casesDoc)) {
        throw new TypeError('measureCatalogNoiseRange casesDoc must be a plain object')
    }
    if (recordedTolerancesMap !== null && !isPlainObject(recordedTolerancesMap)) {
        throw new TypeError('measureCatalogNoiseRange recordedTolerancesMap must be a plain object')
    }
    if (typeof requireRecordedTolerance !== 'boolean') {
        throw new TypeError('measureCatalogNoiseRange requireRecordedTolerance must be a boolean')
    }
    if (typeof log !== 'function') {
        throw new TypeError('measureCatalogNoiseRange log must be a function')
    }
    const doc = casesDoc ?? readNoiseRangeCases(repoRoot)
    const docCases = ownProp(doc, 'cases')
    let targets
    if (ids !== undefined && ids !== null) {
        if (!Array.isArray(ids)) {
            throw new TypeError('measureCatalogNoiseRange ids must be an array of effect IDs')
        }
        targets = new Array(ids.length)
        for (let i = 0; i < ids.length; i++) {
            if (!Object.hasOwn(ids, i) || typeof ids[i] !== 'string' || !ids[i].trim() || ids[i].includes('\0')) {
                throw new TypeError('measureCatalogNoiseRange ids entries must be non-empty strings without NUL bytes')
            }
            targets[i] = ids[i]
        }
    } else {
        targets = Object.keys(isPlainObject(docCases) ? docCases : {}).sort()
    }
    const requested = backend === 'both' ? BACKENDS : [backend]
    if (!requested.every((b) => BACKENDS.includes(b))) {
        throw new Error(`backend must be webgl2, webgpu or both, not ${formatValue(backend)}`)
    }
    const [width, height] = assertValidResolution(ownProp(doc, 'resolution'), 'measureCatalogNoiseRange')
    if (!isDirectory(repoRoot)) {
        throw new Error(`measureCatalogNoiseRange requires an existing repoRoot directory: ${repoRoot}`)
    }
    const [
        { launchShaderTestBrowser },
        { isReadbackPerformanceWarning },
        { withPageDeadline },
        harness,
    ] = await Promise.all([
        import('./shader-test-browser.mjs'),
        import('./shader-parity-attestation.mjs'),
        import('./agreement-browser.mjs'),
        import('../../vendor/shade-mcp/harness/index.js'),
    ])
    process.env.SHADE_PROJECT_ROOT ??= repoRoot
    process.env.SHADE_EFFECTS_DIR ??= path.join(repoRoot, 'shaders/effects')
    const baseUrl = await harness.acquireServer(0, repoRoot, process.env.SHADE_EFFECTS_DIR)
    let browser
    const pages = {}
    const results = []
    const failingIds = []

    try {
        browser = await launchShaderTestBrowser()
        const effectIdsToLoad = collectRequiredCatalogEffects(targets, doc)
        for (const name of requested) {
            pages[name] = await openNoiseRangeBackendPage({
                browser,
                baseUrl,
                backend: name,
                width,
                height,
                effectIdsToLoad,
                packageOverrides: null,
                isReadbackPerformanceWarning,
                withPageDeadline,
            })
        }
        const shared = { browser, baseUrl, pages }
        for (const id of targets) {
            const res = await measureEffectNoiseRange(id, {
                repoRoot,
                backend,
                casesDoc: doc,
                recordedTolerances: ownProp(recordedTolerancesMap, id) ?? null,
                requireRecordedTolerance,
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
        for (const ctx of Object.values(pages)) {
            try { await ctx.page.close() } catch {}
        }
        try {
            await browser?.close()
        } finally {
            await harness.releaseServer()
        }
    }

    failingIds.sort()
    return { targets, failingIds, results }
}

export async function setUpNoiseRangePage({ baseUrl, backend, width, height, effectIdsToLoad, packageOverrides }) {
    const { CanvasRenderer, getEffect } = await import(`${baseUrl}/shaders/src/index.js`)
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
    const validIds = Array.isArray(effectIdsToLoad) && effectIdsToLoad.length > 0
        ? effectIdsToLoad.filter((id) => Object.prototype.hasOwnProperty.call(manifest, id))
        : Object.keys(manifest)
    if (validIds.length > 0) {
        await r.loadEffects(validIds)
    }
    if (Array.isArray(packageOverrides)) {
        for (const pkg of packageOverrides) {
            await r.registerPortableEffect(pkg)
        }
    }
    window.w25NoiseRange = { r, getEffect, errors, backend, registeredFuncs: new Set((packageOverrides || []).map((p) => p.func)) }
}

async function registerNoiseRangePackagesInPage({ packageOverrides }) {
    const state = window.w25NoiseRange
    for (const pkg of packageOverrides || []) {
        if (pkg?.func && state.registeredFuncs.has(pkg.func)) continue
        await state.r.registerPortableEffect(pkg)
        if (pkg?.func) state.registeredFuncs.add(pkg.func)
    }
}

async function runEffectGridInPage({
    effectId,
    measureTarget,
    width,
    height,
    time,
    channels,
    low,
    high,
    placeholderBindings,
    settings,
}) {
    const { r, getEffect, errors, backend } = window.w25NoiseRange
    errors.length = 0

    const canvas = document.querySelector('canvas')
    if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
        r.resize?.(width, height)
    }

    const channelIndex = { r: 0, g: 1, b: 2, a: 3 }
    const decodeF16 = (bits) => {
        const sign = (bits & 0x8000) ? -1 : 1
        const exp = (bits >> 10) & 0x1f
        const frac = bits & 0x03ff
        if (exp === 0) return frac === 0 ? sign * 0 : sign * Math.pow(2, -14) * (frac / 1024)
        if (exp === 0x1f) return frac === 0 ? sign * Infinity : Number.NaN
        return sign * Math.pow(2, exp - 15) * (1 + frac / 1024)
    }
    const computePercentilesFromFloats = (floats, pixelCount) => {
        const out = {}
        const scratch = new Float64Array(pixelCount)
        for (const ch of channels) {
            const off = channelIndex[ch]
            for (let i = 0; i < pixelCount; i++) {
                const v = floats[i * 4 + off]
                if (!Number.isFinite(v)) throw new Error(`Non-finite sample ${v} on channel ${ch}`)
                scratch[i] = v
            }
            scratch.sort()
            const at = (p) => {
                const idx = p * (pixelCount - 1)
                const lo = Math.floor(idx)
                const hi = Math.ceil(idx)
                return lo === hi ? scratch[lo] : scratch[lo] * (1 - (idx - lo)) + scratch[hi] * (idx - lo)
            }
            const p005 = at(low)
            const p995 = at(high)
            out[ch] = { p005, p995, span: p995 - p005 }
        }
        return out
    }

    let glFbo = null
    let glBuf = null
    let glBufSize = 0
    let gpuBuf = null
    let gpuBufSize = 0
    let decodedBuf = null
    let decodedSize = 0

    const ensureDecoded = (n) => {
        if (!decodedBuf || decodedSize !== n) {
            decodedBuf = new Float64Array(n)
            decodedSize = n
        }
        return decodedBuf
    }

    const readTexturePercentiles = async () => {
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
            if (!outputName) throw new Error(`measureTarget '${measureTarget}' output not found on pass for ${targetKey}`)
            textureId = p.surfaces.get(outputName)?.read ?? outputName
        }
        const tex = b.textures.get(textureId)
        if (!tex) throw new Error(`texture ${textureId} not found`)

        const pixelCount = tex.width * tex.height
        const elemCount = pixelCount * 4
        const floats = ensureDecoded(elemCount)

        if (b.gl) {
            const gl = b.gl
            const oldFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING)
            if (!glFbo) glFbo = gl.createFramebuffer()
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER, glFbo)
                gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0)
                const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
                if (status !== gl.FRAMEBUFFER_COMPLETE) {
                    throw new Error(`framebuffer incomplete for ${textureId}: 0x${status.toString(16)}`)
                }
                const formatName = String(tex.format || '').toLowerCase()
                if (formatName === 'rgba8' || formatName === 'rgba8unorm') {
                    const pixels = new Uint8Array(elemCount)
                    gl.readPixels(0, 0, tex.width, tex.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
                    for (let i = 0; i < elemCount; i++) floats[i] = pixels[i] / 255
                    return {
                        meta: { width: tex.width, height: tex.height, format: 'rgba8' },
                        percentiles: computePercentilesFromFloats(floats, pixelCount),
                    }
                }
                if (!glBuf || glBufSize !== elemCount) {
                    glBuf = new Float32Array(elemCount)
                    glBufSize = elemCount
                }
                gl.readPixels(0, 0, tex.width, tex.height, gl.RGBA, gl.FLOAT, glBuf)
                for (let i = 0; i < elemCount; i++) floats[i] = glBuf[i]
                return {
                    meta: { width: tex.width, height: tex.height, format: 'rgba32f' },
                    percentiles: computePercentilesFromFloats(floats, pixelCount),
                }
            } finally {
                gl.bindFramebuffer(gl.FRAMEBUFFER, oldFbo)
            }
        }

        const gpuFormat = String(tex.gpuFormat || tex.format || 'rgba16float').toLowerCase()
        const bytesPerPixel = gpuFormat.includes('32') ? 16 : (gpuFormat.includes('16') ? 8 : 4)
        const rowBytes = tex.width * bytesPerPixel
        const stride = Math.ceil(rowBytes / 256) * 256
        const bufSize = stride * tex.height
        if (!gpuBuf || gpuBufSize !== bufSize) {
            if (gpuBuf) gpuBuf.destroy()
            gpuBuf = b.device.createBuffer({
                size: bufSize,
                usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
            })
            gpuBufSize = bufSize
        }
        const encoder = b.device.createCommandEncoder()
        encoder.copyTextureToBuffer(
            { texture: tex.handle },
            { buffer: gpuBuf, bytesPerRow: stride },
            { width: tex.width, height: tex.height },
        )
        b.queue.submit([encoder.finish()])
        await gpuBuf.mapAsync(GPUMapMode.READ)
        try {
            const raw = new Uint8Array(gpuBuf.getMappedRange())
            const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
            if (bytesPerPixel === 16) {
                for (let y = 0; y < tex.height; y++) {
                    const rowBase = y * stride
                    const outBase = y * tex.width * 4
                    for (let x = 0; x < tex.width * 4; x++) {
                        floats[outBase + x] = dv.getFloat32(rowBase + x * 4, true)
                    }
                }
            } else if (bytesPerPixel === 8) {
                for (let y = 0; y < tex.height; y++) {
                    const rowBase = y * stride
                    const outBase = y * tex.width * 4
                    for (let x = 0; x < tex.width * 4; x++) {
                        floats[outBase + x] = decodeF16(dv.getUint16(rowBase + x * 2, true))
                    }
                }
            } else {
                for (let y = 0; y < tex.height; y++) {
                    const rowBase = y * stride
                    const outBase = y * tex.width * 4
                    for (let x = 0; x < tex.width * 4; x++) {
                        floats[outBase + x] = raw[rowBase + x] / 255
                    }
                }
            }
            return {
                meta: { width: tex.width, height: tex.height, format: gpuFormat },
                percentiles: computePercentilesFromFloats(floats, pixelCount),
            }
        } finally {
            gpuBuf.unmap()
        }
    }

    const compileDsl = async (dsl) => {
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
    }

    // Determine which placeholder bindings are compile-time defines vs live uniforms
    // by compiling settings[0] once and inspecting the compiled graph's effect globals.
    const results = []
    let sampleMeta = null
    let definePlaceholders = null
    let uniformBindings = null
    let lastCompileKey = null

    try {
        for (let i = 0; i < settings.length; i++) {
            const item = settings[i]
            if (i === 0) {
                await compileDsl(item.dsl)
                if (Array.isArray(placeholderBindings) && placeholderBindings.length > 0) {
                    const stepEffects = new Map()
                    for (const pass of r.pipeline.graph.passes || []) {
                        if (pass?.stepIndex !== undefined && pass.effectKey) {
                            stepEffects.set(`step_${pass.stepIndex}`, getEffect(pass.effectKey))
                        }
                    }
                    const defSet = new Set()
                    const uList = []
                    let canOptimize = true
                    for (const binding of placeholderBindings) {
                        const eff = stepEffects.get(binding.stepKey)
                        const spec = eff?.globals?.[binding.paramName]
                        if (!spec) {
                            canOptimize = false
                            break
                        }
                        if (spec.define) defSet.add(binding.placeholder)
                        else uList.push(binding)
                    }
                    if (canOptimize) {
                        definePlaceholders = [...defSet].sort()
                        uniformBindings = uList
                        lastCompileKey = definePlaceholders.map((p) => String(item[p])).join(':')
                    }
                }
            } else if (definePlaceholders !== null) {
                const compileKey = definePlaceholders.map((p) => String(item[p])).join(':')
                if (compileKey !== lastCompileKey) {
                    await compileDsl(item.dsl)
                    lastCompileKey = compileKey
                } else {
                    const stepValues = {}
                    for (const b of uniformBindings) {
                        stepValues[b.stepKey] ??= {}
                        stepValues[b.stepKey][b.paramName] = item[b.placeholder]
                    }
                    r.applyStepParameterValues(stepValues)
                }
            } else {
                await compileDsl(item.dsl)
            }

            await r.render(time)
            await r.pipeline.backend.waitForIdle?.()
            if (errors.length) throw new Error(errors.join('; '))
            const read = await readTexturePercentiles()
            sampleMeta ??= read.meta
            results.push({
                seed: item.seed,
                octaves: item.octaves,
                ridges: item.ridges,
                percentiles: read.percentiles,
            })
        }
    } finally {
        if (glFbo && r.pipeline?.backend?.gl) {
            r.pipeline.backend.gl.deleteFramebuffer(glFbo)
        }
        if (gpuBuf) {
            try { gpuBuf.destroy() } catch {}
        }
    }

    return { sampleMeta, results }
}
