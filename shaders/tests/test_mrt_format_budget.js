/**
 * Regression test for MRT color-attachment byte budgets on mobile GPUs.
 *
 * iOS WebKit enforces Metal's 32-bytes-per-sample color attachment budget on
 * WebGL2 framebuffers (measured on iOS 26.5): any MRT whose attachment formats
 * sum past the budget is FRAMEBUFFER_UNSUPPORTED (36061). render/pointsEmit's
 * init pass writes xyz (rgba32f, 16B) + vel (rgba32f, 16B) + rgba (rgba8, 4B)
 * = 36B, so on iPhone the pass fails every frame with WebGL Error 1286 and
 * the particle layer never updates (surfaced by shade's default program).
 *
 * When the backend reports capabilities.maxColorBytesPerSample, the pipeline
 * must demote trailing rgba32f attachments of over-budget MRT groups to
 * rgba16f until the group fits — keeping the first (highest-precision-need)
 * attachments intact. Backends without the capability, and budgets the group
 * already fits, are left untouched.
 *
 * Run:  node shaders/tests/test_mrt_format_budget.js
 */

import {
    registerEffect, registerOp, registerStarterOps,
    mergeIntoEnums, stdEnums
} from '../src/index.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'

mergeIntoEnums(stdEnums)

let passed = 0
let failed = 0

async function test(name, fn) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (err) {
        console.error(`FAIL: ${name}`)
        console.error(err)
        failed++
    }
}

async function loadEffect(file, namespace, name) {
    const mod = await import(file)
    const def = mod.default
    const instance = (typeof def === 'function') ? new def() : def
    registerEffect(instance.func, instance)
    registerEffect(`${namespace}.${instance.func}`, instance)
    registerEffect(`${namespace}/${name}`, instance)
    registerEffect(`${namespace}.${name}`, instance)

    const args = Object.entries(instance.globals || {}).map(([key, spec]) => {
        let enumPath = spec.enum || spec.enumPath
        if (spec.choices && !enumPath) enumPath = `${namespace}.${instance.func}.${key}`
        return {
            name: key,
            type: spec.type === 'vec4' ? 'color' : spec.type,
            default: spec.default,
            enum: enumPath,
            enumPath,
            min: spec.min,
            max: spec.max,
            uniform: spec.uniform,
            choices: spec.choices
        }
    })
    registerOp(`${namespace}.${instance.func}`, { name: instance.func, args })

    const isStarter = !((instance.passes || []).some(p =>
        p.inputs && Object.values(p.inputs).some(v =>
            ['inputTex', 'inputTex3d', 'src', 'o0', 'o1'].includes(v))))
    if (isStarter) registerStarterOps([`${namespace}.${instance.func}`])
    if (instance.enums) mergeIntoEnums(instance.enums)
    if (instance.globals) {
        const choicesEnum = {}
        for (const [key, spec] of Object.entries(instance.globals)) {
            if (spec.choices) {
                const inner = {}
                for (const [n, v] of Object.entries(spec.choices)) {
                    if (n.endsWith(':')) continue
                    inner[n] = { type: 'Number', value: v }
                }
                choicesEnum[key] = inner
            }
        }
        if (Object.keys(choicesEnum).length) {
            const top = { [namespace]: { [instance.func]: choicesEnum } }
            mergeIntoEnums(top)
        }
    }
}

await loadEffect(new URL('../effects/synth/noise/definition.js', import.meta.url).pathname, 'synth', 'noise')
await loadEffect(new URL('../effects/render/pointsEmit/definition.js', import.meta.url).pathname, 'render', 'pointsEmit')
await loadEffect(new URL('../effects/points/flow/definition.js', import.meta.url).pathname, 'points', 'flow')

class StubBackend {
    constructor(capabilities) {
        this.textures = new Map()
        if (capabilities) this.capabilities = capabilities
    }
    createTexture(id, spec) { this.textures.set(id, { width: spec.width, height: spec.height, format: spec.format }) }
    createTexture3D(id, spec) { this.textures.set(id, { width: spec.width, height: spec.height, depth: spec.depth, format: spec.format, is3D: true }) }
    destroyTexture(id) { this.textures.delete(id) }
}

