#!/usr/bin/env node
// readPixels() returns the image's top row first on both backends, for every
// kind of target, and the runtime's fragment-to-image conversion gives the
// image coordinates of the camera contract, untiled and in a tile.
//
// - A 2D probe writes its image coordinates as colour: red is x and green is y.
//   Its top row therefore has a known colour, which must come back first.
// - A scene holds a red box high and a blue box low on a floor that fills the
//   lower part of the image. Its targets are of three kinds on WebGPU: the 2D
//   surface o0, the G-buffer (held bottom row first), and the deferred
//   fullscreen outputs (held top row first). Each must read back with the image
//   top first: the red box above the blue one, the floor at the bottom, and
//   each target in register with the others, which a target read with its rows
//   turned over is not.
// - With a mirror floor, the mirrored view sees the blue box, and its image
//   lies below the box.
//
// Run: node shaders/tests/test_camera_readback_render.mjs [--backend webgl2|webgpu]
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const selected = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : null
if (selected) assert.ok(['webgl2', 'webgpu'].includes(selected))
const backends = selected ? [selected] : ['webgl2', 'webgpu']

const TILE = 8
const FULL = 16
const SCENE_SIZE = 96

const SCENE = `search synth
scene(
  background: [0.02, 0.02, 0.02],
  ambient: 0.3,
  camera(pos: [0, 0.6, 5], target: [0, 0, 0]),
  light(type: "directional", dir: [0.3, -1, -0.4], intensity: 1.5),
  mesh("plane", width: 12, height: 12, pos: [0, -1.6, 0])
    .material(solid(color: [0.5, 0.5, 0.5])),
  mesh("box", size: [0.8, 0.8, 0.8], pos: [0.4, 1.1, 0])
    .material(solid(color: [1, 0.1, 0.1]).emit(strength: 1)),
  mesh("box", size: [0.8, 0.8, 0.8], pos: [-0.5, -1.2, 0])
    .material(solid(color: [0.1, 0.1, 1]).emit(strength: 1))
).write(o0)
render(o0)`

const REFLECTING_SCENE = SCENE
    .replace('ambient: 0.3,', 'ambient: 0.3,\n  reflections: 1,')
    .replace(`pos: [0, -1.6, 0])
    .material(solid(color: [0.5, 0.5, 0.5])),`, `pos: [0, -1.6, 0])
    .reflector()
    .material(solid(color: [0.25, 0.25, 0.25]).pbr(metallic: 1, roughness: 0.045)),`)

/**
 * The probe's expected bytes, top row first: pixel (column c, row r) of a
 * height-pixel frame at offset (ox, oy) of the full output is image point
 * ((ox + c + 0.5) / full, (oy + height - 1 - r + 0.5) / full).
 */
function expectedProbe(width, height, offset, full) {
    const out = []
    for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
        out.push([(offset[0] + c + 0.5) / full[0] * 255, (offset[1] + height - 1 - r + 0.5) / full[1] * 255])
    }
    return out
}

function assertProbe(capture, width, height, offset, full, label) {
    assert.equal(capture.width, width, `${label}: width`)
    assert.equal(capture.height, height, `${label}: height`)
    const expected = expectedProbe(width, height, offset, full)
    for (let i = 0; i < expected.length; i++) {
        const [x, y] = expected[i]
        const red = capture.data[i * 4]
        const green = capture.data[i * 4 + 1]
        const at = `${label}: column ${i % width}, row ${Math.floor(i / width)} from the top`
        assert.ok(Math.abs(red - x) <= 1, `${at}: red ${red}, image x ${x.toFixed(2)}`)
        assert.ok(Math.abs(green - y) <= 1, `${at}: green ${green}, image y ${y.toFixed(2)}`)
    }
}

// Masks over a read-back image, one entry per pixel.
const pixelsOf = image => Array.from({ length: image.width * image.height }, (_, i) => image.data.slice(i * 4, i * 4 + 4))
const redMask = image => pixelsOf(image).map(([r, g, b]) => r > 100 && r > 2 * g && r > 2 * b)
const blueMask = image => pixelsOf(image).map(([r, g, b]) => b > 100 && b > 2 * r && b > 2 * g)
const nonzeroMask = image => pixelsOf(image).map(([r, g, b]) => r + g + b > 0)
// The background is 0.02 grey, about 5 of 255; any lit surface is brighter.
const litMask = image => pixelsOf(image).map(([r, g, b]) => Math.max(r, g, b) > 12)
const occludedMask = image => pixelsOf(image).map(([r]) => r < 245)

