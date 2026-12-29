/**
 * Regression tests for runtime consumption of the resource allocation plan.
 *
 * The analyzer's physical allocation plan (graph.allocations, produced by
 * allocateResources()) is consumed at run time and queryable:
 * Pipeline.getResourcePlan() reports the analyzer plan plus the
 * sharing the renderer actually materialized, and the explicit opt-in
 * `texturePooling: true` makes the pipeline consume the plan — virtual
 * textures with disjoint lifetimes share one backend texture record.
 *
 * All paths go through public entry points: `compileGraph()` and the
 * `Pipeline` class with a recording backend.
 *
 * Run:  node shaders/tests/test_resource_pooling.js
 */

import assert from 'node:assert/strict'
import { compileGraph, compileGraphFor, createRuntime, swapGraph } from '../src/runtime/compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { Backend } from '../src/runtime/backend.js'
import { Effect, registerEffect, registerOp, registerStarterOps } from '../src/index.js'
import { analyzeLiveness, allocateResources } from '../src/runtime/resources.js'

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
// Recording backend: tracks created/destroyed texture records
// ---------------------------------------------------------------------------

class RecordingBackend extends Backend {
    constructor() {
        super(null)
        this.created = []       // { id, spec }
        this.destroyed = []
    }

    async init() {}

    createTexture(id, spec) {
        this.created.push({ id, spec })
        this.textures.set(id, {
            id, width: spec.width, height: spec.height, format: spec.format,
            usage: spec.usage,
            mipmaps: spec.mipmaps === true,
            mipLevels: spec.mipmaps === true ? 4 : 1,
            persistent: spec.persistent === true
        })
        return this.textures.get(id)
    }

    createTexture3D(id, spec) {
        this.created.push({ id, spec, is3D: true })
        this.textures.set(id, {
            id, width: spec.width, height: spec.height, depth: spec.depth,
            format: spec.format, is3D: true, filter: spec.filter
        })
        return this.textures.get(id)
    }

    destroyTexture(id) { this.destroyed.push(id); this.textures.delete(id) }

    copyTexture() {}

    generateMipmaps() {}

    async buildProgram(id, spec) { return { handle: id, type: spec.type } }

    executePass(pass) {
        // Record the backend record identity each pass binds through its
        // input/output ids, so aliasing is exercised at execution time.
        const bound = {}
        for (const texId of [
            ...Object.values(pass.inputs || {}),
            ...Object.values(pass.outputs || {}),
            ...Object.values(pass.storageTextures || {})
        ]) {
            bound[texId] = this.textures.get(texId) || null
        }
        this.executed = this.executed || []
        this.executed.push({ id: pass.id, bound })
    }

    beginFrame() {}

    endFrame() {}

    resize() {}

    async readPixels() {
        return { width: 1, height: 1, data: new Uint8Array(4) }
    }

    getName() { return 'Recording' }

    static isAvailable() { return true }
}

// ---------------------------------------------------------------------------
// Probe effects
// ---------------------------------------------------------------------------

