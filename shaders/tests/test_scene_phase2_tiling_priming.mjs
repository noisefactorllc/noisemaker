import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readEffectDefinition } from '../../scripts/lib/portable-catalog.mjs'
import { compile } from '../src/lang/index.js'
import { withOpsMap } from '../src/lang/ops.js'
import { withStarterOps } from '../src/lang/validator.js'
import { computeProgramOverlap } from '../src/runtime/tiling.js'
import { registerStudyOps } from './helpers/scene-studies.mjs'
import { needsCubemapPriming } from './run_scene_composition_exports.mjs'

const ops = Object.create(null)
const starters = new Set()
const definitions = new Map()
registerStudyOps((key, spec) => { ops[key] = spec }, names => names.forEach(name => starters.add(name)), id => {
  const { definition } = readEffectDefinition(fileURLToPath(new URL(`../effects/${id}`, import.meta.url)))
  definitions.set(definition.namespace + '.' + definition.func, definition)
  return definition
})

function checkScene(child, upstream = '') {
  const dsl = `search synth, synth3d
${upstream}
scene(${child}).write(o0)
render(o0)`
  const program = withOpsMap(ops, () => withStarterOps(starters, () => compile(dsl)))
  assert.deepEqual(program.diagnostics, [])
  const overlap = computeProgramOverlap(program, { getEffect: name => definitions.get(name) })
  return { ...overlap, prime: needsCubemapPriming(dsl) }
}

test('ordered scenes require the whole frame even without a material read', () => {
  const result = computeProgramOverlap(`search synth
scene(mesh("box")).write(o1)
scene(mesh("plane")).write(o0)
render(o0)`)
  assert.equal(result.canTile, false)
  assert.equal(result.blockers.length, 1)
  assert.equal(result.blockers[0].op, '_scene.scene')
  assert.match(result.blockers[0].reason, /multiple scenes require a full frame/i)
})

const image = 'gradient().write(o1)'
const density = 'noise3d().write3d(vol0, geo0)'
const slots = 'gradient().write(xyz0)'

for (const [child, upstream, reason] of [
  ['environment(o1), mesh("box")', image, 'environment(o1)'],
  ['mesh("plane").deform(mode: "heightMap", heightMap: o1, strength: 1)', image, 'deform heightMap(o1)'],
  ['group(scatter(layout: "mask", source: o1, sprite()))', image, 'scatter source(o1)'],
  ['scatter(layout: "height", source: o1, mesh("box"))', image, 'scatter source(o1)'],
  ['scatter(layout: "volume", source: vol0, mesh("box"))', density, 'scatter source(vol0)'],
  ['scatter(layout: "points", source: xyz0, sprite())', slots, 'scatter source(xyz0)']
]) {
  test('requires a full frame and primes the cubemap for ' + child, () => {
    const result = checkScene(child, upstream)
    assert.equal(result.canTile, false)
    assert.equal(result.blockers.length, 1)
    assert.equal(result.blockers[0].op, '_scene.scene')
    assert.ok(result.blockers[0].reason.includes(reason))
    assert.equal(result.prime, true)
  })
}

test('unused upstream writes, static placement and procedural deformation need no priming', () => {
  const upstream = [image, density, slots].join('\n')
  for (const child of [
    'mesh("grid").deform(mode: "wave", strength: 1)',
    'scatter(layout: "grid", mesh("box"))',
    'scatter(layout: "path", points: [[0, 0, 0], [1, 0, 0]], sprite())'
  ]) {
    const result = checkScene(child, upstream)
    assert.equal(result.canTile, true, child)
    assert.deepEqual(result.blockers, [])
    assert.equal(result.prime, false, child)
  }
})

test('direct surface and volume reads still prime, independently of tileability', () => {
  assert.equal(checkScene('mesh("box").material(surface(o1))', image).prime, true)
  const volume = checkScene('volume(vol0)', density)
  assert.equal(volume.canTile, true)
  assert.equal(volume.prime, true)
})

test('comments and strings cannot introduce scene reads', () => {
  const result = checkScene('mesh("box", id: "surface(o1)") // volume(vol0) or source: xyz0\n')
  assert.equal(result.canTile, true)
  assert.equal(result.prime, false)
})

test('priming follows the active part and its resolved material', () => {
  const source = `search synth
let ink = surface(o1)
part paint { scene(mesh("box").material(ink)).write(o0) }
part mask { scene(scatter(layout: "mask", source: o1, sprite())).write(o0) }
part plain { scene(mesh("box")).write(o0) }`
  for (const name of ['paint', 'mask', 'plain']) {
    const dsl = source + '\nuse(' + name + ')\nrender(o0)'
    assert.deepEqual(compile(dsl).diagnostics, [])
    assert.equal(needsCubemapPriming(dsl), name !== 'plain', name)
  }
})
