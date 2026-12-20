#!/usr/bin/env node
/**
 * Shader Effect Test Harness
 *
 * ╔══════════════════════════════════════════════════════════════════════════════╗
 * ║  CRITICAL: DO NOT WEAKEN THESE TESTS                                         ║
 * ║                                                                              ║
 * ║  It is STRICTLY PROHIBITED to:                                               ║
 * ║    - Return 'ok' or count as 'passed' when ANY problem exists                ║
 * ║    - Change ❌ to ⚠ (warnings are for informational messages ONLY)           ║
 * ║    - Skip failure checks to make numbers look better                         ║
 * ║    - Add exceptions that mask real problems                                  ║
 * ║    - Disable or hobble tests                                                 ║
 * ║                                                                              ║
 * ║  A test PASSES if and ONLY if it is PRISTINE - zero issues of any kind.      ║
 * ║  Monochrome output, console errors, naming issues, unused files - ALL FAIL.  ║
 * ║                                                                              ║
 * ║  If a shader doesn't work, FIX THE SHADER, not the test.                     ║
 * ║  Always fix forward. Never mask problems.                                    ║
 * ╚══════════════════════════════════════════════════════════════════════════════╝
 *
 * Usage:
 *   node test-harness.js [flags]
 *
 * Required flags:
 *   --backend <backend>       "webgl2" or "webgpu" (REQUIRED)
 *
 * Alternative backend flags:
 *   --webgl2, --glsl          Use WebGL2/GLSL backend
 *   --webgpu, --wgsl          Use WebGPU/WGSL backend
 *
 * Effect selection:
 *   --effects <patterns>      CSV of effect IDs or glob patterns (default: "synth/noise")
 *
 * Test selection:
 *   --all                     Run ALL optional tests
 *   --benchmark               Run FPS test (~500ms per effect)
 *   --uniforms                Test that uniform controls affect output
 *                             (also reports measured luma/channel deltas per uniform)
 *   --structure               Test for unused files, naming conventions, leaked uniforms
 *   --structure-only          Run ONLY structure tests (no browser, filesystem-based)
 *   --describe                Print the COMPLETE parsed definition schema per effect
 *                             (no browser; includes an audit of what the Shade MCP
 *                             definition projection leaves out)
 *   --alg-equiv               Test GLSL/WGSL algorithmic equivalence (requires --with-ai)
 *   --branching               Analyze shaders for unnecessary branching (requires --with-ai)
 *   --passthrough             Test that filter effects do NOT pass through input unchanged
 *   --pixel-parity            Test GLSL/WGSL pixel-for-pixel output parity at frame 0
 *   --low-variety             OPT-IN: fail effects whose output is low variety and not exempt
 *   --with-ai                 Enable AI-based tests (alg-equiv, branching, vision)
 *   --no-vision               Skip AI vision validation (even with --with-ai)
 *
 * Other flags:
 *   --verbose                 Show additional diagnostic info
 *
 * Examples:
 *   node test-harness.js --effects synth/noise --backend webgl2
 *   node test-harness.js --effects "synth/*" --webgl2 --benchmark
 *   node test-harness.js --effects "filter/*" --webgpu --all
 *   node test-harness.js --effects "synth/noise,nm/worms" --glsl --uniforms
 *   node test-harness.js --structure-only --effects "classicNoisedeck/*" --webgl2
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const PROJECT_ROOT = path.resolve(__dirname, '../..')

// Configure shade-mcp to find effects (must be set before importing shade-mcp)
process.env.SHADE_EFFECTS_DIR = path.join(PROJECT_ROOT, 'shaders', 'effects')
process.env.SHADE_PROJECT_ROOT = PROJECT_ROOT

import {
    BrowserSession,
    compileEffect, renderEffectFrame as shadeRenderEffectFrame,
    testNoPassthrough, testPixelParity, testUniformResponsiveness,
    checkEffectStructure,
    globalsFromPrefix,
    matchEffects,
} from '../../vendor/shade-mcp/harness/index.js'
import {
    computeTemporalDiff,
    isLowVariety,
    isNoAnimation,
} from './frame-metrics.js'
import { auditDefinitionLoss } from './definition-schema.js'
import { readCatalogMetadata } from '../../scripts/lib/portable-catalog.mjs'
// AI-dependent imports are loaded dynamically to avoid requiring @anthropic-ai/sdk at module level
let getAIProvider, checkAlgEquiv, analyzeBranching
async function loadAIDeps() {
    if (!getAIProvider) {
        const ai = await import('../../vendor/shade-mcp/ai/provider.js')
        const analysis = await import('../../vendor/shade-mcp/analysis/index.js')
        getAIProvider = ai.getAIProvider
        checkAlgEquiv = analysis.checkAlgEquiv
        analyzeBranching = analysis.analyzeBranching
    }
}

// Noisemaker's viewer globals: the __noisemaker-prefixed names Shade MCP
// derives (the same SHADE_GLOBALS_PREFIX the repository's .mcp.json sets).
const NOISEMAKER_GLOBALS = globalsFromPrefix('__noisemaker')

function gracePeriod(ms = 125) {
    return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Render one frame through the Shade MCP verb (which binds the result to the
 * requested effect and backend, reads the presented render surface on both
 * backends, and computes the shared ImageMetrics), then add this harness's
 * temporal metrics.
 */
async function renderEffectFrame(session, effectId, options = {}) {
    const result = await shadeRenderEffectFrame(session, effectId, options)
    return augmentFrameMetrics(session, result)
}

/**
 * Extend a captured frame result with the temporal no-animation and
 * low-variety metrics. The temporal metric is an external
 * two-frame comparison: the probe re-renders the effect at two distinct
 * normalized times (0 and 0.5, so loop-phase alignment cannot alias an
 * animated effect into a false "no-animation") and diffs the sampled
 * pixels with the same grounded boundary the filter modification check
 * uses. The low-variety metric classifies the already-sampled unique
 * color count. Metrics are additive; no existing field or threshold is
 * changed.
 */