function count(mask) {
    return mask.reduce((n, on) => n + (on ? 1 : 0), 0)
}

/** Mean row, counted from the top, of a mask's pixels. */
function meanRow(mask, width) {
    let sum = 0
    let n = 0
    mask.forEach((on, i) => { if (on) { sum += Math.floor(i / width); n++ } })
    assert.ok(n > 0, 'the mask must not be empty')
    return sum / n
}

/** The same mask with its rows turned over. */
function flipRows(mask, width) {
    const height = mask.length / width
    return mask.map((_, i) => mask[(height - 1 - Math.floor(i / width)) * width + (i % width)])
}

/** Fraction of `mask`'s pixels that are also set in `within`. */
function inside(mask, within) {
    let hit = 0
    let n = 0
    mask.forEach((on, i) => { if (on) { n++; if (within[i]) hit++ } })
    assert.ok(n > 0, 'the mask must not be empty')
    return hit / n
}

/** Fraction of the rows from `first` to `last` (counted from the top) that a mask covers. */
function rowCoverage(mask, width, first, last) {
    let on = 0
    for (let row = first; row <= last; row++) {
        for (let column = 0; column < width; column++) if (mask[row * width + column]) on++
    }
    return on / ((last - first + 1) * width)
}

/** Fraction of pixels on which two masks agree. */
function agreement(a, b) {
    let same = 0
    a.forEach((on, i) => { if (on === b[i]) same++ })
    return same / a.length
}

/** Two masks agree as read, and not with the first's rows turned over. */
function assertAgree(mask, reference, width, label, { least = 0.95, margin = 0.3 } = {}) {
    const direct = agreement(mask, reference)
    const flipped = agreement(flipRows(mask, width), reference)
    assert.ok(direct >= least, `${label}: ${(direct * 100).toFixed(1)}% agree, need ${least * 100}%`)
    assert.ok(direct - flipped >= margin,
        `${label}: ${(direct * 100).toFixed(1)}% agree as read, ${(flipped * 100).toFixed(1)}% turned over`)
}

/** `mask` registers with `reference` as read, and not with its rows turned over. */
function assertRegistered(mask, reference, width, label, { least = 0.95, margin = 0.3 } = {}) {
    const direct = inside(mask, reference)
    const flipped = inside(flipRows(mask, width), reference)
    assert.ok(direct >= least, `${label}: ${(direct * 100).toFixed(1)}% in register, need ${least * 100}%`)
    assert.ok(direct - flipped >= margin,
        `${label}: in register ${(direct * 100).toFixed(1)}%, turned over ${(flipped * 100).toFixed(1)}%`)
}

async function inPage(browser, baseUrl, backend, size, fn, arg, prepare) {
    const page = await browser.newPage()
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', message => { if (message.type() === 'error') diagnostics.push(message.text()) })
    try {
        if (prepare) await prepare(page)
        await page.goto(`${baseUrl}/shaders/effects/manifest.json`)
        await page.setContent(`<canvas width="${size}" height="${size}"></canvas>`)
        const result = await page.evaluate(fn, { ...arg, baseUrl, backend, size })
        assert.deepEqual(diagnostics, [], 'no page errors')
        assert.equal(result.backend, backend, 'backend fallback cannot qualify the requested backend')
        return result
    } finally {
        await page.close()
    }
}

