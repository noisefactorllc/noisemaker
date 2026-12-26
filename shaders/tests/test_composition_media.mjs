#!/usr/bin/env node
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { packWorkspace } from '../src/portable/workspace.js'

function filter(func, channels) {
    const source = data => ({ encoding: 'utf8', data })
    const definition = {
        format: 'noisemaker-portable-effect', version: 2, name: func, func, namespace: 'user',
        globals: {}, passes: { main: {
            type: 'render', program: func, inputs: { inputTex: 'inputTex' }, outputs: { color: 'outputTex' },
        } },
    }
    return { id: func, files: {
        'definition.json': source(JSON.stringify(definition)),
        [`glsl/${func}.glsl`]: source(`#version 300 es
precision highp float;
uniform sampler2D inputTex;
out vec4 fragColor;
void main() { fragColor = texelFetch(inputTex, ivec2(gl_FragCoord.xy), 0).${channels}; }`),
        [`wgsl/${func}.wgsl`]: source(`@group(0) @binding(0) var inputTex: texture_2d<f32>;
@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    return textureLoad(inputTex, vec2<i32>(pos.xy), 0).${channels};
}`),
    } }
}

const effects = [filter('swapRedGreen', 'grba'), filter('swapGreenBlue', 'rbga')]
const cases = [false, true].map(changed => {
    const image = new PNG({ width: 16, height: 16 })
    const expected = Buffer.alloc(image.data.length)
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const offset = (16 * y + x) * 4
        const r = x < 6 ? 255 : 0
        const g = y < 9 ? 255 : 0
        const b = changed ? 255 : 0
        image.data.set([r, g, b, 255], offset)
        expected.set([g, b, r, 255], offset)
    }
    const archive = packWorkspace({
        format: 'noisefactor-workspace', version: 2, id: 'media-proof', revision: 0,
        engine: { noisemaker: '2.0.0' }, effects,
        assets: { 'source.png': { encoding: 'binary', data: new Uint8Array(PNG.sync.write(image)) } },
        composition: {
            dsl: 'search synth, user\nmedia(_id: "hero").swapRedGreen().swapGreenBlue().write(o0)\nrender(o0)',
            effectIds: effects.map(effect => effect.id), media: [{ id: 'hero', asset: 'source.png' }],
        },
    })
    return { archive, expected }
})

const root = fileURLToPath(new URL('../../', import.meta.url))
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const base = await acquireServer(undefined, root, effectsDir)
let browser
const captures = []
try {
    browser = await launchShaderTestBrowser()
    for (const backend of ['webgl2', 'webgpu']) {
        const frames = []
        for (const { archive, expected } of cases) {
            const page = await browser.newPage()
            const errors = []
            page.on('pageerror', error => errors.push(error.message))
            page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
            await page.goto(base + '/shaders/tests/blank.html')
            const result = await page.evaluate(async ({ bytes, backend }) => {
                const { unpackWorkspace } = await import('/shaders/src/portable/workspace.js')
                const { CanvasRenderer } = await import('/shaders/src/index.js')
                const ws = unpackWorkspace(new Uint8Array(bytes))
                const canvas = document.body.appendChild(document.createElement('canvas'))
                const renderer = new CanvasRenderer({
                    canvas, width: 16, height: 16, preferWebGPU: backend === 'webgpu',
                    basePath: location.origin, useBundles: true, bundlePath: location.origin + '/effects',
                })
                try {
                    await renderer.loadManifest()
                    await renderer.loadEffects(['synth/media'])
                    const options = { engineVersion: '2.0.0', backend }
                    const diagnostics = await renderer.validateComposition(ws, options)
                    if (diagnostics.length) throw Error(JSON.stringify(diagnostics))
                    const scope = await renderer.registerComposition(ws, options)
                    await renderer.compile(ws.composition.dsl, { scope })
                    renderer.stop()
                    await renderer.applyCompositionMedia(ws)
                    await renderer.render(0)
                    await renderer.render(0)
                    await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone()
                    return { name: renderer.pipeline.backend.getName(), png: canvas.toDataURL() }
                } finally { await renderer.dispose() }
            }, { bytes: Array.from(archive), backend })
            await page.close()
            assert.deepEqual(errors, [])
            assert.equal(result.name.toLowerCase(), backend)
            const frame = PNG.sync.read(Buffer.from(result.png.split(',')[1], 'base64'))
            assert.equal(frame.width, 16)
            assert.equal(frame.height, 16)
            const flipped = Buffer.concat(Array.from({ length: 16 }, (_, y) =>
                expected.subarray((15 - y) * 64, (16 - y) * 64)))
            console.log(backend, frames.length, 'upright:', frame.data.equals(expected),
                'vertical mirror:', frame.data.equals(flipped))
            frames.push(frame.data)
        }
        assert.notDeepEqual(frames[0], frames[1])
        captures.push(frames)
    }
    for (const frames of captures) {
        frames.forEach((frame, i) => assert.ok(frame.equals(cases[i].expected), 'incorrect presented pixels'))
    }
    assert.deepEqual(captures[0], captures[1])
    console.log('v2 composition media: both PNG variants match all presented pixels on WebGL2 and WebGPU')
} finally {
    try { await browser?.close() } finally { releaseServer() }
}
