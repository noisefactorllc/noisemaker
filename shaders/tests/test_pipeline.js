/**
 * Basic Pipeline Tests
 * Tests the pipeline executor with mock backends
 */

import assert from 'node:assert/strict'
import { Pipeline, createPipeline, evaluateOscillator, evaluateMidi, evaluateAudio, isRuntimeIntegerFunction } from '../src/runtime/pipeline.js'
import { Backend } from '../src/runtime/backend.js'
import { FrameExportQueue } from '../src/runtime/frame-export.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { setCapabilityUse } from '../src/portable/capabilities.js'

const tests = []

function test(name, fn) {
    tests.push({ name, fn })
}

async function runTests() {
    console.log('\n=== Running Pipeline Tests ===\n')
    for (const { name, fn } of tests) {
        try {
            console.log(`Running test: ${name}`)
            await fn()
            console.log(`PASS: ${name}`)
        } catch (e) {
            console.error(`FAIL: ${name}`)
            console.error(e)
            process.exit(1)
        }
    }
}

// Mock backend for testing
class MockBackend extends Backend {
    constructor() {
        super(null)
        this.initCalled = false
        this.passes = []
        this.frameCount = 0
    }

    async init() {
        this.initCalled = true
    }

    createTexture(id, spec) {
        this.textures.set(id, {
            id,
            handle: `mock_texture_${id}`,
            width: spec.width,
            height: spec.height,
            format: spec.format
        })
        return this.textures.get(id)
    }

    destroyTexture(id) {
        this.textures.delete(id)
    }

    async buildProgram(id, spec) {
        return {
            handle: `mock_program_${id}`,
            type: spec.type || 'render'
        }
    }

    executePass(pass, state) {
        // Record the resolved read/write physical texture IDs for every
        // global_ (ping-pong) surface this pass declares in inputs, outputs,
        // or storageTextures,
        // so tests can pin the exact per-iteration binding sequence instead
        // of only observing which passes ran. state.surfaces/writeSurfaces
        // are reused/mutated objects (see Pipeline.getFrameState), so only
        // primitive string IDs are copied out here -- never a reference.
        const surfaceBindings = {}
        for (const ioMap of [pass.inputs, pass.outputs, pass.storageTextures]) {
            if (!ioMap) continue
            for (const texId of Object.values(ioMap)) {
                if (typeof texId !== 'string' || !texId.startsWith('global_')) continue
                const name = texId.slice('global_'.length)
                if (surfaceBindings[name]) continue
                const readTex = state.surfaces[name]
                surfaceBindings[name] = {
                    read: readTex ? readTex.id : undefined,
                    write: state.writeSurfaces[name]
                }
            }
        }

        this.passes.push({
            passId: pass.id,
            program: pass.program,
            frameIndex: state.frameIndex,
            uniforms: pass.uniforms ? { ...pass.uniforms } : undefined,
            operational: {
                entryPoint: pass.entryPoint,
                clear: pass.clear,
                blend: pass.blend,
                drawMode: pass.drawMode,
                drawBuffers: pass.drawBuffers,
                count: pass.count,
                countUniform: pass.countUniform,
                repeat: pass.repeat,
                conditions: pass.conditions,
                viewport: pass.viewport,
                samplerTypes: pass.samplerTypes,
                workgroups: pass.workgroups,
                size: pass.size,
                storageBuffers: pass.storageBuffers,
                storageTextures: pass.storageTextures
            },
            surfaceBindings
        })
    }

    beginFrame() {
        this.frameCount++
    }

    endFrame() {
        // no-op
    }

    resize() {
        // no-op
    }

    async readPixels(textureId) {
        const texture = this.textures.get(textureId)
        return {
            width: texture?.width ?? 1,
            height: texture?.height ?? 1,
            data: new Uint8Array(4)
        }
    }

    getName() {
        return 'Mock'
    }

    static isAvailable() {
        return true
    }
}

test('Pipeline - Initialization', async () => {
    const backend = new MockBackend()
    const graph = {
        passes: [],
        textures: new Map()
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(800, 600)

    if (!backend.initCalled) {
        throw new Error('Backend init not called')
    }

    if (pipeline.width !== 800 || pipeline.height !== 600) {
        throw new Error('Pipeline dimensions not set correctly')
    }

    // Check that surfaces were created (o0-o7 + geo0-geo7 + vol0-vol7 + mesh0-mesh7 = 32)
    if (pipeline.surfaces.size !== 32) {
        throw new Error(`Expected 32 surfaces, got ${pipeline.surfaces.size}`)
    }

    const o0 = pipeline.surfaces.get('o0')
    if (!o0 || !o0.read || !o0.write) {
        throw new Error('Surface o0 not created correctly')
    }
})

test('Pipeline - Dispose destroys all pipeline-owned textures', async () => {
    const backend = new MockBackend()
    const graph = {
        passes: [],
        textures: new Map([
            ['tex_0', { width: 800, height: 600, format: 'rgba8' }]
        ])
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(800, 600)

    // Mesh surfaces are positions/normals/uvs triplets (not read/write), graph
    // textures come from the compiled graph, and runtime-managed textures such
    // as MIDI grids are registered directly with the backend. Dispose must
    // destroy every one of these, each exactly once.
    const meshTriplet = ['global_mesh0_positions', 'global_mesh0_normals', 'global_mesh0_uvs']
    for (const id of meshTriplet) {
        if (!backend.textures.has(id)) {
            throw new Error(`Expected mesh texture ${id} to be created before dispose`)
        }
    }
    if (!backend.textures.has('tex_0')) {
        throw new Error('Expected graph texture to be created before dispose')
    }

    backend.createTexture('midiNoteGrid', { width: 128, height: 16, format: 'rgba32f' })

    // Record every destroyTexture call to verify coverage and that no texture
    // is destroyed more than once.
    const destroyed = []
    const realDestroy = backend.destroyTexture.bind(backend)
    backend.destroyTexture = (id) => {
        destroyed.push(id)
        realDestroy(id)
    }

    pipeline.dispose()

    if (backend.textures.size !== 0) {
        throw new Error(`Expected dispose to destroy all textures, found: ${Array.from(backend.textures.keys()).join(', ')}`)
    }

    for (const id of [...meshTriplet, 'tex_0', 'midiNoteGrid']) {
        const count = destroyed.filter((x) => x === id).length
        if (count !== 1) {
            throw new Error(`Expected ${id} to be destroyed exactly once, got ${count}`)
        }
    }
})

test('Pipeline - Frame Execution', async () => {
    const backend = new MockBackend()
    const graph = {
        passes: [
            {
                id: 'pass_0',
                program: 'test_program',
                inputs: {},
                outputs: { color: 'tex_0' }
            }
        ],
        textures: new Map([
            ['tex_0', { width: 800, height: 600, format: 'rgba8' }]
        ]),
        programs: {
            'test_program': { fragment: 'void main() {}' }
        }
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(800, 600)

    // Render a frame
    pipeline.render(0.016)

    if (backend.frameCount !== 1) {
        throw new Error('Frame not executed')
    }

    if (backend.passes.length !== 1) {
        throw new Error('Pass not executed')
    }

    if (backend.passes[0].passId !== 'pass_0') {
        throw new Error('Wrong pass executed')
    }
})

test('Pipeline - reuse only an unchanged private material field', async () => {
    for (const webgpu of [false, true]) {
        const backend = new MockBackend()
        const field = {
            id: 'relief', name: 'field', effectNamespace: 'materials', program: 'height',
            inputs: {}, outputs: { fragColor: 'relief' }, blend: false,
            uniforms: { zoom: 1, buffing: 0.6, outputMode: 0, phase: 0 }
        }
        const scene = { id: 'light', inputs: { fieldTex: 'relief' }, outputs: {}, program: 'light' }
        const graph = {
            passes: [field, scene],
            programs: { height: { fragment: 'void main() {}' }, light: { fragment: 'void main() {}' } },
            textures: new Map([['relief', { width: 'screen', height: 'screen', format: 'rgba16f' }]])
        }
        const pipeline = new Pipeline(graph, backend)
        await pipeline.init(1280, 720)
        const names = ['fullResolution', 'viewMatrix', 'viewTanHalfFov', 'zoom', 'buffing', 'outputMode']
        const reflect = () => webgpu
            ? { bindings: names.map(name => ({ type: 'uniform', name })) }
            : { uniforms: Object.fromEntries(names.map(name => [name, {}])) }
        backend.programs.set('height', reflect())
        let frame = 0
        function draw(expected) {
            backend.passes.length = 0
            pipeline.render(++frame / 60)
            assert.deepEqual(backend.passes.map(p => p.passId), expected ? ['relief', 'light'] : ['light'])
        }
        draw(true)
        field.uniforms.phase = 0.7
        draw(false)
        field.uniforms.buffing = 0.4
        draw(true)
        draw(false)
        field.uniforms.outputMode = 2
        draw(true)
        field.uniforms.zoom = 1.1
        draw(true)
        draw(false)
        pipeline.viewContext.viewMatrix[12] = 2
        pipeline.viewContext.hold()
        draw(true)
        draw(false)
        pipeline.viewContext.viewMatrix[12] = 3
        draw(true)
        pipeline.viewContext.tanHalfFov *= 2
        draw(true)
        backend.textures.set('relief', { ...backend.textures.get('relief') })
        draw(true)
        backend.programs.set('height', reflect())
        draw(true)
        draw(false)
        pipeline.resize(640, 360)
        draw(true)
        pipeline._textureAliases.set('relief', 'relief')
        draw(true)
        draw(true)
        pipeline._textureAliases.clear()
        names.push('time')
        backend.programs.set('height', reflect())
        draw(true)
        draw(true)
    }
})

test('Pipeline - reuse fixed scenery fields only through a chain of unchanged private inputs', async () => {
    for (const webgpu of [false, true]) {
        const backend = new MockBackend()
        const field = (id, src) => ({
            id, program: id, effectNamespace: 'scenery', inputs: src ? { src } : {},
            outputs: { color: id }, uniforms: { time: 0 }
        })
        const passes = [field('atlas'), field('land', 'atlas'), field('grass', 'land'),
            field('sky', 'atlas'), field('scene', 'sky')]
        const graph = {
            renderSurface: 'o0',
            passes: [...passes, { id: 'copy', program: 'blit', inputs: { src: 'scene' }, outputs: { color: 'global_o0' } }],
            programs: Object.fromEntries([...passes, { id: 'blit' }].map(p => [p.id, { fragment: 'void main() {}' }])),
            textures: new Map(passes.map(p => [p.id, { width: 16, height: 16, format: 'rgba16f' }]))
        }
        const pipeline = new Pipeline(graph, backend)
        await pipeline.init(64, 64)
        backend.gl = { SAMPLER_2D: 35678 }
        function reflect(input, animated) {
            return webgpu ? { bindings: [
                ...(input ? [{ type: 'texture', name: 'src' }] : []),
                ...(animated ? [{ type: 'uniform', name: 'params' }] : [])
            ] } : { uniforms: {
                ...(input ? { src: { type: backend.gl.SAMPLER_2D } } : {}),
                ...(animated ? { time: {} } : {})
            } }
        }
        for (const pass of passes) backend.programs.set(pass.id, reflect(pass.inputs.src, pass.id === 'sky'))
        const all = ['atlas', 'land', 'grass']
        let frame = 0
        function draw(expected) {
            backend.passes.length = 0
            pipeline.render(++frame / 60)
            assert.deepEqual(backend.passes.map(p => p.passId), [...expected, 'sky', 'scene', 'copy'])
        }
        draw(all)
        draw([])
        backend.textures.set('land', { ...backend.textures.get('land') })
        draw(['land', 'grass'])
        draw([])
        backend.programs.set('atlas', reflect(false, true))
        draw(all)
        draw(all)
        backend.programs.set('atlas', reflect(false, false))
        draw(all)
        draw([])
        pipeline._textureAliases.set('atlas', 'atlas')
        draw(all)
        draw(all)
        pipeline._textureAliases.clear()
        draw(all)
        draw([])
        passes[2].inputs.src = 'atlas'
        draw(['grass'])
        draw([])
        pipeline.resize(32, 32)
        draw(all)
        draw([])
        backend.endFrame = () => { throw new Error('discarded') }
        assert.throws(() => draw([]), /discarded/)
        delete backend.endFrame
        draw(all)
        draw([])
        graph.textures.get('atlas').mipmaps = true
        pipeline.resize(64, 64)
        draw(all)
        draw(all)
        pipeline.dispose({ backendLost: true })
        assert.equal(pipeline._privateFields, null)
    }
})


test('Pipeline - a cleared or aborted simulation step must redraw material relief', async () => {
    const backend = new MockBackend()
    const field = {
        id: 'relief', name: 'field', effectNamespace: 'materials', program: 'height',
        inputs: {}, outputs: { fragColor: 'relief' }, uniforms: { zoom: 1 }
    }
    const graph = {
        passes: [
            field,
            { id: 'feedback', program: 'mix', inputs: { surface: 'relief', previous: 'prior' }, outputs: { color: 'prior' } },
            { id: 'copy', program: 'mix', inputs: { image: 'prior' }, outputs: { color: 'global_o0' } }
        ],
        programs: { height: { fragment: 'void main() {}' }, mix: { fragment: 'void main() {}' } },
        textures: new Map(['relief', 'prior'].map(id => [id, { width: 16, height: 16, format: 'rgba16f' }]))
    }
    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(16, 16)
    backend.programs.set('height', { uniforms: { zoom: {} } })
    const cleared = new Set()
    backend.clearTexture = key => cleared.add(key)
    function render(frame) {
        backend.passes.length = 0
        pipeline.render(frame / 600)
        return backend.passes.some(p => p.passId === 'relief')
    }
    assert.equal(render(0), true)
    assert.equal(render(1), false)
    pipeline.resetSimulation()
    assert.ok(cleared.has('relief'))
    assert.equal(render(0), true)
    assert.equal(render(1), false)
    field.uniforms.zoom = 2
    backend.endFrame = () => { throw new Error('discarded command buffer') }
    assert.throws(() => render(2), /discarded command buffer/)
    delete backend.endFrame
    render(2)
    assert.deepEqual(backend.passes.map(p => p.passId), ['copy'])
    assert.equal(render(3), true)
    assert.equal(render(4), false)
})

test('Pipeline - Global Uniforms', async () => {
    const backend = new MockBackend()
    const graph = { passes: [], textures: new Map() }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(800, 600)

    pipeline.render(1.5)

    const uniforms = pipeline.globalUniforms

    if (uniforms.time !== 1.5) {
        throw new Error(`Expected time=1.5, got ${uniforms.time}`)
    }

    if (uniforms.frame !== 0) {
        throw new Error(`Expected frame=0, got ${uniforms.frame}`)
    }

    if (!uniforms.resolution || uniforms.resolution[0] !== 800) {
        throw new Error('Resolution uniform not set correctly')
    }
})

test('Pipeline - Frame deltas across normalized loop boundaries', async () => {
    for (const duration of [30, 10]) {
        const pipeline = new Pipeline({ passes: [], textures: new Map() }, new MockBackend())
        await pipeline.init(8, 8)
        pipeline.setAnimationDuration(duration)
        const step = 1 / (60 * duration)
        const frames = [
            [1 - 2 * step, 0],
            [1 - step, step],
            [0, step],
            [step, step],
            [2 * step, step]
        ]
        for (const [time, expected] of frames) {
            pipeline.render(time)
            const actual = pipeline.globalUniforms.deltaTime
            if (!(Math.abs(actual - expected) <= 1e-9)) {
                throw new Error(`At time ${time} in a ${duration}s loop, expected deltaTime ${expected}, got ${actual}`)
            }
        }
    }
})

test('Pipeline - Synchronized time is the reference for the next frame', async () => {
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, new MockBackend())
    await pipeline.init(8, 8)
    pipeline.syncTime(0)
    pipeline.render(0.25)
    if (pipeline.globalUniforms.deltaTime !== 0.25) throw new Error('Expected one quarter of a loop since syncTime(0)')
    pipeline.syncTime(0.75)
    pipeline.render(0.75)
    if (pipeline.globalUniforms.deltaTime !== 0) throw new Error('A frame at the synchronized time must have zero deltaTime')
})

test('Pipeline - Dimension Resolution', async () => {
    const backend = new MockBackend()
    const graph = { passes: [], textures: new Map() }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(1000, 800)

    // Test different dimension specs
    const testCases = [
        { spec: 100, expected: 100 },
        { spec: 'screen', expected: 1000 },
        { spec: '50%', expected: 500 },
        { spec: '25%', expected: 250 },
        { spec: { scale: 0.5 }, expected: 500 },
        { spec: { scale: 2.0 }, expected: 2000 },
        { spec: { scale: 0.1, clamp: { min: 200, max: 400 } }, expected: 200 }
    ]

    for (const tc of testCases) {
        const result = pipeline.resolveDimension(tc.spec, 1000)
        if (result !== tc.expected) {
            throw new Error(`Dimension ${JSON.stringify(tc.spec)}: expected ${tc.expected}, got ${result}`)
        }
    }
})

test('Pipeline - resolveDimension handles null, zero screenDivide, non-finite inputs, and fractional clamps', () => {
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, new MockBackend())
    const diagCountBefore = pipeline.diagnostics.records.length

    // null and undefined specs fall back to screenSize without throwing or recording diagnostics
    if (pipeline.resolveDimension(null, 512) !== 512) {
        throw new Error(`Expected null spec to fall back to 512, got ${pipeline.resolveDimension(null, 512)}`)
    }
    if (pipeline.resolveDimension(undefined, 512) !== 512) {
        throw new Error(`Expected undefined spec to fall back to 512`)
    }
    if (pipeline.diagnostics.records.length !== diagCountBefore) {
        throw new Error(`Expected null/undefined specs to record no diagnostics, got ${pipeline.diagnostics.records.length - diagCountBefore}`)
    }

    // screenDivide rejects zero, negative, and non-finite divisors
    const divideCases = [
        [{ screenDivide: 'zoom', default: 1 }, { zoom: 0 }, 512],
        [{ screenDivide: 'zoom', default: 4 }, { zoom: 0 }, 128],
        [{ screenDivide: 'zoom', default: 4 }, { zoom: -2 }, 128],
        [{ screenDivide: 'zoom', default: 0 }, {}, 512],
        [{ screenDivide: 'zoom', default: -3 }, {}, 512],
        [{ screenDivide: 'zoom', default: NaN }, { zoom: Infinity }, 512],
    ]
    for (const [spec, uniforms, expected] of divideCases) {
        const actual = pipeline.resolveDimension(spec, 512, uniforms)
        if (!Number.isInteger(actual) || actual !== expected) {
            throw new Error(`screenDivide ${JSON.stringify(spec)} with ${JSON.stringify(uniforms)}: expected ${expected}, got ${actual}`)
        }
    }

    // Non-finite numeric, percentage, param, and scale specs fall back to a finite integer >= min
    for (const spec of [NaN, Infinity, -Infinity, 'abc%', '1e309%', { scale: NaN }, { scale: Infinity }, { param: 'x', power: 1000, default: Infinity }]) {
        const actual = pipeline.resolveDimension(spec, 512, { x: 10 })
        if (!Number.isInteger(actual) || !Number.isFinite(actual) || actual < 1) {
            throw new Error(`Non-finite spec ${String(spec)} must return finite integer >= 1, got ${actual}`)
        }
        if (actual !== 512) {
            throw new Error(`Non-finite spec ${String(spec)} expected fallback 512, got ${actual}`)
        }
    }

    // Scale clamp outputs are floored to integers and guard non-finite clamp bounds
    const clampCases = [
        [{ scale: 0.001, clamp: { min: 1.5, max: 10.7 } }, 100, 1],
        [{ scale: 0.001, clamp: { min: 5.9, max: 10.7 } }, 100, 5],
        [{ scale: 10, clamp: { min: 1.5, max: 10.7 } }, 100, 10],
        [{ scale: 0.5, clamp: { min: NaN, max: Infinity } }, 100, 50],
    ]
    for (const [spec, screen, expected] of clampCases) {
        const actual = pipeline.resolveDimension(spec, screen)
        if (!Number.isInteger(actual) || actual !== expected) {
            throw new Error(`scale clamp ${JSON.stringify(spec)}: expected integer ${expected}, got ${actual}`)
        }
    }
})

test('Pipeline - Func texture dimensions use authored numeric defaults before UI updates', () => {
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, new MockBackend())
    const wrapper = { fn() { throw new Error('Texture allocation must not execute Func callbacks') }, min: 1, max: 64 }
    const cases = [
        [{ screenDivide: 'zoom_chain_0', default: 32 }, { zoom_chain_0: wrapper }, 8],
        [{ param: 'stateSize_node_1', default: 256 }, { stateSize_node_1: wrapper }, 256],
        [{ param: 'volumeSize_chain_0', default: 64 }, { volumeSize_chain_0: wrapper }, 64],
        [{ param: 'volumeSize_chain_0', power: 2, default: 4096 }, { volumeSize_chain_0: wrapper }, 4096],
        [{ param: 'size', paramDefault: 3, multiply: 2, power: 2 }, { size: wrapper }, 36],
        [{ screenDivide: 'zoom_chain_0', default: 32 }, { zoom_chain_0: 16 }, 16],
        [{ param: 'stateSize_node_1', default: 256 }, { stateSize_node_1: 128 }, 128],
        [{ param: 'volumeSize_chain_0', power: 2, default: 4096 }, { volumeSize_chain_0: 16 }, 256]
    ]
    for (const [spec, uniforms, expected] of cases) {
        const actual = pipeline.resolveDimension(spec, 256, uniforms)
        if (actual !== expected) {
            throw new Error(`Texture dimension ${JSON.stringify(spec)}: expected ${expected}, got ${actual}`)
        }
    }
})

