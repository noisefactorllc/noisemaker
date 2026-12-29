/**
 * The scene must finish drawing into SCENE_COLOR_TEXTURE before the pipeline
 * runs, because the pipeline's blit is what carries that texture into a
 * surface. SceneRenderer.render() is async — it awaits shader compilation when
 * the light count changes, and GPU backpressure — so firing it without
 * awaiting leaves the pipeline blitting the *previous* frame's colour, a
 * permanent one-frame lag. On frame 1 it blits an uninitialized texture.
 *
 * Run: node shaders/tests/test_scene_integration.js
 */

import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { surfaceBindingKey } from '../src/rendering/mesh-instancing.js'
import { compile } from '../src/lang/index.js'
import { analyzeSceneDependencies } from '../src/lang/validator.js'
import { compileProgramCamera, compileScene, compileScenes } from '../src/rendering/scene-compiler.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { SceneTree } from '../src/scene/tree.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { compileGraph, createRuntime, recompile } from '../src/runtime/compiler.js'
import { expandScenePlans } from '../src/runtime/expander.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { Backend } from '../src/runtime/backend.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { MidiState } from '../src/runtime/external-input.js'

let passed = 0
let failed = 0

async function test(name, fn) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (err) {
        console.error(`FAIL: ${name}`)
        console.error(err && (err.message || JSON.stringify(err)))
        failed++
    }
}

await test('ordered scenes share the loaded mesh and inputs but own their tree and animation targets', () => {
    const cc = 'midi(channel: 1, mode: cc, cc: 7)'
    const producer = `scene(camera(fov: 45, pos: [time, 0, 5]),
        mesh(mesh0, id: "shared", pos: [time, 0, ${cc}]).material(solid(color: [time, 0, 0]))).write(o1)`
    const consumer = `scene(mesh(mesh0, id: "shared", pos: [0, time, ${cc}])
        .material(surface(o1, tint: [0, time, 1]))).write(o0)`
    const snapshot = Object.freeze({ meshId: 'mesh0', generation: 1, vertexCount: 3 })
    const meshes = new Map([['mesh0', { snapshot }]])
    const input = { midi: new MidiState() }

    function build(ir, camera) {
        const tree = SceneTree.fromIR(ir, meshes)
        const bindings = collectBindings(tree, 10, camera)
        const mesh = tree.getById('shared')
        assert.strictEqual(mesh.meshParams, snapshot)
        assert.strictEqual(mesh.materialId, 'mat_0')
        const material = tree.materials.mat_0
        assert.strictEqual(bindings.find(b => b.channel === 'baseColor').target, material)
        assert.strictEqual(bindings.find(b => b.channel === 'position').target, mesh)
        const update = phase => evaluateBindings(bindings, phase, input)
        const values = () => [tree.camera.fov, [...mesh.position], [...material.baseColor], material.albedoSurface]
        return { tree, mesh, material, update, values }
    }
    function pair() {
        const compiled = compile(['search synth', consumer, producer, 'render(o0)'].join('\n'))
        assert.deepStrictEqual(compiled.diagnostics.filter(d => d.severity === 'error'), [])
        const { order, diagnostics } = analyzeSceneDependencies(compiled.plans)
        assert.deepStrictEqual(diagnostics, [])
        assert.deepStrictEqual(order, [1, 0])
        // The program has one camera declaration. Its bound position belongs to
        // the program even though the two trees have different initial cameras.
        const camera = compileProgramCamera(compiled)
        assert.deepStrictEqual(camera.bound, ['pos'])
        return compileScenes(compiled, { order }).map(({ ir }) => build(ir, camera))
    }
    const [box, plane] = pair()
    assert.notStrictEqual(box.tree.camera, plane.tree.camera)
    assert.notStrictEqual(box.mesh, plane.mesh)
    assert.notStrictEqual(box.material.baseColor, plane.material.baseColor)
    const before = plane.values()
    input.midi.handleMessage([0xB0, 7, 127])
    box.update(0.25)
    assert.deepStrictEqual(plane.values(), before)
    plane.update(0.75)
    assert.deepStrictEqual(box.mesh.position, [0.25, 0, 1])
    assert.deepStrictEqual(plane.mesh.position, [0, 0.75, 1])
    assert.strictEqual(plane.material.albedoSurface, 'o1')
    for (const [line, scene, phase] of [[producer, box, 0.25], [consumer, plane, 0.75]]) {
        const single = compile('search synth\n' + line)
        const control = build(compileScene(single), compileProgramCamera(single))
        control.update(phase)
        assert.deepStrictEqual(scene.values(), control.values())
    }
    const [freshBox, freshPlane] = pair()
    const fresh = [freshBox.values(), freshPlane.values()]
    box.tree.camera.set({ fov: 35 })
    box.update(0.5)
    assert.deepStrictEqual(box.material.baseColor, [0.5, 0, 0])
    assert.deepStrictEqual(plane.material.baseColor, [0, 0.75, 1])
    assert.strictEqual(plane.tree.camera.fov, 60)
    assert.deepStrictEqual([freshBox.values(), freshPlane.values()], fresh)
})

await test('Canvas stages all ordered trees before changing any live scene state', async () => {
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    const live = compileGraph('search synth\nscene(mesh("box", pos: [time, 0, 0])).write(o0)')
    const accepted = await renderer._prepareSceneState(live)
    const [current] = accepted.draws
    assert.strictEqual(current.draw, null)
    renderer._pipeline = { graph: live }
    renderer._sceneTree = current.tree
    renderer._sceneBindings = current.bindings
    renderer._clock = accepted.clock
    renderer._clock.tick(100)
    current.tree.camera.set({ fov: 38 })

    const compiled = compile(`search synth
scene(mesh(mesh0).material(surface(o1, tint: [0, time, 0]))).write(o0)
scene(camera(fov: 48), mesh("box", pos: [time, 0, 0])).write(o1)
render(o0)`)
    const { order } = analyzeSceneDependencies(compiled.plans)
    const scenes = compileScenes(compiled, { order })
    const graph = expandScenePlans(compiled, order)
    graph.camera = compileProgramCamera(compiled)
    graph.sceneDraws.forEach((draw, i) => {
        assert.strictEqual(draw.step, scenes[i].step)
        draw.ir = scenes[i].ir
    })
    const assertLive = () => {
        assert.strictEqual(renderer._pipeline.graph, live)
        assert.strictEqual(renderer._sceneTree, current.tree)
        assert.strictEqual(renderer._sceneBindings, current.bindings)
        assert.strictEqual(renderer._clock, accepted.clock)
        assert.strictEqual(renderer._clock.frame, 1)
        assert.strictEqual(current.tree.camera.fov, 38)
        assert.deepStrictEqual(current.tree.getMeshNodes()[0].position, [0, 0, 0])
    }
    // The first draw can already be prepared when the second needs a missing mesh.
    await assert.rejects(renderer._prepareSceneState(graph), /mesh0 is not loaded/)
    assertLive()
    const snapshot = Object.freeze({ meshId: 'mesh0', generation: 1, vertexCount: 3 })
    renderer._meshCache.set('mesh0', { snapshot })
    const staged = await renderer._prepareSceneState(graph)
    assert.notStrictEqual(staged.clock, accepted.clock)
    assert.strictEqual(staged.clock.frame, 0)
    const [box, plane] = staged.draws
    assert.strictEqual(box.draw, graph.sceneDraws[0])
    assert.strictEqual(plane.draw, graph.sceneDraws[1])
    assert.deepStrictEqual(staged.draws.map(item => item.draw.planIndex), [1, 0])
    assert.deepStrictEqual(staged.draws.map(item => item.tree.camera.fov), [48, 60])
    assert.strictEqual(plane.tree.getMeshNodes()[0].meshParams, snapshot)
    evaluateBindings(box.bindings, 0.25)
    evaluateBindings(plane.bindings, 0.75)
    assert.strictEqual(box.tree.loopBoxes(), box.tree.loopBoxes())
    assert.deepStrictEqual(box.tree.getMeshNodes()[0].position, [0.25, 0, 0])
    assert.deepStrictEqual(plane.tree.materials.mat_0.baseColor, [0, 0.75, 0])
    assertLive()
})

