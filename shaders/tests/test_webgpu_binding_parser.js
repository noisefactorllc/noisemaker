import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { expand } from '../src/runtime/expander.js'
import { registerEffect, unregisterEffect } from '../src/runtime/registry.js'

function test(name, fn) {
    try {
        console.log(`Running test: ${name}`)
        fn()
        console.log(`PASS: ${name}`)
    } catch (error) {
        console.error(`FAIL: ${name}`)
        console.error(error)
        process.exit(1)
    }
}

function parseBindings(source) {
    const backend = Object.create(WebGPUBackend.prototype)
    return backend.parseShaderBindings(source)
}

test('WebGPU binding parser classifies cube textures as sampled textures', () => {
    const source = `
@group(0) @binding(0) var reflectionProbe: texture_cube<f32>;
@group(0) @binding(1) var samp: sampler;

@fragment
fn main() -> @location(0) vec4<f32> {
    return textureSampleLevel(reflectionProbe, samp, vec3f(0.0, 1.0, 0.0), 0.0);
}
`
    const bindings = parseBindings(source)
    const probe = bindings.find((binding) => binding.name === 'reflectionProbe')
    if (!probe || probe.type !== 'texture') {
        throw new Error(`cube binding was not classified as a texture: ${JSON.stringify(probe)}`)
    }
})

test('WebGPU binding parser ignores dead bindings mentioned only in block comments', () => {
    const source = `
@group(0) @binding(0) var liveTex: texture_2d<f32>;
@group(0) @binding(1) var deadTex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

/*
 * deadTex used to be sampled here, but this pass no longer needs it.
 */
@fragment
fn main(@builtin(position) fragCoord: vec4<f32>) -> @location(0) vec4<f32> {
    let uv = fragCoord.xy / vec2<f32>(64.0, 64.0);
    return textureSample(liveTex, samp, uv);
}
`

    const names = parseBindings(source).map((binding) => binding.name)

    if (names.includes('deadTex')) {
        throw new Error(`dead block-comment-only binding was retained: ${names.join(', ')}`)
    }
    if (!names.includes('liveTex') || !names.includes('samp')) {
        throw new Error(`live bindings were not preserved: ${names.join(', ')}`)
    }
})

test('WebGPU binding parser handles nested block comments', () => {
    const source = `
@group(0) @binding(0) var liveTex: texture_2d<f32>;
@group(0) @binding(1) var deadTex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

/*
 * Outer comment start.
 * /*
 *  Nested comment mentions deadTex.
 * */
 * Outer comment also mentions deadTex.
 */
@fragment
fn main(@builtin(position) fragCoord: vec4<f32>) -> @location(0) vec4<f32> {
    let uv = fragCoord.xy / vec2<f32>(64.0, 64.0);
    return textureSample(liveTex, samp, uv);
}
`

    const names = parseBindings(source).map((binding) => binding.name)

    if (names.includes('deadTex')) {
        throw new Error(`nested block-comment-only binding was retained: ${names.join(', ')}`)
    }
    if (!names.includes('liveTex') || !names.includes('samp')) {
        throw new Error(`live bindings were not preserved: ${names.join(', ')}`)
    }
})

test('WebGPU binding parser ignores block delimiters inside line comments', () => {
    const source = `
@group(0) @binding(0) var liveTex: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;

// /* This is only a line comment and must not start a block comment.
@fragment
fn main(@builtin(position) fragCoord: vec4<f32>) -> @location(0) vec4<f32> {
    let uv = fragCoord.xy / vec2<f32>(64.0, 64.0);
    return textureSample(liveTex, samp, uv);
}
// */ This is also only a line comment.
`

    const names = parseBindings(source).map((binding) => binding.name)

    if (!names.includes('liveTex') || !names.includes('samp')) {
        throw new Error(`line-comment block delimiters stripped live bindings: ${names.join(', ')}`)
    }
})

test('WebGPU binding parser ignores storage bindings declared only in comments', () => {
    const source = `
@group(0) @binding(0) var<uniform> volumeSize: i32;
/*
@group(0) @binding(1) var deadStorageTex: texture_storage_2d<rgba16float, write>;
*/
@group(0) @binding(2) var stateTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= u32(volumeSize) || id.y >= u32(volumeSize)) {
        return;
    }
    textureStore(stateTex, vec2<i32>(id.xy), vec4<f32>(1.0));
}
`

    const names = parseBindings(source).map((binding) => binding.name)

    if (names.includes('deadStorageTex')) {
        throw new Error(`commented-out storage texture binding was retained: ${names.join(', ')}`)
    }
    if (!names.includes('volumeSize') || !names.includes('stateTex')) {
        throw new Error(`live compute bindings were not preserved: ${names.join(', ')}`)
    }
})

// ---------------------------------------------------------------------------
// Cull state must be derived from the pass, identically on every WebGPU
// pipeline path, and must correspond to what WebGL2 does.
//
// WebGL2 culls with frontFace(CCW) on unflipped geometry. The WGSL mesh vertex
// shader flips clip-space Y, which reverses triangle winding in framebuffer
// space, so 'cw' is the WebGPU spelling of the same thing. Getting this wrong
// culls exactly the faces that should be kept.
// ---------------------------------------------------------------------------

import { resolveCullState } from '../src/runtime/backends/webgpu.js'

test('cull state leaves MRT passes uncalled unless asked', () => {
    // The MRT path also carries the fullscreen GPGPU passes that compute-style
    // effects compile down to, and WebGL2 only culls when drawMode is
    // 'triangles'. Defaulting to 'back' here culled those passes away entirely.
    const state = resolveCullState(undefined, 'none')
    if (state.cullMode !== 'none') throw new Error(`expected cullMode 'none', got '${state.cullMode}'`)
})

test('cull state defaults to back-face culling on the mesh path, matching WebGL2', () => {
    const state = resolveCullState(undefined, 'back')
    if (state.cullMode !== 'back') throw new Error(`expected cullMode 'back', got '${state.cullMode}'`)
    if (state.frontFace !== 'cw') throw new Error(`expected frontFace 'cw' for the Y-flipped mesh shader, got '${state.frontFace}'`)
})

test('an explicit cull mode overrides the fallback', () => {
    const state = resolveCullState('back', 'none')
    if (state.cullMode !== 'back') throw new Error(`explicit 'back' must win over fallback 'none', got '${state.cullMode}'`)
})

test('cull state honours an explicit none', () => {
    const state = resolveCullState('none')
    if (state.cullMode !== 'none') throw new Error(`expected cullMode 'none', got '${state.cullMode}'`)
})

