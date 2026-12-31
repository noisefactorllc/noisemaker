import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compileGraph, mergeIntoEnums, stdEnums } from '../src/index.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { bindPointMotion, composePointMotion } from '../src/runtime/point-motion.js'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const depthFlows = ['fluorescentColumn', 'fluorescentSquall', 'siroccoRace', 'siroccoSurge', 'tyrianOrbit']
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/noise', true)
for (const id of ['render/pointsEmit', 'points/life', 'render/pointsRender', 'filter/invert',
    'points/flow', 'points/physarum', 'points/physical', 'points/heightGrid', 'points/attractor',
    'render/pointsBillboardRender', 'flows/apertureInk', 'flows/riptide', ...depthFlows.map(name => 'flows/' + name)]) {
    await registerCatalogEffect(root, id)
}

test('source mix follows the particle writer in the compiled chain', () => {
    const renderer = {}
    const state = new ProgramState({ renderer })
    for (const [prefix, active] of [
        ['', true], ['pointsRender().', true], ['flow(_skip: true).', true],
        ['flow().', false], ['heightGrid().', false], ['apertureInk().', false],
        ['flow().life().', false], ['flow().pointsRender().', false],
        ['subchain(name: "wind", id: "wind") { .flow() }.', false],
    ]) {
        const dsl = `search synth, points, render, flows
noise().pointsEmit().${prefix}riptide(sourceMix: 0.43).pointsRender().write(o0)
noise().pointsEmit().riptide().pointsRender().write(o1)
render(o0)`
        const graph = compileGraph(dsl)
        renderer.pipeline = { graph, broadcastChainScopedParam() {} }
        renderer.currentDsl = dsl
        state.fromDsl(dsl)
        const steps = state.getStructure().filter(step => step.effectKey === 'flows.riptide')
        const [first, second] = steps.map(step => 'step_' + step.stepIndex)
        const before = state.toDsl()
        assert.equal(state.isControlActiveInChain(first, 'sourceMix'), active, prefix)
        assert.equal(state.isControlActiveInChain(second, 'sourceMix'), true, prefix)
        assert.equal(state.isControlActiveInChain(first, 'width'), undefined)
        assert.equal(state.isControlActiveInChain('step_1', 'sourceMix'), undefined)
        assert.equal(state.getControlValues(first).sourceMix, active ? 0.43 : 0, prefix)
        assert.equal(state.getControlValues(second).sourceMix, state.getValue(second, 'sourceMix'), prefix)
        assert.equal(state.getValue(first, 'sourceMix'), 0.43)
        assert.equal(state.toDsl(), before)
        assert.match(before, /sourceMix: 0\.43/)
    }
})

test('source widths along Z follow their own emitter through live edits and automation', () => {
    for (const name of depthFlows) {
        const dsl = `search synth, render, flows
let flat = 0
let drive = osc()
noise().pointsEmit(_id: "emit", depth: flat).${name}().pointsRender().write(o0)
noise().pointsEmit(depth: 0.7).${name}().pointsRender().write(o1)
noise().pointsEmit(depth: drive).${name}().pointsRender().write(o2)
render(o0)`
        const pipeline = { graph: compileGraph(dsl), broadcastChainScopedParam: Pipeline.prototype.broadcastChainScopedParam }
        const state = new ProgramState({ renderer: { currentDsl: dsl, pipeline } })
        state.fromDsl(dsl)
        const keys = effect => state.getStructure().filter(step => step.effectKey === effect).map(step => 'step_' + step.stepIndex)
        const [flat, deep, driven] = keys('render.pointsEmit')
        const flows = keys('flows.' + name)
        const widths = () => flows.map(key => state.isControlActiveInChain(key, 'width'))
        assert.deepEqual(widths(), [false, true, true], name)
        assert.equal(state.isControlActiveInChain(flows[0], 'sourceMix'), true)
        state.setValue(flat, 'depth', 0.2)
        state.setValue(deep, 'depth', 0)
        state.setValue(driven, 'depth', 0)
        assert.deepEqual(widths(), [true, false, true], name)
        assert.equal(state.getControlValues(driven).depth.type, 'Oscillator')
    }
})

