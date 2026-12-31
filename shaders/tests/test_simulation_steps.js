/**
 * The fixed-step simulation clock in the real Pipeline, on a mock backend:
 * which passes step, the uniforms of a step, renders with no due step, the
 * surface bindings after a render, starts after a resize, cube captures,
 * resets, edit marks and the scene split. A graph without state renders as it
 * did before the clock.
 */

import assert from 'node:assert/strict'
import { Pipeline } from '../src/runtime/pipeline.js'
import { Backend } from '../src/runtime/backend.js'

class MockBackend extends Backend {
    constructor() {
        super(null)
        this.log = []
        this.cleared = []
    }
    async init() {}
    createTexture(id, spec) {
        this.textures.set(id, { id, width: spec.width, height: spec.height, format: spec.format })
        return this.textures.get(id)
    }
    destroyTexture(id) { this.textures.delete(id) }
    async buildProgram(id) { return { handle: id } }
    executePass(pass, state) {
        const g = state.globalUniforms
        const bindings = {}
        for (const id of Object.values(pass.outputs || {})) {
            if (typeof id === 'string' && id.startsWith('global_')) {
                const name = id.slice('global_'.length)
                bindings[name] = { read: state.surfaces[name]?.id, write: state.writeSurfaces[name] }
            }
        }
        this.log.push({ kind: 'pass', id: pass.id, time: g.time, deltaTime: g.deltaTime, frame: g.frame, bindings })
    }
    beginFrame() { this.log.push({ kind: 'begin' }) }
    endFrame() { this.log.push({ kind: 'end' }) }
    resize() {}
    clearTexture(id) { this.cleared.push(id) }
    async readPixels() { return { width: 1, height: 1, data: new Uint8Array(4) } }
    getName() { return 'Mock' }
    static isAvailable() { return true }
}

const screen = { width: 'screen', height: 'screen', format: 'rgba16f' }
const programs = names => Object.fromEntries(names.map(name => [name, { fragment: 'void main() {}' }]))

// Effect state: a node-local feedback texture, as synth/roll keeps.
const effectState = () => ({
    passes: [
        { id: 'scroll', program: 'p', inputs: { fb: 'node_0__rollFb' }, outputs: { c: 'node_0_out' } },
        { id: 'copy', program: 'p', inputs: { s: 'node_0_out' }, outputs: { c: 'node_0__rollFb' } },
        { id: 'blit', program: 'p', inputs: { s: 'node_0_out' }, outputs: { c: 'global_o0' } },
    ],
    textures: new Map([['node_0__rollFb', screen], ['node_0_out', screen]]),
    programs: programs(['p']),
    renderSurface: 'o0',
})

// Shared ping-pong state fed by a stateless producer, as particles are.
const sharedState = () => ({
    passes: [
        { id: 'noise', program: 'p', inputs: {}, outputs: { c: 'node_0_out' } },
        { id: 'physics', program: 'p', inputs: { xyz: 'global_xyz', src: 'node_0_out' }, outputs: { c: 'global_xyz' } },
        { id: 'draw', program: 'p', inputs: { xyz: 'global_xyz' }, outputs: { c: 'global_o0' } },
    ],
    textures: new Map([['node_0_out', screen], ['global_xyz', { width: 8, height: 8, format: 'rgba32f' }]]),
    programs: programs(['p']),
    renderSurface: 'o0',
})

async function pipelineFor(graph, loopDuration = 10) {
    const backend = new MockBackend()
    const pipeline = new Pipeline(graph, backend)
    pipeline.setLoopDuration(loopDuration)
    await pipeline.init(16, 16)
    return { pipeline, backend }
}

const passesRun = (backend, id) => backend.log.filter(entry => entry.kind === 'pass' && (!id || entry.id === id))

const tests = []
const test = (name, fn) => tests.push({ name, fn })

test('live motion blur blends displayed frames without replaying Black Millet for missed ticks', async () => {
    const { CanvasRenderer, compileGraph, instantiatePortableEffect, mergeIntoEnums, registerStarterOps } = await import('../src/index.js')
    const { CATALOG_CONTEXT } = await import('../src/portable/instantiate.js')
    const { EFFECTS_ROOT, readDefinitionJson } = await import('../../scripts/lib/portable-catalog.mjs')
    const renderer = new CanvasRenderer()
    for (const [namespace, name] of [['scenery', 'blackMillet'], ['filter', 'motionBlur'], ['filter', 'feedback']]) {
        const pkg = readDefinitionJson(`${EFFECTS_ROOT}/${namespace}/${name}`, { catalog: true })
        assert.deepEqual(pkg.diagnostics, [])
        const instance = instantiatePortableEffect(pkg, { registrationContext: CATALOG_CONTEXT })
        const effect = { namespace, name, instance }
        await mergeIntoEnums(renderer.registerEffectWithRuntime(effect))
        if (pkg.definition.starter) registerStarterOps([name, `${namespace}.${name}`])
    }
    const { blackMilletMotionBlur: source } = await import('./helpers/motion-blur.mjs')
    const graph = compileGraph(source)
    const { pipeline, backend } = await pipelineFor(graph)
    pipeline.setLoopRunning(true)
    pipeline.render(0)
    backend.log = []
    pipeline.render(4 / 600)
    const calls = passesRun(backend)
    assert.deepEqual(calls.map(p => p.id), graph.passes.map(p => p.id), 'one full chain per displayed frame')
    assert.equal(calls[0].time, 4 / 600)
    assert.equal(calls[0].frame, 1)
    backend.log = []
    pipeline.render(4 / 600)
    assert.equal(passesRun(backend, calls[0].id).length, 0)
    pipeline.setLoopRunning(false)
    pipeline.render(8 / 600)
    assert.deepEqual(passesRun(backend, calls[0].id).map(p => p.frame), [2, 3, 4, 5])

    const feedback = source.replace(/\.motionBlur\(.*\)/, '.feedback()')
    const other = await pipelineFor(compileGraph(feedback))
    other.pipeline.setLoopRunning(true)
    other.pipeline.render(0)
    other.pipeline.render(2 / 600)
    other.backend.log = []
    other.pipeline.render(6 / 600)
    assert.equal(passesRun(other.backend, calls[0].id).length, 1, 'growing feedback backlog')
})