test('cull state honours an explicit front', () => {
    const state = resolveCullState('front')
    if (state.cullMode !== 'front') throw new Error(`expected cullMode 'front', got '${state.cullMode}'`)
    if (state.frontFace !== 'cw') throw new Error(`expected frontFace 'cw', got '${state.frontFace}'`)
})

test('WebGPU binding parser classifies writable 3D storage textures', () => {
    const source = `
@group(0) @binding(0) var volumeOut: texture_storage_3d<rgba8unorm, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    textureStore(volumeOut, vec3<i32>(gid), vec4<f32>(1.0));
}
`
    const [binding] = parseBindings(source)
    if (binding?.type !== 'storage_texture' || binding?.name !== 'volumeOut') {
        throw new Error(`3D storage texture was not classified: ${JSON.stringify(binding)}`)
    }
})

test('explicit compute entry point binds only its mapped 3D storage texture', () => {
    const source = `
@group(0) @binding(0) var volumeOut: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(1) var otherOut: texture_storage_3d<rgba8unorm, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    textureStore(volumeOut, vec3<i32>(gid), vec4<f32>(1.0));
}
@compute @workgroup_size(4, 4, 4)
fn other(@builtin(global_invocation_id) gid: vec3<u32>) {
    textureStore(otherOut, vec3<i32>(gid), vec4<f32>(0.5));
}
`
    const backend = Object.create(WebGPUBackend.prototype)
    const volumeView = { label: 'volume' }
    backend.textures = new Map([['node_0_volume', { view: volumeView }]])
    backend.parseGlobalName = () => null
    backend.device = { createBindGroup: ({ entries }) => ({ entries }) }
    const bindings = backend.parseShaderBindings(source)
    const program = {
        module: {}, _sourceHasBindings: true, isCompute: true,
        pipeline: { getBindGroupLayout: () => ({}) },
        bindings, entryPointBindings: backend.parseEntryPointBindings(source, bindings)
    }
    const pass = { entryPoint: 'main', storageTextures: {
        volumeOut: 'node_0_volume', otherOut: 'node_0_volume'
    } }
    const entries = backend.createBindGroup(pass, program, { globalUniforms: {} }).entries
    if (entries.length !== 1 || entries[0].binding !== 0 || entries[0].resource !== volumeView) {
        throw new Error(`selected entry point got wrong storage bindings: ${JSON.stringify(entries)}`)
    }
})


test('selected entry point includes storage textures reached through helper calls', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    const source = `
@group(0) @binding(0) var volumeOut: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(1) var otherOut: texture_storage_3d<rgba8unorm, write>;
fn writeVolume() { textureStore(volumeOut, vec3<i32>(0), vec4<f32>(1.0)); }
fn nested() { writeVolume(); }
@compute @workgroup_size(1) fn main() { nested(); /* otherOut belongs to another entry */ }
@compute @workgroup_size(1) fn other() { textureStore(otherOut, vec3<i32>(0), vec4<f32>(0.5)); }
`
    const selected = backend.parseEntryPointBindings(source, backend.parseShaderBindings(source))
    const actual = [...selected.get('main')].sort()
    if (JSON.stringify(actual) !== '[0]') {
        throw new Error(`helper storage binding set must be [0], got ${JSON.stringify(actual)}`)
    }
    if (JSON.stringify([...selected.get('other')]) !== '[1]') throw new Error('other entry leaked bindings')
})

test('helper struct members named like another entry resource do not bind that resource', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    const source = `
@group(0) @binding(0) var volumeOut: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(1) var otherOut: texture_storage_3d<rgba8unorm, write>;
struct Marker { otherOut: u32, }
fn writeVolume() {
    let marker = Marker(1u);
    if (marker.otherOut == 1u) {
        textureStore(volumeOut, vec3<i32>(0), vec4<f32>(1.0));
    }
}
@compute @workgroup_size(1) fn main() { writeVolume(); }
@compute @workgroup_size(1) fn other() {
    textureStore(otherOut, vec3<i32>(0), vec4<f32>(0.5));
}
`
    const selected = backend.parseEntryPointBindings(source, backend.parseShaderBindings(source))
    if (JSON.stringify([...selected.get('main')]) !== '[0]') {
        throw new Error(`member name leaked an unrelated resource: ${JSON.stringify([...selected.get('main')])}`)
    }
    if (JSON.stringify([...selected.get('other')]) !== '[1]') throw new Error('other entry lost its resource')
})

test('helper parameters and local variables shadow unrelated storage resources', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    const source = `
@group(0) @binding(0) var volumeOut: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(1) var otherOut: texture_storage_3d<rgba8unorm, write>;
fn writeVolume(otherOut: u32) {
    if (otherOut == 1u) {
        textureStore(volumeOut, vec3<i32>(0), vec4<f32>(1.0));
    }
}
fn nested() { let otherOut = 1u; writeVolume(otherOut); }
@compute @workgroup_size(1) fn main() { nested(); }
@compute @workgroup_size(1) fn other() {
    textureStore(otherOut, vec3<i32>(0), vec4<f32>(0.5));
}
`
    const selected = backend.parseEntryPointBindings(source, backend.parseShaderBindings(source))
    if (JSON.stringify([...selected.get('main')]) !== '[0]') {
        throw new Error(`shadowed name leaked an unrelated resource: ${JSON.stringify([...selected.get('main')])}`)
    }
    if (JSON.stringify([...selected.get('other')]) !== '[1]') throw new Error('other entry lost its resource')
})

test('a for-loop local stops shadowing the global storage resource after the loop', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    const source = `
@group(0) @binding(0) var volumeOut: texture_storage_3d<rgba8unorm, write>;
fn writeVolume() {
    for (var volumeOut = 0u; volumeOut < 1u; volumeOut = volumeOut + 1u) {}
    textureStore(volumeOut, vec3<i32>(0), vec4<f32>(1.0));
}
@compute @workgroup_size(1) fn main() { writeVolume(); }
`
    const selected = backend.parseEntryPointBindings(source, backend.parseShaderBindings(source))
    if (JSON.stringify([...selected.get('main')]) !== '[0]') {
        throw new Error(`loop-local shadow leaked after its scope: ${JSON.stringify([...selected.get('main')])}`)
    }
})

