#!/usr/bin/env node
/**
 * GAP-383 regression and pixel-identity test:
 *
 * 1. On Chromium WebGPU (`--browser chromium`):
 *    - Verifies that multi-step paced WebGPU simulation frames produce
 *      byte-identical pixels to single-step synchronous frames on both the
 *      GAP-383 stateSize x2048 program (at 640x360 and 64x36) and the existing
 *      stateful simulation-clock programs (cellularAutomata, mnca, roll,
 *      particles, feedback).
 *    - Verifies that single-step WebGPU frames keep the single-submit
 *      synchronous submission path (no onSubmittedWorkDone wait inside render).
 *
 * 2. On WebKit WebGPU (`--browser webkit --runs 7`):
 *    - Runs the GAP-383 stateSize x2048 program over repeated cold WebKit
 *      launches (both live start/2x rAF/stop/render(0.137) and a deterministic
 *      25-step catch-up jump), followed by a lightweight program on the same
 *      CanvasRenderer, and also runs a 4-program sequence.
 *    - Asserts non-black readback, zero device.lost events, non-null
 *      navigator.gpu.requestAdapter() afterwards, and WebGPU retained on the
 *      follow-up program.
 *
 * Usage:
 *   node shaders/tests/test_webkit_webgpu_statesize_2048.mjs [--browser chromium|webkit|both] [--runs 7]
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { webkit, devices } from 'playwright'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')

const opt = (flag, fallback) => {
    const i = process.argv.indexOf(flag)
    return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}
const browserMode = opt('--browser', process.platform === 'darwin' ? 'both' : 'chromium')
const webkitRuns = Math.max(1, Number(opt('--runs', '7')))

const GAP383_PROGRAM = `search synth, filter, render, points, mixer
migration 1
camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)

perlin(octaves: 6, ridges: true)
  .subchain(name: "flow field particles", id: "lkjw") {
    .pointsEmit(stateSize: x2048)
    .flow(behavior: randomMix, stride: 39, kink: 5.9)
    .flock(
      separation: 2.8, alignment: 1.4, cohesion: 2.9,
      perceptionRadius: 35, separationRadius: 41,
      maxSpeed: 6.8, maxForce: 0.74, wallMargin: 10, noiseWeight: 0
    )
    .life(typeCount: 8, friction: 0.08, matrixSeed: 0)
    .pointsRender(
      density: 100, intensity: 73.61, inputIntensity: 59.72,
      rotation: vec3(17.188734, 0, 0), translation: vec3(0, 0, 0), zoom: 0.8
    )
    .pointsBillboardRender(
      shapeMode: soft, depositOpacity: 100, pointSize: 33.19,
      sizeVariation: 100, seed: 0, density: 0.78, intensity: 44.72,
      inputIntensity: 100, rotation: vec3(17.188734, 0, 0),
      translation: vec3(0, 0, 0), zoom: 0.8, focalDistance: 2,
      sizeDistance: 0, brightnessDistance: 0
    )
  }
  .blur()
  .write(o0)

navierStokes(
  tex: read(o0), zoom: x4, iterations: 40, smoothing: bSpline4x4,
  speed: 145, dyeDecay: 97.52, velocityDecay: 100,
  inputForce: 1, inputDye: 1, inputIntensity: 6.01
)
  .palette(index: silvermane, offset: 13, alpha: 0.67)
  .lighting(
    normalStrength: 5, specularIntensity: 0.7, shininess: 130,
    reflection: 21.8, refraction: 23, aberration: 18.4
  )
  .adjust(brightness: 1.9, contrast: 0.8)
  .subchain(name: "lens effects", id: "dpxp") {
    .temporalAberration(redDelay: 8, blueDelay: 0)
    .bloom(taps: 15)
    .lens(displacement: -0.28)
    .vignette(brightness: 0.36, alpha: 0.45)
  }
  .grain(alpha: 0.18)
  .write(o1)

render(o1)
`

const SECONDARY_X2048_PROGRAM = `search synth, filter, render, points, mixer
migration 1
camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)

perlin(octaves: 6, ridges: true)
  .subchain(name: "flow field particles", id: "lkjw") {
    .pointsEmit(stateSize: x2048)
    .flow(behavior: randomMix, stride: 30, strideDeviation: 0.5, kink: 7.9)
    .life(typeCount: 8, friction: 0.08, matrixSeed: 0)
    .pointsRender(
      density: 100, intensity: 85.86, inputIntensity: 59.72,
      rotation: vec3(17.188734, 0, 0), translation: vec3(0, 0, 0), zoom: 0.8
    )
    .pointsBillboardRender(
      shapeMode: soft, depositOpacity: 100, pointSize: 47.39,
      sizeVariation: 100, seed: 0, density: 0.78, intensity: 39.38,
      inputIntensity: 100, rotation: vec3(17.188734, 0, 0),
      translation: vec3(0, 0, 0), zoom: 0.8, focalDistance: 2,
      sizeDistance: 0, brightnessDistance: 0
    )
  }
  .blur()
  .write(o0)

navierStokes(
  tex: read(o0), zoom: x4, iterations: 40, smoothing: bSpline4x4,
  speed: 145, dyeDecay: 97.52, velocityDecay: 100,
  inputForce: 1, inputDye: 1, inputIntensity: 6.01
)
  .palette(index: solaris, offset: 6, alpha: 0.76)
  .lighting(
    normalStrength: 5, smoothing: 2.1, specularIntensity: 0.7, shininess: 130,
    reflection: 21.8, refraction: 23, aberration: 18.4
  )
  .adjust(brightness: 1.9, contrast: 0.8)
  .write(o1)

render(o1)
`

const PREDECESSOR_PROGRAM = `search filter, synth, mixer, render, points
migration 1

mandala(
  scale: 20, rotation: -157.326, thickness: 0.762, smoothness: 0.074,
  symmetry: 15, bindu: true, layers: 4, layerSpacing: 2.1, twist: 13.65,
  shapeGrowth: 0.435, fgColor: #d4a70c, bgColor: #f8642b, animation: ripple, pulseDepth: 0.603
)
  .celShading(levels: 2, gamma: 0.3, edgeWidth: 0, edgeThreshold: 0.51, edgeColor: #340001)
  .write(o2)

render(o2)
`

const FOLLOWUP_PROGRAM = `search synth, filter, mixer
migration 1

perlin(scale: 29.7)
  .tetraCosine(
    colorMode: oklch, offsetR: 0.087, offsetG: 0.765, offsetB: 0.994,
    ampR: 0.849, ampG: 0.194, ampB: 0.244, freqR: 3, freqG: 4, freqB: 3,
    phaseR: 0.065, phaseG: 0.026, phaseB: 0.797, repeat: 3, offset: 0.545, alpha: 0.64
  )
  .lighting(
    normalStrength: 5, smoothing: 10, specularIntensity: 0.83, shininess: 133,
    reflection: 21.3, refraction: 15.1, aberration: 19
  )
  .write(o0)

render(o0)
`

const STATEFUL_PROGRAMS = [
    { name: 'cellularAutomata', dsl: 'search synth\n\ncellularAutomata()\n  .write(o0)\n\nrender(o0)\n' },
    { name: 'mnca', dsl: 'search synth\n\nmnca()\n  .write(o0)\n\nrender(o0)\n' },
    { name: 'roll', dsl: 'search synth\n\nroll(speed: 5)\n  .write(o0)\n\nrender(o0)\n' },
    { name: 'particles', dsl: 'search points, synth, render\n\nperlin()\n  .pointsEmit()\n  .physical()\n  .pointsRender()\n  .write(o0)\n\nrender(o0)\n' },
    { name: 'feedback', dsl: 'search synth, filter\n\nnoise(speed: 1)\n  .feedback()\n  .write(o0)\n\nrender(o0)\n' },
]

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(undefined, root, effectsDir)

async function runChromiumChecks() {
    console.log('=== Chromium WebGPU pixel-identity and single-step control ===')
    const browser = await launchShaderTestBrowser()
    try {
        const page = await browser.newPage({ viewport: { width: 640, height: 360 } })
        const pageErrors = []
        page.on('pageerror', err => pageErrors.push(err.message))
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent('<canvas id="c" width="640" height="360"></canvas>')

        const res = await page.evaluate(async ({ baseUrl, gap383, stateful }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
            const { extractEffectNamesFromDsl } = await import(`${baseUrl}/demo/shaders/lib/demo-ui.js`)

            const digestOf = async (pixels) => {
                const buf = await crypto.subtle.digest('SHA-256', pixels.data)
                return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('')
            }
            const coloredOf = (pixels) => {
                let n = 0
                for (let i = 0; i < pixels.data.length; i += 4) {
                    if (pixels.data[i] || pixels.data[i + 1] || pixels.data[i + 2]) n++
                }
                return n
            }

            const compareGap383 = async (width, height, steps) => {
                const canvas = document.createElement('canvas')
                canvas.width = width
                canvas.height = height
                const r = new CanvasRenderer({ canvas, width, height, basePath: `${baseUrl}`, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: true })
                await r.loadManifest()
                const ids = extractEffectNamesFromDsl(gap383, r.manifest).map(e => e.effectId)
                await r.loadEffects(ids)
                await r.compile(gap383)
                r.stop()
                const backendName = r.pipeline.backend.getName()
                if (backendName !== 'WebGPU') throw new Error(`Expected WebGPU on Chromium, got ${backendName}`)

                // Single-step control: verify render(0) and render(1/600) run synchronously with 0 queue.onSubmittedWorkDone calls inside render()
                let waitCalls = 0
                const origWait = r.pipeline.backend.queue.onSubmittedWorkDone.bind(r.pipeline.backend.queue)
                r.pipeline.backend.queue.onSubmittedWorkDone = () => { waitCalls++; return origWait() }

                r.pipeline.resetSimulation(0)
                const singleStart = r.render(0)
                const afterStartFrameCount = r._frameCount
                await singleStart
                const singleStepWaits = waitCalls
                for (let k = 1; k <= steps; k++) {
                    await r.render(k / 600)
                }
                const singleTotalWaits = waitCalls
                await origWait()
                const refPixels = await r.pipeline.backend.readPixels(r.pipeline.surfaces.get('o1').read)
                const refDigest = await digestOf(refPixels)
                const refColored = coloredOf(refPixels)

                // Paced multi-step catch-up: jump directly from 0 to steps/600 in one render() call
                waitCalls = 0
                r.pipeline.resetSimulation(0)
                await r.render(0)
                await r.render(steps / 600)
                const pacedWaits = waitCalls
                const pacedPixels = await r.pipeline.backend.readPixels(r.pipeline.surfaces.get('o1').read)
                const pacedDigest = await digestOf(pacedPixels)
                const pacedColored = coloredOf(pacedPixels)

                r.pipeline.backend.queue.onSubmittedWorkDone = origWait
                await r.dispose({ loseContext: false })
                return {
                    width, height, steps, backendName,
                    afterStartFrameCount, singleStepWaits, singleTotalWaits, pacedWaits,
                    refDigest, pacedDigest, refColored, pacedColored,
                    identical: refDigest === pacedDigest,
                }
            }

            const gapNormal = await compareGap383(640, 360, 12)
            const gapSmall = await compareGap383(64, 36, 25)

            // Stateful parity/clock cases: 60fps single-step vs 30fps (2-step paced) and 24fps (2-3-step paced)
            const statefulResults = []
            const canvas = document.createElement('canvas')
            canvas.width = 256
            canvas.height = 256
            const r = new CanvasRenderer({ canvas, width: 256, height: 256, basePath: `${baseUrl}`, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: true })
            await r.loadManifest()
            const allIds = [...new Set(stateful.flatMap(p => extractEffectNamesFromDsl(p.dsl, r.manifest).map(e => e.effectId)))]
            await r.loadEffects(allIds)
            const midi = r.setMidiState()
            midi.channels[1].noteOn(48, 110, { time: 0, order: 1 })
            midi.channels[3].noteOn(67, 75, { time: 0, order: 2 })

            const sampleAtFps = async (dsl, fps) => {
                await r.compile(dsl)
                r.stop()
                await r.pipeline.whenAsyncInitsSettled()
                r.pipeline.resetSimulation(0)
                const samples = {}
                for (let k = 0; k <= fps; k++) {
                    await r.render(k / (fps * 10))
                    if ((k * 6) % fps !== 0) continue
                    const px = await r.pipeline.backend.readPixels(r.pipeline.surfaces.get('o0').read)
                    samples[(k * 6) / fps] = await digestOf(px)
                }
                return samples
            }

            for (const { name, dsl } of stateful) {
                const at60 = await sampleAtFps(dsl, 60)
                const at30 = await sampleAtFps(dsl, 30)
                const at24 = await sampleAtFps(dsl, 24)
                const eq30 = JSON.stringify(at30) === JSON.stringify(at60)
                const eq24 = JSON.stringify(at24) === JSON.stringify(at60)
                const distinct = new Set(Object.values(at60)).size
                statefulResults.push({ name, eq30, eq24, distinct })
            }
            await r.dispose({ loseContext: false })
            return { gapNormal, gapSmall, statefulResults }
        }, { baseUrl, gap383: GAP383_PROGRAM, stateful: STATEFUL_PROGRAMS })

        assert.deepEqual(pageErrors, [], `Chromium page errors: ${pageErrors.join('; ')}`)
        for (const g of [res.gapNormal, res.gapSmall]) {
            console.log(
                `  PASS Chromium GAP-383 ${g.width}x${g.height} (${g.steps} steps): ` +
                `ref=${g.refDigest.slice(0, 12)} paced=${g.pacedDigest.slice(0, 12)} identical=${g.identical} ` +
                `colored=${g.pacedColored} singleWaits=${g.singleTotalWaits} pacedWaits=${g.pacedWaits}`
            )
            assert.equal(g.identical, true, `GAP-383 ${g.width}x${g.height}: paced output must be byte-identical to single-step`)
            assert.ok(g.pacedColored > 0, `GAP-383 ${g.width}x${g.height}: must render non-black pixels`)
            assert.equal(g.singleTotalWaits, 0, 'single-step frames must not call onSubmittedWorkDone inside render()')
            assert.ok(g.pacedWaits >= g.steps - 1, `expected paced multi-step waits >= ${g.steps - 1}, got ${g.pacedWaits}`)
        }
        for (const s of res.statefulResults) {
            console.log(`  PASS Chromium stateful ${s.name}: 30fps===60fps (${s.eq30}), 24fps===60fps (${s.eq24}), distinct=${s.distinct}`)
            assert.equal(s.eq30, true, `${s.name}: 30fps paced must match 60fps`)
            assert.equal(s.eq24, true, `${s.name}: 24fps paced must match 60fps`)
            assert.ok(s.distinct > 1, `${s.name}: simulation must advance`)
        }
        await page.close()
    } finally {
        await browser.close()
    }
}

async function runWebKitSingleLaunch(kind, runIndex) {
    const browser = await webkit.launch({ headless: true })
    const context = await browser.newContext({ ...devices['Desktop Safari'] })
    const page = await context.newPage()
    const pageErrors = []
    page.on('pageerror', err => pageErrors.push(err.message))
    try {
        await page.goto(`${baseUrl}/shaders/tests/blank.html`, { waitUntil: 'domcontentloaded', timeout: 30000 })
        await page.setContent('<canvas id="c" width="64" height="36"></canvas>')

        const res = await page.evaluate(async ({ baseUrl, kind, programs }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
            const { extractEffectNamesFromDsl } = await import(`${baseUrl}/demo/shaders/lib/demo-ui.js`)

            const adapterBefore = !!(await navigator.gpu?.requestAdapter().catch(() => null))
            if (!adapterBefore) {
                return { adapterAvailable: false }
            }

            const canvas = document.createElement('canvas')
            canvas.width = 64
            canvas.height = 36
            const errors = []
            const deviceLost = []
            const watched = new WeakSet()
            const watchDevice = (r, label) => {
                const dev = r?.pipeline?.backend?.device
                if (!dev || watched.has(dev)) return
                watched.add(dev)
                dev.lost?.then(info => deviceLost.push({ label, reason: info?.reason ?? null, message: info?.message ?? null }))
            }

            const renderer = new CanvasRenderer({
                canvas, width: 64, height: 36,
                basePath: `${baseUrl}`, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: true,
                onError: err => errors.push(String(err?.message || err)),
            })
            await renderer.loadManifest()

            const loadAndCompile = async (dsl) => {
                const ids = extractEffectNamesFromDsl(dsl, renderer.manifest).map(e => e.effectId)
                const missing = ids.filter(id => !renderer.loadedEffects.has(id))
                if (missing.length) await renderer.loadEffects(missing)
                await renderer.compile(dsl)
                watchDevice(renderer, dsl.slice(0, 32))
            }

            const readOut = async (dsl) => {
                const output = dsl.match(/render\(\s*(o\d+)\s*\)/)?.[1]
                const surface = renderer.pipeline.surfaces.get(output)
                const t0 = performance.now()
                const rb = await renderer.pipeline.backend.readPixels(surface.read)
                const readMs = Number((performance.now() - t0).toFixed(1))
                let colored = 0
                for (let i = 0; i < rb.data.length; i += 4) {
                    if (rb.data[i] || rb.data[i + 1] || rb.data[i + 2]) colored++
                }
                return { colored, readMs, backend: renderer.pipeline.backend.getName() }
            }

            const steps = []
            try {
                if (kind === 'alone') {
                    // 1. Live start -> 2x rAF -> stop -> render(0.137) -> readPixels (exact GAP-383 trigger)
                    await loadAndCompile(programs.gap383)
                    renderer.start()
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                    renderer.stop()
                    const tLive = performance.now()
                    await renderer.render(0.137)
                    const liveRenderMs = Number((performance.now() - tLive).toFixed(1))
                    const liveOut = await readOut(programs.gap383)
                    steps.push({ step: 'gap383-live', renderMs: liveRenderMs, ...liveOut })

                    // 2. Deterministic 25-step catch-up jump (guarantees multi-step pacing runs)
                    renderer.pipeline.resetSimulation(0)
                    await renderer.render(0)
                    const tJump = performance.now()
                    await renderer.render(25 / 600)
                    const jumpRenderMs = Number((performance.now() - tJump).toFixed(1))
                    const jumpOut = await readOut(programs.gap383)
                    steps.push({ step: 'gap383-25step', renderMs: jumpRenderMs, ...jumpOut })

                    // 3. Lightweight follow-up program must stay on WebGPU
                    await loadAndCompile(programs.followup)
                    await renderer.render(0)
                    const followOut = await readOut(programs.followup)
                    steps.push({ step: 'followup', ...followOut })
                } else {
                    // Sequence: predecessor -> gap383 -> secondary x2048 -> followup
                    for (const [label, dsl] of [
                        ['seq-82', programs.predecessor],
                        ['seq-83-gap383', programs.gap383],
                        ['seq-84-x2048', programs.secondary],
                        ['seq-85-followup', programs.followup],
                    ]) {
                        await loadAndCompile(dsl)
                        renderer.start()
                        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                        renderer.stop()
                        const t0 = performance.now()
                        await renderer.render(0.137)
                        const renderMs = Number((performance.now() - t0).toFixed(1))
                        const out = await readOut(dsl)
                        steps.push({ step: label, renderMs, ...out })
                    }
                }
            } finally {
                renderer.stop()
                await renderer.dispose({ loseContext: false })
            }

            await new Promise(resolve => setTimeout(resolve, 150))
            const adapterAfter = !!(await navigator.gpu?.requestAdapter().catch(() => null))
            return { adapterAvailable: true, steps, errors, deviceLost, adapterAfter }
        }, {
            baseUrl,
            kind,
            programs: {
                predecessor: PREDECESSOR_PROGRAM,
                gap383: GAP383_PROGRAM,
                secondary: SECONDARY_X2048_PROGRAM,
                followup: FOLLOWUP_PROGRAM,
            },
        })

        assert.equal(res.adapterAvailable, true, 'WebKit WebGPU adapter must be available on this host')
        assert.deepEqual(pageErrors, [], `WebKit run ${kind}#${runIndex} page errors: ${pageErrors.join('; ')}`)
        assert.deepEqual(res.errors, [], `WebKit run ${kind}#${runIndex} renderer errors: ${res.errors.join('; ')}`)
        assert.deepEqual(res.deviceLost, [], `WebKit run ${kind}#${runIndex} lost WebGPU device: ${JSON.stringify(res.deviceLost)}`)
        assert.equal(res.adapterAfter, true, `WebKit run ${kind}#${runIndex}: navigator.gpu.requestAdapter() returned null after run`)
        for (const s of res.steps) {
            assert.equal(s.backend, 'WebGPU', `WebKit run ${kind}#${runIndex} step ${s.step}: expected WebGPU, got ${s.backend}`)
            assert.ok(s.colored > 0, `WebKit run ${kind}#${runIndex} step ${s.step}: rendered black output`)
        }
        console.log(
            `  PASS WebKit ${kind}#${runIndex}: ` +
            res.steps.map(s => `${s.step}=${s.backend}(${s.colored}px,render=${s.renderMs ?? 0}ms,read=${s.readMs}ms)`).join(' ') +
            ` lost=0 adapterAfter=true`
        )
    } finally {
        await context.close().catch(() => {})
        await browser.close().catch(() => {})
    }
}

async function runWebKitChecks() {
    console.log(`=== WebKit WebGPU cold launches (${webkitRuns} alone + 1 sequence) ===`)
    for (let i = 1; i <= webkitRuns; i++) {
        await runWebKitSingleLaunch('alone', i)
    }
    await runWebKitSingleLaunch('seq', 1)
}

try {
    if (browserMode === 'chromium' || browserMode === 'both') {
        await runChromiumChecks()
    }
    if (browserMode === 'webkit' || browserMode === 'both') {
        await runWebKitChecks()
    }
} finally {
    await releaseServer()
}