function registerProbe(name, extra = {}) {
    const def = {
        name: 'Pool Probe',
        namespace: 'synth',
        func: name,
        description: 'Resource pooling probe used by tests',
        tags: ['noise', 'util'],
        ...extra,
        passes: extra.passes || [
            { program: 'p0', inputs: {}, outputs: { color: 'texA' } },
            { program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
            { program: 'p2', inputs: { src: 'texB' }, outputs: { color: 'texC' } },
            { program: 'p3', inputs: { src: 'texC' }, outputs: { color: 'o0' } }
        ]
    }
    const instance = new Effect(def)
    // Shader sources are normally inlined at bundle time; tests attach them
    // directly (the Effect config constructor does not copy `shaders`).
    instance.shaders = {
        p0: { glsl: 'void main() {}', wgsl: '@fragment fn main() {}' },
        p1: { glsl: 'void main() {}', wgsl: '@fragment fn main() {}' },
        p2: { glsl: 'void main() {}', wgsl: '@fragment fn main() {}' },
        p3: { glsl: 'void main() {}', wgsl: '@fragment fn main() {}' },
        ...(extra.shaders || {})
    }
    registerEffect(instance.func, instance)
    registerEffect(`synth.${instance.func}`, instance)
    registerOp(`synth.${instance.func}`, {
        name: instance.func,
        args: Object.entries(instance.globals || {}).map(([key, spec]) => ({
            name: key,
            type: spec.type,
            default: spec.default
        }))
    })
    const isStarter = !((instance.passes || []).some(p =>
        p.inputs && Object.values(p.inputs).some(v =>
            ['inputTex', 'inputTex3d', 'src', 'o0', 'o1'].includes(v))))
    if (isStarter) registerStarterOps([`synth.${instance.func}`])
    return instance
}

registerProbe('poolProbeA')
// Probe whose overlapping pair carries policy fields that block pooling
registerProbe('poolProbeB', {
    textures: {
        texB: { width: 'screen', height: 'screen', format: 'rgba16f', persistent: true }
    }
})
// Probe whose reused physical slot carries mismatched specs
registerProbe('poolProbeC', {
    textures: {
        texA: { width: 64, height: 64, format: 'rgba32f' }
    }
})

function compile(source) {
    return compileGraph(source)
}

// ---------------------------------------------------------------------------
// Part 1: the analyzer plan is present on the compiled graph
// ---------------------------------------------------------------------------

await test('compileGraph exposes the physical allocation plan with reuse', () => {
    const graph = compile('search synth\npoolProbeA().write(o0)\nrender(o0)')
    assert.ok(graph.allocations instanceof Map, 'graph.allocations must be a Map')
    const physA = graph.allocations.get('node_0_texA')
    const physC = graph.allocations.get('node_0_texC')
    assert.ok(physA && physC, 'both chain textures must be allocated')
    assert.equal(physA, physC,
        'texC must reuse texA\'s physical slot (disjoint lifetimes)')
})

// ---------------------------------------------------------------------------
// Part 2: default behavior — one backend texture per virtual id (unchanged)
// ---------------------------------------------------------------------------

await test('default pipeline does not pool: each virtual id keeps its own texture', async () => {
    const graph = compile('search synth\npoolProbeA().write(o0)\nrender(o0)')
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(64, 64)

    const a = backend.textures.get('node_0_texA')
    const c = backend.textures.get('node_0_texC')
    assert.ok(a && c, 'both textures must exist')
    assert.notEqual(a, c, 'without opt-in the reused slot must not share a record')

    const plan = pipeline.getResourcePlan()
    assert.equal(plan.pooling, false, 'plan must report pooling disabled')
    assert.equal(plan.sharedTextures.length, 0,
        'no shared groups without opt-in')
    assert.equal(plan.allocations.get('node_0_texA'), plan.allocations.get('node_0_texC'),
        'the analyzer plan stays queryable')
    for (const entry of plan.textures) {
        assert.equal(entry.virtualTextures.length, 1,
            'each backend texture serves exactly one virtual texture')
    }
})

// ---------------------------------------------------------------------------
// Part 3: opt-in pooling — the renderer consumes the physical plan
// ---------------------------------------------------------------------------

await test('texturePooling opt-in makes disjoint virtual textures share one record', async () => {
    const graph = compile('search synth\npoolProbeA().write(o0)\nrender(o0)')
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    const a = backend.textures.get('node_0_texA')
    const c = backend.textures.get('node_0_texC')
    assert.ok(a && c, 'both textures must be resolvable')
    assert.equal(a, c, 'pooled members must resolve to the same backend record')

    const b = backend.textures.get('node_0_texB')
    assert.notEqual(a, b, 'textures with overlapping lifetimes must stay separate')

    const plan = pipeline.getResourcePlan()
    assert.equal(plan.pooling, true, 'plan must report pooling enabled')
    assert.ok(plan.sharedTextures.some(members =>
        members.includes('node_0_texA') && members.includes('node_0_texC')),
        `sharedTextures must report the A/C reuse: ${JSON.stringify(plan.sharedTextures)}`)
    const pooledCreates = backend.created.filter(c => c.id === 'node_0_texC')
    assert.equal(pooledCreates.length, 0,
        'the pooled member must not get its own backend texture')
})

await test('pooled execution binds every pass through the shared record', async () => {
    const graph = compile('search synth\npoolProbeA().write(o0)\nrender(o0)')
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    pipeline.render(0)
    assert.ok(backend.executed && backend.executed.length > 0,
        'render must execute passes through the backend')
    // At execution time, every texture id a pass references must bind a
    // record, and the pooled pair must resolve to the SAME record through
    // both ids.
    const boundRecords = new Map()
    for (const execution of backend.executed) {
        for (const [texId, record] of Object.entries(execution.bound)) {
            assert.ok(record, `pass ${execution.id} must bind a record for ${texId}`)
            if (!boundRecords.has(texId)) boundRecords.set(texId, record)
        }
    }
    assert.equal(boundRecords.get('node_0_texA'), boundRecords.get('node_0_texC'),
        'execution-time bindings for the pooled pair must be the same record')
    assert.notEqual(boundRecords.get('node_0_texA'), boundRecords.get('node_0_texB'),
        'textures with overlapping lifetimes must bind distinct records')
})

// ---------------------------------------------------------------------------
// Part 4: pooling safety — policy fields and spec mismatches block sharing
// ---------------------------------------------------------------------------

await test('persistent textures are never pooled even with disjoint lifetimes', async () => {
    const graph = compile('search synth\npoolProbeB().write(o0)\nrender(o0)')
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    // texB is persistent; any physical group containing it must not pool
    const physB = graph.allocations.get('node_0_texB')
    const partners = [...graph.allocations].filter(([id, phys]) =>
        phys === physB && id !== 'node_0_texB').map(([id]) => id)
    assert.ok(partners.length > 0,
        `probe must exercise a reused physical slot containing texB: ${JSON.stringify([...graph.allocations])}`)
    if (partners.length > 0) {
        const b = backend.textures.get('node_0_texB')
        for (const partner of partners) {
            assert.notEqual(backend.textures.get(partner), b,
                `persistent node_0_texB must not share a record with ${partner}`)
        }
    }
    assert.ok(backend.textures.get('node_0_texB').persistent === true,
        'persistent flag must reach the backend record')
})

await test('mismatched specs in a physical group fall back to standalone textures', async () => {
    const graph = compile('search synth\npoolProbeC().write(o0)\nrender(o0)')
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    const physA = graph.allocations.get('node_0_texA')
    const partners = [...graph.allocations].filter(([id, phys]) =>
        phys === physA && id !== 'node_0_texA').map(([id]) => id)
    assert.ok(partners.length > 0, 'probe must exercise a reused physical slot')
    const a = backend.textures.get('node_0_texA')
    assert.equal(a.format, 'rgba32f', 'explicit format must reach the backend')
    for (const partner of partners) {
        assert.notEqual(backend.textures.get(partner), a,
            `mismatched spec must not pool ${partner} with node_0_texA`)
    }
})

await test('textures read before they are written are never pooled', async () => {
    // poolProbeE: texC is sampled at pass 1 before its producing pass 2, so
    // its first touch is a read; it must keep the zero-initialized standalone
    // texture even though the analyzer reuses texA's physical slot for it.
    registerProbe('poolProbeE', {
        passes: [
            { program: 'p0', inputs: {}, outputs: { color: 'texA' } },
            { program: 'p1', inputs: { src: 'texA', prev: 'texC' }, outputs: { color: 'texB' } },
            { program: 'p2', inputs: { src: 'texB' }, outputs: { color: 'texC' } },
            { program: 'p3', inputs: { src: 'texC' }, outputs: { color: 'o0' } }
        ]
    })
    const graph = compile('search synth\npoolProbeE().write(o0)\nrender(o0)')
    const physA = graph.allocations.get('node_0_texA')
    const physC = graph.allocations.get('node_0_texC')
    assert.equal(physA, physC,
        'precondition: the analyzer must assign texC the reused physical slot')

    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    assert.notEqual(backend.textures.get('node_0_texA'), backend.textures.get('node_0_texC'),
        'a read-before-write texture must not share storage with an earlier writer')
    const plan = pipeline.getResourcePlan()
    assert.ok(!plan.sharedTextures.some(members =>
        members.includes('node_0_texA') && members.includes('node_0_texC')),
        `the read-before-write pair must not be reported shared: ${JSON.stringify(plan.sharedTextures)}`)
})

await test('textures sampled by their own producing pass are never pooled', async () => {
    // poolProbeF: texA is both written and sampled by pass 0, so its storage
    // must keep the previous-frame contents a standalone texture holds.
    registerProbe('poolProbeF', {
        passes: [
            { program: 'p0', inputs: { prev: 'texA' }, outputs: { color: 'texA' } },
            { program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
            { program: 'p2', inputs: { src: 'texB' }, outputs: { color: 'o0' } }
        ]
    })
    const graph = compile('search synth\npoolProbeF().write(o0)\nrender(o0)')
    const physA = graph.allocations.get('node_0_texA')
    assert.equal(physA, graph.allocations.get('node_0_o0'),
        'precondition: the analyzer must assign o0 the reused physical slot')

    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    assert.notEqual(backend.textures.get('node_0_texA'), backend.textures.get('node_0_o0'),
        'self-sampled texA must not share storage with a group-mate')
    for (const members of pipeline.getResourcePlan().sharedTextures) {
        assert.ok(!members.includes('node_0_texA'),
            `self-sampled texA must not appear in a shared group: ${JSON.stringify(members)}`)
    }
})

await test('accumulation textures written by scatter passes are never pooled', async () => {
    // Agent-deposit pattern: the accumulation texture is written by a
    // drawMode:'points' pass that scatters without covering the surface, so
    // its storage must keep its own cross-frame contents. The analyzer sees
    // only disjoint lifetimes and reuses texA's slot for it; pooling must
    // refuse.
    registerProbe('poolProbeG', {
        passes: [
            { program: 'p0', inputs: {}, outputs: { color: 'texA' } },
            { program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
            { program: 'p2', inputs: {}, outputs: { color: 'acc' }, drawMode: 'points', count: 64 },
            { program: 'p3', inputs: { src: 'acc' }, outputs: { color: 'o0' } }
        ]
    })
    const graph = compile('search synth\npoolProbeG().write(o0)\nrender(o0)')
    const physA = graph.allocations.get('node_0_texA')
    assert.equal(physA, graph.allocations.get('node_0_acc'),
        'precondition: the analyzer must assign acc the reused physical slot')

    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    assert.notEqual(backend.textures.get('node_0_texA'), backend.textures.get('node_0_acc'),
        'a scatter-written accumulation texture must not share storage')
    const plan = pipeline.getResourcePlan()
    assert.ok(!plan.sharedTextures.some(members =>
        members.includes('node_0_acc')),
        `the scatter-written texture must not be reported shared: ${JSON.stringify(plan.sharedTextures)}`)
})

await test('blend-written textures are never pooled', async () => {
    // A blending pass reads the destination, so its output depends on the
    // texture's previous contents; pooled storage could hand it a group-mate's
    // frame content.
    registerProbe('poolProbeH', {
        passes: [
            { program: 'p0', inputs: {}, outputs: { color: 'texA' } },
            { program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
            { program: 'p2', inputs: {}, outputs: { color: 'blended' }, blend: true },
            { program: 'p3', inputs: { src: 'blended' }, outputs: { color: 'o0' } }
        ]
    })
    const graph = compile('search synth\npoolProbeH().write(o0)\nrender(o0)')
    const physA = graph.allocations.get('node_0_texA')
    assert.equal(physA, graph.allocations.get('node_0_blended'),
        'precondition: the analyzer must assign blended the reused physical slot')

    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    assert.notEqual(backend.textures.get('node_0_texA'), backend.textures.get('node_0_blended'),
        'a blend-written texture must not share storage with an earlier writer')
})

// ---------------------------------------------------------------------------
// Part 5: plan survives resize and regroups after recompile
// ---------------------------------------------------------------------------

await test('pooled aliases survive resize with identical records', async () => {
    const graph = compile('search synth\npoolProbeA().write(o0)\nrender(o0)')
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)
    const before = backend.textures.get('node_0_texA')

    pipeline.resize(32, 32)

    const a = backend.textures.get('node_0_texA')
    const c = backend.textures.get('node_0_texC')
    assert.ok(a && c, 'both textures must exist after resize')
    assert.equal(a, c, 'pooling must persist across resize')
    assert.equal(a.width, 32, 'shared record must be resized')
    assert.notEqual(a, before, 'resize must have recreated the storage texture')
})

await test('recompile to a non-reusing graph releases the pooled sharing', async () => {
    const { recompile } = await import('../src/runtime/compiler.js')
    registerProbe('poolProbeD', {
        passes: [
            { program: 'p0', inputs: {}, outputs: { color: 'texA' } },
            { program: 'p3', inputs: { src: 'texA' }, outputs: { color: 'o0' } }
        ]
    })
    const graph = compile('search synth\npoolProbeA().write(o0)\nrender(o0)')
    const backend = new RecordingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)
    assert.equal(backend.textures.get('node_0_texA'),
        backend.textures.get('node_0_texC'), 'precondition: pooled before recompile')

    const newGraph = recompile(pipeline, 'search synth\npoolProbeD().write(o0)\nrender(o0)')
    assert.ok(newGraph, 'recompile must succeed')
    const plan = pipeline.getResourcePlan()
    assert.equal(plan.pooling, true, 'pooling stays enabled after recompile')
    for (const members of plan.sharedTextures) {
        const records = members.map(id => backend.textures.get(id))
        assert.ok(records.every(r => r === records[0]),
            'reported shared groups must still share records')
    }
    const physA = newGraph.allocations.get('node_0_texA')
    const sharers = [...newGraph.allocations].filter(([, phys]) => phys === physA).length
    assert.equal(sharers, 1, 'the new graph has no reuse, so no shared group')
    assert.equal(plan.sharedTextures.length, 0,
        'a graph without reuse must report no shared textures')
})

await test('a texture read under two names in one pass is released once', () => {
    // lighting reads the same texture as inputTex and heightMap. Releasing it
    // once per name put its slot on the free list twice, so two textures that
    // are live at the same time (C and D, both read by the last pass) were
    // both given that slot.
    const allocations = allocateResources([
        { outputs: { out: 'A' } },
        { inputs: { inputTex: 'A', heightMap: 'A' }, outputs: { out: 'B' } },
        { inputs: { inputTex: 'B' }, outputs: { out: 'C' } },
        { inputs: { inputTex: 'B' }, outputs: { out: 'D' } },
        { inputs: { a: 'C', b: 'D' }, outputs: { out: 'E' } }
    ])
    assert.equal(allocations.get('C'), allocations.get('A'), 'C reuses the slot A released')
    assert.notEqual(allocations.get('D'), allocations.get('C'), 'C and D are live together and must not share a slot')
})

await test('compute storageTextures writes participate in liveness and never alias live inputs', async () => {
    const passes = [
        { id: 'p0', program: 'p0', inputs: {}, outputs: { color: 'texA' } },
        { id: 'p1', program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
        { id: 'p2', program: 'p2', inputs: { src: 'texB' }, outputs: { color: 'texC' } },
        { id: 'p3', program: 'p3', type: 'compute', inputs: { src: 'texC' }, storageTextures: { dst: 'texA' } }
    ]
    const textures = new Map([
        ['texA', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'storage', 'copySrc', 'copyDst'] }],
        ['texB', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] }],
        ['texC', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] }]
    ])
    const programs = Object.fromEntries(['p0', 'p1', 'p2', 'p3'].map(k => [k, { glsl: 'void main() {}' }]))

    const lifetime = analyzeLiveness(passes)
    assert.deepEqual(lifetime.get('texA'), { start: 0, end: 3 },
        'texA lifetime must extend through pass 3 storageTextures write')

    const allocations = allocateResources(passes)
    assert.notEqual(allocations.get('texA'), allocations.get('texC'),
        'texA and texC are simultaneously live at pass 3 and must not share a physical slot')

    const backend = new RecordingBackend()
    const pipeline = new Pipeline({ passes, textures, allocations, programs }, backend, { texturePooling: true })
    await pipeline.init(64, 64)
    pipeline.render(0)

    assert.notEqual(backend.textures.get('texA'), backend.textures.get('texC'),
        'pooled pipeline must keep simultaneously read texC and storage-written texA distinct')
    const p3Exec = backend.executed.find(e => e.id === 'p3')
    assert.ok(p3Exec, 'compute pass p3 must execute')
    assert.notEqual(p3Exec.bound.texA, p3Exec.bound.texC,
        'pass p3 must bind distinct physical textures for input texC and storage output texA')
})