test('the step set holds state writers, readers before a write, and their producers', async () => {
    const sets = async graph => {
        const { pipeline } = await pipelineFor(graph)
        return { step: [...pipeline._simulation.stepPasses].sort(), state: [...pipeline._simulation.stateKeys].sort() }
    }
    assert.deepEqual(await sets(effectState()), { step: [0, 1], state: ['node_0__rollFb'] })
    assert.deepEqual(await sets(sharedState()), { step: [0, 1], state: ['global:xyz'] })
    // Program feedback: a chain reads o0 before it writes it.
    assert.deepEqual(await sets({
        passes: [
            { id: 'mix', program: 'p', inputs: { prev: 'global_o0' }, outputs: { c: 'node_0_out' } },
            { id: 'write', program: 'p', inputs: { s: 'node_0_out' }, outputs: { c: 'global_o0' } },
        ],
        textures: new Map([['node_0_out', screen]]), programs: programs(['p']), renderSurface: 'o0',
    }), { step: [0, 1], state: ['global:o0'] })
    // A conditional write is not definite, so its reader reads state.
    const conditionalWrite = () => ({
        passes: [
            { id: 'init', program: 'p', inputs: {}, outputs: { c: 'global_mem' }, conditions: { runIf: [{ uniform: 'frame', equals: 0 }] } },
            { id: 'show', program: 'p', inputs: { m: 'global_mem' }, outputs: { c: 'global_o0' } },
        ],
        textures: new Map(), programs: programs(['p']), renderSurface: 'o0',
    })
    assert.deepEqual(await sets(conditionalWrite()), { step: [0, 1], state: ['global:mem'] })
    // The state keeps its value on the steps where its writer does not run.
    {
        const { pipeline, backend } = await pipelineFor(conditionalWrite())
        const values = new Map()
        const shown = []
        backend.executePass = (pass, state) => {
            if (pass.id === 'init') values.set(state.writeSurfaces.mem, 7)
            if (pass.id === 'show') shown.push(values.get(state.surfaces.mem?.id) ?? 0)
        }
        for (const t of [0, 1 / 600, 2 / 600, 3 / 600]) pipeline.render(t)
        assert.deepEqual(shown, [7, 7, 7, 7], 'the reader of a state written only on frame 0 reads its value on every step')
    }
    // A tap that reads its history before the shift, and the producer of both.
    assert.deepEqual(await sets({
        passes: [
            { id: 'gen', program: 'p', inputs: {}, outputs: { c: 'node_a' } },
            { id: 'tap', program: 'p', inputs: { h: 'node_hist', a: 'node_a' }, outputs: { c: 'global_o0' } },
            { id: 'shift', program: 'p', inputs: { a: 'node_a' }, outputs: { c: 'node_hist' } },
        ],
        textures: new Map([['node_a', screen], ['node_hist', screen]]), programs: programs(['p']), renderSurface: 'o0',
    }), { step: [0, 1, 2], state: ['node_hist'] })
    // A viewport the size of its target, as a volume generator writes its atlas,
    // is a full write; a smaller viewport without a clear reads its target.
    const viewportGraph = viewport => ({
        passes: [
            { id: 'gen', program: 'p', inputs: {}, outputs: { c: 'node_vol' }, viewport },
            { id: 'show', program: 'p', inputs: { v: 'node_vol' }, outputs: { c: 'global_o0' } },
        ],
        textures: new Map([['node_vol', { width: 16, height: 256, format: 'rgba16f' }]]), programs: programs(['p']), renderSurface: 'o0',
    })
    assert.deepEqual(await sets(viewportGraph({ width: 16, height: 256 })), { step: [], state: [] })
    // The partial write is not definite, so its reader reads earlier content too.
    assert.deepEqual(await sets(viewportGraph({ width: 8, height: 256 })), { step: [0, 1], state: ['node_vol'] })
    assert.deepEqual(await sets(viewportGraph({ x: 4, width: 16, height: 256 })), { step: [0, 1], state: ['node_vol'] })
    // A write after a definite write is not state.
    assert.deepEqual(await sets({
        passes: [
            { id: 'clear', program: 'p', inputs: {}, outputs: { c: 'global_o1' } },
            { id: 'add', program: 'p', inputs: { s: 'global_o1' }, outputs: { c: 'global_o1' } },
            { id: 'blit', program: 'p', inputs: { s: 'global_o1' }, outputs: { c: 'global_o0' } },
        ],
        textures: new Map(), programs: programs(['p']), renderSurface: 'o0',
    }), { step: [], state: [] })
})