test('a local declaration sees the global storage resource in its initializer', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    for (const statement of [
        'let otherOut = textureDimensions(otherOut); if (otherOut.x == 8u) { textureStore(volumeOut, vec3<i32>(0), vec4<f32>(1.0)); }',
        'var otherOut = textureDimensions(otherOut); if (otherOut.x == 8u) { textureStore(volumeOut, vec3<i32>(0), vec4<f32>(1.0)); }',
        'for (var otherOut = textureDimensions(otherOut).x; otherOut > 0u; otherOut = otherOut - 1u) {} textureStore(volumeOut, vec3<i32>(0), vec4<f32>(1.0));'
    ]) {
        const source = `
@group(0) @binding(0) var volumeOut: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(1) var otherOut: texture_storage_3d<rgba8unorm, write>;
fn writeVolume() { ${statement} }
@compute @workgroup_size(1) fn main() { writeVolume(); }
@compute @workgroup_size(1) fn other() {
    textureStore(otherOut, vec3<i32>(0), vec4<f32>(0.5));
}
`
        const selected = backend.parseEntryPointBindings(source, backend.parseShaderBindings(source))
        if (JSON.stringify([...selected.get('main')].sort((a, b) => a - b)) !== '[0,1]') {
            throw new Error(`initializer lost the global resource: ${statement}: ${JSON.stringify([...selected.get('main')])}`)
        }
    }
})

async function testAsync(name, fn) {
    try {
        console.log(`Running test: ${name}`)
        await fn()
        console.log(`PASS: ${name}`)
    } catch (error) {
        console.error(`FAIL: ${name}`)
        console.error(error)
        process.exit(1)
    }
}

function createStubBindingBackend() {
    const bindGroupCalls = []
    const backend = Object.create(WebGPUBackend.prototype)
    backend.programs = new Map()
    backend.textures = new Map([['tex_in', { view: { label: 'input-view' } }]])
    backend.samplers = new Map([['default', { label: 'linear-sampler' }], ['nearest', { label: 'nearest-sampler' }]])
    backend.dummyTextureView = { label: 'dummy-view' }
    backend.activeUniformBuffers = []
    backend._mergedUniforms = {}
    backend._mergedUniformKeys = []
    backend.device = {
        createShaderModule(desc) {
            return { desc, async getCompilationInfo() { return { messages: [] } } }
        },
        async createRenderPipelineAsync(desc) {
            return { label: 'default-render-pipeline', desc, getBindGroupLayout: (group) => ({ pipeline: 'default-render', group }) }
        },
        async createComputePipelineAsync(desc) {
            return { label: 'default-compute-pipeline', desc, getBindGroupLayout: (group) => ({ pipeline: 'default-compute', group }) }
        },
        createBindGroup(desc) {
            bindGroupCalls.push(desc)
            return desc
        }
    }
    backend.createUniformBuffer = () => ({ label: 'legacy-uniform-buffer' })
    return { backend, bindGroupCalls }
}

await testAsync('uniform binding size covers both separate shader stages', async () => {
    const { backend } = createStubBindingBackend()
    const fragment = `
struct Params { tint: vec4f, }
@group(0) @binding(1) var<uniform> c: Params;
@fragment fn main() -> @location(0) vec4f { return c.tint; }`
    const vertexWGSL = `
struct Params { transform: mat4x4f, }
@group(0) @binding(0) var<uniform> v: Params;
@vertex fn vs_main() -> @builtin(position) vec4f { return v.transform * vec4f(1); }`
    const program = await backend.compileRenderProgram('stage-sizes', fragment, { vertexWGSL, targets: [] })
    if (program.declaredUniformBufferSize !== 64) throw new Error('missing vertex transform size')
})

test('explicit dispatch resolves own pass uniforms before global uniforms', () => {
    const { backend } = createStubBindingBackend()
    const state = { globalUniforms: { width: 5, layers: 2 } }
    const pass = { uniforms: { width: 7 }, workgroups: ['width', 3, 'layers'] }
    if (backend.resolveWorkgroups(pass, state).join() !== '7,3,2') throw new Error('wrong dispatch')
    pass.uniforms.width = 9
    if (backend.resolveWorkgroups(pass, state)[0] !== 9) throw new Error('cached dispatch')
    for (const dim of ['constructor', 'missing', 'fraction']) {
        pass.uniforms.fraction = 1.5
        try {
            backend.resolveWorkgroups({ ...pass, workgroups: [dim] }, state)
            throw new Error('invalid dispatch accepted')
        } catch (error) {
            if (error.code !== 'ERR_COMPUTE_DISPATCH_UNRESOLVED') throw error
        }
    }
})

test('compute binds selected uniforms and samplers to the resolved global surface', () => {
    const { backend } = createStubBindingBackend()
    backend.samplers.set('mipmap', { label: 'cube' })
    backend.samplers.set('mipmap2d', { label: 'flat' })
    backend.createSingleUniformBuffer = value => ({ value })
    const source = `
@group(0) @binding(0) var sky: texture_cube<f32>;
@group(0) @binding(1) var skySampler: sampler;
@group(0) @binding(2) var<uniform> gain: f32;
@group(0) @binding(3) var<uniform> params: f32;
@compute @workgroup_size(1) fn draw() {
    let c = textureSampleLevel(sky, skySampler, vec3f(1), 0.0) * gain;
}
@compute @workgroup_size(1) fn other() { let x = params; }`
    const bindings = backend.parseShaderBindings(source)
    const program = {
        bindings, isCompute: true, pipeline: { getBindGroupLayout: () => ({}) },
        entryPointBindings: backend.parseEntryPointBindings(source, bindings),
        samplerTextureNames: backend.parseSamplerTextureUses(source)
    }
    const pass = { entryPoint: 'draw', inputs: { sky: 'global_sky' }, uniforms: { gain: 2 } }
    const surface = { view: {}, mipmaps: true, cube: true }
    const state = { surfaces: { sky: surface } }
    const { entries } = backend.createBindGroup(pass, program, state)
    if (entries.map(e => e.binding).join() !== '0,1,2' || entries[0].resource !== surface.view ||
        entries[1].resource.label !== 'cube' || entries[2].resource.buffer.value !== 2) {
        throw new Error('wrong selected bindings or sampler')
    }
    surface.cube = false
    if (backend.createBindGroup(pass, program, state).entries[1].resource.label !== 'flat') {
        throw new Error('missing surface mipmaps')
    }
})

test('scene mip faces truncate and wrap like WebGL', () => {
    const { backend } = createStubBindingBackend()
    const views = Array.from({ length: 6 }, (_, i) => [{}, { i }])
    backend.textures.set('sky', { cube: true, mipmaps: true, mipLevels: 2, mipFaceViews: views })
    backend.getResamplePipeline = () => ({ getBindGroupLayout: () => ({}) })
    const faces = []
    backend.commandEncoder = {
        beginRenderPass({ colorAttachments }) {
            faces.push(colorAttachments[0].view.i)
            return { setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }
        }
    }
    backend.generateSceneSpecularMipmaps('sky', -1.25, 2)
    backend.generateSceneSpecularMipmaps('sky', 7.5)
    backend.generateSceneSpecularMipmaps('sky', NaN)
    if (faces.join() !== '5,0,1,0') throw new Error('wrong face order')
})

