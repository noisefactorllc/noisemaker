import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    CanvasRenderer,
    compile,
    compileGraph,
    isStarterEffect,
    registerStarterOps,
    unparse,
} from '../src/index.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { expand } from '../src/runtime/expander.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { normalizePortableDefinition } from '../src/portable/definition.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { drawU32, randFrom, randIntFrom } from '../src/lang/draws.js'
import { checkCatalogStarters } from '../../scripts/check-w25-starters.mjs'
import { readW25Waves } from '../../scripts/lib/w25-waves.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CHECK_SCRIPT = path.join(REPO_ROOT, 'scripts/check-w25-starters.mjs')

const EFFECTS_TO_LOAD = [
    'synth/solid',
    'synth/noise',
    'synth/cellularAutomata',
    'synth/mnca',
    'synth/navierStokes',
    'synth/reactionDiffusion',
    'synth/subdivide',
    'synth/remap',
    'mixer/mashup',
    'synth3d/noise3d',
    'synth3d/heightmap3d',
    'synth3d/cellularAutomata3d',
    'synth3d/reactionDiffusion3d',
    'classicNoisedeck/cellNoise',
    'classicNoisedeck/shapes3d',
    'filter/invert',
    'filter3d/flow3d',
    'render/render3d',
    'render/loopBegin',
    'render/loopEnd',
    'render/meshLoader',
    'render/meshRender',
    'render/pointsEmit',
    'render/pointsRender',
    'render/pointsBillboardRender',
    'points/flow',
    'points/physical',
    'points/life',
]

async function registerFixtureEffects() {
    const renderer = new CanvasRenderer()
    const starters = []
    for (const id of EFFECTS_TO_LOAD) {
        const modPath = path.join(REPO_ROOT, 'shaders/effects', id, 'definition.js')
        const { default: exported } = await import(pathToFileURL(modPath).href)
        const instance = typeof exported === 'function' ? new exported() : exported
        const [namespace] = id.split('/')
        const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
        if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
        if (isStarterEffect({ instance })) {
            starters.push(`${namespace}.${instance.func}`)
            if (namespace === 'synth' || namespace === 'synth3d') starters.push(instance.func)
        }
        renderer.loadedEffects.set(id, instance)
    }
    registerStarterOps(starters)
    return renderer
}

await registerFixtureEffects()

function compileNoErrors(dsl) {
    const compiled = compile(dsl)
    const errors = (compiled.diagnostics || []).filter(d => d.severity === 'error')
    assert.deepEqual(errors, [], `unexpected compile errors for:\n${dsl}\n${JSON.stringify(errors)}`)
    return compiled
}

function expandNoErrors(dsl) {
    const compiled = compileNoErrors(dsl)
    const graph = expand(compiled)
    assert.deepEqual(graph.errors, [], `unexpected expand errors: ${JSON.stringify(graph.errors)}`)
    return { compiled, graph }
}

