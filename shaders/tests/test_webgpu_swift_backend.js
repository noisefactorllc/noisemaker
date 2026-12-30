import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

function backendWithUniformCapture() {
    const backend = Object.create(WebGPUBackend.prototype)
    backend._singleUniformFloat32 = new Float32Array(4)
    backend._singleUniformInt32 = new Int32Array(4)
    backend._singleUniformMat3Float32 = new Float32Array(12)
    const uploads = []
    backend.getBufferFromPool = () => ({ id: 'pooled-buffer' })
    backend.queue = { writeBuffer: (...args) => uploads.push(args) }
    return { backend, uploads }
}

{
    const { backend, uploads } = backendWithUniformCapture()
    const waveform = new Float32Array(128)
    waveform[0] = 0.125
    waveform[127] = 0.875
    backend.createSingleUniformBuffer(waveform, 'array<vec4<f32>, 32>')
    assert.equal(uploads.length, 1)
    assert.equal(uploads[0][2], waveform.buffer, 'typed audio should upload without repacking')
    assert.equal(uploads[0][4], 512)
}

{
    const { backend, uploads } = backendWithUniformCapture()
    const waveform = runInNewContext('new Float32Array(10).subarray(1, 9)')
    for (const type of ['array<vec4<f32>, 2>', 'array<f32, 8>']) {
        backend.createSingleUniformBuffer(waveform, type)
        const [, , buffer, offset, size] = uploads.at(-1)
        assert.equal(buffer, waveform.buffer, 'foreign audio views must upload without repacking')
        assert.equal(offset, waveform.byteOffset)
        assert.equal(size, waveform.byteLength)
    }
}

{
    const { backend, uploads } = backendWithUniformCapture()
    const storage = new ArrayBuffer(32, { maxByteLength: 64 })
    const waveform = new Float32Array(storage, 0, 8)
    storage.resize(4)
    assert.equal(backend.createSingleUniformBuffer(waveform, 'array<vec4<f32>, 2>'), null)
    assert.equal(uploads.length, 0)
    storage.resize(32)
    backend.createSingleUniformBuffer(waveform, 'array<vec4<f32>, 2>')
    assert.equal(uploads[0][2], storage)
    backend.createSingleUniformBuffer(new Float32Array(0), 'array<vec4<f32>, 2>')
    assert.deepEqual(new Float32Array(uploads[1][2]), new Float32Array(8))
}

{
    const { backend, uploads } = backendWithUniformCapture()
    backend.textures = new Map()
    backend.samplers = new Map()
    backend.activeUniformBuffers = []
    backend.device = { createBindGroup: ({ entries }) => ({ entries }) }
    const waveform = Float32Array.from({ length: 128 }, (_, index) => index / 127)
    const program = {
        pipeline: { getBindGroupLayout: () => ({}) },
        bindings: [{ group: 0, binding: 0, name: 'audioWaveform',
            type: 'uniform', typeDecl: 'array<vec4<f32>, 32>' }]
    }
    const group = backend.createBindGroup({ uniforms: { audioWaveform: waveform } },
        program, { globalUniforms: {} })
    assert.equal(group.entries.length, 1)
    assert.equal(uploads.length, 1)
    assert.equal(uploads[0][2], waveform.buffer,
        'typed host audio must survive bind-group value validation')
    assert.equal(uploads[0][4], 512)
}

