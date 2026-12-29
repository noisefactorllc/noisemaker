import assert from 'node:assert/strict'
import { test } from 'node:test'

import { enumMethods } from '../js/noisemaker/dsl/builtins.js'
import { evaluate } from '../js/noisemaker/dsl/evaluator.js'
import { parse } from '../js/noisemaker/dsl/parser.js'
import { simplex } from '../js/noisemaker/simplex.js'
import { Tensor } from '../js/noisemaker/tensor.js'
import { offsetTensor } from '../js/noisemaker/value.js'

test('tensor.js rejects sparse shape and sparse data holes under Array.prototype pollution', () => {
  Array.prototype[0] = 2
  Array.prototype[1] = 2
  Array.prototype[2] = 1
  try {
    assert.throws(() => new Tensor(null, null, new Array(3)), /Invalid height in shape/)
    assert.throws(() => new Tensor(null, new Array(3), [1, 1, 3]), TypeError)
  } finally {
    delete Array.prototype[0]
    delete Array.prototype[1]
    delete Array.prototype[2]
  }
})

test('simplex.js rejects sparse shape holes and ignores prototype-inherited or array options', () => {
  Array.prototype[0] = 2
  Array.prototype[1] = 2
  Object.prototype.time = Number.NaN
  Object.prototype.speed = Number.NaN
  try {
    assert.throws(() => simplex(new Array(2), { seed: 1 }), RangeError)
    const result = simplex([2, 2], { seed: 1 })
    assert.deepEqual(result.shape, [2, 2, 1])
    const arrOpts = Object.assign([], { time: Number.NaN })
    const resultArr = simplex([2, 2], arrOpts)
    assert.deepEqual(resultArr.shape, [2, 2, 1])
  } finally {
    delete Array.prototype[0]
    delete Array.prototype[1]
    delete Object.prototype.time
    delete Object.prototype.speed
  }
})

test('value.js rejects sparse shape holes under Array.prototype pollution', () => {
  const tensor = new Tensor(null, new Float32Array([0.5]), [1, 1, 1])
  Array.prototype[0] = 1
  Array.prototype[1] = 1
  Array.prototype[2] = 1
  try {
    assert.throws(() => offsetTensor(tensor, new Array(3), 0, 0), RangeError)
  } finally {
    delete Array.prototype[0]
    delete Array.prototype[1]
    delete Array.prototype[2]
  }
})

test('dsl/parser.js rejects sparse token arrays and prototype-inherited token objects', () => {
  Array.prototype[0] = { type: 'number', value: 7, line: 1, column: 1 }
  try {
    assert.throws(() => parse(new Array(1)), /Unexpected token/)
  } finally {
    delete Array.prototype[0]
  }
  assert.throws(
    () => parse([Object.create({ type: 'number', value: 9, line: 1, column: 1 })]),
    /Unexpected token/,
  )
})

test('dsl/evaluator.js rejects array/inherited AST nodes, ignores inherited arglist.named, and guards sparse array operations', () => {
  assert.throws(
    () => evaluate(Object.assign([], { body: { type: 'NumberLiteral', value: 5 } })),
    TypeError,
  )
  assert.throws(
    () => evaluate(Object.create({ body: { type: 'NumberLiteral', value: 5 } })),
    TypeError,
  )

  Object.prototype.named = { x: { type: 'NumberLiteral', value: 9 } }
  try {
    const result = evaluate({
      type: 'Program',
      body: {
        type: 'CallExpr',
        callee: { type: 'Identifier', name: 'fx' },
        args: { positional: [] },
      },
    })
    assert.deepEqual(result.args, [])
    assert.equal(result.__params, undefined)
  } finally {
    delete Object.prototype.named
  }

  Array.prototype[0] = 99
  try {
    const sparseArr = new Array(2)
    sparseArr[1] = 1
    const repeated = evaluate(
      {
        type: 'Program',
        body: {
          type: 'BinaryExpr',
          operator: '*',
          left: { type: 'NumberLiteral', value: 2 },
          right: { type: 'Identifier', name: 'x' },
        },
      },
      { operations: {}, surfaces: { x: sparseArr }, enums: {}, enumMethods: {} },
    )
    assert.deepEqual(repeated, [undefined, 1, undefined, 1])
  } finally {
    delete Array.prototype[0]
  }
})

test('dsl/builtins.js deeply freezes enumMethods nested maps', () => {
  assert.equal(Object.isFrozen(enumMethods), true)
  for (const map of Object.values(enumMethods)) {
    assert.equal(Object.isFrozen(map), true)
  }
})
