import { test, expect } from '@playwright/test'

// Display P3 frame export. A display-p3 descriptor converts surface values to
// Display P3, and every frame names its color space; an srgb descriptor
// delivers bounded bytes or extended half-floats. The pipeline's own sink descriptor
// stays srgb. Headless Chromium, on both backends: Display P3 colors written
// by solid(), and the Display P3 photo read by media(), in programs that
// declare `gamut p3`.

test.use({ headless: true })

const FIXTURE = '/shaders/tests/fixtures/wide-gamut/display-p3-photo.png'
const PHOTO_WIDTH = 5
const STRAIGHT = [['srgb', 'straight'], ['display-p3', 'straight']]

const STUB_P3 = () => {
    const query = new EventTarget()
    query.media = '(color-gamut: p3)'
    query.matches = true
    const matchMedia = window.matchMedia.bind(window)
    window.matchMedia = media => media === '(color-gamut: p3)' ? query : matchMedia(media)
}

// Display P3 red, and Display P3 (0.9, 0.2, 0.1), in extended sRGB.
const P3_RED = [1.0930, -0.2267, -0.1501]
const P3_ORANGE_RED = [0.9809, 0.0178, -0.0789]
const solidProgram = (declared, color, alpha = 1) =>
    `search synth\n${declared ? 'gamut p3\n' : ''}solid(color: [${color.join(', ')}], alpha: ${alpha}).write(o0)\nrender(o0)`
const photoProgram = declared => `search synth\n${declared ? 'gamut p3\n' : ''}media(imageSize: [${PHOTO_WIDTH}, 1]).write(o0)\nrender(o0)`

async function open(page) {
    await page.addInitScript(STUB_P3)
    await page.route('**/__frame-export-display-p3__', route => route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="icon" href="data:,"><canvas id="c"></canvas>'
    }))
    await page.goto('/__frame-export-display-p3__')
}

// In the page: compile the program, upload the photo when it reads media,
// register a host sink that exports each submitted frame through one queue
// per [colorSpace, alphaMode] of `exports`, render, and return each frame,
// keyed 'colorSpace/alphaMode', with the descriptor the sink received.
const RUN = async ({ dsl, preferWebGPU, width, height, photo, colorOutput, toneMapping, exports, format = 'rgba8unorm', readCanvas = false, shaderOverrides = null, effects = [] }) => {
    const { CanvasRenderer } = await import('/shaders/src/index.js')
    const webgpuAvailable = typeof navigator !== 'undefined' && Boolean(navigator.gpu) &&
        await navigator.gpu.requestAdapter().then(Boolean, () => false)
    const canvas = document.getElementById('c')
    canvas.width = width
    canvas.height = height
    const renderer = new CanvasRenderer({ canvas, width, height, basePath: '/dist', useBundles: true, bundlePath: '/dist/effects', preferWebGPU, colorOutput, toneMapping })
    await renderer.loadManifest()
    await renderer.loadEffects(['synth/solid', 'synth/media', ...effects])
    await renderer.compile(dsl, shaderOverrides ? { shaderOverrides } : {})
    renderer.stop()
    let photoP3 = null
    if (photo) {
        const image = new Image()
        image.src = photo
        await image.decode()
        renderer.updateTextureFromSource(renderer.getMediaSteps()[0].textureId, image, { flipY: false })
        // The photo's own Display P3 bytes.
        const context = document.createElement('canvas').getContext('2d', { colorSpace: 'display-p3', willReadFrequently: true })
        context.canvas.width = width
        context.canvas.height = height
        context.drawImage(image, 0, 0)
        photoP3 = Array.from(context.getImageData(0, 0, width, height, { colorSpace: 'display-p3' }).data)
    }
    const errors = []
    const queues = exports.map(() => renderer.createFrameExportQueue({ slots: 2, onError: error => errors.push(String(error?.message ?? error)) }))
    const half = bits => {
        const e = (bits >> 10) & 31, f = bits & 1023, s = bits >> 15 ? -1 : 1
        if (e === 31) throw new Error('Nonfinite half-float readback')
        return s * (e === 0 ? f * 2 ** -24 : (1 + f / 1024) * 2 ** (e - 15))
    }
    const frames = {}
    const descriptors = []
    let capture = false
    const removeSink = renderer.addSink({
        configure(descriptor) {
            descriptors.push({ ...descriptor })
            queues.forEach((queue, index) => queue.configure({ ...descriptor, format, colorSpace: exports[index][0], alphaMode: exports[index][1] }))
        },
        submit(textureId, timestamp) {
            if (!capture) return true
            queues.forEach((queue, index) => queue.enqueue(textureId, timestamp, frame => {
                const data = frame.format === 'rgba16float'
                    ? Array.from(new Uint16Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength / 2), half)
                    : Array.from(frame.data)
                frames[exports[index].join('/')] = {
                    colorSpace: frame.colorSpace, width: frame.width, height: frame.height,
                    format: frame.format, rowStride: frame.rowStride, data
                }
            }))
            return true
        },
        close(options) {
            for (const queue of queues) queue.close(options)
        }
    })
    await renderer.render(0)
    let canvasCopy = null
    const backend = renderer.pipeline.backend
    if (readCanvas && backend.getName() === 'WebGPU') {
        const pending = backend.readCanvasCopy()
        capture = true
        await renderer.render(0)
        capture = false
        canvasCopy = await pending
    } else {
        capture = true
        await renderer.render(0)
        capture = false
        if (readCanvas) canvasCopy = await backend.readCanvasCopy()
    }
    const deadline = performance.now() + 5000
    while (Object.keys(frames).length < exports.length && performance.now() < deadline) {
        for (const queue of queues) queue.poll()
        await new Promise(resolve => setTimeout(resolve, 10))
    }
    let canvasPixel = null
    if (canvasCopy) {
        canvasPixel = canvasCopy.format === 'rgba16float'
            ? Array.from(new Uint16Array(canvasCopy.data.buffer, canvasCopy.data.byteOffset, 4), half)
            : Array.from(new Float32Array(canvasCopy.data.buffer, canvasCopy.data.byteOffset, 4))
    }
    const result = { backend: backend.getName(), webgpuAvailable, colorOutput: renderer.colorOutput, toneMapping: renderer.toneMapping, descriptors, frames, errors, photoP3, canvasPixel }
    removeSink()
    return result
}

