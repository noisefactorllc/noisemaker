/**
 * A scene program's frame is split around its scene render: the chains before
 * the scene render, the scene renders, then the rest of the frame
 * (Pipeline.renderBeforeScene() and renderAfterScene()). These checks run a
 * real Pipeline, on a backend that records each pass, and a CanvasRenderer
 * over it:
 * - a split frame ends with the bindings and presentation of a whole frame;
 * - a frame that renders whole, or a second split, while a split waits for
 *   its scene ends that split, and the waiting frame then renders whole, so
 *   every frame presents once;
 * - a pass that throws, a lost context and a replaced pipeline leave no frame
 *   open, no split and no changed binding.
 *
 * Run: node shaders/tests/test_scene_split.mjs
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile } from '../src/lang/index.js'
import { analyzeSceneDependencies } from '../src/lang/validator.js'
import { expandScenePlans } from '../src/runtime/expander.js'
import { compileGraph, swapGraph } from '../src/runtime/compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { Backend } from '../src/runtime/backend.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { SCENE_COLOR_TEXTURE } from '../src/rendering/scene-compiler.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { MAX_INSTANCED_BATCH_KEYS, MAX_INSTANCES_PER_DRAW, MAX_INSTANCES_PER_SCENE } from '../src/rendering/mesh-instancing.js'

class RecordingBackend extends Backend {
    constructor() {
        super(null)
        this.log = []
        this.open = 0
        this.ends = 0
        this.aborts = 0
        this.failPass = null
    }
    async init() {}
    createTexture(id, spec) {
        this.textures.set(id, { id, width: spec.width, height: spec.height, format: spec.format })
        return this.textures.get(id)
    }
    destroyTexture(id) { this.textures.delete(id) }
    async buildProgram() { return {} }
    async compileProgram() {}
    uploadMeshData(meshId) {
        for (const suffix of ['positions', 'normals', 'uvs']) {
            const id = `global_${meshId}_${suffix}`
            this.textures.set(id, { id })
        }
        return { success: true }
    }
    executePass(pass, state) {
        if (pass.id === this.failPass) throw new Error(`pass ${pass.id} failed`)
        const inputs = {}
        for (const [key, id] of Object.entries(pass.inputs || {})) {
            const name = typeof id === 'string' && id.startsWith('global_') ? id.slice('global_'.length) : null
            inputs[key] = name ? state.surfaces[name]?.id : id
        }
        this.log.push({ kind: 'pass', id: pass.id, time: state.globalUniforms.time, inputs })
    }
    beginFrame() { this.open++; this.log.push({ kind: 'begin' }) }
    endFrame() { this.open--; this.ends++; this.log.push({ kind: 'end' }) }
    abortFrame() { this.open--; this.aborts++; this.log.push({ kind: 'abort' }) }
    resize() {}
    clearTexture() {}
    async readPixels() { return { width: 1, height: 1, data: new Uint8Array(4) } }
    getName() { return 'Recording' }
    static isAvailable() { return true }
}

const screen = { width: 'screen', height: 'screen', format: 'rgba16f' }

// An earlier chain writes o2, the scene's chain composites the scene image
// into o0, and a later chain reads o2 into o3.
const sceneGraph = () => ({
    passes: [
        { id: 'pre_o2', program: 'p', inputs: {}, outputs: { c: 'global_o2' } },
        { id: 'scene_blit', program: 'p', inputs: { s: SCENE_COLOR_TEXTURE }, outputs: { c: 'global_o0' } },
        { id: 'post_o3', program: 'p', inputs: { s: 'global_o2' }, outputs: { c: 'global_o3' } },
    ],
    textures: new Map(),
    programs: { p: { fragment: 'void main() {}' } },
    renderSurface: 'o0',
})

async function pipelineFor(graph = sceneGraph()) {
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend)
    pipeline.setLoopDuration(10)
    await pipeline.init(16, 16)
    backend.textures.set(SCENE_COLOR_TEXTURE, { id: SCENE_COLOR_TEXTURE, ...screen })
    return { pipeline, backend }
}

const bindings = pipeline => Object.fromEntries(['o0', 'o2', 'o3'].map(name => {
    const surface = pipeline.surfaces.get(name)
    return [name, `${surface.read}/${surface.write}`]
}))
const passes = (backend, id) => backend.log.filter(entry => entry.kind === 'pass' && entry.id === id)

const tests = []
const test = (name, fn) => tests.push({ name, fn })

test('a split frame reads this frame of an earlier write and ends as a whole frame does', async () => {
    const whole = await pipelineFor()
    whole.pipeline.render(0.1)
    const split = await pipelineFor()
    const before = bindings(split.pipeline)
    const token = split.pipeline.renderBeforeScene(0.1)
    assert.ok(token, 'a split began')
    const o2 = split.pipeline.surfaces.get('o2')
    assert.equal(passes(split.backend, 'pre_o2').length, 1)
    assert.equal(o2.read, split.pipeline.frameReadTextures.get('o2'), 'the scene reads the write of the chain before it')
    assert.notEqual(`${o2.read}/${o2.write}`, before.o2)
    assert.equal(split.backend.open, 0, 'the backend frame is closed while the scene renders')
    assert.equal(split.pipeline.renderAfterScene(token), true)
    assert.deepEqual(bindings(split.pipeline), bindings(whole.pipeline), 'the split frame ends with a whole frame\'s bindings')
    assert.equal(split.pipeline.frameIndex, 1)
    assert.deepEqual(passes(split.backend, 'post_o3').map(p => p.inputs), passes(whole.backend, 'post_o3').map(p => p.inputs))
    assert.equal(split.backend.open, 0)
})

test('a whole render while a split waits ends the split, and the split then does not finish', async () => {
    const { pipeline, backend } = await pipelineFor()
    const start = bindings(pipeline)
    const first = pipeline.renderBeforeScene(0.1)
    pipeline.render(0.2)
    assert.equal(pipeline._sceneSplit, null, 'the whole render ended the split')
    assert.equal(pipeline.frameIndex, 1)
    assert.equal(pipeline.renderAfterScene(first), false, 'an ended split does not finish')
    assert.equal(pipeline.frameIndex, 1, 'nothing rendered over the whole frame')
    // The whole frame started from the frame-start bindings.
    const reference = await pipelineFor()
    assert.deepEqual(bindings(reference.pipeline), start)
    reference.pipeline.render(0.2)
    assert.deepEqual(bindings(pipeline), bindings(reference.pipeline))
    assert.equal(passes(backend, 'post_o3').length, 1)
    assert.equal(passes(backend, 'post_o3')[0].time, 0.2)
    assert.equal(backend.open, 0)
})

test('a second split ends the first, and only the second finishes', async () => {
    const { pipeline, backend } = await pipelineFor()
    const first = pipeline.renderBeforeScene(0.1)
    const second = pipeline.renderBeforeScene(0.5)
    assert.notEqual(first, second)
    assert.equal(pipeline.renderAfterScene(first), false)
    assert.equal(pipeline.renderAfterScene(second), true)
    assert.equal(pipeline.frameIndex, 1)
    assert.deepEqual(passes(backend, 'post_o3').map(p => p.time), [0.5])
    const reference = await pipelineFor()
    reference.pipeline.render(0.5)
    assert.deepEqual(bindings(pipeline), bindings(reference.pipeline))
    assert.equal(backend.open, 0)
})

test('a pass that throws before the scene leaves no frame open, no split and no changed binding', async () => {
    const { pipeline, backend } = await pipelineFor()
    const start = bindings(pipeline)
    backend.failPass = 'pre_o2'
    const quiet = console.error
    console.error = () => {}
    try {
        assert.throws(() => pipeline.renderBeforeScene(0.1), /pre_o2 failed/)
    } finally {
        console.error = quiet
    }
    assert.equal(backend.open, 0, 'the backend frame is closed')
    assert.equal(backend.aborts, 1, 'a throwing pre-scene pass aborts the backend frame')
    assert.equal(backend.ends, 0, 'a throwing pre-scene pass does not call endFrame')
    assert.equal(pipeline._sceneSplit, null)
    assert.deepEqual(bindings(pipeline), start)
})

test('a pass that throws after the scene closes the frame', async () => {
    const { pipeline, backend } = await pipelineFor()
    const start = bindings(pipeline)
    const token = pipeline.renderBeforeScene(0.1)
    const endsBefore = backend.ends
    backend.failPass = 'post_o3'
    const quiet = console.error
    console.error = () => {}
    try {
        assert.throws(() => pipeline.renderAfterScene(token), /post_o3 failed/)
    } finally {
        console.error = quiet
    }
    assert.equal(backend.open, 0)
    assert.equal(backend.aborts, 1, 'a throwing post-scene pass aborts the backend frame')
    assert.equal(backend.ends, endsBefore, 'a throwing post-scene pass does not call endFrame')
    assert.equal(pipeline._sceneSplit, null)
    assert.deepEqual(bindings(pipeline), start, 'the unfinished frame keeps the frame-start bindings')
})

test('a surface that a recompile replaced keeps its new bindings when a split ends', async () => {
    const { pipeline } = await pipelineFor()
    const token = pipeline.renderBeforeScene(0.1)
    const replaced = { read: 'new_read', write: 'new_write' }
    pipeline.surfaces.set('o2', replaced)
    pipeline.cancelSceneSplit(token)
    assert.deepEqual(replaced, { read: 'new_read', write: 'new_write' })
})

await registerCatalogEffect(fileURLToPath(new URL('../../', import.meta.url)), 'filter/invert')
const sceneSource = `search synth, filter
scene(mesh("plane").material(surface(o2, tint: [0, time, 1]))).write(o0)
read(o1).invert().write(o2)
scene(mesh("box", pos: [time, 0, 0])).write(o1)
render(o0)`
const fragment = readFileSync(new URL('../effects/filter/invert/glsl/inv.glsl', import.meta.url), 'utf8')
function invertOverrides(compiled) {
    const invert = compiled.plans.flatMap(plan => plan.chain).find(step => step.op === 'filter.invert')
    return { [invert.temp]: { inv: { fragment } } }
}

test('a reversed scene → filter → scene program publishes the filtered write before drawing again', async () => {
    const compiled = compile(sceneSource)
    const shaderOverrides = invertOverrides(compiled)
    const { order, diagnostics } = analyzeSceneDependencies(compiled.plans)
    assert.deepEqual(diagnostics, [])
    const graph = expandScenePlans(compiled, order, { shaderOverrides })
    assert.deepEqual(graph.errors, [])
    const { pipeline, backend } = await pipelineFor({ ...graph, textures: new Map(Object.entries(graph.textureSpecs)) })
    const initial = pipeline.surfaces.get('o2').read
    const presentations = []
    pipeline.sinkManager.submit = (id, timestamp) => presentations.push([id, timestamp])
    const image = backend.textures.get(SCENE_COLOR_TEXTURE)
    const draws = []
    const presented = await pipeline.renderSceneSequence(0.2, graph.sceneDraws, async draw => {
        assert.equal(backend.open, 0)
        assert.equal(backend.textures.get(SCENE_COLOR_TEXTURE), image)
        assert.equal(draw.step, compiled.plans[draw.planIndex].chain[0])
        draws.push(draw.planIndex)
        const ran = backend.log.filter(entry => entry.kind === 'pass')
        assert.deepEqual(ran.map(p => p.id), graph.passes.slice(0, draw.passIndex).map(p => p.id))
        if (draw.planIndex === 0) {
            assert.equal(ran[0].inputs.src, SCENE_COLOR_TEXTURE)
            assert.equal(ran[1].inputs.inputTex, pipeline.surfaces.get('o1').read)
            assert.notEqual(pipeline.surfaces.get('o2').read, initial)
            assert.equal(pipeline.surfaces.get('o2').read, pipeline.frameReadTextures.get('o2'))
        }
        assert.equal(pipeline.frameIndex, 0)
        assert.deepEqual(presentations, [])
    }, 123)
    assert.equal(presented, true)
    assert.deepEqual(draws, [2, 0])
    assert.deepEqual(presentations, [[pipeline.frameReadTextures.get('o0'), 123]])
    assert.equal(pipeline.frameIndex, 1)
    assert.equal(pipeline.lastPassCount, graph.passes.length)
    assert.equal(backend.open, 0)
    assert.equal(pipeline._sceneSplit, null)
})

async function preparedCanvas(source = sceneSource, setup) {
    const shaderOverrides = invertOverrides(compile(source))
    const graph = compileGraph(source, { shaderOverrides })
    setup?.(graph)
    const { pipeline, backend } = await pipelineFor(graph)
    const renderer = new CanvasRenderer({ width: 16, height: 16 })
    renderer._pipeline = pipeline
    pipeline.viewContext = renderer._view
    const prepared = await renderer._prepareSceneState(graph)
    return { graph, pipeline, backend, renderer, prepared }
}

test('Canvas draws the staged trees through the filter with one clock tick and one presentation', async () => {
    const { graph, pipeline, backend, renderer, prepared } = await preparedCanvas()
    const [box, plane] = prepared.draws
    const presented = []
    pipeline.sinkManager.submit = (id, stamp) => presented.push([id, stamp])
    const seen = []
    renderer._sceneRenderer = {
        viewContext: renderer._view,
        async render(tree, clock, target) {
            assert.equal(tree, prepared.draws[seen.length].tree)
            assert.equal(clock, prepared.clock)
            assert.equal(clock.frame, 1)
            assert.equal(target, SCENE_COLOR_TEXTURE)
            assert.equal(backend.open, 0)
            assert.equal(tree.signalPhase, 0.25)
            seen.push(tree)
            if (tree === box.tree) {
                assert.equal(tree.getMeshNodes()[0].position[0], 0.25)
            } else {
                assert.deepEqual(tree.materials.mat_0.baseColor, [0, 0.25, 1])
                assert.equal(tree.materials.mat_0.albedoSurface, 'o2')
                assert.equal(pipeline.surfaces.get('o2').read, pipeline.frameReadTextures.get('o2'))
                assert.equal(passes(backend, graph.passes[1].id).length, 1)
            }
        }
    }
    assert.equal(await renderer._renderPreparedScenes(prepared, 250, 0.25, 42), true)
    assert.deepEqual(seen, [box.tree, plane.tree])
    assert.deepEqual(presented, [[pipeline.frameReadTextures.get('o0'), 42]])
    assert.equal(pipeline.frameIndex, 1)
    assert.equal(renderer._sceneRenderPending, null)
})

async function preparedSceneRenderer(source, setup) {
    const canvas = await preparedCanvas(source, setup)
    const { renderer, pipeline, backend } = canvas
    const scenes = new SceneRenderer(backend, pipeline)
    renderer._sceneRenderer = scenes
    scenes.viewContext = renderer._view
    await scenes.initialize(16, 16)
    return canvas
}

function recordingCanvas() {
    const renderer = new CanvasRenderer({ width: 16, height: 16 })
    const backend = new RecordingBackend()
    const livePrograms = new Set()
    backend.buildProgram = async id => {
        const handle = { id }
        livePrograms.add(handle)
        return handle
    }
    backend.releaseProgram = handle => livePrograms.delete(handle)
    backend.destroy = () => {
        for (const handle of backend.programs.values()) backend.releaseProgram(handle)
        backend.programs.clear()
    }
    backend.uploadDataTexture = (id, data, width, height) => {
        backend.createTexture(id, { width, height, format: 'rgba32f' })
    }
    renderer._createRuntime = async (_, { graph, viewContext }) => {
        const pipeline = new Pipeline(graph, backend)
        pipeline.viewContext = viewContext
        await pipeline.init(16, 16)
        pipeline.sinkManager.submit = () => {}
        return pipeline
    }
    return { renderer, backend, livePrograms }
}

test('rejected ordered edits preserve the last presented frame, its history and live resources', async () => {
    const { renderer, backend, livePrograms } = recordingCanvas()
    const source = (first, last) => `search synth\nscene(${first}).write(o1)\nscene(${last}).write(o0)\nrender(o0)`
    const box = 'mesh("box")'
    const prior = 'mesh("plane").material(surface(previous(o1)))'
    const active = source(box, prior)
    const pipeline = await renderer.compile(active)
    await renderer.render(0.25)
    const sequence = renderer._sceneSequence
    const history = pipeline.getOutput('o1')
    const textures = new Map(backend.textures)
    const programs = new Map(backend.programs)
    const full = 'gi(mode: "full"), ' + box
    const meshes = Array.from({ length: MAX_INSTANCED_BATCH_KEYS + 1 }, (_, i) => `mesh("box", size: [${i + 1}, 1, 1])`)
    for (const [edit, error] of [
        [source('environment(o0)', 'environment(o1)'), e => e.diagnostics?.some(d => d.code === 'S005')],
        [source(box, 'environment(previous(o7))'), /writer for previous\(o7\)/],
        [source(full, 'gi(mode: "world"), ' + box), /mix gi\(\) modes/],
        [source(full, 'light(shadow: true), ' + full), /mix gi\(\) shadow layouts/],
        [source(`replicate(copies: ${MAX_INSTANCES_PER_SCENE + 1}, ${box})`, prior), /replicate\(\) copies/],
        [source(`replicate(copies: 1, ${meshes.join(', ')})`, prior), /batch key count/]
    ]) {
        await assert.rejects(renderer.compile(edit), error)
        assert.equal(renderer.pipeline, pipeline)
        assert.equal(renderer._sceneSequence, sequence)
        assert.equal(pipeline.graph, sequence.graph)
        assert.equal(renderer._acceptedDsl, active)
        assert.equal(pipeline.getOutput('o1'), history)
        assert.equal(pipeline.frameIndex, 1)
        assert.equal(backend.open, 0)
        assert.equal(livePrograms.size, programs.size)
        for (const [before, after] of [[textures, backend.textures], [programs, backend.programs]]) {
            assert.equal(after.size, before.size)
            for (const [id, handle] of before) assert.equal(after.get(id), handle, id)
        }
    }
    await renderer.render(0.5)
    assert.equal(pipeline.frameIndex, 2)
    assert.notEqual(pipeline.getOutput('o1'), history)
    await renderer.dispose()
    assert.equal(backend.textures.size, 0)
    assert.equal(backend.programs.size, 0)
    assert.equal(backend.uniformBuffers.size, 0)
    assert.equal(livePrograms.size, 0)
})

test('each ordered scene starts its own instance range after a batch split and resize', async () => {
    const { renderer, backend, livePrograms } = recordingCanvas()
    const limit = MAX_INSTANCES_PER_DRAW
    const scene = (n, output) => `scene(replicate(copies: ${n}, mesh("box"))).write(${output})`
    const slices = []
    const record = backend.executePass.bind(backend)
    backend.executePass = (pass, state) => {
        if (pass.id === 'scene_gbuf_pass') {
            slices.push([pass.uniforms.u_instanceOffset, pass.instanceCount, pass.clear])
        }
        record(pass, state)
    }
    let baseline
    for (const count of [limit + 1, limit, limit - 1]) {
        const source = ['search synth', scene(count, 'o1'), scene(2, 'o0'), 'render(o0)'].join('\n')
        await renderer.compile(source)
        renderer.resize(count === limit ? 32 : 16, 16)
        slices.length = 0
        await renderer.render(0.5)
        const expected = [[0, Math.min(count, limit), true]]
        if (count > limit) expected.push([limit, 1, false])
        assert.deepEqual(slices, [...expected, [0, 2, true]])
        assert.equal(backend.open, 0)
        const resources = [backend.textures.size, livePrograms.size, backend.uniformBuffers.size]
        baseline ??= resources
        assert.deepEqual(resources, baseline)
    }
    await renderer.dispose()
    assert.equal(backend.textures.size, 0)
    assert.equal(backend.uniformBuffers.size, 0)
    assert.equal(livePrograms.size, 0)
})

for (const entry of ['CanvasRenderer', 'Pipeline']) {
    test(`${entry} refuses cubemap export before disturbing an ordered scene frame`, async () => {
        const { renderer, pipeline, backend, prepared } = await preparedSceneRenderer(sceneSource)
        renderer._isScene = true
        renderer._sceneSequence = prepared
        const frame = time => renderer._renderPreparedScenes(prepared, time * 1000, time)
        assert.equal(await frame(0.25), true)
        const output = pipeline.getOutput('o0')
        const filtered = pipeline.getOutput('o2')
        const logLength = backend.log.length
        backend.readPixels = () => assert.fail('read back a stale face')
        const target = entry === 'CanvasRenderer' ? renderer : pipeline
        await assert.rejects(target.renderCubemap({ size: 8 }), /renderCubemap.*multiple scenes/)
        assert.equal(backend.log.length, logLength)
        assert.equal(pipeline.getOutput('o0'), output)
        assert.equal(pipeline.getOutput('o2'), filtered)
        assert.equal(pipeline.frameIndex, 1)
        assert.equal(renderer._cubemapExportActive, false)
        assert.equal(await frame(0.5), true)
    })
}

test('a recompile to ordered scenes while a cubemap export drains releases the guard', async () => {
    const { renderer, pipeline, prepared } = await preparedSceneRenderer(sceneSource)
    renderer._isScene = true
    renderer._sceneTree = prepared.draws[0].tree
    renderer._pipeline = { graph: {} }
    renderer._sceneRenderPending = Promise.resolve().then(() => {
        renderer._pipeline = pipeline
        renderer._sceneTree = null
        renderer._sceneSequence = prepared
        renderer._sceneRenderPending = null
    })
    await assert.rejects(renderer.renderCubemap(), /renderCubemap.*multiple scenes/)
    assert.equal(renderer._cubemapExportActive, false)
    assert.equal(await renderer._renderPreparedScenes(prepared, 250, 0.25), true)
})

test('every scene order samples the current filtered texture as the material buffers rotate', async () => {
    const [header, plane, filter, box, output] = sceneSource.split('\n')
    for (const lines of [
        [box, filter, plane], [box, plane, filter],
        [filter, box, plane], [filter, plane, box],
        [plane, box, filter], [plane, filter, box]
    ]) {
        const source = [header, ...lines, output].join('\n')
        const { pipeline, backend, renderer, prepared } = await preparedSceneRenderer(source)
        const record = backend.executePass.bind(backend)
        const flow = []
        let written, inverted
        // Pass objects and surface maps are reused. Compare the actual texture
        // objects at execution, before another pass can replace a binding.
        backend.executePass = (pass, state) => {
            if (pass.id === 'scene_gbuf_pass') {
                if (!written.o1) flow.push('producer')
                else {
                    assert.equal(pass.inputs.u_albedoTexture, 'global_o2')
                    assert.equal(state.surfaces.o2, written.o2, 'material must sample this frame’s filtered write')
                    flow.push('material')
                }
            } else if (pass.effectKey === 'filter.invert') {
                assert.equal(pass.inputs.inputTex, 'global_o1')
                assert.equal(state.surfaces.o1, written.o1)
                inverted = pass.outputs.fragColor
                assert.ok(inverted)
                flow.push('invert')
            } else if (pass.outputs?.color?.startsWith('global_')) {
                const name = pass.outputs.color.slice('global_'.length)
                assert.equal(pass.inputs.src, name === 'o2' ? inverted : SCENE_COLOR_TEXTURE)
                const target = backend.textures.get(state.writeSurfaces[name])
                assert.ok(target)
                assert.notEqual(target, backend.textures.get(pipeline.surfaces.get(name).read))
                written[name] = target
                flow.push(name)
            }
            record(pass, state)
        }
        pipeline.sinkManager.submit = id => {
            assert.equal(backend.textures.get(id), written.o0)
            flow.push('present')
        }
        for (const time of [0.25, 0.5]) {
            const previous = written
            written = {}
            inverted = null
            flow.length = 0
            assert.equal(await renderer._renderPreparedScenes(prepared, time * 1000, time), true)
            assert.deepEqual(flow, ['producer', 'o1', 'invert', 'o2', 'material', 'o0', 'present'], source)
            if (previous) assert.notEqual(written.o2, previous.o2)
        }
    }
})

test('Canvas passes frame-local history to the marked read only, including after an interrupted draw', async () => {
    const source = sceneSource.replace('scene(mesh("plane")', 'scene(environment(o2), mesh("plane")')
    for (const priorEnvironment of [true, false]) {
        const { renderer, backend, pipeline, prepared } = await preparedSceneRenderer(source, graph => {
            // Exercise the per-read IR independently of DSL admission.
            const { ir } = graph.sceneDraws[1]
            const prior = priorEnvironment ? ir.environment : ir.materials.mat_0
            prior.previousFrame = true
        })
        const scenes = renderer.sceneRenderer
        const render = scenes.render.bind(scenes)
        const record = backend.executePass.bind(backend)
        let previous, expired, material, environment, action, before, current
        backend.copyTexture = src => { environment = backend.textures.get(src) }
        backend.generateSceneSpecularMipmaps = () => {}
        backend.executePass = (pass, state) => {
            if (pass.id === 'scene_gbuf_pass' && pass.inputs.u_albedoTexture) {
                material = state.surfaces[pass.inputs.u_albedoTexture.slice('global_'.length)]
            }
            record(pass, state)
        }
        scenes.render = async (...args) => {
            const [tree, clock, target, tile, camera, lookup] = args
            assert.equal(clock, prepared.clock)
            assert.equal(target, SCENE_COLOR_TEXTURE)
            assert.equal(tile, renderer._tileRegion)
            assert.equal(typeof lookup, 'function')
            assert.equal(camera, null)
            assert.equal(expired?.('o2'), undefined)
            assert.equal(backend.textures.get(lookup('o2')), before)
            assert.equal(lookup('o1'), undefined)
            if (tree === prepared.draws[0].tree) previous = lookup
            else {
                assert.equal(previous, lookup)
                current = pipeline.getOutput('o2')
                assert.notEqual(current, before)
            }
            await render(...args)
            if (tree === prepared.draws[1].tree) {
                assert.equal(environment, priorEnvironment ? before : current)
                assert.equal(material, priorEnvironment ? current : before)
                if (action === 'cancel') pipeline.cancelSceneSplit()
                if (action === 'throw') throw new Error('interrupted history draw')
            }
        }
        for (action of ['commit', 'cancel', 'throw', 'commit']) {
            before = pipeline.getOutput('o2')
            expired = previous
            material = undefined
            environment = undefined
            current = undefined
            const frame = renderer._renderPreparedScenes(prepared, 250, 0.25)
            if (action === 'throw') await assert.rejects(frame, /interrupted history draw/)
            else assert.equal(await frame, action === 'commit')
            assert.ok(material && environment && current)
            assert.equal(previous('o2'), undefined)
            assert.equal(pipeline.getOutput('o2'), action === 'commit' ? current : before)
            assert.equal(renderer._sceneRenderPending, null)
        }
        assert.equal(pipeline.frameIndex, 2)
    }
})

function cameraSource(reverse) {
    const [header, plane, filter, box, output] = sceneSource.split('\n')
    const producer = box.replace('scene(', 'scene(camera(pos: [0, 0, 6 + 4 * time], fov: 45), ')
    const lines = reverse ? [plane, filter, producer] : [producer, filter, plane]
    return [header, ...lines, output].join('\n')
}

test('the scene draws, filter and presentation share one program view in either source order', async () => {
    for (const reverse of [false, true]) {
        const { pipeline, backend, renderer, prepared } = await preparedSceneRenderer(cameraSource(reverse))
        if (reverse) renderer._view.hold()
        let latches = 0
        let samples = 0
        const latch = renderer._view.latch.bind(renderer._view)
        renderer._view.latch = (...args) => { latches++; return latch(...args) }
        const preflight = renderer._preflightCamera.bind(renderer)
        renderer._preflightCamera = (...args) => { samples++; return preflight(...args) }
        const views = []
        const record = backend.executePass.bind(backend)
        backend.executePass = (pass, state) => {
            if (pass.id === 'scene_gbuf_pass') {
                views.push(['draw', -pass.uniforms.u_viewMatrix[14], pass.uniforms.u_projectionMatrix[5]])
            } else if (pass.effectKey === 'filter.invert' || pass.outputs?.color === 'global_o0') {
                const globals = state.globalUniforms
                views.push([pass.effectKey === 'filter.invert' ? 'filter' : 'output',
                    globals.viewPosition[2], globals.projectionMatrix[5]])
            }
            record(pass, state)
        }
        for (const time of [0.25, 0.5]) {
            views.length = 0
            assert.equal(await renderer._renderPreparedScenes(prepared, time * 1000, time), true)
            assert.equal(latches, pipeline.frameIndex)
            assert.equal(samples, pipeline.frameIndex)
            assert.equal(renderer._view.held, reverse)
            assert.deepEqual(views.map(v => v[0]), ['draw', 'filter', 'draw', 'output'])
            for (const [, z, scale] of views) {
                assert.equal(z, 6 + 4 * time)
                assert.ok(Math.abs(scale - 1 / Math.tan(Math.PI / 8)) < 1e-6)
            }
        }
    }
})

test('an interrupted sequence keeps the committed view separate from the last scene draw', async () => {
    async function run(reverse, held, failure) {
        const { pipeline, backend, renderer, prepared } = await preparedSceneRenderer(cameraSource(reverse))
        if (held) renderer._view.hold()
        const scenes = renderer.sceneRenderer
        const submissions = []
        pipeline.sinkManager.submit = (id, stamp) => submissions.push([id, stamp])
        const frame = time => renderer._renderPreparedScenes(prepared, time * 1000, time, time * 1000)
        const outputs = () => ['o0', 'o1', 'o2'].map(name => pipeline.getOutput(name))
        const view = () => [renderer._view.position[2], renderer._view.fov, pipeline.globalUniforms.viewPosition[2],
            ...pipeline.globalUniforms.viewMatrix, ...pipeline.globalUniforms.projectionMatrix]
        assert.equal(await frame(0.25), true)
        assert.equal(renderer.camera.pos[2], 7)
        const committed = view()
        const images = outputs()
        if (failure) {
            renderer._sceneImage = backend.textures.get(SCENE_COLOR_TEXTURE)
            const draw = scenes.render.bind(scenes)
            const execute = backend.executePass.bind(backend)
            let filtered = false
            scenes.render = async (...args) => {
                await draw(...args)
                renderer.camera.fov = 55
                if (failure === 'cancel') pipeline.cancelSceneSplit()
            }
            backend.executePass = (pass, state) => {
                if (pass.effectKey === 'filter.invert') filtered = true
                if (pass.inputs?.u_albedoTexture === 'global_o2') throw new Error('consumer failed')
                execute(pass, state)
            }
            if (failure === 'cancel') assert.equal(await frame(0.5), false)
            else await assert.rejects(frame(0.5), /consumer failed/)
            scenes.render = draw
            backend.executePass = execute
            assert.equal(filtered, failure === 'throw')
            assert.equal(renderer._sceneImage, undefined)
            assert.equal(scenes.presentedView.position[2], 8, 'scene_color still contains the producer')
            assert.equal(renderer.camera.pos[2], 7)
            assert.equal(renderer.camera.fov, 55)
            assert.equal(renderer._view.held, held)
            assert.deepEqual(view(), committed)
            renderer._beginSceneFrameView(false)
            assert.deepEqual(view(), committed, 'a partial draw is not a complete frame')
            outputs().forEach((image, i) => assert.equal(image, images[i]))
            assert.equal(submissions.length, 1)
            assert.equal(prepared.clock.frame, 1)
            assert.equal(backend.open, 0)
        } else renderer.camera.fov = 55
        assert.equal(await frame(0.75), true)
        assert.equal(renderer.camera.pos[2], 9)
        assert.equal(renderer._view.fov, 55)
        return [view(), submissions, prepared.clock.frame, prepared.clock.elapsed, outputs().map(image => image.id)]
    }
    for (const reverse of [false, true]) {
        for (const held of [false, true]) {
            const control = await run(reverse, held)
            for (const failure of ['cancel', 'throw']) assert.deepEqual(await run(reverse, held, failure), control)
        }
    }
})

test('an interrupted sequence preserves host overrides and cannot roll back a replacement view', async () => {
    const { pipeline, renderer, prepared } = await preparedSceneRenderer(cameraSource(false))
    const scenes = renderer.sceneRenderer
    const draw = scenes.render.bind(scenes)
    const frame = time => renderer._renderPreparedScenes(prepared, 1000 * time, time)
    assert.equal(await frame(0.25), true)
    renderer.camera.pos = [0, 0, 12]
    scenes.render = async (...args) => {
        await draw(...args)
        pipeline.cancelSceneSplit()
    }
    assert.equal(await frame(0.5), false)
    scenes.render = draw
    assert.equal(await frame(0.75), true)
    assert.equal(renderer._view.position[2], 12, 'host override survives until the next completed frame')
    const replacement = Promise.resolve()
    scenes.render = async (...args) => {
        await draw(...args)
        renderer._sceneRenderPending = replacement
        renderer.camera.pos = [0, 0, 14]
        renderer._view.hold()
        renderer._beginSceneFrameView(true)
    }
    assert.equal(await frame(1), false)
    assert.equal(renderer._sceneRenderPending, replacement)
    assert.equal(renderer._view.held, true)
    assert.equal(renderer._view.position[2], 14)
})

test('an in-flight host target can rule out restoring the previous camera position', async () => {
    const { renderer, prepared } = await preparedSceneRenderer(cameraSource(true))
    assert.equal(await renderer._renderPreparedScenes(prepared, 250, 0.25), true)
    const scenes = renderer.sceneRenderer
    const draw = scenes.render.bind(scenes)
    scenes.render = async (...args) => {
        await draw(...args)
        renderer.camera.target = [0, 0, 7]
        throw new Error('draw interrupted')
    }
    await assert.rejects(renderer._renderPreparedScenes(prepared, 500, 0.5), /draw interrupted/)
    assert.equal(renderer.camera.target[2], 7)
    assert.equal(renderer.camera.pos[2], 8)
    assert.equal(renderer._view.position[2], 7)
})

test('a refused program camera leaves the prepared sequence unopened', async () => {
    const source = sceneSource.replace('scene(mesh("box"', 'scene(camera(fov: 50 + 300 * time), mesh("box"')
    const { pipeline, backend, renderer, prepared } = await preparedCanvas(source)
    renderer._sceneRenderer = { viewContext: renderer._view, render: () => assert.fail('unexpected draw') }
    renderer._view.latch = () => assert.fail('unexpected latch')
    const frame = () => renderer._renderPreparedScenes(prepared, 500, 0.5)
    const initial = backend.log.length
    const split = pipeline._sceneSplit
    const fov = renderer.camera.fov
    renderer._sceneRenderer.viewContext = null
    assert.equal(await frame(), false)
    renderer._sceneRenderer.viewContext = renderer._view
    await assert.rejects(frame(), { code: 'ERR_CAMERA_REFUSED' })
    assert.equal(backend.log.length, initial)
    assert.equal(prepared.clock.frame, 0)
    assert.equal(renderer.camera.fov, fov)
    assert.equal(renderer._view.held, false)
    assert.equal(renderer._sceneRenderPending, null)
    assert.equal(pipeline._sceneSplit, split)
})

test('a rejected Canvas sequence cannot draw stale trees or leave a partial frame', async () => {
    const { pipeline, backend, renderer, prepared } = await preparedCanvas()
    const start = bindings(pipeline)
    let calls = 0
    let failure
    pipeline.sinkManager.submit = () => assert.fail('unexpected presentation')
    renderer._sceneRenderer = {
        viewContext: renderer._view,
        async render(tree) {
            calls++
            if (failure === 'cancel') return pipeline.cancelSceneSplit()
            if (tree !== prepared.draws[1].tree) return
            if (failure === 'draw') throw new Error('second scene failed')
            renderer._advanceLifecycle()
        }
    }
    const frame = state => renderer._renderPreparedScenes(state, 500, 0.5)
    assert.equal(await frame({ ...prepared, draws: [...prepared.draws].reverse() }), false)
    assert.equal(calls, 0)
    const initial = prepared.draws[0].tree.getMeshNodes()[0].position[0]
    for (const reason of ['draw', 'cancel', 'lifecycle']) {
        failure = reason
        const running = frame(prepared)
        assert.equal(await frame(prepared), false, 'no overlapping writes to the shared target')
        if (reason === 'draw') await assert.rejects(running, /second scene failed/)
        else assert.equal(await running, false)
        assert.equal(prepared.clock.frame, 0)
        assert.equal(prepared.draws[0].tree.getMeshNodes()[0].position[0], initial)
        assert.equal(renderer._view.held, false)
        assert.equal(renderer._sceneRenderPending, null)
        assert.equal(pipeline._sceneSplit, null)
        assert.equal(pipeline.frameIndex, 0)
        assert.equal(backend.open, 0)
        assert.deepEqual(bindings(pipeline), start)
    }
    assert.equal(await frame(prepared), false, 'a prior lifecycle cannot be drawn again')
    assert.equal(calls, 5)
})

function sequenceGraph() {
    const graph = sceneGraph()
    graph.passes.push({ ...graph.passes[1], id: 'final' })
    graph.sceneDraws = [{ passIndex: 1 }, { passIndex: 3 }]
    return graph
}

function historyGraph(writes) {
    const graph = sceneGraph()
    const [write, scene, read] = graph.passes
    const producer = { ...scene, outputs: { c: 'global_o1' } }
    const writers = Array.from({ length: writes }, (_, i) => ({ ...write, id: `write_${i}` }))
    graph.passes = [producer, ...writers, read, scene]
    graph.sceneDraws = [
        { passIndex: 0, ir: { environment: { surface: 'o2', previousFrame: true } } },
        { passIndex: graph.passes.length - 1, ir: { materials: {
            prior: { albedoSurface: 'o2', previousFrame: true },
            live: { albedoSurface: 'o2' }
        } } }
    ]
    return graph
}

test('a marked scene input keeps the last completed contents across writes and retries', async () => {
    for (const [writers, repeat] of [[1, 1], [2, 1], [3, 1], [1, 2]]) {
        const graph = historyGraph(writers)
        const count = writers * repeat
        if (repeat > 1) graph.passes[1].repeat = repeat
        if (writers === 2) delete graph.sceneDraws[0].ir.environment.previousFrame
        if (writers === 3) delete graph.sceneDraws[1].ir.materials.prior.previousFrame
        const { pipeline, backend } = await pipelineFor(graph)
        const size = backend.textures.size
        const start = pipeline.getOutput('o2')
        const clears = []
        backend.clearTexture = id => {
            clears.push(id)
            backend.textures.get(id).tag = 'clear'
        }
        let serial = 0
        const record = backend.executePass.bind(backend)
        backend.executePass = (pass, state) => {
            if (pass.outputs.c === 'global_o2') backend.textures.get(state.writeSurfaces.o2).tag = ++serial
            record(pass, state)
        }
        let submitted = 0
        pipeline.sinkManager.submit = () => submitted++
        for (const action of ['ok', 'cancel', 'throw', 'retry']) {
            const old = pipeline.getOutput('o2')
            const oldTag = old.tag ?? 'clear'
            const before = serial
            let current, lookup
            const frame = pipeline.renderSceneSequence(0.25, graph.sceneDraws, (draw, previousSurface) => {
                lookup = previousSurface
                assert.equal(previousSurface('o1'), undefined)
                assert.equal(backend.textures.get(previousSurface('o2')), old)
                assert.equal(old.tag, oldTag)
                current = pipeline.getOutput('o2')
                if (draw.passIndex === 0) {
                    assert.equal(current, old)
                    return
                }
                assert.notEqual(current, old)
                assert.equal(current.tag, before + count)
                if (action === 'cancel') pipeline.cancelSceneSplit()
                if (action === 'throw') throw new Error('consumer rejected')
            })
            const publish = action === 'ok' || action === 'retry'
            if (action === 'throw') await assert.rejects(frame, /consumer rejected/)
            else assert.equal(await frame, publish)
            assert.equal(lookup('o2'), undefined)
            assert.equal(pipeline.getOutput('o2'), publish ? current : old)
            assert.equal(old.tag, oldTag)
            assert.equal(backend.textures.size, size + (count > 1 ? 1 : 0))
            assert.equal(backend.open, 0)
        }
        assert.deepEqual(clears, [start.id])
        assert.equal(submitted, 2)
        pipeline.dispose()
        assert.equal(backend.textures.size, 0)
    }
})

test('single-scene completion cannot present an unfinished ordered frame', async () => {
    for (const graph of [sequenceGraph(), historyGraph(2)]) {
        const { pipeline, backend } = await pipelineFor(graph)
        let submitted = 0
        let draws = 0
        pipeline.sinkManager.submit = () => submitted++
        assert.equal(await pipeline.renderSceneSequence(0.25, graph.sceneDraws, () => {
            draws++
            assert.equal(pipeline.renderAfterScene(), false)
            assert.equal(submitted, 0)
        }), true)
        assert.equal(draws, graph.sceneDraws.length)
        assert.equal(submitted, 1)
        assert.equal(backend.open, 0)
        pipeline.dispose()
    }
})

test('single-scene and whole frames cannot overwrite committed history or present an interrupted sequence', async () => {
    for (const method of ['render', 'renderPaced', 'renderBeforeScene']) {
        for (const writers of [1, 2]) {
            const graph = historyGraph(writers)
            const { pipeline, backend } = await pipelineFor(graph)
            let writes = 0
            let submitted = 0
            pipeline.sinkManager.submit = () => submitted++
            const record = backend.executePass.bind(backend)
            backend.executePass = (pass, state) => {
                if (pass.outputs.c === 'global_o2') backend.textures.get(state.writeSurfaces.o2).tag = ++writes
                record(pass, state)
            }
            const sequence = draw => pipeline.renderSceneSequence(0.25, graph.sceneDraws, draw)
            assert.equal(await sequence(() => {}), true)
            const committed = pipeline.getOutput('o2')
            assert.equal(committed.tag, writers)
            const start = backend.log.length
            // Two single writes rotate back to the old handle. A double write can overwrite it at once.
            const split = pipeline[method](0.5)
            if (method === 'renderBeforeScene') assert.equal(split, null)
            if (writers === 1) pipeline[method](0.6)
            assert.equal(committed.tag, writers)
            assert.equal(backend.log.length, start)
            assert.equal(await sequence(draw => {
                if (draw === graph.sceneDraws[1]) pipeline[method](0.75)
            }), false)
            assert.equal(pipeline.getOutput('o2'), committed)
            assert.equal(committed.tag, writers)
            assert.equal(submitted, 1)
            assert.equal(pipeline.frameIndex, 1)
            assert.equal(backend.open, 0)
            assert.equal(await sequence((draw, previous) => {
                assert.equal(backend.textures.get(previous('o2')), committed)
                assert.equal(committed.tag, writers)
            }), true)
            assert.equal(submitted, 2)
            assert.equal(backend.open, 0)
            pipeline.dispose()
        }
    }
})

test('a replaced split or simulation can render a single scene whole but must defer ordered draws', async () => {
    for (const simulation of [false, true]) {
        for (const ordered of [false, true]) {
            const graph = sceneGraph()
            if (simulation) graph.passes[0].inputs = { previous: 'global_o2' }
            const { pipeline, backend } = await pipelineFor(graph)
            assert.equal(pipeline.hasSimulation, simulation)
            let submitted = 0
            pipeline.sinkManager.submit = () => submitted++
            const split = simulation ? pipeline.advance(0.1) : pipeline.renderBeforeScene(0.1)
            const next = ordered ? sequenceGraph() : sceneGraph()
            assert.equal(swapGraph(pipeline, next), true)
            const start = backend.log.length
            if (simulation) pipeline.draw()
            else assert.equal(pipeline.renderAfterScene(split), !ordered)
            assert.equal(backend.open, 0)
            assert.equal(pipeline.frameIndex, ordered ? 0 : 1)
            assert.equal(submitted, ordered ? 0 : 1)
            if (ordered) {
                assert.ok(backend.log.slice(start).every(entry => entry.kind === 'end'))
                assert.equal(await pipeline.renderSceneSequence(0.2, next.sceneDraws, () => {}), true)
                assert.equal(submitted, 1)
                assert.equal(backend.open, 0)
            }
            pipeline.dispose()
        }
    }
})

test('scene history refuses unresolved writes before the frame and leaves ordinary draws alone', async () => {
    for (const kind of ['absent', 'invalid', 'conditional', 'dynamic']) {
        const graph = historyGraph(kind === 'absent' ? 0 : 1)
        if (kind === 'invalid') graph.sceneDraws[0].ir.environment.surface = 'o8'
        if (kind === 'conditional') graph.passes[1].conditions = { runIf: [{ uniform: 'on', equals: true }] }
        if (kind === 'dynamic') graph.passes[1].repeat = 'iterations'
        const { pipeline, backend } = await pipelineFor(graph)
        const frame = pipeline.renderSceneSequence(0, graph.sceneDraws, () => assert.fail())
        if (kind === 'conditional') {
            assert.equal(pipeline.hasSimulation, true)
            assert.equal(await frame, false)
        } else await assert.rejects(frame, /previous/i)
        assert.deepEqual(backend.log, [])
    }
    const graph = historyGraph(2)
    delete graph.sceneDraws[0].ir.environment.previousFrame
    delete graph.sceneDraws[1].ir.materials.prior.previousFrame
    const { pipeline, backend } = await pipelineFor(graph)
    const size = backend.textures.size
    const prior = pipeline.getOutput('o2')
    backend.clearTexture = () => assert.fail('unmarked surface was cleared')
    assert.equal(await pipeline.renderSceneSequence(0, graph.sceneDraws, (draw, previousSurface) => {
        assert.equal(previousSurface('o2'), undefined)
        if (draw.passIndex) assert.equal(pipeline.getOutput('o2'), prior)
    }), true)
    assert.equal(backend.textures.size, size)
})

test('scene history expires when the graph or a texture is replaced during a draw', async () => {
    for (const kind of ['graph', 'intermediate', 'texture']) {
        const graph = historyGraph(2)
        if (kind === 'intermediate') graph.sceneDraws[1].passIndex = 2
        const { pipeline, backend } = await pipelineFor(graph)
        const ids = new Set(backend.textures.keys())
        const prior = pipeline.getOutput('o2')
        const ok = await pipeline.renderSceneSequence(0, graph.sceneDraws, (draw, previousSurface) => {
            if (!draw.passIndex) return
            assert.equal(previousSurface('o2'), prior.id)
            if (kind === 'texture') backend.createTexture(prior.id, prior)
            else assert.equal(swapGraph(pipeline, sceneGraph()), true)
            assert.equal(previousSurface('o2'), undefined)
        })
        assert.equal(ok, false)
        assert.equal(pipeline.frameIndex, 0)
        if (kind === 'texture') assert.notEqual(pipeline.getOutput('o2'), prior)
        else {
            assert.equal(pipeline.getOutput('o2'), prior)
            assert.deepEqual([...backend.textures.keys()].filter(id => !ids.has(id)), [])
        }
    }
})

test('stale boundaries and simulation graphs never open a sequence', async () => {
    const graph = sequenceGraph()
    const { pipeline, backend } = await pipelineFor(graph)
    const draw = () => assert.fail('unexpected scene draw')
    assert.equal(await pipeline.renderSceneSequence(0.1, sequenceGraph().sceneDraws, draw), false)
    graph.sceneDraws.reverse()
    await assert.rejects(pipeline.renderSceneSequence(0.1, graph.sceneDraws, draw), RangeError)
    assert.deepEqual(backend.log, [])
    const simulation = sequenceGraph()
    simulation.passes[0].inputs = { previous: 'global_o2' }
    const state = await pipelineFor(simulation)
    assert.equal(state.pipeline.hasSimulation, true)
    assert.equal(await state.pipeline.renderSceneSequence(0.1, simulation.sceneDraws, draw), false)
    assert.deepEqual(state.backend.log, [])
})

test('changing the draw list while a scene renders cannot present a stale sequence', async () => {
    for (const change of ['replace', 'truncate', 'move', 'redraw', 'earlier']) {
        const graph = sequenceGraph()
        const { pipeline, backend } = await pipelineFor(graph)
        const start = bindings(pipeline)
        let draws = 0
        const frame = pipeline.renderSceneSequence(0.2, graph.sceneDraws, async () => {
            draws++
            if (change === 'earlier' && draws === 2) graph.sceneDraws[0] = { passIndex: 1 }
        })
        assert.equal(draws, 1)
        if (change === 'replace') graph.sceneDraws = sequenceGraph().sceneDraws
        if (change === 'truncate') graph.sceneDraws.pop()
        if (change === 'move') graph.sceneDraws[1].passIndex = 2
        if (change === 'redraw') graph.sceneDraws[0] = { passIndex: 1 }
        assert.equal(await frame, false, change)
        assert.equal(draws, change === 'earlier' ? 2 : 1)
        assert.deepEqual(bindings(pipeline), start)
        assert.equal(pipeline._sceneSplit, null)
        assert.equal(pipeline.frameIndex, 0)
        assert.equal(backend.open, 0)
        assert.equal(passes(backend, 'final').length, 0)
    }
})

test('a cancelled, failed or recompiled sequence restores bindings without presenting a stale frame', async () => {
    for (const reason of ['cancel', 'throw', 'recompile', 'pass']) {
        const graph = sequenceGraph()
        const { pipeline, backend } = await pipelineFor(graph)
        const start = bindings(pipeline)
        const replacement = { read: 'fresh', write: 'spare' }
        const sequence = () => pipeline.renderSceneSequence(0.2, graph.sceneDraws, draw => {
            if (draw === graph.sceneDraws[0]) {
                if (reason === 'pass') backend.failPass = 'post_o3'
                return
            }
            assert.notDeepEqual(bindings(pipeline), start)
            if (reason === 'cancel') return false
            if (reason === 'throw') throw new Error('draw failed')
            pipeline.graph = sceneGraph()
            pipeline.surfaces.set('o2', replacement)
        })
        if (reason === 'pass' || reason === 'throw') {
            const log = console.error
            try {
                console.error = () => {}
                await assert.rejects(sequence, reason === 'pass' ? /post_o3 failed/ : /draw failed/)
            } finally {
                console.error = log
            }
        } else {
            assert.equal(await sequence(), false)
        }
        if (reason === 'recompile') start.o2 = 'fresh/spare'
        assert.deepEqual(bindings(pipeline), start)
        assert.equal(backend.aborts, reason === 'pass' ? 1 : 0)
        assert.equal(backend.open, 0)
        assert.equal(pipeline.frameIndex, 0)
        assert.equal(pipeline._sceneSplit, null)
        assert.equal(passes(backend, 'final').length, 0)
    }
})

test('an interrupted sequence cannot cancel a newer split', async () => {
    const graph = sequenceGraph()
    const { pipeline, backend } = await pipelineFor(graph)
    let next
    assert.equal(await pipeline.renderSceneSequence(0.1, graph.sceneDraws, () => {
        next = pipeline.renderBeforeScene(0.2)
    }), false)
    assert.equal(pipeline._sceneSplit, next)
    assert.equal(passes(backend, 'scene_blit').length, 0)
    pipeline.cancelSceneSplit(next)
})

// A CanvasRenderer over the real pipeline, with a scene render that waits on
// a gate the test opens.
async function canvasFor() {
    const { pipeline, backend } = await pipelineFor()
    const renderer = new CanvasRenderer({ width: 16, height: 16 })
    let open
    let gate = new Promise(resolve => { open = resolve })
    const errors = []
    renderer._isScene = true
    renderer._sceneBindings = []
    renderer._clock = null
    renderer._onError = err => errors.push(err)
    renderer._sceneTree = { updateWorldMatrices() {} }
    renderer._sceneRenderer = {
        async render() {
            backend.log.push({ kind: 'scene', o2: pipeline.surfaces.get('o2').read })
            await gate
        }
    }
    renderer._pipeline = pipeline
    const release = () => { open(); gate = new Promise(resolve => { open = resolve }) }
    return { renderer, pipeline, backend, release, errors }
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

test('overlapping render() calls each present once, and only the first splits', async () => {
    const { renderer, pipeline, backend, release, errors } = await canvasFor()
    const first = renderer.render(0.1)
    await settle()
    const second = renderer.render(0.5)
    await settle()
    release()
    await Promise.all([first, second])
    assert.deepEqual(errors, [])
    assert.equal(backend.log.filter(entry => entry.kind === 'scene').length, 1, 'the in-flight scene render is reused')
    assert.equal(pipeline.frameIndex, 2, 'both frames rendered')
    assert.equal(renderer._frameCount, 2)
    assert.deepEqual(passes(backend, 'post_o3').map(p => p.time), [0.1, 0.5])
    assert.equal(pipeline._sceneSplit, null)
    assert.equal(backend.open, 0)
})

test('the live loop composites a new scene target only after it has an image', async () => {
    const { renderer, pipeline, backend, release, errors } = await canvasFor()
    const previousRAF = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 0
    renderer._isRunning = true
    renderer._loopStartTime = 0
    try {
        const first = renderer._renderLoop(1000)
        await settle()
        await renderer._renderLoop(1100)
        assert.equal(pipeline.frameIndex, 0, 'no empty picture while the first render waits')
        assert.ok(pipeline._sceneSplit)
        release()
        await first
        assert.equal(pipeline.frameIndex, 1)

        const resizing = renderer._renderLoop(1200)
        await settle()
        backend.textures.set(SCENE_COLOR_TEXTURE, { id: SCENE_COLOR_TEXTURE, ...screen })
        await renderer._renderLoop(1300)
        release()
        await resizing
        assert.equal(pipeline.frameIndex, 1, 'the previous render did not populate the new target')
        assert.equal(pipeline._sceneSplit, null)
        const next = renderer._renderLoop(1400)
        await settle()
        release()
        await next
        assert.equal(pipeline.frameIndex, 2)
        assert.deepEqual(errors, [])
        assert.equal(backend.open, 0)
    } finally {
        globalThis.requestAnimationFrame = previousRAF
        renderer._isRunning = false
    }
})

test('a live-loop frame that renders whole while a split waits leaves every frame presented once', async () => {
    const { renderer, pipeline, backend, release, errors } = await canvasFor()
    // This case composites a completed image while the next render waits.
    const warm = renderer._renderScene(0, 0)
    release()
    await warm
    const previousRAF = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 0
    renderer._isRunning = true
    renderer._loopStartTime = 0
    renderer._loopDuration = 10
    try {
        const first = renderer._renderLoop(1000)
        await settle()
        assert.ok(pipeline._sceneSplit, 'the first frame waits for its scene with a split open')
        await renderer._renderLoop(2000)
        assert.equal(pipeline._sceneSplit, null, 'the whole frame ended the split')
        assert.equal(pipeline.frameIndex, 1)
        release()
        await first
    } finally {
        globalThis.requestAnimationFrame = previousRAF
        renderer._isRunning = false
    }
    assert.deepEqual(errors, [])
    assert.equal(pipeline.frameIndex, 2, 'the waiting frame rendered whole when its scene landed')
    assert.equal(renderer._frameCount, 2)
    assert.equal(passes(backend, 'post_o3').length, 2)
    assert.equal(pipeline._sceneSplit, null)
    assert.equal(backend.open, 0)
})

// The live loop, which does not check the context before it renders, then
// renders the frame whole on the same pipeline; with no pipeline it renders
// nothing.
for (const [what, interrupt, loopFrames] of [
    ['a lost context', renderer => { renderer._isContextLost = true }, 1],
    ['a replaced pipeline', renderer => { renderer._pipeline = null }, 0],
]) {
    test(`render() ends its split when ${what} lands during the scene render`, async () => {
        const { renderer, pipeline, backend, release } = await canvasFor()
        const start = bindings(pipeline)
        const frame = renderer.render(0.1)
        await settle()
        assert.ok(pipeline._sceneSplit)
        interrupt(renderer)
        release()
        await frame
        assert.equal(pipeline._sceneSplit, null)
        assert.deepEqual(bindings(pipeline), start)
        assert.equal(backend.open, 0)
    })

    test(`the live loop ends its split when ${what} lands during the scene render`, async () => {
        const { renderer, pipeline, backend, release } = await canvasFor()
        const previousRAF = globalThis.requestAnimationFrame
        globalThis.requestAnimationFrame = () => 0
        renderer._isRunning = true
        renderer._loopStartTime = 0
        renderer._loopDuration = 10
        const start = bindings(pipeline)
        try {
            const frame = renderer._renderLoop(1000)
            await settle()
            assert.ok(pipeline._sceneSplit)
            interrupt(renderer)
            release()
            await frame
        } finally {
            globalThis.requestAnimationFrame = previousRAF
            renderer._isRunning = false
        }
        assert.equal(pipeline._sceneSplit, null)
        const reference = await pipelineFor()
        assert.deepEqual(bindings(reference.pipeline), start)
        for (let i = 0; i < loopFrames; i++) reference.pipeline.render(0.1)
        assert.equal(pipeline.frameIndex, loopFrames)
        assert.deepEqual(bindings(pipeline), bindings(reference.pipeline))
        assert.equal(backend.open, 0)
    })
}

let failed = 0
for (const { name, fn } of tests) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
    } catch (err) {
        failed++
        console.error(`FAIL: ${name}`)
        console.error(err)
    }
}
console.log(`\nScene split: ${tests.length - failed} passed, ${failed} failed`)
if (failed) process.exit(1)