test('inline starters: all 12 starters with declared inputs bind first unset matching input and preserve authored args', () => {
    // 2D starters whose first surface input is bound by an upstream 2D chain
    const twoDStarters = [
        ['synth', 'cellularAutomata', 'seedTex', 'tex'],
        ['synth', 'mnca', 'seedTex', 'seedTex'],
        ['synth', 'navierStokes', 'forceTex', 'inputTex'],
        ['synth', 'reactionDiffusion', 'seedTex', 'inputTex'],
        ['synth', 'subdivide', 'colorTex', 'inputTex'],
        ['synth', 'remap', 'zone0Tex', 'zone0_tex'],
        ['mixer', 'mashup', 'baseTex', 'source'],
        ['synth3d', 'heightmap3d', 'heightTex', 'heightTex'],
        ['classicNoisedeck', 'cellNoise', 'tex', 'tex'],
        ['classicNoisedeck', 'shapes3d', 'tex', 'inputTex'],
    ]

    for (const [ns, func, globalName, samplerName] of twoDStarters) {
        const is3d = ns === 'synth3d'
        const sink = is3d ? '.write3d(vol0, geo0)\nsolid().write(o0)' : '.write(o0)'
        const dsl = `search synth, ${ns}\nsolid().from(${ns}, ${func}()).${sink.slice(1)}\nrender(o0)`
        const { graph } = expandNoErrors(dsl)
        const solidOut = Object.values(graph.passes.find(p => p.effectFunc === 'solid').outputs)[0]
        const starterPass = graph.passes.find(p => p.effectFunc === func && p.inputs && samplerName in p.inputs)
        assert.ok(starterPass, `${ns}/${func}: expected pass with input '${samplerName}'`)
        assert.equal(starterPass.inputs[samplerName], solidOut, `${ns}/${func}: inline 2D must fill '${globalName}'`)
        assert.equal(starterPass.inlineInputs?.[globalName], solidOut, `${ns}/${func}: inlineInputs records '${globalName}'`)
    }

    // Color-mode activation when inline binds a surface with colorModeUniform (synth/remap zone0Tex -> zone0_active = 1)
    const { graph: remapGraph } = expandNoErrors('search synth\nsolid().remap().write(o0)\nrender(o0)')
    const remapPass = remapGraph.passes.find(p => p.effectFunc === 'remap')
    assert.equal(remapPass.uniforms.zone0_active, 1)

    // Authored first input is NEVER replaced; inline fills the next unset input of matching kind.
    const { graph: hmGraph } = expandNoErrors(
        'search synth, synth3d\nsolid().write(o1)\nnoise().heightmap3d(heightTex: read(o1)).write3d(vol0, geo0)\nrender(o1)'
    )
    const hmNoiseOut = Object.values(hmGraph.passes.find(p => p.effectFunc === 'noise').outputs)[0]
    const hmPass = hmGraph.passes.find(p => p.effectFunc === 'heightmap3d')
    assert.equal(hmPass.inputs.heightTex, 'global_o1', 'authored heightTex must never be replaced')
    assert.equal(hmPass.inputs.tex, hmNoiseOut, 'inline 2D fills next unset surface input (colorTex)')

    const { graph: mashupGraph } = expandNoErrors(
        'search synth, mixer\nsolid().write(o1)\nnoise().from(mixer, mashup(baseTex: read(o1))).write(o0)\nrender(o0)'
    )
    const mashupNoiseOut = Object.values(mashupGraph.passes.find(p => p.effectFunc === 'noise').outputs)[0]
    const mashupPass = mashupGraph.passes.find(p => p.effectFunc === 'mashup')
    assert.equal(mashupPass.inputs.source, 'global_o1', 'authored baseTex must never be replaced')
    assert.equal(mashupPass.inputs.layer0_tex, mashupNoiseOut, 'inline 2D fills next unset surface (layer0Tex)')
    assert.equal(mashupPass.uniforms.layer0_active, 1, 'layer0_active turns on when inline binds layer0Tex')

    // 3D starters with named defaults (vol0 / geo0): inline 3D volume + geometry fill unset seedVol & seedGeo!
    for (const func of ['cellularAutomata3d', 'reactionDiffusion3d']) {
        const { graph } = expandNoErrors(
            `search synth, synth3d\nnoise3d().${func}().write3d(vol0, geo0)\nsolid().write(o0)\nrender(o0)`
        )
        const producerPass = graph.passes.find(p => p.effectFunc === 'noise3d')
        const starterPass = graph.passes.find(p => p.effectFunc === func)
        assert.ok(starterPass.inputs.seedTex.includes('volumeCache'), `${func}: inline 3D volume overrides default vol0`)
        assert.equal(starterPass.inlineInputs?.seedVol, starterPass.inputs.seedTex)
        assert.ok(starterPass.inlineInputs?.seedGeo?.includes('geoBuffer'), `${func}: inline geometry fills unset seedGeo`)
        assert.ok(producerPass)

        // When seedVol is explicitly authored, it stays vol1 while seedGeo still gets upstream geo!
        const { graph: authoredGraph } = expandNoErrors(
            `search synth, synth3d\nnoise3d().${func}(seedVol: vol1).write3d(vol0, geo0)\nsolid().write(o0)\nrender(o0)`
        )
        const authoredPass = authoredGraph.passes.find(p => p.effectFunc === func)
        assert.equal(authoredPass.inputs.seedTex, 'global_vol1', `${func}: authored seedVol: vol1 must never be replaced`)
        assert.equal(authoredPass.inlineInputs?.seedVol, undefined)
        assert.ok(authoredPass.inlineInputs?.seedGeo?.includes('geoBuffer'))
    }

    // Starter with no unset input of matching kind replaces chain image and clears stale 3D/particle channels.
    const { compiled: replCompiled, graph: replGraph } = expandNoErrors(
        'search synth, synth3d\nnoise3d().solid().write(o0)\nrender(o0)'
    )
    const solidPass = replGraph.passes.find(p => p.effectFunc === 'solid')
    assert.equal(solidPass.inlineInputs, undefined)
    assert.match(unparse(replCompiled), /noise3d\(\)\s*\.solid\(\)\s*\.write\(o0\)/)
})

test('inline starter seeded draw key uses occurrence name and inherits seed without e:<op> nesting', () => {
    const dsl = 'search synth\nseed 11\nsolid().noise(scaleY: rand(1, 10)).write(o0)\nrender(o0)'
    const compiled = compileNoErrors(dsl)
    const noiseStep = compiled.plans[0].chain.find(s => s.op === 'synth.noise')
    assert.ok(noiseStep)
    assert.equal(noiseStep.occurrence, 'noise_1')
    assert.equal(noiseStep.inlineStarter, true)
    const expectedScaleY = randFrom(drawU32(11, 'synth.noise@noise_1/scaleY'), 1, 10)
    const expectedSeed = randIntFrom(drawU32(11, 'synth.noise@noise_1/seed/inherit'), 1, 100)
    assert.equal(noiseStep.args.scaleY, expectedScaleY)
    assert.equal(noiseStep.args.seed, expectedSeed)
})

test('coincidental global_* names never share state across 2D and 3D cellular automata or reaction diffusion', () => {
    const { graph: caGraph } = expandNoErrors(
        'search synth, synth3d\ncellularAutomata().cellularAutomata3d().write3d(vol0, geo0)\nsolid().write(o0)\nrender(o0)'
    )
    const ca2dTex = caGraph.passes.find(p => p.effectFunc === 'cellularAutomata').outputs.fragColor
    const ca3dPass = caGraph.passes.find(p => p.effectFunc === 'cellularAutomata3d')
    const ca3dTex = ca3dPass.inputs.stateTex
    assert.ok(ca2dTex.startsWith('global_ca_state_'))
    assert.ok(ca3dTex.startsWith('global_ca_state_'))
    assert.notEqual(ca2dTex, ca3dTex, '2D and 3D cellularAutomata must not share global_ca_state')

    const { graph: rdGraph } = expandNoErrors(
        'search synth, synth3d\nreactionDiffusion().reactionDiffusion3d().write3d(vol0, geo0)\nsolid().write(o0)\nrender(o0)'
    )
    const rd2dPass = rdGraph.passes.find(p => p.effectFunc === 'reactionDiffusion' && p.inputs.bufTex)
    const rd3dPass = rdGraph.passes.find(p => p.effectFunc === 'reactionDiffusion3d')
    assert.ok(rd2dPass.inputs.bufTex.startsWith('global_rd_state_'))
    assert.ok(rd3dPass.inputs.stateTex.startsWith('global_rd_state_'))
    assert.notEqual(rd2dPass.inputs.bufTex, rd3dPass.inputs.stateTex, '2D and 3D reactionDiffusion must not share global_rd_state')
})

