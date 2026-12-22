import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const selected = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : null
if (selected) assert.ok(['webgl2', 'webgpu'].includes(selected))
const backends = selected ? [selected] : ['webgl2', 'webgpu']

const SIZE = 64

const BLUE = [0, 0, 255, 255]
const RED = [255, 0, 0, 255]
const GREEN = [0, 255, 0, 255]
const CYAN = [0, 255, 255, 255]
const YELLOW = [255, 255, 0, 255]

function assertViewportBox(png, box, insideRgba, outsideRgba, label) {
    assert.equal(png.width, SIZE, `${label}: width`)
    assert.equal(png.height, SIZE, `${label}: height`)
    let insideCount = 0
    let outsideCount = 0
    for (let py = 0; py < SIZE; py++) {
        // Bottom-of-presented-image convention: authored y=0 addresses bottom row (py = SIZE - 1).
        const yBottom = SIZE - 1 - py
        for (let px = 0; px < SIZE; px++) {
            const inBox = px >= box.x && px < box.x + box.w && yBottom >= box.y && yBottom < box.y + box.h
            const expected = inBox ? insideRgba : outsideRgba
            const idx = (py * SIZE + px) * 4
            const actual = [png.data[idx], png.data[idx + 1], png.data[idx + 2], png.data[idx + 3]]
            assert.deepEqual(
                actual,
                expected,
                `${label} at presented (${px}, ${py}) [yBottom=${yBottom}, inBox=${inBox}]`
            )
            if (inBox) insideCount++
            else outsideCount++
        }
    }
    assert.equal(insideCount, box.w * box.h, `${label}: inside pixel count`)
    assert.equal(outsideCount, SIZE * SIZE - box.w * box.h, `${label}: outside pixel count`)
}

