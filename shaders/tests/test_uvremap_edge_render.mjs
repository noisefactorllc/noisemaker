#!/usr/bin/env node
// Check exact endpoints and their neighbors in texture coordinates on both axes.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const arg = process.argv.indexOf('--backend')
const requested = arg < 0 ? 'both' : process.argv[arg + 1]
assert.ok(['webgl2', 'webgpu', 'both'].includes(requested), 'expected --backend webgl2, webgpu or both')
const backends = requested === 'both' ? ['webgl2', 'webgpu'] : [requested]

async function renderBands(browser, baseUrl, backend, axis, wrap) {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
        if (isReadbackPerformanceWarning(message.type(), message.text())) return
        if (['error', 'warning'].includes(message.type())) errors.push(message.text())
    })
    try {
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent('<link rel="icon" href="data:,"><canvas width="128" height="128"></canvas>')
        const result = await page.evaluate(async ({ baseUrl, backend, axis, wrap }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
            const renderer = new CanvasRenderer({
                canvas: document.querySelector('canvas'),
                width: 128, height: 128,
                basePath: `${baseUrl}`, useBundles: true, bundlePath: `${baseUrl}/effects`,
                preferWebGPU: backend === 'webgpu'
            })
            await renderer.loadManifest()
            await renderer.loadEffects(['mixer/uvRemap'])
            await renderer.compile(`search mixer
read(o1).uvRemap(uvTex: read(o2), wrap: ${wrap}).write(o0)
render(o0)`)
            renderer.stop()
            await renderer.render(0)

            const { surfaces, backend: gpu } = renderer.pipeline
            function upload(name, rgba) {
                const canvas = document.createElement('canvas')
                canvas.width = canvas.height = 128
                const ctx = canvas.getContext('2d')
                const image = ctx.createImageData(128, 128)
                for (let y = 0; y < 128; y++) {
                    for (let x = 0; x < 128; x++) {
                        image.data.set(rgba(x, y), (y * 128 + x) * 4)
                    }
                }
                ctx.putImageData(image, 0, 0)
                const surface = surfaces.get(name)
                for (const id of [surface.read, surface.write]) {
                    renderer.updateTextureFromSource(id, canvas, { flipY: false })
                }
            }

            const bytes = [0, 1, 254, 255]
            upload('o1', x => {
                const value = bytes[Math.floor(x / 32)]
                return axis === 'U' ? [value, 128, 0, 255] : [128, value, 0, 255]
            })
            // Without a Y flip, source row zero is the bottom of the texture.
            upload('o2', (x, y) => (axis === 'U' ? x : y) < 64 ? [255, 0, 0, 255] : [0, 0, 255, 255])
            for (let i = 0; i < 4; i++) await renderer.render(0)
            await gpu.device?.queue.onSubmittedWorkDone()
            const { data, width } = await gpu.readPixels(surfaces.get('o0').read)
            const row = [16, 48, 80, 112].map(x => {
                const offset = (64 * width + x) * 4
                return Array.from(data.slice(offset, offset + 4))
            })
            return { name: gpu.getName(), row }
        }, { baseUrl, backend, axis, wrap })
        assert.equal(result.name, backend === 'webgpu' ? 'WebGPU' : 'WebGL2')
        assert.deepEqual(errors, [])
        console.log(result.name, axis, wrap, JSON.stringify(result.row))
        return result.row
    } finally {
        await page.close()
    }
}

const red = [255, 0, 0, 255]
const blue = [0, 0, 255, 255]
const actual = {}
const expected = {}
const baseUrl = await acquireServer(0, root, effectsDir)
let browser
try {
    browser = await launchShaderTestBrowser()
    for (const backend of backends) {
        for (const axis of ['U', 'V']) {
            for (const wrap of ['clamp', 'mirror', 'repeat']) {
                const label = `${backend} ${axis} ${wrap}`
                actual[label] = await renderBands(browser, baseUrl, backend, axis, wrap)
                expected[label] = [red, red, blue, wrap === 'repeat' ? red : blue]
            }
        }
    }
    assert.deepEqual(actual, expected)
} finally {
    await browser?.close()
    await releaseServer()
}