function checkUnboundPass(backend, program, pass, bindGroupCalls) {
    const pipeline = {
        getBindGroupLayout() { throw new Error('a resource-free pipeline has no group 0') }
    }
    const state = { globalUniforms: { time: 0, resolution: [64, 64] } }
    if (backend.createBindGroup(pass, program, state, pipeline) !== null) {
        throw new Error('a resource-free program must return no bind group')
    }

    const commands = []
    const encoder = {
        setPipeline(selected) {
            if (selected !== pipeline) throw new Error('wrong pipeline')
        },
        setBindGroup() { throw new Error('unexpected setBindGroup on a resource-free pass') },
        setViewport() {},
        draw() { commands.push('draw') },
        dispatchWorkgroups() { commands.push('dispatch') },
        end() {}
    }
    backend.commandEncoder = { beginRenderPass: () => encoder, beginComputePass: () => encoder }
    if (program.isCompute) {
        backend.getComputePipeline = () => pipeline
        backend.executeComputePass({ ...pass, workgroups: [1, 1, 1] }, program, state)
    } else {
        backend.resolveRenderPipeline = () => pipeline
        backend.resolveMRTRenderPipeline = () => pipeline
        backend.textures.set('color', { view: {}, width: 1, height: 1 })
        backend.textures.set('extra', { view: {}, width: 1, height: 1 })
        for (const outputs of [{ color: 'color' }, { color: 'color', extra: 'extra' }]) {
            backend.executeRenderPass({ ...pass, outputs }, program, state)
        }
    }
    const expected = program.isCompute ? 'dispatch' : 'draw,draw'
    if (commands.join(',') !== expected || bindGroupCalls.length !== 0) {
        throw new Error(`unexpected pass commands: ${commands} with ${bindGroupCalls.length} groups`)
    }
}

await testAsync('compiled resource-free fragment shader executes without a bind group', async () => {
    const { backend, bindGroupCalls } = createStubBindingBackend()
    let legacyCalls = 0
    backend.createLegacyBindGroup = () => {
        legacyCalls++
        throw new Error('compiled resource-free fragment shader must not enter legacy bind group fallback')
    }
    const source = `
@fragment fn main() -> @location(0) vec4<f32> {
    return vec4<f32>(0.0, 0.0, 1.0, 1.0);
}
`
    const program = await backend.compileRenderProgram('blue', source, {})
    if (!Array.isArray(program.bindings) || program.bindings.length !== 0) {
        throw new Error(`expected empty reflected bindings array, got ${JSON.stringify(program.bindings)}`)
    }
    if (program._sourceHasBindings !== false) {
        throw new Error(`expected _sourceHasBindings=false, got ${program._sourceHasBindings}`)
    }
    const pass = { program: 'blue', inputs: { inputTex: 'tex_in' }, uniforms: { gain: 1 } }
    checkUnboundPass(backend, program, pass, bindGroupCalls)
    if (legacyCalls !== 0) throw new Error(`unexpected legacy fallback calls: ${legacyCalls}`)
})

await testAsync('compiled resource-free compute shader executes without a bind group', async () => {
    const { backend, bindGroupCalls } = createStubBindingBackend()
    backend.createLegacyBindGroup = () => {
        throw new Error('compiled resource-free compute shader must not enter legacy bind group fallback')
    }
    const source = `
@compute @workgroup_size(1)
fn main() {}
`
    const program = await backend.compileComputeProgram('noop_compute', source, {})
    if (!Array.isArray(program.bindings) || program.bindings.length !== 0) {
        throw new Error(`expected empty reflected bindings array, got ${JSON.stringify(program.bindings)}`)
    }
    checkUnboundPass(backend, program, { program: 'noop_compute', entryPoint: 'main' }, bindGroupCalls)
})

await testAsync('compiled shader whose declared bindings are all dead executes without a bind group', async () => {
    const { backend, bindGroupCalls } = createStubBindingBackend()
    backend.createLegacyBindGroup = () => {
        throw new Error('dead-binding shader must not enter legacy bind group fallback')
    }
    const source = `
@group(0) @binding(0) var<uniform> gain: f32;
@fragment fn main() -> @location(0) vec4<f32> {
    return vec4<f32>(0.0, 0.0, 1.0, 1.0);
}
`
    const program = await backend.compileRenderProgram('blue_unused', source, {})
    if (!Array.isArray(program.bindings) || program.bindings.length !== 0 || program._sourceHasBindings !== true) {
        throw new Error(`unexpected dead-binding reflection: bindings=${JSON.stringify(program.bindings)} has=${program._sourceHasBindings}`)
    }
    checkUnboundPass(backend, program, { program: 'blue_unused' }, bindGroupCalls)
})

await testAsync('legacy program without reflected bindings metadata preserves legacy bind group fallback', async () => {
    for (const legacyProgram of [
        { pipeline: { getBindGroupLayout: (group) => ({ pipeline: 'legacy-undefined', group }) } },
        { pipeline: { getBindGroupLayout: (group) => ({ pipeline: 'legacy-null', group }) }, bindings: null }
    ]) {
        const { backend } = createStubBindingBackend()
        const selectedPipeline = { getBindGroupLayout: (group) => ({ pipeline: 'selected', group }) }
        const pass = { program: 'legacy', inputs: { inputTex: 'tex_in' } }
        const group = backend.createBindGroup(pass, legacyProgram, { globalUniforms: { time: 0 } }, selectedPipeline)
        if (group.layout.pipeline !== 'selected') throw new Error('legacy bindings must use the selected pipeline')
        const fallback = backend.createBindGroup(pass, legacyProgram, { globalUniforms: { time: 0 } })
        if (!fallback.layout.pipeline.startsWith('legacy-')) {
            throw new Error(`expected legacy pipeline layout, got ${JSON.stringify(fallback.layout)}`)
        }
        if (group.entries.length !== 3) {
            throw new Error(`expected legacy texture + sampler + uniform entries, got ${JSON.stringify(group.entries)}`)
        }
        if (group.entries[0].binding !== 0 || group.entries[0].resource.label !== 'input-view') {
            throw new Error(`unexpected legacy texture entry: ${JSON.stringify(group.entries[0])}`)
        }
        if (group.entries[1].binding !== 1 || group.entries[1].resource.label !== 'nearest-sampler') {
            throw new Error(`unexpected legacy sampler entry: ${JSON.stringify(group.entries[1])}`)
        }
        if (group.entries[2].binding !== 2 || group.entries[2].resource.buffer.label !== 'legacy-uniform-buffer') {
            throw new Error(`unexpected legacy uniform entry: ${JSON.stringify(group.entries[2])}`)
        }
    }
})

