import assert from 'node:assert/strict'
import test from 'node:test'

import { compile } from '../src/lang/index.js'
import { compileProgramCamera, compileScene } from '../src/rendering/scene-compiler.js'

function withPoisonedWeakMap(method, fn) {
  const original = WeakMap.prototype[method]
  WeakMap.prototype[method] = function failWeakMap() {
    throw new Error(`late WeakMap.${method}`)
  }
  try {
    return fn()
  } finally {
    WeakMap.prototype[method] = original
  }
}

for (const method of ['get', 'set', 'has']) {
  test(`scene let alias value resolves box position after WeakMap.${method} changes`, () => {
    const source = `search synth
let width = 2
scene(mesh("box", pos: [width, 0, 0])).write(o0)
render(o0)`
    const compiled = withPoisonedWeakMap(method, () => compile(source))
    assert.deepEqual(compiled.diagnostics, [])
    assert.equal(compiled.plans.length, 1)
    const sceneIr = compileScene(compiled)
    const box = sceneIr.nodes.find(node => node.type === 'mesh' && node.meshType === 'box')
    assert.ok(box)
    assert.deepEqual(box.transform.position, [2, 0, 0])
  })

  test(`stateful scene let alias reports S011 at exact location after WeakMap.${method} changes`, () => {
    const source = `search synth
let value = smooth(1, 0.1, _id: "rate")
let other = value
scene(mesh("box", pos: [value + other, 0, 0])).write(o0)
render(o0)`
    const compiled = withPoisonedWeakMap(method, () => compile(source))
    assert.deepEqual(compiled.diagnostics.map(d => d.code), ['S011'])
    assert.deepEqual(compiled.diagnostics[0].location, { line: 2, column: 33 })
  })

  test(`aliased literal expansion preserves read-limit enforcement after WeakMap.${method} changes`, () => {
    const lines = ['search synth', 'let a0 = [1, 2]']
    for (let i = 1; i <= 12; i++) {
      lines.push(`let a${i} = [a${i - 1}, a${i - 1}]`)
    }
    lines.push('scene(mesh("box", pos: a12)).write(o0)')
    lines.push('render(o0)')
    const source = lines.join('\n')

    const run = () => {
      const compiled = compile(source)
      compileScene(compiled)
    }
    let baselineError = null
    try {
      run()
    } catch (error) {
      baselineError = error
    }
    assert.ok(baselineError, 'expected literal read limit failure')

    let poisonedError = null
    try {
      withPoisonedWeakMap(method, run)
    } catch (error) {
      poisonedError = error
    }
    assert.ok(poisonedError, `expected literal read limit failure under WeakMap.${method}`)
    assert.equal(poisonedError.message, baselineError.message)
  })
}

function compileWithLateSetDelete(source) {
  const original = Set.prototype.delete
  try {
    Set.prototype.delete = () => false
    return compile(source)
  } finally {
    Set.prototype.delete = original
  }
}

for (const context of ['statement', 'scene']) {
  test(`repeated let values in a ${context} camera remain independent after Set.delete changes`, () => {
    const camera = 'camera(pos: [k, k, 5], fov: 50 + k + k)'
    const body = context === 'statement'
      ? `${camera}\nread(o1).write(o0)`
      : `scene(${camera}, mesh("box", pos: [k, k, 0])).write(o0)`
    const compiled = compileWithLateSetDelete(`search synth, filter\nlet k = 2\n${body}\nrender(o0)`)
    assert.deepEqual(compiled.diagnostics, [])
    const { fields } = compileProgramCamera(compiled)
    assert.deepEqual(fields.pos, [2, 2, 5])
    assert.equal(fields.fov, 54)
    if (context === 'scene') {
      const box = compileScene(compiled).nodes.find(node => node.meshType === 'box')
      assert.deepEqual(box.transform.position, [2, 2, 0])
    }
  })
}

test('a real let cycle is still diagnosed once after Set.delete changes', () => {
  const compiled = compileWithLateSetDelete(`search synth
let k = k
scene(mesh("box", pos: [k, k, 0])).write(o0)
render(o0)`)
  assert.deepEqual(compiled.diagnostics.map(d => [d.code, d.message]), [
    ['S001', 'Automation cycle detected: k -> k']
  ])
})

test('an iterate binder releases the outer let before the next sibling after Set.delete changes', () => {
  const compiled = compileWithLateSetDelete(`search synth
let i = 7
scene(
  iterate(i: 2, mesh("box", pos: [i.index, 0, 0])),
  mesh("sphere", pos: [i, 0, 0]),
  iterate(i: 3, mesh("box", pos: [0, i.index, 0]))
).write(o0)
render(o0)`)
  assert.deepEqual(compiled.diagnostics, [])
  const { nodes } = compileScene(compiled)
  const sphere = nodes.find(node => node.meshType === 'sphere')
  assert.deepEqual(sphere.transform.position, [7, 0, 0])
  const boxes = nodes.filter(node => node.meshType === 'box')
  const index = { type: 'SceneSignal', op: 'binder', args: ['i', 'index'] }
  assert.deepEqual(boxes.map(box => box.transform.position), [[index, 0, 0], [0, index, 0]])
})

test('a reference outside iterate without an outer let still reports an escaped binder', () => {
  const compiled = compileWithLateSetDelete(`search synth
scene(iterate(i: 2, mesh("box", pos: [i.index,0,0])), mesh("sphere", pos: [i,0,0])).write(o0)
render(o0)`)
  assert.throws(() => compileScene(compiled), /Iterate binder 'i' escaped its iterate\(\) scope at line 2 col 75/)
})

for (const key of ['size', 'has', 'add']) {
  test(`an outer let cannot capture an iterate binder after Set.${key} changes`, () => {
    const source = position => `search synth
let outside = i.index
scene(iterate(i: 2,mesh("box",pos:[${position},0,0]))).write(o0)
render(o0)`
    const original = Object.getOwnPropertyDescriptor(Set.prototype, key)
    let outer, local
    try {
      const change = key === 'size' ? { get: () => 0 } : { value: () => false }
      if (key === 'add') {
        change.value = function (name) {
          return name === 'i' ? this : original.value.call(this, name)
        }
      }
      Object.defineProperty(Set.prototype, key, { ...original, ...change })
      outer = compile(source('outside'))
      local = compile(source('i.index'))
    } finally {
      Object.defineProperty(Set.prototype, key, original)
    }
    assert.deepEqual(outer.diagnostics, [])
    assert.throws(() => compileScene(outer), /Iterate binder 'i' is not in lexical scope .* at line 3 col 35/)
    assert.deepEqual(local.diagnostics, [])
    const box = compileScene(local).nodes.find(node => node.meshType === 'box')
    assert.deepEqual(box.transform.position[0], { type: 'SceneSignal', op: 'binder', args: ['i', 'index'] })
  })
}
