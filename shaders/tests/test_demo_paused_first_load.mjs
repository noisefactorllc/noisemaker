#!/usr/bin/env node
import assert from 'node:assert/strict'
import test from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { startPortableViewerServer } from '../../scripts/lib/portable-viewer-server.mjs'

const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')

const PROGRAM = [
    'search synth, filter',
    'migration 9',
    'noise(seed: 1, scaleX: 50, scaleY: 50).motionBlur().write(o0)',
    'render(o0)'
].join('\n')

const REQUESTED_TIME = 0.25
const RENDER_STEPS = 8

async function runDemoSession(browser, origin, { minPhaseDeltaFrom = null, seekBeforeLoad }) {
    const context = await browser.newContext({ viewport: { width: 256, height: 256 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))

    try {
        await page.goto(`${origin}/demo/shaders/index.html?backend=glsl&bundles=1`)
        assert.equal(new URLSearchParams(await page.evaluate(() => location.search)).get('bundles'), '1', 'demo page sees bundles=1')
        await page.waitForFunction(
            () => document.getElementById('app-container')?.style.display === 'block'
                && Boolean(window.__noisemakerRenderingPipeline),
            null,
            { timeout: 60000 }
        )

        if (minPhaseDeltaFrom !== null) {
            await page.waitForFunction((targetPhase) => {
                const renderer = window.__noisemakerCanvasRenderer
                const elapsedSeconds = (performance.now() - renderer._loopStartTime) / 1000
                const phase = ((elapsedSeconds % renderer._loopDuration) + renderer._loopDuration) % renderer._loopDuration / renderer._loopDuration
                const diff = Math.abs(phase - targetPhase)
                const circular = Math.min(diff, 1 - diff)
                return circular >= 0.05
            }, minPhaseDeltaFrom, { timeout: 15000 })
        }

        const beforeLoad = await page.evaluate(({ seekBeforeLoad, requestedTime }) => {
            window.__noisemakerSetPaused(true)
            const renderer = window.__noisemakerCanvasRenderer
            const pausedPhase = renderer.lastTime
            if (seekBeforeLoad) {
                window.__noisemakerSetPausedTime(requestedTime)
            }
            return {
                isPaused: window.__noisemakerIsPaused(),
                isRunning: renderer._isRunning,
                pausedPhase,
                generation: window.__noisemakerPipelineGeneration || 0
            }
        }, { seekBeforeLoad, requestedTime: REQUESTED_TIME })

        assert.equal(beforeLoad.isPaused, true, 'demo stays paused after __noisemakerSetPaused(true)')
        assert.equal(beforeLoad.isRunning, false, 'render loop stops when paused')

        await page.evaluate((dsl) => {
            const section = document.getElementById('dsl-editor-section')
            if (section && section.style.display === 'none') {
                document.getElementById('pipeline-code-btn').click()
            }
            const editor = document.getElementById('dsl-editor')
            editor.value = dsl
            document.getElementById('dsl-run-btn').click()
        }, PROGRAM)

        await page.waitForFunction(
            (prevGen) => (window.__noisemakerPipelineGeneration || 0) > prevGen
                && /compiled successfully/.test(document.getElementById('status')?.textContent || ''),
            beforeLoad.generation,
            { timeout: 60000 }
        )

        const result = await page.evaluate(async ({ requestedTime, renderSteps }) => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
            const renderer = window.__noisemakerCanvasRenderer
            const pipeline = renderer.pipeline
            await pipeline.whenAsyncInitsSettled()
            const loadTime = pipeline.globalUniforms.time
            const isPausedAfterLoad = window.__noisemakerIsPaused()
            const isRunningAfterLoad = renderer._isRunning

            window.__noisemakerSetPausedTime(requestedTime)
            for (let i = 0; i < renderSteps; i++) {
                await renderer.render(requestedTime)
            }

            const surface = pipeline.surfaces.get('o0')
            const pixels = await pipeline.backend.readPixels(surface.read)
            return {
                backend: window.__noisemakerCurrentBackend(),
                loadTime,
                isPausedAfterLoad,
                isRunningAfterLoad,
                width: pixels.width,
                height: pixels.height,
                data: Array.from(pixels.data)
            }
        }, { requestedTime: REQUESTED_TIME, renderSteps: RENDER_STEPS })

        assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`)
        assert.equal(result.backend, 'glsl', 'demo runs on WebGL2')
        assert.equal(result.isPausedAfterLoad, true, 'demo remains paused after program load')
        assert.equal(result.isRunningAfterLoad, false, 'render loop stays stopped after program load')

        return {
            pausedPhase: beforeLoad.pausedPhase,
            loadTime: result.loadTime,
            width: result.width,
            height: result.height,
            pixels: Buffer.from(result.data)
        }
    } finally {
        await context.close()
    }
}

function isNonUniformRgb(buffer) {
    if (buffer.length < 8) return false
    const r0 = buffer[0]
    const g0 = buffer[1]
    const b0 = buffer[2]
    for (let i = 4; i + 2 < buffer.length; i += 4) {
        if (buffer[i] !== r0 || buffer[i + 1] !== g0 || buffer[i + 2] !== b0) {
            return true
        }
    }
    return false
}

test('paused shader demo initializes motionBlur feedback at the requested time across independent sessions', async () => {
    const { server, origin } = await startPortableViewerServer({ effectsDir })
    const browser = await launchShaderTestBrowser()

    try {
        // Without seeking before the first load, interactive pause preserves elapsed phase.
        const unseekedFirst = await runDemoSession(browser, origin, { seekBeforeLoad: false })
        const unseekedLater = await runDemoSession(browser, origin, {
            minPhaseDeltaFrom: unseekedFirst.loadTime,
            seekBeforeLoad: false
        })
        assert.notEqual(
            unseekedFirst.loadTime,
            unseekedLater.loadTime,
            'interactive pause captures distinct elapsed load phases across varied wait times'
        )

        // With an explicit seek immediately after pause and before program load,
        // both sessions initialize feedback at the requested time and match byte-for-byte.
        const fixedFirst = await runDemoSession(browser, origin, { seekBeforeLoad: true })
        const fixedLater = await runDemoSession(browser, origin, {
            minPhaseDeltaFrom: fixedFirst.pausedPhase,
            seekBeforeLoad: true
        })

        assert.notEqual(fixedFirst.pausedPhase, fixedLater.pausedPhase, 'elapsed pause phase differs before explicit seek')
        assert.equal(fixedFirst.loadTime, REQUESTED_TIME, 'first fixed session initializes at requested time')
        assert.equal(fixedLater.loadTime, REQUESTED_TIME, 'later fixed session initializes at requested time')
        assert.ok(fixedFirst.width > 0 && fixedFirst.height > 0, 'output buffer has non-empty dimensions')
        assert.equal(fixedFirst.pixels.length, fixedFirst.width * fixedFirst.height * 4)
        assert.equal(fixedLater.pixels.length, fixedLater.width * fixedLater.height * 4)
        assert.equal(
            Buffer.compare(fixedFirst.pixels, fixedLater.pixels),
            0,
            'fixed-time first-load sessions produce byte-identical complete output buffers'
        )
        assert.equal(isNonUniformRgb(fixedFirst.pixels), true, 'output image must be nonuniform')
    } finally {
        await browser.close()
        server.close()
    }
})