test('Pipeline - resolveDimension falls back for invalid references and numeric operands', () => {
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, new MockBackend())

    for (const invalid of [Symbol('size'), 2n, Object.create(null)]) {
        const cases = [
            ['param reference', { param: invalid, paramDefault: 24 }, {}, 24],
            ['param uniform', { param: 'x', power: 0, default: 40 }, { x: invalid }, 40],
            ['param default', { param: 'x', paramDefault: invalid }, {}, 512],
            ['multiply', { param: 'x', multiply: invalid, default: 40 }, { x: 8 }, 40],
            ['power', { param: 'x', power: invalid }, { x: 8 }, 512],
            ['computed default', { param: 'x', multiply: 2, default: invalid }, {}, 512],
            ['screenDivide reference', { screenDivide: invalid, default: 4 }, {}, 128],
            ['screenDivide uniform', { screenDivide: 'x', default: 4 }, { x: invalid }, 128],
            ['screenDivide default', { screenDivide: 'x', default: invalid }, {}, 512],
            ['scale', { scale: invalid }, {}, 512],
        ]
        for (const [name, spec, uniforms, expected] of cases) {
            const actual = pipeline.resolveDimension(spec, 512, uniforms)
            if (actual !== expected) {
                throw new Error(`${name} (${typeof invalid}): expected ${expected}, got ${actual}`)
            }
        }
    }
})

test('Pipeline - dimension and volume uniform names require strings', () => {
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, new MockBackend())
    const spec = { param: 'volumeSize_chain_0' }

    for (const invalid of [null, 2, Symbol('volumeSize'), 2n, Object.create(null)]) {
        if (pipeline.isVolumeSizeUniform(invalid) !== false) {
            throw new Error(`Expected non-string volume uniform name (${typeof invalid}) to be rejected`)
        }
        if (pipeline.dimensionReferencesScopedParam(spec, invalid) !== false) {
            throw new Error(`Expected non-string scoped parameter name (${typeof invalid}) to be rejected`)
        }
    }
    if (!pipeline.isVolumeSizeUniform(spec.param) ||
        !pipeline.dimensionReferencesScopedParam(spec, 'volumeSize')) {
        throw new Error('Expected the scoped volumeSize uniform to match')
    }
})

test('Pipeline - clampVolumeSize leaves non-finite and non-positive sizes unchanged', () => {
    const backend = new MockBackend()
    backend.capabilities.maxTextureSize = 4096
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)

    for (const size of [NaN, Infinity, -Infinity, -128, 0, -0]) {
        const actual = pipeline.clampVolumeSize(size)
        if (!Object.is(actual, size)) {
            throw new Error(`Expected invalid volume size ${size} to be returned unchanged, got ${actual}`)
        }
    }
    if (pipeline._warnedVolumeClamps?.size) {
        throw new Error('Expected invalid volume sizes to produce no clamp warnings')
    }
})

test('Pipeline - Func sizing allocates scoped textures and resizes after host values arrive', async () => {
    const backend = new MockBackend()
    const fnValue = { fn: () => 8 }
    const graph = {
        passes: [{ id: 'func_sizing', program: 'test_program', inputs: {}, outputs: {
            state: 'global_ca_state_chain_0', positions: 'global_xyz_node_1'
        }, uniforms: {
            zoom_chain_0: fnValue,
            stateSize_node_1: fnValue,
            volumeSize_chain_0: fnValue
        } }],
        programs: { test_program: { fragment: 'void main() {}' } },
        textures: new Map([
            ['global_ca_state_chain_0', {
                width: { screenDivide: 'zoom_chain_0', default: 32 },
                height: { screenDivide: 'zoom_chain_0', default: 32 }
            }],
            ['global_xyz_node_1', {
                width: { param: 'stateSize_node_1', default: 256 },
                height: { param: 'stateSize_node_1', default: 256 }
            }],
            ['node_0_volumeCache', {
                width: { param: 'volumeSize_chain_0', default: 64 },
                height: { param: 'volumeSize_chain_0', power: 2, default: 4096 }
            }]
        ])
    }
    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(256, 256)

    const expectSize = (id, width, height) => {
        const texture = backend.textures.get(id)
        if (texture?.width !== width || texture?.height !== height) {
            throw new Error(`${id}: expected ${width}x${height}, got ${texture?.width}x${texture?.height}`)
        }
    }
    expectSize('global_ca_state_chain_0_read', 8, 8)
    expectSize('global_ca_state_chain_0_write', 8, 8)
    expectSize('global_xyz_node_1_read', 256, 256)
    expectSize('global_xyz_node_1_write', 256, 256)
    expectSize('node_0_volumeCache', 64, 4096)

    pipeline.setUniform('zoom_chain_0', 8)
    pipeline.setUniform('stateSize_node_1', 128)
    pipeline.setUniform('volumeSize_chain_0', 16)
    expectSize('global_ca_state_chain_0_read', 32, 32)
    expectSize('global_ca_state_chain_0_write', 32, 32)
    expectSize('global_xyz_node_1_read', 128, 128)
    expectSize('global_xyz_node_1_write', 128, 128)
    expectSize('node_0_volumeCache', 16, 256)
})

test('Pipeline - Surface Double Buffering', async () => {
    const backend = new MockBackend()
    const graph = { passes: [], textures: new Map(), renderSurface: 'o0' }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(800, 600)

    const o0 = pipeline.surfaces.get('o0')
    const initialRead = o0.read
    const initialWrite = o0.write

    // Render a frame - should swap buffers
    pipeline.render(0)

    const afterRead = o0.read
    const afterWrite = o0.write

    if (afterRead !== initialWrite) {
        throw new Error('Read buffer not swapped correctly')
    }

    if (afterWrite !== initialRead) {
        throw new Error('Write buffer not swapped correctly')
    }
})

