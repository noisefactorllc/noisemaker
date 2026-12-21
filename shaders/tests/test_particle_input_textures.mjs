#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { UIController } from '../../demo/shaders/lib/demo-ui.js'
import { compile, compileGraph, unparse, getEffect, registerEffect, registerOp, registerStarterOps, mergeIntoEnums, stdEnums } from '../src/index.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { analyzeLiveness } from '../src/runtime/resources.js'
import { checkCatalogParticles, checkDownstreamParticleStateSize, checkPointsEmitDefinition } from '../../scripts/check-w25-particles.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

mergeIntoEnums(stdEnums)

async function load(namespace, name, starter = false) {
    const effect = (await import(`../effects/${namespace}/${name}/definition.js`)).default
    for (const key of [effect.func, `${namespace}.${effect.func}`, `${namespace}/${name}`]) registerEffect(key, effect)
    const choices = {}
    const args = Object.entries(effect.globals || {}).map(([key, spec]) => {
        const enumPath = spec.choices ? `${namespace}.${effect.func}.${key}` : spec.enum || spec.enumPath
        if (spec.choices) choices[key] = Object.fromEntries(Object.entries(spec.choices)
            .filter(([choice]) => !choice.endsWith(':'))
            .map(([choice, value]) => [choice, { type: 'Number', value }]))
        return { name: key, type: spec.type === 'vec4' ? 'color' : spec.type, default: spec.default,
            enum: enumPath, enumPath, min: spec.min, max: spec.max, uniform: spec.uniform,
            choices: spec.choices }
    })
    registerOp(`${namespace}.${effect.func}`, { name: effect.func, args })
    if (starter) registerStarterOps([`${namespace}.${effect.func}`])
    mergeIntoEnums({ [namespace]: { [effect.func]: choices } })
}

await load('synth', 'solid', true)
await load('synth', 'noise', true)
await load('synth', 'perlin', true)
await load('synth', 'polygon', true)
await load('render', 'pointsEmit')
await load('render', 'pointsRender')
await load('render', 'pointsBillboardRender')
for (const name of ['heightGrid', 'flow', 'hydraulic', 'dla', 'physarum', 'life',
    'flock', 'physical', 'attractor', 'buddhabrot', 'lenia']) {
    await load('points', name)
}

function agentPass(effect, params = '') {
    const prefix = params ? 'noise(seed: 1).write(o1)\n' : ''
    const dsl = `search synth, render, points\n${prefix}noise(seed: 2).pointsEmit().${effect}(${params}).write(o0)\nrender(o0)`
    const graph = compileGraph(dsl)
    const agentProgram = effect === 'lenia' ? '_agentField' : '_agent'
    const agent = graph.passes.find(pass => pass.effectFunc === effect && pass.program.endsWith(agentProgram))
    assert.ok(agent, `${effect}: agent pass exists`)
    return { graph, agent }
}

test('the billboard demo samples its polygon sprite on the rendered particle pass', () => {
    const instance = getEffect('render/pointsBillboardRender')
    const ui = Object.create(UIController.prototype)
    const graph = compileGraph(ui.buildDslSource({ namespace: 'render', instance }))
    assert.equal(graph.renderSurface, 'o1')
    const deposits = graph.passes.filter(p => p.effectFunc === 'pointsBillboardRender' && p.program.includes('_deposit'))
    assert.ok(deposits.length > 0)
    for (const pass of deposits) {
        assert.equal(pass.inputs.spriteTex, 'global_o0')
        assert.equal(pass.uniforms.shapeMode, instance.globals.shapeMode.choices.texture)
    }
})

test('heightGrid uses the chained input for both omitted surfaces', () => {
    const { agent } = agentPass('heightGrid')
    assert.equal(agent.inputs.heightTex, 'node_1_out')
    assert.equal(agent.inputs.diffuseTex, 'node_1_out')
})

test('heightGrid resolves each optional surface independently', () => {
    const heightOnly = agentPass('heightGrid', 'heightTex: read(o1)').agent
    assert.equal(heightOnly.inputs.heightTex, 'global_o1')
    assert.equal(heightOnly.inputs.diffuseTex, 'node_3_out')
    const diffuseOnly = agentPass('heightGrid', 'diffuseTex: read(o1)').agent
    assert.equal(diffuseOnly.inputs.heightTex, 'node_3_out')
    assert.equal(diffuseOnly.inputs.diffuseTex, 'global_o1')
})

for (const [effect, surface] of [
    ['flow', 'heightTex'],
    ['hydraulic', 'heightTex'],
    ['dla', 'heightTex'],
    ['physarum', 'heightTex']
]) {
    test(`${effect} defaults its movement field to the chained input`, () => {
        const { agent } = agentPass(effect)
        assert.equal(agent.inputs.inputTex, 'node_1_out')
        assert.equal(agent.uniforms.fieldActive, 0)
    })
    test(`${effect} takes an independent ${surface} surface without changing the 2D chain`, () => {
        const { graph, agent } = agentPass(effect, `${surface}: read(o1)`)
        assert.equal(agent.inputs.inputTex, 'node_3_out')
        assert.equal(agent.inputs[surface], 'global_o1')
        assert.equal(agent.uniforms.fieldActive, 1)
        const passthrough = graph.passes.find(pass => pass.effectFunc === effect &&
            pass.program.endsWith('_passthrough') && pass.outputs.fragColor?.startsWith('node_'))
        assert.equal(passthrough.inputs.inputTex, 'node_3_out')
    })
    test(`${effect} none preserves its original movement field`, () => {
        const { agent } = agentPass(effect, `${surface}: none`)
        assert.equal(agent.inputs.inputTex, 'node_3_out')
        assert.equal(agent.uniforms.fieldActive, 0)
    })
}