test('declared cooperatingGroups isolate behavior/renderer private state while sharing emitter, loop, and mesh state under element identity keys', () => {
    // 1. Particle pipeline: emitter owns global_xyz/vel/rgba; repeated flow, life, and pointsRender own distinct private state.
    const particleDsl = [
        'search synth, points, render',
        'noise()',
        '  .pointsEmit(_id: "emit", stateSize: x128)',
        '  .flow(_id: "f1")',
        '  .flow(_id: "f2")',
        '  .life(_id: "l1")',
        '  .life(_id: "l2")',
        '  .pointsRender(_id: "r1")',
        '  .pointsRender(_id: "r2")',
        '  .write(o0)',
        'render(o0)',
    ].join('\n')
    const { graph: pGraph } = expandNoErrors(particleDsl)
    const emitKey = 'id_emit@render.pointsEmit'
    assert.equal(pGraph.elementKeys.emit.state.global_xyz, `global_xyz_${emitKey}`)
    assert.equal(pGraph.elementKeys.emit.state.global_vel, `global_vel_${emitKey}`)
    assert.equal(pGraph.elementKeys.emit.state.global_rgba, `global_rgba_${emitKey}`)

    // Repeated flows have distinct private base color textures, sized from emitter stateSize.
    assert.equal(pGraph.elementKeys.f1.state.global_flow_base_color, 'global_flow_base_color_id_f1@points.flow')
    assert.equal(pGraph.elementKeys.f2.state.global_flow_base_color, 'global_flow_base_color_id_f2@points.flow')
    assert.equal(pGraph.textureSpecs['global_flow_base_color_id_f1@points.flow'].width.param, `stateSize_${emitKey}`)
    assert.equal(pGraph.textureSpecs['global_flow_base_color_id_f2@points.flow'].width.param, `stateSize_${emitKey}`)
    assert.equal(pGraph.elementKeys.f1.state.global_xyz, undefined, 'behavior must not claim emitter xyz ownership')

    // Repeated life behaviors have distinct private global_life_data, sized from emitter stateSize.
    assert.equal(pGraph.elementKeys.l1.state.global_life_data, 'global_life_data_id_l1@points.life')
    assert.equal(pGraph.elementKeys.l2.state.global_life_data, 'global_life_data_id_l2@points.life')
    assert.equal(pGraph.textureSpecs['global_life_data_id_l1@points.life'].width.param, `stateSize_${emitKey}`)

    // Repeated pointsRender instances have distinct private global_points_trail (screen-sized).
    assert.equal(pGraph.elementKeys.r1.state.global_points_trail, 'global_points_trail_id_r1@render.pointsRender')
    assert.equal(pGraph.elementKeys.r2.state.global_points_trail, 'global_points_trail_id_r2@render.pointsRender')
    assert.equal(pGraph.elementKeys.r1.state.global_xyz, undefined)

    // Host-visible cooperatingBindings identify the emitter owner and reader/writer roles.
    const f1Step = Object.values(pGraph.stepStateKeys).find(r => r.state.global_flow_base_color === 'global_flow_base_color_id_f1@points.flow')
    assert.equal(f1Step.shared.global_xyz.group, 'particles')
    assert.equal(f1Step.shared.global_xyz.role, 'reader-writer')
    assert.equal(f1Step.shared.global_xyz.ownerKey, emitKey)
    assert.equal(f1Step.shared.global_xyz.key, `global_xyz_${emitKey}`)

    // 2. Cooperating group: loopBegin + loopEnd share global_accum under loopEnd's element identity key across edits.
    const { graph: loopGraph1 } = expandNoErrors('search synth, render\nsolid().loopBegin(_id: "lb").loopEnd(_id: "le").write(o0)\nrender(o0)')
    const { graph: loopGraph2 } = expandNoErrors('search synth, render\nnoise().write(o1)\nsolid().loopBegin(_id: "lb").loopEnd(_id: "le").write(o0)\nrender(o0)')
    const loopAccumKey = 'global_accum_id_le@render.loopEnd'
    assert.equal(loopGraph1.elementKeys.le.state.global_accum, loopAccumKey)
    assert.equal(loopGraph2.elementKeys.le.state.global_accum, loopAccumKey)
    assert.equal(loopGraph1.passes.find(p => p.effectFunc === 'loopBegin').inputs.accumTex, loopAccumKey)
    assert.equal(loopGraph2.passes.find(p => p.effectFunc === 'loopBegin').inputs.accumTex, loopAccumKey)

    // 3. Cooperating group: meshLoader + meshRender share global_mesh0_* under meshLoader's element identity key across edits.
    const { graph: meshGraph1 } = expandNoErrors('search synth, render\nsolid().meshLoader(_id: "ml").meshRender(_id: "mr").write(o0)\nrender(o0)')
    const { graph: meshGraph2 } = expandNoErrors('search synth, render\nnoise().write(o1)\nsolid().meshLoader(_id: "ml").meshRender(_id: "mr").write(o0)\nrender(o0)')
    const meshPosKey = 'global_mesh0_positions_id_ml@render.meshLoader'
    assert.equal(meshGraph1.elementKeys.ml.state.global_mesh0_positions, meshPosKey)
    assert.equal(meshGraph2.elementKeys.ml.state.global_mesh0_positions, meshPosKey)
    assert.equal(meshGraph1.passes.find(p => p.effectFunc === 'meshRender' && p.inputs.meshPositions).inputs.meshPositions, meshPosKey)
    assert.equal(meshGraph2.passes.find(p => p.effectFunc === 'meshRender' && p.inputs.meshPositions).inputs.meshPositions, meshPosKey)

    // 4. Across-edit owner preservation for the particle group: inserting an earlier chain,
    // inserting a filter before the emitter, and reordering chains keep emitter and behavior state keys stable.
    const pBase = 'noise().pointsEmit(_id: "em", stateSize: x64).flow(_id: "fl").pointsRender(_id: "pr").write(o0)'
    const pEdits = [
        `search synth, points, render\n${pBase}\nrender(o0)`,
        `search synth, points, render\nnoise().write(o1)\n${pBase}\nrender(o0)`,
        `search synth, filter, points, render\nnoise().invert().pointsEmit(_id: "em", stateSize: x64).flow(_id: "fl").pointsRender(_id: "pr").write(o0)\nrender(o0)`,
        `search synth, points, render\n${pBase}\nnoise().write(o1)\nrender(o0)`,
    ]
    for (const dsl of pEdits) {
        const { graph } = expandNoErrors(dsl)
        assert.equal(graph.elementKeys.em.state.global_xyz, 'global_xyz_id_em@render.pointsEmit')
        assert.equal(graph.elementKeys.em.state.global_vel, 'global_vel_id_em@render.pointsEmit')
        assert.equal(graph.elementKeys.em.state.global_rgba, 'global_rgba_id_em@render.pointsEmit')
        assert.equal(graph.elementKeys.fl.state.global_flow_base_color, 'global_flow_base_color_id_fl@points.flow')
        assert.equal(graph.elementKeys.pr.state.global_points_trail, 'global_points_trail_id_pr@render.pointsRender')
        const flowPass = graph.passes.find(p => p.effectFunc === 'flow' && p.inputs.xyzTex)
        assert.equal(flowPass.inputs.xyzTex, 'global_xyz_id_em@render.pointsEmit')
    }

    // 5. Across-edit owner preservation for an inline starter: inserting chains, filters, or reordering
    // keeps the inline starter's own state texture and zoom scope stable.
    const inlineBase = 'noise().cellularAutomata(_id: "ca", zoom: x4).write(o0)'
    const inlineEdits = [
        `search synth\n${inlineBase}\nrender(o0)`,
        `search synth\nsolid().write(o1)\n${inlineBase}\nrender(o0)`,
        `search synth, filter\nnoise().invert().cellularAutomata(_id: "ca", zoom: x4).write(o0)\nrender(o0)`,
        `search synth\n${inlineBase}\nsolid().write(o1)\nrender(o0)`,
    ]
    for (const dsl of inlineEdits) {
        const { graph } = expandNoErrors(dsl)
        assert.equal(graph.elementKeys.ca.state.global_ca_state, 'global_ca_state_id_ca@synth.cellularAutomata')
        assert.equal(graph.elementKeys.ca.state.zoom, 'zoom_id_ca@synth.cellularAutomata')
    }
})

