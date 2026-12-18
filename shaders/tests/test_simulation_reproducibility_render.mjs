#!/usr/bin/env node
/**
 * Every effect of the catalog on the fixed-step simulation clock, in a real
 * browser. Each effect runs as its agreement program (agreementProgram, every
 * parameter at its default).
 *
 * - The class: the pipeline's own state analysis (hasSimulation) finds state
 *   in exactly the effects of STATEFUL, and in no other.
 * - Each stateful effect starts from resetSimulation(0) on a one-second loop
 *   and renders across the loop wrap, from loop time 0 to 7/6, at 60, 30 and
 *   24 renders a second, as a preview and an export call render(t). The frames
 *   at the loop times all three share (every 1/6 s) are byte-identical: run to
 *   run at 60, and between the frame rates.
 *
 *   node shaders/tests/test_simulation_reproducibility_render.mjs [--backend webgl2|webgpu] [--only <namespace/effect>]
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { agreementProgram } from './agreement-cases.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
const option = name => {
    const i = process.argv.indexOf(name)
    return i >= 0 ? process.argv[i + 1] : null
}
const backends = option('--backend') ? [option('--backend')] : ['webgl2', 'webgpu']
const only = option('--only')
// At 64 px the billboard program's frames do not change over the window.
const size = Number(option('--size') ?? 256)
// The shared loop times, in sixths of the loop: 0 to 7/6, across the wrap.
const SIXTHS = 7

/** The effects whose agreement program has simulation state. */
const STATEFUL = Object.freeze([
    'filter/convolutionFeedback', 'filter/feedback', 'filter/motionBlur', 'filter/temporalAberration',
    'filter3d/flow3d',
    'flows/flFilamentBreaker', 'flows/flFilamentColumn', 'flows/flFilamentConfluence', 'flows/flFilamentGyre',
    'flows/flFilamentOrbit', 'flows/flFilamentOverfall', 'flows/flFilamentRace', 'flows/flFilamentSquall',
    'flows/flFilamentSurge', 'flows/flFilamentTangle', 'flows/flFluorescentBreaker', 'flows/flFluorescentColumn',
    'flows/flFluorescentConfluence', 'flows/flFluorescentGyre', 'flows/flFluorescentOrbit',
    'flows/flFluorescentOverfall', 'flows/flFluorescentRace', 'flows/flFluorescentSquall',
    'flows/flFluorescentSurge', 'flows/flFluorescentTangle', 'flows/flFrothBreaker', 'flows/flFrothColumn',
    'flows/flFrothConfluence', 'flows/flFrothGyre', 'flows/flFrothOrbit', 'flows/flFrothOverfall',
    'flows/flFrothRace', 'flows/flFrothSquall', 'flows/flFrothSurge', 'flows/flFrothTangle', 'flows/flMoltenBreaker',
    'flows/flMoltenColumn', 'flows/flMoltenConfluence', 'flows/flMoltenGyre', 'flows/flMoltenOrbit',
    'flows/flMoltenOverfall', 'flows/flMoltenRace', 'flows/flMoltenSquall', 'flows/flMoltenSurge',
    'flows/flMoltenTangle', 'flows/flPlasmaBreaker', 'flows/flPlasmaColumn', 'flows/flPlasmaConfluence',
    'flows/flPlasmaGyre', 'flows/flPlasmaOrbit', 'flows/flPlasmaOverfall', 'flows/flPlasmaRace',
    'flows/flPlasmaSquall', 'flows/flPlasmaSurge', 'flows/flPlasmaTangle', 'flows/flSiroccoBreaker',
    'flows/flSiroccoColumn', 'flows/flSiroccoConfluence', 'flows/flSiroccoGyre', 'flows/flSiroccoOrbit',
    'flows/flSiroccoOverfall', 'flows/flSiroccoRace', 'flows/flSiroccoSquall', 'flows/flSiroccoSurge',
    'flows/flSiroccoTangle', 'flows/flTyrianBreaker', 'flows/flTyrianColumn', 'flows/flTyrianConfluence',
    'flows/flTyrianGyre', 'flows/flTyrianOrbit', 'flows/flTyrianOverfall', 'flows/flTyrianRace',
    'flows/flTyrianSquall', 'flows/flTyrianSurge', 'flows/flTyrianTangle', 'flows/fluidSimApertureInk',
    'flows/fluidSimCapillaryFan', 'flows/fluidSimCatherineWheel', 'flows/fluidSimCloudLoom',
    'flows/fluidSimCoralBreath', 'flows/fluidSimCrosswind', 'flows/fluidSimDoubleHelix', 'flows/fluidSimFaultSmoke',
    'flows/fluidSimFountainPen', 'flows/fluidSimHalfHitch', 'flows/fluidSimHaloFurnace', 'flows/fluidSimKoiPond',
    'flows/fluidSimLabyrinthGas', 'flows/fluidSimOrbitalAsh', 'flows/fluidSimPollenDrift',
    'flows/fluidSimQuartzFume', 'flows/fluidSimRiftValley', 'flows/fluidSimRiptide', 'flows/fluidSimSaltFlats',
    'flows/fluidSimSeaHolly', 'flows/fluidSimSilkDelta', 'flows/fluidSimSirenCoil', 'flows/fluidSimSpindle',
    'flows/fluidSimSplitAtom', 'flows/fluidSimSunkenBell', 'flows/fluidSimTidalArch', 'flows/fluidSimUndertow',
    'flows/inkCurrent', 'flows/tidalJet', 'flows/vaporBloom',
    'points/attractor', 'points/buddhabrot', 'points/dla', 'points/flock', 'points/flow', 'points/heightGrid',
    'points/hydraulic', 'points/lenia', 'points/life', 'points/physarum', 'points/physical',
    'render/loopBegin', 'render/loopEnd', 'render/pointsBillboardRender', 'render/pointsEmit', 'render/pointsRender',
    'synth/cellularAutomata', 'synth/mnca', 'synth/navierStokes', 'synth/reactionDiffusion', 'synth/roll',
    'synth3d/cellularAutomata3d', 'synth3d/reactionDiffusion3d',
])

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects/manifest.json'), 'utf8'))
const ids = Object.keys(manifest).filter(id => !only || id === only).sort()
assert.ok(ids.length > 0, `no effect matches ${only}`)
const programs = []
for (const id of ids) {
    let definition = (await import(`../effects/${id}/definition.js`)).default
    if (typeof definition === 'function') definition = new definition()
    const dsl = agreementProgram({ namespace: id.split('/')[0], instance: definition })
    const surface = [...dsl.matchAll(/\brender\(\s*(o\d+)\s*\)/g)].at(-1)?.[1] ?? 'o0'
    programs.push({ id, dsl, surface })
}

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(undefined, root, process.env.SHADE_EFFECTS_DIR)
const browser = await launchShaderTestBrowser()

