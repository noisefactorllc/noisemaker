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

test('ordered history reads require a full frame in either order without single-scene errors', () => {
  const producer = 'scene(mesh("box")).write(o2)'
  const consumer = 'scene(environment(previous(o2)), mesh("plane").material(surface(o2)), mesh("box").material(surface(previous(o2)))).write(o0)'
  for (const lines of [[consumer, producer], [producer, consumer], [`part emit { ${producer} }`, consumer, 'use(emit)']]) {
    const program = compile(['search synth', ...lines, 'render(o0)'].join('\n'))
    const diagnostics = [...program.diagnostics]
    assert.ok(diagnostics.every(d => d.severity === 'info'))
    const result = computeProgramOverlap(program)
    assert.equal(result.canTile, false)
    assert.equal(result.overlap, null)
    assert.deepEqual(result.blockers.map(b => b.reason), ['Multiple scenes require a full frame'])
    assert.deepEqual(program.diagnostics, diagnostics)
  }
})

test('a skipped producer or an alternative branch cannot enable single-scene history', () => {
  const program = compile(`search synth
scene(environment(previous(o2)), mesh("box")).write(o0)
scene(mesh("plane")).write(o2)
render(o0)`)
  const [consumer, producer] = program.plans
  const alternative = { type: 'Branch', cond: true, then: [consumer], else: [producer] }
  for (const plans of [[alternative], [consumer, producer]]) {
    if (plans.length === 2) producer.chain[0].args._skip = true
    const result = computeProgramOverlap({ ...program, plans })
    assert.equal(result.canTile, false)
    assert.equal(result.blockers.length, 1)
    assert.match(result.blockers[0].reason, /previous\(\) requires multiple active scenes/)
  }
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

test('scene overlap selects the active draw without inherited array filter or find', () => {
  const program = compile('search synth\nscene(light(type: "point")).write(o0)\nrender(o0)')
  const mesh = compile('search synth\nscene(mesh("box")).write(o0)\nrender(o0)')
  assert.deepEqual(program.diagnostics, [])
  assert.deepEqual(mesh.diagnostics, [])
  const expected = computeProgramOverlap(program)
  const expectedMesh = computeProgramOverlap(mesh)
  assert.equal(expected.canTile, true)
  assert.equal(expectedMesh.canTile, true)
  const { filter, find } = Array.prototype
  const fail = () => { throw new Error('inherited plan selection') }
  let overlap, meshOverlap
  try {
    Array.prototype.find = fail
    meshOverlap = computeProgramOverlap(mesh)
    Array.prototype.filter = fail
    overlap = computeProgramOverlap(program)
  } finally {
    Array.prototype.filter = filter
    Array.prototype.find = find
  }
  assert.deepEqual(overlap, expected)
  assert.deepEqual(meshOverlap, expectedMesh)
})