export async function augmentFrameMetrics(session, result) {
    if (!result || result.status !== 'ok' || !result.metrics) return result

    const markProbeFailure = (error) => {
        result.metrics.temporal_diff = null
        result.metrics.is_no_animation = null
        result.metrics.is_low_variety = null
        result.metrics.temporal_probe_error = error
    }

    try {
        const probe = await session.page.evaluate(async ({ globals }) => {
            const renderer = window[globals.canvasRenderer]
            const pipeline = window[globals.renderingPipeline]
            const backend = pipeline?.backend
            if (!renderer || !pipeline || !backend) {
                return { status: 'error', error: 'No renderer' }
            }

            const samplePixels = (data, pixelCount) => {
                const stride = Math.max(1, Math.floor(pixelCount / 1000))
                const out = []
                for (let i = 0; i < pixelCount; i += stride) {
                    const idx = i * 4
                    out.push(data[idx], data[idx + 1], data[idx + 2])
                }
                return out
            }

            const readSamples = async () => {
                const gl = backend.gl
                if (gl) {
                    const canvas = renderer.canvas
                    const width = canvas.width
                    const height = canvas.height
                    const pixels = new Uint8Array(width * height * 4)
                    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
                    return samplePixels(pixels, width * height)
                }
                const candidates = []
                const surface = pipeline.graph?.renderSurface
                const frameReadId = surface ? pipeline.frameReadTextures?.get(surface) : null
                if (frameReadId) candidates.push(frameReadId)
                if (surface) {
                    candidates.push(`global_${surface}_read`)
                    candidates.push(`global_${surface}_write`)
                }
                try {
                    const nodeIds = []
                    for (const key of backend.textures.keys()) {
                        if (/node_\d+_out/.test(key)) nodeIds.push(key)
                    }
                    nodeIds.sort((a, b) => parseInt(a.match(/node_(\d+)/)[1], 10) - parseInt(b.match(/node_(\d+)/)[1], 10))
                    if (nodeIds.length) candidates.push(nodeIds[nodeIds.length - 1])
                } catch {
                    // Some backends do not expose a texture map in harness mode.
                }
                for (const textureId of [...new Set(candidates)]) {
                    try {
                        const pixels = await backend.readPixels(textureId)
                        if (pixels?.width && pixels?.height && pixels?.data) {
                            return samplePixels(pixels.data, pixels.width * pixels.height)
                        }
                    } catch {
                        // Try the next candidate texture.
                    }
                }
                return null
            }

            await renderer.render(0)
            const samplesA = await readSamples()
            if (!samplesA) return { status: 'error', error: 'Failed to read pixels (frame A)' }
            await renderer.render(0.5)
            const samplesB = await readSamples()
            if (!samplesB) return { status: 'error', error: 'Failed to read pixels (frame B)' }
            return { status: 'ok', samplesA, samplesB }
        }, { globals: session.globals })

        if (probe?.status !== 'ok') {
            markProbeFailure(probe?.error || 'temporal probe failed')
            return result
        }

        const temporalDiff = computeTemporalDiff(probe.samplesA, probe.samplesB)
        result.metrics.temporal_diff = temporalDiff
        result.metrics.is_no_animation = isNoAnimation(temporalDiff)
        result.metrics.is_low_variety = isLowVariety(result.metrics.unique_sampled_colors)
    } catch (err) {
        let errDetail = err
        if (err && typeof err === 'object') {
            try {
                if (err.message !== undefined && err.message !== null) errDetail = err.message
            } catch {
                // Fall back to formatting the error object safely.
            }
        }
        markProbeFailure(formatVal(errDetail))
    }
    return result
}

// =========================================================================
// EXEMPTION SETS - STRICT: No more exemptions are permitted
// =========================================================================

/**
 * Effects exempt from monochrome output check.
 * These effects are DESIGNED to output a single color by their nature.
 */
const MONOCHROME_EXEMPT_EFFECTS = new Set([
    'filter/a',       // Extracts alpha channel as grayscale - input noise has alpha=1.0
    'filter/shape',       // Outputs a shape on solid background - "solid" tag is valid
    'filter/solid',       // Outputs a solid fill color by design
    'synth/solid',        // Outputs a solid fill color by design
])

/**
 * Effects exempt from "essentially blank" output check.
 */
const BLANK_EXEMPT_EFFECTS = new Set([
    'synth/solid',        // Outputs a solid fill color by design
])

/**
 * Effects exempt from transparent output check.
 */
const TRANSPARENT_EXEMPT_EFFECTS = new Set([
    // Media input effects now load a default test image, so they produce visible output
])

/**
 * Effects exempt from the OPT-IN low-variety gate (--low-variety).
 * The metric itself is returned universally; the gate is never enabled by
 * default. These effects are designed to output few colors.
 */
const LOW_VARIETY_EXEMPT_EFFECTS = new Set([
    'filter/shape',       // Outputs a shape on solid background
    'filter/solid',       // Outputs a solid fill color by design
    'synth/solid',        // Outputs a solid fill color by design
])

/**
 * Effects exempt from passthrough check.
 */
const PASSTHROUGH_EXEMPT_EFFECTS = new Set([
    'filter/fxaa',        // FXAA anti-aliasing only modifies edge pixels - subtle effect on smooth noise input
    'filter/pixelate',    // Pixelate groups colors into blocks - preserves average but changes structure
])

// =========================================================================
// CLI ARGUMENT PARSING
// =========================================================================

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unprintable]'
        }
    }
}

function ownOptionalArray(obj, key, ownerName) {
    const val = ownProp(obj, key)
    if (val === undefined || val === null) return null
    if (!Array.isArray(val)) {
        throw new TypeError(`${ownerName}.${key} must be an array`)
    }
    for (let i = 0; i < val.length; i++) {
        if (!Object.hasOwn(val, i)) {
            throw new TypeError(`${ownerName}.${key} must not contain sparse holes`)
        }
    }
    return val
}

