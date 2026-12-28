import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, getEffect, mergeIntoEnums, stdEnums } from '../src/index.js'
import { expand } from '../src/runtime/expander.js'

test('expander loads before the pipeline and shares its scene target with the compiler', () => {
    const entry = new URL('../src/runtime/expander.js', import.meta.url).href
    const compiler = new URL('../src/rendering/scene-compiler.js', import.meta.url).href
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `
        const { SCENE_COLOR_TEXTURE } = await import(${JSON.stringify(entry)})
        const scene = await import(${JSON.stringify(compiler)})
        if (SCENE_COLOR_TEXTURE !== 'scene_color' || scene.SCENE_COLOR_TEXTURE !== SCENE_COLOR_TEXTURE) process.exit(1)
    `], { encoding: 'utf8', timeout: 10000 })
    assert.equal(probe.status, 0, probe.stderr)
})

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth3d/noise3d', true)
await registerCatalogEffect(root, 'synth/gradient', true)
for (const id of [
    'filter3d/palette3d', 'filter3d/blendMode3d', 'render/render3d',
    'render/pointsEmit', 'flows/apertureInk', 'render/pointsBillboardRender'
]) {
    await registerCatalogEffect(root, id)
}

function expandProgram(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    const graph = expand(compiled)
    assert.deepEqual(graph.errors, [])
    return graph
}

test('a scene preserves its volume producer through chained atlas copies', () => {
    const source = size => `search synth3d
noise3d(volumeSize: x${size}).write3d(vol0, geo0)
read3d(vol0, geo0).write3d(vol1, geo1)
read3d(vol1, geo1).write3d(vol2, geo2)
scene(volume(vol2)).write(o0)
render(o0)`
    assert.throws(() => compileGraph(source(32)), error =>
        error.code === 'ERR_VOLUME_ATLAS_SIZE' && error.errors[0].surface === 'vol2')
    const graph = compileGraph(source(64))
    const producer = graph.passes.find(pass => pass.effectKey === 'synth3d.noise3d')
    const scope = producer.scopedParams?.volumeSize ?? 'volumeSize'
    assert.deepEqual(graph.sceneVolumeAtlasScopes[scope], { surface: 'vol2', size: 64 })
})

test('the blendMode3d program copies the palette volume before sampling it', () => {
    const { passes, textureSpecs } = expandProgram(getEffect('filter3d.blendMode3d').defaultProgram)
    const writer = passes.find(pass => pass.effectKey === 'filter3d.palette3d')
    const copy = passes.find(pass => pass.outputs.color === 'global_vol1')
    const blend = passes.find(pass => pass.effectKey === 'filter3d.blendMode3d')
    assert.equal(copy.program, 'blit')
    assert.ok(passes.indexOf(writer) < passes.indexOf(copy))
    assert.ok(passes.indexOf(copy) < passes.indexOf(blend))
    assert.equal(copy.inputs.src, writer.outputs.fragColor)
    assert.equal(blend.inputs.tex, copy.outputs.color)
    assert.deepEqual(textureSpecs.global_vol1, textureSpecs[copy.inputs.src])
    assert.equal(writer.uniforms.volumeSize, 32)
    assert.equal(blend.uniforms.volumeSize, 16)
})

test('a read3d starter inherits the size and parameter of the written volume', () => {
    const { passes, textureSpecs } = expandProgram(`search synth3d, filter3d, render
noise3d(volumeSize: x32, seed: 7).palette3d().write3d(vol1, none)
read3d(vol1, none).render3d().write(o0)
render(o0)`)
    const writer = passes.find(pass => pass.effectKey === 'filter3d.palette3d')
    const reader = passes.find(pass => pass.effectKey === 'render.render3d')
    const size = writer.scopedParams.volumeSize
    assert.equal(reader.inputs.volumeCache, 'global_vol1')
    assert.equal(reader.uniforms.volumeSize, 32)
    assert.equal(reader.uniforms[size], 32)
    assert.equal(textureSpecs.global_vol1.width.param, size)
    assert.equal(textureSpecs.global_vol1.height.param, size)
    assert.equal(textureSpecs.global_vol1.height.power, 2)
})