const near = (actual, expected, label) => {
    expect(actual?.length, `${label} length`).toBe(expected.length)
    actual.forEach((value, i) => expect(Math.abs(value - expected[i]), `${label} byte ${i}: ${value} vs ${expected[i]}`).toBeLessThanOrEqual(1))
}
const fill = (pixel, count) => Array(count).fill(pixel).flat()

// The WebGPU-enabled project must always execute on real WebGPU. The plain
// Chromium project launches without --enable-unsafe-webgpu, so preferWebGPU
// asserts its actual WebGL2 fallback when no adapter is exposed (and real
// WebGPU if the browser exposes an adapter).
const expectedBackendFor = (name, projectName, webgpuAvailable) => {
    if (name === 'WebGL2') return 'WebGL2'
    if (projectName === 'shaders-chromium-webgpu') {
        expect(webgpuAvailable, 'shaders-chromium-webgpu must expose a WebGPU adapter').toBe(true)
        return 'WebGPU'
    }
    return webgpuAvailable ? 'WebGPU' : 'WebGL2'
}

// exportDisplayP3 of a stored premultiplied extended sRGB pixel.
const expectedP3 = (page, rgba, { clampToSrgb = true, alphaMode = 'straight' } = {}) => page.evaluate(async ({ rgba, clampToSrgb, alphaMode }) => {
    const { exportDisplayP3 } = await import('/shaders/src/runtime/display-p3-conversion.js')
    return exportDisplayP3(rgba, { clampToSrgb, alphaMode })
}, { rgba, clampToSrgb, alphaMode })

