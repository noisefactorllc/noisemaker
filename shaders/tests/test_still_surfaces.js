/**
 * StillSurfaces: which surfaces of a program cannot have changed since an earlier frame.
 *
 * gi() takes the mean color of a texture only when the texture may have changed. So a surface that
 * is called still must really stand still, and every change must be seen. In doubt it moves.
 */

import assert from 'node:assert/strict'
import { GiRenderer } from '../src/rendering/gi-renderer.js'
import { KeptMeans, programReads, StillSurfaces } from '../src/rendering/still-surfaces.js'
import { Backend } from '../src/runtime/backend.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { Effect } from '../src/runtime/effect.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { registerEffect, registerOp, registerStarterOps } from '../src/index.js'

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

const BLIT = { fragment: 'uniform sampler2D src;\nout vec4 fragColor;', wgsl: '@group(0) @binding(0) var src: texture_2d<f32>;\n@group(0) @binding(1) var samp: sampler;' }
const PATTERN = {
    glsl: 'uniform vec2 resolution;\nuniform float size, tilt; // not time\nuniform vec3 color;',
    wgsl: 'struct Uniforms { resolution: vec2f, size: f32, tilt: f32, color: vec3f, _pad0: f32 }\n@group(0) @binding(0) var<uniform> uniforms: Uniforms;'
}

/** o1 holds a pattern, and the scene comes after it. */
function pipeline(change = () => {}) {
    const graph = {
        programs: { pattern: { ...PATTERN }, blit: { ...BLIT } },
        passes: [
            // As the engine makes it: most fields without a value.
            { id: 'pattern', program: 'pattern', name: 'main', nodeId: 'node_0', stepIndex: 0, blend: undefined, repeat: null, viewport: false, inputs: {}, outputs: { color: 'node_0_out' }, uniforms: { size: 4, tilt: 0.5, color: [1, 0.5, 0] } },
            { id: 'write', program: 'blit', type: 'render', inputs: { src: 'node_0_out' }, outputs: { color: 'global_o1' }, uniforms: {} },
            { id: 'present', program: 'blit', type: 'render', inputs: { src: 'scene_color' }, outputs: { color: 'global_o0' }, uniforms: {} }
        ]
    }
    const made = {
        graph,
        width: 640,
        height: 360,
        frameIndex: 0,
        globalUniforms: { time: 0, frame: 0, resolution: [640, 360], fullResolution: [640, 360], tileOffset: [0, 0], renderScale: 1 },
        sceneStartIndex() { return this.graph.passes.findIndex(pass => Object.values(pass.inputs).includes('scene_color')) }
    }
    change(graph, made)
    return made
}

await test('the names that a program takes in, in both languages', () => {
    const reads = (glsl, wgsl, uniformLayout) => {
        const names = programReads({ glsl, wgsl, uniformLayout })
        return names && [...names].sort()
    }
    assert.deepEqual(reads('uniform highp sampler2D tex;\nuniform float a, b[4];\n// uniform float c;\n/* uniform float d; */'), ['a', 'b', 'tex'])
    assert.deepEqual(reads(undefined, '@group(0) @binding(0) var<uniform> time : f32;\n@group(0) @binding(1) var tex: texture_2d<f32>;\n@group(0) @binding(2) var s: sampler;\nvar<private> own: f32;'), ['tex', 'time'])
    assert.deepEqual(reads(undefined, 'struct U { time: f32, _pad0: vec3f, }\n@group(0) @binding(0) var<uniform> u: U;'), ['time'])
    assert.deepEqual(reads(undefined, 'struct U { data: array<vec4f, 2>, }\n@group(0) @binding(0) var<uniform> u: U;', { time: { slot: 0 }, size: { slot: 0 } }), ['size', 'time'])
    assert.deepEqual(reads('uniform float a;', '@group(0) @binding(0) var<uniform> b: f32;'), ['a', 'b'], 'what either of them reads counts')
    assert.equal(reads('layout(std140) uniform Block { float a; };'), null)
    assert.equal(reads('uniform float a;\nvoid main() { if (a > 0.0) discard; }'), null, 'what it leaves out shows an earlier picture')
    assert.deepEqual(reads('uniform float a; // discard'), ['a'])
    assert.equal(programReads({ glsl: 'uniform float a;', vertex: 'in vec3 position;' }), null)
    assert.equal(reads(undefined, '@group(0) @binding(0) var<storage, read> a: array<f32>;'), null)
    assert.equal(programReads({}), null)
})