// Runs in the page, so it is self-contained. The probe is one pass that writes
// nmImageCoord(), the contract's own conversion source, as red and green.
async function renderProbe({ baseUrl, backend, size, full, offsets }) {
    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
    const contract = await import(`${baseUrl}/shaders/src/scene/camera-contract.js`)
    const renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: size, height: size,
        basePath: `${baseUrl}/shaders`, preferWebGPU: backend === 'webgpu' })
    const read = async () => {
        await renderer.render(0)
        await renderer.render(0)
        const pipeline = renderer.pipeline
        const target = pipeline.frameReadTextures?.get('o0') ?? pipeline.surfaces.get('o0').read
        const pixels = await pipeline.backend.readPixels(target)
        return { width: pixels.width, height: pixels.height, data: Array.from(pixels.data) }
    }
    try {
        await renderer.loadManifest()
        await renderer.registerPortableEffect({
            namespace: 'user', name: 'imageCoordProbe', func: 'imageCoordProbe',
            globals: {},
            shaders: {
                probe: {
                    glsl: `#version 300 es
precision highp float;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
out vec4 fragColor;
${contract.IMAGE_COORD_GLSL}
void main() {
    fragColor = vec4(nmImageCoord(gl_FragCoord.xy, tileOffset, fullResolution), 0.0, 1.0);
}`,
                    wgsl: `struct Uniforms {
    tileOffset: vec2<f32>,
    fullResolution: vec2<f32>,
}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
${contract.IMAGE_COORD_WGSL}
@fragment fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    return vec4<f32>(nmImageCoord(pos.xy, uniforms.tileOffset, uniforms.fullResolution), 0.0, 1.0);
}`
                }
            },
            passes: [{ program: 'probe', outputs: { fragColor: 'outputTex' } }]
        })
        await renderer.compile('search user\nimageCoordProbe().write(o0)\nrender(o0)')
        const untiled = await read()
        const tiles = []
        for (const offset of offsets) {
            renderer.setTileRegion({ offset, fullResolution: full, renderScale: 1 })
            tiles.push({ offset, ...await read() })
        }
        renderer.clearTileRegion()
        const pipelineBackend = renderer.pipeline.backend
        return { backend: pipelineBackend.getName().toLowerCase(), readbackOrder: pipelineBackend.readbackOrder, untiled, tiles }
    } finally {
        await renderer.dispose()
    }
}

