import assert from 'node:assert/strict'
import { compileGraph, recompile } from '../src/runtime/compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { Backend } from '../src/runtime/backend.js'
import { Effect } from '../src/runtime/effect.js'
import {
    registerEffect, registerOp, registerStarterOps
} from '../src/index.js'

// GAP-116 regression: Pipeline.initAsyncEffects() started asyncInit with no
// params, so on an initial compile (globalUniforms still empty)
// asyncInit(context.params) received {} and the overlay ignored the
// program's DSL arguments until a later applyStepParameterValues()/
// setUniform() regen. initAsyncEffects must deliver each node's compiled
// pass.uniforms (with the effect's globals defaults as fallback) to
// _startAsyncInit on initial compile and hot recompile.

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
// Probe effect: config-authored asyncInit (the same shape a Portable
// definition takes through new Effect(definition)), recording the params
// every asyncInit context delivers.
// ---------------------------------------------------------------------------

const recorded = []

const probeDef = {
    name: 'Async Params Probe',
    namespace: 'synth',
    func: 'asyncParamsProbe',
    description: 'asyncInit params probe used by tests',
    tags: ['util'],
    globals: {
        density: {
            type: 'float', default: 0.5, min: 0, max: 1, uniform: 'density',
            ui: { label: 'density', control: 'slider' }
        },
        seed: {
            type: 'int', default: 1, min: 1, max: 100, uniform: 'seed',
            ui: { label: 'seed', control: 'slider' }
        },
        grain: {
            // A param whose uniform name differs from the param name: the
            // compiled value must arrive under the param name regardless.
            type: 'float', default: 0.25, min: 0, max: 1, uniform: 'probeGrain',
            ui: { label: 'grain', control: 'slider' }
        }
    },
    textures: {
        acc: { width: 32, height: 32, format: 'rgba16f' }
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
            inputs: {},
            outputs: { color: 'acc' }
        }
    ],
    asyncInit: (context) => {
        recorded.push(JSON.parse(JSON.stringify(context.params ?? null)))
        return Promise.resolve()
    }
}

const probe = new Effect(probeDef)
probe.shaders = probeDef.shaders
registerEffect(probeDef.func, probe)
registerEffect(`synth.${probeDef.func}`, probe)
registerOp(`synth.${probeDef.func}`, {
    name: probeDef.func,
    args: Object.entries(probeDef.globals).map(([key, spec]) => ({
        name: key,
        type: spec.type,
        default: spec.default
    }))
})
registerStarterOps([`synth.${probeDef.func}`])

// Starter probe without asyncInit: a class instance keeps the base-class
// no-op, so initAsyncEffects' real-asyncInit check skips it.
const plainDef = {
    ...probeDef,
    name: 'Async Params Plain',
    func: 'asyncParamsPlain',
    description: 'asyncInit-less probe used by tests'
}
delete plainDef.asyncInit
const plainProbe = new Effect(plainDef)
plainProbe.shaders = plainDef.shaders
registerEffect(plainDef.func, plainProbe)
registerEffect(`synth.${plainDef.func}`, plainProbe)
registerOp(`synth.${plainDef.func}`, {
    name: plainDef.func,
    args: []
})
registerStarterOps([`synth.${plainDef.func}`])

// Portable-package probe: a Portable definition is plain JSON whose
// asyncInit arrives as a config capability. registerPortableEffect()
// (shaders/src/renderer/canvas.js) wraps it exactly like this —
// new Effect({ ...definition, func, namespace: 'user' }), where the config
// asyncInit becomes _configAsyncInit (src/runtime/effect.js) — registers it
// under user.<func> with registerOp/registerStarterOps, and copies the
// package's shader sources onto the instance.
const portableRecorded = []
const portablePackage = {
    name: 'Async Portable Probe',
    func: 'asyncPortableProbe',
    description: 'Portable-package asyncInit probe used by tests',
    tags: ['util'],
    globals: {
        density: {
            type: 'float', default: 0.5, min: 0, max: 1, uniform: 'density',
            ui: { label: 'density', control: 'slider' }
        },
        seed: {
            type: 'int', default: 1, min: 1, max: 100, uniform: 'seed',
            ui: { label: 'seed', control: 'slider' }
        }
    },
    textures: {
        acc: { width: 32, height: 32, format: 'rgba16f' }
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
            inputs: {},
            outputs: { color: 'acc' }
        }
    ],
    asyncInit: (context) => {
        portableRecorded.push(JSON.parse(JSON.stringify(context.params ?? null)))
        return Promise.resolve()
    }
}
const portableInstance = new Effect({ ...portablePackage, namespace: 'user' })
portableInstance.shaders = portablePackage.shaders
portableInstance.starter = true
registerEffect(portablePackage.func, portableInstance)
registerEffect(`user.${portablePackage.func}`, portableInstance)
registerEffect(`user/${portablePackage.func}`, portableInstance)
registerOp(`user.${portablePackage.func}`, {
    name: portablePackage.func,
    args: Object.entries(portablePackage.globals).map(([key, spec]) => ({
        name: key,
        type: spec.type,
        default: spec.default
    }))
})
registerStarterOps([`user.${portablePackage.func}`])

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

    async compileProgram(id, spec) { return { handle: id, type: spec.type } }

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