test('Pipeline - Repeat Pass Binding Sequence (seed -> repeat -> final)', async () => {
    // Regression test for repeat-pass ping-pong desynchronization after a
    // non-repeat seed pass. Mirrors the shape used by effects like
    // filter/median and synth/navierStokes: a non-repeat seed pass writes a
    // global_ surface, a repeat: pass reads/writes it N times, and a final
    // pass consumes the last iteration's write.
    //
    // Pre-fix, swapIterationBuffers() (renamed adoptIterationBindings()) recomputed
    // the read/write swap from the stale cross-frame `this.surfaces` record instead
    // of adopting the frame-local maps that updateFrameSurfaceBindings() had just
    // advanced -- and then clobbered those frame-local maps with the recomputed
    // (wrong) values. Because the seed pass is non-repeat, it never called
    // swapIterationBuffers(), so `this.surfaces` was still at its pre-frame value
    // when the repeat pass's first iteration finished. Tracing it through by hand
    // with physical buffers A (initial read) / B (initial write): the seed pass
    // writes B, so iteration 0 correctly read B. But the post-iteration clobber
    // then swapped the still-pre-frame `this.surfaces` record ({read: A, write: B})
    // and wrote that BACK into the frame maps as {read: B, write: A} -- undoing
    // updateFrameSurfaceBindings()'s correct advance to {read: A, write: B}. So
    // iteration 1 re-read B instead of A (iteration 0's write), silently redoing
    // iteration 0's work instead of advancing. A requested repeat: 3 therefore only
    // produced 2 distinct simulation steps (repeat of N behaved as N-1; repeat of 2
    // behaved as 1), and the final pass read B instead of A. Post-fix, the sequence
    // strictly alternates and this test's assertions hold.
    const backend = new MockBackend()
    const graph = {
        passes: [
            {
                id: 'seed',
                program: 'seed_program',
                inputs: {},
                outputs: { fragColor: 'global_state' }
            },
            {
                id: 'repeatPass',
                program: 'repeat_program',
                repeat: 3,
                inputs: { bufTex: 'global_state' },
                outputs: { fragColor: 'global_state' }
            },
            {
                id: 'final',
                program: 'final_program',
                inputs: { bufTex: 'global_state' },
                outputs: { color: 'tex_0' }
            }
        ],
        textures: new Map([
            ['tex_0', { width: 800, height: 600, format: 'rgba8' }]
        ]),
        programs: {
            'seed_program': { fragment: 'void main() {}' },
            'repeat_program': { fragment: 'void main() {}' },
            'final_program': { fragment: 'void main() {}' }
        }
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(800, 600)

    // The two physical buffer IDs never change -- only which one is bound as
    // "read" vs "write" changes. Capture them before render() so assertions
    // below read as buffer identities rather than magic strings.
    const stateSurface = pipeline.surfaces.get('state')
    const A = stateSurface.read
    const B = stateSurface.write

    pipeline.render(0)

    // seed (1) + repeatPass (3 iterations) + final (1) = 5 executed passes
    if (backend.passes.length !== 5) {
        throw new Error(`Expected 5 executed pass iterations, got ${backend.passes.length}`)
    }

    const [seedEntry, iter0, iter1, iter2, finalEntry] = backend.passes

    if (seedEntry.surfaceBindings.state.write !== B) {
        throw new Error(`Expected seed pass to write ${B}, wrote ${seedEntry.surfaceBindings.state.write}`)
    }

    if (iter0.surfaceBindings.state.read !== B) {
        throw new Error(`Expected repeat iteration 0 to read the seed pass's write buffer (${B}), read ${iter0.surfaceBindings.state.read}`)
    }
    if (iter0.surfaceBindings.state.write !== A) {
        throw new Error(`Expected repeat iteration 0 to write ${A}, wrote ${iter0.surfaceBindings.state.write}`)
    }

    // The load-bearing assertion: this fails on the pre-fix code, where
    // iteration 1 re-reads the seed buffer (B) instead of iteration 0's
    // write (A).
    if (iter1.surfaceBindings.state.read !== A) {
        throw new Error(`Expected repeat iteration 1 to read iteration 0's write (${A}), read ${iter1.surfaceBindings.state.read} instead (pre-fix bug: re-reads the seed buffer)`)
    }
    if (iter1.surfaceBindings.state.write !== B) {
        throw new Error(`Expected repeat iteration 1 to write ${B}, wrote ${iter1.surfaceBindings.state.write}`)
    }

    if (iter2.surfaceBindings.state.read !== B) {
        throw new Error(`Expected repeat iteration 2 to read iteration 1's write (${B}), read ${iter2.surfaceBindings.state.read}`)
    }
    if (iter2.surfaceBindings.state.write !== A) {
        throw new Error(`Expected repeat iteration 2 to write ${A}, wrote ${iter2.surfaceBindings.state.write}`)
    }

    if (finalEntry.surfaceBindings.state.read !== A) {
        throw new Error(`Expected final pass to read iteration 2's write (${A}), read ${finalEntry.surfaceBindings.state.read}`)
    }
})

test('Pipeline - Repeat Pass Binding Sequence (self-seeding, persists across frames)', async () => {
    // Covers the other shipped repeat topology: a single repeat: pass that is
    // the surface's only writer (the shape used by synth/reactionDiffusion,
    // where "simulate" reads and writes global_rd_state every iteration with
    // no separate seed pass). Unlike the seed-then-repeat topology above,
    // nothing desyncs `this.surfaces` from the frame-local maps before this
    // pass's first iteration runs each frame, so -- traced by hand the same
    // way -- this sequence comes out correct both pre- and post-fix. It's
    // pinned here anyway to guard the invariant for this topology too,
    // including cross-frame persistence via swapBuffers()'s state-surface
    // path, which the single-frame test above never exercises.
    const backend = new MockBackend()
    const graph = {
        passes: [
            {
                id: 'simulate',
                program: 'rdFb',
                repeat: 2,
                inputs: { bufTex: 'global_rd_state' },
                outputs: { fragColor: 'global_rd_state' }
            }
        ],
        textures: new Map(),
        programs: {
            'rdFb': { fragment: 'void main() {}' }
        }
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(800, 600)

    const rdState = pipeline.surfaces.get('rd_state')
    const A = rdState.read
    const B = rdState.write

    // Frame 1
    pipeline.render(0)

    if (backend.passes.length !== 2) {
        throw new Error(`Expected 2 executed pass iterations in frame 1, got ${backend.passes.length}`)
    }

    const [f1iter0, f1iter1] = backend.passes

    if (f1iter0.surfaceBindings.rd_state.read !== A || f1iter0.surfaceBindings.rd_state.write !== B) {
        throw new Error(`Expected frame 1 iteration 0 to read ${A}/write ${B}, got read ${f1iter0.surfaceBindings.rd_state.read}/write ${f1iter0.surfaceBindings.rd_state.write}`)
    }

    // Iteration 1 must read iteration 0's write, not re-read A.
    if (f1iter1.surfaceBindings.rd_state.read !== f1iter0.surfaceBindings.rd_state.write) {
        throw new Error(`Expected frame 1 iteration 1 to read iteration 0's write (${f1iter0.surfaceBindings.rd_state.write}), read ${f1iter1.surfaceBindings.rd_state.read} instead`)
    }

    const frame1LastWrite = f1iter1.surfaceBindings.rd_state.write

    // Frame 2, one simulation step later: global_rd_state is state, so the
    // pass runs once per grid step of the fixed-step clock (1 / 600 of a
    // 10-second loop).
    backend.passes = []
    pipeline.render(1 / 600)

    if (backend.passes.length !== 2) {
        throw new Error(`Expected 2 executed pass iterations in frame 2, got ${backend.passes.length}`)
    }

    const [f2iter0, f2iter1] = backend.passes

    // The end-of-frame persisted record must carry frame 1's last write
    // forward as frame 2's first read.
    if (f2iter0.surfaceBindings.rd_state.read !== frame1LastWrite) {
        throw new Error(`Expected frame 2 iteration 0 to read frame 1's last write (${frame1LastWrite}), read ${f2iter0.surfaceBindings.rd_state.read} instead`)
    }

    if (f2iter1.surfaceBindings.rd_state.read !== f2iter0.surfaceBindings.rd_state.write) {
        throw new Error(`Expected frame 2 iteration 1 to read iteration 0's write (${f2iter0.surfaceBindings.rd_state.write}), read ${f2iter1.surfaceBindings.rd_state.read} instead`)
    }
})

// The next three graphs hold state, so each render is one grid step of the
// fixed-step clock (1 / 600 of a 10-second loop), and `frame` counts steps.
test('Pipeline - Custom feedback surface survives a skipped pass', async () => {
    const backend = new MockBackend()
    const graph = {
        passes: [{
            id: 'update_memory',
            program: 'feedback',
            inputs: { previous: 'global_memory' },
            outputs: { color: 'global_memory' },
            conditions: { skipIf: [{ uniform: 'frame', equals: 1 }] }
        }],
        textures: new Map([['global_memory', {
            width: 'screen', height: 'screen', format: 'rgba16f', persistent: true
        }]]),
        programs: { feedback: { fragment: 'void main() {}' } }
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(16, 16)

    pipeline.render(0)
    const firstWrite = backend.passes[0].surfaceBindings.memory.write

    backend.passes = []
    pipeline.render(1 / 600)
    if (backend.passes.length !== 0) {
        throw new Error('Feedback pass should be skipped on frame 1')
    }

    pipeline.render(2 / 600)
    const resumedRead = backend.passes[0].surfaceBindings.memory.read
    if (resumedRead !== firstWrite) {
        throw new Error(`Expected resumed feedback to read ${firstWrite}, got ${resumedRead}`)
    }
})

test('Pipeline - Write-first persistent surface survives consecutive skipped passes', async () => {
    const backend = new MockBackend()
    const graph = {
        passes: [
            { id: 'update_memory', program: 'update', inputs: {},
              outputs: { color: 'global_memory' },
              conditions: { runIf: [{ uniform: 'frame', equals: 0 }] } },
            { id: 'show_memory', program: 'show',
              inputs: { source: 'global_memory' }, outputs: { color: 'result' } }
        ],
        textures: new Map([
            ['global_memory', { width: 'screen', height: 'screen', format: 'rgba16f', persistent: true }],
            ['result', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample'] }]
        ]),
        programs: { update: { fragment: 'void main() {}' }, show: { fragment: 'void main() {}' } }
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(16, 16)
    pipeline.render(0)
    const firstWrite = backend.passes[0].surfaceBindings.memory.write

    for (const time of [1 / 600, 2 / 600, 3 / 600]) {
        backend.passes = []
        pipeline.render(time)
        if (backend.passes.length !== 1 || backend.passes[0].passId !== 'show_memory') {
            throw new Error('Expected only the show pass after the initial write')
        }
        const observedRead = backend.passes[0].surfaceBindings.memory.read
        if (observedRead !== firstWrite) {
            throw new Error(`Expected persistent read ${firstWrite} after skipped update, got ${observedRead}`)
        }
    }
})

test('Pipeline - Storage-only feedback surface survives a skipped pass', async () => {
    const backend = new MockBackend()
    const graph = {
        passes: [{
            id: 'update_storage_memory',
            program: 'storageFeedback',
            inputs: { previous: 'global_storage_memory' },
            storageTextures: { result: 'global_storage_memory' },
            conditions: { skipIf: [{ uniform: 'frame', equals: 1 }] }
        }],
        textures: new Map([['global_storage_memory', {
            width: 'screen', height: 'screen', format: 'rgba16f', persistent: true
        }]]),
        programs: { storageFeedback: { fragment: 'void main() {}' } }
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(16, 16)

    pipeline.render(0)
    const firstWrite = backend.passes[0].surfaceBindings.storage_memory.write

    backend.passes = []
    pipeline.render(1 / 600)
    if (backend.passes.length !== 0) {
        throw new Error('Storage feedback pass should be skipped on frame 1')
    }

    pipeline.render(2 / 600)
    const resumedRead = backend.passes[0].surfaceBindings.storage_memory.read
    if (resumedRead !== firstWrite) {
        throw new Error(`Expected resumed storage feedback to read ${firstWrite}, got ${resumedRead}`)
    }
})

test('Pipeline - Scratch surface written before read keeps display-style swap', async () => {
    const backend = new MockBackend()
    const graph = {
        passes: [
            { id: 'clear', program: 'clear', inputs: {}, outputs: { color: 'global_scratch' } },
            { id: 'deposit', program: 'deposit', blend: true,
              inputs: {}, outputs: { color: 'global_scratch' } },
            { id: 'consume', program: 'consume',
              inputs: { source: 'global_scratch' }, outputs: { color: 'result' } }
        ],
        textures: new Map(),
        programs: {
            clear: { fragment: 'void main() {}' },
            deposit: { fragment: 'void main() {}' },
            consume: { fragment: 'void main() {}' }
        }
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(16, 16)

    pipeline.render(0)
    const firstDepositWrite = backend.passes[1].surfaceBindings.scratch.write
    if (backend.passes[2].surfaceBindings.scratch.read !== firstDepositWrite) {
        throw new Error('Consumer should sample the deposit pass within the same frame')
    }

    backend.passes = []
    pipeline.render(0.016)
    const nextClearWrite = backend.passes[0].surfaceBindings.scratch.write
    if (nextClearWrite !== firstDepositWrite) {
        throw new Error(`Expected next clear to overwrite prior deposit target ${firstDepositWrite}, got ${nextClearWrite}`)
    }
})

test('Pipeline - Pass Condition Skip', async () => {
    const backend = new MockBackend()
    const graph = {
        passes: [
            {
                id: 'pass_0',
                program: 'always_run',
                inputs: {},
                outputs: { color: 'tex_0' }
            },
            {
                id: 'pass_1',
                program: 'conditional',
                inputs: {},
                outputs: { color: 'tex_1' },
                conditions: {
                    skipIf: [{ uniform: 'frame', equals: 0 }]
                }
            }
        ],
        textures: new Map(),
        programs: {
            'always_run': { fragment: 'void main() {}' },
            'conditional': { fragment: 'void main() {}' }
        }
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(800, 600)

    // First frame - pass_1 should be skipped
    pipeline.render(0)

    if (backend.passes.length !== 1) {
        throw new Error(`Expected 1 pass executed, got ${backend.passes.length}`)
    }

    if (backend.passes[0].passId !== 'pass_0') {
        throw new Error('Wrong pass executed in first frame')
    }

    // Second frame - both passes should run
    backend.passes = []
    pipeline.render(0.016)

    if (backend.passes.length !== 2) {
        throw new Error(`Expected 2 passes executed in second frame, got ${backend.passes.length}`)
    }
})

test('Pipeline - Render Surface Selection', async () => {
    // Test that graph.renderSurface determines which surface is presented

    // Track which surface was presented
    let presentedTextureId = null

    class RenderSurfaceBackend extends MockBackend {
        present(textureId) {
            presentedTextureId = textureId
        }
    }

    const backend = new RenderSurfaceBackend()

    // Create a graph that specifies o2 as the render surface
    const graph = {
        passes: [],
        textures: new Map(),
        renderSurface: 'o2'  // Explicitly render o2 instead of default o0
    }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(400, 300)

    // Verify o2 surface exists
    const o2 = pipeline.surfaces.get('o2')
    if (!o2) {
        throw new Error('o2 surface should exist')
    }

    // Capture the expected texture ID before render (render swaps buffers after presenting)
    const expectedTextureId = o2.read

    // Render a frame
    pipeline.render(0)

    // Verify o2 was presented (from the read texture before the swap)
    if (presentedTextureId !== expectedTextureId) {
        throw new Error(`Expected o2's read texture (${expectedTextureId}) to be presented, got ${presentedTextureId}`)
    }
})

test('Pipeline - No Render Surface Skips Present', async () => {
    // Without explicit renderSurface, present() should not be called
    // but swapBuffers and frameIndex should still advance

    let presentCalled = false

    class NoPresentBackend extends MockBackend {
        present() {
            presentCalled = true
        }
    }

    const backend = new NoPresentBackend()
    const graph = { passes: [], textures: new Map() }

    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(400, 300)

    const o0 = pipeline.surfaces.get('o0')
    const initialRead = o0.read
    const initialWrite = o0.write

    pipeline.render(0)

    if (presentCalled) {
        throw new Error('present() should not be called without renderSurface')
    }

    // Buffers should still swap
    if (o0.read !== initialWrite || o0.write !== initialRead) {
        throw new Error('Buffers should swap even without renderSurface')
    }
})

test('Pipeline - Sinks configure across the lifecycle and submit the pre-swap render texture', async () => {
    class PresentingBackend extends MockBackend {
        constructor() {
            super()
            this.presented = []
        }

        present(textureId) {
            this.presented.push(textureId)
        }
    }

    const backend = new PresentingBackend()
    const pipeline = new Pipeline({ passes: [], textures: new Map(), renderSurface: 'o2' }, backend)
    const configurations = []
    const descriptorKeySets = []
    const frames = []
    let earlyCloses = 0
    const earlySink = {
        configure(descriptor) {
            configurations.push({ sink: 'early', ...descriptor })
            descriptorKeySets.push(Object.keys(descriptor).sort())
        },
        submit(textureId, timestamp) { frames.push(['early', textureId, timestamp]); return true },
        close() { earlyCloses++ }
    }

    const removeEarly = pipeline.addSink(earlySink)
    if (configurations.length !== 0) {
        throw new Error('A sink registered before init must wait for the first resize')
    }

    await pipeline.init(400, 300)

    const lateSink = {
        configure(descriptor) {
            configurations.push({ sink: 'late', ...descriptor })
            descriptorKeySets.push(Object.keys(descriptor).sort())
        },
        submit(textureId, timestamp) { frames.push(['late', textureId, timestamp]); return true },
        close() {}
    }
    pipeline.addSink({ configure() {}, submit() { return false }, close() {} })
    pipeline.addSink({ configure() {}, submit() { throw new Error('sink failure') }, close() {} })
    pipeline.addSink(lateSink)

    if (configurations.length !== 2 || configurations[0].width !== 400 || configurations[1].height !== 300) {
        throw new Error('Sinks must configure on first resize and immediate post-init registration')
    }

    pipeline.resize(640, 480)
    if (configurations.length !== 4) {
        throw new Error('Resize must configure every active sink without per-frame configuration')
    }
    for (const descriptor of configurations.slice(2)) {
        if (descriptor.width !== 640 || descriptor.height !== 480 || descriptor.format !== 'rgba8unorm' || descriptor.colorSpace !== 'srgb' || descriptor.alphaMode !== 'premultiplied' || descriptor.fps !== 60) {
            throw new Error(`Unexpected sink descriptor: ${JSON.stringify(descriptor)}`)
        }
    }
    const expectedDescriptorKeys = JSON.stringify(['alphaMode', 'colorSpace', 'format', 'fps', 'height', 'width'])
    for (const keys of descriptorKeySets) {
        if (JSON.stringify(keys) !== expectedDescriptorKeys) {
            throw new Error(`Unexpected sink descriptor own-key shape: ${JSON.stringify(keys)}`)
        }
    }

    const o2 = pipeline.surfaces.get('o2')
    const preSwapTextureId = o2.read
    const timestamp = 'literal presentation timestamp'
    pipeline.render(0, timestamp)

    if (backend.presented.length !== 1 || backend.presented[0] !== preSwapTextureId) {
        throw new Error('Canvas sink must present the exact pre-swap render texture once')
    }
    if (frames.length !== 2 || frames[0][1] !== preSwapTextureId || frames[1][1] !== preSwapTextureId || frames[0][2] !== timestamp || frames[1][2] !== timestamp) {
        throw new Error('Active sinks after busy or failing sinks must receive the exact texture and timestamp')
    }
    if (o2.read === preSwapTextureId) {
        throw new Error('Render texture must be submitted before buffer swapping')
    }
    if (configurations.length !== 4) {
        throw new Error('Rendering must not reconfigure sinks')
    }

    removeEarly()
    removeEarly()
    if (earlyCloses !== 1) {
        throw new Error(`Expected idempotent sink removal to close once, got ${earlyCloses}`)
    }
})

test('Pipeline - Missing presentation timestamp uses the monotonic clock', async () => {
    const backend = new MockBackend()
    const pipeline = new Pipeline({ passes: [], textures: new Map(), renderSurface: 'o0' }, backend)
    const frames = []
    pipeline.addSink({
        configure() {},
        submit(textureId, timestamp) { frames.push([textureId, timestamp]); return true },
        close() {}
    })
    await pipeline.init(320, 240)

    const performanceDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'performance')
    Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        value: { now() { return 12345.5 } }
    })
    const preSwapTextureId = pipeline.surfaces.get('o0').read
    try {
        pipeline.render(0)
    } finally {
        if (performanceDescriptor) {
            Object.defineProperty(globalThis, 'performance', performanceDescriptor)
        } else {
            delete globalThis.performance
        }
    }

    if (frames.length !== 1 || frames[0][0] !== preSwapTextureId || frames[0][1] !== 12345.5) {
        throw new Error(`Expected monotonic timestamp fallback, got ${JSON.stringify(frames)}`)
    }
})

test('Pipeline - Resize completes after a sink configure failure', async () => {
    class PresentingBackend extends MockBackend {
        constructor() {
            super()
            this.presented = []
        }

        present(textureId) {
            this.presented.push(textureId)
        }
    }

    const backend = new PresentingBackend()
    const pipeline = new Pipeline({ passes: [], textures: new Map(), renderSurface: 'o0' }, backend)
    await pipeline.init(320, 240)

    let shouldThrow = false
    const failed = {
        configure() {
            if (shouldThrow) throw new Error('configure failed')
        },
        submit() { return true },
        close() {}
    }
    const observedDescriptors = []
    const observed = {
        configure(descriptor) { observedDescriptors.push({ ...descriptor }) },
        submit() { return true },
        close() {}
    }
    pipeline.addSink(failed)
    pipeline.addSink(observed)
    observedDescriptors.length = 0
    shouldThrow = true

    let resizeError
    try {
        pipeline.resize(640, 480)
    } catch (error) {
        resizeError = error
    }

    if (resizeError) {
        throw new Error(`Resize must contain sink configure failures: ${resizeError.message}`)
    }
    if (observedDescriptors.length !== 1 || observedDescriptors[0].width !== 640 || observedDescriptors[0].height !== 480) {
        throw new Error(`Later sink did not receive resized dimensions: ${JSON.stringify(observedDescriptors)}`)
    }
    const resizedTexture = backend.textures.get('global_o0_read')
    if (!resizedTexture || resizedTexture.width !== 640 || resizedTexture.height !== 480) {
        throw new Error(`Resize did not complete the surface lifecycle: ${JSON.stringify(resizedTexture)}`)
    }

    pipeline.render(0, 99)
    if (backend.presented.length !== 1 || backend.presented[0] !== pipeline.surfaces.get('o0').write) {
        throw new Error('Default canvas sink must still present after an isolated configure failure')
    }
})

test('Pipeline - A sink receives its own isolated configure, deferRender and submit errors', async () => {
    const backend = new MockBackend()
    const pipeline = new Pipeline({ passes: [], textures: new Map(), renderSurface: 'o0' }, backend)
    await pipeline.init(320, 240)

    const configureError = new Error('configure failed')
    const deferError = new Error('defer probe failed')
    const submitError = new Error('submit failed')
    const reported = []
    let failing = false
    const failed = {
        configure() { if (failing) throw configureError },
        deferRender() { if (failing) throw deferError; return false },
        submit() { if (failing) throw submitError; return true },
        close() {},
        onError(error) { reported.push(['failed', error]) }
    }
    // A sink without onError fails exactly as before: counted and isolated.
    const silent = {
        configure() { if (failing) throw new Error('silent configure failed') },
        submit() { if (failing) throw new Error('silent submit failed'); return true },
        close() {}
    }
    // A sink whose reporter throws does not stop the resize or the frame.
    let reporterCalls = 0
    const throwingReporter = {
        configure() { if (failing) throw new Error('configure failed again') },
        submit() { return true },
        close() {},
        onError() {
            reporterCalls++
            throw new Error('reporter failed')
        }
    }
    // A sink that does not fail sees the same calls as before and no report.
    const healthyCalls = []
    const healthy = {
        configure(descriptor) { healthyCalls.push(['configure', descriptor.width, descriptor.height]) },
        deferRender() { healthyCalls.push(['deferRender']); return false },
        submit(textureId, timestamp) { healthyCalls.push(['submit', timestamp]); return true },
        close() {},
        onError(error) { reported.push(['healthy', error]) }
    }
    pipeline.addSink(failed)
    pipeline.addSink(silent)
    pipeline.addSink(throwingReporter)
    pipeline.addSink(healthy)
    healthyCalls.length = 0
    failing = true

    pipeline.resize(640, 480)
    const deferred = pipeline.shouldDeferRender()
    pipeline.render(0, 7)

    if (deferred !== false) {
        throw new Error('A throwing deferRender must not defer the frame')
    }
    if (reported.length !== 3 || reported[0][0] !== 'failed' || reported[0][1] !== configureError ||
        reported[1][0] !== 'failed' || reported[1][1] !== deferError ||
        reported[2][0] !== 'failed' || reported[2][1] !== submitError) {
        throw new Error(`Each error must reach only the sink that threw it: ${JSON.stringify(reported.map(([sink, error]) => [sink, error.message]))}`)
    }
    if (reporterCalls !== 1) {
        throw new Error(`The throwing reporter must receive its configure error once, got ${reporterCalls}`)
    }
    if (JSON.stringify(healthyCalls) !== JSON.stringify([['configure', 640, 480], ['deferRender'], ['submit', 7]])) {
        throw new Error(`A sink that does not fail must see the same calls: ${JSON.stringify(healthyCalls)}`)
    }
    const stats = pipeline.sinkManager.stats
    const expected = [
        [failed, { accepted: 0, dropped: 0, failed: 3 }],
        [silent, { accepted: 0, dropped: 0, failed: 2 }],
        [throwingReporter, { accepted: 1, dropped: 0, failed: 1 }],
        [healthy, { accepted: 1, dropped: 0, failed: 0 }]
    ]
    for (const [sink, counts] of expected) {
        if (JSON.stringify(stats.get(sink)) !== JSON.stringify(counts)) {
            throw new Error(`Unexpected sink counters ${JSON.stringify(stats.get(sink))}, expected ${JSON.stringify(counts)}`)
        }
    }
    const resizedTexture = backend.textures.get('global_o0_read')
    if (!resizedTexture || resizedTexture.width !== 640 || resizedTexture.height !== 480) {
        throw new Error(`Resize did not complete after reported sink errors: ${JSON.stringify(resizedTexture)}`)
    }
})

test('Pipeline - Sinks remain optional without a callable backend present method', async () => {
    const backend = new MockBackend()
    backend.present = true
    const pipeline = new Pipeline({ passes: [], textures: new Map(), renderSurface: 'o0' }, backend)
    const frames = []
    const sink = {
        configure() {},
        submit(textureId, timestamp) { frames.push([textureId, timestamp]); return true },
        close() {}
    }

    await pipeline.init(320, 240)
    pipeline.addSink(sink)
    const preSwapTextureId = pipeline.surfaces.get('o0').read
    pipeline.render(0, 789)

    if (frames.length !== 1 || frames[0][0] !== preSwapTextureId || frames[0][1] !== 789) {
        throw new Error('A backend without callable present must render through registered sinks safely')
    }
})

test('Pipeline - No render surface skips all sinks while advancing the frame', async () => {
    const backend = new MockBackend()
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)
    let submissions = 0
    pipeline.addSink({
        configure() {},
        submit() { submissions++; return true },
        close() {}
    })
    await pipeline.init(320, 240)

    const o0 = pipeline.surfaces.get('o0')
    const initialRead = o0.read
    const initialWrite = o0.write
    pipeline.render(0, 123)

    if (submissions !== 0 || pipeline.frameIndex !== 1) {
        throw new Error('No render surface must not submit while the frame advances')
    }
    if (o0.read !== initialWrite || o0.write !== initialRead) {
        throw new Error('No render surface must continue swapping buffers')
    }
})

test('Pipeline - Dispose closes sinks before destroying the backend and is idempotent', async () => {
    const backend = new MockBackend()
    const events = []
    backend.destroy = () => { events.push('backend destroy') }
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)
    pipeline.addSink({
        configure() {},
        submit() { return true },
        close() { events.push('sink close') }
    })
    await pipeline.init(320, 240)

    pipeline.dispose()
    pipeline.dispose()

    if (events.length !== 2 || events[0] !== 'sink close' || events[1] !== 'backend destroy') {
        throw new Error(`Expected one sink close before one backend destroy, got ${events.join(', ')}`)
    }
})

test('Pipeline - Dispose forwards loseContext while retaining backend texture ownership', async () => {
    const backend = new MockBackend()
    const destroyOptions = []
    backend.destroy = (options) => { destroyOptions.push(options) }
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)
    await pipeline.init(32, 24)

    pipeline.dispose({ loseContext: true })

    if (backend.textures.size !== 0) {
        throw new Error('Pipeline must destroy its registered textures before backend teardown')
    }
    const expected = JSON.stringify([{ skipTextures: true, loseContext: true }])
    if (JSON.stringify(destroyOptions) !== expected) {
        throw new Error(`Expected loseContext forwarding with skipTextures, got ${JSON.stringify(destroyOptions)}`)
    }
})

test('Pipeline - backendLost disposal closes sinks and cancels work without backend resource calls', () => {
    const backend = new MockBackend()
    const resourceCalls = []
    backend.textures.set('lost-texture', {})
    backend.destroyTexture = (id) => { resourceCalls.push(['destroyTexture', id]) }
    backend.destroy = (options) => { resourceCalls.push(['destroy', options]) }
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)
    const events = []
    pipeline.addSink({
        configure() {},
        submit() { return true },
        close(options) { events.push(['sink close', options]) }
    })
    pipeline._asyncRenders.set('active', () => { events.push('async cancel') })
    pipeline._asyncDebounceTimers = new Map([
        ['pending', setTimeout(() => { throw new Error('disposed timer fired') }, 60_000)]
    ])

    pipeline.dispose({ backendLost: true })
    pipeline.dispose({ backendLost: true })

    if (JSON.stringify(events) !== JSON.stringify([
        'async cancel',
        ['sink close', { backendLost: true }]
    ])) {
        throw new Error(`Expected one cancellation then one sink close, got ${JSON.stringify(events)}`)
    }
    if (resourceCalls.length !== 0) {
        throw new Error(`backendLost disposal must not touch backend resources: ${JSON.stringify(resourceCalls)}`)
    }
    if (pipeline.surfaces.size !== 0 || pipeline.graph !== null ||
        pipeline.frameReadTextures !== null || pipeline.frameWriteTextures !== null ||
        pipeline.backend !== null) {
        throw new Error('backendLost disposal must still clear pipeline-owned references')
    }
})

test('Pipeline - backendLost reaches a real queue-owning sink without adapter destruction while normal teardown still destroys slots', () => {
    function fixture() {
        const adapter = {
            slots: [],
            createSlot(index) {
                const slot = { index }
                this.slots.push(slot)
                return slot
            },
            begin() {},
            poll() { return false },
            read() { throw new Error('not ready') },
            destroySlot(slot) { slot.destroyed = (slot.destroyed || 0) + 1 }
        }
        const queue = new FrameExportQueue(adapter, { slots: 2 })
        queue.configure({ width: 4, height: 4 })
        queue.enqueue('pending', 1, () => { throw new Error('closed queue completed') })
        const backend = new MockBackend()
        const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)
        pipeline.addSink({
            configure() {},
            submit() { return true },
            close(options) { queue.close(options) }
        })
        return { adapter, queue, pipeline }
    }

    const lost = fixture()
    lost.pipeline.dispose({ backendLost: true })
    if (JSON.stringify(lost.adapter.slots.map(slot => slot.destroyed || 0)) !== '[0,0]') {
        throw new Error('backendLost queue teardown invoked adapter destruction')
    }
    if (lost.queue.adapter !== null) {
        throw new Error('backendLost queue teardown retained its adapter')
    }

    const normal = fixture()
    normal.pipeline.dispose()
    if (JSON.stringify(normal.adapter.slots.map(slot => slot.destroyed || 0)) !== '[1,1]') {
        throw new Error('normal queue teardown must destroy every adapter slot once')
    }
    if (normal.queue.adapter !== null) {
        throw new Error('normal queue teardown retained its adapter')
    }
})

