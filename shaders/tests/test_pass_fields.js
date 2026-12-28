/**
 * Regression tests for the uncopied pass-field propagation.
 *
 * These pin five pass fields that `expand()` copies onto the constructed pass
 * object:
 *   - `name` and `type`: queryable pass labels (backend shader-kind dispatch
 *     stays source-derived);
 *   - `viewport`: per-pass viewport spec (numbers or dimension expressions),
 *     resolved to backend {x, y, w, h} numbers at execution time;
 *   - `clear`: per-pass clear flag clearing render-pass colour attachments
 *     before execution on WebGL2 and WebGPU;
 *   - `samplerTypes`: per-binding sampler selection consumed by the WebGPU
 *     backend.
 *
 * All paths go through public entry points: `compileGraph()` (expansion) and
 * the `Pipeline` class with a recording backend that captures every pass
 * handed to `executePass()`.
 *
 * Run:  node shaders/tests/test_pass_fields.js
 */

import assert from 'node:assert/strict'
import { compileGraph } from '../src/runtime/compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { Backend } from '../src/runtime/backend.js'
import { Effect } from '../src/runtime/effect.js'
import {
    registerEffect, registerOp, registerStarterOps
} from '../src/index.js'

let passed = 0
let failed = 0

async function test(name, fn) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (e) {
        console.error(`FAIL: ${name}`)
        console.error(e && e.message ? e.message : e)
        failed++
    }
}

// ---------------------------------------------------------------------------
// Probe effects
// ---------------------------------------------------------------------------

const fieldProbeDef = {
    name: 'Pass Field Probe',
    namespace: 'synth',
    func: 'passFieldProbe',
    description: 'Pass-field propagation probe used by tests',
    tags: ['noise', 'util'],
    globals: {
        vol: {
            type: 'int', default: 16, min: 1, max: 64, uniform: 'vol',
            ui: { label: 'vol', control: 'slider' }
        }
    },
    textures: {
        acc: { width: 64, height: 64, format: 'rgba16f' }
    },
    shaders: {
        probe: {
            fragment: `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(0.0); }`,
            wgsl: `@fragment
fn main() -> @location(0) vec4<f32> {
    return vec4f(0.0);
}`,
            fragmentEntryPoint: 'main'
        }
    },
    passes: [
        {
            name: 'probePass',
            program: 'probe',
            type: 'compute',
            clear: true,
            samplerTypes: { src: 'nearest' },
            viewport: { x: 2, y: 4, width: { param: 'vol', default: 16 }, height: 64 },
            inputs: {},
            outputs: { color: 'acc' }
        }
    ]
}

const plainProbeDef = {
    name: 'Plain Pass Probe',
    namespace: 'synth',
    func: 'plainPassProbe',
    description: 'Default pass probe used by tests',
    tags: ['noise', 'util'],
    textures: {
        scratch: { width: 32, height: 32, format: 'rgba16f' }
    },
    shaders: {
        probe: {
            fragment: `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(0.0); }`,
            wgsl: `@fragment
fn main() -> @location(0) vec4<f32> {
    return vec4f(0.0);
}`,
            fragmentEntryPoint: 'main'
        }
    },
    passes: [
        { program: 'probe', inputs: {}, outputs: { color: 'scratch' } }
    ]
}

for (const def of [fieldProbeDef, plainProbeDef]) {
    const instance = new Effect(def)
    // Effect's config constructor copies neither `shaders` nor `textures3d`;
    // tests set them as instance fields exactly like shipped class effects.
    if (def.shaders) instance.shaders = def.shaders
    if (def.textures3d) instance.textures3d = def.textures3d
    registerEffect(instance.func, instance)
    registerEffect(`synth.${instance.func}`, instance)
    registerOp(`synth.${instance.func}`, {
        name: instance.func,
        args: Object.entries(instance.globals || {}).map(([key, spec]) => ({
            name: key,
            type: spec.type,
            default: spec.default
        }))
    })
    const isStarter = !((instance.passes || []).some(p =>
        p.inputs && Object.values(p.inputs).some(v =>
            ['inputTex', 'inputTex3d', 'src', 'o0', 'o1'].includes(v))))
    if (isStarter) registerStarterOps([`synth.${instance.func}`])
}

// ---------------------------------------------------------------------------
// Part 1: expansion — authored pass fields are copied into expanded passes
// ---------------------------------------------------------------------------