/** Let queued microtasks and timers drain. */
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

/**
 * A CanvasRenderer wired to fakes that record the order of operations.
 * `gate`, when supplied, is a promise the scene render waits on, so a render
 * can be held across several frames. `sceneError` makes the render reject.
 */
function harness({ sceneTicks = 1, gate = null, sceneError = null } = {}) {
    const order = []
    const errors = []
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    renderer._isScene = true
    renderer._sceneBindings = []
    renderer._clock = null
    renderer._onError = err => errors.push(err)
    renderer._sceneTree = { updateWorldMatrices() { order.push('tree') } }
    renderer._sceneRenderer = {
        async render() {
            order.push('scene-start')
            for (let i = 0; i < sceneTicks; i++) await Promise.resolve()
            if (gate) await gate
            if (sceneError) {
                order.push('scene-throw')
                throw sceneError
            }
            order.push('scene-end')
        }
    }
    // A scene program without simulation state renders the chains before the
    // scene, then the scene, then the rest of the frame.
    renderer._pipeline = {
        lastPassCount: 0,
        async compilePrograms(graph, takeover) { await takeover?.(() => {}) },
        render() { order.push('pipeline') },
        renderBeforeScene() { order.push('pipeline-before'); return {} },
        renderAfterScene() { order.push('pipeline'); return true },
        cancelSceneSplit() { order.push('pipeline-cancel') }
    }
    return { renderer, order, errors }
}

const count = (order, entry) => order.filter(o => o === entry).length

await test('render() runs the chains before the scene, the scene, then the rest of the frame', async () => {
    const { renderer, order } = harness({ sceneTicks: 3 })
    await renderer.render(0.5)
    assert.deepStrictEqual(order, ['pipeline-before', 'tree', 'scene-start', 'scene-end', 'pipeline'],
        `the scene renders at its chain's place in the program, got: ${order.join(' -> ')}`)
})

await test('render() returns a promise that settles after the frame', async () => {
    const { renderer } = harness()
    const result = renderer.render(0.5)
    assert.ok(result && typeof result.then === 'function',
        'render() must be awaitable so single-shot capture sees the scene')
    await result
})

await test('overlapping scene renders do not queue unbounded work', async () => {
    const { renderer, order } = harness({ sceneTicks: 5 })
    // Fire three frames without awaiting; the in-flight render must be reused
    // rather than starting a second and third pass over the same textures.
    const a = renderer.render(0.1)
    const b = renderer.render(0.2)
    const c = renderer.render(0.3)
    await Promise.all([a, b, c])
    const starts = order.filter(o => o === 'scene-start').length
    assert.strictEqual(starts, 1,
        `expected the in-flight scene render to be reused, got ${starts} concurrent starts`)
})

await test('a failing scene render is reported once and never rejects its callers', async () => {
    // The in-flight promise is handed to every frame that reuses it. If the
    // stored promise is the raw one, a reusing frame gets an unguarded
    // rejection: an unhandled rejection that skips the pipeline and never
    // reaches _onError.
    const boom = new Error('scene exploded')
    const { renderer, order, errors } = harness({ sceneTicks: 4, sceneError: boom })
    const originating = renderer.render(0.1)
    const reusing = renderer.render(0.2)
    await assert.doesNotReject(() => originating,
        'the originating frame must absorb the scene failure')
    await assert.doesNotReject(() => reusing,
        'a frame reusing the in-flight render must absorb it too')
    assert.strictEqual(errors.length, 1,
        `_onError must fire exactly once per failed scene render, got ${errors.length}`)
    assert.strictEqual(errors[0], boom, 'the original error must be reported')
    assert.strictEqual(count(order, 'pipeline'), 2,
        `the pipeline must still present on both frames, got ${count(order, 'pipeline')}`)
})

await test('sink backpressure defers the scene and the pipeline together', async () => {
    const { renderer, order } = harness()
    const previousRAF = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 0
    renderer._isRunning = true
    renderer._loopStartTime = 0
    renderer._pipeline.shouldDeferRender = () => true
    try {
        await renderer._renderLoop(0)
        assert.deepStrictEqual(order, [], 'backpressure must defer all scene and pipeline GPU work')
    } finally {
        renderer._isRunning = false
        globalThis.requestAnimationFrame = previousRAF
    }
})

await test('a manually stepped scene reports its completed frame', async () => {
    const { renderer, order } = harness()
    const reported = []
    renderer._onFrame = frame => reported.push(frame)
    renderer.stepFrame(0)
    for (let i = 0; i < 8; i++) await tick()
    assert.strictEqual(count(order, 'pipeline'), 1, 'one scene step must draw one frame')
    assert.deepStrictEqual(reported, [1], 'the frame callback must run after the scene completes')
})

await test('consecutive scene steps advance once each in order', async () => {
    const { renderer, order } = harness()
    renderer.setLoopDuration(10)
    renderer._pipeline.lastTime = 0
    const times = []
    // A scene frame takes its time where it starts: the chains before the scene.
    renderer._pipeline.renderBeforeScene = time => { times.push(time); renderer._pipeline.lastTime = time; return {} }
    const requested = [renderer.stepFrame(), renderer.stepFrame(), renderer.stepFrame()]
    assert.deepStrictEqual(requested, [1 / 600, 2 / 600, 3 / 600])
    for (let i = 0; i < 30; i++) await tick()
    assert.deepStrictEqual(times, requested, 'each scene step must render its own requested time')
    assert.strictEqual(count(order, 'scene-start'), 3)
})

await test('a scene step given null steps from the last time', async () => {
    const { renderer } = harness()
    renderer.setLoopDuration(10)
    renderer._pipeline.lastTime = 0.5
    renderer._pipeline.renderBeforeScene = time => { renderer._pipeline.lastTime = time; return {} }
    const first = renderer.stepFrame(null)
    assert.strictEqual(first, 0.5 + 1 / 600)
    assert.strictEqual(renderer.stepFrame(null), first + 1 / 600, 'a second step starts from the queued one')
    for (let i = 0; i < 20; i++) await tick()
})

await test('a failed recompile retains the active scene', async () => {
    const { renderer } = harness()
    const tree = renderer._sceneTree
    const sceneRenderer = renderer._sceneRenderer
    let disposals = 0
    sceneRenderer.dispose = () => { disposals++ }
    renderer._createRuntime = async () => { throw new Error('replacement failed') }
    const originalWarn = console.warn
    console.warn = () => {}
    try {
        await assert.rejects(renderer.compile('search synth\nrender(o0)'), /replacement failed/)
    } finally {
        console.warn = originalWarn
    }
    assert.strictEqual(renderer._isScene, true)
    assert.strictEqual(renderer._sceneTree, tree)
    assert.strictEqual(renderer._sceneRenderer, sceneRenderer)
    assert.strictEqual(disposals, 0, 'the retained scene must not be disposed')
})

await test('the render loop keeps presenting while a scene render is in flight', async () => {
    // A light-count change recompiles shaders inside SceneRenderer.render().
    // Blocking every rAF frame on that promise freezes the canvas for its whole
    // duration; the pipeline can keep blitting the last completed scene texture.
    let release = null
    const gate = new Promise(resolve => { release = resolve })
    const { renderer, order } = harness({ gate })
    const previousRAF = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 0
    renderer._isRunning = true
    renderer._loopStartTime = 0
    try {
        const frames = [renderer._renderLoop(0)]
        await tick()
        frames.push(renderer._renderLoop(16))
        await tick()
        frames.push(renderer._renderLoop(32))
        await tick()

        assert.strictEqual(count(order, 'scene-start'), 1,
            `only one scene render may be in flight, got ${count(order, 'scene-start')}`)
        assert.strictEqual(count(order, 'pipeline'), 2,
            `frames 2 and 3 must present while frame 1's scene render is in flight, got ${count(order, 'pipeline')}`)

        release()
        await Promise.all(frames)
        assert.strictEqual(count(order, 'pipeline'), 3,
            'the frame that owns the scene render still presents when it lands')
        assert.strictEqual(count(order, 'scene-start'), 1,
            'the completed render must not have been restarted')
    } finally {
        renderer._isRunning = false
        globalThis.requestAnimationFrame = previousRAF
    }
})