test('WGSL line comments end before bindings and entry points on CR, LF and CRLF lines', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    for (const newline of ['\r', '\n', '\r\n']) {
        const source = [
            '// @compute @workgroup_size(1) fn ignored() {}',
            '@group(0) @binding(2) var<uniform> size: f32;',
            '/* outer /* nested */',
            'end */',
            '@fragment fn shade() -> @location(0) vec4f { return vec4f(size); }',
            '// @binding(9) var fake: sampler;'
        ].join(newline)
        const entries = backend.detectEntryPoints(source)
        if (entries.fragment !== 'shade' || entries.compute !== null) {
            throw new Error(`unexpected entry points for ${JSON.stringify(newline)}: ${JSON.stringify(entries)}`)
        }
        const bindings = backend.parseShaderBindings(source)
        if (!backend.hasShaderBindings(source) || bindings.length !== 1 || bindings[0].binding !== 2) {
            throw new Error(`unexpected bindings for ${JSON.stringify(newline)}: ${JSON.stringify(bindings)}`)
        }
        const stripped = backend.stripWGSLComments(source)
        if (stripped.length !== source.length || stripped.split(newline).length !== 6) {
            throw new Error(`comment stripping changed offsets or lines for ${JSON.stringify(newline)}`)
        }
    }
})

await testAsync('entry-point scanners strip WGSL comments and match @compute attributes containing lowercase f', async () => {
    const backend = new WebGPUBackend({ addEventListener() {} }, {}, {})

    // Line, block, and nested block comments before real entry points must be ignored.
    const commentedRender = `
// @vertex fn old_vs() -> @builtin(position) vec4f { return vec4f(0.0); }
/* outer /* @fragment fn nested_fs() {} */ @fragment fn old_fs() {} */
@vertex
fn real_vs() -> @builtin(position) vec4f { return vec4f(0.0); }
@fragment
fn real_fs() -> @location(0) vec4f { return vec4f(1.0); }
`
    const renderEntries = backend.detectEntryPoints(commentedRender)
    if (renderEntries.vertex !== 'real_vs' || renderEntries.fragment !== 'real_fs' || renderEntries.compute !== null) {
        throw new Error(`unexpected render entry points: ${JSON.stringify(renderEntries)}`)
    }

    // @compute with lowercase 'f' in @workgroup_size(...) identifier + commented compute entry point.
    const computeSrc = `
const buf_x: u32 = 8u;
@group(0) @binding(0) var outTex: texture_storage_2d<rgba8unorm, write>;
// @compute @workgroup_size(1) fn commented_main() {}
@compute @workgroup_size(buf_x, 8)
fn sim_main() {
    textureStore(outTex, vec2i(0, 0), vec4f(1.0));
}
`
    const computeEntries = backend.detectEntryPoints(computeSrc)
    if (computeEntries.compute !== 'sim_main') {
        throw new Error(`expected compute entry sim_main, got ${JSON.stringify(computeEntries)}`)
    }

    const bindings = backend.parseShaderBindings(computeSrc)
    const entryBindings = backend.parseEntryPointBindings(computeSrc, bindings)
    if (!entryBindings.has('sim_main') || !entryBindings.get('sim_main').has(0) || entryBindings.has('commented_main')) {
        throw new Error(`unexpected entry point bindings: ${JSON.stringify([...entryBindings.entries()].map(([k, v]) => [k, [...v]]))}`)
    }

    // compileComputeProgram() must detect sim_main and skip commented_main.
    const createdEntryPoints = []
    backend.device = {
        createShaderModule: () => ({
            getCompilationInfo: async () => ({ messages: [] })
        }),
        createComputePipelineAsync: async ({ compute }) => {
            createdEntryPoints.push(compute.entryPoint)
            return { entryPoint: compute.entryPoint }
        }
    }
    const compiled = await backend.compileComputeProgram('sim', computeSrc, {})
    if (compiled.entryPoint !== 'sim_main' ||
        compiled.entryPoints.length !== 1 ||
        compiled.entryPoints[0] !== 'sim_main' ||
        !compiled.pipelines.has('sim_main') ||
        compiled.pipelines.has('commented_main')) {
        throw new Error(`unexpected compiled compute program entry points: default=${compiled.entryPoint}, all=${JSON.stringify(compiled.entryPoints)}, created=${JSON.stringify(createdEntryPoints)}`)
    }
})

await testAsync('entry-point scanners handle nested parentheses inside WGSL attribute argument lists', async () => {
    const backend = new WebGPUBackend({ addEventListener() {} }, {}, {})
    backend.device = {
        createShaderModule: () => ({
            getCompilationInfo: async () => ({ messages: [] })
        }),
        createComputePipelineAsync: async ({ compute }) => ({ entryPoint: compute.entryPoint })
    }

    const workgroupCases = [
        '@compute @workgroup_size((8), 8)',
        '@compute @workgroup_size(u32(8), 8)',
        '@compute @workgroup_size(max(1, 8), 8)',
        '@compute @workgroup_size(max(u32(1), (8)), 8)'
    ]

    for (const attrs of workgroupCases) {
        const src = `
@group(0) @binding(0) var outTex: texture_storage_2d<rgba8unorm, write>;
${attrs}
fn sim_main(@builtin(global_invocation_id) id: vec3<u32>) {
    textureStore(outTex, vec2<i32>(id.xy), vec4<f32>(1.0));
}
`
        const detected = backend.detectEntryPoints(src)
        if (detected.compute !== 'sim_main') {
            throw new Error(`detectEntryPoints failed for "${attrs}": got ${JSON.stringify(detected)}`)
        }
        const bindings = backend.parseShaderBindings(src)
        const entryBindings = backend.parseEntryPointBindings(src, bindings)
        if (!entryBindings.has('sim_main') || !entryBindings.get('sim_main').has(0)) {
            throw new Error(`parseEntryPointBindings failed for "${attrs}": got ${JSON.stringify([...entryBindings.entries()].map(([k, v]) => [k, [...v]]))}`)
        }
        const compiled = await backend.compileComputeProgram('sim_nested', src, {})
        if (compiled.entryPoint !== 'sim_main' ||
            compiled.entryPoints.length !== 1 ||
            compiled.entryPoints[0] !== 'sim_main') {
            throw new Error(`compileComputeProgram failed for "${attrs}": got ${JSON.stringify(compiled.entryPoints)}`)
        }
    }
})