await test('expand() copies name/type/clear/samplerTypes/viewport into the expanded pass', () => {
    const graph = compileGraph('search synth\npassFieldProbe().write(o0)\nrender(o0)')
    const probePass = graph.passes.find(p => p.effectFunc === 'passFieldProbe')
    assert.ok(probePass, 'expanded graph must contain the probe pass')
    assert.equal(probePass.name, 'probePass')
    assert.equal(probePass.type, 'compute')
    assert.equal(probePass.clear, true)
    assert.deepEqual(probePass.samplerTypes, { src: 'nearest' })
    assert.deepEqual(probePass.viewport, {
        x: 2, y: 4, width: { param: 'vol', default: 16 }, height: 64
    })
})

await test('expand() leaves unauthored pass fields absent (default parity)', () => {
    const graph = compileGraph('search synth\nplainPassProbe().write(o0)\nrender(o0)')
    const plainPass = graph.passes.find(p => p.effectFunc === 'plainPassProbe')
    assert.ok(plainPass, 'expanded graph must contain the plain pass')
    assert.equal(plainPass.name, undefined)
    assert.equal(plainPass.type, undefined)
    assert.equal(plainPass.clear, undefined)
    assert.equal(plainPass.samplerTypes, undefined)
    assert.equal(plainPass.viewport, undefined)
})

// ---------------------------------------------------------------------------
// Part 2: pipeline — fields reach backend execution
// ---------------------------------------------------------------------------

class RecordingBackend extends Backend {
    constructor() {
        super(null)
        this.executed = []
    }

    async init() {}

    createTexture(id, spec) {
        this.textures.set(id, {
            id, width: spec.width, height: spec.height, format: spec.format
        })
        return this.textures.get(id)
    }

    createTexture3D(id, spec) {
        this.textures.set(id, {
            id, width: spec.width, height: spec.height, depth: spec.depth,
            format: spec.format, is3D: true
        })
        return this.textures.get(id)
    }

    destroyTexture() {}

    async buildProgram(id, spec) { return { handle: id, type: spec.type } }

    executePass(pass) { this.executed.push(pass) }

    beginFrame() {}

    endFrame() {}

    resize() {}

    async readPixels() {
        return { width: 1, height: 1, data: new Uint8Array(4) }
    }

    getName() { return 'Recording' }

    static isAvailable() { return true }
}

function pipelineFor(source) {
    const graph = compileGraph(source)
    graph.renderSurface = null // recording backend has no present path
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend)
    return { pipeline, backend }
}

await test('pipeline executes the probe pass with clear/samplerTypes/name/type', async () => {
    const { pipeline, backend } = pipelineFor('search synth\npassFieldProbe().write(o0)\nrender(o0)')
    await pipeline.init(256, 256)

    backend.executed.length = 0
    pipeline.render(0)
    assert.equal(backend.executed.length, 1, 'the probe pass must execute once per frame')
    const pass = backend.executed[0]
    assert.equal(pass.clear, true, 'authored clear flag must reach backend execution')
    assert.deepEqual(pass.samplerTypes, { src: 'nearest' },
        'authored samplerTypes must reach backend execution')
    assert.equal(pass.name, 'probePass')
    assert.equal(pass.type, 'compute')
})

await test('pipeline resolves an authored dimension viewport to backend numbers', async () => {
    const { pipeline, backend } = pipelineFor('search synth\npassFieldProbe().write(o0)\nrender(o0)')
    await pipeline.init(256, 256)

    backend.executed.length = 0
    pipeline.render(0)
    const pass = backend.executed[0]
    // width {param: 'vol', default: 16} with vol=16 in pass uniforms -> 16;
    // height 64; x/y defaults applied from the authored spec.
    assert.deepEqual(pass.viewportResolved, { x: 2, y: 4, w: 16, h: 64 },
        'authored dimension viewport must resolve to backend x/y/w/h numbers')
    assert.deepEqual(pass.viewport,
        { x: 2, y: 4, width: { param: 'vol', default: 16 }, height: 64 },
        'the authored viewport spec must stay queryable on the expanded pass')
})

await test('authored viewport resolution tracks the pass uniform value', async () => {
    const { pipeline, backend } = pipelineFor('search synth\npassFieldProbe().write(o0)\nrender(o0)')
    await pipeline.init(256, 256)

    backend.executed.length = 0
    pipeline.render(0)
    const pass = backend.executed[0]
    pass.uniforms.vol = 32
    backend.executed.length = 0
    pipeline.render(0)
    assert.deepEqual(backend.executed[0].viewportResolved, { x: 2, y: 4, w: 32, h: 64 },
        'a param-driven viewport must track the updated uniform value')
})

await test('numeric authored viewports pass through unchanged', async () => {
    const graph = compileGraph('search synth\nplainPassProbe().write(o0)\nrender(o0)')
    graph.passes[0].viewport = { x: 2, y: 3, w: 8, h: 8 }
    graph.renderSurface = null
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(256, 256)

    backend.executed.length = 0
    pipeline.render(0)
    assert.deepEqual(backend.executed[0].viewportResolved, { x: 2, y: 3, w: 8, h: 8 },
        'a numeric viewport must pass through exactly')
})