function samplerFor(filter, explicit, reordered = false) {
    const backend = Object.create(WebGPUBackend.prototype)
    const sampledView = { label: 'volume-view' }
    backend.textures = new Map([
        ['volume', { view: sampledView, is3D: true, filter }],
        ['surface', { view: { label: 'surface-view' } }]
    ])
    backend.samplers = new Map([
        ['nearest', { label: 'nearest' }],
        ['default', { label: 'linear' }]
    ])
    backend.parseGlobalName = () => null
    backend.device = { createBindGroup: ({ entries }) => ({ entries }) }
    const bindings = [
        { group: 0, binding: reordered ? 1 : 0, name: 'volTex', type: 'texture' },
        { group: 0, binding: reordered ? 0 : 1, name: 'volSampler', type: 'sampler' },
        { group: 0, binding: reordered ? 3 : 2, name: 'surfaceTex', type: 'texture' },
        { group: 0, binding: reordered ? 2 : 3, name: 'surfaceSampler', type: 'sampler' }
    ].sort((a, b) => a.binding - b.binding)
    const program = {
        pipeline: { getBindGroupLayout: () => ({}) },
        bindings,
        samplerTextureNames: backend.parseSamplerTextureUses(`
            // textureSample(surfaceTex, volSampler, uv) is dead commentary.
            fn main() -> vec4f {
                return textureSample(surfaceTex, surfaceSampler, vec2f(0.5)) +
                    textureSampleLevel(volTex, volSampler, vec3f(0.5), 0.0);
            }
        `)
    }
    const pass = {
        inputs: { volTex: 'volume', surfaceTex: 'surface' },
        samplerTypes: explicit ? { volSampler: explicit } : undefined
    }
    return backend.createBindGroup(pass, program, { globalUniforms: {} }).entries
}

for (const [filter, expected] of [['linear', 'linear'], ['nearest', 'nearest']]) {
    const entries = samplerFor(filter)
    assert.equal(entries.find(entry => entry.binding === 1).resource.label, expected)
    assert.equal(entries.find(entry => entry.binding === 3).resource.label, 'nearest',
        'the volume filter must not change a separate 2D sampler')
}
assert.equal(samplerFor('linear', 'nearest').find(entry => entry.binding === 1).resource.label,
    'nearest', 'explicit samplerTypes must take precedence')
for (const [filter, expected] of [['linear', 'linear'], ['nearest', 'nearest']]) {
    const reordered = samplerFor(filter, undefined, true)
    assert.equal(reordered.find(entry => entry.binding === 0).resource.label, expected,
        'the sampler may be declared before its volume texture')
    assert.equal(reordered.find(entry => entry.binding === 2).resource.label, 'nearest',
        'the unrelated 2D sampler must retain nearest filtering')
}

console.log('PASS: typed audio uniform and declared 3D sampler bindings')

{
    const backend = Object.create(WebGPUBackend.prototype)
    const created = []
    backend.storageBuffers = new Map()
    backend.retiredStorageBuffers = []
    backend.device = { createBuffer: ({ size }) => {
        const buffer = { size, destroyed: false, destroy() { this.destroyed = true } }
        created.push(buffer)
        return buffer
    } }
    const previousUsage = globalThis.GPUBufferUsage
    globalThis.GPUBufferUsage = { STORAGE: 1, COPY_SRC: 2, COPY_DST: 4 }
    try {
        const binding = { name: 'output_buffer' }
        const small = backend.createStorageBuffer(binding, {}, { screenWidth: 64, screenHeight: 64 })
        assert.equal(small.size, 64 * 64 * 16)
        const large = backend.createStorageBuffer(binding, {}, { screenWidth: 160, screenHeight: 128 })
        assert.ok(large.size >= 160 * 128 * 16,
            'a later larger compute output must have enough storage for every pixel')
        assert.notEqual(large, small)
        assert.equal(small.destroyed, false,
            'an earlier dispatch may still use the old buffer until submission completes')
        assert.deepEqual(backend.retiredStorageBuffers, [small])
        assert.equal(backend.createStorageBuffer(binding, {}, { screenWidth: 64, screenHeight: 64 }), large,
            'a later smaller output may reuse the larger allocation')
        assert.equal(created.length, 2)
        let submittedDone
        backend.commandEncoder = { finish: () => ({}) }
        backend.queue = { submit() {}, onSubmittedWorkDone: () => new Promise(resolve => { submittedDone = resolve }) }
        backend.endFrame()
        assert.equal(small.destroyed, false, 'retired storage must survive until GPU work finishes')
        submittedDone()
        await Promise.resolve()
        assert.equal(small.destroyed, true)
        assert.deepEqual(backend.retiredStorageBuffers, [])
    } finally {
        globalThis.GPUBufferUsage = previousUsage
    }
}

