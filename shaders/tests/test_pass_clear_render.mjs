import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const selected = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : null
if (selected) assert.ok(['webgl2', 'webgpu'].includes(selected))
const backends = selected ? [selected] : ['webgl2', 'webgpu']

const SIZE = 64

function fillShader(r, g, b, a) {
    return {
        glsl: `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(${r}, ${g}, ${b}, ${a}); }`,
        wgsl: `struct Params { gain: f32, }
@group(0) @binding(0) var<uniform> params: Params;
@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(${r}, ${g}, ${b}, ${a}) * params.gain; }`
    }
}

const singlePointShader = {
    vertex: `#version 300 es
precision highp float;
void main() {
    float x = ((16.0 + 0.5) / 64.0) * 2.0 - 1.0;
    float y = ((16.0 + 0.5) / 64.0) * 2.0 - 1.0;
    gl_Position = vec4(x, y, 0.0, 1.0);
    gl_PointSize = 1.0;
}`,
    fragment: `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(1.0, 0.0, 0.0, 1.0); }`,
    wgsl: `struct Params { gain: f32, }
@group(0) @binding(0) var<uniform> params: Params;
@vertex fn vertexMain(@builtin(vertex_index) _idx: u32) -> @builtin(position) vec4<f32> {
    let x = ((16.0 + 0.5) / 64.0) * 2.0 - 1.0;
    let y = ((16.0 + 0.5) / 64.0) * 2.0 - 1.0;
    return vec4<f32>(x, y, 0.0, 1.0);
}
@fragment fn fragmentMain() -> @location(0) vec4<f32> {
    return vec4<f32>(1.0, 0.0, 0.0, 1.0) * params.gain;
}`
}

const copyShader = {
    glsl: `#version 300 es
precision highp float;
uniform sampler2D workTex;
out vec4 fragColor;
void main() { fragColor = texelFetch(workTex, ivec2(gl_FragCoord.xy), 0); }`,
    wgsl: `@group(0) @binding(0) var workTex: texture_2d<f32>;
@fragment fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    return textureLoad(workTex, vec2<i32>(pos.xy), 0);
}`
}

const mrtFillShader = {
    glsl: `#version 300 es
precision highp float;
layout(location = 0) out vec4 outA;
layout(location = 1) out vec4 outB;
void main() {
    outA = vec4(0.0, 0.0, 1.0, 1.0);
    outB = vec4(0.0, 1.0, 0.0, 1.0);
}`,
    wgsl: `struct Params { gain: f32, }
@group(0) @binding(0) var<uniform> params: Params;
struct Out {
    @location(0) outA: vec4<f32>,
    @location(1) outB: vec4<f32>,
};
@fragment fn main() -> Out {
    var o: Out;
    o.outA = vec4<f32>(0.0, 0.0, 1.0, 1.0) * params.gain;
    o.outB = vec4<f32>(0.0, 1.0, 0.0, 1.0) * params.gain;
    return o;
}`
}

const mrtPartialShader = {
    glsl: `#version 300 es
precision highp float;
layout(location = 0) out vec4 outA;
layout(location = 1) out vec4 outB;
void main() {
    ivec2 c = ivec2(gl_FragCoord.xy);
    if (c.x != 16 || c.y != 16) discard;
    outA = vec4(1.0, 0.0, 0.0, 1.0);
    outB = vec4(1.0, 1.0, 0.0, 1.0);
}`,
    wgsl: `struct Params { gain: f32, }
@group(0) @binding(0) var<uniform> params: Params;
struct Out {
    @location(0) outA: vec4<f32>,
    @location(1) outB: vec4<f32>,
};
@fragment fn main(@builtin(position) pos: vec4<f32>) -> Out {
    let c = vec2<i32>(pos.xy);
    if (c.x != 16 || c.y != 16) { discard; }
    var o: Out;
    o.outA = vec4<f32>(1.0, 0.0, 0.0, 1.0) * params.gain;
    o.outB = vec4<f32>(1.0, 1.0, 0.0, 1.0) * params.gain;
    return o;
}`
}

