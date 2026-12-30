import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readEffectDefinition } from '../../scripts/lib/portable-catalog.mjs'
import { compile } from '../src/lang/index.js'
import { withOpsMap } from '../src/lang/ops.js'
import { unparse } from '../src/lang/unparser.js'
import { withStarterOps } from '../src/lang/validator.js'
import { compileProgramCamera, compileScene } from '../src/rendering/scene-compiler.js'
import { FEATURE_DETAILS, SURFACE } from '../src/stability.js'
import { registerStudyOps } from './helpers/scene-studies.mjs'

const effects = Object.create(null)
const starters = new Set()
registerStudyOps((key, spec) => { effects[key] = spec }, names => names.forEach(name => starters.add(name)), id =>
  readEffectDefinition(fileURLToPath(new URL(`../effects/${id}`, import.meta.url))).definition)

function programTest(name, check) {
  test(name, () => withOpsMap(effects, () => withStarterOps(starters, check)))
}

function validated(source) {
  const program = compile(source)
  assert.deepEqual(program.diagnostics, [])
  return program
}

function roundTrip(source) {
  const original = validated(source)
  const text = unparse(original)
  const reopened = validated(text)
  assert.equal(unparse(reopened), text)
  const scene = compileScene(reopened)
  assert.deepEqual(scene, compileScene(original))
  return { original, reopened, scene, text }
}

const composition = `search synth, filter
migration 12

gradient().scatter(radius: 2).write(o1)
scene(
  light(type: "directional", dir: [-1, -1, 0], shadow: true),
  gi(radius: 8, intensity: 1.5, mode: "screen"),
  // Paint the trail with the scattered surface
  echo(step: 0.125, copies: 3,
    billboard(width: 2).material(surface(o1).blend(mode: "alpha", opacity: 0.6))
  ),
  line(points: [[0, 0, 0], [1, 1, 0]], width: 0.1),
  ribbon(points: [[0, 0, 0], [0, 1, 1]]).material(solid().blend(mode: "add")),
  mesh("box").wireframe(width: 0.03),
  mesh("grid").deform(phase: 0.5, frequency: 4, strength: 0.25, mode: "wave"),
  scatter(layout: "grid", count: 2, cells: [2, 1, 1], sprite()),
  scatter(layout: "mask", source: o1, count: 3, sprite()),
  scatter(layout: "height", source: o1, count: 4, sprite()),
  scatter(layout: "volume", source: vol1, count: 5, sprite()),
  scatter(layout: "points", source: xyz0, count: 6, sprite()),
  mesh("box", id: "motion",
    pos: [
      // Smooth the interpolated position
      smooth(interp(-1, 1, time, curve: "quadIn", _id: "sweep"), tau: 0.1, _id: "slide"),
      inertia(time, damping: 3, stiffness: 8, _id: "spring"),
      integrate(0.25, wrap: true, min: 0, max: 1, _id: "drift")
    ],
    rot: [
      select(counter(pulse(sin(time * 12), _id: "beat"), max: 2, wrap: true, _id: "count"), [0, 45, 90], _id: "angle"),
      hold(180 * time, sin(time * 6), _id: "tilt"),
      0
    ])
).smooth(strength: 0.5).write(o0)

render(o0)`