test('texture-output passes honor authored viewport boxes with omitted origins at 0 and bottom-origin y on WebGL2 and WebGPU', { timeout: 120000 }, async t => {
    process.env.SHADE_PROJECT_ROOT = root
    const effectsDir = process.env.SHADE_EFFECTS_DIR
    if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
    const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
    const baseUrl = await acquireServer(undefined, root, effectsDir)
    let browser
    const capturedByBackend = {}
    try {
        browser = await launchShaderTestBrowser()
        for (const backend of backends) {
            capturedByBackend[backend] = {}
            await t.test(`${backend}: single-target, asymmetric, omitted-origin, and MRT viewport boxes`, async () => {
                const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } })
                const errors = []
                page.on('pageerror', error => errors.push(error.message))
                page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
                try {
                    await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                    await page.setContent(`<style>body{margin:0}canvas{display:block;width:${SIZE}px;height:${SIZE}px}</style><canvas width="${SIZE}" height="${SIZE}"></canvas>`)

                    const renderCase = async (effectName, defConfig, shaders, afterRender = null) => {
                        await page.setContent(`<style>body{margin:0}canvas{display:block;width:${SIZE}px;height:${SIZE}px}</style><canvas width="${SIZE}" height="${SIZE}"></canvas>`)
                        const actualBackend = await page.evaluate(async ({ baseUrl, backend, size, effectName, defConfig, shaders }) => {
                            const { CanvasRenderer, Effect, registerStarterOps } = await import(`${baseUrl}/shaders/src/index.js`)
                            const canvas = document.querySelector('canvas')
                            const renderer = new CanvasRenderer({
                                canvas, width: size, height: size,
                                basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`,
                                preferWebGPU: backend === 'webgpu'
                            })
                            window.__viewportRenderer = renderer
                            const instance = new Effect(defConfig)
                            instance.shaders = shaders
                            renderer.registerEffectWithRuntime({ namespace: 'synth', name: effectName, instance })
                            registerStarterOps([`synth.${effectName}`])
                            await renderer.compile(`search synth\n${effectName}().write(o0)\nrender(o0)`)
                            renderer.stop()
                            await renderer.render(0)
                            await renderer.render(0)
                            if (renderer.pipeline?.backend?.queue?.onSubmittedWorkDone) {
                                await renderer.pipeline.backend.queue.onSubmittedWorkDone()
                            }
                            return renderer.pipeline.backend.getName().toLowerCase()
                        }, { baseUrl, backend, size: SIZE, effectName, defConfig, shaders })
                        try {
                            assert.equal(actualBackend, backend, 'the requested backend must execute')
                            const initialPng = PNG.sync.read(await page.locator('canvas').screenshot({ type: 'png', omitBackground: true }))
                            if (!afterRender) return initialPng
                            return await afterRender(initialPng)
                        } finally {
                            await page.evaluate(async () => {
                                const r = window.__viewportRenderer
                                window.__viewportRenderer = null
                                if (r) await r.dispose()
                            })
                        }
                    }

                    const GAIN_GLOBAL = { gain: { type: 'float', default: 1, uniform: 'gain', min: 0, max: 1 } }
                    const fillShader = (r, g, b) => ({
                        glsl: `#version 300 es\nprecision highp float;\nuniform float gain;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(${r}, ${g}, ${b}, 1.0) * gain; }\n`,
                        wgsl: `struct Params { gain: f32, }\n@group(0) @binding(0) var<uniform> params: Params;\n@fragment\nfn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> { return vec4<f32>(${r}, ${g}, ${b}, 1.0) * params.gain; }\n`
                    })

                    // Case 1: bottom-left { x: 0, y: 0, w: 32, h: 32 } over blue base.
                    const box1 = { x: 0, y: 0, w: 32, h: 32 }
                    const png1 = await renderCase('vpBox1', {
                        name: 'vpBox1', namespace: 'synth', func: 'vpBox1', globals: GAIN_GLOBAL,
                        passes: [
                            { name: 'base', program: 'blue', inputs: {}, outputs: { color: 'outputTex' } },
                            { name: 'inset', program: 'red', clear: false, viewport: box1, inputs: {}, outputs: { color: 'outputTex' } }
                        ]
                    }, { blue: fillShader('0.0', '0.0', '1.0'), red: fillShader('1.0', '0.0', '0.0') })
                    assertViewportBox(png1, box1, RED, BLUE, `${backend} case1 bottom-left`)
                    capturedByBackend[backend].case1 = png1.data

                    // Case 2: asymmetric { x: 8, y: 12, width: 24, height: 20 } (distinguishes bottom-origin y=0 from top-origin).
                    const box2 = { x: 8, y: 12, w: 24, h: 20 }
                    const png2 = await renderCase('vpBox2', {
                        name: 'vpBox2', namespace: 'synth', func: 'vpBox2', globals: GAIN_GLOBAL,
                        passes: [
                            { name: 'base', program: 'blue', inputs: {}, outputs: { color: 'outputTex' } },
                            { name: 'inset', program: 'green', clear: false, viewport: { x: 8, y: 12, width: 24, height: 20 }, inputs: {}, outputs: { color: 'outputTex' } }
                        ]
                    }, { blue: fillShader('0.0', '0.0', '1.0'), green: fillShader('0.0', '1.0', '0.0') })
                    assertViewportBox(png2, box2, GREEN, BLUE, `${backend} case2 asymmetric`)
                    capturedByBackend[backend].case2 = png2.data

                    // Case 3: omitted x/y { width: 20, height: 16 } must resolve to (0, 0), not (1, 1).
                    const box3 = { x: 0, y: 0, w: 20, h: 16 }
                    const png3 = await renderCase('vpBox3', {
                        name: 'vpBox3', namespace: 'synth', func: 'vpBox3', globals: GAIN_GLOBAL,
                        passes: [
                            { name: 'base', program: 'blue', inputs: {}, outputs: { color: 'outputTex' } },
                            { name: 'inset', program: 'red', clear: false, viewport: { width: 20, height: 16 }, inputs: {}, outputs: { color: 'outputTex' } }
                        ]
                    }, { blue: fillShader('0.0', '0.0', '1.0'), red: fillShader('1.0', '0.0', '0.0') })
                    assertViewportBox(png3, box3, RED, BLUE, `${backend} case3 omitted origin`)
                    capturedByBackend[backend].case3 = png3.data

                    // Case 4: MRT texture-output pass honors viewport on both attachments (verifies WebGPU executeMRTRenderPass too).
                    const box4 = { x: 4, y: 6, w: 16, h: 12 }
                    const mrtShader = {
                        glsl: '#version 300 es\nprecision highp float;\nuniform float gain;\nlayout(location = 0) out vec4 out0;\nlayout(location = 1) out vec4 out1;\nvoid main() { out0 = vec4(1.0, 0.0, 0.0, 1.0) * gain; out1 = vec4(1.0, 1.0, 0.0, 1.0) * gain; }\n',
                        wgsl: 'struct Params { gain: f32, }\n@group(0) @binding(0) var<uniform> params: Params;\nstruct Out { @location(0) o0: vec4<f32>, @location(1) o1: vec4<f32>, }\n@fragment\nfn main(@builtin(position) pos: vec4<f32>) -> Out { return Out(vec4<f32>(1.0, 0.0, 0.0, 1.0) * params.gain, vec4<f32>(1.0, 1.0, 0.0, 1.0) * params.gain); }\n'
                    }
                    const copyShader = {
                        glsl: '#version 300 es\nprecision highp float;\nuniform sampler2D src;\nout vec4 fragColor;\nvoid main() { fragColor = texelFetch(src, ivec2(gl_FragCoord.xy), 0); }\n',
                        wgsl: '@group(0) @binding(0) var src: texture_2d<f32>;\n@fragment\nfn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> { return textureLoad(src, vec2<i32>(i32(pos.x), i32(pos.y)), 0); }\n'
                    }
                    for (const [label, showTex, inside, outside] of [
                        ['mrt0', 'mrtA', RED, BLUE],
                        ['mrt1', 'mrtB', YELLOW, CYAN]
                    ]) {
                        const pngMrt = await renderCase(`vpMrt_${label}`, {
                            name: `vpMrt_${label}`, namespace: 'synth', func: `vpMrt_${label}`, globals: GAIN_GLOBAL,
                            textures: {
                                mrtA: { width: SIZE, height: SIZE, format: 'rgba8' },
                                mrtB: { width: SIZE, height: SIZE, format: 'rgba8' }
                            },
                            passes: [
                                { name: 'fillA', program: 'blue', inputs: {}, outputs: { color: 'mrtA' } },
                                { name: 'fillB', program: 'cyan', inputs: {}, outputs: { color: 'mrtB' } },
                                { name: 'mrtInset', program: 'mrt', drawBuffers: 2, clear: false, viewport: box4, inputs: {}, outputs: { out0: 'mrtA', out1: 'mrtB' } },
                                { name: 'show', program: 'copy', inputs: { src: showTex }, outputs: { color: 'outputTex' } }
                            ]
                        }, {
                            blue: fillShader('0.0', '0.0', '1.0'),
                            cyan: fillShader('0.0', '1.0', '1.0'),
                            mrt: mrtShader,
                            copy: copyShader
                        })
                        assertViewportBox(pngMrt, box4, inside, outside, `${backend} case4 ${label}`)
                        capturedByBackend[backend][label] = pngMrt.data
                    }

                    // Case 5: dynamic param-driven viewport tracks runtime uniform updates cleanly.
                    const box5a = { x: 0, y: 0, w: 16, h: 12 }
                    const box5b = { x: 20, y: 18, w: 28, h: 22 }
                    const { png5a, png5b } = await renderCase('vpDynamic', {
                        name: 'vpDynamic', namespace: 'synth', func: 'vpDynamic',
                        globals: {
                            ...GAIN_GLOBAL,
                            vx: { type: 'int', default: 0, uniform: 'vx', min: 0, max: SIZE },
                            vy: { type: 'int', default: 0, uniform: 'vy', min: 0, max: SIZE },
                            vw: { type: 'int', default: 16, uniform: 'vw', min: 1, max: SIZE },
                            vh: { type: 'int', default: 12, uniform: 'vh', min: 1, max: SIZE }
                        },
                        passes: [
                            { name: 'base', program: 'blue', inputs: {}, outputs: { color: 'outputTex' } },
                            {
                                name: 'inset', program: 'green', clear: false,
                                viewport: {
                                    x: { param: 'vx', paramDefault: 0 },
                                    y: { param: 'vy', paramDefault: 0 },
                                    width: { param: 'vw', paramDefault: 16 },
                                    height: { param: 'vh', paramDefault: 12 }
                                },
                                inputs: {}, outputs: { color: 'outputTex' }
                            }
                        ]
                    }, { blue: fillShader('0.0', '0.0', '1.0'), green: fillShader('0.0', '1.0', '0.0') }, async initialPng => {
                        await page.evaluate(async next => {
                            const r = window.__viewportRenderer
                            r.pipeline.setUniform('vx', next.x)
                            r.pipeline.setUniform('vy', next.y)
                            r.pipeline.setUniform('vw', next.w)
                            r.pipeline.setUniform('vh', next.h)
                            await r.render(0)
                            if (r.pipeline?.backend?.queue?.onSubmittedWorkDone) {
                                await r.pipeline.backend.queue.onSubmittedWorkDone()
                            }
                        }, box5b)
                        const updatedPng = PNG.sync.read(await page.locator('canvas').screenshot({ type: 'png', omitBackground: true }))
                        return { png5a: initialPng, png5b: updatedPng }
                    })
                    assertViewportBox(png5a, box5a, GREEN, BLUE, `${backend} case5 dynamic initial`)
                    assertViewportBox(png5b, box5b, GREEN, BLUE, `${backend} case5 dynamic updated`)
                    capturedByBackend[backend].dynA = png5a.data
                    capturedByBackend[backend].dynB = png5b.data

                    // Case 6: existing 3D volume catalog effect whose pass declares a texture-output
                    // viewport with omitted x/y ({ width: { param: 'volumeSize' }, height: { param: 'volumeSize', power: 2 } })
                    // must render cleanly with zero validation/console errors.
                    await page.setContent(`<style>body{margin:0}canvas{display:block;width:${SIZE}px;height:${SIZE}px}</style><canvas width="${SIZE}" height="${SIZE}"></canvas>`)
                    const volResult = await page.evaluate(async ({ baseUrl, backend, size }) => {
                        const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
                        const renderer = new CanvasRenderer({
                            canvas: document.querySelector('canvas'), width: size, height: size,
                            basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu'
                        })
                        try {
                            await renderer.loadManifest()
                            await renderer.loadEffects(['synth3d/shape3d', 'render/render3d'])
                            await renderer.compile('search synth3d, render\nshape3d(volumeSize: x32, speedA: 0, speedB: 0).render3d(threshold: 0.75).write(o0)\nrender(o0)')
                            renderer.stop()
                            await renderer.render(0)
                            if (renderer.pipeline?.backend?.queue?.onSubmittedWorkDone) {
                                await renderer.pipeline.backend.queue.onSubmittedWorkDone()
                            }
                            const precompute = renderer.pipeline.graph.passes.find(p => p.name === 'precompute')
                            return {
                                backend: renderer.pipeline.backend.getName().toLowerCase(),
                                viewportResolved: precompute?.viewportResolved
                            }
                        } finally {
                            await renderer.dispose()
                        }
                    }, { baseUrl, backend, size: SIZE })
                    assert.equal(volResult.backend, backend, '3D volume compatibility check must use requested backend')
                    assert.deepEqual(volResult.viewportResolved, { x: 0, y: 0, w: 32, h: 1024 },
                        `${backend}: 3D volume pass omitted x/y must resolve to (0, 0, 32, 1024)`)

                    assert.deepEqual(errors, [], `${backend}: unexpected console/page errors`)
                } finally {
                    await page.close()
                }
            })
        }

        if (backends.length === 2) {
            await t.test('WebGL2 and WebGPU match byte-for-byte across all viewport boxes', () => {
                for (const key of ['case1', 'case2', 'case3', 'mrt0', 'mrt1', 'dynA', 'dynB']) {
                    assert.deepEqual(
                        Array.from(capturedByBackend.webgpu[key]),
                        Array.from(capturedByBackend.webgl2[key]),
                        `WebGL2 and WebGPU must match byte-for-byte on ${key}`
                    )
                }
            })
        }
    } finally {
        await browser?.close()
        await releaseServer()
    }
})
