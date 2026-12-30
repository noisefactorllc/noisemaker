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

test('DSL parser reads each token once and accepts only own payloads', () => {
  let slots = 0, types = 0, values = 0
  const token = {
    get type() { types++; return 'identifier' },
    get value() { return ++values === 1 ? 'first' : 5 },
    get line() { throw new Error('unused line') },
  }
  const tokens = []
  Object.defineProperty(tokens, 0, { get() { slots++; return token } })
  assert.deepEqual(parse(tokens, false).body, { type: 'Identifier', name: 'first' })
  assert.deepEqual([slots, types, values], [1, 1, 1])
  const inherited = Object.assign(Object.create({ value: 'other' }), { type: 'identifier' })
  assert.throws(() => parse([inherited], false), /Unexpected token/)
  const plus = { type: '+', get value() { throw new Error('unused punctuation') } }
  assert.equal(parse([plus, { type: 'number', value: 2 }]).body.operator, '+')
  assert.throws(() => parse([{ type: 'identifier', value: 4, line: 3, column: 2 }]), /line 3, column 2/)
})

test('DSL invalid lookahead stays invalid when a getter changes', () => {
  let types = 0, slots = 0
  const token = { get type() { return ++types === 1 ? 123 : 'number' }, value: 7 }
  assert.throws(() => parse([token], false), /Unexpected token/)
  const tokens = []
  Object.defineProperty(tokens, 0, { get() { return ++slots === 1 ? null : { type: 'number', value: 9 } } })
  assert.throws(() => parse(tokens, false), /Unexpected token/)
  assert.deepEqual([types, slots], [1, 1])
})

test('DSL calls require own arguments and dispatch on the first callee type', () => {
  const args = { positional: [{ type: 'NumberLiteral', value: 8 }] }
  const ctx = { operations: { fn: x => x } }
  const inherited = Object.assign(Object.create({ args }), {
    type: 'CallExpr', callee: { type: 'Identifier', name: 'fn' },
  })
  assert.throws(() => evaluate({ body: inherited }, ctx), /Invalid CallExpr args/)
  let reads = 0
  const callee = { get type() { return ++reads === 1 ? 'MemberExpr' : 'Identifier' }, name: 'fn' }
  assert.throws(() => evaluate({ body: { type: 'CallExpr', callee, args } }, ctx), /Invalid MemberExpr/)
  assert.equal(reads, 1)
})

test('DSL literal tokens require their own typed values', () => {
  for (const [type, value] of [['number', 4], ['string', 's'], ['color', '#abc'], ['boolean', true]]) {
    const token = Object.assign(Object.create({ value }), { type, line: 2, column: 5 })
    assert.throws(() => parse([token]), /line 2, column 5/)
    assert.throws(() => parse([{ type, value: {} }]), /Unexpected token/)
  }
})

test('DSL evaluation uses the validated body and unary operator once', () => {
  let bodies = 0, operators = 0
  const unary = {
    type: 'UnaryExpr',
    get operator() { return ++operators === 1 ? '+' : '-' },
    argument: { type: 'NumberLiteral', value: 7 },
  }
  assert.equal(evaluate({ get body() { return ++bodies === 1 ? unary : null } }), 7)
  assert.deepEqual([bodies, operators], [1, 1])
})

test('DSL identifiers and argument lists keep their original values', () => {
  let values = 0, tables = 0, lists = 0
  const arg = { type: 'Identifier', name: 'arg' }
  const operations = { get arg() { return ++values === 1 ? 7 : 8 } }
  assert.equal(evaluate({ body: arg }, { operations }), 7)
  assert.equal(evaluate({ body: arg }, { enums: { arg: 0 } }), 0)
  assert.equal(evaluate({ body: arg }, { surfaces: { arg: false } }), false)
  const body = {
    type: 'CallExpr',
    callee: { type: 'Identifier', name: 'run' },
    args: { get positional() { return [{ type: 'NumberLiteral', value: ++lists }] } },
  }
  const ctx = { get operations() { return ++tables === 1 ? { run: x => x } : { run: () => 0 } } }
  assert.equal(evaluate({ body }, ctx), 1)
  assert.deepEqual([values, tables, lists], [1, 1, 1])
})

test('DSL containers reject inherited fields and slots lost while evaluating', () => {
  const item = { type: 'NumberLiteral', value: 3 }
  const prop = Object.create({ key: 'missing', value: item })
  assert.throws(() => evaluate({ body: { type: 'ObjectExpr', properties: [prop] } }), TypeError)
  const elements = [item, item]
  Object.defineProperty(elements, 0, { get() { elements.length = 1; return item } })
  assert.throws(() => evaluate({ body: { type: 'ArrayExpr', elements } }), TypeError)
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
