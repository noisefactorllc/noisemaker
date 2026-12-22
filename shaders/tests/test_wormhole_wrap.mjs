#!/usr/bin/env node
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { acquireServer, releaseServer } from '../../vendor/shade-mcp/harness/index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const url = await acquireServer(0, root, effectsDir)

// Reflect around the outer edges of the first and last pixels.
function mirror(x, size) {
    while (x < 0 || x >= size) x = x < 0 ? -1 - x : 2 * size - 1 - x
    return x
}

async function checkWrap(page, backend, width, height, reflection) {
    const frames = await page.evaluate(async ({ url, backend, width, height, shift }) => {
        const { CanvasRenderer } = await import(url + '/shaders/src/renderer/canvas.js')
        const renderer = new CanvasRenderer({
            canvas: document.createElement('canvas'), width, height, basePath: url, useBundles: true, bundlePath: url + '/effects',
            preferWebGPU: backend === 'webgpu', onError: error => { throw error },
        })
        try {
            await renderer.loadManifest()
            await renderer.loadEffects(['synth/solid', 'synth/testPattern', 'filter/wormhole'])
            async function frame(source, offset, wrap, beforeBlend = false) {
                const mode = wrap ? ', wrap: ' + wrap : ''
                const args = 'kink: 0, stride: ' + Math.abs(offset) / 1024 + mode
                await renderer.compile('search synth, filter\n' + source + '.wormhole(' + args + ').write(o0)\nrender(o0)')
                renderer.stop()
                const p = renderer.pipeline
                await p.whenAsyncInitsSettled()
                if (p.backend.getName().toLowerCase() !== backend) throw new Error('Unexpected backend')
                const deposit = p.graph.passes.find(pass => pass.drawMode === 'points')
                // Negative offsets exercise the shader directly, outside the slider range.
                if (offset < 0) deposit.uniforms.stride = offset / 1024
                await renderer.render(0)
                const target = beforeBlend ? deposit.outputs.fragColor : p.surfaces.get('o0').read
                const output = await p.backend.readPixels(target)
                if (output.width !== width || output.height !== height) throw new Error('Unexpected frame dimensions')
                return Array.from(output.data)
            }
            if (shift) {
                const uv = 'testPattern(pattern: uvMap)'
                return {
                    original: await frame(uv, 0, 'mirror'),
                    reflected: await frame(uv, shift, 'mirror'),
                    next: await frame(uv, 3 * shift, 'mirror'),
                    repeat: await frame(uv, shift, 'repeat'),
                    implicit: await frame(uv, shift),
                    // A partial shift can change the blend pass's sampled mean on odd sizes.
                    deposits: await frame(uv, 0, 'repeat', true),
                    partial: await frame(uv, 1, 'repeat', true),
                }
            }
            const white = 'solid(color: #ffffff)'
            const checks = []
            for (const offset of [0, 1, -1, height, 2 * height, -2 * height - 1]) {
                checks.push([offset, await frame(white, offset, 'mirror')])
            }
            return {
                checks,
                clamp: await frame(white, height, 'clamp'),
            }
        } finally {
            renderer.dispose()
        }
    }, { url, backend, width, height, shift: reflection?.shift })

    const label = `${backend} ${width}x${height}`
    if (reflection) {
        const { flipX, flipY } = reflection
        assert.deepEqual(frames.implicit, frames.repeat, label + ' default')
        assert.deepEqual(frames.repeat, frames.original, label + ' repeat')
        const rgba = frame => new Uint32Array(Uint8Array.from(frame).buffer)
        const pixels = rgba(frames.original)
        assert.notEqual(pixels[0], pixels[width - 1], label + ' asymmetric columns')
        assert.notEqual(pixels[0], pixels[(height - 1) * width], label + ' asymmetric rows')
        const expected = pixels.map((_, i) => {
            const x = i % width
            const y = Math.floor(i / width)
            return pixels[(flipY ? height - 1 - y : y) * width + (flipX ? width - 1 - x : x)]
        })
        assert.deepEqual(rgba(frames.reflected), expected, label + ' reflected pixels')
        assert.deepEqual(rgba(frames.next), expected, label + ' next mirror period')
        const deposits = rgba(frames.deposits)
        assert.notEqual(deposits[0], deposits[width - 1], label + ' asymmetric deposits')
        const repeated = deposits.map((_, i) => {
            const x = (i % width + width - 2) % width
            const y = (Math.floor(i / width) + 1) % height
            return deposits[y * width + x]
        })
        assert.deepEqual(rgba(frames.partial), repeated, label + ' partial repeat')
        return
    }
    const lit = bytes => bytes.filter((_, i) => i % 4 === 0).map(value => value > 0)
    for (const [offset, bytes] of frames.checks) {
        const expected = Array(width * height).fill(false)
        // With kink and rotation zero, the offsets are twice the stride in X and once in Y.
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const dx = mirror(x + 2 * offset, width)
                const dy = mirror(y + offset, height)
                // Surface readback is top-down on both backends.
                expected[(height - 1 - dy) * width + dx] = true
            }
        }
        assert.deepEqual(lit(bytes), expected, `${label} mirror offset ${offset}`)
    }
    const corner = Array(width * height).fill(false)
    corner[width - 1] = true
    assert.deepEqual(lit(frames.clamp), corner, label + ' clamp')
}

let browser
try {
    browser = await launchShaderTestBrowser()
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage()
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
        await page.goto(url + '/shaders/tests/blank.html')
        for (const [width, height] of [[32, 16], [7, 5], [1, 1]]) {
            await checkWrap(page, backend, width, height)
        }
        // With a pixel stride of 16, offsets (32, 16) cover one or two extents per axis.
        await checkWrap(page, backend, 32, 16, { shift: 16, flipX: true, flipY: true })
        await checkWrap(page, backend, 32, 8, { shift: 16, flipX: true, flipY: false })
        await checkWrap(page, backend, 16, 16, { shift: 16, flipX: false, flipY: true })
        await checkWrap(page, backend, 7, 5, { shift: 35, flipX: false, flipY: true })
        assert.deepEqual(errors, [])
        await page.close()
        console.log(backend, 'Wormhole wrap checks passed')
    }
} finally {
    await browser?.close()
    await releaseServer()
}