function solver(nodeId, outXYZ = 'xyz') {
    return {
        id: nodeId, nodeId, effectKey: 'points.flow', inputs: {}, outputs: { outXYZ, outVel: 'vel' },
        scopedParams: { particleDepth: 'depth' }, uniforms: { particleDepth: 1, depth: 1, particleAdvanced: 0 }
    }
}

test('motion composition reads each solver key once and bounds the original pass list', () => {
    const emitter = { effectKey: 'render.pointsEmit' }
    const passes = [emitter]
    let reads = 0
    const a = solver('a')
    const b = solver('b')
    Object.defineProperty(a, 'effectKey', { get() {
        if (++reads === 1) passes.push(solver('late'))
        return 'points.physical'
    } })
    b.effectKey = 'points.life'
    passes.push(a, b)
    const draws = [{ passIndex: 3 }]
    composePointMotion(passes, {}, {}, draws)
    assert.equal(reads, 1)
    assert.deepEqual(passes.slice(0, 3), [emitter, a, b])
    assert.equal(passes.length, 4)
    assert.equal(passes[3].program, 'pointMotion')
    assert.equal(draws[0].passIndex, 4)
})

test('motion composition rejects sparse passes without consulting their prototype', () => {
    const passes = new Array(1)
    Object.setPrototypeOf(passes, { get 0() { assert.fail('inherited pass') } })
    assert.throws(() => composePointMotion(passes, {}, {}, []), /dense/i)
})

test('point motion uses one live sample of drag and boundary per solver', () => {
    const uniforms = {}
    const pass = { effectKey: 'points.physical', motionWeight: { uniforms, weight: 'w', boundary: 'b' } }
    let reads = 0
    bindPointMotion(pass, { get drag() { return ++reads === 1 ? 0.5 : 0.25 } })
    assert.equal(uniforms.w, 2)
    assert.equal(reads, 1)
    pass.effectKey = 'points.life'
    reads = 0
    bindPointMotion(pass, { get boundaryMode() { return ++reads } })
    assert.equal(uniforms.b, 1)
    assert.equal(reads, 1)
    bindPointMotion(pass, Object.create({ get attractionScale() { assert.fail('inherited control') } }))
    assert.equal(uniforms.w, 0)
    assert.equal(uniforms.b, 0)
})

test('a motion boundary keeps its original emitter when starting the next group', () => {
    const passes = [solver('a'), solver('b', 'next'), solver('c', 'next')]
    const target = passes[1].outputs
    let reads = 0
    Object.defineProperty(passes[1], 'outputs', {
        get() { return ++reads === 1 ? target : { outXYZ: 'other', outVel: 'vel' } }
    })
    composePointMotion(passes, {}, {}, [])
    assert.equal(reads, 1)
    assert.equal(passes[3].outputs.outXYZ, 'next')
})

test('motion grouping keeps draw positions stable when a draw getter appends another entry', () => {
    let index = 2
    let reads = 0
    const draws = [{
        get passIndex() {
            if (++reads === 1) draws.push({ passIndex: 9 })
            return index
        },
        set passIndex(value) { index = value }
    }]
    composePointMotion([solver('a'), solver('b')], {}, {}, draws)
    assert.equal(reads, 1)
    assert.equal(index, 3)
    assert.equal(draws[1].passIndex, 9)
})

test('motion input records ignore inherited solver names and reject buffer views', () => {
    const inherited = Object.create({ get effectKey() { assert.fail('inherited solver') } })
    composePointMotion([inherited], {}, {}, null)
    const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'pass')
    try {
        Object.defineProperty(Object.prototype, 'pass', {
            configurable: true,
            get() { assert.fail('inherited solver pass') }
        })
        composePointMotion([{ effectKey: 'points.flow', outputs: {} }], {}, {}, [])
    } finally {
        if (previous) Object.defineProperty(Object.prototype, 'pass', previous)
        else delete Object.prototype.pass
    }
    assert.throws(() => composePointMotion([new Uint8Array()], {}, {}, []), TypeError)
    assert.throws(() => composePointMotion([], {}, {}, [new DataView(new ArrayBuffer(4))]), TypeError)
})

