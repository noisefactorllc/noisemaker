import assert from 'node:assert'
import { Pipeline } from '../src/runtime/pipeline.js'
import { WebGPUBackend, countFragmentOutputs } from '../src/runtime/backends/webgpu.js'

let passed = 0
let failed = 0

async function test(name, fn) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (err) {
        console.error(`FAIL: ${name}`)
        console.error(err.message)
        failed++
    }
}

/** Backend with a device that records every createRenderPipeline descriptor. */
function stubBackend() {
    const renderPipelines = []
    const backend = Object.create(WebGPUBackend.prototype)
    backend.programs = new Map()
    backend.device = {
        createShaderModule(desc) {
            return { desc, async getCompilationInfo() { return { messages: [] } } }
        },
        async createRenderPipelineAsync(desc) {
            renderPipelines.push(desc)
            return { desc, getBindGroupLayout() { return {} } }
        }
    }
    return { backend, renderPipelines }
}

const MRT_FRAGMENT = `
struct FragmentInput {
  @location(0) v_worldPos: vec3f,
  @location(1) v_worldNormal: vec3f,
  @location(2) v_texCoord: vec2f,
}

struct GBufferOutput {
  @location(0) albedoMetallic: vec4f,
  @location(1) normalRoughness: vec4f,
  @location(2) positionEmission: vec4f,
  @location(3) depth: f32,
}

@fragment
fn fs_main(input: FragmentInput, @builtin(position) fragCoord: vec4f) -> GBufferOutput {
  var output: GBufferOutput;
  output.albedoMetallic = vec4f(1.0);
  output.normalRoughness = vec4f(1.0);
  output.positionEmission = vec4f(1.0);
  output.depth = fragCoord.z;
  return output;
}
`

const MESH_VERTEX = `
struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) v_worldPos: vec3f,
  @location(1) v_worldNormal: vec3f,
  @location(2) v_texCoord: vec2f,
}

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
  var output: VertexOutput;
  output.position = vec4f(0.0, 0.0, 0.0, 1.0);
  return output;
}
`

const SINGLE_OUTPUT_FRAGMENT = `
@fragment
fn main(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
  return vec4f(1.0, 0.0, 0.0, 1.0);
}
`

const COMBINED_SINGLE_OUTPUT = `
struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) v_texCoord: vec2f,
  @location(1) v_colour: vec4f,
}

@vertex
fn vs_main(@builtin(vertex_index) i: u32) -> VertexOutput {
  var out: VertexOutput;
  out.position = vec4f(0.0, 0.0, 0.0, 1.0);
  return out;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  return input.v_colour;
}
`

await test('screen and auto triangle counts reach the render encoder as the same vertex count', () => {
    const { backend } = stubBackend()
    backend.textures = new Map([['target', { view: {}, width: 8, height: 8, gpuFormat: 'rgba8unorm' }]])
    backend.getDepthTexture = () => ({ createView: () => ({}) })
    backend.resolve3DRenderPipeline = () => ({})
    backend.createBindGroup = () => ({})
    const draws = []
    backend.commandEncoder = { beginRenderPass: () => ({
        setPipeline() {}, setBindGroup() {}, setViewport() {}, end() {},
        draw: (...args) => draws.push(args)
    }) }
    for (const [surface, expected] of [[undefined, 3], [{ width: 3, height: 2 }, 6]]) {
        for (const count of ['auto', 'screen']) {
            const pass = { drawMode: 'triangles', count, inputs: { meshPositions: 'global_mesh0' }, outputs: { color: 'target' } }
            backend.executeRenderPass(pass, {}, { surfaces: { mesh0: surface } })
            assert.deepStrictEqual(draws.pop(), [expected, 1, 0, 0])
        }
    }
})

await test('a 4-output fragment shader builds no eager single-target pipeline', async () => {
    const { backend, renderPipelines } = stubBackend()
    await backend.compileProgram('scene_mesh_gbuf', {
        vertexWGSL: MESH_VERTEX,
        fragment: MRT_FRAGMENT,
        perBindingUniforms: true
    })
    assert.strictEqual(renderPipelines.length, 0,
        `an MRT program must defer to resolveMRTRenderPipeline, but ${renderPipelines.length} ` +
        `pipeline(s) were created eagerly with ${JSON.stringify(renderPipelines[0]?.fragment?.targets)}`)
})