test('Pipeline - Dispose preserves the first sink error while completing backend cleanup', () => {
    const backend = new MockBackend()
    const events = []
    backend.textures.set('owned', {})
    backend.destroyTexture = (id) => {
        events.push(`destroy texture ${id}`)
        backend.textures.delete(id)
    }
    backend.destroy = (options) => { events.push(`destroy backend ${JSON.stringify(options)}`) }
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)
    const firstError = new Error('first sink close failed')
    pipeline.addSink({
        configure() {},
        submit() { return true },
        close() {
            events.push('first sink close')
            throw firstError
        }
    })
    pipeline.addSink({
        configure() {},
        submit() { return true },
        close() { events.push('second sink close') }
    })

    let thrown
    try {
        pipeline.dispose({ loseContext: true })
    } catch (error) {
        thrown = error
    }

    if (thrown !== firstError) {
        throw new Error(`Expected first sink error identity, got ${thrown?.message}`)
    }
    const expected = [
        'first sink close',
        'second sink close',
        'destroy texture owned',
        'destroy backend {"skipTextures":true,"loseContext":true}'
    ]
    if (JSON.stringify(events) !== JSON.stringify(expected)) {
        throw new Error(`Expected cleanup after the first sink error, got ${JSON.stringify(events)}`)
    }
})

test('Pipeline - renderCubemap can yield between face renders', async () => {
    const backend = new MockBackend()
    const graph = { passes: [], textures: new Map() }
    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(16, 16)

    let rafCalls = 0
    const previousRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (callback) => {
        rafCalls++
        queueMicrotask(callback)
        return rafCalls
    }

    try {
        const faces = await pipeline.renderCubemap({ size: 8, yieldBetweenFaces: true })

        if (faces.length !== 6) {
            throw new Error(`Expected 6 cubemap faces, got ${faces.length}`)
        }

        if (backend.frameCount !== 6) {
            throw new Error(`Expected one render per cubemap face, got ${backend.frameCount}`)
        }

        if (rafCalls !== 6) {
            throw new Error(`Expected one yield per cubemap face, got ${rafCalls}`)
        }
    } finally {
        if (previousRaf) {
            globalThis.requestAnimationFrame = previousRaf
        } else {
            delete globalThis.requestAnimationFrame
        }
    }
})

test('Pipeline - A rejected candidate graph leaves the accepted programs in the backend', async () => {
    const backend = new MockBackend()
    const released = []
    backend.releaseProgram = (program) => released.push(program.handle)
    const accepted = {
        passes: [{ id: 'a', program: 'node_0_solid' }],
        programs: { node_0_solid: { source: 'accepted solid' } },
        textures: new Map()
    }
    const pipeline = new Pipeline(accepted, backend)
    await pipeline.compilePrograms()
    const acceptedSolid = backend.programs.get('node_0_solid')

    // The candidate reuses the accepted program's id with another source, adds
    // a program that compiles, and then one that the backend rejects.
    backend.buildProgram = async (id, spec) => {
        if (spec.source === 'invalid') throw { code: 'ERR_SHADER_COMPILE', program: id }
        return { handle: `candidate_${id}` }
    }
    const candidate = {
        passes: [
            { id: 'a', program: 'node_0_solid' },
            { id: 'b', program: 'node_1_extra' },
            { id: 'c', program: 'node_2_colorize' }
        ],
        programs: {
            node_0_solid: { source: 'candidate solid' },
            node_1_extra: { source: 'extra' },
            node_2_colorize: { source: 'invalid' }
        },
        textures: new Map()
    }

    let rejection = null
    try {
        await pipeline.compilePrograms(candidate)
    } catch (error) {
        rejection = error
    }

    if (rejection?.code !== 'ERR_SHADER_COMPILE') throw new Error(`Expected ERR_SHADER_COMPILE, got ${JSON.stringify(rejection)}`)
    if (pipeline.graph !== accepted) throw new Error('compilePrograms(candidate) must not change the pipeline graph')
    if (pipeline.isCompiling) throw new Error('isCompiling must clear after a rejection')
    if (backend.programs.get('node_0_solid') !== acceptedSolid) throw new Error('the accepted program was not restored')
    if ([...backend.programs.keys()].join() !== 'node_0_solid') {
        throw new Error(`Expected only the accepted program, got ${[...backend.programs.keys()].join()}`)
    }
    if (released.sort().join() !== 'candidate_node_0_solid,candidate_node_1_extra') {
        throw new Error(`Expected the candidate programs to be released, got ${released.join()}`)
    }
})

test('Pipeline - recreateTexturePreserving cleans up temporary preserve texture on copy or create failure', () => {
    const makeHarness = ({ failOn, failDestroyTmp = false } = {}) => {
        const calls = []
        const textures = new Map([
            ['buf', { width: 16, height: 16, format: 'rgba16f', is3D: false, persistent: true }]
        ])
        const backend = {
            textures,
            createTexture(id, spec) {
                calls.push(`create:${id}`)
                if (failOn === 'createTmp' && id === 'buf__preserve_tmp') throw new Error('create tmp failed')
                if (failOn === 'createTarget' && id === 'buf') throw new Error('create target failed')
                textures.set(id, { ...spec, is3D: false })
            },
            copyTexture(src, dst) {
                calls.push(`copy:${src}->${dst}`)
                if (failOn === 'copyOut' && dst === 'buf__preserve_tmp') throw new Error('copy out failed')
                if (failOn === 'copyBack' && src === 'buf__preserve_tmp') throw new Error('copy back failed')
            },
            destroyTexture(id) {
                calls.push(`destroy:${id}`)
                textures.delete(id)
                if (failDestroyTmp && id === 'buf__preserve_tmp') throw new Error('destroy tmp failed')
            }
        }
        const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)
        return { backend, pipeline, calls }
    }

    // Normal persistent preservation sequence
    {
        const { backend, pipeline, calls } = makeHarness()
        pipeline.recreateTexturePreserving('buf', { width: 32, height: 32, format: 'rgba16f', persistent: true })
        const expected = [
            'create:buf__preserve_tmp',
            'copy:buf->buf__preserve_tmp',
            'destroy:buf',
            'create:buf',
            'copy:buf__preserve_tmp->buf',
            'destroy:buf__preserve_tmp'
        ]
        if (calls.join() !== expected.join()) {
            throw new Error(`Unexpected normal preserve call sequence: ${calls.join(', ')}`)
        }
        if (backend.textures.has('buf__preserve_tmp')) {
            throw new Error('Temporary preserve texture must not remain after normal recreate')
        }
    }

    // Failure after temp texture allocation must always destroy buf__preserve_tmp
    for (const [failOn, expectedMsg] of [
        ['copyOut', 'copy out failed'],
        ['createTarget', 'create target failed'],
        ['copyBack', 'copy back failed']
    ]) {
        const { backend, pipeline, calls } = makeHarness({ failOn })
        let caught = null
        try {
            pipeline.recreateTexturePreserving('buf', { width: 32, height: 32, format: 'rgba16f', persistent: true })
        } catch (err) {
            caught = err
        }
        if (caught?.message !== expectedMsg) {
            throw new Error(`${failOn}: expected ${expectedMsg}, got ${caught?.message}`)
        }
        if (backend.textures.has('buf__preserve_tmp')) {
            throw new Error(`${failOn}: leaked buf__preserve_tmp in backend.textures`)
        }
        if (!calls.includes('destroy:buf__preserve_tmp')) {
            throw new Error(`${failOn}: expected destroy:buf__preserve_tmp, calls=${calls.join(', ')}`)
        }
    }

    // Failure while allocating buf__preserve_tmp must not call destroyTexture on it
    {
        const { backend, pipeline, calls } = makeHarness({ failOn: 'createTmp' })
        let caught = null
        try {
            pipeline.recreateTexturePreserving('buf', { width: 32, height: 32, format: 'rgba16f', persistent: true })
        } catch (err) {
            caught = err
        }
        if (caught?.message !== 'create tmp failed') {
            throw new Error(`createTmp: expected create tmp failed, got ${caught?.message}`)
        }
        if (calls.includes('destroy:buf__preserve_tmp')) {
            throw new Error(`createTmp: must not destroy uncreated temp texture, calls=${calls.join(', ')}`)
        }
        if (!backend.textures.has('buf')) {
            throw new Error('createTmp: original texture must remain intact')
        }
    }

    // Cleanup throw during unwinding must not mask the original error
    {
        const { backend, pipeline } = makeHarness({ failOn: 'copyOut', failDestroyTmp: true })
        let caught = null
        try {
            pipeline.recreateTexturePreserving('buf', { width: 32, height: 32, format: 'rgba16f', persistent: true })
        } catch (err) {
            caught = err
        }
        if (caught?.message !== 'copy out failed') {
            throw new Error(`Expected original error to propagate, got ${caught?.message}`)
        }
        if (backend.textures.has('buf__preserve_tmp')) {
            throw new Error('Temporary preserve texture must be removed even when destroy throws')
        }
    }
})

