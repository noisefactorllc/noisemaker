import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const selected = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : null
if (selected) assert.ok(['webgl2', 'webgpu'].includes(selected))
const backends = selected ? [selected] : ['webgl2', 'webgpu']

const SIZE = 64
const PIXEL_COUNT = SIZE * SIZE

const BASE_GLSL = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(0.0, 0.0, 1.0, 1.0); }`

const BASE_WGSL = `@fragment fn main() -> @location(0) vec4<f32> {
    return vec4<f32>(0.0, 0.0, 1.0, 1.0);
}`

const UNUSED_GLSL = `#version 300 es
precision highp float;
uniform float gain;
out vec4 fragColor;
void main() { fragColor = vec4(0.0, 0.0, 1.0, 1.0); }`

const UNUSED_WGSL = `@group(0) @binding(0) var<uniform> gain: f32;
@fragment fn main() -> @location(0) vec4<f32> {
    return vec4<f32>(0.0, 0.0, 1.0, 1.0);
}`

const USED_GLSL = `#version 300 es
precision highp float;
uniform float gain;
out vec4 fragColor;
void main() { fragColor = vec4(0.0, 0.0, 1.0, 1.0) * gain; }`

const USED_WGSL = `@group(0) @binding(0) var<uniform> gain: f32;
@fragment fn main() -> @location(0) vec4<f32> {
    return vec4<f32>(0.0, 0.0, 1.0, 1.0) * gain;
}`

const CASES = [
    {
        label: 'resource-free fragment shader',
        mode: 'definition',
        expectedBindings: [],
        expectedSourceHasBindings: false,
        definition: {
            namespace: 'user',
            name: 'emptyBindings',
            func: 'emptyBindings',
            globals: {},
            shaders: { blue: { glsl: BASE_GLSL, wgsl: BASE_WGSL } },
            passes: [{ program: 'blue', outputs: { fragColor: 'outputTex' } }]
        }
    },
    {
        label: 'unused uniform control',
        mode: 'definition',
        expectedBindings: [],
        expectedSourceHasBindings: true,
        definition: {
            namespace: 'user',
            name: 'emptyBindingsUnused',
            func: 'emptyBindingsUnused',
            globals: {},
            shaders: { blue: { glsl: UNUSED_GLSL, wgsl: UNUSED_WGSL } },
            passes: [{ program: 'blue', outputs: { fragColor: 'outputTex' } }]
        }
    },
    {
        label: 'used uniform control',
        mode: 'definition',
        expectedBindings: ['gain'],
        expectedSourceHasBindings: true,
        definition: {
            namespace: 'user',
            name: 'emptyBindingsUsed',
            func: 'emptyBindingsUsed',
            globals: { gain: { type: 'float', default: 1, min: 0, max: 1 } },
            shaders: { blue: { glsl: USED_GLSL, wgsl: USED_WGSL } },
            passes: [{ program: 'blue', outputs: { fragColor: 'outputTex' } }]
        }
    },
    {
        label: 'resource-free native v2 package',
        mode: 'package',
        expectedBindings: [],
        expectedSourceHasBindings: false,
        func: 'emptyBindingsPkg',
        files: {
            'definition.json': JSON.stringify({
                format: 'noisemaker-portable-effect',
                version: 2,
                namespace: 'user',
                name: 'emptyBindingsPkg',
                func: 'emptyBindingsPkg',
                globals: {},
                passes: {
                    blue: { program: 'blue', outputs: { fragColor: 'outputTex' } }
                }
            }, null, 2),
            'glsl/blue.glsl': BASE_GLSL,
            'wgsl/blue.wgsl': BASE_WGSL
        }
    }
]

function assertOpaqueBlueFrame(pixels, label) {
    assert.equal(pixels.length, PIXEL_COUNT * 4, `${label}: expected ${PIXEL_COUNT} RGBA pixels`)
    for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] !== 0 || pixels[i + 1] !== 0 || pixels[i + 2] !== 255 || pixels[i + 3] !== 255) {
            const px = i / 4
            assert.fail(`${label}: pixel ${px} was [${pixels[i]},${pixels[i + 1]},${pixels[i + 2]},${pixels[i + 3]}], expected [0,0,255,255]`)
        }
    }
}

test('resource-free Portable fragment shaders render opaque blue on WebGL2 and WebGPU without validation diagnostics', { timeout: 120000 }, async t => {
    process.env.SHADE_PROJECT_ROOT = root
    const effectsDir = process.env.SHADE_EFFECTS_DIR
    if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
    const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
    const baseUrl = await acquireServer(undefined, root, effectsDir)
    let browser
    try {
        browser = await launchShaderTestBrowser({ timeout: 30000 })
        for (const backend of backends) {
            for (const testCase of CASES) {
                await t.test(`${backend}: ${testCase.label}`, { timeout: 20000 }, async () => {
                    const page = await browser.newPage()
                    const errors = []
                    const warnings = []
                    page.on('pageerror', error => errors.push(error.message))
                    page.on('console', message => {
                        const text = message.text()
                        if (message.type() === 'error') errors.push(text)
                        else if (message.type() === 'warning' && !isReadbackPerformanceWarning(text)) warnings.push(text)
                    })
                    try {
                        await page.goto(`${baseUrl}/effects/manifest.json`)
                        await page.setContent(`<canvas width="${SIZE}" height="${SIZE}"></canvas>`)
                        const result = await page.evaluate(async ({ baseUrl, testCase, backend, size }) => {
                            const { CanvasRenderer, loadPortablePackage, packageFiles } = await import(`${baseUrl}/shaders/src/index.js`)
                            const renderer = new CanvasRenderer({
                                canvas: document.querySelector('canvas'),
                                width: size,
                                height: size,
                                basePath: `${baseUrl}`, useBundles: true, bundlePath: `${baseUrl}/effects`,
                                preferWebGPU: backend === 'webgpu'
                            })
                            try {
                                await renderer.loadManifest()
                                let func
                                if (testCase.mode === 'package') {
                                    const encoder = new TextEncoder()
                                    const files = new Map(Object.entries(testCase.files).map(([name, text]) => [name, encoder.encode(text)]))
                                    const loaded = loadPortablePackage(files, { backend })
                                    if (loaded.diagnostics.length > 0) {
                                        throw new Error(`loader diagnostics: ${JSON.stringify(loaded.diagnostics)}`)
                                    }
                                    const copied = packageFiles(loaded)
                                    for (const [name, bytes] of files) {
                                        const roundTripped = copied.get(name)
                                        if (!roundTripped || roundTripped.length !== bytes.length ||
                                            roundTripped.some((value, idx) => value !== bytes[idx])) {
                                            throw new Error(`package round-trip changed ${name}`)
                                        }
                                    }
                                    await renderer.registerPortableEffect({ ...loaded.definition, shaders: loaded.shaders })
                                    func = testCase.func
                                } else {
                                    await renderer.registerPortableEffect(testCase.definition)
                                    func = testCase.definition.func
                                }

                                await renderer.compile(`search user\n${func}().write(o0)\nrender(o0)`)
                                const device = renderer.pipeline.backend.device
                                device?.pushErrorScope?.('validation')
                                await renderer.render(0)
                                await renderer.render(0)
                                await device?.queue?.onSubmittedWorkDone?.()
                                const validationError = device ? (await device.popErrorScope())?.message ?? null : null

                                const pipeline = renderer.pipeline
                                const pass = pipeline.graph.passes.find(candidate => candidate.effectFunc === func)
                                const programInfo = pass ? pipeline.backend.programs?.get(pass.program) : null
                                const target = pipeline.frameReadTextures?.get('o0') ?? pipeline.surfaces.get('o0').read
                                const pixels = await pipeline.backend.readPixels(target)
                                return {
                                    backend: pipeline.backend.getName().toLowerCase(),
                                    validationError,
                                    bindings: Array.isArray(programInfo?.bindings)
                                        ? programInfo.bindings.map(binding => binding.name)
                                        : null,
                                    sourceHasBindings: programInfo?._sourceHasBindings ?? null,
                                    pixels: Array.from(pixels.data)
                                }
                            } finally {
                                await renderer.dispose()
                            }
                        }, { baseUrl, testCase, backend, size: SIZE })

                        assert.equal(result.backend, backend, 'backend fallback cannot qualify the requested backend')
                        assert.equal(result.validationError, null, `${backend} ${testCase.label}: unexpected WebGPU validation error`)
                        assert.deepEqual(errors, [], `${backend} ${testCase.label}: unexpected page/console errors`)
                        assert.deepEqual(warnings, [], `${backend} ${testCase.label}: unexpected console warnings`)
                        if (backend === 'webgpu') {
                            assert.deepEqual(result.bindings, testCase.expectedBindings)
                            assert.equal(result.sourceHasBindings, testCase.expectedSourceHasBindings)
                        }
                        assertOpaqueBlueFrame(result.pixels, `${backend} ${testCase.label}`)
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