function pipelineFor(dsl) {
    const graph = compileGraph(dsl)
    graph.renderSurface = null // recording backend has no present path
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend)
    return { pipeline, backend, graph }
}

async function drainAsyncInit(target = recorded) {
    for (let i = 0; i < 10 && target.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
}

await test('initial compile delivers non-default DSL arguments to asyncInit params', async () => {
    const dsl = `search synth\nasyncParamsProbe(density: 1, seed: 42, grain: 0.75).write(o0)\nrender(o0)`
    const { pipeline, graph } = pipelineFor(dsl)

    const pass = graph.passes.find((p) => p.effectKey === 'synth.asyncParamsProbe')
    assert.ok(pass, 'the probe pass must exist with compiled uniforms')
    assert.equal(pass.uniforms.seed, 42, 'the compiler must resolve seed: 42 into pass.uniforms')

    await pipeline.init(64, 64)
    await drainAsyncInit()
    assert.equal(recorded.length, 1, 'asyncInit must run once on initial compile')
    assert.equal(recorded[0].density, 1, 'density: 1 must reach asyncInit params')
    assert.equal(recorded[0].seed, 42, 'seed: 42 must reach asyncInit params')
    assert.equal(recorded[0].grain, 0.75,
        'a compiled value under a distinct uniform name must arrive under its param name')

    pipeline.dispose()
})

await test('hot recompile delivers the new node\'s compiled arguments to asyncInit params', async () => {
    recorded.length = 0
    const { pipeline } = pipelineFor(`search synth\nasyncParamsPlain().write(o0)\nrender(o0)`)
    await pipeline.init(64, 64)
    await drainAsyncInit()
    assert.equal(recorded.length, 0, 'a program without the async effect must not call asyncInit')

    const newGraph = recompile(pipeline,
        `search synth\nasyncParamsProbe(density: 1, seed: 42).write(o0)\nrender(o0)`)
    assert.ok(newGraph, 'recompile must accept the new program')
    await drainAsyncInit()
    assert.ok(recorded.length >= 1, 'initAsyncEffects must run from the hot recompile path')
    const last = recorded[recorded.length - 1]
    assert.equal(last.density, 1, 'density: 1 must reach asyncInit params after hot recompile')
    assert.equal(last.seed, 42, 'seed: 42 must reach asyncInit params after hot recompile')

    pipeline.dispose()
})

await test('globals defaults fill params the program does not set, and node values win over globals', async () => {
    recorded.length = 0
    const dsl = `search synth\nasyncParamsProbe(seed: 42).write(o0)\nrender(o0)`
    const { pipeline } = pipelineFor(dsl)

    // A host global must not clobber the node's compiled argument.
    pipeline.globalUniforms.seed = 7
    // Globals the effect does not declare must stay visible in params.
    pipeline.globalUniforms.zoom = 2

    await pipeline.init(64, 64)
    await drainAsyncInit()
    assert.equal(recorded.length, 1, 'asyncInit must run once')
    assert.equal(recorded[0].seed, 42, 'the node\'s compiled seed must win over the host global')
    assert.equal(recorded[0].density, 0.5,
        'a param the program does not set must fall back to its compiled globals default')
    assert.equal(recorded[0].grain, 0.25,
        'a param the program does not set must fall back to its compiled globals default')
    assert.equal(recorded[0].zoom, 2,
        'host globals outside the effect\'s globals must stay visible in params')

    pipeline.dispose()
})

await test('a Portable-package effect delivers bound DSL arguments to asyncInit params on initial compile', async () => {
    portableRecorded.length = 0
    const dsl = `search user\nasyncPortableProbe(density: 1, seed: 42).write(o0)\nrender(o0)`
    const { pipeline, graph } = pipelineFor(dsl)

    const pass = graph.passes.find((p) => p.effectKey === 'user.asyncPortableProbe')
    assert.ok(pass, 'the Portable probe pass must exist with compiled uniforms')
    assert.equal(pass.uniforms.seed, 42, 'the compiler must resolve seed: 42 into pass.uniforms')

    await pipeline.init(64, 64)
    await drainAsyncInit(portableRecorded)
    assert.equal(portableRecorded.length, 1, 'the Portable asyncInit must run once on initial compile')
    assert.equal(portableRecorded[0].density, 1, 'bound density: 1 must reach the Portable asyncInit params')
    assert.equal(portableRecorded[0].seed, 42, 'bound seed: 42 must reach the Portable asyncInit params')

    pipeline.dispose()
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