test('Pipeline - plain-object lookups isolate Object.prototype keys', () => {
    const backend = new MockBackend()
    const pass = { id: 'p0', program: 'toString', uniforms: { foo: 1 } }
    const otherPass = { id: 'p1', program: 'p1', uniforms: { foo: 2 }, inheritsVolumeSize: true }
    const pipeline = new Pipeline({
        passes: [pass, otherPass],
        textures: new Map(),
        programs: {},
        sceneVolumeAtlasScopes: {}
    }, backend)

    // setUniform must not inject prototype keys onto passes that do not declare them
    pipeline.setUniform('toString', 42)
    pipeline.setUniform('constructor', 7)
    if (Object.hasOwn(pass.uniforms, 'toString')) {
        throw new Error(`setUniform injected toString onto pass.uniforms: ${pass.uniforms.toString}`)
    }
    if (Object.hasOwn(pass.uniforms, 'constructor')) {
        throw new Error('setUniform injected constructor onto pass.uniforms')
    }

    // broadcastChainScopedParam must not broadcast prototype keys onto sibling passes
    pipeline.broadcastChainScopedParam(pass, 'toString', 'toString')
    if (Object.hasOwn(otherPass.uniforms, 'toString')) {
        throw new Error('broadcastChainScopedParam leaked toString onto sibling pass')
    }

    // resolveProgramSpec and sceneVolumeAtlasConstraint must return null for prototype keys
    const prog = pipeline.resolveProgramSpec({ program: 'toString' })
    if (prog !== null) {
        throw new Error(`Expected null program spec for toString, got ${typeof prog}`)
    }
    const constraint = pipeline.sceneVolumeAtlasConstraint('toString')
    if (constraint !== null) {
        throw new Error(`Expected null sceneVolumeAtlasConstraint for toString, got ${typeof constraint}`)
    }

    // _withRuntimeUniforms must bind runtime keys even when their name matches Object.prototype
    const merged = pipeline._withRuntimeUniforms({ id: 'p0', uniforms: {} }, { toString: 99, foo: 5 })
    if (!Object.hasOwn(merged.uniforms, 'toString') || merged.uniforms.toString !== 99) {
        throw new Error(`Expected merged.uniforms.toString === 99, got ${typeof merged.uniforms.toString}`)
    }
    if (merged.uniforms.foo !== 5) {
        throw new Error(`Expected merged.uniforms.foo === 5, got ${merged.uniforms.foo}`)
    }
    // Inherited keys on runtimeUniforms must not leak into merged uniforms
    const inheritedRuntime = Object.create({ leaked: 123 })
    inheritedRuntime.ownKey = 7
    const mergedInherited = pipeline._withRuntimeUniforms({ id: 'p0', uniforms: {} }, inheritedRuntime)
    if (Object.hasOwn(mergedInherited.uniforms, 'leaked') || mergedInherited.uniforms.leaked !== undefined) {
        throw new Error('Inherited property from runtimeUniforms leaked into merged uniforms')
    }
    if (mergedInherited.uniforms.ownKey !== 7) {
        throw new Error(`Expected ownKey === 7, got ${mergedInherited.uniforms.ownKey}`)
    }

    // resolveDimension must not read Object.prototype keys from uniforms
    if (pipeline.resolveDimension({ param: 'toString', paramDefault: 32 }, 512, {}) !== 32) {
        throw new Error('resolveDimension({ param: "toString" }) leaked Object.prototype.toString')
    }
    if (pipeline.resolveDimension({ param: 'toString', power: 2, default: 256 }, 512, {}) !== 256) {
        throw new Error('resolveDimension({ param: "toString", power: 2, default: 256 }) missed default')
    }
    if (pipeline.resolveDimension({ screenDivide: 'toString', default: 4 }, 512, {}) !== 128) {
        throw new Error('resolveDimension({ screenDivide: "toString" }) leaked Object.prototype.toString')
    }

    // checkAsyncRegen must not match prototype keys in effectDef.globals or cache
    let asyncStarts = 0
    pipeline._getEffect = () => ({
        _configAsyncInit: true,
        globals: { density: { type: 'float', default: 1 } }
    })
    pipeline._startAsyncInit = () => { asyncStarts++ }
    pipeline.checkAsyncRegen('n0', 'mock.async', { toString: 'custom' })
    if (asyncStarts !== 0) {
        throw new Error(`checkAsyncRegen triggered on non-own globals key "toString" (starts=${asyncStarts})`)
    }
    pipeline.checkAsyncRegen('n0', 'mock.async', null)
    if (asyncStarts !== 0) {
        throw new Error('checkAsyncRegen should ignore null stepValues')
    }
    // Real own dependency key named 'toString' must ignore inherited prototype on stepValues
    // and still detect own value changes cleanly
    const capEffect = {
        _configAsyncInit: true,
        globals: { toString: { type: 'int', default: 1 } }
    }
    setCapabilityUse(capEffect, { dependencies: ['toString'] })
    pipeline._getEffect = () => capEffect
    pipeline.checkAsyncRegen('n1', 'mock.cap', {})
    if (asyncStarts !== 0) {
        throw new Error(`Expected capability checkAsyncRegen to ignore inherited Object.prototype.toString on stepValues, got ${asyncStarts}`)
    }
    pipeline.checkAsyncRegen('n1', 'mock.cap', { toString: 3 })
    if (asyncStarts !== 1) {
        throw new Error(`Expected capability checkAsyncRegen to trigger once for own key, got ${asyncStarts}`)
    }
    pipeline.checkAsyncRegen('n1', 'mock.cap', { toString: 3 })
    if (asyncStarts !== 1) {
        throw new Error(`Expected unchanged capability key not to retrigger, got ${asyncStarts}`)
    }
})

test('Pipeline - async param helpers preserve own __proto__ and ignore prototype keys (GAP-749)', async () => {
    const backend = new MockBackend()
    const pipeline = new Pipeline({ passes: [], textures: new Map(), programs: {} }, backend)
    const globals = Object.create(null)
    globals.__proto__ = 42
    pipeline.globalUniforms = globals

    const effectGlobals = Object.create(null)
    effectGlobals.__proto__ = { uniform: '__proto__', default: 7 }
    effectGlobals.toString = { uniform: 'toString', default: 99 }
    const effectDef = {
        _configAsyncInit: true,
        globals: effectGlobals,
        asyncInit: async () => {}
    }
    const pass = { nodeId: 'n_gap749', effectKey: 'mock.gap749', uniforms: {} }
    const compiled = pipeline._compiledAsyncParams(pass, effectDef)
    if (Object.getPrototypeOf(compiled) !== null) {
        throw new Error('Expected _compiledAsyncParams to return a null-prototype object')
    }
    if (!Object.hasOwn(compiled, '__proto__') || compiled['__proto__'] !== 7) {
        throw new Error(`Expected _compiledAsyncParams own __proto__ === 7 (spec.default when absent from pass.uniforms), got ${String(compiled['__proto__'])}`)
    }
    if (compiled.toString !== 99) {
        throw new Error(`Expected _compiledAsyncParams to ignore Object.prototype.toString and use default 99, got ${typeof compiled.toString}`)
    }

    const protoPass = { nodeId: 'n_gap749b', effectKey: 'mock.gap749', uniforms: Object.create(null) }
    protoPass.uniforms.__proto__ = 42
    const protoEffectGlobals = Object.create(null)
    protoEffectGlobals.__proto__ = { uniform: '__proto__', default: 7 }
    const compiledOwn = pipeline._compiledAsyncParams(protoPass, { globals: protoEffectGlobals })
    if (!Object.hasOwn(compiledOwn, '__proto__') || compiledOwn['__proto__'] !== 42) {
        throw new Error(`Expected _compiledAsyncParams pass own __proto__ === 42, got ${String(compiledOwn['__proto__'])}`)
    }

    // _compiledAsyncParams should also preserve own __proto__ from globalUniforms when not in effectDef.globals
    const compiledGlobalOnly = pipeline._compiledAsyncParams({ nodeId: 'n_gap749c', effectKey: 'mock.gap749', uniforms: {} }, { globals: {} })
    if (!Object.hasOwn(compiledGlobalOnly, '__proto__') || compiledGlobalOnly['__proto__'] !== 42) {
        throw new Error(`Expected _compiledAsyncParams global own __proto__ === 42, got ${String(compiledGlobalOnly['__proto__'])}`)
    }

    // _startAsyncInit must overwrite bound automation config on __proto__ with spec.default
    const boundParams = Object.create(null)
    boundParams.__proto__ = { type: 'Oscillator', oscType: 0 }
    let seenDrawParams = null
    pipeline._startAsyncInit('n_gap749', {
        globals: protoEffectGlobals,
        asyncInit: async (ctx) => {
            seenDrawParams = ctx.params
        }
    }, { params: boundParams })
    await pipeline.whenAsyncInitsSettled()
    if (!seenDrawParams || Object.getPrototypeOf(seenDrawParams) !== null) {
        throw new Error('Expected _startAsyncInit drawParams to be a null-prototype object')
    }
    if (!Object.hasOwn(seenDrawParams, '__proto__') || seenDrawParams['__proto__'] !== 7) {
        throw new Error(`Expected _startAsyncInit to reset bound __proto__ to default 7, got ${JSON.stringify(seenDrawParams['__proto__'])}`)
    }

    // _asyncResourceRecords must preserve own __proto__ and ignore prototype keys
    const capEffect = {
        _configAsyncInit: true,
        globals: effectGlobals
    }
    setCapabilityUse(capEffect, { dependencies: [], resources: ['overlay'] })
    pipeline.graph = {
        passes: [{ nodeId: 'n_gap749', effectKey: 'mock.cap749', uniforms: {} }],
        effectRegistry: new Map([['mock.cap749', capEffect]])
    }
    pipeline._getEffect = (key) => pipeline.graph.effectRegistry.get(key)
    const records = pipeline._asyncResourceRecords()
    if (records.length !== 1) {
        throw new Error(`Expected 1 async resource record, got ${records.length}`)
    }
    const recParams = records[0].params
    if (Object.getPrototypeOf(recParams) !== null) {
        throw new Error('Expected _asyncResourceRecords params to be a null-prototype object')
    }
    if (!Object.hasOwn(recParams, '__proto__') || recParams['__proto__'] !== 42) {
        throw new Error(`Expected _asyncResourceRecords own __proto__ === 42, got ${String(recParams['__proto__'])}`)
    }
    if (Object.hasOwn(recParams, 'toString')) {
        throw new Error(`Expected _asyncResourceRecords not to leak Object.prototype.toString, got ${typeof recParams.toString}`)
    }
})

test('Pipeline - resolveRepeatCount prefers the pass uniform with a nullish fallback', () => {
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, new MockBackend())
    pipeline.globalUniforms = { iters: 3 }
    for (const [iters, expected] of [[8, 8], [0, 1], [null, 3], [undefined, 3]]) {
        if (pipeline.resolveRepeatCount({ repeat: 'iters', uniforms: { iters } }) !== expected) {
            throw new Error('Wrong repeat count for pass uniform ' + iters)
        }
    }
})

test('Pipeline - resolveRepeatCount guards non-finite values and prototype keys', () => {
    const backend = new MockBackend()
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)

    if (pipeline.resolveRepeatCount(null) !== 1) {
        throw new Error('Expected resolveRepeatCount(null) === 1')
    }
    if (pipeline.resolveRepeatCount({ repeat: NaN }) !== 1) {
        throw new Error('Expected resolveRepeatCount({ repeat: NaN }) === 1')
    }
    if (pipeline.resolveRepeatCount({ repeat: Infinity }) !== 1) {
        throw new Error('Expected resolveRepeatCount({ repeat: Infinity }) === 1')
    }
    if (pipeline.resolveRepeatCount({ repeat: -Infinity }) !== 1) {
        throw new Error('Expected resolveRepeatCount({ repeat: -Infinity }) === 1')
    }
    if (pipeline.resolveRepeatCount({ repeat: 3.9 }) !== 3) {
        throw new Error('Expected resolveRepeatCount({ repeat: 3.9 }) === 3')
    }

    pipeline.globalUniforms.iters = NaN
    if (pipeline.resolveRepeatCount({ repeat: 'iters' }) !== 1) {
        throw new Error('Expected NaN uniform repeat count to fall back to 1')
    }
    pipeline.globalUniforms.iters = Infinity
    if (pipeline.resolveRepeatCount({ repeat: 'iters' }) !== 1) {
        throw new Error('Expected Infinity uniform repeat count to fall back to 1')
    }
    pipeline.globalUniforms.iters = -Infinity
    if (pipeline.resolveRepeatCount({ repeat: 'iters' }) !== 1) {
        throw new Error('Expected -Infinity uniform repeat count to fall back to 1')
    }
    pipeline.globalUniforms.iters = 4
    if (pipeline.resolveRepeatCount({ repeat: 'iters' }) !== 4) {
        throw new Error('Expected finite uniform repeat count 4')
    }
    if (pipeline.resolveRepeatCount({ repeat: 'toString', uniforms: {} }) !== 1) {
        throw new Error('Expected prototype key repeat name to fall back to 1')
    }
})

test('Pipeline - setTileRegion, resolveDimension, and renderCubemap guard null arguments', async () => {
    const backend = new MockBackend()
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)
    await pipeline.init(16, 16)

    // setTileRegion(null) clears an active tile region cleanly without TypeError
    pipeline.setTileRegion({ offset: [8, 8], fullResolution: [64, 64], renderScale: 2 })
    if (!pipeline._tileRegion || pipeline._renderScale !== 2) {
        throw new Error('Expected setTileRegion to set valid tile region')
    }
    pipeline.setTileRegion(null)
    if (pipeline._tileRegion !== null || pipeline._tileOffset !== null || pipeline._fullResolution !== null || pipeline._renderScale !== null) {
        throw new Error('Expected setTileRegion(null) to clear tile region cleanly')
    }
    pipeline.setTileRegion(undefined)
    if (pipeline._tileRegion !== null) {
        throw new Error('Expected setTileRegion(undefined) to leave tile region cleared')
    }

    // resolveDimension normalizes null uniforms and null options
    if (pipeline.resolveDimension({ param: 'x', paramDefault: 24 }, 512, null) !== 24) {
        throw new Error('Expected resolveDimension with null uniforms to fall back to paramDefault 24')
    }
    if (pipeline.resolveDimension({ screenDivide: 'zoom', default: 2 }, 512, null) !== 256) {
        throw new Error('Expected resolveDimension screenDivide with null uniforms to use default 2')
    }
    if (pipeline.resolveDimension(10, 512, {}, null) !== 10) {
        throw new Error('Expected resolveDimension with null options to resolve to 10')
    }
    if (pipeline.resolveDimension(0, 512, null, null) !== 1) {
        throw new Error('Expected resolveDimension(0, 512, null, null) to clamp to default min 1')
    }

    // renderCubemap(null) normalizes null config to defaults and renders 6 faces
    const faces = await pipeline.renderCubemap(null)
    if (!Array.isArray(faces) || faces.length !== 6) {
        throw new Error(`Expected renderCubemap(null) to return 6 faces, got ${faces?.length}`)
    }
})

test('Pipeline - automation evaluators guard wide bounds and null inputs, options normalize null, and dependencyValueKey handles cycles', async () => {
    // 1. Wide finite bounds [-1e308, 1e308] never emit NaN/Infinity in evaluateMidi or evaluateAudio
    const midiCh = { key: 0, velocity: 0, gate: 1, cc: { 1: 0 }, cc14: { 1: 0 }, nrpn: new Map([[1, 0]]), pitchBend: 8192, pressure: 0, polyPressure: { 0: 0 } }
    const midiState = { getChannel: () => midiCh }
    for (const mode of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
        const val = evaluateMidi({ channel: 1, mode, cc: 1, nrpn: 1, min: -1e308, max: 1e308 }, midiState, 0)
        if (!Number.isFinite(val)) {
            throw new Error(`evaluateMidi mode ${mode} on [-1e308, 1e308] returned non-finite ${val}`)
        }
    }
    const midiMin = evaluateMidi({ channel: 1, mode: 0, min: -1e308, max: 1e308 }, { getChannel: () => ({ key: 0, velocity: 0, gate: 0 }) }, 0)
    if (midiMin !== -1e308) {
        throw new Error(`evaluateMidi at key=0 expected -1e308, got ${midiMin}`)
    }
    const midiMax = evaluateMidi({ channel: 1, mode: 0, min: -1e308, max: 1e308 }, { getChannel: () => ({ key: 127, velocity: 0, gate: 0 }) }, 0)
    if (midiMax !== 1e308) {
        throw new Error(`evaluateMidi at key=127 expected 1e308, got ${midiMax}`)
    }

    for (const [band, audioState] of [
        [0, { low: 0 }],
        [1, { mid: 0.5 }],
        [2, { high: 1 }],
        [3, { vol: 0 }],
        [4, { rawReady: true, raw: 0 }]
    ]) {
        const val = evaluateAudio({ band, min: -1e308, max: 1e308 }, audioState)
        if (!Number.isFinite(val)) {
            throw new Error(`evaluateAudio band ${band} on [-1e308, 1e308] returned non-finite ${val}`)
        }
    }
    if (evaluateAudio({ band: 0, min: -1e308, max: 1e308 }, { low: 0 }) !== -1e308) {
        throw new Error('evaluateAudio at low=0 expected -1e308')
    }
    if (evaluateAudio({ band: 1, min: -1e308, max: 1e308 }, { mid: 0.5 }) !== 0) {
        throw new Error('evaluateAudio at mid=0.5 expected 0')
    }

    // 2. Null inputs to automation evaluators, Pipeline constructor, and createPipeline
    if (evaluateOscillator(null, 0.5) !== 0) throw new Error('evaluateOscillator(null) should return 0')
    if (evaluateMidi(null, null, 0) !== 0) throw new Error('evaluateMidi(null) should return 0')
    if (evaluateMidi({ channel: 99, mode: 0, min: 0.25, max: 1 }, { getChannel: () => null }, 0) !== 0.25) {
        throw new Error('evaluateMidi with null channel lookup should return safeMin')
    }
    if (evaluateAudio(null, null) !== 0) throw new Error('evaluateAudio(null) should return 0')

    const backend = new MockBackend()
    const pNullOpts = new Pipeline({ passes: [], textures: new Map() }, backend, null)
    if (!pNullOpts.viewContext || pNullOpts.texturePooling !== false) {
        throw new Error('new Pipeline(graph, backend, null) should initialize default options cleanly')
    }

    let createErr = null
    try {
        await createPipeline({}, null)
    } catch (err) {
        createErr = err
    }
    if (!createErr || !/No backend available or canvas not provided/.test(createErr.message)) {
        throw new Error(`createPipeline({}, null) should throw missing-backend error, got ${createErr?.constructor?.name}: ${createErr?.message}`)
    }

    // 3. dependencyValueKey handles cyclic objects and arrays without overflowing stack
    let regenStarts = 0
    const depEffect = { name: 'depTest', asyncInit: async () => {} }
    setCapabilityUse(depEffect, { dependencies: ['cfg'], resourceDependencies: [] })
    pNullOpts._getEffect = () => depEffect
    pNullOpts._startAsyncInit = () => { regenStarts++ }

    const cycObj = { a: 1 }
    cycObj.self = cycObj
    pNullOpts.checkAsyncRegen('node_0', 'depTest', { cfg: cycObj })
    if (regenStarts !== 1) throw new Error(`Expected 1 regen start for first cyclic object, got ${regenStarts}`)

    const cycObjSame = { a: 1 }
    cycObjSame.self = cycObjSame
    pNullOpts.checkAsyncRegen('node_0', 'depTest', { cfg: cycObjSame })
    if (regenStarts !== 1) throw new Error(`Isomorphic cyclic object should hit cache without extra regen, got ${regenStarts}`)

    const cycArr = []
    cycArr.push(cycArr)
    pNullOpts.checkAsyncRegen('node_0', 'depTest', { cfg: cycArr })
    if (regenStarts !== 2) throw new Error(`Cyclic array change should trigger regen cleanly, got ${regenStarts}`)
})