await test('dispose() drops the in-flight scene render', async () => {
    // A disposed scene's promise must not be handed to the first frame of a
    // newly compiled scene: that tree was never ticked or bound for it.
    const { renderer } = harness()
    renderer._pipeline = null
    renderer._sceneRenderPending = Promise.resolve()
    await renderer.dispose()
    assert.strictEqual(renderer._sceneRenderPending, null,
        'teardown must clear the in-flight scene render')
})

/**
 * A CanvasRenderer whose scene renderer records the tile region argument, and
 * whose pipeline records the region it was handed. Tiled export drives both.
 */
function tileHarness() {
    const sceneRegions = []
    const pipelineRegions = []
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    renderer._isScene = true
    renderer._sceneBindings = []
    renderer._clock = null
    renderer._sceneTree = { updateWorldMatrices() {} }
    renderer._sceneRenderer = {
        async render(tree, clock, target, region) { sceneRegions.push(region) }
    }
    renderer._pipeline = {
        lastPassCount: 0,
        render() {},
        renderBeforeScene() { return {} },
        renderAfterScene() { return true },
        setTileRegion(region) { pipelineRegions.push(region) },
        clearTileRegion() { pipelineRegions.push(null) }
    }
    return { renderer, sceneRegions, pipelineRegions }
}

await test('a tile region set on the canvas reaches the scene renderer', async () => {
    // Tiled hi-res export sets one region and renders each tile. The 2D path
    // learns of it through Pipeline.setTileRegion; the scene path has no
    // fragment coordinate to shift, so it needs the region itself in order to
    // build the tile's sub-frustum.
    const { renderer, sceneRegions, pipelineRegions } = tileHarness()
    const region = { offset: [64, 0], fullResolution: [128, 128] }
    renderer.setTileRegion(region)
    await renderer.render(0.5)
    assert.deepStrictEqual(sceneRegions, [region],
        'the scene renderer must receive the same region object the pipeline got')
    assert.deepStrictEqual(pipelineRegions, [region],
        'the 2D pipeline still receives it unchanged')
})

await test('clearing the tile region returns the scene to full-frame rendering', async () => {
    const { renderer, sceneRegions } = tileHarness()
    renderer.setTileRegion({ offset: [64, 0], fullResolution: [128, 128] })
    await renderer.render(0.5)
    renderer.clearTileRegion()
    await renderer.render(0.5)
    assert.strictEqual(sceneRegions.length, 2)
    assert.strictEqual(sceneRegions[1], null,
        'a cleared region must reach the scene renderer as null, not linger')
})

await test('an untiled canvas hands the scene renderer no region', async () => {
    const { renderer, sceneRegions } = tileHarness()
    await renderer.render(0.5)
    assert.deepStrictEqual(sceneRegions, [null],
        'the default is untiled')
})

await test('a stored tile region replays onto initial, replacement, post-dispose, and post-switchBackend pipelines', async () => {
    const makeFakePipeline = (id) => ({
        id,
        tileRegion: null,
        setTileRegion(region) { this.tileRegion = region },
        clearTileRegion() { this.tileRegion = null },
        setLoopDuration() {},
        setLoopRunning() {},
        compilePrograms: async (graph, takeover) => takeover?.(() => {}),
        restorePrograms() {},
        dispose() {},
        backend: { programs: new Map(), textures: new Map(), releaseProgram() {} },
        graph: { passes: [], textures: new Map(), mediaSteps: [] },
    })
    const renderer = new CanvasRenderer({ canvas: null, width: 64, height: 64 })
    let seq = 0
    renderer._createRuntime = async () => makeFakePipeline(++seq)
    const dsl = 'search synth\nread(o0).write(o0)\nrender(o0)'
    const region = { offset: [64, 128], fullResolution: [256, 256], renderScale: 1 }

    // 1. setTileRegion before initial compile
    renderer.setTileRegion(region)
    await renderer.compile(dsl)
    assert.strictEqual(renderer._pipeline.id, 1)
    assert.deepStrictEqual(renderer._pipeline.tileRegion, region,
        'initial pipeline must receive stored _tileRegion')

    // 2. Replacement pipeline rebuild (fake pipeline has no swapGraph, taking replacement branch)
    await renderer.compile(dsl)
    assert.strictEqual(renderer._pipeline.id, 2)
    assert.deepStrictEqual(renderer._pipeline.tileRegion, region,
        'replacement pipeline must receive stored _tileRegion')

    // 3. Recompile after dispose()
    await renderer.dispose()
    await renderer.compile(dsl)
    assert.strictEqual(renderer._pipeline.id, 3)
    assert.deepStrictEqual(renderer._pipeline.tileRegion, region,
        'pipeline created after dispose() must receive stored _tileRegion')

    // 4. Recompile after switchBackend('wgsl')
    await renderer.switchBackend('wgsl')
    assert.strictEqual(renderer._pipeline, null)
    await renderer.compile(dsl)
    assert.strictEqual(renderer._pipeline.id, 4)
    assert.deepStrictEqual(renderer._pipeline.tileRegion, region,
        'pipeline created after switchBackend() + compile() must receive stored _tileRegion')

    // 5. Recompile after clearTileRegion() stays untiled
    renderer.clearTileRegion()
    await renderer.compile(dsl)
    assert.strictEqual(renderer._pipeline.id, 5)
    assert.strictEqual(renderer._pipeline.tileRegion, null,
        'pipeline created after clearTileRegion() must remain untiled')
})

await test('a scene knows what its meshes fill during the loop, whatever a host and a live input do', async () => {
    const renderer = new CanvasRenderer({ canvas: null, width: 64, height: 64 })
    const midi = new MidiState()
    renderer._createRuntime = async () => ({
        externalState: { midi, audio: null },
        setTileRegion() {}, clearTileRegion() {}, setLoopDuration() {}, setLoopRunning() {}, compilePrograms: async (graph, takeover) => takeover?.(() => {}), restorePrograms() {}, dispose() {},
        backend: { programs: new Map(), textures: new Map(), getName: () => 'WebGL2', releaseProgram() {}, createTexture() {}, destroyTexture() {}, compileProgram: async () => {} },
        graph: { passes: [], textures: new Map(), mediaSteps: [] }
    })
    const compiled = async (x, count = 1) => {
        await renderer.compile(`search synth
scene(gi(mode: "world"), iterate(i: ${count}, mesh("box", size: [1, 1, 1], pos: [${x}, 0, i.index]).material(solid(color: [1, 1, 1])))).write(o0)
render(o0)`)
        return renderer.sceneTree
    }
    const reach = ({ boxes }) => [boxes[0], boxes[3]]
    let tree = await compiled('map(time, to: [2, 6])', 2)
    renderer._setScenePhase(0.25)
    tree.expandReplicatedInstances()
    const copies = tree.getMeshNodes()[0].instances
    const before = JSON.stringify(copies)
    const loop = tree.loopBoxes()
    assert.ok(loop.count === 2 && loop.boxes[0] <= 1.5 && loop.boxes[3] > 6.4, `from ${reach(loop)}`)
    assert.strictEqual(tree.loopBoxes(), loop, 'it is looked at once')
    assert.ok(tree.signalPhase === 0.25 && tree.getMeshNodes()[0].instances === copies && JSON.stringify(copies) === before, 'the scene and its published copies stay')
    // What a host has written says nothing about the loop, nor does what a live input says meanwhile.
    for (const [x, change] of [['0', it => { it.getMeshNodes()[0].position = [40, 0, 0]; it.updateWorldMatrices() }], ['midi(channel: 1, mode: cc, cc: 7)', () => midi.handleMessage([0xB0, 7, 127])]]) {
        const calm = reach((await compiled(x)).loopBoxes())
        tree = await compiled(x)
        change(tree)
        assert.deepStrictEqual(reach(tree.loopBoxes()), calm, x)
    }
    renderer._setScenePhase(0)
    assert.ok(tree.getMeshNodes()[0].position[0] > 0.9, 'a frame reads the input')
})