// Whether the compiled program has simulation state.
async function classify(page, dsl) {
    return page.evaluate(async dsl => {
        const r = window.renderer
        await r.compile(dsl)
        r.stop()
        await r.pipeline.whenAsyncInitsSettled()
        return r.pipeline.hasSimulation
    }, dsl)
}

// From resetSimulation(0), render loop times 0 to SIXTHS/6 at `fps` renders a
// second of a one-second loop, wrapped to [0, 1) as a looping host passes them.
// Returns the sha256 of the render surface at each sixth.
async function run(page, { dsl, surface }, fps) {
    return page.evaluate(async ({ dsl, surface, fps, sixths }) => {
        const r = window.renderer
        await r.compile(dsl)
        r.stop()
        await r.pipeline.whenAsyncInitsSettled()
        r.pipeline.resetSimulation(0)
        const samples = []
        for (let k = 0; k * 6 <= sixths * fps; k++) {
            await r.render((k / fps) % 1)
            if ((k * 6) % fps !== 0) continue
            await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
            const pixels = await r.pipeline.backend.readPixels(r.pipeline.surfaces.get(surface).read)
            const digest = await crypto.subtle.digest('SHA-256', pixels.data)
            samples.push(Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''))
        }
        return samples
    }, { dsl, surface, fps, sixths: SIXTHS })
}

let failures = 0
try {
    for (const backend of backends) {
        const page = await browser.newPage({ viewport: { width: size, height: size } })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => {
            if (isReadbackPerformanceWarning(message.type(), message.text())) return
            if (['error', 'warning'].includes(message.type())) errors.push(message.text())
        })
        try {
            await page.goto(`${baseUrl}/shaders/tests/blank.html`)
            await page.setContent(`<style>body{margin:0}canvas{display:block}</style><canvas width="${size}" height="${size}"></canvas>`)
            const actual = await page.evaluate(async ({ baseUrl, backend, size }) => {
                const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
                window.renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: size, height: size,
                    basePath: `${baseUrl}/shaders`, preferWebGPU: backend === 'webgpu' })
                const manifest = await renderer.loadManifest()
                await renderer.loadEffects(Object.keys(manifest))
                renderer.setLoopDuration(1)
                // Held notes, so roll draws and scrolls them.
                const midi = renderer.setMidiState()
                midi.channels[1].noteOn(48, 110, { time: 0, order: 1 })
                midi.channels[3].noteOn(67, 75, { time: 0, order: 2 })
                await renderer.compile('search synth\n\nnoise()\n  .write(o0)\n\nrender(o0)\n')
                return renderer.pipeline.backend.getName().toLowerCase()
            }, { baseUrl, backend, size })
            assert.equal(actual, backend, 'the requested backend must execute')
            const stateful = []
            for (const program of programs) {
                if (await classify(page, program.dsl)) stateful.push(program.id)
            }
            assert.deepEqual(stateful, STATEFUL.filter(id => ids.includes(id)), `${backend}: the stateful effects`)
            console.log(`PASS ${backend}: ${stateful.length} of ${ids.length} effects have simulation state, as STATEFUL lists`)
            for (const program of programs.filter(p => stateful.includes(p.id))) {
                const at60 = await run(page, program, 60)
                const again = await run(page, program, 60)
                const at30 = await run(page, program, 30)
                const at24 = await run(page, program, 24)
                const distinct = new Set(at60).size
                const problems = []
                if (at60.length !== SIXTHS + 1) problems.push(`${at60.length} samples`)
                if (JSON.stringify(again) !== JSON.stringify(at60)) problems.push('two runs differ')
                if (JSON.stringify(at30) !== JSON.stringify(at60)) problems.push('30 renders a second differ from 60')
                if (JSON.stringify(at24) !== JSON.stringify(at60)) problems.push('24 renders a second differ from 60')
                if (distinct < 2) problems.push('no change over its frames')
                if (problems.length) {
                    failures++
                    console.log(`FAIL ${program.id} (${backend}): ${problems.join('; ')}`)
                } else {
                    console.log(`PASS ${program.id} (${backend}): ${SIXTHS + 1} frames across the wrap equal run to run and at 60, 30 and 24 renders a second (${distinct} distinct)`)
                }
            }
            assert.deepEqual(errors, [], `${backend} errors`)
        } finally {
            await page.close()
        }
    }
} finally {
    await browser.close()
    await releaseServer()
}
assert.equal(failures, 0, `${failures} stateful effect runs failed`)
