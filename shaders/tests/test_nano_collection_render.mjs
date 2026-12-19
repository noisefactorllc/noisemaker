// Exercise each Nano starter through the catalog and its original user ZIP identity.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { withPageDeadline } from '../../scripts/lib/agreement-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { collectionPackage, packageEntries, zipEntries } from '../../scripts/package-portable.mjs'
import { validatePortable } from '../../scripts/validate-portable.mjs'
import { acquireServer, releaseServer } from '../../vendor/shade-mcp/harness/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const catalog = path.join(root, 'shaders/effects/nano')
const collection = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-nano-'))
process.once('exit', () => fs.rmSync(collection, { recursive: true, force: true }))
const builtins = new Map()
for (const entry of fs.readdirSync(catalog, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(catalog, entry.name)
    const definition = JSON.parse(fs.readFileSync(path.join(dir, 'definition.json')))
    assert.equal(definition.func, entry.name)
    assert.equal(definition.namespace, 'nano')
    assert.equal(definition.defaultProgram, 'search nano\n\n' + entry.name + '().write(o0)\nrender(o0)')
    const folder = collectionPackage(dir, collection)
    builtins.set(path.basename(folder), {
        effectId: definition.namespace + '/' + entry.name,
        func: definition.func,
        program: definition.defaultProgram,
    })
}
const output = path.join(root, 'shaders/tests/.artifacts/nano')
const ids = fs.readdirSync(collection, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name).sort()
const selection = process.argv.slice(2).filter(arg => !arg.startsWith('--'))
const capture = process.argv.includes('--capture')
const width = capture ? 480 : 160
const height = capture ? 270 : 90
if (selection.length === 0) assert.equal(ids.length, 100)
const funcs = new Set()
const kernels = new Set()
const jobs = []
let layout
for (const id of selection.length ? selection : ids) {
    assert(ids.includes(id), id)
    const dir = path.join(collection, id)
    const def = JSON.parse(fs.readFileSync(path.join(dir, 'definition.json')))
    assert.equal(def.namespace, 'user')
    assert.equal(def.version, 2)
    assert.deepEqual(Object.keys(def.passes), ['specimen', 'detector', 'objective'], id)
    assert.equal(def.defaultProgram, `search user\n\n${def.func}().write(o0)\nrender(o0)`, id)
    assert.equal(def.func, 'nano' + id.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join(''))
    assert(!funcs.has(def.func), id)
    funcs.add(def.func)
    assert.deepEqual(Object.keys(def.globals), ['zoom', 'rotation', 'phase', 'shape', 'relief', 'motion', 'focus', 'aperture', 'tilt', 'rack', 'parallax', 'detector', 'azimuth', 'stain', 'hueRotation'])
    const controls = structuredClone(def.globals)
    assert(def.starter && controls.shape.ui.label.trim(), id)
    assert.deepEqual(Object.values(controls).map(ctrl => ctrl.ui.category), ['view', 'view', 'view', undefined, undefined, 'motion', 'lens', 'lens', 'lens', 'lens', 'lens', 'edges', 'lighting', 'color', 'color'])
    for (const [name, control] of Object.entries(controls)) {
        assert.equal(control.ui.control, 'slider', id)
        assert.equal(control.uniform, name, id)
        assert(control.default >= control.min && control.default <= control.max, name)
    }
    delete controls.shape.ui.label
    layout ??= controls
    assert.deepEqual(controls, layout, id)
    for (const backend of ['webgl2', 'webgpu']) assert.deepEqual(await validatePortable(dir, { backend }), [], id)
    const kernel = fs.readFileSync(path.join(dir, 'glsl', def.func + '.glsl'), 'utf8').split('vec4 specimen(')[1]?.split('vec4 renderAt(')[0]
    assert(kernel, id)
    const structure = kernel.replace(/\/\/[^\n]*|\b\d+(?:\.\d+)?\b|\s+/g, '')
    assert(structure && !kernels.has(structure), id)
    kernels.add(structure)
    const bytes = zipEntries(packageEntries(dir))
    if (capture) {
        fs.mkdirSync(output, { recursive: true })
        fs.writeFileSync(path.join(output, id + '.zip'), bytes)
    }
    jobs.push({ id, builtin: builtins.get(id), bytes: Array.from(bytes) })
}

async function render(page, backend, job) {
    return withPageDeadline(page, () => page.evaluate(async ({ bytes, builtin, backend, width, height }) => {
        const { CanvasRenderer, loadPortablePackage } = await import('/shaders/src/index.js')
        const { fileMapFromZip } = await import('/shaders/src/portable/package.js')
        const { readPresentedCanvas } = await import('/shaders/tests/portable-presented-canvas.js')
        const { checkPresentedTextureFinite } = await import('/shaders/tests/portable-presented-finite.js')
        const canvas = document.createElement('canvas')
        const renderer = new CanvasRenderer({ canvas, width, height, basePath: location.origin + '/shaders', preferWebGPU: backend === 'webgpu' })
        try {
            const archive = await fileMapFromZip(new Uint8Array(bytes))
            const data = loadPortablePackage(archive.files, { backend })
            if (data.diagnostics.length) throw new Error(JSON.stringify(data.diagnostics))
            await renderer.loadManifest()
            if (renderer.manifest[builtin.effectId]?.starter !== true) {
                throw new Error('Missing or misclassified built-in ' + builtin.effectId)
            }
            await renderer.loadEffects([builtin.effectId])
            await renderer.registerPortableEffect({ ...data.definition, shaders: data.shaders })
            let frame, finite
            const captureProgram = async program => {
                await renderer.compile(program)
                renderer.stop()
                await renderer.pipeline.whenAsyncInitsSettled()
                const device = renderer.pipeline.backend
                if (device.getName().toLowerCase() !== backend) throw new Error('Actual backend ' + device.getName())
                const present = device.present.bind(device)
                device.present = (...args) => {
                    const result = present(...args)
                    frame = readPresentedCanvas(canvas)
                    finite = checkPresentedTextureFinite(device, args[0])
                    return result
                }
                return () => { device.present = present }
            }
            const draw = async phase => {
                frame = null
                await renderer.render(phase)
                if (!frame || frame.width !== width || frame.height !== height) throw new Error('Presentation failed')
                await finite
                for (let i = 3; i < frame.data.length; i += 4) {
                    if (frame.data[i] !== 255) throw new Error('Unexpected transparency')
                }
                return frame.data
            }
            const restoreZip = await captureProgram(data.definition.defaultProgram)
            const portable = [await draw(0), await draw(0.31), await draw(0.73)]
            restoreZip()
            const restore = await captureProgram(builtin.program)
            const frames = []
            for (const t of [0, 0.31, 0.35, 0.39, 0.43, 0.73]) frames.push(await draw(t))
            for (const [i, index] of [0, 1, 5].entries()) {
                if (portable[i].some((value, j) => value !== frames[index][j])) {
                    throw new Error('Portable and built-in frames differ for ' + builtin.effectId)
                }
            }
            const delta = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / (width * height * 3)
            const seam = delta(frames[0], await draw(1))
            // Endpoints alone would miss a non-periodic term hidden by fract(time).
            let localWrap = 0
            const compareLocalWrap = (a, b) => {
                for (let y = 0; y < height; y += 16) {
                    for (let x = 0; x < width; x += 16) {
                        let error = 0
                        const rows = Math.min(height - y, 16)
                        const cols = Math.min(width - x, 16)
                        for (let i = y; i < y + rows; i++) {
                            const start = 4 * (i * width + x)
                            for (let j = start; j < start + 4 * cols; j++) error += Math.abs(a[j] - b[j])
                        }
                        localWrap = Math.max(localWrap, error / (rows * cols * 3))
                    }
                }
            }
            const wrap = Math.max(delta(frames[0], await draw(1 - 1e-5)), delta(frames[0], await draw(1e-5)))
            // In a fast pan, a tiny bright detail can cross a pixel in the
            // wider interval. Sample closer to the seam for the local check.
            compareLocalWrap(frames[0], await draw(1 - 1e-6))
            compareLocalWrap(frames[0], await draw(1e-6))
            const replay = delta(frames[1], await draw(0.31))
            // Inspect a short continuous gesture between arbitrary seeks.
            // Coarse cells suppress subpixel flicker that can otherwise look like motion.
            const thumbnail = pixels => {
                const cells = new Float32Array(20 * 10 * 3)
                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width; x++) {
                        const cell = (Math.floor(y * 10 / height) * 20 + Math.floor(x * 20 / width)) * 3
                        const offset = (y * width + x) * 4
                        for (let i = 0; i < 3; i++) cells[cell + i] += pixels[offset + i]
                    }
                }
                return cells
            }
            const small = frames.slice(1, 5).map(thumbnail)
            const motion = small.slice(1).map((frame, i) => delta(frame, small[i]))
            const step = renderer.pipeline.graph.passes.find(pass => pass.effectFunc === builtin.func).stepIndex
            const change = {}
            const set = values => renderer.applyStepParameterValues({ ['step_' + step]: values })
            const controls = data.definition.globals
            for (const [key, value] of Object.entries({ zoom: 1.37, rotation: 34.92, phase: 0.18, shape: 0.97, relief: 0, motion: 0, focus: 0.12, aperture: 1, tilt: 0.04, rack: 1, parallax: 0.93, detector: 0, azimuth: 0.82, stain: 0, hueRotation: 82.8 })) {
                set({ [key]: value })
                const altered = await draw(0.31)
                change[key] = delta(altered, frames[1])
                // The focus sweep crosses the focal plane twice per loop.
                if (key === 'rack') change[key] = Math.max(change[key], delta(await draw(0), frames[0]))
                if (key === 'motion' && delta(altered, await draw(0.6)) !== 0) throw new Error('Frozen specimen changed')
                set({ [key]: controls[key].default })
            }
            set({ motion: 0.38 })
            change.partialMotion = delta(await draw(0.31), frames[1])
            // With motion at zero the phase control scrubs the specimen by hand.
            set({ motion: 0, phase: 0.31 })
            const scrub = await draw(0.17)
            if (delta(scrub, frames[1]) !== 0) throw new Error('Held frame differs from playback')
            if (delta(scrub, await draw(0.84)) !== 0) throw new Error('Scrub position drifted')
            set({ phase: 0 })
            if (delta(scrub, await draw(0.17)) <= 0.05) throw new Error('Scrub position ignored')
            // Exercise the limits in combination, including the smallest visible features.
            for (const params of [{ zoom: 0.35, shape: 0 }, { zoom: 3, shape: 1 }]) {
                set({ ...params, relief: 1, motion: 1 })
                frames.push(await draw(0.123))
            }
            restore()
            // Transfer only frames needed for backend comparison.
            const encoded = []
            for (const frame of frames) {
                let data = ''
                for (let i = 0; i < frame.length; i += 8192) data += String.fromCharCode(...frame.slice(i, i + 8192))
                encoded.push(btoa(data))
            }
            return { change, motion, seam, wrap, localWrap, replay, encoded }
        } catch (error) {
            throw error instanceof Error ? error : new Error(JSON.stringify(error))
        } finally {
            await renderer.dispose({ loseContext: backend === 'webgl2' })
        }
    }, { bytes: job.bytes, builtin: job.builtin, backend, width, height }))
}