test('life keeps each agent birth color in a pipeline-sized memory and takes an independent diffuse surface', () => {
    const def = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/points/life/definition.json'), 'utf8'))
    assert.equal(def.globals.diffuseTex.unset, 'own')

    const { graph, agent } = agentPass('life')
    const basePass = graph.passes.find(pass => pass.effectFunc === 'life' && pass.program.endsWith('_baseColor'))
    assert.ok(basePass, 'life: baseColor pass exists')
    assert.equal(basePass.inputs.inputTex, 'node_1_out')
    assert.equal(basePass.inputs.baseColorTex, basePass.outputs.fragColor)
    assert.match(basePass.outputs.fragColor, /^global_life_base_color_chain_\d+$/)
    assert.equal(agent.inputs.baseColorTex, basePass.outputs.fragColor)
    assert.equal(agent.inputs.inputTex, undefined)
    assert.equal(agent.uniforms.diffuseActive, 0)

    const withDiffuse = agentPass('life', 'diffuseTex: read(o1)')
    assert.equal(withDiffuse.agent.inputs.diffuseTex, 'global_o1')
    assert.equal(withDiffuse.agent.uniforms.diffuseActive, 1)

    const waves = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/w25/waves.json'), 'utf8'))
    if (waves.through === null) {
        assert.ok(waves.awaiting.includes('points/life'), 'points/life is in awaiting for boundary pin recording')
    }
})

for (const effect of ['flow', 'hydraulic', 'dla', 'physarum', 'life',
    'flock', 'physical', 'attractor', 'buddhabrot', 'lenia']) {
    test(`${effect} keeps its existing color when diffuse is omitted or none`, () => {
        const omitted = agentPass(effect).agent
        const none = agentPass(effect, 'diffuseTex: none').agent
        assert.equal(omitted.uniforms.diffuseActive, 0)
        assert.equal(none.uniforms.diffuseActive, 0)
    })
    test(`${effect} accepts an independent diffuse surface`, () => {
        const { agent } = agentPass(effect, 'diffuseTex: read(o1)')
        assert.equal(agent.inputs.diffuseTex, 'global_o1')
        assert.equal(agent.uniforms.diffuseActive, 1)
    })
}

test('pointsEmit defaults particle color to the chained input', () => {
    const graph = compileGraph('search synth, render\nsolid(color: #00ff00).pointsEmit().write(o0)\nrender(o0)')
    const init = graph.passes.find(pass => pass.effectFunc === 'pointsEmit' && pass.program.endsWith('_init'))
    assert.equal(init.inputs.inputTex, 'node_0_out')
})

for (const effect of ['flow', 'hydraulic', 'dla', 'physarum', 'flock', 'physical', 'attractor', 'buddhabrot', 'lenia']) {
    test(`${effect} keeps each agent's own color in a pipeline-sized memory`, () => {
        const { agent } = agentPass(effect)
        assert.equal(agent.inputs.baseColorTex, agent.outputs.outBaseColor)
        assert.match(agent.outputs.outBaseColor, new RegExp(`^global_${effect}_base_color_chain_\\d+$`))
        assert.doesNotMatch(agent.scopedParams?.stateSize ?? '', /_node_/, 'the memory reads the pipeline stateSize and never writes it')
    })
}

test('every particle behavior lists its height map before its diffuse map, as heightGrid does', async () => {
    for (const name of ['heightGrid', 'flow', 'hydraulic', 'dla', 'physarum', 'life',
        'flock', 'physical', 'attractor', 'buddhabrot', 'lenia']) {
        const effect = (await import(`../effects/points/${name}/definition.js`)).default
        const keys = Object.keys(effect.globals)
        if (!keys.includes('heightTex') || !keys.includes('diffuseTex')) continue
        assert.ok(keys.indexOf('heightTex') < keys.indexOf('diffuseTex'), `${name}: heightTex before diffuseTex`)
    }
})

// --- Particle surfaces on render/pointsEmit ---

function emitterPass(effect = '', { emitterParams = '', behaviorParams = '', renderer = 'pointsRender', subchain = false } = {}) {
    const setup = 'noise(seed: 1).write(o1)\nsolid(color: #0000ff).write(o2)\n'
    const body = `.pointsEmit(${emitterParams})${effect ? `.${effect}(${behaviorParams})` : ''}${renderer ? `.${renderer}()` : ''}`
    const chain = subchain
        ? `noise(seed: 2).subchain(name: "particles", id: "p0") { ${body} }.write(o0)`
        : `noise(seed: 2)${body}.write(o0)`
    const graph = compileGraph(`search synth, render, points\n${setup}${chain}\nrender(o0)`)
    const init = graph.passes.find((p) => p.effectFunc === 'pointsEmit' && p.program.endsWith('_init'))
    const agentSuffix = effect === 'lenia' ? '_agentField' : '_agent'
    const agent = effect ? graph.passes.find((p) => p.effectFunc === effect && p.program.endsWith(agentSuffix)) : null
    return { graph, init, agent }
}