await test('plain passes carry no viewport resolution (default parity)', async () => {
    const { pipeline, backend } = pipelineFor('search synth\nplainPassProbe().write(o0)\nrender(o0)')
    await pipeline.init(256, 256)

    backend.executed.length = 0
    pipeline.render(0)
    const pass = backend.executed[0]
    assert.equal(pass.viewport, undefined)
    assert.equal(pass.viewportResolved, undefined)
    assert.equal(pass.clear, undefined)
    assert.equal(pass.samplerTypes, undefined)
})

await test('oscillator uniform resolution keeps the resolved viewport', async () => {
    const graph = compileGraph('search synth\npassFieldProbe().write(o0)\nrender(o0)')
    graph.passes[0].uniforms.vol = { type: 'Oscillator', waveform: 'sine', frequency: 1, amplitude: 4, offset: 8 }
    graph.renderSurface = null
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(256, 256)

    backend.executed.length = 0
    pipeline.render(0)
    const pass = backend.executed[0]
    assert.ok(Number.isFinite(pass.uniforms.vol), 'oscillator uniforms must be resolved for the frame')
    const resolved = pass.viewportResolved
    assert.ok(resolved, 'the oscillator pass proxy must carry a resolved viewport')
    assert.equal(resolved.x, 2)
    assert.equal(resolved.y, 4)
    assert.equal(resolved.w, pass.uniforms.vol,
        'the resolved viewport width must track the resolved uniform value')
    assert.equal(resolved.h, 64)
    assert.equal(pass.clear, true, 'the oscillator pass proxy must carry clear')
    assert.deepEqual(pass.samplerTypes, { src: 'nearest' },
        'the oscillator pass proxy must carry samplerTypes')
})

await test('resolvePassViewport validates numeric bounds even after caching a valid box', async () => {
    const graph = compileGraph('search synth\nplainPassProbe().write(o0)\nrender(o0)')
    graph.renderSurface = null
    const pipeline = new Pipeline(graph, new RecordingBackend())
    await pipeline.init(64, 32)
    const viewport = { x: 0, y: 0, w: 32, h: 16 }
    const pass = { viewport }
    pipeline.resolvePassViewport(pass)
    assert.equal(pass.viewportResolved, viewport)
    Object.assign(viewport, { x: -1, y: -2, w: 0, h: -3 })
    pipeline.resolvePassViewport(pass)
    assert.deepEqual(pass.viewportResolved, { x: 0, y: 0, w: 1, h: 1 })
    const invalid = { viewport: { x: NaN, y: Infinity, w: Infinity, h: NaN } }
    pipeline.resolvePassViewport(invalid)
    assert.deepEqual(invalid.viewportResolved, { x: 64, y: 32, w: 64, h: 32 })
    Object.assign(viewport, { x: 0, y: 1, w: 32, h: 16 })
    pipeline.resolvePassViewport(pass)
    assert.equal(pass.viewportResolved, viewport)
})

await test('resolvePassViewport resolves omitted and explicit zero origins to 0', async () => {
    const graph = compileGraph('search synth\nplainPassProbe().write(o0)\nrender(o0)')
    graph.renderSurface = null
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(64, 64)

    const cases = [
        [{ width: 32, height: 32 }, {}, { x: 0, y: 0, w: 32, h: 32 }],
        [{ x: 0, y: 0, width: 32, height: 32 }, {}, { x: 0, y: 0, w: 32, h: 32 }],
        [{ x: null, width: 16, height: 12 }, {}, { x: 0, y: 0, w: 16, h: 12 }],
        [{ y: null, width: 16, height: 12 }, {}, { x: 0, y: 0, w: 16, h: 12 }],
        [{ x: null, y: null, width: 16, height: 12 }, {}, { x: 0, y: 0, w: 16, h: 12 }],
        [{ x: null, y: 4, width: 16, height: 12 }, {}, { x: 0, y: 4, w: 16, h: 12 }],
        [{ x: 4, y: null, width: 16, height: 12 }, {}, { x: 4, y: 0, w: 16, h: 12 }],
        [{ w: 24, h: 20 }, {}, { x: 0, y: 0, w: 24, h: 20 }],
        [{ x: '0%', y: '25%', width: '50%', height: '50%' }, {}, { x: 0, y: 16, w: 32, h: 32 }],
        [{ x: -4, y: -2, width: 16, height: 16 }, {}, { x: 0, y: 0, w: 16, h: 16 }],
        [{ width: { param: 'volumeSize', default: 32 }, height: { param: 'volumeSize', power: 2, default: 1024 } }, { volumeSize: 32 }, { x: 0, y: 0, w: 32, h: 1024 }],
        [{ x: { param: 'ox', paramDefault: 0 }, y: { param: 'oy', paramDefault: 0 }, width: 16, height: 12 }, { ox: 0, oy: 0 }, { x: 0, y: 0, w: 16, h: 12 }],
    ]
    for (const [viewport, uniforms, expected] of cases) {
        const pass = { viewport, uniforms }
        pipeline.resolvePassViewport(pass)
        assert.deepEqual(pass.viewportResolved, expected, `viewport ${JSON.stringify(viewport)}`)
    }
})