const mrtCombineShader = {
    glsl: `#version 300 es
precision highp float;
uniform sampler2D texA;
uniform sampler2D texB;
out vec4 fragColor;
void main() {
    ivec2 c = ivec2(gl_FragCoord.xy);
    vec4 a = texelFetch(texA, c, 0);
    vec4 b = texelFetch(texB, c, 0);
    fragColor = vec4(a.r, b.g, a.b, max(a.a, b.a));
}`,
    wgsl: `@group(0) @binding(0) var texA: texture_2d<f32>;
@group(0) @binding(1) var texB: texture_2d<f32>;
@fragment fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let c = vec2<i32>(pos.xy);
    let a = textureLoad(texA, c, 0);
    let b = textureLoad(texB, c, 0);
    return vec4<f32>(a.r, b.g, a.b, max(a.a, b.a));
}`
}

function pointEffect(func, clearMode) {
    const drawPass = {
        program: 'dot',
        drawMode: 'points',
        count: 1,
        outputs: { fragColor: 'work' }
    }
    if (clearMode !== undefined) drawPass.clear = clearMode
    return {
        namespace: 'user',
        name: func,
        func,
        starter: true,
        globals: { gain: { type: 'float', default: 1, min: 0, max: 1 } },
        textures: { work: { width: SIZE, height: SIZE, format: 'rgba16f' } },
        shaders: {
            backdrop: fillShader('0.0', '0.0', '1.0', '1.0'),
            dot: singlePointShader,
            copy: copyShader
        },
        passes: [
            { program: 'backdrop', outputs: { fragColor: 'work' } },
            drawPass,
            { program: 'copy', inputs: { workTex: 'work' }, outputs: { fragColor: 'outputTex' } }
        ]
    }
}

function mrtEffect(func, clearMode) {
    const partialPass = {
        program: 'partial',
        outputs: { outA: 'workA', outB: 'workB' }
    }
    if (clearMode !== undefined) partialPass.clear = clearMode
    return {
        namespace: 'user',
        name: func,
        func,
        starter: true,
        globals: { gain: { type: 'float', default: 1, min: 0, max: 1 } },
        textures: {
            workA: { width: SIZE, height: SIZE, format: 'rgba16f' },
            workB: { width: SIZE, height: SIZE, format: 'rgba16f' }
        },
        shaders: {
            fill: mrtFillShader,
            partial: mrtPartialShader,
            combine: mrtCombineShader
        },
        passes: [
            { program: 'fill', outputs: { outA: 'workA', outB: 'workB' } },
            partialPass,
            { program: 'combine', inputs: { texA: 'workA', texB: 'workB' }, outputs: { fragColor: 'outputTex' } }
        ]
    }
}

function histogram(pixels) {
    const counts = {}
    for (let i = 0; i < pixels.length; i += 4) {
        const key = `${pixels[i]},${pixels[i + 1]},${pixels[i + 2]},${pixels[i + 3]}`
        counts[key] = (counts[key] || 0) + 1
    }
    return counts
}