for (const [name, preferWebGPU] of [['WebGL2', false], ['WebGPU', true]]) {
    const run = async (page, options) => {
        const result = await page.evaluate(RUN, { preferWebGPU, colorOutput: 'srgb', exports: STRAIGHT, ...options })
        const expected = expectedBackendFor(name, test.info().project.name, result.webgpuAvailable)
        expect(result.backend, `${test.info().project.name} (${name}) backend`).toBe(expected)
        return result
    }

    test(`${name}: HDR canvas preserves headroom only for an extended canvas and an opted-in program`, async ({ page }) => {
        await open(page)
        for (const declared of [true, false]) {
            const result = await run(page, {
                dsl: solidProgram(declared, [2, 2, 2]), width: 3, height: 1,
                colorOutput: 'display-p3', toneMapping: 'extended', readCanvas: true,
            })
            expect(result.errors).toEqual([])
            expect(result.colorOutput).toBe('display-p3')
            expect(result.toneMapping).toBe(result.backend === 'WebGPU' ? 'extended' : 'standard')
            const expected = declared && result.toneMapping === 'extended' ? 2 : 1
            for (const c of result.canvasPixel.slice(0, 3)) expect(c).toBeCloseTo(expected, 2)
            expect(result.canvasPixel[3]).toBe(1)
        }
    })

    test(`${name}: classic zero-sum kernels produce finite masks on a constant HDR field`, async ({ page }) => {
        await open(page)
        for (const effect of ['derivDivide', 'edge']) {
            const result = await run(page, {
                effects: ['classicNoisedeck/effects'],
                dsl: `search synth, classicNoisedeck
gamut p3
solid(color: [2, -0.5, 0.25]).effects(effect: ${effect}, effectAmt: 1).write(o0)
render(o0)`,
                format: 'rgba16float', width: 5, height: 3, exports: [['srgb', 'straight']],
            })
            expect(result.errors).toEqual([])
            const data = result.frames['srgb/straight'].data
            expect(data).toHaveLength(60)
            data.forEach((v, i) => expect(Math.abs(v)).toBe(i % 4 === 3 ? 1 : 0))
        }
    })

    test(`${name}: blur retains signed highlights through soft light and dodge`, async ({ page }) => {
        await open(page)
        for (const [mode, expected] of [
            ['softLight', [2, -0.5, 0.5, 1]],
            ['dodge', [4, -1, 1, 1]],
        ]) {
            const result = await run(page, {
                effects: ['filter/blur', 'mixer/blendMode'],
                dsl: `search synth, filter, mixer
gamut p3
solid(color: [4, -0.25, 0.25]).blur().write(o1)
solid(color: [1, 1, 1]).write(o2)
read(o1).blendMode(blendTex: read(o2), mode: ${mode}, mix: 0).write(o0)
render(o0)`,
                format: 'rgba16float', width: 5, height: 3, exports: [['srgb', 'straight']],
            })
            expect(result.errors).toEqual([])
            const frame = result.frames['srgb/straight']
            expect(frame.data).toHaveLength(60)
            frame.data.forEach((c, i) => expect(c).toBeCloseTo(expected[i % 4], 2))
        }
    })

    test(`${name}: rgba16float preserves signed and bright RGBA in tightly packed odd rows`, async ({ page }) => {
        await open(page)
        const result = await run(page, {
            dsl: solidProgram(true, [4, -0.5, 0.25], 0.5), format: 'rgba16float', width: 3, height: 3,
            exports: [['srgb', 'straight'], ['srgb', 'premultiplied'], ['srgb', 'opaque']],
        })
        expect(result.errors).toEqual([])
        for (const [mode, pixel] of [
            ['straight', [4, -0.5, 0.25, 0.5]],
            ['premultiplied', [2, -0.25, 0.125, 0.5]],
            ['opaque', [2, -0.25, 0.125, 1]],
        ]) {
            const frame = result.frames[`srgb/${mode}`]
            expect([frame.format, frame.rowStride, frame.colorSpace]).toEqual(['rgba16float', 24, 'srgb'])
            expect(frame.data).toEqual(fill(pixel, 9))
        }
    })

    test(`${name}: rgba16float preserves converted Display P3 headroom and follows the gamut directive`, async ({ page }) => {
        await open(page)
        const color = await page.evaluate(async () => {
            const { displayP3ToSrgb } = await import('/shaders/src/runtime/display-p3-conversion.js')
            return displayP3ToSrgb([-0.25, 2.5, 0.125])
        })
        const result = await run(page, {
            dsl: solidProgram(true, color, 0.5), format: 'rgba16float', width: 3, height: 3,
            exports: [['display-p3', 'straight'], ['display-p3', 'premultiplied'], ['display-p3', 'opaque']],
        })
        expect(result.errors).toEqual([])
        for (const [mode, pixel] of [
            ['straight', [-0.25, 2.5, 0.125, 0.5]],
            ['premultiplied', [-0.125, 1.25, 0.0625, 0.5]],
            ['opaque', [-0.125, 1.25, 0.0625, 1]],
        ]) {
            const frame = result.frames[`display-p3/${mode}`]
            expect([frame.format, frame.rowStride, frame.colorSpace]).toEqual(['rgba16float', 24, 'display-p3'])
            expect(frame.data).toHaveLength(36)
            frame.data.forEach((c, i) => expect(Math.abs(c - pixel[i % 4])).toBeLessThan(0.01))
        }
        const sdr = await run(page, {
            dsl: solidProgram(false, [2, 2, 2]), format: 'rgba16float', width: 1, height: 1,
            exports: [['display-p3', 'straight']],
        })
        expect(sdr.errors).toEqual([])
        expect(sdr.frames['display-p3/straight'].data).toHaveLength(4)
        sdr.frames['display-p3/straight'].data.forEach(c => expect(c).toBeCloseTo(1, 2))
    })

    test(`${name}: display-p3 frame export of a declared P3 red holds P3 red, and the frame names display-p3`, async ({ page }) => {
        await open(page)
        const result = await run(page, { dsl: solidProgram(true, P3_RED), width: 4, height: 2 })
        expect(result.errors).toEqual([])
        const { 'srgb/straight': srgb, 'display-p3/straight': p3 } = result.frames
        expect([p3?.colorSpace, srgb?.colorSpace]).toEqual(['display-p3', 'srgb'])
        near(p3.data, fill([255, 0, 0, 255], 8), 'display-p3')
        expect(srgb.data).toEqual(fill([255, 0, 0, 255], 8))
    })

    test(`${name}: display-p3 frame export of a declared color inside Display P3 and outside sRGB keeps its P3 values`, async ({ page }) => {
        await open(page)
        const result = await run(page, { dsl: solidProgram(true, P3_ORANGE_RED), width: 4, height: 2 })
        expect(result.errors).toEqual([])
        // Display P3 (0.9, 0.2, 0.1): about (230, 51, 26). Unconverted, the
        // surface clamped is about (250, 5, 0); clamped to sRGB first, (230, 51, 35).
        near(result.frames['display-p3/straight'].data, fill([230, 51, 26, 255], 8), 'display-p3')
        near(result.frames['srgb/straight'].data, fill([250, 5, 0, 255], 8), 'srgb')
    })

    test(`${name}: without gamut p3, display-p3 frame export clamps to sRGB first`, async ({ page }) => {
        await open(page)
        const result = await run(page, { dsl: solidProgram(false, P3_RED), width: 4, height: 2 })
        expect(result.errors).toEqual([])
        const expected = (await expectedP3(page, [1, 0, 0, 1], { clampToSrgb: true, alphaMode: 'straight' })).map(c => Math.round(c * 255))
        // sRGB red in Display P3, about (234, 51, 35, 255).
        near(result.frames['display-p3/straight'].data, fill(expected, 8), 'display-p3')
        expect(result.frames['srgb/straight'].data).toEqual(fill([255, 0, 0, 255], 8))
    })

    test(`${name}: display-p3 frame export aligns translucent values with canvas presentation across all alpha modes while keeping srgb/straight fixed`, async ({ page }) => {
        await open(page)
        const allExports = [
            ['display-p3', 'straight'],
            ['display-p3', 'opaque'],
            ['display-p3', 'premultiplied'],
            ['srgb', 'straight'],
        ]
        const byte = c => Math.round(c * 255)
        const canvasBytes = pixel => pixel.map(byte)
        const canvasStraightBytes = pixel => [...pixel.slice(0, 3).map(c => byte(Math.min(1, Math.max(0, c / pixel[3])))), byte(pixel[3])]

        // Exact half-float stored translucent pixel [0.25, 0.125, 0.0625, 0.5] with gamut p3.
        const halfExact = await run(page, {
            dsl: solidProgram(true, [0.5, 0.25, 0.125], 0.5), width: 4, height: 2,
            colorOutput: 'display-p3', readCanvas: true, exports: allExports,
        })
        expect([halfExact.colorOutput, halfExact.errors]).toEqual(['display-p3', []])
        const halfCanvas = canvasBytes(halfExact.canvasPixel)
        near(halfExact.frames['display-p3/premultiplied'].data, fill(halfCanvas, 8), 'exact half premultiplied vs canvas')
        near(halfExact.frames['display-p3/opaque'].data, fill([...halfCanvas.slice(0, 3), 255], 8), 'exact half opaque vs canvas over black')
        near(halfExact.frames['display-p3/straight'].data, fill(canvasStraightBytes(halfExact.canvasPixel), 8), 'exact half straight vs unpremultiplied canvas')
        expect(halfExact.frames['srgb/straight'].data).toEqual(fill([64, 32, 16, 128], 8))

        // Clamped sRGB translucent surface (0.4, 0.2, 0.1, 0.5) without gamut p3.
        const clamped = await run(page, {
            dsl: solidProgram(false, [0.8, 0.4, 0.2], 0.5), width: 4, height: 2,
            colorOutput: 'display-p3', readCanvas: true, exports: allExports,
        })
        expect([clamped.colorOutput, clamped.errors]).toEqual(['display-p3', []])
        const clampedCanvas = canvasBytes(clamped.canvasPixel)
        near(clamped.frames['display-p3/premultiplied'].data, fill(clampedCanvas, 8), 'clamped premultiplied vs canvas')
        near(clamped.frames['display-p3/opaque'].data, fill([...clampedCanvas.slice(0, 3), 255], 8), 'clamped opaque vs canvas over black')
        near(clamped.frames['display-p3/straight'].data, fill(canvasStraightBytes(clamped.canvasPixel), 8), 'clamped straight vs unpremultiplied canvas')
        expect(clamped.frames['srgb/straight'].data).toEqual(fill([102, 51, 25, 128], 8))

        // Declared out-of-sRGB Display P3 (0.9, 0.2, 0.1) at alpha 0.5.
        const p3Orange = await run(page, {
            dsl: solidProgram(true, P3_ORANGE_RED, 0.5), width: 4, height: 2,
            colorOutput: 'display-p3', readCanvas: true, exports: allExports,
        })
        expect(p3Orange.errors).toEqual([])
        const p3OrangeCanvas = canvasBytes(p3Orange.canvasPixel)
        const expectedStraight = (await expectedP3(page, [...P3_ORANGE_RED.map(c => c * 0.5), 0.5], { clampToSrgb: false, alphaMode: 'straight' })).map(byte)
        near(p3Orange.frames['display-p3/straight'].data, fill(expectedStraight, 8), 'P3 orange straight')
        near(p3Orange.frames['display-p3/premultiplied'].data, fill(p3OrangeCanvas, 8), 'P3 orange premultiplied vs canvas')
        near(p3Orange.frames['display-p3/opaque'].data, fill([...p3OrangeCanvas.slice(0, 3), 255], 8), 'P3 orange opaque vs canvas over black')
        for (const mode of ['straight', 'opaque', 'premultiplied']) {
            expect(p3Orange.frames[`display-p3/${mode}`].colorSpace).toBe('display-p3')
        }
    })

    test(`${name}: display-p3 premultiplied and opaque multiply before clamping on extended colors and preserve zero-alpha hidden RGB`, async ({ page }) => {
        await open(page)
        const allExports = [
            ['display-p3', 'straight'],
            ['display-p3', 'opaque'],
            ['display-p3', 'premultiplied'],
            ['srgb', 'straight'],
        ]
        const byte = c => Math.round(c * 255)

        // Straight Display P3 [1.4, 0.1, 0.2] at alpha 0.5: premultiplied/opaque must match canvas [178, 13, 25],
        // not [128, 13, 25] from clamping straight RGB before multiplying by alpha.
        const extendedSrgb = await page.evaluate(async () => {
            const { displayP3ToSrgb } = await import('/shaders/src/runtime/display-p3-conversion.js')
            return displayP3ToSrgb([1.4, 0.1, 0.2])
        })
        const extended = await run(page, {
            dsl: solidProgram(true, extendedSrgb, 0.5), width: 4, height: 2,
            colorOutput: 'display-p3', readCanvas: true, exports: allExports,
        })
        expect([extended.colorOutput, extended.errors]).toEqual(['display-p3', []])
        const extendedCanvas = extended.canvasPixel.map(byte)
        expect(extendedCanvas[0]).toBeGreaterThan(170)
        near(extended.frames['display-p3/premultiplied'].data, fill(extendedCanvas, 8), 'extended premultiplied vs canvas')
        near(extended.frames['display-p3/opaque'].data, fill([...extendedCanvas.slice(0, 3), 255], 8), 'extended opaque vs canvas over black')
        near(extended.frames['display-p3/straight'].data, fill([255, 25, 51, 128], 8), 'extended straight clamped')

        // Literal nonzero-RGB / zero-alpha surface value [0.25, 0.125, 0.0625, 0.0]:
        // converts stored RGB without division, matching canvas presentation; opaque forces alpha 255.
        const zeroAlphaOverrides = {
            0: {
                solid: {
                    glsl: '#version 300 es\nprecision highp float;\nuniform vec3 color;\nuniform float alpha;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(color, alpha); }\n',
                    wgsl: '@group(0) @binding(0) var<uniform> color: vec3<f32>;\n@group(0) @binding(1) var<uniform> alpha: f32;\n@fragment\nfn main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {\n    return vec4<f32>(color, alpha);\n}\n',
                }
            }
        }
        const zeroAlpha = await run(page, {
            dsl: solidProgram(true, [0.25, 0.125, 0.0625], 0), width: 4, height: 2,
            colorOutput: 'display-p3', readCanvas: true, exports: allExports, shaderOverrides: zeroAlphaOverrides,
        })
        expect([zeroAlpha.colorOutput, zeroAlpha.errors]).toEqual(['display-p3', []])
        const zeroCanvas = zeroAlpha.canvasPixel.map(byte)
        near(zeroCanvas, [59, 33, 19, 0], 'zero-alpha canvas')
        near(zeroAlpha.frames['display-p3/straight'].data, fill(zeroCanvas, 8), 'zero-alpha straight vs canvas')
        near(zeroAlpha.frames['display-p3/premultiplied'].data, fill(zeroCanvas, 8), 'zero-alpha premultiplied vs canvas')
        near(zeroAlpha.frames['display-p3/opaque'].data, fill([...zeroCanvas.slice(0, 3), 255], 8), 'zero-alpha opaque vs canvas over black')
        expect(zeroAlpha.frames['srgb/straight'].data).toEqual(fill([64, 32, 16, 0], 8))
    })

    test(`${name}: display-p3 frame export of the Display P3 photo holds its P3 colors, while the sink descriptor stays srgb`, async ({ page }) => {
        await open(page)
        const result = await run(page, { dsl: photoProgram(true), width: PHOTO_WIDTH, height: 1, photo: FIXTURE, colorOutput: 'display-p3' })
        expect([result.colorOutput, result.errors]).toEqual(['display-p3', []])
        // The pipeline's sink descriptor stays srgb on a Display P3 canvas.
        expect(result.descriptors.length).toBeGreaterThan(0)
        for (const descriptor of result.descriptors) expect(descriptor.colorSpace).toBe('srgb')
        const { 'srgb/straight': srgb, 'display-p3/straight': p3 } = result.frames
        expect([p3?.colorSpace, srgb?.colorSpace]).toEqual(['display-p3', 'srgb'])
        near(p3.data, result.photoP3, 'display-p3')
        // The srgb frame is the unconverted surface: the orange inside sRGB, at
        // about (219, 94, 31), not its P3 bytes (204, 102, 51).
        const expectedOrange = await page.evaluate(async () => {
            const { displayP3ToSrgb } = await import('/shaders/src/runtime/display-p3-conversion.js')
            return displayP3ToSrgb([0.8, 0.4, 0.2]).map(c => Math.round(c * 255))
        })
        near(srgb.data.slice(16, 19), expectedOrange, 'srgb orange')
        near(p3.data.slice(16, 19), [204, 102, 51], 'display-p3 orange')
    })
}