test('pointsEmit declares heightTex before diffuseTex with surface metadata and unset chain', async () => {
    const def = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/render/pointsEmit/definition.json'), 'utf8'))
    assert.deepEqual(checkPointsEmitDefinition(def), [])
    const keys = Object.keys(def.globals)
    assert.ok(keys.indexOf('heightTex') < keys.indexOf('diffuseTex'))
    assert.equal(def.globals.heightTex.unset, 'chain')
    assert.equal(def.globals.diffuseTex.unset, 'chain')
    assert.equal(def.globals.heightTex.ui.category, 'input')
    assert.equal(def.globals.heightTex.ui.control, 'surface')
    assert.equal(def.globals.diffuseTex.ui.category, 'input')
    assert.equal(def.globals.diffuseTex.ui.control, 'surface')
})

test('pointsEmit(diffuseTex:) reaches pointsRender and pointsBillboardRender directly without a behavior', () => {
    for (const renderer of ['pointsRender', 'pointsBillboardRender']) {
        const { graph, init } = emitterPass('', { emitterParams: 'diffuseTex: read(o1)', renderer })
        assert.equal(init.inputs.diffuseTex, 'global_o1')
        assert.equal(init.uniforms.diffuseActive, 1)
        const deposit = graph.passes.find((p) => p.effectFunc === renderer && p.program.includes('_deposit'))
        assert.equal(deposit.inputs.rgbaTex, init.outputs.outRGBA)

        const unset = emitterPass('', { renderer })
        assert.equal(unset.init.uniforms.diffuseActive, 0)
        assert.equal(unset.init.inputs.diffuseTex, 'none')
        assert.ok(unset.init.inputs.inputTex.startsWith('node_'))
    }
})

for (const effect of ['heightGrid', 'flow', 'hydraulic', 'dla', 'physarum']) {
    test(`pointsEmit(heightTex:) alone reaches ${effect} and unset falls back to chained input`, () => {
        const { agent } = emitterPass(effect, { emitterParams: 'heightTex: read(o1)' })
        assert.equal(agent.inputs.heightTex, 'global_o1')
        if (effect === 'heightGrid') {
            assert.ok(agent.inputs.diffuseTex.startsWith('node_'))
        } else {
            assert.equal(agent.uniforms.fieldActive, 1)
            assert.equal(agent.uniforms.diffuseActive, 0)
        }

        const unset = emitterPass(effect).agent
        if (effect === 'heightGrid') {
            assert.ok(unset.inputs.heightTex.startsWith('node_'))
            assert.ok(unset.inputs.diffuseTex.startsWith('node_'))
        } else {
            assert.equal(unset.uniforms.fieldActive, 0)
            assert.equal(unset.uniforms.diffuseActive, 0)
        }
    })
}

for (const effect of ['heightGrid', 'flow', 'hydraulic', 'dla', 'physarum', 'life',
    'flock', 'physical', 'attractor', 'buddhabrot', 'lenia']) {
    test(`pointsEmit(diffuseTex:) alone reaches ${effect} downstream`, () => {
        const { agent } = emitterPass(effect, { emitterParams: 'diffuseTex: read(o2)' })
        assert.equal(agent.inputs.diffuseTex, 'global_o2')
        if (effect !== 'heightGrid') {
            assert.equal(agent.uniforms.diffuseActive, 1)
        }
    })
}

test('pointsEmit surfaces forward through subchains, skipped behaviors, and multi-behavior chains', () => {
    const graph = compileGraph([
        'search synth, render, points',
        'noise(seed: 1).write(o1)',
        'solid(color: #0000ff).write(o2)',
        'noise(seed: 2).subchain(name: "p", id: "s0") {',
        '  .pointsEmit(heightTex: read(o1), diffuseTex: read(o2))',
        '  .life(_skip: true)',
        '  .flow()',
        '  .flock()',
        '  .pointsRender()',
        '  .pointsBillboardRender()',
        '}.write(o0)',
        'render(o0)',
    ].join('\n'))
    const flowAgent = graph.passes.find((p) => p.effectFunc === 'flow' && p.program.endsWith('_agent'))
    const flockAgent = graph.passes.find((p) => p.effectFunc === 'flock' && p.program.endsWith('_agent'))
    assert.equal(flowAgent.inputs.heightTex, 'global_o1')
    assert.equal(flowAgent.inputs.diffuseTex, 'global_o2')
    assert.equal(flowAgent.uniforms.fieldActive, 1)
    assert.equal(flowAgent.uniforms.diffuseActive, 1)
    assert.equal(flockAgent.inputs.diffuseTex, 'global_o2')
    assert.equal(flockAgent.uniforms.diffuseActive, 1)
})