test('Pipeline - catch blocks safely format cyclic, null, and BigInt throws and always close frames', () => {
    const cyclicErr = {}
    cyclicErr.self = cyclicErr
    const nullProtoCyclic = Object.create(null)
    nullProtoCyclic.self = nullProtoCyclic
    const thrownCases = [cyclicErr, nullProtoCyclic, null, 42n]

    const savedConsoleError = console.error
    console.error = () => {}
    try {
        // 1. advance() catch block must close frame and rethrow original error
        for (const errVal of thrownCases) {
            let endFrameCalls = 0
            let abortFrameCalls = 0
            const fb = {
                textures: new Map(),
                beginFrame() {},
                endFrame() { endFrameCalls++ },
                abortFrame() { abortFrameCalls++ },
                updateTextureFromSource() { throw errVal },
                executePass() {},
                present() {},
                destroy() {}
            }
            const g = {
                passes: [{ id: 'p0', program: 'prog0', inputs: { a: 't0' }, outputs: { color: 't0' } }],
                textures: new Map()
            }
            const p = new Pipeline(g, fb)
            p.width = 16
            p.height = 16
            p._simulation = p.analyzeSimulation()
            p._pendingAsyncUploads.set('t0', { nodeId: 'n0', canvas: {}, generation: {} })

            let caught = Symbol('not-caught')
            try {
                p.advance(0.1)
            } catch (e) {
                caught = e
            }
            if (caught !== errVal) {
                throw new Error(`Expected advance() to rethrow exact original value, got ${String(caught)}`)
            }
            if (abortFrameCalls !== 1 || endFrameCalls !== 0) {
                throw new Error(`Expected advance() catch to abort once without submission, got ${abortFrameCalls} aborts and ${endFrameCalls} ends`)
            }
            if (p._frameOpen !== false) {
                throw new Error('Expected advance() catch to reset _frameOpen to false')
            }
        }

        // 2. draw() catch block must close frame and rethrow original error
        for (const errVal of [cyclicErr, null]) {
            let endFrameCalls = 0
            let abortFrameCalls = 0
            const fb = {
                textures: new Map(),
                beginFrame() {},
                endFrame() { endFrameCalls++ },
                abortFrame() { abortFrameCalls++ },
                executePass() { throw errVal },
                present() {},
                destroy() {}
            }
            const g = {
                passes: [{ id: 'scene_draw', program: 'prog0', inputs: { scene: 'scene_color' }, outputs: { color: 'global_out' } }],
                textures: new Map()
            }
            const p = new Pipeline(g, fb)
            p.width = 16
            p.height = 16
            p._simulation = { stepPasses: new Set(), sceneDrawPasses: new Set([0]), stepSurfaces: new Set(), drawSurfaces: new Set() }
            p._advancedGraph = g
            p._writtenSurfaces = new Set()
            p._frameOpen = true

            let caught = Symbol('not-caught')
            try {
                p.draw(0)
            } catch (e) {
                caught = e
            }
            if (caught !== errVal) {
                throw new Error(`Expected draw() to rethrow exact original value, got ${String(caught)}`)
            }
            if (abortFrameCalls !== 1 || endFrameCalls !== 0) {
                throw new Error(`Expected draw() catch to abort once without submission, got ${abortFrameCalls} aborts and ${endFrameCalls} ends`)
            }
            if (p._frameOpen !== false) {
                throw new Error('Expected draw() catch to reset _frameOpen to false')
            }
        }

        // 3. _runFramePasses() / executeGraphPass() / render() must rethrow exact value and abort frame
        for (const errVal of [cyclicErr, null, 42n]) {
            let abortFrameCalls = 0
            const fb = {
                textures: new Map(),
                beginFrame() {},
                endFrame() {},
                abortFrame() { abortFrameCalls++ },
                executePass() { throw errVal },
                present() {},
                destroy() {}
            }
            const g = {
                passes: [{ id: 'p0', program: 'prog0', inputs: {}, outputs: { color: 'global_out' } }],
                textures: new Map()
            }
            const p = new Pipeline(g, fb)
            p.width = 16
            p.height = 16

            let caught = Symbol('not-caught')
            try {
                p.render(0)
            } catch (e) {
                caught = e
            }
            if (caught !== errVal) {
                throw new Error(`Expected render() to rethrow exact original value, got ${String(caught)}`)
            }
            if (abortFrameCalls !== 1) {
                throw new Error(`Expected render() to call abortFrame once, got ${abortFrameCalls}`)
            }
        }
    } finally {
        console.error = savedConsoleError
    }
})

test('Pipeline - render() closes the backend frame on both backends when a pass throws', () => {
    // The real frame methods of each backend, over a stub context, so the test
    // reads what beginFrame() opened and what the throw left behind.
    const makeWebGL2 = () => {
        const backend = Object.create(WebGL2Backend.prototype)
        backend.gl = { clearColor() {}, flush() {} }
        backend._colorOutputStale = false
        backend.glErrorCheckFrames = 0
        backend._offFrameUploadBytes = 0
        backend.textures = new Map()
        return {
            backend,
            frameOpen: () => backend._inFrame === true,
            submitted: () => 0
        }
    }
    const makeWebGPU = () => {
        const backend = Object.create(WebGPUBackend.prototype)
        const submits = []
        backend._colorOutputStale = false
        backend.activeUniformBuffers = []
        backend.uniformBufferPool = []
        backend.retiredStorageBuffers = []
        backend.textures = new Map()
        backend.device = { createCommandEncoder: () => ({ finish: () => ({ commandBuffer: true }) }) }
        backend.queue = { submit(buffers) { submits.push(buffers) }, onSubmittedWorkDone: () => Promise.resolve() }
        return {
            backend,
            frameOpen: () => backend.commandEncoder !== null && backend.commandEncoder !== undefined,
            submitted: () => submits.length
        }
    }

    const savedConsoleError = console.error
    console.error = () => {}
    try {
        for (const [name, make] of [['webgl2', makeWebGL2], ['webgpu', makeWebGPU]]) {
            const { backend, frameOpen, submitted } = make()
            const thrown = { reason: `${name} pass failure` }
            let passes = 0
            backend.executePass = () => {
                passes++
                if (passes === 1) throw thrown
            }
            backend.present = () => {}
            const g = {
                passes: [{ id: 'p0', program: 'prog0', inputs: {}, outputs: { color: 'global_out' } }],
                textures: new Map()
            }
            const p = new Pipeline(g, backend)
            p.width = 16
            p.height = 16

            let caught = Symbol('not-caught')
            try {
                p.render(0)
            } catch (e) {
                caught = e
            }
            if (caught !== thrown) {
                throw new Error(`${name}: render() must rethrow the original value, got ${String(caught)}`)
            }
            if (frameOpen()) {
                throw new Error(`${name}: the backend frame must be closed after a pass throws`)
            }
            if (p._frameOpen !== false) {
                throw new Error(`${name}: _frameOpen must be false after a pass throws`)
            }
            if (submitted() !== 0) {
                throw new Error(`${name}: an aborted frame must not submit its commands, got ${submitted()} submissions`)
            }

            // The next frame opens, renders and closes as usual.
            p.render(0.5)
            if (frameOpen()) {
                throw new Error(`${name}: the frame after an aborted one must close`)
            }
            if (name === 'webgpu' && submitted() !== 1) {
                throw new Error(`webgpu: the frame after an aborted one must submit once, got ${submitted()}`)
            }
        }
    } finally {
        console.error = savedConsoleError
    }
})

test('Pipeline - a failed uniform read cannot alias the graph on the next frame', () => {
    const pipeline = new Pipeline({ passes: [] }, null)
    const level = { type: 'Oscillator' }
    const pass = { uniforms: { level } }
    Object.defineProperty(pass.uniforms, 'late', {
        configurable: true,
        enumerable: true,
        get() { throw new Error('not ready') }
    })
    assert.throws(() => pipeline.resolvePassUniforms(pass, 0.25), /not ready/)
    delete pass.uniforms.late
    pipeline.resolvePassUniforms(pass, 0.5)
    assert.equal(pass.uniforms.level, level)
})

test('Pipeline - animated passes preserve global uniform fallback across changes', () => {
    const pipeline = new Pipeline({ passes: [] }, null)
    const bindings = []
    const backend = { _setUniform: (name, spec, value) => bindings.push(value) }
    const animated = () => ({ uniforms: { level: { type: 'Oscillator' } } })
    const first = animated()
    first.uniforms.time = 10
    const bind = pass => {
        const resolved = pipeline.resolvePassUniforms(pass, 0.25)
        WebGL2Backend.prototype.bindUniforms.call(backend, resolved,
            { uniforms: { time: {} } }, { globalUniforms: { time: 12 } })
        return resolved
    }
    const original = bind(first)
    bind(animated())
    bind(animated())
    delete first.uniforms.time
    assert.equal(bind(first), original, 'reuse the resolved pass on subsequent frames')
    assert.deepEqual(bindings, [10, 12, 12, 12])
})

test('Pipeline - shouldSkipPass isolates Object.prototype and guards null inputs, resolvePassUniforms guards null', () => {
    const p = new Pipeline({ passes: [] }, null)
    p.globalUniforms.frame = 0

    if (p.resolvePassUniforms(null, 0) !== null) {
        throw new Error('Expected resolvePassUniforms(null, 0) to return null')
    }
    if (p.resolvePassUniforms(undefined, 0) !== null) {
        throw new Error('Expected resolvePassUniforms(undefined, 0) to return null')
    }

    if (p.shouldSkipPass(null) !== false) {
        throw new Error('Expected shouldSkipPass(null) === false')
    }
    if (p.shouldSkipPass(undefined) !== false) {
        throw new Error('Expected shouldSkipPass(undefined) === false')
    }
    if (p.shouldSkipPass({ conditions: null }) !== false) {
        throw new Error('Expected shouldSkipPass({ conditions: null }) === false')
    }
    if (p.shouldSkipPass({ uniforms: {}, conditions: { skipIf: [null, undefined], runIf: [null] } }) !== false) {
        throw new Error('Expected shouldSkipPass to ignore null condition entries')
    }
    if (p.shouldSkipPass({ uniforms: {}, conditions: { skipIf: [{ uniform: 'toString', equals: Object.prototype.toString }] } }) !== false) {
        throw new Error('Expected shouldSkipPass skipIf not to match inherited Object.prototype.toString')
    }
    if (p.shouldSkipPass({ uniforms: {}, conditions: { runIf: [{ uniform: 'toString', equals: Object.prototype.toString }] } }) !== true) {
        throw new Error('Expected shouldSkipPass runIf not to match inherited Object.prototype.toString (so pass skips)')
    }
    if (p.shouldSkipPass({ uniforms: { toString: 7 }, conditions: { skipIf: [{ uniform: 'toString', equals: 7 }] } }) !== true) {
        throw new Error('Expected shouldSkipPass skipIf to match own uniform named toString')
    }
    if (p.shouldSkipPass({ uniforms: {}, conditions: { runIf: [{ uniform: 'frame', equals: 0 }] } }) !== false) {
        throw new Error('Expected shouldSkipPass runIf to match own globalUniforms.frame')
    }
})

test('Pipeline - post-dispose render, advance, draw, and scene split methods are safe no-ops', () => {
    let beginFrameCalls = 0
    const p = new Pipeline({ passes: [] }, {
        textures: new Map(),
        destroy() {},
        beginFrame() { beginFrameCalls++ },
        endFrame() {}
    })
    p.dispose()

    p.render(0)
    p.advance(0.1)
    p.draw(0)
    if (p.renderBeforeScene(0) !== null) {
        throw new Error('Expected renderBeforeScene after dispose to return null')
    }
    if (p.renderAfterScene() !== false) {
        throw new Error('Expected renderAfterScene after dispose to return false')
    }
    if (beginFrameCalls !== 0) {
        throw new Error(`Expected zero beginFrame calls after dispose, got ${beginFrameCalls}`)
    }
})

test('Pipeline - updateGlobalUniforms keeps aspect, aspectInv, and invFullResolution finite for non-positive dimensions', () => {
    const p = new Pipeline({ passes: [] }, null)
    p.updateGlobalUniforms(0, 0)
    for (const [label, val] of [
        ['aspect', p.globalUniforms.aspect],
        ['aspectRatio', p.globalUniforms.aspectRatio],
        ['aspectInv', p.globalUniforms.aspectInv],
        ['invFullResolution[0]', p.globalUniforms.invFullResolution[0]],
        ['invFullResolution[1]', p.globalUniforms.invFullResolution[1]]
    ]) {
        if (!Number.isFinite(val)) {
            throw new Error(`Expected finite ${label} at 0x0, got ${val}`)
        }
    }

    p.width = -10
    p.height = NaN
    p._fullResolution = [0, -5]
    p.updateGlobalUniforms(0.5, 0.016)
    for (const [label, val] of [
        ['aspect', p.globalUniforms.aspect],
        ['aspectRatio', p.globalUniforms.aspectRatio],
        ['aspectInv', p.globalUniforms.aspectInv],
        ['invFullResolution[0]', p.globalUniforms.invFullResolution[0]],
        ['invFullResolution[1]', p.globalUniforms.invFullResolution[1]]
    ]) {
        if (!Number.isFinite(val)) {
            throw new Error(`Expected finite ${label} for invalid _fullResolution, got ${val}`)
        }
    }

    // Valid positive dimensions remain exact
    p._fullResolution = null
    p.width = 160
    p.height = 80
    p.updateGlobalUniforms(0.25, 0.016)
    if (p.globalUniforms.aspect !== 2 || p.globalUniforms.aspectInv !== 0.5) {
        throw new Error(`Expected exact aspect=2 and aspectInv=0.5, got ${p.globalUniforms.aspect}, ${p.globalUniforms.aspectInv}`)
    }
    if (p.globalUniforms.invFullResolution[0] !== 1 / 160 || p.globalUniforms.invFullResolution[1] !== 1 / 80) {
        throw new Error('Expected exact invFullResolution for 160x80')
    }
})