{
    const backend = Object.create(WebGPUBackend.prototype)
    const destroyed = []
    const track = (label) => {
        const resource = {
            label,
            destroyed: false,
            destroy() {
                this.destroyed = true
                destroyed.push(this)
            }
        }
        return resource
    }
    backend.defaultVertexModule = track('default-vertex')
    const program = {
        pipeline: track('eager-pipeline'),
        pipelines: new Map([['main', track('pipelines-main')]]),
        pipelineCache: new Map([['mrt', track('cache-mrt')]]),
        module: track('module'),
        fragmentModule: track('fragment-module'),
        vertexModule: backend.defaultVertexModule
    }

    backend.releaseProgram(program)
    for (const label of ['eager-pipeline', 'pipelines-main', 'cache-mrt', 'module', 'fragment-module']) {
        assert.equal(destroyed.filter(resource => resource.label === label).length, 1,
            `releaseProgram must destroy ${label} exactly once`)
    }
    assert.equal(program.pipeline, null, 'the eager pipeline reference must clear')
    assert.equal(program.pipelineCache.size, 0, 'the pipeline cache must clear')
    assert.equal(program.pipelines.size, 0, 'the pipelines map must clear')
    assert.equal(backend.defaultVertexModule.destroyed, false,
        'the shared default vertex module must outlive the program')

    backend.releaseProgram(program)
    for (const label of ['eager-pipeline', 'pipelines-main', 'cache-mrt']) {
        assert.equal(destroyed.filter(resource => resource.label === label).length, 1,
            `a second release must not destroy the ${label} again`)
    }
    backend.releaseProgram(null)
    assert.equal(destroyed.length, 7,
        'the second release only re-destroys the idempotent GPU modules')
}
console.log('PASS: releaseProgram tears down pipelines and modules once and is safe to repeat')