await test('storageTextures targets are allocated and can pool when lifetimes are disjoint and usages match', async () => {
    const passes = [
        { id: 'p0', program: 'p0', type: 'compute', inputs: {}, storageTextures: { dst: 'texA' } },
        { id: 'p1', program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
        { id: 'p2', program: 'p2', type: 'compute', inputs: { src: 'texB' }, storageTextures: { dst: 'texC' } },
        { id: 'p3', program: 'p3', inputs: { src: 'texC' }, outputs: { color: 'o0' } }
    ]
    const textures = new Map([
        ['texA', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'storage', 'copySrc', 'copyDst'] }],
        ['texB', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] }],
        ['texC', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst', 'storage'] }],
        ['o0', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] }]
    ])
    const programs = Object.fromEntries(['p0', 'p1', 'p2', 'p3'].map(k => [k, { glsl: 'void main() {}' }]))

    const allocations = allocateResources(passes)
    assert.ok(allocations.get('texA'), 'storage-only writer texA must receive a physical slot')
    assert.equal(allocations.get('texA'), allocations.get('texC'),
        'disjoint storage targets texA and texC should share a physical slot')

    const backend = new RecordingBackend()
    const pipeline = new Pipeline({ passes, textures, allocations, programs }, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    assert.equal(backend.textures.get('texA'), backend.textures.get('texC'),
        'disjoint storage targets with equivalent usage sets (regardless of flag order) must pool')
    assert.ok(backend.textures.get('texC').usage.includes('storage'),
        'shared storage record must retain storage usage')
    assert.equal(backend.textures.get('texB'), backend.textures.get('o0'),
        'disjoint non-storage targets texB and o0 must still pool')
})