test('createPipeline - handles null options, null WebGPU adapter, and destroys device on pre-backend setup throw', async () => {
    // 1. Null options throws clean domain error instead of TypeError
    let nullOptErr = null
    try {
        await createPipeline({ passes: [], textures: new Map() }, null)
    } catch (err) {
        nullOptErr = err
    }
    if (!nullOptErr || nullOptErr instanceof TypeError || !/No backend available/i.test(nullOptErr.message)) {
        throw new Error(`Expected clear domain error for null options, got ${nullOptErr}`)
    }

    const savedGpu = globalThis.navigator?.gpu
    const savedUsage = globalThis.GPUTextureUsage
    const savedIsAvailable = WebGPUBackend.isAvailable

    try {
        if (!globalThis.navigator) globalThis.navigator = {}
        globalThis.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 }
        WebGPUBackend.isAvailable = async () => true

        // 2. requestAdapter() === null without canvas throws clear error (not TypeError on null.features)
        globalThis.navigator.gpu = {
            requestAdapter: async () => null
        }
        let nullAdapterErr = null
        try {
            await createPipeline({ passes: [], textures: new Map() }, { preferWebGPU: true })
        } catch (err) {
            nullAdapterErr = err
        }
        if (!nullAdapterErr || nullAdapterErr instanceof TypeError || !/WebGPU adapter/i.test(nullAdapterErr.message)) {
            throw new Error(`Expected clear WebGPU adapter error, got ${nullAdapterErr}`)
        }

        // 3. requestAdapter() === null with canvas falls back to WebGL2 path cleanly
        let webgl2Requested = 0
        let fallbackErr = null
        try {
            await createPipeline({ passes: [], textures: new Map() }, {
                preferWebGPU: true,
                canvas: {
                    getContext(kind) {
                        if (kind === 'webgl2') webgl2Requested++
                        return null
                    }
                }
            })
        } catch (err) {
            fallbackErr = err
        }
        if (webgl2Requested !== 1 || !fallbackErr || fallbackErr.message !== 'WebGL2 not available') {
            throw new Error(`Expected fallback to WebGL2 when WebGPU adapter is null, got calls=${webgl2Requested}, err=${fallbackErr}`)
        }

        // 4. Pre-backend setup throw after requestDevice() destroys acquired GPUDevice
        let deviceDestroyed = 0
        globalThis.navigator.gpu = {
            getPreferredCanvasFormat: () => 'bgra8unorm',
            requestAdapter: async () => ({
                features: new Set(),
                limits: { maxColorAttachmentBytesPerSample: 32, maxTextureDimension2D: 8192 },
                requestDevice: async () => ({
                    destroy() { deviceDestroyed++ }
                })
            })
        }
        let configureErr = null
        try {
            await createPipeline({ passes: [], textures: new Map() }, {
                preferWebGPU: true,
                canvas: {
                    getContext: () => ({
                        configure() { throw new Error('simulated configure failure') }
                    })
                }
            })
        } catch (err) {
            configureErr = err
        }
        if (!configureErr || configureErr.message !== 'simulated configure failure') {
            throw new Error(`Expected simulated configure failure to propagate, got ${configureErr}`)
        }
        if (deviceDestroyed !== 1) {
            throw new Error(`Expected GPUDevice.destroy() to be called once on setup error, got ${deviceDestroyed}`)
        }
    } finally {
        if (globalThis.navigator) globalThis.navigator.gpu = savedGpu
        if (savedUsage === undefined) delete globalThis.GPUTextureUsage
        else globalThis.GPUTextureUsage = savedUsage
        WebGPUBackend.isAvailable = savedIsAvailable
    }
})

test('GAP-356: Pipeline._withRotationRadians excludes DataView and BigInt typed arrays while converting numeric vectors', () => {
    const pipe = Object.create(Pipeline.prototype)
    const dv = new DataView(new ArrayBuffer(16))
    const dvPass = { uniforms: { rotation: dv } }
    if (pipe._withRotationRadians(dvPass) !== dvPass || dvPass.uniforms.rotation !== dv) {
        throw new Error('DataView rotation must return pass unchanged')
    }
    const b64 = new BigInt64Array([90n, 180n, 270n])
    const b64Pass = { uniforms: { rotation: b64 } }
    if (pipe._withRotationRadians(b64Pass) !== b64Pass || b64Pass.uniforms.rotation !== b64) {
        throw new Error('BigInt64Array rotation must return pass unchanged')
    }
    const bu64 = new BigUint64Array([90n, 180n, 270n])
    const bu64Pass = { uniforms: { rotation: bu64 } }
    if (pipe._withRotationRadians(bu64Pass) !== bu64Pass || bu64Pass.uniforms.rotation !== bu64) {
        throw new Error('BigUint64Array rotation must return pass unchanged')
    }
    const f32Out = pipe._withRotationRadians({ uniforms: { rotation: new Float32Array([90, 180]) } })
    if (!Array.isArray(f32Out.uniforms.rotation) || Math.abs(f32Out.uniforms.rotation[0] - Math.PI / 2) > 1e-6 || Math.abs(f32Out.uniforms.rotation[1] - Math.PI) > 1e-6) {
        throw new Error(`Float32Array rotation should still convert to radians, got ${JSON.stringify(f32Out.uniforms.rotation)}`)
    }
})

test('Pipeline recreates textures when 3D/2D kind, 3D filter, mipmaps, or persistent policy changes at same dimensions', async () => {
    const created2d = []
    const created3d = []
    const destroyed = []
    const backend = {
        textures: new Map(),
        programs: new Map(),
        async init() {},
        createTexture(id, spec) {
            created2d.push({ id, spec })
            this.textures.set(id, {
                width: spec.width,
                height: spec.height,
                format: spec.format,
                mipmaps: spec.mipmaps === true && Math.max(spec.width, spec.height) > 1,
                persistent: spec.persistent === true
            })
        },
        createTexture3D(id, spec) {
            created3d.push({ id, spec })
            this.textures.set(id, {
                width: spec.width,
                height: spec.height,
                depth: spec.depth,
                format: spec.format,
                is3D: true,
                filter: spec.filter || 'linear'
            })
        },
        destroyTexture(id) {
            destroyed.push(id)
            this.textures.delete(id)
        },
        copyTexture() {},
        generateMipmaps() {},
        async buildProgram(id) { return { handle: id } },
        executePass() {},
        beginFrame() {},
        endFrame() {},
        resize() {},
        getName() { return 'Mock' }
    }

    const graph1 = {
        passes: [],
        textures: new Map([
            ['node_0_buf', { width: 16, height: 16, depth: 16, format: 'rgba16f', is3D: true, filter: 'linear' }],
            ['node_0_mip', { width: 16, height: 16, format: 'rgba16f', mipmaps: false, persistent: false }],
            ['global_custom', { width: 16, height: 16, format: 'rgba16f', mipmaps: false, persistent: false }]
        ])
    }
    const pipeline = new Pipeline(graph1, backend)
    await pipeline.init(64, 64)
    pipeline.graph.passes = [{ inputs: {}, outputs: { color: 'global_custom' } }]
    pipeline.createSurfaces()

    // 1. Changing 3D filter at identical 16x16x16 dimensions recreates the 3D texture
    created3d.length = 0
    pipeline.graph.textures.set('node_0_buf', { width: 16, height: 16, depth: 16, format: 'rgba16f', is3D: true, filter: 'nearest' })
    pipeline.recreateTextures({})
    if (created3d.length !== 1 || backend.textures.get('node_0_buf')?.filter !== 'nearest') {
        throw new Error(`Expected 3D texture recreation on filter change, created3d=${JSON.stringify(created3d)}`)
    }

    // 2. Switching 3D -> 2D under the same id and width/height/format recreates as 2D
    created2d.length = 0
    pipeline.graph.textures.set('node_0_buf', { width: 16, height: 16, format: 'rgba16f', mipmaps: false, persistent: false })
    pipeline.recreateTextures({})
    if (created2d.filter(c => c.id === 'node_0_buf').length !== 1 || backend.textures.get('node_0_buf')?.is3D) {
        throw new Error(`Expected 3D->2D recreation for node_0_buf, rec=${JSON.stringify(backend.textures.get('node_0_buf'))}`)
    }

    // 3. Toggling mipmaps or persistent on a 2D texture at same size recreates it
    created2d.length = 0
    pipeline.graph.textures.set('node_0_mip', { width: 16, height: 16, format: 'rgba16f', mipmaps: true, persistent: false })
    pipeline.recreateTextures({})
    if (created2d.filter(c => c.id === 'node_0_mip').length !== 1 || backend.textures.get('node_0_mip')?.mipmaps !== true) {
        throw new Error(`Expected recreation when mipmaps toggled on, rec=${JSON.stringify(backend.textures.get('node_0_mip'))}`)
    }

    created2d.length = 0
    pipeline.graph.textures.set('node_0_mip', { width: 16, height: 16, format: 'rgba16f', mipmaps: true, persistent: true })
    pipeline.recreateTextures({})
    if (created2d.filter(c => c.id === 'node_0_mip').length !== 1 || backend.textures.get('node_0_mip')?.persistent !== true) {
        throw new Error(`Expected recreation when persistent toggled on, rec=${JSON.stringify(backend.textures.get('node_0_mip'))}`)
    }

    // 4. Toggling mipmaps on a global surface recreates both halves in createSurfaces()
    created2d.length = 0
    pipeline.graph.textures.set('global_custom', { width: 16, height: 16, format: 'rgba16f', mipmaps: true, persistent: false })
    pipeline.createSurfaces()
    const customRecs = created2d.filter(c => c.id.startsWith('global_custom_'))
    if (customRecs.length !== 2 ||
        backend.textures.get('global_custom_read')?.mipmaps !== true ||
        backend.textures.get('global_custom_write')?.mipmaps !== true) {
        throw new Error(`Expected global_custom read/write recreation on mipmaps change, created=${JSON.stringify(customRecs)}`)
    }
})