test('a draw pass that reads a surface between two step-set writes of it joins the step set', async () => {
    // noise -> o1, blur(o1) -> o2, perlin -> o1, feedback(o1, o0) -> o0
    const graph = {
        passes: [
            { id: 'noise', program: 'p', inputs: {}, outputs: { c: 'global_o1' } },
            { id: 'blur', program: 'p', inputs: { s: 'global_o1' }, outputs: { c: 'global_o2' } },
            { id: 'perlin', program: 'p', inputs: {}, outputs: { c: 'global_o1' } },
            { id: 'feedback', program: 'p', inputs: { s: 'global_o1', prev: 'global_o0' }, outputs: { c: 'global_o0' } },
        ],
        textures: new Map(), programs: programs(['p']), renderSurface: 'o0',
    }
    const { pipeline, backend } = await pipelineFor(graph)
    assert.deepEqual([...pipeline._simulation.stepPasses].sort(), [0, 1, 2, 3])
    pipeline.render(0.1)
    // blur reads noise's write, as in graph order.
    const ids = passesRun(backend).map(p => p.id)
    assert.deepEqual(ids, ['noise', 'blur', 'perlin', 'feedback'])
})

test('a draw pass after a scene-dependent pass that writes the same texture also runs after the scene', async () => {
    const graph = {
        passes: [
            { id: 'fb', program: 'p', inputs: { prev: 'global_fb' }, outputs: { c: 'global_fb' } },
            { id: 'overScene', program: 'p', inputs: { s: 'scene_color' }, outputs: { c: 'global_o1' } },
            { id: 'plainOverwrite', program: 'p', inputs: { s: 'global_fb' }, outputs: { c: 'global_o1' } },
        ],
        textures: new Map(), programs: programs(['p']), renderSurface: 'o1',
    }
    const { pipeline } = await pipelineFor(graph)
    assert.deepEqual([...pipeline._simulation.sceneDrawPasses].sort(), [1, 2])

    // A later draw pass that overwrites a texture a scene-dependent pass reads
    // also runs after the scene, so that pass still reads the earlier write.
    const overwrite = {
        passes: [
            { id: 'fb', program: 'p', inputs: { prev: 'global_fb' }, outputs: { c: 'global_fb' } },
            { id: 'first', program: 'p', inputs: { s: 'global_fb' }, outputs: { c: 'global_o1' } },
            { id: 'sceneUse', program: 'p', inputs: { s: 'scene_color', o: 'global_o1' }, outputs: { c: 'global_o0' } },
            { id: 'second', program: 'p', inputs: {}, outputs: { c: 'global_o1' } },
        ],
        textures: new Map(), programs: programs(['p']), renderSurface: 'o0',
    }
    const split = await pipelineFor(overwrite)
    assert.deepEqual([...split.pipeline._simulation.sceneDrawPasses].sort(), [2, 3])
})

test('a simulation texture recreated by a parameter change makes the next render a start', async () => {
    const graph = sharedState()
    graph.textures.set('global_xyz', { width: { param: 'stateSize', default: 8 }, height: { param: 'stateSize', default: 8 }, format: 'rgba32f' })
    graph.passes[1].uniforms = { stateSize: 8 }
    const { pipeline } = await pipelineFor(graph)
    pipeline.render(0.1)
    pipeline.render(0.1 + 1 / 600)
    pipeline.recreateTextures({ stateSize: 16 })
    pipeline.render(0.1 + 1 / 600)
    assert.equal(pipeline.lastClockResult.start, true)
    assert.equal(pipeline.lastClockResult.steps.length, 1)
})

test('a recompile between advance() and draw() renders the new graph whole', async () => {
    const { pipeline, backend } = await pipelineFor(effectState())
    pipeline.advance(0.1)
    pipeline.endSceneSplit()
    const replacement = effectState()
    replacement.passes[2] = { ...replacement.passes[2], id: 'blit2' }
    pipeline.graph = replacement
    pipeline.createSurfaces()
    pipeline.recreateTextures({})
    backend.log = []
    pipeline.draw()
    const ids = passesRun(backend).map(p => p.id)
    assert.ok(ids.includes('blit2'), ids.join())
    assert.ok(!backend.log.some((e, i) => e.kind === 'begin' && backend.log[i + 1]?.kind === 'begin'), 'frames stay balanced')
})

test('a step pass that samples a mipmapped texture is refused', async () => {
    const graph = effectState()
    graph.textures.set('node_0__rollFb', { ...screen, mipmaps: true })
    await assert.rejects(pipelineFor(graph), /mipmapped/)
})

test('a step pass sees deltaTime = 1/N and its grid time on every step, the wrap included', async () => {
    for (const L of [10, 30]) {
        const n = Math.round(60 * L)
        const { pipeline, backend } = await pipelineFor(effectState(), L)
        for (const k of [n - 2, n - 1, 0, 1]) pipeline.render(k / n)
        const steps = passesRun(backend, 'scroll')
        assert.deepEqual(steps.map(s => s.deltaTime), [1 / n, 1 / n, 1 / n, 1 / n], `L = ${L}`)
        assert.deepEqual(steps.map(s => s.time), [(n - 2) / n, (n - 1) / n, 0, 1 / n], `L = ${L}`)
        assert.deepEqual(steps.map(s => s.frame), [0, 1, 2, 3], `L = ${L}`)
        // The draw pass runs once a render, at the render time.
        assert.equal(passesRun(backend, 'blit').length, 4)
    }
})

