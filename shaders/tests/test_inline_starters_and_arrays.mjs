import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, mergeIntoEnums, stdEnums } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
for (const id of ['synth/noise', 'synth/solid', 'synth3d/noise3d']) {
    await registerCatalogEffect(root, id, true)
}
await registerCatalogEffect(root, 'render/render3d')
await registerCatalogEffect(root, 'render/renderCubemap3d')

function source(chain) {
    return 'search synth, synth3d, render\nseed 7\n' + chain + '.write(o0)\nrender(o0)'
}

function passes(chain, effects) {
    const graph = compileGraph(source(chain))
    assert.equal(graph.renderSurface, 'o0')
    assert.deepEqual(graph.passes.map(p => p.effectKey).filter(Boolean), effects, chain)
    return graph.passes
}

test('skipping inline noise3d keeps the image connected to the output', () => {
    for (const chain of ['noise()', 'noise().noise3d(volumeSize: x16, _skip: true)']) {
        const [noise, blit] = passes(chain, ['synth.noise'])
        assert.equal(blit.program, 'blit')
        assert.ok(noise.outputs.fragColor)
        assert.equal(blit.inputs.src, noise.outputs.fragColor)
        assert.equal(blit.outputs.color, 'global_o0')
    }
    for (const chain of ['noise().noise3d(volumeSize: x16)', 'noise().noise3d(volumeSize: x16, _skip: false)']) {
        const [, volume] = passes(chain, ['synth.noise', 'synth3d.noise3d'])
        assert.equal(volume.uniforms.volumeSize, 16)
        assert.ok(volume.outputs.color)
    }
})

test('skipping inline solid preserves the volume consumed by render3d', () => {
    const volume = 'noise3d(volumeSize: x16)'
    for (const step of ['', '.solid(_skip: true)']) {
        const [noise, render, blit] = passes(volume + step + '.render3d()', ['synth3d.noise3d', 'render.render3d'])
        assert.ok(noise.outputs.color)
        assert.equal(render.inputs.volumeCache, noise.outputs.color)
        assert.equal(render.uniforms.volumeSize, 16)
        assert.ok(render.outputs.color)
        assert.equal(blit.inputs.src, render.outputs.color)
        assert.equal(blit.outputs.color, 'global_o0')
    }
    for (const step of ['.solid()', '.solid(_skip: false)']) {
        const chain = volume + step + '.render3d()'
        const [, , render] = passes(chain, ['synth3d.noise3d', 'synth.solid', 'render.render3d'])
        assert.equal(render.inputs.volumeCache, 'inputTex3d')
        assert.equal(render.uniforms.volumeSize, 64)
    }
})

function checkArray(chain, op, key, expected, invalid = []) {
    test(chain, () => {
        const result = compile(source(chain))
        const effect = op.split('.')[1]
        assert.deepEqual(result.diagnostics.map(d => [d.code, d.severity, d.message]), invalid.map(value => [
            'S002', 'warning',
            `Argument out of range for '${key}' in ${effect}() (got ${value}, requires a finite number)`
        ]))
        const step = result.plans.flatMap(plan => plan.chain).find(s => s.op === op)
        assert.ok(step)
        assert.deepEqual(step.args[key], expected)
    })
}

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1]
for (const [firstPair, expected, invalid] of [
    ['0, 1', [0, 1, 0, -1, 0, 0, 0, 0, 1], []],
    ['0 / 0, 1', identity, ['NaN']],
    ['1 / 0, 1', identity, ['Infinity']],
    ['-1 / 0, 1', identity, ['-Infinity']],
    ['1 / 0, 0 / 0', identity, ['Infinity', 'NaN']]
]) {
    checkArray(`noise3d(volumeSize: x16).renderCubemap3d(cubeBasis: [${firstPair}, 0, -1, 0, 0, 0, 0, 1])`,
        'render.renderCubemap3d', 'cubeBasis', expected, invalid)
}
checkArray('solid(color: [1, 0, 0.5])', 'synth.solid', 'color', [1, 0, 0.5])
checkArray('solid(color: [-1 / 0, 0, 0.5])', 'synth.solid', 'color', [0.5, 0.5, 0.5], ['-Infinity'])