export function parseArgs(args = process.argv.slice(2)) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseArgs requires an argument array')
    }
    const parsed = {
        effects: [],
        backend: null,
        runAll: false,
        runBenchmark: false,
        runUniforms: false,
        runStructure: false,
        runDescribe: false,
        runStructureOnly: false,
        runAlgEquiv: false,
        runBranching: false,
        runPassthrough: false,
        runPixelParity: false,
        runLowVariety: false,
        withAi: false,
        skipVision: false,
        useBundles: false,
        verbose: false
    }

    const setBackend = (nextBackend) => {
        if (parsed.backend && parsed.backend !== nextBackend) {
            throw new Error(`Conflicting backend flags: ${parsed.backend} vs ${nextBackend}`)
        }
        parsed.backend = nextBackend
    }

    let sawEffectsFlag = false

    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i)) {
            throw new TypeError('CLI arguments must be strings without NUL bytes')
        }
        const arg = args[i]
        if (typeof arg !== 'string' || arg.includes('\0')) {
            throw new TypeError('CLI arguments must be strings without NUL bytes')
        }

        if (arg === '--effects') {
            if (sawEffectsFlag) {
                throw new Error('Duplicate flag: --effects')
            }
            sawEffectsFlag = true
            const nextIdx = ++i
            const raw = nextIdx < args.length && Object.hasOwn(args, nextIdx) ? args[nextIdx] : undefined
            if (typeof raw !== 'string' || !raw.trim() || raw.startsWith('-')) {
                throw new Error('--effects requires a value')
            }
            if (raw.includes('\0')) {
                throw new Error('--effects patterns must be without NUL bytes')
            }
            const items = raw.split(',').map(e => e.trim())
            if (items.some(e => !e || e.startsWith('-'))) {
                throw new Error('--effects contains empty or invalid pattern entry')
            }
            parsed.effects.push(...items)
        } else if (arg === '--backend') {
            const nextIdx = ++i
            const raw = nextIdx < args.length && Object.hasOwn(args, nextIdx) ? args[nextIdx] : undefined
            if (typeof raw !== 'string' || !raw.trim() || raw.startsWith('-')) {
                throw new Error('--backend requires a value')
            }
            if (raw.includes('\0')) {
                throw new Error('--backend value must be without NUL bytes')
            }
            if (raw !== 'webgl2' && raw !== 'webgpu') {
                throw new Error(`Invalid --backend value "${raw}": expected webgl2 or webgpu`)
            }
            setBackend(raw)
        } else if (arg === '--webgl2' || arg === '--glsl') {
            setBackend('webgl2')
        } else if (arg === '--webgpu' || arg === '--wgsl') {
            setBackend('webgpu')
        } else if (arg === '--all') {
            parsed.runAll = true
        } else if (arg === '--benchmark') {
            parsed.runBenchmark = true
        } else if (arg === '--uniforms') {
            parsed.runUniforms = true
        } else if (arg === '--describe') {
            parsed.runDescribe = true
        } else if (arg === '--structure') {
            parsed.runStructure = true
        } else if (arg === '--structure-only') {
            parsed.runStructureOnly = true
            parsed.runStructure = true
        } else if (arg === '--alg-equiv') {
            parsed.runAlgEquiv = true
        } else if (arg === '--branching') {
            parsed.runBranching = true
        } else if (arg === '--passthrough') {
            parsed.runPassthrough = true
        } else if (arg === '--pixel-parity') {
            parsed.runPixelParity = true
        } else if (arg === '--low-variety') {
            parsed.runLowVariety = true
        } else if (arg === '--with-ai') {
            parsed.withAi = true
        } else if (arg === '--no-vision') {
            parsed.skipVision = true
        } else if (arg === '--bundles') {
            parsed.useBundles = true
        } else if (arg === '--verbose') {
            parsed.verbose = true
        } else if (arg.startsWith('-')) {
            throw new Error(`Unknown flag: ${arg}`)
        } else {
            if (!arg.trim()) {
                throw new Error('Effect pattern must not be empty')
            }
            // Legacy support: positional argument is a pattern
            parsed.effects.push(arg)
        }
    }

    // Apply --all
    if (parsed.runAll) {
        parsed.runBenchmark = true
        parsed.runUniforms = true
        parsed.runStructure = true
        parsed.runAlgEquiv = true
        parsed.runBranching = true
        parsed.runPassthrough = true
        parsed.runPixelParity = true
    }

    // Default effects
    if (parsed.effects.length === 0) {
        // In structure-only or describe mode, default to all effects
        if (parsed.runStructureOnly || parsed.runDescribe) {
            parsed.effects = ['*/*']
        } else {
            parsed.effects = ['synth/noise']
        }
    }

    return parsed
}

// =========================================================================
// STRUCTURE-ONLY MODE (no browser)
// =========================================================================

/**
 * Discover all effects from the filesystem.
 * Returns array of effect IDs like "synth/noise", "filter/pixelSort", etc.
 */
const EXTERNAL_INPUT_TAGS = new Set(['audio', 'midi', 'video', 'image'])

async function discoverEffectsFromDisk() {
    const effectsDir = path.join(PROJECT_ROOT, 'shaders', 'effects')
    const effects = []

    // List namespace directories
    const namespaces = fs.readdirSync(effectsDir, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith('.'))
        .map(d => d.name)

    for (const namespace of namespaces) {
        const namespaceDir = path.join(effectsDir, namespace)
        const effectNames = fs.readdirSync(namespaceDir, { withFileTypes: true })
            .filter(d => d.isDirectory() && !d.name.startsWith('.'))
            .map(d => d.name)

        for (const effectName of effectNames) {
            // Verify it has a definition.js
            const defPath = path.join(namespaceDir, effectName, 'definition.js')
            if (fs.existsSync(defPath)) {
                // Skip deprecated effects and effects requiring external
                // input, from the effect's metadata in either form.
                const definition = await readCatalogMetadata(path.dirname(defPath))
                if (definition?.deprecatedBy) continue
                const tags = (definition?.tags ?? []).map(tag => String(tag).toLowerCase())
                if (tags.some(tag => EXTERNAL_INPUT_TAGS.has(tag))) continue
                effects.push(`${namespace}/${effectName}`)
            }
        }
    }

    return effects.sort()
}

/**
 * Run structure-only tests without launching a browser.
 * Uses filesystem to discover effects and runs on-disk checks.
 */
export function classifyStructureResult(structureResult) {
    if (!isPlainObject(structureResult)) {
        throw new TypeError('classifyStructureResult requires a structureResult object')
    }
    const issues = []
    if (ownProp(structureResult, 'missingDescription')) {
        issues.push('missing description')
    }
    const namingIssues = ownOptionalArray(structureResult, 'namingIssues', 'structureResult')
    if (namingIssues && namingIssues.length > 0) {
        issues.push(`${namingIssues.length} naming issue(s)`)
    }
    const unusedFiles = ownOptionalArray(structureResult, 'unusedFiles', 'structureResult')
    if (unusedFiles && unusedFiles.length > 0) {
        issues.push(`${unusedFiles.length} unused file(s)`)
    }
    const leakedInternalUniforms = ownOptionalArray(structureResult, 'leakedInternalUniforms', 'structureResult')
    if (leakedInternalUniforms && leakedInternalUniforms.length > 0) {
        issues.push(`${leakedInternalUniforms.length} leaked uniform(s)`)
    }
    const structuralParityIssues = ownOptionalArray(structureResult, 'structuralParityIssues', 'structureResult')
    if (structuralParityIssues && structuralParityIssues.length > 0) {
        issues.push(`${structuralParityIssues.length} parity issue(s)`)
    }
    const nameCollisions = ownOptionalArray(structureResult, 'nameCollisions', 'structureResult')
    if (nameCollisions && nameCollisions.length > 0) {
        issues.push(`${nameCollisions.length} name collision(s)`)
    }
    return issues
}

