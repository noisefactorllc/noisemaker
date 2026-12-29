/**
 * A scene() frame on WebGPU makes no pipeline while it is open: the programs of the scene
 * renderer name the targets that their passes draw to.
 *
 * The real SceneRenderer draws with the real WebGPUBackend. A stand-in device notes each
 * pipeline, and whether a frame was open. The fixed shaders of the engine do not count.
 *
 * Run: node shaders/tests/test_webgpu_scene_pipelines.js [--list]
 */

import assert from 'node:assert/strict'

import { compile } from '../src/lang/index.js'
import { INSTANCED_MESH_PROGRAM } from '../src/rendering/mesh-instancing.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { ShadowRenderer } from '../src/rendering/shadow-renderer.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { SceneTree } from '../src/scene/tree.js'

for (const name of ['GPUTextureUsage', 'GPUBufferUsage', 'GPUShaderStage', 'GPUMapMode', 'GPUColorWrite']) {
    globalThis[name] ??= new Proxy({}, { get: () => 1 })
}

const box = (id, more = '') => `mesh("box", id: "${id}", size: [1, 1, 1], pos: [0, 0.6, 0.5]${more}).material(solid(color: [0.8, 0.3, 0.1]))`
const copies = `replicate(copies: 3, translation: [0.9, 0, 0], ${box('copy')})`
const sun = shadow => `light(type: "directional", dir: [0.6, -1, -0.5], intensity: 1.5${shadow ? ', shadow: true' : ''})`
const floor = 'mesh("plane", id: "floor", width: 8, height: 8).material(solid(color: [1, 1, 1]))'
const lamp = 'mesh("sphere", id: "lamp", radius: 0.2, pos: [1.3, 0.5, 0]).material(solid(color: [0.02, 0.02, 0.02]).emit(strength: 20))'
const cloud = 'volume(vol0, threshold: 0.45, pos: [0, 1.6, 0], scale: [1, 1, 1])'
const program = (children, settings = '') => `search synth, synth3d
noise3d(seed: 1).write3d(vol0, geo0)
scene(${settings}camera(pos: [2, 1.5, 4], target: [0, 0.5, 0]), ${children}).write(o0)
render(o0)`

const SCENES = {
    'forward depth and mirrored deformation': program(`mesh("box").wireframe(width: 0.03),
        mesh("box", scale: [-1, 1, 1]).deform(mode: "twist", strength: 0.15).material(solid().blend()),
        scatter(count: 2, mesh("box").material(solid().blend(mode: "add")))`),
    'two lights': program(`${sun()}, ${sun()}, ${floor}, ${box('crate')}`),
    'a reflection probe': program(`${sun()}, ${floor}, ${box('crate')}`, 'reflectionProbe: [0, 1, 0], ')
}
for (const shadow of [false, true]) {
    const room = `${sun(shadow)}, ${floor}, ${box('crate')}`
    const kinds = {
        room,
        copies: `${room}, ${copies}`,
        'mirrored models': `${room}, group(scale: [-1, 1, 1], ${box('mirrored')}, ${copies})`,
        'a model that a signal mirrors': `${room}, ${box('turning', ', scale: [map(time, to: [1, -1]), 1, 1]')}`,
        'reflector()': `${sun(shadow)}, ${floor}.reflector(), ${box('crate')}, ${copies}, ${cloud}`,
        'a volume': `${room}, ${cloud}`
    }
    for (const mode of ['screen', 'world', 'full']) kinds[`gi() ${mode}`] = `gi(mode: "${mode}"), ${room}, ${lamp}`
    kinds['gi() from a signal'] = `gi(intensity: map(time, to: [0, 1])), ${room}, ${lamp}`
    for (const [name, children] of Object.entries(kinds)) SCENES[`${name}${shadow ? ', shadows' : ''}`] = program(children)
}