test('WebGPUBackend.resolveWorkgroups infers dimensions from pass.storageTextures and state.writeSurfaces', () => {
    const testDef = {
        name: 'ComputeStorageWorkgroups',
        func: 'computeStorageWorkgroups',
        namespace: 'synth',
        textures: { buf: { width: 256, height: 256, format: 'rgba8' } },
        passes: [{
            name: 'fill',
            type: 'compute',
            program: 'fill',
            storageTextures: { outTex: 'buf' }
        }],
        shaders: { fill: { wgsl: '@compute @workgroup_size(8, 8) fn main() {}' } }
    }
    registerEffect('synth.computeStorageWorkgroups', testDef)
    try {
        const expanded = expand({
            plans: [{ chain: [{ op: 'synth.computeStorageWorkgroups', temp: 0, args: {}, from: null }], write: null }],
            render: 'o0'
        })
        const pass = expanded.passes[0]
        if (pass.outputs !== undefined || pass.storageTextures?.outTex !== 'node_0_buf') {
            throw new Error(`unexpected expanded compute pass: ${JSON.stringify({ outputs: pass.outputs, storageTextures: pass.storageTextures })}`)
        }

        const backend = new WebGPUBackend({ addEventListener() {} }, {}, {})
        backend.textures.set('node_0_buf', { width: 256, height: 256 })

        const withSmallScreen = backend.resolveWorkgroups(pass, { screenWidth: 64, screenHeight: 64 })
        if (JSON.stringify(withSmallScreen) !== '[32,32,1]') {
            throw new Error(`expected [32,32,1] with 64x64 screen, got ${JSON.stringify(withSmallScreen)}`)
        }

        const withoutScreen = backend.resolveWorkgroups(pass, {})
        if (JSON.stringify(withoutScreen) !== '[32,32,1]') {
            throw new Error(`expected [32,32,1] without screen dimensions, got ${JSON.stringify(withoutScreen)}`)
        }

        // Ping-pong global surface resolved through state.writeSurfaces (both global_o0 and direct o0).
        backend.textures.set('global_o0_write', { width: 128, height: 192 })
        const globalPass = { id: 'pingpong_global', storageTextures: { outTex: 'global_o0' } }
        const globalWg = backend.resolveWorkgroups(globalPass, {
            screenWidth: 64,
            screenHeight: 64,
            writeSurfaces: { o0: 'global_o0_write' }
        })
        if (JSON.stringify(globalWg) !== '[16,24,1]') {
            throw new Error(`expected [16,24,1] for global_o0 ping-pong storage target, got ${JSON.stringify(globalWg)}`)
        }

        const directPass = { id: 'pingpong_direct', storageTextures: { outTex: 'o0' } }
        const directWg = backend.resolveWorkgroups(directPass, {
            writeSurfaces: { o0: 'global_o0_write' }
        })
        if (JSON.stringify(directWg) !== '[16,24,1]') {
            throw new Error(`expected [16,24,1] for o0 ping-pong storage target, got ${JSON.stringify(directWg)}`)
        }

        // 3D storage texture propagates depth into Z workgroup count.
        backend.textures.set('node_0_vol', { width: 64, height: 48, depth: 12, is3D: true })
        const volWg = backend.resolveWorkgroups({ id: 'vol_pass', storageTextures: { outVol: 'node_0_vol' } }, {})
        if (JSON.stringify(volWg) !== '[8,6,12]') {
            throw new Error(`expected [8,6,12] for 3D storage target, got ${JSON.stringify(volWg)}`)
        }

        backend.textures.set('render_write', { width: 17, height: 9 })
        const state = { graph: { renderSurface: 'o1' }, writeSurfaces: { o1: 'render_write' } }
        for (const [overrides, expected] of [
            [{ storageTextures: { outTex: 'outputTex' } }, [3, 2, 1]],
            [{ outputs: { other: 'node_0_vol', color: 'render_write' } }, [3, 2, 1]],
            [{ outputs: { color: 'missing' } }, [32, 32, 1]],
            [{ size: { width: 5, height: 7 } }, [5, 7, 1]],
            [{ workgroups: [7, 3, 4] }, [7, 3, 4]]
        ]) {
            const actual = backend.resolveWorkgroups({ ...pass, ...overrides }, state)
            if (JSON.stringify(actual) !== JSON.stringify(expected)) {
                throw new Error(`dispatch for ${JSON.stringify(overrides)}: expected ${expected}, got ${actual}`)
            }
        }

        // Missing target falls back to screen dimensions and throws when neither is available.
        const fallbackWg = backend.resolveWorkgroups({ id: 'missing_target', storageTextures: { outTex: 'missing' } }, { screenWidth: 80, screenHeight: 40 })
        if (JSON.stringify(fallbackWg) !== '[10,5,1]') {
            throw new Error(`expected [10,5,1] screen fallback, got ${JSON.stringify(fallbackWg)}`)
        }

        let threw = null
        try {
            backend.resolveWorkgroups({ id: 'unresolved', storageTextures: { outTex: 'missing' } }, {})
        } catch (err) {
            threw = err
        }
        if (!threw || threw.code !== 'ERR_COMPUTE_DISPATCH_UNRESOLVED') {
            throw new Error(`expected ERR_COMPUTE_DISPATCH_UNRESOLVED, got ${JSON.stringify(threw)}`)
        }
    } finally {
        unregisterEffect('synth.computeStorageWorkgroups')
    }
})

test('WebGPUBackend _layoutStructBody rejects prototype type names and packBindingStruct reads only own uniforms', () => {
    const backend = Object.create(WebGPUBackend.prototype)

    for (const member of [
        'x: toString,',
        'x: constructor,',
        'x: valueOf,',
        'x: __proto__,',
        'x: array<toString, 4>,',
        'x: array<constructor, 4>,'
    ]) {
        const wgsl = `struct U { ${member} }`
        const layout = backend._layoutStructBody(member, wgsl, '')
        if (layout !== null) {
            throw new Error(`expected null layout for prototype type "${member}", got ${JSON.stringify(layout)}`)
        }
    }

    const protoFieldWgsl = 'struct U { toString: f32, constructor: f32, valueOf: i32, }'
    const layout = backend._layoutStructBody('toString: f32, constructor: f32, valueOf: i32,', protoFieldWgsl, '')
    if (!layout) {
        throw new Error('expected valid layout for prototype-named scalar fields')
    }

    for (const missingUniforms of [{}, null, undefined]) {
        const bytes = backend.packBindingStruct(layout, missingUniforms)
        const dv = new DataView(bytes.buffer)
        if (dv.getFloat32(0, true) !== 0 || dv.getFloat32(4, true) !== 0 || dv.getInt32(8, true) !== 0) {
            throw new Error(
                `expected zero-filled buffer for missing prototype-named uniforms, got [${dv.getFloat32(0, true)}, ${dv.getFloat32(4, true)}, ${dv.getInt32(8, true)}]`
            )
        }
    }

    const ownBytes = backend.packBindingStruct(layout, { toString: 2.5, constructor: -1.5, valueOf: 7 })
    const ownDv = new DataView(ownBytes.buffer)
    if (ownDv.getFloat32(0, true) !== 2.5 || ownDv.getFloat32(4, true) !== -1.5 || ownDv.getInt32(8, true) !== 7) {
        throw new Error(
            `expected own prototype-named uniforms to pack accurately, got [${ownDv.getFloat32(0, true)}, ${ownDv.getFloat32(4, true)}, ${ownDv.getInt32(8, true)}]`
        )
    }
})