test('inline 3D starter isolates volumeSize from parent chain and volumeSize_id_ honors device cap and scene atlas pin', () => {
    // Keyed inline 3D starter gets its own volumeSize_id_ scope without touching parent chain's volumeSize.
    const dsl = [
        'search synth, synth3d',
        'noise3d(_id: "outer", volumeSize: x32).noise3d(_id: "inner", volumeSize: x128).write3d(vol0, geo0)',
        'solid().write(o0)',
        'render(o0)',
    ].join('\n')
    const { graph } = expandNoErrors(dsl)
    const outerKey = 'volumeSize_id_outer@synth3d.noise3d'
    const innerKey = 'volumeSize_id_inner@synth3d.noise3d'
    assert.equal(graph.elementKeys.outer.state.volumeSize, outerKey)
    assert.equal(graph.elementKeys.inner.state.volumeSize, innerKey)
    const outerPass = graph.passes.find(p => p.stateId === 'id_outer@synth3d.noise3d')
    const innerPass = graph.passes.find(p => p.stateId === 'id_inner@synth3d.noise3d')
    assert.equal(outerPass.uniforms.volumeSize, 32)
    assert.equal(outerPass.uniforms[outerKey], 32)
    assert.equal(innerPass.uniforms.volumeSize, 128)
    assert.equal(innerPass.uniforms[innerKey], 128)
    assert.equal(innerPass.inheritsVolumeSize, undefined)

    // Device max-texture-size cap clamps volumeSize_id_ just like volumeSize_chain_.
    const pipeline = Object.create(Pipeline.prototype)
    pipeline.backend = { capabilities: { maxTextureSize: 8192 } }
    pipeline.graph = graph
    pipeline.globalUniforms = {}
    assert.equal(pipeline.isVolumeSizeUniform(innerKey), true)
    pipeline.clampGraphVolumeSizes()
    assert.equal(innerPass.uniforms[innerKey], 64, '8192 maxTextureSize clamps 128 -> 64 on volumeSize_id_')
    assert.equal(innerPass.uniforms.volumeSize, 64)
    assert.equal(outerPass.uniforms[outerKey], 32, 'outer 32 stays untouched')

    // Marched-scene volume atlas constraint pins keyed volumeSize_id_ when a scene marches that volume.
    const sceneDsl = [
        'search synth, synth3d',
        'noise3d(_id: "volSrc", volumeSize: x64).write3d(vol0, geo0)',
        'scene(volume(vol0)).write(o0)',
        'render(o0)',
    ].join('\n')
    const sceneCompiled = compileGraph(sceneDsl)
    const volScope = 'volumeSize_id_volSrc@synth3d.noise3d'
    assert.deepEqual(sceneCompiled.sceneVolumeAtlasScopes?.[volScope], { surface: 'vol0', size: 64 })
    const scenePipeline = Object.create(Pipeline.prototype)
    scenePipeline.backend = { maxTextureSize: 16384 }
    scenePipeline.graph = sceneCompiled
    scenePipeline.globalUniforms = {}
    assert.equal(scenePipeline.applySceneVolumeAtlasConstraint(volScope, 128), 64)
})