await test('createRuntime reuses an already-compiled graph', async () => {
    // A scene program needs no registered effect definitions, which do not
    // load under node — only scene syntax and pipeline builtins.
    const graph = compileGraph('search synth\nscene(camera(fov: 60), mesh("sphere")).write(o0)\nrender(o0)')

    // compile() already builds a graph to detect scene programs. Handing it to
    // createRuntime avoids parsing, validating, expanding and allocating the
    // whole program a second time on every interactive edit.
    let err = null
    try {
        await createRuntime('!!! not valid dsl !!!', { graph, width: 8, height: 8 })
    } catch (e) { err = e }
    assert.ok(err, 'no backend here, so pipeline creation is still expected to fail')
    // Not every throw on this path is an Error instance.
    const text = (err && (err.message || err.code)) || JSON.stringify(err)
    assert.ok(!/Unexpected character/.test(text),
        `the provided graph should have been used, but the source was recompiled: ${text}`)
})

/**
 * A pipeline stand-in exposing only what recompile() touches, recording the
 * post-swap sequence so a graph handoff can't quietly skip it.
 */
function recompileTarget() {
    const calls = []
    return {
        calls,
        width: 8,
        height: 8,
        graph: null,
        createSurfaces() { calls.push('createSurfaces') },
        collectDefaultUniforms() { calls.push('collectDefaultUniforms'); return {} },
        recreateTextures() { calls.push('recreateTextures') },
        initAsyncEffects() { calls.push('initAsyncEffects') },
        // The scene volume() guard's warn-once memo belongs to the graph being
        // replaced; see test_volume_atlas_size.js for what keeping it costs.
        resetSceneVolumeAtlasWarnings() { calls.push('resetSceneVolumeAtlasWarnings') }
    }
}

/** Run `fn` with console.error captured — recompile() logs its failures. */
function quietErrors(fn) {
    const logged = []
    const original = console.error
    console.error = (...args) => logged.push(args.join(' '))
    try {
        return { result: fn(), logged }
    } finally {
        console.error = original
    }
}

await test('recompile reuses an already-compiled graph', async () => {
    const graph = compileGraph('search synth\nscene(camera(fov: 60), mesh("sphere")).write(o0)\nrender(o0)')

    // The live-edit path in compile() has already compiled this graph to detect
    // the scene program. Re-parsing the source inside recompile() is the
    // per-keystroke cost the graph handoff exists to avoid.
    const pipeline = recompileTarget()
    const { result, logged } = quietErrors(() =>
        recompile(pipeline, '!!! not valid dsl !!!', { graph }))

    assert.strictEqual(result, graph, `the provided graph must be used: ${logged.join(' ')}`)
    assert.strictEqual(pipeline.graph, graph, 'the graph must be swapped onto the pipeline')
    assert.deepStrictEqual(pipeline.calls,
        ['resetSceneVolumeAtlasWarnings', 'createSurfaces', 'collectDefaultUniforms',
            'recreateTextures', 'initAsyncEffects'],
        'the post-swap sequence must be unchanged')
})

await test('recompile without a graph still compiles the source', async () => {
    const pipeline = recompileTarget()
    const { result, logged } = quietErrors(() =>
        recompile(pipeline, '!!! not valid dsl !!!', {}))

    assert.strictEqual(result, null, 'an unparseable source must still fail')
    assert.strictEqual(pipeline.graph, null, 'nothing may be swapped onto the pipeline')
    assert.deepStrictEqual(pipeline.calls, [], 'no surfaces may be recreated for a failed compile')
    assert.ok(/Recompilation failed/.test(logged.join(' ')), `the failure is reported: ${logged.join(' ')}`)
})

/**
 * When recompile() cannot reuse the live pipeline, compile() replaces it. That
 * replacement is a full pipeline like any other and owes the same setup as the
 * first one: the MIDI and audio state the host attached, and the graph this
 * call already compiled.
 *
 * Neither was carried over. Scene bindings read midi()/audio() through
 * pipeline.externalState, so after this path every midi() and audio() binding
 * in the scene sat pinned at its minimum with nothing reporting it — and the
 * source was parsed, validated and expanded a third time to rebuild a graph
 * that was sitting in a local variable.
 */
await test('a failed recompile carries external state and the graph onto the replacement', async () => {
    const dsl = 'search synth\nscene(camera(fov: 60), mesh("sphere")).write(o0)\nrender(o0)'
    const renderer = new CanvasRenderer({ width: 8, height: 8 })

    // A live pipeline whose surface recreation fails: recompile() catches,
    // reports, and returns null — the branch under test.
    let disposed = false
    renderer._pipeline = {
        isCompiling: false,
        graph: null,
        async compilePrograms(graph, takeover) { await takeover?.(() => {}) },
        createSurfaces() { throw new Error('surface allocation failed') },
        collectDefaultUniforms() { return {} },
        recreateTextures() {},
        initAsyncEffects() {},
        resetSceneVolumeAtlasWarnings() {},
        dispose() { disposed = true }
    }

    const midiState = { marker: 'midi' }
    const audioState = { marker: 'audio' }
    renderer._midiState = midiState
    renderer._audioState = audioState

    const replacement = {
        externalState: {},
        setMidiState(state) { replacement.externalState.midi = state },
        setAudioState(state) { replacement.externalState.audio = state },
        async compilePrograms(graph, takeover) { await takeover?.(() => {}) }
    }
    let handedOptions = null
    renderer._createRuntime = async (source, options) => {
        handedOptions = options
        return replacement
    }

    const logged = []
    const originalError = console.error
    console.error = (...args) => logged.push(args.join(' '))
    let result
    try {
        result = await renderer.compile(dsl)
    } finally {
        console.error = originalError
    }

    assert.ok(/Recompilation failed/.test(logged.join(' ')),
        `precondition: the recompile must have failed: ${logged.join(' ')}`)
    assert.strictEqual(result, replacement, 'the replacement pipeline is adopted')
    assert.strictEqual(renderer._pipeline, replacement, 'the renderer holds the replacement')
    assert.ok(disposed, 'precondition: the failed pipeline is disposed')

    assert.strictEqual(replacement.externalState.midi, midiState,
        'the replacement must receive the MIDI state, or every midi() binding pins at min')
    assert.strictEqual(replacement.externalState.audio, audioState,
        'the replacement must receive the audio state, or every audio() binding pins at min')

    assert.ok(handedOptions?.graph, 'the already-compiled graph must be handed through')
    assert.strictEqual(handedOptions.graph.source, dsl, 'and it must be this source\'s graph')
    assert.strictEqual(handedOptions.graph._isScene, true, 'and the scene graph it detected')
})

/**
 * A CanvasRenderer with no scene, wired to a recording pipeline. The 2D path
 * has no scene to wait for, so it must not be pushed behind a microtask.
 */
function flatHarness() {
    const order = []
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    renderer._isScene = false
    renderer._pipeline = {
        lastPassCount: 0,
        render() { order.push('pipeline') }
    }
    return { renderer, order }
}

await test('a 2D program still runs its pipeline synchronously in render()', async () => {
    // render() was synchronous before scene() existed, and hosts call it that
    // way: set a uniform, render one frame, read the canvas back. Awaiting the
    // scene hook on a program that has no scene defers the pipeline past a
    // microtask, so the readback that follows sees the previous frame.
    const { renderer, order } = flatHarness()
    const settled = renderer.render(0.5)
    assert.deepStrictEqual(order, ['pipeline'],
        'the pipeline must have run before render() returned')
    await settled
})

await test('a 2D program still runs its pipeline synchronously in the render loop', async () => {
    const { renderer, order } = flatHarness()
    const previousRAF = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 0
    renderer._isRunning = true
    renderer._loopStartTime = 0
    try {
        const frame = renderer._renderLoop(0)
        assert.deepStrictEqual(order, ['pipeline'],
            'the loop must draw in the rAF callback itself, not a microtask later')
        await frame
    } finally {
        renderer._isRunning = false
        globalThis.requestAnimationFrame = previousRAF
    }
})