test('packed layouts skip commented fields and preserve vector aliases and component annotations', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    for (const width of [2, 3, 4]) {
        for (const suffix of ['f', 'i', 'u', '<f32>', '<i32>', '<u32>']) {
            const type = `vec${width}${suffix}`
            const source = `/* struct OldParams { dead: f32, } */
struct Params {
    // old: f32,
    /* obsolete: vec4f, /* nested */ bogus: f32, */
    pair: ${type}, // (width, height, _, _)
    extra: f32,
}
@group(0) @binding(1) var<uniform> params: Params;
fn f() { let value = params.pair.y; }`
            const layout = backend.parsePackedUniformLayout(source)
            if (layout?.length !== 3 || layout[0].name !== 'width' || layout[0].slot !== 0 ||
                layout[1].name !== 'height' || layout[1].components !== 'y' ||
                layout[2].name !== 'extra' || layout[2].slot !== (width === 4 ? 1 : 0) ||
                layout[2].components !== (width === 2 ? 'z' : width === 3 ? 'w' : 'x')) {
                throw new Error(`${type} named layout: ${JSON.stringify(layout)}`)
            }

            const accesses = backend.parsePackedUniformLayout(`// struct OldParams { ignore: vec4f, }
struct Params { pair: ${type}, /* ghost: vec4f, */ tail: vec4f, } fn f() { let first = params.pair.y;
    // let stale = params.tail.z;
    let second = params.tail.x;
}`)
            if (accesses?.length !== 2 || accesses[0].name !== 'first' || accesses[0].slot !== 0 ||
                accesses[1].name !== 'second' || accesses[1].slot !== 1) {
                throw new Error(`${type} access layout: ${JSON.stringify(accesses)}`)
            }
        }
    }
})

test('packed byte layout follows the bound uniform after a helper struct', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    const packed = backend.parsePackedUniformLayout(`
struct HelperParams { placeholder: f32, }
struct Uniforms { /* // (old, pad) */ x: f32, y: f32, }
@group(0) @binding(0) var<uniform> u: Uniforms;
fn f() { let value = u.y; }
`)
    if (packed?.type !== 'byte' || packed.layout.length !== 2 || packed.layout[1].offset !== 4 ||
        packed.layout.structSize !== 8) {
        throw new Error(`wrong bound layout: ${JSON.stringify(packed)}`)
    }
})

test('binding and group attributes work in either order', () => {
    const bindings = parseBindings(`
@binding(7) /* slot */ @group(2) var samp: sampler;
@group(2) @binding(3) var<uniform> params: Params;
@binding(1) @binding(2) var<storage> incomplete: Data;
fn f() { let value = textureSample(tex, samp, params.coords); }
`)
    if (bindings.length !== 2 || bindings[0].binding !== 3 || bindings[1].group !== 2 ||
        bindings[1].binding !== 7 || bindings[1].name !== 'samp' || bindings[1].type !== 'sampler') {
        throw new Error(`wrong attribute order: ${JSON.stringify(bindings)}`)
    }
})

test('parseWgslStructByteLayout ignores line, block, and nested comments inside uniform structs', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    const cases = [
        {
            name: 'line comment with field syntax',
            source: `
struct Uniforms {
    // legacy: f32 (removed)
    scale: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return vec4f(u.scale); }
`
        },
        {
            name: 'block and nested block comments with field syntax',
            source: `
struct Uniforms {
    /* oldOffset: vec2f /* nested: vec4f } */ trailing: i32 */
    scale: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return vec4f(u.scale); }
`
        },
        {
            name: 'comment mentioning array<...>',
            source: `
struct Uniforms {
    // previously array<vec4f, 4>
    /* also array<f32, 8> */
    scale: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return vec4f(u.scale); }
`
        },
        {
            name: 'commented-out struct before real struct',
            source: `
// struct OldUniforms { stale: vec4f }
struct Uniforms {
    scale: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return vec4f(u.scale); }
`
        }
    ]

    for (const { name, source } of cases) {
        const layout = backend.parseWgslStructByteLayout(source)
        if (!layout) {
            throw new Error(`${name}: expected layout, got null`)
        }
        if (layout.length !== 1 || layout[0].name !== 'scale' || layout[0].offset !== 0 || layout[0].size !== 4 || layout.structSize !== 4) {
            throw new Error(`${name}: unexpected layout ${JSON.stringify(layout)} (structSize=${layout.structSize})`)
        }
    }

    // Component-annotation comments still hand off to parseNamedStructLayout.
    const annotated = `
struct Uniforms {
    data: vec4f, // (width, height, time, seed)
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return u.data; }
`
    if (backend.parseWgslStructByteLayout(annotated) !== null) {
        throw new Error('annotated component struct should still return null')
    }
})

test('entry-point scanners match @compute attributes with lowercase f and nested parens', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    const source = `
const buf_x: u32 = 8u;
@group(0) @binding(0) var outTex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(1) var nestedTex: texture_storage_2d<rgba8unorm, write>;
@compute @workgroup_size(buf_x, 8)
fn sim_main(@builtin(global_invocation_id) id: vec3<u32>) {
    textureStore(outTex, vec2i(id.xy), vec4f(1.0));
}
@compute @workgroup_size((buf_x), (4 + 4))
fn nested_main(@builtin(global_invocation_id) id: vec3<u32>) {
    textureStore(nestedTex, vec2i(id.xy), vec4f(0.5));
}
`
    const detected = backend.detectEntryPoints(source)
    if (detected.compute !== 'sim_main') {
        throw new Error(`expected compute entry point 'sim_main', got ${JSON.stringify(detected)}`)
    }
    const bindings = backend.parseShaderBindings(source)
    const epBindings = backend.parseEntryPointBindings(source, bindings)
    if (JSON.stringify([...(epBindings.get('sim_main') || [])]) !== '[0]') {
        throw new Error(`expected sim_main bindings [0], got ${JSON.stringify([...(epBindings.get('sim_main') || [])])}`)
    }
    if (JSON.stringify([...(epBindings.get('nested_main') || [])]) !== '[1]') {
        throw new Error(`expected nested_main bindings [1], got ${JSON.stringify([...(epBindings.get('nested_main') || [])])}`)
    }
})