await test('self-sampled and read-before-write storageTextures targets are never pooled', async () => {
    const selfPasses = [
        { id: 'p0', program: 'p0', inputs: {}, outputs: { color: 'texA' } },
        { id: 'p1', program: 'p1', type: 'compute', inputs: { prev: 'texA' }, storageTextures: { dst: 'texA' } },
        { id: 'p2', program: 'p2', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
        { id: 'p3', program: 'p3', inputs: { src: 'texB' }, outputs: { color: 'texC' } }
    ]
    const selfTextures = new Map([
        ['texA', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'storage', 'copySrc', 'copyDst'] }],
        ['texB', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] }],
        ['texC', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'storage', 'copySrc', 'copyDst'] }]
    ])
    const selfAlloc = allocateResources(selfPasses)
    assert.ok(selfAlloc.get('texA'), 'precondition: texA must be allocated')
    assert.equal(selfAlloc.get('texA'), selfAlloc.get('texC'),
        'precondition: analyzer assigns self-sampled texA and texC the same slot')
    const selfPipe = new Pipeline({ passes: selfPasses, textures: selfTextures, allocations: selfAlloc }, new RecordingBackend(), { texturePooling: true })
    const selfAliases = selfPipe.buildTexturePoolingPlan()
    assert.equal(selfAliases.get('texA'), undefined,
        'self-sampled compute storageTextures target texA must not be pooled')
    assert.equal(selfAliases.get('texC'), undefined,
        'texC must not alias self-sampled texA')

    const rbwPasses = [
        { id: 'p0', program: 'p0', type: 'compute', inputs: {}, storageTextures: { dst: 'texA' } },
        { id: 'p1', program: 'p1', inputs: { src: 'texA', prev: 'texC' }, outputs: { color: 'texB' } },
        { id: 'p2', program: 'p2', type: 'compute', inputs: { src: 'texB' }, storageTextures: { dst: 'texC' } },
        { id: 'p3', program: 'p3', inputs: { src: 'texC' }, outputs: { color: 'o0' } }
    ]
    const rbwTextures = new Map([
        ['texA', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'storage', 'copySrc', 'copyDst'] }],
        ['texB', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] }],
        ['texC', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'storage', 'copySrc', 'copyDst'] }],
        ['o0', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] }]
    ])
    const rbwAlloc = allocateResources(rbwPasses)
    assert.ok(rbwAlloc.get('texA'), 'precondition: storage-written texA must be allocated')
    assert.equal(rbwAlloc.get('texA'), rbwAlloc.get('texC'),
        'precondition: analyzer assigns read-before-storage-write texC to texA slot')
    const rbwPipe = new Pipeline({ passes: rbwPasses, textures: rbwTextures, allocations: rbwAlloc }, new RecordingBackend(), { texturePooling: true })
    const rbwAliases = rbwPipe.buildTexturePoolingPlan()
    assert.equal(rbwAliases.get('texC'), undefined,
        'storage target read before it is written must never be pooled')
})