test('cooperatingGroups validator rejects invalid declarations cleanly', () => {
    const bad = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'BadGroup',
        func: 'badGroup',
        cooperatingGroups: [{ group: 'loop', role: 'bad-role', resources: { notGlobal: 'read' } }],
        passes: { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
    }
    const norm = normalizePortableDefinition(bad)
    assert.equal(norm.definition, null)
    assert.ok(norm.diagnostics.some(d => d.path === 'cooperatingGroups.0.role'))
    assert.ok(norm.diagnostics.some(d => d.path === 'cooperatingGroups.0.resources.notGlobal'))

    const runtimeErrors = validateEffectDefinition({
        name: 'BadGroup',
        namespace: 'render',
        func: 'badGroup',
        cooperatingGroups: [{ group: 'loop', role: 'bad-role', resources: { notGlobal: 'read' } }],
        passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
    })
    assert.ok(runtimeErrors.some(e => /"role" must be one of/.test(e)))
    assert.ok(runtimeErrors.some(e => /must be a global_\* texture name/.test(e)))
})

test('catalog starters check passes with zero expected failures', async () => {
    const report = await checkCatalogStarters(REPO_ROOT)
    const waves = readW25Waves(REPO_ROOT)
    assert.ok(report.checkedEffects.length > 0)
    assert.deepEqual(report.failingEffects, [], JSON.stringify(report.failuresByEffect, null, 2))
    assert.deepEqual(waves.expectedFailures.starters, report.failingEffects)

    const cli = spawnSync(process.execPath, [CHECK_SCRIPT, '--skip-git-check'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
    })
    assert.equal(cli.status, 0, `${cli.stdout}\n${cli.stderr}`)
})

test('inline starter particle-surface seam forwards emitter inline inputs and isolates per-step flags', async () => {
    const renderer = new CanvasRenderer()
    const noopGlsl = '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n'
    const noopWgsl = '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n'

    await renderer.registerPortableEffect({
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'InlineParticleEmitter',
        namespace: 'user',
        func: 'inlineParticleEmitter',
        starter: true,
        textures: {
            global_xyz: { width: 16, height: 16, format: 'rgba16f' },
            global_vel: { width: 16, height: 16, format: 'rgba16f' },
            global_rgba: { width: 16, height: 16, format: 'rgba16f' },
        },
        outputXyz: 'global_xyz',
        outputVel: 'global_vel',
        outputRgba: 'global_rgba',
        cooperatingGroups: [
            {
                group: 'particles',
                role: 'owner',
                resources: {
                    global_xyz: 'write',
                    global_vel: 'write',
                    global_rgba: 'write',
                },
            },
        ],
        globals: {
            heightTex: { type: 'surface', default: 'none', colorModeUniform: 'fieldActive' },
            diffuseTex: { type: 'surface', default: 'none', colorModeUniform: 'diffuseActive' },
        },
        passes: {
            emit: {
                program: 'main',
                inputs: { inputTex: 'inputTex', heightTex: 'heightTex', diffuseTex: 'diffuseTex' },
                outputs: { fragColor: 'outputTex' },
            },
        },
        shaders: { main: { glsl: noopGlsl, wgsl: noopWgsl } },
    })

    await renderer.registerPortableEffect({
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'InlineParticleBehavior',
        namespace: 'user',
        func: 'inlineParticleBehavior',
        starter: true,
        outputXyz: 'global_xyz',
        outputVel: 'global_vel',
        outputRgba: 'global_rgba',
        cooperatingGroups: [
            {
                group: 'particles',
                role: 'reader-writer',
                resources: {
                    global_xyz: 'read-write',
                    global_vel: 'read-write',
                    global_rgba: 'read-write',
                },
            },
        ],
        globals: {
            heightTex: { type: 'surface', default: 'none', colorModeUniform: 'fieldActive' },
            diffuseTex: { type: 'surface', default: 'none', colorModeUniform: 'diffuseActive' },
        },
        passes: {
            step: {
                program: 'main',
                inputs: { inputTex: 'inputTex', heightTex: 'heightTex', diffuseTex: 'diffuseTex' },
                outputs: { fragColor: 'outputTex' },
            },
        },
        shaders: { main: { glsl: noopGlsl, wgsl: noopWgsl } },
    })

    // 1. Inline-bound surface on a particle emitter forwards to downstream behaviors.
    const { graph: fwdGraph } = expandNoErrors(
        'search user, synth, points, render\nnoise().inlineParticleEmitter().flow().pointsRender().write(o0)\nrender(o0)'
    )
    const noiseOut = Object.values(fwdGraph.passes.find(p => p.effectFunc === 'noise').outputs)[0]
    const emitterPass = fwdGraph.passes.find(p => p.effectFunc === 'inlineParticleEmitter')
    const flowAfterEmitter = fwdGraph.passes.find(p => p.effectFunc === 'flow' && p.inputs && 'heightTex' in p.inputs)
    assert.equal(emitterPass.inputs.heightTex, noiseOut)
    assert.equal(emitterPass.uniforms.fieldActive, 1)
    assert.equal(flowAfterEmitter.inputs.heightTex, noiseOut, 'downstream flow inherits emitter inline-bound heightTex')
    assert.equal(flowAfterEmitter.uniforms.fieldActive, 1)
    assert.equal(flowAfterEmitter.uniforms.diffuseActive, 0)

    // 2. Inline-bound surface on a downstream particle member acts as an explicit override
    //    (does not inherit emitter's surface) and keeps fieldActive per-step without leaking.
    const { graph: ovrGraph } = expandNoErrors(
        'search user, synth, points, render\nnoise(seed: 1).write(o1)\nnoise(seed: 2).pointsEmit(heightTex: read(o1)).inlineParticleBehavior().flow().pointsRender().write(o0)\nrender(o0)'
    )
    const ovrBehavior = ovrGraph.passes.find(p => p.effectFunc === 'inlineParticleBehavior')
    const ovrFlow = ovrGraph.passes.find(p => p.effectFunc === 'flow' && p.inputs && 'heightTex' in p.inputs)
    assert.notEqual(ovrBehavior.inputs.heightTex, 'global_o1', 'inline-bound heightTex overrides emitter forwarding')
    assert.equal(ovrBehavior.inlineInputs?.heightTex, ovrBehavior.inputs.heightTex)
    assert.equal(ovrBehavior.uniforms.fieldActive, 1)
    assert.equal(ovrFlow.inputs.heightTex, 'global_o1', 'subsequent flow still inherits emitter heightTex')

    // 3. When emitter leaves heightTex unset (fieldActive = 0), an inline-bound member sets
    //    fieldActive = 1 on its own step only and never leaks fieldActive = 1 to later behaviors.
    const { graph: isoGraph } = expandNoErrors(
        'search user, synth, points, render\nnoise().pointsEmit().inlineParticleBehavior().flow().pointsRender().write(o0)\nrender(o0)'
    )
    const isoBehavior = isoGraph.passes.find(p => p.effectFunc === 'inlineParticleBehavior')
    const isoFlow = isoGraph.passes.find(p => p.effectFunc === 'flow' && p.inputs && 'heightTex' in p.inputs)
    assert.equal(isoBehavior.uniforms.fieldActive, 1)
    assert.equal(isoFlow.uniforms.fieldActive, 0, 'inline member fieldActive must not leak into pipelineUniforms')

    // 4. When heightTex is explicitly authored on an inline particle emitter, the received image
    //    fills the second unset surface (diffuseTex) and forwards it to downstream behaviors.
    const { graph: diffGraph } = expandNoErrors(
        'search user, synth, points, render\nnoise().write(o1)\nsolid(color: #ff0000).inlineParticleEmitter(heightTex: read(o1)).flow().pointsRender().write(o0)\nrender(o0)'
    )
    const redOut = Object.values(diffGraph.passes.find(p => p.effectFunc === 'solid').outputs)[0]
    const diffEmitter = diffGraph.passes.find(p => p.effectFunc === 'inlineParticleEmitter')
    const diffFlow = diffGraph.passes.find(p => p.effectFunc === 'flow' && p.inputs && 'diffuseTex' in p.inputs)
    assert.equal(diffEmitter.inputs.heightTex, 'global_o1')
    assert.equal(diffEmitter.inputs.diffuseTex, redOut)
    assert.equal(diffEmitter.uniforms.fieldActive, 1)
    assert.equal(diffEmitter.uniforms.diffuseActive, 1)
    assert.equal(diffFlow.inputs.heightTex, 'global_o1', 'downstream flow inherits authored emitter heightTex')
    assert.equal(diffFlow.inputs.diffuseTex, redOut, 'downstream flow inherits emitter inline-bound diffuseTex')
    assert.equal(diffFlow.uniforms.fieldActive, 1)
    assert.equal(diffFlow.uniforms.diffuseActive, 1)
})

