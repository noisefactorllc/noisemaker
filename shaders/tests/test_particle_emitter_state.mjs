import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compileGraph, mergeIntoEnums, stdEnums } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/noise', true)
for (const id of ['render/pointsEmit', 'points/life', 'render/pointsRender', 'filter/invert',
    'points/flow', 'points/physarum', 'points/physical', 'points/heightGrid']) {
    await registerCatalogEffect(root, id)
}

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