{
    // swapGraph rollback on the real WebGPUBackend resource model: a
    // repeatable late init-hook failure must not abort the cleanup, and the
    // accepted records must come back as the same handles with their
    // contents. Only the GPU-device calls are stubbed; texture lifecycle and
    // releaseProgram run the real backend code.
    const { Pipeline } = await import('../src/runtime/pipeline.js')
    const { swapGraph } = await import('../src/runtime/compiler.js')

    const backend = Object.create(WebGPUBackend.prototype)
    backend.textures = new Map()
    backend.programs = new Map()
    const destroyed = []
    let texSeq = 0
    backend.createTexture = (id, spec) => {
        const label = `tex_${id}#${++texSeq}`
        const record = {
            id,
            handle: { label, destroy: () => destroyed.push(label) },
            width: spec.width,
            height: spec.height,
            format: spec.format,
            contents: []
        }
        backend.textures.set(id, record)
        return record
    }
    backend.copyTexture = (srcId, dstId) => {
        const src = backend.textures.get(srcId)
        const dst = backend.textures.get(dstId)
        if (src && dst) dst.contents = src.contents.slice()
    }
    backend.device = {}
    backend.buildProgram = async (id, spec) => {
        const record = {
            id,
            type: spec.type || 'render',
            pipeline: null,
            pipelines: new Map(),
            pipelineCache: new Map(),
            module: null,
            fragmentModule: null
        }
        return record
    }
    const texSpec = { width: 8, height: 8, format: 'rgba16f' }
    const programSpec = { type: 'render' }
    const graphA = {
        passes: [
            { id: 'a0', program: 'prog_a', inputs: { src: 'global_gA' }, outputs: { color: 'texA' } },
            { id: 'a1', program: 'prog_b', inputs: { src: 'texA' }, outputs: { color: 'o0' } }
        ],
        programs: new Map([['prog_a', programSpec], ['prog_b', programSpec]]),
        textures: new Map([['texA', texSpec], ['global_gA', { ...texSpec }]])
    }
    const graphB = {
        passes: [
            { id: 'b0', program: 'prog_c', inputs: { src: 'global_gB' }, outputs: { color: 'texB' } },
            { id: 'b1', program: 'prog_b', inputs: { src: 'texB' }, outputs: { color: 'o0' } },
            { id: 'b2', program: 'prog_a', inputs: { src: 'global_gA' }, outputs: { color: 'o1' } }
        ],
        programs: new Map([['prog_c', programSpec], ['prog_b', programSpec], ['prog_a', programSpec]]),
        textures: new Map([
            ['texB', texSpec],
            ['global_gB', { ...texSpec }],
            ['global_gA', { width: 16, height: 16, format: 'rgba16f' }]
        ])
    }

    const pipeline = new Pipeline(graphA, backend)
    pipeline.width = 8
    pipeline.height = 8
    assert.equal(swapGraph(pipeline, graphA), true, 'first install must succeed')
    await pipeline.compilePrograms(graphA)
    const acceptedRead = backend.textures.get('global_gA_read')
    acceptedRead.contents.push('accepted-state')
    const acceptedWrite = backend.textures.get('global_gA_write')
    const acceptedTexA = backend.textures.get('texA')

    // The late hook fails every time, so the forward swap refuses at the
    // hook step and the rollback's hook phase fails again.
    pipeline.initLifecycleEffects = () => {
        throw { code: 'ERR_INIT_HOOK' }
    }
    await pipeline.compilePrograms(graphB)
    assert.equal(swapGraph(pipeline, graphB), false, 'the swap must refuse')

    assert.equal(pipeline.graph, graphA, 'the accepted graph must stay installed')
    assert.equal(backend.textures.get('global_gA_read'), acceptedRead,
        'the accepted gA read record must come back as the same handle')
    assert.equal(backend.textures.get('global_gA_write'), acceptedWrite,
        'the accepted gA write record must come back as the same handle')
    assert.equal(acceptedRead.width, 8, 'the accepted surface must be back at its accepted size')
    assert.deepEqual(acceptedRead.contents, ['accepted-state'],
        'the accepted surface contents must survive the refused candidate')
    assert.equal(backend.textures.get('texA'), acceptedTexA,
        'the accepted texA record must come back as the same handle')
    assert(!backend.textures.has('texB') && !backend.textures.has('global_gB_read') &&
        !backend.textures.has('global_gB_write'),
        'candidate allocations must be reclaimed despite the hook failure')
    assert(!backend.programs.has('prog_c'),
        'a program no accepted pass renders with must be released despite the hook failure')
    assert(backend.programs.has('prog_a') && backend.programs.has('prog_b'),
        'accepted programs must survive the refusal')
    // Candidate textures must be destroyed exactly once each; the accepted
    // records must never be destroyed at all.
    const acceptedLabels = new Set([
        acceptedRead.handle.label,
        acceptedWrite.handle.label,
        acceptedTexA.handle.label
    ])
    const counts = new Map()
    for (const label of destroyed) counts.set(label, (counts.get(label) ?? 0) + 1)
    for (const [label, count] of counts) {
        assert.equal(count, 1, `a refused swap must not double-destroy ${label}`)
    }
    for (const label of acceptedLabels) {
        assert(!destroyed.includes(label), `the accepted ${label} must not be destroyed`)
    }
    assert(destroyed.length >= 3,
        'the candidate texture records must be destroyed exactly once each')
}
console.log('PASS: WebGPUBackend swapGraph rollback survives a repeatable init-hook failure')