programTest('scene scatter and smooth coexist with the same names in filter chains', () => {
  const { original, reopened, scene, text } = roundTrip(composition)
  for (const program of [original, reopened]) {
    assert.deepEqual(program.plans.map(plan => plan.chain.map(step => step.op)), [
      ['synth.gradient', 'filter.scatter', '_write'],
      ['_scene.scene', 'filter.smooth', '_write']
    ])
    assert.equal(program.plans[0].chain[1].args.radius, 2)
    assert.equal(program.plans[1].chain[1].args.strength, 0.5)
  }
  const scatters = scene.nodes.filter(node => node.type === 'scatter')
  assert.deepEqual(scatters.map(node => [node.layout, node.source, node.count]), [
    ['grid', undefined, 2], ['mask', 'o1', 3], ['height', 'o1', 4],
    ['volume', 'vol1', 5], ['points', 'xyz0', 6]
  ])
  for (const node of scatters) assert.equal(scene.nodes[node.children[0]].meshType, 'sprite')
  assert.deepEqual(scene.gi, { mode: 'screen', intensity: 1.5, radius: 8 })
  assert.equal(scene.lights[0].shadow, true)
  const echo = scene.nodes.find(node => node.type === 'echo')
  assert.equal(echo.copies, 3)
  assert.equal(echo.options.step, 0.125)
  const board = scene.nodes[echo.children[0]]
  assert.equal(board.meshType, 'billboard')
  assert.equal(scene.materials[board.material].albedoSurface, 'o1')
  assert.deepEqual(scene.materials[board.material].blend, { mode: 'alpha', opacity: 0.6 })
  const mesh = type => scene.nodes.find(node => node.meshType === type)
  assert.equal(scene.materials[mesh('ribbon').material].blend.mode, 'add')
  assert.equal(mesh('line').meshParams.width, 0.1)
  assert.equal(mesh('box').meshParams.wireframe, 0.03)
  assert.deepEqual(mesh('grid').deform, { mode: 'wave', strength: 0.25, frequency: 4, phase: 0.5 })

  assert.match(text, /\/\/ Paint the trail with the scattered surface\s+echo\(\s+copies: 3,\s+step: 0\.125,/)
  assert.match(text, /\/\/ Smooth the interpolated position\s+smooth\(interp\(/)
  assert.ok(text.includes('deform(mode: "wave", strength: 0.25, frequency: 4, phase: 0.5)'))
  assert.ok(text.includes('inertia(time, stiffness: 8, damping: 3, _id: "spring")'))
  assert.ok(text.includes('integrate(0.25, min: 0, max: 1, wrap: true, _id: "drift")'))
})

programTest('nested stateful signals retain their own identities and operand order', () => {
  const { scene } = roundTrip(composition)
  const { position, rotation } = scene.nodes.find(node => node.id === 'motion').transform
  const [slide, spring, drift] = position
  const [angle, tilt] = rotation
  const count = angle.args[2]
  const signals = [slide, slide.args[2], spring, drift, angle, count, count.args[2], tilt]
  assert.deepEqual(signals.map(signal => {
    assert.equal(signal.op, 'stateful')
    return signal.args.slice(0, 2)
  }), [
    ['slide', 'smooth'], ['sweep', 'interp'], ['spring', 'inertia'], ['drift', 'integrate'],
    ['angle', 'select'], ['count', 'counter'], ['beat', 'pulse'], ['tilt', 'hold']
  ])
})

programTest('scene arithmetic preserves comments inside signal operands across saves', () => {
  const source = `search synth
scene(mesh("box", pos: [
  time * (2 + sin(/* angle */ time)),
  -sin(time /* phase */),
  smooth(
    // track time
    time, tau: 0.1, _id: "slide"
  ) * 2
])).write(o0)
render(o0)`
  const { text } = roundTrip(source)
  for (const comment of ['/* angle */', '/* phase */', '// track time']) {
    assert.equal(text.split(comment).length, 2, comment)
  }
})

programTest('scene operators keep annotations with the argument across saves', () => {
  const source = `search synth
scene(iterate(i: 4, mesh("box", pos: [
  /* x */ i.index /* phase */ + // advance
    time * 2,
  - /* invert */ (time /* scale */ / 2) % 3,
  1 + /* offset */ 2 /* units */ * 3
]), mesh("sphere", radius: 1 /* base */ + 2, pos: [sin(time /* rate */ * 2), 0, 0]))).write(o0)
render(o0)`
  const { text, scene } = roundTrip(source)
  assert.match(text, /\/\* x \*\/\s+\/\* phase \*\/\s+\/\/ advance\s+i\.index \+ time \* 2,/)
  assert.match(text, /\/\* invert \*\/\s+\/\* scale \*\/\s+-\(time \/ 2\) % 3,/)
  assert.match(text, /\/\* offset \*\/\s+\/\* units \*\/\s+7\s*\]/)
  assert.equal(scene.nodes[1].transform.position[2], 7)
  assert.match(text, /\/\* base \*\/\s+radius: 3,/)
  assert.match(text, /sin\(\s+\/\* rate \*\/\s+time \* 2\s+\)/)
})

programTest('scene member comments retain nested iterate bindings and the value of Math.PI', () => {
  const { text, scene } = roundTrip(`search synth
scene(iterate(outer: 3, iterate(inner: 2, mesh("box", pos: [
  outer /* row */ .index + inner. /* column */ index,
  outer. // ratio
    pos * inner /* total */ .count,
  Math /* half */ . /* turn */ PI / 2
])))).write(o0)
render(o0)`)
  assert.match(text, /\/\* row \*\/\s+\/\* column \*\/\s+outer\.index \+ inner\.index,/)
  assert.match(text, /\/\/ ratio\s+\/\* total \*\/\s+outer\.pos \* inner\.count,/)
  assert.match(text, /\/\* half \*\/\s+\/\* turn \*\/\s+1\.5707963267948966/)
  assert.equal(scene.nodes[2].transform.position[2], Math.PI / 2)
})

programTest('each scene reference keeps its own comments when the binding is resolved', () => {
  const source = `search synth
let speed = 2
scene(mesh("box", pos: [
  /* horizontal */ speed,
  sin(
    // phase
    speed
  ),
  speed
])).write(o0)
render(o0)`
  const { text } = roundTrip(source)
  assert.match(text, /\[\s*\/\* horizontal \*\/\s+speed,\s*sin\(\s*\/\/ phase\s+speed\s*\),\s*speed\s*\]/)
})

const layer = `search synth, filter
migration 12
let offset = 9
part layer {
  let offset = 2
  scene(iterate(scatter: 2,
    mesh("box", pos: [scatter.index, offset, smooth(time, tau: 0.25, _id: "slide")])
  )).smooth(_id: "finish").write(o0)
}
use(layer, _id: "first")
gradient().scatter(radius: offset).write(o1)
render(o0)`

programTest('part bindings shadow outer values only inside the use', () => {
  const { scene, reopened } = roundTrip(layer)
  const [index, offset, signal] = scene.nodes[1].transform.position
  assert.equal(index.op, 'binder')
  assert.deepEqual(index.args, ['scatter', 'index'])
  assert.equal(offset, 2)
  assert.deepEqual(signal.args.slice(0, 2), ['slide', 'smooth'])
  assert.equal(reopened.plans[1].chain[1].args.radius.value, 9)
})

programTest('each use scopes signal and filter ids together during validation', () => {
  // Validate both expansions before the single-scene limit applies.
  const twice = layer.replace('gradient()', 'use(layer, _id: "second")\ngradient()')
  const original = validated(twice)
  for (const program of [original, validated(unparse(original))]) {
    const scopes = program.plans.slice(0, 2).map(plan => plan.then[0].chain[1].idScope)
    assert.deepEqual(scopes, ['first', 'second'])
  }
  const collision = compile(twice.replace('"finish"', '"slide"'))
  assert.deepEqual(collision.diagnostics.map(d => [d.code, d.identifier, d.location]), [
    ['S010', 'slide', { line: 8, column: 18 }],
    ['S010', 'slide', { line: 8, column: 18 }]
  ])
})

const calls = {
  transparency: ['blend'],
  nonSolid: ['sprite', 'billboard', 'line', 'ribbon', 'wireframe'],
  echo: ['echo'],
  deform: ['deform'],
  scatter: ['scatter'],
  gi: ['gi']
}
const values = ['interp', 'smooth', 'inertia', 'pulse', 'hold', 'counter', 'integrate', 'select']

programTest('scene names cannot start an effect chain, even when a filter shares the name', () => {
  for (const name of [...Object.values(calls).flat(), ...values]) {
    const [error] = compile(`search synth, filter\n\n  ${name}().write(o0)`).diagnostics
    assert.equal(error.identifier, name)
    assert.equal(error.code, ['smooth', 'scatter'].includes(name) ? 'S005' : 'S001', name)
    assert.deepEqual(error.location, { line: 3, column: 3 }, name)
  }
})

programTest('misplaced links and mismatched scatter sources point to the offending call', () => {
  for (const [child, error] of [
    ['mesh("box").blend()', /Unknown link 'blend\(\)'.*at line 3 col 15$/],
    ['group().wireframe()', /wireframe\(\) requires a mesh.*at line 3 col 11$/],
    ['sprite().deform(mode: "wave", strength: 1)', /deform\(\) requires a mesh.*at line 3 col 12$/],
    ['scatter(radius: 2)', /Unknown keyword 'radius' for scatter\(\).*at line 3 col 19$/],
    ['scatter(layout: "points", source: o1, sprite())', /points requires source: xyz0.*at line 3 col 3$/]
  ]) {
    const program = validated(`search synth, filter\nscene(\n  ${child}\n).write(o0)`)
    assert.throws(() => compileScene(program), error, child)
  }
})

test('scene extensions and grammar entries remain experimental and off main', () => {
  for (const [feature, names] of Object.entries(calls)) {
    for (const name of names) assert.equal(SURFACE.sceneCalls[name], 'scene.' + feature)
  }
  for (const name of values) assert.equal(SURFACE.sceneValues[name], 'scene.statefulSignals')
  for (const [production, feature] of Object.entries({
    MaterialBlend: 'transparency', NonSolidCall: 'nonSolid', WireframeLink: 'nonSolid',
    EchoCall: 'echo', DeformLink: 'deform', ScatterCall: 'scatter',
    StatefulSignal: 'statefulSignals', GiCall: 'gi', LightShadow: 'shadow'
  })) {
    const id = 'scene.' + feature
    assert.equal(SURFACE.grammar[production], id, production)
    assert.deepEqual(FEATURE_DETAILS[id], { stability: 'experimental', onMain: false }, id)
  }
})

programTest('scene and program camera preserve literal % zero-divisor expressions on unparse and reject non-finite signals', () => {
  const modZero = validated('search synth\nscene(mesh("box", pos: [1 % 0, 0, 0])).write(o0)\nrender(o0)')
  const modZeroText = unparse(modZero)
  assert.ok(modZeroText.includes('[1 % 0, 0, 0]'), `expected 1 % 0 to survive unparse, got:\n${modZeroText}`)
  assert.equal(unparse(validated(modZeroText)), modZeroText)
  assert.throws(() => compileScene(modZero), /Scene signal produced a non-finite number/)

  const signalModZero = validated('search synth\nscene(mesh("box", pos: [time % 0, 0, 0])).write(o0)\nrender(o0)')
  assert.throws(() => compileScene(signalModZero), /Scene signal '%' by zero is non-finite/)

  const nested = validated('search synth\nscene(mesh("box", pos: [-(1 % 0), 2 % (1 / 0), 2 % (1 % 0)])).write(o0)\nrender(o0)')
  const nestedText = unparse(nested)
  assert.ok(nestedText.includes('[-(1 % 0), 2 % (1 / 0), 2 % (1 % 0)]'), `expected precedence-preserving zero divisors, got:\n${nestedText}`)
  assert.equal(unparse(validated(nestedText)), nestedText)
  assert.throws(() => compileScene(nested), /Scene signal produced a non-finite number/)

  const oscModZero = validated('search synth\nscene(camera(), mesh("box", pos: [osc(speed: 1 % 0), 0, 0])).write(o0)\nrender(o0)')
  const oscModZeroText = unparse(oscModZero)
  assert.ok(oscModZeroText.includes('speed: 1 % 0'), `expected osc speed 1 % 0 to survive unparse, got:\n${oscModZeroText}`)
  assert.equal(unparse(validated(oscModZeroText)), oscModZeroText)
  assert.throws(() => compileScene(oscModZero), /osc\(\) speed must be a finite number/)

  const camModZero = validated('search synth\ncamera(pos: [1 % 0, 0, 5])\ngradient().write(o0)\nrender(o0)')
  assert.throws(() => compileProgramCamera(camModZero), /Scene signal produced a non-finite number/)
})

programTest('filter-colliding scene names and stateful signals settle on declaration and apply self-named lets once', () => {
  const settledScatter = roundTrip(`search synth, filter
let g = scatter(count: 4, mesh("box"))
let scatter = scatter(radius: 2)
scene(g).scatter().write(o0)
render(o0)`)
  const scatterNode = settledScatter.scene.nodes.find(node => node.type === 'scatter')
  assert.equal(scatterNode.count, 4)
  assert.equal(scatterNode.children.length, 1)
  assert.equal(settledScatter.reopened.plans[0].chain[1].op, 'filter.scatter')
  assert.equal(settledScatter.reopened.plans[0].chain[1].args.radius, 2)

  const settledSmooth = roundTrip(`search synth, filter
let sm = smooth(sin(time), tau: 0.1, _id: "slide")
let smooth = smooth(strength: 0.5)
scene(mesh("box", pos: [sm, 0, 0])).smooth().write(o0)
render(o0)`)
  assert.deepEqual(settledSmooth.scene.nodes[0].transform.position[0].args.slice(0, 2), ['slide', 'smooth'])
  assert.equal(settledSmooth.reopened.plans[0].chain[1].op, 'filter.smooth')
  assert.equal(settledSmooth.reopened.plans[0].chain[1].args.strength, 0.5)

  const selfScatter = roundTrip(`search synth, filter
let scatter = scatter(count: 4, mesh("box"))
let grid = scatter(layout: "grid")
scene(grid).write(o0)
render(o0)`)
  const gridNode = selfScatter.scene.nodes.find(node => node.type === 'scatter')
  assert.equal(gridNode.layout, 'grid')
  assert.equal(gridNode.count, 4)
  assert.equal(gridNode.children.length, 1)

  const selfSmooth = roundTrip(`search synth, filter
let smooth = smooth(sin(time), tau: 0.1, _id: "slide")
let slow = smooth(tau: 0.25)
scene(mesh("box", pos: [slow, 0, 0])).write(o0)
render(o0)`)
  assert.equal(selfSmooth.scene.nodes[0].transform.position[0].args[3], 0.25)

  const selfInterp = roundTrip(`search synth, filter
let interp = interp(0, 1, time, _id: "ramp")
let curved = interp(curve: "quadIn")
scene(mesh("box", pos: [curved, 0, 0])).write(o0)
render(o0)`)
  assert.deepEqual(selfInterp.scene.nodes[0].transform.position[0].args.slice(0, 2), ['ramp', 'interp'])

  const settledInterp = roundTrip(`search synth, filter
let a = interp(0, 1, time, _id: "first")
let interp = interp(2, 3, time, _id: "second")
scene(mesh("box", pos: [a, 0, 0])).write(o0)
render(o0)`)
  assert.deepEqual(settledInterp.scene.nodes[0].transform.position[0].args.slice(0, 2), ['first', 'interp'])
})

programTest('scene modulo truncation, integer real division, and read-only time hold across iterate and parts', () => {
  const arith = roundTrip(`search synth
scene(
  mesh("box", id: "const", pos: [-5 % 3, 5 % -3, 1 / 4]),
  iterate(i: 4, mesh("box", pos: [i.index / 4, (i.index - 5) % 3, 0]))
).write(o0)
render(o0)`)
  assert.deepEqual(arith.scene.nodes.find(node => node.id === 'const').transform.position, [-2, 2, 0.25])
  assert.ok(arith.text.includes('pos: [i.index / 4, (i.index - 5) % 3, 0]'))

  const partTime = compile(`search synth
part p {
  let time = 1
  scene(mesh("box", pos: [time, 0, 0])).write(o0)
}
use(p)
render(o0)`)
  assert.ok(partTime.diagnostics.some(d => d.code === 'S001' && /time/.test(d.message)))
  assert.throws(() => compile('search synth\nscene(mesh("box", pos: [time = 1, 0, 0])).write(o0)\nrender(o0)'),
    /Cannot assign to 'time' inside scene\(\)/)
})