await test('WebGPUBackend.resolveViewport prefers pass.viewportResolved over target texture dimensions', async () => {
    const { WebGPUBackend } = await import('../src/runtime/backends/webgpu.js')
    const tex = { width: 64, height: 64 }
    assert.deepEqual(
        WebGPUBackend.prototype.resolveViewport.call({}, { viewportResolved: { x: 8, y: 12, w: 24, h: 20 } }, tex),
        { x: 8, y: 12, w: 24, h: 20 }
    )
    assert.deepEqual(
        WebGPUBackend.prototype.resolveViewport.call({}, { viewport: { x: 4, y: 6, w: 16, h: 12 } }, tex),
        { x: 4, y: 6, w: 16, h: 12 }
    )
    assert.deepEqual(
        WebGPUBackend.prototype.resolveViewport.call({}, {}, tex),
        { x: 0, y: 0, w: 64, h: 64 }
    )
})

await test('WebGL2Backend.executePass honors pass viewport on texture-output passes and falls back to texture dimensions', async () => {
    const { WebGL2Backend } = await import('../src/runtime/backends/webgl2.js')
    const calls = []
    const cache = new Map()
    let nextConst = 1
    const gl = new Proxy({}, {
        get(_target, prop) {
            if (cache.has(prop)) return cache.get(prop)
            let value
            if (prop === 'NO_ERROR') value = 0
            else if (prop === 'getShaderParameter') value = () => true
            else if (prop === 'getProgramParameter') value = (_p, pname) => (pname === cache.get('LINK_STATUS') ? true : 0)
            else if (prop === 'getAttribLocation' || prop === 'getUniformLocation') value = () => -1
            else if (prop === 'checkFramebufferStatus') value = () => gl.FRAMEBUFFER_COMPLETE
            else if (prop === 'getError') value = () => 0
            else if (prop === 'createProgram' || prop === 'createShader' || prop === 'createBuffer' || prop === 'createVertexArray' || prop === 'createFramebuffer') value = () => ({})
            else if (prop === 'canvas') value = null
            else if (prop === 'drawingBufferWidth' || prop === 'drawingBufferHeight') value = 128
            else if (typeof prop === 'string' && /^[A-Z][A-Z0-9_]*$/.test(prop)) value = nextConst++
            else value = (...args) => { calls.push([prop, ...args]) }
            cache.set(prop, value)
            return value
        }
    })
    void gl.LINK_STATUS

    const backend = new WebGL2Backend(gl, null)
    await backend.compileProgram('prog0', { source: 'void main() {}' })
    backend.textures.set('targetA', { handle: {}, width: 64, height: 64, format: 'rgba8' })
    backend.textures.set('targetB', { handle: {}, width: 64, height: 64, format: 'rgba8' })
    backend.fbos.set('targetA', {})
    backend.fbos.set('targetB', {})
    const state = { globalUniforms: {}, surfaces: {} }

    calls.length = 0
    backend.executePass({
        id: 'p_single', program: 'prog0', outputs: { color: 'targetA' },
        viewportResolved: { x: 8, y: 12, w: 24, h: 20 }
    }, state)
    assert.deepEqual(calls.filter(([name]) => name === 'viewport'), [['viewport', 8, 12, 24, 20]],
        'single-target texture pass must pass resolved viewport to gl.viewport')

    calls.length = 0
    backend.executePass({
        id: 'p_mrt', program: 'prog0', drawBuffers: 2, outputs: { out0: 'targetA', out1: 'targetB' },
        viewportResolved: { x: 4, y: 6, w: 16, h: 12 }
    }, state)
    assert.deepEqual(calls.filter(([name]) => name === 'viewport'), [['viewport', 4, 6, 16, 12]],
        'MRT texture pass must pass resolved viewport to gl.viewport')

    calls.length = 0
    backend.executePass({
        id: 'p_default', program: 'prog0', outputs: { color: 'targetA' }
    }, state)
    assert.deepEqual(calls.filter(([name]) => name === 'viewport'), [['viewport', 0, 0, 64, 64]],
        'texture pass without viewport must fall back to full target texture dimensions')
})

// ---------------------------------------------------------------------------

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
