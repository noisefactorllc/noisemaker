import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { compareSeamFrames, DEFAULT_FRAMES, DEFAULT_SIZE, measureLoopSeam, SETTLE_RENDERS } from './loop-seam.mjs'
import { readPortableCatalog, readShaderFiles } from './portable-catalog.mjs'
import { readW25Waves, stripShaderComments } from './w25-waves.mjs'
import { effectiveLoopLevel } from '../../shaders/src/portable/definition.js'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * Rounding bound for loop-seam equality, matching the repository's cross-backend
 * agreement rule (compareFrames / compareSeamFrames pixelsAbove2 === 0).
 */
export const LOOP_SEAM_MAX_PIXELS_ABOVE_2 = 0

const BACKENDS = ['webgl2', 'webgpu']
const EVALUATE_DEADLINE_MS = 10 * 60_000

const NOISE_OR_HASH_CALL = /\b(?:fbm|noise2D|noise3D|simplex|perlin|valueNoise|snoise|cnoise|prng|hash\w*|rand\w*)\s*\(/g
const PERIODIC_WRAPPER = /\b(?:sin|cos|TAU|6\.283|fract|mod|periodicFunction)\b/

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isRegularFile(targetPath) {
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

function isDirectory(targetPath) {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function formatOptionValue(value) {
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

function extractErrorMessage(error) {
    if (error && (typeof error === 'object' || typeof error === 'function')) {
        try {
            const msg = error.message
            if (typeof msg === 'string' && msg) return msg
        } catch {
            // Fall through to safe formatting on throwing message getter.
        }
    }
    return formatOptionValue(error)
}

function validateSeamOptions(caller, {
    backend,
    width,
    height,
    frames,
    warmupLoops,
    warmupSteps,
    maxPixelsAbove2,
    shared,
    includeExactOptions = false,
}) {
    if (!Number.isSafeInteger(width) || width < 1 || width > Math.floor(Number.MAX_SAFE_INTEGER / 4)) {
        throw new Error(`Invalid width: ${formatOptionValue(width)}`)
    }
    if (!Number.isSafeInteger(height) || height < 1 || height > Math.floor(Number.MAX_SAFE_INTEGER / (width * 4))) {
        throw new Error(`Invalid height: ${formatOptionValue(height)}`)
    }
    if (includeExactOptions) {
        if (!Number.isSafeInteger(frames) || frames < 1) {
            throw new Error(`Invalid frame count: ${formatOptionValue(frames)}`)
        }
        if (!Number.isSafeInteger(warmupLoops) || warmupLoops < 0) {
            throw new Error(`Invalid warmup loops: ${formatOptionValue(warmupLoops)}`)
        }
        if (warmupLoops + 1 > Math.floor(Number.MAX_SAFE_INTEGER / frames)) {
            throw new Error(`Frame count exceeds safe integer range: (${warmupLoops} + 1) * ${frames}`)
        }
    }
    if (!Number.isSafeInteger(warmupSteps) || warmupSteps < 0) {
        throw new Error(`Invalid warmupSteps: ${formatOptionValue(warmupSteps)}`)
    }
    if (!Number.isFinite(maxPixelsAbove2) || maxPixelsAbove2 < 0) {
        throw new Error(`Invalid maxPixelsAbove2: ${formatOptionValue(maxPixelsAbove2)}`)
    }
    let sharedBaseUrl = null
    let sharedBrowser = null
    if (shared !== null && shared !== undefined) {
        sharedBaseUrl = ownProp(shared, 'baseUrl')
        sharedBrowser = ownProp(shared, 'browser')
        if (!isPlainRecord(shared) || typeof sharedBaseUrl !== 'string' || !sharedBaseUrl.trim() || sharedBaseUrl.includes('\0') || !isPlainRecord(sharedBrowser)) {
            throw new TypeError(`${caller} shared must be a plain object with baseUrl and browser`)
        }
        if (/\s/.test(sharedBaseUrl)) {
            throw new TypeError(`${caller} shared.baseUrl must not contain whitespace: ${formatOptionValue(sharedBaseUrl)}`)
        }
        let parsedBaseUrl
        try {
            parsedBaseUrl = new URL(sharedBaseUrl)
        } catch {
            throw new TypeError(`${caller} shared.baseUrl must be a valid http(s) URL: ${formatOptionValue(sharedBaseUrl)}`)
        }
        if ((parsedBaseUrl.protocol !== 'http:' && parsedBaseUrl.protocol !== 'https:') || parsedBaseUrl.search || parsedBaseUrl.hash) {
            throw new TypeError(`${caller} shared.baseUrl must be a valid http(s) base URL without query or fragment: ${formatOptionValue(sharedBaseUrl)}`)
        }
    }
    const requested = backend === 'both' ? BACKENDS : [backend]
    if (!requested.every((name) => BACKENDS.includes(name))) {
        throw new Error(`backend must be webgl2, webgpu or both, not ${formatOptionValue(backend)}`)
    }
    return { requested, sharedBaseUrl, sharedBrowser }
}

function readLoopingScopeIds(waves) {
    const scopeSets = ownProp(waves, 'scopeSets')
    if (scopeSets !== undefined && !isPlainRecord(scopeSets)) {
        throw new TypeError('waves.scopeSets must be a plain object')
    }
    const rawLooping = ownProp(scopeSets, 'looping')
    if (rawLooping === undefined) return null
    if (!Array.isArray(rawLooping)) {
        throw new TypeError('waves.scopeSets.looping must be an array')
    }
    const ids = []
    for (let i = 0; i < rawLooping.length; i++) {
        if (!Object.hasOwn(rawLooping, i)) {
            throw new TypeError('waves.scopeSets.looping entries must be non-empty strings without NUL bytes')
        }
        const entry = rawLooping[i]
        if (typeof entry !== 'string' || !entry.trim() || entry.includes('\0')) {
            throw new TypeError('waves.scopeSets.looping entries must be non-empty strings without NUL bytes')
        }
        ids.push(entry)
    }
    return ids
}

function extractBalancedArgs(line, openParenIndex) {
    let depth = 0
    for (let i = openParenIndex; i < line.length; i++) {
        const ch = line[i]
        if (ch === '(') depth++
        else if (ch === ')') {
            depth--
            if (depth === 0) return line.slice(openParenIndex + 1, i)
        }
    }
    return line.slice(openParenIndex + 1)
}

/**
 * Scan one shader source for non-1-periodic `time` expressions.
 * Returns an array of `{ file, line, rule, snippet }` findings.
 */
export function scanShaderLoopTerms(source, file = 'shader') {
    if (typeof source !== 'string') return []
    const findings = []
    const lines = stripShaderComments(source).split(/\r\n|\r|\n/)

    for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx]
        if (!/\btime\b/.test(line)) continue
        if (/^\s*(?:uniform\s+|time\s*:\s*f32)/.test(line)) continue

        const rules = new Set()

        // 1. Noise or hash call taking an unwrapped `time` argument.
        NOISE_OR_HASH_CALL.lastIndex = 0
        let match
        while ((match = NOISE_OR_HASH_CALL.exec(line)) !== null) {
            const openParen = match.index + match[0].length - 1
            const args = extractBalancedArgs(line, openParen)
            if (/\btime\b/.test(args) && !PERIODIC_WRAPPER.test(args)) {
                rules.add('linear-time-in-noise-or-hash')
            }
        }

        // 2. Endpoint branch that differs between time == 0.0 and time == 1.0.
        if (/\btime\s*(?:==|!=)\s*0(?:\.0+)?(?![\w.])/.test(line) ||
            /(?<![\w.])0(?:\.0+)?\s*(?:==|!=)\s*(?:\w+\.)?time\b/.test(line) ||
            /\btime\s*<\s*0\.0*\d+\b/.test(line)) {
            rules.add('time-zero-branch')
        }

        // 3. Monotonic integer conversion or floor of `time` (excluding manual fract `x - floor(x)`).
        const isManualFract = /\([^)]*\btime\b[^)]*\)\s*-\s*floor\s*\([^)]*\btime\b[^)]*\)/.test(line)
        if (
            !isManualFract &&
            /\b(?:u?int|i32|u32|floor)\s*\([^;\n]*\btime\b/.test(line) &&
            !/\b(?:fract|mod|%|TAU|sin|cos)\b/.test(line)
        ) {
            rules.add('monotonic-integer-time')
        }

        // 4. Raw bitcast of `time` (`0.0` vs `1.0` have distinct IEEE-754 bit patterns).
        if (/\b(?:floatBitsToUint|bitcast\s*<\s*u32\s*>)\s*\([^;\n]*\btime\b/.test(line)) {
            rules.add('raw-time-bitcast')
        }

        // 5. Irrational PHI frequency multiplier on `time`.
        if (/\btime\b[^;\n]*\bPHI\b|\bPHI\b[^;\n]*\btime\b/.test(line)) {
            rules.add('irrational-phi-time')
        }

        for (const rule of rules) {
            findings.push({
                file,
                line: idx + 1,
                rule,
                snippet: line.trim().slice(0, 120),
            })
        }
    }

    return findings
}