test('effect pass clear matches across WebGL2 and WebGPU', { timeout: 120000 }, async t => {
    process.env.SHADE_PROJECT_ROOT = root
    const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
    const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
    const baseUrl = await acquireServer(undefined, root, effectsDir)
    let browser
    try {
        browser = await launchShaderTestBrowser({ timeout: 30000 })
        const pointCases = [
            ['clearPointTrue', true, { '0,0,0,0': 4095, '255,0,0,255': 1 }],
            ['clearPointFalse', false, { '0,0,255,255': 4095, '255,0,0,255': 1 }],
            ['clearPointOmitted', undefined, { '0,0,255,255': 4095, '255,0,0,255': 1 }]
        ]
        const mrtCases = [
            ['clearMrtTrue', true, { '0,0,0,0': 4095, '255,255,0,255': 1 }],
            ['clearMrtFalse', false, { '0,255,255,255': 4095, '255,255,0,255': 1 }],
            ['clearMrtOmitted', undefined, { '0,255,255,255': 4095, '255,255,0,255': 1 }]
        ]

        for (const backend of backends) {
            for (const [func, clearMode, expected] of pointCases) {
                await t.test(`${backend}: point pass clear=${String(clearMode)}`, { timeout: 15000 }, async () => {
                    const page = await browser.newPage()
                    const errors = []
                    page.on('pageerror', error => errors.push(error.message))
                    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
                    try {
                        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                        await page.setContent(`<canvas width="${SIZE}" height="${SIZE}"></canvas>`)
                        const result = await page.evaluate(async ({ baseUrl, backend, raw, func, size }) => {
                            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
                            const renderer = new CanvasRenderer({
                                canvas: document.querySelector('canvas'),
                                width: size,
                                height: size,
                                basePath: `${baseUrl}`, useBundles: true, bundlePath: `${baseUrl}/effects`,
                                preferWebGPU: backend === 'webgpu'
                            })
                            try {
                                await renderer.loadManifest()
                                await renderer.registerPortableEffect(raw)
                                await renderer.compile(`search user\n${func}().write(o0)\nrender(o0)`)
                                renderer.stop()
                                await renderer.render(0)
                                await renderer.render(0)
                                const pipeline = renderer.pipeline
                                const target = pipeline.frameReadTextures?.get('o0') ?? pipeline.surfaces.get('o0').read
                                const pixels = await pipeline.backend.readPixels(target)
                                return { backend: pipeline.backend.getName().toLowerCase(), pixels: Array.from(pixels.data) }
                            } finally {
                                await renderer.dispose()
                            }
                        }, { baseUrl, backend, raw: pointEffect(func, clearMode), func, size: SIZE })

                        assert.equal(result.backend, backend, 'the requested backend must execute')
                        assert.deepEqual(histogram(result.pixels), expected)
                        assert.deepEqual(errors, [])
                    } finally {
                        await page.close()
                    }
                })
            }

            for (const [func, clearMode, expected] of mrtCases) {
                await t.test(`${backend}: MRT pass clear=${String(clearMode)}`, { timeout: 15000 }, async () => {
                    const page = await browser.newPage()
                    const errors = []
                    page.on('pageerror', error => errors.push(error.message))
                    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
                    try {
                        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                        await page.setContent(`<canvas width="${SIZE}" height="${SIZE}"></canvas>`)
                        const result = await page.evaluate(async ({ baseUrl, backend, raw, func, size }) => {
                            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
                            const renderer = new CanvasRenderer({
                                canvas: document.querySelector('canvas'),
                                width: size,
                                height: size,
                                basePath: `${baseUrl}`, useBundles: true, bundlePath: `${baseUrl}/effects`,
                                preferWebGPU: backend === 'webgpu'
                            })
                            try {
                                await renderer.loadManifest()
                                await renderer.registerPortableEffect(raw)
                                await renderer.compile(`search user\n${func}().write(o0)\nrender(o0)`)
                                renderer.stop()
                                await renderer.render(0)
                                await renderer.render(0)
                                const pipeline = renderer.pipeline
                                const target = pipeline.frameReadTextures?.get('o0') ?? pipeline.surfaces.get('o0').read
                                const pixels = await pipeline.backend.readPixels(target)
                                return { backend: pipeline.backend.getName().toLowerCase(), pixels: Array.from(pixels.data) }
                            } finally {
                                await renderer.dispose()
                            }
                        }, { baseUrl, backend, raw: mrtEffect(func, clearMode), func, size: SIZE })

                        assert.equal(result.backend, backend, 'the requested backend must execute')
                        assert.deepEqual(histogram(result.pixels), expected)
                        assert.deepEqual(errors, [])
                    } finally {
                        await page.close()
                    }
                })
            }
        }
    } finally {
        await browser?.close()
        await releaseServer()
    }
})