test('behavior-side override stays local and does not clobber emitter surfaces for later behaviors', () => {
    const graph = compileGraph([
        'search synth, render, points',
        'solid(color: #ff0000).write(o1)',
        'solid(color: #0000ff).write(o2)',
        'noise(seed: 1).pointsEmit(diffuseTex: read(o1)).flow(diffuseTex: read(o2)).flock().write(o0)',
        'render(o0)',
    ].join('\n'))
    const flowAgent = graph.passes.find((p) => p.effectFunc === 'flow' && p.program.endsWith('_agent'))
    const flockAgent = graph.passes.find((p) => p.effectFunc === 'flock' && p.program.endsWith('_agent'))
    assert.equal(flowAgent.inputs.diffuseTex, 'global_o2')
    assert.equal(flowAgent.uniforms.diffuseActive, 1)
    assert.equal(flockAgent.inputs.diffuseTex, 'global_o1')
    assert.equal(flockAgent.uniforms.diffuseActive, 1)

    const cleared = compileGraph([
        'search synth, render, points',
        'solid(color: #ff0000).write(o1)',
        'noise(seed: 1).pointsEmit(diffuseTex: read(o1)).flow(diffuseTex: none).flock().write(o0)',
        'render(o0)',
    ].join('\n'))
    const flowNone = cleared.passes.find((p) => p.effectFunc === 'flow' && p.program.endsWith('_agent'))
    const flockInherited = cleared.passes.find((p) => p.effectFunc === 'flock' && p.program.endsWith('_agent'))
    assert.equal(flowNone.uniforms.diffuseActive, 0)
    assert.equal(flockInherited.inputs.diffuseTex, 'global_o1')
    assert.equal(flockInherited.uniforms.diffuseActive, 1)
})

function particleMaps(source) {
    const graph = compileGraph(source)
    return ['flow', 'hydraulic'].map(effect => {
        const pass = graph.passes.find(p => p.effectFunc === effect && p.program.endsWith('_agent'))
        return [pass.inputs.heightTex, pass.inputs.diffuseTex, pass.uniforms.fieldActive, pass.uniforms.diffuseActive]
    })
}

function particleProgram(flow, part = '') {
    return [
        'search synth, render, points',
        part,
        'noise(seed: 1).write(o1)',
        'noise(seed: 2).write(o2)',
        'noise(seed: 3).pointsEmit(heightTex: read(o1), diffuseTex: read(o1))',
        `  .${flow}.hydraulic().pointsRender().write(o0)`,
        'render(o0)'
    ].join('\n')
}

const emitterMaps = ['global_o1', 'global_o1', 1, 1]
const mapCases = [
    { arg: '', input: 'global_o1', active: 1 },
    { arg: 'read(o2)', input: 'global_o2', active: 1 },
    { arg: 'none', input: 'none', active: 0 }
]
for (const height of mapCases) {
    for (const diffuse of mapCases) {
        const args = [height.arg && `heightTex: ${height.arg}`, diffuse.arg && `diffuseTex: ${diffuse.arg}`]
            .filter(Boolean).join(', ')
        test(`particle map round trip keeps flow(${args}) local to the behavior`, () => {
            const source = particleProgram(`flow(${args})`)
            const expected = [[height.input, diffuse.input, height.active, diffuse.active], emitterMaps]
            assert.deepEqual(particleMaps(source), expected)
            const saved = unparse(compile(source))
            assert.deepEqual(particleMaps(saved), expected)
        })
    }
}

test('copying the schema defaults during a save leaves omitted particle maps inherited', () => {
    const compiled = compile(particleProgram('flow()'))
    const index = compiled.plans.flatMap(p => p.chain).findIndex(step => step.op === 'points.flow')
    assert.ok(index >= 0)
    const saved = unparse(compiled, { [index]: { heightTex: 'none', diffuseTex: 'none' } }, { getEffectDef: getEffect })
    assert.deepEqual(particleMaps(saved), [emitterMaps, emitterMaps])
})

for (const inPart of [false, true]) {
    test(`particle map edit to none survives saving ${inPart ? 'a part' : 'a chain'}`, () => {
        const flow = 'flow(heightTex: read(o2), diffuseTex: read(o2))'
        const source = inPart ? particleProgram('use(move)', `part move {\n    .${flow}\n}`) : particleProgram(flow)
        const compiled = compile(source)
        const index = compiled.plans.flatMap(p => p.chain).findIndex(step => step.op === 'points.flow')
        assert.ok(index >= 0)
        const saved = unparse(compiled, { [index]: { heightTex: 'none' } }, { getEffectDef: getEffect })
        assert.deepEqual(particleMaps(saved), [['none', 'global_o2', 0, 1], emitterMaps])
    })
}