await test('WGSL vertex stages and nested comments distinguish changing pictures', () => {
    for (const stage of ['vertexWGSL', 'vertexWgsl']) {
        assert.equal(programReads({ ...PATTERN, [stage]: 'fn vs_main() {}' }), null)
    }
    const wgsl = '/* outer /* inner */ discard; var<uniform> time: f32; */ var<uniform> scale: f32;'
    assert.deepEqual([...programReads({ wgsl })], ['scale'])
})

await test('packed and byte layouts report uniform names and reject incomplete entries', () => {
    const wgsl = 'struct U { data: vec4f, } var<uniform> u: U;'
    for (const uniformLayout of [
        [{ name: 'time', slot: 0, components: 'x' }],
        { type: 'byte', layout: [{ name: 'time', offset: 0, size: 4 }] }
    ]) {
        assert.deepEqual([...programReads({ wgsl, uniformLayout })], ['time'])
    }
    assert.equal(programReads({ wgsl, uniformLayout: [{}] }), null)
    assert.equal(programReads({ wgsl, uniformLayout: { type: 'byte' } }), null)
})

await test('packed WGSL field names are sampled once', () => {
    let reads = 0
    const wgsl = 'struct U { data: vec4f, } var<uniform> u: U;'
    const uniformLayout = [{ get name() { return ++reads === 1 ? 'time' : 'resolution' } }]
    assert.deepEqual([...programReads({ wgsl, uniformLayout })], ['time'])
    assert.equal(reads, 1)
})

await test('surface comparisons include uniform names and nonenumerable values', () => {
    const p = pipeline()
    const still = new StillSurfaces(p)
    const pass = p.graph.passes[0]
    const { color } = pass.uniforms
    pass.uniforms = { size: 1, tilt: 2, color }
    const first = still.version('o1')
    pass.uniforms = { tilt: 1, size: 2, color }
    assert.ok(still.version('o1') > first)
    Object.defineProperty(pass.uniforms, 'size', { enumerable: false })
    const second = still.version('o1')
    pass.uniforms.size = 3
    assert.ok(still.version('o1') > second)
    pass.uniforms.size = NaN
    assert.equal(still.version('o1'), 0)
})

await test('invalid UV values discard the mean previously held in that column', () => {
    for (const invalid of [null, [Infinity, 1], new BigInt64Array([1n, 1n])]) {
        const still = { version: () => 1, frame: 0 }
        const means = new KeptMeans(still)
        const due = scale => {
            still.frame++
            return means.due(0, 'o1', scale, [0, 0], {})
        }
        assert.deepEqual([[1, 1], [1, 1], [1, 1], invalid, [1, 1]].map(due), [true, true, true, true, true])
        assert.deepEqual([invalid, invalid, invalid, invalid].map(due), [true, true, true, true])
    }
})

await test('surface comparisons reject DataView and skip inherited uniforms', () => {
    const p = pipeline()
    const uniforms = p.graph.passes[0].uniforms
    Object.setPrototypeOf(uniforms, { get hidden() { throw new Error('read inherited uniform') } })
    const still = new StillSurfaces(p)
    assert.notEqual(still.version('o1'), 0)
    uniforms.color = new DataView(new ArrayBuffer(8))
    assert.equal(still.version('o1'), 0)
})

await test('a missing uniform component cannot reuse a surface through its prototype', () => {
    const p = pipeline()
    const still = new StillSurfaces(p)
    const uniforms = p.graph.passes[0].uniforms
    const first = still.version('o1')
    assert.ok(first > 0)
    const color = uniforms.color
    delete color[1]
    Object.setPrototypeOf(color, [0, 0.5, 0])
    assert.equal(still.version('o1'), 0)
    Object.defineProperty(Object.getPrototypeOf(color), 1, { get() { throw new Error('inherited color component') } })
    assert.equal(still.version('o1'), 0)
    uniforms.color = new Float32Array([1, 0.5, 0])
    const next = still.version('o1')
    assert.ok(next > first)
    assert.equal(still.version('o1'), next)
})