const DSL = `search synth, render
noise().pointsEmit().write(o0)
render(o0)`

function buildPipeline(capabilities) {
    const graph = compileGraph(DSL)
    const pipeline = new Pipeline(graph, new StubBackend(capabilities))
    pipeline.width = 512
    pipeline.height = 512
    pipeline.createSurfaces()
    pipeline.recreateTextures(pipeline.collectDefaultUniforms())
    return { graph, pipeline }
}

function specFormat(graph, keyPrefix) {
    for (const [key, spec] of graph.textures.entries()) {
        if (key.startsWith(keyPrefix)) return { key, format: spec.format }
    }
    return null
}

function createdFormat(pipeline, keyPrefix) {
    for (const [key, tex] of pipeline.backend.textures.entries()) {
        if (key.startsWith(keyPrefix)) return { key, format: tex.format }
    }
    return null
}

function buildTexturePipeline(texId, spec) {
    const graph = {
        passes: [],
        textures: new Map([[texId, spec]])
    }
    const pipeline = new Pipeline(graph, new StubBackend())
    pipeline.width = 512
    pipeline.height = 512
    pipeline.recreateTextures()
    return { graph, pipeline }
}

// ---------------------------------------------------------------------------

await test('32-byte budget demotes pointsEmit vel to rgba16f, keeps xyz at rgba32f', () => {
    const { graph, pipeline } = buildPipeline({ maxColorBytesPerSample: 32 })
    const xyz = specFormat(graph, 'global_xyz')
    const vel = specFormat(graph, 'global_vel')
    const rgba = specFormat(graph, 'global_rgba')
    if (!xyz || !vel || !rgba) throw new Error(`state texture specs not found: ${JSON.stringify([xyz, vel, rgba])}`)
    if (xyz.format !== 'rgba32f') throw new Error(`${xyz.key}: expected rgba32f (positions keep precision), got ${xyz.format}`)
    if (vel.format !== 'rgba16f') throw new Error(`${vel.key}: expected rgba16f demotion, got ${vel.format}`)
    if (rgba.format !== 'rgba8') throw new Error(`${rgba.key}: expected rgba8 untouched, got ${rgba.format}`)

    const velTex = createdFormat(pipeline, 'global_vel')
    if (!velTex || velTex.format !== 'rgba16f') {
        throw new Error(`created vel texture: expected rgba16f, got ${JSON.stringify(velTex)}`)
    }
})

await test('64-byte budget leaves pointsEmit formats untouched (desktop)', () => {
    const { graph } = buildPipeline({ maxColorBytesPerSample: 64 })
    const xyz = specFormat(graph, 'global_xyz')
    const vel = specFormat(graph, 'global_vel')
    if (xyz.format !== 'rgba32f' || vel.format !== 'rgba32f') {
        throw new Error(`expected rgba32f/rgba32f untouched, got ${xyz.format}/${vel.format}`)
    }
})

await test('backend without the capability is left untouched (headless stubs)', () => {
    const { graph } = buildPipeline(undefined)
    const vel = specFormat(graph, 'global_vel')
    if (vel.format !== 'rgba32f') throw new Error(`expected rgba32f untouched, got ${vel.format}`)
})

await test('the byte table scores single-channel float formats at 4 bytes', () => {
    // The scene G-buffer's depth target is r32f; scoring it as an 8-byte
    // default overstated the pass by 4 bytes per sample.
    const { pipeline } = buildPipeline(undefined)
    if (pipeline.mrtFormatBytes('r32f') !== 4) throw new Error(`r32f scored ${pipeline.mrtFormatBytes('r32f')}, expected 4`)
    if (pipeline.mrtFormatBytes('r32float') !== 4) throw new Error(`r32float scored ${pipeline.mrtFormatBytes('r32float')}, expected 4`)
    if (pipeline.mrtFormatBytes('rgba16f') !== 8) throw new Error('rgba16f must still score 8')
    if (pipeline.mrtFormatBytes('rgba32f') !== 16) throw new Error('rgba32f must still score 16')
})