test('inline emitter surface subchains stay live through downstream consumers and never become emitter state', () => {
    const graph = compileGraph(
        'search synth, render, points\nnoise(seed: 2).pointsEmit(_id: "em", heightTex: noise(seed: 1), diffuseTex: solid(color: #ff0000)).flow().flock().pointsRender().write(o0)\nrender(o0)'
    )
    const flowIdx = graph.passes.findIndex((p) => p.effectFunc === 'flow' && p.program.endsWith('_agent'))
    const flockIdx = graph.passes.findIndex((p) => p.effectFunc === 'flock' && p.program.endsWith('_agent'))
    const flowPass = graph.passes[flowIdx]
    const flockPass = graph.passes[flockIdx]
    const liveness = analyzeLiveness(graph.passes)

    assert.ok(flowPass.inputs.heightTex.startsWith('node_'))
    assert.ok(flowPass.inputs.diffuseTex.startsWith('node_'))
    assert.equal(flockPass.inputs.diffuseTex, flowPass.inputs.diffuseTex)
    assert.ok(liveness.get(flowPass.inputs.heightTex).end >= flowIdx)
    assert.ok(liveness.get(flowPass.inputs.diffuseTex).end >= flockIdx)

    const ownedByEmitter = Object.values(graph.elementKeys.em.state)
    assert.equal(ownedByEmitter.includes(flowPass.inputs.heightTex), false)
    assert.equal(ownedByEmitter.includes(flowPass.inputs.diffuseTex), false)
})

test('catch-up can discard unobserved particle draws but preserves motion, animated history and feedback', () => {
    for (const renderer of ['pointsRender', 'pointsBillboardRender']) {
        const run = (behavior, intensity, attrition = 0, extra = '') => {
            const graph = compileGraph([
                'search synth, render, points',
                'noise(seed: 2).pointsEmit(attrition: ' + attrition + ').' + behavior +
                    '.' + renderer + '(intensity: ' + intensity + ')' + extra + '.write(o0)',
                'render(o0)'
            ].join('\n'))
            const pipeline = Object.assign(Object.create(Pipeline.prototype), { graph, globalUniforms: {} })
            const simulation = pipeline.analyzeSimulation()
            const steps = []
            pipeline.swapPhaseSurfaces = () => null
            pipeline.clock = { stepTime: i => i / 600 }
            pipeline.executeGraphPass = pass => { steps.push(pass.effectFunc); return 1 }
            const plan = { simulation, result: { steps: [1, 2, 3] }, passes: graph.passes, stepSize: 1 / 60, firstFrame: 1 }
            for (const index of [0, 1, 2]) pipeline._runSimulationStep(plan, index + 1, index)
            if (simulation.particleDraw && intensity === 0) {
                const { decay } = simulation.particleDraw
                const values = []
                pipeline.executeGraphPass = pass => {
                    if (pass.program === decay.program) values.push(pass.uniforms.intensity)
                    return 1
                }
                pipeline._runSimulationStep(plan, 4, 0)
                pipeline._runSimulationStep(plan, 5, 1)
                decay.uniforms.intensity = 70
                pipeline._runSimulationStep(plan, 6, 2)
                pipeline._runSimulationStep(plan, 7, 0)
                assert.deepEqual(values, [0, 70], 'new trail persistence starts with the next render')
            }
            return name => steps.filter(s => s === name).length
        }
        const grid = run('heightGrid()', 0)
        const moving = run('flock()', 0)
        assert.ok(grid(renderer) > 0)
        assert.equal(grid('heightGrid'), 2)
        assert.equal(moving('flock'), 3)
        assert.equal(moving(renderer), grid(renderer))
        assert.equal(run('heightGrid()', 0, 1)('heightGrid'), 3)
        assert.equal(run('heightGrid()', 20)(renderer), grid(renderer) * 3)
        assert.equal(run('flow()', 'osc(min: 0, max: 1)')(renderer), grid(renderer) * 3)
        const feedback = '.pointsEmit().physical()'
        assert.equal(run('heightGrid()', 0, 0, feedback)(renderer), run('heightGrid()', 20, 0, feedback)(renderer))
    }
})

test('paced height grid queues only the seed and final draws when trail persistence is zero', async () => {
    const graph = compileGraph('search synth, render, points\nnoise(seed: 3).pointsEmit().heightGrid().pointsBillboardRender(intensity: 0).write(o0)\nrender(o0)')
    let submissions = 0, ticks = 0, completions = 0
    const pipeline = Object.assign(Object.create(Pipeline.prototype), {
        graph, globalUniforms: {}, clock: { stepTime: i => i / 600 },
        swapPhaseSurfaces: () => { ticks++ },
        executeGraphPass: () => 1, getFrameState: () => ({}), _flushPendingAsyncUploads() {},
        backend: {
            beginFrame() { submissions++ },
            endFrame() {},
            waitForSubmittedWork: async () => { completions++ }
        }
    })
    const simulation = pipeline.analyzeSimulation()
    const plan = { simulation, result: { steps: [1, 2, 3, 4, 5, 6] }, passes: graph.passes, stepSize: 1 / 60, firstFrame: 1 }
    await pipeline._runPacedSteps(plan)
    assert.equal(ticks, 6)
    assert.equal(submissions, 2)
    assert.equal(completions, 1, 'an empty tick adds no queue barrier')
    simulation.particleDraw.decay.uniforms.intensity = 50
    submissions = ticks = 0
    await pipeline._runPacedSteps(plan)
    assert.equal(ticks, 6)
    assert.equal(submissions, 6)
})

