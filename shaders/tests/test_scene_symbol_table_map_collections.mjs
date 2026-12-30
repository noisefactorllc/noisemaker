import assert from 'node:assert/strict'
import test from 'node:test'

import { compile } from '../src/lang/index.js'

const DUPLICATE_USE_SOURCE = `search synth
let value = pulse(1, _id: "a")
scene(mesh("box", pos: [value + value, 0, 0])).write(o0)
render(o0)`

const SINGLE_USE_SOURCE = `search synth
let value = pulse(1, _id: "a")
scene(mesh("box", pos: [value, 0, 0])).write(o0)
render(o0)`

function withPoisonedMapMethod(method, fn) {
  const original = Map.prototype[method]
  Map.prototype[method] = function failMap() {
    throw new Error(`late Map.${method}`)
  }
  try {
    return fn()
  } finally {
    Map.prototype[method] = original
  }
}

for (const method of ['has', 'get', 'set', 'delete']) {
  test(`duplicate stateful let binding still reports S011 at 2:27 after Map.${method} changes`, () => {
    const compiled = withPoisonedMapMethod(method, () => compile(DUPLICATE_USE_SOURCE))
    assert.deepEqual(compiled.diagnostics.map(d => d.code), ['S011'])
    assert.deepEqual(compiled.diagnostics[0].location, { line: 2, column: 27 })
  })

  test(`single-use stateful let binding compiles cleanly after Map.${method} changes`, () => {
    const compiled = withPoisonedMapMethod(method, () => compile(SINGLE_USE_SOURCE))
    assert.deepEqual(compiled.diagnostics, [])
    assert.equal(compiled.plans.length, 1)
  })
}

test('duplicate S011 and single-use control both survive simultaneous Map.has/get/set/delete replacement', () => {
  const saved = []
  for (const method of ['has', 'get', 'set', 'delete']) {
    saved.push([method, Object.getOwnPropertyDescriptor(Map.prototype, method)])
    Object.defineProperty(Map.prototype, method, {
      configurable: true,
      writable: true,
      value() {
        throw new Error(`late Map.${method}`)
      }
    })
  }
  try {
    const dup = compile(DUPLICATE_USE_SOURCE)
    assert.deepEqual(dup.diagnostics.map(d => d.code), ['S011'])
    assert.deepEqual(dup.diagnostics[0].location, { line: 2, column: 27 })

    const single = compile(SINGLE_USE_SOURCE)
    assert.deepEqual(single.diagnostics, [])
    assert.equal(single.plans.length, 1)
  } finally {
    for (let i = saved.length - 1; i >= 0; i--) {
      const [method, desc] = saved[i]
      if (desc) Object.defineProperty(Map.prototype, method, desc)
      else delete Map.prototype[method]
    }
  }
})
