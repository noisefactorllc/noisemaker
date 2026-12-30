import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile } from '../src/lang/index.js'
import { withOpsMap } from '../src/lang/ops.js'
import { isStatefulSignalCall, STATEFUL_PARAMETERS } from '../src/scene/signal-specs.js'

const run = body => compile('search synth, filter\n' + body + '\nrender(o0)')
const scene = expr => 'scene(mesh("box", pos: [' + expr + ', 0, 0])).write(o0)'
const codes = body => run(body).diagnostics.map(d => d.code)

test('every stateful scene call requires its own literal element id', () => {
  assert.ok(Object.isFrozen(STATEFUL_PARAMETERS))
  for (const name of ['interp', 'smooth', 'inertia', 'pulse', 'hold', 'counter', 'integrate', 'select']) {
    assert.equal(isStatefulSignalCall(name), true)
    assert.ok(Object.isFrozen(STATEFUL_PARAMETERS[name]))
    assert.ok(!STATEFUL_PARAMETERS[name].includes('_id'))
    const body = scene(name + '(1)')
    const { diagnostics } = run(body)
    assert.equal(diagnostics.length, 1)
    assert.equal(diagnostics[0].code, 'S001')
    assert.match(diagnostics[0].message, /_id/)
    assert.deepEqual(diagnostics[0].location, { line: 2, column: body.indexOf(name + '(') + 1 })
    assert.deepEqual(codes(scene(name + '(1, _id: "a_1")')), [])
  }
  for (const name of ['constructor', '__proto__', 'sin', ['hold'], null]) {
    assert.equal(isStatefulSignalCall(name), false)
  }
  for (const id of ['"1bad"', '""', '1', '"a-b"']) {
    assert.deepEqual(codes(scene('counter(1, _id: ' + id + ')')), ['S001'])
  }
  assert.deepEqual(codes('let key = "ok"\n' + scene('counter(1, _id: key)')), ['S001'])
})

test('resolved aliases and nested samples retain their authored id locations', () => {
  const binding = 'let value = smooth(1, 0.1, _id: "rate")'
  const alias = binding + '\nlet other = value\n'
  assert.deepEqual(codes(alias + scene('other')), [])
  const { diagnostics } = run(alias + scene('value + other'))
  assert.deepEqual(diagnostics.map(d => d.code), ['S011'])
  assert.deepEqual(diagnostics[0].location, { line: 2, column: binding.indexOf('"rate"') + 1 })
  assert.deepEqual(codes('let values = [pulse(1)]\n' + scene('select(0, values, _id: "pick")')), ['S001'])
  assert.deepEqual(codes(scene('smooth(pulse(1, _id: "a"), 0.1, _id: "a")')), ['S010'])
})

test('nested signal ids retain duplicate diagnostics when Map.values changes', () => {
  const body = scene('smooth(pulse(1, _id: "a"), 0.1, _id: "a")')
  const { values } = Map.prototype
  let result
  try {
    Map.prototype.values = () => [][Symbol.iterator]()
    result = run(body)
  } finally {
    Map.prototype.values = values
  }
  assert.deepEqual(result.diagnostics.map(d => d.code), ['S010'])
  assert.deepEqual(result.diagnostics[0].location, { line: 2, column: body.indexOf('"a"') + 1 })
})

test('duplicate ids settle in plan order across signals, chain elements and part uses', () => {
  const body = scene('integrate(1, _id: "sum")')
  const earlier = run('read(o2, _id: "sum").write(o1)\n' + body)
  assert.deepEqual(earlier.diagnostics.map(d => d.code), ['S010'])
  assert.deepEqual(earlier.diagnostics[0].location, { line: 3, column: body.indexOf('"sum"') + 1 })
  const later = run(body.replace('write(o0)', 'write(o0, _id: "sum")'))
  assert.deepEqual(later.diagnostics.map(d => d.code), ['S010'])
  assert.equal(later.plans[0].chain.at(-1).idDuplicate, true)
  const part = 'part layer { ' + body + ' }\nuse(layer)\nuse(layer)'
  assert.deepEqual(codes(part), [])
  assert.deepEqual(codes(part.replace('write(o0)', 'write(o0, _id: "sum")')), ['S010', 'S010'])
})

test('filter smooth and iterate binder names do not declare stateful scene signals', () => {
  withOpsMap({ 'filter.smooth': { name: 'smooth', args: [] } }, () => {
    const loop = 'scene(iterate(smooth: 2, mesh("box", pos: [smooth.index, 0, 0])))'
    assert.deepEqual(codes(loop + '.smooth().write(o0)'), [])
    const chain = scene('smooth(1, 0.1, _id: "s")').replace('.write', '.smooth().write')
    assert.deepEqual(codes(chain), [])
    assert.deepEqual(codes(chain.replace('.smooth()', '.smooth(_id: "s")')), ['S010'])
  })
})

test('nested scene and camera ids retain their locations after Object.values changes', () => {
  const mesh = 'scene(mesh("box",pos: [smooth(pulse(1,_id:"n"),0.1,_id:"n"), 0, 0])).write(o0)'
  const camera = 'camera(fov: smooth(time, tau: 0.1, _id: "lens") + pulse(1, _id: "lens"))\nread(o1).write(o0)'
  const distinct = mesh.replace('pulse(1,_id:"n")', 'pulse(1,_id:"beat")')
  const original = Object.values
  let results
  try {
    Object.values = () => []
    results = [
      run(mesh), run(camera), run(distinct),
      run(camera.replace('pulse(1, _id: "lens")', 'pulse(1, _id: "beat")')),
      run(`part layer { ${distinct} }\nuse(layer)\nuse(layer)`)
    ]
  } finally {
    Object.values = original
  }
  assert.deepEqual(results.map(p => p.diagnostics.map(d => [d.code, d.location])), [
    [['S010', { line: 2, column: 43 }]],
    [['S010', { line: 2, column: 65 }]],
    [], [], []
  ])
})