await test('same-size global surface is recreated when MRT budgeting changes its format', () => {
    const { graph, pipeline } = buildPipeline({ maxColorBytesPerSample: 64 })
    const initialVel = specFormat(graph, 'global_vel')
    const surfaceName = pipeline.parseGlobalName(initialVel.key)
    const surface = pipeline.surfaces.get(surfaceName)
    const beforeRead = pipeline.backend.textures.get(surface.read)
    const beforeWrite = pipeline.backend.textures.get(surface.write)
    if (beforeRead.format !== 'rgba32f' || beforeWrite.format !== 'rgba32f') {
        throw new Error(`initial vel textures: expected rgba32f/rgba32f, got ${beforeRead.format}/${beforeWrite.format}`)
    }

    pipeline.backend.capabilities.maxColorBytesPerSample = 32
    pipeline.createSurfaces()

    const vel = specFormat(graph, 'global_vel')
    const afterRead = pipeline.backend.textures.get(surface.read)
    const afterWrite = pipeline.backend.textures.get(surface.write)
    if (!vel || vel.format !== 'rgba16f') {
        throw new Error(`budgeted vel spec: expected rgba16f, got ${JSON.stringify(vel)}`)
    }
    if (afterRead.format !== 'rgba16f' || afterWrite.format !== 'rgba16f') {
        throw new Error(`budgeted vel textures: expected rgba16f/rgba16f, got ${afterRead.format}/${afterWrite.format}`)
    }
    if (afterRead === beforeRead || afterWrite === beforeWrite) {
        throw new Error('same-size global vel textures were reused after their format changed')
    }

    pipeline.createSurfaces()
    if (pipeline.backend.textures.get(surface.read) !== afterRead ||
        pipeline.backend.textures.get(surface.write) !== afterWrite) {
        throw new Error('matching global vel textures were recreated unnecessarily')
    }
})

await test('global texture recreation rejects a stale write-side format', () => {
    const { graph, pipeline } = buildPipeline({ maxColorBytesPerSample: 32 })
    const vel = specFormat(graph, 'global_vel')
    const surfaceName = pipeline.parseGlobalName(vel.key)
    const surface = pipeline.surfaces.get(surfaceName)
    const beforeRead = pipeline.backend.textures.get(surface.read)
    const beforeWrite = pipeline.backend.textures.get(surface.write)

    beforeWrite.format = 'rgba32f'
    pipeline.recreateTextures(pipeline.collectDefaultUniforms())

    const afterRead = pipeline.backend.textures.get(surface.read)
    const afterWrite = pipeline.backend.textures.get(surface.write)
    if (afterRead.format !== 'rgba16f' || afterWrite.format !== 'rgba16f') {
        throw new Error(`recreated vel textures: expected rgba16f/rgba16f, got ${afterRead.format}/${afterWrite.format}`)
    }
    if (afterRead === beforeRead || afterWrite === beforeWrite) {
        throw new Error('global vel pair was reused with a stale write-side format')
    }
})

await test('same-size regular 2D texture is recreated when its format changes', () => {
    const spec = { width: 'screen', height: 'screen', format: 'rgba32f' }
    const { pipeline } = buildTexturePipeline('node_0_state', spec)
    const before = pipeline.backend.textures.get('node_0_state')

    spec.format = 'rgba16f'
    pipeline.recreateTextures()

    const after = pipeline.backend.textures.get('node_0_state')
    if (after.format !== 'rgba16f') {
        throw new Error(`regular 2D texture: expected rgba16f, got ${after.format}`)
    }
    if (after === before) {
        throw new Error('same-size regular 2D texture was reused after its format changed')
    }

    pipeline.recreateTextures()
    if (pipeline.backend.textures.get('node_0_state') !== after) {
        throw new Error('matching regular 2D texture was recreated unnecessarily')
    }
})

await test('same-size regular 3D texture is recreated when its format changes', () => {
    const spec = { width: 16, height: 16, depth: 16, format: 'rgba32f', is3D: true }
    const { pipeline } = buildTexturePipeline('node_0_volume', spec)
    const before = pipeline.backend.textures.get('node_0_volume')

    spec.format = 'rgba16f'
    pipeline.recreateTextures()

    const after = pipeline.backend.textures.get('node_0_volume')
    if (after.format !== 'rgba16f') {
        throw new Error(`regular 3D texture: expected rgba16f, got ${after.format}`)
    }
    if (after === before) {
        throw new Error('same-size regular 3D texture was reused after its format changed')
    }

    pipeline.recreateTextures()
    if (pipeline.backend.textures.get('node_0_volume') !== after) {
        throw new Error('matching regular 3D texture was recreated unnecessarily')
    }
})