export function evaluateBenchmarkFps(fps, minFps = 30) {
    if (typeof minFps !== 'number' || !Number.isFinite(minFps) || minFps <= 0) {
        throw new RangeError('evaluateBenchmarkFps requires a positive finite minFps')
    }
    const failed = typeof fps !== 'number' || !Number.isFinite(fps) || fps < minFps
    return { failed, fps }
}

export function classifyEffectResult(r, options = {}) {
    if (!isPlainObject(r)) {
        throw new TypeError('classifyEffectResult requires a result object')
    }
    if (options !== undefined && !isPlainObject(options)) {
        throw new TypeError('classifyEffectResult options must be an object')
    }
    const runStructure = Boolean(ownProp(options, 'runStructure'))
    const reasons = []
    const compile = ownProp(r, 'compile')
    const render = ownProp(r, 'render')
    if (compile !== 'ok') reasons.push(`compile: ${formatVal(compile)}`)
    if (render !== 'ok') reasons.push(`render: ${formatVal(render)}`)
    if (ownProp(r, 'isMonochrome')) reasons.push('monochrome output')
    if (ownProp(r, 'isEssentiallyBlank')) reasons.push('blank output')
    if (ownProp(r, 'isAllTransparent')) reasons.push('transparent output')
    if (ownProp(r, 'isLowVarietyFailed')) reasons.push('low-variety output')
    const consoleErrors = ownOptionalArray(r, 'consoleErrors', 'result')
    if (consoleErrors && consoleErrors.length > 0) reasons.push(`${consoleErrors.length} console error(s)`)
    if (ownProp(r, 'uniformsFailed')) reasons.push('uniforms unresponsive')
    if (ownProp(r, 'passthroughFailed')) reasons.push('passthrough (no-op)')
    if (ownProp(r, 'pixelParityFailed')) reasons.push('GLSL/WGSL pixel mismatch')
    if (ownProp(r, 'benchmarkFailed')) reasons.push('below target FPS')
    if (ownProp(r, 'visionFailed')) reasons.push('vision check failed')
    if (ownProp(r, 'algEquivDivergent')) reasons.push('GLSL/WGSL divergent')
    if (runStructure) {
        const structure = ownProp(r, 'structure')
        if (!isPlainObject(structure)) {
            reasons.push('missing structure result')
        } else {
            reasons.push(...classifyStructureResult(structure))
        }
    }
    return { passed: reasons.length === 0, reasons }
}

async function runStructureOnlyMode(args) {
    console.log(`\n[STRUCTURE-ONLY MODE] No browser will be launched.`)
    console.log(`Backend: ${args.backend}\n`)

    // Discover effects from filesystem
    const allEffects = await discoverEffectsFromDisk()
    console.log(`Found ${allEffects.length} effects on disk.`)

    // Match patterns
    const matchedEffectsSet = new Set()
    for (const pattern of args.effects) {
        const matches = matchEffects(allEffects, pattern)
        if (matches.length === 0) {
            console.log(`No effects matched pattern: ${pattern}`)
        }
        for (const m of matches) {
            matchedEffectsSet.add(m)
        }
    }

    const matchedEffects = Array.from(matchedEffectsSet).sort()

    if (matchedEffects.length === 0) {
        console.log('No effects matched. Exiting.')
        process.exit(1)
    }

    console.log(`Testing ${matchedEffects.length} effect(s):\n`)

    const results = []
    const startTime = Date.now()
    let passedCount = 0
    let failedCount = 0

    // Main loop: Test each effect
    for (const effectId of matchedEffects) {
        const t0 = Date.now()
        const structureResult = await checkEffectStructure(effectId)
        const elapsed = Date.now() - t0

        // Determine pass/fail
        const issues = classifyStructureResult(structureResult)

        const passed = issues.length === 0
        if (passed) {
            passedCount++
            console.log(`✓ ${effectId} [${elapsed}ms]`)
        } else {
            failedCount++
            console.log(`❌ ${effectId}: ${issues.join(', ')} [${elapsed}ms]`)

            // Print details in verbose mode or if naming/collision issues
            if (args.verbose || structureResult.namingIssues?.length > 0) {
                for (const issue of (structureResult.namingIssues || [])) {
                    if (issue.expected) {
                        console.log(`   ${issue.type}: "${issue.name}" → "${issue.expected}"`)
                    } else {
                        console.log(`   ${issue.type}: "${issue.name}" - ${issue.reason}`)
                    }
                }
            }
            for (const collision of (structureResult.nameCollisions || [])) {
                console.log(`   ${collision.message}`)
            }
        }

        results.push({ effectId, structure: structureResult, passed })
    }

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)

    // Summary
    console.log(`\n=== Summary ===`)
    if (failedCount > 0) {
        console.log(`\n❌ FAILED: ${failedCount}/${results.length} effects`)
    } else {
        console.log(`\n✅ ALL ${results.length} EFFECTS PASSED`)
    }
    console.log(`${passedCount}/${results.length} passed in ${elapsed}s`)

    if (failedCount > 0) {
        process.exit(1)
    }
    process.exit(0)
}

// =========================================================================
// INDIVIDUAL EFFECT TEST
// =========================================================================