await test('the deferred MRT program still registers and carries its modules', async () => {
    const { backend } = stubBackend()
    const info = await backend.compileProgram('scene_mesh_gbuf', {
        vertexWGSL: MESH_VERTEX,
        fragment: MRT_FRAGMENT,
        perBindingUniforms: true
    })
    assert.ok(backend.programs.has('scene_mesh_gbuf'), 'program must still be registered')
    assert.ok(info.vertexModule, 'vertex module must be retained for the MRT resolver')
    assert.ok(info.fragmentModule, 'fragment module must be retained for the MRT resolver')
    assert.strictEqual(info.vertexEntryPoint, 'vs_main')
    assert.strictEqual(info.fragmentEntryPoint, 'fs_main')
    assert.ok(info.pipelineCache instanceof Map, 'the pipeline cache must exist for the resolver')
})

await test('a single-output program builds the requested format and reuses it', async () => {
    const { backend, renderPipelines } = stubBackend()
    const info = await backend.compileProgram('effect_2d', { fragment: SINGLE_OUTPUT_FRAGMENT, targets: [{ formats: ['rgba32f'] }] })
    assert.strictEqual(renderPipelines.length, 1,
        'the 2D effect path relies on the eager pipeline being warm')
    assert.deepStrictEqual(renderPipelines[0].fragment.targets.map(t => t.format), ['rgba32float'])
    assert.equal(backend.resolveRenderPipeline(info, { format: 'rgba32float' }), info.pipeline)
    assert.ok(info.pipeline, 'programInfo.pipeline must stay populated for single-output programs')
    assert.strictEqual(info.pipelineCache.size, 1, 'the eager pipeline must be seeded into the cache')
})

await test('a fragment shader that writes its own depth builds no pipeline without a depth buffer', async () => {
    const source = (output, value) => `${output}
@fragment
fn fs_main(@builtin(position) position: vec4f) -> Output { return ${value}; }`
    const DEPTH = source('struct Output { @location(0) color: f32, @builtin(frag_depth) depth: f32 }', 'Output(position.z, position.z)')
    const COLOR = source('struct Output { @location(0) color: f32 }', 'Output(position.z)')
    for (const [fragment, eager] of [[DEPTH, 0], [COLOR, 1]]) {
        const { backend, renderPipelines } = stubBackend()
        const info = await backend.compileProgram('caster', { vertexWGSL: MESH_VERTEX, fragment, perBindingUniforms: true, targets: eager ? [{ formats: ['r32f'] }] : [] })
        assert.deepStrictEqual([renderPipelines.length, info.pipelineCache.size], [eager, eager])
    }
})

await test('vertex varying @locations do not count as fragment outputs', async () => {
    const { backend, renderPipelines } = stubBackend()
    await backend.compileProgram('combined', { wgsl: COMBINED_SINGLE_OUTPUT })
    assert.strictEqual(renderPipelines.length, 1,
        'a combined shader with three vertex varyings but ONE fragment output is not MRT')
    assert.strictEqual(renderPipelines[0].fragment.targets.length, 1)
})

await test('the legacy bind group path names the program it cannot serve', async () => {
    const { backend } = stubBackend()
    const info = await backend.compileProgram('scene_mesh_gbuf', {
        vertexWGSL: MESH_VERTEX,
        fragment: MRT_FRAGMENT,
        perBindingUniforms: true
    })
    assert.strictEqual(info.pipeline, null, 'precondition: an MRT program has no eager pipeline')
    // Dereferencing the missing pipeline gives "Cannot read properties of null",
    // which says nothing about which program or why it has no pipeline.
    assert.throws(
        () => backend.createLegacyBindGroup({ id: 'gbuf_pass', program: 'scene_mesh_gbuf' }, info, {}),
        /scene_mesh_gbuf/,
        'the failure must name the program')
    assert.throws(
        () => backend.createLegacyBindGroup({ id: 'gbuf_pass', program: 'scene_mesh_gbuf' }, info, {}),
        /@location/,
        'the failure must say why there is no pipeline to take a layout from')
})