await test('a still surface keeps its number, and each change gives it a new one', () => {
    const changes = {
        'a value': p => { p.graph.passes[0].uniforms.size = 5 },
        'a part of a list, in place': p => { p.graph.passes[0].uniforms.color[1] = 0.25 },
        'the size of the picture': p => { p.width = 641 },
        'its resolution, in place': p => { p.globalUniforms.resolution[0] = 641 },
        'another tile': p => { p.globalUniforms.tileOffset = [320, 0] },
        'the picture that a tile belongs to': p => { p.globalUniforms.fullResolution = [1280, 720] },
        'the scale of the picture': p => { p.globalUniforms.renderScale = 2 },
        'another program': p => { p.graph.programs.pattern = { ...PATTERN } },
        'another texture for a pass': p => { p.graph.passes[1].inputs = { src: 'node_0_out' } },
        'another graph': p => { p.graph = { ...p.graph } }
    }
    const seen = new Set()
    for (const [name, change] of Object.entries(changes)) {
        const p = pipeline()
        const still = new StillSurfaces(p)
        const first = still.version('o1')
        assert.ok(first > 0, `${name}: still at first`)
        for (let frame = 1; frame < 4; frame++) {
            p.globalUniforms.time = frame / 600
            p.globalUniforms.frame = frame
            assert.equal(still.version('o1'), first, `${name}: the same while only time goes on`)
        }
        change(p)
        const next = still.version('o1')
        assert.ok(next > first, `${name}: a new number`)
        assert.equal(still.version('o1'), next, `${name}: and it stays`)
        for (const number of [first, next]) assert.ok(!seen.has(number), `${name}: no number comes twice`)
        seen.add(first).add(next)
    }
})

await test('in doubt a surface moves', () => {
    const doubts = {
        'its program reads time, in GLSL': g => { g.programs.pattern.glsl += '\nuniform float time;' },
        'its program reads time, in WGSL': g => { g.programs.pattern.wgsl += '\n@group(0) @binding(1) var<uniform> time: f32;' },
        'a name that nobody here knows': g => { g.programs.pattern.glsl += '\nuniform float knob;' },
        'sound': g => { g.programs.pattern.glsl += '\nuniform float audioSpectrum[128];' },
        'the camera': g => { g.programs.pattern.glsl += '\nuniform mat4 viewMatrix;' },
        'a program without text': g => { g.programs.pattern = {} },
        'no program at all': g => { delete g.programs.pattern },
        'an oscillator': g => { g.passes[0].uniforms.size = { type: 'Oscillator', min: 0, max: 1 } },
        'an oscillator in a list': g => { g.passes[0].uniforms.color = [1, { type: 'Midi' }, 0] },
        'a function': g => { g.passes[0].uniforms.size = () => 1 },
        'a value that is missing': g => { g.passes[0].uniforms.size = undefined },
        'smaller copies of a texture, made after the last frame': g => { g.textures = new Map([['node_0_out', { mipmaps: true }]]) },
        'its own last frame': g => { g.passes[0].inputs = { last: 'node_0_out' } },
        'another surface of the last frame': g => { g.passes[0].inputs = { last: 'global_o0' } },
        'a picture from outside': g => { g.passes[0].inputs = { imageTex: 'media_0' } },
        'two chains that write it': g => { g.passes.splice(2, 0, { ...g.passes[1], id: 'again' }) },
        'a chain after the scene': g => { g.passes.push(g.passes.splice(1, 1)[0]) },
        'nobody who writes it': g => { g.passes.splice(1, 1) },
        'drawing on top of what is there': g => { g.passes[0].blend = true },
        'a part of the picture': g => { g.passes[0].viewport = { x: 0, y: 0, w: 8, h: 8 } },
        'a pass that repeats': g => { g.passes[0].repeat = 'steps' },
        'a pass that can be left out': g => { g.passes[0].conditions = { runIf: [] } },
        'a compute pass': g => { g.passes[0].type = 'compute' },
        'points': g => { g.passes[0].drawMode = 'points' },
        'a field that the engine gets one day': g => { g.passes[0].someday = 1 },
        'passes that run with the steps of a simulation': (g, p) => { p.hasSimulation = true }
    }
    for (const [name, change] of Object.entries(doubts)) {
        const still = new StillSurfaces(pipeline(change))
        assert.deepEqual([still.version('o1'), still.version('o1')], [0, 0], name)
    }
    assert.equal(new StillSurfaces(null).version('o1'), 0, 'no pipeline')
    assert.equal(new StillSurfaces({ graph: null }).version('o1'), 0, 'no graph')
    // The scene's own picture is made after it.
    assert.equal(new StillSurfaces(pipeline()).version('o0'), 0)
})