async function testEffect(session, effectId, options) {
    const results = {
        effectId,
        compile: null,
        render: null,
        isMonochrome: false,
        uniforms: null,
        uniformsFailed: false,
        structure: null,
        algEquiv: null,
        algEquivDivergent: false,
        branching: null,
        branchingWarning: false,
        passthrough: null,
        passthroughFailed: false,
        pixelParity: null,
        pixelParityFailed: false,
        benchmark: null,
        benchmarkFailed: false,
        vision: null,
        visionFailed: false,
        consoleErrors: []
    }
    const timings = []
    const backend = options.backend
    let t0 = Date.now()

    // Clear console messages
    session.clearConsoleMessages()

    // Structure test (runs before compilation, uses filesystem)
    if (options.runStructure) {
        t0 = Date.now()
        const structureResult = await checkEffectStructure(effectId)
        timings.push(`structure:${Date.now() - t0}ms`)
        results.structure = structureResult

        // Check for missing description
        if (structureResult.missingDescription) {
            console.log(`  ❌ missing description field in definition.js`)
        } else {
            console.log(`  ✓ has description`)
        }

        // Report naming convention issues
        if (structureResult.namingIssues?.length > 0) {
            console.log(`  ❌ naming issues (${structureResult.namingIssues.length}):`)
            for (const issue of structureResult.namingIssues) {
                if (issue.expected) {
                    console.log(`     ${issue.type}: "${issue.name}" → expected "${issue.expected}"`)
                } else {
                    console.log(`     ${issue.type}: "${issue.name}" - ${issue.reason}`)
                }
            }
        } else {
            console.log(`  ✓ naming conventions (camelCase)`)
        }

        // Report unused files
        if (structureResult.unusedFiles?.length > 0) {
            console.log(`  ❌ unused files: ${structureResult.unusedFiles.join(', ')}`)
        } else if (structureResult.unusedFiles) {
            console.log(`  ✓ no unused shader files`)
        }

        // Report leaked internal uniforms
        if (structureResult.leakedInternalUniforms?.length > 0) {
            console.log(`  ❌ leaked internal uniforms: ${structureResult.leakedInternalUniforms.join(', ')}`)
        } else {
            console.log(`  ✓ no leaked internal uniforms`)
        }

        // Report structural parity issues
        if (structureResult.structuralParityIssues?.length > 0) {
            console.log(`  ❌ structural parity issues (${structureResult.structuralParityIssues.length}):`)
            for (const issue of structureResult.structuralParityIssues) {
                console.log(`     ${issue.message}`)
            }
        } else {
            console.log(`  ✓ GLSL ↔ WGSL structural parity`)
        }

        // Report GLSL name collisions
        if (structureResult.nameCollisions?.length > 0) {
            console.log(`  ❌ GLSL name collisions (${structureResult.nameCollisions.length}):`)
            for (const collision of structureResult.nameCollisions) {
                console.log(`     ${collision.message}`)
            }
        } else {
            console.log(`  ✓ no GLSL name collisions`)
        }

        t0 = Date.now()
    }

    // Algorithmic equivalence test (uses filesystem + AI)
    if (options.runAlgEquiv) {
        if (options.withAi) await loadAIDeps()
        if (!options.withAi) {
            console.log(`  ⊘ alg-equiv: skipped (--with-ai not specified)`)
        } else if (!getAIProvider({ projectRoot: PROJECT_ROOT })) {
            console.log(`  ⊘ alg-equiv: skipped (no AI API key)`)
        } else {
            t0 = Date.now()
            const algEquivResult = await checkAlgEquiv(effectId)
            timings.push(`alg-equiv:${Date.now() - t0}ms`)
            results.algEquiv = algEquivResult

            if (algEquivResult.status === 'divergent') {
                results.algEquivDivergent = true
                console.log(`  ❌ ALG-EQUIV DIVERGENT`)
                for (const pair of algEquivResult.pairs.filter(p => p.parity === 'divergent')) {
                    console.log(`    ${pair.program}: ${pair.notes}`)
                    if (pair.concerns?.length > 0) {
                        for (const concern of pair.concerns) {
                            console.log(`      - ${concern}`)
                        }
                    }
                }
            } else if (algEquivResult.status === 'error') {
                results.algEquivDivergent = true
                console.log(`  ❌ alg-equiv: ${algEquivResult.summary}`)
            } else if (algEquivResult.status === 'ok' && algEquivResult.pairs.length > 0) {
                console.log(`  ✓ alg-equiv: ${algEquivResult.pairs.length} pairs equivalent`)
            } else {
                results.algEquivDivergent = true
                console.log(`  ❌ alg-equiv: ${algEquivResult.summary || 'Unknown error'}`)
            }

            t0 = Date.now()
        }
    }

    // Branching analysis (uses filesystem + AI)
    if (options.runBranching) {
        if (options.withAi) await loadAIDeps()
        if (!options.withAi) {
            console.log(`  ⊘ branching: skipped (--with-ai not specified)`)
        } else if (!getAIProvider({ projectRoot: PROJECT_ROOT })) {
            console.log(`  ⊘ branching: skipped (no AI API key)`)
        } else {
            t0 = Date.now()
            const branchingResult = await analyzeBranching(effectId, backend)
            timings.push(`branching:${Date.now() - t0}ms`)
            results.branching = branchingResult

            // Count total opportunities
            let totalOpportunities = 0
            for (const shader of branchingResult.shaders || []) {
                totalOpportunities += (shader.opportunities || []).length
            }

            if (branchingResult.status === 'error') {
                results.branchingWarning = true
                console.log(`  ❌ branching: ${branchingResult.summary}`)
            } else if (branchingResult.status === 'warning' || totalOpportunities > 0) {
                if (branchingResult.status === 'warning') {
                    results.branchingWarning = true
                }
                console.log(`  ${branchingResult.status === 'warning' ? '⚠' : 'ℹ'} branching: ${totalOpportunities} opportunity/ies found`)
                for (const shader of branchingResult.shaders || []) {
                    if (shader.opportunities?.length > 0) {
                        console.log(`    ${shader.file}:`)
                        for (const opp of shader.opportunities) {
                            const sev = opp.severity === 'high' ? '❗' : opp.severity === 'medium' ? '⚠' : 'ℹ'
                            console.log(`      ${sev} ${opp.location}: ${opp.description}`)
                        }
                    }
                    if (shader.notes) {
                        console.log(`    Note: ${shader.notes}`)
                    }
                }
            } else {
                console.log(`  ✓ branching: ${branchingResult.summary}`)
            }

            t0 = Date.now()
        }
    }

    // Clear status text before compile to prevent false matches
    // (e.g. "scanlineError" in previous status matching "error" substring)
    await session.page.evaluate(() => {
        const status = document.getElementById('status')
        if (status) status.textContent = 'loading'
    })

    // Compile
    const compileResult = await compileEffect(session, effectId)

    timings.push(`compile:${Date.now() - t0}ms`)
    t0 = Date.now()

    results.compile = compileResult.status

    if (compileResult.status === 'error') {
        console.log(`  ❌ compile: ${compileResult.message}`)
        return results
    }
    console.log(`  ✓ compile`)

    // Render
    const renderResult = await renderEffectFrame(session, effectId, { warmupFrames: 10 })
    timings.push(`render:${Date.now() - t0}ms`)
    t0 = Date.now()
    results.render = renderResult.status

    const isMonochromeExempt = MONOCHROME_EXEMPT_EFFECTS.has(effectId)
    const isTransparentExempt = TRANSPARENT_EXEMPT_EFFECTS.has(effectId)
    const isBlankExempt = BLANK_EXEMPT_EFFECTS.has(effectId)

    results.isMonochrome = (renderResult.metrics?.is_monochrome || false) && !isMonochromeExempt && !isTransparentExempt
    results.isMonochromeExempt = isMonochromeExempt && (renderResult.metrics?.is_monochrome || false)
    results.isEssentiallyBlank = (renderResult.metrics?.is_essentially_blank || false) && !isTransparentExempt && !isBlankExempt
    results.isBlankExempt = isBlankExempt && (renderResult.metrics?.is_essentially_blank || false)
    results.isAllTransparent = (renderResult.metrics?.is_all_transparent || false) && !isTransparentExempt
    results.isTransparentExempt = isTransparentExempt && (renderResult.metrics?.is_all_transparent || false)
    results.temporalDiff = renderResult.metrics?.temporal_diff ?? null
    results.isNoAnimation = renderResult.metrics?.is_no_animation ?? null
    results.isLowVariety = renderResult.metrics?.is_low_variety ?? null

    if (renderResult.warning) {
        console.log(`  ⚠ render: ${renderResult.warning} (returned frame dimensions are authoritative)`)
    }

    // OPT-IN low-variety gate (--low-variety). Never applied by default;
    // rejections of previously accepted effects only happen behind this flag.
    results.isLowVarietyFailed = false
    if (options.runLowVariety && renderResult.status === 'ok') {
        const isLowVarietyExempt = LOW_VARIETY_EXEMPT_EFFECTS.has(effectId)
        if (results.isLowVariety && !isLowVarietyExempt) {
            results.isLowVarietyFailed = true
        }
    }

    if (renderResult.status === 'error') {
        console.log(`  ❌ render: ${renderResult.error}`)
        const consoleErrors = session.getConsoleMessages()
        if (consoleErrors.length > 0) {
            console.log(`  Console errors:`)
            for (const msg of consoleErrors.slice(0, 10)) {
                console.log(`    ${msg.type}: ${msg.text.slice(0, 500)}`)
            }
        }
    } else if (renderResult.metrics?.is_all_transparent && !isTransparentExempt) {
        console.log(`  ❌ render: FULLY TRANSPARENT (alpha=0 everywhere, mean_alpha=${renderResult.metrics.mean_alpha?.toFixed(4)})`)
    } else if (isTransparentExempt && renderResult.metrics?.is_all_transparent) {
        console.log(`  ⊘ render: transparent (exempt - expected for ${effectId})`)
    } else if (isBlankExempt && renderResult.metrics?.is_essentially_blank) {
        console.log(`  ⊘ render: essentially blank (exempt - edge detection on smooth noise)`)
    } else if (renderResult.metrics?.is_essentially_blank) {
        const m = renderResult.metrics
        console.log(`  ❌ render: ESSENTIALLY BLANK (mean_rgb=[${m.mean_rgb.map(v => v.toFixed(4)).join(', ')}], ${m.unique_sampled_colors} colors)`)
    } else if (renderResult.metrics?.is_monochrome && !isMonochromeExempt) {
        console.log(`  ❌ render: monochrome output (${renderResult.metrics.unique_sampled_colors} colors)`)
    } else if (results.isMonochromeExempt) {
        console.log(`  ⊘ render: monochrome (exempt - expected for ${effectId})`)
    } else {
        const animationNote = results.isNoAnimation === null
            ? 'animation: probe failed'
            : (results.isNoAnimation ? 'static' : 'animating')
        console.log(`  ✓ render (${renderResult.metrics?.unique_sampled_colors} colors, temporal_diff=${results.temporalDiff?.toFixed(6)}, ${animationNote})`)
    }

    if (results.isLowVarietyFailed) {
        console.log(`  ❌ render: LOW VARIETY (${renderResult.metrics.unique_sampled_colors} unique colors, not exempt)`)
    } else if (options.runLowVariety && renderResult.status === 'ok' && results.isLowVariety) {
        console.log(`  ⊘ render: low variety (exempt - expected for ${effectId})`)
    }

    if (renderResult.status === 'ok') {
        console.log(`  ℹ metrics: temporal_diff=${results.temporalDiff === null ? 'null' : results.temporalDiff.toFixed(6)}, is_no_animation=${results.isNoAnimation}, is_low_variety=${results.isLowVariety}`)
    }

    // Uniform responsiveness test
    if (options.runUniforms) {
        t0 = Date.now()
        const uniformResult = await testUniformResponsiveness(session, effectId)
        timings.push(`uniforms:${Date.now() - t0}ms`)
        results.uniforms = uniformResult.status
        const tested = uniformResult.tested_uniforms || []

        if (uniformResult.status === 'skipped') {
            console.log(`  ⊘ uniforms: ${uniformResult.details}`)
        } else if (uniformResult.status === 'ok') {
            console.log(`  ✓ uniforms: ${tested.join(', ')}`)
        } else {
            results.uniformsFailed = true
            console.log(`  ❌ uniforms: ${uniformResult.details ?? uniformResult.error} [${tested.join(', ')}]`)
        }

        // Measured deltas against the verb's threshold, from its own result.
        const measured = (uniformResult.uniforms || []).filter((u) => typeof u.luma_diff === 'number')
        if (measured.length > 0) {
            console.log(
                `  ℹ uniform deltas (threshold ${uniformResult.threshold}): ` +
                measured
                    .map((u) => `${u.name} luma=${u.luma_diff.toFixed(6)} channel=${u.max_channel_diff.toFixed(6)} ${u.responds ? 'responds' : 'flat'}`)
                    .join(', '),
            )
        }
    }

    // Passthrough test
    if (options.runPassthrough) {
        t0 = Date.now()
        const isPassthroughExempt = PASSTHROUGH_EXEMPT_EFFECTS.has(effectId)

        if (isPassthroughExempt) {
            results.passthrough = 'skipped'
            console.log(`  ⊘ passthrough: exempt (effect preserves average colors by design)`)
        } else {
            const passthroughResult = await testNoPassthrough(session, effectId)
            timings.push(`passthrough:${Date.now() - t0}ms`)
            results.passthrough = passthroughResult.status

            if (passthroughResult.status === 'skipped') {
                console.log(`  ⊘ passthrough: ${passthroughResult.details}`)
            } else if (passthroughResult.status === 'ok') {
                console.log(`  ✓ passthrough: ${passthroughResult.details}`)
            } else if (passthroughResult.status === 'passthrough') {
                results.passthroughFailed = true
                console.log(`  ❌ PASSTHROUGH DETECTED: ${passthroughResult.details}`)
            } else {
                results.passthroughFailed = true
                console.log(`  ❌ passthrough: ${passthroughResult.details}`)
            }
        }
    }

    // Pixel parity test (GLSL ↔ WGSL)
    if (options.runPixelParity) {
        t0 = Date.now()
        const pixelParityResult = await testPixelParity(session, effectId, { epsilon: 1 })
        timings.push(`pixel-parity:${Date.now() - t0}ms`)
        results.pixelParity = pixelParityResult.status

        if (pixelParityResult.status === 'skipped') {
            console.log(`  ⊘ pixel-parity: ${pixelParityResult.details}`)
        } else if (pixelParityResult.status === 'ok') {
            console.log(`  ✓ pixel-parity: ${pixelParityResult.details}`)
        } else if (pixelParityResult.status === 'mismatch') {
            results.pixelParityFailed = true
            console.log(`  ❌ PIXEL MISMATCH: ${pixelParityResult.details}`)
        } else {
            results.pixelParityFailed = true
            console.log(`  ❌ pixel-parity: ${pixelParityResult.details}`)
        }
    }

    // Benchmark
    if (options.runBenchmark) {
        t0 = Date.now()
        // Sustained-FPS gate. The vendored benchmarkEffectFPS reports
        // frameCount/totalMs (a MEAN) over a short window with no warmup, so a
        // single one-time compile/GC stall (observed 165-310ms max frames)
        // dominates and reports a rate far below the sustained one -- the SAME
        // effect measured 17.73 fps at 0.5s vs 47.41 fps at 10s, and which
        // effect dips is random run-to-run (a 54-fps-sustained effect read 32).
        // Instead: select the effect, drop warmup frames (startup transient),
        // then time a fixed number of steady-state frames and report FPS from
        // the MEDIAN frame time, which is unaffected by the rare stall outliers.
        // The 30 fps floor is unchanged; effects that genuinely sustain <30 fps
        // still fail. The session's selectEffect() waits for a graph built
        // after this selection and confirms the page shows the effect.
        const selection = await session.selectEffect(effectId)
        if (selection.status !== 'ok') {
            timings.push(`benchmark:${Date.now() - t0}ms`)
            results.benchmarkFailed = true
            console.log(`  ❌ benchmark: ${selection.message}`)
        } else {
            const benchResult = await session.page.evaluate(({ warm, measure }) => new Promise((resolve) => {
                const frames = []
                let last = performance.now(), seen = 0
                function onFrame() {
                    const now = performance.now(); const dt = now - last; last = now; seen++
                    if (seen > warm) frames.push(dt)           // drop startup/compile transient
                    if (frames.length >= measure) {
                        const sorted = frames.slice().sort((a, b) => a - b)
                        const median = sorted[Math.floor(sorted.length / 2)] || 1
                        const mean = frames.reduce((a, b) => a + b, 0) / frames.length
                        let mx = 0; for (const f of frames) if (f > mx) mx = f
                        resolve({
                            fps: Math.round(1e5 / median) / 100,       // median frame time -> robust FPS
                            meanFps: Math.round(1e5 / mean) / 100,
                            maxFrameMs: Math.round(mx * 100) / 100,
                        })
                        return
                    }
                    requestAnimationFrame(onFrame)
                }
                requestAnimationFrame(onFrame)
            }), { warm: 20, measure: 100 })
            timings.push(`benchmark:${Date.now() - t0}ms`)
            results.benchmark = benchResult.fps
            results.benchmarkStats = benchResult
            if (evaluateBenchmarkFps(benchResult.fps, 30).failed) {
                results.benchmarkFailed = true
                console.log(`  ❌ benchmark: ${benchResult.fps} fps sustained (below 30 fps target) [mean ${benchResult.meanFps}, max frame ${benchResult.maxFrameMs}ms]`)
            } else {
                console.log(`  ✓ benchmark: ${benchResult.fps} fps sustained (mean ${benchResult.meanFps}, max frame ${benchResult.maxFrameMs}ms)`)
            }
        }
    }

    // Reset uniforms before vision test
    await session.resetUniformsToDefaults()

    // TODO: re-enable vision test when describeEffectFrame is exported from shade-mcp

    // Capture console errors
    const allConsoleMessages = session.getConsoleMessages()

    // Filter out known benign warnings that are unavoidable in CI:
    // - GPU driver ReadPixels stall warnings (expected when capturing frames)
    // Only skip these in CI - locally we want to see everything
    const isKnownBenignCI = (msg) => {
        if (!process.env.CI) return false
        const text = typeof msg?.text === 'string' ? msg.text : ''
        if (text.includes('GPU stall due to ReadPixels')) return true
        if (text.includes('GL Driver Message') && text.includes('Performance')) return true
        return false
    }

    results.consoleErrors = allConsoleMessages.filter(m =>
        (m?.type === 'error' || m?.type === 'warning' || m?.type === 'pageerror') &&
        !isKnownBenignCI(m)
    )

    if (results.consoleErrors.length > 0) {
        console.log(`  ❌ console errors: ${results.consoleErrors.length} error(s)/warning(s)`)
        // Always show console errors. Any spam is bad
        for (const msg of results.consoleErrors.slice(0, 10)) {
            const text = typeof msg?.text === 'string' ? msg.text : formatVal(msg?.text ?? '')
            console.log(`    ${formatVal(msg?.type ?? 'unknown')}: ${text.slice(0, 300)}`)
        }
    }

    // Reset uniforms at end
    await session.resetUniformsToDefaults()

    console.log(`  [${timings.join(', ')}]`)
    return results
}