/** A device that draws nothing and notes each render pipeline. */
function standIn(state) {
    const pass = new Proxy({}, { get: (_, name) => name === 'setPipeline' ? pipeline => { pipeline.note.used = true } : () => {} })
    const encoder = new Proxy({}, { get: (_, name) => name === 'finish' ? () => ({}) : name.startsWith('begin') ? () => pass : () => {} })
    const pipeline = desc => {
        const note = {
            program: desc.fragment.module.program ?? null,
            targets: desc.fragment.targets.map(target => target.format).join(' '),
            depth: desc.depthStencil?.format ?? '',
            cull: desc.primitive?.cullMode ?? 'none',
            open: state.open,
            frame: state.frame,
            used: false
        }
        state.pipelines.push(note)
        return { note, getBindGroupLayout: () => ({}) }
    }
    const size = (desc, key, at) => desc.size?.[key] ?? desc.size?.[at] ?? 1
    return {
        limits: { maxTextureDimension2D: 16384, maxColorAttachmentBytesPerSample: 64, minUniformBufferOffsetAlignment: 256, maxUniformBufferBindingSize: 65536 },
        features: new Set(['float32-filterable']),
        lost: new Promise(() => {}),
        queue: { submit() {}, writeTexture() {}, writeBuffer() {}, onSubmittedWorkDone: async () => {} },
        addEventListener() {},
        removeEventListener() {},
        createShaderModule: desc => ({ desc, program: state.program, getCompilationInfo: async () => ({ messages: [] }) }),
        createRenderPipeline: pipeline,
        createRenderPipelineAsync: async desc => pipeline(desc),
        createComputePipeline() { throw new Error('scene() has no compute program') },
        createComputePipelineAsync() { throw new Error('scene() has no compute program') },
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        createTexture: desc => ({ ...desc, width: size(desc, 'width', 0), height: size(desc, 'height', 1), createView: () => ({}), destroy() {} }),
        createBuffer: desc => ({ ...desc, destroy() {}, unmap() {}, getMappedRange: () => new ArrayBuffer(desc.size), mapAsync: async () => {} }),
        createCommandEncoder: () => encoder
    }
}

/** Compile a scene and draw three frames, or one face of a cubemap export. */
async function pipelinesOf(source, face) {
    const state = { pipelines: [], open: false, frame: 0, program: null }
    const backend = new WebGPUBackend(standIn(state), null, {})
    await backend.init()
    const around = (name, before, after) => {
        const call = backend[name]
        if (!call) return
        backend[name] = function (...args) {
            before(...args)
            try { return call.apply(this, args) } finally { after() }
        }
    }
    // A build makes its fragment module before its first await.
    around('buildProgram', id => { state.program = id }, () => { state.program = null })
    around('beginFrame', () => { state.open = true }, () => {})
    around('endFrame', () => {}, () => { state.open = false })
    for (const id of ['scene_color', 'global_vol0', 'global_geo0']) backend.createTexture(id, { width: 64, height: 36, format: 'rgba16f', usage: ['render', 'sample'] })

    const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
    const renderer = new SceneRenderer(backend, pipeline)
    await renderer.initialize(64, 36, true)
    const tree = SceneTree.fromIR(compileScene(compile(source)))
    const bindings = collectBindings(tree)
    tree.updateWorldMatrices()
    if (tree.hasReplicateNodes) tree.expandReplicatedInstances()
    const built = await renderer.prepare(tree, bindings, false, face !== undefined)
    built.install()
    for (const phase of face === undefined ? [0, 0.4, 0.9] : [0.4]) {
        state.frame++
        evaluateBindings(bindings, phase)
        tree.updateWorldMatrices()
        if (face === undefined) {
            await renderer.render(tree, { elapsed: phase }, 'scene_color')
        } else {
            renderer.beginCubemapExport()
            await renderer.renderCubemapFace(tree, { elapsed: phase }, face, 'scene_color')
        }
    }
    return state.pipelines
}