// Runs in the page: verifies both runtime vertex-stage Y conversions without
// any backend Y flip in the effect shaders:
// 1. Default fullscreen vertex imageCoord (v_imageCoord / @location(1) imageCoord)
// 2. Custom vertex stage auto-injected nmImageToClip() and nmClipFromGL()
async function renderVertexConversionProbes({ baseUrl, backend, size }) {
    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
    const renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: size, height: size,
        basePath: `${baseUrl}/shaders`, preferWebGPU: backend === 'webgpu' })
    const read = async () => {
        await renderer.render(0)
        await renderer.render(0)
        const pipeline = renderer.pipeline
        const target = pipeline.frameReadTextures?.get('o0') ?? pipeline.surfaces.get('o0').read
        const pixels = await pipeline.backend.readPixels(target)
        return { width: pixels.width, height: pixels.height, data: Array.from(pixels.data) }
    }
    try {
        await renderer.loadManifest()
        await renderer.registerPortableEffect({
            namespace: 'user', name: 'defaultVertexImageCoordProbe', func: 'defaultVertexImageCoordProbe',
            globals: {},
            shaders: {
                probe: {
                    glsl: `#version 300 es
precision highp float;
in vec2 v_imageCoord;
out vec4 fragColor;
void main() {
    fragColor = vec4(v_imageCoord, 0.0, 1.0);
}`,
                    wgsl: `struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(1) imageCoord: vec2<f32>,
}
@fragment fn main(in: VertexOutput) -> @location(0) vec4<f32> {
    return vec4<f32>(in.imageCoord, 0.0, 1.0);
}`
                }
            },
            passes: [{ program: 'probe', outputs: { fragColor: 'outputTex' } }]
        })
        await renderer.compile('search user\ndefaultVertexImageCoordProbe().write(o0)\nrender(o0)')
        const defaultVertexImage = await read()

        // Custom vertex probe: 3 quads (18 vertices), calling runtime-injected
        // nmImageToClip() and nmClipFromGL() with zero backend-specific Y flips.
        // Quad 0 (red):   image [0.125, 0.375] x [0.625, 0.875] -> top-left
        // Quad 1 (green): image [0.625, 0.875] x [0.125, 0.375] -> bottom-right
        // Quad 2 (blue):  GL clip [0.25, 0.75] x [0.25, 0.75]   -> top-right via nmClipFromGL
        await renderer.registerPortableEffect({
            namespace: 'user', name: 'customVertexClipProbe', func: 'customVertexClipProbe',
            globals: {},
            shaders: {
                probe: {
                    vertex: `#version 300 es
precision highp float;
out vec3 v_color;
void main() {
    int quad = gl_VertexID / 6;
    int corner = gl_VertexID % 6;
    vec2 k[6] = vec2[6](
        vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(1.0, 1.0),
        vec2(0.0, 0.0), vec2(1.0, 1.0), vec2(0.0, 1.0)
    );
    vec2 c = k[corner];
    if (quad == 0) {
        gl_Position = nmImageToClip(vec2(0.125, 0.625) + c * 0.25);
        v_color = vec3(1.0, 0.0, 0.0);
    } else if (quad == 1) {
        gl_Position = nmImageToClip(vec2(0.625, 0.125) + c * 0.25);
        v_color = vec3(0.0, 1.0, 0.0);
    } else {
        gl_Position = nmClipFromGL(vec4(0.25 + c.x * 0.5, 0.25 + c.y * 0.5, 0.0, 1.0));
        v_color = vec3(0.0, 0.0, 1.0);
    }
}`,
                    fragment: `#version 300 es
precision highp float;
in vec3 v_color;
out vec4 fragColor;
void main() {
    fragColor = vec4(v_color, 1.0);
}`,
                    wgsl: `struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec3<f32>,
}
@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    let quad = vertexIndex / 6u;
    let corner = vertexIndex % 6u;
    let k = array<vec2<f32>, 6>(
        vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0),
        vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0)
    );
    let c = k[corner];
    var out: VertexOutput;
    if (quad == 0u) {
        out.position = nmImageToClip(vec2<f32>(0.125, 0.625) + c * 0.25);
        out.color = vec3<f32>(1.0, 0.0, 0.0);
    } else if (quad == 1u) {
        out.position = nmImageToClip(vec2<f32>(0.625, 0.125) + c * 0.25);
        out.color = vec3<f32>(0.0, 1.0, 0.0);
    } else {
        out.position = nmClipFromGL(vec4<f32>(0.25 + c.x * 0.5, 0.25 + c.y * 0.5, 0.0, 1.0));
        out.color = vec3<f32>(0.0, 0.0, 1.0);
    }
    return out;
}
@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    return vec4<f32>(in.color, 1.0);
}`
                }
            },
            passes: [{
                program: 'probe',
                drawMode: 'triangles',
                count: 18,
                clear: [0, 0, 0, 1],
                outputs: { fragColor: 'outputTex' }
            }]
        })
        await renderer.compile('search user\ncustomVertexClipProbe().write(o0)\nrender(o0)')
        const customVertexImage = await read()
        const pipelineBackend = renderer.pipeline.backend
        return { backend: pipelineBackend.getName().toLowerCase(), defaultVertexImage, customVertexImage }
    } finally {
        await renderer.dispose()
    }
}

