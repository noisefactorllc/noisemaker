#!/usr/bin/env node
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

// A volume generator builds the same volume whatever the screen tile, so a
// large-format export, which renders the frame as tiles with a tileOffset,
// the fullResolution and a renderScale, equals the untiled frame. Each case
// renders a 64x64 frame untiled, then as 2x2 tiles of 32x32 through the
// same setTileRegion() call the host's export uses, on both backends. Every
// tile's volume atlas must equal the untiled atlas, and the stitched tiles
// must equal the untiled frame, byte for byte.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(undefined, root, effectsDir)
const browser = await launchShaderTestBrowser()
const full = 64
const tile = 32
const generators = ['fractal3d', 'noise3d', 'cell3d', 'flythrough3d', 'shape3d']
const effects = [...generators.map(name => `synth3d/${name}`), 'render/renderLit3d']

function differences(a, b) {
    assert.equal(a.length, b.length, 'frame sizes must match')
    let count = 0
    let max = 0
    for (let i = 0; i < a.length; i++) {
        const diff = Math.abs(a[i] - b[i])
        if (diff) count++
        max = Math.max(max, diff)
    }
    return { count, max }
}

const failures = []
try {
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width: full, height: full } })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => {
            if (isReadbackPerformanceWarning(message.type(), message.text())) return
            if (['error', 'warning'].includes(message.type())) errors.push(message.text())
        })
        try {
            await page.goto(`${baseUrl}/effects/manifest.json`)
            await page.setContent('<link rel="icon" href="data:,">')
            await page.evaluate(async ({ baseUrl, backend, effects }) => {
                const { CanvasRenderer, computeProgramOverlap, computeClampedTileLayout } = await import(`${baseUrl}/shaders/src/index.js`)
                window.computeProgramOverlap = computeProgramOverlap
                window.computeClampedTileLayout = computeClampedTileLayout
                const make = async size => {
                    const canvas = document.createElement('canvas')
                    canvas.width = size
                    canvas.height = size
                    document.body.appendChild(canvas)
                    const renderer = new CanvasRenderer({ canvas, width: size, height: size,
                        basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                    await renderer.loadManifest()
                    await renderer.loadEffects(effects)
                    return renderer
                }
                const read = async (renderer, id) => {
                    const pixels = await renderer.pipeline.backend.readPixels(id)
                    return { width: pixels.width, height: pixels.height, data: Array.from(pixels.data) }
                }
                // The frame and the generator's volume atlas outputs.
                const capture = async (renderer, generator) => {
                    await renderer.render(0)
                    await renderer.render(0)
                    await renderer.pipeline.backend.device?.queue.onSubmittedWorkDone()
                    const pass = renderer.pipeline.graph.passes.find(p => p.effectFunc === generator)
                    const volumes = {}
                    for (const [name, id] of Object.entries(pass.outputs)) volumes[name] = await read(renderer, id)
                    return { frame: await read(renderer, renderer.pipeline.surfaces.get('o0').read), volumes,
                        backend: renderer.pipeline.backend.getName().toLowerCase() }
                }
                window.untiled = await make(64)
                window.tiled = await make(32)
                window.renderCase = async (dsl, generator, renderScale) => {
                    const overlapInfo = window.computeProgramOverlap(dsl, { renderScale })
                    await untiled.compile(dsl)
                    untiled.stop()
                    const reference = await capture(untiled, generator)
                    await tiled.compile(dsl)
                    tiled.stop()
                    const layout = window.computeClampedTileLayout(64, 64, 32, 32, overlapInfo.overlap ?? 0)
                    const tiles = []
                    for (const t of layout) {
                        const offset = [t.offsetX, t.offsetY]
                        tiled.setTileRegion({ offset, fullResolution: [64, 64], renderScale })
                        tiles.push({ offset, ...await capture(tiled, generator) })
                    }
                    tiled.clearTileRegion()
                    return { overlapInfo, reference, tiles }
                }
            }, { baseUrl, backend, effects })

            for (const generator of generators) for (const renderScale of [1, 2]) {
                const label = `${backend} synth3d/${generator} at renderScale ${renderScale}`
                const dsl = `search synth3d, render\n${generator}(volumeSize: x32).renderLit3d().write(o0)\nrender(o0)`
                const { overlapInfo, reference, tiles } = await page.evaluate(({ dsl, generator, renderScale }) =>
                    window.renderCase(dsl, generator, renderScale), { dsl, generator, renderScale })
                try {
                    assert.deepEqual({ canTile: overlapInfo.canTile, overlap: overlapInfo.overlap }, { canTile: true, overlap: 0 },
                        `${label}: volume generator + renderLit3d must declare exact tiling (overlap 0)`)
                    assert.equal(reference.backend, backend, 'requested backend must execute')
                    assert.ok(reference.frame.data.some((v, i) => i % 4 !== 3 && v > 0), `${label}: the untiled frame must not be empty`)
                    // Readback rows run top first on both backends, and tile
                    // offsets count from the bottom left.
                    const stitched = new Array(full * full * 4).fill(0)
                    for (const t of tiles) {
                        assert.equal(t.backend, backend, 'requested backend must execute')
                        for (const [name, volume] of Object.entries(t.volumes)) {
                            const d = differences(volume.data, reference.volumes[name].data)
                            assert.ok(d.count === 0, `${label}: tile ${t.offset} volume ${name} must equal the untiled volume (${d.count} values differ, max ${d.max})`)
                        }
                        for (let row = 0; row < tile; row++) {
                            const fullRow = full - t.offset[1] - tile + row
                            for (let i = 0; i < tile * 4; i++) stitched[(fullRow * full + t.offset[0]) * 4 + i] = t.frame.data[row * tile * 4 + i]
                        }
                    }
                    const d = differences(stitched, reference.frame.data)
                    assert.ok(d.count === 0, `${label}: the stitched tiles must equal the untiled frame (${d.count} values differ, max ${d.max})`)
                    console.log(`PASS ${label}`)
                } catch (error) {
                    failures.push(error.message)
                    console.log(`FAIL ${error.message}`)
                }
            }
            assert.deepEqual(errors, [], `${backend} console must be clean`)
        } finally {
            await page.close()
        }
    }
} finally {
    await browser.close()
    await releaseServer()
}
assert.deepEqual(failures, [], `${failures.length} tiling case(s) failed`)
