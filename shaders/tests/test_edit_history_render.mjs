#!/usr/bin/env node
// Compare a live history session to an independent renderer compiled directly
// at the same simulation steps. Read the canvas as presented by the browser.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const args = process.argv.slice(2)
const backends = ['webgl2', 'webgpu']
assert.ok(!args.length || (args.length === 2 && args[0] === '--backend' && backends.includes(args[1])),
    'usage: test_edit_history_render.mjs [--backend webgl2|webgpu]')

const size = 128
const initial = `search synth, filter
seed 42
cellularAutomata(_id: "cells", zoom: x4, ruleIndex: classicLife, speed: 100).write(o0)
render(o0)`
const value = initial.replace('classicLife', 'highlife')
const structure = value.replace('.write', '.invert().write')
const changes = [
    ['open', initial], ['commit', value], ['commit', structure],
    ['undo', value], ['undo', initial], ['redo', value], ['redo', structure]
]

async function run(browser, baseUrl, backend, useHistory) {
    const page = await browser.newPage({ viewport: { width: size, height: size } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
        if (['error', 'warning'].includes(message.type())) errors.push(message.text())
    })
    try {
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent(`<style>body{margin:0}canvas{display:block}</style><canvas width="${size}" height="${size}"></canvas>`)
        await page.evaluate(async ({ baseUrl, backend, size, useHistory }) => {
            const { CanvasRenderer, EditHistory } = await import(`${baseUrl}/shaders/src/index.js`)
            const renderer = new CanvasRenderer({
                canvas: document.querySelector('canvas'), width: size, height: size,
                basePath: `${baseUrl}`, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu',
                onError: error => console.error(error.message ?? String(error))
            })
            await renderer.loadManifest()
            await renderer.loadEffects(['synth/cellularAutomata', 'filter/invert'])
            let history
            let frame = 0
            window.step = async (action, dsl) => {
                if (action === 'open') {
                    await renderer.compile(dsl)
                    renderer.stop()
                    if (useHistory) history = new EditHistory(renderer)
                    renderer.pipeline.backend.device?.addEventListener('uncapturederror', event => console.error(event.error.message))
                } else if (!useHistory) {
                    await renderer.compile(dsl)
                } else if (action === 'commit') {
                    await history.commit(dsl, 'dsl')
                } else {
                    await history[action]()
                }
                const pipeline = renderer.pipeline
                const gpu = pipeline.backend
                if (gpu.getName().toLowerCase() !== backend) throw new Error(`Unexpected backend ${gpu.getName()}`)
                if (renderer.currentDsl !== dsl || !pipeline.hasSimulation) throw new Error('Wrong simulation program')
                await pipeline.whenAsyncInitsSettled()
                const state = () => ({
                    steps: pipeline.clock.stepsSinceStart, last: pipeline.clock.lastStep,
                    textures: gpu.textures.size, programs: gpu.programs.size, uniforms: gpu.uniformBuffers.size,
                    storage: gpu.storageBuffers?.size ?? 0, surfaces: pipeline.surfaces.size
                })
                const compiled = state()
                for (let i = 0; i < 4; i++) await renderer.render(frame++ / 600)
                await gpu.device?.queue.onSubmittedWorkDone()
                await new Promise(resolve => requestAnimationFrame(resolve))
                if (gpu.gl && gpu.gl.getError() !== gpu.gl.NO_ERROR) throw new Error('WebGL error')
                return { compiled, rendered: state(), passes: pipeline.graph.passes.map(pass => pass.effectKey) }
            }
        }, { baseUrl, backend, size, useHistory })

        const results = []
        for (const [action, dsl] of changes) {
            const state = await page.evaluate(([action, dsl]) => window.step(action, dsl), [action, dsl])
            assert.ok(state.rendered.steps > state.compiled.steps && Number.isInteger(state.rendered.last), 'simulation advances')
            assert.ok(state.rendered.textures > 0 && state.rendered.surfaces > 0, 'live resources')
            const { data } = PNG.sync.read(await page.locator('canvas').screenshot())
            assert.ok(data.some((channel, i) => i % 4 === 0 && channel !== data[0]), 'nonuniform presented pixels')
            const pixels = createHash('sha256').update(data).digest('hex')
            results.push({ action, ...state, pixels })
            assert.deepEqual(errors, [], `${backend} ${action} browser diagnostics`)
        }
        assert.deepEqual(results[0].passes, results[1].passes, 'value edit keeps the same passes')
        assert.notDeepEqual(results[1].passes, results[2].passes, 'structural edit changes the passes')
        assert.notEqual(results[0].pixels, results[4].pixels, 'the simulation evolves across edits')
        return results
    } finally {
        await page.close()
    }
}

const baseUrl = await acquireServer(undefined, root, effectsDir)
const browser = await launchShaderTestBrowser()
try {
    let reference
    for (const backend of args.length ? [args[1]] : backends) {
        const direct = await run(browser, baseUrl, backend, false)
        const history = await run(browser, baseUrl, backend, true)
        assert.deepEqual(history, direct, `${backend} edit history matches direct compile`)
        const pixels = history.map(step => step.pixels)
        if (reference) assert.deepEqual(pixels, reference, 'WebGPU matches WebGL2')
        reference = pixels
        console.log(backend, history.map(({ action, rendered }) => ({ action, ...rendered })))
        console.log('Presented SHA-256', pixels.join(' '))
        console.log(`PASS test_edit_history_render (${backend})`)
    }
} finally {
    await browser.close()
    await releaseServer()
}