test('shaders 1 legacy edition preserves 1.x global texture sharing without cooperatingGroups and keeps S005 on inline starters', async () => {
    const renderer = new CanvasRenderer({ canvas: null, width: 64, height: 64 })
    const noopGlsl = '#version 300 es\nprecision highp float;\nuniform sampler2D inputTex;\nout vec4 fragColor;\nvoid main(){ fragColor = texelFetch(inputTex, ivec2(0), 0); }\n'
    const noopWgsl = '@group(0) @binding(0) var inputTex: texture_2d<f32>;\n@fragment fn main(@builtin(position) p: vec4<f32>) -> @location(0) vec4<f32> { return textureLoad(inputTex, vec2<i32>(0), 0); }\n'
    await renderer.registerPortableEffect({
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'LegacyLoopWriter',
        namespace: 'user',
        func: 'legacyLoopWriter',
        textures: { global_legacy_loop: { width: '100%', height: '100%', format: 'rgba16f' } },
        globals: {},
        passes: {
            main: {
                program: 'main',
                inputs: { inputTex: 'inputTex', loopTex: 'global_legacy_loop' },
                outputs: { fragColor: 'outputTex' },
            },
        },
        shaders: { main: { glsl: noopGlsl, wgsl: noopWgsl } },
    })
    await renderer.registerPortableEffect({
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'LegacyLoopReader',
        namespace: 'user',
        func: 'legacyLoopReader',
        globals: {},
        passes: {
            main: {
                program: 'main',
                inputs: { inputTex: 'inputTex' },
                outputs: { fragColor: 'global_legacy_loop' },
            },
        },
        shaders: { main: { glsl: noopGlsl, wgsl: noopWgsl } },
    })

    // On 2.x without cooperatingGroups, matching global_* names stay isolated per node.
    const { graph: g2x } = expandNoErrors(
        'search synth, user\nsolid().legacyLoopWriter().legacyLoopReader().write(o0)\nrender(o0)'
    )
    const w2x = g2x.passes.find(p => p.effectFunc === 'legacyLoopWriter')
    const r2x = g2x.passes.find(p => p.effectFunc === 'legacyLoopReader')
    assert.notEqual(w2x.inputs.loopTex, r2x.outputs.fragColor, '2.x isolates undeclared global_* across effects')

    // Under `shaders 1`, 1.x definitions without cooperatingGroups still share the chain global.
    const { graph: g1x } = expandNoErrors(
        'search synth, user\nshaders 1\nsolid().legacyLoopWriter().legacyLoopReader().write(o0)\nrender(o0)'
    )
    const w1x = g1x.passes.find(p => p.effectFunc === 'legacyLoopWriter')
    const r1x = g1x.passes.find(p => p.effectFunc === 'legacyLoopReader')
    assert.equal(w1x.inputs.loopTex, r1x.outputs.fragColor, 'shaders 1 shares undeclared global_* across cooperating 1.x effects')

    // Under `shaders 1`, inline starters still produce S005 (2.x-only relaxation stays off 1.x).
    const compiled1x = compile('search synth\nshaders 1\nnoise().solid().write(o0)\nrender(o0)')
    assert.ok(compiled1x.diagnostics.some(d => d.code === 'S005'), 'shaders 1 keeps S005 on inline starters')

    // Under `shaders 1`, 1.x particle effects (without cooperatingGroups) keep all
    // particle textures (global_xyz, global_life_data, global_*_base_color) scoped and
    // sized to the emitter's particle pipeline stateSize_<emitter>, avoiding MRT size mismatch.
    await renderer.registerPortableEffect({
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'LegacyPointsEmit',
        namespace: 'user',
        func: 'legacyPointsEmit',
        textures: {
            global_xyz: { width: { param: 'stateSize', default: 256 }, height: { param: 'stateSize', default: 256 }, format: 'rgba16f' },
            global_vel: { width: { param: 'stateSize', default: 256 }, height: { param: 'stateSize', default: 256 }, format: 'rgba16f' },
            global_rgba: { width: { param: 'stateSize', default: 256 }, height: { param: 'stateSize', default: 256 }, format: 'rgba16f' },
        },
        globals: {
            stateSize: { type: 'int', default: 256, uniform: 'stateSize' },
        },
        passes: {
            main: {
                program: 'main',
                inputs: { inputTex: 'inputTex' },
                outputs: { fragColor: 'global_xyz' },
            },
        },
        shaders: { main: { glsl: noopGlsl, wgsl: noopWgsl } },
    })
    await renderer.registerPortableEffect({
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'LegacyPointsBehavior',
        namespace: 'user',
        func: 'legacyPointsBehavior',
        textures: {
            global_life_data: { width: { param: 'stateSize', default: 64 }, height: { param: 'stateSize', default: 64 }, format: 'rgba16f' },
            global_lenia_base_color: { width: { param: 'stateSize', default: 64 }, height: { param: 'stateSize', default: 64 }, format: 'rgba8' },
        },
        globals: {},
        passes: {
            main: {
                program: 'main',
                inputs: { inputTex: 'inputTex', xyzTex: 'global_xyz', dataTex: 'global_life_data', baseColorTex: 'global_lenia_base_color' },
                outputs: { fragColor: 'outputTex' },
            },
        },
        shaders: { main: { glsl: noopGlsl, wgsl: noopWgsl } },
    })

    const { graph: p1x } = expandNoErrors(
        'search synth, user\nshaders 1\nsolid().legacyPointsEmit(stateSize: 256).legacyPointsBehavior().write(o0)\nrender(o0)'
    )
    const emitNode = p1x.passes.find(p => p.effectFunc === 'legacyPointsEmit').id.replace(/_pass_\d+$/, '')
    const expectedStateParam = `stateSize_${emitNode}`
    assert.equal(p1x.textureSpecs[`global_xyz_${emitNode}`]?.width?.param, expectedStateParam)
    assert.equal(p1x.textureSpecs[`global_life_data_${emitNode}`]?.width?.param, expectedStateParam)
    assert.equal(p1x.textureSpecs[`global_lenia_base_color_${emitNode}`]?.width?.param, expectedStateParam)
})