test('the step after a frame at time 0 is one step of 1/N', async () => {
    const { pipeline, backend } = await pipelineFor(effectState())
    pipeline.render(0)
    pipeline.render(1 / 600)
    pipeline.render(2 / 600)
    assert.deepEqual(passesRun(backend, 'scroll').map(s => s.deltaTime), [1 / 600, 1 / 600, 1 / 600])
})

test('24, 30 and 60 renders a second run the same steps by the same loop times', async () => {
    const stepsBy = async fps => {
        const { pipeline, backend } = await pipelineFor(sharedState())
        const shown = new Map()
        for (let k = 0; k <= fps; k++) {
            pipeline.render(k / (fps * 10))
            const last = passesRun(backend, 'physics').at(-1)
            shown.set(k * 60 / fps, last.frame)
        }
        return { shown, count: passesRun(backend, 'physics').length }
    }
    const a = await stepsBy(24), b = await stepsBy(30), c = await stepsBy(60)
    // One second of loop: steps 0 to 60, 61 steps, at every frame rate.
    assert.deepEqual([a.count, b.count, c.count], [61, 61, 61])
    for (const [position, frame] of a.shown) {
        if (b.shown.has(position)) assert.equal(b.shown.get(position), frame)
        if (c.shown.has(position)) assert.equal(c.shown.get(position), frame)
    }
    assert.equal(a.shown.get(10), 10)
})

test('a render with no due step runs no step pass and leaves the state bindings alone', async () => {
    const { pipeline, backend } = await pipelineFor(sharedState())
    pipeline.render(0.25)
    const bindings = name => ({ read: pipeline.surfaces.get(name).read, write: pipeline.surfaces.get(name).write })
    const xyz = bindings('xyz')
    backend.log = []
    pipeline.render(0.25)
    assert.deepEqual(passesRun(backend).map(p => p.id), ['draw'])
    assert.deepEqual(bindings('xyz'), xyz)
})

test('after a render, a surface written zero, one or two times reads its last write', async () => {
    const graph = {
        passes: [
            { id: 'fb', program: 'p', inputs: { prev: 'global_fb' }, outputs: { c: 'global_fb' } },
            { id: 'once', program: 'p', inputs: { s: 'global_fb' }, outputs: { c: 'global_o1' } },
            { id: 'twiceA', program: 'p', inputs: { s: 'global_fb' }, outputs: { c: 'global_o2' } },
            { id: 'twiceB', program: 'p', inputs: { s: 'global_o2' }, outputs: { c: 'global_o2' } },
            { id: 'out', program: 'p', inputs: { s: 'global_o1' }, outputs: { c: 'global_o0' } },
        ],
        textures: new Map(), programs: programs(['p']), renderSurface: 'o0',
    }
    const { pipeline, backend } = await pipelineFor(graph)
    const bindings = name => ({ read: pipeline.surfaces.get(name).read, write: pipeline.surfaces.get(name).write })
    const o3 = bindings('o3')
    pipeline.render(0.1)
    const lastWrite = id => passesRun(backend, id).at(-1).bindings
    assert.equal(pipeline.surfaces.get('o1').read, lastWrite('once').o1.write)
    assert.equal(pipeline.surfaces.get('o2').read, lastWrite('twiceB').o2.write)
    assert.deepEqual(bindings('o3'), o3, 'an unwritten surface keeps its bindings')
})

test('a resize that recreates simulation textures makes the next render a start; a persistent one does not', async () => {
    const { pipeline } = await pipelineFor(effectState())
    pipeline.render(0.1)
    pipeline.render(0.1 + 1 / 600)
    pipeline.resize(32, 32)
    pipeline.render(0.1 + 2 / 600)
    assert.equal(pipeline.lastClockResult.start, true)

    const persistent = effectState()
    persistent.textures = new Map([['node_0__rollFb', { ...screen, persistent: true }], ['node_0_out', { width: 16, height: 16, format: 'rgba16f' }]])
    const kept = await pipelineFor(persistent)
    kept.pipeline.render(0.1)
    kept.pipeline.resize(32, 32)
    kept.pipeline.render(0.1 + 1 / 600)
    assert.equal(kept.pipeline.lastClockResult.start, false)
    assert.deepEqual(kept.pipeline.lastClockResult.steps.length, 1)
})