// =========================================================================
// MAIN
// =========================================================================

// =========================================================================
// DESCRIBE MODE (no browser): the complete definition schema per effect.
// =========================================================================

/**
 * Print each matched effect's COMPLETE definition schema (imported live,
 * both Effect-instance and Effect-subclass exports) alongside the upstream
 * regex-based parser projection and an audit of exactly what that
 * projection drops. Informational and opt-in: nothing previously accepted
 * is rejected, and no browser is launched.
 */
async function runDescribeMode(args) {
    const allEffects = await discoverEffectsFromDisk()
    const matchedEffectsSet = new Set()
    for (const pattern of args.effects) {
        for (const m of matchEffects(allEffects, pattern)) {
            matchedEffectsSet.add(m)
        }
    }
    const matchedEffects = Array.from(matchedEffectsSet).sort()
    if (matchedEffects.length === 0) {
        console.log('No effects matched. Exiting.')
        process.exit(1)
    }

    console.log(`\n[DESCRIBE MODE] Complete definition schema, no browser.\n`)
    let loadFailures = 0
    for (const effectId of matchedEffects) {
        try {
            const audit = await auditDefinitionLoss(path.join('shaders', 'effects', ...effectId.split('/')))
            console.log(`\n=== ${effectId} (${audit.format}) ===`)
            console.log(JSON.stringify(audit, null, 2))
        } catch (error) {
            loadFailures++
            console.log(`❌ ${effectId}: schema unavailable: ${formatVal(error?.message ?? error)}`)
        }
    }
    if (loadFailures > 0) {
        process.exit(1)
    }
    process.exit(0)
}

