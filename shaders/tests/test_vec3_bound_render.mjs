/**
 * A vec3 with bound components reaches the shader as one vec3 uniform, on
 * WebGL2 and WebGPU.
 *
 * filter/grade's shadowTint is a vec3 that the creative pass reads directly.
 * The test renders grade over a grey input three ways on each backend: with
 * shadowTint bound per component (a let-bound oscillator, an inline oscillator
 * and a MIDI binding with no input), with the numeric vec3 that those
 * bindings evaluate to at the rendered time, and with the default. The bound
 * frame must equal the numeric frame byte for byte, and differ from the
 * default frame.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const selected = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : null
if (selected) assert.ok(['webgl2', 'webgpu'].includes(selected))
const backends = selected ? [selected] : ['webgl2', 'webgpu']

test('a vec3 with bound components renders as its evaluated vector', { timeout: 120000 }, async t => {
    process.env.SHADE_PROJECT_ROOT = root
    const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
    const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
    const baseUrl = await acquireServer(undefined, root, effectsDir)
    let browser
    try {
        browser = await launchShaderTestBrowser()
        for (const backend of backends) {
            await t.test(`${backend}: grade shadowTint bound per component`, async () => {
                const page = await browser.newPage()
                const errors = []
                page.on('pageerror', error => errors.push(error.message))
                page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
                try {
                    await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                    await page.setContent('<canvas width="8" height="8"></canvas>')
                    const result = await page.evaluate(async ({ baseUrl, backend }) => {
                        const { CanvasRenderer, compile } = await import(`${baseUrl}/shaders/src/index.js`)
                        const renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: 8, height: 8,
                            basePath: `${baseUrl}`, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                        const program = (tint) => `search synth, filter\n` +
                            `let sweep = osc(type: oscKind.saw, offset: 0.9)\n` +
                            `solid(color: [0.25, 0.25, 0.25]).grade(${tint}).write(o0)\nrender(o0)`
                        const frame = async (dsl) => {
                            const diagnostics = compile(dsl).diagnostics
                            await renderer.compile(dsl)
                            renderer.stop()
                            await renderer.render(0)
                            await renderer.render(0)
                            const pipeline = renderer.pipeline
                            const target = pipeline.frameReadTextures?.get('o0') ?? pipeline.surfaces.get('o0').read
                            const pixels = await pipeline.backend.readPixels(target)
                            const pass = pipeline.graph.passes.find(p => p.uniforms && 'shadowTint' in p.uniforms)
                            return { backend: pipeline.backend.getName().toLowerCase(), pixels: Array.from(pixels.data), diagnostics, pass }
                        }
                        try {
                            await renderer.loadManifest()
                            await renderer.loadEffects(['synth/solid', 'filter/grade'])
                            const bound = await frame(program('shadowTint: vec3(sweep, osc(type: oscKind.saw, offset: 0.2), midi(channel: 1))'))
                            // The vector the bound components evaluate to at the rendered time, from the compiled descriptors.
                            const vector = renderer.pipeline.resolvePassUniforms(bound.pass, 0).uniforms.shadowTint
                            const numeric = await frame(program(`shadowTint: vec3(${vector.map(v => String(v)).join(', ')})`))
                            const fallback = await frame(program('shadowTint: vec3(0.5, 0.5, 0.5)'))
                            const strip = ({ pass, ...rest }) => rest
                            return { vector: Array.from(vector), bound: strip(bound), numeric: strip(numeric), fallback: strip(fallback) }
                        } finally {
                            await renderer.dispose()
                        }
                    }, { baseUrl, backend })
                    for (const name of ['bound', 'numeric', 'fallback']) {
                        assert.equal(result[name].backend, backend, `${name}: the requested backend must execute`)
                        assert.equal(result[name].pixels.length, 8 * 8 * 4, `${name}: one 8x8 frame`)
                        assert.deepEqual(result[name].diagnostics, [], `${name}: no diagnostics`)
                    }
                    assert.equal(result.vector.length, 3, 'the evaluated uniform is one vec3')
                    assert.ok(result.vector.every(Number.isFinite), `finite components: ${JSON.stringify(result.vector)}`)
                    assert.ok(Math.abs(result.vector[0] - 0.9) < 1e-9 && Math.abs(result.vector[1] - 0.2) < 1e-9 && result.vector[2] === 0,
                        `the saw offsets select 0.9 and 0.2, and MIDI with no input selects its min: ${JSON.stringify(result.vector)}`)
                    assert.deepEqual(result.bound.pixels, result.numeric.pixels, 'the bound vec3 renders as its evaluated vector')
                    assert.notDeepEqual(result.bound.pixels, result.fallback.pixels, 'the binding changes the frame')
                    assert.deepEqual(errors, [])
                } finally {
                    await page.close()
                }
            })
        }
    } finally {
        await browser?.close()
        await releaseServer()
    }
})