function resolveSafeEffectDir(repoRoot, effectId) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (typeof effectId !== 'string' || effectId.includes('\\') || effectId.includes('\0')) {
        throw new Error(`Invalid effectId: ${formatOptionValue(effectId)}`)
    }
    const parts = effectId.split('/')
    if (parts.length !== 2 || parts.some(part => !part.trim() || part === '.' || part === '..')) {
        throw new Error(`Invalid effectId: ${effectId}`)
    }
    const effectsRoot = path.resolve(repoRoot, 'shaders/effects')
    const dir = path.resolve(effectsRoot, effectId)
    if (!dir.startsWith(`${effectsRoot}${path.sep}`)) {
        throw new Error(`effectId escapes shaders/effects: ${effectId}`)
    }
    return dir
}

/**
 * Scan all GLSL and WGSL shader files of one effect for non-1-periodic `time` terms.
 */
export function scanEffectLoopTerms(repoRoot, effectId) {
    const dir = resolveSafeEffectDir(repoRoot, effectId)
    if (!isDirectory(dir)) return []
    const shaders = readShaderFiles(dir)
    const findings = []
    if (!isPlainRecord(shaders)) return findings
    for (const [program, stages] of Object.entries(shaders)) {
        if (!isPlainRecord(stages)) continue
        for (const [stage, source] of Object.entries(stages)) {
            const language = stage === 'wgsl' ? 'wgsl' : 'glsl'
            const extension = stage === 'vertex' ? 'vert' : stage === 'fragment' ? 'frag' : stage
            findings.push(...scanShaderLoopTerms(source, `${effectId}/${language}/${program}.${extension}`))
        }
    }
    return findings
}

/**
 * Run the deterministic static loop-term scan across W25's `looping` scope set.
 */
export async function scanCatalogLoopTerms(repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`scanCatalogLoopTerms requires an existing repoRoot directory: ${repoRoot}`)
    }
    const waves = readW25Waves(repoRoot)
    const loopingIds = readLoopingScopeIds(waves)
    const ids = loopingIds !== null
        ? loopingIds
        : (await readPortableCatalog({ effectsRoot: path.join(repoRoot, 'shaders/effects') })).map((entry) => entry.effectId)
    const failures = new Map()
    for (const id of ids) {
        const hits = scanEffectLoopTerms(repoRoot, id)
        if (hits.length > 0) failures.set(id, hits)
    }
    return {
        scanned: ids.length,
        failingIds: [...failures.keys()].sort(),
        failures,
    }
}