await test('countFragmentOutputs and MRT deferral survive // /* line comments and nested block comments', async () => {
    const wgslLineBlock = `
// note: /* starts in a line comment
struct FragOut {
    @location(0) albedo: vec4f,
    @location(1) normal: vec4f,
    @location(2) depth: vec4f,
    @location(3) emissive: vec4f,
}
// end */
@fragment fn main() -> FragOut { var o: FragOut; return o; }
`
    assert.strictEqual(countFragmentOutputs(wgslLineBlock, 'main'), 4,
        'line-comment /* must not delete live MRT struct before a later */')

    const { backend: b1, renderPipelines: p1 } = stubBackend()
    await b1.compileProgram('mrt_line_comment', { vertexWGSL: MESH_VERTEX, fragment: wgslLineBlock })
    assert.strictEqual(p1.length, 0, '4-output MRT shader with // /* comment must not build eager single-target pipeline')

    const wgslNested = `
struct FragOut {
    @location(0) color: vec4f,
    /* outer /* inner */ } @location(1) fake: vec4f, */
    @location(1) normal: vec4f,
}
@fragment fn main() -> FragOut { var o: FragOut; return o; }
`
    assert.strictEqual(countFragmentOutputs(wgslNested, 'main'), 2,
        'nested block comment containing } must not truncate MRT output struct')

    const { backend: b2, renderPipelines: p2 } = stubBackend()
    await b2.compileProgram('mrt_nested_comment', { vertexWGSL: MESH_VERTEX, fragment: wgslNested })
    assert.strictEqual(p2.length, 0, '2-output MRT shader with nested block comment must not build eager single-target pipeline')
})

await test('executeRenderPass and executeMRTRenderPass reject unsafe integer and toxic instanceCount and pass id safely', () => {
    const tex = { view: {}, renderView: {}, width: 8, height: 8, format: 'rgba16float', gpuFormat: 'rgba16float' }
    const { backend } = stubBackend()
    backend.textures = new Map([['out0', tex], ['out1', tex]])
    backend.parseGlobalName = () => null
    backend.resolveFormat = (f) => f
    backend.getDepthTexture = () => ({ createView() { return {} } })
    backend.resolve3DRenderPipeline = () => ({})
    backend.resolveMRTRenderPipeline = () => ({})
    backend.commandEncoder = { beginRenderPass() { throw new Error('should not begin render pass') } }

    const badValues = [Number.MAX_SAFE_INTEGER + 1, Symbol('i'), Object.create(null), { toString() { throw new Error('boom') } }]
    for (const instanceCount of badValues) {
        assert.throws(
            () => backend.executeRenderPass({ id: 'p0', drawMode: 'triangles', instanceCount, outputs: { color: 'out0' } }, {}, {}),
            (e) => e instanceof RangeError && /instanceCount must be a positive integer/.test(e.message)
        )
        assert.throws(
            () => backend.executeMRTRenderPass({ id: 'p0', drawMode: 'triangles', instanceCount, outputs: { c0: 'out0', c1: 'out1' } }, {}, {}, ['c0', 'c1']),
            (e) => e instanceof RangeError && /instanceCount must be a positive integer/.test(e.message)
        )
    }
    assert.throws(
        () => backend.executeRenderPass({ id: Object.create(null), drawMode: 'triangles', instanceCount: 0, outputs: { color: 'out0' } }, {}, {}),
        (e) => e instanceof RangeError && /instanceCount must be a positive integer/.test(e.message)
    )
    assert.throws(
        () => backend.executeMRTRenderPass({ id: Object.create(null), drawMode: 'triangles', instanceCount: 0, outputs: { c0: 'out0', c1: 'out1' } }, {}, {}, ['c0', 'c1']),
        (e) => e instanceof RangeError && /instanceCount must be a positive integer/.test(e.message)
    )
})