async function renderScene({ baseUrl, backend, size, dsl, targets, readDepth = false }) {
    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
    const renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: size, height: size,
        basePath: `${baseUrl}/shaders`, preferWebGPU: backend === 'webgpu' })
    try {
        await renderer.loadManifest()
        await renderer.compile(dsl)
        renderer.stop()
        for (let i = 0; i < 3; i++) await renderer.render(0)
        const pipeline = renderer.pipeline
        await pipeline.backend.device?.queue.onSubmittedWorkDone()
        const sceneBackend = renderer.sceneRenderer.backend
        const images = {}
        for (const target of targets) {
            const id = target === 'o0' ? (pipeline.frameReadTextures?.get('o0') ?? pipeline.surfaces.get('o0').read) : target
            const pixels = await sceneBackend.readPixels(id)
            images[target] = { width: pixels.width, height: pixels.height, data: Array.from(pixels.data) }
        }
        // The byte readback rounds the near-plane depth floor to the same value as sky.
        if (readDepth) {
            const { handle, width, height } = sceneBackend.textures.get('scene_gbuf_depth')
            const { gl, device } = sceneBackend
            const depth = new Float32Array(width * height)
            if (gl) {
                const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
                const fbo = gl.createFramebuffer()
                try {
                    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo)
                    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0)
                    gl.readPixels(0, 0, width, height, gl.RED, gl.FLOAT, depth)
                    if (gl.getError() !== gl.NO_ERROR) throw new Error('G-buffer depth read failed')
                } finally {
                    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous)
                    gl.deleteFramebuffer(fbo)
                }
            } else {
                const bytesPerRow = Math.ceil(width * 4 / 256) * 256
                const buffer = device.createBuffer({ size: bytesPerRow * height,
                    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
                try {
                    const encoder = device.createCommandEncoder()
                    encoder.copyTextureToBuffer({ texture: handle }, { buffer, bytesPerRow }, { width, height })
                    device.queue.submit([encoder.finish()])
                    await buffer.mapAsync(GPUMapMode.READ)
                    const mapped = buffer.getMappedRange()
                    for (let y = 0; y < height; y++) {
                        depth.set(new Float32Array(mapped, y * bytesPerRow, width), y * width)
                    }
                } finally {
                    buffer.destroy()
                }
            }
            // Both G-buffers store the bottom row first.
            images.depth = Array.from({ length: height }, (_, y) =>
                Array.from(depth.subarray(y * width, (y + 1) * width))).reverse().flat()
        }
        return { backend: pipeline.backend.getName().toLowerCase(), images }
    } finally {
        await renderer.dispose()
    }
}

// Each row samples one phase. Pack a float per texel so readPixels keeps
// the camera position, push length and direct correction through the half-float atlas.
const FLIGHT_STEPS = 600
async function installFlightProbe(page) {
    await page.route('**/synth3d/flythrough3d/*/precompute.*', async route => {
        const response = await route.fetch()
        const shader = await response.text()
        const gl = route.request().url().endsWith('.glsl')
        const cut = shader.indexOf('// Build camera basis')
        assert.ok(cut > 0)
        const phase = `${gl ? 'float' : 'f32'}(pixelCoord.y) / ${FLIGHT_STEPS}.0`
        const prefix = shader.slice(0, cut).replace('getCameraState(time', `getCameraState(${phase}`)
            .replace('// Apply collision avoidance', gl ? 'vec3 rawPos = camPos;' : 'let rawPos = cam.pos;')
        assert.ok(prefix.includes(phase) && prefix.includes('rawPos'))
        const probe = gl ? `
    vec4 sampleData = vec4(camPos, length(camPos - rawPos));
    float value = vx == 4 ? float(pixelCoord.y) : sampleData[vx % 4];
    vec3 direct = applyCollisionAvoidance(rawPos);
    if (vx >= 5 && vx <= 7) value = direct[vx - 5];
    uint bits = floatBitsToUint(value);
    fragColor = vec4(uvec4(bits, bits >> 8, bits >> 16, bits >> 24) & 255u) / 255.0;
    geoOut = fragColor;
}` : `
    let sampleData = vec4f(camPos, length(camPos - rawPos));
    var value = select(sampleData[vx % 4], f32(pixelCoord.y), vx == 4);
    let direct = applyCollisionAvoidance(rawPos);
    if (vx >= 5 && vx <= 7) { value = direct[vx - 5]; }
    let bits = bitcast<u32>(value);
    let bytes = vec4u(bits, bits >> 8u, bits >> 16u, bits >> 24u) & vec4u(255u);
    let color = vec4f(bytes) / 255.0;
    return FragmentOutput(color, color);
}`
        await route.fulfill({ response, body: prefix + probe })
    })
}

