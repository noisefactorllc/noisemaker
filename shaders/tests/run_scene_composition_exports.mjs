#!/usr/bin/env node
/**
 * W26 Section 4 export determinism GPU gate (direct, seek, tiled, cubemap).
 *
 * Usage:
 *   node shaders/tests/run_scene_composition_exports.mjs --backend webgl2 --workers=1 --retries=0
 *   node shaders/tests/run_scene_composition_exports.mjs --backend webgpu --workers=1 --retries=0
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
    REPO_ROOT,
    parseRunnerArgs,
    withSceneBrowser,
    openCleanPage
} from './scene-composition-harness.mjs'

const FIXTURES_DIR = path.join(REPO_ROOT, 'shaders/tests/fixtures/scene-composition')
const args = parseRunnerArgs(process.argv.slice(2))

await withSceneBrowser(async ({ browser, port }) => {
    const { context, page, errors } = await openCleanPage(browser, port)
    try {
        const fixtureNames = (await fs.readdir(FIXTURES_DIR))
            .filter(name => name.startsWith('fog-') && name.endsWith('.dsl'))
            .sort()
        const fixtures = []
        for (const name of fixtureNames) {
            fixtures.push({
                name,
                dsl: await fs.readFile(path.join(FIXTURES_DIR, name), 'utf8')
            })
        }

        const report = await page.evaluate(async ({ backend, fixtures }) => {
            const { CanvasRenderer } = await import('/shaders/src/renderer/canvas.js')
            const { extractEffectNamesFromDsl } = await import('/demo/shaders/lib/demo-ui.js')

            const W = 128
            const H = 128
            const tileW = W / 2
            const tileH = H / 2
            const canvas = document.createElement('canvas')
            canvas.width = W
            canvas.height = H
            document.body.appendChild(canvas)

            const gpuErrors = []
            const renderer = new CanvasRenderer({
                canvas,
                width: W,
                height: H,
                basePath: '/shaders',
                preferWebGPU: backend === 'webgpu',
                onError: (err) => gpuErrors.push(err?.message || String(err))
            })
            await renderer.loadManifest()

            let realizedBackend = null
            const summary = {}

            for (const fix of fixtures) {
                const needed = extractEffectNamesFromDsl(fix.dsl, renderer.manifest)
                    .map(e => e.effectId)
                    .filter(id => !renderer.loadedEffects.has(id))
                if (needed.length > 0) await renderer.loadEffects(needed)
                await renderer.compile(fix.dsl)
                renderer.stop()
                realizedBackend = renderer.pipeline.backend.getName().toLowerCase()
                if (realizedBackend !== backend) {
                    throw new Error(`Backend fallback forbidden: requested ${backend}, realized ${realizedBackend}`)
                }
                if (renderer.pipeline?.backend?.device && !renderer.pipeline.backend._w26ExpHooked) {
                    renderer.pipeline.backend._w26ExpHooked = true
                    renderer.pipeline.backend.device.addEventListener('uncapturederror', (ev) => {
                        gpuErrors.push(`webgpu uncapturederror: ${ev.error?.message || String(ev.error)}`)
                    })
                }

                // 1. Direct & seek determinism at t=0.25
                renderer.clearTileRegion()
                renderer.resize(W, H)
                await renderer.render(0.25)
                const direct1 = new Uint8Array((await renderer.sceneRenderer.backend.readPixels('scene_color')).data)
                await renderer.render(0.75)
                await renderer.render(0.25)
                const seekBack = new Uint8Array((await renderer.sceneRenderer.backend.readPixels('scene_color')).data)
                let seekMaxDelta = 0
                for (let i = 0; i < direct1.length; i++) {
                    seekMaxDelta = Math.max(seekMaxDelta, Math.abs(direct1[i] - seekBack[i]))
                }

                // 2. 2x2 tiled export vs untiled full frame (ssao=0, reflections=0)
                const stitched = new Uint8Array(W * H * 4)
                const offsets = [[0, 0], [tileW, 0], [0, tileH], [tileW, tileH]]
                renderer.resize(tileW, tileH)
                for (const [ox, oy] of offsets) {
                    renderer.setTileRegion({ offset: [ox, oy], fullResolution: [W, H] })
                    await renderer.render(0.25)
                    const tile = await renderer.sceneRenderer.backend.readPixels('scene_color')
                    for (let y = 0; y < tileH; y++) {
                        // readPixels returns top-row-first; offset oy is bottom-left in pipeline coords
                        const destRow = (H - oy - tileH) + y
                        const srcStart = y * tileW * 4
                        const dstStart = (destRow * W + ox) * 4
                        stitched.set(tile.data.subarray(srcStart, srcStart + tileW * 4), dstStart)
                    }
                }
                renderer.clearTileRegion()
                renderer.resize(W, H)

                let fullMaxDelta = 0
                let seamMaxDelta = 0
                let interiorMaxDelta = 0
                for (let y = 0; y < H; y++) {
                    for (let x = 0; x < W; x++) {
                        const idx = (y * W + x) * 4
                        const d = Math.max(
                            Math.abs(direct1[idx] - stitched[idx]),
                            Math.abs(direct1[idx + 1] - stitched[idx + 1]),
                            Math.abs(direct1[idx + 2] - stitched[idx + 2])
                        )
                        if (d > fullMaxDelta) fullMaxDelta = d
                        const nearSeam = Math.abs(x - tileW) <= 2 || Math.abs(y - tileH) <= 2
                        if (nearSeam) {
                            if (d > seamMaxDelta) seamMaxDelta = d
                        } else if (d > interiorMaxDelta) {
                            interiorMaxDelta = d
                        }
                    }
                }

                // 3. Cubemap export determinism (6 faces, repeat exact)
                const faces1 = (await renderer.renderCubemap({ size: 64, time: 0.25 }))
                    .map(f => new Uint8Array(f.data))
                const faces2 = (await renderer.renderCubemap({ size: 64, time: 0.25 }))
                    .map(f => new Uint8Array(f.data))
                let cubemapRepeatDelta = 0
                for (let fi = 0; fi < 6; fi++) {
                    for (let i = 0; i < faces1[fi].length; i++) {
                        cubemapRepeatDelta = Math.max(cubemapRepeatDelta, Math.abs(faces1[fi][i] - faces2[fi][i]))
                    }
                }

                summary[fix.name] = {
                    seekMaxDelta,
                    tileFullMaxDelta: fullMaxDelta,
                    tileSeamMaxDelta: seamMaxDelta,
                    tileInteriorMaxDelta: interiorMaxDelta,
                    cubemapFaceCount: faces1.length,
                    cubemapRepeatDelta
                }
            }

            await renderer.dispose()
            return { realizedBackend, gpuErrors, summary }
        }, { backend: args.backend, fixtures })

        assert.equal(report.realizedBackend, args.backend)
        assert.deepEqual(report.gpuErrors, [], `GPU errors: ${JSON.stringify(report.gpuErrors)}`)
        assert.deepEqual(errors, [], `Page/console errors: ${JSON.stringify(errors)}`)

        for (const [name, s] of Object.entries(report.summary)) {
            assert.equal(s.seekMaxDelta, 0, `${name}: seekMaxDelta must be 0`)
            assert.ok(s.tileFullMaxDelta <= 1, `${name}: tileFullMaxDelta=${s.tileFullMaxDelta}`)
            assert.equal(s.cubemapFaceCount, 6, `${name}: cubemap must produce 6 faces`)
            assert.equal(s.cubemapRepeatDelta, 0, `${name}: cubemap repeat must be exact`)
        }

        console.log(JSON.stringify({
            runner: 'run_scene_composition_exports',
            backend: report.realizedBackend,
            summary: report.summary
        }, null, 2))
    } finally {
        await context.close()
    }
})
