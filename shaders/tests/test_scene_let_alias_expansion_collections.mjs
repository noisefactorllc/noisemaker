import assert from 'node:assert/strict'
import test from 'node:test'

import { compile } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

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
