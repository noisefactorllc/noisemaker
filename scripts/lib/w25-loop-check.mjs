import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { compareSeamFrames, DEFAULT_FRAMES, DEFAULT_SIZE, measureLoopSeam, SETTLE_RENDERS } from './loop-seam.mjs'
import { readPortableCatalog, readShaderFiles } from './portable-catalog.mjs'
import { readW25Waves } from './w25-waves.mjs'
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

function stripShaderComments(source) {
    return String(source)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '')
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
    const findings = []
    const lines = stripShaderComments(source).split('\n')

    for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx]
        if (!/\btime\b/.test(line)) continue
        if (/^\s*(?:uniform\s+|time\s*:\s*f32|let\s+time\b|float\s+time\b|var\s+time\b)/.test(line)) continue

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
        if (/\btime\s*(?:==|!=)\s*0(?:\.0)?\b/.test(line) || /\btime\s*<\s*0\.0*\d+\b/.test(line)) {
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

/**
 * Scan all GLSL and WGSL shader files of one effect for non-1-periodic `time` terms.
 */
export function scanEffectLoopTerms(repoRoot, effectId) {
    const dir = path.join(repoRoot, 'shaders/effects', effectId)
    const shaders = readShaderFiles(dir)
    const findings = []
    for (const [lang, programs] of Object.entries(shaders)) {
        for (const [program, value] of Object.entries(programs)) {
            if (typeof value === 'string') {
                findings.push(...scanShaderLoopTerms(value, `${effectId}/${lang}/${program}`))
            } else if (value && typeof value === 'object') {
                for (const [stage, stageSrc] of Object.entries(value)) {
                    findings.push(...scanShaderLoopTerms(stageSrc, `${effectId}/${lang}/${program}.${stage}`))
                }
            }
        }
    }
    return findings
}

/**
 * Run the deterministic static loop-term scan across W25's `looping` scope set.
 */
export async function scanCatalogLoopTerms(repoRoot = REPO_ROOT) {
    const waves = readW25Waves(repoRoot)
    const ids = waves?.scopeSets?.looping
        ?? (await readPortableCatalog({ root: repoRoot })).map((entry) => entry.effectId)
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

/**
 * Check a program with `loopLevel === 'exact'` on WebGL2 and/or WebGPU via
 * loop-seam harness (`scripts/lib/loop-seam.mjs`).
 */
export async function measureExactLoopSeam(dsl, {
    backend = 'both',
    width = DEFAULT_SIZE.width,
    height = DEFAULT_SIZE.height,
    frames = DEFAULT_FRAMES,
    warmupLoops = 0,
    maxPixelsAbove2 = LOOP_SEAM_MAX_PIXELS_ABOVE_2,
    out,
    effects = null,
    meshInputs = [],
    shared = null,
} = {}) {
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
    })
    const backends = result.backends.map((entry) => ({
        ...entry,
        passed: entry.pixelsAbove2 <= maxPixelsAbove2 && entry.irregularSteps.filter((s) => s.frame > 0).length === 0,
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
export async function measureNoiseLoopSeam(dsl, {
    backend = 'both',
    width = DEFAULT_SIZE.width,
    height = DEFAULT_SIZE.height,
    warmupSteps = 2,
    maxPixelsAbove2 = LOOP_SEAM_MAX_PIXELS_ABOVE_2,
    effects = null,
    meshInputs = [],
    shared = null,
} = {}) {
    const requested = backend === 'both' ? BACKENDS : [backend]
    if (!requested.every((name) => BACKENDS.includes(name))) {
        throw new Error(`backend must be webgl2, webgpu or both, not ${backend}`)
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
    process.env.SHADE_EFFECTS_DIR ??= path.join(root, 'shaders/effects')
    const ownsSession = !shared
    let releaseServer = null
    let baseUrl = shared?.baseUrl ?? null
    let browser = shared?.browser ?? null
    const backends = []

    try {
        if (ownsSession) {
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
                backends.push({
                    backend: name,
                    hasSimulation: setup.hasSimulation,
                    stepsPerLoop: phase0.stepsPerLoop,
                    probeSteps: [phase0.probeSteps, phase1.probeSteps],
                    ...comparison,
                    passed: comparison.pixelsAbove2 <= maxPixelsAbove2,
                    gpu: setup.gpu,
                    browser: browserBuild,
                })
            } catch (error) {
                const cause = String(error.message).replace(/^page\.evaluate: (Error: )?/, '').split('\n').filter((line) => !/^\s+at /.test(line)).join('; ')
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
        basePath: `${baseUrl}/shaders`,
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
                textureId: `textTex_step_${pass.stepIndex}`,
            }]])
            ui._renderTextToCanvas(pass.stepIndex)
            r.applyStepParameterValues({ [`step_${pass.stepIndex}`]: { textSize: state.getStepValues(`step_${pass.stepIndex}`).textSize } })
        } else if (effect?.externalTexture) {
            const id = `${effect.externalTexture}_step_${pass.stepIndex}`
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

async function runIsolatedPhase({ phase, warmupSteps }) {
    const { r, errors, hasSimulation } = window.w25LoopProbe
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

    if (!hasSimulation) {
        await renderOnce(phase)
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
    const origStepTime = clock.stepTime.bind(clock)
    const origExec = r.pipeline.executeGraphPass.bind(r.pipeline)
    clock.stepTime = () => phase
    r.pipeline.executeGraphPass = (pass, _time, written) => {
        r.pipeline.globalUniforms.time = phase
        return origExec(pass, phase, written)
    }
    try {
        await renderOnce(warmupSteps / loopSteps)
    } finally {
        clock.stepTime = origStepTime
        r.pipeline.executeGraphPass = origExec
    }
    const probeSteps = clock.stepsSinceStart - stepsBeforeProbe
    if (probeSteps !== 1) {
        throw new Error(`Probe render at phase ${phase} advanced clock.stepsSinceStart by ${probeSteps}, expected 1`)
    }
    if (errors.length) throw new Error(errors.join('; '))
    return { stepsPerLoop: loopSteps, probeSteps }
}

/**
 * Resolve an effect's effective loop level (`noise` or `exact`) and run the
 * corresponding dual-backend check on `dsl`.
 */
export async function checkEffectLoop(repoRoot, effectId, {
    dsl,
    levelOverride = null,
    backend = 'both',
    width = DEFAULT_SIZE.width,
    height = DEFAULT_SIZE.height,
    frames = DEFAULT_FRAMES,
    warmupLoops = 0,
    warmupSteps = 2,
    maxPixelsAbove2 = LOOP_SEAM_MAX_PIXELS_ABOVE_2,
    shared = null,
} = {}) {
    const defPath = path.join(repoRoot, 'shaders/effects', effectId, 'definition.json')
    const def = fs.existsSync(defPath) ? JSON.parse(fs.readFileSync(defPath, 'utf8')) : {}
    const level = levelOverride ?? effectiveLoopLevel(def)
    const casesPath = path.join(repoRoot, 'shaders/tests/fixtures/portable/render-cases.json')
    const cases = fs.existsSync(casesPath) ? JSON.parse(fs.readFileSync(casesPath, 'utf8')).cases || {} : {}
    const renderCase = cases[effectId] || null
    const resolvedDsl = dsl ?? renderCase?.dsl ?? def.defaultProgram
    if (!resolvedDsl) throw new Error(`No DSL program available for ${effectId}`)
    if (level === 'exact') {
        const result = await measureExactLoopSeam(resolvedDsl, {
            backend,
            width,
            height,
            frames,
            warmupLoops,
            maxPixelsAbove2,
            effects: dsl ? null : (renderCase?.effects ?? null),
            meshInputs: dsl ? [] : (renderCase?.meshInputs ?? []),
            shared,
        })
        return { effectId, level, ...result }
    }
    const result = await measureNoiseLoopSeam(resolvedDsl, {
        backend,
        width,
        height,
        warmupSteps,
        maxPixelsAbove2,
        effects: dsl ? null : (renderCase?.effects ?? null),
        meshInputs: dsl ? [] : (renderCase?.meshInputs ?? []),
        shared,
    })
    return { effectId, level, ...result }
}

/**
 * Run the dual-backend loop check across W25's `looping` scope set and every
 * catalog effect declaring `loopLevel: "exact"` (or a named subset of IDs),
 * reusing one browser and static server across both `noise` and `exact` checks.
 */
export async function checkCatalogLoops(repoRoot = REPO_ROOT, {
    ids = null,
    backend = 'both',
    width = DEFAULT_SIZE.width,
    height = DEFAULT_SIZE.height,
    frames = DEFAULT_FRAMES,
    warmupLoops = 0,
    warmupSteps = 2,
    maxPixelsAbove2 = LOOP_SEAM_MAX_PIXELS_ABOVE_2,
    log = () => {},
} = {}) {
    const waves = readW25Waves(repoRoot)
    let targetIds = ids
    if (!targetIds) {
        const catalog = await readPortableCatalog({ effectsRoot: path.join(repoRoot, 'shaders/effects') })
        const exactIds = catalog
            .filter((entry) => effectiveLoopLevel(entry.definition) === 'exact')
            .map((entry) => entry.effectId)
        targetIds = [...new Set([...(waves?.scopeSets?.looping ?? []), ...exactIds])].sort()
    }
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
                    const summary = res.backends.map((b) => `${b.backend}:px>2=${b.pixelsAbove2},max=${b.maxDifference}`).join(' ')
                    log(`FAIL ${id} [${res.level}] ${summary}`)
                } else {
                    log(`ok ${id} [${res.level}]`)
                }
            } catch (error) {
                const message = error?.message || String(error)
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