test('a force modifier only integrates fresh velocity once per emitter step', () => {
    const graph = compileGraph([
        'search synth, points, render',
        'noise(seed: 2).pointsEmit(depth: 0.8).flow().physical().physical().pointsRender()',
        ' .pointsEmit(depth: 0.6).physical().pointsRender().write(o0)',
        'render(o0)'
    ].join('\n'))
    const forces = graph.passes.filter(p => p.effectFunc === 'physical' && p.outputs.outXYZ)
    assert.deepEqual(forces.map(p => p.uniforms.particleAdvanced), [1, 1, 0])
})

test('live emission depth follows its owner through behavior, sort and draw without crossing emitters', () => {
    const graph = compileGraph([
        'search synth, points, render',
        'noise(seed: 2).pointsEmit(depth: 0.7).flow().flock().pointsBillboardRender(viewMode: perspective, blendMode: alpha)',
        ' .pointsEmit().physical().pointsRender().write(o0)',
        'render(o0)'
    ].join('\n'))
    const emitters = graph.passes.filter(p => p.effectFunc === 'pointsEmit' && p.outputs.outXYZ)
    assert.equal(emitters.length, 2)
    const groups = emitters.map((emitter, i) => graph.passes.filter(p =>
        p.stepIndex >= emitter.stepIndex && p.stepIndex < (emitters[i + 1]?.stepIndex ?? Infinity) && p.effectFunc))
    const verify = expected => groups.forEach((passes, i) => {
        for (const p of passes) assert.equal(p.uniforms.particleDepth, expected[i], p.program)
    })
    verify([0.7, 0])
    for (const [i, value] of [[0, 0.4], [1, 0.8]]) {
        const owner = emitters[i]
        owner.uniforms.particleDepth = value
        const scoped = owner.scopedParams?.particleDepth
        assert.ok(scoped)
        Pipeline.prototype.broadcastChainScopedParam.call({ graph }, owner, 'particleDepth', scoped)
        verify([0.4, i === 0 ? 0 : 0.8])
    }
})

test('DLA reset follows only the owning emitter through solvers with a local reset', () => {
    const graph = compileGraph([
        'search synth, points, render',
        'noise(seed: 2).pointsEmit(resetState: true).physarum(resetState: false).dla().pointsRender()',
        ' .pointsEmit().dla().pointsRender().write(o0)',
        'render(o0)'
    ].join('\n'))
    const emitters = graph.passes.filter(p => p.effectFunc === 'pointsEmit' && p.outputs.outXYZ)
    const prepare = graph.passes.filter(p => p.effectFunc === 'dla' && p.program.endsWith('_prepare'))
    const local = graph.passes.find(p => p.effectFunc === 'physarum' && p.outputs.outXYZ)
    assert.deepEqual(prepare.map(p => Boolean(p.uniforms.particleReset)), [true, false])
    assert.equal(Boolean(local.uniforms.resetState), false)
    for (const [owner, value] of [[emitters[0], false], [emitters[1], true]]) {
        owner.uniforms.resetState = value
        Pipeline.prototype.broadcastChainScopedParam.call({ graph }, owner, 'resetState', owner.scopedParams.resetState)
    }
    assert.deepEqual(prepare.map(p => Boolean(p.uniforms.particleReset)), [false, true])
    assert.equal(Boolean(local.uniforms.resetState), false)
})

test('a second pointsEmit in the same chain resets forwarded heightTex and diffuseTex cleanly', () => {
    const graph = compileGraph([
        'search synth, render, points',
        'noise(seed: 1).write(o1)',
        'solid(color: #0000ff).write(o2)',
        'noise(seed: 2).pointsEmit(heightTex: read(o1), diffuseTex: read(o2)).flow().pointsRender().pointsEmit().flow().pointsRender().write(o0)',
        'render(o0)',
    ].join('\n'))
    const flows = graph.passes.filter((p) => p.effectFunc === 'flow' && p.program.endsWith('_agent'))
    assert.equal(flows.length, 2)
    assert.equal(flows[0].inputs.heightTex, 'global_o1')
    assert.equal(flows[0].inputs.diffuseTex, 'global_o2')
    assert.equal(flows[0].uniforms.fieldActive, 1)
    assert.equal(flows[0].uniforms.diffuseActive, 1)
    assert.equal(flows[1].inputs.heightTex, 'none')
    assert.equal(flows[1].inputs.diffuseTex, 'none')
    assert.equal(flows[1].uniforms.fieldActive, 0)
    assert.equal(flows[1].uniforms.diffuseActive, 0)
})