await test('pooling rejects mismatched texture usage so storage targets never drop storage usage', async () => {
    const passes = [
        { id: 'p0', program: 'p0', inputs: {}, outputs: { color: 'texA' } },
        { id: 'p1', program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
        { id: 'p2', program: 'p2', inputs: { src: 'texB' }, outputs: { color: 'texC' } },
        { id: 'p3', program: 'p3', type: 'compute', inputs: {}, storageTextures: { dst: 'texC' } },
        { id: 'p4', program: 'p4', inputs: { src: 'texC' }, outputs: { color: 'o0' } }
    ]
    const textures = new Map([
        ['texA', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] }],
        ['texB', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] }],
        ['texC', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'storage', 'copySrc', 'copyDst'] }],
        ['o0', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'copySrc', 'copyDst'] }]
    ])
    const programs = Object.fromEntries(['p0', 'p1', 'p2', 'p3', 'p4'].map(k => [k, { glsl: 'void main() {}' }]))
    const allocations = allocateResources(passes)
    assert.equal(allocations.get('texA'), allocations.get('texC'),
        'precondition: texA and texC have disjoint lifetimes and share a physical slot')

    const backend = new RecordingBackend()
    const pipeline = new Pipeline({ passes, textures, allocations, programs }, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    assert.notEqual(backend.textures.get('texA'), backend.textures.get('texC'),
        'storage target texC must not alias non-storage texA')
    assert.ok(backend.textures.get('texC').usage.includes('storage'),
        'texC backend texture must preserve storage usage')
    assert.equal(backend.textures.get('texB'), backend.textures.get('o0'),
        'compatible non-storage group texB/o0 must still pool')

    // Compiled probe path: expander/compiler adds storage usage to texC when
    // targeted by pass.storageTextures; pooling must keep texC standalone.
    registerProbe('poolProbeStorageUsage', {
        shaders: {
            p4: { glsl: 'void main() {}', wgsl: '@fragment fn main() {}' }
        },
        textures: {
            texA: { width: 'screen', height: 'screen', format: 'rgba16f' },
            texB: { width: 'screen', height: 'screen', format: 'rgba16f' },
            texC: { width: 'screen', height: 'screen', format: 'rgba16f' }
        },
        passes: [
            { program: 'p0', inputs: {}, outputs: { color: 'texA' } },
            { program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
            { program: 'p2', inputs: { src: 'texB' }, outputs: { color: 'texC' } },
            { program: 'p3', type: 'compute', workgroups: [8, 8, 1], inputs: {}, storageTextures: { dst: 'texC' } },
            { program: 'p4', inputs: { src: 'texC' }, outputs: { color: 'outputTex' } }
        ]
    })
    const graph = compile('search synth\npoolProbeStorageUsage().write(o0)\nrender(o0)')
    assert.equal(graph.allocations.get('node_0_texA'), graph.allocations.get('node_0_texC'),
        'precondition: compiled probe assigns disjoint texA and texC the same slot')
    const compiledBackend = new RecordingBackend()
    const compiledPipeline = new Pipeline(graph, compiledBackend, { texturePooling: true })
    await compiledPipeline.init(64, 64)

    assert.notEqual(compiledBackend.textures.get('node_0_texA'), compiledBackend.textures.get('node_0_texC'),
        'compiled storage target node_0_texC must not alias non-storage node_0_texA')
    assert.ok(compiledBackend.textures.get('node_0_texC').usage.includes('storage'),
        'compiled node_0_texC must be created with storage usage')

    // A primary storage target whose spec omits explicit storage usage must not
    // pool with a secondary target that explicitly declares storage usage.
    const omittedUsagePasses = [
        { id: 'p0', program: 'p0', type: 'compute', inputs: {}, storageTextures: { dst: 'texA' } },
        { id: 'p1', program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
        { id: 'p2', program: 'p2', type: 'compute', inputs: { src: 'texB' }, storageTextures: { dst: 'texC' } }
    ]
    const omittedUsageTextures = new Map([
        ['texA', { width: 'screen', height: 'screen', format: 'rgba16f' }],
        ['texB', { width: 'screen', height: 'screen', format: 'rgba16f' }],
        ['texC', { width: 'screen', height: 'screen', format: 'rgba16f', usage: ['render', 'sample', 'storage', 'copySrc', 'copyDst'] }]
    ])
    const omittedUsageAlloc = allocateResources(omittedUsagePasses)
    assert.equal(omittedUsageAlloc.get('texA'), omittedUsageAlloc.get('texC'),
        'precondition: disjoint storage targets share a physical slot')
    const omittedUsagePipe = new Pipeline(
        { passes: omittedUsagePasses, textures: omittedUsageTextures, allocations: omittedUsageAlloc },
        new RecordingBackend(),
        { texturePooling: true }
    )
    assert.equal(omittedUsagePipe.buildTexturePoolingPlan().get('texC'), undefined,
        'explicit storage target must not alias a primary spec that omits storage usage')
})

await test('conditionally written outputs are never pooled', async () => {
    const passes = [
        { id: 'p0', program: 'p0', inputs: {}, outputs: { color: 'texA' } },
        { id: 'p1', program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
        { id: 'p2', program: 'p2', inputs: { src: 'texB' }, outputs: { color: 'texC' }, conditions: { flag: true } },
        { id: 'p3', program: 'p3', inputs: { src: 'texC' }, outputs: { color: 'o0' } }
    ]
    const textures = new Map([
        ['texA', { width: 'screen', height: 'screen', format: 'rgba16f' }],
        ['texB', { width: 'screen', height: 'screen', format: 'rgba16f' }],
        ['texC', { width: 'screen', height: 'screen', format: 'rgba16f' }],
        ['o0', { width: 'screen', height: 'screen', format: 'rgba16f' }]
    ])
    const allocations = allocateResources(passes)
    assert.equal(allocations.get('texA'), allocations.get('texC'),
        'precondition: analyzer assigns conditional texC to texA slot')

    const pipeline = new Pipeline({ passes, textures, allocations }, new RecordingBackend(), { texturePooling: true })
    const aliases = pipeline.buildTexturePoolingPlan()
    assert.equal(aliases.get('texC'), undefined,
        'conditionally written texC must not be pooled before init()')
    assert.equal(aliases.get('o0'), 'texB',
        'unconditional disjoint texB/o0 must remain poolable')

    // Compiled probe where conditional pass is the final write to texC (not
    // read by a later pass, so simulation heldTextures does not hold texC).
    registerProbe('poolProbeConditional', {
        globals: {
            mode: { type: 'int', default: 0, min: 0, max: 1 }
        },
        passes: [
            { program: 'p0', inputs: {}, outputs: { color: 'texA' } },
            { program: 'p1', inputs: { src: 'texA' }, outputs: { color: 'texB' } },
            {
                program: 'p2',
                inputs: { src: 'texB' },
                outputs: { color: 'texC' },
                conditions: { runIf: [{ uniform: 'mode', equals: 1 }] }
            },
            { program: 'p3', inputs: { src: 'texB' }, outputs: { color: 'outputTex' } }
        ]
    })
    const graph = compile('search synth\npoolProbeConditional().write(o0)\nrender(o0)')
    assert.equal(graph.allocations.get('node_0_texA'), graph.allocations.get('node_0_texC'),
        'precondition: compiled probe assigns conditional texC to texA slot')
    const backend = new RecordingBackend()
    const compiledPipeline = new Pipeline(graph, backend, { texturePooling: true })
    await compiledPipeline.init(64, 64)

    assert.notEqual(backend.textures.get('node_0_texA'), backend.textures.get('node_0_texC'),
        'conditionally written node_0_texC must not alias node_0_texA after init()')
    const plan = compiledPipeline.getResourcePlan()
    assert.ok(!plan.sharedTextures.some(members => members.includes('node_0_texC')),
        `conditionally written texture must not appear in sharedTextures: ${JSON.stringify(plan.sharedTextures)}`)
})

await test('swapGraph keeps live and incoming texture and framebuffer ids separate from parked resources', async () => {
    const existing = '__swapped_out_0'
    const framebuffer = '__swapped_out_1'
    const incoming = '__swapped_out_2'
    const backend = {
        textures: new Map([['scene', { handle: 'old' }], [existing, { handle: 'keep' }]]),
        fbos: new Map([['scene', 'old framebuffer'], [framebuffer, 'keep framebuffer']]),
        destroyTexture(id) {
            this.textures.delete(id)
            this.fbos.delete(id)
        }
    }
    const pipeline = {
        graph: { passes: [] },
        backend,
        collectGraphTextureIds: () => new Set(['scene']),
        createSurfaces() {},
        collectDefaultUniforms: () => ({}),
        recreateTextures() {
            backend.destroyTexture('scene')
            backend.textures.set(incoming, { handle: 'new' })
        },
        initAsyncEffects() {}
    }
    const next = { passes: [], textures: new Map([[incoming, {}]]) }
    assert.equal(swapGraph(pipeline, next), true)
    assert.deepEqual([...backend.textures], [[existing, { handle: 'keep' }], [incoming, { handle: 'new' }]])
    assert.deepEqual([...backend.fbos], [[framebuffer, 'keep framebuffer']])
})

await test('swapGraph destroyParked destroys each pooled physical texture record at most once', async () => {
    const shared = { handle: 'H_SHARED' }
    const destroyedHandles = []
    const backend = {
        textures: new Map([['tA', shared], ['tB', shared]]),
        destroyTexture(id) {
            const rec = this.textures.get(id)
            if (rec) destroyedHandles.push([id, rec.handle])
            this.textures.delete(id)
        }
    }
    const pipeline = {
        graph: { passes: [] },
        backend,
        collectGraphTextureIds: () => new Set(['tA', 'tB']),
        createSurfaces() {},
        collectDefaultUniforms: () => ({}),
        recreateTextures() {
            backend.destroyTexture('tA')
            backend.destroyTexture('tB')
        },
        initAsyncEffects() {}
    }

    assert.equal(swapGraph(pipeline, { passes: [] }), true)
    assert.equal(destroyedHandles.length, 1, `expected 1 destroy for shared record, got ${JSON.stringify(destroyedHandles)}`)
    assert.equal(destroyedHandles[0][1], 'H_SHARED')
    assert.equal(backend.textures.size, 0)
})

await test('swapGraph restoreParked destroys candidate MRT FBO before restoring parked FBO', async () => {
    const deletedFbos = []
    const backend = {
        textures: new Map([['tA', { handle: 'H_OLD' }]]),
        fbos: new Map([['tA', 'OLD_FBO'], ['mrt_tA_tB', 'OLD_MRT_FBO']]),
        destroyTexture(id) {
            this.textures.delete(id)
            if (this.fbos.has(id)) {
                deletedFbos.push([id, this.fbos.get(id)])
                this.fbos.delete(id)
            }
        }
    }
    let attempt = 0
    const pipeline = {
        graph: { passes: [] },
        backend,
        collectGraphTextureIds: () => new Set(['tA']),
        createSurfaces() {
            if (attempt++ === 0) {
                backend.destroyTexture('tA')
                backend.fbos.set('mrt_tA_tB', 'CANDIDATE_MRT_FBO')
                throw new Error('boom')
            }
        },
        collectDefaultUniforms: () => ({}),
        recreateTextures() {},
        initAsyncEffects() {}
    }

    assert.equal(swapGraph(pipeline, { passes: [] }), false)
    assert.deepEqual(deletedFbos, [['mrt_tA_tB', 'CANDIDATE_MRT_FBO']])
    assert.equal(backend.fbos.get('mrt_tA_tB'), 'OLD_MRT_FBO')
    assert.equal(backend.fbos.get('tA'), 'OLD_FBO')
})

await test('swapGraph finally destroys remaining parked handles when rollback throws', async () => {
    const destroyed = []
    const destroyedFbos = []
    const backend = {
        textures: new Map([['tA', { handle: 'H_A' }], ['tB', { handle: 'H_B' }]]),
        fbos: new Map([['tB', 'FBO_B']]),
        destroyTexture(id) {
            const rec = this.textures.get(id)
            if (rec?.handle === 'H_A_NEW') throw new Error('destroy fail')
            if (rec) destroyed.push([id, rec.handle])
            this.textures.delete(id)
            if (this.fbos.has(id)) {
                destroyedFbos.push([id, this.fbos.get(id)])
                this.fbos.delete(id)
            }
        }
    }
    const pipeline = {
        graph: { passes: [] },
        backend,
        collectGraphTextureIds: () => new Set(['tA', 'tB']),
        createSurfaces() {
            backend.destroyTexture('tA')
            backend.destroyTexture('tB')
            backend.textures.set('tA', { handle: 'H_A_NEW' })
            throw new Error('candidate fail')
        },
        collectDefaultUniforms: () => ({}),
        recreateTextures() {},
        initAsyncEffects() {}
    }

    assert.equal(swapGraph(pipeline, { passes: [] }), false)
    assert.deepEqual(destroyed.map(([, h]) => h), ['H_A', 'H_B'])
    assert.deepEqual(destroyedFbos.map(([, f]) => f), ['FBO_B'])
    assert.deepEqual([...backend.textures.keys()], ['tA'])
    assert.equal(backend.fbos.size, 0)
})

await test('compileGraph, createRuntime, and compileGraphFor accept null options without TypeError', async () => {
    const dsl = 'search synth\npoolProbeConditional().write(o0)\nrender(o0)'
    const g1 = compileGraph(dsl, null)
    assert.ok(g1 && Array.isArray(g1.passes))
    const g2 = compileGraphFor({ width: 64, height: 64 }, dsl, null)
    assert.ok(g2 && Array.isArray(g2.passes))
    await assert.rejects(
        () => createRuntime('not valid dsl {{{', null),
        (err) => err instanceof SyntaxError
    )
})

// ---------------------------------------------------------------------------
// Part 6: dispose(null) and pooled alias single-destroy lifecycle guarantees
// ---------------------------------------------------------------------------

await test('Pipeline.dispose(null) normalizes null options without leaking resources', async () => {
    const graph = compile('search synth\npoolProbeA().write(o0)\nrender(o0)')
    const backend = new RecordingBackend()
    let backendDestroyed = 0
    backend.destroy = () => { backendDestroyed++ }
    const pipeline = new Pipeline(graph, backend)
    await pipeline.init(64, 64)
    assert.ok(backend.textures.size > 0, 'precondition: pipeline owns backend textures')

    assert.doesNotThrow(() => pipeline.dispose(null),
        'dispose(null) must not throw TypeError')
    assert.equal(pipeline._disposed, true, 'pipeline must be marked disposed')
    assert.equal(backend.textures.size, 0, 'all backend textures must be released on dispose(null)')
    assert.equal(backendDestroyed, 1, 'backend.destroy must be called once')

    // Subsequent dispose() stays an idempotent no-op
    pipeline.dispose()
    assert.equal(backendDestroyed, 1, 'second dispose() must be a no-op')
})

await test('pooled texture aliases destroy each physical record once across resize, regroup, and dispose', async () => {
    const destroyedRecords = []
    let nextHandle = 1
    class HandleTrackingBackend extends RecordingBackend {
        createTexture(id, spec) {
            const rec = super.createTexture(id, spec)
            rec.handle = `H_${nextHandle++}`
            return rec
        }

        destroyTexture(id) {
            const rec = this.textures.get(id)
            if (rec) destroyedRecords.push({ id, handle: rec.handle })
            super.destroyTexture(id)
        }
    }

    const graph = compile('search synth\npoolProbeA().write(o0)\nrender(o0)')
    const backend = new HandleTrackingBackend()
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    await pipeline.init(64, 64)

    const initialShared = backend.textures.get('node_0_texA')
    assert.equal(initialShared, backend.textures.get('node_0_texC'),
        'precondition: texA and texC share one physical record')

    // 1. Resize must destroy initialShared exactly once
    destroyedRecords.length = 0
    pipeline.resize(32, 32)
    const resizeDestroys = destroyedRecords.filter(d => d.handle === initialShared.handle)
    assert.equal(resizeDestroys.length, 1,
        `resize must destroy pooled handle ${initialShared.handle} once, got ${JSON.stringify(resizeDestroys)}`)
    const resizedShared = backend.textures.get('node_0_texA')
    assert.equal(resizedShared, backend.textures.get('node_0_texC'),
        'texA and texC must stay aliased to the new record after resize')

    // 2. releaseRegroupedTextures must destroy resizedShared exactly once
    destroyedRecords.length = 0
    pipeline.releaseRegroupedTextures(
        new Map([['node_0_texA', 'node_0_texA'], ['node_0_texC', 'node_0_texA']]),
        new Map()
    )
    const regroupDestroys = destroyedRecords.filter(d => d.handle === resizedShared.handle)
    assert.equal(regroupDestroys.length, 1,
        `releaseRegroupedTextures must destroy pooled handle ${resizedShared.handle} once, got ${JSON.stringify(regroupDestroys)}`)
    assert.equal(backend.textures.has('node_0_texA'), false)
    assert.equal(backend.textures.has('node_0_texC'), false)

    // Recreate pool and verify dispose() destroys each physical handle once
    pipeline.recreateGraphTextures()
    const finalShared = backend.textures.get('node_0_texA')
    assert.equal(finalShared, backend.textures.get('node_0_texC'),
        'precondition: recreated pool aliases texA and texC')
    destroyedRecords.length = 0
    pipeline.dispose()
    const disposeDestroys = destroyedRecords.filter(d => d.handle === finalShared.handle)
    assert.equal(disposeDestroys.length, 1,
        `dispose() must destroy pooled handle ${finalShared.handle} once, got ${JSON.stringify(disposeDestroys)}`)
    assert.equal(backend.textures.size, 0, 'dispose() must clear all texture entries including aliases')
})

await test('pooled alias resize cleans up secondary per-id FBO without double-deleting texture handle', async () => {
    const deletedHandles = []
    const deletedFbos = []
    let nextHandle = 1
    const backend = {
        textures: new Map(),
        fbos: new Map(),
        createTexture(id, spec) {
            this.textures.set(id, { ...spec, handle: `GL_${nextHandle++}` })
        },
        destroyTexture(id) {
            const rec = this.textures.get(id)
            if (rec) {
                deletedHandles.push(rec.handle)
                this.textures.delete(id)
            }
            if (this.fbos.has(id)) {
                deletedFbos.push(id)
                this.fbos.delete(id)
            }
        }
    }
    const graph = {
        passes: [
            { id: 'p0', outputs: { out: 'tA' } },
            { id: 'p1', inputs: { in: 'tA' }, outputs: { out: 'tB' } }
        ],
        textures: new Map([
            ['tA', { width: 'screen', height: 'screen', format: 'rgba8unorm' }],
            ['tB', { width: 'screen', height: 'screen', format: 'rgba8unorm' }]
        ]),
        allocations: new Map([['tA', 'phys0'], ['tB', 'phys0']])
    }
    const pipeline = new Pipeline(graph, backend, { texturePooling: true })
    pipeline.width = 64
    pipeline.height = 64
    pipeline.recreateGraphTextures()
    backend.fbos.set('tA', { fbo: 'A' })
    backend.fbos.set('tB', { fbo: 'B' })

    deletedHandles.length = 0
    deletedFbos.length = 0
    pipeline.width = 128
    pipeline.height = 128
    pipeline.recreateGraphTextures()

    assert.deepEqual(deletedHandles, ['GL_1'], 'old GL texture handle must be deleted once')
    assert.ok(deletedFbos.includes('tA') && deletedFbos.includes('tB'),
        `stale FBOs for both primary and alias must be invalidated, got ${JSON.stringify(deletedFbos)}`)
    assert.equal(backend.textures.get('tA'), backend.textures.get('tB'),
        'alias must point to the newly allocated texture record')
})

await test('swapGraph restores prototype and own destroyTexture without chaining bound wrappers (GAP-325)', async () => {
    class ProtoBackend {
        constructor() {
            this.textures = new Map([['tex_0', { id: 'tex_0' }]])
            this.destroyed = []
        }

        destroyTexture(id) {
            this.destroyed.push(id)
            this.textures.delete(id)
        }
    }

    const protoBackend = new ProtoBackend()
    const protoPipeline = {
        graph: { id: 'g0' },
        backend: protoBackend,
        collectGraphTextureIds: () => new Set(['tex_0']),
        createSurfaces() {},
        collectDefaultUniforms: () => ({}),
        recreateTextures() {
            protoBackend.destroyTexture('tex_0')
            protoBackend.textures.set('tex_0', { id: 'tex_0_new' })
        },
        initAsyncEffects() {}
    }

    assert.equal(swapGraph(protoPipeline, { id: 'g1' }), true)
    assert.equal(swapGraph(protoPipeline, { id: 'g2' }), true)
    assert.equal(Object.hasOwn(protoBackend, 'destroyTexture'), false,
        'swapGraph must not leave an own destroyTexture property shadowing prototype method')
    assert.equal(protoBackend.destroyTexture, ProtoBackend.prototype.destroyTexture,
        'prototype destroyTexture reference must be preserved across repeated swaps')

    // Plain object own-method backend must also keep the exact original function & descriptor
    const originalOwnDestroy = function ownDestroy(id) {
        this.textures.delete(id)
    }
    const ownBackend = { textures: new Map([['tex_0', { id: 'tex_0' }]]) }
    Object.defineProperty(ownBackend, 'destroyTexture', {
        value: originalOwnDestroy,
        writable: true,
        enumerable: false,
        configurable: true
    })
    const ownPipeline = {
        graph: { id: 'g0' },
        backend: ownBackend,
        collectGraphTextureIds: () => new Set(['tex_0']),
        createSurfaces() { throw new Error('force rollback') },
        collectDefaultUniforms: () => ({}),
        recreateTextures() {},
        initAsyncEffects() {}
    }
    assert.equal(swapGraph(ownPipeline, { id: 'g1' }), false)
    assert.equal(ownBackend.destroyTexture, originalOwnDestroy,
        'own destroyTexture function identity must be preserved after rollback')
    assert.equal(Object.getOwnPropertyDescriptor(ownBackend, 'destroyTexture')?.enumerable, false,
        'own destroyTexture descriptor attributes must be preserved')
})

await test('swapGraph handles null pipeline, backends without destroyTexture, and null-prototype error fields (GAP-325)', async () => {
    assert.equal(swapGraph(null, { id: 'g1' }), false)
    assert.equal(swapGraph(undefined, { id: 'g1' }), false)

    // Backend with textures Map but no destroyTexture method must not throw TypeError on bind
    const noDestroyPipeline = {
        graph: { id: 'g0' },
        backend: { textures: new Map() },
        collectGraphTextureIds: () => new Set(),
        createSurfaces() {},
        collectDefaultUniforms: () => ({}),
        recreateTextures() {},
        initAsyncEffects() {}
    }
    assert.equal(swapGraph(noDestroyPipeline, { id: 'g1' }), true)
    assert.equal(noDestroyPipeline.graph.id, 'g1')

    // Null-prototype, Symbol, and throwing fields inside thrown errors must not crash formatError
    const nullProto = Object.create(null)
    const cyclicNullProto = Object.create(null)
    cyclicNullProto.self = cyclicNullProto
    const throwingToString = { toString() { throw new Error('toString boom') } }

    const weirdErrors = [
        { message: nullProto },
        { message: cyclicNullProto },
        { message: Symbol('sym-msg') },
        { message: throwingToString },
        { detail: nullProto },
        { code: 'ERR_SHADER_COMPILE', detail: nullProto },
        { code: 'ERR_EXPANSION_FAILED', errors: [nullProto, { message: Symbol('exp-sym') }, throwingToString] },
        { code: 'ERR_COMPILATION_FAILED', diagnostics: [{ severity: 'error', message: nullProto, location: { line: nullProto, column: Symbol('c') } }] },
        Symbol('raw-symbol-error')
    ]

    for (const thrown of weirdErrors) {
        const p = {
            runPendingLifecycleInits() { throw thrown }
        }
        assert.equal(swapGraph(p, { id: 'g1' }), false,
            'swapGraph must catch and format weird thrown error without throwing')
        assert.equal(p.swapRefusal, thrown)
    }

    // compileGraphFor catch block must also survive null-prototype error fields
    const compiled = compileGraphFor(
        { width: 64, height: 64 },
        'search synth\nnoise().write(o0)',
        {
            get graph() {
                throw { message: nullProto }
            }
        }
    )
    assert.equal(compiled, null, 'compileGraphFor must return null when formatting null-prototype error.message')
})

// ---------------------------------------------------------------------------

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