async function readFlight({ baseUrl, backend, size, steps }) {
    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
    const renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: size, height: size,
        basePath: `${baseUrl}/shaders`, preferWebGPU: backend === 'webgpu' })
    try {
        await renderer.loadManifest()
        await renderer.loadEffects(['synth3d/flythrough3d', 'render/render3d'])
        const tracks = []
        for (const args of ['', ', type: mandelbox, power: -1.8, seed: 2', ', type: mandelbox, power: -1.8, seed: 2, speed: 0']) {
            await renderer.compile(`search synth3d, render
flythrough3d(volumeSize: x32${args}).render3d(orbitSpeed: 0).write(o0)
render(o0)`)
            renderer.stop()
            const pipeline = renderer.pipeline
            await pipeline.whenAsyncInitsSettled()
            await renderer.render(0)
            const pass = pipeline.graph.passes.find(p => p.effectFunc === 'flythrough3d')
            const { data, width, height } = await pipeline.backend.readPixels(pass.outputs.color)
            const bytes = new DataView(data.buffer, data.byteOffset, data.byteLength)
            tracks.push(Array.from({ length: steps + 1 }, (_, i) => {
                // Both volume atlases store row zero at the bottom of the image.
                const row = height - 1 - i
                const value = x => bytes.getFloat32((row * width + x) * 4, true)
                if (value(4) !== i) throw new Error(`Missing camera sample ${i}`)
                return [0, 1, 2, 3, 5, 6, 7].map(value)
            }))
        }
        return { backend: renderer.pipeline.backend.getName().toLowerCase(), tracks }
    } finally {
        await renderer.dispose()
    }
}

function assertFlight(tracks, backend) {
    const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
    const radius = 0.7 * Math.hypot(1.4, 0.9) * 0.3 * 0.2 / (2 * Math.PI)
    const chord = 2 * radius * Math.sin(Math.PI / FLIGHT_STEPS)
    for (const [index, track] of tracks.entries()) {
        const name = ['default', 'Mandelbox', 'stationary'][index]
        const label = `${backend} flythrough3d ${name}`
        assert.ok(track.flat().every(Number.isFinite), label)
        assert.deepEqual(track[0], track.at(-1), label)
        const peak = Math.max(...track.slice(1).map((p, i) => distance(p, track[i])))
        const push = track.map(p => p[3])
        const variation = Math.max(...push) - Math.min(...push)
        console.log(`${label} maximum step ${peak}, push variation ${variation}`)
        if (index !== 0) {
            assert.ok(push[0] > 0.08, `${label} lost the opening collision response`)
        }
        if (index === 2) {
            assert.equal(peak, 0, label)
            assert.equal(variation, 0, label)
            assert.deepEqual(track[0], tracks[1][0], label)
            continue
        }
        if (index === 1) assert.ok(variation > 1e-5, `${label} froze the collision response`)
        // The filtered Mandelbox field bounds the step by twice the chord.
        // The direct Mandelbulb gradient can exceed that on software WebGL2.
        // Require the original correction at every sample as well as smooth steps.
        if (index === 0) assert.ok(track.every(p => distance(p, p.slice(4)) === 0), `${label} differs from direct correction`)
        const limit = (index === 0 ? 3 : 2) * chord
        assert.ok(peak <= limit + 1e-6, `${label} jumps by ${peak}`)
        for (let i = 1; i < FLIGHT_STEPS / 2; i++) {
            assert.ok(distance(track[i], track[FLIGHT_STEPS - i]) > 0, `${label} retraces at ${i}`)
        }
    }
}