const baseUrl = await acquireServer(0, root, path.join(root, 'shaders/effects'))
let browser
const failures = []
try {
    browser = await launchShaderTestBrowser()
    const pages = {}
    const messages = []
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage()
        pages[backend] = page
        page.on('console', msg => {
            if (['error', 'warning'].includes(msg.type()) && !isReadbackPerformanceWarning(msg.type(), msg.text())) messages.push(msg.text())
        })
        page.on('pageerror', err => messages.push(err.message))
        await page.goto(baseUrl + '/shaders/tests/blank.html')
    }
    for (const job of jobs) {
        try {
            const gl = await render(pages.webgl2, 'webgl2', job)
            const gpu = await render(pages.webgpu, 'webgpu', job)
            const a = gl.encoded.map(s => Buffer.from(s, 'base64'))
            const b = gpu.encoded.map(s => Buffer.from(s, 'base64'))
            if (capture) {
                // Keep shared composition and lighting changes visible across the loop.
                for (const f of [0, 1, 5]) {
                    fs.writeFileSync(path.join(output, job.id + '-' + f + '.png'), PNG.sync.write({ width, height, data: a[f] }))
                }
            }
            const errors = a.map((data, f) => data.reduce((sum, v, i) => sum + Math.abs(v - b[f][i]), 0) / (width * height * 3))
            for (const [index, data] of a.entries()) {
                for (let y = 0; y < height; y += 16) {
                    for (let x = 0; x < width; x += 16) {
                        let error = 0
                        const rows = Math.min(height - y, 16)
                        const cols = Math.min(width - x, 16)
                        for (let i = y; i < y + rows; i++) {
                            const start = 4 * (i * width + x)
                            for (let j = start; j < start + 4 * cols; j++) error += Math.abs(data[j] - b[index][j])
                        }
                        assert(error / (rows * cols * 3) < 2, `Local backend difference at frame ${index}, tile ${x},${y}`)
                    }
                }
            }
            console.log(job.id, 'motion', Math.min(...gl.motion).toFixed(3), 'RGB MAE', Math.max(...errors).toFixed(4),
                'wrap', Math.max(gl.wrap, gpu.wrap).toFixed(4), 'worst tile', Math.max(gl.localWrap, gpu.localWrap).toFixed(4))
            for (const result of [gl, gpu]) {
                assert.equal(result.seam, 0, 'loop endpoints')
                assert.equal(result.replay, 0, 'seek replay')
                assert(result.motion.every(n => n > 0.5), 'quiet passage stalled ' + result.motion.join(', '))
                assert(result.wrap < 1, 'visible seam before wrap ' + result.wrap)
                assert(result.localWrap < 2, 'local seam before wrap ' + result.localWrap)
                for (const [key, delta] of Object.entries(result.change)) assert(delta > 0.05, key + ' unresponsive')
            }
            assert(Math.max(...errors) < 1, 'backend mean pixel difference')
            assert.deepEqual(messages, [])
        } catch (error) {
            console.error(job.id, String(error).slice(0, 600), messages.join(' ').slice(0, 400))
            failures.push(job.id)
        }
        messages.length = 0
    }
    assert.deepEqual(failures, [])
} finally {
    await browser?.close()
    await releaseServer()
}