for (const path of ['first', 'swap', 'replacement']) {
    await test('a refused scene keeps the accepted graph and camera on ' + path, async () => {
        const renderer = new CanvasRenderer({ width: 8, height: 8 })
        let discarded = 0
        const backend = {
            programs: new Map(), textures: new Map(), getName: () => 'WebGL2',
            createTexture(id, spec) { this.textures.set(id, spec) },
            destroyTexture(id) { this.textures.delete(id) },
            async compileProgram(id) {
                if (id === 'scene_mesh_gbuf') throw new Error('mesh rejected')
                this.programs.set(id, {})
            }
        }
        const running = path === 'first' ? null : Object.assign(recompileTarget(), {
            backend: path === 'swap' ? backend : { ...backend, async compileProgram(id) { this.programs.set(id, {}) } },
            graph: { passes: [], textures: new Map() },
            isCompiling: false,
            async compilePrograms(graph, takeover) { await takeover(() => {}) },
            restorePrograms() {},
            dispose() { assert.fail('accepted pipeline disposed') }
        })
        if (path === 'replacement') running.createSurfaces = undefined
        renderer._pipeline = running
        renderer._createRuntime = async () => ({
            backend, graph: { passes: [], textures: new Map() },
            dispose() { discarded++ }
        })
        const previous = running?.graph
        renderer.camera = { fov: 47 }
        renderer._frameCount = 12
        const controls = renderer._uniformBindings
        const dsl = 'search synth\nscene(camera(fov: 30), mesh("box")).write(o0)\nrender(o0)'
        await assert.rejects(renderer.compile(dsl), /mesh rejected/)
        assert.strictEqual(renderer._pipeline, running)
        assert.strictEqual(running?.graph, previous)
        assert.strictEqual(renderer._uniformBindings, controls)
        assert.strictEqual(renderer._frameCount, 12)
        assert.strictEqual(renderer.camera.fov, 47)
        assert.strictEqual(renderer._isScene, false)
        assert.strictEqual(renderer._sceneRenderer, null)
        assert.strictEqual(backend.textures.size, 0)
        assert.strictEqual(backend.programs.size, 0)
        assert.strictEqual(discarded, path === 'swap' ? 0 : 1)
    })
}

await test('loss of the first device supersedes its compile error', async () => {
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    renderer._createRuntime = async () => {
        renderer._advanceLifecycle({ backendLost: true })
        throw new Error('context lost')
    }
    assert.strictEqual(await renderer.compile('search synth\nrender(o0)'), null)
    assert.strictEqual(renderer._pipeline, null)
})

await test('a staged scene retires the program in use at install time', async () => {
    const retired = []
    const backend = {
        programs: new Map([['lighting', 'first']]),
        async buildProgram() { return 'candidate' },
        recycleProgram(program) { retired.push(program) }
    }
    const staged = await Pipeline.prototype.preparePrograms.call({ backend }, new Map([['lighting', {}]]))
    backend.programs.set('lighting', 'live edit')
    staged.install(true)
    staged.discard()
    assert.deepStrictEqual(retired, ['live edit'])
    assert.strictEqual(backend.programs.get('lighting'), 'candidate')

    backend.buildProgram = async () => 'superseded'
    const stale = await Pipeline.prototype.preparePrograms.call({ backend }, new Map([['lighting', {}]]))
    stale.discard(true)
    stale.discard()
    assert.deepStrictEqual(retired, ['live edit', 'superseded'])
    assert.strictEqual(backend.programs.get('lighting'), 'candidate')
})

await test('Canvas reserves and restages the whole ordered layout without replacing the accepted frame', async () => {
    const discarded = []
    const recycled = []
    let rejectBend = false
    const backend = {
        programs: new Map(), textures: new Map(), getName: () => 'WebGL2',
        createTexture() {}, destroyTexture() {},
        async buildProgram(id) {
            if (rejectBend && id.endsWith('_deform_bend')) throw new Error('bend failed')
            return { id }
        },
        discardBuild(program) { discarded.push(program.id) },
        recycleProgram(program) { recycled.push(program.id) }
    }
    const canvas = new CanvasRenderer({ width: 8, height: 8 })
    canvas._createRuntime = async (_, { graph }) => ({
        backend, graph, width: 8, height: 8, preparePrograms: Pipeline.prototype.preparePrograms
    })
    const live = await canvas.compile('search synth\nscene(mesh("box")).write(o0)\nrender(o0)')
    const renderer = canvas.sceneRenderer
    const tree = canvas.sceneTree
    const clock = canvas._clock
    const programs = new Map(backend.programs)
    const source = `search synth
scene(replicate(copies: 3, mesh("plane").material(surface(o1)).deform(mode: "bend", strength: 1))).write(o0)
scene(replicate(copies: 2, mesh("box").deform(mode: "wave", strength: 1))).write(o1)
render(o0)`
    const prepared = await canvas._prepareSceneState(compileGraph(source))
    const stage = canvas._sceneResourcePlan(renderer, prepared)
    const layouts = () => prepared.draws.map(({ tree }) => tree.getMeshNodes()[0].instances)
    const copies = layouts()
    assert.deepStrictEqual(copies.map(list => list.length), [2, 3])

    rejectBend = true
    await assert.rejects(stage(), /bend failed/)
    assert.ok(discarded.some(id => id.endsWith('_deform_wave')))
    assert.deepStrictEqual(backend.programs, programs)
    rejectBend = false
    const stale = await stage()
    assert.ok(stale.current())
    const edit = await canvas._prepareSceneState(compileGraph(
        'search synth\nscene(mesh("box").deform(mode: "twist", strength: 1)).write(o0)'))
    const change = await canvas._sceneResourcePlan(renderer, edit)()
    change.install()
    assert.strictEqual(stale.current(), false)
    stale.discard(true)
    for (const suffix of ['_deform_wave', '_deform_bend']) {
        assert.strictEqual(recycled.filter(id => id.endsWith(suffix)).length, 1)
    }
    const rebuilt = await stage()
    assert.ok(rebuilt.current())
    layouts().forEach((list, i) => assert.strictEqual(list, copies[i]))
    const revision = renderer._programRevision
    rebuilt.install()
    assert.strictEqual(renderer._programRevision, revision + 1)
    for (const mode of ['wave', 'bend', 'twist']) {
        assert.ok([...backend.programs.keys()].some(id => id.endsWith('_deform_' + mode)))
    }
    assert.strictEqual(canvas._pipeline, live)
    assert.strictEqual(canvas.sceneTree, tree)
    assert.strictEqual(canvas._clock, clock)
    assert.strictEqual(canvas.sceneRenderer, renderer)
})

const orderedSource = `search synth
scene(mesh("plane").material(surface(o1))).write(o0)
scene(camera(fov: smooth(45, tau: 0, _id: "zoom") + time), mesh("box", pos: [time, 0, 0])).write(o1)
render(o0)`

async function orderedCanvas(source = orderedSource, options) {
    const canvas = new CanvasRenderer({ width: 8, height: 8 })
    const draws = []
    const submissions = []
    const backend = Object.assign(new Backend(null), {
        getName: () => 'WebGL2',
        moveTexture: WebGPUBackend.prototype.moveTexture,
        createTexture(id, spec) { this.textures.set(id, { id, ...spec }) },
        destroyTexture(id) { this.textures.delete(id) },
        async init() {}, async compileProgram() {}, async buildProgram(id) { return { id } },
        beginFrame() {}, endFrame() {}, abortFrame() {}, clearTexture() {}, executePass() {},
        uploadDataTexture(id, width, height) {
            if (!this.textures.has(id)) this.createTexture(id, { width, height, format: 'rgba32f' })
        },
        uploadMeshData(id) {
            for (const field of ['positions', 'normals', 'uvs']) {
                const key = `global_${id}_${field}`
                this.textures.set(key, { id: key })
            }
            return { success: true }
        }
    })
    canvas._createRuntime = async (_, { graph, viewContext }) => {
        const pipeline = new Pipeline(graph, backend)
        pipeline.viewContext = viewContext
        await pipeline.init(8, 8)
        pipeline.sinkManager.submit = id => submissions.push(id)
        return pipeline
    }
    const pipeline = await canvas.compile(source, options)
    const sequence = canvas._sceneSequence
    const scenes = canvas.sceneRenderer
    const render = scenes.render.bind(scenes)
    scenes.render = (...args) => {
        draws.push(sequence.draws.findIndex(state => state.tree === args[0]))
        return render(...args)
    }
    return { canvas, pipeline, backend, sequence, draws, submissions }
}