// A live transform edit may need a different culling pipeline. A failed
// addition must leave both the mesh program and its old pipeline usable.
async function checkMirroredEdit() {
    const state = { pipelines: [], open: false, frame: 0, program: null }
    const device = standIn(state)
    const backend = new WebGPUBackend(device, null, {})
    await backend.init()
    backend.createTexture('scene_color', { width: 64, height: 36, format: 'rgba16f', usage: ['render', 'sample'] })
    const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
    const renderer = new SceneRenderer(backend, pipeline)
    await renderer.initialize(64, 36, true)
    const tree = SceneTree.fromIR(compileScene(compile(SCENES.room)))
    tree.updateWorldMatrices()
    tree.settings.ssao = tree.settings.reflections = 0
    const first = await renderer.prepare(tree, [], false)
    first.install()
    const program = backend.programs.get('scene_mesh_gbuf')
    const initial = new Map(program.pipelineCache)
    const node = tree.getMeshNodes()[1]
    const setScale = x => {
        node.scale = [x, 1, 1]
        tree.updateWorldMatrices()
    }
    const draw = () => renderer.render(tree, { elapsed: 0 }, 'scene_color')
    const link = device.createRenderPipelineAsync
    device.createRenderPipelineAsync = async () => { throw new Error('refused new winding') }
    setScale(-1)
    await assert.rejects(draw(), error => error.code === 'ERR_SHADER_LINK')
    assert.deepEqual(program.pipelineCache, initial, 'no rejected build in the live cache')
    setScale(1)
    await draw()
    assert.ok(!backend.programs.has('scene_ssao') && !backend.programs.has('scene_ssr'))
    device.createRenderPipelineAsync = async descriptor => {
        // Settings changed by the host while the new winding is being built.
        tree.settings.ssao = tree.settings.reflections = 0.8
        return link.call(device, descriptor)
    }
    setScale(-1)
    await draw()
    assert.ok(backend.programs.has('scene_ssao') && backend.programs.has('scene_ssr'))
    assert.equal(backend.programs.get('scene_mesh_gbuf'), program)
    assert.equal(program.pipelineCache.size, initial.size + 1)
    const count = state.pipelines.length
    await draw()
    assert.equal(state.pipelines.length, count, 'reuses the additional winding')
    renderer.dispose()
}