await test('the graph builds the exact MRT, 3D, point and compute variants once before drawing', async () => {
    const { backend, renderPipelines } = stubBackend()
    const computations = []
    backend.device.createComputePipelineAsync = async ({ compute }) => {
        computations.push(compute.entryPoint)
        return compute
    }
    const mesh = { program: 'mesh', drawMode: 'triangles', cullMode: 'front', outputs: { a: 'a', b: 'b', c: 'c', d: 'd' } }
    const graph = {
        passes: [
            mesh, { ...mesh }, { ...mesh, cullMode: 'back' },
            { program: 'color', outputs: { color: 'a' }, drawMode: 'points' },
            { program: 'color', outputs: { color: 'a' }, drawMode: 'triangles', cullMode: 'none' },
            ...['second', 'second', 'first'].map(entryPoint => ({ program: 'compute', entryPoint }))
        ],
        programs: {
            mesh: { vertexWGSL: MESH_VERTEX, fragment: MRT_FRAGMENT },
            color: { fragment: SINGLE_OUTPUT_FRAGMENT },
            compute: { wgsl: '@compute @workgroup_size(1) fn first() {} @compute @workgroup_size(1) fn second() {}' }
        },
        textures: new Map([['d', { format: 'r32f' }]])
    }
    await new Pipeline(graph, backend).compilePrograms()
    const formats = ['rgba16float', 'rgba16float', 'rgba16float', 'r32float']
    for (const cullMode of ['back', 'front']) {
        const p = backend.resolveMRTRenderPipeline(backend.programs.get('mesh'), { formats, depth: true, cullMode })
        assert.deepStrictEqual(p.desc.fragment.targets.map(t => t.format), formats)
        assert.equal(p.desc.primitive.cullMode, cullMode)
        assert.ok(p.desc.depthStencil)
    }
    const color = backend.programs.get('color')
    assert.ok(backend.resolveRenderPipeline(color, { format: formats[0], topology: 'point-list' }).desc)
    assert.ok(backend.resolve3DRenderPipeline(color, { format: formats[0], cullMode: 'none' }).desc)
    assert.equal(renderPipelines.length, 4)
    for (const entry of ['first', 'second']) assert.equal(backend.getComputePipeline(backend.programs.get('compute'), entry).entryPoint, entry)
    assert.deepEqual(computations.sort(), ['first', 'second'])
})

await test('a source error prevents every link and the first graph error wins', async () => {
    const { backend, renderPipelines } = stubBackend()
    const names = ['valid', 'broken', 'other']
    const graph = {
        passes: names.map(program => ({ program })),
        programs: Object.fromEntries(names.map(name => [name, { fragment: SINGLE_OUTPUT_FRAGMENT + '// ' + name }]))
    }
    backend.device.createShaderModule = ({ code }) => ({
        async getCompilationInfo() {
            if (code.includes('// broken')) await new Promise(resolve => setTimeout(resolve, 2))
            return { messages: /\/\/ (broken|other)/.test(code) ? [{ type: 'error', lineNum: 2, message: 'bad' }] : [] }
        }
    })
    await assert.rejects(new Pipeline(graph, backend).compilePrograms(), { code: 'ERR_SHADER_COMPILE', program: 'broken' })
    assert.equal(backend.programs.size, 0)
    assert.equal(renderPipelines.length, 0)
})

await test('a rejected asynchronous pipeline names the program and leaves the prior one installed', async () => {
    const { backend } = stubBackend()
    const prior = {}
    backend.programs.set('live', prior)
    backend.device.createRenderPipelineAsync = async () => { throw new Error('unsupported target') }
    await assert.rejects(backend.compileProgram('live', { fragment: SINGLE_OUTPUT_FRAGMENT }), { code: 'ERR_SHADER_LINK', program: 'live' })
    assert.equal(backend.programs.get('live'), prior)
})

await test('a device lost just before or after a pipeline answer prevents registration', async () => {
    for (const first of [false, true]) {
        const { backend } = stubBackend()
        let lost
        backend.device.lost = new Promise(resolve => { lost = resolve })
        backend.device.createRenderPipelineAsync = async () => {
            if (first) lost({ reason: 'destroyed' })
            else setTimeout(() => lost({ reason: 'destroyed' }), 0)
            return {}
        }
        await assert.rejects(backend.compileProgram('lost', { fragment: SINGLE_OUTPUT_FRAGMENT }), /device lost/)
        assert.equal(backend.programs.size, 0)
        assert.equal(backend._building.size, 0)
    }
})

console.log(`\nWebGPU MRT pipeline: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
