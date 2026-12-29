// shaders/tests/test_scene_graph_wiring.js
//
import assert from 'node:assert'
import { fileURLToPath } from 'node:url'
import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { mergeIntoEnums, stdEnums } from '../src/index.js'
import { compile, unparse } from '../src/lang/index.js'
import { compileGraph, compileSceneSequenceGraph } from '../src/runtime/compiler.js'
import { SCENE_COLOR_TEXTURE } from '../src/rendering/scene-compiler.js'

// A scene program compiles to IR, a scene_color texture, and a blit into o0
{
  const graph = compileGraph(`
search synth
scene(
  camera(fov: 60, pos: [0, 3, -8], target: [0, 0, 0]),
  light(type: "directional", dir: [1, -1, 1]),
  mesh("sphere", radius: 1)
).write(o0)
render(o0)
`)

  assert.strictEqual(graph._isScene, true, 'graph flagged as scene')
  assert.ok(graph.sceneIR, 'graph carries scene IR')
  assert.strictEqual(graph.sceneIR.camera.fov, 60, 'scene IR camera survived')
  assert.strictEqual(graph.sceneIR.nodes.length, 1, 'scene IR has one node')
  assert.strictEqual(graph.sceneIR.lights.length, 1, 'scene IR has one light')

  assert.ok(graph.textures.has(SCENE_COLOR_TEXTURE), 'scene_color texture allocated')

  const blit = graph.passes.find(p => p.inputs?.src === SCENE_COLOR_TEXTURE)
  assert.ok(blit, 'a pass blits scene_color')
  assert.strictEqual(blit.outputs.color, 'global_o0', 'blit targets o0')

  assert.strictEqual(graph.renderSurface, 'o0', 'render directive resolved to o0')
}

// The scene output composes downstream: o0 can be read into another surface
{
  const graph = compileGraph(`
search synth
scene(camera(), mesh("box")).write(o0)
read(o0).write(o1)
render(o1)
`)
  assert.strictEqual(graph._isScene, true, 'composed program is a scene')

  const sceneBlit = graph.passes.find(p => p.inputs?.src === SCENE_COLOR_TEXTURE)
  assert.strictEqual(sceneBlit.outputs.color, 'global_o0', 'scene lands in o0')

  const downstream = graph.passes.find(p => p.inputs?.src === 'global_o0')
  assert.ok(downstream, 'a downstream pass reads o0')
  assert.strictEqual(downstream.outputs.color, 'global_o1', 'downstream writes o1')
  assert.strictEqual(graph.renderSurface, 'o1', 'presents the composed surface')
}

// A program without scene() is untouched
{
  const graph = compileGraph('search synth\nrender(o0)')
  assert.strictEqual(graph._isScene, false, 'plain program not flagged as scene')
  assert.strictEqual(graph.sceneIR, null, 'plain program has null scene IR')
  assert.ok(!graph.textures.has(SCENE_COLOR_TEXTURE), 'no scene_color allocated')
}

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'filter/invert')
await registerCatalogEffect(root, 'synth3d/noise3d', true)
const producer = 'scene(mesh("box")).write(o1)'
const filter = 'read(o1).invert().write(o2)'
const consumer = 'scene(camera(fov: 60), mesh("plane").material(surface(o2))).write(o0)'
const program = (...lines) => ['search synth, filter', ...lines, 'render(o0)'].join('\n')