// A periodic oscillator can be time-even. Its judgment applies only while the
// reviewed expressions are present in executable code on both backends.
export function validateTimeEvenReview(effectId, review, shaders) {
    if (typeof effectId !== 'string' || !effectId.trim()) {
        throw new TypeError('effectId must be a non-empty string')
    }
    if (!isPlainRecord(review)) {
        throw new TypeError(`${effectId}: time-even review must be a plain object`)
    }
    const reviewer = ownProp(review, 'reviewer')
    if (typeof reviewer !== 'string' || !reviewer.trim()) {
        throw new Error(`${effectId}: missing time-even reviewer`)
    }
    const shaderValues = isPlainRecord(shaders)
        ? Object.values(shaders)
        : []
    for (const language of ['glsl', 'wgsl']) {
        const expression = ownProp(review, language)
        const stages = language === 'glsl' ? ['glsl', 'vertex', 'fragment'] : ['wgsl']
        if (typeof expression !== 'string' || !expression.trim() || !shaderValues.some(program =>
            isPlainRecord(program) && stages.some(stage =>
                Object.hasOwn(program, stage) && typeof program[stage] === 'string' && stripShaderComments(program[stage]).includes(expression)))) {
            throw new Error(`${effectId}: missing or stale time-even ${language} expression`)
        }
    }
}