test('2.x preserves written pointsEmit stateSize (x64, x128, x1024) across downstream behaviors and renderers', () => {
    for (const [label, expected] of [['x64', 64], ['x128', 128], ['x1024', 1024]]) {
        for (const chain of [
            `solid().pointsEmit(stateSize: ${label}).attractor().pointsRender().pointsBillboardRender().write(o0)`,
            `solid().pointsEmit(stateSize: ${label}).life().lenia().pointsRender().write(o0)`,
            `noise(seed: 1).pointsEmit(stateSize: ${label}).flow().pointsBillboardRender().write(o0)`,
            `solid().pointsEmit(stateSize: ${label}).dla().pointsBillboardRender().write(o0)`,
            `solid().pointsEmit(stateSize: ${label}).physical().pointsBillboardRender().write(o0)`,
            `solid().pointsEmit(stateSize: ${label}).buddhabrot().pointsBillboardRender().write(o0)`,
        ]) {
            const graph = compileGraph(`search synth, points, render\n${chain}\nrender(o0)`)
            const emitPass = graph.passes.find((p) => p.effectFunc === 'pointsEmit')
            const scoped = `stateSize_${emitPass.nodeId}`
            assert.equal(emitPass.inheritsStateSize, undefined, `${chain}: emitter must own stateSize`)
            assert.equal(graph.textures.get(`global_xyz_${emitPass.nodeId}`)?.width?.param, scoped)
            for (const pass of graph.passes) {
                if (pass.uniforms[scoped] !== undefined) {
                    assert.equal(pass.uniforms[scoped], expected, `${chain}: ${pass.id} overwrote ${scoped}`)
                }
                if (pass.uniforms.stateSize !== undefined) {
                    assert.equal(pass.uniforms.stateSize, expected, `${chain}: ${pass.id} overwrote stateSize`)
                }
                if (pass.effectFunc && pass.effectFunc !== 'pointsEmit' && pass.effectFunc !== 'solid' && pass.effectFunc !== 'noise') {
                    assert.equal(pass.inheritsStateSize, true, `${chain}: ${pass.id} must inherit stateSize`)
                }
            }
            if (chain.includes('.buddhabrot(')) {
                const zEntry = [...graph.textures.entries()].find(([name]) => name.includes('zState'))
                assert.ok(zEntry, `${chain}: expected global_zState texture spec`)
                assert.equal(zEntry[1].width.param, scoped, `${chain}: global_zState must size from emitter ${scoped}`)
            }
        }
    }

    // Two independent emitters in the same chain keep their own stateSize (and an omitted
    // stateSize on the second emitter resets to its own default 256 rather than inheriting 64).
    const multi = compileGraph([
        'search synth, points, render',
        'solid().pointsEmit(stateSize: x64).attractor().pointsRender().pointsEmit().life().pointsBillboardRender().write(o0)',
        'render(o0)',
    ].join('\n'))
    const emitNodes = [...new Set(multi.passes.filter((p) => p.effectFunc === 'pointsEmit').map((p) => p.nodeId))]
    assert.equal(emitNodes.length, 2)
    const firstAttr = multi.passes.find((p) => p.effectFunc === 'attractor')
    const secondLife = multi.passes.find((p) => p.effectFunc === 'life')
    const secondBb = multi.passes.find((p) => p.effectFunc === 'pointsBillboardRender')
    assert.equal(firstAttr.uniforms.stateSize, 64)
    assert.equal(firstAttr.uniforms[`stateSize_${emitNodes[0]}`], 64)
    assert.equal(secondLife.uniforms.stateSize, 256)
    assert.equal(secondLife.uniforms[`stateSize_${emitNodes[1]}`], 256)
    assert.equal(secondBb.uniforms[`stateSize_${emitNodes[1]}`], 256)
})

test('shaders 1 also always inherits pointsEmit stateSize across downstream particle effects without branching', () => {
    for (const [chain, expected] of [
        ['solid().pointsEmit(stateSize: x128).attractor().pointsBillboardRender().write(o0)', 128],
        ['solid().pointsEmit(stateSize: x64).life().pointsRender().write(o0)', 64],
        ['solid().pointsEmit(stateSize: x64).buddhabrot().pointsBillboardRender().write(o0)', 64],
        ['solid().pointsEmit(stateSize: x64).attractor(stateSize: 512).pointsRender().write(o0)', 64],
    ]) {
        for (const pragmaLine of ['', 'shaders 1\n']) {
            const graph = compileGraph(`search synth, points, render\n${pragmaLine}${chain}\nrender(o0)`)
            const emitPass = graph.passes.find((p) => p.effectFunc === 'pointsEmit')
            const scoped = `stateSize_${emitPass.nodeId}`
            assert.equal(emitPass.inheritsStateSize, undefined, `${chain}: emitter owns stateSize`)
            for (const pass of graph.passes) {
                if (!pass.effectFunc || pass.effectFunc === 'solid' || pass.effectFunc === 'pointsEmit') continue
                assert.equal(pass.inheritsStateSize, true, `${pragmaLine || '2.x'} ${chain}: ${pass.id} must inherit stateSize`)
                assert.equal(pass.uniforms.stateSize, expected, `${pragmaLine || '2.x'} ${chain}: ${pass.id} must inherit stateSize=${expected}`)
                assert.equal(pass.uniforms[scoped], expected, `${pragmaLine || '2.x'} ${chain}: ${pass.id} must keep ${scoped}=${expected}`)
            }
        }
    }

    // Mutation control: downstream particle definitions must declare hidden stateSize (256)
    // and must not set inherit on stateSize texture dimensions (inheritance is unconditional).
    const lifeDef = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/points/life/definition.json'), 'utf8'))
    assert.deepEqual(checkDownstreamParticleStateSize('points/life', lifeDef), [])

    const exposed = structuredClone(lifeDef)
    exposed.globals.stateSize.ui.control = 'dropdown'
    assert.ok(checkDownstreamParticleStateSize('points/life', exposed).some((p) => p.includes('ui.control must be false')))

    const redundantInherit = structuredClone(lifeDef)
    redundantInherit.textures.global_life_data.width.inherit = true
    assert.ok(checkDownstreamParticleStateSize('points/life', redundantInherit).some((p) => p.includes('must not set inherit')))

    const missingGlobal = structuredClone(lifeDef)
    delete missingGlobal.globals.stateSize
    assert.ok(checkDownstreamParticleStateSize('points/life', missingGlobal).some((p) => p.includes("missing hidden global 'stateSize'")))
})