await test('ordered volume and forward draws use the local projection and light on each tile', async () => {
    const ortho = `scene(ssao: 0, reflections: 0,
        group(pos: [2, 0, 0],
            camera(projection: "orthographic", height: 6, pos: [0, 0, 5], target: [0, 0, 0], near: 1, far: 21),
            light(type: "point", pos: [1, 1, 2])),
        fog(mode: "exp", density: 0.5), volume(vol0, mode: "smooth"),
        mesh("box").material(solid(color: [1, 0, 0]).blend(mode: "alpha", opacity: 0.5))).write(o1)`
    const perspective = `scene(ssao: 0, reflections: 0, mesh("box"), volume(vol1, mode: "voxel"),
        mesh("plane").material(solid(color: [1, 1, 0]).blend(mode: "add", opacity: 0.25))).write(o0)`
    const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} != ${b}`)
    for (const order of [[ortho, perspective], [perspective, ortho]]) {
        const { canvas, backend } = await orderedCanvas(['search synth', ...order, 'render(o0)'].join('\n'))
        for (const x of [8, 0, null]) {
            if (x === null) canvas.clearTileRegion()
            else canvas.setTileRegion({ offset: [x, 0], fullResolution: [16, 8] })
            let index = 0
            const phases = []
            backend.executePass = ({ id, uniforms: u, inputs, program }) => {
                const flat = order[index] === ortho
                if (id === 'scene_gbuf_pass' && inputs.u_volumeAtlas) {
                    phases.push('volume')
                    assert.strictEqual(inputs.u_volumeAtlas, flat ? 'global_vol0' : 'global_vol1')
                    assert.strictEqual(u.u_mode, flat ? 0 : 1)
                    assert.deepStrictEqual([...u.u_rayRect], [x ?? 0, 0, x === null ? 8 : 16, 8])
                    close(u.u_rayHalf[1], flat ? 3 : Math.tan(Math.PI / 6))
                    close(u.u_rayHalf[0], u.u_rayHalf[1] * (x === null ? 1 : 2))
                } else if (id === 'scene_lighting') {
                    phases.push('lighting')
                    assert.deepStrictEqual([...u.u_cameraPos], [flat ? 2 : 0, 0, 5])
                    assert.deepStrictEqual([...u.u_orthoView], [0, 0, flat ? 1 : 0])
                    assert.deepStrictEqual([...u['u_lights[0].position']], flat ? [3, 1, 2] : [0, 0, 0])
                    assert.strictEqual(u.u_fogMode, flat ? 2 : 0)
                    return
                } else if (id === 'scene_forward') {
                    phases.push('forward')
                    assert.match(program, flat ? /^scene_forward_alpha/ : /^scene_forward_add/)
                    index++
                } else return
                const p = u.u_projectionMatrix
                close(u.u_viewMatrix[12], flat ? -2 : 0)
                close(p[15], flat ? 1 : 0)
                close(p[10], flat ? -0.1 : -1.1)
                close(p[14], flat ? -1.1 : -2.1)
                const shift = x === null ? 0 : x / 4 - 1
                close(p[flat ? 12 : 8], flat ? -shift : shift)
            }
            await canvas.render(0.5)
            assert.deepStrictEqual(phases, ['volume', 'lighting', 'forward', 'volume', 'lighting', 'forward'])
        }
        await canvas.dispose()
    }
})

await test('ordered probes capture every face unfogged without inheriting the other environment', async () => {
    const { canvas, backend, pipeline } = await orderedCanvas(`search synth
scene(reflections: 1, reflectionProbe: [1, 3, 0], reflectionProbeSize: 32,
    environment(previous(o0), intensity: 0.75), fog(mode: "exp"), mesh("box")).write(o1)
scene(reflections: 1, reflectionProbe: [0, 2, 0], reflectionProbeSize: 32, mesh("plane")).write(o0)
render(o0)`)
    backend.createCubeTexture = (id, spec) => backend.createTexture(id, spec)
    backend.generateSceneSpecularMipmaps = () => {}
    const copies = []
    backend.copyTexture = (source, target) => copies.push([source, target])
    for (const time of [0.25, 0.5]) {
        const prior = pipeline.surfaces.get('o0').read
        let draw = 0, face = 0
        backend.executePass = ({ id, uniforms: u, inputs }) => {
            const capture = id.startsWith('scene_probe_lighting_face_')
            if (!capture && id !== 'scene_lighting') return
            assert.strictEqual(u.u_probeCapture, Number(capture))
            assert.strictEqual(u.u_probeEnabled, Number(!capture))
            assert.strictEqual(u.u_fogMode, !capture && draw === 0 ? 2 : 0)
            assert.strictEqual(u.u_envIntensity, draw === 0 ? 0.75 : 0)
            assert.strictEqual(inputs.u_envTexture, draw === 0 ? 'scene_environment_filtered' : 'scene_albedo_fallback')
            if (capture) {
                assert.strictEqual(id, `scene_probe_lighting_face_${face++}`)
                assert.deepStrictEqual([...u.u_cameraPos], draw === 0 ? [1, 3, 0] : [0, 2, 0])
            } else {
                assert.strictEqual(face, 6)
                face = 0
                draw++
            }
        }
        await canvas.render(time)
        assert.strictEqual(draw, 2)
        assert.deepStrictEqual(copies.splice(0), [[prior, 'scene_environment_filtered']])
    }
    await canvas.dispose()
})

await test('alternating shadow layouts reuse each depth format and release both on resize and disposal', async () => {
    const lit = 'scene(gi(mode: "full"), light(), mesh("box")).write(o1)'
    const shadow = 'scene(light(shadow: true), mesh("box")).write(o0)'
    for (const pair of [[lit, shadow], [shadow, lit]]) {
        const { canvas, backend } = await orderedCanvas(['search synth', ...pair, 'render(o0)'].join('\n'))
        const depths = ['scene_gbuf_depth', 'scene_planar_gbuf_depth']
        const snapshots = []
        const shadowBindings = []
        backend.executePass = pass => {
            if (pass.id === 'scene_gbuf_pass') snapshots.push(depths.map(id => backend.textures.get(id)))
            if (pass.id === 'scene_lighting') shadowBindings.push(Object.hasOwn(pass.uniforms, 'u_shadowLights'))
        }
        await canvas.render(0.25)
        await canvas.render(0.5)
        assert.strictEqual(snapshots.length, 4)
        assert.deepStrictEqual(shadowBindings, [...pair, ...pair].map(draw => draw === shadow))
        for (const [i, draw] of pair.entries()) {
            for (const [j, tex] of snapshots[i].entries()) {
                assert.strictEqual(tex.format, draw === shadow ? 'rg32f' : 'r32f')
                assert.strictEqual(snapshots[i + 2][j], tex)
            }
        }
        canvas.resize(16, 16)
        const released = () => {
            const live = new Set(backend.textures.values())
            assert.ok(snapshots.flat().every(tex => !live.has(tex)))
        }
        released()
        await canvas.render(0.75)
        assert.strictEqual(snapshots.length, 6)
        assert.ok(snapshots.slice(4).flat().every(tex => tex.width === 16 && tex.height === 16))
        canvas.dispose()
        released()
    }
})

await test('ordered shadowed scenes filter this frame and sample the marked material from the previous frame', async () => {
    await registerCatalogEffect(fileURLToPath(new URL('../../', import.meta.url)), 'filter/invert')
    const fragment = readFileSync(new URL('../effects/filter/invert/glsl/inv.glsl', import.meta.url), 'utf8')
    const light = 'gi(mode: "full"), light(type: "directional", dir: [0, -1, -1], shadow: true)'
    const producer = `scene(${light}, mesh("box", pos: [time, 0, 0])).write(o1)`
    const filter = 'read(o1).invert().write(o2)'
    const consumer = `scene(${light}, mesh("plane").material(surface(o2)),
        mesh("box").material(surface(previous(o2)))).write(o0)`
    for (const lines of [[producer, filter, consumer], [consumer, filter, producer]]) {
        const source = ['search synth, filter', ...lines, 'render(o0)'].join('\n')
        const invert = compile(source).plans.flatMap(plan => plan.chain).find(step => step.op === 'filter.invert')
        const shaderOverrides = { [invert.temp]: { inv: { fragment } } }
        const { canvas, pipeline, backend, draws, submissions } = await orderedCanvas(source, { shaderOverrides })
        const renderer = canvas.sceneRenderer
        const revision = renderer._programRevision
        assert.strictEqual(renderer._gi.mode, 'full')
        const samples = new Map()
        let filtered, traces = 0, shadows = 0
        backend.executePass = (pass, state) => {
            if (pass.effectKey === 'filter.invert') filtered = pass.outputs.fragColor
            if (pass.outputs?.color === 'global_o2') assert.strictEqual(pass.inputs.src, filtered)
            if (pass.id === 'scene_world_trace_pass') traces++
            if (pass.program.startsWith('scene_shadow_')) shadows++
            if (pass.id === 'scene_gbuf_pass' && pass.inputs.u_albedoTexture) {
                const key = pass.inputs.u_albedoTexture.slice('global_'.length)
                samples.set(key, state.surfaces[key])
            }
        }
        for (const [index, time] of [0.25, 0.5, 0.25].entries()) {
            const prior = pipeline.getOutput('o2')
            if (index === 2) {
                assert.strictEqual(pipeline.lastTime, 0.5)
                canvas.syncTime(time)
                assert.strictEqual(pipeline.lastTime, time)
                assert.strictEqual(pipeline.frameIndex, index)
                assert.strictEqual(pipeline.getOutput('o2'), prior)
            }
            samples.clear()
            filtered = null
            traces = shadows = 0
            await canvas.render(time)
            assert.ok(filtered)
            const current = pipeline.getOutput('o2')
            assert.ok(current && prior && prior !== current)
            assert.strictEqual(samples.get('o2'), current)
            assert.strictEqual(samples.get(surfaceBindingKey('o2', true)), prior)
            assert.strictEqual(traces, 2)
            assert.ok(shadows > 0)
            assert.strictEqual(renderer._programRevision, revision)
        }
        assert.deepStrictEqual(draws, [0, 1, 0, 1, 0, 1])
        assert.strictEqual(submissions.length, 3)
        canvas.dispose()
    }
})

await test('accepted ordered draws share one clock and one submission per capture or loop frame', async () => {
    const { canvas, pipeline, sequence, draws, submissions } = await orderedCanvas()
    assert.strictEqual(canvas.sceneTree, null)
    assert.strictEqual(sequence.graph, pipeline.graph)
    assert.strictEqual(canvas._clock, sequence.clock)
    const signals = []
    for (const { bindings } of sequence.draws) {
        const clock = bindings.signalClock
        for (const method of ['setLoopDuration', 'seek']) {
            const call = clock[method].bind(clock)
            clock[method] = value => { signals.push([method, value]); call(value) }
        }
    }
    canvas.setLoopDuration(4)
    canvas.syncTime(0.25)
    assert.deepStrictEqual(signals, [['setLoopDuration', 4], ['setLoopDuration', 4], ['seek', 0.25], ['seek', 0.25]])
    const seen = []
    canvas._onFrame = count => seen.push(count)
    await canvas.render(0.25)
    assert.deepStrictEqual(draws, [0, 1])
    assert.strictEqual(submissions.length, 1)
    assert.strictEqual(canvas.camera.fov, 45.25)
    const raf = globalThis.requestAnimationFrame
    try {
        globalThis.requestAnimationFrame = () => 0
        canvas._isRunning = true
        canvas._loopStartTime = 0
        await canvas._renderLoop(2000)
        assert.strictEqual(canvas.camera.fov, 45.5)
        assert.deepStrictEqual(seen, [2])
        assert.strictEqual(canvas.getFrameTimeStats().count, 1)
    } finally {
        canvas._isRunning = false
        canvas._animationFrameId = null
        globalThis.requestAnimationFrame = raf
    }
    assert.deepStrictEqual(draws, [0, 1, 0, 1])
    assert.strictEqual(submissions.length, 2)
    assert.strictEqual(sequence.clock.frame, 2)
    assert.strictEqual(pipeline.frameIndex, 2)
    assert.strictEqual(canvas._frameCount, 2)
    assert.strictEqual(canvas._lastPassCount, pipeline.lastPassCount)
    await Promise.all([canvas.render(0.6), canvas.render(0.7)])
    assert.deepStrictEqual(draws.slice(4), [0, 1, 0, 1])
    assert.strictEqual(submissions.length, 4)
    canvas.dispose()
    assert.strictEqual(canvas._sceneSequence, null)
    assert.strictEqual(canvas._clock, null)
    assert.strictEqual(await canvas._renderPreparedScenes(sequence, 1, 0.1), false)
})

await test('an interrupted frame and a rejected swap retain the ordered state until a single scene takes over', async () => {
    const { canvas, backend, pipeline, sequence, draws, submissions } = await orderedCanvas()
    await canvas.render(0.25)
    const view = () => [canvas.camera.fov, canvas._view.fov, ...pipeline.globalUniforms.projectionMatrix, sequence.clock.frame,
        canvas._frameCount, canvas._lastPassCount, submissions.length, sequence.draws[0].tree.signalPhase]
    const before = view()
    const scenes = canvas.sceneRenderer
    const render = scenes.render
    scenes.render = async (...args) => {
        await render(...args)
        if (args[0] === sequence.draws[1].tree) pipeline.cancelSceneSplit()
    }
    await canvas.render(0.5)
    assert.deepStrictEqual(view(), before)
    assert.strictEqual(canvas._sceneRenderPending, null)
    scenes.render = render
    const candidate = orderedSource.replace('mesh("plane")', 'mesh("plane").deform(mode: "bend", strength: 1)')
    const build = backend.buildProgram
    backend.buildProgram = async id => {
        if (id.endsWith('_deform_bend')) throw new Error('failed replacement')
        return build(id)
    }
    await assert.rejects(canvas._installGraph(candidate, compileGraph(candidate)), /failed replacement/)
    assert.strictEqual(canvas._sceneSequence, sequence)
    assert.strictEqual(pipeline.graph, sequence.graph)
    assert.deepStrictEqual(view(), before)
    backend.buildProgram = build
    await canvas.render(0.75)
    assert.strictEqual(submissions.length, 2)
    assert.strictEqual(await canvas.compile('search synth\nscene(mesh("box")).write(o0)\nrender(o0)'), pipeline)
    assert.strictEqual(canvas._sceneSequence, null)
    assert.ok(canvas.sceneTree)
    assert.notStrictEqual(canvas._clock, sequence.clock)
    assert.strictEqual(await canvas._renderPreparedScenes(sequence, 1, 0.1), false)
    await canvas.render(0.5)
    assert.strictEqual(submissions.length, 3)
    assert.strictEqual(draws.at(-1), -1)
    const simulation = 'search synth\nread(o2).write(o3)\nscene(mesh("box")).write(o0)\nread(o3).write(o2)\nrender(o0)'
    assert.strictEqual(await canvas.compile(simulation), pipeline)
    assert.ok(pipeline.hasSimulation)
    const count = draws.length
    await canvas.render(0.6)
    assert.strictEqual(submissions.length, 4)
    assert.strictEqual(draws.length, count + 1)
    assert.strictEqual(canvas._sceneSequence, null)
    canvas.dispose()
})

await test('a stopped ordered loop cannot finish the abandoned draw or change telemetry', async () => {
    const { canvas, pipeline, sequence, submissions } = await orderedCanvas()
    await canvas.render(0.25)
    const raf = globalThis.requestAnimationFrame
    const scenes = canvas.sceneRenderer
    const render = scenes.render
    scenes.render = async (...args) => {
        await render(...args)
        canvas.stop()
    }
    try {
        globalThis.requestAnimationFrame = () => null
        canvas._isRunning = true
        canvas._loopStartTime = 0
        await canvas._renderLoop(5000)
        assert.strictEqual(canvas._isRunning, false)
        assert.strictEqual(canvas._sceneRenderPending, null)
        assert.strictEqual(pipeline._sceneSplit, null)
        assert.strictEqual(canvas.getFrameTimeStats().count, 0)
        assert.strictEqual(canvas._frameCount, 1)
        assert.strictEqual(canvas.camera.fov, 45.25)
        assert.strictEqual(canvas._view.fov, 45.25)
        assert.strictEqual(sequence.clock.frame, 1)
        assert.strictEqual(submissions.length, 1)
    } finally {
        globalThis.requestAnimationFrame = raf
        canvas.dispose()
    }
})

await test('a new ordered graph replaces both trees together and expires the previous sequence', async () => {
    const { canvas, pipeline, sequence, submissions } = await orderedCanvas()
    await canvas.render(0.25)
    const source = orderedSource.replace('smooth(45', 'smooth(52')
    const next = compileGraph(source)
    assert.strictEqual(await canvas._installGraph(source, next), pipeline)
    assert.strictEqual(canvas._sceneSequence.graph, next)
    assert.strictEqual(canvas._clock.frame, 0)
    assert.notStrictEqual(canvas._clock, sequence.clock)
    for (const [index, state] of canvas._sceneSequence.draws.entries()) {
        assert.strictEqual(state.draw, next.sceneDraws[index])
        assert.notStrictEqual(state.tree, sequence.draws[index].tree)
        assert.notStrictEqual(state.bindings, sequence.draws[index].bindings)
    }
    assert.strictEqual(await canvas._renderPreparedScenes(sequence, 100, 0.1), false)
    await canvas.render(0.5)
    assert.strictEqual(canvas.camera.fov, 52.5)
    assert.strictEqual(submissions.length, 2)
    assert.strictEqual(canvas._frameCount, 1)
    canvas.dispose()
})

await test('a same-backend swap retains the filtered environment across an interrupted sequence and retry', async () => {
    const { canvas, backend, pipeline, submissions } = await orderedCanvas()
    const refreshed = []
    backend.copyTexture = (_, target) => refreshed.push(backend.textures.get(target))
    backend.generateSceneSpecularMipmaps = () => {}
    const scenes = canvas.sceneRenderer
    const source = orderedSource.replace('scene(mesh("plane")', 'scene(environment(o1), mesh("plane")')
    assert.strictEqual(await canvas._installGraph(source, compileGraph(source)), pipeline)
    assert.strictEqual(canvas.sceneRenderer, scenes)
    await canvas.render(0.25)
    const filtered = backend.textures.get('scene_environment_filtered')
    assert.ok(filtered)

    const render = scenes.render
    scenes.render = async (...args) => {
        await render(...args)
        if (args[0] === canvas._sceneSequence.draws[0].tree) pipeline.cancelSceneSplit()
    }
    await canvas.render(0.5)
    assert.strictEqual(submissions.length, 1)
    scenes.render = render
    await canvas.render(0.5)
    assert.strictEqual(submissions.length, 2)
    assert.strictEqual(backend.textures.get('scene_environment_filtered'), filtered)
    assert.deepStrictEqual(refreshed, [filtered, filtered])
    canvas.dispose()
    assert.ok(!backend.textures.has('scene_environment_filtered'))
})

await test('a stale ordered graph cannot take ownership of a live sequence', async () => {
    const { canvas, backend, pipeline, sequence, submissions } = await orderedCanvas()
    await canvas.render(0.25)
    const candidate = orderedSource.replace('mesh("plane")', 'mesh("plane").deform(mode: "wave", strength: 1)')
    backend.buildProgram = async id => {
        if (id.endsWith('_deform_wave')) canvas._advanceLifecycle()
        return { id }
    }
    assert.strictEqual(await canvas._installGraph(candidate, compileGraph(candidate)), null)
    assert.strictEqual(canvas._sceneSequence, sequence)
    assert.strictEqual(pipeline.graph, sequence.graph)
    assert.strictEqual(canvas._clock, sequence.clock)
    assert.strictEqual(submissions.length, 1)
    assert.strictEqual(await canvas._renderPreparedScenes(sequence, 1, 0.1), false)
    canvas.dispose()
})

await test('a same-backend scene recompile releases the cached geometry', async () => {
    // The renderer is reused whenever the backend is unchanged, and its
    // geometry cache is keyed by mesh params, so editing mesh("sphere",
    // segments: N) live must release the previous upload rather than strand it.
    const backend = { type: 'fake' }
    const pipeline = Object.assign(recompileTarget(), {
        backend,
        isCompiling: false,
        async compilePrograms(graph, takeover) { await takeover?.(() => {}) },
        setMidiState() {},
        setAudioState() {}
    })
    const events = []
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    renderer._pipeline = pipeline
    renderer._isScene = true
    let revision = 0
    renderer._sceneRenderer = {
        backend,
        async prepare() {
            const prepared = revision
            return {
                current: () => prepared === revision,
                discard(recycle) { events.push((recycle ? 'recycle ' : 'discard ') + prepared) },
                install() { events.push('install ' + prepared) }
            }
        },
        releaseGeometry(next) { events.push('release', next === renderer.sceneTree) },
        dispose() { events.push('dispose') }
    }
    // The first render completes while the candidate builds. A queued export
    // takes its slot before the compile continuation, then changes a variant.
    renderer._waitForSimRenderQueue = async () => {
        let finish
        renderer._sceneRenderPending = new Promise(resolve => { finish = resolve })
        renderer._sceneRenderPending.then(() => {
            renderer._sceneRenderPending = Promise.resolve().then(() => {
                revision++
                events.push('export')
                renderer._sceneRenderPending = null
            })
        })
        setTimeout(finish, 0)
    }

    const result = await renderer.compile(
        'search synth\nscene(camera(fov: 60), mesh("sphere", segments: 12)).write(o0)\nrender(o0)')

    assert.strictEqual(result, pipeline, 'compile returns the reused pipeline')
    assert.deepStrictEqual(events, ['export', 'recycle 0', 'install 1', 'release', true],
        'the reused renderer releases its geometry once, after the in-flight render, and is not disposed')
    assert.ok(renderer.sceneTree, 'the new tree is in place')
})

await test('the 2D frame-time telemetry survives the scene work', async () => {
    // getFrameTimeStats()/lastRenderTime/resetFrameTimeStats() are public and
    // read by downstream hosts; the render loop must keep feeding them.
    const renderer = new CanvasRenderer({ width: 8, height: 8 })
    assert.deepStrictEqual(renderer.getFrameTimeStats(),
        { mean: 0, std: 0, min: 0, max: 0, count: 0 }, 'empty stats before any frame')
    renderer._pipeline = { render() {}, lastPassCount: 1 }
    renderer._isRunning = true
    const previousRAF = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 0
    try {
        await renderer._renderLoop(0)
        await renderer._renderLoop(16)
    } finally {
        renderer._isRunning = false
        globalThis.requestAnimationFrame = previousRAF
    }
    const stats = renderer.getFrameTimeStats()
    assert.strictEqual(stats.count, 2, 'two frames were timed')
    assert.ok(stats.mean >= 0 && Number.isFinite(stats.mean), 'mean is a finite duration')
    assert.ok(Number.isFinite(renderer.lastRenderTime), 'lastRenderTime is a finite duration')
    renderer.resetFrameTimeStats()
    assert.strictEqual(renderer.getFrameTimeStats().count, 0, 'reset clears the buffer')
    assert.strictEqual(renderer.lastRenderTime, 0, 'reset clears lastRenderTime')
})

await test('a resize during scene initialization also sizes the lighting targets', async () => {
    const renderer = new CanvasRenderer({ width: 64, height: 36 })
    const sizes = new Map()
    const backend = {
        programs: new Map(), textures: new Map(), getName: () => 'WebGL2',
        createTexture(id, { width, height }) { sizes.set(id, [width, height]) },
        destroyTexture(id) { sizes.delete(id) },
        async compileProgram() {
            if (sizes.get('scene_lit_color')?.[0] === 64) renderer.resize(80, 45)
        }
    }
    renderer._createRuntime = async () => ({
        backend, graph: { passes: [], textures: new Map(), mediaSteps: [] },
        resize() {}, setTileRegion() {}, clearTileRegion() {}
    })
    await renderer.compile('search synth\nscene(mesh("box")).write(o0)\nrender(o0)')
    assert.deepStrictEqual(sizes.get('scene_lit_color'), [80, 45])
})

console.log(`\nScene integration: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