test('particle coordinates follow the live writer through placements, draws and skipped behaviors', () => {
    for (const placement of ['attractor', 'heightGrid']) {
        const { passes } = compileGraph([
            'search synth, points, render',
            `noise().pointsEmit().${placement}().flow(_skip: true).pointsRender().write(o1)`,
            `noise().pointsEmit().${placement}().pointsRender().flow().physical()`,
            '  .pointsBillboardRender(viewMode: ortho, blendMode: alpha).write(o0)',
            'render(o0)'
        ].join('\n'))
        const writers = passes.filter(p => p.effectFunc === placement && p.outputs.outXYZ)
        assert.deepEqual(writers.map(p => p.uniforms.particleNormalize), [0, 1])
        const reads = passes.filter(p => p.inputs.xyzTex && p.effectNamespace === 'render' && !p.outputs.outXYZ)
        assert.ok(reads.some(p => p.program.includes('depthKeys')))
        for (const pass of reads) {
            const direct = pass.inputs.xyzTex === writers[0].outputs.outXYZ
            assert.equal(pass.uniforms.particleCoordMode, direct ? 2 : 1, pass.program)
            const grid = placement === 'heightGrid' && pass.effectFunc === 'pointsRender'
            assert.equal(pass.uniforms.particleGrid, Number(grid), pass.program)
        }
    }
})

test('placements share the solver frame across feedback and intermediate draws', () => {
    for (const chain of ['flow().attractor()', 'physical().heightGrid()',
        'heightGrid().pointsRender().attractor().flow()', 'attractor().heightGrid().physical()']) {
        const { passes } = compileGraph([
            'search synth, points, render',
            `noise().pointsEmit().${chain}.pointsRender().write(o0)`,
            'render(o0)'
        ].join('\n'))
        const writers = passes.filter(p => p.outputs.outXYZ && ['points.heightGrid', 'points.attractor'].includes(p.effectKey))
        assert.ok(writers.length)
        for (const p of writers) assert.equal(p.uniforms.particleNormalize, 1, chain)
        for (const p of passes.filter(p => p.effectFunc === 'pointsRender' && p.inputs.xyzTex)) {
            assert.equal(p.uniforms.particleCoordMode, 1, chain)
        }
    }
})

test('motion composition follows the emitter through image filters and ends at a placement or draw', () => {
    const { passes, textures } = compileGraph([
        'search synth, points, render, filter',
        'noise(seed: 7).pointsEmit(_id: "source", stateSize: x64, depth: 0.8)',
        '  .physarum().invert().physical(_skip: true).flow().pointsRender()',
        '  .pointsEmit(stateSize: x128).physical().heightGrid().life().pointsRender().write(o0)',
        'render(o0)'
    ].join('\n'))
    const agents = passes.filter(p => p.effectNamespace === 'points' && p.outputs.outXYZ)
    const [first, second, physical, grid, life] = agents
    assert.deepEqual(agents.map(p => p.effectFunc), ['physarum', 'flow', 'physical', 'heightGrid', 'life'])
    const combines = passes.filter(p => p.program === 'pointMotion')
    assert.equal(combines.length, 1)
    const [merge] = combines
    assert.equal(merge.uniforms.particleDepth, 0.8)
    assert.equal(merge.uniforms.alreadyAdvanced, 0)
    for (const [input, output] of [['xyzTex', 'outXYZ'], ['velTex', 'outVel']]) {
        assert.equal(first.inputs[input], second.inputs[input])
        assert.equal(merge.outputs[output], first.inputs[input])
        assert.notEqual(first.outputs[output], second.outputs[output])
        for (const pass of [first, second]) {
            assert.deepEqual(textures.get(pass.outputs[output]), textures.get(merge.outputs[output]))
        }
        for (const pass of [physical, grid, life]) {
            assert.equal(pass.inputs[input], pass.outputs[output])
            assert.notEqual(pass.inputs[input], merge.outputs[output])
        }
    }
    const deposit = passes.find(p => p.effectFunc === 'physarum' && p.drawMode === 'points')
    assert.ok(passes.indexOf(merge) < passes.indexOf(deposit))
    assert.equal(deposit.inputs.xyzTex, merge.outputs.outXYZ)
})