try {
    console.log('Running test: compileComputeProgram strips comments and detects compute entry points with f and nested parens')
    const backend = Object.create(WebGPUBackend.prototype)
    const created = []
    backend.programs = new Map()
    backend.device = {
        createShaderModule: () => ({
            async getCompilationInfo() { return { messages: [] } }
        }),
        createComputePipelineAsync: async ({ compute }) => {
            created.push(compute.entryPoint)
            return { entryPoint: compute.entryPoint }
        }
    }
    const source = `
const buf_x: u32 = 8u;
@group(0) @binding(0) var outTex: texture_storage_2d<rgba8unorm, write>;
// @compute @workgroup_size(8) fn commented_main() {}
/* @compute @workgroup_size(8) fn block_commented() {} */
@compute @workgroup_size(buf_x, 8)
fn sim_main() {
    textureStore(outTex, vec2i(0, 0), vec4f(1.0));
}
@compute @workgroup_size((buf_x), (4 + 4))
fn nested_main() {
    textureStore(outTex, vec2i(1, 0), vec4f(1.0));
}
`
    const program = await backend.compileComputeProgram('test_compute', source, {})
    if (JSON.stringify(program.entryPoints) !== JSON.stringify(['sim_main', 'nested_main'])) {
        throw new Error(`expected entryPoints ['sim_main', 'nested_main'], got ${JSON.stringify(program.entryPoints)}`)
    }
    if (program.entryPoint !== 'sim_main' || JSON.stringify(created) !== JSON.stringify(['sim_main'])) {
        throw new Error(`expected default entryPoint 'sim_main', got ${program.entryPoint} (created=${JSON.stringify(created)})`)
    }
    console.log('PASS: compileComputeProgram strips comments and detects compute entry points with f and nested parens')
} catch (error) {
    console.error('FAIL: compileComputeProgram strips comments and detects compute entry points with f and nested parens')
    console.error(error)
    process.exit(1)
}

test('createBindGroup positional texN fallback requires canonical non-negative integer index', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    backend.device = { createBindGroup: (desc) => desc, createBindGroupLayout: (d) => d }
    backend.dummyTextureView = 'DUMMY'
    backend.defaultSampler = 'SAMP'
    backend.textures = new Map([['in0', { view: 'VIEW_IN0' }], ['in1', { view: 'VIEW_IN1' }]])
    backend.samplers = new Map()
    backend.getOrCreateSampler = () => 'SAMP'
    backend.createUniformBuffer = () => null
    backend.createSingleUniformBuffer = () => null
    backend.uniformBuffers = new Map()
    backend.frameBuffers = new Set()
    backend.frameTextureViews = new Map()
    backend.getTextureView = (id) => backend.textures.get(id)?.view ?? null

    const resolve = (name) => {
        const bg = backend.createBindGroup(
            { name: 'p', inputs: { inputTex: 'in0', maskTex: 'in1' } },
            { bindings: [{ group: 0, binding: 0, name, type: 'texture', typeDecl: 'texture_2d<f32>' }] },
            {},
            { getBindGroupLayout: () => ({}) }
        )
        return bg.entries[0].resource
    }

    const cases = [
        ['tex0', 'VIEW_IN0'],
        ['tex1', 'VIEW_IN1'],
        ['tex2', 'DUMMY'],
        ['tex0_mask', 'DUMMY'],
        ['tex0Foo', 'DUMMY'],
        ['tex01', 'DUMMY'],
        ['tex-0', 'DUMMY'],
        ['tex', 'DUMMY']
    ]
    for (const [name, expected] of cases) {
        const actual = resolve(name)
        if (actual !== expected) {
            throw new Error(`binding ${name}: expected ${expected}, got ${actual}`)
        }
    }
})

test('parseShaderBindings skips unsafe group and binding indices while preserving leading-zero safe indices', () => {
    const source = `
@group(9007199254740993) @binding(0) var badGroup: texture_2d<f32>;
@group(0) @binding(99999999999999999999) var badBinding: texture_2d<f32>;
@group(00) @binding(01) var okLeadingZero: texture_2d<f32>;
@group(0) @binding(2) var okNormal: texture_2d<f32>;
fn main() {
    _ = badGroup;
    _ = badBinding;
    _ = okLeadingZero;
    _ = okNormal;
}
`
    const parsed = parseBindings(source).map((b) => [b.name, b.group, b.binding])
    const expected = [
        ['okLeadingZero', 0, 1],
        ['okNormal', 0, 2]
    ]
    if (JSON.stringify(parsed) !== JSON.stringify(expected)) {
        throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(parsed)}`)
    }
})

test('createBindGroup per-binding uniform merge preserves own __proto__ without prototype mutation (GAP-735)', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    let captured = null
    backend.device = {
        createBindGroup: (desc) => desc,
        createBuffer: () => ({ destroy() {} })
    }
    backend.queue = { writeBuffer() {} }
    backend.activeUniformBuffers = []
    backend.getBufferFromPool = () => ({ destroy() {} })
    backend.getBindingStructLayout = () => ({ structSize: 16, entries: [{ name: 'x', kind: 'f32', offset: 0 }] })
    backend.packBindingStruct = (_layout, merged) => {
        captured = merged
        return new Uint8Array(16)
    }

    const globalProto = { leaked: true }
    const globalUniforms = Object.defineProperty({ x: 1 }, '__proto__', { value: globalProto, writable: true, enumerable: true, configurable: true })
    const passProto = { leakedPass: true }
    const passUniforms = Object.defineProperty({}, '__proto__', { value: passProto, writable: true, enumerable: true, configurable: true })

    backend.createBindGroup(
        { name: 'p', uniforms: passUniforms },
        { perBindingUniforms: true, bindings: [{ group: 0, binding: 0, name: 'u', type: 'uniform', typeDecl: 'SceneUniforms' }] },
        { globalUniforms },
        { getBindGroupLayout: () => ({}) }
    )
    if (!captured || Object.getPrototypeOf(captured) !== null) {
        throw new Error('expected null-prototype merged uniform object')
    }
    if (!Object.hasOwn(captured, '__proto__') || captured.__proto__ !== passProto) {
        throw new Error('expected own __proto__ data property to be preserved on merged uniform object')
    }
    if (captured.leaked || captured.leakedPass) {
        throw new Error('expected no prototype leakage onto merged uniform object')
    }
})