test('flows default programs delegate particle turnover to pointsEmit', async () => {
    await load('synth', 'gradient', true)
    const directory = path.join(REPO_ROOT, 'shaders/effects/flows')
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const name = entry.name
        await load('flows', name)
        const effect = getEffect(`flows/${name}`)
        const graph = compileGraph(effect.defaultProgram)
        const emit = graph.passes.filter(p => p.effectFunc === 'pointsEmit' && p.outputs.outXYZ)
        assert.equal(emit.length, 1, name)
        assert.ok(emit[0].uniforms.attrition > 0, name)
        const advect = graph.passes.find(p => p.effectFunc === name && p.program.endsWith('_advect'))
        assert.equal(advect.inputs.xyzTex, emit[0].outputs.outXYZ, name)
        for (const key of ['life', 'lifetime', 'attrition']) {
            assert.ok(!Object.hasOwn(effect.globals, key), name)
            if (key !== 'attrition') assert.ok(!Object.hasOwn(advect.uniforms, key), name)
        }
    }
})

test('flows share particle attributes with both renderers and keep local surfaces private', async () => {
    await load('flows', 'filamentBreaker')
    await load('flows', 'apertureInk')
    for (const renderer of ['pointsRender', 'pointsBillboardRender']) {
        const graph = compileGraph([
            'search synth, render, flows',
            'noise(seed: 1).write(o1)',
            'noise(seed: 2).write(o2)',
            'noise(seed: 3).pointsEmit(stateSize: x64, diffuseTex: read(o1))',
            '  .filamentBreaker(diffuseTex: read(o2)).apertureInk(forceTex: read(o2))',
            `  .${renderer}().write(o0)`,
            'render(o0)',
        ].join('\n'))
        const emit = graph.passes.find(p => p.effectFunc === 'pointsEmit' && p.outputs.outXYZ)
        const advect = graph.passes.filter(p => p.program.endsWith('_advect'))
        assert.deepEqual(advect.map(p => p.effectFunc), ['filamentBreaker', 'apertureInk'])
        const [first, second] = advect
        assert.equal(first.inputs.diffuseTex, 'global_o2')
        assert.equal(second.inputs.diffuseTex, 'global_o1')
        assert.equal(graph.passes.find(p => p.program.endsWith('_accelerate')).inputs.forceTex, 'global_o2')
        assert.notEqual(first.outputs.outMemory, second.outputs.outMemory)
        for (const pass of advect) {
            assert.ok(pass.inputs.memoryTex)
            assert.equal(pass.inputs.memoryTex, pass.outputs.outMemory)
            for (const [key, out] of [['xyzTex', 'outXYZ'], ['velTex', 'outVel'], ['rgbaTex', 'outRGBA']]) {
                assert.ok(emit.outputs[out])
                assert.equal(pass.inputs[key], emit.outputs[out])
                assert.equal(pass.outputs[out], emit.outputs[out])
            }
        }
        const draw = graph.passes.find(p => p.effectFunc === renderer && p.program.includes('_deposit'))
        assert.equal(draw.inputs.xyzTex, second.outputs.outXYZ)
        assert.equal(draw.inputs.rgbaTex, second.outputs.outRGBA)
    }
})

test('catalog particles check passes live and rejects a mutated pointsEmit without surface inputs', async () => {
    const report = await checkCatalogParticles(REPO_ROOT)
    assert.deepEqual(report.failingEffects, [])
    assert.equal(report.checkedEffects, 114)

    // Mutation control: pointsEmit without heightTex/diffuseTex must fail both API and CLI
    const emitDef = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/render/pointsEmit/definition.json'), 'utf8'))
    delete emitDef.globals.heightTex
    delete emitDef.globals.diffuseTex
    delete emitDef.passes.init.inputs.diffuseTex
    const problems = checkPointsEmitDefinition(emitDef)
    assert.ok(problems.some((p) => p.includes("missing surface global 'heightTex'")))
    assert.ok(problems.some((p) => p.includes("missing surface global 'diffuseTex'")))

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'particle-input-textures-'))
    const fixtureFile = path.join(tmpDir, 'pointsEmit-mutated.json')
    try {
        fs.writeFileSync(fixtureFile, JSON.stringify(emitDef, null, 4))
        assert.throws(() => {
            execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/check-w25-particles.mjs'), '--fixture', fixtureFile], {
                stdio: 'pipe',
            })
        })
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})
