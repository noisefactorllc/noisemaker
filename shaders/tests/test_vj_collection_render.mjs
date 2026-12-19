// Exercise the ZIP import and the exact programs a VJ gets on opening a package.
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
const catalog = path.join(root, 'shaders/effects/vj')
const collection = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-vj-'))
process.once('exit', () => fs.rmSync(collection, { recursive: true, force: true }))
const builtins = new Map()
for (const entry of fs.readdirSync(catalog, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(catalog, entry.name)
    const definition = JSON.parse(fs.readFileSync(path.join(dir, 'definition.json')))
    assert.equal(definition.func, entry.name)
    assert.equal(definition.namespace, 'vj')
    const folder = collectionPackage(dir, collection)
    builtins.set(path.basename(folder), {
        effectId: definition.namespace + '/' + entry.name,
        program: definition.defaultProgram,
    })
}
const output = path.join(root, 'shaders/tests/.artifacts/vj')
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
    assert(!funcs.has(def.func), id)
    funcs.add(def.func)
    assert.deepEqual(Object.keys(def.globals), ['zoom', 'phase', 'hue', 'glow', 'backdrop'])
    const controls = structuredClone(def.globals)
    delete controls.hue.default
    layout ??= controls
    assert.deepEqual(controls, layout, id)
    for (const backend of ['webgl2', 'webgpu']) assert.deepEqual(await validatePortable(dir, { backend }), [], id)
    const kernel = fs.readFileSync(path.join(dir, 'glsl', def.func + '.glsl'), 'utf8').split('const float TAU')[1]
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
    return withPageDeadline(page, () => page.evaluate(async ({ bytes, builtin, backend, width, height, capture }) => {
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
            if (renderer.manifest[builtin.effectId]?.starter !== data.definition.starter) {
                throw new Error('Missing or misclassified built-in ' + builtin.effectId)
            }
            await renderer.loadEffects([builtin.effectId])
            if (!data.definition.starter) {
                await renderer.loadEffects(['synth/noise', 'synth/solid', 'synth/polygon'])
            }
            await renderer.registerPortableEffect({ ...data.definition, shaders: data.shaders })
            const audio = renderer.setAudioState()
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
            const draw = async (phase, w = width, h = height) => {
                frame = null
                await renderer.render(phase)
                if (!frame || frame.width !== w || frame.height !== h) throw new Error('Presentation failed')
                await finite
                return frame.data
            }
            const restoreBuiltin = await captureProgram(builtin.program)
            audio.setBands(0.64, 0.46, 0.72)
            const builtInFrame = await draw(0.31)
            const { checkCollectionCamera } = await import('/shaders/tests/helpers/collection-camera.js')
            await checkCollectionCamera(renderer, data, builtInFrame, draw)
            restoreBuiltin()
            // Silence must reproduce a plain call with the same upstream source.
            const defaultProgram = data.definition.defaultProgram
            const call = defaultProgram.slice(defaultProgram.indexOf(data.definition.func + '('), defaultProgram.indexOf('.write('))
            const restorePlain = await captureProgram(defaultProgram.replace(call, data.definition.func + '()'))
            audio.setBands(0, 0, 0)
            const initial = await draw(0.31)
            restorePlain()
            const restore = await captureProgram(defaultProgram)
            const frames = []
            const samples = [[0, 0, 0, 0], [0.31, 0, 0, 0], [0.31, 1, 0, 0], [0.31, 0, 1, 0],
                [0.31, 0, 0, 1], [0.31, 0.64, 0.46, 0.72], [1, 0, 0, 0]]
            for (const [phase, low, mid, high] of samples) {
                audio.setBands(low, mid, high)
                frames.push(await draw(phase))
            }
            if (builtInFrame.some((v, i) => v !== frames[5][i])) {
                throw new Error('Portable and built-in frames differ for ' + builtin.effectId)
            }
            if (initial.some((v, i) => v !== frames[1][i])) {
                throw new Error('Silent automation must match the defaults for ' + builtin.effectId)
            }
            const delta = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / (width * height * 3)
            const change = frames.slice(0, 5).map(f => delta(f, frames[1]))
            const seam = delta(frames[0], frames.at(-1))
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
            let wrap = Math.max(delta(frames[0], await draw(1 - 1e-5)), delta(frames[0], await draw(1e-5)))
            // In a fast pan, a tiny bright detail can cross a pixel in the
            // wider interval. Sample closer to the seam for the local check.
            compareLocalWrap(frames[0], await draw(1 - 1e-6))
            compareLocalWrap(frames[0], await draw(1e-6))
            audio.setBands(0.64, 0.46, 0.72)
            const start = await draw(0)
            wrap = Math.max(wrap, delta(start, await draw(1 - 1e-5)), delta(start, await draw(1e-5)))
            compareLocalWrap(start, await draw(1 - 1e-6))
            compareLocalWrap(start, await draw(1e-6))
            audio.setBands(0, 0, 0)
            const replay = delta(frames[1], await draw(0.31))
            // Inspect a short continuous gesture independently of the audio envelopes.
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
            const stills = [frames[1]]
            for (const phase of [0.35, 0.39, 0.43]) stills.push(await draw(phase))
            const small = stills.map(thumbnail)
            const motion = small.slice(1).map((frame, i) => delta(frame, small[i]))
            frames.push(...stills.slice(1))

            // Matched compositions at rest and with successive bands prominent.
            if (capture) {
                for (const [phase, low, mid, high] of [[0.037, 0, 0, 0], [0.263, 0.86, 0.19, 0.17],
                    [0.545, 0.21, 0.87, 0.32], [0.812, 0.56, 0.49, 1]]) {
                    audio.setBands(low, mid, high)
                    frames.push(await draw(phase))
                }
                audio.setBands(0, 0, 0)
            }
            const step = renderer.pipeline.graph.passes.find(pass => pass.effectFunc === data.definition.func).stepIndex
            for (const backdrop of [0, 0.5]) {
                renderer.applyStepParameterValues({ ['step_' + step]: { backdrop } })
                const layer = await draw(0.31)
                // On the presented canvas RGB is straight. Its premultiplied value must
                // match the opaque frame when only background opacity changes.
                const original = frames[1]
                for (let i = 0; i < layer.length; i += 4) {
                    const alpha = layer[i + 3]
                    const peak = Math.max(original[i], original[i + 1], original[i + 2])
                    if (Math.abs(alpha - (peak + backdrop * (255 - peak))) > 2) throw new Error('Backdrop coverage ' + alpha + ' for peak ' + peak)
                    for (let c = 0; c < 3; c++) {
                        if (Math.abs(layer[i + c] * alpha / 255 - original[i + c]) > 2) throw new Error('Layer brightness changed')
                    }
                }
            }
            restore()
            if (!data.definition.starter) {
                // Vary source coverage only. Replace the starter, keeping the same VJ filter.
                const source = data.definition.defaultProgram.replace(/noise\([^)]*\)/, 'solid(color: #438fec, alpha: 1)')
                if (source === data.definition.defaultProgram) throw new Error('No replaceable input')
                const restoreSource = await captureProgram(source)
                const reference = await draw(0.31)
                if (delta(reference, frames[1]) < 1) throw new Error('Input replacement had no effect')
                const inputStep = renderer.pipeline.graph.passes.find(pass => pass.effectFunc === 'solid').stepIndex
                renderer.applyStepParameterValues({ ['step_' + inputStep]: { alpha: 0.5 } })
                const layer = await draw(0.31)
                for (let i = 0; i < layer.length; i += 4) {
                    if (Math.abs(layer[i + 3] - 127.5) > 1) throw new Error('Input coverage lost')
                    for (let c = 0; c < 3; c++) {
                        if (Math.abs(layer[i + c] - reference[i + c]) > 3) throw new Error('Input premultiplied twice')
                    }
                }
                restoreSource()
                const square = source.replace(/solid\([^)]*\)/, 'polygon(sides: 4, radius: 0.64, smooth: 0, bgAlpha: 0)')
                if (data.definition.func === 'vjRollerGhost') {
                    // A white square with transparent surroundings. At the left edge
                    // the displaced reflection samples outside the square.
                    const restoreMask = await captureProgram(square)
                    const pixels = await draw(0)
                    const row = Math.floor(height * (0.5 - 0.25 / 1.74))
                    const x = Math.floor(width * 0.5 - height * 0.166)
                    const edge = 4 * (row * width + x)
                    if (pixels[3] !== 0 || pixels[edge + 3] !== 255) throw new Error('Missing transparent edge')
                    if (Math.min(...pixels.slice(edge, edge + 3)) < 182) throw new Error('Empty reflection darkened the source')
                    restoreMask()
                }
                // Inject a bright emitter only where the warped input is fully
                // transparent. No light should reach the opaque black shape.
                const probe = structuredClone(data.shaders)
                const stage = probe[data.definition.func]
                const key = backend === 'webgpu' ? 'wgsl' : 'glsl'
                const vector = key === 'glsl' ? 'vec3' : 'vec3f'
                const hidden = vector + '(8.0) * (1.0 - step(0.000001, sampleColor.a))'
                const fixture = stage[key].replaceAll('clamp(col,', 'clamp(' + hidden + ',')
                if (fixture === stage[key]) throw new Error('Missing radiance output')
                // The probe alone uses the high band to control the coverage
                // of the synthetic light independently of the polygon.
                stage[key] = fixture.replaceAll(', sampleColor.a);', ', max(sampleColor.a, 0.00025 * hue));')
                if (stage[key] === fixture) throw new Error('Missing filter coverage')
                const func = data.definition.func + 'Coverage'
                await renderer.registerPortableEffect({ ...data.definition, func, shaders: probe })
                const restoreProbe = await captureProgram(square.replace(call, func + '(hue: audio(band: high))'))
                const mask = await draw(0)
                let visible = 0
                for (let i = 0; i < mask.length; i += 4) {
                    if (mask[i + 3] === 255) visible++
                    if (mask[i + 3] > 0 && mask[i] > 1) throw new Error('Hidden emitter leaked through the mask')
                }
                if (!visible || visible === width * height) throw new Error('Empty coverage probe')
                audio.setBands(0, 0, 1)
                const faint = await draw(0)
                for (let i = 0; i < mask.length; i += 4) {
                    if (mask[i + 3] === 255 && faint[i] > 2) throw new Error('Faint emitter became opaque during blur')
                }
                restoreProbe()
            }
            // Exercise partial and whole bloom footprints. Equal emitters
            // on opposite edges must light the adjacent black pixels equally.
            if (['vjJellyCircuit', 'vjGlassRain'].includes(data.definition.func)) {
                const probe = structuredClone(data.shaders)
                const stage = probe[data.definition.func]
                const key = backend === 'webgpu' ? 'wgsl' : 'glsl'
                const coord = key === 'glsl' ? 'gl_FragCoord.xy' : 'position.xy'
                const vector = key === 'glsl' ? 'vec3' : 'vec3f'
                const pair = key === 'glsl' ? 'vec2' : 'vec2f'
                const border = 'min(' + coord + ', resolution - ' + coord + ')'
                const edge = vector + '(4.0 * (' + pair + '(1.0) - step(' + pair + '(1.0), ' + border + ')), 0.0)'
                const fixture = stage[key].replaceAll('clamp(col,', 'clamp(' + edge + ',')
                if (fixture === stage[key]) throw new Error('Missing bloom fixture output')
                stage[key] = fixture
                const func = data.definition.func + 'EdgeLight'
                await renderer.registerPortableEffect({ ...data.definition, func, shaders: probe })
                const program = data.definition.defaultProgram.replace(data.definition.func, func)
                    .replace(/noise\([^)]*\)/, 'solid(color: #000000, alpha: 1)')
                const restoreEdge = await captureProgram(program)
                for (const [w, h] of [[width + 3, height + 1], [width, Math.ceil(height / 8) * 8]]) {
                    canvas.width = w
                    canvas.height = h
                    // The renderer batches the canvas dimension changes in a microtask.
                    await Promise.resolve()
                    if (renderer.pipeline.width !== w || renderer.pipeline.height !== h) {
                        throw new Error('Bloom fixture did not resize')
                    }
                    const pixels = await draw(0, w, h)
                    const x = Math.floor(w / 2)
                    const y = Math.floor(h / 2)
                    const left = pixels[4 * (y * w + 1)]
                    const right = pixels[4 * (y * w + w - 2)]
                    const top = pixels[4 * (w + x) + 1]
                    const bottom = pixels[4 * ((h - 2) * w + x) + 1]
                    if (Math.min(left, right, top, bottom) < 4 ||
                        Math.abs(left - right) > 2 || Math.abs(top - bottom) > 2) {
                        throw new Error(`Unequal edge bloom at ${w}x${h}: ${left}, ${right}, ${top}, ${bottom}`)
                    }
                }
                restoreEdge()
            }
            // Keep test transport compact when retaining the performed frame.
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
    }, { bytes: job.bytes, builtin: job.builtin, backend, width, height, capture }))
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
                fs.writeFileSync(path.join(output, job.id + '.png'), PNG.sync.write({ width, height, data: a[5] }))
                const writeStrip = (suffix, frames) => {
                    const strip = new PNG({ width: width * frames.length, height })
                    const row = width * 4
                    for (const [index, frame] of frames.entries()) {
                        for (let y = 0; y < height; y++) {
                            frame.copy(strip.data, (y * frames.length + index) * row, y * row, (y + 1) * row)
                        }
                    }
                    fs.writeFileSync(path.join(output, job.id + suffix), PNG.sync.write(strip))
                }
                writeStrip('-motion.png', [a[1], ...a.slice(-7, -4)])
                writeStrip('-strip.png', a.slice(-4))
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
            console.log(job.id, 'motion/low/mid/high', gl.change.filter((_, i) => i !== 1).map(n => n.toFixed(3)).join(' '), 'RGB MAE', Math.max(...errors).toFixed(4),
                'wrap', Math.max(gl.wrap, gpu.wrap).toFixed(4), 'worst tile', Math.max(gl.localWrap, gpu.localWrap).toFixed(4))
            for (const result of [gl, gpu]) {
                assert.equal(result.seam, 0, 'loop endpoints')
                assert.equal(result.replay, 0, 'seek replay')
                assert(result.motion.every(n => n > 0.5), 'quiet passage stalled ' + result.motion.join(', '))
                assert(result.wrap < 1, 'visible seam before wrap ' + result.wrap)
                assert(result.localWrap < 2, 'local seam before wrap ' + result.localWrap)
                assert(result.change.every((n, i) => i === 1 || n > 0.05), 'motion or band unresponsive')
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