await test('a value that begins to move, and stops again', () => {
    const p = pipeline()
    const still = new StillSurfaces(p)
    const first = still.version('o1')
    const { uniforms } = p.graph.passes[0]
    uniforms.size = { type: 'Oscillator', min: 0, max: 1 }
    assert.equal(still.version('o1'), 0)
    uniforms.size = 4
    assert.ok(still.version('o1') > first, 'what was drawn between is not known')
})

await test('a compiled program', () => {
    const effect = (func, glsl, globals = {}) => {
        const instance = new Effect({
            name: func, namespace: 'synth', func, starter: true, globals,
            passes: [{ name: 'main', program: func, inputs: {}, outputs: { color: 'outputTex' } }]
        })
        instance.shaders = { [func]: { glsl, wgsl: '@group(0) @binding(0) var<uniform> size: f32;' } }
        registerEffect(func, instance)
        registerEffect(`synth.${func}`, instance)
        registerOp(`synth.${func}`, { name: func, args: Object.entries(globals).map(([name, spec]) => ({ name, type: spec.type, default: spec.default, uniform: spec.uniform })) })
        registerStarterOps([`synth.${func}`])
    }
    const size = { size: { type: 'float', default: 4, min: 0, max: 8, uniform: 'size' } }
    effect('stillProbe', 'uniform float size;', size)
    effect('movingProbe', 'uniform float size;\nuniform float time;', size)
    const version = dsl => {
        const p = pipeline()
        p.graph = compileGraph(`search synth\n${dsl}`)
        p.sceneStartIndex = () => p.graph.passes.length
        return new StillSurfaces(p).version('o1') > 0
    }
    assert.equal(version('stillProbe(size: 3).write(o1)\nrender(o1)'), true)
    assert.equal(version('movingProbe(size: 3).write(o1)\nrender(o1)'), false)
    assert.equal(version('stillProbe(size: osc(type: oscKind.sine)).write(o1)\nrender(o1)'), false)
})

// A pass that a simulation reads runs with the steps of the simulation. Between two steps a new
// value is there and its picture is not, on a display that is faster than the steps.
await test('the real pipeline: a surface that a simulation reads', async () => {
    class Recorder extends Backend {
        constructor() {
            super(null)
            this.ran = []
        }
        createTexture(id, spec) {
            this.textures.set(id, { id, ...spec })
            return this.textures.get(id)
        }
        destroyTexture(id) { this.textures.delete(id) }
        async init() {}
        async buildProgram(id) { return { handle: id } }
        executePass(pass) { this.ran.push(pass.id) }
        getName() { return 'Recorder' }
        beginFrame() {}
        endFrame() {}
        clearTexture() {}
        resize() {}
    }
    const run = async simulated => {
        const { graph } = pipeline()
        const mix = { id: 'mix', program: 'blit', type: 'render', inputs: { src: 'global_o1', last: 'node_1_state' }, outputs: { color: 'node_1_state' }, uniforms: {} }
        const size = { width: 'screen', height: 'screen', format: 'rgba16f' }
        if (simulated) graph.passes.splice(2, 0, mix)
        Object.assign(graph, { textures: new Map([['node_0_out', size], ['node_1_state', size], ['scene_color', size]]), renderSurface: 'o0' })
        const backend = new Recorder()
        const real = new Pipeline(graph, backend)
        real.setLoopDuration(10)
        await real.init(64, 36)
        const still = new StillSurfaces(real)
        const seen = []
        // A display with 480 frames in a second, and steps at 60.
        for (let frame = 0; frame < 24; frame++) {
            backend.ran.length = 0
            real.render(frame / 4800)
            seen.push([backend.ran.includes('pattern'), still.version('o1') > 0])
        }
        real.dispose()
        return seen
    }
    const alone = await run(false)
    assert.ok(alone.every(([drawn, kept]) => drawn && kept), 'without a simulation it is drawn in every frame, and still')
    const read = await run(true)
    assert.ok(read.some(([drawn]) => !drawn), 'precondition: the pass leaves frames out')
    assert.ok(read.every(([, kept]) => !kept), 'so it may change in every frame')
})