const SOFTWARE_ADAPTER = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render|\bwarp\b/i

export function evaluateWebGpuAdapter(adapter) {
    if (adapter === null || adapter === undefined) {
        return 'WebGPU adapter: none available'
    }
    if (!isPlainObject(adapter)) {
        throw new TypeError('evaluateWebGpuAdapter requires an adapter object or null')
    }
    const readField = (key) => {
        const value = ownProp(adapter, key)
        return value === undefined || value === null ? '' : formatVal(value)
    }
    const vendor = readField('vendor')
    const architecture = readField('architecture')
    const device = readField('device')
    const description = readField('description')
    const fallback = ownProp(adapter, 'fallback') === true
    if (fallback) return 'WebGPU adapter is a fallback adapter'
    if (SOFTWARE_ADAPTER.test(`${vendor} ${architecture} ${device} ${description}`)) {
        return 'WebGPU adapter is a software rasterizer'
    }
    return null
}

/**
 * Print the WebGPU adapter the session's browser gets, and return why its
 * results cannot count (no adapter, a fallback adapter or a software
 * rasterizer), or null for a hardware adapter.
 */
async function checkWebGpuAdapter(session) {
    const adapter = await session.page.evaluate(async () => {
        const gpu = await navigator.gpu?.requestAdapter()
        if (!gpu) return null
        const info = gpu.info || {}
        return {
            vendor: info.vendor || '',
            architecture: info.architecture || '',
            device: info.device || '',
            description: info.description || '',
            fallback: info.isFallbackAdapter === true || gpu.isFallbackAdapter === true,
        }
    })
    if (!adapter) return evaluateWebGpuAdapter(adapter)
    const { vendor, architecture, device, description, fallback } = adapter
    console.log(`WebGPU adapter: vendor=${vendor} architecture=${architecture} device=${device} description="${description}" fallback=${fallback}`)
    return evaluateWebGpuAdapter(adapter)
}