await test('a behavior keeps agent positions at rgba32f with its base color memory under a 32-byte budget', () => {
    const graph = compileGraph(`search synth, render, points
noise().pointsEmit(stateSize: x64).flow().write(o0)
render(o0)`)
    const pipeline = new Pipeline(graph, new StubBackend({ maxColorBytesPerSample: 32 }))
    pipeline.width = 512
    pipeline.height = 512
    pipeline.createSurfaces()
    pipeline.recreateTextures(pipeline.collectDefaultUniforms())
    const agent = graph.passes.find(pass => pass.effectFunc === 'flow' && pass.outputs?.outBaseColor)
    if (!agent) throw new Error('flow agent pass with outBaseColor not found')
    const formats = Object.fromEntries(Object.entries(agent.outputs).map(([name, id]) => [name, graph.textures.get(id)?.format]))
    const expected = { outXYZ: 'rgba32f', outVel: 'rgba16f', outRGBA: 'rgba8', outBaseColor: 'rgba8' }
    if (JSON.stringify(formats) !== JSON.stringify(expected)) {
        throw new Error(`flow agent formats: expected ${JSON.stringify(expected)}, got ${JSON.stringify(formats)}`)
    }
    // The memory follows pointsEmit's stateSize, never flow's own default.
    const xyz = createdFormat(pipeline, 'global_xyz')
    const base = createdFormat(pipeline, 'global_flow_base_color')
    const xyzTex = pipeline.backend.textures.get(xyz.key)
    const baseTex = pipeline.backend.textures.get(base.key)
    if (xyzTex.width !== 64 || baseTex.width !== 64 || baseTex.height !== 64) {
        throw new Error(`expected 64x64 state and memory, got xyz ${xyzTex.width}x${xyzTex.height}, memory ${baseTex.width}x${baseTex.height}`)
    }
    if (agent.scopedParams?.stateSize) {
        throw new Error(`flow must not write its own stateSize into the pipeline scope: ${JSON.stringify(agent.scopedParams)}`)
    }
})

await test('a behavior sizes its base color memory like pointsEmit when stateSize is a function', () => {
    // A function-valued stateSize evaluates once at allocation; that single
    // value sizes both pointsEmit's state textures and any behavior memory
    // sharing the agent pass, as well as the stateSize uniform on each pass.
    const graph = compileGraph(`search synth, render, points
noise().pointsEmit(stateSize: () => 128).flow().write(o0)
render(o0)`)
    const pipeline = new Pipeline(graph, new StubBackend())
    pipeline.width = 512
    pipeline.height = 512
    pipeline.createSurfaces()
    pipeline.recreateTextures(pipeline.collectDefaultUniforms())
    const xyzTex = pipeline.backend.textures.get(createdFormat(pipeline, 'global_xyz').key)
    const baseTex = pipeline.backend.textures.get(createdFormat(pipeline, 'global_flow_base_color').key)
    if (xyzTex.width !== 128 || xyzTex.height !== 128 || baseTex.width !== 128 || baseTex.height !== 128) {
        throw new Error(`expected 128x128 state and memory, got xyz ${xyzTex.width}x${xyzTex.height}, memory ${baseTex.width}x${baseTex.height}`)
    }
    const emitPass = graph.passes.find(p => p.effectFunc === 'pointsEmit')
    const flowPass = graph.passes.find(p => p.effectFunc === 'flow')
    if (pipeline.resolvePassUniforms(emitPass, 0).uniforms.stateSize !== 128) {
        throw new Error(`pointsEmit resolved stateSize: expected 128, got ${pipeline.resolvePassUniforms(emitPass, 0).uniforms.stateSize}`)
    }
    if (pipeline.resolvePassUniforms(flowPass, 0).uniforms.stateSize !== 128) {
        throw new Error(`flow resolved stateSize: expected 128, got ${pipeline.resolvePassUniforms(flowPass, 0).uniforms.stateSize}`)
    }
})

// ---------------------------------------------------------------------------

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