test('readback returns the top row first, and the image conversion holds untiled and in a tile',
    { timeout: 300000 }, async t => {
        process.env.SHADE_PROJECT_ROOT = root
        process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
        const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
        const baseUrl = await acquireServer(undefined, root, process.env.SHADE_EFFECTS_DIR)
        let browser
        try {
            browser = await launchShaderTestBrowser({ timeout: 30000 })
            for (const backend of backends) {
                await t.test(`${backend}: flythrough3d collision correction bounds camera steps`,
                    { timeout: 60000 }, async () => {
                        const { tracks } = await inPage(browser, baseUrl, backend, SCENE_SIZE, readFlight,
                            { steps: FLIGHT_STEPS }, installFlightProbe)
                        assertFlight(tracks, backend)
                    })
                await t.test(`${backend}: a 2D program's top row comes back first, at its image coordinates`,
                    { timeout: 60000 }, async () => {
                        const offsets = [[TILE, 0], [0, TILE]]
                        const result = await inPage(browser, baseUrl, backend, TILE, renderProbe,
                            { full: [FULL, FULL], offsets })
                        assert.equal(result.readbackOrder, 'top-down', 'the backend declares its readback order')
                        assertProbe(result.untiled, TILE, TILE, [0, 0], [TILE, TILE], `${backend} untiled`)
                        assert.ok(result.untiled.data[1] > result.untiled.data[(TILE * TILE - 1) * 4 + 1],
                            `${backend}: the first row read is the image top`)
                        for (const tile of result.tiles) {
                            assertProbe(tile, TILE, TILE, tile.offset, [FULL, FULL], `${backend} tile at ${tile.offset}`)
                        }
                    })

                await t.test(`${backend}: vertex-stage Y conversions place default imageCoord and custom vertex clip quads identically`,
                    { timeout: 60000 }, async () => {
                        const VERT_SIZE = 32
                        const result = await inPage(browser, baseUrl, backend, VERT_SIZE, renderVertexConversionProbes, {})
                        assertProbe(result.defaultVertexImage, VERT_SIZE, VERT_SIZE, [0, 0], [VERT_SIZE, VERT_SIZE],
                            `${backend} default vertex imageCoord`)

                        // Inspect center of each quadrant of customVertexImage (top row first):
                        // top-left (8, 8) = red, bottom-right (24, 24) = green, top-right (24, 8) = blue, bottom-left (8, 24) = black
                        const px = (x, y) => {
                            const i = (y * VERT_SIZE + x) * 4
                            return result.customVertexImage.data.slice(i, i + 4)
                        }
                        const tl = px(8, 8)
                        const br = px(24, 24)
                        const tr = px(24, 8)
                        const bl = px(8, 24)
                        assert.ok(tl[0] > 240 && tl[1] < 10 && tl[2] < 10, `${backend}: nmImageToClip top-left must be red (got ${tl})`)
                        assert.ok(br[1] > 240 && br[0] < 10 && br[2] < 10, `${backend}: nmImageToClip bottom-right must be green (got ${br})`)
                        assert.ok(tr[2] > 240 && tr[0] < 10 && tr[1] < 10, `${backend}: nmClipFromGL top-right must be blue (got ${tr})`)
                        assert.ok(bl[0] < 10 && bl[1] < 10 && bl[2] < 10, `${backend}: bottom-left must stay black (got ${bl})`)
                    })

                await t.test(`${backend}: a mesh at the near plane is lit and a closer face is clipped`, async () => {
                    const size = 64
                    const targets = ['scene_gbuf_albedo_metallic', 'scene_lit_color', 'o0']
                    for (const [z, side, depth] of [[0.375, 28, 0.125], [0.625, 0, 0], [0.5, 32, 1e-6]]) {
                        const dsl = `search synth
scene(
  ambient: 1,
  background: [0, 0, 0],
  camera(pos: [0, 0, 2], target: [0, 0, 0], fov: 90, near: 1, far: 9),
  mesh("box", size: [1, 1, 1], pos: [0, 0, ${z}])
    .material(solid(color: [1, 0, 0]).emit(strength: 1))
).write(o0)
render(o0)`
                        const { images } = await inPage(browser, baseUrl, backend, size, renderScene,
                            { dsl, targets, readDepth: true })
                        const label = `${backend} box z=${z}`
                        const mask = redMask(images.scene_gbuf_albedo_metallic)
                        assert.equal(count(mask), side * side, `${label} albedo coverage`)
                        assert.equal(images.depth.length, mask.length)
                        for (const [i, value] of images.depth.entries()) {
                            if (mask[i]) assert.ok(Math.abs(value - depth) < 1e-7, `${label} depth ${value} at ${i}`)
                            else assert.equal(value, 0, `${label} background depth at ${i}`)
                        }
                        for (const target of ['scene_lit_color', 'o0']) {
                            assert.deepEqual(redMask(images[target]), mask, `${label} ${target} coverage`)
                        }
                        const center = (size / 2 * size + size / 2) * 4
                        assert.deepEqual(images.o0.data.slice(center, center + 3), side ? [211, 0, 0] : [0, 0, 0], label)
                    }
                })

                await t.test(`${backend}: every scene target reads back top row first`, { timeout: 60000 }, async () => {
                    const targets = ['o0', 'scene_lit_color', 'scene_ssao', 'scene_gbuf_albedo_metallic', 'scene_gbuf_depth']
                    const { images } = await inPage(browser, baseUrl, backend, SCENE_SIZE, renderScene, { dsl: SCENE, targets })
                    const width = SCENE_SIZE
                    for (const target of ['o0', 'scene_lit_color', 'scene_gbuf_albedo_metallic']) {
                        const image = images[target]
                        assert.deepEqual([image.width, image.height], [SCENE_SIZE, SCENE_SIZE], `${target} size`)
                        const red = redMask(image)
                        const blue = blueMask(image)
                        assert.ok(count(red) > 20 && count(blue) > 20, `${backend} ${target}: both boxes are seen`)
                        assert.ok(meanRow(red, width) + 10 < meanRow(blue, width),
                            `${backend} ${target}: the red box reads above the blue box ` +
                            `(rows ${meanRow(red, width).toFixed(1)} and ${meanRow(blue, width).toFixed(1)} from the top)`)
                    }
                    // The floor fills the bottom of the depth target, and the sky its top.
                    const geometry = nonzeroMask(images.scene_gbuf_depth)
                    const quarter = SCENE_SIZE / 4
                    assert.ok(rowCoverage(geometry, width, SCENE_SIZE - quarter, SCENE_SIZE - 1) >= 0.95,
                        `${backend}: the floor fills the bottom quarter of scene_gbuf_depth`)
                    assert.ok(rowCoverage(geometry, width, 0, quarter - 1) <= 0.05,
                        `${backend}: the top quarter of scene_gbuf_depth is mostly sky`)
                    assertAgree(litMask(images.scene_lit_color), geometry, width, `${backend} lit surfaces on depth geometry`)
                    assertRegistered(redMask(images.scene_lit_color), redMask(images.scene_gbuf_albedo_metallic), width,
                        `${backend} lit red box on the albedo red box`)
                    assertRegistered(redMask(images.o0), redMask(images.scene_gbuf_albedo_metallic), width,
                        `${backend} o0 red box on the albedo red box`, { least: 0.9 })
                    const occluded = occludedMask(images.scene_ssao)
                    assert.ok(count(occluded) > 20, `${backend}: SSAO occludes some pixels`)
                    assertRegistered(occluded, geometry, width, `${backend} SSAO occlusion within depth`, { least: 0.9 })
                })

                await t.test(`${backend}: reflection and planar targets read back top row first`, { timeout: 60000 }, async () => {
                    const targets = ['scene_lit_color', 'scene_reflect_color', 'scene_planar_lit',
                        'scene_planar_gbuf_albedo_metallic', 'scene_planar_gbuf_depth']
                    const { images } = await inPage(browser, baseUrl, backend, SCENE_SIZE, renderScene,
                        { dsl: REFLECTING_SCENE, targets })
                    const width = SCENE_SIZE
                    assertRegistered(redMask(images.scene_reflect_color), redMask(images.scene_lit_color), width,
                        `${backend} reflect keeps the lit red box`)
                    // The mirrored view sees the blue box, the one near the floor.
                    const mirrored = blueMask(images.scene_planar_gbuf_albedo_metallic)
                    assert.ok(count(mirrored) > 20, `${backend}: the mirrored view sees the blue box`)
                    assertRegistered(blueMask(images.scene_planar_lit), mirrored, width,
                        `${backend} planar lit blue box on the planar albedo`, { least: 0.9 })
                    assertRegistered(mirrored, nonzeroMask(images.scene_planar_gbuf_depth), width,
                        `${backend} planar albedo within planar depth`)
                    // A mirror image of a box standing on the floor lies below the box.
                    const box = meanRow(blueMask(images.scene_lit_color), width)
                    const image = meanRow(blueMask(images.scene_planar_lit), width)
                    assert.ok(image > box + 4,
                        `${backend}: the mirror image lies below the blue box (rows ${image.toFixed(1)} and ${box.toFixed(1)} from the top)`)
                })
            }
        } finally {
            await browser?.close()
            await releaseServer()
        }
    })