await test('a mean is due when its texture, its part of it or the encoding of color may have changed', () => {
    const still = { version: () => still.now, now: 7, frame: 0 }
    const means = new KeptMeans(still)
    const due = (scale = [1, 1], offset = [0, 0], extended = 0) => means.due(0, 'o1', scale, offset, { globalUniforms: { u_extendedColor: extended } })
    // It is taken in three frames, and then it is kept.
    const five = (...args) => [0, 1, 2, 3, 4].map(() => { still.frame++; return due(...args) })
    const kept = [true, true, true, false, false]
    assert.deepEqual(five(), kept)
    assert.deepEqual(five([2, 1]), kept, 'scale')
    assert.deepEqual(five([2, 1], [0, 0.5]), kept, 'offset')
    assert.deepEqual(five([2, 1], [0, 0.5], 1), kept, 'encoding')
    still.now = 8
    assert.deepEqual(five(), kept, 'texture')
    assert.equal(means.due(1, 'o1', [1, 1], [0, 0], {}), true, 'each column for itself')
    means.forget()
    assert.deepEqual(five(), kept, 'forgotten')
    still.now = 9
    assert.deepEqual([due(), due(), due(), due()], [true, true, true, true], 'more views of the same frame do not count')
    still.now = 0
    assert.deepEqual(five(), [true, true, true, true, true], 'a texture that moves')
    still.now = 8
    assert.deepEqual(five(), kept, 'its last mean is not the one of now')
    const moving = [0.5, 0]
    const drives = [0, 1, 2, 3, 4].map(k => { still.frame++; moving[0] = 0.5 + k / 10; return due([1, 1], moving) })
    assert.deepEqual(drives, [true, true, true, true, true], 'a part of the texture that wanders, written into the same list')
    assert.deepEqual([due([1, 1], moving), five([1, 1], moving)], [true, [true, true, false, false, false]], 'until it stands')
    const alone = new KeptMeans(null)
    assert.deepEqual([1, 2, 3, 4, 5].map(() => alone.due(0, 'o1', [1, 1], [0, 0], {})), [true, true, true, true, true], 'nobody knows')
})

await test('gi() keeps the mean of a still texture until something changes or a frame fails', () => {
    const drawn = []
    const backend = { executePass: pass => drawn.push(pass.id) }
    const p = pipeline()
    const gi = new GiRenderer(backend, 'glsl', 'full', new StillSurfaces(p))
    const state = { globalUniforms: { u_extendedColor: 0 } }
    gi.emitters.textures = [{ surface: 'o1', uvScale: [1, 1], uvOffset: [0, 0] }]
    gi.emitters.textureCount = 1
    gi.world._surfaces.push('o1')
    const frame = () => {
        drawn.length = 0
        p.frameIndex++
        gi.drawMeans(state)
        gi.world.trace(state)
        return drawn.filter(id => /mean/.test(id))
    }
    const both = ['scene_gi_mean_pass_0', 'scene_world_mean_pass_0']
    const five = () => [frame(), frame(), frame(), frame(), frame()]
    const kept = [both, both, both, [], []]
    assert.deepEqual(five(), kept)
    assert.deepEqual(drawn, ['scene_world_trace_pass'], 'the rays go out in every frame')
    p.graph.passes[0].uniforms.size = 5
    assert.deepEqual(five(), kept, 'after a new value')
    gi.forget()
    assert.deepEqual(five(), kept, 'after a frame that failed')
    p.graph.programs.pattern = { ...PATTERN, glsl: `${PATTERN.glsl}\nuniform float time;` }
    assert.deepEqual(five(), [both, both, both, both, both], 'a texture that moves, in every frame')
    for (const [language, uniform] of [['glsl', 'uniform float time;'], ['wgsl', '@group(0) @binding(0) var<uniform> time: f32;']]) {
        p.graph = pipeline().graph
        p.graph.programs.pattern = { [language]: `// animated\r${uniform}` }
        assert.deepEqual(five(), [both, both, both, both, both], `${language} time after a lone CR`)
        p.graph = pipeline().graph
        p.graph.programs.pattern = { [language]: `// ${uniform}\r` }
        assert.deepEqual(five(), kept, `${language} time inside the comment`)
    }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
