import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'
import { compile, compileGraph, mergeIntoEnums, stdEnums } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
for (const id of ['synth/noise', 'synth/solid', 'synth3d/noise3d', 'synth3d/reactionDiffusion3d',
    'filter/text', 'mixer/mashup', 'materials/basaltOrgan', 'scenery/basaltOrgan', 'scenery/livingStone']) {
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

function edit(dsl) {
    const state = new ProgramState({ renderer: { currentDsl: dsl } })
    state.fromDsl(dsl)
    return state
}

test('inserting an inline starter preserves the head and wires the upstream image', () => {
    for (const [chain, index, id, input] of [
        ['solid()', -1, 'filter/text', 'node_0_out'],
        ['read(o1)', 1, 'filter/text', 'global_o1'],
        ['solid()', 0, 'mixer/mashup', 'node_0_out'],
    ]) {
        const state = edit(source(chain))
        const result = state.insertStep(index, id)
        assert.ok(result.success, result.error)
        assert.equal(result.newStepIndex, 1)
        const [, step, write] = state.getCompiled().plans[0].chain
        assert.equal(step.inlineStarter, true)
        assert.equal(step.op, id.replace('/', '.'))
        assert.equal(write.op, '_write')
        const graph = compileGraph(result.newDsl)
        const pass = graph.passes.find(p => p.effectKey === step.op)
        assert.equal(pass.inlineInputs.baseTex, input)
        assert.equal(graph.passes.at(-1).outputs.color, 'global_o0')
    }
})

test('inserted starters keep the requested namespace even when a name is shared', () => {
    const state = edit('search synth, materials\nsolid().write(o0)\nrender(o0)')
    const result = state.insertStep(0, 'scenery/basaltOrgan')
    assert.ok(result.success, result.error)
    assert.equal(state.getCompiled().plans[0].chain[1].op, 'scenery.basaltOrgan')
})

test('inline insertion keeps volume inputs and outputs connected', () => {
    const volume = 'search synth3d, synth\nread3d(vol0, geo0).write3d(vol1, geo1)\nsolid().write(o0)\nrender(o0)'
    const inserted = edit(volume).insertStep(1, 'synth3d/reactionDiffusion3d')
    assert.ok(inserted.success, inserted.error)
    const graph = compileGraph(inserted.newDsl)
    assert.deepEqual(graph.passes[0].inlineInputs, { seedVol: 'global_vol0', seedGeo: 'global_geo0' })
    assert.match(inserted.newDsl, /\.write3d\(vol1, geo1\)/)
    const render = source('noise3d().render3d()')
    const stone = edit(render).insertStep(0, 'scenery/livingStone')
    assert.ok(stone.success, stone.error)
    const [, generator, draw] = compileGraph(stone.newDsl).passes
    assert.equal(draw.inputs.volumeCache, generator.outputs.color)
    assert.ok(edit(render).insertStep(1, 'filter/text').success)
    assert.equal(edit(volume).insertStep(0, 'filter/text').success, false)
    assert.equal(edit(source('solid()')).insertStep(0, 'scenery/livingStone').success, false)
})

test('inline image starters cannot interrupt a particle or volume chain before its draw', async () => {
    for (const id of ['render/pointsEmit', 'render/pointsRender', 'render/pointsBillboardRender',
        'points/heightGrid', 'filter/invert', 'filter3d/palette3d']) {
        await registerCatalogEffect(root, id)
    }
    for (const [chain, drawIndex] of [
        ['solid().pointsEmit().heightGrid().pointsRender()', 3],
        ['solid().pointsEmit().invert().heightGrid().pointsBillboardRender()', 4],
        ['solid().pointsEmit().pointsRender(_skip: true).pointsRender()', 3],
        ['noise3d().palette3d().invert().render3d()', 3],
    ]) {
        const state = edit(`search synth, synth3d, render, points, filter, filter3d\n${chain}.write(o0)\nrender(o0)`)
        for (let i = 1; i < drawIndex; i++) {
            assert.equal(state.insertStep(i, 'filter/text').success, false, chain + ' after ' + i)
        }
        const inserted = state.insertStep(drawIndex, 'filter/text')
        assert.ok(inserted.success, inserted.error)
        const { passes } = compileGraph(inserted.newDsl)
        const text = passes.find(p => p.effectKey === 'filter.text')
        assert.ok(passes.some(p => p.stepIndex === drawIndex && Object.values(p.outputs).includes(text.inputs.inputTex)))
    }
})

test('legacy programs keep the existing restriction on inline starters', () => {
    for (const version of ['1', '1.0.123']) {
        const state = edit(`search synth, filter\nshaders ${version}\nsolid().write(o0)\nrender(o0)`)
        const result = state.insertStep(0, 'filter/text')
        assert.equal(result.success, false)
        assert.match(result.error, /Cannot insert starter/)
    }
})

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
