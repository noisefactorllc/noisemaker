import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { before, after, test } from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { validatePresentedFrame } from './portable-presented-frames.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const directory = path.join(root, 'shaders/tests/fixtures/portable/packages/mrt-dynamic')
const files = fs.readdirSync(directory, { recursive: true }).filter(name => fs.statSync(path.join(directory, name)).isFile())
    .map(name => [name, Array.from(fs.readFileSync(path.join(directory, name)))])
let browser, baseUrl, releaseServer
before(async () => {
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    releaseServer = harness.releaseServer
    const effectsDir = process.env.SHADE_EFFECTS_DIR
    if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
    baseUrl = await harness.acquireServer(0, root, effectsDir)
    browser = await launchShaderTestBrowser()
})
after(async () => {
    try { await browser?.close() }
    finally { if (releaseServer) await releaseServer() }
})

for (const backend of ['webgl2', 'webgpu']) {
    test(`${backend}: Portable parameters, resize, recompile and disposal preserve independent renderer lifetimes`, { timeout: 60000 }, async () => {
        const page = await browser.newPage()
        const errors = []
        const deadline = setTimeout(() => { void page.close().catch(() => {}) }, 55000)
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => {
            if (['error', 'warning'].includes(message.type()) && !isReadbackPerformanceWarning(message.type(), message.text())) errors.push(message.text())
        })
        try {
            await page.goto(`${baseUrl}/shaders/tests/blank.html`)
            const result = await page.evaluate(async ({ backend, baseUrl, files }) => {
                const { CanvasRenderer, loadPortablePackage } = await import(`${baseUrl}/shaders/src/index.js`)
                const { readPresentedCanvas } = await import(`${baseUrl}/shaders/tests/portable-presented-canvas.js`)
                const { checkPresentedTextureFinite } = await import(`${baseUrl}/shaders/tests/portable-presented-finite.js`)
                const loaded = loadPortablePackage(new Map(files.map(([name, bytes]) => [name, new Uint8Array(bytes)])), { backend })
                if (loaded.diagnostics.length) throw new Error(JSON.stringify(loaded.diagnostics))
                const renderers = [], captures = []
                let gpu
                const source = zoom => `search user\nmrtDynamic(zoom: ${zoom}).write(o0)\nrender(o0)`
                async function create(zoom, width = 64, height = 64) {
                    const canvas = document.createElement('canvas')
                    canvas.width = width; canvas.height = height
                    document.body.append(canvas)
                    const renderer = new CanvasRenderer({ canvas, width, height, basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                    const entry = { renderer, canvas }
                    renderers.push(entry)
                    if (renderers.length === 1) await renderer.registerPortableEffect({ ...loaded.definition, shaders: loaded.shaders })
                    await renderer.compile(source(zoom))
                    renderer.stop()
                    if (renderer.pipeline.backend.getName().toLowerCase() !== backend) throw new Error('Wrong GPU backend')
                    const device = renderer.pipeline.backend
                    const info = device.device?.adapterInfo
                    const debug = device.gl?.getExtension('WEBGL_debug_renderer_info')
                    const identity = backend === 'webgl2' ? (debug ? device.gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : '') :
                        (info ? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') : '')
                    if (!identity || /swiftshader|llvmpipe|lavapipe|software|basic render|\bwarp\b/i.test(identity)) throw new Error(`Unqualified GPU: ${identity}`)
                    if (gpu && gpu !== identity) throw new Error('GPU changed between renderer lifetimes')
                    gpu = identity
                    return entry
                }
                async function observe(entry, name, zoom) {
                    const { renderer, canvas } = entry
                    const device = renderer.pipeline.backend
                    const originalPresent = device.present, originalExecute = device.executePass
                    let frame, finite, presentCount = 0, targetPassCount = 0
                    device.executePass = function (pass, ...args) {
                        const result = originalExecute.call(this, pass, ...args)
                        if (pass.effectKey === 'user.mrtDynamic') targetPassCount++
                        return result
                    }
                    device.present = function (...args) {
                        const result = originalPresent.apply(this, args)
                        frame = readPresentedCanvas(canvas)
                        finite = checkPresentedTextureFinite(this, args[0])
                        presentCount++
                        return result
                    }
                    try {
                        await renderer.render(0)
                        if (!frame || !finite) throw new Error(`${name}: no real presentation`)
                        const { samples } = await finite
                        const pass = renderer.pipeline.graph.passes.find(item => item.effectKey === 'user.mrtDynamic' && item.name === 'cells')
                        const cellSizes = Object.values(pass.outputs).map(id => {
                            const texture = device.textures.get(id)
                            return [texture.width, texture.height]
                        })
                        captures.push({ name, zoom, ...frame, finiteSamples: samples, presentCount, targetPassCount, cellSizes })
                    } finally { device.present = originalPresent; device.executePass = originalExecute }
                }
                let releasedTextures
                try {
                    const first = await create(8), other = await create(4)
                    await observe(first, 'initial', 8)
                    await observe(other, 'other-initial', 4)
                    first.renderer.applyStepParameterValues({ step_0: { zoom: 2 } })
                    await observe(first, 'parameter-change', 2)
                    await observe(other, 'other-after-parameter', 4)
                    const parameterReference = await create(2)
                    await observe(parameterReference, 'parameter-reference', 2)
                    first.canvas.width = 32; first.canvas.height = 48
                    first.renderer.resize(32, 48)
                    await observe(first, 'resized', 2)
                    const resizeReference = await create(2, 32, 48)
                    await observe(resizeReference, 'resize-reference', 2)
                    await first.renderer.compile(source(16))
                    first.renderer.stop()
                    await observe(first, 'recompiled', 16)
                    const recompileReference = await create(16, 32, 48)
                    await observe(recompileReference, 'recompile-reference', 16)
                    const oldBackend = first.renderer.pipeline.backend
                    await first.renderer.dispose()
                    releasedTextures = oldBackend.textures.size
                    await observe(other, 'other-after-dispose', 4)
                    const nextLifetime = await create(8)
                    await observe(nextLifetime, 'next-lifetime', 8)
                    await observe(other, 'other-after-next-lifetime', 4)
                    return { captures, releasedTextures, gpu }
                } finally {
                    for (const { renderer, canvas } of renderers) {
                        try { await renderer.dispose() }
                        finally { canvas.remove() }
                    }
                }
            }, { backend, baseUrl, files })
            assert.deepEqual(errors, [], 'Lifecycle operations must not emit browser errors')
            assert.ok(result.gpu, 'The qualified GPU must be identified')
            assert.equal(result.releasedTextures, 0, 'Disposal must release the old GPU textures')
            const frames = new Map()
            for (const capture of result.captures) {
                const frame = validatePresentedFrame(capture, [capture.width, capture.height])
                assert.ok(capture.finiteSamples >= capture.width * capture.height * 4)
                assert.deepEqual(capture.cellSizes, [[capture.width / capture.zoom, capture.height / capture.zoom], [capture.width / capture.zoom, capture.height / capture.zoom]],
                    `${capture.name}: dynamic textures must use the current size and parameter`)
                frames.set(capture.name, frame)
            }
            assert.equal(frames.size, 12, 'Every lifecycle transition must present a frame')
            for (const [changed, reference] of [['parameter-change', 'parameter-reference'], ['resized', 'resize-reference'], ['recompiled', 'recompile-reference'], ['next-lifetime', 'initial']]) {
                assert.equal(frames.get(changed).sha256, frames.get(reference).sha256, `${changed}: pixels must match a fresh renderer with the same settings`)
            }
            assert.notEqual(frames.get('initial').sha256, frames.get('parameter-change').sha256, 'The changed parameter must affect real pixels')
            assert.notEqual(frames.get('resized').sha256, frames.get('recompiled').sha256, 'Recompile must affect real pixels')
            for (const name of ['other-after-parameter', 'other-after-dispose', 'other-after-next-lifetime']) {
                assert.equal(frames.get(name).sha256, frames.get('other-initial').sha256, `${name}: the other renderer must remain unchanged`)
            }
        } finally { clearTimeout(deadline); await page.close() }
    })
}