// Repeated winding planning on one batch must union and deduplicate all cull
// modes for fresh specs and live program extensions without draw-time links.
async function checkRepeatedShadowWindingPlanning() {
    const buildTree = source => {
        const tree = SceneTree.fromIR(compileScene(compile(source)))
        tree.updateWorldMatrices()
        if (tree.hasReplicateNodes) tree.expandReplicatedInstances()
        return tree
    }
    const backSource = program(`${sun(true)}, ${box('plain')}, ${copies}`)
    const frontSource = program(`${sun(true)}, group(scale: [-1, 1, 1], ${box('mirrored')}, ${copies})`)
    const noneSource = program(`${sun(true)}, ${floor}.reflector(), ${box('plain')}, ${copies}`)

    const createHarness = async () => {
        const state = { pipelines: [], open: false, frame: 0, program: null }
        const device = standIn(state)
        const backend = new WebGPUBackend(device, null, {})
        await backend.init()
        const around = (name, before, after) => {
            const call = backend[name]
            if (!call) return
            backend[name] = function (...args) {
                before(...args)
                try { return call.apply(this, args) } finally { after() }
            }
        }
        around('buildProgram', id => { state.program = id }, () => { state.program = null })
        around('beginFrame', () => { state.open = true }, () => {})
        around('endFrame', () => {}, () => { state.open = false })
        for (const id of ['scene_color', 'global_vol0', 'global_geo0']) {
            backend.createTexture(id, { width: 64, height: 36, format: 'rgba16f', usage: ['render', 'sample'] })
        }
        const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
        const renderer = new SceneRenderer(backend, pipeline)
        await renderer.initialize(64, 36, true)
        return { state, device, backend, renderer }
    }

    const planShadowBatch = (renderer, trees) => {
        const batch = { specs: new Map(), accept: [], extend: [] }
        const shadows = renderer._shadows ?? new ShadowRenderer(renderer.backend, renderer._shaderLang)
        const addedBase = new Set()
        for (const tree of trees) {
            const nodes = tree.getMeshNodes() || []
            const volumeNodes = tree.getVolumeNodes() || []
            const copiesPresent = nodes.some(n => Boolean(n?.instances?.length))
            const { specs, meshes, volumes, reflections } = renderer._collectTreeSpecs(
                tree, [], false, nodes, null, volumeNodes, true
            )
            for (const [id, spec] of specs) {
                if (!batch.specs.has(id)) batch.specs.set(id, spec)
                if (!addedBase.has(id)) {
                    addedBase.add(id)
                    batch.accept.push(() => renderer._basePrograms.add(id))
                }
            }
            shadows.plan(renderer.gbufferConfig, {
                lightCount: Math.max(tree.lights.length, 1),
                meshes,
                copies: copiesPresent,
                volumes,
                nodes
            }, batch)
            renderer._planWinding(batch, nodes, [], reflections, shadows)
        }
        if (shadows !== renderer._shadows) batch.accept.push(() => { renderer._shadows = shadows })
        return { batch, shadows }
    }

    const targetCullModes = targets => targets.map(t => t.cullMode).sort()

    // 1. Fresh shadowed batch in both disjoint orders (plus repeated compatible calls).
    for (const [label, sources] of [
        ['back then front', [backSource, frontSource, backSource]],
        ['front then back', [frontSource, backSource, frontSource]]
    ]) {
        const { state, backend, renderer } = await createHarness()
        const trees = sources.map(buildTree)
        const entries = trees.map(tree => ({ tree }))
        const candidate = await renderer.prepareSequence(entries, false)
        candidate.discard()
        assert.equal(renderer._shadows, null, `${label}: discarded sequence creates no shadow state`)

        const { batch, shadows } = planShadowBatch(renderer, trees)
        const meshId = shadows.receiverFor('scene_mesh_gbuf')
        const instId = shadows.receiverFor(INSTANCED_MESH_PROGRAM)
        assert.deepEqual(targetCullModes(batch.specs.get(meshId).targets), ['back', 'front'], `${label}: mesh spec retains both windings`)
        assert.deepEqual(targetCullModes(batch.specs.get(instId).targets), ['back', 'front'], `${label}: instanced spec retains both windings`)
        assert.equal(batch.extend.length, 0, `${label}: fresh batch uses spec targets, not live extend`)

        // Discard path: discarding before install leaves renderer and backend untouched.
        const discarded = await renderer._stage(batch)
        const revBeforeDiscard = renderer._programRevision
        discarded.discard()
        assert.equal(renderer._shadows, null, `${label}: discard keeps _shadows null`)
        assert.equal(renderer._programRevision, revBeforeDiscard, `${label}: discard keeps revision`)
        assert.ok(!backend.programs.has(meshId) && !backend.programs.has(instId), `${label}: discard releases fresh receiver programs`)

        // Re-plan, install, and draw both disjoint trees with zero draw-time links.
        const staged = await renderer.prepareSequence(entries, false)
        staged.install()
        const liveShadows = renderer._shadows
        assert.equal([...backend.programs.keys()].filter(id => id.startsWith('scene_shadow_lighting@')).length, 1)
        const liveMeshId = liveShadows.receiverFor('scene_mesh_gbuf')
        const liveInstId = liveShadows.receiverFor(INSTANCED_MESH_PROGRAM)
        assert.deepEqual([...renderer._winding.get(backend.programs.get(liveMeshId))].sort(), ['back', 'front'], `${label}: _winding retains both mesh modes`)
        assert.deepEqual([...renderer._winding.get(backend.programs.get(liveInstId))].sort(), ['back', 'front'], `${label}: _winding retains both instanced modes`)
        const countAfterInstall = state.pipelines.length
        const revAfterInstall = renderer._programRevision
        for (const tree of [trees[0], trees[1]]) {
            state.frame++
            await renderer.render(tree, { elapsed: 0 }, 'scene_color')
        }
        assert.equal(state.pipelines.length, countAfterInstall, `${label}: zero draw-time pipeline links`)
        assert.equal(renderer._programRevision, revAfterInstall, `${label}: zero revision bumps during draws`)
        renderer.dispose()
    }

    for (const directFirst of [true, false]) {
        const { state, device, backend, renderer } = await createHarness()
        const direct = buildTree(program(`${sun(false)}, ${box('plain')}, ${copies}`))
        const shadow = buildTree(frontSource)
        const trees = directFirst ? [direct, shadow] : [shadow, direct]
        const entries = trees.map(tree => ({ tree }))
        const stage = () => renderer.prepareSequence(entries, false)
        const plain = await renderer.prepare(direct, [], false)
        plain.install()
        const live = new Map(backend.programs)
        const revision = renderer._programRevision
        const link = device.createRenderPipelineAsync
        device.createRenderPipelineAsync = async () => { throw new Error('refused receiver') }
        await assert.rejects(stage, error => error.code === 'ERR_SHADER_LINK')
        device.createRenderPipelineAsync = link
        const discarded = await stage()
        discarded.discard()
        assert.equal(renderer._shadows, null)
        assert.equal(renderer._programRevision, revision)
        assert.deepEqual(backend.programs, live)
        const staged = await stage()
        staged.install()
        const owner = renderer._shadows
        assert.ok(owner)
        for (const id of ['scene_mesh_gbuf', INSTANCED_MESH_PROGRAM]) {
            const directId = id === INSTANCED_MESH_PROGRAM ? renderer._instancedMeshProgram : id
            assert.deepEqual([...renderer._winding.get(backend.programs.get(directId))], ['back'])
            assert.deepEqual([...renderer._winding.get(backend.programs.get(owner.receiverFor(id)))], ['front'])
        }
        const links = state.pipelines.length
        const installed = renderer._programRevision
        for (const tree of [...trees, ...trees]) {
            state.frame++
            await renderer.render(tree, { elapsed: 0 }, 'scene_color')
            assert.equal(renderer._shadows, owner)
            assert.equal(renderer._holdsShares, tree === shadow)
            assert.equal('u_shadowLights' in renderer._lightingPassState.pass.uniforms, tree === shadow)
        }
        assert.equal(state.pipelines.length, links)
        assert.equal(renderer._programRevision, installed)
        const solo = await renderer.prepare(direct, [], false)
        solo.install()
        await renderer.render(direct, { elapsed: 0 }, 'scene_color')
        assert.equal(renderer._shadows, null)
        renderer.dispose()
    }

    // 2. Live program extensions in both orders (with overlapping duplicate calls),
    //    plus failure and discard controls.
    for (const [label, extSources] of [
        ['front then none', [frontSource, noneSource, frontSource]],
        ['none then front', [noneSource, frontSource, noneSource]]
    ]) {
        const { state, device, backend, renderer } = await createHarness()
        const backTree = buildTree(backSource)
        const extTrees = extSources.map(buildTree)
        const initBuilt = await renderer.prepare(backTree, [], false)
        initBuilt.install()
        const meshId = renderer._shadows.receiverFor('scene_mesh_gbuf')
        const instId = renderer._shadows.receiverFor(INSTANCED_MESH_PROGRAM)
        const meshProgram = backend.programs.get(meshId)
        const instProgram = backend.programs.get(instId)
        const meshCacheBefore = new Map(meshProgram.pipelineCache)
        const instCacheBefore = new Map(instProgram.pipelineCache)
        const revBefore = renderer._programRevision

        // Extension plan deduplicates to one extend entry per receiver with ['front', 'none'].
        const { batch: failBatch } = planShadowBatch(renderer, extTrees)
        assert.equal(failBatch.extend.length, 2, `${label}: one deduplicated extend entry per receiver`)
        for (const [, , targets] of failBatch.extend) {
            assert.deepEqual(targetCullModes(targets), ['front', 'none'], `${label}: deduplicated needed cull modes`)
        }

        // Failed prepareGeometryTargets must leave live cache, _winding, and revision untouched.
        const realLink = device.createRenderPipelineAsync
        device.createRenderPipelineAsync = async () => { throw new Error('refused winding extension') }
        await assert.rejects(renderer._stage(failBatch), error => error.code === 'ERR_SHADER_LINK')
        device.createRenderPipelineAsync = realLink
        assert.deepEqual(meshProgram.pipelineCache, meshCacheBefore, `${label}: failed extend leaves mesh cache intact`)
        assert.deepEqual(instProgram.pipelineCache, instCacheBefore, `${label}: failed extend leaves instanced cache intact`)
        assert.deepEqual([...renderer._winding.get(meshProgram)], ['back'], `${label}: failed extend leaves mesh _winding intact`)
        assert.deepEqual([...renderer._winding.get(instProgram)], ['back'], `${label}: failed extend leaves instanced _winding intact`)
        assert.equal(renderer._programRevision, revBefore, `${label}: failed extend leaves revision intact`)

        // Discarded live extension leaves live cache, _winding, and revision untouched.
        const { batch: discardBatch } = planShadowBatch(renderer, extTrees)
        const stagedDiscard = await renderer._stage(discardBatch)
        stagedDiscard.discard()
        assert.deepEqual(meshProgram.pipelineCache, meshCacheBefore, `${label}: discard leaves mesh cache intact`)
        assert.deepEqual(instProgram.pipelineCache, instCacheBefore, `${label}: discard leaves instanced cache intact`)
        assert.deepEqual([...renderer._winding.get(meshProgram)], ['back'], `${label}: discard leaves mesh _winding intact`)
        assert.deepEqual([...renderer._winding.get(instProgram)], ['back'], `${label}: discard leaves instanced _winding intact`)
        assert.equal(renderer._programRevision, revBefore, `${label}: discard leaves revision intact`)

        // Successful retry installs all three cull modes with one extend call per receiver.
        let extendCalls = 0
        const origPrepareTargets = backend.prepareGeometryTargets
        backend.prepareGeometryTargets = function (...args) {
            extendCalls++
            return origPrepareTargets.apply(this, args)
        }
        const { batch: okBatch } = planShadowBatch(renderer, extTrees)
        const stagedOk = await renderer._stage(okBatch)
        backend.prepareGeometryTargets = origPrepareTargets
        assert.equal(extendCalls, 2, `${label}: exactly one prepareGeometryTargets call per receiver`)
        stagedOk.install()
        assert.deepEqual([...renderer._winding.get(meshProgram)].sort(), ['back', 'front', 'none'], `${label}: mesh _winding keeps all three modes`)
        assert.deepEqual([...renderer._winding.get(instProgram)].sort(), ['back', 'front', 'none'], `${label}: instanced _winding keeps all three modes`)

        const countAfterInstall = state.pipelines.length
        const revAfterInstall = renderer._programRevision
        for (const tree of [backTree, extTrees[0], extTrees[1]]) {
            state.frame++
            await renderer.render(tree, { elapsed: 0 }, 'scene_color')
        }
        assert.equal(state.pipelines.length, countAfterInstall, `${label}: zero draw-time pipeline links across all three cull modes`)
        assert.equal(renderer._programRevision, revAfterInstall, `${label}: zero revision bumps across all three draws`)
        renderer.dispose()
    }
}