export async function measureLoopMotion(first, sample, options = {}) {
    if (typeof sample !== 'function') {
        throw new TypeError('measureLoopMotion sample must be a function')
    }
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('measureLoopMotion options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const maxPixelsAbove2 = ownOr(opts, 'maxPixelsAbove2', LOOP_SEAM_MAX_PIXELS_ABOVE_2)
    const zeroSpeed = ownOr(opts, 'zeroSpeed', false)
    const review = ownOr(opts, 'review', null)
    if (!Number.isFinite(maxPixelsAbove2) || maxPixelsAbove2 < 0) {
        throw new Error(`Invalid maxPixelsAbove2: ${formatOptionValue(maxPixelsAbove2)}`)
    }
    if (typeof zeroSpeed !== 'boolean') {
        throw new TypeError(`measureLoopMotion zeroSpeed must be a boolean, not ${formatOptionValue(zeroSpeed)}`)
    }
    compareSeamFrames(first, first)
    const pairs = []
    // Dyadic phases keep both timestamps exact in the shader. Avoid the
    // quarter turns where faster periodic motions can revisit the same point.
    for (const phase of [5 / 32, 11 / 32]) {
        const mirror = 1 - phase
        const a = await sample(phase)
        const b = await sample(mirror)
        const movedPixels = Math.max(compareSeamFrames(first, a).pixelsAbove2, compareSeamFrames(first, b).pixelsAbove2)
        const { pixelsAbove2, maxDifference } = compareSeamFrames(a, b)
        pairs.push({ phase, mirror, movedPixels, pixelsAbove2, maxDifference })
    }
    if (pairs.some(pair => pair.pixelsAbove2 > maxPixelsAbove2)) return { kind: 'moving', pairs, passed: true }
    if (!pairs.some(pair => pair.movedPixels > maxPixelsAbove2)) {
        return { kind: zeroSpeed ? 'zero-speed' : 'stationary', pairs, passed: true }
    }
    return { kind: 'time-even', pairs, review, passed: Boolean(review) }
}

// A half-cycle blend can look smooth across the seam. Likewise a hash or a
// paused input can obscure a special case in the rendered image. Check these
// constructions in the shader as well as comparing the actual playback steps.
export function scanPlaybackTerms(source) {
    if (typeof source !== 'string') return []
    const code = stripShaderComments(source)
    const rules = new Set()
    const aliases = new Set(['time'])
    const halfSines = new Set()
    const envelopes = new Set()
    for (const statement of code.split(';')) {
        const assignment = statement.match(/\b(\w+)\s*(?::\s*f32\s*)?=\s*([^=][\s\S]*)$/)
        if (assignment) {
            const [, name, value] = assignment
            if (/^fract\s*\(\s*(?:\w+\.)?time\s*\)\s*$/.test(value)) aliases.add(name)
            if (/^sin\s*\([^;]*(?:\bPI\b|\*\s*0\.5\b)/.test(value)) halfSines.add(name)
            const square = value.match(/^(\w+)\s*\*\s*\1\s*$/)
            if (square && halfSines.has(square[1])) envelopes.add(name)
        }
        for (const match of statement.matchAll(/\b(\w+)\s*==\s*0(?:\.0+)?(?![\w.])|(?<![\w.])0(?:\.0+)?\s*==\s*(?:\w+\.)?(\w+)\b/g)) {
            if (aliases.has(match[1] ?? match[2])) rules.add('frame-zero-branch')
        }
        const blend = statement.match(/\b(\w+)\s*\+\s*\([^;]+-\s*\1\s*\)\s*\*\s*(\w+)\b/)
        if (envelopes.has(blend?.[2])) rules.add('seam-envelope')
        for (const call of statement.matchAll(/\bmix\s*\(/g)) {
            const args = extractBalancedArgs(statement, call.index + call[0].length - 1)
            if (envelopes.has(args.slice(args.lastIndexOf(',') + 1).trim())) rules.add('seam-envelope')
        }
        for (const call of statement.matchAll(NOISE_OR_HASH_CALL)) {
            const args = extractBalancedArgs(statement, call.index + call[0].length - 1)
            if (/\bfract\s*\(\s*(?:\w+\.)?time\s*\)/.test(args) && !/\b(?:sin|cos)\s*\(/.test(args)) {
                rules.add('wrapped-linear-noise')
            }
        }
    }
    return [...rules]
}

// Match the wrap of a stepped time input with its interior bucket changes.
export function quantizedLoopRates(shaders) {
    if (!shaders || typeof shaders !== 'object' || Array.isArray(shaders)) return []
    const rates = new Set()
    const bucket = /\b(?:uint|u32|int|i32|floor)\s*\(\s*(?:fract\s*\(\s*(?:\w+\.)?time\s*\)\s*\*\s*(\d+)(?:\.0+)?|(\d+)(?:\.0+)?\s*\*\s*fract\s*\(\s*(?:\w+\.)?time\s*\))\s*\)/g
    for (const stages of Object.values(shaders)) {
        if (!stages || typeof stages !== 'object' || Array.isArray(stages)) continue
        for (const source of Object.values(stages)) {
            if (typeof source !== 'string') continue
            for (const [, right, left] of stripShaderComments(source).matchAll(bucket)) rates.add(Number(right ?? left))
        }
    }
    return [...rates].sort((a, b) => a - b)
}

// Compare equally spaced steps on either side of the wrap to a step away
// from it and one immediately before it. A single large jump can be isolated
// to the incoming step (wrapped ramp) or affect both steps (frame-zero cut).
export async function measurePlaybackWrap(frames, sample, maxPixelsAbove2 = LOOP_SEAM_MAX_PIXELS_ABOVE_2, rates = []) {
    if (typeof sample !== 'function') {
        throw new TypeError('measurePlaybackWrap sample must be a function')
    }
    if (!Number.isSafeInteger(frames) || frames < 3) {
        throw new Error(`Invalid playback wrap frame count: ${formatOptionValue(frames)}`)
    }
    if (!Number.isFinite(maxPixelsAbove2) || maxPixelsAbove2 < 0) {
        throw new Error(`Invalid maxPixelsAbove2: ${formatOptionValue(maxPixelsAbove2)}`)
    }
    if (rates !== undefined && rates !== null && !Array.isArray(rates)) {
        throw new TypeError('measurePlaybackWrap rates must be an array')
    }
    const boundaries = new Set()
    if (Array.isArray(rates)) {
        for (let i = 0; i < rates.length; i++) {
            if (!Object.hasOwn(rates, i)) continue
            const rate = rates[i]
            if (!Number.isSafeInteger(rate) || rate < 2 || rate >= frames) continue
            for (let k = 1; k < rate; k++) boundaries.add(Math.ceil(k * frames / rate) - 1)
        }
    }
    const interiorSteps = []
    for (const frame of boundaries.size ? boundaries : [Math.floor(frames / 6)]) {
        const a = await sample(frame / frames, true)
        const b = await sample((frame + 1) / frames, false)
        interiorSteps.push({ frame, ...compareSeamFrames(a, b) })
    }
    const lead = await sample((frames - 2) / frames, true)
    const before = await sample((frames - 1) / frames, false)
    const at = await sample(0, false)
    const after = await sample(1 / frames, false)
    const maxInterior = Math.max(...interiorSteps.map(step => step.meanAbsoluteDifference))
    const adjacent = compareSeamFrames(lead, before)
    const incoming = compareSeamFrames(before, at)
    const outgoing = compareSeamFrames(at, after)
    // Only continuous motion uses the pixel tolerance and speed margin.
    const reference = Math.max(maxInterior, adjacent.meanAbsoluteDifference)
    const jump = step => step.pixelsAbove2 > maxPixelsAbove2 && step.meanAbsoluteDifference > 8 * reference
    // A bucket transition is deterministic. Compare raw means against all
    // interior bucket changes, including in the equal-state probe. Even a
    // one-byte wrap fails when every interior change is zero.
    const passed = boundaries.size
        ? incoming.meanAbsoluteDifference <= maxInterior && !jump(outgoing)
        : !jump(incoming) && !jump(outgoing)
    return { frames, interiorSteps, maxInterior, adjacent, incoming, outgoing, passed }
}

async function probeMotion({ evaluate, readFrame, failIfErrors, first }, { effectId, review, rates, warmupSteps, maxPixelsAbove2 }) {
    const { zeroSpeed, hasSimulation, frames } = await evaluate(id => {
        const r = window.w25LoopProbe?.r ?? window.loopSeam.renderer
        const passes = r.pipeline.graph.passes.filter(pass => !id || pass.effectKey?.replace('.', '/') === id)
        if (!passes.length) throw new Error(`No render pass for ${id}`)
        const speeds = passes.map(pass => pass.uniforms?.speed).filter(speed => speed !== undefined)
        return {
            zeroSpeed: speeds.length > 0 && speeds.every(speed => speed === 0),
            hasSimulation: r.pipeline.hasSimulation,
            frames: r.pipeline.clock.stepsPerLoop,
        }
    }, effectId)
    const sample = async (phase, playbackStart) => {
        await evaluate(runIsolatedPhase, { phase, warmupSteps, effectId, playbackStart })
        failIfErrors(`motion at ${phase}`)
        return readFrame()
    }
    // An exact seam can include accumulated simulation state. Compare each
    // interior measurement with a reference from the same reset state.
    const motion = await measureLoopMotion(hasSimulation ? await sample(0) : first, sample, { maxPixelsAbove2, zeroSpeed, review })
    const wrap = await measurePlaybackWrap(frames, sample, maxPixelsAbove2, rates)
    // Particle displacement can hide a jump in a force field. Repeat the
    // comparison with the same initial state for each phase, as at the seam.
    const isolated = hasSimulation ? await measurePlaybackWrap(frames, phase => sample(phase), maxPixelsAbove2, rates) : null
    return { ...motion, wrap, isolated, passed: motion.passed && wrap.passed && (isolated?.passed ?? true) }
}

/**
 * Check a program with `loopLevel === 'exact'` on WebGL2 and/or WebGPU via
 * loop-seam harness (`scripts/lib/loop-seam.mjs`).
 */
export async function measureExactLoopSeam(dsl, options = {}) {
    if (typeof dsl !== 'string' || !dsl.trim()) {
        throw new TypeError('measureExactLoopSeam requires a non-empty DSL string')
    }
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('measureExactLoopSeam options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const effectId = ownOr(opts, 'effectId', null)
    const rates = ownOr(opts, 'rates', [])
    const review = ownOr(opts, 'review', null)
    const warmupSteps = ownOr(opts, 'warmupSteps', 2)
    const backend = ownOr(opts, 'backend', 'both')
    const width = ownOr(opts, 'width', DEFAULT_SIZE.width)
    const height = ownOr(opts, 'height', DEFAULT_SIZE.height)
    const frames = ownOr(opts, 'frames', DEFAULT_FRAMES)
    const warmupLoops = ownOr(opts, 'warmupLoops', 0)
    const maxPixelsAbove2 = ownOr(opts, 'maxPixelsAbove2', LOOP_SEAM_MAX_PIXELS_ABOVE_2)
    const out = ownProp(opts, 'out')
    const effects = ownOr(opts, 'effects', null)
    const meshInputs = ownOr(opts, 'meshInputs', [])
    const shared = ownOr(opts, 'shared', null)
    if (rates !== undefined && rates !== null && !Array.isArray(rates)) {
        throw new TypeError('measureExactLoopSeam rates must be an array')
    }
    if (effectId !== null && (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0'))) {
        throw new TypeError(`Invalid effectId: ${formatOptionValue(effectId)}`)
    }
    if (!Number.isSafeInteger(warmupSteps) || warmupSteps < 0) {
        throw new Error(`Invalid warmupSteps: ${formatOptionValue(warmupSteps)}`)
    }
    if (!Number.isFinite(maxPixelsAbove2) || maxPixelsAbove2 < 0) {
        throw new Error(`Invalid maxPixelsAbove2: ${formatOptionValue(maxPixelsAbove2)}`)
    }
    const result = await measureLoopSeam(dsl, {
        backend,
        width,
        height,
        frames,
        warmupLoops,
        out,
        effects,
        meshInputs,
        shared,
        inspectMotion: context => probeMotion(context, { effectId, review, rates, warmupSteps, maxPixelsAbove2 }),
    })
    const backends = result.backends.map((entry) => ({
        ...entry,
        passed: entry.motion.passed && entry.pixelsAbove2 <= maxPixelsAbove2 && entry.irregularSteps.filter((s) => s.frame > 0).length === 0,
    }))
    return {
        mode: 'exact',
        maxPixelsAbove2,
        passed: backends.every((entry) => entry.passed),
        run: result.run,
        backends,
    }
}

/**
 * Check a program with `loopLevel === 'noise'` by observing its phase-0 vs phase-1
 * output from identical initial state on WebGL2 and/or WebGPU.
 *
 * For stateful effects (`pipeline.hasSimulation`), simulation state accumulates
 * across a loop and `clock.stepTime(N)` wraps back to 0. To observe the noise
 * terms apart from accumulated state:
 *   1. Reset simulation state and run `warmupSteps` identical steps to reach state S0.
 *   2. Execute one evaluation pass with `time = 0.0` (overriding stepTime and draw time) -> frame 0.
 *   3. Reset simulation state and run the same `warmupSteps` identical steps to reach identical S0.
 *   4. Execute one evaluation pass with `time = 1.0` -> frame 1.
 *   5. Compare frame 0 and frame 1 using `compareSeamFrames`.
 *
 * For stateless effects, renders directly at `time = 0.0` (frame 0) and `time = 1.0` (frame 1).
 */
export async function measureNoiseLoopSeam(dsl, options = {}) {
    if (typeof dsl !== 'string' || !dsl.trim() || dsl.includes('\0')) {
        throw new TypeError('measureNoiseLoopSeam requires a non-empty DSL string without NUL bytes')
    }
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('measureNoiseLoopSeam options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const effectId = ownOr(opts, 'effectId', null)
    const rates = ownOr(opts, 'rates', [])
    const review = ownOr(opts, 'review', null)
    const backend = ownOr(opts, 'backend', 'both')
    const width = ownOr(opts, 'width', DEFAULT_SIZE.width)
    const height = ownOr(opts, 'height', DEFAULT_SIZE.height)
    const warmupSteps = ownOr(opts, 'warmupSteps', 2)
    const maxPixelsAbove2 = ownOr(opts, 'maxPixelsAbove2', LOOP_SEAM_MAX_PIXELS_ABOVE_2)
    const effects = ownOr(opts, 'effects', null)
    const meshInputs = ownOr(opts, 'meshInputs', [])
    const shared = ownOr(opts, 'shared', null)
    if (rates !== undefined && rates !== null && !Array.isArray(rates)) {
        throw new TypeError('measureNoiseLoopSeam rates must be an array')
    }
    if (effectId !== null && (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0'))) {
        throw new TypeError(`Invalid effectId: ${formatOptionValue(effectId)}`)
    }
    const { requested, sharedBaseUrl, sharedBrowser } = validateSeamOptions('measureNoiseLoopSeam', {
        backend,
        width,
        height,
        warmupSteps,
        maxPixelsAbove2,
        shared,
    })
    if (effects !== null && effects !== undefined) {
        if (!Array.isArray(effects)) {
            throw new TypeError('measureNoiseLoopSeam effects must be an array of non-empty strings')
        }
        for (let i = 0; i < effects.length; i++) {
            if (!Object.hasOwn(effects, i) || typeof effects[i] !== 'string' || !effects[i].trim() || effects[i].includes('\0')) {
                throw new TypeError('measureNoiseLoopSeam effects must be an array of non-empty strings without NUL bytes')
            }
        }
    }
    if (meshInputs !== null && meshInputs !== undefined) {
        if (!Array.isArray(meshInputs)) {
            throw new TypeError('measureNoiseLoopSeam meshInputs must be an array')
        }
        for (let i = 0; i < meshInputs.length; i++) {
            if (!Object.hasOwn(meshInputs, i)) {
                throw new TypeError('measureNoiseLoopSeam meshInputs entries must be { path, mesh } objects with non-empty strings')
            }
            const item = meshInputs[i]
            const itemPath = ownProp(item, 'path')
            const itemMesh = ownProp(item, 'mesh')
            if (
                !isPlainRecord(item) ||
                typeof itemPath !== 'string' || !itemPath.trim() || itemPath.includes('\0') ||
                typeof itemMesh !== 'string' || !itemMesh.trim() || itemMesh.includes('\0')
            ) {
                throw new TypeError('measureNoiseLoopSeam meshInputs entries must be { path, mesh } objects with non-empty strings without NUL bytes')
            }
            if (
                itemPath.startsWith('/') ||
                itemPath.includes('\\') ||
                /\s/.test(itemPath) ||
                itemPath.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
            ) {
                throw new TypeError(`measureNoiseLoopSeam meshInputs path must be a normalized relative path: ${formatOptionValue(itemPath)}`)
            }
        }
    }
    if (shared !== null && shared !== undefined) {
        if (typeof sharedBrowser.version !== 'function' || typeof sharedBrowser.newPage !== 'function') {
            throw new TypeError('measureNoiseLoopSeam shared.browser must provide version() and newPage() methods')
        }
    }
    const [
        { PNG },
        { launchShaderTestBrowser },
        { isReadbackPerformanceWarning },
        { withPageDeadline },
    ] = await Promise.all([
        import('pngjs'),
        import('./shader-test-browser.mjs'),
        import('./shader-parity-attestation.mjs'),
        import('./agreement-browser.mjs'),
    ])
    const root = REPO_ROOT
    process.env.SHADE_PROJECT_ROOT ??= root
    const ownsSession = !shared
    let releaseServer = null
    let baseUrl = sharedBaseUrl
    let browser = sharedBrowser
    const backends = []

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
            const readFrame = async () => {
                const frame = PNG.sync.read(await page.locator('canvas').screenshot())
                if (frame.width !== width || frame.height !== height) {
                    throw new Error(`presented ${frame.width}x${frame.height}, not ${width}x${height}`)
                }
                return frame
            }

            try {
                await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                await page.setContent(`<style>body{margin:0;background:#000}canvas{display:block}</style><canvas width="${width}" height="${height}"></canvas>`)
                const setup = await evaluate(setUpNoiseProbe, { baseUrl, backend: name, width, height, dsl, effects, meshInputs })
                failIfErrors('setup')

                const phase0 = await evaluate(runIsolatedPhase, { phase: 0, warmupSteps })
                failIfErrors('phase0')
                const first = await readFrame()

                const phase1 = await evaluate(runIsolatedPhase, { phase: 1, warmupSteps })
                failIfErrors('phase1')
                const second = await readFrame()

                const comparison = compareSeamFrames(first, second)
                const motion = await probeMotion({ evaluate, readFrame, failIfErrors, first }, { effectId, review, rates, warmupSteps, maxPixelsAbove2 })
                backends.push({
                    backend: name,
                    hasSimulation: setup.hasSimulation,
                    stepsPerLoop: phase0.stepsPerLoop,
                    probeSteps: [phase0.probeSteps, phase1.probeSteps],
                    ...comparison,
                    motion,
                    passed: motion.passed && comparison.pixelsAbove2 <= maxPixelsAbove2,
                    gpu: setup.gpu,
                    browser: browserBuild,
                })
            } catch (error) {
                const cause = extractErrorMessage(error).replace(/^page\.evaluate: (Error: )?/, '').split('\n').filter((line) => !/^\s+at /.test(line)).join('; ')
                throw new Error(`${name}: ${cause}`)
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
        mode: 'noise',
        maxPixelsAbove2,
        warmupSteps,
        passed: backends.every((entry) => entry.passed),
        backends,
    }
}

async function setUpNoiseProbe({ baseUrl, backend, width, height, dsl, effects, meshInputs }) {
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
            if (adapter) {
                adapterInfo = Object.fromEntries(
                    ['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter']
                        .map((key) => [key, adapter.info[key]]),
                )
            }
            return adapter
        }
    }
    const r = new CanvasRenderer({
        canvas: document.querySelector('canvas'),
        width,
        height,
        basePath: baseUrl,
        useBundles: true,
        bundlePath: `${baseUrl}/effects`,
        preferWebGPU: backend === 'webgpu',
        onError: (error) => errors.push(error.message || String(error)),
    })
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
        const detail = error?.message || error?.diagnostics?.map((d) => d.message).join('; ') || JSON.stringify(error)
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
        gpu = {
            renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
            vendor: gl.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
        }
    }
    await r.render(0)
    for (const mesh of meshInputs || []) {
        const loaded = await r.loadOBJFromURL(`${baseUrl}/${mesh.path}`, mesh.mesh)
        if (!loaded?.success || !loaded.vertexCount) {
            throw new Error(`Mesh fixture did not load: ${mesh.path} ${loaded?.error || ''}`)
        }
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
    }
    await r.pipeline.whenAsyncInitsSettled()
    if (errors.length) throw new Error(errors.join('; '))
    window.w25LoopProbe = { r, errors, hasSimulation: Boolean(r.pipeline?.hasSimulation) }
    return { gpu, hasSimulation: Boolean(r.pipeline?.hasSimulation), settleRenders: 1 }
}

async function runIsolatedPhase({ phase, warmupSteps, effectId = null, playbackStart }) {
    const probe = window.w25LoopProbe ?? window.loopSeam
    const r = probe.r ?? probe.renderer
    const { errors } = probe
    const { pipeline } = r
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10))
    const renderOnce = async (t) => {
        for (let attempt = 0; ; attempt++) {
            const before = r.pipeline.frameIndex
            await r.render(t)
            if (r.pipeline.frameIndex !== before) break
            if (attempt === 99) throw new Error(`Render at time ${t} was skipped 100 times`)
            await settle()
        }
    }

    // Hold the rest of the program at phase zero during motion probes.
    // An animated downstream camera can otherwise conceal a reversing path.
    const renderProbe = async t => {
        const execute = pipeline.executeGraphPass
        const previousTime = pipeline.globalUniforms.time
        pipeline.executeGraphPass = (pass, _time, written) => {
            const time = !effectId || pass.effectKey?.replace('.', '/') === effectId ? phase : 0
            pipeline.globalUniforms.time = time
            return execute.call(pipeline, pass, time, written)
        }
        try {
            await renderOnce(t)
            await pipeline.backend.waitForIdle()
        } finally {
            pipeline.executeGraphPass = execute
            pipeline.globalUniforms.time = previousTime
        }
    }
    if (playbackStart !== undefined) {
        // Keep the native clock and accumulated state between adjacent frames.
        if (playbackStart) pipeline.resetSimulation()
        const before = pipeline.clock.stepsSinceStart
        await renderProbe(phase)
        if (errors.length) throw new Error(errors.join('; '))
        if (pipeline.hasSimulation && pipeline.clock.stepsSinceStart - before !== 1) {
            throw new Error(`Playback at ${phase} did not advance by one step`)
        }
        return
    }
    if (!pipeline.hasSimulation) {
        if (effectId) await renderProbe(phase)
        else await renderOnce(phase)
        if (errors.length) throw new Error(errors.join('; '))
        return { stepsPerLoop: null, probeSteps: 0 }
    }

    const clock = r.pipeline.clock
    const loopSteps = clock.stepsPerLoop
    if (!Number.isInteger(loopSteps) || loopSteps < 1) {
        throw new Error(`Invalid clock.stepsPerLoop: ${loopSteps}`)
    }

    r.pipeline.resetSimulation()
    for (let step = 0; step < warmupSteps; step++) {
        await renderOnce(step / loopSteps)
    }

    // Override stepTime and executeGraphPass time for this single probe step
    // so phase 0 and phase 1 evaluate from bit-identical state S0 without
    // clock.stepTime wrapping phase 1 back to 0.
    const stepsBeforeProbe = clock.stepsSinceStart
    const origStepTime = clock.stepTime
    clock.stepTime = () => phase
    try {
        await renderProbe(warmupSteps / loopSteps)
    } finally {
        clock.stepTime = origStepTime
    }
    const probeSteps = clock.stepsSinceStart - stepsBeforeProbe
    if (probeSteps !== 1) {
        throw new Error(`Probe render at phase ${phase} advanced clock.stepsSinceStart by ${probeSteps}, expected 1`)
    }
    if (errors.length) throw new Error(errors.join('; '))
    return { stepsPerLoop: loopSteps, probeSteps }
}

// Keep the original endpoint programs. Exercise motion separately when a
// paused input or the stepped neighbor selection masks the animated term.
const flockProgram = args => `search synth, points, render
noise(seed: 1).pointsEmit(stateSize: x64).flock(${args}).pointsRender().write(o0)
render(o0)`
const PLAYBACK_CONTROLS = {
    'filter/snow': {
        active: 'search synth, filter\nnoise(seed: 1, scaleX: 50, scaleY: 50).snow(pause: false).write(o0)\nrender(o0)',
    },
    'points/flock': {
        force: flockProgram('separation: 0, alignment: 0, cohesion: 0, noiseWeight: 0.1'),
        seed: flockProgram('noiseWeight: 0'),
    },
}

/**
 * Resolve an effect's effective loop level (`noise` or `exact`) and run the
 * corresponding dual-backend check on `dsl`.
 */
export async function checkEffectLoop(repoRoot, effectId, opts = {}) {
    const effectDir = resolveSafeEffectDir(repoRoot, effectId)
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
        throw new TypeError('checkEffectLoop options must be a plain object')
    }
    const o = isPlainRecord(opts) ? opts : {}
    const dsl = ownProp(o, 'dsl')
    const levelOverride = ownOr(o, 'levelOverride', null)
    const backend = ownOr(o, 'backend', 'both')
    const width = ownOr(o, 'width', DEFAULT_SIZE.width)
    const height = ownOr(o, 'height', DEFAULT_SIZE.height)
    const frames = ownOr(o, 'frames', DEFAULT_FRAMES)
    const warmupLoops = ownOr(o, 'warmupLoops', 0)
    const warmupSteps = ownOr(o, 'warmupSteps', 2)
    const maxPixelsAbove2 = ownOr(o, 'maxPixelsAbove2', LOOP_SEAM_MAX_PIXELS_ABOVE_2)
    const shared = ownOr(o, 'shared', null)
    if (levelOverride !== null && levelOverride !== undefined && levelOverride !== 'exact' && levelOverride !== 'noise') {
        throw new Error(`Invalid levelOverride: ${formatOptionValue(levelOverride)}`)
    }
    if (dsl !== undefined && (typeof dsl !== 'string' || !dsl.trim() || dsl.includes('\0'))) {
        throw new TypeError('checkEffectLoop dsl must be a non-empty string without NUL bytes')
    }
    validateSeamOptions('checkEffectLoop', {
        backend,
        width,
        height,
        frames,
        warmupLoops,
        warmupSteps,
        maxPixelsAbove2,
        shared,
        includeExactOptions: true,
    })
    if (!isDirectory(repoRoot)) {
        throw new Error(`checkEffectLoop requires an existing repoRoot directory: ${repoRoot}`)
    }
    const defPath = path.join(effectDir, 'definition.json')
    const rawDef = isRegularFile(defPath) ? JSON.parse(fs.readFileSync(defPath, 'utf8')) : {}
    const def = isPlainRecord(rawDef) ? rawDef : {}
    const level = levelOverride ?? effectiveLoopLevel(def)
    const casesPath = path.join(repoRoot, 'shaders/tests/fixtures/portable/render-cases.json')
    const rawCasesFile = isRegularFile(casesPath) ? JSON.parse(fs.readFileSync(casesPath, 'utf8')) : null
    const cases = isPlainRecord(rawCasesFile) && isPlainRecord(ownProp(rawCasesFile, 'cases')) ? rawCasesFile.cases : {}
    const renderCase = Object.hasOwn(cases, effectId) && isPlainRecord(cases[effectId]) ? cases[effectId] : null
    const resolvedDsl = dsl ?? ownProp(renderCase, 'dsl') ?? ownProp(def, 'defaultProgram')
    if (typeof resolvedDsl !== 'string' || !resolvedDsl.trim()) {
        throw new Error(`No DSL program available for ${effectId}`)
    }
    const timeEvenPath = path.join(repoRoot, 'shaders/tests/fixtures/w25/time-even.json')
    if (!isRegularFile(timeEvenPath)) {
        throw new Error(`Missing or invalid time-even judgments file: ${timeEvenPath}`)
    }
    const rawJudgments = JSON.parse(fs.readFileSync(timeEvenPath, 'utf8'))
    if (!isPlainRecord(rawJudgments)) {
        throw new TypeError(`Invalid time-even judgments file (expected JSON object): ${timeEvenPath}`)
    }
    const judgments = rawJudgments
    const review = dsl === undefined && Object.hasOwn(judgments, effectId) ? (judgments[effectId] ?? null) : null
    const shaders = isDirectory(effectDir) ? readShaderFiles(effectDir) : {}
    const rates = quantizedLoopRates(shaders)
    if (review !== null) validateTimeEvenReview(effectId, review, shaders)
    const playbackFindings = []
    if (isPlainRecord(shaders)) {
        for (const [program, stages] of Object.entries(shaders)) {
            if (!isPlainRecord(stages)) continue
            for (const [stage, source] of Object.entries(stages)) {
                if (typeof source !== 'string') continue
                for (const rule of scanPlaybackTerms(source)) playbackFindings.push({ program, stage, rule })
            }
        }
    }
    const measure = level === 'exact' ? measureExactLoopSeam : measureNoiseLoopSeam
    const options = {
        effectId, rates, backend, width, height, frames, warmupLoops, warmupSteps, maxPixelsAbove2, shared,
        effects: dsl ? null : (ownProp(renderCase, 'effects') ?? null),
        meshInputs: dsl ? [] : (ownProp(renderCase, 'meshInputs') ?? []),
    }
    const result = await measure(resolvedDsl, { ...options, review })
    const controls = []
    const effectControls = !dsl && Object.hasOwn(PLAYBACK_CONTROLS, effectId) ? PLAYBACK_CONTROLS[effectId] : {}
    for (const [name, program] of Object.entries(effectControls)) {
        const measured = await measure(program, options)
        for (const entry of measured.backends) controls.push({ name, ...entry })
    }
    const backends = result.backends.map(entry => {
        const findings = playbackFindings.filter(f => (f.stage === 'wgsl') === (entry.backend === 'webgpu'))
        const probes = controls.filter(control => control.backend === entry.backend)
        return { ...entry, controls: probes, passed: entry.passed && !findings.length && probes.every(p => p.passed) }
    })
    return { effectId, level, ...result, playbackFindings, backends, passed: backends.every(b => b.passed) }
}

/**
 * Run the dual-backend loop check across W25's `looping` scope set and every
 * catalog effect declaring `loopLevel: "exact"` (or a named subset of IDs),
 * reusing one browser and static server across both `noise` and `exact` checks.
 */
export async function checkCatalogLoops(repoRoot = REPO_ROOT, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('checkCatalogLoops options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const ids = ownOr(opts, 'ids', null)
    const backend = ownOr(opts, 'backend', 'both')
    const width = ownOr(opts, 'width', DEFAULT_SIZE.width)
    const height = ownOr(opts, 'height', DEFAULT_SIZE.height)
    const frames = ownOr(opts, 'frames', DEFAULT_FRAMES)
    const warmupLoops = ownOr(opts, 'warmupLoops', 0)
    const warmupSteps = ownOr(opts, 'warmupSteps', 2)
    const maxPixelsAbove2 = ownOr(opts, 'maxPixelsAbove2', LOOP_SEAM_MAX_PIXELS_ABOVE_2)
    const log = ownOr(opts, 'log', () => {})
    if (ids !== null && ids !== undefined) {
        if (!Array.isArray(ids)) {
            throw new TypeError('checkCatalogLoops ids must be an array of non-empty strings')
        }
        for (let i = 0; i < ids.length; i++) {
            if (!Object.hasOwn(ids, i) || typeof ids[i] !== 'string' || !ids[i].trim()) {
                throw new TypeError('checkCatalogLoops ids must be an array of non-empty strings')
            }
            resolveSafeEffectDir(repoRoot, ids[i])
        }
    }
    if (typeof log !== 'function') {
        throw new TypeError('checkCatalogLoops log must be a function')
    }
    validateSeamOptions('checkCatalogLoops', {
        backend,
        width,
        height,
        frames,
        warmupLoops,
        warmupSteps,
        maxPixelsAbove2,
        includeExactOptions: true,
    })
    if (!isDirectory(repoRoot)) {
        throw new Error(`checkCatalogLoops requires an existing repoRoot directory: ${repoRoot}`)
    }
    const waves = readW25Waves(repoRoot)
    let targetIds = ids
    if (!targetIds) {
        const catalog = await readPortableCatalog({ effectsRoot: path.join(repoRoot, 'shaders/effects') })
        const exactIds = catalog
            .filter((entry) => effectiveLoopLevel(entry.definition) === 'exact')
            .map((entry) => entry.effectId)
        const loopingIds = readLoopingScopeIds(waves) ?? []
        targetIds = [...new Set([...loopingIds, ...exactIds])].sort()
    }
    const [{ launchShaderTestBrowser }, harness] = await Promise.all([
        import('./shader-test-browser.mjs'),
        import('../../vendor/shade-mcp/harness/index.js'),
    ])
    process.env.SHADE_PROJECT_ROOT ??= repoRoot
    if (!process.env.SHADE_EFFECTS_DIR) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
    const baseUrl = await harness.acquireServer(0, repoRoot, process.env.SHADE_EFFECTS_DIR)
    let browser
    const results = []
    const failingIds = []

    try {
        browser = await launchShaderTestBrowser()
        const shared = { browser, baseUrl }
        for (const id of targetIds) {
            try {
                const res = await checkEffectLoop(repoRoot, id, {
                    backend,
                    width,
                    height,
                    frames,
                    warmupLoops,
                    warmupSteps,
                    maxPixelsAbove2,
                    shared,
                })
                results.push(res)
                if (!res.passed) {
                    failingIds.push(id)
                    const summary = res.backends.flatMap(b => [b, ...b.controls]).map(b => {
                        const { kind, wrap, isolated, pairs } = b.motion
                        const steps = probe => [probe.maxInterior, probe.adjacent.meanAbsoluteDifference,
                            probe.incoming.meanAbsoluteDifference, probe.outgoing.meanAbsoluteDifference]
                            .map(value => value.toFixed(5)).join(',')
                        return `${b.backend}/${b.name ?? 'main'}:px>2=${b.pixelsAbove2},max=${b.maxDifference},motion=${kind},wrap=${wrap.passed},steps=[${steps(wrap)}]`
                            + (isolated ? `,isolated=${isolated.passed},steps=[${steps(isolated)}]` : '') + ` ${JSON.stringify(pairs)}`
                    }).join(' ')
                    log(`FAIL ${id} [${res.level}] ${summary} ${JSON.stringify(res.playbackFindings)}`)
                } else {
                    log(`ok ${id} [${res.level}] ${res.backends.map(b => `${b.backend}:${b.motion.kind}`).join(' ')}`)
                }
            } catch (error) {
                const message = extractErrorMessage(error)
                results.push({ effectId: id, passed: false, error: message, backends: [] })
                failingIds.push(id)
                log(`FAIL ${id} [error] ${message}`)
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
    return {
        checked: targetIds.length,
        failingIds,
        results,
    }
}

export { SETTLE_RENDERS }