test('density displacement is combined once, after reducing each kind of motion', () => {
    for (const names of [
        ['life', 'lenia'], ['lenia', 'life'], ['life', 'lenia', 'lenia', 'physical'],
        ['lenia', 'lenia'], ['life', 'physical']
    ]) {
        const passes = names.map((name, i) => ({ ...solver('node_' + i), effectKey: 'points.' + name }))
        composePointMotion(passes, {}, {}, [])
        const merges = passes.slice(names.length)
        assert.equal(merges.length, names.length - 1)
        const density = names.filter(name => name === 'lenia').length
        const combined = density > 0 && density < names.length
        assert.equal(merges.filter(pass => pass.uniforms.densityStep).length, Number(combined))
        assert.ok(passes.slice(0, names.length).every(pass => pass.motionWeight))
        if (combined) {
            const last = merges.at(-1)
            assert.equal(last.uniforms.densityStep, 1)
            assert.equal(last.uniforms.accumulated, Number(names.length - density > 1))
            assert.equal(last.uniforms.accumulatedB, Number(density > 1))
            assert.equal(last.outputs.outXYZ, 'xyz')
        }
    }
})

test('all motion candidates share the displacement consumed before their group', () => {
    const { passes } = compileGraph([
        'search synth, points, render',
        'noise().pointsEmit().heightGrid().physical().life().flow().pointsRender().write(o0)',
        'render(o0)'
    ].join('\n'))
    const reducers = passes.filter(p => p.program === 'pointMotion')
    assert.equal(reducers.length, 2)
    for (const pass of reducers) assert.equal(pass.uniforms.alreadyAdvanced, 1)
    const candidates = passes.filter(p => p.motionWeight)
    assert.equal(candidates.length, 3)
    for (const pass of candidates) assert.equal(pass.uniforms.particleAdvanced, 1)
})

for (const [args, key] of [['_id: "emit"', 'id_emit@render.pointsEmit'], ['', 'node_1']]) {
    test('pointsEmit(' + args + ') keeps its state through life and pointsRender', () => {
        const graph = compileGraph([
            'search synth, points, render',
            'seed 7',
            'noise().pointsEmit(' + args + ').life().pointsRender().write(o0)',
            'render(o0)',
        ].join('\n'))
        const init = graph.passes.find(p => p.effectFunc === 'pointsEmit' && p.program.endsWith('_init'))
        const life = graph.passes.find(p => p.effectFunc === 'life' && p.program.endsWith('_agent'))
        const deposits = graph.passes.filter(p => p.effectFunc === 'pointsRender' && p.program.includes('_deposit'))
        assert.equal(init?.program, 'node_1_init')
        assert.equal(life?.program, 'node_2_agent')
        assert.deepEqual(deposits.map(p => p.program).sort(), [
            'node_3_deposit__VIEW_MODE_0',
            'node_3_deposit__VIEW_MODE_1',
            'node_3_deposit__VIEW_MODE_2',
        ])
        if (args) assert.equal(graph.elementKeys.emit.key, key)
        for (const [channel, output] of [['xyz', 'outXYZ'], ['vel', 'outVel'], ['rgba', 'outRGBA']]) {
            const state = 'global_' + channel + '_' + key
            const input = channel + 'Tex'
            assert.equal(init.outputs[output], state)
            assert.equal(life.inputs[input], state)
            assert.equal(life.outputs[output], state)
            if (channel !== 'vel') {
                for (const pass of deposits) assert.equal(pass.inputs[input], state)
            }
        }
        assert.equal(life.inputs.forceMatrix, 'node_2_forceMatrix')
        assert.equal(life.inputs.baseColorTex, 'global_life_base_color_chain_0')
        assert.equal(life.inputs.dataTex, 'global_life_data_chain_0')
        assert.equal(life.outputs.outData, 'global_life_data_chain_0')
        for (const pass of deposits) {
            assert.equal(pass.inputs.velTex, undefined)
            assert.equal(pass.outputs.fragColor, 'global_points_trail_chain_0')
        }
    })
}