await checkMirroredEdit()
await checkRepeatedShadowWindingPlanning()

const wrong = []
const shown = ({ program: id, targets, depth, cull }) => `${id.replace(/@\d+$/, '')} (${[targets, depth, `cull ${cull}`].filter(Boolean).join(', ')})`
const runs = Object.entries(SCENES).map(([name, source]) => [name, source])
for (const name of Object.keys(SCENES).filter(name => name.startsWith('gi() '))) runs.push([`a cubemap face of ${name}`, SCENES[name], 0])
for (const [name, source, face] of runs) {
    const pipelines = (await pipelinesOf(source, face)).filter(({ program: id }) => id !== null)
    assert.ok(pipelines.some(({ used }) => used), name)
    const late = pipelines.filter(({ frame }) => frame > 0)
    if (name === 'room') {
        assert.ok(pipelines.every(p => p.used), 'a plain room only builds the variants that it draws')
        assert.ok(!pipelines.some(p => /volume|instanced|shadow/.test(p.program)))
    }
    if (process.argv.includes('--list')) {
        console.log(`${name}: ${pipelines.length} pipelines, ${late.length} in an open frame, ${pipelines.filter(({ used }) => !used).length} not used`)
        for (const note of pipelines) console.log(`  ${note.open ? `frame ${note.frame}` : 'before '} ${note.used ? 'used    ' : 'not used'} ${shown(note)}`)
    }
    if (late.length) wrong.push(`${name}: ${late.map(shown).join('; ')}`)
}
assert.deepEqual(wrong, [], 'a scene needed a pipeline after preparation')
console.log(`${runs.length} scenes make each pipeline before the frame that draws with it`)