test('a copied volume and geometry keep their producer when the source is overwritten', () => {
    const { passes, textureSpecs } = expandProgram(`search synth3d, render
noise3d(volumeSize: x32, _id: "first").write3d(vol0, geo0)
read3d(vol0, geo0).write3d(vol1, geo1)
noise3d(volumeSize: x16, _id: "second").write3d(vol0, geo0)
read3d(vol1, geo1).render3d().write(o0)
render(o0)`)
    const [first, second] = passes.filter(pass => pass.effectKey === 'synth3d.noise3d')
    const reader = passes.find(pass => pass.effectKey === 'render.render3d')
    assert.equal(reader.inputs.volumeCache, 'global_vol1')
    assert.equal(reader.uniforms.volumeSize, 32)
    assert.equal(reader.uniforms[first.scopedParams.volumeSize], 32)
    assert.notEqual(first.scopedParams.volumeSize, second.scopedParams.volumeSize)
    for (const [surface, output] of [['vol', 'color'], ['geo', 'geoOut']]) {
        const source = 'global_' + surface + '0'
        const copy = 'global_' + surface + '1'
        assert.equal(passes.find(pass => pass.outputs.color === copy).inputs.src, source)
        assert.deepEqual(textureSpecs[source], textureSpecs[second.outputs[output]])
        assert.deepEqual(textureSpecs[copy], textureSpecs[first.outputs[output]])
    }
})

test('a copy before the first volume writer still inherits its atlas dimensions', () => {
    const { passes, textureSpecs } = expandProgram(`search synth3d, render
read3d(vol0, geo0).write3d(vol1, geo1)
noise3d(volumeSize: x32).write3d(vol0, geo0)
read3d(vol1, geo1).render3d().write(o0)
render(o0)`)
    const writer = passes.find(pass => pass.effectKey === 'synth3d.noise3d')
    assert.deepEqual(textureSpecs.global_vol1, textureSpecs[writer.outputs.color])
    assert.deepEqual(textureSpecs.global_geo1, textureSpecs[writer.outputs.geoOut])
    assert.equal(passes.find(pass => pass.effectKey === 'render.render3d').uniforms.volumeSize, 32)
})

test('apertureInk and billboard passes share only their own emitter textures', () => {
    const { passes, stepStateKeys } = expandProgram(`search synth, render, points, flows
gradient().pointsEmit(stateSize: x128).apertureInk().pointsBillboardRender().write(o1)
gradient().pointsEmit(stateSize: x256).apertureInk().pointsBillboardRender().write(o0)
render(o0)`)
    const emitters = passes.filter(pass => pass.effectKey === 'render.pointsEmit' && pass.outputs.outXYZ)
    assert.equal(emitters.length, 2)
    const keys = new Set()
    for (const [index, emitter] of emitters.entries()) {
        const chain = passes.slice(passes.indexOf(emitter), index === 0 ? passes.indexOf(emitters[1]) : passes.length)
        const behavior = chain.find(pass => pass.effectKey === 'flows.apertureInk' && pass.inputs.xyzTex)
        const draws = chain.filter(pass => pass.effectKey === 'render.pointsBillboardRender' && pass.drawMode === 'billboards')
        assert.ok(draws.length > 0)
        const owner = stepStateKeys[emitter.stepIndex].state
        for (const [resource, input, output] of [
            ['global_xyz', 'xyzTex', 'outXYZ'],
            ['global_vel', 'velTex', 'outVel'],
            ['global_rgba', 'rgbaTex', 'outRGBA']
        ]) {
            const key = owner[resource]
            assert.ok(key && !keys.has(key))
            keys.add(key)
            assert.equal(emitter.outputs[output], key)
            assert.equal(behavior.outputs[output], key)
            // Billboard passes sample positions and colors only.
            const readers = input === 'velTex' ? [behavior] : [behavior, ...draws]
            for (const pass of readers) {
                assert.equal(pass.inputs[input], key)
                const binding = stepStateKeys[pass.stepIndex].shared[resource]
                assert.equal(binding.ownerStep, emitter.stepIndex)
                assert.equal(binding.key, key)
            }
        }
    }
})