async function main() {
    const nag ="⚠️ This is a long-running, expensive test suite. Don't run it multiple times unless you really need to. Capture the results in a log and review the log."
    console.log(nag)

    const args = parseArgs()

    // Describe mode: complete definition schemas, no browser, no backend
    if (args.runDescribe) {
        await runDescribeMode(args)
        return
    }

    // Validate backend
    if (!args.backend) {
        console.error('ERROR: Backend flag is REQUIRED.')
        console.error('  Use --backend webgl2 or --webgl2 or --glsl for WebGL2/GLSL')
        console.error('  Use --backend webgpu or --webgpu or --wgsl for WebGPU/WGSL')
        console.error('\nExample: node test-harness.js --effects synth/noise --backend webgl2')
        process.exit(1)
    }

    // Structure-only mode: skip browser, run on-disk checks
    if (args.runStructureOnly) {
        await runStructureOnlyMode(args)
        return
    }

    console.log(`\nStarting browser session (backend: ${args.backend})...`)

    // Setup: Create browser session
    const session = new BrowserSession({
        backend: args.backend,
        headless: true,
        globals: NOISEMAKER_GLOBALS,
        viewerRoot: PROJECT_ROOT,
        viewerPath: '/demo/shaders/?effect=synth/noise',
        effectsDir: path.join(PROJECT_ROOT, 'shaders', 'effects'),
    })

    try {
        await session.setup()

        // WebGPU results count only from a hardware adapter
        if (args.backend === 'webgpu' || args.runPixelParity) {
            const adapterProblem = await checkWebGpuAdapter(session)
            if (adapterProblem) {
                console.log(`❌ ${adapterProblem}`)
                await session.teardown()
                console.log(`\n❌ TEST RUN FAILED - WebGPU needs a hardware adapter`)
                process.exit(1)
            }
        }

        // Resolve effect patterns from disk
        const allEffects = await discoverEffectsFromDisk()
        const matchedEffectsSet = new Set()

        for (const pattern of args.effects) {
            const matches = matchEffects(allEffects, pattern)
            if (matches.length === 0) {
                console.log(`No effects matched pattern: ${pattern}`)
                console.log(`Available: ${allEffects.slice(0, 10).join(', ')}...`)
            }
            for (const m of matches) {
                matchedEffectsSet.add(m)
            }
        }

        const matchedEffects = Array.from(matchedEffectsSet).sort()

        if (matchedEffects.length === 0) {
            console.log('No effects matched. Exiting.')
            await session.teardown()
            process.exit(1)
        }

        console.log(`\nTesting ${matchedEffects.length} effect(s):\n`)

        const results = []
        const startTime = Date.now()

        // Main loop: Test each effect
        for (const effectId of matchedEffects) {
            console.log(`\n────────────────────────────────────────────────────────────────────────────────`)
            console.log(`[${effectId}] (${args.backend})`)

            const result = await testEffect(session, effectId, args)
            results.push(result)

            // Grace period between effects
            await gracePeriod()
        }

        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)

        // =====================================================================
        // STRICT PASS/FAIL DETERMINATION
        // =====================================================================
        const classified = results.map(r => ({
            result: r,
            ...classifyEffectResult(r, { runStructure: args.runStructure }),
        }))
        const passed = classified.filter(entry => entry.passed).length
        const failed = classified.filter(entry => !entry.passed)

        // Summary
        console.log(`\n=== Summary ===`)
        if (failed.length > 0) {
            console.log(`\n${'❌'.repeat(3)} FAILED: ${failed.length}/${results.length} effects ${'❌'.repeat(3)}`)
            console.log(``)
            for (const { result: r, reasons } of failed) {
                console.log(`  ❌ ${r.effectId}: ${reasons.join(', ')}`)
            }
            console.log(``)
        } else {
            console.log(`\n✅ ALL ${results.length} EFFECTS PASSED ✅`)
        }
        console.log(`${passed}/${results.length} passed in ${elapsed}s`)
        console.log(`${(elapsed / results.length).toFixed(2)}s per effect (excluding browser startup)`)

        // Teardown
        await session.teardown()

        console.log(nag)

        if (failed.length > 0) {
            console.log(`\n❌ TEST RUN FAILED - fix the issues above`)
            process.exit(1)
        }

        process.exit(0)

    } catch (error) {
        console.error('Test failed:', error)
        await session.teardown()
        process.exit(1)
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(__filename)
    } catch {
        return path.resolve(argv1) === __filename
    }
}

if (isDirectEntry()) {
    main().catch((error) => {
        console.error(error)
        process.exit(1)
    })
}