test('legacy 1.x particle, loop, and mesh bundles cooperate on 2.x core without shaders 1 pragma while keeping native 2.x isolation intact', async () => {
    const renderer = new CanvasRenderer()
    const legacyStarters = []
    const cloneAsLegacy1x = async (id, func) => {
        const modPath = path.join(REPO_ROOT, 'shaders/effects', id, 'definition.js')
        const { default: exported } = await import(pathToFileURL(modPath).href)
        const base = typeof exported === 'function' ? new exported() : exported
        const instance = Object.assign(Object.create(Object.getPrototypeOf(base)), base, {
            name: func,
            func,
        })
        delete instance.cooperatingGroups
        delete instance.tiling
        delete instance.tilingReason
        delete instance.samplingRadius
        delete instance.loopLevel
        delete instance.format
        const [namespace] = id.split('/')
        instance.namespace = namespace
        const choices = renderer.registerEffectWithRuntime({ namespace, name: func, instance })
        if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
        if (isStarterEffect({ instance })) legacyStarters.push(`${namespace}.${func}`)
        return instance
    }

    await cloneAsLegacy1x('render/pointsEmit', 'legacyEmit1x')
    await cloneAsLegacy1x('points/flow', 'legacyFlow1x')
    await cloneAsLegacy1x('render/pointsRender', 'legacyRender1x')
    await cloneAsLegacy1x('render/loopBegin', 'legacyLoopBegin1x')
    await cloneAsLegacy1x('render/loopEnd', 'legacyLoopEnd1x')
    await cloneAsLegacy1x('render/meshLoader', 'legacyMeshLoader1x')
    await cloneAsLegacy1x('render/meshRender', 'legacyMeshRender1x')

    // Native 2.x definitions (carrying `tiling`) without `cooperatingGroups` must stay isolated.
    const nativeNoGroups = await cloneAsLegacy1x('points/flow', 'nativeFlowNoGroups2x')
    nativeNoGroups.tiling = 'none'
    const nativeLoopEndNoGroups = await cloneAsLegacy1x('render/loopEnd', 'nativeLoopEndNoGroups2x')
    nativeLoopEndNoGroups.tiling = 'none'

    // User-namespace effects without `cooperatingGroups` must stay isolated.
    const userLoopEnd = await cloneAsLegacy1x('render/loopEnd', 'userLoopEndNoGroups')
    userLoopEnd.namespace = 'user'
    renderer.registerEffectWithRuntime({ namespace: 'user', name: 'userLoopEndNoGroups', instance: userLoopEnd })

    registerStarterOps(legacyStarters)

    // 1. Legacy 1.x particle chain without `shaders 1` pragma shares emitter xyz/vel/rgba and isolates private state.
    const { graph: pGraph } = expandNoErrors([
        'search synth, points, render',
        'solid()',
        '  .legacyEmit1x(_id: "e1", stateSize: x128)',
        '  .legacyFlow1x(_id: "f1")',
        '  .legacyFlow1x(_id: "f2")',
        '  .legacyRender1x(_id: "r1")',
        '  .legacyRender1x(_id: "r2")',
        '  .write(o0)',
        'render(o0)',
    ].join('\n'))
    const emitKey = 'id_e1@render.legacyEmit1x'
    const expectedXyz = `global_xyz_${emitKey}`
    const emitPass = pGraph.passes.find(p => p.effectFunc === 'legacyEmit1x' && p.outputs?.outXYZ)
    const flowPasses = pGraph.passes.filter(p => p.effectFunc === 'legacyFlow1x' && p.inputs?.xyzTex)
    const renderPasses = pGraph.passes.filter(p => p.effectFunc === 'legacyRender1x' && p.inputs?.xyzTex)
    assert.equal(emitPass.outputs.outXYZ, expectedXyz)
    assert.equal(flowPasses.length, 2)
    for (const pass of flowPasses) {
        assert.equal(pass.inputs.xyzTex, expectedXyz)
        assert.equal(pass.outputs.outXYZ, expectedXyz)
    }
    assert.ok(renderPasses.length >= 2)
    for (const pass of renderPasses) {
        assert.equal(pass.inputs.xyzTex, expectedXyz)
    }
    assert.equal(pGraph.elementKeys.f1.state.global_flow_base_color, 'global_flow_base_color_id_f1@points.legacyFlow1x')
    assert.equal(pGraph.elementKeys.f2.state.global_flow_base_color, 'global_flow_base_color_id_f2@points.legacyFlow1x')
    assert.equal(pGraph.elementKeys.r1.state.global_points_trail, 'global_points_trail_id_r1@render.legacyRender1x')
    assert.equal(pGraph.elementKeys.r2.state.global_points_trail, 'global_points_trail_id_r2@render.legacyRender1x')

    // 2. Legacy 1.x loopBegin + loopEnd without `shaders 1` pragma share global_accum.
    const { graph: lGraph } = expandNoErrors(
        'search synth, render\nsolid().legacyLoopBegin1x().legacyLoopEnd1x().write(o0)\nrender(o0)'
    )
    const loopBegin = lGraph.passes.find(p => p.effectFunc === 'legacyLoopBegin1x' && p.inputs?.accumTex)
    const loopEnd = lGraph.passes.find(p => p.effectFunc === 'legacyLoopEnd1x' && p.outputs?.fragColor?.startsWith('global_accum'))
    assert.equal(loopBegin.inputs.accumTex, 'global_accum_chain_0')
    assert.equal(loopEnd.outputs.fragColor, 'global_accum_chain_0')

    // 3. Legacy 1.x meshLoader + meshRender without `shaders 1` pragma share mesh buffers.
    const { graph: mGraph } = expandNoErrors(
        'search render\nlegacyMeshLoader1x().legacyMeshRender1x().write(o0)\nrender(o0)'
    )
    const meshLoader = mGraph.passes.find(p => p.effectFunc === 'legacyMeshLoader1x' && p.inputs?.positionsTex)
    const meshRender = mGraph.passes.find(p => p.effectFunc === 'legacyMeshRender1x' && p.inputs?.meshPositions)
    assert.equal(meshLoader.inputs.positionsTex, 'global_mesh0_positions_chain_0')
    assert.equal(meshLoader.inputs.normalsTex, 'global_mesh0_normals_chain_0')
    assert.equal(meshRender.inputs.meshPositions, meshLoader.inputs.positionsTex)
    assert.equal(meshRender.inputs.meshNormals, meshLoader.inputs.normalsTex)

    // 4. Native 2.x definitions (with `tiling`) and user effects lacking `cooperatingGroups` remain isolated.
    const { graph: isoParticles } = expandNoErrors(
        'search synth, points, render\nsolid().legacyEmit1x(_id: "e2").nativeFlowNoGroups2x().write(o0)\nrender(o0)'
    )
    const nativeFlowPass = isoParticles.passes.find(p => p.effectFunc === 'nativeFlowNoGroups2x' && p.inputs?.xyzTex)
    assert.notEqual(nativeFlowPass.inputs.xyzTex, 'global_xyz_id_e2@render.legacyEmit1x')

    const { graph: isoLoop } = expandNoErrors(
        'search synth, render\nsolid().legacyLoopBegin1x().nativeLoopEndNoGroups2x().write(o0)\nrender(o0)'
    )
    const isoLoopBegin = isoLoop.passes.find(p => p.effectFunc === 'legacyLoopBegin1x' && p.inputs?.accumTex)
    const isoLoopEnd = isoLoop.passes.find(p => p.effectFunc === 'nativeLoopEndNoGroups2x' && p.outputs?.fragColor?.startsWith('global_accum'))
    assert.notEqual(isoLoopEnd.outputs.fragColor, isoLoopBegin.inputs.accumTex)

    const { graph: isoUserLoop } = expandNoErrors(
        'search synth, render, user\nsolid().legacyLoopBegin1x().userLoopEndNoGroups().write(o0)\nrender(o0)'
    )
    const isoUserBegin = isoUserLoop.passes.find(p => p.effectFunc === 'legacyLoopBegin1x' && p.inputs?.accumTex)
    const isoUserEnd = isoUserLoop.passes.find(p => p.effectFunc === 'userLoopEndNoGroups' && p.outputs?.fragColor?.startsWith('global_accum'))
    assert.notEqual(isoUserEnd.outputs.fragColor, isoUserBegin.inputs.accumTex)
})
