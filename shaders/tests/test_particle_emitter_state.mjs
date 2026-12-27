import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compileGraph, mergeIntoEnums, stdEnums } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/noise', true)
for (const id of ['render/pointsEmit', 'points/life', 'render/pointsRender']) {
    await registerCatalogEffect(root, id)
}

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