test('getPointResource rejects non-step coercion and unsafe integers without throwing', () => {
    const p = Object.create(Pipeline.prototype)
    const r0 = { id: 'r0', ownerStep: 0 }
    p._pointResources = new Map([['r0', r0]])
    if (p.getPointResource(0) !== r0) throw new Error('expected numeric step 0 to match')
    if (p.getPointResource('0') !== r0) throw new Error('expected digit string 0 to match')
    if (p.getPointResource('r0') !== r0) throw new Error('expected id string r0 to match')
    if (p.getPointResource(undefined) !== r0) throw new Error('expected undefined to return first resource')
    for (const bad of [Symbol('s'), Object.create(null), '', '   ', '00', '02', false, true, [], 1n, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        if (p.getPointResource(bad) !== null) {
            throw new Error(`expected null for non-step input ${typeof bad}`)
        }
    }
})

test('renderFrozenPointConsumers reuses parseCanonicalStepKey for emitterStep and stepStateKeys (GAP-699)', () => {
    const p = Object.create(Pipeline.prototype)
    p._disposed = false
    p.isCompiling = false
    p.lastTime = 0
    p.graph = {
        stepStateKeys: {
            '0': {
                state: { trail: 'global_trail0' },
                shared: { x: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' } },
            },
            badStep: {
                state: { trail: 'global_trail0' },
                shared: { x: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' } },
            },
            '00': {
                state: { trail: 'global_trail0' },
                shared: { x: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' } },
            },
        },
        passes: [{ stepIndex: 0, outputs: { out: 'global_trail0' }, storageTextures: {} }],
        textures: new Map(),
    }
    p.surfaces = new Map([['trail0', { read: 't0', write: 't1' }]])
    p.parseGlobalName = (id) => id === 'global_trail0' ? 'trail0' : null
    p.keepsFinalBindings = () => false
    p.simulationTextureKey = () => null
    p._simulation = { stateKeys: new Set() }
    p.writeViewGlobals = () => {}
    p.updateGlobalUniforms = () => {}
    p.getFrameState = () => ({})
    p.executeGraphPass = () => 1
    p.frameReadTextures = new Map()
    p.frameWriteTextures = new Map()
    p._mipTargets = []
    p._pointResources = new Map()
    p.backend = {
        textures: new Map(),
        beginFrame() {},
        endFrame() {},
        createTexture() {},
        copyTexture() {},
        destroyTexture() {},
    }

    for (const bad of [
        Symbol('s'),
        Object.create(null),
        { valueOf() { throw new Error('boom') } },
        '',
        '   ',
        '00',
        '02',
        false,
        true,
        [],
        1n,
        -1,
        1.5,
        'foo',
        Number.MAX_SAFE_INTEGER + 1,
    ]) {
        const count = p.renderFrozenPointConsumers({ emitterStep: bad })
        if (count !== 0) {
            throw new Error(`expected 0 for invalid emitterStep (${typeof bad}), got ${count}`)
        }
    }
    if (p.renderFrozenPointConsumers({ emitterStep: 0 }) !== 1) {
        throw new Error('expected 1 for valid emitterStep 0')
    }
    if (p.renderFrozenPointConsumers({ emitterStep: -0 }) !== 1) {
        throw new Error('expected 1 for valid emitterStep -0')
    }
    if (p.renderFrozenPointConsumers({ emitterStep: '0' }) !== 1) {
        throw new Error('expected 1 for valid emitterStep "0"')
    }
    if (p.renderFrozenPointConsumers({ emitterStep: 1 }) !== 0) {
        throw new Error('expected 0 for unmatched emitterStep 1')
    }

    // Non-canonical and non-numeric step keys alone must be skipped (never added as NaN or 0).
    p.graph.stepStateKeys = {
        badStep: {
            state: { trail: 'global_trail0' },
            shared: { x: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' } },
        },
        '00': {
            state: { trail: 'global_trail0' },
            shared: { x: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' } },
        },
    }
    if (p.renderFrozenPointConsumers({ emitterStep: 0 }) !== 0) {
        throw new Error('expected 0 when only non-canonical or non-numeric step keys exist')
    }
})

test('resolveGraphTextureSizeFunctions and resolveUniformValue format toxic rejected values safely in RangeError', () => {
    const toxic = [
        [Symbol('s'), /^Automation value for integer parameter must be finite and within \|round\(value\)\| < 2\^24 \(got Symbol\(s\)\)$/],
        [Object.create(null), /^Automation value for integer parameter must be finite and within \|round\(value\)\| < 2\^24 \(got \[object Object\]\)$/],
        [{ toString() { throw new Error('boom') } }, /^Automation value for integer parameter must be finite and within \|round\(value\)\| < 2\^24 \(got \[object Object\]\)$/],
    ]
    for (const [bad, pattern] of toxic) {
        const p = Object.create(Pipeline.prototype)
        p.globalUniforms = {}
        p.externalState = {}
        p.graph = {
            edition: '2.0',
            passes: [{
                uniforms: { stateSize: { type: 'function', fn: () => bad } },
                scopedParams: { stateSize: 'global_stateSize' },
                uniformSpecs: { stateSize: { type: 'int', min: 1, max: 16 } },
            }],
        }
        let err1 = null
        try { p.resolveGraphTextureSizeFunctions() } catch (e) { err1 = e }
        if (!(err1 instanceof RangeError) || !pattern.test(err1.message)) {
            throw new Error(`resolveGraphTextureSizeFunctions threw unexpected error: ${err1}`)
        }

        let err2 = null
        try { p.resolveUniformValue({ type: 'function', fn: () => bad }, 0, { type: 'int', min: 1, max: 16 }) } catch (e) { err2 = e }
        if (!(err2 instanceof RangeError) || !pattern.test(err2.message)) {
            throw new Error(`resolveUniformValue threw unexpected error: ${err2}`)
        }
    }
})

test('Pipeline - resolveDimension rejects malformed, zero, negative, and non-finite percentage strings with ERR_DIMENSION_FALLBACK', () => {
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, new MockBackend())
    if (pipeline.resolveDimension('50%', 1000) !== 500) {
        throw new Error('Expected 50% of 1000 to resolve to 500')
    }
    if (pipeline.resolveDimension('.5%', 1000) !== 5) {
        throw new Error('Expected .5% of 1000 to resolve to 5')
    }
    if (pipeline.resolveDimension('0%', 64, {}, { min: 0 }) !== 0) {
        throw new Error('Expected 0% with min: 0 (viewport origin) to resolve to 0')
    }
    const invalidSpecs = ['50foo%', '0%', '-50%', 'NaN%', 'Infinity%', '1e2%', ' 50%', '50 %']
    for (const spec of invalidSpecs) {
        const before = pipeline.diagnostics.records.length
        const actual = pipeline.resolveDimension(spec, 1000)
        if (actual !== 1000) {
            throw new Error(`Expected ${JSON.stringify(spec)} to fall back to 1000, got ${actual}`)
        }
        const added = pipeline.diagnostics.records.slice(before)
        if (added.length !== 1 || added[0].code !== 'ERR_DIMENSION_FALLBACK') {
            throw new Error(`Expected ERR_DIMENSION_FALLBACK for ${JSON.stringify(spec)}, got ${JSON.stringify(added)}`)
        }
    }
})

test('Pipeline - analyzeSimulation and viewportCoversOutputs inspect both outputs and storageTextures (GAP-730)', () => {
    const passesCases = [
        { id: 'p0', outputs: {}, storageTextures: { out: 'sim_buf' }, inputs: { prev: 'sim_buf' } },
        { id: 'p0', outputs: { color: 'o0' }, storageTextures: { out: 'sim_buf' }, inputs: { prev: 'sim_buf' } },
    ]
    for (const pass of passesCases) {
        const p = new Pipeline({ passes: [pass], textures: new Map() }, new MockBackend())
        const sim = p.analyzeSimulation()
        if (!sim.stepPasses.has(0)) throw new Error('Expected pass 0 in stepPasses')
        if (!sim.heldTextures.has('sim_buf')) throw new Error('Expected sim_buf in heldTextures')
        if (!sim.clearKeys.has('sim_buf')) throw new Error('Expected sim_buf in clearKeys')
    }

    const textures = new Map([
        ['o0', { width: 64, height: 64 }],
        ['sim_buf', { width: 32, height: 32 }],
    ])
    const vpPipe = new Pipeline({ passes: [], textures }, new MockBackend())
    vpPipe.width = 64
    vpPipe.height = 64
    const pass = {
        outputs: { color: 'o0' },
        storageTextures: { out: 'sim_buf' },
        viewport: { width: 64, height: 64 },
    }
    if (vpPipe.viewportCoversOutputs(pass, {}) !== false) {
        throw new Error('Expected viewportCoversOutputs to return false when storageTextures target has different size')
    }
    textures.set('sim_buf', { width: 64, height: 64 })
    if (vpPipe.viewportCoversOutputs(pass, {}) !== true) {
        throw new Error('Expected viewportCoversOutputs to return true when all outputs and storageTextures match viewport')
    }
})

test('Pipeline - uniform copies preserve own __proto__ properties via Object.create(null) (GAP-736)', () => {
    const leaked = { polluted: true }
    const passUniforms = Object.defineProperty({ rotation: 180, scale: 2 }, '__proto__', {
        value: leaked,
        writable: true,
        enumerable: true,
        configurable: true,
    })
    const pass = { id: 'p0', outputs: { color: 'global_o0' }, uniforms: passUniforms }
    const p = new Pipeline({ passes: [pass], textures: new Map() }, new MockBackend())

    const rotated = p._withRotationRadians(pass)
    if (Object.getPrototypeOf(rotated.uniforms) !== null) {
        throw new Error('Expected _withRotationRadians uniforms copy to have null prototype')
    }
    if (!Object.hasOwn(rotated.uniforms, '__proto__') || rotated.uniforms.__proto__ !== leaked) {
        throw new Error('Expected _withRotationRadians to preserve own __proto__ data property')
    }
    if (rotated.uniforms.polluted) {
        throw new Error('Expected no prototype leakage in _withRotationRadians')
    }

    const defaults = p.collectDefaultUniforms()
    if (Object.getPrototypeOf(defaults) !== null) {
        throw new Error('Expected collectDefaultUniforms result to have null prototype')
    }
    if (!Object.hasOwn(defaults, '__proto__') || defaults.__proto__ !== leaked) {
        throw new Error('Expected collectDefaultUniforms to preserve own __proto__ data property')
    }
    if (defaults.polluted) {
        throw new Error('Expected no prototype leakage in collectDefaultUniforms')
    }
})

test('Pipeline - resolveUniformValue stays finite on wide finite ranges via lerpRange (GAP-741)', () => {
    const wideRange = { min: -1e308, max: 1e308 }
    const p = new Pipeline({ passes: [] }, new MockBackend())
    p.externalState = {
        midi: {
            getChannel: () => ({ key: 0, velocity: 0, gate: 0 }),
        },
        audio: { low: 0, mid: 0.5, high: 1 },
    }
    const midiMin = p.resolveUniformValue({ _ast: { type: 'Midi' }, type: 'Midi', channel: 1, mode: 0, min: 0, max: 1 }, 0, wideRange)
    if (midiMin !== -1e308) {
        throw new Error(`Expected Midi at 0 on [-1e308, 1e308] to be -1e308, got ${midiMin}`)
    }
    const oscMin = p.resolveUniformValue({ _ast: { type: 'Oscillator' }, type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 0, offset: 0.75 }, 0, wideRange)
    if (!Number.isFinite(oscMin)) {
        throw new Error(`Expected Oscillator at 0 on [-1e308, 1e308] to be finite, got ${oscMin}`)
    }
    const oscMid = p.resolveUniformValue({ _ast: { type: 'Oscillator' }, type: 'Oscillator', oscType: 1, min: 0, max: 1, speed: 0, offset: 0.25 }, 0, wideRange)
    if (!Number.isFinite(oscMid) || oscMid !== 0) {
        throw new Error(`Expected Oscillator at 0.5 on [-1e308, 1e308] to be 0, got ${oscMid}`)
    }
    const audioMid = p.resolveUniformValue({ _ast: { type: 'Audio' }, type: 'Audio', band: 1, min: 0, max: 1 }, 0, wideRange)
    if (audioMid !== 0) {
        throw new Error(`Expected Audio at 0.5 on [-1e308, 1e308] to be 0, got ${audioMid}`)
    }
})

test('Pipeline - getAudioInputRequirements ignores prototype-inherited Audio descriptors (GAP-757)', () => {
    const reqFor = (value) => {
        const p = new Pipeline({ passes: [{ uniforms: { a: value } }] }, new MockBackend())
        return p.getAudioInputRequirements()
    }
    for (const inherited of [
        Object.create({ type: 'Audio', band: 1 }),
        Object.create({ _ast: { type: 'Audio' }, band: 1 }),
        Object.create({ type: 'Audio', band: 1, name: 'mic', channel: 1 }),
    ]) {
        const req = reqFor(inherited)
        if (req.needsLegacy !== false || req.needsLegacyRaw !== false || req.selected.length !== 0) {
            throw new Error(`Expected empty audio requirements for inherited Audio, got ${JSON.stringify(req)}`)
        }
    }
    const ownLegacy = reqFor({ type: 'Audio', band: 1 })
    if (ownLegacy.needsLegacy !== true) {
        throw new Error(`Expected own legacy Audio to set needsLegacy=true, got ${JSON.stringify(ownLegacy)}`)
    }
    const ownSelector = reqFor({ type: 'Audio', band: 1, name: 'mic', channel: 1 })
    if (ownSelector.selected.length !== 1 || ownSelector.selected[0].name !== 'mic') {
        throw new Error(`Expected own Audio selector to register capture, got ${JSON.stringify(ownSelector)}`)
    }
    const inheritedSelectorAst = reqFor(Object.assign(Object.create({ _ast: { type: 'Audio', name: 'protoMic' } }), { type: 'Audio', band: 1 }))
    if (inheritedSelectorAst.needsLegacy !== true || inheritedSelectorAst.selected.length !== 0) {
        throw new Error(`Expected inherited _ast.name not to affect own legacy Audio, got ${JSON.stringify(inheritedSelectorAst)}`)
    }
})

test('Pipeline - resolveUniformValue ignores prototype-inherited automation properties (GAP-754)', () => {
    const p = new Pipeline({ passes: [] }, new MockBackend())
    p.externalState = {}
    const spec = { min: 0, max: 10 }
    for (const kind of ['Oscillator', 'Midi', 'Audio']) {
        const inheritedType = Object.create({ type: kind, oscType: 0, min: 0.5, max: 1, speed: 1, offset: 0, seed: 1 })
        const resType = p.resolveUniformValue(inheritedType, 0, spec)
        if (resType !== inheritedType) {
            throw new Error(`Expected inherited ${kind} type to pass through, got ${resType}`)
        }
        const inheritedAst = Object.create({ _ast: { type: kind, oscType: 0, min: 0.5, max: 1 } })
        const resAst = p.resolveUniformValue(inheritedAst, 0, spec)
        if (resAst !== inheritedAst) {
            throw new Error(`Expected inherited ${kind} _ast to pass through, got ${resAst}`)
        }
        const ownTypeInheritedAst = Object.assign(Object.create({ _ast: { type: kind } }), { type: 'Other' })
        if (p.resolveUniformValue(ownTypeInheritedAst, 0, spec) !== ownTypeInheritedAst) {
            throw new Error(`Expected inherited ${kind} _ast with own Other type to pass through`)
        }
    }
    const ownOsc = { type: 'Oscillator', oscType: 0, min: 0.5, max: 1, speed: 0, offset: 0, seed: 1 }
    if (typeof p.resolveUniformValue(ownOsc, 0, spec) !== 'number') {
        throw new Error('Expected own Oscillator descriptor to evaluate to a number')
    }
    const ownAstOsc = { _ast: { type: 'Oscillator', oscType: 0, min: 0.5, max: 1 }, oscType: 0, min: 0.5, max: 1, speed: 0, offset: 0, seed: 1 }
    if (typeof p.resolveUniformValue(ownAstOsc, 0, spec) !== 'number') {
        throw new Error('Expected own _ast Oscillator descriptor to evaluate to a number')
    }
})

test('Pipeline - isRuntimeIntegerFunction requires own type and fn properties (GAP-760)', () => {
    const inheritedFn = Object.create({ fn: () => 1 })
    const inheritedType = Object.create({ type: 'int' })
    const ownFn = { fn: () => 1 }
    const ownType = { type: 'int' }
    if (isRuntimeIntegerFunction(inheritedFn, ownType, null) !== false) {
        throw new Error('Expected prototype-inherited fn to return false')
    }
    if (isRuntimeIntegerFunction(ownFn, inheritedType, null) !== false) {
        throw new Error('Expected prototype-inherited spec.type to return false')
    }
    if (isRuntimeIntegerFunction(null, ownType, null) !== false) {
        throw new Error('Expected null value to return false')
    }
    if (isRuntimeIntegerFunction(ownFn, null, null) !== false) {
        throw new Error('Expected null spec to return false')
    }
    if (isRuntimeIntegerFunction(ownFn, ownType, null) !== true) {
        throw new Error('Expected own fn and own int spec to return true')
    }
})

test('Pipeline - automation dispatch ignores prototype-inherited _ast.type (GAP-762)', () => {
    const p = new Pipeline({ passes: [] }, new MockBackend())
    p.externalState = {
        midi: { velocity: 0.9, gate: 1, key: 60, cc: {}, getChannel: () => ({ key: 60, velocity: 0.9, gate: 1, cc: {} }) },
        audio: { low: 0.25, mid: 0.5, high: 0.75, getDeviceChannelState: () => ({ low: 0.25, mid: 0.5, high: 0.75 }) },
    }
    const plainMidi = p.resolveUniformValue({ type: 'Midi', channel: 1, mode: 0, min: 0, max: 1 }, 0, { min: 0, max: 1 })
    const midiWithInhOscAst = p.resolveUniformValue(
        Object.assign(Object.create({ _ast: { type: 'Oscillator' } }), { type: 'Midi', channel: 1, mode: 0, min: 0, max: 1, oscType: 0, speed: 0, offset: 0.25 }),
        0,
        { min: 0, max: 1 },
    )
    if (midiWithInhOscAst !== plainMidi) {
        throw new Error(`Expected Midi with inherited _ast.type=Oscillator to evaluate as Midi (${plainMidi}), got ${midiWithInhOscAst}`)
    }
    const plainAudio = p.resolveUniformValue({ type: 'Audio', band: 2, min: 0, max: 1 }, 0, { min: 0, max: 1 })
    const audioWithInhMidiAst = p.resolveUniformValue(
        Object.assign(Object.create({ _ast: { type: 'Midi' } }), { type: 'Audio', band: 2, min: 0, max: 1, channel: 1, mode: 0 }),
        0,
        { min: 0, max: 1 },
    )
    if (audioWithInhMidiAst !== plainAudio) {
        throw new Error(`Expected Audio with inherited _ast.type=Midi to evaluate as Audio (${plainAudio}), got ${audioWithInhMidiAst}`)
    }
    const ownOsc = p.resolveUniformValue({ type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 0, offset: 0.25 }, 0, { min: 0, max: 1 })
    if (Math.abs(ownOsc - 0.5) > 1e-12) {
        throw new Error(`Expected own Oscillator at offset 0.25 to be 0.5, got ${ownOsc}`)
    }
})

test('GAP-791: Pipeline.dispose requires own loseContext and backendLost option properties', () => {
    const run = (opts) => {
        const calls = []
        const backend = {
            destroy(o) { calls.push(['destroy', o]) },
            releaseColorOutput() { calls.push(['releaseColorOutput']) }
        }
        const pipeline = new Pipeline({ passes: [], textures: new Map() }, backend)
        pipeline.sinkManager = { close(o) { calls.push(['close', o]) } }
        pipeline.dispose(opts)
        return calls
    }
    const assertJson = (actual, expected, label) => {
        const a = JSON.stringify(actual)
        const e = JSON.stringify(expected)
        if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`)
    }
    assertJson(
        run(Object.create({ backendLost: true })),
        [['close', null], ['destroy', { skipTextures: true, loseContext: false }]],
        'inherited backendLost'
    )
    assertJson(
        run(Object.create({ loseContext: true })),
        [['close', null], ['destroy', { skipTextures: true, loseContext: false }]],
        'inherited loseContext'
    )
    assertJson(
        run({ backendLost: undefined, loseContext: undefined }),
        [['close', null], ['destroy', { skipTextures: true, loseContext: false }]],
        'explicit undefined'
    )
    assertJson(
        run({ backendLost: true }),
        [['close', { backendLost: true }], ['releaseColorOutput']],
        'explicit backendLost'
    )
    assertJson(
        run({ loseContext: true }),
        [['close', null], ['destroy', { skipTextures: true, loseContext: true }]],
        'explicit loseContext'
    )
})

test('GAP-796: Pipeline constructor, resolveDimension, and renderFrozenPointConsumers require own options', () => {
    const vcSentinel = { sentinel: true }
    const inherited = new Pipeline({ passes: [], textures: new Map() }, new MockBackend(), Object.create({
        viewContext: vcSentinel,
        texturePooling: true,
    }))
    if (inherited.viewContext === vcSentinel) throw new Error('inherited viewContext should be ignored')
    if (inherited.texturePooling !== false) throw new Error('inherited texturePooling should be ignored')
    if (inherited.resolveDimension(0, 100, {}, Object.create({ min: 50 })) !== 1) {
        throw new Error('inherited min should be ignored')
    }

    const own = new Pipeline({ passes: [], textures: new Map() }, new MockBackend(), {
        viewContext: vcSentinel,
        texturePooling: true,
    })
    if (own.viewContext !== vcSentinel) throw new Error('own viewContext should be honored')
    if (own.texturePooling !== true) throw new Error('own texturePooling should be honored')
    if (own.resolveDimension(0, 100, {}, { min: 50 }) !== 50) {
        throw new Error('own min should be honored')
    }
    if (own.resolveDimension(0, 100, {}, { min: undefined }) !== 1) {
        throw new Error('own undefined min should default to 1')
    }

    // renderFrozenPointConsumers: inherited emitterStep: 'bad' must not abort; own emitterStep: 'bad' aborts with 0
    const frozenPipeline = new Pipeline({
        passes: [{ id: 'c0', program: 'c0', stepIndex: 0, inputs: {}, outputs: { fragColor: 'out' }, uniforms: {} }],
        textures: new Map([['out', { width: 1, height: 1, format: 'rgba16f' }]]),
        stepStateKeys: [{
            state: {},
            shared: { xyz: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' } },
        }],
    }, new MockBackend())
    let seenTime = null
    frozenPipeline.lastTime = 1.25
    frozenPipeline.writeViewGlobals = () => {}
    frozenPipeline.updateGlobalUniforms = (t) => { seenTime = t }
    frozenPipeline.executeGraphPass = () => 1
    frozenPipeline.backend.beginFrame = () => {}
    frozenPipeline.backend.endFrame = () => {}
    frozenPipeline.renderFrozenPointConsumers(Object.create({ time: 99, emitterStep: 'bad' }))
    if (seenTime !== 1.25) throw new Error(`inherited time/emitterStep should be ignored, got seenTime=${seenTime}`)
    seenTime = null
    frozenPipeline.renderFrozenPointConsumers({ time: 7.5 })
    if (seenTime !== 7.5) throw new Error(`own time should be honored, got seenTime=${seenTime}`)
    const aborted = frozenPipeline.renderFrozenPointConsumers({ emitterStep: 'bad' })
    if (aborted !== 0) throw new Error(`own invalid emitterStep should return 0, got ${aborted}`)
})

test('GAP-831: renderPaced tolerates null options and requires own drainAfterDraw', async () => {
    const run = async (options) => {
        let waits = 0
        const p = Object.create(Pipeline.prototype)
        p._disposed = false
        p.isCompiling = false
        Object.defineProperty(p, 'hasSimulation', { value: true })
        p.graph = {}
        p.backend = {
            isContextLost: false,
            waitForSubmittedWork: async () => { waits++ },
            trackPendingFrameWork: () => {},
        }
        p.cancelSceneSplit = () => {}
        p.advancePaced = () => Promise.resolve()
        p.draw = () => {}
        await p.renderPaced(0, 0, options)
        return waits
    }
    if (await run(null) !== 1) throw new Error('null options must default drainAfterDraw to true')
    if (await run(undefined) !== 1) throw new Error('undefined options must default drainAfterDraw to true')
    if (await run(Object.create({ drainAfterDraw: false })) !== 1) throw new Error('inherited drainAfterDraw must be ignored')
    Object.prototype.drainAfterDraw = false
    try {
        if (await run({}) !== 1) throw new Error('Object.prototype.drainAfterDraw must be ignored')
        if (await run({ drainAfterDraw: undefined }) !== 1) throw new Error('own undefined drainAfterDraw must default to true')
        if (await run({ drainAfterDraw: false }) !== 0) throw new Error('own drainAfterDraw: false must be honored')
    } finally {
        delete Object.prototype.drainAfterDraw
    }
})

test('GAP-832: asyncInit updateTexture tolerates null options and requires own orientation', () => {
    let capturedCtx = null
    const p = Object.create(Pipeline.prototype)
    p._asyncRenders = new Map()
    p._asyncLifetimes = new Map()
    p._asyncParamCache = new Map()
    p._pendingAsyncUploads = new Map()
    p._asyncInitPromises = new Map()
    p._clearPendingAsyncUploads = () => {}
    p._disposed = false
    p.width = 4
    p.height = 4
    p.globalUniforms = {}
    p.stateIdOf = () => 's0'
    p._startAsyncInit('n0', { asyncInit(ctx) { capturedCtx = ctx; return Promise.resolve() } })

    const read = (options) => {
        p._pendingAsyncUploads.clear()
        capturedCtx.updateTexture('t', {}, options)
        return [...p._pendingAsyncUploads.values()][0]?.orientation
    }
    if (read(null) !== 'flipY') throw new Error('null options must default orientation to flipY')
    if (read(undefined) !== 'flipY') throw new Error('undefined options must default orientation to flipY')
    if (read(Object.create({ orientation: 'none' })) !== 'flipY') throw new Error('inherited orientation must be ignored')
    Object.prototype.orientation = 'none'
    try {
        if (read({}) !== 'flipY') throw new Error('Object.prototype.orientation must be ignored')
        if (read({ orientation: undefined }) !== 'flipY') throw new Error('own undefined orientation must default to flipY')
        if (read({ orientation: 'none' }) !== 'none') throw new Error('own orientation: none must be honored')
    } finally {
        delete Object.prototype.orientation
    }
})

runTests()