// The inactive branch has no plan index. The use expands at its original
// position, even when the producer runs first.
{
  const source = program('part layer { ' + producer + ' }',
    'maybe(0) { scene(mesh("sphere")).write(o3) }', consumer, filter, 'use(layer)')
  const graph = compileSceneSequenceGraph(source)
  assert.strictEqual(graph.source, source)
  assert.strictEqual(graph._isScene, true)
  assert.strictEqual(graph.sceneIR, null)
  assert.deepStrictEqual(graph.sceneDraws.map(d => [d.planIndex, d.passIndex]),
    [[2, 0], [0, 3]])
  assert.strictEqual(graph.sceneDraws[1].ir.camera.fov, 60)
  assert.strictEqual(graph.camera.fields.fov, 60)
  assert.ok(graph.sceneDraws.every(d => d.step.op === '_scene.scene'))
  assert.notStrictEqual(graph.sceneDraws[0].step, graph.sceneDraws[1].step)
  assert.strictEqual(graph.passes[0].inputs.src, SCENE_COLOR_TEXTURE)
  assert.strictEqual(graph.passes[0].outputs.color, 'global_o1')
  assert.strictEqual(graph.passes[1].inputs.inputTex, 'global_o1')
  assert.strictEqual(graph.passes[2].inputs.src, graph.passes[1].outputs.fragColor)
  assert.strictEqual(graph.passes[2].outputs.color, 'global_o2')
  assert.strictEqual(graph.passes[3].inputs.src, SCENE_COLOR_TEXTURE)
  assert.strictEqual(graph.renderSurface, 'o0')
  assert.throws(() => compileGraph(source), /Only one scene/)
}

// Prior reads cut only their own edges, even after saving a reordered program.
for (const priorMaterial of [false, true]) {
  const box = 'scene(mesh("box").material(surface(previous(o0)))).write(o1)'
  const env = priorMaterial ? 'o2' : 'previous(o2)'
  const tex = priorMaterial ? 'previous(o2)' : 'o2'
  const plane = `scene(environment(${env}), mesh("plane").material(surface(${tex}))).write(o0)`
  for (const lines of [
    [box, filter, plane], [box, plane, filter], [filter, box, plane],
    [filter, plane, box], [plane, box, filter], [plane, filter, box]
  ]) {
    const raw = program(...lines)
    for (const source of [raw, unparse(compile(raw))]) {
      const { sceneDraws } = compileSceneSequenceGraph(source)
      assert.deepStrictEqual(sceneDraws.map(d => [d.planIndex, d.passIndex]),
        [[lines.indexOf(box), 0], [lines.indexOf(plane), 3]])
      const [first, last] = sceneDraws
      assert.notStrictEqual(first.step, last.step)
      assert.strictEqual(first.ir.materials.mat_0.previousFrame, true)
      assert.strictEqual(Boolean(last.ir.materials.mat_0.previousFrame), priorMaterial)
      assert.strictEqual(Boolean(last.ir.environment.previousFrame), !priorMaterial)
    }
  }
}

{
  const loop = program(producer, 'scene(environment(o2)).write(o2)')
  assert.throws(() => compileSceneSequenceGraph(loop), error =>
    error.code === 'ERR_COMPILATION_FAILED' && error.diagnostics.some(d =>
      d.code === 'S005' && d.identifier === 'o2' && d.location.line === 3 && d.location.column === 7))
  const state = 'read(o4).invert().write(o4)'
  assert.throws(() => compileSceneSequenceGraph(program(state, producer, filter, consumer)), /simulation/i)
  for (const source of [program(state), program(state, consumer)]) {
    const graph = compileSceneSequenceGraph(source)
    const original = compileGraph(source)
    assert.ok(!Object.hasOwn(graph, 'sceneDraws'))
    assert.deepStrictEqual(graph.sceneIR, original.sceneIR)
    assert.deepStrictEqual(graph.passes, original.passes)
  }
}

// Each volume draw must use the producer visible at its own boundary.
{
  const source = size => `search synth3d
noise3d(volumeSize: x64).write3d(vol0, none)
scene(volume(vol0)).write(o1)
noise3d(volumeSize: x${size}).write3d(vol0, none)
scene(volume(vol0)).write(o0)
render(o0)`
  assert.throws(() => compileSceneSequenceGraph(source(32)), error =>
    error.code === 'ERR_VOLUME_ATLAS_SIZE' && error.errors[0].volumeSize === 32)
  const graph = compileSceneSequenceGraph(source(64))
  assert.deepStrictEqual(graph.sceneVolumeAtlasScopes, {
    volumeSize_chain_0: { surface: 'vol0', size: 64 },
    volumeSize_chain_2: { surface: 'vol0', size: 64 }
  })
}

console.log('Scene graph wiring tests passed')
