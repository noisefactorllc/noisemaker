#!/usr/bin/env node
// Real GPU contract for particle source overrides and their inputTex fallback.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { checkDla } from './helpers/dla-lattice.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()
const captures = new Map()

try {
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width: 128, height: 128 } })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent('<link rel="icon" href="data:,"><canvas width="128" height="128"></canvas>')
        await page.evaluate(async ({ baseUrl, backend }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
            const renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: 128, height: 128,
                basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
            window.renderer = renderer
            await renderer.loadManifest()
            await renderer.loadEffects(['synth/solid', 'synth/noise', 'synth/gradient', 'render/pointsEmit', 'render/pointsRender',
                'render/pointsBillboardRender', 'points/heightGrid', 'flows/apertureInk',
                'points/flow', 'points/hydraulic', 'points/dla', 'points/physarum', 'points/life',
                'points/flock', 'points/physical', 'points/attractor', 'points/buddhabrot', 'points/lenia'])
            window.frame = async (dsl, effect, output) => {
                await renderer.compile(dsl)
                renderer.stop()
                await renderer.render(0)
                await renderer.pipeline.backend.waitForIdle?.()
                const pass = renderer.pipeline.graph.passes.find(p => p.effectFunc === effect && p.outputs?.[output])
                const surface = renderer.pipeline.surfaces.get(pass.outputs[output].slice(7))
                const pixels = await renderer.pipeline.backend.readPixels(surface.read)
                return { backend: renderer.pipeline.backend.getName().toLowerCase(), values: Array.from(pixels.data) }
            }
            // On a fresh renderer, render each [dsl, frames] phase in turn, recompiling
            // between phases as the host does when a control changes, and read the
            // agent colors after each phase.
            window.phases = async (phases, effect) => {
                const canvas = document.createElement('canvas')
                canvas.width = 128
                canvas.height = 128
                const fresh = new CanvasRenderer({ canvas, width: 128, height: 128,
                    basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                await fresh.loadManifest()
                await fresh.loadEffects(['synth/solid', 'synth/noise', 'render/pointsEmit', `points/${effect}`])
                let frame = 0
                const colors = []
                for (const [dsl, frames] of phases) {
                    await fresh.compile(dsl)
                    fresh.stop()
                    // One step of the fixed-step clock a frame (1 / 600 of a
                    // 10-second loop). A recompile is a start of the clock.
                    for (let i = 0; i < frames; i++) await fresh.render(frame++ / 600)
                    await fresh.pipeline.backend.waitForIdle?.()
                    const pass = fresh.pipeline.graph.passes.find(p => p.effectFunc === effect && p.outputs?.outRGBA)
                    const surface = fresh.pipeline.surfaces.get(pass.outputs.outRGBA.slice(7))
                    colors.push(Array.from((await fresh.pipeline.backend.readPixels(surface.read)).data))
                }
                await fresh.dispose()
                return colors
            }
        }, { baseUrl, backend })

        // Observe actual births independently of the shader's hash. The
        // warning, rise and stored pigment must survive the simulation wrap.
        const warnings = await page.evaluate(async baseUrl => {
            const { readRawRgbaTexture } = await import(baseUrl + '/shaders/src/runtime/point-resource.js')
            const r = window.renderer
            const results = []
            const probes = [
                { behavior: '', rise: 0, fall: 8 },
                { behavior: '.apertureInk(motion: 0, sourceMix: 0, diffuseTex: read(o1))', rise: 6, fall: 12 },
                { behavior: '.heightGrid(heightTex: read(o1), diffuseTex: read(o1), gridScale: 80, heightScale: 0)', rise: 6, fall: 0, grid: true },
            ]
            for (const renderer of ['pointsRender', 'pointsBillboardRender']) {
                const output = renderer === 'pointsBillboardRender'
                    ? 'pointSize: 1, shapeMode: circle, blendMode: alpha' : 'matteOpacity: 0'
                for (const { behavior, rise, fall, grid } of probes) {
                    const view = grid ? ', viewMode: ortho, rotation: vec3(90, 0, 0)' : ''
                    const scene = `search synth, render, points, flows
solid(color: #ffffff).write(o1)
solid(color: #ffffff).pointsEmit(stateSize: x64, layout: grid, seed: 21, depth: ${grid ? 1 : 0},
    attrition: 10, fadeIn: ${rise / 60}, fadeOut: ${fall / 60})${behavior}
 .${renderer}(density: 100, inputIntensity: 0, intensity: 0, ${output}${view}).write(o0)
render(o0)`
                    await r.compile(scene)
                    r.stop()
                    const p = r.pipeline
                    p.resetSimulation()
                    const owner = p.graph.passes.find(pass => pass.effectFunc === 'pointsEmit' && pass.outputs.outXYZ)
                    const read = async key => {
                        const id = p.surfaces.get(owner.outputs[key].slice(7)).read
                        return (await readRawRgbaTexture(p.backend, id)).data
                    }
                    const frames = []
                    for (let step = -12; step <= 20; step++) {
                        await r.render(((step + 600) % 600) / 600)
                        const positions = await read('outXYZ')
                        frames.push(positions.filter((_, i) => i % 4 === 3))
                    }
                    let births = 0, warnings = 0, rising = 0, overlaps = 0, missed = 0
                    const ages = new Uint32Array(frames[0].length).fill(rise)
                    for (let t = 0; t <= frames.length - Math.max(1, fall); t++) {
                        for (let i = 0; i < frames[t].length; i++) {
                            const marker = frames[t][i]
                            const born = marker > 1.5
                            if (born && t > 0) {
                                births++
                                ages[i] = 0
                            }
                            let lead = 1
                            while (lead < fall && frames[t + lead][i] <= 1.5) lead++
                            const x = fall ? lead / fall : 1
                            const y = rise ? Math.min(1, ++ages[i] / rise) : 1
                            const incoming = y < 0.5 ? 2 * y * y : 1 - 2 * (1 - y) ** 2
                            const outgoing = x * x * (3 - 2 * x)
                            if (lead < fall) warnings++
                            if (y < 1) rising++
                            if (lead < fall && y < 1) overlaps++
                            const expected = 0.5 + 0.5 * Math.min(incoming, outgoing) + Number(born)
                            if (Math.abs(marker - expected) > 0.000002 || !Number.isFinite(marker)) missed++
                        }
                    }
                    const light = async () => {
                        const { data } = await p.backend.readPixels(p.surfaces.get('o0').read)
                        let red = 0, alpha = 0
                        for (let i = 0; i < data.length; i += 4) {
                            red += data[i]
                            alpha += data[i + 3]
                        }
                        return { red, alpha }
                    }
                    const fading = await light()
                    const pigment = await read('outRGBA')
                    const step = 'step_' + owner.stepIndex
                    r.applyStepParameterValues({ [step]: { attrition: 0, fadeIn: 0, fadeOut: 0 } })
                    await r.render(21 / 600)
                    const steady = await read('outXYZ')
                    results.push({ renderer, behavior, rise, fall, births, warnings, rising, overlaps, missed, fading,
                        full: await light(), intact: pigment.every(value => value === (pigment instanceof Uint8Array ? 255 : 1)),
                        cleared: steady.every((v, i) => i % 4 !== 3 || v === 1) })
                }
            }
            return results
        }, baseUrl)
        for (const row of warnings) {
            const context = backend + ' ' + JSON.stringify(row)
            assert.ok(row.births > 0, context)
            assert.equal(row.warnings > row.births, row.fall > 0, context)
            assert.equal(row.rising > 0, row.rise > 0, context)
            assert.equal(row.overlaps > 0, Boolean(row.rise && row.fall), context)
            assert.equal(row.missed, 0, context)
            assert.ok(row.fading.red > 0 && row.fading.red < row.full.red, context)
            assert.equal(row.fading.red, row.fading.alpha, context)
            assert.equal(row.full.red, row.full.alpha, context)
            assert.ok(row.intact && row.cleared, context)
        }

        const dsl = ({ effect = '', params = '', render = false,
            source = 'solid(color: #ff0000)', chainSource = 'solid(color: #00ff00)' } = {}) => `search synth, render, points\n${source}.write(o1)\n${chainSource}.pointsEmit(stateSize: x64, layout: grid, resetState: true)${effect ? `.${effect}(${params})` : ''}${render ? '.pointsRender(density: 100, intensity: 0, inputIntensity: 0)' : ''}.write(o0)\nrender(o0)`
        const read = (program, effect, output) => page.evaluate(
            ({ program, effect, output }) => window.frame(program, effect, output), { program, effect, output })

        const defaultColor = await read(dsl(), 'pointsEmit', 'outRGBA')
        assert.equal(defaultColor.backend, backend)
        assert.deepEqual(defaultColor.values.slice(0, 4), [0, 255, 0, 255], `${backend}: emitter defaults to inputTex`)

        for (const effect of ['flow', 'hydraulic', 'dla', 'physarum', 'life',
            'flock', 'physical', 'attractor', 'buddhabrot', 'lenia']) {
            const chainSource = effect === 'flow' ? 'noise(seed: 2, colorMode: mono)' : 'solid(color: #00ff00)'
            const fallback = await read(dsl({ effect, chainSource }), effect, 'outRGBA')
            const none = await read(dsl({ effect, params: 'diffuseTex: none', chainSource }), effect, 'outRGBA')
            const named = await read(dsl({ effect, params: 'diffuseTex: read(o1)', chainSource }), effect, 'outRGBA')
            assert.deepEqual(none.values, fallback.values, `${backend}: ${effect} none preserves omitted particle color`)
            assert.notDeepEqual(named.values, fallback.values, `${backend}: ${effect} explicit diffuse changes particle color`)
            assert.ok(named.values.some((v, i) => i % 4 === 0 && v > named.values[i + 1]),
                `${backend}: ${effect} explicit diffuse produces red particles`)
        }

        const defaultFlow = await read(dsl({ effect: 'flow', params: 'inputWeight: 100', source: 'noise(seed: 7)', chainSource: 'noise(seed: 2)' }), 'flow', 'outXYZ')
        const namedFlow = await read(dsl({ effect: 'flow', params: 'inputWeight: 100, heightTex: read(o1)', source: 'noise(seed: 7)', chainSource: 'noise(seed: 2)' }), 'flow', 'outXYZ')
        const noneFlow = await read(dsl({ effect: 'flow', params: 'inputWeight: 100, heightTex: none', source: 'noise(seed: 7)', chainSource: 'noise(seed: 2)' }), 'flow', 'outXYZ')
        assert.deepEqual(noneFlow.values, defaultFlow.values, `${backend}: flow none preserves inputTex movement`)
        assert.notDeepEqual(defaultFlow.values, namedFlow.values, `${backend}: flow takes heightTex`)

        for (const { effect, surface, source } of [
            { effect: 'hydraulic', surface: 'heightTex', source: 'noise(seed: 1)' },
            { effect: 'dla', surface: 'heightTex' },
            { effect: 'physarum', surface: 'heightTex' }
        ]) {
            const options = { effect, params: 'inputWeight: 100', source }
            const fallback = await read(dsl(options), effect, 'outXYZ')
            const none = await read(dsl({ ...options, params: `inputWeight: 100, ${surface}: none` }), effect, 'outXYZ')
            const named = await read(dsl({ ...options, params: `inputWeight: 100, ${surface}: read(o1)` }), effect, 'outXYZ')
            assert.deepEqual(none.values, fallback.values, `${backend}: ${effect} none preserves inputTex movement`)
            assert.notDeepEqual(fallback.values, named.values, `${backend}: ${effect} takes ${surface}`)
        }

        // Setting a diffuse map back to none restores each agent's own color, exactly
        // as if no diffuse map had been selected. No resetState: agents keep living.
        const toggleProgram = (effect, diffuse) => `search synth, render, points\nsolid(color: #ff0000).write(o1)\nnoise(seed: 3, colorMode: rgb).pointsEmit(stateSize: x64).${effect}(diffuseTex: ${diffuse}).write(o0)\nrender(o0)`
        const redAgents = colors => colors.filter((v, i) => i % 4 === 0 && v === 255 && colors[i + 1] === 0 && colors[i + 2] === 0).length
        for (const effect of ['flow', 'hydraulic', 'dla', 'physarum', 'life', 'flock', 'physical', 'attractor', 'buddhabrot', 'lenia']) {
            const none = toggleProgram(effect, 'none')
            const control = await page.evaluate(({ phases, effect }) => window.phases(phases, effect),
                { phases: [[none, 20], [none, 20], [none, 20]], effect })
            const toggled = await page.evaluate(({ phases, effect }) => window.phases(phases, effect),
                { phases: [[none, 20], [toggleProgram(effect, 'read(o1)'), 20], [none, 20]], effect })
            assert.notDeepEqual(toggled[1], control[1], `${backend}: ${effect} diffuse recolors agents`)
            assert.deepEqual(toggled[2], control[2], `${backend}: ${effect} none restores every agent's own color`)
            assert.equal(redAgents(toggled[2]), 0, `${backend}: ${effect} keeps no diffuse color after none`)
        }

        // Colliding inputTex and diffuseTex color: when a living agent carries a
        // diffuse color that matches inputTex at its position, baseColor() must keep
        // the agent's original birth color instead of mistaking it for a respawn.
        // Conversely, an actual respawn while diffuseTex is active must record the
        // new birth color and restore it when diffuseTex returns to none.
        const collideProgram = (effect, inputColor, diffuse, emitExtra = '') => {
            const heightSetup = effect === 'flow' ? 'noise(seed: 1).write(o2)\n' : ''
            const heightArg = effect === 'flow' ? 'heightTex: read(o2), ' : ''
            return `search synth, render, points\nsolid(color: #ff0000).write(o1)\n${heightSetup}solid(color: ${inputColor}).pointsEmit(stateSize: x64, layout: grid, attrition: 0${emitExtra}).${effect}(${heightArg}diffuseTex: ${diffuse}).write(o0)\nrender(o0)`
        }
        const greenAgents = colors => colors.filter((v, i) => i % 4 === 0 && v === 0 && colors[i + 1] === 255 && colors[i + 2] === 0).length
        const blueAgents = colors => colors.filter((v, i) => i % 4 === 0 && v === 0 && colors[i + 1] === 0 && colors[i + 2] === 255).length
        for (const effect of ['flow', 'hydraulic', 'dla', 'physarum', 'life', 'flock', 'physical', 'lenia']) {
            const p1 = collideProgram(effect, '#00ff00', 'none')
            const p2None = collideProgram(effect, '#ff0000', 'none')
            const p2Diffuse = collideProgram(effect, '#ff0000', 'read(o1)')
            const control = await page.evaluate(({ phases, effect }) => window.phases(phases, effect),
                { phases: [[p1, 5], [p2None, 5], [p2None, 5]], effect })
            const toggled = await page.evaluate(({ phases, effect }) => window.phases(phases, effect),
                { phases: [[p1, 5], [p2Diffuse, 5], [p2None, 5]], effect })
            assert.notDeepEqual(toggled[1], control[1], `${backend}: ${effect} colliding diffuse recolors agents`)
            assert.deepEqual(toggled[2], control[2], `${backend}: ${effect} colliding diffuse preserves every living agent's birth color`)
            assert.ok(greenAgents(toggled[2]) > 0, `${backend}: ${effect} keeps green birth color after colliding #ff0000 diffuse`)

            const p2Respawn = collideProgram(effect, '#0000ff', 'read(o1)', ', resetState: true')
            const p3AfterRespawn = collideProgram(effect, '#0000ff', 'none')
            const respawned = await page.evaluate(({ phases, effect }) => window.phases(phases, effect),
                { phases: [[p1, 3], [p2Respawn, 2], [p3AfterRespawn, 3]], effect })
            assert.ok(redAgents(respawned[1]) > 0, `${backend}: ${effect} shows diffuse color while active during respawn`)
            assert.ok(blueAgents(respawned[2]) > 0, `${backend}: ${effect} restores new respawn birth color after diffuse returns to none`)
            assert.equal(greenAgents(respawned[2]), 0, `${backend}: ${effect} drops pre-respawn birth color after respawn during diffuse`)
        }

        const flowGreenChain = 'gradient(type: linear, colorCount: 2, color1: #004000, color2: #00ff00)'
        await read(dsl({ effect: 'flow', chainSource: flowGreenChain, render: true }), 'flow', 'outRGBA')
        const defaultPixels = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data
        await read(dsl({ effect: 'flow', params: 'diffuseTex: read(o1)', chainSource: flowGreenChain, render: true }), 'flow', 'outRGBA')
        const namedPixels = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data
        let green = 0, red = 0, wrongDefault = 0, wrongNamed = 0
        for (let i = 0; i < defaultPixels.length; i += 4) {
            if (defaultPixels[i + 1] > defaultPixels[i] + 20 && defaultPixels[i + 3] > 0) green++
            if (namedPixels[i] > namedPixels[i + 1] + 20 && namedPixels[i + 3] > 0) red++
            if (defaultPixels[i] > defaultPixels[i + 1] + 20 && defaultPixels[i + 3] > 0) wrongDefault++
            if (namedPixels[i + 1] > namedPixels[i] + 20 && namedPixels[i + 3] > 0) wrongNamed++
        }
        assert.ok(green > 0, `${backend}: fallback color is visible on rendered particles`)
        assert.ok(red > 0, `${backend}: named diffuse color is visible on rendered particles`)
        assert.equal(wrongDefault, 0, `${backend}: fallback render has no red particles`)
        assert.equal(wrongNamed, 0, `${backend}: named diffuse render has no green particles`)
        for (const [name, pixels] of [['fallback', defaultPixels], ['diffuse', namedPixels]]) {
            if (backend === 'webgl2') captures.set(name, pixels)
            else {
                const reference = captures.get(name)
                let mismatch = 0
                for (let i = 0; i < pixels.length; i++) if (pixels[i] !== reference[i]) mismatch++
                assert.equal(mismatch, 0, `${name}: WebGL2 and WebGPU rendered pixels match`)
            }
        }
        assert.deepEqual(errors, [], `${backend}: clean browser console`)
        console.log(`PASS ${backend}: particle source fallbacks, overrides, and visible color`)

        // --- Surfaces set on render/pointsEmit alone reach every behavior and both renderers ---
        const emitDsl = ({ emitParams = '', effect = '', params = '', rendererName = '',
            source = 'solid(color: #ff0000)', chainSource = 'solid(color: #00ff00)' } = {}) => {
            const ep = emitParams ? `, ${emitParams}` : ''
            const renderStep = rendererName === 'pointsBillboardRender'
                ? '.pointsBillboardRender(density: 100, intensity: 0, inputIntensity: 0, pointSize: 12, depositOpacity: 100)'
                : rendererName === 'pointsRender'
                    ? '.pointsRender(density: 100, intensity: 0, inputIntensity: 0)'
                    : ''
            return `search synth, render, points\n${source}.write(o1)\n${chainSource}.pointsEmit(stateSize: x64, layout: grid, resetState: true${ep})${effect ? `.${effect}(${params})` : ''}${renderStep}.write(o0)\nrender(o0)`
        }

        // 1. pointsEmit(diffuseTex: read(o1)) alone sets outRGBA and reaches both renderers with no behavior
        const emitRed = await read(emitDsl({ emitParams: 'diffuseTex: read(o1)' }), 'pointsEmit', 'outRGBA')
        assert.deepEqual(emitRed.values.slice(0, 4), [255, 0, 0, 255], `${backend}: pointsEmit(diffuseTex:) spawns red particles`)

        for (const rendererName of ['pointsRender', 'pointsBillboardRender']) {
            await read(emitDsl({ emitParams: 'diffuseTex: read(o1)', rendererName }), 'pointsEmit', 'outRGBA')
            const img = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data
            let rCount = 0, gCount = 0
            for (let i = 0; i < img.length; i += 4) {
                if (img[i] > img[i + 1] + 20 && img[i + 3] > 0) rCount++
                if (img[i + 1] > img[i] + 20 && img[i + 3] > 0) gCount++
            }
            assert.ok(rCount > 0, `${backend}: pointsEmit(diffuseTex:) reaches ${rendererName} directly`)
            assert.equal(gCount, 0, `${backend}: ${rendererName} shows no chained green when pointsEmit sets red diffuseTex`)
        }

        // 2. pointsEmit(diffuseTex: read(o1)) alone reaches all 11 behaviors
        for (const effect of ['heightGrid', 'flow', 'hydraulic', 'dla', 'physarum', 'life',
            'flock', 'physical', 'attractor', 'buddhabrot', 'lenia']) {
            const chainSource = effect === 'flow' ? 'noise(seed: 2, colorMode: mono)' : 'solid(color: #00ff00)'
            const unsetRes = await read(emitDsl({ effect, chainSource }), effect, 'outRGBA')
            const emitSetRes = await read(emitDsl({ emitParams: 'diffuseTex: read(o1)', effect, chainSource }), effect, 'outRGBA')
            assert.notDeepEqual(emitSetRes.values, unsetRes.values, `${backend}: pointsEmit(diffuseTex:) changes ${effect} outRGBA`)
            assert.ok(emitSetRes.values.some((v, i) => i % 4 === 0 && v > emitSetRes.values[i + 1]),
                `${backend}: pointsEmit(diffuseTex:) produces red particles in ${effect}`)
        }

        // 3. pointsEmit(heightTex: read(o1)) alone reaches all 5 height behaviors
        for (const { effect, params, source, chainSource } of [
            { effect: 'flow', params: 'inputWeight: 100', source: 'noise(seed: 7)', chainSource: 'noise(seed: 2)' },
            { effect: 'hydraulic', params: 'inputWeight: 100', source: 'noise(seed: 1)' },
            { effect: 'dla', params: 'inputWeight: 100', source: 'solid(color: #ff0000)' },
            { effect: 'physarum', params: 'inputWeight: 100', source: 'solid(color: #ff0000)' },
            { effect: 'heightGrid', params: 'heightScale: 1', source: 'solid(color: #404040)' },
        ]) {
            const unsetPos = await read(emitDsl({ effect, params, source, chainSource }), effect, 'outXYZ')
            const setPos = await read(emitDsl({ emitParams: 'heightTex: read(o1)', effect, params, source, chainSource }), effect, 'outXYZ')
            assert.notDeepEqual(setPos.values, unsetPos.values, `${backend}: pointsEmit(heightTex:) reaches ${effect}`)
            if (effect === 'heightGrid') {
                // Keep elevation inside (0, 1) so readPixels does not clamp outXYZ.y:
                // chained #00ff00 luma is ~0.7152 (byte ~182); heightTex #404040 is ~0.251 (byte ~64).
                assert.ok(Math.abs(unsetPos.values[1] - 182) <= 2,
                    `${backend}: heightGrid unset outXYZ.y reflects chained #00ff00 luma (got ${unsetPos.values[1]})`)
                assert.ok(Math.abs(setPos.values[1] - 64) <= 2,
                    `${backend}: heightGrid set outXYZ.y reflects pointsEmit heightTex #404040 luma (got ${setPos.values[1]})`)
            }
        }

        // 4. Inline surface subchains on pointsEmit render cleanly through downstream flow + pointsRender
        await read(
            `search synth, render, points\n${flowGreenChain}.pointsEmit(stateSize: x64, layout: grid, resetState: true, heightTex: noise(seed: 1), diffuseTex: solid(color: #ff0000)).flow(inputWeight: 100).pointsRender(density: 100, intensity: 0, inputIntensity: 0).write(o0)\nrender(o0)`,
            'flow', 'outRGBA'
        )
        const inlineImg = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data
        let inlineRed = 0, inlineGreen = 0
        for (let i = 0; i < inlineImg.length; i += 4) {
            if (inlineImg[i] > inlineImg[i + 1] + 20 && inlineImg[i + 3] > 0) inlineRed++
            if (inlineImg[i + 1] > inlineImg[i] + 20 && inlineImg[i + 3] > 0) inlineGreen++
        }
        assert.ok(inlineRed > 0 && inlineGreen === 0, `${backend}: inline emitter surfaces render red particles`)

        // 5. 3-phase toggle on pointsEmit(diffuseTex: none -> read(o1) -> none) restores agent color without resetState
        const emitToggle = (effect, diffuse) => `search synth, render, points\nsolid(color: #ff0000).write(o1)\nnoise(seed: 3, colorMode: rgb).pointsEmit(stateSize: x64, diffuseTex: ${diffuse}).${effect}().write(o0)\nrender(o0)`
        for (const effect of ['flow', 'flock', 'life']) {
            const none = emitToggle(effect, 'none')
            const control = await page.evaluate(({ phases, effect }) => window.phases(phases, effect),
                { phases: [[none, 20], [none, 20], [none, 20]], effect })
            const toggled = await page.evaluate(({ phases, effect }) => window.phases(phases, effect),
                { phases: [[none, 20], [emitToggle(effect, 'read(o1)'), 20], [none, 20]], effect })
            assert.notDeepEqual(toggled[1], control[1], `${backend}: pointsEmit(diffuseTex:) recolors ${effect}`)
            assert.deepEqual(toggled[2], control[2], `${backend}: pointsEmit(diffuseTex: none) restores ${effect} color`)
            assert.equal(redAgents(toggled[2]), 0, `${backend}: ${effect} keeps no emitter diffuse color after none`)
        }

        // 6. Second pointsEmit in one program does not inherit the first emitter's diffuseTex
        const multiDsl = [
            'search synth, render, points',
            'solid(color: #ff0000).write(o1)',
            'noise(seed: 2).pointsEmit(stateSize: x64, layout: grid, resetState: true, diffuseTex: read(o1)).flow().write(o2)',
            'solid(color: #00ff00).pointsEmit(stateSize: x64, layout: grid, resetState: true).flock().write(o0)',
            'render(o0)',
        ].join('\n')
        const secondEmitterFlock = await read(multiDsl, 'flock', 'outRGBA')
        assert.deepEqual(secondEmitterFlock.values.slice(0, 4), [0, 255, 0, 255],
            `${backend}: second emitter keeps chained green instead of leaking first emitter's red diffuseTex`)

        // 7. points/life color timing: unset diffuseTex (useTypeColor: false) holds birth color across frames
        //    as particles move, while explicit diffuseTex re-samples every frame.
        const lifeTiming = await page.evaluate(async ({ baseUrl, backend }) => {
            const runLife = async (dsl) => {
                const canvas = document.createElement('canvas')
                canvas.width = 128
                canvas.height = 128
                const fresh = new (await import(`${baseUrl}/shaders/src/renderer/canvas.js`)).CanvasRenderer({
                    canvas,
                    width: 128,
                    height: 128,
                    basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`,
                    preferWebGPU: backend === 'webgpu',
                })
                await fresh.loadManifest()
                await fresh.loadEffects(['synth/solid', 'synth/noise', 'render/pointsEmit', 'points/life'])
                await fresh.compile(dsl)
                fresh.stop()
                await fresh.render(0)
                await fresh.pipeline.backend.waitForIdle?.()
                const pass = fresh.pipeline.graph.passes.find(p => p.effectFunc === 'life' && p.outputs?.outRGBA)
                const xyzSurf = fresh.pipeline.surfaces.get(pass.outputs.outXYZ.slice(7))
                const rgbaSurf = fresh.pipeline.surfaces.get(pass.outputs.outRGBA.slice(7))
                const xyz0 = Array.from((await fresh.pipeline.backend.readPixels(xyzSurf.read)).data)
                const rgba0 = Array.from((await fresh.pipeline.backend.readPixels(rgbaSurf.read)).data)
                for (let f = 1; f <= 20; f++) await fresh.render(f / 600)
                await fresh.pipeline.backend.waitForIdle?.()
                const xyz20 = Array.from((await fresh.pipeline.backend.readPixels(xyzSurf.read)).data)
                const rgba20 = Array.from((await fresh.pipeline.backend.readPixels(rgbaSurf.read)).data)
                await fresh.dispose()
                return { xyz0, rgba0, xyz20, rgba20 }
            }
            const unsetDsl = [
                'search synth, render, points',
                'noise(seed: 3, colorMode: rgb).pointsEmit(stateSize: x64, layout: grid, attrition: 0).life(useTypeColor: false, maxSpeed: 0.01).write(o0)',
                'render(o0)',
            ].join('\n')
            const setDsl = [
                'search synth, render, points',
                'noise(seed: 3, colorMode: rgb).write(o1)',
                'solid(color: #00ff00).pointsEmit(stateSize: x64, layout: grid, attrition: 0).life(diffuseTex: read(o1), useTypeColor: false, maxSpeed: 0.01).write(o0)',
                'render(o0)',
            ].join('\n')
            return { unset: await runLife(unsetDsl), explicit: await runLife(setDsl) }
        }, { baseUrl, backend })

        assert.notDeepEqual(lifeTiming.unset.xyz20, lifeTiming.unset.xyz0,
            `${backend}: life particles move across 20 frames with diffuseTex unset`)
        assert.deepEqual(lifeTiming.unset.rgba20, lifeTiming.unset.rgba0,
            `${backend}: life holds birth color across frames when diffuseTex is unset and useTypeColor is false`)
        assert.notDeepEqual(lifeTiming.explicit.xyz20, lifeTiming.explicit.xyz0,
            `${backend}: life particles move across 20 frames with explicit diffuseTex`)
        assert.notDeepEqual(lifeTiming.explicit.rgba20, lifeTiming.explicit.rgba0,
            `${backend}: life re-samples explicit diffuseTex every frame as particles move`)

        // Read float state directly. Display readback clips negative depths,
        // negative velocity and the birth marker.
        const motion = await page.evaluate(async baseUrl => {
            const { readRawRgbaTexture } = await import(baseUrl + '/shaders/src/runtime/point-resource.js')
            const r = window.renderer
            const results = []
            for (const behavior of ['flow', 'flock', 'life', 'physical', 'physarum', 'hydraulic', 'lenia', 'dla']) {
                // Run a full lattice population for the volume-motion probe.
                const params = behavior === 'physical' ? 'gravity: 0, wander: 1' : behavior === 'dla' ? 'density: 1' : ''
                const dsl = `search synth, render, points
noise(seed: 5, speed: 0).pointsEmit(stateSize: x64, layout: random, depth: 0.8, seed: 34, resetState: true)
 .${behavior}(${params}).pointsRender(viewMode: perspective).write(o0)
render(o0)`
                await r.compile(dsl)
                r.stop()
                const p = r.pipeline
                const owner = p.graph.passes.find(pass => pass.effectFunc === 'pointsEmit' && pass.outputs.outXYZ)
                const read = async key => {
                    const id = p.surfaces.get(owner.outputs[key].slice(7)).read
                    return (await readRawRgbaTexture(p.backend, id)).data
                }
                await r.render(0)
                const born = await read('outXYZ')
                const initial = await read('outVel')
                const step = 'step_' + owner.stepIndex
                r.applyStepParameterValues({ [step]: { resetState: false } })
                for (let i = 1; i <= 6; i++) await r.render(i / 600)
                const moved = await read('outXYZ')
                const velocity = await read('outVel')
                let valid = 0, near = 0, far = 0, moving = 0, bad = 0
                for (let i = 0; i < moved.length; i += 4) {
                    if (born[i + 3] !== 2 || moved[i + 3] !== 1 || initial[i + 3] !== velocity[i + 3]) continue
                    valid++
                    if (moved[i + 2] > 0.15) near++
                    if (moved[i + 2] < -0.15) far++
                    if (Math.abs(moved[i + 2] - born[i + 2]) > 1e-6 && Math.abs(velocity[i + 2]) > 1e-6) moving++
                    if (!Number.isFinite(velocity[i] + velocity[i + 1] + velocity[i + 2] +
                        moved[i] + moved[i + 1] + moved[i + 2]) || Math.abs(moved[i + 2]) > 0.40001) bad++
                }
                r.applyStepParameterValues({ [step]: { depth: 0, resetState: true } })
                await r.render(7 / 600)
                const flat = await read('outXYZ')
                const flatV = await read('outVel')
                let leaks = 0
                for (let i = 2; i < flat.length; i += 4) {
                    if (flat[i] !== 0 || flatV[i] !== 0) leaks++
                }
                results.push({ behavior, valid, near, far, moving, bad, leaks })
            }
            return results
        }, baseUrl)
        for (const row of motion) {
            const context = backend + ' ' + JSON.stringify(row)
            assert.ok(row.valid > 1000 && row.near > 100 && row.far > 100, 'insufficient surviving volume ' + context)
            assert.ok(row.moving > 100, 'no sustained Z motion ' + context)
            assert.equal(row.bad, 0, 'non-finite or out-of-domain state ' + context)
            assert.equal(row.leaks, 0, 'planar reset leaked depth or a private attribute ' + context)
        }

        // A seek with several due ticks and single-tick playback must leave
        // identical particle state, including the next frame with trails on.
        const mismatch = await page.evaluate(async ({ baseUrl, backend }) => {
            const { CanvasRenderer } = await import(baseUrl + '/shaders/src/renderer/canvas.js')
            const { readRawRgbaTexture } = await import(baseUrl + '/shaders/src/runtime/point-resource.js')
            const capture = async (behavior, renderer, everyTick, releaseAttrition) => {
                const canvas = document.createElement('canvas')
                canvas.width = 128
                canvas.height = 96
                const r = new CanvasRenderer({ canvas, width: canvas.width, height: canvas.height,
                    basePath: baseUrl, useBundles: true, bundlePath: baseUrl + '/effects', preferWebGPU: backend === 'webgpu' })
                try {
                    await r.loadManifest()
                    await r.loadEffects(['synth/noise', 'render/pointsEmit', 'render/' + renderer, 'points/' + behavior])
                    const args = renderer === 'pointsRender' ? '' : ', blendMode: alpha, aperture: 8'
                    await r.compile(`search synth, points, render
noise(seed: 7, speed: 1).pointsEmit(stateSize: x64, depth: 0.8, layout: ring${releaseAttrition ? ', attrition: 10, fadeIn: 0.1' : ''}).${behavior}()
  .${renderer}(viewMode: perspective, intensity: 0${args}).write(o0)
render(o0)`)
                    r.stop()
                    const p = r.pipeline
                    const owner = p.graph.passes.find(q => q.effectFunc === 'pointsEmit' && q.outputs.outXYZ)
                    const step = p.graph.passes.find(q => q.effectFunc === renderer).stepIndex
                    const frames = []
                    await r.render(0)
                    for (let i = 1; i <= 12; i++) {
                        if (i === 1 && releaseAttrition) {
                            r.applyStepParameterValues({ ['step_' + owner.stepIndex]: { attrition: 0 } })
                        }
                        if (i === 7) r.applyStepParameterValues({ ['step_' + step]: { intensity: 65 } })
                        if (everyTick || i % 6 === 0) await r.render(i / 600)
                        if (i % 6) continue
                        for (const key of ['outXYZ', 'outVel', 'outRGBA']) {
                            const target = p.surfaces.get(owner.outputs[key].slice(7)).read
                            frames.push((await readRawRgbaTexture(p.backend, target)).data.slice())
                        }
                        frames.push((await p.backend.readPixels(p.surfaces.get('o0').read)).data.slice())
                    }
                    return frames
                } finally {
                    await r.dispose()
                }
            }
            const issues = []
            for (const renderer of ['pointsRender', 'pointsBillboardRender']) {
                for (const [behavior, releaseAttrition] of [['heightGrid', false], ['heightGrid', true], ['flow', false]]) {
                    const ref = await capture(behavior, renderer, true, releaseAttrition)
                    const fast = await capture(behavior, renderer, false, releaseAttrition)
                    for (let i = 0; i < ref.length; i++) {
                        if (ref[i].some((v, j) => v !== fast[i][j])) issues.push({ renderer, behavior, releaseAttrition, buffer: i })
                    }
                }
            }
            return issues
        }, { baseUrl, backend })
        assert.deepEqual(mismatch, [], backend + ': catch-up state and pixels agree with single steps')

        // Compare the projected particle stream to explicit Python-style
        // contact sets, including simultaneous arrivals and grouped ticks.
        await checkDla(page, baseUrl, backend)

        // An inertial modifier may change the velocity, but must not
        // integrate a previous solver's displacement a second time.
        const differences = await page.evaluate(async baseUrl => {
            const { readRawRgbaTexture } = await import(baseUrl + '/shaders/src/runtime/point-resource.js')
            const r = window.renderer
            const deltas = []
            const physical = '.physical(energy: 0, gravity: 0, wander: 0, wind: 0, drag: 0)'
            const flow = 'flow(stride: 5, strideDeviation: 0)'
            const flock = '.flock(maxSpeed: 10, alignment: 0, separation: 0, cohesion: 0, noiseWeight: 0)'
            const hydraulic = '.hydraulic(inputWeight: 0)'
            const active = '.physical(wind: 0.04, drag: 0.2)'
            const mapped = 'physical(wind: 0.04, drag: 0.2, diffuseTex: read(o2))'
            const comparisons = [
                ['flow(stride: 81)', physical], ['flock()', physical],
                ['heightGrid(gridScale: 80)', physical], ['attractor()', physical],
                [flow, flock],
                [flow, '.life(maxSpeed: 0.01, attractionScale: 0, repulsionScale: 0, friction: 0)'],
                [flow, hydraulic],
                ['attractor()', physical + flock],
                ['attractor()', flock + hydraulic],
                ['attractor()' + active, hydraulic],
                ['flow(stride: 10).pointsRender()', physical + hydraulic]
            ].map(([writer, neutral]) => [writer, writer + neutral])
            comparisons.push(['flow(stride: 30).' + mapped, mapped + '.flow(stride: 30)', true])
            for (const [left, right, pigment] of comparisons) {
                const source = 'noise(seed: 3).pointsEmit(stateSize: x64, depth: 0.25, seed: 41, resetState: false).'
                await r.compile([
                    'search synth, render, points',
                    'noise(seed: 9).write(o2)',
                    source + left + '.pointsRender().write(o1)',
                    source + right + '.pointsRender().write(o0)',
                    'render(o0)'
                ].join('\n'))
                r.stop()
                const p = r.pipeline
                p.resetSimulation()
                for (let tick = 0; tick < 8; tick++) await r.render(tick / 600)
                const emitters = p.graph.passes.filter(pass => pass.effectFunc === 'pointsEmit' && pass.outputs.outXYZ)
                for (const key of pigment ? ['outXYZ', 'outVel', 'outRGBA'] : ['outXYZ', 'outVel']) {
                    const states = []
                    for (const emitter of emitters) {
                        const id = p.surfaces.get(emitter.outputs[key].slice(7)).read
                        states.push((await readRawRgbaTexture(p.backend, id)).data)
                    }
                    let maxDelta = 0
                    for (let i = 0; i < states[0].length; i++) {
                        maxDelta = Math.max(maxDelta, Math.abs(states[1][i] - states[0][i]))
                    }
                    if (maxDelta !== 0) deltas.push({ left, right, key, maxDelta })
                }
            }
            return deltas
        }, baseUrl)
        assert.deepEqual(differences, [], backend + ': motion groups must preserve prior displacement and sample the same diffuse coordinates')

        // Isolate force balance from texture sampling. With these controls
        // the terminal wind and the flow field have perpendicular headings.
        const equilibrium = await page.evaluate(async baseUrl => {
            const { readRawRgbaTexture } = await import(baseUrl + '/shaders/src/runtime/point-resource.js')
            const r = window.renderer
            const wind = strength => `physical(wind: ${strength}, gravity: 0, energy: 0.5, drag: 0.2, deviation: 0, wander: 0)`
            const flow = 'flow(behavior: 0, kink: 0, stride: 1, strideDeviation: 0)'
            const east = wind(0.04)
            const west = wind(-0.04)
            const chains = [[east, west], [west, east], [east, flow], [flow, east], [east, flow, west], [west, east, flow], [east, east]]
            await r.compile([
                'search synth, render, points',
                ...chains.map((ops, i) => `solid(color: #ffffff).pointsEmit(_id: "balance${i}", stateSize: x64, layout: grid, seed: 47).` +
                    ops.join('.') + '.pointsRender().write(o' + i + ')'),
                'render(o0)'
            ].join('\n'))
            r.stop()
            const p = r.pipeline
            const emitters = p.graph.passes.filter(pass => pass.effectFunc === 'pointsEmit' && pass.outputs.outXYZ)
            async function sample() {
                const states = []
                for (const emitter of emitters) {
                    const data = []
                    for (const key of ['outXYZ', 'outVel']) {
                        const id = p.surfaces.get(emitter.outputs[key].slice(7)).read
                        const { data: values } = await readRawRgbaTexture(p.backend, id)
                        if (!values.every(Number.isFinite)) throw new Error('Non-finite shared particle state')
                        const i = 4 * (32 * 64 + 32)
                        data.push(...values.slice(i, i + 4))
                    }
                    states.push(data)
                }
                return states
            }
            await r.render(0)
            const start = await sample()
            for (let tick = 1; tick <= 48; tick++) await r.render(tick / 600)
            const end = await sample()
            const edits = {}
            for (const pass of p.graph.passes) {
                if (pass.effectFunc === 'physical') edits['step_' + pass.stepIndex] = { energy: 0, drag: 0 }
            }
            r.applyStepParameterValues(edits)
            await r.render(49 / 600)
            return { start, end, released: await sample() }
        }, baseUrl)
        for (const samples of [equilibrium.start, equilibrium.end]) {
            assert.equal(samples.length, 7)
            for (const i of [0, 2, 4]) {
                for (const [j, value] of samples[i].entries()) {
                    assert.ok(Math.abs(value - samples[i + 1][j]) < 1e-5,
                        `${backend}: changing force order changed particle channel ${j} in pair ${i}`)
                }
            }
            assert.ok(Math.abs(samples[0][4]) < 1e-6, backend + ': opposing winds cancel')
            assert.ok(Math.abs(samples[4][4]) < 1e-6 && samples[4][5] > 0, backend + ': all contributors participate')
        }
        const [, , mixed] = equilibrium.end
        assert.ok(Math.abs(mixed[4] - 0.024) < 0.001 && Math.abs(mixed[5] - 0.0234375) < 0.001,
            backend + ': wind and flow each supply half their terminal velocity')
        for (const released of equilibrium.released.slice(2, 6)) {
            assert.ok(Math.abs(released[4]) < 1e-6 && Math.abs(released[5] - 0.046875) < 1e-6,
                backend + ': disabling wind and drag restores the full field on the next step')
        }
        const before = equilibrium.end[6]
        const after = equilibrium.released[6]
        assert.ok(Math.abs(before[4] - 0.048) < 1e-5 && Math.abs(after[0] - before[0] - before[4] / 60) < 1e-6,
            backend + ': identical winds integrate once and coast when both forces are disabled')

        // Changing the order must not change which positions are sensed by
        // neighbors or where feedback is deposited on subsequent ticks.
        const differencesByPair = await page.evaluate(async baseUrl => {
            const { readRawRgbaTexture } = await import(baseUrl + '/shaders/src/runtime/point-resource.js')
            const r = window.renderer
            const results = []
            for (const [a, b, depth, prior = ''] of [
                ['flow()', 'hydraulic()', 0],
                ['flow()', 'lenia(muG: 1, sigmaG: 0.01, repulsion: 0, depositAmount: 0.1)', 0],
                ['flock()', 'life(matrixSeed: 42)', 0.8],
                ['physarum()', 'lenia()', 0.8],
                ['life(matrixSeed: 42)', 'lenia()', 0],
                ['life(matrixSeed: 42)', 'lenia()', 0.8],
                ['life(matrixSeed: 42)', 'lenia()', 0, 'flow(stride: 5).pointsRender().'],
                ['flow()', 'physarum()', 0],
            ]) {
                const chains = [a, b, a + '.' + b, b + '.' + a]
                await r.compile([
                    'search synth, render, points',
                    ...chains.map((ops, i) => `noise(seed: 2).pointsEmit(stateSize: x64, seed: 19, depth: ${depth}).${prior}${ops}.pointsRender().write(o${i})`),
                    'render(o0)'
                ].join('\n'))
                r.stop()
                const p = r.pipeline
                p.resetSimulation(0)
                const emitters = p.graph.passes.filter(pass => pass.effectFunc === 'pointsEmit' && pass.outputs.outXYZ)
                const read = async (index, key) => {
                    const surface = p.surfaces.get(emitters[index].outputs[key].slice(7))
                    return (await readRawRgbaTexture(p.backend, surface.read)).data
                }
                await r.render(0)
                const mixed = await read(2, 'outVel')
                if (b.startsWith('lenia(muG:')) {
                    const solo = await read(0, 'outVel')
                    const quiet = await read(1, 'outVel')
                    if (quiet.some((v, j) => j % 4 !== 3 && v !== 0)) results.push([a, b, 'expected flat field'])
                    if (mixed.some((v, j) => v !== solo[j])) results.push([a, b, 'flat density suppressed flow'])
                    continue
                }
                for (const i of [0, 1]) {
                    const solo = await read(i, 'outVel')
                    if (!mixed.some((value, j) => Math.abs(value - solo[j]) > 1e-5)) {
                        results.push([a, b, 'ignored behavior', chains[1 - i]])
                    }
                }
                if (a.startsWith('life(') && b === 'lenia()') {
                    const origin = await read(0, 'outXYZ')
                    const life = await read(0, 'outVel')
                    const combined = await read(2, 'outXYZ')
                    // Recover the common tick origin from the standalone Life step.
                    // Density adds travel without amplifying carried momentum.
                    let travel = 0
                    let momentum = 0
                    let drift = 0
                    let dx
                    for (let j = 0; j < mixed.length; j++) {
                        if (j % 4 === 3 || (j % 4 === 2 && !depth)) continue
                        const period = j % 4 === 2 ? depth : 1
                        const d = combined[j] - origin[j] + life[j] / 60
                        const step = (d - Math.round(d / period) * period) * 60
                        if (j % 4 === 0) dx = step
                        if (j % 4 === 1) drift = Math.max(drift, Math.abs(dx * mixed[j] - step * mixed[j - 1]))
                        travel += step ** 2
                        momentum += mixed[j] ** 2
                    }
                    // A previous writer's displacement must cancel before the
                    // combined velocity sets the direction of travel.
                    if (!(drift < 1e-4)) results.push([prior, a, b, 'lateral drift', drift])
                    const ratio = Math.sqrt(travel / momentum)
                    if (!(ratio > 1.1 && ratio <= Math.SQRT2 + 0.001)) results.push([a, b, 'density travel', ratio])
                }
                for (let tick = 1; tick <= 8; tick++) await r.render(tick / 600)
                for (const key of ['outXYZ', 'outVel']) {
                    const ab = await read(2, key)
                    const ba = await read(3, key)
                    const index = ab.findIndex((value, j) => !(Math.abs(value - ba[j]) < 1e-5))
                    if (index !== -1) results.push([a, b, key, index, ab[index], ba[index]])
                }
            }
            return results
        }, baseUrl)
        assert.deepEqual(differencesByPair, [], backend + ': mixed behaviors use the same tick origin and retained state')

        // Changing only the long axis must not stretch a world-space flock.
        const aspect = await page.evaluate(async ({ baseUrl, backend }) => {
            const { CanvasRenderer } = await import(baseUrl + '/shaders/src/renderer/canvas.js')
            const { readRawRgbaTexture } = await import(baseUrl + '/shaders/src/runtime/point-resource.js')
            async function capture(width) {
                const canvas = document.createElement('canvas')
                canvas.width = width
                canvas.height = 96
                const r = new CanvasRenderer({ canvas, width, height: 96,
                    basePath: baseUrl, useBundles: true, bundlePath: baseUrl + '/effects', preferWebGPU: backend === 'webgpu' })
                try {
                    await r.loadManifest()
                    await r.loadEffects(['synth/noise', 'render/pointsEmit', 'points/flock', 'render/pointsRender'])
                    await r.compile(`search synth, points, render
noise(seed: 7).pointsEmit(stateSize: x64, depth: 0.86, seed: 31).flock().pointsRender().write(o0)
render(o0)`)
                    r.stop()
                    for (let tick = 0; tick < 3; tick++) await r.render(tick / 600)
                    const p = r.pipeline
                    const owner = p.graph.passes.find(q => q.effectFunc === 'pointsEmit' && q.outputs.outXYZ)
                    const states = []
                    for (const name of ['outXYZ', 'outVel']) {
                        const id = p.surfaces.get(owner.outputs[name].slice(7)).read
                        states.push((await readRawRgbaTexture(p.backend, id)).data.slice())
                    }
                    return states
                } finally {
                    await r.dispose()
                }
            }
            const square = await capture(96)
            const wide = await capture(192)
            return square.map((values, k) => values.findIndex((value, i) => value !== wide[k][i]))
        }, { baseUrl, backend })
        assert.deepEqual(aspect, [-1, -1], backend + ': volumetric flock position and velocity ignore aspect')

        // 3D particle semantics across reset transitions, depth transitions,
        // attractors, orthographic heightGrid framing, and planar perspective framing.
        const points3d = await page.evaluate(async baseUrl => {
            const { readRawRgbaTexture } = await import(baseUrl + '/shaders/src/runtime/point-resource.js')
            const r = window.renderer
            const failures = []
            let t = 0
            const step = async (n) => {
                for (let i = 0; i < n; i++) { t += 1 / 60; await r.render(t) }
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
            }
            const compileClean = async (dsl) => {
                t = 0
                await r.compile(dsl)
                r.stop()
                r.pipeline.resetSimulation()
            }
            const setParams = (func, vals) => {
                const pass = r.pipeline.graph.passes.find(q => q.effectFunc === func)
                r.applyStepParameterValues({ [`step_${pass.stepIndex}`]: vals })
            }
            const analyzeO0 = async () => {
                const p = r.pipeline
                const raw = await p.backend.readPixels(p.surfaces.get('o0').read)
                let lit = 0, minX = raw.width, minY = raw.height, maxX = -1, maxY = -1
                for (let y = 0; y < raw.height; y++) {
                    for (let x = 0; x < raw.width; x++) {
                        const i = (y * raw.width + x) * 4
                        if (Math.max(raw.data[i], raw.data[i + 1], raw.data[i + 2]) > 8) {
                            lit++
                            if (x < minX) minX = x
                            if (y < minY) minY = y
                            if (x > maxX) maxX = x
                            if (y > maxY) maxY = y
                        }
                    }
                }
                return { lit, minX, minY, maxX, maxY, bboxW: maxX >= minX ? maxX - minX + 1 : 0, bboxH: maxY >= minY ? maxY - minY + 1 : 0 }
            }

            // 1. physarum clears its pheromone buffer on particleReset
            await compileClean(`search synth, points, render
solid(color: #ffffff).pointsEmit(stateSize: x64, depth: 0.8).physarum(decay: 0, deposit: 1)
  .pointsRender(viewMode: perspective, density: 100, intensity: 0, inputIntensity: 0).write(o0)
render(o0)`)
            await step(4)
            const pherSurf = [...r.pipeline.surfaces.keys()].find(k => k.includes('physarum_pheromone'))
            const pherBefore = (await readRawRgbaTexture(r.pipeline.backend, r.pipeline.surfaces.get(pherSurf).read)).data
            let pherNzBefore = 0
            for (let i = 0; i < pherBefore.length; i += 4) if (pherBefore[i] > 1e-5) pherNzBefore++
            setParams('physarum', { deposit: 0 })
            setParams('pointsEmit', { resetState: true })
            await step(1)
            const pherAfter = (await readRawRgbaTexture(r.pipeline.backend, r.pipeline.surfaces.get(pherSurf).read)).data
            let pherNzAfter = 0
            for (let i = 0; i < pherAfter.length; i += 4) if (pherAfter[i] > 1e-5) pherNzAfter++
            if (pherNzBefore < 100 || pherNzAfter !== 0) failures.push({ check: 'physarum-reset', pherNzBefore, pherNzAfter })

            // 2. Particle renderers cut stale trails on reset rising edge and planar/volume crossing
            for (const rend of ['pointsRender', 'pointsBillboardRender']) {
                const extra = rend === 'pointsBillboardRender' ? ', pointSize: 6, depositOpacity: 80, aperture: 1.5, focalDistance: 2.0, blendMode: additive' : ''
                await compileClean(`search synth, points, render
solid(color: #ffffff).pointsEmit(stateSize: x64, layout: grid, depth: 0).flow()
  .${rend}(viewMode: perspective, density: 100, intensity: 98, inputIntensity: 0${extra}).write(o0)
render(o0)`)
                await step(4)
                const before = await analyzeO0()
                setParams(rend, { density: 0 })
                setParams('pointsEmit', { resetState: true })
                await step(1)
                const afterReset = await analyzeO0()
                setParams('pointsEmit', { resetState: false, depth: 0 })
                setParams(rend, { density: 100 })
                await step(3)
                setParams(rend, { density: 0 })
                setParams('pointsEmit', { depth: 0.8 })
                await step(1)
                const afterDepth = await analyzeO0()
                if (before.lit < 100 || afterReset.lit !== 0 || afterDepth.lit !== 0) {
                    failures.push({ check: 'trail-cut', rend, before: before.lit, afterReset: afterReset.lit, afterDepth: afterDepth.lit })
                }
            }

            // 3. hydraulic and physical zero Z when depth transitions 0.8 -> 0 without resetState
            for (const [beh, args] of [['hydraulic', 'inputWeight: 1'], ['physical', 'gravity: 1, wander: 0.5']]) {
                await compileClean(`search synth, points, render
noise(seed: 1).write(o1)
solid(color: #ffffff).pointsEmit(stateSize: x64, depth: 0.8).${beh}(${args})
  .pointsRender(viewMode: perspective, density: 100, intensity: 0, inputIntensity: 0).write(o0)
render(o0)`)
                await step(5)
                const owner = r.pipeline.graph.passes.find(q => q.effectFunc === 'pointsEmit' && q.outputs.outXYZ)
                const xyzKey = owner.outputs.outXYZ.slice(7)
                const beforeZ = (await readRawRgbaTexture(r.pipeline.backend, r.pipeline.surfaces.get(xyzKey).read)).data
                let maxBefore = 0
                for (let i = 0; i < beforeZ.length; i += 4) if (beforeZ[i + 3] >= 0.5) maxBefore = Math.max(maxBefore, Math.abs(beforeZ[i + 2]))
                setParams('pointsEmit', { depth: 0 })
                await step(2)
                const afterZ = (await readRawRgbaTexture(r.pipeline.backend, r.pipeline.surfaces.get(xyzKey).read)).data
                let zLeaks = 0
                for (let i = 0; i < afterZ.length; i += 4) if (afterZ[i + 3] >= 0.5 && Math.abs(afterZ[i + 2]) > 1e-6) zLeaks++
                if (maxBefore < 0.05 || zLeaks !== 0) failures.push({ check: 'depth-zero', beh, maxBefore, zLeaks })
            }

            // 4. All 7 attractor modes stay bounded and visible at depth 0 and depth 0.8
            for (const depth of [0, 0.8]) {
                for (const attr of ['lorenz', 'rossler', 'aizawa', 'thomas', 'halvorsen', 'chen', 'dadras']) {
                    await compileClean(`search synth, points, render
solid(color: #ffffff).pointsEmit(stateSize: x64, depth: ${depth}).attractor(attractor: ${attr}, speed: 1)
  .pointsRender(viewMode: perspective, density: 100, intensity: 0, inputIntensity: 0).write(o0)
render(o0)`)
                    await step(12)
                    const owner = r.pipeline.graph.passes.find(q => q.effectFunc === 'pointsEmit' && q.outputs.outXYZ)
                    const xyz = (await readRawRgbaTexture(r.pipeline.backend, r.pipeline.surfaces.get(owner.outputs.outXYZ.slice(7)).read)).data
                    let bad = 0, maxCoord = 0
                    for (let i = 0; i < xyz.length; i += 4) {
                        if (xyz[i + 3] < 0.5) continue
                        if (!Number.isFinite(xyz[i]) || !Number.isFinite(xyz[i + 1]) || !Number.isFinite(xyz[i + 2])) { bad++; continue }
                        maxCoord = Math.max(maxCoord, Math.abs(xyz[i]), Math.abs(xyz[i + 1]), Math.abs(xyz[i + 2]))
                    }
                    const stats = await analyzeO0()
                    if (bad !== 0 || maxCoord >= 90 || stats.bboxW < 15 || stats.bboxH < 15) {
                        failures.push({ check: 'attractor', depth, attr, bad, maxCoord, stats })
                    }
                }
            }

            // 5. heightGrid in ortho at depth 0 does not trigger the 2D 140x outlier teleport
            // With zero elevation (solid black heightTex), every vertex sits on y=0 (screen center row);
            // the legacy is2DSystem heuristic misfired on vertices inside [0,1]x[0,1]x(-1,1) and threw them off-axis.
            for (const rend of ['pointsRender', 'pointsBillboardRender']) {
                const extra = rend === 'pointsBillboardRender' ? ', pointSize: 2, depositOpacity: 80' : ''
                await compileClean(`search synth, points, render
solid(color: #000000).write(o1)
solid(color: #ffffff).pointsEmit(stateSize: x64, depth: 0).heightGrid(heightTex: read(o1), heightScale: 1)
  .${rend}(viewMode: ortho, density: 100, intensity: 0, inputIntensity: 0${extra}).write(o0)
render(o0)`)
                await step(3)
                const stats = await analyzeO0()
                if (stats.lit < 200 || stats.minX < 10 || stats.maxX > 118 || stats.minY < 44 || stats.maxY > 84 || Math.abs(stats.minX + stats.maxX - 127) > 2 || Math.abs(stats.minY + stats.maxY - 127) > 2) {
                    failures.push({ check: 'heightGrid-ortho', rend, stats })
                }
            }

            // 6. All 9 normalized planar behaviors at depth 0 frame across 2 world units in perspective
            for (const rend of ['pointsRender', 'pointsBillboardRender']) {
                const extra = rend === 'pointsBillboardRender' ? ', pointSize: 4, depositOpacity: 80' : ''
                for (const beh of ['buddhabrot', 'dla', 'flock', 'flow', 'hydraulic', 'lenia', 'life', 'physarum', 'physical']) {
                    const intensity = beh === 'buddhabrot' ? 95 : 0
                    const ticks = beh === 'buddhabrot' ? 12 : 4
                    await compileClean(`search synth, points, render
solid(color: #ffffff).pointsEmit(stateSize: x64, depth: 0).${beh}()
  .${rend}(viewMode: perspective, density: 100, intensity: ${intensity}, inputIntensity: 0${extra}).write(o0)
render(o0)`)
                    await step(ticks)
                    const stats = await analyzeO0()
                    if (stats.bboxW < 20 || stats.bboxH < 20) {
                        failures.push({ check: 'planar-perspective', rend, beh, stats })
                    }
                }
            }
            return failures
        }, baseUrl)
        assert.deepEqual(points3d, [], backend + ': 3D particle semantics across points effects and renderers')

        assert.deepEqual(errors, [], `${backend}: clean browser console after emitter-surface checks`)
        console.log(`PASS ${backend}: emitter-only particle surfaces, inline subchains, toggle, and multi-emitter isolation`)
        await page.close()
    }
} finally {
    await browser.close()
    await releaseServer()
}