test('the six faces of renderCubemap() on a stateful chain read one state', async () => {
    const graph = {
        passes: [
            { id: 'fb', program: 'p', inputs: { prev: 'global_fb' }, outputs: { c: 'global_fb' } },
            { id: 'cube', program: 'p', inputs: { s: 'global_fb' }, outputs: { c: 'global_o0' }, uniforms: { cubeBasis: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        ],
        textures: new Map(), programs: programs(['p']), renderSurface: 'o0',
    }
    const { pipeline, backend } = await pipelineFor(graph)
    pipeline.render(0.3)
    backend.log = []
    await pipeline.renderCubemap({ size: 16, time: 0.3 })
    assert.equal(passesRun(backend, 'cube').length, 6)
    assert.ok(passesRun(backend, 'fb').length <= 1, `${passesRun(backend, 'fb').length} steps over six faces`)
})

test('renderCubemap() refuses a cube-rendering pass that is a simulation step', async () => {
    const graph = {
        passes: [
            { id: 'cube', program: 'p', inputs: { prev: 'global_fb' }, outputs: { c: 'global_fb' }, uniforms: { cubeBasis: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
            { id: 'show', program: 'p', inputs: { s: 'global_fb' }, outputs: { c: 'global_o0' } },
        ],
        textures: new Map(), programs: programs(['p']), renderSurface: 'o0',
    }
    const { pipeline } = await pipelineFor(graph)
    await assert.rejects(pipeline.renderCubemap({ size: 16 }), /simulation step/)
})

test('resetSimulation() clears node-local state, shared state and held outputs, and the next render is a start', async () => {
    const { pipeline, backend } = await pipelineFor(effectState())
    pipeline.render(0.1)
    pipeline.resetSimulation(0)
    assert.ok(backend.cleared.includes('node_0__rollFb'), backend.cleared.join())
    assert.ok(backend.cleared.includes('node_0_out'), backend.cleared.join())
    pipeline.render(0)
    assert.equal(pipeline.lastClockResult.start, true)

    const shared = await pipelineFor(sharedState())
    shared.pipeline.render(0.1)
    shared.pipeline.resetSimulation(0)
    const xyz = shared.pipeline.surfaces.get('xyz')
    assert.ok(shared.backend.cleared.includes(xyz.read) && shared.backend.cleared.includes(xyz.write), shared.backend.cleared.join())
})

test('an edit while stopped steps once; an edit while running, setUniform and a repaint do not', async () => {
    const { pipeline, backend } = await pipelineFor(effectState())
    pipeline.setLoopRunning(false)
    pipeline.render(0.5)
    backend.log = []
    pipeline.markEdit()
    pipeline.render(0.5)
    assert.equal(passesRun(backend, 'scroll').length, 1, 'a paused edit steps once')
    backend.log = []
    pipeline.render(0.5)
    pipeline.setUniform('resetState', true)
    pipeline.render(0.5)
    assert.equal(passesRun(backend, 'scroll').length, 0, 'a repaint and setUniform do not step')
    pipeline.setLoopRunning(true)
    pipeline.markEdit()
    pipeline.render(0.5)
    pipeline.setLoopRunning(false)
    pipeline.render(0.5)
    assert.equal(passesRun(backend, 'scroll').length, 0, 'an edit while running does not step, and stop() clears it')
})

test('a ProgramState edit marks an edit on the pipeline', async () => {
    const { ProgramState } = await import('../../demo/shaders/lib/program-state.js')
    const { pipeline, backend } = await pipelineFor(effectState())
    pipeline.setLoopRunning(false)
    pipeline.render(0.5)
    backend.log = []
    const state = Object.create(ProgramState.prototype)
    state._renderer = { pipeline }
    state._stepStates = new Map()
    state._applyToPipeline()
    pipeline.render(0.5)
    assert.equal(passesRun(backend, 'scroll').length, 1)
})

async function editState(pipeline, steps) {
    const { ProgramState } = await import('../../demo/shaders/lib/program-state.js')
    const state = new ProgramState({ renderer: { pipeline } })
    for (const [stepIndex, ownsReset] of steps.entries()) {
        const globals = {
            seed: { type: 'int', min: 1, max: 100, default: 1, ui: { category: 'position', resetOnChange: true } },
            speed: { type: 'float', default: 1 },
        }
        if (ownsReset) globals.resetState = { type: 'boolean', uniform: 'resetState', default: false }
        state._stepStates.set(`step_${stepIndex}`, {
            stepIndex, effectDef: { globals }, values: { seed: 1, speed: 1 },
        })
    }
    return state
}

test('a changed seed pulses just its solver on the next tick, including a paused edit', async () => {
    const graph = sharedState()
    const solver = i => ({
        id: `node_${i}_solver`, nodeId: `node_${i}`, effectKey: 'synth.solver',
        program: 'p', repeat: 2, inputs: { tex: `global_solver${i}` },
        outputs: { c: `global_solver${i}` }, uniforms: { seed: 1, speed: 1, resetState: false },
    })
    graph.passes = [solver(0), solver(1)]
    for (const i of [0, 1]) graph.textures.set(`global_solver${i}`, screen)
    const { pipeline, backend } = await pipelineFor(graph)
    const state = await editState(pipeline, [true, true])
    const resets = []
    backend.executePass = ({ id, uniforms }) => {
        if (uniforms.resetState) resets.push([id, uniforms.seed])
    }
    pipeline.setLoopRunning(true)
    pipeline.render(0)
    state.setValue('step_1', 'seed', 2)
    state.setValue('step_1', 'seed', 3)
    state.setValue('step_1', 'seed', 3)
    state.setValue('step_0', 'speed', 2)
    pipeline.render(0)
    assert.deepEqual(resets, [], 'a draw without a step does not consume the edit')
    pipeline.render(3 / 600)
    assert.deepEqual(resets, [['node_1_solver', 3]], 'only the first iteration of the first tick')
    assert.equal(graph.passes[1].uniforms.resetState, false)
    assert.equal(Boolean(pipeline.globalUniforms.resetState), false)
    assert.equal(state.getValue('step_1', 'resetState'), undefined)
    pipeline.setLoopRunning(false)
    state.setValue('step_1', 'seed', 3)
    state.setValue('step_1', 'speed', 3)
    pipeline.render(3 / 600)
    assert.equal(resets.length, 1, 'a repeated value and a live parameter do not reset')
    state.setValue('step_0', 'seed', 4)
    pipeline.render(3 / 600)
    assert.deepEqual(resets.at(-1), ['node_0_solver', 4])
    assert.equal(resets.length, 2)
    state.resetStep('step_0')
    pipeline.render(3 / 600)
    assert.deepEqual(resets.at(-1), ['node_0_solver', 1], 'restoring a changed seed reseeds at its default')
    state.resetStep('step_0')
    pipeline.render(3 / 600)
    assert.equal(resets.length, 3, 'resetting unchanged defaults does not reseed again')
    Object.assign(graph.passes[0].uniforms, { layoutMode: 3, resetState: true })
    pipeline.markEdit()
    pipeline.render(3 / 600)
    assert.equal(resets.length, 4, 'a button reset initializes once even on a repeated solver')
    assert.equal(graph.passes[0].uniforms.resetState, true, 'the host still owns the button')
    graph.passes[0].uniforms.resetState = false
    delete state._stepStates.get('step_0').effectDef.globals.seed.ui.category
    assert.equal(state.requestPositionReset('step_0'), false)
    state.setValue('step_0', 'seed', 6)
    pipeline.render(3 / 600)
    assert.equal(resets.length, 4, 'unrelated controls do not change the simulation start')
})

test('a pending position edit follows its state on recompile without resetting another effect', async () => {
    const graph = sharedState()
    const applyOwner = (pass, owner) => Object.assign(pass, {
        id: 'node_0_solver', nodeId: 'node_0', effectKey: owner, stateId: 'id_mySolver',
        uniforms: { seed: 1, resetState: false },
    })
    applyOwner(graph.passes[1], 'synth.solver')
    const { pipeline, backend } = await pipelineFor(graph)
    const state = await editState(pipeline, [true])
    const pulses = []
    backend.executePass = pass => {
        if (pass.uniforms?.resetState) pulses.push(pass.effectKey)
    }
    pipeline.setLoopRunning(false)
    pipeline.render(0)
    for (const effect of ['synth.solver', 'synth.different']) {
        state.setValue('step_0', 'seed', pulses.length + 2)
        const next = sharedState()
        applyOwner(next.passes[1], effect)
        pipeline.graph = next
        pipeline.createSurfaces()
        pipeline.recreateTextures({})
        pipeline.render(0)
    }
    assert.deepEqual(pulses, ['synth.solver'])
    const unsupported = await editState(pipeline, [false])
    unsupported.setValue('step_0', 'seed', 12)
    pipeline.render(0)
    assert.equal(pulses.length, 1, 'a copied uniform without an owner is not a reset target')
})

test('a particle behavior reseeds its emitter and only its own chain', async () => {
    const graph = sharedState()
    const particle = (i, owner) => {
        const emitter = i === owner
        const flag = emitter ? 'resetState' : 'particleReset'
        const scope = `particleReset_node_${owner}`
        const xyz = `global_xyz_${owner}`
        graph.textures.set(xyz, screen)
        return {
            id: `node_${i}_agent`, nodeId: `node_${i}`, program: 'p',
            effectKey: emitter ? 'render.pointsEmit' : 'points.life',
            inputs: { xyzTex: xyz }, outputs: { outXYZ: xyz },
            scopedParams: { [flag]: scope },
            uniforms: { seed: 1, [flag]: false, [scope]: false },
        }
    }
    graph.passes = [particle(0, 0), particle(1, 0), particle(2, 2), particle(3, 2)]
    const { pipeline, backend } = await pipelineFor(graph)
    const state = await editState(pipeline, [true, false, true, false])
    const pulses = []
    backend.executePass = ({ id, uniforms }) => {
        if (uniforms.resetState || uniforms.particleReset) pulses.push(id)
    }
    pipeline.setLoopRunning(false)
    pipeline.render(0)
    state.setValue('step_3', 'seed', 10)
    pipeline.render(0)
    assert.deepEqual(pulses, ['node_2_agent', 'node_3_agent'])
    assert.equal(graph.passes[2].uniforms.resetState, false)
    assert.equal(graph.passes[3].uniforms.particleReset, false)
    assert.equal(graph.passes[3].uniforms.particleReset_node_2, false)
    state.setValue('step_0', 'seed', 11)
    pipeline.render(0)
    assert.deepEqual(pulses.slice(2), ['node_0_agent', 'node_1_agent'])

    const life = state._stepStates.get('step_3')
    life.effectDef.globals.typeCount = {
        type: 'int', default: 6, min: 1, max: 32, ui: { category: 'types', resetOnChange: true },
    }
    life.values.typeCount = 6
    state.setValue('step_3', 'typeCount', 8)
    pipeline.render(0)
    assert.deepEqual(pulses.splice(4), ['node_2_agent', 'node_3_agent'], 'new species are assigned at birth')

    // Same structure as before, with new resolved program seeds. The last
    // behavior drops its authored seed and inherits the default again.
    const effects = [12, 27, 1, 1].map((seed, stepIndex) => ({ stepIndex, args: { seed } }))
    state._applyToPipeline(state._updateValuesFromDsl(effects))
    pipeline.render(0)
    assert.deepEqual(pulses.splice(4), graph.passes.map(pass => pass.id))
    assert.equal(state.getValue('step_3', 'seed'), 1)
    state._applyToPipeline(state._updateValuesFromDsl(effects))
    pipeline.render(0)
    assert.equal(pulses.length, 4, 'the same resolved seed must not restart the simulation')

    assert.equal(state.requestPositionReset('step_2'), true)
    assert.equal(state.requestPositionReset('step_99'), false)
    pipeline.render(0)
    assert.deepEqual(pulses.splice(4), ['node_2_agent', 'node_3_agent'])
    pipeline.render(0)
    assert.equal(pulses.length, 4, 'a manual reset while paused lasts one step')
})

test('consecutive paused edits clear only the owning emitter trails', async () => {
    const graph = sharedState()
    graph.passes = []
    for (const i of [0, 1]) {
        const scope = `particleReset_node_${i}`
        const xyz = `global_xyz_${i}`, trail = `global_trail_${i}`
        graph.textures.set(xyz, screen)
        graph.textures.set(trail, screen)
        const nodeId = `node_${i + 2}`
        const effectKey = i ? 'render.pointsRender' : 'render.pointsBillboardRender'
        graph.passes.push({
            id: `node_${i}_init`, nodeId: `node_${i}`, program: 'p', effectKey: 'render.pointsEmit',
            inputs: { xyzTex: xyz }, outputs: { outXYZ: xyz }, scopedParams: { resetState: scope },
            uniforms: { seed: 1, resetState: false, [scope]: false },
        }, {
            id: nodeId + '_diffuse', nodeId, program: 'p', effectKey,
            inputs: { trailTex: trail }, outputs: { fragColor: trail }, uniforms: { intensity: 80 },
        }, {
            id: nodeId + '_deposit', nodeId, program: 'p', effectKey,
            inputs: { xyzTex: xyz }, outputs: { fragColor: trail }, scopedParams: { particleReset: scope },
            uniforms: { viewMode: 0, particleReset: false, [scope]: false },
        })
    }
    const { pipeline, backend } = await pipelineFor(graph)
    const state = await editState(pipeline, [true, true])
    const draws = []
    backend.executePass = ({ id, uniforms }) => {
        if (id.endsWith('_diffuse')) draws.push(uniforms.intensity)
    }
    pipeline.setLoopRunning(false)
    pipeline.render(0)
    for (const i of [0, 1]) {
        for (const seed of [2, 3, 4]) {
            draws.length = 0
            state.setValue(`step_${i}`, 'seed', seed)
            pipeline.render(0)
            assert.deepEqual(draws, i ? [80, 0] : [0, 80])
        }
    }
})

test('for a scene program, draw passes that depend on the scene image run after the split', async () => {
    const graph = {
        passes: [
            { id: 'fb', program: 'p', inputs: { prev: 'global_fb' }, outputs: { c: 'global_fb' } },
            { id: 'plain', program: 'p', inputs: { s: 'global_fb' }, outputs: { c: 'global_o1' } },
            { id: 'blitScene', program: 'p', inputs: { s: 'scene_color' }, outputs: { c: 'node_s' } },
            { id: 'overScene', program: 'p', inputs: { s: 'node_s' }, outputs: { c: 'global_o0' } },
        ],
        textures: new Map([['node_s', screen]]), programs: programs(['p']), renderSurface: 'o0',
    }
    const { pipeline, backend } = await pipelineFor(graph)
    assert.deepEqual([...pipeline._simulation.sceneDrawPasses].sort(), [2, 3])
    pipeline.advance(0.2)
    pipeline.endSceneSplit()
    const fbRead = pipeline.surfaces.get('fb').read
    assert.equal(fbRead, passesRun(backend, 'fb').at(-1).bindings.fb.write, 'the scene sees this render\'s state')
    backend.log.push({ kind: 'scene' })
    pipeline.draw()
    const order = backend.log.map(e => e.kind === 'pass' ? e.id : e.kind)
    assert.deepEqual(order, ['begin', 'fb', 'plain', 'end', 'scene', 'begin', 'blitScene', 'overScene', 'end'])
})

test('a graph without state renders every pass once a render, in graph order, as before the clock', async () => {
    const graph = {
        passes: [
            { id: 'a', program: 'p', inputs: {}, outputs: { c: 'node_a' } },
            { id: 'b', program: 'p', inputs: { s: 'node_a' }, outputs: { c: 'global_o0' } },
        ],
        textures: new Map([['node_a', screen]]), programs: programs(['p']), renderSurface: 'o0',
    }
    const { pipeline, backend } = await pipelineFor(graph)
    assert.equal(pipeline.hasSimulation, false)
    pipeline.render(0)
    pipeline.render(0)
    pipeline.render(0.5)
    assert.deepEqual(passesRun(backend).map(p => p.id), ['a', 'b', 'a', 'b', 'a', 'b'])
    // The display surface swaps at the end of every frame, as before.
    const o1 = { ...pipeline.surfaces.get('o1') }
    pipeline.render(0.6)
    assert.deepEqual({ read: pipeline.surfaces.get('o1').read, write: pipeline.surfaces.get('o1').write }, { read: o1.write, write: o1.read })
})

// As points/lenia does beside particle state: a clear of a surface that is
// not state, a blended deposit onto it, a reader, and the state they feed.
const clearAndDeposit = () => ({
    passes: [
        { id: 'clear', program: 'p', inputs: {}, outputs: { c: 'global_density' } },
        { id: 'deposit', program: 'p', inputs: { xyz: 'global_xyz' }, outputs: { c: 'global_density' }, blend: true, drawMode: 'points' },
        { id: 'convolve', program: 'p', inputs: { d: 'global_density' }, outputs: { c: 'global_field' } },
        { id: 'agent', program: 'p', inputs: { xyz: 'global_xyz', f: 'global_field' }, outputs: { c: 'global_xyz' } },
        { id: 'draw', program: 'p', inputs: { xyz: 'global_xyz' }, outputs: { c: 'global_o0' } },
    ],
    textures: new Map([['global_xyz', { width: 8, height: 8, format: 'rgba32f' }]]),
    programs: programs(['p']),
    renderSurface: 'o0',
})

// The write targets of a clear and a blended deposit, one entry for each run.
function clearDepositTargets(backend, surface) {
    const writes = id => passesRun(backend, id).map(entry => entry.bindings[surface].write)
    const clears = writes('clear')
    const deposits = writes('deposit')
    assert.equal(clears.length, deposits.length)
    return clears.map((clear, i) => ({ clear, deposit: deposits[i] }))
}

// Before the clock, a frame ended with swapBuffers(), which swaps the
// frame-start bindings of a surface that is not state. So each clear
// overwrote the previous deposit, and each deposit blended onto the buffer
// the previous clear wrote. A deposit onto its own previous target adds every
// earlier deposit to the surface.
function assertClearsAlternate(runs, what) {
    assert.ok(runs.length >= 3, `${what}: at least three runs`)
    for (let k = 1; k < runs.length; k++) {
        assert.notEqual(runs[k].clear, runs[k].deposit, `${what}: run ${k} clears and deposits on two buffers`)
        assert.equal(runs[k].clear, runs[k - 1].deposit, `${what}: run ${k} clears the buffer of the previous deposit`)
        assert.equal(runs[k].deposit, runs[k - 1].clear, `${what}: run ${k} deposits onto the buffer the previous run cleared`)
    }
}

test('a step deposits onto the buffer the previous step cleared, one step or several a render, as a frame did before the clock', async () => {
    const one = await pipelineFor(clearAndDeposit())
    assert.deepEqual([...one.pipeline._simulation.stepPasses].sort(), [0, 1, 2, 3])
    for (let k = 0; k < 4; k++) one.pipeline.render(0.25 + k / 600)
    assert.equal(passesRun(one.backend, 'clear').length, 4)
    assertClearsAlternate(clearDepositTargets(one.backend, 'density'), 'one step a render')
    // After a render the surface still reads its last write.
    assert.equal(one.pipeline.surfaces.get('density').read, passesRun(one.backend, 'deposit').at(-1).bindings.density.write)

    const several = await pipelineFor(clearAndDeposit())
    several.pipeline.render(0.25)
    several.pipeline.render(0.25 + 4 / 600)
    several.pipeline.render(0.25 + 7 / 600)
    assert.equal(passesRun(several.backend, 'clear').length, 8)
    assertClearsAlternate(clearDepositTargets(several.backend, 'density'), 'several steps a render')
})

test('a draw pass deposits onto the buffer the previous render cleared, as a frame did before the clock', async () => {
    const graph = {
        passes: [
            { id: 'physics', program: 'p', inputs: { xyz: 'global_xyz' }, outputs: { c: 'global_xyz' } },
            { id: 'clear', program: 'p', inputs: {}, outputs: { c: 'global_o1' } },
            { id: 'deposit', program: 'p', inputs: { xyz: 'global_xyz' }, outputs: { c: 'global_o1' }, blend: true, drawMode: 'points' },
            { id: 'blit', program: 'p', inputs: { s: 'global_o1' }, outputs: { c: 'global_o0' } },
        ],
        textures: new Map([['global_xyz', { width: 8, height: 8, format: 'rgba32f' }]]),
        programs: programs(['p']),
        renderSurface: 'o0',
    }
    const { pipeline, backend } = await pipelineFor(graph)
    assert.deepEqual([...pipeline._simulation.stepPasses], [0])
    for (let k = 0; k < 4; k++) pipeline.render(0.25 + k / 600)
    assertClearsAlternate(clearDepositTargets(backend, 'o1'), 'draw passes')
    // A render with no due step swaps too, as each frame did.
    backend.log = []
    for (let k = 0; k < 3; k++) pipeline.render(0.25 + 3 / 600)
    assert.equal(passesRun(backend, 'physics').length, 0)
    assertClearsAlternate(clearDepositTargets(backend, 'o1'), 'renders with no due step')
})

for (const { name, fn } of tests) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
    } catch (error) {
        console.error(`FAIL: ${name}`)
        console.error(error)
        process.exit(1)
    }
}
